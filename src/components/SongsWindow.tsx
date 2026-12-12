import {
  memo,
  useCallback,
  useEffect,
  useMemo,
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
  ExternalLink,
  Filter,
  Heart,
  ImagePlus,
  Loader2,
  Maximize2,
  Music,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Repeat1,
  RotateCcw,
  Send,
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
  SongSubmission,
} from '../types.ts';
import { useAuthStore } from '../store/useAuthStore.ts';
import { useUiStore, type SongsWindowTab } from '../store/useUiStore.ts';
import { fetchJsonWithRetry } from '../utils/safeFetchJson.ts';
import { readImageAsOptimizedDataUrl } from '../utils/imageUpload.ts';
import { preserveFormattedText } from '../utils/textFormatting.ts';
import { triggerHapticFeedback } from '../utils/haptics.ts';
import {
  canonicalSongClientUrl,
  dispatchSongLikeChanged,
  invalidateSongsCache,
  SONG_LIKE_CHANGED_EVENT,
  SONGS_CACHE_INVALIDATED_EVENT,
  songMatchesIdentity,
  songsCache,
  type SongLikeChangedDetail,
} from '../utils/songsCache.ts';

interface SongsWindowProps {
  variant?: 'inline' | 'section';
  onOpenAuthModal: () => void;
  onExpand?: () => void;
  onCollapse?: () => void;
  isAdmin?: boolean;
  getAdminToken?: () => Promise<string | null>;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  activePlayingSongId?: string | null;
  isPlaying?: boolean;
  isLooping?: boolean;
  onPlaySong?: (song: Song, playlist: Song[]) => void;
  onPause?: () => void;
  onToggleLoop?: (songId?: string) => void;
}

const canonicalClientUrl = canonicalSongClientUrl;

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

export { invalidateSongsCache };


export const SongsWindow = memo(function SongsWindow({
  variant = 'inline',
  onOpenAuthModal,
  onExpand,
  onCollapse,
  isAdmin = false,
  getAdminToken,
  getGuestToken,
  activePlayingSongId,
  isPlaying = false,
  isLooping = false,
  onPlaySong,
  onPause,
  onToggleLoop,
}: SongsWindowProps) {
  const isSection = variant === 'section';
  const guestUser = useAuthStore((s) => s.guestUser);
  const cacheUidKey = guestUser?.uid || 'anon';
  const minimized = useUiStore((s) => s.homeSongsMinimized);
  const toggleHomeSongsMinimized = useUiStore((s) => s.toggleHomeSongsMinimized);
  const activeTab = useUiStore((s) => s.songsWindowTab);
  const setActiveTab = useUiStore((s) => s.setSongsWindowTab);
  const sortMode = useUiStore((s) => s.songsSortMode);
  const setSortMode = useUiStore((s) => s.setSongsSortMode);
  const songsFocusTarget = useUiStore((s) => s.songsFocusTarget);
  const setSongsFocusTarget = useUiStore((s) => s.setSongsFocusTarget);
  const [highlightedSongKey, setHighlightedSongKey] = useState<string | null>(null);
  const focusPagingAttemptRef = useRef<{ nonce: number; count: number }>({ nonce: 0, count: 0 });

  const initialAllKey = `${cacheUidKey}:${sortMode}`;
  const initialCachedAll = songsCache.all[initialAllKey];
  const initialCachedLiked = songsCache.liked[cacheUidKey];
  const initialCachedCollections = songsCache.collections[cacheUidKey];
  const initialCachedSubmissions = songsCache.submissions[cacheUidKey];

  const [songs, setSongs] = useState<Song[]>(() => initialCachedAll?.songs ?? []);
  const [likedSongs, setLikedSongs] = useState<Song[]>(() => initialCachedLiked ?? []);
  const [collections, setCollections] = useState<SongCollection[]>(
    () => initialCachedCollections ?? []
  );
  const [mySubmissions, setMySubmissions] = useState<SongSubmission[]>(
    () => initialCachedSubmissions ?? []
  );

  const [loading, setLoading] = useState<boolean>(() => {
    if (activeTab === 'all') return !initialCachedAll;
    if (activeTab === 'liked') return Boolean(guestUser) && !initialCachedLiked;
    if (activeTab === 'propose') return Boolean(guestUser) && !initialCachedSubmissions;
    return !initialCachedCollections;
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(
    () => (activeTab === 'all' ? initialCachedAll?.nextCursor ?? null : null)
  );
  const [error, setError] = useState<string | null>(null);
  const [loadedTabs, setLoadedTabs] = useState<Record<SongsWindowTab, boolean>>(() => ({
    all: Boolean(initialCachedAll),
    liked: Boolean(initialCachedLiked),
    collections: Boolean(initialCachedCollections),
    propose: Boolean(initialCachedSubmissions),
  }));
  const [preservedMinHeight, setPreservedMinHeight] = useState<number | undefined>(undefined);

  // User song proposal form state
  const [proposeUrl, setProposeUrl] = useState('');
  const [proposeNote, setProposeNote] = useState('');
  const [resolvingProposal, setResolvingProposal] = useState(false);
  const [proposalResolveResult, setProposalResolveResult] = useState<
    (SongsResolveResponse & { duplicateUrls?: string[] }) | null
  >(null);
  const [selectedProposalIds, setSelectedProposalIds] = useState<Set<string>>(new Set());
  const [submittingProposal, setSubmittingProposal] = useState(false);
  const [proposalMessage, setProposalMessage] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [deletingSubmissionId, setDeletingSubmissionId] = useState<string | null>(null);
  const [clearingRejectedSubs, setClearingRejectedSubs] = useState(false);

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
    const candidate =
      songs[0]?.embedTargetUrl ||
      songs[0]?.soundcloudUrl ||
      likedSongs[0]?.embedTargetUrl ||
      likedSongs[0]?.soundcloudUrl ||
      collections[0]?.tracks?.[0]?.embedTargetUrl ||
      collections[0]?.tracks?.[0]?.soundcloudUrl ||
      null;
    if (candidate && !useUiStore.getState().prewarmSongUrl) {
      useUiStore.getState().setPrewarmSongUrl(candidate);
    }
  }, [songs, likedSongs, collections]);

  const buildAuthHeaders = useCallback(
    async (includeContentType = false, forceRefresh = false): Promise<Record<string, string>> => {
      let token: string | null = null;
      if (getGuestToken) {
        try {
          token = await getGuestToken(forceRefresh);
        } catch {
          token = null;
        }
      }
      if (!token) {
        token = useAuthStore.getState().guestSessionToken;
      }
      return {
        'X-Requested-With': 'XMLHttpRequest',
        ...(includeContentType ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      };
    },
    [getGuestToken]
  );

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

  const handleExpandSection = useCallback(() => {
    triggerHapticFeedback(10);
    onExpand?.();
  }, [onExpand]);

  const handleCollapseSection = useCallback(() => {
    triggerHapticFeedback(10);
    onCollapse?.();
  }, [onCollapse]);

  const handleSelectTab = useCallback(
    (nextTab: SongsWindowTab) => {
      if (nextTab === activeTab) return;
      if (nextTab === 'liked' && !guestUser) {
        onOpenAuthModal();
        return;
      }
      const currentHeight = !isSection ? (listContainerRef.current?.offsetHeight ?? 0) : 0;
      if (currentHeight > 0 && !loadedTabs[nextTab]) {
        setPreservedMinHeight(currentHeight);
      }
      setFilterMenuOpen(false);
      setError(null);
      setActiveTab(nextTab);
    },
    [activeTab, guestUser, isSection, onOpenAuthModal, loadedTabs, setActiveTab]
  );

  const authSessionChecked = useAuthStore((s) => s.authSessionChecked);

  useEffect(() => {
    if (authSessionChecked && !guestUser && activeTab === 'liked') {
      setActiveTab('all');
    }
  }, [authSessionChecked, activeTab, guestUser, setActiveTab]);

  const fetchSongsData = useCallback(
    async (cursorParam?: string, reset = false) => {
      const allKey = `${cacheUidKey}:${sortMode}`;
      const hasCachedForTab =
        (activeTab === 'all' && Boolean(songsCache.all[allKey])) ||
        (activeTab === 'liked' && Boolean(songsCache.liked[cacheUidKey])) ||
        (activeTab === 'collections' && Boolean(songsCache.collections[cacheUidKey])) ||
        (activeTab === 'propose' && Boolean(songsCache.submissions[cacheUidKey]));

      if (reset) {
        if (activeTab === 'all' && songsCache.all[allKey]) {
          setSongs(songsCache.all[allKey].songs);
          setNextCursor(songsCache.all[allKey].nextCursor);
        } else if (activeTab === 'liked' && songsCache.liked[cacheUidKey]) {
          setLikedSongs(songsCache.liked[cacheUidKey]);
          setNextCursor(null);
        } else if (activeTab === 'collections' && songsCache.collections[cacheUidKey]) {
          setCollections(songsCache.collections[cacheUidKey]);
          setNextCursor(null);
        } else if (activeTab === 'propose' && songsCache.submissions[cacheUidKey]) {
          setMySubmissions(songsCache.submissions[cacheUidKey]);
          setNextCursor(null);
        }
        setLoading(activeTab === 'propose' ? Boolean(guestUser) && !hasCachedForTab : !hasCachedForTab);
        setError(null);
      } else {
        setLoadingMore(true);
      }

      let keepLoadingUntilAuthResolved = false;
      try {
        const authHeaders = await buildAuthHeaders(false, false);

        if (activeTab === 'all') {
          const queryParams = new URLSearchParams();
          queryParams.set('sort', sortMode);
          queryParams.set('limit', '50');
          if (cursorParam) queryParams.set('cursor', cursorParam);

          const res = await fetchJsonWithRetry<{
            songs: Song[];
            nextCursor: string | null;
            totalCount: number;
          }>(`/api/songs?${queryParams.toString()}`, {
            headers: authHeaders,
            credentials: 'include',
          });

          if (!res.ok) {
            throw new Error('Failed to load songs');
          }

          const data = res.data;
          const fetchedSongs = data?.songs || [];
          const fetchedCursor = data?.nextCursor ?? null;
          if (reset) {
            setSongs(fetchedSongs);
            songsCache.all[allKey] = { songs: fetchedSongs, nextCursor: fetchedCursor };
          } else {
            setSongs((prev) => {
              const seen = new Set(prev.map((s) => s.id));
              const appended = fetchedSongs.filter((s) => !seen.has(s.id));
              const merged = [...prev, ...appended];
              songsCache.all[allKey] = { songs: merged, nextCursor: fetchedCursor };
              return merged;
            });
          }
          setNextCursor(fetchedCursor);
          setLoadedTabs((prev) => (prev.all ? prev : { ...prev, all: true }));
        } else if (activeTab === 'liked') {
          if (!guestUser) {
            if (!authSessionChecked) {
              keepLoadingUntilAuthResolved = true;
              return;
            }
            setLikedSongs([]);
            setNextCursor(null);
            setLoadedTabs((prev) => (prev.liked ? prev : { ...prev, liked: true }));
            return;
          }
          let res = await fetchJsonWithRetry<{
            songs: Song[];
            nextCursor: string | null;
            totalCount: number;
          }>('/api/songs/liked?limit=50', {
            headers: authHeaders,
            credentials: 'include',
          });

          if (res.status === 401 && getGuestToken) {
            const refreshedHeaders = await buildAuthHeaders(false, true);
            res = await fetchJsonWithRetry<{
              songs: Song[];
              nextCursor: string | null;
              totalCount: number;
            }>('/api/songs/liked?limit=50', {
              headers: refreshedHeaders,
              credentials: 'include',
            });
          }

          if (!res.ok) {
            throw new Error('Failed to load liked songs');
          }

          const fetchedLiked = res.data?.songs || [];
          setLikedSongs(fetchedLiked);
          songsCache.liked[cacheUidKey] = fetchedLiked;
          setNextCursor(null);
          setLoadedTabs((prev) => (prev.liked ? prev : { ...prev, liked: true }));
        } else if (activeTab === 'propose') {
          if (!guestUser) {
            if (!authSessionChecked) {
              keepLoadingUntilAuthResolved = true;
              return;
            }
            setMySubmissions([]);
            setNextCursor(null);
            setLoadedTabs((prev) => (prev.propose ? prev : { ...prev, propose: true }));
            return;
          }
          let res = await fetchJsonWithRetry<{ submissions: SongSubmission[] }>(
            '/api/songs/my-submissions',
            {
              headers: authHeaders,
              credentials: 'include',
            }
          );
          if (res.status === 401 && getGuestToken) {
            const refreshedHeaders = await buildAuthHeaders(false, true);
            res = await fetchJsonWithRetry<{ submissions: SongSubmission[] }>(
              '/api/songs/my-submissions',
              {
                headers: refreshedHeaders,
                credentials: 'include',
              }
            );
          }
          if (!res.ok) {
            throw new Error('Failed to load song submissions');
          }
          const fetchedSubs = Array.isArray(res.data?.submissions) ? res.data.submissions : [];
          setMySubmissions(fetchedSubs);
          songsCache.submissions[cacheUidKey] = fetchedSubs;
          setNextCursor(null);
          setLoadedTabs((prev) => (prev.propose ? prev : { ...prev, propose: true }));
        } else {
          const res = await fetchJsonWithRetry<SongCollectionsListResponse>(
            '/api/songs/collections',
            {
              headers: authHeaders,
              credentials: 'include',
            }
          );
          if (!res.ok) {
            throw new Error('Failed to load song collections');
          }
          const fetchedCollections = Array.isArray(res.data?.collections)
            ? res.data.collections
            : [];
          setCollections(fetchedCollections);
          songsCache.collections[cacheUidKey] = fetchedCollections;
          setNextCursor(null);
          setLoadedTabs((prev) => (prev.collections ? prev : { ...prev, collections: true }));
        }
      } catch {
        if (!hasCachedForTab) {
          setError('Не вдалося завантажити пісні. Перевірте зʼєднання або оновіть сторінку.');
        }
      } finally {
        if (!keepLoadingUntilAuthResolved) {
          setLoading(false);
        }
        setLoadingMore(false);
        setPreservedMinHeight(undefined);
      }
    },
    [activeTab, authSessionChecked, buildAuthHeaders, cacheUidKey, getGuestToken, guestUser, sortMode]
  );

  useEffect(() => {
    void fetchSongsData(undefined, true);
  }, [fetchSongsData]);

  useEffect(() => {
    const handleExternalInvalidate = () => {
      songsCache.all = {};
      songsCache.liked = {};
      songsCache.collections = {};
      songsCache.submissions = {};
      void fetchSongsData(undefined, true);
    };
    const handleExternalSongLike = (event: Event) => {
      const detail = (event as CustomEvent<SongLikeChangedDetail>).detail;
      if (!detail || detail.source !== 'player') return;
      const target = {
        songId: detail.songId,
        resolvedSongId: detail.resolvedSongId,
        soundcloudUrl: detail.soundcloudUrl,
      };
      setSongs((prev) =>
        prev.map((item) =>
          songMatchesIdentity(item, target)
            ? {
                ...item,
                likedByMe: detail.liked,
                ...(typeof detail.likesCount === 'number'
                  ? { likesCount: detail.likesCount }
                  : {}),
              }
            : item
        )
      );
      setCollections((prev) =>
        prev.map((col) => ({
          ...col,
          tracks: col.tracks.map((tr) =>
            songMatchesIdentity(tr, target)
              ? {
                  ...tr,
                  ...(detail.resolvedSongId ? { catalogSongId: detail.resolvedSongId } : {}),
                  likedByMe: detail.liked,
                  ...(typeof detail.likesCount === 'number'
                    ? { likesCount: detail.likesCount }
                    : {}),
                }
              : tr
          ),
        }))
      );
      setLikedSongs((prev) => {
        if (detail.liked) {
          const exists = prev.some((item) => songMatchesIdentity(item, target));
          if (exists) {
            return prev.map((item) =>
              songMatchesIdentity(item, target)
                ? {
                    ...item,
                    ...(detail.resolvedSongId ? { id: detail.resolvedSongId } : {}),
                    likedByMe: true,
                    ...(typeof detail.likesCount === 'number'
                      ? { likesCount: detail.likesCount }
                      : {}),
                  }
                : item
            );
          }
          if (detail.songSnapshot) {
            return [
              {
                ...detail.songSnapshot,
                ...(detail.resolvedSongId ? { id: detail.resolvedSongId } : {}),
                likedByMe: true,
                ...(typeof detail.likesCount === 'number'
                  ? { likesCount: detail.likesCount }
                  : {}),
              },
              ...prev,
            ];
          }
          return prev;
        }
        return prev.filter((item) => !songMatchesIdentity(item, target));
      });
    };
    window.addEventListener(SONGS_CACHE_INVALIDATED_EVENT, handleExternalInvalidate);
    window.addEventListener(SONG_LIKE_CHANGED_EVENT, handleExternalSongLike);
    return () => {
      window.removeEventListener(SONGS_CACHE_INVALIDATED_EVENT, handleExternalInvalidate);
      window.removeEventListener(SONG_LIKE_CHANGED_EVENT, handleExternalSongLike);
    };
  }, [fetchSongsData]);

  const displayedSongs = activeTab === 'all' ? songs : likedSongs;
  const collectionsPlaylistEntries = useMemo(
    () =>
      collections.map((col) => ({
        collectionId: col.id,
        tracks: col.tracks.map(toPlayableSong),
      })),
    [collections]
  );
  const allCollectionsPlaylist = useMemo(
    () => collectionsPlaylistEntries.flatMap((entry) => entry.tracks),
    [collectionsPlaylistEntries]
  );

  useEffect(() => {
    if (!highlightedSongKey) return;
    const timer = window.setTimeout(() => {
      setHighlightedSongKey(null);
    }, 2800);
    return () => window.clearTimeout(timer);
  }, [highlightedSongKey]);

  useEffect(() => {
    if (!songsFocusTarget) return;

    const desiredTab: SongsWindowTab =
      songsFocusTarget.collectionId || songsFocusTarget.tab === 'collections'
        ? 'collections'
        : 'all';

    if (activeTab !== desiredTab && focusPagingAttemptRef.current.nonce !== songsFocusTarget.nonce) {
      focusPagingAttemptRef.current = { nonce: songsFocusTarget.nonce, count: 0 };
      setActiveTab(desiredTab);
      return;
    }

    if (loading || !loadedTabs[activeTab]) return;

    const targetIdentity = {
      songId: songsFocusTarget.songId,
      soundcloudUrl: songsFocusTarget.soundcloudUrl,
    };

    const container = listContainerRef.current;
    if (container) {
      const elements = Array.from(
        container.querySelectorAll<HTMLElement>('[data-song-id]')
      );
      const targetCanonUrl = canonicalSongClientUrl(songsFocusTarget.soundcloudUrl);
      const matchedEl = elements.find((el) => {
        const elId = el.dataset.songId || '';
        const elCatalogId = el.dataset.catalogSongId || '';
        const elUrl = canonicalSongClientUrl(el.dataset.songUrl || '');
        if (elId && elId === songsFocusTarget.songId) return true;
        if (elCatalogId && elCatalogId === songsFocusTarget.songId) return true;
        if (targetCanonUrl && elUrl && elUrl === targetCanonUrl) return true;
        return false;
      });

      if (matchedEl) {
        matchedEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setHighlightedSongKey(
          matchedEl.dataset.songId ||
            matchedEl.dataset.catalogSongId ||
            songsFocusTarget.songId
        );
        setSongsFocusTarget(null);
        return;
      }
    }

    if (activeTab === 'all') {
      const matchedInSongs = songs.some((s) => songMatchesIdentity(s, targetIdentity));
      if (!matchedInSongs && nextCursor && !loadingMore) {
        if (focusPagingAttemptRef.current.nonce !== songsFocusTarget.nonce) {
          focusPagingAttemptRef.current = { nonce: songsFocusTarget.nonce, count: 0 };
        }
        if (focusPagingAttemptRef.current.count < 8) {
          focusPagingAttemptRef.current.count += 1;
          void fetchSongsData(nextCursor, false);
          return;
        }
      }
      // If not found in 'all', fall back to 'collections' once
      if (!matchedInSongs) {
        focusPagingAttemptRef.current = { nonce: songsFocusTarget.nonce, count: 99 };
        setActiveTab('collections');
        return;
      }
    }

    setSongsFocusTarget(null);
  }, [
    activeTab,
    collections,
    fetchSongsData,
    loadedTabs,
    loading,
    loadingMore,
    nextCursor,
    setActiveTab,
    setSongsFocusTarget,
    songs,
    songsFocusTarget,
  ]);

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
      const canonicalTarget = canonicalClientUrl(songSnapshot?.soundcloudUrl);

      const updateList = (list: Song[]) =>
        list.map((item) =>
          item.id === targetSongId
            ? { ...item, likedByMe: nextLiked, likesCount: nextCount }
            : item
        );

      const updateCollectionsLikes = (
        list: SongCollection[],
        likedVal: boolean,
        countVal: number
      ) =>
        list.map((col) => ({
          ...col,
          tracks: col.tracks.map((tr) =>
            tr.catalogSongId === targetSongId ||
            (canonicalTarget && canonicalClientUrl(tr.soundcloudUrl) === canonicalTarget)
              ? { ...tr, likedByMe: likedVal, likesCount: countVal }
              : tr
          ),
        }));

      const syncAllSnapshots = (updater: (list: Song[]) => Song[]) => {
        for (const key of Object.keys(songsCache.all)) {
          const entry = songsCache.all[key];
          if (entry) {
            songsCache.all[key] = { ...entry, songs: updater(entry.songs) };
          }
        }
      };

      setSongs((prev) => {
        const next = updateList(prev);
        syncAllSnapshots(updateList);
        return next;
      });
      setLikedSongs((prev) => {
        const hasEntry = prev.some((s) => s.id === targetSongId);
        const updated = updateList(prev);
        const next = nextLiked
          ? hasEntry || !songSnapshot
            ? updated
            : [{ ...songSnapshot, likedByMe: true, likesCount: nextCount }, ...updated]
          : updated.filter((s) => s.id !== targetSongId);
        songsCache.liked[cacheUidKey] = next;
        return next;
      });
      setCollections((prev) => {
        const next = updateCollectionsLikes(prev, nextLiked, nextCount);
        songsCache.collections[cacheUidKey] = next;
        return next;
      });
      dispatchSongLikeChanged({
        source: 'window',
        songId: targetSongId,
        soundcloudUrl: songSnapshot?.soundcloudUrl,
        liked: nextLiked,
        likesCount: nextCount,
        songSnapshot,
      });

      try {
        const method = nextLiked ? 'PUT' : 'DELETE';
        const url = `/api/songs/${encodeURIComponent(targetSongId)}/like`;
        let res = await fetch(url, {
          method,
          headers: await buildAuthHeaders(true, false),
          credentials: 'include',
        });
        if (res.status === 401 && getGuestToken) {
          res = await fetch(url, {
            method,
            headers: await buildAuthHeaders(true, true),
            credentials: 'include',
          });
        }
        if (!res.ok) {
          throw new Error('Failed to update like');
        }
        const data = (await res.json()) as { songId?: string; likesCount?: number };
        if (typeof data.likesCount === 'number') {
          const syncCount = data.likesCount;
          const syncList = (list: Song[]) =>
            list.map((item) =>
              item.id === targetSongId ? { ...item, likesCount: syncCount } : item
            );
          setSongs(syncList);
          syncAllSnapshots(syncList);
          setLikedSongs((prev) => {
            const next = syncList(prev);
            songsCache.liked[cacheUidKey] = next;
            return next;
          });
          setCollections((prev) => {
            const next = updateCollectionsLikes(prev, nextLiked, syncCount);
            songsCache.collections[cacheUidKey] = next;
            return next;
          });
          dispatchSongLikeChanged({
            source: 'window',
            songId: targetSongId,
            ...(data.songId ? { resolvedSongId: data.songId } : {}),
            soundcloudUrl: songSnapshot?.soundcloudUrl,
            liked: nextLiked,
            likesCount: syncCount,
            songSnapshot,
          });
        }
      } catch {
        const rollbackList = (list: Song[]) =>
          list.map((item) =>
            item.id === targetSongId
              ? { ...item, likedByMe: currentlyLiked, likesCount: currentLikesCount }
              : item
          );
        setSongs(rollbackList);
        syncAllSnapshots(rollbackList);
        setLikedSongs((prev) => {
          const restored = rollbackList(prev);
          const next = currentlyLiked
            ? prev.some((s) => s.id === targetSongId) || !songSnapshot
              ? restored
              : [{ ...songSnapshot, likedByMe: true, likesCount: currentLikesCount }, ...restored]
            : restored.filter((s) => s.id !== targetSongId);
          songsCache.liked[cacheUidKey] = next;
          return next;
        });
        setCollections((prev) => {
          const next = updateCollectionsLikes(prev, currentlyLiked, currentLikesCount);
          songsCache.collections[cacheUidKey] = next;
          return next;
        });
        dispatchSongLikeChanged({
          source: 'window',
          songId: targetSongId,
          soundcloudUrl: songSnapshot?.soundcloudUrl,
          liked: currentlyLiked,
          likesCount: currentLikesCount,
          songSnapshot,
        });
      } finally {
        setActionInProgressId(null);
      }
    },
    [guestUser, cacheUidKey, onOpenAuthModal, actionInProgressId, buildAuthHeaders, getGuestToken]
  );

  const handleCollectionTrackLikeToggle = useCallback(
    async (collectionId: string, track: SongCollectionTrack, e?: React.MouseEvent) => {
      e?.stopPropagation();
      if (!guestUser) {
        onOpenAuthModal();
        return;
      }
      const lockKey = `col:${collectionId}:${track.id}`;
      if (actionInProgressId === lockKey) return;
      setActionInProgressId(lockKey);
      triggerHapticFeedback(14);

      const currentlyLiked = Boolean(track.likedByMe);
      const currentLikesCount = track.likesCount ?? 0;
      const nextLiked = !currentlyLiked;
      const nextCount = Math.max(0, currentLikesCount + (nextLiked ? 1 : -1));
      const canonicalUrl = canonicalClientUrl(track.soundcloudUrl);

      const matchesTrack = (tr: SongCollectionTrack) =>
        tr.id === track.id ||
        (Boolean(track.catalogSongId) && tr.catalogSongId === track.catalogSongId) ||
        (Boolean(canonicalUrl) && canonicalClientUrl(tr.soundcloudUrl) === canonicalUrl);

      const matchesSong = (s: Song) =>
        (Boolean(track.catalogSongId) && s.id === track.catalogSongId) ||
        s.id === track.id ||
        (Boolean(canonicalUrl) && canonicalClientUrl(s.soundcloudUrl) === canonicalUrl);

      const prevSongs = songs;
      const prevLikedSongs = likedSongs;
      const prevCollections = collections;

      const optimisticCollections = collections.map((col) => ({
        ...col,
        tracks: col.tracks.map((tr) =>
          matchesTrack(tr) ? { ...tr, likedByMe: nextLiked, likesCount: nextCount } : tr
        ),
      }));
      setCollections(optimisticCollections);
      songsCache.collections[cacheUidKey] = optimisticCollections;

      const optimisticSongs = songs.map((s) =>
        matchesSong(s) ? { ...s, likedByMe: nextLiked, likesCount: nextCount } : s
      );
      setSongs(optimisticSongs);
      for (const key of Object.keys(songsCache.all)) {
        const entry = songsCache.all[key];
        if (entry) {
          songsCache.all[key] = {
            ...entry,
            songs: entry.songs.map((s) =>
              matchesSong(s) ? { ...s, likedByMe: nextLiked, likesCount: nextCount } : s
            ),
          };
        }
      }

      const syntheticLiked: Song = {
        ...toPlayableSong(track),
        id: track.catalogSongId || track.id,
        likedByMe: true,
        likesCount: nextCount,
      };
      const optimisticLiked = nextLiked
        ? likedSongs.some(matchesSong)
          ? likedSongs.map((s) =>
              matchesSong(s) ? { ...s, likedByMe: true, likesCount: nextCount } : s
            )
          : [syntheticLiked, ...likedSongs]
        : likedSongs.filter((s) => !matchesSong(s));
      setLikedSongs(optimisticLiked);
      songsCache.liked[cacheUidKey] = optimisticLiked;
      dispatchSongLikeChanged({
        source: 'window',
        songId: track.id,
        ...(track.catalogSongId ? { resolvedSongId: track.catalogSongId } : {}),
        soundcloudUrl: track.soundcloudUrl,
        liked: nextLiked,
        likesCount: nextCount,
        songSnapshot: syntheticLiked,
      });

      try {
        const method = nextLiked ? 'PUT' : 'DELETE';
        const url = `/api/songs/collections/${encodeURIComponent(
          collectionId
        )}/tracks/${encodeURIComponent(track.id)}/like`;
        let res = await fetch(url, {
          method,
          headers: await buildAuthHeaders(true, false),
          credentials: 'include',
        });
        if (res.status === 401 && getGuestToken) {
          res = await fetch(url, {
            method,
            headers: await buildAuthHeaders(true, true),
            credentials: 'include',
          });
        }
        if (!res.ok) {
          throw new Error('Failed to update collection track like');
        }
        const data = (await res.json()) as {
          songId?: string;
          catalogSongId?: string;
          likesCount?: number;
          song?: Song;
        };
        const resolvedCatalogSongId = data.catalogSongId || data.songId || track.catalogSongId;
        const resolvedCount = typeof data.likesCount === 'number' ? data.likesCount : nextCount;

        setCollections((prev) => {
          const synced = prev.map((col) => ({
            ...col,
            tracks: col.tracks.map((tr) =>
              matchesTrack(tr)
                ? {
                    ...tr,
                    ...(resolvedCatalogSongId ? { catalogSongId: resolvedCatalogSongId } : {}),
                    likedByMe: nextLiked,
                    likesCount: resolvedCount,
                  }
                : tr
            ),
          }));
          songsCache.collections[cacheUidKey] = synced;
          return synced;
        });

        if (nextLiked && data.song) {
          const likedEntry: Song = {
            ...data.song,
            likedByMe: true,
            likesCount: resolvedCount,
          };
          setLikedSongs((prev) => {
            const cleaned = prev.filter(
              (s) => !matchesSong(s) && s.id !== likedEntry.id
            );
            const next = [likedEntry, ...cleaned];
            songsCache.liked[cacheUidKey] = next;
            return next;
          });
          const existsInAll = songs.some(
            (s) => matchesSong(s) || s.id === likedEntry.id
          );
          if (existsInAll) {
            setSongs((prev) =>
              prev.map((s) =>
                matchesSong(s) || s.id === likedEntry.id
                  ? { ...likedEntry }
                  : s
              )
            );
            for (const key of Object.keys(songsCache.all)) {
              const entry = songsCache.all[key];
              if (entry) {
                songsCache.all[key] = {
                  ...entry,
                  songs: entry.songs.map((s) =>
                    matchesSong(s) || s.id === likedEntry.id ? { ...likedEntry } : s
                  ),
                };
              }
            }
          }
        } else {
          setSongs((prev) =>
            prev.map((s) =>
              matchesSong(s) || (resolvedCatalogSongId && s.id === resolvedCatalogSongId)
                ? { ...s, likedByMe: nextLiked, likesCount: resolvedCount }
                : s
            )
          );
          if (typeof data.likesCount === 'number' && nextLiked) {
            setLikedSongs((prev) => {
              const next = prev.map((s) =>
                matchesSong(s) || (resolvedCatalogSongId && s.id === resolvedCatalogSongId)
                  ? { ...s, likesCount: resolvedCount }
                  : s
              );
              songsCache.liked[cacheUidKey] = next;
              return next;
            });
          }
        }
        dispatchSongLikeChanged({
          source: 'window',
          songId: track.id,
          ...(resolvedCatalogSongId ? { resolvedSongId: resolvedCatalogSongId } : {}),
          soundcloudUrl: track.soundcloudUrl,
          liked: nextLiked,
          likesCount: resolvedCount,
          songSnapshot: data.song || syntheticLiked,
        });
      } catch {
        setCollections(prevCollections);
        songsCache.collections[cacheUidKey] = prevCollections;
        setSongs(prevSongs);
        for (const key of Object.keys(songsCache.all)) {
          const entry = songsCache.all[key];
          if (entry) {
            songsCache.all[key] = {
              ...entry,
              songs: entry.songs.map((s) => {
                const orig = prevSongs.find((p) => p.id === s.id);
                return orig || s;
              }),
            };
          }
        }
        setLikedSongs(prevLikedSongs);
        songsCache.liked[cacheUidKey] = prevLikedSongs;
        dispatchSongLikeChanged({
          source: 'window',
          songId: track.id,
          ...(track.catalogSongId ? { resolvedSongId: track.catalogSongId } : {}),
          soundcloudUrl: track.soundcloudUrl,
          liked: currentlyLiked,
          likesCount: currentLikesCount,
          songSnapshot: syntheticLiked,
        });
      } finally {
        setActionInProgressId(null);
      }
    },
    [
      actionInProgressId,
      buildAuthHeaders,
      cacheUidKey,
      collections,
      getGuestToken,
      guestUser,
      likedSongs,
      onOpenAuthModal,
      songs,
    ]
  );

  const isSongActive = useCallback(
    (songId: string, altSongId?: string | null) =>
      Boolean(
        activePlayingSongId &&
          (activePlayingSongId === songId || (altSongId && activePlayingSongId === altSongId))
      ),
    [activePlayingSongId]
  );

  const isCurrentPlaying = useCallback(
    (songId: string, altSongId?: string | null) => isPlaying && isSongActive(songId, altSongId),
    [isPlaying, isSongActive]
  );

  const handleCardPlay = useCallback(
    (song: Song, playlist?: Song[], altSongId?: string | null) => {
      triggerHapticFeedback(12);
      if (isCurrentPlaying(song.id, altSongId)) {
        onPause?.();
      } else {
        onPlaySong?.(song, playlist ?? displayedSongs);
      }
    },
    [isCurrentPlaying, onPause, onPlaySong, displayedSongs]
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
        songsCache.collections = { [cacheUidKey]: data.collections };
      } else {
        setCollections((prev) => {
          const next = isEdit
            ? prev.map((c) => (c.id === data.collection!.id ? data.collection! : c))
            : [data.collection!, ...prev];
          songsCache.collections = { [cacheUidKey]: next };
          return next;
        });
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
        songsCache.collections = { [cacheUidKey]: data.collections };
      } else {
        setCollections((prev) => {
          const next = prev.filter((c) => c.id !== collectionId);
          songsCache.collections = { [cacheUidKey]: next };
          return next;
        });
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

  const handleResolveProposal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guestUser) {
      onOpenAuthModal();
      return;
    }
    const cleanUrl = proposeUrl.trim();
    if (!cleanUrl || resolvingProposal) return;

    setResolvingProposal(true);
    setProposalResolveResult(null);
    setProposalMessage(null);
    triggerHapticFeedback(10);

    try {
      let res = await fetch('/api/songs/submissions/resolve', {
        method: 'POST',
        headers: await buildAuthHeaders(true, false),
        credentials: 'include',
        body: JSON.stringify({ url: cleanUrl }),
      });
      if (res.status === 401 && getGuestToken) {
        res = await fetch('/api/songs/submissions/resolve', {
          method: 'POST',
          headers: await buildAuthHeaders(true, true),
          credentials: 'include',
          body: JSON.stringify({ url: cleanUrl }),
        });
      }
      const data = (await res.json().catch(() => ({}))) as Partial<
        SongsResolveResponse & { duplicateUrls?: string[]; error?: string }
      >;
      if (!res.ok || !Array.isArray(data.tracks)) {
        setProposalMessage({
          type: 'err',
          text: data.error || 'Не вдалося розпізнати посилання SoundCloud.',
        });
        return;
      }

      const duplicateSet = new Set(
        (data.duplicateUrls || []).map((u) => canonicalClientUrl(u))
      );
      const selectableIds = new Set(
        data.tracks
          .filter((t) => !duplicateSet.has(canonicalClientUrl(t.soundcloudUrl)))
          .map((t) => t.id || t.soundcloudUrl)
      );
      setProposalResolveResult(data as SongsResolveResponse & { duplicateUrls?: string[] });
      setSelectedProposalIds(selectableIds);
    } catch {
      setProposalMessage({
        type: 'err',
        text: 'Помилка мережі під час перевірки посилання SoundCloud.',
      });
    } finally {
      setResolvingProposal(false);
    }
  };

  const handleToggleProposalTrack = (trackKey: string) => {
    setSelectedProposalIds((prev) => {
      const next = new Set(prev);
      if (next.has(trackKey)) next.delete(trackKey);
      else next.add(trackKey);
      return next;
    });
  };

  const handleSubmitProposal = async () => {
    if (!guestUser) {
      onOpenAuthModal();
      return;
    }
    if (submittingProposal || resolvingProposal) return;

    const cleanUrl = proposeUrl.trim();
    const tracksToSend = proposalResolveResult
      ? proposalResolveResult.tracks.filter((t) =>
          selectedProposalIds.has(t.id || t.soundcloudUrl)
        )
      : [];

    if (!proposalResolveResult && !cleanUrl) {
      setProposalMessage({
        type: 'err',
        text: 'Вставте посилання на трек або плейлист SoundCloud.',
      });
      return;
    }
    if (proposalResolveResult && tracksToSend.length === 0) {
      setProposalMessage({
        type: 'err',
        text: 'Оберіть хоча б одну нову пісню для пропозиції.',
      });
      return;
    }

    setSubmittingProposal(true);
    setProposalMessage(null);
    triggerHapticFeedback(14);

    try {
      const payload = proposalResolveResult
        ? {
            tracks: tracksToSend,
            ...(proposeNote.trim() ? { note: proposeNote.trim() } : {}),
          }
        : {
            url: cleanUrl,
            ...(proposeNote.trim() ? { note: proposeNote.trim() } : {}),
          };

      let res = await fetch('/api/songs/submissions', {
        method: 'POST',
        headers: await buildAuthHeaders(true, false),
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      if (res.status === 401 && getGuestToken) {
        res = await fetch('/api/songs/submissions', {
          method: 'POST',
          headers: await buildAuthHeaders(true, true),
          credentials: 'include',
          body: JSON.stringify(payload),
        });
      }
      const data = (await res.json().catch(() => ({}))) as {
        added?: number;
        skippedDuplicates?: number;
        submissions?: SongSubmission[];
        error?: string;
      };
      if (!res.ok) {
        setProposalMessage({
          type: 'err',
          text: data.error || 'Не вдалося надіслати пропозицію пісні.',
        });
        return;
      }

      const addedSubs = Array.isArray(data.submissions) ? data.submissions : [];
      setMySubmissions((prev) => {
        const next = [...addedSubs, ...prev];
        songsCache.submissions[cacheUidKey] = next;
        return next;
      });
      setProposeUrl('');
      setProposeNote('');
      setProposalResolveResult(null);
      setSelectedProposalIds(new Set());
      const addedCount = data.added ?? addedSubs.length;
      setProposalMessage({
        type: 'ok',
        text:
          addedCount === 1
            ? 'Пісню надіслано на розгляд автора!'
            : `Надіслано пісень на розгляд: ${addedCount}!`,
      });
    } catch {
      setProposalMessage({
        type: 'err',
        text: 'Помилка мережі під час надсилання пропозиції.',
      });
    } finally {
      setSubmittingProposal(false);
    }
  };

  const handleDeleteMySubmission = async (subId: string) => {
    if (!guestUser || deletingSubmissionId) return;
    setDeletingSubmissionId(subId);
    triggerHapticFeedback(10);
    try {
      let res = await fetch(`/api/songs/submissions/${encodeURIComponent(subId)}`, {
        method: 'DELETE',
        headers: await buildAuthHeaders(false, false),
        credentials: 'include',
      });
      if (res.status === 401 && getGuestToken) {
        res = await fetch(`/api/songs/submissions/${encodeURIComponent(subId)}`, {
          method: 'DELETE',
          headers: await buildAuthHeaders(false, true),
          credentials: 'include',
        });
      }
      if (!res.ok) return;
      setMySubmissions((prev) => {
        const next = prev.filter((s) => s.id !== subId);
        songsCache.submissions[cacheUidKey] = next;
        return next;
      });
    } catch {
      // Ignore transient delete error
    } finally {
      setDeletingSubmissionId(null);
    }
  };

  const handleClearRejectedSubmissions = async () => {
    if (!guestUser || clearingRejectedSubs) return;
    setClearingRejectedSubs(true);
    triggerHapticFeedback(10);
    try {
      let res = await fetch('/api/songs/my-submissions/rejected', {
        method: 'DELETE',
        headers: await buildAuthHeaders(false, false),
        credentials: 'include',
      });
      if (res.status === 401 && getGuestToken) {
        res = await fetch('/api/songs/my-submissions/rejected', {
          method: 'DELETE',
          headers: await buildAuthHeaders(false, true),
          credentials: 'include',
        });
      }
      if (!res.ok) return;
      setMySubmissions((prev) => {
        const next = prev.filter((s) => s.status !== 'rejected');
        songsCache.submissions[cacheUidKey] = next;
        return next;
      });
    } catch {
      // Ignore transient clear error
    } finally {
      setClearingRejectedSubs(false);
    }
  };

  if (!isSection && minimized) {
    return null;
  }

  const showEmptyAllOrLiked =
    (activeTab === 'all' || activeTab === 'liked') &&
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
      ((activeTab === 'all' || activeTab === 'liked') && displayedSongs.length === 0));

  const showLoadingSkeleton =
    loading &&
    ((activeTab === 'collections' && collections.length === 0) ||
      ((activeTab === 'all' || activeTab === 'liked') && displayedSongs.length === 0));

  const WrapperTag = isSection ? 'section' : 'div';

  return (
    <WrapperTag
      id={isSection ? 'songs' : undefined}
      className={
        isSection
          ? 'w-full flex flex-col'
          : 'relative z-10 w-full max-w-5xl mx-auto px-3 sm:px-6 mb-6 sm:mb-8 transition-all duration-300'
      }
    >
      {isSection && <h1 className="sr-only">Пісні</h1>}
      <div className="bg-transparent flex flex-col">
        {/* Header bar */}
        {isSection ? (
          <div className="px-1 sm:px-2 min-h-12 py-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-4">
            <div className="flex items-center gap-3 sm:gap-5 min-w-0 flex-wrap">
              <div
                role="tablist"
                aria-label="Розділи пісень"
                className="inline-flex items-center gap-3 sm:gap-4 min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'all'}
                  onClick={() => handleSelectTab('all')}
                  className={`px-0.5 py-1 text-xs whitespace-nowrap shrink-0 transition-colors cursor-pointer bg-transparent border-0 ${
                    activeTab === 'all'
                      ? 'text-pine-night dark:text-cream font-semibold'
                      : 'font-medium text-ink-muted/75 dark:text-parchment/60 hover:text-pine-night dark:hover:text-cream'
                  }`}
                >
                  Усі
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'liked'}
                  onClick={() => handleSelectTab('liked')}
                  className={`px-0.5 py-1 text-xs whitespace-nowrap shrink-0 transition-colors cursor-pointer bg-transparent border-0 ${
                    activeTab === 'liked'
                      ? 'text-pine-night dark:text-cream font-semibold'
                      : 'font-medium text-ink-muted/75 dark:text-parchment/60 hover:text-pine-night dark:hover:text-cream'
                  }`}
                >
                  Вподобано
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'collections'}
                  onClick={() => handleSelectTab('collections')}
                  className={`px-0.5 py-1 text-xs whitespace-nowrap shrink-0 transition-colors cursor-pointer bg-transparent border-0 ${
                    activeTab === 'collections'
                      ? 'text-pine-night dark:text-cream font-semibold'
                      : 'font-medium text-ink-muted/75 dark:text-parchment/60 hover:text-pine-night dark:hover:text-cream'
                  }`}
                >
                  Підбірки
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'propose'}
                  onClick={() => handleSelectTab('propose')}
                  className={`px-0.5 py-1 text-xs whitespace-nowrap shrink-0 transition-colors cursor-pointer bg-transparent border-0 ${
                    activeTab === 'propose'
                      ? 'text-pine-night dark:text-cream font-semibold'
                      : 'font-medium text-ink-muted/75 dark:text-parchment/60 hover:text-pine-night dark:hover:text-cream'
                  }`}
                >
                  Запропонувати
                </button>
              </div>
            </div>

            <div className="flex items-center gap-3 sm:gap-4 shrink-0 ml-auto">
              {activeTab === 'all' && (displayedSongs.length > 0 || !loading) && (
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
                    className={`relative w-8 h-8 flex items-center justify-center bg-transparent transition-colors cursor-pointer ${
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
                        className={`w-full px-2.5 py-2 text-left text-xs flex items-center justify-between gap-2 bg-transparent transition-colors cursor-pointer ${
                          sortMode === 'new'
                            ? 'text-pine-night dark:text-paper font-semibold'
                            : 'text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-paper'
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
                        className={`w-full px-2.5 py-2 text-left text-xs flex items-center justify-between gap-2 bg-transparent transition-colors cursor-pointer ${
                          sortMode === 'likes'
                            ? 'text-pine-night dark:text-paper font-semibold'
                            : 'text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-paper'
                        }`}
                      >
                        <span>За вподобайками</span>
                        {sortMode === 'likes' && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'collections' && isAdmin && editorMode === 'none' && (
                <button
                  type="button"
                  onClick={openCreateCollection}
                  title="Додати підбірку"
                  aria-label="Додати підбірку"
                  className="h-8 px-1 inline-flex items-center justify-center gap-1 bg-transparent text-ink-muted dark:text-parchment/80 hover:text-pine-night dark:hover:text-cream transition-colors cursor-pointer shrink-0 text-xs font-semibold"
                >
                  <Plus className="w-4 h-4 shrink-0" strokeWidth={1.9} />
                  <span className="hidden sm:inline">Додати</span>
                </button>
              )}

              {onCollapse && (
                <button
                  type="button"
                  onClick={handleCollapseSection}
                  aria-label="Закрити розділ пісень"
                  title="Закрити"
                  className="w-8 h-8 inline-flex items-center justify-center bg-transparent text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-cream transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="px-3.5 sm:px-4 min-h-12 py-1.5 flex items-center justify-between gap-2 bg-transparent">
            <div className="flex items-center gap-3 sm:gap-4 min-w-0 flex-wrap">
              {/* Tabs */}
              <div className="flex items-center gap-3 shrink-0" role="tablist" aria-label="Розділи пісень">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'all'}
                  onClick={() => handleSelectTab('all')}
                  className={`px-0.5 py-1 text-xs transition-colors cursor-pointer bg-transparent border-0 ${
                    activeTab === 'all'
                      ? 'text-pine-night dark:text-paper font-semibold'
                      : 'font-medium text-ink-muted/75 dark:text-parchment/60 hover:text-pine-night dark:hover:text-cream'
                  }`}
                >
                  Усі
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'liked'}
                  onClick={() => handleSelectTab('liked')}
                  className={`px-0.5 py-1 text-xs transition-colors cursor-pointer bg-transparent border-0 inline-flex items-center gap-1 ${
                    activeTab === 'liked'
                      ? 'text-pine-night dark:text-paper font-semibold'
                      : 'font-medium text-ink-muted/75 dark:text-parchment/60 hover:text-pine-night dark:hover:text-cream'
                  }`}
                >
                  <span>Вподобано</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'collections'}
                  onClick={() => handleSelectTab('collections')}
                  className={`px-0.5 py-1 text-xs transition-colors cursor-pointer bg-transparent border-0 inline-flex items-center gap-1 ${
                    activeTab === 'collections'
                      ? 'text-pine-night dark:text-paper font-semibold'
                      : 'font-medium text-ink-muted/75 dark:text-parchment/60 hover:text-pine-night dark:hover:text-cream'
                  }`}
                >
                  <span>Підбірки</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'propose'}
                  onClick={() => handleSelectTab('propose')}
                  className={`px-0.5 py-1 text-xs transition-colors cursor-pointer bg-transparent border-0 inline-flex items-center gap-1 ${
                    activeTab === 'propose'
                      ? 'text-pine-night dark:text-paper font-semibold'
                      : 'font-medium text-ink-muted/75 dark:text-parchment/60 hover:text-pine-night dark:hover:text-cream'
                  }`}
                >
                  <span>Запропонувати</span>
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
                  className="h-8 px-1.5 bg-transparent text-ink-muted dark:text-parchment/80 hover:text-pine-night dark:hover:text-paper inline-flex items-center gap-1 text-xs font-semibold transition-colors cursor-pointer"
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
                    className={`relative w-8 h-8 flex items-center justify-center bg-transparent transition-colors cursor-pointer ${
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
                        className={`w-full px-2.5 py-2 text-left text-xs flex items-center justify-between gap-2 bg-transparent transition-colors cursor-pointer ${
                          sortMode === 'new'
                            ? 'text-pine-night dark:text-paper font-semibold'
                            : 'text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-paper'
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
                        className={`w-full px-2.5 py-2 text-left text-xs flex items-center justify-between gap-2 bg-transparent transition-colors cursor-pointer ${
                          sortMode === 'likes'
                            ? 'text-pine-night dark:text-paper font-semibold'
                            : 'text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-paper'
                        }`}
                      >
                        <span>За вподобайками</span>
                        {sortMode === 'likes' && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {onExpand && (
                <button
                  type="button"
                  onClick={handleExpandSection}
                  aria-label="Відкрити в окремій вкладці"
                  title="Розгорнути"
                  className="w-8 h-8 bg-transparent text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-paper flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Maximize2 className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={handleToggleMinimized}
                aria-label="Закрити розділ пісень"
                title="Закрити"
                className="w-8 h-8 bg-transparent text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-paper flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div
          ref={listContainerRef}
          style={!isSection && preservedMinHeight ? { minHeight: `${preservedMinHeight}px` } : undefined}
          className={
            isSection
              ? 'px-1 sm:px-2 space-y-4'
              : `overflow-y-auto overscroll-contain px-3 py-3 space-y-3 ${
                  activeTab === 'collections' || activeTab === 'propose' ? 'max-h-[460px]' : 'max-h-[360px]'
                }`
          }
        >
          {showLoadingSkeleton ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3" aria-busy="true">
              {[0, 1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="py-2 px-1 flex items-center gap-3 animate-pulse bg-transparent"
                >
                  <div className="w-10 h-10 rounded-xl bg-paper-sand/70 dark:bg-night-elevated/70 shrink-0" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3.5 w-3/4 rounded bg-paper-sand/70 dark:bg-night-elevated/70" />
                    <div className="h-3 w-1/2 rounded bg-paper-sand/55 dark:bg-night-elevated/55" />
                  </div>
                </div>
              ))}
            </div>
          ) : showErrorState ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-xs text-rose-700 dark:text-rose-300">{error}</p>
              <button
                type="button"
                onClick={() => void fetchSongsData(undefined, true)}
                className="inline-flex items-center gap-1.5 px-2 py-1 bg-transparent text-xs font-semibold text-pine-night dark:text-cream hover:opacity-75 transition-opacity cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Спробувати знову</span>
              </button>
            </div>
          ) : activeTab === 'propose' ? (
            <div className="space-y-5">
              {!guestUser ? (
                <div className="py-10 px-4 text-center space-y-3 rounded-2xl bg-paper-warm/45 dark:bg-white/[0.03] border border-ink/8 dark:border-white/8">
                  <Music className="w-8 h-8 mx-auto text-ink-muted/60 dark:text-parchment/50 stroke-[1.5]" />
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-pine-night dark:text-cream">
                      Запропонуйте пісню зі SoundCloud
                    </p>
                    <p className="text-xs text-ink-muted dark:text-parchment/70 max-w-sm mx-auto">
                      Увійдіть через Google, щоб пропонувати треки або плейлисти до розділу «Усі» та бачити статус розгляду.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenAuthModal}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-pine dark:bg-silver text-white dark:text-night text-xs font-semibold hover:opacity-95 transition-opacity cursor-pointer"
                  >
                    <span>Увійти</span>
                  </button>
                </div>
              ) : (
                <>
                  {/* Propose SoundCloud track/playlist form */}
                  <div className="rounded-2xl bg-paper-warm/50 dark:bg-white/[0.03] border border-ink/10 dark:border-white/10 p-3.5 sm:p-4 space-y-3">
                    <div className="space-y-0.5">
                      <p className="text-xs font-semibold text-pine-night dark:text-cream">
                        Запропонувати пісню зі SoundCloud до розділу «Усі»
                      </p>
                      <p className="text-xs text-ink-muted dark:text-parchment/65">
                        Вставте посилання на трек або публічний плейлист SoundCloud. Після схвалення автором пісня зʼявиться у списку «Усі».
                      </p>
                    </div>

                    <form onSubmit={(e) => void handleResolveProposal(e)} className="space-y-2.5">
                      <div className="flex flex-wrap sm:flex-nowrap gap-2">
                        <input
                          type="url"
                          value={proposeUrl}
                          onChange={(e) => {
                            setProposeUrl(e.target.value);
                            if (proposalResolveResult) {
                              setProposalResolveResult(null);
                              setSelectedProposalIds(new Set());
                            }
                          }}
                          placeholder="https://soundcloud.com/artist/track"
                          required
                          disabled={resolvingProposal || submittingProposal}
                          className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-white/85 dark:bg-night-deep border border-ink/12 dark:border-white/12 text-xs text-pine-night dark:text-cream placeholder:text-ink-muted/50 focus:outline-none focus:ring-2 focus:ring-pine/25"
                        />
                        <button
                          type="submit"
                          disabled={resolvingProposal || submittingProposal || !proposeUrl.trim()}
                          className="px-3.5 py-2 rounded-xl bg-ink/[0.07] dark:bg-white/[0.1] hover:bg-ink/[0.12] dark:hover:bg-white/[0.16] text-pine-night dark:text-cream text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          {resolvingProposal ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>Перевірка...</span>
                            </>
                          ) : (
                            <span>Перевірити</span>
                          )}
                        </button>
                      </div>

                      <input
                        type="text"
                        value={proposeNote}
                        onChange={(e) => setProposeNote(e.target.value)}
                        maxLength={500}
                        placeholder="Коментар автору (необовʼязково)..."
                        disabled={submittingProposal}
                        className="w-full px-3 py-2 rounded-xl bg-white/85 dark:bg-night-deep border border-ink/10 dark:border-white/10 text-xs text-pine-night dark:text-cream placeholder:text-ink-muted/50 focus:outline-none focus:ring-2 focus:ring-pine/25"
                      />
                    </form>

                    {proposalResolveResult && (
                      <div className="pt-2 border-t border-ink/10 dark:border-white/10 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-medium text-pine-night dark:text-cream">
                            {proposalResolveResult.kind === 'playlist'
                              ? `Плейлист${proposalResolveResult.playlistTitle ? `: ${proposalResolveResult.playlistTitle}` : ''} · знайдено ${proposalResolveResult.tracks.length}`
                              : 'Знайдено трек SoundCloud'}
                          </p>
                          <button
                            type="button"
                            disabled={submittingProposal || selectedProposalIds.size === 0}
                            onClick={() => void handleSubmitProposal()}
                            className="px-3.5 py-1.5 rounded-xl bg-pine dark:bg-silver text-white dark:text-night text-xs font-semibold hover:opacity-95 transition-opacity inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            {submittingProposal ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Send className="w-3.5 h-3.5" />
                            )}
                            <span>
                              {submittingProposal
                                ? 'Надсилання...'
                                : `Запропонувати (${selectedProposalIds.size})`}
                            </span>
                          </button>
                        </div>

                        <div className="max-h-52 overflow-y-auto space-y-1.5 pr-0.5">
                          {proposalResolveResult.tracks.map((track) => {
                            const trackKey = track.id || track.soundcloudUrl;
                            const isDup = Boolean(
                              proposalResolveResult.duplicateUrls?.some(
                                (u) => canonicalClientUrl(u) === canonicalClientUrl(track.soundcloudUrl)
                              )
                            );
                            const isChecked = !isDup && selectedProposalIds.has(trackKey);
                            return (
                              <div
                                key={trackKey}
                                onClick={() => {
                                  if (!isDup) handleToggleProposalTrack(trackKey);
                                }}
                                className={`flex items-center justify-between gap-2.5 p-2 rounded-xl border text-xs transition-colors ${
                                  isDup
                                    ? 'bg-black/[0.03] dark:bg-white/[0.03] border-ink/8 dark:border-white/8 text-ink-muted/60 dark:text-parchment/45 cursor-not-allowed'
                                    : isChecked
                                      ? 'bg-amber-500/10 dark:bg-amber-400/12 border-amber-500/35 text-pine-night dark:text-cream cursor-pointer'
                                      : 'bg-white/70 dark:bg-night-deep border-ink/10 dark:border-white/10 text-ink-muted dark:text-parchment/75 cursor-pointer'
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    disabled={isDup}
                                    onChange={() => {
                                      if (!isDup) handleToggleProposalTrack(trackKey);
                                    }}
                                    className="rounded border-ink/20 accent-amber-600 cursor-pointer disabled:cursor-not-allowed"
                                  />
                                  <span className="truncate font-medium flex-1">{track.title}</span>
                                  <span className="truncate max-w-[30%] opacity-75">
                                    {track.artist}
                                  </span>
                                </div>
                                {isDup && (
                                  <span className="text-[11px] font-medium shrink-0 text-ink-muted dark:text-parchment/55">
                                    Вже є / на розгляді
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {!proposalResolveResult && (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={submittingProposal || resolvingProposal || !proposeUrl.trim()}
                          onClick={() => void handleSubmitProposal()}
                          className="px-4 py-2 rounded-xl bg-pine dark:bg-silver text-white dark:text-night text-xs font-semibold hover:opacity-95 transition-opacity inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          {submittingProposal ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          <span>{submittingProposal ? 'Надсилання...' : 'Запропонувати'}</span>
                        </button>
                      </div>
                    )}

                    {proposalMessage && (
                      <p
                        className={`text-xs font-medium ${
                          proposalMessage.type === 'ok'
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : 'text-rose-700 dark:text-rose-300'
                        }`}
                      >
                        {proposalMessage.text}
                      </p>
                    )}
                  </div>

                  {/* User's own submitted songs & statuses */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-pine-night dark:text-cream">
                        Мої пропозиції ({mySubmissions.length})
                      </p>
                      <div className="flex items-center gap-2">
                        {mySubmissions.some((s) => s.status === 'rejected') && (
                          <button
                            type="button"
                            disabled={clearingRejectedSubs}
                            onClick={() => void handleClearRejectedSubmissions()}
                            className="text-xs font-medium text-ink-muted dark:text-parchment/70 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            Очистити відхилені
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() => void fetchSongsData(undefined, true)}
                          title="Оновити статус"
                          aria-label="Оновити мої пропозиції"
                          className="p-1 text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-cream transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                        </button>
                      </div>
                    </div>

                    {loading && mySubmissions.length === 0 ? (
                      <div className="py-6 text-center text-xs text-ink-muted dark:text-parchment/70 animate-pulse">
                        Завантаження пропозицій...
                      </div>
                    ) : error && mySubmissions.length === 0 ? (
                      <p className="text-xs text-rose-700 dark:text-rose-300">{error}</p>
                    ) : mySubmissions.length === 0 ? (
                      <p className="py-6 text-center text-xs text-ink-muted dark:text-parchment/65">
                        Ви ще не пропонували пісень. Вставте посилання SoundCloud вище, щоб поділитися треком.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {mySubmissions.map((sub) => {
                          const playableSong: Song = {
                            id: sub.publishedSongId || sub.id,
                            title: sub.title,
                            artist: sub.artist,
                            soundcloudUrl: sub.soundcloudUrl,
                            embedTargetUrl: sub.embedTargetUrl || sub.soundcloudUrl,
                            ...(sub.artworkUrl ? { artworkUrl: sub.artworkUrl } : {}),
                            addedAt: sub.createdAt,
                            likesCount: 0,
                          };
                          const playing = isCurrentPlaying(playableSong.id);
                          return (
                            <div
                              key={sub.id}
                              className="p-2.5 sm:p-3 rounded-xl bg-paper-warm/40 dark:bg-white/[0.03] border border-ink/8 dark:border-white/8 space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2.5">
                                <div
                                  onClick={() => handleCardPlay(playableSong, [playableSong])}
                                  className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer group"
                                >
                                  <div className="relative w-9 h-9 rounded-lg bg-ink/[0.06] dark:bg-night-deep overflow-hidden flex items-center justify-center shrink-0">
                                    {sub.artworkUrl ? (
                                      <img
                                        src={sub.artworkUrl}
                                        alt=""
                                        className="w-full h-full object-cover"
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
                                        <Pause className="w-3.5 h-3.5 text-white fill-current" />
                                      ) : (
                                        <Play className="w-3.5 h-3.5 text-white fill-current ml-0.5" />
                                      )}
                                    </div>
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <p className="text-xs font-semibold text-pine-night dark:text-cream truncate">
                                      {sub.title}
                                    </p>
                                    <p className="text-xs text-ink-muted dark:text-parchment/70 truncate">
                                      {sub.artist}
                                    </p>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${
                                      sub.status === 'approved'
                                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                        : sub.status === 'rejected'
                                          ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                          : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                                    }`}
                                  >
                                    {sub.status === 'approved'
                                      ? 'Додано в «Усі»'
                                      : sub.status === 'rejected'
                                        ? 'Відхилено'
                                        : 'На розгляді'}
                                  </span>
                                  <a
                                    href={sub.soundcloudUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="Відкрити на SoundCloud"
                                    className="w-7 h-7 flex items-center justify-center text-ink-muted dark:text-parchment/65 hover:text-pine-night dark:hover:text-cream transition-colors"
                                  >
                                    <ExternalLink className="w-3.5 h-3.5" />
                                  </a>
                                  {sub.status !== 'approved' && (
                                    <button
                                      type="button"
                                      disabled={deletingSubmissionId === sub.id}
                                      onClick={() => void handleDeleteMySubmission(sub.id)}
                                      title={sub.status === 'pending' ? 'Скасувати' : 'Видалити'}
                                      aria-label="Видалити пропозицію"
                                      className="w-7 h-7 flex items-center justify-center text-ink-muted dark:text-parchment/65 hover:text-rose-500 transition-colors cursor-pointer disabled:opacity-50"
                                    >
                                      {deletingSubmissionId === sub.id ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <Trash2 className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {sub.note && (
                                <p className="text-xs text-ink-muted dark:text-parchment/70 pl-11 break-words">
                                  Ваш коментар: {sub.note}
                                </p>
                              )}
                              {sub.moderationNote && (
                                <p className="text-xs text-pine-night dark:text-parchment/90 pl-11 italic break-words">
                                  Відповідь автора: «{sub.moderationNote}»
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}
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
                            <img src={src} alt="" width="400" height="400" loading="lazy" decoding="async" className="w-full h-full object-cover" />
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
                              <p className="text-xs text-ink-muted dark:text-parchment/65 truncate">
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
                      className="inline-flex items-center gap-1.5 px-2 py-1 bg-transparent text-xs font-semibold text-pine-night dark:text-cream hover:opacity-75 transition-opacity cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Створити підбірку</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-5">
                  {collections.map((col, colIndex) => {
                    const colPlaylist = collectionsPlaylistEntries[colIndex]?.tracks ?? [];
                    const continuousCollectionsPlaylist =
                      allCollectionsPlaylist.length > 0 ? allCollectionsPlaylist : colPlaylist;
                    return (
                      <div
                        key={col.id}
                        className="bg-transparent pb-5 border-b border-ink/10 dark:border-white/10 last:border-b-0 space-y-3.5"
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
                              <div className="flex items-center gap-1.5 shrink-0">
                                {confirmDeleteId === col.id ? (
                                  <div className="flex items-center gap-2 text-xs">
                                    <button
                                      type="button"
                                      disabled={deletingCollectionId === col.id}
                                      onClick={() => void handleDeleteCollection(col.id)}
                                      className="px-1 py-0.5 bg-transparent text-rose-500 font-semibold hover:text-rose-400 cursor-pointer disabled:opacity-50"
                                    >
                                      {deletingCollectionId === col.id ? 'Видалення...' : 'Видалити'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={deletingCollectionId === col.id}
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="px-1 py-0.5 bg-transparent text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-cream cursor-pointer"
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
                                      className="w-7 h-7 bg-transparent text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-paper flex items-center justify-center transition-colors cursor-pointer"
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(col.id)}
                                      title="Видалити підбірку"
                                      aria-label="Видалити підбірку"
                                      className="w-7 h-7 bg-transparent text-ink-muted dark:text-parchment/70 hover:text-rose-500 dark:hover:text-rose-400 flex items-center justify-center transition-colors cursor-pointer"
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
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-1.5">
                            {col.tracks.map((track, trackIdx) => {
                              const songObj = colPlaylist[trackIdx] ?? toPlayableSong(track);
                              const playing = isCurrentPlaying(track.id, track.catalogSongId);
                              const trackActive = isSongActive(track.id, track.catalogSongId);
                              const isHighlighted =
                                highlightedSongKey !== null &&
                                (highlightedSongKey === track.id ||
                                  (track.catalogSongId &&
                                    highlightedSongKey === track.catalogSongId));
                              return (
                                <div
                                  key={track.id}
                                  data-song-id={track.id}
                                  data-catalog-song-id={track.catalogSongId || ''}
                                  data-song-url={track.soundcloudUrl}
                                  onClick={() =>
                                    handleCardPlay(
                                      songObj,
                                      continuousCollectionsPlaylist,
                                      track.catalogSongId
                                    )
                                  }
                                  className={`group relative flex items-center justify-between gap-2.5 py-1.5 px-1.5 rounded-xl transition-all duration-300 cursor-pointer ${
                                    isHighlighted
                                      ? 'bg-amber-500/15 dark:bg-amber-400/15 ring-1 ring-amber-500/60 dark:ring-amber-300/60'
                                      : 'bg-transparent'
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
                                        className={`text-xs font-semibold truncate transition-colors ${
                                          playing
                                            ? 'text-amber-700 dark:text-amber-200'
                                            : 'text-pine-night dark:text-paper group-hover:text-ink dark:group-hover:text-white'
                                        }`}
                                      >
                                        {track.title}
                                      </p>
                                      <p className="text-xs text-ink-muted dark:text-parchment/70 truncate">
                                        {track.artist}
                                      </p>
                                    </div>
                                  </div>

                                  <div
                                    className="flex items-center gap-1 shrink-0"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    {(playing || (trackActive && isLooping)) && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          triggerHapticFeedback(10);
                                          onToggleLoop?.(
                                            trackActive && activePlayingSongId
                                              ? activePlayingSongId
                                              : track.id
                                          );
                                        }}
                                        aria-pressed={trackActive && isLooping}
                                        aria-label={
                                          trackActive && isLooping
                                            ? 'Вимкнути зациклення'
                                            : 'Зациклити пісню'
                                        }
                                        title={
                                          trackActive && isLooping
                                            ? 'Зациклення увімкнено'
                                            : 'Зациклити'
                                        }
                                        className={`w-7 h-7 bg-transparent flex items-center justify-center transition-colors cursor-pointer ${
                                          trackActive && isLooping
                                            ? 'text-amber-600 dark:text-amber-300'
                                            : 'text-ink-muted/70 dark:text-parchment/65 hover:text-amber-600 dark:hover:text-amber-200'
                                        }`}
                                      >
                                        {trackActive && isLooping ? (
                                          <Repeat1 className="w-3.5 h-3.5" />
                                        ) : (
                                          <Repeat className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                    )}

                                    <button
                                      type="button"
                                      onClick={(e) =>
                                        void handleCollectionTrackLikeToggle(col.id, track, e)
                                      }
                                      aria-label={
                                        track.likedByMe ? 'Прибрати вподобайку' : 'Вподобати'
                                      }
                                      title={track.likedByMe ? 'Вподобано' : 'Вподобати'}
                                      className={`w-7 h-7 bg-transparent flex items-center justify-center transition-colors cursor-pointer ${
                                        track.likedByMe
                                          ? 'text-rose-500 hover:text-rose-400'
                                          : 'text-ink-muted/70 dark:text-parchment/65 hover:text-rose-500'
                                      }`}
                                    >
                                      <Heart
                                        className={`w-3.5 h-3.5 ${
                                          track.likedByMe ? 'fill-current' : ''
                                        }`}
                                      />
                                    </button>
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
            <div className={isSection ? 'grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2.5' : 'grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-1.5'}>
              {displayedSongs.map((song) => {
                const playing = isCurrentPlaying(song.id);
                const isHighlighted = highlightedSongKey === song.id;
                return (
                  <div
                    key={song.id}
                    data-song-id={song.id}
                    data-song-url={song.soundcloudUrl}
                    onClick={() => handleCardPlay(song)}
                    className={`group relative flex items-center justify-between gap-3 rounded-xl transition-all duration-300 cursor-pointer ${
                      isSection ? 'py-2 px-2' : 'py-1.5 px-2'
                    } ${
                      isHighlighted
                        ? 'bg-amber-500/15 dark:bg-amber-400/15 ring-1 ring-amber-500/60 dark:ring-amber-300/60'
                        : 'bg-transparent'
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
                          className={`text-xs sm:text-[13px] font-semibold truncate transition-colors ${
                            playing
                              ? 'text-amber-700 dark:text-amber-200'
                              : 'text-pine-night dark:text-paper group-hover:text-ink dark:group-hover:text-white'
                          }`}
                        >
                          {song.title}
                        </p>
                        <p className="text-xs text-ink-muted dark:text-parchment/70 truncate">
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
                          className={`w-8 h-8 bg-transparent flex items-center justify-center transition-colors cursor-pointer ${
                            activePlayingSongId === song.id && isLooping
                              ? 'text-amber-600 dark:text-amber-300'
                              : 'text-ink-muted/70 dark:text-parchment/65 hover:text-amber-600 dark:hover:text-amber-200'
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
                        className={`w-8 h-8 bg-transparent flex items-center justify-center transition-colors cursor-pointer ${
                          song.likedByMe
                            ? 'text-rose-500 hover:text-rose-400'
                            : 'text-ink-muted/70 dark:text-parchment/65 hover:text-rose-500'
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
                className="px-2 py-1.5 bg-transparent text-xs font-semibold text-pine-night dark:text-parchment/85 hover:text-ink dark:hover:text-cream transition-colors cursor-pointer disabled:opacity-50"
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
    </WrapperTag>
  );
});
