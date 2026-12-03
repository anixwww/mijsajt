/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { X } from 'lucide-react';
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
  normalizeBridgeUrl,
  preloadGoogleAuthBundle,
  saveCustomAuthBridgeUrl,
  signInWithGoogleTokens,
  type GoogleAuthBundle,
} from '../firebase.ts';
import type {
  GuestUser,
  Poem,
  PoemSubmission,
  ProseSubmission,
  ProseWork,
  PurchasedAccess,
  RememberedGuestHint,
} from '../types.ts';
import {
  readLocalUserLikedPoemIds,
  writeLocalUserLikedPoemIds,
} from '../utils/offlineCache.ts';
import { useUiStore } from '../store/useUiStore.ts';
import { GuestLikesTab } from './guest/GuestLikesTab.tsx';
import { GuestSignedOutViews } from './guest/GuestSignedOutViews.tsx';
import {
  BRIDGE_ERROR_TYPE,
  BRIDGE_SUCCESS_TYPE,
  GoogleLogoIcon,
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

    let active = true;
    if (guestUser) {
      void loadMyWorks();
      void syncPurchasedFromServer();
    } else {
      setMyPoemSubmissions([]);
      setMyProseSubmissions([]);
      if (onEnsureSession) {
        void onEnsureSession().then((restored) => {
          if (active && restored) {
            onClose();
          }
        });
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

  const unlockedPaidProse = useMemo<UnlockedPaidProseEntry[]>(() => {
    const byProseId = new Map<string, UnlockedPaidProseEntry>();
    for (const item of unlockedItems) {
      if (item.type !== 'prose_access') continue;
      const targetId = (item.proseId || item.productId || '').trim();
      if (!targetId) continue;
      const matchedWork = proseList.find((w) => w.id === targetId);
      byProseId.set(targetId, {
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
      });
    }
    return Array.from(byProseId.values());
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

  if (!isOpen) return null;

  const completeFirebaseSession = async (fbToken: string, userEmail?: string | null) => {
    const fallbackLikedPoemIds = readLocalUserLikedPoemIds(userEmail);
    const sessionRes = await fetch('/api/guest/google-session', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Authorization: `Bearer ${fbToken}`,
      },
      body: JSON.stringify(
        fallbackLikedPoemIds.length > 0 ? { fallbackLikedPoemIds } : {}
      ),
    });
    const sessionData = (await sessionRes.json().catch(() => ({}))) as {
      user?: GuestUser;
      isAdmin?: boolean;
      error?: string;
    };

    if (!sessionRes.ok || !sessionData.user) {
      setErrorMsg(
        sessionData.error ||
          `Не вдалося підтвердити Google-акаунт на сервері (код ${sessionRes.status}).`
      );
      return;
    }

    const syncedUser = sessionData.user;
    writeLocalUserLikedPoemIds(syncedUser.email, syncedUser.likedPoemIds ?? []);
    onAuthenticated(syncedUser, {
      isAdmin: Boolean(sessionData.isAdmin),
      sessionToken: syncedUser.sessionToken,
      requiresGoogleForAdmin: false,
    });
    onClose();
  };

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

  const openGoogleAuthBridge = (bridgeUrlRaw: string) => {
    const normalizedBridgeUrl = normalizeBridgeUrl(bridgeUrlRaw);
    if (!normalizedBridgeUrl) {
      setErrorMsg('Вкажіть коректний HTTPS-адрес Auth Bridge сторінки.');
      return;
    }

    const bridgeTarget = new URL(normalizedBridgeUrl);
    bridgeTarget.searchParams.set('origin', window.location.origin);
    const expectedOrigin = bridgeTarget.origin;

    bridgeCleanupRef.current?.();
    setLoadingAction('google');
    setErrorMsg(null);

    const popup = window.open(
      bridgeTarget.toString(),
      'dankiv-google-auth-bridge',
      'width=480,height=640,menubar=no,toolbar=no,location=no,status=no'
    );

    if (!popup) {
      setLoadingAction(null);
      setErrorMsg('Сталася помилка.');
      return;
    }

    let settled = false;
    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(closedPoll);
      if (bridgeCleanupRef.current === cleanup) {
        bridgeCleanupRef.current = null;
      }
    };

    const closedPoll = window.setInterval(() => {
      if (popup.closed && !settled) {
        settled = true;
        cleanup();
        setLoadingAction(null);
      }
    }, 350);

    const onMessage = async (event: MessageEvent) => {
      if (event.origin !== expectedOrigin || event.source !== popup) return;
      const data = event.data as
        | {
            type?: string;
            googleIdToken?: string | null;
            googleAccessToken?: string | null;
            code?: string;
            message?: string;
          }
        | undefined;
      if (!data?.type) return;

      if (data.type === BRIDGE_SUCCESS_TYPE) {
        settled = true;
        cleanup();
        try {
          popup.close();
        } catch {
          // Ignore popup close error
        }
        try {
          const userCred = await signInWithGoogleTokens(
            data.googleIdToken ?? null,
            data.googleAccessToken ?? null
          );
          const fbToken = await userCred.user.getIdToken();
          await completeFirebaseSession(fbToken, userCred.user.email);
        } catch {
          setErrorMsg('Сталася помилка.');
        } finally {
          setLoadingAction(null);
        }
      } else if (data.type === BRIDGE_ERROR_TYPE) {
        if (data.code === 'auth/popup-closed-by-user') {
          setErrorMsg('Сталася помилка.');
        } else if (data.code !== 'auth/popup-blocked') {
          settled = true;
          cleanup();
          setLoadingAction(null);
          setErrorMsg('Сталася помилка.');
        }
      }
    };

    bridgeCleanupRef.current = cleanup;
    window.addEventListener('message', onMessage);
  };

  const handleGoogleLogin = async () => {
    const configuredBridge = getConfiguredAuthBridgeUrl();
    if (configuredBridge && typeof window !== 'undefined') {
      try {
        const bridgeOrigin = new URL(configuredBridge).origin;
        if (bridgeOrigin !== window.location.origin) {
          openGoogleAuthBridge(configuredBridge);
          return;
        }
      } catch {
        // Fall through to standard Firebase popup
      }
    }

    const preloaded = googleBundleRef.current;

    setLoadingAction('google');
    setErrorMsg(null);

    try {
      let result;
      if (preloaded) {
        result = await preloaded.signInWithPopup(
          preloaded.auth,
          preloaded.googleProvider,
          preloaded.browserPopupRedirectResolver
        );
      } else {
        const bundle = await preloadGoogleAuthBundle();
        googleBundleRef.current = bundle;
        result = await bundle.signInWithPopup(
          bundle.auth,
          bundle.googleProvider,
          bundle.browserPopupRedirectResolver
        );
      }

      const fbUser = result.user;
      const fbToken = await fbUser.getIdToken();
      await completeFirebaseSession(fbToken, fbUser.email);
    } catch {
      setErrorMsg('Сталася помилка.');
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
    openGoogleAuthBridge(saved);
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
              <span className="text-[11px] font-medium uppercase tracking-wider text-ink-muted dark:text-parchment">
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
                <p className="text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
                  Ви увійшли через швидкий ПІН-код. Для редагування в Кабінеті автора підтвердьте Google-сесію.
                </p>
                <button
                  type="button"
                  disabled={loadingAction !== null}
                  onClick={handleGoogleLogin}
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
                <span className="font-mono text-[10px] text-ink-muted dark:text-parchment tabular-nums">
                  {unlockedPaidProse.length}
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
                <span className="font-mono text-[10px] text-ink-muted dark:text-parchment tabular-nums">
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
                <span className="font-mono text-[10px] text-ink-muted dark:text-parchment tabular-nums">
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
                  unlockedPaidProse={unlockedPaidProse}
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
            onGoogleLogin={() => void handleGoogleLogin()}
            onSetForceGoogleView={setForceGoogleView}
            onClearError={handleClearError}
            onForgetRemembered={onForgetRemembered}
          />
        )}
      </m.div>
    </div>
  );
});
