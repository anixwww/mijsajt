import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Disc3,
  Filter,
  Heart,
  ImagePlus,
  Loader2,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  Repeat1,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ResolvedSongTrack,
  Song,
  SongCollection,
  SongCollectionsListResponse,
  SongCollectionTrack,
  SongsResolveResponse,
  SongsSortMode,
} from '../types.ts';
import { useAuthStore } from '../store/useAuthStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import { fetchJsonWithRetry } from '../utils/safeFetchJson.ts';
import { readImageAsOptimizedDataUrl } from '../utils/imageUpload.ts';
import { preserveFormattedText } from '../utils/textFormatting.ts';
import { triggerHapticFeedback } from '../utils/haptics.ts';

interface SongsWindowProps {
  onOpenAuthModal: () => void;
  isAdmin?: boolean;
  getAdminToken?: () => Promise<string | null>;
  activePlayingSongId?: string | null;
  isPlaying?: boolean;
  isLooping?: boolean;
  onPlaySong?: (song: Song, playlist: Song[]) => void;
  onPause?: () => void;
  onToggleLoop?: (songId?: string) => void;
}

type SongsWindowTab = 'all' | 'liked' | 'collections';

function toPlayableSong(track: SongCollectionTrack): Song {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    soundcloudUrl: track.soundcloudUrl,
    embedTargetUrl: track.embedTargetUrl || track.soundcloudUrl,
    ...(track.artworkUrl ? { artworkUrl: track.artworkUrl } : {}),
    addedAt: track.addedAt,
    likesCount: track.likesCount ?? 0,
    ...(track.likedByMe !== undefined ? { likedByMe: track.likedByMe } : {}),
  };
}

export const SongsWindow = memo(function SongsWindow({
  onOpenAuthModal,
  isAdmin = false,
  getAdminToken,
  activePlayingSongId,
  isPlaying = false,
  isLooping = false,
  onPlaySong,
  onPause,
  onToggleLoop,
}: SongsWindowProps) {
  const guestUser = useAuthStore((s) => s.guestUser);
  const minimized = useUiStore((s) => s.homeSongsMinimized);
  const toggleHomeSongsMinimized = useUiStore((s) => s.toggleHomeSongsMinimized);

  const [activeTab, setActiveTab] = useState<SongsWindowTab>('all');
  const [sortMode, setSortMode] = useState<SongsSortMode>('new');
  const [songs, setSongs] = useState<Song[]>([]);
  const [likedSongs, setLikedSongs] = useState<Song[]>([]);
  const [collections, setCollections] = useState<SongCollection[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedTabs, setLoadedTabs] = useState<Record<SongsWindowTab, boolean>>({
    all: false,
    liked: false,
    collections: false,
  });
  const [preservedMinHeight, setPreservedMinHeight] = useState<number | undefined>(undefined);

  const [fullscreen, setFullscreen] = useState(false);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [actionInProgressId, setActionInProgressId] = useState<string | null>(null);

  // Admin collection editor state
  const [editorMode, setEditorMode] = useState<'none' | 'create' | 'edit'>('none');
  const [editingCollectionId, setEditingCollectionId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftText, setDraftText] = useState('');
  const [draftPhotos, setDraftPhotos] = useState<string[]>([]);
  const [draftTracks, setDraftTracks] = useState<ResolvedSongTrack[]>([]);
  const [scInput, setScInput] = useState('');
  const [photoUrlInput, setPhotoUrlInput] = useState('');
  const [resolvingSc, setResolvingSc] = useState(false);
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [savingCollection, setSavingCollection] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingCollectionId, setDeletingCollectionId] = useState<string | null>(null);
  const [editorMessage, setEditorMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Photo lightbox state
  const [lightbox, setLightbox] = useState<{ photos: string[]; index: number } | null>(null);

  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!filterMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (filterMenuRef.current && !filterMenuRef.current.contains(e.target as Node)) {
        setFilterMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFilterMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [filterMenuOpen]);

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightbox(null);
      } else if (e.key === 'ArrowLeft') {
        setLightbox((prev) =>
          prev
            ? {
                ...prev,
                index: (prev.index - 1 + prev.photos.length) % prev.photos.length,
              }
            : null
        );
      } else if (e.key === 'ArrowRight') {
        setLightbox((prev) =>
          prev
            ? {
                ...prev,
                index: (prev.index + 1) % prev.photos.length,
              }
            : null
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightbox]);

  const handleToggleMinimized = useCallback(() => {
    triggerHapticFeedback(10);
    toggleHomeSongsMinimized();
  }, [toggleHomeSongsMinimized]);

  const handleSelectTab = useCallback(
    (nextTab: SongsWindowTab) => {
      if (nextTab === activeTab) return;
      if (nextTab === 'liked' && !guestUser) {
        onOpenAuthModal();
        return;
      }
      const currentHeight = listContainerRef.current?.offsetHeight ?? 0;
      if (currentHeight > 0 && !loadedTabs[nextTab]) {
        setPreservedMinHeight(currentHeight);
      }
      setFilterMenuOpen(false);
      setError(null);
      setActiveTab(nextTab);
    },
    [activeTab, guestUser, onOpenAuthModal, loadedTabs]
  );

  const fetchSongsData = useCallback(
    async (cursorParam?: string, reset = false) => {
      if (reset) {
        setLoading(true);
        setError(null);
      } else {
        setLoadingMore(true);
      }

      try {
        if (activeTab === 'all') {
          const queryParams = new URLSearchParams();
          queryParams.set('sort', sortMode);
          queryParams.set('limit', '10');
          if (cursorParam) queryParams.set('cursor', cursorParam);

          const res = await fetchJsonWithRetry<{
            songs: Song[];
            nextCursor: string | null;
            totalCount: number;
          }>(`/api/songs?${queryParams.toString()}`);

          const data = res.data;
          if (reset) {
            setSongs(data?.songs || []);
          } else {
            setSongs((prev) => [...prev, ...(data?.songs || [])]);
          }
          setNextCursor(data?.nextCursor ?? null);
          setLoadedTabs((prev) => (prev.all ? prev : { ...prev, all: true }));
        } else if (activeTab === 'liked') {
          if (!guestUser) {
            setLikedSongs([]);
            setNextCursor(null);
            setLoadedTabs((prev) => (prev.liked ? prev : { ...prev, liked: true }));
            return;
          }
          const res = await fetchJsonWithRetry<{
            songs: Song[];
            nextCursor: string | null;
            totalCount: number;
          }>('/api/songs/liked?limit=25');

          setLikedSongs(res.data?.songs || []);
          setNextCursor(null);
          setLoadedTabs((prev) => (prev.liked ? prev : { ...prev, liked: true }));
        } else {
          const res = await fetchJsonWithRetry<SongCollectionsListResponse>(
            '/api/songs/collections'
          );
          setCollections(Array.isArray(res.data?.collections) ? res.data.collections : []);
          setNextCursor(null);
          setLoadedTabs((prev) => (prev.collections ? prev : { ...prev, collections: true }));
        }
      } catch {
        setError('Не вдалося завантажити пісні. Перевірте зʼєднання з мережею.');
      } finally {
        setLoading(false);
        setLoadingMore(false);
        setPreservedMinHeight(undefined);
      }
    },
    [activeTab, sortMode, guestUser]
  );

  useEffect(() => {
    void fetchSongsData(undefined, true);
  }, [fetchSongsData]);

  const displayedSongs = activeTab === 'all' ? songs : likedSongs;

  const handleLikeToggle = useCallback(
    async (
      targetSongId: string,
      currentlyLiked: boolean,
      currentLikesCount: number,
      songSnapshot?: Song,
      e?: React.MouseEvent
    ) => {
      e?.stopPropagation();
      if (!guestUser) {
        onOpenAuthModal();
        return;
      }
      if (actionInProgressId === targetSongId) return;
      setActionInProgressId(targetSongId);
      triggerHapticFeedback(14);

      const nextLiked = !currentlyLiked;
      const nextCount = Math.max(0, currentLikesCount + (nextLiked ? 1 : -1));

      const updateList = (list: Song[]) =>
        list.map((item) =>
          item.id === targetSongId
            ? { ...item, likedByMe: nextLiked, likesCount: nextCount }
            : item
        );

      const updateCollectionsLikes = (list: SongCollection[], likedVal: boolean, countVal: number) =>
        list.map((col) => ({
          ...col,
          tracks: col.tracks.map((tr) =>
            tr.catalogSongId === targetSongId
              ? { ...tr, likedByMe: likedVal, likesCount: countVal }
              : tr
          ),
        }));

      setSongs(updateList);
      setLikedSongs((prev) => {
        const hasEntry = prev.some((s) => s.id === targetSongId);
        const updated = updateList(prev);
        if (nextLiked) {
          return hasEntry || !songSnapshot
            ? updated
            : [{ ...songSnapshot, likedByMe: true, likesCount: nextCount }, ...updated];
        }
        return updated.filter((s) => s.id !== targetSongId);
      });
      setCollections((prev) => updateCollectionsLikes(prev, nextLiked, nextCount));

      try {
        const method = nextLiked ? 'PUT' : 'DELETE';
        const res = await fetch(`/api/songs/${encodeURIComponent(targetSongId)}/like`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        if (!res.ok) {
          throw new Error('Failed to update like');
        }
        const data = (await res.json()) as { likesCount?: number };
        if (typeof data.likesCount === 'number') {
          const syncCount = data.likesCount;
          const syncList = (list: Song[]) =>
            list.map((item) =>
              item.id === targetSongId ? { ...item, likesCount: syncCount } : item
            );
          setSongs(syncList);
          setLikedSongs((prev) => syncList(prev));
          setCollections((prev) => updateCollectionsLikes(prev, nextLiked, syncCount));
        }
      } catch {
        const rollbackList = (list: Song[]) =>
          list.map((item) =>
            item.id === targetSongId
              ? { ...item, likedByMe: currentlyLiked, likesCount: currentLikesCount }
              : item
          );
        setSongs(rollbackList);
        setLikedSongs(rollbackList);
        setCollections((prev) => updateCollectionsLikes(prev, currentlyLiked, currentLikesCount));
      } finally {
        setActionInProgressId(null);
      }
    },
    [guestUser, onOpenAuthModal, actionInProgressId]
  );

  const isCurrentPlaying = useCallback(
    (songId: string) => activePlayingSongId === songId && isPlaying,
    [activePlayingSongId, isPlaying]
  );

  const handleCardPlay = useCallback(
    (song: Song, playlist?: Song[]) => {
      triggerHapticFeedback(12);
      if (activePlayingSongId === song.id && isPlaying) {
        onPause?.();
      } else {
        onPlaySong?.(song, playlist ?? displayedSongs);
      }
    },
    [activePlayingSongId, isPlaying, onPause, onPlaySong, displayedSongs]
  );

  // Admin collection composer helpers
  const openCreateCollection = () => {
    setEditorMode('create');
    setEditingCollectionId(null);
    setDraftTitle('');
    setDraftText('');
    setDraftPhotos([]);
    setDraftTracks([]);
    setScInput('');
    setPhotoUrlInput('');
    setEditorMessage(null);
  };

  const openEditCollection = (col: SongCollection) => {
    setEditorMode('edit');
    setEditingCollectionId(col.id);
    setDraftTitle(col.title || '');
    setDraftText(col.text || '');
    setDraftPhotos([...(col.photos || [])]);
    setDraftTracks(
      (col.tracks || []).map((t) => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        soundcloudUrl: t.soundcloudUrl,
        embedTargetUrl: t.embedTargetUrl || t.soundcloudUrl,
        ...(t.artworkUrl ? { artworkUrl: t.artworkUrl } : {}),
        addedAt: t.addedAt,
      }))
    );
    setScInput('');
    setPhotoUrlInput('');
    setEditorMessage(null);
  };

  const closeCollectionEditor = () => {
    setEditorMode('none');
    setEditingCollectionId(null);
    setEditorMessage(null);
  };

  const handlePhotoFilesChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const remainingSlots = Math.max(0, 12 - draftPhotos.length);
    const files = Array.from(fileList).slice(0, remainingSlots);
    e.target.value = '';
    if (files.length === 0) {
      setEditorMessage({ type: 'err', text: 'Можна додати до 12 фото.' });
      return;
    }

    setUploadingPhotos(true);
    setEditorMessage(null);
    try {
      const token = await getAdminToken?.();
      if (!token) {
        setEditorMessage({ type: 'err', text: 'Сесія адміністратора закінчилась.' });
        return;
      }

      const uploadedUrls: string[] = [];
      for (const file of files) {
        const dataUrl = await readImageAsOptimizedDataUrl(file);
        const res = await fetch('/api/author/upload-cover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ dataUrl }),
        });
        const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
        if (!res.ok || !data.url) {
          throw new Error(data.error || 'Не вдалося завантажити фото.');
        }
        uploadedUrls.push(data.url);
      }

      setDraftPhotos((prev) => Array.from(new Set([...prev, ...uploadedUrls])).slice(0, 12));
    } catch (err) {
      setEditorMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Не вдалося завантажити фото.',
      });
    } finally {
      setUploadingPhotos(false);
    }
  };

  const handleAddPhotoUrl = () => {
    const clean = photoUrlInput.trim();
    if (!clean) return;
    if (!/^(\/uploads\/[A-Za-z0-9._-]+|https:\/\/[^\s]+)$/i.test(clean)) {
      setEditorMessage({
        type: 'err',
        text: 'Вкажіть коректне HTTPS-посилання на фото або завантажте файл.',
      });
      return;
    }
    setDraftPhotos((prev) => Array.from(new Set([...prev, clean])).slice(0, 12));
    setPhotoUrlInput('');
    setEditorMessage(null);
  };

  const moveDraftPhoto = (idx: number, delta: -1 | 1) => {
    setDraftPhotos((prev) => {
      const nextIdx = idx + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const moveDraftTrack = (idx: number, delta: -1 | 1) => {
    setDraftTracks((prev) => {
      const nextIdx = idx + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const resolveSoundCloudInput = async (rawUrl: string): Promise<ResolvedSongTrack[] | null> => {
    const token = await getAdminToken?.();
    if (!token) {
      setEditorMessage({ type: 'err', text: 'Сесія адміністратора закінчилась.' });
      return null;
    }
    const res = await fetch('/api/author/songs/resolve', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ url: rawUrl }),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<SongsResolveResponse> & {
      error?: string;
    };
    if (!res.ok || !Array.isArray(data.tracks)) {
      setEditorMessage({
        type: 'err',
        text: data.error || 'Не вдалося розпізнати посилання SoundCloud.',
      });
      return null;
    }
    return data.tracks;
  };

  const handleImportSoundCloud = async () => {
    const trimmed = scInput.trim();
    if (!trimmed || resolvingSc) return;
    setResolvingSc(true);
    setEditorMessage(null);
    triggerHapticFeedback(10);
    try {
      const resolved = await resolveSoundCloudInput(trimmed);
      if (!resolved) return;
      setDraftTracks((prev) => {
        const existingUrls = new Set(prev.map((t) => t.soundcloudUrl.toLowerCase()));
        const uniqueNew = resolved.filter((t) => !existingUrls.has(t.soundcloudUrl.toLowerCase()));
        return [...prev, ...uniqueNew].slice(0, 50);
      });
      setScInput('');
    } catch {
      setEditorMessage({ type: 'err', text: 'Помилка мережі під час імпорту із SoundCloud.' });
    } finally {
      setResolvingSc(false);
    }
  };

  const handleSaveCollection = async () => {
    if (savingCollection || uploadingPhotos || resolvingSc) return;
    setSavingCollection(true);
    setEditorMessage(null);
    triggerHapticFeedback(14);

    try {
      let finalTracks = [...draftTracks];
      const pendingSc = scInput.trim();
      if (pendingSc) {
        const resolved = await resolveSoundCloudInput(pendingSc);
        if (!resolved) {
          setSavingCollection(false);
          return;
        }
        const existingUrls = new Set(finalTracks.map((t) => t.soundcloudUrl.toLowerCase()));
        const uniqueNew = resolved.filter((t) => !existingUrls.has(t.soundcloudUrl.toLowerCase()));
        finalTracks = [...finalTracks, ...uniqueNew].slice(0, 50);
      }

      const trimmedText = draftText.trim();
      if (!trimmedText && draftPhotos.length === 0 && finalTracks.length === 0) {
        setEditorMessage({ type: 'err', text: 'Додайте пісні SoundCloud, текст або фото.' });
        setSavingCollection(false);
        return;
      }

      const token = await getAdminToken?.();
      if (!token) {
        setEditorMessage({ type: 'err', text: 'Сесія адміністратора закінчилась.' });
        setSavingCollection(false);
        return;
      }

      const isEdit = editorMode === 'edit' && editingCollectionId;
      const endpoint = isEdit
        ? `/api/author/song-collections/${encodeURIComponent(editingCollectionId)}`
        : '/api/author/song-collections';

      const res = await fetch(endpoint, {
        method: isEdit ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: draftTitle.trim(),
          text: trimmedText,
          photos: draftPhotos,
          tracks: finalTracks,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        collection?: SongCollection;
        collections?: SongCollection[];
      };

      if (!res.ok || !data.collection) {
        setEditorMessage({
          type: 'err',
          text: data.error || 'Не вдалося зберегти підбірку.',
        });
        setSavingCollection(false);
        return;
      }

      if (Array.isArray(data.collections)) {
        setCollections(data.collections);
      } else {
        setCollections((prev) =>
          isEdit
            ? prev.map((c) => (c.id === data.collection!.id ? data.collection! : c))
            : [data.collection!, ...prev]
        );
      }
      setLoadedTabs((prev) => ({ ...prev, collections: true }));
      closeCollectionEditor();
    } catch {
      setEditorMessage({ type: 'err', text: 'Помилка мережі під час збереження підбірки.' });
    } finally {
      setSavingCollection(false);
    }
  };

  const handleDeleteCollection = async (collectionId: string) => {
    if (!isAdmin || deletingCollectionId) return;
    setDeletingCollectionId(collectionId);
    triggerHapticFeedback(14);
    try {
      const token = await getAdminToken?.();
      if (!token) return;
      const res = await fetch(
        `/api/author/song-collections/${encodeURIComponent(collectionId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (!res.ok) return;
      const data = (await res.json().catch(() => ({}))) as {
        collections?: SongCollection[];
      };
      if (Array.isArray(data.collections)) {
        setCollections(data.collections);
      } else {
        setCollections((prev) => prev.filter((c) => c.id !== collectionId));
      }
      setConfirmDeleteId(null);
      if (editingCollectionId === collectionId) {
        closeCollectionEditor();
      }
    } catch {
      // Ignore transient delete errors
    } finally {
      setDeletingCollectionId(null);
    }
  };

  if (minimized) {
    return null;
  }

  const showEmptyAllOrLiked =
    activeTab !== 'collections' &&
    !loading &&
    !error &&
    loadedTabs[activeTab] &&
    displayedSongs.length === 0;

  const showEmptyCollections =
    activeTab === 'collections' &&
    !loading &&
    !error &&
    loadedTabs.collections &&
    collections.length === 0 &&
    editorMode === 'none';

  const showErrorState =
    !loading &&
    Boolean(error) &&
    ((activeTab === 'collections' && collections.length === 0) ||
      (activeTab !== 'collections' && displayedSongs.length === 0));

  return (
    <div
      className={`relative z-10 w-full max-w-5xl mx-auto px-3 sm:px-6 mb-6 sm:mb-8 transition-all duration-300 ${
        fullscreen
          ? 'fixed inset-0 z-40 max-w-none px-4 sm:px-10 py-6 pb-24 bg-paper dark:bg-night-deep overflow-y-auto'
          : ''
      }`}
    >
      <div className="bg-transparent flex flex-col">
        {/* Header bar */}
        <div className="px-3.5 sm:px-4 min-h-12 py-1.5 flex items-center justify-between gap-2 bg-transparent">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-wrap">
            <h2 className="text-[13px] sm:text-sm font-bold text-pine-night dark:text-paper tracking-tight shrink-0">
              Пісні
            </h2>

            {/* Tabs right next to heading */}
            <div className="flex items-center p-0.5 rounded-xl bg-ink/[0.04] dark:bg-white/[0.06] shrink-0">
              <button
                type="button"
                onClick={() => handleSelectTab('all')}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'all'
                    ? 'bg-paper dark:bg-night-elevated text-pine-night dark:text-paper shadow-xs font-semibold'
                    : 'text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-cream'
                }`}
              >
                Усі
              </button>
              <button
                type="button"
                onClick={() => handleSelectTab('liked')}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer inline-flex items-center gap-1 ${
                  activeTab === 'liked'
                    ? 'bg-paper dark:bg-night-elevated text-pine-night dark:text-paper shadow-xs font-semibold'
                    : 'text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-cream'
                }`}
              >
                <span>Вподобано</span>
              </button>
              <button
                type="button"
                onClick={() => handleSelectTab('collections')}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer inline-flex items-center gap-1 ${
                  activeTab === 'collections'
                    ? 'bg-paper dark:bg-night-elevated text-pine-night dark:text-paper shadow-xs font-semibold'
                    : 'text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-cream'
                }`}
              >
                <span>Підбірки</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* Admin create collection trigger on Підбірки tab */}
            {activeTab === 'collections' && isAdmin && editorMode === 'none' && (
              <button
                type="button"
                onClick={openCreateCollection}
                title="Додати підбірку"
                aria-label="Додати підбірку"
                className="h-8 px-2.5 rounded-xl bg-pine/10 dark:bg-white/10 text-pine-night dark:text-paper hover:bg-pine/15 dark:hover:bg-white/15 inline-flex items-center gap-1 text-xs font-semibold transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Додати</span>
              </button>
            )}

            {/* Sorting funnel menu (only for 'all' tab) */}
            {activeTab === 'all' && (
              <div ref={filterMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    triggerHapticFeedback(8);
                    setFilterMenuOpen((prev) => !prev);
                  }}
                  aria-haspopup="menu"
                  aria-expanded={filterMenuOpen}
                  aria-label="Сортування пісень"
                  title={
                    sortMode === 'new'
                      ? 'Сортування: за новизною'
                      : 'Сортування: за вподобайками'
                  }
                  className={`relative w-8 h-8 flex items-center justify-center transition-colors cursor-pointer ${
                    filterMenuOpen || sortMode === 'likes'
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-paper'
                  }`}
                >
                  <Filter className="w-4 h-4" />
                </button>

                {filterMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Сортування пісень"
                    className="absolute right-0 top-full mt-1.5 z-30 min-w-[172px] p-1.5 rounded-xl bg-paper/95 dark:bg-night-panel/95 backdrop-blur-md border border-ink/12 dark:border-white/15 shadow-lg space-y-0.5"
                  >
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={sortMode === 'new'}
                      onClick={() => {
                        setSortMode('new');
                        setFilterMenuOpen(false);
                      }}
                      className={`w-full px-2.5 py-2 rounded-lg text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        sortMode === 'new'
                          ? 'bg-ink/[0.06] dark:bg-white/10 text-pine-night dark:text-paper font-semibold'
                          : 'text-ink-muted dark:text-parchment/80 hover:bg-ink/[0.04] dark:hover:bg-white/[0.06] hover:text-pine-night dark:hover:text-paper'
                      }`}
                    >
                      <span>За новизною</span>
                      {sortMode === 'new' && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={sortMode === 'likes'}
                      onClick={() => {
                        setSortMode('likes');
                        setFilterMenuOpen(false);
                      }}
                      className={`w-full px-2.5 py-2 rounded-lg text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        sortMode === 'likes'
                          ? 'bg-ink/[0.06] dark:bg-white/10 text-pine-night dark:text-paper font-semibold'
                          : 'text-ink-muted dark:text-parchment/80 hover:bg-ink/[0.04] dark:hover:bg-white/[0.06] hover:text-pine-night dark:hover:text-paper'
                      }`}
                    >
                      <span>За вподобайками</span>
                      {sortMode === 'likes' && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Fullscreen & Minimize buttons */}
            <button
              type="button"
              onClick={() => setFullscreen((prev) => !prev)}
              aria-label={fullscreen ? 'Згорнути вікно' : 'Розгорнути на весь екран'}
              title={fullscreen ? 'Згорнути' : 'На весь екран'}
              className="w-8 h-8 rounded-xl text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer"
            >
              {fullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={handleToggleMinimized}
              aria-label="Згорнути розділ пісень"
              title="Згорнути"
              className="w-8 h-8 rounded-xl text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer"
            >
              <Minimize2 className="w-4 h-4 rotate-90" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div
          ref={listContainerRef}
          style={preservedMinHeight ? { minHeight: `${preservedMinHeight}px` } : undefined}
          className={`overflow-y-auto overscroll-contain px-3 py-3 space-y-3 ${
            fullscreen
              ? 'max-h-[calc(100vh-180px)]'
              : activeTab === 'collections'
                ? 'max-h-[460px]'
                : 'max-h-[360px]'
          }`}
        >
          {showErrorState ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-xs text-rose-700 dark:text-rose-300">{error}</p>
              <button
                type="button"
                onClick={() => void fetchSongsData(undefined, true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-ink/[0.08] dark:bg-white/10 text-xs font-semibold hover:bg-ink/[0.14] transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Спробувати знову</span>
              </button>
            </div>
          ) : activeTab === 'collections' ? (
            <div className="space-y-4">
              {/* Admin Composer / Editor */}
              {isAdmin && editorMode !== 'none' && (
                <div className="rounded-2xl bg-paper-warm/95 dark:bg-night-panel p-4 sm:p-5 space-y-3.5 border border-ink/10 dark:border-white/12 shadow-lg">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-pine dark:text-silver">
                      {editorMode === 'create' ? 'Нова підбірка' : 'Редагування підбірки'}
                    </span>
                    <button
                      type="button"
                      onClick={closeCollectionEditor}
                      aria-label="Закрити редактор"
                      className="w-7 h-7 rounded-lg text-ink-muted dark:text-parchment/70 hover:text-ink dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <input
                    type="text"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    maxLength={160}
                    placeholder="Назва підбірки (необовʼязково)..."
                    className="w-full rounded-xl bg-white/80 dark:bg-night-deep px-3 py-2 text-xs font-semibold text-ink dark:text-cream placeholder:text-ink-subtle dark:placeholder:text-parchment/45 border border-ink/10 dark:border-white/10 focus:outline-none focus:ring-2 focus:ring-pine/25"
                  />

                  <textarea
                    rows={3}
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    maxLength={6000}
                    placeholder="Текст до підбірки..."
                    className="w-full rounded-xl bg-white/80 dark:bg-night-deep px-3 py-2.5 text-xs sm:text-[13px] leading-relaxed text-ink dark:text-cream placeholder:text-ink-subtle dark:placeholder:text-parchment/45 border border-ink/10 dark:border-white/10 resize-y focus:outline-none focus:ring-2 focus:ring-pine/25"
                  />

                  {/* Photos Upload & List */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        ref={photoInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        multiple
                        onChange={(e) => void handlePhotoFilesChange(e)}
                        className="hidden"
                      />
                      <button
                        type="button"
                        disabled={uploadingPhotos || draftPhotos.length >= 12}
                        onClick={() => photoInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-ink/[0.06] dark:bg-white/[0.08] hover:bg-ink/[0.1] dark:hover:bg-white/[0.14] text-xs font-medium text-ink dark:text-cream transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {uploadingPhotos ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ImagePlus className="w-3.5 h-3.5" />
                        )}
                        <span>Додати фото</span>
                      </button>

                      <div className="flex flex-1 min-w-[160px] items-center gap-1.5">
                        <input
                          type="url"
                          value={photoUrlInput}
                          onChange={(e) => setPhotoUrlInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddPhotoUrl();
                            }
                          }}
                          placeholder="або HTTPS URL фото..."
                          className="flex-1 rounded-xl bg-white/80 dark:bg-night-deep px-2.5 py-1.5 text-xs text-ink dark:text-cream placeholder:text-ink-subtle dark:placeholder:text-parchment/45 border border-ink/10 dark:border-white/10 focus:outline-none"
                        />
                        {photoUrlInput.trim() && (
                          <button
                            type="button"
                            onClick={handleAddPhotoUrl}
                            className="px-2.5 py-1.5 rounded-xl bg-pine dark:bg-night-soft text-white text-xs font-semibold cursor-pointer"
                          >
                            +
                          </button>
                        )}
                      </div>
                    </div>

                    {draftPhotos.length > 0 && (
                      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                        {draftPhotos.map((src, idx) => (
                          <div
                            key={`${src}-${idx}`}
                            className="group relative aspect-square rounded-xl overflow-hidden bg-black/10"
                          >
                            <img src={src} alt="" className="w-full h-full object-cover" />
                            <div className="absolute inset-x-1 bottom-1 flex items-center justify-between gap-1 opacity-95 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                              <div className="flex items-center gap-0.5">
                                {idx > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => moveDraftPhoto(idx, -1)}
                                    aria-label="Перемістити вліво"
                                    className="w-6 h-6 rounded bg-black/65 text-white flex items-center justify-center cursor-pointer"
                                  >
                                    <ChevronLeft className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {idx < draftPhotos.length - 1 && (
                                  <button
                                    type="button"
                                    onClick={() => moveDraftPhoto(idx, 1)}
                                    aria-label="Перемістити вправо"
                                    className="w-6 h-6 rounded bg-black/65 text-white flex items-center justify-center cursor-pointer"
                                  >
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  setDraftPhotos((prev) => prev.filter((_, i) => i !== idx))
                                }
                                aria-label="Прибрати фото"
                                className="w-6 h-6 rounded bg-rose-700 text-white flex items-center justify-center cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* SoundCloud Tracks Import */}
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <input
                        type="url"
                        value={scInput}
                        onChange={(e) => setScInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleImportSoundCloud();
                          }
                        }}
                        placeholder="https://soundcloud.com/... (трек або плейлист)"
                        disabled={resolvingSc}
                        className="flex-1 rounded-xl bg-white/80 dark:bg-night-deep px-3 py-2 font-mono text-xs text-ink dark:text-cream placeholder:text-ink-subtle dark:placeholder:text-parchment/45 border border-ink/10 dark:border-white/10 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={resolvingSc || !scInput.trim()}
                        onClick={() => void handleImportSoundCloud()}
                        className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0 transition-colors"
                      >
                        {resolvingSc && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>Імпорт</span>
                      </button>
                    </div>

                    {draftTracks.length > 0 && (
                      <div className="rounded-xl bg-white/60 dark:bg-night-deep/75 divide-y divide-black/5 dark:divide-white/8 overflow-hidden border border-ink/8 dark:border-white/8">
                        {draftTracks.map((track, idx) => (
                          <div
                            key={`${track.soundcloudUrl}-${idx}`}
                            className="flex items-center gap-2.5 px-3 py-2"
                          >
                            <div className="w-8 h-8 rounded-lg bg-ink/[0.06] dark:bg-night-elevated overflow-hidden flex items-center justify-center shrink-0">
                              {track.artworkUrl ? (
                                <img
                                  src={track.artworkUrl}
                                  alt=""
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <Music className="w-3.5 h-3.5 text-ink-muted dark:text-parchment/60" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                                {track.title}
                              </p>
                              <p className="text-[11px] text-ink-muted dark:text-parchment/65 truncate">
                                {track.artist}
                              </p>
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0">
                              {idx > 0 && (
                                <button
                                  type="button"
                                  onClick={() => moveDraftTrack(idx, -1)}
                                  aria-label="Вгору"
                                  className="p-1 rounded text-ink-muted hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                                >
                                  <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {idx < draftTracks.length - 1 && (
                                <button
                                  type="button"
                                  onClick={() => moveDraftTrack(idx, 1)}
                                  aria-label="Вниз"
                                  className="p-1 rounded text-ink-muted hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                                >
                                  <ArrowDown className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setDraftTracks((prev) => prev.filter((_, i) => i !== idx))
                                }
                                aria-label="Видалити трек"
                                className="p-1 rounded text-rose-600 hover:bg-rose-500/10 cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {editorMessage && (
                    <p
                      className={`text-xs font-medium ${
                        editorMessage.type === 'ok'
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {editorMessage.text}
                    </p>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={closeCollectionEditor}
                      className="px-3.5 py-2 rounded-xl text-xs font-medium text-ink-muted dark:text-parchment/75 hover:bg-ink/[0.06] dark:hover:bg-white/10 transition-colors cursor-pointer"
                    >
                      Скасувати
                    </button>
                    <button
                      type="button"
                      disabled={savingCollection || uploadingPhotos || resolvingSc}
                      onClick={() => void handleSaveCollection()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-pine dark:bg-silver text-white dark:text-night text-xs font-semibold hover:opacity-95 transition-opacity cursor-pointer disabled:opacity-50"
                    >
                      {savingCollection && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Зберегти</span>
                    </button>
                  </div>
                </div>
              )}

              {showEmptyCollections ? (
                <div className="py-12 text-center space-y-3">
                  <Disc3 className="w-8 h-8 mx-auto text-ink-muted/50 dark:text-parchment/40 stroke-[1.5]" />
                  <p className="text-sm font-semibold text-pine-night dark:text-cream">
                    Підбірок поки немає
                  </p>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={openCreateCollection}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-pine dark:bg-silver text-white dark:text-night text-xs font-semibold hover:opacity-95 transition-opacity cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Створити підбірку</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  {collections.map((col) => {
                    const colPlaylist = col.tracks.map(toPlayableSong);
                    return (
                      <div
                        key={col.id}
                        className="rounded-2xl bg-ink/[0.025] dark:bg-white/[0.035] border border-ink/8 dark:border-white/8 p-3.5 sm:p-4 space-y-3"
                      >
                        {(col.title || isAdmin) && (
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              {col.title && (
                                <h3 className="text-sm font-bold text-pine-night dark:text-cream truncate">
                                  {col.title}
                                </h3>
                              )}
                            </div>

                            {isAdmin && (
                              <div className="flex items-center gap-1 shrink-0">
                                {confirmDeleteId === col.id ? (
                                  <div className="flex items-center gap-1.5 text-xs">
                                    <button
                                      type="button"
                                      disabled={deletingCollectionId === col.id}
                                      onClick={() => void handleDeleteCollection(col.id)}
                                      className="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700 cursor-pointer disabled:opacity-50"
                                    >
                                      {deletingCollectionId === col.id ? 'Видалення...' : 'Видалити'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={deletingCollectionId === col.id}
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="px-2 py-1 rounded-lg text-ink-muted dark:text-parchment/75 hover:bg-ink/[0.06] dark:hover:bg-white/10 cursor-pointer"
                                    >
                                      Ні
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => openEditCollection(col)}
                                      title="Редагувати підбірку"
                                      aria-label="Редагувати підбірку"
                                      className="w-7 h-7 rounded-lg text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer"
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(col.id)}
                                      title="Видалити підбірку"
                                      aria-label="Видалити підбірку"
                                      className="w-7 h-7 rounded-lg text-ink-muted dark:text-parchment/70 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 flex items-center justify-center transition-colors cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Photos Grid */}
                        {col.photos.length === 1 && (
                          <button
                            type="button"
                            onClick={() => setLightbox({ photos: col.photos, index: 0 })}
                            className="block w-full overflow-hidden rounded-xl bg-black/5 dark:bg-black/30 cursor-zoom-in focus:outline-none"
                          >
                            <img
                              src={col.photos[0]}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              className="w-full aspect-[16/10] max-h-[300px] object-cover hover:scale-[1.015] transition-transform duration-500"
                            />
                          </button>
                        )}

                        {col.photos.length === 2 && (
                          <div className="grid grid-cols-2 gap-2">
                            {col.photos.map((src, idx) => (
                              <button
                                key={`${src}-${idx}`}
                                type="button"
                                onClick={() => setLightbox({ photos: col.photos, index: idx })}
                                className="block w-full aspect-[4/3] overflow-hidden rounded-xl bg-black/5 dark:bg-black/30 cursor-zoom-in"
                              >
                                <img
                                  src={src}
                                  alt=""
                                  loading="lazy"
                                  decoding="async"
                                  className="w-full h-full object-cover"
                                />
                              </button>
                            ))}
                          </div>
                        )}

                        {col.photos.length >= 3 && (
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {col.photos.map((src, idx) => (
                              <button
                                key={`${src}-${idx}`}
                                type="button"
                                onClick={() => setLightbox({ photos: col.photos, index: idx })}
                                className={`block w-full overflow-hidden rounded-xl bg-black/5 dark:bg-black/30 cursor-zoom-in ${
                                  idx === 0 ? 'col-span-2 sm:col-span-3 aspect-[16/10]' : 'aspect-square'
                                }`}
                              >
                                <img
                                  src={src}
                                  alt=""
                                  loading="lazy"
                                  decoding="async"
                                  className="w-full h-full object-cover"
                                />
                              </button>
                            ))}
                          </div>
                        )}

                        {/* Text */}
                        {col.text && (
                          <p className="text-[13.5px] sm:text-sm leading-relaxed text-pine-night/90 dark:text-parchment/90 whitespace-pre-line">
                            {preserveFormattedText(col.text)}
                          </p>
                        )}

                        {/* Tracks */}
                        {col.tracks.length > 0 && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                            {col.tracks.map((track) => {
                              const songObj = toPlayableSong(track);
                              const playing = isCurrentPlaying(track.id);
                              return (
                                <div
                                  key={track.id}
                                  onClick={() => handleCardPlay(songObj, colPlaylist)}
                                  className={`group relative flex items-center justify-between gap-2.5 p-2 rounded-xl transition-all cursor-pointer ${
                                    playing
                                      ? 'bg-amber-500/12 dark:bg-amber-400/12'
                                      : 'bg-paper/60 dark:bg-night-deep/60 hover:bg-paper dark:hover:bg-night-elevated'
                                  }`}
                                >
                                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                    <div className="relative w-9 h-9 rounded-lg bg-ink/[0.06] dark:bg-night-deep overflow-hidden flex items-center justify-center shrink-0">
                                      {track.artworkUrl ? (
                                        <img
                                          src={track.artworkUrl}
                                          alt=""
                                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                          onError={(e) => {
                                            (e.currentTarget as HTMLElement).style.display = 'none';
                                          }}
                                        />
                                      ) : (
                                        <Music className="w-4 h-4 text-ink-muted/65 dark:text-parchment/60" />
                                      )}
                                      <div
                                        className={`absolute inset-0 flex items-center justify-center bg-black/35 transition-opacity ${
                                          playing
                                            ? 'opacity-100'
                                            : 'opacity-0 group-hover:opacity-100'
                                        }`}
                                      >
                                        {playing ? (
                                          <Pause className="w-3.5 h-3.5 text-white fill-current" />
                                        ) : (
                                          <Play className="w-3.5 h-3.5 text-white fill-current ml-0.5" />
                                        )}
                                      </div>
                                    </div>

                                    <div className="min-w-0 flex-1">
                                      <p
                                        className={`text-xs font-semibold truncate ${
                                          playing
                                            ? 'text-amber-800 dark:text-amber-200'
                                            : 'text-pine-night dark:text-paper'
                                        }`}
                                      >
                                        {track.title}
                                      </p>
                                      <p className="text-[11px] text-ink-muted dark:text-parchment/70 truncate">
                                        {track.artist}
                                      </p>
                                    </div>
                                  </div>

                                  <div
                                    className="flex items-center gap-1 shrink-0"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    {(playing || (activePlayingSongId === track.id && isLooping)) && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          triggerHapticFeedback(10);
                                          onToggleLoop?.(track.id);
                                        }}
                                        aria-pressed={activePlayingSongId === track.id && isLooping}
                                        aria-label={
                                          activePlayingSongId === track.id && isLooping
                                            ? 'Вимкнути зациклення'
                                            : 'Зациклити пісню'
                                        }
                                        title={
                                          activePlayingSongId === track.id && isLooping
                                            ? 'Зациклення увімкнено'
                                            : 'Зациклити'
                                        }
                                        className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all cursor-pointer ${
                                          activePlayingSongId === track.id && isLooping
                                            ? 'text-amber-700 dark:text-amber-300 bg-amber-500/15 dark:bg-amber-400/20'
                                            : 'text-ink-muted dark:text-parchment/70 hover:text-amber-700 dark:hover:text-amber-200 hover:bg-ink/[0.06] dark:hover:bg-white/10'
                                        }`}
                                      >
                                        {activePlayingSongId === track.id && isLooping ? (
                                          <Repeat1 className="w-3.5 h-3.5" />
                                        ) : (
                                          <Repeat className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                    )}

                                    {track.catalogSongId && (
                                      <button
                                        type="button"
                                        onClick={(e) =>
                                          void handleLikeToggle(
                                            track.catalogSongId!,
                                            Boolean(track.likedByMe),
                                            track.likesCount ?? 0,
                                            { ...songObj, id: track.catalogSongId! },
                                            e
                                          )
                                        }
                                        aria-label={
                                          track.likedByMe ? 'Прибрати вподобайку' : 'Вподобати'
                                        }
                                        title={track.likedByMe ? 'Вподобано' : 'Вподобати'}
                                        className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all cursor-pointer ${
                                          track.likedByMe
                                            ? 'text-rose-500 bg-rose-500/10 hover:bg-rose-500/20'
                                            : 'text-ink-muted dark:text-parchment/70 hover:text-rose-500 hover:bg-ink/[0.06] dark:hover:bg-white/10'
                                        }`}
                                      >
                                        <Heart
                                          className={`w-3.5 h-3.5 ${
                                            track.likedByMe ? 'fill-current' : ''
                                          }`}
                                        />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : showEmptyAllOrLiked ? (
            <div className="py-14 text-center space-y-2">
              <Music className="w-8 h-8 mx-auto text-ink-muted/50 dark:text-parchment/40 stroke-[1.5]" />
              <p className="text-sm font-semibold text-pine-night dark:text-cream">
                {activeTab === 'liked' ? 'У вас немає вподобаних пісень' : 'Пісень поки немає'}
              </p>
              {activeTab === 'liked' && (
                <p className="text-xs text-ink-muted dark:text-parchment/70 max-w-xs mx-auto">
                  Натисніть на серденько біля будь-якої пісні, щоб зберегти її тут.
                </p>
              )}
            </div>
          ) : displayedSongs.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {displayedSongs.map((song) => {
                const playing = isCurrentPlaying(song.id);
                return (
                  <div
                    key={song.id}
                    onClick={() => handleCardPlay(song)}
                    className={`group relative flex items-center justify-between gap-3 p-2.5 rounded-xl transition-all cursor-pointer ${
                      playing
                        ? 'bg-amber-500/10 dark:bg-amber-400/12'
                        : 'bg-transparent hover:bg-ink/[0.04] dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="relative w-10 h-10 rounded-xl bg-ink/[0.06] dark:bg-night-deep overflow-hidden flex items-center justify-center shrink-0">
                        {song.artworkUrl ? (
                          <img
                            src={song.artworkUrl}
                            alt=""
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                            onError={(e) => {
                              (e.currentTarget as HTMLElement).style.display = 'none';
                            }}
                          />
                        ) : (
                          <Music className="w-4 h-4 text-ink-muted/65 dark:text-parchment/60" />
                        )}
                        <div
                          className={`absolute inset-0 flex items-center justify-center bg-black/35 transition-opacity ${
                            playing ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                          }`}
                        >
                          {playing ? (
                            <Pause className="w-4 h-4 text-white fill-current" />
                          ) : (
                            <Play className="w-4 h-4 text-white fill-current ml-0.5" />
                          )}
                        </div>
                      </div>

                      <div className="min-w-0 flex-1">
                        <p
                          className={`text-xs sm:text-[13px] font-semibold truncate ${
                            playing
                              ? 'text-amber-800 dark:text-amber-200'
                              : 'text-pine-night dark:text-paper'
                          }`}
                        >
                          {song.title}
                        </p>
                        <p className="text-[11px] text-ink-muted dark:text-parchment/70 truncate">
                          {song.artist}
                        </p>
                      </div>
                    </div>

                    <div
                      className="flex items-center gap-1 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {(playing || (activePlayingSongId === song.id && isLooping)) && (
                        <button
                          type="button"
                          onClick={() => {
                            triggerHapticFeedback(10);
                            onToggleLoop?.(song.id);
                          }}
                          aria-pressed={activePlayingSongId === song.id && isLooping}
                          aria-label={
                            activePlayingSongId === song.id && isLooping
                              ? 'Вимкнути зациклення'
                              : 'Зациклити пісню'
                          }
                          title={
                            activePlayingSongId === song.id && isLooping
                              ? 'Зациклення увімкнено'
                              : 'Зациклити'
                          }
                          className={`w-8 h-8 rounded-xl flex items-center justify-center transition-all cursor-pointer ${
                            activePlayingSongId === song.id && isLooping
                              ? 'text-amber-700 dark:text-amber-300 bg-amber-500/15 dark:bg-amber-400/20'
                              : 'text-ink-muted dark:text-parchment/70 hover:text-amber-700 dark:hover:text-amber-200 hover:bg-ink/[0.06] dark:hover:bg-white/10'
                          }`}
                        >
                          {activePlayingSongId === song.id && isLooping ? (
                            <Repeat1 className="w-4 h-4" />
                          ) : (
                            <Repeat className="w-4 h-4" />
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={(e) =>
                          void handleLikeToggle(
                            song.id,
                            Boolean(song.likedByMe),
                            song.likesCount,
                            song,
                            e
                          )
                        }
                        aria-label={song.likedByMe ? 'Прибрати вподобайку' : 'Вподобати'}
                        title={song.likedByMe ? 'Вподобано' : 'Вподобати'}
                        className={`w-8 h-8 rounded-xl flex items-center justify-center transition-all cursor-pointer ${
                          song.likedByMe
                            ? 'text-rose-500 bg-rose-500/10 hover:bg-rose-500/20'
                            : 'text-ink-muted dark:text-parchment/70 hover:text-rose-500 hover:bg-ink/[0.06] dark:hover:bg-white/10'
                        }`}
                      >
                        <Heart className={`w-4 h-4 ${song.likedByMe ? 'fill-current' : ''}`} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {/* Load more pagination button for 'all' tab */}
          {activeTab === 'all' && nextCursor && (
            <div className="pt-2 pb-1 text-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void fetchSongsData(nextCursor, false)}
                className="px-4 py-2 rounded-xl bg-ink/[0.06] dark:bg-white/[0.08] hover:bg-ink/[0.12] dark:hover:bg-white/15 text-xs font-semibold text-pine-night dark:text-paper transition-colors cursor-pointer disabled:opacity-50"
              >
                {loadingMore ? 'Завантаження...' : 'Завантажити ще'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Photo Lightbox */}
      {lightbox &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onClick={() => setLightbox(null)}
            className="fixed inset-0 z-[100] bg-black/90 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <button
              type="button"
              onClick={() => setLightbox(null)}
              aria-label="Закрити перегляд фото"
              className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            {lightbox.photos.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLightbox((prev) =>
                      prev
                        ? {
                            ...prev,
                            index: (prev.index - 1 + prev.photos.length) % prev.photos.length,
                          }
                        : null
                    );
                  }}
                  aria-label="Попереднє фото"
                  className="absolute left-3 sm:left-6 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLightbox((prev) =>
                      prev
                        ? {
                            ...prev,
                            index: (prev.index + 1) % prev.photos.length,
                          }
                        : null
                    );
                  }}
                  aria-label="Наступне фото"
                  className="absolute right-3 sm:right-6 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </>
            )}

            <img
              src={lightbox.photos[lightbox.index]}
              alt=""
              onClick={(e) => e.stopPropagation()}
              className="max-w-full max-h-[88vh] object-contain rounded-xl shadow-2xl"
            />
          </div>,
          document.body
        )}
    </div>
  );
});
