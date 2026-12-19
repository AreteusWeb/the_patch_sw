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

/** Bedside parameter colors. The digit keeps this color; the arrow shows the move. */
const ECG_COLOR = '#39ff14';
const RESP_COLOR = '#ffe14a';
const TEMP_COLOR = '#f4f4f5';
const SPO2_COLOR = '#22e7ff';
const BP_COLOR = '#ffffff';

/** Same line as the rest of the app, softened between cells. */
const CELL = 'border-[#2a3140]/40';

function numberColor(trace: string, inactive: boolean): string | undefined {
  if (inactive) return undefined;
  return trace;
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
  const single = useStore(s => s.advancedEcgMode) === 'Single';
  const { freshness } = useDataFreshness();
  const showDash = freshness === 'NO_DATA';
  const washed = freshness === 'STALE';

  const hrColor = numberColor(ECG_COLOR, showDash || washed);
  const respColor = numberColor(RESP_COLOR, showDash || washed);
  const spo2Color = numberColor(SPO2_COLOR, showDash || washed);
  const tempColor = numberColor(TEMP_COLOR, showDash || washed);

  const bpText = String(bpValue);
  const slash = bpText.indexOf('/');
  const sys = slash > 0 ? bpText.slice(0, slash) : bpText;
  const dia = slash > 0 ? bpText.slice(slash + 1) : '';
  const sysN = Number(sys);
  const diaN = Number(dia);
  const bpDash = showDash || bpValue === '--' || !Number.isFinite(sysN) || !Number.isFinite(diaN);
  const bpDigit = numberColor(BP_COLOR, bpDash || washed);
  const mean = bpDash ? null : meanPressure(sysN, diaN);

  const spo2Percent = typeof vitals.spo2.value === 'number' ? vitals.spo2.value : 0;
  const tempText = showDash ? '--' : String(vitals.temperature.value);

  const digitClass = 'font-bold tabular-nums leading-none tracking-tight';
  const spo2Size = single
    ? 'text-[clamp(2.75rem,5vh,4.5rem)]'
    : 'text-[clamp(5rem,11vh,8.25rem)]';
  const midSize = single
    ? 'text-[clamp(2.5rem,4.4vh,3.75rem)]'
    : 'text-[clamp(4.25rem,9vh,6.5rem)]';
  const bpSize = single
    ? 'text-[clamp(2.15rem,3.8vh,3.15rem)]'
    : 'text-[clamp(3.75rem,8vh,5.75rem)]';
  const meanSize = single
    ? 'text-[clamp(1.45rem,2.4vh,2rem)]'
    : 'text-[clamp(2.25rem,4.2vh,3.35rem)]';
  const washedClass = washed ? 'text-slate-400' : '';
  const dashClass = 'text-slate-600';

  const ecgCell = (
    <div
      className={cn('flex min-h-0 overflow-hidden border-b px-2.5 py-0', single ? 'h-full' : 'flex-[1.45]', CELL, washed && 'opacity-50')}
      style={{ containerType: 'size' }}
    >
      <div
        className="flex flex-col justify-start pt-0.5 leading-none font-bold"
        style={{ color: ECG_COLOR }}
      >
        <span className="text-[17px] tracking-wide">ECG</span>
        <span className="text-[13px] font-semibold mt-0.5">bpm</span>
      </div>
      <div className="flex h-full min-h-0 min-w-0 flex-1 items-center justify-end gap-1">
        {!showDash && vitals.heartRate.trend !== 'stable' && (
          <TrendIcon trend={vitals.heartRate.trend} size={22} />
        )}
        <span
          className={cn(digitClass, showDash ? dashClass : washedClass)}
          style={{ fontSize: 'min(14rem, 110cqh)', color: hrColor }}
        >
          {showDash ? '--' : vitals.heartRate.value}
        </span>
      </div>
    </div>
  );

  const respCell = (
    <div className={cn('flex min-h-0 h-full flex-col overflow-hidden px-2.5 py-1.5', single ? 'border-b' : 'border-r', CELL, washed && 'opacity-50')}>
      <div className="text-[17px] font-bold leading-none tracking-wide" style={{ color: RESP_COLOR }}>
        RESP
      </div>
      <div
        className="flex min-h-0 flex-1 items-center justify-end gap-1"
        style={single ? { containerType: 'size' } : undefined}
      >
        {!showDash && vitals.respirationRate.trend !== 'stable' && (
          <TrendIcon trend={vitals.respirationRate.trend} />
        )}
        <span
          className={cn(digitClass, midSize, showDash ? dashClass : washedClass)}
          style={{ color: respColor, fontSize: single ? 'min(4rem, 58cqh)' : undefined }}
        >
          {showDash ? '--' : vitals.respirationRate.value}
        </span>
      </div>
    </div>
  );

  const tempCell = (
    <div className={cn('flex min-h-0 h-full flex-col overflow-hidden px-2.5 py-1.5', single && 'border-l', single && CELL, washed && 'opacity-50')}>
      <div className="text-[17px] font-bold leading-none tracking-wide text-white">
        TEMP
      </div>
      <div
        className="flex min-h-0 flex-1 items-center justify-end gap-1"
        style={single ? { containerType: 'size' } : undefined}
      >
        {!showDash && vitals.temperature.trend !== 'stable' && (
          <TrendIcon trend={vitals.temperature.trend} />
        )}
        <span
          className={cn(digitClass, midSize, showDash ? dashClass : washedClass)}
          style={{ color: tempColor, fontSize: single ? 'min(2.5rem, 52cqh)' : undefined }}
        >
          {tempText}
        </span>
      </div>
    </div>
  );

  const spo2Cell = (
    <div className={cn('flex min-h-0 overflow-hidden border-b px-2.5 py-1.5', single ? 'h-full' : 'flex-[1.15]', CELL, washed && 'opacity-50')}>
      <div className="flex flex-1 flex-col min-w-0">
        <div className="text-[17px] font-bold leading-none tracking-wide" style={{ color: SPO2_COLOR }}>
          SpO2
        </div>
        <div
          className="flex min-h-0 flex-1 items-center justify-end gap-1"
          style={single ? { containerType: 'size' } : undefined}
        >
          {!showDash && vitals.spo2.trend !== 'stable' && (
            <TrendIcon trend={vitals.spo2.trend} size={16} />
          )}
          <span
            className={cn(digitClass, spo2Size, showDash ? dashClass : washedClass)}
            style={{ color: spo2Color, fontSize: single ? 'min(4rem, 58cqh)' : undefined }}
          >
            {showDash ? '--' : vitals.spo2.value}
          </span>
        </div>
      </div>
      <div className="flex flex-col items-center justify-end gap-1 pl-3 pb-1">
        <span className={cn('font-bold leading-none', single ? 'text-xl' : 'text-2xl')} style={{ color: SPO2_COLOR }}>%</span>
        <Spo2Bar
          percent={spo2Percent}
          color={spo2Color ?? SPO2_COLOR}
          empty={showDash}
        />
      </div>
    </div>
  );

  const bpCell = (
    <div className={cn('flex min-h-0 flex-col overflow-hidden px-2.5 py-1.5', single ? 'h-full' : 'flex-1', washed && 'opacity-50')}>
      <div className="flex items-start justify-between">
        <span className="text-[17px] font-bold leading-none tracking-wide text-white">BP</span>
          <span className={cn('font-semibold leading-none text-slate-300', single ? 'text-xs' : 'text-xl')}>mmHg</span>
      </div>
      <div
        className="flex min-h-0 min-w-0 flex-1 items-center justify-end gap-2"
        style={single ? { containerType: 'size' } : undefined}
      >
        {!bpDash && vitals.bloodPressure.trend !== 'stable' && (
          <TrendIcon trend={vitals.bloodPressure.trend} size={16} />
        )}
        <span
          className={cn(digitClass, bpSize, bpDash ? dashClass : washedClass)}
          style={{ color: bpDigit, fontSize: single ? 'min(2rem, 48cqh)' : undefined }}
        >
          {bpDash ? '---/---' : `${sys}/${dia}`}
        </span>
        <span
          className={cn(digitClass, meanSize, 'pb-0.5', bpDash ? dashClass : washedClass)}
          style={{ color: bpDigit, fontSize: single ? 'min(1.25rem, 30cqh)' : undefined }}
        >
          {bpDash ? '' : `(${mean})`}
        </span>
      </div>
    </div>
  );

  const activityCell = (SHOW_ACTIVITY_SELECTOR || SHOW_STEPS) ? (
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
  ) : null;

  if (single) {
    return (
      <aside
        className={cn(
          'col-start-2 row-span-7 hidden min-h-0 min-w-0 grid-rows-subgrid overflow-hidden bg-[#0a0a0f] min-[1280px]:grid',
          'border-l border-[#2a3140]',
        )}
        style={{ gridTemplateRows: 'subgrid' }}
      >
        <div className="min-h-0" />
        {ecgCell}
        {spo2Cell}
        {respCell}
        <div className={cn('grid h-full min-h-0 grid-cols-[1.45fr_1fr] border-b', CELL)}>
          {bpCell}
          {tempCell}
        </div>
        <div className="min-h-0" />
        <div className="min-h-0">{activityCell}</div>
      </aside>
    );
  }

  return (
    <aside className={cn(
      'hidden min-[1280px]:flex w-[300px] flex-shrink-0 h-full min-h-0 flex-col bg-[#0a0a0f] overflow-hidden',
      'border-l border-[#2a3140]',
    )}>
      {ecgCell}
      <div className={cn('grid min-h-0 flex-1 grid-cols-2 border-b', CELL)}>
        {respCell}
        {tempCell}
      </div>
      {spo2Cell}
      {bpCell}
      {activityCell}
    </aside>
  );
};

export default DesktopLeftSidebar;
