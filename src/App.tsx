/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useLayoutEffect, useRef } from 'react';
import useStore from './store/useStore';
import { useFirestore } from './hooks/useFirestore';
import { useAuth } from './hooks/useAuth';
import { useMockAutoStart } from './hooks/useMockAutoStart';
import { useIsDesktop } from './hooks/useIsDesktop';
import LoginScreen from './components/LoginScreen';
import MobileApp from './components/mobile/MobileApp';
import DesktopApp from './components/desktop/DesktopApp';
import DeviceSelectionScreen from './components/DeviceSelectionScreen';
import LiveCoachPOC from './pages/LiveCoachPOC';
import { DEV_SHOW_ANY_DEVICE } from './lib/appConfig';
import { installMockLeaveGuard } from './lib/discardMockSession';
import { MOCK_PATCH_MAC } from './lib/mockPatchSignal';
import PwaUpdateBanner from './components/PwaUpdateBanner';

installMockLeaveGuard();

/**
 * App Component.
 * UI entry point. Handles shared auth/loading and chooses which presentation
 * tree to render — MobileApp or DesktopApp — based on viewport width. Both
 * consume the same data hooks (useWebSocket, useStore, useFirestore), so
 * business logic lives in one place and is never duplicated across the two
 * visual layers.
 *
 * Special URL: /live-coach-poc → isolated Gemini Live POC (no dashboard).
 */
export default function App() {
  useAuth();   // mounts the Firebase Auth listener (once)
  useMockAutoStart();
  const currentUser = useStore(s => s.currentUser);
  const authLoading = useStore(s => s.authLoading);
  const isDeviceSelected = useStore(s => s.isDeviceSelected);
  const authScreenOpen = useStore(s => s.authScreenOpen);
  const setAuthScreenOpen = useStore(s => s.setAuthScreenOpen);
  const setDeviceMac = useStore(s => s.setDeviceMac);
  const setIsDeviceSelected = useStore(s => s.setIsDeviceSelected);
  useFirestore();
  const guestBootedRef = useRef(false);

  // After Firebase restores the session, a null user is a guest on the mock.
  // Layout effect so the device picker does not flash before the monitor.
  useLayoutEffect(() => {
    if (authLoading) return;
    if (currentUser) {
      guestBootedRef.current = false;
      setAuthScreenOpen(false);
      return;
    }
    if (guestBootedRef.current) return;
    guestBootedRef.current = true;
    setDeviceMac(MOCK_PATCH_MAC);
    setIsDeviceSelected(true);
  }, [authLoading, currentUser, setAuthScreenOpen, setDeviceMac, setIsDeviceSelected]);

  const isDesktop = useIsDesktop();
  const isLivePoc =
    typeof window !== 'undefined' &&
    window.location.pathname.replace(/\/$/, '') === '/live-coach-poc';

  let body: React.ReactNode;

  // ── While Firebase verifies the session (same on mobile and desktop) ───────
  if (authLoading) {
    body = (
      <div className="min-h-screen bg-black flex flex-col items-center justify-center gap-6">
        <div className="flex flex-col items-center gap-2">
          <h1 className="text-3xl font-black text-white tracking-[0.2em] uppercase">Areteus</h1>
          <div className="flex items-center gap-3">
            <div className="h-[1px] w-8 bg-teal-500/40" />
            <span className="text-sm font-bold text-teal-400 tracking-[0.4em] uppercase">The Patch</span>
            <div className="h-[1px] w-8 bg-teal-500/40" />
          </div>
        </div>
        <div className="w-7 h-7 border-2 border-teal-500/20 border-t-teal-400 rounded-full animate-spin" />
        <p className="text-[9px] text-slate-600 font-bold uppercase tracking-[0.3em]">Loading…</p>
      </div>
    );
  } else if (isLivePoc && currentUser) {
    // Isolated Live POC — skip device selection / dashboard entirely.
    body = <LiveCoachPOC />;
  } else if (!isDeviceSelected && !DEV_SHOW_ANY_DEVICE) {
    body = <DeviceSelectionScreen />;
  } else {
    // ── From here, the visual layer branches ────────────────────────────────────
    body = isDesktop ? <DesktopApp /> : <MobileApp />;
  }

  return (
    <>
      {body}
      {!authLoading && !currentUser && authScreenOpen && (
        <div className="fixed inset-0 z-[80] overflow-y-auto bg-black">
          <LoginScreen onClose={() => setAuthScreenOpen(false)} />
        </div>
      )}
      <PwaUpdateBanner />
    </>
  );
}
