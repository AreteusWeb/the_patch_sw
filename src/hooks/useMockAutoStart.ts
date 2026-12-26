import { useEffect, useRef } from 'react';
import { arrayUnion, doc, getDoc, updateDoc } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { IS_LOCAL_MODE } from '../lib/appConfig';
import {
  isMockPatchMac,
  MOCK_PATCH_MAC,
  isMockSignalRunning,
  startMockPatchSignal,
  stopMockPatchSignal,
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
import { isDeviceAccount } from '../lib/isDeviceAccount';

const LOCAL_DEVICES_KEY = 'thepatch_local_devices';
const GUEST_AUTO_START_KEY = 'guest';

interface ListedDevice {
  name?: string;
  mac?: string;
}

/** Same XX:XX:XX:XX:XX:XX form the device-list + button stores. */
function normalizeMac(raw: string): string | null {
  const clean = raw.replace(/[^A-Fa-f0-9]/g, '');
  if (clean.length !== 12) return null;
  return clean.match(/.{2}/g)!.join(':').toUpperCase();
}

function realMacs(list: ListedDevice[]): string[] {
  const macs: string[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (!entry || typeof entry.mac !== 'string') continue;
    if (isMockPatchMac(entry.mac)) continue;
    const normalized = normalizeMac(entry.mac);
    const key = normalized ?? entry.mac;
    if (seen.has(key)) continue;
    seen.add(key);
    macs.push(key);
  }
  return macs;
}

/**
 * Once per account, after auth has resolved.
 * Registered devices are users/{uid}.devices[] plus a valid users/{uid}.deviceMac
 * that is not already in that list. Local mode reads thepatch_local_devices only.
 * Always open The Patch Mock and start the demo. Saved devices stay on
 * the list for Switch Device. Silence on a real device does not start
 * the demo.
 */
function startGuestMock(): void {
  const { setDeviceMac, setIsDeviceSelected, setPatchNoDataHint } = useStore.getState();
  setPatchNoDataHint(false);
  setDeviceMac(MOCK_PATCH_MAC);
  setIsDeviceSelected(true);
  window.setTimeout(() => {
    if (userStoppedMockSignal()) return;
    if (isDeviceAccount(useStore.getState().currentUser)) return;
    if (!isMockPatchMac(useStore.getState().deviceMac)) return;
    startMockPatchSignal();
  }, 0);
}

export function useMockAutoStart(): void {
  const currentUser = useStore((s) => s.currentUser);
  const uid = isDeviceAccount(currentUser) ? currentUser.uid : null;
  const authLoading = useStore((s) => s.authLoading);
  const prevUidRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (authLoading) return;

    const isLivePoc =
      typeof window !== 'undefined' &&
      window.location.pathname.replace(/\/$/, '') === '/live-coach-poc';
    if (isLivePoc) return;

    // Guest: no Firestore. Same mock path as an account with no devices.
    if (!uid) {
      prevUidRef.current = null;
      clearPatchDataWait();
      useStore.getState().setPatchNoDataHint(false);
      if (hasDecidedAutoStart(GUEST_AUTO_START_KEY)) return;
      markAutoStartDecided(GUEST_AUTO_START_KEY);
      startGuestMock();
      return;
    }

    const loggedInFromGuest = prevUidRef.current === null;
    prevUidRef.current = uid;

    if (hasDecidedAutoStart(uid)) return;

    let cancelled = false;
    resetAutoStartForNextAccount();

    const run = async () => {
      const real = await loadRealDevices(uid);
      // A failed read is not "no devices" — stay on the list and let them pick.
      if (real == null || cancelled || hasDecidedAutoStart(uid)) return;

      // Guest signed in mid-session. A real Patch must not mix with the mock.
      if (loggedInFromGuest && real.length > 0) {
        stopMockPatchSignal();
        markAutoStartDecided(uid);
        const stored = useStore.getState().deviceMac;
        const preferred =
          stored && !isMockPatchMac(stored) && real.some((mac) => mac === stored)
            ? stored
            : real[0];
        const { setDeviceMac, setIsDeviceSelected, setPatchNoDataHint } = useStore.getState();
        setPatchNoDataHint(false);
        setDeviceMac(preferred);
        setIsDeviceSelected(true);
        armPatchDataWait(() => {
          if (cancelled) return;
          if (useStore.getState().deviceMac !== preferred) return;
          useStore.getState().setPatchNoDataHint(true);
        });
        return;
      }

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

      setPatchNoDataHint(false);
      setDeviceMac(MOCK_PATCH_MAC);
      setIsDeviceSelected(true);
      // After the monitor mounts and registers the packet sink.
      window.setTimeout(() => {
        if (cancelled || userStoppedMockSignal()) return;
        if (!isMockPatchMac(useStore.getState().deviceMac)) return;
        startMockPatchSignal();
      }, 0);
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
      state.setDeviceNotOwnedHint(false);
    });
  }, []);
}

async function loadRealDevices(uid: string): Promise<string[] | null> {
  if (IS_LOCAL_MODE) {
    const list = loadLocalDeviceList();
    if (list == null) return null;
    return realMacs(list);
  }

  const cloud = await loadCloudUser(uid);
  if (cloud == null) return null;
  const macs = realMacs(cloud.devices);

  const fromField = typeof cloud.deviceMac === 'string' ? normalizeMac(cloud.deviceMac) : null;
  const alreadyListed = fromField != null && macs.some((mac) => normalizeMac(mac) === fromField);
  if (fromField && !isMockPatchMac(fromField) && !alreadyListed) {
    if (db) {
      try {
        // Same { name, mac } entry the device-list + button writes.
        await updateDoc(doc(db, 'users', uid), {
          devices: arrayUnion({ name: 'The Patch 1', mac: fromField }),
        });
      } catch (err) {
        console.error('[mock-auto-start] Could not add deviceMac to devices', err);
      }
    }
    macs.push(fromField);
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

async function loadCloudUser(uid: string): Promise<{ devices: ListedDevice[]; deviceMac: unknown } | null> {
  if (!db) return null;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return { devices: [], deviceMac: null };
    const data = snap.data();
    return {
      devices: Array.isArray(data.devices) ? data.devices : [],
      deviceMac: data.deviceMac ?? null,
    };
  } catch (err) {
    console.error('[mock-auto-start] Could not read users/{uid}.devices', err);
    return null;
  }
}

/** Used by the socket path. Re-exported so the wait and the hint stay in step. */
export function realPacketArrived(): void {
  // Real samples win. Stop the demo before those samples are drawn.
  if (isMockSignalRunning()) stopMockPatchSignal();
  noteRealPacketArrived();
  useStore.getState().setPatchNoDataHint(false);
}
