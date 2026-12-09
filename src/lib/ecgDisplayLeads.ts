import { LEAD_III_LABEL } from './computeLead3';

/** One row in the ECG strip. `slot` is the stored waveform index; null is Lead III. */
export interface EcgDisplayLead {
  label: string;
  slot: number | null;
}

/** Lead I, Lead II, Lead III, then V1–V6. Shared by desktop, Fitness, and mobile. */
export const ECG_DISPLAY_LEADS: readonly EcgDisplayLead[] = [
  { label: 'Lead I', slot: 0 },
  { label: 'Lead II', slot: 1 },
  { label: LEAD_III_LABEL, slot: null },
  { label: 'V1', slot: 2 },
  { label: 'V2', slot: 3 },
  { label: 'V3', slot: 4 },
  { label: 'V4', slot: 5 },
  { label: 'V5', slot: 6 },
  { label: 'V6', slot: 7 },
];
