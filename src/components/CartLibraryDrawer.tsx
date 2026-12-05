import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Package,
  RefreshCw,
  Search,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  getEffectivePriceUah,
  isPhysicalProduct,
  type GuestUser,
  type PurchasedAccess,
  type StoreProduct,
} from '../types.ts';
import { getUnlockedDedupKey } from '../store/useCartStore.ts';
import { setActiveMoment, trackClick } from '../utils/analytics.ts';
import {
  buildMonobankJarPayUrl,
  createEncryptedPaymentEnvelope,
} from '../utils/paymentCrypto.ts';
import {
  clearPendingStorePayment,
  PAYMENT_UNLOCKED_EVENT,
  readPendingStorePayment,
  startPaymentBackoffPolling,
  writePendingStorePayment,
  type PaymentUnlockedDetail,
  type PendingStorePayment,
} from '../utils/pendingPayments.ts';
import {
  extractSafeApiError,
  fetchJsonWithRetry,
  parseJsonResponseSafe,
} from '../utils/safeFetchJson.ts';
import { getProseReaderWindowUrl, sanitizeSafeHref } from '../utils/urlRouting.ts';
import { EditorialImage } from './EditorialImage.tsx';

interface CartLibraryDrawerProps {
  isOpen: boolean;
  activeTab: 'cart' | 'library';
  onTabChange: (tab: 'cart' | 'library') => void;
  onClose: () => void;
  cartProducts: StoreProduct[];
  onRemoveFromCart: (productId: string) => void;
  onCheckoutSuccess: (unlocked: PurchasedAccess[], orderCode: string) => void;
  unlockedItems: PurchasedAccess[];
  guestUser?: GuestUser | null;
  getGuestToken?: () => Promise<string | null>;
  monobankJarUrl?: string;
  monobankAcquiringEnabled?: boolean;
  onOpenAuthModal?: () => void;
  onRestoreOrders: (restored: PurchasedAccess[]) => void;
  onClearDeviceLibrary?: () => void;
  onOpenProse?: (proseId: string) => void;
}

type CheckoutStep = 'review' | 'checkout' | 'jar_pending' | 'acquiring';
type ShippingCarrier = 'nova_poshta';



function getCartItemTypeLabel(item: StoreProduct): string {
  switch (item.type) {
    case 'wip_gdoc':
      return item.progressLabel
        ? `Google Документ · ${item.progressLabel}`
        : 'Google Документ · Гостьовий доступ';
    case 'paper_book':
      return item.binding ? `Паперова книга · ${item.binding}` : 'Паперова книга · Доставка';
    case 'poem_frame':
      return item.dimensions
        ? `Скляна антирамка · ${item.dimensions}`
        : 'Скляна антирамка · Доставка';
    case 'painting':
      return item.dimensions
        ? `Оригінальна картина · ${item.dimensions}`
        : 'Оригінальна картина · Доставка';
    case 'ebook':
      return item.formats ? `Електронна книга · ${item.formats}` : 'Електронна книга';
  }
}

function formatUkCount(count: number, one: string, few: string, many: string): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 19) return `${count} ${many}`;
  if (mod10 === 1) return `${count} ${one}`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} ${few}`;
  return `${count} ${many}`;
}

function getUnlockedTypeLabel(item: PurchasedAccess): string {
  switch (item.type) {
    case 'wip_gdoc':
      return 'Google Документ';
    case 'paper_book':
      return 'Паперова книга';
    case 'poem_frame':
      return 'Скляна антирамка';
    case 'painting':
      return 'Оригінальна картина';
    case 'prose_access':
      return 'Платна проза';
    case 'ebook':
      return 'Електронна книга';
  }
}

export const CartLibraryDrawer = memo(function CartLibraryDrawer({
  isOpen,
  activeTab,
  onTabChange,
  onClose,
  cartProducts,
  onRemoveFromCart,
  onCheckoutSuccess,
  unlockedItems,
  guestUser = null,
  getGuestToken,
  monobankJarUrl = '',
  monobankAcquiringEnabled = false,
  onOpenAuthModal: _onOpenAuthModal,
  onRestoreOrders,
  onClearDeviceLibrary,
  onOpenProse: _onOpenProse,
}: CartLibraryDrawerProps) {
  const hasMonobankJar = Boolean(monobankJarUrl.trim());
  const [checkoutStep, setCheckoutStep] = useState<CheckoutStep>('review');
  const scrollBodyRef = useRef<HTMLDivElement>(null);

  const [buyerName, setBuyerName] = useState(guestUser?.displayName || '');
  const [buyerEmail, setBuyerEmail] = useState(guestUser?.email || '');

  // Physical shipping fields (Nova Poshta only)
  const [phone, setPhone] = useState('');
  const carrier: ShippingCarrier = 'nova_poshta';
  const [city, setCity] = useState('');
  const [addressOrBranch, setAddressOrBranch] = useState('');
  const [deliveryComment, setDeliveryComment] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastOrderCode, setLastOrderCode] = useState<string | null>(null);
  const [copiedUrlId, setCopiedUrlId] = useState<string | null>(null);
  const [copiedJarLink, setCopiedJarLink] = useState(false);
  const [pendingStoreJarIntent, setPendingStoreJarIntent] = useState<
    Extract<PendingStorePayment, { mode: 'jar' }> | null
  >(null);
  const [pendingStoreInvoice, setPendingStoreInvoice] = useState<{
    invoiceId: string;
    pageUrl: string;
    orderCode: string;
    totalUah: number;
    statusText?: string;
  } | null>(null);
  const [checkingStorePayment, setCheckingStorePayment] = useState(false);
  const [cancellingStoreJar, setCancellingStoreJar] = useState(false);

  const [restoreQuery, setRestoreQuery] = useState('');
  const [restoreStatus, setRestoreStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [downloadingLibraryKey, setDownloadingLibraryKey] = useState<string | null>(null);
  const [libraryDownloadError, setLibraryDownloadError] = useState<string | null>(null);
  const [confirmClearDevice, setConfirmClearDevice] = useState(false);
  const [deviceClearedNotice, setDeviceClearedNotice] = useState(false);

  const {
    totalUah,
    originalTotalUah,
    catalogSavingsUah,
    savingsUah,
    hasPhysicalItems,
    hasDigitalItems,
  } = useMemo(() => {
    let total = 0;
    let original = 0;
    let physical = false;
    let digital = false;

    for (const p of cartProducts) {
      const base = Math.max(0, Math.round(Number(p.priceUah) || 0));
      const final = getEffectivePriceUah(p);
      total += final;
      original += base;
      if (isPhysicalProduct(p.type)) {
        physical = true;
      } else {
        digital = true;
      }
    }

    const savings = Math.max(0, original - total);
    return {
      totalUah: total,
      originalTotalUah: original,
      catalogSavingsUah: savings,
      savingsUah: savings,
      hasPhysicalItems: physical,
      hasDigitalItems: digital,
    };
  }, [cartProducts]);

  // Reset to cart review only when cart becomes empty
  useEffect(() => {
    if (cartProducts.length === 0 && checkoutStep !== 'review') {
      setCheckoutStep('review');
    }
  }, [cartProducts.length, checkoutStep]);

  useEffect(() => {
    if (!isOpen) {
      setErrorMsg(null);
      setLibraryDownloadError(null);
      setCheckingStorePayment(false);
      setConfirmClearDevice(false);
      setDeviceClearedNotice(false);
      setCopiedJarLink(false);
      return;
    }

    if (cartProducts.length > 0) {
      const storedPending = readPendingStorePayment();
      if (storedPending?.mode === 'jar') {
        setPendingStoreJarIntent(storedPending);
        setPendingStoreInvoice(null);
        setCheckoutStep('jar_pending');
      } else if (storedPending?.mode === 'acquiring') {
        setPendingStoreInvoice({
          invoiceId: storedPending.invoiceId,
          pageUrl: storedPending.pageUrl,
          orderCode: storedPending.orderCode,
          totalUah: storedPending.totalUah,
          statusText: storedPending.statusText,
        });
        setPendingStoreJarIntent(null);
        setCheckoutStep('acquiring');
      }
    }

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, cartProducts.length, onClose]);

  useEffect(() => {
    if (guestUser) {
      setBuyerName((prev) => prev || guestUser.displayName);
      setBuyerEmail((prev) => prev || guestUser.email);
    }
  }, [guestUser]);

  useEffect(() => {
    if (scrollBodyRef.current) {
      scrollBodyRef.current.scrollTop = 0;
    }
  }, [activeTab, checkoutStep]);

  useEffect(() => {
    if (!isOpen) return;
    if (activeTab ==='cart') {
      setActiveMoment({
        targetKey:'store:checkout',
        momentKey:'store:checkout',
        label:
          checkoutStep === 'review'
            ? 'Крамниця: Кошик'
            : 'Крамниця: Оформлення оплати',
        category:'section',
        section:'store',
      });
    } else {
      setActiveMoment({
        targetKey:'store:library',
        momentKey:'store:library',
        label:'Крамниця: Мої придбання',
        category:'section',
        section:'store',
      });
    }
  }, [isOpen, activeTab, checkoutStep]);

  const resetFormFields = useCallback(() => {
    setBuyerName('');
    setBuyerEmail('');
    setPhone('');
    setCity('');
    setAddressOrBranch('');
    setDeliveryComment('');
  }, []);

  useEffect(() => {
    const onPaymentUnlocked = (e: Event) => {
      const detail = (e as CustomEvent<PaymentUnlockedDetail>).detail;
      if (!detail || detail.kind !== 'store') return;
      setPendingStoreJarIntent(null);
      setPendingStoreInvoice(null);
      setLastOrderCode(detail.orderCode);
      setCheckoutStep('review');
      onTabChange('library');
      resetFormFields();
    };
    window.addEventListener(PAYMENT_UNLOCKED_EVENT, onPaymentUnlocked);
    return () => window.removeEventListener(PAYMENT_UNLOCKED_EVENT, onPaymentUnlocked);
  }, [onTabChange, resetFormFields]);

  const checkStoreJarStatus = useCallback(
    async (
      intentId: string,
      options?: { manual?: boolean; checkToken?: string }
    ) => {
      if (options?.manual) {
        setCheckingStorePayment(true);
        setErrorMsg(null);
      }
      try {
        const authToken = getGuestToken ? await getGuestToken().catch(() => null) : null;
        const storedPending = readPendingStorePayment();
        const resolvedCheckToken =
          options?.checkToken ||
          (pendingStoreJarIntent?.intentId === intentId
            ? pendingStoreJarIntent.checkToken
            : undefined) ||
          (storedPending?.mode === 'jar' && storedPending.intentId === intentId
            ? storedPending.checkToken
            : undefined);

        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        };
        if (authToken) headers.Authorization = `Bearer ${authToken}`;

        const jarResult = await fetchJsonWithRetry<any>('/api/orders/monobank-jar/check', {
          method: 'POST',
          credentials: 'include',
          retries: 1,
          headers,
          body: JSON.stringify({
            intentId,
            ...(resolvedCheckToken ? { checkToken: resolvedCheckToken } : {}),
            ...(options?.manual ? { manual: true } : {}),
          }),
        });
        const data = jarResult.data || {};
        if (!jarResult.ok) {
          if (
            jarResult.status === 404 ||
            data?.status === 'expired' ||
            data?.status === 'cancelled'
          ) {
            clearPendingStorePayment();
            setPendingStoreJarIntent((prev) =>
              prev && prev.intentId === intentId
                ? {
                    ...prev,
                    statusText:
                      data?.error ||
                      'Термін дії запиту на оплату завершився. Натисніть «Змінити дані замовлення», щоб створити новий.',
                  }
                : prev
            );
            return;
          }
          if (options?.manual) {
            setErrorMsg(extractSafeApiError(jarResult, 'Не вдалося перевірити оплату через Монобанк.'));
          }
          return;
        }

        if (data.paid && data.order) {
          clearPendingStorePayment();
          setPendingStoreJarIntent(null);
          setLastOrderCode(data.order.orderCode);
          onCheckoutSuccess(data.order.items || [], data.order.orderCode);
          setCheckoutStep('review');
          onTabChange('library');
          resetFormFields();
          return;
        }

        if (data.status === 'expired' || data.status === 'cancelled') {
          clearPendingStorePayment();
          setPendingStoreJarIntent((prev) =>
            prev && prev.intentId === intentId
              ? {
                  ...prev,
                  statusText:
                    data.status === 'cancelled'
                      ? 'Запит на оплату скасовано. Натисніть «Змінити дані замовлення», щоб створити нову оплату.'
                      : 'Час очікування оплати вийшов. Натисніть «Змінити дані замовлення», щоб створити нову оплату.',
                }
              : prev
          );
        } else if (options?.manual) {
          setPendingStoreJarIntent((prev) =>
            prev && prev.intentId === intentId
              ? {
                  ...prev,
                  statusText:
                    'Поповнення Банки ще не зафіксовано. Перекажіть зазначену суму у Монобанку та зачекайте кілька секунд.',
                }
              : prev
          );
        }
      } catch {
        if (options?.manual) {
          setErrorMsg('Помилка з’єднання із сервером під час перевірки оплати.');
        }
      } finally {
        if (options?.manual) {
          setCheckingStorePayment(false);
        }
      }
    },
    [getGuestToken, onCheckoutSuccess, onTabChange, pendingStoreJarIntent, resetFormFields]
  );

  const checkStoreInvoiceStatus = useCallback(
    async (
      invoiceId: string,
      orderCode: string,
      options?: { manual?: boolean }
    ) => {
      if (options?.manual) {
        setCheckingStorePayment(true);
        setErrorMsg(null);
      }
      try {
        const authToken = getGuestToken ? await getGuestToken().catch(() => null) : null;
        const statusResult = await fetchJsonWithRetry<any>(
          `/api/orders/monobank/status?invoiceId=${encodeURIComponent(invoiceId)}&orderCode=${encodeURIComponent(orderCode)}`,
          {
            retries: 1,
            headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
          }
        );
        const data = statusResult.data || {};
        if (!statusResult.ok) {
          if (options?.manual) {
            setErrorMsg(extractSafeApiError(statusResult, 'Не вдалося перевірити статус оплати Монобанк.'));
          }
          return;
        }

        if (data.paid && data.order) {
          clearPendingStorePayment();
          setPendingStoreInvoice(null);
          setLastOrderCode(data.order.orderCode);
          onCheckoutSuccess(data.order.items || [], data.order.orderCode);
          setCheckoutStep('review');
          onTabChange('library');
          resetFormFields();
          return;
        }

        if (data.status === 'failure' || data.status === 'expired' || data.status === 'reversed') {
          if (data.status === 'expired') {
            clearPendingStorePayment();
          }
          setPendingStoreInvoice((prev) =>
            prev && prev.invoiceId === invoiceId
              ? {
                  ...prev,
                  statusText:
                    data.failureReason ||
                    (data.status === 'expired'
                      ? 'Термін дії рахунку вийшов. Поверніться та створіть новий рахунок.'
                      : 'Оплату через Монобанк скасовано або не завершено.'),
                }
              : prev
          );
        } else if (options?.manual) {
          setPendingStoreInvoice((prev) =>
            prev && prev.invoiceId === invoiceId
              ? {
                  ...prev,
                  statusText: 'Очікуємо підтвердження платежу від Монобанк…',
                }
              : prev
          );
        }
      } catch {
        if (options?.manual) {
          setErrorMsg('Помилка з’єднання із сервером під час перевірки оплати.');
        }
      } finally {
        if (options?.manual) {
          setCheckingStorePayment(false);
        }
      }
    },
    [getGuestToken, onCheckoutSuccess, onTabChange, resetFormFields]
  );

  useEffect(() => {
    if (!isOpen || checkoutStep !== 'jar_pending' || !pendingStoreJarIntent) {
      return;
    }
    return startPaymentBackoffPolling(
      (ctx) =>
        checkStoreJarStatus(pendingStoreJarIntent.intentId, {
          manual: ctx.trigger === 'focus',
          checkToken: pendingStoreJarIntent.checkToken,
        }),
      {
        runImmediately: Date.now() - pendingStoreJarIntent.createdAtMs >= 3000,
      }
    );
  }, [isOpen, checkoutStep, pendingStoreJarIntent, checkStoreJarStatus]);

  useEffect(() => {
    if (!isOpen || checkoutStep !== 'acquiring' || !pendingStoreInvoice) {
      return;
    }
    return startPaymentBackoffPolling(() =>
      checkStoreInvoiceStatus(
        pendingStoreInvoice.invoiceId,
        pendingStoreInvoice.orderCode
      )
    );
  }, [isOpen, checkoutStep, pendingStoreInvoice, checkStoreInvoiceStatus]);

  const executeStoreJarOrder = async () => {
    if (cartProducts.length === 0) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const authToken = getGuestToken ? await getGuestToken().catch(() => null) : null;
      const jarIntentResult = await fetchJsonWithRetry<any>('/api/orders/monobank-jar/intent', {
        method: 'POST',
        credentials: 'include',
        retries: 2,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({
          productIds: cartProducts.map((p) => p.id),
          buyerName: buyerName.trim(),
          buyerEmail: buyerEmail.trim(),
          shipping: hasPhysicalItems
            ? {
                recipientName: buyerName.trim(),
                phone,
                carrier,
                city,
                addressOrBranch,
                comment: deliveryComment || undefined,
              }
            : undefined,
        }),
      });
      const data = jarIntentResult.data || {};
      if (!jarIntentResult.ok) {
        setErrorMsg(
          extractSafeApiError(
            jarIntentResult,
            'Не вдалося підготувати оплату через «Підтримати через Монобанк».'
          )
        );
        return;
      }

      if (
        data.mode === 'jar' &&
        typeof data.intentId === 'string' &&
        typeof data.orderCode === 'string'
      ) {
        const nextPending: Extract<PendingStorePayment, { mode: 'jar' }> = {
          mode: 'jar',
          intentId: data.intentId,
          ...(typeof data.checkToken === 'string' && data.checkToken
            ? { checkToken: data.checkToken }
            : {}),
          jarUrl: String(data.jarUrl || monobankJarUrl),
          orderCode: data.orderCode,
          totalUah: Number(data.totalUah || totalUah),
          orderTotalUah:
            typeof data.orderTotalUah === 'number' ? data.orderTotalUah : totalUah,
          ...(typeof data.jarMinAmountUah === 'number'
            ? { jarMinAmountUah: data.jarMinAmountUah }
            : {}),
          minAmountAdjusted: Boolean(data.minAmountAdjusted),
          createdAtMs: Date.now(),
        };
        writePendingStorePayment(nextPending);
        setPendingStoreJarIntent(nextPending);
        setPendingStoreInvoice(null);
        setCheckoutStep('jar_pending');
        return;
      }

      setErrorMsg('Не вдалося створити запит на оплату через Банку Монобанку.');
    } catch (err) {
      setErrorMsg(err instanceof Error && err.message ? err.message : 'Помилка з’єднання із сервером.');
    } finally {
      setSubmitting(false);
    }
  };

  const executeStoreMonobankOrder = async () => {
    if (cartProducts.length === 0) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const authToken = getGuestToken ? await getGuestToken().catch(() => null) : null;
      const sealed = await createEncryptedPaymentEnvelope({
        kind: 'store',
        productIds: cartProducts.map((p) => p.id),
        method: 'monobank',
        buyerName,
        buyerEmail,
        authToken,
        shipping: hasPhysicalItems
          ? {
              recipientName: buyerName,
              phone,
              carrier,
              city,
              addressOrBranch,
              comment: deliveryComment || undefined,
            }
          : undefined,
      });

      const orderResult = await fetchJsonWithRetry<any>('/api/orders', {
        method: 'POST',
        retries: 2,
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({
          productIds: cartProducts.map((p) => p.id),
          encryptedPayment: sealed.envelope,
        }),
      });
      const data = orderResult.data || {};
      if (!orderResult.ok) {
        setErrorMsg(extractSafeApiError(orderResult, 'Не вдалося оформити замовлення.'));
        return;
      }

      if (
        data.mode === 'acquiring' &&
        typeof data.invoiceId === 'string' &&
        typeof data.pageUrl === 'string' &&
        typeof data.orderCode === 'string'
      ) {
        const nextInvoice: Extract<PendingStorePayment, { mode: 'acquiring' }> = {
          mode: 'acquiring',
          invoiceId: data.invoiceId,
          pageUrl: data.pageUrl,
          orderCode: data.orderCode,
          totalUah: Number(data.totalUah || totalUah),
          createdAtMs: Date.now(),
        };
        writePendingStorePayment(nextInvoice);
        setPendingStoreInvoice({
          invoiceId: data.invoiceId,
          pageUrl: data.pageUrl,
          orderCode: data.orderCode,
          totalUah: Number(data.totalUah || totalUah),
        });
        setPendingStoreJarIntent(null);
        setCheckoutStep('acquiring');
        return;
      }

      if (data.order?.payment?.status === 'paid' && Array.isArray(data.order.items)) {
        clearPendingStorePayment();
        setLastOrderCode(data.order.orderCode);
        onCheckoutSuccess(data.order.items, data.order.orderCode);
        setCheckoutStep('review');
        onTabChange('library');
        resetFormFields();
        return;
      }

      setErrorMsg('Очікується підтвердження оплати від Монобанк.');
    } catch (err) {
      setErrorMsg(err instanceof Error && err.message ? err.message : 'Помилка з’єднання із сервером.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckout = async (e: FormEvent) => {
    e.preventDefault();
    if (cartProducts.length === 0) return;
    trackClick('action:checkout_submit', 'Оформлення й оплата замовлення через Монобанк', 'store');
    setErrorMsg(null);

    if (buyerName.trim().length < 2 || !buyerEmail.includes('@')) {
      setErrorMsg('Вкажіть ім’я отримувача та дійсний email.');
      return;
    }

    if (hasPhysicalItems) {
      if (phone.replace(/\D/g, '').length < 9 || city.trim().length < 2 || addressOrBranch.trim().length < 3) {
        setErrorMsg('Будь ласка, вкажіть коректний номер телефону, місто та відділення або поштомат Нової Пошти.');
        return;
      }
    }

    if (monobankAcquiringEnabled) {
      await executeStoreMonobankOrder();
      return;
    }
    if (hasMonobankJar) {
      await executeStoreJarOrder();
      return;
    }
    setErrorMsg('Оплату через «Підтримати через Монобанк» наразі не налаштовано.');
  };

  const handleCancelStoreJarIntent = async () => {
    if (!pendingStoreJarIntent || cancellingStoreJar) {
      clearPendingStorePayment();
      setCheckoutStep('checkout');
      setPendingStoreInvoice(null);
      setPendingStoreJarIntent(null);
      setCopiedJarLink(false);
      setErrorMsg(null);
      return;
    }
    setCancellingStoreJar(true);
    setErrorMsg(null);
    try {
      const authToken = getGuestToken ? await getGuestToken().catch(() => null) : null;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const cancelRes = await fetch('/api/orders/monobank-jar/cancel', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          intentId: pendingStoreJarIntent.intentId,
          ...(pendingStoreJarIntent.checkToken
            ? { checkToken: pendingStoreJarIntent.checkToken }
            : {}),
        }),
      });
      const cancelParsed = await parseJsonResponseSafe<any>(cancelRes);
      const data = cancelParsed.data || {};
      if (data?.paid && data?.order) {
        clearPendingStorePayment();
        setPendingStoreJarIntent(null);
        setLastOrderCode(data.order.orderCode);
        onCheckoutSuccess(data.order.items || [], data.order.orderCode);
        setCheckoutStep('review');
        onTabChange('library');
        resetFormFields();
        return;
      }
    } catch {
      // Clear local pending state even if network cancel fails
    } finally {
      setCancellingStoreJar(false);
    }
    clearPendingStorePayment();
    setCheckoutStep('checkout');
    setPendingStoreInvoice(null);
    setPendingStoreJarIntent(null);
    setCopiedJarLink(false);
    setErrorMsg(null);
  };

  const handleCopyGdocLink = async (productId: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrlId(productId);
      setTimeout(() => setCopiedUrlId(null), 2200);
    } catch {
      // Ignore if clipboard unavailable
    }
  };

  const handleDownloadLibraryFile = useCallback(
    async (itemKey: string, href: string, fallbackFileName: string) => {
      if (downloadingLibraryKey) return;
      setDownloadingLibraryKey(itemKey);
      setLibraryDownloadError(null);
      try {
        const headers: Record<string, string> = {};
        if (getGuestToken) {
          const token = await getGuestToken();
          if (token) {
            headers.Authorization = `Bearer ${token}`;
          }
        }
        const res = await fetch(href, {
          credentials: 'include',
          headers,
        });
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          setLibraryDownloadError(
            errData.error ||
              'Файл видання наразі недоступний. Зверніться до автора або спробуйте пізніше.'
          );
          return;
        }
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = fallbackFileName;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      } catch {
        setLibraryDownloadError('Помилка з’єднання із сервером під час завантаження файлу.');
      } finally {
        setDownloadingLibraryKey(null);
      }
    },
    [downloadingLibraryKey, getGuestToken]
  );

  const handleRestore = async (e: FormEvent) => {
    e.preventDefault();
    if (!restoreQuery.trim()) return;
    setRestoring(true);
    setRestoreStatus(null);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (getGuestToken) {
        const token = await getGuestToken();
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
      }
      const restoreResult = await fetchJsonWithRetry<any>('/api/orders/restore', {
        method: 'POST',
        credentials: 'include',
        retries: 1,
        headers,
        body: JSON.stringify({ query: restoreQuery }),
      });
      const data = restoreResult.data || {};
      if (!restoreResult.ok) {
        setRestoreStatus({
          ok: false,
          text: extractSafeApiError(restoreResult, 'Не вдалося знайти покупки.'),
        });
        return;
      }
      if (!Array.isArray(data.items) || data.items.length === 0) {
        setRestoreStatus({ ok: false, text: 'Оплачених замовлень за цим кодом не знайдено.' });
      } else {
        onRestoreOrders(data.items);
        setRestoreStatus({ ok: true, text: `Відновлено доступ до ${data.items.length} позицій.` });
        setRestoreQuery('');
      }
    } catch {
      setRestoreStatus({ ok: false, text:'Помилка з’єднання із сервером.'});
    } finally {
      setRestoring(false);
    }
  };

  const deliveryExpectationText =
    hasPhysicalItems && hasDigitalItems
      ? 'Електронний доступ відкриється одразу · паперові видання відправляються Новою Поштою'
      : hasPhysicalItems
        ? 'Відправка виключно Новою Поштою (у відділення або поштомат)'
        : 'Миттєвий доступ до файлів і посилань одразу після оплати';

  return (
    <AnimatePresence>
      {isOpen && (
        <m.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-50 bg-ink/60 dark:bg-black/78 flex justify-end"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label="Кошик та придбані видання"
        >
          <m.aside
            initial={{ x:'100%'}}
            animate={{ x: 0 }}
            exit={{ x:'100%'}}
            transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
            className="bg-paper dark:bg-night w-full sm:max-w-[500px] h-full flex flex-col shadow-2xl will-change-transform text-ink dark:text-cream"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Pinned Drawer Header */}
            <header className="px-5 sm:px-6 pt-4 pb-3.5 bg-white dark:bg-night-panel shrink-0 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-1 p-1 bg-paper-warm dark:bg-night-card rounded-xl min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      onTabChange('cart');
                      setErrorMsg(null);
                    }}
                    className={`min-h-[40px] px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all duration-150 whitespace-nowrap cursor-pointer tabular-nums ${
                      activeTab ==='cart'
                        ?'bg-white dark:bg-night-elevated text-ink dark:text-cream shadow-xs'
                        :'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream'
                    }`}
                  >
                    Кошик ({cartProducts.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onTabChange('library');
                      setErrorMsg(null);
                    }}
                    className={`min-h-[40px] px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all duration-150 whitespace-nowrap cursor-pointer tabular-nums ${
                      activeTab ==='library'
                        ?'bg-white dark:bg-night-elevated text-ink dark:text-cream shadow-xs'
                        :'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream'
                    }`}
                  >
                    Придбання ({unlockedItems.length})
                  </button>
                </div>

                <button
                  type="button"
                  onClick={onClose}
                  className="w-11 h-11 sm:w-10 sm:h-10 -mr-1.5 inline-flex items-center justify-center text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-elevated active:scale-[0.95] rounded-xl transition-all duration-150 cursor-pointer shrink-0"
                  aria-label="Закрити панель кошика"
                >
                  <X className="w-5 h-5"/>
                </button>
              </div>

              {/* Contextual Step Bar inside Cart tab when items exist */}
              {activeTab ==='cart'&& cartProducts.length > 0 && (
                <div className="flex items-center justify-between gap-3 pt-1 text-xs">
                  {checkoutStep === 'acquiring' || checkoutStep === 'jar_pending' ? (
                    <button
                      type="button"
                      disabled={checkoutStep === 'jar_pending' && cancellingStoreJar}
                      onClick={() => {
                        if (checkoutStep === 'jar_pending') {
                          void handleCancelStoreJarIntent();
                          return;
                        }
                        clearPendingStorePayment();
                        setCheckoutStep('checkout');
                        setPendingStoreInvoice(null);
                        setPendingStoreJarIntent(null);
                        setCopiedJarLink(false);
                        setErrorMsg(null);
                      }}
                      className="inline-flex items-center gap-1.5 min-h-[32px] -ml-1.5 px-1.5 text-ink-muted dark:text-sandstone-light hover:text-pine dark:hover:text-white font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap disabled:opacity-55"
                    >
                      <ArrowLeft className="w-3.5 h-3.5 shrink-0" strokeWidth={1.85} />
                      <span>
                        {checkoutStep === 'jar_pending' && cancellingStoreJar
                          ? 'Скасування...'
                          : 'Змінити дані замовлення'}
                      </span>
                    </button>
                  ) : checkoutStep ==='checkout'? (
                    <button
                      type="button"
                      onClick={() => {
                        setCheckoutStep('review');
                        setErrorMsg(null);
                      }}
                      className="inline-flex items-center gap-1.5 min-h-[32px] -ml-1.5 px-1.5 text-ink-muted dark:text-sandstone-light hover:text-pine dark:hover:text-white font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <ArrowLeft className="w-3.5 h-3.5 shrink-0"strokeWidth={1.85} />
                      <span>Назад до кошика</span>
                    </button>
                  ) : (
                    <span className="text-ink-muted dark:text-sandstone-light font-medium">
                      Крок 1 з 2 · Перевірка замовлення
                    </span>
                  )}

                  <div className="flex items-center gap-1.5 font-mono text-xs tabular-nums text-ink-muted dark:text-sandstone-light shrink-0">
                    <span
                      className={
                        checkoutStep ==='review'
                          ?'text-ink dark:text-cream font-semibold'
                          :''
                      }
                    >
                      01 Кошик
                    </span>
                    <span aria-hidden="true">/</span>
                    <span
                      className={
                        checkoutStep !=='review'
                          ?'text-pine dark:text-silver font-semibold'
                          :''
                      }
                    >
                      02 Оплата
                    </span>
                  </div>
                </div>
              )}
            </header>

            {/* Independent Scrollable Drawer Body */}
            <div ref={scrollBodyRef} className="flex-1 overflow-y-auto overscroll-contain px-5 sm:px-6 py-5">
              {activeTab ==='cart'? (
                cartProducts.length === 0 ? (
                  /* Empty Cart State */
                  <div className="py-12 sm:py-16 flex flex-col items-center text-center">
                    <div className="w-12 h-12 rounded-2xl bg-paper-warm dark:bg-night-card flex items-center justify-center text-ink-muted dark:text-sandstone-light mb-4">
                      <ShoppingBag className="w-5 h-5"strokeWidth={1.65} />
                    </div>
                    <h3 className="font-serif text-2xl font-semibold text-ink dark:text-cream mb-2">
                      Ваш кошик порожній
                    </h3>
                    <p className="text-sm text-ink-muted dark:text-sandstone-light max-w-xs leading-relaxed mb-6">
                      Оберіть електронну чи паперову книгу, «Тіло вірша» в антирамці або гостьовий доступ до роману.
                    </p>

                    <div className="flex flex-wrap items-center justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={onClose}
                        className="btn-editorial-primary min-h-[44px] px-5 py-2.5 text-xs"
                      >
                        <span>Переглянути видання</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onTabChange('library')}
                        className="btn-editorial-secondary min-h-[44px] px-4 py-2.5 text-xs"
                      >
                        <span>Мої придбання</span>
                      </button>
                    </div>
                  </div>
                ) : checkoutStep ==='review'? (
                  /* STEP 1: Clean Cart Items Review */
                  <div className="space-y-6">
                    <div className="space-y-3">
                      <AnimatePresence initial={false}>
                        {cartProducts.map((item) => {
                          const basePrice = Math.max(0, Math.round(Number(item.priceUah) || 0));
                          const finalPrice = getEffectivePriceUah(item);
                          const hasDiscount = finalPrice < basePrice;
                          const itemSavings = basePrice - finalPrice;

                          return (
                            <m.div
                              key={item.id}
                              layout
                              initial={{ opacity: 0, y: 6 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, x: 24, transition: { duration: 0.16 } }}
                              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                              className="p-3.5 bg-white dark:bg-night-card rounded-xl flex items-start gap-3.5"
                            >
                              <div className="w-16 shrink-0 rounded-lg overflow-hidden">
                                <EditorialImage
                                  src={item.coverImage}
                                  alt={item.title}
                                  titleFallback={item.title}
                                  aspectClassName="aspect-[3/4]"
                                />
                              </div>

                              <div className="flex-1 min-w-0 pt-0.5">
                                <p className="text-xs text-ink-muted dark:text-sandstone-light truncate mb-0.5">
                                  {getCartItemTypeLabel(item)}
                                </p>
                                <h4 className="font-serif text-lg font-semibold text-ink dark:text-cream leading-snug line-clamp-2">
                                  {item.title}
                                </h4>

                                <div className="flex flex-wrap items-baseline gap-2 font-mono tabular-nums mt-2">
                                  <span className="text-sm font-semibold text-ink dark:text-cream">
                                    {finalPrice} ₴
                                  </span>
                                  {hasDiscount && (
                                    <>
                                      <span className="text-xs text-ink-muted dark:text-stone-warm line-through">
                                        {basePrice} ₴
                                      </span>
                                      <span className="text-xs font-medium text-pine dark:text-silver">
                                        −{itemSavings} ₴
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>

                              <button
                                type="button"
                                onClick={() => onRemoveFromCart(item.id)}
                                className="w-11 h-11 sm:w-10 sm:h-10 -mr-1.5 inline-flex items-center justify-center text-ink-muted dark:text-sandstone-light hover:text-rose-700 dark:hover:text-rose-400 hover:bg-paper-warm dark:hover:bg-night-elevated active:scale-[0.94] rounded-lg transition-all duration-150 cursor-pointer shrink-0"
                                aria-label={`Видалити ${item.title} з кошика`}
                                title="Видалити позицію"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </m.div>
                          );
                        })}
                      </AnimatePresence>
                    </div>

                    {/* Transparent Delivery & Order Expectation Note */}
                    <div className="pt-4 space-y-2.5 text-xs text-ink-muted dark:text-sandstone-light">
                      <div className="flex items-start gap-2.5">
                        {hasPhysicalItems ? (
                          <Truck className="w-4 h-4 text-pine dark:text-silver shrink-0 mt-0.5" strokeWidth={1.75} />
                        ) : (
                          <Sparkles className="w-4 h-4 text-pine dark:text-silver shrink-0 mt-0.5" strokeWidth={1.75} />
                        )}
                        <p className="leading-relaxed">{deliveryExpectationText}</p>
                      </div>

                      {catalogSavingsUah > 0 && (
                        <div className="flex items-center justify-between pt-1 font-mono tabular-nums text-ink dark:text-cream">
                          <span className="font-sans text-ink-muted dark:text-sandstone-light">Знижка на акційні товари</span>
                          <span className="text-pine dark:text-silver font-medium">−{catalogSavingsUah} ₴</span>
                        </div>
                      )}
                    </div>
                  </div>
                ) : checkoutStep === 'jar_pending' && pendingStoreJarIntent ? (
                  /* STEP 2A: Verified Monobank Jar Store Payment */
                  (() => {
                    const jarPayUrl = buildMonobankJarPayUrl(
                      pendingStoreJarIntent.jarUrl,
                      pendingStoreJarIntent.totalUah,
                      `Крамниця: #${pendingStoreJarIntent.orderCode}`
                    );
                    return (
                      <div className="space-y-5">
                        <div className="p-4 sm:p-5 rounded-xl bg-white dark:bg-night-card space-y-4">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-ink dark:text-cream">
                              Оплата через «Підтримати через Монобанк»
                            </span>
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-ink text-white text-xs font-semibold font-mono tabular-nums">
                              #{pendingStoreJarIntent.orderCode} · {pendingStoreJarIntent.totalUah} ₴
                            </span>
                          </div>

                          <p className="text-xs text-ink-muted dark:text-sandstone-light leading-relaxed">
                            Перейдіть у Монобанк і поповніть Банку на{' '}
                            <strong className="font-mono text-ink dark:text-cream tabular-nums">
                              {pendingStoreJarIntent.totalUah} ₴
                            </strong>{' '}
                            — суму вже підставлено автоматично. Щойно переказ надійде, замовлення підтвердиться саме й квитанція прийде на пошту.
                          </p>

                          {pendingStoreJarIntent.minAmountAdjusted &&
                            typeof pendingStoreJarIntent.orderTotalUah === 'number' && (
                              <p className="text-xs text-amber-800 dark:text-amber-300 leading-relaxed bg-amber-50/80 dark:bg-amber-950/30 px-3 py-2 rounded-lg">
                                Мінімальна сума поповнення Банки Монобанку —{' '}
                                <strong className="font-mono tabular-nums">
                                  {pendingStoreJarIntent.jarMinAmountUah ||
                                    pendingStoreJarIntent.totalUah}{' '}
                                  ₴
                                </strong>{' '}
                                (сума кошика — {pendingStoreJarIntent.orderTotalUah} ₴).
                              </p>
                            )}

                          {pendingStoreJarIntent.statusText && (
                            <p className="text-xs font-medium text-pine dark:text-silver" role="status">
                              {pendingStoreJarIntent.statusText}
                            </p>
                          )}

                          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                            <a
                              href={sanitizeSafeHref(jarPayUrl)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex-1 inline-flex items-center justify-center gap-2 min-h-[46px] px-5 py-2.5 rounded-xl bg-ink dark:bg-white text-white dark:text-ink text-xs sm:text-sm font-semibold hover:opacity-92 transition-opacity"
                            >
                              <span>Підтримати через Монобанк · {pendingStoreJarIntent.totalUah} ₴</span>
                              <ExternalLink className="w-4 h-4 shrink-0" />
                            </a>

                            <button
                              type="button"
                              onClick={() => {
                                if (jarPayUrl && navigator.clipboard?.writeText) {
                                  void navigator.clipboard.writeText(jarPayUrl).then(() => {
                                    setCopiedJarLink(true);
                                    window.setTimeout(() => setCopiedJarLink(false), 2500);
                                  });
                                }
                              }}
                              className="btn-editorial-secondary min-h-[46px] px-3.5 py-2.5 text-xs"
                              title="Скопіювати посилання на оплату"
                            >
                              {copiedJarLink ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-silver" />
                                  <span>Скопійовано</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  <span>Посилання</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })()
                ) : checkoutStep === 'acquiring' && pendingStoreInvoice ? (
                  /* STEP 2B: Verified Monobank Acquiring Invoice Status */
                  <div className="space-y-5">
                    <div className="p-4 sm:p-5 rounded-xl bg-white dark:bg-night-card space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-ink dark:text-cream">
                          Рахунок Монобанк створено
                        </span>
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-ink text-white text-xs font-semibold font-mono tabular-nums">
                          {pendingStoreInvoice.totalUah} ₴
                        </span>
                      </div>

                      <p className="text-xs text-ink-muted dark:text-sandstone-light leading-relaxed">
                        Перейдіть на сторінку оплати Монобанк для підтвердження платежу на суму{' '}
                        <strong className="font-mono text-ink dark:text-cream">
                          {pendingStoreInvoice.totalUah} ₴
                        </strong>{' '}
                        (замовлення #{pendingStoreInvoice.orderCode}). Доступ і підтвердження відкриються автоматично одразу після оплати.
                      </p>

                      {pendingStoreInvoice.statusText && (
                        <p className="text-xs font-medium text-pine dark:text-silver" role="status">
                          {pendingStoreInvoice.statusText}
                        </p>
                      )}

                      <a
                        href={sanitizeSafeHref(pendingStoreInvoice.pageUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full inline-flex items-center justify-center gap-2 min-h-[46px] px-5 py-2.5 rounded-xl bg-ink dark:bg-white text-white dark:text-ink text-xs sm:text-sm font-semibold hover:opacity-92 transition-opacity"
                      >
                        <span>Відкрити оплату Монобанк · {pendingStoreInvoice.totalUah} ₴</span>
                        <ExternalLink className="w-4 h-4 shrink-0" />
                      </a>
                    </div>
                  </div>
                ) : (
                  /* STEP 2: Clean Structured Checkout Form */
                  <form id="checkout-form" onSubmit={handleCheckout} className="space-y-6">
                    {/* Compact Itemized Context Strip (non-boxed) */}
                    <div className="pb-4 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                          {cartProducts.map((p) => p.title).join(', ')}
                        </p>
                        <p className="text-xs text-ink-muted dark:text-sandstone-light mt-0.5 tabular-nums">
                          {formatUkCount(cartProducts.length,'позиція','позиції','позицій')}
                          {hasPhysicalItems ?' · Нова Пошта':' · Цифровий доступ'}
                        </p>
                      </div>
                      <span className="font-mono text-base font-semibold text-ink dark:text-cream tabular-nums shrink-0">
                        {totalUah} ₴
                      </span>
                    </div>

                    {/* Section 01: Recipient Contact */}
                    <fieldset className="space-y-3.5">
                      <legend className="text-xs font-semibold text-ink dark:text-cream tracking-[0.01em] mb-1">
                        01. Дані отримувача
                      </legend>

                      <div>
                        <label htmlFor="buyer-name"className="block text-xs font-medium text-ink-muted dark:text-sandstone-light mb-1.5">
                          Ім’я та прізвище
                        </label>
                        <input
                          id="buyer-name"
                          type="text"
                          required
                          autoComplete="name"
                          value={buyerName}
                          onChange={(e) => setBuyerName(e.target.value)}
                          placeholder="Олена Ковальчук"
                          className="input-editorial min-h-[44px]"
                        />
                      </div>

                      <div>
                        <label htmlFor="buyer-email"className="block text-xs font-medium text-ink-muted dark:text-sandstone-light mb-1.5">
                          Email для квитанції та доступу
                        </label>
                        <input
                          id="buyer-email"
                          type="email"
                          required
                          autoComplete="email"
                          value={buyerEmail}
                          onChange={(e) => setBuyerEmail(e.target.value)}
                          placeholder="reader@example.com"
                          className="input-editorial min-h-[44px]"
                        />
                      </div>
                    </fieldset>

                    {/* Section 02: Physical Shipping (Nova Poshta Only) */}
                    {hasPhysicalItems && (
                      <fieldset className="pt-5 space-y-3.5">
                        <legend className="flex items-center gap-2 text-xs font-semibold text-ink dark:text-cream tracking-[0.01em]">
                          <span>02. Доставка Новою Поштою</span>
                        </legend>

                        <div className="px-3.5 py-2.5 rounded-xl bg-paper-warm dark:bg-night-card flex items-center justify-between gap-2 text-xs">
                          <span className="inline-flex items-center gap-2 font-semibold text-ink dark:text-cream">
                            <Truck className="w-4 h-4 text-pine dark:text-silver shrink-0" strokeWidth={1.75} />
                            <span>Нова Пошта</span>
                          </span>
                          <span className="text-xs text-ink-muted dark:text-sandstone-light">
                            Відділення або поштомат
                          </span>
                        </div>

                        <div>
                          <label htmlFor="ship-phone"className="block text-xs font-medium text-ink-muted dark:text-sandstone-light mb-1.5">
                            Контактний телефон
                          </label>
                          <input
                            id="ship-phone"
                            type="tel"
                            required
                            autoComplete="tel"
                            value={phone}
                            onChange={(e) => setPhone(e.target.value)}
                            placeholder="+380 67 123 45 67"
                            className="input-editorial min-h-[44px] font-mono"
                          />
                        </div>

                        <div>
                          <label htmlFor="ship-city"className="block text-xs font-medium text-ink-muted dark:text-sandstone-light mb-1.5">
                            Місто / населений пункт
                          </label>
                          <input
                            id="ship-city"
                            type="text"
                            required
                            autoComplete="address-level2"
                            value={city}
                            onChange={(e) => setCity(e.target.value)}
                            placeholder="Львів"
                            className="input-editorial min-h-[44px]"
                          />
                        </div>

                        <div>
                          <label htmlFor="ship-address"className="block text-xs font-medium text-ink-muted dark:text-sandstone-light mb-1.5">
                            Номер відділення або поштомату Нової Пошти
                          </label>
                          <input
                            id="ship-address"
                            type="text"
                            required
                            autoComplete="street-address"
                            value={addressOrBranch}
                            onChange={(e) => setAddressOrBranch(e.target.value)}
                            placeholder="Відділення №12 або поштомат №..."
                            className="input-editorial min-h-[44px]"
                          />
                        </div>

                        <div>
                          <label htmlFor="ship-comment"className="block text-xs font-medium text-ink-muted dark:text-sandstone-light mb-1.5">
                            Автограф або побажання (необов’язково)
                          </label>
                          <input
                            id="ship-comment"
                            type="text"
                            value={deliveryComment}
                            onChange={(e) => setDeliveryComment(e.target.value)}
                            placeholder="Наприклад: підписати для Олени"
                            className="input-editorial min-h-[44px]"
                          />
                        </div>
                      </fieldset>
                    )}

                    {!hasMonobankJar && !monobankAcquiringEnabled && (
                      <p className="pt-2 text-xs text-amber-800 dark:text-amber-300 font-medium" role="status">
                        Оплату через «Підтримати через Монобанк» наразі не налаштовано.
                      </p>
                    )}
                  </form>
                )
              ) : (
                /* LIBRARY TAB: Unlocked & Purchased Materials */
                <div className="space-y-6">
                  {lastOrderCode && (
                    <div className="p-4 bg-emerald-50 dark:bg-night-card rounded-xl flex items-start justify-between gap-3">
                      <div className="text-xs text-emerald-900 dark:text-cream space-y-1">
                        <p className="font-semibold flex items-center gap-1.5">
                          <ShieldCheck className="w-4 h-4 shrink-0"/>
                          <span className="tabular-nums">Замовлення #{lastOrderCode} підтверджено</span>
                        </p>
                        <p className="leading-relaxed text-emerald-800/90 dark:text-[#D4D4D4]">
                          Цифрові файли доступні нижче, а замовлення з доставкою передано автору для відправки.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLastOrderCode(null)}
                        className="w-8 h-8 inline-flex items-center justify-center text-emerald-800 dark:text-silver hover:bg-emerald-100 dark:hover:bg-night-elevated rounded-lg transition-colors cursor-pointer shrink-0"
                        aria-label="Приховати сповіщення"
                      >
                        <X className="w-4 h-4"/>
                      </button>
                    </div>
                  )}

                  {libraryDownloadError && (
                    <div
                      role="alert"
                      className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 flex items-start justify-between gap-2 text-xs text-rose-800 dark:text-rose-200"
                    >
                      <span>{libraryDownloadError}</span>
                      <button
                        type="button"
                        onClick={() => setLibraryDownloadError(null)}
                        aria-label="Сховати помилку завантаження"
                        className="p-0.5 rounded hover:bg-black/5 cursor-pointer shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {unlockedItems.length === 0 ? (
                    <div className="py-10 flex flex-col items-center text-center">
                      <div className="w-12 h-12 rounded-2xl bg-paper-warm dark:bg-night-card flex items-center justify-center text-ink-muted dark:text-sandstone-light mb-4">
                        <Package className="w-5 h-5"strokeWidth={1.65} />
                      </div>
                      <h3 className="font-serif text-2xl font-semibold text-ink dark:text-cream mb-2">
                        Тут будуть ваші видання
                      </h3>
                      <p className="text-sm text-ink-muted dark:text-sandstone-light max-w-xs leading-relaxed">
                        Після оформлення замовлення тут з’являться посилання на завантаження електронних книг, Google Документи та статуси доставки.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {unlockedItems.map((item) => {
                        const itemKey = getUnlockedDedupKey(item);
                        return (
                        <article
                          key={itemKey}
                          className="p-4 bg-white dark:bg-night-card rounded-xl space-y-3"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs text-ink-muted dark:text-sandstone-light">
                            <span>{getUnlockedTypeLabel(item)}</span>
                            <span className="font-mono tabular-nums">#{item.orderCode}</span>
                          </div>

                          <h4 className="font-serif text-2xl font-semibold text-ink dark:text-cream leading-snug">
                            {item.title}
                          </h4>

                          {item.type ==='wip_gdoc'&& item.gdocGuestUrl ? (
                            <div className="space-y-3 pt-1">
                              {item.progressLabel && (
                                <p className="text-xs text-ink-muted dark:text-sandstone-light">
                                  Актуальний обсяг: {item.progressLabel}
                                </p>
                              )}

                              <div className="px-3 py-2.5 bg-white dark:bg-night-panel rounded-lg flex items-center gap-2">
                                <FileText className="w-4 h-4 text-pine dark:text-silver shrink-0"/>
                                <span className="font-mono text-xs text-ink dark:text-cream truncate flex-1">
                                  {item.gdocGuestUrl}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <a
                                  href={sanitizeSafeHref(item.gdocGuestUrl)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="btn-editorial-primary min-h-[42px]"
                                >
                                  <ExternalLink className="w-3.5 h-3.5"/>
                                  <span>Відкрити Google Документ</span>
                                </a>

                                <button
                                  type="button"
                                  onClick={() => handleCopyGdocLink(item.productId, item.gdocGuestUrl!)}
                                  className="btn-editorial-secondary min-h-[42px] px-3.5 py-2"
                                >
                                  {copiedUrlId === item.productId ? (
                                    <>
                                      <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-silver"/>
                                      <span>Скопійовано</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3.5 h-3.5"/>
                                      <span>Копіювати</span>
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>
                          ) : item.type ==='prose_access'? (
                            <div className="space-y-3 pt-1">
                              <p className="text-xs font-medium text-emerald-800 dark:text-silver inline-flex items-center gap-1.5">
                                <ShieldCheck className="w-3.5 h-3.5"/>
                                <span>
                                  {item.hasPdf
                                    ?'PDF-документ та текст доступні у розділі «Проза»'
                                    :'Повний текст доступний у розділі «Проза»'}
                                </span>
                              </p>
                              {item.hasPdf && item.pdfFileName && (
                                <p className="text-xs font-mono text-ink dark:text-cream bg-white dark:bg-night-panel rounded-lg px-3 py-2 flex items-center justify-between gap-2">
                                  <span className="truncate">{item.pdfFileName}</span>
                                  {item.pdfFileSize && (
                                    <span className="text-ink-muted dark:text-sandstone-light shrink-0 tabular-nums">
                                      {item.pdfFileSize < 1024 * 1024
                                        ?`${Math.max(1, Math.round(item.pdfFileSize / 1024))} КБ`
                                        :`${(item.pdfFileSize / (1024 * 1024)).toFixed(1)} МБ`}
                                    </span>
                                  )}
                                </p>
                              )}
                              <div className="flex flex-wrap items-center gap-2">
                                <a
                                  href={getProseReaderWindowUrl(item.proseId || item.productId)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={onClose}
                                  className="btn-editorial-primary min-h-[42px]"
                                >
                                  <BookOpen className="w-3.5 h-3.5"/>
                                  <span>{item.hasPdf ? 'Читати PDF / історію' : 'Читати історію'}</span>
                                </a>
                                {item.hasPdf && (
                                  <button
                                    type="button"
                                    disabled={downloadingLibraryKey === `${itemKey}:pdf`}
                                    onClick={() =>
                                      void handleDownloadLibraryFile(
                                        `${itemKey}:pdf`,
                                        `/api/prose/${encodeURIComponent(item.proseId || item.productId)}/pdf?order=${encodeURIComponent(item.orderCode)}&download=1`,
                                        item.pdfFileName || `${item.proseId || item.productId}.pdf`
                                      )
                                    }
                                    className="btn-editorial-ink min-h-[42px] cursor-pointer disabled:opacity-60"
                                  >
                                    {downloadingLibraryKey === `${itemKey}:pdf` ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Download className="w-3.5 h-3.5" />
                                    )}
                                    <span>Завантажити PDF</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          ) : isPhysicalProduct(item.type) ? (
                            <div className="space-y-2 pt-1 text-xs text-[#444440] dark:text-parchment">
                              <p className="font-medium text-emerald-800 dark:text-silver inline-flex items-center gap-1.5">
                                <ShieldCheck className="w-3.5 h-3.5"/>
                                <span>Оплачено ({item.paymentTransactionId ||'Підтверджено'})</span>
                              </p>
                              {item.shippingSummary && (
                                <p className="p-3 bg-white dark:bg-night-panel rounded-lg leading-relaxed">
                                  Доставка: {item.shippingSummary}
                                </p>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-3 pt-1">
                              {item.formats && (
                                <p className="text-xs text-ink-muted dark:text-sandstone-light">
                                  Формати: {item.formats}
                                </p>
                              )}
                              {item.ebookFileName && (
                                <p className="text-xs font-mono text-ink dark:text-cream bg-white dark:bg-night-panel rounded-lg px-3 py-2 flex items-center justify-between gap-2">
                                  <span className="truncate">{item.ebookFileName}</span>
                                  {item.ebookFileSize && (
                                    <span className="text-ink-muted dark:text-sandstone-light shrink-0 tabular-nums">
                                      {item.ebookFileSize < 1024 * 1024
                                        ?`${Math.max(1, Math.round(item.ebookFileSize / 1024))} КБ`
                                        :`${(item.ebookFileSize / (1024 * 1024)).toFixed(1)} МБ`}
                                    </span>
                                  )}
                                </p>
                              )}
                              <button
                                type="button"
                                disabled={downloadingLibraryKey === `${itemKey}:ebook`}
                                onClick={() => {
                                  const rawHref =
                                    item.downloadUrl ||
                                    `/api/ebooks/${encodeURIComponent(item.productId)}/download?order=${encodeURIComponent(item.orderCode)}`;
                                  void handleDownloadLibraryFile(
                                    `${itemKey}:ebook`,
                                    sanitizeSafeHref(rawHref),
                                    item.ebookFileName || `${item.productId}.epub`
                                  );
                                }}
                                className="btn-editorial-ink min-h-[42px] cursor-pointer disabled:opacity-60"
                              >
                                {downloadingLibraryKey === `${itemKey}:ebook` ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Download className="w-3.5 h-3.5" />
                                )}
                                <span>
                                  {item.ebookFileName
                                    ?`Завантажити (${item.ebookFileName.split('.').pop()?.toUpperCase() ||'файл'})`
                                    :'Завантажити електронну книгу'}
                                </span>
                              </button>
                            </div>
                          )}
                        </article>
                        );
                      })}
                    </div>
                  )}

                  {/* Restore Orders Utility */}
                  <div className="pt-5">
                    <p className="text-xs font-semibold text-ink dark:text-cream mb-1">
                      Відновити попередні замовлення
                    </p>
                    <p className="text-xs text-ink-muted dark:text-sandstone-light mb-3">
                      Введіть номер замовлення (наприклад, AD-1042) або email, підтверджений через Google.
                    </p>
                    <form onSubmit={handleRestore} className="flex gap-2">
                      <input
                        type="text"
                        value={restoreQuery}
                        onChange={(e) => setRestoreQuery(e.target.value)}
                        placeholder="email або AD-1042"
                        className="input-editorial min-h-[42px] py-2 text-xs flex-1 min-w-0"
                      />
                      <button
                        type="submit"
                        disabled={restoring}
                        className="btn-editorial-secondary min-h-[42px] px-4 py-2"
                      >
                        <Search className="w-3.5 h-3.5"/>
                        <span>{restoring ?'Пошук...':'Знайти'}</span>
                      </button>
                    </form>
                    {restoreStatus && (
                      <p
                        className={`text-xs mt-2.5 ${
                          restoreStatus.ok
                            ? 'text-emerald-700 dark:text-silver font-medium'
                            : 'text-rose-700 dark:text-rose-400'
                        }`}
                        role="status"
                      >
                        {restoreStatus.text}
                      </p>
                    )}
                  </div>

                  {/* Guest Device Privacy Wipe Control */}
                  {onClearDeviceLibrary && (
                    <div className="p-4 bg-white dark:bg-night-card rounded-xl space-y-2.5">
                      <div className="flex items-start gap-2.5">
                        <ShieldCheck className="w-4 h-4 text-pine dark:text-silver shrink-0 mt-0.5" />
                        <div className="space-y-1">
                          <p className="text-xs font-semibold text-ink dark:text-cream">
                            Приватність на цьому пристрої
                          </p>
                          <p className="text-xs text-ink-muted dark:text-sandstone-light leading-relaxed">
                            Адреса доставки, телефон і платіжні реквізити не зберігаються в пам’яті браузера. Якщо ви користуєтеся спільним пристроєм, ви можете очистити локальний список придбань — покупки легко відновити за email або кодом замовлення.
                          </p>
                        </div>
                      </div>

                      {unlockedItems.length > 0 && (
                        <div className="pt-1">
                          {confirmClearDevice ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  onClearDeviceLibrary();
                                  setConfirmClearDevice(false);
                                  setDeviceClearedNotice(true);
                                  setLastOrderCode(null);
                                }}
                                className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold bg-rose-700 text-white hover:bg-rose-800 rounded-lg transition-colors cursor-pointer"
                              >
                                Так, очистити з цього пристрою
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmClearDevice(false)}
                                className="btn-editorial-secondary min-h-[38px] px-3.5 py-1.5 text-xs"
                              >
                                Скасувати
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmClearDevice(true);
                                setDeviceClearedNotice(false);
                              }}
                              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-400 bg-rose-700/10 dark:bg-rose-400/15 hover:bg-rose-700/15 dark:hover:bg-rose-400/25 rounded-lg transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Очистити дані доступу на цьому пристрої</span>
                            </button>
                          )}
                        </div>
                      )}

                      {deviceClearedNotice && (
                        <p className="text-xs text-emerald-700 dark:text-silver font-medium" role="status">
                          Локальні дані доступу на цьому пристрої очищено.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Pinned Bottom Summary & Thumb-Zone Action Dock (Cart Tab Only when non-empty) */}
            {activeTab ==='cart'&& cartProducts.length > 0 && (
              <footer className="px-5 sm:px-6 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] bg-white dark:bg-night-panel shrink-0 space-y-3">
                {errorMsg && checkoutStep !=='review'&& (
                  <p className="text-xs text-rose-700 dark:text-rose-400 font-medium leading-snug"role="alert">
                    {errorMsg}
                  </p>
                )}

                {checkoutStep !== 'checkout' && (
                  <div className="flex items-baseline justify-between gap-4">
                    <div>
                      <p className="text-xs text-ink-muted dark:text-sandstone-light tabular-nums">
                        До сплати · {formatUkCount(cartProducts.length,'видання','видання','видань')}
                      </p>
                    </div>
                    <div className="flex items-baseline gap-2 font-mono tabular-nums">
                      {checkoutStep === 'jar_pending' &&
                      pendingStoreJarIntent?.minAmountAdjusted ? (
                        <>
                          {typeof pendingStoreJarIntent.orderTotalUah === 'number' && (
                            <span className="text-xs text-ink-muted dark:text-stone-warm line-through">
                              {pendingStoreJarIntent.orderTotalUah} ₴
                            </span>
                          )}
                          <span className="text-2xl font-semibold text-ink dark:text-cream">
                            {pendingStoreJarIntent.totalUah} ₴
                          </span>
                        </>
                      ) : (
                        <>
                          {savingsUah > 0 && (
                            <span className="text-xs text-ink-muted dark:text-stone-warm line-through">
                              {originalTotalUah} ₴
                            </span>
                          )}
                          <span className="text-2xl font-semibold text-ink dark:text-cream">
                            {totalUah} ₴
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {checkoutStep ==='review'? (
                  <button
                    type="button"
                    onClick={() => {
                      trackClick('action:cart_proceed','Перехід до оформлення замовлення','store');
                      setCheckoutStep('checkout');
                      setErrorMsg(null);
                    }}
                    className="w-full btn-editorial-primary min-h-[48px] py-3 text-sm tabular-nums"
                  >
                    <span>Оформити замовлення</span>
                    <ArrowRight className="w-4 h-4"strokeWidth={1.85} />
                  </button>
                ) : checkoutStep === 'jar_pending' && pendingStoreJarIntent ? (
                  <button
                    type="button"
                    onClick={() =>
                      void checkStoreJarStatus(pendingStoreJarIntent.intentId, {
                        manual: true,
                        checkToken: pendingStoreJarIntent.checkToken,
                      })
                    }
                    disabled={checkingStorePayment}
                    className="w-full btn-editorial-primary min-h-[48px] py-3 text-sm tabular-nums"
                  >
                    <RefreshCw
                      className={`w-4 h-4 ${checkingStorePayment ? 'animate-spin' : ''}`}
                      strokeWidth={1.85}
                    />
                    <span>
                      {checkingStorePayment
                        ? 'Перевірка платежу...'
                        : 'Я оплатив(ла) — перевірити оплату'}
                    </span>
                  </button>
                ) : checkoutStep === 'acquiring' && pendingStoreInvoice ? (
                  <button
                    type="button"
                    onClick={() =>
                      void checkStoreInvoiceStatus(
                        pendingStoreInvoice.invoiceId,
                        pendingStoreInvoice.orderCode,
                        { manual: true }
                      )
                    }
                    disabled={checkingStorePayment}
                    className="w-full btn-editorial-primary min-h-[48px] py-3 text-sm tabular-nums"
                  >
                    <RefreshCw
                      className={`w-4 h-4 ${checkingStorePayment ? 'animate-spin' : ''}`}
                      strokeWidth={1.85}
                    />
                    <span>
                      {checkingStorePayment
                        ? 'Перевірка платежу...'
                        : 'Я оплатив(ла) — перевірити оплату'}
                    </span>
                  </button>
                ) : (
                  <div className="space-y-2">
                    <button
                      type="submit"
                      form="checkout-form"
                      disabled={submitting || (!hasMonobankJar && !monobankAcquiringEnabled)}
                      className="w-full btn-editorial-primary min-h-[48px] py-3 text-sm disabled:opacity-55"
                    >
                      <span>{submitting ? 'Підготовка оплати...' : 'Оплатити'}</span>
                    </button>
                    <p className="text-xs text-center text-ink-muted dark:text-sandstone-light leading-snug">
                      Оплата підтверджується автоматично, а квитанція надходить на вказаний email.
                    </p>
                  </div>
                )}
              </footer>
            )}
          </m.aside>
        </m.div>
      )}
    </AnimatePresence>
  );
});
