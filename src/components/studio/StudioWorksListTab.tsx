import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  GripVertical,
  MoreHorizontal,
  Pencil,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import type {
  BlogPost,
  Poem,
  ProseAccessMode,
  ProseStatus,
  ProseTag,
  ProseWork,
} from '../../types.ts';
import { isValidBlogPhotoUrl, parseBlogContentBlocks } from '../../utils/blogMedia.ts';
import {
  clearDraft,
  loadDraft,
  saveDraft,
  STUDIO_PROSE_CHAPTER_DRAFT_KEY,
} from '../../utils/draftStorage.ts';
import { readImageAsOptimizedDataUrl } from '../../utils/imageUpload.ts';
import { preserveFormattedText } from '../../utils/textFormatting.ts';
import type { GetAuthHeadersFn } from './studioShared.ts';
import { StudioProseWorkRow } from './StudioProseWorkRow.tsx';
import {
  importTextFileFromEvent,
  type WorkTypeFilter,
  type WorksSubTab,
} from './studioWorksHelpers.ts';

interface ProseChapterDraft {
  proseId: string;
  title: string;
  date: string;
  content: string;
}

interface StudioWorksListTabProps {
  poems: Poem[];
  setPoems: (updater: (prev: Poem[]) => Poem[]) => void;
  prose: ProseWork[];
  setProse: (updater: (prev: ProseWork[]) => ProseWork[]) => void;
  blog: BlogPost[];
  setBlog: (updater: (prev: BlogPost[]) => BlogPost[]) => void;
  proseTags: ProseTag[];
  proseAuthDiscountDraft: string;
  pendingSubmissionsCount: number;
  uploadingProsePdfId: string | null;
  onUploadProsePdfFile: (file: File, proseId?: string) => Promise<void>;
  getAuthHeaders: GetAuthHeadersFn;
  setFeedback: (msg: string | null) => void;
  onCatalogUpdated: () => void;
  onReloadAuthorData: () => void;
  setSubTab: (tab: WorksSubTab) => void;
  onStartEditPoem: (poem: Poem) => void;
  onStartEditBlog: (post: BlogPost) => void;
}

export function StudioWorksListTab({
  poems,
  setPoems,
  prose,
  setProse,
  blog,
  setBlog,
  proseTags,
  proseAuthDiscountDraft,
  pendingSubmissionsCount,
  uploadingProsePdfId,
  onUploadProsePdfFile,
  getAuthHeaders,
  setFeedback,
  onCatalogUpdated,
  onReloadAuthorData,
  setSubTab,
  onStartEditPoem,
  onStartEditBlog,
}: StudioWorksListTabProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<WorkTypeFilter>('all');
  const [draggedPoemId, setDraggedPoemId] = useState<string | null>(null);
  const [dragOverPoemId, setDragOverPoemId] = useState<string | null>(null);
  const [editingOrderPoemId, setEditingOrderPoemId] = useState<string | null>(null);
  const [orderIndexDraft, setOrderIndexDraft] = useState('');
  const [reorderingPoems, setReorderingPoems] = useState(false);
  const poemsRef = useRef<Poem[]>(poems);
  poemsRef.current = poems;
  const reorderQueueRef = useRef<Promise<void>>(Promise.resolve());

  const [expandedPoemId, setExpandedPoemId] = useState<string | null>(null);
  const [expandedBlogId, setExpandedBlogId] = useState<string | null>(null);
  const [openRowMenuKey, setOpenRowMenuKey] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  const [initialChapterDraft] = useState<ProseChapterDraft | null>(() =>
    loadDraft<ProseChapterDraft>(STUDIO_PROSE_CHAPTER_DRAFT_KEY)
  );
  const [prosePriceDrafts, setProsePriceDrafts] = useState<Record<string, string>>({});
  const [expandedProseFolderId, setExpandedProseFolderId] = useState<string | null>(() =>
    typeof initialChapterDraft?.proseId === 'string' &&
    (initialChapterDraft.title?.trim() || initialChapterDraft.content?.trim())
      ? initialChapterDraft.proseId
      : null
  );
  const [newChapterTitle, setNewChapterTitle] = useState(() =>
    typeof initialChapterDraft?.title === 'string' ? initialChapterDraft.title : ''
  );
  const [newChapterDate, setNewChapterDate] = useState(() =>
    typeof initialChapterDraft?.date === 'string' && initialChapterDraft.date
      ? initialChapterDraft.date
      : new Date().toISOString().slice(0, 10)
  );
  const [newChapterContent, setNewChapterContent] = useState(() =>
    typeof initialChapterDraft?.content === 'string' ? initialChapterDraft.content : ''
  );
  const [savingChapter, setSavingChapter] = useState(false);

  const [expandedProsePhotosId, setExpandedProsePhotosId] = useState<string | null>(null);
  const [cardProsePhotoBusyId, setCardProsePhotoBusyId] = useState<string | null>(null);
  const [cardProsePhotoUrlDraft, setCardProsePhotoUrlDraft] = useState('');

  useEffect(() => {
    if (!openRowMenuKey) {
      setConfirmDeleteKey(null);
      return;
    }
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(`[data-row-menu="${openRowMenuKey}"]`)) return;
      setOpenRowMenuKey(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenRowMenuKey(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openRowMenuKey]);

  useEffect(() => {
    if (expandedProseFolderId && (newChapterTitle.trim() || newChapterContent.trim())) {
      saveDraft<ProseChapterDraft>(STUDIO_PROSE_CHAPTER_DRAFT_KEY, {
        proseId: expandedProseFolderId,
        title: newChapterTitle,
        date: newChapterDate,
        content: newChapterContent,
      });
    } else if (!newChapterTitle.trim() && !newChapterContent.trim()) {
      clearDraft(STUDIO_PROSE_CHAPTER_DRAFT_KEY);
    }
  }, [expandedProseFolderId, newChapterContent, newChapterDate, newChapterTitle]);

  useEffect(() => {
    setProsePriceDrafts(() => {
      const next: Record<string, string> = {};
      for (const item of prose) {
        next[item.id] = String(item.priceUah || 75);
      }
      return next;
    });
  }, [prose]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredProse = useMemo(() => {
    if (typeFilter !== 'all' && typeFilter !== 'prose') return [];
    if (!normalizedQuery) return prose;
    return prose.filter((p) => p.title.toLowerCase().includes(normalizedQuery));
  }, [prose, typeFilter, normalizedQuery]);

  const filteredPoems = useMemo(() => {
    if (typeFilter !== 'all' && typeFilter !== 'poem') return [];
    if (!normalizedQuery) return poems;
    return poems.filter((p) => p.title.toLowerCase().includes(normalizedQuery));
  }, [poems, typeFilter, normalizedQuery]);

  const filteredBlog = useMemo(() => {
    if (typeFilter !== 'all' && typeFilter !== 'blog') return [];
    if (!normalizedQuery) return blog;
    return blog.filter((b) => b.title.toLowerCase().includes(normalizedQuery));
  }, [blog, typeFilter, normalizedQuery]);

  const totalCount = poems.length + prose.length + blog.length;
  const filteredCount = filteredProse.length + filteredPoems.length + filteredBlog.length;

  const handleClearProsePdf = async (proseId: string) => {
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const response = await fetch(`/api/author/works/prose/${encodeURIComponent(proseId)}/pdf`, {
        method: 'DELETE',
        headers,
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося видалити PDF.');
        return;
      }
      setProse((prev) => prev.map((p) => (p.id === proseId ? data.item : p)));
      setFeedback('PDF-документ відкріплено.');
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося видалити PDF-документ.');
    }
  };

  const handleUpdateProseAccessMode = async (
    work: ProseWork,
    nextMode: ProseAccessMode,
    nextPriceUah?: number
  ) => {
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const resolvedPrice =
        nextMode === 'paid'
          ? Math.max(10, Math.round(nextPriceUah ?? Number(prosePriceDrafts[work.id] || work.priceUah || 75)))
          : 0;
      const response = await fetch(`/api/author/works/prose/${encodeURIComponent(work.id)}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          accessMode: nextMode,
          requiresAuth: nextMode === 'authorized',
          isPaid: nextMode === 'paid',
          priceUah: resolvedPrice,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося оновити доступ до твору.');
        return;
      }
      setProse((prev) => prev.map((item) => (item.id === work.id ? data.item : item)));
      if (data.item?.priceUah) {
        setProsePriceDrafts((prev) => ({ ...prev, [work.id]: String(data.item.priceUah) }));
      }
      setFeedback(
        nextMode === 'paid'
          ? `Увімкнено платний доступ (${data.item.priceUah} ₴) для «${work.title}».`
          : nextMode === 'authorized'
            ? `Твір «${work.title}» відкрито для зареєстрованих користувачів.`
            : `Твір «${work.title}» відкрито для вільного читання.`
      );
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося оновити параметри доступу.');
    }
  };

  const handleToggleProseWorkTag = async (work: ProseWork, tagId: string) => {
    setFeedback(null);
    const currentIds = work.tagIds || [];
    const nextIds = currentIds.includes(tagId)
      ? currentIds.filter((id) => id !== tagId)
      : [...currentIds, tagId];

    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch(`/api/author/works/prose/${encodeURIComponent(work.id)}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ tagIds: nextIds }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося оновити теги твору.');
        return;
      }
      setProse((prev) => prev.map((item) => (item.id === work.id ? data.item : item)));
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося оновити теги твору.');
    }
  };

  const handleUpdateProseStatus = async (work: ProseWork, nextStatus: ProseStatus | null) => {
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch(`/api/author/works/prose/${encodeURIComponent(work.id)}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося оновити стан твору.');
        return;
      }
      setProse((prev) => prev.map((item) => (item.id === work.id ? data.item : item)));
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося оновити стан твору.');
    }
  };

  const handleAddProseChapter = async (proseId: string, e: FormEvent) => {
    e.preventDefault();
    const cleanTitle = newChapterTitle.trim();
    const cleanContent = preserveFormattedText(newChapterContent);
    if (cleanTitle.length < 2 || cleanContent.trim().length < 2) {
      setFeedback('Вкажіть назву та текст нового розділу.');
      return;
    }
    setFeedback(null);
    setSavingChapter(true);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch(`/api/author/works/prose/${encodeURIComponent(proseId)}/chapters`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: cleanTitle,
          content: cleanContent,
          publishedAt: newChapterDate.trim() || undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося додати розділ.');
        return;
      }
      setProse((prev) => prev.map((item) => (item.id === proseId ? data.item : item)));
      setNewChapterTitle('');
      setNewChapterContent('');
      setNewChapterDate(new Date().toISOString().slice(0, 10));
      clearDraft(STUDIO_PROSE_CHAPTER_DRAFT_KEY);
      setFeedback(`Розділ «${data.chapter.title}» додано в теку твору.`);
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося додати розділ.');
    } finally {
      setSavingChapter(false);
    }
  };

  const handleDeleteProseChapter = async (proseId: string, chapterId: string) => {
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const response = await fetch(
        `/api/author/works/prose/${encodeURIComponent(proseId)}/chapters/${encodeURIComponent(chapterId)}`,
        { method: 'DELETE', headers }
      );
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося видалити розділ.');
        return;
      }
      setProse((prev) => prev.map((item) => (item.id === proseId ? data.item : item)));
      setFeedback('Розділ видалено з теки твору.');
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося видалити розділ.');
    }
  };

  const handleSaveProseCardPhotos = async (work: ProseWork, nextUrls: string[]) => {
    setCardProsePhotoBusyId(work.id);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return false;
      const response = await fetch(`/api/author/works/prose/${encodeURIComponent(work.id)}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ moodboardUrls: nextUrls.slice(0, 20) }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося зберегти фото прози.');
        return false;
      }
      setProse((prev) => prev.map((item) => (item.id === work.id ? data.item : item)));
      onCatalogUpdated();
      return true;
    } catch {
      setFeedback('Не вдалося зберегти фото прози.');
      return false;
    } finally {
      setCardProsePhotoBusyId(null);
    }
  };

  const handleUploadProseCardPhoto = async (
    work: ProseWork,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const currentUrls = Array.isArray(work.moodboardUrls) ? work.moodboardUrls : [];
    if (currentUrls.length >= 20) {
      setFeedback('До одного твору можна додати до 20 фото.');
      return;
    }
    setCardProsePhotoBusyId(work.id);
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
      const nextUrls = currentUrls.includes(data.url)
        ? currentUrls
        : [...currentUrls, data.url].slice(0, 20);
      const ok = await handleSaveProseCardPhotos(work, nextUrls);
      if (ok) {
        setFeedback(`Фото додано до «${work.title}».`);
      }
    } catch {
      setFeedback('Не вдалося завантажити фото до прози.');
      setCardProsePhotoBusyId(null);
    }
  };

  const handleAddProseCardPhotoUrl = async (work: ProseWork) => {
    const trimmed = cardProsePhotoUrlDraft.trim();
    if (!trimmed) return;
    if (!isValidBlogPhotoUrl(trimmed)) {
      setFeedback('Посилання на фото має починатися з https://, http:// або /uploads/...');
      return;
    }
    const currentUrls = Array.isArray(work.moodboardUrls) ? work.moodboardUrls : [];
    if (currentUrls.length >= 20) {
      setFeedback('До одного твору можна додати до 20 фото.');
      return;
    }
    const nextUrls = currentUrls.includes(trimmed)
      ? currentUrls
      : [...currentUrls, trimmed].slice(0, 20);
    const ok = await handleSaveProseCardPhotos(work, nextUrls);
    if (ok) {
      setCardProsePhotoUrlDraft('');
      setFeedback(`Фото додано до «${work.title}».`);
    }
  };

  const persistPoemsOrder = useCallback(
    (nextPoems: Poem[]) => {
      poemsRef.current = nextPoems;
      setPoems(() => nextPoems);
      setReorderingPoems(true);

      const orderedIds = nextPoems.map((p) => p.id);
      reorderQueueRef.current = reorderQueueRef.current.then(async () => {
        try {
          const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
          if (!headers) return;
          const res = await fetch('/api/author/poems/reorder', {
            method: 'PUT',
            headers,
            body: JSON.stringify({ orderedIds }),
          });
          if (!res.ok) {
            const errData = (await res.json().catch(() => ({}))) as { error?: string };
            setFeedback(errData.error || 'Не вдалося зберегти порядок віршів.');
            onReloadAuthorData();
            return;
          }
          setFeedback('Порядок показу віршів збережено.');
          onCatalogUpdated();
        } catch {
          setFeedback('Помилка мережі під час збереження порядку віршів.');
          onReloadAuthorData();
        } finally {
          setReorderingPoems(false);
        }
      });
    },
    [getAuthHeaders, onCatalogUpdated, onReloadAuthorData, setFeedback, setPoems]
  );

  const handleMovePoemByDelta = (poemId: string, delta: -1 | 1) => {
    const list = poemsRef.current;
    const idx = list.findIndex((p) => p.id === poemId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
    const next = [...list];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    persistPoemsOrder(next);
  };

  const handleMovePoemToPosition = (poemId: string, oneBasedPos: number) => {
    const list = poemsRef.current;
    const fromIdx = list.findIndex((p) => p.id === poemId);
    if (fromIdx < 0) return;
    const targetIdx = Math.max(0, Math.min(list.length - 1, Math.round(oneBasedPos) - 1));
    setEditingOrderPoemId(null);
    if (targetIdx === fromIdx) return;
    const next = [...list];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(targetIdx, 0, moved);
    persistPoemsOrder(next);
  };

  const handleDropPoemOn = (targetPoemId: string) => {
    const fromId = draggedPoemId;
    setDraggedPoemId(null);
    setDragOverPoemId(null);
    if (!fromId || fromId === targetPoemId) return;
    const list = poemsRef.current;
    const fromIdx = list.findIndex((p) => p.id === fromId);
    const toIdx = list.findIndex((p) => p.id === targetPoemId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const next = [...list];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    persistPoemsOrder(next);
  };

  const handleDeleteWork = async (kind: 'poem' | 'prose' | 'blog', id: string) => {
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const response = await fetch(`/api/author/works/${kind}/${id}`, {
        method: 'DELETE',
        headers,
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося видалити запис.');
        return;
      }
      if (kind === 'poem') setPoems((prev) => prev.filter((p) => p.id !== id));
      if (kind === 'prose') setProse((prev) => prev.filter((p) => p.id !== id));
      if (kind === 'blog') setBlog((prev) => prev.filter((b) => b.id !== id));
      setFeedback('Запис видалено.');
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося видалити запис.');
    }
  };

  const adminProse = filteredProse.filter((p) => !p.isCommunity);
  const userProse = filteredProse.filter((p) => Boolean(p.isCommunity));
  const adminPoems = filteredPoems.filter((p) => !p.isCommunity);
  const userPoems = filteredPoems.filter((p) => Boolean(p.isCommunity));
  const adminTotal = adminProse.length + adminPoems.length + filteredBlog.length;
  const userTotal = userProse.length + userPoems.length;

  const canReorderPoems = !normalizedQuery && poems.length > 1;
  const firstAuthorPoemId = poems.find((item) => !item.isCommunity)?.id ?? poems[0]?.id;
  const poemIndexMap = new Map(poems.map((item, idx) => [item.id, idx]));

  const renderProseItem = (p: ProseWork) => (
    <StudioProseWorkRow
      key={p.id}
      work={p}
      proseAuthDiscountDraft={proseAuthDiscountDraft}
      proseTags={proseTags}
      priceDraft={prosePriceDrafts[p.id] ?? String(p.priceUah || 75)}
      onPriceDraftChange={(val) => setProsePriceDrafts((prev) => ({ ...prev, [p.id]: val }))}
      uploadingProsePdfId={uploadingProsePdfId}
      onUploadProsePdfFile={(file, id) => void onUploadProsePdfFile(file, id)}
      onClearProsePdf={(id) => void handleClearProsePdf(id)}
      onUpdateAccessMode={(w, mode, price) => void handleUpdateProseAccessMode(w, mode, price)}
      onUpdateStatus={(w, status) => void handleUpdateProseStatus(w, status)}
      onToggleTag={(w, tagId) => void handleToggleProseWorkTag(w, tagId)}
      onDeleteWork={(id) => void handleDeleteWork('prose', id)}
      expandedFolder={expandedProseFolderId === p.id}
      onToggleFolder={() => {
        setExpandedProseFolderId((prev) => (prev === p.id ? null : p.id));
        setNewChapterTitle('');
        setNewChapterContent('');
        setNewChapterDate(new Date().toISOString().slice(0, 10));
      }}
      newChapterTitle={newChapterTitle}
      onNewChapterTitleChange={setNewChapterTitle}
      newChapterDate={newChapterDate}
      onNewChapterDateChange={setNewChapterDate}
      newChapterContent={newChapterContent}
      onNewChapterContentChange={setNewChapterContent}
      savingChapter={savingChapter}
      onImportChapterTextFile={(e) => importTextFileFromEvent(e, setNewChapterContent, setFeedback)}
      onAddChapter={(id, e) => void handleAddProseChapter(id, e)}
      onDeleteChapter={(proseId, chId) => void handleDeleteProseChapter(proseId, chId)}
      expandedPhotos={expandedProsePhotosId === p.id}
      onTogglePhotos={() => {
        setExpandedProsePhotosId((prev) => (prev === p.id ? null : p.id));
        setCardProsePhotoUrlDraft('');
      }}
      cardPhotoBusy={cardProsePhotoBusyId === p.id}
      cardPhotoUrlDraft={cardProsePhotoUrlDraft}
      onCardPhotoUrlDraftChange={setCardProsePhotoUrlDraft}
      onSaveCardPhotos={(w, nextUrls) => void handleSaveProseCardPhotos(w, nextUrls)}
      onUploadCardPhoto={(w, e) => void handleUploadProseCardPhoto(w, e)}
      onAddCardPhotoUrl={(w) => void handleAddProseCardPhotoUrl(w)}
    />
  );

  const renderPoemCard = (p: Poem) => {
    const globalIdx = poemIndexMap.get(p.id) ?? 0;
    const isDragging = draggedPoemId === p.id;
    const isDropTarget = dragOverPoemId === p.id && draggedPoemId !== p.id;
    const isFeaturedHome = firstAuthorPoemId === p.id;
    const isEditingPos = editingOrderPoemId === p.id;
    const isExpanded = expandedPoemId === p.id;
    const menuKey = `poem:${p.id}`;
    const isMenuOpen = openRowMenuKey === menuKey;
    const isConfirmingDelete = confirmDeleteKey === menuKey;

    const scTracks =
      p.soundcloudTracks && p.soundcloudTracks.length > 0
        ? p.soundcloudTracks
        : p.soundcloudTrack
          ? [p.soundcloudTrack]
          : [];
    const paletteBg = p.backgroundColor || p.imagePalette?.background || '';
    const paletteText = p.textColor || (!p.backgroundColor ? p.imagePalette?.text : '') || '';
    const paletteLabel =
      !p.backgroundColor && p.imagePalette?.background
        ? 'Автоматична палітра з ілюстрації'
        : p.backgroundColor || p.textColor
          ? 'Власні кольори фону й тексту'
          : 'Стандартне оформлення сайту';

    return (
      <div
        key={p.id}
        draggable={canReorderPoems && !isEditingPos && !isExpanded}
        onDragStart={(e) => {
          if (!canReorderPoems || isExpanded) return;
          setDraggedPoemId(p.id);
          setDragOverPoemId(null);
          e.dataTransfer.effectAllowed = 'move';
          try {
            e.dataTransfer.setData('text/plain', p.id);
          } catch {
            // Ignore restricted dataTransfer
          }
        }}
        onDragOver={(e) => {
          if (!canReorderPoems || !draggedPoemId) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (draggedPoemId !== p.id && dragOverPoemId !== p.id) {
            setDragOverPoemId(p.id);
          }
        }}
        onDragLeave={() => {
          if (dragOverPoemId === p.id) {
            setDragOverPoemId(null);
          }
        }}
        onDrop={(e) => {
          if (!canReorderPoems) return;
          e.preventDefault();
          handleDropPoemOn(p.id);
        }}
        onDragEnd={() => {
          setDraggedPoemId(null);
          setDragOverPoemId(null);
        }}
        className={`px-4 py-3 rounded-xl space-y-3 transition-all ${
          isDragging
            ? 'opacity-45 scale-[0.99] bg-paper-sand dark:bg-night-panel'
            : isDropTarget
              ? 'bg-[#EEF3E8] dark:bg-[#2E362F] ring-2 ring-pine/65 dark:ring-silver/55'
              : 'bg-paper dark:bg-night-card'
        }`}
      >
        {/* Collapsed row */}
        <div className="flex items-center justify-between gap-2.5">
          <div className="min-w-0 flex items-center gap-2 flex-1">
            {canReorderPoems && (
              <span
                aria-hidden="true"
                title="Перетягніть, щоб змінити порядок"
                className="text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft shrink-0 cursor-grab active:cursor-grabbing"
              >
                <GripVertical className="w-4 h-4" />
              </span>
            )}

            {isEditingPos ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const num = Number(orderIndexDraft);
                  if (Number.isFinite(num)) {
                    handleMovePoemToPosition(p.id, num);
                  } else {
                    setEditingOrderPoemId(null);
                  }
                }}
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1 shrink-0"
              >
                <input
                  type="number"
                  min={1}
                  max={poems.length}
                  autoFocus
                  value={orderIndexDraft}
                  onChange={(e) => setOrderIndexDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setEditingOrderPoemId(null);
                  }}
                  aria-label={`Нова позиція для ${p.title}`}
                  className="w-16 min-h-[40px] px-2 rounded-lg bg-white dark:bg-night-deep font-mono text-[13px] tabular-nums text-ink dark:text-cream-soft ring-1 ring-pine/50 focus:outline-none"
                />
                <button
                  type="submit"
                  aria-label="Застосувати позицію"
                  className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg bg-pine text-white cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setEditingOrderPoemId(null)}
                  aria-label="Скасувати"
                  className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-ink-muted hover:text-ink dark:hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </form>
            ) : (
              <button
                type="button"
                disabled={!canReorderPoems}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!canReorderPoems) return;
                  setEditingOrderPoemId(p.id);
                  setOrderIndexDraft(String(globalIdx + 1));
                }}
                title={canReorderPoems ? 'Натисніть, щоб перемістити на точний номер' : undefined}
                aria-label={
                  canReorderPoems
                    ? `Позиція ${globalIdx + 1} для ${p.title}, натисніть щоб змінити`
                    : `Позиція ${globalIdx + 1}`
                }
                className={`min-h-[40px] min-w-[40px] px-2 inline-flex items-center justify-center font-mono text-xs tabular-nums rounded-lg shrink-0 transition-colors ${
                  isFeaturedHome
                    ? 'bg-[#EEF3E8] dark:bg-night-elevated text-[#1E462A] dark:text-silver font-semibold'
                    : 'bg-paper-warm dark:bg-night-panel text-ink-muted dark:text-sandstone'
                } ${canReorderPoems ? 'hover:bg-paper-sand dark:hover:bg-night-soft cursor-pointer' : 'cursor-default'}`}
              >
                #{globalIdx + 1}
              </button>
            )}

            <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <span className="text-[13px] font-medium text-ink-muted dark:text-sandstone shrink-0">
                {p.isCommunity ? `Вірш · ${p.authorName || 'Читач'}` : 'Вірш'}
              </span>
              <span className="text-sm font-semibold text-ink dark:text-cream-soft truncate">
                {p.title}
              </span>
              {isFeaturedHome && (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-[#EEF3E8] dark:bg-night-elevated text-[#1E462A] dark:text-silver shrink-0">
                  На головній
                </span>
              )}
              {Number.isFinite(p.year) && (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-mono tabular-nums bg-paper-warm dark:bg-night-panel text-ink-muted dark:text-sandstone shrink-0">
                  {p.year}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setExpandedPoemId((prev) => (prev === p.id ? null : p.id))}
              aria-expanded={isExpanded}
              aria-label={`Редагувати вірш ${p.title}`}
              className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-[13px] font-medium transition-colors cursor-pointer ${
                isExpanded
                  ? 'bg-paper-sand dark:bg-night-elevated text-ink dark:text-cream-soft font-semibold'
                  : 'text-ink dark:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-elevated'
              }`}
            >
              <span>{isExpanded ? 'Згорнути' : 'Редагувати'}</span>
              {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>

            <div className="relative" data-row-menu={menuKey}>
              <button
                type="button"
                onClick={() =>
                  setOpenRowMenuKey((prev) => (prev === menuKey ? null : menuKey))
                }
                aria-label={`Меню дій для вірша ${p.title}`}
                aria-haspopup="menu"
                aria-expanded={isMenuOpen}
                className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-elevated transition-colors cursor-pointer"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>

              {isMenuOpen && (
                <div
                  role="menu"
                  aria-label={`Дії для вірша ${p.title}`}
                  className="absolute right-0 top-full mt-1 z-30 min-w-[225px] p-1.5 rounded-xl bg-white dark:bg-night-elevated shadow-lg ring-1 ring-paper-stone/70 dark:ring-white/10 space-y-1"
                >
                  {!isConfirmingDelete ? (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setOpenRowMenuKey(null);
                          onStartEditPoem(p);
                        }}
                        className="w-full min-h-[40px] px-3 rounded-lg flex items-center gap-2 text-[13px] font-medium text-ink dark:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-panel transition-colors cursor-pointer text-left"
                      >
                        <Pencil className="w-4 h-4 shrink-0" />
                        <span>Відкрити у редакторі</span>
                      </button>

                      {canReorderPoems && (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={globalIdx === 0}
                            onClick={() => {
                              setOpenRowMenuKey(null);
                              handleMovePoemByDelta(p.id, -1);
                            }}
                            className="w-full min-h-[40px] px-3 rounded-lg flex items-center gap-2 text-[13px] font-medium text-ink dark:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-panel disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer text-left"
                          >
                            <ArrowUp className="w-4 h-4 shrink-0" />
                            <span>Підняти вище</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={globalIdx >= poems.length - 1}
                            onClick={() => {
                              setOpenRowMenuKey(null);
                              handleMovePoemByDelta(p.id, 1);
                            }}
                            className="w-full min-h-[40px] px-3 rounded-lg flex items-center gap-2 text-[13px] font-medium text-ink dark:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-panel disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer text-left"
                          >
                            <ArrowDown className="w-4 h-4 shrink-0" />
                            <span>Опустити нижче</span>
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => setConfirmDeleteKey(menuKey)}
                        className="w-full min-h-[40px] px-3 rounded-lg flex items-center gap-2 text-[13px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer text-left"
                      >
                        <Trash2 className="w-4 h-4 shrink-0" />
                        <span>Видалити</span>
                      </button>
                    </>
                  ) : (
                    <div className="p-2 space-y-2">
                      <p className="text-xs font-medium text-ink dark:text-cream-soft">
                        Видалити вірш «{p.title}»?
                      </p>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setOpenRowMenuKey(null);
                            void handleDeleteWork('poem', p.id);
                          }}
                          className="flex-1 min-h-[40px] px-3 rounded-lg text-xs font-semibold bg-rose-700 text-white hover:bg-rose-800 transition-colors cursor-pointer"
                        >
                          Так, видалити
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteKey(null)}
                          className="flex-1 min-h-[40px] px-3 rounded-lg text-xs font-medium bg-paper-warm dark:bg-night-panel text-ink dark:text-cream-soft hover:bg-paper-sand dark:hover:bg-night-soft transition-colors cursor-pointer"
                        >
                          Скасувати
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Expanded poem details */}
        {isExpanded && (
          <div className="pt-3 border-t border-paper-sand/80 dark:border-night-elevated space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[13px]">
              <div className="p-3 rounded-lg bg-white dark:bg-night-panel space-y-1">
                <span className="block text-xs font-medium text-ink-muted dark:text-sandstone">
                  Цикл віршів
                </span>
                <span className="block font-medium text-ink dark:text-cream-soft">
                  {p.cycle || 'Без циклу'}
                </span>
              </div>

              <div className="p-3 rounded-lg bg-white dark:bg-night-panel space-y-1">
                <span className="block text-xs font-medium text-ink-muted dark:text-sandstone">
                  Ілюстрація до вірша
                </span>
                <span className="block font-medium text-ink dark:text-cream-soft">
                  {p.imageUrl ? 'Фото додано' : 'Фото не додано'}
                </span>
              </div>

              <div className="p-3 rounded-lg bg-white dark:bg-night-panel space-y-1">
                <span className="block text-xs font-medium text-ink-muted dark:text-sandstone">
                  Аудіосупровід (SoundCloud)
                </span>
                <span className="block font-medium text-ink dark:text-cream-soft">
                  {scTracks.length === 0
                    ? 'Аудіо не додано'
                    : scTracks.length === 1
                      ? `1 трек: ${scTracks[0].title || 'SoundCloud'}`
                      : `Додано треків: ${scTracks.length}`}
                </span>
              </div>

              <div className="p-3 rounded-lg bg-white dark:bg-night-panel space-y-1">
                <span className="block text-xs font-medium text-ink-muted dark:text-sandstone">
                  Кольорове оформлення
                </span>
                <div className="flex items-center gap-2 font-medium text-ink dark:text-cream-soft">
                  {paletteBg && (
                    <span
                      aria-hidden="true"
                      className="w-4 h-4 rounded-full shrink-0 ring-1 ring-black/15 dark:ring-white/20"
                      style={{
                        backgroundColor: paletteBg,
                        color: paletteText || undefined,
                      }}
                    />
                  )}
                  <span>{paletteLabel}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onStartEditPoem(p)}
                className="btn-editorial-secondary min-h-[40px] px-4 text-[13px]"
              >
                <Pencil className="w-4 h-4" />
                <span>Відкрити у редакторі</span>
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderBlogCard = (b: BlogPost) => {
    const blocks = parseBlogContentBlocks(b.content);
    const photoCount = blocks.filter((bl) => bl.type === 'photo').length;
    const videoCount = blocks.filter((bl) => bl.type === 'youtube').length;
    const trackCount = blocks.filter((bl) => bl.type === 'track').length;
    const isExpanded = expandedBlogId === b.id;
    const menuKey = `blog:${b.id}`;
    const isMenuOpen = openRowMenuKey === menuKey;
    const isConfirmingDelete = confirmDeleteKey === menuKey;

    const mediaParts: string[] = [];
    if (photoCount > 0) mediaParts.push(`Фото: ${photoCount}`);
    if (videoCount > 0) mediaParts.push(`Відео YouTube: ${videoCount}`);
    if (trackCount > 0) mediaParts.push(`Аудіо SoundCloud: ${trackCount}`);

    return (
      <div key={b.id} className="px-4 py-3 rounded-xl bg-paper dark:bg-night-card space-y-3">
        {/* Collapsed row */}
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <span className="text-[13px] font-medium text-ink-muted dark:text-sandstone shrink-0">
              БДК
            </span>
            <span className="text-sm font-semibold text-ink dark:text-cream-soft truncate">
              {b.title}
            </span>
            {b.category && (
              <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-paper-warm dark:bg-night-panel text-ink-muted dark:text-sandstone shrink-0">
                {b.category}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setExpandedBlogId((prev) => (prev === b.id ? null : b.id))}
              aria-expanded={isExpanded}
              aria-label={`Редагувати допис ${b.title}`}
              className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-[13px] font-medium transition-colors cursor-pointer ${
                isExpanded
                  ? 'bg-paper-sand dark:bg-night-elevated text-ink dark:text-cream-soft font-semibold'
                  : 'text-ink dark:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-elevated'
              }`}
            >
              <span>{isExpanded ? 'Згорнути' : 'Редагувати'}</span>
              {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>

            <div className="relative" data-row-menu={menuKey}>
              <button
                type="button"
                onClick={() =>
                  setOpenRowMenuKey((prev) => (prev === menuKey ? null : menuKey))
                }
                aria-label={`Меню дій для допису ${b.title}`}
                aria-haspopup="menu"
                aria-expanded={isMenuOpen}
                className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-elevated transition-colors cursor-pointer"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>

              {isMenuOpen && (
                <div
                  role="menu"
                  aria-label={`Дії для допису ${b.title}`}
                  className="absolute right-0 top-full mt-1 z-30 min-w-[225px] p-1.5 rounded-xl bg-white dark:bg-night-elevated shadow-lg ring-1 ring-paper-stone/70 dark:ring-white/10 space-y-1"
                >
                  {!isConfirmingDelete ? (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setOpenRowMenuKey(null);
                          onStartEditBlog(b);
                        }}
                        className="w-full min-h-[40px] px-3 rounded-lg flex items-center gap-2 text-[13px] font-medium text-ink dark:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-panel transition-colors cursor-pointer text-left"
                      >
                        <Pencil className="w-4 h-4 shrink-0" />
                        <span>Відкрити у редакторі</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => setConfirmDeleteKey(menuKey)}
                        className="w-full min-h-[40px] px-3 rounded-lg flex items-center gap-2 text-[13px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer text-left"
                      >
                        <Trash2 className="w-4 h-4 shrink-0" />
                        <span>Видалити</span>
                      </button>
                    </>
                  ) : (
                    <div className="p-2 space-y-2">
                      <p className="text-xs font-medium text-ink dark:text-cream-soft">
                        Видалити допис «{b.title}»?
                      </p>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setOpenRowMenuKey(null);
                            void handleDeleteWork('blog', b.id);
                          }}
                          className="flex-1 min-h-[40px] px-3 rounded-lg text-xs font-semibold bg-rose-700 text-white hover:bg-rose-800 transition-colors cursor-pointer"
                        >
                          Так, видалити
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteKey(null)}
                          className="flex-1 min-h-[40px] px-3 rounded-lg text-xs font-medium bg-paper-warm dark:bg-night-panel text-ink dark:text-cream-soft hover:bg-paper-sand dark:hover:bg-night-soft transition-colors cursor-pointer"
                        >
                          Скасувати
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Expanded БДК details */}
        {isExpanded && (
          <div className="pt-3 border-t border-paper-sand/80 dark:border-night-elevated space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[13px]">
              <div className="p-3 rounded-lg bg-white dark:bg-night-panel space-y-1">
                <span className="block text-xs font-medium text-ink-muted dark:text-sandstone">
                  Рубрика
                </span>
                <span className="block font-medium text-ink dark:text-cream-soft">
                  {b.category || 'Без рубрики'}
                </span>
              </div>

              <div className="p-3 rounded-lg bg-white dark:bg-night-panel space-y-1">
                <span className="block text-xs font-medium text-ink-muted dark:text-sandstone">
                  Дата публікації
                </span>
                <span className="block font-medium text-ink dark:text-cream-soft tabular-nums">
                  {b.publishedAt} · {b.readingMinutes} хв читання
                </span>
              </div>

              <div className="p-3 rounded-lg bg-white dark:bg-night-panel space-y-1">
                <span className="block text-xs font-medium text-ink-muted dark:text-sandstone">
                  Обкладинка
                </span>
                <span className="block font-medium text-ink dark:text-cream-soft">
                  {b.coverImage ? 'Фото додано' : 'Без обкладинки'}
                </span>
              </div>

              <div className="p-3 rounded-lg bg-white dark:bg-night-panel space-y-1">
                <span className="block text-xs font-medium text-ink-muted dark:text-sandstone">
                  Медіа у дописі
                </span>
                <span className="block font-medium text-ink dark:text-cream-soft">
                  {mediaParts.length > 0 ? mediaParts.join(' · ') : 'Без медіавкладень'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onStartEditBlog(b)}
                className="btn-editorial-secondary min-h-[40px] px-4 text-[13px]"
              >
                <Pencil className="w-4 h-4" />
                <span>Відкрити у редакторі</span>
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-ink-muted dark:text-sandstone absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Пошук за назвою..."
            aria-label="Пошук творів за назвою"
            className="w-full min-h-[40px] pl-9 pr-3 py-2 text-[13px] bg-paper-warm dark:bg-night-deep rounded-lg text-ink dark:text-cream-soft placeholder:text-ink-muted/80 dark:placeholder:text-sandstone/80 focus:outline-none focus:bg-paper dark:focus:bg-night-elevated"
          />
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label="Фільтр за типом твору"
            className="inline-flex items-center gap-1 p-1 rounded-xl bg-paper-warm dark:bg-night-deep overflow-x-auto"
          >
            {(
              [
                { id: 'all', label: 'Усі', count: totalCount },
                { id: 'prose', label: 'Проза', count: prose.length },
                { id: 'poem', label: 'Вірші', count: poems.length },
                { id: 'blog', label: 'БДК', count: blog.length },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setTypeFilter(f.id)}
                className={`min-h-[40px] px-3 py-2 rounded-lg text-[13px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  typeFilter === f.id
                    ? 'bg-white dark:bg-night-elevated text-ink dark:text-cream-soft font-semibold shadow-2xs'
                    : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
                }`}
              >
                {f.label}{' '}
                <span className="font-mono text-xs opacity-75 tabular-nums">{f.count}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setSubTab('settings')}
            title="Теги й знижки"
            aria-label="Теги й знижки"
            className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-lg bg-paper-warm dark:bg-night-deep text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-sand dark:hover:bg-night-elevated transition-colors cursor-pointer shrink-0"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>

      {(draggedPoemId || reorderingPoems) && (
        <p className="text-xs font-medium text-pine dark:text-silver px-1">
          {reorderingPoems
            ? 'Збереження порядку віршів...'
            : 'Перетягніть вірш на потрібне місце у списку'}
        </p>
      )}

      {filteredCount === 0 ? (
        <div className="py-12 text-center space-y-3 bg-paper dark:bg-night-card rounded-xl">
          <p className="text-sm font-medium text-ink dark:text-cream-soft">
            {normalizedQuery ? 'Нічого не знайдено' : 'Матеріалів поки немає'}
          </p>
          <button
            type="button"
            onClick={() => (normalizedQuery ? setSearchQuery('') : setSubTab('compose'))}
            className="btn-editorial-secondary min-h-[40px] text-[13px]"
          >
            {normalizedQuery ? 'Скинути пошук' : 'Опублікувати перший твір'}
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 px-1 pb-1.5 border-b border-paper-sand/70 dark:border-night-elevated">
              <h4 className="text-[13px] font-semibold text-ink dark:text-cream-soft">
                {userTotal === 0 ? 'Мої твори' : 'Твори автора (адміністратора)'}
              </h4>
              <span className="font-mono text-xs tabular-nums text-ink-muted dark:text-sandstone">
                {adminTotal}
              </span>
            </div>

            {adminTotal === 0 ? (
              <div className="py-6 text-center text-[13px] text-ink-muted dark:text-sandstone bg-paper dark:bg-night-card rounded-xl">
                У цьому фільтрі творів автора поки немає.
              </div>
            ) : (
              <div className="space-y-2">
                {adminProse.map(renderProseItem)}
                {adminPoems.map(renderPoemCard)}
                {filteredBlog.map(renderBlogCard)}
              </div>
            )}
          </section>

          {userTotal > 0 && (
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-1.5 border-b border-paper-sand/70 dark:border-night-elevated">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h4 className="text-[13px] font-semibold text-pine dark:text-silver">
                    Твори користувачів
                  </h4>
                  {pendingSubmissionsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setSubTab('submissions')}
                      className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-full bg-red-700 text-white text-xs font-semibold cursor-pointer hover:bg-red-800 transition-colors"
                    >
                      <span>Нових на модерації: {pendingSubmissionsCount}</span>
                    </button>
                  )}
                </div>
                <span className="font-mono text-xs tabular-nums text-ink-muted dark:text-sandstone">
                  {userTotal}
                </span>
              </div>

              <div className="space-y-2">
                {userProse.map(renderProseItem)}
                {userPoems.map(renderPoemCard)}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
