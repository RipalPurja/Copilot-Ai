import {
  BrainCircuit,
  Camera,
  Mic,
  MicOff,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import type { CopilotStatus } from '../types/copilot';

interface TopControlBarProps {
  status: CopilotStatus;
  isListening: boolean;
  audioLevel: number;
  onToggleListening: () => void;
  onSolveScreen: () => void;
  onOpenCompanion: () => void;
  companionViewerCount: number;
  onOpenSettings: () => void;
  isThinking: boolean;
}

export function TopControlBar({
  status,
  isListening,
  audioLevel,
  onToggleListening,
  onSolveScreen,
  onOpenCompanion,
  companionViewerCount,
  onOpenSettings,
  isThinking,
}: TopControlBarProps) {
  const statusLabel =
    status === 'thinking' ? 'Thinking' : status === 'listening' ? 'Listening' : 'Ready';

  const statusColor =
    status === 'thinking'
      ? 'text-indigo-300'
      : status === 'listening'
        ? 'text-emerald-300'
        : 'text-slate-400';

  return (
    <header className="shrink-0 border-b border-white/[0.07] bg-[#0b101b]/95 px-4 py-3 backdrop-blur-xl sm:px-6">
      <div className="mx-auto flex max-w-[1480px] items-center justify-between gap-6">
        {/* Left: Clean Brand & Simple State */}
        <div className="flex items-center gap-3.5 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-300">
              <BrainCircuit className="h-4.5 w-4.5" />
            </div>
            <span className="text-[15px] font-semibold tracking-tight text-white whitespace-nowrap">
              Copilot AI
            </span>
          </div>

          <span className="text-slate-600" aria-hidden="true">
            ·
          </span>

          <span className={`text-xs font-medium whitespace-nowrap ${statusColor}`} role="status">
            {statusLabel}
          </span>
        </div>

        {/* Right: Only 4 Clean Essential Controls */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onToggleListening}
            className={`inline-flex h-10 items-center gap-2 rounded-xl px-4 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 whitespace-nowrap shrink-0 ${
              isListening
                ? 'border border-emerald-400/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                : 'bg-indigo-600 text-white hover:bg-indigo-500'
            }`}
          >
            {isListening ? (
              <MicOff className="h-4 w-4 text-emerald-300 shrink-0" />
            ) : (
              <Mic className="h-4 w-4 shrink-0" />
            )}
            <span>{isListening ? 'Stop' : 'Start Listening'}</span>
            {isListening && (
              <span className="ml-0.5 flex h-3 items-center gap-0.5" aria-hidden="true">
                {[20, 45, 70].map((t, idx) => (
                  <span
                    key={idx}
                    className={`w-1 rounded-full transition-all duration-75 ${
                      audioLevel >= t ? 'h-3 bg-emerald-300' : 'h-1 bg-white/25'
                    }`}
                  />
                ))}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onSolveScreen}
            disabled={isThinking}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-3.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.09] disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 whitespace-nowrap shrink-0"
          >
            <Camera className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
            <span className="hidden sm:inline">Solve Screen</span>
          </button>

          <button
            type="button"
            onClick={onOpenCompanion}
            className={`inline-flex h-10 items-center gap-2 rounded-xl border px-3.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 whitespace-nowrap shrink-0 ${
              companionViewerCount > 0
                ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                : 'border-white/10 bg-white/[0.04] text-slate-200 hover:bg-white/[0.09]'
            }`}
            title="Mac Stealth App, Phone Sync & Float HUD"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
            <span className="hidden sm:inline">
              {companionViewerCount > 0 ? `Stealth (${companionViewerCount})` : 'Stealth'}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-3.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.09] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 whitespace-nowrap shrink-0"
            title="Resume, Reference Docs, Language & Instructions"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <span className="hidden md:inline">Settings</span>
          </button>
        </div>
      </div>
    </header>
  );
}
