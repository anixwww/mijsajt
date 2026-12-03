import { create } from 'zustand';
import type { RadioTrack, WeeklyMusicSelection } from '../types.ts';

const RADIO_VOLUME_STORAGE_KEY = 'dankiv_radio_volume_v1';
const RADIO_MUTED_STORAGE_KEY = 'dankiv_radio_muted_v1';

function readInitialRadioVolume(): number {
  try {
    const raw = localStorage.getItem(RADIO_VOLUME_STORAGE_KEY);
    if (raw === null) return 85;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return 85;
    return Math.max(0, Math.min(100, Math.round(parsed)));
  } catch {
    return 85;
  }
}

function readInitialRadioMuted(): boolean {
  try {
    return localStorage.getItem(RADIO_MUTED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export type RadioPlaybackScope = 'all' | 'saved';
export type RadioListSort = 'newest' | 'likes';

export interface RadioHandlers {
  selectTrack: (trackId: string, autoPlay?: boolean, scope?: RadioPlaybackScope) => void;
  nextTrack: () => void;
  prevTrack: () => void;
  togglePlay: () => void;
  seekTo: (ms: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  changePlaybackScope: (scope: RadioPlaybackScope) => void;
  pauseRadio: () => void;
  notifyTracksUpdated: (
    nextAllTracks: RadioTrack[],
    activateTrackId?: string | null
  ) => void;
}

export type PendingRadioAction =
  | {
      type: 'selectTrack';
      trackId: string;
      autoPlay?: boolean;
      scope?: RadioPlaybackScope;
    }
  | { type: 'nextTrack' }
  | { type: 'prevTrack' }
  | { type: 'togglePlay' }
  | { type: 'changePlaybackScope'; scope: RadioPlaybackScope }
  | {
      type: 'notifyTracksUpdated';
      nextAllTracks: RadioTrack[];
      activateTrackId?: string | null;
    };

let pendingRadioActionsQueue: PendingRadioAction[] = [];

export function consumePendingRadioActions(): PendingRadioAction[] {
  if (pendingRadioActionsQueue.length === 0) return [];
  const drained = pendingRadioActionsQueue;
  pendingRadioActionsQueue = [];
  return drained;
}

export function restorePendingRadioActions(actions: PendingRadioAction[]): void {
  if (actions.length === 0) return;
  pendingRadioActionsQueue = [...actions, ...pendingRadioActionsQueue];
}

interface RadioState {
  radioEngineRequested: boolean;
  firestoreRadioTracks: RadioTrack[] | null;
  hasHydratedFirestoreRadio: boolean;
  firestoreWeeklyMusic: WeeklyMusicSelection[] | null;
  radioPlaybackScope: RadioPlaybackScope;
  radioListSort: RadioListSort;
  radioCurrentTrackId: string | null;
  radioIsPlaying: boolean;
  radioIsLoadingTrack: boolean;
  radioPositionMs: number;
  radioDurationMs: number;
  radioVolume: number;
  radioIsMuted: boolean;
  radioPlayerError: string | null;
  radioBootstrapSrc: string | null;
  radioShowDirectEmbed: boolean;
  likingTrackId: string | null;
  trackLikeAnim: {
    trackId: string;
    aliasTrackId?: string;
    key: number;
    phase: 'like' | 'unlike';
  } | null;
  handlers: RadioHandlers;
  requestRadioEngine: () => void;
  setFirestoreRadioTracks: (
    tracks: RadioTrack[] | null | ((prev: RadioTrack[] | null) => RadioTrack[] | null)
  ) => void;
  setHasHydratedFirestoreRadio: (hydrated: boolean) => void;
  setFirestoreWeeklyMusic: (selections: WeeklyMusicSelection[] | null) => void;
  setRadioPlaybackScope: (scope: RadioPlaybackScope) => void;
  setRadioListSort: (sort: RadioListSort) => void;
  setRadioCurrentTrackId: (id: string | null) => void;
  setRadioIsPlaying: (playing: boolean) => void;
  setRadioIsLoadingTrack: (loading: boolean) => void;
  setRadioPositionMs: (ms: number) => void;
  setRadioDurationMs: (ms: number) => void;
  setRadioVolume: (vol: number) => void;
  setRadioIsMuted: (muted: boolean | ((prev: boolean) => boolean)) => void;
  setRadioPlayerError: (err: string | null) => void;
  setRadioBootstrapSrc: (src: string | null) => void;
  setRadioShowDirectEmbed: (show: boolean | ((prev: boolean) => boolean)) => void;
  setLikingTrackId: (trackId: string | null) => void;
  triggerTrackLikeAnim: (
    trackId: string,
    phase: 'like' | 'unlike',
    aliasTrackId?: string
  ) => void;
  setHandlers: (handlers: RadioHandlers) => void;
}

export const useRadioStore = create<RadioState>((set) => ({
  radioEngineRequested: false,
  firestoreRadioTracks: null,
  hasHydratedFirestoreRadio: false,
  firestoreWeeklyMusic: null,
  radioPlaybackScope: 'all',
  radioListSort: 'newest',
  radioCurrentTrackId: null,
  radioIsPlaying: false,
  radioIsLoadingTrack: false,
  radioPositionMs: 0,
  radioDurationMs: 0,
  radioVolume: readInitialRadioVolume(),
  radioIsMuted: readInitialRadioMuted(),
  radioPlayerError: null,
  radioBootstrapSrc: null,
  radioShowDirectEmbed: false,
  likingTrackId: null,
  trackLikeAnim: null,
  handlers: {
    selectTrack: (trackId, autoPlay = true, scope) => {
      pendingRadioActionsQueue.push({ type: 'selectTrack', trackId, autoPlay, scope });
      set((state) => ({
        radioEngineRequested: true,
        ...(scope ? { radioPlaybackScope: scope } : {}),
        radioCurrentTrackId: trackId,
        radioIsLoadingTrack: autoPlay ? true : state.radioIsLoadingTrack,
      }));
    },
    nextTrack: () => {
      pendingRadioActionsQueue.push({ type: 'nextTrack' });
      set({ radioEngineRequested: true, radioIsLoadingTrack: true });
    },
    prevTrack: () => {
      pendingRadioActionsQueue.push({ type: 'prevTrack' });
      set({ radioEngineRequested: true, radioIsLoadingTrack: true });
    },
    togglePlay: () => {
      pendingRadioActionsQueue.push({ type: 'togglePlay' });
      set((state) => ({
        radioEngineRequested: true,
        radioIsLoadingTrack: !(state.radioIsPlaying || state.radioIsLoadingTrack),
      }));
    },
    seekTo: (ms) => {
      set({ radioPositionMs: ms });
    },
    setVolume: (vol) => {
      const clamped = Math.max(0, Math.min(100, Math.round(vol)));
      const muted = clamped === 0;
      try {
        localStorage.setItem(RADIO_VOLUME_STORAGE_KEY, String(clamped));
        localStorage.setItem(RADIO_MUTED_STORAGE_KEY, muted ? 'true' : 'false');
      } catch {
        // Ignore storage errors
      }
      set({ radioVolume: clamped, radioIsMuted: muted });
    },
    toggleMute: () => {
      set((state) => {
        const nextMuted = !state.radioIsMuted;
        try {
          localStorage.setItem(RADIO_MUTED_STORAGE_KEY, nextMuted ? 'true' : 'false');
        } catch {
          // Ignore storage errors
        }
        return { radioIsMuted: nextMuted };
      });
    },
    changePlaybackScope: (scope) => {
      pendingRadioActionsQueue.push({ type: 'changePlaybackScope', scope });
      set({
        radioEngineRequested: true,
        radioPlaybackScope: scope,
      });
    },
    pauseRadio: () => {
      pendingRadioActionsQueue = pendingRadioActionsQueue.filter(
        (action) => action.type === 'notifyTracksUpdated'
      );
      set({ radioIsPlaying: false, radioIsLoadingTrack: false });
    },
    notifyTracksUpdated: (nextAllTracks, activateTrackId) => {
      pendingRadioActionsQueue.push({
        type: 'notifyTracksUpdated',
        nextAllTracks,
        activateTrackId,
      });
      set({ radioEngineRequested: true });
    },
  },

  requestRadioEngine: () =>
    set((state) => (state.radioEngineRequested ? state : { radioEngineRequested: true })),
  setFirestoreRadioTracks: (tracks) =>
    set((state) => ({
      firestoreRadioTracks:
        typeof tracks === 'function' ? tracks(state.firestoreRadioTracks) : tracks,
    })),
  setHasHydratedFirestoreRadio: (hasHydratedFirestoreRadio) => set({ hasHydratedFirestoreRadio }),
  setFirestoreWeeklyMusic: (firestoreWeeklyMusic) => set({ firestoreWeeklyMusic }),
  setRadioPlaybackScope: (radioPlaybackScope) => set({ radioPlaybackScope }),
  setRadioListSort: (radioListSort) => set({ radioListSort }),
  setRadioCurrentTrackId: (radioCurrentTrackId) => set({ radioCurrentTrackId }),
  setRadioIsPlaying: (radioIsPlaying) => set({ radioIsPlaying }),
  setRadioIsLoadingTrack: (radioIsLoadingTrack) => set({ radioIsLoadingTrack }),
  setRadioPositionMs: (radioPositionMs) => set({ radioPositionMs }),
  setRadioDurationMs: (radioDurationMs) => set({ radioDurationMs }),
  setRadioVolume: (radioVolume) => {
    const clamped = Math.max(0, Math.min(100, Math.round(radioVolume)));
    try {
      localStorage.setItem(RADIO_VOLUME_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore storage errors
    }
    set({ radioVolume: clamped });
  },
  setRadioIsMuted: (muted) =>
    set((state) => {
      const nextMuted = typeof muted === 'function' ? muted(state.radioIsMuted) : muted;
      try {
        localStorage.setItem(RADIO_MUTED_STORAGE_KEY, nextMuted ? 'true' : 'false');
      } catch {
        // Ignore storage errors
      }
      return { radioIsMuted: nextMuted };
    }),
  setRadioPlayerError: (radioPlayerError) => set({ radioPlayerError }),
  setRadioBootstrapSrc: (radioBootstrapSrc) => set({ radioBootstrapSrc }),
  setRadioShowDirectEmbed: (show) =>
    set((state) => ({
      radioShowDirectEmbed:
        typeof show === 'function' ? show(state.radioShowDirectEmbed) : show,
    })),
  setLikingTrackId: (likingTrackId) => set({ likingTrackId }),
  triggerTrackLikeAnim: (trackId, phase, aliasTrackId) =>
    set((state) => ({
      trackLikeAnim: {
        trackId,
        ...(aliasTrackId ? { aliasTrackId } : {}),
        key: (state.trackLikeAnim?.key ?? 0) + 1,
        phase,
      },
    })),
  setHandlers: (handlers) => set({ handlers }),
}));

const defaultRadioHandlers: RadioHandlers = useRadioStore.getState().handlers;

export function resetRadioHandlersToDefault(): void {
  useRadioStore.setState((state) =>
    state.handlers === defaultRadioHandlers ? state : { handlers: defaultRadioHandlers }
  );
}
