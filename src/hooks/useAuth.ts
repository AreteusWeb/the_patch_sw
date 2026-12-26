import { useEffect, useRef } from 'react';
import {
  EmailAuthProvider,
  linkWithCredential,
  onAuthStateChanged,
  onIdTokenChanged,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDoc, setDoc, serverTimestamp, type Timestamp } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import {
  AUTO_LOGIN_EMAIL,
  AUTO_LOGIN_ENABLED,
  AUTO_LOGIN_PASSWORD,
  IS_LOCAL_MODE,
} from '../lib/appConfig';
import { loadLocalBodyWeightKg, parseBodyWeightKg } from '../lib/userWeight';
import useStore from '../store/useStore';
import { MOCK_PATCH_MAC, stopMockPatchSignal } from '../lib/mockPatchSignal';
import {
  clearAutoStartDecision,
  resetAutoStartForNextAccount,
} from '../lib/patchDataWait';
import { isDeviceAccount } from '../lib/isDeviceAccount';

const GUEST_CHAT_NOT_MERGED =
  'The guest chat from this browser was not merged into this account.';

/** One in-flight anonymous sign-in. Shared so two Coach mounts cannot double-call. */
let anonymousSignIn: Promise<void> | null = null;

/**
 * linkWithCredential keeps the same uid, so onAuthStateChanged does not fire.
 * useAuth registers this so login/register can publish the upgraded user.
 */
let applyAuthUser: ((firebaseUser: User | null) => Promise<void>) | null = null;

function authErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    return String((err as { code?: string }).code);
  }
  return '';
}

/** Firestore Timestamp | Date | epoch ms → epoch ms. */
function createdAtToMs(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'object' && value !== null && 'toDate' in value) {
    const date = (value as Timestamp).toDate();
    return Number.isNaN(date.getTime()) ? null : date.getTime();
  }
  return null;
}

/** Fixed user used in local mode — no login (see meeting priority #4). */
const LOCAL_DEV_USER = {
  uid: 'local-dev-user',
  email: 'local@thepatch.dev',
  displayName: 'Local Dev',
} as User;

/**
 * Hook to manage Firebase authentication state.
 * This hook is mounted once in App.tsx.
 *
 * Responsibilities:
 * 1. Listen to `onAuthStateChanged` and synchronize with the global store.
 * 2. Create the `users/{uid}` document in Firestore if the user is logging in for the first time.
 * 3. Load the user's linked device MAC address, if any.
 * 4. Expose login and logout helpers.
 * 5. Optional staging auto-login via VITE_AUTO_LOGIN_EMAIL / VITE_AUTO_LOGIN_PASSWORD
 *    (real Firebase credentials — backend still verifies the idToken).
 *
 * In local mode (VITE_APP_MODE=local) none of this runs: a fixed user is
 * assigned immediately and the login screen is skipped entirely, since
 * Firebase is not available to validate credentials.
 */
export function useAuth() {
  const setCurrentUser = useStore(s => s.setCurrentUser);
  const setDeviceMac = useStore(s => s.setDeviceMac);
  const setAuthLoading = useStore(s => s.setAuthLoading);
  const setAccountCreatedAt = useStore(s => s.setAccountCreatedAt);
  const setBodyWeightKg = useStore(s => s.setBodyWeightKg);
  const setIsDeviceSelected = useStore(s => s.setIsDeviceSelected);
  /** One attempt per page load — logout stays logged out until refresh. */
  const autoLoginAttemptedRef = useRef(false);

  useEffect(() => {
    if (IS_LOCAL_MODE) {
      setCurrentUser(LOCAL_DEV_USER);
      setDeviceMac(null);
      setBodyWeightKg(loadLocalBodyWeightKg(LOCAL_DEV_USER.uid));
      setAuthLoading(false);
      return;
    }

    let authGen = 0;
    const handleAuthUser = async (firebaseUser: User | null) => {
      const gen = ++authGen;
      if (firebaseUser) {
        // Anonymous Coach session. Stay a guest: no users/{uid} read or write,
        // and do not raise the loading gate (that would unmount the monitor).
        if (firebaseUser.isAnonymous) {
          setCurrentUser(firebaseUser);
          const { deviceMac, isDeviceSelected } = useStore.getState();
          if (!deviceMac) setDeviceMac(MOCK_PATCH_MAC);
          if (!isDeviceSelected) setIsDeviceSelected(true);
          setAuthLoading(false);
          return;
        }

        const upgradingFromGuest = !isDeviceAccount(useStore.getState().currentUser);

        // Hold the loading gate. The logged-out screen already has
        // authLoading false, and setCurrentUser would otherwise let
        // auto-start read the profile before RegisterScreen finishes it.
        setAuthLoading(true);
        setCurrentUser(firebaseUser);

        const userRef = doc(db!, 'users', firebaseUser.uid);
        let snap = await getDoc(userRef);
        // Registration writes the doc just after createUser. Give that
        // write time to land before creating an empty profile.
        for (let attempt = 0; attempt < 8 && !snap.exists(); attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          if (gen !== authGen) return;
          snap = await getDoc(userRef);
        }
        if (gen !== authGen) return;

        if (!snap.exists()) {
          // Profile fields only. merge so a deviceMac / devices[] written
          // a moment later is not replaced by an empty document.
          await setDoc(userRef, {
            email: firebaseUser.email,
            displayName: firebaseUser.displayName ?? firebaseUser.email,
            createdAt: serverTimestamp(),
          }, { merge: true });
          if (gen !== authGen) return;
          snap = await getDoc(userRef);
        }

        const data = snap.data() ?? {};
        setDeviceMac(typeof data.deviceMac === 'string' ? data.deviceMac : null);
        setAccountCreatedAt(createdAtToMs(data.createdAt));
        setBodyWeightKg(
          parseBodyWeightKg(data.weightKg) ?? loadLocalBodyWeightKg(firebaseUser.uid)
        );
        if (upgradingFromGuest) {
          // Leave the guest mock and open My Devices so they can pick a Patch.
          stopMockPatchSignal();
          setIsDeviceSelected(false);
        }
        if (gen !== authGen) return;
        setAuthLoading(false);
        return;
      }

      // ── No Session ───────────────────────────────────────────────────────
      // Guest. Do not read or write users/{uid}, and write nothing to localStorage.
      // Staging: try real email/password once before opening as a guest.
      if (AUTO_LOGIN_ENABLED && !autoLoginAttemptedRef.current) {
        autoLoginAttemptedRef.current = true;
        // Keep the Loading screen up while we sign in.
        setAuthLoading(true);
        try {
          await signInWithEmailAndPassword(
            auth!,
            AUTO_LOGIN_EMAIL,
            AUTO_LOGIN_PASSWORD
          );
          // Success → onAuthStateChanged fires again with the user.
          return;
        } catch (err: unknown) {
          const code =
            err && typeof err === 'object' && 'code' in err
              ? String((err as { code?: string }).code)
              : 'unknown';
          console.warn(
            `[useAuth] auto-login failed for ${AUTO_LOGIN_EMAIL}: ${code}`
          );
          setCurrentUser(null);
          setDeviceMac(MOCK_PATCH_MAC);
          setIsDeviceSelected(true);
          setAuthLoading(false);
          return;
        }
      }

      setCurrentUser(null);
      setDeviceMac(MOCK_PATCH_MAC);
      setIsDeviceSelected(true);
      setAuthLoading(false);
    };

    applyAuthUser = handleAuthUser;
    const unsubAuth = onAuthStateChanged(auth!, (firebaseUser) => {
      void handleAuthUser(firebaseUser);
    });
    // Linking an anonymous Coach session keeps the same uid, so only the ID
    // token listener sees the upgrade to a real account.
    const unsubToken = onIdTokenChanged(auth!, (firebaseUser) => {
      const storeUser = useStore.getState().currentUser;
      if (
        firebaseUser &&
        !firebaseUser.isAnonymous &&
        storeUser?.isAnonymous &&
        storeUser.uid === firebaseUser.uid
      ) {
        void handleAuthUser(firebaseUser);
      }
    });

    return () => {
      if (applyAuthUser === handleAuthUser) applyAuthUser = null;
      unsubAuth();
      unsubToken();
    };
  }, [setCurrentUser, setDeviceMac, setAuthLoading, setIsDeviceSelected]);
}

/**
 * Publish the current Firebase user into the store.
 * Needed after linkWithCredential, which does not fire onAuthStateChanged.
 */
export async function syncAuthUserFromFirebase(): Promise<void> {
  if (IS_LOCAL_MODE || !auth) return;
  const user = auth.currentUser;
  if (user) {
    try {
      await user.reload();
    } catch (err) {
      console.warn('[useAuth] reload after account change failed:', err);
    }
  }
  if (applyAuthUser) await applyAuthUser(auth.currentUser);
}

// ─── Auth Helpers ─────────────────────────────────────────────────────────────

/**
 * Logs in a user using email and password.
 * The `onAuthStateChanged` listener will automatically handle updating the application state.
 */
export async function login(email: string, password: string): Promise<void> {
  if (IS_LOCAL_MODE) {
    console.warn('[useAuth] login() is a no-op in local mode (no Firebase).');
    return;
  }

  const current = auth!.currentUser;
  if (current?.isAnonymous) {
    try {
      await linkWithCredential(
        current,
        EmailAuthProvider.credential(email, password)
      );
      await syncAuthUserFromFirebase();
      return;
    } catch (err: unknown) {
      const code = authErrorCode(err);
      if (
        code === 'auth/credential-already-in-use' ||
        code === 'auth/email-already-in-use'
      ) {
        await signInWithEmailAndPassword(auth!, email, password);
        useStore.getState().setAuthNotice(GUEST_CHAT_NOT_MERGED);
        await syncAuthUserFromFirebase();
        return;
      }
      throw err;
    }
  }

  await signInWithEmailAndPassword(auth!, email, password);
  // A previous anonymous register may already have linked this email.
  // onAuthStateChanged does not fire again for the same signed-in user.
  if (!isDeviceAccount(useStore.getState().currentUser)) {
    await syncAuthUserFromFirebase();
  }
}

/**
 * Sign in anonymously for AI Coach. Call only when the Coach panel opens
 * and there is no Firebase user. Never call this on app load.
 */
export async function ensureAnonymousCoachAuth(): Promise<void> {
  if (IS_LOCAL_MODE || !auth) {
    throw new Error('anonymous_unavailable');
  }
  if (auth.currentUser) return;
  if (!anonymousSignIn) {
    anonymousSignIn = signInAnonymously(auth)
      .then(() => undefined)
      .finally(() => {
        anonymousSignIn = null;
      });
  }
  await anonymousSignIn;
}

/**
 * Logs out the current user.
 * With auto-login env vars set, logout sticks until the next full page reload
 * (auto-login runs only once per load).
 */
export async function logout(): Promise<void> {
  const previousUser = useStore.getState().currentUser;
  // An anonymous Coach session may stay signed in. Sign out is for real accounts.
  if (previousUser?.isAnonymous) return;

  const previousUid = previousUser?.uid;
  stopMockPatchSignal();
  // Guest mock may start again after sign-out, including if Stop was pressed.
  resetAutoStartForNextAccount();
  clearAutoStartDecision('guest');
  if (previousUid) clearAutoStartDecision(previousUid);
  if (IS_LOCAL_MODE) {
    console.warn('[useAuth] logout() is a no-op in local mode (no Firebase).');
    return;
  }
  await signOut(auth!);
}

export { isDeviceAccount };
