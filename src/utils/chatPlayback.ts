import { useAuthStore } from '../store/useAuthStore.ts';
import { useCatalogStore, writeCachedHomeShell } from '../store/useCatalogStore.ts';
import type {
  CatalogMeResponse,
  CatalogResponse,
  ChatAttachmentType,
  ChatMessageAttachment,
  GlobalChatMessage,
  PinnedChatMessage,
  Song,
  SongCollection,
} from '../types.ts';
import {
  canonicalSongClientUrl,
  findSongLikeStateInCache,
  invalidateSongsCache,
  songsCache,
} from './songsCache.ts';

let inFlightCatalogRefresh: Promise<void> | null = null;
let inFlightSongsLookupRefresh: Promise<void> | null = null;

export async function refreshCatalogSnapshot(): Promise<void> {
  if (inFlightCatalogRefresh) {
    return inFlightCatalogRefresh;
  }

  const task = (async () => {
    try {
      const response = await fetch('/api/catalog', { cache: 'no-cache' });
      if (!response.ok) return;
      const data = (await response.json()) as CatalogResponse;
      const catalogStore = useCatalogStore.getState();
      catalogStore.setCatalog(data);
      catalogStore.setHomeShell(data);
      writeCachedHomeShell(data);

      const authState = useAuthStore.getState();
      const token = authState.guestSessionToken;
      if (authState.guestUser || token) {
        const meResponse = await fetch('/api/catalog/me', {
          credentials: 'include',
          cache: 'no-cache',
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        }).catch(() => null);
        if (meResponse?.ok) {
          const meData = (await meResponse.json()) as CatalogMeResponse;
          useCatalogStore.getState().setCatalogMe(meData);
        }
      }
    } catch {
      // Ignore transient refresh failures
    } finally {
      inFlightCatalogRefresh = null;
    }
  })();

  inFlightCatalogRefresh = task;
  return task;
}

export function isCatalogItemPresent(type: ChatAttachmentType, id: string): boolean {
  const catalog = useCatalogStore.getState().catalog;
  if (type === 'poem') {
    return Boolean(catalog?.poems?.some((p) => p.id === id));
  }
  if (type === 'prose') {
    return Boolean(catalog?.prose?.some((w) => w.id === id));
  }
  if (type === 'product') {
    return Boolean(catalog?.products?.some((prod) => prod.id === id));
  }
  if (type === 'blog') {
    return Boolean(catalog?.blog?.some((post) => post.id === id));
  }
  return false;
}

export function refreshCatalogForNewsMessageIfNeeded(msg: GlobalChatMessage): void {
  if (
    msg.isSystem &&
    (msg.systemKind === 'new_song' || msg.systemKind === 'new_song_collection')
  ) {
    invalidateSongsCache();
    return;
  }
  if (
    msg.attachment &&
    (msg.attachment.type as string) !== 'radio' &&
    msg.attachment.type !== 'song' &&
    msg.attachment.type !== 'song_collection' &&
    !isCatalogItemPresent(msg.attachment.type, msg.attachment.id)
  ) {
    void refreshCatalogSnapshot();
    return;
  }
  if (
    msg.isSystem &&
    (msg.systemKind === 'new_poem' ||
      msg.systemKind === 'new_prose' ||
      msg.systemKind === 'new_blog' ||
      msg.systemKind === 'new_product')
  ) {
    void refreshCatalogSnapshot();
  }
}

export async function ensureCatalogItemReady(
  type: ChatAttachmentType,
  id: string
): Promise<void> {
  if ((type as string) === 'radio' || type === 'song' || type === 'song_collection') return;
  if (!isCatalogItemPresent(type, id)) {
    await refreshCatalogSnapshot();
  }
}

export function parseSongNewsText(text: string): { title: string; artist: string } | null {
  const trimmed = text.trim();
  const likedMatch = trimmed.match(/вподобав\(ла\)\s+пісню\s+«(.+?)»(?:\s+—\s+(.+))?$/);
  if (likedMatch) {
    return {
      title: likedMatch[1].trim(),
      artist: (likedMatch[2] || '').trim(),
    };
  }
  const addedMatch = trimmed.match(/^Додано нову пісню:\s*«(.+?)»(?:\s+—\s+(.+))?$/);
  if (addedMatch) {
    return {
      title: addedMatch[1].trim(),
      artist: (addedMatch[2] || '').trim(),
    };
  }
  return null;
}

function normalizeLookupString(val?: string): string {
  return (val || '').trim().toLowerCase();
}

export function findCachedSongAttachmentByTitle(
  title: string,
  artist?: string,
  uid?: string
): ChatMessageAttachment | null {
  const targetTitle = normalizeLookupString(title);
  if (!targetTitle) return null;
  const targetArtist = normalizeLookupString(artist);
  const uidKey = uid || 'anon';

  const matchesTitleAndArtist = (itemTitle?: string, itemArtist?: string) => {
    if (normalizeLookupString(itemTitle) !== targetTitle) return false;
    if (!targetArtist) return true;
    return normalizeLookupString(itemArtist) === targetArtist;
  };

  const candidateAllLists = [
    songsCache.all[`${uidKey}:new`]?.songs,
    songsCache.all[`${uidKey}:likes`]?.songs,
    ...Object.values(songsCache.all).map((entry) => entry?.songs),
    songsCache.liked[uidKey],
    ...Object.values(songsCache.liked),
  ];

  for (const list of candidateAllLists) {
    if (!Array.isArray(list)) continue;
    const found = list.find((s) => matchesTitleAndArtist(s.title, s.artist));
    if (found) {
      return {
        type: 'song',
        id: found.id,
        title: found.title,
        subtitle: found.artist,
        soundcloudUrl: found.soundcloudUrl,
        embedTargetUrl: found.embedTargetUrl || found.soundcloudUrl,
        ...(found.artworkUrl ? { artworkUrl: found.artworkUrl } : {}),
      };
    }
  }

  const candidateCollections = [
    songsCache.collections[uidKey],
    ...Object.values(songsCache.collections),
  ];
  for (const cols of candidateCollections) {
    if (!Array.isArray(cols)) continue;
    for (const col of cols) {
      const foundTrack = col.tracks?.find((t) => matchesTitleAndArtist(t.title, t.artist));
      if (foundTrack) {
        return {
          type: 'song',
          id: foundTrack.catalogSongId || foundTrack.id,
          title: foundTrack.title,
          subtitle: foundTrack.artist,
          soundcloudUrl: foundTrack.soundcloudUrl,
          embedTargetUrl: foundTrack.embedTargetUrl || foundTrack.soundcloudUrl,
          ...(foundTrack.artworkUrl ? { artworkUrl: foundTrack.artworkUrl } : {}),
          ...(!foundTrack.catalogSongId ? { collectionId: col.id } : {}),
        };
      }
    }
  }

  return null;
}

export function resolveMessageSongAttachment(
  msg: Pick<GlobalChatMessage | PinnedChatMessage, 'isSystem' | 'systemKind' | 'text' | 'attachment'>,
  uid?: string
): ChatMessageAttachment | null {
  if (msg.attachment?.type === 'song') {
    return msg.attachment;
  }
  const isSystemMsg = Boolean(msg.isSystem);
  if (isSystemMsg && (msg.systemKind === 'user_like' || msg.systemKind === 'new_song')) {
    const parsed = parseSongNewsText(msg.text || '');
    if (parsed) {
      const cached = findCachedSongAttachmentByTitle(parsed.title, parsed.artist, uid);
      if (cached) return cached;
      return {
        type: 'song',
        id: `parsed:${normalizeLookupString(parsed.title)}:${normalizeLookupString(parsed.artist)}`,
        title: parsed.title,
        ...(parsed.artist ? { subtitle: parsed.artist } : {}),
      };
    }
  }
  return null;
}

export async function ensureSongsLookupCached(uid?: string): Promise<void> {
  const uidKey = uid || 'anon';
  const hasAll = Boolean(songsCache.all[`${uidKey}:new`]?.songs?.length);
  const hasCols = Boolean(songsCache.collections[uidKey]?.length);
  if (hasAll && hasCols) return;

  if (inFlightSongsLookupRefresh) {
    return inFlightSongsLookupRefresh;
  }

  const task = (async () => {
    try {
      const token = useAuthStore.getState().guestSessionToken;
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      const [songsRes, colsRes] = await Promise.all([
        fetch('/api/songs?sort=new&limit=100', { headers, credentials: 'include' }).catch(() => null),
        fetch('/api/songs/collections', { headers, credentials: 'include' }).catch(() => null),
      ]);
      if (songsRes?.ok) {
        const data = (await songsRes.json()) as { songs?: Song[]; nextCursor?: string | null };
        if (Array.isArray(data.songs)) {
          songsCache.all[`${uidKey}:new`] = {
            songs: data.songs,
            nextCursor: data.nextCursor ?? null,
          };
        }
      }
      if (colsRes?.ok) {
        const data = (await colsRes.json()) as { collections?: SongCollection[] };
        if (Array.isArray(data.collections)) {
          songsCache.collections[uidKey] = data.collections;
        }
      }
    } catch {
      // Ignore transient songs lookup failure
    } finally {
      inFlightSongsLookupRefresh = null;
    }
  })();

  inFlightSongsLookupRefresh = task;
  return task;
}

export async function resolveFullSongAttachment(
  attachment: ChatMessageAttachment,
  uid?: string
): Promise<ChatMessageAttachment | null> {
  if (attachment.soundcloudUrl || attachment.embedTargetUrl) {
    return attachment;
  }
  const cached = findCachedSongAttachmentByTitle(attachment.title, attachment.subtitle, uid);
  if (cached && (cached.soundcloudUrl || cached.embedTargetUrl)) {
    return cached;
  }
  await ensureSongsLookupCached(uid);
  return findCachedSongAttachmentByTitle(attachment.title, attachment.subtitle, uid);
}

export function attachmentToPlayableSong(
  attachment: ChatMessageAttachment,
  uid?: string
): Song | null {
  const songUrl = attachment.soundcloudUrl || attachment.embedTargetUrl;
  if (!songUrl) return null;
  const cachedState = findSongLikeStateInCache(
    { id: attachment.id, soundcloudUrl: songUrl },
    uid
  );
  return {
    id: attachment.id,
    title: attachment.title,
    artist: attachment.subtitle || 'SoundCloud',
    soundcloudUrl: songUrl,
    embedTargetUrl: attachment.embedTargetUrl || songUrl,
    ...(attachment.artworkUrl ? { artworkUrl: attachment.artworkUrl } : {}),
    addedAt: new Date().toISOString(),
    likesCount: cachedState?.likesCount ?? 0,
    ...(cachedState !== null ? { likedByMe: cachedState.likedByMe } : {}),
  };
}

export function doesChatSongMatchActive(
  attachment: ChatMessageAttachment | null,
  activePlayingSongId?: string | null,
  activePlayingSongUrl?: string | null
): boolean {
  if (!attachment || attachment.type !== 'song') return false;
  if (activePlayingSongId && attachment.id === activePlayingSongId) {
    return true;
  }
  const activeCanon = canonicalSongClientUrl(activePlayingSongUrl || undefined);
  const attachCanon = canonicalSongClientUrl(
    attachment.soundcloudUrl || attachment.embedTargetUrl
  );
  return Boolean(activeCanon && attachCanon && activeCanon === attachCanon);
}

export function buildContinuousSongPlaylist(primarySong: Song, uid?: string): Song[] {
  const uidKey = uid || 'anon';
  const result: Song[] = [primarySong];
  const seenIds = new Set<string>([primarySong.id]);
  const seenUrls = new Set<string>();
  const primaryCanon = canonicalSongClientUrl(primarySong.soundcloudUrl);
  const primaryEmbedCanon = canonicalSongClientUrl(primarySong.embedTargetUrl);
  if (primaryCanon) seenUrls.add(primaryCanon);
  if (primaryEmbedCanon) seenUrls.add(primaryEmbedCanon);

  const appendUnique = (candidate: Song) => {
    const songUrl = candidate.soundcloudUrl || candidate.embedTargetUrl;
    if (!songUrl) return;
    if (seenIds.has(candidate.id)) return;
    const urlCanon = canonicalSongClientUrl(candidate.soundcloudUrl);
    const embedCanon = canonicalSongClientUrl(candidate.embedTargetUrl);
    if ((urlCanon && seenUrls.has(urlCanon)) || (embedCanon && seenUrls.has(embedCanon))) {
      return;
    }
    seenIds.add(candidate.id);
    if (urlCanon) seenUrls.add(urlCanon);
    if (embedCanon) seenUrls.add(embedCanon);
    result.push(candidate);
  };

  const cachedLists: Array<Song[] | undefined> = [
    songsCache.all[`${uidKey}:new`]?.songs,
    songsCache.all[`${uidKey}:likes`]?.songs,
    ...Object.values(songsCache.all).map((entry) => entry?.songs),
    songsCache.liked[uidKey],
  ];

  for (const list of cachedLists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      appendUnique(item);
    }
  }

  const cachedCollections = [
    songsCache.collections[uidKey],
    ...Object.values(songsCache.collections),
  ];
  for (const cols of cachedCollections) {
    if (!Array.isArray(cols)) continue;
    for (const col of cols) {
      for (const tr of col.tracks || []) {
        appendUnique({
          id: tr.catalogSongId || tr.id,
          title: tr.title,
          artist: tr.artist,
          soundcloudUrl: tr.soundcloudUrl,
          embedTargetUrl: tr.embedTargetUrl || tr.soundcloudUrl,
          ...(tr.artworkUrl ? { artworkUrl: tr.artworkUrl } : {}),
          addedAt: tr.addedAt,
          likesCount: tr.likesCount ?? 0,
          ...(tr.likedByMe !== undefined ? { likedByMe: tr.likedByMe } : {}),
        });
      }
    }
  }

  return result;
}

export async function resolveContinuousSongPlaylist(
  primarySong: Song,
  uid?: string
): Promise<Song[]> {
  const immediate = buildContinuousSongPlaylist(primarySong, uid);
  if (immediate.length > 1) return immediate;
  await ensureSongsLookupCached(uid);
  return buildContinuousSongPlaylist(primarySong, uid);
}

