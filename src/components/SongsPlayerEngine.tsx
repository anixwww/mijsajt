import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Heart,
  Loader2,
  Music,
  Pause,
  Play,
  X,
} from 'lucide-react';
import type { Song } from '../types.ts';
import {
  formatDurationMs,
  getSoundCloudPlayerSrc,
  loadSoundCloudWidgetApi,
  type SCPlayProgressPayload,
  type SCWidgetInstance,
} from '../utils/soundcloudWidget.ts';
import {
  notifyAudioPlaybackStarted,
  notifyAudioPlaybackStopped,
  registerAudioPlayback,
} from '../utils/audioPlaybackBus.ts';
import { triggerHapticFeedback } from '../utils/haptics.ts';
import { useOnlineStatus } from '../hooks/useOnlineStatus.ts';

interface SongsPlayerEngineProps {
  activeSong: Song | null;
  playlist: Song[];
  isPlaying: boolean;
  onPlaySong: (song: Song, playlist: Song[]) => void;
  onPause: () => void;
  onStop: () => void;
  onLikeToggle?: (song: Song) => void;
}

export const SongsPlayerEngine = memo(function SongsPlayerEngine({
  activeSong,
  playlist,
  isPlaying,
  onPlaySong,
  onPause,
  onStop,
  onLikeToggle,
}: SongsPlayerEngineProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const widgetRef = useRef<SCWidgetInstance | null>(null);
  const widgetReadyRef = useRef(false);
  const pendingPlayRef = useRef(false);

  const isPlayingRef = useRef(isPlaying);
  const playlistRef = useRef(playlist);
  const onPlaySongRef = useRef(onPlaySong);
  const onPauseRef = useRef(onPause);

  isPlayingRef.current = isPlaying;
  playlistRef.current = playlist;
  onPlaySongRef.current = onPlaySong;
  onPauseRef.current = onPause;

  const [isLoading, setIsLoading] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [artworkFailed, setArtworkFailed] = useState(false);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const isOnline = useOnlineStatus();

  const activeIndex = useMemo(() => {
    if (!activeSong) return -1;
    return playlist.findIndex((s) => s.id === activeSong.id);
  }, [activeSong, playlist]);

  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;

  const targetEmbedUrl = activeSong?.embedTargetUrl || activeSong?.soundcloudUrl || '';
  const playerSrc = useMemo(
    () => (activeSong && targetEmbedUrl ? getSoundCloudPlayerSrc(targetEmbedUrl, true) : ''),
    [activeSong?.id, targetEmbedUrl]
  );

  useEffect(() => {
    const unregister = registerAudioPlayback('songs_player', () => {
      onPauseRef.current();
    });
    return unregister;
  }, []);

  useEffect(() => {
    setArtworkFailed(false);
    setPositionMs(0);
    setDurationMs(0);
    setPlayerError(null);
    if (!activeSong) {
      pendingPlayRef.current = false;
      setIsLoading(false);
      return;
    }
    if (!playerSrc) {
      pendingPlayRef.current = false;
      setIsLoading(false);
      setPlayerError('Некоректне посилання SoundCloud для відтворення.');
      return;
    }
    pendingPlayRef.current = isPlayingRef.current;
    setIsLoading(isPlayingRef.current);
  }, [activeSong?.id, playerSrc]);

  useEffect(() => {
    if (!activeSong?.id || !playerSrc) return;
    let cancelled = false;
    let widget: SCWidgetInstance | null = null;
    let playCheckTimer: number | null = null;

    loadSoundCloudWidgetApi()
      .then((WidgetFactory) => {
        if (cancelled || !iframeRef.current) return;
        widget = WidgetFactory(iframeRef.current);
        widgetRef.current = widget;

        widget.bind(WidgetFactory.Events.READY, () => {
          if (cancelled || !widget) return;
          widgetReadyRef.current = true;
          widget.setVolume(90);
          widget.getDuration((durPayload) => {
            const dur = Number(durPayload);
            if (!cancelled && Number.isFinite(dur) && dur > 0) setDurationMs(dur);
          });

          const shouldPlay = pendingPlayRef.current || isPlayingRef.current;
          pendingPlayRef.current = false;

          if (!shouldPlay) {
            setIsLoading(false);
            try {
              widget.pause();
            } catch {}
            return;
          }

          widget.isPaused((paused) => {
            if (cancelled || !widget) return;
            if (!paused) {
              setIsLoading(false);
              setPlayerError(null);
              notifyAudioPlaybackStarted('songs_player');
              return;
            }
            try {
              widget.play();
              playCheckTimer = window.setTimeout(() => {
                if (cancelled || !widget) return;
                widget.isPaused((stillPaused) => {
                  if (cancelled) return;
                  if (stillPaused && isPlayingRef.current) {
                    setIsLoading(false);
                    onPauseRef.current();
                  }
                });
              }, 3500);
            } catch {
              setIsLoading(false);
              setPlayerError('Не вдалося запустити трек.');
            }
          });
        });

        widget.bind(WidgetFactory.Events.PLAY, () => {
          if (cancelled || !widget) return;
          if (playCheckTimer !== null) {
            window.clearTimeout(playCheckTimer);
            playCheckTimer = null;
          }
          setIsLoading(false);
          setPlayerError(null);
          notifyAudioPlaybackStarted('songs_player');
          widget.getDuration((durPayload) => {
            const dur = Number(durPayload);
            if (!cancelled && Number.isFinite(dur) && dur > 0) setDurationMs(dur);
          });
        });

        widget.bind(WidgetFactory.Events.PAUSE, () => {
          if (cancelled) return;
          setIsLoading(false);
          notifyAudioPlaybackStopped('songs_player');
        });

        widget.bind(WidgetFactory.Events.FINISH, () => {
          if (cancelled) return;
          if (playCheckTimer !== null) {
            window.clearTimeout(playCheckTimer);
            playCheckTimer = null;
          }
          setPositionMs(0);
          const currentIdx = activeIndexRef.current;
          const currentPlaylist = playlistRef.current;
          if (currentIdx >= 0 && currentIdx + 1 < currentPlaylist.length) {
            const nextSong = currentPlaylist[currentIdx + 1];
            onPlaySongRef.current(nextSong, currentPlaylist);
          } else {
            onPauseRef.current();
          }
        });

        widget.bind(WidgetFactory.Events.PLAY_PROGRESS, (payload: unknown) => {
          if (cancelled || !payload || typeof payload !== 'object') return;
          const p = payload as SCPlayProgressPayload;
          if (Number.isFinite(p.currentPosition)) {
            setPositionMs(p.currentPosition);
          }
        });

        widget.bind(WidgetFactory.Events.ERROR, () => {
          if (cancelled) return;
          if (playCheckTimer !== null) {
            window.clearTimeout(playCheckTimer);
            playCheckTimer = null;
          }
          pendingPlayRef.current = false;
          setIsLoading(false);
          setPlayerError('Помилка плеєра SoundCloud.');
        });
      })
      .catch(() => {
        if (cancelled) return;
        pendingPlayRef.current = false;
        setIsLoading(false);
        setPlayerError('Не вдалося завантажити SoundCloud API.');
      });

    return () => {
      cancelled = true;
      if (playCheckTimer !== null) {
        window.clearTimeout(playCheckTimer);
        playCheckTimer = null;
      }
      widgetReadyRef.current = false;
      try {
        widget?.pause();
      } catch {}
      widgetRef.current = null;
    };
  }, [activeSong?.id, playerSrc]);

  useEffect(() => {
    if (!activeSong) return;
    const w = widgetRef.current;
    if (!w || !widgetReadyRef.current) {
      pendingPlayRef.current = isPlaying;
      if (!isPlaying) {
        setIsLoading(false);
      }
      return;
    }
    try {
      if (isPlaying) {
        setPlayerError(null);
        w.isPaused((paused) => {
          if (paused && isPlayingRef.current) {
            setIsLoading(true);
            try {
              w.play();
            } catch {
              setIsLoading(false);
            }
          } else {
            setIsLoading(false);
          }
        });
      } else {
        pendingPlayRef.current = false;
        setIsLoading(false);
        w.pause();
      }
    } catch {}
  }, [activeSong?.id, isPlaying]);

  const handleTogglePlay = () => {
    triggerHapticFeedback(10);
    if (isPlaying) {
      if (widgetRef.current && widgetReadyRef.current) {
        try {
          widgetRef.current.pause();
        } catch {}
      }
      onPause();
    } else if (activeSong) {
      if (!isOnline) {
        setPlayerError('Потрібне підключення до інтернету.');
        return;
      }
      if (widgetRef.current && widgetReadyRef.current) {
        try {
          setIsLoading(true);
          widgetRef.current.play();
        } catch {}
      }
      onPlaySong(activeSong, playlist);
    }
  };

  const handleSeek = (nextMs: number) => {
    setPositionMs(nextMs);
    if (widgetRef.current && widgetReadyRef.current) {
      try {
        widgetRef.current.seekTo(nextMs);
      } catch {}
    }
  };

  const handleNext = () => {
    if (activeIndex >= 0 && activeIndex + 1 < playlist.length) {
      triggerHapticFeedback(10);
      onPlaySong(playlist[activeIndex + 1], playlist);
    }
  };

  const handlePrev = () => {
    if (activeIndex > 0) {
      triggerHapticFeedback(10);
      onPlaySong(playlist[activeIndex - 1], playlist);
    }
  };

  if (!activeSong) return null;

  const progressPct =
    durationMs > 0 ? Math.min(100, Math.max(0, (positionMs / durationMs) * 100)) : 0;

  return (
    <>
      {playerSrc && (
        <div aria-hidden="true" className="fixed bottom-0 right-0 w-[300px] h-[166px] opacity-[0.01] pointer-events-none -z-10">
          <iframe
            key={`${activeSong.id}:${playerSrc}`}
            ref={iframeRef}
            title={`${activeSong.title} — SoundCloud`}
            src={playerSrc}
            allow="autoplay; encrypted-media"
            tabIndex={-1}
            className="w-full h-[166px] border-0 block"
          />
        </div>
      )}

      {/* Sticky Bottom Player Bar */}
      <div className="fixed bottom-3 left-3 right-3 sm:left-6 sm:right-6 max-w-4xl mx-auto z-50 bg-paper/95 dark:bg-night-panel/95 backdrop-blur-md border border-ink/12 dark:border-white/15 rounded-2xl shadow-[0_16px_40px_-20px_rgba(17,30,22,0.35)] dark:shadow-[0_20px_48px_-20px_rgba(0,0,0,0.8)] px-4 py-3 flex flex-col gap-2 transition-all">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={handleTogglePlay}
              aria-label={isPlaying ? 'Пауза' : 'Відтворити'}
              className="w-10 h-10 rounded-xl bg-amber-600 hover:bg-amber-700 text-white flex items-center justify-center shrink-0 shadow-xs transition-transform active:scale-95 cursor-pointer"
            >
              {isLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>

            {activeSong.artworkUrl && !artworkFailed ? (
              <img
                src={activeSong.artworkUrl}
                alt=""
                onError={() => setArtworkFailed(true)}
                className="w-10 h-10 rounded-xl object-cover shrink-0 bg-ink/10"
              />
            ) : (
              <div className="w-10 h-10 rounded-xl bg-amber-500/12 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                <Music className="w-4 h-4" />
              </div>
            )}

            <div className="min-w-0 flex-1">
              <p className="text-xs sm:text-[13px] font-semibold text-pine-night dark:text-paper truncate">
                {activeSong.title}
              </p>
              <p className="text-[11px] text-ink-muted dark:text-parchment/70 truncate">
                {activeSong.artist} · SoundCloud
                {playlist.length > 1 && activeIndex >= 0 ? ` · ${activeIndex + 1}/${playlist.length}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {playlist.length > 1 && (
              <>
                <button
                  type="button"
                  disabled={activeIndex <= 0}
                  onClick={handlePrev}
                  aria-label="Попередня пісня"
                  title="Попередня"
                  className="w-8 h-8 rounded-xl flex items-center justify-center text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10 transition-colors disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={activeIndex < 0 || activeIndex + 1 >= playlist.length}
                  onClick={handleNext}
                  aria-label="Наступна пісня"
                  title="Наступна"
                  className="w-8 h-8 rounded-xl flex items-center justify-center text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10 transition-colors disabled:opacity-40 cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </>
            )}

            {onLikeToggle && (
              <button
                type="button"
                onClick={() => onLikeToggle(activeSong)}
                aria-label={activeSong.likedByMe ? 'Вподобано' : 'Вподобати'}
                className={`w-8 h-8 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                  activeSong.likedByMe
                    ? 'text-rose-500 bg-rose-500/10'
                    : 'text-ink-muted dark:text-parchment/70 hover:text-rose-500 hover:bg-ink/[0.06] dark:hover:bg-white/10'
                }`}
              >
                <Heart className={`w-4 h-4 ${activeSong.likedByMe ? 'fill-current' : ''}`} />
              </button>
            )}

            <a
              href={activeSong.soundcloudUrl}
              target="_blank"
              rel="noopener noreferrer"
              title="Відкрити на SoundCloud"
              className="w-8 h-8 rounded-xl flex items-center justify-center text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10 transition-colors"
            >
              <ExternalLink className="w-4 h-4" />
            </a>

            <button
              type="button"
              onClick={onStop}
              aria-label="Закрити плеєр"
              title="Закрити"
              className="w-8 h-8 rounded-xl flex items-center justify-center text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Progress bar */}
        {(durationMs > 0 || isPlaying) && (
          <div className="flex items-center gap-2.5 px-1">
            <span className="font-mono text-[10px] tabular-nums text-ink-muted dark:text-parchment/70 w-9">
              {formatDurationMs(positionMs)}
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(durationMs, 1000)}
              value={Math.min(positionMs, Math.max(durationMs, 1000))}
              onChange={(e) => handleSeek(Number(e.target.value))}
              aria-label="Перемотати трек"
              style={{
                background: `linear-gradient(to right, #d97706 ${progressPct}%, rgba(120,120,114,0.22) ${progressPct}%)`,
              }}
              className="flex-1 h-1.5 rounded-full appearance-none cursor-pointer accent-amber-600"
            />
            <span className="font-mono text-[10px] tabular-nums text-ink-muted dark:text-parchment/70 w-9 text-right">
              {formatDurationMs(durationMs)}
            </span>
          </div>
        )}

        {playerError && (
          <p className="text-[11px] text-rose-600 dark:text-rose-400 px-1">{playerError}</p>
        )}
      </div>
    </>
  );
});
