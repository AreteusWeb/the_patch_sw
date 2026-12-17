import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  LARGE_SQUARE_MM,
  SMALL_SQUARE_MM,
  multiLanePaperMinHeightPx,
  pxPerMmToFitWidth,
  type EcgGain,
  type EcgPaperGridMode,
  type EcgPaperSpeed,
} from '../../utils/ecgPaper';
import type { DesktopWaveformChannel } from './desktopWaveformChannels';
import { computeLead3 } from '../../lib/computeLead3';
import { TRACE_LINE_WIDTH, ecgDisplayHalf } from '../../lib/waveformTraceStyle';
import { paintBpTrendLane } from '../../lib/paintBpTrendLane';
import { subscribeBpHistory } from '../../lib/bpReading';
import { subscribeMotion } from '../../lib/motionReading';
import { paintMotionLane } from '../../lib/paintMotionLane';

interface MultiChannelWaveformCanvasProps {
  waveforms: number[][];
  channels: DesktopWaveformChannel[];
  height?: number;
  fill?: boolean;
  minHeight?: number;
  paperGrid?: EcgPaperGridMode;
  paperSpeed?: EcgPaperSpeed;
  gain?: EcgGain;
  labelWidth?: number;
  /** When true (STALE / DEMO / NO_DATA), mute colors and stop looking "live". */
  frozen?: boolean;
  /** Use the parent box height so each lane stays locked to a shared row. */
  fitParent?: boolean;
}

function samplesForChannel(ch: DesktopWaveformChannel, waveforms: number[][]): number[] {
  if (ch.deriveLead3) return computeLead3(waveforms[0] ?? [], waveforms[1] ?? []);
  return waveforms[ch.index] ?? [];
}

function resolveScale(
  ch: DesktopWaveformChannel,
  slice: number[],
  drawableH: number,
  pxPerMm: number,
  gain: EcgGain,
  usePaper: boolean
): { min: number; max: number } {
  if (usePaper && ch.ecgScale) {
    const halfMv = (drawableH / 2) / (pxPerMm * gain);
    return { min: -halfMv, max: halfMv };
  }

  if (!ch.ecgScale) {
    let dataMin = Infinity;
    let dataMax = -Infinity;
    for (const v of slice) {
      if (v < dataMin) dataMin = v;
      if (v > dataMax) dataMax = v;
    }
    if (dataMin === dataMax) return { min: ch.min, max: ch.max };
    const padding = (dataMax - dataMin) * 0.1 || 0.01;
    return { min: dataMin - padding, max: dataMax + padding };
  }

  // ECG without paper grid. A normal QRS fills about half the row; taller beats widen it.
  let dataMin = Infinity;
  let dataMax = -Infinity;
  for (const v of slice) {
    if (v < dataMin) dataMin = v;
    if (v > dataMax) dataMax = v;
  }
  const half = ecgDisplayHalf(dataMin, dataMax);
  return { min: -half, max: half };
}

function drawLanePaperGrid(
  ctx: CanvasRenderingContext2D,
  laneTop: number,
  laneHeight: number,
  traceLeft: number,
  traceWidth: number,
  displayWidth: number,
  midY: number,
  pxPerMm: number,
  paperGrid: EcgPaperGridMode
) {
  const smallPx = SMALL_SQUARE_MM * pxPerMm;
  const largePx = LARGE_SQUARE_MM * pxPerMm;
  const isSubtle = paperGrid === 'subtle';
  const laneBottom = laneTop + laneHeight;

  ctx.save();
  ctx.beginPath();
  ctx.rect(traceLeft, laneTop, traceWidth, laneHeight);
  ctx.clip();

  ctx.strokeStyle = isSubtle ? 'rgba(45, 212, 191, 0.05)' : 'rgba(248, 113, 113, 0.1)';
  ctx.lineWidth = 0.5;
  if (smallPx >= 2) {
    for (let x = traceLeft; x <= traceLeft + traceWidth; x += smallPx) {
      ctx.beginPath();
      ctx.moveTo(x, laneTop);
      ctx.lineTo(x, laneBottom);
      ctx.stroke();
    }
    for (let dy = 0; ; dy += smallPx) {
      const yUp = midY - dy;
      const yDown = midY + dy;
      if (yUp < laneTop && yDown > laneBottom) break;
      if (yUp >= laneTop) {
        ctx.beginPath();
        ctx.moveTo(traceLeft, yUp);
        ctx.lineTo(displayWidth, yUp);
        ctx.stroke();
      }
      if (dy > 0 && yDown <= laneBottom) {
        ctx.beginPath();
        ctx.moveTo(traceLeft, yDown);
        ctx.lineTo(displayWidth, yDown);
        ctx.stroke();
      }
    }
  }

  ctx.strokeStyle = isSubtle ? 'rgba(45, 212, 191, 0.12)' : 'rgba(248, 113, 113, 0.22)';
  ctx.lineWidth = 1;
  for (let x = traceLeft; x <= traceLeft + traceWidth; x += largePx) {
    ctx.beginPath();
    ctx.moveTo(x, laneTop);
    ctx.lineTo(x, laneBottom);
    ctx.stroke();
  }
  for (let dy = 0; ; dy += largePx) {
    const yUp = midY - dy;
    const yDown = midY + dy;
    if (yUp < laneTop && yDown > laneBottom) break;
    if (yUp >= laneTop) {
      ctx.beginPath();
      ctx.moveTo(traceLeft, yUp);
      ctx.lineTo(displayWidth, yUp);
      ctx.stroke();
    }
    if (dy > 0 && yDown <= laneBottom) {
      ctx.beginPath();
      ctx.moveTo(traceLeft, yDown);
      ctx.lineTo(displayWidth, yDown);
      ctx.stroke();
    }
  }

  ctx.restore();
}

const MultiChannelWaveformCanvas: React.FC<MultiChannelWaveformCanvasProps> = ({
  waveforms,
  channels,
  height = 280,
  fill = false,
  minHeight = 320,
  paperGrid = 'off',
  paperSpeed = 25,
  gain = 10,
  labelWidth = 72,
  frozen = false,
  fitParent = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const usePaper = paperGrid !== 'off';
  const [layoutHeight, setLayoutHeight] = useState<number | null>(null);
  const [bpTick, setBpTick] = useState(0);
  const [motionTick, setMotionTick] = useState(0);

  useEffect(() => subscribeBpHistory(() => setBpTick((n) => n + 1)), []);
  useEffect(() => subscribeMotion(() => setMotionTick((n) => n + 1)), []);

  const ecgLaneCount = channels.filter(ch => ch.ecgScale).length;
  const nonEcgLaneCount = channels.length - ecgLaneCount;

  const resolveDisplayHeight = useCallback((rectHeight: number, traceWidth: number, samplesVisible: number) => {
    const base = fill ? Math.max(fitParent ? 0 : minHeight, Math.floor(rectHeight)) : Math.max(1, Math.floor(height));
    if (fitParent) return Math.max(1, Math.floor(rectHeight));
    if (!usePaper || !fill) return base;

    const paperMin = multiLanePaperMinHeightPx(
      traceWidth,
      samplesVisible,
      paperSpeed,
      gain,
      ecgLaneCount,
      nonEcgLaneCount
    );
    return Math.max(base, paperMin);
  }, [fill, fitParent, minHeight, height, usePaper, paperSpeed, gain, ecgLaneCount, nonEcgLaneCount]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const displayWidth = Math.max(1, Math.floor(rect.width));
    const traceLeft = labelWidth + 4;
    const traceWidth = Math.max(1, displayWidth - traceLeft - 4);

    const series = channels.map((ch) => samplesForChannel(ch, waveforms));
    let maxSamples = 2;
    for (const data of series) {
      maxSamples = Math.max(maxSamples, data.length);
    }
    const samplesVisible = Math.min(maxSamples, Math.floor(traceWidth));

    const displayHeight = resolveDisplayHeight(rect.height, traceWidth, samplesVisible);
    const pxPerMm = pxPerMmToFitWidth(traceWidth, samplesVisible, paperSpeed);

    if (canvas.width !== displayWidth * dpr || canvas.height !== displayHeight * dpr) {
      canvas.width = displayWidth * dpr;
      canvas.height = displayHeight * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0a0a0f';
    ctx.fillRect(0, 0, displayWidth, displayHeight);

    const laneCount = channels.length;
    const laneHeight = displayHeight / laneCount;

    channels.forEach((ch, laneIdx) => {
      const laneTop = laneIdx * laneHeight;
      const padY = 2;
      const drawableH = laneHeight - padY * 2;
      const midY = laneTop + laneHeight / 2;
      const traceTop = laneTop + padY;

      if (laneIdx > 0) {
        ctx.strokeStyle = 'rgba(42, 49, 64, 0.4)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, laneTop);
        ctx.lineTo(displayWidth, laneTop);
        ctx.stroke();
      }

      if (usePaper && ch.ecgScale) {
        drawLanePaperGrid(
          ctx, laneTop, laneHeight, traceLeft, traceWidth, displayWidth, midY, pxPerMm, paperGrid
        );
      }

      const labelPx = laneHeight >= 36 ? 10 : laneHeight >= 28 ? 9 : 8;
      ctx.fillStyle = frozen ? 'rgba(148, 163, 184, 0.55)' : ch.color;
      ctx.font = `600 ${labelPx}px ui-monospace, monospace`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(ch.label, 6, midY);

      if (ch.bpTrend) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(traceLeft, traceTop, traceWidth, drawableH);
        ctx.clip();
        paintBpTrendLane(
          ctx,
          traceLeft,
          traceWidth,
          traceTop,
          drawableH,
          ch.color,
          ch.lineWidth && ch.lineWidth > 0 ? ch.lineWidth : TRACE_LINE_WIDTH,
        );
        ctx.restore();

        ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(traceLeft, midY);
        ctx.lineTo(displayWidth - 2, midY);
        ctx.stroke();
        return;
      }

      if (ch.motion) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(traceLeft, traceTop, traceWidth, drawableH);
        ctx.clip();
        paintMotionLane(
          ctx,
          traceLeft,
          traceWidth,
          traceTop,
          drawableH,
          ch.color,
          ch.lineWidth && ch.lineWidth > 0 ? ch.lineWidth : TRACE_LINE_WIDTH,
          null,
          samplesVisible,
        );
        ctx.restore();

        ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(traceLeft, midY);
        ctx.lineTo(displayWidth - 2, midY);
        ctx.stroke();
        return;
      }

      const data = series[laneIdx];
      if (data.length < 2) return;

      const slice = data.slice(-samplesVisible);
      // The buffers start as zeros. That flat stroke sat on screen, in the
      // trace colors, before Start mock data. A real sample is not all zeros.
      let untouched = true;
      for (let i = 0; i < slice.length; i++) {
        if (slice[i] !== 0) {
          untouched = false;
          break;
        }
      }
      if (untouched) return;
      const step = traceWidth / Math.max(slice.length - 1, 1);
      const { min, max } = resolveScale(ch, slice, drawableH, pxPerMm, gain, usePaper);
      const range = max - min || 1;

      ctx.save();
      ctx.beginPath();
      ctx.rect(traceLeft, traceTop, traceWidth, drawableH);
      ctx.clip();

      ctx.beginPath();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = ch.color;
      ctx.lineWidth = ch.lineWidth && ch.lineWidth > 0 ? ch.lineWidth : TRACE_LINE_WIDTH;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      for (let i = 0; i < slice.length; i++) {
        const x = traceLeft + i * step;
        const normalized = (slice[i] - min) / range;
        const y = traceTop + (1 - normalized) * drawableH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.restore();

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(traceLeft, midY);
      ctx.lineTo(displayWidth - 2, midY);
      ctx.stroke();
    });

    // Diagonal hatch = frozen strip (STALE / DEMO / NO_DATA), not a live stream.
    if (frozen) {
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
      ctx.lineWidth = 1;
      const step = 10;
      for (let x = -displayHeight; x < displayWidth + displayHeight; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + displayHeight, displayHeight);
        ctx.stroke();
      }
      ctx.restore();
    }
  }, [
    waveforms, channels, height, fill, minHeight, labelWidth, paperGrid, paperSpeed, gain, usePaper,
    frozen, resolveDisplayHeight, bpTick, motionTick,
  ]);

  useLayoutEffect(() => {
    if (!usePaper || !fill || !wrapRef.current) {
      setLayoutHeight(null);
      return;
    }

    const updateLayoutHeight = () => {
      const el = wrapRef.current;
      if (!el) return;
      const displayWidth = Math.max(1, Math.floor(el.getBoundingClientRect().width));
      const traceWidth = Math.max(1, displayWidth - labelWidth - 4);
      const samplesVisible = Math.max(2, Math.floor(traceWidth));
      const paperMin = multiLanePaperMinHeightPx(
        traceWidth,
        samplesVisible,
        paperSpeed,
        gain,
        ecgLaneCount,
        nonEcgLaneCount
      );
      setLayoutHeight(Math.max(minHeight, paperMin));
    };

    updateLayoutHeight();
    const ro = new ResizeObserver(updateLayoutHeight);
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, [usePaper, fill, minHeight, paperSpeed, gain, ecgLaneCount, nonEcgLaneCount, labelWidth]);

  useEffect(() => {
    draw();
  }, [draw, layoutHeight]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(el);
    return () => ro.disconnect();
  }, [draw]);

  const resolvedHeight = usePaper && fill && !fitParent
    ? (layoutHeight ?? minHeight)
    : undefined;

  return (
    <div
      ref={wrapRef}
      className={`relative w-full overflow-hidden bg-[#0a0a0f]${fill && (!usePaper || fitParent) ? ' h-full' : ''}`}
      style={
        resolvedHeight != null
          ? { height: resolvedHeight, minHeight: resolvedHeight }
          : fill
            ? { minHeight }
            : { height }
      }
    >
      <canvas
        ref={canvasRef}
        className="w-full block"
        style={resolvedHeight != null ? { height: resolvedHeight } : fill ? { height: '100%' } : { height }}
      />
      {usePaper && (
        <div className="pointer-events-none absolute bottom-1 right-2 text-[8px] text-slate-600 tabular-nums">
          {paperSpeed} mm/s · {gain} mm/mV · per-lead grid
        </div>
      )}
    </div>
  );
};

export default MultiChannelWaveformCanvas;
