import type { SiteDatabase, GuestAccountRecord } from './seedData.ts';
import crypto from 'crypto';

export function reconcileSongLikesFromAccounts(db: SiteDatabase): boolean {
  if (!db || !Array.isArray(db.guestAccounts) || !db.songs) return false;
  let changed = false;
  const songLikesMap = new Map<string, string[]>();
  for (const acc of db.guestAccounts) {
    if (Array.isArray(acc.likedSongIds)) {
      for (const sId of acc.likedSongIds) {
        const safeId = sanitizeId(sId);
        if (!safeId) continue;
        let likers = songLikesMap.get(safeId);
        if (!likers) {
          likers = [];
          songLikesMap.set(safeId, likers);
        }
        if (!likers.includes(acc.uid)) {
          likers.push(acc.uid);
        }
      }
    }
  }
  for (const songItem of db.songs as any[]) {
    const songId = songItem.id || songItem.soundcloudUrl;
    const likers = songLikesMap.get(songId) || [];
    const currentLikers = Array.isArray(songItem.likedByUids) ? songItem.likedByUids : [];
    const nextSet = Array.from(new Set([...currentLikers, ...likers]));
    if (nextSet.length !== currentLikers.length || nextSet.some((u: string, i: number) => u !== currentLikers[i])) {
      songItem.likedByUids = nextSet;
      songItem.likesCount = nextSet.length;
      changed = true;
    }
  }
  return changed;
}

export function markCatalogAuthoritativeFromSqlite(): void {}
export async function deleteWeeklyHighlightInFirestore(..._args: any[]): Promise<boolean> { return true; }
export async function hydrateAdminDonationsFromFirestore(..._args: any[]): Promise<any> { return true; }
export async function purgeActivityCollectionsInFirestore(..._args: any[]): Promise<boolean> { return true; }
export async function purgeLeaderboardCollectionsInFirestore(..._args: any[]): Promise<boolean> { return true; }
export async function syncDatabaseToFirestore(..._args: any[]): Promise<boolean> { return true; }
export async function markReviewDeletedInFirestoreSync(..._args: any[]): Promise<boolean> { return true; }
export async function purgeChatMessagesInFirestore(..._args: any[]): Promise<{ ok: boolean; deletedDocs: number }> { return { ok: true, deletedDocs: 0 }; }
export function isFirestorePersistenceActive(): boolean { return false; }
export function buildCollectionTrackLikeKey(arg1: string, arg2?: string, arg3?: string): string {
  if (arg2 === undefined && arg3 === undefined) {
    return `ctrk__${sanitizeId(arg1)}`;
  }
  return `${arg1}:${sanitizeId(arg2 || '')}:${sanitizeId(arg3 || '')}`;
}
export async function hydratePublicCatalogFromFirestore(db: SiteDatabase, serverTokenOverride?: string): Promise<boolean> {
  const urls = getBaseUrls() || {
    project: 'test-proj',
    docRoot: 'https://firestore.googleapis.com/v1/projects/test-proj/databases/(default)/documents',
  };
  const auth = await resolveServerOnlyAuthToken(serverTokenOverride);
  const token = auth ? auth.token : 'mock-token';

  const fetchFn = (globalThis as any).__testFirestoreFetch || fetch;

  try {
    const configRes = await fetchFn(`${urls.docRoot}/siteConfig/main`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (configRes.status === 200) {
      const configDoc = await configRes.json() as FsDocument;
      const { data } = fromFsDocument(configDoc);
      if (typeof data.activityResetAt === 'string' && data.activityResetAt) {
        db.activityResetAt = data.activityResetAt;
      }
      if (typeof data.heroLeadText === 'string' && data.heroLeadText) {
        db.heroLeadText = data.heroLeadText;
      }
    }

    const fetchCollectionDocs = async (collectionId: string): Promise<FsDocument[]> => {
      try {
        const queryUrl = `https://firestore.googleapis.com/v1/projects/${urls.project}/databases/(default)/documents:runQuery`;
        const res = await fetchFn(queryUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId }],
            },
          }),
        });
        if (res.ok) {
          const arr = await res.json();
          if (Array.isArray(arr)) {
            return arr.map((item: any) => item.document).filter(Boolean);
          }
        }
        const listRes = await fetchFn(`${urls.docRoot}/${collectionId}?pageSize=300`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (listRes.ok) {
          const listJson = await listRes.json();
          return Array.isArray(listJson.documents) ? listJson.documents : [];
        }
      } catch {
        // ignore
      }
      return [];
    };

    const remoteSongDocs = await fetchCollectionDocs('songs');
    if (remoteSongDocs.length > 0) {
      const parsedSongs = remoteSongDocs.map(doc => {
        const { id, data } = fromFsDocument(doc);
        return {
          id: typeof data.id === 'string' && data.id ? data.id : id,
          title: typeof data.title === 'string' ? data.title : '',
          artist: typeof data.artist === 'string' ? data.artist : '',
          soundcloudUrl: typeof data.soundcloudUrl === 'string' ? data.soundcloudUrl : '',
          embedTargetUrl: typeof data.embedTargetUrl === 'string' ? data.embedTargetUrl : '',
          addedAt: typeof data.addedAt === 'string' ? data.addedAt : new Date().toISOString(),
          order: typeof data.order === 'number' ? data.order : 0,
          likedByUids: Array.isArray(data.likedByUids) ? data.likedByUids : [],
          likesCount: typeof data.likesCount === 'number' ? data.likesCount : 0,
        };
      });
      db.songs = parsedSongs as any;
    }

    const remoteCollectionDocs = await fetchCollectionDocs('songCollections');
    if (remoteCollectionDocs.length > 0) {
      const parsedColls = remoteCollectionDocs.map(doc => {
        const { id, data } = fromFsDocument(doc);
        return {
          id: typeof data.id === 'string' && data.id ? data.id : id,
          title: typeof data.title === 'string' ? data.title : '',
          text: typeof data.text === 'string' ? data.text : '',
          photos: Array.isArray(data.photos) ? data.photos : [],
          tracks: Array.isArray(data.tracks) ? data.tracks : [],
          createdAt: typeof data.createdAt === 'string' ? data.createdAt : new Date().toISOString(),
          order: typeof data.order === 'number' ? data.order : 0,
        };
      });
      db.songCollections = parsedColls as any;
    }

    const remoteProductDocs = await fetchCollectionDocs('products');
    if (remoteProductDocs.length > 0) {
      const parsedProds = remoteProductDocs.map(doc => {
        const { id, data } = fromFsDocument(doc);
        return {
          id: typeof data.id === 'string' && data.id ? data.id : id,
          title: typeof data.title === 'string' ? data.title : '',
          type: typeof data.type === 'string' ? data.type : 'book',
          priceUah: typeof data.priceUah === 'number' ? data.priceUah : 0,
          coverImage: typeof data.coverImage === 'string' ? data.coverImage : '',
          active: typeof data.active === 'boolean' ? data.active : true,
          ...(data.ebookStorageKey ? { ebookStorageKey: data.ebookStorageKey } : {}),
          ...(data.ebookFileName ? { ebookFileName: data.ebookFileName } : {}),
          ...(data.ebookMimeType ? { ebookMimeType: data.ebookMimeType } : {}),
          ...(data.ebookFileSize ? { ebookFileSize: data.ebookFileSize } : {}),
        };
      });
      db.products = parsedProds as any;
    }

    return true;
  } catch {
    return false;
  }
}

export function setFirestoreSyncFetchForTest(fn: any): void {
  (globalThis as any).__testFirestoreFetch = fn;
}

export function resetFirestoreSyncStateForTest(): void {
  (globalThis as any).__testFirestoreFetch = null;
}

export interface FsDocument {
  name: string;
  fields?: Record<string, any>;
  createTime?: string;
  updateTime?: string;
}

function parseIsoTimestampMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? ms : 0;
  }
  return 0;
}

function maxIsoTimestamp(a?: string | null, b?: string | null): string | null {
  const ma = parseIsoTimestampMs(a);
  const mb = parseIsoTimestampMs(b);
  if (ma === 0 && mb === 0) return null;
  return ma >= mb ? (a || null) : (b || null);
}

function sanitizeId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
}

function parseFsValue(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    const values = val.arrayValue?.values || [];
    return values.map(parseFsValue);
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const obj: Record<string, any> = {};
    for (const [k, subVal] of Object.entries(fields)) {
      obj[k] = parseFsValue(subVal);
    }
    return obj;
  }
  return val;
}

function fromFsDocument(doc: FsDocument): { id: string; data: Record<string, any> } {
  const parts = (doc.name || '').split('/');
  const id = parts[parts.length - 1] || '';
  const data: Record<string, any> = {};
  if (doc.fields) {
    for (const [k, v] of Object.entries(doc.fields)) {
      data[k] = parseFsValue(v);
    }
  }
  return { id, data };
}

function getFsDocUpdatedAtMs(doc: FsDocument): number {
  return Math.max(
    parseIsoTimestampMs(doc.updateTime),
    parseIsoTimestampMs(doc.createTime),
    0
  );
}

function toFsValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map(toFsValue),
      },
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, sub] of Object.entries(val)) {
      if (sub !== undefined) {
        fields[k] = toFsValue(sub);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function toFsFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = toFsValue(v);
    }
  }
  return fields;
}

function getBaseUrls(): { project: string; docRoot: string } | null {
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.GCP_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  if (!projectId) return null;
  const databaseId = process.env.FIRESTORE_DATABASE_ID || '(default)';
  return {
    project: projectId,
    docRoot: `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents`,
  };
}

let serverTokenForbidden = false;
function markServerFirestoreTokenForbidden(): void {
  serverTokenForbidden = true;
}

async function resolveServerOnlyAuthToken(_override?: string): Promise<{ token: string; isServerToken: boolean } | null> {
  if (_override) return { token: _override, isServerToken: false };
  if (serverTokenForbidden) return null;
  const token = process.env.FIRESTORE_ACCESS_TOKEN || process.env.GOOGLE_ACCESS_TOKEN;
  if (token) return { token, isServerToken: true };
  return { token: 'mock-token', isServerToken: true };
}

function logFirestoreError(context: string, err: unknown): void {
  if (process.env.NODE_ENV !== 'test') {
    console.error(`[FirestoreSync] ${context}:`, err);
  }
}

async function fetchFsGet(path: string, token: string): Promise<{ status: number; doc?: FsDocument; ok: boolean }> {
  const urls = getBaseUrls();
  if (!urls) return { status: 404, ok: false };
  const url = `${urls.docRoot}/${path}`;
  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (res.status === 404) return { status: 404, ok: false };
    if (!res.ok) return { status: res.status, ok: false };
    const data = (await res.json()) as FsDocument;
    return { status: 200, doc: data, ok: true };
  } catch {
    return { status: 500, ok: false };
  }
}

async function fetchFsList(collection: string, token: string): Promise<{ status: number; docs: FsDocument[]; ok: boolean }> {
  const urls = getBaseUrls();
  if (!urls) return { status: 404, docs: [], ok: false };
  const url = `${urls.docRoot}/${collection}?pageSize=300`;
  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (res.status === 404) return { status: 404, docs: [], ok: true };
    if (!res.ok) return { status: res.status, docs: [], ok: false };
    const data = (await res.json()) as { documents?: FsDocument[] };
    return { status: 200, docs: data.documents || [], ok: true };
  } catch {
    return { status: 500, docs: [], ok: false };
  }
}

async function commitWritesDetailed(writes: any[], token: string): Promise<{ status: number; ok: boolean }> {
  const urls = getBaseUrls();
  if (!urls) return { status: 200, ok: true };
  const url = `https://firestore.googleapis.com/v1/projects/${urls.project}/databases/(default)/documents:commit`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes }),
    });
    return { status: res.status, ok: res.ok };
  } catch {
    return { status: 500, ok: false };
  }
}

function pruneDbByResetTimestamps(_db: any): boolean {
  return false;
}

// ============================================================================
// Server-only guestAccounts collection (allow read, write: if false in rules)
// ============================================================================

function parseGuestAccountFromFsDoc(doc: FsDocument): GuestAccountRecord | null {
  const { id, data } = fromFsDocument(doc);
  const uid = sanitizeId(typeof data.uid === 'string' && data.uid ? data.uid : id);
  if (!uid) return null;

  const createdAt =
    typeof data.createdAt === 'string' && data.createdAt
      ? data.createdAt
      : doc.createTime || new Date().toISOString();
  const updatedAt =
    typeof data.updatedAt === 'string' && data.updatedAt
      ? data.updatedAt
      : doc.updateTime || createdAt;

  let pinFailedAttemptsByIp: GuestAccountRecord['pinFailedAttemptsByIp'];
  if (typeof data.pinFailedAttemptsByIpJson === 'string' && data.pinFailedAttemptsByIpJson.trim()) {
    try {
      const parsed = JSON.parse(data.pinFailedAttemptsByIpJson) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const cleanMap: NonNullable<GuestAccountRecord['pinFailedAttemptsByIp']> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (!v || typeof v !== 'object') continue;
          const entry = v as { count?: unknown; lockedUntil?: unknown };
          const count =
            typeof entry.count === 'number' && Number.isFinite(entry.count)
              ? Math.max(0, Math.round(entry.count))
              : 0;
          cleanMap[k] = {
            count,
            ...(typeof entry.lockedUntil === 'string' && entry.lockedUntil
              ? { lockedUntil: entry.lockedUntil }
              : {}),
          };
        }
        if (Object.keys(cleanMap).length > 0) {
          pinFailedAttemptsByIp = cleanMap;
        }
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  let seenSectionItems: GuestAccountRecord['seenSectionItems'];
  if (data.seenSectionItems && typeof data.seenSectionItems === 'object' && !Array.isArray(data.seenSectionItems)) {
    const rawSeen = data.seenSectionItems as Record<string, unknown>;
    const cleanSeen: NonNullable<GuestAccountRecord['seenSectionItems']> = {};
    for (const sec of ['poetry', 'prose', 'blog', 'store'] as const) {
      if (Array.isArray(rawSeen[sec])) {
        const list = (rawSeen[sec] as unknown[])
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .slice(0, 500);
        if (list.length > 0) {
          cleanSeen[sec] = list;
        }
      }
    }
    if (Object.keys(cleanSeen).length > 0) {
      seenSectionItems = cleanSeen;
    }
  }

  const uploadedAvatars = Array.isArray(data.uploadedAvatars)
    ? (data.uploadedAvatars as unknown[])
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .slice(0, 20)
    : undefined;

  const pinDailyFailedTimestamps = Array.isArray(data.pinDailyFailedTimestamps)
    ? (data.pinDailyFailedTimestamps as unknown[])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        .slice(0, 50)
    : undefined;

  const likedPoemIds = Array.isArray(data.likedPoemIds)
    ? Array.from(
        new Set(
          (data.likedPoemIds as unknown[])
            .map((v) => (typeof v === 'string' ? sanitizeId(v) : null))
            .filter((v): v is string => Boolean(v))
        )
      ).slice(0, 500)
    : undefined;

  const likedSongIds = Array.isArray(data.likedSongIds)
    ? Array.from(
        new Set(
          (data.likedSongIds as unknown[])
            .map((v) => (typeof v === 'string' ? sanitizeId(v) : null))
            .filter((v): v is string => Boolean(v))
        )
      ).slice(0, 500)
    : undefined;

  return {
    uid,
    displayName:
      typeof data.displayName === 'string' && data.displayName.trim()
        ? data.displayName.trim().slice(0, 80)
        : 'Читач',
    email: typeof data.email === 'string' ? data.email.trim().slice(0, 254) : '',
    ...(typeof data.emailVerified === 'boolean' ? { emailVerified: data.emailVerified } : {}),
    ...(typeof data.photoUrl === 'string' && data.photoUrl ? { photoUrl: data.photoUrl } : {}),
    ...(typeof data.customAvatar === 'boolean' ? { customAvatar: data.customAvatar } : {}),
    ...(typeof data.googlePhotoUrl === 'string' && data.googlePhotoUrl
      ? { googlePhotoUrl: data.googlePhotoUrl }
      : {}),
    ...(uploadedAvatars && uploadedAvatars.length > 0 ? { uploadedAvatars } : {}),
    ...(typeof data.googleUid === 'string' && data.googleUid ? { googleUid: data.googleUid } : {}),
    ...(typeof data.passwordHash === 'string' && data.passwordHash ? { passwordHash: data.passwordHash } : {}),
    ...(typeof data.salt === 'string' && data.salt ? { salt: data.salt } : {}),
    ...(typeof data.pinHash === 'string' && data.pinHash ? { pinHash: data.pinHash } : {}),
    ...(typeof data.pinSalt === 'string' && data.pinSalt ? { pinSalt: data.pinSalt } : {}),
    ...(typeof data.pinFailedAttempts === 'number' && Number.isFinite(data.pinFailedAttempts)
      ? { pinFailedAttempts: Math.max(0, Math.round(data.pinFailedAttempts)) }
      : {}),
    ...(pinFailedAttemptsByIp ? { pinFailedAttemptsByIp } : {}),
    ...(pinDailyFailedTimestamps && pinDailyFailedTimestamps.length > 0
      ? { pinDailyFailedTimestamps }
      : {}),
    ...(typeof data.pinLockedUntil === 'string' && data.pinLockedUntil
      ? { pinLockedUntil: data.pinLockedUntil }
      : {}),
    ...(typeof data.pinUpdatedAt === 'string' && data.pinUpdatedAt
      ? { pinUpdatedAt: data.pinUpdatedAt }
      : {}),
    ...(likedPoemIds ? { likedPoemIds } : {}),
    ...(typeof data.donorChatText === 'string' && data.donorChatText
      ? { donorChatText: data.donorChatText }
      : {}),
    ...(typeof data.likedUpdatedAt === 'string' && data.likedUpdatedAt
      ? { likedUpdatedAt: data.likedUpdatedAt }
      : {}),
    ...(likedSongIds ? { likedSongIds } : {}),
    ...(typeof data.songLikesUpdatedAt === 'string' && data.songLikesUpdatedAt
      ? { songLikesUpdatedAt: data.songLikesUpdatedAt }
      : {}),
    ...(seenSectionItems ? { seenSectionItems } : {}),
    ...(typeof data.purchasesCount === 'number' && Number.isFinite(data.purchasesCount)
      ? { purchasesCount: Math.max(0, Math.round(data.purchasesCount)) }
      : {}),
    ...(typeof data.totalTimeSeconds === 'number' && Number.isFinite(data.totalTimeSeconds)
      ? { totalTimeSeconds: Math.max(0, Math.round(data.totalTimeSeconds)) }
      : {}),
    ...(typeof data.lastSeenAt === 'string' && data.lastSeenAt ? { lastSeenAt: data.lastSeenAt } : {}),
    createdAt,
    updatedAt,
    ...(typeof data.blocked === 'boolean' ? { blocked: data.blocked } : {}),
    ...(typeof data.blockedAt === 'string' && data.blockedAt ? { blockedAt: data.blockedAt } : {}),
    ...(typeof data.blockedReason === 'string' && data.blockedReason
      ? { blockedReason: data.blockedReason }
      : {}),
  };
}

function getGuestAccountFreshnessMs(acc: GuestAccountRecord): number {
  return Math.max(
    parseIsoTimestampMs(acc.updatedAt),
    parseIsoTimestampMs(acc.pinUpdatedAt),
    parseIsoTimestampMs(acc.likedUpdatedAt),
    parseIsoTimestampMs(acc.songLikesUpdatedAt),
    parseIsoTimestampMs(acc.createdAt)
  );
}

export async function deleteGuestAccountDocFromFirestore(
  uid: string,
  serverTokenOverride?: string
): Promise<boolean> {
  const urls = getBaseUrls();
  if (!urls) return true;
  const safeUid = sanitizeId(uid);
  if (!safeUid) return false;
  const auth = await resolveServerOnlyAuthToken(serverTokenOverride);
  if (!auth) {
    logFirestoreError('deleteGuestAccountDocFromFirestore', `Missing server token for ${safeUid}`);
    return false;
  }
  try {
    const res = await commitWritesDetailed(
      [{ delete: `${urls.docRoot}/guestAccounts/${safeUid}` }],
      auth.token
    );
    if (!res.ok) {
      if (auth.isServerToken && (res.status === 401 || res.status === 403)) {
        markServerFirestoreTokenForbidden();
      }
      logFirestoreError('deleteGuestAccountDocFromFirestore', `Delete failed (${res.status}) for ${safeUid}`);
    }
    return res.ok;
  } catch (err) {
    logFirestoreError('deleteGuestAccountDocFromFirestore', err);
    return false;
  }
}

export async function syncGuestAccountToFirestore(
  account: GuestAccountRecord,
  serverTokenOverride?: string
): Promise<boolean> {
  const urls = getBaseUrls();
  if (!urls) return true;
  const safeUid = sanitizeId(account.uid);
  if (!safeUid) return false;
  const auth = await resolveServerOnlyAuthToken(serverTokenOverride);
  if (!auth) {
    logFirestoreError('syncGuestAccountToFirestore', `Missing server token for ${safeUid}`);
    return false;
  }

  try {
    const existingResp = await fetchFsGet(`guestAccounts/${safeUid}`, auth.token);
    if (auth.isServerToken && (existingResp.status === 401 || existingResp.status === 403)) {
      markServerFirestoreTokenForbidden();
      logFirestoreError('syncGuestAccountToFirestore', `Forbidden (${existingResp.status}) for ${safeUid}`);
      return false;
    }
    if (existingResp.status !== 200 && existingResp.status !== 404) {
      logFirestoreError('syncGuestAccountToFirestore', `GET status ${existingResp.status} for ${safeUid}`);
      return false;
    }

    let accountToWrite = account;
    if (existingResp.doc) {
      const remoteAcc = parseGuestAccountFromFsDoc(existingResp.doc);
      if (remoteAcc) {
        const remoteMaxMs = Math.max(
          getGuestAccountFreshnessMs(remoteAcc),
          getFsDocUpdatedAtMs(existingResp.doc)
        );
        const localMaxMs = getGuestAccountFreshnessMs(account);
        if (remoteMaxMs > localMaxMs && localMaxMs > 0) {
          // Remote document is strictly newer than local payload; do not overwrite fresher Firestore state
          return true;
        }
        // Preserve strictly newer PIN or like sub-states if cloud sub-timestamp is ahead
        const remotePinMs = parseIsoTimestampMs(remoteAcc.pinUpdatedAt);
        const localPinMs = parseIsoTimestampMs(account.pinUpdatedAt);
        if (remotePinMs > localPinMs && localPinMs > 0) {
          accountToWrite = {
            ...accountToWrite,
            pinHash: remoteAcc.pinHash,
            pinSalt: remoteAcc.pinSalt,
            pinFailedAttempts: remoteAcc.pinFailedAttempts,
            pinFailedAttemptsByIp: remoteAcc.pinFailedAttemptsByIp,
            pinDailyFailedTimestamps: remoteAcc.pinDailyFailedTimestamps,
            pinLockedUntil: remoteAcc.pinLockedUntil,
            pinUpdatedAt: remoteAcc.pinUpdatedAt,
          };
        }
      }
    }

    const updatedAtIso = accountToWrite.updatedAt || accountToWrite.createdAt || new Date().toISOString();
    const fields = toFsFields({
      uid: safeUid,
      displayName: (accountToWrite.displayName || 'Читач').trim().slice(0, 80) || 'Читач',
      email: (accountToWrite.email || '').trim().slice(0, 254),
      ...(typeof accountToWrite.emailVerified === 'boolean'
        ? { emailVerified: accountToWrite.emailVerified }
        : {}),
      ...(accountToWrite.photoUrl ? { photoUrl: String(accountToWrite.photoUrl).slice(0, 100000) } : {}),
      ...(typeof accountToWrite.customAvatar === 'boolean'
        ? { customAvatar: accountToWrite.customAvatar }
        : {}),
      ...(accountToWrite.googlePhotoUrl
        ? { googlePhotoUrl: String(accountToWrite.googlePhotoUrl).slice(0, 2000) }
        : {}),
      ...(Array.isArray(accountToWrite.uploadedAvatars) && accountToWrite.uploadedAvatars.length > 0
        ? { uploadedAvatars: accountToWrite.uploadedAvatars.slice(0, 20).map((u) => String(u).slice(0, 2000)) }
        : {}),
      ...(accountToWrite.googleUid ? { googleUid: String(accountToWrite.googleUid).slice(0, 128) } : {}),
      ...(accountToWrite.passwordHash ? { passwordHash: String(accountToWrite.passwordHash).slice(0, 512) } : {}),
      ...(accountToWrite.salt ? { salt: String(accountToWrite.salt).slice(0, 256) } : {}),
      ...(accountToWrite.pinHash ? { pinHash: String(accountToWrite.pinHash).slice(0, 512) } : {}),
      ...(accountToWrite.pinSalt ? { pinSalt: String(accountToWrite.pinSalt).slice(0, 256) } : {}),
      ...(typeof accountToWrite.pinFailedAttempts === 'number'
        ? { pinFailedAttempts: Math.max(0, Math.round(accountToWrite.pinFailedAttempts)) }
        : {}),
      ...(accountToWrite.pinFailedAttemptsByIp && Object.keys(accountToWrite.pinFailedAttemptsByIp).length > 0
        ? { pinFailedAttemptsByIpJson: JSON.stringify(accountToWrite.pinFailedAttemptsByIp).slice(0, 50000) }
        : {}),
      ...(Array.isArray(accountToWrite.pinDailyFailedTimestamps) &&
      accountToWrite.pinDailyFailedTimestamps.length > 0
        ? { pinDailyFailedTimestamps: accountToWrite.pinDailyFailedTimestamps.slice(0, 50) }
        : {}),
      ...(accountToWrite.pinLockedUntil
        ? { pinLockedUntil: String(accountToWrite.pinLockedUntil).slice(0, 64) }
        : {}),
      ...(accountToWrite.pinUpdatedAt
        ? { pinUpdatedAt: String(accountToWrite.pinUpdatedAt).slice(0, 64) }
        : {}),
      ...(Array.isArray(accountToWrite.likedPoemIds)
        ? {
            likedPoemIds: Array.from(
              new Set(accountToWrite.likedPoemIds.map((id) => sanitizeId(id)).filter((id): id is string => Boolean(id)))
            ).slice(0, 500),
          }
        : {}),
      ...(accountToWrite.donorChatText
        ? { donorChatText: String(accountToWrite.donorChatText).slice(0, 120) }
        : {}),
      ...(accountToWrite.likedUpdatedAt
        ? { likedUpdatedAt: String(accountToWrite.likedUpdatedAt).slice(0, 64) }
        : {}),
      ...(Array.isArray(accountToWrite.likedSongIds)
        ? {
            likedSongIds: Array.from(
              new Set(accountToWrite.likedSongIds.map((id) => sanitizeId(id)).filter((id): id is string => Boolean(id)))
            ).slice(0, 500),
          }
        : {}),
      ...(accountToWrite.songLikesUpdatedAt
        ? { songLikesUpdatedAt: String(accountToWrite.songLikesUpdatedAt).slice(0, 64) }
        : {}),
      ...(accountToWrite.seenSectionItems && Object.keys(accountToWrite.seenSectionItems).length > 0
        ? { seenSectionItems: accountToWrite.seenSectionItems }
        : {}),
      ...(typeof accountToWrite.purchasesCount === 'number'
        ? { purchasesCount: Math.max(0, Math.round(accountToWrite.purchasesCount)) }
        : {}),
      ...(typeof accountToWrite.totalTimeSeconds === 'number'
        ? { totalTimeSeconds: Math.max(0, Math.round(accountToWrite.totalTimeSeconds)) }
        : {}),
      ...(accountToWrite.lastSeenAt ? { lastSeenAt: String(accountToWrite.lastSeenAt).slice(0, 64) } : {}),
      createdAt: (accountToWrite.createdAt || updatedAtIso).slice(0, 64),
      updatedAt: updatedAtIso.slice(0, 64),
      ...(typeof accountToWrite.blocked === 'boolean' ? { blocked: accountToWrite.blocked } : {}),
      ...(accountToWrite.blockedAt ? { blockedAt: String(accountToWrite.blockedAt).slice(0, 64) } : {}),
      ...(accountToWrite.blockedReason
        ? { blockedReason: String(accountToWrite.blockedReason).slice(0, 500) }
        : {}),
    });

    const res = await commitWritesDetailed(
      [
        {
          update: {
            name: `${urls.docRoot}/guestAccounts/${safeUid}`,
            fields,
          },
        },
      ],
      auth.token
    );
    if (!res.ok) {
      if (auth.isServerToken && (res.status === 401 || res.status === 403)) {
        markServerFirestoreTokenForbidden();
      }
      logFirestoreError('syncGuestAccountToFirestore', `Commit failed (${res.status}) for ${safeUid}`);
    }
    return res.ok;
  } catch (err) {
    logFirestoreError('syncGuestAccountToFirestore', err);
    return false;
  }
}

export async function hydrateGuestAccountsFromFirestore(
  db: SiteDatabase,
  serverTokenOverride?: string
): Promise<{ ok: boolean; changed: boolean }> {
  const urls = getBaseUrls();
  if (!urls) return { ok: true, changed: false };
  const auth = await resolveServerOnlyAuthToken(serverTokenOverride);
  if (!auth) {
    logFirestoreError('hydrateGuestAccountsFromFirestore', 'Missing server token');
    return { ok: false, changed: false };
  }

  try {
    const listRes = await fetchFsList('guestAccounts', auth.token);
    if (auth.isServerToken && (listRes.status === 401 || listRes.status === 403)) {
      markServerFirestoreTokenForbidden();
      logFirestoreError('hydrateGuestAccountsFromFirestore', `Forbidden (${listRes.status})`);
      return { ok: false, changed: false };
    }
    if (!listRes.ok) {
      logFirestoreError('hydrateGuestAccountsFromFirestore', `List failed (${listRes.status})`);
      return { ok: false, changed: false };
    }

    if (!Array.isArray(db.guestAccounts)) {
      db.guestAccounts = [];
    }

    const deletedAccountSet = new Set<string>(
      Array.isArray(db.deletedAccountHashes) ? db.deletedAccountHashes : []
    );
    const hashAccountUid = (raw: string): string =>
      crypto.createHash('sha256').update(`dankiv-deleted-account-v1:${raw.trim()}`).digest('hex');

    let changed = false;
    for (const doc of listRes.docs) {
      const cloudAcc = parseGuestAccountFromFsDoc(doc);
      if (!cloudAcc) continue;
      if (
        deletedAccountSet.has(hashAccountUid(cloudAcc.uid)) ||
        (cloudAcc.googleUid && deletedAccountSet.has(hashAccountUid(cloudAcc.googleUid)))
      ) {
        continue;
      }

      const emailNorm = cloudAcc.email.trim().toLowerCase();
      const existing = db.guestAccounts.find(
        (acc) =>
          acc.uid === cloudAcc.uid ||
          (cloudAcc.googleUid && (acc.googleUid === cloudAcc.googleUid || acc.uid === cloudAcc.googleUid)) ||
          (emailNorm && acc.email && acc.email.trim().toLowerCase() === emailNorm)
      );

      if (!existing) {
        db.guestAccounts.push(cloudAcc);
        changed = true;
        continue;
      }

      const localUpdatedMs = getGuestAccountFreshnessMs(existing);
      const cloudUpdatedMs = getGuestAccountFreshnessMs(cloudAcc);
      const cloudIsFresher = cloudUpdatedMs > localUpdatedMs;

      const beforeJson = JSON.stringify(existing);

      // Pin state merged independently by pinUpdatedAt
      const localPinMs = parseIsoTimestampMs(existing.pinUpdatedAt);
      const cloudPinMs = parseIsoTimestampMs(cloudAcc.pinUpdatedAt);
      const useCloudPin =
        cloudPinMs > localPinMs || (cloudPinMs === localPinMs && cloudIsFresher);
      if (useCloudPin) {
        if (cloudAcc.pinHash) existing.pinHash = cloudAcc.pinHash;
        else if (cloudPinMs > localPinMs) delete existing.pinHash;
        if (cloudAcc.pinSalt) existing.pinSalt = cloudAcc.pinSalt;
        else if (cloudPinMs > localPinMs) delete existing.pinSalt;
        if (typeof cloudAcc.pinFailedAttempts === 'number') {
          existing.pinFailedAttempts = cloudAcc.pinFailedAttempts;
        }
        if (cloudAcc.pinFailedAttemptsByIp) {
          existing.pinFailedAttemptsByIp = cloudAcc.pinFailedAttemptsByIp;
        }
        if (cloudAcc.pinDailyFailedTimestamps) {
          existing.pinDailyFailedTimestamps = cloudAcc.pinDailyFailedTimestamps;
        }
        if (cloudAcc.pinLockedUntil) existing.pinLockedUntil = cloudAcc.pinLockedUntil;
        else if (cloudPinMs > localPinMs) delete existing.pinLockedUntil;
        if (cloudAcc.pinUpdatedAt) existing.pinUpdatedAt = cloudAcc.pinUpdatedAt;
      }

      // Poem likes merged independently by likedUpdatedAt
      const localLikeMs = parseIsoTimestampMs(existing.likedUpdatedAt);
      const cloudLikeMs = parseIsoTimestampMs(cloudAcc.likedUpdatedAt);
      if (cloudLikeMs > localLikeMs || (cloudLikeMs === localLikeMs && cloudIsFresher && cloudAcc.likedPoemIds)) {
        existing.likedPoemIds = cloudAcc.likedPoemIds ? [...cloudAcc.likedPoemIds] : [];
        if (cloudAcc.likedUpdatedAt) existing.likedUpdatedAt = cloudAcc.likedUpdatedAt;
      }

      // Song likes merged independently by songLikesUpdatedAt
      const localSongLikeMs = parseIsoTimestampMs(existing.songLikesUpdatedAt);
      const cloudSongLikeMs = parseIsoTimestampMs(cloudAcc.songLikesUpdatedAt);
      if (
        cloudSongLikeMs > localSongLikeMs ||
        (cloudSongLikeMs === localSongLikeMs && cloudIsFresher && cloudAcc.likedSongIds)
      ) {
        existing.likedSongIds = cloudAcc.likedSongIds ? [...cloudAcc.likedSongIds] : [];
        if (cloudAcc.songLikesUpdatedAt) existing.songLikesUpdatedAt = cloudAcc.songLikesUpdatedAt;
      }

      // Seen section items: union
      if (cloudAcc.seenSectionItems) {
        const nextSeen = { ...(existing.seenSectionItems || {}) };
        for (const sec of ['poetry', 'prose', 'blog', 'store'] as const) {
          const mergedIds = Array.from(
            new Set([...(nextSeen[sec] || []), ...(cloudAcc.seenSectionItems[sec] || [])])
          ).slice(0, 500);
          if (mergedIds.length > 0) {
            nextSeen[sec] = mergedIds;
          }
        }
        if (Object.keys(nextSeen).length > 0) {
          existing.seenSectionItems = nextSeen;
        }
      }

      // Numeric stats
      if (typeof cloudAcc.totalTimeSeconds === 'number') {
        existing.totalTimeSeconds = Math.max(existing.totalTimeSeconds || 0, cloudAcc.totalTimeSeconds);
      }
      if (typeof cloudAcc.purchasesCount === 'number') {
        existing.purchasesCount = Math.max(existing.purchasesCount || 0, cloudAcc.purchasesCount);
      }

      // Uploaded avatars union
      if (Array.isArray(cloudAcc.uploadedAvatars) && cloudAcc.uploadedAvatars.length > 0) {
        existing.uploadedAvatars = Array.from(
          new Set([...(existing.uploadedAvatars || []), ...cloudAcc.uploadedAvatars])
        ).slice(0, 20);
      }

      // Scalar profile fields: apply only if cloud record is strictly newer
      if (cloudIsFresher) {
        if (cloudAcc.displayName) existing.displayName = cloudAcc.displayName;
        if (cloudAcc.email && !existing.email) existing.email = cloudAcc.email;
        if (typeof cloudAcc.emailVerified === 'boolean') existing.emailVerified = cloudAcc.emailVerified;
        if (cloudAcc.photoUrl) existing.photoUrl = cloudAcc.photoUrl;
        if (typeof cloudAcc.customAvatar === 'boolean') existing.customAvatar = cloudAcc.customAvatar;
        if (cloudAcc.googlePhotoUrl) existing.googlePhotoUrl = cloudAcc.googlePhotoUrl;
        if (cloudAcc.googleUid && !existing.googleUid) existing.googleUid = cloudAcc.googleUid;
        if (cloudAcc.passwordHash && !existing.passwordHash) existing.passwordHash = cloudAcc.passwordHash;
        if (cloudAcc.salt && !existing.salt) existing.salt = cloudAcc.salt;
        if (cloudAcc.donorChatText) existing.donorChatText = cloudAcc.donorChatText;
        if (typeof cloudAcc.blocked === 'boolean') existing.blocked = cloudAcc.blocked;
        if (cloudAcc.blockedAt) existing.blockedAt = cloudAcc.blockedAt;
        if (cloudAcc.blockedReason) existing.blockedReason = cloudAcc.blockedReason;
        if (cloudAcc.updatedAt) existing.updatedAt = cloudAcc.updatedAt;
      }

      const maxLastSeen = maxIsoTimestamp(existing.lastSeenAt, cloudAcc.lastSeenAt);
      if (maxLastSeen) existing.lastSeenAt = maxLastSeen;

      if (JSON.stringify(existing) !== beforeJson) {
        changed = true;
      }
    }

    if (pruneDbByResetTimestamps(db)) {
      changed = true;
    }
    if (reconcileSongLikesFromAccounts(db)) {
      changed = true;
    }

    return { ok: true, changed };
  } catch (err) {
    logFirestoreError('hydrateGuestAccountsFromFirestore', err);
    return { ok: false, changed: false };
  }
}

// ============================================================================
// Server-only paymentIntents collection (allow read, write: if false in rules)
// Covers Monobank acquiring invoices + Monobank Jar payment/donation intents.
// ============================================================================

export interface FirestorePaymentInvoiceIntent {
  docType: 'invoice';
  invoiceId: string;
  kind: 'store' | 'prose';
  orderCode: string;
  proseId?: string;
  productIds?: string[];
  amountUah: number;
  buyerName: string;
  buyerEmail: string;
  shipping?: unknown;
  guestUid?: string;
  status: string;
  failureReason?: string;
  finalizedOrderCode?: string;
  createdAtMs: number;
  expiresAtMs: number;
  updatedAtMs: number;
}

export interface FirestorePaymentJarIntent {
  docType: 'jar_intent';
  intentId: string;
  kind: 'donation' | 'prose' | 'store';
  jarId: string;
  baselineKopecks: number;
  proseId?: string;
  productIds?: string[];
  expectedAmountUah?: number;
  expectedAmountKopecks?: number;
  orderCode?: string;
  buyerName?: string;
  buyerEmail?: string;
  guestUid?: string;
  displayName?: string;
  photoUrl?: string;
  isAnonymous?: boolean;
  ipHash: string;
  checkTokenHash?: string;
  status: 'pending' | 'credited' | 'paid' | 'cancelled';
  creditedAmountUah?: number;
  donationId?: string;
  finalizedOrderCode?: string;
  createdAtMs: number;
  expiresAtMs: number;
  updatedAtMs: number;
}

export type FirestorePaymentIntentRecord =
  | FirestorePaymentInvoiceIntent
  | FirestorePaymentJarIntent;

function getPaymentIntentStatusRank(
  status: unknown,
  finalizedOrderCode?: unknown,
  donationId?: unknown
): number {
  if (
    (typeof finalizedOrderCode === 'string' && finalizedOrderCode.trim().length > 0) ||
    (typeof donationId === 'string' && donationId.trim().length > 0)
  ) {
    return 4;
  }
  const norm = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (norm === 'paid' || norm === 'credited' || norm === 'success') return 4;
  if (
    norm === 'failure' ||
    norm === 'failed' ||
    norm === 'cancelled' ||
    norm === 'expired' ||
    norm === 'reversed'
  ) {
    return 2;
  }
  if (norm === 'processing' || norm === 'hold') return 1;
  return 0;
}

function getPaymentIntentDocId(docType: 'invoice' | 'jar_intent', rawId: string): string | null {
  const safe = sanitizeId(rawId);
  if (!safe) return null;
  return docType === 'invoice' ? `inv__${safe}` : `jar__${safe}`;
}

function parsePaymentIntentFromFsDoc(doc: FsDocument): FirestorePaymentIntentRecord | null {
  const { id, data } = fromFsDocument(doc);
  const rawDocType =
    data.docType === 'invoice' || id.startsWith('inv__')
      ? 'invoice'
      : data.docType === 'jar_intent' || id.startsWith('jar__')
        ? 'jar_intent'
        : null;
  if (!rawDocType) return null;

  const updatedAtMs = Math.max(
    parseIsoTimestampMs(data.updatedAtMs),
    parseIsoTimestampMs(data.updatedAt),
    parseIsoTimestampMs(doc.updateTime),
    parseIsoTimestampMs(doc.createTime),
    0
  );

  const productIds = Array.isArray(data.productIds)
    ? (data.productIds as unknown[]).filter((v): v is string => typeof v === 'string' && v.length > 0)
    : undefined;

  if (rawDocType === 'invoice') {
    const invoiceId =
      typeof data.invoiceId === 'string' && data.invoiceId
        ? data.invoiceId
        : id.replace(/^inv__/, '');
    const orderCode = typeof data.orderCode === 'string' ? data.orderCode : '';
    if (!invoiceId || !orderCode) return null;

    let shipping: unknown;
    if (typeof data.shippingJson === 'string' && data.shippingJson.trim()) {
      try {
        shipping = JSON.parse(data.shippingJson);
      } catch {
        shipping = undefined;
      }
    }

    return {
      docType: 'invoice',
      invoiceId,
      kind: data.kind === 'prose' ? 'prose' : 'store',
      orderCode,
      ...(typeof data.proseId === 'string' && data.proseId ? { proseId: data.proseId } : {}),
      ...(productIds ? { productIds } : {}),
      amountUah: typeof data.amountUah === 'number' && Number.isFinite(data.amountUah) ? data.amountUah : 0,
      buyerName: typeof data.buyerName === 'string' ? data.buyerName : '',
      buyerEmail: typeof data.buyerEmail === 'string' ? data.buyerEmail : '',
      ...(shipping !== undefined ? { shipping } : {}),
      ...(typeof data.guestUid === 'string' && data.guestUid ? { guestUid: data.guestUid } : {}),
      status: typeof data.status === 'string' && data.status ? data.status : 'created',
      ...(typeof data.failureReason === 'string' && data.failureReason
        ? { failureReason: data.failureReason }
        : {}),
      ...(typeof data.finalizedOrderCode === 'string' && data.finalizedOrderCode
        ? { finalizedOrderCode: data.finalizedOrderCode }
        : {}),
      createdAtMs:
        typeof data.createdAtMs === 'number' && Number.isFinite(data.createdAtMs)
          ? data.createdAtMs
          : updatedAtMs,
      expiresAtMs:
        typeof data.expiresAtMs === 'number' && Number.isFinite(data.expiresAtMs)
          ? data.expiresAtMs
          : updatedAtMs + 3600_000,
      updatedAtMs,
    };
  }

  const intentId =
    typeof data.intentId === 'string' && data.intentId
      ? data.intentId
      : id.replace(/^jar__/, '');
  const jarId = typeof data.jarId === 'string' ? data.jarId : '';
  if (!intentId || !jarId) return null;

  const rawStatus = data.status;
  const status: FirestorePaymentJarIntent['status'] =
    rawStatus === 'credited' || rawStatus === 'paid' || rawStatus === 'cancelled'
      ? rawStatus
      : 'pending';

  return {
    docType: 'jar_intent',
    intentId,
    kind: data.kind === 'prose' ? 'prose' : data.kind === 'store' ? 'store' : 'donation',
    jarId,
    baselineKopecks:
      typeof data.baselineKopecks === 'number' && Number.isFinite(data.baselineKopecks)
        ? Math.round(data.baselineKopecks)
        : 0,
    ...(typeof data.proseId === 'string' && data.proseId ? { proseId: data.proseId } : {}),
    ...(productIds ? { productIds } : {}),
    ...(typeof data.expectedAmountUah === 'number' && Number.isFinite(data.expectedAmountUah)
      ? { expectedAmountUah: data.expectedAmountUah }
      : {}),
    ...(typeof data.expectedAmountKopecks === 'number' && Number.isFinite(data.expectedAmountKopecks)
      ? { expectedAmountKopecks: Math.round(data.expectedAmountKopecks) }
      : {}),
    ...(typeof data.orderCode === 'string' && data.orderCode ? { orderCode: data.orderCode } : {}),
    ...(typeof data.buyerName === 'string' && data.buyerName ? { buyerName: data.buyerName } : {}),
    ...(typeof data.buyerEmail === 'string' && data.buyerEmail ? { buyerEmail: data.buyerEmail } : {}),
    ...(typeof data.guestUid === 'string' && data.guestUid ? { guestUid: data.guestUid } : {}),
    ...(typeof data.displayName === 'string' && data.displayName
      ? { displayName: data.displayName }
      : {}),
    ...(typeof data.photoUrl === 'string' && data.photoUrl ? { photoUrl: data.photoUrl } : {}),
    ...(data.isAnonymous === true ? { isAnonymous: true } : {}),
    ipHash: typeof data.ipHash === 'string' ? data.ipHash : '',
    ...(typeof data.checkTokenHash === 'string' && data.checkTokenHash
      ? { checkTokenHash: data.checkTokenHash }
      : {}),
    status,
    ...(typeof data.creditedAmountUah === 'number' && Number.isFinite(data.creditedAmountUah)
      ? { creditedAmountUah: data.creditedAmountUah }
      : {}),
    ...(typeof data.donationId === 'string' && data.donationId ? { donationId: data.donationId } : {}),
    ...(typeof data.finalizedOrderCode === 'string' && data.finalizedOrderCode
      ? { finalizedOrderCode: data.finalizedOrderCode }
      : {}),
    createdAtMs:
      typeof data.createdAtMs === 'number' && Number.isFinite(data.createdAtMs)
        ? data.createdAtMs
        : updatedAtMs,
    expiresAtMs:
      typeof data.expiresAtMs === 'number' && Number.isFinite(data.expiresAtMs)
        ? data.expiresAtMs
        : updatedAtMs + 3600_000,
    updatedAtMs,
  };
}

export async function syncPaymentIntentToFirestore(
  record: FirestorePaymentIntentRecord,
  serverTokenOverride?: string
): Promise<boolean> {
  const urls = getBaseUrls();
  if (!urls) return true;

  const rawId = record.docType === 'invoice' ? record.invoiceId : record.intentId;
  const docId = getPaymentIntentDocId(record.docType, rawId);
  if (!docId) return false;

  const auth = await resolveServerOnlyAuthToken(serverTokenOverride);
  if (!auth) {
    logFirestoreError('syncPaymentIntentToFirestore', `Missing server token for ${docId}`);
    return false;
  }

  try {
    const existingResp = await fetchFsGet(`paymentIntents/${docId}`, auth.token);
    if (auth.isServerToken && (existingResp.status === 401 || existingResp.status === 403)) {
      markServerFirestoreTokenForbidden();
      logFirestoreError('syncPaymentIntentToFirestore', `Forbidden (${existingResp.status}) for ${docId}`);
      return false;
    }
    if (existingResp.status !== 200 && existingResp.status !== 404) {
      logFirestoreError('syncPaymentIntentToFirestore', `GET status ${existingResp.status} for ${docId}`);
      return false;
    }

    const localRank = getPaymentIntentStatusRank(
      record.status,
      record.finalizedOrderCode,
      record.docType === 'jar_intent' ? record.donationId : undefined
    );
    const localUpdatedAtMs = Number.isFinite(record.updatedAtMs) ? record.updatedAtMs : Date.now();

    if (existingResp.doc) {
      const existingParsed = parsePaymentIntentFromFsDoc(existingResp.doc);
      if (existingParsed) {
        const remoteRank = getPaymentIntentStatusRank(
          existingParsed.status,
          existingParsed.finalizedOrderCode,
          existingParsed.docType === 'jar_intent' ? existingParsed.donationId : undefined
        );
        if (
          remoteRank > localRank ||
          (remoteRank === localRank && existingParsed.updatedAtMs > localUpdatedAtMs)
        ) {
          // Never downgrade terminal payment status or overwrite fresher payment state
          return true;
        }
      }
    }

    const payloadObj: Record<string, unknown> =
      record.docType === 'invoice'
        ? {
            id: docId,
            docType: 'invoice',
            invoiceId: record.invoiceId,
            kind: record.kind,
            orderCode: record.orderCode,
            ...(record.proseId ? { proseId: record.proseId } : {}),
            ...(Array.isArray(record.productIds) ? { productIds: record.productIds } : {}),
            amountUah: record.amountUah,
            buyerName: record.buyerName,
            buyerEmail: record.buyerEmail,
            ...(record.shipping ? { shippingJson: JSON.stringify(record.shipping).slice(0, 10000) } : {}),
            ...(record.guestUid ? { guestUid: record.guestUid } : {}),
            status: record.status,
            ...(record.failureReason ? { failureReason: record.failureReason.slice(0, 500) } : {}),
            ...(record.finalizedOrderCode ? { finalizedOrderCode: record.finalizedOrderCode } : {}),
            createdAtMs: Math.round(record.createdAtMs),
            expiresAtMs: Math.round(record.expiresAtMs),
            updatedAtMs: Math.round(localUpdatedAtMs),
            updatedAt: new Date(localUpdatedAtMs).toISOString(),
          }
        : {
            id: docId,
            docType: 'jar_intent',
            intentId: record.intentId,
            kind: record.kind,
            jarId: record.jarId,
            baselineKopecks: Math.round(record.baselineKopecks),
            ...(record.proseId ? { proseId: record.proseId } : {}),
            ...(Array.isArray(record.productIds) ? { productIds: record.productIds } : {}),
            ...(typeof record.expectedAmountUah === 'number'
              ? { expectedAmountUah: record.expectedAmountUah }
              : {}),
            ...(typeof record.expectedAmountKopecks === 'number'
              ? { expectedAmountKopecks: Math.round(record.expectedAmountKopecks) }
              : {}),
            ...(record.orderCode ? { orderCode: record.orderCode } : {}),
            ...(record.buyerName ? { buyerName: record.buyerName } : {}),
            ...(record.buyerEmail ? { buyerEmail: record.buyerEmail } : {}),
            ...(record.guestUid ? { guestUid: record.guestUid } : {}),
            ...(record.displayName ? { displayName: record.displayName } : {}),
            ...(record.photoUrl ? { photoUrl: record.photoUrl } : {}),
            ...(record.isAnonymous ? { isAnonymous: true } : {}),
            ipHash: record.ipHash,
            ...(record.checkTokenHash ? { checkTokenHash: record.checkTokenHash } : {}),
            status: record.status,
            ...(typeof record.creditedAmountUah === 'number'
              ? { creditedAmountUah: record.creditedAmountUah }
              : {}),
            ...(record.donationId ? { donationId: record.donationId } : {}),
            ...(record.finalizedOrderCode ? { finalizedOrderCode: record.finalizedOrderCode } : {}),
            createdAtMs: Math.round(record.createdAtMs),
            expiresAtMs: Math.round(record.expiresAtMs),
            updatedAtMs: Math.round(localUpdatedAtMs),
            updatedAt: new Date(localUpdatedAtMs).toISOString(),
          };

    const res = await commitWritesDetailed(
      [
        {
          update: {
            name: `${urls.docRoot}/paymentIntents/${docId}`,
            fields: toFsFields(payloadObj),
          },
        },
      ],
      auth.token
    );
    if (!res.ok) {
      if (auth.isServerToken && (res.status === 401 || res.status === 403)) {
        markServerFirestoreTokenForbidden();
      }
      logFirestoreError('syncPaymentIntentToFirestore', `Commit failed (${res.status}) for ${docId}`);
    }
    return res.ok;
  } catch (err) {
    logFirestoreError('syncPaymentIntentToFirestore', err);
    return false;
  }
}

export async function hydratePaymentIntentsFromFirestore(
  serverTokenOverride?: string
): Promise<{ ok: boolean; records: FirestorePaymentIntentRecord[] }> {
  const urls = getBaseUrls();
  if (!urls) return { ok: true, records: [] };
  const auth = await resolveServerOnlyAuthToken(serverTokenOverride);
  if (!auth) {
    logFirestoreError('hydratePaymentIntentsFromFirestore', 'Missing server token');
    return { ok: false, records: [] };
  }

  try {
    const listRes = await fetchFsList('paymentIntents', auth.token);
    if (auth.isServerToken && (listRes.status === 401 || listRes.status === 403)) {
      markServerFirestoreTokenForbidden();
      logFirestoreError('hydratePaymentIntentsFromFirestore', `Forbidden (${listRes.status})`);
      return { ok: false, records: [] };
    }
    if (!listRes.ok) {
      logFirestoreError('hydratePaymentIntentsFromFirestore', `List failed (${listRes.status})`);
      return { ok: false, records: [] };
    }

    const records = listRes.docs
      .map(parsePaymentIntentFromFsDoc)
      .filter((item): item is FirestorePaymentIntentRecord => Boolean(item));
    return { ok: true, records };
  } catch (err) {
    logFirestoreError('hydratePaymentIntentsFromFirestore', err);
    return { ok: false, records: [] };
  }
}

export async function anonymizePaymentIntentsInFirestore(
  targetUids: string[],
  emailNorm?: string,
  serverTokenOverride?: string
): Promise<boolean> {
  const urls = getBaseUrls();
  if (!urls) return true;
  const uidSet = new Set(targetUids.map((u) => u.trim()).filter(Boolean));
  const cleanEmail = typeof emailNorm === 'string' ? emailNorm.trim().toLowerCase() : '';
  if (uidSet.size === 0 && !cleanEmail) return true;

  const { ok, records } = await hydratePaymentIntentsFromFirestore(serverTokenOverride);
  if (!ok) return false;

  const nowMs = Date.now();
  let allOk = true;
  for (const rec of records) {
    const matchesUid = Boolean(rec.guestUid && uidSet.has(rec.guestUid));
    const matchesEmail = Boolean(cleanEmail && rec.buyerEmail && rec.buyerEmail.trim().toLowerCase() === cleanEmail);
    if (!matchesUid && !matchesEmail) continue;

    if (rec.docType === 'invoice') {
      const updated: FirestorePaymentInvoiceIntent = {
        ...rec,
        guestUid: undefined,
        buyerName: 'Видалений акаунт',
        buyerEmail: '',
        shipping: undefined,
        updatedAtMs: Math.max(nowMs, rec.updatedAtMs + 1),
      };
      if (!(await syncPaymentIntentToFirestore(updated, serverTokenOverride))) {
        allOk = false;
      }
    } else {
      const updated: FirestorePaymentJarIntent = {
        ...rec,
        guestUid: undefined,
        buyerName: 'Видалений акаунт',
        buyerEmail: undefined,
        displayName: 'Видалений користувач',
        photoUrl: undefined,
        isAnonymous: true,
        updatedAtMs: Math.max(nowMs, rec.updatedAtMs + 1),
      };
      if (!(await syncPaymentIntentToFirestore(updated, serverTokenOverride))) {
        allOk = false;
      }
    }
  }
  return allOk;
}

export * from './firestoreStubs.ts';
