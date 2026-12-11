/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Trash2, X } from 'lucide-react';
import { m } from 'motion/react';
import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  DEFAULT_GOOGLE_AUTH_BRIDGE_URL,
  getConfiguredAuthBridgeUrl,
  preloadGoogleAuthBundle,
  saveCustomAuthBridgeUrl,
  type GoogleAuthBundle,
} from '../firebase.ts';
import {
  type GuestUser,
  type Poem,
  type PoemSubmission,
  type ProseSubmission,
  type ProseWork,
  type PurchasedAccess,
  type RememberedGuestHint,
} from '../types.ts';
import { getUnlockedDedupKey } from '../store/useCartStore.ts';
import { writeLocalUserLikedPoemIds } from '../utils/offlineCache.ts';
import {
  openGoogleAuthBridgeFlow,
  signInWithGoogleDirect,
} from '../utils/googleAuthFlow.ts';
import { useUiStore } from '../store/useUiStore.ts';
import { GuestLikesTab } from './guest/GuestLikesTab.tsx';
import { GuestSignedOutViews } from './guest/GuestSignedOutViews.tsx';
import {
  GoogleLogoIcon,
  type CabinetPurchaseEntry,
  type CabinetTab,
  type UnlockedPaidProseEntry,
  type UserWorkEntry,
} from './guest/guestHelpers.tsx';

const GuestPurchasedTab = lazy(() =>
  import('./guest/GuestPurchasedTab.tsx').then((mod) => ({ default: mod.GuestPurchasedTab }))
);
const GuestWorksTab = lazy(() =>
  import('./guest/GuestWorksTab.tsx').then((mod) => ({ default: mod.GuestWorksTab }))
);

interface GuestAuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  guestUser: GuestUser | null;
  rememberedGuest?: RememberedGuestHint | null;
  isAdmin: boolean;
  requiresGoogleForAdmin?: boolean;
  getGuestToken: (forceRefresh?: boolean) => Promise<string | null>;
  onEnsureSession?: () => Promise<boolean>;
  onAuthenticated: (
    user: GuestUser,
    options?: { isAdmin?: boolean; sessionToken?: string; requiresGoogleForAdmin?: boolean }
  ) => void;
  onForgetRemembered?: () => void;
  onAccountDeleted?: () => Promise<void> | void;
  poems?: Poem[];
  proseList?: ProseWork[];
  unlockedItems?: PurchasedAccess[];
  onPurchasedAccessMerged?: (items: PurchasedAccess[]) => void;
  onOpenPoem?: (poemId: string) => void;
  onOpenProse?: (proseId: string) => void;
  onCatalogUpdated?: () => void;
}

export const GuestAuthModal = memo(function GuestAuthModal({
  isOpen,
  onClose,
  guestUser,
  rememberedGuest = null,
  isAdmin,
  requiresGoogleForAdmin = false,
  getGuestToken,
  onEnsureSession,
  onForgetRemembered,
  onAccountDeleted,
  onAuthenticated,
  poems = [],
  proseList = [],
  unlockedItems = [],
  onPurchasedAccessMerged,
  onOpenPoem,
  onOpenProse,
  onCatalogUpdated,
}: GuestAuthModalProps) {
  const [cabinetTab, setCabinetTab] = useState<CabinetTab>('purchased');

  const [loadingAction, setLoadingAction] = useState<null | 'google' | 'pin'>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [, setBridgeSetupOpen] = useState(false);
  const [bridgeUrlInput, setBridgeUrlInput] = useState('');

  // Monobank-style 6-digit PIN login states
  const [forceGoogleView, setForceGoogleView] = useState(false);
  const [loginPin, setLoginPin] = useState('');
  const [loginPinErrorTick, setLoginPinErrorTick] = useState(0);
  const [pinLockedUntilMs, setPinLockedUntilMs] = useState<number | null>(null);

  const [myPoemSubmissions, setMyPoemSubmissions] = useState<PoemSubmission[]>([]);
  const [myProseSubmissions, setMyProseSubmissions] = useState<ProseSubmission[]>([]);
  const [loadingMyWorks, setLoadingMyWorks] = useState(false);

  const [syncingPurchased, setSyncingPurchased] = useState(false);

  const [deletePanelOpen, setDeletePanelOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(null);

  const googleBundleRef = useRef<GoogleAuthBundle | null>(null);
  const bridgeCleanupRef = useRef<(() => void) | null>(null);
  const pinSubmitTimerRef = useRef<number | null>(null);

  const fetchValidToken = useCallback(async (): Promise<string | null> => {
    let token = await getGuestToken();
    if (token?.startsWith('guest_v1.')) {
      const refreshed = await getGuestToken(true);
      if (refreshed) token = refreshed;
    }
    return token;
  }, [getGuestToken]);

  const loadMyWorks = useCallback(async () => {
    if (!guestUser) return;
    setLoadingMyWorks(true);
    try {
      let token = await fetchValidToken();
      if (!token) return;

      const fetchBoth = async (authToken: string) =>
        Promise.all([
          fetch('/api/poems/my-submissions', {
            headers: { Authorization: `Bearer ${authToken}` },
          }),
          fetch('/api/prose/my-submissions', {
            headers: { Authorization: `Bearer ${authToken}` },
          }),
        ]);

      let [poemsRes, proseRes] = await fetchBoth(token);
      if (poemsRes.status === 401 || proseRes.status === 401) {
        const refreshed = await getGuestToken(true);
        if (refreshed && refreshed !== token) {
          token = refreshed;
          [poemsRes, proseRes] = await fetchBoth(token);
        }
      }

      if (poemsRes.ok) {
        const data = (await poemsRes.json()) as { submissions?: PoemSubmission[] };
        if (Array.isArray(data.submissions)) {
          setMyPoemSubmissions(data.submissions);
        }
      }
      if (proseRes.ok) {
        const data = (await proseRes.json()) as { submissions?: ProseSubmission[] };
        if (Array.isArray(data.submissions)) {
          setMyProseSubmissions(data.submissions);
        }
      }
    } catch {
      // Ignore transient load error
    } finally {
      setLoadingMyWorks(false);
    }
  }, [guestUser, fetchValidToken, getGuestToken]);

  const syncPurchasedFromServer = useCallback(async () => {
    if (!guestUser) return;
    setSyncingPurchased(true);
    try {
      const token = await fetchValidToken();
      const fetchMe = (authToken: string | null) =>
        fetch('/api/catalog/me', {
          credentials: 'include',
          headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
        });
      let res = await fetchMe(token);
      if (res.status === 401) {
        const refreshed = await getGuestToken(true);
        if (refreshed && refreshed !== token) {
          res = await fetchMe(refreshed);
        }
      }
      if (!res.ok) return;
      const data = (await res.json()) as { purchasedAccess?: PurchasedAccess[] };
      if (Array.isArray(data.purchasedAccess) && data.purchasedAccess.length > 0) {
        onPurchasedAccessMerged?.(data.purchasedAccess);
      }
    } catch {
      // Ignore transient purchased sync errors
    } finally {
      setSyncingPurchased(false);
    }
  }, [guestUser, fetchValidToken, getGuestToken, onPurchasedAccessMerged]);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    const initialTab = useUiStore.getState().authModalInitialTab;
    setCabinetTab(initialTab ?? 'purchased');
    if (initialTab) {
      useUiStore.getState().setAuthModalInitialTab(null);
    }
    setBridgeSetupOpen(false);
    setBridgeUrlInput(getConfiguredAuthBridgeUrl() || DEFAULT_GOOGLE_AUTH_BRIDGE_URL);
    setForceGoogleView(false);
    setLoginPin('');
    setPinLockedUntilMs(null);
    setDeletePanelOpen(false);
    setDeleteConfirmText('');
    setDeleteAccountError(null);
    setDeletingAccount(false);

    let active = true;
    if (guestUser) {
      void loadMyWorks();
      void syncPurchasedFromServer();
    } else {
      setMyPoemSubmissions([]);
      setMyProseSubmissions([]);
      if (onEnsureSession) {
        void onEnsureSession()
          .then((restored) => {
            if (active && restored) {
              onClose();
            }
          })
          .catch(() => {});
      }
    }

    void preloadGoogleAuthBundle()
      .then((bundle) => {
        if (active) {
          googleBundleRef.current = bundle;
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      bridgeCleanupRef.current?.();
      bridgeCleanupRef.current = null;
      if (pinSubmitTimerRef.current !== null) {
        window.clearTimeout(pinSubmitTimerRef.current);
        pinSubmitTimerRef.current = null;
      }
    };
  }, [isOpen, guestUser, getGuestToken, loadMyWorks, onClose, onEnsureSession, syncPurchasedFromServer]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const authModalInitialTab = useUiStore((s) => s.authModalInitialTab);
  useEffect(() => {
    if (!isOpen || !authModalInitialTab) return;
    setCabinetTab(authModalInitialTab);
    useUiStore.getState().setAuthModalInitialTab(null);
  }, [isOpen, authModalInitialTab]);

  const myWorksList = useMemo<UserWorkEntry[]>(() => {
    const combined: UserWorkEntry[] = [
      ...myPoemSubmissions.map((item) => ({
        kind: 'poem' as const,
        sortTs: Date.parse(item.updatedAt || item.createdAt) || 0,
        item,
      })),
      ...myProseSubmissions.map((item) => ({
        kind: 'prose' as const,
        sortTs: Date.parse(item.updatedAt || item.createdAt) || 0,
        item,
      })),
    ];
    combined.sort((a, b) => b.sortTs - a.sortTs);
    return combined;
  }, [myPoemSubmissions, myProseSubmissions]);

  const likedPoems = useMemo(() => {
    if (!guestUser) return [];
    if (Array.isArray(guestUser.likedPoemIds)) {
      const likedSet = new Set(guestUser.likedPoemIds);
      return poems.filter((poem: Poem) => likedSet.has(poem.id));
    }
    return poems.filter((poem: Poem) => Boolean(poem.isLiked));
  }, [poems, guestUser]);

  const purchasedEntries = useMemo<CabinetPurchaseEntry[]>(() => {
    const byKey = new Map<string, CabinetPurchaseEntry>();
    for (const item of unlockedItems) {
      const dedupKey = getUnlockedDedupKey(item);
      let proseEntry: UnlockedPaidProseEntry | undefined;
      if (item.type === 'prose_access') {
        const targetId = (item.proseId || item.productId || '').trim();
        if (!targetId) continue;
        const matchedWork = proseList.find((w) => w.id === targetId);
        proseEntry = {
          proseId: targetId,
          title: matchedWork?.title || item.title,
          authorName: matchedWork?.authorName,
          genre: matchedWork?.genre,
          slogan: matchedWork?.slogan,
          pages: matchedWork?.pages,
          orderCode: item.orderCode || '',
          hasPdf: Boolean(matchedWork?.hasPdf || item.hasPdf),
          pdfFileName: matchedWork?.pdfFileName || item.pdfFileName,
          pdfFileSize: matchedWork?.pdfFileSize ?? item.pdfFileSize,
          work: matchedWork,
        };
      }
      byKey.set(dedupKey, {
        key: dedupKey,
        access: proseEntry
          ? {
              ...item,
              title: proseEntry.title,
              hasPdf: proseEntry.hasPdf,
              pdfFileName: proseEntry.pdfFileName,
              pdfFileSize: proseEntry.pdfFileSize,
            }
          : item,
        proseEntry,
      });
    }
    return Array.from(byKey.values()).sort(
      (a, b) =>
        (Date.parse(b.access.purchasedAt || '') || 0) -
        (Date.parse(a.access.purchasedAt || '') || 0)
    );
  }, [unlockedItems, proseList]);

  const handleOpenPublishedWork = useCallback(
    (kind: 'poem' | 'prose', publishedId: string) => {
      if (kind === 'poem') {
        onOpenPoem?.(publishedId);
      } else {
        onOpenProse?.(publishedId);
      }
      onClose();
    },
    [onOpenPoem, onOpenProse, onClose]
  );

  const handlePoemSubmissionUpdated = useCallback((updated: PoemSubmission) => {
    setMyPoemSubmissions((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
  }, []);

  const handleProseSubmissionUpdated = useCallback((updated: ProseSubmission) => {
    setMyProseSubmissions((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
  }, []);

  const handlePoemSubmissionDeleted = useCallback((id: string) => {
    setMyPoemSubmissions((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleProseSubmissionDeleted = useCallback((id: string) => {
    setMyProseSubmissions((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleRejectedSubmissionsCleared = useCallback((poemIds: string[], proseIds: string[]) => {
    const poemSet = new Set(poemIds);
    const proseSet = new Set(proseIds);
    setMyPoemSubmissions((prev) =>
      prev.filter((item) => !(item.status === 'rejected' && (poemSet.size === 0 || poemSet.has(item.id))))
    );
    setMyProseSubmissions((prev) =>
      prev.filter((item) => !(item.status === 'rejected' && (proseSet.size === 0 || proseSet.has(item.id))))
    );
  }, []);

  const handleClearError = useCallback(() => {
    setErrorMsg(null);
  }, []);

  const handleConfirmDeleteAccount = useCallback(async () => {
    if (!guestUser || isAdmin || deletingAccount) return;
    if (deleteConfirmText.trim() !== 'ВИДАЛИТИ') {
      setDeleteAccountError('Введіть ВИДАЛИТИ для підтвердження.');
      return;
    }

    setDeletingAccount(true);
    setDeleteAccountError(null);
    try {
      const token = await fetchValidToken();
      const res = await fetch('/api/guest/account', {
        method: 'DELETE',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ confirmText: 'ВИДАЛИТИ' }),
      });

      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setDeleteAccountError(data.error || 'Не вдалося видалити акаунт. Спробуйте пізніше.');
        return;
      }

      if (guestUser.email) {
        writeLocalUserLikedPoemIds(guestUser.email, []);
      }
      onForgetRemembered?.();
      await onAccountDeleted?.();
      onCatalogUpdated?.();
      onClose();
    } catch {
      setDeleteAccountError('Помилка з’єднання із сервером. Спробуйте ще раз.');
    } finally {
      setDeletingAccount(false);
    }
  }, [
    deleteConfirmText,
    deletingAccount,
    fetchValidToken,
    guestUser,
    isAdmin,
    onAccountDeleted,
    onCatalogUpdated,
    onClose,
    onForgetRemembered,
  ]);

  if (!isOpen) return null;

  const handlePinLoginSubmit = (completedPin: string) => {
    if (!rememberedGuest || loadingAction !== null) return;
    if (pinLockedUntilMs && Date.now() < pinLockedUntilMs) return;

    if (pinSubmitTimerRef.current !== null) {
      window.clearTimeout(pinSubmitTimerRef.current);
    }

    pinSubmitTimerRef.current = window.setTimeout(async () => {
      pinSubmitTimerRef.current = null;
      setLoadingAction('pin');
      setErrorMsg(null);
      try {
        const res = await fetch('/api/guest/pin-login', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({
            uid: rememberedGuest.uid,
            email: rememberedGuest.email,
            pin: completedPin,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          user?: GuestUser;
          sessionToken?: string;
          isAdmin?: boolean;
          requiresGoogleForAdmin?: boolean;
          lockedUntil?: string;
          error?: string;
        };

        if (!res.ok || !data.user) {
          setLoginPin('');
          setLoginPinErrorTick((t) => t + 1);
          if (data.lockedUntil) {
            const parsedLock = Date.parse(data.lockedUntil);
            if (Number.isFinite(parsedLock)) {
              setPinLockedUntilMs(parsedLock);
            }
          }
          setErrorMsg(data.error || 'Не вдалося увійти за ПІН-кодом.');
          return;
        }

        const syncedUser = data.user;
        writeLocalUserLikedPoemIds(syncedUser.email, syncedUser.likedPoemIds ?? []);
        onAuthenticated(syncedUser, {
          isAdmin: Boolean(data.isAdmin),
          sessionToken: data.sessionToken || syncedUser.sessionToken,
          requiresGoogleForAdmin: Boolean(data.requiresGoogleForAdmin),
        });
        onClose();
      } catch {
        setLoginPin('');
        setLoginPinErrorTick((t) => t + 1);
        setErrorMsg('Помилка з’єднання із сервером. Спробуйте ще раз.');
      } finally {
        setLoadingAction(null);
      }
    }, 110);
  };

  const applyGoogleOutcome = (
    outcome: Awaited<ReturnType<typeof signInWithGoogleDirect>>
  ) => {
    if (outcome.status === 'success') {
      onAuthenticated(outcome.user, {
        isAdmin: outcome.isAdmin,
        sessionToken: outcome.sessionToken,
        requiresGoogleForAdmin: false,
      });
      onClose();
      return;
    }
    if (outcome.status === 'popup_blocked' || outcome.status === 'error') {
      setErrorMsg(outcome.message);
    }
  };

  const openGoogleAuthBridge = async (
    bridgeUrlRaw: string,
    authOptions?: { loginHint?: string; selectAccount?: boolean }
  ) => {
    bridgeCleanupRef.current?.();
    setLoadingAction('google');
    setErrorMsg(null);
    try {
      const outcome = await openGoogleAuthBridgeFlow(
        bridgeUrlRaw,
        authOptions,
        (cleanup) => {
          bridgeCleanupRef.current = cleanup;
        }
      );
      applyGoogleOutcome(outcome);
    } finally {
      setLoadingAction(null);
    }
  };

  const handleGoogleLogin = async (options?: {
    loginHint?: string;
    selectAccount?: boolean;
  }) => {
    const useRememberedHint =
      !options?.selectAccount &&
      Boolean(
        options?.loginHint ||
          (!forceGoogleView && rememberedGuest && !rememberedGuest.hasPin && rememberedGuest.email)
      );

    bridgeCleanupRef.current?.();
    setLoadingAction('google');
    setErrorMsg(null);

    try {
      const outcome = await signInWithGoogleDirect({
        ...(useRememberedHint
          ? { loginHint: options?.loginHint || rememberedGuest?.email, selectAccount: false }
          : { selectAccount: true }),
        preloadedBundle: googleBundleRef.current,
        onBundleLoaded: (bundle) => {
          googleBundleRef.current = bundle;
        },
        onBridgeCleanup: (cleanup) => {
          bridgeCleanupRef.current = cleanup;
        },
      });
      applyGoogleOutcome(outcome);
    } finally {
      setLoadingAction(null);
    }
  };

  void bridgeUrlInput;
  void ((e: { preventDefault: () => void }) => {
    e.preventDefault();
    const saved = saveCustomAuthBridgeUrl(bridgeUrlInput);
    if (!saved) {
      setErrorMsg('Вкажіть коректний HTTPS-адрес вашого постійного сайту + /google-auth-bridge.html');
      return;
    }
    void openGoogleAuthBridge(saved, { selectAccount: true });
  });

  const showRememberedPinLogin =
    !guestUser && Boolean(rememberedGuest && rememberedGuest.hasPin && !forceGoogleView);
  const showRememberedGoogleResume =
    !guestUser && Boolean(rememberedGuest && !rememberedGuest.hasPin && !forceGoogleView);
  const resetTriggerKey = `${isOpen ? 'open' : 'closed'}-${cabinetTab}`;

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/40 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="guest-auth-title"
    >
      <m.div
        initial={{ opacity: 0, scale: 0.98, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.98, y: 8 }}
        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        className={`bg-paper dark:bg-night-panel rounded-2xl w-full p-6 shadow-2xl text-ink dark:text-cream max-h-[92vh] overflow-y-auto transition-[max-width] duration-200 ${
          guestUser && (cabinetTab === 'works' || cabinetTab === 'purchased')
            ? 'max-w-xl'
            : guestUser
              ? 'max-w-lg'
              : 'max-w-sm'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-3 mb-4">
          <div className="space-y-0.5">
            {!guestUser && showRememberedPinLogin && (
              <span className="text-xs font-medium uppercase tracking-wider text-ink-muted dark:text-parchment">
                Швидкий вхід
              </span>
            )}
            <h3
              id="guest-auth-title"
              className="font-serif text-xl font-semibold text-ink dark:text-cream"
            >
              {guestUser
                ? 'Кабінет'
                : showRememberedPinLogin
                  ? 'Вхід за ПІН-кодом'
                  : 'Авторизація'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 inline-flex items-center justify-center text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-elevated rounded-lg transition-colors cursor-pointer"
            aria-label="Закрити"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Alerts */}
        {errorMsg && (
          <div
            className="mb-4 text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 rounded-xl px-3 py-2.5"
            role="alert"
          >
            <p className="leading-relaxed">{errorMsg}</p>
          </div>
        )}

        {/* SIGNED-IN VIEW */}
        {guestUser ? (
          <div className="space-y-4">
            {requiresGoogleForAdmin && !isAdmin && (
              <div className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 space-y-2">
                <p className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                  Ви увійшли через швидкий ПІН-код. Для редагування в Кабінеті автора підтвердьте Google-сесію.
                </p>
                <button
                  type="button"
                  disabled={loadingAction !== null}
                  onClick={() => void handleGoogleLogin({ selectAccount: true })}
                  className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-white dark:bg-night-lift hover:bg-paper-warm dark:hover:bg-night-elevated text-xs font-medium text-ink dark:text-cream shadow-2xs transition-colors cursor-pointer disabled:opacity-55"
                >
                  <GoogleLogoIcon />
                  <span>{loadingAction === 'google' ? 'Підключення...' : 'Підтвердити через Google'}</span>
                </button>
              </div>
            )}

            {/* Simple Tab Switcher */}
            <div
              role="tablist"
              aria-label="Розділи кабінету"
              className="flex gap-1 p-1 rounded-xl bg-paper-warm dark:bg-night-card overflow-x-auto"
            >
              <button
                type="button"
                role="tab"
                aria-selected={cabinetTab === 'purchased'}
                onClick={() => {
                  setCabinetTab('purchased');
                  void syncPurchasedFromServer();
                }}
                className={`flex-1 min-h-[38px] py-2 px-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${
                  cabinetTab === 'purchased'
                    ? 'bg-white dark:bg-night-elevated text-ink dark:text-cream shadow-2xs'
                    : 'text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                }`}
              >
                <span>Мої покупки</span>
                <span className="font-mono text-xs text-ink-muted dark:text-parchment tabular-nums">
                  {purchasedEntries.length}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={cabinetTab === 'works'}
                onClick={() => {
                  setCabinetTab('works');
                  void loadMyWorks();
                }}
                className={`flex-1 min-h-[38px] py-2 px-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${
                  cabinetTab === 'works'
                    ? 'bg-white dark:bg-night-elevated text-ink dark:text-cream shadow-2xs'
                    : 'text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                }`}
              >
                <span>Мої твори</span>
                <span className="font-mono text-xs text-ink-muted dark:text-parchment tabular-nums">
                  {myWorksList.length}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={cabinetTab === 'likes'}
                onClick={() => setCabinetTab('likes')}
                className={`flex-1 min-h-[38px] py-2 px-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${
                  cabinetTab === 'likes'
                    ? 'bg-white dark:bg-night-elevated text-ink dark:text-cream shadow-2xs'
                    : 'text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                }`}
              >
                <span>Вподобано</span>
                <span className="font-mono text-xs text-ink-muted dark:text-parchment tabular-nums">
                  {likedPoems.length}
                </span>
              </button>
            </div>

            {cabinetTab === 'purchased' ? (
              <Suspense
                fallback={
                  <div className="py-8 text-center text-xs text-ink-muted dark:text-parchment">
                    Завантаження...
                  </div>
                }
              >
                <GuestPurchasedTab
                  purchasedEntries={purchasedEntries}
                  syncingPurchased={syncingPurchased}
                  onSyncPurchased={syncPurchasedFromServer}
                  fetchValidToken={fetchValidToken}
                  onPurchasedAccessMerged={onPurchasedAccessMerged}
                  onOpenProse={onOpenProse}
                  onClose={onClose}
                  resetTriggerKey={resetTriggerKey}
                />
              </Suspense>
            ) : cabinetTab === 'works' ? (
              <Suspense
                fallback={
                  <div className="py-8 text-center text-xs text-ink-muted dark:text-parchment">
                    Завантаження...
                  </div>
                }
              >
                <GuestWorksTab
                  myWorksList={myWorksList}
                  loadingMyWorks={loadingMyWorks}
                  onRefreshWorks={() => void loadMyWorks()}
                  fetchValidToken={fetchValidToken}
                  getGuestToken={getGuestToken}
                  onPoemUpdated={handlePoemSubmissionUpdated}
                  onProseUpdated={handleProseSubmissionUpdated}
                  onPoemDeleted={handlePoemSubmissionDeleted}
                  onProseDeleted={handleProseSubmissionDeleted}
                  onRejectedCleared={handleRejectedSubmissionsCleared}
                  onOpenPublishedWork={handleOpenPublishedWork}
                  onCatalogUpdated={onCatalogUpdated}
                  resetTriggerKey={resetTriggerKey}
                />
              </Suspense>
            ) : (
              <GuestLikesTab
                likedPoems={likedPoems}
                onOpenPoem={onOpenPoem}
                onClose={onClose}
              />
            )}

            {!isAdmin && (
              <div className="pt-3 border-t border-ink/10 dark:border-white/10">
                {!deletePanelOpen ? (
                  <button
                    type="button"
                    onClick={() => {
                      setDeletePanelOpen(true);
                      setDeleteConfirmText('');
                      setDeleteAccountError(null);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs text-ink-muted dark:text-parchment hover:text-rose-600 dark:hover:text-rose-300 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Видалити акаунт</span>
                  </button>
                ) : (
                  <div className="rounded-xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-300/60 dark:border-rose-500/30 p-3.5 space-y-3">
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-rose-800 dark:text-rose-200">
                        Підтвердити видалення акаунту
                      </p>
                      <p className="text-xs text-ink-muted dark:text-parchment leading-relaxed">
                        Особисті дані профілю, вподобання та чернетки буде видалено, а записи про оплати й замовлення залишаться в знеособленому вигляді без вашого імені та пошти.
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="delete-account-confirm-input"
                        className="block text-xs font-medium text-ink dark:text-cream"
                      >
                        Введіть <span className="font-mono">ВИДАЛИТИ</span> для підтвердження
                      </label>
                      <input
                        id="delete-account-confirm-input"
                        type="text"
                        value={deleteConfirmText}
                        onChange={(e) => {
                          setDeleteConfirmText(e.target.value);
                          if (deleteAccountError) setDeleteAccountError(null);
                        }}
                        placeholder="ВИДАЛИТИ"
                        autoComplete="off"
                        className="w-full rounded-lg border border-ink/15 dark:border-white/15 bg-white dark:bg-night-card px-3 py-2 text-xs text-ink dark:text-cream focus:outline-none focus:ring-2 focus:ring-rose-500/40"
                      />
                    </div>
                    {deleteAccountError && (
                      <p className="text-xs text-rose-700 dark:text-rose-300" role="alert">
                        {deleteAccountError}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={deletingAccount}
                        onClick={() => {
                          setDeletePanelOpen(false);
                          setDeleteConfirmText('');
                          setDeleteAccountError(null);
                        }}
                        className="px-3 py-1.5 rounded-lg text-xs font-medium text-ink-muted dark:text-parchment hover:bg-paper-warm dark:hover:bg-night-elevated transition-colors cursor-pointer disabled:opacity-50"
                      >
                        Скасувати
                      </button>
                      <button
                        type="button"
                        disabled={deletingAccount || deleteConfirmText.trim() !== 'ВИДАЛИТИ'}
                        onClick={() => void handleConfirmDeleteAccount()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{deletingAccount ? 'Видалення...' : 'Видалити акаунт'}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <GuestSignedOutViews
            isOpen={isOpen}
            rememberedGuest={rememberedGuest}
            forceGoogleView={forceGoogleView}
            showRememberedPinLogin={showRememberedPinLogin}
            showRememberedGoogleResume={showRememberedGoogleResume}
            loadingAction={loadingAction}
            loginPin={loginPin}
            loginPinErrorTick={loginPinErrorTick}
            pinLockedUntilMs={pinLockedUntilMs}
            onChangeLoginPin={setLoginPin}
            onCompletePinLogin={handlePinLoginSubmit}
            onGoogleLogin={(opts) => void handleGoogleLogin(opts)}
            onSetForceGoogleView={setForceGoogleView}
            onClearError={handleClearError}
            onForgetRemembered={onForgetRemembered}
          />
        )}
      </m.div>
    </div>
  );
});
