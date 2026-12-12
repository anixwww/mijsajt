import { ExternalLink, X } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  getProseDiscountCalculation,
  type GuestUser,
  type ProseChapter,
  type ProseStatus,
  type ProseTag,
  type ProseWork,
  type PurchasedAccess,
  type TelegramSubscriptionState,
  type WeeklyPeriodInfo,
  type WeeklyProseWinner,
} from '../types.ts';
import { setActiveMoment, trackClick } from '../utils/analytics.ts';
import { createEncryptedPaymentEnvelope } from '../utils/paymentCrypto.ts';
import {
  clearPendingProseInvoice,
  clearPendingProseJarIntent,
  PAYMENT_UNLOCKED_EVENT,
  readPendingProseInvoice,
  readPendingProseJarIntent,
  startPaymentBackoffPolling,
  writePendingProseInvoice,
  writePendingProseJarIntent,
  type PaymentUnlockedDetail,
  type PendingProseInvoice,
  type PendingProseJarIntent,
} from '../utils/pendingPayments.ts';
import {
  readOfflineProseContent,
  readOfflineProsePdf,
  saveOfflineProseContent,
  saveOfflineProsePdf,
} from '../utils/offlineCache.ts';
import {
  extractSafeApiError,
  fetchJsonWithRetry,
  parseJsonResponseSafe,
} from '../utils/safeFetchJson.ts';
import { parseInitialReaderMode } from '../utils/urlRouting.ts';
import { useTouchFeedback } from '../utils/useTouchFeedback.ts';
import { EmptySectionState } from './EmptySectionState.tsx';
import { SocialPlatformIcon } from './SocialIcons.tsx';
import { ProseCard } from './prose/ProseCard.tsx';
import {
  getWorkAccessMode,
  isWorkAuthorizedOnly,
  isWorkPaid,
  parseUkrainianDateMs,
  type PaywallView,
  type ProseFilter,
  type ProseLightboxState,
  type ProseSort,
  type ProseSourceTab,
} from './prose/proseHelpers.ts';

const ProseWeeklyShowcase = lazy(() => import('./prose/ProseWeeklyShowcase.tsx'));
const ProseReaderModal = lazy(() => import('./prose/ProseReaderModal.tsx'));
const ProseLightboxModal = lazy(() =>
  import('./prose/ProseLightboxModal.tsx').then((m) => ({ default: m.ProseLightboxModal }))
);
const SubmitProseModal = lazy(() =>
  import('./SubmitProseModal.tsx').then((m) => ({ default: m.SubmitProseModal }))
);

interface ProseSectionProps {
  proseList: ProseWork[];
  weeklyProse?: WeeklyProseWinner[];
  weeklyCurrentPeriod?: WeeklyPeriodInfo;
  proseTags?: ProseTag[];
  proseAuthDiscountPercent?: number;
  proseTelegramDiscountPercent?: number;
  monobankJarUrl?: string;
  monobankAcquiringEnabled?: boolean;
  telegramSubscription?: TelegramSubscriptionState;
  onOpenTelegramModal?: () => void;
  onTelegramInvalidated?: () => void;
  unlockedMap: Record<string, PurchasedAccess>;
  guestUser: GuestUser | null;
  onOpenAuthModal: () => void;
  isAdmin?: boolean;
  getAdminToken?: () => Promise<string | null>;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onProsePurchased: (unlocked: PurchasedAccess, orderCode: string) => void;
  onProseUpdated: (updatedProse: ProseWork) => void;
  onProseViewed?: (proseId: string, viewsCount: number) => void;
  onWeeklyProseDeleted?: (id: string) => void;
  initialProseId?: string | null;
  onActiveProseChange?: (proseId: string | null) => void;
  onHomeBackdropChange?: (useHomeBackdrop: boolean) => void;
}

const PROSE_TG_BANNER_SEEN_KEY = 'dankiv_prose_tg_banner_seen_v1';
const PROSE_TG_BANNER_AUTO_HIDE_MS = 10000;

function hasSeenProseTgBanner(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(PROSE_TG_BANNER_SEEN_KEY) === 'seen';
  } catch {
    return false;
  }
}

function markProseTgBannerSeen(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PROSE_TG_BANNER_SEEN_KEY, 'seen');
  } catch {
    // Ignore storage errors in private mode
  }
}

export const ProseSection = memo(function ProseSection({
  proseList,
  weeklyProse = [],
  weeklyCurrentPeriod,
  proseTags = [],
  proseAuthDiscountPercent = 0,
  proseTelegramDiscountPercent = 50,
  monobankJarUrl = '',
  monobankAcquiringEnabled = false,
  telegramSubscription,
  onOpenTelegramModal,
  onTelegramInvalidated,
  unlockedMap,
  guestUser,
  onOpenAuthModal,
  isAdmin = false,
  getAdminToken,
  getGuestToken,
  onProsePurchased,
  onProseUpdated,
  onProseViewed,
  onWeeklyProseDeleted,
  initialProseId,
  onActiveProseChange,
  onHomeBackdropChange,
}: ProseSectionProps) {
  const isTelegramSubscribed = Boolean(telegramSubscription?.subscribed);
  const [tgBannerVisible, setTgBannerVisible] = useState(false);
  const [proseSourceTab, setProseSourceTab] = useState<ProseSourceTab>('author');
  const isHomeSurfaceTab = proseSourceTab === 'community' || proseSourceTab === 'weekly';
  const [submitModalOpen, setSubmitModalOpen] = useState(false);
  const [filter, setFilter] = useState<ProseFilter>('all');
  const [sortBy, setSortBy] = useState<ProseSort>('newest');
  const [activeTagId, setActiveTagId] = useState<string | null>(null);
  const [activeStatusFilter, setActiveStatusFilter] = useState<ProseStatus | null>(null);
  const [activeWorkId, setActiveWorkId] = useState<string | null>(initialProseId || null);
  const [hasOpenedReader, setHasOpenedReader] = useState(Boolean(initialProseId));
  const [standaloneReader, setStandaloneReader] = useState<boolean>(() =>
    Boolean(initialProseId && parseInitialReaderMode())
  );
  const [activeChapterId, setActiveChapterId] = useState<string>('base');
  const [activePageIndex, setActivePageIndex] = useState(0);
  const [largeText, setLargeText] = useState(false);
  const [lightboxState, setLightboxState] = useState<ProseLightboxState | null>(null);
  const [lightboxLoadedOnce, setLightboxLoadedOnce] = useState(false);
  useEffect(() => {
    if (lightboxState) setLightboxLoadedOnce(true);
  }, [lightboxState]);

  const [loadedContents, setLoadedContents] = useState<Record<string, string>>({});
  const [loadedChapters, setLoadedChapters] = useState<Record<string, ProseChapter[]>>({});
  const [pdfBlobUrls, setPdfBlobUrls] = useState<Record<string, string>>({});
  const pdfBlobUrlsRef = useRef<Record<string, string>>({});
  const [loadingWorkId, setLoadingWorkId] = useState<string | null>(null);
  const [loadContentError, setLoadContentError] = useState<string | null>(null);
  const [justUnlockedOrder, setJustUnlockedOrder] = useState<{ workId: string; orderCode: string } | null>(null);

  const [pendingRating, setPendingRating] = useState<number | null>(null);
  const [ratingSubmittingId, setRatingSubmittingId] = useState<string | null>(null);
  const [ratingFeedback, setRatingFeedback] = useState<{
    workId: string;
    text: string;
    isError?: boolean;
  } | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(Boolean(guestUser));

  const [paywallView, setPaywallView] = useState<PaywallView>('offer');

  const [buyerName, setBuyerName] = useState('');
  const [buyerEmail, setBuyerEmail] = useState('');
  const [submittingPayment, setSubmittingPayment] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [pendingMonobankInvoice, setPendingMonobankInvoice] =
    useState<PendingProseInvoice | null>(null);
  const [pendingProseJarIntent, setPendingProseJarIntent] =
    useState<PendingProseJarIntent | null>(null);
  const [copiedJarLink, setCopiedJarLink] = useState(false);
  const [checkingMonobankStatus, setCheckingMonobankStatus] = useState(false);
  const hasMonobankJar = Boolean(monobankJarUrl.trim());

  const modalScrollRef = useRef<HTMLDivElement>(null);
  const reviewsDockRef = useRef<HTMLDivElement>(null);
  const { getTouchProps, isTouchActive } = useTouchFeedback();
  const prevGuestUidRef = useRef<string | null>(guestUser?.uid || null);
  const viewedProseIdsRef = useRef(new Set<string>());
  const handledDeepLinkRef = useRef<string | null>(null);

  useEffect(() => {
    if (activeWorkId) setHasOpenedReader(true);
  }, [activeWorkId]);

  const dismissTgBanner = useCallback(() => {
    markProseTgBannerSeen();
    setTgBannerVisible(false);
  }, []);

  useEffect(() => {
    onHomeBackdropChange?.(isHomeSurfaceTab);
  }, [isHomeSurfaceTab, onHomeBackdropChange]);

  useEffect(() => {
    return () => {
      onHomeBackdropChange?.(false);
    };
  }, [onHomeBackdropChange]);

  useEffect(() => {
    return () => {
      Object.values(pdfBlobUrlsRef.current).forEach((url) => {
        URL.revokeObjectURL(url);
      });
    };
  }, []);

  useEffect(() => {
    const currentUid = guestUser?.uid || null;
    if (prevGuestUidRef.current === currentUid) return;
    prevGuestUidRef.current = currentUid;
    if (!currentUid) {
      setLoadedContents({});
      setLoadedChapters({});
      Object.values(pdfBlobUrlsRef.current).forEach((url) => {
        URL.revokeObjectURL(url);
      });
      pdfBlobUrlsRef.current = {};
      setPdfBlobUrls({});
    }
  }, [guestUser?.uid]);

  useEffect(() => {
    if (!initialProseId) {
      handledDeepLinkRef.current = null;
      return;
    }
    if (handledDeepLinkRef.current === initialProseId) return;
    if (
      initialProseId === 'weekly' ||
      weeklyProse.some((w) => w.id === initialProseId)
    ) {
      handledDeepLinkRef.current = initialProseId;
      setProseSourceTab('weekly');
      setActiveWorkId(null);
      return;
    }
    const target = proseList.find((w) => w.id === initialProseId);
    if (target) {
      handledDeepLinkRef.current = initialProseId;
      setProseSourceTab(target.isCommunity ? 'community' : 'author');
      setActiveWorkId(initialProseId);
    }
  }, [initialProseId, proseList, weeklyProse]);

  const authorProse = useMemo(() => proseList.filter((w) => !w.isCommunity), [proseList]);
  const communityProse = useMemo(() => proseList.filter((w) => Boolean(w.isCommunity)), [proseList]);

  useEffect(() => {
    if (isTelegramSubscribed) {
      markProseTgBannerSeen();
      setTgBannerVisible(false);
      return;
    }
    if (
      proseSourceTab === 'author' &&
      authorProse.length > 0 &&
      proseTelegramDiscountPercent > 0 &&
      !hasSeenProseTgBanner()
    ) {
      markProseTgBannerSeen();
      setTgBannerVisible(true);
    }
  }, [isTelegramSubscribed, proseSourceTab, authorProse.length, proseTelegramDiscountPercent]);

  useEffect(() => {
    if (!tgBannerVisible) return;
    if (proseSourceTab !== 'author' || proseTelegramDiscountPercent <= 0 || isTelegramSubscribed) {
      setTgBannerVisible(false);
      return;
    }
    const hideTimer = window.setTimeout(() => {
      setTgBannerVisible(false);
    }, PROSE_TG_BANNER_AUTO_HIDE_MS);
    return () => window.clearTimeout(hideTimer);
  }, [tgBannerVisible, proseSourceTab, proseTelegramDiscountPercent, isTelegramSubscribed]);

  const activePool = useMemo(
    () => (proseSourceTab === 'author' ? authorProse : communityProse),
    [proseSourceTab, authorProse, communityProse]
  );

  const activeWork = useMemo(
    () => proseList.find((w) => w.id === activeWorkId) || null,
    [proseList, activeWorkId]
  );

  const isWorkUnlocked = useCallback(
    (work: ProseWork) => {
      const mode = getWorkAccessMode(work);
      if (mode === 'public') return true;
      if (isAdmin) return true;
      if (mode === 'authorized') return Boolean(guestUser);
      return Boolean(unlockedMap[work.id]);
    },
    [isAdmin, guestUser, unlockedMap]
  );

  const unlockedWorksCount = useMemo(
    () => activePool.filter((w) => isWorkPaid(w) && Boolean(unlockedMap[w.id])).length,
    [activePool, unlockedMap]
  );

  const tagMap = useMemo(() => new Map(proseTags.map((t) => [t.id, t])), [proseTags]);

  useEffect(() => {
    if (activeTagId && !tagMap.has(activeTagId)) {
      setActiveTagId(null);
    }
  }, [activeTagId, tagMap]);

  const filteredProseList = useMemo(() => {
    const baseList = (() => {
      if (proseSourceTab === 'community') return activePool;
      switch (filter) {
        case 'free':
          return activePool.filter((w) => getWorkAccessMode(w) === 'public');
        case 'authorized':
          return activePool.filter((w) => isWorkAuthorizedOnly(w));
        case 'paid':
          return activePool.filter((w) => isWorkPaid(w));
        case 'unlocked':
          return activePool.filter((w) => isWorkPaid(w) && Boolean(unlockedMap[w.id]));
        default:
          return activePool;
      }
    })();

    const tagFiltered = activeTagId
      ? baseList.filter((w) => Array.isArray(w.tagIds) && w.tagIds.includes(activeTagId))
      : baseList;

    const statusFiltered = activeStatusFilter
      ? tagFiltered.filter((w) => w.status === activeStatusFilter)
      : tagFiltered;

    return [...statusFiltered].sort((a, b) => {
      if (sortBy === 'rating') {
        const avgDiff = (b.ratingAverage || 0) - (a.ratingAverage || 0);
        if (Math.abs(avgDiff) > 0.001) return avgDiff;
        const countDiff = (b.ratingCount || 0) - (a.ratingCount || 0);
        if (countDiff !== 0) return countDiff;
      }
      return parseUkrainianDateMs(b.publishedAt) - parseUkrainianDateMs(a.publishedAt);
    });
  }, [activePool, proseSourceTab, filter, sortBy, activeTagId, activeStatusFilter, unlockedMap]);

  const openWork = useCallback(
    (work: ProseWork, initialView: PaywallView = 'offer', openComments = false) => {
      if (!viewedProseIdsRef.current.has(work.id)) {
        viewedProseIdsRef.current.add(work.id);
        void fetch(`/api/prose/${encodeURIComponent(work.id)}/view`, { method: 'POST' })
          .then((response) => (response.ok ? response.json() : null))
          .then((data: { viewsCount?: number } | null) => {
            if (typeof data?.viewsCount === 'number') onProseViewed?.(work.id, data.viewsCount);
          })
          .catch(() => {});
      }
      trackClick(`prose:${work.id}`, `Проза: «${work.title}»`, 'content');
      const unlocked = Boolean(unlockedMap[work.id]);
      const canAccessReviews = !isWorkPaid(work) || isWorkUnlocked(work);
      const storedJar = !unlocked ? readPendingProseJarIntent() : null;
      const storedInv = !unlocked ? readPendingProseInvoice() : null;
      const matchingJar = storedJar && storedJar.workId === work.id ? storedJar : null;
      const matchingInv = !matchingJar && storedInv && storedInv.workId === work.id ? storedInv : null;

      setHasOpenedReader(true);
      setActiveWorkId(work.id);
      setActiveChapterId('base');
      setActivePageIndex(0);
      setPaywallView(matchingJar || matchingInv ? 'checkout' : initialView);
      setPaymentError(null);
      setPendingMonobankInvoice(matchingInv);
      setPendingProseJarIntent(matchingJar);
      setCopiedJarLink(false);
      setLoadContentError(null);
      setJustUnlockedOrder(null);
      setPendingRating(null);
      setRatingFeedback(null);
      setCommentsOpen(canAccessReviews && (Boolean(guestUser) || openComments));
      setLightboxState(null);
      onActiveProseChange?.(work.id);
      if (canAccessReviews && (openComments || Boolean(guestUser))) {
        window.setTimeout(() => {
          reviewsDockRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 220);
      }
    },
    [unlockedMap, isWorkUnlocked, guestUser, onActiveProseChange, onProseViewed]
  );

  const closeWork = useCallback(() => {
    setActiveWorkId(null);
    setStandaloneReader(false);
    setActiveChapterId('base');
    setActivePageIndex(0);
    setPaywallView('offer');
    setPaymentError(null);
    setPendingMonobankInvoice(null);
    setPendingProseJarIntent(null);
    setCopiedJarLink(false);
    setLoadContentError(null);
    setPendingRating(null);
    setRatingFeedback(null);
    setCommentsOpen(Boolean(guestUser));
    if (typeof window !== 'undefined' && window.location.search.includes('reader=1')) {
      window.history.replaceState(null, '', '/prose');
    }
    onActiveProseChange?.(null);
  }, [guestUser, onActiveProseChange]);

  const handleToggleStatusFilter = useCallback((status: ProseStatus) => {
    setActiveStatusFilter((prev) => (prev === status ? null : status));
  }, []);

  const handleToggleTagFilter = useCallback((tagId: string) => {
    setActiveTagId((prev) => (prev === tagId ? null : tagId));
  }, []);

  const handleToggleLargeText = useCallback(() => {
    setLargeText((prev) => !prev);
  }, []);

  const handleSourceTabChange = (nextTab: ProseSourceTab) => {
    if (nextTab === proseSourceTab) return;
    trackClick(
      `prose_source:${nextTab}`,
      nextTab === 'author'
        ? 'Вкладка: Моя проза'
        : nextTab === 'community'
          ? 'Вкладка: Стрічка прози'
          : 'Вкладка: Проза тижня',
      'action'
    );
    setProseSourceTab(nextTab);
    setFilter('all');
    setActiveTagId(null);
    setActiveStatusFilter(null);
  };

  const handleOpenSubmitModal = () => {
    trackClick('prose:open_submit_modal', 'Кнопка: Запропонувати прозу', 'action');
    if (!guestUser) {
      onOpenAuthModal();
      return;
    }
    setSubmitModalOpen(true);
  };

  const handleOpenPublishedFromModal = (proseId: string) => {
    const target = proseList.find((w) => w.id === proseId);
    setProseSourceTab(target?.isCommunity ? 'community' : 'author');
    setFilter('all');
    setActiveTagId(null);
    setActiveStatusFilter(null);
    if (target) {
      openWork(target, 'offer');
    } else {
      setHasOpenedReader(true);
      setActiveWorkId(proseId);
      onActiveProseChange?.(proseId);
    }
  };

  const handleConfirmRating = async (work: ProseWork, rating: number) => {
    if (isWorkPaid(work) && !isWorkUnlocked(work)) {
      return;
    }
    if (!guestUser && !isAdmin) {
      onOpenAuthModal();
      return;
    }
    if (ratingSubmittingId === work.id) return;
    const isChanging = work.userRating !== null;
    const orderCode = unlockedMap[work.id]?.orderCode;
    trackClick(`rate_prose:${work.id}`, `Підтвердження оцінки прози: «${work.title}»`, 'action');
    setRatingSubmittingId(work.id);
    setRatingFeedback(null);
    try {
      const token =
        (await getGuestToken?.()) ||
        guestUser?.sessionToken ||
        (isAdmin ? await getAdminToken?.() : null) ||
        null;
      const result = await fetchJsonWithRetry<any>(`/api/prose/${encodeURIComponent(work.id)}/rate`, {
        method: 'POST',
        credentials: 'include',
        retries: 1,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          rating,
          ...(orderCode ? { orderCode } : {}),
        }),
      });
      const data = result.data || {};
      if (data.prose) {
        onProseUpdated(data.prose);
      }
      if (!result.ok) {
        setRatingFeedback({
          workId: work.id,
          text: extractSafeApiError(result, 'Не вдалося зберегти оцінку.'),
          isError: !data.alreadyRated,
        });
        return;
      }
      setPendingRating(null);
      setRatingFeedback({
        workId: work.id,
        text:
          data.updated || isChanging
            ? `Оцінку змінено на ${rating.toFixed(1)}.`
            : `Оцінку ${rating.toFixed(1)} підтверджено.`,
      });
    } catch {
      setRatingFeedback({
        workId: work.id,
        text: 'Помилка з’єднання із сервером.',
        isError: true,
      });
    } finally {
      setRatingSubmittingId(null);
    }
  };

  const handleWithdrawRating = async (work: ProseWork) => {
    if (isWorkPaid(work) && !isWorkUnlocked(work)) {
      return;
    }
    if (!guestUser && !isAdmin) {
      onOpenAuthModal();
      return;
    }
    if (ratingSubmittingId === work.id) return;
    const orderCode = unlockedMap[work.id]?.orderCode;
    const orderQuery = orderCode ? `?orderCode=${encodeURIComponent(orderCode)}` : '';
    trackClick(`withdraw_prose_rate:${work.id}`, `Відкликання оцінки прози: «${work.title}»`, 'action');
    setRatingSubmittingId(work.id);
    setRatingFeedback(null);
    try {
      const sendWithdraw = async (authToken: string | null) => {
        const res = await fetch(`/api/prose/${encodeURIComponent(work.id)}/rate${orderQuery}`, {
          method: 'DELETE',
          credentials: 'include',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          },
        });
        return parseJsonResponseSafe<any>(res);
      };

      const token =
        (await getGuestToken?.()) ||
        guestUser?.sessionToken ||
        (isAdmin ? await getAdminToken?.() : null) ||
        null;
      let result = await sendWithdraw(token);
      if ((result.status === 401 || result.status === 403) && getGuestToken) {
        const refreshed = await getGuestToken(true);
        if (refreshed && refreshed !== token) {
          result = await sendWithdraw(refreshed);
        }
      }
      const data = result.data || {};
      if (data.prose) {
        onProseUpdated(data.prose);
      }
      if (!result.ok) {
        setRatingFeedback({
          workId: work.id,
          text: extractSafeApiError(result, 'Не вдалося відкликати оцінку.'),
          isError: true,
        });
        return;
      }
      setPendingRating(null);
      setRatingFeedback({
        workId: work.id,
        text: 'Вашу оцінку відкликано.',
      });
    } catch {
      setRatingFeedback({
        workId: work.id,
        text: 'Помилка з’єднання із сервером.',
        isError: true,
      });
    } finally {
      setRatingSubmittingId(null);
    }
  };

  useEffect(() => {
    if (activeWork) {
      setActiveMoment({
        targetKey: `prose:${activeWork.id}`,
        momentKey: `prose:${activeWork.id}`,
        label: `Проза: «${activeWork.title}»`,
        category: 'prose',
        section: 'prose',
      });
    } else {
      setActiveMoment({
        targetKey: 'section:prose',
        momentKey: 'prose',
        label: 'Розділ: Проза',
        category: 'section',
        section: 'prose',
      });
    }
  }, [activeWork]);

  const buildAuthHeaders = async (includeJsonContentType = true): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {};
    if (includeJsonContentType) {
      headers['Content-Type'] = 'application/json';
    }
    if (isAdmin && getAdminToken) {
      const token = await getAdminToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    } else if (getGuestToken) {
      const token = await getGuestToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }
    return headers;
  };

  const attachPdfBlobUrl = (workId: string, blob: Blob) => {
    const objectUrl = URL.createObjectURL(blob);
    const prevUrl = pdfBlobUrlsRef.current[workId];
    if (prevUrl) {
      URL.revokeObjectURL(prevUrl);
    }
    pdfBlobUrlsRef.current[workId] = objectUrl;
    setPdfBlobUrls((prev) => ({ ...prev, [workId]: objectUrl }));
  };

  const fetchUnlockedPdf = async (work: ProseWork, explicitOrderCode?: string) => {
    if (!work.hasPdf) return;
    const orderCode = explicitOrderCode || unlockedMap[work.id]?.orderCode;
    const mode = getWorkAccessMode(work);
    if (mode === 'paid' && !orderCode && !isAdmin) return;
    if (mode === 'authorized' && !guestUser && !isAdmin) return;

    setLoadingWorkId(work.id);
    setLoadContentError(null);
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const cachedBlob = await readOfflineProsePdf(work.id);
        if (cachedBlob) {
          attachPdfBlobUrl(work.id, cachedBlob);
          return;
        }
        setLoadContentError('PDF ще не збережений на цьому пристрої для читання без інтернету.');
        return;
      }

      const headers = await buildAuthHeaders(true);
      const res = await fetch(`/api/prose/${encodeURIComponent(work.id)}/pdf`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orderCode: orderCode || '' }),
      });

      if (!res.ok) {
        const cachedBlob = await readOfflineProsePdf(work.id);
        if (cachedBlob) {
          attachPdfBlobUrl(work.id, cachedBlob);
          return;
        }
        const parsedErr = await parseJsonResponseSafe<any>(res);
        setLoadContentError(extractSafeApiError(parsedErr, 'Не вдалося завантажити PDF-документ.'));
        return;
      }

      const blob = await res.blob();
      void saveOfflineProsePdf(work.id, blob);
      attachPdfBlobUrl(work.id, blob);
    } catch {
      const cachedBlob = await readOfflineProsePdf(work.id);
      if (cachedBlob) {
        attachPdfBlobUrl(work.id, cachedBlob);
        return;
      }
      setLoadContentError(
        typeof navigator !== 'undefined' && !navigator.onLine
          ? 'PDF ще не збережений на цьому пристрої для читання без інтернету.'
          : 'Помилка з’єднання із сервером.'
      );
    } finally {
      setLoadingWorkId(null);
    }
  };

  const fetchUnlockedText = async (work: ProseWork, explicitOrderCode?: string) => {
    const orderCode = explicitOrderCode || unlockedMap[work.id]?.orderCode;
    const mode = getWorkAccessMode(work);
    if (mode === 'paid' && !orderCode && !isAdmin) return;
    if (mode === 'authorized' && !guestUser && !isAdmin) return;

    setLoadingWorkId(work.id);
    setLoadContentError(null);
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const cached = await readOfflineProseContent(work.id);
        if (cached) {
          setLoadedContents((prev) => ({ ...prev, [work.id]: cached.content }));
          if (cached.chapters) {
            setLoadedChapters((prev) => ({ ...prev, [work.id]: cached.chapters! }));
          }
          return;
        }
        setLoadContentError(
          'Текст ще не завантажувався на цьому пристрої. Відкрийте його один раз із інтернетом, щоб читати офлайн.'
        );
        return;
      }

      const headers = await buildAuthHeaders(true);
      const readResult = await fetchJsonWithRetry<any>(`/api/prose/${encodeURIComponent(work.id)}/read`, {
        method: 'POST',
        retries: 1,
        headers,
        body: JSON.stringify(orderCode ? { orderCode } : {}),
      });
      const data = readResult.data || {};
      const hasChapters = Array.isArray(data.chapters) && data.chapters.length > 0;
      const expectedText =
        (work.totalWords ?? 0) > 0 || (work.chapters?.length || 0) > 0 || !work.hasPdf;
      if (
        !readResult.ok ||
        typeof data.content !== 'string' ||
        (!data.content && !hasChapters && !work.hasPdf && expectedText)
      ) {
        const cached = await readOfflineProseContent(work.id);
        if (cached) {
          setLoadedContents((prev) => ({ ...prev, [work.id]: cached.content }));
          if (cached.chapters) {
            setLoadedChapters((prev) => ({ ...prev, [work.id]: cached.chapters! }));
          }
          return;
        }
        setLoadContentError(extractSafeApiError(readResult, 'Не вдалося завантажити повний текст твору.'));
        return;
      }
      setLoadedContents((prev) => ({ ...prev, [work.id]: data.content }));
      if (Array.isArray(data.chapters)) {
        setLoadedChapters((prev) => ({ ...prev, [work.id]: data.chapters }));
      }
      void saveOfflineProseContent(
        work.id,
        data.content,
        Array.isArray(data.chapters) ? data.chapters : undefined
      );
    } catch {
      const cached = await readOfflineProseContent(work.id);
      if (cached) {
        setLoadedContents((prev) => ({ ...prev, [work.id]: cached.content }));
        if (cached.chapters) {
          setLoadedChapters((prev) => ({ ...prev, [work.id]: cached.chapters! }));
        }
        return;
      }
      setLoadContentError(
        typeof navigator !== 'undefined' && !navigator.onLine
          ? 'Текст ще не завантажувався на цьому пристрої. Відкрийте його один раз із інтернетом, щоб читати офлайн.'
          : 'Помилка з’єднання із сервером.'
      );
    } finally {
      setLoadingWorkId(null);
    }
  };

  useEffect(() => {
    if (!activeWork) return;
    const unlocked = isWorkUnlocked(activeWork);
    if (!unlocked) return;

    const hasInlineText = Boolean(
      activeWork.content.trim() ||
        (activeWork.chapters && activeWork.chapters.some((ch) => Boolean(ch.content && ch.content.trim())))
    );
    const hasExpectedText =
      (activeWork.totalWords ?? 0) > 0 ||
      (activeWork.chapters?.length || 0) > 0 ||
      !activeWork.hasPdf;

    const needsTextOrChapters =
      !hasInlineText &&
      loadedContents[activeWork.id] === undefined &&
      hasExpectedText;

    if (activeWork.hasPdf && !pdfBlobUrls[activeWork.id]) {
      void fetchUnlockedPdf(activeWork);
    }
    if (needsTextOrChapters) {
      void fetchUnlockedText(activeWork);
    }
  }, [activeWork, isWorkUnlocked, loadedContents, pdfBlobUrls]);

  const checkMonobankInvoiceStatus = useCallback(
    async (
      work: ProseWork,
      invoiceId: string,
      options?: { manual?: boolean }
    ) => {
      if (options?.manual) {
        setCheckingMonobankStatus(true);
        setPaymentError(null);
      }
      try {
        const statusResult = await fetchJsonWithRetry<any>(
          `/api/prose/${encodeURIComponent(work.id)}/monobank/status?invoiceId=${encodeURIComponent(invoiceId)}`,
          { retries: 1 }
        );
        const data = statusResult.data || {};
        if (!statusResult.ok) {
          if (options?.manual) {
            setPaymentError(extractSafeApiError(statusResult, 'Не вдалося перевірити статус оплати monobank.'));
          }
          return;
        }
        if (data.paid) {
          if (typeof data.content === 'string') {
            setLoadedContents((prev) => ({ ...prev, [work.id]: data.content }));
          }
          if (Array.isArray(data.chapters)) {
            setLoadedChapters((prev) => ({ ...prev, [work.id]: data.chapters }));
          }
          clearPendingProseInvoice();
          setPendingMonobankInvoice(null);
          setJustUnlockedOrder({ workId: work.id, orderCode: data.orderCode });
          onProsePurchased(data.unlockedAccess, data.orderCode);
          setPaywallView('offer');
          setBuyerName('');
          setBuyerEmail('');
          if (data.hasPdf || work.hasPdf) {
            await fetchUnlockedPdf(work, data.orderCode);
          }
          if (modalScrollRef.current) {
            modalScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
          }
          return;
        }

        if (data.status === 'failure' || data.status === 'expired' || data.status === 'reversed') {
          if (data.status === 'expired') {
            clearPendingProseInvoice();
          }
          setPendingMonobankInvoice((prev) =>
            prev && prev.invoiceId === invoiceId
              ? {
                  ...prev,
                  statusText:
                    data.failureReason ||
                    (data.status === 'expired'
                      ? 'Термін дії рахунку вийшов. Створіть новий рахунок.'
                      : 'Оплату через monobank скасовано або не завершено.'),
                }
              : prev
          );
        } else if (options?.manual) {
          setPendingMonobankInvoice((prev) =>
            prev && prev.invoiceId === invoiceId
              ? {
                  ...prev,
                  statusText: 'Очікуємо підтвердження платежу від monobank…',
                }
              : prev
          );
        }
      } catch {
        if (options?.manual) {
          setPaymentError('Помилка з’єднання із сервером під час перевірки оплати.');
        }
      } finally {
        if (options?.manual) {
          setCheckingMonobankStatus(false);
        }
      }
    },
    [onProsePurchased]
  );

  const clearStoredProseJarIntent = useCallback(() => {
    clearPendingProseJarIntent();
  }, []);

  useEffect(() => {
    if (!activeWork) return;
    if (unlockedMap[activeWork.id]) {
      const storedJar = readPendingProseJarIntent();
      if (storedJar?.workId === activeWork.id) {
        clearPendingProseJarIntent();
      }
      const storedInv = readPendingProseInvoice();
      if (storedInv?.workId === activeWork.id) {
        clearPendingProseInvoice();
      }
      setPendingProseJarIntent(null);
      setPendingMonobankInvoice(null);
      return;
    }

    const storedJar = readPendingProseJarIntent();
    if (storedJar && storedJar.workId === activeWork.id) {
      setPendingProseJarIntent(storedJar);
      setPaywallView('checkout');
      return;
    }

    const storedInv = readPendingProseInvoice();
    if (storedInv && storedInv.workId === activeWork.id) {
      setPendingMonobankInvoice(storedInv);
      setPaywallView('checkout');
    }
  }, [activeWork, unlockedMap]);

  useEffect(() => {
    const onPaymentUnlocked = (e: Event) => {
      const detail = (e as CustomEvent<PaymentUnlockedDetail>).detail;
      if (!detail || detail.kind !== 'prose') return;
      if (typeof detail.content === 'string') {
        setLoadedContents((prev) => ({ ...prev, [detail.workId]: detail.content! }));
      }
      if (Array.isArray(detail.chapters)) {
        setLoadedChapters((prev) => ({ ...prev, [detail.workId]: detail.chapters! }));
      }
      if (activeWork?.id === detail.workId) {
        setPendingProseJarIntent(null);
        setPendingMonobankInvoice(null);
        setJustUnlockedOrder({ workId: detail.workId, orderCode: detail.orderCode });
        setPaywallView('offer');
        setBuyerName('');
        setBuyerEmail('');
        if ((detail.hasPdf || activeWork.hasPdf) && !pdfBlobUrls[activeWork.id]) {
          void fetchUnlockedPdf(activeWork, detail.orderCode);
        }
        if (modalScrollRef.current) {
          modalScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }
    };
    window.addEventListener(PAYMENT_UNLOCKED_EVENT, onPaymentUnlocked);
    return () => window.removeEventListener(PAYMENT_UNLOCKED_EVENT, onPaymentUnlocked);
  }, [activeWork, pdfBlobUrls]);

  useEffect(() => {
    if (!activeWork || !pendingMonobankInvoice || pendingMonobankInvoice.workId !== activeWork.id) {
      return;
    }
    return startPaymentBackoffPolling(() =>
      checkMonobankInvoiceStatus(activeWork, pendingMonobankInvoice.invoiceId)
    );
  }, [activeWork, pendingMonobankInvoice, checkMonobankInvoiceStatus]);

  const checkMonobankJarProseStatus = useCallback(
    async (
      work: ProseWork,
      intentId: string,
      options?: { manual?: boolean; checkToken?: string }
    ) => {
      if (options?.manual) {
        setCheckingMonobankStatus(true);
        setPaymentError(null);
      }
      try {
        const authToken = getGuestToken ? await getGuestToken().catch(() => null) : null;
        const resolvedCheckToken =
          options?.checkToken ||
          (pendingProseJarIntent?.intentId === intentId ? pendingProseJarIntent.checkToken : undefined) ||
          readPendingProseJarIntent()?.checkToken;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        };
        if (authToken) headers.Authorization = `Bearer ${authToken}`;

        const jarResult = await fetchJsonWithRetry<any>(
          `/api/prose/${encodeURIComponent(work.id)}/monobank-jar/check`,
          {
            method: 'POST',
            credentials: 'include',
            retries: 1,
            headers,
            body: JSON.stringify({
              intentId,
              ...(resolvedCheckToken ? { checkToken: resolvedCheckToken } : {}),
              ...(options?.manual ? { manual: true } : {}),
            }),
          }
        );
        const data = jarResult.data || {};
        if (!jarResult.ok) {
          if (jarResult.status === 404 || data?.status === 'expired' || data?.status === 'cancelled') {
            clearStoredProseJarIntent();
            setPendingProseJarIntent((prev) =>
              prev && prev.intentId === intentId
                ? {
                    ...prev,
                    statusText:
                      data?.error ||
                      'Термін дії запиту на оплату завершився. Натисніть «Змінити дані», щоб створити новий.',
                  }
                : prev
            );
            return;
          }
          if (options?.manual) {
            setPaymentError(extractSafeApiError(jarResult, 'Не вдалося перевірити оплату через Монобанк.'));
          }
          return;
        }

        if (data.paid && data.unlockedAccess) {
          if (typeof data.content === 'string') {
            setLoadedContents((prev) => ({ ...prev, [work.id]: data.content }));
          }
          if (Array.isArray(data.chapters)) {
            setLoadedChapters((prev) => ({ ...prev, [work.id]: data.chapters }));
          }
          clearStoredProseJarIntent();
          setPendingProseJarIntent(null);
          setJustUnlockedOrder({ workId: work.id, orderCode: data.orderCode });
          onProsePurchased(data.unlockedAccess, data.orderCode);
          setPaywallView('offer');
          setBuyerName('');
          setBuyerEmail('');
          if (data.hasPdf || work.hasPdf) {
            await fetchUnlockedPdf(work, data.orderCode);
          }
          if (modalScrollRef.current) {
            modalScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
          }
          return;
        }

        if (data.status === 'expired' || data.status === 'cancelled') {
          clearStoredProseJarIntent();
          setPendingProseJarIntent((prev) =>
            prev && prev.intentId === intentId
              ? {
                  ...prev,
                  statusText:
                    data.status === 'cancelled'
                      ? 'Запит на оплату скасовано. Натисніть «Змінити дані», щоб створити нову оплату.'
                      : 'Час очікування оплати вийшов. Натисніть «Змінити дані», щоб створити нову оплату.',
                }
              : prev
          );
        } else if (options?.manual) {
          setPendingProseJarIntent((prev) =>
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
          setPaymentError('Помилка з’єднання із сервером під час перевірки оплати.');
        }
      } finally {
        if (options?.manual) {
          setCheckingMonobankStatus(false);
        }
      }
    },
    [clearStoredProseJarIntent, getGuestToken, onProsePurchased, pendingProseJarIntent]
  );

  useEffect(() => {
    if (!activeWork || !pendingProseJarIntent || pendingProseJarIntent.workId !== activeWork.id) {
      return;
    }
    return startPaymentBackoffPolling(
      (ctx) =>
        checkMonobankJarProseStatus(activeWork, pendingProseJarIntent.intentId, {
          manual: ctx.trigger === 'focus',
          checkToken: pendingProseJarIntent.checkToken,
        }),
      {
        runImmediately: Date.now() - pendingProseJarIntent.createdAtMs >= 3000,
      }
    );
  }, [activeWork, pendingProseJarIntent, checkMonobankJarProseStatus]);

  const [cancellingProseJar, setCancellingProseJar] = useState(false);

  const cancelProseJarIntent = useCallback(async () => {
    const intent = pendingProseJarIntent;
    const work = activeWork;
    if (!intent || !work || intent.workId !== work.id) {
      clearStoredProseJarIntent();
      setPendingProseJarIntent(null);
      return;
    }
    setCancellingProseJar(true);
    try {
      const authToken = getGuestToken ? await getGuestToken().catch(() => null) : null;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const cancelRes = await fetch(`/api/prose/${encodeURIComponent(work.id)}/monobank-jar/cancel`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          intentId: intent.intentId,
          ...(intent.checkToken ? { checkToken: intent.checkToken } : {}),
        }),
      });
      const cancelParsed = await parseJsonResponseSafe<any>(cancelRes);
      const data = cancelParsed.data || {};
      if (data?.paid && data?.unlockedAccess) {
        if (typeof data.content === 'string') {
          setLoadedContents((prev) => ({ ...prev, [work.id]: data.content }));
        }
        if (Array.isArray(data.chapters)) {
          setLoadedChapters((prev) => ({ ...prev, [work.id]: data.chapters }));
        }
        clearStoredProseJarIntent();
        setPendingProseJarIntent(null);
        setJustUnlockedOrder({ workId: work.id, orderCode: data.orderCode });
        onProsePurchased(data.unlockedAccess, data.orderCode);
        setPaywallView('offer');
        setBuyerName('');
        setBuyerEmail('');
        if (data.hasPdf || work.hasPdf) {
          await fetchUnlockedPdf(work, data.orderCode);
        }
        return;
      }
    } catch {
      // Clear local pending state even if network cancel fails
    } finally {
      setCancellingProseJar(false);
    }
    clearStoredProseJarIntent();
    setPendingProseJarIntent(null);
  }, [
    activeWork,
    clearStoredProseJarIntent,
    fetchUnlockedPdf,
    getGuestToken,
    onProsePurchased,
    pendingProseJarIntent,
  ]);

  const executeMonobankJarPurchase = async (work: ProseWork, name: string, email: string) => {
    setPaymentError(null);
    trackClick(`prose_purchase:${work.id}`, `Оплата прози через Монобанк Банку: «${work.title}»`, 'store');

    setSubmittingPayment(true);
    try {
      const authToken = getGuestToken ? await getGuestToken().catch(() => null) : null;
      const tgToken = telegramSubscription?.subscribed ? telegramSubscription.token || null : null;
      const intentResult = await fetchJsonWithRetry<any>(
        `/api/prose/${encodeURIComponent(work.id)}/monobank-jar/intent`,
        {
          method: 'POST',
          credentials: 'include',
          retries: 2,
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(tgToken ? { 'X-Telegram-Discount-Token': tgToken } : {}),
          },
          body: JSON.stringify({
            buyerName: name,
            buyerEmail: email,
          }),
        }
      );
      const data = intentResult.data || {};
      if (!intentResult.ok) {
        if (intentResult.status === 403 && tgToken && onTelegramInvalidated) {
          onTelegramInvalidated();
        }
        setPaymentError(
          extractSafeApiError(
            intentResult,
            'Не вдалося підготувати оплату через «Підтримати через Монобанк».'
          )
        );
        return;
      }

      const nextIntent: PendingProseJarIntent = {
        workId: work.id,
        intentId: String(data.intentId || ''),
        ...(typeof data.checkToken === 'string' && data.checkToken ? { checkToken: data.checkToken } : {}),
        jarUrl: String(data.jarUrl || monobankJarUrl),
        orderCode: String(data.orderCode || ''),
        amountUah: Number(data.amountUah || 0),
        ...(typeof data.discountedPriceUah === 'number'
          ? { discountedPriceUah: data.discountedPriceUah }
          : {}),
        ...(typeof data.jarMinAmountUah === 'number'
          ? { jarMinAmountUah: data.jarMinAmountUah }
          : {}),
        minAmountAdjusted: Boolean(data.minAmountAdjusted),
        createdAtMs: Date.now(),
      };
      setPendingProseJarIntent(nextIntent);
      writePendingProseJarIntent(nextIntent);
    } catch (err) {
      setPaymentError(err instanceof Error && err.message ? err.message : 'Помилка з’єднання із сервером.');
    } finally {
      setSubmittingPayment(false);
    }
  };

  const executeMonobankInvoicePurchase = async (work: ProseWork, name: string, email: string) => {
    setPaymentError(null);
    trackClick(`prose_purchase:${work.id}`, `Оплата доступу до прози через Монобанк: «${work.title}»`, 'store');

    setSubmittingPayment(true);
    try {
      const authToken = getGuestToken ? await getGuestToken().catch(() => null) : null;
      const tgToken = telegramSubscription?.subscribed ? telegramSubscription.token || null : null;
      const sealed = await createEncryptedPaymentEnvelope({
        kind: 'prose',
        proseId: work.id,
        method: 'monobank',
        buyerName: name,
        buyerEmail: email,
        authToken,
        telegramDiscountToken: tgToken,
      });

      const invoiceResult = await fetchJsonWithRetry<any>(
        `/api/prose/${encodeURIComponent(work.id)}/monobank/invoice`,
        {
          method: 'POST',
          retries: 2,
          headers: {
            'Content-Type': 'application/json',
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
            ...(tgToken ? { 'X-Telegram-Discount-Token': tgToken } : {}),
          },
          body: JSON.stringify({
            encryptedPayment: sealed.envelope,
          }),
        }
      );
      const data = invoiceResult.data || {};
      if (!invoiceResult.ok) {
        if (invoiceResult.status === 403 && tgToken && onTelegramInvalidated) {
          onTelegramInvalidated();
        }
        setPaymentError(extractSafeApiError(invoiceResult, 'Не вдалося створити оплату через Монобанк.'));
        return;
      }

      if (data.mode === 'acquiring' && typeof data.invoiceId === 'string' && typeof data.pageUrl === 'string') {
        const nextInvoice: PendingProseInvoice = {
          workId: work.id,
          invoiceId: data.invoiceId,
          pageUrl: data.pageUrl,
          orderCode: data.orderCode || '',
          amountUah: Number(data.amountUah || sealed.amountUah),
          createdAtMs: Date.now(),
        };
        setPendingMonobankInvoice(nextInvoice);
        writePendingProseInvoice(nextInvoice);
        return;
      }

      if (data.paid && data.unlockedAccess) {
        if (typeof data.content === 'string') {
          setLoadedContents((prev) => ({ ...prev, [work.id]: data.content }));
        }
        if (Array.isArray(data.chapters)) {
          setLoadedChapters((prev) => ({ ...prev, [work.id]: data.chapters }));
        }
        setJustUnlockedOrder({ workId: work.id, orderCode: data.orderCode });
        onProsePurchased(data.unlockedAccess, data.orderCode);
        setPaywallView('offer');
        setBuyerName('');
        setBuyerEmail('');

        if (data.hasPdf || work.hasPdf) {
          await fetchUnlockedPdf(work, data.orderCode);
        }

        if (modalScrollRef.current) {
          modalScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
        }
      } else {
        setPaymentError('Очікується підтвердження оплати від Монобанк.');
      }
    } catch (err) {
      setPaymentError(err instanceof Error && err.message ? err.message : 'Помилка з’єднання із сервером.');
    } finally {
      setSubmittingPayment(false);
    }
  };

  const handlePurchaseProse = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeWork) return;
    setPaymentError(null);

    const cleanName = buyerName.trim();
    const cleanEmail = buyerEmail.trim();
    if (cleanName.length < 2 || !cleanEmail.includes('@')) {
      setPaymentError('Будь ласка, вкажіть ім’я та коректний email.');
      return;
    }

    if (monobankAcquiringEnabled) {
      await executeMonobankInvoicePurchase(activeWork, cleanName, cleanEmail);
      return;
    }
    if (hasMonobankJar) {
      await executeMonobankJarPurchase(activeWork, cleanName, cleanEmail);
      return;
    }
    setPaymentError('Оплата через «Підтримати через Монобанк» наразі не налаштована.');
  };

  const activeWorkMode = activeWork ? getWorkAccessMode(activeWork) : 'public';
  const activeWorkPaid = activeWorkMode === 'paid';
  const activeWorkAuthorizedOnly = activeWorkMode === 'authorized';
  const activeWorkUnlocked = activeWork ? isWorkUnlocked(activeWork) : false;
  const activeWorkBasePrice = Number(activeWork?.priceUah || 0);
  const activeWorkPricing = activeWork
    ? getProseDiscountCalculation(activeWorkBasePrice, {
        authDiscountPercent: proseAuthDiscountPercent,
        isAuthorized: Boolean(guestUser),
        telegramDiscountPercent: proseTelegramDiscountPercent,
        isTelegramSubscribed,
      })
    : {
        basePriceUah: 0,
        finalPriceUah: 0,
        appliedDiscountPercent: 0,
        appliedSource: 'none' as const,
        authDiscountPercent: 0,
        telegramDiscountPercent: 0,
      };
  const activeWorkEffectivePrice = activeWorkPricing.finalPriceUah;
  const activeWorkAppliedDiscountPercent = activeWorkPricing.appliedDiscountPercent;
  const activeWorkHasDiscount =
    activeWorkPaid && activeWorkAppliedDiscountPercent > 0 && activeWorkEffectivePrice < activeWorkBasePrice;
  const activeWorkPotentialTgPrice = activeWork
    ? getProseDiscountCalculation(activeWorkBasePrice, {
        authDiscountPercent: proseAuthDiscountPercent,
        isAuthorized: Boolean(guestUser),
        telegramDiscountPercent: proseTelegramDiscountPercent,
        isTelegramSubscribed: true,
      }).finalPriceUah
    : 0;
  const activeWorkPotentialGuestPrice = activeWork
    ? getProseDiscountCalculation(activeWorkBasePrice, {
        authDiscountPercent: proseAuthDiscountPercent,
        isAuthorized: true,
        telegramDiscountPercent: proseTelegramDiscountPercent,
        isTelegramSubscribed,
      }).finalPriceUah
    : 0;
  const activeFullText = activeWork ? activeWork.content || loadedContents[activeWork.id] || '' : '';
  const activeChapters: ProseChapter[] = useMemo(() => {
    if (!activeWork) return [];
    const raw = loadedChapters[activeWork.id] ?? activeWork.chapters ?? [];
    return Array.isArray(raw) ? raw : [];
  }, [activeWork, loadedChapters]);
  const activePdfUrl = activeWork ? pdfBlobUrls[activeWork.id] : undefined;
  const activePreviewText = activeWork ? activeWork.previewText || activeWork.excerpt : '';
  const activeOrderCode = activeWork ? unlockedMap[activeWork.id]?.orderCode : undefined;

  return (
    <section id="prose">
      <div>
        <h2 className="sr-only">Проза</h2>

        <AnimatePresence initial={false}>
          {proseSourceTab === 'author' && authorProse.length > 0 && proseTelegramDiscountPercent > 0 && tgBannerVisible && (
            <m.div
              key="prose-tg-discount-banner"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8, height: 0, marginBottom: 0 }}
              transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
              className="mb-4 relative overflow-hidden rounded-2xl bg-gradient-to-r from-pine-dark via-[#224A32] to-[#142A1D] dark:from-night-card dark:via-night-surface dark:to-night-panel text-white shadow-lg"
            >
              <div
                aria-hidden="true"
                style={{
                  background: 'radial-gradient(circle, rgba(58, 117, 82, 0.28) 0%, transparent 72%)',
                }}
                className="absolute -right-6 -bottom-6 w-40 h-40 rounded-full pointer-events-none"
              />
              <div className="relative p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3.5">
                <div className="min-w-0 pr-6 sm:pr-0">
                  <p className="font-serif text-sm sm:text-base font-semibold tracking-tight text-white">
                    {`Знижка −${proseTelegramDiscountPercent}% у Прозі для підписників Telegram`}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {onOpenTelegramModal && (
                    <button
                      type="button"
                      onClick={() => {
                        dismissTgBanner();
                        onOpenTelegramModal();
                      }}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white text-pine-dark dark:bg-silver dark:text-night text-xs font-semibold shadow-md hover:opacity-95 active:scale-[0.97] transition-all duration-150 cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      <span>Підтвердити підписку</span>
                      <ExternalLink className="w-3.5 h-3.5 opacity-70" strokeWidth={2} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={dismissTgBanner}
                    aria-label="Приховати сповіщення"
                    className="w-8 h-8 rounded-lg hover:bg-white/10 text-white/75 hover:text-white flex items-center justify-center transition-colors shrink-0 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div aria-hidden="true" className="h-[2px] w-full bg-white/5 overflow-hidden">
                <m.div
                  initial={{ scaleX: 1 }}
                  animate={{ scaleX: 0 }}
                  transition={{ duration: PROSE_TG_BANNER_AUTO_HIDE_MS / 1000, ease: 'linear' }}
                  style={{ transformOrigin: 'left' }}
                  className="h-full w-full bg-silver/50"
                />
              </div>
            </m.div>
          )}
        </AnimatePresence>

        <div className="mb-4 flex items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Джерело прози"
            className="inline-flex items-center gap-3 sm:gap-4 min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <button
              type="button"
              role="tab"
              aria-selected={proseSourceTab === 'author'}
              onClick={() => handleSourceTabChange('author')}
              className={`px-0.5 py-1 text-xs whitespace-nowrap shrink-0 transition-all cursor-pointer bg-transparent border-0 ${
                proseSourceTab === 'author'
                  ? 'font-semibold text-pine-night dark:text-cream'
                  : 'font-medium text-ink-muted/75 dark:text-parchment/60 hover:text-pine-night dark:hover:text-cream'
              }`}
            >
              <span>Моя проза</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={proseSourceTab === 'community'}
              onClick={() => handleSourceTabChange('community')}
              className={`px-0.5 py-1 text-xs whitespace-nowrap shrink-0 transition-all cursor-pointer bg-transparent border-0 ${
                proseSourceTab === 'community'
                  ? 'font-semibold text-pine-night dark:text-cream'
                  : 'font-medium text-ink-muted/75 dark:text-parchment/60 hover:text-pine-night dark:hover:text-cream'
              }`}
            >
              <span>Стрічка</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={proseSourceTab === 'weekly'}
              onClick={() => handleSourceTabChange('weekly')}
              className={`px-0.5 py-1 text-xs whitespace-nowrap shrink-0 transition-all cursor-pointer bg-transparent border-0 ${
                proseSourceTab === 'weekly'
                  ? 'font-semibold text-pine-night dark:text-cream'
                  : 'font-medium text-ink-muted/75 dark:text-parchment/60 hover:text-pine-night dark:hover:text-cream'
              }`}
            >
              <span>Проза тижня</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleOpenSubmitModal}
            title="Надіслати прозу"
            aria-label="Надіслати прозу"
            className="inline-flex items-center gap-1 px-1 py-1 text-xs font-medium whitespace-nowrap bg-transparent border-0 text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-cream active:scale-[0.95] transition-all cursor-pointer shrink-0"
          >
            <span>Надіслати</span>
            <SocialPlatformIcon platform="telegram" className="w-3.5 h-3.5 shrink-0" />
          </button>
        </div>

        {proseSourceTab === 'weekly' ? (
          <Suspense
            fallback={
              <div className="perf-card rounded-2xl p-6 sm:p-10 bg-white dark:bg-night-lift space-y-4 animate-pulse">
                <div className="h-4 w-48 rounded bg-paper-sand dark:bg-night-elevated" />
                <div className="h-7 w-2/3 rounded bg-paper-sand dark:bg-night-elevated" />
                <div className="h-24 w-full rounded bg-paper-sand dark:bg-night-elevated" />
              </div>
            }
          >
            <ProseWeeklyShowcase
              weeklyProse={weeklyProse}
              weeklyCurrentPeriod={weeklyCurrentPeriod}
              communityProse={communityProse}
              proseList={proseList}
              largeText={largeText}
              onToggleLargeText={handleToggleLargeText}
              isAdmin={isAdmin}
              getAdminToken={getAdminToken}
              onWeeklyProseDeleted={onWeeklyProseDeleted}
              onOpenWork={openWork}
              onOpenLightbox={setLightboxState}
            />
          </Suspense>
        ) : activePool.length === 0 ? (
          <EmptySectionState />
        ) : (
          <>

            <div
              className={`mb-6 flex flex-nowrap items-center gap-1.5 sm:gap-3 overflow-x-auto sm:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
                proseSourceTab === 'author' ? 'justify-between' : 'justify-end'
              }`}
            >
              {proseSourceTab === 'author' && (
                <div
                  className="inline-flex shrink-0 items-center gap-0.5 p-1 bg-paper-sand dark:bg-night-card rounded-xl"
                  role="tablist"
                  aria-label="Фільтр прозових творів"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filter === 'all'}
                    onClick={() => setFilter('all')}
                    className={`touch-surface min-h-[38px] sm:min-h-[40px] px-2 sm:px-3.5 py-1.5 sm:py-2 text-xs rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                      filter === 'all'
                        ? 'bg-pear-pine-gradient text-white font-semibold shadow-xs'
                        : 'font-medium text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                    }`}
                  >
                    Усі
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filter === 'free'}
                    onClick={() => setFilter('free')}
                    className={`touch-surface min-h-[38px] sm:min-h-[40px] px-2 sm:px-3.5 py-1.5 sm:py-2 text-xs rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                      filter === 'free'
                        ? 'bg-pear-pine-gradient text-white font-semibold shadow-xs'
                        : 'font-medium text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                    }`}
                  >
                    Відкриті
                  </button>

                  <button
                    type="button"
                    role="tab"
                    aria-selected={filter === 'paid'}
                    onClick={() => setFilter('paid')}
                    className={`touch-surface min-h-[38px] sm:min-h-[40px] px-2 sm:px-3.5 py-1.5 sm:py-2 text-xs rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                      filter === 'paid'
                        ? 'bg-pear-pine-gradient text-white font-semibold shadow-xs'
                        : 'font-medium text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                    }`}
                  >
                    Платні
                  </button>
                  {unlockedWorksCount > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filter === 'unlocked'}
                      onClick={() => setFilter('unlocked')}
                      className={`touch-surface min-h-[38px] sm:min-h-[40px] px-2 sm:px-3.5 py-1.5 sm:py-2 text-xs rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                        filter === 'unlocked'
                          ? 'bg-pear-pine-gradient text-white font-semibold shadow-xs'
                          : 'font-medium text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                      }`}
                    >
                      Придбані
                    </button>
                  )}
                </div>
              )}

              <div
                className="inline-flex shrink-0 items-center gap-0.5 p-1 bg-paper-sand dark:bg-night-card rounded-xl"
                role="group"
                aria-label="Сортування прозових творів"
              >
                <button
                  type="button"
                  aria-pressed={sortBy === 'newest'}
                  onClick={() => {
                    if (sortBy === 'newest') return;
                    trackClick('prose_sort:newest', 'Сортування прози: Найновіші', 'action');
                    setSortBy('newest');
                  }}
                  className={`touch-surface min-h-[38px] sm:min-h-[40px] px-2 sm:px-3.5 py-1.5 sm:py-2 text-xs rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                    sortBy === 'newest'
                      ? 'bg-pear-pine-gradient text-white font-semibold shadow-xs'
                      : 'font-medium text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                  }`}
                >
                  Найновіші
                </button>
                <button
                  type="button"
                  aria-pressed={sortBy === 'rating'}
                  onClick={() => {
                    if (sortBy === 'rating') return;
                    trackClick('prose_sort:rating', 'Сортування прози: За рейтингом', 'action');
                    setSortBy('rating');
                  }}
                  className={`touch-surface min-h-[38px] sm:min-h-[40px] px-2 sm:px-3.5 py-1.5 sm:py-2 text-xs rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                    sortBy === 'rating'
                      ? 'bg-pear-pine-gradient text-white font-semibold shadow-xs'
                      : 'font-medium text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                  }`}
                >
                  За рейтингом
                </button>
              </div>
            </div>

            {filteredProseList.length === 0 ? (
              <div className="py-12 text-center">
                <p className="font-serif text-2xl text-ink dark:text-cream mb-1">
                  У цій категорії поки немає творів
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setFilter('all');
                    setActiveTagId(null);
                    setActiveStatusFilter(null);
                  }}
                  className="mt-3 btn-editorial-secondary min-h-[40px] px-4 py-2 text-xs"
                >
                  Показати всі тексти
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
                {filteredProseList.map((work, index) => (
                  <ProseCard
                    key={work.id}
                    work={work}
                    index={index}
                    isHomeSurfaceTab={isHomeSurfaceTab}
                    unlocked={isWorkUnlocked(work)}
                    isAuthorized={Boolean(guestUser)}
                    isTelegramSubscribed={isTelegramSubscribed}
                    proseAuthDiscountPercent={proseAuthDiscountPercent}
                    proseTelegramDiscountPercent={proseTelegramDiscountPercent}
                    loadedText={loadedContents[work.id]}
                    loadedChaptersList={loadedChapters[work.id]}
                    tagMap={tagMap}
                    activeTagId={activeTagId}
                    activeStatusFilter={activeStatusFilter}
                    touchProps={getTouchProps(work.id)}
                    isTouchActive={isTouchActive(work.id)}
                    onOpenWork={openWork}
                    onToggleStatusFilter={handleToggleStatusFilter}
                    onToggleTagFilter={handleToggleTagFilter}
                    onOpenLightbox={setLightboxState}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {hasOpenedReader && (
        <Suspense fallback={null}>
          <ProseReaderModal
            activeWork={activeWork}
            standaloneReader={standaloneReader}
            activeChapterId={activeChapterId}
            setActiveChapterId={setActiveChapterId}
            activePageIndex={activePageIndex}
            setActivePageIndex={setActivePageIndex}
            largeText={largeText}
            setLargeText={setLargeText}
            activeWorkPaid={activeWorkPaid}
            activeWorkAuthorizedOnly={activeWorkAuthorizedOnly}
            activeWorkUnlocked={activeWorkUnlocked}
            activeFullText={activeFullText}
            activeChapters={activeChapters}
            activePdfUrl={activePdfUrl}
            activePreviewText={activePreviewText}
            activeOrderCode={activeOrderCode}
            loadingWorkId={loadingWorkId}
            loadContentError={loadContentError}
            justUnlockedOrder={justUnlockedOrder}
            pendingRating={pendingRating}
            setPendingRating={setPendingRating}
            ratingSubmittingId={ratingSubmittingId}
            ratingFeedback={ratingFeedback}
            setRatingFeedback={setRatingFeedback}
            commentsOpen={commentsOpen}
            setCommentsOpen={setCommentsOpen}
            tagMap={tagMap}
            lightboxOpen={Boolean(lightboxState)}
            onOpenLightbox={setLightboxState}
            closeWork={closeWork}
            fetchUnlockedPdf={fetchUnlockedPdf}
            fetchUnlockedText={fetchUnlockedText}
            handleConfirmRating={handleConfirmRating}
            handleWithdrawRating={handleWithdrawRating}
            guestUser={guestUser}
            getGuestToken={getGuestToken}
            isAdmin={isAdmin}
            getAdminToken={getAdminToken}
            onOpenAuthModal={onOpenAuthModal}
            onProseUpdated={onProseUpdated}
            modalScrollRef={modalScrollRef}
            reviewsDockRef={reviewsDockRef}
            activeWorkBasePrice={activeWorkBasePrice}
            activeWorkEffectivePrice={activeWorkEffectivePrice}
            activeWorkAppliedDiscountPercent={activeWorkAppliedDiscountPercent}
            activeWorkHasDiscount={activeWorkHasDiscount}
            activeWorkAppliedSource={activeWorkPricing.appliedSource}
            activeWorkPotentialTgPrice={activeWorkPotentialTgPrice}
            activeWorkPotentialGuestPrice={activeWorkPotentialGuestPrice}
            proseAuthDiscountPercent={proseAuthDiscountPercent}
            proseTelegramDiscountPercent={proseTelegramDiscountPercent}
            isTelegramSubscribed={isTelegramSubscribed}
            paywallView={paywallView}
            setPaywallView={setPaywallView}
            buyerName={buyerName}
            setBuyerName={setBuyerName}
            buyerEmail={buyerEmail}
            setBuyerEmail={setBuyerEmail}
            submittingPayment={submittingPayment}
            paymentError={paymentError}
            setPaymentError={setPaymentError}
            hasMonobankJar={hasMonobankJar}
            monobankAcquiringEnabled={monobankAcquiringEnabled}
            pendingProseJarIntent={pendingProseJarIntent}
            setPendingProseJarIntent={setPendingProseJarIntent}
            clearStoredProseJarIntent={cancelProseJarIntent}
            cancellingProseJar={cancellingProseJar}
            pendingMonobankInvoice={pendingMonobankInvoice}
            setPendingMonobankInvoice={setPendingMonobankInvoice}
            copiedJarLink={copiedJarLink}
            setCopiedJarLink={setCopiedJarLink}
            checkingMonobankStatus={checkingMonobankStatus}
            checkMonobankJarProseStatus={checkMonobankJarProseStatus}
            checkMonobankInvoiceStatus={checkMonobankInvoiceStatus}
            handlePurchaseProse={handlePurchaseProse}
            onOpenTelegramModal={onOpenTelegramModal}
          />
        </Suspense>
      )}

      {lightboxLoadedOnce && (
        <Suspense fallback={null}>
          <ProseLightboxModal lightboxState={lightboxState} setLightboxState={setLightboxState} />
        </Suspense>
      )}

      {submitModalOpen && (
        <Suspense fallback={null}>
          <SubmitProseModal
            isOpen={submitModalOpen}
            guestUser={guestUser}
            getGuestToken={getGuestToken}
            onClose={() => setSubmitModalOpen(false)}
            onOpenAuthModal={onOpenAuthModal}
            onOpenPublishedProse={handleOpenPublishedFromModal}
          />
        </Suspense>
      )}
    </section>
  );
});
