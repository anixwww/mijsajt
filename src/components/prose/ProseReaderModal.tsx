import {
  ArrowLeft,
  ArrowUpRight,
  Bookmark,
  BookmarkCheck,
  BookMarked,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Highlighter,
  Lock,
  Maximize2,
  MessageSquare,
  PenLine,
  ShieldCheck,
  Star,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { AnimatePresence, m, useMotionValue, useSpring } from 'motion/react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { createPortal } from 'react-dom';
import type { GuestUser, ProseChapter, ProseTag, ProseWork } from '../../types.ts';
import { trackClick } from '../../utils/analytics.ts';
import {
  addProseHighlight,
  getParagraphSelectionOffsets,
  PROSE_BOOKMARKS_STORAGE_KEY,
  PROSE_HIGHLIGHTS_STORAGE_KEY,
  readProseBookmarks,
  readProseHighlights,
  removeProseBookmark,
  removeProseHighlight,
  saveProseBookmark,
  splitParagraphWithHighlights,
  type ProseBookmark,
  type ProseHighlight,
} from '../../utils/proseAnnotations.ts';
import {
  countProseWords,
  paginateProseText,
  PROSE_WORDS_PER_PAGE,
} from '../../utils/prosePagination.ts';
import { getProseTagPreset } from '../../utils/proseTagColors.ts';
import { preserveFormattedText } from '../../utils/textFormatting.ts';
import { getProseReaderWindowUrl } from '../../utils/urlRouting.ts';
import { EditorialImage } from '../EditorialImage.tsx';
import { ReviewsBlock } from '../ReviewsBlock.tsx';
import { SwipeStarRating } from '../SwipeStarRating.tsx';
import {
  formatFileSize,
  formatUkrainianWords,
  getWorkTotalWords,
  type ProseLightboxState,
} from './proseHelpers.ts';
import { ProsePaywallPanel, type ProsePaywallPanelProps } from './ProsePaywallPanel.tsx';

export interface ProseReaderModalProps
  extends Omit<
    ProsePaywallPanelProps,
    'activeWork' | 'activeChapters'
  > {
  activeWork: ProseWork | null;
  standaloneReader?: boolean;
  activeChapterId: string;
  setActiveChapterId: Dispatch<SetStateAction<string>>;
  activePageIndex: number;
  setActivePageIndex: Dispatch<SetStateAction<number>>;
  largeText: boolean;
  setLargeText: Dispatch<SetStateAction<boolean>>;
  activeWorkPaid: boolean;
  activeWorkUnlocked: boolean;
  activeFullText: string;
  activeChapters: ProseChapter[];
  activePdfUrl?: string;
  activePreviewText: string;
  activeOrderCode?: string;
  loadingWorkId: string | null;
  loadContentError: string | null;
  justUnlockedOrder: { workId: string; orderCode: string } | null;
  pendingRating: number | null;
  setPendingRating: Dispatch<SetStateAction<number | null>>;
  ratingSubmittingId: string | null;
  ratingFeedback: { workId: string; text: string; isError?: boolean } | null;
  setRatingFeedback: Dispatch<SetStateAction<{ workId: string; text: string; isError?: boolean } | null>>;
  commentsOpen: boolean;
  setCommentsOpen: Dispatch<SetStateAction<boolean>>;
  tagMap: Map<string, ProseTag>;
  lightboxOpen: boolean;
  onOpenLightbox: (state: ProseLightboxState) => void;
  closeWork: () => void;
  fetchUnlockedPdf: (work: ProseWork, explicitOrderCode?: string) => Promise<void>;
  fetchUnlockedText: (work: ProseWork, explicitOrderCode?: string) => Promise<void>;
  handleConfirmRating: (work: ProseWork, rating: number) => Promise<void>;
  handleWithdrawRating: (work: ProseWork) => Promise<void>;
  guestUser: GuestUser | null;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  isAdmin: boolean;
  getAdminToken?: () => Promise<string | null>;
  onOpenAuthModal: () => void;
  onProseUpdated: (updatedProse: ProseWork) => void;
  modalScrollRef: RefObject<HTMLDivElement | null>;
  reviewsDockRef: RefObject<HTMLDivElement | null>;
}

export function ProseReaderModal({
  activeWork,
  standaloneReader = false,
  activeChapterId,
  setActiveChapterId,
  activePageIndex,
  setActivePageIndex,
  largeText,
  setLargeText,
  activeWorkPaid,
  activeWorkAuthorizedOnly,
  activeWorkUnlocked,
  activeFullText,
  activeChapters,
  activePdfUrl,
  activePreviewText,
  activeOrderCode,
  loadingWorkId,
  loadContentError,
  justUnlockedOrder,
  pendingRating,
  setPendingRating,
  ratingSubmittingId,
  ratingFeedback,
  setRatingFeedback,
  commentsOpen,
  setCommentsOpen,
  tagMap,
  lightboxOpen,
  onOpenLightbox,
  closeWork,
  fetchUnlockedPdf,
  fetchUnlockedText,
  handleConfirmRating,
  handleWithdrawRating,
  guestUser,
  getGuestToken,
  isAdmin,
  getAdminToken,
  onOpenAuthModal,
  onProseUpdated,
  modalScrollRef,
  reviewsDockRef,
  ...paywallProps
}: ProseReaderModalProps) {
  const modalContentRef = useRef<HTMLDivElement>(null);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const readableTextRef = useRef<HTMLDivElement>(null);
  const pendingBookmarkTargetRef = useRef<{
    chapterId: string;
    pageIndex: number;
    scrollRatio: number;
  } | null>(null);
  const [showReadingProgress, setShowReadingProgress] = useState(false);
  const readingProgressMV = useMotionValue(0);
  const smoothReadingProgress = useSpring(readingProgressMV, {
    stiffness: 340,
    damping: 36,
    restDelta: 0.001,
  });

  const annotationUserKey = guestUser?.firebaseUid || guestUser?.uid || 'guest';
  const [bookmarks, setBookmarks] = useState<ProseBookmark[]>([]);
  const [highlights, setHighlights] = useState<ProseHighlight[]>([]);
  const [annotationsPanelOpen, setAnnotationsPanelOpen] = useState(false);
  const [highlighterMode, setHighlighterMode] = useState(false);
  const [pendingSelection, setPendingSelection] = useState<{
    chapterId: string;
    pageIndex: number;
    paragraphIndex: number;
    startOffset: number;
    endOffset: number;
    quoteText: string;
    fullParagraph: string;
  } | null>(null);
  const [activeHighlightAction, setActiveHighlightAction] = useState<ProseHighlight | null>(null);
  const [annotationNotice, setAnnotationNotice] = useState<string | null>(null);

  const selectedChapter = useMemo(
    () => (activeChapterId === 'base' ? null : activeChapters.find((ch) => ch.id === activeChapterId) || null),
    [activeChapters, activeChapterId]
  );
  const selectedChapterIndex = selectedChapter
    ? activeChapters.findIndex((ch) => ch.id === selectedChapter.id)
    : -1;
  const activeChapterTitle = selectedChapter ? selectedChapter.title : 'Основний текст';
  const activeChapterText = selectedChapter ? selectedChapter.content : activeFullText;
  const paginatedPages = useMemo(
    () => paginateProseText(activeChapterText, PROSE_WORDS_PER_PAGE),
    [activeChapterText]
  );
  const totalSectionPages = paginatedPages.length;
  const safePageIndex = totalSectionPages > 0 ? Math.min(activePageIndex, totalSectionPages - 1) : 0;
  const currentPageParagraphs = paginatedPages[safePageIndex] ?? [];
  const currentPageWords = useMemo(
    () => countProseWords(currentPageParagraphs.join(' ')),
    [currentPageParagraphs]
  );

  const goToPage = useCallback(
    (nextIndex: number) => {
      const clamped = Math.max(0, Math.min(nextIndex, Math.max(0, totalSectionPages - 1)));
      setActivePageIndex(clamped);
      setPendingSelection(null);
      setActiveHighlightAction(null);
      if (modalScrollRef.current) {
        modalScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [totalSectionPages, setActivePageIndex, modalScrollRef]
  );

  const showFontSizeToggle = Boolean(activeChapterText.trim()) || !activeWorkUnlocked;
  const hasReadableText = Boolean(
    activeWork &&
      activeWorkUnlocked &&
      loadingWorkId !== activeWork.id &&
      !loadContentError &&
      activeChapterText.trim().length > 0
  );

  const currentPageBookmark = useMemo(
    () =>
      bookmarks.find((b) => b.chapterId === activeChapterId && b.pageIndex === safePageIndex) || null,
    [bookmarks, activeChapterId, safePageIndex]
  );

  const latestOtherBookmark = useMemo(
    () =>
      bookmarks.find((b) => b.chapterId !== activeChapterId || b.pageIndex !== safePageIndex) || null,
    [bookmarks, activeChapterId, safePageIndex]
  );

  useEffect(() => {
    if (!activeWork) {
      setBookmarks([]);
      setHighlights([]);
      setAnnotationsPanelOpen(false);
      setHighlighterMode(false);
      setPendingSelection(null);
      setActiveHighlightAction(null);
      setAnnotationNotice(null);
      return;
    }
    setBookmarks(readProseBookmarks(annotationUserKey, activeWork.id));
    setHighlights(readProseHighlights(annotationUserKey, activeWork.id));
  }, [activeWork, annotationUserKey]);

  useEffect(() => {
    if (!activeWork) return;
    const onStorageSync = (e: StorageEvent) => {
      if (!e.key) return;
      if (e.key.startsWith(PROSE_BOOKMARKS_STORAGE_KEY)) {
        setBookmarks(readProseBookmarks(annotationUserKey, activeWork.id));
      } else if (e.key.startsWith(PROSE_HIGHLIGHTS_STORAGE_KEY)) {
        setHighlights(readProseHighlights(annotationUserKey, activeWork.id));
      }
    };
    window.addEventListener('storage', onStorageSync);
    return () => window.removeEventListener('storage', onStorageSync);
  }, [activeWork, annotationUserKey]);

  useEffect(() => {
    if (!annotationNotice) return;
    const timer = window.setTimeout(() => setAnnotationNotice(null), 2400);
    return () => window.clearTimeout(timer);
  }, [annotationNotice]);

  const handleToggleCurrentBookmark = useCallback(() => {
    if (!activeWork || !hasReadableText) return;
    if (currentPageBookmark) {
      const next = removeProseBookmark(annotationUserKey, activeWork.id, currentPageBookmark.id);
      setBookmarks(next);
      setAnnotationNotice('Закладку прибрано');
      trackClick(`prose_bookmark:remove:${activeWork.id}`, `Прибрано закладку: «${activeWork.title}»`, 'action');
      return;
    }
    const el = modalScrollRef.current;
    const maxScroll = el ? el.scrollHeight - el.clientHeight : 0;
    const scrollRatio =
      el && maxScroll > 20 ? Math.min(1, Math.max(0, el.scrollTop / maxScroll)) : 0;
    const firstPara = currentPageParagraphs.find((p) => p.trim().length > 0) || '';
    const cleanExcerpt = firstPara.replace(/\s+/g, ' ').trim();
    const excerpt = cleanExcerpt.length > 110 ? `${cleanExcerpt.slice(0, 110)}…` : cleanExcerpt;

    const next = saveProseBookmark(annotationUserKey, {
      workId: activeWork.id,
      chapterId: activeChapterId,
      chapterTitle: activeChapterTitle,
      pageIndex: safePageIndex,
      scrollRatio,
      excerpt,
    });
    setBookmarks(next);
    setAnnotationNotice('Закладку збережено');
    trackClick(`prose_bookmark:add:${activeWork.id}`, `Збережено закладку: «${activeWork.title}»`, 'action');
  }, [
    activeWork,
    hasReadableText,
    currentPageBookmark,
    annotationUserKey,
    modalScrollRef,
    currentPageParagraphs,
    activeChapterId,
    activeChapterTitle,
    safePageIndex,
  ]);

  const handleJumpToBookmark = useCallback(
    (bm: ProseBookmark) => {
      pendingBookmarkTargetRef.current = {
        chapterId: bm.chapterId,
        pageIndex: bm.pageIndex,
        scrollRatio: bm.scrollRatio,
      };
      setAnnotationsPanelOpen(false);
      setPendingSelection(null);
      setActiveHighlightAction(null);
      if (bm.chapterId !== activeChapterId) {
        setActiveChapterId(bm.chapterId);
      } else {
        setActivePageIndex(bm.pageIndex);
      }
    },
    [activeChapterId, setActiveChapterId, setActivePageIndex]
  );

  const handleJumpToHighlight = useCallback(
    (hl: ProseHighlight) => {
      pendingBookmarkTargetRef.current = {
        chapterId: hl.chapterId,
        pageIndex: hl.pageIndex,
        scrollRatio: 0.15,
      };
      setAnnotationsPanelOpen(false);
      setPendingSelection(null);
      setActiveHighlightAction(hl);
      if (hl.chapterId !== activeChapterId) {
        setActiveChapterId(hl.chapterId);
      } else {
        setActivePageIndex(hl.pageIndex);
      }
    },
    [activeChapterId, setActiveChapterId, setActivePageIndex]
  );

  const handleDeleteBookmark = useCallback(
    (bookmarkId: string) => {
      if (!activeWork) return;
      setBookmarks(removeProseBookmark(annotationUserKey, activeWork.id, bookmarkId));
      setAnnotationNotice('Закладку видалено');
    },
    [activeWork, annotationUserKey]
  );

  const handleDeleteHighlight = useCallback(
    (highlightId: string) => {
      if (!activeWork) return;
      setHighlights(removeProseHighlight(annotationUserKey, activeWork.id, highlightId));
      if (activeHighlightAction?.id === highlightId) {
        setActiveHighlightAction(null);
      }
      setAnnotationNotice('Виділення цитати прибрано');
    },
    [activeWork, annotationUserKey, activeHighlightAction]
  );

  const handleConfirmPendingHighlight = useCallback(() => {
    if (!activeWork || !pendingSelection) return;
    const next = addProseHighlight(
      annotationUserKey,
      {
        workId: activeWork.id,
        chapterId: pendingSelection.chapterId,
        chapterTitle: activeChapterTitle,
        pageIndex: pendingSelection.pageIndex,
        paragraphIndex: pendingSelection.paragraphIndex,
        startOffset: pendingSelection.startOffset,
        endOffset: pendingSelection.endOffset,
        quoteText: pendingSelection.quoteText,
      },
      pendingSelection.fullParagraph
    );
    setHighlights(next);
    setPendingSelection(null);
    window.getSelection()?.removeAllRanges();
    setAnnotationNotice('Цитату виділено жовтим маркером');
    trackClick(`prose_highlight:add:${activeWork.id}`, `Виділено цитату: «${activeWork.title}»`, 'action');
  }, [activeWork, pendingSelection, annotationUserKey, activeChapterTitle]);

  const handleCopyQuoteText = useCallback(async (text: string) => {
    if (!text.trim()) return;
    try {
      await navigator.clipboard?.writeText(text.trim());
      setAnnotationNotice('Цитату скопійовано');
    } catch {
      setAnnotationNotice('Не вдалося скопіювати');
    }
  }, []);

  const inspectCurrentTextSelection = useCallback(() => {
    if (!hasReadableText || !readableTextRef.current) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      return;
    }
    const range = selection.getRangeAt(0);
    if (!readableTextRef.current.contains(range.startContainer)) {
      return;
    }

    const startNode =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as HTMLElement)
        : range.startContainer.parentElement;
    const startPara = startNode?.closest<HTMLElement>('[data-prose-para]');
    if (!startPara || !readableTextRef.current.contains(startPara)) {
      return;
    }

    const paraAttr = startPara.getAttribute('data-prose-para');
    const paragraphIndex = paraAttr !== null ? Number.parseInt(paraAttr, 10) : Number.NaN;
    if (!Number.isFinite(paragraphIndex) || paragraphIndex < 0) return;
    const fullParagraph = currentPageParagraphs[paragraphIndex] || '';
    if (!fullParagraph) return;

    const endNode =
      range.endContainer.nodeType === Node.ELEMENT_NODE
        ? (range.endContainer as HTMLElement)
        : range.endContainer.parentElement;
    const endPara = endNode?.closest<HTMLElement>('[data-prose-para]');

    let effectiveRange = range;
    if (endPara !== startPara) {
      effectiveRange = document.createRange();
      effectiveRange.setStart(range.startContainer, range.startOffset);
      effectiveRange.setEnd(startPara, startPara.childNodes.length);
    }

    const offsets = getParagraphSelectionOffsets(startPara, effectiveRange);
    if (!offsets) return;

    setActiveHighlightAction(null);
    setPendingSelection({
      chapterId: activeChapterId,
      pageIndex: safePageIndex,
      paragraphIndex,
      startOffset: offsets.startOffset,
      endOffset: offsets.endOffset,
      quoteText: offsets.text.trim(),
      fullParagraph,
    });
  }, [hasReadableText, currentPageParagraphs, activeChapterId, safePageIndex]);

  useEffect(() => {
    if (!hasReadableText) return;
    let timerId: number | null = null;
    const onSelectionChange = () => {
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        inspectCurrentTextSelection();
      }, 110);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [hasReadableText, inspectCurrentTextSelection]);

  const handleParagraphClickInHighlighterMode = useCallback(
    (paragraphIndex: number, paragraphText: string) => {
      if (!highlighterMode || !activeWork || !hasReadableText) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
        inspectCurrentTextSelection();
        return;
      }
      if (!paragraphText.trim()) return;
      const next = addProseHighlight(
        annotationUserKey,
        {
          workId: activeWork.id,
          chapterId: activeChapterId,
          chapterTitle: activeChapterTitle,
          pageIndex: safePageIndex,
          paragraphIndex,
          startOffset: 0,
          endOffset: paragraphText.length,
          quoteText: paragraphText.trim(),
        },
        paragraphText
      );
      setHighlights(next);
      setAnnotationNotice('Абзац виділено жовтим маркером');
    },
    [
      highlighterMode,
      activeWork,
      hasReadableText,
      inspectCurrentTextSelection,
      annotationUserKey,
      activeChapterId,
      activeChapterTitle,
      safePageIndex,
    ]
  );

  const renderHighlightedParagraphs = useCallback(
    (paragraphs: string[]) => (
      <div
        ref={readableTextRef}
        onMouseUp={() => window.requestAnimationFrame(inspectCurrentTextSelection)}
        onTouchEnd={() => window.setTimeout(inspectCurrentTextSelection, 60)}
        className={`text-ink dark:text-cream space-y-5 leading-[1.78] select-text ${
          largeText ? 'text-lg' : 'text-base'
        } ${highlighterMode ? 'cursor-text' : ''}`}
      >
        {paragraphs.map((paragraph, index) => {
          const paraHighlights = highlights.filter(
            (h) =>
              h.chapterId === activeChapterId &&
              h.pageIndex === safePageIndex &&
              h.paragraphIndex === index
          );
          const segments = splitParagraphWithHighlights(paragraph, paraHighlights);
          return (
            <p
              key={`${activeChapterId}-${safePageIndex}-${index}`}
              data-prose-para={index}
              onClick={() => handleParagraphClickInHighlighterMode(index, paragraph)}
              className={`whitespace-pre-wrap transition-colors duration-150 ${
                highlighterMode
                  ? 'rounded-lg px-2 -mx-2 hover:bg-amber-400/10 dark:hover:bg-amber-300/10'
                  : ''
              }`}
            >
              {segments.map((seg, segIdx) =>
                seg.highlight ? (
                  <mark
                    key={`${seg.highlight.id}-${segIdx}`}
                    data-highlight-id={seg.highlight.id}
                    onClick={(e) => {
                      const sel = window.getSelection();
                      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
                      e.stopPropagation();
                      setPendingSelection(null);
                      setActiveHighlightAction((prev) =>
                        prev?.id === seg.highlight?.id ? null : seg.highlight
                      );
                    }}
                    className="prose-quote-marker cursor-pointer"
                    title="Натисніть, щоб скопіювати або прибрати виділення"
                  >
                    {seg.text}
                  </mark>
                ) : (
                  <span key={segIdx}>{seg.text}</span>
                )
              )}
            </p>
          );
        })}
      </div>
    ),
    [
      inspectCurrentTextSelection,
      largeText,
      highlighterMode,
      highlights,
      activeChapterId,
      safePageIndex,
      handleParagraphClickInHighlighterMode,
    ]
  );

  const updateReadingProgress = useCallback(() => {
    const el = modalScrollRef.current;
    if (!el || !hasReadableText) {
      setShowReadingProgress(false);
      readingProgressMV.set(0);
      progressBarRef.current?.setAttribute('aria-valuenow', '0');
      return;
    }

    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 32) {
      setShowReadingProgress(false);
      readingProgressMV.set(0);
      progressBarRef.current?.setAttribute('aria-valuenow', '0');
      return;
    }

    setShowReadingProgress(true);
    const ratio = Math.min(1, Math.max(0, el.scrollTop / maxScroll));
    readingProgressMV.set(ratio);
    progressBarRef.current?.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  }, [hasReadableText, readingProgressMV, modalScrollRef]);

  useEffect(() => {
    const target = pendingBookmarkTargetRef.current;
    if (target && target.chapterId === activeChapterId) {
      setActivePageIndex(target.pageIndex);
      setPendingSelection(null);
      return;
    }
    setActivePageIndex(0);
    setPendingSelection(null);
    setActiveHighlightAction(null);
    readingProgressMV.jump(0);
    setShowReadingProgress(false);
    if (modalScrollRef.current) {
      modalScrollRef.current.scrollTop = 0;
    }
  }, [activeWork?.id, activeChapterId, readingProgressMV, setActivePageIndex, modalScrollRef]);

  useEffect(() => {
    const target = pendingBookmarkTargetRef.current;
    if (!target || !hasReadableText) return;
    if (target.chapterId !== activeChapterId || safePageIndex !== target.pageIndex) return;
    const ratio = target.scrollRatio;
    pendingBookmarkTargetRef.current = null;
    const rafId = window.requestAnimationFrame(() => {
      const el = modalScrollRef.current;
      if (!el) return;
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTo({ top: Math.round(maxScroll * ratio), behavior: 'smooth' });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [hasReadableText, activeChapterId, safePageIndex, modalScrollRef]);

  useEffect(() => {
    if (!activeWork) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (lightboxOpen) return;
        closeWork();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeWork, lightboxOpen, closeWork]);

  useEffect(() => {
    if (!hasReadableText || totalSectionPages <= 1 || lightboxOpen) return;
    const onArrowKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowRight' && safePageIndex < totalSectionPages - 1) {
        e.preventDefault();
        goToPage(safePageIndex + 1);
      } else if (e.key === 'ArrowLeft' && safePageIndex > 0) {
        e.preventDefault();
        goToPage(safePageIndex - 1);
      }
    };
    window.addEventListener('keydown', onArrowKey);
    return () => window.removeEventListener('keydown', onArrowKey);
  }, [hasReadableText, totalSectionPages, safePageIndex, goToPage, lightboxOpen]);

  useEffect(() => {
    if (!activeWork) {
      setShowReadingProgress(false);
      readingProgressMV.jump(0);
      return;
    }

    const rafId = window.requestAnimationFrame(() => {
      updateReadingProgress();
    });

    const scrollEl = modalScrollRef.current;
    const contentEl = modalContentRef.current;
    const onScroll = () => updateReadingProgress();

    scrollEl?.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        updateReadingProgress();
      });
      if (scrollEl) observer.observe(scrollEl);
      if (contentEl) observer.observe(contentEl);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      scrollEl?.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      observer?.disconnect();
    };
  }, [
    activeWork,
    activeChapterId,
    activeChapterText,
    safePageIndex,
    largeText,
    loadingWorkId,
    activeWorkUnlocked,
    updateReadingProgress,
    readingProgressMV,
    modalScrollRef,
  ]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {activeWork && (
        <m.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className={`fixed inset-0 z-50 flex items-center justify-center ${
            standaloneReader
              ? 'bg-paper dark:bg-night-panel p-0'
              : 'bg-ink/72 dark:bg-black/82 p-2 sm:p-6'
          }`}
          onClick={standaloneReader ? undefined : closeWork}
          role="dialog"
          aria-modal="true"
          aria-labelledby="prose-modal-title"
        >
          <AnimatePresence>
            {showReadingProgress && (
              <m.div
                ref={progressBarRef}
                key="prose-reading-progress"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                role="progressbar"
                aria-label="Прогрес читання твору"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={0}
                className="fixed top-0 left-0 right-0 z-[60] h-[3px] pointer-events-none bg-ink/10 dark:bg-white/10"
              >
                <m.div
                  style={{ scaleX: smoothReadingProgress }}
                  className="h-full w-full origin-left bg-pear-pine-gradient"
                />
              </m.div>
            )}
          </AnimatePresence>

          <m.div
            ref={modalScrollRef}
            initial={standaloneReader ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 12 }}
            animate={standaloneReader ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={standaloneReader ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 12 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className={`bg-paper dark:bg-night-panel overflow-y-auto overscroll-contain will-change-transform text-ink dark:text-cream ${
              standaloneReader
                ? 'w-full h-[100dvh] max-h-[100dvh] rounded-none px-4 pt-5 pb-28 sm:px-8 sm:pt-8 sm:pb-28'
                : 'rounded-2xl max-w-3xl w-full max-h-[92vh] sm:max-h-[90vh] px-4 pt-4 pb-24 sm:px-8 sm:pt-8 sm:pb-24 md:px-11 md:pt-11 md:pb-24 shadow-xl'
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            <div ref={modalContentRef} className={standaloneReader ? 'max-w-3xl mx-auto' : undefined}>
              <div className="pb-4 sm:pb-5">
                <div className="flex items-center justify-between gap-2 mb-2.5 sm:mb-3">
                  <div className="flex items-center gap-1.5 text-xs text-ink-muted dark:text-sandstone-light min-w-0 truncate">
                    <span className="truncate">{activeWork.genre}</span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 tabular-nums shrink-0">
                      <span>{activeWork.pages} стор.</span>
                      {activeWork.status && (
                        <span
                          title={activeWork.status === 'completed' ? 'Закінчено' : 'У процесі'}
                          aria-label={activeWork.status === 'completed' ? 'Закінчено' : 'У процесі'}
                          className={`inline-flex items-center ${
                            activeWork.status === 'completed'
                              ? 'text-emerald-700 dark:text-silver'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {activeWork.status === 'completed' ? (
                            <Check className="w-3.5 h-3.5 shrink-0" strokeWidth={2.4} />
                          ) : (
                            <PenLine className="w-3.5 h-3.5 shrink-0" strokeWidth={2.1} />
                          )}
                        </span>
                      )}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2 shrink-0">
                    {hasReadableText && (
                      <>
                        <button
                          type="button"
                          onClick={handleToggleCurrentBookmark}
                          aria-pressed={Boolean(currentPageBookmark)}
                          title={currentPageBookmark ? 'Прибрати закладку' : 'Додати закладку на цій сторінці'}
                          aria-label={currentPageBookmark ? 'Прибрати закладку' : 'Додати закладку'}
                          className={`min-h-[36px] sm:min-h-[40px] px-2.5 sm:px-3 py-1.5 inline-flex items-center gap-1.5 rounded-lg bg-transparent text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            currentPageBookmark
                              ? 'text-pine-deep dark:text-silver font-semibold'
                              : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream'
                          }`}
                        >
                          {currentPageBookmark ? (
                            <BookmarkCheck className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
                          ) : (
                            <Bookmark className="w-3.5 h-3.5 shrink-0" strokeWidth={1.85} />
                          )}
                          <span className="hidden sm:inline">
                            {currentPageBookmark ? 'У закладках' : 'Закладка'}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            if (pendingSelection) {
                              handleConfirmPendingHighlight();
                            } else {
                              setHighlighterMode((prev) => !prev);
                              setActiveHighlightAction(null);
                            }
                          }}
                          aria-pressed={highlighterMode}
                          title="Виділити цитату жовтим фломастером"
                          aria-label="Виділити цитату"
                          className={`min-h-[36px] sm:min-h-[40px] px-2.5 sm:px-3 py-1.5 inline-flex items-center gap-1.5 rounded-lg bg-transparent text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            highlighterMode || pendingSelection
                              ? 'text-amber-700 dark:text-[#FACC15] font-semibold'
                              : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream'
                          }`}
                        >
                          <Highlighter className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
                          <span className="hidden md:inline">Виділити цитату</span>
                        </button>

                        {(bookmarks.length > 0 || highlights.length > 0) && (
                          <button
                            type="button"
                            onClick={() => setAnnotationsPanelOpen((prev) => !prev)}
                            aria-expanded={annotationsPanelOpen}
                            title="Закладки та виділені цитати"
                            className={`min-h-[36px] sm:min-h-[40px] px-2.5 sm:px-3 py-1.5 inline-flex items-center gap-1.5 rounded-lg bg-transparent text-xs font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                              annotationsPanelOpen
                                ? 'text-ink dark:text-cream font-semibold underline underline-offset-4'
                                : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream'
                            }`}
                          >
                            <span>{bookmarks.length + highlights.length}</span>
                          </button>
                        )}
                      </>
                    )}

                    {activeWorkPaid && activeWorkUnlocked && !standaloneReader && (
                      <a
                        href={getProseReaderWindowUrl(activeWork.id)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Відкрити у новому вікні"
                        aria-label="Відкрити твір у новому вікні"
                        className="min-h-[36px] sm:min-h-[40px] px-2.5 sm:px-3 py-1.5 inline-flex items-center gap-1.5 rounded-lg bg-transparent text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" strokeWidth={1.85} />
                        <span className="hidden sm:inline">Нове вікно</span>
                      </a>
                    )}

                    {showFontSizeToggle && (
                      <button
                        type="button"
                        onClick={() => setLargeText((prev) => !prev)}
                        className="inline-flex items-center justify-center min-h-[36px] sm:min-h-[40px] px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-lg bg-transparent text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                        aria-label="Змінити розмір шрифту"
                      >
                        {largeText ? 'А' : 'А+'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={closeWork}
                      className="w-9 h-9 sm:w-10 sm:h-10 inline-flex items-center justify-center bg-transparent text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream active:scale-[0.95] rounded-lg transition-all duration-150 cursor-pointer"
                      aria-label={standaloneReader ? 'Повернутися до розділу Проза' : 'Закрити вікно читання'}
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>
                </div>

                {activeWork.isCommunity && (
                  <div className="mb-2.5 inline-flex items-center gap-2 text-xs font-medium text-ink-muted dark:text-sandstone-light">
                    {activeWork.authorPhotoUrl && (
                      <img
                        src={activeWork.authorPhotoUrl}
                        alt={activeWork.authorName || 'Читач'}
                        width={20}
                        height={20}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="w-5 h-5 rounded-full object-cover shrink-0"
                      />
                    )}
                    <span>{activeWork.authorName || 'Читач'}</span>
                  </div>
                )}

                <h3
                  id="prose-modal-title"
                  className="text-xl sm:text-2xl md:text-3xl font-semibold tracking-[-0.02em] text-ink dark:text-cream leading-[1.24] sm:leading-tight"
                >
                  <span className="prose-book-marker">{activeWork.title}</span>
                </h3>
                {activeWork.slogan && (
                  <p className="mt-1.5 italic text-[14px] sm:text-base text-ink-muted dark:text-sandstone-light leading-snug">
                    «{activeWork.slogan}»
                  </p>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[11px] sm:text-xs text-ink-muted dark:text-sandstone-light">

                  {(activeWork.tagIds || [])
                    .map((id) => tagMap.get(id))
                    .filter((t): t is ProseTag => Boolean(t))
                    .map((tag) => {
                      const preset = getProseTagPreset(tag.color);
                      return (
                        <span
                          key={tag.id}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-paper-warm/85 dark:bg-night-elevated text-ink dark:text-cream font-medium"
                        >
                          <BookMarked
                            className="w-3 h-3 shrink-0"
                            style={{ color: preset.hex }}
                            strokeWidth={2.1}
                          />
                          <span>{tag.label}</span>
                        </span>
                      );
                    })}

                  {(() => {
                    const modalWords = getWorkTotalWords(activeWork, activeFullText, activeChapters);
                    if (modalWords <= 0) return null;
                    return <span className="tabular-nums">{formatUkrainianWords(modalWords)}</span>;
                  })()}

                  <span className="tabular-nums">{activeWork.publishedAt}</span>

                  {activeWork.ratingCount > 0 && (
                    <span className="inline-flex items-center gap-1 font-mono text-ink dark:text-cream tabular-nums">
                      <Star className="w-3 h-3 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                      <span className="font-semibold">{activeWork.ratingAverage.toFixed(1)}</span>
                      <span className="text-ink-muted dark:text-sandstone-light">({activeWork.ratingCount})</span>
                    </span>
                  )}

                  {activeWorkAuthorizedOnly && (
                    <span className="inline-flex items-center gap-1 font-medium text-pine dark:text-silver">
                      <UserCheck className="w-3.5 h-3.5" strokeWidth={2} />
                      <span>{activeWorkUnlocked ? 'Відкрито' : 'Для авторизованих'}</span>
                    </span>
                  )}

                  {activeWorkPaid &&
                    (activeWorkUnlocked ? (
                      <span className="text-pine-deep dark:text-silver font-medium tabular-nums">
                        {activeOrderCode ? `Доступ відкрито (#${activeOrderCode})` : 'Доступ відкрито'}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-mono font-semibold text-pine dark:text-silver tabular-nums">
                        {paywallProps.activeWorkHasDiscount ? (
                          <>
                            <span>Доступ</span>
                            <span className="line-through text-[#88857D] font-normal">
                              {paywallProps.activeWorkBasePrice} ₴
                            </span>
                            <span>{paywallProps.activeWorkEffectivePrice} ₴</span>
                            <span className="text-pine-deep dark:text-silver">
                              (−{paywallProps.activeWorkAppliedDiscountPercent}%)
                            </span>
                          </>
                        ) : (
                          <span>Доступ · {paywallProps.activeWorkBasePrice} ₴</span>
                        )}
                      </span>
                    ))}
                </div>
              </div>

              {activeWork.moodboardUrls &&
                activeWork.moodboardUrls.length > 0 &&
                (activeWork.isCommunity ? (
                  <div className="pt-3 pb-4 max-w-[65ch] mx-auto space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-ink-muted dark:text-sandstone-light">Обкладинка</span>
                      {activeWork.moodboardUrls.length > 1 && (
                        <span className="text-[11px] font-mono text-ink-muted dark:text-sandstone-light tabular-nums">
                          {activeWork.moodboardUrls.length} фото
                        </span>
                      )}
                    </div>
                    <div className="space-y-3">
                      {activeWork.moodboardUrls.map((url, mIdx) => (
                        <button
                          key={`${url}-${mIdx}`}
                          type="button"
                          onClick={() =>
                            onOpenLightbox({
                              urls: activeWork.moodboardUrls || [url],
                              index: mIdx,
                              alt: `Обкладинка: ${activeWork.title}`,
                            })
                          }
                          aria-label={`Відкрити обкладинку: ${activeWork.title}`}
                          className="group relative block w-full rounded-xl overflow-hidden bg-paper-sand dark:bg-night-card shadow-xs cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pine/50"
                        >
                          <img
                            src={url}
                            alt={`Обкладинка: ${activeWork.title}${
                              (activeWork.moodboardUrls?.length || 0) > 1 ? ` (${mIdx + 1})` : ''
                            }`}
                            width={800}
                            height={600}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            className="w-full h-auto block transition-transform duration-300 group-hover:scale-[1.01]"
                          />
                          <span
                            aria-hidden="true"
                            className="absolute bottom-2.5 right-2.5 inline-flex items-center justify-center w-8 h-8 rounded-lg bg-black/70 text-white opacity-85 group-hover:opacity-100 transition-opacity"
                          >
                            <Maximize2 className="w-3.5 h-3.5" strokeWidth={2} />
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="pt-4 pb-5 max-w-[65ch] mx-auto">
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                      {activeWork.moodboardUrls.map((url, mIdx) => (
                        <button
                          key={`${url}-${mIdx}`}
                          type="button"
                          onClick={() =>
                            onOpenLightbox({
                              urls: activeWork.moodboardUrls || [url],
                              index: mIdx,
                              alt: `Муд-борд: ${activeWork.title}`,
                            })
                          }
                          aria-label={`Відкрити фото ${mIdx + 1}`}
                          className="relative group rounded-xl overflow-hidden aspect-[4/3] bg-paper-sand dark:bg-night-card shadow-xs cursor-zoom-in block w-full"
                        >
                          <EditorialImage
                            src={url}
                            alt={`Муд-борд фото ${mIdx + 1}`}
                            titleFallback={`Фото ${mIdx + 1}`}
                            aspectClassName="w-full h-full"
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                        </button>
                      ))}
                    </div>
                  </div>
                ))}

              {activeChapters.length > 0 && (
                <div className="pt-4 pb-5 max-w-[65ch] mx-auto">
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink dark:text-cream">
                      <FolderOpen className="w-3.5 h-3.5 text-pine dark:text-silver" strokeWidth={1.85} />
                      <span>Зміст теки</span>
                    </span>
                    <span className="text-[11px] font-mono text-ink-muted dark:text-sandstone-light tabular-nums">
                      {activeChapters.length + 1} розд.
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Розділи твору">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeChapterId === 'base'}
                      onClick={() => setActiveChapterId('base')}
                      className={`min-h-[38px] px-2.5 py-1.5 inline-flex items-center gap-1.5 rounded-lg bg-transparent text-xs transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                        activeChapterId === 'base'
                          ? 'text-ink dark:text-cream font-semibold underline underline-offset-4'
                          : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream font-medium'
                      }`}
                    >
                      <span>Основний текст</span>
                    </button>

                    {activeChapters.map((chapter) => {
                      const isActiveChapter = activeChapterId === chapter.id;
                      return (
                        <button
                          key={chapter.id}
                          type="button"
                          role="tab"
                          aria-selected={isActiveChapter}
                          onClick={() => setActiveChapterId(chapter.id)}
                          className={`min-h-[38px] px-2.5 py-1.5 inline-flex items-center gap-1.5 rounded-lg bg-transparent text-xs transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                            isActiveChapter
                              ? 'text-ink dark:text-cream font-semibold underline underline-offset-4'
                              : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream font-medium'
                          }`}
                        >
                          {!activeWorkUnlocked && <Lock className="w-3 h-3 shrink-0 opacity-80" strokeWidth={2} />}
                          <span>{chapter.title}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {justUnlockedOrder && justUnlockedOrder.workId === activeWork.id && (
                <div className="mt-6 p-4 bg-emerald-50 dark:bg-night-card rounded-xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-emerald-900 dark:text-cream">
                  <div className="flex items-start gap-3">
                    <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-semibold tabular-nums">
                        Доступ відкрито · Замовлення #{justUnlockedOrder.orderCode}
                      </p>
                      <p className="mt-0.5 text-emerald-800/90 dark:text-[#D4D4D4] leading-relaxed">
                        {activeWork.hasPdf
                          ? 'Тепер ви можете читати всі розділи або завантажити PDF-документ. Збережіть код або email, щоб відновити доступ на іншому пристрої.'
                          : 'Тепер вам доступний увесь текст твору та всі розділи у цій теці. Збережіть код або вказаний email, щоб відновити доступ на іншому пристрої.'}
                      </p>
                    </div>
                  </div>
                  {!standaloneReader && (
                    <a
                      href={getProseReaderWindowUrl(activeWork.id)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-editorial-primary min-h-[38px] px-3.5 py-2 text-xs whitespace-nowrap shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Читати у новому вікні</span>
                    </a>
                  )}
                </div>
              )}

              {hasReadableText && (
                <div className="mt-4 max-w-[65ch] mx-auto space-y-2.5">
                  {latestOtherBookmark && !annotationsPanelOpen && (
                    <div className="px-3.5 py-2.5 rounded-xl bg-paper-warm dark:bg-night-card flex items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <Bookmark className="w-3.5 h-3.5 text-pine dark:text-silver shrink-0" />
                        <span className="truncate text-ink dark:text-cream">
                          Закладка: {latestOtherBookmark.chapterTitle} · стор. {latestOtherBookmark.pageIndex + 1}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleJumpToBookmark(latestOtherBookmark)}
                        className="px-3 py-1.5 rounded-lg bg-ink text-paper dark:bg-cream dark:text-night font-semibold hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Перейти
                      </button>
                    </div>
                  )}

                  {highlighterMode && (
                    <div className="px-3.5 py-2.5 rounded-xl bg-[#FEF08A]/75 dark:bg-[#FACC15]/15 text-xs text-[#141413] dark:text-[#FEF9C3] flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <Highlighter className="w-3.5 h-3.5 shrink-0" />
                        <span className="leading-snug">
                          Виділіть потрібну фразу або торкніться абзацу, щоб позначити жовтим фломастером
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setHighlighterMode(false)}
                        className="px-2.5 py-1 rounded-md bg-black/10 dark:bg-white/10 font-semibold hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Готово
                      </button>
                    </div>
                  )}

                  <AnimatePresence initial={false}>
                    {annotationsPanelOpen && (
                      <m.div
                        initial={{ opacity: 0, y: -6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.16 }}
                        className="p-4 rounded-xl bg-paper-warm dark:bg-night-card space-y-4"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="text-xs font-semibold uppercase tracking-[0.06em] text-ink-muted dark:text-sandstone-light">
                            Закладки й цитати
                          </h4>
                          <button
                            type="button"
                            onClick={() => setAnnotationsPanelOpen(false)}
                            className="p-1 rounded-md text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream cursor-pointer"
                            aria-label="Згорнути панель закладок і цитат"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>

                        {bookmarks.length > 0 && (
                          <div className="space-y-2">
                            <p className="text-[11px] font-medium text-ink-muted dark:text-sandstone-light">
                              Закладки ({bookmarks.length})
                            </p>
                            <div className="space-y-1.5">
                              {bookmarks.map((bm) => (
                                <div
                                  key={bm.id}
                                  className="p-2.5 rounded-lg bg-white dark:bg-night-panel flex items-start justify-between gap-2.5 text-xs"
                                >
                                  <button
                                    type="button"
                                    onClick={() => handleJumpToBookmark(bm)}
                                    className="text-left min-w-0 flex-1 space-y-0.5 cursor-pointer group"
                                  >
                                    <p className="font-semibold text-ink dark:text-cream group-hover:text-pine dark:group-hover:text-silver transition-colors tabular-nums">
                                      {bm.chapterTitle} · стор. {bm.pageIndex + 1}
                                    </p>
                                    {bm.excerpt && (
                                      <p className="text-[11px] text-ink-muted dark:text-sandstone-light line-clamp-2">
                                        {bm.excerpt}
                                      </p>
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteBookmark(bm.id)}
                                    aria-label="Видалити закладку"
                                    className="p-1.5 rounded-md text-ink-muted hover:text-rose-600 dark:hover:text-rose-400 transition-colors shrink-0 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {highlights.length > 0 && (
                          <div className="space-y-2">
                            <p className="text-[11px] font-medium text-ink-muted dark:text-sandstone-light">
                              Виділені цитати ({highlights.length})
                            </p>
                            <div className="space-y-1.5">
                              {highlights.map((hl) => (
                                <div
                                  key={hl.id}
                                  className="p-2.5 rounded-lg bg-white dark:bg-night-panel flex items-start justify-between gap-2.5 text-xs"
                                >
                                  <button
                                    type="button"
                                    onClick={() => handleJumpToHighlight(hl)}
                                    className="text-left min-w-0 flex-1 space-y-1 cursor-pointer"
                                  >
                                    <p className="text-[11px] font-mono text-ink-muted dark:text-sandstone-light tabular-nums">
                                      {hl.chapterTitle} · стор. {hl.pageIndex + 1}
                                    </p>
                                    <p className="leading-relaxed">
                                      <span className="prose-quote-marker">{hl.quoteText}</span>
                                    </p>
                                  </button>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => void handleCopyQuoteText(hl.quoteText)}
                                      aria-label="Копіювати цитату"
                                      title="Копіювати цитату"
                                      className="p-1.5 rounded-md text-ink-muted hover:text-ink dark:hover:text-cream transition-colors cursor-pointer"
                                    >
                                      <Copy className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteHighlight(hl.id)}
                                      aria-label="Прибрати виділення"
                                      title="Прибрати виділення"
                                      className="p-1.5 rounded-md text-ink-muted hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </m.div>
                    )}
                  </AnimatePresence>
                </div>
              )}

              {activeWorkUnlocked ? (
                loadingWorkId === activeWork.id ? (
                  <div className="py-10 max-w-[65ch] mx-auto space-y-4 animate-pulse" aria-live="polite">
                    <div className="h-4 bg-paper-sand dark:bg-night-elevated rounded w-full" />
                    <div className="h-4 bg-paper-sand dark:bg-night-elevated rounded w-11/12" />
                    <div className="h-4 bg-paper-sand dark:bg-night-elevated rounded w-4/5" />
                    <div className="h-4 bg-paper-sand dark:bg-night-elevated rounded w-full mt-6" />
                    <div className="h-4 bg-paper-sand dark:bg-night-elevated rounded w-10/12" />
                  </div>
                ) : loadContentError ? (
                  <div className="py-10 text-center space-y-4">
                    <p className="text-sm text-rose-700 dark:text-rose-400">{loadContentError}</p>
                    <button
                      type="button"
                      onClick={() =>
                        activeWork.hasPdf ? fetchUnlockedPdf(activeWork) : fetchUnlockedText(activeWork)
                      }
                      className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 bg-transparent text-xs font-medium text-ink dark:text-cream underline underline-offset-4 hover:opacity-75 cursor-pointer"
                    >
                      Спробувати ще раз
                    </button>
                  </div>
                ) : selectedChapter ? (
                  <div className="pt-6 space-y-6 max-w-[65ch] mx-auto">
                    <div className="pb-2 flex flex-wrap items-end justify-between gap-2">
                      <div>
                        <p className="text-xs text-ink-muted dark:text-sandstone-light tabular-nums mb-1">
                          {selectedChapter.publishedAt}
                        </p>
                        <h4 className="font-serif text-2xl sm:text-3xl font-semibold text-ink dark:text-cream">
                          {selectedChapter.title}
                        </h4>
                      </div>
                      {totalSectionPages > 0 && (
                        <span className="text-[11px] font-mono text-ink-muted dark:text-sandstone-light tabular-nums">
                          Сторінка {safePageIndex + 1} з {totalSectionPages} ·{' '}
                          {formatUkrainianWords(currentPageWords)}
                        </span>
                      )}
                    </div>

                    {renderHighlightedParagraphs(currentPageParagraphs)}

                    {totalSectionPages > 1 && (
                      <nav
                        aria-label="Навігація сторінками розділу"
                        className="pt-4 flex flex-wrap items-center justify-between gap-3"
                      >
                        <button
                          type="button"
                          disabled={safePageIndex === 0}
                          onClick={() => goToPage(safePageIndex - 1)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-2.5 py-2 bg-transparent text-xs font-medium text-ink dark:text-cream hover:opacity-75 transition-opacity cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                          <span>Попередня</span>
                        </button>

                        <div className="flex flex-wrap items-center justify-center gap-1">
                          {Array.from({ length: totalSectionPages }, (_, idx) => {
                            const isVisible =
                              totalSectionPages <= 7 ||
                              idx === 0 ||
                              idx === totalSectionPages - 1 ||
                              Math.abs(idx - safePageIndex) <= 1;
                            const showEllipsisBefore =
                              totalSectionPages > 7 && idx === safePageIndex - 2 && idx > 0;
                            const showEllipsisAfter =
                              totalSectionPages > 7 &&
                              idx === safePageIndex + 2 &&
                              idx < totalSectionPages - 1;

                            if (showEllipsisBefore || showEllipsisAfter) {
                              return (
                                <span
                                  key={`ellipsis-${idx}`}
                                  className="px-1.5 text-xs text-ink-muted dark:text-sandstone-light"
                                >
                                  …
                                </span>
                              );
                            }
                            if (!isVisible) return null;
                            const active = idx === safePageIndex;
                            return (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => goToPage(idx)}
                                aria-current={active ? 'page' : undefined}
                                className={`min-w-[36px] min-h-[36px] px-2 rounded-lg bg-transparent text-xs font-mono tabular-nums transition-colors cursor-pointer ${
                                  active
                                    ? 'text-ink dark:text-cream font-bold underline underline-offset-4'
                                    : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream'
                                }`}
                              >
                                {idx + 1}
                              </button>
                            );
                          })}
                        </div>

                        <button
                          type="button"
                          disabled={safePageIndex >= totalSectionPages - 1}
                          onClick={() => goToPage(safePageIndex + 1)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-2.5 py-2 bg-transparent text-xs font-medium text-ink dark:text-cream hover:opacity-75 transition-opacity cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                        >
                          <span>Наступна</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </nav>
                    )}

                    <div className="pt-4 flex items-center justify-between gap-3 text-xs">
                      <button
                        type="button"
                        onClick={() =>
                          setActiveChapterId(
                            selectedChapterIndex <= 0 ? 'base' : activeChapters[selectedChapterIndex - 1].id
                          )
                        }
                        className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-2.5 py-2 bg-transparent text-xs font-medium text-ink dark:text-cream hover:opacity-75 transition-opacity cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>
                          {selectedChapterIndex <= 0
                            ? 'Основний текст'
                            : activeChapters[selectedChapterIndex - 1].title}
                        </span>
                      </button>

                      {selectedChapterIndex < activeChapters.length - 1 && (
                        <button
                          type="button"
                          onClick={() => setActiveChapterId(activeChapters[selectedChapterIndex + 1].id)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-2.5 py-2 bg-transparent text-xs font-medium text-ink dark:text-cream hover:opacity-75 transition-opacity cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <span>{activeChapters[selectedChapterIndex + 1].title}</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="pt-6 space-y-6">
                    {activeWork.hasPdf && activePdfUrl && (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-white dark:bg-night-card rounded-xl">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <FileText className="w-4 h-4 text-pine dark:text-silver shrink-0" />
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-ink dark:text-cream truncate">
                                {activeWork.pdfFileName || `${activeWork.title}.pdf`}
                              </p>
                              {activeWork.pdfFileSize && (
                                <p className="text-[11px] font-mono text-ink-muted dark:text-sandstone-light tabular-nums">
                                  PDF-документ · {formatFileSize(activeWork.pdfFileSize)}
                                </p>
                              )}
                            </div>
                          </div>

                          <a
                            href={activePdfUrl}
                            download={activeWork.pdfFileName || `${activeWork.id}.pdf`}
                            className="btn-editorial-primary min-h-[40px] px-4 py-2 text-xs whitespace-nowrap shrink-0"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Завантажити PDF</span>
                          </a>
                        </div>

                        <iframe
                          src={activePdfUrl}
                          title={`PDF-документ: ${activeWork.title}`}
                          className="w-full h-[58vh] sm:h-[66vh] rounded-xl bg-white"
                        />
                      </div>
                    )}

                    {activeFullText.trim() && (
                      <div className="max-w-[65ch] mx-auto space-y-5">
                        {totalSectionPages > 1 && (
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-ink-muted dark:text-sandstone-light tabular-nums">
                            <span>
                              Сторінка {safePageIndex + 1} з {totalSectionPages}
                            </span>
                            {!activeWork.isCommunity && (
                              <span>
                                {formatUkrainianWords(currentPageWords)} (по {PROSE_WORDS_PER_PAGE} слів/стор.)
                              </span>
                            )}
                          </div>
                        )}

                        <div className="py-1">
                          {renderHighlightedParagraphs(currentPageParagraphs)}
                        </div>

                        {totalSectionPages > 1 && (
                          <nav
                            aria-label="Навігація сторінками твору"
                            className="pt-4 flex flex-wrap items-center justify-between gap-3"
                          >
                            <button
                              type="button"
                              disabled={safePageIndex === 0}
                              onClick={() => goToPage(safePageIndex - 1)}
                              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-2.5 py-2 bg-transparent text-xs font-medium text-ink dark:text-cream hover:opacity-75 transition-opacity cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                            >
                              <ChevronLeft className="w-3.5 h-3.5" />
                              <span>Попередня</span>
                            </button>

                            <div className="flex flex-wrap items-center justify-center gap-1">
                              {Array.from({ length: totalSectionPages }, (_, idx) => {
                                const isVisible =
                                  totalSectionPages <= 7 ||
                                  idx === 0 ||
                                  idx === totalSectionPages - 1 ||
                                  Math.abs(idx - safePageIndex) <= 1;
                                const showEllipsisBefore =
                                  totalSectionPages > 7 && idx === safePageIndex - 2 && idx > 0;
                                const showEllipsisAfter =
                                  totalSectionPages > 7 &&
                                  idx === safePageIndex + 2 &&
                                  idx < totalSectionPages - 1;

                                if (showEllipsisBefore || showEllipsisAfter) {
                                  return (
                                    <span
                                      key={`ellipsis-${idx}`}
                                      className="px-1.5 text-xs text-ink-muted dark:text-sandstone-light"
                                    >
                                      …
                                    </span>
                                  );
                                }
                                if (!isVisible) return null;
                                const active = idx === safePageIndex;
                                return (
                                  <button
                                    key={idx}
                                    type="button"
                                    onClick={() => goToPage(idx)}
                                    aria-current={active ? 'page' : undefined}
                                    className={`min-w-[36px] min-h-[36px] px-2 rounded-lg bg-transparent text-xs font-mono tabular-nums transition-colors cursor-pointer ${
                                      active
                                        ? 'text-ink dark:text-cream font-bold underline underline-offset-4'
                                        : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream'
                                    }`}
                                  >
                                    {idx + 1}
                                  </button>
                                );
                              })}
                            </div>

                            <button
                              type="button"
                              disabled={safePageIndex >= totalSectionPages - 1}
                              onClick={() => goToPage(safePageIndex + 1)}
                              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-2.5 py-2 bg-transparent text-xs font-medium text-ink dark:text-cream hover:opacity-75 transition-opacity cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                            >
                              <span>Наступна</span>
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </nav>
                        )}
                      </div>
                    )}

                    {activeChapters.length > 0 && (
                      <div className="max-w-[65ch] mx-auto pt-4 flex justify-end">
                        <button
                          type="button"
                          onClick={() => setActiveChapterId(activeChapters[0].id)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-transparent text-xs font-medium text-ink dark:text-cream hover:opacity-75 transition-opacity cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <span>Далі: {activeChapters[0].title}</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                )
              ) : (
                <div className="pt-7 max-w-[65ch] mx-auto">
                  {selectedChapter ? (
                    <div className="py-4 space-y-2">
                      <p className="text-xs text-ink-muted dark:text-sandstone-light tabular-nums">
                        {selectedChapter.publishedAt}
                      </p>
                      <h4 className="font-serif text-2xl font-semibold text-ink dark:text-cream flex items-center gap-2">
                        <Lock className="w-4 h-4 text-pine dark:text-silver shrink-0" />
                        <span>{selectedChapter.title}</span>
                      </h4>
                      <p className="text-sm text-ink-muted dark:text-sandstone-light leading-relaxed">
                        Цей розділ належить до закритої теки твору. Щоб прочитати «{selectedChapter.title}» та всі інші розділи, відкрийте повний доступ нижче.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                        <p className="text-xs font-medium text-ink-muted dark:text-sandstone-light">
                          Вступний фрагмент
                        </p>
                        {activeWork.hasPdf && (
                          <span className="inline-flex items-center gap-1.5 text-xs text-pine dark:text-silver font-medium tabular-nums">
                            <FileText className="w-3.5 h-3.5" />
                            <span>
                              Повна версія у PDF
                              {activeWork.pdfFileSize ? ` (${formatFileSize(activeWork.pdfFileSize)})` : ''}
                            </span>
                          </span>
                        )}
                      </div>

                      <div className="relative">
                        <div
                          className={`text-ink dark:text-cream space-y-5 leading-[1.78] ${
                            largeText ? 'text-lg' : 'text-base'
                          }`}
                        >
                          {preserveFormattedText(activePreviewText)
                            .split(/\n{2,}/)
                            .filter(Boolean)
                            .map((paragraph, index) => (
                              <p key={index} className="whitespace-pre-wrap">
                                {paragraph}
                              </p>
                            ))}
                        </div>
                        <div
                          aria-hidden="true"
                          className="pointer-events-none h-20 -mt-20 relative bg-gradient-to-b from-transparent to-paper dark:to-night-panel"
                        />
                      </div>
                    </>
                  )}

                  <ProsePaywallPanel
                    activeWork={activeWork}
                    activeChapters={activeChapters}
                    activeWorkAuthorizedOnly={activeWorkAuthorizedOnly}
                    guestUser={guestUser}
                    onOpenAuthModal={onOpenAuthModal}
                    {...paywallProps}
                  />
                </div>
              )}

              {(!activeWorkPaid || activeWorkUnlocked) && (
              <div ref={reviewsDockRef} className="mt-8 pt-6 max-w-[65ch] mx-auto space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 py-1">
                  {(() => {
                    const hasPendingRatingChange =
                      pendingRating !== null &&
                      (activeWork.userRating === null ||
                        Math.abs(pendingRating - activeWork.userRating) > 0.001);

                    return guestUser || isAdmin ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <SwipeStarRating
                        value={pendingRating ?? activeWork.userRating ?? activeWork.ratingAverage}
                        onChange={(val) => {
                          setPendingRating(val);
                          setRatingFeedback(null);
                        }}
                        locked={ratingSubmittingId === activeWork.id}
                        size="sm"
                        showValue="active"
                        transparent
                        ariaLabel={`Оцінити твір «${activeWork.title}» від 0.1 до 5.0`}
                      />

                      <div className="flex items-center gap-2 text-xs text-ink-muted dark:text-sandstone-light font-mono tabular-nums">
                        {hasPendingRatingChange ? (
                          <span className="text-pine dark:text-silver font-semibold">
                            Обрано · {pendingRating.toFixed(1)} / 5.0
                          </span>
                        ) : activeWork.ratingCount > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <Star className="w-3 h-3 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                            <strong className="text-ink dark:text-cream font-semibold">
                              {activeWork.ratingAverage.toFixed(1)}
                            </strong>
                            <span>({activeWork.ratingCount})</span>
                          </span>
                        ) : (
                          <span>Оцінити</span>
                        )}

                        {activeWork.userRating !== null && (
                          <>
                            <span aria-hidden="true" className="text-parchment dark:text-[#454545]">
                              ·
                            </span>
                            <span className="text-pine-deep dark:text-silver font-medium">
                              Ваша: {activeWork.userRating.toFixed(1)}
                            </span>
                            <button
                              type="button"
                              disabled={ratingSubmittingId === activeWork.id}
                              onClick={() => handleWithdrawRating(activeWork)}
                              title="Відкликати свою оцінку"
                              aria-label="Відкликати свою оцінку"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-transparent text-[11px] font-sans font-medium text-ink-muted dark:text-sandstone-light hover:text-rose-700 dark:hover:text-rose-400 transition-colors cursor-pointer disabled:opacity-50"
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
                      {activeWork.ratingCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-xs font-mono tabular-nums text-ink-muted dark:text-sandstone-light">
                          <Star className="w-3.5 h-3.5 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                          <strong className="text-ink dark:text-cream font-semibold">
                            {activeWork.ratingAverage.toFixed(1)}
                          </strong>
                          <span>({activeWork.ratingCount})</span>
                        </span>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => setCommentsOpen((prev) => !prev)}
                    aria-expanded={commentsOpen}
                    title="Відгуки"
                    aria-label="Відгуки"
                    className="inline-flex items-center justify-center w-10 h-10 bg-transparent text-ink dark:text-cream hover:opacity-75 active:scale-[0.94] rounded-xl transition-all duration-150 shrink-0 cursor-pointer"
                  >
                    <MessageSquare className="w-4 h-4" strokeWidth={1.75} />
                  </button>
                </div>

                {!guestUser && !isAdmin && !commentsOpen && (
                  <div className="w-full flex flex-col items-center text-center gap-2.5 pt-4 pb-1">
                    <p className="text-xs sm:text-sm text-ink-muted dark:text-sandstone-light">
                      Щоб залишити оцінку або відгук
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        trackClick(`prose_rate_auth:${activeWork.id}`, 'Увійти для оцінки прози', 'action');
                        onOpenAuthModal();
                      }}
                      className="inline-flex items-center justify-center min-h-[40px] px-4 py-2 bg-transparent text-xs font-semibold text-pine-deep dark:text-silver underline underline-offset-4 hover:opacity-75 transition-opacity cursor-pointer"
                    >
                      Увійти
                    </button>
                  </div>
                )}

                {ratingFeedback?.workId === activeWork.id && (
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

                <AnimatePresence initial={false}>
                  {pendingRating !== null &&
                    (activeWork.userRating === null ||
                      Math.abs(pendingRating - activeWork.userRating) > 0.001) &&
                    !commentsOpen && (
                    <m.div
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 4 }}
                      transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                      className="pt-2"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                        <button
                          type="button"
                          disabled={ratingSubmittingId === activeWork.id}
                          onClick={() => handleConfirmRating(activeWork, pendingRating)}
                          className="touch-surface order-1 sm:order-3 w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[44px] sm:min-h-[40px] px-3 py-2 text-xs font-semibold tracking-[0.01em] bg-transparent text-emerald-700 dark:text-emerald-400 hover:opacity-75 active:scale-[0.97] transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-55 disabled:pointer-events-none"
                        >
                          <Check className="w-3.5 h-3.5" strokeWidth={2.2} />
                          <span>
                            {ratingSubmittingId === activeWork.id
                              ? 'Збереження...'
                              : activeWork.userRating !== null
                                ? 'Змінити оцінку'
                                : 'Підтвердити оцінку'}
                          </span>
                        </button>

                        <div className="order-2 sm:contents flex items-center justify-between gap-2.5">
                          <button
                            type="button"
                            onClick={() => setPendingRating(null)}
                            className="touch-surface sm:order-1 inline-flex items-center justify-center min-h-[44px] sm:min-h-[40px] px-2.5 py-2 text-xs font-medium bg-transparent text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Скасувати
                          </button>

                          <button
                            type="button"
                            onClick={() => setCommentsOpen(true)}
                            className="touch-surface sm:order-2 sm:ml-auto flex-1 sm:flex-none inline-flex items-center justify-center gap-2 min-h-[44px] sm:min-h-[40px] px-3 py-2 text-xs font-medium text-ink dark:text-cream bg-transparent hover:opacity-75 active:scale-[0.97] transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.75} />
                            <span>Додати коментар</span>
                          </button>
                        </div>
                      </div>
                    </m.div>
                  )}
                </AnimatePresence>

                {commentsOpen && (
                  <div className="pt-2">
                    <ReviewsBlock
                      targetType="prose"
                      targetId={activeWork.id}
                      ratingAverage={activeWork.ratingAverage}
                      ratingCount={activeWork.ratingCount}
                      reviews={activeWork.reviews}
                      guestUser={guestUser}
                      getGuestToken={getGuestToken}
                      isAdmin={isAdmin}
                      getAdminToken={getAdminToken}
                      onOpenAuthModal={onOpenAuthModal}
                      compact
                      hideRatingSummary
                      transparent
                      orderCode={activeOrderCode}
                      linkedRating={pendingRating}
                      onLinkedRatingChange={setPendingRating}
                      userHasRated={activeWork.userRating !== null}
                      userRatingValue={activeWork.userRating}
                      withdrawingRating={ratingSubmittingId === activeWork.id}
                      onReviewSubmitted={({ prose }) => {
                        if (prose) onProseUpdated(prose);
                      }}
                    />
                  </div>
                )}
              </div>
              )}
            </div>

            <AnimatePresence>
              {(pendingSelection || activeHighlightAction || annotationNotice) && (
                <m.div
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 10 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[70] w-[calc(100%-2rem)] max-w-lg pointer-events-auto"
                  onClick={(e) => e.stopPropagation()}
                >
                  {pendingSelection ? (
                    <div className="p-2.5 sm:px-3.5 rounded-xl bg-ink dark:bg-night-elevated text-paper dark:text-cream shadow-2xl border border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={handleConfirmPendingHighlight}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#FACC15] text-[#141413] font-semibold inline-flex items-center gap-1.5 hover:brightness-95 active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Highlighter className="w-3.5 h-3.5 shrink-0" strokeWidth={2.2} />
                        <span>Виділити цитату</span>
                      </button>
                      <div className="flex items-center gap-1.5 ml-auto">
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => void handleCopyQuoteText(pendingSelection.quoteText)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5 shrink-0" />
                          <span>Копіювати</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPendingSelection(null);
                            window.getSelection()?.removeAllRanges();
                          }}
                          aria-label="Скасувати виділення"
                          className="w-9 h-9 rounded-lg hover:bg-white/10 inline-flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ) : activeHighlightAction ? (
                    <div className="p-2.5 sm:px-3.5 rounded-xl bg-ink dark:bg-night-elevated text-paper dark:text-cream shadow-2xl border border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="truncate max-w-[180px] sm:max-w-[220px] text-parchment font-medium">
                        «{activeHighlightAction.quoteText}»
                      </span>
                      <div className="flex items-center gap-1.5 ml-auto">
                        <button
                          type="button"
                          onClick={() => void handleCopyQuoteText(activeHighlightAction.quoteText)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5 shrink-0" />
                          <span>Копіювати</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteHighlight(activeHighlightAction.id)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Прибрати</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveHighlightAction(null)}
                          aria-label="Закрити панель цитати"
                          className="w-9 h-9 rounded-lg hover:bg-white/10 inline-flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="mx-auto w-fit px-4 py-2 rounded-xl bg-ink dark:bg-night-elevated text-paper dark:text-cream shadow-xl border border-white/10 text-xs font-medium text-center">
                      {annotationNotice}
                    </div>
                  )}
                </m.div>
              )}
            </AnimatePresence>
          </m.div>
        </m.div>
      )}
    </AnimatePresence>,
    document.body
  );
}

export default ProseReaderModal;
