import { ChevronLeft, ChevronRight, ExternalLink, Loader2, Music2, Pause, Play } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOnlineStatus } from '../hooks/useOnlineStatus.ts';
import type { PoemSoundCloudTrack } from '../types.ts';
import {
  formatDurationMs,
  getSoundCloudPlayerSrc,
  loadSoundCloudWidgetApi,
  preloadSoundCloudWidgetApi,
  unwrapSoundCloudTrackUrl,
  type SCPlayProgressPayload,
  type SCWidgetInstance,
} from '../utils/soundcloudWidget.ts';
import {
  notifyAudioPlaybackStarted,
  notifyAudioPlaybackStopped,
} from '../utils/audioPlaybackBus.ts';
import { isNearTrackEnd } from '../utils/songPlayerHelpers.ts';

interface PoemSoundCloudPlayerProps {
  track?: PoemSoundCloudTrack;
  tracks?: PoemSoundCloudTrack[];
  hasCustomBackground?: boolean;
  isDarkBackground?: boolean;
  textColor?: string;
}

function getSafeExternalSoundCloudUrl(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'soundcloud.com' ||
      host.endsWith('.soundcloud.com') ||
      host === 'snd.sc'
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function PoemSoundCloudPlayer({
  track,
  tracks,
  hasCustomBackground = false,
  isDarkBackground = false,
  textColor,
}: PoemSoundCloudPlayerProps) {
  const effectiveTracks = useMemo(() => {
    if (Array.isArray(tracks) && tracks.length > 0) return tracks;
    return track ? [track] : [];
  }, [tracks, track]);

  const tracksSignature = useMemo(
    () => effectiveTracks.map((t) => `${t.id}:${t.soundcloudUrl}`).join('|'),
    [effectiveTracks]
  );

  const [activeIndex, setActiveIndex] = useState(0);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const widgetRef = useRef<SCWidgetInstance | null>(null);
  const widgetReadyRef = useRef(false);
  const pendingPlayRef = useRef(false);
  const switchingTrackRef = useRef(false);
  const playCheckTimerRef = useRef<number | null>(null);
  const pauseDeferTimerRef = useRef<number | null>(null);
  const eofWatchdogTimerRef = useRef<number | null>(null);
  const switchingClearTimerRef = useRef<number | null>(null);
  const loadRetryTimersRef = useRef<number[]>([]);
  const activeIndexRef = useRef(0);
  const totalTracksRef = useRef(effectiveTracks.length);
  const effectiveTracksRef = useRef(effectiveTracks);
  const loadedEmbedUrlRef = useRef('');
  const targetEmbedUrlRef = useRef('');
  const durationMsRef = useRef(0);
  const lastPositionMsRef = useRef(0);
  const lastRelativePositionRef = useRef(0);
  const switchingMinPosObservedRef = useRef<number | null>(null);
  const durationQueryAttemptedForUrlRef = useRef('');
  const lastFinishRef = useRef<{ index: number; ts: number } | null>(null);
  const seedTrackSignatureRef = useRef('');
  const seedIframeSrcRef = useRef('');
  const loadTrackIntoWidgetRef = useRef<
    ((w: SCWidgetInstance, nextUrl: string, shouldPlay: boolean) => void) | null
  >(null);

  const [iframeMounted, setIframeMounted] = useState(false);
  const [showNativeEmbed, setShowNativeEmbed] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const isPlayingRef = useRef(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [artworkFailed, setArtworkFailed] = useState(false);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const isOnline = useOnlineStatus();

  const safeActiveIndex =
    effectiveTracks.length > 0 ? Math.min(activeIndex, effectiveTracks.length - 1) : 0;
  const activeTrack = effectiveTracks[safeActiveIndex] || null;
  const activeEmbedUrl = activeTrack
    ? activeTrack.embedTargetUrl || activeTrack.soundcloudUrl
    : '';

  activeIndexRef.current = safeActiveIndex;
  totalTracksRef.current = effectiveTracks.length;
  effectiveTracksRef.current = effectiveTracks;
  targetEmbedUrlRef.current = activeEmbedUrl;
  isPlayingRef.current = isPlaying;

  useEffect(() => {
    preloadSoundCloudWidgetApi();
  }, []);

  useEffect(() => {
    pendingPlayRef.current = false;
    switchingTrackRef.current = false;
    loadedEmbedUrlRef.current = '';
    seedTrackSignatureRef.current = '';
    seedIframeSrcRef.current = '';
    durationMsRef.current = 0;
    lastPositionMsRef.current = 0;
    lastRelativePositionRef.current = 0;
    switchingMinPosObservedRef.current = null;
    durationQueryAttemptedForUrlRef.current = '';
    setActiveIndex(0);
    setIframeMounted(false);
    setShowNativeEmbed(false);
    setIsLoading(false);
    setIsPlaying(false);
    setPositionMs(0);
    setDurationMs(0);
    setPlayerError(null);
  }, [tracksSignature]);

  if (iframeMounted && activeEmbedUrl && (!seedIframeSrcRef.current || seedTrackSignatureRef.current !== tracksSignature)) {
    const built = getSoundCloudPlayerSrc(activeEmbedUrl, pendingPlayRef.current);
    if (built) {
      seedTrackSignatureRef.current = tracksSignature;
      seedIframeSrcRef.current = built;
      loadedEmbedUrlRef.current = activeEmbedUrl;
    }
  } else if (!iframeMounted && seedIframeSrcRef.current) {
    seedIframeSrcRef.current = '';
    loadedEmbedUrlRef.current = '';
  }

  const playerSrc = seedIframeSrcRef.current;

  const safeHref = useMemo(
    () => getSafeExternalSoundCloudUrl(activeTrack?.soundcloudUrl),
    [activeTrack?.soundcloudUrl]
  );

  const safeArtwork = useMemo(() => {
    if (!activeTrack?.artworkUrl) return null;
    try {
      const parsed = new URL(activeTrack.artworkUrl);
      return parsed.protocol === 'https:' ? parsed.toString() : null;
    } catch {
      return null;
    }
  }, [activeTrack?.artworkUrl]);

  useEffect(() => {
    setArtworkFailed(false);
    setPositionMs(0);
    setDurationMs(0);
    durationMsRef.current = 0;
    lastPositionMsRef.current = 0;
    lastRelativePositionRef.current = 0;
    switchingMinPosObservedRef.current = null;
    durationQueryAttemptedForUrlRef.current = '';
    setIsPlaying(false);
    setPlayerError(null);
    setShowNativeEmbed(false);
    if (!pendingPlayRef.current && !switchingTrackRef.current) {
      setIsLoading(false);
    }
  }, [activeTrack?.id, activeTrack?.soundcloudUrl]);

  const selectAndPlayIndex = useCallback(
    (nextIndex: number) => {
      if (nextIndex < 0 || nextIndex >= effectiveTracks.length) return;
      setPlayerError(null);
      if (!isOnline) {
        setActiveIndex(nextIndex);
        setPlayerError('Для відтворення пісні з SoundCloud потрібне підключення до інтернету.');
        return;
      }
      if (nextIndex === safeActiveIndex) {
        if (!iframeMounted) {
          pendingPlayRef.current = true;
          setIsLoading(true);
          setIframeMounted(true);
          return;
        }
        const widget = widgetRef.current;
        if (widget && widgetReadyRef.current) {
          if (isPlaying) {
            widget.pause();
            setIsPlaying(false);
          } else {
            setIsLoading(true);
            try {
              const atOrNearEnd = isNearTrackEnd({
                durationMs: durationMsRef.current,
                positionMs: lastPositionMsRef.current,
                lastPositionMs: lastPositionMsRef.current,
                lastRelativePosition: lastRelativePositionRef.current,
              });
              if (atOrNearEnd && activeEmbedUrl && loadTrackIntoWidgetRef.current) {
                loadTrackIntoWidgetRef.current(widget, activeEmbedUrl, true);
                return;
              }
              widget.play();
              if (playCheckTimerRef.current !== null) {
                window.clearTimeout(playCheckTimerRef.current);
              }
              playCheckTimerRef.current = window.setTimeout(() => {
                playCheckTimerRef.current = null;
                try {
                  widget.isPaused((stillPaused) => {
                    if (stillPaused) {
                      setIsLoading(false);
                      setShowNativeEmbed(true);
                    }
                  });
                } catch {
                  setIsLoading(false);
                  setShowNativeEmbed(true);
                }
              }, 2200);
            } catch {
              setIsLoading(false);
              setShowNativeEmbed(true);
            }
          }
        } else {
          pendingPlayRef.current = true;
          setIsLoading(true);
        }
        return;
      }
      pendingPlayRef.current = true;
      setIsLoading(true);
      setIframeMounted(true);
      setActiveIndex(nextIndex);
    },
    [effectiveTracks.length, iframeMounted, isOnline, isPlaying, safeActiveIndex]
  );

  useEffect(() => {
    if (!iframeMounted || !iframeRef.current || !playerSrc) return;
    let cancelled = false;
    let widget: SCWidgetInstance | null = null;

    const clearPlayCheck = () => {
      if (playCheckTimerRef.current !== null) {
        window.clearTimeout(playCheckTimerRef.current);
        playCheckTimerRef.current = null;
      }
    };

    const clearLoadRetries = () => {
      if (loadRetryTimersRef.current.length > 0) {
        for (const id of loadRetryTimersRef.current) {
          window.clearTimeout(id);
        }
        loadRetryTimersRef.current = [];
      }
    };

    const clearEofWatchdog = () => {
      if (eofWatchdogTimerRef.current !== null) {
        window.clearTimeout(eofWatchdogTimerRef.current);
        eofWatchdogTimerRef.current = null;
      }
    };

    const clearSwitchingTimer = () => {
      if (switchingClearTimerRef.current !== null) {
        window.clearTimeout(switchingClearTimerRef.current);
        switchingClearTimerRef.current = null;
      }
    };

    const scheduleLoadPlayRetries = (
      w: SCWidgetInstance,
      expectedUrl: string,
      delays = [200, 650, 1400]
    ) => {
      clearLoadRetries();
      for (const delay of delays) {
        const timerId = window.setTimeout(() => {
          if (
            cancelled ||
            widgetRef.current !== w ||
            loadedEmbedUrlRef.current !== expectedUrl ||
            isPlayingRef.current
          ) {
            return;
          }
          try {
            w.isPaused((paused) => {
              if (
                !cancelled &&
                paused &&
                widgetRef.current === w &&
                loadedEmbedUrlRef.current === expectedUrl &&
                !isPlayingRef.current
              ) {
                w.setVolume(85);
                w.play();
              }
            });
          } catch {
            // Ignore transient retry errors
          }
        }, delay);
        loadRetryTimersRef.current.push(timerId);
      }
    };

    const verifyAutoplay = (w: SCWidgetInstance, delayMs = 2400) => {
      clearPlayCheck();
      playCheckTimerRef.current = window.setTimeout(() => {
        playCheckTimerRef.current = null;
        if (cancelled || isPlayingRef.current) return;
        try {
          w.isPaused((stillPaused) => {
            if (!cancelled && stillPaused && !isPlayingRef.current) {
              switchingTrackRef.current = false;
              setIsLoading(false);
              setShowNativeEmbed(true);
            }
          });
        } catch {
          if (!cancelled && !isPlayingRef.current) {
            switchingTrackRef.current = false;
            setIsLoading(false);
            setShowNativeEmbed(true);
          }
        }
      }, delayMs);
    };

    let readyFallbackTimer: number | null = window.setTimeout(() => {
      readyFallbackTimer = null;
      if (!cancelled && !widgetReadyRef.current && pendingPlayRef.current) {
        setIsLoading(false);
        setShowNativeEmbed(true);
      }
    }, 3200);

    const clearReadyFallback = () => {
      if (readyFallbackTimer !== null) {
        window.clearTimeout(readyFallbackTimer);
        readyFallbackTimer = null;
      }
    };

    const loadTrackIntoWidget = (w: SCWidgetInstance, nextUrl: string, shouldPlay: boolean) => {
      clearLoadRetries();
      clearEofWatchdog();
      clearSwitchingTimer();
      if (pauseDeferTimerRef.current !== null) {
        window.clearTimeout(pauseDeferTimerRef.current);
        pauseDeferTimerRef.current = null;
      }
      switchingTrackRef.current = true;
      durationMsRef.current = 0;
      lastPositionMsRef.current = 0;
      lastRelativePositionRef.current = 0;
      switchingMinPosObservedRef.current = null;
      durationQueryAttemptedForUrlRef.current = '';
      loadedEmbedUrlRef.current = nextUrl;

      switchingClearTimerRef.current = window.setTimeout(() => {
        switchingClearTimerRef.current = null;
        if (!cancelled && widgetRef.current === w) {
          switchingTrackRef.current = false;
        }
      }, shouldPlay ? 4500 : 700);

      if (shouldPlay) {
        verifyAutoplay(w, 4200);
        scheduleLoadPlayRetries(w, nextUrl, [650, 1400, 2300]);
      }

      const resolvedLoadUrl = unwrapSoundCloudTrackUrl(nextUrl) || nextUrl;

      try {
        w.load(resolvedLoadUrl, {
          auto_play: shouldPlay,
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
          callback: () => {
            if (cancelled || widgetRef.current !== w) return;
            try {
              w.setVolume(85);
              w.getDuration((dur) => {
                if (!cancelled && Number.isFinite(dur) && dur > 0) {
                  durationMsRef.current = dur;
                  setDurationMs(dur);
                }
              });
              if (shouldPlay && loadedEmbedUrlRef.current === nextUrl) {
                w.play();
                verifyAutoplay(w, 2800);
                scheduleLoadPlayRetries(w, nextUrl, [180, 550, 1200]);
              }
            } catch {
              if (shouldPlay) {
                switchingTrackRef.current = false;
                setIsLoading(false);
                setShowNativeEmbed(true);
              }
            }
          },
        });
      } catch {
        switchingTrackRef.current = false;
        if (shouldPlay) {
          setIsLoading(false);
          setShowNativeEmbed(true);
        }
      }
    };
    loadTrackIntoWidgetRef.current = loadTrackIntoWidget;

    const iframeEl = iframeRef.current;

    loadSoundCloudWidgetApi()
      .then((WidgetFactory) => {
        if (cancelled || !iframeRef.current || iframeRef.current !== iframeEl) return;
        widget = WidgetFactory(iframeEl);
        widgetRef.current = widget;

        const onWidgetReady = () => {
          if (cancelled || !widget || widgetReadyRef.current) return;
          widgetReadyRef.current = true;
          clearReadyFallback();
          widget.setVolume(85);
          const desiredUrl = targetEmbedUrlRef.current;
          const shouldPlay = pendingPlayRef.current;
          pendingPlayRef.current = false;
          if (desiredUrl && loadedEmbedUrlRef.current && loadedEmbedUrlRef.current !== desiredUrl) {
            loadTrackIntoWidget(widget, desiredUrl, shouldPlay);
            return;
          }
          widget.getDuration((dur) => {
            if (!cancelled && Number.isFinite(dur) && dur > 0) {
              durationMsRef.current = dur;
              setDurationMs(dur);
            }
          });
          if (shouldPlay) {
            try {
              widget.play();
              verifyAutoplay(widget);
            } catch {
              setIsLoading(false);
              setShowNativeEmbed(true);
            }
          }
        };

        const markPlaybackActive = () => {
          if (cancelled) return;
          clearPlayCheck();
          clearReadyFallback();
          clearLoadRetries();
          clearSwitchingTimer();
          if (pauseDeferTimerRef.current !== null) {
            window.clearTimeout(pauseDeferTimerRef.current);
            pauseDeferTimerRef.current = null;
          }
          widgetReadyRef.current = true;
          switchingTrackRef.current = false;
          switchingMinPosObservedRef.current = null;
          isPlayingRef.current = true;
          setIsPlaying(true);
          setIsLoading(false);
          setShowNativeEmbed(false);
          setPlayerError(null);
          notifyAudioPlaybackStarted('poem_player');
          widget?.getDuration((dur) => {
            if (!cancelled && Number.isFinite(dur) && dur > 0) {
              durationMsRef.current = dur;
              setDurationMs(dur);
            }
          });
        };

        const handleTrackFinished = () => {
          if (cancelled || switchingTrackRef.current) return;
          const currentIdx = activeIndexRef.current;
          const now = Date.now();
          if (
            lastFinishRef.current &&
            lastFinishRef.current.index === currentIdx &&
            now - lastFinishRef.current.ts < 1500
          ) {
            return;
          }
          lastFinishRef.current = { index: currentIdx, ts: now };

          clearPlayCheck();
          clearLoadRetries();
          clearEofWatchdog();
          clearSwitchingTimer();
          if (pauseDeferTimerRef.current !== null) {
            window.clearTimeout(pauseDeferTimerRef.current);
            pauseDeferTimerRef.current = null;
          }
          switchingTrackRef.current = false;
          isPlayingRef.current = false;
          setIsPlaying(false);
          setPositionMs(0);
          const nextIdx = currentIdx + 1;
          const nextTrack = effectiveTracksRef.current[nextIdx];
          if (nextIdx < totalTracksRef.current && nextTrack) {
            const nextUrl = nextTrack.embedTargetUrl || nextTrack.soundcloudUrl;
            pendingPlayRef.current = true;
            setIsLoading(true);
            setIframeMounted(true);
            setActiveIndex(nextIdx);
            if (widget && widgetReadyRef.current && nextUrl) {
              pendingPlayRef.current = false;
              loadTrackIntoWidget(widget, nextUrl, true);
            }
          } else {
            setIsLoading(false);
          }
        };

        widget.bind(WidgetFactory.Events.READY, onWidgetReady);
        widget.bind(WidgetFactory.Events.PLAY, markPlaybackActive);

        widget.bind(WidgetFactory.Events.SEEK, (payload) => {
          if (cancelled) return;
          clearEofWatchdog();
          const p = payload && typeof payload === 'object' ? (payload as SCPlayProgressPayload) : null;
          if (p && Number.isFinite(p.currentPosition) && p.currentPosition >= 0) {
            lastPositionMsRef.current = p.currentPosition;
            setPositionMs(p.currentPosition);
            if (
              !Number.isFinite(p.relativePosition) &&
              durationMsRef.current > 0
            ) {
              lastRelativePositionRef.current = Math.min(
                1,
                Math.max(0, p.currentPosition / durationMsRef.current)
              );
            }
          }
          if (
            p &&
            Number.isFinite(p.relativePosition) &&
            p.relativePosition >= 0 &&
            p.relativePosition <= 1
          ) {
            lastRelativePositionRef.current = p.relativePosition;
          }
        });

        widget.bind(WidgetFactory.Events.PAUSE, () => {
          if (cancelled || switchingTrackRef.current) return;
          clearPlayCheck();

          const commitPause = () => {
            if (cancelled || switchingTrackRef.current) return;
            isPlayingRef.current = false;
            setIsPlaying(false);
            setIsLoading(false);
            notifyAudioPlaybackStopped('poem_player');
          };

          if (isPlayingRef.current && widget) {
            const checkEofAndDefer = (dur: number, pos: number) => {
              if (cancelled || switchingTrackRef.current) return;
              const nearEof = isNearTrackEnd({
                durationMs: dur,
                positionMs: pos,
                lastPositionMs: lastPositionMsRef.current,
                lastRelativePosition: lastRelativePositionRef.current,
              });
              if (pauseDeferTimerRef.current !== null) {
                window.clearTimeout(pauseDeferTimerRef.current);
              }
              pauseDeferTimerRef.current = window.setTimeout(() => {
                pauseDeferTimerRef.current = null;
                if (cancelled || switchingTrackRef.current || !isPlayingRef.current) return;
                if (nearEof) {
                  try {
                    widget?.isPaused((paused) => {
                      if (!cancelled && paused && !switchingTrackRef.current && isPlayingRef.current) {
                        handleTrackFinished();
                      }
                    });
                    return;
                  } catch {
                    handleTrackFinished();
                    return;
                  }
                }
                commitPause();
              }, nearEof ? 350 : 180);
            };

            try {
              widget.getPosition((pos) => {
                if (cancelled || switchingTrackRef.current) return;
                const cachedDur = durationMsRef.current;
                if (cachedDur > 2500) {
                  checkEofAndDefer(cachedDur, pos);
                  return;
                }
                widget?.getDuration((fetchedDur) => {
                  if (Number.isFinite(fetchedDur) && fetchedDur > 0) {
                    durationMsRef.current = fetchedDur;
                    setDurationMs(fetchedDur);
                  }
                  checkEofAndDefer(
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

        widget.bind(WidgetFactory.Events.FINISH, handleTrackFinished);

        widget.bind(WidgetFactory.Events.PLAY_PROGRESS, (payload) => {
          if (cancelled || !payload || typeof payload !== 'object') return;
          const p = payload as SCPlayProgressPayload;
          const pos = Number.isFinite(p.currentPosition) ? p.currentPosition : null;
          const rel =
            Number.isFinite(p.relativePosition) && p.relativePosition >= 0 && p.relativePosition <= 1
              ? p.relativePosition
              : null;

          if (rel !== null) {
            lastRelativePositionRef.current = rel;
          }

          if (pos !== null) {
            lastPositionMsRef.current = pos;
            setPositionMs(pos);

            if (durationMsRef.current <= 0) {
              const activeUrl = loadedEmbedUrlRef.current;
              if (activeUrl && durationQueryAttemptedForUrlRef.current !== activeUrl) {
                durationQueryAttemptedForUrlRef.current = activeUrl;
                try {
                  widget?.getDuration((dur) => {
                    if (!cancelled && Number.isFinite(dur) && dur > 0) {
                      durationMsRef.current = dur;
                      setDurationMs(dur);
                    }
                  });
                } catch {
                  // Ignore duration query error
                }
              }
              if (durationMsRef.current <= 0 && pos > 1500 && rel !== null && rel > 0.05) {
                const inferredDur = Math.round(pos / rel);
                durationMsRef.current = inferredDur;
                setDurationMs(inferredDur);
              }
            }
          }

          if (switchingTrackRef.current) {
            if (pos !== null && pos > 0) {
              if (switchingMinPosObservedRef.current === null) {
                switchingMinPosObservedRef.current = pos;
              }
              if (pos < 12000 || pos > switchingMinPosObservedRef.current + 200) {
                markPlaybackActive();
              }
            }
            return;
          }

          if (isPlayingRef.current && widget) {
            const currentPos = pos ?? lastPositionMsRef.current;
            const dur = durationMsRef.current;
            const atTail =
              (rel !== null && rel >= 0.985) ||
              (dur > 3000 && currentPos >= dur - 1400);
            if (atTail) {
              if (eofWatchdogTimerRef.current === null) {
                eofWatchdogTimerRef.current = window.setTimeout(() => {
                  eofWatchdogTimerRef.current = null;
                  if (cancelled || switchingTrackRef.current || !isPlayingRef.current || !widget) {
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
                        !switchingTrackRef.current &&
                        isPlayingRef.current
                      ) {
                        handleTrackFinished();
                      }
                    });
                  } catch {
                    // Ignore watchdog probe error
                  }
                }, 2000);
              }
            } else {
              clearEofWatchdog();
            }
          }
        });

        widget.bind(WidgetFactory.Events.ERROR, () => {
          if (cancelled) return;
          clearPlayCheck();
          clearReadyFallback();
          clearLoadRetries();
          clearEofWatchdog();
          clearSwitchingTimer();
          if (pauseDeferTimerRef.current !== null) {
            window.clearTimeout(pauseDeferTimerRef.current);
            pauseDeferTimerRef.current = null;
          }
          switchingTrackRef.current = false;
          pendingPlayRef.current = false;
          isPlayingRef.current = false;
          setIsPlaying(false);
          setIsLoading(false);
          setShowNativeEmbed(true);
          setPlayerError('Не вдалося запустити трек — скористайтесь вбудованим плеєром нижче.');
        });

        const probeReady = () => {
          if (cancelled || widgetReadyRef.current || !widget) return;
          try {
            widget.isPaused((paused) => {
              if (cancelled || widgetReadyRef.current) return;
              onWidgetReady();
              if (!paused) {
                markPlaybackActive();
              }
            });
          } catch {}
        };
        const p1 = window.setTimeout(probeReady, 500);
        const p2 = window.setTimeout(probeReady, 1500);
        iframeEl.addEventListener('load', probeReady, { once: true });

        return () => {
          window.clearTimeout(p1);
          window.clearTimeout(p2);
          iframeEl.removeEventListener('load', probeReady);
        };
      })
      .catch(() => {
        if (cancelled) return;
        clearReadyFallback();
        pendingPlayRef.current = false;
        setIsLoading(false);
        setShowNativeEmbed(true);
        setPlayerError('Не вдалося завантажити плеєр SoundCloud.');
      });

    return () => {
      cancelled = true;
      loadTrackIntoWidgetRef.current = null;
      clearPlayCheck();
      clearReadyFallback();
      clearLoadRetries();
      clearEofWatchdog();
      clearSwitchingTimer();
      if (pauseDeferTimerRef.current !== null) {
        window.clearTimeout(pauseDeferTimerRef.current);
        pauseDeferTimerRef.current = null;
      }
      switchingTrackRef.current = false;
      widgetReadyRef.current = false;
      try {
        widget?.pause();
      } catch {
        // Ignore cleanup errors
      }
      widgetRef.current = null;
    };
  }, [iframeMounted, playerSrc]);

  useEffect(() => {
    if (!iframeMounted || !activeEmbedUrl) return;
    const w = widgetRef.current;
    if (!w || !widgetReadyRef.current) return;
    if (loadedEmbedUrlRef.current === activeEmbedUrl) return;

    const shouldPlay = pendingPlayRef.current;
    pendingPlayRef.current = false;
    loadTrackIntoWidgetRef.current?.(w, activeEmbedUrl, shouldPlay);
  }, [activeEmbedUrl, iframeMounted]);

  const handleTogglePlay = () => {
    selectAndPlayIndex(safeActiveIndex);
  };

  const handleSeek = (nextMs: number) => {
    setPositionMs(nextMs);
    if (widgetRef.current && widgetReadyRef.current) {
      try {
        widgetRef.current.seekTo(nextMs);
      } catch {
        // Ignore seek error
      }
    }
  };

  if (!activeTrack) return null;

  const hasPlaylist = effectiveTracks.length > 1;
  const progressPct =
    durationMs > 0 ? Math.min(100, Math.max(0, (positionMs / durationMs) * 100)) : 0;

  const containerStyle = hasCustomBackground
    ? {
        backgroundColor: isDarkBackground
          ? 'rgba(0, 0, 0, 0.24)'
          : 'rgba(255, 255, 255, 0.42)',
        color: textColor || undefined,
      }
    : undefined;

  const buttonSecondaryStyle = hasCustomBackground
    ? {
        backgroundColor: isDarkBackground
          ? 'rgba(255, 255, 255, 0.14)'
          : 'rgba(0, 0, 0, 0.08)',
        color: textColor || undefined,
      }
    : undefined;

  const playButtonStyle = hasCustomBackground
    ? {
        backgroundColor: isDarkBackground
          ? 'rgba(255, 255, 255, 0.92)'
          : '#141413',
        color: isDarkBackground ? '#141413' : '#FFFFFF',
      }
    : undefined;

  const rangeTrackColor = hasCustomBackground
    ? isDarkBackground
      ? 'rgba(255,255,255,0.9)'
      : '#141413'
    : '#315E3C';
  const rangeBaseColor = hasCustomBackground
    ? isDarkBackground
      ? 'rgba(255,255,255,0.22)'
      : 'rgba(0,0,0,0.16)'
    : 'rgba(120,120,114,0.22)';

  return (
    <div
      style={containerStyle}
      className={`rounded-2xl p-3.5 sm:p-4 space-y-3 transition-colors ${
        hasCustomBackground
          ? ''
          : 'bg-paper-oat dark:bg-white/[0.04]'
      }`}
    >
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={handleTogglePlay}
          style={playButtonStyle}
          aria-label={isPlaying ? `Пауза: ${activeTrack.title}` : `Відтворити: ${activeTrack.title}`}
          className={`w-10 h-10 rounded-xl inline-flex items-center justify-center shrink-0 active:scale-[0.96] transition-transform cursor-pointer ${
            hasCustomBackground ? '' : 'bg-pine text-paper dark:bg-silver dark:text-night'
          }`}
        >
          {isLoading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : isPlaying ? (
            <Pause className="w-4 h-4 fill-current" />
          ) : (
            <Play className="w-4 h-4 fill-current ml-0.5" />
          )}
        </button>

        {safeArtwork && !artworkFailed ? (
          <img
            src={safeArtwork}
            alt={activeTrack.title}
            width={40}
            height={40}
            loading="lazy"
            decoding="async"
            onError={() => setArtworkFailed(true)}
            className="w-10 h-10 rounded-lg object-cover shrink-0 bg-black/10"
          />
        ) : (
          <div
            aria-hidden="true"
            style={buttonSecondaryStyle}
            className={`w-10 h-10 rounded-lg shrink-0 flex items-center justify-center ${
              hasCustomBackground
                ? ''
                : 'bg-paper-sand dark:bg-night-hover text-ink-muted dark:text-parchment'
            }`}
          >
            <Music2 className="w-4 h-4" strokeWidth={1.65} />
          </div>
        )}

        <div className="min-w-0 flex-1">
          <p
            style={textColor ? { color: textColor } : undefined}
            className={`text-sm font-semibold truncate leading-snug ${
              textColor ? '' : 'text-ink dark:text-cream'
            }`}
          >
            {activeTrack.title}
          </p>
          <p
            style={textColor ? { color: textColor, opacity: 0.78 } : undefined}
            className={`text-xs truncate ${
              textColor ? '' : 'text-ink-muted dark:text-sandstone-light'
            }`}
          >
            {activeTrack.artist} · SoundCloud
            {hasPlaylist ? ` · ${safeActiveIndex + 1}/${effectiveTracks.length}` : ''}
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {hasPlaylist && (
            <>
              <button
                type="button"
                onClick={() =>
                  selectAndPlayIndex(
                    (safeActiveIndex - 1 + effectiveTracks.length) % effectiveTracks.length
                  )
                }
                aria-label="Попередня пісня"
                title="Попередня пісня"
                style={textColor ? { color: textColor, opacity: 0.85 } : undefined}
                className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                  hasCustomBackground
                    ? 'hover:bg-black/10'
                    : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-paper-sand dark:hover:bg-night-elevated'
                }`}
              >
                <ChevronLeft className="w-4 h-4" strokeWidth={1.75} />
              </button>
              <button
                type="button"
                onClick={() =>
                  selectAndPlayIndex((safeActiveIndex + 1) % effectiveTracks.length)
                }
                aria-label="Наступна пісня"
                title="Наступна пісня"
                style={textColor ? { color: textColor, opacity: 0.85 } : undefined}
                className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                  hasCustomBackground
                    ? 'hover:bg-black/10'
                    : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-paper-sand dark:hover:bg-night-elevated'
                }`}
              >
                <ChevronRight className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </>
          )}
          {safeHref && (
            <a
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              title="Відкрити на SoundCloud"
              aria-label={`Відкрити «${activeTrack.title}» на SoundCloud`}
              style={textColor ? { color: textColor, opacity: 0.85 } : undefined}
              className={`p-2 rounded-lg transition-colors ${
                hasCustomBackground
                  ? 'hover:bg-black/10'
                  : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-paper-sand dark:hover:bg-night-elevated'
              }`}
            >
              <ExternalLink className="w-4 h-4" strokeWidth={1.75} />
            </a>
          )}
        </div>
      </div>

      {(durationMs > 0 || isPlaying) && (
        <div className="flex items-center gap-2.5">
          <span
            style={textColor ? { color: textColor, opacity: 0.78 } : undefined}
            className={`font-mono text-xs tabular-nums w-11 ${
              textColor ? '' : 'text-ink-muted dark:text-sandstone-light'
            }`}
          >
            {formatDurationMs(positionMs)}
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(durationMs, 1000)}
            value={Math.min(positionMs, Math.max(durationMs, 1000))}
            onChange={(e) => handleSeek(Number(e.target.value))}
            aria-label={`Перемотати «${activeTrack.title}»`}
            style={{
              background: `linear-gradient(to right, ${rangeTrackColor} ${progressPct}%, ${rangeBaseColor} ${progressPct}%)`,
            }}
            className="flex-1 h-1.5 rounded-full appearance-none cursor-pointer accent-current"
          />
          <span
            style={textColor ? { color: textColor, opacity: 0.78 } : undefined}
            className={`font-mono text-xs tabular-nums w-11 text-right ${
              textColor ? '' : 'text-ink-muted dark:text-sandstone-light'
            }`}
          >
            {formatDurationMs(durationMs)}
          </span>
        </div>
      )}

      {hasPlaylist && (
        <div
          className={`pt-2 border-t space-y-1 ${
            hasCustomBackground
              ? isDarkBackground
                ? 'border-white/15'
                : 'border-black/10'
              : 'border-black/8 dark:border-white/10'
          }`}
        >
          {effectiveTracks.map((item, idx) => {
            const isCurrent = idx === safeActiveIndex;
            const activeRowClass = hasCustomBackground
              ? isDarkBackground
                ? 'bg-white/15 font-semibold'
                : 'bg-black/10 font-semibold'
              : 'bg-paper-sand dark:bg-night-lift font-semibold';
            const idleRowClass = hasCustomBackground
              ? isDarkBackground
                ? 'hover:bg-white/10'
                : 'hover:bg-black/5'
              : 'hover:bg-paper-sand/60 dark:hover:bg-night-card';
            return (
              <div
                key={`${item.id}-${idx}`}
                className={`w-full flex items-center gap-1.5 px-2 py-1 rounded-xl text-xs transition-colors ${
                  isCurrent ? activeRowClass : idleRowClass
                }`}
              >
                <button
                  type="button"
                  onClick={() => selectAndPlayIndex(idx)}
                  style={
                    textColor
                      ? { color: textColor, opacity: isCurrent ? 1 : 0.82 }
                      : undefined
                  }
                  className="flex items-center gap-2.5 flex-1 min-w-0 py-0.5 text-left cursor-pointer"
                >
                  <span className="font-mono text-xs tabular-nums w-6 text-center shrink-0 opacity-75">
                    {isCurrent && isPlaying ? (
                      <Pause className="w-3 h-3 inline fill-current" />
                    ) : isCurrent ? (
                      <Play className="w-3 h-3 inline fill-current" />
                    ) : (
                      String(idx + 1).padStart(2, '0')
                    )}
                  </span>
                  <span className="truncate flex-1 min-w-0">
                    {item.title}
                  </span>
                  <span className="truncate max-w-[34%] text-xs opacity-70 shrink-0">
                    {item.artist}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}

      {playerError && (
        <p
          style={textColor ? { color: textColor, opacity: 0.9 } : undefined}
          className={`text-xs ${textColor ? '' : 'text-amber-700 dark:text-amber-300'}`}
        >
          {playerError}
        </p>
      )}

      {iframeMounted && playerSrc && (
        <div
          aria-hidden={!showNativeEmbed}
          className={
            showNativeEmbed
              ? 'pt-1 overflow-hidden rounded-xl'
              : 'relative h-[1px] overflow-hidden opacity-100 pointer-events-none'
          }
        >
          <iframe
            key={tracksSignature}
            ref={iframeRef}
            title={`${activeTrack.title} — SoundCloud`}
            src={playerSrc}
            allow="autoplay; encrypted-media; fullscreen"
            tabIndex={showNativeEmbed ? 0 : -1}
            className="w-full h-[166px] rounded-xl border-0 block opacity-100"
          />
        </div>
      )}
    </div>
  );
}
