import { CH_RANGES, LEADS } from '../../hooks/useWebSocket';
import { ECG_TRACE_COLOR, PPG_TRACE_COLOR, RESP_TRACE_COLOR, TRACE_LINE_WIDTH } from '../../lib/waveformTraceStyle';

export interface DesktopWaveformChannel {
  label: string;
  index: number;
  color: string;
  min: number;
  max: number;
  /** Use fixed ECG mV scaling when paper grid is on. */
  ecgScale?: boolean;
  /** Draw with the monitor ECG window instead of the wide channel range. */
  ecgDisplay?: boolean;
  lineWidth?: number;
}

/** All live device channels on one compact strip (8 ECG + PPG + Resp). */
export const DESKTOP_WAVEFORM_CHANNELS: DesktopWaveformChannel[] = [
  ...LEADS.map((label, i) => ({
    label,
    index: i,
    color: ECG_TRACE_COLOR,
    min: CH_RANGES[i][0],
    max: CH_RANGES[i][1],
    ecgScale: true,
    ecgDisplay: true,
    lineWidth: TRACE_LINE_WIDTH,
  })),
  {
    label: 'SpO2 Pleth',
    index: 9,
    color: PPG_TRACE_COLOR,
    min: CH_RANGES[9][0],
    max: CH_RANGES[9][1],
    lineWidth: TRACE_LINE_WIDTH,
  },
  {
    label: 'Resp',
    index: 8,
    color: RESP_TRACE_COLOR,
    min: CH_RANGES[8][0],
    max: CH_RANGES[8][1],
    lineWidth: TRACE_LINE_WIDTH,
  },
];

/** ECG rows only, in the same order as the all-leads strip. */
export function desktopEcgChannels(): DesktopWaveformChannel[] {
  return DESKTOP_WAVEFORM_CHANNELS.filter((ch) => ch.ecgScale);
}

/**
 * All-leads keeps the full strip. Single-lead keeps only the chosen ECG row.
 */
export function desktopChannelsForLeadView(
  mode: 'Single' | 'All',
  selectedLeadIndex: number,
): DesktopWaveformChannel[] {
  if (mode !== 'Single') return DESKTOP_WAVEFORM_CHANNELS;
  const ecg = desktopEcgChannels();
  const lead = ecg[selectedLeadIndex] ?? ecg[0];
  return lead ? [lead] : DESKTOP_WAVEFORM_CHANNELS;
}
