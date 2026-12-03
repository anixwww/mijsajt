import {
  ArrowUpRight,
  Award,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  MessageSquare,
  Send,
  Star,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import { AnimatePresence, m, useReducedMotion, type PanInfo } from 'motion/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type TouchEvent as ReactTouchEvent } from 'react';
import { createPortal } from 'react-dom';
import type {
  GuestUser,
  Poem,
  WeeklyPeriodInfo,
  WeeklyPoemWinner,
} from '../types.ts';
import { setActiveMoment, trackClick } from '../utils/analytics.ts';
import { triggerLikeHapticFeedback } from '../utils/haptics.ts';
import { isHexColorDark, usePoemImagePalette } from '../utils/imagePalette.ts';
import {
  extractSafeApiError,
  fetchJsonWithRetry,
  parseJsonResponseSafe,
} from '../utils/safeFetchJson.ts';
import { EmptySectionState } from './EmptySectionState.tsx';
import { HeartBloomIcon } from './HeartBloomIcon.tsx';
import { PoemSoundCloudPlayer } from './PoemSoundCloudPlayer.tsx';
import { ReviewsBlock } from './ReviewsBlock.tsx';
import { ShareButton } from './ShareButton.tsx';
import { SubmitPoemModal } from './SubmitPoemModal.tsx';
import { SwipeStarRating } from './SwipeStarRating.tsx';
import {
  CosmicHighlightButton,
  EditorialDiamondDivider,
  WEEKLY_ATMOSPHERIC_SURFACE_CLASS,
  WEEKLY_ICON_BTN_CLASS,
  WeeklyAtmosphericBackdrop,
} from './WeeklyAtmosphericCard.tsx';

interface PoetrySectionProps {
  poems: Poem[];
  weeklyPoems?: WeeklyPoemWinner[];
  weeklyCurrentPeriod?: WeeklyPeriodInfo;
  guestUser: GuestUser | null;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  isAdmin?: boolean;
  getAdminToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onOpenAuthModal: () => void;
  onGuestUserUpdated?: (user: GuestUser) => void;
  onPoemUpdated: (updatedPoem: Poem) => void;
  onWeeklyPoemDeleted?: (id: string) => void;
  onPoemViewed: (poemId: string, viewsCount: number) => void;
  initialPoemId?: string | null;
  onActivePoemChange?: (poemId: string | null) => void;
  onSurfaceStyleChange?: (style: { backgroundColor?: string; backgroundImage?: string } | null) => void;
  immersionMode?: boolean;
  onToggleImmersionMode?: () => void;
  onSpaceStateChange?: (state: {
    accentColor?: string;
    swipeKey?: string;
    swipeDirection: number;
  }) => void;
}

type PoemSort = 'newest' | 'rating';
type PoemSourceTab = 'author' | 'community' | 'weekly';

function sortPoemsList(poems: Poem[], sortBy: PoemSort): Poem[] {
  if (sortBy === 'newest') return poems;
  const originalIndex = new Map<string, number>();
  poems.forEach((p, idx) => originalIndex.set(p.id, idx));
  return [...poems].sort((a, b) => {
    const avgDiff = (b.ratingAverage || 0) - (a.ratingAverage || 0);
    if (Math.abs(avgDiff) > 0.001) return avgDiff;
    const countDiff = (b.ratingCount || 0) - (a.ratingCount || 0);
    if (countDiff !== 0) return countDiff;
    return (originalIndex.get(a.id) ?? 0) - (originalIndex.get(b.id) ?? 0);
  });
}

function PoemViewsIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M2.25 10C4.35 6.15 7.05 4.4 10 4.4C12.95 4.4 15.65 6.15 17.75 10C15.65 13.85 12.95 15.6 10 15.6C7.05 15.6 4.35 13.85 2.25 10Z"
        fill="currentColor"
        fillOpacity="0.1"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx="10"
        cy="10"
        r="3.1"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.45"
      />
      <circle cx="10" cy="10" r="1.3" fill="currentColor" />
    </svg>
  );
}

const SWIPE_VARIANTS = {
  enter: (direction: number) => ({
    x: direction >= 0 ? 32 : -32,
    opacity: 0,
    scale: 0.992,
  }),
  center: {
    x: 0,
    opacity: 1,
    scale: 1,
  },
  exit: (direction: number) => ({
    x: direction >= 0 ? -28 : 28,
    opacity: 0,
    scale: 0.994,
    pointerEvents: 'none' as const,
  }),
};

const IMMERSION_POEM_VARIANTS = {
  enter: (direction: number) => ({
    x: direction >= 0 ? 44 : -44,
    opacity: 0,
    scale: 0.985,
  }),
  center: {
    x: 0,
    opacity: 1,
    scale: 1,
    transition: {
      x: { duration: 0.68, ease: [0.16, 1, 0.3, 1] as const },
      scale: { duration: 0.72, ease: [0.16, 1, 0.3, 1] as const },
      opacity: { duration: 0.56, delay: 0.06, ease: [0.22, 1, 0.36, 1] as const },
    },
  },
  exit: (direction: number) => ({
    x: direction >= 0 ? -42 : 42,
    opacity: 0,
    scale: 0.986,
    pointerEvents: 'none' as const,
    transition: {
      x: { duration: 0.52, ease: [0.32, 0, 0.24, 1] as const },
      scale: { duration: 0.52, ease: [0.32, 0, 0.24, 1] as const },
      opacity: { duration: 0.38, ease: [0.4, 0, 0.2, 1] as const },
    },
  }),
};

const REDUCED_IMMERSION_VARIANTS = {
  enter: { opacity: 0 },
  center: {
    opacity: 1,
    transition: { duration: 0.28, ease: 'easeOut' as const },
  },
  exit: {
    opacity: 0,
    pointerEvents: 'none' as const,
    transition: { duration: 0.22, ease: 'easeIn' as const },
  },
};

export const PoetrySection = memo(function PoetrySection({
  poems,
  weeklyPoems = [],
  weeklyCurrentPeriod,
  guestUser,
  getGuestToken,
  isAdmin = false,
  getAdminToken,
  onOpenAuthModal,
  onGuestUserUpdated,
  onPoemUpdated,
  onWeeklyPoemDeleted,
  onPoemViewed,
  initialPoemId,
  onActivePoemChange,
  onSurfaceStyleChange,
  immersionMode = false,
  onToggleImmersionMode,
  onSpaceStateChange,
}: PoetrySectionProps) {
  const prefersReducedMotion = useReducedMotion();
  const [poemSourceTab, setPoemSourceTab] = useState<PoemSourceTab>('author');
  const [sortBy, setSortBy] = useState<PoemSort>('newest');
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [selectedWeeklyIndex, setSelectedWeeklyIndex] = useState<number>(0);
  const [swipeDirection, setSwipeDirection] = useState<number>(1);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [likeSubmittingId, setLikeSubmittingId] = useState<string | null>(null);
  const [likeAnimState, setLikeAnimState] = useState<{
    poemId: string;
    key: number;
    phase: 'like' | 'unlike';
  } | null>(null);
  const [pendingRating, setPendingRating] = useState<number | null>(null);
  const [ratingSubmittingId, setRatingSubmittingId] = useState<string | null>(null);
  const [ratingFeedback, setRatingFeedback] = useState<{
    poemId: string;
    text: string;
    isError?: boolean;
  } | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(Boolean(guestUser));
  const [isRatingDragging, setIsRatingDragging] = useState(false);
  const [zoomedPhotoUrl, setZoomedPhotoUrl] = useState<string | null>(null);
  const [submitModalOpen, setSubmitModalOpen] = useState(false);
  const [loadingFullPoemId, setLoadingFullPoemId] = useState<string | null>(null);
  const [confirmDeleteWeeklyId, setConfirmDeleteWeeklyId] = useState<string | null>(null);
  const [deletingWeeklyId, setDeletingWeeklyId] = useState<string | null>(null);

  const viewedSessionRef = useRef<Set<string>>(new Set());
  const handledDeepLinkRef = useRef<string | null>(null);
  const fetchingPoemIdsRef = useRef<Set<string>>(new Set());
  const lastSwipeTriggerRef = useRef<number>(0);
  const didDragRef = useRef<boolean>(false);
  const touchSwipeStartRef = useRef<{
    x: number;
    y: number;
    time: number;
    blocked: boolean;
  } | null>(null);

  const likedPoemSet = useMemo(() => {
    if (!guestUser) return new Set<string>();
    if (Array.isArray(guestUser.likedPoemIds)) {
      return new Set<string>(guestUser.likedPoemIds);
    }
    const set = new Set<string>();
    for (const p of poems) {
      if (p.isLiked) set.add(p.id);
    }
    return set;
  }, [guestUser, poems]);

  const authorPoems = useMemo(() => poems.filter((p) => !p.isCommunity), [poems]);
  const communityPoems = useMemo(() => poems.filter((p) => Boolean(p.isCommunity)), [poems]);

  const weeklySorted = useMemo(
    () => [...weeklyPoems].sort((a, b) => b.periodStart.localeCompare(a.periodStart)),
    [weeklyPoems]
  );
  const safeWeeklyIndex = Math.min(selectedWeeklyIndex, Math.max(0, weeklySorted.length - 1));
  const activeWeeklyWinner = weeklySorted[safeWeeklyIndex] || null;

  const handleDeleteWeeklyPoem = useCallback(
    async (weeklyId: string) => {
      if (!isAdmin || deletingWeeklyId) return;
      setDeletingWeeklyId(weeklyId);
      try {
        let token = (await getAdminToken?.(false)) ?? null;
        if (!token) {
          token = (await getAdminToken?.(true)) ?? null;
        }
        if (!token) return;
        let res = await fetch(`/api/author/weekly-highlights/poem/${encodeURIComponent(weeklyId)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401 && getAdminToken) {
          const refreshed = await getAdminToken(true);
          if (refreshed && refreshed !== token) {
            res = await fetch(`/api/author/weekly-highlights/poem/${encodeURIComponent(weeklyId)}`, {
              method: 'DELETE',
              headers: { Authorization: `Bearer ${refreshed}` },
            });
          }
        }
        if (res.ok) {
          setConfirmDeleteWeeklyId(null);
          setSelectedWeeklyIndex(0);
          onWeeklyPoemDeleted?.(weeklyId);
        }
      } finally {
        setDeletingWeeklyId(null);
      }
    },
    [deletingWeeklyId, getAdminToken, isAdmin, onWeeklyPoemDeleted]
  );

  const currentWeekLeaderPoem = useMemo(() => {
    const rated = communityPoems.filter((p) => p.ratingCount > 0);
    if (rated.length === 0) return null;
    return [...rated].sort((a, b) => {
      const avgDiff = (b.ratingAverage || 0) - (a.ratingAverage || 0);
      if (Math.abs(avgDiff) > 0.001) return avgDiff;
      const countDiff = (b.ratingCount || 0) - (a.ratingCount || 0);
      if (countDiff !== 0) return countDiff;
      const revDiff = b.reviews.length - a.reviews.length;
      if (revDiff !== 0) return revDiff;
      return (b.viewsCount || 0) - (a.viewsCount || 0);
    })[0];
  }, [communityPoems]);

  const activePool = useMemo(
    () => (poemSourceTab === 'author' ? authorPoems : communityPoems),
    [poemSourceTab, authorPoems, communityPoems]
  );

  const sortedPoems = useMemo(() => sortPoemsList(activePool, sortBy), [activePool, sortBy]);

  const safeIndex = Math.min(activeIndex, Math.max(0, sortedPoems.length - 1));
  const currentPoem = poemSourceTab === 'weekly' ? null : sortedPoems[safeIndex] || null;
  const activeWeeklyDisplay = poemSourceTab === 'weekly'
    ? activeWeeklyWinner || currentWeekLeaderPoem
    : null;
  const surfacePoem = poemSourceTab === 'weekly' ? activeWeeklyDisplay : currentPoem;

  const isHomeSurfaceTab = poemSourceTab === 'community' || poemSourceTab === 'weekly';

  const autoImagePalette = usePoemImagePalette(
    isHomeSurfaceTab ? undefined : surfacePoem?.imageUrl,
    isHomeSurfaceTab ? undefined : surfacePoem?.imagePalette
  );

  const hasManualBg = !isHomeSurfaceTab && Boolean(surfacePoem?.backgroundColor);
  const activeBgColor = isHomeSurfaceTab
    ? undefined
    : surfacePoem?.backgroundColor ||
      (surfacePoem?.imageUrl && autoImagePalette?.background) ||
      undefined;
  const activeBgImage = isHomeSurfaceTab
    ? undefined
    : !hasManualBg && surfacePoem?.imageUrl && autoImagePalette?.secondaryBackground
      ? `linear-gradient(150deg, ${autoImagePalette.background} 0%, ${autoImagePalette.secondaryBackground} 100%)`
      : undefined;
  const activeTextColor = isHomeSurfaceTab
    ? undefined
    : surfacePoem?.textColor ||
      (!hasManualBg && surfacePoem?.imageUrl && autoImagePalette?.text) ||
      undefined;
  const isDarkSurface = activeBgColor
    ? hasManualBg
      ? isHexColorDark(activeBgColor)
      : (autoImagePalette?.isDark ?? isHexColorDark(activeBgColor))
    : false;
  const hasCustomSurface = Boolean(activeBgColor);
  const actionIconStyle = hasCustomSurface
    ? {
        backgroundColor: isDarkSurface
          ? 'rgba(255, 255, 255, 0.14)'
          : 'rgba(0, 0, 0, 0.08)',
        color: activeTextColor || 'inherit',
      }
    : undefined;

  useEffect(() => {
    if (!onSurfaceStyleChange) return;
    if (isHomeSurfaceTab) {
      onSurfaceStyleChange({ backgroundImage: 'var(--hero-gradient)' });
    } else if (!surfacePoem || (!activeBgColor && !activeBgImage)) {
      onSurfaceStyleChange({ backgroundImage: 'var(--hero-gradient)' });
    } else {
      onSurfaceStyleChange({
        ...(activeBgColor ? { backgroundColor: activeBgColor } : {}),
        ...(activeBgImage ? { backgroundImage: activeBgImage } : {}),
      });
    }
  }, [isHomeSurfaceTab, surfacePoem, activeBgColor, activeBgImage, onSurfaceStyleChange]);

  useEffect(() => {
    onSpaceStateChange?.({
      accentColor: activeBgColor,
      swipeKey: surfacePoem?.id,
      swipeDirection,
    });
  }, [activeBgColor, surfacePoem?.id, swipeDirection, onSpaceStateChange]);

  useEffect(() => {
    return () => {
      onSurfaceStyleChange?.(null);
    };
  }, [onSurfaceStyleChange]);

  // Handle deep links (#poetry/:id or weekly poem)
  useEffect(() => {
    if (!initialPoemId) {
      handledDeepLinkRef.current = null;
      return;
    }
    if (handledDeepLinkRef.current === initialPoemId) return;
    if (initialPoemId === 'weekly') {
      handledDeepLinkRef.current = initialPoemId;
      setPoemSourceTab('weekly');
      setSelectedWeeklyIndex(0);
      return;
    }
    const weeklyIdx = weeklySorted.findIndex((w) => w.id === initialPoemId);
    if (weeklyIdx !== -1) {
      handledDeepLinkRef.current = initialPoemId;
      setPoemSourceTab('weekly');
      setSelectedWeeklyIndex(weeklyIdx);
      return;
    }
    const targetPoem = poems.find((p) => p.id === initialPoemId);
    if (!targetPoem) return;
    const targetTab: PoemSourceTab = targetPoem.isCommunity ? 'community' : 'author';
    const poolForTab = targetTab === 'community' ? communityPoems : authorPoems;
    const baseSorted = sortPoemsList(poolForTab, sortBy);
    const idx = baseSorted.findIndex((p) => p.id === initialPoemId);
    if (idx !== -1) {
      handledDeepLinkRef.current = initialPoemId;
      setPoemSourceTab(targetTab);
      setActiveIndex(idx);
    }
  }, [initialPoemId, poems, authorPoems, communityPoems, weeklySorted, sortBy]);

  // Reset inline UI state when switching poems
  useEffect(() => {
    setCommentsOpen(Boolean(guestUser));
    setPendingRating(null);
    setRatingFeedback(null);
    setIsRatingDragging(false);
    setZoomedPhotoUrl(null);
  }, [surfacePoem?.id, poemSourceTab, guestUser]);

  // Track view + active dwell/exit moment when a poem becomes visible
  useEffect(() => {
    if (!currentPoem) return;
    setActiveMoment({
      targetKey: `poem:${currentPoem.id}`,
      momentKey: `poetry:${currentPoem.id}`,
      label: `Вірш: «${currentPoem.title}»`,
      category: 'poem',
      section: 'poetry',
    });
    if (!viewedSessionRef.current.has(currentPoem.id)) {
      viewedSessionRef.current.add(currentPoem.id);
      fetch(`/api/poems/${encodeURIComponent(currentPoem.id)}/view`, { method: 'POST' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data && typeof data.viewsCount === 'number') {
            onPoemViewed(currentPoem.id, data.viewsCount);
          }
        })
        .catch(() => {
          // Ignore transient view tracking errors
        });
    }
  }, [currentPoem, onPoemViewed]);

  const hydratePoemContent = useCallback(
    async (poem: Poem, showSpinner = false): Promise<string> => {
      if (!poem.contentTruncated) return poem.content;
      if (fetchingPoemIdsRef.current.has(poem.id)) return poem.content;
      fetchingPoemIdsRef.current.add(poem.id);
      if (showSpinner) setLoadingFullPoemId(poem.id);
      try {
        const res = await fetch(`/api/poems/${encodeURIComponent(poem.id)}/read`);
        if (!res.ok) return poem.content;
        const data = (await res.json()) as { content?: string };
        if (typeof data.content === 'string') {
          onPoemUpdated({
            ...poem,
            content: data.content,
            contentTruncated: false,
          });
          return data.content;
        }
        return poem.content;
      } catch {
        return poem.content;
      } finally {
        fetchingPoemIdsRef.current.delete(poem.id);
        if (showSpinner) {
          setLoadingFullPoemId((prev) => (prev === poem.id ? null : prev));
        }
      }
    },
    [onPoemUpdated]
  );

  // Lazy-load full text of truncated poems on display and prefetch immediate neighbors
  useEffect(() => {
    if (!currentPoem) return;
    if (currentPoem.contentTruncated) {
      void hydratePoemContent(currentPoem, true);
    }
    if (sortedPoems.length > 1) {
      const nextIdx = (safeIndex + 1) % sortedPoems.length;
      const prevIdx = (safeIndex - 1 + sortedPoems.length) % sortedPoems.length;
      const nextPoem = sortedPoems[nextIdx];
      const prevPoem = sortedPoems[prevIdx];
      if (nextPoem?.contentTruncated) void hydratePoemContent(nextPoem, false);
      if (prevPoem && prevPoem.id !== nextPoem?.id && prevPoem.contentTruncated) {
        void hydratePoemContent(prevPoem, false);
      }
    }
  }, [currentPoem, safeIndex, sortedPoems, hydratePoemContent]);

  const goToIndex = useCallback(
    (nextIdx: number, dir: number) => {
      if (sortedPoems.length === 0) return;
      const wrapped = (nextIdx + sortedPoems.length) % sortedPoems.length;
      setSwipeDirection(dir);
      setActiveIndex(wrapped);
      const target = sortedPoems[wrapped];
      if (target) {
        handledDeepLinkRef.current = target.id;
        onActivePoemChange?.(target.id);
      }
    },
    [sortedPoems, onActivePoemChange]
  );

  const handleSourceTabChange = useCallback(
    (nextTab: PoemSourceTab) => {
      if (nextTab === poemSourceTab) return;
      trackClick(
        `poetry_source:${nextTab}`,
        nextTab === 'author'
          ? 'Перемикач віршів: Мої вірші'
          : nextTab === 'community'
            ? 'Перемикач віршів: Стрічка віршів'
            : 'Перемикач віршів: Вірш тижня',
        'action'
      );
      setPoemSourceTab(nextTab);
      setSwipeDirection(nextTab === 'author' ? -1 : 1);
      setActiveIndex(0);
      if (nextTab === 'weekly') {
        setSelectedWeeklyIndex(0);
        handledDeepLinkRef.current = null;
        onActivePoemChange?.(null);
        return;
      }
      const nextPool = nextTab === 'author' ? authorPoems : communityPoems;
      const nextSorted = sortPoemsList(nextPool, sortBy);
      const firstPoem = nextSorted[0];
      if (firstPoem) {
        handledDeepLinkRef.current = firstPoem.id;
        onActivePoemChange?.(firstPoem.id);
      } else {
        handledDeepLinkRef.current = null;
        onActivePoemChange?.(null);
      }
    },
    [poemSourceTab, authorPoems, communityPoems, sortBy, onActivePoemChange]
  );

  const handleSortChange = useCallback(
    (nextSort: PoemSort) => {
      if (nextSort === sortBy) return;
      trackClick(
        `poetry_sort:${nextSort}`,
        `Сортування віршів: ${nextSort === 'newest' ? 'Найновіші' : 'За рейтингом'}`,
        'action'
      );
      setSortBy(nextSort);
      setSwipeDirection(nextSort === 'rating' ? 1 : -1);
      setActiveIndex(0);

      const nextList = sortPoemsList(activePool, nextSort);
      const firstPoem = nextList[0];
      if (firstPoem) {
        handledDeepLinkRef.current = firstPoem.id;
        onActivePoemChange?.(firstPoem.id);
      }
    },
    [activePool, sortBy, onActivePoemChange]
  );

  const handlePrev = useCallback(() => {
    if (immersionMode && typeof window !== 'undefined' && window.scrollY > 16) {
      window.scrollTo({ top: 0, behavior: prefersReducedMotion ? 'auto' : 'smooth' });
    }
    if (poemSourceTab === 'weekly') {
      if (weeklySorted.length <= 1) return;
      setSwipeDirection(-1);
      setSelectedWeeklyIndex((prev) => (prev - 1 + weeklySorted.length) % weeklySorted.length);
      return;
    }
    trackClick('action:poem_prev', 'Свайп / кнопка: Попередній вірш', 'action');
    goToIndex(safeIndex - 1, -1);
  }, [immersionMode, prefersReducedMotion, poemSourceTab, weeklySorted.length, goToIndex, safeIndex]);

  const handleNext = useCallback(() => {
    if (immersionMode && typeof window !== 'undefined' && window.scrollY > 16) {
      window.scrollTo({ top: 0, behavior: prefersReducedMotion ? 'auto' : 'smooth' });
    }
    if (poemSourceTab === 'weekly') {
      if (weeklySorted.length <= 1) return;
      setSwipeDirection(1);
      setSelectedWeeklyIndex((prev) => (prev + 1) % weeklySorted.length);
      return;
    }
    trackClick('action:poem_next', 'Свайп / кнопка: Наступний вірш', 'action');
    goToIndex(safeIndex + 1, 1);
  }, [immersionMode, prefersReducedMotion, poemSourceTab, weeklySorted.length, goToIndex, safeIndex]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape' && immersionMode && !zoomedPhotoUrl && !submitModalOpen) {
        onToggleImmersionMode?.();
        return;
      }
      if (e.key === 'ArrowLeft') {
        handlePrev();
      } else if (e.key === 'ArrowRight') {
        handleNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handlePrev, handleNext, immersionMode, zoomedPhotoUrl, submitModalOpen, onToggleImmersionMode]);

  const triggerSwipeNavigation = useCallback(
    (direction: 'prev' | 'next') => {
      const now = Date.now();
      if (now - lastSwipeTriggerRef.current < 300) return;
      lastSwipeTriggerRef.current = now;
      if (direction === 'next') {
        handleNext();
      } else {
        handlePrev();
      }
    },
    [handleNext, handlePrev]
  );

  const handleDragStart = () => {
    didDragRef.current = false;
  };

  const handleDrag = (_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (Math.abs(info.offset.x) > 8) {
      didDragRef.current = true;
    }
  };

  const handleDragEnd = (_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    const count = poemSourceTab === 'weekly' ? weeklySorted.length : sortedPoems.length;
    if (didDragRef.current) {
      window.setTimeout(() => {
        didDragRef.current = false;
      }, 60);
    }
    if (count <= 1 || isRatingDragging) return;
    if (info.offset.x < -36 || info.velocity.x < -220) {
      triggerSwipeNavigation('next');
    } else if (info.offset.x > 36 || info.velocity.x > 220) {
      triggerSwipeNavigation('prev');
    }
  };

  const handlePoemTouchStart = useCallback(
    (e: ReactTouchEvent<HTMLElement>) => {
      const count = poemSourceTab === 'weekly' ? weeklySorted.length : sortedPoems.length;
      if (count <= 1 || isRatingDragging || e.touches.length !== 1) {
        touchSwipeStartRef.current = null;
        return;
      }
      const target = e.target as HTMLElement | null;
      const blocked = Boolean(
        target?.closest(
          'input, textarea, select, iframe, [role="slider"], [data-no-poem-swipe="true"]'
        )
      );
      const touch = e.touches[0];
      touchSwipeStartRef.current = {
        x: touch.clientX,
        y: touch.clientY,
        time: Date.now(),
        blocked,
      };
    },
    [poemSourceTab, weeklySorted.length, sortedPoems.length, isRatingDragging]
  );

  const handlePoemTouchEnd = useCallback(
    (e: ReactTouchEvent<HTMLElement>) => {
      const start = touchSwipeStartRef.current;
      touchSwipeStartRef.current = null;
      if (!start || start.blocked || isRatingDragging || e.changedTouches.length !== 1) {
        return;
      }
      const touch = e.changedTouches[0];
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      const dt = Date.now() - start.time;
      if (dt <= 800 && Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        triggerSwipeNavigation(dx < 0 ? 'next' : 'prev');
      }
    },
    [isRatingDragging, triggerSwipeNavigation]
  );

  const handlePoemTouchCancel = useCallback(() => {
    touchSwipeStartRef.current = null;
  }, []);

  const getPoemShareUrl = (poemId: string) =>
`${window.location.origin}${window.location.pathname}#poetry/${encodeURIComponent(poemId)}`;

  const handleCopyPoem = async (poem: Poem) => {
    trackClick(`copy_poem:${poem.id}`,`Копіювання вірша: «${poem.title}»`,'action');
    const resolvedContent = poem.contentTruncated
      ? await hydratePoemContent(poem, false)
      : poem.content;
    const authorLabel =
      poem.isCommunity && poem.authorName ? poem.authorName : 'Андрій Даньків';
    const fullText =`${poem.title}\n\n${resolvedContent}\n\n— ${authorLabel}`;
    try {
      await navigator.clipboard.writeText(fullText);
      setCopiedId(poem.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Fallback ignored
    }
  };

  const handleToggleLike = async (poem: Poem) => {
    if (!guestUser) {
      onOpenAuthModal();
      return;
    }
    if (likeSubmittingId === poem.id) return;
    trackClick(`like_poem:${poem.id}`, `Вподобайка вірша: «${poem.title}»`, 'action');

    const prevLiked = likedPoemSet.has(poem.id);
    const nextLiked = !prevLiked;
    const prevLikedIds = Array.isArray(guestUser.likedPoemIds)
      ? guestUser.likedPoemIds
      : Array.from(likedPoemSet);
    const optimisticLikedIds = nextLiked
      ? Array.from(new Set([poem.id, ...prevLikedIds]))
      : prevLikedIds.filter((id) => id !== poem.id);
    const prevLikesCount = poem.likesCount ?? 0;
    const optimisticPoem: Poem = {
      ...poem,
      isLiked: nextLiked,
      likesCount: Math.max(0, prevLikesCount + (nextLiked ? 1 : -1)),
    };

    // Instant haptic, visual bloom & optimistic UI state
    triggerLikeHapticFeedback(nextLiked);
    setLikeAnimState((prev) => ({
      poemId: poem.id,
      key: (prev?.key ?? 0) + 1,
      phase: nextLiked ? 'like' : 'unlike',
    }));
    onPoemUpdated(optimisticPoem);
    if (onGuestUserUpdated) {
      onGuestUserUpdated({
        ...guestUser,
        likedPoemIds: optimisticLikedIds,
      });
    }

    const rollbackLike = () => {
      onPoemUpdated(poem);
      if (onGuestUserUpdated) {
        onGuestUserUpdated({
          ...guestUser,
          likedPoemIds: prevLikedIds,
        });
      }
    };

    setLikeSubmittingId(poem.id);
    try {
      let token = await getGuestToken?.();
      if (token?.startsWith('guest_v1.') && getGuestToken) {
        const refreshed = await getGuestToken(true);
        if (refreshed) token = refreshed;
      }
      if (!token) {
        rollbackLike();
        onOpenAuthModal();
        return;
      }
      let res = await fetch(`/api/poems/${encodeURIComponent(poem.id)}/like`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      });
      if (res.status === 401 && getGuestToken) {
        const refreshedToken = await getGuestToken(true);
        if (refreshedToken && refreshedToken !== token) {
          token = refreshedToken;
          res = await fetch(`/api/poems/${encodeURIComponent(poem.id)}/like`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
          });
        }
      }
      if (res.status === 401) {
        rollbackLike();
        onOpenAuthModal();
        return;
      }
      const result = await parseJsonResponseSafe<any>(res);
      const data = result.data || {};
      if (!result.ok) {
        rollbackLike();
        setRatingFeedback({
          poemId: poem.id,
          text: extractSafeApiError(result, 'Не вдалося оновити вподобайку.'),
          isError: true,
        });
        return;
      }
      if (data.poem) {
        onPoemUpdated(data.poem);
      }
      if (Array.isArray(data.likedPoemIds) && onGuestUserUpdated) {
        onGuestUserUpdated({
          ...guestUser,
          likedPoemIds: data.likedPoemIds,
        });
      }
    } catch {
      rollbackLike();
      setRatingFeedback({
        poemId: poem.id,
        text: 'Помилка з’єднання із сервером.',
        isError: true,
      });
    } finally {
      setLikeSubmittingId(null);
    }
  };

  const handleConfirmRating = async (poem: Poem, rating: number) => {
    if (!guestUser && !isAdmin) {
      onOpenAuthModal();
      return;
    }
    if (ratingSubmittingId === poem.id) return;
    const isChanging = poem.userRating !== null;
    trackClick(`rate_poem:${poem.id}`, `Підтвердження оцінки вірша: «${poem.title}»`, 'action');
    setRatingSubmittingId(poem.id);
    setRatingFeedback(null);
    try {
      const token =
        (await getGuestToken?.()) ||
        guestUser?.sessionToken ||
        (isAdmin ? await getAdminToken?.() : null) ||
        null;
      const result = await fetchJsonWithRetry<any>(`/api/poems/${encodeURIComponent(poem.id)}/rate`, {
        method: 'POST',
        credentials: 'include',
        retries: 1,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ rating }),
      });
      const data = result.data || {};
      if (data.poem) {
        onPoemUpdated(data.poem);
      }
      if (!result.ok) {
        setRatingFeedback({
          poemId: poem.id,
          text: extractSafeApiError(result, 'Не вдалося зберегти оцінку.'),
          isError: !data.alreadyRated,
        });
        return;
      }
      setPendingRating(null);
      setRatingFeedback({
        poemId: poem.id,
        text:
          data.updated || isChanging
            ? `Оцінку змінено на ${rating.toFixed(1)}.`
            : `Оцінку ${rating.toFixed(1)} підтверджено.`,
      });
    } catch {
      setRatingFeedback({
        poemId: poem.id,
        text: 'Помилка з’єднання із сервером.',
        isError: true,
      });
    } finally {
      setRatingSubmittingId(null);
    }
  };

  const handleWithdrawRating = async (poem: Poem) => {
    if (!guestUser && !isAdmin) {
      onOpenAuthModal();
      return;
    }
    if (ratingSubmittingId === poem.id) return;
    trackClick(`withdraw_poem_rate:${poem.id}`, `Відкликання оцінки вірша: «${poem.title}»`, 'action');
    setRatingSubmittingId(poem.id);
    setRatingFeedback(null);
    try {
      const sendWithdraw = async (authToken: string | null) => {
        const res = await fetch(`/api/poems/${encodeURIComponent(poem.id)}/rate`, {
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
      if (data.poem) {
        onPoemUpdated(data.poem);
      }
      if (!result.ok) {
        setRatingFeedback({
          poemId: poem.id,
          text: extractSafeApiError(result, 'Не вдалося відкликати оцінку.'),
          isError: true,
        });
        return;
      }
      setPendingRating(null);
      setRatingFeedback({
        poemId: poem.id,
        text: 'Вашу оцінку відкликано.',
      });
    } catch {
      setRatingFeedback({
        poemId: poem.id,
        text: 'Помилка з’єднання із сервером.',
        isError: true,
      });
    } finally {
      setRatingSubmittingId(null);
    }
  };

  const handleOpenSubmitModal = () => {
    trackClick('poetry:open_submit_modal', 'Кнопка: Запропонувати вірш', 'action');
    if (!guestUser) {
      onOpenAuthModal();
      return;
    }
    setSubmitModalOpen(true);
  };

  const handleOpenPublishedFromModal = useCallback(
    (poemId: string) => {
      const target = poems.find((p) => p.id === poemId);
      const targetTab: PoemSourceTab = target?.isCommunity ? 'community' : 'author';
      const pool = targetTab === 'community' ? communityPoems : authorPoems;
      const nextSorted = sortPoemsList(pool, sortBy);
      const idx = nextSorted.findIndex((p) => p.id === poemId);
      setPoemSourceTab(targetTab);
      if (idx !== -1) {
        setActiveIndex(idx);
        handledDeepLinkRef.current = poemId;
        onActivePoemChange?.(poemId);
      }
    },
    [poems, authorPoems, communityPoems, sortBy, onActivePoemChange]
  );

  const renderImmersionIcon = (floating: boolean) => (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`relative z-10 w-[18px] h-[18px] transition-transform duration-300 ${
        floating ? '' : 'group-hover:scale-110'
      }`}
    >
      <circle cx="12" cy="12" r="8.25" strokeOpacity={floating ? 0.55 : 0.45} strokeDasharray="3.2 2.8" />
      <circle
        cx="12"
        cy="12"
        r="5"
        className={floating ? '' : 'fill-[#38BDF8]/20'}
      />
    </svg>
  );

  const handleToggleImmersionClick = () => {
    trackClick(
      immersionMode ? 'poetry:immersion_off' : 'poetry:immersion_on',
      immersionMode ? 'Вихід із занурення в простір' : 'Занурення в простір вірша',
      'action'
    );
    onToggleImmersionMode?.();
  };

  return (
    <section id="poetry">
      {/* Immersion Toggle (slowly appears borderless & translucent when immersed) */}
      <AnimatePresence>
        {immersionMode && (
          <m.button
            key="poetry-immersion-floating"
            type="button"
            initial={{ opacity: 0 }}
            animate={{
              opacity: 0.42,
              transition: { duration: 1.8, delay: 0.45, ease: [0.22, 1, 0.36, 1] },
            }}
            exit={{
              opacity: 0,
              transition: { duration: 0.45, ease: [0.4, 0, 0.2, 1] },
            }}
            whileHover={{ opacity: 0.85, transition: { duration: 0.2 } }}
            whileFocus={{ opacity: 0.85, transition: { duration: 0.2 } }}
            onClick={handleToggleImmersionClick}
            aria-pressed={immersionMode}
            aria-label="Вийти із занурення в простір"
            title="Повернути елементи керування"
            className="fixed top-4 right-4 sm:top-6 sm:right-6 z-50 inline-flex items-center justify-center w-10 h-10 bg-transparent border-0 shadow-none ring-0 p-0 text-cream active:scale-[0.94] cursor-pointer"
          >
            {renderImmersionIcon(true)}
          </m.button>
        )}
      </AnimatePresence>

      {/* Top Switcher & Controls Bar (slowly dims out when entering immersion) */}
      <AnimatePresence initial={false}>
        {!immersionMode && (
          <m.div
            key="poetry-top-controls"
            initial={{ opacity: 0 }}
            animate={{
              opacity: 1,
              height: 'auto',
              marginBottom: 16,
              transition: { duration: 0.65, ease: [0.22, 1, 0.36, 1] },
            }}
            exit={{
              opacity: 0,
              height: 0,
              marginBottom: 0,
              overflow: 'hidden',
              pointerEvents: 'none',
              transition: {
                opacity: { duration: 1.4, ease: [0.22, 1, 0.36, 1] },
                height: { duration: 0.9, delay: 0.55, ease: [0.22, 1, 0.36, 1] },
                marginBottom: { duration: 0.9, delay: 0.55, ease: [0.22, 1, 0.36, 1] },
              },
            }}
            className="mb-4 space-y-3"
          >
          <div className="flex items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Джерело віршів"
            className="inline-flex items-center gap-0.5 sm:gap-1 p-1 rounded-xl bg-paper-sand dark:bg-night-card min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <button
              type="button"
              role="tab"
              aria-selected={poemSourceTab === 'author'}
              onClick={() => handleSourceTabChange('author')}
              className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                poemSourceTab === 'author'
                  ? 'bg-pear-pine-gradient text-white font-semibold shadow-2xs'
                  : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream'
              }`}
            >
              <span>Мої вірші</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={poemSourceTab === 'community'}
              onClick={() => handleSourceTabChange('community')}
              className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                poemSourceTab === 'community'
                  ? 'bg-pear-pine-gradient text-white font-semibold shadow-2xs'
                  : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream'
              }`}
            >
              <span>Стрічка</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={poemSourceTab === 'weekly'}
              onClick={() => handleSourceTabChange('weekly')}
              className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                poemSourceTab === 'weekly'
                  ? 'bg-pear-pine-gradient text-white font-semibold shadow-2xs'
                  : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream'
              }`}
            >
              <span>Вірш тижня</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleToggleImmersionClick}
              aria-pressed={immersionMode}
              aria-label="Занурення в простір"
              title="Занурення в простір"
              className="group relative overflow-hidden touch-surface inline-flex items-center justify-center w-10 h-10 rounded-xl bg-[linear-gradient(135deg,#071226_0%,#0F1F44_52%,#1D1442_100%)] text-[#BAE6FD] shadow-[0_6px_16px_-6px_rgba(7,18,38,0.8),0_0_14px_-4px_rgba(56,189,248,0.38),inset_0_1px_0_rgba(255,255,255,0.18)] hover:shadow-[0_8px_20px_-6px_rgba(7,18,38,0.92),0_0_20px_-2px_rgba(125,211,252,0.58),inset_0_1px_0_rgba(255,255,255,0.28)] hover:scale-105 active:scale-[0.94] transition-all duration-200 shrink-0 cursor-pointer"
            >
              <span
                aria-hidden="true"
                style={{
                  background: 'radial-gradient(circle, rgba(56, 189, 248, 0.34) 0%, transparent 72%)',
                }}
                className="pointer-events-none absolute -left-2 -top-2 w-8 h-8 rounded-full opacity-85 group-hover:opacity-100 transition-opacity duration-300"
              />
              <span
                aria-hidden="true"
                style={{
                  background: 'radial-gradient(circle, rgba(129, 140, 248, 0.3) 0%, transparent 72%)',
                }}
                className="pointer-events-none absolute -right-2 -bottom-2 w-8 h-8 rounded-full opacity-85 group-hover:opacity-100 transition-opacity duration-300"
              />
              <svg
                aria-hidden="true"
                viewBox="0 0 40 40"
                fill="none"
                className="pointer-events-none absolute inset-0 w-full h-full opacity-80 group-hover:opacity-100 transition-opacity duration-300"
              >
                <circle cx="8" cy="10" r="0.65" fill="#E0F2FE" opacity="0.8" />
                <circle cx="32" cy="9" r="0.8" fill="#FDE68A" opacity="0.85" className="animate-pulse" />
                <circle cx="10" cy="31" r="0.6" fill="#A5B4FC" opacity="0.7" />
                <circle cx="31" cy="31" r="0.7" fill="#7DD3FC" opacity="0.75" />
              </svg>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 -translate-x-full group-hover:translate-x-full transition-transform duration-700 ease-out bg-gradient-to-r from-transparent via-white/15 to-transparent"
              />
              {renderImmersionIcon(false)}
            </button>

            <button
              type="button"
              onClick={handleOpenSubmitModal}
              title="Запропонувати вірш"
              aria-label="Запропонувати вірш"
              className="w-10 h-10 inline-flex items-center justify-center rounded-xl bg-paper-sand dark:bg-night-card hover:bg-paper-sand dark:hover:bg-night-elevated text-ink dark:text-cream active:scale-[0.95] transition-all cursor-pointer shrink-0"
            >
              <Send className="w-4 h-4 text-pine dark:text-silver shrink-0" strokeWidth={1.85} />
            </button>
          </div>
          </div>

          {poemSourceTab !== 'weekly' && sortedPoems.length > 0 && (
            <div className="flex flex-nowrap items-center justify-end gap-1.5 sm:gap-3">
              <div
                className="inline-flex shrink-0 items-center gap-0.5 p-1 bg-paper-sand dark:bg-night-card rounded-xl"
                role="group"
                aria-label="Сортування віршів"
              >
                <button
                  type="button"
                  aria-pressed={sortBy === 'newest'}
                  onClick={() => handleSortChange('newest')}
                  className={`touch-surface min-h-[38px] sm:min-h-[40px] px-2 sm:px-3.5 py-1.5 sm:py-2 text-[11px] sm:text-xs rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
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
                  onClick={() => handleSortChange('rating')}
                  className={`touch-surface min-h-[38px] sm:min-h-[40px] px-2 sm:px-3.5 py-1.5 sm:py-2 text-[11px] sm:text-xs rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                    sortBy === 'rating'
                      ? 'bg-pear-pine-gradient text-white font-semibold shadow-xs'
                      : 'font-medium text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                  }`}
                >
                  За рейтингом
                </button>
              </div>
            </div>
          )}
        </m.div>
      )}
      </AnimatePresence>

      {poemSourceTab === 'weekly' ? (
        activeWeeklyWinner || currentWeekLeaderPoem ? (
          (() => {
            const snapshot = activeWeeklyWinner;
            const item = snapshot || currentWeekLeaderPoem!;
            const isFixedSnapshot = Boolean(snapshot);
            const periodText = snapshot
              ? snapshot.periodLabel
              : weeklyCurrentPeriod?.periodLabel || 'Поточний тиждень';
            const authorLabel = item.authorName || 'Читач';
            const sourceStillExists = snapshot?.sourcePoemId
              ? poems.some((p) => p.id === snapshot.sourcePoemId)
              : Boolean(currentWeekLeaderPoem);
            const targetLinkId = snapshot?.sourcePoemId || currentWeekLeaderPoem?.id || '';
            const scList =
              item.soundcloudTracks && item.soundcloudTracks.length > 0
                ? item.soundcloudTracks
                : item.soundcloudTrack
                  ? [item.soundcloudTrack]
                  : [];

            const activeVariants = immersionMode
              ? prefersReducedMotion
                ? REDUCED_IMMERSION_VARIANTS
                : IMMERSION_POEM_VARIANTS
              : SWIPE_VARIANTS;

            return (
              <div className={immersionMode ? 'min-h-[calc(100dvh-4.5rem)] flex flex-col' : ''}>
              <m.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                className={
                  immersionMode
                    ? 'relative flex-1 grid w-full items-center overflow-x-clip'
                    : 'relative overflow-visible'
                }
              >
                <AnimatePresence
                  mode={immersionMode ? 'sync' : 'popLayout'}
                  custom={swipeDirection}
                  initial={false}
                >
                  <m.article
                    key={item.id}
                    custom={swipeDirection}
                    variants={activeVariants}
                    initial="enter"
                    animate="center"
                    exit="exit"
                    transition={
                      immersionMode
                        ? undefined
                        : {
                            x: { duration: 0.36, ease: [0.22, 1, 0.36, 1] },
                            opacity: { duration: 0.28, ease: 'easeOut' },
                            scale: { duration: 0.36, ease: [0.22, 1, 0.36, 1] },
                          }
                    }
                    drag={isFixedSnapshot && weeklySorted.length > 1 ? 'x' : false}
                    dragConstraints={{ left: 0, right: 0 }}
                    dragElastic={0.18}
                    dragSnapToOrigin
                    dragMomentum={false}
                    dragDirectionLock
                    onDragStart={handleDragStart}
                    onDrag={handleDrag}
                    onDragEnd={handleDragEnd}
                    onTouchStart={handlePoemTouchStart}
                    onTouchEnd={handlePoemTouchEnd}
                    onTouchCancel={handlePoemTouchCancel}
                    style={
                      immersionMode
                        ? { color: '#F4F1EA' }
                        : activeTextColor
                          ? { color: activeTextColor }
                          : undefined
                    }
                    className={`select-text will-change-[transform,opacity] ${
                      immersionMode
                        ? 'rounded-2xl col-start-1 row-start-1 w-full bg-transparent flex flex-col justify-center px-2 sm:px-8 md:px-10 pt-8 pb-20 transition-colors duration-700 ease-out'
                        : `perf-card ${WEEKLY_ATMOSPHERIC_SURFACE_CLASS}`
                    } ${
                      isFixedSnapshot && weeklySorted.length > 1
                        ? 'cursor-grab active:cursor-grabbing'
                        : ''
                    }`}
                  >
                    {!immersionMode && <WeeklyAtmosphericBackdrop />}

                    <div
                      className={`relative z-10 ${
                        immersionMode
                          ? 'my-auto py-4 max-w-[58ch] w-full mx-auto'
                          : 'max-w-[58ch] w-full mx-auto'
                      }`}
                    >
                      {!immersionMode && (
                        <>
                          <div className="relative flex flex-col items-center text-center gap-1">
                            {((isFixedSnapshot && weeklySorted.length > 1) || (isAdmin && isFixedSnapshot && activeWeeklyWinner)) && (
                              <div className="sm:absolute sm:right-0 sm:top-0 mb-2.5 sm:mb-0 inline-flex items-center gap-1.5 shrink-0">
                                {isFixedSnapshot && weeklySorted.length > 1 && (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={handlePrev}
                                      aria-label="Попередній тиждень"
                                      className={WEEKLY_ICON_BTN_CLASS}
                                    >
                                      <ChevronLeft className="w-4 h-4" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={handleNext}
                                      aria-label="Наступний тиждень"
                                      className={WEEKLY_ICON_BTN_CLASS}
                                    >
                                      <ChevronRight className="w-4 h-4" />
                                    </button>
                                  </div>
                                )}

                                {isAdmin && isFixedSnapshot && activeWeeklyWinner && (
                                  confirmDeleteWeeklyId === activeWeeklyWinner.id ? (
                                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-rose-500/15 text-rose-700 dark:text-rose-300 text-xs">
                                      <button
                                        type="button"
                                        disabled={deletingWeeklyId === activeWeeklyWinner.id}
                                        onClick={() => void handleDeleteWeeklyPoem(activeWeeklyWinner.id)}
                                        className="font-semibold hover:underline cursor-pointer disabled:opacity-50"
                                      >
                                        {deletingWeeklyId === activeWeeklyWinner.id ? 'Видалення...' : 'Видалити'}
                                      </button>
                                      <span className="opacity-40">·</span>
                                      <button
                                        type="button"
                                        disabled={deletingWeeklyId === activeWeeklyWinner.id}
                                        onClick={() => setConfirmDeleteWeeklyId(null)}
                                        className="text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream cursor-pointer"
                                      >
                                        Ні
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteWeeklyId(activeWeeklyWinner.id)}
                                      title="Видалити вірш тижня"
                                      aria-label="Видалити вірш тижня"
                                      className={`${WEEKLY_ICON_BTN_CLASS} hover:text-rose-700 dark:hover:text-rose-400`}
                                    >
                                      <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                                    </button>
                                  )
                                )}
                              </div>
                            )}

                            <div className="sm:px-24 inline-flex items-center justify-center gap-1.5 text-xs font-semibold tracking-[0.02em] text-pine dark:text-[#BCD369]">
                              <Award className="w-3.5 h-3.5 shrink-0" strokeWidth={1.9} />
                              <span>
                                {isFixedSnapshot
                                  ? 'Вірш тижня · за підсумками оцінок'
                                  : 'Поточний тиждень · проміжний лідер'}
                              </span>
                            </div>
                            <p className="sm:px-24 text-xs font-mono tabular-nums text-ink-muted dark:text-parchment">
                              Період: {periodText}
                            </p>
                          </div>

                          <EditorialDiamondDivider className="my-5" />
                        </>
                      )}

                      <AnimatePresence initial={false}>
                        {!immersionMode && item.imageUrl && (
                          <m.div
                            key="weekly-poem-photo"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1, height: 'auto', marginBottom: 24, transition: { duration: 0.45 } }}
                            exit={{
                              opacity: 0,
                              height: 0,
                              marginBottom: 0,
                              overflow: 'hidden',
                              pointerEvents: 'none',
                            }}
                            className="mb-6 cursor-auto"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                if (didDragRef.current) return;
                                setZoomedPhotoUrl(item.imageUrl || null);
                              }}
                              aria-label={`Переглянути фото до вірша «${item.title}»`}
                              className="group relative block w-full rounded-2xl overflow-hidden bg-black/15 cursor-zoom-in shadow-[0_14px_34px_-16px_rgba(0,0,0,0.55)]"
                            >
                              <img
                                src={item.imageUrl}
                                alt={item.title}
                                width={800}
                                height={500}
                                loading="lazy"
                                decoding="async"
                                referrerPolicy="no-referrer"
                                className="w-full aspect-[16/10] max-h-[420px] object-cover mx-auto block transition-transform duration-300 group-hover:scale-[1.01]"
                              />
                              <span className="absolute right-3 bottom-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-black/72 text-white text-[11px] font-medium opacity-0 group-hover:opacity-100 transition-opacity">
                                <ZoomIn className="w-3.5 h-3.5" />
                                <span>Переглянути</span>
                              </span>
                            </button>
                          </m.div>
                        )}
                      </AnimatePresence>

                      <div
                        style={immersionMode ? { color: '#F4F1EA', opacity: 0.78 } : undefined}
                        className={`mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-medium ${
                          immersionMode
                            ? 'justify-between'
                            : 'justify-center text-ink-muted dark:text-parchment'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2">
                          {!immersionMode && item.authorPhotoUrl && (
                            <img
                              src={item.authorPhotoUrl}
                              alt={authorLabel}
                              width={20}
                              height={20}
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="w-5 h-5 rounded-full object-cover shrink-0"
                            />
                          )}
                          <span>{authorLabel}</span>
                          {item.cycle &&
                            item.cycle !== 'Вірші читачів' &&
                            item.cycle !== 'Стрічка віршів' && (
                              <span className="opacity-70">· {item.cycle}</span>
                            )}
                        </span>

                        {item.ratingCount > 0 && (
                          <>
                            {!immersionMode && <span aria-hidden="true" className="opacity-45">·</span>}
                            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                              <Star className="w-3.5 h-3.5 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                              <strong
                                className={
                                  immersionMode
                                    ? 'font-semibold'
                                    : 'font-semibold text-[#141A16] dark:text-[#F1EFE7]'
                                }
                              >
                                {item.ratingAverage.toFixed(1)}
                              </strong>
                              <span className="opacity-75">({item.ratingCount})</span>
                            </span>
                          </>
                        )}
                      </div>

                      <m.h2
                        initial={immersionMode && !prefersReducedMotion ? { opacity: 0, y: 5 } : false}
                        animate={{
                          opacity: 1,
                          y: 0,
                          transition: { duration: 0.56, ease: [0.16, 1, 0.3, 1] },
                        }}
                        style={immersionMode ? { color: '#F4F1EA' } : undefined}
                        className={`text-2xl md:text-[30px] font-semibold tracking-[-0.02em] leading-[1.2] mb-6 ${
                          immersionMode
                            ? ''
                            : 'text-center text-[#141A16] dark:text-[#F1EFE7]'
                        }`}
                      >
                        {item.title}
                      </m.h2>

                      <m.div
                        initial={immersionMode && !prefersReducedMotion ? { opacity: 0, y: 8 } : false}
                        animate={{
                          opacity: 1,
                          y: 0,
                          transition: { duration: 0.62, delay: immersionMode ? 0.06 : 0, ease: [0.16, 1, 0.3, 1] },
                        }}
                        style={immersionMode ? { color: '#EAE6DC' } : undefined}
                        className={`whitespace-pre-wrap ${
                          immersionMode
                            ? ''
                            : `text-[#242B26] dark:text-[#E5E2DA] ${
                                item.textAlign !== 'right' ? 'w-fit max-w-full mx-auto' : ''
                              }`
                        } ${
                          item.fontSize === 'sm'
                            ? 'text-sm md:text-base'
                            : item.fontSize === 'base'
                              ? 'text-base md:text-lg'
                              : item.fontSize === 'xl'
                                ? 'text-lg md:text-xl'
                                : item.fontSize === '2xl'
                                  ? 'text-xl md:text-2xl'
                                  : 'text-[17px] md:text-[18px]'
                        } ${
                          item.textAlign === 'center'
                            ? 'text-center'
                            : item.textAlign === 'right'
                              ? 'text-right'
                              : 'text-left'
                        } ${
                          item.lineSpacing === 'tight'
                            ? 'leading-snug'
                            : item.lineSpacing === 'normal'
                              ? 'leading-normal'
                              : item.lineSpacing === 'loose'
                                ? 'leading-[2.1]'
                                : 'leading-[1.75]'
                        }`}
                      >
                        {item.content}
                      </m.div>

                      {item.note && (
                        <m.p
                          initial={immersionMode && !prefersReducedMotion ? { opacity: 0, y: 6 } : false}
                          animate={{
                            opacity: immersionMode ? 0.72 : 1,
                            y: 0,
                            transition: { duration: 0.58, delay: immersionMode ? 0.12 : 0, ease: [0.16, 1, 0.3, 1] },
                          }}
                          style={immersionMode ? { color: '#EAE6DC' } : undefined}
                          className={`italic text-sm mt-6 ${
                            immersionMode
                              ? ''
                              : 'text-pine dark:text-silver'
                          } ${
                            item.textAlign === 'right'
                              ? 'text-right'
                              : immersionMode && item.textAlign === 'left'
                                ? 'text-left'
                                : 'text-center'
                          }`}
                        >
                          {item.note}
                        </m.p>
                      )}

                      {!immersionMode && (
                        <div className="mt-2">
                          <EditorialDiamondDivider className="my-6" />

                          {scList.length > 0 && (
                            <div className="mb-5">
                              <PoemSoundCloudPlayer
                                tracks={scList}
                                hasCustomBackground={true}
                                isDarkBackground={true}
                                textColor="#F1EFE7"
                              />
                            </div>
                          )}

                          {!isFixedSnapshot && (
                            <p className="text-xs sm:text-sm tracking-[0.015em] leading-relaxed text-ink-muted dark:text-parchment text-center mb-6">
                              Наприкінці тижня ({periodText}) вірш із найвищою оцінкою зі Стрічки буде автоматично скопійовано та зафіксовано тут.
                            </p>
                          )}

                          <div className="flex flex-wrap items-center justify-center gap-3">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={async () => {
                                  const text = `${item.title}\n\n${item.content}\n\n— ${authorLabel} (${periodText})`;
                                  try {
                                    await navigator.clipboard.writeText(text);
                                    setCopiedId(item.id);
                                    setTimeout(() => setCopiedId(null), 2000);
                                  } catch {
                                    // Ignore clipboard errors
                                  }
                                }}
                                title={copiedId === item.id ? 'Скопійовано' : 'Скопіювати вірш'}
                                aria-label="Скопіювати вірш"
                                className={`${WEEKLY_ICON_BTN_CLASS} w-10 h-10 ${
                                  copiedId === item.id
                                    ? 'bg-emerald-500/20 text-emerald-700 dark:text-silver'
                                    : ''
                                }`}
                              >
                                {copiedId === item.id ? (
                                  <Check className="w-4 h-4" strokeWidth={1.85} />
                                ) : (
                                  <Copy className="w-4 h-4" strokeWidth={1.75} />
                                )}
                              </button>

                              <ShareButton
                                title={`${item.title} — ${authorLabel}`}
                                text={`«${item.title}» (${periodText}) — ${authorLabel}`}
                                url={targetLinkId ? getPoemShareUrl(targetLinkId) : window.location.href}
                                variant="icon"
                                iconClassName={`${WEEKLY_ICON_BTN_CLASS} w-10 h-10`}
                              />
                            </div>

                            {sourceStillExists && targetLinkId && (
                              <CosmicHighlightButton
                                onClick={() => handleOpenPublishedFromModal(targetLinkId)}
                              >
                                <span>{isFixedSnapshot ? 'До вірша в Стрічці' : 'Оцінити в Стрічці'}</span>
                                <ArrowUpRight className="w-4 h-4" strokeWidth={1.85} />
                              </CosmicHighlightButton>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </m.article>
                </AnimatePresence>
              </m.div>

              {immersionMode && isFixedSnapshot && weeklySorted.length > 1 && (
                <nav
                  aria-label="Навігація віршами тижня в режимі занурення"
                  className="sticky bottom-5 z-30 mt-auto pt-3 flex items-center justify-center pointer-events-none"
                >
                  <div className="pointer-events-auto inline-flex items-center gap-2 p-1 rounded-2xl bg-[#070B14]/45 backdrop-blur-md shadow-[0_8px_24px_-8px_rgba(0,0,0,0.65)]">
                    <button
                      type="button"
                      onClick={handlePrev}
                      aria-label="Попередній вірш тижня"
                      className="touch-surface inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-white/[0.07] hover:bg-white/[0.16] text-xs font-medium text-[#F4F1EA]/80 hover:text-[#F4F1EA] active:scale-[0.97] transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <ChevronLeft className="w-4 h-4 shrink-0" strokeWidth={1.9} />
                      <span>Попередній</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleNext}
                      aria-label="Наступний вірш тижня"
                      className="touch-surface inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-white/[0.07] hover:bg-white/[0.16] text-xs font-medium text-[#F4F1EA]/80 hover:text-[#F4F1EA] active:scale-[0.97] transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <span>Наступний</span>
                      <ChevronRight className="w-4 h-4 shrink-0" strokeWidth={1.9} />
                    </button>
                  </div>
                </nav>
              )}
              </div>
            );
          })()
        ) : (
          <div className={`perf-card ${WEEKLY_ATMOSPHERIC_SURFACE_CLASS}`}>
            <WeeklyAtmosphericBackdrop />
            <div className="relative z-10 max-w-md mx-auto flex flex-col items-center text-center">
              <div className="inline-flex items-center justify-center w-11 h-11 rounded-2xl bg-pine/10 dark:bg-white/[0.07] text-pine dark:text-silver mb-4">
                <Award className="w-5 h-5" strokeWidth={1.8} />
              </div>
              <h3 className="text-lg sm:text-xl font-semibold text-[#141A16] dark:text-[#F1EFE7]">
                Вірш тижня ще формується
              </h3>
              {weeklyCurrentPeriod?.periodLabel && (
                <>
                  <EditorialDiamondDivider className="my-4" />
                  <p className="text-xs sm:text-sm font-mono text-ink-muted dark:text-parchment tabular-nums">
                    Період: {weeklyCurrentPeriod.periodLabel}
                  </p>
                </>
              )}
            </div>
          </div>
        )
      ) : (
        <>
          {sortedPoems.length === 0 && (
            <EmptySectionState
              className={immersionMode ? 'min-h-[calc(100dvh-6rem)] justify-center' : ''}
            />
          )}

      {currentPoem && (
        <div className={immersionMode ? 'min-h-[calc(100dvh-4.5rem)] flex flex-col' : ''}>
          <m.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
            className={
              immersionMode
                ? 'relative flex-1 grid w-full items-center overflow-x-clip'
                : 'relative overflow-visible'
            }
          >
            <AnimatePresence
              mode={immersionMode ? 'sync' : 'popLayout'}
              custom={swipeDirection}
              initial={false}
            >
              <m.article
                key={currentPoem.id}
                custom={swipeDirection}
                variants={
                  immersionMode
                    ? prefersReducedMotion
                      ? REDUCED_IMMERSION_VARIANTS
                      : IMMERSION_POEM_VARIANTS
                    : SWIPE_VARIANTS
                }
                initial="enter"
                animate="center"
                exit="exit"
                transition={
                  immersionMode
                    ? undefined
                    : {
                        x: { duration: 0.36, ease: [0.22, 1, 0.36, 1] },
                        opacity: { duration: 0.28, ease: 'easeOut' },
                        scale: { duration: 0.36, ease: [0.22, 1, 0.36, 1] },
                      }
                }
                drag={sortedPoems.length > 1 && !isRatingDragging ? 'x' : false}
                dragConstraints={{ left: 0, right: 0 }}
                dragElastic={0.18}
                dragSnapToOrigin
                dragMomentum={false}
                dragDirectionLock
                onDragStart={handleDragStart}
                onDrag={handleDrag}
                onDragEnd={handleDragEnd}
                onTouchStart={handlePoemTouchStart}
                onTouchEnd={handlePoemTouchEnd}
                onTouchCancel={handlePoemTouchCancel}
                style={
                  immersionMode
                    ? { color: '#F4F1EA' }
                    : activeTextColor
                      ? { color: activeTextColor }
                      : undefined
                }
                className={`rounded-2xl select-text will-change-[transform,opacity] ${
                  sortedPoems.length > 1 ? 'cursor-grab active:cursor-grabbing' : ''
                } ${
                  immersionMode
                    ? 'col-start-1 row-start-1 w-full bg-transparent flex flex-col justify-center px-2 sm:px-8 md:px-10 pt-8 pb-20 transition-colors duration-700 ease-out'
                    : `perf-card p-6 sm:p-8 md:p-10 transition-[color,background-color,padding] duration-[2000ms] ease-out ${
                        hasCustomSurface
                          ? 'bg-transparent'
                          : isHomeSurfaceTab
                            ? 'bg-white dark:bg-night-lift shadow-[0_18px_42px_-22px_rgba(24,48,33,0.28)] dark:shadow-[0_20px_46px_-20px_rgba(0,0,0,0.82)]'
                            : 'bg-white dark:bg-night-card'
                      }`
                }`}
              >
                {/* Poem Photo (slowly dims out during space immersion) */}
                <AnimatePresence initial={false}>
                  {!immersionMode && currentPoem.imageUrl && (
                    <m.div
                      key="poem-photo"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1, height: 'auto', marginBottom: 24, transition: { duration: 0.5 } }}
                      exit={{
                        opacity: 0,
                        height: 0,
                        marginBottom: 0,
                        overflow: 'hidden',
                        pointerEvents: 'none',
                        transition: {
                          opacity: { duration: 1.4, ease: [0.22, 1, 0.36, 1] },
                          height: { duration: 0.9, delay: 0.5, ease: [0.22, 1, 0.36, 1] },
                          marginBottom: { duration: 0.9, delay: 0.5, ease: [0.22, 1, 0.36, 1] },
                        },
                      }}
                      className="mb-6 cursor-auto w-screen relative left-1/2 -translate-x-1/2"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (didDragRef.current) return;
                          setZoomedPhotoUrl(currentPoem.imageUrl || null);
                        }}
                        aria-label={`Переглянути фото до вірша «${currentPoem.title}»`}
                      className="group relative block w-full overflow-hidden bg-black/10 cursor-zoom-in shadow-[0_12px_30px_-14px_rgba(0,0,0,0.42)]"
                    >
                      <img
                        src={currentPoem.imageUrl}
                        alt={currentPoem.title}
                        width={800}
                        height={500}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="w-full aspect-[16/10] max-h-[480px] object-cover mx-auto block transition-transform duration-300 group-hover:scale-[1.01]"
                      />
                      <span className="absolute right-3 bottom-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-black/72 text-white text-[11px] font-medium opacity-0 group-hover:opacity-100 transition-opacity">
                        <ZoomIn className="w-3.5 h-3.5" />
                        <span>Переглянути</span>
                      </span>
                    </button>
                  </m.div>
                )}
              </AnimatePresence>

              {/* Poem Title & Body */}
              <div
                className={`${
                  immersionMode
                    ? 'my-auto py-4 max-w-[58ch] w-full mx-auto'
                    : `${currentPoem.imageUrl ? 'pt-1 sm:pt-2' : 'pt-7 sm:pt-8'} pb-3 sm:pb-4 max-w-[58ch]`
                }`}
              >
                {currentPoem.isCommunity && (
                  <div
                    style={
                      immersionMode
                        ? { color: '#F4F1EA', opacity: 0.72 }
                        : activeTextColor
                          ? { color: activeTextColor, opacity: 0.86 }
                          : undefined
                    }
                    className={`mb-3 flex flex-wrap items-center gap-2 text-xs font-medium ${
                      immersionMode || activeTextColor ? '' : 'text-ink-muted dark:text-sandstone-light'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      {!immersionMode && currentPoem.authorPhotoUrl && (
                        <img
                          src={currentPoem.authorPhotoUrl}
                          alt={currentPoem.authorName || 'Читач'}
                          width={20}
                          height={20}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="w-5 h-5 rounded-full object-cover shrink-0"
                        />
                      )}
                      <span>{currentPoem.authorName || 'Читач'}</span>
                      {currentPoem.cycle &&
                        currentPoem.cycle !== 'Вірші читачів' &&
                        currentPoem.cycle !== 'Стрічка віршів' && (
                          <span className="opacity-70">· {currentPoem.cycle}</span>
                        )}
                    </span>
                  </div>
                )}

                <m.h2
                  initial={immersionMode && !prefersReducedMotion ? { opacity: 0, y: 5 } : false}
                  animate={{
                    opacity: 1,
                    y: 0,
                    transition: { duration: 0.56, ease: [0.16, 1, 0.3, 1] },
                  }}
                  style={
                    immersionMode
                      ? { color: '#F4F1EA' }
                      : activeTextColor
                        ? { color: activeTextColor }
                        : undefined
                  }
                  className={`text-2xl md:text-[30px] font-semibold tracking-[-0.02em] leading-[1.2] mb-5 ${
                    immersionMode || activeTextColor ? '' : 'text-ink dark:text-cream'
                  }`}
                >
                  {currentPoem.title}
                </m.h2>

                <m.div
                  initial={immersionMode && !prefersReducedMotion ? { opacity: 0, y: 8 } : false}
                  animate={{
                    opacity: 1,
                    y: 0,
                    transition: { duration: 0.62, delay: immersionMode ? 0.06 : 0, ease: [0.16, 1, 0.3, 1] },
                  }}
                  style={
                    immersionMode
                      ? { color: '#EAE6DC' }
                      : activeTextColor
                        ? { color: activeTextColor }
                        : undefined
                  }
                  className={`whitespace-pre-wrap ${
                    immersionMode || activeTextColor ? '' : 'text-ink dark:text-[#E5E2DA]'
                  } ${
                    currentPoem.fontSize === 'sm'
                      ? 'text-sm md:text-base'
                      : currentPoem.fontSize === 'base'
                        ? 'text-base md:text-lg'
                        : currentPoem.fontSize === 'xl'
                          ? 'text-lg md:text-xl'
                          : currentPoem.fontSize === '2xl'
                            ? 'text-xl md:text-2xl'
                            : 'text-[17px] md:text-[18px]'
                  } ${
                    currentPoem.textAlign === 'center'
                      ? 'text-center'
                      : currentPoem.textAlign === 'right'
                        ? 'text-right'
                        : 'text-left'
                  } ${
                    currentPoem.lineSpacing === 'tight'
                      ? 'leading-snug'
                      : currentPoem.lineSpacing === 'normal'
                        ? 'leading-normal'
                        : currentPoem.lineSpacing === 'loose'
                          ? 'leading-[2.1]'
                          : 'leading-[1.75]'
                  }`}
                >
                  {currentPoem.content}
                </m.div>

                {loadingFullPoemId === currentPoem.id && currentPoem.contentTruncated && (
                  <p className="mt-3 text-xs opacity-70 animate-pulse">
                    Завантаження повного тексту...
                  </p>
                )}

                {currentPoem.note && (
                  <m.p
                    initial={immersionMode && !prefersReducedMotion ? { opacity: 0, y: 6 } : false}
                    animate={{
                      opacity: immersionMode ? 0.72 : activeTextColor ? 0.82 : 1,
                      y: 0,
                      transition: { duration: 0.58, delay: immersionMode ? 0.12 : 0, ease: [0.16, 1, 0.3, 1] },
                    }}
                    style={
                      immersionMode
                        ? { color: '#EAE6DC' }
                        : activeTextColor
                          ? { color: activeTextColor }
                          : undefined
                    }
                    className={`italic text-sm mt-6 ${
                      immersionMode || activeTextColor ? '' : 'text-ink-muted dark:text-sandstone-light'
                    } ${
                      currentPoem.textAlign === 'center'
                        ? 'text-center'
                        : currentPoem.textAlign === 'right'
                          ? 'text-right'
                          : 'text-left'
                    }`}
                  >
                    {currentPoem.note}
                  </m.p>
                )}
              </div>

              {/* Integrated Views + Direct Inline Rating (slowly dims out during space immersion) */}
              <AnimatePresence initial={false}>
              {!immersionMode && (
              <m.div
                key="poem-interactive-footer"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, height: 'auto', transition: { duration: 0.5 } }}
                exit={{
                  opacity: 0,
                  height: 0,
                  overflow: 'hidden',
                  pointerEvents: 'none',
                  transition: {
                    opacity: { duration: 1.4, ease: [0.22, 1, 0.36, 1] },
                    height: { duration: 0.9, delay: 0.45, ease: [0.22, 1, 0.36, 1] },
                  },
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                className="-mx-6 sm:-mx-8 md:-mx-10 px-6 sm:px-8 md:px-10 -mb-6 sm:-mb-8 md:-mb-10 pb-6 sm:pb-8 md:pb-10 cursor-auto"
              >
                <div className="pt-4 space-y-4">
                  {/* SoundCloud Song Player (if attached) */}
                  {((currentPoem.soundcloudTracks && currentPoem.soundcloudTracks.length > 0) ||
                    currentPoem.soundcloudTrack) && (
                    <PoemSoundCloudPlayer
                      tracks={
                        currentPoem.soundcloudTracks && currentPoem.soundcloudTracks.length > 0
                          ? currentPoem.soundcloudTracks
                          : currentPoem.soundcloudTrack
                            ? [currentPoem.soundcloudTrack]
                            : []
                      }
                      hasCustomBackground={hasCustomSurface}
                      isDarkBackground={isDarkSurface}
                      textColor={activeTextColor}
                    />
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2.5 py-1">
                  {/* Direct Rating Integrated Inside the Poem (authorized) OR Sign-in Notice (guests) */}
                  {(() => {
                    const hasPendingRatingChange =
                      pendingRating !== null &&
                      (currentPoem.userRating === null ||
                        Math.abs(pendingRating - currentPoem.userRating) > 0.001);

                    return guestUser || isAdmin ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <SwipeStarRating
                        value={pendingRating ?? currentPoem.userRating ?? currentPoem.ratingAverage}
                        onChange={(val) => {
                          setPendingRating(val);
                          setRatingFeedback(null);
                        }}
                        onDraggingChange={setIsRatingDragging}
                        locked={ratingSubmittingId === currentPoem.id}
                        size="sm"
                        showValue="active"
                        ariaLabel={`Оцінити вірш «${currentPoem.title}» від 0.1 до 5.0`}
                      />

                      <div
                        style={activeTextColor ? { color: activeTextColor, opacity: 0.85 } : undefined}
                        className={`flex items-center gap-2 text-xs font-mono tabular-nums ${
                          activeTextColor ? '' : 'text-ink-muted dark:text-sandstone-light'
                        }`}
                      >
                        {hasPendingRatingChange ? (
                          <span
                            style={activeTextColor ? { color: activeTextColor } : undefined}
                            className={`font-semibold ${activeTextColor ? '' : 'text-pine dark:text-silver'}`}
                          >
                            Обрано · {pendingRating.toFixed(1)} / 5.0
                          </span>
                        ) : currentPoem.ratingCount > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <Star className="w-3 h-3 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                            <strong
                              style={activeTextColor ? { color: activeTextColor } : undefined}
                              className={`font-semibold ${activeTextColor ? '' : 'text-ink dark:text-cream'}`}
                            >
                              {currentPoem.ratingAverage.toFixed(1)}
                            </strong>
                            <span>({currentPoem.ratingCount})</span>
                          </span>
                        ) : (
                          <span>Оцінити</span>
                        )}

                        {currentPoem.userRating !== null && (
                          <>
                            <span aria-hidden="true" className="opacity-50">·</span>
                            <span
                              style={activeTextColor ? { color: activeTextColor } : undefined}
                              className={`font-medium ${activeTextColor ? '' : 'text-pine-deep dark:text-silver'}`}
                            >
                              Ваша: {currentPoem.userRating.toFixed(1)}
                            </span>
                            <button
                              type="button"
                              disabled={ratingSubmittingId === currentPoem.id}
                              onClick={() => handleWithdrawRating(currentPoem)}
                              title="Відкликати свою оцінку"
                              aria-label="Відкликати свою оцінку"
                              style={activeTextColor ? { color: activeTextColor } : undefined}
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-sans font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                                activeTextColor
                                  ? 'opacity-80 hover:opacity-100 hover:bg-white/10'
                                  : 'text-ink-muted dark:text-sandstone-light hover:text-rose-700 dark:hover:text-rose-400 hover:bg-rose-500/10'
                              }`}
                            >
                              <Trash2 className="w-3 h-3" strokeWidth={1.8} />
                              <span>Прибрати</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ) : null;
                  })()}
                  {!guestUser && !isAdmin && (
                    <div className="flex items-center gap-2.5 min-h-[24px]">
                      {currentPoem.ratingCount > 0 && (
                        <span
                          style={activeTextColor ? { color: activeTextColor, opacity: 0.88 } : undefined}
                          className={`inline-flex items-center gap-1 text-xs font-mono tabular-nums ${
                            activeTextColor ? '' : 'text-ink-muted dark:text-sandstone-light'
                          }`}
                        >
                          <Star className="w-3.5 h-3.5 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                          <strong
                            style={activeTextColor ? { color: activeTextColor } : undefined}
                            className={activeTextColor ? 'font-semibold' : 'text-ink dark:text-cream font-semibold'}
                          >
                            {currentPoem.ratingAverage.toFixed(1)}
                          </strong>
                          <span style={activeTextColor ? { color: activeTextColor, opacity: 0.75 } : undefined}>
                            ({currentPoem.ratingCount})
                          </span>
                        </span>
                      )}
                    </div>
                  )}

                  {/* Views Counter Aligned With Rating */}
                  <span
                    style={activeTextColor ? { color: activeTextColor, opacity: 0.85 } : undefined}
                    className={`inline-flex items-center gap-1.5 font-mono text-xs font-medium tabular-nums select-none shrink-0 ${
                      activeTextColor
                        ? ''
                        : 'text-ink-muted dark:text-sandstone-light'
                    }`}
                    title="Кількість переглядів"
                    aria-label={`Переглядів: ${currentPoem.viewsCount}`}
                  >
                    <PoemViewsIcon className="w-3.5 h-3.5 shrink-0" />
                    <span>{currentPoem.viewsCount}</span>
                  </span>
                </div>



                {ratingFeedback?.poemId === currentPoem.id && (
                  <p
                    className={`text-xs font-medium ${
                      ratingFeedback.isError
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-pine-deep dark:text-silver'
                    }`}
                  >
                    {ratingFeedback.text}
                  </p>
                )}

                {/* Bottom Action & Pagination Strip */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {(() => {
                      const isCurrentLiked = Boolean(
                        guestUser && likedPoemSet.has(currentPoem.id)
                      );
                      const label = guestUser
                        ? isCurrentLiked
                          ? 'Прибрати зі Вподобайок'
                          : 'Додати до Вподобайок'
                        : 'Увійдіть, щоб додати до Вподобайок';
                      const animForPoem =
                        likeAnimState?.poemId === currentPoem.id ? likeAnimState : null;
                      return (
                        <button
                          type="button"
                          data-haptic-like="true"
                          aria-busy={likeSubmittingId === currentPoem.id}
                          onClick={() => handleToggleLike(currentPoem)}
                          aria-pressed={isCurrentLiked}
                          aria-label={label}
                          style={
                            !isCurrentLiked && hasCustomSurface
                              ? actionIconStyle
                              : undefined
                          }
                          title={label}
                          className={`btn-editorial-icon relative overflow-visible ${
                            isCurrentLiked
                              ? 'bg-rose-500/15 dark:bg-rose-400/20 text-rose-600 dark:text-rose-400 hover:bg-rose-500/25 dark:hover:bg-rose-400/30 hover:text-rose-700 dark:hover:text-rose-300'
                              : ''
                          }`}
                        >
                          <HeartBloomIcon
                            liked={isCurrentLiked}
                            bloomKey={animForPoem?.key ?? 0}
                            phase={animForPoem?.phase ?? 'idle'}
                            className="w-4 h-4"
                            strokeWidth={1.8}
                          />
                        </button>
                      );
                    })()}

                    <button
                      type="button"
                      onClick={() => handleCopyPoem(currentPoem)}
                      title={copiedId === currentPoem.id ? 'Скопійовано' : 'Скопіювати вірш'}
                      aria-label="Скопіювати вірш"
                      style={
                        copiedId !== currentPoem.id && hasCustomSurface
                          ? actionIconStyle
                          : undefined
                      }
                      className={`btn-editorial-icon ${
                        copiedId === currentPoem.id
                          ? 'bg-emerald-50 dark:bg-night-elevated text-emerald-800 dark:text-silver hover:bg-emerald-100 dark:hover:bg-night-muted hover:text-emerald-900 dark:hover:text-[#FFFFFF]'
                          : ''
                      }`}
                    >
                      {copiedId === currentPoem.id ? (
                        <Check className="w-4 h-4" strokeWidth={1.85} />
                      ) : (
                        <Copy className="w-4 h-4" strokeWidth={1.75} />
                      )}
                    </button>

                    <ShareButton
                      title={`${currentPoem.title} — ${
                        currentPoem.isCommunity && currentPoem.authorName
                          ? currentPoem.authorName
                          : 'Андрій Даньків'
                      }`}
                      text={`«${currentPoem.title}» — вірш ${
                        currentPoem.isCommunity && currentPoem.authorName
                          ? currentPoem.authorName
                          : 'Андрія Даньківа'
                      }`}
                      url={getPoemShareUrl(currentPoem.id)}
                      variant="icon"
                      iconStyle={actionIconStyle}
                    />

                    <button
                      type="button"
                      onClick={() => setCommentsOpen((prev) => !prev)}
                      aria-expanded={commentsOpen}
                      title="Відгуки"
                      aria-label="Відгуки"
                      style={actionIconStyle}
                      className={`btn-editorial-icon ${
                        hasCustomSurface ? 'hover:opacity-95' : ''
                      }`}
                    >
                      <MessageSquare className="w-4 h-4" strokeWidth={1.75} />
                    </button>
                  </div>

                  {sortedPoems.length > 1 && (
                    <nav
                      aria-label="Перемикання віршів"
                      className="w-full sm:w-auto flex items-center justify-between sm:justify-end gap-1.5 sm:ml-auto shrink-0 pt-1 sm:pt-0"
                    >
                      <button
                        type="button"
                        onClick={handlePrev}
                        aria-label="Попередній вірш"
                        style={hasCustomSurface ? actionIconStyle : undefined}
                        className={`touch-surface inline-flex items-center justify-center gap-1 min-h-[40px] px-3 py-2 rounded-xl text-xs font-medium active:scale-[0.97] transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                          hasCustomSurface
                            ? 'hover:opacity-90'
                            : 'text-ink dark:text-cream bg-paper-warm dark:bg-night-surface hover:bg-paper-sand dark:hover:bg-night-soft'
                        }`}
                      >
                        <ChevronLeft className="w-4 h-4 shrink-0" strokeWidth={1.9} />
                        <span>Попередній</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleNext}
                        aria-label="Наступний вірш"
                        style={hasCustomSurface ? actionIconStyle : undefined}
                        className={`touch-surface inline-flex items-center justify-center gap-1 min-h-[40px] px-3 py-2 rounded-xl text-xs font-medium active:scale-[0.97] transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                          hasCustomSurface
                            ? 'hover:opacity-90'
                            : 'text-ink dark:text-cream bg-paper-warm dark:bg-night-surface hover:bg-paper-sand dark:hover:bg-night-soft'
                        }`}
                      >
                        <span>Наступний</span>
                        <ChevronRight className="w-4 h-4 shrink-0" strokeWidth={1.9} />
                      </button>
                    </nav>
                  )}
                </div>

                {!guestUser && !isAdmin && !commentsOpen && (
                  <div className="w-full flex flex-col items-center text-center gap-2.5 pt-4 pb-1">
                    <p
                      style={activeTextColor ? { color: activeTextColor, opacity: 0.88 } : undefined}
                      className={`text-xs sm:text-sm ${
                        activeTextColor ? '' : 'text-ink-muted dark:text-sandstone-light'
                      }`}
                    >
                      Щоб залишити оцінку або відгук
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        trackClick(`poem_rate_auth:${currentPoem.id}`, 'Увійти для оцінки вірша', 'action');
                        onOpenAuthModal();
                      }}
                      className="btn-editorial-primary w-full max-w-xs min-h-[42px] px-6 py-2.5 text-xs font-semibold justify-center"
                    >
                      Увійти
                    </button>
                  </div>
                )}

                {/* Relocated Unboxed Rating Confirmation Dock (Natural Thumb Zone & Standard Action Hierarchy) */}
                <AnimatePresence initial={false}>
                  {pendingRating !== null &&
                    (currentPoem.userRating === null ||
                      Math.abs(pendingRating - currentPoem.userRating) > 0.001) &&
                    !commentsOpen && (
                    <m.div
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 4 }}
                      transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                      className="pt-4"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                        {/* Primary Confirmation CTA (Top Full-Width Thumb Target on Mobile, Rightmost on Desktop) */}
                        <button
                          type="button"
                          disabled={ratingSubmittingId === currentPoem.id}
                          onClick={() => handleConfirmRating(currentPoem, pendingRating)}
                          className="touch-surface order-1 sm:order-3 w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[44px] sm:min-h-[40px] px-5 py-2 text-xs font-semibold tracking-[0.01em] text-white bg-emerald-600 hover:bg-emerald-700 active:scale-[0.97] rounded-xl shadow-[0_6px_16px_-8px_rgba(5,150,105,0.45)] transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-55 disabled:pointer-events-none"
                        >
                          <Check className="w-3.5 h-3.5" strokeWidth={2.2} />
                          <span>
                            {ratingSubmittingId === currentPoem.id
                              ? 'Збереження...'
                              : currentPoem.userRating !== null
                                ? 'Змінити оцінку'
                                : 'Підтвердити оцінку'}
                          </span>
                        </button>

                        {/* Secondary & Dismiss Actions (Balanced Row on Mobile, Split Left/Right on Desktop) */}
                        <div className="order-2 sm:contents flex items-center justify-between gap-2.5">
                          <button
                            type="button"
                            onClick={() => setPendingRating(null)}
                            className="touch-surface sm:order-1 inline-flex items-center justify-center min-h-[44px] sm:min-h-[40px] px-3.5 py-2 text-xs font-medium text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-paper dark:hover:bg-night-elevated rounded-xl transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Скасувати
                          </button>

                          <button
                            type="button"
                            onClick={() => setCommentsOpen(true)}
                            className="touch-surface sm:order-2 sm:ml-auto flex-1 sm:flex-none inline-flex items-center justify-center gap-2 min-h-[44px] sm:min-h-[40px] px-4 py-2 text-xs font-medium text-ink dark:text-cream bg-transparent hover:bg-paper dark:hover:bg-night-elevated active:scale-[0.97] rounded-xl transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.75} />
                            <span>Додати коментар</span>
                          </button>
                        </div>
                      </div>
                    </m.div>
                  )}
                </AnimatePresence>

                {/* Inline Collapsible Comments (Linked Directly with Poem Rating) */}
                {commentsOpen && (
                  <div className="pt-2">
                    <ReviewsBlock
                      targetType="poem"
                      targetId={currentPoem.id}
                      ratingAverage={currentPoem.ratingAverage}
                      ratingCount={currentPoem.ratingCount}
                      reviews={currentPoem.reviews}
                      guestUser={guestUser}
                      getGuestToken={getGuestToken}
                      isAdmin={isAdmin}
                      getAdminToken={getAdminToken}
                      onOpenAuthModal={onOpenAuthModal}
                      compact
                      hideRatingSummary
                      linkedRating={pendingRating}
                      onLinkedRatingChange={setPendingRating}
                      userHasRated={currentPoem.userRating !== null}
                      userRatingValue={currentPoem.userRating}
                      onWithdrawRating={() => handleWithdrawRating(currentPoem)}
                      withdrawingRating={ratingSubmittingId === currentPoem.id}
                      onReviewSubmitted={({ poem }) => {
                        if (poem) onPoemUpdated(poem);
                      }}
                    />
                  </div>
                )}
                </div>
              </m.div>
              )}
              </AnimatePresence>
            </m.article>
          </AnimatePresence>
        </m.div>

        {immersionMode && sortedPoems.length > 1 && (
          <nav
            aria-label="Навігація віршами в режимі занурення"
            className="sticky bottom-5 z-30 mt-auto pt-3 flex items-center justify-center pointer-events-none"
          >
            <div className="pointer-events-auto inline-flex items-center gap-2 p-1 rounded-2xl bg-[#070B14]/45 backdrop-blur-md shadow-[0_8px_24px_-8px_rgba(0,0,0,0.65)]">
              <button
                type="button"
                onClick={handlePrev}
                aria-label="Попередній вірш"
                className="touch-surface inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-white/[0.07] hover:bg-white/[0.16] text-xs font-medium text-[#F4F1EA]/80 hover:text-[#F4F1EA] active:scale-[0.97] transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4 shrink-0" strokeWidth={1.9} />
                <span>Попередній</span>
              </button>
              <button
                type="button"
                onClick={handleNext}
                aria-label="Наступний вірш"
                className="touch-surface inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-white/[0.07] hover:bg-white/[0.16] text-xs font-medium text-[#F4F1EA]/80 hover:text-[#F4F1EA] active:scale-[0.97] transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>Наступний</span>
                <ChevronRight className="w-4 h-4 shrink-0" strokeWidth={1.9} />
              </button>
            </div>
          </nav>
        )}
        </div>
      )}
        </>
      )}

      {/* Poem Photo Lightbox */}
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {zoomedPhotoUrl && (
              <m.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="fixed inset-0 z-[60] bg-black/90 flex flex-col items-center justify-center p-4 sm:p-6"
                onClick={() => setZoomedPhotoUrl(null)}
                role="dialog"
                aria-modal="true"
                aria-label="Перегляд фото вірша"
              >
                <button
                  type="button"
                  onClick={() => setZoomedPhotoUrl(null)}
                  aria-label="Закрити перегляд фото"
                  className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white inline-flex items-center justify-center cursor-pointer transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
                <img
                  src={zoomedPhotoUrl}
                  alt={surfacePoem?.title || 'Фото вірша'}
                  width={1200}
                  height={800}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onClick={(e) => e.stopPropagation()}
                  className="max-w-full max-h-[84vh] object-contain rounded-xl shadow-2xl"
                />
              </m.div>
            )}
          </AnimatePresence>,
          document.body
        )}

      <SubmitPoemModal
        isOpen={submitModalOpen}
        guestUser={guestUser}
        getGuestToken={getGuestToken}
        onClose={() => setSubmitModalOpen(false)}
        onOpenAuthModal={onOpenAuthModal}
        onOpenPublishedPoem={handleOpenPublishedFromModal}
      />
    </section>
  );
});
