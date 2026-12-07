export interface InternetCheckResult {
  online: boolean;
  error?: string;
}

export interface InternetCheckDeps {
  isNavigatorOnline?: () => boolean;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

const OFFLINE_ERROR_MSG =
  'No internet connection detected. Connect to the internet before recording.';

export async function checkInternetForRecording(
  deps: InternetCheckDeps = {}
): Promise<InternetCheckResult> {
  const isNavOnline =
    deps.isNavigatorOnline ??
    (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  if (!isNavOnline()) {
    return { online: false, error: OFFLINE_ERROR_MSG };
  }

  const fetchImpl = deps.fetchFn ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 3500;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchImpl('/api/health?internet=1', {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    let payload: { ok?: boolean; online?: boolean; error?: string } = {};
    try {
      payload = (await res.json()) as { ok?: boolean; online?: boolean; error?: string };
    } catch {
      // ignore non-JSON body
    }
    if (!res.ok || payload.online === false) {
      return {
        online: false,
        error:
          typeof payload.error === 'string' && payload.error.trim()
            ? payload.error
            : OFFLINE_ERROR_MSG,
      };
    }
    return { online: true };
  } catch {
    return { online: false, error: OFFLINE_ERROR_MSG };
  } finally {
    clearTimeout(timeoutId);
  }
}
