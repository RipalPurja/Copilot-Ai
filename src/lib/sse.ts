export interface StreamSseOptions {
  url: string;
  body: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  onChunk: (text: string) => void;
  onDone?: () => void;
  onError: (message: string) => void;
}

export async function streamSse({
  url,
  body,
  signal,
  timeoutMs = 32000,
  onChunk,
  onDone,
  onError,
}: StreamSseOptions): Promise<void> {
  const internalController = new AbortController();
  let timedOut = false;
  let watchdogTimer: number | null = null;

  const clearWatchdog = () => {
    if (watchdogTimer !== null) {
      window.clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
  };

  const resetWatchdog = () => {
    clearWatchdog();
    watchdogTimer = window.setTimeout(() => {
      timedOut = true;
      internalController.abort();
    }, timeoutMs);
  };

  const onExternalAbort = () => {
    clearWatchdog();
    internalController.abort();
  };

  if (signal?.aborted) {
    return;
  }
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    resetWatchdog();
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: internalController.signal,
    });

    if (!response.ok) {
      clearWatchdog();
      let msg = `Request failed (${response.status})`;
      try {
        const errJson = (await response.json()) as { error?: string };
        if (errJson.error) msg = errJson.error;
      } catch {
        // fallback message
      }
      onError(msg);
      return;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      clearWatchdog();
      onError('Streaming is not supported in this browser.');
      return;
    }

    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      resetWatchdog();
      const { value, done } = await reader.read();
      if (done) break;

      resetWatchdog();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(':')) continue;
        if (!trimmed.startsWith('data:')) continue;
        const jsonStr = trimmed.slice(5).trim();
        if (!jsonStr) continue;

        try {
          const payload = JSON.parse(jsonStr) as {
            text?: string;
            done?: boolean;
            error?: string;
          };
          if (payload.error) {
            clearWatchdog();
            onError(payload.error);
            return;
          }
          if (payload.text) {
            onChunk(payload.text);
          }
          if (payload.done) {
            clearWatchdog();
            onDone?.();
            return;
          }
        } catch {
          // Ignore malformed partial SSE line
        }
      }
    }

    clearWatchdog();
    onDone?.();
  } catch (err) {
    clearWatchdog();
    if (timedOut) {
      onError('AI response timed out. Please tap Answer or Retry.');
      return;
    }
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      return;
    }
    onError(err instanceof Error ? err.message : 'Network error during streaming.');
  } finally {
    clearWatchdog();
    signal?.removeEventListener('abort', onExternalAbort);
  }
}
