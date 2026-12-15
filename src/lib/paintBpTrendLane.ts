import { getBpHistory, type BpSample } from './bpReading';
import { BP_DIA_TRACE_COLOR, TRACE_LINE_WIDTH } from './waveformTraceStyle';

/** Below this, a flat reading stays near the middle of its half instead of filling it. */
const MIN_SPAN = 8;

function scaleFor(rows: readonly BpSample[], pick: 'sys' | 'dia'): { min: number; max: number } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const row of rows) {
    const v = row[pick];
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const span = Math.max(hi - lo, MIN_SPAN);
  const mid = (lo + hi) / 2;
  const pad = span * 0.18;
  return { min: mid - span / 2 - pad, max: mid + span / 2 + pad };
}

/**
 * SYS (solid) and DIA (lighter) inside one waveform lane.
 * Same stroke and plot box as the ECG / SpO2 / respiration rows.
 * Systolic uses the top half and diastolic the bottom, each fit to its own readings,
 * so the gap between 130 and 80 does not swallow the slope.
 */
export function paintBpTrendLane(
  ctx: CanvasRenderingContext2D,
  traceLeft: number,
  traceWidth: number,
  drawTop: number,
  drawableH: number,
  sysColor: string,
  lineWidth: number,
): void {
  const rows = getBpHistory();
  const n = rows.length;
  if (n === 0) return;

  const width = lineWidth > 0 ? lineWidth : TRACE_LINE_WIDTH;
  const gap = Math.min(6, drawableH * 0.12);
  const half = Math.max(1, (drawableH - gap) / 2);

  const stroke = (pick: 'sys' | 'dia', color: string, bandTop: number, bandH: number) => {
    const { min, max } = scaleFor(rows, pick);
    const range = max - min || 1;
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 1;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (let i = 0; i < n; i++) {
      const x = n === 1
        ? traceLeft + traceWidth / 2
        : traceLeft + (i / (n - 1)) * traceWidth;
      let norm = (rows[i][pick] - min) / range;
      if (norm < 0) norm = 0;
      else if (norm > 1) norm = 1;
      const y = bandTop + (1 - norm) * bandH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    if (n === 1) ctx.lineTo(traceLeft + traceWidth / 2 + 6, bandTop + (1 - ((rows[0][pick] - min) / range)) * bandH);
    ctx.stroke();
  };

  stroke('sys', sysColor, drawTop, half);
  stroke('dia', BP_DIA_TRACE_COLOR, drawTop + half + gap, half);
}
