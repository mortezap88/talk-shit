export const DEFAULT_TRANSCRIBE_RETRY_DELAYS_MS = [600, 1400, 2800, 5000] as const;
export const DEFAULT_TRANSCRIBE_ATTEMPT_TIMEOUT_MS = 45000;

export interface TranscribeWithRetryOptions {
  blob: Blob;
  filename?: string;
  previousTranscript?: string;
  retryDelaysMs?: readonly number[];
  attemptTimeoutMs?: number;
  probeTimeoutMs?: number;
  maxOnlineWaitMs?: number;
  fetchFn?: typeof fetch;
  isNavigatorOnline?: () => boolean;
  waitForOnlineFn?: (maxWaitMs: number) => Promise<boolean>;
  sleepFn?: (ms: number) => Promise<void>;
  onAttemptFailed?: (info: {
    attempt: number;
    maxAttempts: number;
    error: Error;
    willRetry: boolean;
  }) => void;
}

const NON_RETRYABLE_ERROR_RE =
  /API[_\s]*KEY|GEMINI_API_KEY|not configured|Settings\s*>\s*Secrets|Audio file is required|too large|exceeds the 20 MB limit|PERMISSION_DENIED/i;

const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

function isNetworkOrTimeoutError(err: unknown): { isNetwork: boolean; isTimeout: boolean } {
  const name = (err as { name?: string })?.name || '';
  const msg = (err as { message?: string })?.message || String(err || '');
  const isTimeout = name === 'AbortError' || /timed out|timeout/i.test(msg);
  const isNetwork =
    isTimeout ||
    err instanceof TypeError ||
    /failed to fetch|load failed|networkerror|network error|err_network|econnreset|socket|connection was interrupted|could not reach/i.test(
      msg
    );
  return { isNetwork, isTimeout };
}

function defaultWaitForOnline(maxWaitMs: number): Promise<boolean> {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    return Promise.resolve(true);
  }
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return new Promise((resolve) => setTimeout(() => resolve(false), maxWaitMs));
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (online: boolean) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('online', onOnline);
      clearTimeout(timer);
      resolve(online);
    };
    const onOnline = () => finish(true);
    const timer = setTimeout(() => finish(navigator.onLine !== false), maxWaitMs);
    window.addEventListener('online', onOnline, { once: true });
  });
}

async function cloneBlobForSafeRetry(blob: Blob, fallbackMime: string): Promise<Blob> {
  try {
    if (typeof blob.arrayBuffer === 'function') {
      const buf = await blob.arrayBuffer();
      return new Blob([buf], { type: blob.type || fallbackMime });
    }
  } catch {
    // Fall back to original Blob if arrayBuffer() is unavailable in test mocks
  }
  return blob;
}

async function warmUpServerConnection(
  fetchImpl: typeof fetch,
  probeTimeoutMs: number
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), probeTimeoutMs);
  try {
    const res = await fetchImpl(`/api/health?ping=1&_t=${Date.now()}`, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function transcribeWithRetry(
  options: TranscribeWithRetryOptions
): Promise<{ text: string }> {
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_TRANSCRIBE_RETRY_DELAYS_MS;
  const attemptTimeoutMs = options.attemptTimeoutMs ?? DEFAULT_TRANSCRIBE_ATTEMPT_TIMEOUT_MS;
  const probeTimeoutMs = options.probeTimeoutMs ?? 3500;
  const maxOnlineWaitMs = options.maxOnlineWaitMs ?? 6000;
  const fetchImpl = options.fetchFn ?? fetch;
  const isNavOnline =
    options.isNavigatorOnline ??
    (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  const waitOnline = options.waitForOnlineFn ?? defaultWaitForOnline;
  const sleep = options.sleepFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  const resolvedName =
    options.filename || (options.blob.type.includes('wav') ? 'recording.wav' : 'recording.webm');
  const fallbackMime = resolvedName.endsWith('.wav') ? 'audio/wav' : 'audio/webm';
  const safeBlob = await cloneBlobForSafeRetry(options.blob, fallbackMime);
  const prior = options.previousTranscript?.trim().slice(-2000) || '';
  const maxAttempts = retryDelaysMs.length + 1;

  let lastError: Error | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      const baseDelay = retryDelaysMs[attempt - 1] ?? 1000;
      if (!isNavOnline()) {
        await waitOnline(Math.max(baseDelay, maxOnlineWaitMs));
      } else {
        await sleep(baseDelay);
      }
      // Warm up / re-establish a clean HTTP connection before re-uploading audio FormData
      await warmUpServerConnection(fetchImpl, probeTimeoutMs);
    }

    const form = new FormData();
    form.append('file', safeBlob, resolvedName);
    if (prior) {
      form.append('previousTranscript', prior);
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), attemptTimeoutMs);

    let res: Response;
    let rawText = '';
    try {
      res = await fetchImpl('/api/ai/transcribe', {
        method: 'POST',
        body: form,
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
      });
      rawText = await res.text().catch(() => '');
    } catch (fetchErr) {
      const { isNetwork, isTimeout } = isNetworkOrTimeoutError(fetchErr);
      const errMsg = (fetchErr as Error)?.message || String(fetchErr);
      const canRetry =
        isNetwork &&
        !NON_RETRYABLE_ERROR_RE.test(errMsg) &&
        attempt < maxAttempts - 1;

      const formattedErr = isTimeout
        ? new Error('Voice transcription timed out. Please try again.')
        : isNetwork
          ? new Error(
              !isNavOnline()
                ? 'No internet connection detected. Check your connection and tap Resend voice.'
                : 'Voice transcription could not reach the server (network interrupted). Please check your connection and try again.'
            )
          : fetchErr instanceof Error
            ? fetchErr
            : new Error(errMsg || 'Voice transcription failed. Please try again.');

      lastError = formattedErr;
      options.onAttemptFailed?.({
        attempt: attempt + 1,
        maxAttempts,
        error: formattedErr,
        willRetry: canRetry,
      });
      if (canRetry) continue;
      throw formattedErr;
    } finally {
      clearTimeout(timeoutId);
    }

    let data: Record<string, unknown> = {};
    if (rawText.trim()) {
      try {
        data = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        if (res.ok || TRANSIENT_HTTP_STATUSES.has(res.status)) {
          const proxyErr = new Error(
            'Voice transcription connection was interrupted by a temporary server proxy response.'
          );
          const willRetry = attempt < maxAttempts - 1;
          lastError = proxyErr;
          options.onAttemptFailed?.({
            attempt: attempt + 1,
            maxAttempts,
            error: proxyErr,
            willRetry,
          });
          if (willRetry) continue;
          throw proxyErr;
        }
      }
    }

    if (!res.ok) {
      const msg =
        typeof data?.error === 'string' && data.error.trim()
          ? data.error.trim()
          : `Transcription failed (${res.status})`;
      const err = new Error(msg);
      const canRetryStatus =
        TRANSIENT_HTTP_STATUSES.has(res.status) && !NON_RETRYABLE_ERROR_RE.test(msg);
      const willRetry = canRetryStatus && attempt < maxAttempts - 1;
      lastError = err;
      options.onAttemptFailed?.({
        attempt: attempt + 1,
        maxAttempts,
        error: err,
        willRetry,
      });
      if (willRetry) continue;
      throw err;
    }

    return { text: typeof data?.text === 'string' ? data.text : '' };
  }

  throw (
    lastError ||
    new Error('Voice transcription failed after multiple attempts. Please try again.')
  );
}
