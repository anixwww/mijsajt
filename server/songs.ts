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
} from '../src/types.ts';
import type { RawSong, RawSongCollection, SiteDatabase } from './seedData.ts';
import {
  checkRateLimit,
  ensureDatabase,
  getClientIpHash,
  saveDatabase,
  verifySameOrigin,
} from './db.ts';
import {
  authenticateGuestRequest,
  tryAuthenticateOptionalGuest,
} from './auth.ts';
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
export const MAX_SONGS_PER_COLLECTION = 50;
export const MAX_PHOTOS_PER_COLLECTION = 12;
export const MAX_SONGS_LIMIT = 50;
export const DEFAULT_SONGS_LIMIT = 10;
export const MAX_LIKES_PER_SONG = 20_000;

let songsResponseVersion = 1;

export function bumpSongsResponseVersion(): number {
  songsResponseVersion += 1;
  return songsResponseVersion;
}

export function resetSongsResponseCache(): void {
  songsResponseVersion += 1;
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

export function enrichSongForViewer(
  raw: RawSong,
  db: SiteDatabase,
  viewerUid?: string
): Song {
  const rawLikes =
    db.songLikes && typeof db.songLikes === 'object' && Array.isArray(db.songLikes[raw.id])
      ? db.songLikes[raw.id]
      : [];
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
        const rawLikes =
          db.songLikes &&
          typeof db.songLikes === 'object' &&
          Array.isArray(db.songLikes[matchedCatalogSong.id])
            ? db.songLikes[matchedCatalogSong.id]
            : [];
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
      return {
        id: track.id,
        title: track.title,
        artist: track.artist,
        soundcloudUrl: track.soundcloudUrl,
        embedTargetUrl: track.embedTargetUrl || track.soundcloudUrl,
        ...(track.artworkUrl ? { artworkUrl: track.artworkUrl } : {}),
        addedAt: track.addedAt,
        likesCount: 0,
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
  const raw = `songs:v${songsResponseVersion}:${params.viewerUid || 'anon'}:${params.sort}:${params.limit}:${params.cursor}`;
  const digest = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
  return `"songs-${songsResponseVersion}-${digest}"`;
}

export function registerSongsRoutes(app: express.Express): void {
  // IMPORTANT: /api/songs/liked and /api/songs/collections must be registered before parameterized /api/songs/:id/* routes.
  app.get('/api/songs/collections', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');

    const db = ensureDatabase();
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

    const payload: SongCollectionsListResponse = {
      collections: getAllEnrichedCollections(db, viewerUid),
    };
    res.json(payload);
  });

  app.get('/api/songs/liked', async (req: Request, res: Response) => {
    res.setHeader('Vary', 'Authorization, Cookie');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    const db = ensureDatabase();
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
    for (const raw of allSongs) {
      if (!raw?.id) continue;
      const likes =
        db.songLikes && typeof db.songLikes === 'object' && Array.isArray(db.songLikes[raw.id])
          ? db.songLikes[raw.id]
          : [];
      if (likes.includes(uid)) {
        likedEnriched.push(enrichSongForViewer(raw, db, uid));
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
    res.json(payload);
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

    const song = (db.songs || []).find((s) => s.id === songId);
    if (!song) {
      res.status(404).json({ error: 'Пісню не знайдено.' });
      return;
    }

    if (!db.songLikes || typeof db.songLikes !== 'object' || Array.isArray(db.songLikes)) {
      db.songLikes = {};
    }

    const currentLikes = getValidSongLikeUids(db, songId);
    const alreadyLiked = currentLikes.includes(auth.account.uid);
    if (!alreadyLiked) {
      if (currentLikes.length >= MAX_LIKES_PER_SONG) {
        res.status(400).json({ error: 'Досягнуто максимум вподобань для цієї пісні.' });
        return;
      }
      currentLikes.push(auth.account.uid);
      db.songLikes[songId] = currentLikes;
      bumpSongsResponseVersion();
      saveDatabase(db, {
        flushDelayMs: 1200,
        slices: ['songs'],
        bumpCatalogRevision: false,
      });
      const actorName = auth.account.displayName || 'Слухач';
      appendSystemNewsMessage(db, {
        systemKind: 'user_like',
        dedupeKey: `like:${auth.account.uid}:song:${song.id}`,
        dedupeWindowMs: 10 * 60 * 1000,
        text: `${actorName} вподобав(ла) пісню «${song.title}» — ${song.artist}`,
      });
    } else if (db.songLikes[songId]?.length !== currentLikes.length) {
      db.songLikes[songId] = currentLikes;
    }

    res.json({
      songId,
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

    const song = (db.songs || []).find((s) => s.id === songId);
    if (!song) {
      res.status(404).json({ error: 'Пісню не знайдено.' });
      return;
    }

    if (!db.songLikes || typeof db.songLikes !== 'object' || Array.isArray(db.songLikes)) {
      db.songLikes = {};
    }

    const currentLikes = getValidSongLikeUids(db, songId);
    const nextLikes = currentLikes.filter((uid) => uid !== auth.account.uid);
    if (nextLikes.length !== currentLikes.length) {
      if (nextLikes.length > 0) {
        db.songLikes[songId] = nextLikes;
      } else {
        delete db.songLikes[songId];
      }
      bumpSongsResponseVersion();
      saveDatabase(db, {
        flushDelayMs: 1200,
        slices: ['songs'],
        bumpCatalogRevision: false,
      });
    }

    res.json({
      songId,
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
      db.songs = [...addedSongsRaw, ...db.songs];
      bumpSongsResponseVersion();
      saveDatabase(db, {
        slices: ['songs'],
        bumpCatalogRevision: false,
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

  app.put('/api/author/songs/:id', (req: Request, res: Response) => {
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

    db.songs[index] = {
      ...db.songs[index],
      title: nextTitle,
      artist: nextArtist,
    };
    bumpSongsResponseVersion();
    saveDatabase(db, {
      slices: ['songs'],
      bumpCatalogRevision: false,
    });

    res.json({ song: enrichSongForViewer(db.songs[index], db) });
  });

  app.delete('/api/author/songs/:id', (req: Request, res: Response) => {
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
    const beforeLen = db.songs.length;
    db.songs = db.songs.filter((s) => s.id !== songId);
    if (db.songs.length === beforeLen) {
      res.status(404).json({ error: 'Пісню не знайдено.' });
      return;
    }

    if (db.songLikes && typeof db.songLikes === 'object') {
      delete db.songLikes[songId];
    }

    bumpSongsResponseVersion();
    saveDatabase(db, {
      slices: ['songs'],
      bumpCatalogRevision: false,
    });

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

    db.songCollections = [record, ...db.songCollections];
    bumpSongsResponseVersion();
    saveDatabase(db, {
      slices: ['songs'],
      bumpCatalogRevision: false,
    });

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

    db.songCollections[index] = updated;
    bumpSongsResponseVersion();
    saveDatabase(db, {
      slices: ['songs'],
      bumpCatalogRevision: false,
    });

    res.json({
      collection: enrichSongCollectionForViewer(updated, db),
      collections: getAllEnrichedCollections(db),
    });
  });

  app.delete('/api/author/song-collections/:id', (req: Request, res: Response) => {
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
    const beforeLen = db.songCollections.length;
    db.songCollections = db.songCollections.filter((c) => c.id !== collectionId);
    if (db.songCollections.length === beforeLen) {
      res.status(404).json({ error: 'Підбірку не знайдено.' });
      return;
    }

    bumpSongsResponseVersion();
    saveDatabase(db, {
      slices: ['songs'],
      bumpCatalogRevision: false,
    });

    res.json({
      deletedId: collectionId,
      collections: getAllEnrichedCollections(db),
    });
  });
}
