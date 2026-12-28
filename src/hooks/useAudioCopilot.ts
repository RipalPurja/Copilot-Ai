import { useCallback, useEffect, useRef, useState } from 'react';
import { isNativeMacStealthApp, postMacStealthCommand } from '../lib/macBridge';
import type { AudioSourceMode, SpokenLanguage, TranscriptLine } from '../types/copilot';

interface BrowserSpeechRecognitionAlternative {
  transcript: string;
  confidence: number;
}

interface BrowserSpeechRecognitionResult {
  isFinal: boolean;
  length: number;
  [index: number]: BrowserSpeechRecognitionAlternative;
}

interface BrowserSpeechRecognitionResultList {
  length: number;
  [index: number]: BrowserSpeechRecognitionResult;
}

interface BrowserSpeechRecognitionEvent extends Event {
  resultIndex: number;
  results: BrowserSpeechRecognitionResultList;
}

interface BrowserSpeechRecognitionErrorEvent extends Event {
  error: string;
}

interface BrowserSpeechRecognition extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

const TARGET_SAMPLE_RATE = 16000;
const LOOKBACK_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.32); // 320ms pre-speech context
const MIN_ACTIVE_SPEECH_MS = 1000;
const PAUSE_FLUSH_MS = 1600;
const MAX_UTTERANCE_MS = 16000;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function mapLanguageToSpeechLocale(language: SpokenLanguage): string {
  switch (language) {
    case 'Indian English':
      return 'en-IN';
    case 'Hindi':
      return 'hi-IN';
    case 'Gujarati':
      return 'gu-IN';
    case 'Marathi':
      return 'mr-IN';
    case 'Tamil':
      return 'ta-IN';
    case 'Telugu':
      return 'te-IN';
    case 'Bengali':
      return 'bn-IN';
    case 'Spanish':
      return 'es-ES';
    case 'French':
      return 'fr-FR';
    case 'German':
      return 'de-DE';
    case 'Japanese':
      return 'ja-JP';
    case 'Korean':
      return 'ko-KR';
    case 'Arabic':
      return 'ar-SA';
    case 'Multilingual':
    case 'Auto-Detect (52+ Languages)':
    case 'English':
    default:
      return 'en-US';
  }
}

const FILLER_PHRASES = new Set([
  'ok',
  'okay',
  'yes',
  'yeah',
  'yep',
  'right',
  'hmm',
  'uh huh',
  'got it',
  'thank you',
  'thanks',
  'sure',
  'alright',
  'hello',
  'hi',
  'one second',
  'hold on',
]);

export function isFillerTranscript(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed.endsWith('?')) return false;
  const normalized = trimmed
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return true;
  if (FILLER_PHRASES.has(normalized)) return true;
  const words = normalized.split(/\s+/).filter(Boolean);
  return words.length < 3;
}

export function formatTimestamp(date = new Date()): string {
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function normalizeForDedupe(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function downsampleTo16k(input: Float32Array, inputSampleRate: number): Float32Array {
  if (inputSampleRate === TARGET_SAMPLE_RATE) {
    return new Float32Array(input);
  }
  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const output = new Float32Array(outLength);

  for (let i = 0; i < outLength; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    if (end <= start) {
      output[i] = input[start] ?? 0;
    } else {
      let sum = 0;
      for (let j = start; j < end; j += 1) {
        sum += input[j];
      }
      output[i] = sum / (end - start);
    }
  }
  return output;
}

function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    sum += s * s;
  }
  return Math.sqrt(sum / samples.length);
}

function computeAnalyserRms(analyser: AnalyserNode | null, scratch: Float32Array): number {
  if (!analyser) return 0;
  analyser.getFloatTimeDomainData(scratch as Float32Array<ArrayBuffer>);
  return computeRms(scratch);
}

function concatChunks(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const sliceSize = 8192;
  for (let i = 0; i < bytes.length; i += sliceSize) {
    const chunk = bytes.subarray(i, Math.min(i + sliceSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function encodePcm16Base64(samples: Float32Array, gain = 1.0): string {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i += 1) {
    let val = samples[i] * gain;
    if (val > 0.96) val = 0.96;
    else if (val < -0.96) val = -0.96;
    view.setInt16(i * 2, val < 0 ? val * 0x8000 : val * 0x7fff, true);
  }
  return uint8ToBase64(new Uint8Array(buffer));
}

function decodePcm16Base64ToFloat32(b64: string): Float32Array {
  const binary = atob(b64);
  const len = Math.floor(binary.length / 2);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    const lo = binary.charCodeAt(i * 2);
    const hi = binary.charCodeAt(i * 2 + 1);
    let val = (hi << 8) | lo;
    if (val >= 0x8000) val -= 0x10000;
    out[i] = val / 32768;
  }
  return out;
}

function encodeNormalizedWavBase64(
  samples: Float32Array,
  sampleRate = TARGET_SAMPLE_RATE
): string | null {
  if (samples.length < TARGET_SAMPLE_RATE * 0.25) return null;

  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const abs = Math.abs(samples[i]);
    if (abs > peak) peak = abs;
    sumSq += samples[i] * samples[i];
  }

  const rms = Math.sqrt(sumSq / samples.length);
  if (peak < 0.002 || rms < 0.0007) return null;

  const gain = Math.min(14.0, Math.max(1.0, 0.7 / peak));
  const dataByteLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let writePos = 44;
  for (let i = 0; i < samples.length; i += 1) {
    let val = samples[i] * gain;
    if (val > 0.96) val = 0.96;
    else if (val < -0.96) val = -0.96;
    view.setInt16(writePos, val < 0 ? val * 0x8000 : val * 0x7fff, true);
    writePos += 2;
  }

  return uint8ToBase64(new Uint8Array(buffer));
}

export async function captureFrameFromStream(stream: MediaStream): Promise<string | null> {
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack || videoTrack.readyState !== 'live') {
    return null;
  }

  const video = document.createElement('video');
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([videoTrack]);

  try {
    if (video.readyState < 2) {
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error('Video frame timeout')), 3000);
        const done = () => {
          window.clearTimeout(timeout);
          resolve();
        };
        video.onloadeddata = done;
        video.oncanplay = done;
        video.onerror = () => {
          window.clearTimeout(timeout);
          reject(new Error('Unable to read video frame'));
        };
        void video.play().catch(() => {
          // play() can reject in background; onloadeddata/oncanplay may still resolve
        });
      });
    }

    const rawW = video.videoWidth || 1280;
    const rawH = video.videoHeight || 720;
    const scale = Math.min(1, 1400 / Math.max(rawW, rawH));
    const width = Math.max(1, Math.round(rawW * scale));
    const height = Math.max(1, Math.round(rawH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    video.pause();
    video.srcObject = null;
  }
}

export function isDisplayCaptureBlockedByPolicy(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const doc = document as Document & {
      featurePolicy?: { allowsFeature?: (name: string) => boolean };
      permissionsPolicy?: { allowsFeature?: (name: string) => boolean };
    };
    const policy = doc.permissionsPolicy || doc.featurePolicy;
    if (policy && typeof policy.allowsFeature === 'function') {
      return !policy.allowsFeature('display-capture');
    }
  } catch {
    // ignore
  }
  return false;
}

function isPolicyError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /permissions policy|feature "display-capture"|disallowed by permissions/i.test(msg);
}

export interface AudioInputOption {
  deviceId: string;
  label: string;
}

interface UseAudioCopilotOptions {
  audioSource: AudioSourceMode;
  language: SpokenLanguage;
  selectedMicId?: string;
  onFinalizeLine: (line: TranscriptLine) => void;
  recentLinesRef: React.MutableRefObject<TranscriptLine[]>;
}

export function useAudioCopilot({
  audioSource,
  language,
  selectedMicId,
  onFinalizeLine,
  recentLinesRef,
}: UseAudioCopilotOptions) {
  const [isListening, setIsListening] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [systemAudioLevel, setSystemAudioLevel] = useState(0);
  const [audioInputs, setAudioInputs] = useState<AudioInputOption[]>([]);
  const [interimText, setInterimText] = useState('');
  const [audioError, setAudioError] = useState<string | null>(null);
  const [hasActiveScreenShare, setHasActiveScreenShare] = useState(false);
  const [hasTabAudioTrack, setHasTabAudioTrack] = useState(false);
  const [transcribingChunk, setTranscribingChunk] = useState(false);
  const [displayCaptureBlocked, setDisplayCaptureBlocked] = useState<boolean>(() =>
    isDisplayCaptureBlockedByPolicy()
  );
  const [sessionSeconds, setSessionSeconds] = useState(0);

  const isListeningRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const processorNodeRef = useRef<ScriptProcessorNode | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const speechRecognitionWorkingRef = useRef(false);
  const speechRecognitionDisabledRef = useRef(false);

  // Live Streaming WebSocket refs (gemini-3.5-transcribe-live)
  const liveWsRef = useRef<WebSocket | null>(null);
  const wsReadyRef = useRef(false);
  const wsReconnectTimerRef = useRef<number | null>(null);
  const wsReconnectAttemptsRef = useRef(0);
  const wsDisabledForSessionRef = useRef(false);
  const liveTurnStartedAtRef = useRef(0);
  const liveTurnMicEnergyRef = useRef(0);
  const liveTurnTabEnergyRef = useRef(0);
  const liveTurnHasTabAudioRef = useRef(false);
  const liveLastSpeechAtRef = useRef(0);
  const liveLastInterimTextRef = useRef('');
  const liveInterimCommitTimerRef = useRef<number | null>(null);
  const liveInterimSafetyTimerRef = useRef<number | null>(null);
  const audioKeepAliveTimerRef = useRef<number | null>(null);
  const wsLastTranscriptAtRef = useRef(0);
  const wsActiveVoiceMsRef = useRef(0);
  const wsSilentStallCountRef = useRef(0);

  const languageRef = useRef(language);
  const audioSourceRef = useRef(audioSource);
  const selectedMicIdRef = useRef(selectedMicId);
  const pendingTranscriptionsRef = useRef(0);
  const interimInFlightRef = useRef(false);
  const activeUtteranceSeqRef = useRef(0);
  const nativeSystemQueueRef = useRef<Float32Array[]>([]);
  const nativeSystemSamplesRef = useRef(0);
  const nativeSystemLastPushAtRef = useRef(0);
  const nativeSystemActiveRef = useRef(false);
  const nativeMicQueueRef = useRef<Float32Array[]>([]);
  const nativeMicSamplesRef = useRef(0);
  const nativeMicLastPushAtRef = useRef(0);
  const nativeMicActiveRef = useRef(false);
  const nativeSpeechActiveRef = useRef(false);
  const listeningStartedAtRef = useRef(0);
  const transcribeCooldownUntilRef = useRef(0);
  const keepAliveSourceRef = useRef<AudioBufferSourceNode | null>(null);

  const refreshAudioInputs = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label:
            d.label?.trim() ||
            (d.deviceId === 'default'
              ? 'System Default Mic'
              : `Microphone ${idx + 1}`),
        }));
      setAudioInputs(inputs);
    } catch {
      // ignore enumeration errors
    }
  }, []);

  useEffect(() => {
    void refreshAudioInputs();
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener) return;
    const onDeviceChange = () => {
      void refreshAudioInputs();
    };
    navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
    };
  }, [refreshAudioInputs]);

  useEffect(() => {
    if (!isListening) return;
    const id = window.setInterval(() => {
      setSessionSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isListening]);

  const prevLanguageRef = useRef(language);

  useEffect(() => {
    languageRef.current = language;
    if (recognitionRef.current) {
      recognitionRef.current.lang = mapLanguageToSpeechLocale(language);
    }
  }, [language]);

  useEffect(() => {
    audioSourceRef.current = audioSource;
  }, [audioSource]);

  useEffect(() => {
    selectedMicIdRef.current = selectedMicId;
  }, [selectedMicId]);

  const appendUniqueLine = useCallback(
    (rawText: string, source: 'mic' | 'tab-audio', capturedAt?: number) => {
      const cleaned = rawText.trim();
      if (!cleaned) return;
      const normalizedNew = normalizeForDedupe(cleaned);
      if (!normalizedNew || normalizedNew.length < 2) return;

      const recent = recentLinesRef.current.slice(-6);
      const now = capturedAt ?? Date.now();
      const isDuplicate = recent.some((item) => {
        if (Math.abs(now - item.createdAt) > 15000) return false;
        const normExisting = normalizeForDedupe(item.text);
        if (!normExisting) return false;
        return (
          normExisting === normalizedNew ||
          (normExisting.length > 12 && normalizedNew.includes(normExisting)) ||
          (normalizedNew.length > 12 && normExisting.includes(normalizedNew))
        );
      });

      if (isDuplicate) return;

      onFinalizeLine({
        id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
        text: cleaned,
        timestamp: formatTimestamp(new Date(now)),
        createdAt: now,
        source,
      });
    },
    [onFinalizeLine, recentLinesRef]
  );

  const transcribePcmSamples = useCallback(
    async (
      samples: Float32Array,
      source: 'mic' | 'tab-audio',
      options: { isInterim: boolean; utteranceSeq: number; startedAt: number }
    ) => {
      // Never spend Gemini API quota on interim previews; max 1 in-flight request; respect 429 cooldown
      if (options.isInterim) return;
      if (Date.now() < transcribeCooldownUntilRef.current) return;
      if (pendingTranscriptionsRef.current >= 1) return;

      const base64 = encodeNormalizedWavBase64(samples, TARGET_SAMPLE_RATE);
      if (!base64) return;

      pendingTranscriptionsRef.current += 1;
      setTranscribingChunk(true);

      try {
        const response = await fetch('/api/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: base64,
            mimeType: 'audio/wav',
            language: languageRef.current,
          }),
        });

        if (!response.ok) {
          if (response.status === 429) {
            transcribeCooldownUntilRef.current = Date.now() + 45000;
            setAudioError(
              'Gemini quota limit reached — paused audio transcription for 45s. You can still click transcript lines or type questions.'
            );
            return;
          }
          const errData = (await response.json().catch(() => ({}))) as { error?: string };
          if (errData.error) {
            setAudioError(errData.error);
          }
          return;
        }

        const result = (await response.json()) as { text?: string };
        const text = result.text?.trim() ?? '';
        if (!text || !isListeningRef.current) return;

        if (activeUtteranceSeqRef.current === options.utteranceSeq) {
          setInterimText('');
        }
        appendUniqueLine(text, source, options.startedAt);
      } catch {
        // Keep audio loop alive on transient network failure
      } finally {
        if (options.isInterim) {
          interimInFlightRef.current = false;
        } else {
          pendingTranscriptionsRef.current = Math.max(0, pendingTranscriptionsRef.current - 1);
          if (pendingTranscriptionsRef.current === 0) {
            setTranscribingChunk(false);
          }
        }
      }
    },
    [appendUniqueLine, recentLinesRef]
  );

  const stopSpeechRecognition = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onresult = null;
        recognitionRef.current.abort();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    speechRecognitionWorkingRef.current = false;
  }, []);

  const clearInterimCommitTimer = useCallback(() => {
    if (liveInterimCommitTimerRef.current !== null) {
      window.clearTimeout(liveInterimCommitTimerRef.current);
      liveInterimCommitTimerRef.current = null;
    }
    if (liveInterimSafetyTimerRef.current !== null) {
      window.clearTimeout(liveInterimSafetyTimerRef.current);
      liveInterimSafetyTimerRef.current = null;
    }
  }, []);

  const closeLiveWs = useCallback(() => {
    clearInterimCommitTimer();
    if (wsReconnectTimerRef.current !== null) {
      window.clearTimeout(wsReconnectTimerRef.current);
      wsReconnectTimerRef.current = null;
    }
    wsReadyRef.current = false;
    if (liveWsRef.current) {
      try {
        liveWsRef.current.onopen = null;
        liveWsRef.current.onmessage = null;
        liveWsRef.current.onerror = null;
        liveWsRef.current.onclose = null;
        liveWsRef.current.close();
      } catch {
        // ignore
      }
      liveWsRef.current = null;
    }
    liveTurnStartedAtRef.current = 0;
    liveTurnMicEnergyRef.current = 0;
    liveTurnTabEnergyRef.current = 0;
    liveLastInterimTextRef.current = '';
  }, [clearInterimCommitTimer]);

  const commitInterimAsFinalIfPaused = useCallback(() => {
    if (!isListeningRef.current) return;
    const text = liveLastInterimTextRef.current.trim();
    if (!text) return;
    const words = text.split(/\s+/).filter(Boolean);
    if (words.length < 3 && !text.endsWith('?')) return;

    const src: 'mic' | 'tab-audio' =
      liveTurnHasTabAudioRef.current &&
      liveTurnTabEnergyRef.current >= liveTurnMicEnergyRef.current * 0.75
        ? 'tab-audio'
        : 'mic';
    const startedAt = liveTurnStartedAtRef.current || Date.now();
    liveLastInterimTextRef.current = '';
    setInterimText('');
    appendUniqueLine(text, src, startedAt);
  }, [appendUniqueLine]);

  const connectLiveWs = useCallback(() => {
    if (!isListeningRef.current || wsDisabledForSessionRef.current) return;
    closeLiveWs();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/transcribe?lang=${encodeURIComponent(
      languageRef.current
    )}`;

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      wsDisabledForSessionRef.current = true;
      return;
    }
    liveWsRef.current = ws;

    ws.onmessage = (ev) => {
      if (!isListeningRef.current) return;
      try {
        const msg = JSON.parse(ev.data as string) as {
          type?: string;
          text?: string;
        };

        if (msg.type === 'ready') {
          wsReadyRef.current = true;
          wsReconnectAttemptsRef.current = 0;
          wsLastTranscriptAtRef.current = Date.now();
          wsActiveVoiceMsRef.current = 0;
          // Once Live WS is ready, stop redundant browser SpeechRecognition so there are zero duplicates
          stopSpeechRecognition();
        } else if (msg.type === 'interim' && msg.text?.trim()) {
          const cleanInterim = msg.text.trim();
          wsLastTranscriptAtRef.current = Date.now();
          wsActiveVoiceMsRef.current = 0;
          if (liveTurnStartedAtRef.current === 0) {
            liveTurnStartedAtRef.current = Date.now();
          }
          const textChanged = cleanInterim !== liveLastInterimTextRef.current;
          liveLastInterimTextRef.current = cleanInterim;
          setInterimText(cleanInterim);

          // Fast pause safety net: finalize smoothly ~800ms after interim settles without waiting extra seconds
          if (liveInterimCommitTimerRef.current !== null) {
            window.clearTimeout(liveInterimCommitTimerRef.current);
          }
          liveInterimCommitTimerRef.current = window.setTimeout(() => {
            const silentForMs = Date.now() - liveLastSpeechAtRef.current;
            if (silentForMs >= 450) {
              commitInterimAsFinalIfPaused();
            }
          }, 800);

          // Hard max-wait commit: even with room noise keeping VAD active, commit if interim stops changing for 2.2s
          if (textChanged || liveInterimSafetyTimerRef.current === null) {
            if (liveInterimSafetyTimerRef.current !== null) {
              window.clearTimeout(liveInterimSafetyTimerRef.current);
            }
            liveInterimSafetyTimerRef.current = window.setTimeout(() => {
              commitInterimAsFinalIfPaused();
            }, 2200);
          }
        } else if (msg.type === 'final' && msg.text?.trim()) {
          clearInterimCommitTimer();
          wsLastTranscriptAtRef.current = Date.now();
          wsActiveVoiceMsRef.current = 0;
          liveLastInterimTextRef.current = '';
          setInterimText('');
          const src: 'mic' | 'tab-audio' =
            liveTurnHasTabAudioRef.current &&
            liveTurnTabEnergyRef.current >= liveTurnMicEnergyRef.current * 0.75
              ? 'tab-audio'
              : 'mic';
          const startedAt = liveTurnStartedAtRef.current || Date.now();
          liveTurnStartedAtRef.current = 0;
          liveTurnMicEnergyRef.current = 0;
          liveTurnTabEnergyRef.current = 0;
          appendUniqueLine(msg.text.trim(), src, startedAt);
        } else if (msg.type === 'fallback') {
          // Live WS unavailable; stay permanently on fast PCM VAD + /api/transcribe for this session
          wsDisabledForSessionRef.current = true;
          closeLiveWs();
        } else if (msg.type === 'closed') {
          wsReadyRef.current = false;
        }
      } catch {
        // ignore malformed message
      }
    };

    ws.onerror = () => {
      wsReadyRef.current = false;
    };

    ws.onclose = () => {
      wsReadyRef.current = false;
      liveWsRef.current = null;
      if (
        isListeningRef.current &&
        !wsDisabledForSessionRef.current &&
        wsReconnectAttemptsRef.current < 4
      ) {
        wsReconnectAttemptsRef.current += 1;
        wsReconnectTimerRef.current = window.setTimeout(() => {
          connectLiveWs();
        }, 1200);
      }
    };
  }, [appendUniqueLine, clearInterimCommitTimer, closeLiveWs, commitInterimAsFinalIfPaused, stopSpeechRecognition]);

  useEffect(() => {
    if (prevLanguageRef.current === language) return;
    prevLanguageRef.current = language;
    if (!isListeningRef.current) return;

    if (isNativeMacStealthApp() && nativeSpeechActiveRef.current) {
      postMacStealthCommand({
        action: 'startNativeSpeech',
        locale: mapLanguageToSpeechLocale(language),
      });
    } else if (!wsDisabledForSessionRef.current) {
      wsReconnectAttemptsRef.current = 0;
      connectLiveWs();
    } else if (recognitionRef.current) {
      try {
        recognitionRef.current.lang = mapLanguageToSpeechLocale(language);
        recognitionRef.current.stop();
      } catch {
        // onend handler restarts SpeechRecognition with the new locale
      }
    }
  }, [connectLiveWs, language]);

  const stopListening = useCallback(() => {
    isListeningRef.current = false;
    setIsListening(false);
    setInterimText('');
    setAudioLevel(0);
    setMicLevel(0);
    setSystemAudioLevel(0);
    setTranscribingChunk(false);
    pendingTranscriptionsRef.current = 0;
    interimInFlightRef.current = false;

    if (audioKeepAliveTimerRef.current !== null) {
      window.clearInterval(audioKeepAliveTimerRef.current);
      audioKeepAliveTimerRef.current = null;
    }

    closeLiveWs();
    stopSpeechRecognition();

    if (isNativeMacStealthApp()) {
      postMacStealthCommand({ action: 'stopNativeSpeech' });
      postMacStealthCommand({ action: 'stopNativeMic' });
      postMacStealthCommand({ action: 'stopSystemAudio' });
    }
    const win = window as Window & {
      __onNativeMacMicAudio?: (b64: string) => void;
      __onNativeMacMicReady?: (ready: boolean) => void;
      __onNativeMacMicError?: (msg: string) => void;
      __onNativeMacSystemAudio?: (b64: string) => void;
      __onNativeMacSystemAudioReady?: (ready: boolean) => void;
      __onNativeMacSystemAudioError?: (msg: string) => void;
      __onNativeMacSpeechReady?: (ready: boolean) => void;
      __onNativeMacSpeechTranscript?: (text: string, isFinal: boolean, source?: string) => void;
      __onNativeMacAppActivated?: () => void;
    };
    delete win.__onNativeMacMicAudio;
    delete win.__onNativeMacMicReady;
    delete win.__onNativeMacMicError;
    delete win.__onNativeMacSystemAudio;
    delete win.__onNativeMacSystemAudioReady;
    delete win.__onNativeMacSystemAudioError;
    delete win.__onNativeMacSpeechReady;
    delete win.__onNativeMacSpeechTranscript;
    delete win.__onNativeMacAppActivated;
    nativeSystemQueueRef.current = [];
    nativeSystemSamplesRef.current = 0;
    nativeSystemActiveRef.current = false;
    nativeMicQueueRef.current = [];
    nativeMicSamplesRef.current = 0;
    nativeMicActiveRef.current = false;
    nativeSpeechActiveRef.current = false;

    if (keepAliveSourceRef.current) {
      try {
        keepAliveSourceRef.current.stop();
        keepAliveSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      keepAliveSourceRef.current = null;
    }

    if (processorNodeRef.current) {
      try {
        processorNodeRef.current.onaudioprocess = null;
        processorNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      processorNodeRef.current = null;
    }

    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;

    screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    screenStreamRef.current = null;
    setHasActiveScreenShare(false);
    setHasTabAudioTrack(false);

    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
  }, [closeLiveWs, stopSpeechRecognition]);

  const startSpeechRecognition = useCallback(
    (emitFinalLines: boolean) => {
      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor || speechRecognitionDisabledRef.current) return false;

      const recognition = new Ctor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = mapLanguageToSpeechLocale(languageRef.current);

      recognition.onresult = (event) => {
        if (wsReadyRef.current) return;
        speechRecognitionWorkingRef.current = true;
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const text = result[0]?.transcript ?? '';
          if (result.isFinal) {
            if (emitFinalLines) {
              appendUniqueLine(text, 'mic');
            }
          } else {
            interim += text;
          }
        }
        if (interim.trim()) {
          setInterimText(interim.trim());
        }
      };

      recognition.onerror = (event) => {
        if (
          event.error === 'network' ||
          event.error === 'service-not-allowed' ||
          event.error === 'not-allowed' ||
          event.error === 'audio-capture'
        ) {
          speechRecognitionDisabledRef.current = true;
          stopSpeechRecognition();
        }
      };

      recognition.onend = () => {
        if (
          isListeningRef.current &&
          !speechRecognitionDisabledRef.current &&
          !wsReadyRef.current
        ) {
          try {
            recognition.start();
          } catch {
            // ignore restart race
          }
        }
      };

      try {
        recognition.start();
        recognitionRef.current = recognition;
        // Mark active immediately on start so even the very first sentence uses 0 Gemini tokens
        speechRecognitionWorkingRef.current = true;
        return true;
      } catch {
        speechRecognitionWorkingRef.current = false;
        return false;
      }
    },
    [appendUniqueLine, stopSpeechRecognition]
  );

  const startListening = useCallback(
    async (
      modeOverride?: AudioSourceMode,
      options?: {
        skipDisplayCapture?: boolean;
        fallbackNotice?: string;
        selectedMicIdOverride?: string;
      }
    ): Promise<boolean> => {
      const targetMode = modeOverride ?? audioSourceRef.current;
      const micDeviceId =
        options?.selectedMicIdOverride !== undefined
          ? options.selectedMicIdOverride
          : selectedMicIdRef.current;
      stopListening();
      setSessionSeconds(0);
      setAudioError(null);
      speechRecognitionDisabledRef.current = false;
      // Keep continuous Gemini Live Audio WebSocket disabled to preserve API quota (saves ~85% tokens)
      wsDisabledForSessionRef.current = true;
      wsReconnectAttemptsRef.current = 0;
      wsSilentStallCountRef.current = 0;
      wsActiveVoiceMsRef.current = 0;
      wsLastTranscriptAtRef.current = Date.now();
      nativeSpeechActiveRef.current = false;
      listeningStartedAtRef.current = Date.now();
      transcribeCooldownUntilRef.current = 0;

      if (isNativeMacStealthApp()) {
        postMacStealthCommand({ action: 'requestMicPermission' });
      }

      let micStream: MediaStream | null = null;
      let screenStream: MediaStream | null = null;
      let pendingNotice: string | null = null;
      let useNativeSwiftMic = false;

      const extractErrText = (e: unknown): { name: string; message: string; combined: string } => {
        const obj = e as { name?: unknown; message?: unknown } | null;
        const name =
          e instanceof Error
            ? e.name
            : typeof obj?.name === 'string'
              ? obj.name
              : '';
        const message =
          e instanceof Error
            ? e.message
            : typeof obj?.message === 'string'
              ? obj.message
              : String(e ?? '');
        return { name, message, combined: `${name} ${message}`.trim() };
      };

      const isConstraintError = (e: unknown): boolean => {
        const { combined } = extractErrText(e);
        return /constraint|overconstrained|typeerror|notfound|invalid|notreadable/i.test(combined);
      };

      const acquireMicStream = async (preferRawSpeakerMic: boolean): Promise<MediaStream | null> => {
        if (isNativeMacStealthApp()) {
          // Always use native Swift AVAudioEngine inside Mac Stealth App:
          // avoids WKWebView getUserMedia stalls when unfocused or when Bluetooth headsets switch profiles.
          useNativeSwiftMic = true;
          return null;
        }

        const specificMic = micDeviceId && micDeviceId !== 'default' ? micDeviceId : '';
        const candidates: MediaStreamConstraints[] = [];
        if (specificMic) {
          candidates.push({
            audio: {
              deviceId: { ideal: specificMic },
              echoCancellation: !preferRawSpeakerMic,
              noiseSuppression: !preferRawSpeakerMic,
              autoGainControl: true,
            },
          });
          candidates.push({
            audio: {
              deviceId: { ideal: specificMic },
              echoCancellation: !preferRawSpeakerMic,
            },
          });
        }
        candidates.push({
          audio: {
            echoCancellation: !preferRawSpeakerMic,
            noiseSuppression: !preferRawSpeakerMic,
            autoGainControl: true,
          },
        });
        candidates.push({
          audio: {
            echoCancellation: !preferRawSpeakerMic,
          },
        });
        candidates.push({ audio: true });

        let lastErr: unknown = null;
        for (const constraints of candidates) {
          try {
            return await navigator.mediaDevices.getUserMedia(constraints);
          } catch (err) {
            lastErr = err;
            if (!isConstraintError(err)) {
              throw err;
            }
          }
        }
        throw lastErr ?? new Error('Unable to access microphone.');
      };

      try {
        if (targetMode === 'screen-and-mic') {
          if (options?.skipDisplayCapture) {
            pendingNotice =
              options.fallbackNotice ||
              'Started Mic + Speaker mode. To capture Tab Audio with headphones, click Start Listening inside the Chrome/Brave tab.';
          } else if (isDisplayCaptureBlockedByPolicy()) {
            setDisplayCaptureBlocked(true);
            pendingNotice =
              'Tab/Screen capture is disabled inside this embedded preview iframe. Switched to Mic listening—open in a full browser tab to capture tab/system audio.';
          } else {
            try {
              try {
                screenStream = await navigator.mediaDevices.getDisplayMedia({
                  video: true,
                  audio: {
                    echoCancellation: false,
                    noiseSuppression: false,
                    autoGainControl: false,
                  } as MediaTrackConstraints,
                });
              } catch (constraintErr) {
                if (!isConstraintError(constraintErr)) throw constraintErr;
                screenStream = await navigator.mediaDevices.getDisplayMedia({
                  video: true,
                  audio: true,
                });
              }
              screenStreamRef.current = screenStream;
              setHasActiveScreenShare(screenStream.getVideoTracks().length > 0);
              const audioTracks = screenStream.getAudioTracks();
              setHasTabAudioTrack(audioTracks.length > 0);

              const videoTrack = screenStream.getVideoTracks()[0];
              if (videoTrack) {
                videoTrack.onended = () => {
                  setHasActiveScreenShare(false);
                  setHasTabAudioTrack(false);
                  if (screenStreamRef.current) {
                    screenStreamRef.current = null;
                  }
                };
              }

              if (audioTracks.length === 0) {
                pendingNotice =
                  'No app/tab audio detected. For Google Meet/Zoom Web, check "Also share tab audio". For Zoom/Teams desktop apps, select Entire Screen + "Share system audio" or use Mic Only on speaker.';
              }
            } catch (displayErr) {
              const { combined: displayCombined } = extractErrText(displayErr);
              if (isPolicyError(displayErr)) {
                setDisplayCaptureBlocked(true);
                pendingNotice =
                  'Tab/Screen capture is disabled inside this embedded preview iframe. Switched to Mic listening—open in a full browser tab to capture tab/system audio.';
              } else if (
                /gesture|notallowederror|invalidstateerror|permission/i.test(displayCombined)
              ) {
                pendingNotice =
                  'Tab audio picker needs a direct click in the browser tab—listening on Mic + Speaker for now.';
              } else {
                throw displayErr;
              }
            }
          }

          const gotTabAudio = Boolean(screenStream && screenStream.getAudioTracks().length > 0);
          try {
            micStream = await acquireMicStream(!gotTabAudio);
            micStreamRef.current = micStream;
          } catch (micErr) {
            if (!screenStream) {
              throw micErr;
            }
            pendingNotice = 'Tab/Screen shared without microphone (mic permission unavailable).';
          }
        } else {
          micStream = await acquireMicStream(true);
          micStreamRef.current = micStream;
        }
        void refreshAudioInputs();
      } catch (err) {
        stopListening();
        const { name: errName, message: rawMessage } = extractErrText(err);
        if (
          isNativeMacStealthApp() &&
          /notallowed|permission|denied/i.test(`${errName} ${rawMessage}`)
        ) {
          setAudioError(
            'Enable Microphone for "Meeting Notes" in macOS System Settings > Privacy & Security > Microphone, then tap Listen again.'
          );
        } else {
          setAudioError(rawMessage || 'Unable to access microphone or screen audio.');
        }
        return false;
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended') {
        await Promise.race([
          audioCtx.resume().catch(() => undefined),
          new Promise<void>((resolve) => window.setTimeout(resolve, 900)),
        ]);
      }
      if (audioCtx.state === 'suspended') {
        micStream?.getTracks().forEach((t) => t.stop());
        screenStream?.getTracks().forEach((t) => t.stop());
        void audioCtx.close().catch(() => undefined);
        micStreamRef.current = null;
        screenStreamRef.current = null;
        setAudioError(
          'Browser paused audio in a background tab. Click Start Listening directly or switch to Local Mic in the Stealth window.'
        );
        return false;
      }
      audioCtxRef.current = audioCtx;
      if (isNativeMacStealthApp()) {
        if (audioKeepAliveTimerRef.current !== null) {
          window.clearInterval(audioKeepAliveTimerRef.current);
        }
        audioKeepAliveTimerRef.current = window.setInterval(() => {
          if (isListeningRef.current && audioCtxRef.current?.state === 'suspended') {
            void audioCtxRef.current.resume().catch(() => undefined);
          }
        }, 1500);
      }
      if (pendingNotice) {
        setAudioError(pendingNotice);
      }

      const mixerBus = audioCtx.createGain();
      mixerBus.gain.value = 1.0;

      let micAnalyser: AnalyserNode | null = null;
      if (micStream && micStream.getAudioTracks().length > 0) {
        const micNode = audioCtx.createMediaStreamSource(micStream);
        const highpass = audioCtx.createBiquadFilter();
        highpass.type = 'highpass';
        highpass.frequency.value = 75;
        highpass.Q.value = 0.7;

        micAnalyser = audioCtx.createAnalyser();
        micAnalyser.fftSize = 512;

        const micGain = audioCtx.createGain();
        micGain.gain.value = 1.45;

        micNode.connect(highpass);
        highpass.connect(micAnalyser);
        micAnalyser.connect(micGain);
        micGain.connect(mixerBus);
      }

      const hasTabAudio = Boolean(screenStream && screenStream.getAudioTracks().length > 0);
      liveTurnHasTabAudioRef.current = hasTabAudio;
      let tabAnalyser: AnalyserNode | null = null;
      if (screenStream && hasTabAudio) {
        const tabAudioStream = new MediaStream(screenStream.getAudioTracks());
        const tabNode = audioCtx.createMediaStreamSource(tabAudioStream);

        tabAnalyser = audioCtx.createAnalyser();
        tabAnalyser.fftSize = 512;

        const tabGain = audioCtx.createGain();
        tabGain.gain.value = 2.0;

        tabNode.connect(tabAnalyser);
        tabAnalyser.connect(tabGain);
        tabGain.connect(mixerBus);
      }

      if (!micStream && !hasTabAudio) {
        // Keep ScriptProcessor ticking smoothly in WebKit when audio arrives from native Swift bridges
        const silenceBuffer = audioCtx.createBuffer(1, 512, audioCtx.sampleRate);
        const keepAlive = audioCtx.createBufferSource();
        keepAlive.buffer = silenceBuffer;
        keepAlive.loop = true;
        keepAlive.connect(mixerBus);
        keepAlive.start();
        keepAliveSourceRef.current = keepAlive;
      }

      // ScriptProcessorNode through 0-gain sink keeps processing running reliably
      // in BOTH foreground & background tabs with zero speaker echo
      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      const silentSink = audioCtx.createGain();
      silentSink.gain.value = 0;

      mixerBus.connect(processor);
      processor.connect(silentSink);
      silentSink.connect(audioCtx.destination);
      processorNodeRef.current = processor;

      const micScratch = new Float32Array(512);
      const tabScratch = new Float32Array(512);

      // Local Fallback PCM VAD & Utterance State
      let lookbackQueue: Float32Array[] = [];
      let lookbackSampleCount = 0;
      let utteranceChunks: Float32Array[] = [];
      let utteranceRmsHistory: number[] = [];
      let utteranceSampleCount = 0;
      let inSpeech = false;
      let onsetStreak = 0;
      let silenceMs = 0;
      let activeSpeechMs = 0;
      let noiseFloor = 0.0022;
      let micEnergySum = 0;
      let tabEnergySum = 0;
      let speechStartedAt = 0;
      let utteranceSeq = 0;
      let lastMeterUpdateAt = 0;
      let smoothedMeter = 0;
      let smoothedMicMeter = 0;
      let smoothedSystemMeter = 0;

      const resetUtterance = () => {
        utteranceChunks = [];
        utteranceRmsHistory = [];
        utteranceSampleCount = 0;
        inSpeech = false;
        onsetStreak = 0;
        silenceMs = 0;
        activeSpeechMs = 0;
        micEnergySum = 0;
        tabEnergySum = 0;
      };

      const pickUtteranceSource = (): 'mic' | 'tab-audio' => {
        if (!hasTabAudio && !nativeSystemActiveRef.current) return 'mic';
        if (tabEnergySum >= micEnergySum * 0.75) return 'tab-audio';
        return 'mic';
      };

      isListeningRef.current = true;
      setIsListening(true);

      // Inside Mac Stealth App, start native ScreenCaptureKit system audio so interviewer voices
      // from Google Meet / Zoom / Teams are captured digitally even when wearing Bluetooth headphones
      if (isNativeMacStealthApp()) {
        const win = window as Window & {
          __onNativeMacMicAudio?: (b64: string) => void;
          __onNativeMacMicReady?: (ready: boolean) => void;
          __onNativeMacMicError?: (msg: string) => void;
          __onNativeMacSystemAudio?: (b64: string) => void;
          __onNativeMacSystemAudioReady?: (ready: boolean) => void;
          __onNativeMacSystemAudioError?: (msg: string) => void;
          __onNativeMacSpeechReady?: (ready: boolean) => void;
          __onNativeMacSpeechTranscript?: (text: string, isFinal: boolean, source?: string) => void;
          __onNativeMacAppActivated?: () => void;
        };

        // Free on-device Apple Speech framework transcription (0 Gemini API tokens!)
        win.__onNativeMacSpeechReady = (ready: boolean) => {
          if (!isListeningRef.current) return;
          nativeSpeechActiveRef.current = ready;
        };
        win.__onNativeMacSpeechTranscript = (text: string, isFinal: boolean, src?: string) => {
          if (!isListeningRef.current) return;
          const cleaned = (text || '').trim();
          if (!cleaned) return;
          const lineSource: 'mic' | 'tab-audio' = src === 'tab-audio' ? 'tab-audio' : 'mic';
          if (isFinal) {
            setInterimText('');
            appendUniqueLine(cleaned, lineSource);
          } else {
            setInterimText(cleaned);
          }
        };
        postMacStealthCommand({
          action: 'startNativeSpeech',
          locale: mapLanguageToSpeechLocale(languageRef.current),
        });

        if (useNativeSwiftMic) {
          win.__onNativeMacMicReady = (ready: boolean) => {
            if (!isListeningRef.current) return;
            nativeMicActiveRef.current = ready;
            if (ready) {
              setAudioError(null);
            }
          };
          win.__onNativeMacMicError = (msg: string) => {
            if (msg && isListeningRef.current) {
              setAudioError(msg);
            }
          };
          win.__onNativeMacMicAudio = (b64: string) => {
            if (!isListeningRef.current || !b64) return;
            try {
              const samples = decodePcm16Base64ToFloat32(b64);
              nativeMicQueueRef.current.push(samples);
              nativeMicSamplesRef.current += samples.length;
              nativeMicLastPushAtRef.current = Date.now();
              while (
                nativeMicSamplesRef.current > TARGET_SAMPLE_RATE * 2 &&
                nativeMicQueueRef.current.length > 1
              ) {
                const dropped = nativeMicQueueRef.current.shift();
                if (dropped) nativeMicSamplesRef.current -= dropped.length;
              }
            } catch {
              // ignore decode glitch
            }
          };
          postMacStealthCommand({ action: 'startNativeMic' });
        }

        win.__onNativeMacSystemAudioReady = (ready: boolean) => {
          if (!isListeningRef.current) return;
          nativeSystemActiveRef.current = ready;
          if (ready) {
            liveTurnHasTabAudioRef.current = true;
            setHasTabAudioTrack(true);
            setAudioError(null);
          } else {
            setHasTabAudioTrack(false);
          }
        };
        win.__onNativeMacSystemAudioError = (msg: string) => {
          if (msg && isListeningRef.current) {
            setAudioError(msg);
          }
        };
        win.__onNativeMacAppActivated = () => {
          if (isListeningRef.current && audioCtxRef.current?.state === 'suspended') {
            void audioCtxRef.current.resume().catch(() => undefined);
          }
          if (isListeningRef.current && !nativeSystemActiveRef.current) {
            postMacStealthCommand({ action: 'startSystemAudio' });
          }
          if (isListeningRef.current && useNativeSwiftMic && !nativeMicActiveRef.current) {
            postMacStealthCommand({ action: 'startNativeMic' });
          }
          if (isListeningRef.current && !nativeSpeechActiveRef.current) {
            postMacStealthCommand({
              action: 'startNativeSpeech',
              locale: mapLanguageToSpeechLocale(languageRef.current),
            });
          }
        };
        win.__onNativeMacSystemAudio = (b64: string) => {
          if (!isListeningRef.current || !b64) return;
          try {
            const samples = decodePcm16Base64ToFloat32(b64);
            nativeSystemQueueRef.current.push(samples);
            nativeSystemSamplesRef.current += samples.length;
            nativeSystemLastPushAtRef.current = Date.now();
            while (
              nativeSystemSamplesRef.current > TARGET_SAMPLE_RATE * 2 &&
              nativeSystemQueueRef.current.length > 1
            ) {
              const dropped = nativeSystemQueueRef.current.shift();
              if (dropped) nativeSystemSamplesRef.current -= dropped.length;
            }
          } catch {
            // ignore decode glitch
          }
        };
        postMacStealthCommand({ action: 'startSystemAudio' });
      }

      // Free Browser Web Speech API for Web App Mic/Speakers mode (0 Gemini tokens!)
      if (!hasTabAudio && !isNativeMacStealthApp()) {
        startSpeechRecognition(true);
      }

      processor.onaudioprocess = (event) => {
        if (!isListeningRef.current) return;

        const inputChannel = event.inputBuffer.getChannelData(0);
        const micPcm16k = downsampleTo16k(inputChannel, audioCtx.sampleRate);
        const now = Date.now();
        const needed = micPcm16k.length;

        let nativeMicRms = 0;
        if (
          useNativeSwiftMic &&
          (nativeMicSamplesRef.current >= needed ||
            (nativeMicSamplesRef.current > 0 && now - nativeMicLastPushAtRef.current > 95))
        ) {
          let written = 0;
          while (written < needed && nativeMicQueueRef.current.length > 0) {
            const head = nativeMicQueueRef.current[0];
            const take = Math.min(head.length, needed - written);
            micPcm16k.set(head.subarray(0, take), written);
            written += take;
            if (take >= head.length) {
              nativeMicQueueRef.current.shift();
            } else {
              nativeMicQueueRef.current[0] = head.subarray(take);
            }
            nativeMicSamplesRef.current = Math.max(0, nativeMicSamplesRef.current - take);
          }
          nativeMicRms = computeRms(micPcm16k);
        }

        let pcm16k = micPcm16k;
        let sysRms = 0;

        const shouldDrainNative =
          nativeSystemSamplesRef.current >= needed ||
          (nativeSystemSamplesRef.current > 0 && now - nativeSystemLastPushAtRef.current > 95);

        if (shouldDrainNative) {
          const sysBuf = new Float32Array(needed);
          let written = 0;
          while (written < needed && nativeSystemQueueRef.current.length > 0) {
            const head = nativeSystemQueueRef.current[0];
            const take = Math.min(head.length, needed - written);
            sysBuf.set(head.subarray(0, take), written);
            written += take;
            if (take >= head.length) {
              nativeSystemQueueRef.current.shift();
            } else {
              nativeSystemQueueRef.current[0] = head.subarray(take);
            }
            nativeSystemSamplesRef.current = Math.max(0, nativeSystemSamplesRef.current - take);
          }
          sysRms = computeRms(sysBuf);
          const mixed = new Float32Array(needed);
          for (let i = 0; i < needed; i += 1) {
            let v = micPcm16k[i] + sysBuf[i] * 1.75;
            if (v > 0.98) v = 0.98;
            else if (v < -0.98) v = -0.98;
            mixed[i] = v;
          }
          pcm16k = mixed;
        }

        const frameRms = computeRms(pcm16k);
        const frameMs = (pcm16k.length / TARGET_SAMPLE_RATE) * 1000;

        const micRms = micAnalyser
          ? computeAnalyserRms(micAnalyser, micScratch)
          : nativeMicRms;
        const tabRms = Math.max(computeAnalyserRms(tabAnalyser, tabScratch), sysRms);

        if (now - lastMeterUpdateAt >= 65) {
          lastMeterUpdateAt = now;
          const levelSource = Math.max(frameRms, micRms, tabRms);
          const scaled = Math.min(100, Math.round(levelSource * 550));
          smoothedMeter = Math.round(smoothedMeter * 0.4 + scaled * 0.6);
          setAudioLevel(smoothedMeter);

          const scaledMic = Math.min(100, Math.round(micRms * 550));
          smoothedMicMeter = Math.round(smoothedMicMeter * 0.4 + scaledMic * 0.6);
          setMicLevel(smoothedMicMeter);

          const scaledSys = Math.min(100, Math.round(tabRms * 650));
          smoothedSystemMeter = Math.round(smoothedSystemMeter * 0.4 + scaledSys * 0.6);
          setSystemAudioLevel(smoothedSystemMeter);
        }

        // If free native macOS Apple Speech is active (or still initializing in the first 3.5s on Mac),
        // skip Gemini audio transcription completely (0 Gemini tokens!)
        const awaitingNativeSpeechInit =
          isNativeMacStealthApp() && now - listeningStartedAtRef.current < 3500;
        if (nativeSpeechActiveRef.current || awaitingNativeSpeechInit) {
          if (inSpeech) resetUtterance();
          return;
        }

        // Strict adaptive threshold so room hum/breathing never triggers paid Gemini audio calls
        const speechThreshold = Math.max(0.0042, noiseFloor * 1.85);

        // FALLBACK PATH: Ultra-lean 16kHz PCM VAD + /api/transcribe (final utterances ONLY, zero interim calls)
        if (!inSpeech) {
          lookbackQueue.push(pcm16k);
          lookbackSampleCount += pcm16k.length;
          while (lookbackSampleCount > LOOKBACK_SAMPLES && lookbackQueue.length > 1) {
            const removed = lookbackQueue.shift();
            if (removed) lookbackSampleCount -= removed.length;
          }

          if (frameRms >= speechThreshold || tabRms >= 0.0032) {
            onsetStreak += 1;
            if (onsetStreak >= 3 || frameRms >= speechThreshold * 1.7 || tabRms >= 0.0045) {
              inSpeech = true;
              utteranceSeq += 1;
              activeUtteranceSeqRef.current = utteranceSeq;
              speechStartedAt = now - 250;
              utteranceChunks = [...lookbackQueue];
              utteranceRmsHistory = lookbackQueue.map((c) => computeRms(c));
              utteranceSampleCount = lookbackSampleCount;
              lookbackQueue = [];
              lookbackSampleCount = 0;
              silenceMs = 0;
              activeSpeechMs = frameMs;
              micEnergySum = micRms;
              tabEnergySum = tabRms;
            }
          } else {
            onsetStreak = 0;
            noiseFloor = Math.min(0.006, Math.max(0.0018, noiseFloor * 0.96 + frameRms * 0.04));
          }
          return;
        }

        utteranceChunks.push(pcm16k);
        utteranceRmsHistory.push(frameRms);
        utteranceSampleCount += pcm16k.length;

        if (frameRms >= speechThreshold * 0.75 || tabRms >= 0.0026) {
          silenceMs = 0;
          activeSpeechMs += frameMs;
          micEnergySum += micRms;
          tabEnergySum += tabRms;
        } else {
          silenceMs += frameMs;
        }

        const utteranceMs = (utteranceSampleCount / TARGET_SAMPLE_RATE) * 1000;
        const skipFinalBecauseFreeSpeechWorks =
          nativeSpeechActiveRef.current ||
          (!hasTabAudio &&
            speechRecognitionWorkingRef.current &&
            !speechRecognitionDisabledRef.current);

        if (silenceMs >= PAUSE_FLUSH_MS) {
          if (!skipFinalBecauseFreeSpeechWorks && activeSpeechMs >= MIN_ACTIVE_SPEECH_MS) {
            const finalizedSamples = concatChunks(utteranceChunks);
            const src = pickUtteranceSource();
            const seq = utteranceSeq;
            const started = speechStartedAt;
            resetUtterance();
            void transcribePcmSamples(finalizedSamples, src, {
              isInterim: false,
              utteranceSeq: seq,
              startedAt: started,
            });
          } else {
            resetUtterance();
          }
          return;
        }

        if (utteranceMs >= MAX_UTTERANCE_MS) {
          const searchWindowFrames = Math.min(utteranceChunks.length - 4, 34);
          let bestIdx = utteranceChunks.length - 1;
          let lowestRms = Number.POSITIVE_INFINITY;
          const startIdx = Math.max(4, utteranceChunks.length - searchWindowFrames);
          for (let i = startIdx; i < utteranceChunks.length - 2; i += 1) {
            if (utteranceRmsHistory[i] < lowestRms) {
              lowestRms = utteranceRmsHistory[i];
              bestIdx = i;
            }
          }

          const headChunks = utteranceChunks.slice(0, bestIdx + 1);
          const tailChunks = utteranceChunks.slice(Math.max(0, bestIdx - 2));
          const tailRms = utteranceRmsHistory.slice(Math.max(0, bestIdx - 2));

          if (!skipFinalBecauseFreeSpeechWorks && activeSpeechMs >= MIN_ACTIVE_SPEECH_MS) {
            const finalizedSamples = concatChunks(headChunks);
            const src = pickUtteranceSource();
            const seq = utteranceSeq;
            const started = speechStartedAt;
            void transcribePcmSamples(finalizedSamples, src, {
              isInterim: false,
              utteranceSeq: seq,
              startedAt: started,
            });
          }

          utteranceSeq += 1;
          activeUtteranceSeqRef.current = utteranceSeq;
          speechStartedAt = now;
          utteranceChunks = tailChunks;
          utteranceRmsHistory = tailRms;
          utteranceSampleCount = tailChunks.reduce((acc, c) => acc + c.length, 0);
          silenceMs = 0;
          activeSpeechMs = 200;
          micEnergySum = micRms;
          tabEnergySum = tabRms;
        }
      };

      return true;
    },
    [connectLiveWs, refreshAudioInputs, startSpeechRecognition, stopListening, transcribePcmSamples]
  );

  const retrySystemAudio = useCallback(() => {
    if (!isNativeMacStealthApp() || !isListeningRef.current) return;
    setAudioError(null);
    postMacStealthCommand({ action: 'startSystemAudio' });
  }, []);

  const captureActiveScreenFrame = useCallback(async (): Promise<string | null> => {
    if (screenStreamRef.current) {
      const frame = await captureFrameFromStream(screenStreamRef.current);
      if (frame) return frame;
    }

    if (isDisplayCaptureBlockedByPolicy() || !navigator.mediaDevices?.getDisplayMedia) {
      setDisplayCaptureBlocked(true);
      throw new Error('DISPLAY_CAPTURE_POLICY_BLOCKED');
    }

    try {
      const tempStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      screenStreamRef.current = tempStream;
      setHasActiveScreenShare(true);
      const track = tempStream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          setHasActiveScreenShare(false);
          setHasTabAudioTrack(false);
          screenStreamRef.current = null;
        };
      }
      return captureFrameFromStream(tempStream);
    } catch (err) {
      if (isPolicyError(err)) {
        setDisplayCaptureBlocked(true);
        throw new Error('DISPLAY_CAPTURE_POLICY_BLOCKED');
      }
      throw err;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopListening();
    };
  }, [stopListening]);

  return {
    isListening,
    sessionSeconds,
    audioLevel,
    micLevel,
    systemAudioLevel,
    audioInputs,
    refreshAudioInputs,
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
  };
}
