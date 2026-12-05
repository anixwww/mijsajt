import {
  Headphones,
  Heart,
  LayoutDashboard,
  LogIn,
  Menu,
  MessageSquare,
  Pause,
  Play,
  Repeat,
  Repeat1,
  SkipBack,
  SkipForward,
  X,
} from 'lucide-react';
import { m } from 'motion/react';
import {
  lazy,
  memo,
  Suspense,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  FeedbackRecord,
  GuestUser,
  InterviewLinkItem,
  Song,
  SocialLinkItem,
} from '../types.ts';
import { trackClick } from '../utils/analytics.ts';
import { triggerHapticFeedback } from '../utils/haptics.ts';
import { useAuthStore } from '../store/useAuthStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import { EditorialImage } from './EditorialImage.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import type { HeroModalKind } from './HeroActionModals.tsx';
import { SignatureLogo } from './SignatureLogo.tsx';
import { SongsWindow } from './SongsWindow.tsx';

const TopUtilityDropdown = lazy(() =>
  import('./TopUtilityDropdown.tsx').then((mod) => ({ default: mod.TopUtilityDropdown }))
);
const HeroGalleryCarousel = lazy(() =>
  import('./HeroGalleryCarousel.tsx').then((mod) => ({ default: mod.HeroGalleryCarousel }))
);
const HeroActionModals = lazy(() =>
  import('./HeroActionModals.tsx').then((mod) => ({ default: mod.HeroActionModals }))
);
const HeroCommunityHub = lazy(() =>
  import('./HeroCommunityHub.tsx').then((mod) => ({ default: mod.HeroCommunityHub }))
);

interface HeroSectionProps {
  heroLeadText: string;
  authorAboutText: string;
  authorPhotoUrl: string;
  authorPhotos?: string[];
  socialLinks: SocialLinkItem[];
  monobankJarUrl?: string;
  monobankModalTitle?: string;
  monobankModalSubtitle?: string;
  monobankCardLabel?: string;
  monobankModalText?: string;
  monobankEmptyText?: string;
  contactEmail?: string;
  interviews?: InterviewLinkItem[];
  homeActionAboutTitle?: string;
  homeActionContactTitle?: string;
  homeActionMonobankTitle?: string;
  homeActionInterviewsTitle?: string;
  onHeroLeadUpdated: (nextText: string) => void;
  onAuthorAboutUpdated: (nextAbout: string) => void;
  onContactEmailUpdated?: (nextEmail: string) => void;
  onSocialLinksUpdated?: (nextLinks: SocialLinkItem[]) => void;
  onOpenAuthorStudio: () => void;
  onOpenAuthModal: () => void;
  onSecretAdminTrigger: () => void;
  guestUser: GuestUser | null;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onUserUpdated?: (user: GuestUser) => void;
  onCatalogUpdated?: () => void;
  siteFeedbackItems?: FeedbackRecord[];
  onSiteFeedbackItemsChange?: (items: FeedbackRecord[]) => void;
  unreadFeedbackRepliesCount?: number;
  onFeedbackRepliesMarkedRead?: () => void;
  isAdmin: boolean;
  getAdminToken: () => Promise<string | null>;
  showcaseNode?: ReactNode;
  renderShowcase?: (quickActionsNode: ReactNode) => ReactNode;
  onOpenLeaderboard: () => void;
  onOpenChat: () => void;
  onLogout?: (mode?: 'lock' | 'forget') => Promise<void> | void;
  activeSong?: Song | null;
  songPlaylist?: Song[];
  activePlayingSongId?: string | null;
  isPlaying?: boolean;
  isLoopingSong?: boolean;
  onPlaySong?: (song: Song, playlist: Song[]) => void;
  onPause?: () => void;
  onStopSong?: () => void;
  onToggleLoopSong?: (songId?: string) => void;
  onToggleSongLike?: (song: Song) => void;
  onExpandSongsTab?: () => void;
}

function HomeActionIcon({ kind }: { kind: HeroModalKind }) {
  return (
    <span className="w-8 h-8 inline-flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-110">
      {kind === 'about' && (
        <svg
          viewBox="0 0 24 24"
          className="w-5 h-5"
          fill="none"
          stroke="#7DD3FC"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2.25 12s3.75-6.25 9.75-6.25S21.75 12 21.75 12s-3.75 6.25-9.75 6.25S2.25 12 2.25 12Z" />
          <circle cx="12" cy="12" r="3.2" />
          <circle cx="12" cy="12" r="1.05" />
        </svg>
      )}

      {kind === 'contact' && (
        <svg
          viewBox="0 0 24 24"
          className="w-5 h-5"
          fill="none"
          stroke="#67E8F9"
          strokeWidth={1.85}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm0 0v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.15 6.84" />
        </svg>
      )}

      {kind === 'monobank' && (
        <svg
          viewBox="0 0 24 24"
          className="w-5 h-5"
          fill="none"
          stroke="#FDA4AF"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 20.1s-7.25-4.55-7.25-10.1a4.35 4.35 0 0 1 7.25-3.22A4.35 4.35 0 0 1 19.25 10c0 5.55-7.25 10.1-7.25 10.1Z" />
          <path d="M8.4 9.75a1.9 1.9 0 0 1 1.7-1.4" strokeOpacity={0.75} />
        </svg>
      )}

      {kind === 'interviews' && (
        <svg
          viewBox="0 0 24 24"
          className="w-5 h-5"
          fill="none"
          stroke="#FDE68A"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3.2 17.2 9.8 11.4C11 8.5 13 5.2 16 5.2c1.7 0 3 1.1 3.3 2.4l2.1.7-2 1.2c-.2 3.9-3 6.9-7.2 7.1l-6 1.2-3-.6Z" />
          <path d="M9.6 13.7c1.9 0 4.1-1.2 5.2-3.1" strokeOpacity={0.85} />
          <path d="M11.6 16.6v3M14.4 16.2v3.4" strokeOpacity={0.85} />
        </svg>
      )}
    </span>
  );
}

export const HeroSection = memo(function HeroSection({
  heroLeadText: _heroLeadText,
  authorAboutText,
  authorPhotoUrl,
  authorPhotos = [],
  socialLinks,
  monobankJarUrl = '',
  monobankModalTitle: _monobankModalTitle = 'Підтримати через Монобанк',
  monobankModalSubtitle: _monobankModalSubtitle = '',
  monobankCardLabel: _monobankCardLabel = 'Банка Монобанку',
  monobankModalText: _monobankModalText = '',
  monobankEmptyText = '',
  contactEmail = '',
  interviews = [],
  homeActionAboutTitle = 'Про мене',
  homeActionContactTitle = 'Зв’язок',
  homeActionMonobankTitle = 'Підтримати',
  homeActionInterviewsTitle = 'Розмови',
  onHeroLeadUpdated: _onHeroLeadUpdated,
  onAuthorAboutUpdated,
  onContactEmailUpdated,
  onSocialLinksUpdated,
  onOpenAuthorStudio,
  onOpenAuthModal,
  onSecretAdminTrigger,
  guestUser,
  getGuestToken,
  onUserUpdated,
  onCatalogUpdated,
  siteFeedbackItems,
  onSiteFeedbackItemsChange,
  unreadFeedbackRepliesCount = 0,
  onFeedbackRepliesMarkedRead,
  isAdmin,
  getAdminToken,
  showcaseNode,
  renderShowcase,
  onOpenLeaderboard,
  onOpenChat,
  onLogout,
  activeSong = null,
  songPlaylist = [],
  activePlayingSongId = null,
  isPlaying = false,
  isLoopingSong = false,
  onPlaySong,
  onPause,
  onStopSong,
  onToggleLoopSong,
  onToggleSongLike,
  onExpandSongsTab,
}: HeroSectionProps) {
  const [activeModal, setActiveModal] = useState<HeroModalKind | null>(null);
  const [pendingMenuOpen, setPendingMenuOpen] = useState(false);
  const [failedPhotoUrls, setFailedPhotoUrls] = useState<Record<string, true>>({});
  const homeCommunityHubEnabled = useUiStore((s) => s.homeCommunityHubEnabled);
  const authSessionChecked = useAuthStore((s) => s.authSessionChecked);
  const heroChatMinimized = useUiStore((s) => s.heroChatMinimized);
  const toggleHeroChatMinimized = useUiStore((s) => s.toggleHeroChatMinimized);
  const heroChatUnreadPing = useUiStore((s) => s.heroChatUnreadPing);
  const homeSongsMinimized = useUiStore((s) => s.homeSongsMinimized);
  const toggleHomeSongsMinimized = useUiStore((s) => s.toggleHomeSongsMinimized);

  const handleExpandMinimizedChat = () => {
    triggerHapticFeedback(10);
    if (guestUser?.uid) {
      try {
        localStorage.setItem(
          `dankiv_last_read_chat_reply:${guestUser.uid}`,
          Date.now().toString()
        );
      } catch {
        // Ignore storage error
      }
    }
    useAuthStore.getState().setHasUnreadReply(false);
    useAuthStore.getState().setUnreadChatMentionsCount(0);
    toggleHeroChatMinimized();
  };

  const handleExpandMinimizedSongs = () => {
    triggerHapticFeedback(10);
    if (onExpandSongsTab) {
      onExpandSongsTab();
    } else {
      toggleHomeSongsMinimized();
    }
  };

  const galleryPhotos = useMemo(() => {
    const raw = (authorPhotos && authorPhotos.length > 0 ? authorPhotos : [authorPhotoUrl])
      .map((url) => (typeof url === 'string' ? url.trim() : ''))
      .filter(Boolean);
    const unique = Array.from(new Set(raw)).filter((url) => !failedPhotoUrls[url]);
    if (unique.length > 0) return unique;
    const fallbackPortrait = '/src/assets/images/author_portrait_desk_1795025673568.webp';
    if (!failedPhotoUrls[authorPhotoUrl] && authorPhotoUrl) return [authorPhotoUrl];
    return [fallbackPortrait];
  }, [authorPhotos, authorPhotoUrl, failedPhotoUrls]);

  const handleMarkPhotoFailed = (url: string) => {
    if (!url || url.startsWith('/src/assets/')) return;
    setFailedPhotoUrls((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
  };

  const tapCounterRef = useRef<{ count: number; lastTap: number }>({ count: 0, lastTap: 0 });

  const handleColophonTap = () => {
    const now = Date.now();
    if (now - tapCounterRef.current.lastTap > 1200) {
      tapCounterRef.current = { count: 1, lastTap: now };
    } else {
      tapCounterRef.current = { count: tapCounterRef.current.count + 1, lastTap: now };
    }
    if (tapCounterRef.current.count >= 3) {
      tapCounterRef.current = { count: 0, lastTap: 0 };
      if (!isAdmin) {
        onSecretAdminTrigger();
      }
    }
  };

  const handleOpenModal = (modal: HeroModalKind) => {
    trackClick(`home_action:${modal}`, `Головна: ${modal}`, 'action');
    setActiveModal(modal);
  };

  const primaryPhoto = galleryPhotos[0] || authorPhotoUrl;
  const firstPhotoElement = (
    <div className="relative w-full h-full">
      <EditorialImage
        src={primaryPhoto}
        alt={`Андрій Даньків — фото автора${galleryPhotos.length > 1 ? ` (1 з ${galleryPhotos.length})` : ''}`}
        titleFallback="Андрій Даньків"
        priority
        transparentBg
        width={1200}
        height={800}
        aspectClassName="w-full h-full"
        className="w-full h-full"
        onImageError={() => handleMarkPhotoFailed(primaryPhoto)}
      />
    </div>
  );

  const utilityDropdownFallback = (
    <div className="relative flex flex-col items-end gap-2">
      <div className="flex items-center gap-1 sm:gap-1.5">
        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              trackClick('header:admin_studio', 'Кнопка адмін-панелі', 'action');
              onOpenAuthorStudio();
            }}
            aria-label="Адмін-панель (керування контентом і статистика)"
            title="Адмін-панель"
            className="relative touch-surface inline-flex items-center justify-center w-9 h-9 sm:w-10 sm:h-10 rounded-xl text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-ink/[0.06] dark:hover:bg-white/10 transition-colors duration-150 cursor-pointer shrink-0"
          >
            <LayoutDashboard className="w-[18px] h-[18px]" strokeWidth={1.9} />
          </button>
        )}
        <button
          type="button"
          onClick={() => setPendingMenuOpen((prev) => !prev)}
          aria-haspopup="menu"
          aria-expanded={pendingMenuOpen}
          aria-label="Відкрити меню налаштувань"
          className="relative touch-surface inline-flex items-center justify-center w-9 h-9 sm:w-10 sm:h-10 rounded-xl transition-colors duration-150 shrink-0 cursor-pointer text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-ink/[0.06] dark:hover:bg-white/10"
        >
          <Menu className="w-[18px] h-[18px]" strokeWidth={1.9} />
          {unreadFeedbackRepliesCount > 0 && (
            <span
              aria-hidden="true"
              className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-emerald-500 ring-[1.5px] ring-paper dark:ring-night"
            />
          )}
        </button>
      </div>
    </div>
  );

  return (
    <section
      className="hero-pine-bg w-full relative flex-1 flex flex-col justify-between overflow-hidden text-pine-night dark:text-cream transition-colors duration-200"
    >
      {/* Top Utility Strip with Auth Button or Minimized Logo (left) and Settings Burger Menu (right) */}
      <header className="relative z-20 w-full max-w-5xl mx-auto px-3 sm:px-6 pt-4 sm:pt-5 flex flex-col items-end gap-2">
        <div
          className={`w-full flex items-center ${
            !guestUser || homeCommunityHubEnabled ? 'justify-between' : 'justify-end'
          } gap-2 sm:gap-3 min-w-0`}
        >
          {!guestUser ? (
            authSessionChecked ? (
              <div
                className="inline-flex shrink-0 items-center p-1 bg-paper-sand dark:bg-night-card rounded-xl gap-1 min-w-0"
                role="group"
                aria-label="Акаунт гостя"
              >
                <button
                  type="button"
                  onClick={onOpenAuthModal}
                  aria-label="Увійти в акаунт гостя"
                  title="Увійти через Google або 6-значний ПІН-код"
                  className="touch-surface inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-[40px] px-2.5 sm:px-3.5 py-1.5 sm:py-2 text-xs rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer font-medium text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream"
                >
                  <LogIn className="w-3.5 h-3.5 shrink-0" strokeWidth={1.85} />
                  <span>Увійти</span>
                </button>
              </div>
            ) : (
              <div aria-hidden="true" />
            )
          ) : (
            homeCommunityHubEnabled && (
              <div className="min-w-0 flex-1 flex flex-wrap items-center gap-x-2 gap-y-1.5 sm:gap-2.5">
                <m.h1
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
                  className="shrink-0 min-w-0 flex items-center origin-left"
                >
                  <button
                    type="button"
                    onClick={handleColophonTap}
                    aria-label="Андрій Даньків"
                    className="inline-flex items-center py-0.5 rounded-lg focus-visible:outline-2 focus-visible:outline-pine dark:focus-visible:outline-cream cursor-default select-none"
                  >
                    <span className="sr-only">Андрій Даньків</span>
                    <SignatureLogo compact />
                  </button>
                </m.h1>

                {(heroChatMinimized || homeSongsMinimized) && (
                  <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 flex-wrap">
                    {heroChatMinimized && (
                      <button
                        type="button"
                        onClick={handleExpandMinimizedChat}
                        aria-expanded={false}
                        aria-label={
                          heroChatUnreadPing
                            ? 'Розгорнути чат — є нове згадування'
                            : 'Розгорнути чат'
                        }
                        title={
                          heroChatUnreadPing
                            ? 'Розгорнути чат · Вас згадали в чаті'
                            : 'Розгорнути чат'
                        }
                        className="relative touch-surface inline-flex items-center justify-center w-9 h-9 sm:w-10 sm:h-10 rounded-xl text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-ink/[0.06] dark:hover:bg-white/10 transition-colors duration-150 cursor-pointer shrink-0"
                      >
                        <MessageSquare className="w-[18px] h-[18px]" strokeWidth={1.9} />
                        {heroChatUnreadPing && (
                          <span
                            aria-hidden="true"
                            className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-emerald-500 ring-[1.5px] ring-paper dark:ring-night"
                          />
                        )}
                      </button>
                    )}

                    {homeSongsMinimized && (() => {
                      const effectivePlaylist =
                        songPlaylist.length > 0
                          ? songPlaylist
                          : activeSong
                            ? [activeSong]
                            : [];
                      const activeSongIdx = activeSong
                        ? effectivePlaylist.findIndex(
                            (item) =>
                              item.id === activeSong.id ||
                              (Boolean(activeSong.soundcloudUrl) &&
                                item.soundcloudUrl === activeSong.soundcloudUrl)
                          )
                        : -1;
                      const canStepSong = effectivePlaylist.length > 1 && activeSongIdx >= 0;

                      return (
                        <div className="inline-flex items-center gap-1 sm:gap-1.5 min-w-0">
                          <button
                            type="button"
                            onClick={handleExpandMinimizedSongs}
                            aria-expanded={false}
                            aria-label="Відкрити розділ пісень"
                            title={activeSong ? `Пісні · ${activeSong.title}` : 'Пісні'}
                            className={`relative touch-surface inline-flex items-center justify-center p-0.5 transition-colors duration-150 cursor-pointer shrink-0 bg-transparent border-0 ${
                              activeSong && isPlaying
                                ? 'text-emerald-600 dark:text-emerald-400 hover:text-emerald-500 dark:hover:text-emerald-300'
                                : 'text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                            }`}
                          >
                            <Headphones className="w-[18px] h-[18px]" strokeWidth={1.9} />
                          </button>

                          {activeSong && (
                            <div
                              role="group"
                              aria-label={`Мініплеєр: ${activeSong.title}`}
                              className="inline-flex items-center gap-0.5 rounded-xl bg-ink/[0.05] dark:bg-white/[0.06] border border-ink/10 dark:border-white/10 px-1 py-0.5 shrink-0"
                            >
                              <button
                                type="button"
                                disabled={!canStepSong}
                                onClick={() => {
                                  if (!canStepSong) return;
                                  triggerHapticFeedback(10);
                                  const prevIdx =
                                    (activeSongIdx - 1 + effectivePlaylist.length) %
                                    effectivePlaylist.length;
                                  onPlaySong?.(effectivePlaylist[prevIdx], effectivePlaylist);
                                }}
                                aria-label="Попередня пісня"
                                title="Попередня пісня"
                                className="w-6 h-6 sm:w-7 sm:h-7 rounded-lg inline-flex items-center justify-center text-ink-muted dark:text-parchment/80 hover:text-ink dark:hover:text-white disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
                              >
                                <SkipBack className="w-3.5 h-3.5" />
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  triggerHapticFeedback(10);
                                  if (isPlaying) {
                                    onPause?.();
                                  } else {
                                    onPlaySong?.(activeSong, effectivePlaylist);
                                  }
                                }}
                                aria-pressed={isPlaying}
                                aria-label={isPlaying ? 'Пауза' : 'Старт'}
                                title={`${isPlaying ? 'Пауза' : 'Старт'} · ${activeSong.title} — ${activeSong.artist}`}
                                className={`w-6 h-6 sm:w-7 sm:h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                                  isPlaying
                                    ? 'text-emerald-600 dark:text-emerald-400 hover:text-emerald-500 dark:hover:text-emerald-300'
                                    : 'text-ink dark:text-cream hover:text-emerald-600 dark:hover:text-emerald-300'
                                }`}
                              >
                                {isPlaying ? (
                                  <Pause className="w-3.5 h-3.5 fill-current" />
                                ) : (
                                  <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                                )}
                              </button>

                              <button
                                type="button"
                                disabled={!canStepSong}
                                onClick={() => {
                                  if (!canStepSong) return;
                                  triggerHapticFeedback(10);
                                  const nextIdx =
                                    (activeSongIdx + 1) % effectivePlaylist.length;
                                  onPlaySong?.(effectivePlaylist[nextIdx], effectivePlaylist);
                                }}
                                aria-label="Наступна пісня"
                                title="Наступна пісня"
                                className="w-6 h-6 sm:w-7 sm:h-7 rounded-lg inline-flex items-center justify-center text-ink-muted dark:text-parchment/80 hover:text-ink dark:hover:text-white disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
                              >
                                <SkipForward className="w-3.5 h-3.5" />
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  triggerHapticFeedback(8);
                                  onToggleLoopSong?.(activeSong.id);
                                }}
                                aria-pressed={isLoopingSong}
                                aria-label={
                                  isLoopingSong ? 'Вимкнути зациклення' : 'Зациклити пісню'
                                }
                                title={
                                  isLoopingSong ? 'Зациклення увімкнено' : 'Зациклити пісню'
                                }
                                className={`w-6 h-6 sm:w-7 sm:h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                                  isLoopingSong
                                    ? 'text-amber-600 dark:text-amber-300 hover:text-amber-500'
                                    : 'text-ink-muted dark:text-parchment/80 hover:text-ink dark:hover:text-white'
                                }`}
                              >
                                {isLoopingSong ? (
                                  <Repeat1 className="w-3.5 h-3.5" />
                                ) : (
                                  <Repeat className="w-3.5 h-3.5" />
                                )}
                              </button>

                              {onToggleSongLike && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    triggerHapticFeedback(12);
                                    onToggleSongLike(activeSong);
                                  }}
                                  aria-pressed={Boolean(activeSong.likedByMe)}
                                  aria-label={
                                    activeSong.likedByMe
                                      ? 'Прибрати з Вподобано'
                                      : 'Вподобати пісню'
                                  }
                                  title={
                                    activeSong.likedByMe ? 'Вподобано' : 'Вподобати пісню'
                                  }
                                  className={`w-6 h-6 sm:w-7 sm:h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                                    activeSong.likedByMe
                                      ? 'text-rose-500 hover:text-rose-400'
                                      : 'text-ink-muted dark:text-parchment/80 hover:text-rose-500 dark:hover:text-rose-400'
                                  }`}
                                >
                                  <Heart
                                    className={`w-3.5 h-3.5 ${
                                      activeSong.likedByMe ? 'fill-current' : ''
                                    }`}
                                  />
                                </button>
                              )}

                              {onStopSong && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    triggerHapticFeedback(8);
                                    onStopSong();
                                  }}
                                  aria-label="Закрити мініплеєр"
                                  title="Зупинити"
                                  className="w-5 h-6 sm:w-6 sm:h-7 rounded-lg inline-flex items-center justify-center text-ink-muted/65 dark:text-parchment/60 hover:text-ink dark:hover:text-white transition-colors cursor-pointer shrink-0"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            )
          )}

          <Suspense fallback={utilityDropdownFallback}>
            <TopUtilityDropdown
              guestUser={guestUser}
              getGuestToken={getGuestToken}
              onUserUpdated={onUserUpdated}
              onCatalogUpdated={onCatalogUpdated}
              siteFeedbackItems={siteFeedbackItems}
              onSiteFeedbackItemsChange={onSiteFeedbackItemsChange}
              unreadFeedbackRepliesCount={unreadFeedbackRepliesCount}
              isAdmin={isAdmin}
              getAdminToken={getAdminToken}
              onFeedbackRepliesMarkedRead={onFeedbackRepliesMarkedRead}
              onOpenAuthorStudio={onOpenAuthorStudio}
              initialMenuOpen={pendingMenuOpen}
              onOpenAuthModal={onOpenAuthModal}
              onLogout={onLogout}
            />
          </Suspense>
        </div>
      </header>

      {guestUser && homeCommunityHubEnabled ? (
        <ErrorBoundary
          variant="section"
          message="Чат спільноти тимчасово недоступний."
          resetKeys={[guestUser.uid, homeCommunityHubEnabled]}
        >
          <Suspense
            fallback={
              <div className="relative z-10 w-full max-w-5xl mx-auto px-3 sm:px-6 py-10 text-xs text-ink-muted dark:text-parchment/60">
                Завантаження чату і топ-10...
              </div>
            }
          >
            <HeroCommunityHub
              guestUser={guestUser}
              isAdmin={isAdmin}
              showChat
              getGuestToken={getGuestToken}
              getAdminToken={getAdminToken}
              onOpenChat={onOpenChat}
              onOpenLeaderboard={onOpenLeaderboard}
              activePlayingSongId={activePlayingSongId}
              activePlayingSongUrl={activeSong?.soundcloudUrl ?? null}
              isSongPlaying={isPlaying}
              onPlaySong={onPlaySong}
              onPauseSong={onPause}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}

      {guestUser && !homeSongsMinimized && (
        <ErrorBoundary
          variant="section"
          message="Розділ пісень тимчасово недоступний."
          resetKeys={[guestUser.uid]}
        >
          <SongsWindow
            onOpenAuthModal={onOpenAuthModal}
            onExpand={onExpandSongsTab}
            isAdmin={isAdmin}
            getAdminToken={getAdminToken}
            getGuestToken={getGuestToken}
            activePlayingSongId={activePlayingSongId}
            isPlaying={isPlaying}
            isLooping={isLoopingSong}
            onPlaySong={onPlaySong}
            onPause={onPause}
            onToggleLoop={onToggleLoopSong}
          />
        </ErrorBoundary>
      )}

      {!guestUser && authSessionChecked && (
        <>
          {/* Author Identity & Full-Width Frameless Gallery */}
          <div className="relative z-10 w-full flex flex-col items-center">
            <m.div
              initial={{ opacity: 0, y: 22 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.36, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-4xl mx-auto px-4 sm:px-6 pt-6 sm:pt-8 pb-6 sm:pb-8 flex flex-col items-center text-center"
            >
              <h1 onClick={handleColophonTap} className="flex flex-col items-center">
                <span className="sr-only">Андрій Даньків — Письменник</span>
                <SignatureLogo />
              </h1>
              <nav aria-label="Розділи сайту" className="sr-only">
                <a href="/poetry">Поезія</a>
                <a href="/prose">Проза</a>
                <a href="/blog">БДК (Будда дивиться кіно)</a>
                <a href="/store">Крамниця</a>
              </nav>
            </m.div>

            {/* Full-Width Frameless Author Photo Gallery */}
            <m.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.42, delay: 0.14, ease: [0.16, 1, 0.3, 1] }}
              className="group relative z-10 w-full h-[340px] sm:h-[440px] md:h-[520px] lg:h-[580px] overflow-hidden select-none"
            >
              {galleryPhotos.length > 1 ? (
                <Suspense fallback={firstPhotoElement}>
                  <HeroGalleryCarousel
                    photos={galleryPhotos}
                    pausedByModal={activeModal !== null}
                    onPhotoFailed={handleMarkPhotoFailed}
                  />
                </Suspense>
              ) : (
                firstPhotoElement
              )}
            </m.div>
          </div>
        </>
      )}

      {/* Home Repeaters, Quick Actions, Store Highlights & Latest Feedback */}
      {(() => {
        const actionRowClass =
          'touch-surface group w-fit max-w-full text-left bg-paper dark:bg-night-card hover:bg-white dark:hover:bg-night-elevated rounded-2xl px-3.5 py-2.5 sm:px-4 sm:py-3 shadow-[0_12px_28px_-20px_rgba(17,30,22,0.26)] dark:shadow-[0_14px_30px_-18px_rgba(0,0,0,0.68)] inline-flex items-center gap-2.5 transition-all duration-150 active:scale-[0.985] cursor-pointer';

        const resolvedMonobankLabel =
          homeActionMonobankTitle === 'Підтримати через Монобанк' ||
          homeActionMonobankTitle === 'Підтримати через монобанк'
            ? 'Підтримати'
            : homeActionMonobankTitle;

        const quickActionsNode = (
          <m.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.42, delay: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="w-fit max-w-full mx-auto grid grid-cols-2 gap-x-3 gap-y-2.5 sm:gap-x-4 sm:gap-y-3 justify-items-start text-left"
          >
            {(
              [
                { key: 'about', label: homeActionAboutTitle },
                { key: 'interviews', label: homeActionInterviewsTitle },
                { key: 'monobank', label: resolvedMonobankLabel },
                { key: 'contact', label: homeActionContactTitle },
              ] as const
            ).map(({ key, label }) => (
              <button
                key={key}
                type="button"
                onClick={() => handleOpenModal(key)}
                className={actionRowClass}
              >
                <HomeActionIcon kind={key} />
                <span className="text-[13.5px] sm:text-[14px] font-medium tracking-[-0.005em] dark:tracking-[0.005em] text-pine-night dark:text-cream leading-snug whitespace-nowrap truncate">
                  {label}
                </span>
              </button>
            ))}
          </m.div>
        );

        if (renderShowcase) {
          return renderShowcase(quickActionsNode);
        }
        if (showcaseNode) {
          return (
            <>
              {showcaseNode}
              <div className="relative z-10 w-full max-w-4xl mx-auto px-4 sm:px-6 pb-6 sm:pb-8">
                {quickActionsNode}
              </div>
            </>
          );
        }
        return (
          <footer
            className="relative z-10 w-full max-w-5xl mx-auto px-4 sm:px-6 pb-24 sm:pb-28 pt-6"
            aria-hidden="true"
          />
        );
      })()}

      {activeModal && (
        <Suspense fallback={null}>
          <HeroActionModals
            activeModal={activeModal}
            onClose={() => setActiveModal(null)}
            onSwitchModal={setActiveModal}
            authorAboutText={authorAboutText}
            socialLinks={socialLinks}
            monobankJarUrl={monobankJarUrl}
            monobankEmptyText={monobankEmptyText}
            contactEmail={contactEmail}
            interviews={interviews}
            homeActionContactTitle={homeActionContactTitle}
            onAuthorAboutUpdated={onAuthorAboutUpdated}
            onContactEmailUpdated={onContactEmailUpdated}
            onSocialLinksUpdated={onSocialLinksUpdated}
            onOpenAuthorStudio={onOpenAuthorStudio}
            guestUser={guestUser}
            getGuestToken={getGuestToken}
            isAdmin={isAdmin}
            getAdminToken={getAdminToken}
          />
        </Suspense>
      )}
    </section>
  );
});
