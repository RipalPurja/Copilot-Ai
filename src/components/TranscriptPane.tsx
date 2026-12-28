import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Download,
  ExternalLink,
  GraduationCap,
  Headphones,
  Loader2,
  Mic,
  Plus,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  Volume2,
} from 'lucide-react';
import { isNativeMacStealthApp, postMacStealthCommand } from '../lib/macBridge';
import type { AudioInputOption } from '../hooks/useAudioCopilot';
import type { AudioSourceMode, TranscriptLine } from '../types/copilot';

function formatSessionDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface TranscriptPaneProps {
  audioSource: AudioSourceMode;
  onChangeAudioSource: (mode: AudioSourceMode) => void;
  audioInputs?: AudioInputOption[];
  selectedMicId?: string;
  onChangeMicId?: (deviceId: string) => void;
  micLevel?: number;
  systemAudioLevel?: number;
  displayCaptureBlocked?: boolean;
  onOpenCompanion?: () => void;
  transcript: TranscriptLine[];
  selectedLineId: string | null;
  onSelectLineToAnswer: (line: TranscriptLine) => void;
  interimText: string;
  autoAnswerOnPause: boolean;
  onToggleAutoAnswer: () => void;
  onClearTranscript: () => void;
  isListening: boolean;
  sessionSeconds?: number;
  hasActiveScreenShare: boolean;
  hasTabAudioTrack: boolean;
  onRetrySystemAudio?: () => void;
  transcribingChunk: boolean;
  audioError: string | null;
  onDismissAudioError: () => void;
  mockMode: boolean;
  onToggleMockMode: () => void;
  onAddManualLine: (text: string, source: 'mock' | 'manual') => void;
  onGenerateMockQuestion: (category: string) => Promise<void>;
  isGeneratingMock: boolean;
}

export function TranscriptPane({
  audioSource,
  onChangeAudioSource,
  audioInputs = [],
  selectedMicId = '',
  onChangeMicId,
  micLevel = 0,
  systemAudioLevel = 0,
  displayCaptureBlocked = false,
  onOpenCompanion,
  transcript,
  selectedLineId,
  onSelectLineToAnswer,
  interimText,
  autoAnswerOnPause,
  onToggleAutoAnswer,
  onClearTranscript,
  isListening,
  sessionSeconds = 0,
  hasTabAudioTrack,
  onRetrySystemAudio,
  transcribingChunk,
  audioError,
  onDismissAudioError,
  mockMode,
  onToggleMockMode,
  onAddManualLine,
  onGenerateMockQuestion,
  isGeneratingMock,
}: TranscriptPaneProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [manualInput, setManualInput] = useState('');
  const [mockCategory, setMockCategory] = useState('System Design & Architecture');
  const isMacStealth = isNativeMacStealthApp();

  const handleExportTranscript = () => {
    if (transcript.length === 0) return;
    const mdLines = [
      `# Interview Transcript (${new Date().toLocaleDateString()})`,
      '',
      ...transcript.map((line) => {
        const speaker =
          line.source === 'tab-audio'
            ? 'Interviewer'
            : line.source === 'mock'
              ? 'Mock Interviewer'
              : line.source === 'manual'
                ? 'Typed Question'
                : 'You';
        return `- **[${line.timestamp}] ${speaker}:** ${line.text}`;
      }),
      '',
    ].join('\n');
    const blob = new Blob([mdLines], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `interview-transcript-${new Date().toISOString().slice(0, 10)}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [transcript.length, interimText]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = manualInput.trim();
    if (!trimmed) return;
    onAddManualLine(trimmed, mockMode ? 'mock' : 'manual');
    setManualInput('');
  };

  return (
    <section
      aria-label="Conversation"
      className="flex h-full min-h-[380px] flex-col rounded-2xl border border-white/[0.08] bg-[#111827]/75 backdrop-blur-xl"
    >
      {/* Clean Header + Simple Speakers / Headphones Switch */}
      <div className="flex flex-col gap-3 border-b border-white/[0.07] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-baseline gap-2.5 text-sm">
            <h2 className="font-semibold text-white">Conversation</h2>
            {(isListening || sessionSeconds > 0) && (
              <span className="font-mono text-xs tabular-nums text-emerald-300">
                {formatSessionDuration(sessionSeconds)}
              </span>
            )}
            {transcribingChunk && (
              <span className="inline-flex items-center gap-1 text-xs text-indigo-300">
                <Loader2 className="h-3 w-3 animate-spin" />
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleMockMode}
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              mockMode
                ? 'bg-indigo-500/20 text-indigo-200'
                : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-200'
            }`}
            title="Toggle Mock Interview Practice"
          >
            <GraduationCap className="h-3.5 w-3.5" />
            <span>Practice</span>
          </button>
        </div>

        {/* Simple 2-Button Listening Mode */}
        <div
          className="grid grid-cols-2 gap-1 rounded-xl border border-white/[0.07] bg-[#090d16]/80 p-1"
          role="group"
          aria-label="Audio setup"
        >
          <button
            type="button"
            onClick={() => onChangeAudioSource('mic')}
            className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              audioSource === 'mic'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Mic className="h-3.5 w-3.5 shrink-0" />
            <span>Speakers</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeAudioSource('screen-and-mic')}
            className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              audioSource === 'screen-and-mic'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Headphones className="h-3.5 w-3.5 shrink-0" />
            <span>Headphones</span>
          </button>
        </div>

        {/* Show Mic selector + compact audio meters cleanly only when multiple mics exist or actively listening */}
        {(isListening || audioInputs.length > 1) && (
          <div className="flex items-center justify-between gap-2.5 text-[11px] text-slate-400">
            <select
              value={selectedMicId}
              onChange={(e) => onChangeMicId?.(e.target.value)}
              aria-label="Select microphone device"
              className="h-7 min-w-0 flex-1 truncate rounded-lg border border-white/10 bg-[#090d16] px-2 text-[11px] text-slate-200 focus:border-indigo-400 focus:outline-none"
            >
              <option value="">Mic: Default</option>
              {audioInputs.map((dev) => (
                <option key={dev.deviceId} value={dev.deviceId}>
                  {dev.label}
                </option>
              ))}
            </select>

            {isListening && (
              <div className="flex items-center gap-2 shrink-0">
                <span className="font-mono text-[10px] text-slate-400">You</span>
                <div className="h-1.5 w-8 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full bg-emerald-400 transition-all duration-75"
                    style={{ width: `${Math.min(100, Math.max(6, micLevel))}%` }}
                  />
                </div>
                {(audioSource === 'screen-and-mic' || hasTabAudioTrack) && (
                  <>
                    <span className="font-mono text-[10px] text-slate-400">Call</span>
                    <div className="h-1.5 w-8 overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full bg-cyan-400 transition-all duration-75"
                        style={{
                          width: `${Math.min(100, Math.max(hasTabAudioTrack ? 8 : 0, systemAudioLevel))}%`,
                        }}
                      />
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {/* Mac Stealth Headphone Permission Helper (Simplified to 2 Clear Actions) */}
        {isMacStealth && isListening && !hasTabAudioTrack && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
            <span className="inline-flex items-center gap-1.5">
              <Volume2 className="h-3.5 w-3.5 shrink-0 text-amber-300" />
              <span>Allow Meet audio for headphones</span>
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => postMacStealthCommand({ action: 'openSystemAudioSettings' })}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-amber-500 px-2 text-[10px] font-semibold text-slate-950 hover:bg-amber-400"
              >
                <Settings className="h-2.5 w-2.5" />
                <span>Allow</span>
              </button>
              <button
                type="button"
                onClick={() => onRetrySystemAudio?.()}
                className="inline-flex h-6 items-center rounded-md border border-white/15 bg-white/5 px-2 text-[10px] font-medium text-amber-100 hover:bg-white/10"
              >
                <span>Retry</span>
              </button>
              <button
                type="button"
                onClick={() => postMacStealthCommand({ action: 'resetPermissionsAndRestart' })}
                className="inline-flex h-6 items-center rounded-md border border-rose-400/25 bg-rose-500/10 px-2 text-[10px] font-medium text-rose-200 hover:bg-rose-500/20"
              >
                <span>Reset &amp; Restart</span>
              </button>
            </div>
          </div>
        )}

        {/* Embedded Iframe Notice (Only in Headphones mode when blocked by preview iframe) */}
        {displayCaptureBlocked && audioSource === 'screen-and-mic' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-400/25 bg-indigo-500/10 px-3 py-2 text-[11px] text-indigo-100">
            <span>Open Full Tab or Mac Stealth for headphones</span>
            <div className="flex items-center gap-1.5 shrink-0">
              <a
                href={typeof window !== 'undefined' ? window.location.href : '/'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-6 items-center gap-1 rounded-md bg-indigo-600 px-2 text-[10.5px] font-semibold text-white hover:bg-indigo-500"
              >
                <span>Full Tab</span>
                <ExternalLink className="h-2.5 w-2.5" />
              </a>
              {onOpenCompanion && (
                <button
                  type="button"
                  onClick={onOpenCompanion}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-emerald-400/35 bg-emerald-500/15 px-2 text-[10.5px] font-semibold text-emerald-200"
                >
                  <ShieldCheck className="h-2.5 w-2.5" />
                  <span>Mac App</span>
                </button>
              )}
            </div>
          </div>
        )}

        {audioError && (
          <div className="flex items-start justify-between gap-2 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
              <span>{audioError}</span>
            </div>
            <button
              type="button"
              onClick={onDismissAudioError}
              className="text-amber-300 hover:text-white shrink-0"
            >
              ×
            </button>
          </div>
        )}
      </div>

      {/* Optional Practice Generator (Only visible when Practice toggled on) */}
      {mockMode && (
        <div className="flex items-center gap-2 border-b border-indigo-400/15 bg-indigo-500/[0.06] px-4 py-2.5">
          <select
            value={mockCategory}
            onChange={(e) => setMockCategory(e.target.value)}
            aria-label="Practice category"
            className="h-8 flex-1 rounded-lg border border-white/10 bg-[#090d16] px-2.5 text-xs text-slate-200 focus:border-indigo-400 focus:outline-none"
          >
            <option value="Behavioral & Leadership">Behavioral</option>
            <option value="System Design & Architecture">System Design</option>
            <option value="Algorithms & Coding">Coding</option>
            <option value="Role & Resume Deep-Dive">Resume Deep-Dive</option>
          </select>
          <button
            type="button"
            disabled={isGeneratingMock}
            onClick={() => void onGenerateMockQuestion(mockCategory)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {isGeneratingMock ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            <span>Ask Me</span>
          </button>
        </div>
      )}

      {/* Clean Transcript Feed */}
      <div
        ref={scrollContainerRef}
        className="thin-scrollbar flex-1 space-y-2 overflow-y-auto p-4"
      >
        {transcript.length === 0 ? (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center px-6 text-center">
            <p className="text-sm font-medium text-slate-200">
              {isListening ? 'Listening...' : 'Ready to listen'}
            </p>
            <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-slate-400">
              {isListening
                ? autoAnswerOnPause
                  ? 'Auto-answer is ON — or click any line to answer only that question.'
                  : 'Speak normally or play your call. Click any line here to answer only that question.'
                : 'Pick Speakers or Headphones above and tap Start Listening.'}
            </p>
          </div>
        ) : (
          transcript.map((line) => {
            const isSelected = selectedLineId === line.id;
            const sourceLabel =
              line.source === 'tab-audio'
                ? 'Interviewer'
                : line.source === 'mock'
                  ? 'Practice'
                  : line.source === 'manual'
                    ? 'Typed'
                    : 'Mic';
            return (
              <button
                key={line.id}
                type="button"
                onClick={() => onSelectLineToAnswer(line)}
                className={`group w-full rounded-xl border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                  isSelected
                    ? 'border-indigo-400/50 bg-indigo-500/12'
                    : 'border-white/[0.06] bg-white/[0.02] hover:border-white/15 hover:bg-white/[0.04]'
                }`}
              >
                <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-slate-400">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono tabular-nums">{line.timestamp}</span>
                    <span aria-hidden="true">·</span>
                    <span>{sourceLabel}</span>
                  </div>
                  <span className="inline-flex items-center gap-1 text-indigo-300 opacity-0 transition-opacity group-hover:opacity-100">
                    <span>Answer</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </span>
                </div>
                <p className="text-[13.5px] leading-relaxed text-slate-100">{line.text}</p>
              </button>
            );
          })
        )}
      </div>

      {/* Bottom Simple Input + Auto-Answer + Subtle Export/Clear */}
      <div className="border-t border-white/[0.07] bg-[#0d1320]/90 p-3.5 space-y-2.5 rounded-b-2xl">
        {interimText && (
          <p className="truncate text-xs text-emerald-300">
            <span className="mr-1.5 text-slate-400">Live:</span>
            {interimText}
          </p>
        )}

        <form onSubmit={handleManualSubmit} className="flex items-center gap-2">
          <input
            type="text"
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            placeholder="Type a question..."
            className="h-9 flex-1 rounded-xl border border-white/[0.08] bg-[#090d16] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!manualInput.trim()}
            aria-label="Add question"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] text-slate-200 transition-colors hover:bg-white/[0.1] disabled:opacity-35 shrink-0"
          >
            <Plus className="h-4 w-4" />
          </button>
        </form>

        <div className="flex items-center justify-between gap-3 text-xs text-slate-400">
          <label className="inline-flex cursor-pointer items-center gap-2 select-none hover:text-slate-200">
            <input
              type="checkbox"
              checked={autoAnswerOnPause}
              onChange={onToggleAutoAnswer}
              className="h-3.5 w-3.5 rounded border-white/20 bg-[#090d16] text-indigo-500 focus:ring-indigo-400"
            />
            <span>Auto-Answer</span>
          </label>

          {transcript.length > 0 && (
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleExportTranscript}
                className="inline-flex items-center gap-1 hover:text-white transition-colors"
                title="Download transcript"
              >
                <Download className="h-3 w-3" />
                <span>Save</span>
              </button>
              <button
                type="button"
                onClick={onClearTranscript}
                className="inline-flex items-center gap-1 hover:text-rose-300 transition-colors"
              >
                <Trash2 className="h-3 w-3" />
                <span>Clear</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
