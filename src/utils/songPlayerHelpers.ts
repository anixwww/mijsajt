import type { Song } from '../types.ts';
import { canonicalSongClientUrl } from './songsCache.ts';

export function findSongIndexInPlaylist(
  song: Pick<Song, 'id' | 'soundcloudUrl' | 'embedTargetUrl'> | null | undefined,
  playlist: readonly Song[]
): number {
  if (!song || playlist.length === 0) return -1;
  const byRef = playlist.indexOf(song as Song);
  if (byRef >= 0) return byRef;
  const byId = playlist.findIndex((item) => item.id === song.id);
  if (byId >= 0) return byId;

  const targetUrls = [song.embedTargetUrl, song.soundcloudUrl]
    .map((u) => canonicalSongClientUrl(u))
    .filter(Boolean);
  if (targetUrls.length === 0) return -1;

  return playlist.findIndex((item) => {
    const itemCanon = canonicalSongClientUrl(item.soundcloudUrl);
    const itemEmbedCanon = canonicalSongClientUrl(item.embedTargetUrl);
    return (
      (Boolean(itemCanon) && targetUrls.includes(itemCanon)) ||
      (Boolean(itemEmbedCanon) && targetUrls.includes(itemEmbedCanon))
    );
  });
}

export function getNextSongInPlaylist(
  currentSong: Pick<Song, 'id' | 'soundcloudUrl' | 'embedTargetUrl'> | null | undefined,
  playlist: readonly Song[],
  knownCurrentIndex = -1
): Song | null {
  if (playlist.length <= 1) return null;
  const resolvedIdx =
    knownCurrentIndex >= 0 && knownCurrentIndex < playlist.length
      ? knownCurrentIndex
      : findSongIndexInPlaylist(currentSong, playlist);
  const safeIdx = resolvedIdx >= 0 ? resolvedIdx : 0;
  for (let offset = 1; offset <= playlist.length; offset += 1) {
    const candidate = playlist[(safeIdx + offset) % playlist.length];
    if (candidate && (candidate.embedTargetUrl || candidate.soundcloudUrl)) {
      return candidate;
    }
  }
  return null;
}

export function getPreviousSongInPlaylist(
  currentSong: Pick<Song, 'id' | 'soundcloudUrl' | 'embedTargetUrl'> | null | undefined,
  playlist: readonly Song[],
  knownCurrentIndex = -1
): Song | null {
  if (playlist.length <= 1) return null;
  const resolvedIdx =
    knownCurrentIndex >= 0 && knownCurrentIndex < playlist.length
      ? knownCurrentIndex
      : findSongIndexInPlaylist(currentSong, playlist);
  const safeIdx = resolvedIdx >= 0 ? resolvedIdx : 0;
  for (let offset = 1; offset <= playlist.length; offset += 1) {
    const candidate = playlist[(safeIdx - offset + playlist.length * 2) % playlist.length];
    if (candidate && (candidate.embedTargetUrl || candidate.soundcloudUrl)) {
      return candidate;
    }
  }
  return null;
}

export interface TrackEndDetectionInput {
  durationMs: number;
  positionMs: number;
  lastPositionMs: number;
  lastRelativePosition: number;
}

export function isNearTrackEnd({
  durationMs,
  positionMs,
  lastPositionMs,
  lastRelativePosition,
}: TrackEndDetectionInput): boolean {
  const safePos = Number.isFinite(positionMs) && positionMs >= 0 ? positionMs : 0;
  const safeLastPos =
    Number.isFinite(lastPositionMs) && lastPositionMs >= 0 ? lastPositionMs : 0;

  // SoundCloud frequently resets getPosition() to 0 right as a track completes and emits PAUSE.
  // If positionMs is > 0 and significantly earlier than lastPositionMs, the user scrubbed back.
  const effectivePos =
    safePos <= 0
      ? safeLastPos
      : safePos >= safeLastPos - 1500
        ? Math.max(safePos, safeLastPos)
        : safePos;

  if (durationMs > 2500) {
    const eofWindowMs = Math.min(4000, Math.max(2500, Math.round(durationMs * 0.04)));
    if (effectivePos >= durationMs - eofWindowMs) {
      return true;
    }
  }

  if (
    Number.isFinite(lastRelativePosition) &&
    lastRelativePosition >= 0.975 &&
    (safePos <= 0 || safePos >= safeLastPos - 500)
  ) {
    return true;
  }

  return false;
}
