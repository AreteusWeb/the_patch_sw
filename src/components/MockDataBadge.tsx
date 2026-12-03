import useStore from '../store/useStore';

/** Sits on the waveform area. Does not take taps. One blink cycle per second. */
export default function MockDataBadge() {
  const simulated = useStore((s) => s.isSimulatedStream);
  if (!simulated) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-start justify-center pt-2">
      <span className="mock-data-badge pointer-events-none rounded-full border border-amber-400/50 bg-black/70 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-amber-300">
        Mock Data
      </span>
    </div>
  );
}
