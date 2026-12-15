/**
 * Display-only blood pressure. History stays in memory (last 60 readings)
 * so it is not copied into Firestore, the coach snapshot, or localStorage.
 */
import useStore from '../store/useStore';
import { isMockSignalRunning } from './mockPatchSignal';
import { parseBpValues } from './parseBp';
import { sweepFeed } from './sweepFeed';

const HISTORY_MAX = 60;
/** Samples in each half of the comparison. Trend needs both halves. */
const TREND_WINDOW = 8;
/** mmHg. A single-sample wiggle under this stays flat. */
const TREND_THRESHOLD = 2;
const STALE_MS = 5_000;

type Source = 'mock' | 'device';

export type BpSample = { sys: number; dia: number; at: number };

let history: BpSample[] = [];
let source: Source | null = null;
let staleTimer: number | null = null;
const historyListeners = new Set<(rows: readonly BpSample[]) => void>();

function publishHistory(): void {
  const snapshot = history.slice();
  historyListeners.forEach((listener) => listener(snapshot));
}

/** Current series. The desktop strip reads this while it paints. */
export function getBpHistory(): readonly BpSample[] {
  return history;
}

/** Live SYS/DIA series for the BP Trend graph. Not stored in Zustand. */
export function subscribeBpHistory(listener: (rows: readonly BpSample[]) => void): () => void {
  historyListeners.add(listener);
  listener(history.slice());
  return () => {
    historyListeners.delete(listener);
  };
}

function averageSys(rows: { sys: number }[]): number {
  let sum = 0;
  for (const row of rows) sum += row.sys;
  return sum / rows.length;
}

/** Recent window vs the window before it. Flat until both windows exist. */
export function bpTrendFromHistory(
  rows: { sys: number; dia: number }[],
): 'up' | 'down' | 'stable' {
  if (rows.length < TREND_WINDOW * 2) return 'stable';
  const recent = rows.slice(-TREND_WINDOW);
  const prior = rows.slice(-TREND_WINDOW * 2, -TREND_WINDOW);
  const delta = averageSys(recent) - averageSys(prior);
  if (delta > TREND_THRESHOLD) return 'up';
  if (delta < -TREND_THRESHOLD) return 'down';
  return 'stable';
}

function armStaleTimer(): void {
  if (staleTimer != null) window.clearTimeout(staleTimer);
  staleTimer = window.setTimeout(() => {
    staleTimer = null;
    useStore.getState().updateVitals({
      bloodPressure: {
        value: '--',
        unit: 'mmHg',
        trend: 'stable',
        severity: 'normal',
      },
    });
  }, STALE_MS);
}

/**
 * Keep the last number on screen. Used when the mock stops, so BP sits
 * still the way heart rate does, instead of snapping back to "--".
 */
export function holdBpReading(): void {
  if (staleTimer != null) {
    window.clearTimeout(staleTimer);
    staleTimer = null;
  }
}

/** A real waveform ended the demo. Drop a mock reading so it cannot linger. */
export function clearMockBpOnRealPacket(): void {
  if (source === 'mock') clearBpReading();
}

/** Drop the reading and its history. Display returns to "--". */
export function clearBpReading(): void {
  history = [];
  source = null;
  if (staleTimer != null) {
    window.clearTimeout(staleTimer);
    staleTimer = null;
  }
  useStore.getState().updateVitals({
    bloodPressure: {
      value: '--',
      unit: 'mmHg',
      trend: 'stable',
      severity: 'normal',
    },
  });
  publishHistory();
}

/**
 * Same path for the mock clock and a real ["BP", sys, dia] message.
 * `simulated` must match whether the mock is running; a mismatch is ignored.
 */
export function applyBpReading(sys: number, dia: number, simulated: boolean): void {
  if (simulated !== isMockSignalRunning()) return;
  const parsed = parseBpValues(sys, dia);
  if (!parsed) return;

  const next: Source = simulated ? 'mock' : 'device';
  if (source !== next) history = [];
  source = next;
  const clock = sweepFeed.lastSampleTimeMs;
  history.push({
    ...parsed,
    at: clock != null && Number.isFinite(clock) ? clock : Date.now(),
  });
  if (history.length > HISTORY_MAX) {
    history.splice(0, history.length - HISTORY_MAX);
  }

  useStore.getState().updateVitals({
    bloodPressure: {
      value: `${parsed.sys}/${parsed.dia}`,
      unit: 'mmHg',
      trend: bpTrendFromHistory(history),
      severity: 'normal',
    },
  });
  armStaleTimer();
  publishHistory();
}
