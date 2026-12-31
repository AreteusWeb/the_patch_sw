import React, { useSyncExternalStore } from 'react';
import { useDataFreshness } from '../hooks/useDataFreshness';
import { getMotionActivity, subscribeMotion } from '../lib/motionReading';
import { paintMotionLane } from '../lib/paintMotionLane';
import { paintSweepCursor } from '../lib/sweepPaint';
import { sweepFeed } from '../lib/sweepFeed';
import {
  SWEEP_GAP_FRACTION,
  SWEEP_MAX_EXTRAPOLATE_MS,
  SWEEP_WINDOW_MS,
  cursorTimeMs,
  sweepX,
} from '../lib/sweepGeometry';
import { MOTION_TRACE_COLOR, TRACE_LINE_WIDTH } from '../lib/waveformTraceStyle';
import { cn } from '../utils/cn';

/**
 * Mobile motion lane. Magnitude only, same window as the ECG when the sweep is on.
 */
const MotionGraph: React.FC<{ className?: string; compact?: boolean; sweep?: boolean }> = ({
  className,
  compact = false,
  sweep = false,
}) => {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const { isLiveData, freshness } = useDataFreshness();
  const motionActivity = useSyncExternalStore(subscribeMotion, getMotionActivity, getMotionActivity);
  const activityWashed = freshness === 'STALE';
  const liveRef = React.useRef(isLiveData);
  liveRef.current = isLiveData;
  const sweepRef = React.useRef(sweep);
  sweepRef.current = sweep;

  React.useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = window.requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(1, Math.floor(rect.width));
      const cssH = Math.max(1, Math.floor(rect.height));
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      if (sweepRef.current) {
        const cursorTime = cursorTimeMs(
          sweepFeed.lastSampleTimeMs,
          sweepFeed.lastRecvPerfMs,
          performance.now(),
          liveRef.current ? SWEEP_MAX_EXTRAPOLATE_MS : 0,
        );
        const cursorX = cursorTime == null ? 0 : sweepX(cursorTime, SWEEP_WINDOW_MS, cssW);
        if (cursorTime != null) {
          const gapPx = cssW * SWEEP_GAP_FRACTION;
          paintMotionLane(ctx, 0, cssW, 2, Math.max(1, cssH - 4), MOTION_TRACE_COLOR, TRACE_LINE_WIDTH, {
            cursorTime,
            windowMs: SWEEP_WINDOW_MS,
            gapPx,
            cursorX,
          });
        }
        paintSweepCursor(ctx, cursorX, cssH);
        return;
      }
      paintMotionLane(ctx, 0, cssW, 2, Math.max(1, cssH - 4), MOTION_TRACE_COLOR, TRACE_LINE_WIDTH, null, cssW);
    };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, []);

  return (
    <div className={cn('relative h-full w-full', className)}>
      <span
        className={cn(
          'absolute left-1.5 top-0.5 z-10 font-medium uppercase tracking-widest text-white',
          compact ? 'text-[8px]' : 'text-[10px]',
        )}
      >
        Motion
      </span>
      <span
        className={cn(
          'absolute right-1.5 top-0.5 z-10 font-medium tracking-wide',
          compact ? 'text-[9px]' : 'text-[11px]',
          activityWashed
            ? 'text-slate-400 opacity-50'
            : motionActivity === 'Fallen'
              ? 'text-[#fb7185]'
              : motionActivity
                ? 'text-white'
                : 'text-slate-500',
        )}
      >
        {motionActivity ?? '--'}
      </span>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden />
    </div>
  );
};

export default MotionGraph;
