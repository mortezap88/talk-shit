const PLACEHOLDER_KEYS = new Set(['MY_GEMINI_API_KEY', 'YOUR_GEMINI_API_KEY', '']);

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return name === 'AbortError';
}

/**
 * Parses a delimited string of API keys (comma, newline, semicolon, or whitespace-separated,
 * optionally prefixed with list indices like "1- ..."), trims quotes, and deduplicates
 * while preserving original priority order.
 */
export function parseGeminiKeyList(raw: string | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];

  const seen = new Set<string>();
  const keys: string[] = [];

  const tokens = raw
    .split(/[\n,;]+|\s+/)
    .map((part) => part.replace(/^["'`]+|["'`]+$/g, '').trim())
    .filter(Boolean);

  for (const token of tokens) {
    // Skip list ordinal markers such as "1-" or "2." if someone pasted a numbered list
    if (/^\d+[-.):]$/.test(token)) continue;
    const cleaned = token.replace(/^\d+[-.):]\s*/, '').trim();
    if (!cleaned || PLACEHOLDER_KEYS.has(cleaned) || seen.has(cleaned)) continue;
    seen.add(cleaned);
    keys.push(cleaned);
  }

  return keys;
}

/**
 * Resolves the ordered, deduplicated Gemini API key pool from environment variables.
 * Prioritizes `GEMINI_API_KEYS` in declared order, then appends `GEMINI_API_KEY` as a backup
 * if it is set, non-placeholder, and not already in the pool.
 */
export function getGeminiKeysFromEnv(
  env: Record<string, string | undefined> = process.env
): string[] {
  const seen = new Set<string>();
  const pool: string[] = [];

  for (const key of parseGeminiKeyList(env.GEMINI_API_KEYS)) {
    if (!seen.has(key)) {
      seen.add(key);
      pool.push(key);
    }
  }

  for (const key of parseGeminiKeyList(env.GEMINI_API_KEY)) {
    if (!seen.has(key)) {
      seen.add(key);
      pool.push(key);
    }
  }

  return pool;
}

export interface KeyFailoverAttemptContext {
  keyIndex: number;
  attemptInSweep: number;
  keyCount: number;
}

export interface KeyFailoverOptions {
  signal?: AbortSignal;
  /**
   * Optional gate for mid-stream failures where chunks were already emitted to the caller;
   * defaults to true so any pre-commit / non-abort error fails over to the next key.
   */
  shouldFailoverError?: (err: unknown) => boolean;
  /**
   * Optional backoff delays (ms) for extra full-pool retry sweeps when ALL keys fail
   * with a retryable error matched by `isSweepRetryableError`.
   */
  sweepRetryDelaysMs?: number[];
  isSweepRetryableError?: (err: unknown) => boolean;
  waitFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

async function defaultWaitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class GeminiKeyPool {
  private readonly getKeysFn: () => string[];
  private activeIndex = 0;

  constructor(getKeysFn: () => string[] = () => getGeminiKeysFromEnv()) {
    this.getKeysFn = getKeysFn;
  }

  getKeys(): string[] {
    return this.getKeysFn();
  }

  getActiveKey(): string {
    const keys = this.getKeys();
    if (keys.length === 0) return '';
    return keys[this.activeIndex % keys.length];
  }

  resetCursor(): void {
    this.activeIndex = 0;
  }

  /**
   * Executes `operation` against the current active key and, if it fails for any non-abort
   * reason (rate limits, invalid/revoked key, quota, network, server errors, etc.), advances
   * sequentially through every remaining key in the pool before failing.
   */
  async execute<T>(
    operation: (apiKey: string, ctx: KeyFailoverAttemptContext) => Promise<T>,
    options: KeyFailoverOptions = {}
  ): Promise<T> {
    const keys = this.getKeys();
    if (keys.length === 0) {
      throw new Error('GEMINI_API_KEY is not configured. Check Settings > Secrets.');
    }

    const sweepDelays = Array.isArray(options.sweepRetryDelaysMs)
      ? options.sweepRetryDelaysMs
      : [];
    const waitFn = options.waitFn || defaultWaitWithAbort;
    let lastError: unknown;

    for (let sweep = 0; sweep <= sweepDelays.length; sweep++) {
      const startIndex = this.activeIndex % keys.length;
      let allSweepRetryable = true;

      for (let offset = 0; offset < keys.length; offset++) {
        if (options.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const keyIndex = (startIndex + offset) % keys.length;
        const apiKey = keys[keyIndex];

        try {
          const result = await operation(apiKey, {
            keyIndex,
            attemptInSweep: offset + 1,
            keyCount: keys.length,
          });
          // Pin the active cursor to the key that succeeded so subsequent calls start healthy
          this.activeIndex = keyIndex;
          return result;
        } catch (err) {
          lastError = err;

          if (isAbortLikeError(err, options.signal)) {
            throw err;
          }

          if (options.shouldFailoverError && !options.shouldFailoverError(err)) {
            throw err;
          }

          if (!options.isSweepRetryableError || !options.isSweepRetryableError(err)) {
            allSweepRetryable = false;
          }

          // Advance cursor to next key in the pool for this and future requests
          this.activeIndex = (keyIndex + 1) % keys.length;
        }
      }

      if (sweep < sweepDelays.length && allSweepRetryable) {
        await waitFn(sweepDelays[sweep], options.signal);
        continue;
      }

      break;
    }

    throw lastError;
  }
}
