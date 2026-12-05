import useStore from '../store/useStore';

/** Sits on the waveform area. Does not take taps. One blink cycle per second. */
export default function MockDataBadge() {
  const simulated = useStore((s) => s.isSimulatedStream);
  if (!simulated) return null;
  return (
    <div className="mock-data-layer pointer-events-none absolute inset-0 z-20 flex items-center justify-center overflow-hidden px-2">
      <span className="mock-data-badge pointer-events-none max-w-full text-center font-bold uppercase leading-none tracking-[0.12em] text-amber-300">
        Mock Data
      </span>
    </div>
  );
}
