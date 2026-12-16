/**
 * Browser stand-in for mock/mock-esp32-ui.cjs.
 * The button feeds packets straight into the monitor (handlePacket).
 * The WebSocket sender below is kept and not called, so nothing is written
 * to the server or the ECG bucket from this path.
 */
import { WS_URL } from './appConfig';
import useStore from '../store/useStore';
import { mockAccelChunk, type MockAccelChunk } from './mockMotion';

export const MOCK_PATCH_MAC = 'AA:BB:CC:DD:EE:FF';

const ADC_VAL_MAX = 8388607;
const ADC_VAL_MAX_MV = 1200;
const SAMPLE_RATE_HZ = 250;
const PHASE_SECONDS = 60;
const SAMPLES_PER_PACKET = 25;
const PACKET_INTERVAL_MS = 100;

const CHANNEL_NAMES = [
  'V6', 'V5', 'V4', 'V3', 'V2', 'V1', 'Lead II', 'Lead I', 'Resp', 'PPG',
] as const;

// One row per lead. Amplitudes are mV for P, Q, R, S, T.
// 'Lead III' is intentionally absent — add a row here when that channel exists.
const LEAD_MORPHOLOGY: Record<string, { p: number; q: number; r: number; s: number; t: number }> = {
  'Lead I':  { p: 0.08, q: -0.04, r: 0.55, s: -0.10, t: 0.16 },
  'Lead II': { p: 0.12, q: -0.08, r: 1.05, s: -0.22, t: 0.25 },
  V1:        { p: 0.05, q: -0.02, r: 0.18, s: -0.85, t: -0.10 },
  V2:        { p: 0.05, q: -0.02, r: 0.40, s: -0.95, t: 0.08 },
  V3:        { p: 0.06, q: -0.04, r: 0.75, s: -0.50, t: 0.18 },
  // V4 → V6: R grows, each q stays small, T changes a little.
  V4:        { p: 0.06, q: -0.03, r: 0.72, s: -0.26, t: 0.16 },
  V5:        { p: 0.07, q: -0.05, r: 0.98, s: -0.14, t: 0.23 },
  V6:        { p: 0.08, q: -0.02, r: 1.18, s: -0.06, t: 0.30 },
};

// Fraction of the beat. R stays the tallest positive spike on Lead II so the
// existing heart-rate estimator still locks onto it.
const WAVE_SHAPE = {
  p: { center: 0.05, width: 0.018 },
  q: { center: 0.12, width: 0.010 },
  r: { center: 0.15, width: 0.014 },
  s: { center: 0.19, width: 0.011 },
  t: { center: 0.36, width: 0.040 },
} as const;

// ppgMv is the pulse height above the diastolic floor, in mV. Peak-to-peak
// over 1 s stays this value, so estimateSpO2 still lands on 98 / 95 / 97 / 96.
// Formula, not modified: 88 + (pp / 1200) * 2500.
// One minute each. Resp steps through normal (14, 16), orange (22) and red (30)
// so the number changes color the same way heart rate does.
const VITAL_PHASES = [
  { hr: 72, resp: 16, spo2: 98, ppgMv: 4.8 },
  { hr: 108, resp: 22, spo2: 95, ppgMv: 3.36 },
  { hr: 64, resp: 30, spo2: 97, ppgMv: 4.32 },
  { hr: 82, resp: 14, spo2: 96, ppgMv: 3.84 },
];

// Half a second at each edge. A longer ramp would hold the middle of the
// minute far enough from 72/108/64/82 that the 3 s estimator would round
// away from the phase target. The small plateau offset keeps the 60 s average.
const RAMP_SECONDS = 0.5;

export function isMockPatchMac(mac: string | null | undefined): boolean {
  const clean = String(mac || '').replace(/[^A-Fa-f0-9]/g, '').toUpperCase();
  return clean === 'AABBCCDDEEFF';
}

function phaseIndex(index: number): number {
  const n = VITAL_PHASES.length;
  return ((index % n) + n) % n;
}

function phaseMeanHr(index: number): number {
  return VITAL_PHASES[phaseIndex(index)].hr;
}

/**
 * Plateau sits off the phase target so the cosine ramps, which meet the
 * neighboring phase at the midpoint, still average to 72 / 108 / 64 / 82.
 */
function rampOffset(index: number): number {
  const cur = phaseMeanHr(index);
  const prev = phaseMeanHr(index - 1);
  const next = phaseMeanHr(index + 1);
  return -(RAMP_SECONDS / (4 * (PHASE_SECONDS - RAMP_SECONDS))) * (prev + next - 2 * cur);
}

function hrAt(tSec: number): number {
  const index = Math.floor(tSec / PHASE_SECONDS);
  const u = tSec - index * PHASE_SECONDS;
  const cur = phaseMeanHr(index);
  const prev = phaseMeanHr(index - 1);
  const next = phaseMeanHr(index + 1);
  const lo = (prev + cur) / 2;
  const mid = cur + rampOffset(index);
  const hi = (cur + next) / 2;
  const B = RAMP_SECONDS;
  if (u < B) {
    return lo + (mid - lo) * (1 - Math.cos(Math.PI * u / B)) / 2;
  }
  if (u > PHASE_SECONDS - B) {
    const x = (u - (PHASE_SECONDS - B)) / B;
    return mid + (hi - mid) * (1 - Math.cos(Math.PI * x)) / 2;
  }
  return mid;
}

function respAt(tSec: number): number {
  return VITAL_PHASES[phaseIndex(Math.floor(tSec / PHASE_SECONDS))].resp;
}

function ppgMvAt(tSec: number): number {
  return VITAL_PHASES[phaseIndex(Math.floor(tSec / PHASE_SECONDS))].ppgMv;
}

/** Integral of hrAt from the start of a phase to offset u (seconds). */
function integralHr(u: number, index: number): number {
  const cur = phaseMeanHr(index);
  const prev = phaseMeanHr(index - 1);
  const next = phaseMeanHr(index + 1);
  const lo = (prev + cur) / 2;
  const mid = cur + rampOffset(index);
  const hi = (cur + next) / 2;
  const B = RAMP_SECONDS;
  const ramp = (from: number, to: number, x: number) =>
    ((from + to) / 2) * x - (to - from) * (B / (2 * Math.PI)) * Math.sin(Math.PI * x / B);
  const first = ramp(lo, mid, B);
  if (u <= B) return ramp(lo, mid, u);
  if (u <= PHASE_SECONDS - B) return first + mid * (u - B);
  const lastX = u - (PHASE_SECONDS - B);
  return first + mid * (PHASE_SECONDS - 2 * B) + ramp(mid, hi, lastX);
}

let beatsCachePhase = 0;
let beatsCache = 0;

function resetBeatClock(): void {
  beatsCachePhase = 0;
  beatsCache = 0;
}

/** Beats since t=0. Fractional part is the position inside the current beat. */
function beatsAt(tSec: number): number {
  if (tSec < beatsCachePhase * PHASE_SECONDS) resetBeatClock();
  const index = Math.floor(tSec / PHASE_SECONDS);
  while (beatsCachePhase < index) {
    beatsCache += phaseMeanHr(beatsCachePhase) * PHASE_SECONDS / 60;
    beatsCachePhase++;
  }
  return beatsCache + integralHr(tSec - index * PHASE_SECONDS, index) / 60;
}

function mvToRaw(mv: number): number {
  const raw = Math.round((mv / ADC_VAL_MAX_MV) * ADC_VAL_MAX);
  return Math.max(-0x800000, Math.min(0x7fffff, raw));
}

function waveBump(phase: number, center: number, width: number): number {
  let d = phase - center;
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  return Math.exp(-(d * d) / (2 * width * width));
}

function simEcgMv(beatPhase: number, name: string): number {
  const morph = LEAD_MORPHOLOGY[name];
  if (!morph) return 0;
  let v = 0;
  (Object.keys(WAVE_SHAPE) as (keyof typeof WAVE_SHAPE)[]).forEach((key) => {
    const shape = WAVE_SHAPE[key];
    v += morph[key] * waveBump(beatPhase, shape.center, shape.width);
  });
  return v;
}

/** Diastolic floor. The pulse height ppgMv sits on top of this, so peak-to-peak is unchanged. */
const PPG_BASELINE_MV = 1.6;

/**
 * One continuous pleth over the whole beat: steep foot, rounded crest,
 * dicrotic notch on the way down, then a long tail into the next beat.
 * Returns baseline + a wave whose min is 0 and max is 1, times ppgMv.
 * `shape` only deepens the notch (0.82–1). It does not change the crest or the floor.
 */
function simPpgMv(beatPhase: number, hr: number, ppgMv: number, shape: number): number {
  const beatSec = 60 / Math.max(hr, 1);
  const sinceR = beatPhase * beatSec - WAVE_SHAPE.r.center * beatSec;
  const x = sinceR < 0 ? sinceR + beatSec : sinceR;
  const delay = 0.16;
  const rise = Math.min(0.12, beatSec * 0.28);
  let u = x - delay;
  if (u < 0) u += beatSec;
  let v: number;
  if (u < rise) {
    v = Math.sin((u / rise) * Math.PI / 2);
  } else {
    const fall = Math.max(beatSec - rise, 0.05);
    const f = Math.min((u - rise) / fall, 1);
    const k = 3.2;
    const decay = (Math.exp(-k * f) - Math.exp(-k)) / (1 - Math.exp(-k));
    const sec = u - rise;
    const dip = Math.exp(-(((sec - 0.18) / 0.05) ** 2));
    const rebound = Math.exp(-(((sec - 0.32) / 0.08) ** 2));
    const window = Math.sin(Math.PI * f);
    // Notch is a fraction of the local height, so a fast heart rate cannot pull the wave down to the floor.
    v = decay * (1 + window * shape * (-0.55 * dip + 0.38 * rebound));
    if (v < 0) v = 0;
    if (v > 1) v = 1;
  }
  return PPG_BASELINE_MV + v * ppgMv;
}

/** Slow baseline at the breath rate, plus a very small ~25–45 Hz fuzz. ECG only. */
function ecgArtifactMv(tSec: number, sampleIndex: number): number {
  const wander = 0.04 * Math.sin((2 * Math.PI * respAt(tSec) * tSec) / 60);
  const hf = 0.012 * Math.sin(sampleIndex * 0.63) + 0.008 * Math.sin(sampleIndex * 1.17);
  return wander + hf;
}

function sampleMv(name: string, sampleIndex: number): number {
  const t = sampleIndex / SAMPLE_RATE_HZ;
  const hr = hrAt(t);
  // Respiratory sinus arrhythmia, in beats. The sine averages to 0, so the
  // beat count over a phase stays on the smoothed HR. Neighboring R–R
  // intervals differ by a few tens of milliseconds; the 3 s estimator still
  // rounds to the phase target.
  const rsa = 0.007 * Math.sin((2 * Math.PI * respAt(t) * t) / 60);
  let beatPhase = (beatsAt(t) + rsa) % 1;
  if (beatPhase < 0) beatPhase += 1;
  const wobble = Math.sin(sampleIndex * 0.37) * 0.004;
  if (name === 'Resp') {
    return Math.sin(t * 2 * Math.PI * respAt(t) / 60) * 2.2 + wobble;
  }
  if (name === 'PPG') {
    const shape = 0.82 + 0.18 * (0.5 + 0.5 * Math.sin(beatsAt(t) * 2.3));
    return simPpgMv(beatPhase, hr, ppgMvAt(t), shape) + wobble;
  }
  return simEcgMv(beatPhase, name) + ecgArtifactMv(t, sampleIndex);
}

function sampleForChannel(name: string, sampleIndex: number): number {
  return mvToRaw(sampleMv(name, sampleIndex));
}

type Listener = (running: boolean) => void;

export type MockWavePacket = {
  timestamp: number;
  channels: { index: number; name: string; samples: number[] }[];
  /** Mock only. x, y, z in g. Not an ECG channel and not sent to the bucket. */
  accel?: MockAccelChunk;
};

type PacketSink = (packet: MockWavePacket) => void;

let socket: WebSocket | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let sampleCounter = 0;
let running = false;
let packetSink: PacketSink | null = null;
const listeners = new Set<Listener>();

/** useWebSocket registers this so local packets share the live rings and sweep. */
export function setMockPacketSink(sink: PacketSink | null): void {
  packetSink = sink;
}

function buildPacket(): MockWavePacket {
  const start = sampleCounter;
  const channels = CHANNEL_NAMES.map((name, index) => {
    const samples: number[] = [];
    for (let s = 0; s < SAMPLES_PER_PACKET; s++) {
      samples.push(sampleForChannel(name, start + s));
    }
    return { index, name, samples };
  });
  sampleCounter += SAMPLES_PER_PACKET;
  return {
    timestamp: Date.now(),
    channels,
    accel: mockAccelChunk(start, SAMPLES_PER_PACKET),
  };
}

function emit() {
  for (const listener of listeners) listener(running);
}

function clearPackets() {
  if (timer != null) {
    clearInterval(timer);
    timer = null;
  }
}

export function isMockSignalRunning(): boolean {
  return running;
}

export function subscribeMockSignal(listener: Listener): () => void {
  listeners.add(listener);
  listener(running);
  return () => listeners.delete(listener);
}

function sendPacket(ws: WebSocket) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(buildPacket()));
}

/**
 * Unused. Kept so the old device-socket path (auth + GCS chunks) can be
 * turned back on without rewriting it. The button calls startMockPatchSignal.
 */
function startMockPatchSignalOverWebSocket(): void {
  if (running || socket) return;
  sampleCounter = 0;
  resetBeatClock();
  running = true;
  emit();

  const ws = new WebSocket(WS_URL);
  socket = ws;

  ws.onopen = () => {
    if (socket !== ws) return;
    ws.send(JSON.stringify({ type: 'auth', mac: MOCK_PATCH_MAC }));
  };

  ws.onmessage = (event) => {
    if (socket !== ws) return;
    let msg: { type?: string };
    try {
      msg = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (msg.type === 'auth_ok' && timer == null) {
      timer = setInterval(() => sendPacket(ws), PACKET_INTERVAL_MS);
    } else if (msg.type === 'auth_error') {
      stopMockPatchSignal();
    }
  };

  ws.onerror = () => {
    if (socket === ws) stopMockPatchSignal();
  };

  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    clearPackets();
    if (running) {
      running = false;
      emit();
    }
  };
}

/** Local demo. Does not open a device socket and does not call addEvent. */
export function startMockPatchSignal(): void {
  if (running) return;
  sampleCounter = 0;
  resetBeatClock();
  running = true;
  emit();
  useStore.getState().setIsSimulatedStream(true);

  const pump = () => {
    if (!running) return;
    // handlePacket clears this flag unless its own simulator interval is set.
    useStore.getState().setIsSimulatedStream(true);
    packetSink?.(buildPacket());
    if (running) useStore.getState().setIsSimulatedStream(true);
  };
  pump();
  timer = setInterval(pump, PACKET_INTERVAL_MS);
}

export function stopMockPatchSignal(): void {
  clearPackets();
  const ws = socket;
  socket = null;
  const wasRunning = running;
  running = false;
  if (wasRunning) emit();
  if (ws && ws.readyState !== WebSocket.CLOSED) ws.close();
  if (wasRunning) {
    const store = useStore.getState();
    store.setIsSimulatedStream(false);
    if (store.isConnected) {
      store.setConnected(false);
      store.setConnectionStatus('Disconnected');
    }
  }
}
