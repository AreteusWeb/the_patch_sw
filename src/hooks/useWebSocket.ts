/**
 * useWebSocket.ts
 *
 * Understands the real format sent by server.cjs:
 *   { timestamp, channels: [ { index, name, samples: number[] }, ... ] }
 * where `name` is one of: 'Lead I', 'Lead II', 'V1'..'V6', 'Resp', 'PPG'
 * (Temperature is not sent yet — confirmed by Axel, 2026-07-14. A slot is
 * reserved for it below so nothing needs to be reshuffled once it arrives.)
 * `samples` arrive as raw ADC counts (24-bit), not mV.
 *
 * CHANGE (2026-07-20): 'Lead III' removed entirely, per decision — the
 * hardware never sends it, and it was previously being derived on the
 * client (Lead III = Lead II − Lead I) even though nobody asked for a
 * derived/synthetic lead. Removing it means every downstream slot index
 * shifts down by one compared to the previous version of this file.
 *
 * ─── Slot layout (10 real + 1 reserved) ─────────────────────────────────
 *   0 Lead I    1 Lead II   2 V1   3 V2   4 V3   5 V4   6 V5   7 V6
 *   8 Resp      9 PPG       10 Temp (RESERVED — device does not send this
 *                                    yet; slot stays at 0 until it does)
 *
 * What else this version does, same as before:
 * - handlePacket recognizes packets by CHANNEL NAME instead of position.
 * - Raw → mV conversion uses 24-bit sign extension, matching Axel's viewer.js.
 *   (server.cjs does not sign-extend yet — worth reporting to Axel/backend,
 *   since it may be corrupting negative values in GCS chunks.)
 * - HR is calculated from Lead II (standard clinical choice for R-peak detection).
 * - Temperature is NOT invented from waveform samples (sensor still pending).
 *   Blood pressure is not derived from ECG/PPG. A ["BP", sys, dia] message
 *   is handled in onmessage (not handlePacket) and stored as SYS/DIA.
 * - The simulator (SIMULATOR section) is left intact. It still sends the
 *   legacy positional format; handlePacket reads it as a fallback so nothing
 *   breaks if startSim() is re-enabled. Its fake Temp channel (old index 6)
 *   is now routed into the reserved Temp slot, purely so you can visually
 *   test that slot's wiring before the real sensor exists — it is NOT real
 *   data and should not be mistaken for it.
 * - 60Hz notch filter (biquad IIR, Q=20), toggled via store's
 *   `notchFilterEnabled`. NOTE: this field was not present in the useStore.ts
 *   you shared earlier — confirm it's been added, otherwise the toggle is a
 *   no-op (filter simply never activates, doesn't crash).
 */

import { useEffect, useRef, useState, useCallback } from 'react';
import useStore from '../store/useStore';
import type { EventType } from '../store/useStore';
import { auth } from '../lib/firebase';
import { WS_URL, IS_LOCAL_MODE, SWEEP_GRAPH_ENABLED } from '../lib/appConfig';
import { sweepFeed } from '../lib/sweepFeed';
import { isMockPatchMac, isMockSignalRunning, setMockPacketSink } from '../lib/mockPatchSignal';
import { installMockBp } from '../lib/mockVitals';
import { applyBpReading, clearMockBpOnRealPacket } from '../lib/bpReading';
import { ingestMockAccel } from '../lib/motionReading';
import { discardMockStoreReadings } from '../lib/discardMockSession';
import { parseBpValues } from '../lib/parseBp';
import { realPacketArrived } from './useMockAutoStart';
import { SWEEP_SAMPLE_PERIOD_MS, resolvePacketStartMs } from '../lib/sweepGeometry';
import {
  EMPTY_VITALS_TREND,
  TREND_HISTORY_EXPOSED_SEC,
  type VitalsTrend,
} from '../lib/vitalsTrend';
// ─── Config ───────────────────────────────────────────────────────────────────
// CHANGE: WS_URL is no longer hard-coded here — it comes from appConfig.ts,
// which reads VITE_WS_URL (or uses a default based on VITE_APP_MODE). This
// allows pointing at a local server (ws://localhost:8080/ws) without code changes.

// 1 hour @ 250Hz = 900,000 samples per channel
const BUFFER_SIZE = 900_000;

// ─── Real channel mapping (name → fixed slot in `waveforms`) ───────────────

// CHANGE: exported so WaveformContainer.tsx (and anything else that needs
// the lead list / dropdown) reads from a single source of truth instead of
// hardcoding its own array that can drift out of sync with this file.
export const LEADS = ['Lead I', 'Lead II', 'V1', 'V2', 'V3', 'V4', 'V5', 'V6'] as const;

const RESP_SLOT = 8;
const PPG_SLOT = 9;
const TEMP_SLOT = 10; // RESERVED — no real data yet, see file header
const TOTAL_SLOTS = 11;

// CHANGE: exported name → slot map for the 8 ECG leads specifically (what
// the dropdown needs). Kept separate from CHANNEL_NAME_TO_SLOT below
// (which also includes Resp/PPG/Temp) so consumers that only care about
// leads don't have to filter out non-ECG entries themselves.
export const LEAD_CHANNEL_INDEX: Record<string, number> = {
  'Lead I': 0,
  'Lead II': 1,
  'V1': 2,
  'V2': 3,
  'V3': 4,
  'V4': 5,
  'V5': 6,
  'V6': 7,
};

// Real channel name (as sent by server.cjs) → slot in `waveforms`.
const CHANNEL_NAME_TO_SLOT: Record<string, number> = {
  ...LEAD_CHANNEL_INDEX,
  'Resp': RESP_SLOT,
  'PPG': PPG_SLOT,
  'Temp': TEMP_SLOT, // reserved — see file header. Safe to keep here even
                      // though the device never sends it yet: handlePacket
                      // only pushes samples when a channel with this name
                      // actually arrives, so this slot just stays at 0
                      // until Axel wires up the real sensor.
};

// Visible samples per slot (indices 0-10, matching the layout above)
const VIEW_SIZES = [750, 750, 750, 750, 750, 750, 750, 750, 150, 150, 150];
const DECIMATE   = [1, 1, 1, 1, 1, 1, 1, 1, 5, 5, 1];

// Min/max ranges for WaveformCanvas, in mV (already converted).
// TODO: these are reasonable initial values for surface ECG (~±2mV) and
// Resp/PPG; adjust based on the real connected device if a trace looks
// clipped or flat. Temp range is a placeholder (°C) — revisit once the
// real channel's units/scale are confirmed with Axel.
export const CH_RANGES: [number, number][] = [
  [-2, 2],   // 0 Lead I
  [-2, 2],   // 1 Lead II
  [-2, 2],   // 2 V1
  [-2, 2],   // 3 V2
  [-2, 2],   // 4 V3
  [-2, 2],   // 5 V4
  [-2, 2],   // 6 V5
  [-2, 2],   // 7 V6
  [-5, 5],   // 8 Resp
  [-0.4, 8.4], // 9 PPG — room under the diastolic floor and above the crest
  [30, 42],  // 10 Temp (RESERVED — placeholder range, unused until real data arrives)
];

// ─── Raw ADC (24-bit) → mV conversion ─────────────────────────────────────
const ADC_VREF_MV = 1200;
const ADC_MAX_VAL = 8388607; // 2^23 - 1

function rawToMv(rawValue: number): number {
  let v = rawValue;
  if (v > 0x7FFFFF) v -= 0x1000000; // sign-extend 24-bit two's complement
  if (v === ADC_MAX_VAL) return 0;  // sensor not connected (floating pin) → treat as flat
  return (v / ADC_MAX_VAL) * ADC_VREF_MV;
}

// ─── 60Hz Notch Filter (ported from Axel's viewer.js) ─────────────────────
const NOTCH_FREQ_HZ = 60;
const NOTCH_Q = 20;
const SAMPLING_RATE = 250; // Hz — matches the device's ADC (25 samples/100ms)

class NotchFilter {
  private b0 = 0; private b1 = 0; private b2 = 0;
  private a1 = 0; private a2 = 0;
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  private initialized = false;

  constructor(sampleRate: number, notchFreq: number, qFactor: number) {
    const w0 = 2.0 * Math.PI * notchFreq / sampleRate;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2.0 * qFactor);

    const b0 = 1.0, b1 = -2.0 * cosW0, b2 = 1.0;
    const a0 = 1.0 + alpha, a1 = -2.0 * cosW0, a2 = 1.0 - alpha;

    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  reset() {
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
    this.initialized = false;
  }

  process(x: number): number {
    if (!this.initialized) {
      this.x1 = this.x2 = this.y1 = this.y2 = x;
      this.initialized = true;
      return x;
    }
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2
             - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

// ─── Ring Buffer using Float32Array ────────────────────────────────────────

class RingBuffer {
  private buf: Float32Array;
  private ptr = 0;
  private _size = 0;

  constructor(private capacity: number) {
    this.buf = new Float32Array(capacity);
  }

  push(value: number) {
    this.buf[this.ptr] = value;
    this.ptr = (this.ptr + 1) % this.capacity;
    if (this._size < this.capacity) this._size++;
  }

  slice(n: number): Float32Array {
    const count = Math.min(n, this._size);
    const out = new Float32Array(count);
    const start = (this.ptr - count + this.capacity) % this.capacity;
    for (let i = 0; i < count; i++) {
      out[i] = this.buf[(start + i) % this.capacity];
    }
    return out;
  }

  sliceAt(n: number, offsetSamples: number): Float32Array {
    if (this._size === 0) return new Float32Array(n);
    const maxOffset = Math.max(0, this._size - n);
    const clampedOffset = Math.min(offsetSamples, maxOffset);
    const count = Math.min(n, this._size);
    const out = new Float32Array(count);
    const endPtr = (this.ptr - clampedOffset + this.capacity) % this.capacity;
    const start = (endPtr - count + this.capacity) % this.capacity;
    for (let i = 0; i < count; i++) {
      out[i] = this.buf[(start + i) % this.capacity];
    }
    return out;
  }

  get size() { return this._size; }

  clear() {
    this.ptr = 0;
    this._size = 0;
  }
}

// ─── Vitals Estimation Helpers ────────────────────────────────────────────────

function estimateHR(buf: Float32Array): number {
  if (buf.length < 100) return 0;
  let max = -Infinity;
  for (let i = 0; i < buf.length; i++) if (buf[i] > max) max = buf[i];
  const threshold = max * 0.55;
  const peaks: number[] = [];
  for (let i = 1; i < buf.length - 1; i++) {
    if (buf[i] > threshold && buf[i] >= buf[i - 1] && buf[i] >= buf[i + 1]) {
      peaks.push(i);
      i += 40;
    }
  }
  if (peaks.length < 2) return 0;
  let totalDist = 0;
  for (let i = 1; i < peaks.length; i++) totalDist += (peaks[i] - peaks[i - 1]);
  return Math.round(15000 / (totalDist / (peaks.length - 1)));
}

function estimateSpO2(buf: Float32Array): number {
  if (buf.length < 10) return 98;
  let max = -Infinity, min = Infinity;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] > max) max = buf[i];
    if (buf[i] < min) min = buf[i];
  }
  // buf is already in mV; the expected swing range is much smaller than raw counts.
  // TODO: calibrate this threshold/scale with the real PPG from the device.
  if (max - min < 0.02) return 98;
  return Math.min(100, Math.round((88 + ((max - min) / ADC_VREF_MV) * 2500) * 10) / 10);
}

/**
 * Returns null when the rate can't be estimated. It used to return 16, which
 * the UI showed as if it were a real reading.
 */
/** 12 s. A normal breath is ~4 s, so 6 s of samples often held only one crossing and the rate came back blank. */
const RESP_ESTIMATE_SAMPLES = 3_000;

function estimateResp(buf: Float32Array): number | null {
  if (buf.length < 200) return null;
  const crossings: number[] = [];
  for (let i = 1; i < buf.length; i++) {
    if (buf[i - 1] < 0 && buf[i] >= 0) crossings.push(i);
  }
  if (crossings.length < 2) return null;
  let totalDist = 0;
  for (let i = 1; i < crossings.length; i++) totalDist += (crossings[i] - crossings[i - 1]);
  const rate = Math.round(15000 / (totalDist / (crossings.length - 1)));
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

// ─── SIMULATOR ────────────────────────────────────────────────────────────────
// Left intact — still sends the legacy positional format (channels: number[][]).
// handlePacket below still reads that format as a fallback in case startSim()
// is re-enabled.

type SimMode =
  | 'normal'
  | 'tachycardia' | 'bradycardia'
  | 'spo2_drop'
  | 'hyperthermia' | 'hypothermia'
  | 'tachypnea' | 'bradypnea'
  | 'hypertension' | 'hypotension';

const SIM_EVENTS: Array<{ mode: SimMode; type: EventType; label: string; severity: 'high' | 'medium' }> = [
  { mode: 'tachycardia', type: 'tachycardia', label: 'Elevated HR', severity: 'high' },
  { mode: 'bradycardia', type: 'bradycardia', label: 'Low HR', severity: 'high' },
  { mode: 'spo2_drop', type: 'spo2_drop', label: 'Low SpO2', severity: 'high' },
  { mode: 'hyperthermia', type: 'hyperthermia', label: 'High Temp', severity: 'medium' },
  { mode: 'hypothermia', type: 'hypothermia', label: 'Low Temp', severity: 'high' },
  { mode: 'tachypnea', type: 'tachypnea', label: 'High Resp Rate', severity: 'medium' },
  { mode: 'bradypnea', type: 'bradypnea', label: 'Low Resp Rate', severity: 'high' },
  { mode: 'hypertension', type: 'hypertension', label: 'High BP', severity: 'high' },
  { mode: 'hypotension', type: 'hypotension', label: 'Low BP', severity: 'high' },
];

const SIM_PARAMS: Record<SimMode, { hr: number; resp: number; temp: number; spo2: number; sys: number; dia: number }> = {
  normal:       { hr: 75,  resp: 16, temp: 36.6, spo2: 98, sys: 118, dia: 75 },
  tachycardia:  { hr: 135, resp: 20, temp: 36.8, spo2: 96, sys: 132, dia: 84 },
  bradycardia:  { hr: 40,  resp: 14, temp: 36.5, spo2: 97, sys: 105, dia: 65 },
  spo2_drop:    { hr: 82,  resp: 24, temp: 36.6, spo2: 84, sys: 125, dia: 80 },
  hyperthermia: { hr: 98,  resp: 21, temp: 39.4, spo2: 97, sys: 128, dia: 82 },
  hypothermia:  { hr: 50,  resp: 10, temp: 34.2, spo2: 95, sys: 100, dia: 62 },
  tachypnea:    { hr: 90,  resp: 28, temp: 37.1, spo2: 94, sys: 120, dia: 78 },
  bradypnea:    { hr: 68,  resp: 8,  temp: 36.5, spo2: 96, sys: 115, dia: 74 },
  hypertension: { hr: 88,  resp: 18, temp: 36.8, spo2: 97, sys: 155, dia: 98 },
  hypotension:  { hr: 105, resp: 20, temp: 36.4, spo2: 96, sys: 82,  dia: 52 },
};

const simState = { hr: 75, resp: 16, temp: 36.6, spo2: 98, sys: 118, dia: 75 };

function simEcg(t: number, hr: number): number {
  const phase = (t * hr / 60) % 1;
  let v = 0;
  if (phase < 0.04)       v = 0.15 * Math.sin(phase / 0.04 * Math.PI);
  else if (phase < 0.10)  v = -0.10 * Math.sin((phase - 0.04) / 0.06 * Math.PI);
  else if (phase < 0.18)  v = 0.85 * Math.sin((phase - 0.10) / 0.08 * Math.PI);
  else if (phase < 0.22)  v = -0.25 * Math.sin((phase - 0.18) / 0.04 * Math.PI);
  else if (phase < 0.38)  v = 0.12 * Math.sin((phase - 0.22) / 0.16 * Math.PI);
  return Math.round((v + (Math.random() - 0.5) * 0.015) * 2_000_000);
}

function simPpg(t: number, hr: number, spo2: number): number {
  const phase = (t * hr / 60) % 1;
  const amplitude = Math.max(0.01, (spo2 - 88) / 25);
  return Math.round((Math.pow(Math.sin(phase * Math.PI), 2) * amplitude + Math.random() * 0.01) * 8_000_000);
}

function simResp(t: number, resp: number): number {
  return Math.round(Math.sin(t * 2 * Math.PI * resp / 60) * 7_000_000);
}

function buildSimPacket(t: number, mode: SimMode) {
  const p = SIM_PARAMS[mode];
  simState.hr   += (p.hr   - simState.hr)   * 0.02 + (Math.random() - 0.5) * 0.5;
  simState.resp += (p.resp - simState.resp) * 0.02 + (Math.random() - 0.5) * 0.2;
  simState.temp += (p.temp - simState.temp) * 0.02 + (Math.random() - 0.5) * 0.02;
  simState.spo2 += (p.spo2 - simState.spo2) * 0.02 + (Math.random() - 0.5) * 0.2;
  simState.sys  += (p.sys  - simState.sys)  * 0.02 + (Math.random() - 0.5) * 0.5;
  simState.dia  += (p.dia  - simState.dia)  * 0.02 + (Math.random() - 0.5) * 0.5;
  simState.spo2  = Math.min(100, Math.max(0, simState.spo2));

  const dt = 1 / 250;
  // OLD 8-channel positional format (unchanged): 0-3 ecg variants,
  // 4 resp, 5 ppg, 6 temp (fake), 7 bp (fake).
  const channels: number[][] = Array.from({ length: 8 }, () => []);
  for (let s = 0; s < 25; s++) {
    const ts = t + s * dt;
    channels[0].push(simEcg(ts, simState.hr));
    channels[1].push(Math.round(simEcg(ts, simState.hr) * 0.85));
    channels[2].push(Math.round(simEcg(ts, simState.hr) * 0.65));
    channels[3].push(Math.round(simEcg(ts, simState.hr) * -0.5));
    channels[4].push(simResp(ts, simState.resp));
    channels[5].push(simPpg(ts, simState.hr, simState.spo2));
    channels[6].push(Math.round(simState.temp * 100_000 + (Math.random() - 0.5) * 500));
    channels[7].push(Math.round(simState.sys * 1000 + simState.dia));
  }
  return { timestamp: Math.round(t * 1000), channels };
}

// ─── END SIMULATOR ────────────────────────────────────────────────────────────

// ─── WebSocket Hook ───────────────────────────────────────────────────────────

/** Resolves once Firebase has a signed-in user. A single null callback is not enough. */
function waitForAuthUser(): Promise<import('firebase/auth').User | null> {
  if (!auth) return Promise.resolve(null);
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  return new Promise((resolve) => {
    const timeout = window.setTimeout(() => {
      unsub();
      resolve(auth.currentUser);
    }, 4000);
    const unsub = auth.onAuthStateChanged((user) => {
      if (!user) return;
      window.clearTimeout(timeout);
      unsub();
      resolve(user);
    });
  });
}

installMockBp();

export const useWebSocket = () => {
  const setConnected        = useStore(s => s.setConnected);
  const setConnectionStatus = useStore(s => s.setConnectionStatus);
  const simulationMode      = useStore(s => s.simulationMode);
  const updateVitals        = useStore(s => s.updateVitals);
  const addAlert            = useStore(s => s.addAlert);
  const addEvent            = useStore(s => s.addEvent);
  const historyOffset       = useStore(s => s.historyOffset);
  const deviceMac           = useStore(s => s.deviceMac);
  const currentUser         = useStore(s => s.currentUser);
  const currentUserId       = currentUser?.uid ?? null;
  const currentUserAnonymous = Boolean(currentUser?.isAnonymous);
  const prevDeviceMacRef   = useRef(deviceMac);
  const notchFilterEnabled  = useStore(s => s.notchFilterEnabled);

  const [waveforms, setWaveforms] = useState<number[][]>(
    VIEW_SIZES.map(n => new Array(n).fill(0))
  );
  /** Seconds of waveform history currently in the ring buffers (for scrubber range). */
  const [bufferedSeconds, setBufferedSeconds] = useState(0);
  const bufferedSecondsRef = useRef(0);

  const rings  = useRef<RingBuffer[]>(Array.from({ length: TOTAL_SLOTS }, () => new RingBuffer(BUFFER_SIZE)));
  /** Lead II points pushed this stream session. Ring size caps at 1h; this does not. */
  const sessionPtsRef = useRef(0);
  const sessionOpenRef = useRef(false);
  const [sessionSampleCount, setSessionSampleCount] = useState<number | null>(null);
  const wsRef  = useRef<WebSocket | null>(null);
  const simRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const simTime = useRef(0);

  const notchFilters = useRef<NotchFilter[]>(
    Array.from({ length: TOTAL_SLOTS }, () => new NotchFilter(SAMPLING_RATE, NOTCH_FREQ_HZ, NOTCH_Q))
  );

  useEffect(() => {
    notchFilters.current.forEach(f => f.reset());
  }, [notchFilterEnabled]);

  // New device: drop the previous patient's sweep so it cannot linger for one
  // window. A quiet stream does NOT clear — the cursor just pauses.
  useEffect(() => {
    if (!SWEEP_GRAPH_ENABLED) return;
    sweepFeed.reset();
  }, [deviceMac]);

  const LEAD_II_SLOT = LEAD_CHANNEL_INDEX['Lead II'];

  const closeSampleSession = useCallback(() => {
    sessionOpenRef.current = false;
    sessionPtsRef.current = 0;
    setSessionSampleCount(null);
  }, []);

  const addSessionPoints = useCallback((n: number) => {
    if (n <= 0) return;
    // First samples after disconnect / device change = new session.
    if (!sessionOpenRef.current) {
      sessionOpenRef.current = true;
      sessionPtsRef.current = 0;
    }
    sessionPtsRef.current += n;
    setSessionSampleCount(sessionPtsRef.current);
  }, []);

  // ── Process incoming packets — supports BOTH formats ─────────────────────
  const handlePacket = useCallback((packet: { timestamp: number; channels: unknown[] }) => {
    const notchOn = useStore.getState().notchFilterEnabled;
    let receivedSamples = false;
    let leadIIPts = 0;

    // Sweep feed is written only when the flag is on, so the scroll path's
    // sample loop stays a ring push. Timestamps are the packet clock (first
    // sample) plus index / 250 Hz — the charts never see this array.
    let sweepStartMs: number | null = null;
    let sweepPerf = 0;
    if (SWEEP_GRAPH_ENABLED) {
      let sampleCount = 0;
      const chs = packet.channels;
      for (let i = 0; i < chs.length; i++) {
        const entry = chs[i] as { samples?: unknown[] } | unknown[] | null;
        if (!entry) continue;
        const len = Array.isArray(entry)
          ? entry.length
          : Array.isArray(entry.samples) ? entry.samples.length : 0;
        if (len > sampleCount) sampleCount = len;
      }
      if (sampleCount > 0) {
        const anchor = resolvePacketStartMs(
          packet.timestamp,
          SWEEP_SAMPLE_PERIOD_MS,
          Date.now(),
          sweepFeed.lastSampleTimeMs,
        );
        if (anchor.reset) sweepFeed.reset();
        sweepStartMs = anchor.startMs;
        sweepPerf = performance.now();
      }
    }

    packet.channels.forEach((ch, i) => {
      // ── Real format (server.cjs / device): { index, name, samples } ────────
      if (ch && typeof ch === 'object' && !Array.isArray(ch) && 'name' in (ch as any)) {
        const named = ch as { name: string; samples: number[] };
        const slot = CHANNEL_NAME_TO_SLOT[named.name];
        if (slot === undefined || !Array.isArray(named.samples)) return; // unknown/unsent channel
        const ring = rings.current[slot];
        const filter = notchFilters.current[slot];
        const samples = named.samples;
        for (let si = 0; si < samples.length; si++) {
          const mv = rawToMv(samples[si]);
          const filtered = notchOn ? filter.process(mv) : mv;
          ring.push(filtered);
          if (sweepStartMs != null) {
            sweepFeed.write(slot, sweepStartMs + si * SWEEP_SAMPLE_PERIOD_MS, filtered, sweepPerf);
          }
        }
        if (named.samples.length > 0) receivedSamples = true;
        if (slot === LEAD_II_SLOT) leadIIPts += named.samples.length;
        return;
      }

      // ── Legacy format (simulator): positional arrays, no names ─────────────
      if (Array.isArray(ch)) {
        // CHANGE: renumbered to match the new 11-slot layout (no Lead III).
        // ch6 (the simulator's fake temp channel) is routed into the
        // reserved Temp slot purely so you can visually confirm that slot's
        // wiring works before the real sensor exists — it is NOT real data.
        const legacyToSlot: Record<number, number> = {
          0: 0,           // Lead I
          1: 1,           // Lead II
          2: 2,           // V1
          3: 3,           // V2
          4: RESP_SLOT,
          5: PPG_SLOT,
          6: TEMP_SLOT,   // simulator's fake temp → reserved Temp slot (test-only)
        };
        const slot = legacyToSlot[i];
        if (slot === undefined) return; // ch7 (fake bp) has no real slot — ignored
        const ring = rings.current[slot];
        const filter = notchFilters.current[slot];
        for (let si = 0; si < ch.length; si++) {
          const filtered = notchOn ? filter.process(ch[si]) : ch[si];
          ring.push(filtered);
          if (sweepStartMs != null) {
            sweepFeed.write(slot, sweepStartMs + si * SWEEP_SAMPLE_PERIOD_MS, filtered, sweepPerf);
          }
        }
        if (ch.length > 0) receivedSamples = true;
        if (slot === LEAD_II_SLOT) leadIIPts += ch.length;
      }
    });

    addSessionPoints(leadIIPts);

    // Patch is "connected" only once live sensor samples arrive — not on WS auth alone.
    if (receivedSamples) {
      const store = useStore.getState();
      const now = Date.now();
      store.setLastRealDataAt(now);
      if (store.isSimulatedStream && !simRef.current) {
        store.setIsSimulatedStream(false);
      }
      if (!store.isConnected) {
        store.setConnected(true);
        store.setConnectionStatus('Stable');
      }
    }
  }, [addSessionPoints]);

  /**
   * Stream watchdog: the browser WS to Cloud Run stays open when only the
   * mock/patch dies. Without this (or a server `device_disconnected` notify),
   * isConnected would stay true forever and the UI would never go STALE.
   * Packets arrive ~every 100ms; 2.5s of silence ⇒ treat as disconnected.
   */
  const STREAM_SILENCE_MS = 2_500;
  useEffect(() => {
    const id = window.setInterval(() => {
      const store = useStore.getState();
      if (!store.isConnected) return;
      if (store.lastRealDataAt == null) return;
      if (Date.now() - store.lastRealDataAt < STREAM_SILENCE_MS) return;
      store.setConnected(false);
      store.setConnectionStatus('Disconnected');
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  const historyOffsetRef = useRef(historyOffset);
  useEffect(() => { historyOffsetRef.current = historyOffset; }, [historyOffset]);

  // Pause freeze only (desktop Pause button). Scrubber sets historyOffset
  // directly and must not be overwritten by this ticker.
  const viewEpochRef = useRef<number | null>(null);
  const pauseFrozenRef = useRef(false);
  const pauseTickerRef = useRef(false);

  useEffect(() => {
    let prevLive = useStore.getState().isLive;
    let prevOffset = useStore.getState().historyOffset;

    const unsub = useStore.subscribe((state) => {
      historyOffsetRef.current = state.historyOffset;

      if (state.isLive || state.historyOffset === 0) {
        viewEpochRef.current = null;
        pauseFrozenRef.current = false;
      } else if (prevLive && !state.isLive) {
        pauseFrozenRef.current = true;
        viewEpochRef.current = Date.now() - state.historyOffset * 1000;
      } else if (
        !pauseTickerRef.current &&
        state.historyOffset !== prevOffset
      ) {
        // User scrubber/seek — fixed offset, no auto-advance
        pauseFrozenRef.current = false;
        viewEpochRef.current = null;
      }

      prevLive = state.isLive;
      prevOffset = state.historyOffset;
    });
    return unsub;
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      if (!pauseFrozenRef.current || viewEpochRef.current == null) return;
      if (useStore.getState().isLive) return;
      const offset = Math.min(3600, Math.max(0, (Date.now() - viewEpochRef.current) / 1000));
      pauseTickerRef.current = true;
      useStore.setState({ historyOffset: offset, isLive: false });
      pauseTickerRef.current = false;
      historyOffsetRef.current = offset;
    }, 250);
    return () => clearInterval(id);
  }, []);

  const prevVitals = useRef({ hr: 0, spo2: 0, resp: 0 });
  // Snapshots keyed by ring sample count so scrub offset maps 1:1 to past vitals
  const vitalsHistoryRef = useRef<Array<{ atSize: number; hr: number; spo2: number; rr: number | null }>>([]);
  const MAX_VITAL_SNAPS = 3600;
  /** Recent slice of vitalsHistoryRef for the sidebar trend charts (state so they re-render). */
  const [vitalsTrend, setVitalsTrend] = useState<VitalsTrend>(EMPTY_VITALS_TREND);

  const getTrend = useCallback((curr: number, prev: number, margin: number): 'up' | 'down' | 'stable' => {
    if (prev === 0) return 'stable';
    if (curr > prev + margin) return 'up';
    if (curr < prev - margin) return 'down';
    return 'stable';
  }, []);

  const lookupVitalsAtSize = useCallback((targetSize: number) => {
    const hist = vitalsHistoryRef.current;
    if (hist.length === 0) return null;
    let lo = 0;
    let hi = hist.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (hist[mid].atSize < targetSize) lo = mid + 1;
      else hi = mid;
    }
    const a = hist[Math.max(0, lo - 1)];
    const b = hist[lo];
    return Math.abs(a.atSize - targetSize) <= Math.abs(b.atSize - targetSize) ? a : b;
  }, []);

  const applyDisplayVitals = useCallback((hr: number, spo2: number, rr: number | null) => {
    const hrTrend   = getTrend(hr, prevVitals.current.hr, 1);
    const spo2Trend = getTrend(spo2, prevVitals.current.spo2, 0.5);
    const rrTrend   = rr == null ? 'stable' : getTrend(rr, prevVitals.current.resp, 1);
    prevVitals.current = { hr, spo2, resp: rr ?? 0 };

    if (hr > 0) {
      updateVitals({
        heartRate: {
          value: hr,
          trend: hrTrend,
          severity: hr > 120 || hr < 45 ? 'critical' : hr > 100 || hr < 55 ? 'moderate' : 'normal',
        }
      });
      if (!useStore.getState().hasRealData) {
        useStore.getState().setHasRealData(true);
      }
    }

    updateVitals({
      spo2: {
        value: spo2,
        trend: spo2Trend,
        severity: spo2 < 90 ? 'critical' : spo2 < 94 ? 'moderate' : 'normal',
      },
      // Unestimable respiration shows '--' (same convention as temperature)
      // instead of a made-up 16 that looks like a real reading.
      respirationRate: {
        value: rr ?? '--',
        trend: rrTrend,
        severity: rr == null
          ? 'normal'
          : rr > 25 || rr < 10
            ? 'critical'
            : rr > 20 || rr < 12
              ? 'moderate'
              : 'normal',
      },
    });
  }, [getTrend, updateVitals]);

  // Instant vitals update when the scrubber moves (don't wait for the 1s tick)
  useEffect(() => {
    if (historyOffset <= 0) return;

    const leadIIRing = rings.current[LEAD_CHANNEL_INDEX['Lead II']];
    const respRing   = rings.current[RESP_SLOT];
    const ppgRing    = rings.current[PPG_SLOT];
    const availSec = Math.floor(leadIIRing.size / 250);
    const offsetSec = Math.min(historyOffset, availSec);
    if (offsetSec <= 0) return;

    const offsetSamples = Math.round(offsetSec * 250);
    const pastHr   = estimateHR(leadIIRing.sliceAt(750, offsetSamples));
    const pastSpo2 = estimateSpO2(ppgRing.sliceAt(250, offsetSamples));
    const pastRr   = estimateResp(respRing.sliceAt(RESP_ESTIMATE_SAMPLES, offsetSamples));
    const snap = lookupVitalsAtSize(Math.max(0, leadIIRing.size - offsetSamples));

    applyDisplayVitals(
      pastHr > 0 ? pastHr : (snap?.hr ?? 0),
      snap && pastSpo2 === 98 ? snap.spo2 : pastSpo2,
      pastRr ?? snap?.rr ?? null,
    );
  }, [historyOffset, lookupVitalsAtSize, applyDisplayVitals]);

  // ── Render Loop + Vitals Estimation @ 30fps ─────────────────────────────────
  useEffect(() => {
    let last = 0;
    let vitalTick = 0;
    let frameId: number;

    const tick = (now: number) => {
      frameId = requestAnimationFrame(tick);
      if (now - last < 33) return;
      last = now;

      const leadIISize = rings.current[LEAD_CHANNEL_INDEX['Lead II']].size;
      const availSec = Math.floor(leadIISize / 250);
      if (availSec !== bufferedSecondsRef.current) {
        // keep scrubber range in sync with real buffer (not a fixed 1h span)
        bufferedSecondsRef.current = availSec;
        setBufferedSeconds(availSec);
      }

      // Clamp to what's actually buffered — scrubbing past the buffer looks empty/frozen
      const offsetSec = Math.min(historyOffsetRef.current, availSec);
      const offsetSamples = Math.round(offsetSec * 250);
      if (offsetSec !== historyOffsetRef.current && historyOffsetRef.current > 0) {
        historyOffsetRef.current = offsetSec;
        useStore.setState({ historyOffset: offsetSec, isLive: offsetSec === 0 });
      }

      // Waveforms (0-7 leads, 8 Resp, 9 PPG, 10 Temp-reserved)
      const next = rings.current.map((ring, slot) => {
        const viewSize = VIEW_SIZES[slot];
        const dec = DECIMATE[slot];
        const rawNeed = viewSize * dec;

        const raw = offsetSamples === 0
          ? ring.slice(rawNeed)
          : ring.sliceAt(rawNeed, offsetSamples);

        if (dec === 1) return Array.from(raw).slice(-viewSize);

        const out: number[] = [];
        for (let i = 0; i + dec <= raw.length; i += dec) {
          let sum = 0;
          for (let j = 0; j < dec; j++) sum += raw[i + j];
          out.push(sum / dec);
        }
        return out.slice(-viewSize);
      });

      // CHANGE: Lead III derivation removed entirely — per decision, we no
      // longer synthesize a lead the device doesn't send.

      const storeSnap = useStore.getState();
      const patchStreaming = storeSnap.isConnected;
      // Freeze the last captured strip when the patch is offline (no scroll/redraw churn).
      // Scrubbing history still refreshes the view from the ring buffer.
      if (patchStreaming || offsetSec > 0) {
        setWaveforms(next);
      }

      // Vitals every ~1s
      vitalTick++;
      if (vitalTick < 30) return;
      vitalTick = 0;

      const leadIIRing = rings.current[LEAD_CHANNEL_INDEX['Lead II']]; // clinical standard for R-peaks
      const respRing   = rings.current[RESP_SLOT];
      const ppgRing    = rings.current[PPG_SLOT];

      // Always record a live-edge snapshot keyed by ring size for scrub lookup
      const liveHr   = estimateHR(leadIIRing.slice(750));
      const liveSpo2 = estimateSpO2(ppgRing.slice(250));
      const liveRr   = estimateResp(respRing.slice(RESP_ESTIMATE_SAMPLES));

      // Only advance vitals history while samples are still arriving.
      if (patchStreaming) {
        vitalsHistoryRef.current.push({
          atSize: leadIIRing.size,
          hr: liveHr > 0 ? liveHr : prevVitals.current.hr,
          spo2: liveSpo2,
          rr: liveRr,
        });
        if (vitalsHistoryRef.current.length > MAX_VITAL_SNAPS) {
          vitalsHistoryRef.current.splice(0, vitalsHistoryRef.current.length - MAX_VITAL_SNAPS);
        }
        const recent = vitalsHistoryRef.current.slice(-TREND_HISTORY_EXPOSED_SEC);
        setVitalsTrend({
          hr: recent.map(p => (p.hr > 0 ? p.hr : null)),
          spo2: recent.map(p => p.spo2),
          rr: recent.map(p => p.rr),
        });
      }

      let hr = liveHr;
      let spo2 = liveSpo2;
      let rr = liveRr;

      // While scrubbing: re-estimate from the waveform window at that offset
      // (primary), then fall back to a recorded snapshot if estimation fails.
      if (offsetSec > 0) {
        const pastHr   = estimateHR(leadIIRing.sliceAt(750, offsetSamples));
        const pastSpo2 = estimateSpO2(ppgRing.sliceAt(250, offsetSamples));
        const pastRr   = estimateResp(respRing.sliceAt(RESP_ESTIMATE_SAMPLES, offsetSamples));
        const targetSize = Math.max(0, leadIIRing.size - offsetSamples);
        const snap = lookupVitalsAtSize(targetSize);

        hr   = pastHr > 0 ? pastHr : (snap?.hr ?? hr);
        spo2 = pastSpo2;
        rr   = pastRr ?? snap?.rr ?? null;
        if (snap && pastSpo2 === 98) spo2 = snap.spo2;
        applyDisplayVitals(hr, spo2, rr);
        return;
      }

      // LIVE edge only — keep last vitals frozen while STALE / waiting for patch.
      if (!patchStreaming) return;

      applyDisplayVitals(hr, spo2, rr);

      // New clinical alerts only while a real device is streaming (not DEMO).
      // No SpO2 alert on purpose: estimateSpO2 is an uncalibrated estimate from
      // a single PPG channel (see its TODO). It must not raise clinical alerts
      // until the hardware has a dual-wavelength (red + IR) sensor.
      if (!storeSnap.isSimulatedStream) {
        if (hr > 120)          addAlert({ timestamp: new Date().toLocaleTimeString(), message: `Elevated HR: ${hr} BPM`, severity: 'high' });
        if (hr > 0 && hr < 45) addAlert({ timestamp: new Date().toLocaleTimeString(), message: `Low HR: ${hr} BPM`, severity: 'high' });
      }
    };

    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [addAlert, applyDisplayVitals, lookupVitalsAtSize]);

  // ── WebSocket + Simulator Fallback ─────────────────────────────────────────
  useEffect(() => {
    let reconnect: ReturnType<typeof setTimeout>;
    // Auth refusals close the socket on purpose. Do not start the 5 s retry.
    let noRetry = false;
    useStore.getState().setDeviceNotOwnedHint(false);

    const stopSim = () => {
      if (simRef.current) { clearInterval(simRef.current); simRef.current = null; }
      if (!isMockSignalRunning()) useStore.getState().setIsSimulatedStream(false);
    };

    const startSim = () => {
      if (simRef.current) return;
      useStore.getState().setIsSimulatedStream(true);
      setConnected(true);
      setConnectionStatus('Stable');

      let activeEvent: typeof SIM_EVENTS[0] | null = null;
      let ticksLeft = 0;
      let nextEventIn = 400 + Math.floor(Math.random() * 200);
      let ticksSinceEvent = 0;

      simRef.current = setInterval(() => {
        simTime.current += 0.1;
        ticksSinceEvent++;

        if (activeEvent && ticksLeft > 0) {
          ticksLeft--;
          if (ticksLeft === 0) {
            activeEvent = null;
            nextEventIn = 800 + Math.floor(Math.random() * 800);
            ticksSinceEvent = 0;
          }
        } else if (!activeEvent && ticksSinceEvent >= nextEventIn) {
          activeEvent = SIM_EVENTS[Math.floor(Math.random() * SIM_EVENTS.length)];
          ticksLeft = 300;
          ticksSinceEvent = 0;
          addEvent({
            type: activeEvent.type,
            label: activeEvent.label,
            severity: activeEvent.severity,
            timestampEpoch: Date.now(),
          });
        }

        const currentMode = activeEvent ? activeEvent.mode : (simulationMode as SimMode);
        handlePacket(buildSimPacket(simTime.current, currentMode));
      }, 100);
    };

    // Leaving the mock must not leave its samples as the real Patch's "last data".
    const previousMac = prevDeviceMacRef.current;
    prevDeviceMacRef.current = deviceMac;
    if (
      previousMac !== deviceMac &&
      isMockPatchMac(previousMac) &&
      !isMockPatchMac(deviceMac)
    ) {
      discardMockStoreReadings();
      for (const ring of rings.current) ring.clear();
      vitalsHistoryRef.current = [];
      setWaveforms(VIEW_SIZES.map((n) => new Array(n).fill(0)));
      bufferedSecondsRef.current = 0;
      setBufferedSeconds(0);
      setVitalsTrend(EMPTY_VITALS_TREND);
    }

    // New device = new sample session. WS reconnect alone does not reset.
    closeSampleSession();

    const spectatorBlocked = () => {
      const mac = useStore.getState().deviceMac;
      const user = useStore.getState().currentUser;
      // The demo feeds packets locally. Guests cannot own a Patch.
      if (isMockPatchMac(mac)) return true;
      if (!IS_LOCAL_MODE && (!user || user.isAnonymous)) return true;
      return false;
    };

    const connect = () => {
      if (spectatorBlocked() || noRetry) return;
      if (!isMockSignalRunning()) {
        setConnected(false);
        setConnectionStatus('Connecting');
        useStore.getState().setIsSimulatedStream(false);
      }
      // Keep hasRealData / lastRealDataAt so UI can show STALE last values
      // while waiting for the patch (WAITING FOR PATCH).
      const ws = new WebSocket(WS_URL);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = async () => {
        stopSim();
        setConnectionStatus('Connecting');

        // Local mode: no login/Firebase — the server (also in local mode)
        // accepts this handshake without a token. If the server were in cloud
        // mode, it rejects this explicitly (see auth-provider on the backend).
        if (IS_LOCAL_MODE) {
          ws.send(JSON.stringify({ type: 'auth', local: true, deviceMac: deviceMac ?? '' }));
          return;
        }

        const user = await waitForAuthUser();

        if (!user || wsRef.current !== ws) {
          if (wsRef.current === ws) {
            console.warn('[WS] onopen: no authenticated user, closing');
            ws.close();
          }
          return;
        }

        try {
          const token = await user.getIdToken(true);
          if (ws.readyState !== WebSocket.OPEN || wsRef.current !== ws) return;
          ws.send(JSON.stringify({ type: 'auth', token, deviceMac: deviceMac ?? '' }));
        } catch (err) {
          console.error('[WS] Failed to get ID token:', err);
          if (wsRef.current === ws) ws.close();
        }
      };

      const acceptPatchMessage = (msg: unknown) => {
        // BP is its own message, not a waveform channel. Never call handlePacket.
        if (Array.isArray(msg) && msg.length === 3 && msg[0] === 'BP') {
          if (!isMockSignalRunning()) {
            const parsed = parseBpValues(msg[1], msg[2]);
            if (parsed) applyBpReading(parsed.sys, parsed.dia, false);
          }
          return;
        }

        if (!msg || typeof msg !== 'object') return;
        const record = msg as { channels?: unknown; type?: string };

        if (record.channels) {
          if (isMockSignalRunning()) {
            // Demo owns the trace. Drop the live frame so it cannot clear
            // isSimulatedStream or draw on top of the mock.
          } else {
            realPacketArrived();
            useStore.getState().setIsSimulatedStream(false);
            clearMockBpOnRealPacket();
            handlePacket(msg as { timestamp: number; channels: unknown[] });
          }
        }

        if (record.type === 'auth_ok' && !isMockSignalRunning()) {
          // WS authenticated — still waiting for the physical patch to stream data.
          setConnected(false);
          setConnectionStatus('Connecting');
        }

        if (record.type === 'auth_error') {
          const reason = (record as { reason?: string }).reason;
          if (reason === 'device_not_owned' || reason === 'anonymous_not_allowed') {
            noRetry = true;
            const mac = useStore.getState().deviceMac;
            if (reason === 'device_not_owned' && mac && !isMockPatchMac(mac)) {
              useStore.getState().setDeviceNotOwnedHint(true);
            }
          }
        }

        if (record.type === 'device_disconnected' && !isMockSignalRunning()) {
          setConnected(false);
          setConnectionStatus('Disconnected');
          // Keep hasRealData + last vitals → STALE UI (not NO_DATA wipe).
          closeSampleSession();
        }
      };

      ws.onmessage = ({ data }) => {
        if (data instanceof ArrayBuffer) {
          // Binary payloads ignored — auscultation audio is not supported.
          return;
        }
        try {
          acceptPatchMessage(JSON.parse(data as string));
        } catch { /* ignore non-JSON messages */ }
      };

      // Dev builds only. Production strips this assignment, so the injector
      // is not present on a deployed bundle.
      if (import.meta.env.DEV) {
        window.__injectPatchMessage = acceptPatchMessage;
      }

      ws.onclose = () => {
        if (!isMockSignalRunning()) {
          setConnected(false);
          setConnectionStatus('Disconnected');
          useStore.getState().setIsSimulatedStream(false);
        }
        // Keep hasRealData if we still have buffered history — scrubbing
        // past data must keep showing vitals after the stream ends (STALE).
        if (rings.current[LEAD_CHANNEL_INDEX['Lead II']].size === 0) {
          useStore.getState().setHasRealData(false);
          useStore.getState().setLastRealDataAt(null);
        }
        // startSim(); // SIMULATOR — uncomment only for a local fallback without a real device
        if (!noRetry) reconnect = setTimeout(connect, 5000);
      };

      ws.onerror = (err) => {
        console.error('WebSocket error:', err);
      };
    };

    if (!spectatorBlocked()) {
      connect();
    } else if (!isMockSignalRunning()) {
      setConnected(false);
      setConnectionStatus('Disconnected');
    }

    setMockPacketSink((packet) => {
      handlePacket(packet);
      if (packet.accel && isMockSignalRunning()) {
        ingestMockAccel(packet.accel.samples, packet.accel.activity);
      }
    });

    return () => {
      if (import.meta.env.DEV) delete window.__injectPatchMessage;
      setMockPacketSink(null);
      clearTimeout(reconnect);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      }
      stopSim();
    };
  }, [handlePacket, setConnected, setConnectionStatus, simulationMode, deviceMac, currentUserId, currentUserAnonymous, closeSampleSession]);

  useEffect(() => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'set_mode', mode: simulationMode }));
    }
  }, [simulationMode]);

  return { waveforms, bufferedSeconds, sessionSampleCount, vitalsTrend };
};
