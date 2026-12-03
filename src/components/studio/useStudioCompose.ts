import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import type {
  BlogPost,
  Poem,
  PoemImagePalette,
  PoemSoundCloudTrack,
  ProseAccessMode,
  ProseStatus,
} from '../../types.ts';
import {
  isValidBlogPhotoUrl,
  packBlogContentWithMedia,
  sanitizeFilmMeta,
  splitBlogParagraphs,
  unpackBlogContentForEditor,
  type BlogMediaDraftItem,
  type BlogMediaPlacement,
} from '../../utils/blogMedia.ts';
import {
  clearDraft,
  loadDraft,
  saveDraft,
  STUDIO_COMPOSE_DRAFT_KEY,
} from '../../utils/draftStorage.ts';
import { extractImagePalette } from '../../utils/imagePalette.ts';
import { readImageAsOptimizedDataUrl } from '../../utils/imageUpload.ts';
import { countPagesForText, countProseWords, PROSE_WORDS_PER_PAGE } from '../../utils/prosePagination.ts';
import { preserveFormattedText } from '../../utils/textFormatting.ts';
import type { GetAuthHeadersFn } from './studioShared.ts';
import type { UploadedProsePdfMeta, WorksSubTab } from './studioWorksHelpers.ts';

interface StudioComposeDraft {
  pubKind: 'poem' | 'prose' | 'blog';
  pubTitle: string;
  pubMeta: string;
  pubProsePages: string;
  pubProseDate: string;
  pubProseSlogan: string;
  pubExcerpt: string;
  pubContent: string;
  pubProseAccessMode: ProseAccessMode;
  pubProsePrice: string;
  pubProsePdfMeta: UploadedProsePdfMeta | null;
  pubProseTagIds: string[];
  pubProseStatus: ProseStatus | '';
  pubProseMoodboardUrls: string[];
  pubBlogCoverImage: string;
  pubBlogFilmTitle: string;
  pubBlogDirector: string;
  pubBlogReleaseYear: string;
  pubBlogCountry: string;
  pubBlogRuntimeMinutes: string;
  pubBlogRating: string;
  pubBlogWatchFormat: string;
  pubBlogVerdict: string;
  pubBlogHasSpoilers: boolean;
  pubBlogMedia: BlogMediaDraftItem[];
  pubPoemYear: string;
  pubPoemWorkStatus: ProseStatus | '';
  pubPoemPositionMode: 'start' | 'end' | 'custom';
  pubPoemCustomPosition: string;
  pubPoemNote: string;
  pubPoemFontSize: 'sm' | 'base' | 'lg' | 'xl' | '2xl';
  pubPoemTextAlign: 'left' | 'center' | 'right';
  pubPoemLineSpacing: 'tight' | 'normal' | 'relaxed' | 'loose';
  pubPoemTextColor: string;
  pubPoemBackgroundColor: string;
  pubPoemImageUrl: string;
  pubPoemImagePalette: PoemImagePalette | null;
  pubPoemSoundCloudTracks: PoemSoundCloudTrack[];
}

function isMeaningfulComposeDraft(d: Partial<StudioComposeDraft> | null): boolean {
  if (!d) return false;
  return Boolean(
    d.pubTitle?.trim() ||
      d.pubMeta?.trim() ||
      d.pubProseSlogan?.trim() ||
      d.pubExcerpt?.trim() ||
      d.pubContent?.trim() ||
      d.pubProsePdfMeta ||
      (d.pubProseTagIds && d.pubProseTagIds.length > 0) ||
      (d.pubProseMoodboardUrls && d.pubProseMoodboardUrls.length > 0) ||
      d.pubBlogCoverImage?.trim() ||
      d.pubBlogFilmTitle?.trim() ||
      d.pubBlogDirector?.trim() ||
      d.pubBlogReleaseYear?.trim() ||
      d.pubBlogCountry?.trim() ||
      d.pubBlogRuntimeMinutes?.trim() ||
      d.pubBlogRating?.trim() ||
      d.pubBlogWatchFormat?.trim() ||
      d.pubBlogVerdict?.trim() ||
      d.pubBlogHasSpoilers ||
      (d.pubBlogMedia && d.pubBlogMedia.length > 0) ||
      d.pubPoemNote?.trim() ||
      d.pubPoemTextColor?.trim() ||
      d.pubPoemBackgroundColor?.trim() ||
      d.pubPoemImageUrl?.trim() ||
      (d.pubPoemSoundCloudTracks && d.pubPoemSoundCloudTracks.length > 0)
  );
}

export function hasSavedStudioComposeDraft(): boolean {
  return isMeaningfulComposeDraft(loadDraft<Partial<StudioComposeDraft>>(STUDIO_COMPOSE_DRAFT_KEY));
}

interface UseStudioComposeOptions {
  poemsCount: number;
  setPoems: (updater: (prev: Poem[]) => Poem[]) => void;
  setBlog: (updater: (prev: BlogPost[]) => BlogPost[]) => void;
  getAuthHeaders: GetAuthHeadersFn;
  setFeedback: (msg: string | null) => void;
  onCatalogUpdated: () => void;
  onReloadAuthorData: () => void;
  setSubTab: (tab: WorksSubTab) => void;
}

export function useStudioCompose({
  poemsCount,
  setPoems,
  setBlog,
  getAuthHeaders,
  setFeedback,
  onCatalogUpdated,
  onReloadAuthorData,
  setSubTab,
}: UseStudioComposeOptions) {
  const [savedDraft] = useState<Partial<StudioComposeDraft> | null>(() =>
    loadDraft<Partial<StudioComposeDraft>>(STUDIO_COMPOSE_DRAFT_KEY)
  );

  const [pubKind, setPubKind] = useState<'poem' | 'prose' | 'blog'>(() =>
    savedDraft?.pubKind === 'prose' || savedDraft?.pubKind === 'blog' ? savedDraft.pubKind : 'poem'
  );
  const [pubTitle, setPubTitle] = useState(() =>
    typeof savedDraft?.pubTitle === 'string' ? savedDraft.pubTitle : ''
  );
  const [pubMeta, setPubMeta] = useState(() =>
    typeof savedDraft?.pubMeta === 'string' ? savedDraft.pubMeta : ''
  );
  const [pubProsePages, setPubProsePages] = useState(() =>
    typeof savedDraft?.pubProsePages === 'string' ? savedDraft.pubProsePages : '12'
  );
  const [pubProseDate, setPubProseDate] = useState(() =>
    typeof savedDraft?.pubProseDate === 'string' && savedDraft.pubProseDate
      ? savedDraft.pubProseDate
      : new Date().toISOString().slice(0, 10)
  );
  const [pubProseSlogan, setPubProseSlogan] = useState(() =>
    typeof savedDraft?.pubProseSlogan === 'string' ? savedDraft.pubProseSlogan : ''
  );
  const [pubExcerpt, setPubExcerpt] = useState(() =>
    typeof savedDraft?.pubExcerpt === 'string' ? savedDraft.pubExcerpt : ''
  );
  const [pubContent, setPubContent] = useState(() =>
    typeof savedDraft?.pubContent === 'string' ? savedDraft.pubContent : ''
  );
  const [pubProseAccessMode, setPubProseAccessMode] = useState<ProseAccessMode>(() =>
    savedDraft?.pubProseAccessMode === 'authorized' || savedDraft?.pubProseAccessMode === 'paid'
      ? savedDraft.pubProseAccessMode
      : 'public'
  );
  const [pubProsePrice, setPubProsePrice] = useState(() =>
    typeof savedDraft?.pubProsePrice === 'string' ? savedDraft.pubProsePrice : '75'
  );
  const [pubProsePdfMeta, setPubProsePdfMeta] = useState<UploadedProsePdfMeta | null>(() =>
    savedDraft?.pubProsePdfMeta && typeof savedDraft.pubProsePdfMeta === 'object'
      ? savedDraft.pubProsePdfMeta
      : null
  );
  const [pubProseTagIds, setPubProseTagIds] = useState<string[]>(() =>
    Array.isArray(savedDraft?.pubProseTagIds) ? savedDraft.pubProseTagIds : []
  );
  const [pubProseStatus, setPubProseStatus] = useState<ProseStatus | ''>(() =>
    savedDraft?.pubProseStatus === 'completed' ||
    savedDraft?.pubProseStatus === 'in_progress' ||
    savedDraft?.pubProseStatus === ''
      ? savedDraft.pubProseStatus
      : 'completed'
  );
  const [pubProseMoodboardUrls, setPubProseMoodboardUrls] = useState<string[]>(() =>
    Array.isArray(savedDraft?.pubProseMoodboardUrls) ? savedDraft.pubProseMoodboardUrls : []
  );
  const [prosePhotoUploadBusy, setProsePhotoUploadBusy] = useState(false);
  const [prosePhotoUrlDraft, setProsePhotoUrlDraft] = useState('');

  // Blog rich media & cinema passport editing state
  const [editingBlogId, setEditingBlogId] = useState<string | null>(null);
  const [pubBlogCoverImage, setPubBlogCoverImage] = useState(() =>
    typeof savedDraft?.pubBlogCoverImage === 'string' ? savedDraft.pubBlogCoverImage : ''
  );
  const [blogCoverUploadBusy, setBlogCoverUploadBusy] = useState(false);
  const [blogCoverUrlDraft, setBlogCoverUrlDraft] = useState('');
  const [pubBlogFilmTitle, setPubBlogFilmTitle] = useState(() =>
    typeof savedDraft?.pubBlogFilmTitle === 'string' ? savedDraft.pubBlogFilmTitle : ''
  );
  const [pubBlogDirector, setPubBlogDirector] = useState(() =>
    typeof savedDraft?.pubBlogDirector === 'string' ? savedDraft.pubBlogDirector : ''
  );
  const [pubBlogReleaseYear, setPubBlogReleaseYear] = useState(() =>
    typeof savedDraft?.pubBlogReleaseYear === 'string' ? savedDraft.pubBlogReleaseYear : ''
  );
  const [pubBlogCountry, setPubBlogCountry] = useState(() =>
    typeof savedDraft?.pubBlogCountry === 'string' ? savedDraft.pubBlogCountry : ''
  );
  const [pubBlogRuntimeMinutes, setPubBlogRuntimeMinutes] = useState(() =>
    typeof savedDraft?.pubBlogRuntimeMinutes === 'string' ? savedDraft.pubBlogRuntimeMinutes : ''
  );
  const [pubBlogRating, setPubBlogRating] = useState(() =>
    typeof savedDraft?.pubBlogRating === 'string' ? savedDraft.pubBlogRating : ''
  );
  const [pubBlogWatchFormat, setPubBlogWatchFormat] = useState(() =>
    typeof savedDraft?.pubBlogWatchFormat === 'string' ? savedDraft.pubBlogWatchFormat : ''
  );
  const [pubBlogVerdict, setPubBlogVerdict] = useState(() =>
    typeof savedDraft?.pubBlogVerdict === 'string' ? savedDraft.pubBlogVerdict : ''
  );
  const [pubBlogHasSpoilers, setPubBlogHasSpoilers] = useState(() =>
    Boolean(savedDraft?.pubBlogHasSpoilers)
  );
  const [pubBlogMedia, setPubBlogMedia] = useState<BlogMediaDraftItem[]>(() =>
    Array.isArray(savedDraft?.pubBlogMedia) ? savedDraft.pubBlogMedia : []
  );
  const [blogPhotoUploadBusy, setBlogPhotoUploadBusy] = useState(false);
  const [blogPhotoUrlDraft, setBlogPhotoUrlDraft] = useState('');
  const [blogPhotoCaptionDraft, setBlogPhotoCaptionDraft] = useState('');
  const [blogPhotoPlacementDraft, setBlogPhotoPlacementDraft] = useState<BlogMediaPlacement>('end');
  const [blogScUrlDraft, setBlogScUrlDraft] = useState('');
  const [blogScImporting, setBlogScImporting] = useState(false);
  const [blogScPlacementDraft, setBlogScPlacementDraft] = useState<BlogMediaPlacement>('end');
  const [blogYtUrlDraft, setBlogYtUrlDraft] = useState('');
  const [blogYtCaptionDraft, setBlogYtCaptionDraft] = useState('');
  const [blogYtImporting, setBlogYtImporting] = useState(false);
  const [blogYtPlacementDraft, setBlogYtPlacementDraft] = useState<BlogMediaPlacement>('end');

  // Poem editing & typesetting state
  const [editingPoemId, setEditingPoemId] = useState<string | null>(null);
  const [pubPoemYear, setPubPoemYear] = useState(() =>
    typeof savedDraft?.pubPoemYear === 'string' && savedDraft.pubPoemYear
      ? savedDraft.pubPoemYear
      : String(new Date().getFullYear())
  );
  const [pubPoemWorkStatus, setPubPoemWorkStatus] = useState<ProseStatus | ''>('');
  const [pubPoemPositionMode, setPubPoemPositionMode] = useState<'start' | 'end' | 'custom'>(() =>
    savedDraft?.pubPoemPositionMode === 'end' || savedDraft?.pubPoemPositionMode === 'custom'
      ? savedDraft.pubPoemPositionMode
      : 'start'
  );
  const [pubPoemCustomPosition, setPubPoemCustomPosition] = useState(() =>
    typeof savedDraft?.pubPoemCustomPosition === 'string' ? savedDraft.pubPoemCustomPosition : '1'
  );
  const [pubPoemNote, setPubPoemNote] = useState(() =>
    typeof savedDraft?.pubPoemNote === 'string' ? savedDraft.pubPoemNote : ''
  );
  const [pubPoemFontSize, setPubPoemFontSize] = useState<'sm' | 'base' | 'lg' | 'xl' | '2xl'>(() =>
    savedDraft?.pubPoemFontSize &&
    ['sm', 'base', 'lg', 'xl', '2xl'].includes(savedDraft.pubPoemFontSize)
      ? savedDraft.pubPoemFontSize
      : 'lg'
  );
  const [pubPoemTextAlign, setPubPoemTextAlign] = useState<'left' | 'center' | 'right'>(() =>
    savedDraft?.pubPoemTextAlign && ['left', 'center', 'right'].includes(savedDraft.pubPoemTextAlign)
      ? savedDraft.pubPoemTextAlign
      : 'left'
  );
  const [pubPoemLineSpacing, setPubPoemLineSpacing] = useState<
    'tight' | 'normal' | 'relaxed' | 'loose'
  >(() =>
    savedDraft?.pubPoemLineSpacing &&
    ['tight', 'normal', 'relaxed', 'loose'].includes(savedDraft.pubPoemLineSpacing)
      ? savedDraft.pubPoemLineSpacing
      : 'relaxed'
  );
  const [pubPoemTextColor, setPubPoemTextColor] = useState(() =>
    typeof savedDraft?.pubPoemTextColor === 'string' ? savedDraft.pubPoemTextColor : ''
  );
  const [pubPoemBackgroundColor, setPubPoemBackgroundColor] = useState(() =>
    typeof savedDraft?.pubPoemBackgroundColor === 'string' ? savedDraft.pubPoemBackgroundColor : ''
  );
  const [pubPoemImageUrl, setPubPoemImageUrl] = useState(() =>
    typeof savedDraft?.pubPoemImageUrl === 'string' ? savedDraft.pubPoemImageUrl : ''
  );
  const [pubPoemImagePalette, setPubPoemImagePalette] = useState<PoemImagePalette | null>(() =>
    savedDraft?.pubPoemImagePalette && typeof savedDraft.pubPoemImagePalette === 'object'
      ? savedDraft.pubPoemImagePalette
      : null
  );
  const [poemPhotoUploadBusy, setPoemPhotoUploadBusy] = useState(false);
  const [poemPhotoUrlDraft, setPoemPhotoUrlDraft] = useState('');
  const [poemPaletteExtracting, setPoemPaletteExtracting] = useState(false);
  const [pubPoemSoundCloudTracks, setPubPoemSoundCloudTracks] = useState<PoemSoundCloudTrack[]>(() =>
    Array.isArray(savedDraft?.pubPoemSoundCloudTracks) ? savedDraft.pubPoemSoundCloudTracks : []
  );
  const [poemScUrlDraft, setPoemScUrlDraft] = useState('');
  const [poemScImporting, setPoemScImporting] = useState(false);

  const composeDraftSnapshot = useMemo<StudioComposeDraft>(
    () => ({
      pubKind,
      pubTitle,
      pubMeta,
      pubProsePages,
      pubProseDate,
      pubProseSlogan,
      pubExcerpt,
      pubContent,
      pubProseAccessMode,
      pubProsePrice,
      pubProsePdfMeta,
      pubProseTagIds,
      pubProseStatus,
      pubProseMoodboardUrls,
      pubBlogCoverImage,
      pubBlogFilmTitle,
      pubBlogDirector,
      pubBlogReleaseYear,
      pubBlogCountry,
      pubBlogRuntimeMinutes,
      pubBlogRating,
      pubBlogWatchFormat,
      pubBlogVerdict,
      pubBlogHasSpoilers,
      pubBlogMedia,
      pubPoemYear,
      pubPoemWorkStatus,
      pubPoemPositionMode,
      pubPoemCustomPosition,
      pubPoemNote,
      pubPoemFontSize,
      pubPoemTextAlign,
      pubPoemLineSpacing,
      pubPoemTextColor,
      pubPoemBackgroundColor,
      pubPoemImageUrl,
      pubPoemImagePalette,
      pubPoemSoundCloudTracks,
    }),
    [
      pubKind,
      pubTitle,
      pubMeta,
      pubProsePages,
      pubProseDate,
      pubProseSlogan,
      pubExcerpt,
      pubContent,
      pubProseAccessMode,
      pubProsePrice,
      pubProsePdfMeta,
      pubProseTagIds,
      pubProseStatus,
      pubProseMoodboardUrls,
      pubBlogCoverImage,
      pubBlogFilmTitle,
      pubBlogDirector,
      pubBlogReleaseYear,
      pubBlogCountry,
      pubBlogRuntimeMinutes,
      pubBlogRating,
      pubBlogWatchFormat,
      pubBlogVerdict,
      pubBlogHasSpoilers,
      pubBlogMedia,
      pubPoemYear,
      pubPoemWorkStatus,
      pubPoemPositionMode,
      pubPoemCustomPosition,
      pubPoemNote,
      pubPoemFontSize,
      pubPoemTextAlign,
      pubPoemLineSpacing,
      pubPoemTextColor,
      pubPoemBackgroundColor,
      pubPoemImageUrl,
      pubPoemImagePalette,
      pubPoemSoundCloudTracks,
    ]
  );

  const hasComposeDraft = useMemo(
    () => !editingPoemId && !editingBlogId && isMeaningfulComposeDraft(composeDraftSnapshot),
    [composeDraftSnapshot, editingBlogId, editingPoemId]
  );

  useEffect(() => {
    if (editingPoemId || editingBlogId) return;
    if (isMeaningfulComposeDraft(composeDraftSnapshot)) {
      saveDraft(STUDIO_COMPOSE_DRAFT_KEY, composeDraftSnapshot);
    } else {
      clearDraft(STUDIO_COMPOSE_DRAFT_KEY);
    }
  }, [composeDraftSnapshot, editingBlogId, editingPoemId]);

  const blogParagraphs = useMemo(() => splitBlogParagraphs(pubContent), [pubContent]);

  const blogPlacementOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [
      { value: 'start', label: 'На початку тексту' },
    ];
    for (let i = 1; i < blogParagraphs.length; i += 1) {
      const preview = blogParagraphs[i - 1].replace(/\s+/g, ' ').slice(0, 22);
      opts.push({
        value: String(i),
        label: `Після абзацу ${i}${preview ? ` («${preview}…»)` : ''}`,
      });
    }
    opts.push({ value: 'end', label: 'Під текстом' });
    return opts;
  }, [blogParagraphs]);

  const resetComposeForm = useCallback(() => {
    setEditingBlogId(null);
    setEditingPoemId(null);
    setPubTitle('');
    setPubMeta('');
    setPubProsePages('12');
    setPubProseDate(new Date().toISOString().slice(0, 10));
    setPubProseSlogan('');
    setPubProseTagIds([]);
    setPubProseStatus('completed');
    setPubProseMoodboardUrls([]);
    setProsePhotoUrlDraft('');
    setPubExcerpt('');
    setPubContent('');
    setPubPoemYear(String(new Date().getFullYear()));
    setPubPoemWorkStatus('completed');
    setPubPoemPositionMode('start');
    setPubPoemCustomPosition('1');
    setPubPoemNote('');
    setPubPoemFontSize('lg');
    setPubPoemTextAlign('left');
    setPubPoemLineSpacing('relaxed');
    setPubPoemTextColor('');
    setPubPoemBackgroundColor('');
    setPubPoemImageUrl('');
    setPubPoemImagePalette(null);
    setPoemPhotoUrlDraft('');
    setPubPoemSoundCloudTracks([]);
    setPoemScUrlDraft('');
    setPubProseAccessMode('public');
    setPubProsePrice('75');
    setPubProsePdfMeta(null);
    setPubBlogCoverImage('');
    setBlogCoverUrlDraft('');
    setPubBlogFilmTitle('');
    setPubBlogDirector('');
    setPubBlogReleaseYear('');
    setPubBlogCountry('');
    setPubBlogRuntimeMinutes('');
    setPubBlogRating('');
    setPubBlogWatchFormat('');
    setPubBlogVerdict('');
    setPubBlogHasSpoilers(false);
    setPubBlogMedia([]);
    setBlogPhotoUrlDraft('');
    setBlogPhotoCaptionDraft('');
    setBlogPhotoPlacementDraft('end');
    setBlogScUrlDraft('');
    setBlogScPlacementDraft('end');
    setBlogYtUrlDraft('');
    setBlogYtCaptionDraft('');
    setBlogYtPlacementDraft('end');
    clearDraft(STUDIO_COMPOSE_DRAFT_KEY);
  }, []);

  const extractAndApplyPoemPalette = useCallback(
    async (imageUrl: string, resetManualOverrides: boolean) => {
      const clean = imageUrl.trim();
      if (!clean) {
        setPubPoemImagePalette(null);
        return;
      }
      setPoemPaletteExtracting(true);
      try {
        const headers = await getAuthHeaders();
        const palette = await extractImagePalette(clean, {
          proxyUrl: `/api/author/image-proxy?url=${encodeURIComponent(clean)}`,
          proxyHeaders: headers || undefined,
        });
        setPubPoemImagePalette(palette);
        if (resetManualOverrides && palette) {
          setPubPoemBackgroundColor('');
          setPubPoemTextColor('');
        }
      } finally {
        setPoemPaletteExtracting(false);
      }
    },
    [getAuthHeaders]
  );

  const handleStartEditPoem = useCallback(
    async (poem: Poem) => {
      let resolvedPoem = poem;
      if (poem.contentTruncated) {
        setFeedback('Завантаження повного тексту вірша...');
        try {
          const res = await fetch(`/api/poems/${encodeURIComponent(poem.id)}/read`);
          if (res.ok) {
            const data = (await res.json()) as { content?: string };
            if (typeof data.content === 'string') {
              resolvedPoem = { ...poem, content: data.content, contentTruncated: false };
              setPoems((prev) => prev.map((p) => (p.id === poem.id ? resolvedPoem : p)));
            }
          }
        } catch {
          // Fall back to existing content if offline
        }
      }
      setEditingPoemId(resolvedPoem.id);
      setPubKind('poem');
      setPubTitle(resolvedPoem.title);
      setPubMeta(resolvedPoem.cycle || '');
      setPubPoemYear(String(resolvedPoem.year || new Date().getFullYear()));
      setPubPoemWorkStatus(resolvedPoem.workStatus || '');
      setPubPoemPositionMode('start');
      setPubContent(resolvedPoem.content);
      setPubPoemNote(resolvedPoem.note || '');
      setPubPoemFontSize(resolvedPoem.fontSize || 'lg');
      setPubPoemTextAlign(resolvedPoem.textAlign || 'left');
      setPubPoemLineSpacing(resolvedPoem.lineSpacing || 'relaxed');
      setPubPoemTextColor(resolvedPoem.textColor || '');
      setPubPoemBackgroundColor(resolvedPoem.backgroundColor || '');
      setPubPoemImageUrl(resolvedPoem.imageUrl || '');
      setPubPoemImagePalette(resolvedPoem.imagePalette || null);
      setPoemPhotoUrlDraft('');
      setPubPoemSoundCloudTracks(
        resolvedPoem.soundcloudTracks && resolvedPoem.soundcloudTracks.length > 0
          ? resolvedPoem.soundcloudTracks
          : resolvedPoem.soundcloudTrack
            ? [resolvedPoem.soundcloudTrack]
            : []
      );
      setPoemScUrlDraft('');
      setFeedback(null);
      setSubTab('compose');
      if (resolvedPoem.imageUrl && !resolvedPoem.imagePalette) {
        void extractAndApplyPoemPalette(resolvedPoem.imageUrl, false);
      }
    },
    [extractAndApplyPoemPalette, setFeedback, setPoems, setSubTab]
  );

  const handleUploadPoemPhoto = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      setPoemPhotoUploadBusy(true);
      setFeedback(null);
      try {
        const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
        if (!headers) return;
        const dataUrl = await readImageAsOptimizedDataUrl(file);
        const response = await fetch('/api/author/upload-cover', {
          method: 'POST',
          headers,
          body: JSON.stringify({ dataUrl }),
        });
        const data = await response.json();
        if (!response.ok || typeof data.url !== 'string' || !data.url) {
          setFeedback(data.error || 'Не вдалося завантажити фото до вірша.');
          return;
        }
        setPubPoemImageUrl(data.url);
        setPoemPhotoUrlDraft('');
        await extractAndApplyPoemPalette(data.url, true);
        setFeedback('Фото додано, а фон вірша підлаштовано під його палітру.');
      } catch {
        setFeedback('Не вдалося завантажити фото до вірша.');
      } finally {
        setPoemPhotoUploadBusy(false);
      }
    },
    [extractAndApplyPoemPalette, getAuthHeaders, setFeedback]
  );

  const handleSetPoemPhotoUrl = useCallback(async () => {
    const trimmed = poemPhotoUrlDraft.trim();
    if (!trimmed) return;
    if (!isValidBlogPhotoUrl(trimmed)) {
      setFeedback('Посилання на фото має починатися з https://, http:// або /uploads/...');
      return;
    }
    setFeedback(null);
    setPubPoemImageUrl(trimmed);
    setPoemPhotoUrlDraft('');
    await extractAndApplyPoemPalette(trimmed, true);
    setFeedback('Фото додано, а фон вірша підлаштовано під його палітру.');
  }, [extractAndApplyPoemPalette, poemPhotoUrlDraft, setFeedback]);

  const handleClearPoemPhoto = useCallback(() => {
    setPubPoemImageUrl('');
    setPubPoemImagePalette(null);
    setPoemPhotoUrlDraft('');
  }, []);

  const handleUploadProseComposePhoto = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      if (pubProseMoodboardUrls.length >= 20) {
        setFeedback('До одного твору можна додати до 20 фото.');
        return;
      }
      setProsePhotoUploadBusy(true);
      setFeedback(null);
      try {
        const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
        if (!headers) return;
        const dataUrl = await readImageAsOptimizedDataUrl(file);
        const response = await fetch('/api/author/upload-cover', {
          method: 'POST',
          headers,
          body: JSON.stringify({ dataUrl }),
        });
        const data = (await response.json()) as { url?: string; error?: string };
        if (!response.ok || typeof data.url !== 'string' || !data.url) {
          setFeedback(data.error || 'Не вдалося завантажити фото до прози.');
          return;
        }
        setPubProseMoodboardUrls((prev) =>
          prev.includes(data.url!) ? prev : [...prev, data.url!].slice(0, 20)
        );
        setFeedback('Фото додано до прози.');
      } catch {
        setFeedback('Не вдалося завантажити фото до прози.');
      } finally {
        setProsePhotoUploadBusy(false);
      }
    },
    [getAuthHeaders, pubProseMoodboardUrls.length, setFeedback]
  );

  const handleAddProseComposePhotoUrl = useCallback(() => {
    const trimmed = prosePhotoUrlDraft.trim();
    if (!trimmed) return;
    if (!isValidBlogPhotoUrl(trimmed)) {
      setFeedback('Посилання на фото має починатися з https://, http:// або /uploads/...');
      return;
    }
    if (pubProseMoodboardUrls.length >= 20) {
      setFeedback('До одного твору можна додати до 20 фото.');
      return;
    }
    setFeedback(null);
    setPubProseMoodboardUrls((prev) =>
      prev.includes(trimmed) ? prev : [...prev, trimmed].slice(0, 20)
    );
    setProsePhotoUrlDraft('');
  }, [prosePhotoUrlDraft, pubProseMoodboardUrls.length, setFeedback]);

  const handleImportPoemSoundCloud = useCallback(async () => {
    const trimmed = poemScUrlDraft.trim();
    if (!trimmed || poemScImporting) return;
    if (pubPoemSoundCloudTracks.length >= 10) {
      setFeedback('До одного вірша можна додати до 10 пісень.');
      return;
    }
    setPoemScImporting(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch('/api/author/poem/resolve-soundcloud', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: trimmed }),
      });
      const data = (await response.json()) as {
        error?: string;
        track?: PoemSoundCloudTrack;
        tracks?: PoemSoundCloudTrack[];
      };
      const incoming =
        Array.isArray(data.tracks) && data.tracks.length > 0
          ? data.tracks
          : data.track
            ? [data.track]
            : [];
      if (!response.ok || incoming.length === 0) {
        setFeedback(data.error || 'Не вдалося імпортувати пісню з SoundCloud.');
        return;
      }
      const existingUrls = new Set(
        pubPoemSoundCloudTracks.map((t) => t.soundcloudUrl.toLowerCase())
      );
      const uniqueNew = incoming.filter((t) => !existingUrls.has(t.soundcloudUrl.toLowerCase()));
      const merged = [...pubPoemSoundCloudTracks, ...uniqueNew].slice(0, 10);
      const addedCount = merged.length - pubPoemSoundCloudTracks.length;
      setPubPoemSoundCloudTracks(merged);
      setPoemScUrlDraft('');
      if (addedCount === 0) {
        setFeedback('Ці треки вже додані до вірша.');
      } else if (addedCount === 1) {
        const added = uniqueNew[0];
        setFeedback(`Пісню «${added?.title || ''}» додано до вірша.`);
      } else {
        setFeedback(`Додано пісень до вірша: ${addedCount}.`);
      }
    } catch {
      setFeedback('Помилка мережі під час імпорту треку з SoundCloud.');
    } finally {
      setPoemScImporting(false);
    }
  }, [getAuthHeaders, poemScImporting, poemScUrlDraft, pubPoemSoundCloudTracks, setFeedback]);

  const movePoemSoundCloudTrack = useCallback((index: number, delta: -1 | 1) => {
    setPubPoemSoundCloudTracks((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }, []);

  const removePoemSoundCloudTrack = useCallback((id: string) => {
    setPubPoemSoundCloudTracks((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleStartEditBlog = useCallback(
    async (post: BlogPost) => {
      let resolvedPost = post;
      if (post.contentTruncated) {
        setFeedback('Завантаження повного тексту допису...');
        try {
          const res = await fetch(`/api/blog/${encodeURIComponent(post.id)}/read`);
          if (res.ok) {
            const data = (await res.json()) as { content?: string };
            if (typeof data.content === 'string') {
              resolvedPost = { ...post, content: data.content, contentTruncated: false };
              setBlog((prev) => prev.map((b) => (b.id === post.id ? resolvedPost : b)));
            }
          }
        } catch {
          // Fall back to existing content if offline
        }
      }
      const unpacked = unpackBlogContentForEditor(resolvedPost.content);
      setEditingBlogId(resolvedPost.id);
      setPubKind('blog');
      setPubTitle(resolvedPost.title);
      setPubMeta(resolvedPost.category || '');
      setPubExcerpt(resolvedPost.excerpt || '');
      setPubContent(unpacked.text);
      setPubBlogCoverImage(resolvedPost.coverImage || '');
      setBlogCoverUrlDraft('');
      setPubBlogFilmTitle(unpacked.filmMeta?.filmTitle || '');
      setPubBlogDirector(unpacked.filmMeta?.director || '');
      setPubBlogReleaseYear(
        unpacked.filmMeta?.releaseYear ? String(unpacked.filmMeta.releaseYear) : ''
      );
      setPubBlogCountry(unpacked.filmMeta?.country || '');
      setPubBlogRuntimeMinutes(
        unpacked.filmMeta?.runtimeMinutes ? String(unpacked.filmMeta.runtimeMinutes) : ''
      );
      setPubBlogRating(
        typeof unpacked.filmMeta?.rating === 'number' ? String(unpacked.filmMeta.rating) : ''
      );
      setPubBlogWatchFormat(unpacked.filmMeta?.watchFormat || '');
      setPubBlogVerdict(unpacked.filmMeta?.verdict || '');
      setPubBlogHasSpoilers(Boolean(unpacked.filmMeta?.hasSpoilers));
      setPubBlogMedia(unpacked.media);
      setBlogPhotoUrlDraft('');
      setBlogPhotoCaptionDraft('');
      setBlogPhotoPlacementDraft('end');
      setBlogScUrlDraft('');
      setBlogScPlacementDraft('end');
      setBlogYtUrlDraft('');
      setBlogYtCaptionDraft('');
      setBlogYtPlacementDraft('end');
      setFeedback(null);
      setSubTab('compose');
    },
    [setBlog, setFeedback, setSubTab]
  );

  const handleUploadBlogCover = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      setBlogCoverUploadBusy(true);
      setFeedback(null);
      try {
        const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
        if (!headers) return;
        const dataUrl = await readImageAsOptimizedDataUrl(file);
        const response = await fetch('/api/author/upload-cover', {
          method: 'POST',
          headers,
          body: JSON.stringify({ dataUrl }),
        });
        const data = await response.json();
        if (!response.ok || !data.url) {
          setFeedback(data.error || 'Не вдалося завантажити постер фільму.');
          return;
        }
        setPubBlogCoverImage(String(data.url));
        setFeedback('Постер / кадр-обкладинку завантажено.');
      } catch {
        setFeedback('Не вдалося завантажити постер.');
      } finally {
        setBlogCoverUploadBusy(false);
      }
    },
    [getAuthHeaders, setFeedback]
  );

  const handleSetBlogCoverUrl = useCallback(() => {
    const trimmed = blogCoverUrlDraft.trim();
    if (!trimmed) return;
    if (!isValidBlogPhotoUrl(trimmed)) {
      setFeedback('Посилання на постер має починатися з https://, http:// або /uploads/...');
      return;
    }
    setPubBlogCoverImage(trimmed);
    setBlogCoverUrlDraft('');
    setFeedback('Постер / кадр-обкладинку додано.');
  }, [blogCoverUrlDraft, setFeedback]);

  const handleUploadBlogPhotos = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (files.length === 0) return;

      setBlogPhotoUploadBusy(true);
      setFeedback(null);
      try {
        const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
        if (!headers) return;

        const uploadedItems: BlogMediaDraftItem[] = [];
        for (const file of files.slice(0, 12)) {
          const dataUrl = await readImageAsOptimizedDataUrl(file);
          const response = await fetch('/api/author/upload-cover', {
            method: 'POST',
            headers,
            body: JSON.stringify({ dataUrl }),
          });
          const data = await response.json();
          if (!response.ok) {
            setFeedback(data.error || `Не вдалося завантажити фото «${file.name}».`);
            break;
          }
          if (typeof data.url === 'string' && data.url) {
            uploadedItems.push({
              id: `blog_img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              kind: 'photo',
              url: data.url,
              ...(blogPhotoCaptionDraft.trim() ? { caption: blogPhotoCaptionDraft.trim() } : {}),
              placement: blogPhotoPlacementDraft,
            });
          }
        }

        if (uploadedItems.length > 0) {
          setPubBlogMedia((prev) => [...prev, ...uploadedItems]);
          setBlogPhotoCaptionDraft('');
          setFeedback(
            uploadedItems.length > 1
              ? `Додано ${uploadedItems.length} фото до допису.`
              : 'Фото додано до допису.'
          );
        }
      } catch {
        setFeedback('Не вдалося завантажити фото.');
      } finally {
        setBlogPhotoUploadBusy(false);
      }
    },
    [blogPhotoCaptionDraft, blogPhotoPlacementDraft, getAuthHeaders, setFeedback]
  );

  const handleAddBlogPhotoUrl = useCallback(() => {
    const trimmed = blogPhotoUrlDraft.trim();
    if (!trimmed) return;
    if (!isValidBlogPhotoUrl(trimmed)) {
      setFeedback('Посилання на фото має починатися з https://, http:// або /uploads/...');
      return;
    }
    setPubBlogMedia((prev) => [
      ...prev,
      {
        id: `blog_img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        kind: 'photo',
        url: trimmed,
        ...(blogPhotoCaptionDraft.trim() ? { caption: blogPhotoCaptionDraft.trim() } : {}),
        placement: blogPhotoPlacementDraft,
      },
    ]);
    setBlogPhotoUrlDraft('');
    setBlogPhotoCaptionDraft('');
    setFeedback('Фото додано до допису.');
  }, [blogPhotoCaptionDraft, blogPhotoPlacementDraft, blogPhotoUrlDraft, setFeedback]);

  const handleImportBlogSoundCloud = useCallback(async () => {
    const trimmed = blogScUrlDraft.trim();
    if (!trimmed || blogScImporting) return;
    setBlogScImporting(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch('/api/author/blog/resolve-soundcloud', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: trimmed }),
      });
      const data = (await response.json()) as {
        error?: string;
        tracks?: Array<{
          id: string;
          kind: 'track';
          title: string;
          artist: string;
          soundcloudUrl: string;
          embedTargetUrl: string;
          artworkUrl?: string;
        }>;
      };
      if (!response.ok || !Array.isArray(data.tracks) || data.tracks.length === 0) {
        setFeedback(data.error || 'Не вдалося імпортувати трек із SoundCloud.');
        return;
      }

      const nextItems: BlogMediaDraftItem[] = data.tracks.map((t) => ({
        ...t,
        placement: blogScPlacementDraft,
      }));
      setPubBlogMedia((prev) => [...prev, ...nextItems]);
      setBlogScUrlDraft('');
      setFeedback(
        nextItems.length > 1
          ? `Імпортовано ${nextItems.length} треків із SoundCloud до допису.`
          : `Пісню «${data.tracks[0].title}» додано до допису.`
      );
    } catch {
      setFeedback('Помилка мережі під час імпорту треку з SoundCloud.');
    } finally {
      setBlogScImporting(false);
    }
  }, [blogScImporting, blogScPlacementDraft, blogScUrlDraft, getAuthHeaders, setFeedback]);

  const handleImportBlogYouTube = useCallback(async () => {
    const trimmed = blogYtUrlDraft.trim();
    if (!trimmed || blogYtImporting) return;
    setBlogYtImporting(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch('/api/author/blog/resolve-youtube', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: trimmed }),
      });
      const data = (await response.json()) as {
        error?: string;
        videos?: Array<{
          id: string;
          kind: 'youtube';
          videoId: string;
          youtubeUrl: string;
          title: string;
          authorName?: string;
          thumbnailUrl?: string;
        }>;
      };
      if (!response.ok || !Array.isArray(data.videos) || data.videos.length === 0) {
        setFeedback(data.error || 'Не вдалося імпортувати відео з YouTube.');
        return;
      }

      const cleanCaption = blogYtCaptionDraft.trim();
      const nextItems: BlogMediaDraftItem[] = data.videos.map((v) => ({
        ...v,
        ...(cleanCaption ? { caption: cleanCaption } : {}),
        placement: blogYtPlacementDraft,
      }));
      setPubBlogMedia((prev) => [...prev, ...nextItems]);
      setBlogYtUrlDraft('');
      setBlogYtCaptionDraft('');
      setFeedback(
        nextItems.length > 1
          ? `Імпортовано ${nextItems.length} відео з YouTube до допису.`
          : `Відео «${data.videos[0].title}» додано до допису.`
      );
    } catch {
      setFeedback('Помилка мережі під час імпорту відео з YouTube.');
    } finally {
      setBlogYtImporting(false);
    }
  }, [blogYtCaptionDraft, blogYtImporting, blogYtPlacementDraft, blogYtUrlDraft, getAuthHeaders, setFeedback]);

  const handlePublishWork = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const formattedContent =
      pubKind === 'poem' || pubKind === 'prose' ? preserveFormattedText(pubContent) : pubContent;
    if (pubKind === 'poem' && !formattedContent.trim()) {
      setFeedback('Заповніть текст твору.');
      return;
    }
    if (pubKind === 'blog' && !pubContent.trim() && pubBlogMedia.length === 0) {
      setFeedback('Додайте текст допису, фото, відео з YouTube або пісню з SoundCloud.');
      return;
    }
    if (pubKind === 'prose' && !formattedContent.trim() && !pubProsePdfMeta) {
      setFeedback('Додайте вступний текст або завантажте PDF-документ твору.');
      return;
    }
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const resolvedPoemYear = Math.max(
        1900,
        Math.min(2200, Math.round(Number(pubPoemYear) || new Date().getFullYear()))
      );
      const payload: Record<string, unknown> = {
        title: pubTitle,
        content: formattedContent,
        year: resolvedPoemYear,
      };
      if (pubExcerpt.trim()) {
        payload.excerpt = pubExcerpt.trim();
      }
      if (pubKind === 'poem') {
        payload.cycle = pubMeta || 'Нові вірші';
        if (pubPoemNote.trim()) payload.note = pubPoemNote.trim();
        payload.fontSize = pubPoemFontSize;
        payload.textAlign = pubPoemTextAlign;
        payload.lineSpacing = pubPoemLineSpacing;
        if (pubPoemTextColor.trim()) payload.textColor = pubPoemTextColor.trim();
        if (pubPoemBackgroundColor.trim()) payload.backgroundColor = pubPoemBackgroundColor.trim();
        if (pubPoemImageUrl.trim()) {
          payload.imageUrl = pubPoemImageUrl.trim();
          if (pubPoemImagePalette) {
            payload.imagePalette = pubPoemImagePalette;
          }
        }
        if (pubPoemSoundCloudTracks.length > 0) {
          payload.soundcloudTracks = pubPoemSoundCloudTracks;
          payload.soundcloudTrack = pubPoemSoundCloudTracks[0];
        }
        if (!editingPoemId) {
          if (pubPoemPositionMode === 'end') {
            payload.position = 'end';
          } else if (pubPoemPositionMode === 'custom') {
            const targetPos = Math.max(
              1,
              Math.min(poemsCount + 1, Math.round(Number(pubPoemCustomPosition) || 1))
            );
            payload.insertIndex = targetPos - 1;
          }
        }
      }

      if (editingPoemId && pubKind === 'poem') {
        const editResp = await fetch(`/api/author/works/poem/${encodeURIComponent(editingPoemId)}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({
            title: pubTitle,
            cycle: pubMeta || 'Нові вірші',
            year: resolvedPoemYear,
            workStatus: pubPoemWorkStatus || null,
            content: formattedContent,
            note: pubPoemNote.trim() || null,
            fontSize: pubPoemFontSize,
            textAlign: pubPoemTextAlign,
            lineSpacing: pubPoemLineSpacing,
            textColor: pubPoemTextColor.trim() || null,
            backgroundColor: pubPoemBackgroundColor.trim() || null,
            imageUrl: pubPoemImageUrl.trim() || null,
            imagePalette: pubPoemImageUrl.trim() && pubPoemImagePalette ? pubPoemImagePalette : null,
            soundcloudTracks: pubPoemSoundCloudTracks,
            soundcloudTrack: pubPoemSoundCloudTracks[0] || null,
          }),
        });
        const editData = await editResp.json();
        if (!editResp.ok) {
          setFeedback(editData.error || 'Не вдалося оновити вірш.');
          return;
        }
        if (editData.item) {
          setPoems((prev) => prev.map((p) => (p.id === editingPoemId ? editData.item : p)));
        }
        resetComposeForm();
        setFeedback('Вірш оновлено.');
        setSubTab('list');
        onReloadAuthorData();
        onCatalogUpdated();
        return;
      }
      if (pubKind === 'prose') {
        const wordsCount = countProseWords(pubContent);
        const autoPages = Math.max(1, countPagesForText(pubContent));
        payload.genre = pubMeta || 'Оповідання';
        payload.pages =
          pubProsePdfMeta && wordsCount < PROSE_WORDS_PER_PAGE
            ? Math.max(1, Number(pubProsePages) || 1)
            : autoPages;
        if (pubProseDate.trim()) {
          payload.publishedAt = pubProseDate.trim();
        }
        if (pubProseSlogan.trim()) {
          payload.slogan = pubProseSlogan.trim();
        }
        if (pubProseTagIds.length > 0) {
          payload.tagIds = pubProseTagIds;
        }
        if (pubProseStatus) {
          payload.status = pubProseStatus;
        }
        const effectiveMode: ProseAccessMode =
          pubProsePdfMeta && pubProseAccessMode === 'public' ? 'paid' : pubProseAccessMode;
        const effectivePaid = effectiveMode === 'paid';
        payload.accessMode = effectiveMode;
        payload.requiresAuth = effectiveMode === 'authorized';
        payload.isPaid = effectivePaid;
        payload.priceUah = effectivePaid ? Math.max(10, Number(pubProsePrice) || 75) : 0;
        if (pubProsePdfMeta) {
          payload.pdfStorageKey = pubProsePdfMeta.storageKey;
          payload.pdfFileName = pubProsePdfMeta.fileName;
          payload.pdfFileSize = pubProsePdfMeta.fileSize;
        }
        if (pubProseMoodboardUrls.length > 0) {
          payload.moodboardUrls = pubProseMoodboardUrls;
        }
      }
      if (pubKind === 'blog') {
        const cleanFilmMeta = sanitizeFilmMeta({
          filmTitle: pubBlogFilmTitle,
          director: pubBlogDirector,
          releaseYear: pubBlogReleaseYear ? Number(pubBlogReleaseYear) : undefined,
          country: pubBlogCountry,
          runtimeMinutes: pubBlogRuntimeMinutes ? Number(pubBlogRuntimeMinutes) : undefined,
          rating:
            pubBlogRating.trim() !== ''
              ? Math.max(0, Math.min(5, Math.round(Number(pubBlogRating) * 10) / 10))
              : undefined,
          watchFormat: pubBlogWatchFormat,
          verdict: pubBlogVerdict,
          hasSpoilers: pubBlogHasSpoilers,
        });
        const packedContent = packBlogContentWithMedia(pubContent, pubBlogMedia, cleanFilmMeta);
        const cleanCoverImage = pubBlogCoverImage.trim();

        if (editingBlogId) {
          const editResp = await fetch(`/api/author/works/blog/${encodeURIComponent(editingBlogId)}`, {
            method: 'PUT',
            headers,
            body: JSON.stringify({
              title: pubTitle,
              category: pubMeta || 'Авторське кіно',
              coverImage: cleanCoverImage || null,
              excerpt: pubExcerpt.trim(),
              content: packedContent,
            }),
          });
          const editData = await editResp.json();
          if (!editResp.ok) {
            setFeedback(editData.error || 'Не вдалося оновити рецензію.');
            return;
          }
          if (editData.item) {
            setBlog((prev) => prev.map((b) => (b.id === editingBlogId ? editData.item : b)));
          }
          resetComposeForm();
          setFeedback('Рецензію в кіноблозі БДК оновлено.');
          setSubTab('list');
          onReloadAuthorData();
          onCatalogUpdated();
          return;
        }

        payload.category = pubMeta || 'Авторське кіно';
        if (cleanCoverImage) {
          payload.coverImage = cleanCoverImage;
        }
        payload.content = packedContent;
      }

      const response = await fetch('/api/author/publish', {
        method: 'POST',
        headers,
        body: JSON.stringify({ kind: pubKind, payload }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Помилка публікації.');
        return;
      }
      resetComposeForm();
      setFeedback('Твір опубліковано на сайті.');
      setSubTab('list');
      onReloadAuthorData();
      onCatalogUpdated();
    } catch {
      setFeedback('Помилка публікації.');
    }
  };

  const attachProsePdfMeta = useCallback(
    (meta: UploadedProsePdfMeta) => {
      setPubProsePdfMeta(meta);
      if (pubProseAccessMode === 'public') {
        setPubProseAccessMode('paid');
        setFeedback(`PDF «${meta.fileName}» завантажено (встановлено платний доступ).`);
      } else {
        setFeedback(`PDF «${meta.fileName}» завантажено та прикріплено.`);
      }
    },
    [pubProseAccessMode, setFeedback]
  );

  const removeTagFromDraft = useCallback((tagId: string) => {
    setPubProseTagIds((prev) => prev.filter((id) => id !== tagId));
  }, []);

  return {
    pubKind,
    setPubKind,
    pubTitle,
    setPubTitle,
    pubMeta,
    setPubMeta,
    pubProsePages,
    setPubProsePages,
    pubProseDate,
    setPubProseDate,
    pubProseSlogan,
    setPubProseSlogan,
    pubExcerpt,
    setPubExcerpt,
    pubContent,
    setPubContent,
    pubProseAccessMode,
    setPubProseAccessMode,
    pubProsePrice,
    setPubProsePrice,
    pubProsePdfMeta,
    setPubProsePdfMeta,
    pubProseTagIds,
    setPubProseTagIds,
    pubProseStatus,
    setPubProseStatus,
    pubProseMoodboardUrls,
    setPubProseMoodboardUrls,
    prosePhotoUploadBusy,
    prosePhotoUrlDraft,
    setProsePhotoUrlDraft,
    editingBlogId,
    pubBlogCoverImage,
    setPubBlogCoverImage,
    blogCoverUploadBusy,
    blogCoverUrlDraft,
    setBlogCoverUrlDraft,
    pubBlogFilmTitle,
    setPubBlogFilmTitle,
    pubBlogDirector,
    setPubBlogDirector,
    pubBlogReleaseYear,
    setPubBlogReleaseYear,
    pubBlogCountry,
    setPubBlogCountry,
    pubBlogRuntimeMinutes,
    setPubBlogRuntimeMinutes,
    pubBlogRating,
    setPubBlogRating,
    pubBlogWatchFormat,
    setPubBlogWatchFormat,
    pubBlogVerdict,
    setPubBlogVerdict,
    pubBlogHasSpoilers,
    setPubBlogHasSpoilers,
    pubBlogMedia,
    setPubBlogMedia,
    blogPhotoUploadBusy,
    blogPhotoUrlDraft,
    setBlogPhotoUrlDraft,
    blogPhotoCaptionDraft,
    setBlogPhotoCaptionDraft,
    blogPhotoPlacementDraft,
    setBlogPhotoPlacementDraft,
    blogScUrlDraft,
    setBlogScUrlDraft,
    blogScImporting,
    blogScPlacementDraft,
    setBlogScPlacementDraft,
    blogYtUrlDraft,
    setBlogYtUrlDraft,
    blogYtCaptionDraft,
    setBlogYtCaptionDraft,
    blogYtImporting,
    blogYtPlacementDraft,
    setBlogYtPlacementDraft,
    editingPoemId,
    pubPoemYear,
    setPubPoemYear,
    pubPoemWorkStatus,
    setPubPoemWorkStatus,
    pubPoemPositionMode,
    setPubPoemPositionMode,
    pubPoemCustomPosition,
    setPubPoemCustomPosition,
    pubPoemNote,
    setPubPoemNote,
    pubPoemFontSize,
    setPubPoemFontSize,
    pubPoemTextAlign,
    setPubPoemTextAlign,
    pubPoemLineSpacing,
    setPubPoemLineSpacing,
    pubPoemTextColor,
    setPubPoemTextColor,
    pubPoemBackgroundColor,
    setPubPoemBackgroundColor,
    pubPoemImageUrl,
    pubPoemImagePalette,
    poemPhotoUploadBusy,
    poemPhotoUrlDraft,
    setPoemPhotoUrlDraft,
    poemPaletteExtracting,
    pubPoemSoundCloudTracks,
    setPubPoemSoundCloudTracks,
    poemScUrlDraft,
    setPoemScUrlDraft,
    poemScImporting,
    blogParagraphs,
    blogPlacementOptions,
    resetComposeForm,
    extractAndApplyPoemPalette,
    handleStartEditPoem,
    handleUploadPoemPhoto,
    handleSetPoemPhotoUrl,
    handleClearPoemPhoto,
    handleUploadProseComposePhoto,
    handleAddProseComposePhotoUrl,
    handleImportPoemSoundCloud,
    movePoemSoundCloudTrack,
    removePoemSoundCloudTrack,
    handleStartEditBlog,
    handleUploadBlogCover,
    handleSetBlogCoverUrl,
    handleUploadBlogPhotos,
    handleAddBlogPhotoUrl,
    handleImportBlogSoundCloud,
    handleImportBlogYouTube,
    handlePublishWork,
    attachProsePdfMeta,
    removeTagFromDraft,
    hasComposeDraft,
  };
}

export type StudioComposeController = ReturnType<typeof useStudioCompose>;
