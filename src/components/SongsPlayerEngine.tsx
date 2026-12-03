import { memo, useEffect, useMemo, useRef } from 'react';
import type { Song } from '../types.ts';
import {
  getSoundCloudPlayerSrc,
  loadSoundCloudWidgetApi,
  type SCWidgetInstance,
} from '../utils/soundcloudWidget.ts';
import {
  notifyAudioPlaybackStarted,
  notifyAudioPlaybackStopped,
  registerAudioPlayback,
} from '../utils/audioPlaybackBus.ts';

interface SongsPlayerEngineProps {
  activeSong: Song | null;
  playlist: Song[];
  isPlaying: boolean;
  isLooping?: boolean;
  onPlaySong: (song: Song, playlist: Song[]) => void;
  onPause: () => void;
  onStop?: () => void;
  onLikeToggle?: (song: Song) => void;
}

export const SongsPlayerEngine = memo(function SongsPlayerEngine({
  activeSong,
  playlist,
  isPlaying,
  isLooping = false,
  onPlaySong,
  onPause,
}: SongsPlayerEngineProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const widgetRef = useRef<SCWidgetInstance | null>(null);
  const widgetReadyRef = useRef(false);
  const pendingPlayRef = useRef(false);

  const isPlayingRef = useRef(isPlaying);
  const isLoopingRef = useRef(isLooping);
  const playlistRef = useRef(playlist);
  const onPlaySongRef = useRef(onPlaySong);
  const onPauseRef = useRef(onPause);

  isPlayingRef.current = isPlaying;
  isLoopingRef.current = isLooping;
  playlistRef.current = playlist;
  onPlaySongRef.current = onPlaySong;
  onPauseRef.current = onPause;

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
    if (!activeSong || !playerSrc) {
      pendingPlayRef.current = false;
      return;
    }
    pendingPlayRef.current = isPlayingRef.current;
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

          const shouldPlay = pendingPlayRef.current || isPlayingRef.current;
          pendingPlayRef.current = false;

          if (!shouldPlay) {
            try {
              widget.pause();
            } catch {}
            return;
          }

          widget.isPaused((paused) => {
            if (cancelled || !widget) return;
            if (!paused) {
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
                    onPauseRef.current();
                  }
                });
              }, 3500);
            } catch {
              // Ignore widget autoplay restriction errors
            }
          });
        });

        widget.bind(WidgetFactory.Events.PLAY, () => {
          if (cancelled) return;
          if (playCheckTimer !== null) {
            window.clearTimeout(playCheckTimer);
            playCheckTimer = null;
          }
          notifyAudioPlaybackStarted('songs_player');
        });

        widget.bind(WidgetFactory.Events.PAUSE, () => {
          if (cancelled) return;
          notifyAudioPlaybackStopped('songs_player');
        });

        widget.bind(WidgetFactory.Events.FINISH, () => {
          if (cancelled) return;
          if (playCheckTimer !== null) {
            window.clearTimeout(playCheckTimer);
            playCheckTimer = null;
          }
          if (isLoopingRef.current && widget) {
            try {
              widget.seekTo(0);
              widget.play();
            } catch {}
            return;
          }
          const currentIdx = activeIndexRef.current;
          const currentPlaylist = playlistRef.current;
          if (currentIdx >= 0 && currentIdx + 1 < currentPlaylist.length) {
            const nextSong = currentPlaylist[currentIdx + 1];
            onPlaySongRef.current(nextSong, currentPlaylist);
          } else {
            onPauseRef.current();
          }
        });

        widget.bind(WidgetFactory.Events.ERROR, () => {
          if (cancelled) return;
          if (playCheckTimer !== null) {
            window.clearTimeout(playCheckTimer);
            playCheckTimer = null;
          }
          pendingPlayRef.current = false;
        });
      })
      .catch(() => {
        if (cancelled) return;
        pendingPlayRef.current = false;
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
      return;
    }
    try {
      if (isPlaying) {
        w.isPaused((paused) => {
          if (paused && isPlayingRef.current) {
            try {
              w.play();
            } catch {}
          }
        });
      } else {
        pendingPlayRef.current = false;
        w.pause();
      }
    } catch {}
  }, [activeSong?.id, isPlaying]);

  if (!activeSong || !playerSrc) return null;

  return (
    <div
      aria-hidden="true"
      className="fixed bottom-0 right-0 w-[300px] h-[166px] opacity-[0.01] pointer-events-none -z-10"
    >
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
  );
});
