import {
  ArrowUpRight,
  BookMarked,
  Check,
  CheckCircle2,
  FileText,
  FolderOpen,
  MessageSquare,
  PenLine,
  ShieldCheck,
  Star,
  UserCheck,
  X,
} from 'lucide-react';
import { m } from 'motion/react';
import { memo } from 'react';
import {
  getProseDiscountCalculation,
  type ProseChapter,
  type ProseStatus,
  type ProseTag,
  type ProseWork,
} from '../../types.ts';
import { trackClick } from '../../utils/analytics.ts';
import { getProseTagPreset } from '../../utils/proseTagColors.ts';
import { getProseReaderWindowUrl } from '../../utils/urlRouting.ts';
import type { useTouchFeedback } from '../../utils/useTouchFeedback.ts';
import { EditorialImage } from '../EditorialImage.tsx';
import { HryvniaIcon } from '../StoreIcons.tsx';
import {
  formatFileSize,
  formatUkrainianWords,
  getWorkAccessMode,
  getWorkTotalWords,
  type PaywallView,
  type ProseLightboxState,
} from './proseHelpers.ts';

interface ProseCardProps {
  work: ProseWork;
  index: number;
  isHomeSurfaceTab: boolean;
  unlocked: boolean;
  isAuthorized: boolean;
  isTelegramSubscribed: boolean;
  proseAuthDiscountPercent: number;
  proseTelegramDiscountPercent: number;
  loadedText?: string;
  loadedChaptersList?: ProseChapter[];
  tagMap: Map<string, ProseTag>;
  activeTagId: string | null;
  activeStatusFilter: ProseStatus | null;
  touchProps: ReturnType<ReturnType<typeof useTouchFeedback>['getTouchProps']>;
  isTouchActive: boolean;
  onOpenWork: (work: ProseWork, initialView?: PaywallView, openComments?: boolean) => void;
  onToggleStatusFilter: (status: ProseStatus) => void;
  onToggleTagFilter: (tagId: string) => void;
  onOpenLightbox: (state: ProseLightboxState) => void;
}

export const ProseCard = memo(function ProseCard({
  work,
  index,
  isHomeSurfaceTab,
  unlocked,
  isAuthorized,
  isTelegramSubscribed,
  proseAuthDiscountPercent,
  proseTelegramDiscountPercent,
  loadedText,
  loadedChaptersList,
  tagMap,
  activeTagId,
  activeStatusFilter,
  touchProps,
  isTouchActive,
  onOpenWork,
  onToggleStatusFilter,
  onToggleTagFilter,
  onOpenLightbox,
}: ProseCardProps) {
  const mode = getWorkAccessMode(work);
  const paid = mode === 'paid';
  const authOnly = mode === 'authorized';
  const basePrice = Number(work.priceUah || 0);
  const workPricing = getProseDiscountCalculation(basePrice, {
    authDiscountPercent: proseAuthDiscountPercent,
    isAuthorized,
    telegramDiscountPercent: proseTelegramDiscountPercent,
    isTelegramSubscribed,
  });
  const effectivePrice = workPricing.finalPriceUah;
  const pdfSizeLabel = formatFileSize(work.pdfFileSize);
  const workTags = (work.tagIds || [])
    .map((id) => tagMap.get(id))
    .filter((t): t is ProseTag => Boolean(t));
  const moodboardUrls = (work.moodboardUrls || [])
    .map((u) => (typeof u === 'string' ? u.trim() : ''))
    .filter(Boolean);
  const words = getWorkTotalWords(work, loadedText, loadedChaptersList);

  return (
    <m.article
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, delay: Math.min(index * 0.03, 0.12), ease: [0.16, 1, 0.3, 1] }}
      className="perf-card h-full"
    >
      <div
        {...touchProps}
        data-touch-active={isTouchActive ? 'true' : undefined}
        className={`touch-card group w-full h-full rounded-2xl p-4 sm:p-6 flex flex-col justify-between text-left transition-all duration-150 ${
          isHomeSurfaceTab
            ? 'bg-white dark:bg-night-lift hover:bg-paper dark:hover:bg-night-elevated shadow-[0_18px_42px_-22px_rgba(24,48,33,0.28)] hover:shadow-[0_22px_48px_-20px_rgba(24,48,33,0.36)] dark:shadow-[0_20px_46px_-20px_rgba(0,0,0,0.82)] dark:hover:shadow-[0_24px_52px_-18px_rgba(0,0,0,0.9)]'
            : 'bg-white dark:bg-night-card'
        }`}
      >
        <div>
          <div
            onClick={() => onOpenWork(work, 'offer')}
            className="flex items-start justify-between gap-2.5 text-xs cursor-pointer"
          >
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-ink-muted dark:text-parchment min-w-0">
              <span>{work.genre}</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 tabular-nums">
                <span>{work.pages} стор.</span>
                {work.status && (() => {
                  const isCompleted = work.status === 'completed';
                  const isSelectedStatus = activeStatusFilter === work.status;
                  const statusLabel = isCompleted ? 'Закінчено' : 'У процесі';
                  return (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleStatusFilter(work.status!);
                      }}
                      title={`Статус твору: ${statusLabel} (натисніть для фільтрації)`}
                      aria-label={`Статус твору: ${statusLabel}`}
                      aria-pressed={isSelectedStatus}
                      className={`inline-flex items-center justify-center rounded px-0.5 py-0.5 transition-colors cursor-pointer ${
                        isCompleted
                          ? 'text-emerald-700 dark:text-silver hover:text-emerald-900 dark:hover:text-white'
                          : 'text-amber-700 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-300'
                      } ${isSelectedStatus ? 'ring-1 ring-current bg-current/10' : ''}`}
                    >
                      {isCompleted ? (
                        <Check className="w-3.5 h-3.5 shrink-0" strokeWidth={2.4} />
                      ) : (
                        <PenLine className="w-3.5 h-3.5 shrink-0" strokeWidth={2.1} />
                      )}
                    </button>
                  );
                })()}
              </span>
              {words > 0 && (
                <span className="hidden sm:inline-flex items-center gap-1.5">
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{formatUkrainianWords(words)}</span>
                </span>
              )}
              <span aria-hidden="true">·</span>
              <span
                className={`inline-flex items-center gap-1 font-semibold ${
                  unlocked
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : paid
                      ? 'text-amber-800 dark:text-amber-300'
                      : 'text-pine dark:text-silver'
                }`}
              >
                {unlocked ? (
                  <>
                    <ShieldCheck className="w-3 h-3 shrink-0" strokeWidth={2} />
                    <span>Відкрито</span>
                  </>
                ) : paid ? (
                  <>
                    <HryvniaIcon className="w-3 h-3 shrink-0" />
                    <span>Платно · {effectivePrice} ₴</span>
                  </>
                ) : authOnly ? (
                  <>
                    <UserCheck className="w-3 h-3 shrink-0" strokeWidth={2} />
                    <span>Для акаунтів</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-3 h-3 shrink-0" strokeWidth={2} />
                    <span>Безкоштовно</span>
                  </>
                )}
              </span>
            </div>

            {work.ratingCount > 0 && (
              <span
                className="inline-flex items-center gap-1 font-mono text-xs text-ink dark:text-cream tabular-nums whitespace-nowrap shrink-0"
                title={`Рейтинг ${work.ratingAverage.toFixed(1)} з 5 (${work.ratingCount} оцінок)`}
              >
                <Star className="w-3 h-3 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                <span className="font-semibold">{work.ratingAverage.toFixed(1)}</span>
                <span className="text-ink-muted dark:text-parchment">({work.ratingCount})</span>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => onOpenWork(work, 'offer')}
            className="w-full text-left cursor-pointer"
          >

            {work.isCommunity && (
              <div className="mt-2.5 inline-flex items-center gap-2 text-xs font-medium text-ink-muted dark:text-sandstone-light">
                {work.authorPhotoUrl && (
                  <img
                    src={work.authorPhotoUrl}
                    alt={work.authorName || 'Читач'}
                    width={20}
                    height={20}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="w-5 h-5 rounded-full object-cover shrink-0"
                  />
                )}
                <span>{work.authorName || 'Читач'}</span>
              </div>
            )}

            <h3 className="mt-2.5 sm:mt-3 text-lg sm:text-[22px] font-semibold tracking-[-0.015em] text-ink dark:text-cream group-hover:text-pine dark:group-hover:text-white leading-snug transition-colors duration-150">
              <span className="prose-book-marker">{work.title}</span>
            </h3>

            {work.slogan && (
              <p className="mt-1 sm:mt-1.5 italic text-[13.5px] sm:text-[14px] text-[#4A4A46] dark:text-parchment leading-snug">
                «{work.slogan}»
              </p>
            )}

            <p className="mt-2 text-[13.5px] sm:text-sm text-ink-muted dark:text-sandstone-light leading-relaxed line-clamp-3">
              {work.excerpt}
            </p>
          </button>

          {moodboardUrls.length > 0 && (
            <div className="mt-3.5">
              <div
                className={`grid gap-2 ${
                  moodboardUrls.length === 1
                    ? 'grid-cols-1'
                    : moodboardUrls.length === 2
                      ? 'grid-cols-2'
                      : moodboardUrls.length === 3
                        ? 'grid-cols-3'
                        : 'grid-cols-2 sm:grid-cols-4'
                }`}
              >
                {moodboardUrls.slice(0, 4).map((url, mIdx) => {
                  const extraCount = mIdx === 3 ? moodboardUrls.length - 4 : 0;
                  return (
                    <button
                      key={`${url}-${mIdx}`}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenLightbox({
                          urls: moodboardUrls,
                          index: mIdx,
                          alt: `${work.isCommunity ? 'Обкладинка' : 'Муд-борд'}: ${work.title}`,
                        });
                      }}
                      aria-label={`Відкрити фото ${mIdx + 1}: ${work.title}`}
                      className={`relative group/photo rounded-xl overflow-hidden bg-paper-sand dark:bg-night-card shadow-xs cursor-zoom-in block w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pine/50 ${
                        moodboardUrls.length === 1 ? 'aspect-[16/9]' : 'aspect-[4/3]'
                      }`}
                    >
                      <EditorialImage
                        src={url}
                        alt={`${work.isCommunity ? 'Обкладинка' : 'Муд-борд'} фото ${mIdx + 1}: ${work.title}`}
                        titleFallback={`Фото ${mIdx + 1}`}
                        aspectClassName="w-full h-full"
                        className="w-full h-full object-cover group-hover/photo:scale-105 transition-transform duration-300"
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

          {workTags.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              {workTags.map((tag) => {
                const preset = getProseTagPreset(tag.color);
                const isSelectedTag = activeTagId === tag.id;
                return (
                  <button
                    key={tag.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleTagFilter(tag.id);
                    }}
                    style={preset.badgeStyle}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold tracking-[0.01em] transition-all duration-150 cursor-pointer ${preset.badgeClass} ${
                      isSelectedTag ? 'shadow-md underline underline-offset-2' : 'hover:brightness-105'
                    }`}
                    title={`Належить до: ${tag.label} (натисніть для фільтрації)`}
                  >
                    <BookMarked className="w-3 h-3 shrink-0" strokeWidth={2.1} />
                    <span>{tag.label}</span>
                    {isSelectedTag && <X className="w-3 h-3 shrink-0" strokeWidth={2.2} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="mt-5 pt-3.5 flex flex-wrap items-center justify-between gap-3 text-xs font-medium">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
            <span className="text-ink-muted dark:text-parchment tabular-nums whitespace-nowrap">
              {work.publishedAt}
            </span>

            {(work.chapters?.length || 0) > 0 && (
              <button
                type="button"
                onClick={() => onOpenWork(work, 'offer')}
                className="inline-flex items-center gap-1.5 text-ink-muted dark:text-sandstone-light cursor-pointer hover:text-ink dark:hover:text-cream transition-colors whitespace-nowrap"
              >
                <FolderOpen className="w-3.5 h-3.5 shrink-0 text-pine dark:text-silver" strokeWidth={1.85} />
                <span className="tabular-nums">Тека · {(work.chapters?.length || 0) + 1} розд.</span>
              </button>
            )}

            {work.hasPdf && (
              <button
                type="button"
                onClick={() => onOpenWork(work, 'offer')}
                className="inline-flex items-center gap-1.5 text-ink-muted dark:text-sandstone-light min-w-0 truncate cursor-pointer hover:text-ink dark:hover:text-cream transition-colors"
              >
                <FileText className="w-3.5 h-3.5 shrink-0" strokeWidth={1.85} />
                <span className="truncate tabular-nums">PDF{pdfSizeLabel ? ` · ${pdfSizeLabel}` : ''}</span>
              </button>
            )}

            {work.reviews.length > 0 && (!paid || unlocked) && (
              <button
                type="button"
                onClick={() => onOpenWork(work, 'offer', true)}
                className="inline-flex items-center text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream transition-colors cursor-pointer shrink-0"
                title="Відгуки читачів"
                aria-label="Відгуки читачів"
              >
                <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.75} />
              </button>
            )}
          </div>

          {paid && unlocked ? (
            <a
              href={getProseReaderWindowUrl(work.id)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => trackClick(`prose:${work.id}`, `Проза (нове вікно): «${work.title}»`, 'content')}
              className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer text-pine-deep dark:text-silver font-semibold hover:text-pine dark:hover:text-white"
            >
              <span>{work.hasPdf ? 'Читати PDF' : 'Читати'}</span>
              <ArrowUpRight
                className="w-3.5 h-3.5 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform duration-150 will-change-transform"
                strokeWidth={1.85}
              />
            </a>
          ) : (
            <button
              type="button"
              onClick={() => onOpenWork(work, 'offer')}
              className={`inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                authOnly && unlocked
                  ? 'text-pine-deep dark:text-silver font-semibold'
                  : 'text-ink-muted dark:text-parchment group-hover:text-pine dark:group-hover:text-white'
              }`}
            >
              <span>
                {work.hasPdf && unlocked
                  ? 'Читати PDF'
                  : authOnly && !unlocked
                    ? 'Читати фрагмент'
                    : paid && !unlocked
                      ? 'Читати фрагмент'
                      : 'Читати'}
              </span>
              <ArrowUpRight
                className="w-3.5 h-3.5 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform duration-150 will-change-transform"
                strokeWidth={1.85}
              />
            </button>
          )}
        </div>
      </div>
    </m.article>
  );
});
