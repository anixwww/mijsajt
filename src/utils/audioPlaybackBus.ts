type PauseListener = () => void;

let activeAudioPlayerId: string | null = null;
const pauseListeners = new Map<string, PauseListener>();

export function registerAudioPlayback(playerId: string, onPause: PauseListener): () => void {
  pauseListeners.set(playerId, onPause);
  return () => {
    pauseListeners.delete(playerId);
  };
}

export function notifyAudioPlaybackStarted(playerId: string): void {
  if (activeAudioPlayerId && activeAudioPlayerId !== playerId) {
    const prevListener = pauseListeners.get(activeAudioPlayerId);
    if (prevListener) {
      try {
        prevListener();
      } catch {}
    }
  }
  activeAudioPlayerId = playerId;
}

export function notifyAudioPlaybackStopped(playerId: string): void {
  if (activeAudioPlayerId === playerId) {
    activeAudioPlayerId = null;
  }
}
