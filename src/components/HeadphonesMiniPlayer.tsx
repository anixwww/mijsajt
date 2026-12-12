import {
  Headphones,
  Heart,
  Music,
  Pause,
  Play,
  Repeat,
  Repeat1,
  SkipBack,
  SkipForward,
  X,
} from 'lucide-react';
import { memo } from 'react';
import type { Song } from '../types.ts';
import { triggerHapticFeedback } from '../utils/haptics.ts';
import { primeAudioSessionOnGesture } from '../utils/songsPlayerBridge.ts';

interface HeadphonesMiniPlayerProps {
  activeSong?: Song | null;
  songPlaylist?: Song[];
  isPlaying?: boolean;
  isLoopingSong?: boolean;
  songsAriaExpanded?: boolean;
  wideOnMobile?: boolean;
  fullWidth?: boolean;
  onOpenSongs?: () => void;
  onPlaySong?: (song: Song, playlist: Song[]) => void;
  onPause?: () => void;
  onStopSong?: () => void;
  onToggleLoopSong?: (songId?: string) => void;
  onToggleSongLike?: (song: Song) => void;
}

const playerControlClass =
  'inline-flex h-7 w-7 min-[360px]:h-8 min-[360px]:w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-xl bg-transparent text-ink-muted transition-colors hover:bg-black/[0.06] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 dark:text-parchment/50 dark:hover:bg-white/[0.08] dark:hover:text-white cursor-pointer';

export const HeadphonesMiniPlayer = memo(function HeadphonesMiniPlayer({
  activeSong = null,
  songPlaylist = [],
  isPlaying = false,
  isLoopingSong = false,
  songsAriaExpanded = false,
  wideOnMobile = false,
  fullWidth = false,
  onOpenSongs,
  onPlaySong,
  onPause,
  onStopSong,
  onToggleLoopSong,
  onToggleSongLike,
}: HeadphonesMiniPlayerProps) {
  const effectivePlaylist =
    songPlaylist.length > 0 ? songPlaylist : activeSong ? [activeSong] : [];
  const activeSongIdx = activeSong
    ? (() => {
        const byRef = effectivePlaylist.indexOf(activeSong);
        if (byRef >= 0) return byRef;
        const byId = effectivePlaylist.findIndex((item) => item.id === activeSong.id);
        if (byId >= 0) return byId;
        if (activeSong.soundcloudUrl) {
          return effectivePlaylist.findIndex((item) => item.soundcloudUrl === activeSong.soundcloudUrl);
        }
        return -1;
      })()
    : -1;
  const canStepSong = effectivePlaylist.length > 1 && activeSongIdx >= 0;
  const stretchFullWidth = Boolean(activeSong && (fullWidth || wideOnMobile));

  const stepSong = (direction: -1 | 1) => {
    if (!canStepSong) return;
    triggerHapticFeedback(10);
    primeAudioSessionOnGesture();
    const nextIdx = (activeSongIdx + direction + effectivePlaylist.length) % effectivePlaylist.length;
    onPlaySong?.(effectivePlaylist[nextIdx], effectivePlaylist);
  };

  return (
    <div
      className={
        stretchFullWidth
          ? 'flex w-full min-w-0 items-center gap-1.5 sm:gap-2'
          : 'inline-flex min-w-0 max-w-full items-center gap-1.5 sm:gap-2'
      }
    >
      <button
        type="button"
        onClick={() => {
          triggerHapticFeedback(10);
          onOpenSongs?.();
        }}
        aria-expanded={songsAriaExpanded}
        aria-label="Відкрити розділ пісень"
        title={activeSong ? `Пісні · ${activeSong.title}` : 'Пісні'}
        className={`inline-flex h-8 w-8 min-[360px]:h-9 min-[360px]:w-9 shrink-0 items-center justify-center rounded-xl transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
          activeSong && isPlaying
            ? 'bg-black/[0.06] text-ink dark:bg-white/[0.1] dark:text-white'
            : 'bg-transparent text-ink-muted hover:bg-black/[0.05] hover:text-ink dark:text-parchment dark:hover:bg-white/[0.07] dark:hover:text-cream'
        }`}
      >
        <Headphones className="h-[18px] w-[18px]" strokeWidth={1.9} />
      </button>

      {activeSong && (
        <div
          role="group"
          aria-label={`Мініплеєр: ${activeSong.title}`}
          className={`relative flex min-w-0 items-center justify-between gap-1 sm:gap-1.5 md:gap-2 overflow-hidden rounded-2xl border border-black/[0.07] bg-white/95 p-1 sm:p-1.5 shadow-[0_4px_18px_-10px_rgba(20,30,25,0.32)] backdrop-blur-sm sm:backdrop-blur-md dark:border-white/[0.09] dark:bg-night-card/95 dark:shadow-black/25 ${
            stretchFullWidth ? 'w-full flex-1' : 'max-w-[calc(100vw-60px)]'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              triggerHapticFeedback(10);
              onOpenSongs?.();
            }}
            title={`${activeSong.title} — ${activeSong.artist}`}
            aria-label={`Відкрити пісню: ${activeSong.title}`}
            className={`group/track flex min-w-0 items-center gap-2 sm:gap-2.5 overflow-hidden rounded-xl p-0.5 pr-1 text-left transition-colors hover:bg-black/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 dark:hover:bg-white/[0.06] cursor-pointer ${
              stretchFullWidth ? 'flex-1' : 'max-w-[110px] sm:max-w-[200px]'
            }`}
          >
            <span className="relative inline-flex h-7 w-7 min-[360px]:h-8 min-[360px]:w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gradient-to-br from-emerald-600/20 via-emerald-500/10 to-amber-400/20 text-emerald-800 dark:from-emerald-300/20 dark:via-emerald-400/10 dark:to-amber-200/15 dark:text-emerald-200">
              {activeSong.artworkUrl ? (
                <img
                  src={activeSong.artworkUrl}
                  alt=""
                  className="absolute inset-0 h-full w-full object-cover"
                  onError={(event) => {
                    event.currentTarget.style.display = 'none';
                  }}
                />
              ) : (
                <Music className="h-4 w-4" strokeWidth={1.8} />
              )}
              {isPlaying && (
                <span className="absolute inset-0 flex items-center justify-center gap-[2px] bg-black/35">
                  <span className="h-2 w-[2px] animate-pulse rounded-full bg-white [animation-delay:-180ms]" />
                  <span className="h-3.5 w-[2px] animate-pulse rounded-full bg-white" />
                  <span className="h-2.5 w-[2px] animate-pulse rounded-full bg-white [animation-delay:-360ms]" />
                </span>
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[11px] font-semibold leading-4 text-ink dark:text-cream sm:text-xs md:text-[13px]">
                {activeSong.title}
              </span>
              <span className="block truncate text-[10px] leading-3.5 text-ink-muted dark:text-parchment/70 sm:text-[11px]">
                {activeSong.artist}
              </span>
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
            <span
              aria-hidden="true"
              className="mx-0.5 sm:mx-1 h-5 sm:h-6 w-px shrink-0 bg-black/[0.08] dark:bg-white/[0.1]"
            />

            {canStepSong && (
              <button
                type="button"
                onClick={() => stepSong(-1)}
                aria-label="Попередня пісня"
                title="Попередня пісня"
                className={`${playerControlClass} hidden sm:inline-flex`}
              >
                <SkipBack className="h-4 w-4" strokeWidth={1.9} />
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                triggerHapticFeedback(10);
                if (isPlaying) {
                  onPause?.();
                } else {
                  primeAudioSessionOnGesture();
                  onPlaySong?.(activeSong, effectivePlaylist);
                }
              }}
              aria-pressed={isPlaying}
              aria-label={isPlaying ? 'Пауза' : 'Відтворити'}
              title={isPlaying ? 'Пауза' : 'Відтворити'}
              className={`inline-flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-xl shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:ring-offset-2 active:scale-95 dark:focus-visible:ring-offset-night-card cursor-pointer ${
                isPlaying
                  ? 'bg-ink text-paper hover:bg-ink/90 dark:bg-white dark:text-night dark:hover:bg-white/90'
                  : 'bg-black/[0.06] text-ink-muted hover:bg-black/[0.1] dark:bg-white/[0.08] dark:text-parchment/55 dark:hover:bg-white/[0.14] dark:hover:text-white'
              }`}
            >
              {isPlaying ? (
                <Pause className="h-4 w-4 fill-current" strokeWidth={1.8} />
              ) : (
                <Play className="ml-0.5 h-4 w-4 fill-current" strokeWidth={1.8} />
              )}
            </button>

            {canStepSong && (
              <button
                type="button"
                onClick={() => stepSong(1)}
                aria-label="Наступна пісня"
                title="Наступна пісня"
                className={playerControlClass}
              >
                <SkipForward className="h-4 w-4" strokeWidth={1.9} />
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                triggerHapticFeedback(8);
                onToggleLoopSong?.(activeSong.id);
              }}
              aria-pressed={isLoopingSong}
              aria-label={isLoopingSong ? 'Вимкнути зациклення' : 'Зациклити пісню'}
              title={isLoopingSong ? 'Зациклення увімкнено' : 'Зациклити пісню'}
              className={`${playerControlClass} ${
                isLoopingSong
                  ? 'bg-black/[0.06] text-ink hover:bg-black/[0.1] dark:bg-white/[0.1] dark:text-white dark:hover:bg-white/[0.16]'
                  : ''
              }`}
            >
              {isLoopingSong ? (
                <Repeat1 className="h-4 w-4" strokeWidth={1.9} />
              ) : (
                <Repeat className="h-4 w-4" strokeWidth={1.9} />
              )}
            </button>

            {onToggleSongLike && (
              <button
                type="button"
                onClick={() => {
                  triggerHapticFeedback(12);
                  onToggleSongLike(activeSong);
                }}
                aria-pressed={Boolean(activeSong.likedByMe)}
                aria-label={activeSong.likedByMe ? 'Прибрати з Вподобаного' : 'Вподобати пісню'}
                title={activeSong.likedByMe ? 'Вподобано' : 'Вподобати пісню'}
                className={`${playerControlClass} ${
                  activeSong.likedByMe
                    ? 'bg-black/[0.06] text-ink hover:bg-black/[0.1] dark:bg-white/[0.1] dark:text-white dark:hover:bg-white/[0.16]'
                    : ''
                }`}
              >
                <Heart className={`h-4 w-4 ${activeSong.likedByMe ? 'fill-current' : ''}`} strokeWidth={1.9} />
              </button>
            )}

            {onStopSong && (
              <button
                type="button"
                onClick={() => {
                  triggerHapticFeedback(8);
                  onStopSong();
                }}
                aria-label="Закрити мініплеєр"
                title="Зупинити відтворення"
                className={playerControlClass}
              >
                <X className="h-4 w-4" strokeWidth={1.9} />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
