import { CH_RANGES } from '../../hooks/useWebSocket';
import { ECG_DISPLAY_LEADS } from '../../lib/ecgDisplayLeads';
import { BP_TRACE_COLOR, ECG_TRACE_COLOR, MOTION_TRACE_COLOR, PPG_TRACE_COLOR, RESP_TRACE_COLOR, TRACE_LINE_WIDTH } from '../../lib/waveformTraceStyle';

export interface DesktopWaveformChannel {
  label: string;
  /** Stored waveform slot. -1 when the row is calculated and must not be read from the store. */
  index: number;
  color: string;
  min: number;
  max: number;
  /** Use fixed ECG mV scaling when paper grid is on. */
  ecgScale?: boolean;
  /** Draw with the monitor ECG window instead of the wide channel range. */
  ecgDisplay?: boolean;
  lineWidth?: number;
  /** Lead III = Lead II − Lead I, computed while drawing. */
  deriveLead3?: boolean;
  /** SYS/DIA series, not a waveform slot. `index` is ignored. */
  bpTrend?: boolean;
  /** Accelerometer magnitude, not a waveform slot. `index` is ignored. */
  motion?: boolean;
}

/** All live display channels on one compact strip (9 ECG + PPG + Resp + BP + motion). */
export const DESKTOP_WAVEFORM_CHANNELS: DesktopWaveformChannel[] = [
  ...ECG_DISPLAY_LEADS.map((lead) => {
    const rangeSlot = lead.slot ?? 0;
    return {
      label: lead.label,
      index: lead.slot ?? -1,
      color: ECG_TRACE_COLOR,
      min: CH_RANGES[rangeSlot][0],
      max: CH_RANGES[rangeSlot][1],
      ecgScale: true,
      ecgDisplay: true,
      lineWidth: TRACE_LINE_WIDTH,
      deriveLead3: lead.slot == null,
    };
  }),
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
  {
    label: 'BP Trend',
    index: -1,
    color: BP_TRACE_COLOR,
    min: 50,
    max: 180,
    lineWidth: TRACE_LINE_WIDTH,
    bpTrend: true,
  },
  {
    label: 'Motion',
    index: -1,
    color: MOTION_TRACE_COLOR,
    min: 0,
    max: 3,
    lineWidth: TRACE_LINE_WIDTH,
    motion: true,
  },
];

/** ECG rows only, in the same order as the all-leads strip. */
export function desktopEcgChannels(): DesktopWaveformChannel[] {
  return DESKTOP_WAVEFORM_CHANNELS.filter((ch) => ch.ecgScale);
}

/**
 * All-leads keeps the full strip. Single-lead keeps the chosen ECG row
 * plus every non-ECG trace (SpO2, respiration, BP Trend, motion).
 */
export function desktopChannelsForLeadView(
  mode: 'Single' | 'All',
  selectedLeadIndex: number,
): DesktopWaveformChannel[] {
  if (mode !== 'Single') return DESKTOP_WAVEFORM_CHANNELS;
  const ecg = desktopEcgChannels();
  const lead = ecg.find((ch) => ch.label === 'Lead II') ?? ecg[selectedLeadIndex] ?? ecg[0];
  const other = DESKTOP_WAVEFORM_CHANNELS.filter((ch) => !ch.ecgScale);
  return lead ? [lead, ...other] : DESKTOP_WAVEFORM_CHANNELS;
}
