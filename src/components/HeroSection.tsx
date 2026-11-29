import {
  ChevronRight,
  LogIn,
  Menu,
  Trophy,
  User,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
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
import { useUiStore } from '../store/useUiStore.ts';
import { CosmicHeadphonesIcon } from './CosmicHeadphonesIcon.tsx';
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
  hasUnreadReply?: boolean;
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
  monobankModalTitle = 'Підтримати через Монобанк',
  monobankModalSubtitle = '',
  monobankCardLabel = 'Банка Монобанку',
  monobankModalText = '',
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
  hasUnreadReply = false,
}: HeroSectionProps) {
  const [activeModal, setActiveModal] = useState<HeroModalKind | null>(null);
  const [pendingMenuOpen, setPendingMenuOpen] = useState(false);
  const [failedPhotoUrls, setFailedPhotoUrls] = useState<Record<string, true>>({});
  const latestGhostMessage = useUiStore((s) => s.latestGhostMessage);
  const setLatestGhostMessage = useUiStore((s) => s.setLatestGhostMessage);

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
        <button
          type="button"
          onClick={onOpenLeaderboard}
          aria-label="Рейтинг активності та донатерів"
          title="Рейтинг активності та донатерів"
          className="touch-surface relative inline-flex items-center justify-center w-[38px] sm:w-[40px] h-[38px] sm:h-[40px] rounded-xl bg-paper-sand dark:bg-night-card text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-paper-stone dark:hover:bg-night-elevated transition-all cursor-pointer shadow-xs shrink-0"
        >
          <Trophy className="w-[18px] h-[18px]" strokeWidth={1.9} />
          {isAdmin && unreadDonationsCount > 0 && (
            <span
              aria-hidden="true"
              className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-emerald-500 text-white text-[10px] font-bold flex items-center justify-center tabular-nums shadow-xs animate-bounce"
            >
              {unreadDonationsCount}
            </span>
          )}
        </button>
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
      {/* Top Utility Strip with Auth Button (left) and Radio & Settings Burger Menu (right) */}
      <header className="relative z-20 w-full max-w-5xl mx-auto px-3 sm:px-6 pt-4 sm:pt-5 flex flex-col items-end gap-2">
        <div className="w-full flex items-center justify-between gap-1.5 sm:gap-2 min-w-0">
          <div
            className="inline-flex shrink-0 items-center p-1 bg-paper-sand dark:bg-night-card rounded-xl gap-1 min-w-0"
            role="group"
            aria-label="Акаунт гостя, радіо та рейтинг"
          >
            <button
              type="button"
              onClick={() => {
                trackClick('header:radio', 'Кнопка радіо', 'section');
                onOpenRadio();
              }}
              aria-label={isRadioPlaying ? 'Радіостанція (в ефірі)' : 'Відкрити радіостанцію'}
              title={isRadioPlaying ? 'Радіостанція · В ефірі' : 'Радіостанція автора'}
              className={`group relative overflow-hidden touch-surface inline-flex items-center justify-center w-[38px] sm:w-[40px] h-[38px] sm:h-[40px] rounded-lg bg-[linear-gradient(135deg,#090D1A_0%,#141B33_50%,#1E1635_100%)] text-[#C7D2FE] shadow-[0_6px_16px_-6px_rgba(10,14,32,0.75),0_0_14px_-4px_rgba(129,140,248,0.38),inset_0_1px_0_rgba(255,255,255,0.18)] hover:shadow-[0_8px_20px_-6px_rgba(10,14,32,0.88),0_0_20px_-2px_rgba(167,139,250,0.55),inset_0_1px_0_rgba(255,255,255,0.28)] hover:scale-105 active:scale-[0.94] transition-all duration-200 shrink-0 cursor-pointer ${
                isRadioPlaying ? 'shadow-[0_0_20px_-2px_rgba(167,139,250,0.65)]' : ''
              }`}
            >
              <span
                aria-hidden="true"
                style={{
                  background: 'radial-gradient(circle, rgba(99, 102, 241, 0.36) 0%, transparent 72%)',
                }}
                className="pointer-events-none absolute -left-2 -top-2 w-8 h-8 rounded-full opacity-85 group-hover:opacity-100 transition-opacity duration-300"
              />
              <span
                aria-hidden="true"
                style={{
                  background: 'radial-gradient(circle, rgba(168, 85, 247, 0.3) 0%, transparent 72%)',
                }}
                className="pointer-events-none absolute -right-2 -bottom-2 w-8 h-8 rounded-full opacity-85 group-hover:opacity-100 transition-opacity duration-300"
              />

              <svg
                aria-hidden="true"
                viewBox="0 0 40 40"
                fill="none"
                className="pointer-events-none absolute inset-0 w-full h-full opacity-80 group-hover:opacity-100 transition-opacity duration-300"
              >
                <circle cx="8" cy="9" r="0.65" fill="#E0E7FF" opacity="0.75" />
                <circle cx="32" cy="8" r="0.8" fill="#FDE68A" opacity="0.85" className="animate-pulse" />
                <circle cx="10" cy="31" r="0.6" fill="#C4B5FD" opacity="0.65" />
                <circle cx="31" cy="32" r="0.7" fill="#A5B4FC" opacity="0.7" />
              </svg>

              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 -translate-x-full group-hover:translate-x-full transition-transform duration-700 ease-out bg-gradient-to-r from-transparent via-white/15 to-transparent"
              />

              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.6}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className={`relative z-10 w-[18px] h-[18px] transition-transform duration-300 group-hover:rotate-6 group-hover:scale-110 ${
                  isRadioPlaying ? 'animate-pulse' : ''
                }`}
              >
                <path d="M8.2 10.8 13.7 6.2" />
                <path d="M15.3 3.9a2.8 2.8 0 0 1 1.1 3" stroke="#A5B4FC" />
                <path d="M16.45 2.25a4.8 4.8 0 0 1 1.9 5.2" stroke="#C4B5FD" opacity="0.85" />
                <circle cx="13.7" cy="6.2" r="1.15" fill="#FDE68A" stroke="none" />
                <rect
                  x="4"
                  y="10.8"
                  width="16"
                  height="9.4"
                  rx="2.4"
                  className="fill-[#818CF8]/25"
                />
                <circle
                  cx="9.2"
                  cy="15.5"
                  r="2.2"
                  className="fill-[#A855F7]/25"
                />
                <circle cx="9.2" cy="15.5" r="0.65" fill="#E0E7FF" stroke="none" />
                <path d="M13.8 14h3.2" />
                <path d="M13.8 17h3.2" />
              </svg>
            </button>

            {onOpenWeeklyMusic && (
              <button
                type="button"
                onClick={() => {
                  trackClick('header:weekly_music', 'Кнопка музичних підбірок', 'section');
                  onOpenWeeklyMusic();
                }}
                aria-label="Щомісячні підбірки музики"
                title="Щомісячні підбірки музики"
                className="group relative overflow-hidden touch-surface inline-flex items-center justify-center w-[38px] sm:w-[40px] h-[38px] sm:h-[40px] rounded-lg bg-[linear-gradient(135deg,#180812_0%,#2A0E22_50%,#351326_100%)] text-[#FBCFE8] shadow-[0_6px_16px_-6px_rgba(24,8,18,0.82),0_0_14px_-4px_rgba(244,63,94,0.38),inset_0_1px_0_rgba(255,255,255,0.18)] hover:shadow-[0_8px_20px_-6px_rgba(24,8,18,0.92),0_0_20px_-2px_rgba(236,72,153,0.55),inset_0_1px_0_rgba(255,255,255,0.28)] hover:scale-105 active:scale-[0.94] transition-all duration-200 shrink-0 cursor-pointer"
              >
                <span
                  aria-hidden="true"
                  style={{
                    background: 'radial-gradient(circle, rgba(244, 63, 94, 0.38) 0%, transparent 72%)',
                  }}
                  className="pointer-events-none absolute -left-2 -top-2 w-8 h-8 rounded-full opacity-85 group-hover:opacity-100 transition-opacity duration-300"
                />
                <span
                  aria-hidden="true"
                  style={{
                    background: 'radial-gradient(circle, rgba(217, 70, 239, 0.3) 0%, transparent 72%)',
                  }}
                  className="pointer-events-none absolute -right-2 -bottom-2 w-8 h-8 rounded-full opacity-85 group-hover:opacity-100 transition-opacity duration-300"
                />

                <svg
                  aria-hidden="true"
                  viewBox="0 0 40 40"
                  fill="none"
                  className="pointer-events-none absolute inset-0 w-full h-full opacity-80 group-hover:opacity-100 transition-opacity duration-300"
                >
                  <circle cx="8" cy="9" r="0.65" fill="#FCE7F3" opacity="0.8" />
                  <circle cx="32" cy="8" r="0.8" fill="#FDE68A" opacity="0.85" className="animate-pulse" />
                  <circle cx="10" cy="31" r="0.6" fill="#F9A8D4" opacity="0.65" />
                  <circle cx="31" cy="32" r="0.7" fill="#F472B6" opacity="0.7" />
                </svg>

                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 -translate-x-full group-hover:translate-x-full transition-transform duration-700 ease-out bg-gradient-to-r from-transparent via-white/15 to-transparent"
                />

                <CosmicHeadphonesIcon className="relative z-10 w-[18px] h-[18px] transition-transform duration-300 group-hover:rotate-6 group-hover:scale-110" />
              </button>
            )}

          <div className="relative">
            <button
              type="button"
              onClick={() => {
                trackClick('header:chat', 'Кнопка глобального чату', 'section');
                setLatestGhostMessage(null);
                onOpenChat();
              }}
              aria-label={hasUnreadReply ? "Глобальний чат (є нові відповіді)" : "Глобальний чат спільноти"}
              title={hasUnreadReply ? "Є нова відповідь на ваш допис у чаті!" : "Глобальний чат"}
              className={`group relative overflow-hidden touch-surface inline-flex items-center justify-center w-[38px] sm:w-[40px] h-[38px] sm:h-[40px] rounded-lg transition-all duration-200 shrink-0 cursor-pointer ${
                hasUnreadReply
                  ? "bg-[linear-gradient(135deg,#3A1F04_0%,#4A2806_50%,#261502_100%)] text-[#FCD34D] shadow-[0_6px_20px_-4px_rgba(245,158,11,0.5),0_0_18px_-2px_rgba(251,191,36,0.5),inset_0_1px_0_rgba(255,255,255,0.25)] hover:scale-105 active:scale-[0.94]"
                  : "bg-[linear-gradient(135deg,#061816_0%,#0B2825_50%,#0D2335_100%)] text-[#A7F3D0] shadow-[0_6px_16px_-6px_rgba(6,24,22,0.8),0_0_14px_-4px_rgba(45,212,191,0.38),inset_0_1px_0_rgba(255,255,255,0.18)] hover:shadow-[0_8px_20px_-6px_rgba(6,24,22,0.9),0_0_20px_-2px_rgba(52,211,153,0.55),inset_0_1px_0_rgba(255,255,255,0.28)] hover:scale-105 active:scale-[0.94]"
              }`}
            >
              {hasUnreadReply ? (
                <>
                  <span
                    aria-hidden="true"
                    style={{
                      background: 'radial-gradient(circle, rgba(245, 158, 11, 0.45) 0%, transparent 72%)',
                    }}
                    className="pointer-events-none absolute -left-2 -top-2 w-9 h-9 rounded-full motion-safe:animate-pulse"
                  />
                  <span
                    aria-hidden="true"
                    style={{
                      background: 'radial-gradient(circle, rgba(217, 119, 6, 0.38) 0%, transparent 72%)',
                    }}
                    className="pointer-events-none absolute -right-2 -bottom-2 w-9 h-9 rounded-full"
                  />
                  <span className="absolute top-1 right-1 w-2.5 h-2.5 rounded-full bg-[#F59E0B] ring-2 ring-[#261502] animate-ping" />
                  <span className="absolute top-1 right-1 w-2.5 h-2.5 rounded-full bg-[#FCD34D] ring-2 ring-[#261502]" />

                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.8}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    className="relative z-10 w-[18px] h-[18px] text-[#FCD34D] transition-transform duration-300 group-hover:scale-110"
                  >
                    <path
                      d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"
                      className="fill-[#F59E0B]/25"
                    />
                    <path d="M9 10h6" />
                    <path d="M9 13.5h3.5" />
                    <path d="M14 6l3 3-3 3" stroke="#FCD34D" strokeWidth={2} />
                  </svg>
                </>
              ) : (
                <>
                  <span
                    aria-hidden="true"
                    style={{
                      background: 'radial-gradient(circle, rgba(16, 185, 129, 0.36) 0%, transparent 72%)',
                    }}
                    className="pointer-events-none absolute -left-2 -top-2 w-8 h-8 rounded-full opacity-85 group-hover:opacity-100 transition-opacity duration-300"
                  />
                  <span
                    aria-hidden="true"
                    style={{
                      background: 'radial-gradient(circle, rgba(6, 182, 212, 0.3) 0%, transparent 72%)',
                    }}
                    className="pointer-events-none absolute -right-2 -bottom-2 w-8 h-8 rounded-full opacity-85 group-hover:opacity-100 transition-opacity duration-300"
                  />

                  <svg
                    aria-hidden="true"
                    viewBox="0 0 40 40"
                    fill="none"
                    className="pointer-events-none absolute inset-0 w-full h-full opacity-80 group-hover:opacity-100 transition-opacity duration-300"
                  >
                    <circle cx="8" cy="9" r="0.65" fill="#CCFBF1" opacity="0.8" />
                    <circle cx="32" cy="9" r="0.75" fill="#6EE7B7" opacity="0.85" className="animate-pulse" />
                    <circle cx="9" cy="31" r="0.6" fill="#5EEAD4" opacity="0.65" />
                    <circle cx="31" cy="31" r="0.65" fill="#67E8F9" opacity="0.75" />
                  </svg>

                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 -translate-x-full group-hover:translate-x-full transition-transform duration-700 ease-out bg-gradient-to-r from-transparent via-white/15 to-transparent"
                  />

                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    className="relative z-10 w-[18px] h-[18px] transition-transform duration-300 group-hover:rotate-6 group-hover:scale-110"
                  >
                    <path
                      d="M15.5 4.75h2.25A2.25 2.25 0 0 1 20 7v5.5a2.25 2.25 0 0 1-2.25 2.25H16.5v2.75l-2.6-2.25"
                      stroke="#67E8F9"
                      className="fill-[#06B6D4]/20"
                    />
                    <path
                      d="M4 6.75A2.25 2.25 0 0 1 6.25 4.5h8A2.25 2.25 0 0 1 16.5 6.75v5.5a2.25 2.25 0 0 1-2.25 2.25H9l-3.25 2.75V14.5H6.25A2.25 2.25 0 0 1 4 12.25v-5.5Z"
                      className="fill-[#10B981]/28"
                    />
                    <circle cx="7.75" cy="9.5" r="0.8" fill="#ECFDF5" stroke="none" />
                    <circle cx="10.25" cy="9.5" r="0.8" fill="#ECFDF5" stroke="none" />
                    <circle cx="12.75" cy="9.5" r="0.8" fill="#ECFDF5" stroke="none" />
                  </svg>
                </>
              )}
            </button>

            <AnimatePresence>
              {latestGhostMessage && (
                <m.div
                  key={`ghost-${latestGhostMessage.id}`}
                  initial={{ opacity: 0, y: -6, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.95 }}
                  transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                  className="absolute right-0 top-full mt-2.5 z-50 w-64 rounded-2xl bg-night-panel/95 border border-emerald-500/30 shadow-[0_16px_36px_-12px_rgba(0,0,0,0.7)] p-3 text-left backdrop-blur-md"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setLatestGhostMessage(null);
                      onOpenChat();
                    }}
                    className="w-full space-y-1 text-left cursor-pointer group/ghost"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-emerald-400 truncate">
                        {latestGhostMessage.authorName}
                      </span>
                      <span className="text-[10px] text-paper/50">щойно</span>
                    </div>
                    <p className="text-xs text-paper/90 line-clamp-2 group-hover/ghost:underline">
                      «{latestGhostMessage.text}»
                    </p>
                  </button>
                </m.div>
              )}
            </AnimatePresence>
          </div>

            <button
              type="button"
              onClick={onOpenAuthModal}
              aria-label={guestUser ? `Профіль: ${guestUser.displayName}` : 'Увійти в акаунт гостя'}
              title={
                guestUser
                  ? `${guestUser.displayName} · Налаштування швидкого входу`
                  : 'Увійти через Google або 6-значний ПІН-код'
              }
              className={`touch-surface inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-[40px] px-1.5 sm:px-3.5 py-1.5 sm:py-2 text-[11px] sm:text-xs rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                guestUser
                  ? 'bg-white dark:bg-night-elevated text-ink dark:text-cream font-semibold shadow-xs'
                  : 'font-medium text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
              }`}
            >
              {guestUser ? (
                <>
                  {guestUser.photoUrl ? (
                    <img
                      src={guestUser.photoUrl}
                      alt={guestUser.displayName}
                      width={16}
                      height={16}
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="w-4 h-4 rounded-full object-cover shrink-0"
                    />
                  ) : (
                    <User className="w-3.5 h-3.5 text-pine dark:text-silver shrink-0" strokeWidth={1.85} />
                  )}
                  <span className="max-w-[58px] sm:max-w-[140px] truncate">
                    {guestUser.displayName}
                  </span>
                </>
              ) : (
                <>
                  <LogIn className="w-3.5 h-3.5 shrink-0" strokeWidth={1.85} />
                  <span>Увійти</span>
                </>
              )}
            </button>
          </div>

          <Suspense fallback={utilityDropdownFallback}>
            <TopUtilityDropdown
              isRadioEnabled={isRadioEnabled}
              onToggleRadio={onToggleRadio}
              isRadioPlaying={isRadioPlaying}
              guestUser={guestUser}
              getGuestToken={getGuestToken}
              siteFeedbackItems={siteFeedbackItems}
              onSiteFeedbackItemsChange={onSiteFeedbackItemsChange}
              unreadFeedbackRepliesCount={unreadFeedbackRepliesCount}
              unreadDonationsCount={unreadDonationsCount}
              isAdmin={isAdmin}
              onFeedbackRepliesMarkedRead={onFeedbackRepliesMarkedRead}
              onOpenLeaderboard={onOpenLeaderboard}
              initialMenuOpen={pendingMenuOpen}
            />
          </Suspense>
        </div>
      </header>

      {/* Author Identity, Full-Width Frameless Gallery & Quick Actions */}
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

      {/* Home Repeaters, Quick Actions, Store Highlights & Latest Feedback */}
      {(() => {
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
                className="touch-surface group w-full text-left bg-paper dark:bg-night-card hover:bg-white dark:hover:bg-night-elevated rounded-2xl px-3.5 py-3 shadow-[0_12px_28px_-20px_rgba(17,30,22,0.26)] dark:shadow-[0_14px_30px_-18px_rgba(0,0,0,0.68)] flex items-center gap-3.5 transition-all duration-150 active:scale-[0.985] cursor-pointer"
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
            monobankModalTitle={monobankModalTitle}
            monobankModalSubtitle={monobankModalSubtitle}
            monobankCardLabel={monobankCardLabel}
            monobankModalText={monobankModalText}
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
