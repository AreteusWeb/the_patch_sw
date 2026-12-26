import { isMockPatchMac, MOCK_PATCH_MAC, startMockPatchSignal } from '../lib/mockPatchSignal';
import useStore from '../store/useStore';
import { isDeviceAccount } from '../lib/isDeviceAccount';

/** Shown after 30 s without samples. The button opens the demo and starts it. */
export default function PatchNoDataHint() {
  const currentUser = useStore((s) => s.currentUser);
  const notOwned = useStore((s) => s.deviceNotOwnedHint);
  const show = useStore((s) => s.patchNoDataHint);
  if (!isDeviceAccount(currentUser)) return null;
  if (notOwned) {
    return (
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="text-[11px] leading-snug text-amber-200/90">
          This Patch isn't on your account. Add it from the device list.
        </p>
      </div>
    );
  }
  if (!show) return null;

  const openDemo = () => {
    const { setDeviceMac, setIsDeviceSelected, setPatchNoDataHint } = useStore.getState();
    setPatchNoDataHint(false);
    setDeviceMac(MOCK_PATCH_MAC);
    setIsDeviceSelected(true);
    // The monitor is already open. Wait one turn so the socket effect
    // re-registers the packet sink for the demo MAC.
    window.setTimeout(() => {
      if (!isMockPatchMac(useStore.getState().deviceMac)) return;
      startMockPatchSignal();
    }, 0);
  };

  return (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <p className="text-[11px] leading-snug text-amber-200/90">
        No data from your Patch. You can try the demo device.
      </p>
      <button
        type="button"
        onClick={openDemo}
        className="h-7 px-2.5 rounded-lg border border-teal-500/40 bg-teal-500/15 text-[10px] font-bold uppercase tracking-wider text-teal-300 hover:text-teal-200"
      >
        Try mock
      </button>
    </div>
  );
}
