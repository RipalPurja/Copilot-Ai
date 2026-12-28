import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  AnswerStyle,
  CompanionCommand,
  CompanionStatePayload,
  GeminiModel,
  TranscriptLine,
  UserProfile,
} from './src/types/copilot.ts';
import { buildMacStealthInstallerScript } from './src/lib/macStealth.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_MODELS = new Set<GeminiModel>(['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);

function resolveModel(candidate?: string): GeminiModel {
  if (candidate && ALLOWED_MODELS.has(candidate as GeminiModel)) {
    return candidate as GeminiModel;
  }
  return 'gemini-3.5-flash-lite';
}

let cachedApiKey = '';
let cachedAiClient: GoogleGenAI | null = null;

function getValidatedApiKey(): string | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (apiKey !== cachedApiKey) {
    cachedApiKey = apiKey;
    cachedAiClient = null;
  }
  return apiKey;
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = getValidatedApiKey();
  if (!apiKey) return null;
  if (!cachedAiClient) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAiClient;
}

function extractErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const outer = JSON.parse(raw) as { error?: { message?: string } | string };
    if (typeof outer?.error === 'string') return outer.error;
    if (outer?.error?.message) {
      try {
        const inner = JSON.parse(outer.error.message) as { error?: { message?: string } };
        if (inner?.error?.message) return inner.error.message;
      } catch {
        return outer.error.message;
      }
    }
  } catch {
    // not JSON
  }
  return raw;
}

function isTransientError(err: unknown): boolean {
  const msg = extractErrorMessage(err);
  return (
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('500') ||
    msg.includes('429') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('INTERNAL') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('Quota exceeded') ||
    msg.includes('high demand') ||
    msg.includes('rate limit') ||
    msg.includes('STREAM_TIMEOUT') ||
    msg.includes('EMPTY_RESPONSE') ||
    /timeout|etimedout|econnreset|fetch failed|socket hang up/i.test(msg)
  );
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label = 'STREAM_TIMEOUT'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label}: Gemini response stalled.`));
    }, timeoutMs);
    promise
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function nextChunkWithTimeout<T>(
  iterator: AsyncIterator<T>,
  timeoutMs: number
): Promise<IteratorResult<T>> {
  return withTimeout(iterator.next(), timeoutMs, 'STREAM_TIMEOUT');
}

const QUOTA_FALLBACK_MODELS: readonly string[] = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite-preview',
  'gemini-3-flash-preview',
];
const modelCooldownUntil = new Map<string, number>();

function isQuotaError(err: unknown): boolean {
  const msg = extractErrorMessage(err);
  return msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('Quota exceeded');
}

function getThinkingConfig(model: string) {
  return {
    thinkingLevel: model === 'gemini-4-hydrogen' ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL,
  };
}

function getQuotaSafeSchedule(primaryModel: GeminiModel): string[] {
  const ordered: string[] = [];
  const pushUnique = (m: string) => {
    if (!ordered.includes(m)) ordered.push(m);
  };
  pushUnique(primaryModel);
  for (const fb of QUOTA_FALLBACK_MODELS) {
    pushUnique(fb);
  }
  const now = Date.now();
  const ready = ordered.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
  return ready.length > 0 ? ready : ordered;
}

async function withModelFallback<T>(
  primaryModel: GeminiModel,
  fn: (model: string) => Promise<T>,
  attemptTimeoutMs = 15000
): Promise<T> {
  const schedule = getQuotaSafeSchedule(primaryModel);

  let lastErr: unknown;
  for (const model of schedule) {
    try {
      return await withTimeout(fn(model), attemptTimeoutMs, 'STREAM_TIMEOUT');
    } catch (err) {
      lastErr = err;
      if (isQuotaError(err)) {
        modelCooldownUntil.set(model, Date.now() + 10 * 60 * 1000);
        continue;
      }
      if (!isTransientError(err)) {
        throw err;
      }
    }
  }
  throw lastErr;
}

async function streamWithModelFallback(
  req: Request,
  res: Response,
  primaryModel: GeminiModel,
  createStream: (model: string) => Promise<AsyncIterable<{ text?: string }>>
): Promise<string> {
  const schedule = getQuotaSafeSchedule(primaryModel);

  let clientClosed = false;
  const onClose = () => {
    if (!res.writableEnded) {
      clientClosed = true;
    }
  };
  res.on('close', onClose);

  const keepAlive = setInterval(() => {
    if (!clientClosed && !res.writableEnded) {
      res.write(': keepalive\n\n');
    }
  }, 8000);

  let lastErr: unknown;
  try {
    for (const model of schedule) {
      if (clientClosed || res.writableEnded) return '';

      let emittedAny = false;
      let fullText = '';
      try {
        const connectTimeoutMs = model === 'gemini-4-hydrogen' ? 7500 : 12000;
        const stream = await withTimeout(createStream(model), connectTimeoutMs, 'STREAM_TIMEOUT');
        const iterator = stream[Symbol.asyncIterator]();
        while (!clientClosed && !res.writableEnded) {
          const timeoutMs = emittedAny
            ? 16000
            : model === 'gemini-4-hydrogen'
              ? 8500
              : 14000;
          const next = await nextChunkWithTimeout(iterator, timeoutMs);
          if (next.done) break;
          const text = next.value?.text;
          if (text) {
            emittedAny = true;
            fullText += text;
            sendSse(res, { text });
          }
        }
        if (clientClosed || res.writableEnded) return fullText;
        if (!emittedAny) {
          throw new Error('EMPTY_RESPONSE: Model returned no text.');
        }
        return fullText;
      } catch (err) {
        lastErr = err;
        if (isQuotaError(err)) {
          modelCooldownUntil.set(model, Date.now() + 10 * 60 * 1000);
        }
        if (clientClosed || res.writableEnded) return fullText;
        if (emittedAny || !isTransientError(err)) {
          throw err;
        }
      }
    }
    throw lastErr;
  } finally {
    clearInterval(keepAlive);
    res.off('close', onClose);
  }
}

function formatApiError(err: unknown): { status: number; message: string } {
  console.error('[Gemini API Error]', err);
  const raw = extractErrorMessage(err);
  if (raw.includes('STREAM_TIMEOUT')) {
    return {
      status: 504,
      message: 'AI response timed out due to network or model delay. Please tap Answer / Retry.',
    };
  }
  if (raw.includes('EMPTY_RESPONSE')) {
    return {
      status: 502,
      message: 'AI returned an empty response. Please tap Answer / Retry.',
    };
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('INVALID_ARGUMENT') || /\b400\b/.test(raw)) {
    return {
      status: 400,
      message: 'Invalid Gemini API request or key. Please verify GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  if (raw.includes('PERMISSION_DENIED') || /\b403\b/.test(raw)) {
    return {
      status: 403,
      message: 'Permission denied by Gemini API. Check your API key in Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || /\b429\b/.test(raw) || raw.includes('Quota exceeded')) {
    return {
      status: 429,
      message: 'Gemini API quota limit reached. Wait 1 minute (or check quota in AI Studio) and tap Answer again.',
    };
  }
  if (raw.includes('NOT_FOUND') || /\b404\b/.test(raw)) {
    return {
      status: 404,
      message: `Requested Gemini model was not found: ${raw}`,
    };
  }
  if (raw.includes('503') || raw.includes('UNAVAILABLE')) {
    return {
      status: 503,
      message: 'Gemini is temporarily experiencing high demand. Please retry in a moment.',
    };
  }
  return {
    status: 500,
    message: raw || 'Unexpected server error while calling Gemini API.',
  };
}

function initSse(res: Response) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
}

function sendSse(res: Response, payload: Record<string, unknown>) {
  if (!res.writableEnded) {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  }
}

function compactText(text: string | undefined, maxChars: number): string {
  if (!text) return '';
  return text
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim()
    .slice(0, maxChars);
}

function questionNeedsPersonalContext(
  question: string,
  style: AnswerStyle,
  company?: string
): boolean {
  if (style === 'STAR Method') return true;
  const q = question.toLowerCase();
  if (company && company.trim().length >= 2 && q.includes(company.trim().toLowerCase())) {
    return true;
  }
  return /\b(you|your|yourself|tell me about|experience|project|projects|resume|cv|background|previous|worked|working|challenge|conflict|weakness|strength|why .* (company|role|us|join|leave)|led|lead|built|team|mistake|failure|proud|career|salary|notice|introduce|walk me through|manage|difficult|situation|accomplishment|achievement|biggest|recent|current role|day to day)\b/i.test(
    q
  );
}

function buildStyleGuidance(style: AnswerStyle): string {
  switch (style) {
    case 'Natural Spoken':
      return '1-2 short natural first-person spoken paragraphs (55-85 words). NO bullets, NO lists, NO headings.';
    case 'Concise Bullets':
      return '1-line summary + 3 short bold bullets (55-85 words).';
    case 'STAR Method':
      return 'Compact spoken STAR story in 2 short paragraphs (75-100 words).';
    case 'Deep Technical':
      return '2 short technical paragraphs (85-115 words) covering mechanics and trade-offs. No bullets.';
    case 'Glance Diagram':
      return '1-line summary + tiny ASCII flow in ```text block + 1 short closing sentence.';
  }
}

function buildCandidateSystemPrompt(
  profile: Partial<UserProfile>,
  style: AnswerStyle,
  question = '',
  includeFullContext?: boolean
): string {
  const role = compactText(profile.targetRole, 80) || 'Software Engineer';
  const company = compactText(profile.targetCompany, 60);
  const language = profile.language || 'English';
  const customInstructions = compactText(profile.customInstructions, 280);

  const nonEnglishWritten = new Set([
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
  ]);

  const languageRule = nonEnglishWritten.has(language)
    ? `Reply in ${language} (technical terms in English).`
    : language === 'Multilingual' || language === 'Auto-Detect (52+ Languages)'
      ? 'Match question language (technical terms in English).'
      : language === 'Indian English'
        ? 'Reply in natural Indian English.'
        : 'Reply in clear English.';

  const lines = [
    `Interview copilot for ${role}${company ? ` (${company})` : ''}. ${languageRule}`,
    `Format: ${buildStyleGuidance(style)} Start directly, zero preamble.`,
  ];

  if (customInstructions) {
    lines.push(`Rules: ${customInstructions}`);
  }

  const attachPersonal =
    includeFullContext !== undefined
      ? includeFullContext
      : questionNeedsPersonalContext(question, style, company);

  if (attachPersonal) {
    const jd = compactText(profile.jobDescription, 350);
    const resume = compactText(profile.resumeText, 1300);
    const refDocs = compactText(profile.referenceDocumentsText, 500);
    if (jd) lines.push(`JD: ${jd}`);
    if (resume) lines.push(`Resume: ${resume}`);
    if (refDocs) lines.push(`Notes: ${refDocs}`);
  }

  return lines.join('\n');
}

const app = express();
app.use(express.json({ limit: '25mb' }));
app.use((_req, res, next) => {
  res.setHeader('Permissions-Policy', 'display-capture=*, microphone=*');
  next();
});

app.get('/api/health', (_req: Request, res: Response) => {
  const ai = getAiClient();
  res.json({
    ok: true,
    hasApiKey: Boolean(ai),
  });
});

function isWavSilent(base64Data: string): boolean {
  try {
    const buf = Buffer.from(base64Data, 'base64');
    if (buf.length <= 44) return true;
    // Verify RIFF/WAVE header before reading 16-bit PCM samples
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
      return false;
    }
    let dataOffset = 12;
    while (dataOffset + 8 <= buf.length) {
      const chunkId = buf.toString('ascii', dataOffset, dataOffset + 4);
      const chunkSize = buf.readUInt32LE(dataOffset + 4);
      if (chunkId === 'data') {
        const start = dataOffset + 8;
        const end = Math.min(buf.length, start + chunkSize);
        let sumSq = 0;
        let peak = 0;
        let count = 0;
        for (let i = start; i + 1 < end; i += 2) {
          const sample = buf.readInt16LE(i) / 32768;
          const abs = Math.abs(sample);
          if (abs > peak) peak = abs;
          sumSq += sample * sample;
          count += 1;
        }
        if (count < 10400) return true; // Skip clips shorter than 0.65s at 16kHz
        const rms = Math.sqrt(sumSq / count);
        return rms < 0.0045 || peak < 0.018;
      }
      dataOffset += 8 + chunkSize + (chunkSize % 2);
    }
  } catch {
    // Fallback to model if WAV inspection fails
  }
  return false;
}

const HALLUCINATION_PATTERNS = [
  /^\[?(no[_\s-]?speech|silence|noise|inaudible|music|applause|blank[_\s-]?audio)\]?\.?$/i,
  /^(thank you for watching|thanks for watching|please subscribe|subscribe to my channel|you're welcome|bye\.?)$/i,
  /^\d{1,2}:\d{2}(:\d{2})?$/,
];

app.post('/api/transcribe', async (req: Request, res: Response) => {
  const ai = getAiClient();
  if (!ai) {
    res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    return;
  }

  const { audioBase64, mimeType, language } = req.body as {
    audioBase64?: string;
    mimeType?: string;
    language?: string;
  };

  if (!audioBase64 || !mimeType) {
    res.status(400).json({ error: 'audioBase64 and mimeType are required.' });
    return;
  }

  try {
    const cleanBase64 = audioBase64.includes(',') ? audioBase64.split(',')[1] : audioBase64;

    if (mimeType === 'audio/wav' && isWavSilent(cleanBase64)) {
      res.json({ text: '' });
      return;
    }

    const promptText = `Transcribe ${language || 'English'} speech verbatim. Output ONLY spoken words, or [NO_SPEECH] if silent/noise.`;

    const startedAt = Date.now();
    let modelUsed = 'gemini-3.5-flash-lite';
    const response = await withModelFallback(
      'gemini-3.5-flash-lite',
      (activeModel) => {
        modelUsed = activeModel;
        return ai.models.generateContent({
          model: activeModel,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType,
                  data: cleanBase64,
                },
              },
              { text: promptText },
            ],
          },
          config: {
            maxOutputTokens: 90,
            thinkingConfig: getThinkingConfig(activeModel),
          },
        });
      },
      12000
    );
    const responseText = (response.text ?? '').trim();

    const stripped = responseText.replace(/^["']|["']$/g, '').trim();
    const cleaned =
      !stripped ||
      stripped.includes('[NO_SPEECH]') ||
      HALLUCINATION_PATTERNS.some((pattern) => pattern.test(stripped))
        ? ''
        : stripped;

    res.json({
      text: cleaned,
      modelUsed,
      latencyMs: Date.now() - startedAt,
    });
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

// Real-time 2nd-device Phone / Tablet Companion Room Sync (in-memory SSE)
interface CompanionRoom {
  state: CompanionStatePayload | null;
  viewers: Set<Response>;
  hosts: Set<Response>;
  lastActivity: number;
}

const companionRooms = new Map<string, CompanionRoom>();

function getOrCreateRoom(rawCode: string): CompanionRoom {
  const code = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'DEFAULT';
  let room = companionRooms.get(code);
  if (!room) {
    room = {
      state: null,
      viewers: new Set(),
      hosts: new Set(),
      lastActivity: Date.now(),
    };
    companionRooms.set(code, room);
  }
  room.lastActivity = Date.now();
  return room;
}

// Cleanup stale companion rooms every 30 minutes
setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [code, room] of companionRooms.entries()) {
    if (room.lastActivity < cutoff && room.viewers.size === 0 && room.hosts.size === 0) {
      companionRooms.delete(code);
    }
  }
}, 30 * 60 * 1000).unref();

app.get('/api/companion/:code/stream', (req: Request, res: Response) => {
  const rawCode = Array.isArray(req.params.code) ? req.params.code[0] : req.params.code;
  const role = req.query.role === 'host' ? 'host' : 'viewer';
  const room = getOrCreateRoom(rawCode || '');

  initSse(res);
  if (role === 'host') {
    room.hosts.add(res);
    sendSse(res, { type: 'connected', role: 'host', viewerCount: room.viewers.size });
  } else {
    room.viewers.add(res);
    sendSse(res, { type: 'connected', role: 'viewer', viewerCount: room.viewers.size });
    if (room.state) {
      sendSse(res, { type: 'state', payload: room.state });
    }
    for (const host of room.hosts) {
      sendSse(host, { type: 'viewer-count', count: room.viewers.size });
    }
  }

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': ping\n\n');
    }
  }, 20000);

  res.on('close', () => {
    clearInterval(heartbeat);
    room.hosts.delete(res);
    room.viewers.delete(res);
    if (role === 'viewer') {
      for (const host of room.hosts) {
        sendSse(host, { type: 'viewer-count', count: room.viewers.size });
      }
    } else if (role === 'host' && room.hosts.size === 0 && room.state) {
      // Clear stale busy/listening flags when host tab closes so companions never appear frozen
      room.state = {
        ...room.state,
        status: 'idle',
        isListening: false,
        isStreamingLive: false,
        isStreamingScreen: false,
        isStreamingFollowUp: false,
        updatedAt: Date.now(),
      };
      for (const viewer of room.viewers) {
        sendSse(viewer, { type: 'state', payload: room.state });
      }
    }
  });
});

app.post('/api/companion/:code/state', (req: Request, res: Response) => {
  const rawCode = Array.isArray(req.params.code) ? req.params.code[0] : req.params.code;
  const room = getOrCreateRoom(rawCode || '');
  const payload = req.body as CompanionStatePayload;
  room.state = payload;
  for (const viewer of room.viewers) {
    sendSse(viewer, { type: 'state', payload });
  }
  res.json({ ok: true, viewerCount: room.viewers.size });
});

app.post('/api/companion/:code/command', (req: Request, res: Response) => {
  const rawCode = Array.isArray(req.params.code) ? req.params.code[0] : req.params.code;
  const room = getOrCreateRoom(rawCode || '');
  const command = req.body as CompanionCommand;
  for (const host of room.hosts) {
    sendSse(host, { type: 'command', command });
  }
  res.json({ ok: true, hostCount: room.hosts.size });
});

const answerCache = new Map<string, { text: string; createdAt: number }>();
const screenSolveCache = new Map<string, { text: string; createdAt: number }>();

app.post('/api/answer', async (req: Request, res: Response) => {
  const ai = getAiClient();
  if (!ai) {
    res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    return;
  }

  const { transcript, clickedQuestion, profile, style, model, mockMode, bypassCache } = req.body as {
    transcript?: TranscriptLine[];
    clickedQuestion?: string;
    profile?: Partial<UserProfile>;
    style?: AnswerStyle;
    model?: string;
    mockMode?: boolean;
    bypassCache?: boolean;
  };

  const latestLine = (transcript ?? []).slice(-1)[0];
  const primaryQuestion = clickedQuestion?.trim() || latestLine?.text?.trim() || '';

  if (!primaryQuestion) {
    res.status(400).json({ error: 'No transcript or question available yet to answer.' });
    return;
  }

  initSse(res);

  try {
    const selectedModel = resolveModel(model || profile?.model);
    const selectedStyle = style || profile?.answerStyle || 'Natural Spoken';
    const normalizedQ = primaryQuestion
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const cacheKey = [
      normalizedQ,
      selectedStyle,
      profile?.language || 'English',
      profile?.targetRole || '',
      selectedModel,
    ].join('|');

    const cached = !bypassCache ? answerCache.get(cacheKey) : undefined;
    if (cached && Date.now() - cached.createdAt < 30 * 60 * 1000) {
      sendSse(res, { text: cached.text });
      sendSse(res, { done: true });
      res.end();
      return;
    }

    const systemInstruction = buildCandidateSystemPrompt(
      profile ?? {},
      selectedStyle,
      primaryQuestion
    );
    const maxOutputTokens =
      selectedStyle === 'Deep Technical' || selectedStyle === 'Glance Diagram' ? 280 : 185;
    const userPrompt = `${mockMode ? '[Mock] ' : ''}Q: ${primaryQuestion}`;

    const fullText = await streamWithModelFallback(req, res, selectedModel, (activeModel) =>
      ai.models.generateContentStream({
        model: activeModel,
        contents: userPrompt,
        config: {
          systemInstruction,
          maxOutputTokens,
          thinkingConfig: getThinkingConfig(activeModel),
        },
      })
    );

    if (fullText.trim()) {
      answerCache.set(cacheKey, { text: fullText, createdAt: Date.now() });
      if (answerCache.size > 60) {
        const firstKey = answerCache.keys().next().value;
        if (firstKey) answerCache.delete(firstKey);
      }
    }

    sendSse(res, { done: true });
    res.end();
  } catch (err) {
    const formatted = formatApiError(err);
    sendSse(res, { error: formatted.message });
    res.end();
  }
});

app.post('/api/solve-screen', async (req: Request, res: Response) => {
  const ai = getAiClient();
  if (!ai) {
    res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    return;
  }

  const { imageBase64, mimeType, prompt, profile, model } = req.body as {
    imageBase64?: string;
    mimeType?: string;
    prompt?: string;
    profile?: Partial<UserProfile>;
    model?: string;
  };

  if (!imageBase64 || !mimeType) {
    res.status(400).json({ error: 'Screenshot image data is required.' });
    return;
  }

  initSse(res);

  try {
    const selectedModel = resolveModel(model || profile?.model);
    const cleanBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
    const role = compactText(profile?.targetRole, 60) || 'Software Engineer';
    const language = profile?.language || 'English';

    const imgHash = crypto
      .createHash('sha256')
      .update(cleanBase64)
      .update(`|${prompt?.trim() || ''}|${language}|${selectedModel}`)
      .digest('hex')
      .slice(0, 24);

    const cachedScreen = screenSolveCache.get(imgHash);
    if (cachedScreen && Date.now() - cachedScreen.createdAt < 15 * 60 * 1000) {
      sendSse(res, { text: cachedScreen.text });
      sendSse(res, { done: true });
      res.end();
      return;
    }

    const systemInstruction = [
      `Coding interview copilot (${role}). Reply in ${language} (code in English). Be concise.`,
      'Use exact headings:',
      '## Brief Approach (2-3 crisp sentences)',
      '## Optimal Code (clean fenced code block)',
      '## Time & Space Complexity (1 short line)',
    ].join('\n');

    const userText = prompt?.trim()
      ? `Note: ${prompt.trim().slice(0, 200)}\nSolve this screenshot.`
      : 'Solve the problem shown in this screenshot.';

    const fullText = await streamWithModelFallback(req, res, selectedModel, (activeModel) =>
      ai.models.generateContentStream({
        model: activeModel,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: cleanBase64,
              },
            },
            { text: userText },
          ],
        },
        config: {
          systemInstruction,
          maxOutputTokens: 700,
          thinkingConfig: getThinkingConfig(activeModel),
        },
      })
    );

    if (fullText.trim()) {
      screenSolveCache.set(imgHash, { text: fullText, createdAt: Date.now() });
      if (screenSolveCache.size > 15) {
        const firstKey = screenSolveCache.keys().next().value;
        if (firstKey) screenSolveCache.delete(firstKey);
      }
    }

    sendSse(res, { done: true });
    res.end();
  } catch (err) {
    const formatted = formatApiError(err);
    sendSse(res, { error: formatted.message });
    res.end();
  }
});

app.post('/api/followup', async (req: Request, res: Response) => {
  const ai = getAiClient();
  if (!ai) {
    res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    return;
  }

  const { messages, activeContext, profile, model } = req.body as {
    messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
    activeContext?: string;
    profile?: Partial<UserProfile>;
    model?: string;
  };

  if (!messages || messages.length === 0) {
    res.status(400).json({ error: 'Follow-up prompt is required.' });
    return;
  }

  initSse(res);

  try {
    const selectedModel = resolveModel(model || profile?.model);
    const lastUserMsg = messages.slice(-1)[0]?.content || '';
    const systemInstruction = [
      buildCandidateSystemPrompt(
        profile ?? {},
        profile?.answerStyle || 'Natural Spoken',
        lastUserMsg,
        false
      ),
      activeContext?.trim() ? `Context:\n${compactText(activeContext, 900)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const contents = messages.slice(-3).map((msg) => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: compactText(msg.content, 450) }],
    }));

    await streamWithModelFallback(req, res, selectedModel, (activeModel) =>
      ai.models.generateContentStream({
        model: activeModel,
        contents,
        config: {
          systemInstruction,
          maxOutputTokens: 200,
          thinkingConfig: getThinkingConfig(activeModel),
        },
      })
    );

    sendSse(res, { done: true });
    res.end();
  } catch (err) {
    const formatted = formatApiError(err);
    sendSse(res, { error: formatted.message });
    res.end();
  }
});

app.post('/api/mock-question', async (req: Request, res: Response) => {
  const ai = getAiClient();
  if (!ai) {
    res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    return;
  }

  const { profile, model, category, previousQuestions } = req.body as {
    profile?: Partial<UserProfile>;
    model?: string;
    category?: string;
    previousQuestions?: string[];
  };

  try {
    const selectedModel = resolveModel(model || profile?.model);
    const role = compactText(profile?.targetRole, 60) || 'Software Engineer';
    const company = compactText(profile?.targetCompany, 50);
    const resume = compactText(profile?.resumeText, 700);
    const prev = (previousQuestions ?? []).slice(-4).join('; ');

    const prompt = [
      `Ask 1 realistic ${category || 'Technical/Behavioral'} interview question for ${role}${company ? ` at ${company}` : ''}.`,
      resume ? `Resume: ${resume}` : '',
      prev ? `Avoid: ${prev}` : '',
      'Output ONLY the 1-sentence question.',
    ]
      .filter(Boolean)
      .join('\n');

    const response = await withModelFallback(selectedModel, (activeModel) =>
      ai.models.generateContent({
        model: activeModel,
        contents: prompt,
        config: {
          maxOutputTokens: 65,
          thinkingConfig: getThinkingConfig(activeModel),
        },
      })
    );

    res.json({ question: (response.text ?? '').trim().replace(/^["']|["']$/g, '') });
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

function decodeWordDocumentXml(xmlBuf: Buffer): string {
  return xmlBuf
    .toString('utf8')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<w:tab\/>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractDocxText(zipBuffer: Buffer): string {
  // Primary: parse ZIP Central Directory (handles Google Docs / Word / Pages files that use bit-3 data descriptors where local header compressedSize == 0)
  const minEocdOffset = Math.max(0, zipBuffer.length - 65557);
  for (let eocd = zipBuffer.length - 22; eocd >= minEocdOffset; eocd -= 1) {
    if (zipBuffer.readUInt32LE(eocd) !== 0x06054b50) continue;
    const cdSize = zipBuffer.readUInt32LE(eocd + 12);
    const cdOffset = zipBuffer.readUInt32LE(eocd + 16);
    if (cdOffset + cdSize > zipBuffer.length) break;

    let pos = cdOffset;
    const cdEnd = cdOffset + cdSize;
    while (pos + 46 <= cdEnd) {
      if (zipBuffer.readUInt32LE(pos) !== 0x02014b50) break;
      const method = zipBuffer.readUInt16LE(pos + 10);
      const compressedSize = zipBuffer.readUInt32LE(pos + 20);
      const fileNameLen = zipBuffer.readUInt16LE(pos + 28);
      const extraLen = zipBuffer.readUInt16LE(pos + 30);
      const commentLen = zipBuffer.readUInt16LE(pos + 32);
      const localHeaderOffset = zipBuffer.readUInt32LE(pos + 42);
      const fileName = zipBuffer.toString('utf8', pos + 46, pos + 46 + fileNameLen);

      if (
        fileName === 'word/document.xml' &&
        compressedSize > 0 &&
        localHeaderOffset + 30 <= zipBuffer.length &&
        zipBuffer.readUInt32LE(localHeaderOffset) === 0x04034b50
      ) {
        const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
        const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
        if (dataStart + compressedSize <= zipBuffer.length) {
          const slice = zipBuffer.subarray(dataStart, dataStart + compressedSize);
          const xmlBuf = method === 8 ? zlib.inflateRawSync(slice) : slice;
          return decodeWordDocumentXml(xmlBuf);
        }
      }
      pos += 46 + fileNameLen + extraLen + commentLen;
    }
    break;
  }

  // Fallback: scan ZIP local file headers directly
  let offset = 0;
  while (offset + 30 <= zipBuffer.length) {
    if (zipBuffer.readUInt32LE(offset) !== 0x04034b50) {
      offset += 1;
      continue;
    }
    const method = zipBuffer.readUInt16LE(offset + 8);
    const compressedSize = zipBuffer.readUInt32LE(offset + 18);
    const fileNameLen = zipBuffer.readUInt16LE(offset + 26);
    const extraLen = zipBuffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + fileNameLen + extraLen;
    const fileName = zipBuffer.toString('utf8', nameStart, nameStart + fileNameLen);
    if (fileName === 'word/document.xml' && compressedSize > 0 && dataStart + compressedSize <= zipBuffer.length) {
      const slice = zipBuffer.subarray(dataStart, dataStart + compressedSize);
      const xmlBuf = method === 8 ? zlib.inflateRawSync(slice) : slice;
      return decodeWordDocumentXml(xmlBuf);
    }
    offset = compressedSize > 0 ? dataStart + compressedSize : offset + 4;
  }
  return '';
}

app.post('/api/parse-document', async (req: Request, res: Response) => {
  const { fileName, mimeType, fileBase64 } = req.body as {
    fileName?: string;
    mimeType?: string;
    fileBase64?: string;
  };

  if (!fileBase64) {
    res.status(400).json({ error: 'fileBase64 is required.' });
    return;
  }

  try {
    const cleanBase64 = fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64;
    const rawBuf = Buffer.from(cleanBase64, 'base64');
    const lowerName = (fileName || '').toLowerCase();

    if (lowerName.endsWith('.txt') || lowerName.endsWith('.md') || mimeType?.startsWith('text/')) {
      res.json({ text: rawBuf.toString('utf8').trim() });
      return;
    }

    if (
      lowerName.endsWith('.docx') ||
      mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      const docxText = extractDocxText(rawBuf);
      if (docxText) {
        res.json({ text: docxText });
        return;
      }
      res.status(400).json({ error: 'Could not extract readable text from this DOCX file.' });
      return;
    }

    if (lowerName.endsWith('.pdf') || mimeType === 'application/pdf') {
      const ai = getAiClient();
      if (!ai) {
        res.status(503).json({ error: 'GEMINI_API_KEY required to parse PDF documents.' });
        return;
      }
      const response = await withModelFallback('gemini-3.5-flash-lite', (activeModel) =>
        ai.models.generateContent({
          model: activeModel,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: 'application/pdf',
                  data: cleanBase64,
                },
              },
              {
                text: 'Extract clean plain text from this resume/document. No commentary.',
              },
            ],
          },
          config: {
            maxOutputTokens: 1500,
            thinkingConfig: getThinkingConfig(activeModel),
          },
        })
      );
      res.json({ text: (response.text ?? '').trim() });
      return;
    }

    res.status(400).json({ error: 'Supported document types: .pdf, .docx, .txt, .md' });
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.get('/api/mac-stealth.sh', (req: Request, res: Response) => {
  const rawCode = typeof req.query.code === 'string' ? req.query.code : 'COPILOT';
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto =
    typeof forwardedProto === 'string'
      ? forwardedProto.split(',')[0].trim()
      : req.protocol || 'https';
  const host = req.headers['x-forwarded-host'] || req.get('host') || `localhost:${PORT}`;
  const origin = `${proto}://${host}`;
  const script = buildMacStealthInstallerScript(origin, rawCode);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.send(script);
});

async function startServer() {
  app.use((req, res, next) => {
    if (
      req.method === 'GET' &&
      (req.path === '/' ||
        req.path === '/index.html' ||
        req.query.macApp === '1' ||
        Boolean(req.headers.accept && req.headers.accept.includes('text/html')))
    ) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    next();
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request, socket, head) => {
    const urlPath = request.url?.split('?')[0];
    if (urlPath !== '/ws/transcribe') {
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (clientWs: WebSocket) => {
    // Live streaming audio WS disabled at server level so even stale cached clients cannot burn Gemini quota
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(
        JSON.stringify({
          type: 'fallback',
          reason: 'Quota-saver mode: continuous live audio streaming disabled.',
        })
      );
      clientWs.close();
    }
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Copilot AI server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
