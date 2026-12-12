import React from 'react';
import { ArrowDown, ArrowUp, Minus } from 'lucide-react';
import useStore from '../../store/useStore';
import { cn } from '../../utils/cn';
import type { VitalStatus } from '../../types';
import { useDataFreshness } from '../../hooks/useDataFreshness';
import DataFreshnessBadge from '../DataFreshnessBadge';
import {
  SHOW_ACTIVITY_SELECTOR,
  SHOW_STEPS,
  SHOW_TEMPERATURE,
} from '../../lib/appConfig';
import {
  buildTrendBuckets,
  formatTrendSpan,
  QUICK_VITALS_TREND_BARS,
  QUICK_VITALS_TREND_WINDOW_SEC,
  TREND_MIN_RANGE,
  type VitalsTrend,
} from '../../lib/vitalsTrend';
import VitalTrendBars from './VitalTrendBars';

const TrendIcon: React.FC<{ trend: VitalStatus['trend']; size?: number }> = ({ trend, size = 10 }) => {
  const prominent = size > 10;
  if (trend === 'up') return <ArrowUp size={size} className={prominent ? 'text-amber-300' : 'text-amber-400'} />;
  if (trend === 'down') return <ArrowDown size={size} className={prominent ? 'text-sky-300' : 'text-sky-400'} />;
  return <Minus size={size} className={prominent ? 'text-slate-300' : 'text-slate-600'} />;
};

interface VitalRowProps {
  label: string;
  status: VitalStatus;
  unit?: string;
  /** Larger readout, used for the top heart-rate number. */
  large?: boolean;
  /** Trace color for the label, and for the number when a reading is on screen. */
  valueColor?: string;
  /** Vertical fill to the right of the number (SpO2), using valueColor. */
  verticalBar?: boolean;
  /** Skip the row divider when the cell sits inside a grouped pair. */
  borderless?: boolean;
  /** Per-second history; omit for vitals with no sensor (empty state, no fake bars). */
  trendValues?: (number | null)[];
  trendMinRange?: number;
  sparkColor?: string;
  barPercent?: number;
}

const VitalRow: React.FC<VitalRowProps> = ({
  label,
  status,
  unit,
  large = false,
  valueColor,
  verticalBar = false,
  borderless = false,
  trendValues,
  trendMinRange = 1,
  sparkColor = '#2dd4bf',
  barPercent,
}) => {
  const { freshness, dimmed, isLiveData } = useDataFreshness();
  // NO_DATA → dashes; STALE/DEMO keep last numeric value (dimmed).
  const showDash = freshness === 'NO_DATA';
  const showLiveChrome = isLiveData;

  const trend = React.useMemo(
    () => trendValues
      ? buildTrendBuckets(trendValues, QUICK_VITALS_TREND_WINDOW_SEC, QUICK_VITALS_TREND_BARS)
      : null,
    [trendValues]
  );
  const trendEmptyLabel = !trendValues
    ? 'No sensor'
    : isLiveData ? 'Collecting trend data…' : 'No data yet';

  return (
    <div
      className={cn(
        'py-3 transition-opacity duration-300',
        !borderless && 'border-b border-slate-800/60 last:border-b-0',
        dimmed && 'opacity-50'
      )}
    >
      <div
        className="text-[10px] font-bold uppercase tracking-[0.2em] mb-1.5"
        style={{ color: valueColor ?? '#64748b' }}
      >
        {label}
      </div>
      <div className="flex items-end justify-between gap-2 mb-2">
        <div className="flex items-baseline gap-1.5 min-w-0">
          <span
            className={cn(
              'font-semibold tabular-nums leading-none tracking-tight',
              large ? 'text-8xl' : 'text-3xl',
              showDash ? 'text-slate-600' : dimmed ? 'text-slate-400' : ''
            )}
            style={!showDash && !dimmed ? { color: valueColor ?? '#f8fafc' } : undefined}
          >
            {showDash ? '--' : status.value}
          </span>
          {unit && !showDash && !verticalBar && (
            <span className="text-xs" style={{ color: valueColor ?? '#64748b' }}>{unit}</span>
          )}
          {showLiveChrome && !showDash && <TrendIcon trend={status.trend} />}
        </div>
        {verticalBar && (
          <div className="flex flex-col items-center gap-1 flex-shrink-0 pb-0.5">
            {unit && (
              <span className="text-[10px] leading-none" style={{ color: valueColor ?? '#64748b' }}>
                {unit}
              </span>
            )}
            <div className="w-1.5 h-10 rounded-full bg-slate-800 overflow-hidden flex items-end">
              <div
                className="w-full rounded-full transition-all duration-500"
                style={{
                  height: showDash ? '0%' : `${Math.min(100, Math.max(0, barPercent ?? 0))}%`,
                  background: dimmed ? 'rgb(148 163 184 / 0.55)' : (valueColor ?? '#22e7ff'),
                }}
              />
            </div>
          </div>
        )}
      </div>

      {barPercent != null && !showDash && !verticalBar && (
        <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden mb-2">
          <div
            className={cn(
              'h-full rounded-full transition-all duration-500',
              dimmed ? 'bg-slate-500/60' : 'bg-teal-500/70'
            )}
            style={{ width: `${Math.min(100, Math.max(0, barPercent))}%` }}
          />
        </div>
      )}

      {trendValues && (
        <div className="flex items-center justify-between gap-2">
          <VitalTrendBars
            trend={trend}
            minRange={trendMinRange}
            color={sparkColor}
            muted={dimmed}
            emptyLabel={trendEmptyLabel}
          />
          {trend && (
            <span className="text-[9px] text-slate-600 uppercase tracking-wider flex-shrink-0">
              Last {formatTrendSpan(trend.spanSec)}
            </span>
          )}
        </div>
      )}
    </div>
  );
};

/**
 * DesktopLeftSidebar
 * Quick numeric vitals with mini trend sparklines.
 */
interface DesktopLeftSidebarProps {
  vitalsTrend: VitalsTrend;
}

const DesktopLeftSidebar: React.FC<DesktopLeftSidebarProps> = ({ vitalsTrend }) => {
  const vitals = useStore(s => s.vitals);
  const activity = useStore(s => s.activity);
  const bpValue = vitals.bloodPressure.value;
  const { dimmed, freshness, staleAgeLabel } = useDataFreshness();
  const bpDash = freshness === 'NO_DATA' || bpValue === '--';

  const spo2Percent = typeof vitals.spo2.value === 'number' ? vitals.spo2.value : 0;

  return (
    <aside className="hidden min-[1280px]:block w-72 flex-shrink-0 border-l border-slate-800/80 bg-slate-950/40 overflow-y-auto scrollbar-hide">
      <div className="px-4 py-3 flex items-center justify-between gap-2">
        <h2 className="text-[10px] font-bold uppercase tracking-[0.25em] text-slate-500 mb-0">
          Quick Vitals
        </h2>
        <DataFreshnessBadge
          freshness={freshness}
          staleAgeLabel={staleAgeLabel}
          compact
        />
      </div>

      <div className="px-4 pb-4">
        <VitalRow
          label="Heart Rate"
          status={vitals.heartRate}
          unit="bpm"
          large
          valueColor="#22ff88"
          trendValues={vitalsTrend.hr}
          trendMinRange={TREND_MIN_RANGE.hr}
          sparkColor="#22ff88"
        />

        <div className="grid grid-cols-2 gap-3 border-b border-slate-800/60">
          <VitalRow
            label="Respiration"
            status={vitals.respirationRate}
            unit="bpm"
            borderless
            valueColor="#ffe14a"
            trendValues={vitalsTrend.rr}
            trendMinRange={TREND_MIN_RANGE.rr}
            sparkColor="#ffe14a"
          />
          <VitalRow
            label="Temperature"
            status={vitals.temperature}
            unit="°C"
            borderless
            valueColor="#86efac"
            barPercent={SHOW_TEMPERATURE && typeof vitals.temperature.value === 'number'
              ? ((vitals.temperature.value - 35) / 3) * 100
              : undefined}
          />
        </div>

        <VitalRow
          label="SpO2"
          status={vitals.spo2}
          unit="%"
          valueColor="#22e7ff"
          verticalBar
          trendValues={vitalsTrend.spo2}
          trendMinRange={TREND_MIN_RANGE.spo2}
          sparkColor="#22e7ff"
          barPercent={spo2Percent}
        />

        <div className={cn(
          'py-3 border-b border-slate-800/60 transition-opacity duration-300',
          dimmed && 'opacity-50'
        )}>
          <div
            className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.2em]"
            style={{ color: '#fbbf24' }}
          >
            BP Trend
          </div>
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'text-3xl font-semibold tabular-nums leading-none tracking-tight',
                bpDash ? 'text-slate-600' : dimmed ? 'text-slate-400' : ''
              )}
              style={!bpDash && !dimmed ? { color: '#fbbf24' } : undefined}
            >
              {bpDash ? '--' : bpValue}
            </span>
            {!bpDash && (
              <>
                <span className="text-xs" style={{ color: '#fbbf24' }}>mmHg</span>
                {vitals.bloodPressure.trend !== 'stable' && (
                  <TrendIcon trend={vitals.bloodPressure.trend} size={22} />
                )}
              </>
            )}
          </div>
        </div>

        {(SHOW_ACTIVITY_SELECTOR || SHOW_STEPS) && (
          <div className={cn('py-3 transition-opacity duration-300', dimmed && 'opacity-50')}>
            {SHOW_ACTIVITY_SELECTOR && (
              <>
                <div className="text-[9px] font-bold uppercase tracking-[0.2em] text-slate-500 mb-1.5">
                  Activity
                </div>
                <div className="text-sm text-white font-medium">{activity.activityType}</div>
              </>
            )}
            {SHOW_STEPS && (
              SHOW_ACTIVITY_SELECTOR ? (
                <div className="text-[10px] text-slate-500 mt-0.5">
                  {activity.steps.toLocaleString()} steps
                </div>
              ) : (
                <>
                  <div className="text-[9px] font-bold uppercase tracking-[0.2em] text-slate-500 mb-1.5">
                    Steps
                  </div>
                  <div className="text-sm text-white font-medium">
                    {activity.steps.toLocaleString()}
                  </div>
                </>
              )
            )}
          </div>
        )}
      </div>
    </aside>
  );
};

export default DesktopLeftSidebar;
