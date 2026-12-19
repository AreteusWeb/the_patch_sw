/**
 * Stand-in accelerometer for the mock patch. Not a waveform channel.
 * Each 100 ms chunk carries x, y, z in g, gravity included, at the ECG rate.
 * The graph plots the magnitude. The activity word is the phase being played
 * and is what the right sidebar shows. It is not a classifier.
 */

export type MotionActivity = 'Sitting' | 'Walking' | 'Lying down' | 'Running' | 'Fallen';

const SAMPLE_RATE_HZ = 250;

const PHASES: { activity: MotionActivity; seconds: number }[] = [
  { activity: 'Sitting', seconds: 12 },
  { activity: 'Walking', seconds: 16 },
  { activity: 'Lying down', seconds: 12 },
  { activity: 'Running', seconds: 16 },
  { activity: 'Fallen', seconds: 8 },
];

const CYCLE_SECONDS = PHASES.reduce((sum, phase) => sum + phase.seconds, 0);

export interface MockAccelChunk {
  unit: 'g';
  activity: MotionActivity;
  samples: number[][];
}

function phaseAt(tSec: number): { activity: MotionActivity; into: number } {
  let t = tSec % CYCLE_SECONDS;
  if (t < 0) t += CYCLE_SECONDS;
  for (const phase of PHASES) {
    if (t < phase.seconds) return { activity: phase.activity, into: t };
    t -= phase.seconds;
  }
  return { activity: 'Sitting', into: 0 };
}

function axes(tSec: number, activity: MotionActivity, into: number): [number, number, number] {
  const noise = 0.012 * Math.sin(tSec * 17.3) + 0.008 * Math.sin(tSec * 9.7);
  if (activity === 'Sitting') return [noise, noise * 0.6, 1 + noise];
  if (activity === 'Lying down') return [noise, 1 + noise * 0.4, noise * 0.5];
  if (activity === 'Walking') {
    const w = Math.sin(2 * Math.PI * 1.8 * tSec);
    return [0.16 * w, 0.09 * Math.cos(2 * Math.PI * 1.8 * tSec), 1 + 0.38 * w];
  }
  if (activity === 'Running') {
    const w = Math.sin(2 * Math.PI * 3 * tSec);
    return [0.4 * w, 0.22 * Math.cos(2 * Math.PI * 3 * tSec), 1 + 0.95 * w];
  }
  if (into < 0.28) {
    const hit = Math.sin(Math.PI * (into / 0.28));
    return [0.6 * hit, 0.45 * hit, 1 + 5.2 * hit];
  }
  return [noise, 1 + noise, noise * 0.4];
}

/** `count` samples starting at `startSample`, on the same 250 Hz clock as the ECG mock. */
export function mockAccelChunk(startSample: number, count: number): MockAccelChunk {
  const samples: number[][] = [];
  let activity: MotionActivity = 'Sitting';
  for (let i = 0; i < count; i++) {
    const t = (startSample + i) / SAMPLE_RATE_HZ;
    const phase = phaseAt(t);
    activity = phase.activity;
    const [x, y, z] = axes(t, phase.activity, phase.into);
    samples.push([x, y, z]);
  }
  return { unit: 'g', activity, samples };
}
