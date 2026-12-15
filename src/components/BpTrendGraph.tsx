import React from 'react';
import { subscribeBpHistory, type BpSample } from '../lib/bpReading';
import { useDataFreshness } from '../hooks/useDataFreshness';
import { cn } from '../utils/cn';

const SYS_COLOR = '#fbbf24';
const DIA_COLOR = '#fcd34d';
const MUTED = '#64748b';
/** Keep a flat reading near the middle of its half. */
const MIN_SPAN = 8;

function seriesPoints(rows: readonly BpSample[], pick: 'sys' | 'dia', y0: number, y1: number): string {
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
  const min = mid - span / 2 - pad;
  const max = mid + span / 2 + pad;
  const range = max - min || 1;
  const n = rows.length;
  return rows.map((row, i) => {
    const y = y0 + (1 - (row[pick] - min) / range) * (y1 - y0);
    if (n === 1) return `46,${y.toFixed(2)} 54,${y.toFixed(2)}`;
    const x = (i / (n - 1)) * 100;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(' ');
}

/**
 * SYS and DIA over the readings held in memory. Shown under the waveform
 * strip in both Single Lead and All Leads. Not a sample-rate trace.
 */
const BpTrendGraph: React.FC<{ className?: string; compact?: boolean }> = ({
  className,
  compact = false,
}) => {
  const [rows, setRows] = React.useState<readonly BpSample[]>([]);
  const { isLiveData } = useDataFreshness();

  React.useEffect(() => subscribeBpHistory(setRows), []);

  const sysColor = isLiveData ? SYS_COLOR : MUTED;
  const diaColor = isLiveData ? DIA_COLOR : MUTED;

  return (
    <div className={cn('relative h-full w-full', className)}>
      <span
        className={cn(
          'absolute left-1.5 top-0.5 z-10 font-medium uppercase tracking-widest text-white',
          compact ? 'text-[8px]' : 'text-[10px]'
        )}
      >
        BP Trend
      </span>
      {rows.length > 0 ? (
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full"
          aria-hidden
        >
          <polyline
            points={seriesPoints(rows, 'sys', 8, 46)}
            fill="none"
            stroke={sysColor}
            strokeWidth="1.6"
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <polyline
            points={seriesPoints(rows, 'dia', 54, 92)}
            fill="none"
            stroke={diaColor}
            strokeWidth="1.2"
            strokeDasharray="3 2"
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
      ) : null}
    </div>
  );
};

export default BpTrendGraph;
