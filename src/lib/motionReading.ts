/**
 * Magnitude history for the one motion graph.
 * Samples are stamped on the ECG sweep clock when that clock is running.
 */

import { SWEEP_SAMPLE_PERIOD_MS } from './sweepGeometry';
import { sweepFeed } from './sweepFeed';
import type { MotionActivity } from './mockMotion';

export interface MotionSample {
  mag: number;
  at: number;
}

const HISTORY_MAX = 250 * 8;

let history: MotionSample[] = [];
let activity: MotionActivity | null = null;
const listeners = new Set<() => void>();

export function getMotionHistory(): readonly MotionSample[] {
  return history;
}

export function getMotionActivity(): MotionActivity | null {
  return activity;
}

export function subscribeMotion(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(): void {
  for (const listener of listeners) listener();
}

export function clearMotion(): void {
  if (history.length === 0 && activity == null) return;
  history = [];
  activity = null;
  publish();
}

/**
 * One mock chunk. `samples` are [x, y, z] in g. Magnitude is stored, not the axes.
 * Call after the ECG packet has been written so the stamp matches that packet.
 */
export function ingestMockAccel(samples: number[][], nextActivity: MotionActivity): void {
  const n = samples.length;
  if (n === 0) return;
  const end = sweepFeed.lastSampleTimeMs;
  const endAt = end != null && Number.isFinite(end) ? end : Date.now();
  const startAt = endAt - (n - 1) * SWEEP_SAMPLE_PERIOD_MS;
  for (let i = 0; i < n; i++) {
    const row = samples[i];
    const x = row?.[0] ?? 0;
    const y = row?.[1] ?? 0;
    const z = row?.[2] ?? 0;
    history.push({ mag: Math.sqrt(x * x + y * y + z * z), at: startAt + i * SWEEP_SAMPLE_PERIOD_MS });
  }
  if (history.length > HISTORY_MAX) {
    history = history.slice(history.length - HISTORY_MAX);
  }
  activity = nextActivity;
  publish();
}
