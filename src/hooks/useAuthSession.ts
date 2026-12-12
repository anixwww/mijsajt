import { useCallback, useEffect, useRef } from 'react';
import { getCachedAuthUser, getFirebaseAuth } from '../firebase.ts';
import {
  TELEGRAM_SUB_STORAGE_KEY,
  useAuthStore,
  writeRememberedGuestHint,
} from '../store/useAuthStore.ts';
import { readInitialHomeChatExpanded, useUiStore } from '../store/useUiStore.ts';
import type { GuestUser, TelegramSubscriptionState } from '../types.ts';
import { readLocalUserLikedPoemIds, writeLocalUserLikedPoemIds } from '../utils/offlineCache.ts';
import { getSectionUrl } from '../utils/urlRouting.ts';

const LEGACY_GUEST_STORAGE_KEY = 'dankiv_guest_user_v1';

function hasPotentialGoogleRedirectOrSession(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (useAuthStore.getState().rememberedGuest) {
      return true;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.has('code') && params.has('state')) {
      return true;
    }
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const key = window.sessionStorage.key(i);
      if (key && key.startsWith('firebase:')) return true;
    }
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith('firebase:')) return true;
    }
  } catch {
    return true;
  }
  return false;
}

export function useAuthSession() {
  const guestSessionToken = useAuthStore((s) => s.guestSessionToken);
  const telegramSubscription = useAuthStore((s) => s.telegramSubscription);
  const setGuestUser = useAuthStore((s) => s.setGuestUser);
  const setRememberedGuest = useAuthStore((s) => s.setRememberedGuest);
  const setIsAdmin = useAuthStore((s) => s.setIsAdmin);
  const setHasFirebaseSession = useAuthStore((s) => s.setHasFirebaseSession);
  const setRequiresGoogleForAdmin = useAuthStore((s) => s.setRequiresGoogleForAdmin);
  const setTelegramSubscription = useAuthStore((s) => s.setTelegramSubscription);
  const setGuestSessionToken = useAuthStore((s) => s.setGuestSessionToken);
  const setAuthSessionChecked = useAuthStore((s) => s.setAuthSessionChecked);
  const setAuthorStudioOpen = useUiStore((s) => s.setAuthorStudioOpen);

  const guestSessionTokenRef = useRef<string | null>(guestSessionToken);
  guestSessionTokenRef.current = guestSessionToken;
  const firebaseSignedInRef = useRef(false);
  const googleSessionSyncedRef = useRef(false);
  const authObserverStartedRef = useRef(false);
  const mountedRef = useRef(true);
  const activeSessionCheckPromiseRef = useRef<Promise<boolean> | null>(null);
  const lastSessionTransientErrorRef = useRef(false);
  const lastVisibilityCheckMsRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    try {
      localStorage.removeItem(LEGACY_GUEST_STORAGE_KEY);
    } catch {
      // Clean up legacy key if present
    }
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleTelegramVerified = useCallback(
    (next: TelegramSubscriptionState) => {
      setTelegramSubscription(next);
      try {
        if (next.subscribed && next.token) {
          localStorage.setItem(TELEGRAM_SUB_STORAGE_KEY, JSON.stringify(next));
        } else {
          localStorage.removeItem(TELEGRAM_SUB_STORAGE_KEY);
        }
      } catch {
        // Ignore storage errors
      }
    },
    [setTelegramSubscription]
  );

  const handleClearTelegramVerification = useCallback(() => {
    setTelegramSubscription((prev) => ({
      subscribed: false,
      channelLabel: prev.channelLabel,
      channelUrl: prev.channelUrl,
    }));
    try {
      localStorage.removeItem(TELEGRAM_SUB_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }, [setTelegramSubscription]);

  useEffect(() => {
    const token = telegramSubscription.token;
    if (!token) return;
    let active = true;
    fetch('/api/telegram/status', {
      headers: { 'X-Telegram-Discount-Token': token },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { subscription?: TelegramSubscriptionState } | null) => {
        if (!active || !data?.subscription) return;
        if (data.subscription.subscribed) {
          handleTelegramVerified({ ...data.subscription, token });
        } else {
          handleClearTelegramVerification();
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [telegramSubscription.token, handleTelegramVerified, handleClearTelegramVerification]);

  const getAdminToken = useCallback(async (forceRefresh = false): Promise<string | null> => {
    try {
      const cachedUser = getCachedAuthUser();
      if (cachedUser) {
        try {
          return await cachedUser.getIdToken(forceRefresh);
        } catch {
          return forceRefresh ? null : await cachedUser.getIdToken(true);
        }
      }
      const auth = await getFirebaseAuth();
      await auth.authStateReady().catch(() => {});
      if (!auth.currentUser) return null;
      try {
        return await auth.currentUser.getIdToken(forceRefresh);
      } catch {
        return forceRefresh ? null : await auth.currentUser.getIdToken(true);
      }
    } catch {
      return null;
    }
  }, []);

  const getGuestToken = useCallback(
    async (forceRefresh = false): Promise<string | null> => {
      const firebaseToken = await getAdminToken(forceRefresh);
      if (firebaseToken) {
        return firebaseToken;
      }
      return guestSessionTokenRef.current || useAuthStore.getState().guestSessionToken;
    },
    [getAdminToken]
  );

  const restoreCookieSession = useCallback(async (): Promise<{
    authenticated: boolean;
    transientError: boolean;
  }> => {
    try {
      const res = await fetch('/api/guest/session', {
        method: 'GET',
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
      if (!mountedRef.current) {
        return { authenticated: false, transientError: false };
      }
      if (!res.ok) {
        return { authenticated: false, transientError: res.status >= 500 };
      }
      const data = (await res.json()) as {
        authenticated?: boolean;
        user?: GuestUser | null;
        isAdmin?: boolean;
        requiresGoogleForAdmin?: boolean;
      };
      if (!mountedRef.current || !data.authenticated || !data.user) {
        return { authenticated: false, transientError: false };
      }
      if (!googleSessionSyncedRef.current) {
        const cleanUser: GuestUser = { ...data.user, sessionToken: undefined };
        writeLocalUserLikedPoemIds(cleanUser.email, cleanUser.likedPoemIds ?? []);
        const nextTok = data.user.sessionToken || null;
        guestSessionTokenRef.current = nextTok;
        setGuestSessionToken(nextTok);
        setRequiresGoogleForAdmin(Boolean(data.requiresGoogleForAdmin));
        if (typeof data.isAdmin === 'boolean' && data.isAdmin) {
          setIsAdmin(true);
        }
        setGuestUser(cleanUser);
        setRememberedGuest(writeRememberedGuestHint(cleanUser));
      }
      return { authenticated: true, transientError: false };
    } catch {
      return { authenticated: false, transientError: true };
    }
  }, [
    setGuestSessionToken,
    setGuestUser,
    setIsAdmin,
    setRememberedGuest,
    setRequiresGoogleForAdmin,
  ]);

  const syncFirebaseUserSession = useCallback(
    async (fbUser: {
      uid: string;
      displayName: string | null;
      email: string | null;
      photoURL: string | null;
      getIdToken: (forceRefresh?: boolean) => Promise<string>;
    }): Promise<boolean> => {
      const applyLocalFallbackUser = () => {
        if (!mountedRef.current) return;
        const remembered = useAuthStore.getState().rememberedGuest;
        setGuestUser((prev) => {
          if (prev && prev.email && (!fbUser.email || prev.email.toLowerCase() === fbUser.email.toLowerCase())) {
            return prev;
          }
          const preservedLikes =
            prev?.likedPoemIds && prev.likedPoemIds.length > 0
              ? prev.likedPoemIds
              : readLocalUserLikedPoemIds(fbUser.email);
          const fallbackUid =
            remembered?.uid ||
            prev?.uid ||
            fbUser.uid;
          const fallbackUser: GuestUser = {
            uid: fallbackUid,
            firebaseUid: fbUser.uid,
            displayName:
              remembered?.displayName ||
              fbUser.displayName ||
              fbUser.email?.split('@')[0] ||
              'Читач',
            email: fbUser.email || remembered?.email || '',
            photoUrl: remembered?.photoUrl || fbUser.photoURL || undefined,
            provider: 'google',
            hasPin: remembered?.hasPin,
            likedPoemIds: preservedLikes,
          };
          setRememberedGuest(writeRememberedGuestHint(fallbackUser));
          return fallbackUser;
        });
      };

      try {
        let token = await fbUser.getIdToken();
        const fallbackLikedPoemIds = readLocalUserLikedPoemIds(fbUser.email);
        const postGoogleSession = (idToken: string) =>
          fetch('/api/guest/google-session', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify(
              fallbackLikedPoemIds.length > 0 ? { fallbackLikedPoemIds } : {}
            ),
          });
        let sessionRes = await postGoogleSession(token);
        if (sessionRes.status === 401) {
          token = await fbUser.getIdToken(true);
          sessionRes = await postGoogleSession(token);
        }
        if (!mountedRef.current) return false;
        if (sessionRes.ok) {
          const sessionData = (await sessionRes.json()) as {
            user?: GuestUser;
            isAdmin?: boolean;
          };
          if (sessionData.user) {
            const cleanUser: GuestUser = {
              ...sessionData.user,
              sessionToken: undefined,
            };
            writeLocalUserLikedPoemIds(cleanUser.email, cleanUser.likedPoemIds ?? []);
            const nextTok = sessionData.user.sessionToken || null;
            guestSessionTokenRef.current = nextTok;
            googleSessionSyncedRef.current = true;
            setGuestSessionToken(nextTok);
            setIsAdmin(Boolean(sessionData.isAdmin));
            if (!sessionData.isAdmin) {
              setAuthorStudioOpen(false);
            }
            setGuestUser(cleanUser);
            setRememberedGuest(writeRememberedGuestHint(cleanUser));
            return true;
          }
        }

        if (sessionRes.status === 401 || sessionRes.status === 403) {
          return false;
        }

        const roleRes = await fetch('/api/auth/role', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!mountedRef.current) return false;
        const roleData = roleRes.ok
          ? ((await roleRes.json()) as { isAdmin?: boolean })
          : { isAdmin: false };
        setIsAdmin(Boolean(roleData.isAdmin));
        applyLocalFallbackUser();
        return Boolean(useAuthStore.getState().guestUser);
      } catch {
        if (!mountedRef.current) return false;
        // Preserve offline/transient signed-in Firebase user instead of forcing re-auth
        applyLocalFallbackUser();
        return Boolean(useAuthStore.getState().guestUser);
      }
    },
    [
      setAuthorStudioOpen,
      setGuestSessionToken,
      setGuestUser,
      setIsAdmin,
      setRememberedGuest,
    ]
  );

  const ensureActiveSession = useCallback(
    async (options?: { throwOnNetworkError?: boolean }): Promise<boolean> => {
      const state = useAuthStore.getState();
      if (state.guestUser && (guestSessionTokenRef.current || googleSessionSyncedRef.current)) {
        lastSessionTransientErrorRef.current = false;
        return true;
      }
      if (activeSessionCheckPromiseRef.current) {
        const result = await activeSessionCheckPromiseRef.current;
        if (!result && options?.throwOnNetworkError && lastSessionTransientErrorRef.current) {
          throw new Error('network_error');
        }
        return result;
      }

      const promise = (async () => {
        lastSessionTransientErrorRef.current = false;
        try {
          const cookieRes = await restoreCookieSession();
          if (cookieRes.authenticated && useAuthStore.getState().guestUser) {
            return true;
          }
          let firebaseInitFailed = false;
          const cachedFbUser = getCachedAuthUser();
          if (cachedFbUser) {
            const synced = await syncFirebaseUserSession(cachedFbUser);
            if (synced) return true;
          } else {
            try {
              const auth = await getFirebaseAuth();
              await auth.authStateReady().catch(() => {});
              if (auth.currentUser) {
                const synced = await syncFirebaseUserSession(auth.currentUser);
                if (synced) return true;
              }
            } catch {
              firebaseInitFailed = true;
            }
          }
          const hasUser = Boolean(useAuthStore.getState().guestUser);
          if (!hasUser && (cookieRes.transientError || firebaseInitFailed)) {
            lastSessionTransientErrorRef.current = true;
          }
          return hasUser;
        } finally {
          if (mountedRef.current) {
            setAuthSessionChecked(true);
          }
        }
      })();

      activeSessionCheckPromiseRef.current = promise;
      try {
        const result = await promise;
        if (!result && options?.throwOnNetworkError && lastSessionTransientErrorRef.current) {
          throw new Error('network_error');
        }
        return result;
      } finally {
        if (activeSessionCheckPromiseRef.current === promise) {
          activeSessionCheckPromiseRef.current = null;
        }
      }
    },
    [restoreCookieSession, setAuthSessionChecked, syncFirebaseUserSession]
  );

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;
    let retryTimer: number | null = null;

    let cookieDone = false;
    let cookieAuthenticated = false;
    let firebaseDone = false;
    const expectsFirebaseSession = hasPotentialGoogleRedirectOrSession();
    let deferredObserverTimer: number | null = null;
    let deferredObserverIdleId: number | null = null;

    const markCheckStageDone = () => {
      if (!active || !cookieDone) return;
      if (cookieAuthenticated || !expectsFirebaseSession || firebaseDone) {
        setAuthSessionChecked(true);
      }
    };

    const attachAuthObserver = async () => {
      if (authObserverStartedRef.current || !active) return;
      authObserverStartedRef.current = true;
      try {
        const [
          auth,
          { browserPopupRedirectResolver, getRedirectResult, onAuthStateChanged },
        ] = await Promise.all([getFirebaseAuth(), import('firebase/auth')]);
        await auth.authStateReady().catch(() => {});
        await getRedirectResult(auth, browserPopupRedirectResolver).catch(() => null);
        if (!active) return;

        unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
          firebaseSignedInRef.current = Boolean(fbUser);
          setHasFirebaseSession(Boolean(fbUser));
          if (fbUser) {
            setRequiresGoogleForAdmin(false);
            try {
              await syncFirebaseUserSession(fbUser);
            } finally {
              firebaseDone = true;
              markCheckStageDone();
            }
          } else {
            await cookieRestorePromise;
            if (!active) return;
            if (!guestSessionTokenRef.current && !googleSessionSyncedRef.current) {
              setIsAdmin(false);
              setAuthorStudioOpen(false);
              setGuestUser(null);
            }
            firebaseDone = true;
            markCheckStageDone();
          }
        });
      } catch {
        authObserverStartedRef.current = false;
        firebaseDone = true;
        markCheckStageDone();
      }
    };

    const w =
      typeof window !== 'undefined'
        ? (window as unknown as {
            requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
            cancelIdleCallback?: (id: number) => void;
          })
        : null;

    const scheduleDeferredObserver = () => {
      if (authObserverStartedRef.current || !active) return;
      if (w?.requestIdleCallback) {
        deferredObserverIdleId = w.requestIdleCallback(
          () => {
            deferredObserverIdleId = null;
            void attachAuthObserver();
          },
          { timeout: 1500 }
        );
      } else {
        deferredObserverTimer = window.setTimeout(() => {
          deferredObserverTimer = null;
          void attachAuthObserver();
        }, 180);
      }
    };

    const cookieRestorePromise = (async () => {
      try {
        const cookieRes = await restoreCookieSession();
        cookieAuthenticated = cookieRes.authenticated;
        if (
          active &&
          !cookieRes.authenticated &&
          cookieRes.transientError &&
          !useAuthStore.getState().guestUser
        ) {
          retryTimer = window.setTimeout(() => {
            if (active && !useAuthStore.getState().guestUser) {
              void ensureActiveSession();
            }
          }, 1500);
        }
      } finally {
        cookieDone = true;
        markCheckStageDone();
        if (active && !authObserverStartedRef.current) {
          if (!cookieAuthenticated && expectsFirebaseSession) {
            void attachAuthObserver();
          } else {
            scheduleDeferredObserver();
          }
        }
      }
    })();

    if (expectsFirebaseSession) {
      void attachAuthObserver();
    }

    const handleOnline = () => {
      const state = useAuthStore.getState();
      if (!state.guestUser || !googleSessionSyncedRef.current) {
        void ensureActiveSession();
      }
    };

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastVisibilityCheckMsRef.current < 4000) return;
      lastVisibilityCheckMsRef.current = now;
      const state = useAuthStore.getState();
      if (!state.guestUser && state.rememberedGuest) {
        void ensureActiveSession();
      }
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      active = false;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
      if (deferredObserverTimer !== null) {
        window.clearTimeout(deferredObserverTimer);
      }
      if (deferredObserverIdleId !== null) {
        w?.cancelIdleCallback?.(deferredObserverIdleId);
      }
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      unsubscribe?.();
      authObserverStartedRef.current = false;
    };
  }, [
    ensureActiveSession,
    restoreCookieSession,
    setAuthSessionChecked,
    setAuthorStudioOpen,
    setGuestUser,
    setHasFirebaseSession,
    setIsAdmin,
    setRequiresGoogleForAdmin,
    syncFirebaseUserSession,
  ]);

  const handleAuthenticatedGuest = useCallback(
    (
      user: GuestUser,
      options?: { isAdmin?: boolean; sessionToken?: string; requiresGoogleForAdmin?: boolean }
    ) => {
      const cleanUser: GuestUser = { ...user, sessionToken: undefined };
      writeLocalUserLikedPoemIds(cleanUser.email, cleanUser.likedPoemIds ?? []);
      if (options?.sessionToken || user.sessionToken) {
        const tok = options?.sessionToken || user.sessionToken || null;
        guestSessionTokenRef.current = tok;
        setGuestSessionToken(tok);
      }
      if (typeof options?.isAdmin === 'boolean') {
        setIsAdmin(options.isAdmin);
        if (options.isAdmin) {
          googleSessionSyncedRef.current = true;
        } else {
          setAuthorStudioOpen(false);
        }
      }
      if (typeof options?.requiresGoogleForAdmin === 'boolean') {
        setRequiresGoogleForAdmin(options.requiresGoogleForAdmin);
        if (!options.requiresGoogleForAdmin) {
          googleSessionSyncedRef.current = true;
        }
      }
      setGuestUser(cleanUser);
      setRememberedGuest(writeRememberedGuestHint(cleanUser));
      useUiStore.getState().setChatOpen(readInitialHomeChatExpanded());
    },
    [
      setAuthorStudioOpen,
      setGuestSessionToken,
      setGuestUser,
      setIsAdmin,
      setRememberedGuest,
      setRequiresGoogleForAdmin,
    ]
  );

  const handleGuestUserUpdated = useCallback(
    (user: GuestUser) => {
      const cleanUser: GuestUser = { ...user, sessionToken: undefined };
      writeLocalUserLikedPoemIds(cleanUser.email, cleanUser.likedPoemIds ?? []);
      setGuestUser(cleanUser);
      setRememberedGuest(writeRememberedGuestHint(cleanUser));
    },
    [setGuestUser, setRememberedGuest]
  );

  const handleForgetRememberedGuest = useCallback(() => {
    try {
      localStorage.removeItem('dankiv_guest_hint_v1');
    } catch {
      // Ignore storage errors
    }
    setRememberedGuest(null);
  }, [setRememberedGuest]);

  const handleLogoutGuest = useCallback(
    async (mode: 'lock' | 'forget' = 'lock') => {
      guestSessionTokenRef.current = null;
      googleSessionSyncedRef.current = false;
      setGuestSessionToken(null);
      firebaseSignedInRef.current = false;
      setHasFirebaseSession(false);
      setRequiresGoogleForAdmin(false);
      try {
        await fetch('/api/guest/logout', {
          method: 'POST',
          credentials: 'include',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
        });
      } catch {
        // Ignore cookie clear network errors
      }
      try {
        const [auth, { signOut }] = await Promise.all([getFirebaseAuth(), import('firebase/auth')]);
        if (auth.currentUser) {
          await signOut(auth);
        }
      } catch {
        // Ignore Firebase signOut failure
      }
      setGuestUser(null);
      setIsAdmin(false);
      setAuthorStudioOpen(false);
      const uiState = useUiStore.getState();
      uiState.setChatOpen(false);
      uiState.setLatestGhostMessage(null);
      uiState.setLeaderboardOpen(false);
      if (
        window.location.hash === '#radio' ||
        window.location.hash === '#music' ||
        window.location.hash.startsWith('#music/')
      ) {
        const nextPath = getSectionUrl(uiState.activeSection);
        window.history.replaceState(
          null,
          '',
          `${nextPath}${window.location.search}`
        );
      }
      void import('../utils/chatFirestore.ts')
        .then(({ purgeCachedGlobalChatState }) => purgeCachedGlobalChatState())
        .catch(() => {});
      if (mode === 'forget') {
        handleForgetRememberedGuest();
      }
    },
    [
      handleForgetRememberedGuest,
      setAuthorStudioOpen,
      setGuestSessionToken,
      setGuestUser,
      setHasFirebaseSession,
      setIsAdmin,
      setRequiresGoogleForAdmin,
    ]
  );

  return {
    getAdminToken,
    getGuestToken,
    guestSessionTokenRef,
    ensureActiveSession,
    handleTelegramVerified,
    handleClearTelegramVerification,
    handleAuthenticatedGuest,
    handleGuestUserUpdated,
    handleForgetRememberedGuest,
    handleLogoutGuest,
  };
}
