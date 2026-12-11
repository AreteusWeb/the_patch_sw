/**
 * Pure blood-pressure parser. Accepts numbers or numeric strings.
 * Invalid readings return null so the caller can ignore them.
 */
export function parseBpValues(
  sysIn: unknown,
  diaIn: unknown,
): { sys: number; dia: number } | null {
  const sys = asFiniteNumber(sysIn);
  const dia = asFiniteNumber(diaIn);
  if (sys == null || dia == null) return null;
  if (sys < 60 || sys > 260) return null;
  if (dia < 30 || dia > 160) return null;
  if (dia >= sys) return null;
  return { sys, dia };
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
