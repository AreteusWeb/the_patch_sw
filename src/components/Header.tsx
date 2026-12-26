import React from 'react';
import { MoreVertical } from 'lucide-react';
import useStore from '../store/useStore';
import { cn } from '../utils/cn';
import MockSignalButton from './MockSignalButton';
import { isDeviceAccount } from '../lib/isDeviceAccount';

interface HeaderProps {
  /** Mobile: open/close AI Coach pane (same control as desktop patient bar). */
  coachOpen?: boolean;
  onToggleCoach?: () => void;
}

/**
 * Header Component (mobile).
 * User identity, connection status, AI Coach, view mode, and side menu.
 * 60 Hz notch filter lives in the side menu to free header space for Coach.
 */
const Header: React.FC<HeaderProps> = ({ coachOpen = false, onToggleCoach }) => {
  const {
    currentUser,
    viewMode,
    setViewMode,
    setIsAdvancedMenuOpen,
  } = useStore();

  const setAuthScreenOpen = useStore(s => s.setAuthScreenOpen);
  const isGuest = !isDeviceAccount(currentUser);
  const displayName = isGuest
    ? 'Guest'
    : (currentUser?.displayName?.split(' ')[0]
      ?? currentUser?.email?.split('@')[0]
      ?? '');

  return (
    <header className="flex items-center gap-1.5 px-3 py-2.5 bg-black relative z-50">
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        <span className="truncate text-[13px] font-medium text-slate-100">
          <span className="font-normal text-slate-500">User: </span>
          {displayName}
        </span>
        <div className="flex bg-slate-900 p-0.5 rounded-full border border-slate-700/80">
          <button
            type="button"
            onClick={() => setViewMode('Advanced')}
            className={cn(
              'px-2.5 sm:px-3 py-1.5 rounded-full text-[10px] sm:text-[11px] font-medium uppercase tracking-tight transition-all',
              viewMode === 'Advanced'
                ? 'bg-slate-700 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            Advanced
          </button>
          <button
            type="button"
            onClick={() => setViewMode('Normal')}
            className={cn(
              'px-2.5 sm:px-3 py-1.5 rounded-full text-[10px] sm:text-[11px] font-medium uppercase tracking-tight transition-all',
              viewMode === 'Normal'
                ? 'bg-slate-700 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            Normal
          </button>
        </div>
        {onToggleCoach && (
          <button
            type="button"
            onClick={onToggleCoach}
            title={coachOpen ? 'Close AI Coach' : 'AI Coach'}
            aria-label={coachOpen ? 'Close AI Coach' : 'Open AI Coach'}
            aria-pressed={coachOpen}
            className={cn(
              'h-7 min-w-7 px-1.5 flex items-center justify-center rounded-full transition-all border flex-shrink-0',
              coachOpen
                ? 'bg-teal-500 text-slate-950 border-teal-400 shadow-[0_0_0_2px_rgba(45,212,191,0.25)]'
                : 'bg-slate-900 text-teal-400 border-teal-500/40 hover:bg-teal-500/15 hover:text-teal-300'
            )}
          >
            <span className="text-[10px] font-bold tracking-wide leading-none">AI</span>
          </button>
        )}
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
          {isGuest && (
            <button
              type="button"
              onClick={() => setAuthScreenOpen(true)}
              className="h-7 px-2 rounded-full bg-slate-900 text-[10px] font-medium text-teal-300 border border-teal-500/40"
            >
              Sign in
            </button>
          )}
          <MockSignalButton compact />
          <button
            type="button"
            onClick={() => setIsAdvancedMenuOpen(true)}
            className="w-7 h-7 flex items-center justify-center rounded-full bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white transition-all border border-slate-700"
            aria-label="Open menu"
          >
            <MoreVertical size={14} />
          </button>
      </div>
    </header>
  );
};

export default Header;
