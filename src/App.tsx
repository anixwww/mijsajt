import { LogIn } from 'lucide-react';
import { AnimatePresence, LazyMotion, m, MotionConfig } from 'motion/react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BlogSection,
  FALLBACK_AUTHOR_ABOUT_TEXT,
  FALLBACK_AUTHOR_PHOTO_URL,
  loadBlogSection,
  loadPoetrySection,
  loadProseSection,
  loadSongsSection,
  loadStoreSection,
  PoetrySection,
  ProseSection,
  SongsSection,
  StoreSection,
} from './components/ConnectedSections.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { HeroSection } from './components/HeroSection.tsx';
import { HomeShowcaseSection } from './components/HomeShowcaseSection.tsx';
import { SectionSkeleton } from './components/SectionSkeleton.tsx';
import { FALLBACK_SOCIAL_LINKS } from './components/SocialIcons.tsx';

const AppOverlays = lazy(() =>
  import('./components/AppOverlays.tsx').then((mod) => ({ default: mod.AppOverlays }))
);
const PoetrySpaceBackdrop = lazy(() =>
  import('./components/PoetrySpaceBackdrop.tsx').then((mod) => ({
    default: mod.PoetrySpaceBackdrop,
  }))
);
const AuroraThemeBackdrop = lazy(() =>
  import('./components/AuroraThemeBackdrop.tsx').then((mod) => ({
    default: mod.AuroraThemeBackdrop,
  }))
);
import { getFirebaseAuth, preloadGoogleAuthBundle } from './firebase.ts';
import { useAuthSession } from './hooks/useAuthSession.ts';
import { useCatalogSync } from './hooks/useCatalogSync.ts';
import { usePendingPaymentRecovery } from './hooks/usePendingPaymentRecovery.ts';
import { useUserRealtimeSync } from './hooks/useUserRealtimeSync.ts';
import { useAuthStore } from './store/useAuthStore.ts';
import { useCartStore } from './store/useCartStore.ts';
import { useCatalogStore } from './store/useCatalogStore.ts';
import { applyDocumentSiteTheme, useUiStore } from './store/useUiStore.ts';
import type {
  BlogPost,
  HomeRepeatersConfig,
  InterviewLinkItem,
  Poem,
  ProseWork,
  PurchasedAccess,
  SectionId,
  Song,
  SocialLinkItem,
  StoreProduct,
} from './types.ts';
import { SongsPlayerEngine } from './components/SongsPlayerEngine.tsx';
import {
  primeAudioSessionOnGesture,
  syncTriggerPauseSong,
  syncTriggerPlaySong,
} from './utils/songsPlayerBridge.ts';
import {
  dispatchSongLikeChanged,
  findSongLikeStateInCache,
  SONG_LIKE_CHANGED_EVENT,
  songMatchesIdentity,
  songsCache,
  syncSongLikeInCache,
  type SongLikeChangedDetail,
} from './utils/songsCache.ts';
import { initBehaviorAnalytics, setActiveMoment, trackClick } from './utils/analytics.ts';
import { initGlobalButtonHaptics } from './utils/haptics.ts';
import {
  isTrackedNewSection,
  markSectionItemsSeen,
  SEEN_SECTIONS_STORAGE_KEY,
  syncNewSectionCounts,
} from './utils/newItemsTracker.ts';
import {
  getSectionUrl,
  parseInitialSecretSearch,
  parseLocationHash,
  updateDocumentSeoMetadata,
} from './utils/urlRouting.ts';

const loadMotionFeatures = () => import('motion/react').then((mod) => mod.domAnimation);

const SECTION_TRANSITION_VARIANTS = {
  initial: {
    opacity: 0,
    y: 6,
  },
  animate: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.14,
      ease: [0.16, 1, 0.3, 1] as const,
    },
  },
};

const HOME_TRANSITION_VARIANTS = {
  initial: {
    opacity: 0,
  },
  animate: {
    opacity: 1,
    transition: {
      duration: 0.28,
      ease: [0.16, 1, 0.3, 1] as const,
    },
  },
};

export default function App() {
  const initialLocation = useMemo(() => parseLocationHash(), []);
  const initialSecretSearch = useMemo(() => parseInitialSecretSearch(), []);

  const didInitUrlStateRef = useRef(false);
  if (!didInitUrlStateRef.current) {
    didInitUrlStateRef.current = true;
    const initPatch: Partial<ReturnType<typeof useUiStore.getState>> = {};
    if (initialLocation.section !== 'home') {
      initPatch.activeSection = initialLocation.section;
      if (initialLocation.section !== 'songs') {
        useCatalogStore.setState({ loading: true });
      }
    }
    if (initialLocation.itemId) {
      initPatch.deepLinkItemId = initialLocation.itemId;
    }
    if (Object.keys(initPatch).length > 0) {
      useUiStore.setState(initPatch);
    }
  }

  const homeShell = useCatalogStore((s) => s.homeShell);
  const catalog = useCatalogStore((s) => s.catalog);
  const loading = useCatalogStore((s) => s.loading);
  const loadError = useCatalogStore((s) => s.loadError);
  const uniqueVisitors = useCatalogStore((s) => s.uniqueVisitors);
  const updatePoem = useCatalogStore((s) => s.updatePoem);
  const updateProse = useCatalogStore((s) => s.updateProse);
  const updateBlogPost = useCatalogStore((s) => s.updateBlogPost);
  const updateProduct = useCatalogStore((s) => s.updateProduct);
  const setPoemViews = useCatalogStore((s) => s.setPoemViews);
  const setBlogViews = useCatalogStore((s) => s.setBlogViews);
  const updateHomeFields = useCatalogStore((s) => s.updateHomeFields);
  const removeWeeklyPoem = useCatalogStore((s) => s.removeWeeklyPoem);
  const removeWeeklyProse = useCatalogStore((s) => s.removeWeeklyProse);

  const activeSection = useUiStore((s) => s.activeSection);
  const deepLinkItemId = useUiStore((s) => s.deepLinkItemId);
  const drawerOpen = useUiStore((s) => s.drawerOpen);
  const authorStudioOpen = useUiStore((s) => s.authorStudioOpen);
  const authModalOpen = useUiStore((s) => s.authModalOpen);
  const chatOpen = useUiStore((s) => s.chatOpen);
  const poetryBackdropStyle = useUiStore((s) => s.poetryBackdropStyle);
  const proseHomeBackdrop = useUiStore((s) => s.proseHomeBackdrop);
  const poetryImmersionMode = useUiStore((s) => s.poetryImmersionMode);
  const poetrySpaceState = useUiStore((s) => s.poetrySpaceState);
  const siteTheme = useUiStore((s) => s.siteTheme);
  const homeCommunityHubEnabled = useUiStore((s) => s.homeCommunityHubEnabled);
  const homeSongsMinimized = useUiStore((s) => s.homeSongsMinimized);

  const setActiveSection = useUiStore((s) => s.setActiveSection);
  const setDeepLinkItemId = useUiStore((s) => s.setDeepLinkItemId);
  const setDrawerOpen = useUiStore((s) => s.setDrawerOpen);
  const setDrawerTab = useUiStore((s) => s.setDrawerTab);
  const setAuthorStudioOpen = useUiStore((s) => s.setAuthorStudioOpen);
  const setAuthModalOpen = useUiStore((s) => s.setAuthModalOpen);
  const setTelegramModalOpen = useUiStore((s) => s.setTelegramModalOpen);
  const setLeaderboardOpen = useUiStore((s) => s.setLeaderboardOpen);
  const setPoetryBackdropStyle = useUiStore((s) => s.setPoetryBackdropStyle);
  const setProseHomeBackdrop = useUiStore((s) => s.setProseHomeBackdrop);
  const setPoetryImmersionMode = useUiStore((s) => s.setPoetryImmersionMode);
  const setPoetrySpaceState = useUiStore((s) => s.setPoetrySpaceState);

  const guestUser = useAuthStore((s) => s.guestUser);
  const authSessionChecked = useAuthStore((s) => s.authSessionChecked);
  const isAdmin = useAuthStore((s) => s.isAdmin);
  const telegramSubscription = useAuthStore((s) => s.telegramSubscription);
  const mySiteFeedback = useAuthStore((s) => s.mySiteFeedback);
  const setMySiteFeedback = useAuthStore((s) => s.setMySiteFeedback);
  const markFeedbackRepliesRead = useAuthStore((s) => s.markFeedbackRepliesRead);
  const leaderboardOpen = useUiStore((s) => s.leaderboardOpen);

  const cartIds = useCartStore((s) => s.cartIds);
  const unlockedItems = useCartStore((s) => s.unlockedItems);
  const addToCartStore = useCartStore((s) => s.addToCart);
  const clearCartStore = useCartStore((s) => s.clearCart);
  const mergeUnlockedStore = useCartStore((s) => s.mergeUnlocked);

  const {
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
  } = useAuthSession();

  const { unreadFeedbackRepliesCount, handleOpenChatModal } = useUserRealtimeSync({
    getGuestToken,
    getAdminToken,
    guestSessionTokenRef,
  });

  const { fetchCatalog, markCatalogMutated } = useCatalogSync({
    initialSection: initialLocation.section,
    getGuestToken,
  });

  usePendingPaymentRecovery({ getGuestToken });

  const isPoetryImmersed = activeSection === 'poetry' && poetryImmersionMode;

  const [activeSong, setActiveSong] = useState<Song | null>(null);
  const [songPlaylist, setSongPlaylist] = useState<Song[]>([]);
  const [songIsPlaying, setSongIsPlaying] = useState<boolean>(false);
  const [loopedSongId, setLoopedSongId] = useState<string | null>(null);

  const handlePlaySong = useCallback((song: Song, playlist: Song[]) => {
    primeAudioSessionOnGesture();
    syncTriggerPlaySong(song.embedTargetUrl || song.soundcloudUrl);
    setActiveSong(song);
    setSongPlaylist(playlist);
    setSongIsPlaying(true);
    setLoopedSongId((prev) => (prev === song.id ? prev : null));
  }, []);

  const handlePauseSong = useCallback(() => {
    syncTriggerPauseSong();
    setSongIsPlaying(false);
  }, []);

  const handleStopSong = useCallback(() => {
    syncTriggerPauseSong();
    setActiveSong(null);
    setSongIsPlaying(false);
    setLoopedSongId(null);
  }, []);

  const handleToggleLoopSong = useCallback(
    (songId?: string) => {
      const targetId = songId || activeSong?.id;
      if (!targetId) return;
      setLoopedSongId((prev) => (prev === targetId ? null : targetId));
    },
    [activeSong?.id]
  );

  const isActiveSongLooped = Boolean(activeSong?.id && loopedSongId === activeSong.id);
  const songLikeInFlightRef = useRef<Set<string>>(new Set());

  const handleToggleActiveSongLike = useCallback(
    async (targetSong: Song) => {
      if (!guestUser) {
        setAuthModalOpen(true);
        return;
      }
      if (songLikeInFlightRef.current.has(targetSong.id)) return;
      songLikeInFlightRef.current.add(targetSong.id);

      const currentlyLiked = Boolean(targetSong.likedByMe);
      const currentLikesCount = targetSong.likesCount ?? 0;
      const nextLiked = !currentlyLiked;
      const nextCount = Math.max(0, currentLikesCount + (nextLiked ? 1 : -1));
      const targetMatch = { songId: targetSong.id, soundcloudUrl: targetSong.soundcloudUrl };

      const applyLikePatch = (likedVal: boolean, countVal: number) => {
        setActiveSong((prev) =>
          prev && songMatchesIdentity(prev, targetMatch)
            ? { ...prev, likedByMe: likedVal, likesCount: countVal }
            : prev
        );
        setSongPlaylist((prev) =>
          prev.map((item) =>
            songMatchesIdentity(item, targetMatch)
              ? { ...item, likedByMe: likedVal, likesCount: countVal }
              : item
          )
        );
      };

      applyLikePatch(nextLiked, nextCount);
      syncSongLikeInCache({
        uid: guestUser.uid,
        songId: targetSong.id,
        soundcloudUrl: targetSong.soundcloudUrl,
        liked: nextLiked,
        likesCount: nextCount,
        songSnapshot: targetSong,
      });
      dispatchSongLikeChanged({
        source: 'player',
        songId: targetSong.id,
        soundcloudUrl: targetSong.soundcloudUrl,
        liked: nextLiked,
        likesCount: nextCount,
        songSnapshot: targetSong,
      });

      const buildHeaders = async (forceRefresh: boolean): Promise<Record<string, string>> => {
        let token: string | null = null;
        try {
          token = await getGuestToken(forceRefresh);
        } catch {
          token = null;
        }
        if (!token) {
          token = useAuthStore.getState().guestSessionToken;
        }
        return {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        };
      };

      try {
        const method = nextLiked ? 'PUT' : 'DELETE';
        const url = `/api/songs/${encodeURIComponent(targetSong.id)}/like`;
        let res = await fetch(url, {
          method,
          headers: await buildHeaders(false),
          credentials: 'include',
        });
        if (res.status === 401) {
          res = await fetch(url, {
            method,
            headers: await buildHeaders(true),
            credentials: 'include',
          });
        }
        if (!res.ok) {
          throw new Error('Failed to toggle song like');
        }
        const data = (await res.json()) as { songId?: string; likesCount?: number };
        const resolvedCount =
          typeof data.likesCount === 'number' ? data.likesCount : nextCount;
        const resolvedSongId = data.songId;

        applyLikePatch(nextLiked, resolvedCount);
        syncSongLikeInCache({
          uid: guestUser.uid,
          songId: targetSong.id,
          resolvedSongId,
          soundcloudUrl: targetSong.soundcloudUrl,
          liked: nextLiked,
          likesCount: resolvedCount,
          songSnapshot: targetSong,
        });
        dispatchSongLikeChanged({
          source: 'player',
          songId: targetSong.id,
          resolvedSongId,
          soundcloudUrl: targetSong.soundcloudUrl,
          liked: nextLiked,
          likesCount: resolvedCount,
          songSnapshot: targetSong,
        });
      } catch {
        applyLikePatch(currentlyLiked, currentLikesCount);
        syncSongLikeInCache({
          uid: guestUser.uid,
          songId: targetSong.id,
          soundcloudUrl: targetSong.soundcloudUrl,
          liked: currentlyLiked,
          likesCount: currentLikesCount,
          songSnapshot: targetSong,
        });
        dispatchSongLikeChanged({
          source: 'player',
          songId: targetSong.id,
          soundcloudUrl: targetSong.soundcloudUrl,
          liked: currentlyLiked,
          likesCount: currentLikesCount,
          songSnapshot: targetSong,
        });
      } finally {
        songLikeInFlightRef.current.delete(targetSong.id);
      }
    },
    [getGuestToken, guestUser, setAuthModalOpen]
  );

  useEffect(() => {
    const handleWindowSongLike = (event: Event) => {
      const detail = (event as CustomEvent<SongLikeChangedDetail>).detail;
      if (!detail || detail.source !== 'window') return;
      const target = {
        songId: detail.songId,
        resolvedSongId: detail.resolvedSongId,
        soundcloudUrl: detail.soundcloudUrl,
      };
      setActiveSong((prev) =>
        prev && songMatchesIdentity(prev, target)
          ? {
              ...prev,
              likedByMe: detail.liked,
              ...(typeof detail.likesCount === 'number'
                ? { likesCount: detail.likesCount }
                : {}),
            }
          : prev
      );
      setSongPlaylist((prev) =>
        prev.map((item) =>
          songMatchesIdentity(item, target)
            ? {
                ...item,
                likedByMe: detail.liked,
                ...(typeof detail.likesCount === 'number'
                  ? { likesCount: detail.likesCount }
                  : {}),
              }
            : item
        )
      );
    };
    window.addEventListener(SONG_LIKE_CHANGED_EVENT, handleWindowSongLike);
    return () => window.removeEventListener(SONG_LIKE_CHANGED_EVENT, handleWindowSongLike);
  }, []);

  useEffect(() => {
    if (!guestUser) {
      setActiveSong((prev) =>
        prev && prev.likedByMe !== undefined ? { ...prev, likedByMe: undefined } : prev
      );
      setSongPlaylist((prev) =>
        prev.some((s) => s.likedByMe !== undefined)
          ? prev.map((s) => (s.likedByMe !== undefined ? { ...s, likedByMe: undefined } : s))
          : prev
      );
      return;
    }
    if (!activeSong) return;

    const cachedState = findSongLikeStateInCache(activeSong, guestUser.uid);
    if (cachedState !== null) {
      if (activeSong.likedByMe !== cachedState.likedByMe) {
        setActiveSong((prev) =>
          prev && prev.id === activeSong.id
            ? {
                ...prev,
                likedByMe: cachedState.likedByMe,
                ...(typeof cachedState.likesCount === 'number'
                  ? { likesCount: cachedState.likesCount }
                  : {}),
              }
            : prev
        );
      }
      return;
    }

    if (activeSong.likedByMe !== undefined) return;

    let cancelled = false;
    const target = { songId: activeSong.id, soundcloudUrl: activeSong.soundcloudUrl };
    void (async () => {
      try {
        let token = await getGuestToken(false).catch(() => null);
        if (!token) token = useAuthStore.getState().guestSessionToken;
        const headers: Record<string, string> = token
          ? { Authorization: `Bearer ${token}` }
          : {};
        let res = await fetch('/api/songs/liked', { headers, credentials: 'include' });
        if (res.status === 401) {
          token = await getGuestToken(true).catch(() => null);
          if (token) {
            res = await fetch('/api/songs/liked', {
              headers: { Authorization: `Bearer ${token}` },
              credentials: 'include',
            });
          }
        }
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { songs?: Song[] };
        const likedList = Array.isArray(data.songs) ? data.songs : [];
        songsCache.liked[guestUser.uid] = likedList;
        const matched = likedList.find((item) => songMatchesIdentity(item, target));
        if (cancelled) return;
        setActiveSong((prev) =>
          prev && prev.id === activeSong.id
            ? {
                ...prev,
                likedByMe: Boolean(matched),
                ...(matched ? { likesCount: matched.likesCount } : {}),
              }
            : prev
        );
      } catch {
        // Ignore transient liked status check error
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeSong?.id, activeSong?.likedByMe, activeSong?.soundcloudUrl, getGuestToken, guestUser]);

  useEffect(() => {
    if (activeSection !== 'poetry' && poetryImmersionMode) {
      setPoetryImmersionMode(false);
    }
  }, [activeSection, poetryImmersionMode, setPoetryImmersionMode]);

  const handleTogglePoetryImmersion = useCallback(() => {
    setPoetryImmersionMode((prev) => !prev);
  }, [setPoetryImmersionMode]);

  useEffect(() => {
    document.documentElement.classList.add('dark');
    try {
      localStorage.removeItem('dankiv_theme_dark');
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    applyDocumentSiteTheme(siteTheme);
  }, [siteTheme]);

  useEffect(() => {
    const onThemeStorage = (e: StorageEvent) => {
      if (e.key === 'dankiv_site_theme') {
        useUiStore.getState().setSiteTheme(e.newValue === 'aurora' ? 'aurora' : 'default');
      }
    };
    window.addEventListener('storage', onThemeStorage);
    return () => window.removeEventListener('storage', onThemeStorage);
  }, []);

  useEffect(() => {
    if (authModalOpen) {
      void getFirebaseAuth().catch(() => {});
      void preloadGoogleAuthBundle().catch(() => {});
    }
    if (
      guestUser &&
      (drawerOpen || authorStudioOpen || chatOpen) &&
      !catalog
    ) {
      void fetchCatalog();
    }
  }, [
    authModalOpen,
    guestUser,
    drawerOpen,
    authorStudioOpen,
    chatOpen,
    catalog,
    fetchCatalog,
  ]);

  useEffect(() => {
    if (!authSessionChecked || guestUser) return;
    if (
      window.location.hash === '#radio' ||
      window.location.hash === '#music' ||
      window.location.hash.startsWith('#music/')
    ) {
      const nextPath = getSectionUrl(activeSection);
      window.history.replaceState(null, '', `${nextPath}${window.location.search}`);
    }
    if (leaderboardOpen) {
      setLeaderboardOpen(false);
    }
  }, [
    activeSection,
    authSessionChecked,
    guestUser,
    leaderboardOpen,
    setLeaderboardOpen,
  ]);

  useEffect(() => {
    const onLocationChange = () => {
      const parsed = parseLocationHash();
      if (parsed.isSecretAuth) {
        if (!isAdmin) {
          setAuthModalOpen(true);
        }
        window.history.replaceState(null, '', `/${window.location.search}`);
        return;
      }
      setActiveSection(parsed.section);
      setDeepLinkItemId(parsed.itemId);
      if (!parsed.itemId) {
        window.scrollTo({ top: 0 });
      }
    };
    window.addEventListener('popstate', onLocationChange);
    window.addEventListener('hashchange', onLocationChange);
    return () => {
      window.removeEventListener('popstate', onLocationChange);
      window.removeEventListener('hashchange', onLocationChange);
    };
  }, [isAdmin, setActiveSection, setAuthModalOpen, setDeepLinkItemId]);

  const handledInitialSecretAuthRef = useRef(false);
  useEffect(() => {
    if (initialLocation.isSecretAuth) {
      window.history.replaceState(null, '', `/${window.location.search}`);
    }
  }, [initialLocation.isSecretAuth]);

  useEffect(() => {
    if (handledInitialSecretAuthRef.current || !authSessionChecked) return;
    if (!(initialLocation.isSecretAuth || initialSecretSearch)) return;
    handledInitialSecretAuthRef.current = true;
    if (!guestUser) {
      setAuthModalOpen(true);
    }
  }, [
    authSessionChecked,
    guestUser,
    initialLocation.isSecretAuth,
    initialSecretSearch,
    setAuthModalOpen,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isAltShiftA = e.altKey && e.shiftKey && e.code === 'KeyA';
      const isModShiftL = (e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyL';
      if (isAltShiftA || isModShiftL) {
        e.preventDefault();
        if (!isAdmin) {
          setAuthModalOpen((prev) => !prev);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAdmin, setAuthModalOpen]);

  useEffect(() => initBehaviorAnalytics(initialLocation.section), [initialLocation.section]);
  useEffect(() => initGlobalButtonHaptics(), []);

  useEffect(() => {
    updateDocumentSeoMetadata(activeSection, deepLinkItemId, catalog);
  }, [activeSection, deepLinkItemId, catalog]);

  const syncSeenSectionToServer = useCallback(
    (section: SectionId, itemIds: string[]) => {
      if (!isTrackedNewSection(section) || !useAuthStore.getState().guestUser?.uid) return;
      void getGuestToken()
        .then((token) => {
          if (!token) return;
          return fetch('/api/guest/seen-sections', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              section,
              itemIds,
            }),
          });
        })
        .catch(() => {});
    },
    [getGuestToken]
  );

  useEffect(() => {
    if (!catalog) return;
    const { counts, map, changed } = markSectionItemsSeen(activeSection, catalog);
    useUiStore.getState().setNewSectionCounts(counts);
    if (changed && isTrackedNewSection(activeSection) && guestUser?.uid && map) {
      syncSeenSectionToServer(activeSection, map[activeSection]);
    }
  }, [activeSection, catalog, guestUser?.uid, syncSeenSectionToServer]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === SEEN_SECTIONS_STORAGE_KEY) {
        const currentCatalog = useCatalogStore.getState().catalog;
        if (!currentCatalog) return;
        const currentActiveSection = useUiStore.getState().activeSection;
        useUiStore
          .getState()
          .setNewSectionCounts(syncNewSectionCounts(currentCatalog, currentActiveSection));
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    if (activeSection === 'home') {
      setActiveMoment({
        targetKey: 'section:home',
        momentKey: 'home',
        label: 'Головна сторінка',
        category: 'section',
        section: 'home',
      });
    } else if (activeSection === 'prose') {
      setActiveMoment({
        targetKey: 'section:prose',
        momentKey: 'prose',
        label: 'Розділ: Проза',
        category: 'section',
        section: 'prose',
      });
    } else if (activeSection === 'blog') {
      setActiveMoment({
        targetKey: 'section:blog',
        momentKey: 'blog',
        label: 'Розділ: Блог',
        category: 'section',
        section: 'blog',
      });
    } else if (activeSection === 'store') {
      setActiveMoment({
        targetKey: 'section:store',
        momentKey: 'store',
        label: 'Розділ: Крамниця',
        category: 'section',
        section: 'store',
      });
    } else if (activeSection === 'songs') {
      setActiveMoment({
        targetKey: 'section:songs',
        momentKey: 'songs',
        label: 'Розділ: Пісні',
        category: 'section',
        section: 'songs',
      });
    }
  }, [activeSection]);

  const handleOpenAuthorStudio = useCallback(() => {
    if (!isAdmin) return;
    setAuthorStudioOpen(true);
  }, [isAdmin, setAuthorStudioOpen]);

  const handlePrefetchSection = useCallback(
    (section: SectionId) => {
      const ignorePrefetchError = () => {
        // Ignore transient AbortError / network errors during prefetch
      };
      if (section !== 'home' && section !== 'songs' && !useCatalogStore.getState().catalog) {
        void fetchCatalog();
      }
      if (section === 'poetry') void loadPoetrySection().catch(ignorePrefetchError);
      else if (section === 'prose') void loadProseSection().catch(ignorePrefetchError);
      else if (section === 'blog') void loadBlogSection().catch(ignorePrefetchError);
      else if (section === 'store') void loadStoreSection().catch(ignorePrefetchError);
      else if (section === 'songs') void loadSongsSection().catch(ignorePrefetchError);
    },
    [fetchCatalog]
  );

  const handleNavigate = useCallback(
    (section: SectionId) => {
      const sectionLabels: Record<SectionId, string> = {
        home: 'Повернення: На головну',
        poetry: 'Розділ: Вірші',
        prose: 'Розділ: Проза',
        blog: 'Розділ: БДК (Будда дивиться кіно)',
        store: 'Розділ: Крамниця',
        songs: 'Розділ: Пісні',
      };
      trackClick(`nav:${section}`, sectionLabels[section], 'section');
      handlePrefetchSection(section);
      if (section !== 'home' && section !== 'songs' && !useCatalogStore.getState().catalog) {
        void fetchCatalog();
      }
      setActiveSection(section);
      const currentCatalog = useCatalogStore.getState().catalog;
      if (currentCatalog && isTrackedNewSection(section)) {
        const { counts, map, changed } = markSectionItemsSeen(section, currentCatalog);
        useUiStore.getState().setNewSectionCounts(counts);
        if (changed && map) {
          syncSeenSectionToServer(section, map[section]);
        }
      }
      setDeepLinkItemId(null);
      if (section !== 'store') {
        setDrawerOpen(false);
      }
      const nextPath = getSectionUrl(section);
      const nextUrl = `${nextPath}${window.location.search}`;
      if (window.location.pathname !== nextPath || window.location.hash) {
        window.history.pushState(null, '', nextUrl);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [
      fetchCatalog,
      handlePrefetchSection,
      setActiveSection,
      setDeepLinkItemId,
      setDrawerOpen,
      syncSeenSectionToServer,
    ]
  );

  const handleExpandSongsTab = useCallback(() => {
    handleNavigate('songs');
  }, [handleNavigate]);

  const handleCollapseSongsTab = useCallback(() => {
    useUiStore.getState().setHomeSongsMinimized(true);
    handleNavigate('home');
  }, [handleNavigate]);

  const handleSectionItemHash = useCallback(
    (section: 'poetry' | 'prose' | 'blog' | 'store', itemId: string | null) => {
      setDeepLinkItemId(itemId);
      const nextPath = getSectionUrl(section, itemId);
      const nextUrl = `${nextPath}${window.location.search}`;
      if (window.location.pathname !== nextPath || window.location.hash) {
        window.history.replaceState(null, '', nextUrl);
      }
    },
    [setDeepLinkItemId]
  );

  const handleOpenSectionItem = useCallback(
    (section: 'poetry' | 'prose' | 'blog' | 'store', itemId: string) => {
      handlePrefetchSection(section);
      if (!useCatalogStore.getState().catalog) {
        void fetchCatalog();
      }
      setActiveSection(section);
      setDeepLinkItemId(itemId);
      if (section !== 'store') {
        setDrawerOpen(false);
      }
      const nextPath = getSectionUrl(section, itemId);
      const nextUrl = `${nextPath}${window.location.search}`;
      if (window.location.pathname !== nextPath || window.location.hash) {
        window.history.pushState(null, '', nextUrl);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [fetchCatalog, handlePrefetchSection, setActiveSection, setDeepLinkItemId, setDrawerOpen]
  );

  const handleOpenPoem = useCallback(
    (poemId: string) => handleOpenSectionItem('poetry', poemId),
    [handleOpenSectionItem]
  );
  const handleOpenProse = useCallback(
    (proseId: string) => handleOpenSectionItem('prose', proseId),
    [handleOpenSectionItem]
  );
  const handleOpenBlog = useCallback(
    (postId: string) => handleOpenSectionItem('blog', postId),
    [handleOpenSectionItem]
  );
  const handleOpenProduct = useCallback(
    (productId: string) => handleOpenSectionItem('store', productId),
    [handleOpenSectionItem]
  );

  const handleActivePoemChange = useCallback(
    (id: string | null) => handleSectionItemHash('poetry', id),
    [handleSectionItemHash]
  );
  const handleActiveProseChange = useCallback(
    (id: string | null) => handleSectionItemHash('prose', id),
    [handleSectionItemHash]
  );
  const handleActivePostChange = useCallback(
    (id: string | null) => handleSectionItemHash('blog', id),
    [handleSectionItemHash]
  );
  const handleActiveProductChange = useCallback(
    (id: string | null) => handleSectionItemHash('store', id),
    [handleSectionItemHash]
  );

  const handlePoemUpdated = useCallback(
    (updatedPoem: Poem) => {
      markCatalogMutated();
      updatePoem(updatedPoem);
    },
    [markCatalogMutated, updatePoem]
  );

  const handleProseUpdated = useCallback(
    (updatedProse: ProseWork) => {
      markCatalogMutated();
      updateProse(updatedProse);
    },
    [markCatalogMutated, updateProse]
  );

  const handleBlogUpdated = useCallback(
    (updatedPost: BlogPost) => {
      markCatalogMutated();
      updateBlogPost(updatedPost);
    },
    [markCatalogMutated, updateBlogPost]
  );

  const handleWeeklyPoemDeleted = useCallback(
    (id: string) => {
      markCatalogMutated();
      removeWeeklyPoem(id);
    },
    [markCatalogMutated, removeWeeklyPoem]
  );

  const handleWeeklyProseDeleted = useCallback(
    (id: string) => {
      markCatalogMutated();
      removeWeeklyProse(id);
    },
    [markCatalogMutated, removeWeeklyProse]
  );

  const handlePoemViewed = useCallback(
    (poemId: string, viewsCount: number) => {
      setPoemViews(poemId, viewsCount);
    },
    [setPoemViews]
  );

  const handleBlogViewed = useCallback(
    (postId: string, viewsCount: number) => {
      setBlogViews(postId, viewsCount);
    },
    [setBlogViews]
  );

  const handleProductUpdated = useCallback(
    (updatedProduct: StoreProduct) => {
      markCatalogMutated();
      updateProduct(updatedProduct);
    },
    [markCatalogMutated, updateProduct]
  );

  const handleHeroLeadUpdated = useCallback(
    (nextText: string) => updateHomeFields({ heroLeadText: nextText }),
    [updateHomeFields]
  );
  const handleAuthorAboutUpdated = useCallback(
    (nextAbout: string) => updateHomeFields({ authorAboutText: nextAbout }),
    [updateHomeFields]
  );
  const handleAuthorPhotoUpdated = useCallback(
    (nextPhotoUrl: string) => updateHomeFields({ authorPhotoUrl: nextPhotoUrl }),
    [updateHomeFields]
  );
  const handleAuthorPhotosUpdated = useCallback(
    (nextPhotos: string[]) => {
      const clean = nextPhotos.filter((url) => typeof url === 'string' && url.trim().length > 0);
      const resolved = clean.length > 0 ? clean : [FALLBACK_AUTHOR_PHOTO_URL];
      updateHomeFields({
        authorPhotos: resolved,
        authorPhotoUrl: resolved[0],
      });
    },
    [updateHomeFields]
  );
  const handleSocialLinksUpdated = useCallback(
    (nextLinks: SocialLinkItem[]) => updateHomeFields({ socialLinks: nextLinks }),
    [updateHomeFields]
  );
  const handleMonobankJarUpdated = useCallback(
    (nextUrl: string) => updateHomeFields({ monobankJarUrl: nextUrl }),
    [updateHomeFields]
  );
  const handleMonobankModalTextsUpdated = useCallback(
    (next: {
      monobankModalTitle: string;
      monobankModalSubtitle: string;
      monobankCardLabel: string;
      monobankModalText: string;
      monobankEmptyText: string;
    }) => updateHomeFields(next),
    [updateHomeFields]
  );
  const handleContactEmailUpdated = useCallback(
    (nextEmail: string) => updateHomeFields({ contactEmail: nextEmail }),
    [updateHomeFields]
  );
  const handleInterviewsUpdated = useCallback(
    (nextInterviews: InterviewLinkItem[]) => updateHomeFields({ interviews: nextInterviews }),
    [updateHomeFields]
  );
  const handleHomeActionAboutUpdated = useCallback(
    (title: string) => updateHomeFields({ homeActionAboutTitle: title }),
    [updateHomeFields]
  );
  const handleHomeActionContactUpdated = useCallback(
    (title: string) => updateHomeFields({ homeActionContactTitle: title }),
    [updateHomeFields]
  );
  const handleHomeActionMonobankUpdated = useCallback(
    (title: string) => updateHomeFields({ homeActionMonobankTitle: title }),
    [updateHomeFields]
  );
  const handleHomeActionInterviewsUpdated = useCallback(
    (title: string) => updateHomeFields({ homeActionInterviewsTitle: title }),
    [updateHomeFields]
  );
  const handleHomeRepeatersUpdated = useCallback(
    (nextRepeaters: HomeRepeatersConfig) => updateHomeFields({ homeRepeaters: nextRepeaters }),
    [updateHomeFields]
  );
  const handleShowVisitorCounterUpdated = useCallback(
    (show: boolean) => updateHomeFields({ showVisitorCounter: show }),
    [updateHomeFields]
  );

  const handleAddToCart = useCallback(
    (productId: string) => {
      const prod = useCatalogStore.getState().catalog?.products.find((p) => p.id === productId);
      trackClick(
        `cart_add:${productId}`,
        prod ? `У кошик: «${prod.title}»` : `У кошик: ${productId}`,
        'store'
      );
      addToCartStore(productId);
      setDrawerTab('cart');
      setDrawerOpen(true);
    },
    [addToCartStore, setDrawerOpen, setDrawerTab]
  );

  const handleCheckoutSuccess = useCallback(
    (newlyUnlocked: PurchasedAccess[]) => {
      mergeUnlockedStore(newlyUnlocked);
      clearCartStore();
    },
    [clearCartStore, mergeUnlockedStore]
  );

  const handleProsePurchased = useCallback(
    (unlocked: PurchasedAccess) => {
      mergeUnlockedStore([unlocked]);
    },
    [mergeUnlockedStore]
  );

  const handleRestoreOrders = useCallback(
    (restored: PurchasedAccess[]) => {
      mergeUnlockedStore(restored);
    },
    [mergeUnlockedStore]
  );

  const unlockedMap = useMemo(() => {
    const map: Record<string, PurchasedAccess> = {};
    for (const item of unlockedItems) {
      map[item.productId] = item;
    }
    return map;
  }, [unlockedItems]);

  const cartProducts = useMemo(() => {
    if (!catalog) return [];
    return catalog.products.filter((p) => cartIds.includes(p.id));
  }, [catalog, cartIds]);

  const homeViewData = catalog ?? homeShell;

  const handleOpenLibrary = useCallback(() => {
    setDrawerTab(cartProducts.length > 0 ? 'cart' : 'library');
    setDrawerOpen(true);
  }, [cartProducts.length, setDrawerOpen, setDrawerTab]);

  const handleOpenAuthModalStable = useCallback(() => setAuthModalOpen(true), [setAuthModalOpen]);
  const handleSecretAdminTrigger = useCallback(() => {
    if (!isAdmin) {
      setAuthModalOpen(true);
    }
  }, [isAdmin, setAuthModalOpen]);
  const handleOpenTelegramModal = useCallback(
    () => setTelegramModalOpen(true),
    [setTelegramModalOpen]
  );
  const handleOpenLeaderboardStable = useCallback(() => {
    if (!useAuthStore.getState().guestUser) return;
    setLeaderboardOpen(true);
  }, [setLeaderboardOpen]);
  const handleOpenDrawerFromNav = useCallback(
    (tab?: 'cart' | 'library') => {
      if (tab) setDrawerTab(tab);
      setDrawerOpen(true);
    },
    [setDrawerOpen, setDrawerTab]
  );

  useEffect(() => {
    if (!authSessionChecked || guestUser) return;
    const w =
      typeof window !== 'undefined'
        ? (window as unknown as {
            requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
            cancelIdleCallback?: (id: number) => void;
          })
        : null;
    if (w?.requestIdleCallback) {
      const id = w.requestIdleCallback(
        () => {
          void preloadGoogleAuthBundle().catch(() => {});
        },
        { timeout: 1500 }
      );
      return () => {
        w.cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(() => {
      void preloadGoogleAuthBundle().catch(() => {});
    }, 350);
    return () => window.clearTimeout(timer);
  }, [authSessionChecked, guestUser]);

  return (
    <LazyMotion features={loadMotionFeatures}>
      <MotionConfig reducedMotion="user">
        <div className="min-h-screen w-full flex flex-col hero-pine-bg text-[var(--text-ink)] relative overflow-x-clip transition-colors duration-300">
          {siteTheme === 'aurora' && (
            <Suspense fallback={null}>
              <AuroraThemeBackdrop />
            </Suspense>
          )}
          {guestUser && activeSection === 'poetry' && poetryBackdropStyle && (
            <div
              aria-hidden="true"
              className="fixed inset-0 z-0 pointer-events-none transition-colors duration-700 ease-out"
              style={poetryBackdropStyle}
            />
          )}
          {guestUser && activeSection === 'prose' && proseHomeBackdrop && (
            <div
              aria-hidden="true"
              className="hero-pine-bg fixed inset-0 z-0 pointer-events-none transition-colors duration-300"
            />
          )}
          <AnimatePresence>
            {guestUser && isPoetryImmersed && (
              <Suspense fallback={null}>
                <PoetrySpaceBackdrop
                  key="poetry-space-backdrop"
                  accentColor={poetrySpaceState.accentColor}
                  swipeKey={poetrySpaceState.swipeKey}
                  swipeDirection={poetrySpaceState.swipeDirection}
                />
              </Suspense>
            )}
          </AnimatePresence>
          <main className="w-full flex-1 flex flex-col relative z-10">
            {!guestUser ? (
              !authSessionChecked ? (
                <div
                  className="w-full flex-1 min-h-[100dvh] hero-pine-bg"
                  aria-busy="true"
                  aria-label="Перевірка сесії"
                />
              ) : (
                <div className="w-full flex-1 flex items-center justify-center min-h-[100dvh] px-4">
                  <button
                    type="button"
                    onClick={handleOpenAuthModalStable}
                    aria-label="Увійти в акаунт"
                    className="touch-surface inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 bg-transparent border-0 text-sm sm:text-base font-medium text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream transition-all duration-150 active:scale-[0.97] cursor-pointer"
                  >
                    <LogIn className="w-4 h-4 shrink-0" strokeWidth={1.9} />
                    <span>Увійти</span>
                  </button>
                </div>
              )
            ) : loading && !homeViewData ? (
              <SectionSkeleton section={activeSection} />
            ) : loadError && !homeViewData ? (
              <div className="max-w-6xl w-full mx-auto px-6 py-24 text-center">
                <p className="text-xl text-ink dark:text-cream mb-4">{loadError}</p>
                <button
                  type="button"
                  onClick={fetchCatalog}
                  className="btn-editorial-primary px-5 py-2.5"
                >
                  Спробувати ще раз
                </button>
              </div>
            ) : activeSection === 'home' && homeViewData ? (
              <m.div
                key="home-view"
                variants={HOME_TRANSITION_VARIANTS}
                initial="initial"
                animate="animate"
                className="w-full flex-1 flex flex-col"
              >
                <HeroSection
                  heroLeadText={homeViewData.heroLeadText}
                  authorAboutText={homeViewData.authorAboutText ?? FALLBACK_AUTHOR_ABOUT_TEXT}
                  authorPhotoUrl={homeViewData.authorPhotoUrl ?? FALLBACK_AUTHOR_PHOTO_URL}
                  authorPhotos={
                    homeViewData.authorPhotos && homeViewData.authorPhotos.length > 0
                      ? homeViewData.authorPhotos
                      : [homeViewData.authorPhotoUrl ?? FALLBACK_AUTHOR_PHOTO_URL]
                  }
                  socialLinks={homeViewData.socialLinks ?? FALLBACK_SOCIAL_LINKS}
                  monobankJarUrl={homeViewData.monobankJarUrl ?? ''}
                  monobankModalTitle={
                    homeViewData.monobankModalTitle ?? 'Підтримати через Монобанк'
                  }
                  monobankModalSubtitle={homeViewData.monobankModalSubtitle ?? ''}
                  monobankCardLabel={homeViewData.monobankCardLabel ?? 'Банка Монобанку'}
                  monobankModalText={homeViewData.monobankModalText ?? ''}
                  monobankEmptyText={homeViewData.monobankEmptyText ?? ''}
                  contactEmail={homeViewData.contactEmail ?? ''}
                  interviews={homeViewData.interviews ?? []}
                  homeActionAboutTitle={homeViewData.homeActionAboutTitle ?? 'Про мене'}
                  homeActionContactTitle={homeViewData.homeActionContactTitle ?? 'Зв’язок'}
                  homeActionMonobankTitle={
                    homeViewData.homeActionMonobankTitle ?? 'Підтримати через Монобанк'
                  }
                  homeActionInterviewsTitle={homeViewData.homeActionInterviewsTitle ?? 'Розмови'}
                  onHeroLeadUpdated={handleHeroLeadUpdated}
                  onAuthorAboutUpdated={handleAuthorAboutUpdated}
                  onContactEmailUpdated={handleContactEmailUpdated}
                  onSocialLinksUpdated={handleSocialLinksUpdated}
                  onOpenAuthorStudio={handleOpenAuthorStudio}
                  onOpenAuthModal={handleOpenAuthModalStable}
                  onSecretAdminTrigger={handleSecretAdminTrigger}
                  guestUser={guestUser}
                  getGuestToken={getGuestToken}
                  onUserUpdated={handleGuestUserUpdated}
                  onCatalogUpdated={fetchCatalog}
                  siteFeedbackItems={mySiteFeedback}
                  onSiteFeedbackItemsChange={setMySiteFeedback}
                  unreadFeedbackRepliesCount={unreadFeedbackRepliesCount}
                  onFeedbackRepliesMarkedRead={markFeedbackRepliesRead}
                  isAdmin={isAdmin}
                  getAdminToken={getAdminToken}
                  onOpenLeaderboard={handleOpenLeaderboardStable}
                  onOpenChat={handleOpenChatModal}
                  onLogout={handleLogoutGuest}
                  activeSong={activeSong}
                  songPlaylist={songPlaylist}
                  activePlayingSongId={activeSong?.id ?? null}
                  isPlaying={songIsPlaying}
                  isLoopingSong={isActiveSongLooped}
                  onPlaySong={handlePlaySong}
                  onPause={handlePauseSong}
                  onStopSong={handleStopSong}
                  onToggleLoopSong={handleToggleLoopSong}
                  onToggleSongLike={handleToggleActiveSongLike}
                  onExpandSongsTab={handleExpandSongsTab}
                  renderShowcase={(quickActionsNode) => (
                    <ErrorBoundary
                      variant="section"
                      message="Не вдалося відобразити ретранслятори головної сторінки."
                      resetKeys={[catalog?.poems?.length, catalog?.prose?.length, catalog?.products?.length]}
                    >
                      <HomeShowcaseSection
                        poems={catalog?.poems ?? []}
                        weeklyPoems={catalog?.weeklyPoems ?? []}
                        prose={catalog?.prose ?? []}
                        proseTags={catalog?.proseTags ?? []}
                        blog={catalog?.blog ?? []}
                        products={catalog?.products ?? []}
                        recentFeedback={catalog?.recentFeedback ?? []}
                        homeRepeaters={catalog?.homeRepeaters ?? homeViewData?.homeRepeaters}
                        catalogLoaded={Boolean(catalog)}
                        cartIds={cartIds}
                        unlockedMap={unlockedMap}
                        onNavigateSection={handleNavigate}
                        onOpenPoem={handleOpenPoem}
                        onOpenProse={handleOpenProse}
                        onOpenBlog={handleOpenBlog}
                        onOpenProduct={handleOpenProduct}
                        onAddToCart={handleAddToCart}
                        onOpenLibrary={handleOpenLibrary}
                        quickActionsNode={quickActionsNode}
                      />
                    </ErrorBoundary>
                  )}
                />
              </m.div>
            ) : activeSection === 'songs' ? (
              <m.div
                key="section-songs"
                variants={SECTION_TRANSITION_VARIANTS}
                initial="initial"
                animate="animate"
                className="max-w-5xl w-full mx-auto px-3 sm:px-6 flex flex-col pt-4 sm:pt-5 pb-24 sm:pb-28"
              >
                <div className="flex-1 min-w-0 w-full">
                  <ErrorBoundary
                    variant="section"
                    message="Не вдалося завантажити розділ пісень."
                    resetKeys={[activeSection, guestUser?.uid]}
                  >
                    <Suspense fallback={<SectionSkeleton section="songs" embedded />}>
                      <SongsSection
                        variant="section"
                        onOpenAuthModal={handleOpenAuthModalStable}
                        onCollapse={handleCollapseSongsTab}
                        isAdmin={isAdmin}
                        getAdminToken={getAdminToken}
                        getGuestToken={getGuestToken}
                        activePlayingSongId={activeSong?.id ?? null}
                        isPlaying={songIsPlaying}
                        isLooping={isActiveSongLooped}
                        onPlaySong={handlePlaySong}
                        onPause={handlePauseSong}
                        onToggleLoop={handleToggleLoopSong}
                      />
                    </Suspense>
                  </ErrorBoundary>
                </div>
              </m.div>
            ) : !catalog ? (
              <SectionSkeleton section={activeSection} />
            ) : (
              <m.div
                key={`section-${activeSection}`}
                variants={SECTION_TRANSITION_VARIANTS}
                initial="initial"
                animate="animate"
                className={`max-w-4xl w-full mx-auto px-4 sm:px-6 flex flex-col transition-[padding] duration-[1500ms] ease-out ${
                  isPoetryImmersed ? 'pt-4 pb-8' : 'pt-5 pb-24 sm:pb-28 md:pt-7'
                }`}
              >
                <div className="flex-1 min-w-0 w-full">
                  <ErrorBoundary
                    variant="section"
                    message="Не вдалося завантажити цей розділ."
                    resetKeys={[activeSection, deepLinkItemId]}
                  >
                    <Suspense fallback={<SectionSkeleton section={activeSection} embedded />}>
                    {activeSection === 'poetry' && (
                      <PoetrySection
                        poems={catalog.poems}
                        weeklyPoems={catalog.weeklyPoems ?? []}
                        weeklyCurrentPeriod={catalog.weeklyCurrentPeriod}
                        guestUser={guestUser}
                        getGuestToken={getGuestToken}
                        isAdmin={isAdmin}
                        getAdminToken={getAdminToken}
                        onOpenAuthModal={handleOpenAuthModalStable}
                        onGuestUserUpdated={handleGuestUserUpdated}
                        onPoemUpdated={handlePoemUpdated}
                        onWeeklyPoemDeleted={handleWeeklyPoemDeleted}
                        onPoemViewed={handlePoemViewed}
                        initialPoemId={deepLinkItemId}
                        onActivePoemChange={handleActivePoemChange}
                        onSurfaceStyleChange={setPoetryBackdropStyle}
                        immersionMode={poetryImmersionMode}
                        onToggleImmersionMode={handleTogglePoetryImmersion}
                        onSpaceStateChange={setPoetrySpaceState}
                      />
                    )}

                    {activeSection === 'prose' && (
                      <ProseSection
                        proseList={catalog.prose}
                        weeklyProse={catalog.weeklyProse ?? []}
                        weeklyCurrentPeriod={catalog.weeklyCurrentPeriod}
                        proseTags={catalog.proseTags ?? []}
                        proseAuthDiscountPercent={catalog.proseAuthDiscountPercent ?? 0}
                        proseTelegramDiscountPercent={catalog.proseTelegramDiscountPercent ?? 50}
                        monobankJarUrl={homeViewData?.monobankJarUrl ?? ''}
                        monobankAcquiringEnabled={Boolean(homeViewData?.monobankAcquiringEnabled)}
                        telegramSubscription={telegramSubscription}
                        onOpenTelegramModal={handleOpenTelegramModal}
                        onTelegramInvalidated={handleClearTelegramVerification}
                        unlockedMap={unlockedMap}
                        guestUser={guestUser}
                        getGuestToken={getGuestToken}
                        onOpenAuthModal={handleOpenAuthModalStable}
                        isAdmin={isAdmin}
                        getAdminToken={getAdminToken}
                        onProsePurchased={handleProsePurchased}
                        onProseUpdated={handleProseUpdated}
                        onWeeklyProseDeleted={handleWeeklyProseDeleted}
                        initialProseId={deepLinkItemId}
                        onActiveProseChange={handleActiveProseChange}
                        onHomeBackdropChange={setProseHomeBackdrop}
                      />
                    )}

                    {activeSection === 'blog' && (
                      <BlogSection
                        posts={catalog.blog}
                        onPostViewed={handleBlogViewed}
                        onPostUpdated={handleBlogUpdated}
                        initialPostId={deepLinkItemId}
                        onActivePostChange={handleActivePostChange}
                      />
                    )}

                    {activeSection === 'store' && (
                      <ErrorBoundary
                        variant="section"
                        message="Крамницю тимчасово не вдалося відобразити."
                        resetKeys={[deepLinkItemId, catalog.products.length]}
                      >
                        <StoreSection
                          products={catalog.products}
                          cartIds={cartIds}
                          unlockedMap={unlockedMap}
                          guestUser={guestUser}
                          getGuestToken={getGuestToken}
                          isAdmin={isAdmin}
                          getAdminToken={getAdminToken}
                          onOpenAuthModal={handleOpenAuthModalStable}
                          onAddToCart={handleAddToCart}
                          onOpenLibrary={handleOpenLibrary}
                          onProductUpdated={handleProductUpdated}
                          initialProductId={deepLinkItemId}
                          onActiveProductChange={handleActiveProductChange}
                        />
                      </ErrorBoundary>
                    )}
                    </Suspense>
                  </ErrorBoundary>
                </div>
              </m.div>
            )}
          </main>

          {guestUser && (
            <ErrorBoundary
              variant="inline"
              message="Аудіопрогравач пісень тимчасово недоступний."
              resetKeys={[activeSong?.id]}
            >
              <SongsPlayerEngine
                activeSong={activeSong}
                playlist={songPlaylist}
                isPlaying={songIsPlaying}
                isLooping={isActiveSongLooped}
                hideFloatingBar={
                  activeSection === 'home' &&
                  Boolean(guestUser && homeCommunityHubEnabled && homeSongsMinimized && activeSong)
                }
                onPlaySong={handlePlaySong}
                onPause={handlePauseSong}
                onStop={handleStopSong}
                onToggleLoop={handleToggleLoopSong}
                onLikeToggle={handleToggleActiveSongLike}
              />
            </ErrorBoundary>
          )}

          {(guestUser || authModalOpen) && (
            <Suspense fallback={null}>
              <AppOverlays
                homeViewData={homeViewData}
                uniqueVisitors={uniqueVisitors}
                cartProducts={cartProducts}
                unlockedItems={unlockedItems}
                isPoetryImmersed={isPoetryImmersed}
                getAdminToken={getAdminToken}
                getGuestToken={getGuestToken}
                ensureActiveSession={ensureActiveSession}
                fetchCatalog={fetchCatalog}
                handleAuthenticatedGuest={handleAuthenticatedGuest}
                handleGuestUserUpdated={handleGuestUserUpdated}
                handleForgetRememberedGuest={handleForgetRememberedGuest}
                handleAccountDeleted={() => handleLogoutGuest('forget')}
                handleTelegramVerified={handleTelegramVerified}
                handleClearTelegramVerification={handleClearTelegramVerification}
                handleCheckoutSuccess={handleCheckoutSuccess}
                handleRestoreOrders={handleRestoreOrders}
                handleNavigate={handleNavigate}
                handlePrefetchSection={handlePrefetchSection}
                handleOpenSectionItem={handleOpenSectionItem}
                handleOpenDrawerFromNav={handleOpenDrawerFromNav}
                handleHeroLeadUpdated={handleHeroLeadUpdated}
                handleAuthorAboutUpdated={handleAuthorAboutUpdated}
                handleAuthorPhotoUpdated={handleAuthorPhotoUpdated}
                handleAuthorPhotosUpdated={handleAuthorPhotosUpdated}
                handleSocialLinksUpdated={handleSocialLinksUpdated}
                handleMonobankJarUpdated={handleMonobankJarUpdated}
                handleMonobankModalTextsUpdated={handleMonobankModalTextsUpdated}
                handleContactEmailUpdated={handleContactEmailUpdated}
                handleInterviewsUpdated={handleInterviewsUpdated}
                handleHomeActionAboutUpdated={handleHomeActionAboutUpdated}
                handleHomeActionContactUpdated={handleHomeActionContactUpdated}
                handleHomeActionMonobankUpdated={handleHomeActionMonobankUpdated}
                handleHomeActionInterviewsUpdated={handleHomeActionInterviewsUpdated}
                handleHomeRepeatersUpdated={handleHomeRepeatersUpdated}
                handleShowVisitorCounterUpdated={handleShowVisitorCounterUpdated}
                activePlayingSongId={activeSong?.id ?? null}
                activePlayingSongUrl={activeSong?.soundcloudUrl ?? null}
                isSongPlaying={songIsPlaying}
                onPlaySong={handlePlaySong}
                onPauseSong={handlePauseSong}
              />
            </Suspense>
          )}
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}
