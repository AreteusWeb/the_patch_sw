import { ChevronDown } from 'lucide-react';
import useStore from '../../store/useStore';
import { cn } from '../../utils/cn';
import { desktopEcgChannels } from './desktopWaveformChannels';

const segmentClass =
  'h-full px-2.5 xl:px-3.5 rounded-md text-[10px] xl:text-[11px] font-bold uppercase tracking-wider transition-colors';

/** View switch for the waveform strip. All on the left, Single beside the lead picker. */
export default function DesktopLeadModeControl() {
  const mode = useStore((s) => s.advancedEcgMode);
  const setMode = useStore((s) => s.setAdvancedEcgMode);
  const selectedLeadIndex = useStore((s) => s.selectedLeadIndex);
  const setSelectedLeadIndex = useStore((s) => s.setSelectedLeadIndex);
  const leads = desktopEcgChannels();
  const leadIndex = leads[selectedLeadIndex] ? selectedLeadIndex : 0;
  const single = mode === 'Single';

  return (
    <div
      className="flex-shrink-0 flex items-center h-9 xl:h-10 p-0.5 rounded-lg border border-slate-800 bg-slate-900/60"
      role="group"
      aria-label="Lead view"
    >
      <button
        type="button"
        onClick={() => setMode('All')}
        aria-pressed={!single}
        className={cn(
          segmentClass,
          !single
            ? 'bg-slate-700 text-white'
            : 'text-slate-500 hover:text-slate-200'
        )}
      >
        All
      </button>
      <button
        type="button"
        onClick={() => setMode('Single')}
        aria-pressed={single}
        className={cn(
          segmentClass,
          single
            ? 'bg-slate-700 text-white'
            : 'text-slate-500 hover:text-slate-200'
        )}
      >
        Single
      </button>
      {single && (
        <div className="relative h-full flex items-center pl-1.5 pr-2 ml-0.5 border-l border-slate-700/80">
          <select
            value={leadIndex}
            onChange={(e) => setSelectedLeadIndex(Number(e.target.value))}
            aria-label="ECG lead"
            className="absolute inset-0 opacity-0 cursor-pointer"
          >
            {leads.map((ch, i) => (
              <option key={`${ch.label}-${ch.index}`} value={i} className="bg-slate-900 text-white">
                {ch.label}
              </option>
            ))}
          </select>
          <span className="text-[10px] xl:text-[11px] font-bold text-slate-200 flex items-center gap-1 uppercase tracking-wider pointer-events-none">
            {leads[leadIndex]?.label ?? 'Lead I'}
            <ChevronDown size={12} className="opacity-50" />
          </span>
        </div>
      )}
    </div>
  );
}
