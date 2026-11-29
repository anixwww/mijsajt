import type { ProseChapter } from '../types.ts';

export const PENDING_PROSE_JAR_KEY = 'dankiv_pending_prose_jar_intent';
export const PENDING_PROSE_INVOICE_KEY = 'dankiv_pending_prose_invoice_v1';
export const PENDING_STORE_PAYMENT_KEY = 'dankiv_pending_store_payment_v1';
export const PENDING_DONATION_JAR_KEY = 'dankiv_pending_monobank_intent';

export const PENDING_PAYMENT_TTL_MS = 60 * 60 * 1000;

export const PENDING_PAYMENT_CHANGED_EVENT = 'dankiv:pending-payment-changed';
export const PAYMENT_UNLOCKED_EVENT = 'dankiv:payment-unlocked';

export interface PendingProseJarIntent {
  workId: string;
  intentId: string;
  checkToken?: string;
  jarUrl: string;
  orderCode: string;
  amountUah: number;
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
