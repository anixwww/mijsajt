import { create } from 'zustand';
import type { RadioStationId, RadioTrack, WeeklyMusicSelection } from '../types.ts';

export const RADIO_ENABLED_STORAGE_KEY = 'dankiv_radio_enabled_v1';

function readInitialRadioEnabled(): boolean {
  try {
    const saved = localStorage.getItem(RADIO_ENABLED_STORAGE_KEY);
    if (saved !== null) return saved === 'true';
    return true;
  } catch {
    return true;
  }
}

export interface RadioHandlers {
  selectTrack: (trackId: string, autoPlay?: boolean, scope?: 'repertoire' | 'saved') => void;
  nextTrack: () => void;
  prevTrack: () => void;
  togglePlay: () => void;
  seekTo: (ms: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  changeStation: (station: RadioStationId) => void;
  pauseRadio: () => void;
  notifyTracksUpdated: (
    nextAllTracks: RadioTrack[],
    activateTrackId?: string | null,
    targetStation?: RadioStationId
  ) => void;
}

export type PendingRadioAction =
  | { type: 'selectTrack'; trackId: string; autoPlay?: boolean; scope?: 'repertoire' | 'saved' }
  | { type: 'nextTrack' }
  | { type: 'prevTrack' }
  | { type: 'togglePlay' }
  | { type: 'changeStation'; station: RadioStationId }
  | {
      type: 'notifyTracksUpdated';
      nextAllTracks: RadioTrack[];
      activateTrackId?: string | null;
      targetStation?: RadioStationId;
    };

let pendingRadioActionsQueue: PendingRadioAction[] = [];

export function consumePendingRadioActions(): PendingRadioAction[] {
  if (pendingRadioActionsQueue.length === 0) return [];
  const drained = pendingRadioActionsQueue;
  pendingRadioActionsQueue = [];
  return drained;
}

interface RadioState {
  radioEngineRequested: boolean;
  firestoreRadioTracks: RadioTrack[] | null;
  hasHydratedFirestoreRadio: boolean;
  firestoreWeeklyMusic: WeeklyMusicSelection[] | null;
  activeRadioStation: RadioStationId;
  radioPlaybackScope: 'repertoire' | 'saved';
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
  radioEnabled: boolean;
  handlers: RadioHandlers;
  requestRadioEngine: () => void;
  setFirestoreRadioTracks: (
    tracks: RadioTrack[] | null | ((prev: RadioTrack[] | null) => RadioTrack[] | null)
  ) => void;
  setHasHydratedFirestoreRadio: (hydrated: boolean) => void;
  setFirestoreWeeklyMusic: (selections: WeeklyMusicSelection[] | null) => void;
  setActiveRadioStation: (station: RadioStationId) => void;
  setRadioPlaybackScope: (scope: 'repertoire' | 'saved') => void;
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
  setRadioEnabled: (enabled: boolean) => void;
  setHandlers: (handlers: RadioHandlers) => void;
}

export const useRadioStore = create<RadioState>((set) => ({
  radioEngineRequested: false,
  firestoreRadioTracks: null,
  hasHydratedFirestoreRadio: false,
  firestoreWeeklyMusic: null,
  activeRadioStation: 'indie',
  radioPlaybackScope: 'repertoire',
  radioCurrentTrackId: null,
  radioIsPlaying: false,
  radioIsLoadingTrack: false,
  radioPositionMs: 0,
  radioDurationMs: 0,
  radioVolume: 85,
  radioIsMuted: false,
  radioPlayerError: null,
  radioBootstrapSrc: null,
  radioShowDirectEmbed: false,
  radioEnabled: readInitialRadioEnabled(),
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
      set({ radioEngineRequested: true, radioIsLoadingTrack: true });
    },
    seekTo: (ms) => {
      set({ radioPositionMs: ms });
    },
    setVolume: (vol) => {
      const clamped = Math.max(0, Math.min(100, Math.round(vol)));
      set({ radioVolume: clamped, radioIsMuted: clamped === 0 });
    },
    toggleMute: () => {
      set((state) => ({ radioIsMuted: !state.radioIsMuted }));
    },
    changeStation: (station) => {
      pendingRadioActionsQueue.push({ type: 'changeStation', station });
      set({
        radioEngineRequested: true,
        radioPlaybackScope: 'repertoire',
        activeRadioStation: station,
      });
    },
    pauseRadio: () => {
      pendingRadioActionsQueue = pendingRadioActionsQueue.filter(
        (action) => action.type === 'notifyTracksUpdated' || action.type === 'changeStation'
      );
      set({ radioIsPlaying: false, radioIsLoadingTrack: false });
    },
    notifyTracksUpdated: (nextAllTracks, activateTrackId, targetStation) => {
      pendingRadioActionsQueue.push({
        type: 'notifyTracksUpdated',
        nextAllTracks,
        activateTrackId,
        targetStation,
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
  setActiveRadioStation: (activeRadioStation) => set({ activeRadioStation }),
  setRadioPlaybackScope: (radioPlaybackScope) => set({ radioPlaybackScope }),
  setRadioCurrentTrackId: (radioCurrentTrackId) => set({ radioCurrentTrackId }),
  setRadioIsPlaying: (radioIsPlaying) => set({ radioIsPlaying }),
  setRadioIsLoadingTrack: (radioIsLoadingTrack) => set({ radioIsLoadingTrack }),
  setRadioPositionMs: (radioPositionMs) => set({ radioPositionMs }),
  setRadioDurationMs: (radioDurationMs) => set({ radioDurationMs }),
  setRadioVolume: (radioVolume) => set({ radioVolume }),
  setRadioIsMuted: (muted) =>
    set((state) => ({
      radioIsMuted: typeof muted === 'function' ? muted(state.radioIsMuted) : muted,
    })),
  setRadioPlayerError: (radioPlayerError) => set({ radioPlayerError }),
  setRadioBootstrapSrc: (radioBootstrapSrc) => set({ radioBootstrapSrc }),
  setRadioShowDirectEmbed: (show) =>
    set((state) => ({
      radioShowDirectEmbed:
        typeof show === 'function' ? show(state.radioShowDirectEmbed) : show,
    })),
  setRadioEnabled: (radioEnabled) => {
    try {
      localStorage.setItem(RADIO_ENABLED_STORAGE_KEY, radioEnabled ? 'true' : 'false');
    } catch {
      // Ignore storage errors
    }
    set({ radioEnabled });
  },
  setHandlers: (handlers) => set({ handlers }),
}));
