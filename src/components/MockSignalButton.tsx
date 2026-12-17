import React, { useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import useStore from '../store/useStore';
import { cn } from '../utils/cn';
import {
  isMockPatchMac,
  isMockSignalRunning,
  startMockPatchSignal,
  stopMockPatchSignal,
  subscribeMockSignal,
} from '../lib/mockPatchSignal';
import { noteUserStoppedMock } from '../lib/patchDataWait';
import { uiGreenOn } from './desktop/uiGreen';

/**
 * Start / stop simulated Patch packets. Rendered only while the selected
 * device is The Patch Mock (AA:BB:CC:DD:EE:FF). Opening that device does
 * not start the stream.
 */
const MockSignalButton: React.FC<{ className?: string; compact?: boolean }> = ({
  className,
  compact = false,
}) => {
  const deviceMac = useStore((s) => s.deviceMac);
  const visible = isMockPatchMac(deviceMac);
  const [running, setRunning] = useState(isMockSignalRunning);

  useEffect(() => subscribeMockSignal(setRunning), []);

  useEffect(() => {
    if (!visible) stopMockPatchSignal();
  }, [visible]);

  if (!visible) return null;

  return (
    <button
      type="button"
      onClick={() => {
        if (running) {
          noteUserStoppedMock();
          stopMockPatchSignal();
        } else {
          startMockPatchSignal();
        }
      }}
      aria-pressed={running}
      aria-label={running ? 'Stop mock data' : 'Start mock data'}
      title={running ? 'Stop mock data' : 'Start mock data'}
      className={cn(
        'flex items-center justify-center whitespace-nowrap rounded-lg border font-medium transition-colors',
        compact
          ? 'h-7 gap-1 px-1.5 text-[10px]'
          : 'h-7 xl:h-10 px-2 xl:px-3.5 text-[11px] xl:text-xs',
        running
          ? 'border-rose-500/40 bg-rose-500/15 text-rose-300 hover:text-rose-200'
          : uiGreenOn,
        className
      )}
    >
      {compact && <Activity size={12} />}
      {compact
        ? (running ? 'Stop' : 'Mock')
        : (running ? 'Stop mock data' : 'Start mock data')}
    </button>
  );
};

export default MockSignalButton;
