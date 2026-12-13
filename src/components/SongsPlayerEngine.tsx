import {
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
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Song } from '../types.ts';
import { useUiStore } from '../store/useUiStore.ts';
import {
  getLoadedSoundCloudWidgetApi,
  getSoundCloudPlayerSrc,
  loadSoundCloudWidgetApi,
  unwrapSoundCloudTrackUrl,
  type SCWidgetInstance,
  type SCWidgetNamespace,
} from '../utils/soundcloudWidget.ts';
import {
  notifyAudioPlaybackStarted,
  notifyAudioPlaybackStopped,
  registerAudioPlayback,
} from '../utils/audioPlaybackBus.ts';
import {
  primeAudioSessionOnGesture,
  registerSongsPlayerDriver,
} from '../utils/songsPlayerBridge.ts';
import {
  findSongIndexInPlaylist,
  getNextSongInPlaylist,
  getPreviousSongInPlaylist,
  isNearTrackEnd,
} from '../utils/songPlayerHelpers.ts';
import { triggerHapticFeedback } from '../utils/haptics.ts';

interface SongsPlayerEngineProps {
  activeSong: Song | null;
  playlist: Song[];
  isPlaying: boolean;
  isLooping?: boolean;
  onPlaySong: (song: Song, playlist: Song[]) => void;
  onPause: () => void;
  onStop?: () => void;
  onToggleLoop?: (songId?: string) => void;
  onLikeToggle?: (song: Song) => void;
  hideFloatingBar?: boolean;
}

const AUTOPLAY_VERIFY_MS = 3800;
const READY_TIMEOUT_MS = 5500;

const WIDGET_LOAD_OPTIONS = {
  hide_related: true,
  show_comments: false,
  show_user: true,
  show_reposts: false,
  show_teaser: false,
  show_artwork: true,
  visual: false,
  buying: false,
  sharing: false,
  download: false,
} as const;

export const SongsPlayerEngine = memo(function SongsPlayerEngine({
  activeSong,
  playlist,
  isPlaying,
  isLooping = false,
  onPlaySong,
  onPause,
  onStop,
  onToggleLoop,
  onLikeToggle,
  hideFloatingBar = false,
}: SongsPlayerEngineProps) {
  const prewarmSongUrl = useUiStore((s) => s.prewarmSongUrl);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const widgetRef = useRef<SCWidgetInstance | null>(null);
  const widgetReadyRef = useRef(false);
  const hasPlayedOnceRef = useRef(false);
  const iframeHasEverPlayedRef = useRef(false);
  const unmountingRef = useRef(false);
  const switchingTrackRef = useRef(false);
  const loopRestartingRef = useRef(false);
  const lastLoopRestartAtRef = useRef(0);
  const durationMsRef = useRef(0);
  const lastPositionMsRef = useRef(0);
  const lastRelativePositionRef = useRef(0);
  const switchingMinPosObservedRef = useRef<number | null>(null);
  const durationQueryAttemptedForUrlRef = useRef<string>('');
  const playCheckTimerRef = useRef<number | null>(null);
  const readyTimeoutRef = useRef<number | null>(null);
  const loopVerifyTimerRef = useRef<number | null>(null);
  const loopPlayTimerRef = useRef<number | null>(null);
  const pauseDeferTimerRef = useRef<number | null>(null);
  const eofWatchdogTimerRef = useRef<number | null>(null);
  const loadCallbackRetryTimerRef = useRef<number | null>(null);
  const switchingClearTimerRef = useRef<number | null>(null);
  const playRetryTimersRef = useRef<number[]>([]);
  const loadedEmbedUrlRef = useRef<string>('');
  const autoReloadAttemptedUrlRef = useRef<string>('');
  const syncHandledRef = useRef<{ url: string; ts: number } | null>(null);
  const lastFinishRef = useRef<{ key: string; ts: number } | null>(null);

  const activeSongRef = useRef(activeSong);
  const isPlayingRef = useRef(isPlaying);
  const isLoopingRef = useRef(isLooping);
  const playlistRef = useRef(playlist);
  const onPlaySongRef = useRef(onPlaySong);
  const onPauseRef = useRef(onPause);
  const onStopRef = useRef(onStop);

  const [needsManualPlay, setNeedsManualPlay] = useState(false);
  const [showWidgetPanel, setShowWidgetPanel] = useState(false);
  const [confirmedPlaying, setConfirmedPlaying] = useState(false);
  const confirmedPlayingRef = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  activeSongRef.current = activeSong;
  isPlayingRef.current = isPlaying;
  isLoopingRef.current = isLooping;
  confirmedPlayingRef.current = confirmedPlaying;
  playlistRef.current = playlist;
  onPlaySongRef.current = onPlaySong;
  onPauseRef.current = onPause;
  onStopRef.current = onStop;

  const activeIndex = useMemo(
    () => findSongIndexInPlaylist(activeSong, playlist),
    [activeSong, playlist]
  );

  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;

  const targetEmbedUrl = activeSong?.embedTargetUrl || activeSong?.soundcloudUrl || '';
  const targetEmbedUrlRef = useRef(targetEmbedUrl);
  targetEmbedUrlRef.current = targetEmbedUrl;

  // Persist a single iframe seed URL per mount/reloadNonce so switching songs reuses widget.load()
  const seedUrlRef = useRef<string>('');
  const lastReloadNonceRef = useRef<number>(reloadNonce);
  const initialIframeSrcRef = useRef<string>('');

  if (lastReloadNonceRef.current !== reloadNonce) {
    lastReloadNonceRef.current = reloadNonce;
    seedUrlRef.current = '';
    initialIframeSrcRef.current = '';
    iframeHasEverPlayedRef.current = false;
  }

  const candidateSeed = targetEmbedUrl || prewarmSongUrl || '';
  if (!seedUrlRef.current && candidateSeed) {
    const built = getSoundCloudPlayerSrc(
      candidateSeed,
      Boolean(targetEmbedUrl && isPlaying && candidateSeed === targetEmbedUrl)
    );
    if (built) {
      seedUrlRef.current = candidateSeed;
      initialIframeSrcRef.current = built;
      loadedEmbedUrlRef.current = candidateSeed;
    }
  } else if (reloadNonce > 0 && targetEmbedUrl && !initialIframeSrcRef.current) {
    const built = getSoundCloudPlayerSrc(targetEmbedUrl, isPlaying);
    if (built) {
      seedUrlRef.current = targetEmbedUrl;
      initialIframeSrcRef.current = built;
      loadedEmbedUrlRef.current = targetEmbedUrl;
    }
  }

  const iframeSrc = initialIframeSrcRef.current;

  const clearPlayRetryTimers = useCallback(() => {
    if (loadCallbackRetryTimerRef.current !== null) {
      window.clearTimeout(loadCallbackRetryTimerRef.current);
      loadCallbackRetryTimerRef.current = null;
    }
    if (playRetryTimersRef.current.length > 0) {
      for (const id of playRetryTimersRef.current) {
        window.clearTimeout(id);
      }
      playRetryTimersRef.current = [];
    }
  }, []);

  const clearTimers = useCallback(() => {
    if (playCheckTimerRef.current !== null) {
      window.clearTimeout(playCheckTimerRef.current);
      playCheckTimerRef.current = null;
    }
    if (readyTimeoutRef.current !== null) {
      window.clearTimeout(readyTimeoutRef.current);
      readyTimeoutRef.current = null;
    }
    if (loopVerifyTimerRef.current !== null) {
      window.clearTimeout(loopVerifyTimerRef.current);
      loopVerifyTimerRef.current = null;
    }
    if (loopPlayTimerRef.current !== null) {
      window.clearTimeout(loopPlayTimerRef.current);
      loopPlayTimerRef.current = null;
    }
    if (pauseDeferTimerRef.current !== null) {
      window.clearTimeout(pauseDeferTimerRef.current);
      pauseDeferTimerRef.current = null;
    }
    if (eofWatchdogTimerRef.current !== null) {
      window.clearTimeout(eofWatchdogTimerRef.current);
      eofWatchdogTimerRef.current = null;
    }
    if (switchingClearTimerRef.current !== null) {
      window.clearTimeout(switchingClearTimerRef.current);
      switchingClearTimerRef.current = null;
    }
    clearPlayRetryTimers();
  }, [clearPlayRetryTimers]);

  const scheduleProgressivePlayRetries = useCallback(
    (widget: SCWidgetInstance, expectedUrl: string, delays = [250, 700, 1350, 2200]) => {
      clearPlayRetryTimers();
      for (const delay of delays) {
        const timerId = window.setTimeout(() => {
          if (
            widgetRef.current !== widget ||
            !isPlayingRef.current ||
            loadedEmbedUrlRef.current !== expectedUrl ||
            confirmedPlayingRef.current
          ) {
            return;
          }
          try {
            widget.isPaused((paused) => {
              if (
                paused &&
                widgetRef.current === widget &&
                isPlayingRef.current &&
                loadedEmbedUrlRef.current === expectedUrl &&
                !confirmedPlayingRef.current
              ) {
                widget.setVolume(90);
                widget.play();
              }
            });
          } catch {
            // Ignore transient retry errors
          }
        }, delay);
        playRetryTimersRef.current.push(timerId);
      }
    },
    [clearPlayRetryTimers]
  );

  const loadAndPlayTrackRef = useRef<
    ((widget: SCWidgetInstance, nextUrl: string, shouldAutoPlay: boolean) => void) | null
  >(null);

  const scheduleAutoplayVerification = useCallback(
    (widget: SCWidgetInstance, delayMs = AUTOPLAY_VERIFY_MS) => {
      if (playCheckTimerRef.current !== null) {
        window.clearTimeout(playCheckTimerRef.current);
      }
      playCheckTimerRef.current = window.setTimeout(() => {
        playCheckTimerRef.current = null;
        if (!isPlayingRef.current || widgetRef.current !== widget || confirmedPlayingRef.current) return;
        const triggerFallbackOrReload = () => {
          if (!isPlayingRef.current || widgetRef.current !== widget || confirmedPlayingRef.current) return;
          switchingTrackRef.current = false;
          const activeUrl = targetEmbedUrlRef.current || loadedEmbedUrlRef.current;
          if (activeUrl && autoReloadAttemptedUrlRef.current !== activeUrl) {
            autoReloadAttemptedUrlRef.current = activeUrl;
            // Preserve the existing unlocked iframe when switching tracks; recreating it loses autoplay activation.
            if (widgetReadyRef.current && iframeHasEverPlayedRef.current && loadAndPlayTrackRef.current) {
              loadAndPlayTrackRef.current(widget, activeUrl, true);
            } else {
              setReloadNonce((n) => n + 1);
            }
            return;
          }
          setNeedsManualPlay(true);
        };
        try {
          widget.isPaused((stillPaused) => {
            if (stillPaused && isPlayingRef.current && widgetRef.current === widget && !confirmedPlayingRef.current) {
              triggerFallbackOrReload();
            }
          });
        } catch {
          triggerFallbackOrReload();
        }
      }, delayMs);
    },
    []
  );

  const loadAndPlayTrack = useCallback(
    (widget: SCWidgetInstance, nextUrl: string, shouldAutoPlay: boolean) => {
      clearPlayRetryTimers();
      if (eofWatchdogTimerRef.current !== null) {
        window.clearTimeout(eofWatchdogTimerRef.current);
        eofWatchdogTimerRef.current = null;
      }
      if (pauseDeferTimerRef.current !== null) {
        window.clearTimeout(pauseDeferTimerRef.current);
        pauseDeferTimerRef.current = null;
      }
      if (switchingClearTimerRef.current !== null) {
        window.clearTimeout(switchingClearTimerRef.current);
        switchingClearTimerRef.current = null;
      }
      switchingTrackRef.current = true;
      loopRestartingRef.current = false;
      hasPlayedOnceRef.current = false;
      durationMsRef.current = 0;
      lastPositionMsRef.current = 0;
      lastRelativePositionRef.current = 0;
      switchingMinPosObservedRef.current = null;
      durationQueryAttemptedForUrlRef.current = '';
      loadedEmbedUrlRef.current = nextUrl;
      setConfirmedPlaying(false);
      confirmedPlayingRef.current = false;
      setLoadError(null);
      setNeedsManualPlay(false);

      switchingClearTimerRef.current = window.setTimeout(() => {
        switchingClearTimerRef.current = null;
        if (widgetRef.current === widget) {
          switchingTrackRef.current = false;
        }
      }, 4500);

      if (shouldAutoPlay && isPlayingRef.current) {
        scheduleAutoplayVerification(widget, Math.max(AUTOPLAY_VERIFY_MS, 4500));
        scheduleProgressivePlayRetries(widget, nextUrl, [700, 1400, 2200, 3200]);
      }

      const resolvedLoadUrl = unwrapSoundCloudTrackUrl(nextUrl) || nextUrl;

      try {
        widget.load(resolvedLoadUrl, {
          ...WIDGET_LOAD_OPTIONS,
          auto_play: shouldAutoPlay,
          callback: () => {
            if (widgetRef.current !== widget) return;
            try {
              widget.setVolume(90);
              if (isPlayingRef.current && loadedEmbedUrlRef.current === nextUrl) {
                widget.play();
                scheduleAutoplayVerification(widget, AUTOPLAY_VERIFY_MS);
                scheduleProgressivePlayRetries(widget, nextUrl, [150, 550, 1200, 2200]);
              } else if (!isPlayingRef.current) {
                widget.pause();
              }
            } catch {
              // Ignore post-load errors
            }
          },
        });
      } catch {
        switchingTrackRef.current = false;
        if (shouldAutoPlay && isPlayingRef.current) {
          setNeedsManualPlay(true);
        }
      }
    },
    [clearPlayRetryTimers, scheduleAutoplayVerification, scheduleProgressivePlayRetries]
  );
  loadAndPlayTrackRef.current = loadAndPlayTrack;

  useEffect(() => {
    const unregister = registerAudioPlayback('songs_player', () => {
      onPauseRef.current();
    });
    return unregister;
  }, []);

  // Register synchronous click-gesture driver so Play/Pause triggers immediately inside user click
  useEffect(() => {
    return registerSongsPlayerDriver({
      playUrl: (embedUrl: string) => {
        if (!embedUrl) return false;
        clearTimers();
        autoReloadAttemptedUrlRef.current = '';
        setLoadError(null);
        setNeedsManualPlay(false);
        const w = widgetRef.current;
        if (!w || !widgetReadyRef.current) {
          return false;
        }
        isPlayingRef.current = true;
        targetEmbedUrlRef.current = embedUrl;
        syncHandledRef.current = { url: embedUrl, ts: Date.now() };
        try {
          if (loadedEmbedUrlRef.current === embedUrl) {
            const atOrNearEnd = isNearTrackEnd({
              durationMs: durationMsRef.current,
              positionMs: lastPositionMsRef.current,
              lastPositionMs: lastPositionMsRef.current,
              lastRelativePosition: lastRelativePositionRef.current,
            });
            if (atOrNearEnd) {
              loadAndPlayTrack(w, embedUrl, true);
            } else {
              switchingTrackRef.current = false;
              w.setVolume(90);
              w.play();
              scheduleProgressivePlayRetries(w, embedUrl);
            }
          } else {
            loadAndPlayTrack(w, embedUrl, true);
          }
          scheduleAutoplayVerification(w, AUTOPLAY_VERIFY_MS);
          return true;
        } catch {
          return false;
        }
      },
      pause: () => {
        clearTimers();
        switchingTrackRef.current = false;
        loopRestartingRef.current = false;
        setNeedsManualPlay(false);
        const w = widgetRef.current;
        if (w && widgetReadyRef.current) {
          try {
            w.pause();
            return true;
          } catch {
            return false;
          }
        }
        return false;
      },
    });
  }, [clearTimers, loadAndPlayTrack, scheduleAutoplayVerification, scheduleProgressivePlayRetries]);

  // Bind persistent SoundCloud Widget once per iframe lifecycle (reloadNonce)
  useEffect(() => {
    if (!iframeSrc || !iframeRef.current) return;

    let cancelled = false;
    let widget: SCWidgetInstance | null = null;
    let probeTimer1: number | null = null;
    let probeTimer2: number | null = null;
    let loadListenerAttached = false;

    unmountingRef.current = false;
    widgetReadyRef.current = false;
    switchingTrackRef.current = false;
    loopRestartingRef.current = false;
    hasPlayedOnceRef.current = false;
    durationMsRef.current = 0;
    lastPositionMsRef.current = 0;
    lastRelativePositionRef.current = 0;
    switchingMinPosObservedRef.current = null;
    durationQueryAttemptedForUrlRef.current = '';
    setLoadError(null);
    setNeedsManualPlay(false);
    setConfirmedPlaying(false);

    const iframeEl = iframeRef.current;

    const clearProbeTimers = () => {
      if (probeTimer1 !== null) {
        window.clearTimeout(probeTimer1);
        probeTimer1 = null;
      }
      if (probeTimer2 !== null) {
        window.clearTimeout(probeTimer2);
        probeTimer2 = null;
      }
      if (loadListenerAttached) {
        iframeEl.removeEventListener('load', probeReady);
        loadListenerAttached = false;
      }
    };

    const handleWidgetReady = (targetWidget: SCWidgetInstance) => {
      if (cancelled || widgetReadyRef.current) return;
      widgetReadyRef.current = true;
      clearProbeTimers();
      if (readyTimeoutRef.current !== null) {
        window.clearTimeout(readyTimeoutRef.current);
        readyTimeoutRef.current = null;
      }

      try {
        targetWidget.setVolume(90);
      } catch {
        // Ignore volume errors
      }

      const desiredUrl = targetEmbedUrlRef.current;
      if (!isPlayingRef.current || !desiredUrl) {
        try {
          targetWidget.pause();
        } catch {
          // Ignore pause errors
        }
        return;
      }

      try {
        if (loadedEmbedUrlRef.current === desiredUrl) {
          targetWidget.play();
          scheduleProgressivePlayRetries(targetWidget, desiredUrl);
        } else {
          loadAndPlayTrack(targetWidget, desiredUrl, true);
        }
        scheduleAutoplayVerification(targetWidget, AUTOPLAY_VERIFY_MS);
      } catch {
        if (isPlayingRef.current) {
          setNeedsManualPlay(true);
        }
      }
    };

    const probeReady = () => {
      if (cancelled || widgetReadyRef.current || !widget) return;
      try {
        widget.isPaused((paused) => {
          if (cancelled || widgetReadyRef.current || !widget) return;
          handleWidgetReady(widget);
          if (!paused && isPlayingRef.current) {
            hasPlayedOnceRef.current = true;
            setConfirmedPlaying(true);
            setNeedsManualPlay(false);
          }
        });
      } catch {
        // Ignore probe errors
      }
    };

    const restartLoopedTrack = (targetWidget: SCWidgetInstance) => {
      if (
        cancelled ||
        widgetRef.current !== targetWidget ||
        !isLoopingRef.current ||
        !isPlayingRef.current
      ) {
        return;
      }
      const now = Date.now();
      if (now - lastLoopRestartAtRef.current < 750) {
        return;
      }
      lastLoopRestartAtRef.current = now;

      clearTimers();
      loopRestartingRef.current = true;
      switchingTrackRef.current = true;
      lastPositionMsRef.current = 0;

      const completeRestart = () => {
        if (cancelled || widgetRef.current !== targetWidget) return;
        switchingTrackRef.current = false;
        loopRestartingRef.current = false;
        hasPlayedOnceRef.current = true;
        confirmedPlayingRef.current = true;
        setConfirmedPlaying(true);
        setLoadError(null);
        setNeedsManualPlay(false);
        notifyAudioPlaybackStarted('songs_player');
      };

      try {
        targetWidget.seekTo(0);
      } catch {
        // Ignore seek error
      }

      loopPlayTimerRef.current = window.setTimeout(() => {
        loopPlayTimerRef.current = null;
        if (
          cancelled ||
          widgetRef.current !== targetWidget ||
          !isLoopingRef.current ||
          !isPlayingRef.current
        ) {
          loopRestartingRef.current = false;
          switchingTrackRef.current = false;
          return;
        }
        try {
          targetWidget.setVolume(90);
          targetWidget.play();
        } catch {
          // Ignore play error
        }
      }, 75);

      loopVerifyTimerRef.current = window.setTimeout(() => {
        loopVerifyTimerRef.current = null;
        if (
          cancelled ||
          widgetRef.current !== targetWidget ||
          !isLoopingRef.current ||
          !isPlayingRef.current
        ) {
          loopRestartingRef.current = false;
          switchingTrackRef.current = false;
          return;
        }
        try {
          targetWidget.isPaused((paused) => {
            if (
              cancelled ||
              widgetRef.current !== targetWidget ||
              !isLoopingRef.current ||
              !isPlayingRef.current
            ) {
              return;
            }
            if (paused) {
              const url = targetEmbedUrlRef.current;
              if (url) {
                loadAndPlayTrack(targetWidget, url, true);
                scheduleAutoplayVerification(targetWidget, AUTOPLAY_VERIFY_MS);
              } else {
                loopRestartingRef.current = false;
                switchingTrackRef.current = false;
              }
              return;
            }
            targetWidget.getPosition((pos) => {
              if (
                cancelled ||
                widgetRef.current !== targetWidget ||
                !isLoopingRef.current ||
                !isPlayingRef.current
              ) {
                return;
              }
              const dur = durationMsRef.current;
              if (dur > 5000 && Number.isFinite(pos) && pos > dur - 1800) {
                const url = targetEmbedUrlRef.current;
                if (url) {
                  loadAndPlayTrack(targetWidget, url, true);
                  scheduleAutoplayVerification(targetWidget, AUTOPLAY_VERIFY_MS);
                  return;
                }
              }
              completeRestart();
            });
          });
        } catch {
          const url = targetEmbedUrlRef.current;
          if (url) {
            loadAndPlayTrack(targetWidget, url, true);
            scheduleAutoplayVerification(targetWidget, AUTOPLAY_VERIFY_MS);
          } else {
            loopRestartingRef.current = false;
            switchingTrackRef.current = false;
          }
        }
      }, 650);
    };

    const attachWidgetInstance = (WidgetFactory: SCWidgetNamespace) => {
      if (cancelled || !iframeRef.current || iframeRef.current !== iframeEl) return;
      widget = WidgetFactory(iframeEl);
      widgetRef.current = widget;

      widget.bind(WidgetFactory.Events.READY, () => {
        if (widget) handleWidgetReady(widget);
      });

      const handlePlaybackStarted = () => {
        if (cancelled) return;
        if (!loopRestartingRef.current) {
          clearTimers();
        } else {
          clearPlayRetryTimers();
        }
        clearProbeTimers();
        widgetReadyRef.current = true;
        if (!loopRestartingRef.current) {
          switchingTrackRef.current = false;
        }
        switchingMinPosObservedRef.current = null;
        autoReloadAttemptedUrlRef.current = '';
        hasPlayedOnceRef.current = true;
        iframeHasEverPlayedRef.current = true;
        confirmedPlayingRef.current = true;
        setConfirmedPlaying(true);
        setLoadError(null);
        setNeedsManualPlay(false);
        notifyAudioPlaybackStarted('songs_player');
        try {
          widget?.getDuration((dur) => {
            if (!cancelled && Number.isFinite(dur) && dur > 0) {
              durationMsRef.current = dur;
            }
          });
        } catch {
          // Ignore duration query errors
        }
        if (!isPlayingRef.current && activeSongRef.current) {
          onPlaySongRef.current(activeSongRef.current, playlistRef.current);
        }
      };

      const advanceOrPauseOnFinish = () => {
        if (cancelled) return;
        if (isLoopingRef.current && widget) {
          restartLoopedTrack(widget);
          return;
        }
        if (switchingTrackRef.current || loopRestartingRef.current) {
          return;
        }
        const currentSongId = activeSongRef.current?.id || '';
        const currentUrl = loadedEmbedUrlRef.current || targetEmbedUrlRef.current;
        const finishKey = `${currentSongId}:${currentUrl}`;
        const now = Date.now();
        if (
          lastFinishRef.current &&
          lastFinishRef.current.key === finishKey &&
          now - lastFinishRef.current.ts < 1500
        ) {
          return;
        }
        lastFinishRef.current = { key: finishKey, ts: now };

        clearTimers();
        switchingTrackRef.current = false;
        loopRestartingRef.current = false;
        confirmedPlayingRef.current = false;
        setConfirmedPlaying(false);

        const currentPlaylist = playlistRef.current;
        const nextSong = getNextSongInPlaylist(
          activeSongRef.current,
          currentPlaylist,
          activeIndexRef.current
        );
        if (nextSong) {
          onPlaySongRef.current(nextSong, currentPlaylist);
        } else {
          onPauseRef.current();
        }
      };

      widget.bind(WidgetFactory.Events.PLAY, handlePlaybackStarted);
      widget.bind(WidgetFactory.Events.SEEK, (payload) => {
        if (cancelled) return;
        if (eofWatchdogTimerRef.current !== null) {
          window.clearTimeout(eofWatchdogTimerRef.current);
          eofWatchdogTimerRef.current = null;
        }
        const pos =
          payload &&
          typeof payload === 'object' &&
          typeof (payload as { currentPosition?: unknown }).currentPosition === 'number'
            ? (payload as { currentPosition: number }).currentPosition
            : null;
        const rel =
          payload &&
          typeof payload === 'object' &&
          typeof (payload as { relativePosition?: unknown }).relativePosition === 'number'
            ? (payload as { relativePosition: number }).relativePosition
            : null;
        if (pos !== null && Number.isFinite(pos) && pos >= 0) {
          lastPositionMsRef.current = pos;
          if (rel === null && durationMsRef.current > 0) {
            lastRelativePositionRef.current = Math.min(1, Math.max(0, pos / durationMsRef.current));
          }
        }
        if (rel !== null && Number.isFinite(rel) && rel >= 0 && rel <= 1) {
          lastRelativePositionRef.current = rel;
        }
      });

      widget.bind(WidgetFactory.Events.PLAY_PROGRESS, (payload) => {
        if (cancelled) return;
        const pos =
          payload &&
          typeof payload === 'object' &&
          typeof (payload as { currentPosition?: unknown }).currentPosition === 'number'
            ? (payload as { currentPosition: number }).currentPosition
            : null;
        const rel =
          payload &&
          typeof payload === 'object' &&
          typeof (payload as { relativePosition?: unknown }).relativePosition === 'number'
            ? (payload as { relativePosition: number }).relativePosition
            : null;

        if (rel !== null && Number.isFinite(rel) && rel >= 0 && rel <= 1) {
          lastRelativePositionRef.current = rel;
        }

        if (pos !== null && Number.isFinite(pos)) {
          lastPositionMsRef.current = pos;
          if (durationMsRef.current <= 0) {
            const activeUrl = loadedEmbedUrlRef.current;
            if (activeUrl && durationQueryAttemptedForUrlRef.current !== activeUrl) {
              durationQueryAttemptedForUrlRef.current = activeUrl;
              try {
                widget?.getDuration((dur) => {
                  if (!cancelled && Number.isFinite(dur) && dur > 0) {
                    durationMsRef.current = dur;
                  }
                });
              } catch {
                // Ignore duration query error
              }
            }
            if (durationMsRef.current <= 0 && pos > 1500 && rel !== null && rel > 0.05 && rel <= 1) {
              durationMsRef.current = Math.round(pos / rel);
            }
          }

          if (loopRestartingRef.current) {
            const dur = durationMsRef.current;
            const restartedFromBeginning = pos < 4000 || (dur > 6000 && pos < dur - 3000);
            if (restartedFromBeginning) {
              if (loopVerifyTimerRef.current !== null) {
                window.clearTimeout(loopVerifyTimerRef.current);
                loopVerifyTimerRef.current = null;
              }
              loopRestartingRef.current = false;
              switchingTrackRef.current = false;
              hasPlayedOnceRef.current = true;
              confirmedPlayingRef.current = true;
              setConfirmedPlaying(true);
            }
          }
        }

        if (switchingTrackRef.current) {
          if (!loopRestartingRef.current && isPlayingRef.current && pos !== null && pos > 0) {
            if (switchingMinPosObservedRef.current === null) {
              switchingMinPosObservedRef.current = pos;
            }
            if (pos < 12000 || pos > switchingMinPosObservedRef.current + 200) {
              handlePlaybackStarted();
            }
          }
          return;
        }

        if (!confirmedPlayingRef.current && isPlayingRef.current) {
          handlePlaybackStarted();
        }

        if (hasPlayedOnceRef.current && isPlayingRef.current && !loopRestartingRef.current && widget) {
          const currentPos = pos ?? lastPositionMsRef.current;
          const dur = durationMsRef.current;
          const atTail =
            (rel !== null && rel >= 0.985) ||
            (dur > 3000 && currentPos >= dur - 1400);
          if (atTail) {
            if (eofWatchdogTimerRef.current === null) {
              eofWatchdogTimerRef.current = window.setTimeout(() => {
                eofWatchdogTimerRef.current = null;
                if (
                  cancelled ||
                  unmountingRef.current ||
                  switchingTrackRef.current ||
                  loopRestartingRef.current ||
                  !isPlayingRef.current ||
                  !widget
                ) {
                  return;
                }
                const stillNearEnd = isNearTrackEnd({
                  durationMs: durationMsRef.current,
                  positionMs: lastPositionMsRef.current,
                  lastPositionMs: lastPositionMsRef.current,
                  lastRelativePosition: lastRelativePositionRef.current,
                });
                if (!stillNearEnd) return;
                try {
                  widget.isPaused((paused) => {
                    if (
                      paused &&
                      !cancelled &&
                      !unmountingRef.current &&
                      !switchingTrackRef.current &&
                      !loopRestartingRef.current &&
                      isPlayingRef.current
                    ) {
                      advanceOrPauseOnFinish();
                    }
                  });
                } catch {
                  // Ignore watchdog probe error
                }
              }, 2000);
            }
          } else if (eofWatchdogTimerRef.current !== null) {
            window.clearTimeout(eofWatchdogTimerRef.current);
            eofWatchdogTimerRef.current = null;
          }
        }
      });

      widget.bind(WidgetFactory.Events.PAUSE, () => {
        if (
          cancelled ||
          unmountingRef.current ||
          switchingTrackRef.current ||
          loopRestartingRef.current
        ) {
          return;
        }

        const commitPause = () => {
          if (cancelled || unmountingRef.current || loopRestartingRef.current || switchingTrackRef.current) {
            return;
          }
          confirmedPlayingRef.current = false;
          setConfirmedPlaying(false);
          notifyAudioPlaybackStopped('songs_player');
          if (hasPlayedOnceRef.current && isPlayingRef.current) {
            onPauseRef.current();
          }
        };

        if (isPlayingRef.current && widget) {
          const checkEofAndDeferPause = (dur: number, pos: number) => {
            if (cancelled || unmountingRef.current || loopRestartingRef.current || switchingTrackRef.current) {
              return;
            }
            const nearEof = isNearTrackEnd({
              durationMs: dur,
              positionMs: pos,
              lastPositionMs: lastPositionMsRef.current,
              lastRelativePosition: lastRelativePositionRef.current,
            });
            if (isLoopingRef.current && nearEof) {
              if (widget) restartLoopedTrack(widget);
              return;
            }
            if (pauseDeferTimerRef.current !== null) {
              window.clearTimeout(pauseDeferTimerRef.current);
            }
            // SoundCloud often emits PAUSE right before FINISH; defer so FINISH cancels pause cleanly
            pauseDeferTimerRef.current = window.setTimeout(() => {
              pauseDeferTimerRef.current = null;
              if (
                cancelled ||
                unmountingRef.current ||
                loopRestartingRef.current ||
                switchingTrackRef.current ||
                !isPlayingRef.current
              ) {
                return;
              }
              if (nearEof) {
                try {
                  widget?.isPaused((paused) => {
                    if (
                      paused &&
                      !cancelled &&
                      !unmountingRef.current &&
                      !switchingTrackRef.current &&
                      isPlayingRef.current
                    ) {
                      advanceOrPauseOnFinish();
                    }
                  });
                  return;
                } catch {
                  advanceOrPauseOnFinish();
                  return;
                }
              }
              commitPause();
            }, nearEof ? 350 : 180);
          };

          try {
            widget.getPosition((pos) => {
              if (cancelled || unmountingRef.current || loopRestartingRef.current) return;
              const cachedDur = durationMsRef.current;
              if (cachedDur > 2500) {
                checkEofAndDeferPause(cachedDur, pos);
                return;
              }
              widget?.getDuration((fetchedDur) => {
                if (Number.isFinite(fetchedDur) && fetchedDur > 0) {
                  durationMsRef.current = fetchedDur;
                }
                checkEofAndDeferPause(
                  Number.isFinite(fetchedDur) && fetchedDur > 0 ? fetchedDur : cachedDur,
                  pos
                );
              });
            });
            return;
          } catch {
            // Fall through to commitPause
          }
        }

        commitPause();
      });

      widget.bind(WidgetFactory.Events.FINISH, advanceOrPauseOnFinish);

      widget.bind(WidgetFactory.Events.ERROR, () => {
        if (cancelled) return;
        clearTimers();
        switchingTrackRef.current = false;
        loopRestartingRef.current = false;
        setConfirmedPlaying(false);
        setLoadError('Не вдалося відтворити трек у вбудованому плеєрі.');
        setNeedsManualPlay(true);
      });

      probeTimer1 = window.setTimeout(probeReady, 550);
      probeTimer2 = window.setTimeout(probeReady, 1600);
      iframeEl.addEventListener('load', probeReady, { once: true });
      loadListenerAttached = true;
    };

    const syncFactory = getLoadedSoundCloudWidgetApi();
    if (syncFactory) {
      attachWidgetInstance(syncFactory);
    } else {
      loadSoundCloudWidgetApi()
        .then((WidgetFactory) => {
          attachWidgetInstance(WidgetFactory);
        })
        .catch(() => {
          if (cancelled) return;
          clearTimers();
          setLoadError('Не вдалося завантажити плеєр SoundCloud.');
          setNeedsManualPlay(true);
        });
    }

    return () => {
      cancelled = true;
      unmountingRef.current = true;
      clearTimers();
      clearProbeTimers();
      widgetReadyRef.current = false;
      switchingTrackRef.current = false;
      loopRestartingRef.current = false;
      try {
        widget?.pause();
      } catch {
        // Ignore cleanup errors
      }
      widgetRef.current = null;
      notifyAudioPlaybackStopped('songs_player');
    };
    }, [clearPlayRetryTimers, clearTimers, iframeSrc, loadAndPlayTrack, reloadNonce, scheduleAutoplayVerification, scheduleProgressivePlayRetries]);

  // Synchronize non-click state changes (e.g. FINISH auto-advance, MediaSession, audio bus pause)
  useEffect(() => {
    if (!activeSong || !targetEmbedUrl) return;
    const w = widgetRef.current;

    const handled = syncHandledRef.current;
    if (handled && handled.url === targetEmbedUrl && Date.now() - handled.ts < 1500 && isPlaying) {
      syncHandledRef.current = null;
      return;
    }

    if (!w || !widgetReadyRef.current) {
      if (isPlaying && !hasPlayedOnceRef.current && readyTimeoutRef.current === null) {
        readyTimeoutRef.current = window.setTimeout(() => {
          readyTimeoutRef.current = null;
          if (isPlayingRef.current && !hasPlayedOnceRef.current && !widgetReadyRef.current) {
            setNeedsManualPlay(true);
          }
        }, READY_TIMEOUT_MS);
      }
      return;
    }

    try {
      if (isPlaying) {
        setLoadError(null);
        setNeedsManualPlay(false);
        if (loadedEmbedUrlRef.current === targetEmbedUrl) {
          const atOrNearEnd = isNearTrackEnd({
            durationMs: durationMsRef.current,
            positionMs: lastPositionMsRef.current,
            lastPositionMs: lastPositionMsRef.current,
            lastRelativePosition: lastRelativePositionRef.current,
          });
          if (atOrNearEnd) {
            loadAndPlayTrack(w, targetEmbedUrl, true);
          } else {
            switchingTrackRef.current = false;
            w.setVolume(90);
            w.play();
            scheduleProgressivePlayRetries(w, targetEmbedUrl);
          }
        } else {
          loadAndPlayTrack(w, targetEmbedUrl, true);
        }
        scheduleAutoplayVerification(w, AUTOPLAY_VERIFY_MS);
      } else {
        clearTimers();
        switchingTrackRef.current = false;
        loopRestartingRef.current = false;
        setNeedsManualPlay(false);
        w.pause();
      }
    } catch {
      if (isPlaying) {
        setNeedsManualPlay(true);
      }
    }
  }, [activeSong?.id, clearTimers, isPlaying, loadAndPlayTrack, scheduleAutoplayVerification, scheduleProgressivePlayRetries, targetEmbedUrl]);

  // Media Session API for mobile lockscreen, tablets, laptops & PWA
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !activeSong) {
      return;
    }
    const ms = navigator.mediaSession;
    try {
      ms.metadata = new MediaMetadata({
        title: activeSong.title,
        artist: activeSong.artist,
        album: 'Андрій Даньків — Пісні',
        ...(activeSong.artworkUrl
          ? {
              artwork: [
                { src: activeSong.artworkUrl, sizes: '500x500', type: 'image/jpeg' },
              ],
            }
          : {}),
      });
    } catch {
      // Ignore MediaMetadata errors on older browsers
    }

    try {
      ms.playbackState = isPlaying ? (confirmedPlaying ? 'playing' : 'none') : 'paused';
    } catch {
      // Ignore playbackState errors
    }

    const handlePrev = () => {
      const list = playlistRef.current;
      const prevSong = getPreviousSongInPlaylist(activeSongRef.current, list, activeIndexRef.current);
      if (prevSong) {
        onPlaySongRef.current(prevSong, list);
      }
    };

    const handleNext = () => {
      const list = playlistRef.current;
      const nextSong = getNextSongInPlaylist(activeSongRef.current, list, activeIndexRef.current);
      if (nextSong) {
        onPlaySongRef.current(nextSong, list);
      }
    };

    const handlePlayAction = () => {
      if (activeSong) {
        onPlaySongRef.current(activeSong, playlistRef.current);
      }
    };

    const handlePauseAction = () => {
      onPauseRef.current();
    };

    try {
      ms.setActionHandler('play', handlePlayAction);
      ms.setActionHandler('pause', handlePauseAction);
      ms.setActionHandler('previoustrack', playlist.length > 1 ? handlePrev : null);
      ms.setActionHandler('nexttrack', playlist.length > 1 ? handleNext : null);
    } catch {
      // Ignore unsupported mediaSession actions
    }

    return () => {
      try {
        ms.setActionHandler('play', null);
        ms.setActionHandler('pause', null);
        ms.setActionHandler('previoustrack', null);
        ms.setActionHandler('nexttrack', null);
      } catch {
        // Ignore cleanup errors
      }
    };
  }, [activeSong, confirmedPlaying, isPlaying, playlist.length]);

  if (!iframeSrc) return null;

  const safeExternalUrl = (() => {
    if (!activeSong) return null;
    try {
      const parsed = new URL(activeSong.soundcloudUrl);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:'
        ? parsed.toString()
        : null;
    } catch {
      return null;
    }
  })();

  const hasMultiple = playlist.length > 1;
  const widgetVisible = Boolean(activeSong) && (needsManualPlay || showWidgetPanel);

  const handleTogglePlayPause = () => {
    if (!activeSong) return;
    triggerHapticFeedback(10);
    if (isPlaying && (!needsManualPlay || confirmedPlaying)) {
      onPause();
      return;
    }
    primeAudioSessionOnGesture();
    if (!widgetReadyRef.current) {
      setReloadNonce((n) => n + 1);
    }
    onPlaySong(activeSong, playlist);
  };

  const handlePrevTrack = () => {
    if (!hasMultiple) return;
    triggerHapticFeedback(10);
    primeAudioSessionOnGesture();
    const prevSong = getPreviousSongInPlaylist(activeSong, playlist, activeIndex);
    if (prevSong) {
      onPlaySong(prevSong, playlist);
    }
  };

  const handleNextTrack = () => {
    if (!hasMultiple) return;
    triggerHapticFeedback(10);
    primeAudioSessionOnGesture();
    const nextSong = getNextSongInPlaylist(activeSong, playlist, activeIndex);
    if (nextSong) {
      onPlaySong(nextSong, playlist);
    }
  };

  const handleClosePlayer = () => {
    triggerHapticFeedback(8);
    setNeedsManualPlay(false);
    setShowWidgetPanel(false);
    if (onStopRef.current) {
      onStopRef.current();
    } else {
      onPauseRef.current();
    }
  };

  const showFloatingBar = Boolean(activeSong) && (!hideFloatingBar || widgetVisible);
  const showFullFloatingControls = Boolean(activeSong) && !hideFloatingBar;

  return (
    <aside
      aria-hidden={!activeSong || !showFloatingBar}
      aria-label={activeSong ? `Аудіоплеєр: ${activeSong.title}` : undefined}
      className={
        activeSong && showFloatingBar
          ? hideFloatingBar && widgetVisible
            ? 'fixed top-14 left-3 sm:left-6 z-45 w-[320px] max-w-[calc(100vw-1.5rem)] rounded-2xl bg-night-panel/95 border border-white/10 shadow-2xl overflow-hidden transition-all duration-200'
            : 'fixed bottom-[70px] sm:bottom-[76px] right-3 sm:right-6 z-45 w-[344px] max-w-[calc(100vw-1.5rem)] bg-transparent overflow-hidden transition-all duration-200'
          : 'fixed bottom-0 right-0 w-[1px] h-[1px] overflow-hidden opacity-100 pointer-events-none z-0'
      }
    >
      {hideFloatingBar && widgetVisible && activeSong && (
        <div className="relative z-20 flex items-center justify-between gap-2 px-3 pt-2 pb-1">
          <p className="text-[11px] text-parchment/80 truncate">
            {loadError || 'Натисніть ▶ нижче для запуску'}
          </p>
          <button
            type="button"
            onClick={handleClosePlayer}
            aria-label="Закрити"
            title="Закрити"
            className="w-6 h-6 bg-transparent text-parchment/75 hover:text-white inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Compact Header Controls Bar (rendered only when not superseded by headphones mini-player) */}
      {showFullFloatingControls && activeSong && (
        <div className="relative z-20 flex items-center gap-2 px-2 py-1 bg-transparent">
          <div className="relative w-9 h-9 rounded-xl bg-white/10 overflow-hidden flex items-center justify-center shrink-0">
            {activeSong.artworkUrl ? (
              <img
                src={activeSong.artworkUrl}
                alt=""
                className="w-full h-full object-cover"
                onError={(e) => {
                  (e.currentTarget as HTMLElement).style.display = 'none';
                }}
              />
            ) : (
              <Music className="w-4 h-4 text-parchment/70" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-cream truncate leading-tight">
              {activeSong.title}
            </p>
            <p className="text-[11px] text-parchment/75 truncate leading-tight mt-0.5">
              {needsManualPlay
                ? loadError || 'Натисніть ▶ нижче для запуску'
                : activeSong.artist}
            </p>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {hasMultiple && (
              <button
                type="button"
                onClick={handlePrevTrack}
                aria-label="Попередня пісня"
                title="Попередня"
                className="w-7 h-7 bg-transparent text-parchment/75 hover:text-white inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <SkipBack className="w-[18px] h-[18px]" strokeWidth={1.9} />
              </button>
            )}

            <button
              type="button"
              onClick={handleTogglePlayPause}
              aria-pressed={isPlaying && !needsManualPlay}
              aria-label={isPlaying && !needsManualPlay ? 'Пауза' : 'Відтворити'}
              title={isPlaying && !needsManualPlay ? 'Пауза' : 'Відтворити'}
              className={`w-7 h-7 bg-transparent inline-flex items-center justify-center transition-colors cursor-pointer ${
                isPlaying && !needsManualPlay
                  ? 'text-emerald-400 hover:text-emerald-300'
                  : 'text-parchment/75 hover:text-white'
              }`}
            >
              {isPlaying && !needsManualPlay ? (
                <Pause className="w-[18px] h-[18px] fill-current" strokeWidth={1.9} />
              ) : (
                <Play className="w-[18px] h-[18px] fill-current" strokeWidth={1.9} />
              )}
            </button>

            {hasMultiple && (
              <button
                type="button"
                onClick={handleNextTrack}
                aria-label="Наступна пісня"
                title="Наступна"
                className="w-7 h-7 bg-transparent text-parchment/75 hover:text-white inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <SkipForward className="w-[18px] h-[18px]" strokeWidth={1.9} />
              </button>
            )}

            {onLikeToggle && (
              <button
                type="button"
                onClick={() => {
                  triggerHapticFeedback(12);
                  onLikeToggle(activeSong);
                }}
                aria-pressed={Boolean(activeSong.likedByMe)}
                aria-label={
                  activeSong.likedByMe ? 'Прибрати з Вподобано' : 'Додати у Вподобано'
                }
                title={activeSong.likedByMe ? 'Вподобано' : 'Вподобати'}
                className={`w-7 h-7 bg-transparent inline-flex items-center justify-center transition-colors cursor-pointer ${
                  activeSong.likedByMe
                    ? 'text-emerald-400 hover:text-emerald-300'
                    : 'text-parchment/75 hover:text-white'
                }`}
              >
                <Heart
                  className={`w-[18px] h-[18px] ${activeSong.likedByMe ? 'fill-current' : ''}`}
                  strokeWidth={1.9}
                />
              </button>
            )}

            {onToggleLoop && (
              <button
                type="button"
                onClick={() => {
                  triggerHapticFeedback(8);
                  onToggleLoop(activeSong.id);
                }}
                aria-pressed={isLooping}
                aria-label={isLooping ? 'Вимкнути зациклення' : 'Зациклити'}
                title={isLooping ? 'Зациклення увімкнено' : 'Зациклити'}
                className={`w-7 h-7 bg-transparent inline-flex items-center justify-center transition-colors cursor-pointer ${
                  isLooping
                    ? 'text-emerald-400 hover:text-emerald-300'
                    : 'text-parchment/75 hover:text-white'
                }`}
              >
                {isLooping ? (
                  <Repeat1 className="w-[18px] h-[18px]" strokeWidth={1.9} />
                ) : (
                  <Repeat className="w-[18px] h-[18px]" strokeWidth={1.9} />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={handleClosePlayer}
              aria-label="Закрити мініплеєр"
              title="Закрити"
              className="w-7 h-7 bg-transparent text-parchment/75 hover:text-white inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="w-[18px] h-[18px]" strokeWidth={1.9} />
            </button>
          </div>
        </div>
      )}

      {/* Persistent unoccluded SoundCloud Iframe reused across all tracks via widget.load() */}
      <div
        className={
          widgetVisible
            ? 'relative z-20 px-2.5 pb-2.5 pt-0.5 bg-night-panel/95'
            : activeSong
              ? 'relative z-10 h-[1px] overflow-hidden opacity-100 pointer-events-none'
              : 'w-[300px] h-[116px]'
        }
      >
        <iframe
          key={reloadNonce}
          ref={iframeRef}
          title={activeSong ? `${activeSong.title} — SoundCloud` : 'SoundCloud аудіоплеєр'}
          src={iframeSrc}
          allow="autoplay; encrypted-media; fullscreen"
          tabIndex={widgetVisible ? 0 : -1}
          className={
            widgetVisible
              ? 'w-full h-[116px] rounded-xl border-0 block opacity-100'
              : 'w-full h-[116px] border-0 block opacity-100'
          }
        />
      </div>
    </aside>
  );
});
