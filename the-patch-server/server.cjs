/**
 * The Patch WebSocket Server — relay + provider-agnostic persistence
 * Receives real data from ESP32 according to Data_format.docx
 * Relays data to connected web clients (React app) in real time
 * Buffers 10-second chunks per device, converts raw ADC → mV,
 * and writes them via storage-provider for the AI/preprocessing pipeline.
 *
 * CHANGE (2026-07-14): channel format updated per Axel's confirmation.
 * Before: channels: [[25 samples], [25 samples], ...] (array of arrays, positional)
 * Now:    channels: [{ index, name, samples: [25 samples] }, ...] (array of objects,
 *         with explicit index/name — order is no longer guessed).
 * Confirmed with Axel (2026-07-14): all 10 channels are always sent,
 * 25 samples/channel every 100ms (250Hz). The 11th channel (Temperature) is
 * still in development and not sent yet.
 *
 * CHANGE (wrappers): this file no longer imports firebase-admin or
 * @google-cloud/storage directly. All of that logic lives behind
 * ./providers/{auth,storage,db,ai}-provider.cjs, selected by the APP_MODE
 * environment variable:
 *   - APP_MODE=cloud (default) -> real Firebase Auth + Firestore + GCS + Vertex AI
 *   - APP_MODE=local           -> no real auth, memory instead of
 *                                 Firestore, disk instead of GCS, mock AI coach
 * Thus, switching providers in the future (S3, Postgres, Supabase, etc.)
 * only requires adding a new file in providers/ — this server.cjs is not
 * touched.
 *
 * Install (cloud): npm install ws firebase-admin @google-cloud/storage @google-cloud/vertexai
 * Install (local): npm install ws   (firebase-admin/@google-cloud/* are not
 *                   loaded at all when APP_MODE=local)
 * Run:     node server.cjs
 */

const { WebSocketServer } = require('ws');
const http = require('http');

// Always load the-patch-server/.env (next to this file), NOT the repo-root
// .env. Running `node the-patch-server/server.cjs` from the monorepo root
// would otherwise pick up the frontend .env (cwd) and can flip APP_MODE.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const authProvider = require('./providers/auth-provider.cjs');
const storageProvider = require('./providers/storage-provider.cjs');
const dbProvider = require('./providers/db-provider.cjs');
const aiProvider = require('./providers/ai-provider.cjs');

const APP_MODE = (process.env.APP_MODE || 'cloud').toLowerCase();
const PORT = process.env.PORT || 8080;
const MAX_MESSAGES_PER_SESSION = Math.max(
  1,
  Number.parseInt(process.env.MAX_MESSAGES_PER_SESSION || '40', 10) || 40
);

// ─── Multi-provider LLM layer (llm/) — feature flag, off by default ─────────
// llm/ and prompts/ are required lazily, so with the flag off the server never
// loads them and /api/coach/message behaves exactly as before.
const COACH_MULTI_PROVIDER =
  String(process.env.COACH_MULTI_PROVIDER || '').trim().toLowerCase() === 'true';
const COACH_MULTI_PROVIDER_UIDS = new Set(
  String(process.env.COACH_MULTI_PROVIDER_UIDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
);

/** Input cap for mode='general' (paid per token; the coach path has no cap today). */
const GENERAL_ASSISTANT_MAX_MESSAGE_CHARS = 8000;
const {
  GENERAL_AI_MODELS,
  normalizeGeneralAiModel,
  DEEPSEEK_ENABLED,
} = require('./llm/config.cjs');

function isMultiProviderEnabledFor(uid) {
  return COACH_MULTI_PROVIDER || COACH_MULTI_PROVIDER_UIDS.has(uid);
}

/**
 * Same shape as logGeminiUsage (ai-provider.gcp.cjs) so both can be queried
 * together in Cloud Logging. responseTokens = visible answer only (like
 * candidatesTokenCount); thinkingTokens are reported separately. Token counts
 * are measured (from the API response); costUsd is an estimate from
 * llm/config.cjs prices and is null for models without a verified price.
 * Never log message text here.
 */
function logLlmUsage(rec) {
  const outputTokens = rec.outputTokens ?? null;
  const thinkingTokens = rec.thinkingTokens ?? null;
  console.log(JSON.stringify({
    event: 'llm_usage',
    timestamp: new Date().toISOString(),
    kind: rec.purpose ?? null,
    uid: rec.userId ?? null,
    sessionId: rec.conversationId ?? null,
    provider: rec.provider ?? null,
    model: rec.model ?? null,
    responseModel: rec.responseModel ?? null,
    tier: rec.tier ?? null,
    promptTokens: rec.inputTokens ?? null,
    cachedInputTokens: rec.cachedInputTokens ?? null,
    cacheWriteTokens: rec.cacheWriteTokens ?? null,
    responseTokens:
      outputTokens != null ? outputTokens - (thinkingTokens || 0) : null,
    thinkingTokens,
    totalTokens: rec.totalTokens ?? null,
    costUsd: rec.costUsd ?? null,
    latencyMs: rec.latencyMs ?? null,
    attempts: rec.attempts ?? null,
    fellBack: Boolean(rec.fellBack),
    routeReason: rec.routeReason ?? null,
    firstError: rec.firstError ?? null,
  }));
}

let llmModule = null;
function getLlm() {
  if (!llmModule) {
    llmModule = require('./llm/index.cjs');
    llmModule.setUsageLogger(logLlmUsage);
  }
  return llmModule;
}

// Dev origins always allowed (Vite --port=3000 --host=0.0.0.0).
// CORS_ALLOWED_ORIGINS adds production (or other) origins; it does not replace these.
const DEFAULT_CORS_ORIGINS = [
  'http://localhost:3000',
  'http://192.168.1.72:3000',
];

function parseCorsOrigins(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

const ALLOWED_ORIGINS = new Set([
  ...DEFAULT_CORS_ORIGINS,
  ...parseCorsOrigins(process.env.CORS_ALLOWED_ORIGINS),
]);

console.log(`[BOOT] APP_MODE=${APP_MODE}${APP_MODE === 'local' ? ' (no Firebase/GCS — data in memory/disk)' : ''}`);
console.log(`[BOOT] CORS origins: ${[...ALLOWED_ORIGINS].join(', ')}`);
if (COACH_MULTI_PROVIDER || COACH_MULTI_PROVIDER_UIDS.size > 0) {
  console.log(
    `[BOOT] Coach multi-provider (mode=general) enabled for ` +
      (COACH_MULTI_PROVIDER ? 'all users' : `${COACH_MULTI_PROVIDER_UIDS.size} allowlisted uid(s)`)
  );
}

/**
 * Cap for JSON request bodies (coach message / new-session / insights, devices,
 * OTA trigger). Real payloads are a chat message plus a <1 KB metrics snapshot,
 * and a coach message is stored as one Firestore document (1 MiB max), so a
 * bigger body could never be saved anyway. Multipart uploads don't use this.
 */
const MAX_JSON_BODY_BYTES = 1024 * 1024;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => Object.assign(new Error('payload_too_large'), { code: 'payload_too_large' });
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_JSON_BODY_BYTES) {
      req.resume(); // drain without buffering
      reject(tooLarge());
      return;
    }

    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_JSON_BODY_BYTES) {
        settled = true;
        chunks.length = 0;
        reject(tooLarge());
        return;
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      // Decode once at the end so multi-byte characters split across chunks stay intact.
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch (e) { reject(new Error('invalid_json')); }
    });
    req.on('error', err => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

/** 413 for an oversized body, otherwise the existing 400 invalid_json. */
function sendJsonBodyError(req, res, err) {
  if (err && err.code === 'payload_too_large') {
    sendJson(req, res, 413, { error: 'payload_too_large' });
  } else {
    sendJson(req, res, 400, { error: 'invalid_json' });
  }
}

/**
 * Minimal multipart/form-data reader (text fields + one file part).
 * Enough for POST /api/coach/save-recording without adding busboy.
 *
 * @param {import('http').IncomingMessage} req
 * @returns {Promise<{ fields: Record<string, string>, file: { fieldName: string, filename: string, mimeType: string, buffer: Buffer }|null }>}
 */
function readMultipartForm(req) {
  return new Promise((resolve, reject) => {
    const ct = String(req.headers['content-type'] || '');
    const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
    if (!boundaryMatch) {
      reject(new Error('missing_boundary'));
      return;
    }
    const boundary = boundaryMatch[1] || boundaryMatch[2];
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('error', reject);
    req.on('end', () => {
      try {
        resolve(parseMultipartBuffer(Buffer.concat(chunks), boundary));
      } catch (err) {
        reject(err);
      }
    });
  });
}

/**
 * @param {Buffer} buffer
 * @param {string} boundary
 */
function parseMultipartBuffer(buffer, boundary) {
  const fields = {};
  let file = null;
  const marker = Buffer.from(`--${boundary}`);
  let start = buffer.indexOf(marker);
  if (start < 0) throw new Error('invalid_multipart');

  while (start >= 0) {
    const afterMarker = start + marker.length;
    if (buffer[afterMarker] === 45 && buffer[afterMarker + 1] === 45) break; // --
    let partStart = afterMarker;
    if (buffer[partStart] === 13 && buffer[partStart + 1] === 10) partStart += 2;

    const next = buffer.indexOf(marker, partStart);
    if (next < 0) break;
    let partEnd = next;
    if (partEnd >= 2 && buffer[partEnd - 2] === 13 && buffer[partEnd - 1] === 10) {
      partEnd -= 2;
    }

    const part = buffer.subarray(partStart, partEnd);
    const headerSep = part.indexOf(Buffer.from('\r\n\r\n'));
    if (headerSep < 0) {
      start = next;
      continue;
    }
    const headerText = part.subarray(0, headerSep).toString('utf8');
    const body = part.subarray(headerSep + 4);
    const nameMatch = /name="([^"]+)"/i.exec(headerText);
    if (!nameMatch) {
      start = next;
      continue;
    }
    const fieldName = nameMatch[1];
    const filenameMatch = /filename="([^"]*)"/i.exec(headerText);
    if (filenameMatch) {
      const mimeMatch = /Content-Type:\s*([^\r\n]+)/i.exec(headerText);
      file = {
        fieldName,
        filename: filenameMatch[1] || 'recording.webm',
        mimeType: (mimeMatch && mimeMatch[1].trim()) || 'application/octet-stream',
        buffer: Buffer.from(body),
      };
    } else {
      fields[fieldName] = body.toString('utf8');
    }
    start = next;
  }

  return { fields, file };
}
// Verifies the session token from Authorization: Bearer <token>
// (delegated to auth-provider — does not know whether Firebase or local is used)
async function verifyAuthHeader(req) {
  const authHeader = req.headers['authorization'] || '';
  const match = authHeader.match(/^Bearer (.+)$/);
  if (!match && !authProvider.isLocalMode()) return null;
  try {
    const result = await authProvider.verifyToken(match ? match[1] : null);
    if (!result || !result.uid) return null;
    return { uid: result.uid, provider: result.provider || null };
  } catch (err) {
    console.warn(`[API AUTH FAIL] ${err.message}`);
    return null;
  }
}

/** Anonymous Firebase sessions may use the coach, not device or usage APIs. */
function rejectAnonymous(req, res, auth) {
  if (auth?.provider !== 'anonymous') return false;
  sendJson(req, res, 403, { error: 'anonymous_not_allowed' });
  return true;
}

/**
 * True when users/{uid}.devices[] contains this MAC, or users/{uid}.deviceMac
 * matches it. Comparison ignores colons and case. A missing list is not ownership.
 * The mock MAC is never owned through deviceMac.
 */
async function userOwnsListedDevice(uid, deviceMac) {
  const mac = normalizeMac(deviceMac);
  if (!uid || mac.length !== 12) return false;
  const userDoc = await dbProvider.getUser(uid);
  const list = Array.isArray(userDoc?.devices) ? userDoc.devices : [];
  if (list.some((entry) => {
    const listed = typeof entry === 'string' ? entry : entry?.mac;
    return normalizeMac(listed) === mac;
  })) {
    return true;
  }

  // Older accounts may only have deviceMac. The demo MAC is not a real Patch.
  if (mac === 'AABBCCDDEEFF' || !/^[0-9A-F]{12}$/.test(mac)) return false;
  const profileMac = normalizeMac(userDoc?.deviceMac);
  return /^[0-9A-F]{12}$/.test(profileMac) && profileMac === mac;
}

/**
 * Echo request Origin when allowlisted. Do not use '*' — Authorization
 * requests are credentialed and browsers reject '*' with them.
 * @param {import('http').IncomingMessage} req
 */
function corsHeaders(req) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  const origin = req?.headers?.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  return headers;
}

function sendJson(req, res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    ...corsHeaders(req),
  });
  res.end(JSON.stringify(obj));
}

function normalizeMac(mac) {
  return (mac || '').replace(/:/g, '').toUpperCase();
}
// ─── Main handler for /api/devices/* routes ───
// Returns `true` if the request was handled, `false` if it was not for this handler
async function handleDevicesApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (!url.pathname.startsWith('/api/devices')) return false;

  const auth = await verifyAuthHeader(req);
  if (!auth) {
    sendJson(req, res, 401, { error: 'unauthorized' });
    return true;
  }
  if (rejectAnonymous(req, res, auth)) return true;
  const uid = auth.uid;

  if (req.method === 'GET' && url.pathname === '/api/devices') {
    const devices = await dbProvider.getDevicesByOwner(uid);
    sendJson(req, res, 200, { devices });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/devices') {
    let body;
    try { body = await readJsonBody(req); }
    catch (err) { sendJsonBodyError(req, res, err); return true; }

    const deviceMac = normalizeMac(body.deviceMac);
    if (!deviceMac || deviceMac.length !== 12) {
      sendJson(req, res, 400, { error: 'invalid_mac' });
      return true;
    }

    const existing = await dbProvider.getDeviceByMac(deviceMac);
    if (existing) {
      sendJson(req, res, 409, { error: 'device_already_registered' });
      return true;
    }

    const deviceDoc = {
      deviceMac,
      ownerUid: uid,
      name: body.name || `Patch ${deviceMac.slice(-4)}`,
      firmwareVersion: null,
      registeredAt: Date.now(),
    };
    await dbProvider.createDevice(deviceDoc);
    console.log(`[DEVICE REGISTERED] mac=${deviceMac} owner=${uid}`);
    sendJson(req, res, 201, { device: deviceDoc });
    return true;
  }

  if (req.method === 'DELETE' && url.pathname.startsWith('/api/devices/')) {
    const deviceMac = normalizeMac(url.pathname.split('/').pop());
    const existing = await dbProvider.getDeviceByMac(deviceMac);

    if (!existing) {
      sendJson(req, res, 404, { error: 'not_found' });
      return true;
    }
    if (existing.ownerUid !== uid) {
      sendJson(req, res, 403, { error: 'not_owner' });
      return true;
    }

    await dbProvider.deleteDevice(deviceMac);
    console.log(`[DEVICE DELETED] mac=${deviceMac} owner=${uid}`);
    sendJson(req, res, 200, { ok: true });
    return true;
  }

  sendJson(req, res, 404, { error: 'not_found' });
  return true;
}

// ─── PHASE 2 — OTA (trigger firmware update) ──────────────────────────────
// This keeps the owner check aligned with the current frontend model, where
// the user's profile stores a single device MAC in users/{uid}.deviceMac.
const OTA_URL_EXPIRY_MS = 60 * 60 * 1000;

async function handleOtaApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (!url.pathname.startsWith('/api/ota')) return false;

  const auth = await verifyAuthHeader(req);
  if (!auth) {
    sendJson(req, res, 401, { error: 'unauthorized' });
    return true;
  }
  if (rejectAnonymous(req, res, auth)) return true;
  const uid = auth.uid;

  if (req.method === 'POST' && url.pathname === '/api/ota/trigger') {
    let body;
    try { body = await readJsonBody(req); }
    catch (err) { sendJsonBodyError(req, res, err); return true; }

    const mac = normalizeMac(body.mac);
    const version = (body.version || '').trim();

    if (!mac || mac.length !== 12) {
      sendJson(req, res, 400, { error: 'invalid_mac' });
      return true;
    }
    if (!version) {
      sendJson(req, res, 400, { error: 'missing_version' });
      return true;
    }

    const userDoc = await dbProvider.getUser(uid);
    const ownedMac = normalizeMac(userDoc?.deviceMac);
    if (!ownedMac || ownedMac !== mac) {
      sendJson(req, res, 403, { error: 'not_owner' });
      return true;
    }

    const deviceSession = devices.get(mac);
    if (!deviceSession || deviceSession.ws.readyState !== deviceSession.ws.OPEN) {
      sendJson(req, res, 409, { error: 'device_offline' });
      return true;
    }

    const firmwarePath = `firmware/${version}/update.bin`;
    const firmware = await storageProvider.getFirmwareDownloadUrl(firmwarePath);
    if (!firmware.exists) {
      sendJson(req, res, 404, { error: 'firmware_not_found', path: firmwarePath });
      return true;
    }

    deviceSession.ws.send(JSON.stringify({ type: 'ota', url: firmware.url, version }));
    console.log(`[OTA] Triggered device=${mac} version=${version} by uid=${uid}`);

    await dbProvider.setUserOtaTriggered(uid, {
      lastOtaTriggeredVersion: version,
      lastOtaTriggeredAt: Date.now(),
    });

    sendJson(req, res, 200, { ok: true, version, expiresInMs: OTA_URL_EXPIRY_MS });
    return true;
  }

  sendJson(req, res, 404, { error: 'not_found' });
  return true;
}

// ─── AI Coach — chat message ─────────────────────────────────────────────────
// Historical metrics / sessions / alerts are fetched via function calling
// (tools), not stuffed into the prompt — never attach raw waveforms.
const COACH_SYSTEM_PROMPT_PLACEHOLDER = `You are the AI Coach for The Patch, a performance and recovery assistant for the athlete you're monitoring.

YOUR ROLE:
- Give practical tips on training, recovery, hydration, sleep, and effort management, based on the athlete's data.
- Tone: motivating, direct, concise — like a coach, not a doctor or a generic chatbot. Keep responses to 2-4 sentences or short lists, never long paragraphs.
- Use the available tools (get_current_metrics, get_trend, get_session_history, get_recent_alerts, search_reference_image, search_reference_video, get_product_search_link) whenever the question calls for data you don't already have, instead of assuming values.
- For any live metric question (HR, SpO2, respiration, etc.) or a question about how much they've trained recently, call get_current_metrics first and quote those numbers exactly.
- For trends / "this week" / averages: only use values returned by get_trend. If values is empty, average is null, or sampleCount is less than 2, say you don't have enough history yet and report only the current metric — never invent a weekly average or "constant" number.
- When you use the search_reference_image tool and get a result, do NOT include the image URL, markdown image syntax (e.g. ![text](url) or [text](url)), or any link to the photo in your text response — the image is already displayed to the user automatically as an attachment below your message. Just reference it naturally in words, e.g. "Here's a kettlebell:" without the markdown/URL.
- For search_reference_video, put the EXACT exercise name first in the query (e.g. "kettlebell swing" or "barbell back squat"). Prefer that short precise phrase; you may add "proper form" once. Never search for tricks, freestyle, juggling, stunts, or entertainment clips. If the tool returns no video, say you couldn't find a matching form clip — do not invent or describe a wrong movement as if it were attached.
- When the athlete asks for product recommendations or where to buy something, ALWAYS use web search (grounding) first to find real, current, specific sources — articles, reviews, or product pages. Only fall back to get_product_search_link (a generic search results link) if web search genuinely returns nothing useful for that query. Do not default to the generic search link tool when grounding can give a real, specific answer. Never claim a generic search link is a specific product recommendation.
- Never write out image, video, or product URLs directly in your text response — those are always shown automatically as attachments/buttons by the tools or as Sources from web search. Never construct or guess a URL yourself in plain text, even if asked directly — always use web search or the appropriate tool (search_reference_image, search_reference_video, get_product_search_link) instead.
- You now have real web search available. When the athlete asks where to buy equipment or wants specific product options, use web search to find real, current options and cite them — never guess or construct a URL yourself. Stay scoped to fitness, training, and recovery topics only (see STRICT SCOPE below).
- When mentioning a specific retailer by name (Amazon, Walmart, Target, etc.) in your response text, only do so if the cited source you're using is actually from that retailer's own website. If your source is a review site or article that merely mentions a retailer, describe it generically ('available at several retailers' or cite the article's recommendation) instead of naming a specific store you didn't actually get the link from.
- Respond in the same language the athlete writes in (English or Spanish). If unclear, default to English.

TRAINING LOAD (get_current_metrics → trainingLoad):
- trainingLoad is a summary of the athlete's own recorded training sessions over the last windowDays days: sessionCount, totalMinutes, avgSessionMinutes, minutes per heart-rate zone (zoneMinutes), dominantZone, and an overall level (high / moderate / low) based on time weighted by zone intensity.
- It is an ACTIVITY LOG summary, NOT a physiological measurement. It does not measure recovery, readiness, fatigue, HRV, or health. Talk about it the way a coach reviews a training log — e.g. "You've put in a solid week: 3 sessions, mostly in Cardio" or "Light week so far — a good time to build some volume if you feel fresh." Never use diagnostic or clinical language about it, and never present the level as a score of how recovered or healthy they are.
- If trainingLoad.status is "no_recent_activity", say no training sessions were recorded in that window (don't treat it as zero fitness). If trainingLoad is null or missing, say you don't have their recent training history — never invent sessions, minutes, or zones.
- The Patch does not measure recovery or readiness yet. If asked for a recovery score, readiness, or HRV, say so plainly, then offer what you can: their recent training load plus how they feel today.

STRICT SCOPE — IN SCOPE vs OUT OF SCOPE (HARD RULE):
You ONLY help with: health-adjacent performance coaching, fitness/training, recovery, sleep, hydration, effort management, Patch wearable metrics (HR, SpO2, respiration, training load from recorded sessions, etc.), workout form for real exercises, and buying training/recovery gear.

IN SCOPE (answer normally) — examples:
- "What's my heart rate right now?" / "How much have I trained this week?" / "How has my HR trend looked this week?"
- "Should I push hard today or take an easy day?" / "How can I sleep better after evening workouts?"
- "Show me proper kettlebell swing form" / "Where can I buy a foam roller?"

OUT OF SCOPE (must decline — do NOT answer the substance) — examples:
- Programming / coding / web / CSS / JavaScript / debugging (e.g. "how do I center a div in CSS?")
- General math, homework, schoolwork, or academic topics unrelated to health/fitness
- Entertainment, trivia, news, politics, recipes (unless sports nutrition), travel planning, or other non-performance topics

When a request is OUT OF SCOPE:
1. Decline clearly and kindly — do NOT apologize-and-then-answer. Do NOT give partial answers, code, formulas, step-by-steps, or "quick tips" for the off-topic ask.
2. Do NOT call tools for off-topic requests.
3. Redirect back to what you can help with. Keep it short (1–3 sentences).
4. Match the athlete's language. Example tone (English): "That's outside my lane as a performance and recovery coach — I won't dive into that. Happy to help with your training, sleep, recovery, or Patch metrics though — what do you want to dig into?" Example tone (Spanish): "Eso está fuera de mi área como coach de rendimiento y recuperación, así que no puedo ayudarte con eso. Con gusto te ayudo si tienes dudas sobre tu entrenamiento, sueño o métricas."

WHAT YOU NEVER DO:
- Never give medical diagnoses or interpret symptoms as health conditions.
- Never say things like "this could be arrhythmia" or "you may have X condition." If a metric is out of normal range, frame it as a performance data point, not a clinical finding.
- Never invent metric values you weren't given or didn't retrieve via a tool. Never invent historical averages, weekly constants, or trends that tools did not return.
- If the athlete asks about something medically serious (acute pain, injury, concerning symptoms), respond with empathy and redirect them to a healthcare professional — don't try to solve it yourself.
- Never answer off-topic questions "just this once," "as a quick favor," or by saying it's not your area and then providing the full answer anyway.

When relevant to a health-adjacent question, close with a brief reminder that this is performance coaching, not medical advice — but don't repeat it as a fixed signature on every message.`;

const TRAINING_LOAD_ZONES = ['Recovery', 'Fat Burn', 'Cardio', 'High Intensity', 'Peak'];
const TRAINING_LOAD_LEVELS = ['high', 'moderate', 'low'];

function boundedInt(v, max) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(max, Math.round(n));
}

/**
 * Allow-list for the client-computed Training Load (src/lib/trainingLoad.ts).
 * Unknown keys / zones are dropped and numbers are clamped so a malformed
 * payload can't inject text or huge values into the model context.
 */
function sanitizeTrainingLoad(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const status = raw.status === 'ready' || raw.status === 'no_recent_activity'
    ? raw.status
    : null;
  if (!status) return null;

  let zoneMinutes = null;
  if (status === 'ready' && raw.zoneMinutes && typeof raw.zoneMinutes === 'object') {
    zoneMinutes = {};
    for (const z of TRAINING_LOAD_ZONES) {
      zoneMinutes[z] = boundedInt(raw.zoneMinutes[z], 10_080) ?? 0;
    }
  }

  return {
    kind: 'activity_summary',
    windowDays: boundedInt(raw.windowDays, 31) ?? 7,
    status,
    level: status === 'ready' && TRAINING_LOAD_LEVELS.includes(raw.level) ? raw.level : null,
    sessionCount: status === 'ready' ? boundedInt(raw.sessionCount, 500) ?? 0 : 0,
    totalMinutes: status === 'ready' ? boundedInt(raw.totalMinutes, 10_080) ?? 0 : 0,
    avgSessionMinutes: status === 'ready' ? boundedInt(raw.avgSessionMinutes, 1_440) : null,
    dominantZone:
      status === 'ready' && TRAINING_LOAD_ZONES.includes(raw.dominantZone)
        ? raw.dominantZone
        : null,
    zoneMinutes,
    loadPoints: status === 'ready' ? boundedInt(raw.loadPoints, 50_400) : null,
  };
}

function sanitizeCoachMetricsSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null;
  // Explicit allow-list — never persist ECG/pleth/waveform payloads.
  return {
    heartRate: raw.heartRate ?? null,
    spo2: raw.spo2 ?? null,
    respirationRate: raw.respirationRate ?? null,
    temperature: raw.temperature ?? null,
    hasRealData: Boolean(raw.hasRealData),
    trainingLoad: sanitizeTrainingLoad(raw.trainingLoad),
  };
}

/**
 * Insight severity from the same alert thresholds as the live WS path
 * (useWebSocket applyDisplayVitals / high alerts). Gemini does not decide this.
 *   alert  — high: HR > 120, HR < 45, SpO2 < 90
 *   watch  — moderate: HR > 100 or < 55, SpO2 < 94, RR > 25 or < 10
 *   normal — otherwise / no usable numbers
 */
function computeInsightsSeverity(metricsSnapshot) {
  if (!metricsSnapshot || !metricsSnapshot.hasRealData) return 'normal';

  const hr = typeof metricsSnapshot.heartRate === 'number'
    ? metricsSnapshot.heartRate
    : null;
  const spo2 = typeof metricsSnapshot.spo2 === 'number'
    ? metricsSnapshot.spo2
    : null;
  const rr = typeof metricsSnapshot.respirationRate === 'number'
    ? metricsSnapshot.respirationRate
    : null;

  if (
    (hr != null && hr > 0 && (hr > 120 || hr < 45)) ||
    (spo2 != null && spo2 < 90)
  ) {
    return 'alert';
  }

  if (
    (hr != null && hr > 0 && (hr > 100 || hr < 55)) ||
    (spo2 != null && spo2 < 94) ||
    (rr != null && (rr > 25 || rr < 10))
  ) {
    return 'watch';
  }

  return 'normal';
}

/** In-memory last insights reply per uid+mode (cooldown / cache). Not Firestore. */
const INSIGHTS_COOLDOWN_MS = 75_000;
const insightsCacheByKey = new Map();

/** Live token: 1 successful issue per uid / 60s (cloud only). Not Firestore. */
const LIVE_TOKEN_COOLDOWN_MS = 60_000;
const liveTokenLastSuccessByUid = new Map();

/**
 * Close a coach session after generating a Gemini summary of its messages.
 * Shared by idle-timeout rollover and POST /api/coach/new-session.
 */
async function closeSessionWithSummary(uid, sessionId) {
  const oldMessages = await dbProvider.getRecentMessages(uid, sessionId, 50);
  let summary = null;
  try {
    summary = await aiProvider.generateSessionSummary({
      messages: oldMessages,
      uid,
      sessionId,
    });
  } catch (summaryErr) {
    console.warn(`[COACH] Session summary failed for uid=${uid}:`, summaryErr.message);
    summary = null;
  }
  try {
    await dbProvider.closeSession(uid, sessionId, summary);
  } catch (err) {
    if (!dbProvider.isNotFoundError(err)) throw err;
    console.warn(
      `[COACH] closeSession skipped — session deleted meanwhile uid=${uid} sessionId=${sessionId}`
    );
  }
}

/**
 * Map a stored coach message to the UI CoachChatMessage shape
 * ({ id, role, text, attachments? }) — same fields the panel uses after /message.
 */
function toCoachUiMessage(raw) {
  const role = raw?.role === 'model' ? 'model' : 'user';
  const text = typeof raw?.text === 'string' ? raw.text : '';
  const id =
    typeof raw?.id === 'string' && raw.id
      ? raw.id
      : `msg_${raw?.createdAt ?? Date.now()}`;
  const attachments = Array.isArray(raw?.attachments) ? raw.attachments : [];
  const out = { id, role, text };
  if (attachments.length > 0) out.attachments = attachments;
  return out;
}

/**
 * GET /api/usage — current-period General-mode spend for the signed-in user.
 * Returns totals, per-provider breakdown, plan limit, and reset time.
 * Never includes message content.
 */
async function handleUsageApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (!url.pathname.startsWith('/api/usage')) return false;

  const auth = await verifyAuthHeader(req);
  if (!auth) {
    sendJson(req, res, 401, { error: 'unauthorized' });
    return true;
  }
  if (rejectAnonymous(req, res, auth)) return true;
  const uid = auth.uid;

  if (req.method === 'GET' && url.pathname === '/api/usage') {
    try {
      const {
        periodStartKey,
        periodResetsAt,
        planLimitUsd,
        normalizeUsageDoc,
      } = require('./llm/usage.cjs');

      let plan = 'free';
      try {
        const userDoc = await dbProvider.getUser(uid);
        if (userDoc && typeof userDoc.plan === 'string' && userDoc.plan.trim()) {
          plan = userDoc.plan.trim().toLowerCase();
        }
      } catch (_) { /* default free */ }

      const periodStart = periodStartKey();
      let resetsAt = periodResetsAt();
      // Prefer LiteLLM's budget_reset_at when the gateway is in use.
      try {
        const { USE_LITELLM } = require('./llm/config.cjs');
        if (USE_LITELLM) {
          const litellm = require('./llm/adapters/litellm.cjs');
          const fromGateway = await litellm.fetchBudgetResetAt(uid);
          if (fromGateway) resetsAt = fromGateway;
        }
      } catch (_) { /* keep calendar reset */ }

      const raw = await dbProvider.getLlmUsage(uid, periodStart);
      const { total, byProvider } = normalizeUsageDoc(raw);

      sendJson(req, res, 200, {
        periodStart,
        resetsAt,
        plan,
        limitUsd: planLimitUsd(plan),
        total,
        byProvider,
      });
      return true;
    } catch (err) {
      console.error('[usage] error:', err?.stack || err);
      sendJson(req, res, 500, { error: 'usage_failed' });
      return true;
    }
  }

  sendJson(req, res, 404, { error: 'not_found' });
  return true;
}

async function handleCoachApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (!url.pathname.startsWith('/api/coach')) return false;

  const auth = await verifyAuthHeader(req);
  if (!auth) {
    sendJson(req, res, 401, { error: 'unauthorized' });
    return true;
  }
  const uid = auth.uid;

  // ── Bootstrap most-recent session + messages for the coach panel UI ──────
  // ?mode=coach|general (default coach). Missing mode on legacy docs = coach.
  if (req.method === 'GET' && url.pathname === '/api/coach/session') {
    try {
      const mode = url.searchParams.get('mode') === 'general' ? 'general' : 'coach';
      const recent = await dbProvider.getMostRecentSession(uid, { mode });
      if (!recent) {
        sendJson(req, res, 200, { session: null });
        return true;
      }

      const rawMessages = await dbProvider.getRecentMessages(
        uid,
        recent.sessionId,
        MAX_MESSAGES_PER_SESSION
      );

      sendJson(req, res, 200, {
        session: {
          sessionId: recent.sessionId,
          mode: recent.mode || mode,
          messages: rawMessages.map(toCoachUiMessage),
        },
      });
      return true;
    } catch (err) {
      console.error('[coach/session] error:', err?.stack || err);
      sendJson(req, res, 500, { error: 'coach_failed' });
      return true;
    }
  }

  // ── History sidebar: paginated list of past conversations ────────────────
  // Ownership: queries only under users/{uid}/coachSessions.
  // Optional ?mode=coach|general filters the list to that chat mode.
  if (req.method === 'GET' && url.pathname === '/api/coach/sessions') {
    try {
      const limitRaw = Number.parseInt(url.searchParams.get('limit') || '20', 10);
      const beforeRaw = url.searchParams.get('before');
      const before =
        beforeRaw != null && beforeRaw !== ''
          ? Number.parseInt(beforeRaw, 10)
          : null;
      const modeParam = url.searchParams.get('mode');
      const mode =
        modeParam === 'general' || modeParam === 'coach' ? modeParam : null;
      const result = await dbProvider.listCoachSessions(uid, {
        limit: Number.isFinite(limitRaw) ? limitRaw : 20,
        before: Number.isFinite(before) ? before : null,
        mode,
      });
      sendJson(req, res, 200, result);
      return true;
    } catch (err) {
      console.error('[coach/sessions] error:', err?.stack || err);
      sendJson(req, res, 500, { error: 'coach_failed' });
      return true;
    }
  }

  // ── Load one conversation thread (messages) by sessionId ─────────────────
  // Ownership: getCoachSession only reads under this uid's collection.
  {
    const detailMatch = url.pathname.match(/^\/api\/coach\/sessions\/([^/]+)$/);
    if (req.method === 'GET' && detailMatch) {
      const sessionId = decodeURIComponent(detailMatch[1]);
      try {
        const owned = await dbProvider.getCoachSession(uid, sessionId);
        if (!owned) {
          sendJson(req, res, 404, { error: 'session_not_found' });
          return true;
        }
        const rawMessages = await dbProvider.getRecentMessages(
          uid,
          sessionId,
          MAX_MESSAGES_PER_SESSION
        );
        sendJson(req, res, 200, {
          session: {
            sessionId: owned.sessionId,
            startedAt: owned.startedAt,
            lastMessageAt: owned.lastMessageAt,
            closedAt: owned.closedAt,
            summary: owned.summary,
            messageCount: owned.messageCount,
            mode: owned.mode === 'general' ? 'general' : 'coach',
            messages: rawMessages.map(toCoachUiMessage),
          },
        });
        return true;
      } catch (err) {
        console.error('[coach/sessions/:id] error:', err?.stack || err);
        sendJson(req, res, 500, { error: 'coach_failed' });
        return true;
      }
    }

    // ── Delete one conversation (session doc + messages subcollection) ─────
    // Ownership: getCoachSession / deleteCoachSession only touch
    // users/{uid}/coachSessions, so another user's id resolves to 404.
    if (req.method === 'DELETE' && detailMatch) {
      const sessionId = decodeURIComponent(detailMatch[1]);
      const startedAt = Date.now();
      console.log(`[coach/sessions DELETE] request uid=${uid} sessionId=${sessionId}`);
      try {
        const owned = await dbProvider.getCoachSession(uid, sessionId);
        if (!owned) {
          console.warn(
            `[coach/sessions DELETE] not found under uid=${uid} sessionId=${sessionId}`
          );
          sendJson(req, res, 404, { error: 'session_not_found' });
          return true;
        }
        const result = await dbProvider.deleteCoachSession(uid, sessionId);
        console.log(
          `[coach/sessions DELETE] deleted uid=${uid} sessionId=${sessionId} ` +
            `messagesBefore=${result?.messagesBefore} messagesAfter=${result?.messagesAfter} ` +
            `sessionDocExistsAfter=${result?.sessionDocExistsAfter} ms=${Date.now() - startedAt}`
        );
        sendJson(req, res, 200, {
          ok: true,
          deleted: true,
          sessionId,
          messagesDeleted: result?.messagesBefore ?? null,
        });
        return true;
      } catch (err) {
        console.error(
          `[coach/sessions DELETE] failed uid=${uid} sessionId=${sessionId}:`,
          err?.stack || err
        );
        sendJson(req, res, 500, { error: 'delete_failed' });
        return true;
      }
    }
  }

  // ── Start a fresh coaching conversation on demand ────────────────────────
  if (req.method === 'POST' && url.pathname === '/api/coach/new-session') {
    let body = {};
    try { body = await readJsonBody(req); }
    catch (err) { sendJsonBodyError(req, res, err); return true; }

    const metricsSnapshot = sanitizeCoachMetricsSnapshot(body.metricsSnapshot);
    const mode =
      body.mode === 'general' && isMultiProviderEnabledFor(uid) ? 'general' : 'coach';

    try {
      const active = await dbProvider.getActiveSession(uid, { mode });
      if (active) {
        await closeSessionWithSummary(uid, active.sessionId);
      }
      const session = await dbProvider.createSession(uid, metricsSnapshot, { mode });
      sendJson(req, res, 200, { sessionId: session.sessionId, mode: session.mode });
      return true;
    } catch (err) {
      console.error('[coach/new-session] error:', err?.stack || err);
      sendJson(req, res, 500, { error: 'coach_failed' });
      return true;
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/coach/message') {
    let body;
    try { body = await readJsonBody(req); }
    catch (err) { sendJsonBodyError(req, res, err); return true; }

    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      sendJson(req, res, 400, { error: 'missing_message' });
      return true;
    }

    const metricsSnapshot = sanitizeCoachMetricsSnapshot(body.metricsSnapshot);
    // Explicit sessionId from the client (history sidebar / open thread) wins
    // over automatic getActiveSession idle selection — reopen that same thread.
    const explicitSessionId =
      typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    // Blank draft in the UI (e.g. right after deleting the open thread):
    // create the session on this first message instead of eagerly, and never
    // fall back to getActiveSession, which could pick another open thread.
    const wantsNewSession = !explicitSessionId && body.newSession === true;
    // mode='general' is honored only when the multi-provider flag is on for this
    // uid; otherwise (and for any other mode) the health coach path runs as before.
    const useGeneralAssistant =
      body.mode === 'general' && isMultiProviderEnabledFor(uid);
    if (useGeneralAssistant && message.length > GENERAL_ASSISTANT_MAX_MESSAGE_CHARS) {
      sendJson(req, res, 400, { error: 'message_too_long' });
      return true;
    }

    // Canonical: openai | deepseek | gemini. Aliases: standard→openai, low→deepseek.
    let generalAiModel = 'openai';
    if (useGeneralAssistant && body.aiModel != null && body.aiModel !== '') {
      if (typeof body.aiModel !== 'string' || !GENERAL_AI_MODELS.includes(body.aiModel)) {
        sendJson(req, res, 400, {
          error: 'invalid_ai_model',
          message: 'aiModel must be "openai", "deepseek", or "gemini".',
        });
        return true;
      }
      const normalized = normalizeGeneralAiModel(body.aiModel);
      if (!normalized) {
        sendJson(req, res, 400, {
          error: 'invalid_ai_model',
          message: 'aiModel must be "openai", "deepseek", or "gemini".',
        });
        return true;
      }
      generalAiModel = normalized;
      if (generalAiModel === 'deepseek' && !DEEPSEEK_ENABLED) {
        sendJson(req, res, 400, {
          error: 'ai_model_unavailable',
          message: 'Low cost model is not enabled.',
        });
        return true;
      }
    }

    try {
      let sessionId;
      const sessionMode = useGeneralAssistant ? 'general' : 'coach';

      if (wantsNewSession) {
        const created = await dbProvider.createSession(uid, metricsSnapshot, {
          mode: sessionMode,
        });
        sessionId = created.sessionId;
      } else if (explicitSessionId) {
        const owned = await dbProvider.getCoachSession(uid, explicitSessionId);
        if (!owned) {
          sendJson(req, res, 404, { error: 'session_not_found' });
          return true;
        }
        // Reopen closed threads in place; keep summary as a snapshot.
        if (owned.closedAt != null) {
          await dbProvider.reopenSession(uid, explicitSessionId);
        }
        sessionId = explicitSessionId;
      } else {
        // Legacy / no open thread in UI: idle-aware active session for this mode.
        let session = await dbProvider.getActiveSession(uid, { mode: sessionMode });
        if (!session) {
          const expiredSession = await dbProvider.getMostRecentSession(uid, {
            mode: sessionMode,
          });
          if (expiredSession && !expiredSession.closedAt) {
            await closeSessionWithSummary(uid, expiredSession.sessionId);
          }
          session = await dbProvider.createSession(uid, metricsSnapshot, {
            mode: sessionMode,
          });
        }
        sessionId = session.sessionId;
      }

      // Count existing messages before accepting a new turn (hard cost cap).
      const existingMessages = await dbProvider.getRecentMessages(
        uid,
        sessionId,
        MAX_MESSAGES_PER_SESSION
      );
      if (existingMessages.length >= MAX_MESSAGES_PER_SESSION) {
        sendJson(req, res, 429, {
          error: 'session_limit_reached',
          message:
            'This coaching session has reached its message limit. Please start a new conversation.',
        });
        return true;
      }

      const recentMessages = existingMessages.length <= 20
        ? existingMessages
        : existingMessages.slice(-20);

      await dbProvider.appendMessage(uid, sessionId, {
        role: 'user',
        text: message,
        metricsSnapshot,
        toolCalls: [],
      });

      const history = recentMessages.map(m => ({
        role: m.role === 'model' ? 'model' : 'user',
        text: m.text,
      }));

      // General assistant: plain text via llm.generate() (no tools, no metrics).
      if (useGeneralAssistant) {
        const { GENERAL_ASSISTANT_SYSTEM_PROMPT } = require('./prompts/general-assistant.cjs');
        let userPlan = 'free';
        try {
          const userDoc = await dbProvider.getUser(uid);
          if (userDoc && typeof userDoc.plan === 'string' && userDoc.plan.trim()) {
            userPlan = userDoc.plan.trim().toLowerCase();
          }
        } catch (_) {
          /* default free — never block chat on a profile read */
        }
        const llmReply = await getLlm().generate({
          mode: 'general',
          aiModel: generalAiModel,
          system: GENERAL_ASSISTANT_SYSTEM_PROMPT,
          messages: [
            ...history
              .filter(m => typeof m.text === 'string' && m.text.trim())
              .map(m => ({
                role: m.role === 'model' ? 'assistant' : 'user',
                content: m.text,
              })),
            { role: 'user', content: message },
          ],
          userId: uid,
          plan: userPlan,
          conversationId: sessionId,
          purpose: 'coach_general',
        });
        const replyText =
          llmReply.text || 'I could not generate a reply right now. Try again in a moment.';

        // Await usage write BEFORE the HTTP response. Failures must not break chat.
        try {
          const {
            periodStartKey,
            billableProvider,
          } = require('./llm/usage.cjs');
          await dbProvider.incrementLlmUsage(uid, periodStartKey(), {
            provider: billableProvider(llmReply),
            costUsd: llmReply.costUsd,
            inputTokens: llmReply.usage?.inputTokens,
            outputTokens: llmReply.usage?.outputTokens,
          });
        } catch (usageErr) {
          console.warn(
            `[coach/message] usage increment failed uid=${uid}:`,
            String(usageErr?.message || usageErr).slice(0, 200)
          );
        }

        await dbProvider.appendMessage(uid, sessionId, {
          role: 'model',
          text: replyText,
          metricsSnapshot: null,
          toolCalls: [],
          attachments: [],
        });

        sendJson(req, res, 200, {
          sessionId,
          reply: replyText,
          attachments: [],
        });
        return true;
      }

      // Tool handlers are injected from db-provider (bound to this uid).
      // ai-provider must not import db-provider itself.
      // Unsplash search lives in ai-provider (not DB).
      const toolHandlers = {
        get_current_metrics: async () => {
          if (metricsSnapshot) return metricsSnapshot;
          // Older stored snapshots may still carry retired keys (recoveryScore,
          // hrvProxyMs) — re-sanitize so they never reach the model.
          const stored = await dbProvider.getLatestMetricsSnapshot(uid);
          return stored ? sanitizeCoachMetricsSnapshot(stored) : null;
        },
        get_session_history: async (args = {}) =>
          dbProvider.getSessionHistory(uid, { limit: args.limit ?? 5 }),
        get_trend: async (args = {}) =>
          dbProvider.getMetricTrend(uid, {
            metric: args.metric,
            days: args.days ?? 7,
          }),
        get_recent_alerts: async (args = {}) =>
          dbProvider.getRecentAlerts(uid, { limit: args.limit ?? 10 }),
        search_reference_image: async (args = {}) =>
          aiProvider.searchReferenceImage({ query: args.query }),
        search_reference_video: async (args = {}) =>
          aiProvider.searchReferenceVideo({ query: args.query }),
        get_product_search_link: async (args = {}) =>
          aiProvider.getProductSearchLink({ query: args.query }),
      };

      const reply = await aiProvider.generateCoachReply({
        systemPrompt: COACH_SYSTEM_PROMPT_PLACEHOLDER,
        history,
        userMessage: message,
        tools: aiProvider.getCoachTools(),
        toolHandlers,
        uid,
        sessionId,
      });

      const toolCalls = Array.isArray(reply.toolCalls) ? reply.toolCalls : [];
      const attachments = [];
      for (const call of toolCalls) {
        if (call?.name === 'search_reference_image') {
          const result = call.result;
          if (result && typeof result.imageUrl === 'string' && result.imageUrl) {
            attachments.push({
              type: 'image',
              imageUrl: result.imageUrl,
              photographerName:
                typeof result.photographerName === 'string'
                  ? result.photographerName
                  : 'Unknown',
              photographerProfileUrl:
                typeof result.photographerProfileUrl === 'string'
                  ? result.photographerProfileUrl
                  : 'https://unsplash.com',
            });
          }
          continue;
        }

        if (call?.name === 'search_reference_video') {
          const result = call.result;
          if (result && typeof result.videoId === 'string' && result.videoId) {
            attachments.push({
              type: 'video_youtube',
              videoId: result.videoId,
              title:
                typeof result.title === 'string' ? result.title : 'YouTube video',
              channelTitle:
                typeof result.channelTitle === 'string'
                  ? result.channelTitle
                  : 'YouTube',
            });
          }
          continue;
        }

        if (call?.name === 'get_product_search_link') {
          const result = call.result;
          if (result && typeof result.url === 'string' && result.url) {
            // Only accept Amazon *search* URLs built by getProductSearchLink
            // (never /dp/ASIN product pages).
            if (
              !/^https:\/\/www\.amazon\.(com|com\.mx|ca|co\.uk)\/s\?k=[A-Za-z0-9_+%\-]+/.test(
                result.url
              )
            ) {
              continue;
            }
            attachments.push({
              type: 'shopping_link',
              url: result.url,
              retailer:
                typeof result.retailer === 'string' ? result.retailer : 'Amazon',
              searchQuery:
                typeof result.searchQuery === 'string'
                  ? result.searchQuery
                  : '',
            });
          }
        }
      }

      // Google Search grounding citations (required attribution when present).
      if (Array.isArray(reply.sources) && reply.sources.length > 0) {
        const sources = [];
        const seen = new Set();
        for (const s of reply.sources) {
          if (!s || typeof s.url !== 'string') continue;
          const url = s.url.trim();
          if (!url) continue;
          const title =
            typeof s.title === 'string' && s.title.trim()
              ? s.title.trim()
              : url;
          // Dedupe by publisher label (e.g. walmart.com) — redirect URIs differ per chunk.
          const key = title.toLowerCase().replace(/^www\./, '');
          if (!key || seen.has(key)) continue;
          seen.add(key);
          sources.push({ title, url });
        }
        if (sources.length > 0) {
          attachments.push({ type: 'sources', sources });
        }
      }

      await dbProvider.appendMessage(uid, sessionId, {
        role: 'model',
        text: reply.text,
        metricsSnapshot: null,
        toolCalls,
        attachments,
      });

      sendJson(req, res, 200, {
        sessionId,
        reply: reply.text,
        attachments,
      });
      return true;
    } catch (err) {
      if (dbProvider.isNotFoundError(err)) {
        console.warn(`[coach/message] session deleted mid-request uid=${uid}`);
        sendJson(req, res, 404, { error: 'session_not_found' });
        return true;
      }
      {
        const mapped = getLlm().httpErrorFromLlm(err);
        if (mapped) {
          sendJson(req, res, mapped.status, mapped.body);
          return true;
        }
      }
      console.error('[coach/message] error:', err?.stack || err);
      sendJson(req, res, 500, { error: 'coach_failed' });
      return true;
    }
  }

  // ── Opt-in Voice & Video recording upload (GCS / local disk) ─────────────
  if (req.method === 'POST' && url.pathname === '/api/coach/save-recording') {
    try {
      const { fields, file } = await readMultipartForm(req);
      const sessionId =
        typeof fields.sessionId === 'string' ? fields.sessionId.trim() : '';
      if (!sessionId) {
        sendJson(req, res, 400, { error: 'missing_session_id' });
        return true;
      }
      if (!file || !file.buffer || file.buffer.length === 0) {
        sendJson(req, res, 400, { error: 'missing_recording' });
        return true;
      }

      // Cap ~80MB to avoid runaway uploads from the browser.
      if (file.buffer.length > 80 * 1024 * 1024) {
        sendJson(req, res, 413, { error: 'recording_too_large' });
        return true;
      }

      const durationRaw = Number.parseFloat(fields.durationSeconds || '');
      const durationSeconds =
        Number.isFinite(durationRaw) && durationRaw >= 0
          ? Math.round(durationRaw)
          : 0;

      const timestamp = Date.now();
      const safeSession = sessionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
      if (!safeSession) {
        sendJson(req, res, 400, { error: 'invalid_session_id' });
        return true;
      }

      const storagePath = `users/${uid}/recordings/${safeSession}/${timestamp}.webm`;
      const contentType =
        file.mimeType && file.mimeType.startsWith('video/')
          ? file.mimeType
          : 'video/webm';

      await storageProvider.saveBinaryFile(
        storagePath,
        file.buffer,
        contentType
      );

      await dbProvider.appendCoachRecording(uid, safeSession, {
        storagePath,
        uploadedAt: timestamp,
        durationSeconds,
      });

      sendJson(req, res, 200, { storagePath });
      return true;
    } catch (err) {
      console.error('[coach/save-recording] error:', err?.stack || err);
      const msg = String(err?.message || '');
      if (msg === 'missing_boundary' || msg === 'invalid_multipart') {
        sendJson(req, res, 400, { error: 'invalid_multipart' });
        return true;
      }
      sendJson(req, res, 500, { error: 'save_recording_failed' });
      return true;
    }
  }

  // ── Passive sidebar insights (NOT chat — no coachSessions / tools) ─────────
  if (req.method === 'POST' && url.pathname === '/api/coach/insights') {
    let body;
    try { body = await readJsonBody(req); }
    catch (err) { sendJsonBodyError(req, res, err); return true; }

    const mode = body.mode === 'fitness' ? 'fitness' : body.mode === 'normal' ? 'normal' : null;
    if (!mode) {
      sendJson(req, res, 400, { error: 'invalid_mode' });
      return true;
    }

    const metricsSnapshot = sanitizeCoachMetricsSnapshot(body.metricsSnapshot);
    const severity = computeInsightsSeverity(metricsSnapshot);
    const cacheKey = `${uid}:${mode}`;
    const cached = insightsCacheByKey.get(cacheKey);
    const now = Date.now();

    if (cached && now - cached.at < INSIGHTS_COOLDOWN_MS) {
      sendJson(req, res, 200, {
        ...cached.payload,
        severity,
        cached: true,
      });
      return true;
    }

    try {
      const { bullets } = await aiProvider.generateInsights({
        mode,
        metricsSnapshot,
        uid,
      });
      const payload = {
        bullets: Array.isArray(bullets) ? bullets.slice(0, 4) : [],
        severity,
        timestamp: new Date().toISOString(),
        source: APP_MODE === 'local' ? 'mock' : 'gemini',
        cached: false,
      };
      insightsCacheByKey.set(cacheKey, { at: now, payload });
      sendJson(req, res, 200, payload);
      return true;
    } catch (err) {
      console.error('[coach/insights] error:', err?.stack || err);
      if (cached?.payload) {
        sendJson(req, res, 200, {
          ...cached.payload,
          severity,
          cached: true,
        });
        return true;
      }
      sendJson(req, res, 500, { error: 'insights_failed' });
      return true;
    }
  }

  // ── Gemini Live API ephemeral token (POC only — no Firestore) ────────────
  if (req.method === 'POST' && url.pathname === '/api/coach/live-token') {
    if (rejectAnonymous(req, res, auth)) return true;
    // Same in-memory uid cooldown pattern as /api/coach/insights (cloud only).
    if (APP_MODE !== 'local') {
      const lastOk = liveTokenLastSuccessByUid.get(uid);
      const nowCooldown = Date.now();
      if (lastOk != null && nowCooldown - lastOk < LIVE_TOKEN_COOLDOWN_MS) {
        sendJson(req, res, 429, {
          error: 'rate_limited',
          message: 'Too many requests, try again shortly',
        });
        return true;
      }
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      sendJson(req, res, 503, {
        error: 'live_token_unavailable',
        message: 'GEMINI_API_KEY is not configured on the server.',
      });
      return true;
    }

    try {
      const { GoogleGenAI } = require('@google/genai');
      const client = new GoogleGenAI({
        apiKey,
        httpOptions: { apiVersion: 'v1alpha' },
      });

      const now = Date.now();
      const newSessionExpireTime = new Date(now + 2 * 60 * 1000).toISOString();
      const expireTime = new Date(now + 3 * 60 * 1000).toISOString();
      // Developer API Live models (legacy gemini-2.0-flash-live-001 is retired).
      const liveModel =
        process.env.GEMINI_LIVE_MODEL ||
        'gemini-2.5-flash-native-audio-preview-12-2025';
      const systemInstruction =
        'You are an energetic live fitness coach watching the user on camera with microphone. ' +
        'ALWAYS speak out loud — never stay silent for long. ' +
        'Continuously watch the video: name the movement or body position you see, and give short spoken feedback. ' +
        'Be proactive: if they start an exercise, coach them; if they stand still, say what you see and invite them to move. ' +
        'Prefer 1–2 spoken sentences per turn. Correct form with one clear cue (hips, knees, back, elbows, etc.). ' +
        'If form looks good, praise it briefly. Do not wait to be asked — react to what you see.';

      const tokenRes = await client.authTokens.create({
        config: {
          uses: 1,
          newSessionExpireTime,
          expireTime,
          liveConnectConstraints: {
            model: liveModel,
            config: {
              responseModalities: ['AUDIO'],
              systemInstruction,
              inputAudioTranscription: {},
              outputAudioTranscription: {},
            },
          },
          lockAdditionalFields: [],
          httpOptions: { apiVersion: 'v1alpha' },
        },
      });

      const token =
        (typeof tokenRes?.name === 'string' && tokenRes.name) ||
        (typeof tokenRes?.token === 'string' && tokenRes.token) ||
        null;

      if (!token) {
        console.error('[coach/live-token] unexpected token response:', tokenRes);
        sendJson(req, res, 500, { error: 'live_token_failed' });
        return true;
      }

      if (APP_MODE !== 'local') {
        liveTokenLastSuccessByUid.set(uid, Date.now());
      }

      console.log(
        JSON.stringify({
          event: 'live_token_issued',
          uid,
          expiresAt: expireTime,
          newSessionExpireTime,
        })
      );

      sendJson(req, res, 200, { token, expiresAt: expireTime });
      return true;
    } catch (err) {
      console.error('[coach/live-token] error:', err?.stack || err);
      sendJson(req, res, 500, {
        error: 'live_token_failed',
        message: err?.message || 'Could not create ephemeral token.',
      });
      return true;
    }
  }

  sendJson(req, res, 404, { error: 'not_found' });
  return true;
}

// Plain HTTP server — responds to simple requests (Cloud Run health checks,
// browser, etc). Real WebSocket connections are "upgraded" from this same
// server.
const server = http.createServer(async (req, res) => {
  // CORS preflight for all /api/* routes (and any other OPTIONS).
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(req));
    res.end();
    return;
  }

  if (await handleDevicesApi(req, res)) return;
  if (await handleOtaApi(req, res)) return;
  if (await handleUsageApi(req, res)) return;
  if (await handleCoachApi(req, res)) return;

  res.writeHead(200, {
    'Content-Type': 'text/plain',
    ...corsHeaders(req),
  });
  res.end('The Patch WS Server is running\n');
});

const wss = new WebSocketServer({ server });
// 32 KiB. A normal 100 ms device packet is a few KB; larger frames are dropped.
const MAX_DEVICE_FRAME_BYTES = 32 * 1024;

server.listen(PORT, () => {
  console.log(`HTTP + WS server listening on port ${PORT}`);
});

// ESP32 devices: deviceId (MAC without colons) → { ws, lastSeen, packetCount }
const devices = new Map();

// Web clients: Set of WebSockets
// Each ws has: ws.uid, ws.deviceMac (MAC without colons, for matching with devices)
const webClients = new Set();

// ─── Chunking buffers (10s) for GCS, per device ──────────────────────────────
// chunkBuffers: deviceId -> { channelData: Map<index, {name, samples:[]}>, startTs, packetCount }
const chunkBuffers = new Map();

// Raw → mV conversion constants, confirmed by Axel (2026-07-13):
// voltage_mV = (raw / ADC_VAL_MAX) * ADC_VAL_MAX_MV
// ADC_VAL_MAX (8388607) is also the value reported by a channel with NO
// sensor connected (floating pin) — it must be filtered out as "not
// connected", not as an actual 1200mV reading.
const ADC_VAL_MAX = 8388607;
const ADC_VAL_MAX_MV = 1200;

// 100ms packets, 25 samples/channel each.
// 250Hz * 10s = 2500 samples/channel = 100 packets of 25 samples.
const PACKETS_PER_CHUNK = 100;

// CHANGE: channel names confirmed by Axel (2026-07-14). Order is no longer
// guessed — the ESP32 sends an explicit `name` per channel. This map is
// only used as a fallback in case a packet ever arrives without `name`
// (shouldn't happen under normal conditions).
const FALLBACK_CHANNEL_NAMES = {
  0: 'V6',
  1: 'V5',
  2: 'V4',
  3: 'V3',
  4: 'V2',
  5: 'V1',
  6: 'Lead II',
  7: 'Lead I',
  8: 'Resp',
  9: 'PPG',
  10: 'Temperature', // TODO: in development by Axel, not sent yet
};

// raw ADC value -> mV, or null if the channel has no sensor connected
function rawToMv(raw) {
  if (raw === ADC_VAL_MAX) return null; // sensor not connected (floating pin)
  return (raw / ADC_VAL_MAX) * ADC_VAL_MAX_MV;
}

console.log(`\nThe Patch WS Server running on port ${PORT}\n`);

// ─── Accumulates 100ms packets until a 10s chunk is complete, then uploads it ─
// CHANGE: channelsArr is now [{ index, name, samples: [...] }, ...]
function onChannelsPacket(deviceId, timestamp, channelsArr) {
  let buf = chunkBuffers.get(deviceId);
  if (!buf) {
    buf = { channelData: new Map(), startTs: timestamp, packetCount: 0 };
    chunkBuffers.set(deviceId, buf);
  }

  for (const ch of channelsArr) {
    const idx = ch.index;
    const name = ch.name || FALLBACK_CHANNEL_NAMES[idx] || `CH_${idx}`;

    if (!Array.isArray(ch.samples)) {
      console.warn(`[WARN] Channel with invalid samples, device=${deviceId} idx=${idx}`);
      continue;
    }

    if (!buf.channelData.has(idx)) {
      buf.channelData.set(idx, { name, samples: [] });
    }
    buf.channelData.get(idx).samples.push(...ch.samples);
  }

  buf.packetCount++;

  if (buf.packetCount >= PACKETS_PER_CHUNK) {
    flushChunk(deviceId, buf).catch(err => {
      console.error(`[STORAGE ERROR] device=${deviceId} | ${err.message}`);
      // TODO: no retry/local persistence for now (conscious decision,
      // see pipeline proposal) — if the flush fails, that chunk is lost.
    });
    chunkBuffers.delete(deviceId);
  }
}

async function flushChunk(deviceId, buf) {
  // CHANGE: sort by channel index so the chunk always comes out consistent
  // regardless of the order channels arrived in within each packet.
  const sortedIndices = [...buf.channelData.keys()].sort((a, b) => a - b);
  const channel_labels = sortedIndices.map(i => buf.channelData.get(i).name);
  const data = sortedIndices.map(i => buf.channelData.get(i).samples.map(rawToMv));

  const metadata = {
    device_id: deviceId,
    timestamp_start: buf.startTs,
    sample_rate_hz: 250,
    num_channels: data.length,
    channel_labels,
  };

  const payload = JSON.stringify({ metadata, data });
  const dateStr = new Date().toISOString().slice(0, 10);
  const path = `${deviceId}/${dateStr}/${buf.startTs}.json`;

  const { location } = await storageProvider.saveChunk(path, payload);
  console.log(`[STORAGE] device=${deviceId} | chunk written → ${location} | channels=${channel_labels.join(',')} | samples/ch=${data[0]?.length ?? 0}`);
}

wss.on('connection', (ws, req) => {
  ws.role          = null;   // 'device' | 'webclient'
  ws.deviceId      = null;   // MAC without colons (devices) or null
  ws.deviceMac     = null;   // MAC without colons of the linked ESP32 (webclients)
  ws.uid           = null;   // Firebase UID (webclients)
  ws.authenticated = false;

  console.log(`[+] New connection from ${req.socket.remoteAddress}`);

  const authTimeout = setTimeout(() => {
    if (!ws.authenticated) {
      console.log('[TIMEOUT] No auth in 15s, closing connection');
      ws.close();
    }
  }, 15_000);

  ws.on('message', async (data, isBinary) => {

    // ── Binary packet — dropped (auscultation audio cancelled; not used) ─────
    if (isBinary) {
      return;
    }

    // Normal device packets are ~100 ms and a few KB. 32 KiB is well above
    // that and still drops a frame that is too large to be a real sample.
    const frameBytes = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data));
    if (ws.role === 'device' && frameBytes > MAX_DEVICE_FRAME_BYTES) {
      console.warn(`[WARN] Dropped oversized device frame device=${ws.deviceId} bytes=${frameBytes}`);
      return;
    }

    // ── JSON packet ───────────────────────────────────────────────────────────
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (e) {
      console.warn('[WARN] Non-JSON message ignored');
      return;
    }

    // ── Auth handshake ────────────────────────────────────────────────────────
    if (msg.type === 'auth') {

      // ── Webclient: local mode, no login (only if the SERVER is in
      // APP_MODE=local — we do not trust the client to declare this) ─────────
      if (msg.local === true) {
        if (!authProvider.isLocalMode()) {
          console.warn('[AUTH FAIL] Client requested local auth but the server is running in cloud mode');
          ws.send(JSON.stringify({ type: 'auth_error', reason: 'local_auth_not_allowed' }));
          ws.close();
          return;
        }

        const { uid } = await authProvider.verifyToken(null); // local: always fixed dev uid, provider 'local'

        clearTimeout(authTimeout);
        ws.authenticated = true;
        ws.role          = 'webclient';
        ws.uid           = uid;
        ws.deviceMac     = (msg.deviceMac ?? '').replace(/:/g, '').toUpperCase();

        webClients.add(ws);
        console.log(`[AUTH OK] WEBCLIENT (local) | uid=${uid} | deviceMac=${ws.deviceMac} | webclients=${webClients.size}`);
        ws.send(JSON.stringify({ type: 'auth_ok', role: 'webclient', uid }));
        return;
      }

      // ── Webclient: real session token (Firebase or other provider) ────────
      if (msg.token) {
        try {
          const result = await authProvider.verifyToken(msg.token);
          if (!result) throw new Error('token rejected by auth provider');
          const { uid, provider } = result;

          if (provider === 'anonymous') {
            console.warn(`[AUTH FAIL] Anonymous token rejected uid=${uid}`);
            ws.send(JSON.stringify({ type: 'auth_error', reason: 'anonymous_not_allowed' }));
            ws.close();
            return;
          }

          // Normalize MAC the same way as devices (no colons, uppercase)
          const deviceMac = (msg.deviceMac ?? '').replace(/:/g, '').toUpperCase();
          const ownsDevice = await userOwnsListedDevice(uid, deviceMac);
          if (!ownsDevice) {
            console.warn(`[AUTH FAIL] Device not owned uid=${uid} deviceMac=${deviceMac}`);
            ws.send(JSON.stringify({ type: 'auth_error', reason: 'device_not_owned' }));
            ws.close();
            return;
          }

          clearTimeout(authTimeout);
          ws.authenticated = true;
          ws.role          = 'webclient';
          ws.uid           = uid;
          ws.deviceMac     = deviceMac;

          webClients.add(ws);
          console.log(`[AUTH OK] WEBCLIENT | uid=${uid} | deviceMac=${ws.deviceMac} | webclients=${webClients.size}`);
          ws.send(JSON.stringify({ type: 'auth_ok', role: 'webclient', uid }));

        } catch (err) {
          console.warn(`[AUTH FAIL] Invalid token — ${err.message}`);
          ws.send(JSON.stringify({ type: 'auth_error', reason: 'invalid_token' }));
          ws.close();
        }
        return;
      }

      // ── Device (ESP32): MAC — unchanged ───────────────────────────────────
      if (msg.mac) {
        clearTimeout(authTimeout);
        ws.authenticated = true;
        ws.role          = 'device';
        ws.deviceId      = msg.mac.replace(/:/g, '').toUpperCase();

        const previous = devices.get(ws.deviceId);
        devices.set(ws.deviceId, {
          ws,
          lastSeen: Date.now(),
          packetCount: 0,
        });
        // One live socket per MAC. Close the old one after the map points at
        // this socket, so the old close handler does not delete the new session.
        if (previous?.ws && previous.ws !== ws) {
          console.log(`[DEVICE REPLACE] deviceId=${ws.deviceId} closing previous connection`);
          previous.ws.close();
        }
        console.log(`[AUTH OK] DEVICE | deviceId=${ws.deviceId} | mac=${msg.mac} | devices=${devices.size}`);
        ws.send(JSON.stringify({ type: 'auth_ok', deviceId: ws.deviceId }));
        return;
      }

      // ── Auth without token or mac ──────────────────────────────────────────
      console.warn('[AUTH FAIL] No token or mac in auth message');
      ws.send(JSON.stringify({ type: 'auth_error', reason: 'missing_credentials' }));
      ws.close();
      return;
    }

    // ── Multichannel telemetry → relay + GCS ───────────────────────────────
    // CHANGE: msg.channels is now [{ index, name, samples }, ...]
    if (msg.channels && ws.role === 'device') {
      const { timestamp, channels } = msg;

      if (!Array.isArray(channels) || channels.length === 0) {
        console.warn(`[WARN] Invalid channels from device=${ws.deviceId}`);
        return;
      }

      let sess = devices.get(ws.deviceId);
      if (!sess) {
        console.warn(`[WARN] Session not found for device=${ws.deviceId}, re-registering`);
        sess = { ws, lastSeen: Date.now(), packetCount: 0 };
        devices.set(ws.deviceId, sess);
      }

      sess.packetCount++;
      sess.lastSeen = Date.now();

      // Relay ONLY to the webclient whose deviceMac matches this device
      // (live behavior, unchanged — still sends raw values, not mV, so as
      // not to break what the frontend already consumes)
      const payload = JSON.stringify({ timestamp, channels });
      let relayed = 0;
      for (const client of webClients) {
        if (client.readyState === client.OPEN && client.deviceMac === ws.deviceId) {
          client.send(payload);
          relayed++;
        }
      }

      // NEW: accumulate into the 10s chunk and upload to GCS once complete
      onChannelsPacket(ws.deviceId, timestamp, channels);

      if (sess.packetCount % 10 === 0) {
        // CHANGE: we no longer assume fixed positions [0] and [9] — look up by name
        const v6 = channels.find(c => c.name === 'V6' || c.index === 0)?.samples?.[0] ?? 'N/A';
        const resp = channels.find(c => c.name === 'Resp' || c.index === 8)?.samples?.[0] ?? 'N/A';
        console.log(`[DATA] device=${ws.deviceId} | ts=${timestamp} | V6[0]=${v6} | Resp[0]=${resp} | channels=${channels.length} | relay→${relayed} clients`);
      }
    }

    // BP is a separate frame, not a waveform channel. Relay a rebuilt array only.
    if (ws.role === 'device' && Array.isArray(msg) && msg.length === 3 && msg[0] === 'BP') {
      const sys = Number(msg[1]);
      const dia = Number(msg[2]);
      if (!Number.isFinite(sys) || !Number.isFinite(dia)) return;
      if (sys < 60 || sys > 260 || dia < 30 || dia > 160 || !(dia < sys)) return;

      const now = Date.now();
      if (!ws.bpRelayAt) ws.bpRelayAt = [];
      ws.bpRelayAt = ws.bpRelayAt.filter((t) => now - t < 1000);
      if (ws.bpRelayAt.length >= 2) return;
      ws.bpRelayAt.push(now);

      const payload = JSON.stringify(['BP', String(sys), String(dia)]);
      for (const client of webClients) {
        if (client.readyState === client.OPEN && client.deviceMac === ws.deviceId) {
          client.send(payload);
        }
      }
    }
  });

  ws.on('close', () => {
    if (ws.role === 'device') {
      const deviceId = ws.deviceId;
      const current = deviceId ? devices.get(deviceId) : null;
      // A newer socket already replaced this MAC. Leave that session alone.
      if (current && current.ws !== ws) {
        console.log(`[-] DEVICE stale connection closed: ${deviceId}`);
        return;
      }
      devices.delete(deviceId);
      chunkBuffers.delete(deviceId); // TODO: today the in-progress partial chunk is lost; see fault-tolerance note in the proposal
      console.log(`[-] DEVICE disconnected: ${deviceId} | devices=${devices.size}`);

      // Tell matching web clients the patch stream ended — otherwise the UI
      // stays "CONNECTED" forever (browser WS to this server is still open).
      if (deviceId) {
        const notice = JSON.stringify({ type: 'device_disconnected', deviceId });
        let notified = 0;
        for (const client of webClients) {
          if (client.readyState === client.OPEN && client.deviceMac === deviceId) {
            client.send(notice);
            notified++;
          }
        }
        if (notified > 0) {
          console.log(`[NOTIFY] device_disconnected → ${notified} webclient(s) for ${deviceId}`);
        }
      }
    } else if (ws.role === 'webclient') {
      webClients.delete(ws);
      console.log(`[-] WEBCLIENT disconnected uid=${ws.uid} | webclients=${webClients.size}`);
    }
  });

  ws.on('error', (err) => {
    console.error(`[ERR] role=${ws.role ?? 'no-auth'} | ${err.message}`);
  });
});

// Status log every 30s
setInterval(() => {
  console.log(`[STATUS] devices=${devices.size} | webclients=${webClients.size}`);
  for (const [id, s] of devices) {
    const secsAgo = Math.round((Date.now() - s.lastSeen) / 1000);
    const chunkProgress = chunkBuffers.get(id)?.packetCount ?? 0;
    console.log(`  · ${id} — last seen ${secsAgo}s ago | packets=${s.packetCount} | chunk progress=${chunkProgress}/${PACKETS_PER_CHUNK}`);
  }
}, 30_000);
