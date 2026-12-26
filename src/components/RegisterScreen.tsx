import React, { useState } from 'react';
import { motion } from 'motion/react';
import { Mail, Lock, User, Cpu, ChevronRight } from 'lucide-react';
import {
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  linkWithCredential,
  signInWithEmailAndPassword,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { IS_LOCAL_MODE } from '../lib/appConfig';
import { isMockPatchMac } from '../lib/mockPatchSignal';
import { PRIVACY_POLICY_URL, TERMS_OF_SERVICE_URL } from '../lib/legalLinks';
import useStore from '../store/useStore';
import { syncAuthUserFromFirebase } from '../hooks/useAuth';

const GUEST_CHAT_NOT_MERGED =
  'The guest chat from this browser was not merged into this account.';

function authErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    return String((err as { code?: string }).code);
  }
  return '';
}

/**
 * Properties for the RegisterScreen component.
 */
interface RegisterScreenProps {
  /** Callback function to go back to the login screen. */
  onBackToLogin: () => void;
}

/**
 * Normalizes a raw MAC address string into the standard XX:XX:XX:XX:XX:XX format.
 * Returns null if the address is invalid.
 */
function normalizeMac(raw: string): string | null {
  const clean = raw.replace(/[^A-Fa-f0-9]/g, '');
  if (clean.length !== 12) return null;
  return clean.match(/.{2}/g)!.join(':').toUpperCase();
}

/**
 * RegisterScreen Component.
 * Renders the user sign-up form, validating inputs and creating account credentials
 * in Firebase Auth and profile records in Firestore.
 */
export default function RegisterScreen({ onBackToLogin }: RegisterScreenProps) {
  const [name,     setName]     = useState('');
  const [email,    setEmail]    = useState('');
  const [password, setPassword] = useState('');
  const [mac,      setMac]      = useState('');
  const [acceptedLegal, setAcceptedLegal] = useState(false);
  const [error,    setError]    = useState<string | null>(null);
  const [loading,  setLoading]  = useState(false);

  const handleSubmit = async (e: React.FormEvent | null, skipMac = false) => {
    e?.preventDefault();
    setError(null);

    if (!name.trim() || !email.trim() || !password) {
      setError('Name, email, and password are required.');
      return;
    }
    if (!acceptedLegal) {
      setError('Please agree to the Privacy Policy and Terms of Service.');
      return;
    }

    const rawMac = skipMac ? '' : mac.trim();
    let normalizedMac: string | null = null;
    if (rawMac) {
      normalizedMac = normalizeMac(rawMac);
      if (!normalizedMac) {
        setError('Invalid MAC address. Expected format: 58:8C:81:56:41:78');
        return;
      }
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    if (IS_LOCAL_MODE || !auth || !db) {
      setError('Account creation requires cloud mode (Firebase).');
      return;
    }

    setLoading(true);
    try {
      // 1. Create account in Firebase Auth. An anonymous Coach session is
      // linked so the same uid keeps the guest chat.
      let user: FirebaseUser;
      const current = auth.currentUser;
      if (current?.isAnonymous) {
        try {
          const linked = await linkWithCredential(
            current,
            EmailAuthProvider.credential(email.trim(), password)
          );
          user = linked.user;
        } catch (err: unknown) {
          const code = authErrorCode(err);
          if (
            code === 'auth/credential-already-in-use' ||
            code === 'auth/email-already-in-use'
          ) {
            await signInWithEmailAndPassword(auth, email.trim(), password);
            useStore.getState().setAuthNotice(GUEST_CHAT_NOT_MERGED);
            await syncAuthUserFromFirebase();
            return;
          }
          throw err;
        }
      } else {
        const created = await createUserWithEmailAndPassword(auth, email.trim(), password);
        user = created.user;
      }

      // 2. Save displayName in the Auth profile
      await updateProfile(user, { displayName: name.trim() });

      // 3. Create users/{uid} document in Firestore.
      // A skipped MAC stays null and devices[] is left unset.
      // A real MAC is also stored as { name, mac }, the same entry the
      // device-list + button writes. The demo MAC is never added to devices[].
      const registered =
        normalizedMac && !isMockPatchMac(normalizedMac)
          ? [{ name: 'The Patch 1', mac: normalizedMac }]
          : undefined;
      await setDoc(doc(db, 'users', user.uid), {
        email:       email.trim(),
        displayName: name.trim(),
        createdAt:   serverTimestamp(),
        deviceMac:   normalizedMac,
        ...(registered ? { devices: registered } : {}),
      });

      // Linking keeps the same uid, so onAuthStateChanged does not fire.
      // createUserWithEmailAndPassword does; syncing again is harmless.
      await syncAuthUserFromFirebase();
    } catch (err: unknown) {
      setAcceptedLegal(false);
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('email-already-in-use')) {
        setError('An account with this email already exists.');
      } else if (msg.includes('invalid-email')) {
        setError('Invalid email address.');
      } else if (msg.includes('weak-password')) {
        setError('Password must be at least 6 characters.');
      } else {
        setError('Could not create account. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const isReady = name && email && password && acceptedLegal && !loading;

  return (
    <div className="min-h-screen bg-black flex flex-col items-center justify-center px-6 relative overflow-hidden font-sans">
      {/* Ambient glows — same as LoginScreen */}
      <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-teal-500/5 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-emerald-500/5 rounded-full blur-[120px] pointer-events-none" />

      {/* Subtle grid */}
      <div
        className="absolute inset-0 opacity-[0.03]"
        style={{
          backgroundImage: 'radial-gradient(circle, white 1px, transparent 1px)',
          backgroundSize:  '28px 28px',
        }}
      />

      <motion.div
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35 }}
        className="w-full max-w-md z-10"
      >
        {/* Brand — identical to LoginScreen */}
        <div className="flex flex-col items-center mb-10 text-center">
          <div className="mb-4 flex flex-col items-center">
            <h1 className="text-4xl font-black text-white tracking-[0.2em] uppercase leading-none mr-[-0.2em]">
              Areteus
            </h1>
            <div className="flex items-center justify-center gap-3 mt-3 w-full">
              <div className="h-[1px] flex-1 bg-teal-500/30 max-w-[40px]" />
              <h2 className="text-lg font-bold text-teal-400 tracking-[0.4em] uppercase whitespace-nowrap mr-[-0.4em]">
                The Patch
              </h2>
              <div className="h-[1px] flex-1 bg-teal-500/30 max-w-[40px]" />
            </div>
          </div>

          <div className="mt-8">
            <p className="text-xl font-medium text-slate-200">Create account</p>
            <p className="text-[10px] text-slate-500 font-bold uppercase tracking-[0.3em] mt-1">
              Set up your monitoring profile
            </p>
          </div>
        </div>

        {/* Card */}
        <div className="bg-slate-900/40 backdrop-blur-xl border border-white/5 rounded-3xl p-8 shadow-2xl">
          <form onSubmit={handleSubmit} className="space-y-5">

            {/* Name */}
            <div className="space-y-2">
              <label className="text-[10px] font-bold text-slate-500 uppercase tracking-widest ml-1">
                Full name
              </label>
              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <User size={16} className="text-slate-600 group-focus-within:text-teal-400 transition-colors" />
                </div>
                <input
                  type="text"
                  autoComplete="name"
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder="Steve Rogers"
                  required
                  disabled={loading}
                  className="w-full bg-slate-950/50 border border-slate-800 text-slate-200 text-base rounded-2xl pl-11 pr-4 py-3 focus:outline-none focus:border-teal-500/50 focus:ring-1 focus:ring-teal-500/20 transition-all placeholder:text-slate-700 disabled:opacity-60"
                />
              </div>
            </div>

            {/* Email */}
            <div className="space-y-2">
              <label className="text-[10px] font-bold text-slate-500 uppercase tracking-widest ml-1">
                Email
              </label>
              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <Mail size={16} className="text-slate-600 group-focus-within:text-teal-400 transition-colors" />
                </div>
                <input
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  required
                  disabled={loading}
                  className="w-full bg-slate-950/50 border border-slate-800 text-slate-200 text-base rounded-2xl pl-11 pr-4 py-3 focus:outline-none focus:border-teal-500/50 focus:ring-1 focus:ring-teal-500/20 transition-all placeholder:text-slate-700 disabled:opacity-60"
                />
              </div>
            </div>

            {/* Password */}
            <div className="space-y-2">
              <label className="text-[10px] font-bold text-slate-500 uppercase tracking-widest ml-1">
                Password
              </label>
              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <Lock size={16} className="text-slate-600 group-focus-within:text-teal-400 transition-colors" />
                </div>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder="••••••••"
                  required
                  disabled={loading}
                  className="w-full bg-slate-950/50 border border-slate-800 text-slate-200 text-base rounded-2xl pl-11 pr-4 py-3 focus:outline-none focus:border-teal-500/50 focus:ring-1 focus:ring-teal-500/20 transition-all placeholder:text-slate-700 disabled:opacity-60"
                />
              </div>
            </div>

            {/* MAC Address */}
            <div className="space-y-2">
              <label className="text-[10px] font-bold text-slate-500 uppercase tracking-widest ml-1">
                Device MAC address
              </label>
              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <Cpu size={16} className="text-slate-600 group-focus-within:text-teal-400 transition-colors" />
                </div>
                <input
                  type="text"
                  value={mac}
                  onChange={e => setMac(e.target.value)}
                  placeholder="58:8C:81:56:41:78"
                  disabled={loading}
                  spellCheck={false}
                  autoCapitalize="characters"
                  className="w-full bg-slate-950/50 border border-slate-800 text-slate-200 text-base rounded-2xl pl-11 pr-4 py-3 focus:outline-none focus:border-teal-500/50 focus:ring-1 focus:ring-teal-500/20 transition-all placeholder:text-slate-700 disabled:opacity-60 font-mono tracking-wider"
                />
              </div>
              <p className="text-[9px] text-slate-600 ml-1 tracking-wide">
                Found on the label of your The Patch device
              </p>
              <button
                type="button"
                onClick={() => void handleSubmit(null, true)}
                disabled={loading}
                className="text-[10px] font-bold text-teal-400/90 hover:text-teal-300 uppercase tracking-widest ml-1 disabled:opacity-40"
              >
                No Patch yet? Continue with the demo device
              </button>
            </div>

            {/* Legal acceptance — required before account creation */}
            <label className="flex items-start gap-3 cursor-pointer select-none px-1">
              <input
                type="checkbox"
                checked={acceptedLegal}
                onChange={e => setAcceptedLegal(e.target.checked)}
                disabled={loading}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-950 text-teal-400 focus:ring-teal-500/40 focus:ring-offset-0 disabled:opacity-60"
              />
              <span className="text-[11px] text-slate-400 leading-relaxed">
                I have read and agree to the{' '}
                <a
                  href={PRIVACY_POLICY_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-teal-400 hover:text-teal-300 underline underline-offset-2"
                  onClick={e => e.stopPropagation()}
                >
                  Privacy Policy
                </a>
                {' '}and{' '}
                <a
                  href={TERMS_OF_SERVICE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-teal-400 hover:text-teal-300 underline underline-offset-2"
                  onClick={e => e.stopPropagation()}
                >
                  Terms of Service
                </a>
              </span>
            </label>

            {/* Error */}
            {error && (
              <motion.div
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                className="bg-rose-500/10 border border-rose-500/20 rounded-xl px-4 py-3"
              >
                <p className="text-[10px] font-bold text-rose-400 uppercase tracking-wider text-center">
                  {error}
                </p>
              </motion.div>
            )}

            {/* Submit */}
            <button
              type="submit"
              disabled={!isReady}
              className="w-full bg-teal-400 hover:bg-teal-300 text-black font-bold py-4 rounded-2xl transition-all shadow-lg shadow-teal-500/20 flex items-center justify-center gap-2 mt-2 text-xs uppercase tracking-widest overflow-hidden relative disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <div className="z-10 flex items-center gap-2">
                {loading ? (
                  <div className="w-5 h-5 border-2 border-black/30 border-t-black rounded-full animate-spin" />
                ) : (
                  <>
                    Create account
                    <ChevronRight size={16} />
                  </>
                )}
              </div>

              {/* Shine effect — same as LoginScreen */}
              {!loading && (
                <motion.div
                  animate={{ left: ['-100%', '200%'] }}
                  transition={{ duration: 2, repeat: Infinity, ease: 'linear' }}
                  className="absolute top-0 w-1/2 h-full bg-white/20 skew-x-12 blur-xl"
                />
              )}
            </button>
          </form>

          {/* Back to login */}
          <div className="mt-6 text-center">
            <button
              onClick={onBackToLogin}
              disabled={loading}
              className="text-[10px] font-bold text-slate-500 uppercase tracking-widest hover:text-teal-400 transition-colors disabled:opacity-40"
            >
              ← Back to sign in
            </button>
          </div>

          
        </div>
      </motion.div>
    </div>
  );
}
