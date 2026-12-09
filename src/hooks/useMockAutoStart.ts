import { useEffect } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { IS_LOCAL_MODE } from '../lib/appConfig';
import {
  isMockPatchMac,
  MOCK_PATCH_MAC,
  startMockPatchSignal,
} from '../lib/mockPatchSignal';
import {
  armPatchDataWait,
  clearPatchDataWait,
  hasDecidedAutoStart,
  markAutoStartDecided,
  noteRealPacketArrived,
  resetAutoStartForNextAccount,
  userStoppedMockSignal,
} from '../lib/patchDataWait';
import useStore from '../store/useStore';

const LOCAL_DEVICES_KEY = 'thepatch_local_devices';

interface ListedDevice {
  mac?: string;
}

/**
 * Once per account, after auth has resolved. Reads users/{uid}.devices
 * (the saved list — not the singular deviceMac field).
 * No saved devices → open The Patch Mock and start the demo.
 * Saved devices → open the first real one and wait. Silence does not
 * start the demo.
 */
export function useMockAutoStart(): void {
  const uid = useStore((s) => s.currentUser?.uid ?? null);
  const authLoading = useStore((s) => s.authLoading);

  useEffect(() => {
    if (authLoading) return;

    if (!uid) {
      clearPatchDataWait();
      useStore.getState().setPatchNoDataHint(false);
      return;
    }

    if (hasDecidedAutoStart(uid)) return;

    const isLivePoc =
      typeof window !== 'undefined' &&
      window.location.pathname.replace(/\/$/, '') === '/live-coach-poc';
    if (isLivePoc) return;

    let cancelled = false;
    resetAutoStartForNextAccount();

    const run = async () => {
      const real = await loadRealDevices(uid);
      // A failed read is not "no devices" — stay on the list and let them pick.
      if (real == null || cancelled || hasDecidedAutoStart(uid)) return;
      markAutoStartDecided(uid);

      if (useStore.getState().isDeviceSelected) {
        const chosen = useStore.getState().deviceMac;
        if (chosen && !isMockPatchMac(chosen) && real.length > 0) {
          armPatchDataWait(() => {
            if (cancelled) return;
            if (useStore.getState().deviceMac !== chosen) return;
            useStore.getState().setPatchNoDataHint(true);
          });
        }
        return;
      }

      const { setDeviceMac, setIsDeviceSelected, setPatchNoDataHint } = useStore.getState();

      if (real.length === 0) {
        setPatchNoDataHint(false);
        setDeviceMac(MOCK_PATCH_MAC);
        setIsDeviceSelected(true);
        // After the monitor mounts and registers the packet sink.
        window.setTimeout(() => {
          if (cancelled || userStoppedMockSignal()) return;
          if (!isMockPatchMac(useStore.getState().deviceMac)) return;
          startMockPatchSignal();
        }, 0);
        return;
      }

      setPatchNoDataHint(false);
      setDeviceMac(real[0]);
      setIsDeviceSelected(true);
      armPatchDataWait(() => {
        if (cancelled) return;
        if (useStore.getState().deviceMac !== real[0]) return;
        useStore.getState().setPatchNoDataHint(true);
      });
    };

    void run();

    return () => {
      cancelled = true;
      clearPatchDataWait();
    };
  }, [authLoading, uid]);

  useEffect(() => {
    let mac = useStore.getState().deviceMac;
    return useStore.subscribe((state) => {
      if (state.deviceMac === mac) return;
      mac = state.deviceMac;
      clearPatchDataWait();
      state.setPatchNoDataHint(false);
    });
  }, []);
}

async function loadRealDevices(uid: string): Promise<string[] | null> {
  const list = IS_LOCAL_MODE ? loadLocalDeviceList() : await loadCloudDeviceList(uid);
  if (list == null) return null;
  const macs: string[] = [];
  for (const entry of list) {
    if (!entry || typeof entry.mac !== 'string') continue;
    if (isMockPatchMac(entry.mac)) continue;
    macs.push(entry.mac);
  }
  return macs;
}

function loadLocalDeviceList(): ListedDevice[] | null {
  try {
    const raw = localStorage.getItem(LOCAL_DEVICES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function loadCloudDeviceList(uid: string): Promise<ListedDevice[] | null> {
  if (!db) return null;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return [];
    const devices = snap.data().devices;
    return Array.isArray(devices) ? devices : [];
  } catch (err) {
    console.error('[mock-auto-start] Could not read users/{uid}.devices', err);
    return null;
  }
}

/** Used by the socket path. Re-exported so the wait and the hint stay in step. */
export function realPacketArrived(): void {
  noteRealPacketArrived();
  useStore.getState().setPatchNoDataHint(false);
}
