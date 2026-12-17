import useStore from '../store/useStore';
import { clearBpReading } from './bpReading';
import { clearMockTemperature } from './mockVitals';
import { clearMotion } from './motionReading';
import { isMockPatchMac, stopMockPatchSignal } from './mockPatchSignal';
import { sweepFeed } from './sweepFeed';

/**
 * Drop numbers the mock wrote into the store. Device selection unmounts the
 * dashboard, so the socket hook never sees the mock → real switch and the
 * last SpO2 / BP / heart rate would otherwise stay on screen.
 * Stopping the mock while still on the mock device does not come through here.
 */
export function discardMockStoreReadings(): void {
  stopMockPatchSignal();
  clearBpReading();
  clearMockTemperature();
  clearMotion();
  const store = useStore.getState();
  store.setHasRealData(false);
  store.setLastRealDataAt(null);
  store.setIsSimulatedStream(false);
  store.setHistoryOffset(0);
  store.updateVitals({
    heartRate: { value: '--', trend: 'stable', severity: 'normal' },
    spo2: { value: '--', trend: 'stable', severity: 'normal' },
    respirationRate: { value: '--', trend: 'stable', severity: 'normal' },
  });
  sweepFeed.reset();
}

let installed = false;

/** Lives for the whole app, including the device picker. */
export function installMockLeaveGuard(): void {
  if (installed) return;
  installed = true;
  let lastMac = useStore.getState().deviceMac;
  useStore.subscribe((state) => {
    const next = state.deviceMac;
    const prev = lastMac;
    lastMac = next;
    if (prev !== next && isMockPatchMac(prev) && !isMockPatchMac(next)) {
      discardMockStoreReadings();
    }
  });
}
