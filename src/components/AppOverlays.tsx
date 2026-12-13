import { AnimatePresence, m } from 'motion/react';
import { lazy, memo, Suspense, useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuthStore } from '../store/useAuthStore.ts';
import { useCartStore } from '../store/useCartStore.ts';
import { useCatalogStore } from '../store/useCatalogStore.ts';
import { retainPwaUpdater } from '../store/usePwaUpdateStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import type {
  ChatMessageAttachment,
  GuestUser,
  HomeMarqueeConfig,
  HomePayload,
  HomeRepeatersConfig,
  InterviewLinkItem,
  PurchasedAccess,
  SectionId,
  SocialLinkItem,
  Song,
  StoreProduct,
  TelegramSubscriptionState,
} from '../types.ts';
import {
  attachmentToPlayableSong,
  buildContinuousSongPlaylist,
  doesChatSongMatchActive,
  ensureCatalogItemReady,
  resolveContinuousSongPlaylist,
  resolveFullSongAttachment,
} from '../utils/chatPlayback.ts';
import { syncExpandActiveSongPlaylist } from '../utils/songsPlayerBridge.ts';
import {
  SEEN_STORE_ACTIVITY_KEY,
  syncUnseenStoreActivity,
} from '../utils/newItemsTracker.ts';
import {
  AuthorStudioModalConnected,
  CartLibraryDrawer,
  GlobalChatModal,
  GuestAuthModal,
  TelegramVerifyModal,
  UserLeaderboardModal,
  UserPublishedWorksModal,
} from './ConnectedSections.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { OfflineIndicator } from './OfflineIndicator.tsx';
import { SiteBottomNav } from './SiteBottomNav.tsx';

const CozySnowfallOverlay = lazy(() =>
  import('./CozySnowfallOverlay.tsx').then((mod) => ({
    default: mod.CozySnowfallOverlay,
  }))
);
const WarmReadingLightOverlay = lazy(() =>
  import('./WarmReadingLightOverlay.tsx').then((mod) => ({
    default: mod.WarmReadingLightOverlay,
  }))
);

const SNOWFALL_STORAGE_KEY = 'dankiv_snowfall_enabled';
const SNOWFALL_EVENT = 'dankiv:snowfall-changed';
const WARM_LIGHT_STORAGE_KEY = 'dankiv_warm_reading_light_enabled';
const WARM_LIGHT_EVENT = 'dankiv:warm-reading-light-changed';

export interface AppOverlaysProps {
  homeViewData: HomePayload | null;
  uniqueVisitors: number;
  cartProducts: StoreProduct[];
  unlockedItems: PurchasedAccess[];
  isPoetryImmersed: boolean;
  getAdminToken: (forceRefresh?: boolean) => Promise<string | null>;
  getGuestToken: (forceRefresh?: boolean) => Promise<string | null>;
  ensureActiveSession?: () => Promise<boolean>;
  fetchCatalog: () => Promise<void>;
  handleAuthenticatedGuest: (
    user: GuestUser,
    options?: { isAdmin?: boolean; sessionToken?: string; requiresGoogleForAdmin?: boolean }
  ) => void;
  handleGuestUserUpdated: (user: GuestUser) => void;
  handleForgetRememberedGuest: () => void;
  handleAccountDeleted?: () => Promise<void> | void;
  handleTelegramVerified: (next: TelegramSubscriptionState) => void;
  handleClearTelegramVerification: () => void;
  handleCheckoutSuccess: (newlyUnlocked: PurchasedAccess[]) => void;
  handleRestoreOrders: (restored: PurchasedAccess[]) => void;
  handleNavigate: (section: SectionId) => void;
  handlePrefetchSection: (section: SectionId) => void;
  handleOpenSectionItem: (section: 'poetry' | 'prose' | 'blog' | 'store', itemId: string) => void;
  handleOpenDrawerFromNav: (tab?: 'cart' | 'library') => void;
  handleHeroLeadUpdated: (nextText: string) => void;
  handleAuthorAboutUpdated: (nextAbout: string) => void;
  handleAuthorPhotoUpdated: (nextPhotoUrl: string) => void;
  handleAuthorPhotosUpdated: (nextPhotos: string[]) => void;
  handleSocialLinksUpdated: (nextLinks: SocialLinkItem[]) => void;
  handleMonobankJarUpdated: (nextUrl: string) => void;
  handleMonobankModalTextsUpdated: (next: {
    monobankModalTitle: string;
    monobankModalSubtitle: string;
    monobankCardLabel: string;
    monobankModalText: string;
    monobankEmptyText: string;
  }) => void;
  handleContactEmailUpdated: (nextEmail: string) => void;
  handleInterviewsUpdated: (nextInterviews: InterviewLinkItem[]) => void;
  handleHomeActionAboutUpdated: (title: string) => void;
  handleHomeActionContactUpdated: (title: string) => void;
  handleHomeActionMonobankUpdated: (title: string) => void;
  handleHomeActionInterviewsUpdated: (title: string) => void;
  handleHomeRepeatersUpdated: (nextRepeaters: HomeRepeatersConfig) => void;
  handleHomeMarqueeUpdated?: (nextMarquee: HomeMarqueeConfig) => void;
  handleShowVisitorCounterUpdated?: (show: boolean) => void;
  activePlayingSongId?: string | null;
  activePlayingSongUrl?: string | null;
  isSongPlaying?: boolean;
  onPlaySong?: (song: Song, playlist: Song[]) => void;
  onPauseSong?: () => void;
}

export const AppOverlays = memo(function AppOverlays({
  homeViewData,
  uniqueVisitors,
  cartProducts,
  unlockedItems,
  isPoetryImmersed,
  getAdminToken,
  getGuestToken,
  ensureActiveSession,
  fetchCatalog,
  handleAuthenticatedGuest,
  handleGuestUserUpdated,
  handleForgetRememberedGuest,
  handleAccountDeleted,
  handleTelegramVerified,
  handleClearTelegramVerification,
  handleCheckoutSuccess,
  handleRestoreOrders,
  handleNavigate,
  handlePrefetchSection,
  handleOpenSectionItem,
  handleOpenDrawerFromNav,
  handleHeroLeadUpdated,
  handleAuthorAboutUpdated,
  handleAuthorPhotoUpdated,
  handleAuthorPhotosUpdated,
  handleSocialLinksUpdated,
  handleMonobankJarUpdated,
  handleMonobankModalTextsUpdated,
  handleContactEmailUpdated,
  handleInterviewsUpdated,
  handleHomeActionAboutUpdated,
  handleHomeActionContactUpdated,
  handleHomeActionMonobankUpdated,
  handleHomeActionInterviewsUpdated,
  handleHomeRepeatersUpdated,
  handleHomeMarqueeUpdated,
  handleShowVisitorCounterUpdated,
  activePlayingSongId = null,
  activePlayingSongUrl = null,
  isSongPlaying = false,
  onPlaySong,
  onPauseSong,
}: AppOverlaysProps) {
  const catalog = useCatalogStore((s) => s.catalog);

  const activeSection = useUiStore((s) => s.activeSection);
  const drawerOpen = useUiStore((s) => s.drawerOpen);
  const drawerTab = useUiStore((s) => s.drawerTab);
  const authorStudioOpen = useUiStore((s) => s.authorStudioOpen);
  const authModalOpen = useUiStore((s) => s.authModalOpen);
  const telegramModalOpen = useUiStore((s) => s.telegramModalOpen);
  const leaderboardOpen = useUiStore((s) => s.leaderboardOpen);
  const chatOpen = useUiStore((s) => s.chatOpen);
  const userWorksTarget = useUiStore((s) => s.userWorksTarget);
  const newSectionCounts = useUiStore((s) => s.newSectionCounts);

  const setActiveSection = useUiStore((s) => s.setActiveSection);
  const setDeepLinkItemId = useUiStore((s) => s.setDeepLinkItemId);
  const setDrawerOpen = useUiStore((s) => s.setDrawerOpen);
  const setDrawerTab = useUiStore((s) => s.setDrawerTab);
  const setAuthorStudioOpen = useUiStore((s) => s.setAuthorStudioOpen);
  const setAuthModalOpen = useUiStore((s) => s.setAuthModalOpen);
  const setTelegramModalOpen = useUiStore((s) => s.setTelegramModalOpen);
  const setLeaderboardOpen = useUiStore((s) => s.setLeaderboardOpen);
  const setChatOpen = useUiStore((s) => s.setChatOpen);
  const setUserWorksTarget = useUiStore((s) => s.setUserWorksTarget);

  const guestUser = useAuthStore((s) => s.guestUser);
  const rememberedGuest = useAuthStore((s) => s.rememberedGuest);
  const isAdmin = useAuthStore((s) => s.isAdmin);
  const requiresGoogleForAdmin = useAuthStore((s) => s.requiresGoogleForAdmin);
  const telegramSubscription = useAuthStore((s) => s.telegramSubscription);
  const guestSessionToken = useAuthStore((s) => s.guestSessionToken);

  const removeFromCartStore = useCartStore((s) => s.removeFromCart);
  const clearDeviceLibraryStore = useCartStore((s) => s.clearDeviceLibrary);
  const [unseenStoreCount, setUnseenStoreCount] = useState(0);
  const [chatMount, setChatMount] = useState<HTMLElement | null>(null);

  useEffect(() => retainPwaUpdater(), []);

  useEffect(() => {
    if (activeSection !== 'home' || !guestUser) {
      setChatMount(null);
      return;
    }

    const findMount = () => {
      const nextMount = document.getElementById('home-inline-chat');
      if (!nextMount) return false;
      setChatMount(nextMount);
      return true;
    };

    if (findMount()) return;
    const observer = new MutationObserver(() => {
      if (findMount()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [activeSection, guestUser?.uid]);

  useEffect(() => {
    const cartIds = cartProducts.map((p) => p.id);
    const unlockedIds = unlockedItems.map((u) => u.productId);
    const isStoreViewed = activeSection === 'store' || drawerOpen;
    setUnseenStoreCount(syncUnseenStoreActivity(cartIds, unlockedIds, isStoreViewed));
  }, [activeSection, cartProducts, drawerOpen, unlockedItems]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== SEEN_STORE_ACTIVITY_KEY) return;
      const cartIds = cartProducts.map((p) => p.id);
      const unlockedIds = unlockedItems.map((u) => u.productId);
      const isStoreViewed = activeSection === 'store' || drawerOpen;
      setUnseenStoreCount(syncUnseenStoreActivity(cartIds, unlockedIds, isStoreViewed));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [activeSection, cartProducts, drawerOpen, unlockedItems]);

  const snowfallEnabled = useUiStore((s) => s.snowfallEnabled);
  const setSnowfallEnabled = useUiStore((s) => s.setSnowfallEnabled);
  const [snowfallLoadedOnce, setSnowfallLoadedOnce] = useState(
    () => snowfallEnabled && !isPoetryImmersed
  );

  useEffect(() => {
    if (snowfallEnabled && !isPoetryImmersed) {
      setSnowfallLoadedOnce(true);
    }
  }, [snowfallEnabled, isPoetryImmersed]);

  useEffect(() => {
    const handleEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ enabled?: boolean }>).detail;
      if (typeof detail?.enabled === 'boolean' && detail.enabled !== useUiStore.getState().snowfallEnabled) {
        setSnowfallEnabled(detail.enabled);
      }
    };
    const handleStorage = (e: StorageEvent) => {
      if (e.key === SNOWFALL_STORAGE_KEY) {
        setSnowfallEnabled(e.newValue !== 'false');
      }
    };
    window.addEventListener(SNOWFALL_EVENT, handleEvent);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(SNOWFALL_EVENT, handleEvent);
      window.removeEventListener('storage', handleStorage);
    };
  }, [setSnowfallEnabled]);

  const [warmReadingLightEnabled, setWarmReadingLightEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem(WARM_LIGHT_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [warmLightLoadedOnce, setWarmLightLoadedOnce] = useState<boolean>(warmReadingLightEnabled);

  useEffect(() => {
    if (warmReadingLightEnabled) {
      setWarmLightLoadedOnce(true);
    }
  }, [warmReadingLightEnabled]);

  useEffect(() => {
    const handleEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ enabled?: boolean }>).detail;
      if (typeof detail?.enabled === 'boolean') {
        setWarmReadingLightEnabled(detail.enabled);
      }
    };
    const handleStorage = (e: StorageEvent) => {
      if (e.key === WARM_LIGHT_STORAGE_KEY) {
        setWarmReadingLightEnabled(e.newValue === 'true');
      }
    };
    window.addEventListener(WARM_LIGHT_EVENT, handleEvent);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(WARM_LIGHT_EVENT, handleEvent);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const handleCloseDrawer = useCallback(() => setDrawerOpen(false), [setDrawerOpen]);
  const handleCloseAuthorStudio = useCallback(() => setAuthorStudioOpen(false), [setAuthorStudioOpen]);
  const handleCloseAuthModal = useCallback(() => setAuthModalOpen(false), [setAuthModalOpen]);
  const handleCloseTelegramModal = useCallback(() => setTelegramModalOpen(false), [setTelegramModalOpen]);
  const handleCloseLeaderboard = useCallback(() => setLeaderboardOpen(false), [setLeaderboardOpen]);
  const handleCloseChat = useCallback(() => setChatOpen(false, true), [setChatOpen]);
  const handleCloseUserWorks = useCallback(() => setUserWorksTarget(null), [setUserWorksTarget]);

  const handleOpenAuthModalStable = useCallback(() => setAuthModalOpen(true), [setAuthModalOpen]);

  const handleOpenProseFromDrawer = useCallback(
    (proseId: string) => {
      handleOpenSectionItem('prose', proseId);
      setDrawerOpen(false);
    },
    [handleOpenSectionItem, setDrawerOpen]
  );

  const handleOpenPoemFromAuth = useCallback(
    (poemId: string) => {
      handleOpenSectionItem('poetry', poemId);
      setAuthModalOpen(false);
    },
    [handleOpenSectionItem, setAuthModalOpen]
  );

  const handleOpenProseFromAuth = useCallback(
    (proseId: string) => {
      handleOpenSectionItem('prose', proseId);
      setAuthModalOpen(false);
    },
    [handleOpenSectionItem, setAuthModalOpen]
  );

  const handleCatalogRefresh = useCallback(() => {
    void fetchCatalog();
  }, [fetchCatalog]);

  const handlePlayChatSongAttachment = useCallback(
    (attachment: ChatMessageAttachment) => {
      if (attachment.type !== 'song') return;
      if (
        isSongPlaying &&
        doesChatSongMatchActive(attachment, activePlayingSongId, activePlayingSongUrl)
      ) {
        onPauseSong?.();
        return;
      }

      const immediateSong = attachmentToPlayableSong(attachment, guestUser?.uid);
      if (immediateSong) {
        const immediatePlaylist = buildContinuousSongPlaylist(immediateSong, guestUser?.uid);
        onPlaySong?.(immediateSong, immediatePlaylist);
        if (immediatePlaylist.length <= 1) {
          void resolveContinuousSongPlaylist(immediateSong, guestUser?.uid).then((expanded) => {
            if (expanded.length > 1) {
              syncExpandActiveSongPlaylist(immediateSong.id, expanded);
            }
          });
        }
        return;
      }

      void resolveFullSongAttachment(attachment, guestUser?.uid).then((resolved) => {
        if (!resolved) return;
        const songItem = attachmentToPlayableSong(resolved, guestUser?.uid);
        if (songItem) {
          const playlist = buildContinuousSongPlaylist(songItem, guestUser?.uid);
          onPlaySong?.(songItem, playlist);
          if (playlist.length <= 1) {
            void resolveContinuousSongPlaylist(songItem, guestUser?.uid).then((expanded) => {
              if (expanded.length > 1) {
                syncExpandActiveSongPlaylist(songItem.id, expanded);
              }
            });
          }
        }
      });
    },
    [
      activePlayingSongId,
      activePlayingSongUrl,
      guestUser?.uid,
      isSongPlaying,
      onPauseSong,
      onPlaySong,
    ]
  );

  const handleOpenChatAttachment = useCallback(
    (attachment: ChatMessageAttachment) => {
      if ((attachment.type as string) === 'radio') {
        return;
      }
      setChatOpen(false);
      if (attachment.type === 'song') {
        const navigateToSong = (resolved: ChatMessageAttachment) => {
          const uiState = useUiStore.getState();
          const targetTab = resolved.collectionId ? 'collections' : 'all';
          uiState.setSongsWindowTab(targetTab);
          uiState.setSongsFocusTarget({
            songId: resolved.id,
            soundcloudUrl: resolved.soundcloudUrl || resolved.embedTargetUrl,
            collectionId: resolved.collectionId,
            tab: targetTab,
            nonce: Date.now(),
          });
          handleNavigate('songs');
        };

        if (attachment.soundcloudUrl || attachment.embedTargetUrl) {
          navigateToSong(attachment);
          return;
        }

        void resolveFullSongAttachment(attachment, guestUser?.uid).then((resolved) => {
          if (resolved) {
            navigateToSong(resolved);
          } else {
            useUiStore.getState().setSongsWindowTab('all');
            handleNavigate('songs');
          }
        });
        return;
      }
      if (attachment.type === 'song_collection') {
        useUiStore.getState().setSongsWindowTab('collections');
        handleNavigate('songs');
        return;
      }
      if (attachment.type === 'poem') {
        void ensureCatalogItemReady('poem', attachment.id);
        handleOpenSectionItem('poetry', attachment.id);
      } else if (attachment.type === 'prose') {
        void ensureCatalogItemReady('prose', attachment.id);
        handleOpenSectionItem('prose', attachment.id);
      } else if (attachment.type === 'product') {
        void ensureCatalogItemReady('product', attachment.id);
        handleOpenSectionItem('store', attachment.id);
      } else if (attachment.type === 'blog') {
        void ensureCatalogItemReady('blog', attachment.id);
        handleOpenSectionItem('blog', attachment.id);
      }
    },
    [guestUser?.uid, handleNavigate, handleOpenSectionItem, setChatOpen]
  );

  const chatContent = activeSection === 'home' && chatOpen && Boolean(guestUser) ? (
    <ErrorBoundary
      variant="modal"
      message="Чат тимчасово недоступний."
      onCloseModal={handleCloseChat}
      resetKeys={[chatOpen, guestUser?.uid]}
    >
      <Suspense fallback={null}>
        <GlobalChatModal
          isOpen={chatOpen && Boolean(guestUser)}
          inline={Boolean(chatMount)}
          onClose={handleCloseChat}
          guestUser={guestUser}
          isAdmin={isAdmin}
          getGuestToken={getGuestToken}
          getAdminToken={getAdminToken}
          onOpenAuthModal={handleOpenAuthModalStable}
          onGuestUserUpdated={handleGuestUserUpdated}
          onOpenAttachment={handleOpenChatAttachment}
          onPlaySongAttachment={handlePlayChatSongAttachment}
          activePlayingSongId={activePlayingSongId}
          activePlayingSongUrl={activePlayingSongUrl}
          isSongPlaying={isSongPlaying}
        />
      </Suspense>
    </ErrorBoundary>
  ) : null;

  return (
    <>
      {snowfallLoadedOnce && (
        <Suspense fallback={null}>
          <CozySnowfallOverlay active={snowfallEnabled && !isPoetryImmersed} />
        </Suspense>
      )}
      {warmLightLoadedOnce && (
        <Suspense fallback={null}>
          <WarmReadingLightOverlay active={warmReadingLightEnabled} />
        </Suspense>
      )}
      {drawerOpen && (
        <Suspense fallback={null}>
          <CartLibraryDrawer
            isOpen={drawerOpen}
            activeTab={drawerTab}
            onTabChange={setDrawerTab}
            onClose={handleCloseDrawer}
            cartProducts={cartProducts}
            onRemoveFromCart={removeFromCartStore}
            onCheckoutSuccess={handleCheckoutSuccess}
            unlockedItems={unlockedItems}
            guestUser={guestUser}
            getGuestToken={getGuestToken}
            monobankJarUrl={homeViewData?.monobankJarUrl ?? ''}
            monobankAcquiringEnabled={Boolean(homeViewData?.monobankAcquiringEnabled)}
            onOpenAuthModal={handleOpenAuthModalStable}
            onRestoreOrders={handleRestoreOrders}
            onClearDeviceLibrary={clearDeviceLibraryStore}
            onOpenProse={handleOpenProseFromDrawer}
          />
        </Suspense>
      )}

      {authorStudioOpen && isAdmin && (
        <Suspense fallback={null}>
          <AuthorStudioModalConnected
            isOpen={authorStudioOpen && isAdmin}
            isAdmin={isAdmin}
            getAdminToken={getAdminToken}
            onClose={handleCloseAuthorStudio}
            onCatalogUpdated={fetchCatalog}
            homeViewData={homeViewData}
            uniqueVisitors={uniqueVisitors}
            onHeroLeadUpdated={handleHeroLeadUpdated}
            onAuthorAboutUpdated={handleAuthorAboutUpdated}
            onAuthorPhotoUpdated={handleAuthorPhotoUpdated}
            onAuthorPhotosUpdated={handleAuthorPhotosUpdated}
            onSocialLinksUpdated={handleSocialLinksUpdated}
            onMonobankJarUpdated={handleMonobankJarUpdated}
            onMonobankModalTextsUpdated={handleMonobankModalTextsUpdated}
            onContactEmailUpdated={handleContactEmailUpdated}
            onInterviewsUpdated={handleInterviewsUpdated}
            onHomeActionAboutUpdated={handleHomeActionAboutUpdated}
            onHomeActionContactUpdated={handleHomeActionContactUpdated}
            onHomeActionMonobankUpdated={handleHomeActionMonobankUpdated}
            onHomeActionInterviewsUpdated={handleHomeActionInterviewsUpdated}
            onHomeRepeatersUpdated={handleHomeRepeatersUpdated}
            onHomeMarqueeUpdated={handleHomeMarqueeUpdated}
            onShowVisitorCounterUpdated={handleShowVisitorCounterUpdated}
          />
        </Suspense>
      )}

      {authModalOpen && (
        <Suspense fallback={null}>
          <GuestAuthModal
            isOpen={authModalOpen}
            onClose={handleCloseAuthModal}
            guestUser={guestUser}
            rememberedGuest={rememberedGuest}
            isAdmin={isAdmin}
            requiresGoogleForAdmin={requiresGoogleForAdmin}
            getGuestToken={getGuestToken}
            onEnsureSession={ensureActiveSession}
            onAuthenticated={handleAuthenticatedGuest}
            onForgetRemembered={handleForgetRememberedGuest}
            onAccountDeleted={handleAccountDeleted}
            poems={catalog?.poems ?? []}
            proseList={catalog?.prose ?? []}
            unlockedItems={unlockedItems}
            onPurchasedAccessMerged={handleRestoreOrders}
            onOpenPoem={handleOpenPoemFromAuth}
            onOpenProse={handleOpenProseFromAuth}
            onCatalogUpdated={handleCatalogRefresh}
          />
        </Suspense>
      )}

      {telegramModalOpen && (
        <Suspense fallback={null}>
          <TelegramVerifyModal
            isOpen={telegramModalOpen}
            onClose={handleCloseTelegramModal}
            discountPercent={
              catalog?.proseTelegramDiscountPercent ??
              homeViewData?.proseTelegramDiscountPercent ??
              50
            }
            subscription={telegramSubscription}
            onVerified={handleTelegramVerified}
            onClearVerification={handleClearTelegramVerification}
          />
        </Suspense>
      )}

      {/* User Leaderboard Modal */}
      {leaderboardOpen && Boolean(guestUser) && (
        <Suspense fallback={null}>
          <UserLeaderboardModal
            isOpen={leaderboardOpen && Boolean(guestUser)}
            onClose={handleCloseLeaderboard}
            guestUser={guestUser}
            isAdmin={isAdmin}
            getAdminToken={getAdminToken}
            getGuestToken={getGuestToken}
            authToken={guestSessionToken}
          />
        </Suspense>
      )}

      {/* Chat expands below home news and collapses back to its header icon. */}
      {chatContent && chatMount ? createPortal(chatContent, chatMount) : null}

      {/* User Published Works Modal (from chat user click) */}
      {userWorksTarget && (
        <Suspense fallback={null}>
          <UserPublishedWorksModal
            targetUser={userWorksTarget}
            onClose={handleCloseUserWorks}
            guestUser={guestUser}
            isAdmin={isAdmin}
            getGuestToken={getGuestToken}
            getAdminToken={getAdminToken}
            onOpenAuthModal={handleOpenAuthModalStable}
            onOpenSectionItem={(section, itemId) => {
              setChatOpen(false);
              handleOpenSectionItem(section, itemId);
            }}
          />
        </Suspense>
      )}

      <AnimatePresence>
        {!isPoetryImmersed && (
          <m.div
            key="offline-indicator-fade"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: 0.45 } }}
            exit={{
              opacity: 0,
              pointerEvents: 'none',
              transition: { duration: 1.4, ease: [0.22, 1, 0.36, 1] },
            }}
          >
            <OfflineIndicator />
          </m.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {!isPoetryImmersed && (
          <m.div
            key="site-bottom-nav-fade"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: 0.55, ease: [0.22, 1, 0.36, 1] } }}
            exit={{
              opacity: 0,
              pointerEvents: 'none',
              transition: { duration: 1.5, ease: [0.22, 1, 0.36, 1] },
            }}
            className="relative z-40"
          >
            <SiteBottomNav
              activeSection={activeSection}
              onNavigate={handleNavigate}
              onPrefetchSection={handlePrefetchSection}
              cartCount={cartProducts.length}
              unlockedCount={unlockedItems.length}
              unseenStoreCount={unseenStoreCount}
              newCounts={newSectionCounts}
              onOpenDrawer={handleOpenDrawerFromNav}
            />
          </m.div>
        )}
      </AnimatePresence>

    </>
  );
});
