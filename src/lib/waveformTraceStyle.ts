/**
 * On-screen trace appearance. Does not change samples or the paper mm/mV scale.
 * Stroke width is in CSS pixels; the canvases multiply by devicePixelRatio.
 */

export const ECG_TRACE_COLOR = '#22ff88';
export const PPG_TRACE_COLOR = '#22e7ff';
export const RESP_TRACE_COLOR = '#ffe14a';
/** Same white as the BP number. Diastolic sits in the lower half of the lane. */
export const BP_TRACE_COLOR = '#ffffff';
export const BP_DIA_TRACE_COLOR = '#ffffff';
/** Magnitude of the mock accelerometer. Not an alarm color. */
export const MOTION_TRACE_COLOR = '#c4b5fd';

/** About 1.75 CSS px after the canvas device-pixel transform. */
export const TRACE_LINE_WIDTH = 1.75;

/**
 * Floor for the ECG window. A normal ~1.25 mV QRS then fills about half the row,
 * and a taller beat widens the window instead of clipping.
 */
export const ECG_DISPLAY_HALF_MV = 1.2;

/** Half-range in mV. The QRS span lands near 55% of the row, with a little headroom. */
export function ecgDisplayHalf(minValue: number, maxValue: number): number {
  if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) return ECG_DISPLAY_HALF_MV;
  const span = Math.max(0, maxValue - minValue);
  const peak = Math.max(Math.abs(minValue), Math.abs(maxValue));
  return Math.max(ECG_DISPLAY_HALF_MV, span / (2 * 0.55), peak * 1.04);
}
