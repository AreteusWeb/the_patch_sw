/**
 * Imperative sweep painter. Call from the shared rAF loop.
 * No allocations: colors, lane objects and the sample rings are owned by the caller.
 */

import { computeLead3 } from './computeLead3';
import type { SweepBuffer, SweepChannel } from './sweepFeed';
import { TRACE_LINE_WIDTH, ecgDisplayHalf } from './waveformTraceStyle';
import { paintBpTrendLane } from './paintBpTrendLane';
import { paintMotionLane } from './paintMotionLane';
import {
  SWEEP_GAP_BREAK_MS,
  SWEEP_GAP_FRACTION,
  SWEEP_MAX_EXTRAPOLATE_MS,
  SWEEP_WINDOW_MS,
  clampGapFraction,
  clampSweepWindowMs,
  cursorTimeMs,
  firstAtOrAfter,
  isInEraseGap,
  sampleIsDrawable,
  sweepX,
} from './sweepGeometry';

export type SweepTheme = 'dark' | 'light' | 'auto';

export interface SweepLaneView {
  index: number;
  color: string;
  min: number;
  max: number;
  label?: string;
  lineWidth?: number;
  /** Monitor ECG window instead of the lane min/max. Pleth and resp stay on min/max. */
  ecgDisplay?: boolean;
  /** Draw Lead II − Lead I from those two stored rings. `index` is ignored. */
  deriveLead3?: boolean;
  /** Soft halo so a phone trace reads a little brighter. Desktop leaves this off. */
  glow?: boolean;
  /** SYS/DIA trend lane. Not read from the sweep buffer. */
  bpTrend?: boolean;
  /** Accelerometer magnitude. Not read from the sweep buffer. */
  motion?: boolean;
}

export interface SweepViewConfig {
  lanes: readonly SweepLaneView[];
  labelWidth: number;
  windowMs: number;
  gapFraction: number;
  frozen: boolean;
  /** Already resolved — paint does not touch matchMedia. */
  theme: 'dark' | 'light';
  grid: boolean;
  fill: boolean;
  height: number;
  minHeight: number;
}

interface SweepPalette {
  background: string;
  grid: string;
  cursor: string;
  label: string;
  frozen: string;
  hatch: string;
  separator: string;
  baseline: string;
}

const DARK: SweepPalette = {
  background: '#0a0a0f',
  grid: 'rgba(148, 163, 184, 0.16)',
  // Dim leading edge. The blank gap is the bar; on a near-black strip a
  // pure-black stroke would vanish, so the edge is a quiet slate line.
  cursor: 'rgba(226, 232, 240, 0.38)',
  label: 'rgba(148, 163, 184, 0.9)',
  frozen: 'rgba(148, 163, 184, 0.75)',
  hatch: 'rgba(148, 163, 184, 0.07)',
  separator: 'rgba(51, 65, 85, 0.55)',
  baseline: 'rgba(148, 163, 184, 0.14)',
};

/** Same slate edge the ECG sweep draws. Mobile BP and Motion call this on their own canvas. */
export function paintSweepCursor(
  ctx: CanvasRenderingContext2D,
  x: number,
  height: number,
  color: string = DARK.cursor,
): void {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.25;
  ctx.moveTo(x, 0);
  ctx.lineTo(x, height);
  ctx.stroke();
  ctx.restore();
}

const LIGHT: SweepPalette = {
  background: '#f8fafc',
  grid: 'rgba(100, 116, 139, 0.28)',
  cursor: 'rgba(15, 23, 42, 0.55)',
  label: 'rgba(51, 65, 85, 0.88)',
  frozen: 'rgba(71, 85, 105, 0.8)',
  hatch: 'rgba(15, 23, 42, 0.05)',
  separator: 'rgba(203, 213, 225, 0.95)',
  baseline: 'rgba(100, 116, 139, 0.28)',
};

const FONT_10 = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
const FONT_8 = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';

function samplesInWindow(
  ch: SweepChannel,
  minTime: number,
  cursorTime: number,
  windowMs: number,
): { times: number[]; values: number[] } {
  const times: number[] = [];
  const values: number[] = [];
  const start = firstAtOrAfter(ch.times, ch.oldest, ch.count, ch.capacity, minTime);
  for (let n = start; n < ch.count; n++) {
    const idx = (ch.oldest + n) % ch.capacity;
    const t = ch.times[idx];
    if (t > cursorTime) break;
    if (!sampleIsDrawable(t, cursorTime, windowMs)) continue;
    times.push(t);
    values.push(ch.values[idx]);
  }
  return { times, values };
}

/**
 * Pair Lead I and Lead II that share a sample time, then subtract.
 * A packet writes both leads with the same timestamps, so equal times line up.
 */
function lead3InWindow(
  buffer: SweepBuffer,
  minTime: number,
  cursorTime: number,
  windowMs: number,
): { times: number[]; values: number[] } | null {
  const lead1 = buffer.channels[0];
  const lead2 = buffer.channels[1];
  if (!lead1 || !lead2 || lead1.count === 0 || lead2.count === 0) return null;
  const a = samplesInWindow(lead1, minTime, cursorTime, windowMs);
  const b = samplesInWindow(lead2, minTime, cursorTime, windowMs);
  const paired1: number[] = [];
  const paired2: number[] = [];
  const times: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.times.length && j < b.times.length) {
    const dt = a.times[i] - b.times[j];
    if (dt === 0) {
      paired1.push(a.values[i]);
      paired2.push(b.values[j]);
      times.push(b.times[j]);
      i++;
      j++;
    } else if (dt < 0) {
      i++;
    } else {
      j++;
    }
  }
  if (times.length < 2) return null;
  return { times, values: computeLead3(paired1, paired2) };
}

function paintSampleRun(
  ctx: CanvasRenderingContext2D,
  times: ArrayLike<number>,
  values: ArrayLike<number>,
  lane: SweepLaneView,
  cursorTime: number,
  windowMs: number,
  traceLeft: number,
  traceWidth: number,
  gapPx: number,
  cursorX: number,
  drawTop: number,
  drawableH: number,
) {
  let min = lane.min;
  let max = lane.max;
  if (lane.ecgDisplay) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let n = 0; n < values.length; n++) {
      const v = values[n];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const half = ecgDisplayHalf(lo, hi);
    min = -half;
    max = half;
  }
  const range = max - min || 1;

  ctx.beginPath();
  ctx.strokeStyle = lane.color;
  ctx.globalAlpha = 1;
  ctx.lineWidth = lane.lineWidth && lane.lineWidth > 0 ? lane.lineWidth : TRACE_LINE_WIDTH;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (lane.glow) {
    ctx.shadowColor = lane.color;
    ctx.shadowBlur = 3;
  }

  let pen = false;
  let prevX = 0;
  let prevT = 0;
  for (let n = 0; n < values.length; n++) {
    const t = times[n];
    if (!sampleIsDrawable(t, cursorTime, windowMs)) {
      if (pen) {
        ctx.stroke();
        ctx.beginPath();
        pen = false;
      }
      continue;
    }
    const xRel = sweepX(t, windowMs, traceWidth);
    if (isInEraseGap(xRel, cursorX, gapPx, traceWidth)) {
      if (pen) {
        ctx.stroke();
        ctx.beginPath();
        pen = false;
      }
      continue;
    }
    let norm = (values[n] - min) / range;
    if (norm < 0) norm = 0;
    else if (norm > 1) norm = 1;
    const x = traceLeft + xRel;
    const y = drawTop + (1 - norm) * drawableH;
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
  }
  if (pen) ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 1;
}

export function paintSweepFrame(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  buffer: SweepBuffer,
  cfg: SweepViewConfig,
  cssWidth: number,
  cssHeight: number,
  now: number,
) {
  if (!(cssWidth >= 2) || !(cssHeight >= 2)) return;

  const dpr = window.devicePixelRatio || 1;
  const bitmapW = Math.max(1, Math.round(cssWidth * dpr));
  const bitmapH = Math.max(1, Math.round(cssHeight * dpr));
  if (canvas.width !== bitmapW || canvas.height !== bitmapH) {
    canvas.width = bitmapW;
    canvas.height = bitmapH;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const palette = cfg.theme === 'light' ? LIGHT : DARK;
  ctx.globalAlpha = 1;
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, 0, cssWidth, cssHeight);

  const labelWidth = cfg.labelWidth > 0 ? cfg.labelWidth : 0;
  const traceLeft = labelWidth > 0 ? labelWidth + 4 : 0;
  const traceWidth = Math.max(1, cssWidth - traceLeft - (labelWidth > 0 ? 4 : 0));
  const windowMs = clampSweepWindowMs(
    Number.isFinite(cfg.windowMs) ? cfg.windowMs : SWEEP_WINDOW_MS,
  );
  const gapPx = traceWidth * clampGapFraction(
    Number.isFinite(cfg.gapFraction) ? cfg.gapFraction : SWEEP_GAP_FRACTION,
  );

  const cursorTime = cursorTimeMs(
    buffer.lastSampleTimeMs,
    buffer.lastRecvPerfMs,
    now,
    cfg.frozen ? 0 : SWEEP_MAX_EXTRAPOLATE_MS,
  );
  const cursorX = cursorTime == null ? 0 : sweepX(cursorTime, windowMs, traceWidth);

  const lanes = cfg.lanes;
  const laneCount = lanes.length || 1;
  const laneH = cssHeight / laneCount;

  if (cfg.grid && traceWidth > 40) {
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 0.5;
    const seconds = windowMs / 1000;
    const pxPerSec = traceWidth / seconds;
    if (pxPerSec >= 8) {
      for (let s = 0; s <= seconds; s++) {
        const x = traceLeft + s * pxPerSec;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, cssHeight);
        ctx.stroke();
      }
    }
  }

  for (let laneIdx = 0; laneIdx < lanes.length; laneIdx++) {
    const lane = lanes[laneIdx];
    const top = laneIdx * laneH;
    const midY = top + laneH / 2;
    const pad = 2;
    const drawableH = Math.max(1, laneH - pad * 2);
    const drawTop = top + pad;

    if (laneIdx > 0) {
      ctx.strokeStyle = palette.separator;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, top);
      ctx.lineTo(cssWidth, top);
      ctx.stroke();
    }

    ctx.strokeStyle = palette.baseline;
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(traceLeft, midY);
    ctx.lineTo(traceLeft + traceWidth, midY);
    ctx.stroke();

    if (lane.label && labelWidth > 0) {
      ctx.fillStyle = cfg.frozen ? palette.frozen : lane.color;
      ctx.font = laneH >= 28 ? FONT_10 : FONT_8;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(lane.label, 6, midY);
    }

    if (lane.bpTrend) {
      if (cursorTime != null) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(traceLeft, drawTop, traceWidth, drawableH);
        ctx.clip();
        paintBpTrendLane(
          ctx,
          traceLeft,
          traceWidth,
          drawTop,
          drawableH,
          lane.color,
          lane.lineWidth && lane.lineWidth > 0 ? lane.lineWidth : TRACE_LINE_WIDTH,
          { cursorTime, windowMs, gapPx, cursorX },
        );
        ctx.restore();
      }
      continue;
    }

    if (lane.motion) {
      if (cursorTime != null) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(traceLeft, drawTop, traceWidth, drawableH);
        ctx.clip();
        paintMotionLane(
          ctx,
          traceLeft,
          traceWidth,
          drawTop,
          drawableH,
          lane.color,
          lane.lineWidth && lane.lineWidth > 0 ? lane.lineWidth : TRACE_LINE_WIDTH,
          { cursorTime, windowMs, gapPx, cursorX },
        );
        ctx.restore();
      }
      continue;
    }

    if (lane.deriveLead3) {
      if (cursorTime == null) continue;
      const derived = lead3InWindow(buffer, cursorTime - windowMs, cursorTime, windowMs);
      if (!derived) continue;
      paintSampleRun(
        ctx,
        derived.times,
        derived.values,
        lane,
        cursorTime,
        windowMs,
        traceLeft,
        traceWidth,
        gapPx,
        cursorX,
        drawTop,
        drawableH,
      );
      continue;
    }

    const ch = buffer.channels[lane.index];
    if (!ch || ch.count === 0 || cursorTime == null) continue;

    const minTime = cursorTime - windowMs;
    const start = firstAtOrAfter(ch.times, ch.oldest, ch.count, ch.capacity, minTime);

    let min = lane.min;
    let max = lane.max;
    if (lane.ecgDisplay) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let n = start; n < ch.count; n++) {
        const idx = (ch.oldest + n) % ch.capacity;
        const t = ch.times[idx];
        if (t > cursorTime) break;
        if (!sampleIsDrawable(t, cursorTime, windowMs)) continue;
        const v = ch.values[idx];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const half = ecgDisplayHalf(lo, hi);
      min = -half;
      max = half;
    }
    const range = max - min || 1;

    ctx.beginPath();
    ctx.strokeStyle = lane.color;
    ctx.globalAlpha = 1;
    ctx.lineWidth = lane.lineWidth && lane.lineWidth > 0 ? lane.lineWidth : TRACE_LINE_WIDTH;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (lane.glow) {
      ctx.shadowColor = lane.color;
      ctx.shadowBlur = 3;
    }

    let pen = false;
    let prevX = 0;
    let prevT = 0;

    for (let n = start; n < ch.count; n++) {
      const idx = (ch.oldest + n) % ch.capacity;
      const t = ch.times[idx];
      if (t > cursorTime) break;
      if (!sampleIsDrawable(t, cursorTime, windowMs)) {
        if (pen) {
          ctx.stroke();
          ctx.beginPath();
          pen = false;
        }
        continue;
      }
      const xRel = sweepX(t, windowMs, traceWidth);
      if (isInEraseGap(xRel, cursorX, gapPx, traceWidth)) {
        if (pen) {
          ctx.stroke();
          ctx.beginPath();
          pen = false;
        }
        continue;
      }

      let norm = (ch.values[idx] - min) / range;
      if (norm < 0) norm = 0;
      else if (norm > 1) norm = 1;
      const x = traceLeft + xRel;
      const y = drawTop + (1 - norm) * drawableH;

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
    }
    if (pen) ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
  }

  if (cfg.frozen) {
    ctx.strokeStyle = palette.hatch;
    ctx.lineWidth = 1;
    const step = 12;
    for (let x = -cssHeight; x < cssWidth + cssHeight; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + cssHeight, cssHeight);
      ctx.stroke();
    }
  }

  paintSweepCursor(ctx, traceLeft + cursorX, cssHeight, palette.cursor);
}
