import { useCallback, useEffect, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import { AssistantPane } from './components/AssistantPane';
import { CompanionModal } from './components/CompanionModal';
import { CompanionViewer } from './components/CompanionViewer';
import { FloatingHud } from './components/FloatingHud';
import { SettingsDrawer } from './components/SettingsDrawer';
import { TopControlBar } from './components/TopControlBar';
import { TranscriptPane } from './components/TranscriptPane';
import { formatTimestamp, isFillerTranscript, useAudioCopilot } from './hooks/useAudioCopilot';
import { useDocumentPiP } from './hooks/useDocumentPiP';
import { streamSse } from './lib/sse';
import { loadUserProfile, saveUserProfile } from './lib/storage';
import type {
  AudioSourceMode,
  CompanionCommand,
  CompanionStatePayload,
  CopilotStatus,
  FollowUpMessage,
  TranscriptLine,
  UserProfile,
  WorkspaceTab,
} from './types/copilot';

import {
  downscaleImageDataUrl,
  isNativeMacStealthApp,
  loadSavedOverlayOpacity,
  postMacStealthCommand,
} from './lib/macBridge';

function getOrCreateSessionCode(): string {
  try {
    const existing = window.localStorage.getItem('copilot_companion_code_v1');
    if (existing && /^[A-Z0-9]{6}$/.test(existing)) return existing;
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    window.localStorage.setItem('copilot_companion_code_v1', code);
    return code;
  } catch {
    return 'COPILOT';
  }
}

function getCompanionQueryCode(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const code = params.get('companion')?.trim();
  return code ? code.toUpperCase() : null;
}

export default function App() {
  const companionViewerCode = getCompanionQueryCode();
  if (companionViewerCode) {
    return <CompanionViewer sessionCode={companionViewerCode} />;
  }

  return <HostCopilotWorkspace />;
}

function HostCopilotWorkspace() {
  const [sessionCode] = useState<string>(() => getOrCreateSessionCode());
  const [profile, setProfile] = useState<UserProfile>(() => loadUserProfile());
  const [audioSource, setAudioSource] = useState<AudioSourceMode>('mic');
  const [selectedMicId, setSelectedMicId] = useState<string>(() => {
    try {
      return window.localStorage.getItem('copilot_selected_mic_id') || '';
    } catch {
      return '';
    }
  });
  const [transcript, setTranscript] = useState<TranscriptLine[]>([]);
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  const [autoAnswerOnPause, setAutoAnswerOnPause] = useState(false);
  const [mockMode, setMockMode] = useState(false);
  const [isGeneratingMock, setIsGeneratingMock] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [companionModalOpen, setCompanionModalOpen] = useState(false);
  const [companionViewerCount, setCompanionViewerCount] = useState(0);
  const [discreetMode, setDiscreetMode] = useState(false);
  const [scratchpadText, setScratchpadText] = useState(
    'Meeting Notes\n\n- Key agenda items and action takeaways...\n'
  );
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('live-answer');

  // Live Answer state
  const [liveAnswer, setLiveAnswer] = useState('');
  const [liveQuestionLabel, setLiveQuestionLabel] = useState('');
  const [isStreamingLive, setIsStreamingLive] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);

  // Screen / Coding Solver state
  const [screenImageDataUrl, setScreenImageDataUrl] = useState<string | null>(null);
  const [screenSolution, setScreenSolution] = useState('');
  const [isStreamingScreen, setIsStreamingScreen] = useState(false);
  const [screenError, setScreenError] = useState<string | null>(null);

  // Follow-up Chat state
  const [followUpMessages, setFollowUpMessages] = useState<FollowUpMessage[]>([]);
  const [isStreamingFollowUp, setIsStreamingFollowUp] = useState(false);
  const [followUpError, setFollowUpError] = useState<string | null>(null);

  // API readiness notice
  const [apiMissingKeyWarning, setApiMissingKeyWarning] = useState(false);

  const recentLinesRef = useRef<TranscriptLine[]>([]);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastAutoAnsweredIdRef = useRef<string | null>(null);
  const syncTimerRef = useRef<number | null>(null);
  const lastCompanionPushAtRef = useRef(0);

  const { isPiPSupported, isPiPOpen, openPiP, renderPiP } = useDocumentPiP();

  useEffect(() => {
    recentLinesRef.current = transcript;
  }, [transcript]);

  useEffect(() => {
    saveUserProfile(profile);
  }, [profile]);

  useEffect(() => {
    fetch('/api/health')
      .then((res) => res.json())
      .then((data: { hasApiKey?: boolean }) => {
        if (data.hasApiKey === false) {
          setApiMissingKeyWarning(true);
        }
      })
      .catch(() => undefined);
  }, []);

  const handleFinalizeLine = useCallback((line: TranscriptLine) => {
    setTranscript((prev) =>
      [...prev, line].sort((a, b) => a.createdAt - b.createdAt)
    );
  }, []);

  const {
    isListening,
    sessionSeconds,
    audioLevel,
    micLevel,
    systemAudioLevel,
    audioInputs,
    retrySystemAudio,
    interimText,
    audioError,
    setAudioError,
    hasActiveScreenShare,
    hasTabAudioTrack,
    displayCaptureBlocked,
    transcribingChunk,
    startListening,
    stopListening,
    captureActiveScreenFrame,
  } = useAudioCopilot({
    audioSource,
    language: profile.language,
    selectedMicId,
    onFinalizeLine: handleFinalizeLine,
    recentLinesRef,
  });

  const abortActiveStream = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsStreamingLive(false);
    setIsStreamingScreen(false);
    setIsStreamingFollowUp(false);
    setFollowUpMessages((prev) =>
      prev.filter((m) => !(m.role === 'assistant' && !m.content.trim()))
    );
  }, []);

  const triggerLiveAnswer = useCallback(
    async (clickedLine?: TranscriptLine) => {
      const currentTranscript = recentLinesRef.current;
      const targetLine = clickedLine ?? currentTranscript.slice(-1)[0];
      const targetQuestion = targetLine?.text?.trim() ?? '';

      if (!targetQuestion) return;

      abortActiveStream();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setActiveTab('live-answer');
      setSelectedLineId(targetLine?.id ?? null);
      setLiveQuestionLabel(targetQuestion);
      setLiveAnswer('');
      setLiveError(null);
      setIsStreamingLive(true);

      await streamSse({
        url: '/api/answer',
        body: {
          transcript: targetLine ? [targetLine] : [],
          clickedQuestion: targetQuestion,
          profile,
          style: profile.answerStyle,
          model: profile.model,
          mockMode,
        },
        signal: controller.signal,
        onChunk: (chunkText) => {
          setLiveAnswer((prev) => prev + chunkText);
        },
        onDone: () => {
          setIsStreamingLive(false);
        },
        onError: (message) => {
          setLiveError(message);
          setIsStreamingLive(false);
        },
      });
    },
    [abortActiveStream, mockMode, profile]
  );

  const solveImageDataUrl = useCallback(
    async (dataUrl: string, mimeType: string) => {
      abortActiveStream();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setActiveTab('screen-solver');
      setScreenSolution('');
      setScreenError(null);
      setIsStreamingScreen(true);

      const optimized = await downscaleImageDataUrl(dataUrl, 1024, 0.72);
      setScreenImageDataUrl(optimized);

      await streamSse({
        url: '/api/solve-screen',
        body: {
          imageBase64: optimized,
          mimeType: 'image/jpeg',
          profile,
          model: profile.model,
        },
        signal: controller.signal,
        onChunk: (chunkText) => {
          setScreenSolution((prev) => prev + chunkText);
        },
        onDone: () => {
          setIsStreamingScreen(false);
        },
        onError: (message) => {
          setScreenError(message);
          setIsStreamingScreen(false);
        },
      });
    },
    [abortActiveStream, profile]
  );

  const handleSolveScreen = useCallback(async () => {
    setActiveTab('screen-solver');
    setScreenError(null);
    if (isNativeMacStealthApp()) {
      abortActiveStream();
      setScreenSolution('');
      if (postMacStealthCommand({ action: 'captureScreen', mode: 'full' })) {
        setIsStreamingScreen(true);
        return;
      }
    }
    try {
      const frameDataUrl = await captureActiveScreenFrame();
      if (!frameDataUrl) {
        setScreenError('No video frame available from screen share.');
        return;
      }
      await solveImageDataUrl(frameDataUrl, 'image/jpeg');
    } catch (err) {
      if (err instanceof Error && err.message === 'DISPLAY_CAPTURE_POLICY_BLOCKED') {
        setScreenError(
          'Browser screen sharing is restricted inside the embedded preview iframe. Use Paste Image (Ctrl/Cmd + V), Upload Image, or Open Full Tab.'
        );
      } else {
        setScreenError(
          err instanceof Error ? err.message : 'Screen capture was cancelled or denied.'
        );
      }
    }
  }, [abortActiveStream, captureActiveScreenFrame, solveImageDataUrl]);

  const handleSendFollowUp = useCallback(
    async (prompt: string) => {
      const trimmed = prompt.trim();
      if (!trimmed) return;

      const activeContext =
        activeTab === 'screen-solver' && screenSolution
          ? screenSolution
          : liveAnswer || screenSolution;

      const userMsg: FollowUpMessage = {
        id: `${Date.now()}-u`,
        role: 'user',
        content: trimmed,
        timestamp: formatTimestamp(),
      };
      const assistantMsgId = `${Date.now()}-a`;
      const placeholderAssistant: FollowUpMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        timestamp: formatTimestamp(),
      };

      const nextHistory = [...followUpMessages, userMsg];

      abortActiveStream();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setActiveTab('followup-chat');
      setFollowUpError(null);
      setFollowUpMessages([...nextHistory, placeholderAssistant]);
      setIsStreamingFollowUp(true);

      await streamSse({
        url: '/api/followup',
        body: {
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          activeContext,
          profile,
          model: profile.model,
        },
        signal: controller.signal,
        onChunk: (chunkText) => {
          setFollowUpMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId ? { ...m, content: m.content + chunkText } : m
            )
          );
        },
        onDone: () => {
          setIsStreamingFollowUp(false);
        },
        onError: (message) => {
          setFollowUpMessages((prev) =>
            prev.filter((m) => !(m.id === assistantMsgId && !m.content.trim()))
          );
          setFollowUpError(message);
          setIsStreamingFollowUp(false);
        },
      });
    },
    [abortActiveStream, activeTab, followUpMessages, liveAnswer, profile, screenSolution]
  );

  const handleGenerateMockQuestion = useCallback(
    async (category: string) => {
      setIsGeneratingMock(true);
      setAudioError(null);
      try {
        const previousQuestions = recentLinesRef.current
          .filter((l) => l.source === 'mock')
          .map((l) => l.text);

        const res = await fetch('/api/mock-question', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            profile,
            model: profile.model,
            category,
            previousQuestions,
          }),
        });

        const data = (await res.json()) as { question?: string; error?: string };
        if (!res.ok || !data.question) {
          setAudioError(data.error || 'Could not generate mock interview question.');
          return;
        }

        const line: TranscriptLine = {
          id: `${Date.now()}-mock`,
          text: data.question,
          timestamp: formatTimestamp(),
          createdAt: Date.now(),
          source: 'mock',
        };
        setTranscript((prev) => [...prev, line]);
      } catch (err) {
        setAudioError(err instanceof Error ? err.message : 'Failed to reach server.');
      } finally {
        setIsGeneratingMock(false);
      }
    },
    [profile, setAudioError]
  );

  // Sync native Mac Stealth opacity & native screenshot callbacks when running Standalone in Mac App
  useEffect(() => {
    if (!isNativeMacStealthApp()) return;
    postMacStealthCommand({ action: 'setOpacity', value: loadSavedOverlayOpacity() });
    const win = window as Window & {
      __onNativeMacScreenshot?: (dataUrl: string) => void;
      __onNativeMacScreenshotError?: (msg: string) => void;
      __onNativeMacScreenshotCancelled?: () => void;
      __onNativeMacOpenSettings?: () => void;
    };
    win.__onNativeMacScreenshot = async (rawDataUrl: string) => {
      if (!rawDataUrl) {
        setIsStreamingScreen(false);
        return;
      }
      const optimized = await downscaleImageDataUrl(rawDataUrl, 1600, 0.84);
      void solveImageDataUrl(optimized, 'image/jpeg');
    };
    win.__onNativeMacScreenshotError = (msg: string) => {
      setActiveTab('screen-solver');
      setIsStreamingScreen(false);
      setScreenError(msg || 'macOS screen capture failed.');
    };
    win.__onNativeMacScreenshotCancelled = () => {
      setIsStreamingScreen(false);
    };
    win.__onNativeMacOpenSettings = () => {
      setSettingsOpen(true);
    };
    return () => {
      delete win.__onNativeMacScreenshot;
      delete win.__onNativeMacScreenshotError;
      delete win.__onNativeMacScreenshotCancelled;
      delete win.__onNativeMacOpenSettings;
    };
  }, [solveImageDataUrl]);

  // Refs for latest remote command handlers
  const commandHandlersRef = useRef({
    triggerLiveAnswer,
    handleSolveScreen,
    handleSendFollowUp,
    solveImageDataUrl,
    abortActiveStream,
    toggleListening: () => {
      if (isListening) {
        stopListening();
      } else {
        void startListening(audioSource, {
          skipDisplayCapture: audioSource === 'screen-and-mic' && !hasActiveScreenShare,
          fallbackNotice:
            'Started Mic + Speaker from Stealth HUD. To capture Tab Audio with headphones, click Start Listening in the Chrome/Brave tab once.',
        });
      }
    },
    toggleAutoAnswer: () => {
      setAutoAnswerOnPause((prev) => !prev);
    },
  });
  useEffect(() => {
    commandHandlersRef.current = {
      triggerLiveAnswer,
      handleSolveScreen,
      handleSendFollowUp,
      solveImageDataUrl,
      abortActiveStream,
      toggleListening: () => {
        if (isListening) {
          stopListening();
        } else {
          void startListening(audioSource, {
            skipDisplayCapture: audioSource === 'screen-and-mic' && !hasActiveScreenShare,
            fallbackNotice:
              'Started Mic + Speaker from Stealth HUD. To capture Tab Audio with headphones, click Start Listening in the Chrome/Brave tab once.',
          });
        }
      },
      toggleAutoAnswer: () => {
        setAutoAnswerOnPause((prev) => !prev);
      },
    };
  }, [
    abortActiveStream,
    audioSource,
    handleSendFollowUp,
    handleSolveScreen,
    hasActiveScreenShare,
    isListening,
    solveImageDataUrl,
    startListening,
    stopListening,
    triggerLiveAnswer,
  ]);

  // Host SSE listener for Mac Stealth / Phone Companion commands & live viewer count
  useEffect(() => {
    const source = new EventSource(
      `/api/companion/${encodeURIComponent(sessionCode)}/stream?role=host`
    );

    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as {
          type?: string;
          viewerCount?: number;
          count?: number;
          command?: CompanionCommand;
        };

        if (data.type === 'connected' && typeof data.viewerCount === 'number') {
          setCompanionViewerCount(data.viewerCount);
        } else if (data.type === 'viewer-count' && typeof data.count === 'number') {
          setCompanionViewerCount(data.count);
        } else if (data.type === 'command' && data.command) {
          const cmd = data.command;
          if (cmd.type === 'answer-latest') {
            void commandHandlersRef.current.triggerLiveAnswer();
          } else if (cmd.type === 'solve-screen') {
            if (!postMacStealthCommand({ action: 'captureScreen', mode: 'full' })) {
              void commandHandlersRef.current.handleSolveScreen();
            }
          } else if (cmd.type === 'solve-image' && cmd.imageDataUrl) {
            void commandHandlersRef.current.solveImageDataUrl(cmd.imageDataUrl, 'image/jpeg');
          } else if (cmd.type === 'followup' && cmd.prompt) {
            void commandHandlersRef.current.handleSendFollowUp(cmd.prompt);
          } else if (cmd.type === 'toggle-listening') {
            commandHandlersRef.current.toggleListening();
          } else if (cmd.type === 'toggle-auto-answer') {
            commandHandlersRef.current.toggleAutoAnswer();
          } else if (cmd.type === 'stop-streaming') {
            commandHandlersRef.current.abortActiveStream();
          } else if (cmd.type === 'select-line' && cmd.lineId) {
            const found = recentLinesRef.current.find((l) => l.id === cmd.lineId);
            if (found) {
              void commandHandlersRef.current.triggerLiveAnswer(found);
            }
          }
        }
      } catch {
        // ignore
      }
    };

    return () => {
      source.close();
    };
  }, [sessionCode]);

  const isThinking = isStreamingLive || isStreamingScreen || isStreamingFollowUp;
  const status: CopilotStatus = isThinking
    ? 'thinking'
    : isListening
      ? 'listening'
      : 'idle';

  // Push live state to synced Mac Stealth / Phone Companion viewers (leading-edge immediate push to avoid background-tab throttling)
  useEffect(() => {
    if (companionViewerCount === 0) return;

    const pushStateNow = () => {
      lastCompanionPushAtRef.current = Date.now();
      const payload: CompanionStatePayload = {
        status,
        activeTab,
        transcript: transcript.slice(-15),
        interimText,
        liveAnswer,
        liveQuestionLabel,
        isStreamingLive,
        screenSolution,
        isStreamingScreen,
        followUpMessages: followUpMessages.slice(-10),
        isStreamingFollowUp,
        isListening,
        autoAnswerOnPause,
        audioSource,
        hasTabAudioTrack,
        audioError,
        profile,
        updatedAt: Date.now(),
      };

      void fetch(`/api/companion/${encodeURIComponent(sessionCode)}/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
      }).catch(() => undefined);
    };

    const elapsed = Date.now() - lastCompanionPushAtRef.current;
    const minGap = isThinking ? 85 : 0;

    if (elapsed >= minGap) {
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      pushStateNow();
    } else if (syncTimerRef.current === null) {
      syncTimerRef.current = window.setTimeout(() => {
        syncTimerRef.current = null;
        pushStateNow();
      }, minGap - elapsed);
    }
  }, [
    activeTab,
    audioError,
    audioSource,
    autoAnswerOnPause,
    companionViewerCount,
    followUpMessages,
    hasTabAudioTrack,
    interimText,
    isListening,
    isStreamingFollowUp,
    isStreamingLive,
    isStreamingScreen,
    isThinking,
    liveAnswer,
    liveQuestionLabel,
    profile,
    screenSolution,
    sessionCode,
    status,
    transcript,
  ]);

  useEffect(() => {
    return () => {
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
      }
    };
  }, []);

  // Smart Turn Auto-Answer: works for manual/mock questions even when mic is off, and smartly filters live audio filler/candidate turns
  useEffect(() => {
    if (!autoAnswerOnPause || transcript.length === 0) return;
    const latest = transcript[transcript.length - 1];
    if (!latest || latest.id === lastAutoAnsweredIdRef.current) return;
    if (isStreamingLive || isStreamingScreen || isStreamingFollowUp) return;

    const isExplicitUserQuestion = latest.source === 'manual' || latest.source === 'mock';
    if (!isExplicitUserQuestion) {
      if (!isListening) return;
      const looksLikeQuestion = latest.text.trim().endsWith('?');
      if (isFillerTranscript(latest.text)) {
        lastAutoAnsweredIdRef.current = latest.id;
        return;
      }
      if (hasTabAudioTrack && latest.source === 'mic' && !looksLikeQuestion) {
        lastAutoAnsweredIdRef.current = latest.id;
        return;
      }
    }

    lastAutoAnsweredIdRef.current = latest.id;
    void triggerLiveAnswer(latest);
  }, [
    autoAnswerOnPause,
    hasTabAudioTrack,
    isListening,
    isStreamingFollowUp,
    isStreamingLive,
    isStreamingScreen,
    transcript,
    triggerLiveAnswer,
  ]);

  // Global keyboard shortcuts: Ctrl/Cmd+Enter, Ctrl/Cmd+Shift+S, Ctrl/Cmd+Shift+X (Select & Analyze), and Ctrl/Cmd+\ (Panic Hide)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;

      if (e.key === 'Enter') {
        if (recentLinesRef.current.length > 0 && !isStreamingLive) {
          e.preventDefault();
          void triggerLiveAnswer();
        }
      } else if (e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSolveScreen();
      } else if (e.shiftKey && e.key.toLowerCase() === 'x') {
        e.preventDefault();
        if (!postMacStealthCommand({ action: 'captureScreen', mode: 'region' })) {
          void handleSolveScreen();
        }
      } else if (e.key === '\\') {
        e.preventDefault();
        setDiscreetMode((prev) => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSolveScreen, isStreamingLive, triggerLiveAnswer]);

  // Global clipboard image paste (Ctrl/Cmd + V)
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;

      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (!file) continue;
          e.preventDefault();
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === 'string') {
              void solveImageDataUrl(reader.result, item.type || 'image/png');
            }
          };
          reader.readAsDataURL(file);
          break;
        }
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [solveImageDataUrl]);

  const handleToggleListening = () => {
    if (isListening) {
      stopListening();
    } else {
      void startListening(audioSource);
    }
  };

  const handleChangeAudioSource = (nextMode: AudioSourceMode) => {
    setAudioSource(nextMode);
    if (isListening) {
      void startListening(nextMode);
    }
  };

  const handleChangeMicId = (nextMicId: string) => {
    setSelectedMicId(nextMicId);
    try {
      window.localStorage.setItem('copilot_selected_mic_id', nextMicId);
    } catch {
      // ignore
    }
    if (isListening) {
      void startListening(audioSource, { selectedMicIdOverride: nextMicId });
    }
  };

  // Discreet Panic Hide Screen (masks Copilot AI as a neutral Scratchpad while keeping Phone Companion & Audio live)
  if (discreetMode) {
    return (
      <div className="flex h-screen flex-col bg-[#090d16] text-slate-200 p-6">
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col rounded-2xl border border-white/10 bg-[#111827]/70 p-6">
          <div className="mb-4 flex items-center justify-between border-b border-white/[0.08] pb-3">
            <h1 className="text-sm font-semibold text-slate-200">Meeting Scratchpad</h1>
            <button
              type="button"
              onClick={() => setDiscreetMode(false)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-xs font-medium text-slate-400 hover:text-white"
            >
              <Eye className="h-3.5 w-3.5" />
              <span>Restore (Ctrl+\)</span>
            </button>
          </div>
          <textarea
            value={scratchpadText}
            onChange={(e) => setScratchpadText(e.target.value)}
            className="thin-scrollbar flex-1 resize-none bg-transparent text-sm leading-relaxed text-slate-200 focus:outline-none"
          />
        </div>
      </div>
    );
  }

  const pipContent = renderPiP(
    <FloatingHud
      isListening={isListening}
      audioLevel={audioLevel}
      activeTab={activeTab}
      onChangeTab={setActiveTab}
      transcript={transcript}
      interimText={interimText}
      liveAnswer={liveAnswer}
      isStreamingLive={isStreamingLive}
      screenSolution={screenSolution}
      isStreamingScreen={isStreamingScreen}
      followUpMessages={followUpMessages}
      isStreamingFollowUp={isStreamingFollowUp}
      autoAnswerOnPause={autoAnswerOnPause}
      audioError={audioError}
      onDismissAudioError={() => setAudioError(null)}
      onToggleListening={handleToggleListening}
      onToggleAutoAnswer={() => setAutoAnswerOnPause((prev) => !prev)}
      onAnswerLatest={() => void triggerLiveAnswer()}
      onSelectLineToAnswer={(line) => void triggerLiveAnswer(line)}
      onSolveScreen={() => void handleSolveScreen()}
      onSendFollowUp={(prompt) => void handleSendFollowUp(prompt)}
      onStopStreaming={abortActiveStream}
    />
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#090d16] text-slate-100">
      {pipContent}

      <TopControlBar
        status={status}
        isListening={isListening}
        audioLevel={audioLevel}
        onToggleListening={handleToggleListening}
        onSolveScreen={() => void handleSolveScreen()}
        onOpenCompanion={() => setCompanionModalOpen(true)}
        companionViewerCount={companionViewerCount}
        onOpenSettings={() => setSettingsOpen(true)}
        isThinking={isThinking}
      />

      {apiMissingKeyWarning && (
        <div className="border-b border-amber-400/20 bg-amber-500/10 px-6 py-2 text-center text-xs text-amber-200">
          Gemini API key not detected in environment secrets. Add <code className="font-mono">GEMINI_API_KEY</code> in Settings &gt; Secrets to enable live AI responses.
        </div>
      )}

      {/* Main 2-Column Split Workspace (~36% / ~64% on desktop) */}
      <main className="mx-auto flex w-full max-w-[1480px] flex-1 flex-col gap-4 overflow-y-auto p-4 sm:p-5 lg:flex-row lg:overflow-hidden">
        <div className="w-full lg:h-full lg:w-[36%] lg:min-w-[330px]">
          <TranscriptPane
            audioSource={audioSource}
            onChangeAudioSource={handleChangeAudioSource}
            audioInputs={audioInputs}
            selectedMicId={selectedMicId}
            onChangeMicId={handleChangeMicId}
            micLevel={micLevel}
            systemAudioLevel={systemAudioLevel}
            displayCaptureBlocked={displayCaptureBlocked}
            onOpenCompanion={() => setCompanionModalOpen(true)}
            transcript={transcript}
            selectedLineId={selectedLineId}
            onSelectLineToAnswer={(line) => void triggerLiveAnswer(line)}
            interimText={interimText}
            autoAnswerOnPause={autoAnswerOnPause}
            onToggleAutoAnswer={() => setAutoAnswerOnPause((prev) => !prev)}
            onClearTranscript={() => {
              setTranscript([]);
              setSelectedLineId(null);
              lastAutoAnsweredIdRef.current = null;
            }}
            isListening={isListening}
            sessionSeconds={sessionSeconds}
            hasActiveScreenShare={hasActiveScreenShare}
            hasTabAudioTrack={hasTabAudioTrack}
            onRetrySystemAudio={retrySystemAudio}
            transcribingChunk={transcribingChunk}
            audioError={audioError}
            onDismissAudioError={() => setAudioError(null)}
            mockMode={mockMode}
            onToggleMockMode={() => setMockMode((prev) => !prev)}
            onAddManualLine={(text, source) => {
              const now = Date.now();
              const line: TranscriptLine = {
                id: `${now}-${source}`,
                text,
                timestamp: formatTimestamp(new Date(now)),
                createdAt: now,
                source,
              };
              const nextLines = [...recentLinesRef.current, line];
              recentLinesRef.current = nextLines;
              setTranscript(nextLines);
              lastAutoAnsweredIdRef.current = line.id;
              void triggerLiveAnswer(line);
            }}
            onGenerateMockQuestion={handleGenerateMockQuestion}
            isGeneratingMock={isGeneratingMock}
          />
        </div>

        <div className="w-full flex-1 lg:h-full lg:w-[64%]">
          <AssistantPane
            activeTab={activeTab}
            onChangeTab={setActiveTab}
            liveAnswer={liveAnswer}
            liveQuestionLabel={liveQuestionLabel}
            isStreamingLive={isStreamingLive}
            liveError={liveError}
            screenImageDataUrl={screenImageDataUrl}
            screenSolution={screenSolution}
            isStreamingScreen={isStreamingScreen}
            screenError={screenError}
            onCaptureScreen={() => void handleSolveScreen()}
            onUploadScreenImage={(dataUrl, mimeType) =>
              void solveImageDataUrl(dataUrl, mimeType)
            }
            onClearScreenImage={() => {
              setScreenImageDataUrl(null);
              setScreenSolution('');
              setScreenError(null);
            }}
            displayCaptureBlocked={displayCaptureBlocked}
            followUpMessages={followUpMessages}
            isStreamingFollowUp={isStreamingFollowUp}
            followUpError={followUpError}
            onSendFollowUp={(prompt) => void handleSendFollowUp(prompt)}
            onClearFollowUp={() => {
              setFollowUpMessages([]);
              setFollowUpError(null);
            }}
            onStopStreaming={abortActiveStream}
            activeStyle={profile.answerStyle}
            onChangeStyle={(style) => setProfile((prev) => ({ ...prev, answerStyle: style }))}
            activeLanguage={profile.language}
            onChangeLanguage={(language) => setProfile((prev) => ({ ...prev, language }))}
          />
        </div>
      </main>

      <CompanionModal
        isOpen={companionModalOpen}
        onClose={() => setCompanionModalOpen(false)}
        sessionCode={sessionCode}
        viewerCount={companionViewerCount}
        isPiPSupported={isPiPSupported}
        isPiPOpen={isPiPOpen}
        onTogglePiP={() => void openPiP()}
        onActivateDiscreetMode={() => setDiscreetMode(true)}
      />

      <SettingsDrawer
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        profile={profile}
        onUpdateProfile={setProfile}
      />
    </div>
  );
}
