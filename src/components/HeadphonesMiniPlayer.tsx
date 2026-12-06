import {
  Headphones,
  Heart,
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
  onOpenSongs?: () => void;
  onPlaySong?: (song: Song, playlist: Song[]) => void;
  onPause?: () => void;
  onStopSong?: () => void;
  onToggleLoopSong?: (songId?: string) => void;
  onToggleSongLike?: (song: Song) => void;
}

export const HeadphonesMiniPlayer = memo(function HeadphonesMiniPlayer({
  activeSong = null,
  songPlaylist = [],
  isPlaying = false,
  isLoopingSong = false,
  songsAriaExpanded = false,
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
    ? effectivePlaylist.findIndex(
        (item) =>
          item.id === activeSong.id ||
          (Boolean(activeSong.soundcloudUrl) &&
            item.soundcloudUrl === activeSong.soundcloudUrl)
      )
    : -1;
  const canStepSong = effectivePlaylist.length > 1 && activeSongIdx >= 0;

  return (
    <div className="inline-flex items-center gap-1 sm:gap-1.5 min-w-0 max-w-full bg-transparent border-0 p-0">
      <button
        type="button"
        onClick={() => {
          triggerHapticFeedback(10);
          onOpenSongs?.();
        }}
        aria-expanded={songsAriaExpanded}
        aria-label="Відкрити розділ пісень"
        title={activeSong ? `Пісні · ${activeSong.title}` : 'Пісні'}
        className={`relative touch-surface inline-flex items-center justify-center p-0.5 transition-colors duration-150 cursor-pointer shrink-0 bg-transparent border-0 ${
          activeSong && isPlaying
            ? 'text-emerald-600 dark:text-emerald-400 hover:text-emerald-500 dark:hover:text-emerald-300'
            : 'text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
        }`}
      >
        <Headphones className="w-[18px] h-[18px]" strokeWidth={1.9} />
      </button>

      {activeSong && (
        <div
          role="group"
          aria-label={`Мініплеєр: ${activeSong.title}`}
          className="inline-flex items-center gap-0.5 min-w-0 bg-transparent border-0 p-0"
        >
          <button
            type="button"
            onClick={() => {
              triggerHapticFeedback(10);
              onOpenSongs?.();
            }}
            title={`${activeSong.title} — ${activeSong.artist}`}
            className="max-w-[92px] sm:max-w-[160px] truncate text-xs font-medium text-pine-night/85 dark:text-cream/85 hover:text-pine-night dark:hover:text-white px-0.5 bg-transparent border-0 transition-colors cursor-pointer text-left"
          >
            {activeSong.title}
          </button>

          {canStepSong && (
            <button
              type="button"
              onClick={() => {
                triggerHapticFeedback(10);
                primeAudioSessionOnGesture();
                const prevIdx =
                  (activeSongIdx - 1 + effectivePlaylist.length) % effectivePlaylist.length;
                onPlaySong?.(effectivePlaylist[prevIdx], effectivePlaylist);
              }}
              aria-label="Попередня пісня"
              title="Попередня пісня"
              className="w-7 h-7 sm:w-8 sm:h-8 bg-transparent border-0 inline-flex items-center justify-center text-ink-muted dark:text-parchment/80 hover:text-ink dark:hover:text-white transition-colors cursor-pointer shrink-0"
            >
              <SkipBack className="w-[18px] h-[18px]" strokeWidth={1.9} />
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
            aria-label={isPlaying ? 'Пауза' : 'Старт'}
            title={`${isPlaying ? 'Пауза' : 'Старт'} · ${activeSong.title} — ${activeSong.artist}`}
            className={`w-7 h-7 sm:w-8 sm:h-8 bg-transparent border-0 inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
              isPlaying
                ? 'text-emerald-600 dark:text-emerald-400 hover:text-emerald-500 dark:hover:text-emerald-300'
                : 'text-ink dark:text-cream hover:text-emerald-600 dark:hover:text-emerald-300'
            }`}
          >
            {isPlaying ? (
              <Pause className="w-[18px] h-[18px] fill-current" strokeWidth={1.9} />
            ) : (
              <Play className="w-[18px] h-[18px] fill-current ml-0.5" strokeWidth={1.9} />
            )}
          </button>

          {canStepSong && (
            <button
              type="button"
              onClick={() => {
                triggerHapticFeedback(10);
                primeAudioSessionOnGesture();
                const nextIdx = (activeSongIdx + 1) % effectivePlaylist.length;
                onPlaySong?.(effectivePlaylist[nextIdx], effectivePlaylist);
              }}
              aria-label="Наступна пісня"
              title="Наступна пісня"
              className="w-7 h-7 sm:w-8 sm:h-8 bg-transparent border-0 inline-flex items-center justify-center text-ink-muted dark:text-parchment/80 hover:text-ink dark:hover:text-white transition-colors cursor-pointer shrink-0"
            >
              <SkipForward className="w-[18px] h-[18px]" strokeWidth={1.9} />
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
            className={`w-7 h-7 sm:w-8 sm:h-8 bg-transparent border-0 inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
              isLoopingSong
                ? 'text-amber-600 dark:text-amber-300 hover:text-amber-500'
                : 'text-ink-muted dark:text-parchment/80 hover:text-ink dark:hover:text-white'
            }`}
          >
            {isLoopingSong ? (
              <Repeat1 className="w-[18px] h-[18px]" strokeWidth={1.9} />
            ) : (
              <Repeat className="w-[18px] h-[18px]" strokeWidth={1.9} />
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
              aria-label={
                activeSong.likedByMe ? 'Прибрати з Вподобано' : 'Вподобати пісню'
              }
              title={activeSong.likedByMe ? 'Вподобано' : 'Вподобати пісню'}
              className={`w-7 h-7 sm:w-8 sm:h-8 bg-transparent border-0 inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                activeSong.likedByMe
                  ? 'text-rose-500 hover:text-rose-400'
                  : 'text-ink-muted dark:text-parchment/80 hover:text-rose-500 dark:hover:text-rose-400'
              }`}
            >
              <Heart
                className={`w-[18px] h-[18px] ${activeSong.likedByMe ? 'fill-current' : ''}`}
                strokeWidth={1.9}
              />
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
              title="Зупинити"
              className="w-7 h-7 sm:w-8 sm:h-8 bg-transparent border-0 inline-flex items-center justify-center text-ink-muted/65 dark:text-parchment/60 hover:text-ink dark:hover:text-white transition-colors cursor-pointer shrink-0"
            >
              <X className="w-[18px] h-[18px]" strokeWidth={1.9} />
            </button>
          )}
        </div>
      )}
    </div>
  );
});
