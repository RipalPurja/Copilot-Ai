import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Copy,
  Crop,
  Download,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  Zap,
} from 'lucide-react';
import type {
  AnswerStyle,
  CompanionCommand,
  CompanionStatePayload,
  FollowUpMessage,
  SpokenLanguage,
  TranscriptLine,
  UserProfile,
  WorkspaceTab,
} from '../types/copilot';
import { formatTimestamp, isFillerTranscript, useAudioCopilot } from '../hooks/useAudioCopilot';
import {
  downscaleImageDataUrl,
  isNativeMacStealthApp,
  loadSavedOverlayOpacity,
  postMacStealthCommand,
  saveOverlayOpacity,
} from '../lib/macBridge';
import { streamSse } from '../lib/sse';
import { loadUserProfile, saveUserProfile } from '../lib/storage';
import { MarkdownRenderer } from './MarkdownRenderer';
import { SettingsDrawer } from './SettingsDrawer';

interface CompanionViewerProps {
  sessionCode: string;
}

type FontScale = 'sm' | 'md' | 'lg';

const QUICK_CHIPS = [
  {
    label: 'Desi Mode',
    prompt:
      'Rewrite this in 1-2 short, warm, natural Indian-conversational spoken paragraphs (Desi Mode, no bullet points)—simple, confident phrasing ready to say aloud smoothly.',
  },
  {
    label: 'Shorter',
    prompt:
      'Condense this into 1 short, smooth spoken paragraph (40-55 words, strictly no bullet points) that still covers all key points clearly.',
  },
];

const QUICK_STYLES: AnswerStyle[] = [
  'Concise Bullets',
  'Natural Spoken',
  'STAR Method',
  'Deep Technical',
  'Glance Diagram',
];

const QUICK_LANGUAGES: SpokenLanguage[] = [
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
  'Multilingual',
  'Auto-Detect (52+ Languages)',
];

export function CompanionViewer({ sessionCode: initialCode }: CompanionViewerProps) {
  const isMacStealth = isNativeMacStealthApp();
  const [activeCode, setActiveCode] = useState(initialCode);
  const [codeDraft, setCodeDraft] = useState(initialCode);
  const [connected, setConnected] = useState(false);
  const [state, setState] = useState<CompanionStatePayload | null>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('live-answer');
  const [promptInput, setPromptInput] = useState('');
  const [manualQuestion, setManualQuestion] = useState('');
  const [showOptions, setShowOptions] = useState(false);
  const [showTranscript, setShowTranscript] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [fontScale, setFontScale] = useState<FontScale>('md');
  const [opacity, setOpacity] = useState<number>(() => loadSavedOverlayOpacity());
  const [copied, setCopied] = useState(false);
  const [apiMissingKeyWarning, setApiMissingKeyWarning] = useState(false);
  const [isGeneratingMock, setIsGeneratingMock] = useState(false);

  const [localScreenSolution, setLocalScreenSolution] = useState('');
  const [localScreenStreaming, setLocalScreenStreaming] = useState(false);
  const [localScreenError, setLocalScreenError] = useState<string | null>(null);
  const [localScreenPreview, setLocalScreenPreview] = useState<string | null>(null);

  const [localTranscript, setLocalTranscript] = useState<TranscriptLine[]>([]);
  const [selectedLocalLineId, setSelectedLocalLineId] = useState<string | null>(null);
  const [localLiveAnswer, setLocalLiveAnswer] = useState('');
  const [localLiveQuestion, setLocalLiveQuestion] = useState('');
  const [isStreamingLocalLive, setIsStreamingLocalLive] = useState(false);
  const [localLiveError, setLocalLiveError] = useState<string | null>(null);
  const [localAutoAnswer, setLocalAutoAnswer] = useState(false);
  const [localFollowUpMessages, setLocalFollowUpMessages] = useState<FollowUpMessage[]>([]);
  const [isStreamingLocalFollowUp, setIsStreamingLocalFollowUp] = useState(false);
  const [localFollowUpError, setLocalFollowUpError] = useState<string | null>(null);
  const [startingListen, setStartingListen] = useState(false);
  const [preferredEngine, setPreferredEngine] = useState<'host' | 'local'>(() =>
    isMacStealth ? 'local' : 'host'
  );
  const [syncedProfile, setSyncedProfile] = useState<UserProfile>(() => loadUserProfile());
  const [selectedMicId, setSelectedMicId] = useState<string>(() => {
    try {
      return window.localStorage.getItem('copilot_selected_mic_id') || '';
    } catch {
      return '';
    }
  });

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const transcriptListRef = useRef<HTMLDivElement | null>(null);
  const imageUploadRef = useRef<HTMLInputElement | null>(null);
  const solveAbortRef = useRef<AbortController | null>(null);
  const liveAbortRef = useRef<AbortController | null>(null);
  const followUpAbortRef = useRef<AbortController | null>(null);
  const nativeCaptureTimerRef = useRef<number | null>(null);
  const localLinesRef = useRef<TranscriptLine[]>([]);
  const lastLocalAutoIdRef = useRef<string | null>(null);
  const remoteFallbackTimerRef = useRef<number | null>(null);
  const hostIsListeningRef = useRef(false);
  const localScreenStreamingRef = useRef(false);
  const lastHostTabRef = useRef<WorkspaceTab | null>(null);
  const localProfileEditedRef = useRef(false);

  const profileRef = useRef<UserProfile>(syncedProfile);
  useEffect(() => {
    profileRef.current = syncedProfile;
  }, [syncedProfile]);

  const handleUpdateProfile = useCallback((next: UserProfile) => {
    localProfileEditedRef.current = true;
    setSyncedProfile(next);
    profileRef.current = next;
    saveUserProfile(next);
  }, []);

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

  const clearNativeCaptureTimer = useCallback(() => {
    if (nativeCaptureTimerRef.current !== null) {
      window.clearTimeout(nativeCaptureTimerRef.current);
      nativeCaptureTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    localScreenStreamingRef.current = localScreenStreaming;
  }, [localScreenStreaming]);

  useEffect(() => {
    localLinesRef.current = localTranscript;
  }, [localTranscript]);

  const handleLocalFinalizeLine = useCallback((line: TranscriptLine) => {
    setLocalTranscript((prev) => [...prev, line].sort((a, b) => a.createdAt - b.createdAt));
  }, []);

  const localAudio = useAudioCopilot({
    audioSource: 'mic',
    language: syncedProfile.language,
    selectedMicId,
    onFinalizeLine: handleLocalFinalizeLine,
    recentLinesRef: localLinesRef,
  });

  const handleSelectMic = (nextMicId: string) => {
    setSelectedMicId(nextMicId);
    try {
      window.localStorage.setItem('copilot_selected_mic_id', nextMicId);
    } catch {
      // ignore
    }
    if (localAudio.isListening) {
      void localAudio.startListening('mic', { selectedMicIdOverride: nextMicId });
    }
  };

  useEffect(() => {
    hostIsListeningRef.current = Boolean(state?.isListening);
    if (state?.isListening && remoteFallbackTimerRef.current !== null) {
      window.clearTimeout(remoteFallbackTimerRef.current);
      remoteFallbackTimerRef.current = null;
      setStartingListen(false);
    }
    if ((state?.isListening || state?.isStreamingLive) && !localAudio.isListening) {
      setPreferredEngine('host');
    }
  }, [localAudio.isListening, state?.isListening, state?.isStreamingLive]);

  useEffect(() => {
    postMacStealthCommand({ action: 'setOpacity', value: opacity });
    postMacStealthCommand({ action: 'setSessionCode', code: activeCode });
  }, [activeCode, opacity]);

  useEffect(() => {
    setConnected(false);
    lastHostTabRef.current = null;
    const source = new EventSource(
      `/api/companion/${encodeURIComponent(activeCode)}/stream?role=viewer`
    );

    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);

    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as {
          type?: string;
          payload?: CompanionStatePayload;
        };
        if (data.type === 'connected') {
          setConnected(true);
        } else if (data.type === 'state' && data.payload) {
          setState(data.payload);
          if (data.payload.profile && !localProfileEditedRef.current) {
            const hasLocalSaved = Boolean(
              profileRef.current.resumeText.trim() ||
                profileRef.current.targetRole.trim() ||
                profileRef.current.customInstructions.trim()
            );
            const hostHasProfile = Boolean(
              data.payload.profile.resumeText.trim() ||
                data.payload.profile.targetRole.trim() ||
                data.payload.profile.customInstructions.trim()
            );
            if (!isMacStealth || !hasLocalSaved || hostHasProfile) {
              setSyncedProfile(data.payload.profile);
              profileRef.current = data.payload.profile;
              saveUserProfile(data.payload.profile);
            }
          }
          if (
            !localScreenStreamingRef.current &&
            !isMacStealth &&
            data.payload.activeTab !== lastHostTabRef.current
          ) {
            lastHostTabRef.current = data.payload.activeTab;
            setActiveTab(data.payload.activeTab);
          }
        }
      } catch {
        // ignore parse error
      }
    };

    return () => {
      source.close();
    };
  }, [activeCode, isMacStealth]);

  const solveImageDirectly = useCallback(
    async (rawDataUrl: string, mimeType = 'image/jpeg') => {
      clearNativeCaptureTimer();
      liveAbortRef.current?.abort();
      followUpAbortRef.current?.abort();
      solveAbortRef.current?.abort();
      setIsStreamingLocalLive(false);
      setIsStreamingLocalFollowUp(false);

      const controller = new AbortController();
      solveAbortRef.current = controller;

      setPreferredEngine('local');
      setActiveTab('screen-solver');
      setLocalScreenError(null);
      setLocalScreenSolution('');
      setLocalScreenStreaming(true);

      const optimized = await downscaleImageDataUrl(rawDataUrl, 1024, 0.72);
      setLocalScreenPreview(optimized);

      const activeProfile = profileRef.current;
      await streamSse({
        url: '/api/solve-screen',
        body: {
          imageBase64: optimized,
          mimeType: mimeType || 'image/jpeg',
          profile: activeProfile,
          model: activeProfile.model,
        },
        signal: controller.signal,
        onChunk: (chunkText) => {
          setLocalScreenSolution((prev) => prev + chunkText);
        },
        onDone: () => {
          setLocalScreenStreaming(false);
        },
        onError: (msg) => {
          setLocalScreenError(msg);
          setLocalScreenStreaming(false);
        },
      });
    },
    [clearNativeCaptureTimer]
  );

  useEffect(() => {
    const win = window as Window & {
      __onNativeMacScreenshot?: (dataUrl: string) => void;
      __onNativeMacScreenshotError?: (msg: string) => void;
      __onNativeMacScreenshotCancelled?: () => void;
      __onNativeMacOpenSettings?: () => void;
    };
    win.__onNativeMacScreenshot = (rawDataUrl: string) => {
      clearNativeCaptureTimer();
      if (!rawDataUrl) {
        setLocalScreenStreaming(false);
        return;
      }
      void solveImageDirectly(rawDataUrl, 'image/jpeg');
    };
    win.__onNativeMacScreenshotError = (msg: string) => {
      clearNativeCaptureTimer();
      setActiveTab('screen-solver');
      setLocalScreenStreaming(false);
      setLocalScreenError(msg || 'Screen capture failed. Check Screen Recording permission.');
    };
    win.__onNativeMacScreenshotCancelled = () => {
      clearNativeCaptureTimer();
      setLocalScreenStreaming(false);
    };
    win.__onNativeMacOpenSettings = () => {
      setSettingsOpen(true);
    };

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
              void solveImageDirectly(reader.result, item.type || 'image/png');
            }
          };
          reader.readAsDataURL(file);
          break;
        }
      }
    };
    window.addEventListener('paste', handlePaste);

    return () => {
      delete win.__onNativeMacScreenshot;
      delete win.__onNativeMacScreenshotError;
      delete win.__onNativeMacScreenshotCancelled;
      delete win.__onNativeMacOpenSettings;
      window.removeEventListener('paste', handlePaste);
    };
  }, [clearNativeCaptureTimer, solveImageDirectly]);

  const sendCommand = useCallback(
    async (cmd: Omit<CompanionCommand, 'id'>): Promise<{ hostCount?: number } | null> => {
      try {
        const res = await fetch(`/api/companion/${encodeURIComponent(activeCode)}/command`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...cmd,
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          }),
        });
        if (!res.ok) return null;
        return (await res.json().catch(() => ({}))) as { hostCount?: number };
      } catch {
        return null;
      }
    },
    [activeCode]
  );

  const triggerLocalLiveAnswer = useCallback(
    async (
      clickedLine?: TranscriptLine,
      linesOverride?: TranscriptLine[],
      bypassCache = false
    ) => {
      const current = linesOverride ?? localLinesRef.current;
      const targetLine = clickedLine ?? current.slice(-1)[0];
      const targetQuestion = targetLine?.text?.trim() ?? '';
      if (!targetQuestion) return;

      clearNativeCaptureTimer();
      liveAbortRef.current?.abort();
      solveAbortRef.current?.abort();
      followUpAbortRef.current?.abort();
      setLocalScreenStreaming(false);
      setIsStreamingLocalFollowUp(false);

      const controller = new AbortController();
      liveAbortRef.current = controller;

      const latestProfile = profileRef.current;

      setPreferredEngine('local');
      setActiveTab('live-answer');
      setSelectedLocalLineId(targetLine?.id ?? null);
      setLocalLiveQuestion(targetQuestion);
      setLocalLiveAnswer('');
      setLocalLiveError(null);
      setIsStreamingLocalLive(true);

      let receivedAny = false;
      await streamSse({
        url: '/api/answer',
        body: {
          transcript: targetLine ? [targetLine] : [],
          clickedQuestion: targetQuestion,
          profile: latestProfile,
          style: latestProfile.answerStyle,
          model: latestProfile.model,
          mockMode: false,
          bypassCache,
        },
        signal: controller.signal,
        onChunk: (chunkText) => {
          if (chunkText) receivedAny = true;
          setLocalLiveAnswer((prev) => prev + chunkText);
        },
        onDone: () => {
          setIsStreamingLocalLive(false);
          if (!receivedAny) {
            setLocalLiveError('No answer text was received from AI. Tap Answer to retry.');
          }
        },
        onError: (msg) => {
          setLocalLiveError(msg);
          setIsStreamingLocalLive(false);
        },
      });
    },
    [clearNativeCaptureTimer]
  );

  useEffect(() => {
    if (!localAutoAnswer || !localAudio.isListening || localTranscript.length === 0) return;
    const latest = localTranscript[localTranscript.length - 1];
    if (!latest || latest.id === lastLocalAutoIdRef.current) return;
    if (isStreamingLocalLive || localScreenStreaming || isStreamingLocalFollowUp) return;

    const looksLikeQuestion = latest.text.trim().endsWith('?');
    if (isFillerTranscript(latest.text)) {
      lastLocalAutoIdRef.current = latest.id;
      return;
    }

    if (localAudio.hasTabAudioTrack && latest.source === 'mic' && !looksLikeQuestion) {
      lastLocalAutoIdRef.current = latest.id;
      return;
    }

    lastLocalAutoIdRef.current = latest.id;
    void triggerLocalLiveAnswer(latest);
  }, [
    isStreamingLocalFollowUp,
    isStreamingLocalLive,
    localAudio.hasTabAudioTrack,
    localAudio.isListening,
    localAutoAnswer,
    localScreenStreaming,
    localTranscript,
    triggerLocalLiveAnswer,
  ]);

  useEffect(() => {
    return () => {
      if (remoteFallbackTimerRef.current !== null) {
        window.clearTimeout(remoteFallbackTimerRef.current);
      }
      clearNativeCaptureTimer();
      liveAbortRef.current?.abort();
      followUpAbortRef.current?.abort();
      solveAbortRef.current?.abort();
    };
  }, [clearNativeCaptureTimer]);

  const handleToggleListen = async () => {
    if (remoteFallbackTimerRef.current !== null) {
      window.clearTimeout(remoteFallbackTimerRef.current);
      remoteFallbackTimerRef.current = null;
    }

    if (localAudio.isListening) {
      localAudio.stopListening();
      setStartingListen(false);
      return;
    }

    if (state?.isListening) {
      void sendCommand({ type: 'toggle-listening' });
      return;
    }

    setStartingListen(true);
    setLocalLiveError(null);
    localAudio.setAudioError(null);

    if (isMacStealth || !connected || !state) {
      setPreferredEngine('local');
      await localAudio.startListening('mic');
      setStartingListen(false);
      return;
    }

    const result = await sendCommand({ type: 'toggle-listening' });
    if (!result || !result.hostCount) {
      setPreferredEngine('local');
      await localAudio.startListening('mic');
      setStartingListen(false);
      return;
    }

    remoteFallbackTimerRef.current = window.setTimeout(() => {
      remoteFallbackTimerRef.current = null;
      if (!hostIsListeningRef.current) {
        setPreferredEngine('local');
        void localAudio.startListening('mic').finally(() => {
          setStartingListen(false);
        });
      } else {
        setStartingListen(false);
      }
    }, 950);
  };

  const handleLocalFollowUp = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed) return;

    clearNativeCaptureTimer();
    liveAbortRef.current?.abort();
    solveAbortRef.current?.abort();
    setIsStreamingLocalLive(false);
    setLocalScreenStreaming(false);

    const activeCtx =
      activeTab === 'screen-solver' && (localScreenSolution || state?.screenSolution)
        ? localScreenSolution || state?.screenSolution || ''
        : localLiveAnswer || state?.liveAnswer || localScreenSolution || '';

    const userMsg: FollowUpMessage = {
      id: `${Date.now()}-u`,
      role: 'user',
      content: trimmed,
      timestamp: formatTimestamp(),
    };
    const assistantMsgId = `${Date.now()}-a`;
    const placeholder: FollowUpMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      timestamp: formatTimestamp(),
    };

    const nextHistory = [...localFollowUpMessages, userMsg];
    followUpAbortRef.current?.abort();
    const controller = new AbortController();
    followUpAbortRef.current = controller;

    const latestProfile = profileRef.current;

    setPreferredEngine('local');
    setActiveTab('followup-chat');
    setLocalFollowUpError(null);
    setLocalFollowUpMessages([...nextHistory, placeholder]);
    setIsStreamingLocalFollowUp(true);

    await streamSse({
      url: '/api/followup',
      body: {
        messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
        activeContext: activeCtx,
        profile: latestProfile,
        model: latestProfile.model,
      },
      signal: controller.signal,
      onChunk: (chunkText) => {
        setLocalFollowUpMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId ? { ...m, content: m.content + chunkText } : m
          )
        );
      },
      onDone: () => {
        setIsStreamingLocalFollowUp(false);
      },
      onError: (msg) => {
        setLocalFollowUpMessages((prev) =>
          prev.filter((m) => !(m.id === assistantMsgId && !m.content.trim()))
        );
        setLocalFollowUpError(msg);
        setIsStreamingLocalFollowUp(false);
      },
    });
  };

  const handleStopStreaming = () => {
    clearNativeCaptureTimer();
    liveAbortRef.current?.abort();
    solveAbortRef.current?.abort();
    followUpAbortRef.current?.abort();
    setIsStreamingLocalLive(false);
    setLocalScreenStreaming(false);
    setIsStreamingLocalFollowUp(false);
    setLocalFollowUpMessages((prev) =>
      prev.filter((m) => !(m.role === 'assistant' && !m.content.trim()))
    );
    if (!usingLocalMode && (state?.isStreamingLive || state?.isStreamingScreen || state?.isStreamingFollowUp)) {
      void sendCommand({ type: 'stop-streaming' });
    }
  };

  const handleOpacityChange = (next: number) => {
    const clamped = Math.max(0.35, Math.min(1, next));
    setOpacity(clamped);
    saveOverlayOpacity(clamped);
    postMacStealthCommand({ action: 'setOpacity', value: clamped });
  };

  const handleSolveAction = useCallback(
    (mode: 'full' | 'region') => {
      setPreferredEngine('local');
      setActiveTab('screen-solver');
      setLocalScreenError(null);
      clearNativeCaptureTimer();
      const handledByMac = postMacStealthCommand({ action: 'captureScreen', mode });
      if (handledByMac) {
        setLocalScreenStreaming(true);
        setLocalScreenSolution('');
        nativeCaptureTimerRef.current = window.setTimeout(() => {
          nativeCaptureTimerRef.current = null;
          setLocalScreenStreaming(false);
          setLocalScreenError(
            'Screen capture timed out or was cancelled. Tap Solve again or check macOS Screen Recording permission.'
          );
        }, 28000);
      } else {
        void sendCommand({ type: 'solve-screen' });
      }
    },
    [clearNativeCaptureTimer, sendCommand]
  );

  const handleImageFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        void solveImageDirectly(reader.result, file.type || 'image/png');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleManualQuestionSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = manualQuestion.trim();
    if (!cleaned) return;
    const now = Date.now();
    const line: TranscriptLine = {
      id: `${now}-manual`,
      text: cleaned,
      timestamp: formatTimestamp(new Date(now)),
      createdAt: now,
      source: 'manual',
    };
    const nextLines = [...localLinesRef.current, line];
    setLocalTranscript(nextLines);
    localLinesRef.current = nextLines;
    lastLocalAutoIdRef.current = line.id;
    setManualQuestion('');
    setShowTranscript(false);
    void triggerLocalLiveAnswer(line, nextLines);
  };

  const handleGenerateMockQuestion = async () => {
    if (isGeneratingMock) return;
    setIsGeneratingMock(true);
    setLocalLiveError(null);
    try {
      const previousQuestions = localLinesRef.current
        .filter((l) => l.source === 'mock')
        .map((l) => l.text);

      const res = await fetch('/api/mock-question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile: profileRef.current,
          model: profileRef.current.model,
          category: 'Mixed (Technical + Behavioral)',
          previousQuestions,
        }),
      });
      const data = (await res.json()) as { question?: string; error?: string };
      if (!res.ok || !data.question) {
        setLocalLiveError(data.error || 'Could not generate practice question.');
        return;
      }
      const now = Date.now();
      const line: TranscriptLine = {
        id: `${now}-mock`,
        text: data.question,
        timestamp: formatTimestamp(new Date(now)),
        createdAt: now,
        source: 'mock',
      };
      const nextLines = [...localLinesRef.current, line];
      setLocalTranscript(nextLines);
      localLinesRef.current = nextLines;
      lastLocalAutoIdRef.current = line.id;
      void triggerLocalLiveAnswer(line, nextLines);
    } catch (err) {
      setLocalLiveError(err instanceof Error ? err.message : 'Failed to generate question.');
    } finally {
      setIsGeneratingMock(false);
    }
  };

  const usingLocalMode = localAudio.isListening || preferredEngine === 'local' || !state;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === ',') {
        e.preventDefault();
        setSettingsOpen((prev) => !prev);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'x') {
        e.preventDefault();
        handleSolveAction(isMacStealth ? 'region' : 'full');
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSolveAction('full');
      } else if (mod && e.key === 'Enter') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
          e.preventDefault();
          if (usingLocalMode) {
            void triggerLocalLiveAnswer();
          } else {
            void sendCommand({ type: 'answer-latest' });
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSolveAction, isMacStealth, sendCommand, triggerLocalLiveAnswer, usingLocalMode]);

  const activeScreenText =
    isMacStealth || usingLocalMode
      ? localScreenSolution
      : localScreenSolution || state?.screenSolution || '';
  const isScreenBusy =
    isMacStealth || usingLocalMode
      ? localScreenStreaming
      : localScreenStreaming || Boolean(state?.isStreamingScreen);
  const isEffectiveListening = usingLocalMode
    ? localAudio.isListening
    : localAudio.isListening || Boolean(state?.isListening);
  const effectiveTranscript = usingLocalMode ? localTranscript : (state?.transcript ?? []);
  const effectiveInterim = usingLocalMode
    ? localAudio.interimText
    : localAudio.isListening
      ? localAudio.interimText
      : (state?.interimText ?? '');
  const effectiveLiveAnswer = usingLocalMode ? localLiveAnswer : (state?.liveAnswer ?? '');
  const effectiveLiveQuestion = usingLocalMode
    ? localLiveQuestion
    : (state?.liveQuestionLabel ?? '');
  const effectiveIsStreamingLive = usingLocalMode
    ? isStreamingLocalLive
    : Boolean(state?.isStreamingLive);
  const effectiveFollowUps = usingLocalMode
    ? localFollowUpMessages
    : (state?.followUpMessages ?? []);
  const effectiveIsStreamingFollowUp = usingLocalMode
    ? isStreamingLocalFollowUp
    : Boolean(state?.isStreamingFollowUp);
  const effectiveAutoAnswer = usingLocalMode ? localAutoAnswer : state?.autoAnswerOnPause !== false;
  const effectiveAudioError = usingLocalMode
    ? localAudio.audioError || localLiveError || null
    : localAudio.audioError || localLiveError || state?.audioError || null;

  const isAnyStreaming = usingLocalMode
    ? isStreamingLocalLive || localScreenStreaming || isStreamingLocalFollowUp
    : Boolean(state?.isStreamingLive || state?.isStreamingScreen || state?.isStreamingFollowUp);

  const handleFollowUpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = promptInput.trim();
    if (!trimmed || isAnyStreaming) return;
    if (usingLocalMode) {
      void handleLocalFollowUp(trimmed);
    } else {
      void sendCommand({ type: 'followup', prompt: trimmed });
    }
    setPromptInput('');
  };

  const handleCodeSave = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = codeDraft.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    if (cleaned) {
      setActiveCode(cleaned);
      setCodeDraft(cleaned);
      postMacStealthCommand({ action: 'setSessionCode', code: cleaned });
    }
    setShowOptions(false);
  };

  const handleExportTranscript = () => {
    if (effectiveTranscript.length === 0) return;
    const lines = [
      '# Copilot AI Interview Notes',
      `Exported: ${new Date().toLocaleString()}`,
      '',
      ...effectiveTranscript.map((l) => `- **[${l.timestamp}]** ${l.text}`),
    ];
    if (effectiveLiveAnswer.trim()) {
      lines.push('', '## Latest AI Answer', '', effectiveLiveAnswer.trim());
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `copilot-notes-${new Date().toISOString().slice(0, 10)}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const activeContent =
    activeTab === 'screen-solver' && activeScreenText
      ? activeScreenText
      : activeTab === 'followup-chat' && effectiveFollowUps.length
        ? effectiveFollowUps.filter((m) => m.role === 'assistant').slice(-1)[0]?.content ?? ''
        : effectiveLiveAnswer;

  const isActiveStreaming =
    activeTab === 'screen-solver'
      ? isScreenBusy
      : activeTab === 'followup-chat'
        ? effectiveIsStreamingFollowUp
        : effectiveIsStreamingLive;

  useEffect(() => {
    const el = scrollRef.current;
    if (el && isActiveStreaming) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeContent, isActiveStreaming]);

  useEffect(() => {
    const el = transcriptListRef.current;
    if (el && showTranscript) {
      el.scrollTop = el.scrollHeight;
    }
  }, [effectiveTranscript.length, showTranscript]);

  const handleCopy = async () => {
    if (!activeContent) return;
    try {
      await navigator.clipboard.writeText(activeContent);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  const latestLine = effectiveTranscript.slice(-1)[0];
  const fontClass =
    fontScale === 'sm' ? 'text-xs' : fontScale === 'lg' ? 'text-[15px]' : 'text-[13.5px]';

  const timerText =
    localAudio.sessionSeconds > 0
      ? `${String(Math.floor(localAudio.sessionSeconds / 60)).padStart(2, '0')}:${String(
          localAudio.sessionSeconds % 60
        ).padStart(2, '0')}`
      : '';

  const hasResumeLoaded = Boolean(syncedProfile.resumeText.trim() || syncedProfile.targetRole.trim());

  return (
    <div
      className="flex h-screen flex-col bg-[#090d16]/95 text-slate-100"
      style={!isMacStealth ? { opacity } : undefined}
    >
      {/* Header Bar */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0d1320] px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleToggleListen()}
            disabled={startingListen}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-70 ${
              isEffectiveListening
                ? 'border border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                : 'bg-indigo-600 text-white hover:bg-indigo-500'
            }`}
          >
            {startingListen ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : isEffectiveListening ? (
              <MicOff className="h-3.5 w-3.5" />
            ) : (
              <Mic className="h-3.5 w-3.5" />
            )}
            <span>{startingListen ? 'Starting...' : isEffectiveListening ? 'Live' : 'Listen'}</span>
            {localAudio.isListening && (
              <span className="ml-0.5 flex h-2.5 items-center gap-0.5" aria-hidden="true">
                {[15, 45, 75].map((t, i) => (
                  <span
                    key={i}
                    className={`w-0.5 rounded-full ${
                      localAudio.audioLevel >= t ? 'h-2.5 bg-emerald-300' : 'h-1 bg-white/25'
                    }`}
                  />
                ))}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              if (usingLocalMode) {
                setLocalAutoAnswer((prev) => !prev);
              } else {
                void sendCommand({ type: 'toggle-auto-answer' });
              }
            }}
            className={`inline-flex h-8 items-center rounded-lg border px-2 text-xs font-medium transition-colors ${
              effectiveAutoAnswer
                ? 'border-indigo-400/45 bg-indigo-500/20 text-indigo-200'
                : 'border-white/10 bg-white/[0.04] text-slate-400 hover:text-white'
            }`}
            title="Auto-Answer on Pause"
          >
            Auto
          </button>

          {timerText && (
            <span className="font-mono text-xs tabular-nums text-emerald-300">{timerText}</span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <label
            className="hidden sm:inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2 text-[11px] font-mono text-slate-300"
            title={`Opacity: ${Math.round(opacity * 100)}%`}
          >
            <input
              type="range"
              min={35}
              max={100}
              value={Math.round(opacity * 100)}
              onChange={(e) => handleOpacityChange(Number(e.target.value) / 100)}
              aria-label="Window opacity"
              className="h-1 w-12 cursor-pointer accent-indigo-400"
            />
            <span className="w-7 text-right tabular-nums">{Math.round(opacity * 100)}%</span>
          </label>

          {isActiveStreaming ? (
            <button
              type="button"
              onClick={handleStopStreaming}
              aria-label="Stop streaming"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-400/35 bg-rose-500/15 px-2.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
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
              title="Copy current answer"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-slate-300 hover:text-white disabled:opacity-40"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowOptions((prev) => !prev)}
            aria-label="Quick Options"
            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
              showOptions
                ? 'border-indigo-400/45 bg-indigo-500/20 text-indigo-200'
                : 'border-white/10 bg-white/[0.04] text-slate-300 hover:text-white'
            }`}
            title="Style, Language, Mic, Opacity & Transcript"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Resume and AI Settings"
            className={`relative inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors ${
              settingsOpen
                ? 'border-indigo-400/45 bg-indigo-500/20 text-indigo-200'
                : 'border-white/10 bg-white/[0.04] text-slate-200 hover:bg-white/[0.08] hover:text-white'
            }`}
            title="Resume, Role, Language & AI Model Settings (Cmd+,)"
          >
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden xs:inline sm:inline">Settings</span>
            {!hasResumeLoaded && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-amber-400"
                title="Add your Resume & Target Role in Settings"
              />
            )}
          </button>
        </div>
      </header>

      {/* Collapsible Quick Options Drawer */}
      {showOptions && (
        <div className="shrink-0 space-y-2.5 border-b border-white/[0.08] bg-[#0b101b] p-3 text-xs">
          {/* Style & Language Quick Pickers */}
          <div className="grid grid-cols-2 gap-2">
            <select
              value={syncedProfile.answerStyle}
              onChange={(e) =>
                handleUpdateProfile({
                  ...syncedProfile,
                  answerStyle: e.target.value as AnswerStyle,
                })
              }
              aria-label="Answer style"
              className="h-8 min-w-0 truncate rounded-lg border border-white/10 bg-[#090d16] px-2 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
            >
              {QUICK_STYLES.map((style) => (
                <option key={style} value={style}>
                  Style: {style}
                </option>
              ))}
            </select>

            <select
              value={syncedProfile.language}
              onChange={(e) =>
                handleUpdateProfile({
                  ...syncedProfile,
                  language: e.target.value as SpokenLanguage,
                })
              }
              aria-label="Spoken language"
              className="h-8 min-w-0 truncate rounded-lg border border-white/10 bg-[#090d16] px-2 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
            >
              {QUICK_LANGUAGES.map((lang) => (
                <option key={lang} value={lang}>
                  Lang: {lang}
                </option>
              ))}
            </select>
          </div>

          {/* Mic + Text Size */}
          <div className="flex items-center justify-between gap-2">
            <select
              value={selectedMicId}
              onChange={(e) => handleSelectMic(e.target.value)}
              aria-label="Select microphone"
              className="h-8 min-w-0 flex-1 truncate rounded-lg border border-white/10 bg-[#090d16] px-2 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
            >
              <option value="">Mic: System Default</option>
              {localAudio.audioInputs.map((dev) => (
                <option key={dev.deviceId} value={dev.deviceId}>
                  {dev.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() =>
                setFontScale((prev) => (prev === 'sm' ? 'md' : prev === 'md' ? 'lg' : 'sm'))
              }
              className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.04] px-2.5 font-mono text-xs text-slate-200 hover:text-white"
            >
              Text: {fontScale.toUpperCase()}
            </button>
          </div>

          {/* Mobile/Compact Opacity Slider */}
          <div className="flex sm:hidden items-center gap-2 text-[11px] text-slate-400">
            <span>Opacity</span>
            <input
              type="range"
              min={35}
              max={100}
              value={Math.round(opacity * 100)}
              onChange={(e) => handleOpacityChange(Number(e.target.value) / 100)}
              aria-label="Window opacity"
              className="h-1 flex-1 cursor-pointer accent-indigo-400"
            />
            <span className="w-8 text-right font-mono tabular-nums text-slate-200">
              {Math.round(opacity * 100)}%
            </span>
          </div>

          {/* Pairing Code + Transcript + Full Settings Button */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <form onSubmit={handleCodeSave} className="flex items-center gap-1.5">
              <span className="text-slate-400">Code:</span>
              <input
                type="text"
                value={codeDraft}
                onChange={(e) => setCodeDraft(e.target.value)}
                className="h-7 w-20 rounded-md border border-white/10 bg-[#090d16] px-2 font-mono text-xs uppercase text-white focus:border-indigo-400 focus:outline-none"
              />
              <button
                type="submit"
                className="h-7 rounded-md bg-indigo-600 px-2.5 text-[11px] font-semibold text-white"
              >
                Pair
              </button>
            </form>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowTranscript((prev) => !prev)}
                className="h-7 rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-[11px] text-slate-200 hover:text-white"
              >
                {showTranscript ? 'Hide Transcript' : `Transcript (${effectiveTranscript.length})`}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowOptions(false);
                  setSettingsOpen(true);
                }}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-indigo-400/35 bg-indigo-500/15 px-2.5 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/25"
              >
                <Settings className="h-3 w-3" />
                <span>Resume &amp; AI</span>
              </button>
            </div>
          </div>

          {localAudio.isListening && (
            <div className="flex items-center gap-3 text-[11px] text-slate-400">
              <span>You</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full bg-emerald-400 transition-all duration-75"
                  style={{ width: `${Math.min(100, Math.max(4, localAudio.micLevel))}%` }}
                />
              </div>
              <span>Meet</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full bg-cyan-400 transition-all duration-75"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.max(localAudio.hasTabAudioTrack ? 6 : 0, localAudio.systemAudioLevel)
                    )}%`,
                  }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Compact Live Question, API Key Notice & Permission Helper */}
      <div className="shrink-0 border-b border-white/[0.06] bg-[#0b101b] px-3 py-2 space-y-1.5">
        {apiMissingKeyWarning && (
          <div className="flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
            <span>
              <strong className="font-semibold">GEMINI_API_KEY</strong> is not configured on the
              server. Add it in AI Studio Settings &rarr; Secrets for AI answers.
            </span>
          </div>
        )}

        {isMacStealth && localAudio.isListening && !localAudio.hasTabAudioTrack && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
            <span className="inline-flex items-center gap-1.5 truncate">
              <Volume2 className="h-3.5 w-3.5 shrink-0 text-amber-300" />
              <span className="truncate">Allow Meet audio for headphones</span>
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => postMacStealthCommand({ action: 'openSystemAudioSettings' })}
                className="inline-flex h-6 items-center gap-1 rounded bg-amber-500 px-2 text-[10px] font-semibold text-slate-950 hover:bg-amber-400"
              >
                <Settings className="h-2.5 w-2.5" />
                <span>Allow</span>
              </button>
              <button
                type="button"
                onClick={() => localAudio.retrySystemAudio()}
                className="inline-flex h-6 items-center rounded border border-white/15 bg-white/5 px-2 text-[10px] font-medium text-amber-100 hover:bg-white/10"
              >
                <span>Retry</span>
              </button>
              <button
                type="button"
                onClick={() => postMacStealthCommand({ action: 'resetPermissionsAndRestart' })}
                className="inline-flex h-6 items-center rounded border border-rose-400/25 bg-rose-500/10 px-2 text-[10px] font-medium text-rose-200 hover:bg-rose-500/20"
              >
                <span>Reset</span>
              </button>
            </div>
          </div>
        )}

        {effectiveAudioError && (
          <div className="flex items-start justify-between gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
            <span>{effectiveAudioError}</span>
            {(localAudio.audioError || localLiveError) && (
              <button
                type="button"
                onClick={() => {
                  localAudio.setAudioError(null);
                  setLocalLiveError(null);
                }}
                className="shrink-0 text-amber-300 hover:text-white"
              >
                ×
              </button>
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          {latestLine ? (
            <button
              type="button"
              onClick={() => {
                if (usingLocalMode) {
                  void triggerLocalLiveAnswer(latestLine);
                } else {
                  void sendCommand({ type: 'select-line', lineId: latestLine.id });
                }
              }}
              className="min-w-0 flex-1 text-left"
              title="Click to re-answer this question"
            >
              <p className="line-clamp-2 text-xs leading-snug text-slate-200 hover:text-white">
                {latestLine.text}
              </p>
            </button>
          ) : (
            <p className="min-w-0 flex-1 text-[11px] text-slate-500">
              {isEffectiveListening
                ? localAudio.hasTabAudioTrack
                  ? 'Listening to Meet + Mic...'
                  : 'Listening...'
                : 'Tap Listen above, or open Transcript to type a question'}
            </p>
          )}

          <button
            type="button"
            onClick={() => setShowTranscript((prev) => !prev)}
            className={`shrink-0 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${
              showTranscript
                ? 'border-indigo-400/45 bg-indigo-500/20 text-indigo-200'
                : 'border-white/10 bg-white/[0.04] text-slate-400 hover:text-white'
            }`}
            title="Toggle Transcript & Type Question"
          >
            {effectiveTranscript.length > 0 ? `Lines (${effectiveTranscript.length})` : 'Type Q'}
          </button>
        </div>

        {effectiveInterim && (
          <p className="truncate text-[11px] text-emerald-300">Live: {effectiveInterim}</p>
        )}
      </div>

      {/* Collapsible Transcript & Manual Question Drawer */}
      {showTranscript && (
        <div className="shrink-0 space-y-2 border-b border-white/[0.08] bg-[#0e1525] p-2.5">
          <form onSubmit={handleManualQuestionSubmit} className="flex items-center gap-1.5">
            <input
              type="text"
              value={manualQuestion}
              onChange={(e) => setManualQuestion(e.target.value)}
              placeholder="Type or paste an interview question..."
              className="h-8 flex-1 rounded-lg border border-white/10 bg-[#090d16] px-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!manualQuestion.trim()}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              <Zap className="h-3 w-3" />
              <span>Ask</span>
            </button>
          </form>

          <div className="flex items-center justify-between gap-1.5">
            <button
              type="button"
              onClick={() => void handleGenerateMockQuestion()}
              disabled={isGeneratingMock || isAnyStreaming}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-indigo-400/30 bg-indigo-500/15 px-2 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-40"
            >
              {isGeneratingMock ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              <span>Practice Q</span>
            </button>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleExportTranscript}
                disabled={effectiveTranscript.length === 0}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 text-[11px] text-slate-300 hover:text-white disabled:opacity-35"
              >
                <Download className="h-3 w-3" />
                <span>Save</span>
              </button>
              {usingLocalMode && (
                <button
                  type="button"
                  onClick={() => {
                    setLocalTranscript([]);
                    localLinesRef.current = [];
                    lastLocalAutoIdRef.current = null;
                  }}
                  disabled={localTranscript.length === 0}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 text-[11px] text-slate-300 hover:text-rose-200 disabled:opacity-35"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Clear</span>
                </button>
              )}
            </div>
          </div>

          <div
            ref={transcriptListRef}
            className="thin-scrollbar max-h-36 space-y-1.5 overflow-y-auto"
          >
            {!effectiveTranscript.length ? (
              <p className="py-2 text-center text-xs text-slate-400">
                No transcript lines yet. Tap a line here when it appears to get its answer.
              </p>
            ) : (
              effectiveTranscript.slice(-12).map((line) => {
                const isSelected = selectedLocalLineId === line.id;
                return (
                  <button
                    key={line.id}
                    type="button"
                    onClick={() => {
                      if (usingLocalMode) {
                        void triggerLocalLiveAnswer(line);
                      } else {
                        void sendCommand({ type: 'select-line', lineId: line.id });
                      }
                    }}
                    className={`w-full rounded-lg border p-2 text-left text-xs transition-colors ${
                      isSelected
                        ? 'border-indigo-400/55 bg-indigo-500/15 text-white'
                        : 'border-white/[0.08] bg-white/[0.03] text-slate-200 hover:border-indigo-400/35 hover:bg-white/[0.06]'
                    }`}
                    title="Click to answer ONLY this question"
                  >
                    <span className="mr-1.5 font-mono text-[10px] text-slate-500">
                      {line.timestamp}
                    </span>
                    {line.text}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Action Bar */}
      <div className="flex shrink-0 items-center justify-between gap-1.5 border-b border-white/[0.06] bg-[#090d16] px-3 py-2">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => {
              if (usingLocalMode) {
                void triggerLocalLiveAnswer();
              } else {
                void sendCommand({ type: 'answer-latest' });
              }
            }}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-indigo-600 px-2.5 text-[11px] font-semibold text-white hover:bg-indigo-500 whitespace-nowrap"
            title="Answer latest question (Cmd+Enter)"
          >
            <Zap className="h-3 w-3" />
            <span>Answer</span>
          </button>

          <button
            type="button"
            onClick={() => handleSolveAction(isMacStealth ? 'region' : 'full')}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-[11px] font-semibold text-white hover:bg-emerald-500 whitespace-nowrap"
            title="Capture & Solve Screen (Cmd+Shift+X)"
          >
            {isMacStealth ? <Crop className="h-3 w-3" /> : <Camera className="h-3 w-3" />}
            <span>Solve</span>
          </button>

          {QUICK_CHIPS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              disabled={!activeContent || isAnyStreaming}
              onClick={() => {
                if (usingLocalMode) {
                  void handleLocalFollowUp(chip.prompt);
                } else {
                  void sendCommand({ type: 'followup', prompt: chip.prompt });
                }
              }}
              className="inline-flex h-7 items-center rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-[11px] font-medium text-slate-300 hover:text-white disabled:opacity-35 whitespace-nowrap"
            >
              {chip.label}
            </button>
          ))}
        </div>

        {activeTab === 'live-answer' && effectiveLiveAnswer && !effectiveIsStreamingLive && (
          <button
            type="button"
            onClick={() => {
              if (usingLocalMode) {
                const selectedLine = localLinesRef.current.find(
                  (l) => l.id === selectedLocalLineId
                );
                void triggerLocalLiveAnswer(selectedLine, undefined, true);
              } else {
                void sendCommand({ type: 'answer-latest' });
              }
            }}
            title="Regenerate answer"
            aria-label="Regenerate answer"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/[0.04] text-slate-300 hover:text-white"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        )}
      </div>

      {/* Underline Tabs */}
      <div className="grid shrink-0 grid-cols-3 border-b border-white/[0.06] bg-[#0b101b] text-xs font-medium">
        <button
          type="button"
          onClick={() => setActiveTab('live-answer')}
          className={`py-2 border-b-2 transition-colors ${
            activeTab === 'live-answer'
              ? 'border-indigo-400 text-white'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Answer
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('screen-solver')}
          className={`py-2 border-b-2 transition-colors ${
            activeTab === 'screen-solver'
              ? 'border-indigo-400 text-white'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Screen
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('followup-chat')}
          className={`py-2 border-b-2 transition-colors ${
            activeTab === 'followup-chat'
              ? 'border-indigo-400 text-white'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Chat{effectiveFollowUps.length > 0 ? ` (${Math.ceil(effectiveFollowUps.length / 2)})` : ''}
        </button>
      </div>

      {/* Hidden File Input for Screen Image Upload */}
      <input
        ref={imageUploadRef}
        type="file"
        accept="image/*"
        onChange={handleImageFileChange}
        className="hidden"
      />

      {/* Answer Body */}
      <main
        ref={scrollRef}
        className={`thin-scrollbar flex-1 overflow-y-auto p-4 leading-relaxed ${fontClass}`}
      >
        {activeTab === 'screen-solver' ? (
          <div className="space-y-3">
            {/* Screen Capture Action Strip */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleSolveAction('region')}
                disabled={isScreenBusy}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-emerald-400/30 bg-emerald-500/15 px-2.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
              >
                <Crop className="h-3 w-3" />
                <span>Area (⌘⇧X)</span>
              </button>
              <button
                type="button"
                onClick={() => handleSolveAction('full')}
                disabled={isScreenBusy}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-[11px] font-medium text-slate-200 hover:bg-white/[0.08] disabled:opacity-40"
              >
                <Camera className="h-3 w-3" />
                <span>Full (⌘⇧S)</span>
              </button>
              <button
                type="button"
                onClick={() => imageUploadRef.current?.click()}
                disabled={isScreenBusy}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-[11px] font-medium text-slate-200 hover:bg-white/[0.08] disabled:opacity-40"
              >
                <Upload className="h-3 w-3" />
                <span>Upload</span>
              </button>
              {(localScreenPreview || localScreenSolution) && !isScreenBusy && (
                <button
                  type="button"
                  onClick={() => {
                    setLocalScreenPreview(null);
                    setLocalScreenSolution('');
                    setLocalScreenError(null);
                  }}
                  className="ml-auto inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-2 text-[11px] text-slate-400 hover:text-rose-200"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Clear</span>
                </button>
              )}
            </div>

            {localScreenError && (
              <div className="rounded-lg border border-rose-400/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                {localScreenError}
              </div>
            )}
            {localScreenPreview && (
              <img
                src={localScreenPreview}
                alt="Captured screen"
                referrerPolicy="no-referrer"
                className="max-h-36 w-full rounded-lg border border-white/10 bg-black/40 object-contain p-1"
              />
            )}
            {activeScreenText ? (
              <MarkdownRenderer content={activeScreenText} isStreaming={isScreenBusy} />
            ) : isScreenBusy ? (
              <div className="space-y-2 py-3">
                <p className="text-xs text-emerald-300">Analyzing screen &amp; streaming solution...</p>
                <div className="h-3.5 w-2/3 rounded bg-white/[0.07] animate-pulse" />
                <div className="h-24 w-full rounded-lg bg-white/[0.05] animate-pulse" />
              </div>
            ) : (
              <p className="py-10 text-center text-xs text-slate-400">
                Capture any coding problem with <strong>Area (⌘⇧X)</strong>, <strong>Full (⌘⇧S)</strong>,
                paste a screenshot (⌘V), or click <strong>Upload</strong>.
              </p>
            )}
          </div>
        ) : activeTab === 'live-answer' ? (
          <div className="space-y-2.5">
            {effectiveLiveQuestion && (
              <div className="rounded-lg border border-white/[0.07] bg-white/[0.025] px-2.5 py-1.5 text-[11px] text-slate-300">
                <span className="font-semibold text-indigo-300">Q: </span>
                <span>{effectiveLiveQuestion}</span>
              </div>
            )}
            {effectiveLiveAnswer ? (
              <MarkdownRenderer
                content={effectiveLiveAnswer}
                isStreaming={effectiveIsStreamingLive}
              />
            ) : effectiveIsStreamingLive ? (
              <div className="space-y-2 py-3">
                <div className="h-3.5 w-3/4 rounded bg-white/[0.07] animate-pulse" />
                <div className="h-3.5 w-5/6 rounded bg-white/[0.07] animate-pulse" />
                <div className="h-3.5 w-2/3 rounded bg-white/[0.07] animate-pulse" />
              </div>
            ) : (
              <div className="flex h-full min-h-[180px] flex-col items-center justify-center text-center px-6">
                <p className="text-xs font-medium text-slate-200">
                  {isEffectiveListening ? 'Listening live...' : 'Ready for your interview'}
                </p>
                <p className="mt-1.5 text-xs text-slate-500">
                  {isEffectiveListening
                    ? effectiveAutoAnswer
                      ? 'Auto-answer is ON — or click any transcript line above.'
                      : 'Click any transcript line above to answer only that question (saves tokens).'
                    : 'Tap Listen above to start, then click any transcript line to answer it.'}
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleGenerateMockQuestion()}
                    disabled={isGeneratingMock || isAnyStreaming}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {isGeneratingMock ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    <span>Test with Practice Q</span>
                  </button>
                  {!hasResumeLoaded && (
                    <button
                      type="button"
                      onClick={() => setSettingsOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-400/35 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25"
                    >
                      <Settings className="h-3.5 w-3.5" />
                      <span>Upload Resume</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            {effectiveFollowUps.length > 0 && !effectiveIsStreamingFollowUp && usingLocalMode && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setLocalFollowUpMessages([]);
                    setLocalFollowUpError(null);
                  }}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-2 text-[10px] text-slate-400 hover:text-rose-200"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>Clear Chat</span>
                </button>
              </div>
            )}
            {localFollowUpError && (
              <div className="rounded-lg border border-rose-400/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                {localFollowUpError}
              </div>
            )}
            {effectiveFollowUps.length === 0 ? (
              <p className="py-12 text-center text-xs text-slate-400">
                Ask a follow-up below or tap Desi Mode / Shorter above.
              </p>
            ) : (
              effectiveFollowUps.map((msg, i) => (
                <div
                  key={msg.id}
                  className={`rounded-xl border p-3 ${
                    msg.role === 'user'
                      ? 'border-indigo-400/25 bg-indigo-500/10'
                      : 'border-white/[0.08] bg-white/[0.03]'
                  }`}
                >
                  <p className="mb-1 text-[11px] font-medium text-slate-400">
                    {msg.role === 'user' ? 'You' : 'Copilot AI'}
                  </p>
                  {msg.role === 'user' ? (
                    <p className="text-xs text-slate-100">{msg.content}</p>
                  ) : (
                    <MarkdownRenderer
                      content={msg.content}
                      isStreaming={
                        effectiveIsStreamingFollowUp && i === effectiveFollowUps.length - 1
                      }
                    />
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </main>

      {/* Follow-up Input Footer */}
      <form
        onSubmit={handleFollowUpSubmit}
        className="flex shrink-0 items-center gap-1.5 border-t border-white/[0.08] bg-[#0d1320] px-3 py-2"
      >
        <input
          type="text"
          value={promptInput}
          onChange={(e) => setPromptInput(e.target.value)}
          placeholder="Ask follow-up..."
          className="h-9 flex-1 rounded-lg border border-white/10 bg-[#090d16] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
        />
        <button
          type="submit"
          disabled={!promptInput.trim() || isAnyStreaming}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-40 shrink-0"
          aria-label="Send follow-up"
        >
          <Send className="h-3.5 w-3.5" />
        </button>
      </form>

      {/* Full Resume, Role, Language, Style & Model Settings Drawer */}
      <SettingsDrawer
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        profile={syncedProfile}
        onUpdateProfile={handleUpdateProfile}
      />
    </div>
  );
}
