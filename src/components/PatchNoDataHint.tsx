import useStore from '../store/useStore';

/** Quiet line. It does not cover the chart or start the demo. */
export default function PatchNoDataHint() {
  const show = useStore((s) => s.patchNoDataHint);
  if (!show) return null;
  return (
    <p className="pointer-events-none mb-2 text-[11px] leading-snug text-amber-200/90">
      No data from your Patch. You can try the demo device.
    </p>
  );
}
