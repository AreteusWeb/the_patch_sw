/**
 * Einthoven: Lead III = Lead II − Lead I.
 * Display only. Callers pass the arrays they already draw; nothing is stored.
 * If the arrays differ in length, only the shared prefix is used.
 */
export function computeLead3(
  lead1: ArrayLike<number>,
  lead2: ArrayLike<number>,
): number[] {
  const n = Math.min(lead1.length, lead2.length);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = lead2[i] - lead1[i];
  return out;
}

export const LEAD_III_LABEL = 'Lead III';
