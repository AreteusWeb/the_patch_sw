import { getMotionHistory, type MotionSample } from './motionReading';
import { TRACE_LINE_WIDTH } from './waveformTraceStyle';
import {
  SWEEP_GAP_BREAK_MS,
  SWEEP_WINDOW_MS,
  isInEraseGap,
  sampleIsDrawable,
  sweepX,
} from './sweepGeometry';

/** Resting 1 g sits in the lower third. A fall above this raises the top. */
const BASE_MAX_G = 3;

export interface MotionSweepPlacement {
  cursorTime: number;
  windowMs: number;
  gapPx: number;
  cursorX: number;
}

function yAt(value: number, max: number, bandTop: number, bandH: number): number {
  const range = max > 0 ? max : 1;
  let norm = value / range;
  if (norm < 0) norm = 0;
  else if (norm > 1) norm = 1;
  return bandTop + (1 - norm) * bandH;
}

function scaleMax(rows: readonly MotionSample[], from: number, to: number): number {
  let peak = BASE_MAX_G;
  for (let i = from; i < to; i++) {
    const v = rows[i].mag;
    if (v > peak) peak = v;
  }
  return peak > BASE_MAX_G ? peak * 1.08 : BASE_MAX_G;
}

/**
 * One magnitude trace. With a sweep placement it shares the ECG cursor.
 * Without one, the newest samples sit on the right, one per pixel, like the scrolling strip.
 */
export function paintMotionLane(
  ctx: CanvasRenderingContext2D,
  traceLeft: number,
  traceWidth: number,
  drawTop: number,
  drawableH: number,
  color: string,
  lineWidth: number,
  sweep?: MotionSweepPlacement | null,
  scrollCount?: number,
): void {
  const rows = getMotionHistory();
  const n = rows.length;
  if (n === 0 || !(traceWidth > 0) || !(drawableH > 0)) return;

  const width = lineWidth > 0 ? lineWidth : TRACE_LINE_WIDTH;
  ctx.strokeStyle = color;
  ctx.globalAlpha = 1;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();

  if (sweep && Number.isFinite(sweep.cursorTime)) {
    const { cursorTime, windowMs, gapPx, cursorX } = sweep;
    const win = windowMs || SWEEP_WINDOW_MS;
    let peak = BASE_MAX_G;
    for (let i = 0; i < n; i++) {
      if (!sampleIsDrawable(rows[i].at, cursorTime, win)) continue;
      if (rows[i].mag > peak) peak = rows[i].mag;
    }
    const max = peak > BASE_MAX_G ? peak * 1.08 : BASE_MAX_G;
    let pen = false;
    let prevX = 0;
    let prevT = 0;
    for (let i = 0; i < n; i++) {
      const row = rows[i];
      if (!sampleIsDrawable(row.at, cursorTime, win)) {
        if (pen) {
          ctx.stroke();
          ctx.beginPath();
          pen = false;
        }
        continue;
      }
      const xRel = sweepX(row.at, win, traceWidth);
      if (isInEraseGap(xRel, cursorX, gapPx, traceWidth)) {
        if (pen) {
          ctx.stroke();
          ctx.beginPath();
          pen = false;
        }
        continue;
      }
      const x = traceLeft + xRel;
      const y = yAt(row.mag, max, drawTop, drawableH);
      if (!pen) {
        ctx.moveTo(x, y);
        pen = true;
      } else if (xRel + 0.5 < prevX || row.at - prevT > SWEEP_GAP_BREAK_MS) {
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
      prevX = xRel;
      prevT = row.at;
    }
    if (pen) ctx.stroke();
    return;
  }

  const count = Math.max(2, Math.floor(scrollCount ?? traceWidth));
  const take = Math.min(n, count);
  if (take < 2) return;
  const start = n - take;
  const max = scaleMax(rows, start, n);
  const step = traceWidth / Math.max(count - 1, 1);
  for (let i = 0; i < take; i++) {
    const x = traceLeft + traceWidth - (take - 1 - i) * step;
    const y = yAt(rows[start + i].mag, max, drawTop, drawableH);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}
