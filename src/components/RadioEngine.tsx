import { X } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../store/useAuthStore.ts';
import { useCatalogStore } from '../store/useCatalogStore.ts';
import {
  consumePendingRadioActions,
  resetRadioHandlersToDefault,
  restorePendingRadioActions,
  useRadioStore,
  type PendingRadioAction,
  type RadioPlaybackScope,
} from '../store/useRadioStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import { useWeeklyMusicStore } from '../store/useWeeklyMusicStore.ts';
import type { RadioTrack } from '../types.ts';
import {
  hasRadioTelemetryWaveform,
  setRadioTelemetryWaveform,
  updateRadioTelemetryPlayback,
} from '../utils/radioAudioTelemetry.ts';
import {
  subscribeRadioTracks,
  syncLegacyServerTracksToFirestore,
} from '../utils/radioFirestore.ts';
import { sortUnifiedRadioTracks, useRadioDerivedState } from '../utils/radioSelectors.ts';
import {
  fetchSoundCloudWaveform,
  getSoundCloudPlayerSrc,
  loadSoundCloudWidgetApi,
  type SCPlayProgressPayload,
  type SCWidgetInstance,
} from '../utils/soundcloudWidget.ts';

interface RadioEngineProps {
  getGuestToken: (forceRefresh?: boolean) => Promise<string | null>;
  getAdminToken: (forceRefresh?: boolean) => Promise<string | null>;
}

const RADIO_IFRAME_ID = 'dankiv-sc-radio-widget';
const MAX_CONSECUTIVE_SKIP_ERRORS = 3;

let sharedUnlockAudioCtx: AudioContext | null = null;

function unlockPwaAudioSession(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedUnlockAudioCtx || sharedUnlockAudioCtx.state === 'closed') {
      sharedUnlockAudioCtx = new AudioCtx();
    }
    if (sharedUnlockAudioCtx.state === 'suspended') {
      void sharedUnlockAudioCtx.resume().catch(() => {});
    }
    const buffer = sharedUnlockAudioCtx.createBuffer(1, 1, 22050);
    const source = sharedUnlockAudioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(sharedUnlockAudioCtx.destination);
    source.start(0);
  } catch {
    // Ignore AudioContext unlock restrictions
  }
}

export const RadioEngine = memo(function RadioEngine({
  getGuestToken,
  getAdminToken,
}: RadioEngineProps) {
  const guestUser = useAuthStore((s) => s.guestUser);
  const isAdmin = useAuthStore((s) => s.isAdmin);
  const activeSection = useUiStore((s) => s.activeSection);
  const poetryImmersionMode = useUiStore((s) => s.poetryImmersionMode);
  const isPoetryImmersed = activeSection === 'poetry' && poetryImmersionMode;

  const serverRadioTracks = useCatalogStore((s) => s.catalog?.radioTracks);
  const setRadioTracksInCatalog = useCatalogStore((s) => s.setRadioTracksInCatalog);
  const updateRadioTrackPlaysInCatalog = useCatalogStore((s) => s.updateRadioTrackPlaysInCatalog);

  const firestoreRadioTracks = useRadioStore((s) => s.firestoreRadioTracks);
  const radioPlaybackScope = useRadioStore((s) => s.radioPlaybackScope);
  const radioCurrentTrackId = useRadioStore((s) => s.radioCurrentTrackId);
  const radioIsPlaying = useRadioStore((s) => s.radioIsPlaying);
  const radioIsLoadingTrack = useRadioStore((s) => s.radioIsLoadingTrack);
  const radioDurationMs = useRadioStore((s) => s.radioDurationMs);
  const radioVolume = useRadioStore((s) => s.radioVolume);
  const radioIsMuted = useRadioStore((s) => s.radioIsMuted);
  const radioBootstrapSrc = useRadioStore((s) => s.radioBootstrapSrc);
  const radioShowDirectEmbed = useRadioStore((s) => s.radioShowDirectEmbed);

  const requestRadioEngine = useRadioStore((s) => s.requestRadioEngine);
  const setFirestoreRadioTracks = useRadioStore((s) => s.setFirestoreRadioTracks);
  const setHasHydratedFirestoreRadio = useRadioStore((s) => s.setHasHydratedFirestoreRadio);
  const setRadioPlaybackScope = useRadioStore((s) => s.setRadioPlaybackScope);
  const setRadioCurrentTrackId = useRadioStore((s) => s.setRadioCurrentTrackId);
  const setRadioIsPlaying = useRadioStore((s) => s.setRadioIsPlaying);
  const setRadioIsLoadingTrack = useRadioStore((s) => s.setRadioIsLoadingTrack);
  const setRadioPositionMs = useRadioStore((s) => s.setRadioPositionMs);
  const setRadioDurationMs = useRadioStore((s) => s.setRadioDurationMs);
  const setRadioVolume = useRadioStore((s) => s.setRadioVolume);
  const setRadioIsMuted = useRadioStore((s) => s.setRadioIsMuted);
  const setRadioPlayerError = useRadioStore((s) => s.setRadioPlayerError);
  const setRadioBootstrapSrc = useRadioStore((s) => s.setRadioBootstrapSrc);
  const setRadioShowDirectEmbed = useRadioStore((s) => s.setRadioShowDirectEmbed);
  const setHandlers = useRadioStore((s) => s.setHandlers);

  const { allRadioTracks, radioTracks, savedRadioTracks, activeRadioTrack } =
    useRadioDerivedState();

  const isGuestAuthenticated = Boolean(guestUser);

  const legacyRadioSeededRef = useRef(false);
  const hadFirestoreRadioTracksRef = useRef(false);
  const radioCloudMutationUntilRef = useRef(0);
  const serverRadioSyncedRef = useRef<string | null>(null);

  const radioIframeRef = useRef<HTMLIFrameElement | null>(null);
  const radioWidgetRef = useRef<SCWidgetInstance | null>(null);
  const radioWidgetReadyRef = useRef(false);
  const radioBootstrapSrcRef = useRef<string | null>(null);
  radioBootstrapSrcRef.current = radioBootstrapSrc;
  const radioBootstrapInFlightRef = useRef(false);
  const allRadioTracksRef = useRef<RadioTrack[]>(allRadioTracks);
  allRadioTracksRef.current = allRadioTracks;
  const radioTracksRef = useRef<RadioTrack[]>(radioTracks);
  radioTracksRef.current = radioTracks;
  const savedRadioTracksRef = useRef<RadioTrack[]>(savedRadioTracks);
  savedRadioTracksRef.current = savedRadioTracks;
  const radioPlaybackScopeRef = useRef<RadioPlaybackScope>(radioPlaybackScope);
  radioPlaybackScopeRef.current = radioPlaybackScope;
  const radioIsPlayingRef = useRef(radioIsPlaying);
  radioIsPlayingRef.current = radioIsPlaying;
  const radioCurrentTrackIdRef = useRef<string | null>(radioCurrentTrackId);
  radioCurrentTrackIdRef.current = radioCurrentTrackId;
  const radioLoadedUrlRef = useRef<string | null>(null);
  const radioPendingAutoPlayRef = useRef(false);
  const radioVolumeRef = useRef(radioVolume);
  radioVolumeRef.current = radioVolume;
  const radioIsMutedRef = useRef(radioIsMuted);
  radioIsMutedRef.current = radioIsMuted;
  const userInitiatedPauseRef = useRef(false);
  const lastPlayAttemptAtRef = useRef(0);
  const lastSeekAtRef = useRef(0);
  const playConfirmedProgressRef = useRef(false);
  const playBounceRetryRef = useRef(0);
  const consecutiveErrorsRef = useRef(0);
  const pendingRetryTimerRef = useRef<number | null>(null);
  const loadInProgressTimerRef = useRef<number | null>(null);
  const activeLoadSeqRef = useRef(0);
  const loadStallRetryCountRef = useRef(0);
  const loadStallRetryInProgressRef = useRef(false);
  const radioIframeInitialUrlRef = useRef<string | null>(null);
  const loadTrackIntoWidgetRef = useRef<(embedTargetUrl: string, autoPlay: boolean) => void>(() => {});
  const volumeVerifyTimersRef = useRef<number[]>([]);
  const radioFinishingTransitionUntilRef = useRef(0);
  const radioFinishHandledUntilRef = useRef(0);
  const radioLoadInProgressRef = useRef(false);
  const radioDurationMsRef = useRef(radioDurationMs);
  radioDurationMsRef.current = radioDurationMs;
  const radioLastPositionRef = useRef(0);
  const radioLastRelativePositionRef = useRef(0);
  const playSessionSeqRef = useRef(1);
  const lastReportedPlaySessionRef = useRef(0);
  const adminPlaysHydratedRef = useRef(false);
  const [radioLoadAttemptSeq, setRadioLoadAttemptSeq] = useState(0);

  const reportRadioTrackPlay = useCallback(
    async (trackId: string) => {
      if (!trackId || !isGuestAuthenticated) return;
      try {
        const token = isAdmin
          ? (await getAdminToken().catch(() => null)) ??
            (await getGuestToken().catch(() => null))
          : await getGuestToken().catch(() => null);
        const res = await fetch(`/api/radio/tracks/${encodeURIComponent(trackId)}/play`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        });
        if (!res.ok) return;
        const data = (await res.json()) as { ok?: boolean; playsCount?: unknown };
        if (isAdmin && typeof data.playsCount === 'number') {
          updateRadioTrackPlaysInCatalog(trackId, data.playsCount);
        }
      } catch {
        // Non-blocking play tracking
      }
    },
    [
      getAdminToken,
      getGuestToken,
      isAdmin,
      isGuestAuthenticated,
      updateRadioTrackPlaysInCatalog,
    ]
  );
  const reportRadioTrackPlayRef = useRef(reportRadioTrackPlay);
  reportRadioTrackPlayRef.current = reportRadioTrackPlay;

  useEffect(() => {
    if (!isAdmin) {
      adminPlaysHydratedRef.current = false;
      return;
    }
    if (adminPlaysHydratedRef.current) return;
    let active = true;
    void getAdminToken()
      .then((token) => {
        if (!active || !token) return null;
        return fetch('/api/radio', {
          cache: 'no-store',
          headers: { Authorization: `Bearer ${token}` },
        });
      })
      .then((res) =>
        res && res.ok
          ? (res.json() as Promise<{
              tracks?: RadioTrack[];
            }>)
          : null
      )
      .then((data) => {
        if (!active || !data || !Array.isArray(data.tracks)) return;
        adminPlaysHydratedRef.current = true;
        setRadioTracksInCatalog(data.tracks);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isAdmin, getAdminToken, setRadioTracksInCatalog]);

  const clearPendingRetryTimer = useCallback(() => {
    if (pendingRetryTimerRef.current !== null) {
      window.clearTimeout(pendingRetryTimerRef.current);
      pendingRetryTimerRef.current = null;
    }
  }, []);

  const clearLoadInProgressTimer = useCallback(() => {
    if (loadInProgressTimerRef.current !== null) {
      window.clearTimeout(loadInProgressTimerRef.current);
      loadInProgressTimerRef.current = null;
    }
  }, []);

  const clearVolumeVerifyTimers = useCallback(() => {
    if (volumeVerifyTimersRef.current.length === 0) return;
    for (const timerId of volumeVerifyTimersRef.current) {
      window.clearTimeout(timerId);
    }
    volumeVerifyTimersRef.current = [];
  }, []);

  const applyWidgetVolume = useCallback((widget?: SCWidgetInstance | null) => {
    const targetWidget = widget ?? radioWidgetRef.current;
    if (!targetWidget) return;
    const targetVolume = radioIsMutedRef.current
      ? 0
      : Math.max(0, Math.min(100, Math.round(radioVolumeRef.current)));
    try {
      targetWidget.setVolume(targetVolume);
    } catch {
      // Ignore postMessage errors before iframe readiness
    }
  }, []);

  // Keep engine mounted across section transitions once visited so playback/pause state persists
  useEffect(() => {
    if (isGuestAuthenticated) {
      requestRadioEngine();
    }
  }, [isGuestAuthenticated, requestRadioEngine]);

  const getActiveQueueList = useCallback((scopeOverride?: RadioPlaybackScope): RadioTrack[] => {
    const scope = scopeOverride ?? radioPlaybackScopeRef.current;
    if (scope === 'saved') {
      return savedRadioTracksRef.current;
    }
    return radioTracksRef.current;
  }, []);

  const getTrackEmbedTarget = useCallback((track?: RadioTrack | null): string | null => {
    if (!track) return null;
    return track.embedTargetUrl || track.soundcloudUrl || null;
  }, []);

  const hydrateTrackWaveform = useCallback(
    async (trackId: string | null | undefined, widget?: SCWidgetInstance | null) => {
      if (!trackId || hasRadioTelemetryWaveform(trackId)) return;

      if (widget && typeof widget.getCurrentSound === 'function') {
        const waveformFromWidget = await new Promise<string | null>((resolve) => {
          let settled = false;
          const timer = window.setTimeout(() => {
            if (!settled) {
              settled = true;
              resolve(null);
            }
          }, 1500);
          try {
            widget.getCurrentSound((sound) => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timer);
              resolve(sound?.waveform_url ?? null);
            });
          } catch {
            if (!settled) {
              settled = true;
              window.clearTimeout(timer);
              resolve(null);
            }
          }
        });
        if (waveformFromWidget) {
          const samples = await fetchSoundCloudWaveform(waveformFromWidget);
          if (samples && samples.length > 0) {
            setRadioTelemetryWaveform(trackId, samples);
            return;
          }
        }
      }

      try {
        const token = await getGuestToken();
        if (!token) return;
        const res = await fetch(`/api/radio/waveform/${encodeURIComponent(trackId)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = (await res.json()) as { samples?: number[] };
        if (Array.isArray(data.samples) && data.samples.length > 0) {
          setRadioTelemetryWaveform(trackId, data.samples);
        }
      } catch {
        // Fallback rhythmic equalizer remains active if waveform unavailable
      }
    },
    [getGuestToken]
  );

  useEffect(() => {
    updateRadioTelemetryPlayback({
      isPlaying: Boolean(guestUser && radioIsPlaying),
      trackId: activeRadioTrack?.id ?? null,
      durationMs: radioDurationMs,
      volume: radioVolume,
      isMuted: radioIsMuted,
    });
  }, [
    guestUser,
    radioIsPlaying,
    activeRadioTrack?.id,
    radioDurationMs,
    radioVolume,
    radioIsMuted,
  ]);

  const bootstrapRadioIframe = useCallback(
    (targetUrl: string, autoPlay: boolean) => {
      const src = getSoundCloudPlayerSrc(targetUrl, autoPlay);
      if (!src) return;
      clearPendingRetryTimer();
      playSessionSeqRef.current += 1;
      radioLoadedUrlRef.current = targetUrl;
      radioIframeInitialUrlRef.current = targetUrl;
      radioPendingAutoPlayRef.current = autoPlay;
      playBounceRetryRef.current = 0;
      if (autoPlay) {
        userInitiatedPauseRef.current = false;
        lastPlayAttemptAtRef.current = Date.now();
        playConfirmedProgressRef.current = false;
        setRadioIsLoadingTrack(true);
        setRadioLoadAttemptSeq((s) => s + 1);
      }
      if (radioBootstrapInFlightRef.current) return;
      radioBootstrapInFlightRef.current = true;
      void loadSoundCloudWidgetApi()
        .then(() => {
          radioBootstrapInFlightRef.current = false;
          const latestTarget = radioLoadedUrlRef.current || targetUrl;
          const latestSrc = getSoundCloudPlayerSrc(latestTarget, radioPendingAutoPlayRef.current);
          if (latestSrc) {
            radioIframeInitialUrlRef.current = latestTarget;
            setRadioBootstrapSrc(latestSrc);
          }
        })
        .catch(() => {
          radioBootstrapInFlightRef.current = false;
          radioPendingAutoPlayRef.current = false;
          setRadioIsLoadingTrack(false);
          setRadioPlayerError('Не вдалося завантажити плеєр SoundCloud.');
        });
    },
    [clearPendingRetryTimer, setRadioBootstrapSrc, setRadioIsLoadingTrack, setRadioPlayerError]
  );

  const loadTrackIntoWidget = useCallback(
    (embedTargetUrl: string, autoPlay: boolean) => {
      clearPendingRetryTimer();
      playSessionSeqRef.current += 1;
      const isStallRetry = loadStallRetryInProgressRef.current;
      loadStallRetryInProgressRef.current = false;
      if (!isStallRetry) {
        loadStallRetryCountRef.current = 0;
      }

      const widget = radioWidgetRef.current;
      if (!widget || !radioWidgetReadyRef.current) {
        radioLoadedUrlRef.current = embedTargetUrl;
        radioPendingAutoPlayRef.current = autoPlay;
        playBounceRetryRef.current = 0;
        if (autoPlay) {
          userInitiatedPauseRef.current = false;
          lastPlayAttemptAtRef.current = Date.now();
          playConfirmedProgressRef.current = false;
          setRadioIsLoadingTrack(true);
          setRadioLoadAttemptSeq((s) => s + 1);
        } else {
          setRadioIsPlaying(false);
          setRadioIsLoadingTrack(false);
        }
        return;
      }

      clearLoadInProgressTimer();
      const loadSeq = ++activeLoadSeqRef.current;
      radioLoadInProgressRef.current = true;
      radioWidgetReadyRef.current = false;
      radioLoadedUrlRef.current = embedTargetUrl;
      radioIframeInitialUrlRef.current = embedTargetUrl;
      radioPendingAutoPlayRef.current = autoPlay;
      playBounceRetryRef.current = 0;
      radioLastPositionRef.current = 0;
      radioLastRelativePositionRef.current = 0;
      if (autoPlay) {
        userInitiatedPauseRef.current = false;
        lastPlayAttemptAtRef.current = Date.now();
        playConfirmedProgressRef.current = false;
        setRadioIsLoadingTrack(true);
        setRadioLoadAttemptSeq((s) => s + 1);
      } else {
        setRadioIsPlaying(false);
        setRadioIsLoadingTrack(false);
      }
      setRadioPositionMs(0);
      setRadioDurationMs(0);
      setRadioPlayerError(null);

      const stallTimer = window.setTimeout(() => {
        if (loadInProgressTimerRef.current === stallTimer) {
          loadInProgressTimerRef.current = null;
        }
        if (activeLoadSeqRef.current !== loadSeq) return;
        if (radioWidgetRef.current !== widget) {
          radioLoadInProgressRef.current = false;
          return;
        }
        if (!radioLoadInProgressRef.current) return;
        radioLoadInProgressRef.current = false;
        radioWidgetReadyRef.current = true;

        const latestUrl = radioLoadedUrlRef.current;
        if (latestUrl && loadStallRetryCountRef.current < 1) {
          loadStallRetryCountRef.current += 1;
          loadStallRetryInProgressRef.current = true;
          const shouldAutoPlay =
            radioPendingAutoPlayRef.current && !userInitiatedPauseRef.current;
          loadTrackIntoWidgetRef.current(latestUrl, shouldAutoPlay);
        }
      }, 8000);
      loadInProgressTimerRef.current = stallTimer;

      widget.load(embedTargetUrl, {
        auto_play: autoPlay,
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
          if (activeLoadSeqRef.current !== loadSeq) return;
          clearLoadInProgressTimer();
          if (radioWidgetRef.current !== widget) {
            radioLoadInProgressRef.current = false;
            return;
          }
          if (radioLoadedUrlRef.current !== embedTargetUrl) {
            radioLoadInProgressRef.current = false;
            radioWidgetReadyRef.current = true;
            const latestUrl = radioLoadedUrlRef.current;
            if (latestUrl) {
              const shouldAutoPlay =
                radioPendingAutoPlayRef.current && !userInitiatedPauseRef.current;
              loadTrackIntoWidgetRef.current(latestUrl, shouldAutoPlay);
            }
            return;
          }
          loadStallRetryCountRef.current = 0;
          radioLoadInProgressRef.current = false;
          radioWidgetReadyRef.current = true;
          applyWidgetVolume(widget);
          widget.getDuration((dur) => {
            if (Number.isFinite(dur) && dur > 0) {
              radioDurationMsRef.current = dur;
              setRadioDurationMs(dur);
            }
          });
          const activeId = radioCurrentTrackIdRef.current ?? radioTracksRef.current[0]?.id;
          if (activeId) {
            void hydrateTrackWaveform(activeId, widget);
          }
          if (radioPendingAutoPlayRef.current && !userInitiatedPauseRef.current) {
            lastPlayAttemptAtRef.current = Date.now();
            playConfirmedProgressRef.current = false;
            setRadioIsLoadingTrack(true);
            window.setTimeout(() => {
              if (
                radioWidgetRef.current !== widget ||
                radioLoadedUrlRef.current !== embedTargetUrl ||
                !radioPendingAutoPlayRef.current ||
                radioIsPlayingRef.current ||
                userInitiatedPauseRef.current
              ) {
                return;
              }
              widget.play();
            }, 90);
          } else {
            radioPendingAutoPlayRef.current = false;
            setRadioIsLoadingTrack(false);
          }
        },
      });
    },
    [
      applyWidgetVolume,
      clearLoadInProgressTimer,
      clearPendingRetryTimer,
      hydrateTrackWaveform,
      setRadioDurationMs,
      setRadioIsLoadingTrack,
      setRadioIsPlaying,
      setRadioPlayerError,
      setRadioPositionMs,
    ]
  );
  loadTrackIntoWidgetRef.current = loadTrackIntoWidget;

  const runRadioSelectTrack = useCallback(
    (trackId: string, autoPlay = true, scope?: RadioPlaybackScope): boolean => {
      if (!isGuestAuthenticated) return false;
      if (autoPlay) unlockPwaAudioSession();
      if (scope) {
        setRadioPlaybackScope(scope);
        radioPlaybackScopeRef.current = scope;
      }
      const target =
        savedRadioTracksRef.current.find((t) => t.id === trackId) ??
        allRadioTracksRef.current.find((t) => t.id === trackId) ??
        radioTracksRef.current.find((t) => t.id === trackId);
      if (!target) return false;

      if (autoPlay) {
        userInitiatedPauseRef.current = false;
        consecutiveErrorsRef.current = 0;
      }
      radioCurrentTrackIdRef.current = target.id;
      setRadioCurrentTrackId(target.id);
      setRadioPlayerError(null);

      const targetUrl = getTrackEmbedTarget(target);
      if (targetUrl) {
        if (targetUrl === radioLoadedUrlRef.current && radioWidgetRef.current && radioWidgetReadyRef.current) {
          if (autoPlay && !radioIsPlayingRef.current) {
            radioPendingAutoPlayRef.current = true;
            lastPlayAttemptAtRef.current = Date.now();
            setRadioIsLoadingTrack(true);
            setRadioLoadAttemptSeq((s) => s + 1);
            radioWidgetRef.current.play();
          }
          return true;
        }
        if (!radioBootstrapSrcRef.current) {
          bootstrapRadioIframe(targetUrl, autoPlay);
          return true;
        }
        loadTrackIntoWidget(targetUrl, autoPlay);
      }
      return true;
    },
    [
      isGuestAuthenticated,
      getTrackEmbedTarget,
      bootstrapRadioIframe,
      loadTrackIntoWidget,
      setRadioPlaybackScope,
      setRadioCurrentTrackId,
      setRadioIsLoadingTrack,
      setRadioPlayerError,
    ]
  );

  const handleRadioSelectTrack = useCallback(
    (trackId: string, autoPlay = true, scope?: RadioPlaybackScope) => {
      void runRadioSelectTrack(trackId, autoPlay, scope);
    },
    [runRadioSelectTrack]
  );

  const runAdvanceQueueTrack = useCallback(
    (direction: 1 | -1, resetErrorCounter = false): boolean => {
      if (!isGuestAuthenticated) return false;
      const list = getActiveQueueList();
      if (list.length === 0) {
        radioPendingAutoPlayRef.current = false;
        setRadioIsPlaying(false);
        setRadioIsLoadingTrack(false);
        return false;
      }
      if (resetErrorCounter) {
        consecutiveErrorsRef.current = 0;
      }
      userInitiatedPauseRef.current = false;
      radioFinishingTransitionUntilRef.current = Date.now() + 2000;

      if (list.length === 1) {
        const only = list[0];
        radioCurrentTrackIdRef.current = only.id;
        setRadioCurrentTrackId(only.id);
        setRadioPositionMs(0);
        if (radioWidgetRef.current && radioWidgetReadyRef.current) {
          playSessionSeqRef.current += 1;
          radioPendingAutoPlayRef.current = true;
          lastPlayAttemptAtRef.current = Date.now();
          playConfirmedProgressRef.current = false;
          setRadioIsLoadingTrack(true);
          setRadioLoadAttemptSeq((s) => s + 1);
          const w = radioWidgetRef.current;
          w.seekTo(0);
          window.setTimeout(() => {
            if (!userInitiatedPauseRef.current) {
              w.play();
            }
          }, 70);
        } else {
          const targetUrl = getTrackEmbedTarget(only);
          if (targetUrl) {
            if (!radioBootstrapSrcRef.current) {
              bootstrapRadioIframe(targetUrl, true);
            } else {
              loadTrackIntoWidget(targetUrl, true);
            }
          }
        }
        return true;
      }

      const curIdx = list.findIndex((t) => t.id === radioCurrentTrackIdRef.current);
      const nextIdx =
        curIdx >= 0
          ? (curIdx + direction + list.length) % list.length
          : direction > 0
            ? 0
            : list.length - 1;
      const nextTrack = list[nextIdx];
      radioCurrentTrackIdRef.current = nextTrack.id;
      setRadioCurrentTrackId(nextTrack.id);
      setRadioPlayerError(null);
      const targetUrl = getTrackEmbedTarget(nextTrack);
      if (targetUrl) {
        if (!radioBootstrapSrcRef.current) {
          bootstrapRadioIframe(targetUrl, true);
          return true;
        }
        loadTrackIntoWidget(targetUrl, true);
      }
      return true;
    },
    [
      isGuestAuthenticated,
      getActiveQueueList,
      getTrackEmbedTarget,
      bootstrapRadioIframe,
      loadTrackIntoWidget,
      setRadioCurrentTrackId,
      setRadioIsLoadingTrack,
      setRadioIsPlaying,
      setRadioPlayerError,
      setRadioPositionMs,
    ]
  );

  const handleRadioNextTrack = useCallback(() => {
    unlockPwaAudioSession();
    void runAdvanceQueueTrack(1, true);
  }, [runAdvanceQueueTrack]);

  const handleRadioAutoAdvance = useCallback(() => {
    void runAdvanceQueueTrack(1, false);
  }, [runAdvanceQueueTrack]);

  const runRadioPrevTrack = useCallback((): boolean => {
    if (!isGuestAuthenticated) return false;
    unlockPwaAudioSession();
    // If more than 4 seconds into the track, restart it before jumping back
    if (radioLastPositionRef.current > 4000 && radioWidgetRef.current && radioWidgetReadyRef.current) {
      lastSeekAtRef.current = Date.now();
      radioLastPositionRef.current = 0;
      setRadioPositionMs(0);
      radioWidgetRef.current.seekTo(0);
      if (!radioIsPlayingRef.current) {
        userInitiatedPauseRef.current = false;
        radioPendingAutoPlayRef.current = true;
        setRadioLoadAttemptSeq((s) => s + 1);
        radioWidgetRef.current.play();
      }
      return true;
    }
    return runAdvanceQueueTrack(-1, true);
  }, [isGuestAuthenticated, runAdvanceQueueTrack, setRadioPositionMs]);

  const handleRadioPrevTrack = useCallback(() => {
    void runRadioPrevTrack();
  }, [runRadioPrevTrack]);

  const runRadioTogglePlay = useCallback((): boolean => {
    const queue = getActiveQueueList();
    const targetTrack =
      activeRadioTrack ??
      queue.find((t) => t.id === radioCurrentTrackIdRef.current) ??
      queue[0] ??
      null;
    const targetUrl = getTrackEmbedTarget(targetTrack);
    if (!isGuestAuthenticated || !targetTrack || !targetUrl) return false;
    unlockPwaAudioSession();

    clearPendingRetryTimer();
    setRadioPlayerError(null);
    const widget = radioWidgetRef.current;

    if (radioIsPlayingRef.current || radioPendingAutoPlayRef.current) {
      radioPendingAutoPlayRef.current = false;
      userInitiatedPauseRef.current = true;
      setRadioIsPlaying(false);
      setRadioIsLoadingTrack(false);
      if (widget && radioWidgetReadyRef.current) {
        widget.pause();
      }
      return true;
    }

    if (radioCurrentTrackIdRef.current !== targetTrack.id) {
      radioCurrentTrackIdRef.current = targetTrack.id;
      setRadioCurrentTrackId(targetTrack.id);
    }

    consecutiveErrorsRef.current = 0;
    playBounceRetryRef.current = 0;
    userInitiatedPauseRef.current = false;

    if (widget && radioWidgetReadyRef.current && radioLoadedUrlRef.current === targetUrl) {
      radioPendingAutoPlayRef.current = true;
      lastPlayAttemptAtRef.current = Date.now();
      playConfirmedProgressRef.current = false;
      setRadioIsLoadingTrack(true);
      setRadioLoadAttemptSeq((s) => s + 1);
      widget.play();
      return true;
    }

    radioPendingAutoPlayRef.current = true;
    lastPlayAttemptAtRef.current = Date.now();
    playConfirmedProgressRef.current = false;
    setRadioIsLoadingTrack(true);
    if (!radioBootstrapSrcRef.current) {
      bootstrapRadioIframe(targetUrl, true);
    } else {
      loadTrackIntoWidget(targetUrl, true);
    }
    return true;
  }, [
    isGuestAuthenticated,
    activeRadioTrack,
    getActiveQueueList,
    getTrackEmbedTarget,
    clearPendingRetryTimer,
    bootstrapRadioIframe,
    loadTrackIntoWidget,
    setRadioCurrentTrackId,
    setRadioIsPlaying,
    setRadioIsLoadingTrack,
    setRadioPlayerError,
  ]);

  const handleRadioTogglePlay = useCallback(() => {
    void runRadioTogglePlay();
  }, [runRadioTogglePlay]);

  const handleRadioSeekTo = useCallback(
    (ms: number) => {
      const clamped = Math.max(0, Math.min(ms, radioDurationMsRef.current || ms));
      lastSeekAtRef.current = Date.now();
      radioLastPositionRef.current = clamped;
      setRadioPositionMs(clamped);
      updateRadioTelemetryPlayback({ positionMs: clamped });
      if (radioWidgetRef.current && radioWidgetReadyRef.current) {
        radioWidgetRef.current.seekTo(clamped);
      }
    },
    [setRadioPositionMs]
  );

  const handleRadioVolumeChange = useCallback(
    (nextVol: number) => {
      unlockPwaAudioSession();
      const clamped = Math.max(0, Math.min(100, Math.round(nextVol)));
      radioVolumeRef.current = clamped;
      radioIsMutedRef.current = clamped === 0;
      setRadioVolume(clamped);
      setRadioIsMuted(clamped === 0);
      updateRadioTelemetryPlayback({ volume: clamped, isMuted: clamped === 0 });
      if (radioWidgetRef.current) {
        try {
          radioWidgetRef.current.setVolume(clamped);
        } catch {
          // Synced automatically once widget reports ready/play
        }
      }
    },
    [setRadioIsMuted, setRadioVolume]
  );

  const handleRadioToggleMute = useCallback(() => {
    unlockPwaAudioSession();
    setRadioIsMuted((prev) => {
      const next = !prev;
      radioIsMutedRef.current = next;
      updateRadioTelemetryPlayback({ isMuted: next });
      if (radioWidgetRef.current) {
        try {
          radioWidgetRef.current.setVolume(next ? 0 : radioVolumeRef.current);
        } catch {
          // Synced automatically once widget reports ready/play
        }
      }
      return next;
    });
  }, [setRadioIsMuted]);

  const runRadioScopeChange = useCallback(
    (nextScope: RadioPlaybackScope, forceSync = false): boolean => {
      if (!isGuestAuthenticated) return false;
      if (!forceSync && nextScope === radioPlaybackScopeRef.current) return true;
      setRadioPlaybackScope(nextScope);
      radioPlaybackScopeRef.current = nextScope;
      setRadioPlayerError(null);

      const nextList = getActiveQueueList(nextScope);
      if (nextList.length === 0) {
        return allRadioTracksRef.current.length > 0;
      }

      const curId = radioCurrentTrackIdRef.current;
      if (curId && nextList.some((t) => t.id === curId)) {
        return true;
      }

      const firstTrack = nextList[0];
      radioCurrentTrackIdRef.current = firstTrack.id;
      setRadioCurrentTrackId(firstTrack.id);
      const shouldAutoPlay = Boolean(isGuestAuthenticated && radioIsPlayingRef.current);
      const targetUrl = getTrackEmbedTarget(firstTrack);
      if (isGuestAuthenticated && targetUrl) {
        if (!radioBootstrapSrcRef.current) {
          if (shouldAutoPlay) {
            bootstrapRadioIframe(targetUrl, true);
          }
          return true;
        }
        loadTrackIntoWidget(targetUrl, shouldAutoPlay);
      }
      return true;
    },
    [
      isGuestAuthenticated,
      getActiveQueueList,
      getTrackEmbedTarget,
      bootstrapRadioIframe,
      loadTrackIntoWidget,
      setRadioCurrentTrackId,
      setRadioPlaybackScope,
      setRadioPlayerError,
    ]
  );

  const handleRadioScopeChange = useCallback(
    (nextScope: RadioPlaybackScope) => {
      void runRadioScopeChange(nextScope);
    },
    [runRadioScopeChange]
  );

  const handleRadioTracksUpdated = useCallback(
    (nextAllTracks: RadioTrack[], activateTrackId?: string | null) => {
      legacyRadioSeededRef.current = true;
      hadFirestoreRadioTracksRef.current = true;
      setHasHydratedFirestoreRadio(true);
      radioCloudMutationUntilRef.current = Date.now() + 5000;
      serverRadioSyncedRef.current = nextAllTracks
        .map((t) => `${t.id}:${t.order ?? 0}`)
        .join('|');
      setFirestoreRadioTracks((prev) => (prev !== null ? nextAllTracks : prev));
      setRadioTracksInCatalog(nextAllTracks);
      allRadioTracksRef.current = nextAllTracks;
      const unified = sortUnifiedRadioTracks(
        nextAllTracks,
        useRadioStore.getState().radioListSort
      );
      radioTracksRef.current = unified;
      if (activateTrackId && isGuestAuthenticated) {
        const target = nextAllTracks.find((t) => t.id === activateTrackId);
        if (target) {
          setRadioPlaybackScope('all');
          radioPlaybackScopeRef.current = 'all';
          radioCurrentTrackIdRef.current = target.id;
          setRadioCurrentTrackId(target.id);
          setRadioPlayerError(null);
          userInitiatedPauseRef.current = false;
          consecutiveErrorsRef.current = 0;
          const targetUrl = getTrackEmbedTarget(target);
          if (targetUrl) {
            if (!radioBootstrapSrcRef.current) {
              bootstrapRadioIframe(targetUrl, true);
              return;
            }
            loadTrackIntoWidget(targetUrl, true);
          }
        }
      }
    },
    [
      isGuestAuthenticated,
      getTrackEmbedTarget,
      bootstrapRadioIframe,
      loadTrackIntoWidget,
      setFirestoreRadioTracks,
      setHasHydratedFirestoreRadio,
      setRadioCurrentTrackId,
      setRadioPlaybackScope,
      setRadioPlayerError,
      setRadioTracksInCatalog,
    ]
  );

  const handlePauseRadio = useCallback(() => {
    clearPendingRetryTimer();
    clearVolumeVerifyTimers();
    radioPendingAutoPlayRef.current = false;
    userInitiatedPauseRef.current = true;
    setRadioIsPlaying(false);
    setRadioIsLoadingTrack(false);
    if (radioWidgetRef.current && radioWidgetReadyRef.current) {
      radioWidgetRef.current.pause();
    }
  }, [clearPendingRetryTimer, clearVolumeVerifyTimers, setRadioIsLoadingTrack, setRadioIsPlaying]);

  useEffect(() => {
    if (!radioWidgetReadyRef.current) return;
    applyWidgetVolume(radioWidgetRef.current);
  }, [radioVolume, radioIsMuted, applyWidgetVolume]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      if (!isGuestAuthenticated || !activeRadioTrack) {
        navigator.mediaSession.playbackState = 'none';
        return;
      }
      if (typeof MediaMetadata !== 'undefined') {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: activeRadioTrack.title,
          artist: activeRadioTrack.artist || 'Андрій Даньків — Пісні',
          album: 'Музичний список',
          ...(activeRadioTrack.artworkUrl
            ? {
                artwork: [
                  { src: activeRadioTrack.artworkUrl, sizes: '512x512', type: 'image/jpeg' },
                ],
              }
            : {}),
        });
      }
      navigator.mediaSession.playbackState = radioIsPlaying ? 'playing' : 'paused';
      navigator.mediaSession.setActionHandler('play', () => handleRadioTogglePlay());
      navigator.mediaSession.setActionHandler('pause', () => handlePauseRadio());
      navigator.mediaSession.setActionHandler('nexttrack', () => handleRadioNextTrack());
      navigator.mediaSession.setActionHandler('previoustrack', () => handleRadioPrevTrack());
    } catch {
      // Ignore unsupported MediaSession calls
    }
  }, [
    isGuestAuthenticated,
    activeRadioTrack,
    radioIsPlaying,
    handleRadioTogglePlay,
    handlePauseRadio,
    handleRadioNextTrack,
    handleRadioPrevTrack,
  ]);

  useEffect(() => {
    if (!isGuestAuthenticated) {
      resetRadioHandlersToDefault();
      return;
    }
    const nextHandlers = {
      selectTrack: handleRadioSelectTrack,
      nextTrack: handleRadioNextTrack,
      prevTrack: handleRadioPrevTrack,
      togglePlay: handleRadioTogglePlay,
      seekTo: handleRadioSeekTo,
      setVolume: handleRadioVolumeChange,
      toggleMute: handleRadioToggleMute,
      changePlaybackScope: handleRadioScopeChange,
      pauseRadio: handlePauseRadio,
      notifyTracksUpdated: handleRadioTracksUpdated,
    };
    setHandlers(nextHandlers);
  }, [
    isGuestAuthenticated,
    setHandlers,
    handleRadioSelectTrack,
    handleRadioNextTrack,
    handleRadioPrevTrack,
    handleRadioTogglePlay,
    handleRadioSeekTo,
    handleRadioVolumeChange,
    handleRadioToggleMute,
    handleRadioScopeChange,
    handlePauseRadio,
    handleRadioTracksUpdated,
  ]);

  useEffect(() => {
    return () => {
      resetRadioHandlersToDefault();
    };
  }, []);

  useEffect(() => {
    if (!isGuestAuthenticated) return;
    const pending = consumePendingRadioActions();
    if (pending.length === 0) return;

    const failed: PendingRadioAction[] = [];
    for (const action of pending) {
      let executed = true;
      if (action.type === 'changePlaybackScope') {
        executed = runRadioScopeChange(action.scope, true);
      } else if (action.type === 'selectTrack') {
        executed = runRadioSelectTrack(action.trackId, action.autoPlay, action.scope);
      } else if (action.type === 'nextTrack') {
        executed = runAdvanceQueueTrack(1, true);
      } else if (action.type === 'prevTrack') {
        executed = runRadioPrevTrack();
      } else if (action.type === 'togglePlay') {
        executed = runRadioTogglePlay();
      } else if (action.type === 'notifyTracksUpdated') {
        handleRadioTracksUpdated(action.nextAllTracks, action.activateTrackId);
        executed = true;
      }
      if (!executed) {
        failed.push(action);
      }
    }
    if (failed.length > 0) {
      restorePendingRadioActions(failed);
    }
  }, [
    isGuestAuthenticated,
    allRadioTracks,
    savedRadioTracks,
    runRadioScopeChange,
    runRadioSelectTrack,
    runAdvanceQueueTrack,
    runRadioPrevTrack,
    runRadioTogglePlay,
    handleRadioTracksUpdated,
  ]);

  const handleRadioAutoAdvanceRef = useRef(handleRadioAutoAdvance);
  handleRadioAutoAdvanceRef.current = handleRadioAutoAdvance;
  const hydrateTrackWaveformRef = useRef(hydrateTrackWaveform);
  hydrateTrackWaveformRef.current = hydrateTrackWaveform;
  const getActiveQueueListRef = useRef(getActiveQueueList);
  getActiveQueueListRef.current = getActiveQueueList;

  useEffect(() => {
    if (!isGuestAuthenticated) return;
    void loadSoundCloudWidgetApi().catch(() => {});
  }, [isGuestAuthenticated]);

  useEffect(() => {
    if (!guestUser) {
      setFirestoreRadioTracks(null);
      legacyRadioSeededRef.current = false;
      hadFirestoreRadioTracksRef.current = false;
      setHasHydratedFirestoreRadio(false);
      return;
    }
    let active = true;
    let unsubscribe: (() => void) | null = null;
    void subscribeRadioTracks((tracks) => {
      if (active) {
        if (tracks.length > 0) {
          hadFirestoreRadioTracksRef.current = true;
          setHasHydratedFirestoreRadio(true);
        }
        setFirestoreRadioTracks(tracks);
      }
    })
      .then((unsub) => {
        if (active) {
          unsubscribe = unsub;
        } else {
          unsub();
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [guestUser, setFirestoreRadioTracks, setHasHydratedFirestoreRadio]);

  useEffect(() => {
    if (!isAdmin || firestoreRadioTracks === null) return;
    if (Date.now() < radioCloudMutationUntilRef.current) return;
    const serverTracks = serverRadioTracks ?? [];
    if (
      firestoreRadioTracks.length === 0 &&
      serverTracks.length > 0 &&
      !legacyRadioSeededRef.current &&
      !hadFirestoreRadioTracksRef.current
    ) {
      legacyRadioSeededRef.current = true;
      setHasHydratedFirestoreRadio(true);
      void syncLegacyServerTracksToFirestore(serverTracks).catch(() => {});
      return;
    }
    const firestoreKey = firestoreRadioTracks
      .map((t) => `${t.id}:${t.order ?? 0}`)
      .join('|');
    const serverKey = serverTracks
      .map((t) => `${t.id}:${t.order ?? 0}`)
      .join('|');
    if (
      (firestoreRadioTracks.length > 0 || hadFirestoreRadioTracksRef.current) &&
      firestoreKey !== serverKey &&
      serverRadioSyncedRef.current !== firestoreKey
    ) {
      serverRadioSyncedRef.current = firestoreKey;
      void getAdminToken().then((token) => {
        if (!token) return;
        return fetch('/api/author/radio/tracks/sync', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ tracks: firestoreRadioTracks }),
        })
          .then((res) =>
            res.ok
              ? (res.json() as Promise<{
                  radioTracks?: RadioTrack[];
                }>)
              : null
          )
          .then((data) => {
            if (data?.radioTracks) {
              setRadioTracksInCatalog(data.radioTracks);
            }
          })
          .catch(() => {});
      });
    }
  }, [
    isAdmin,
    firestoreRadioTracks,
    serverRadioTracks,
    getAdminToken,
    setHasHydratedFirestoreRadio,
    setRadioTracksInCatalog,
  ]);

  useEffect(() => {
    if (!isGuestAuthenticated) {
      clearPendingRetryTimer();
      clearLoadInProgressTimer();
      activeLoadSeqRef.current += 1;
      loadStallRetryCountRef.current = 0;
      loadStallRetryInProgressRef.current = false;
      radioLoadInProgressRef.current = false;
      radioIframeInitialUrlRef.current = null;
      radioWidgetRef.current = null;
      radioWidgetReadyRef.current = false;
      radioLoadedUrlRef.current = null;
      radioPendingAutoPlayRef.current = false;
      radioBootstrapInFlightRef.current = false;
      userInitiatedPauseRef.current = false;
      setRadioBootstrapSrc(null);
      setRadioShowDirectEmbed(false);
      setRadioIsPlaying(false);
      setRadioIsLoadingTrack(false);
      setRadioPositionMs(0);
      setRadioDurationMs(0);
      setRadioPlayerError(null);
      return;
    }

    const activeScopeList =
      radioPlaybackScope === 'saved'
        ? savedRadioTracks
        : radioTracks;

    if (activeScopeList.length === 0) {
      if (radioPlaybackScope === 'saved' && radioIsPlayingRef.current) {
        if (radioWidgetRef.current && radioWidgetReadyRef.current) {
          radioWidgetRef.current.pause();
        }
        radioPendingAutoPlayRef.current = false;
        setRadioIsPlaying(false);
        setRadioIsLoadingTrack(false);
      }
      if (radioPlaybackScope !== 'saved') {
        setRadioCurrentTrackId(null);
        setRadioIsPlaying(false);
        setRadioPositionMs(0);
        setRadioDurationMs(0);
      }
      return;
    }

    if (radioCurrentTrackIdRef.current !== radioCurrentTrackId) {
      return;
    }

    if (!radioCurrentTrackId || !activeScopeList.some((t) => t.id === radioCurrentTrackId)) {
      const nextTrack = activeScopeList[0];
      radioCurrentTrackIdRef.current = nextTrack.id;
      setRadioCurrentTrackId(nextTrack.id);
      if (radioIsPlayingRef.current) {
        const targetUrl = getTrackEmbedTarget(nextTrack);
        if (targetUrl) {
          loadTrackIntoWidget(targetUrl, true);
        }
      }
    }
  }, [
    isGuestAuthenticated,
    radioTracks,
    savedRadioTracks,
    radioPlaybackScope,
    radioCurrentTrackId,
    clearPendingRetryTimer,
    clearLoadInProgressTimer,
    getTrackEmbedTarget,
    loadTrackIntoWidget,
    setRadioBootstrapSrc,
    setRadioCurrentTrackId,
    setRadioDurationMs,
    setRadioIsLoadingTrack,
    setRadioIsPlaying,
    setRadioPlayerError,
    setRadioPositionMs,
    setRadioShowDirectEmbed,
  ]);

  // Loading watchdog: auto-skip broken track if ether is active, else recover cleanly
  useEffect(() => {
    if (!radioIsLoadingTrack) return;
    const timer = window.setTimeout(() => {
      if (radioIsPlayingRef.current || userInitiatedPauseRef.current) return;
      const queue = getActiveQueueListRef.current();
      if (
        radioPendingAutoPlayRef.current &&
        queue.length > 1 &&
        consecutiveErrorsRef.current < Math.min(MAX_CONSECUTIVE_SKIP_ERRORS - 1, queue.length - 1)
      ) {
        consecutiveErrorsRef.current += 1;
        handleRadioAutoAdvanceRef.current();
        return;
      }
      radioPendingAutoPlayRef.current = false;
      setRadioIsLoadingTrack(false);
      setRadioPlayerError(
        'SoundCloud не відповів вчасно. Натисніть «Слухати» ще раз або відкрийте вбудований плеєр.'
      );
    }, 9500);
    return () => window.clearTimeout(timer);
  }, [
    radioIsLoadingTrack,
    radioCurrentTrackId,
    radioLoadAttemptSeq,
    setRadioIsLoadingTrack,
    setRadioPlayerError,
  ]);

  // Bootstrap hidden SoundCloud player lazily on entering #radio or requesting playback
  useEffect(() => {
    const targetUrl = getTrackEmbedTarget(activeRadioTrack);
    if (!isGuestAuthenticated || radioBootstrapSrc || !targetUrl) return;
    if (activeSection !== 'radio' && !radioPendingAutoPlayRef.current) return;
    bootstrapRadioIframe(targetUrl, radioPendingAutoPlayRef.current);
  }, [
    isGuestAuthenticated,
    radioBootstrapSrc,
    activeRadioTrack,
    activeSection,
    getTrackEmbedTarget,
    bootstrapRadioIframe,
  ]);

  useEffect(() => {
    if (!isGuestAuthenticated || !radioBootstrapSrc || !radioIframeRef.current) return;
    let cancelled = false;
    let widget: SCWidgetInstance | null = null;
    let scEvents: {
      READY: string;
      PLAY: string;
      PAUSE: string;
      FINISH: string;
      PLAY_PROGRESS: string;
      ERROR: string;
    } | null = null;

    loadSoundCloudWidgetApi()
      .then((WidgetFactory) => {
        if (cancelled || !radioIframeRef.current) return;
        scEvents = WidgetFactory.Events;
        widget = WidgetFactory(radioIframeRef.current);
        radioWidgetRef.current = widget;

        widget.bind(scEvents.READY, () => {
          if (cancelled || !widget) return;
          if (radioLoadInProgressRef.current) return;
          radioWidgetReadyRef.current = true;
          applyWidgetVolume(widget);
          widget.getDuration((dur) => {
            if (!cancelled && Number.isFinite(dur) && dur > 0) {
              radioDurationMsRef.current = dur;
              setRadioDurationMs(dur);
            }
          });

          const list = getActiveQueueListRef.current();
          const desired =
            savedRadioTracksRef.current.find((t) => t.id === radioCurrentTrackIdRef.current) ??
            allRadioTracksRef.current.find((t) => t.id === radioCurrentTrackIdRef.current) ??
            list[0];
          if (desired?.id) {
            void hydrateTrackWaveformRef.current(desired.id, widget);
          }
          const desiredUrl = getTrackEmbedTarget(desired);
          const currentIframeUrl = radioIframeInitialUrlRef.current ?? radioLoadedUrlRef.current;
          if (desiredUrl && desiredUrl !== currentIframeUrl) {
            loadTrackIntoWidgetRef.current(
              desiredUrl,
              radioPendingAutoPlayRef.current && !userInitiatedPauseRef.current
            );
          } else if (radioPendingAutoPlayRef.current && !userInitiatedPauseRef.current) {
            lastPlayAttemptAtRef.current = Date.now();
            playConfirmedProgressRef.current = false;
            setRadioIsLoadingTrack(true);
            widget.play();
          } else {
            setRadioIsLoadingTrack(false);
          }
        });

        widget.bind(scEvents.PLAY, () => {
          if (cancelled || !widget) return;
          clearPendingRetryTimer();
          clearVolumeVerifyTimers();
          radioPendingAutoPlayRef.current = false;
          userInitiatedPauseRef.current = false;
          useWeeklyMusicStore.getState().handlers.pause();
          setRadioIsLoadingTrack(false);
          setRadioIsPlaying(true);
          setRadioPlayerError(null);
          applyWidgetVolume(widget);

          // In installed PWAs / WebViews, SoundCloud may initialize its audio element muted on PLAY;
          // re-apply target volume and verify actual volume twice shortly after playback begins.
          const verifyVolume = (revealOnSilent: boolean) => {
            if (cancelled || !widget || !radioIsPlayingRef.current) return;
            if (radioIsMutedRef.current || radioVolumeRef.current <= 0) return;
            applyWidgetVolume(widget);
            try {
              widget.getVolume((actualVol) => {
                if (cancelled || !radioIsPlayingRef.current) return;
                if (radioIsMutedRef.current || radioVolumeRef.current <= 0) return;
                if (typeof actualVol === 'number' && actualVol <= 0) {
                  applyWidgetVolume(widget);
                  if (revealOnSilent) {
                    setRadioShowDirectEmbed(true);
                    setRadioPlayerError(
                      'Звук у плеєрі приглушено системою PWA — натисніть у вікні SoundCloud нижче, щоб увімкнути звук.'
                    );
                  }
                }
              });
            } catch {
              // Ignore getVolume errors on older widget builds
            }
          };

          volumeVerifyTimersRef.current.push(
            window.setTimeout(() => verifyVolume(false), 180),
            window.setTimeout(() => verifyVolume(true), 700)
          );

          const currentId = radioCurrentTrackIdRef.current ?? radioTracksRef.current[0]?.id;
          if (currentId) {
            void hydrateTrackWaveformRef.current(currentId, widget);
          }
          widget.getDuration((dur) => {
            if (!cancelled && Number.isFinite(dur) && dur > 0) {
              radioDurationMsRef.current = dur;
              setRadioDurationMs(dur);
            }
          });
        });

        widget.bind(scEvents.PAUSE, () => {
          if (cancelled) return;
          if (
            radioLoadInProgressRef.current ||
            !radioWidgetReadyRef.current ||
            Date.now() < radioFinishingTransitionUntilRef.current
          ) {
            return;
          }
          const nearTrackEnd =
            !userInitiatedPauseRef.current &&
            radioDurationMsRef.current > 3000 &&
            (radioLastPositionRef.current >= radioDurationMsRef.current - 1400 ||
              radioLastRelativePositionRef.current >= 0.985);
          if (nearTrackEnd) {
            const now = Date.now();
            if (now >= radioFinishHandledUntilRef.current) {
              radioFinishHandledUntilRef.current = now + 1200;
              radioFinishingTransitionUntilRef.current = now + 2000;
              setRadioIsPlaying(false);
              setRadioPositionMs(0);
              playConfirmedProgressRef.current = false;
              radioPendingAutoPlayRef.current = true;
              handleRadioAutoAdvanceRef.current();
            }
            return;
          }

          setRadioIsPlaying(false);
          const bouncedImmediately =
            !userInitiatedPauseRef.current &&
            !playConfirmedProgressRef.current &&
            Date.now() - lastPlayAttemptAtRef.current < 1800;

          if (bouncedImmediately && widget) {
            // Retry play() once before skipping or showing direct embed
            if (playBounceRetryRef.current < 1) {
              playBounceRetryRef.current += 1;
              radioPendingAutoPlayRef.current = true;
              setRadioIsLoadingTrack(true);
              clearPendingRetryTimer();
              pendingRetryTimerRef.current = window.setTimeout(() => {
                if (cancelled || !widget || userInitiatedPauseRef.current) return;
                lastPlayAttemptAtRef.current = Date.now();
                widget.play();
              }, 200);
              return;
            }

            const queue = getActiveQueueListRef.current();
            if (
              queue.length > 1 &&
              consecutiveErrorsRef.current < Math.min(MAX_CONSECUTIVE_SKIP_ERRORS, queue.length - 1)
            ) {
              consecutiveErrorsRef.current += 1;
              handleRadioAutoAdvanceRef.current();
              return;
            }

            radioPendingAutoPlayRef.current = false;
            setRadioIsLoadingTrack(false);
            setRadioPlayerError(
              'Браузер призупинив автозапуск аудіо. Натисніть «Слухати» ще раз або скористайтесь вбудованим плеєром.'
            );
            setRadioShowDirectEmbed(true);
            return;
          }

          radioPendingAutoPlayRef.current = false;
          setRadioIsLoadingTrack(false);
        });

        widget.bind(scEvents.PLAY_PROGRESS, (rawPayload?: unknown) => {
          if (cancelled || !rawPayload || typeof rawPayload !== 'object') return;
          const payload = rawPayload as SCPlayProgressPayload;
          if (typeof payload.currentPosition === 'number') {
            if (payload.currentPosition > 180) {
              playConfirmedProgressRef.current = true;
              playBounceRetryRef.current = 0;
              consecutiveErrorsRef.current = 0;
              setRadioShowDirectEmbed(false);
            }
            const reachedListenThreshold =
              payload.currentPosition >= 5000 ||
              (typeof payload.relativePosition === 'number' && payload.relativePosition >= 0.15);
            if (
              reachedListenThreshold &&
              playSessionSeqRef.current > lastReportedPlaySessionRef.current
            ) {
              const activeId = radioCurrentTrackIdRef.current ?? radioTracksRef.current[0]?.id;
              if (activeId) {
                lastReportedPlaySessionRef.current = playSessionSeqRef.current;
                void reportRadioTrackPlayRef.current(activeId);
              }
            }
            if (Date.now() - lastSeekAtRef.current >= 450) {
              radioLastPositionRef.current = payload.currentPosition;
              setRadioPositionMs(payload.currentPosition);
              updateRadioTelemetryPlayback({
                positionMs: payload.currentPosition,
                relativePosition:
                  typeof payload.relativePosition === 'number'
                    ? payload.relativePosition
                    : undefined,
              });
            }
          }
          if (typeof payload.relativePosition === 'number') {
            radioLastRelativePositionRef.current = payload.relativePosition;
          }
        });

        widget.bind(scEvents.FINISH, () => {
          if (cancelled) return;
          const now = Date.now();
          if (now < radioFinishHandledUntilRef.current) return;
          radioFinishHandledUntilRef.current = now + 1200;
          radioFinishingTransitionUntilRef.current = now + 2000;
          playSessionSeqRef.current += 1;
          setRadioIsPlaying(false);
          setRadioPositionMs(0);
          playConfirmedProgressRef.current = false;
          playBounceRetryRef.current = 0;
          consecutiveErrorsRef.current = 0;
          radioPendingAutoPlayRef.current = true;
          userInitiatedPauseRef.current = false;
          handleRadioAutoAdvanceRef.current();
        });

        widget.bind(scEvents.ERROR, () => {
          if (cancelled) return;
          if (userInitiatedPauseRef.current) {
            radioPendingAutoPlayRef.current = false;
            setRadioIsLoadingTrack(false);
            setRadioIsPlaying(false);
            return;
          }
          const queue = getActiveQueueListRef.current();
          if (
            (radioIsPlayingRef.current || radioPendingAutoPlayRef.current) &&
            queue.length > 1 &&
            consecutiveErrorsRef.current < Math.min(MAX_CONSECUTIVE_SKIP_ERRORS, queue.length - 1)
          ) {
            consecutiveErrorsRef.current += 1;
            handleRadioAutoAdvanceRef.current();
            return;
          }
          radioPendingAutoPlayRef.current = false;
          setRadioIsLoadingTrack(false);
          setRadioIsPlaying(false);
          setRadioPlayerError(
            'Трек тимчасово недоступний у SoundCloud. Спробуйте наступний або відкрийте на SoundCloud.'
          );
          setRadioShowDirectEmbed(true);
        });
      })
      .catch(() => {
        if (!cancelled) {
          radioPendingAutoPlayRef.current = false;
          setRadioIsLoadingTrack(false);
          setRadioPlayerError('Не вдалося підключити плеєр SoundCloud.');
        }
      });

    return () => {
      cancelled = true;
      clearPendingRetryTimer();
      clearLoadInProgressTimer();
      clearVolumeVerifyTimers();
      activeLoadSeqRef.current += 1;
      radioLoadInProgressRef.current = false;
      radioWidgetReadyRef.current = false;
      if (widget && scEvents) {
        try {
          widget.unbind(scEvents.READY);
          widget.unbind(scEvents.PLAY);
          widget.unbind(scEvents.PAUSE);
          widget.unbind(scEvents.PLAY_PROGRESS);
          widget.unbind(scEvents.FINISH);
          widget.unbind(scEvents.ERROR);
        } catch {
          // Ignore widget cleanup errors
        }
      }
      radioWidgetRef.current = null;
    };
  }, [
    isGuestAuthenticated,
    radioBootstrapSrc,
    applyWidgetVolume,
    clearLoadInProgressTimer,
    clearPendingRetryTimer,
    clearVolumeVerifyTimers,
    getTrackEmbedTarget,
    setRadioDurationMs,
    setRadioIsLoadingTrack,
    setRadioIsPlaying,
    setRadioPlayerError,
    setRadioPositionMs,
    setRadioShowDirectEmbed,
  ]);

  if (!guestUser || !radioBootstrapSrc) return null;

  return (
    <div
      aria-hidden={!radioShowDirectEmbed || isPoetryImmersed}
      className={
        radioShowDirectEmbed && !isPoetryImmersed
          ? 'fixed bottom-[76px] sm:bottom-[82px] right-3 sm:right-6 z-50 w-[min(calc(100vw-1.5rem),22rem)] rounded-2xl bg-night-panel p-2 shadow-2xl space-y-1.5 border border-white/10'
          : 'fixed bottom-0 right-0 w-[300px] h-[166px] opacity-[0.01] pointer-events-none z-0'
      }
    >
      {radioShowDirectEmbed && !isPoetryImmersed && (
        <div className="flex items-center justify-between px-1.5 text-[11px] text-parchment">
          <span className="truncate font-medium">Плеєр SoundCloud</span>
          <button
            type="button"
            onClick={() => setRadioShowDirectEmbed(false)}
            aria-label="Згорнути плеєр SoundCloud"
            className="p-1 rounded-lg hover:bg-white/10 text-parchment hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      <iframe
        ref={radioIframeRef}
        id={RADIO_IFRAME_ID}
        title="Плеєр SoundCloud"
        src={radioBootstrapSrc}
        allow="autoplay; encrypted-media; fullscreen"
        tabIndex={radioShowDirectEmbed ? 0 : -1}
        className="w-full h-[166px] rounded-xl border-0 block"
      />
    </div>
  );
});
