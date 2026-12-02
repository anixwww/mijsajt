import {
  ArrowUpRight,
  BookMarked,
  Music2,
  Star,
  Tag,
} from 'lucide-react';
import { AnimatePresence, m, useReducedMotion } from 'motion/react';
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useViewportActivity } from '../hooks/useViewportActivity.ts';
import { useCatalogStore } from '../store/useCatalogStore.ts';
import {
  getEffectivePriceUah,
  normalizeHomeRepeatersConfig,
  parseStoreProductPromo,
  type BlogPost,
  type HomeFeedbackItem,
  type HomeRepeatersConfig,
  type Poem,
  type PoemImagePalette,
  type ProductType,
  type ProseTag,
  type ProseWork,
  type PurchasedAccess,
  type SectionId,
  type StoreProduct,
  type WeeklyPoemWinner,
} from '../types.ts';
import { trackClick } from '../utils/analytics.ts';
import { extractBlogFilmMeta, stripBlogMediaTokens } from '../utils/blogMedia.ts';
import { buildRepeaterRibbonColors, usePoemImagePalette } from '../utils/imagePalette.ts';
import { getProseTagPreset } from '../utils/proseTagColors.ts';
import { preserveFormattedText } from '../utils/textFormatting.ts';
import { EditorialImage } from './EditorialImage.tsx';
import { getProductPromoSummary, ProductPriceDisplay } from './ProductPromoDisplay.tsx';
import { PromoCountdown } from './PromoCountdown.tsx';

interface HomeShowcaseSectionProps {
  poems: Poem[];
  weeklyPoems?: WeeklyPoemWinner[];
  prose: ProseWork[];
  proseTags?: ProseTag[];
  blog: BlogPost[];
  products: StoreProduct[];
  recentFeedback: HomeFeedbackItem[];
  homeRepeaters?: HomeRepeatersConfig;
  catalogLoaded: boolean;
  cartIds: string[];
  unlockedMap: Record<string, PurchasedAccess>;
  onNavigateSection: (section: SectionId) => void;
  onOpenPoem: (poemId: string) => void;
  onOpenProse: (proseId: string) => void;
  onOpenBlog: (postId: string) => void;
  onOpenProduct: (productId: string) => void;
  onAddToCart: (productId: string) => void;
  onOpenLibrary: () => void;
  quickActionsNode?: ReactNode;
}

function getProductTypeLabel(type: ProductType): string {
  switch (type) {
    case 'ebook':
      return 'Електронна книга';
    case 'paper_book':
      return 'Паперова книга';
    case 'wip_gdoc':
      return 'Google Документ';
    case 'poem_frame':
      return 'Скляна антирамка';
    case 'painting':
      return 'Оригінальна картина';
  }
}

function getProseWordsCount(work: ProseWork): number {
  if (typeof work.totalWords === 'number' && Number.isFinite(work.totalWords) && work.totalWords > 0) {
    return Math.round(work.totalWords);
  }
  const sources = [
    work.content || work.previewText || work.excerpt || '',
    ...(work.chapters || []).map((c) => c.content || ''),
  ];
  return sources.reduce((acc, text) => {
    const trimmed = text.trim();
    if (!trimmed) return acc;
    return acc + trimmed.split(/\s+/).length;
  }, 0);
}

function formatUkrainianWords(count: number): string {
  const abs = Math.abs(Math.floor(count));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  let unit = 'слів';
  if (mod100 < 11 || mod100 > 14) {
    if (mod10 === 1) unit = 'слово';
    else if (mod10 >= 2 && mod10 <= 4) unit = 'слова';
  }
  return `${abs.toLocaleString('uk-UA')} ${unit}`;
}

function interleaveAdminAndUserWorks<T>(
  items: T[],
  isUserWork: (item: T) => boolean
): T[] {
  const adminItems: T[] = [];
  const userItems: T[] = [];
  for (const item of items) {
    if (isUserWork(item)) userItems.push(item);
    else adminItems.push(item);
  }
  if (adminItems.length === 0 || userItems.length === 0) {
    return items;
  }
  const result: T[] = [];
  const maxLen = Math.max(adminItems.length, userItems.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (i < adminItems.length) result.push(adminItems[i]);
    if (i < userItems.length) result.push(userItems[i]);
  }
  return result;
}

interface VitrineSlide {
  id: string;
  meta?: ReactNode | ((hasCustomText: boolean) => ReactNode);
  metaPosition?: 'top' | 'below-title' | 'bottom';
  title: string;
  titleBadge?: ReactNode | ((hasCustomText: boolean, customTextColor?: string) => ReactNode);
  body?: string;
  preserveLines?: boolean;
  smoothScrollBody?: boolean;
  thumbnailUrl?: string;
  thumbnailUrls?: string[];
  storedPalette?: PoemImagePalette;
  topCornerBadge?: ReactNode;
  onOpen: () => void;
}

type RepeaterTone = 'emerald' | 'amber' | 'rose' | 'sky';
type RepeaterBleedEdge = 'left' | 'right';

const REPEATER_TONE_STYLES: Record<
  RepeaterTone,
  {
    ribbonBg: string;
    headerText: string;
    progressTrack: string;
    progressBar: string;
  }
> = {
  emerald: {
    ribbonBg:
      'bg-gradient-to-r from-emerald-600/20 to-emerald-600/10 dark:from-emerald-500/28 dark:to-emerald-500/12',
    headerText: 'text-emerald-950 dark:text-emerald-200 hover:opacity-85',
    progressTrack: 'bg-emerald-950/10 dark:bg-emerald-300/10',
    progressBar: 'bg-emerald-600/60 dark:bg-emerald-300/70',
  },
  amber: {
    ribbonBg:
      'bg-gradient-to-l from-amber-500/22 to-amber-500/10 dark:from-amber-500/28 dark:to-amber-500/12',
    headerText: 'text-amber-950 dark:text-amber-200 hover:opacity-85',
    progressTrack: 'bg-amber-950/10 dark:bg-amber-300/10',
    progressBar: 'bg-amber-600/60 dark:bg-amber-300/70',
  },
  rose: {
    ribbonBg:
      'bg-gradient-to-r from-rose-600/20 to-rose-600/10 dark:from-rose-500/28 dark:to-rose-500/12',
    headerText: 'text-rose-950 dark:text-rose-200 hover:opacity-85',
    progressTrack: 'bg-rose-950/10 dark:bg-rose-300/10',
    progressBar: 'bg-rose-600/60 dark:bg-rose-300/70',
  },
  sky: {
    ribbonBg:
      'bg-gradient-to-l from-sky-600/20 to-sky-600/10 dark:from-sky-500/28 dark:to-sky-500/12',
    headerText: 'text-sky-950 dark:text-sky-200 hover:opacity-85',
    progressTrack: 'bg-sky-950/10 dark:bg-sky-300/10',
    progressBar: 'bg-sky-600/60 dark:bg-sky-300/70',
  },
};

interface WorkGlassVitrineProps {
  sectionLabel: string;
  slides: VitrineSlide[];
  autoIntervalMs: number;
  catalogLoaded: boolean;
  tone: RepeaterTone;
  bleedEdge: RepeaterBleedEdge;
  onOpenSection?: () => void;
}

function WorkGlassVitrine({
  sectionLabel,
  slides,
  autoIntervalMs,
  catalogLoaded,
  tone,
  bleedEdge,
  onOpenSection,
}: WorkGlassVitrineProps) {
  const prefersReducedMotion = useReducedMotion();
  const vitrineRef = useRef<HTMLDivElement | null>(null);
  const vitrineActivity = useViewportActivity(vitrineRef);
  const [slideIndex, setSlideIndex] = useState(0);
  const [activeSlidePhotoTick, setActiveSlidePhotoTick] = useState(0);

  const total = slides.length;
  const safeIndex = total > 0 ? slideIndex % total : 0;
  const roundIndex = total > 0 ? Math.floor(slideIndex / total) : 0;
  const activeSlide = slides[safeIndex] ?? null;

  const activeThumbnailList = useMemo(() => {
    if (!activeSlide) return [];
    if (activeSlide.thumbnailUrls && activeSlide.thumbnailUrls.length > 0) {
      return activeSlide.thumbnailUrls;
    }
    return activeSlide.thumbnailUrl ? [activeSlide.thumbnailUrl] : [];
  }, [activeSlide]);

  const activeThumbStep =
    total <= 1 ? activeSlidePhotoTick : roundIndex + activeSlidePhotoTick;
  const activeThumbnailUrl =
    activeThumbnailList.length > 0
      ? activeThumbnailList[activeThumbStep % activeThumbnailList.length]
      : undefined;

  const isPrimarySlidePhoto =
    Boolean(activeThumbnailUrl) && activeThumbnailUrl === activeThumbnailList[0];
  const photoPalette = usePoemImagePalette(
    activeThumbnailUrl,
    isPrimarySlidePhoto ? activeSlide?.storedPalette : undefined
  );
  const dynamicRibbonTheme = useMemo(
    () =>
      activeThumbnailUrl
        ? buildRepeaterRibbonColors(photoPalette, bleedEdge)
        : null,
    [activeThumbnailUrl, photoPalette, bleedEdge]
  );

  useEffect(() => {
    setSlideIndex(0);
    setActiveSlidePhotoTick(0);
  }, [total]);

  useEffect(() => {
    setActiveSlidePhotoTick(0);
  }, [safeIndex]);

  useEffect(() => {
    if (total <= 1 || !vitrineActivity.isActive) return;
    const timer = window.setInterval(() => {
      setSlideIndex((prev) => prev + 1);
    }, autoIntervalMs);
    return () => window.clearInterval(timer);
  }, [total, autoIntervalMs, vitrineActivity.isActive]);

  const photoIntervalMs =
    total <= 1
      ? Math.min(autoIntervalMs, 5200)
      : Math.max(2600, Math.floor(autoIntervalMs / Math.min(Math.max(activeThumbnailList.length, 2), 4)));

  useEffect(() => {
    if (activeThumbnailList.length <= 1 || !vitrineActivity.isActive) return;
    const timer = window.setInterval(() => {
      setActiveSlidePhotoTick((prev) => prev + 1);
    }, photoIntervalMs);
    return () => window.clearInterval(timer);
  }, [activeThumbnailList.length, photoIntervalMs, vitrineActivity.isActive]);

  const toneConfig = REPEATER_TONE_STYLES[tone];
  const bleedPositionClass =
    bleedEdge === 'left'
      ? '-left-[100vw] -right-[100vw] sm:right-0 sm:rounded-r-lg'
      : '-left-[100vw] -right-[100vw] sm:-left-3 sm:rounded-l-lg';

  const headerNode = (
    <div className="relative grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 py-2 sm:py-2.5">
      <span
        aria-hidden="true"
        style={
          dynamicRibbonTheme
            ? { backgroundImage: dynamicRibbonTheme.ribbonBackground }
            : undefined
        }
        className={`pointer-events-none absolute inset-y-0 transition-[background-image,background-color] duration-500 ${bleedPositionClass} ${
          dynamicRibbonTheme ? '' : toneConfig.ribbonBg
        }`}
      />

      <span aria-hidden="true" className="min-w-0" />

      <div className="relative z-10 justify-self-center min-w-0 max-w-full">
        {onOpenSection ? (
          <button
            type="button"
            onClick={onOpenSection}
            aria-label={`Перейти в розділ «${sectionLabel}»`}
            style={
              dynamicRibbonTheme ? { color: dynamicRibbonTheme.textColor } : undefined
            }
            className={`group/sec inline-flex items-center justify-center gap-1 max-w-full text-[11px] sm:text-xs font-semibold uppercase tracking-[0.12em] whitespace-nowrap transition-[color,opacity] duration-300 cursor-pointer focus-visible:outline-2 focus-visible:outline-pine dark:focus-visible:outline-silver ${
              dynamicRibbonTheme ? 'hover:opacity-85' : toneConfig.headerText
            }`}
          >
            <span className="truncate">{sectionLabel}</span>
            <ArrowUpRight
              className="w-3.5 h-3.5 shrink-0 opacity-80 group-hover/sec:translate-x-0.5 group-hover/sec:-translate-y-0.5 transition-transform"
              strokeWidth={2.1}
              aria-hidden="true"
            />
          </button>
        ) : (
          <span
            style={
              dynamicRibbonTheme ? { color: dynamicRibbonTheme.textColor } : undefined
            }
            className={`inline-flex items-center justify-center max-w-full text-[11px] sm:text-xs font-semibold uppercase tracking-[0.12em] whitespace-nowrap transition-colors duration-300 ${
              dynamicRibbonTheme ? '' : toneConfig.headerText
            }`}
          >
            <span className="truncate">{sectionLabel}</span>
          </span>
        )}
      </div>

      <div
        className={`relative z-10 justify-self-end flex items-center gap-1.5 min-w-0 ${
          bleedEdge === 'left' ? 'sm:pr-3' : ''
        }`}
      >
        {activeSlide?.topCornerBadge && (
          <div className="flex items-center gap-1.5 min-w-0">
            {activeSlide.topCornerBadge}
          </div>
        )}
        {!activeSlide?.topCornerBadge && total > 1 && (
          <span
            aria-hidden="true"
            style={
              dynamicRibbonTheme ? { color: dynamicRibbonTheme.textColor } : undefined
            }
            className={`font-mono text-[10.5px] tabular-nums opacity-70 whitespace-nowrap transition-colors duration-300 ${
              dynamicRibbonTheme ? '' : toneConfig.headerText
            }`}
          >
            {safeIndex + 1} / {total}
          </span>
        )}
      </div>

      {(total > 1 || activeThumbnailList.length > 1) && vitrineActivity.isActive && (
        <div
          aria-hidden="true"
          style={
            dynamicRibbonTheme ? { backgroundColor: dynamicRibbonTheme.trackColor } : undefined
          }
          className={`pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] overflow-hidden transition-colors duration-300 ${
            dynamicRibbonTheme ? '' : toneConfig.progressTrack
          }`}
        >
          <m.div
            key={
              total > 1
                ? `progress-${sectionLabel}-${safeIndex}`
                : `progress-${sectionLabel}-photo-${activeSlidePhotoTick}`
            }
            initial={{ scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={{ duration: (total > 1 ? autoIntervalMs : photoIntervalMs) / 1000, ease: 'linear' }}
            style={{
              transformOrigin: 'left',
              ...(dynamicRibbonTheme ? { backgroundColor: dynamicRibbonTheme.barColor } : {}),
            }}
            className={`h-full w-full transition-colors duration-300 ${
              dynamicRibbonTheme ? '' : toneConfig.progressBar
            }`}
          />
        </div>
      )}
    </div>
  );

  if (!catalogLoaded && total === 0) {
    return (
      <div ref={vitrineRef} aria-label={sectionLabel} className="flex flex-col">
        {headerNode}
        <div className="pt-3.5 pb-1 space-y-2.5 h-[126px] sm:h-[132px]">
          <div className="h-5 w-4/5 rounded bg-ink/10 dark:bg-white/12" />
          <div className="h-3.5 w-2/5 rounded bg-ink/8 dark:bg-white/[0.08]" />
          <div className="h-9 w-full rounded bg-ink/6 dark:bg-white/[0.06]" />
        </div>
      </div>
    );
  }

  const rawMeta = activeSlide?.meta;
  const renderedMeta: ReactNode =
    typeof rawMeta === 'function' ? rawMeta(false) : rawMeta;
  const rawTitleBadge = activeSlide?.titleBadge;
  const renderedTitleBadge: ReactNode =
    typeof rawTitleBadge === 'function' ? rawTitleBadge(false) : rawTitleBadge;

  const fadeEase = [0.45, 0, 0.55, 1] as const;
  const fadeDuration = prefersReducedMotion ? 0.2 : 1.15;

  return (
    <div
      ref={vitrineRef}
      aria-label={sectionLabel}
      className={`${vitrineActivity.isActive ? '' : 'vitrine-paused '}flex flex-col`}
    >
      {headerNode}

      {activeSlide && (
        <div className="relative z-10 grid w-full h-[126px] sm:h-[132px] overflow-hidden">
          <AnimatePresence initial={false} mode="sync">
            <m.div
              key={`${sectionLabel}-${activeSlide.id}-${safeIndex}`}
              initial={{ opacity: 0 }}
              animate={{
                opacity: 1,
                transition: { duration: fadeDuration, ease: fadeEase },
              }}
              exit={{
                opacity: 0,
                transition: { duration: fadeDuration, ease: fadeEase },
              }}
              className="col-start-1 row-start-1 flex items-start justify-between w-full h-full min-w-0 pt-3 sm:pt-3.5 will-change-[opacity]"
            >
              <button
                type="button"
                onClick={activeSlide.onOpen}
                className="group/item flex-1 min-w-0 h-full flex items-start justify-between gap-3.5 text-left overflow-hidden cursor-pointer focus-visible:outline-2 focus-visible:outline-pine dark:focus-visible:outline-silver"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  {renderedMeta &&
                    activeSlide.metaPosition !== 'below-title' &&
                    activeSlide.metaPosition !== 'bottom' && (
                      <div
                        className={`flex items-center gap-x-1.5 gap-y-0.5 text-[11px] tabular-nums text-ink-muted dark:text-parchment ${
                          activeSlide.smoothScrollBody ? 'flex-nowrap min-w-0 overflow-hidden' : 'flex-wrap'
                        }`}
                      >
                        {renderedMeta}
                      </div>
                    )}

                  {renderedTitleBadge ? (
                    <div className="flex items-center gap-2 min-w-0">
                      <h3 className="font-serif tracking-[-0.015em] leading-snug line-clamp-1 min-w-0 text-base sm:text-[17px] font-semibold text-pine-night dark:text-[#F4F1EA] group-hover/item:text-pine dark:group-hover/item:text-white transition-colors duration-150">
                        {activeSlide.title}
                      </h3>
                      {renderedTitleBadge}
                    </div>
                  ) : (
                    <h3
                      className={`font-serif tracking-[-0.015em] leading-snug line-clamp-1 transition-colors duration-150 ${
                        !activeSlide.body && !renderedMeta
                          ? 'text-[15px] sm:text-base font-normal italic text-ink-muted dark:text-parchment group-hover/item:text-pine-night dark:group-hover/item:text-cream'
                          : 'text-base sm:text-[17px] font-semibold text-pine-night dark:text-[#F4F1EA] group-hover/item:text-pine dark:group-hover/item:text-white'
                      }`}
                    >
                      {activeSlide.title}
                    </h3>
                  )}

                  {renderedMeta && activeSlide.metaPosition === 'below-title' && (
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] tabular-nums text-ink-muted dark:text-parchment">
                      {renderedMeta}
                    </div>
                  )}

                  {activeSlide.body &&
                    (activeSlide.smoothScrollBody ? (
                      (() => {
                        const lineCount = activeSlide.body
                          .split('\n')
                          .filter((l) => l.trim().length > 0).length;
                        const shouldAnimate =
                          !prefersReducedMotion &&
                          !vitrineActivity.reducedMotion &&
                          (lineCount > 2 || activeSlide.body.length > 75);
                        const durationSec = Math.max(10, Math.min(45, lineCount * 2.2));
                        const boxHeightClass = activeSlide.meta
                          ? 'h-[62px] sm:h-[66px]'
                          : 'h-[82px] sm:h-[86px]';
                        const poemTextClass =
                          'text-[13.5px] leading-[1.6] font-serif italic whitespace-pre-wrap text-[#444440] dark:text-parchment';

                        if (!shouldAnimate) {
                          return (
                            <div
                              aria-label={activeSlide.body}
                              className={`relative overflow-hidden ${boxHeightClass}`}
                            >
                              <div className={poemTextClass}>
                                {activeSlide.body}
                              </div>
                            </div>
                          );
                        }

                        return (
                          <div
                            aria-label={activeSlide.body}
                            className={`relative overflow-hidden ${boxHeightClass}`}
                            style={{
                              maskImage:
                                'linear-gradient(to bottom, transparent 0%, black 7%, black 84%, transparent 100%)',
                              WebkitMaskImage:
                                'linear-gradient(to bottom, transparent 0%, black 7%, black 84%, transparent 100%)',
                            }}
                          >
                            <div
                              className="vitrine-poem-scroll flex flex-col"
                              style={{
                                ['--poem-scroll-duration' as string]: `${durationSec}s`,
                              }}
                            >
                              <div className={`${poemTextClass} pb-6`}>
                                {activeSlide.body}
                              </div>
                              <div
                                aria-hidden="true"
                                className={`vitrine-poem-scroll-dup ${poemTextClass} pb-6`}
                              >
                                {activeSlide.body}
                              </div>
                            </div>
                          </div>
                        );
                      })()
                    ) : (
                      <p
                        className={`text-[13px] leading-relaxed text-[#444440] dark:text-parchment ${
                          activeSlide.metaPosition === 'below-title' ? 'line-clamp-2' : 'line-clamp-2'
                        } ${
                          activeSlide.preserveLines ? 'font-serif italic whitespace-pre-wrap' : ''
                        }`}
                      >
                        {activeSlide.body}
                      </p>
                    ))}

                  {renderedMeta && activeSlide.metaPosition === 'bottom' && (
                    <div className="pt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] tabular-nums max-h-[38px] overflow-hidden text-ink-muted dark:text-parchment">
                      {renderedMeta}
                    </div>
                  )}
                </div>

                {activeThumbnailUrl && (
                  <div className="relative w-[84px] h-[106px] sm:w-[96px] sm:h-[112px] rounded-lg overflow-hidden shrink-0">
                    <AnimatePresence initial={false} mode="sync">
                      <m.div
                        key={`${sectionLabel}-thumb-${activeSlide.id}-${activeThumbnailUrl}`}
                        initial={{ opacity: 0 }}
                        animate={{
                          opacity: 1,
                          transition: { duration: fadeDuration, ease: fadeEase },
                        }}
                        exit={{
                          opacity: 0,
                          transition: { duration: fadeDuration, ease: fadeEase },
                        }}
                        className="absolute inset-0 w-full h-full will-change-[opacity]"
                      >
                        <EditorialImage
                          src={activeThumbnailUrl}
                          alt={activeSlide.title}
                          titleFallback={activeSlide.title}
                          aspectClassName="w-full h-full"
                          className="w-full h-full group-hover/item:scale-105 transition-transform duration-300"
                        />
                      </m.div>
                    </AnimatePresence>
                  </div>
                )}
              </button>
            </m.div>
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}

export const HomeShowcaseSection = memo(function HomeShowcaseSection({
  poems,
  weeklyPoems = [],
  prose,
  proseTags = [],
  blog,
  products,
  homeRepeaters,
  catalogLoaded,
  onNavigateSection,
  onOpenPoem,
  onOpenProse,
  onOpenBlog,
  onOpenProduct,
  quickActionsNode,
}: HomeShowcaseSectionProps) {
  const repeatersConfig = useMemo(
    () => normalizeHomeRepeatersConfig(homeRepeaters),
    [homeRepeaters]
  );

  // Ретранслятор віршів: по колу чергує найновіший вірш адміна та «Вірш тижня»
  const newestAdminPoem = useMemo(
    () => poems.find((p) => !p.isCommunity) ?? null,
    [poems]
  );

  const weeklyPoemEntry = useMemo(() => {
    const weeklySorted = [...weeklyPoems].sort((a, b) =>
      b.periodStart.localeCompare(a.periodStart)
    );
    if (weeklySorted.length > 0) {
      return { kind: 'winner' as const, winner: weeklySorted[0] };
    }
    const ratedCommunity = poems.filter((p) => Boolean(p.isCommunity) && p.ratingCount > 0);
    if (ratedCommunity.length === 0) return null;
    const leader = [...ratedCommunity].sort((a, b) => {
      const avgDiff = (b.ratingAverage || 0) - (a.ratingAverage || 0);
      if (Math.abs(avgDiff) > 0.001) return avgDiff;
      const countDiff = (b.ratingCount || 0) - (a.ratingCount || 0);
      if (countDiff !== 0) return countDiff;
      const revDiff = b.reviews.length - a.reviews.length;
      if (revDiff !== 0) return revDiff;
      return (b.viewsCount || 0) - (a.viewsCount || 0);
    })[0];
    return leader ? { kind: 'leader' as const, poem: leader } : null;
  }, [weeklyPoems, poems]);

  const selectedProse = useMemo(() => {
    const isPaidWork = (w: ProseWork) =>
      w.accessMode === 'paid' || (Boolean(w.isPaid) && Number(w.priceUah || 0) > 0);

    let list = [...prose];
    if (repeatersConfig.proseMode === 'free_only') {
      list = list.filter((w) => !isPaidWork(w) && w.accessMode !== 'authorized' && !w.requiresAuth);
    } else if (repeatersConfig.proseMode === 'paid_only') {
      list = list.filter((w) => isPaidWork(w));
    } else if (repeatersConfig.proseMode === 'top_rated') {
      list.sort((a, b) => {
        if (b.ratingAverage !== a.ratingAverage) return b.ratingAverage - a.ratingAverage;
        return b.ratingCount - a.ratingCount;
      });
    }
    const hasAdmin = list.some((w) => !w.isCommunity);
    const hasUser = list.some((w) => Boolean(w.isCommunity));
    const interleaved = interleaveAdminAndUserWorks(list, (w) => Boolean(w.isCommunity));
    const effectiveLimit =
      hasAdmin && hasUser
        ? Math.max(repeatersConfig.proseLimit, 2)
        : repeatersConfig.proseLimit;
    return interleaved.slice(0, effectiveLimit);
  }, [prose, repeatersConfig.proseMode, repeatersConfig.proseLimit]);

  const selectedBlog = useMemo(() => {
    const list = [...blog];
    if (repeatersConfig.blogMode === 'most_viewed') {
      list.sort((a, b) => (b.viewsCount || 0) - (a.viewsCount || 0));
    } else if (repeatersConfig.blogMode === 'quick_read') {
      list.sort((a, b) => (a.readingMinutes || 1) - (b.readingMinutes || 1));
    }
    return list.slice(0, repeatersConfig.blogLimit);
  }, [blog, repeatersConfig.blogMode, repeatersConfig.blogLimit]);

  const uniqueVisitors = useCatalogStore((s) => s.uniqueVisitors);
  const todayUniqueVisitors = useCatalogStore((s) => s.todayUniqueVisitors);
  const showVisitorCounter = useCatalogStore((s) => s.homeShell?.showVisitorCounter ?? false);

  // Build dynamic slides for Вірші, Проза, Блог, Крамниця
  const poemSlides: VitrineSlide[] = useMemo(() => {
    const buildPoemSlide = (
      p: Poem,
      options?: { isWeekly?: boolean; slideId?: string; openId?: string }
    ): VitrineSlide => {
      const fullPoemText = preserveFormattedText(p.content || p.excerpt || '');
      const poemTracks = (
        p.soundcloudTracks && p.soundcloudTracks.length > 0
          ? p.soundcloudTracks
          : p.soundcloudTrack
            ? [p.soundcloudTrack]
            : []
      ).filter((t) => Boolean(t && (t.soundcloudUrl?.trim() || t.embedTargetUrl?.trim())));
      const hasSong = poemTracks.length > 0;
      const authorLabel = p.authorName || (p.isCommunity ? 'Читач' : 'Андрій Даньків');

      return {
        id: options?.slideId || p.id,
        title: p.title,
        body: fullPoemText,
        preserveLines: true,
        smoothScrollBody: true,
        ...(p.imageUrl ? { thumbnailUrl: p.imageUrl } : {}),
        ...(p.imagePalette?.background ? { storedPalette: p.imagePalette } : {}),
        ...(p.ratingCount > 0
          ? {
              titleBadge: (hasCustomText: boolean) => (
                <span
                  className={`inline-flex items-center gap-0.5 font-mono text-[11px] font-medium tabular-nums shrink-0 ${
                    hasCustomText ? '' : 'text-pine-night dark:text-cream'
                  }`}
                >
                  <Star className="w-3 h-3 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                  <span>{p.ratingAverage.toFixed(1)}</span>
                </span>
              ),
            }
          : {}),
        onOpen: () => {
          const targetId = options?.openId || p.id;
          trackClick(
            `home_repeater:${options?.isWeekly ? 'weekly_poem' : 'poem'}:${p.id}`,
            `Головна · ${options?.isWeekly ? 'Вірш тижня' : 'Вірш'}: «${p.title}»`,
            'content'
          );
          onOpenPoem(targetId);
        },
        meta: (hasCustomText: boolean) => (
          <>
            {options?.isWeekly && (
              <>
                <span className="font-semibold shrink-0">Вірш тижня</span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span
              className={`font-medium truncate ${
                options?.isWeekly ? 'max-w-[14ch]' : 'max-w-[18ch]'
              }`}
            >
              {authorLabel}
            </span>
            {!options?.isWeekly && p.workStatus && (
              <>
                <span aria-hidden="true">·</span>
                <span>{p.workStatus === 'completed' ? 'Закінчено' : 'У процесі'}</span>
              </>
            )}
            {hasSong && (
              <>
                <span aria-hidden="true">·</span>
                <span
                  title="Є аудіозапис"
                  aria-label="Є аудіозапис"
                  className={`inline-flex items-center shrink-0 ${
                    hasCustomText ? '' : 'text-pine dark:text-silver'
                  }`}
                >
                  <Music2 className="w-3.5 h-3.5 shrink-0" strokeWidth={1.85} />
                </span>
              </>
            )}
          </>
        ),
      };
    };

    const slides: VitrineSlide[] = [];
    const appendWeeklySlide = () => {
      if (weeklyPoemEntry?.kind === 'winner') {
        const winner = weeklyPoemEntry.winner;
        const fullPoemText = preserveFormattedText(winner.content || '');
        const winnerTracks = (
          winner.soundcloudTracks && winner.soundcloudTracks.length > 0
            ? winner.soundcloudTracks
            : winner.soundcloudTrack
              ? [winner.soundcloudTrack]
              : []
        ).filter((t) => Boolean(t && (t.soundcloudUrl?.trim() || t.embedTargetUrl?.trim())));
        const hasSong = winnerTracks.length > 0;
        const authorLabel = winner.authorName || 'Читач';

        slides.push({
          id: `weekly-${winner.id}`,
          title: winner.title,
          body: fullPoemText,
          preserveLines: true,
          smoothScrollBody: true,
          ...(winner.imageUrl ? { thumbnailUrl: winner.imageUrl } : {}),
          ...(winner.ratingCount > 0
            ? {
                titleBadge: (hasCustomText: boolean) => (
                  <span
                    className={`inline-flex items-center gap-0.5 font-mono text-[11px] font-medium tabular-nums shrink-0 ${
                      hasCustomText ? '' : 'text-pine-night dark:text-cream'
                    }`}
                  >
                    <Star className="w-3 h-3 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                    <span>{winner.ratingAverage.toFixed(1)}</span>
                  </span>
                ),
              }
            : {}),
          onOpen: () => {
            trackClick(
              `home_repeater:weekly_poem:${winner.id}`,
              `Головна · Вірш тижня: «${winner.title}»`,
              'content'
            );
            onOpenPoem(winner.id);
          },
          meta: (hasCustomText: boolean) => (
            <>
              <span className="font-semibold shrink-0">Вірш тижня</span>
              <span aria-hidden="true">·</span>
              <span className="font-medium truncate max-w-[14ch]">{authorLabel}</span>
              {hasSong && (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    title="Є аудіозапис"
                    aria-label="Є аудіозапис"
                    className={`inline-flex items-center shrink-0 ${
                      hasCustomText ? '' : 'text-pine dark:text-silver'
                    }`}
                  >
                    <Music2 className="w-3.5 h-3.5 shrink-0" strokeWidth={1.85} />
                  </span>
                </>
              )}
            </>
          ),
        });
      } else if (weeklyPoemEntry?.kind === 'leader') {
        slides.push(
          buildPoemSlide(weeklyPoemEntry.poem, {
            isWeekly: true,
            slideId: `weekly-leader-${weeklyPoemEntry.poem.id}`,
            openId: 'weekly',
          })
        );
      }
    };

    if (repeatersConfig.poemMode === 'latest') {
      if (repeatersConfig.poemLimit <= 1) {
        if (newestAdminPoem) {
          slides.push(buildPoemSlide(newestAdminPoem));
        }
        appendWeeklySlide();
      } else {
        const interleavedPoems = interleaveAdminAndUserWorks(
          poems,
          (p) => Boolean(p.isCommunity)
        ).slice(0, repeatersConfig.poemLimit);
        for (const poem of interleavedPoems) {
          slides.push(buildPoemSlide(poem));
        }
        const alreadyIncludesWeekly =
          weeklyPoemEntry?.kind === 'leader' &&
          interleavedPoems.some((p) => p.id === weeklyPoemEntry.poem.id);
        if (!alreadyIncludesWeekly) {
          appendWeeklySlide();
        }
      }
    } else {
      const sorted = [...poems];
      if (repeatersConfig.poemMode === 'top_rated') {
        sorted.sort((a, b) => {
          const avgDiff = (b.ratingAverage || 0) - (a.ratingAverage || 0);
          if (Math.abs(avgDiff) > 0.001) return avgDiff;
          const countDiff = (b.ratingCount || 0) - (a.ratingCount || 0);
          if (countDiff !== 0) return countDiff;
          return (b.likesCount || 0) - (a.likesCount || 0);
        });
      } else if (repeatersConfig.poemMode === 'most_liked') {
        sorted.sort((a, b) => {
          const likeDiff = (b.likesCount || 0) - (a.likesCount || 0);
          if (likeDiff !== 0) return likeDiff;
          const avgDiff = (b.ratingAverage || 0) - (a.ratingAverage || 0);
          if (Math.abs(avgDiff) > 0.001) return avgDiff;
          return (b.viewsCount || 0) - (a.viewsCount || 0);
        });
      } else if (repeatersConfig.poemMode === 'most_viewed') {
        sorted.sort((a, b) => {
          const viewDiff = (b.viewsCount || 0) - (a.viewsCount || 0);
          if (viewDiff !== 0) return viewDiff;
          return (b.ratingAverage || 0) - (a.ratingAverage || 0);
        });
      }

      for (const poem of sorted.slice(0, repeatersConfig.poemLimit)) {
        slides.push(buildPoemSlide(poem));
      }
    }

    if (slides.length === 0) {
      if (poems.length > 0) {
        return [buildPoemSlide(poems[0])];
      }
      return [
        {
          id: 'poem-empty-1',
          title: 'Тут поки що тиша',
          onOpen: () => onNavigateSection('poetry'),
        },
      ];
    }

    return slides;
  }, [
    newestAdminPoem,
    weeklyPoemEntry,
    poems,
    repeatersConfig.poemMode,
    repeatersConfig.poemLimit,
    onNavigateSection,
    onOpenPoem,
  ]);

  const proseTagMap = useMemo(
    () => new Map(proseTags.map((tag) => [tag.id, tag])),
    [proseTags]
  );

  const proseSlides: VitrineSlide[] = useMemo(() => {
    if (selectedProse.length === 0) {
      return [
        {
          id: 'prose-empty-1',
          title: 'Тут поки що тиша',
          onOpen: () => onNavigateSection('prose'),
        },
      ];
    }

    return selectedProse.map((w) => {
      const moodboardPhotos = (w.moodboardUrls || [])
        .map((u) => (typeof u === 'string' ? u.trim() : ''))
        .filter(Boolean);
      const coverPhoto = moodboardPhotos[0];
      const pagesCount = Math.max(1, Math.round(Number(w.pages) || 1));
      const wordsCount = getProseWordsCount(w);
      const workTags = (w.tagIds || [])
        .map((id) => proseTagMap.get(id))
        .filter((t): t is ProseTag => Boolean(t));
      const authorLabel = w.authorName || (w.isCommunity ? 'Читач' : 'Андрій Даньків');

      return {
        id: w.id,
        title: `«${w.title}»`,
        body: preserveFormattedText(w.slogan || w.excerpt || w.previewText || ''),
        metaPosition: 'bottom',
        ...(coverPhoto ? { thumbnailUrl: coverPhoto } : {}),
        ...(moodboardPhotos.length > 1 ? { thumbnailUrls: moodboardPhotos } : {}),
        onOpen: () => {
          trackClick(`home_repeater:prose:${w.id}`, `Головна · Проза: «${w.title}»`, 'content');
          onOpenProse(w.id);
        },
        meta: (hasCustomText: boolean) => {
          const primaryTag = workTags[0];
          const extraTagsCount = Math.max(0, workTags.length - 1);
          return (
            <>
              <span className="font-medium truncate max-w-[16ch]">{authorLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums whitespace-nowrap">{pagesCount} стор.</span>
              {wordsCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums whitespace-nowrap">
                    {formatUkrainianWords(wordsCount)}
                  </span>
                </>
              )}
              {primaryTag && (() => {
                const preset = getProseTagPreset(primaryTag.color);
                return (
                  <span
                    title={workTags.map((t) => t.label).join(', ')}
                    style={preset.badgeStyle}
                    className={`inline-flex items-center gap-1 px-1.5 py-[1px] rounded-md text-[10px] font-semibold leading-tight max-w-[14ch] ${preset.badgeClass}`}
                  >
                    <BookMarked className="w-2.5 h-2.5 shrink-0" strokeWidth={2.1} />
                    <span className="truncate">{primaryTag.label}</span>
                    {extraTagsCount > 0 && (
                      <span className="font-mono opacity-80 shrink-0">+{extraTagsCount}</span>
                    )}
                  </span>
                );
              })()}
              {w.ratingCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    className={`inline-flex items-center gap-0.5 font-mono shrink-0 ${
                      hasCustomText ? '' : 'text-pine-night dark:text-cream'
                    }`}
                  >
                    <Star className="w-3 h-3 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                    <span>{w.ratingAverage.toFixed(1)}</span>
                  </span>
                </>
              )}
            </>
          );
        },
      };
    });
  }, [selectedProse, prose.length, proseTagMap, repeatersConfig.proseMode, onNavigateSection, onOpenProse]);

  const blogSlides: VitrineSlide[] = useMemo(() => {
    if (selectedBlog.length === 0) {
      return [
        {
          id: 'blog-empty-1',
          title: 'Тут поки що тиша',
          onOpen: () => onNavigateSection('blog'),
        },
      ];
    }

    return selectedBlog.map((b) => {
      const { photoUrls, firstVideoThumbnailUrl } = extractBlogFilmMeta(b.content);
      const allPhotos = Array.from(
        new Set(
          [
            typeof b.coverImage === 'string' ? b.coverImage.trim() : '',
            ...photoUrls,
          ].filter(Boolean)
        )
      );
      const posterThumb = allPhotos[0] || firstVideoThumbnailUrl || undefined;
      const cleanBody = b.excerpt?.trim() || stripBlogMediaTokens(b.content);
      return {
        id: b.id,
        title: b.title,
        body: cleanBody,
        ...(posterThumb ? { thumbnailUrl: posterThumb } : {}),
        ...(allPhotos.length > 1 ? { thumbnailUrls: allPhotos } : {}),
        onOpen: () => {
          trackClick(`home_repeater:blog:${b.id}`, `Головна · Блог: «${b.title}»`, 'content');
          onOpenBlog(b.id);
        },
      };
    });
  }, [selectedBlog, onNavigateSection, onOpenBlog]);

  // Store 4th Repeater filtered & sorted according to admin homeRepeaters config
  const highlightedProducts = useMemo(() => {
    const nowSnapshot = Date.now();
    const indexed = products.map((product, index) => {
      const parsed = parseStoreProductPromo(product);
      const basePrice = Math.max(0, Math.round(Number(product.priceUah) || 0));
      const effectivePrice = getEffectivePriceUah(product);
      const discountPct =
        effectivePrice < basePrice
          ? Math.max(0, Math.min(90, Math.round(Number(product.discountPercent) || 0)))
          : 0;
      const timerTargetMs = parsed.promoEndsAt ? Date.parse(parsed.promoEndsAt) : NaN;
      const hasValidFutureTimer =
        Boolean(product.promoActive) && Number.isFinite(timerTargetMs) && timerTargetMs > nowSnapshot;

      return {
        product,
        index,
        parsed,
        discountPct,
        timerTargetMs,
        hasValidFutureTimer,
      };
    });

    let listToShow = indexed;

    switch (repeatersConfig.storeMode) {
      case 'discounted':
        listToShow = indexed.filter((entry) => entry.discountPct > 0);
        listToShow.sort((a, b) => b.discountPct - a.discountPct || a.index - b.index);
        break;
      case 'promo_active':
        listToShow = indexed.filter((entry) => Boolean(entry.product.promoActive));
        listToShow.sort((a, b) => {
          if (a.hasValidFutureTimer !== b.hasValidFutureTimer) {
            return a.hasValidFutureTimer ? -1 : 1;
          }
          if (b.discountPct !== a.discountPct) return b.discountPct - a.discountPct;
          return a.index - b.index;
        });
        break;
      case 'bestsellers':
        listToShow = indexed.filter((entry) => entry.parsed.isBestseller);
        listToShow.sort((a, b) => (b.product.ratingAverage || 0) - (a.product.ratingAverage || 0) || a.index - b.index);
        break;
      case 'top_rated':
        listToShow = [...indexed].sort((a, b) => {
          if (b.product.ratingAverage !== a.product.ratingAverage) {
            return b.product.ratingAverage - a.product.ratingAverage;
          }
          return b.product.ratingCount - a.product.ratingCount || a.index - b.index;
        });
        break;
      case 'latest':
        listToShow = [...indexed];
        break;
      case 'smart_highlights':
      default: {
        const filtered = indexed.filter(
          (entry) =>
            entry.parsed.isBestseller ||
            entry.discountPct > 0 ||
            Boolean(entry.product.promoActive)
        );
        listToShow = filtered.length > 0 ? filtered : [...indexed];
        listToShow.sort((a, b) => {
          if (b.discountPct !== a.discountPct) return b.discountPct - a.discountPct;
          if (a.hasValidFutureTimer !== b.hasValidFutureTimer) {
            return a.hasValidFutureTimer ? -1 : 1;
          }
          if (a.hasValidFutureTimer && b.hasValidFutureTimer && a.timerTargetMs !== b.timerTargetMs) {
            return a.timerTargetMs - b.timerTargetMs;
          }
          if (a.parsed.isBestseller !== b.parsed.isBestseller) {
            return a.parsed.isBestseller ? -1 : 1;
          }
          if (Boolean(a.product.promoActive) !== Boolean(b.product.promoActive)) {
            return a.product.promoActive ? -1 : 1;
          }
          return a.index - b.index;
        });
        break;
      }
    }

    return listToShow.slice(0, repeatersConfig.storeLimit);
  }, [products, repeatersConfig.storeMode, repeatersConfig.storeLimit]);

  const storeSlides: VitrineSlide[] = useMemo(() => {
    if (highlightedProducts.length === 0) {
      return [
        {
          id: 'store-empty-1',
          title: 'Тут поки що тиша',
          onOpen: () => onNavigateSection('store'),
        },
      ];
    }

    const buildProductMeta = (
      entry: (typeof highlightedProducts)[number],
      hasCustomText: boolean
    ) => {
      const promo = getProductPromoSummary(entry.product);
      return (
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span className="truncate max-w-[18ch] font-medium">
            {getProductTypeLabel(entry.product.type)}
          </span>
          {entry.product.ratingCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span
                className={`inline-flex items-center gap-0.5 font-mono ${
                  hasCustomText ? '' : 'text-pine-night dark:text-cream'
                }`}
              >
                <Star className="w-3 h-3 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                <span>{entry.product.ratingAverage.toFixed(1)}</span>
              </span>
            </>
          )}
          {promo.hasFutureCountdown && (
            <>
              <span aria-hidden="true">·</span>
              <PromoCountdown endsAtIso={promo.promoEndsAt} size="compact" />
            </>
          )}
        </div>
      );
    };

    return highlightedProducts.map((entry) => {
      const { product } = entry;
      const promo = getProductPromoSummary(product);
      const hasCornerBadges = Boolean(promo.promoLabel) || promo.hasDiscount;

      return {
        id: product.id,
        title: product.title,
        titleBadge: (hasCustomText: boolean, customTextColor?: string) => (
          <ProductPriceDisplay
            product={product}
            size="repeater"
            hasCustomSurface={hasCustomText}
            isLightCustomSurface={customTextColor === '#141413'}
          />
        ),
        body: product.description,
        metaPosition: 'below-title' as const,
        thumbnailUrl: product.coverImage,
        ...(hasCornerBadges
          ? {
              topCornerBadge: (
                <>
                  {promo.promoLabel && (
                    <span className="inline-flex items-center gap-0.5 rounded-md bg-[#18291F]/95 text-[#E8F1C8] border border-[#BCD369]/30 px-1.5 py-0.5 text-[9.5px] font-semibold leading-tight tracking-wide max-w-full shadow-[0_2px_8px_rgba(0,0,0,0.32)]">
                      <Tag className="w-2.5 h-2.5 shrink-0 text-[#BCD369]" strokeWidth={2.1} />
                      <span className="truncate">{promo.promoLabel}</span>
                    </span>
                  )}
                  {promo.hasDiscount && (
                    <span className="inline-flex items-center rounded-md bg-[#BCD369] text-[#122218] px-1.5 py-0.5 text-[10px] font-mono font-bold leading-tight tabular-nums whitespace-nowrap shadow-[0_2px_8px_rgba(0,0,0,0.28)]">
                      −{promo.discountPct}%
                    </span>
                  )}
                </>
              ),
            }
          : {}),
        onOpen: () => {
          trackClick(`home_store:${product.id}`, `Головна · Крамниця: «${product.title}»`, 'store');
          onOpenProduct(product.id);
        },
        meta: (hasCustomText: boolean) => buildProductMeta(entry, hasCustomText),
      };
    });
  }, [highlightedProducts, products.length, repeatersConfig.storeMode, onNavigateSection, onOpenProduct]);

  return (
    <div className="relative z-10 w-full max-w-4xl mx-auto px-4 sm:px-6 pt-5 sm:pt-7 pb-20 sm:pb-24 space-y-6 sm:space-y-8">
      {/* 1. Four Frameless Repeaters: Вірші · Проза · Блог · Крамниця */}
      <section aria-label="Ретранслятори розділів Вірші, Проза, Блог та Крамниця">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 md:gap-x-12 gap-y-7 sm:gap-y-9">
          <WorkGlassVitrine
            sectionLabel="Вірші"
            slides={poemSlides}
            autoIntervalMs={8000}
            catalogLoaded={catalogLoaded}
            tone="emerald"
            bleedEdge="left"
            onOpenSection={() => onNavigateSection('poetry')}
          />

          <WorkGlassVitrine
            sectionLabel="Проза"
            slides={proseSlides}
            autoIntervalMs={9200}
            catalogLoaded={catalogLoaded}
            tone="amber"
            bleedEdge="right"
            onOpenSection={() => onNavigateSection('prose')}
          />

          <WorkGlassVitrine
            sectionLabel="Будда дивиться кіно"
            slides={blogSlides}
            autoIntervalMs={10400}
            catalogLoaded={catalogLoaded}
            tone="rose"
            bleedEdge="left"
            onOpenSection={() => onNavigateSection('blog')}
          />

          <WorkGlassVitrine
            sectionLabel="Крамниця"
            slides={storeSlides}
            autoIntervalMs={11600}
            catalogLoaded={catalogLoaded}
            tone="sky"
            bleedEdge="right"
            onOpenSection={() => onNavigateSection('store')}
          />
        </div>
      </section>

      {quickActionsNode}

      {showVisitorCounter && (
        <div className="flex justify-center pt-1">
          <p
            aria-label={`Відвідувачів за сьогодні: ${todayUniqueVisitors}, за весь час: ${uniqueVisitors}`}
            className="inline-flex items-center justify-center gap-3 text-[11px] leading-none text-ink/40 dark:text-cream/40 tabular-nums select-none"
          >
            <span>Відвідувачів за сьогодні: {todayUniqueVisitors}</span>
            <span>За весь час: {uniqueVisitors}</span>
          </p>
        </div>
      )}
    </div>
  );
});
