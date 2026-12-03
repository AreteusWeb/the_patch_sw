/**
 * Browser stand-in for mock/mock-esp32-ui.cjs.
 * The button feeds packets straight into the monitor (handlePacket).
 * The WebSocket sender below is kept and not called, so nothing is written
 * to the server or the ECG bucket from this path.
 */
import { WS_URL } from './appConfig';
import useStore from '../store/useStore';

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

const LEAD_SCALE: Record<string, number> = {
  'Lead I': 1.0,
  'Lead II': 1.0,
  V1: 0.65,
  V2: 0.75,
  V3: 0.85,
  V4: 0.9,
  V5: 0.95,
  V6: 0.8,
};

// ppgMv is the pulse peak (mV). The live SpO2 estimate is
// 88 + (peakToPeak / 1200) * 2500, so these swings land on 98, 95, 97, 96.
const VITAL_PHASES = [
  { hr: 72, resp: 14, spo2: 98, ppgMv: 4.8 },
  { hr: 108, resp: 22, spo2: 95, ppgMv: 3.36 },
  { hr: 64, resp: 13, spo2: 97, ppgMv: 4.32 },
  { hr: 82, resp: 17, spo2: 96, ppgMv: 3.84 },
];

export function isMockPatchMac(mac: string | null | undefined): boolean {
  const clean = String(mac || '').replace(/[^A-Fa-f0-9]/g, '').toUpperCase();
  return clean === 'AABBCCDDEEFF';
}

function vitalsAtTime(tSec: number) {
  const phase = Math.floor(tSec / PHASE_SECONDS) % VITAL_PHASES.length;
  return VITAL_PHASES[phase];
}

function mvToRaw(mv: number): number {
  const raw = Math.round((mv / ADC_VAL_MAX_MV) * ADC_VAL_MAX);
  return Math.max(-0x800000, Math.min(0x7fffff, raw));
}

function simEcgMv(t: number, hr: number): number {
  const phase = (t * hr / 60) % 1;
  let v = 0;
  if (phase < 0.04) v = 0.15 * Math.sin((phase / 0.04) * Math.PI);
  else if (phase < 0.10) v = -0.10 * Math.sin(((phase - 0.04) / 0.06) * Math.PI);
  else if (phase < 0.18) v = 0.85 * Math.sin(((phase - 0.10) / 0.08) * Math.PI);
  else if (phase < 0.22) v = -0.25 * Math.sin(((phase - 0.18) / 0.04) * Math.PI);
  else if (phase < 0.38) v = 0.12 * Math.sin(((phase - 0.22) / 0.16) * Math.PI);
  return v + (Math.random() - 0.5) * 0.012;
}

function sampleForChannel(name: string, sampleIndex: number): number {
  const t = sampleIndex / SAMPLE_RATE_HZ;
  const { hr, resp, ppgMv } = vitalsAtTime(t);
  if (name === 'Resp') {
    return mvToRaw(Math.sin(t * 2 * Math.PI * resp / 60) * 2.2 + (Math.random() - 0.5) * 0.04);
  }
  if (name === 'PPG') {
    const phase = (t * hr / 60) % 1;
    return mvToRaw(Math.pow(Math.sin(phase * Math.PI), 2) * ppgMv + Math.random() * 0.015);
  }
  return mvToRaw(simEcgMv(t, hr) * (LEAD_SCALE[name] ?? 1));
}

type Listener = (running: boolean) => void;

export type MockWavePacket = {
  timestamp: number;
  channels: { index: number; name: string; samples: number[] }[];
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
  const channels = CHANNEL_NAMES.map((name, index) => {
    const samples: number[] = [];
    for (let s = 0; s < SAMPLES_PER_PACKET; s++) {
      samples.push(sampleForChannel(name, sampleCounter + s));
    }
    return { index, name, samples };
  });
  sampleCounter += SAMPLES_PER_PACKET;
  return { timestamp: Date.now(), channels };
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
