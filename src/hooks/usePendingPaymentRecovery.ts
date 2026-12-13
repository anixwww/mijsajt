import { useCallback, useEffect, useRef, useState } from 'react';
import { useCartStore } from '../store/useCartStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import type { OrderRecord, ProseChapter, PurchasedAccess } from '../types.ts';
import {
  clearPendingDonationJarIntent,
  clearPendingProseInvoice,
  clearPendingProseJarIntent,
  clearPendingStorePayment,
  dispatchLeaderboardRefresh,
  dispatchPaymentUnlocked,
  PENDING_DONATION_JAR_KEY,
  PENDING_PAYMENT_CHANGED_EVENT,
  PENDING_PROSE_INVOICE_KEY,
  PENDING_PROSE_JAR_KEY,
  PENDING_STORE_PAYMENT_KEY,
  readPendingDonationJarIntent,
  readPendingProseInvoice,
  readPendingProseJarIntent,
  readPendingStorePayment,
  startPaymentBackoffPolling,
} from '../utils/pendingPayments.ts';

interface UsePendingPaymentRecoveryOptions {
  getGuestToken: (forceRefresh?: boolean) => Promise<string | null>;
}

function hasAnyPendingPayment(): boolean {
  return Boolean(
    readPendingProseJarIntent() ||
      readPendingProseInvoice() ||
      readPendingStorePayment() ||
      readPendingDonationJarIntent()
  );
}

function hasPaymentQueryReturnParams(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return (
    params.has('payment') ||
    params.has('order') ||
    params.has('orderCode') ||
    params.has('invoiceId')
  );
}

export function usePendingPaymentRecovery({ getGuestToken }: UsePendingPaymentRecoveryOptions) {
  const [hasPending, setHasPending] = useState<boolean>(false);
  const inFlightRef = useRef(false);
  const getGuestTokenRef = useRef(getGuestToken);
  getGuestTokenRef.current = getGuestToken;

  const navigateToUnlockedProse = useCallback((workId: string) => {
    const uiState = useUiStore.getState();
    const targetPath = `/prose/${encodeURIComponent(workId)}`;
    if (uiState.activeSection !== 'prose' || uiState.deepLinkItemId !== workId) {
      uiState.setActiveSection('prose');
      uiState.setDeepLinkItemId(workId);
      if (window.location.pathname !== targetPath || window.location.hash) {
        window.history.replaceState(null, '', `${targetPath}${window.location.search}`);
      }
    }
  }, []);

  const checkPendingPayments = useCallback(async (ctx?: { trigger?: 'initial' | 'interval' | 'focus' }) => {
    if (inFlightRef.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const manualFresh = ctx?.trigger === 'focus';

    const proseJar = readPendingProseJarIntent();
    const proseInvoice = readPendingProseInvoice();
    const storePayment = readPendingStorePayment();
    const donationJar = readPendingDonationJarIntent();

    if (!proseJar && !proseInvoice && !storePayment && !donationJar) {
      setHasPending(false);
      return;
    }

    inFlightRef.current = true;
    try {
      const token = await getGuestTokenRef.current().catch(() => null);

      if (proseJar) {
        try {
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          };
          if (token) headers.Authorization = `Bearer ${token}`;

          const res = await fetch(
            `/api/prose/${encodeURIComponent(proseJar.workId)}/monobank-jar/check`,
            {
              method: 'POST',
              credentials: 'include',
              headers,
              body: JSON.stringify({
                intentId: proseJar.intentId,
                ...(proseJar.checkToken ? { checkToken: proseJar.checkToken } : {}),
                ...(manualFresh ? { manual: true } : {}),
              }),
            }
          );
          const data = (await res.json().catch(() => ({}))) as {
            paid?: boolean;
            status?: string;
            orderCode?: string;
            content?: string;
            chapters?: ProseChapter[];
            hasPdf?: boolean;
            unlockedAccess?: PurchasedAccess;
          };

          if (res.status === 404 || data.status === 'expired' || data.status === 'cancelled') {
            clearPendingProseJarIntent();
          } else if (res.ok && data.paid && data.unlockedAccess) {
            const resolvedOrderCode = data.orderCode || proseJar.orderCode || data.unlockedAccess.orderCode;
            useCartStore.getState().mergeUnlocked([data.unlockedAccess]);
            clearPendingProseJarIntent();
            dispatchPaymentUnlocked({
              kind: 'prose',
              workId: proseJar.workId,
              orderCode: resolvedOrderCode,
              content: typeof data.content === 'string' ? data.content : undefined,
              chapters: Array.isArray(data.chapters) ? data.chapters : undefined,
              hasPdf: Boolean(data.hasPdf),
            });
            navigateToUnlockedProse(proseJar.workId);
          }
        } catch {
          // Ignore transient network errors; polling will retry
        }
      }

      if (proseInvoice) {
        try {
          const headers: Record<string, string> = {};
          if (token) headers.Authorization = `Bearer ${token}`;

          const res = await fetch(
            `/api/prose/${encodeURIComponent(proseInvoice.workId)}/monobank/status?invoiceId=${encodeURIComponent(proseInvoice.invoiceId)}`,
            { headers }
          );
          const data = (await res.json().catch(() => ({}))) as {
            paid?: boolean;
            status?: string;
            orderCode?: string;
            content?: string;
            chapters?: ProseChapter[];
            hasPdf?: boolean;
            unlockedAccess?: PurchasedAccess;
          };

          if (res.status === 404 || data.status === 'expired') {
            clearPendingProseInvoice();
          } else if (res.ok && data.paid && data.unlockedAccess) {
            const resolvedOrderCode = data.orderCode || proseInvoice.orderCode || data.unlockedAccess.orderCode;
            useCartStore.getState().mergeUnlocked([data.unlockedAccess]);
            clearPendingProseInvoice();
            dispatchPaymentUnlocked({
              kind: 'prose',
              workId: proseInvoice.workId,
              orderCode: resolvedOrderCode,
              content: typeof data.content === 'string' ? data.content : undefined,
              chapters: Array.isArray(data.chapters) ? data.chapters : undefined,
              hasPdf: Boolean(data.hasPdf),
            });
            navigateToUnlockedProse(proseInvoice.workId);
          }
        } catch {
          // Ignore transient network errors
        }
      }

      if (storePayment) {
        try {
          let res: Response;
          if (storePayment.mode === 'jar') {
            const headers: Record<string, string> = {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
            };
            if (token) headers.Authorization = `Bearer ${token}`;
            res = await fetch('/api/orders/monobank-jar/check', {
              method: 'POST',
              credentials: 'include',
              headers,
              body: JSON.stringify({
                intentId: storePayment.intentId,
                ...(storePayment.checkToken ? { checkToken: storePayment.checkToken } : {}),
                ...(manualFresh ? { manual: true } : {}),
              }),
            });
          } else {
            const headers: Record<string, string> = {};
            if (token) headers.Authorization = `Bearer ${token}`;
            res = await fetch(
              `/api/orders/monobank/status?invoiceId=${encodeURIComponent(storePayment.invoiceId)}&orderCode=${encodeURIComponent(storePayment.orderCode)}`,
              { headers }
            );
          }

          const data = (await res.json().catch(() => ({}))) as {
            paid?: boolean;
            status?: string;
            order?: OrderRecord;
          };

          if (res.status === 404 || data.status === 'expired' || data.status === 'cancelled') {
            clearPendingStorePayment();
          } else if (res.ok && data.paid && data.order) {
            const unlocked = Array.isArray(data.order.items) ? data.order.items : [];
            const resolvedOrderCode = data.order.orderCode || storePayment.orderCode;
            useCartStore.getState().mergeUnlocked(unlocked);
            useCartStore.getState().clearCart();
            clearPendingStorePayment();
            const uiState = useUiStore.getState();
            uiState.setDrawerTab('library');
            uiState.setDrawerOpen(true);
            dispatchPaymentUnlocked({
              kind: 'store',
              orderCode: resolvedOrderCode,
            });
          }
        } catch {
          // Ignore transient network errors
        }
      }

      if (donationJar) {
        try {
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          };
          if (token) headers.Authorization = `Bearer ${token}`;
          const res = await fetch('/api/monobank/jar/check', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({
              intentId: donationJar.intentId,
              ...(donationJar.checkToken ? { checkToken: donationJar.checkToken } : {}),
              ...(donationJar.isAnonymous
                ? {}
                : donationJar.donorName
                  ? { donorName: donationJar.donorName }
                  : {}),
              isAnonymous: donationJar.isAnonymous,
              ...(manualFresh ? { manual: true } : {}),
            }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            status?: 'pending' | 'credited' | 'expired';
          };
          if (res.status === 404 || data.status === 'expired') {
            clearPendingDonationJarIntent();
          } else if (res.ok && data.status === 'credited') {
            clearPendingDonationJarIntent();
            dispatchLeaderboardRefresh();
          }
        } catch {
          // Ignore transient network errors
        }
      }

      setHasPending(hasAnyPendingPayment());
    } finally {
      inFlightRef.current = false;
    }
  }, [navigateToUnlockedProse]);

  useEffect(() => {
    const syncPendingState = () => {
      const next = hasAnyPendingPayment();
      setHasPending(next);
    };

    const onStorage = (e: StorageEvent) => {
      if (
        e.key === PENDING_PROSE_JAR_KEY ||
        e.key === PENDING_PROSE_INVOICE_KEY ||
        e.key === PENDING_STORE_PAYMENT_KEY ||
        e.key === PENDING_DONATION_JAR_KEY
      ) {
        syncPendingState();
      }
    };

    window.addEventListener(PENDING_PAYMENT_CHANGED_EVENT, syncPendingState);
    window.addEventListener('storage', onStorage);

    let idleId: number | null = null;
    let timerId: number | null = null;
    const w =
      typeof window !== 'undefined'
        ? (window as unknown as {
            requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
            cancelIdleCallback?: (id: number) => void;
          })
        : null;

    if (hasPaymentQueryReturnParams()) {
      syncPendingState();
    } else if (w?.requestIdleCallback) {
      idleId = w.requestIdleCallback(syncPendingState, { timeout: 1500 });
    } else if (typeof window !== 'undefined') {
      timerId = window.setTimeout(syncPendingState, 120);
    }

    return () => {
      if (idleId !== null) w?.cancelIdleCallback?.(idleId);
      if (timerId !== null) window.clearTimeout(timerId);
      window.removeEventListener(PENDING_PAYMENT_CHANGED_EVENT, syncPendingState);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    if (!hasPending) return;
    const proseJar = readPendingProseJarIntent();
    const proseInv = readPendingProseInvoice();
    const storePay = readPendingStorePayment();
    const donationJar = readPendingDonationJarIntent();
    const oldestCreated = Math.min(
      proseJar?.createdAtMs ?? Infinity,
      proseInv?.createdAtMs ?? Infinity,
      storePay?.createdAtMs ?? Infinity,
      donationJar?.createdAtMs ?? Infinity
    );
    const runImmediately = Number.isFinite(oldestCreated) && Date.now() - oldestCreated >= 3000;
    return startPaymentBackoffPolling((ctx) => checkPendingPayments(ctx), {
      runImmediately,
    });
  }, [hasPending, checkPendingPayments]);
}
