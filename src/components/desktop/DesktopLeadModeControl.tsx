import useStore from '../../store/useStore';
import { cn } from '../../utils/cn';
import { uiGreenOn } from './uiGreen';

const segmentClass =
  'h-full px-2.5 xl:px-3.5 rounded-md text-[11px] xl:text-xs font-medium transition-colors';

/** Lead II, or every lead. Single does not pick another lead. */
export default function DesktopLeadModeControl() {
  const mode = useStore((s) => s.advancedEcgMode);
  const setMode = useStore((s) => s.setAdvancedEcgMode);
  const single = mode === 'Single';

  return (
    <div
      className="flex-shrink-0 flex items-center h-9 xl:h-10 p-0.5 rounded-lg border border-[#2a3140] bg-[#0c0e14]"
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
            ? uiGreenOn
            : 'text-slate-500 hover:text-slate-300'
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
            ? uiGreenOn
            : 'text-slate-500 hover:text-slate-300'
        )}
      >
        Single
      </button>
    </div>
  );
}
