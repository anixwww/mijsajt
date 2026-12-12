import type { ProseChapter } from '../types.ts';

export const PENDING_PROSE_JAR_KEY = 'dankiv_pending_prose_jar_intent';
export const PENDING_PROSE_INVOICE_KEY = 'dankiv_pending_prose_invoice_v1';
export const PENDING_STORE_PAYMENT_KEY = 'dankiv_pending_store_payment_v1';
export const PENDING_DONATION_JAR_KEY = 'dankiv_pending_monobank_intent';

export const PENDING_PAYMENT_TTL_MS = 60 * 60 * 1000;

export const PENDING_PAYMENT_CHANGED_EVENT = 'dankiv:pending-payment-changed';
export const PAYMENT_UNLOCKED_EVENT = 'dankiv:payment-unlocked';
export const LEADERBOARD_REFRESH_EVENT = 'dankiv:leaderboard-refresh';

export interface PendingProseJarIntent {
  workId: string;
  intentId: string;
  checkToken?: string;
  jarUrl: string;
  orderCode: string;
  amountUah: number;
  discountedPriceUah?: number;
  jarMinAmountUah?: number;
  minAmountAdjusted?: boolean;
  createdAtMs: number;
  statusText?: string;
}

export interface PendingProseInvoice {
  workId: string;
  invoiceId: string;
  pageUrl: string;
  orderCode: string;
  amountUah: number;
  createdAtMs: number;
  statusText?: string;
}

export type PendingStorePayment =
  | {
      mode: 'jar';
      intentId: string;
      checkToken?: string;
      jarUrl: string;
      orderCode: string;
      totalUah: number;
      orderTotalUah?: number;
      jarMinAmountUah?: number;
      minAmountAdjusted?: boolean;
      createdAtMs: number;
      statusText?: string;
    }
  | {
      mode: 'acquiring';
      invoiceId: string;
      pageUrl: string;
      orderCode: string;
      totalUah: number;
      createdAtMs: number;
      statusText?: string;
    };

export interface PendingDonationJarIntent {
  intentId: string;
  checkToken?: string;
  createdAtMs: number;
  donorName?: string;
  guestUid?: string | null;
  isAnonymous: boolean;
}

export type PaymentUnlockedDetail =
  | {
      kind: 'prose';
      workId: string;
      orderCode: string;
      content?: string;
      chapters?: ProseChapter[];
      hasPdf?: boolean;
    }
  | {
      kind: 'store';
      orderCode: string;
    };

function isValidTimestamp(createdAtMs: unknown): createdAtMs is number {
  return (
    typeof createdAtMs === 'number' &&
    Number.isFinite(createdAtMs) &&
    Date.now() - createdAtMs < PENDING_PAYMENT_TTL_MS
  );
}

export function dispatchPendingPaymentChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(PENDING_PAYMENT_CHANGED_EVENT));
}

export function dispatchPaymentUnlocked(detail: PaymentUnlockedDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<PaymentUnlockedDetail>(PAYMENT_UNLOCKED_EVENT, { detail }));
}

export function dispatchLeaderboardRefresh(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(LEADERBOARD_REFRESH_EVENT));
}

export function readPendingProseJarIntent(): PendingProseJarIntent | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(PENDING_PROSE_JAR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingProseJarIntent>;
    if (
      typeof parsed?.workId === 'string' &&
      parsed.workId &&
      typeof parsed?.intentId === 'string' &&
      parsed.intentId &&
      typeof parsed?.jarUrl === 'string' &&
      parsed.jarUrl &&
      isValidTimestamp(parsed.createdAtMs)
    ) {
      return {
        workId: parsed.workId,
        intentId: parsed.intentId,
        ...(typeof parsed.checkToken === 'string' && parsed.checkToken
          ? { checkToken: parsed.checkToken }
          : {}),
        jarUrl: parsed.jarUrl,
        orderCode: typeof parsed.orderCode === 'string' ? parsed.orderCode : '',
        amountUah: Number(parsed.amountUah || 0),
        ...(typeof parsed.discountedPriceUah === 'number'
          ? { discountedPriceUah: parsed.discountedPriceUah }
          : {}),
        ...(typeof parsed.jarMinAmountUah === 'number'
          ? { jarMinAmountUah: parsed.jarMinAmountUah }
          : {}),
        ...(typeof parsed.minAmountAdjusted === 'boolean'
          ? { minAmountAdjusted: parsed.minAmountAdjusted }
          : {}),
        createdAtMs: parsed.createdAtMs,
        ...(typeof parsed.statusText === 'string' ? { statusText: parsed.statusText } : {}),
      };
    }
    localStorage.removeItem(PENDING_PROSE_JAR_KEY);
    return null;
  } catch {
    return null;
  }
}

export function writePendingProseJarIntent(intent: PendingProseJarIntent): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PENDING_PROSE_JAR_KEY, JSON.stringify(intent));
    dispatchPendingPaymentChanged();
  } catch {
    // Ignore storage quota errors
  }
}

export function clearPendingProseJarIntent(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(PENDING_PROSE_JAR_KEY);
    dispatchPendingPaymentChanged();
  } catch {
    // Ignore storage removal errors
  }
}

export function readPendingProseInvoice(): PendingProseInvoice | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(PENDING_PROSE_INVOICE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingProseInvoice>;
    if (
      typeof parsed?.workId === 'string' &&
      parsed.workId &&
      typeof parsed?.invoiceId === 'string' &&
      parsed.invoiceId &&
      typeof parsed?.pageUrl === 'string' &&
      parsed.pageUrl &&
      isValidTimestamp(parsed.createdAtMs)
    ) {
      return {
        workId: parsed.workId,
        invoiceId: parsed.invoiceId,
        pageUrl: parsed.pageUrl,
        orderCode: typeof parsed.orderCode === 'string' ? parsed.orderCode : '',
        amountUah: Number(parsed.amountUah || 0),
        createdAtMs: parsed.createdAtMs,
        ...(typeof parsed.statusText === 'string' ? { statusText: parsed.statusText } : {}),
      };
    }
    localStorage.removeItem(PENDING_PROSE_INVOICE_KEY);
    return null;
  } catch {
    return null;
  }
}

export function writePendingProseInvoice(invoice: PendingProseInvoice): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PENDING_PROSE_INVOICE_KEY, JSON.stringify(invoice));
    dispatchPendingPaymentChanged();
  } catch {
    // Ignore storage quota errors
  }
}

export function clearPendingProseInvoice(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(PENDING_PROSE_INVOICE_KEY);
    dispatchPendingPaymentChanged();
  } catch {
    // Ignore storage removal errors
  }
}

export function readPendingStorePayment(): PendingStorePayment | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(PENDING_STORE_PAYMENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingStorePayment>;
    if (!parsed || !isValidTimestamp(parsed.createdAtMs)) {
      localStorage.removeItem(PENDING_STORE_PAYMENT_KEY);
      return null;
    }
    if (
      parsed.mode === 'jar' &&
      typeof parsed.intentId === 'string' &&
      parsed.intentId &&
      typeof parsed.jarUrl === 'string' &&
      parsed.jarUrl &&
      typeof parsed.orderCode === 'string' &&
      parsed.orderCode
    ) {
      return {
        mode: 'jar',
        intentId: parsed.intentId,
        ...(typeof parsed.checkToken === 'string' && parsed.checkToken
          ? { checkToken: parsed.checkToken }
          : {}),
        jarUrl: parsed.jarUrl,
        orderCode: parsed.orderCode,
        totalUah: Number(parsed.totalUah || 0),
        ...(typeof parsed.orderTotalUah === 'number' ? { orderTotalUah: parsed.orderTotalUah } : {}),
        ...(typeof parsed.jarMinAmountUah === 'number'
          ? { jarMinAmountUah: parsed.jarMinAmountUah }
          : {}),
        ...(typeof parsed.minAmountAdjusted === 'boolean'
          ? { minAmountAdjusted: parsed.minAmountAdjusted }
          : {}),
        createdAtMs: parsed.createdAtMs,
        ...(typeof parsed.statusText === 'string' ? { statusText: parsed.statusText } : {}),
      };
    }
    if (
      parsed.mode === 'acquiring' &&
      typeof parsed.invoiceId === 'string' &&
      parsed.invoiceId &&
      typeof parsed.pageUrl === 'string' &&
      parsed.pageUrl &&
      typeof parsed.orderCode === 'string' &&
      parsed.orderCode
    ) {
      return {
        mode: 'acquiring',
        invoiceId: parsed.invoiceId,
        pageUrl: parsed.pageUrl,
        orderCode: parsed.orderCode,
        totalUah: Number(parsed.totalUah || 0),
        createdAtMs: parsed.createdAtMs,
        ...(typeof parsed.statusText === 'string' ? { statusText: parsed.statusText } : {}),
      };
    }
    localStorage.removeItem(PENDING_STORE_PAYMENT_KEY);
    return null;
  } catch {
    return null;
  }
}

export function writePendingStorePayment(payment: PendingStorePayment): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PENDING_STORE_PAYMENT_KEY, JSON.stringify(payment));
    dispatchPendingPaymentChanged();
  } catch {
    // Ignore storage quota errors
  }
}

export function clearPendingStorePayment(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(PENDING_STORE_PAYMENT_KEY);
    dispatchPendingPaymentChanged();
  } catch {
    // Ignore storage removal errors
  }
}

export function readPendingDonationJarIntent(): PendingDonationJarIntent | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(PENDING_DONATION_JAR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingDonationJarIntent>;
    if (
      typeof parsed?.intentId === 'string' &&
      parsed.intentId &&
      isValidTimestamp(parsed.createdAtMs)
    ) {
      return {
        intentId: parsed.intentId,
        ...(typeof parsed.checkToken === 'string' && parsed.checkToken
          ? { checkToken: parsed.checkToken }
          : {}),
        createdAtMs: parsed.createdAtMs,
        ...(typeof parsed.donorName === 'string' && parsed.donorName
          ? { donorName: parsed.donorName }
          : {}),
        guestUid: typeof parsed.guestUid === 'string' ? parsed.guestUid : null,
        isAnonymous: Boolean(parsed.isAnonymous),
      };
    }
    localStorage.removeItem(PENDING_DONATION_JAR_KEY);
    return null;
  } catch {
    return null;
  }
}

export function writePendingDonationJarIntent(intent: PendingDonationJarIntent): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PENDING_DONATION_JAR_KEY, JSON.stringify(intent));
    dispatchPendingPaymentChanged();
  } catch {
    // Ignore storage quota errors
  }
}

export function clearPendingDonationJarIntent(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(PENDING_DONATION_JAR_KEY);
    dispatchPendingPaymentChanged();
  } catch {
    // Ignore storage removal errors
  }
}

export async function startMonobankDonationIntent(options: {
  isAnonymous: boolean;
  guestUser: { uid: string; displayName: string } | null;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
}): Promise<void> {
  const { isAnonymous, guestUser, getGuestToken } = options;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
  };
  const token = await getGuestToken?.().catch(() => null);
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch('/api/monobank/jar/intent', {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
        headers,
        body: JSON.stringify({ isAnonymous }),
      });
      if (!res.ok) {
        if (attempt === 0 && (res.status === 502 || res.status === 503 || res.status === 504)) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          continue;
        }
        return;
      }
      const data = (await res.json().catch(() => null)) as {
        intentId?: string;
        checkToken?: string;
        donorName?: string;
      } | null;
      if (data?.intentId) {
        writePendingDonationJarIntent({
          intentId: data.intentId,
          ...(typeof data.checkToken === 'string' && data.checkToken
            ? { checkToken: data.checkToken }
            : {}),
          createdAtMs: Date.now(),
          donorName: isAnonymous
            ? 'Добродій'
            : typeof data.donorName === 'string' && data.donorName
              ? data.donorName
              : guestUser?.displayName,
          guestUid: isAnonymous ? null : guestUser?.uid || null,
          isAnonymous,
        });
      }
      return;
    } catch {
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        continue;
      }
      return;
    }
  }
}

export function startPaymentBackoffPolling(
  checkFn: (ctx: { trigger: 'initial' | 'interval' | 'focus' }) => unknown | Promise<unknown>,
  options?: {
    runImmediately?: boolean;
    intervalsMs?: number[];
    focusCooldownMs?: number;
  }
): () => void {
  const intervals =
    options?.intervalsMs && options.intervalsMs.length > 0
      ? options.intervalsMs
      : [5000, 7000, 9000, 11000, 12000];
  const focusCooldownMs = options?.focusCooldownMs ?? 4000;
  let step = 0;
  let timerId: number | null = null;
  let lastTriggerAtMs = 0;
  let disposed = false;

  const triggerCheck = (trigger: 'initial' | 'interval' | 'focus') => {
    if (disposed) return;
    lastTriggerAtMs = Date.now();
    void checkFn({ trigger });
  };

  const scheduleNext = () => {
    if (disposed) return;
    const delay = intervals[Math.min(step, intervals.length - 1)];
    step += 1;
    timerId = window.setTimeout(() => {
      if (disposed) return;
      triggerCheck('interval');
      scheduleNext();
    }, delay);
  };

  if (options?.runImmediately !== false) {
    triggerCheck('initial');
  }
  scheduleNext();

  const onFocusOrVisible = () => {
    if (disposed) return;
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    if (Date.now() - lastTriggerAtMs < focusCooldownMs) return;
    step = 0;
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    triggerCheck('focus');
    scheduleNext();
  };

  window.addEventListener('focus', onFocusOrVisible);
  document.addEventListener('visibilitychange', onFocusOrVisible);

  return () => {
    disposed = true;
    if (timerId !== null) {
      window.clearTimeout(timerId);
    }
    window.removeEventListener('focus', onFocusOrVisible);
    document.removeEventListener('visibilitychange', onFocusOrVisible);
  };
}
