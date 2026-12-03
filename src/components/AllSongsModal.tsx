import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ExternalLink,
  Filter,
  Heart,
  Music,
  Pause,
  Play,
  Search,
  X,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { RadioListSort } from '../store/useRadioStore.ts';
import type { RadioTrack } from '../types.ts';
import { sortUnifiedRadioTracks } from '../utils/radioSelectors.ts';

interface AllSongsModalProps {
  isOpen: boolean;
  onClose: () => void;
  allTracks: RadioTrack[];
  savedTracks: RadioTrack[];
  currentTrackId: string | null;
  isPlaying: boolean;
  onPlaySong: (track: RadioTrack, scope: 'all' | 'saved') => void;
  likingTrackId: string | null;
  isTrackLiked: (track: RadioTrack) => boolean;
  onToggleLike: (track: RadioTrack) => void;
  listSort: RadioListSort;
  onListSortChange: (sort: RadioListSort) => void;
  onOpenFullSection?: () => void;
  initialTab?: 'all' | 'liked';
}

function ModalTrackArtwork({
  artworkUrl,
  isActive,
  isPlaying,
}: {
  artworkUrl?: string;
  isActive: boolean;
  isPlaying: boolean;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [artworkUrl]);

  return (
    <span className="relative w-8 h-8 rounded-md bg-ink/8 dark:bg-white/8 inline-flex items-center justify-center overflow-hidden text-ink-muted dark:text-silver shrink-0">
      {artworkUrl && !failed ? (
        <img
          src={artworkUrl}
          alt=""
          width={32}
          height={32}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <Music className="w-4 h-4 opacity-70" aria-hidden="true" />
      )}
      <span
        aria-hidden="true"
        className={`absolute inset-0 bg-black/45 text-white flex items-center justify-center transition-opacity ${
          isActive
            ? 'opacity-100'
            : 'opacity-0 group-hover/song:opacity-100 group-focus-visible/song:opacity-100'
        }`}
      >
        {isActive && isPlaying ? (
          <Pause className="w-3.5 h-3.5 fill-current" />
        ) : (
          <Play className="w-3.5 h-3.5 fill-current translate-x-[0.5px]" />
        )}
      </span>
    </span>
  );
}

export const AllSongsModal = memo(function AllSongsModal({
  isOpen,
  onClose,
  allTracks,
  savedTracks,
  currentTrackId,
  isPlaying,
  onPlaySong,
  likingTrackId,
  isTrackLiked,
  onToggleLike,
  listSort,
  onListSortChange,
  onOpenFullSection,
  initialTab = 'all',
}: AllSongsModalProps) {
  const [activeTab, setActiveTab] = useState<'all' | 'liked'>(initialTab);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, isOpen]);

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!filterMenuOpen) return;
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (filterMenuRef.current && !filterMenuRef.current.contains(e.target as Node)) {
        setFilterMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, [filterMenuOpen]);

  const displayedTracks = useMemo(() => {
    const source = activeTab === 'liked' ? savedTracks : allTracks;
    const sorted = sortUnifiedRadioTracks(source, listSort);
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((t) => {
      const hay = `${t.title} ${t.artist || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [activeTab, savedTracks, allTracks, listSort, searchQuery]);

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 md:p-6 bg-black/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="all-songs-modal-title"
      onClick={onClose}
    >
      <m.div
        initial={{ opacity: 0, y: 12, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 8, scale: 0.98 }}
        transition={{ duration: 0.2 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[88dvh] flex flex-col overflow-hidden rounded-2xl bg-paper dark:bg-night-panel border border-black/10 dark:border-white/10 shadow-2xl text-ink dark:text-cream"
      >
        {/* Top Header: Tabs & Actions */}
        <div className="px-5 sm:px-6 pt-5 pb-3 border-b border-black/8 dark:border-white/10 space-y-3 shrink-0">
          <div className="flex items-center justify-between gap-3">
            {/* Tabs: Усі / Вподобано */}
            <div
              role="tablist"
              aria-label="Вкладки списку пісень"
              className="inline-flex items-center gap-1 p-1 rounded-xl bg-ink/[0.04] dark:bg-white/[0.06]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'all'}
                onClick={() => setActiveTab('all')}
                className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5 ${
                  activeTab === 'all'
                    ? 'bg-white dark:bg-night-elevated text-pine-night dark:text-cream shadow-xs'
                    : 'text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-cream'
                }`}
              >
                <span>Усі</span>
                <span className="font-mono text-[11px] opacity-65 tabular-nums">
                  {allTracks.length}
                </span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'liked'}
                onClick={() => setActiveTab('liked')}
                className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5 ${
                  activeTab === 'liked'
                    ? 'bg-white dark:bg-night-elevated text-pine-night dark:text-cream shadow-xs'
                    : 'text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-cream'
                }`}
              >
                <span>Вподобано</span>
                <span className="font-mono text-[11px] opacity-65 tabular-nums">
                  {savedTracks.length}
                </span>
              </button>
            </div>

            {/* Actions: Filter (лійка), Full Section Link, Close */}
            <div className="flex items-center gap-1.5 sm:gap-2">
              {/* Filter Dropdown */}
              <div className="relative" ref={filterMenuRef}>
                <button
                  type="button"
                  onClick={() => setFilterMenuOpen((prev) => !prev)}
                  aria-expanded={filterMenuOpen}
                  aria-label="Фільтри сортування пісень"
                  title="Фільтрувати пісні"
                  className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-lg text-xs font-medium text-ink-muted dark:text-parchment/80 hover:text-pine-night dark:hover:text-cream hover:bg-black/5 dark:hover:bg-white/8 transition-colors cursor-pointer"
                >
                  <Filter className="w-3.5 h-3.5 text-pine dark:text-silver shrink-0" />
                  <span className="hidden sm:inline">
                    {listSort === 'likes' ? 'За популярністю' : 'По новизні'}
                  </span>
                  <ChevronDown
                    className={`w-3 h-3 opacity-60 transition-transform duration-200 ${
                      filterMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {filterMenuOpen && (
                  <div className="absolute right-0 top-full mt-1.5 z-30 w-52 rounded-xl bg-paper dark:bg-night-panel border border-black/10 dark:border-white/10 shadow-xl p-1.5 space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        onListSortChange('newest');
                        setFilterMenuOpen(false);
                      }}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                        listSort === 'newest'
                          ? 'bg-ink/[0.06] dark:bg-white/[0.1] text-pine-night dark:text-cream font-semibold'
                          : 'text-ink-muted dark:text-parchment hover:bg-ink/[0.04] dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      <span>По новизні</span>
                      {listSort === 'newest' && (
                        <Check className="w-3.5 h-3.5 text-pine dark:text-emerald-400" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onListSortChange('likes');
                        setFilterMenuOpen(false);
                      }}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                        listSort === 'likes'
                          ? 'bg-ink/[0.06] dark:bg-white/[0.1] text-pine-night dark:text-cream font-semibold'
                          : 'text-ink-muted dark:text-parchment hover:bg-ink/[0.04] dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      <span>За популярністю (лайки)</span>
                      {listSort === 'likes' && (
                        <Check className="w-3.5 h-3.5 text-pine dark:text-emerald-400" />
                      )}
                    </button>
                  </div>
                )}
              </div>

              {onOpenFullSection && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenFullSection();
                  }}
                  aria-label="Відкрити сторінку «Пісні»"
                  title="Відкрити на окремій сторінці"
                  className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-cream hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                >
                  <ArrowUpRight className="w-4 h-4" strokeWidth={1.8} />
                </button>
              )}

              <button
                type="button"
                onClick={onClose}
                aria-label="Закрити вікно"
                className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink-muted dark:text-parchment/70 hover:text-ink dark:hover:text-cream hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Search bar */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-ink-subtle dark:text-sandstone absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Пошук пісні або виконавця..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-ink/[0.03] dark:bg-white/[0.05] border border-black/6 dark:border-white/8 text-xs sm:text-sm text-ink dark:text-cream placeholder:text-ink-subtle dark:placeholder:text-sandstone/70 focus:outline-none focus:border-pine/40 dark:focus:border-silver/40 transition-colors"
            />
          </div>
        </div>

        {/* Scrollable Song List Area */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-2.5 overscroll-contain">
          {displayedTracks.length === 0 ? (
            <div className="py-12 text-center space-y-1.5 text-xs text-ink-muted dark:text-parchment/60">
              <p>
                {searchQuery
                  ? 'За вашим запитом пісень не знайдено.'
                  : activeTab === 'liked'
                  ? 'У вас ще немає вподобаних пісень. Натисніть сердечко біля будь-якої пісні, щоб зберегти її сюди.'
                  : 'Список пісень порожній.'}
              </p>
            </div>
          ) : (
            <ol className="divide-y divide-black/5 dark:divide-white/6">
              {displayedTracks.map((track, index) => {
                const rank = index + 1;
                const isActive = currentTrackId === track.id;
                const likes = Number(track.likesCount || 0);
                const liked = isTrackLiked(track);
                const scope = activeTab === 'liked' ? 'saved' : 'all';

                return (
                  <li key={track.id} className="py-1">
                    <div
                      className={`group/song w-full flex items-center justify-between gap-3 py-1.5 px-2 rounded-lg text-left transition-colors ${
                        isActive
                          ? 'bg-ink/[0.06] dark:bg-white/[0.08]'
                          : 'hover:bg-ink/[0.03] dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onPlaySong(track, scope)}
                        className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <span className="w-5 text-xs font-mono tabular-nums text-right text-ink-muted/80 dark:text-parchment/60 font-normal shrink-0">
                          {rank}
                        </span>
                        <ModalTrackArtwork
                          artworkUrl={track.artworkUrl}
                          isActive={isActive}
                          isPlaying={isPlaying}
                        />
                        <div className="min-w-0 flex-1">
                          <p
                            className={`text-xs sm:text-[13px] font-medium truncate ${
                              isActive
                                ? 'text-pine dark:text-emerald-300'
                                : 'text-pine-night dark:text-cream'
                            }`}
                          >
                            {track.title}
                          </p>
                          {track.artist && (
                            <p className="text-[11px] text-ink-muted dark:text-parchment/65 truncate">
                              {track.artist}
                            </p>
                          )}
                        </div>
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {track.soundcloudUrl && (
                          <a
                            href={track.soundcloudUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            title={`Відкрити «${track.title}» на SoundCloud`}
                            aria-label={`Відкрити «${track.title}» на SoundCloud`}
                            className="w-7 h-7 rounded-md inline-flex items-center justify-center text-ink-muted dark:text-parchment/60 hover:text-pine-night dark:hover:text-cream hover:bg-black/5 dark:hover:bg-white/8 transition-colors shrink-0"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleLike(track);
                          }}
                          disabled={likingTrackId === track.id}
                          aria-label={
                            liked
                              ? `Прибрати «${track.title}» з вподобаних`
                              : `Додати «${track.title}» до вподобаних`
                          }
                          title={liked ? 'Вподобано' : 'Вподобати'}
                          className="inline-flex items-center gap-1 min-h-[32px] px-2 rounded-md text-xs font-mono tabular-nums text-ink-muted dark:text-parchment/80 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer shrink-0 disabled:opacity-40"
                        >
                          <Heart
                            className={`w-3.5 h-3.5 transition-colors ${
                              liked
                                ? 'text-rose-500 fill-rose-500'
                                : 'opacity-65 hover:opacity-100 hover:text-rose-500'
                            }`}
                            aria-hidden="true"
                          />
                          <span>{likes}</span>
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-5 sm:px-6 py-3 border-t border-black/8 dark:border-white/10 flex items-center justify-between gap-3 text-xs text-ink-muted dark:text-parchment/70 bg-paper/90 dark:bg-night-panel/90 shrink-0">
          <span>
            Усього у списку: <strong>{displayedTracks.length}</strong> пісень
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg font-medium text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-black/5 dark:hover:bg-white/8 transition-colors cursor-pointer"
          >
            Закрити
          </button>
        </div>
      </m.div>
    </div>,
    document.body
  );
});
