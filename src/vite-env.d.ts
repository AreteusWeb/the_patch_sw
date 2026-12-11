/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ENABLE_SWEEP_GRAPH?: string;
  readonly VITE_SHOW_COACH_MODEL_BADGE?: string;
  readonly VITE_SHOW_ACTIVITY_SELECTOR?: string;
  readonly VITE_SHOW_VOICE_VIDEO?: string;
  readonly VITE_SHOW_TEMPERATURE?: string;
  readonly VITE_SHOW_BLOOD_PRESSURE?: string;
  readonly VITE_SHOW_STEPS?: string;
  readonly VITE_SHOW_BATTERY?: string;
  readonly VITE_SHOW_ECG_CONTROLS?: string;
  readonly VITE_SHOW_CALORIES?: string;
}

interface Window {
  /** Dev-only injector for a parsed Patch message. Absent in production builds. */
  __injectPatchMessage?: (message: unknown) => void;
}
