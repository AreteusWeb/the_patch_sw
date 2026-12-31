import React from 'react';
import {
  Cable,
  Download,
  Pause,
  Play,
  Settings,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react';
import useStore from '../../store/useStore';
import { cn } from '../../utils/cn';
import { uiGreenOn } from './uiGreen';
import { openElectrodeGuide } from '../../lib/electrodeGuide';
import { formatSessionClock } from '../../utils/fitnessMetrics';
import { useFitnessSessionElapsed } from '../../hooks/useFitnessSessionElapsed';
import { exportSessionJson } from '../../utils/exportSessionJson';
import { canStartTrainingSession, useDataFreshness } from '../../hooks/useDataFreshness';
import { SHOW_BATTERY } from '../../lib/appConfig';
import { isDeviceAccount } from '../../lib/isDeviceAccount';

/** Calendar day index from account createdAt. Day 1 = the start date. */
function monitoringDayNumber(startMs: number, now = new Date()): number {
  const start = new Date(startMs);
  const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.floor((today.getTime() - startDay.getTime()) / 86_400_000);
  return Math.max(1, diff + 1);
}

/**
 * Clinical monitoring line.
 * Start comes from users/{uid}.createdAt (no session.startDate exists).
 * "of Y" stays a dash — there is no plannedDurationDays on the patient/session.
 */
function formatMonitoringLine(accountCreatedAt: number | null): string {
  if (accountCreatedAt == null) {
    return 'Monitoring: Day — of — • Started —';
  }
  const started = new Date(accountCreatedAt).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
  return `Monitoring: Day ${monitoringDayNumber(accountCreatedAt)} of — • Started ${started}`;
}

interface DesktopPatientBarProps {
  coachOpen: boolean;
  onToggleCoach: () => void;
}

/**
 * DesktopPatientBar
 * Responsive top bar: collapses labels / center status when the window narrows
 * so controls never overlap.
 */
const DesktopPatientBar: React.FC<DesktopPatientBarProps> = ({
  coachOpen,
  onToggleCoach,
}) => {
  const {
    currentUser,
    connectionStatus,
    batteryLevel,
    historyOffset,
    isLive,
    setIsLive,
    setIsAdvancedMenuOpen,
    notchFilterEnabled,
    setNotchFilterEnabled,
    desktopLayout,
    setDesktopLayout,
    fitnessSessionStatus,
    startFitnessSession,
    pauseFitnessSession,
    resumeFitnessSession,
    endFitnessSession,
  } = useStore();

  const isGuest = !isDeviceAccount(currentUser);
  const setAuthScreenOpen = useStore(s => s.setAuthScreenOpen);
  const displayName = isGuest
    ? 'Guest'
    : (currentUser?.displayName ?? currentUser?.email?.split('@')[0] ?? 'Patient');

  const patientId = isGuest ? 'Guest' : (currentUser?.uid?.slice(0, 8).toUpperCase() ?? '—');
  const accountCreatedAt = useStore(s => s.accountCreatedAt);
  const isViewingPast = historyOffset > 0;
  const isFitness = desktopLayout === 'fitness';
  const { freshness, isLiveData } = useDataFreshness();

  // Align header STATUS with the same freshness model as Quick Vitals / waveforms.
  const patchLive = isLiveData;

  const statusLabel = isViewingPast
    ? 'REVIEWING HISTORY'
    : freshness === 'DEMO'
      ? 'DEMO'
      : patchLive
        ? 'CONNECTED'
        : connectionStatus === 'Connecting'
          ? 'WAITING FOR PATCH'
          : 'OFFLINE';

  const statusColor = isViewingPast
    ? 'text-slate-300'
    : freshness === 'DEMO'
      ? 'text-amber-300'
      : patchLive
        ? 'text-[#39ff14]'
        : connectionStatus === 'Connecting'
          ? 'text-slate-300'
          : 'text-rose-400';

  const patchLabel = patchLive
    ? 'Patch Connected'
    : freshness === 'DEMO'
      ? 'Demo Stream'
      : 'Patch Disconnected';
  const patchColor = patchLive
    ? 'text-[#39ff14]'
    : freshness === 'DEMO'
      ? 'text-amber-300'
      : 'text-rose-400';

  const sessionElapsed = useFitnessSessionElapsed();
  const sessionActive =
    fitnessSessionStatus === 'recording' || fitnessSessionStatus === 'paused';
  const canStartSession = canStartTrainingSession(freshness);
  // Guests still tap Start to open sign-in. Signed-in users need a live Patch.
  const startBlocked = !isGuest && !sessionActive && !canStartSession;

  const sessionStatusLabel =
    fitnessSessionStatus === 'recording' ? 'Recording'
      : fitnessSessionStatus === 'paused' ? 'Paused'
        : fitnessSessionStatus === 'ended' ? 'Ended'
          : 'Idle';

  const handleFitnessPrimary = () => {
    if (isGuest) {
      setAuthScreenOpen(true);
      return;
    }
    if (fitnessSessionStatus === 'idle' || fitnessSessionStatus === 'ended') {
      if (!canStartSession) return;
      startFitnessSession();
      return;
    }
    endFitnessSession();
  };

  const handlePauseResume = () => {
    if (isFitness && sessionActive) {
      if (fitnessSessionStatus === 'recording') pauseFitnessSession();
      else resumeFitnessSession();
      return;
    }
    setIsLive(!isLive);
  };

  const actionBtnClass =
    'flex items-center justify-center gap-1.5 h-9 xl:h-10 px-2.5 xl:px-3.5 rounded-lg border border-[#2a3140] bg-[#0c0e14] text-[11px] xl:text-xs font-medium text-slate-400 hover:text-slate-200 transition-colors';

  const iconBtnClass =
    'h-9 w-9 xl:h-10 xl:w-10 flex items-center justify-center rounded-lg border transition-all shrink-0';

  const pauseLabel = isFitness
    ? (fitnessSessionStatus === 'recording' ? 'Pause' : 'Resume')
    : (isLive ? 'Pause Recording' : 'Resume');

  const exportLabel = isFitness ? 'Export' : 'Export Data';

  return (
    <header className="relative flex-shrink-0 border-b border-[#2a3140] bg-[#0a0a0f] z-20">
      <div className="px-3 xl:px-6 py-2.5 xl:py-3 flex items-center justify-between gap-2 xl:gap-4 min-h-[52px] xl:min-h-[56px]">
        {/* Left: identity + mode toggle */}
        <div className="flex items-center gap-2 xl:gap-5 min-w-0 z-10">
          <div className="flex flex-col gap-0.5 min-w-0">
            <div className="flex items-center gap-2 xl:gap-3 text-sm flex-wrap">
              <span className="font-semibold text-white truncate max-w-[9rem] sm:max-w-[14rem] xl:max-w-none">
                {isFitness ? `Athlete: ${displayName}` : `Patient: ${displayName}`}
              </span>
              {!isFitness && (
                <span className="hidden 2xl:inline text-slate-400 tabular-nums text-sm">
                  <span className="text-slate-600 mr-2">|</span>
                  ID: {patientId}
                </span>
              )}
            </div>

            {/* Compact status — shown when center status is hidden */}
            <div className="2xl:hidden flex items-center gap-1.5 min-w-0">
              <span className={cn('text-[10px] font-medium truncate', statusColor)}>
                {statusLabel}
              </span>
              <span className="text-slate-700">·</span>
              <span className={cn('text-[10px] truncate', patchColor)}>{patchLabel}</span>
            </div>

            <div className="hidden xl:block min-h-[18px] text-[11px] text-slate-500">
              {isFitness ? (
                <span className="truncate">
                  Session:{' '}
                  <span className={cn(
                    'font-semibold',
                    fitnessSessionStatus === 'recording' && 'text-teal-400',
                    fitnessSessionStatus === 'paused' && 'text-amber-400',
                    fitnessSessionStatus === 'ended' && 'text-slate-300',
                  )}>
                    {sessionStatusLabel}
                  </span>
                  {' • '}
                  <span className="text-white font-semibold tabular-nums">
                    {formatSessionClock(sessionElapsed)}
                  </span>
                </span>
              ) : (
                <span>{formatMonitoringLine(accountCreatedAt)}</span>
              )}
            </div>
          </div>

          <div
            className="flex-shrink-0 flex items-center h-9 xl:h-10 p-0.5 rounded-lg border border-[#2a3140] bg-[#0c0e14]"
            role="group"
            aria-label="Desktop layout mode"
          >
            <button
              type="button"
              onClick={() => setDesktopLayout('normal')}
              aria-pressed={!isFitness}
              className={cn(
                'h-full px-2.5 xl:px-3.5 rounded-md text-[11px] xl:text-xs font-medium transition-colors',
                !isFitness
                  ? uiGreenOn
                  : 'border border-transparent text-slate-500 hover:text-slate-300'
              )}
            >
              Normal
            </button>
            <button
              type="button"
              onClick={() => setDesktopLayout('fitness')}
              aria-pressed={isFitness}
              className={cn(
                'h-full px-2.5 xl:px-3.5 rounded-md text-[11px] xl:text-xs font-medium transition-colors',
                isFitness
                  ? uiGreenOn
                  : 'border border-transparent text-slate-500 hover:text-slate-300'
              )}
            >
              Fitness
            </button>
          </div>

          <button
            type="button"
            onClick={openElectrodeGuide}
            className={actionBtnClass}
            title="Electrode Guide"
          >
            <Cable size={14} />
            <span className="hidden lg:inline">Electrode Guide</span>
          </button>
        </div>

        {/* Right: actions — labels collapse to icons when narrow */}
        <div className="flex items-center gap-1 xl:gap-2 flex-shrink-0 z-10">
          {isFitness && (
            <button
              type="button"
              onClick={handleFitnessPrimary}
              disabled={startBlocked}
              className={cn(
                actionBtnClass,
                sessionActive && 'border-rose-500/40 text-rose-300 hover:text-rose-200',
                startBlocked && 'opacity-40 cursor-not-allowed hover:text-slate-300 hover:border-slate-800'
              )}
              title={
                sessionActive
                  ? 'End training session'
                  : startBlocked
                    ? 'Connect a live Patch to start a session'
                    : fitnessSessionStatus === 'ended'
                      ? 'Start a new training session'
                      : 'Start training session'
              }
            >
              {sessionActive ? <Square size={14} /> : <Play size={14} />}
              <span className="hidden xl:inline">
                {sessionActive
                  ? 'End Session'
                  : fitnessSessionStatus === 'ended'
                    ? 'New Session'
                    : 'Start Session'}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={handlePauseResume}
            disabled={isFitness && (fitnessSessionStatus === 'idle' || fitnessSessionStatus === 'ended')}
            className={cn(
              actionBtnClass,
              isFitness && (fitnessSessionStatus === 'idle' || fitnessSessionStatus === 'ended')
                && 'opacity-40 cursor-not-allowed hover:text-slate-300 hover:border-slate-800'
            )}
            title={pauseLabel}
          >
            {isFitness
              ? (fitnessSessionStatus === 'recording' ? <Pause size={14} /> : <Play size={14} />)
              : (isLive ? <Pause size={14} /> : <Play size={14} />)}
            <span className="hidden xl:inline">{pauseLabel}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (isGuest) {
                setAuthScreenOpen(true);
                return;
              }
              exportSessionJson(isFitness ? 'fitness' : 'clinical');
            }}
            className={actionBtnClass}
            title={isGuest ? 'Sign in to export' : exportLabel}
          >
            <Download size={14} />
            <span className="hidden xl:inline">{exportLabel}</span>
          </button>

          <button
            type="button"
            onClick={onToggleCoach}
            className={cn(
              actionBtnClass,
              coachOpen && uiGreenOn
            )}
            title="AI Coach"
          >
            <Sparkles size={14} />
            <span className="hidden lg:inline">AI Coach</span>
          </button>

          <button
            onClick={() => setNotchFilterEnabled(!notchFilterEnabled)}
            title={
              notchFilterEnabled
                ? '60 Hz notch filter ON — removes electrical hum from the ECG'
                : '60 Hz notch filter OFF — click to cut electrical hum from the ECG'
            }
            className={cn(
              iconBtnClass,
              notchFilterEnabled
                ? uiGreenOn
                : 'bg-[#0c0e14] border-[#2a3140] text-slate-500 hover:text-slate-300'
            )}
          >
            <Zap size={16} />
          </button>

          {isGuest && (
            <button
              type="button"
              onClick={() => setAuthScreenOpen(true)}
              className={actionBtnClass}
              title="Sign in"
            >
              Sign in
            </button>
          )}

          <button
            onClick={() => setIsAdvancedMenuOpen(true)}
            className={cn(
              iconBtnClass,
              'border-[#2a3140] bg-[#0c0e14] text-slate-500 hover:text-slate-300'
            )}
            title="Settings & menu"
          >
            <Settings size={16} />
          </button>
        </div>
      </div>

      {/* Center status — only when there is real room (avoids overlap) */}
      <div className="hidden 2xl:flex absolute inset-0 items-center justify-center pointer-events-none z-0 px-4">
        <div className="flex flex-col items-center text-center gap-0.5">
          <span
            className={cn(
              'text-[11px] font-medium leading-tight',
              statusColor
            )}
          >
            Status: {statusLabel}
          </span>
          <span className={cn('text-[11px] font-medium tracking-wide leading-tight', patchColor)}>
            {patchLabel}
            {patchLive && SHOW_BATTERY && (
              <span className="text-slate-500 font-normal">
                {' '}
                •{' '}
                {/* No battery data path exists yet (setBatteryLevel is never called). */}
                {batteryLevel != null
                  ? `${batteryLevel}% Battery`
                  : 'Battery monitoring coming soon'}
              </span>
            )}
          </span>
        </div>
      </div>
    </header>
  );
};

export default DesktopPatientBar;
