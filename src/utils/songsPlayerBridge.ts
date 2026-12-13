import type { Song } from '../types.ts';

export interface SongsPlayerDriver {
  playUrl: (embedTargetUrl: string) => boolean;
  pause: () => boolean;
}

export type ActivePlaylistUpdater = (songId: string, playlist: Song[]) => void;

let activeDriver: SongsPlayerDriver | null = null;
let activePlaylistUpdater: ActivePlaylistUpdater | null = null;
let sharedAudioCtx: AudioContext | null = null;

export function registerSongsPlayerDriver(driver: SongsPlayerDriver | null): () => void {
  activeDriver = driver;
  return () => {
    if (activeDriver === driver) {
      activeDriver = null;
    }
  };
}

export function registerActivePlaylistUpdater(updater: ActivePlaylistUpdater | null): () => void {
  activePlaylistUpdater = updater;
  return () => {
    if (activePlaylistUpdater === updater) {
      activePlaylistUpdater = null;
    }
  };
}

export function syncExpandActiveSongPlaylist(songId: string, playlist: Song[]): void {
  if (!activePlaylistUpdater || !songId || playlist.length <= 1) return;
  try {
    activePlaylistUpdater(songId, playlist);
  } catch {
    // Ignore playlist update errors
  }
}

export function primeAudioSessionOnGesture(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtxCtor =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxCtor) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtxCtor();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    const buffer = sharedAudioCtx.createBuffer(1, 1, 22050);
    const source = sharedAudioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(sharedAudioCtx.destination);
    source.start(0);
  } catch {
    // Ignore AudioContext unlock errors on restricted environments
  }
}

export function syncTriggerPlaySong(embedTargetUrl: string): boolean {
  if (!activeDriver || !embedTargetUrl) return false;
  try {
    return activeDriver.playUrl(embedTargetUrl);
  } catch {
    return false;
  }
}

export function syncTriggerPauseSong(): boolean {
  if (!activeDriver) return false;
  try {
    return activeDriver.pause();
  } catch {
    return false;
  }
}
