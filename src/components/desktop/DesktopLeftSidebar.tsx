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
  type VitalsTrend,
} from '../../lib/vitalsTrend';
import VitalTrendBars from './VitalTrendBars';

const ALARM_MODERATE = '#fb923c';
const ALARM_CRITICAL = '#fb7185';

/** Trace color when the reading is in range. Orange, then red, when it is not. */
function numberColor(
  trace: string | undefined,
  severity: VitalStatus['severity'],
  inactive: boolean,
): string | undefined {
  if (inactive) return undefined;
  if (severity === 'critical') return ALARM_CRITICAL;
  if (severity === 'moderate') return ALARM_MODERATE;
  return trace ?? '#f8fafc';
}

function bpSeverity(sys: number, dia: number): VitalStatus['severity'] {
  if (sys >= 180 || sys < 90 || dia >= 120 || dia < 60) return 'critical';
  if (sys >= 140 || sys < 100 || dia >= 90) return 'moderate';
  return 'normal';
}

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
  /** lg = heart rate, md = SpO2, sm = respiration and temperature. */
  size?: 'lg' | 'md' | 'sm';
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
  size = 'md',
  valueColor,
  verticalBar = false,
  borderless = false,
  trendValues,
  trendMinRange = 1,
  sparkColor = '#2dd4bf',
  barPercent,
}) => {
  const { freshness, isLiveData } = useDataFreshness();
  // NO_DATA → dashes. STALE keeps the last number in grey.
  // DEMO uses the real colors so the mock previews the live column.
  const showDash = freshness === 'NO_DATA';
  const washed = freshness === 'STALE';

  const trend = React.useMemo(
    () => trendValues
      ? buildTrendBuckets(trendValues, QUICK_VITALS_TREND_WINDOW_SEC, QUICK_VITALS_TREND_BARS)
      : null,
    [trendValues]
  );
  const trendEmptyLabel = !trendValues
    ? 'No sensor'
    : isLiveData ? 'Collecting trend data…' : 'No data yet';
  const inactive = showDash || washed;
  const digits = numberColor(valueColor, status.severity, inactive);

  return (
    <div
      className={cn(
        'py-3 transition-opacity duration-300',
        !borderless && 'border-b border-slate-800/60 last:border-b-0',
        washed && 'opacity-50'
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
              size === 'lg' ? 'text-8xl' : size === 'sm' ? 'text-4xl' : 'text-6xl',
              showDash ? 'text-slate-600' : washed ? 'text-slate-400' : ''
            )}
            style={digits ? { color: digits } : undefined}
          >
            {showDash ? '--' : status.value}
          </span>
          {unit && !showDash && !verticalBar && (
            <span className="text-xs" style={{ color: digits ?? valueColor ?? '#64748b' }}>{unit}</span>
          )}
          {!showDash && status.trend !== 'stable' && (
            <TrendIcon
              trend={status.trend}
              size={size === 'lg' ? 28 : size === 'sm' ? 16 : 22}
            />
          )}
        </div>
        {verticalBar && (
          <div className="flex flex-col items-center gap-1 flex-shrink-0 pb-0.5">
            {unit && (
              <span className="text-[10px] leading-none" style={{ color: valueColor ?? '#64748b' }}>
                {unit}
              </span>
            )}
            <div className={cn(
              'w-1.5 rounded-full bg-slate-800 overflow-hidden flex items-end',
              size === 'lg' ? 'h-16' : size === 'sm' ? 'h-10' : 'h-16'
            )}>
              <div
                className="w-full rounded-full transition-all duration-500"
                style={{
                  height: showDash ? '0%' : `${Math.min(100, Math.max(0, barPercent ?? 0))}%`,
                  background: washed ? 'rgb(148 163 184 / 0.55)' : (digits ?? valueColor ?? '#22e7ff'),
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
              washed ? 'bg-slate-500/60' : 'bg-teal-500/70'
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
            muted={washed}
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

const BP_COLOR = '#fbbf24';

/** Systolic large, diastolic smaller, so the pair is not one equal string. */
const BpReadout: React.FC<{
  value: VitalStatus['value'];
  dash: boolean;
  dimmed: boolean;
  trend: VitalStatus['trend'];
}> = ({ value, dash, dimmed, trend }) => {
  const text = String(value);
  const slash = text.indexOf('/');
  const sys = slash > 0 ? text.slice(0, slash) : text;
  const dia = slash > 0 ? text.slice(slash + 1) : '';
  const sysN = Number(sys);
  const diaN = Number(dia);
  const severity = !dash && Number.isFinite(sysN) && Number.isFinite(diaN)
    ? bpSeverity(sysN, diaN)
    : 'normal';
  const color = numberColor(BP_COLOR, severity, dash || dimmed);

  return (
    <div className={cn(
      'py-3 border-b border-slate-800/60 transition-opacity duration-300',
      dimmed && 'opacity-50'
    )}>
      <div
        className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.2em]"
        style={{ color: BP_COLOR }}
      >
        BP Trend
      </div>
      <div className="flex items-end gap-1.5">
        <span
          className={cn(
            'text-6xl font-semibold tabular-nums leading-none tracking-tight',
            dash ? 'text-slate-600' : dimmed ? 'text-slate-400' : ''
          )}
          style={color ? { color } : undefined}
        >
          {dash ? '--' : sys}
        </span>
        {!dash && dia && (
          <span
            className={cn(
              'text-5xl font-semibold tabular-nums leading-none pb-0.5',
              dimmed ? 'text-slate-400' : ''
            )}
            style={color ? { color } : undefined}
          >
            /{dia}
          </span>
        )}
        {!dash && (
          <>
            <span className="text-xs pb-0.5" style={{ color: color ?? BP_COLOR }}>mmHg</span>
            {trend !== 'stable' && <TrendIcon trend={trend} size={22} />}
          </>
        )}
      </div>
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

const DesktopLeftSidebar: React.FC<DesktopLeftSidebarProps> = () => {
  const vitals = useStore(s => s.vitals);
  const activity = useStore(s => s.activity);
  const bpValue = vitals.bloodPressure.value;
  const { freshness, staleAgeLabel } = useDataFreshness();
  const washed = freshness === 'STALE';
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
          size="lg"
          valueColor="#22ff88"
        />

        <VitalRow
          label="SpO2"
          status={vitals.spo2}
          unit="%"
          size="md"
          valueColor="#22e7ff"
          verticalBar
          barPercent={spo2Percent}
        />

        <BpReadout
          value={bpValue}
          dash={bpDash}
          dimmed={washed}
          trend={vitals.bloodPressure.trend}
        />

        <div className="grid grid-cols-2 gap-3 border-b border-slate-800/60">
          <VitalRow
            label="Respiration"
            status={vitals.respirationRate}
            unit="bpm"
            size="sm"
            borderless
            valueColor="#ffe14a"
          />
          <VitalRow
            label="Temperature"
            status={vitals.temperature}
            unit="°C"
            size="sm"
            borderless
            valueColor="#86efac"
            barPercent={SHOW_TEMPERATURE && typeof vitals.temperature.value === 'number'
              ? ((vitals.temperature.value - 35) / 3) * 100
              : undefined}
          />
        </div>

        {(SHOW_ACTIVITY_SELECTOR || SHOW_STEPS) && (
          <div className={cn('py-3 transition-opacity duration-300', washed && 'opacity-50')}>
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
