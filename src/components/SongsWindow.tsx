import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  Check,
  ExternalLink,
  Filter,
  Heart,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import type { Song, SongsSortMode } from '../types.ts';
import { useAuthStore } from '../store/useAuthStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import { fetchJsonWithRetry } from '../utils/safeFetchJson.ts';
import { triggerHapticFeedback } from '../utils/haptics.ts';

interface SongsWindowProps {
  onOpenAuthModal: () => void;
  activePlayingSongId?: string | null;
  isPlaying?: boolean;
  onPlaySong?: (song: Song, playlist: Song[]) => void;
  onPause?: () => void;
}

export const SongsWindow = memo(function SongsWindow({
  onOpenAuthModal,
  activePlayingSongId,
  isPlaying = false,
  onPlaySong,
  onPause,
}: SongsWindowProps) {
  const guestUser = useAuthStore((s) => s.guestUser);
  const minimized = useUiStore((s) => s.homeSongsMinimized);
  const toggleHomeSongsMinimized = useUiStore((s) => s.toggleHomeSongsMinimized);
  const [activeTab, setActiveTab] = useState<'all' | 'liked'>('all');
  const [sortMode, setSortMode] = useState<SongsSortMode>('new');
  const [songs, setSongs] = useState<Song[]>([]);
  const [likedSongs, setLikedSongs] = useState<Song[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [fullscreen, setFullscreen] = useState(false);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [actionInProgressId, setActionInProgressId] = useState<string | null>(null);

  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);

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

  const handleToggleMinimized = useCallback(() => {
    triggerHapticFeedback(10);
    toggleHomeSongsMinimized();
  }, [toggleHomeSongsMinimized]);

  const fetchSongsData = useCallback(async (cursorParam?: string, reset = false) => {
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
      } else {
        if (!guestUser) {
          setLikedSongs([]);
          setNextCursor(null);
          setLoading(false);
          setLoadingMore(false);
          return;
        }
        const res = await fetchJsonWithRetry<{
          songs: Song[];
          nextCursor: string | null;
          totalCount: number;
        }>('/api/songs/liked?limit=25');

        setLikedSongs(res.data?.songs || []);
        setNextCursor(null);
      }
    } catch {
      setError('Не вдалося завантажити пісні. Перевірте зʼєднання з мережею.');
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [activeTab, sortMode, guestUser]);

  useEffect(() => {
    void fetchSongsData(undefined, true);
  }, [fetchSongsData]);

  const displayedSongs = activeTab === 'all' ? songs : likedSongs;

  const handleLikeToggle = useCallback(
    async (song: Song, e: React.MouseEvent) => {
      e.stopPropagation();
      if (!guestUser) {
        onOpenAuthModal();
        return;
      }
      if (actionInProgressId === song.id) return;
      setActionInProgressId(song.id);
      triggerHapticFeedback(14);

      const currentlyLiked = Boolean(song.likedByMe);
      const nextLiked = !currentlyLiked;
      const nextCount = Math.max(0, song.likesCount + (nextLiked ? 1 : -1));

      // Optimistic update
      const updateList = (list: Song[]) =>
        list.map((item) =>
          item.id === song.id
            ? { ...item, likedByMe: nextLiked, likesCount: nextCount }
            : item
        );

      setSongs(updateList);
      setLikedSongs((prev) => {
        const updated = updateList(prev);
        return nextLiked ? updated : updated.filter((s) => s.id !== song.id);
      });

      try {
        const method = nextLiked ? 'PUT' : 'DELETE';
        const res = await fetch(`/api/songs/${song.id}/like`, {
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
              item.id === song.id ? { ...item, likesCount: syncCount } : item
            );
          setSongs(syncList);
          setLikedSongs((prev) => syncList(prev));
        }
      } catch {
        // Rollback optimistic update on error
        const rollbackList = (list: Song[]) =>
          list.map((item) =>
            item.id === song.id
              ? { ...item, likedByMe: currentlyLiked, likesCount: song.likesCount }
              : item
          );
        setSongs(rollbackList);
        setLikedSongs(rollbackList);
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
    (song: Song) => {
      triggerHapticFeedback(12);
      if (activePlayingSongId === song.id && isPlaying) {
        onPause?.();
      } else {
        onPlaySong?.(song, displayedSongs);
      }
    },
    [activePlayingSongId, isPlaying, onPause, onPlaySong, displayedSongs]
  );

  if (minimized) {
    return null;
  }

  return (
    <div
      className={`relative z-10 w-full max-w-5xl mx-auto px-3 sm:px-6 mb-6 sm:mb-8 transition-all duration-300 ${
        fullscreen ? 'fixed inset-0 z-40 max-w-none px-4 sm:px-10 py-6 pb-24 bg-paper dark:bg-night-deep overflow-y-auto' : ''
      }`}
    >
      <div className="bg-transparent border-y border-ink/10 dark:border-white/10 flex flex-col">
        {/* Header bar */}
        <div className="px-3.5 sm:px-4 h-12 flex items-center justify-between gap-2 bg-transparent border-b border-ink/8 dark:border-white/8">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-[13px] sm:text-sm font-bold text-pine-night dark:text-paper tracking-tight truncate">
              Пісні
            </h2>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* Tabs */}
            <div className="flex items-center p-0.5 rounded-xl bg-ink/[0.04] dark:bg-white/[0.06]">
              <button
                type="button"
                onClick={() => setActiveTab('all')}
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
                onClick={() => {
                  if (!guestUser) {
                    onOpenAuthModal();
                    return;
                  }
                  setFilterMenuOpen(false);
                  setActiveTab('liked');
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer inline-flex items-center gap-1 ${
                  activeTab === 'liked'
                    ? 'bg-paper dark:bg-night-elevated text-pine-night dark:text-paper shadow-xs font-semibold'
                    : 'text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-cream'
                }`}
              >
                <span>Вподобано</span>
              </button>
            </div>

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
                  title={sortMode === 'new' ? 'Сортування: за новизною' : 'Сортування: за вподобайками'}
                  className={`relative w-8 h-8 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                    filterMenuOpen || sortMode === 'likes'
                      ? 'text-pine-night dark:text-paper bg-ink/[0.08] dark:bg-white/12'
                      : 'text-ink-muted dark:text-parchment/75 hover:text-pine-night dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10'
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

        {/* Songs List Body */}
        <div
          ref={listContainerRef}
          className={`overflow-y-auto overscroll-contain px-3 py-3 space-y-2 ${
            fullscreen ? 'max-h-[calc(100vh-180px)]' : 'max-h-[360px]'
          }`}
        >
          {loading ? (
            <div className="py-12 text-center text-xs text-ink-muted dark:text-parchment/70 animate-pulse">
              Завантаження пісень...
            </div>
          ) : error ? (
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
          ) : displayedSongs.length === 0 ? (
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
          ) : (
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
                      {/* Artwork thumbnail with play button overlay */}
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

                      {/* Song info */}
                      <div className="min-w-0 flex-1">
                        <p
                          className={`text-xs sm:text-[13px] font-semibold truncate ${
                            playing ? 'text-amber-800 dark:text-amber-200' : 'text-pine-night dark:text-paper'
                          }`}
                        >
                          {song.title}
                        </p>
                        <p className="text-[11px] text-ink-muted dark:text-parchment/70 truncate">
                          {song.artist}
                        </p>
                      </div>
                    </div>

                    {/* Actions: like button + external link */}
                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={(e) => void handleLikeToggle(song, e)}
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

                      <a
                        href={song.soundcloudUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Відкрити на SoundCloud"
                        title="Відкрити на SoundCloud"
                        className="w-8 h-8 rounded-xl flex items-center justify-center text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10 transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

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
    </div>
  );
});
