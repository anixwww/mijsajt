import {
  ChevronRight,
  LayoutDashboard,
  LogIn,
  Menu,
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
  SocialLinkItem,
} from '../types.ts';
import { trackClick } from '../utils/analytics.ts';
import { useRadioStore } from '../store/useRadioStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import { EditorialImage } from './EditorialImage.tsx';
import type { HeroModalKind } from './HeroActionModals.tsx';
import { SignatureLogo } from './SignatureLogo.tsx';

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
  unreadDonationsCount?: number;
  onFeedbackRepliesMarkedRead?: () => void;
  isAdmin: boolean;
  getAdminToken: () => Promise<string | null>;
  isRadioEnabled: boolean;
  onToggleRadio: () => void;
  isRadioPlaying?: boolean;
  showcaseNode?: ReactNode;
  renderShowcase?: (quickActionsNode: ReactNode) => ReactNode;
  onOpenLeaderboard: () => void;
  onOpenChat: () => void;
  onOpenRadio: () => void;
  onOpenWeeklyMusic?: () => void;
  onOpenLikedRadio?: () => void;
  onLogout?: (mode?: 'lock' | 'forget') => Promise<void> | void;
  hasUnreadReply?: boolean;
  unreadChatMentionsCount?: number;
}

const COSMIC_ACTION_CONFIG = {
  about: {
    tileClass:
      'bg-[linear-gradient(135deg,#081126_0%,#122042_52%,#1D1840_100%)] text-[#BAE6FD] shadow-[0_6px_16px_-6px_rgba(8,17,38,0.75),0_0_14px_-4px_rgba(56,189,248,0.34),inset_0_1px_0_rgba(255,255,255,0.2)] group-hover:shadow-[0_8px_20px_-6px_rgba(8,17,38,0.88),0_0_20px_-2px_rgba(125,211,252,0.52),inset_0_1px_0_rgba(255,255,255,0.3)]',
    glowTop: 'radial-gradient(circle, rgba(56, 189, 248, 0.36) 0%, transparent 72%)',
    glowBottom: 'radial-gradient(circle, rgba(129, 140, 248, 0.32) 0%, transparent 72%)',
    stars: ['#E0F2FE', '#FDE68A', '#A5B4FC', '#7DD3FC'] as const,
  },
  contact: {
    tileClass:
      'bg-[linear-gradient(135deg,#06181A_0%,#0B292B_52%,#11223B_100%)] text-[#99F6E4] shadow-[0_6px_16px_-6px_rgba(6,24,26,0.78),0_0_14px_-4px_rgba(45,212,191,0.36),inset_0_1px_0_rgba(255,255,255,0.2)] group-hover:shadow-[0_8px_20px_-6px_rgba(6,24,26,0.9),0_0_20px_-2px_rgba(94,234,212,0.54),inset_0_1px_0_rgba(255,255,255,0.3)]',
    glowTop: 'radial-gradient(circle, rgba(20, 184, 166, 0.38) 0%, transparent 72%)',
    glowBottom: 'radial-gradient(circle, rgba(56, 189, 248, 0.3) 0%, transparent 72%)',
    stars: ['#CCFBF1', '#67E8F9', '#5EEAD4', '#FDE68A'] as const,
  },
  monobank: {
    tileClass:
      'bg-[linear-gradient(135deg,#210917_0%,#341025_52%,#2A1233_100%)] text-[#FECDD3] shadow-[0_6px_16px_-6px_rgba(33,9,23,0.78),0_0_14px_-4px_rgba(244,63,94,0.36),inset_0_1px_0_rgba(255,255,255,0.2)] group-hover:shadow-[0_8px_20px_-6px_rgba(33,9,23,0.9),0_0_20px_-2px_rgba(251,113,133,0.54),inset_0_1px_0_rgba(255,255,255,0.3)]',
    glowTop: 'radial-gradient(circle, rgba(244, 63, 94, 0.38) 0%, transparent 72%)',
    glowBottom: 'radial-gradient(circle, rgba(192, 132, 252, 0.32) 0%, transparent 72%)',
    stars: ['#FFE4E6', '#FDE68A', '#F9A8D4', '#E9D5FF'] as const,
  },
  interviews: {
    tileClass:
      'bg-[linear-gradient(135deg,#1C1005_0%,#2E1908_52%,#261428_100%)] text-[#FDE68A] shadow-[0_6px_16px_-6px_rgba(28,16,5,0.78),0_0_14px_-4px_rgba(245,158,11,0.34),inset_0_1px_0_rgba(255,255,255,0.2)] group-hover:shadow-[0_8px_20px_-6px_rgba(28,16,5,0.9),0_0_20px_-2px_rgba(251,191,36,0.52),inset_0_1px_0_rgba(255,255,255,0.3)]',
    glowTop: 'radial-gradient(circle, rgba(245, 158, 11, 0.36) 0%, transparent 72%)',
    glowBottom: 'radial-gradient(circle, rgba(168, 85, 247, 0.28) 0%, transparent 72%)',
    stars: ['#FEF3C7', '#FDE68A', '#DDD6FE', '#FBBF24'] as const,
  },
} as const;

function HomeActionIcon({ kind }: { kind: HeroModalKind }) {
  const cfg = COSMIC_ACTION_CONFIG[kind];
  return (
    <span
      className={`relative overflow-hidden w-10 h-10 rounded-[11px] inline-flex items-center justify-center shrink-0 transition-all duration-200 group-hover:scale-105 ${cfg.tileClass}`}
    >
      <span
        aria-hidden="true"
        style={{ background: cfg.glowTop }}
        className="pointer-events-none absolute -left-2 -top-2 w-8 h-8 rounded-full opacity-85 group-hover:opacity-100 transition-opacity duration-300"
      />
      <span
        aria-hidden="true"
        style={{ background: cfg.glowBottom }}
        className="pointer-events-none absolute -right-2 -bottom-2 w-8 h-8 rounded-full opacity-85 group-hover:opacity-100 transition-opacity duration-300"
      />
      <svg
        aria-hidden="true"
        viewBox="0 0 40 40"
        fill="none"
        className="pointer-events-none absolute inset-0 w-full h-full opacity-80 group-hover:opacity-100 transition-opacity duration-300"
      >
        <circle cx="8" cy="9" r="0.65" fill={cfg.stars[0]} opacity="0.8" />
        <circle cx="32" cy="8.5" r="0.8" fill={cfg.stars[1]} opacity="0.9" className="motion-safe:animate-pulse" />
        <circle cx="9.5" cy="31" r="0.6" fill={cfg.stars[2]} opacity="0.7" />
        <circle cx="31.5" cy="31" r="0.65" fill={cfg.stars[3]} opacity="0.75" />
      </svg>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -translate-x-full group-hover:translate-x-full transition-transform duration-700 ease-out bg-gradient-to-r from-transparent via-white/15 to-transparent"
      />

      {kind === 'about' && (
        <svg
          viewBox="0 0 24 24"
          className="relative z-10 w-[18px] h-[18px] transition-transform duration-300 group-hover:scale-110"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.65}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path
            d="M2.25 12s3.75-6.25 9.75-6.25S21.75 12 21.75 12s-3.75 6.25-9.75 6.25S2.25 12 2.25 12Z"
            fill="#38BDF8"
            fillOpacity="0.18"
          />
          <circle cx="12" cy="12" r="3.2" stroke="#7DD3FC" fill="#818CF8" fillOpacity="0.3" />
          <circle cx="12" cy="12" r="1.05" fill="#FEF3C7" stroke="none" />
          <circle cx="13.2" cy="10.7" r="0.45" fill="#E0F2FE" stroke="none" />
        </svg>
      )}

      {kind === 'contact' && (
        <svg
          viewBox="0 0 24 24"
          className="relative z-10 w-[18px] h-[18px] transition-transform duration-300 group-hover:scale-110"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.85}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path
            d="M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm0 0v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.15 6.84"
            stroke="#67E8F9"
            className="fill-[#06B6D4]/20"
          />
        </svg>
      )}

      {kind === 'monobank' && (
        <svg
          viewBox="0 0 24 24"
          className="relative z-10 w-[18px] h-[18px] transition-transform duration-300 group-hover:scale-110"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.65}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path
            d="M12 20.1s-7.25-4.55-7.25-10.1a4.35 4.35 0 0 1 7.25-3.22A4.35 4.35 0 0 1 19.25 10c0 5.55-7.25 10.1-7.25 10.1Z"
            fill="#F43F5E"
            fillOpacity="0.26"
            stroke="#FDA4AF"
          />
          <path d="M8.4 9.75a1.9 1.9 0 0 1 1.7-1.4" stroke="#FFE4E6" strokeOpacity="0.85" />
          <circle cx="15.3" cy="9.4" r="0.9" fill="#FDE68A" stroke="none" />
        </svg>
      )}

      {kind === 'interviews' && (
        <svg
          viewBox="0 0 24 24"
          className="relative z-10 w-[18px] h-[18px] transition-transform duration-300 group-hover:scale-110"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.65}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path
            d="M3.2 17.2 9.8 11.4C11 8.5 13 5.2 16 5.2c1.7 0 3 1.1 3.3 2.4l2.1.7-2 1.2c-.2 3.9-3 6.9-7.2 7.1l-6 1.2-3-.6Z"
            fill="#F59E0B"
            fillOpacity="0.24"
            stroke="#FDE68A"
          />
          <path d="M9.6 13.7c1.9 0 4.1-1.2 5.2-3.1" stroke="#FCD34D" strokeOpacity="0.9" />
          <path d="M11.6 16.6v3M14.4 16.2v3.4" stroke="#FDE68A" strokeOpacity="0.85" />
          <circle cx="16.8" cy="7.6" r="0.85" fill="#FFFBEB" stroke="none" />
          <circle cx="6.2" cy="7.2" r="0.75" fill="#DDD6FE" stroke="none" />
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
  homeActionMonobankTitle = 'Підтримати через Монобанк',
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
  unreadDonationsCount = 0,
  onFeedbackRepliesMarkedRead,
  isAdmin,
  getAdminToken,
  isRadioEnabled,
  onToggleRadio,
  isRadioPlaying = false,
  showcaseNode,
  renderShowcase,
  onOpenLeaderboard,
  onOpenChat,
  onOpenRadio,
  onOpenWeeklyMusic,
  onOpenLikedRadio,
  onLogout,
  hasUnreadReply: _hasUnreadReply = false,
  unreadChatMentionsCount: _unreadChatMentionsCount = 0,
}: HeroSectionProps) {
  const [activeModal, setActiveModal] = useState<HeroModalKind | null>(null);
  const [pendingMenuOpen, setPendingMenuOpen] = useState(false);
  const [failedPhotoUrls, setFailedPhotoUrls] = useState<Record<string, true>>({});
  const homeCommunityHubEnabled = useUiStore((s) => s.homeCommunityHubEnabled);
  const radioListenersCount = useRadioStore((s) => s.radioListenersCount);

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
      <div className="flex items-center gap-2">
        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              trackClick('header:admin_studio', 'Кнопка адмін-панелі', 'action');
              onOpenAuthorStudio();
            }}
            aria-label="Адмін-панель (керування контентом і статистика)"
            title="Адмін-панель"
            className="relative touch-surface inline-flex items-center justify-center w-[38px] sm:w-[40px] h-[38px] sm:h-[40px] rounded-xl bg-paper-sand dark:bg-night-card text-pine dark:text-silver hover:text-pine-deep dark:hover:text-white hover:bg-white dark:hover:bg-night-elevated shadow-xs hover:scale-105 active:scale-[0.94] transition-all duration-150 cursor-pointer shrink-0"
          >
            <LayoutDashboard className="w-[18px] h-[18px]" strokeWidth={1.85} />
          </button>
        )}
        <div className="relative inline-flex shrink-0 items-center p-1 bg-paper-sand dark:bg-night-card rounded-xl">
          <button
            type="button"
            onClick={() => setPendingMenuOpen((prev) => !prev)}
            aria-haspopup="menu"
            aria-expanded={pendingMenuOpen}
            aria-label="Відкрити меню налаштувань"
            className="relative touch-surface inline-flex items-center justify-center w-[38px] sm:w-[40px] h-[38px] sm:h-[40px] rounded-lg transition-all duration-150 shrink-0 cursor-pointer text-ink dark:text-cream hover:bg-white/75 dark:hover:bg-night-elevated"
          >
            <Menu className="w-[18px] h-[18px]" strokeWidth={2} />
            {unreadFeedbackRepliesCount > 0 && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-paper-sand dark:ring-night-card"
              />
            )}
          </button>
        </div>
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
                className="touch-surface inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-[40px] px-2.5 sm:px-3.5 py-1.5 sm:py-2 text-[11px] sm:text-xs rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer font-medium text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream"
              >
                <LogIn className="w-3.5 h-3.5 shrink-0" strokeWidth={1.85} />
                <span>Увійти</span>
              </button>
            </div>
          ) : (
            homeCommunityHubEnabled && (
              <m.h1
                initial={{ opacity: 0, scale: 1.12, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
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
            )
          )}

          <Suspense fallback={utilityDropdownFallback}>
            <TopUtilityDropdown
              isRadioEnabled={isRadioEnabled}
              onToggleRadio={onToggleRadio}
              isRadioPlaying={isRadioPlaying}
              guestUser={guestUser}
              getGuestToken={getGuestToken}
              onUserUpdated={onUserUpdated}
              onCatalogUpdated={onCatalogUpdated}
              siteFeedbackItems={siteFeedbackItems}
              onSiteFeedbackItemsChange={onSiteFeedbackItemsChange}
              unreadFeedbackRepliesCount={unreadFeedbackRepliesCount}
              unreadDonationsCount={unreadDonationsCount}
              isAdmin={isAdmin}
              getAdminToken={getAdminToken}
              onFeedbackRepliesMarkedRead={onFeedbackRepliesMarkedRead}
              onOpenLeaderboard={onOpenLeaderboard}
              onOpenAuthorStudio={onOpenAuthorStudio}
              initialMenuOpen={pendingMenuOpen}
              onOpenAuthModal={onOpenAuthModal}
              onLogout={onLogout}
            />
          </Suspense>
        </div>
      </header>

      {guestUser && homeCommunityHubEnabled ? (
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
            onOpenChat={onOpenChat}
            onOpenLeaderboard={onOpenLeaderboard}
            onOpenRadio={onOpenRadio}
            onOpenWeeklyMusic={onOpenWeeklyMusic}
            onOpenLikedRadio={onOpenLikedRadio}
          />
        </Suspense>
      ) : (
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
                <span className="sr-only">Андрій Даньків</span>
                <SignatureLogo />
              </h1>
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

          {guestUser && (
            <Suspense fallback={null}>
              <HeroCommunityHub
                guestUser={guestUser}
                isAdmin={isAdmin}
                showChat={false}
                getGuestToken={getGuestToken}
                onOpenChat={onOpenChat}
                onOpenLeaderboard={onOpenLeaderboard}
                onOpenRadio={onOpenRadio}
                onOpenWeeklyMusic={onOpenWeeklyMusic}
                onOpenLikedRadio={onOpenLikedRadio}
              />
            </Suspense>
          )}
        </>
      )}

      {/* Home Repeaters, Quick Actions, Store Highlights & Latest Feedback */}
      {(() => {
        const actionRowClass =
          'touch-surface group w-full text-left bg-paper dark:bg-night-card hover:bg-white dark:hover:bg-night-elevated rounded-2xl px-3.5 py-3 shadow-[0_12px_28px_-20px_rgba(17,30,22,0.26)] dark:shadow-[0_14px_30px_-18px_rgba(0,0,0,0.68)] flex items-center gap-3.5 transition-all duration-150 active:scale-[0.985] cursor-pointer';

        const quickActionsNode = (
          <m.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.42, delay: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="w-full max-w-2xl mx-auto grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3 text-left"
          >
            {(
              [
                { key: 'about', label: homeActionAboutTitle },
                { key: 'interviews', label: homeActionInterviewsTitle },
                { key: 'monobank', label: homeActionMonobankTitle },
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
                <span className="min-w-0 flex-1 text-[13.5px] sm:text-[14px] font-medium tracking-[-0.005em] dark:tracking-[0.005em] text-pine-night dark:text-cream leading-snug">
                  {label}
                </span>
                <ChevronRight
                  className="w-4 h-4 text-[#6A736C] dark:text-[#8E8E8E] group-hover:translate-x-0.5 group-hover:text-pine dark:group-hover:text-cream transition-all duration-150 shrink-0"
                  strokeWidth={1.85}
                />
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
