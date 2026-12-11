export interface SafeJsonResult<T = Record<string, any>> {
  res: Response;
  ok: boolean;
  status: number;
  data: T | null;
  rawText: string;
  isNonJsonError: boolean;
}

const TRANSIENT_STATUS_CODES = new Set([502, 503, 504]);
const SERVICE_UNAVAILABLE_FALLBACK =
  'Сервіс тимчасово недоступний. Спробуйте ще раз за кілька секунд.';

export async function parseJsonResponseSafe<T = Record<string, any>>(
  res: Response
): Promise<SafeJsonResult<T>> {
  let rawText = '';
  try {
    rawText = await res.text();
  } catch {
    return {
      res,
      ok: res.ok,
      status: res.status,
      data: null,
      rawText: '',
      isNonJsonError: !res.ok,
    };
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      res,
      ok: res.ok,
      status: res.status,
      data: null,
      rawText: '',
      isNonJsonError: false,
    };
  }

  try {
    const parsed = JSON.parse(trimmed) as T;
    return {
      res,
      ok: res.ok,
      status: res.status,
      data: parsed,
      rawText,
      isNonJsonError: false,
    };
  } catch {
    return {
      res,
      ok: res.ok,
      status: res.status,
      data: null,
      rawText,
      isNonJsonError: true,
    };
  }
}

export function extractSafeApiError(
  result: Pick<SafeJsonResult<any>, 'status' | 'data' | 'rawText' | 'isNonJsonError'>,
  fallbackMessage: string
): string {
  const apiError =
    result.data && typeof result.data === 'object' && typeof result.data.error === 'string'
      ? result.data.error.trim()
      : '';
  if (apiError) return apiError;

  if (result.isNonJsonError || TRANSIENT_STATUS_CODES.has(result.status)) {
    return SERVICE_UNAVAILABLE_FALLBACK;
  }

  return fallbackMessage;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface FetchJsonWithRetryInit extends RequestInit {
  retries?: number;
  retryDelaysMs?: number[];
}

export async function fetchJsonWithRetry<T = Record<string, any>>(
  input: RequestInfo | URL,
  init?: FetchJsonWithRetryInit
): Promise<SafeJsonResult<T>> {
  const { retries = 2, retryDelaysMs = [600, 1400], ...fetchInit } = init || {};
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(input, fetchInit);
      const parsed = await parseJsonResponseSafe<T>(res);
      const shouldRetry =
        attempt < retries &&
        TRANSIENT_STATUS_CODES.has(res.status) &&
        (parsed.isNonJsonError || !parsed.data);

      if (!shouldRetry) {
        return parsed;
      }
    } catch (err) {
      lastError = err;
      if (attempt >= retries) {
        throw err;
      }
    }

    const delay = retryDelaysMs[attempt] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 1000;
    await sleep(delay);
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(SERVICE_UNAVAILABLE_FALLBACK);
}
