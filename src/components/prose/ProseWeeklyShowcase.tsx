/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  ArrowUpRight,
  Award,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Maximize2,
  Star,
  Trash2,
} from 'lucide-react';
import { m } from 'motion/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ProseChapter,
  ProseWork,
  WeeklyPeriodInfo,
  WeeklyProseWinner,
} from '../../types.ts';
import { paginateProseText, PROSE_WORDS_PER_PAGE } from '../../utils/prosePagination.ts';
import { preserveFormattedText } from '../../utils/textFormatting.ts';
import { EditorialImage } from '../EditorialImage.tsx';
import {
  CosmicHighlightButton,
  EditorialDiamondDivider,
  WEEKLY_ATMOSPHERIC_SURFACE_CLASS,
  WEEKLY_ICON_BTN_CLASS,
  WeeklyAtmosphericBackdrop,
} from '../WeeklyAtmosphericCard.tsx';
import {
  formatUkrainianWords,
  type PaywallView,
  type ProseLightboxState,
} from './proseHelpers.ts';

interface ProseWeeklyShowcaseProps {
  weeklyProse: WeeklyProseWinner[];
  weeklyCurrentPeriod?: WeeklyPeriodInfo;
  communityProse: ProseWork[];
  proseList: ProseWork[];
  largeText: boolean;
  onToggleLargeText: () => void;
  isAdmin: boolean;
  getAdminToken?: () => Promise<string | null>;
  onWeeklyProseDeleted?: (id: string) => void;
  onOpenWork: (work: ProseWork, initialView?: PaywallView, openComments?: boolean) => void;
  onOpenLightbox: (state: ProseLightboxState) => void;
}

export function ProseWeeklyShowcase({
  weeklyProse,
  weeklyCurrentPeriod,
  communityProse,
  proseList,
  largeText,
  onToggleLargeText,
  isAdmin,
  getAdminToken,
  onWeeklyProseDeleted,
  onOpenWork,
  onOpenLightbox,
}: ProseWeeklyShowcaseProps) {
  const [copiedWeeklyId, setCopiedWeeklyId] = useState<string | null>(null);
  const [confirmDeleteWeeklyId, setConfirmDeleteWeeklyId] = useState<string | null>(null);
  const [deletingWeeklyId, setDeletingWeeklyId] = useState<string | null>(null);

  const weeklySorted = useMemo(
    () => [...weeklyProse].sort((a, b) => b.periodStart.localeCompare(a.periodStart)),
    [weeklyProse]
  );

  const handleDeleteWeeklyProse = useCallback(
    async (weeklyId: string) => {
      if (!isAdmin || deletingWeeklyId) return;
      setDeletingWeeklyId(weeklyId);
      try {
        const token = (await getAdminToken?.()) ?? null;
        if (!token) return;
        const res = await fetch(`/api/author/weekly-highlights/prose/${encodeURIComponent(weeklyId)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          setConfirmDeleteWeeklyId(null);
          onWeeklyProseDeleted?.(weeklyId);
        }
      } finally {
        setDeletingWeeklyId(null);
      }
    },
    [deletingWeeklyId, getAdminToken, isAdmin, onWeeklyProseDeleted]
  );

  const currentWeekLeaderProse = useMemo(() => {
    const rated = communityProse.filter((w) => {
      const date = w.publishedAt?.slice(0, 10);
      return w.ratingCount > 0 && date && weeklyCurrentPeriod &&
        date >= weeklyCurrentPeriod.periodStart && date <= weeklyCurrentPeriod.periodEnd;
    });
    if (rated.length === 0) return null;
    return [...rated].sort((a, b) => {
      const avgDiff = (b.ratingAverage || 0) - (a.ratingAverage || 0);
      if (avgDiff !== 0) return avgDiff;
      return (b.viewsCount || 0) - (a.viewsCount || 0);
    })[0];
  }, [communityProse, weeklyCurrentPeriod]);

  if (weeklySorted.length > 0) {
    return (
      <div className="space-y-8 sm:space-y-12">
        {weeklySorted.map((weeklyItem) => {
          const sourceWork = weeklyItem.sourceProseId
            ? proseList.find((w) => w.id === weeklyItem.sourceProseId) || null
            : null;

          return (
            <SingleWeeklyProseCard
              key={weeklyItem.id}
              weeklyItem={weeklyItem}
              sourceWork={sourceWork}
              largeText={largeText}
              onToggleLargeText={onToggleLargeText}
              isAdmin={isAdmin}
              copiedWeeklyId={copiedWeeklyId}
              onCopyText={async (text, id) => {
                try {
                  await navigator.clipboard.writeText(text);
                  setCopiedWeeklyId(id);
                  setTimeout(() => setCopiedWeeklyId(null), 2000);
                } catch {
                  // Ignore
                }
              }}
              confirmDeleteWeeklyId={confirmDeleteWeeklyId}
              deletingWeeklyId={deletingWeeklyId}
              onConfirmDelete={(id) => setConfirmDeleteWeeklyId(id)}
              onCancelDelete={() => setConfirmDeleteWeeklyId(null)}
              onDelete={handleDeleteWeeklyProse}
              onOpenWork={onOpenWork}
              onOpenLightbox={onOpenLightbox}
            />
          );
        })}
      </div>
    );
  }

  if (currentWeekLeaderProse) {
    return (
      <m.article
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className={`perf-card ${WEEKLY_ATMOSPHERIC_SURFACE_CLASS}`}
      >
        <WeeklyAtmosphericBackdrop />

        <div className="relative z-10 max-w-[62ch] mx-auto flex flex-col items-center text-center">
          <div className="space-y-1">
            <div className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold tracking-[0.02em] text-pine dark:text-[#BCD369]">
              <Award className="w-3.5 h-3.5 shrink-0" strokeWidth={1.9} />
              <span>Поточний тиждень · проміжний лідер</span>
            </div>
            {weeklyCurrentPeriod?.periodLabel && (
              <p className="text-xs font-mono text-ink-muted dark:text-parchment tabular-nums">
                Період: {weeklyCurrentPeriod.periodLabel}
              </p>
            )}
          </div>

          <EditorialDiamondDivider className="my-5" />

          <div className="w-full space-y-3.5">
            <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-xs font-medium text-ink-muted dark:text-parchment">
              <span className="inline-flex items-center gap-2">
                {currentWeekLeaderProse.authorPhotoUrl && (
                  <img
                    src={currentWeekLeaderProse.authorPhotoUrl}
                    alt={currentWeekLeaderProse.authorName || 'Читач'}
                    width={20}
                    height={20}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="w-5 h-5 rounded-full object-cover shrink-0"
                  />
                )}
                <span>{currentWeekLeaderProse.authorName || 'Читач'}</span>
              </span>

              <span aria-hidden="true" className="opacity-45">·</span>

              <span className="inline-flex items-center gap-1 font-mono text-[#141A16] dark:text-[#F1EFE7] tabular-nums">
                <Star className="w-3.5 h-3.5 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                <strong className="font-semibold">{currentWeekLeaderProse.ratingAverage.toFixed(1)}</strong>
                <span className="text-ink-muted dark:text-parchment">({currentWeekLeaderProse.ratingCount})</span>
              </span>
            </div>

            <h3 className="text-2xl sm:text-3xl font-semibold tracking-[-0.02em] text-[#141A16] dark:text-[#F1EFE7] leading-tight">
              <span className="prose-book-marker">{currentWeekLeaderProse.title}</span>
            </h3>

            {currentWeekLeaderProse.slogan && (
              <p className="italic text-sm sm:text-base text-pine dark:text-silver leading-snug">
                «{currentWeekLeaderProse.slogan}»
              </p>
            )}

            <p className="text-[15px] sm:text-[16px] text-[#242B26] dark:text-[#D4D4D4] leading-[1.75]">
              {currentWeekLeaderProse.excerpt}
            </p>

            {currentWeekLeaderProse.moodboardUrls && currentWeekLeaderProse.moodboardUrls.length > 0 && (
              <div className="pt-2">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {currentWeekLeaderProse.moodboardUrls.slice(0, 4).map((url, mIdx) => {
                    const extraCount =
                      mIdx === 3 ? (currentWeekLeaderProse.moodboardUrls?.length || 0) - 4 : 0;
                    return (
                      <button
                        key={`${url}-${mIdx}`}
                        type="button"
                        onClick={() =>
                          onOpenLightbox({
                            urls: currentWeekLeaderProse.moodboardUrls || [url],
                            index: mIdx,
                            alt: `Обкладинка: ${currentWeekLeaderProse.title}`,
                          })
                        }
                        aria-label={`Відкрити фото ${mIdx + 1}: ${currentWeekLeaderProse.title}`}
                        className="relative group rounded-xl overflow-hidden aspect-[4/3] bg-black/15 shadow-xs cursor-zoom-in block w-full"
                      >
                        <EditorialImage
                          src={url}
                          alt={`Фото ${mIdx + 1}: ${currentWeekLeaderProse.title}`}
                          titleFallback={`Фото ${mIdx + 1}`}
                          aspectClassName="w-full h-full"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                        {extraCount > 0 && (
                          <span className="absolute inset-0 bg-black/55 text-white text-xs font-mono font-semibold flex items-center justify-center">
                            +{extraCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <EditorialDiamondDivider className="my-5" />

          <p className="text-xs sm:text-sm tracking-[0.015em] text-ink-muted dark:text-parchment leading-relaxed mb-6">
            Наприкінці тижня прозовий твір із найвищою оцінкою зі Стрічки буде автоматично скопійовано та зафіксовано у цьому вікні.
          </p>

          <CosmicHighlightButton onClick={() => onOpenWork(currentWeekLeaderProse, 'offer')}>
            <span>Читати у Стрічці</span>
            <ArrowUpRight className="w-4 h-4" strokeWidth={1.85} />
          </CosmicHighlightButton>
        </div>
      </m.article>
    );
  }

  return (
    <div className={`perf-card ${WEEKLY_ATMOSPHERIC_SURFACE_CLASS}`}>
      <WeeklyAtmosphericBackdrop />
      <div className="relative z-10 max-w-md mx-auto flex flex-col items-center text-center">
        <div className="inline-flex items-center justify-center w-11 h-11 rounded-2xl bg-pine/10 dark:bg-white/[0.07] text-pine dark:text-silver mb-4">
          <Award className="w-5 h-5" strokeWidth={1.8} />
        </div>
        <h3 className="text-lg sm:text-xl font-semibold text-[#141A16] dark:text-[#F1EFE7]">
          Проза тижня ще формується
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
  );
}

interface SingleWeeklyProseCardProps {
  weeklyItem: WeeklyProseWinner;
  sourceWork: ProseWork | null;
  largeText: boolean;
  onToggleLargeText: () => void;
  isAdmin: boolean;
  copiedWeeklyId: string | null;
  onCopyText: (text: string, id: string) => void;
  confirmDeleteWeeklyId: string | null;
  deletingWeeklyId: string | null;
  onConfirmDelete: (id: string) => void;
  onCancelDelete: () => void;
  onDelete: (id: string) => void;
  onOpenWork: (work: ProseWork, initialView?: PaywallView, openComments?: boolean) => void;
  onOpenLightbox: (state: ProseLightboxState) => void;
}

function SingleWeeklyProseCard({
  weeklyItem,
  sourceWork,
  largeText,
  onToggleLargeText,
  isAdmin,
  copiedWeeklyId,
  onCopyText,
  confirmDeleteWeeklyId,
  deletingWeeklyId,
  onConfirmDelete,
  onCancelDelete,
  onDelete,
  onOpenWork,
  onOpenLightbox,
}: SingleWeeklyProseCardProps) {
  const [chapterId, setChapterId] = useState<string>('base');
  const [pageIndex, setPageIndex] = useState(0);

  useEffect(() => {
    setChapterId('base');
    setPageIndex(0);
  }, [weeklyItem.id]);

  const chapters: ProseChapter[] = useMemo(
    () => (Array.isArray(weeklyItem.chapters) ? weeklyItem.chapters : []),
    [weeklyItem.chapters]
  );
  const selectedChapter = useMemo(
    () => (chapterId === 'base' ? null : chapters.find((ch) => ch.id === chapterId) || null),
    [chapters, chapterId]
  );
  const displayedText = (selectedChapter ? selectedChapter.content : weeklyItem.content) || '';
  const paginatedPages = useMemo(() => paginateProseText(displayedText, PROSE_WORDS_PER_PAGE), [displayedText]);
  const totalPages = paginatedPages.length;
  const safePageIndex = totalPages > 0 ? Math.min(pageIndex, totalPages - 1) : 0;
  const pageParagraphs = paginatedPages[safePageIndex] ?? [];

  return (
    <m.article
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
      className={`perf-card ${WEEKLY_ATMOSPHERIC_SURFACE_CLASS}`}
    >
      <WeeklyAtmosphericBackdrop />

      <div className="relative z-10 max-w-[65ch] mx-auto space-y-6">
        <div className="flex flex-col items-center text-center gap-3">
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <button
              type="button"
              onClick={onToggleLargeText}
              aria-pressed={largeText}
              title={largeText ? 'Стандартний шрифт' : 'Збільшити шрифт'}
              className="inline-flex items-center justify-center h-9 px-3 rounded-xl bg-transparent text-[#242B26] dark:text-[#F1EFE7] hover:opacity-75 text-xs font-medium transition-opacity cursor-pointer"
            >
              {largeText ? 'А' : 'А+'}
            </button>

            <button
              type="button"
              onClick={() => onCopyText(`${weeklyItem.title}\n\n${displayedText}\n\n— ${weeklyItem.authorName} (${weeklyItem.periodLabel})`, weeklyItem.id)}
              title={copiedWeeklyId === weeklyItem.id ? 'Скопійовано' : 'Скопіювати текст'}
              aria-label="Скопіювати текст"
              className={`${WEEKLY_ICON_BTN_CLASS} ${
                copiedWeeklyId === weeklyItem.id ? 'text-emerald-700 dark:text-silver' : ''
              }`}
            >
              {copiedWeeklyId === weeklyItem.id ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            </button>

            {isAdmin &&
              (confirmDeleteWeeklyId === weeklyItem.id ? (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-transparent text-rose-700 dark:text-rose-300 text-xs">
                  <button
                    type="button"
                    disabled={deletingWeeklyId === weeklyItem.id}
                    onClick={() => onDelete(weeklyItem.id)}
                    className="font-semibold hover:underline cursor-pointer disabled:opacity-50"
                  >
                    {deletingWeeklyId === weeklyItem.id ? 'Видалення...' : 'Видалити'}
                  </button>
                  <span className="opacity-40">·</span>
                  <button type="button" onClick={onCancelDelete} className="text-ink-muted dark:text-parchment hover:text-ink cursor-pointer">
                    Ні
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => onConfirmDelete(weeklyItem.id)}
                  title="Видалити прозу тижня"
                  aria-label="Видалити прозу тижня"
                  className={`${WEEKLY_ICON_BTN_CLASS} hover:text-rose-700 dark:hover:text-rose-400`}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              ))}
          </div>

          <div className="space-y-1">
            <div className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold tracking-[0.02em] text-pine dark:text-[#BCD369]">
              <Award className="w-3.5 h-3.5 shrink-0" strokeWidth={1.9} />
              <span>Проза тижня · за підсумками оцінок</span>
            </div>
            <p className="text-xs font-mono text-ink-muted dark:text-parchment tabular-nums">
              Період: {weeklyItem.periodLabel}
            </p>
          </div>
        </div>

        <EditorialDiamondDivider className="my-4" />

        <div className="space-y-3 text-center">
          <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-xs font-medium text-ink-muted dark:text-parchment">
            <span className="inline-flex items-center gap-2">
              {weeklyItem.authorPhotoUrl && (
                <img
                  src={weeklyItem.authorPhotoUrl}
                  alt={weeklyItem.authorName}
                  width={20}
                  height={20}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="w-5 h-5 rounded-full object-cover shrink-0"
                />
              )}
              <span>{weeklyItem.authorName}</span>
            </span>

            {weeklyItem.ratingCount > 0 && (
              <>
                <span aria-hidden="true" className="opacity-45">·</span>
                <span className="inline-flex items-center gap-1 font-mono text-[#141A16] dark:text-[#F1EFE7] tabular-nums">
                  <Star className="w-3.5 h-3.5 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                  <strong className="font-semibold">{weeklyItem.ratingAverage.toFixed(1)}</strong>
                  <span className="text-ink-muted dark:text-parchment">({weeklyItem.ratingCount})</span>
                </span>
              </>
            )}
          </div>

          <h3 className="text-2xl sm:text-3xl font-semibold tracking-[-0.02em] text-[#141A16] dark:text-[#F1EFE7] leading-tight">
            <span className="prose-book-marker">{weeklyItem.title}</span>
          </h3>

          {weeklyItem.slogan && (
            <p className="italic text-sm sm:text-base text-pine dark:text-silver leading-snug">
              «{weeklyItem.slogan}»
            </p>
          )}

          <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-ink-muted dark:text-parchment">
            <span>{weeklyItem.genre}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{weeklyItem.pages} стор.</span>
            {typeof weeklyItem.totalWords === 'number' && weeklyItem.totalWords > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{formatUkrainianWords(weeklyItem.totalWords)}</span>
              </>
            )}
          </div>
        </div>

        {weeklyItem.moodboardUrls && weeklyItem.moodboardUrls.length > 0 && (
          <div className="space-y-2.5">
            <div className="space-y-3">
              {weeklyItem.moodboardUrls.map((url, mIdx) => (
                <button
                  key={`${url}-${mIdx}`}
                  type="button"
                  onClick={() =>
                    onOpenLightbox({
                      urls: weeklyItem.moodboardUrls || [url],
                      index: mIdx,
                      alt: `Обкладинка: ${weeklyItem.title}`,
                    })
                  }
                  aria-label={`Відкрити обкладинку: ${weeklyItem.title}`}
                  className="group relative block w-full rounded-2xl overflow-hidden bg-black/15 shadow-sm cursor-zoom-in"
                >
                  <img src={url} alt="" width={800} height={600} loading="lazy" decoding="async" referrerPolicy="no-referrer" className="w-full h-auto block" />
                  <span aria-hidden="true" className="absolute bottom-2.5 right-2.5 inline-flex items-center justify-center w-8 h-8 rounded-lg bg-black/70 text-white opacity-85 group-hover:opacity-100">
                    <Maximize2 className="w-3.5 h-3.5" />
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {chapters.length > 0 && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-1.5" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={chapterId === 'base'}
                onClick={() => {
                  setChapterId('base');
                  setPageIndex(0);
                }}
                className={`min-h-[38px] px-2.5 py-1.5 rounded-xl bg-transparent text-xs transition-colors cursor-pointer ${
                  chapterId === 'base'
                    ? 'text-ink dark:text-[#F1EFE7] font-semibold underline underline-offset-4'
                    : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-[#F1EFE7]'
                }`}
              >
                Основний текст
              </button>
              {chapters.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  role="tab"
                  aria-selected={chapterId === ch.id}
                  onClick={() => {
                    setChapterId(ch.id);
                    setPageIndex(0);
                  }}
                  className={`min-h-[38px] px-2.5 py-1.5 rounded-xl bg-transparent text-xs transition-colors cursor-pointer ${
                    chapterId === ch.id
                      ? 'text-ink dark:text-[#F1EFE7] font-semibold underline underline-offset-4'
                      : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-[#F1EFE7]'
                  }`}
                >
                  {ch.title}
                </button>
              ))}
            </div>
          </div>
        )}

        {displayedText.trim() && (
          <div className="space-y-5">
            {selectedChapter && (
              <h4 className="font-serif text-xl sm:text-2xl font-semibold text-[#141A16] dark:text-[#F1EFE7]">
                {selectedChapter.title}
              </h4>
            )}

            {totalPages > 1 && (
              <div className="text-xs font-mono text-ink-muted dark:text-parchment tabular-nums">
                Сторінка {safePageIndex + 1} з {totalPages}
              </div>
            )}

            <div className={`text-[#242B26] dark:text-[#E5E2DA] space-y-5 leading-[1.78] ${largeText ? 'text-lg' : 'text-base'}`}>
              {pageParagraphs.map((paragraph, pIdx) => (
                <p key={`${safePageIndex}-${pIdx}`} className="whitespace-pre-wrap">
                  {preserveFormattedText(paragraph)}
                </p>
              ))}
            </div>

            {totalPages > 1 && (
              <nav aria-label="Навігація сторінками" className="pt-4 flex items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={safePageIndex === 0}
                  onClick={() => setPageIndex(Math.max(0, safePageIndex - 1))}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-2.5 py-2 rounded-xl bg-transparent text-ink dark:text-[#F1EFE7] hover:opacity-75 text-xs font-medium transition-opacity cursor-pointer disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Попередня</span>
                </button>
                <span className="text-xs font-mono text-ink-muted dark:text-parchment tabular-nums">{safePageIndex + 1} / {totalPages}</span>
                <button
                  type="button"
                  disabled={safePageIndex >= totalPages - 1}
                  onClick={() => setPageIndex(Math.min(totalPages - 1, safePageIndex + 1))}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-2.5 py-2 rounded-xl bg-transparent text-ink dark:text-[#F1EFE7] hover:opacity-75 text-xs font-medium transition-opacity cursor-pointer disabled:opacity-40"
                >
                  <span>Наступна</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </nav>
            )}
          </div>
        )}

        {sourceWork && (
          <div>
            <EditorialDiamondDivider className="my-5" />
            <div className="flex justify-center">
              <CosmicHighlightButton onClick={() => onOpenWork(sourceWork, 'offer')}>
                <span>До твору в Стрічці</span>
                <ArrowUpRight className="w-4 h-4" />
              </CosmicHighlightButton>
            </div>
          </div>
        )}
      </div>
    </m.article>
  );
}

export default ProseWeeklyShowcase;
