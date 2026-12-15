/**
 * One blood-pressure reading per second while the mock waveform is running.
 * Goes through parseBpValues and applyBpReading, the same path as a real
 * ["BP", sys, dia] message. Does not edit the waveform generator.
 */
import { subscribeMockSignal, isMockSignalRunning } from './mockPatchSignal';
import { applyBpReading, holdBpReading } from './bpReading';
import { parseBpValues } from './parseBp';

/** Short enough that a glance shows the line moving, with a brief hold between slopes. */
const PHASE_SECONDS = 24;
const RAMP_SECONDS = 8;

const BP_PHASES = [
  { sys: 118, dia: 76 },
  { sys: 132, dia: 84 },
  { sys: 112, dia: 72 },
  { sys: 122, dia: 78 },
] as const;

function phaseAt(index: number): { sys: number; dia: number } {
  const n = BP_PHASES.length;
  return BP_PHASES[((index % n) + n) % n];
}

function smooth(from: number, to: number, u: number): number {
  const w = (1 - Math.cos(Math.PI * u)) / 2;
  return from + (to - from) * w;
}

/** Plateau at the phase target, cosine ramp across the edges. */
export function mockBpAt(tSec: number): { sys: number; dia: number } {
  const index = Math.floor(tSec / PHASE_SECONDS);
  const u = tSec - index * PHASE_SECONDS;
  const cur = phaseAt(index);
  const prev = phaseAt(index - 1);
  const next = phaseAt(index + 1);
  let sys = cur.sys;
  let dia = cur.dia;
  if (u < RAMP_SECONDS) {
    const x = u / RAMP_SECONDS;
    sys = smooth((prev.sys + cur.sys) / 2, cur.sys, x);
    dia = smooth((prev.dia + cur.dia) / 2, cur.dia, x);
  } else if (u > PHASE_SECONDS - RAMP_SECONDS) {
    const x = (u - (PHASE_SECONDS - RAMP_SECONDS)) / RAMP_SECONDS;
    sys = smooth(cur.sys, (cur.sys + next.sys) / 2, x);
    dia = smooth(cur.dia, (cur.dia + next.dia) / 2, x);
  }
  return { sys: Math.round(sys), dia: Math.round(dia) };
}

let timer: number | null = null;

function startClock(): void {
  if (timer != null) return;
  const started = performance.now();
  const tick = () => {
    if (!isMockSignalRunning()) return;
    const tSec = (performance.now() - started) / 1000;
    const reading = mockBpAt(tSec);
    const parsed = parseBpValues(reading.sys, reading.dia);
    if (!parsed || !isMockSignalRunning()) return;
    applyBpReading(parsed.sys, parsed.dia, true);
  };
  tick();
  timer = window.setInterval(tick, 1000);
}

function stopClock(): void {
  if (timer != null) {
    window.clearInterval(timer);
    timer = null;
  }
  holdBpReading();
}

let installed = false;

/** Follow mock start/stop. Stopping the mock keeps the last reading on screen. */
export function installMockBp(): void {
  if (installed) return;
  installed = true;
  let active = false;
  subscribeMockSignal((running) => {
    if (running && !active) startClock();
    if (!running && active) stopClock();
    active = running;
  });
}
