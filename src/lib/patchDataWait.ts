/**
 * One 30 s wait for a real Patch packet after a registered device is selected.
 * The timer never starts the demo. Callers cancel it on logout, device
 * change, unmount, or the moment a real packet arrives — before that packet
 * is drawn.
 */

const WAIT_MS = 30_000;

let timer: ReturnType<typeof setTimeout> | null = null;
let userStoppedMock = false;
const decidedUids = new Set<string>();

export function patchDataWaitMs(): number {
  return WAIT_MS;
}

export function hasDecidedAutoStart(uid: string): boolean {
  return decidedUids.has(uid);
}

export function markAutoStartDecided(uid: string): void {
  decidedUids.add(uid);
}

/** Manual Stop. Blocks the one deferred auto-start for this page load. */
export function noteUserStoppedMock(): void {
  userStoppedMock = true;
}

export function userStoppedMockSignal(): boolean {
  return userStoppedMock;
}

/** A different account on this page gets its own decision. */
export function resetAutoStartForNextAccount(): void {
  userStoppedMock = false;
}

/** Logout returns to guest mode, so the mock may auto-start again. */
export function clearAutoStartDecision(uid: string): void {
  decidedUids.delete(uid);
}

export function armPatchDataWait(onTimeout: () => void): void {
  clearPatchDataWait();
  timer = setTimeout(() => {
    timer = null;
    onTimeout();
  }, WAIT_MS);
}

export function clearPatchDataWait(): void {
  if (timer != null) {
    clearTimeout(timer);
    timer = null;
  }
}

/** Real samples showed up. Drop the wait before those samples are handled. */
export function noteRealPacketArrived(): void {
  clearPatchDataWait();
}
