import { getBpHistory, type BpSample } from './bpReading';
import { BP_DIA_TRACE_COLOR, TRACE_LINE_WIDTH } from './waveformTraceStyle';
import {
  SWEEP_GAP_BREAK_MS,
  SWEEP_WINDOW_MS,
  isInEraseGap,
  sampleIsDrawable,
  sweepX,
} from './sweepGeometry';

/** Below this, a flat reading stays near the middle of its half. */
const MIN_SPAN = 8;
/** How often a held reading is resampled so the cursor gap can cut it. */
const HOLD_STEP_MS = 40;
/**
 * A reading bridges only to the next one when that next one arrives on time.
 * A pause is longer than this, so the stroke breaks the same way the ECG does.
 */
const HOLD_MAX_MS = 1_500;

/** Same cursor and window as the ECG sweep. Omit to park the trace on the newest reading. */
export interface BpSweepPlacement {
  cursorTime: number;
  windowMs: number;
  gapPx: number;
  cursorX: number;
}

function yAt(
  value: number,
  min: number,
  max: number,
  bandTop: number,
  bandH: number,
): number {
  const range = max - min || 1;
  let norm = (value - min) / range;
  if (norm < 0) norm = 0;
  else if (norm > 1) norm = 1;
  return bandTop + (1 - norm) * bandH;
}

/**
 * SYS (top half) and DIA (bottom half) on the same sweep as the other traces.
 * A reading is held until the next one, so the slow series still moves with the cursor.
 */
export function paintBpTrendLane(
  ctx: CanvasRenderingContext2D,
  traceLeft: number,
  traceWidth: number,
  drawTop: number,
  drawableH: number,
  sysColor: string,
  lineWidth: number,
  sweep?: BpSweepPlacement | null,
): void {
  const rows = getBpHistory();
  const n = rows.length;
  if (n === 0 || !(traceWidth > 0) || !(drawableH > 0)) return;

  const newest = rows[n - 1];
  const cursorTime = sweep?.cursorTime ?? newest.at;
  const windowMs = sweep?.windowMs ?? SWEEP_WINDOW_MS;
  const gapPx = sweep?.gapPx ?? 0;
  const cursorX = sweep?.cursorX ?? sweepX(cursorTime, windowMs, traceWidth);
  if (!Number.isFinite(cursorTime)) return;

  const width = lineWidth > 0 ? lineWidth : TRACE_LINE_WIDTH;
  const gap = Math.min(6, drawableH * 0.12);
  const half = Math.max(1, (drawableH - gap) / 2);

  const stroke = (pick: 'sys' | 'dia', color: string, bandTop: number, bandH: number) => {
    let lo = Infinity;
    let hi = -Infinity;
    let any = false;
    for (let i = 0; i < n; i++) {
      if (!sampleIsDrawable(rows[i].at, cursorTime, windowMs)) continue;
      any = true;
      const v = rows[i][pick];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!any) return;
    const span = Math.max(hi - lo, MIN_SPAN);
    const mid = (lo + hi) / 2;
    const pad = span * 0.18;
    const min = mid - span / 2 - pad;
    const max = mid + span / 2 + pad;

    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 1;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    let pen = false;
    let prevX = 0;
    let prevT = 0;

    const plot = (t: number, v: number) => {
      if (!sampleIsDrawable(t, cursorTime, windowMs)) {
        if (pen) {
          ctx.stroke();
          ctx.beginPath();
          pen = false;
        }
        return;
      }
      const xRel = sweepX(t, windowMs, traceWidth);
      if (isInEraseGap(xRel, cursorX, gapPx, traceWidth)) {
        if (pen) {
          ctx.stroke();
          ctx.beginPath();
          pen = false;
        }
        return;
      }
      const x = traceLeft + xRel;
      const y = yAt(v, min, max, bandTop, bandH);
      if (!pen) {
        ctx.moveTo(x, y);
        pen = true;
      } else if (xRel + 0.5 < prevX || t - prevT > SWEEP_GAP_BREAK_MS) {
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
      prevX = xRel;
      prevT = t;
    };

    for (let i = 0; i < n; i++) {
      const row = rows[i];
      const nextAt = i + 1 < n ? rows[i + 1].at : cursorTime;
      if (nextAt <= cursorTime - windowMs) continue;
      let t = row.at;
      if (t < cursorTime - windowMs) t = cursorTime - windowMs;
      const end = nextAt - row.at <= HOLD_MAX_MS ? nextAt : row.at;
      const stop = Math.min(end, cursorTime);
      if (stop < t) continue;
      plot(t, row[pick]);
      for (let u = t + HOLD_STEP_MS; u < stop; u += HOLD_STEP_MS) plot(u, row[pick]);
      if (stop > t) plot(stop, row[pick]);
    }
    if (pen) ctx.stroke();
  };

  stroke('sys', sysColor, drawTop, half);
  stroke('dia', BP_DIA_TRACE_COLOR, drawTop + half + gap, half);
}
