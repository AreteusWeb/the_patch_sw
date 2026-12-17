import React from 'react';
import { ArrowDown, ArrowUp, Minus } from 'lucide-react';
import useStore from '../../store/useStore';
import { cn } from '../../utils/cn';
import type { VitalStatus } from '../../types';
import { useDataFreshness } from '../../hooks/useDataFreshness';
import {
  SHOW_ACTIVITY_SELECTOR,
  SHOW_STEPS,
} from '../../lib/appConfig';
import type { VitalsTrend } from '../../lib/vitalsTrend';

const ALARM_MODERATE = '#fb923c';
const ALARM_CRITICAL = '#fb7185';

/** Bedside parameter colors. Alarm orange, then red, replaces the digit only. */
const ECG_COLOR = '#39ff14';
const RESP_COLOR = '#ffe14a';
const TEMP_COLOR = '#f4f4f5';
const SPO2_COLOR = '#22e7ff';
const BP_COLOR = '#ffffff';

/** Light rules only between the number cells. */
const CELL = 'border-white/80';

function numberColor(
  trace: string,
  severity: VitalStatus['severity'],
  inactive: boolean,
): string | undefined {
  if (inactive) return undefined;
  if (severity === 'critical') return ALARM_CRITICAL;
  if (severity === 'moderate') return ALARM_MODERATE;
  return trace;
}

function bpSeverity(sys: number, dia: number): VitalStatus['severity'] {
  if (sys >= 180 || sys < 90 || dia >= 120 || dia < 60) return 'critical';
  if (sys >= 140 || sys < 100 || dia >= 90) return 'moderate';
  return 'normal';
}

/** Mean arterial pressure, same rounding a bedside monitor prints in parentheses. */
function meanPressure(sys: number, dia: number): number {
  return Math.round(dia + (sys - dia) / 3);
}

const TrendIcon: React.FC<{ trend: VitalStatus['trend']; size?: number }> = ({ trend, size = 14 }) => {
  if (trend === 'up') return <ArrowUp size={size} className="text-amber-300" />;
  if (trend === 'down') return <ArrowDown size={size} className="text-sky-300" />;
  return null;
};

/** Short vertical bar to the right of SpO2, the way a pleth strength mark sits on a monitor. */
const Spo2Bar: React.FC<{ percent: number; color: string; empty: boolean }> = ({
  percent,
  color,
  empty,
}) => {
  const segments = 7;
  const lit = empty ? 0 : Math.round((Math.min(100, Math.max(0, percent)) / 100) * segments);
  return (
    <div className="flex flex-col-reverse gap-[3px]" aria-hidden>
      {Array.from({ length: segments }, (_, i) => (
        <div
          key={i}
          className="h-[3px] w-2.5"
          style={{ background: i < lit ? color : 'rgba(255,255,255,0.18)' }}
        />
      ))}
    </div>
  );
};

interface DesktopLeftSidebarProps {
  vitalsTrend: VitalsTrend;
}

/**
 * Numeric column to the right of the waveforms.
 * Cell order, colors, and relative sizes follow a bedside monitor:
 * ECG across the top, RESP | TEMP, SpO2 with the % bar, BP as sys/dia (mean).
 */
const DesktopLeftSidebar: React.FC<DesktopLeftSidebarProps> = () => {
  const vitals = useStore(s => s.vitals);
  const activity = useStore(s => s.activity);
  const bpValue = vitals.bloodPressure.value;
  const { freshness } = useDataFreshness();
  const showDash = freshness === 'NO_DATA';
  const washed = freshness === 'STALE';

  const hrColor = numberColor(ECG_COLOR, vitals.heartRate.severity, showDash || washed);
  const respColor = numberColor(RESP_COLOR, vitals.respirationRate.severity, showDash || washed);
  const spo2Color = numberColor(SPO2_COLOR, vitals.spo2.severity, showDash || washed);
  const tempColor = numberColor(TEMP_COLOR, vitals.temperature.severity, showDash || washed);

  const bpText = String(bpValue);
  const slash = bpText.indexOf('/');
  const sys = slash > 0 ? bpText.slice(0, slash) : bpText;
  const dia = slash > 0 ? bpText.slice(slash + 1) : '';
  const sysN = Number(sys);
  const diaN = Number(dia);
  const bpDash = showDash || bpValue === '--' || !Number.isFinite(sysN) || !Number.isFinite(diaN);
  const bpSev = bpDash ? 'normal' : bpSeverity(sysN, diaN);
  const bpDigit = numberColor(BP_COLOR, bpSev, bpDash || washed);
  const mean = bpDash ? null : meanPressure(sysN, diaN);

  const spo2Percent = typeof vitals.spo2.value === 'number' ? vitals.spo2.value : 0;
  const tempText = showDash ? '--' : String(vitals.temperature.value);

  const digitClass = 'font-bold tabular-nums leading-none tracking-tight';
  const washedClass = washed ? 'text-slate-400' : '';
  const dashClass = 'text-slate-600';

  return (
    <aside className={cn(
      'hidden min-[1280px]:flex w-[300px] flex-shrink-0 h-full min-h-0 flex-col bg-[#0a0a0f] overflow-hidden',
      'border-l border-slate-800/80',
    )}>
      {/* ECG — largest cell, label stacked at the left, number filling the rest */}
      <div className={cn('flex flex-[1.45] min-h-0 border-b px-2.5 py-1.5', CELL, washed && 'opacity-50')}>
        <div
          className="flex flex-col justify-start pt-0.5 leading-none font-bold"
          style={{ color: ECG_COLOR }}
        >
          <span className="text-[17px] tracking-wide">ECG</span>
          <span className="text-[13px] font-semibold mt-0.5">bpm</span>
        </div>
        <div className="flex flex-1 items-center justify-end gap-1 min-w-0">
          {!showDash && vitals.heartRate.trend !== 'stable' && (
            <TrendIcon trend={vitals.heartRate.trend} size={18} />
          )}
          <span
            className={cn(digitClass, 'text-[5.25rem]', showDash ? dashClass : washedClass)}
            style={hrColor ? { color: hrColor } : undefined}
          >
            {showDash ? '--' : vitals.heartRate.value}
          </span>
        </div>
      </div>

      {/* RESP | TEMP — one row, split down the middle */}
      <div className={cn('grid flex-1 min-h-0 grid-cols-2 border-b', CELL, washed && 'opacity-50')}>
        <div className={cn('flex flex-col px-2.5 py-1.5 border-r min-h-0', CELL)}>
          <div className="text-[17px] font-bold leading-none tracking-wide" style={{ color: RESP_COLOR }}>
            RESP
          </div>
          <div className="flex flex-1 items-center justify-end gap-1">
            {!showDash && vitals.respirationRate.trend !== 'stable' && (
              <TrendIcon trend={vitals.respirationRate.trend} />
            )}
            <span
              className={cn(digitClass, 'text-6xl', showDash ? dashClass : washedClass)}
              style={respColor ? { color: respColor } : undefined}
            >
              {showDash ? '--' : vitals.respirationRate.value}
            </span>
          </div>
        </div>
        <div className="flex flex-col px-2.5 py-1.5 min-h-0">
          <div className="text-[17px] font-bold leading-none tracking-wide text-white">
            TEMP
          </div>
          <div className="mt-1.5 flex flex-col gap-0.5 text-[13px] font-semibold leading-tight text-white">
            <div className="flex items-baseline justify-between gap-2">
              <span>T1</span>
              <span
                className={cn('tabular-nums', showDash ? dashClass : washedClass)}
                style={tempColor ? { color: tempColor } : undefined}
              >
                {tempText}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-2 text-slate-500">
              <span>T2</span>
              <span className="tabular-nums">---</span>
            </div>
            <div className="flex items-baseline justify-between gap-2 text-slate-500">
              <span>TD</span>
              <span className="tabular-nums">---</span>
            </div>
          </div>
        </div>
      </div>

      {/* SpO2 — number left, % and the short bar on the right */}
      <div className={cn('flex flex-[1.15] min-h-0 border-b px-2.5 py-1.5', CELL, washed && 'opacity-50')}>
        <div className="flex flex-1 flex-col min-w-0">
          <div className="text-[17px] font-bold leading-none tracking-wide" style={{ color: SPO2_COLOR }}>
            SpO2
          </div>
          <div className="flex flex-1 items-center justify-end gap-1">
            {!showDash && vitals.spo2.trend !== 'stable' && (
              <TrendIcon trend={vitals.spo2.trend} size={16} />
            )}
            <span
              className={cn(digitClass, 'text-7xl', showDash ? dashClass : washedClass)}
              style={spo2Color ? { color: spo2Color } : undefined}
            >
              {showDash ? '--' : vitals.spo2.value}
            </span>
          </div>
        </div>
        <div className="flex flex-col items-center justify-end gap-1 pl-3 pb-1">
          <span className="text-[12px] font-bold leading-none" style={{ color: SPO2_COLOR }}>%</span>
          <Spo2Bar
            percent={spo2Percent}
            color={spo2Color ?? SPO2_COLOR}
            empty={showDash}
          />
        </div>
      </div>

      {/* BP — sys/dia large, mean in parentheses, unit on the label row */}
      <div className={cn('flex flex-1 min-h-0 flex-col px-2.5 py-1.5', washed && 'opacity-50')}>
        <div className="flex items-start justify-between">
          <span className="text-[17px] font-bold leading-none tracking-wide text-white">BP</span>
          <span className="text-[11px] font-semibold leading-none text-slate-300">mmHg</span>
        </div>
        <div className="flex flex-1 items-center justify-end gap-2 min-w-0">
          {!bpDash && vitals.bloodPressure.trend !== 'stable' && (
            <TrendIcon trend={vitals.bloodPressure.trend} size={16} />
          )}
          <span
            className={cn(digitClass, 'text-5xl', bpDash ? dashClass : washedClass)}
            style={bpDigit ? { color: bpDigit } : undefined}
          >
            {bpDash ? '---/---' : `${sys}/${dia}`}
          </span>
          <span
            className={cn(digitClass, 'text-3xl pb-0.5', bpDash ? dashClass : washedClass)}
            style={bpDigit ? { color: bpDigit } : undefined}
          >
            {bpDash ? '' : `(${mean})`}
          </span>
        </div>
      </div>

      {(SHOW_ACTIVITY_SELECTOR || SHOW_STEPS) && (
        <div className={cn('flex-shrink-0 border-t px-2.5 py-2', CELL, washed && 'opacity-50')}>
          {SHOW_ACTIVITY_SELECTOR && (
            <>
              <div className="text-[9px] font-bold uppercase tracking-[0.2em] text-slate-500 mb-1">
                Activity
              </div>
              <div className="text-sm text-white font-medium">{activity.activityType}</div>
            </>
          )}
          {SHOW_STEPS && (
            <div className="text-[10px] text-slate-500 mt-0.5">
              {activity.steps.toLocaleString()} steps
            </div>
          )}
        </div>
      )}
    </aside>
  );
};

export default DesktopLeftSidebar;
