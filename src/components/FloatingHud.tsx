import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Copy,
  Mic,
  MicOff,
  Send,
  Square,
  Zap,
} from 'lucide-react';
import type {
  FollowUpMessage,
  TranscriptLine,
  WorkspaceTab,
} from '../types/copilot';
import {
  loadSavedOverlayOpacity,
  postMacStealthCommand,
  saveOverlayOpacity,
} from '../lib/macBridge';
import { MarkdownRenderer } from './MarkdownRenderer';

interface FloatingHudProps {
  isListening: boolean;
  audioLevel: number;
  activeTab: WorkspaceTab;
  onChangeTab: (tab: WorkspaceTab) => void;
  transcript: TranscriptLine[];
  interimText: string;
  liveAnswer: string;
  isStreamingLive: boolean;
  screenSolution: string;
  isStreamingScreen: boolean;
  followUpMessages: FollowUpMessage[];
  isStreamingFollowUp: boolean;
  autoAnswerOnPause: boolean;
  audioError?: string | null;
  onDismissAudioError?: () => void;
  onToggleListening: () => void;
  onToggleAutoAnswer: () => void;
  onAnswerLatest: () => void;
  onSelectLineToAnswer: (line: TranscriptLine) => void;
  onSolveScreen: () => void;
  onSendFollowUp: (prompt: string) => void;
  onStopStreaming: () => void;
}

const HUD_QUICK_CHIPS = [
  {
    label: 'Desi Mode',
    prompt:
      'Rewrite this in warm, natural Indian-conversational first-person spoken words (Desi Mode)—simple, confident phrasing ready to say aloud smoothly.',
  },
  {
    label: 'Shorter',
    prompt: 'Condense into 3 crisp bullet points I can speak in 25 seconds.',
  },
];

export function FloatingHud({
  isListening,
  audioLevel,
  activeTab,
  onChangeTab,
  transcript,
  interimText,
  liveAnswer,
  isStreamingLive,
  screenSolution,
  isStreamingScreen,
  followUpMessages,
  isStreamingFollowUp,
  autoAnswerOnPause,
  audioError,
  onDismissAudioError,
  onToggleListening,
  onToggleAutoAnswer,
  onAnswerLatest,
  onSelectLineToAnswer,
  onSolveScreen,
  onSendFollowUp,
  onStopStreaming,
}: FloatingHudProps) {
  const [opacity, setOpacity] = useState<number>(() => loadSavedOverlayOpacity());
  const [followUpInput, setFollowUpInput] = useState('');
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const handleOpacityChange = (next: number) => {
    const clamped = Math.max(0.4, Math.min(1, next));
    setOpacity(clamped);
    saveOverlayOpacity(clamped);
    postMacStealthCommand({ action: 'setOpacity', value: clamped });
  };

  const isThinking = isStreamingLive || isStreamingScreen || isStreamingFollowUp;
  const latestLine = transcript.slice(-1)[0];
  const latestFollowUpAssistant = followUpMessages
    .filter((m) => m.role === 'assistant')
    .slice(-1)[0];

  const activeContent =
    activeTab === 'screen-solver' && screenSolution
      ? screenSolution
      : activeTab === 'followup-chat' && latestFollowUpAssistant
        ? latestFollowUpAssistant.content
        : liveAnswer;

  const activeStreaming =
    activeTab === 'screen-solver'
      ? isStreamingScreen
      : activeTab === 'followup-chat'
        ? isStreamingFollowUp
        : isStreamingLive;

  useEffect(() => {
    const el = scrollRef.current;
    if (el && activeStreaming) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeContent, activeStreaming]);

  const handleCopy = async () => {
    if (!activeContent) return;
    try {
      await navigator.clipboard.writeText(activeContent);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleSubmitFollowUp = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = followUpInput.trim();
    if (!trimmed || isThinking) return;
    onSendFollowUp(trimmed);
    setFollowUpInput('');
  };

  return (
    <div
      className="flex h-full w-full flex-col bg-[#090d16] text-slate-100 transition-opacity"
      style={{ opacity }}
    >
      {/* Simple Top Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0d1320] px-3 py-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleListening}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors ${
              isListening
                ? 'border border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                : 'bg-indigo-600 text-white hover:bg-indigo-500'
            }`}
          >
            {isListening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
            <span>{isListening ? 'Live' : 'Listen'}</span>
            {isListening && (
              <span className="ml-0.5 flex h-2.5 items-center gap-0.5" aria-hidden="true">
                {[20, 50, 80].map((t, i) => (
                  <span
                    key={i}
                    className={`w-0.5 rounded-full ${
                      audioLevel >= t ? 'h-2.5 bg-emerald-300' : 'h-1 bg-white/25'
                    }`}
                  />
                ))}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleAutoAnswer}
            className={`inline-flex h-8 items-center rounded-lg border px-2.5 text-xs font-medium transition-colors ${
              autoAnswerOnPause
                ? 'border-indigo-400/45 bg-indigo-500/20 text-indigo-200'
                : 'border-white/10 bg-white/[0.04] text-slate-400 hover:text-white'
            }`}
          >
            Auto
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <label
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2 text-[11px] font-mono text-slate-300"
            title={`Opacity: ${Math.round(opacity * 100)}%`}
          >
            <input
              type="range"
              min={40}
              max={100}
              value={Math.round(opacity * 100)}
              onChange={(e) => handleOpacityChange(Number(e.target.value) / 100)}
              aria-label="Overlay opacity"
              className="h-1 w-12 cursor-pointer accent-indigo-400"
            />
            <span className="w-7 text-right tabular-nums">{Math.round(opacity * 100)}%</span>
          </label>

          {isThinking ? (
            <button
              type="button"
              onClick={onStopStreaming}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-400/35 bg-rose-500/15 px-2.5 text-xs font-medium text-rose-200"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleCopy}
              disabled={!activeContent}
              aria-label="Copy answer"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-slate-300 hover:text-white disabled:opacity-40"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>
      </div>

      {/* Live Question Preview */}
      <div className="shrink-0 border-b border-white/[0.06] bg-[#0b101b] px-3 py-2 space-y-1">
        {audioError && (
          <div className="flex items-start justify-between gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-200">
            <span>{audioError}</span>
            {onDismissAudioError && (
              <button
                type="button"
                onClick={onDismissAudioError}
                className="shrink-0 text-amber-300 hover:text-white"
              >
                ×
              </button>
            )}
          </div>
        )}
        {latestLine ? (
          <button
            type="button"
            onClick={() => onSelectLineToAnswer(latestLine)}
            className="w-full text-left"
          >
            <p className="line-clamp-2 text-xs leading-snug text-slate-200 hover:text-white">
              {latestLine.text}
            </p>
          </button>
        ) : (
          <p className="text-[11px] text-slate-500">
            {isListening ? 'Listening...' : 'Tap Listen above to start'}
          </p>
        )}

        {interimText && (
          <p className="truncate text-[11px] text-emerald-300">{interimText}</p>
        )}
      </div>

      {/* Just 4 Clean Actions */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-white/[0.06] bg-[#090d16] px-3 py-2">
        <button
          type="button"
          disabled={transcript.length === 0 || isThinking}
          onClick={onAnswerLatest}
          className="inline-flex h-7 items-center gap-1 rounded-md bg-indigo-600 px-2.5 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
        >
          <Zap className="h-3 w-3" />
          <span>Answer</span>
        </button>

        <button
          type="button"
          disabled={isThinking}
          onClick={onSolveScreen}
          className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-40 whitespace-nowrap"
        >
          <Camera className="h-3 w-3" />
          <span>Solve</span>
        </button>

        {HUD_QUICK_CHIPS.map((chip) => (
          <button
            key={chip.label}
            type="button"
            disabled={!activeContent || isThinking}
            onClick={() => onSendFollowUp(chip.prompt)}
            className="inline-flex h-7 items-center rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-[11px] font-medium text-slate-300 hover:text-white disabled:opacity-40 whitespace-nowrap"
          >
            {chip.label}
          </button>
        ))}
      </div>

      {/* Compact Tab Switcher */}
      <div className="grid shrink-0 grid-cols-3 border-b border-white/[0.06] bg-[#0b101b] text-[11px] font-medium">
        <button
          type="button"
          onClick={() => onChangeTab('live-answer')}
          className={`py-1.5 border-b-2 transition-colors ${
            activeTab === 'live-answer'
              ? 'border-indigo-400 text-white'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Answer
        </button>
        <button
          type="button"
          onClick={() => onChangeTab('screen-solver')}
          className={`py-1.5 border-b-2 transition-colors ${
            activeTab === 'screen-solver'
              ? 'border-indigo-400 text-white'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Screen
        </button>
        <button
          type="button"
          onClick={() => onChangeTab('followup-chat')}
          className={`py-1.5 border-b-2 transition-colors ${
            activeTab === 'followup-chat'
              ? 'border-indigo-400 text-white'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Chat
        </button>
      </div>

      {/* Streaming AI Answer Body */}
      <div
        ref={scrollRef}
        className="thin-scrollbar flex-1 overflow-y-auto p-4 text-[13px] leading-relaxed"
      >
        {activeContent ? (
          <MarkdownRenderer content={activeContent} isStreaming={activeStreaming} />
        ) : activeStreaming ? (
          <div className="space-y-2.5 py-2">
            <div className="h-3.5 w-3/4 rounded bg-white/[0.07] animate-pulse" />
            <div className="h-3.5 w-5/6 rounded bg-white/[0.07] animate-pulse" />
            <div className="h-3.5 w-2/3 rounded bg-white/[0.07] animate-pulse" />
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center text-center px-4 text-slate-400">
            <p className="text-xs leading-relaxed">
              Hidden when sharing a Tab or separate Window. For Entire Screen share, use the Mac Stealth app.
            </p>
          </div>
        )}
      </div>

      {/* Simple Follow-up Input */}
      <form
        onSubmit={handleSubmitFollowUp}
        className="flex shrink-0 items-center gap-1.5 border-t border-white/[0.08] bg-[#0d1320] px-3 py-2"
      >
        <input
          type="text"
          value={followUpInput}
          onChange={(e) => setFollowUpInput(e.target.value)}
          placeholder="Ask follow-up..."
          className="h-8 flex-1 rounded-lg border border-white/10 bg-[#090d16] px-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
        />
        <button
          type="submit"
          disabled={!followUpInput.trim() || isThinking}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-40 shrink-0"
          aria-label="Send follow-up"
        >
          <Send className="h-3.5 w-3.5" />
        </button>
      </form>
    </div>
  );
}
