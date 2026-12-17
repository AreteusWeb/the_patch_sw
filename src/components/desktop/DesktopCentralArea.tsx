import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import useStore from '../../store/useStore';
import EcgPaperControls from './EcgPaperControls';
import MultiChannelWaveformCanvas from './MultiChannelWaveformCanvas';
import MultiChannelSweepCanvas from './MultiChannelSweepCanvas';
import {
  resolveWaveformMode,
  SHOW_ACTIVITY_SELECTOR,
  SHOW_ECG_CONTROLS,
  SHOW_STEPS,
  SHOW_TEMPERATURE,
  type WaveformDrawMode,
} from '../../lib/appConfig';
import { desktopChannelsForLeadView } from './desktopWaveformChannels';
import DesktopLeadModeControl from './DesktopLeadModeControl';
import { cn } from '../../utils/cn';
import { uiGreenOn } from './uiGreen';
import { useDataFreshness } from '../../hooks/useDataFreshness';
import MockSignalButton from '../MockSignalButton';
import PatchNoDataHint from '../PatchNoDataHint';
import MockDataBadge from '../MockDataBadge';

const MAX_HISTORY_SECONDS = 3600;

interface DesktopCentralAreaProps {
  waveforms: number[][];
  /** Seconds of waveform history actually held in the ring buffers. */
  bufferedSeconds: number;
  /** Omit to follow VITE_ENABLE_SWEEP_GRAPH. History scrubbing stays on scroll. */
  mode?: WaveformDrawMode;
}

function formatBufferedDuration(totalSeconds: number): string {
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m} min`;
}

/**
 * DesktopCentralArea — compact single-canvas multi-channel monitor + scrubber.
 */
const DesktopCentralArea: React.FC<DesktopCentralAreaProps> = ({ waveforms, bufferedSeconds, mode }) => {
  const historyOffset = useStore(s => s.historyOffset);
  const setHistoryOffset = useStore(s => s.setHistoryOffset);
  const vitals = useStore(s => s.vitals);
  const activity = useStore(s => s.activity);
  const ecgGridEnabled = useStore(s => s.ecgGridEnabled);
  const ecgPaperSpeed = useStore(s => s.ecgPaperSpeed);
  const ecgGain = useStore(s => s.ecgGain);
  const advancedEcgMode = useStore(s => s.advancedEcgMode);
  const selectedLeadIndex = useStore(s => s.selectedLeadIndex);
  const channels = desktopChannelsForLeadView(advancedEcgMode, selectedLeadIndex);
  const single = advancedEcgMode === 'Single';

  const paperGrid = ecgGridEnabled ? 'clinical' : 'off';
  const isLive = historyOffset === 0;
  const showSweep = resolveWaveformMode(mode) === 'sweep' && isLive;
  const { isLiveData } = useDataFreshness();
  const lastRealDataAt = useStore(s => s.lastRealDataAt);

  // Span of data actually in the buffer (was a fixed 105-minute window).
  // The buffer ends at the newest sample; if the stream had gaps the start
  // time is approximate, since the buffer only counts received samples.
  const timeRange = React.useMemo(() => {
    if (bufferedSeconds <= 0 || lastRealDataAt == null) return 'No data buffered yet';
    const fmt = (ms: number) =>
      new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const start = lastRealDataAt - bufferedSeconds * 1000;
    return `${fmt(start)} – ${fmt(lastRealDataAt)} · ${formatBufferedDuration(bufferedSeconds)} buffered`;
  }, [bufferedSeconds, lastRealDataAt]);

  const handleSeek = (direction: 'back' | 'forward', amount: number) => {
    const next = direction === 'back'
      ? Math.min(historyOffset + amount, MAX_HISTORY_SECONDS)
      : Math.max(0, historyOffset - amount);
    setHistoryOffset(next);
  };

  const tempDisplay = typeof vitals.temperature.value === 'number'
    ? `${vitals.temperature.value}\u00B0C`
    : '--';

  const traces = showSweep ? (
    <MultiChannelSweepCanvas
      channels={channels}
      fill
      minHeight={single ? 0 : 320}
      frozen={!isLiveData}
    />
  ) : (
    <MultiChannelWaveformCanvas
      waveforms={waveforms}
      channels={channels}
      fill
      minHeight={single ? 0 : 320}
      fitParent={single}
      paperGrid={paperGrid}
      paperSpeed={ecgPaperSpeed}
      gain={ecgGain}
      frozen={!isLiveData}
    />
  );

  const toolbar = (
    <div className="flex items-center justify-between gap-3 flex-wrap">
      <div className="flex items-center gap-3">
        <DesktopLeadModeControl />
      </div>
      {SHOW_ECG_CONTROLS && <EcgPaperControls />}
    </div>
  );

  const sensorReadouts = (SHOW_TEMPERATURE || SHOW_ACTIVITY_SELECTOR || SHOW_STEPS) ? (
    <div className={cn(
      'mt-2 flex-shrink-0 grid gap-2 text-[10px]',
      [SHOW_TEMPERATURE, SHOW_ACTIVITY_SELECTOR || SHOW_STEPS]
        .filter(Boolean).length === 2
        ? 'grid-cols-2'
        : 'grid-cols-1'
    )}>
      {SHOW_TEMPERATURE && (
        <div className="px-2 py-1.5 rounded-lg border border-slate-800/80 bg-slate-950/40 text-slate-500">
          Temp <span className="text-slate-300 tabular-nums">{tempDisplay}</span>
        </div>
      )}
      {(SHOW_ACTIVITY_SELECTOR || SHOW_STEPS) && (
        <div className="px-2 py-1.5 rounded-lg border border-slate-800/80 bg-slate-950/40 text-slate-500">
          {SHOW_ACTIVITY_SELECTOR && (
            <>Activity <span className="text-slate-300">{activity.activityType}</span></>
          )}
          {SHOW_ACTIVITY_SELECTOR && SHOW_STEPS && ' · '}
          {SHOW_STEPS && (
            <span className="text-slate-300">{activity.steps.toLocaleString()} steps</span>
          )}
        </div>
      )}
    </div>
  ) : null;

  const timeline = (
    <div className="min-h-0 flex-shrink-0 border-t border-[#2a3140] bg-[#0a0a0f] px-4 py-3">
      <PatchNoDataHint />
      {single && sensorReadouts}
      <div className="flex items-center gap-3">
        <MockSignalButton className="h-8 xl:h-8" />
        <button
          onClick={() => handleSeek('back', 60)}
          className="p-1.5 rounded border border-[#2a3140] bg-[#0c0e14] hover:text-slate-200 transition-colors"
          title="1 min back"
        >
          <ChevronLeft size={16} className="text-slate-400" />
        </button>

        <div className="flex-1 flex flex-col gap-1">
          <input
            type="range"
            min={-MAX_HISTORY_SECONDS}
            max={0}
            step={10}
            value={-historyOffset}
            onChange={(e) => setHistoryOffset(-parseInt(e.target.value))}
            className="timeline-scrubber w-full"
          />
          <div className="flex items-center justify-between text-[10px] text-slate-500">
            <span>Timeline</span>
            <span className="tabular-nums">{timeRange}</span>
          </div>
        </div>

        <button
          onClick={() => handleSeek('forward', 60)}
          className="p-1.5 rounded border border-[#2a3140] bg-[#0c0e14] hover:text-slate-200 transition-colors"
          title="1 min forward"
        >
          <ChevronRight size={16} className="text-slate-400" />
        </button>

        <button
          onClick={() => setHistoryOffset(0)}
          title={isLive ? 'Showing now' : 'Back to live'}
          className={cn(
            'px-3 py-1.5 rounded-lg text-[11px] font-medium transition-all',
            isLive
              ? uiGreenOn
              : 'bg-[#0c0e14] text-slate-400 border border-[#2a3140] hover:text-slate-200'
          )}
        >
          {isLive ? 'Live' : 'Back'}
        </button>
      </div>
    </div>
  );

  if (single) {
    return (
      <main
        className="col-start-1 row-span-7 grid min-h-0 min-w-0 grid-rows-subgrid overflow-hidden bg-[#0a0a0f]"
        style={{ gridTemplateRows: 'subgrid' }}
      >
        <div className="min-h-0 pl-4 pr-0 pt-3 pb-2">
          {toolbar}
        </div>
        <div className="row-span-5 min-h-0 overflow-hidden bg-[#0a0a0f] pl-4 pr-0">
          <div className="relative h-full min-h-0 overflow-hidden">
            <MockDataBadge />
            {traces}
          </div>
        </div>
        {timeline}
      </main>
    );
  }

  return (
    <main className="flex-1 min-w-0 flex flex-col bg-[#0a0a0f] overflow-hidden">
      <div className={cn(
        'flex-1 min-h-0 pl-4 pr-0 py-3 flex flex-col gap-3',
        ecgGridEnabled ? 'overflow-y-auto scrollbar-hide' : 'overflow-hidden'
      )}>
        <section className="flex flex-col flex-1 min-h-0">
          <div className="mb-2 flex-shrink-0">
            {toolbar}
          </div>

          <div className={cn(
            'relative overflow-hidden bg-[#0a0a0f]',
            ecgGridEnabled ? 'flex-shrink-0' : 'flex-1 min-h-[320px]'
          )}>
            <MockDataBadge />
            {traces}
          </div>

          {sensorReadouts}
        </section>
      </div>

      {timeline}
    </main>
  );
};

export default DesktopCentralArea;
