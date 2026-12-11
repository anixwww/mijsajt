import type { Song, SongCollection, SongSubmission } from '../types.ts';

export const SONGS_CACHE_INVALIDATED_EVENT = 'dankiv:songs-cache-invalidated';
export const SONG_LIKE_CHANGED_EVENT = 'dankiv:song-like-changed';

export type SongsCacheSnapshot = {
  all: Record<string, { songs: Song[]; nextCursor: string | null } | undefined>;
  liked: Record<string, Song[] | undefined>;
  collections: Record<string, SongCollection[] | undefined>;
  submissions: Record<string, SongSubmission[] | undefined>;
};

export const songsCache: SongsCacheSnapshot = {
  all: {},
  liked: {},
  collections: {},
  submissions: {},
};

export interface SongLikeChangedDetail {
  source: 'player' | 'window';
  songId: string;
  resolvedSongId?: string;
  soundcloudUrl?: string;
  liked: boolean;
  likesCount?: number;
  songSnapshot?: Song;
}

export function canonicalSongClientUrl(rawUrl?: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${host}${path}`.toLowerCase();
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

export function songMatchesIdentity(
  candidate: { id?: string; catalogSongId?: string; soundcloudUrl?: string },
  target: { songId: string; resolvedSongId?: string; soundcloudUrl?: string }
): boolean {
  if (candidate.id && (candidate.id === target.songId || (target.resolvedSongId && candidate.id === target.resolvedSongId))) {
    return true;
  }
  if (
    candidate.catalogSongId &&
    (candidate.catalogSongId === target.songId ||
      (target.resolvedSongId && candidate.catalogSongId === target.resolvedSongId))
  ) {
    return true;
  }
  const targetUrl = canonicalSongClientUrl(target.soundcloudUrl);
  const candidateUrl = canonicalSongClientUrl(candidate.soundcloudUrl);
  return Boolean(targetUrl && candidateUrl && targetUrl === candidateUrl);
}

export function invalidateSongsCache(emitEvent = true): void {
  songsCache.all = {};
  songsCache.liked = {};
  songsCache.collections = {};
  songsCache.submissions = {};
  if (emitEvent && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SONGS_CACHE_INVALIDATED_EVENT));
  }
}

export function dispatchSongLikeChanged(detail: SongLikeChangedDetail): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<SongLikeChangedDetail>(SONG_LIKE_CHANGED_EVENT, { detail }));
  }
}

export function findSongLikeStateInCache(
  song: Pick<Song, 'id' | 'soundcloudUrl'>,
  uid?: string
): { likedByMe: boolean; likesCount?: number } | null {
  const uidKey = uid || 'anon';
  const target = { songId: song.id, soundcloudUrl: song.soundcloudUrl };

  const cachedLiked = songsCache.liked[uidKey];
  if (Array.isArray(cachedLiked)) {
    const foundLiked = cachedLiked.find((item) => songMatchesIdentity(item, target));
    if (foundLiked) {
      return { likedByMe: true, likesCount: foundLiked.likesCount };
    }
  }

  for (const key of [`${uidKey}:new`, `${uidKey}:likes`]) {
    const entry = songsCache.all[key];
    const found = entry?.songs.find((item) => songMatchesIdentity(item, target));
    if (found && found.likedByMe !== undefined) {
      return { likedByMe: Boolean(found.likedByMe), likesCount: found.likesCount };
    }
  }

  const cachedCollections = songsCache.collections[uidKey];
  if (Array.isArray(cachedCollections)) {
    for (const col of cachedCollections) {
      const foundTrack = col.tracks.find((tr) => songMatchesIdentity(tr, target));
      if (foundTrack && foundTrack.likedByMe !== undefined) {
        return { likedByMe: Boolean(foundTrack.likedByMe), likesCount: foundTrack.likesCount };
      }
    }
  }

  if (Array.isArray(cachedLiked)) {
    return { likedByMe: false };
  }

  return null;
}

export function syncSongLikeInCache(params: {
  uid: string;
  songId: string;
  resolvedSongId?: string;
  soundcloudUrl?: string;
  liked: boolean;
  likesCount?: number;
  songSnapshot?: Song;
}): void {
  const { uid, songId, resolvedSongId, soundcloudUrl, liked, likesCount, songSnapshot } = params;
  const target = { songId, resolvedSongId, soundcloudUrl };

  for (const key of Object.keys(songsCache.all)) {
    if (!key.startsWith(`${uid}:`)) continue;
    const entry = songsCache.all[key];
    if (!entry) continue;
    songsCache.all[key] = {
      ...entry,
      songs: entry.songs.map((item) =>
        songMatchesIdentity(item, target)
          ? {
              ...item,
              likedByMe: liked,
              ...(typeof likesCount === 'number' ? { likesCount } : {}),
            }
          : item
      ),
    };
  }

  const existingLiked = songsCache.liked[uid];
  if (Array.isArray(existingLiked)) {
    if (liked) {
      const hasMatch = existingLiked.some((item) => songMatchesIdentity(item, target));
      if (hasMatch) {
        songsCache.liked[uid] = existingLiked.map((item) =>
          songMatchesIdentity(item, target)
            ? {
                ...item,
                ...(resolvedSongId ? { id: resolvedSongId } : {}),
                likedByMe: true,
                ...(typeof likesCount === 'number' ? { likesCount } : {}),
              }
            : item
        );
      } else if (songSnapshot) {
        const nextEntry: Song = {
          ...songSnapshot,
          ...(resolvedSongId ? { id: resolvedSongId } : {}),
          likedByMe: true,
          ...(typeof likesCount === 'number' ? { likesCount } : {}),
        };
        songsCache.liked[uid] = [nextEntry, ...existingLiked];
      }
    } else {
      songsCache.liked[uid] = existingLiked.filter((item) => !songMatchesIdentity(item, target));
    }
  }

  const existingCols = songsCache.collections[uid];
  if (Array.isArray(existingCols)) {
    songsCache.collections[uid] = existingCols.map((col) => ({
      ...col,
      tracks: col.tracks.map((tr) =>
        songMatchesIdentity(tr, target)
          ? {
              ...tr,
              ...(resolvedSongId ? { catalogSongId: resolvedSongId } : {}),
              likedByMe: liked,
              ...(typeof likesCount === 'number' ? { likesCount } : {}),
            }
          : tr
      ),
    }));
  }
}
