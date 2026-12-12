import crypto from 'crypto';
import type express from 'express';
import type { Request, Response } from 'express';
import type {
  ResolvedSongTrack,
  Song,
  SongCollection,
  SongCollectionsListResponse,
  SongCollectionTrack,
  SongsAddResponse,
  SongsListResponse,
  SongsResolveResponse,
  SongsSortMode,
  SongSubmission,
} from '../src/types.ts';
import type {
  GuestAccountRecord,
  RawSong,
  RawSongCollection,
  SiteDatabase,
  SongSubmissionRecord,
} from './seedData.ts';
import {
  checkRateLimit,
  clearFlushedPendingFirestoreSync,
  consumePendingCloudSyncSlices,
  enqueuePendingFirestoreSync,
  ensureDatabase,
  getCatalogRevision,
  getClientIpHash,
  recordDeletedEntityId,
  saveDatabase,
  verifySameOrigin,
  type CloudSyncSlice,
} from './db.ts';
import { isPostgresActiveRuntime } from './postgresStore.ts';
import {
  authenticateGuestRequest,
  ensureAllPublicStateHydrated,
  extractBearerToken,
  getCachedAdminToken,
  tryAuthenticateOptionalGuest,
} from './auth.ts';
import {
  buildCollectionTrackLikeKey,
  deleteSongSubmissionInFirestore,
  getServerFirestoreAccessToken,
  hydrateAdminSongSubmissionsFromFirestore,
  hydrateUserSongSubmissionsFromFirestore,
  isFirestorePersistenceActive,
  syncDatabaseToFirestoreDetailed,
  syncGuestLikesToFirestore,
  syncSingleSongLikesToFirestore,
  syncSongSubmissionToFirestore,
} from './firestoreSync.ts';

export { buildCollectionTrackLikeKey };
import {
  SOUNDCLOUD_EMBED_HOSTS,
  deriveSoundCloudFallbackMeta,
  isAllowedSoundCloudArtworkHost,
  isSoundCloudPlaylistUrl,
  normalizeSoundCloudInputUrl,
  resolveSoundCloudPlaylistTracks,
  resolveSoundCloudShortUrl,
  resolveSoundCloudTrackMetadata,
  upgradeSoundCloudArtworkUrl,
} from './catalog.ts';
import { appendSystemNewsMessage } from './chat.ts';

export const MAX_SONGS_PER_BATCH = 100;
export const MAX_SONG_SUBMISSION_TRACKS = 20;
export const MAX_SONGS_PER_COLLECTION = 50;
export const MAX_PHOTOS_PER_COLLECTION = 12;
export const MAX_SONGS_LIMIT = 50;
export const DEFAULT_SONGS_LIMIT = 10;
export const MAX_LIKES_PER_SONG = 20_000;

let songsResponseVersion = 1;

interface CachedSerializedSongsEntry {
  etag: string;
  dbRef: SiteDatabase;
  songsRef: unknown;
  songsLen: number;
  collectionsRef: unknown;
  collectionsLen: number;
  songLikesRef: unknown;
  json: string;
}

let cachedPublicCollectionsResponse: CachedSerializedSongsEntry | null = null;
const cachedPublicSongsListResponses = new Map<string, CachedSerializedSongsEntry>();

export function clearPublicSongsSerializedCache(): void {
  cachedPublicCollectionsResponse = null;
  cachedPublicSongsListResponses.clear();
}

export function bumpSongsResponseVersion(): number {
  songsResponseVersion += 1;
  clearPublicSongsSerializedCache();
  return songsResponseVersion;
}

export function resetSongsResponseCache(): void {
  songsResponseVersion += 1;
  clearPublicSongsSerializedCache();
}

async function persistSongsMutationToFirestore(
  req: Request,
  res: Response,
  db: SiteDatabase,
  targetSlices: CloudSyncSlice[],
  requiredGroups: string[]
): Promise<{ ok: boolean; error?: string }> {
  res.locals.skipAutoCloudSync = true;
  consumePendingCloudSyncSlices();
  if (!isFirestorePersistenceActive() || isPostgresActiveRuntime()) {
    return { ok: true };
  }
  const token =
    (await getServerFirestoreAccessToken().catch(() => '')) ||
    getCachedAdminToken()?.token ||
    extractBearerToken(req) ||
    '';
  const adminUid =
    (typeof res.locals.adminUid === 'string' && res.locals.adminUid) ||
    getCachedAdminToken()?.uid ||
    '';
  if (!token) {
    return { ok: false, error: 'Не вдалося авторизувати запис у Firestore.' };
  }
  try {
    const syncRes = await syncDatabaseToFirestoreDetailed(db, token, adminUid, targetSlices, {
      forceRefreshCollections: true,
    });
    const failedRequired =
      !syncRes.ok &&
      (syncRes.failedGroups.length === 0 ||
        syncRes.failedGroups.some((fg) =>
          requiredGroups.some((g) => fg === g || fg.startsWith(`${g}(`))
        ));
    if (failedRequired) {
      return { ok: false, error: syncRes.error || 'Помилка збереження у Firestore.' };
    }
    clearFlushedPendingFirestoreSync(db, { slices: targetSlices });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Помилка збереження у Firestore.',
    };
  }
}

function stripControlChars(value: string): string {
  return value.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function sanitizeCollectionText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]+/g, '')
    .trim()
    .slice(0, 6000);
}

function sanitizeCollectionPhotoUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) return null;
  if (trimmed.startsWith('/uploads/')) {
    return /^\/uploads\/[A-Za-z0-9._-]+$/.test(trimmed) ? trimmed : null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function canonicalizeSongDedupeKey(rawUrl: string): string {
  const normalized = normalizeSoundCloudInputUrl(rawUrl) || rawUrl.trim();
  try {
    const parsed = new URL(normalized);
    parsed.protocol = 'https:';
    const host = parsed.hostname.toLowerCase();
    if (host === 'm.soundcloud.com' || host === 'www.soundcloud.com') {
      parsed.hostname = 'soundcloud.com';
    }
    parsed.hash = '';
    const trimmedPath = parsed.pathname.replace(/\/+$/, '') || '/';
    parsed.pathname = trimmedPath;
    return parsed.toString().toLowerCase();
  } catch {
    return normalized.toLowerCase();
  }
}

function validateSoundCloudEmbedTargetUrl(rawEmbedUrl: unknown, fallbackCanonicalUrl: string): string | null {
  if (rawEmbedUrl === undefined || rawEmbedUrl === null || rawEmbedUrl === '') {
    return fallbackCanonicalUrl;
  }
  if (typeof rawEmbedUrl !== 'string') return null;
  const trimmed = rawEmbedUrl.trim();
  if (!trimmed) return fallbackCanonicalUrl;
  if (trimmed.length > 600) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password || parsed.port) return null;
    const host = parsed.hostname.toLowerCase();
    if (!SOUNDCLOUD_EMBED_HOSTS.has(host)) return null;
    if (!parsed.pathname || parsed.pathname === '/') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function sanitizeSongArtworkUrl(rawArtworkUrl: unknown): string | undefined {
  if (typeof rawArtworkUrl !== 'string') return undefined;
  const trimmed = rawArtworkUrl.trim();
  if (!trimmed || trimmed.length > 500) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      !isAllowedSoundCloudArtworkHost(parsed.hostname)
    ) {
      return undefined;
    }
    return upgradeSoundCloudArtworkUrl(parsed.toString()) ?? parsed.toString().slice(0, 500);
  } catch {
    return undefined;
  }
}

function getValidSongLikeUids(db: SiteDatabase, songId: string): string[] {
  const rawList = db.songLikes && typeof db.songLikes === 'object' ? db.songLikes[songId] : undefined;
  if (!Array.isArray(rawList)) return [];
  const validGuestSet = new Set(
    (db.guestAccounts || [])
      .filter((acc) => acc && !acc.blocked && typeof acc.uid === 'string' && acc.uid.length > 0)
      .map((acc) => acc.uid)
  );
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const uid of rawList) {
    if (typeof uid !== 'string' || !uid || seen.has(uid)) continue;
    if (validGuestSet.size > 0 && !validGuestSet.has(uid)) continue;
    seen.add(uid);
    cleaned.push(uid);
    if (cleaned.length >= MAX_LIKES_PER_SONG) break;
  }
  return cleaned;
}

function getCombinedLikeUidsForKeys(db: SiteDatabase, keys: string[]): string[] {
  const seen = new Set<string>();
  const combined: string[] = [];
  for (const key of keys) {
    if (!key) continue;
    for (const uid of getValidSongLikeUids(db, key)) {
      if (seen.has(uid)) continue;
      seen.add(uid);
      combined.push(uid);
      if (combined.length >= MAX_LIKES_PER_SONG) return combined;
    }
  }
  return combined;
}

function updateAccountLikedSongIds(
  account: GuestAccountRecord,
  likeKey: string,
  liked: boolean,
  legacyKeys: string[] = []
): boolean {
  const prev = Array.isArray(account.likedSongIds)
    ? account.likedSongIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : [];
  const removeSet = new Set(legacyKeys.filter(Boolean));
  if (!liked) {
    removeSet.add(likeKey);
  }
  const filtered = prev.filter((id) => !removeSet.has(id));
  const next = liked
    ? filtered.includes(likeKey)
      ? filtered
      : [likeKey, ...filtered].slice(0, 500)
    : filtered.slice(0, 500);

  const nowIso = new Date().toISOString();
  const changed =
    prev.length !== next.length ||
    prev.some((id, idx) => next[idx] !== id) ||
    !account.songLikesUpdatedAt;
  account.likedSongIds = next;
  account.songLikesUpdatedAt = nowIso;
  account.updatedAt = nowIso;
  return changed;
}

function persistAndSyncSongLikeChange(params: {
  db: SiteDatabase;
  account: GuestAccountRecord;
  isAdmin: boolean;
  firebaseUid?: string;
  firebaseIdToken?: string;
  likeKey: string;
  nextLikes: string[];
  clearedLegacyKeys?: string[];
}): void {
  const { db, account, isAdmin, firebaseUid, firebaseIdToken, likeKey, nextLikes, clearedLegacyKeys } = params;
  bumpSongsResponseVersion();
  saveDatabase(db, {
    flushAsync: true,
    slices: ['songs', 'community'],
    bumpCatalogRevision: false,
  });

  const adminToken = (isAdmin && firebaseIdToken) || getCachedAdminToken()?.token || '';
  void syncSingleSongLikesToFirestore(likeKey, nextLikes, adminToken);
  if (clearedLegacyKeys && clearedLegacyKeys.length > 0) {
    for (const legacyKey of clearedLegacyKeys) {
      if (legacyKey && legacyKey !== likeKey) {
        void syncSingleSongLikesToFirestore(legacyKey, [], adminToken);
      }
    }
  }

  if (firebaseUid && firebaseIdToken) {
    void syncGuestLikesToFirestore(
      {
        firebaseUid,
        email: account.email,
        displayName: account.displayName,
        likedPoemIds: Array.isArray(account.likedPoemIds) ? account.likedPoemIds : [],
        likedSongIds: Array.isArray(account.likedSongIds) ? account.likedSongIds : [],
        photoUrl: account.photoUrl,
        guestUid: account.uid,
        totalTimeSeconds: account.totalTimeSeconds,
        purchasesCount: account.purchasesCount,
        donorChatText: account.donorChatText,
      },
      firebaseIdToken
    );
  }
}

type ResolvedLikeTarget =
  | {
      kind: 'catalog';
      song: RawSong;
      likeKey: string;
      legacyKeys: string[];
    }
  | {
      kind: 'collection_track';
      track: RawSong;
      collectionId: string;
      likeKey: string;
      legacyKeys: string[];
    };

function findSongOrCollectionTrackById(db: SiteDatabase, targetId: string): ResolvedLikeTarget | null {
  const catalogSong = (db.songs || []).find((s) => s?.id === targetId);
  if (catalogSong) {
    return {
      kind: 'catalog',
      song: catalogSong,
      likeKey: catalogSong.id,
      legacyKeys: [],
    };
  }

  for (const col of db.songCollections || []) {
    for (const track of col?.tracks || []) {
      if (!track?.soundcloudUrl) continue;
      const computedKey = buildCollectionTrackLikeKey(track.soundcloudUrl);
      if (computedKey === targetId || track.id === targetId) {
        const dedupeKey = canonicalizeSongDedupeKey(track.soundcloudUrl);
        const matchedCatalog = (db.songs || []).find(
          (s) => s?.id && s?.soundcloudUrl && canonicalizeSongDedupeKey(s.soundcloudUrl) === dedupeKey
        );
        if (matchedCatalog) {
          return {
            kind: 'catalog',
            song: matchedCatalog,
            likeKey: matchedCatalog.id,
            legacyKeys: [computedKey, track.id].filter((k) => k !== matchedCatalog.id),
          };
        }
        return {
          kind: 'collection_track',
          track,
          collectionId: col.id,
          likeKey: computedKey,
          legacyKeys: track.id !== computedKey ? [track.id] : [],
        };
      }
    }
  }
  return null;
}

export function enrichSongForViewer(
  raw: RawSong,
  db: SiteDatabase,
  viewerUid?: string
): Song {
  const rawLikes = getValidSongLikeUids(db, raw.id);
  const likesCount = rawLikes.length;
  const song: Song = {
    id: raw.id,
    title: raw.title,
    artist: raw.artist,
    soundcloudUrl: raw.soundcloudUrl,
    embedTargetUrl: raw.embedTargetUrl || raw.soundcloudUrl,
    ...(raw.artworkUrl ? { artworkUrl: raw.artworkUrl } : {}),
    addedAt: raw.addedAt,
    likesCount,
    ...(viewerUid ? { likedByMe: rawLikes.includes(viewerUid) } : {}),
  };
  return song;
}

export function enrichSongCollectionForViewer(
  raw: RawSongCollection,
  db: SiteDatabase,
  viewerUid?: string
): SongCollection {
  const catalogByDedupeKey = new Map<string, RawSong>();
  for (const song of db.songs || []) {
    if (song?.id && song?.soundcloudUrl) {
      catalogByDedupeKey.set(canonicalizeSongDedupeKey(song.soundcloudUrl), song);
    }
  }

  const enrichedTracks: SongCollectionTrack[] = (Array.isArray(raw.tracks) ? raw.tracks : [])
    .filter((t): t is RawSong => Boolean(t && t.id && t.soundcloudUrl))
    .map((track) => {
      const matchedCatalogSong = catalogByDedupeKey.get(
        canonicalizeSongDedupeKey(track.soundcloudUrl)
      );
      if (matchedCatalogSong) {
        const rawLikes = getValidSongLikeUids(db, matchedCatalogSong.id);
        return {
          id: track.id,
          title: track.title,
          artist: track.artist,
          soundcloudUrl: track.soundcloudUrl,
          embedTargetUrl: track.embedTargetUrl || track.soundcloudUrl,
          ...(track.artworkUrl ? { artworkUrl: track.artworkUrl } : {}),
          addedAt: track.addedAt,
          catalogSongId: matchedCatalogSong.id,
          likesCount: rawLikes.length,
          ...(viewerUid ? { likedByMe: rawLikes.includes(viewerUid) } : {}),
        };
      }
      const standaloneLikeKey = buildCollectionTrackLikeKey(track.soundcloudUrl);
      const standaloneLikes = getCombinedLikeUidsForKeys(db, [standaloneLikeKey, track.id]);
      return {
        id: track.id,
        title: track.title,
        artist: track.artist,
        soundcloudUrl: track.soundcloudUrl,
        embedTargetUrl: track.embedTargetUrl || track.soundcloudUrl,
        ...(track.artworkUrl ? { artworkUrl: track.artworkUrl } : {}),
        addedAt: track.addedAt,
        ...(standaloneLikes.length > 0 ? { catalogSongId: standaloneLikeKey } : {}),
        likesCount: standaloneLikes.length,
        ...(viewerUid ? { likedByMe: standaloneLikes.includes(viewerUid) } : {}),
      };
    });

  return {
    id: raw.id,
    ...(raw.title ? { title: raw.title } : {}),
    text: raw.text || '',
    photos: Array.isArray(raw.photos) ? raw.photos : [],
    tracks: enrichedTracks,
    createdAt: raw.createdAt,
    ...(raw.updatedAt ? { updatedAt: raw.updatedAt } : {}),
  };
}

function getAllEnrichedCollections(db: SiteDatabase, viewerUid?: string): SongCollection[] {
  const rawList = Array.isArray(db.songCollections) ? db.songCollections : [];
  return rawList
    .filter((item): item is RawSongCollection => Boolean(item && item.id))
    .map((item) => enrichSongCollectionForViewer(item, db, viewerUid))
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}

interface SongCursorPayload {
  s: SongsSortMode;
  l?: number;
  t: number;
  id: string;
}

function encodeSongCursor(song: Song, sort: SongsSortMode): string {
  const payload: SongCursorPayload = {
    s: sort,
    ...(sort === 'likes' ? { l: song.likesCount } : {}),
    t: Date.parse(song.addedAt) || 0,
    id: song.id,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeSongCursor(rawCursor: string, expectedSort: SongsSortMode): SongCursorPayload | null {
  if (!rawCursor || rawCursor.length > 300) return null;
  try {
    const json = Buffer.from(rawCursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as Partial<SongCursorPayload>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.s !== expectedSort) return null;
    if (typeof parsed.t !== 'number' || !Number.isFinite(parsed.t)) return null;
    if (typeof parsed.id !== 'string' || !parsed.id || parsed.id.length > 160) return null;
    if (expectedSort === 'likes' && (typeof parsed.l !== 'number' || !Number.isFinite(parsed.l))) {
      return null;
    }
    return {
      s: expectedSort,
      ...(expectedSort === 'likes' ? { l: parsed.l } : {}),
      t: parsed.t,
      id: parsed.id,
    };
  } catch {
    return null;
  }
}

function compareSongs(
  a: { id: string; addedAt: string; likesCount: number },
  b: { id: string; addedAt: string; likesCount: number },
  sort: SongsSortMode
): number {
  if (sort === 'likes' && b.likesCount !== a.likesCount) {
    return b.likesCount - a.likesCount;
  }
  const bTime = Date.parse(b.addedAt) || 0;
  const aTime = Date.parse(a.addedAt) || 0;
  if (bTime !== aTime) {
    return bTime - aTime;
  }
  return b.id.localeCompare(a.id);
}

function isStrictlyAfterCursor(song: Song, cursor: SongCursorPayload, sort: SongsSortMode): boolean {
  const songTime = Date.parse(song.addedAt) || 0;
  if (sort === 'likes') {
    const cursorLikes = cursor.l ?? 0;
    if (song.likesCount < cursorLikes) return true;
    if (song.likesCount > cursorLikes) return false;
  }
  if (songTime < cursor.t) return true;
  if (songTime > cursor.t) return false;
  return song.id.localeCompare(cursor.id) < 0;
}

function isValidSongIdParam(id: string): boolean {
  return typeof id === 'string' && id.length > 0 && id.length <= 120 && !/[\s/\\]/.test(id);
}

function buildSongsEtag(params: {
  viewerUid: string | null;
  sort: string;
  limit: number;
  cursor: string;
}): string {
  const rev = getCatalogRevision();
  const raw = `songs:v${songsResponseVersion}:r${rev}:${params.viewerUid || 'anon'}:${params.sort}:${params.limit}:${params.cursor}`;
  const digest = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
  return `"songs-${songsResponseVersion}-${rev}-${digest}"`;
}

function toPublicSongSubmission(sub: SongSubmissionRecord): SongSubmission {
  return {
    id: sub.id,
    authorUid: sub.authorUid,
    ...(sub.guestUid ? { guestUid: sub.guestUid } : {}),
    authorName: sub.authorName,
    ...(sub.authorPhotoUrl ? { authorPhotoUrl: sub.authorPhotoUrl } : {}),
    title: sub.title,
    artist: sub.artist,
    soundcloudUrl: sub.soundcloudUrl,
    embedTargetUrl: sub.embedTargetUrl,
    ...(sub.artworkUrl ? { artworkUrl: sub.artworkUrl } : {}),
    ...(sub.note ? { note: sub.note } : {}),
    status: sub.status,
    ...(sub.moderationNote ? { moderationNote: sub.moderationNote } : {}),
    ...(sub.publishedSongId ? { publishedSongId: sub.publishedSongId } : {}),
    createdAt: sub.createdAt,
    updatedAt: sub.updatedAt,
  };
}

function isSongSubmissionOwnedBy(
  sub: SongSubmissionRecord,
  fbUid: string,
  guestUid: string
): boolean {
  return (
    (Boolean(fbUid) && sub.authorUid === fbUid) ||
    sub.authorUid === guestUid ||
    sub.guestUid === guestUid
  );
}

function getTakenSongProposalKeys(db: SiteDatabase): Set<string> {
  const keys = new Set<string>();
  for (const s of db.songs || []) {
    if (s?.soundcloudUrl) {
      keys.add(canonicalizeSongDedupeKey(s.soundcloudUrl));
    }
  }
  for (const sub of db.songSubmissions || []) {
    if (sub?.status === 'pending' && sub.soundcloudUrl) {
      keys.add(canonicalizeSongDedupeKey(sub.soundcloudUrl));
    }
  }
  return keys;
}

export function registerSongsRoutes(app: express.Express): void {
  // IMPORTANT: /api/songs/liked, /api/songs/collections, and /api/songs/*submissions* must be registered before parameterized /api/songs/:id/* routes.
  app.post('/api/songs/submissions/resolve', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const ipHash = getClientIpHash(req);
    const rate = checkRateLimit(`song-sub-resolve:${ipHash}`, 30, 5 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Забагато запитів за короткий час. Зачекайте трохи.' });
      return;
    }

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const auth = await authenticateGuestRequest(req, db);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const body = (req.body || {}) as { url?: unknown };
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ error: 'Вставте посилання на трек або плейлист SoundCloud.' });
      return;
    }

    const normalized = normalizeSoundCloudInputUrl(rawUrl);
    if (!normalized) {
      res.status(400).json({
        error:
          'Дозволені лише коректні посилання SoundCloud (наприклад, https://soundcloud.com/artist/track або /sets/playlist).',
      });
      return;
    }

    const canonicalUrl = await resolveSoundCloudShortUrl(normalized);
    if (!normalizeSoundCloudInputUrl(canonicalUrl)) {
      res.status(400).json({
        error: 'Коротке посилання не веде на дійсну сторінку SoundCloud.',
      });
      return;
    }

    const takenKeys = getTakenSongProposalKeys(db);

    if (isSoundCloudPlaylistUrl(canonicalUrl)) {
      const playlistRes = await resolveSoundCloudPlaylistTracks(
        canonicalUrl,
        MAX_SONG_SUBMISSION_TRACKS
      );
      if (!playlistRes.ok) {
        res.status(400).json({ error: playlistRes.error });
        return;
      }
      const tracks: ResolvedSongTrack[] = playlistRes.tracks.map((t) => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        soundcloudUrl: t.soundcloudUrl,
        embedTargetUrl: t.embedTargetUrl || t.soundcloudUrl,
        ...(t.artworkUrl ? { artworkUrl: t.artworkUrl } : {}),
        addedAt: t.addedAt,
      }));
      const duplicateUrls = tracks
        .filter((t) => takenKeys.has(canonicalizeSongDedupeKey(t.soundcloudUrl)))
        .map((t) => t.soundcloudUrl);
      const responsePayload: SongsResolveResponse & { duplicateUrls: string[] } = {
        kind: 'playlist',
        playlistTitle: playlistRes.playlistTitle,
        soundcloudUrl: playlistRes.soundcloudUrl,
        totalFound: playlistRes.totalFound,
        tracks,
        duplicateUrls,
      };
      res.json(responsePayload);
      return;
    }

    const trackRes = await resolveSoundCloudTrackMetadata(canonicalUrl);
    if (!trackRes.ok) {
      res.status(400).json({ error: trackRes.error });
      return;
    }

    const track: ResolvedSongTrack = {
      id: trackRes.track.id,
      title: trackRes.track.title,
      artist: trackRes.track.artist,
      soundcloudUrl: trackRes.track.soundcloudUrl,
      embedTargetUrl: trackRes.track.embedTargetUrl || trackRes.track.soundcloudUrl,
      ...(trackRes.track.artworkUrl ? { artworkUrl: trackRes.track.artworkUrl } : {}),
      addedAt: trackRes.track.addedAt,
    };
    const duplicateUrls = takenKeys.has(canonicalizeSongDedupeKey(track.soundcloudUrl))
      ? [track.soundcloudUrl]
      : [];

    const responsePayload: SongsResolveResponse & { duplicateUrls: string[] } = {
      kind: 'track',
      soundcloudUrl: track.soundcloudUrl,
      totalFound: 1,
      tracks: [track],
      duplicateUrls,
    };
    res.json(responsePayload);
  });

  app.get('/api/songs/my-submissions', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const auth = await authenticateGuestRequest(req, db);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const fbUid = auth.firebaseClaims?.uid || auth.account.googleUid || '';
    if (!isPostgresActiveRuntime() && auth.firebaseIdToken) {
      const hydrated = await hydrateUserSongSubmissionsFromFirestore(
        db,
        fbUid,
        auth.firebaseIdToken
      ).catch(() => false);
      if (hydrated) {
        saveDatabase(db, {
          bumpCatalogRevision: false,
          flushDelayMs: 3500,
          slices: ['songs'],
        });
      }
    }

    const items = (db.songSubmissions || [])
      .filter((sub) => sub && isSongSubmissionOwnedBy(sub, fbUid, auth.account.uid))
      .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
      .map(toPublicSongSubmission);

    res.json({ submissions: items });
  });

  app.post('/api/songs/submissions', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const ipHash = getClientIpHash(req);
    const rate = checkRateLimit(`song-sub:${ipHash}`, 15, 10 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Забагато запропонованих пісень за короткий час. Зачекайте трохи.' });
      return;
    }

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const auth = await authenticateGuestRequest(req, db);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const accountExists = (db.guestAccounts || []).some(
      (acc) => acc && acc.uid === auth.account.uid && !acc.blocked
    );
    if (!accountExists) {
      res.status(401).json({ error: 'Профіль гостя не знайдено або заблоковано.' });
      return;
    }

    const body = (req.body || {}) as {
      url?: unknown;
      tracks?: unknown;
      note?: unknown;
    };

    const cleanNote =
      typeof body.note === 'string' && body.note.trim()
        ? stripControlChars(body.note).slice(0, 500)
        : undefined;

    const candidates: Array<{
      soundcloudUrl: string;
      embedTargetUrl?: string;
      title?: string;
      artist?: string;
      artworkUrl?: string;
      needsMetadataResolve: boolean;
    }> = [];

    if (Array.isArray(body.tracks) && body.tracks.length > 0) {
      for (const rawTrack of body.tracks.slice(0, MAX_SONG_SUBMISSION_TRACKS)) {
        if (!rawTrack || typeof rawTrack !== 'object') {
          res.status(400).json({ error: 'Некоректні дані треку.' });
          return;
        }
        const t = rawTrack as {
          soundcloudUrl?: unknown;
          url?: unknown;
          embedTargetUrl?: unknown;
          title?: unknown;
          artist?: unknown;
          artworkUrl?: unknown;
        };
        const rawTrackUrl =
          typeof t.soundcloudUrl === 'string' && t.soundcloudUrl.trim()
            ? t.soundcloudUrl.trim()
            : typeof t.url === 'string' && t.url.trim()
              ? t.url.trim()
              : '';
        const normalized = normalizeSoundCloudInputUrl(rawTrackUrl);
        if (!normalized) {
          res.status(400).json({ error: 'Кожен трек повинен мати дійсне посилання SoundCloud.' });
          return;
        }
        const canonical = await resolveSoundCloudShortUrl(normalized);
        if (!normalizeSoundCloudInputUrl(canonical) || isSoundCloudPlaylistUrl(canonical)) {
          res.status(400).json({ error: 'Некоректне посилання треку SoundCloud.' });
          return;
        }
        const validatedEmbed = validateSoundCloudEmbedTargetUrl(t.embedTargetUrl, canonical);
        if (!validatedEmbed) {
          res.status(400).json({ error: 'Некоректне посилання вбудованого плеєра SoundCloud.' });
          return;
        }
        const cleanTitle =
          typeof t.title === 'string' ? stripControlChars(t.title).slice(0, 200) : '';
        const cleanArtist =
          typeof t.artist === 'string' ? stripControlChars(t.artist).slice(0, 140) : '';
        const safeArtwork = sanitizeSongArtworkUrl(t.artworkUrl);

        candidates.push({
          soundcloudUrl: canonical,
          embedTargetUrl: validatedEmbed,
          title: cleanTitle || undefined,
          artist: cleanArtist || undefined,
          artworkUrl: safeArtwork,
          needsMetadataResolve: !cleanTitle || !cleanArtist,
        });
      }
    } else if (typeof body.url === 'string' && body.url.trim()) {
      const normalized = normalizeSoundCloudInputUrl(body.url.trim());
      if (!normalized) {
        res.status(400).json({
          error:
            'Дозволені лише коректні посилання SoundCloud (наприклад, https://soundcloud.com/artist/track або /sets/playlist).',
        });
        return;
      }
      const canonical = await resolveSoundCloudShortUrl(normalized);
      if (!normalizeSoundCloudInputUrl(canonical)) {
        res.status(400).json({ error: 'Посилання не веде на дійсний домен SoundCloud.' });
        return;
      }
      if (isSoundCloudPlaylistUrl(canonical)) {
        const playlistRes = await resolveSoundCloudPlaylistTracks(
          canonical,
          MAX_SONG_SUBMISSION_TRACKS
        );
        if (!playlistRes.ok) {
          res.status(400).json({ error: playlistRes.error });
          return;
        }
        for (const pt of playlistRes.tracks) {
          if (candidates.length >= MAX_SONG_SUBMISSION_TRACKS) break;
          candidates.push({
            soundcloudUrl: pt.soundcloudUrl,
            embedTargetUrl: pt.embedTargetUrl || pt.soundcloudUrl,
            title: pt.title,
            artist: pt.artist,
            artworkUrl: pt.artworkUrl,
            needsMetadataResolve: false,
          });
        }
      } else {
        candidates.push({
          soundcloudUrl: canonical,
          needsMetadataResolve: true,
        });
      }
    }

    if (candidates.length === 0) {
      res.status(400).json({ error: 'Вставте посилання на трек або плейлист SoundCloud.' });
      return;
    }

    const toResolve = candidates.filter((c) => c.needsMetadataResolve);
    for (let i = 0; i < toResolve.length; i += 6) {
      const batch = toResolve.slice(i, i + 6);
      await Promise.all(
        batch.map(async (entry) => {
          const resolved = await resolveSoundCloudTrackMetadata(entry.soundcloudUrl);
          if (resolved.ok) {
            entry.soundcloudUrl = resolved.track.soundcloudUrl;
            entry.embedTargetUrl =
              entry.embedTargetUrl ||
              validateSoundCloudEmbedTargetUrl(
                resolved.track.embedTargetUrl,
                resolved.track.soundcloudUrl
              ) ||
              resolved.track.soundcloudUrl;
            if (!entry.title) entry.title = resolved.track.title;
            if (!entry.artist) entry.artist = resolved.track.artist;
            if (!entry.artworkUrl) {
              entry.artworkUrl = sanitizeSongArtworkUrl(resolved.track.artworkUrl);
            }
          } else {
            const fallback = deriveSoundCloudFallbackMeta(entry.soundcloudUrl);
            if (!entry.title) entry.title = fallback.title;
            if (!entry.artist) entry.artist = fallback.artist;
            if (!entry.embedTargetUrl) entry.embedTargetUrl = entry.soundcloudUrl;
          }
        })
      );
    }

    if (!Array.isArray(db.songSubmissions)) db.songSubmissions = [];
    const takenKeys = getTakenSongProposalKeys(db);

    const created: SongSubmissionRecord[] = [];
    let skippedDuplicates = 0;
    const nowBase = Date.now();
    const authorUid = auth.firebaseClaims?.uid || auth.account.googleUid || auth.account.uid;
    const authorName = (auth.account.displayName || 'Слухач').trim().slice(0, 80) || 'Слухач';

    for (let idx = 0; idx < candidates.length; idx += 1) {
      const candidate = candidates[idx];
      const dedupeKey = canonicalizeSongDedupeKey(candidate.soundcloudUrl);
      if (takenKeys.has(dedupeKey)) {
        skippedDuplicates += 1;
        continue;
      }
      takenKeys.add(dedupeKey);

      const fallback = deriveSoundCloudFallbackMeta(candidate.soundcloudUrl);
      const finalTitle =
        stripControlChars(candidate.title || fallback.title).slice(0, 200) || fallback.title;
      const finalArtist =
        stripControlChars(candidate.artist || fallback.artist).slice(0, 140) || fallback.artist;
      const finalEmbed =
        validateSoundCloudEmbedTargetUrl(candidate.embedTargetUrl, candidate.soundcloudUrl) ||
        candidate.soundcloudUrl;
      const finalArtwork = sanitizeSongArtworkUrl(candidate.artworkUrl);
      const timestampIso = new Date(nowBase - idx).toISOString();

      created.push({
        id: `ssub_${nowBase.toString(36)}_${idx}_${crypto.randomBytes(3).toString('hex')}`,
        authorUid,
        guestUid: auth.account.uid,
        authorName,
        ...(auth.account.photoUrl ? { authorPhotoUrl: auth.account.photoUrl } : {}),
        title: finalTitle,
        artist: finalArtist,
        soundcloudUrl: candidate.soundcloudUrl,
        embedTargetUrl: finalEmbed,
        ...(finalArtwork ? { artworkUrl: finalArtwork } : {}),
        ...(cleanNote ? { note: cleanNote } : {}),
        status: 'pending',
        createdAt: timestampIso,
        updatedAt: timestampIso,
      });
    }

    if (created.length === 0) {
      res.status(409).json({
        error:
          candidates.length > 1
            ? 'Усі вибрані пісні вже є в каталозі «Усі» або вже подані на розгляд.'
            : 'Ця пісня вже є в каталозі «Усі» або вже подана на розгляд.',
      });
      return;
    }

    db.songSubmissions = [...created, ...db.songSubmissions];
    const shouldQueuePending = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldQueuePending) {
      enqueuePendingFirestoreSync(
        db,
        { songSubmissionIds: created.map((s) => s.id) },
        { persistMeta: false }
      );
    }
    saveDatabase(db, {
      slices: shouldQueuePending ? ['songs', 'meta'] : ['songs'],
      bumpCatalogRevision: false,
    });

    if (shouldQueuePending) {
      const cachedAdmin = getCachedAdminToken();
      const userFbToken = auth.firebaseClaims?.uid ? auth.firebaseIdToken || '' : '';
      const syncToken = userFbToken || cachedAdmin?.token || '';
      const useAdminMode = !userFbToken && Boolean(cachedAdmin?.token);
      if (syncToken) {
        const syncedIds: string[] = [];
        for (const sub of created) {
          const ok = await syncSongSubmissionToFirestore(sub, syncToken, {
            isAdmin: useAdminMode,
          }).catch(() => false);
          if (ok) syncedIds.push(sub.id);
        }
        if (syncedIds.length > 0) {
          clearFlushedPendingFirestoreSync(db, { songSubmissionIds: syncedIds });
        }
      }
    }

    res.status(201).json({
      added: created.length,
      skippedDuplicates,
      submissions: created.map(toPublicSongSubmission),
    });
  });

  app.delete('/api/songs/my-submissions/rejected', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const auth = await authenticateGuestRequest(req, db);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const fbUid = auth.firebaseClaims?.uid || auth.account.googleUid || '';
    const toRemove = (db.songSubmissions || []).filter(
      (sub) =>
        sub &&
        sub.status === 'rejected' &&
        isSongSubmissionOwnedBy(sub, fbUid, auth.account.uid)
    );
    const removedIds = toRemove.map((s) => s.id);
    if (removedIds.length > 0) {
      const removeSet = new Set(removedIds);
      db.songSubmissions = (db.songSubmissions || []).filter((sub) => sub && !removeSet.has(sub.id));
      for (const subId of removedIds) {
        recordDeletedEntityId(db, 'songSubmission', subId);
      }
      const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
      if (shouldSyncCloud) {
        enqueuePendingFirestoreSync(
          db,
          { deletedSongSubmissionIds: removedIds, slices: ['meta'] },
          { persistMeta: false }
        );
      }
      saveDatabase(db, {
        slices: ['songs', 'meta'],
        bumpCatalogRevision: false,
      });

      if (shouldSyncCloud) {
        const delToken =
          (auth.firebaseClaims?.uid ? auth.firebaseIdToken || '' : '') ||
          getCachedAdminToken()?.token ||
          '';
        if (delToken) {
          const flushedDel: string[] = [];
          for (const subId of removedIds) {
            const ok = await deleteSongSubmissionInFirestore(subId, delToken).catch(() => false);
            if (ok) flushedDel.push(subId);
          }
          if (flushedDel.length > 0) {
            clearFlushedPendingFirestoreSync(db, { deletedSongSubmissionIds: flushedDel });
          }
        }
      }
    }

    res.json({ ok: true, deletedCount: removedIds.length });
  });

  app.delete('/api/songs/submissions/:id', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const subId = String(req.params.id || '').trim();
    if (!isValidSongIdParam(subId)) {
      res.status(400).json({ error: 'Некоректний ідентифікатор пропозиції.' });
      return;
    }

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const auth = await authenticateGuestRequest(req, db);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const fbUid = auth.firebaseClaims?.uid || auth.account.googleUid || '';
    const idx = (db.songSubmissions || []).findIndex(
      (sub) => sub && sub.id === subId && isSongSubmissionOwnedBy(sub, fbUid, auth.account.uid)
    );
    if (idx === -1) {
      res.status(404).json({ error: 'Пропозицію не знайдено.' });
      return;
    }

    if (db.songSubmissions[idx].status === 'approved') {
      res.status(400).json({ error: 'Схвалену пісню вже додано в каталог.' });
      return;
    }

    db.songSubmissions.splice(idx, 1);
    recordDeletedEntityId(db, 'songSubmission', subId);
    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      enqueuePendingFirestoreSync(
        db,
        { deletedSongSubmissionIds: [subId], slices: ['meta'] },
        { persistMeta: false }
      );
    }
    saveDatabase(db, {
      slices: ['songs', 'meta'],
      bumpCatalogRevision: false,
    });

    if (shouldSyncCloud) {
      const delToken =
        (auth.firebaseClaims?.uid ? auth.firebaseIdToken || '' : '') ||
        getCachedAdminToken()?.token ||
        '';
      if (delToken) {
        const ok = await deleteSongSubmissionInFirestore(subId, delToken).catch(() => false);
        if (ok) {
          clearFlushedPendingFirestoreSync(db, { deletedSongSubmissionIds: [subId] });
        }
      }
    }

    res.json({ deletedId: subId });
  });

  // IMPORTANT: /api/songs/liked and /api/songs/collections must be registered before parameterized /api/songs/:id/* routes.
  app.get('/api/songs/collections', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
    const viewerUid =
      optionalAuth && !optionalAuth.account.blocked ? optionalAuth.account.uid : undefined;

    const etag = buildSongsEtag({
      viewerUid: viewerUid ?? null,
      sort: 'collections',
      limit: 0,
      cursor: '',
    });
    res.setHeader('ETag', etag);
    res.setHeader(
      'Cache-Control',
      viewerUid
        ? 'private, max-age=10, must-revalidate'
        : 'public, max-age=15, stale-while-revalidate=30'
    );

    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }

    if (
      !viewerUid &&
      cachedPublicCollectionsResponse &&
      cachedPublicCollectionsResponse.etag === etag &&
      cachedPublicCollectionsResponse.dbRef === db &&
      cachedPublicCollectionsResponse.songsRef === db.songs &&
      cachedPublicCollectionsResponse.songsLen === (db.songs?.length ?? 0) &&
      cachedPublicCollectionsResponse.collectionsRef === db.songCollections &&
      cachedPublicCollectionsResponse.collectionsLen === (db.songCollections?.length ?? 0) &&
      cachedPublicCollectionsResponse.songLikesRef === db.songLikes
    ) {
      res.type('application/json').send(cachedPublicCollectionsResponse.json);
      return;
    }

    const payload: SongCollectionsListResponse = {
      collections: getAllEnrichedCollections(db, viewerUid),
    };
    if (!viewerUid) {
      const serialized = JSON.stringify(payload);
      cachedPublicCollectionsResponse = {
        etag,
        dbRef: db,
        songsRef: db.songs,
        songsLen: db.songs?.length ?? 0,
        collectionsRef: db.songCollections,
        collectionsLen: db.songCollections?.length ?? 0,
        songLikesRef: db.songLikes,
        json: serialized,
      };
      res.type('application/json').send(serialized);
      return;
    }
    res.json(payload);
  });

  app.get('/api/songs/liked', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const auth = await authenticateGuestRequest(req, db);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const rawLimit = Number(req.query.limit);
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1
        ? Math.min(MAX_SONGS_LIMIT, Math.floor(rawLimit))
        : MAX_SONGS_LIMIT;

    const rawCursor = typeof req.query.cursor === 'string' ? req.query.cursor.trim() : '';
    const decodedCursor = rawCursor ? decodeSongCursor(rawCursor, 'new') : null;
    if (rawCursor && !decodedCursor) {
      res.status(400).json({ error: 'Некоректний курсор пагінації.' });
      return;
    }

    const uid = auth.account.uid;
    const allSongs = Array.isArray(db.songs) ? db.songs : [];
    const likedEnriched: Song[] = [];
    const seenDedupeKeys = new Set<string>();
    for (const raw of allSongs) {
      if (!raw?.id || !raw?.soundcloudUrl) continue;
      const likes = getValidSongLikeUids(db, raw.id);
      if (likes.includes(uid)) {
        seenDedupeKeys.add(canonicalizeSongDedupeKey(raw.soundcloudUrl));
        likedEnriched.push(enrichSongForViewer(raw, db, uid));
      }
    }

    for (const col of db.songCollections || []) {
      for (const track of col?.tracks || []) {
        if (!track?.id || !track?.soundcloudUrl) continue;
        const dedupeKey = canonicalizeSongDedupeKey(track.soundcloudUrl);
        if (!dedupeKey || seenDedupeKeys.has(dedupeKey)) continue;
        const likeKey = buildCollectionTrackLikeKey(track.soundcloudUrl);
        const likes = getCombinedLikeUidsForKeys(db, [likeKey, track.id]);
        if (likes.includes(uid)) {
          seenDedupeKeys.add(dedupeKey);
          likedEnriched.push({
            id: likeKey,
            title: track.title,
            artist: track.artist,
            soundcloudUrl: track.soundcloudUrl,
            embedTargetUrl: track.embedTargetUrl || track.soundcloudUrl,
            ...(track.artworkUrl ? { artworkUrl: track.artworkUrl } : {}),
            addedAt: track.addedAt,
            likesCount: likes.length,
            likedByMe: true,
          });
        }
      }
    }

    likedEnriched.sort((a, b) => compareSongs(a, b, 'new'));
    const totalCount = likedEnriched.length;

    const filtered = decodedCursor
      ? likedEnriched.filter((item) => isStrictlyAfterCursor(item, decodedCursor, 'new'))
      : likedEnriched;

    const pageItems = filtered.slice(0, limit);
    const hasMore = filtered.length > limit;
    const nextCursor =
      hasMore && pageItems.length > 0
        ? encodeSongCursor(pageItems[pageItems.length - 1], 'new')
        : null;

    const payload: SongsListResponse = {
      songs: pageItems,
      nextCursor,
      totalCount,
      sort: 'new',
    };
    res.json(payload);
  });

  app.get('/api/songs', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');

    const sort: SongsSortMode = req.query.sort === 'likes' ? 'likes' : 'new';
    const rawLimit = Number(req.query.limit);
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1
        ? Math.min(MAX_SONGS_LIMIT, Math.floor(rawLimit))
        : DEFAULT_SONGS_LIMIT;

    const rawCursor = typeof req.query.cursor === 'string' ? req.query.cursor.trim() : '';
    const decodedCursor = rawCursor ? decodeSongCursor(rawCursor, sort) : null;
    if (rawCursor && !decodedCursor) {
      res.status(400).json({ error: 'Некоректний курсор пагінації.' });
      return;
    }

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
    const viewerUid =
      optionalAuth && !optionalAuth.account.blocked ? optionalAuth.account.uid : undefined;

    const etag = buildSongsEtag({
      viewerUid: viewerUid ?? null,
      sort,
      limit,
      cursor: rawCursor,
    });
    res.setHeader('ETag', etag);
    res.setHeader(
      'Cache-Control',
      viewerUid
        ? 'private, max-age=10, must-revalidate'
        : 'public, max-age=15, stale-while-revalidate=30'
    );

    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }

    if (!viewerUid) {
      const cached = cachedPublicSongsListResponses.get(etag);
      if (
        cached &&
        cached.dbRef === db &&
        cached.songsRef === db.songs &&
        cached.songsLen === (db.songs?.length ?? 0) &&
        cached.collectionsRef === db.songCollections &&
        cached.collectionsLen === (db.songCollections?.length ?? 0) &&
        cached.songLikesRef === db.songLikes
      ) {
        res.type('application/json').send(cached.json);
        return;
      }
    }

    const rawSongs = Array.isArray(db.songs) ? db.songs : [];
    const enriched = rawSongs
      .filter((item): item is RawSong => Boolean(item && item.id && item.soundcloudUrl))
      .map((item) => enrichSongForViewer(item, db, viewerUid));

    enriched.sort((a, b) => compareSongs(a, b, sort));
    const totalCount = enriched.length;

    const filtered = decodedCursor
      ? enriched.filter((item) => isStrictlyAfterCursor(item, decodedCursor, sort))
      : enriched;

    const pageItems = filtered.slice(0, limit);
    const hasMore = filtered.length > limit;
    const nextCursor =
      hasMore && pageItems.length > 0
        ? encodeSongCursor(pageItems[pageItems.length - 1], sort)
        : null;

    const payload: SongsListResponse = {
      songs: pageItems,
      nextCursor,
      totalCount,
      sort,
    };
    if (!viewerUid) {
      const serialized = JSON.stringify(payload);
      if (cachedPublicSongsListResponses.size >= 16) {
        cachedPublicSongsListResponses.clear();
      }
      cachedPublicSongsListResponses.set(etag, {
        etag,
        dbRef: db,
        songsRef: db.songs,
        songsLen: db.songs?.length ?? 0,
        collectionsRef: db.songCollections,
        collectionsLen: db.songCollections?.length ?? 0,
        songLikesRef: db.songLikes,
        json: serialized,
      });
      res.type('application/json').send(serialized);
      return;
    }
    res.json(payload);
  });

  app.put('/api/songs/collections/:collectionId/tracks/:trackId/like', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const ipHash = getClientIpHash(req);
    const rate = checkRateLimit(`song-like:${ipHash}`, 120, 5 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Забагато дій за короткий час. Зачекайте трохи.' });
      return;
    }

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const auth = await authenticateGuestRequest(req, db);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const accountExists = (db.guestAccounts || []).some(
      (acc) => acc && acc.uid === auth.account.uid && !acc.blocked
    );
    if (!accountExists) {
      res.status(401).json({ error: 'Профіль гостя не знайдено або заблоковано.' });
      return;
    }

    const collectionId = String(req.params.collectionId || '').trim();
    const trackId = String(req.params.trackId || '').trim();
    if (!isValidSongIdParam(collectionId) || !isValidSongIdParam(trackId)) {
      res.status(400).json({ error: 'Некоректний ідентифікатор підбірки або треку.' });
      return;
    }

    const collection = (db.songCollections || []).find((c) => c && c.id === collectionId);
    const track = (collection?.tracks || []).find((t) => t && t.id === trackId);
    if (!collection || !track) {
      res.status(404).json({ error: 'Трек у підбірці не знайдено.' });
      return;
    }

    if (!Array.isArray(db.songs)) db.songs = [];
    if (!db.songLikes || typeof db.songLikes !== 'object' || Array.isArray(db.songLikes)) {
      db.songLikes = {};
    }

    const trackKey = canonicalizeSongDedupeKey(track.soundcloudUrl);
    const catalogSong = db.songs.find(
      (s) => s?.id && s?.soundcloudUrl && canonicalizeSongDedupeKey(s.soundcloudUrl) === trackKey
    );

    const likeKey = catalogSong ? catalogSong.id : buildCollectionTrackLikeKey(track.soundcloudUrl);
    const legacyKeys = (catalogSong
      ? [buildCollectionTrackLikeKey(track.soundcloudUrl), track.id]
      : [track.id]
    ).filter((k) => k && k !== likeKey);

    const currentLikes = getCombinedLikeUidsForKeys(db, [likeKey, ...legacyKeys]);
    const clearedLegacyKeys: string[] = [];
    for (const lKey of legacyKeys) {
      if (Array.isArray(db.songLikes[lKey])) {
        delete db.songLikes[lKey];
        clearedLegacyKeys.push(lKey);
      }
    }

    const alreadyLiked = currentLikes.includes(auth.account.uid);
    let accountLikedChanged = false;
    if (!alreadyLiked) {
      if (currentLikes.length >= MAX_LIKES_PER_SONG) {
        res.status(400).json({ error: 'Досягнуто максимум вподобань для цієї пісні.' });
        return;
      }
      currentLikes.push(auth.account.uid);
      db.songLikes[likeKey] = currentLikes;
      accountLikedChanged = updateAccountLikedSongIds(auth.account, likeKey, true, legacyKeys);
      persistAndSyncSongLikeChange({
        db,
        account: auth.account,
        isAdmin: auth.isAdmin,
        firebaseUid: auth.firebaseClaims?.uid,
        firebaseIdToken: auth.firebaseIdToken,
        likeKey,
        nextLikes: currentLikes,
        clearedLegacyKeys,
      });
      const actorName = auth.account.displayName || 'Слухач';
      const titleForNews = catalogSong ? catalogSong.title : track.title;
      const artistForNews = catalogSong ? catalogSong.artist : track.artist;
      const newsSoundcloudUrl = catalogSong ? catalogSong.soundcloudUrl : track.soundcloudUrl;
      const newsEmbedTargetUrl = catalogSong
        ? catalogSong.embedTargetUrl || catalogSong.soundcloudUrl
        : track.embedTargetUrl || track.soundcloudUrl;
      const newsArtworkUrl = catalogSong?.artworkUrl || track.artworkUrl;
      appendSystemNewsMessage(db, {
        systemKind: 'user_like',
        dedupeKey: `like:${auth.account.uid}:song:${likeKey}`,
        dedupeWindowMs: 10 * 60 * 1000,
        text: `${actorName} вподобав(ла) пісню «${titleForNews}» — ${artistForNews}`,
        attachment: {
          type: 'song',
          id: likeKey,
          title: titleForNews.slice(0, 160),
          subtitle: artistForNews.slice(0, 100),
          soundcloudUrl: newsSoundcloudUrl,
          embedTargetUrl: newsEmbedTargetUrl,
          ...(newsArtworkUrl ? { artworkUrl: newsArtworkUrl } : {}),
          ...(!catalogSong ? { collectionId } : {}),
        },
      });
    } else {
      const listChanged =
        db.songLikes[likeKey]?.length !== currentLikes.length || clearedLegacyKeys.length > 0;
      if (listChanged) {
        db.songLikes[likeKey] = currentLikes;
      }
      accountLikedChanged = updateAccountLikedSongIds(auth.account, likeKey, true, legacyKeys);
      if (listChanged || accountLikedChanged) {
        persistAndSyncSongLikeChange({
          db,
          account: auth.account,
          isAdmin: auth.isAdmin,
          firebaseUid: auth.firebaseClaims?.uid,
          firebaseIdToken: auth.firebaseIdToken,
          likeKey,
          nextLikes: currentLikes,
          clearedLegacyKeys,
        });
      }
    }

    const responseSong: Song = catalogSong
      ? enrichSongForViewer(catalogSong, db, auth.account.uid)
      : {
          id: likeKey,
          title: track.title,
          artist: track.artist,
          soundcloudUrl: track.soundcloudUrl,
          embedTargetUrl: track.embedTargetUrl || track.soundcloudUrl,
          ...(track.artworkUrl ? { artworkUrl: track.artworkUrl } : {}),
          addedAt: track.addedAt,
          likesCount: currentLikes.length,
          likedByMe: true,
        };

    res.json({
      collectionId,
      trackId,
      songId: likeKey,
      catalogSongId: likeKey,
      liked: true,
      likesCount: currentLikes.length,
      song: responseSong,
    });
  });

  app.delete('/api/songs/collections/:collectionId/tracks/:trackId/like', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const ipHash = getClientIpHash(req);
    const rate = checkRateLimit(`song-like:${ipHash}`, 120, 5 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Забагато дій за короткий час. Зачекайте трохи.' });
      return;
    }

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const auth = await authenticateGuestRequest(req, db);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const accountExists = (db.guestAccounts || []).some(
      (acc) => acc && acc.uid === auth.account.uid && !acc.blocked
    );
    if (!accountExists) {
      res.status(401).json({ error: 'Профіль гостя не знайдено або заблоковано.' });
      return;
    }

    const collectionId = String(req.params.collectionId || '').trim();
    const trackId = String(req.params.trackId || '').trim();
    if (!isValidSongIdParam(collectionId) || !isValidSongIdParam(trackId)) {
      res.status(400).json({ error: 'Некоректний ідентифікатор підбірки або треку.' });
      return;
    }

    const collection = (db.songCollections || []).find((c) => c && c.id === collectionId);
    const track = (collection?.tracks || []).find((t) => t && t.id === trackId);
    if (!collection || !track) {
      res.status(404).json({ error: 'Трек у підбірці не знайдено.' });
      return;
    }

    if (!db.songLikes || typeof db.songLikes !== 'object' || Array.isArray(db.songLikes)) {
      db.songLikes = {};
    }

    const trackKey = canonicalizeSongDedupeKey(track.soundcloudUrl);
    const catalogSong = (db.songs || []).find(
      (s) => s?.id && s?.soundcloudUrl && canonicalizeSongDedupeKey(s.soundcloudUrl) === trackKey
    );

    const likeKey = catalogSong ? catalogSong.id : buildCollectionTrackLikeKey(track.soundcloudUrl);
    const legacyKeys = (catalogSong
      ? [buildCollectionTrackLikeKey(track.soundcloudUrl), track.id]
      : [track.id]
    ).filter((k) => k && k !== likeKey);

    const currentLikes = getCombinedLikeUidsForKeys(db, [likeKey, ...legacyKeys]);
    const clearedLegacyKeys: string[] = [];
    for (const lKey of legacyKeys) {
      if (Array.isArray(db.songLikes[lKey])) {
        delete db.songLikes[lKey];
        clearedLegacyKeys.push(lKey);
      }
    }

    const nextLikes = currentLikes.filter((uid) => uid !== auth.account.uid);
    const likesListChanged =
      nextLikes.length !== currentLikes.length || clearedLegacyKeys.length > 0;
    const accountLikedChanged = updateAccountLikedSongIds(
      auth.account,
      likeKey,
      false,
      legacyKeys
    );

    if (likesListChanged || accountLikedChanged) {
      if (nextLikes.length > 0) {
        db.songLikes[likeKey] = nextLikes;
      } else {
        delete db.songLikes[likeKey];
      }
      persistAndSyncSongLikeChange({
        db,
        account: auth.account,
        isAdmin: auth.isAdmin,
        firebaseUid: auth.firebaseClaims?.uid,
        firebaseIdToken: auth.firebaseIdToken,
        likeKey,
        nextLikes,
        clearedLegacyKeys,
      });
    }

    res.json({
      collectionId,
      trackId,
      songId: likeKey,
      catalogSongId: likeKey,
      liked: false,
      likesCount: nextLikes.length,
    });
  });

  app.put('/api/songs/:id/like', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const ipHash = getClientIpHash(req);
    const rate = checkRateLimit(`song-like:${ipHash}`, 120, 5 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Забагато дій за короткий час. Зачекайте трохи.' });
      return;
    }

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const auth = await authenticateGuestRequest(req, db);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const accountExists = (db.guestAccounts || []).some(
      (acc) => acc && acc.uid === auth.account.uid && !acc.blocked
    );
    if (!accountExists) {
      res.status(401).json({ error: 'Профіль гостя не знайдено або заблоковано.' });
      return;
    }

    const songId = String(req.params.id || '').trim();
    if (!isValidSongIdParam(songId)) {
      res.status(400).json({ error: 'Некоректний ідентифікатор пісні.' });
      return;
    }

    const resolved = findSongOrCollectionTrackById(db, songId);
    if (!resolved) {
      res.status(404).json({ error: 'Пісню не знайдено.' });
      return;
    }

    if (!db.songLikes || typeof db.songLikes !== 'object' || Array.isArray(db.songLikes)) {
      db.songLikes = {};
    }

    const { likeKey, legacyKeys } = resolved;
    const targetItem = resolved.kind === 'catalog' ? resolved.song : resolved.track;
    const currentLikes = getCombinedLikeUidsForKeys(db, [likeKey, ...legacyKeys]);
    const clearedLegacyKeys: string[] = [];
    for (const lKey of legacyKeys) {
      if (Array.isArray(db.songLikes[lKey])) {
        delete db.songLikes[lKey];
        clearedLegacyKeys.push(lKey);
      }
    }

    const alreadyLiked = currentLikes.includes(auth.account.uid);
    if (!alreadyLiked) {
      if (currentLikes.length >= MAX_LIKES_PER_SONG) {
        res.status(400).json({ error: 'Досягнуто максимум вподобань для цієї пісні.' });
        return;
      }
      currentLikes.push(auth.account.uid);
      db.songLikes[likeKey] = currentLikes;
      updateAccountLikedSongIds(auth.account, likeKey, true, legacyKeys);
      persistAndSyncSongLikeChange({
        db,
        account: auth.account,
        isAdmin: auth.isAdmin,
        firebaseUid: auth.firebaseClaims?.uid,
        firebaseIdToken: auth.firebaseIdToken,
        likeKey,
        nextLikes: currentLikes,
        clearedLegacyKeys,
      });
      const actorName = auth.account.displayName || 'Слухач';
      appendSystemNewsMessage(db, {
        systemKind: 'user_like',
        dedupeKey: `like:${auth.account.uid}:song:${likeKey}`,
        dedupeWindowMs: 10 * 60 * 1000,
        text: `${actorName} вподобав(ла) пісню «${targetItem.title}» — ${targetItem.artist}`,
        attachment: {
          type: 'song',
          id: likeKey,
          title: targetItem.title.slice(0, 160),
          subtitle: targetItem.artist.slice(0, 100),
          soundcloudUrl: targetItem.soundcloudUrl,
          embedTargetUrl: targetItem.embedTargetUrl || targetItem.soundcloudUrl,
          ...(targetItem.artworkUrl ? { artworkUrl: targetItem.artworkUrl } : {}),
          ...(resolved.kind === 'collection_track' ? { collectionId: resolved.collectionId } : {}),
        },
      });
    } else {
      const listChanged =
        db.songLikes[likeKey]?.length !== currentLikes.length || clearedLegacyKeys.length > 0;
      if (listChanged) {
        db.songLikes[likeKey] = currentLikes;
      }
      const accountLikedChanged = updateAccountLikedSongIds(
        auth.account,
        likeKey,
        true,
        legacyKeys
      );
      if (listChanged || accountLikedChanged) {
        persistAndSyncSongLikeChange({
          db,
          account: auth.account,
          isAdmin: auth.isAdmin,
          firebaseUid: auth.firebaseClaims?.uid,
          firebaseIdToken: auth.firebaseIdToken,
          likeKey,
          nextLikes: currentLikes,
          clearedLegacyKeys,
        });
      }
    }

    res.json({
      songId: likeKey,
      liked: true,
      likesCount: currentLikes.length,
    });
  });

  app.delete('/api/songs/:id/like', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const ipHash = getClientIpHash(req);
    const rate = checkRateLimit(`song-like:${ipHash}`, 120, 5 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Забагато дій за короткий час. Зачекайте трохи.' });
      return;
    }

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const auth = await authenticateGuestRequest(req, db);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const accountExists = (db.guestAccounts || []).some(
      (acc) => acc && acc.uid === auth.account.uid && !acc.blocked
    );
    if (!accountExists) {
      res.status(401).json({ error: 'Профіль гостя не знайдено або заблоковано.' });
      return;
    }

    const songId = String(req.params.id || '').trim();
    if (!isValidSongIdParam(songId)) {
      res.status(400).json({ error: 'Некоректний ідентифікатор пісні.' });
      return;
    }

    const resolved = findSongOrCollectionTrackById(db, songId);
    if (!resolved) {
      res.status(404).json({ error: 'Пісню не знайдено.' });
      return;
    }

    if (!db.songLikes || typeof db.songLikes !== 'object' || Array.isArray(db.songLikes)) {
      db.songLikes = {};
    }

    const { likeKey, legacyKeys } = resolved;
    const currentLikes = getCombinedLikeUidsForKeys(db, [likeKey, ...legacyKeys]);
    const clearedLegacyKeys: string[] = [];
    for (const lKey of legacyKeys) {
      if (Array.isArray(db.songLikes[lKey])) {
        delete db.songLikes[lKey];
        clearedLegacyKeys.push(lKey);
      }
    }

    const nextLikes = currentLikes.filter((uid) => uid !== auth.account.uid);
    const likesListChanged =
      nextLikes.length !== currentLikes.length || clearedLegacyKeys.length > 0;
    const accountLikedChanged = updateAccountLikedSongIds(
      auth.account,
      likeKey,
      false,
      legacyKeys
    );

    if (likesListChanged || accountLikedChanged) {
      if (nextLikes.length > 0) {
        db.songLikes[likeKey] = nextLikes;
      } else {
        delete db.songLikes[likeKey];
      }
      persistAndSyncSongLikeChange({
        db,
        account: auth.account,
        isAdmin: auth.isAdmin,
        firebaseUid: auth.firebaseClaims?.uid,
        firebaseIdToken: auth.firebaseIdToken,
        likeKey,
        nextLikes,
        clearedLegacyKeys,
      });
    }

    res.json({
      songId: likeKey,
      liked: false,
      likesCount: nextLikes.length,
    });
  });
}

export function registerAuthorSongsRoutes(app: express.Express): void {
  app.post('/api/author/songs/resolve', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const body = (req.body || {}) as { url?: unknown };
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ error: 'Вставте посилання на трек або плейлист SoundCloud.' });
      return;
    }

    const normalized = normalizeSoundCloudInputUrl(rawUrl);
    if (!normalized) {
      res.status(400).json({
        error:
          'Дозволені лише коректні посилання SoundCloud (наприклад, https://soundcloud.com/artist/track або /sets/playlist).',
      });
      return;
    }

    const canonicalUrl = await resolveSoundCloudShortUrl(normalized);
    if (!normalizeSoundCloudInputUrl(canonicalUrl)) {
      res.status(400).json({
        error: 'Коротке посилання не веде на дійсну сторінку SoundCloud.',
      });
      return;
    }

    if (isSoundCloudPlaylistUrl(canonicalUrl)) {
      const playlistRes = await resolveSoundCloudPlaylistTracks(canonicalUrl, MAX_SONGS_PER_BATCH);
      if (!playlistRes.ok) {
        res.status(400).json({ error: playlistRes.error });
        return;
      }
      const tracks: ResolvedSongTrack[] = playlistRes.tracks.map((t) => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        soundcloudUrl: t.soundcloudUrl,
        embedTargetUrl: t.embedTargetUrl || t.soundcloudUrl,
        ...(t.artworkUrl ? { artworkUrl: t.artworkUrl } : {}),
        addedAt: t.addedAt,
      }));
      const responsePayload: SongsResolveResponse = {
        kind: 'playlist',
        playlistTitle: playlistRes.playlistTitle,
        soundcloudUrl: playlistRes.soundcloudUrl,
        totalFound: playlistRes.totalFound,
        tracks,
      };
      res.json(responsePayload);
      return;
    }

    const trackRes = await resolveSoundCloudTrackMetadata(canonicalUrl);
    if (!trackRes.ok) {
      res.status(400).json({ error: trackRes.error });
      return;
    }

    const track: ResolvedSongTrack = {
      id: trackRes.track.id,
      title: trackRes.track.title,
      artist: trackRes.track.artist,
      soundcloudUrl: trackRes.track.soundcloudUrl,
      embedTargetUrl: trackRes.track.embedTargetUrl || trackRes.track.soundcloudUrl,
      ...(trackRes.track.artworkUrl ? { artworkUrl: trackRes.track.artworkUrl } : {}),
      addedAt: trackRes.track.addedAt,
    };

    const responsePayload: SongsResolveResponse = {
      kind: 'track',
      soundcloudUrl: track.soundcloudUrl,
      totalFound: 1,
      tracks: [track],
    };
    res.json(responsePayload);
  });

  app.post('/api/author/songs', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const db = ensureDatabase();
    if (!Array.isArray(db.songs)) db.songs = [];
    if (!db.songLikes || typeof db.songLikes !== 'object') db.songLikes = {};

    const body = (req.body || {}) as {
      urls?: unknown;
      tracks?: unknown;
    };

    const candidates: Array<{
      soundcloudUrl: string;
      embedTargetUrl?: string;
      title?: string;
      artist?: string;
      artworkUrl?: string;
      needsMetadataResolve: boolean;
    }> = [];

    if (Array.isArray(body.urls)) {
      for (const rawItem of body.urls.slice(0, MAX_SONGS_PER_BATCH)) {
        if (typeof rawItem !== 'string' || !rawItem.trim()) {
          res.status(400).json({ error: 'У списку посилань знайдено некоректний запис.' });
          return;
        }
        const normalized = normalizeSoundCloudInputUrl(rawItem.trim());
        if (!normalized) {
          res.status(400).json({
            error: 'Дозволені лише коректні посилання SoundCloud (наприклад, https://soundcloud.com/artist/track).',
          });
          return;
        }
        const canonical = await resolveSoundCloudShortUrl(normalized);
        if (!normalizeSoundCloudInputUrl(canonical)) {
          res.status(400).json({ error: 'Посилання не веде на дійсний домен SoundCloud.' });
          return;
        }
        if (isSoundCloudPlaylistUrl(canonical)) {
          const playlistRes = await resolveSoundCloudPlaylistTracks(
            canonical,
            Math.max(1, MAX_SONGS_PER_BATCH - candidates.length)
          );
          if (!playlistRes.ok) {
            res.status(400).json({ error: playlistRes.error });
            return;
          }
          for (const pt of playlistRes.tracks) {
            if (candidates.length >= MAX_SONGS_PER_BATCH) break;
            candidates.push({
              soundcloudUrl: pt.soundcloudUrl,
              embedTargetUrl: pt.embedTargetUrl || pt.soundcloudUrl,
              title: pt.title,
              artist: pt.artist,
              artworkUrl: pt.artworkUrl,
              needsMetadataResolve: false,
            });
          }
        } else {
          candidates.push({
            soundcloudUrl: canonical,
            needsMetadataResolve: true,
          });
        }
      }
    }

    if (Array.isArray(body.tracks)) {
      for (const rawTrack of body.tracks.slice(0, MAX_SONGS_PER_BATCH - candidates.length)) {
        if (!rawTrack || typeof rawTrack !== 'object') {
          res.status(400).json({ error: 'Некоректні дані треку.' });
          return;
        }
        const t = rawTrack as {
          soundcloudUrl?: unknown;
          url?: unknown;
          embedTargetUrl?: unknown;
          title?: unknown;
          artist?: unknown;
          artworkUrl?: unknown;
        };
        const rawUrl =
          typeof t.soundcloudUrl === 'string' && t.soundcloudUrl.trim()
            ? t.soundcloudUrl.trim()
            : typeof t.url === 'string' && t.url.trim()
              ? t.url.trim()
              : '';
        const normalized = normalizeSoundCloudInputUrl(rawUrl);
        if (!normalized) {
          res.status(400).json({
            error: 'Кожен трек повинен мати дійсне посилання SoundCloud.',
          });
          return;
        }
        const canonical = await resolveSoundCloudShortUrl(normalized);
        if (!normalizeSoundCloudInputUrl(canonical) || isSoundCloudPlaylistUrl(canonical)) {
          res.status(400).json({
            error: 'Некоректне посилання треку SoundCloud.',
          });
          return;
        }

        const validatedEmbed = validateSoundCloudEmbedTargetUrl(t.embedTargetUrl, canonical);
        if (!validatedEmbed) {
          res.status(400).json({
            error: 'Некоректне посилання вбудованого плеєра SoundCloud.',
          });
          return;
        }

        const cleanTitle =
          typeof t.title === 'string' ? stripControlChars(t.title).slice(0, 200) : '';
        const cleanArtist =
          typeof t.artist === 'string' ? stripControlChars(t.artist).slice(0, 140) : '';
        const safeArtwork = sanitizeSongArtworkUrl(t.artworkUrl);

        candidates.push({
          soundcloudUrl: canonical,
          embedTargetUrl: validatedEmbed,
          title: cleanTitle || undefined,
          artist: cleanArtist || undefined,
          artworkUrl: safeArtwork,
          needsMetadataResolve: !cleanTitle || !cleanArtist,
        });
      }
    }

    if (candidates.length === 0) {
      res.status(400).json({ error: 'Передайте хоча б одне посилання або трек SoundCloud.' });
      return;
    }

    // Resolve metadata on server for URL-only or incomplete entries
    const toResolve = candidates.filter((c) => c.needsMetadataResolve);
    for (let i = 0; i < toResolve.length; i += 6) {
      const batch = toResolve.slice(i, i + 6);
      await Promise.all(
        batch.map(async (entry) => {
          const resolved = await resolveSoundCloudTrackMetadata(entry.soundcloudUrl);
          if (resolved.ok) {
            entry.soundcloudUrl = resolved.track.soundcloudUrl;
            entry.embedTargetUrl =
              entry.embedTargetUrl ||
              validateSoundCloudEmbedTargetUrl(
                resolved.track.embedTargetUrl,
                resolved.track.soundcloudUrl
              ) ||
              resolved.track.soundcloudUrl;
            if (!entry.title) entry.title = resolved.track.title;
            if (!entry.artist) entry.artist = resolved.track.artist;
            if (!entry.artworkUrl) {
              entry.artworkUrl = sanitizeSongArtworkUrl(resolved.track.artworkUrl);
            }
          } else {
            const fallback = deriveSoundCloudFallbackMeta(entry.soundcloudUrl);
            if (!entry.title) entry.title = fallback.title;
            if (!entry.artist) entry.artist = fallback.artist;
            if (!entry.embedTargetUrl) entry.embedTargetUrl = entry.soundcloudUrl;
          }
        })
      );
    }

    const existingKeys = new Set<string>(
      db.songs.map((s) => canonicalizeSongDedupeKey(s.soundcloudUrl))
    );

    const addedSongsRaw: RawSong[] = [];
    let skippedDuplicates = 0;
    const nowBase = Date.now();

    for (let idx = 0; idx < candidates.length; idx += 1) {
      const candidate = candidates[idx];
      const dedupeKey = canonicalizeSongDedupeKey(candidate.soundcloudUrl);
      if (existingKeys.has(dedupeKey)) {
        skippedDuplicates += 1;
        continue;
      }
      existingKeys.add(dedupeKey);

      const fallback = deriveSoundCloudFallbackMeta(candidate.soundcloudUrl);
      const finalTitle = stripControlChars(candidate.title || fallback.title).slice(0, 200) || fallback.title;
      const finalArtist = stripControlChars(candidate.artist || fallback.artist).slice(0, 140) || fallback.artist;
      const finalEmbed =
        validateSoundCloudEmbedTargetUrl(candidate.embedTargetUrl, candidate.soundcloudUrl) ||
        candidate.soundcloudUrl;
      const finalArtwork = sanitizeSongArtworkUrl(candidate.artworkUrl);

      const songRecord: RawSong = {
        id: `song_${nowBase}_${idx}_${crypto.randomBytes(3).toString('hex')}`,
        title: finalTitle,
        artist: finalArtist,
        soundcloudUrl: candidate.soundcloudUrl,
        embedTargetUrl: finalEmbed,
        ...(finalArtwork ? { artworkUrl: finalArtwork } : {}),
        // Preserve playlist item order newest-first without timestamp ties
        addedAt: new Date(nowBase - idx).toISOString(),
      };
      addedSongsRaw.push(songRecord);
    }

    if (addedSongsRaw.length > 0) {
      const prevSongs = [...db.songs];
      const prevSongLikes = { ...db.songLikes };
      const prevGuestAccounts = (db.guestAccounts || []).map((acc) =>
        acc ? { ...acc, likedSongIds: acc.likedSongIds ? [...acc.likedSongIds] : undefined } : acc
      );
      db.songs = [...addedSongsRaw, ...db.songs];

      // Migrate any pre-existing standalone collection-track likes onto the newly promoted catalog song IDs
      let migratedAccountLikes = false;
      const migratedCtrkKeys: string[] = [];
      for (const addedSong of addedSongsRaw) {
        const legacyCtrkKey = buildCollectionTrackLikeKey(addedSong.soundcloudUrl);
        const legacyUids = getCombinedLikeUidsForKeys(db, [legacyCtrkKey]);
        if (legacyUids.length > 0) {
          db.songLikes[addedSong.id] = legacyUids;
          delete db.songLikes[legacyCtrkKey];
          migratedCtrkKeys.push(legacyCtrkKey);
        }
        for (const acc of db.guestAccounts || []) {
          if (!acc || !Array.isArray(acc.likedSongIds)) continue;
          if (acc.likedSongIds.includes(legacyCtrkKey)) {
            acc.likedSongIds = Array.from(
              new Set(acc.likedSongIds.map((id) => (id === legacyCtrkKey ? addedSong.id : id)))
            ).slice(0, 500);
            acc.songLikesUpdatedAt = new Date().toISOString();
            migratedAccountLikes = true;
          }
        }
      }

      const targetSlices: CloudSyncSlice[] = migratedAccountLikes ? ['songs', 'community'] : ['songs'];
      const fsRes = await persistSongsMutationToFirestore(req, res, db, targetSlices, [
        'siteConfig',
        'songs',
      ]);
      if (!fsRes.ok) {
        db.songs = prevSongs;
        db.songLikes = prevSongLikes;
        db.guestAccounts = prevGuestAccounts;
        res.status(503).json({ error: fsRes.error || 'Не вдалося зберегти пісні у Firestore.' });
        return;
      }

      if (migratedCtrkKeys.length > 0) {
        const likeSyncToken =
          extractBearerToken(req) ||
          getCachedAdminToken()?.token ||
          (await getServerFirestoreAccessToken().catch(() => '')) ||
          '';
        if (likeSyncToken) {
          for (const legacyCtrkKey of migratedCtrkKeys) {
            await syncSingleSongLikesToFirestore(legacyCtrkKey, [], likeSyncToken).catch(() => false);
          }
        }
      }

      bumpSongsResponseVersion();
      saveDatabase(db, {
        flushDelayMs: 0,
        slices: targetSlices,
      });
      const firstSong = addedSongsRaw[0];
      const newsText =
        addedSongsRaw.length === 1
          ? `Додано нову пісню: «${firstSong.title}» — ${firstSong.artist}`
          : `Додано ${addedSongsRaw.length} нових пісень (зокрема «${firstSong.title}» — ${firstSong.artist})`;
      appendSystemNewsMessage(db, {
        systemKind: 'new_song',
        dedupeKey: `new_song:${firstSong.id}`,
        text: newsText,
        ...(addedSongsRaw.length === 1
          ? {
              attachment: {
                type: 'song',
                id: firstSong.id,
                title: firstSong.title.slice(0, 160),
                subtitle: firstSong.artist.slice(0, 100),
                soundcloudUrl: firstSong.soundcloudUrl,
                embedTargetUrl: firstSong.embedTargetUrl || firstSong.soundcloudUrl,
                ...(firstSong.artworkUrl ? { artworkUrl: firstSong.artworkUrl } : {}),
              },
            }
          : {}),
      });
      consumePendingCloudSyncSlices();
    }

    const allEnriched = db.songs
      .map((item) => enrichSongForViewer(item, db))
      .sort((a, b) => compareSongs(a, b, 'new'));
    const addedEnriched = addedSongsRaw.map((item) => enrichSongForViewer(item, db));

    const payload: SongsAddResponse = {
      added: addedSongsRaw.length,
      skippedDuplicates,
      songs: allEnriched,
      addedSongs: addedEnriched,
    };
    res.status(addedSongsRaw.length > 0 ? 201 : 200).json(payload);
  });

  app.put('/api/author/songs/:id', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const songId = String(req.params.id || '').trim();
    if (!isValidSongIdParam(songId)) {
      res.status(400).json({ error: 'Некоректний ідентифікатор пісні.' });
      return;
    }

    const db = ensureDatabase();
    if (!Array.isArray(db.songs)) db.songs = [];
    const index = db.songs.findIndex((s) => s.id === songId);
    if (index === -1) {
      res.status(404).json({ error: 'Пісню не знайдено.' });
      return;
    }

    const body = (req.body || {}) as { title?: unknown; artist?: unknown };
    const nextTitle =
      body.title !== undefined
        ? typeof body.title === 'string'
          ? stripControlChars(body.title).slice(0, 200)
          : ''
        : db.songs[index].title;
    const nextArtist =
      body.artist !== undefined
        ? typeof body.artist === 'string'
          ? stripControlChars(body.artist).slice(0, 140)
          : ''
        : db.songs[index].artist;

    if (!nextTitle || !nextArtist) {
      res.status(400).json({ error: 'Назва пісні та імʼя виконавця не можуть бути порожніми.' });
      return;
    }

    const prevSong = db.songs[index];
    db.songs[index] = {
      ...prevSong,
      title: nextTitle,
      artist: nextArtist,
    };
    const fsRes = await persistSongsMutationToFirestore(req, res, db, ['songs'], ['songs']);
    if (!fsRes.ok) {
      db.songs[index] = prevSong;
      res.status(503).json({ error: fsRes.error || 'Не вдалося оновити пісню у Firestore.' });
      return;
    }

    bumpSongsResponseVersion();
    saveDatabase(db, {
      flushDelayMs: 0,
      slices: ['songs'],
    });
    consumePendingCloudSyncSlices();

    res.json({ song: enrichSongForViewer(db.songs[index], db) });
  });

  app.delete('/api/author/songs/:id', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const songId = String(req.params.id || '').trim();
    if (!isValidSongIdParam(songId)) {
      res.status(400).json({ error: 'Некоректний ідентифікатор пісні.' });
      return;
    }

    const db = ensureDatabase();
    if (!Array.isArray(db.songs)) db.songs = [];
    if (!db.songs.some((s) => s.id === songId)) {
      res.status(404).json({ error: 'Пісню не знайдено.' });
      return;
    }

    const prevSongs = [...db.songs];
    const prevSongLikes = db.songLikes && typeof db.songLikes === 'object' ? { ...db.songLikes } : {};
    const prevDeletedSongIds = [...(db.deletedSongIds || [])];

    db.songs = db.songs.filter((s) => s.id !== songId);
    if (db.songLikes && typeof db.songLikes === 'object') {
      delete db.songLikes[songId];
    }
    recordDeletedEntityId(db, 'song', songId);

    const fsRes = await persistSongsMutationToFirestore(req, res, db, ['songs', 'meta'], [
      'siteConfig',
      'songs',
    ]);
    if (!fsRes.ok) {
      db.songs = prevSongs;
      db.songLikes = prevSongLikes;
      db.deletedSongIds = prevDeletedSongIds;
      res.status(503).json({ error: fsRes.error || 'Не вдалося видалити пісню у Firestore.' });
      return;
    }

    bumpSongsResponseVersion();
    saveDatabase(db, {
      flushDelayMs: 0,
      slices: ['songs', 'meta'],
    });
    consumePendingCloudSyncSlices();

    res.json({ deletedId: songId });
  });

  const normalizeCollectionTracksPayload = async (body: {
    urls?: unknown;
    tracks?: unknown;
  }): Promise<{ ok: true; tracks: RawSong[] } | { ok: false; error: string }> => {
    const candidates: Array<{
      soundcloudUrl: string;
      embedTargetUrl?: string;
      title?: string;
      artist?: string;
      artworkUrl?: string;
      needsMetadataResolve: boolean;
    }> = [];

    if (Array.isArray(body.urls)) {
      for (const rawItem of body.urls.slice(0, MAX_SONGS_PER_COLLECTION)) {
        if (typeof rawItem !== 'string' || !rawItem.trim()) {
          return { ok: false, error: 'У списку посилань знайдено некоректний запис.' };
        }
        const normalized = normalizeSoundCloudInputUrl(rawItem.trim());
        if (!normalized) {
          return {
            ok: false,
            error:
              'Дозволені лише коректні посилання SoundCloud (наприклад, https://soundcloud.com/artist/track).',
          };
        }
        const canonical = await resolveSoundCloudShortUrl(normalized);
        if (!normalizeSoundCloudInputUrl(canonical)) {
          return { ok: false, error: 'Посилання не веде на дійсний домен SoundCloud.' };
        }
        if (isSoundCloudPlaylistUrl(canonical)) {
          const playlistRes = await resolveSoundCloudPlaylistTracks(
            canonical,
            Math.max(1, MAX_SONGS_PER_COLLECTION - candidates.length)
          );
          if (!playlistRes.ok) {
            return { ok: false, error: playlistRes.error };
          }
          for (const pt of playlistRes.tracks) {
            if (candidates.length >= MAX_SONGS_PER_COLLECTION) break;
            candidates.push({
              soundcloudUrl: pt.soundcloudUrl,
              embedTargetUrl: pt.embedTargetUrl || pt.soundcloudUrl,
              title: pt.title,
              artist: pt.artist,
              artworkUrl: pt.artworkUrl,
              needsMetadataResolve: false,
            });
          }
        } else {
          candidates.push({
            soundcloudUrl: canonical,
            needsMetadataResolve: true,
          });
        }
      }
    }

    if (Array.isArray(body.tracks)) {
      for (const rawTrack of body.tracks.slice(0, MAX_SONGS_PER_COLLECTION - candidates.length)) {
        if (!rawTrack || typeof rawTrack !== 'object') {
          return { ok: false, error: 'Некоректні дані треку.' };
        }
        const t = rawTrack as {
          soundcloudUrl?: unknown;
          url?: unknown;
          embedTargetUrl?: unknown;
          title?: unknown;
          artist?: unknown;
          artworkUrl?: unknown;
        };
        const rawUrl =
          typeof t.soundcloudUrl === 'string' && t.soundcloudUrl.trim()
            ? t.soundcloudUrl.trim()
            : typeof t.url === 'string' && t.url.trim()
              ? t.url.trim()
              : '';
        const normalized = normalizeSoundCloudInputUrl(rawUrl);
        if (!normalized) {
          return { ok: false, error: 'Кожен трек повинен мати дійсне посилання SoundCloud.' };
        }
        const canonical = await resolveSoundCloudShortUrl(normalized);
        if (!normalizeSoundCloudInputUrl(canonical) || isSoundCloudPlaylistUrl(canonical)) {
          return { ok: false, error: 'Некоректне посилання треку SoundCloud.' };
        }
        const validatedEmbed = validateSoundCloudEmbedTargetUrl(t.embedTargetUrl, canonical);
        if (!validatedEmbed) {
          return { ok: false, error: 'Некоректне посилання вбудованого плеєра SoundCloud.' };
        }

        const cleanTitle =
          typeof t.title === 'string' ? stripControlChars(t.title).slice(0, 200) : '';
        const cleanArtist =
          typeof t.artist === 'string' ? stripControlChars(t.artist).slice(0, 140) : '';
        const safeArtwork = sanitizeSongArtworkUrl(t.artworkUrl);

        candidates.push({
          soundcloudUrl: canonical,
          embedTargetUrl: validatedEmbed,
          title: cleanTitle || undefined,
          artist: cleanArtist || undefined,
          artworkUrl: safeArtwork,
          needsMetadataResolve: !cleanTitle || !cleanArtist,
        });
      }
    }

    const toResolve = candidates.filter((c) => c.needsMetadataResolve);
    for (let i = 0; i < toResolve.length; i += 6) {
      const batch = toResolve.slice(i, i + 6);
      await Promise.all(
        batch.map(async (entry) => {
          const resolved = await resolveSoundCloudTrackMetadata(entry.soundcloudUrl);
          if (resolved.ok) {
            entry.soundcloudUrl = resolved.track.soundcloudUrl;
            entry.embedTargetUrl =
              entry.embedTargetUrl ||
              validateSoundCloudEmbedTargetUrl(
                resolved.track.embedTargetUrl,
                resolved.track.soundcloudUrl
              ) ||
              resolved.track.soundcloudUrl;
            if (!entry.title) entry.title = resolved.track.title;
            if (!entry.artist) entry.artist = resolved.track.artist;
            if (!entry.artworkUrl) {
              entry.artworkUrl = sanitizeSongArtworkUrl(resolved.track.artworkUrl);
            }
          } else {
            const fallback = deriveSoundCloudFallbackMeta(entry.soundcloudUrl);
            if (!entry.title) entry.title = fallback.title;
            if (!entry.artist) entry.artist = fallback.artist;
            if (!entry.embedTargetUrl) entry.embedTargetUrl = entry.soundcloudUrl;
          }
        })
      );
    }

    const seenKeys = new Set<string>();
    const tracks: RawSong[] = [];
    const nowBase = Date.now();
    for (let idx = 0; idx < candidates.length; idx += 1) {
      const candidate = candidates[idx];
      const dedupeKey = canonicalizeSongDedupeKey(candidate.soundcloudUrl);
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const fallback = deriveSoundCloudFallbackMeta(candidate.soundcloudUrl);
      const finalTitle =
        stripControlChars(candidate.title || fallback.title).slice(0, 200) || fallback.title;
      const finalArtist =
        stripControlChars(candidate.artist || fallback.artist).slice(0, 140) || fallback.artist;
      const finalEmbed =
        validateSoundCloudEmbedTargetUrl(candidate.embedTargetUrl, candidate.soundcloudUrl) ||
        candidate.soundcloudUrl;
      const finalArtwork = sanitizeSongArtworkUrl(candidate.artworkUrl);

      tracks.push({
        id: `coltrack_${nowBase}_${idx}_${crypto.randomBytes(3).toString('hex')}`,
        title: finalTitle,
        artist: finalArtist,
        soundcloudUrl: candidate.soundcloudUrl,
        embedTargetUrl: finalEmbed,
        ...(finalArtwork ? { artworkUrl: finalArtwork } : {}),
        addedAt: new Date(nowBase - idx).toISOString(),
      });
    }

    return { ok: true, tracks };
  };

  app.post('/api/author/song-collections', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const body = (req.body || {}) as {
      title?: unknown;
      text?: unknown;
      photos?: unknown;
      urls?: unknown;
      tracks?: unknown;
    };

    const cleanTitle =
      typeof body.title === 'string' ? stripControlChars(body.title).slice(0, 160) : '';
    const cleanText = sanitizeCollectionText(body.text);

    const rawPhotos = Array.isArray(body.photos) ? body.photos : [];
    const cleanPhotos: string[] = [];
    const seenPhotos = new Set<string>();
    for (const rawPhoto of rawPhotos.slice(0, MAX_PHOTOS_PER_COLLECTION)) {
      const safe = sanitizeCollectionPhotoUrl(rawPhoto);
      if (!safe) {
        res.status(400).json({ error: 'Одне з фото має некоректне посилання.' });
        return;
      }
      if (!seenPhotos.has(safe)) {
        seenPhotos.add(safe);
        cleanPhotos.push(safe);
      }
    }

    const tracksRes = await normalizeCollectionTracksPayload(body);
    if (!tracksRes.ok) {
      res.status(400).json({ error: tracksRes.error });
      return;
    }

    if (!cleanText && cleanPhotos.length === 0 && tracksRes.tracks.length === 0) {
      res.status(400).json({ error: 'Додайте пісні SoundCloud, текст або фото до підбірки.' });
      return;
    }

    const db = ensureDatabase();
    if (!Array.isArray(db.songCollections)) db.songCollections = [];

    const nowIso = new Date().toISOString();
    const record: RawSongCollection = {
      id: `scol_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      ...(cleanTitle ? { title: cleanTitle } : {}),
      text: cleanText,
      photos: cleanPhotos,
      tracks: tracksRes.tracks,
      createdAt: nowIso,
    };

    const prevCollections = [...db.songCollections];
    db.songCollections = [record, ...db.songCollections];

    const fsRes = await persistSongsMutationToFirestore(req, res, db, ['songs'], [
      'siteConfig',
      'songCollections',
    ]);
    if (!fsRes.ok) {
      db.songCollections = prevCollections;
      res.status(503).json({ error: fsRes.error || 'Не вдалося зберегти підбірку у Firestore.' });
      return;
    }

    bumpSongsResponseVersion();
    saveDatabase(db, {
      flushDelayMs: 0,
      slices: ['songs'],
    });

    const formatTrackCountUk = (count: number): string => {
      const mod100 = count % 100;
      const mod10 = count % 10;
      if (mod100 >= 11 && mod100 <= 14) return `${count} пісень`;
      if (mod10 === 1) return `${count} пісня`;
      if (mod10 >= 2 && mod10 <= 4) return `${count} пісні`;
      return `${count} пісень`;
    };
    const collectionArtwork = record.photos[0] || record.tracks[0]?.artworkUrl;
    appendSystemNewsMessage(db, {
      systemKind: 'new_song_collection',
      dedupeKey: `new_song_collection:${record.id}`,
      text: record.title
        ? `Додано нову підбірку: «${record.title}»`
        : 'Додано нову підбірку пісень',
      attachment: {
        type: 'song_collection',
        id: record.id,
        title: (record.title || 'Підбірка пісень').slice(0, 160),
        subtitle: (
          record.tracks.length > 0
            ? `Підбірка · ${formatTrackCountUk(record.tracks.length)}`
            : 'Підбірка пісень'
        ).slice(0, 100),
        ...(collectionArtwork ? { artworkUrl: collectionArtwork } : {}),
      },
    });
    consumePendingCloudSyncSlices();

    res.status(201).json({
      collection: enrichSongCollectionForViewer(record, db),
      collections: getAllEnrichedCollections(db),
    });
  });

  app.put('/api/author/song-collections/:id', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const collectionId = String(req.params.id || '').trim();
    if (!isValidSongIdParam(collectionId)) {
      res.status(400).json({ error: 'Некоректний ідентифікатор підбірки.' });
      return;
    }

    const db = ensureDatabase();
    if (!Array.isArray(db.songCollections)) db.songCollections = [];
    const index = db.songCollections.findIndex((c) => c.id === collectionId);
    if (index === -1) {
      res.status(404).json({ error: 'Підбірку не знайдено.' });
      return;
    }

    const existing = db.songCollections[index];
    const body = (req.body || {}) as {
      title?: unknown;
      text?: unknown;
      photos?: unknown;
      urls?: unknown;
      tracks?: unknown;
    };

    const nextTitle =
      body.title !== undefined
        ? typeof body.title === 'string'
          ? stripControlChars(body.title).slice(0, 160)
          : ''
        : existing.title || '';
    const nextText =
      body.text !== undefined ? sanitizeCollectionText(body.text) : existing.text;

    let nextPhotos = existing.photos || [];
    if (body.photos !== undefined) {
      const rawPhotos = Array.isArray(body.photos) ? body.photos : [];
      const parsedPhotos: string[] = [];
      const seen = new Set<string>();
      for (const rawPhoto of rawPhotos.slice(0, MAX_PHOTOS_PER_COLLECTION)) {
        const safe = sanitizeCollectionPhotoUrl(rawPhoto);
        if (!safe) {
          res.status(400).json({ error: 'Одне з фото має некоректне посилання.' });
          return;
        }
        if (!seen.has(safe)) {
          seen.add(safe);
          parsedPhotos.push(safe);
        }
      }
      nextPhotos = parsedPhotos;
    }

    let nextTracks = existing.tracks || [];
    if (body.tracks !== undefined || body.urls !== undefined) {
      const tracksRes = await normalizeCollectionTracksPayload(body);
      if (!tracksRes.ok) {
        res.status(400).json({ error: tracksRes.error });
        return;
      }
      nextTracks = tracksRes.tracks;
    }

    if (!nextText && nextPhotos.length === 0 && nextTracks.length === 0) {
      res.status(400).json({ error: 'Підбірка повинна містити пісні SoundCloud, текст або фото.' });
      return;
    }

    const updated: RawSongCollection = {
      ...existing,
      ...(nextTitle ? { title: nextTitle } : {}),
      text: nextText,
      photos: nextPhotos,
      tracks: nextTracks,
      updatedAt: new Date().toISOString(),
    };
    if (!nextTitle) {
      delete updated.title;
    }

    const prevCollection = db.songCollections[index];
    db.songCollections[index] = updated;
    const fsRes = await persistSongsMutationToFirestore(req, res, db, ['songs'], [
      'songCollections',
    ]);
    if (!fsRes.ok) {
      db.songCollections[index] = prevCollection;
      res.status(503).json({ error: fsRes.error || 'Не вдалося оновити підбірку у Firestore.' });
      return;
    }

    bumpSongsResponseVersion();
    saveDatabase(db, {
      flushDelayMs: 0,
      slices: ['songs'],
    });
    consumePendingCloudSyncSlices();

    res.json({
      collection: enrichSongCollectionForViewer(updated, db),
      collections: getAllEnrichedCollections(db),
    });
  });

  app.delete('/api/author/song-collections/:id', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const collectionId = String(req.params.id || '').trim();
    if (!isValidSongIdParam(collectionId)) {
      res.status(400).json({ error: 'Некоректний ідентифікатор підбірки.' });
      return;
    }

    const db = ensureDatabase();
    if (!Array.isArray(db.songCollections)) db.songCollections = [];
    if (!db.songCollections.some((c) => c.id === collectionId)) {
      res.status(404).json({ error: 'Підбірку не знайдено.' });
      return;
    }

    const prevCollections = [...db.songCollections];
    const prevDeletedCollectionIds = [...(db.deletedSongCollectionIds || [])];
    db.songCollections = db.songCollections.filter((c) => c.id !== collectionId);
    recordDeletedEntityId(db, 'songCollection', collectionId);

    const fsRes = await persistSongsMutationToFirestore(req, res, db, ['songs', 'meta'], [
      'siteConfig',
      'songCollections',
    ]);
    if (!fsRes.ok) {
      db.songCollections = prevCollections;
      db.deletedSongCollectionIds = prevDeletedCollectionIds;
      res.status(503).json({ error: fsRes.error || 'Не вдалося видалити підбірку у Firestore.' });
      return;
    }

    bumpSongsResponseVersion();
    saveDatabase(db, {
      flushDelayMs: 0,
      slices: ['songs', 'meta'],
    });
    consumePendingCloudSyncSlices();

    res.json({
      deletedId: collectionId,
      collections: getAllEnrichedCollections(db),
    });
  });

  app.get('/api/author/song-submissions', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const adminToken =
      extractBearerToken(req) ||
      getCachedAdminToken()?.token ||
      (await getServerFirestoreAccessToken().catch(() => '')) ||
      '';
    if (!isPostgresActiveRuntime() && adminToken) {
      const hydrated = await hydrateAdminSongSubmissionsFromFirestore(db, adminToken).catch(
        () => false
      );
      if (hydrated) {
        saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 3500, slices: ['songs'] });
      }
    }
    const submissions = [...(db.songSubmissions || [])]
      .filter((s): s is SongSubmissionRecord => Boolean(s && s.id))
      .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
      .map(toPublicSongSubmission);
    res.json({ submissions });
  });

  app.post('/api/author/song-submissions/:id/approve', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const subId = String(req.params.id || '').trim();
    if (!isValidSongIdParam(subId)) {
      res.status(400).json({ error: 'Некоректний ідентифікатор пропозиції.' });
      return;
    }

    const db = ensureDatabase();
    if (!Array.isArray(db.songSubmissions)) db.songSubmissions = [];
    if (!Array.isArray(db.songs)) db.songs = [];
    if (!db.songLikes || typeof db.songLikes !== 'object') db.songLikes = {};

    const idx = db.songSubmissions.findIndex((s) => s && s.id === subId);
    if (idx === -1) {
      res.status(404).json({ error: 'Пропозицію пісні не знайдено.' });
      return;
    }

    const sub = db.songSubmissions[idx];
    const body = (req.body || {}) as {
      moderationNote?: unknown;
      title?: unknown;
      artist?: unknown;
    };

    const cleanNote =
      typeof body.moderationNote === 'string' && body.moderationNote.trim()
        ? stripControlChars(body.moderationNote).slice(0, 500)
        : undefined;
    const overrideTitle =
      typeof body.title === 'string' && stripControlChars(body.title).trim()
        ? stripControlChars(body.title).slice(0, 200)
        : sub.title;
    const overrideArtist =
      typeof body.artist === 'string' && stripControlChars(body.artist).trim()
        ? stripControlChars(body.artist).slice(0, 140)
        : sub.artist;

    const dedupeKey = canonicalizeSongDedupeKey(sub.soundcloudUrl);
    let targetSong = db.songs.find(
      (s) => s?.id && s?.soundcloudUrl && canonicalizeSongDedupeKey(s.soundcloudUrl) === dedupeKey
    );

    const prevSongs = [...db.songs];
    const prevSubmissions = [...db.songSubmissions];
    const prevSongLikes = { ...db.songLikes };
    const prevGuestAccounts = (db.guestAccounts || []).map((acc) =>
      acc ? { ...acc, likedSongIds: acc.likedSongIds ? [...acc.likedSongIds] : undefined } : acc
    );

    const nowIso = new Date().toISOString();
    let migratedAccountLikes = false;
    let promotedNewSong = false;
    let migratedCtrkKey = '';

    if (!targetSong) {
      const safeArtwork = sanitizeSongArtworkUrl(sub.artworkUrl);
      const validatedEmbed =
        validateSoundCloudEmbedTargetUrl(sub.embedTargetUrl, sub.soundcloudUrl) ||
        sub.soundcloudUrl;
      targetSong = {
        id: `song_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        title: overrideTitle,
        artist: overrideArtist,
        soundcloudUrl: sub.soundcloudUrl,
        embedTargetUrl: validatedEmbed,
        ...(safeArtwork ? { artworkUrl: safeArtwork } : {}),
        addedAt: nowIso,
      };
      db.songs = [targetSong, ...db.songs];
      promotedNewSong = true;

      const legacyCtrkKey = buildCollectionTrackLikeKey(targetSong.soundcloudUrl);
      const legacyUids = getCombinedLikeUidsForKeys(db, [legacyCtrkKey]);
      if (legacyUids.length > 0) {
        db.songLikes[targetSong.id] = legacyUids;
        delete db.songLikes[legacyCtrkKey];
        migratedCtrkKey = legacyCtrkKey;
      }
      for (const acc of db.guestAccounts || []) {
        if (!acc || !Array.isArray(acc.likedSongIds)) continue;
        if (acc.likedSongIds.includes(legacyCtrkKey)) {
          acc.likedSongIds = Array.from(
            new Set(acc.likedSongIds.map((id) => (id === legacyCtrkKey ? targetSong!.id : id)))
          ).slice(0, 500);
          acc.songLikesUpdatedAt = nowIso;
          migratedAccountLikes = true;
        }
      }
    }

    const updatedSub: SongSubmissionRecord = {
      ...sub,
      title: overrideTitle,
      artist: overrideArtist,
      status: 'approved',
      publishedSongId: targetSong.id,
      updatedAt: nowIso,
      userNotifiedAt: nowIso,
      readByAuthorUser: false,
      ...(cleanNote ? { moderationNote: cleanNote } : {}),
    };
    if (!cleanNote) {
      delete updatedSub.moderationNote;
    }
    db.songSubmissions[idx] = updatedSub;

    const targetSlices: CloudSyncSlice[] = migratedAccountLikes ? ['songs', 'community'] : ['songs'];
    const requiredGroups = promotedNewSong
      ? ['siteConfig', 'songs', 'songSubmissions']
      : ['songSubmissions'];
    const fsRes = await persistSongsMutationToFirestore(req, res, db, targetSlices, requiredGroups);
    if (!fsRes.ok) {
      db.songs = prevSongs;
      db.songSubmissions = prevSubmissions;
      db.songLikes = prevSongLikes;
      db.guestAccounts = prevGuestAccounts;
      res.status(503).json({
        error: fsRes.error || 'Не вдалося підтвердити схвалення пісні у Firestore.',
      });
      return;
    }

    if (migratedCtrkKey) {
      const likeSyncToken =
        extractBearerToken(req) ||
        getCachedAdminToken()?.token ||
        (await getServerFirestoreAccessToken().catch(() => '')) ||
        '';
      if (likeSyncToken) {
        await syncSingleSongLikesToFirestore(migratedCtrkKey, [], likeSyncToken).catch(() => false);
      }
    }

    if (promotedNewSong) {
      bumpSongsResponseVersion();
    }
    saveDatabase(db, {
      flushDelayMs: 0,
      slices: targetSlices,
    });

    if (promotedNewSong) {
      appendSystemNewsMessage(db, {
        systemKind: 'new_song',
        dedupeKey: `new_song:${targetSong.id}`,
        text: `Додано запропоновану пісню: «${targetSong.title}» — ${targetSong.artist} (від ${sub.authorName || 'Слухача'})`,
        attachment: {
          type: 'song',
          id: targetSong.id,
          title: targetSong.title.slice(0, 160),
          subtitle: targetSong.artist.slice(0, 100),
          soundcloudUrl: targetSong.soundcloudUrl,
          embedTargetUrl: targetSong.embedTargetUrl || targetSong.soundcloudUrl,
          ...(targetSong.artworkUrl ? { artworkUrl: targetSong.artworkUrl } : {}),
        },
      });
    }
    consumePendingCloudSyncSlices();

    res.json({
      submission: toPublicSongSubmission(updatedSub),
      song: enrichSongForViewer(targetSong, db),
    });
  });

  app.post('/api/author/song-submissions/:id/reject', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const subId = String(req.params.id || '').trim();
    if (!isValidSongIdParam(subId)) {
      res.status(400).json({ error: 'Некоректний ідентифікатор пропозиції.' });
      return;
    }

    const db = ensureDatabase();
    if (!Array.isArray(db.songSubmissions)) db.songSubmissions = [];

    const idx = db.songSubmissions.findIndex((s) => s && s.id === subId);
    if (idx === -1) {
      res.status(404).json({ error: 'Пропозицію пісні не знайдено.' });
      return;
    }

    const sub = db.songSubmissions[idx];
    if (sub.status === 'approved') {
      res.status(400).json({ error: 'Ця пісня вже схвалена та додана в каталог.' });
      return;
    }

    const body = (req.body || {}) as { moderationNote?: unknown };
    const cleanNote =
      typeof body.moderationNote === 'string' && body.moderationNote.trim()
        ? stripControlChars(body.moderationNote).slice(0, 500)
        : undefined;
    const nowIso = new Date().toISOString();

    const updatedSub: SongSubmissionRecord = {
      ...sub,
      status: 'rejected',
      updatedAt: nowIso,
      userNotifiedAt: nowIso,
      readByAuthorUser: false,
      ...(cleanNote ? { moderationNote: cleanNote } : {}),
    };
    if (!cleanNote) {
      delete updatedSub.moderationNote;
    }
    const prevSub = db.songSubmissions[idx];
    db.songSubmissions[idx] = updatedSub;

    const fsRes = await persistSongsMutationToFirestore(req, res, db, ['songs'], [
      'songSubmissions',
    ]);
    if (!fsRes.ok) {
      db.songSubmissions[idx] = prevSub;
      res.status(503).json({
        error: fsRes.error || 'Не вдалося зберегти відхилення у Firestore.',
      });
      return;
    }

    saveDatabase(db, {
      flushDelayMs: 0,
      slices: ['songs'],
      bumpCatalogRevision: false,
    });
    consumePendingCloudSyncSlices();

    res.json({
      submission: toPublicSongSubmission(updatedSub),
    });
  });

  app.delete('/api/author/song-submissions/:id', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const subId = String(req.params.id || '').trim();
    if (!isValidSongIdParam(subId)) {
      res.status(400).json({ error: 'Некоректний ідентифікатор пропозиції.' });
      return;
    }

    const db = ensureDatabase();
    if (!Array.isArray(db.songSubmissions)) db.songSubmissions = [];
    if (!db.songSubmissions.some((s) => s && s.id === subId)) {
      res.status(404).json({ error: 'Пропозицію пісні не знайдено.' });
      return;
    }

    const prevSubmissions = [...db.songSubmissions];
    const prevDeletedSubIds = [...(db.deletedSongSubmissionIds || [])];
    db.songSubmissions = db.songSubmissions.filter((s) => s && s.id !== subId);
    recordDeletedEntityId(db, 'songSubmission', subId);

    const fsRes = await persistSongsMutationToFirestore(req, res, db, ['songs', 'meta'], [
      'siteConfig',
      'songSubmissions',
    ]);
    if (!fsRes.ok) {
      db.songSubmissions = prevSubmissions;
      db.deletedSongSubmissionIds = prevDeletedSubIds;
      res.status(503).json({
        error: fsRes.error || 'Не вдалося видалити пропозицію у Firestore.',
      });
      return;
    }

    saveDatabase(db, {
      flushDelayMs: 0,
      slices: ['songs', 'meta'],
      bumpCatalogRevision: false,
    });
    consumePendingCloudSyncSlices();

    res.json({ deletedId: subId });
  });
}
