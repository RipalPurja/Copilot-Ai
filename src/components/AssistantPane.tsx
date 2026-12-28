import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Code2,
  Copy,
  ImageUp,
  MessageSquare,
  Send,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AnswerStyle,
  FollowUpMessage,
  SpokenLanguage,
  WorkspaceTab,
} from '../types/copilot';
import { MarkdownRenderer } from './MarkdownRenderer';

interface AssistantPaneProps {
  activeTab: WorkspaceTab;
  onChangeTab: (tab: WorkspaceTab) => void;
  liveAnswer: string;
  liveQuestionLabel: string;
  isStreamingLive: boolean;
  liveError: string | null;
  screenImageDataUrl: string | null;
  screenSolution: string;
  isStreamingScreen: boolean;
  screenError: string | null;
  onCaptureScreen: () => void;
  onUploadScreenImage: (dataUrl: string, mimeType: string) => void;
  onClearScreenImage: () => void;
  displayCaptureBlocked: boolean;
  followUpMessages: FollowUpMessage[];
  isStreamingFollowUp: boolean;
  followUpError: string | null;
  onSendFollowUp: (prompt: string) => void;
  onClearFollowUp?: () => void;
  onStopStreaming: () => void;
  activeStyle: AnswerStyle;
  onChangeStyle: (style: AnswerStyle) => void;
  activeLanguage: SpokenLanguage;
  onChangeLanguage: (language: SpokenLanguage) => void;
}

const STYLE_OPTIONS: AnswerStyle[] = [
  'Concise Bullets',
  'Natural Spoken',
  'STAR Method',
  'Deep Technical',
  'Glance Diagram',
];

const LANGUAGE_OPTIONS: SpokenLanguage[] = [
  'English',
  'Indian English',
  'Hindi',
  'Gujarati',
  'Marathi',
  'Tamil',
  'Telugu',
  'Bengali',
  'Spanish',
  'French',
  'German',
  'Japanese',
  'Korean',
  'Arabic',
  'Multilingual',
  'Auto-Detect (52+ Languages)',
];

const QUICK_ACTIONS = [
  {
    label: 'Desi / Natural',
    prompt:
      'Rewrite this in warm, natural Indian-conversational first-person spoken words (Desi Mode)—simple, confident phrasing ready to say aloud smoothly without sounding scripted.',
  },
  {
    label: 'Shorter',
    prompt: 'Make this answer significantly shorter and punchier (under 45 seconds spoken).',
  },
  {
    label: 'Diagram',
    prompt:
      'Summarize this as a 1-line TL;DR, a compact ASCII architecture/flow diagram in a text code block, and 3 crisp takeaways.',
  },
];

export function AssistantPane({
  activeTab,
  onChangeTab,
  liveAnswer,
  liveQuestionLabel,
  isStreamingLive,
  liveError,
  screenImageDataUrl,
  screenSolution,
  isStreamingScreen,
  screenError,
  onCaptureScreen,
  onUploadScreenImage,
  onClearScreenImage,
  displayCaptureBlocked,
  followUpMessages,
  isStreamingFollowUp,
  followUpError,
  onSendFollowUp,
  onClearFollowUp,
  onStopStreaming,
  activeStyle,
  onChangeStyle,
  activeLanguage,
  onChangeLanguage,
}: AssistantPaneProps) {
  const [followUpInput, setFollowUpInput] = useState('');
  const [copiedAnswer, setCopiedAnswer] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);

  const isAnyStreaming = isStreamingLive || isStreamingScreen || isStreamingFollowUp;

  useEffect(() => {
    const el = contentScrollRef.current;
    if (!el) return;
    if (isAnyStreaming) {
      el.scrollTop = el.scrollHeight;
    }
  }, [liveAnswer, screenSolution, followUpMessages, isAnyStreaming]);

  const handleCopyActive = async () => {
    const textToCopy =
      activeTab === 'live-answer'
        ? liveAnswer
        : activeTab === 'screen-solver'
          ? screenSolution
          : followUpMessages
              .filter((m) => m.role === 'assistant')
              .slice(-1)[0]?.content ?? '';
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopiedAnswer(true);
      window.setTimeout(() => setCopiedAnswer(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleImageFile = (file: File) => {
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onUploadScreenImage(reader.result, file.type);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleFollowUpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = followUpInput.trim();
    if (!trimmed || isAnyStreaming) return;
    onSendFollowUp(trimmed);
    setFollowUpInput('');
  };

  return (
    <section
      aria-label="Answer Workspace"
      className="flex h-full min-h-[460px] flex-col rounded-2xl border border-white/[0.08] bg-[#111827]/75 backdrop-blur-xl"
    >
      {/* Clean Header Tabs + Minimal Language/Style/Copy */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] px-4 py-3">
        <div
          className="flex items-center gap-1 rounded-xl border border-white/[0.07] bg-[#090d16]/80 p-1"
          role="tablist"
          aria-label="AI Assistant views"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'live-answer'}
            onClick={() => onChangeTab('live-answer')}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'live-answer'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            <span>Answer</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'screen-solver'}
            onClick={() => onChangeTab('screen-solver')}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'screen-solver'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Code2 className="h-3.5 w-3.5 shrink-0" />
            <span>Screen</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'followup-chat'}
            onClick={() => onChangeTab('followup-chat')}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'followup-chat'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5 shrink-0" />
            <span>Chat</span>
          </button>
        </div>

        {/* Minimal Controls */}
        <div className="flex items-center gap-2">
          <select
            value={activeLanguage}
            onChange={(e) => onChangeLanguage(e.target.value as SpokenLanguage)}
            aria-label="Language"
            className="h-8 max-w-[140px] rounded-lg border border-white/10 bg-[#090d16] px-2.5 text-xs text-slate-200 focus:border-indigo-400 focus:outline-none"
          >
            {LANGUAGE_OPTIONS.map((lang) => (
              <option key={lang} value={lang}>
                {lang}
              </option>
            ))}
          </select>

          {activeTab === 'live-answer' && (
            <select
              value={activeStyle}
              onChange={(e) => onChangeStyle(e.target.value as AnswerStyle)}
              aria-label="Style"
              className="hidden sm:block h-8 rounded-lg border border-white/10 bg-[#090d16] px-2.5 text-xs text-slate-200 focus:border-indigo-400 focus:outline-none"
            >
              {STYLE_OPTIONS.map((style) => (
                <option key={style} value={style}>
                  {style}
                </option>
              ))}
            </select>
          )}

          {isAnyStreaming ? (
            <button
              type="button"
              onClick={onStopStreaming}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/15 px-3 text-xs font-medium text-rose-200 hover:bg-rose-500/25 whitespace-nowrap shrink-0"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleCopyActive}
              disabled={
                (activeTab === 'live-answer' && !liveAnswer) ||
                (activeTab === 'screen-solver' && !screenSolution) ||
                (activeTab === 'followup-chat' && followUpMessages.length === 0)
              }
              aria-label="Copy answer"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.09] hover:text-white disabled:opacity-35 whitespace-nowrap shrink-0"
            >
              {copiedAnswer ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">{copiedAnswer ? 'Copied' : 'Copy'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Answer Content */}
      <div
        ref={contentScrollRef}
        className="thin-scrollbar flex-1 overflow-y-auto p-6"
      >
        {activeTab === 'live-answer' && (
          <div className="space-y-4">
            {liveQuestionLabel && (
              <p className="border-b border-white/[0.06] pb-3 text-sm font-medium text-slate-300">
                {liveQuestionLabel}
              </p>
            )}

            {liveError && (
              <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
                {liveError}
              </div>
            )}

            {liveAnswer ? (
              <MarkdownRenderer content={liveAnswer} isStreaming={isStreamingLive} />
            ) : !isStreamingLive && !liveError ? (
              <div className="flex min-h-[280px] flex-col items-center justify-center text-center px-6">
                <p className="text-base font-semibold text-white">
                  Your live AI answer appears here
                </p>
                <p className="mt-2 max-w-sm text-sm leading-relaxed text-slate-400">
                  Press Start Listening and speak, or tap any line on the left to get an instant answer matched to your resume.
                </p>
              </div>
            ) : (
              <div className="space-y-3 py-4">
                <div className="h-4 w-3/4 rounded bg-white/[0.06] animate-pulse" />
                <div className="h-4 w-5/6 rounded bg-white/[0.06] animate-pulse" />
                <div className="h-4 w-2/3 rounded bg-white/[0.06] animate-pulse" />
              </div>
            )}
          </div>
        )}

        {activeTab === 'screen-solver' && (
          <div className="space-y-5">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingFile(false);
                const file = e.dataTransfer.files[0];
                if (file) handleImageFile(file);
              }}
              className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed p-4 transition-colors ${
                isDraggingFile
                  ? 'border-indigo-400 bg-indigo-500/10'
                  : 'border-white/15 bg-[#090d16]/55'
              }`}
            >
              <p className="text-xs text-slate-300">
                {displayCaptureBlocked
                  ? 'Paste a screenshot (Ctrl/Cmd + V) or upload an image.'
                  : 'Capture screen, paste screenshot (Ctrl/Cmd + V), or drop an image.'}
              </p>

              <div className="flex items-center gap-2">
                {!displayCaptureBlocked && (
                  <button
                    type="button"
                    onClick={onCaptureScreen}
                    disabled={isStreamingScreen}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    <span>Capture</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isStreamingScreen}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.05] px-3 text-xs font-medium text-slate-200 hover:bg-white/[0.1] disabled:opacity-50"
                >
                  <ImageUp className="h-3.5 w-3.5" />
                  <span>Upload</span>
                </button>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleImageFile(file);
                    e.target.value = '';
                  }}
                />
              </div>
            </div>

            {screenImageDataUrl && (
              <div className="relative overflow-hidden rounded-xl border border-white/10 bg-[#070b14]">
                <button
                  type="button"
                  onClick={onClearScreenImage}
                  aria-label="Clear image"
                  className="absolute right-2 top-2 rounded-lg bg-black/70 p-1.5 text-slate-300 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
                <img
                  src={screenImageDataUrl}
                  alt="Captured problem screenshot"
                  referrerPolicy="no-referrer"
                  className="max-h-52 w-full object-contain p-2"
                />
              </div>
            )}

            {screenError && (
              <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
                {screenError}
              </div>
            )}

            {screenSolution ? (
              <MarkdownRenderer content={screenSolution} isStreaming={isStreamingScreen} />
            ) : isStreamingScreen ? (
              <div className="space-y-3 py-4">
                <div className="h-4 w-2/3 rounded bg-white/[0.06] animate-pulse" />
                <div className="h-4 w-5/6 rounded bg-white/[0.06] animate-pulse" />
                <div className="h-24 w-full rounded-xl bg-white/[0.04] animate-pulse" />
              </div>
            ) : null}
          </div>
        )}

        {activeTab === 'followup-chat' && (
          <div className="space-y-4">
            {followUpMessages.length > 0 && !isStreamingFollowUp && onClearFollowUp && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onClearFollowUp}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1 text-xs font-medium text-slate-400 transition-colors hover:border-rose-400/30 hover:text-rose-200"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Clear Chat</span>
                </button>
              </div>
            )}

            {followUpError && (
              <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
                {followUpError}
              </div>
            )}

            {followUpMessages.length === 0 ? (
              <div className="flex min-h-[260px] flex-col items-center justify-center text-center px-6">
                <p className="text-sm font-medium text-slate-300">
                  Ask anything to refine the answer
                </p>
                <p className="mt-1.5 text-xs text-slate-500">
                  Try &ldquo;Make it shorter&rdquo;, &ldquo;Use STAR&rdquo;, or tap a quick action below.
                </p>
              </div>
            ) : (
              followUpMessages.map((msg, index) => {
                const isLastStreamingAssistant =
                  isStreamingFollowUp &&
                  msg.role === 'assistant' &&
                  index === followUpMessages.length - 1;

                return (
                  <div
                    key={msg.id}
                    className={`rounded-xl border p-4 ${
                      msg.role === 'user'
                        ? 'border-indigo-400/25 bg-indigo-500/10'
                        : 'border-white/[0.07] bg-[#090d16]/65'
                    }`}
                  >
                    <p className="mb-1.5 text-xs font-medium text-slate-400">
                      {msg.role === 'user' ? 'You' : 'Copilot AI'}
                    </p>
                    {msg.role === 'user' ? (
                      <p className="text-sm leading-relaxed text-slate-100">{msg.content}</p>
                    ) : (
                      <MarkdownRenderer
                        content={msg.content}
                        isStreaming={isLastStreamingAssistant}
                      />
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Bottom Follow-up Bar with Only 3 Clean Chips */}
      <div className="border-t border-white/[0.07] bg-[#0d1320]/90 p-3.5 space-y-2.5 rounded-b-2xl">
        <div className="flex items-center gap-2">
          {QUICK_ACTIONS.map((action) => (
            <button
              key={action.label}
              type="button"
              disabled={isAnyStreaming}
              onClick={() => onSendFollowUp(action.prompt)}
              className="inline-flex h-7 items-center rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs font-medium text-slate-300 transition-colors hover:border-indigo-400/40 hover:bg-indigo-500/15 hover:text-white disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              {action.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleFollowUpSubmit} className="flex items-center gap-2">
          <input
            type="text"
            value={followUpInput}
            onChange={(e) => setFollowUpInput(e.target.value)}
            placeholder="Ask follow-up (e.g. shorter, STAR, add example)..."
            className="h-10 flex-1 rounded-xl border border-white/[0.08] bg-[#090d16] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!followUpInput.trim() || isAnyStreaming}
            aria-label="Send follow-up"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white transition-colors hover:bg-indigo-500 disabled:opacity-40 shrink-0"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      </div>
    </section>
  );
}
