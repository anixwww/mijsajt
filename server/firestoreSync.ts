import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  SiteDatabase,
  GuestAccountRecord,
  RawProseWork,
  RawStoreProduct,
  RawSong,
  RawSongCollection,
  SongSubmissionRecord,
  MonobankJarWatermark,
} from './seedData.ts';
import type { ChatSystemNewsKind, OrderRecord, ProseChapter, ReviewItem } from '../src/types.ts';

// ============================================================================
// Firestore Sync State & Configuration
// ============================================================================

export const cloudSyncState = {
  publicHydrated: false,
  communityHydrated: false,
  communityHydratedAtMs: 0,
  cloudConfigExists: false,
  adminSecretsHydrated: false,
  ordersHydrationRevision: 0,
  cloudConfigVerification: 'unknown' as 'unknown' | 'verified_exists' | 'verified_absent' | 'error',
  hydratedSlices: new Set<string>(),
  lastSyncAt: null as string | null,
  lastSyncOk: null as boolean | null,
  lastSyncError: null as string | null,
};

let serverTokenForbidden = false;
let cachedMetadataToken: { token: string; expiresAtMs: number } | null = null;
let cachedConfigUrls: { project: string; databaseId: string; docRoot: string; httpDocRoot: string } | null | undefined;
let cachedAppletConfig: { projectId?: string; firestoreDatabaseId?: string; storageBucket?: string } | null = null;
let configUrlsLoadedFromDisk = false;

let quotaBlockedUntilMs = 0;
let lastQuotaErrorAt: string | null = null;
let lastQuotaError: string | null = null;
const QUOTA_COOLDOWN_MS = 15 * 60 * 1000;
const COLLECTION_CACHE_TTL_MS = 5 * 60 * 1000;

interface CachedCollectionEntry {
  fetchedAtMs: number;
  docIds: Set<string>;
  immutableById: Map<string, Record<string, any>>;
  createdAtById: Map<string, any>;
  lastCommittedHashById: Map<string, string>;
}

const collectionDiffCache = new Map<string, CachedCollectionEntry>();

let pendingPublicCatalogHydration: Promise<boolean> | null = null;
let pendingCommunityHydration: Promise<boolean> | null = null;
let pendingAdminSecretsHydration: Promise<boolean> | null = null;
let lastDonationsRefreshMs = 0;
const pendingAdminCollectionHydrations = new WeakMap<SiteDatabase, Map<string, Promise<boolean>>>();

function dedupeAdminCollectionHydration(
  db: SiteDatabase,
  key: string,
  hydrate: () => Promise<boolean>
): Promise<boolean> {
  let pending = pendingAdminCollectionHydrations.get(db);
  if (!pending) {
    pending = new Map();
    pendingAdminCollectionHydrations.set(db, pending);
  }
  const existing = pending.get(key);
  if (existing) return existing;
  const request = hydrate().finally(() => pending?.delete(key));
  pending.set(key, request);
  return request;
}

interface QueuedSyncRequest {
  db: SiteDatabase;
  idToken: string;
  adminUid: string;
  slices?: string[];
}

let pendingQueuedTimer: ReturnType<typeof setTimeout> | null = null;
let pendingQueuedPayload: QueuedSyncRequest | null = null;
let activeSyncPromise: Promise<boolean> | null = null;
let syncInProgress = false;

const deletedReviewIdsQueue = new Set<string>();
let firestoreWriteQueue: Promise<unknown> = Promise.resolve();

function withFirestoreWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = firestoreWriteQueue.then(fn, fn);
  firestoreWriteQueue = run.catch(() => {});
  return run;
}

function invalidateCollectionDiffCache(collection: string): void {
  collectionDiffCache.delete(collection);
}

function fsFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const custom = (globalThis as { __testFirestoreFetch?: typeof fetch }).__testFirestoreFetch;
  return (custom || fetch)(input, init);
}

function loadFirebaseAppletConfig(): { projectId?: string; firestoreDatabaseId?: string; storageBucket?: string } | null {
  const candidates = [
    path.join(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'firebase-applet-config.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const raw = fs.readFileSync(candidate, 'utf-8');
      const parsed = JSON.parse(raw) as { projectId?: string; firestoreDatabaseId?: string; storageBucket?: string };
      if (parsed && parsed.projectId) {
        return parsed;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function getFirebaseStorageBucket(): string {
  if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) return '';
  return String(process.env.FIREBASE_STORAGE_BUCKET || cachedAppletConfig?.storageBucket || '').trim();
}

async function uploadFirebaseStorageObject(
  bucket: string,
  objectPath: string,
  mimeType: string,
  buffer: Buffer,
  token: string
): Promise<boolean> {
  const url = new URL(`https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o`);
  url.searchParams.set('uploadType', 'media');
  url.searchParams.set('name', objectPath);
  try {
    const res = await fsFetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': mimeType },
      body: new Uint8Array(buffer),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function loadFirebaseStorageObject(
  bucket: string,
  objectPath: string,
  token: string
): Promise<{ mimeType: string; buffer: Buffer } | null> {
  const url = new URL(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectPath)}`);
  url.searchParams.set('alt', 'media');
  try {
    const res = await fsFetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    return {
      mimeType: res.headers.get('content-type') || 'application/octet-stream',
      buffer: Buffer.from(await res.arrayBuffer()),
    };
  } catch {
    return null;
  }
}

async function deleteFirebaseStorageObject(bucket: string, objectPath: string, token: string): Promise<void> {
  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectPath)}`;
  await fsFetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
}

function getBaseUrls(): {
  project: string;
  databaseId: string;
  docRoot: string;
  httpDocRoot: string;
} | null {
  if (!configUrlsLoadedFromDisk) {
    configUrlsLoadedFromDisk = true;
    cachedAppletConfig = loadFirebaseAppletConfig();
  }

  const envProject =
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GCP_PROJECT ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    '';
  const envDb = process.env.FIRESTORE_DATABASE_ID || '';

  if (envProject.trim()) {
    const project = envProject.trim();
    const databaseId =
      envDb.trim() || cachedAppletConfig?.firestoreDatabaseId?.trim() || '(default)';
    const docRoot = `projects/${project}/databases/${databaseId}/documents`;
    return {
      project,
      databaseId,
      docRoot,
      httpDocRoot: `https://firestore.googleapis.com/v1/${docRoot}`,
    };
  }

  if (cachedConfigUrls !== undefined) {
    if (envDb.trim() && cachedConfigUrls) {
      const databaseId = envDb.trim();
      const docRoot = `projects/${cachedConfigUrls.project}/databases/${databaseId}/documents`;
      return {
        project: cachedConfigUrls.project,
        databaseId,
        docRoot,
        httpDocRoot: `https://firestore.googleapis.com/v1/${docRoot}`,
      };
    }
    return cachedConfigUrls;
  }

  if (cachedAppletConfig?.projectId) {
    const project = cachedAppletConfig.projectId.trim();
    const databaseId = envDb.trim() || cachedAppletConfig.firestoreDatabaseId?.trim() || '(default)';
    const docRoot = `projects/${project}/databases/${databaseId}/documents`;
    cachedConfigUrls = {
      project,
      databaseId,
      docRoot,
      httpDocRoot: `https://firestore.googleapis.com/v1/${docRoot}`,
    };
  } else {
    cachedConfigUrls = null;
  }
  return cachedConfigUrls;
}

export function isFirestorePersistenceActive(): boolean {
  if (!getBaseUrls()) return false;
  if (process.env.NODE_TEST_CONTEXT) {
    return (
      process.env.ENABLE_FIRESTORE_IN_TESTS === '1' ||
      Boolean((globalThis as { __testFirestoreFetch?: unknown }).__testFirestoreFetch)
    );
  }
  return true;
}

export function isFirestoreQuotaBlocked(): boolean {
  return quotaBlockedUntilMs > Date.now();
}

export function clearFirestoreCollectionCache(): void {
  collectionDiffCache.clear();
}

function extractCleanFirestoreError(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: unknown; status?: unknown };
      message?: unknown;
    };
    const msg =
      typeof parsed?.error?.message === 'string'
        ? parsed.error.message
        : typeof parsed?.message === 'string'
          ? parsed.message
          : trimmed;
    return msg.replace(/\s+/g, ' ').trim().slice(0, 260);
  } catch {
    return trimmed.replace(/\s+/g, ' ').trim().slice(0, 260);
  }
}

function recordQuotaExhausted(context: string, detail?: string): void {
  const wasBlocked = isFirestoreQuotaBlocked();
  quotaBlockedUntilMs = Date.now() + QUOTA_COOLDOWN_MS;
  lastQuotaErrorAt = new Date().toISOString();
  const cleanDetail = detail ? extractCleanFirestoreError(detail) : '';
  lastQuotaError = cleanDetail
    ? `${context}: ${cleanDetail}`.slice(0, 280)
    : `${context}: Firestore quota exceeded (HTTP 429)`;
  cloudSyncState.lastSyncError = lastQuotaError;
  if (!wasBlocked && process.env.NODE_ENV !== 'test' && !process.env.NODE_TEST_CONTEXT) {
    console.warn(`[FirestoreSync] ${lastQuotaError}`);
  }
}

export function getFirestoreSyncStatus() {
  const quotaBlocked = isFirestoreQuotaBlocked();
  return {
    cloudConfigExists: cloudSyncState.cloudConfigExists,
    cloudConfigVerification: cloudSyncState.cloudConfigVerification,
    publicHydrated: cloudSyncState.publicHydrated,
    adminSecretsHydrated: cloudSyncState.adminSecretsHydrated,
    lastSyncAt: cloudSyncState.lastSyncAt,
    lastSyncOk: cloudSyncState.lastSyncOk,
    lastSyncError: cloudSyncState.lastSyncError,
    pendingQueued: pendingQueuedTimer !== null || pendingQueuedPayload !== null || syncInProgress,
    quotaBlocked,
    quotaBlockedUntil: quotaBlocked ? new Date(quotaBlockedUntilMs).toISOString() : null,
    lastQuotaErrorAt,
    lastQuotaError,
    serverTokenForbidden,
  };
}

export function markCatalogAuthoritativeFromSqlite(): void {
  cloudSyncState.publicHydrated = true;
  cloudSyncState.communityHydrated = true;
  cloudSyncState.communityHydratedAtMs = Date.now();
  cloudSyncState.adminSecretsHydrated = true;
}

export function setFirestoreSyncFetchForTest(fn: typeof fetch | null): void {
  (globalThis as { __testFirestoreFetch?: typeof fetch | null }).__testFirestoreFetch = fn;
}

export function resetFirestoreSyncStateForTest(): void {
  if (pendingQueuedTimer) {
    clearTimeout(pendingQueuedTimer);
    pendingQueuedTimer = null;
  }
  pendingQueuedPayload = null;
  activeSyncPromise = null;
  syncInProgress = false;
  pendingPublicCatalogHydration = null;
  pendingCommunityHydration = null;
  pendingAdminSecretsHydration = null;
  lastDonationsRefreshMs = 0;
  serverTokenForbidden = false;
  cachedMetadataToken = null;
  quotaBlockedUntilMs = 0;
  lastQuotaErrorAt = null;
  lastQuotaError = null;
  collectionDiffCache.clear();
  analyticsDocHashes.clear();
  analyticsRemoteChunkCount = 0;
  analyticsPendingDb = null;
  analyticsActiveSync = null;
  if (analyticsSyncTimer) {
    clearTimeout(analyticsSyncTimer);
    analyticsSyncTimer = null;
  }
  deletedReviewIdsQueue.clear();
  cloudSyncState.publicHydrated = false;
  cloudSyncState.communityHydrated = false;
  cloudSyncState.communityHydratedAtMs = 0;
  cloudSyncState.cloudConfigExists = false;
  cloudSyncState.adminSecretsHydrated = false;
  cloudSyncState.ordersHydrationRevision = 0;
  cloudSyncState.cloudConfigVerification = 'unknown';
  cloudSyncState.hydratedSlices.clear();
  cloudSyncState.lastSyncAt = null;
  cloudSyncState.lastSyncOk = null;
  cloudSyncState.lastSyncError = null;
}

// ============================================================================
// Low-level Firestore REST Helpers
// ============================================================================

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

function sanitizeCompositeId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 300);
}

function sanitizeHttpUrl(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, maxLen);
  return /^https?:\/\/.+/i.test(trimmed) ? trimmed : '';
}

function sanitizeMediaUrl(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, maxLen);
  if (!trimmed) return '';
  if (
    /^https?:\/\/.+/i.test(trimmed) ||
    /^\/(uploads|src\/assets)\/.+/.test(trimmed) ||
    /^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,.+/i.test(trimmed)
  ) {
    return trimmed;
  }
  return '';
}

function parseFsValue(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('nullValue' in val) return null;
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
    if (!Number.isFinite(val)) return { integerValue: '0' };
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

function markServerFirestoreTokenForbidden(): void {
  serverTokenForbidden = true;
  cachedMetadataToken = null;
}

export async function getServerFirestoreAccessToken(): Promise<string | null> {
  if (serverTokenForbidden) return null;
  const envToken = (process.env.FIRESTORE_ACCESS_TOKEN || process.env.GOOGLE_ACCESS_TOKEN || '').trim();
  if (envToken) return envToken;

  const nowMs = Date.now();
  if (cachedMetadataToken && cachedMetadataToken.expiresAtMs > nowMs + 60_000) {
    return cachedMetadataToken.token;
  }

  try {
    const res = await fsFetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: AbortSignal.timeout(1500),
      }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (typeof json.access_token === 'string' && json.access_token.trim()) {
      const expiresInSec = typeof json.expires_in === 'number' ? json.expires_in : 300;
      cachedMetadataToken = {
        token: json.access_token.trim(),
        expiresAtMs: nowMs + Math.max(60, expiresInSec) * 1000,
      };
      return cachedMetadataToken.token;
    }
  } catch {
    // Metadata server unavailable locally or in unit tests
  }
  return null;
}

async function resolveServerOnlyAuthToken(
  override?: string
): Promise<{ token: string; isServerToken: boolean } | null> {
  const serverTok = await getServerFirestoreAccessToken();
  if (serverTok) {
    return { token: serverTok, isServerToken: true };
  }
  if (override && override.trim()) {
    return { token: override.trim(), isServerToken: false };
  }
  return null;
}

async function runWithServerOrOverrideAuth<T>(
  override: string | undefined,
  attempt: (auth: { token: string; isServerToken: boolean }) => Promise<{
    ok: boolean;
    status: number;
    value: T;
  }>
): Promise<{ ok: boolean; status: number; value: T; usedFallback?: boolean } | null> {
  const auth = await resolveServerOnlyAuthToken(override);
  if (!auth) return null;
  const first = await attempt(auth);
  if (!first.ok && auth.isServerToken && (first.status === 401 || first.status === 403)) {
    markServerFirestoreTokenForbidden();
    const fallbackToken = typeof override === 'string' ? override.trim() : '';
    if (fallbackToken && fallbackToken !== auth.token) {
      const second = await attempt({ token: fallbackToken, isServerToken: false });
      return { ok: second.ok, status: second.status, value: second.value, usedFallback: true };
    }
  }
  return { ok: first.ok, status: first.status, value: first.value, usedFallback: false };
}

async function resolveFirestoreWriteToken(fallback?: string): Promise<string> {
  return (await getServerFirestoreAccessToken()) || fallback || '';
}

function logFirestoreError(context: string, err: unknown): void {
  if (process.env.NODE_ENV !== 'test' && !process.env.NODE_TEST_CONTEXT) {
    console.error(`[FirestoreSync] ${context}:`, err);
  }
}

async function fetchFsGet(
  docPath: string,
  token?: string | null
): Promise<{ status: number; doc?: FsDocument; ok: boolean }> {
  const urls = getBaseUrls();
  if (!urls) return { status: 404, ok: false };
  if (isFirestoreQuotaBlocked()) return { status: 429, ok: false };
  const cleanPath = docPath.replace(/^\/+/, '');
  const url = `${urls.httpDocRoot}/${cleanPath}`;
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  try {
    const res = await fsFetch(url, { headers });
    if (res.status === 429) {
      const errText = await res.text().catch(() => '');
      recordQuotaExhausted(`GET ${cleanPath}`, errText);
      return { status: 429, ok: false };
    }
    if (res.status === 404) return { status: 404, ok: false };
    if (!res.ok) return { status: res.status, ok: false };
    const data = (await res.json()) as FsDocument;
    return { status: 200, doc: data, ok: true };
  } catch {
    return { status: 500, ok: false };
  }
}

async function fetchPublicFsGet(
  docPath: string,
  auth?: { token: string; isServerToken: boolean } | null
): Promise<{ status: number; doc?: FsDocument; ok: boolean }> {
  const res = await fetchFsGet(docPath, auth?.token || null);
  if (auth?.isServerToken && (res.status === 401 || res.status === 403)) {
    markServerFirestoreTokenForbidden();
    return fetchFsGet(docPath, null);
  }
  return res;
}

async function fetchFsList(
  collection: string,
  token?: string | null,
  options?: { limit?: number; whereEqual?: { field: string; value: string } }
): Promise<{ status: number; docs: FsDocument[]; ok: boolean }> {
  const urls = getBaseUrls();
  if (!urls) return { status: 404, docs: [], ok: false };
  if (isFirestoreQuotaBlocked()) return { status: 429, docs: [], ok: false };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const queryUrl = `${urls.httpDocRoot}:runQuery`;
    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId: collection }],
    };
    if (options?.whereEqual) {
      structuredQuery.where = {
        fieldFilter: {
          field: { fieldPath: options.whereEqual.field },
          op: 'EQUAL',
          value: { stringValue: options.whereEqual.value },
        },
      };
    }
    if (options?.limit && options.limit > 0) {
      structuredQuery.limit = options.limit;
    }
    const res = await fsFetch(queryUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ structuredQuery }),
    });
    if (res.status === 429) {
      const errText = await res.text().catch(() => '');
      recordQuotaExhausted(`runQuery ${collection}`, errText);
      return { status: 429, docs: [], ok: false };
    }
    if (res.ok) {
      const arr = (await res.json()) as unknown;
      if (Array.isArray(arr)) {
        const docs = arr.map((item: any) => item?.document).filter(Boolean) as FsDocument[];
        return { status: 200, docs, ok: true };
      }
    }
    if (res.status === 401 || res.status === 403) {
      return { status: res.status, docs: [], ok: false };
    }

    if (options?.whereEqual) return { status: res.status, docs: [], ok: false };

    const listHeaders: Record<string, string> = {};
    if (token) listHeaders.Authorization = `Bearer ${token}`;
    const collectedDocs: FsDocument[] = [];
    let pageToken = '';
    const maxLimit = options?.limit && options.limit > 0 ? options.limit : 0;
    for (let page = 0; page < 20; page += 1) {
      const pageQuery = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
      const listRes = await fsFetch(`${urls.httpDocRoot}/${collection}?pageSize=500${pageQuery}`, {
        headers: listHeaders,
      });
      if (listRes.status === 429) {
        const errText = await listRes.text().catch(() => '');
        recordQuotaExhausted(`LIST ${collection}`, errText);
        return { status: 429, docs: [], ok: false };
      }
      if (listRes.status === 404 && page === 0) return { status: 404, docs: [], ok: true };
      if (!listRes.ok) {
        return collectedDocs.length > 0
          ? { status: 200, docs: collectedDocs, ok: true }
          : { status: listRes.status, docs: [], ok: false };
      }
      const data = (await listRes.json()) as { documents?: FsDocument[]; nextPageToken?: string };
      if (Array.isArray(data.documents) && data.documents.length > 0) {
        collectedDocs.push(...data.documents);
      }
      if (maxLimit > 0 && collectedDocs.length >= maxLimit) {
        return { status: 200, docs: collectedDocs.slice(0, maxLimit), ok: true };
      }
      if (typeof data.nextPageToken === 'string' && data.nextPageToken) {
        pageToken = data.nextPageToken;
      } else {
        break;
      }
    }
    return { status: 200, docs: collectedDocs, ok: true };
  } catch {
    return { status: 500, docs: [], ok: false };
  }
}

async function fetchPublicFsList(
  collection: string,
  auth?: { token: string; isServerToken: boolean } | null,
  options?: { limit?: number }
): Promise<{ status: number; docs: FsDocument[]; ok: boolean }> {
  const res = await fetchFsList(collection, auth?.token || null, options);
  if (auth?.isServerToken && (res.status === 401 || res.status === 403)) {
    markServerFirestoreTokenForbidden();
    return fetchFsList(collection, null, options);
  }
  return res;
}

async function commitWritesDetailed(
  writes: any[],
  token: string
): Promise<{ status: number; ok: boolean; errorText?: string }> {
  const urls = getBaseUrls();
  if (!urls) return { status: 200, ok: true };
  if (writes.length === 0) return { status: 200, ok: true };
  if (isFirestoreQuotaBlocked()) {
    return { status: 429, ok: false, errorText: lastQuotaError || 'Firestore quota cooldown active' };
  }
  const url = `${urls.httpDocRoot}:commit`;

  const BATCH_SIZE = 200;
  for (let i = 0; i < writes.length; i += BATCH_SIZE) {
    const batch = writes.slice(i, i + BATCH_SIZE);
    try {
      const res = await fsFetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ writes: batch }),
      });
      if (!res.ok) {
        const errorText = await res.text().catch(() => '');
        const cleanError = extractCleanFirestoreError(errorText);
        if (res.status === 429) {
          recordQuotaExhausted('commitWrites', cleanError);
        }
        return { status: res.status, ok: false, errorText: cleanError };
      }
    } catch (err) {
      return {
        status: 500,
        ok: false,
        errorText: err instanceof Error ? err.message : String(err),
      };
    }
  }
  return { status: 200, ok: true };
}

function buildUpdateWithServerUpdatedAt(
  docName: string,
  fieldsObj: Record<string, any>,
  options?: { timestampCreatedAtField?: any; transformCreatedAt?: boolean; updateMaskFieldPaths?: string[] }
): Record<string, any> {
  const fields = toFsFields(fieldsObj);
  const updateTransforms: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }> = [
    { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
  ];
  if (options?.timestampCreatedAtField) {
    fields.createdAt = options.timestampCreatedAtField;
  } else if (options?.transformCreatedAt) {
    updateTransforms.push({ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' });
  }
  return {
    update: {
      name: docName,
      fields,
    },
    ...(options?.updateMaskFieldPaths ? { updateMask: { fieldPaths: options.updateMaskFieldPaths } } : {}),
    updateTransforms,
  };
}

// ============================================================================
// Songs & Collection-Track Like Key Helpers
// ============================================================================

export function buildCollectionTrackLikeKey(arg1: string, arg2?: string, arg3?: string): string {
  if (arg2 === undefined && arg3 === undefined) {
    const sanitized = sanitizeId(arg1);
    if (sanitized.length <= 122) {
      return `ctrk__${sanitized}`;
    }
    const hash12 = crypto.createHash('sha256').update(String(arg1)).digest('hex').slice(0, 12);
    return `ctrk__${sanitized.slice(0, 109)}_${hash12}`;
  }
  return `${arg1}:${sanitizeId(arg2 || '')}:${sanitizeId(arg3 || '')}`;
}

export function reconcileSongLikesFromAccounts(db: SiteDatabase): boolean {
  if (!db) return false;
  if (!db.songLikes || typeof db.songLikes !== 'object' || Array.isArray(db.songLikes)) {
    db.songLikes = {};
  }

  let changed = false;
  const catalogKeyToId = new Map<string, string>();
  for (const s of db.songs || []) {
    if (!s?.id) continue;
    if (s.soundcloudUrl) {
      catalogKeyToId.set(buildCollectionTrackLikeKey(s.soundcloudUrl), s.id);
      const legacyTruncated = `ctrk__${sanitizeId(s.soundcloudUrl)}`.slice(0, 128);
      if (!catalogKeyToId.has(legacyTruncated)) {
        catalogKeyToId.set(legacyTruncated, s.id);
      }
    }
  }

  const desiredBySongId = new Map<string, Set<string>>();
  for (const [rawKey, rawUids] of Object.entries(db.songLikes)) {
    const safeKey = sanitizeId(rawKey);
    if (!safeKey || !Array.isArray(rawUids)) continue;
    const mappedKey = catalogKeyToId.get(safeKey) || safeKey;
    if (mappedKey !== rawKey) changed = true;
    let set = desiredBySongId.get(mappedKey);
    if (!set) {
      set = new Set<string>();
      desiredBySongId.set(mappedKey, set);
    }
    for (const u of rawUids) {
      if (typeof u === 'string' && u.trim()) set.add(u.trim());
    }
  }

  for (const acc of db.guestAccounts || []) {
    if (!acc?.uid || acc.blocked) continue;
    if (!Array.isArray(acc.likedSongIds) || acc.likedSongIds.length === 0) continue;

    let accChanged = false;
    const mappedAccLikes: string[] = [];
    for (const rawSongId of acc.likedSongIds) {
      const safeId = sanitizeId(rawSongId);
      if (!safeId) continue;
      const targetId = catalogKeyToId.get(safeId) || safeId;
      if (targetId !== rawSongId) accChanged = true;
      if (!mappedAccLikes.includes(targetId)) {
        mappedAccLikes.push(targetId);
      }
      let set = desiredBySongId.get(targetId);
      if (!set) {
        set = new Set<string>();
        desiredBySongId.set(targetId, set);
      }
      set.add(acc.uid);
    }
    if (accChanged) {
      acc.likedSongIds = mappedAccLikes.slice(0, 500);
      changed = true;
    }
  }

  for (const [songId, uidSet] of desiredBySongId.entries()) {
    const nextList = Array.from(uidSet);
    const prevList = Array.isArray(db.songLikes[songId]) ? db.songLikes[songId] : [];
    if (
      nextList.length !== prevList.length ||
      nextList.some((u, idx) => prevList[idx] !== u)
    ) {
      if (nextList.length > 0) {
        db.songLikes[songId] = nextList;
      } else {
        delete db.songLikes[songId];
      }
      changed = true;
    }
  }

  for (const rawKey of Object.keys(db.songLikes)) {
    const safeKey = sanitizeId(rawKey);
    const mapped = catalogKeyToId.get(safeKey) || safeKey;
    if (mapped !== rawKey) {
      delete db.songLikes[rawKey];
      changed = true;
    }
  }

  return changed;
}

// ============================================================================
// Reset Cutoff Pruning
// ============================================================================

function pruneDbByResetTimestamps(db: SiteDatabase): boolean {
  let changed = false;
  const resetMs = parseIsoTimestampMs(db.activityResetAt);
  const chatCutoffIso = maxIsoTimestamp(db.chatClearedAt, db.activityResetAt);
  const chatCutoffMs = parseIsoTimestampMs(chatCutoffIso);

  if (chatCutoffMs > 0 && Array.isArray(db.chatMessages)) {
    const filtered = db.chatMessages.filter((msg) => {
      const ts = parseIsoTimestampMs(msg?.createdAt);
      return ts > chatCutoffMs;
    });
    if (filtered.length !== db.chatMessages.length) {
      db.chatMessages = filtered;
      changed = true;
    }
  }

  if (resetMs > 0) {
    if (Array.isArray(db.donations)) {
      const filteredDonations = db.donations.filter(
        (d) => parseIsoTimestampMs(d?.donatedAt) > resetMs
      );
      if (filteredDonations.length !== db.donations.length) {
        db.donations = filteredDonations;
        changed = true;
      }
    }
    if (Array.isArray(db.reviews)) {
      const filteredReviews = db.reviews.filter(
        (r) => parseIsoTimestampMs(r?.createdAt) > resetMs
      );
      if (filteredReviews.length !== db.reviews.length) {
        db.reviews = filteredReviews;
        changed = true;
      }
    }
    for (const acc of db.guestAccounts || []) {
      const accTouchMs = Math.max(
        parseIsoTimestampMs(acc.lastSeenAt),
        parseIsoTimestampMs(acc.updatedAt),
        parseIsoTimestampMs(acc.createdAt)
      );
      if (accTouchMs > 0 && accTouchMs <= resetMs) {
        if (
          (acc.purchasesCount || 0) > 0 ||
          (acc.totalTimeSeconds || 0) > 0 ||
          acc.donorChatText ||
          (acc.likedPoemIds?.length || 0) > 0 ||
          (acc.likedSongIds?.length || 0) > 0
        ) {
          acc.purchasesCount = 0;
          acc.totalTimeSeconds = 0;
          acc.donorChatText = undefined;
          acc.likedPoemIds = [];
          acc.likedSongIds = [];
          changed = true;
        }
      }
    }
  }

  const deletedSet = new Set(Array.isArray(db.deletedReviewIds) ? db.deletedReviewIds : []);
  if (deletedSet.size > 0 && Array.isArray(db.reviews)) {
    const filteredReviews = db.reviews.filter((r) => r && !deletedSet.has(r.id));
    if (filteredReviews.length !== db.reviews.length) {
      db.reviews = filteredReviews;
      changed = true;
    }
  }

  return changed;
}

// ============================================================================
// Converters: DB Entities <-> Firestore Documents (Strict firestore.rules match)
// ============================================================================

function songToFsObj(song: RawSong, order: number): Record<string, any> | null {
  const id = sanitizeId(song.id);
  const soundcloudUrl = sanitizeHttpUrl(song.soundcloudUrl, 500);
  const embedTargetUrl = sanitizeHttpUrl(song.embedTargetUrl || song.soundcloudUrl, 600);
  if (!id || !soundcloudUrl || !embedTargetUrl) return null;
  const artworkUrl = sanitizeMediaUrl(song.artworkUrl, 500);
  const addedAt =
    typeof song.addedAt === 'string' && song.addedAt.length >= 10
      ? song.addedAt.slice(0, 64)
      : new Date().toISOString();
  return {
    id,
    title: (String(song.title || 'Без назви').trim() || 'Без назви').slice(0, 200),
    artist: (String(song.artist || 'Невідомий виконавець').trim() || 'Невідомий виконавець').slice(0, 140),
    soundcloudUrl,
    embedTargetUrl,
    ...(artworkUrl ? { artworkUrl } : {}),
    addedAt,
    order: Math.max(0, Math.min(100000, Math.round(order))),
  };
}

function songFromFsDoc(doc: FsDocument): RawSong | null {
  const { id, data } = fromFsDocument(doc);
  const songId = sanitizeId(typeof data.id === 'string' && data.id ? data.id : id);
  const soundcloudUrl = sanitizeHttpUrl(data.soundcloudUrl, 500);
  if (!songId || !soundcloudUrl) return null;
  const embedTargetUrl = sanitizeHttpUrl(data.embedTargetUrl, 600) || soundcloudUrl;
  const artworkUrl = sanitizeMediaUrl(data.artworkUrl, 500);
  return {
    id: songId,
    title: typeof data.title === 'string' && data.title ? data.title : 'Без назви',
    artist: typeof data.artist === 'string' && data.artist ? data.artist : 'Невідомий виконавець',
    soundcloudUrl,
    embedTargetUrl,
    ...(artworkUrl ? { artworkUrl } : {}),
    addedAt:
      typeof data.addedAt === 'string' && data.addedAt.length >= 10
        ? data.addedAt
        : doc.createTime || new Date().toISOString(),
  };
}

function songCollectionToFsObj(col: RawSongCollection, order: number): Record<string, any> | null {
  const id = sanitizeId(col.id);
  if (!id) return null;
  const title = typeof col.title === 'string' && col.title.trim() ? col.title.trim().slice(0, 160) : undefined;
  const text = typeof col.text === 'string' ? col.text.slice(0, 6000) : '';
  const photos = Array.isArray(col.photos)
    ? col.photos.map((u) => sanitizeMediaUrl(u, 1000)).filter(Boolean).slice(0, 12)
    : [];
  const tracks = Array.isArray(col.tracks)
    ? col.tracks
        .map((t) => {
          const tId = sanitizeId(t?.id);
          const scUrl = sanitizeHttpUrl(t?.soundcloudUrl, 500);
          const embUrl = sanitizeHttpUrl(t?.embedTargetUrl || t?.soundcloudUrl, 600);
          if (!tId || !scUrl || !embUrl) return null;
          const art = sanitizeMediaUrl(t?.artworkUrl, 500);
          return {
            id: tId,
            title: (String(t?.title || 'Без назви').trim() || 'Без назви').slice(0, 200),
            artist: (String(t?.artist || 'Невідомий виконавець').trim() || 'Невідомий виконавець').slice(0, 140),
            soundcloudUrl: scUrl,
            embedTargetUrl: embUrl,
            ...(art ? { artworkUrl: art } : {}),
            addedAt:
              typeof t?.addedAt === 'string' && t.addedAt.length >= 10
                ? t.addedAt.slice(0, 64)
                : new Date().toISOString(),
          };
        })
        .filter(Boolean)
        .slice(0, 50)
    : [];

  if (!text && photos.length === 0 && tracks.length === 0) return null;

  const createdAt =
    typeof col.createdAt === 'string' && col.createdAt.length >= 10
      ? col.createdAt.slice(0, 64)
      : new Date().toISOString();

  return {
    id,
    ...(title !== undefined ? { title } : {}),
    text,
    photos,
    tracks,
    createdAt,
    order: Math.max(0, Math.min(100000, Math.round(order))),
  };
}

function songCollectionFromFsDoc(doc: FsDocument): (RawSongCollection & { _order: number }) | null {
  const { id, data } = fromFsDocument(doc);
  const colId = sanitizeId(typeof data.id === 'string' && data.id ? data.id : id);
  if (!colId) return null;
  const tracks: RawSong[] = Array.isArray(data.tracks)
    ? data.tracks
        .map((t: any) => {
          const scUrl = sanitizeHttpUrl(t?.soundcloudUrl, 500);
          if (!t || typeof t !== 'object' || !scUrl) return null;
          const art = sanitizeMediaUrl(t.artworkUrl, 500);
          return {
            id: sanitizeId(t.id) || `coltrack_${Date.now()}`,
            title: typeof t.title === 'string' && t.title ? t.title : 'Без назви',
            artist: typeof t.artist === 'string' && t.artist ? t.artist : 'Невідомий виконавець',
            soundcloudUrl: scUrl,
            embedTargetUrl: sanitizeHttpUrl(t.embedTargetUrl, 600) || scUrl,
            ...(art ? { artworkUrl: art } : {}),
            addedAt: typeof t.addedAt === 'string' ? t.addedAt : new Date().toISOString(),
          };
        })
        .filter((x): x is RawSong => Boolean(x))
    : [];
  const photos = Array.isArray(data.photos)
    ? data.photos.filter((p): p is string => typeof p === 'string' && p.length > 0)
    : [];
  return {
    id: colId,
    ...(typeof data.title === 'string' && data.title.trim() ? { title: data.title.trim() } : {}),
    text: typeof data.text === 'string' ? data.text : '',
    photos,
    tracks,
    createdAt:
      typeof data.createdAt === 'string' && data.createdAt
        ? data.createdAt
        : doc.createTime || new Date().toISOString(),
    _order: typeof data.order === 'number' ? data.order : 0,
  };
}

function cleanSoundCloudTrackForRule(track: any): Record<string, any> | undefined {
  if (!track || typeof track !== 'object') return undefined;
  const scUrl = sanitizeHttpUrl(track.soundcloudUrl, 500);
  const embUrl = sanitizeHttpUrl(track.embedTargetUrl || track.soundcloudUrl, 500);
  const id = sanitizeId(track.id);
  if (!id || !scUrl || !embUrl) return undefined;
  const art = sanitizeMediaUrl(track.artworkUrl, 500);
  return {
    id,
    title: (String(track.title || 'Без назви').trim() || 'Без назви').slice(0, 200),
    artist: (String(track.artist || 'Невідомий виконавець').trim() || 'Невідомий виконавець').slice(0, 140),
    soundcloudUrl: scUrl,
    embedTargetUrl: embUrl,
    ...(art ? { artworkUrl: art } : {}),
  };
}

function cleanProseChaptersForRule(chapters: unknown): ProseChapter[] {
  if (!Array.isArray(chapters)) return [];
  return chapters
    .slice(0, 200)
    .map((ch: any) => ({
      id: sanitizeId(ch?.id) || `ch_${Date.now()}`,
      title: String(ch?.title || '').slice(0, 240),
      content: String(ch?.content || '').slice(0, 400000),
      publishedAt: String(ch?.publishedAt || '').slice(0, 120),
    }));
}

function songSubmissionToFsObj(
  sub: SongSubmissionRecord,
  options?: { isAdmin?: boolean; existingAuthorUid?: string }
): Record<string, any> | null {
  const id = sanitizeId(sub?.id);
  const authorUid = sanitizeId(options?.existingAuthorUid || sub?.authorUid);
  const soundcloudUrl = sanitizeHttpUrl(sub?.soundcloudUrl, 500);
  const embedTargetUrl = sanitizeHttpUrl(sub?.embedTargetUrl || sub?.soundcloudUrl, 600);
  if (!id || !authorUid || !soundcloudUrl || !embedTargetUrl) return null;
  const guestUid = sanitizeId(sub.guestUid);
  const authorPhotoUrl = sanitizeMediaUrl(sub.authorPhotoUrl, 500);
  const artworkUrl = sanitizeMediaUrl(sub.artworkUrl, 500);
  const includeAdminModeration = Boolean(options?.isAdmin);
  const status =
    includeAdminModeration && (sub.status === 'approved' || sub.status === 'rejected')
      ? sub.status
      : 'pending';

  return {
    id,
    authorUid,
    ...(guestUid ? { guestUid } : {}),
    authorName: (String(sub.authorName || 'Читач').trim() || 'Читач').slice(0, 80),
    ...(authorPhotoUrl ? { authorPhotoUrl } : {}),
    title: (String(sub.title || 'Без назви').trim() || 'Без назви').slice(0, 200),
    artist: (String(sub.artist || 'Невідомий виконавець').trim() || 'Невідомий виконавець').slice(0, 140),
    soundcloudUrl,
    embedTargetUrl,
    ...(artworkUrl ? { artworkUrl } : {}),
    ...(sub.note ? { note: String(sub.note).slice(0, 1000) } : {}),
    status,
    ...(includeAdminModeration && sub.moderationNote
      ? { moderationNote: String(sub.moderationNote).slice(0, 1000) }
      : {}),
    ...(includeAdminModeration && sub.publishedSongId && sanitizeId(sub.publishedSongId)
      ? { publishedSongId: sanitizeId(sub.publishedSongId) }
      : {}),
    ...(includeAdminModeration && sub.userNotifiedAt
      ? { userNotifiedAt: String(sub.userNotifiedAt).slice(0, 64) }
      : {}),
    ...(includeAdminModeration && typeof sub.readByAuthorUser === 'boolean'
      ? { readByAuthorUser: sub.readByAuthorUser }
      : {}),
  };
}

function songSubmissionFromFsDoc(doc: FsDocument): SongSubmissionRecord | null {
  const { id, data } = fromFsDocument(doc);
  const subId = sanitizeId(typeof data.id === 'string' && data.id ? data.id : id);
  const authorUid = sanitizeId(data.authorUid);
  const soundcloudUrl = sanitizeHttpUrl(data.soundcloudUrl, 500);
  if (!subId || !authorUid || !soundcloudUrl) return null;
  const embedTargetUrl = sanitizeHttpUrl(data.embedTargetUrl, 600) || soundcloudUrl;
  const guestUid = sanitizeId(data.guestUid);
  const authorPhotoUrl = sanitizeMediaUrl(data.authorPhotoUrl, 500);
  const artworkUrl = sanitizeMediaUrl(data.artworkUrl, 500);
  const status =
    data.status === 'approved' || data.status === 'rejected' ? data.status : 'pending';
  const createdAt =
    typeof data.createdAt === 'string' && data.createdAt
      ? data.createdAt
      : doc.createTime || new Date().toISOString();
  const updatedAt =
    typeof data.updatedAt === 'string' && data.updatedAt
      ? data.updatedAt
      : doc.updateTime || createdAt;

  return {
    id: subId,
    authorUid,
    ...(guestUid ? { guestUid } : {}),
    authorName: (typeof data.authorName === 'string' && data.authorName.trim())
      ? data.authorName.trim()
      : 'Читач',
    ...(authorPhotoUrl ? { authorPhotoUrl } : {}),
    title: typeof data.title === 'string' && data.title ? data.title : 'Без назви',
    artist: typeof data.artist === 'string' && data.artist ? data.artist : 'Невідомий виконавець',
    soundcloudUrl,
    embedTargetUrl,
    ...(artworkUrl ? { artworkUrl } : {}),
    ...(typeof data.note === 'string' && data.note ? { note: data.note } : {}),
    status,
    ...(typeof data.moderationNote === 'string' && data.moderationNote
      ? { moderationNote: data.moderationNote }
      : {}),
    ...(typeof data.publishedSongId === 'string' && sanitizeId(data.publishedSongId)
      ? { publishedSongId: sanitizeId(data.publishedSongId) }
      : {}),
    ...(typeof data.userNotifiedAt === 'string' && data.userNotifiedAt
      ? { userNotifiedAt: data.userNotifiedAt }
      : {}),
    ...(typeof data.readByAuthorUser === 'boolean' ? { readByAuthorUser: data.readByAuthorUser } : {}),
    createdAt,
    updatedAt,
  };
}

function cleanTombstoneIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of raw) {
    const clean = sanitizeId(v);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.slice(-200);
}

function unionTombstoneListIntoDb(existing: unknown, incoming: unknown): string[] {
  const combined = cleanTombstoneIdList([
    ...(Array.isArray(existing) ? existing : []),
    ...(Array.isArray(incoming) ? incoming : []),
  ]);
  return combined.slice(-200);
}

function siteConfigToFsObj(db: SiteDatabase): Record<string, any> {
  const safeSocialLinks = (Array.isArray(db.socialLinks) ? db.socialLinks : [])
    .filter((s) => s && typeof s.platform === 'string')
    .slice(0, 20)
    .map((s) => ({
      platform: s.platform,
      label: String(s.label || '').slice(0, 80),
      url: sanitizeHttpUrl(s.url, 500),
      enabled: Boolean(s.enabled),
    }));

  const safeInterviews = (Array.isArray(db.interviews) ? db.interviews : [])
    .filter((item) => item && item.id && item.title)
    .slice(0, 50)
    .map((item) => ({
      id: sanitizeId(item.id) || `int_${Date.now()}`,
      title: String(item.title).slice(0, 240),
      outlet: String(item.outlet || '').slice(0, 160),
      dateLabel: String(item.dateLabel || '').slice(0, 80),
      ...(typeof item.content === 'string' && item.content ? { content: item.content.slice(0, 50000) } : {}),
      ...(item.url !== undefined ? { url: sanitizeHttpUrl(item.url, 1000) } : {}),
    }));

  const safeTags = (Array.isArray(db.proseTags) ? db.proseTags : [])
    .filter((t) => t && t.id && t.label)
    .slice(0, 50)
    .map((t) => ({
      id: sanitizeId(t.id) || `tag_${Date.now()}`,
      label: String(t.label).slice(0, 80),
      color: String(t.color || 'rose').slice(0, 32),
    }));

  const safeAuthorPhotos = (Array.isArray(db.authorPhotos) ? db.authorPhotos : [])
    .map((u) => sanitizeMediaUrl(u, 500))
    .filter(Boolean)
    .slice(0, 20);

  return {
    id: 'main',
    heroLeadText: String(db.heroLeadText || '').slice(0, 2000),
    authorAboutText: String(db.authorAboutText || '').slice(0, 10000),
    authorPhotoUrl: sanitizeMediaUrl(db.authorPhotoUrl, 500),
    authorPhotos: safeAuthorPhotos,
    socialLinks: safeSocialLinks,
    monobankJarUrl: sanitizeHttpUrl(db.monobankJarUrl, 500),
    monobankModalTitle: String(db.monobankModalTitle || '').slice(0, 120),
    monobankModalSubtitle: String(db.monobankModalSubtitle || '').slice(0, 300),
    monobankCardLabel: String(db.monobankCardLabel || '').slice(0, 80),
    monobankModalText: String(db.monobankModalText || '').slice(0, 1500),
    monobankEmptyText: String(db.monobankEmptyText || '').slice(0, 1000),
    contactEmail: String(db.contactEmail || '').slice(0, 254),
    interviews: safeInterviews,
    homeActionAboutTitle: String(db.homeActionAboutTitle || 'Про мене').slice(0, 120),
    homeActionContactTitle: String(db.homeActionContactTitle || 'Зв’язок').slice(0, 120),
    homeActionMonobankTitle: String(db.homeActionMonobankTitle || 'Підтримати').slice(0, 120),
    homeActionInterviewsTitle: String(db.homeActionInterviewsTitle || 'Розмови').slice(0, 120),
    ...(db.homeRepeaters ? { homeRepeaters: db.homeRepeaters } : {}),
    ...(db.homeMarquee ? { homeMarquee: db.homeMarquee } : {}),
    proseAuthDiscountPercent: Math.max(0, Math.min(90, Number(db.proseAuthDiscountPercent) || 0)),
    proseTelegramDiscountPercent: Math.max(0, Math.min(90, Number(db.proseTelegramDiscountPercent) || 0)),
    telegramChannelId: String(db.telegramChannelId || '').slice(0, 200),
    storeAuthDiscountPercent: Math.max(0, Math.min(90, Number(db.storeAuthDiscountPercent) || 0)),
    proseTags: safeTags,
    songsSynced: true,
    deletedSongIds: cleanTombstoneIdList(db.deletedSongIds),
    deletedSongCollectionIds: cleanTombstoneIdList(db.deletedSongCollectionIds),
    deletedDonationIds: cleanTombstoneIdList(db.deletedDonationIds),
    deletedSongSubmissionIds: cleanTombstoneIdList(db.deletedSongSubmissionIds),
    deletedChatMessageIds: cleanTombstoneIdList(db.deletedChatMessageIds),
    dismissedWeeklyPoemKeys: cleanTombstoneIdList(db.dismissedWeeklyPoemKeys),
    dismissedWeeklyProseKeys: cleanTombstoneIdList(db.dismissedWeeklyProseKeys),
    ...(db.activityResetAt ? { activityResetAt: String(db.activityResetAt).slice(0, 64) } : {}),
    ...(db.chatClearedAt ? { chatClearedAt: String(db.chatClearedAt).slice(0, 64) } : {}),
  };
}

function applySiteConfigTombstonesFromFsData(db: SiteDatabase, data: Record<string, any>): void {
  if (Array.isArray(data.deletedSongIds)) {
    db.deletedSongIds = unionTombstoneListIntoDb(db.deletedSongIds, data.deletedSongIds);
  }
  if (Array.isArray(data.deletedSongCollectionIds)) {
    db.deletedSongCollectionIds = unionTombstoneListIntoDb(
      db.deletedSongCollectionIds,
      data.deletedSongCollectionIds
    );
  }
  if (Array.isArray(data.deletedDonationIds)) {
    db.deletedDonationIds = unionTombstoneListIntoDb(db.deletedDonationIds, data.deletedDonationIds);
  }
  if (Array.isArray(data.deletedSongSubmissionIds)) {
    db.deletedSongSubmissionIds = unionTombstoneListIntoDb(
      db.deletedSongSubmissionIds,
      data.deletedSongSubmissionIds
    );
  }
  if (Array.isArray(data.deletedChatMessageIds)) {
    db.deletedChatMessageIds = unionTombstoneListIntoDb(
      db.deletedChatMessageIds,
      data.deletedChatMessageIds
    );
    const deletedChatSet = new Set(db.deletedChatMessageIds);
    if (Array.isArray(db.chatMessages) && deletedChatSet.size > 0) {
      db.chatMessages = db.chatMessages.filter((m) => m && !deletedChatSet.has(m.id));
    }
  }
  if (Array.isArray(data.dismissedWeeklyPoemKeys)) {
    db.dismissedWeeklyPoemKeys = unionTombstoneListIntoDb(
      db.dismissedWeeklyPoemKeys,
      data.dismissedWeeklyPoemKeys
    );
  }
  if (Array.isArray(data.dismissedWeeklyProseKeys)) {
    db.dismissedWeeklyProseKeys = unionTombstoneListIntoDb(
      db.dismissedWeeklyProseKeys,
      data.dismissedWeeklyProseKeys
    );
  }
  if (typeof data.activityResetAt === 'string' && data.activityResetAt) {
    db.activityResetAt = maxIsoTimestamp(db.activityResetAt, data.activityResetAt) || data.activityResetAt;
  }
  if (typeof data.chatClearedAt === 'string' && data.chatClearedAt) {
    db.chatClearedAt = maxIsoTimestamp(db.chatClearedAt, data.chatClearedAt) || data.chatClearedAt;
  }
}

function applySiteConfigFromFsData(db: SiteDatabase, data: Record<string, any>): void {
  if (typeof data.heroLeadText === 'string') db.heroLeadText = data.heroLeadText;
  if (typeof data.authorAboutText === 'string') db.authorAboutText = data.authorAboutText;
  if (typeof data.authorPhotoUrl === 'string' && data.authorPhotoUrl) db.authorPhotoUrl = data.authorPhotoUrl;
  if (Array.isArray(data.authorPhotos) && data.authorPhotos.length > 0) db.authorPhotos = data.authorPhotos;
  if (Array.isArray(data.socialLinks) && data.socialLinks.length > 0) db.socialLinks = data.socialLinks;
  if (typeof data.monobankJarUrl === 'string') db.monobankJarUrl = data.monobankJarUrl;
  if (typeof data.monobankModalTitle === 'string') db.monobankModalTitle = data.monobankModalTitle;
  if (typeof data.monobankModalSubtitle === 'string') db.monobankModalSubtitle = data.monobankModalSubtitle;
  if (typeof data.monobankCardLabel === 'string') db.monobankCardLabel = data.monobankCardLabel;
  if (typeof data.monobankModalText === 'string') db.monobankModalText = data.monobankModalText;
  if (typeof data.monobankEmptyText === 'string') db.monobankEmptyText = data.monobankEmptyText;
  if (typeof data.contactEmail === 'string' && data.contactEmail) db.contactEmail = data.contactEmail;
  if (Array.isArray(data.interviews)) db.interviews = data.interviews;
  if (typeof data.homeActionAboutTitle === 'string') db.homeActionAboutTitle = data.homeActionAboutTitle;
  if (typeof data.homeActionContactTitle === 'string') db.homeActionContactTitle = data.homeActionContactTitle;
  if (typeof data.homeActionMonobankTitle === 'string') db.homeActionMonobankTitle = data.homeActionMonobankTitle;
  if (typeof data.homeActionInterviewsTitle === 'string') db.homeActionInterviewsTitle = data.homeActionInterviewsTitle;
  if (data.homeRepeaters && typeof data.homeRepeaters === 'object') db.homeRepeaters = data.homeRepeaters;
  if (data.homeMarquee && typeof data.homeMarquee === 'object') db.homeMarquee = data.homeMarquee;
  if (typeof data.proseAuthDiscountPercent === 'number') db.proseAuthDiscountPercent = data.proseAuthDiscountPercent;
  if (typeof data.proseTelegramDiscountPercent === 'number') {
    db.proseTelegramDiscountPercent = data.proseTelegramDiscountPercent;
  }
  if (typeof data.telegramChannelId === 'string') db.telegramChannelId = data.telegramChannelId;
  if (typeof data.storeAuthDiscountPercent === 'number') db.storeAuthDiscountPercent = data.storeAuthDiscountPercent;
  if (Array.isArray(data.proseTags)) db.proseTags = data.proseTags;
  applySiteConfigTombstonesFromFsData(db, data);
}

// ============================================================================
// Public Catalog Hydration & Safe Songs Supplement
// ============================================================================

function mergeRemoteDonationRecord(
  db: SiteDatabase,
  donId: string,
  data: Record<string, any>,
  doc: FsDocument,
  deletedDonationSet: Set<string>,
  dirtyDonationSet: Set<string>,
  resetMs: number
): boolean {
  if (!donId || deletedDonationSet.has(donId)) return false;
  const donatedAt = String(data.donatedAt || data.createdAt || doc.createTime || new Date().toISOString());
  if (resetMs > 0 && parseIsoTimestampMs(donatedAt) <= resetMs) return false;
  if (!Array.isArray(db.donations)) db.donations = [];

  const existing = db.donations.find((d) => d.id === donId);
  const remoteGuestUid =
    typeof data.guestUid === 'string' && data.guestUid.trim() ? data.guestUid.trim() : undefined;
  const remoteName =
    typeof data.displayName === 'string' && data.displayName.trim()
      ? data.displayName.trim()
      : 'Анонім';
  const remotePhoto =
    typeof data.photoUrl === 'string' && data.photoUrl.trim() ? data.photoUrl.trim() : undefined;
  const remoteNote =
    typeof data.note === 'string' && data.note.trim() ? data.note.trim() : undefined;
  const remoteTxId =
    typeof data.monobankTxId === 'string' && data.monobankTxId.trim()
      ? data.monobankTxId.trim()
      : undefined;
  const remoteAnon = typeof data.isAnonymous === 'boolean' ? data.isAnonymous : undefined;

  if (!existing) {
    db.donations.push({
      id: donId,
      ...(remoteGuestUid ? { guestUid: remoteGuestUid } : {}),
      displayName: remoteName,
      ...(remotePhoto ? { photoUrl: remotePhoto } : {}),
      amountUah: Number(data.amountUah) || 0,
      ...(remoteNote ? { note: remoteNote } : {}),
      ...(remoteTxId ? { monobankTxId: remoteTxId } : {}),
      ...(remoteAnon !== undefined ? { isAnonymous: remoteAnon } : {}),
      donatedAt,
    });
    return true;
  }

  if (dirtyDonationSet.has(donId)) {
    return false;
  }

  let upgraded = false;
  if (remoteGuestUid && !existing.guestUid) {
    existing.guestUid = remoteGuestUid;
    upgraded = true;
  }
  if (
    (!existing.displayName || existing.displayName === 'Добродій' || existing.displayName === 'Анонім') &&
    remoteName &&
    remoteName !== 'Добродій' &&
    remoteName !== 'Анонім'
  ) {
    existing.displayName = remoteName;
    upgraded = true;
  }
  if (remotePhoto && !existing.photoUrl) {
    existing.photoUrl = remotePhoto;
    upgraded = true;
  }
  if (remoteNote && !existing.note) {
    existing.note = remoteNote;
    upgraded = true;
  }
  if (remoteTxId && !existing.monobankTxId) {
    existing.monobankTxId = remoteTxId;
    upgraded = true;
  }
  if (remoteAnon !== undefined && existing.isAnonymous === undefined) {
    existing.isAnonymous = remoteAnon;
    upgraded = true;
  }
  return upgraded;
}

async function fetchAndApplySongsCollectionsFromFirestore(
  db: SiteDatabase,
  auth?: { token: string; isServerToken: boolean } | string | null,
  options?: { additive?: boolean }
): Promise<{ ok: boolean; hadSongsData: boolean; changed: boolean }> {
  const resolvedAuth =
    typeof auth === 'string'
      ? { token: auth, isServerToken: false }
      : auth || null;
  const [songsRes, colsRes, songLikesRes] = await Promise.all([
    fetchPublicFsList('songs', resolvedAuth),
    fetchPublicFsList('songCollections', resolvedAuth),
    fetchPublicFsList('songLikes', resolvedAuth),
  ]);

  if (!songsRes.ok && !colsRes.ok) {
    return { ok: false, hadSongsData: false, changed: false };
  }

  const deletedSongSet = new Set(Array.isArray(db.deletedSongIds) ? db.deletedSongIds : []);
  const deletedColSet = new Set(
    Array.isArray(db.deletedSongCollectionIds) ? db.deletedSongCollectionIds : []
  );

  let hadSongsData = false;
  let changed = false;

  if (Array.isArray(db.songs) && deletedSongSet.size > 0) {
    const beforeLen = db.songs.length;
    db.songs = db.songs.filter((s) => s && !deletedSongSet.has(s.id));
    if (db.songs.length !== beforeLen) changed = true;
  }
  if (Array.isArray(db.songCollections) && deletedColSet.size > 0) {
    const beforeLen = db.songCollections.length;
    db.songCollections = db.songCollections.filter((c) => c && !deletedColSet.has(c.id));
    if (db.songCollections.length !== beforeLen) changed = true;
  }

  if (songsRes.ok && songsRes.docs.length > 0) {
    const parsed = songsRes.docs
      .map((doc) => ({
        song: songFromFsDoc(doc),
        order:
          typeof doc.fields?.order?.integerValue === 'string'
            ? Number(doc.fields.order.integerValue)
            : typeof doc.fields?.order?.doubleValue === 'number'
              ? doc.fields.order.doubleValue
              : 0,
      }))
      .filter((item): item is { song: RawSong; order: number } =>
        Boolean(item.song && !deletedSongSet.has(item.song.id))
      )
      .sort((a, b) => a.order - b.order)
      .map((item) => item.song);
    if (parsed.length > 0) {
      if (!options?.additive || !Array.isArray(db.songs) || db.songs.length === 0) {
        db.songs = parsed;
        changed = true;
      } else {
        const existingIds = new Set(db.songs.map((s) => s.id));
        for (const song of parsed) {
          if (!existingIds.has(song.id)) {
            db.songs.push(song);
            existingIds.add(song.id);
            changed = true;
          }
        }
      }
      hadSongsData = true;
    }
  }

  if (colsRes.ok && colsRes.docs.length > 0) {
    const parsedCols = colsRes.docs
      .map(songCollectionFromFsDoc)
      .filter((x): x is RawSongCollection & { _order: number } =>
        Boolean(x && !deletedColSet.has(x.id))
      )
      .sort((a, b) => a._order - b._order)
      .map(({ _order, ...rest }) => rest);
    if (parsedCols.length > 0) {
      if (!options?.additive || !Array.isArray(db.songCollections) || db.songCollections.length === 0) {
        db.songCollections = parsedCols;
        changed = true;
      } else {
        const existingIds = new Set(db.songCollections.map((c) => c.id));
        for (const col of parsedCols) {
          if (!existingIds.has(col.id)) {
            db.songCollections.push(col);
            existingIds.add(col.id);
            changed = true;
          }
        }
      }
      hadSongsData = true;
    }
  }

  if (songLikesRes.ok && songLikesRes.docs.length > 0) {
    if (!db.songLikes || typeof db.songLikes !== 'object' || Array.isArray(db.songLikes)) {
      db.songLikes = {};
    }
    for (const doc of songLikesRes.docs) {
      const { id, data } = fromFsDocument(doc);
      const songId = sanitizeId(typeof data.songId === 'string' && data.songId ? data.songId : id);
      if (!songId || !Array.isArray(data.likedUids)) continue;
      const uids = Array.from(
        new Set(
          (data.likedUids as unknown[])
            .filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
            .map((u) => u.trim())
        )
      );
      if (uids.length > 0) {
        const prev = db.songLikes[songId] || [];
        const merged = Array.from(new Set([...prev, ...uids]));
        if (merged.length !== prev.length) {
          db.songLikes[songId] = merged;
          changed = true;
        }
      }
    }
  }

  return { ok: true, hadSongsData, changed };
}

export async function hydrateSongsSliceIfEmptyFromFirestore(
  db: SiteDatabase,
  serverTokenOverride?: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return false;
  if ((db.songs?.length ?? 0) > 0 || (db.songCollections?.length ?? 0) > 0) {
    return false;
  }
  const auth = await resolveServerOnlyAuthToken(serverTokenOverride);
  const res = await fetchAndApplySongsCollectionsFromFirestore(db, auth);
  if (res.hadSongsData) {
    reconcileSongLikesFromAccounts(db);
    cloudSyncState.hydratedSlices.add('songs');
    return true;
  }
  return false;
}

export async function hydrateAdditiveMissingStateFromFirestore(
  db: SiteDatabase,
  serverTokenOverride?: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive() || isFirestoreQuotaBlocked()) return false;
  const auth = await resolveServerOnlyAuthToken(serverTokenOverride);

  let changed = false;
  try {
    const configResp = await fetchPublicFsGet('siteConfig/main', auth);
    if (configResp.status === 200 && configResp.doc) {
      cloudSyncState.cloudConfigExists = true;
      cloudSyncState.cloudConfigVerification = 'verified_exists';
      const { data } = fromFsDocument(configResp.doc);
      const pendingMetaDirty = Boolean(db.pendingFirestoreSync?.slices?.includes('meta'));
      const beforeMetaSnapshot = JSON.stringify({
        heroLeadText: db.heroLeadText,
        authorAboutText: db.authorAboutText,
        authorPhotoUrl: db.authorPhotoUrl,
        authorPhotos: db.authorPhotos,
        socialLinks: db.socialLinks,
        monobankJarUrl: db.monobankJarUrl,
        monobankModalTitle: db.monobankModalTitle,
        monobankModalSubtitle: db.monobankModalSubtitle,
        monobankCardLabel: db.monobankCardLabel,
        monobankModalText: db.monobankModalText,
        monobankEmptyText: db.monobankEmptyText,
        contactEmail: db.contactEmail,
        interviews: db.interviews,
        homeActionAboutTitle: db.homeActionAboutTitle,
        homeActionContactTitle: db.homeActionContactTitle,
        homeActionMonobankTitle: db.homeActionMonobankTitle,
        homeActionInterviewsTitle: db.homeActionInterviewsTitle,
        homeRepeaters: db.homeRepeaters,
        homeMarquee: db.homeMarquee,
        proseAuthDiscountPercent: db.proseAuthDiscountPercent,
        proseTelegramDiscountPercent: db.proseTelegramDiscountPercent,
        telegramChannelId: db.telegramChannelId,
        storeAuthDiscountPercent: db.storeAuthDiscountPercent,
        proseTags: db.proseTags,
        deletedSongIds: db.deletedSongIds,
        deletedSongCollectionIds: db.deletedSongCollectionIds,
        deletedDonationIds: db.deletedDonationIds,
        deletedSongSubmissionIds: db.deletedSongSubmissionIds,
        activityResetAt: db.activityResetAt,
        chatClearedAt: db.chatClearedAt,
      });
      if (!pendingMetaDirty) {
        applySiteConfigFromFsData(db, data);
      } else {
        applySiteConfigTombstonesFromFsData(db, data);
      }
      const afterMetaSnapshot = JSON.stringify({
        heroLeadText: db.heroLeadText,
        authorAboutText: db.authorAboutText,
        authorPhotoUrl: db.authorPhotoUrl,
        authorPhotos: db.authorPhotos,
        socialLinks: db.socialLinks,
        monobankJarUrl: db.monobankJarUrl,
        monobankModalTitle: db.monobankModalTitle,
        monobankModalSubtitle: db.monobankModalSubtitle,
        monobankCardLabel: db.monobankCardLabel,
        monobankModalText: db.monobankModalText,
        monobankEmptyText: db.monobankEmptyText,
        contactEmail: db.contactEmail,
        interviews: db.interviews,
        homeActionAboutTitle: db.homeActionAboutTitle,
        homeActionContactTitle: db.homeActionContactTitle,
        homeActionMonobankTitle: db.homeActionMonobankTitle,
        homeActionInterviewsTitle: db.homeActionInterviewsTitle,
        homeRepeaters: db.homeRepeaters,
        homeMarquee: db.homeMarquee,
        proseAuthDiscountPercent: db.proseAuthDiscountPercent,
        proseTelegramDiscountPercent: db.proseTelegramDiscountPercent,
        telegramChannelId: db.telegramChannelId,
        storeAuthDiscountPercent: db.storeAuthDiscountPercent,
        proseTags: db.proseTags,
        deletedSongIds: db.deletedSongIds,
        deletedSongCollectionIds: db.deletedSongCollectionIds,
        deletedDonationIds: db.deletedDonationIds,
        deletedSongSubmissionIds: db.deletedSongSubmissionIds,
        activityResetAt: db.activityResetAt,
        chatClearedAt: db.chatClearedAt,
      });
      if (beforeMetaSnapshot !== afterMetaSnapshot) {
        changed = true;
      }
    } else if (configResp.status === 404) {
      cloudSyncState.cloudConfigExists = false;
      cloudSyncState.cloudConfigVerification = 'verified_absent';
    } else {
      cloudSyncState.cloudConfigVerification = 'error';
      cloudSyncState.lastSyncError = `Failed to verify siteConfig/main (HTTP ${configResp.status})`;
      return false;
    }

    const [songsRes, donationsRes] = await Promise.all([
      fetchAndApplySongsCollectionsFromFirestore(db, auth, { additive: true }),
      fetchPublicFsList('donations', auth),
    ]);
    if (songsRes.changed) {
      changed = true;
    }

    if (donationsRes.ok) {
      if (!Array.isArray(db.donations)) db.donations = [];
      const deletedDonationSet = new Set(Array.isArray(db.deletedDonationIds) ? db.deletedDonationIds : []);
      const dirtyDonationSet = new Set(
        Array.isArray(db.pendingFirestoreSync?.donationIds) ? db.pendingFirestoreSync.donationIds : []
      );
      const resetMs = parseIsoTimestampMs(db.activityResetAt);
      const remoteDonationIds = new Set<string>();
      for (const doc of donationsRes.docs) {
        const { id, data } = fromFsDocument(doc);
        const donId = sanitizeId(typeof data.id === 'string' && data.id ? data.id : id);
        if (donId) remoteDonationIds.add(donId);
        if (mergeRemoteDonationRecord(db, donId, data, doc, deletedDonationSet, dirtyDonationSet, resetMs)) {
          changed = true;
        }
      }
      const beforePrune = db.donations.length;
      db.donations = db.donations.filter((d) =>
        Boolean(d?.id && !deletedDonationSet.has(d.id) && (remoteDonationIds.has(d.id) || dirtyDonationSet.has(d.id)))
      );
      if (db.donations.length !== beforePrune) {
        changed = true;
      }
    }

    if (reconcileSongLikesFromAccounts(db)) {
      changed = true;
    }
    if (pruneDbByResetTimestamps(db)) {
      changed = true;
    }

    cloudSyncState.publicHydrated = true;
    cloudSyncState.communityHydrated = true;
    cloudSyncState.hydratedSlices.add('songs');
    return changed;
  } catch (err) {
    logFirestoreError('hydrateAdditiveMissingStateFromFirestore', err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Analytics: stored as `analytics/summary` + `analytics/visits_NNNN` chunks (JSON strings),
// so every document stays far below Firestore's 1 MiB limit.
// ---------------------------------------------------------------------------
const ANALYTICS_VISIT_CHUNK = 800;
const analyticsDocHashes = new Map<string, string>();
let analyticsRemoteChunkCount = 0;
let analyticsSyncTimer: ReturnType<typeof setTimeout> | null = null;
let analyticsPendingDb: SiteDatabase | null = null;
let analyticsActiveSync: Promise<boolean> | null = null;

function analyticsDocId(index: number): string {
  return `visits_${String(index).padStart(4, '0')}`;
}

function buildAnalyticsDocs(db: SiteDatabase): Map<string, string> {
  const { visitRecords, ...rest } = db.analytics;
  const visits = Array.isArray(visitRecords) ? visitRecords : [];
  const chunkCount = Math.ceil(visits.length / ANALYTICS_VISIT_CHUNK);
  const docs = new Map<string, string>();
  docs.set('summary', JSON.stringify({ ...rest, __visitChunks: chunkCount }));
  for (let i = 0; i < chunkCount; i++) {
    docs.set(
      analyticsDocId(i),
      JSON.stringify(visits.slice(i * ANALYTICS_VISIT_CHUNK, (i + 1) * ANALYTICS_VISIT_CHUNK))
    );
  }
  return docs;
}

export async function syncAnalyticsToFirestore(db: SiteDatabase): Promise<boolean> {
  if (!isFirestorePersistenceActive() || !db.analytics || isFirestoreQuotaBlocked()) return true;
  const urls = getBaseUrls();
  const auth = await resolveServerOnlyAuthToken();
  if (!urls || !auth) return false;
  const docs = buildAnalyticsDocs(db);
  const nowIso = new Date().toISOString();
  const writes: any[] = [];
  const nextHashes = new Map<string, string>();
  for (const [docId, json] of docs) {
    const hash = crypto.createHash('sha1').update(json).digest('hex');
    nextHashes.set(docId, hash);
    if (analyticsDocHashes.get(docId) === hash) continue;
    writes.push({
      update: {
        name: `${urls.docRoot}/analytics/${docId}`,
        fields: toFsFields({ json, updatedAt: nowIso }),
      },
    });
  }
  const chunkCount = docs.size - 1;
  for (let i = chunkCount; i < analyticsRemoteChunkCount; i++) {
    writes.push({ delete: `${urls.docRoot}/analytics/${analyticsDocId(i)}` });
  }
  if (writes.length === 0) return true;
  const res = await commitWritesDetailed(writes, auth.token);
  if (!res.ok) {
    if (auth.isServerToken && (res.status === 401 || res.status === 403)) {
      markServerFirestoreTokenForbidden();
    }
    return false;
  }
  analyticsDocHashes.clear();
  for (const [k, v] of nextHashes) analyticsDocHashes.set(k, v);
  analyticsRemoteChunkCount = chunkCount;
  return true;
}

export function scheduleAnalyticsSync(db: SiteDatabase, delayMs = 60_000): void {
  if (!isFirestorePersistenceActive() || serverTokenForbidden || isFirestoreQuotaBlocked()) return;
  analyticsPendingDb = db;
  if (analyticsSyncTimer) return;
  analyticsSyncTimer = setTimeout(() => {
    analyticsSyncTimer = null;
    void flushAnalyticsSync(8000);
  }, delayMs);
  analyticsSyncTimer.unref();
}

export async function flushAnalyticsSync(timeoutMs = 8000): Promise<boolean> {
  if (analyticsSyncTimer) {
    clearTimeout(analyticsSyncTimer);
    analyticsSyncTimer = null;
  }
  const run = async (): Promise<boolean> => {
    if (analyticsActiveSync) await analyticsActiveSync.catch(() => false);
    const target = analyticsPendingDb;
    if (!target) return true;
    analyticsPendingDb = null;
    analyticsActiveSync = syncAnalyticsToFirestore(target).catch(() => false);
    try {
      const ok = await analyticsActiveSync;
      if (!ok && !serverTokenForbidden && !isFirestoreQuotaBlocked()) {
        analyticsPendingDb = target;
      }
      return ok;
    } finally {
      analyticsActiveSync = null;
    }
  };
  return Promise.race([
    run(),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
  ]);
}

/** Adopts the Firestore copy when it holds more data than the local one. Returns true if db changed. */
export async function hydrateAnalyticsFromFirestore(
  db: SiteDatabase,
  options?: { deferSync?: boolean }
): Promise<boolean> {
  if (!isFirestorePersistenceActive() || isFirestoreQuotaBlocked()) return false;
  const auth = await resolveServerOnlyAuthToken();
  if (!auth) return false;
  try {
    const res = await fetchFsList('analytics', auth.token);
    if (auth.isServerToken && (res.status === 401 || res.status === 403)) {
      markServerFirestoreTokenForbidden();
      return false;
    }
    if (!res.ok || res.docs.length === 0) {
      const hasLocalData =
        (Number(db.analytics?.totalSessions) || 0) > 0 ||
        (Number(db.analytics?.totalClicks) || 0) > 0 ||
        (Number(db.analytics?.totalTrackedSeconds) || 0) > 0 ||
        (Number(db.analytics?.pwaInstallsCount) || 0) > 0 ||
        (Array.isArray(db.analytics?.visitRecords) && db.analytics.visitRecords.length > 0);
      if (res.ok && hasLocalData && !options?.deferSync) scheduleAnalyticsSync(db, 5_000);
      return false;
    }
    const raw = new Map<string, string>();
    for (const doc of res.docs) {
      const { id, data } = fromFsDocument(doc);
      if (typeof data.json === 'string') raw.set(id, data.json);
    }
    const summaryJson = raw.get('summary');
    if (!summaryJson) return false;
    const summary = JSON.parse(summaryJson) as Record<string, any>;
    const chunkCount = Number(summary.__visitChunks) || 0;
    const visits: any[] = [];
    for (let i = 0; i < chunkCount; i++) {
      const chunkJson = raw.get(analyticsDocId(i));
      if (!chunkJson) return false; // incomplete remote copy: never adopt partial data
      visits.push(...(JSON.parse(chunkJson) as any[]));
    }
    delete summary.__visitChunks;
    const score = (a: any, v: number) =>
      (Number(a?.totalSessions) || 0) + (Number(a?.totalClicks) || 0) + v;
    const localVisits = Array.isArray(db.analytics?.visitRecords) ? db.analytics.visitRecords.length : 0;
    analyticsRemoteChunkCount = chunkCount;
    if (score(summary, visits.length) > score(db.analytics, localVisits)) {
      db.analytics = { ...db.analytics, ...summary, visitRecords: visits } as SiteDatabase['analytics'];
      analyticsDocHashes.clear();
      for (const [id, json] of raw) {
        analyticsDocHashes.set(id, crypto.createHash('sha1').update(json).digest('hex'));
      }
      return true;
    }
    if (!options?.deferSync) scheduleAnalyticsSync(db, 5_000);
    return false;
  } catch (err) {
    logFirestoreError('hydrateAnalyticsFromFirestore', err);
    return false;
  }
}

export async function hydratePublicCatalogFromFirestore(
  db: SiteDatabase,
  serverTokenOverride?: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive() || isFirestoreQuotaBlocked()) return false;
  if (pendingPublicCatalogHydration) return pendingPublicCatalogHydration;

  pendingPublicCatalogHydration = (async () => {
    const urls = getBaseUrls();
    if (!urls) return false;

    const auth = await resolveServerOnlyAuthToken(serverTokenOverride);

    try {
      const configResp = await fetchPublicFsGet('siteConfig/main', auth);
      if (configResp.status === 200 && configResp.doc) {
        cloudSyncState.cloudConfigExists = true;
        cloudSyncState.cloudConfigVerification = 'verified_exists';
        const { data } = fromFsDocument(configResp.doc);
        applySiteConfigFromFsData(db, data);
      } else if (configResp.status === 404) {
        cloudSyncState.cloudConfigExists = false;
        cloudSyncState.cloudConfigVerification = 'verified_absent';
      } else {
        cloudSyncState.cloudConfigVerification = 'error';
        cloudSyncState.lastSyncError = `Failed to verify siteConfig/main (HTTP ${configResp.status})`;
        return false;
      }

      const [poemsRes, proseRes, blogRes, productsRes, weeklyRes, songsHydrateRes] =
        await Promise.all([
          fetchPublicFsList('poems', auth),
          fetchPublicFsList('prose', auth),
          fetchPublicFsList('blogPosts', auth),
          fetchPublicFsList('products', auth),
          fetchPublicFsList('weeklyHighlights', auth),
          fetchAndApplySongsCollectionsFromFirestore(db, auth),
        ]);

      if (poemsRes.ok && poemsRes.docs.length > 0) {
        const parsedPoems = poemsRes.docs
          .map((doc) => {
            const { id, data } = fromFsDocument(doc);
            const poemId = sanitizeId(typeof data.id === 'string' && data.id ? data.id : id);
            if (!poemId) return null;
            return {
              order: typeof data.order === 'number' ? data.order : 0,
              poem: {
                id: poemId,
                title: String(data.title || ''),
                cycle: String(data.cycle || ''),
                year: typeof data.year === 'number' ? data.year : new Date().getFullYear(),
                excerpt: String(data.excerpt || ''),
                content: String(data.content || ''),
                ...(typeof data.note === 'string' && data.note ? { note: data.note } : {}),
                ...(typeof data.fontSize === 'string' ? { fontSize: data.fontSize as any } : {}),
                ...(typeof data.textAlign === 'string' ? { textAlign: data.textAlign as any } : {}),
                ...(typeof data.lineSpacing === 'string' ? { lineSpacing: data.lineSpacing as any } : {}),
                ...(typeof data.textColor === 'string' ? { textColor: data.textColor } : {}),
                ...(typeof data.backgroundColor === 'string' ? { backgroundColor: data.backgroundColor } : {}),
                ...(typeof data.imageUrl === 'string' && data.imageUrl ? { imageUrl: data.imageUrl } : {}),
                ...(data.imagePalette && typeof data.imagePalette === 'object' ? { imagePalette: data.imagePalette } : {}),
                ...(data.soundcloudTrack && typeof data.soundcloudTrack === 'object'
                  ? { soundcloudTrack: data.soundcloudTrack }
                  : {}),
                ...(Array.isArray(data.soundcloudTracks) ? { soundcloudTracks: data.soundcloudTracks } : {}),
                ...(typeof data.isCommunity === 'boolean' ? { isCommunity: data.isCommunity } : {}),
                ...(typeof data.authorUid === 'string' && data.authorUid ? { authorUid: data.authorUid } : {}),
                ...(typeof data.authorName === 'string' && data.authorName ? { authorName: data.authorName } : {}),
                ...(typeof data.authorPhotoUrl === 'string' && data.authorPhotoUrl
                  ? { authorPhotoUrl: data.authorPhotoUrl }
                  : {}),
                ...(typeof data.submissionId === 'string' && data.submissionId
                  ? { submissionId: data.submissionId }
                  : {}),
                ...(typeof data.workStatus === 'string' ? { workStatus: data.workStatus as any } : {}),
              },
            };
          })
          .filter((item): item is NonNullable<typeof item> => Boolean(item))
          .sort((a, b) => a.order - b.order)
          .map((item) => item.poem);
        if (parsedPoems.length > 0) {
          db.poems = parsedPoems;
        }
      }

      if (proseRes.ok && proseRes.docs.length > 0) {
        const prevProseMap = new Map<string, RawProseWork>(
          (db.prose || []).map((p) => [p.id, p])
        );
        const parsedProse = proseRes.docs
          .map((doc) => {
            const { id, data } = fromFsDocument(doc);
            const proseId = sanitizeId(typeof data.id === 'string' && data.id ? data.id : id);
            if (!proseId) return null;
            const prev = prevProseMap.get(proseId);
            const remoteContent = typeof data.content === 'string' ? data.content : '';
            const remoteChapters = Array.isArray(data.chapters) ? data.chapters : [];
            return {
              order: typeof data.order === 'number' ? data.order : 0,
              work: {
                id: proseId,
                title: String(data.title || ''),
                genre: String(data.genre || ''),
                pages: typeof data.pages === 'number' ? data.pages : 1,
                publishedAt: String(data.publishedAt || ''),
                slogan: String(data.slogan || ''),
                excerpt: String(data.excerpt || ''),
                content: remoteContent || prev?.content || '',
                chapters: remoteChapters.length > 0 ? remoteChapters : (prev?.chapters || []),
                tagIds: Array.isArray(data.tagIds) ? data.tagIds : [],
                ...(typeof data.status === 'string' ? { status: data.status as any } : {}),
                ...(typeof data.accessMode === 'string' ? { accessMode: data.accessMode as any } : {}),
                requiresAuth: Boolean(data.requiresAuth),
                isPaid: Boolean(data.isPaid),
                priceUah: typeof data.priceUah === 'number' ? data.priceUah : 0,
                moodboardUrls: Array.isArray(data.moodboardUrls) ? data.moodboardUrls : [],
                ...(prev?.pdfStorageKey ? { pdfStorageKey: prev.pdfStorageKey } : {}),
                ...(prev?.pdfFileName ? { pdfFileName: prev.pdfFileName } : {}),
                ...(prev?.pdfFileSize ? { pdfFileSize: prev.pdfFileSize } : {}),
                ...(typeof data.isCommunity === 'boolean' ? { isCommunity: data.isCommunity } : {}),
                ...(typeof data.authorUid === 'string' && data.authorUid ? { authorUid: data.authorUid } : {}),
                ...(typeof data.authorName === 'string' && data.authorName ? { authorName: data.authorName } : {}),
                ...(typeof data.authorPhotoUrl === 'string' && data.authorPhotoUrl
                  ? { authorPhotoUrl: data.authorPhotoUrl }
                  : {}),
                ...(typeof data.submissionId === 'string' && data.submissionId
                  ? { submissionId: data.submissionId }
                  : {}),
              } as RawProseWork,
            };
          })
          .filter((item): item is NonNullable<typeof item> => Boolean(item))
          .sort((a, b) => a.order - b.order)
          .map((item) => item.work);
        if (parsedProse.length > 0) {
          db.prose = parsedProse;
        }
      }

      if (blogRes.ok && blogRes.docs.length > 0) {
        const parsedBlog = blogRes.docs
          .map((doc) => {
            const { id, data } = fromFsDocument(doc);
            const postId = sanitizeId(typeof data.id === 'string' && data.id ? data.id : id);
            if (!postId) return null;
            return {
              order: typeof data.order === 'number' ? data.order : 0,
              post: {
                id: postId,
                title: String(data.title || ''),
                category: String(data.category || ''),
                publishedAt: String(data.publishedAt || ''),
                readingMinutes: typeof data.readingMinutes === 'number' ? data.readingMinutes : 1,
                coverImage: typeof data.coverImage === 'string' ? data.coverImage : '',
                excerpt: String(data.excerpt || ''),
                content: String(data.content || ''),
              },
            };
          })
          .filter((item): item is NonNullable<typeof item> => Boolean(item))
          .sort((a, b) => a.order - b.order)
          .map((item) => item.post);
        if (parsedBlog.length > 0) {
          db.blog = parsedBlog;
        }
      }

      if (productsRes.ok && productsRes.docs.length > 0) {
        const prevProdMap = new Map<string, RawStoreProduct>(
          (db.products || []).map((p) => [p.id, p])
        );
        const parsedProds = productsRes.docs
          .map((doc) => {
            const { id, data } = fromFsDocument(doc);
            const prodId = sanitizeId(typeof data.id === 'string' && data.id ? data.id : id);
            if (!prodId) return null;
            const prev = prevProdMap.get(prodId);
            return {
              order: typeof data.order === 'number' ? data.order : 0,
              product: {
                id: prodId,
                type: (typeof data.type === 'string' ? data.type : 'book') as any,
                title: String(data.title || ''),
                subtitle: String(data.subtitle || ''),
                priceUah: typeof data.priceUah === 'number' ? data.priceUah : 0,
                discountPercent: typeof data.discountPercent === 'number' ? data.discountPercent : 0,
                promoActive: Boolean(data.promoActive),
                promoLabel: String(data.promoLabel || ''),
                coverImage: String(data.coverImage || ''),
                description: String(data.description || ''),
                sampleExcerpt: String(data.sampleExcerpt || ''),
                formats: String(data.formats || ''),
                pages: typeof data.pages === 'number' ? data.pages : 0,
                year: typeof data.year === 'number' ? data.year : 0,
                binding: String(data.binding || ''),
                dimensions: String(data.dimensions || ''),
                material: String(data.material || ''),
                progressLabel: String(data.progressLabel || ''),
                wordCount: typeof data.wordCount === 'number' ? data.wordCount : 0,
                lastUpdated: String(data.lastUpdated || ''),
                ...(prev?.gdocGuestUrl ? { gdocGuestUrl: prev.gdocGuestUrl } : {}),
                ...(prev?.ebookFullText ? { ebookFullText: prev.ebookFullText } : {}),
                ...(prev?.ebookFileName ? { ebookFileName: prev.ebookFileName } : {}),
                ...(prev?.ebookMimeType ? { ebookMimeType: prev.ebookMimeType } : {}),
                ...(prev?.ebookFileSize ? { ebookFileSize: prev.ebookFileSize } : {}),
                ...(prev?.ebookStorageKey ? { ebookStorageKey: prev.ebookStorageKey } : {}),
              } as RawStoreProduct,
            };
          })
          .filter((item): item is NonNullable<typeof item> => Boolean(item))
          .sort((a, b) => a.order - b.order)
          .map((item) => item.product);
        if (parsedProds.length > 0) {
          db.products = parsedProds;
        }
      }

      if (weeklyRes.ok && weeklyRes.docs.length > 0) {
        const weeklyPoems: any[] = [];
        const weeklyProse: any[] = [];
        for (const doc of weeklyRes.docs) {
          const { id, data } = fromFsDocument(doc);
          const item = { ...data, id: sanitizeId(data.id || id) };
          if (data.targetType === 'poem') {
            weeklyPoems.push(item);
          } else if (data.targetType === 'prose') {
            weeklyProse.push(item);
          }
        }
        if (weeklyPoems.length > 0) db.weeklyPoems = weeklyPoems;
        if (weeklyProse.length > 0) db.weeklyProse = weeklyProse;
      }

      if (songsHydrateRes.hadSongsData) {
        reconcileSongLikesFromAccounts(db);
      }

      pruneDbByResetTimestamps(db);
      cloudSyncState.publicHydrated = true;
      cloudSyncState.hydratedSlices.add('public');
      return true;
    } catch (err) {
      logFirestoreError('hydratePublicCatalogFromFirestore', err);
      cloudSyncState.cloudConfigVerification = 'error';
      cloudSyncState.lastSyncError = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      pendingPublicCatalogHydration = null;
    }
  })();

  return pendingPublicCatalogHydration;
}

// ============================================================================
// Full Database Sync & Debounced Queue
// ============================================================================

function canonicalStringify(val: unknown): string {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) {
    return `[${val.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(val as Record<string, unknown>).sort();
  const parts: string[] = [];
  for (const k of keys) {
    const v = (val as Record<string, unknown>)[k];
    if (v === undefined) continue;
    parts.push(`${JSON.stringify(k)}:${canonicalStringify(v)}`);
  }
  return `{${parts.join(',')}}`;
}

function hashFieldsObj(obj: Record<string, unknown>): string {
  return crypto.createHash('sha1').update(canonicalStringify(obj)).digest('hex');
}

async function syncCollectionDiff(params: {
  collection: string;
  entries: Array<{ id: string; fields: Record<string, any> }>;
  docRoot: string;
  writes: any[];
  token: string;
  deleteRemoved?: boolean;
  preserveImmutableFields?: string[];
  preserveExistingCreatedAt?: boolean;
  forceRefresh?: boolean;
  onCommitHooks?: Array<() => void>;
}): Promise<void> {
  if (isFirestoreQuotaBlocked()) return;

  const desiredMap = new Map<string, Record<string, any>>();
  for (const e of params.entries) {
    if (e.id) desiredMap.set(e.id, e.fields);
  }

  const cached = collectionDiffCache.get(params.collection);
  const cacheFresh =
    !params.forceRefresh &&
    Boolean(cached && Date.now() - cached.fetchedAtMs < COLLECTION_CACHE_TTL_MS);

  const needsRemoteCheck =
    Boolean(params.deleteRemoved) ||
    Boolean(params.preserveImmutableFields && params.preserveImmutableFields.length > 0) ||
    Boolean(params.preserveExistingCreatedAt);

  let docIds = new Set<string>();
  let immutableById = new Map<string, Record<string, any>>();
  let createdAtById = new Map<string, any>();
  const lastCommittedHashById = new Map<string, string>(
    cached?.lastCommittedHashById ? cached.lastCommittedHashById.entries() : []
  );
  let canDeleteRemoved = false;

  if (cacheFresh && cached) {
    docIds = new Set(cached.docIds);
    immutableById = new Map(cached.immutableById);
    createdAtById = new Map(cached.createdAtById);
    canDeleteRemoved = Boolean(params.deleteRemoved);
  } else if (needsRemoteCheck) {
    const existing = await fetchFsList(params.collection, params.token);
    if (!existing.ok) {
      // Do not guess deletes or corrupt cache on failed list (e.g. 429/403)
      for (const [id, rawFieldsObj] of desiredMap.entries()) {
        const fieldsObj = { ...rawFieldsObj };
        const cachedImmut = cached?.immutableById.get(id);
        if (cachedImmut) {
          for (const [k, v] of Object.entries(cachedImmut)) {
            fieldsObj[k] = v;
          }
        }
        const prevCreatedAt = cached?.createdAtById.get(id);
        const timestampOptions = params.preserveExistingCreatedAt
          ? prevCreatedAt
            ? { timestampCreatedAtField: prevCreatedAt }
            : { transformCreatedAt: true }
          : undefined;
        params.writes.push(
          buildUpdateWithServerUpdatedAt(
            `${params.docRoot}/${params.collection}/${id}`,
            fieldsObj,
            timestampOptions
          )
        );
      }
      return;
    }

    canDeleteRemoved = Boolean(params.deleteRemoved);
    for (const doc of existing.docs) {
      const { id, data } = fromFsDocument(doc);
      if (!id) continue;
      docIds.add(id);
      if (params.preserveImmutableFields && params.preserveImmutableFields.length > 0) {
        const immut: Record<string, any> = {};
        for (const fieldName of params.preserveImmutableFields) {
          if (data[fieldName] !== undefined) {
            immut[fieldName] = data[fieldName];
          }
        }
        if (Object.keys(immut).length > 0) {
          immutableById.set(id, immut);
        }
      }
      if (doc.fields?.createdAt) {
        createdAtById.set(id, doc.fields.createdAt);
      }
      // Seed remote hash if cache had none yet so unchanged docs are skipped
      if (!lastCommittedHashById.has(id)) {
        const remoteComparable = { ...data };
        delete remoteComparable.updatedAt;
        if (params.preserveExistingCreatedAt) {
          delete remoteComparable.createdAt;
        }
        lastCommittedHashById.set(id, hashFieldsObj(remoteComparable));
      }
    }
  } else if (cached) {
    docIds = new Set(cached.docIds);
  }

  const nextHashById = new Map<string, string>(lastCommittedHashById);
  const nextDocIds = new Set<string>(docIds);
  const nextImmutableById = new Map<string, Record<string, any>>(immutableById);
  const nextCreatedAtById = new Map<string, any>(createdAtById);

  for (const [id, rawFieldsObj] of desiredMap.entries()) {
    const fieldsObj = { ...rawFieldsObj };
    const immut = immutableById.get(id);
    if (immut) {
      for (const [k, v] of Object.entries(immut)) {
        fieldsObj[k] = v;
      }
    }
    const contentHash = hashFieldsObj(fieldsObj);
    const existsRemotely = needsRemoteCheck ? docIds.has(id) : nextDocIds.has(id);
    if (existsRemotely && lastCommittedHashById.get(id) === contentHash) {
      continue;
    }

    const existingCreatedAtField = createdAtById.get(id);
    const timestampOptions = params.preserveExistingCreatedAt
      ? existingCreatedAtField
        ? { timestampCreatedAtField: existingCreatedAtField }
        : { transformCreatedAt: true }
      : undefined;
    params.writes.push(
      buildUpdateWithServerUpdatedAt(
        `${params.docRoot}/${params.collection}/${id}`,
        fieldsObj,
        timestampOptions
      )
    );
    nextDocIds.add(id);
    nextHashById.set(id, contentHash);
    if (params.preserveImmutableFields && params.preserveImmutableFields.length > 0) {
      const savedImmut: Record<string, any> = {};
      for (const f of params.preserveImmutableFields) {
        if (fieldsObj[f] !== undefined) savedImmut[f] = fieldsObj[f];
      }
      if (Object.keys(savedImmut).length > 0) {
        nextImmutableById.set(id, savedImmut);
      }
    }
  }

  if (canDeleteRemoved) {
    for (const id of docIds) {
      if (!desiredMap.has(id)) {
        params.writes.push({ delete: `${params.docRoot}/${params.collection}/${id}` });
        nextDocIds.delete(id);
        nextHashById.delete(id);
        nextImmutableById.delete(id);
        nextCreatedAtById.delete(id);
      }
    }
  }

  const fetchedAtMs = cacheFresh && cached ? cached.fetchedAtMs : Date.now();
  const commitHook = () => {
    collectionDiffCache.set(params.collection, {
      fetchedAtMs,
      docIds: nextDocIds,
      immutableById: nextImmutableById,
      createdAtById: nextCreatedAtById,
      lastCommittedHashById: nextHashById,
    });
  };
  if (params.onCommitHooks) {
    params.onCommitHooks.push(commitHook);
  } else {
    commitHook();
  }
}

export interface FirestoreSyncDetailedResult {
  ok: boolean;
  failedGroups: string[];
  error?: string;
}

export async function syncDatabaseToFirestore(
  db: SiteDatabase,
  idToken: string,
  adminUid?: string,
  slices?: string[],
  options?: { forceFullSync?: boolean; forceRefreshCollections?: boolean }
): Promise<boolean> {
  const res = await syncDatabaseToFirestoreDetailed(db, idToken, adminUid, slices, options);
  return res.ok;
}

export async function syncDatabaseToFirestoreDetailed(
  db: SiteDatabase,
  idToken: string,
  _adminUid?: string,
  slices?: string[],
  options?: { forceFullSync?: boolean; forceRefreshCollections?: boolean }
): Promise<FirestoreSyncDetailedResult> {
  return withFirestoreWriteLock(async (): Promise<FirestoreSyncDetailedResult> => {
    if (!isFirestorePersistenceActive()) {
      return { ok: false, failedGroups: [], error: 'Firestore persistence is disabled' };
    }
    if (isFirestoreQuotaBlocked()) {
      const msg = lastQuotaError || 'Firestore quota cooldown active (HTTP 429)';
      cloudSyncState.lastSyncOk = false;
      cloudSyncState.lastSyncError = msg;
      return { ok: false, failedGroups: [], error: msg };
    }
    const urls = getBaseUrls();
    if (!urls) {
      return { ok: false, failedGroups: [], error: 'Missing Firestore project URL' };
    }

    let auth = await resolveServerOnlyAuthToken(idToken);
    if (!auth) {
      cloudSyncState.lastSyncOk = false;
      cloudSyncState.lastSyncError = 'Missing Firestore auth token for sync';
      return { ok: false, failedGroups: [], error: cloudSyncState.lastSyncError };
    }

    // Probe siteConfig/main before writing to verify remote state (anti-wipe & auto-recovery check)
    if (cloudSyncState.cloudConfigVerification === 'unknown' || cloudSyncState.cloudConfigVerification === 'error') {
      let probe = await fetchFsGet('siteConfig/main', auth.token);
      if (auth.isServerToken && (probe.status === 401 || probe.status === 403)) {
        markServerFirestoreTokenForbidden();
        if (idToken && idToken.trim() && idToken.trim() !== auth.token) {
          auth = { token: idToken.trim(), isServerToken: false };
          probe = await fetchFsGet('siteConfig/main', auth.token);
        }
      }
      if (probe.status === 200) {
        cloudSyncState.cloudConfigExists = true;
        cloudSyncState.cloudConfigVerification = 'verified_exists';
      } else if (probe.status === 404) {
        cloudSyncState.cloudConfigExists = false;
        cloudSyncState.cloudConfigVerification = 'verified_absent';
      } else {
        cloudSyncState.cloudConfigVerification = 'error';
        cloudSyncState.lastSyncOk = false;
        cloudSyncState.lastSyncError = `Remote verification probe failed (HTTP ${probe.status})`;
        return { ok: false, failedGroups: [], error: cloudSyncState.lastSyncError };
      }
    }

    const forceRefresh = Boolean(options?.forceFullSync || options?.forceRefreshCollections);
    const syncAll =
      Boolean(options?.forceFullSync) ||
      !slices ||
      slices.length === 0 ||
      cloudSyncState.cloudConfigVerification === 'verified_absent';
    const sliceSet = new Set(slices || []);
    const writeGroups: Array<{ label: string; writes: any[]; onCommitHooks: Array<() => void> }> = [];
    const createWriteGroup = (
      label: string
    ): { writes: any[]; onCommitHooks: Array<() => void> } => {
      const group = { label, writes: [] as any[], onCommitHooks: [] as Array<() => void> };
      writeGroups.push(group);
      return group;
    };

    try {
      if (syncAll || sliceSet.has('meta') || sliceSet.has('songs') || !cloudSyncState.cloudConfigExists) {
        const { writes: configWrites } = createWriteGroup('siteConfig');
        configWrites.push(
          buildUpdateWithServerUpdatedAt(`${urls.docRoot}/siteConfig/main`, siteConfigToFsObj(db))
        );
      }

      if (syncAll || sliceSet.has('community')) {
        const { writes: chatWrites, onCommitHooks } = createWriteGroup('chatMessages');
        const deletedChatSet = new Set(
          Array.isArray(db.deletedChatMessageIds) ? db.deletedChatMessageIds : []
        );
        const chatEntries = (db.chatMessages || [])
          .filter((message) => Boolean(message?.id && !deletedChatSet.has(message.id)))
          .map((message) => {
            const id = sanitizeId(message?.id);
            const authorUid = sanitizeId(message?.authorUid);
            const text = typeof message?.text === 'string' ? message.text.slice(0, 600) : '';
            if (!id || !authorUid || !text) return null;
            const authorPhotoUrl = sanitizeMediaUrl(message.authorPhotoUrl, 500);
            return {
              id,
              fields: {
                id,
                authorUid,
                authorName: (String(message.authorName || 'Читач').trim() || 'Читач').slice(0, 80),
                ...(authorPhotoUrl ? { authorPhotoUrl } : {}),
                ...(typeof message.isAdmin === 'boolean' ? { isAdmin: message.isAdmin } : {}),
                ...(typeof message.isSystem === 'boolean' ? { isSystem: message.isSystem } : {}),
                ...(typeof message.systemKind === 'string' ? { systemKind: message.systemKind } : {}),
                text,
                ...(message.attachment ? { attachment: message.attachment } : {}),
                ...(message.replyTo ? { replyTo: message.replyTo } : {}),
                ...(message.editedAt ? { editedAt: message.editedAt } : {}),
                ...(message.reactions ? { reactions: message.reactions } : {}),
              },
            };
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
        await syncCollectionDiff({
          collection: 'chatMessages',
          entries: chatEntries,
          docRoot: urls.docRoot,
          writes: chatWrites,
          token: auth.token,
          deleteRemoved: true,
          preserveExistingCreatedAt: true,
          forceRefresh,
          onCommitHooks,
        });
        const chatState = createWriteGroup('chatState');
        chatState.writes.push(buildUpdateWithServerUpdatedAt(`${urls.docRoot}/chatState/main`, {
          id: 'main',
          chatMetaJson: JSON.stringify(db.chatMeta || {}),
          chatReportsJson: JSON.stringify(Array.isArray(db.chatReports) ? db.chatReports.slice(0, 100) : []),
          ...(db.chatClearedAt ? { chatClearedAt: String(db.chatClearedAt).slice(0, 64) } : {}),
        }));
      }

      if (
        syncAll ||
        sliceSet.has('community') ||
        sliceSet.has('poems') ||
        sliceSet.has('prose') ||
        sliceSet.has('products')
      ) {
        const deletedReviews = new Set([
          ...(Array.isArray(db.deletedReviewIds) ? db.deletedReviewIds : []),
          ...deletedReviewIdsQueue,
        ]);
        const reviewGroup = createWriteGroup('reviews');
        const reviewEntries = (db.reviews || [])
          .filter((review) => review && !deletedReviews.has(review.id))
          .map((review) => {
            const id = sanitizeId(review.id);
            const targetId = sanitizeId(review.targetId);
            const authorUid = sanitizeId(review.authorUid);
            if (!id || !targetId || !authorUid) return null;
            const authorPhotoUrl = sanitizeMediaUrl(review.authorPhotoUrl, 500);
            return {
              id,
              fields: {
                id,
                targetType: review.targetType,
                targetId,
                authorUid,
                authorName: (String(review.authorName || 'Гість').trim() || 'Гість').slice(0, 80),
                ...(authorPhotoUrl ? { authorPhotoUrl } : {}),
                rating:
                  typeof review.rating === 'number' && review.rating >= 0.1
                    ? Math.min(5, review.rating)
                    : null,
                comment: String(review.comment || '').slice(0, 1500),
              },
            };
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
        await syncCollectionDiff({
          collection: 'reviews',
          entries: reviewEntries,
          docRoot: urls.docRoot,
          writes: reviewGroup.writes,
          token: auth.token,
          deleteRemoved: true,
          preserveExistingCreatedAt: true,
          forceRefresh,
          onCommitHooks: reviewGroup.onCommitHooks,
        });
      }

      if (syncAll || sliceSet.has('songs')) {
        const { writes: songWrites, onCommitHooks: songCommitHooks } = createWriteGroup('songs');
        const songEntries = (db.songs || [])
          .map((song, idx) => {
            const obj = songToFsObj(song, idx);
            return obj ? { id: obj.id, fields: obj } : null;
          })
          .filter((x): x is { id: string; fields: Record<string, any> } => Boolean(x));
        await syncCollectionDiff({
          collection: 'songs',
          entries: songEntries,
          docRoot: urls.docRoot,
          writes: songWrites,
          token: auth.token,
          deleteRemoved: true,
          preserveImmutableFields: ['addedAt'],
          forceRefresh,
          onCommitHooks: songCommitHooks,
        });

        const { writes: colWrites, onCommitHooks: colCommitHooks } = createWriteGroup('songCollections');
        const colEntries = (db.songCollections || [])
          .map((col, idx) => {
            const obj = songCollectionToFsObj(col, idx);
            return obj ? { id: obj.id, fields: obj } : null;
          })
          .filter((x): x is { id: string; fields: Record<string, any> } => Boolean(x));
        await syncCollectionDiff({
          collection: 'songCollections',
          entries: colEntries,
          docRoot: urls.docRoot,
          writes: colWrites,
          token: auth.token,
          deleteRemoved: true,
          preserveImmutableFields: ['createdAt'],
          forceRefresh,
          onCommitHooks: colCommitHooks,
        });

        const { writes: likeWrites, onCommitHooks: likeCommitHooks } = createWriteGroup('songLikes');
        const songLikeEntries: Array<{ id: string; fields: Record<string, any> }> = [];
        for (const [rawId, uids] of Object.entries(db.songLikes || {})) {
          const sId = sanitizeId(rawId);
          if (!sId || !Array.isArray(uids) || uids.length === 0) continue;
          const cleanUids = Array.from(new Set(uids.map((u) => sanitizeId(u)).filter(Boolean))).slice(0, 20000);
          if (cleanUids.length === 0) continue;
          songLikeEntries.push({
            id: sId,
            fields: { id: sId, songId: sId, likedUids: cleanUids },
          });
        }
        await syncCollectionDiff({
          collection: 'songLikes',
          entries: songLikeEntries,
          docRoot: urls.docRoot,
          writes: likeWrites,
          token: auth.token,
          deleteRemoved: true,
          forceRefresh,
          onCommitHooks: likeCommitHooks,
        });

        const { writes: subWrites, onCommitHooks: subCommitHooks } = createWriteGroup('songSubmissions');
        const deletedSongSubSet = new Set(
          Array.isArray(db.deletedSongSubmissionIds) ? db.deletedSongSubmissionIds : []
        );
        const songSubmissionEntries = (db.songSubmissions || [])
          .filter((sub) => sub && sub.id && !deletedSongSubSet.has(sub.id))
          .map((sub) => {
            const obj = songSubmissionToFsObj(sub, { isAdmin: true });
            return obj ? { id: obj.id, fields: obj } : null;
          })
          .filter((x): x is { id: string; fields: Record<string, any> } => Boolean(x));
        await syncCollectionDiff({
          collection: 'songSubmissions',
          entries: songSubmissionEntries,
          docRoot: urls.docRoot,
          writes: subWrites,
          token: auth.token,
          deleteRemoved: true,
          preserveImmutableFields: ['authorUid'],
          preserveExistingCreatedAt: true,
          forceRefresh,
          onCommitHooks: subCommitHooks,
        });
      }

    if (syncAll || sliceSet.has('poems')) {
      const { writes, onCommitHooks } = createWriteGroup('poems');
      const poemEntries = (db.poems || [])
        .map((poem, idx): { id: string; fields: Record<string, any> } | null => {
          const id = sanitizeId(poem.id);
          if (!id || !poem.title) return null;
          const scTrack = cleanSoundCloudTrackForRule(poem.soundcloudTrack);
          const scTracks = Array.isArray(poem.soundcloudTracks)
            ? poem.soundcloudTracks.map(cleanSoundCloudTrackForRule).filter(Boolean).slice(0, 10)
            : undefined;
          return {
            id,
            fields: {
              id,
              title: String(poem.title).slice(0, 200),
              cycle: String(poem.cycle || '').slice(0, 160),
              year: Math.max(1900, Math.min(2200, Math.round(Number(poem.year) || 2026))),
              excerpt: String(poem.excerpt || '').slice(0, 1000),
              content: String(poem.content || '').slice(0, 50000),
              note: String(poem.note || '').slice(0, 1000),
              ...(poem.fontSize ? { fontSize: String(poem.fontSize).slice(0, 10) } : {}),
              ...(poem.textAlign ? { textAlign: String(poem.textAlign).slice(0, 10) } : {}),
              ...(poem.lineSpacing ? { lineSpacing: String(poem.lineSpacing).slice(0, 10) } : {}),
              ...(poem.textColor ? { textColor: String(poem.textColor).slice(0, 32) } : {}),
              ...(poem.backgroundColor ? { backgroundColor: String(poem.backgroundColor).slice(0, 32) } : {}),
              ...(poem.imageUrl ? { imageUrl: sanitizeMediaUrl(poem.imageUrl, 1000) } : {}),
              ...(poem.imagePalette ? { imagePalette: poem.imagePalette } : {}),
              ...(scTrack ? { soundcloudTrack: scTrack } : {}),
              ...(scTracks && scTracks.length > 0 ? { soundcloudTracks: scTracks } : {}),
              ...(typeof poem.isCommunity === 'boolean' ? { isCommunity: poem.isCommunity } : {}),
              ...(poem.authorUid && sanitizeId(poem.authorUid) ? { authorUid: sanitizeId(poem.authorUid) } : {}),
              ...(poem.authorName ? { authorName: String(poem.authorName).slice(0, 80) } : {}),
              ...(poem.authorPhotoUrl && sanitizeMediaUrl(poem.authorPhotoUrl, 500)
                ? { authorPhotoUrl: sanitizeMediaUrl(poem.authorPhotoUrl, 500) }
                : {}),
              ...(poem.submissionId && sanitizeId(poem.submissionId)
                ? { submissionId: sanitizeId(poem.submissionId) }
                : {}),
              ...(poem.workStatus ? { workStatus: poem.workStatus } : {}),
              order: Math.max(0, Math.min(100000, idx)),
            },
          };
        })
        .filter((x): x is { id: string; fields: Record<string, any> } => Boolean(x));

      await syncCollectionDiff({
        collection: 'poems',
        entries: poemEntries,
        docRoot: urls.docRoot,
        writes,
        token: auth.token,
        deleteRemoved: true,
        forceRefresh,
        onCommitHooks,
      });
    }

    if (syncAll || sliceSet.has('prose')) {
      const { writes: proseWrites, onCommitHooks } = createWriteGroup('prose');
      const proseEntries: Array<{ id: string; fields: Record<string, any> }> = [];
      const privateEntries: Array<{ id: string; fields: Record<string, any> }> = [];

      (db.prose || []).forEach((work, idx) => {
        const id = sanitizeId(work.id);
        if (!id || !work.title) return;
        const accessMode =
          work.accessMode === 'paid' || (work.isPaid && Number(work.priceUah || 0) > 0)
            ? 'paid'
            : work.accessMode === 'authorized' || work.requiresAuth
              ? 'authorized'
              : 'public';
        const isPublic = accessMode === 'public';
        const fullContent = String(work.content || '').slice(0, 400000);
        const fullChapters = cleanProseChaptersForRule(work.chapters);
        const safeMood = (Array.isArray(work.moodboardUrls) ? work.moodboardUrls : [])
          .map((u) => sanitizeMediaUrl(u, 1000))
          .filter(Boolean)
          .slice(0, 20);

        proseEntries.push({
          id,
          fields: {
            id,
            title: String(work.title).slice(0, 240),
            genre: String(work.genre || '').slice(0, 120),
            pages: Math.max(1, Math.min(50000, Math.round(Number(work.pages) || 1))),
            publishedAt: String(work.publishedAt || '').slice(0, 120),
            slogan: String(work.slogan || '').slice(0, 500),
            excerpt: String(work.excerpt || '').slice(0, 2000),
            content: isPublic ? fullContent : '',
            chapters: isPublic ? fullChapters : [],
            tagIds: (Array.isArray(work.tagIds) ? work.tagIds : [])
              .map((t) => sanitizeId(t))
              .filter(Boolean)
              .slice(0, 30),
            status: work.status === 'in_progress' ? 'in_progress' : 'completed',
            accessMode,
            requiresAuth: accessMode === 'authorized',
            isPaid: accessMode === 'paid',
            priceUah: Math.max(0, Math.min(1000000, Number(work.priceUah) || 0)),
            moodboardUrls: safeMood,
            ...(typeof work.isCommunity === 'boolean' ? { isCommunity: work.isCommunity } : {}),
            ...(work.authorUid && sanitizeId(work.authorUid) ? { authorUid: sanitizeId(work.authorUid) } : {}),
            ...(work.authorName ? { authorName: String(work.authorName).slice(0, 80) } : {}),
            ...(work.authorPhotoUrl && sanitizeMediaUrl(work.authorPhotoUrl, 500)
              ? { authorPhotoUrl: sanitizeMediaUrl(work.authorPhotoUrl, 500) }
              : {}),
            ...(work.submissionId && sanitizeId(work.submissionId)
              ? { submissionId: sanitizeId(work.submissionId) }
              : {}),
            order: Math.max(0, Math.min(100000, idx)),
          },
        });

        if (!isPublic) {
          privateEntries.push({
            id,
            fields: {
              id,
              accessMode,
              content: fullContent,
              chapters: fullChapters,
              pdfStorageKey: String(work.pdfStorageKey || '').slice(0, 250),
              pdfFileName: String(work.pdfFileName || '').slice(0, 250),
              pdfFileSize: Math.max(0, Math.min(200000000, Math.round(Number(work.pdfFileSize) || 0))),
            },
          });
        }
      });

      await syncCollectionDiff({
        collection: 'prose',
        entries: proseEntries,
        docRoot: urls.docRoot,
        writes: proseWrites,
        token: auth.token,
        deleteRemoved: true,
        forceRefresh,
        onCommitHooks,
      });
      await syncCollectionDiff({
        collection: 'prosePrivate',
        entries: privateEntries,
        docRoot: urls.docRoot,
        writes: proseWrites,
        token: auth.token,
        deleteRemoved: true,
        forceRefresh,
        onCommitHooks,
      });
    }

    if (syncAll || sliceSet.has('blog')) {
      const { writes: blogWrites, onCommitHooks } = createWriteGroup('blog');
      const blogEntries = (db.blog || [])
        .map((post, idx): { id: string; fields: Record<string, any> } | null => {
          const id = sanitizeId(post.id);
          if (!id || !post.title) return null;
          return {
            id,
            fields: {
              id,
              title: String(post.title).slice(0, 240),
              category: String(post.category || '').slice(0, 120),
              publishedAt: String(post.publishedAt || '').slice(0, 120),
              readingMinutes: Math.max(1, Math.min(500, Math.round(Number(post.readingMinutes) || 1))),
              coverImage: sanitizeMediaUrl(post.coverImage, 1000),
              excerpt: String(post.excerpt || '').slice(0, 2000),
              content: String(post.content || '').slice(0, 200000),
              order: Math.max(0, Math.min(100000, idx)),
            },
          };
        })
        .filter((x): x is { id: string; fields: Record<string, any> } => Boolean(x));

      await syncCollectionDiff({
        collection: 'blogPosts',
        entries: blogEntries,
        docRoot: urls.docRoot,
        writes: blogWrites,
        token: auth.token,
        deleteRemoved: true,
        forceRefresh,
        onCommitHooks,
      });
    }

    if (syncAll || sliceSet.has('products')) {
      const { writes: productWrites, onCommitHooks } = createWriteGroup('products');
      const validTypes = new Set(['paper_book', 'ebook', 'wip_gdoc', 'poem_frame', 'painting']);
      const prodEntries: Array<{ id: string; fields: Record<string, any> }> = [];
      const secretEntries: Array<{ id: string; fields: Record<string, any> }> = [];

      (db.products || []).forEach((prod, idx) => {
        const id = sanitizeId(prod.id);
        if (!id || !prod.title) return;
        const pType = validTypes.has(prod.type) ? prod.type : 'paper_book';
        prodEntries.push({
          id,
          fields: {
            id,
            type: pType,
            title: String(prod.title).slice(0, 240),
            subtitle: String(prod.subtitle || '').slice(0, 300),
            priceUah: Math.max(0, Math.min(1000000, Number(prod.priceUah) || 0)),
            discountPercent: Math.max(0, Math.min(90, Number(prod.discountPercent) || 0)),
            promoActive: Boolean(prod.promoActive),
            promoLabel: String(prod.promoLabel || '').slice(0, 120),
            coverImage: sanitizeMediaUrl(prod.coverImage, 1000),
            description: String(prod.description || '').slice(0, 10000),
            sampleExcerpt: String(prod.sampleExcerpt || '').slice(0, 10000),
            formats: String(prod.formats || '').slice(0, 200),
            pages: Math.max(0, Math.min(50000, Math.round(Number(prod.pages) || 0))),
            year: Math.max(0, Math.min(2200, Math.round(Number(prod.year) || 0))),
            binding: String(prod.binding || '').slice(0, 200),
            dimensions: String(prod.dimensions || '').slice(0, 200),
            material: String(prod.material || '').slice(0, 200),
            progressLabel: String(prod.progressLabel || '').slice(0, 200),
            wordCount: Math.max(0, Math.min(5000000, Math.round(Number(prod.wordCount) || 0))),
            lastUpdated: String(prod.lastUpdated || '').slice(0, 120),
            order: Math.max(0, Math.min(100000, idx)),
          },
        });

        secretEntries.push({
          id,
          fields: {
            id,
            gdocGuestUrl: sanitizeHttpUrl(prod.gdocGuestUrl, 1000),
            ebookFullText: String(prod.ebookFullText || '').slice(0, 400000),
            ebookFileName: String(prod.ebookFileName || '').slice(0, 250),
            ebookMimeType: String(prod.ebookMimeType || '').slice(0, 150),
            ebookFileSize: Math.max(0, Math.min(200000000, Math.round(Number(prod.ebookFileSize) || 0))),
            ...(prod.ebookStorageKey ? { ebookStorageKey: String(prod.ebookStorageKey).slice(0, 250) } : {}),
          },
        });
      });

      await syncCollectionDiff({
        collection: 'products',
        entries: prodEntries,
        docRoot: urls.docRoot,
        writes: productWrites,
        token: auth.token,
        deleteRemoved: true,
        forceRefresh,
        onCommitHooks,
      });
      await syncCollectionDiff({
        collection: 'productSecrets',
        entries: secretEntries,
        docRoot: urls.docRoot,
        writes: productWrites,
        token: auth.token,
        deleteRemoved: true,
        forceRefresh,
        onCommitHooks,
      });
    }

    if (syncAll || sliceSet.has('poems') || sliceSet.has('prose') || sliceSet.has('weekly')) {
      const { writes: weeklyWrites, onCommitHooks } = createWriteGroup('weeklyHighlights');
      const weeklyEntries: Array<{ id: string; fields: Record<string, any> }> = [];
      for (const w of db.weeklyPoems || []) {
        const id = sanitizeId(w?.id);
        if (!id || !w.title || !w.weekKey) continue;
        weeklyEntries.push({
          id,
          fields: {
            ...w,
            id,
            targetType: 'poem',
            authorName: String(w.authorName || 'Андрій Даньків').slice(0, 80),
            title: String(w.title).slice(0, 240),
            content: String(w.content || '').slice(0, 400000),
            ratingAverage: Number(w.ratingAverage) || 0,
            ratingCount: Math.max(0, Math.round(Number(w.ratingCount) || 0)),
          },
        });
      }
      for (const w of db.weeklyProse || []) {
        const id = sanitizeId(w?.id);
        if (!id || !w.title || !w.weekKey) continue;
        weeklyEntries.push({
          id,
          fields: {
            ...w,
            id,
            targetType: 'prose',
            authorName: String(w.authorName || 'Андрій Даньків').slice(0, 80),
            title: String(w.title).slice(0, 240),
            content: String(w.content || '').slice(0, 400000),
            ratingAverage: Number(w.ratingAverage) || 0,
            ratingCount: Math.max(0, Math.round(Number(w.ratingCount) || 0)),
          },
        });
      }
      if (weeklyEntries.length > 0) {
        await syncCollectionDiff({
          collection: 'weeklyHighlights',
          entries: weeklyEntries,
          docRoot: urls.docRoot,
          writes: weeklyWrites,
          token: auth.token,
          deleteRemoved: false,
          forceRefresh,
          onCommitHooks,
        });
      }
    }

    const nonEmptyGroups = writeGroups.filter((g) => g.writes.length > 0);
    const writes = nonEmptyGroups.flatMap((g) => g.writes);
    if (writes.length === 0) {
      for (const group of writeGroups) {
        for (const hook of group.onCommitHooks) hook();
      }
      cloudSyncState.lastSyncAt = new Date().toISOString();
      cloudSyncState.lastSyncOk = true;
      cloudSyncState.lastSyncError = null;
      return { ok: true, failedGroups: [] };
    }

    let commitRes = await commitWritesDetailed(writes, auth.token);
    if (
      !commitRes.ok &&
      auth.isServerToken &&
      (commitRes.status === 401 || commitRes.status === 403)
    ) {
      markServerFirestoreTokenForbidden();
      if (idToken && idToken.trim() && idToken.trim() !== auth.token) {
        auth = { token: idToken.trim(), isServerToken: false };
        commitRes = await commitWritesDetailed(writes, auth.token);
      }
    }
    if (!commitRes.ok) {
      if ((commitRes.status === 400 || commitRes.status === 403) && nonEmptyGroups.length > 1) {
        const failedLabels: string[] = [];
        let lastErrText = commitRes.errorText || '';
        for (const group of nonEmptyGroups) {
          const groupRes = await commitWritesDetailed(group.writes, auth.token);
          if (!groupRes.ok) {
            failedLabels.push(`${group.label}(${groupRes.status})`);
            invalidateCollectionDiffCache(group.label);
            if (groupRes.errorText) lastErrText = groupRes.errorText;
          } else {
            for (const hook of group.onCommitHooks) hook();
            if (group.label === 'siteConfig') {
              cloudSyncState.cloudConfigExists = true;
              cloudSyncState.cloudConfigVerification = 'verified_exists';
            }
          }
        }
        cloudSyncState.lastSyncAt = new Date().toISOString();
        if (failedLabels.length === 0) {
          cloudSyncState.lastSyncOk = true;
          cloudSyncState.lastSyncError = null;
          return { ok: true, failedGroups: [] };
        }
        cloudSyncState.lastSyncOk = false;
        cloudSyncState.lastSyncError = `Partial commit failed [${failedLabels.join(', ')}]${lastErrText ? `: ${lastErrText}` : ''}`;
        if (!isFirestoreQuotaBlocked()) {
          logFirestoreError('syncDatabaseToFirestore', cloudSyncState.lastSyncError);
        }
        return { ok: false, failedGroups: failedLabels, error: cloudSyncState.lastSyncError };
      }
      const failedLabels = nonEmptyGroups.map((g) => `${g.label}(${commitRes.status})`);
      for (const g of nonEmptyGroups) invalidateCollectionDiffCache(g.label);
      cloudSyncState.lastSyncAt = new Date().toISOString();
      cloudSyncState.lastSyncOk = false;
      cloudSyncState.lastSyncError = `Commit failed (${commitRes.status})${commitRes.errorText ? `: ${commitRes.errorText}` : ''}`;
      return { ok: false, failedGroups: failedLabels, error: cloudSyncState.lastSyncError };
    }

    for (const group of writeGroups) {
      for (const hook of group.onCommitHooks) hook();
    }
    cloudSyncState.cloudConfigExists = true;
    cloudSyncState.cloudConfigVerification = 'verified_exists';
    cloudSyncState.lastSyncAt = new Date().toISOString();
    cloudSyncState.lastSyncOk = true;
    cloudSyncState.lastSyncError = null;
    return { ok: true, failedGroups: [] };
  } catch (err) {
    cloudSyncState.lastSyncAt = new Date().toISOString();
    cloudSyncState.lastSyncOk = false;
    cloudSyncState.lastSyncError = err instanceof Error ? err.message : String(err);
    logFirestoreError('syncDatabaseToFirestore', err);
    return { ok: false, failedGroups: [], error: cloudSyncState.lastSyncError };
  }
  });
}

export function queueDatabaseSyncToFirestore(
  db: SiteDatabase,
  idToken: string,
  adminUid: string,
  slices?: string[],
  options?: { flushImmediate?: boolean }
): void {
  if (!isFirestorePersistenceActive() || !idToken) return;

  const mergedSlices =
    pendingQueuedPayload?.slices && slices
      ? Array.from(new Set([...pendingQueuedPayload.slices, ...slices]))
      : slices;

  pendingQueuedPayload = {
    db,
    idToken,
    adminUid,
    slices: mergedSlices,
  };

  if (options?.flushImmediate) {
    void flushQueuedFirestoreSync(4500);
    return;
  }

  if (pendingQueuedTimer) return;
  pendingQueuedTimer = setTimeout(() => {
    pendingQueuedTimer = null;
    void flushQueuedFirestoreSync(4500);
  }, 800);
  pendingQueuedTimer.unref();
}

export async function flushQueuedFirestoreSync(timeoutMs = 4500): Promise<boolean> {
  if (pendingQueuedTimer) {
    clearTimeout(pendingQueuedTimer);
    pendingQueuedTimer = null;
  }

  if (!pendingQueuedPayload && !activeSyncPromise) {
    return true;
  }

  const runLoop = async (): Promise<boolean> => {
    syncInProgress = true;
    let lastOk = true;
    try {
      while (pendingQueuedPayload) {
        const next = pendingQueuedPayload;
        pendingQueuedPayload = null;
        lastOk = await syncDatabaseToFirestore(next.db, next.idToken, next.adminUid, next.slices);
      }
      return lastOk;
    } finally {
      syncInProgress = false;
      activeSyncPromise = null;
    }
  };

  if (!activeSyncPromise) {
    activeSyncPromise = runLoop();
  }

  if (!timeoutMs || timeoutMs <= 0) {
    return activeSyncPromise;
  }

  return Promise.race([
    activeSyncPromise,
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
  ]);
}

// ============================================================================
// Admin Secrets, Private Prose & Orders Hydration
// ============================================================================

export async function hydrateAdminSecretsFromFirestore(
  db: SiteDatabase,
  tokenOverride?: string,
  options?: { onTelegramBotToken?: (botToken: string) => void }
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return false;
  if (pendingAdminSecretsHydration) return pendingAdminSecretsHydration;

  pendingAdminSecretsHydration = (async () => {
    let auth = await resolveServerOnlyAuthToken(tokenOverride);
    if (!auth) return false;

    let changed = false;
    try {
      let [prodSecretsRes, prosePrivRes, telegramRes, monobankRes] = await Promise.all([
        fetchFsList('productSecrets', auth.token),
        fetchFsList('prosePrivate', auth.token),
        fetchFsGet('adminSecrets/telegram', auth.token),
        fetchFsGet('adminSecrets/monobank', auth.token),
      ]);
      if (
        auth.isServerToken &&
        [prodSecretsRes.status, prosePrivRes.status, telegramRes.status, monobankRes.status].some(
          (st) => st === 401 || st === 403
        )
      ) {
        markServerFirestoreTokenForbidden();
        const fallback = tokenOverride?.trim();
        if (fallback && fallback !== auth.token) {
          auth = { token: fallback, isServerToken: false };
          [prodSecretsRes, prosePrivRes, telegramRes, monobankRes] = await Promise.all([
            fetchFsList('productSecrets', auth.token),
            fetchFsList('prosePrivate', auth.token),
            fetchFsGet('adminSecrets/telegram', auth.token),
            fetchFsGet('adminSecrets/monobank', auth.token),
          ]);
        } else {
          return false;
        }
      }

      if (prodSecretsRes.ok && prodSecretsRes.docs.length > 0 && Array.isArray(db.products)) {
        const secretsById = new Map<string, Record<string, any>>();
        for (const doc of prodSecretsRes.docs) {
          const { id, data } = fromFsDocument(doc);
          secretsById.set(sanitizeId(data.id || id), data);
        }
        for (const prod of db.products) {
          const sec = secretsById.get(sanitizeId(prod.id));
          if (!sec) continue;
          if (typeof sec.gdocGuestUrl === 'string' && sec.gdocGuestUrl) {
            prod.gdocGuestUrl = sec.gdocGuestUrl;
            changed = true;
          }
          if (typeof sec.ebookFullText === 'string' && sec.ebookFullText) {
            prod.ebookFullText = sec.ebookFullText;
            changed = true;
          }
          if (typeof sec.ebookFileName === 'string' && sec.ebookFileName) {
            prod.ebookFileName = sec.ebookFileName;
            changed = true;
          }
          if (typeof sec.ebookMimeType === 'string' && sec.ebookMimeType) {
            prod.ebookMimeType = sec.ebookMimeType;
            changed = true;
          }
          if (typeof sec.ebookFileSize === 'number' && sec.ebookFileSize > 0) {
            prod.ebookFileSize = sec.ebookFileSize;
            changed = true;
          }
          if (typeof sec.ebookStorageKey === 'string' && sec.ebookStorageKey) {
            prod.ebookStorageKey = sec.ebookStorageKey;
            changed = true;
          }
        }
      }

      if (prosePrivRes.ok && prosePrivRes.docs.length > 0 && Array.isArray(db.prose)) {
        const privById = new Map<string, Record<string, any>>();
        for (const doc of prosePrivRes.docs) {
          const { id, data } = fromFsDocument(doc);
          privById.set(sanitizeId(data.id || id), data);
        }
        for (const work of db.prose) {
          const priv = privById.get(sanitizeId(work.id));
          if (!priv) continue;
          if (typeof priv.content === 'string' && priv.content) {
            work.content = priv.content;
            changed = true;
          }
          if (Array.isArray(priv.chapters) && priv.chapters.length > 0) {
            work.chapters = priv.chapters;
            changed = true;
          }
          if (typeof priv.pdfStorageKey === 'string' && priv.pdfStorageKey) {
            work.pdfStorageKey = priv.pdfStorageKey;
            changed = true;
          }
          if (typeof priv.pdfFileName === 'string' && priv.pdfFileName) {
            work.pdfFileName = priv.pdfFileName;
            changed = true;
          }
          if (typeof priv.pdfFileSize === 'number' && priv.pdfFileSize > 0) {
            work.pdfFileSize = priv.pdfFileSize;
            changed = true;
          }
        }
      }

      if (telegramRes.ok && telegramRes.doc) {
        const { data } = fromFsDocument(telegramRes.doc);
        if (typeof data.telegramBotToken === 'string' && data.telegramBotToken.trim()) {
          options?.onTelegramBotToken?.(data.telegramBotToken.trim());
          changed = true;
        }
      }

      if (monobankRes.ok && monobankRes.doc) {
        const { data } = fromFsDocument(monobankRes.doc);
        if (Array.isArray(data.processedMonobankTxIds) && data.processedMonobankTxIds.length > 0) {
          const localTx = Array.isArray(db.processedMonobankTxIds) ? db.processedMonobankTxIds : [];
          const remoteTx = (data.processedMonobankTxIds as unknown[])
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim().slice(0, 200));
          const mergedTx = Array.from(new Set([...localTx, ...remoteTx])).slice(-500);
          if (mergedTx.length !== localTx.length || mergedTx.some((v, idx) => localTx[idx] !== v)) {
            db.processedMonobankTxIds = mergedTx;
            changed = true;
          }
        }
        const rawWm = data.monobankJarWatermark;
        if (rawWm && typeof rawWm === 'object' && typeof rawWm.jarId === 'string' && rawWm.jarId.trim()) {
          const remoteWm: MonobankJarWatermark = {
            jarId: rawWm.jarId.trim().slice(0, 128),
            ...(typeof rawWm.extJarId === 'string' && rawWm.extJarId.trim()
              ? { extJarId: rawWm.extJarId.trim().slice(0, 128) }
              : {}),
            lastAmountKopecks: Math.max(0, Math.round(Number(rawWm.lastAmountKopecks) || 0)),
            ...(typeof rawWm.reconciledAt === 'string' && rawWm.reconciledAt
              ? { reconciledAt: rawWm.reconciledAt.slice(0, 64) }
              : {}),
            updatedAt:
              typeof rawWm.updatedAt === 'string' && rawWm.updatedAt
                ? rawWm.updatedAt.slice(0, 64)
                : new Date().toISOString(),
          };
          const localWm = db.monobankJarWatermark;
          const shouldTakeRemote =
            !localWm ||
            (localWm.jarId !== remoteWm.jarId &&
              parseIsoTimestampMs(remoteWm.updatedAt) > parseIsoTimestampMs(localWm.updatedAt)) ||
            (localWm.jarId === remoteWm.jarId &&
              (remoteWm.lastAmountKopecks > localWm.lastAmountKopecks ||
                parseIsoTimestampMs(remoteWm.updatedAt) > parseIsoTimestampMs(localWm.updatedAt)));
          if (shouldTakeRemote) {
            db.monobankJarWatermark = remoteWm;
            changed = true;
          }
        }
      }

      cloudSyncState.adminSecretsHydrated = true;
      return changed;
    } catch (err) {
      logFirestoreError('hydrateAdminSecretsFromFirestore', err);
      return false;
    } finally {
      pendingAdminSecretsHydration = null;
    }
  })();

  return pendingAdminSecretsHydration;
}

export async function syncAdminTelegramTokenToFirestore(
  botToken: string,
  adminToken?: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return false;
  const urls = getBaseUrls();
  if (!urls) return false;

  const outcome = await runWithServerOrOverrideAuth(adminToken, async (auth) => {
    const res = await commitWritesDetailed(
      [
        buildUpdateWithServerUpdatedAt(`${urls.docRoot}/adminSecrets/telegram`, {
          id: 'telegram',
          telegramBotToken: String(botToken || '').trim().slice(0, 200),
        }),
      ],
      auth.token
    );
    if (!res.ok && !(auth.isServerToken && (res.status === 401 || res.status === 403)) && res.status !== 429 && !isFirestoreQuotaBlocked()) {
      logFirestoreError('syncAdminTelegramTokenToFirestore', `Commit failed (${res.status}): ${res.errorText || ''}`);
    }
    return { ok: res.ok, status: res.status, value: res.ok };
  });
  return outcome?.value ?? false;
}

export async function syncAdminMonobankStateToFirestore(
  db: SiteDatabase,
  adminToken?: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return false;
  const urls = getBaseUrls();
  if (!urls) return false;

  const cleanTxIds = Array.isArray(db.processedMonobankTxIds)
    ? Array.from(
        new Set(
          db.processedMonobankTxIds
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim().slice(0, 200))
        )
      ).slice(-500)
    : [];

  const wm = db.monobankJarWatermark;
  const cleanWm: MonobankJarWatermark | undefined =
    wm && typeof wm.jarId === 'string' && wm.jarId.trim()
      ? {
          jarId: wm.jarId.trim().slice(0, 128),
          ...(typeof wm.extJarId === 'string' && wm.extJarId.trim()
            ? { extJarId: wm.extJarId.trim().slice(0, 128) }
            : {}),
          lastAmountKopecks: Math.max(
            0,
            Math.min(100_000_000_000, Math.round(Number(wm.lastAmountKopecks) || 0))
          ),
          ...(typeof wm.reconciledAt === 'string' && wm.reconciledAt.trim()
            ? { reconciledAt: wm.reconciledAt.trim().slice(0, 64) }
            : {}),
          updatedAt:
            typeof wm.updatedAt === 'string' && wm.updatedAt.trim()
              ? wm.updatedAt.trim().slice(0, 64)
              : new Date().toISOString(),
        }
      : undefined;

  const fieldsObj: Record<string, any> = {
    id: 'monobank',
    ...(cleanWm ? { monobankJarWatermark: cleanWm } : {}),
    ...(cleanTxIds.length > 0 ? { processedMonobankTxIds: cleanTxIds } : {}),
  };

  const outcome = await runWithServerOrOverrideAuth(adminToken, async (auth) => {
    const res = await commitWritesDetailed(
      [buildUpdateWithServerUpdatedAt(`${urls.docRoot}/adminSecrets/monobank`, fieldsObj)],
      auth.token
    );
    if (!res.ok && !(auth.isServerToken && (res.status === 401 || res.status === 403)) && res.status !== 429 && !isFirestoreQuotaBlocked()) {
      logFirestoreError('syncAdminMonobankStateToFirestore', `Commit failed (${res.status}): ${res.errorText || ''}`);
    }
    return { ok: res.ok, status: res.status, value: res.ok };
  });
  return outcome?.value ?? false;
}

export async function hydrateSingleAuthorizedProse(
  db: SiteDatabase,
  proseId: string,
  bearerToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return false;
  const safeId = sanitizeId(proseId);
  if (!safeId || !bearerToken) return false;
  const work = (db.prose || []).find((p) => p.id === safeId);
  if (!work) return false;

  const res = await fetchFsGet(`prosePrivate/${safeId}`, bearerToken);
  if (!res.ok || !res.doc) return false;
  const { data } = fromFsDocument(res.doc);
  let changed = false;
  if (typeof data.content === 'string' && data.content) {
    work.content = data.content;
    changed = true;
  }
  if (Array.isArray(data.chapters) && data.chapters.length > 0) {
    work.chapters = data.chapters;
    changed = true;
  }
  return changed;
}

// ============================================================================
// Community State Hydration (Chat, Donations, Reviews, Votes, Profiles)
// ============================================================================

function mergePublicProfileIntoGuestAccount(
  db: SiteDatabase,
  uid: string,
  data: Record<string, any>,
  doc: FsDocument
): boolean {
  const safeFbUid = sanitizeId(uid);
  if (!safeFbUid) return false;
  if (!Array.isArray(db.guestAccounts)) db.guestAccounts = [];

  const likedPoemIds = Array.isArray(data.likedPoemIds)
    ? Array.from(new Set(data.likedPoemIds.map((v: unknown) => sanitizeId(v)).filter(Boolean))).slice(0, 500)
    : undefined;
  const rawLikedSongs = Array.isArray(data.likedRadioTrackIds)
    ? data.likedRadioTrackIds
    : Array.isArray(data.likedSongIds)
      ? data.likedSongIds
      : undefined;
  const likedSongIds = rawLikedSongs
    ? Array.from(new Set(rawLikedSongs.map((v: unknown) => sanitizeId(v)).filter(Boolean))).slice(0, 500)
    : undefined;

  const docUpdatedAt =
    typeof data.updatedAt === 'string' && data.updatedAt
      ? data.updatedAt
      : doc.updateTime || new Date().toISOString();
  const docCreatedAt =
    typeof data.createdAt === 'string' && data.createdAt
      ? data.createdAt
      : doc.createTime || docUpdatedAt;

  const guestUid = sanitizeId(data.guestUid);
  let existing = db.guestAccounts.find(
    (a) => a.googleUid === safeFbUid || a.uid === safeFbUid || (guestUid && a.uid === guestUid)
  );

  if (!existing) {
    const newAcc: GuestAccountRecord = {
      uid: guestUid || safeFbUid,
      googleUid: safeFbUid,
      displayName:
        typeof data.displayName === 'string' && data.displayName.trim()
          ? data.displayName.trim().slice(0, 80)
          : 'Читач',
      email: '',
      emailVerified: true,
      ...(typeof data.photoUrl === 'string' && data.photoUrl ? { photoUrl: data.photoUrl } : {}),
      ...(likedPoemIds ? { likedPoemIds, likedUpdatedAt: docUpdatedAt } : {}),
      ...(likedSongIds ? { likedSongIds, songLikesUpdatedAt: docUpdatedAt } : {}),
      ...(typeof data.totalTimeSeconds === 'number'
        ? { totalTimeSeconds: Math.max(0, Math.round(data.totalTimeSeconds)) }
        : {}),
      ...(typeof data.purchasesCount === 'number'
        ? { purchasesCount: Math.max(0, Math.round(data.purchasesCount)) }
        : {}),
      ...(typeof data.donorChatText === 'string' && data.donorChatText
        ? { donorChatText: data.donorChatText }
        : {}),
      ...(typeof data.lastSeenAt === 'string' && data.lastSeenAt ? { lastSeenAt: data.lastSeenAt } : {}),
      createdAt: docCreatedAt,
      updatedAt: docUpdatedAt,
    };
    db.guestAccounts.push(newAcc);
    return true;
  }

  let changed = false;
  if (!existing.googleUid) {
    existing.googleUid = safeFbUid;
    changed = true;
  }
  const remoteMs = parseIsoTimestampMs(docUpdatedAt);
  const localSongMs = parseIsoTimestampMs(existing.songLikesUpdatedAt);
  if (likedSongIds && (remoteMs > localSongMs || !existing.likedSongIds?.length)) {
    const merged = Array.from(new Set([...(existing.likedSongIds || []), ...likedSongIds])).slice(0, 500);
    if (merged.length !== (existing.likedSongIds?.length || 0)) {
      existing.likedSongIds = merged;
      existing.songLikesUpdatedAt = docUpdatedAt;
      changed = true;
    }
  }
  const localPoemMs = parseIsoTimestampMs(existing.likedUpdatedAt);
  if (likedPoemIds && (remoteMs > localPoemMs || !existing.likedPoemIds?.length)) {
    const merged = Array.from(new Set([...(existing.likedPoemIds || []), ...likedPoemIds])).slice(0, 500);
    if (merged.length !== (existing.likedPoemIds?.length || 0)) {
      existing.likedPoemIds = merged;
      existing.likedUpdatedAt = docUpdatedAt;
      changed = true;
    }
  }
  if (typeof data.totalTimeSeconds === 'number' && data.totalTimeSeconds > (existing.totalTimeSeconds || 0)) {
    existing.totalTimeSeconds = Math.max(0, Math.round(data.totalTimeSeconds));
    changed = true;
  }
  if (typeof data.purchasesCount === 'number' && data.purchasesCount > (existing.purchasesCount || 0)) {
    existing.purchasesCount = Math.max(0, Math.round(data.purchasesCount));
    changed = true;
  }
  if (typeof data.donorChatText === 'string' && data.donorChatText && !existing.donorChatText) {
    existing.donorChatText = data.donorChatText;
    changed = true;
  }
  return changed;
}

export async function hydrateCommunityStateFromFirestore(
  db: SiteDatabase,
  tokenOverride?: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive() || isFirestoreQuotaBlocked()) return false;
  if (pendingCommunityHydration) return pendingCommunityHydration;

  pendingCommunityHydration = (async () => {
    const auth = await resolveServerOnlyAuthToken(tokenOverride);

    let changed = false;
    try {
      const [chatRes, donationsRes, reviewsRes, votesRes, profilesRes] = await Promise.all([
        fetchPublicFsList('chatMessages', auth),
        fetchPublicFsList('donations', auth),
        fetchPublicFsList('reviews', auth),
        fetchPublicFsList('workVotes', auth),
        fetchPublicFsList('publicProfiles', auth),
      ]);
      const chatStateRes = auth ? await fetchFsGet('chatState/main', auth.token) : null;

      if (chatStateRes?.ok && chatStateRes.doc) {
        const chatState = fromFsDocument(chatStateRes.doc).data;
        if (typeof chatState.chatMetaJson === 'string') {
          try {
            const parsed = JSON.parse(chatState.chatMetaJson);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              db.chatMeta = parsed;
              changed = true;
            }
          } catch { /* Ignore malformed cached chat metadata. */ }
        }
        if (typeof chatState.chatReportsJson === 'string') {
          try {
            const parsed = JSON.parse(chatState.chatReportsJson);
            if (Array.isArray(parsed)) {
              db.chatReports = parsed;
              changed = true;
            }
          } catch { /* Ignore malformed cached chat reports. */ }
        }
        if (typeof chatState.chatClearedAt === 'string') {
          db.chatClearedAt = chatState.chatClearedAt;
          changed = true;
        }
      }

      const chatCutoffIso = maxIsoTimestamp(db.chatClearedAt, db.activityResetAt);
      const chatCutoffMs = parseIsoTimestampMs(chatCutoffIso);

      const deletedChatSet = new Set(
        Array.isArray(db.deletedChatMessageIds) ? db.deletedChatMessageIds : []
      );
      if (Array.isArray(db.chatMessages) && deletedChatSet.size > 0) {
        const beforeLen = db.chatMessages.length;
        db.chatMessages = db.chatMessages.filter((m) => m && !deletedChatSet.has(m.id));
        if (db.chatMessages.length !== beforeLen) changed = true;
      }

      if (chatRes.ok && chatRes.docs.length > 0) {
        if (!Array.isArray(db.chatMessages)) db.chatMessages = [];
        const existingIds = new Set(db.chatMessages.map((m) => m?.id).filter(Boolean));
        for (const doc of chatRes.docs) {
          const { id, data } = fromFsDocument(doc);
          const msgId = sanitizeId(typeof data.id === 'string' && data.id ? data.id : id);
          if (!msgId || existingIds.has(msgId) || deletedChatSet.has(msgId)) continue;
          const createdAt =
            typeof data.createdAt === 'string' && data.createdAt
              ? data.createdAt
              : doc.createTime || new Date().toISOString();
          if (chatCutoffMs > 0 && parseIsoTimestampMs(createdAt) <= chatCutoffMs) {
            continue;
          }
          db.chatMessages.push({
            id: msgId,
            authorUid: String(data.authorUid || ''),
            authorName: String(data.authorName || 'Читач'),
            ...(typeof data.authorPhotoUrl === 'string' && data.authorPhotoUrl
              ? { authorPhotoUrl: data.authorPhotoUrl }
              : {}),
            ...(typeof data.isAdmin === 'boolean' ? { isAdmin: data.isAdmin } : {}),
            ...(typeof data.isSystem === 'boolean' ? { isSystem: data.isSystem } : {}),
            ...(typeof data.systemKind === 'string'
              ? { systemKind: data.systemKind as ChatSystemNewsKind }
              : {}),
            text: String(data.text || ''),
            ...(data.attachment && typeof data.attachment === 'object' ? { attachment: data.attachment } : {}),
            ...(data.replyTo && typeof data.replyTo === 'object' ? { replyTo: data.replyTo } : {}),
            ...(typeof data.editedAt === 'string' ? { editedAt: data.editedAt } : {}),
            ...(data.reactions && typeof data.reactions === 'object' ? { reactions: data.reactions } : {}),
            createdAt,
          });
          existingIds.add(msgId);
          changed = true;
        }
        db.chatMessages.sort((a, b) => parseIsoTimestampMs(a.createdAt) - parseIsoTimestampMs(b.createdAt));
      }

      const resetMs = parseIsoTimestampMs(db.activityResetAt);
      const deletedDonationSet = new Set(Array.isArray(db.deletedDonationIds) ? db.deletedDonationIds : []);
      const dirtyDonationSet = new Set(
        Array.isArray(db.pendingFirestoreSync?.donationIds) ? db.pendingFirestoreSync.donationIds : []
      );
      if (Array.isArray(db.donations) && deletedDonationSet.size > 0) {
        const beforeLen = db.donations.length;
        db.donations = db.donations.filter((d) => d && !deletedDonationSet.has(d.id));
        if (db.donations.length !== beforeLen) changed = true;
      }
      if (donationsRes.ok) {
        if (!Array.isArray(db.donations)) db.donations = [];
        const remoteDonationIds = new Set<string>();
        for (const doc of donationsRes.docs) {
          const { id, data } = fromFsDocument(doc);
          const donId = sanitizeId(typeof data.id === 'string' && data.id ? data.id : id);
          if (donId) remoteDonationIds.add(donId);
          if (mergeRemoteDonationRecord(db, donId, data, doc, deletedDonationSet, dirtyDonationSet, resetMs)) {
            changed = true;
          }
        }
        const beforePrune = db.donations.length;
        db.donations = db.donations.filter((d) =>
          Boolean(d?.id && !deletedDonationSet.has(d.id) && (remoteDonationIds.has(d.id) || dirtyDonationSet.has(d.id)))
        );
        if (db.donations.length !== beforePrune) {
          changed = true;
        }
      }

      const deletedSet = new Set(Array.isArray(db.deletedReviewIds) ? db.deletedReviewIds : []);
      for (const dId of deletedReviewIdsQueue) deletedSet.add(dId);

      if (reviewsRes.ok && reviewsRes.docs.length > 0) {
        if (!Array.isArray(db.reviews)) db.reviews = [];
        const existingReviewsById = new Map(db.reviews.map((review) => [review.id, review]));
        for (const doc of reviewsRes.docs) {
          const { id, data } = fromFsDocument(doc);
          const revId = sanitizeId(typeof data.id === 'string' && data.id ? data.id : id);
          if (!revId || deletedSet.has(revId)) continue;
          const createdAt = String(data.createdAt || doc.createTime || new Date().toISOString());
          if (resetMs > 0 && parseIsoTimestampMs(createdAt) <= resetMs) continue;
          const updatedAt = String(data.updatedAt || doc.updateTime || createdAt);
          const mappedReview: ReviewItem = {
            id: revId,
            targetType: (data.targetType === 'prose' || data.targetType === 'product' ? data.targetType : 'poem') as any,
            targetId: String(data.targetId || ''),
            authorUid: String(data.authorUid || ''),
            authorName: String(data.authorName || 'Читач'),
            ...(typeof data.authorPhotoUrl === 'string' && data.authorPhotoUrl
              ? { authorPhotoUrl: data.authorPhotoUrl }
              : {}),
            rating: typeof data.rating === 'number' ? data.rating : null,
            comment: String(data.comment || ''),
            createdAt,
            updatedAt,
          };
          const existingReview = existingReviewsById.get(revId);
          if (!existingReview) {
            db.reviews.push(mappedReview);
            existingReviewsById.set(revId, mappedReview);
            changed = true;
          } else if (
            parseIsoTimestampMs(updatedAt) > parseIsoTimestampMs(existingReview.updatedAt || existingReview.createdAt) ||
            existingReview.comment !== mappedReview.comment ||
            existingReview.authorName !== mappedReview.authorName
          ) {
            Object.assign(existingReview, mappedReview);
            changed = true;
          }
        }
      }

      if (votesRes.ok && votesRes.docs.length > 0) {
        for (const doc of votesRes.docs) {
          const { data } = fromFsDocument(doc);
          const createdAt = String(data.updatedAt || data.createdAt || doc.updateTime || '');
          if (resetMs > 0 && parseIsoTimestampMs(createdAt) <= resetMs) continue;
          const targetId = String(data.targetId || '');
          const userId = String(data.userId || '');
          const rating = Number(data.rating);
          if (!targetId || !userId || !Number.isFinite(rating) || rating <= 0) continue;
          const map =
            data.targetType === 'prose'
              ? db.proseVotes
              : data.targetType === 'product'
                ? db.productVotes
                : db.poemVotes;
          if (!map[targetId]) map[targetId] = {};
          if (map[targetId][userId] !== rating) {
            map[targetId][userId] = rating;
            changed = true;
          }
        }
      }

      if (profilesRes.ok && profilesRes.docs.length > 0) {
        for (const doc of profilesRes.docs) {
          const { id, data } = fromFsDocument(doc);
          const fbUid = sanitizeId(typeof data.uid === 'string' && data.uid ? data.uid : id);
          if (!fbUid) continue;
          if (mergePublicProfileIntoGuestAccount(db, fbUid, data, doc)) {
            changed = true;
          }
        }
      }

      if (auth && !isFirestoreQuotaBlocked()) {
        const gaRes = await hydrateGuestAccountsFromFirestore(db, auth.token);
        if (gaRes.changed) changed = true;
      }

      if (pruneDbByResetTimestamps(db)) {
        changed = true;
      }
      if (reconcileSongLikesFromAccounts(db)) {
        changed = true;
      }

      if (isFirestoreQuotaBlocked() && !changed) {
        return false;
      }

      cloudSyncState.communityHydrated = true;
      cloudSyncState.communityHydratedAtMs = Date.now();
      return changed;
    } catch (err) {
      logFirestoreError('hydrateCommunityStateFromFirestore', err);
      return false;
    } finally {
      pendingCommunityHydration = null;
    }
  })();

  return pendingCommunityHydration;
}

// ============================================================================
// Guest Likes, User Profiles, Poem Likes & Song Likes
// ============================================================================

export async function hydratePoemLikesFromFirestore(tokenOverride?: string): Promise<{
  ok: boolean;
  likesByPoemId: Map<string, Set<string>>;
  likesByUid: Map<string, Set<string>>;
}> {
  const likesByPoemId = new Map<string, Set<string>>();
  const likesByUid = new Map<string, Set<string>>();
  if (!isFirestorePersistenceActive()) {
    return { ok: true, likesByPoemId, likesByUid };
  }
  if (isFirestoreQuotaBlocked()) {
    return { ok: false, likesByPoemId, likesByUid };
  }
  const auth = await resolveServerOnlyAuthToken(tokenOverride);
  const res = await fetchPublicFsList('poemLikes', auth);
  if (!res.ok) {
    return { ok: false, likesByPoemId, likesByUid };
  }
  for (const doc of res.docs) {
    const { data } = fromFsDocument(doc);
    const poemId = sanitizeId(data.poemId);
    const userId = sanitizeId(data.userId);
    if (!poemId || !userId) continue;
    let pSet = likesByPoemId.get(poemId);
    if (!pSet) {
      pSet = new Set<string>();
      likesByPoemId.set(poemId, pSet);
    }
    pSet.add(userId);
    let uSet = likesByUid.get(userId);
    if (!uSet) {
      uSet = new Set<string>();
      likesByUid.set(userId, uSet);
    }
    uSet.add(poemId);
  }
  return { ok: true, likesByPoemId, likesByUid };
}

export async function hydrateGuestLikesFromFirestore(
  firebaseUid: string,
  idToken: string
): Promise<{
  ok: boolean;
  found?: boolean;
  hasLikedField?: boolean;
  likedPoemIds: string[];
  hasLikedSongsField?: boolean;
  likedSongIds: string[];
  updatedAt?: string;
  donorChatText?: string;
  totalTimeSeconds?: number;
  purchasesCount?: number;
}> {
  if (!isFirestorePersistenceActive()) {
    return { ok: true, found: false, hasLikedField: false, likedPoemIds: [], hasLikedSongsField: false, likedSongIds: [] };
  }
  const safeUid = sanitizeId(firebaseUid);
  if (!safeUid || !idToken) {
    return { ok: false, found: false, likedPoemIds: [], likedSongIds: [] };
  }

  const [userRes, profileRes] = await Promise.all([
    fetchFsGet(`users/${safeUid}`, idToken),
    fetchFsGet(`publicProfiles/${safeUid}`, idToken),
  ]);

  if (!userRes.ok && userRes.status !== 404 && !profileRes.ok && profileRes.status !== 404) {
    return { ok: false, found: false, likedPoemIds: [], likedSongIds: [] };
  }

  const userData = userRes.doc ? fromFsDocument(userRes.doc).data : {};
  const profData = profileRes.doc ? fromFsDocument(profileRes.doc).data : {};
  const found = Boolean(userRes.doc || profileRes.doc);

  const hasLikedField =
    Array.isArray(userData.likedPoemIds) || Array.isArray(profData.likedPoemIds);
  const likedPoemIds = Array.from(
    new Set(
      [
        ...(Array.isArray(userData.likedPoemIds) ? userData.likedPoemIds : []),
        ...(Array.isArray(profData.likedPoemIds) ? profData.likedPoemIds : []),
      ]
        .map((id: unknown) => sanitizeId(id))
        .filter(Boolean)
    )
  ).slice(0, 500);

  const rawUserSongs = Array.isArray(userData.likedRadioTrackIds)
    ? userData.likedRadioTrackIds
    : Array.isArray(userData.likedSongIds)
      ? userData.likedSongIds
      : null;
  const rawProfSongs = Array.isArray(profData.likedRadioTrackIds)
    ? profData.likedRadioTrackIds
    : Array.isArray(profData.likedSongIds)
      ? profData.likedSongIds
      : null;
  const hasLikedSongsField = rawUserSongs !== null || rawProfSongs !== null;
  const likedSongIds = Array.from(
    new Set(
      [...(rawUserSongs || []), ...(rawProfSongs || [])]
        .map((id: unknown) => sanitizeId(id))
        .filter(Boolean)
    )
  ).slice(0, 500);

  const updatedAt = maxIsoTimestamp(
    userData.updatedAt || userRes.doc?.updateTime,
    profData.updatedAt || profileRes.doc?.updateTime
  ) || undefined;

  return {
    ok: true,
    found,
    hasLikedField,
    likedPoemIds,
    hasLikedSongsField,
    likedSongIds,
    updatedAt,
    donorChatText:
      typeof profData.donorChatText === 'string' && profData.donorChatText
        ? profData.donorChatText
        : typeof userData.donorChatText === 'string'
          ? userData.donorChatText
          : undefined,
    totalTimeSeconds:
      typeof profData.totalTimeSeconds === 'number'
        ? profData.totalTimeSeconds
        : typeof userData.totalTimeSeconds === 'number'
          ? userData.totalTimeSeconds
          : undefined,
    purchasesCount: typeof profData.purchasesCount === 'number' ? profData.purchasesCount : undefined,
  };
}

export async function syncGuestLikesToFirestore(
  payload: {
    firebaseUid: string;
    email?: string;
    displayName?: string;
    likedPoemIds: string[];
    likedSongIds?: string[];
    photoUrl?: string;
    guestUid?: string;
    totalTimeSeconds?: number;
    purchasesCount?: number;
    donorChatText?: string;
  },
  idToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  const urls = getBaseUrls();
  if (!urls || !idToken) return false;

  const fbUid = sanitizeId(payload.firebaseUid);
  if (!fbUid) return false;

  const likedPoemIds = Array.from(
    new Set((payload.likedPoemIds || []).map((id) => sanitizeId(id)).filter(Boolean))
  ).slice(0, 500);
  const likedRadioTrackIds = Array.from(
    new Set((payload.likedSongIds || []).map((id) => sanitizeId(id)).filter(Boolean))
  ).slice(0, 500);
  const displayName = (String(payload.displayName || 'Читач').trim() || 'Читач').slice(0, 80);
  const email = typeof payload.email === 'string' ? payload.email.trim().slice(0, 254) : '';
  const hasValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const photoUrl = sanitizeMediaUrl(payload.photoUrl, 500);
  const guestUid = sanitizeId(payload.guestUid);

  const [existingUserResp, existingProfResp] = await Promise.all([
    hasValidEmail
      ? fetchFsGet(`users/${fbUid}`, idToken)
      : Promise.resolve<{ status: number; ok: boolean; doc?: FsDocument }>({ status: 404, ok: false }),
    fetchFsGet(`publicProfiles/${fbUid}`, idToken),
  ]);

  const buildWrites = (includePrivileged: boolean) => {
    const writes: any[] = [];
    if (hasValidEmail) {
      const existingCreatedAt = existingUserResp.doc?.fields?.createdAt;
      writes.push(
        buildUpdateWithServerUpdatedAt(
          `${urls.docRoot}/users/${fbUid}`,
          {
            uid: fbUid,
            email,
            displayName,
            likedPoemIds,
            likedRadioTrackIds,
            ...(includePrivileged && payload.donorChatText
              ? { donorChatText: String(payload.donorChatText).slice(0, 120) }
              : {}),
            ...(includePrivileged && typeof payload.totalTimeSeconds === 'number'
              ? { totalTimeSeconds: Math.max(0, Math.round(payload.totalTimeSeconds)) }
              : {}),
            lastSeenAt: new Date().toISOString(),
          },
          existingCreatedAt
            ? { timestampCreatedAtField: existingCreatedAt }
            : { transformCreatedAt: true }
        )
      );
    }

    const existingProfCreatedAt = existingProfResp.doc?.fields?.createdAt;
    writes.push(
      buildUpdateWithServerUpdatedAt(
        `${urls.docRoot}/publicProfiles/${fbUid}`,
        {
          uid: fbUid,
          displayName,
          ...(photoUrl ? { photoUrl } : {}),
          likedPoemIds,
          likedRadioTrackIds,
          ...(includePrivileged && guestUid ? { guestUid } : {}),
          ...(includePrivileged && typeof payload.totalTimeSeconds === 'number'
            ? { totalTimeSeconds: Math.max(0, Math.round(payload.totalTimeSeconds)) }
            : {}),
          ...(includePrivileged && typeof payload.purchasesCount === 'number'
            ? { purchasesCount: Math.max(0, Math.round(payload.purchasesCount)) }
            : {}),
          ...(includePrivileged && payload.donorChatText
            ? { donorChatText: String(payload.donorChatText).slice(0, 80) }
            : {}),
          lastSeenAt: new Date().toISOString(),
        },
        existingProfCreatedAt
          ? { timestampCreatedAtField: existingProfCreatedAt }
          : { transformCreatedAt: true }
      )
    );
    return writes;
  };

  const firstAttempt = await commitWritesDetailed(buildWrites(true), idToken);
  if (firstAttempt.ok) return true;
  if (firstAttempt.status === 403) {
    const fallbackAttempt = await commitWritesDetailed(buildWrites(false), idToken);
    return fallbackAttempt.ok;
  }
  return false;
}

export async function syncPublicUserProfileToFirestore(
  payload: {
    firebaseUid: string;
    guestUid?: string;
    displayName?: string;
    photoUrl?: string;
    likedPoemIds?: string[];
    likedSongIds?: string[];
    totalTimeSeconds?: number;
    purchasesCount?: number;
    donorChatText?: string;
  },
  token?: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  const urls = getBaseUrls();
  if (!urls) return false;
  const auth = await resolveServerOnlyAuthToken(token);
  if (!auth) return false;

  const fbUid = sanitizeId(payload.firebaseUid);
  if (!fbUid) return false;

  const existing = await fetchFsGet(`publicProfiles/${fbUid}`, auth.token);
  const existingCreatedAt = existing.doc?.fields?.createdAt;
  const existingData = existing.doc ? fromFsDocument(existing.doc).data : {};

  const displayName = (String(payload.displayName || existingData.displayName || 'Читач').trim() || 'Читач').slice(0, 80);
  const photoUrl = sanitizeMediaUrl(payload.photoUrl, 500);
  const guestUid = sanitizeId(payload.guestUid);

  const buildWrite = (includePrivileged: boolean) =>
    buildUpdateWithServerUpdatedAt(
      `${urls.docRoot}/publicProfiles/${fbUid}`,
      {
        uid: fbUid,
        displayName,
        ...(photoUrl ? { photoUrl } : {}),
        ...(Array.isArray(payload.likedPoemIds)
          ? { likedPoemIds: Array.from(new Set(payload.likedPoemIds.map(sanitizeId).filter(Boolean))).slice(0, 500) }
          : Array.isArray(existingData.likedPoemIds)
            ? { likedPoemIds: existingData.likedPoemIds }
            : {}),
        ...(Array.isArray(payload.likedSongIds)
          ? { likedRadioTrackIds: Array.from(new Set(payload.likedSongIds.map(sanitizeId).filter(Boolean))).slice(0, 500) }
          : Array.isArray(existingData.likedRadioTrackIds)
            ? { likedRadioTrackIds: existingData.likedRadioTrackIds }
            : {}),
        ...(includePrivileged && guestUid ? { guestUid } : {}),
        ...(includePrivileged && typeof payload.totalTimeSeconds === 'number'
          ? { totalTimeSeconds: Math.max(0, Math.round(payload.totalTimeSeconds)) }
          : {}),
        ...(includePrivileged && typeof payload.purchasesCount === 'number'
          ? { purchasesCount: Math.max(0, Math.round(payload.purchasesCount)) }
          : {}),
        ...(includePrivileged && payload.donorChatText
          ? { donorChatText: String(payload.donorChatText).slice(0, 80) }
          : {}),
        lastSeenAt: new Date().toISOString(),
      },
      existingCreatedAt
        ? { timestampCreatedAtField: existingCreatedAt }
        : { transformCreatedAt: true }
    );

  const res = await commitWritesDetailed([buildWrite(true)], auth.token);
  if (res.ok) return true;
  if (res.status === 403) {
    const retry = await commitWritesDetailed([buildWrite(false)], auth.token);
    return retry.ok;
  }
  return false;
}

export async function syncPoemLikeEntryToFirestore(
  payload: { poemId: string; firebaseUid: string; liked: boolean },
  idToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  const urls = getBaseUrls();
  if (!urls || !idToken) return false;
  const poemId = sanitizeId(payload.poemId);
  const fbUid = sanitizeId(payload.firebaseUid);
  if (!poemId || !fbUid) return false;
  const docId = sanitizeCompositeId(`${poemId}__${fbUid}`);

  if (payload.liked) {
    const res = await commitWritesDetailed(
      [
        {
          update: {
            name: `${urls.docRoot}/poemLikes/${docId}`,
            fields: toFsFields({
              id: docId,
              poemId,
              userId: fbUid,
            }),
          },
          updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
      idToken
    );
    return res.ok;
  }

  const res = await commitWritesDetailed(
    [{ delete: `${urls.docRoot}/poemLikes/${docId}` }],
    idToken
  );
  return res.ok;
}

export async function syncUserPoemLikeEntriesToFirestore(
  payload: { firebaseUid: string; likedPoemIds: string[] },
  idToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  const urls = getBaseUrls();
  if (!urls || !idToken) return false;
  const fbUid = sanitizeId(payload.firebaseUid);
  if (!fbUid) return false;

  const writes = Array.from(new Set((payload.likedPoemIds || []).map(sanitizeId).filter(Boolean)))
    .slice(0, 200)
    .map((poemId) => {
      const docId = sanitizeCompositeId(`${poemId}__${fbUid}`);
      return {
        update: {
          name: `${urls.docRoot}/poemLikes/${docId}`,
          fields: toFsFields({ id: docId, poemId, userId: fbUid }),
        },
        updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
      };
    });

  if (writes.length === 0) return true;
  const res = await commitWritesDetailed(writes, idToken);
  return res.ok;
}

export async function syncSingleSongLikesToFirestore(
  songId: string,
  likedUids: string[],
  adminToken?: string
): Promise<boolean> {
  return withFirestoreWriteLock(async () => {
    if (!isFirestorePersistenceActive()) return true;
    const urls = getBaseUrls();
    if (!urls) return false;
    const auth = await resolveServerOnlyAuthToken(adminToken);
    if (!auth) return false;

    const safeSongId = sanitizeId(songId);
    if (!safeSongId) return false;
    const cleanUids = Array.from(new Set((likedUids || []).map(sanitizeId).filter(Boolean))).slice(0, 20000);

    if (cleanUids.length === 0) {
      const delRes = await commitWritesDetailed(
        [{ delete: `${urls.docRoot}/songLikes/${safeSongId}` }],
        auth.token
      );
      if (delRes.ok) invalidateCollectionDiffCache('songLikes');
      return delRes.ok;
    }

    const res = await commitWritesDetailed(
      [
        buildUpdateWithServerUpdatedAt(`${urls.docRoot}/songLikes/${safeSongId}`, {
          id: safeSongId,
          songId: safeSongId,
          likedUids: cleanUids,
        }),
      ],
      auth.token
    );
    if (res.ok) invalidateCollectionDiffCache('songLikes');
    return res.ok;
  });
}

export async function deleteGuestAccountFromFirestore(params: {
  firebaseUid?: string;
  likedPoemIds?: string[];
  idToken?: string;
  adminToken?: string;
}): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  const urls = getBaseUrls();
  if (!urls) return false;
  const fbUid = sanitizeId(params.firebaseUid);
  if (!fbUid) return true;

  const tok = params.adminToken || params.idToken;
  const auth = await resolveServerOnlyAuthToken(tok);
  const writes: any[] = [];

  if (params.adminToken) {
    writes.push(
      { delete: `${urls.docRoot}/users/${fbUid}` },
      { delete: `${urls.docRoot}/publicProfiles/${fbUid}` }
    );
  }
  for (const poemId of params.likedPoemIds || []) {
    const safePoem = sanitizeId(poemId);
    if (safePoem) {
      writes.push({ delete: `${urls.docRoot}/poemLikes/${sanitizeCompositeId(`${safePoem}__${fbUid}`)}` });
    }
  }

  let ok = true;
  if (writes.length > 0 && auth) {
    const res = await commitWritesDetailed(writes, auth.token);
    if (!res.ok) ok = false;
  }
  await deleteGuestAccountDocFromFirestore(fbUid, params.adminToken);
  return ok;
}

// ============================================================================
// Reviews & Work Votes
// ============================================================================

export async function syncWorkVoteToFirestore(
  payload: {
    targetType: 'poem' | 'prose' | 'product';
    targetId: string;
    firebaseUid: string;
    rating: number;
  },
  idToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  idToken = await resolveFirestoreWriteToken(idToken);
  const urls = getBaseUrls();
  if (!urls || !idToken) return false;
  const targetId = sanitizeId(payload.targetId);
  const fbUid = sanitizeId(payload.firebaseUid);
  if (!targetId || !fbUid) return false;

  const docId = sanitizeCompositeId(`${payload.targetType}__${targetId}__${fbUid}`);
  const existing = await fetchFsGet(`workVotes/${docId}`, idToken);
  const existingCreatedAt = existing.doc?.fields?.createdAt;

  const res = await commitWritesDetailed(
    [
      buildUpdateWithServerUpdatedAt(
        `${urls.docRoot}/workVotes/${docId}`,
        {
          id: docId,
          targetType: payload.targetType,
          targetId,
          userId: fbUid,
          rating: Math.max(0.1, Math.min(5, Number(payload.rating) || 5)),
        },
        existingCreatedAt
          ? { timestampCreatedAtField: existingCreatedAt }
          : { transformCreatedAt: true }
      ),
    ],
    idToken
  );
  return res.ok;
}

export async function deleteWorkVoteFromFirestore(
  payload: { targetType: 'poem' | 'prose' | 'product'; targetId: string; firebaseUid: string },
  idToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  idToken = await resolveFirestoreWriteToken(idToken);
  const urls = getBaseUrls();
  if (!urls || !idToken) return false;
  const targetId = sanitizeId(payload.targetId);
  const fbUid = sanitizeId(payload.firebaseUid);
  if (!targetId || !fbUid) return false;
  const docId = sanitizeCompositeId(`${payload.targetType}__${targetId}__${fbUid}`);
  const res = await commitWritesDetailed([{ delete: `${urls.docRoot}/workVotes/${docId}` }], idToken);
  return res.ok;
}

export async function syncReviewToFirestore(
  payload: {
    id: string;
    targetType: 'poem' | 'prose' | 'product';
    targetId: string;
    firebaseUid: string;
    authorName: string;
    authorPhotoUrl?: string;
    rating: number | null;
    comment: string;
  },
  idToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  idToken = await resolveFirestoreWriteToken(idToken);
  const urls = getBaseUrls();
  if (!urls || !idToken) return false;

  const revId = sanitizeId(payload.id);
  const targetId = sanitizeId(payload.targetId);
  const authorUid = sanitizeId(payload.firebaseUid);
  if (!revId || !targetId || !authorUid) return false;

  const photoUrl = sanitizeMediaUrl(payload.authorPhotoUrl, 500);
  const res = await commitWritesDetailed(
    [
      {
        update: {
          name: `${urls.docRoot}/reviews/${revId}`,
          fields: toFsFields({
            id: revId,
            targetType: payload.targetType,
            targetId,
            authorUid,
            authorName: (String(payload.authorName || 'Читач').trim() || 'Читач').slice(0, 80),
            ...(photoUrl ? { authorPhotoUrl: photoUrl } : {}),
            rating:
              typeof payload.rating === 'number' && payload.rating >= 0.1
                ? Math.min(5, payload.rating)
                : null,
            comment: String(payload.comment || '').slice(0, 1500),
          }),
        },
        updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
      },
    ],
    idToken
  );
  return res.ok;
}

export async function updateSingleReviewInFirestore(
  reviewId: string,
  comment: string,
  idToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  idToken = await resolveFirestoreWriteToken(idToken);
  const urls = getBaseUrls();
  if (!urls || !idToken) return false;
  const revId = sanitizeId(reviewId);
  if (!revId) return false;
  const existing = await fetchFsGet(`reviews/${revId}`, idToken);
  if (!existing.ok || !existing.doc) return false;

  const nextFields = { ...(existing.doc.fields || {}), comment: { stringValue: String(comment || '').slice(0, 1500) } };
  const res = await commitWritesDetailed(
    [
      {
        update: {
          name: `${urls.docRoot}/reviews/${revId}`,
          fields: nextFields,
        },
        updateMask: { fieldPaths: ['comment'] },
      },
    ],
    idToken
  );
  return res.ok;
}

export async function deleteSingleReviewInFirestore(
  reviewId: string,
  idToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  idToken = await resolveFirestoreWriteToken(idToken);
  const urls = getBaseUrls();
  if (!urls || !idToken) return false;
  const revId = sanitizeId(reviewId);
  if (!revId) return false;
  const res = await commitWritesDetailed([{ delete: `${urls.docRoot}/reviews/${revId}` }], idToken);
  return res.ok;
}

export function markReviewDeletedInFirestoreSync(reviewId: string): boolean {
  const revId = sanitizeId(reviewId);
  if (revId) deletedReviewIdsQueue.add(revId);
  return true;
}

export async function deleteReviewsForTargetInFirestore(
  targetType: 'poem' | 'prose' | 'product',
  targetId: string,
  adminToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  adminToken = await resolveFirestoreWriteToken(adminToken);
  const urls = getBaseUrls();
  if (!urls || !adminToken) return false;
  const listRes = await fetchFsList('reviews', adminToken);
  if (!listRes.ok) return false;

  const writes: any[] = [];
  for (const doc of listRes.docs) {
    const { id, data } = fromFsDocument(doc);
    if (data.targetType === targetType && data.targetId === targetId) {
      writes.push({ delete: `${urls.docRoot}/reviews/${sanitizeId(id)}` });
    }
  }
  if (writes.length === 0) return true;
  const res = await commitWritesDetailed(writes, adminToken);
  return res.ok;
}

// ============================================================================
// Chat Messages
// ============================================================================

export async function syncChatMessageToFirestore(
  payload: {
    id: string;
    firebaseUid: string;
    authorName: string;
    authorPhotoUrl?: string;
    isAdmin?: boolean;
    text: string;
    attachment?: unknown;
    replyTo?: { id: string; authorUid: string; authorName: string; text: string };
  },
  idToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  idToken = await resolveFirestoreWriteToken(idToken);
  const urls = getBaseUrls();
  if (!urls || !idToken) return false;

  const msgId = sanitizeId(payload.id);
  const authorUid = sanitizeId(payload.firebaseUid);
  if (!msgId || !authorUid || !payload.text) return false;

  const photoUrl = sanitizeMediaUrl(payload.authorPhotoUrl, 500);
  const replyTo =
    payload.replyTo && sanitizeId(payload.replyTo.id) && sanitizeId(payload.replyTo.authorUid)
      ? {
          id: sanitizeId(payload.replyTo.id),
          authorUid: sanitizeId(payload.replyTo.authorUid),
          authorName: (String(payload.replyTo.authorName || 'Читач').trim() || 'Читач').slice(0, 80),
          text: String(payload.replyTo.text || '...').slice(0, 180) || '...',
        }
      : undefined;

  const res = await commitWritesDetailed(
    [
      {
        update: {
          name: `${urls.docRoot}/chatMessages/${msgId}`,
          fields: toFsFields({
            id: msgId,
            authorUid,
            authorName: (String(payload.authorName || 'Читач').trim() || 'Читач').slice(0, 80),
            ...(photoUrl ? { authorPhotoUrl: photoUrl } : {}),
            ...(typeof payload.isAdmin === 'boolean' ? { isAdmin: payload.isAdmin } : {}),
            text: String(payload.text).slice(0, 600),
            ...(payload.attachment ? { attachment: payload.attachment } : {}),
            ...(replyTo ? { replyTo } : {}),
          }),
        },
        updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
      },
    ],
    idToken
  );
  return res.ok;
}

export async function deleteChatMessageInFirestore(messageId: string, idToken: string): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  idToken = await resolveFirestoreWriteToken(idToken);
  const urls = getBaseUrls();
  if (!urls || !idToken) return false;
  const msgId = sanitizeId(messageId);
  if (!msgId) return false;
  const res = await commitWritesDetailed([{ delete: `${urls.docRoot}/chatMessages/${msgId}` }], idToken);
  if (res.ok) {
    const cached = collectionDiffCache.get('chatMessages');
    if (cached) {
      cached.docIds.delete(msgId);
      cached.lastCommittedHashById.delete(msgId);
      cached.immutableById.delete(msgId);
      cached.createdAtById.delete(msgId);
    }
  }
  return res.ok;
}

export async function updateChatMessageInFirestore(
  messageId: string,
  patch: { text?: string; editedAt?: string; reactions?: Record<string, string[]> },
  idToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  idToken = await resolveFirestoreWriteToken(idToken);
  const urls = getBaseUrls();
  if (!urls || !idToken) return false;
  const msgId = sanitizeId(messageId);
  if (!msgId) return false;
  const fields = toFsFields(patch);
  const fieldPaths = Object.keys(patch);
  if (fieldPaths.length === 0) return true;
  const result = await commitWritesDetailed(
    [{
      update: { name: `${urls.docRoot}/chatMessages/${msgId}`, fields },
      updateMask: { fieldPaths },
    }],
    idToken
  );
  return result.ok;
}

export async function purgeChatMessagesInFirestore(
  adminToken?: string
): Promise<{ ok: boolean; deletedDocs: number }> {
  if (!isFirestorePersistenceActive()) return { ok: true, deletedDocs: 0 };
  adminToken = await resolveFirestoreWriteToken(adminToken);
  const urls = getBaseUrls();
  if (!urls) return { ok: true, deletedDocs: 0 };
  const auth = await resolveServerOnlyAuthToken(adminToken);
  if (!auth) return { ok: false, deletedDocs: 0 };

  const listRes = await fetchFsList('chatMessages', auth.token);
  if (!listRes.ok) return { ok: false, deletedDocs: 0 };

  const writes = listRes.docs
    .map((doc) => doc.name)
    .filter(Boolean)
    .map((name) => ({ delete: name }));
  if (writes.length === 0) return { ok: true, deletedDocs: 0 };

  const commitRes = await commitWritesDetailed(writes, auth.token);
  return { ok: commitRes.ok, deletedDocs: commitRes.ok ? writes.length : 0 };
}

// ============================================================================
// Donations & Orders
// ============================================================================

export async function syncDonationToFirestore(
  donation: {
    id: string;
    guestUid?: string;
    displayName: string;
    photoUrl?: string;
    amountUah: number;
    note?: string;
    monobankTxId?: string;
    isAnonymous?: boolean;
    donatedAt: string;
  },
  adminToken?: string
): Promise<boolean> {
  return withFirestoreWriteLock(async () => {
    if (!isFirestorePersistenceActive()) return true;
    const urls = getBaseUrls();
    if (!urls) return false;
    const donId = sanitizeId(donation.id);
    if (!donId) return false;
    const photoUrl = sanitizeMediaUrl(donation.photoUrl, 500);
    const guestUid = sanitizeId(donation.guestUid);
    const monobankTxId =
      typeof donation.monobankTxId === 'string' && donation.monobankTxId.trim()
        ? donation.monobankTxId.trim().slice(0, 128)
        : '';

    const fieldsObj = {
      id: donId,
      ...(guestUid ? { guestUid } : {}),
      displayName: (String(donation.displayName || 'Анонім').trim() || 'Анонім').slice(0, 80),
      ...(photoUrl ? { photoUrl } : {}),
      amountUah: Math.max(1, Math.min(10000000, Number(donation.amountUah) || 1)),
      ...(donation.note ? { note: String(donation.note).slice(0, 200) } : {}),
      ...(monobankTxId ? { monobankTxId } : {}),
      ...(typeof donation.isAnonymous === 'boolean' ? { isAnonymous: donation.isAnonymous } : {}),
      donatedAt: String(donation.donatedAt || new Date().toISOString()).slice(0, 64),
    };

    const outcome = await runWithServerOrOverrideAuth(adminToken, async (auth) => {
      const existing = await fetchFsGet(`donations/${donId}`, auth.token);
      if (existing.status !== 200 && existing.status !== 404) {
        if (!(auth.isServerToken && (existing.status === 401 || existing.status === 403)) && existing.status !== 429 && !isFirestoreQuotaBlocked()) {
          logFirestoreError('syncDonationToFirestore', `GET status ${existing.status} for ${donId}`);
        }
        return { ok: false, status: existing.status, value: false };
      }
      const existingCreatedAt = existing.doc?.fields?.createdAt;

      if (existingCreatedAt) {
        const res = await commitWritesDetailed(
          [
            {
              update: {
                name: `${urls.docRoot}/donations/${donId}`,
                fields: { ...toFsFields(fieldsObj), createdAt: existingCreatedAt },
              },
              updateMask: {
                fieldPaths: [
                  'guestUid',
                  'displayName',
                  'photoUrl',
                  'amountUah',
                  'note',
                  'monobankTxId',
                  'isAnonymous',
                  'donatedAt',
                ],
              },
            },
          ],
          auth.token
        );
        if (res.ok) invalidateCollectionDiffCache('donations');
        else if (!(auth.isServerToken && (res.status === 401 || res.status === 403)) && res.status !== 429 && !isFirestoreQuotaBlocked()) {
          logFirestoreError('syncDonationToFirestore', `Commit update failed (${res.status}) for ${donId}: ${res.errorText || ''}`);
        }
        return { ok: res.ok, status: res.status, value: res.ok };
      }

      const res = await commitWritesDetailed(
        [
          {
            update: {
              name: `${urls.docRoot}/donations/${donId}`,
              fields: toFsFields(fieldsObj),
            },
            updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
          },
        ],
        auth.token
      );
      if (res.ok) invalidateCollectionDiffCache('donations');
      else if (!(auth.isServerToken && (res.status === 401 || res.status === 403)) && res.status !== 429 && !isFirestoreQuotaBlocked()) {
        logFirestoreError('syncDonationToFirestore', `Commit create failed (${res.status}) for ${donId}: ${res.errorText || ''}`);
      }
      return { ok: res.ok, status: res.status, value: res.ok };
    });
    return outcome?.value ?? false;
  });
}

export async function deleteDonationInFirestore(donationId: string, adminToken?: string): Promise<boolean> {
  return withFirestoreWriteLock(async () => {
    if (!isFirestorePersistenceActive()) return true;
    const urls = getBaseUrls();
    if (!urls) return false;
    const donId = sanitizeId(donationId);
    if (!donId) return false;
    const outcome = await runWithServerOrOverrideAuth(adminToken, async (auth) => {
      const res = await commitWritesDetailed([{ delete: `${urls.docRoot}/donations/${donId}` }], auth.token);
      if (res.ok) invalidateCollectionDiffCache('donations');
      return { ok: res.ok, status: res.status, value: res.ok };
    });
    return outcome?.value ?? false;
  });
}

export function hydrateAdminDonationsFromFirestore(
  db: SiteDatabase,
  adminToken?: string
): Promise<boolean> {
  return dedupeAdminCollectionHydration(db, 'donations', () => hydrateAdminDonationsFromFirestoreImpl(db, adminToken));
}

async function hydrateAdminDonationsFromFirestoreImpl(
  db: SiteDatabase,
  adminToken?: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive() || isFirestoreQuotaBlocked()) return false;
  const auth = await resolveServerOnlyAuthToken(adminToken);
  const res = await fetchPublicFsList('donations', auth);
  if (!res.ok) return false;
  const resetMs = parseIsoTimestampMs(db.activityResetAt);
  const deletedDonationSet = new Set(Array.isArray(db.deletedDonationIds) ? db.deletedDonationIds : []);
  const dirtyDonationSet = new Set(
    Array.isArray(db.pendingFirestoreSync?.donationIds) ? db.pendingFirestoreSync.donationIds : []
  );
  if (!Array.isArray(db.donations)) db.donations = [];
  let changed = false;

  if (deletedDonationSet.size > 0) {
    const beforeLen = db.donations.length;
    db.donations = db.donations.filter((d) => d && !deletedDonationSet.has(d.id));
    if (db.donations.length !== beforeLen) changed = true;
  }

  const remoteDonationIds = new Set<string>();
  for (const doc of res.docs) {
    const { id, data } = fromFsDocument(doc);
    const donId = sanitizeId(data.id || id);
    if (donId) remoteDonationIds.add(donId);
    if (mergeRemoteDonationRecord(db, donId, data, doc, deletedDonationSet, dirtyDonationSet, resetMs)) {
      changed = true;
    }
  }
  const beforePrune = db.donations.length;
  db.donations = db.donations.filter((d) =>
    Boolean(d?.id && !deletedDonationSet.has(d.id) && (remoteDonationIds.has(d.id) || dirtyDonationSet.has(d.id)))
  );
  if (db.donations.length !== beforePrune) {
    changed = true;
  }
  return changed;
}

export async function refreshDonationsFromFirestoreIfStale(db: SiteDatabase): Promise<boolean> {
  if (!isFirestorePersistenceActive() || isFirestoreQuotaBlocked()) return false;
  const now = Date.now();
  if (now - lastDonationsRefreshMs < 120_000) return false;
  lastDonationsRefreshMs = now;
  return hydrateAdminDonationsFromFirestore(db);
}

export async function syncOrderToFirestore(
  orderRecord: OrderRecord,
  targetUid?: string,
  adminToken?: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  const urls = getBaseUrls();
  if (!urls) return false;

  const orderId = sanitizeId(orderRecord.orderCode);
  if (!orderId) return false;

  const guestUid = sanitizeId(targetUid || orderRecord.guestUid);
  const validItems = (Array.isArray(orderRecord.items) ? orderRecord.items : [])
    .slice(0, 50)
    .map((item) => ({
      productId: sanitizeId(item.productId) || 'item',
      orderCode: sanitizeId(item.orderCode || orderId) || orderId,
      title: String(item.title || 'Замовлення').slice(0, 240),
      type: item.type,
      ...(item.proseId && sanitizeId(item.proseId) ? { proseId: sanitizeId(item.proseId) } : {}),
      purchasedAt: String(item.purchasedAt || orderRecord.createdAt || new Date().toISOString()).slice(0, 64),
      ...(item.gdocGuestUrl ? { gdocGuestUrl: sanitizeHttpUrl(item.gdocGuestUrl, 1000) } : {}),
      ...(item.downloadUrl ? { downloadUrl: String(item.downloadUrl).slice(0, 500) } : {}),
      ...(item.ebookFileName ? { ebookFileName: String(item.ebookFileName).slice(0, 250) } : {}),
      ...(typeof item.ebookFileSize === 'number' ? { ebookFileSize: Math.max(0, Math.round(item.ebookFileSize)) } : {}),
      ...(item.pdfFileName ? { pdfFileName: String(item.pdfFileName).slice(0, 250) } : {}),
      ...(typeof item.pdfFileSize === 'number' ? { pdfFileSize: Math.max(0, Math.round(item.pdfFileSize)) } : {}),
      ...(typeof item.hasPdf === 'boolean' ? { hasPdf: item.hasPdf } : {}),
      ...(item.formats ? { formats: String(item.formats).slice(0, 200) } : {}),
      ...(item.progressLabel ? { progressLabel: String(item.progressLabel).slice(0, 200) } : {}),
      ...(item.shippingSummary ? { shippingSummary: String(item.shippingSummary).slice(0, 300) } : {}),
      ...(item.paymentTransactionId ? { paymentTransactionId: String(item.paymentTransactionId).slice(0, 128) } : {}),
    }));

  if (validItems.length === 0) return false;

  const fieldsObj: Record<string, any> = {
    id: orderId,
    orderCode: orderId,
    ...(guestUid ? { guestUid } : {}),
    buyerName: (String(orderRecord.buyerName || orderRecord.buyerNameMasked || 'Покупець').trim() || 'Покупець').slice(0, 120),
    buyerEmail: (String(orderRecord.buyerEmail || orderRecord.buyerEmailMasked || 'n/a@example.com').trim() || 'n/a@example.com').slice(0, 254),
    ...(orderRecord.buyerNameMasked ? { buyerNameMasked: String(orderRecord.buyerNameMasked).slice(0, 120) } : {}),
    ...(orderRecord.buyerEmailMasked ? { buyerEmailMasked: String(orderRecord.buyerEmailMasked).slice(0, 254) } : {}),
    ...(orderRecord.buyerEmailHash ? { buyerEmailHash: String(orderRecord.buyerEmailHash).slice(0, 128) } : {}),
    ...(orderRecord.encryptedPii ? { encryptedPii: orderRecord.encryptedPii } : {}),
    ...(typeof orderRecord.integrityVerified === 'boolean' ? { integrityVerified: orderRecord.integrityVerified } : {}),
    ...(typeof orderRecord.piiLocked === 'boolean' ? { piiLocked: orderRecord.piiLocked } : {}),
    totalUah: Math.max(0, Math.min(10000000, Number(orderRecord.totalUah) || 0)),
    ...(orderRecord.payment && orderRecord.payment.status === 'paid'
      ? {
          payment: {
            status: 'paid',
            providerLabel: String(orderRecord.payment.providerLabel || '').slice(0, 120),
            method: orderRecord.payment.method,
            ...(orderRecord.payment.cardBrand ? { cardBrand: String(orderRecord.payment.cardBrand).slice(0, 40) } : {}),
            ...(orderRecord.payment.cardLast4 ? { cardLast4: String(orderRecord.payment.cardLast4).slice(0, 8) } : {}),
            ...(orderRecord.payment.cardFingerprint
              ? { cardFingerprint: String(orderRecord.payment.cardFingerprint).slice(0, 128) }
              : {}),
            ...(orderRecord.payment.encryptionProtocol
              ? { encryptionProtocol: String(orderRecord.payment.encryptionProtocol).slice(0, 120) }
              : {}),
            ...(orderRecord.payment.receiptSignature
              ? { receiptSignature: String(orderRecord.payment.receiptSignature).slice(0, 256) }
              : {}),
            transactionId: String(orderRecord.payment.transactionId || orderId).slice(0, 128),
            paidAt: String(orderRecord.payment.paidAt || new Date().toISOString()).slice(0, 64),
          },
        }
      : {}),
    items: validItems,
  };

  const outcome = await runWithServerOrOverrideAuth(adminToken, async (auth) => {
    const existing = await fetchFsGet(`orders/${orderId}`, auth.token);
    if (existing.status !== 200 && existing.status !== 404) {
      if (!(auth.isServerToken && (existing.status === 401 || existing.status === 403)) && existing.status !== 429 && !isFirestoreQuotaBlocked()) {
        logFirestoreError('syncOrderToFirestore', `GET status ${existing.status} for ${orderId}`);
      }
      return { ok: false, status: existing.status, value: false };
    }
    const existingCreatedAt = existing.doc?.fields?.createdAt;

    const res = await commitWritesDetailed(
      [
        buildUpdateWithServerUpdatedAt(
          `${urls.docRoot}/orders/${orderId}`,
          fieldsObj,
          existingCreatedAt
            ? { timestampCreatedAtField: existingCreatedAt }
            : { transformCreatedAt: true }
        ),
      ],
      auth.token
    );
    if (!res.ok && !(auth.isServerToken && (res.status === 401 || res.status === 403)) && res.status !== 429 && !isFirestoreQuotaBlocked()) {
      logFirestoreError('syncOrderToFirestore', `Commit failed (${res.status}) for ${orderId}: ${res.errorText || ''}`);
    }
    return { ok: res.ok, status: res.status, value: res.ok };
  });
  return outcome?.value ?? false;
}

export function hydrateAdminOrdersFromFirestore(
  db: SiteDatabase,
  adminToken?: string
): Promise<boolean> {
  return dedupeAdminCollectionHydration(db, 'orders', () => hydrateAdminOrdersFromFirestoreImpl(db, adminToken));
}

async function hydrateAdminOrdersFromFirestoreImpl(
  db: SiteDatabase,
  adminToken?: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return false;
  const outcome = await runWithServerOrOverrideAuth(adminToken, async (auth) => {
    const res = await fetchFsList('orders', auth.token);
    return { ok: res.ok, status: res.status, value: res };
  });
  if (!outcome || !outcome.ok) return false;
  cloudSyncState.hydratedSlices.add('orders');
  cloudSyncState.ordersHydrationRevision += 1;
  return mergeHydratedOrders(db, outcome.value.docs);
}

export async function hydrateGuestOrdersFromFirestore(
  db: SiteDatabase,
  guestUid: string | string[],
  buyerEmailHash?: string,
  adminToken?: string
): Promise<boolean | null> {
  if (!isFirestorePersistenceActive()) return null;
  const auth = await resolveServerOnlyAuthToken(adminToken);
  if (!auth) return null;
  const guestUids = Array.from(new Set((Array.isArray(guestUid) ? guestUid : [guestUid]).filter(Boolean)));
  const filters = [
    ...guestUids.map((uid) => fetchFsList('orders', auth.token, { whereEqual: { field: 'guestUid', value: uid } })),
    ...(buyerEmailHash ? [fetchFsList('orders', auth.token, { whereEqual: { field: 'buyerEmailHash', value: buyerEmailHash } })] : []),
  ];
  const results = await Promise.all(filters);
  if (results.length === 0 || results.some((result) => !result.ok)) return null;
  cloudSyncState.hydratedSlices.add('orders');
  cloudSyncState.ordersHydrationRevision += 1;
  const uniqueDocs = new Map<string, FsDocument>();
  for (const result of results) {
    for (const doc of result.docs) uniqueDocs.set(doc.name || JSON.stringify(doc), doc);
  }
  return mergeHydratedOrders(db, Array.from(uniqueDocs.values()));
}

function mergeHydratedOrders(db: SiteDatabase, docs: FsDocument[]): boolean {
  if (!Array.isArray(db.orders)) db.orders = [];
  const byCode = new Map(db.orders.map((o) => [o.orderCode, o]));
  let changed = false;

  for (const doc of docs) {
    const { id, data } = fromFsDocument(doc);
    const orderCode = sanitizeId(data.orderCode || id);
    if (!orderCode) continue;
    const hydratedOrder = {
      orderCode,
      ...(typeof data.guestUid === 'string' && data.guestUid ? { guestUid: data.guestUid } : {}),
      buyerName: String(data.buyerName || ''),
      buyerEmail: String(data.buyerEmail || ''),
      ...(typeof data.buyerNameMasked === 'string' ? { buyerNameMasked: data.buyerNameMasked } : {}),
      ...(typeof data.buyerEmailMasked === 'string' ? { buyerEmailMasked: data.buyerEmailMasked } : {}),
      ...(typeof data.buyerEmailHash === 'string' ? { buyerEmailHash: data.buyerEmailHash } : {}),
      ...(data.encryptedPii && typeof data.encryptedPii === 'object' ? { encryptedPii: data.encryptedPii } : {}),
      ...(typeof data.integrityVerified === 'boolean' ? { integrityVerified: data.integrityVerified } : {}),
      ...(typeof data.piiLocked === 'boolean' ? { piiLocked: data.piiLocked } : {}),
      totalUah: Number(data.totalUah) || 0,
      ...(data.payment && typeof data.payment === 'object' ? { payment: data.payment } : {}),
      items: Array.isArray(data.items) ? data.items : [],
      createdAt: String(data.createdAt || doc.createTime || new Date().toISOString()),
    } as OrderRecord;
    const existingOrder = byCode.get(orderCode);
    if (existingOrder) {
      if (
        hydratedOrder.payment?.status === 'paid' &&
        (existingOrder.payment?.status !== 'paid' || !existingOrder.items?.length)
      ) {
        Object.assign(existingOrder, hydratedOrder);
        changed = true;
      }
      continue;
    }
    db.orders.push(hydratedOrder);
    byCode.set(orderCode, hydratedOrder);
    changed = true;
  }
  return changed;
}

export async function syncPendingDonationsAndOrdersToFirestore(
  db: SiteDatabase,
  adminToken?: string
): Promise<{
  flushedAny: boolean;
  flushedDonationIds: string[];
  flushedDeletedDonationIds: string[];
  flushedSongSubmissionIds: string[];
  flushedDeletedSongSubmissionIds: string[];
  flushedPoemSubmissionIds: string[];
  flushedDeletedPoemSubmissionIds: string[];
  flushedProseSubmissionIds: string[];
  flushedDeletedProseSubmissionIds: string[];
  flushedFeedbackIds: string[];
  flushedDeletedFeedbackIds: string[];
  flushedMonobank: boolean;
  flushedOrderCodes: string[];
  flushedSlices: string[];
}> {
  const emptyResult = {
    flushedAny: false,
    flushedDonationIds: [],
    flushedDeletedDonationIds: [],
    flushedSongSubmissionIds: [],
    flushedDeletedSongSubmissionIds: [],
    flushedPoemSubmissionIds: [],
    flushedDeletedPoemSubmissionIds: [],
    flushedProseSubmissionIds: [],
    flushedDeletedProseSubmissionIds: [],
    flushedFeedbackIds: [],
    flushedDeletedFeedbackIds: [],
    flushedMonobank: false,
    flushedOrderCodes: [],
    flushedSlices: [],
  };
  if (!isFirestorePersistenceActive() || isFirestoreQuotaBlocked()) return emptyResult;
  const callerOverride = adminToken?.trim() || undefined;
  const auth = await resolveServerOnlyAuthToken(callerOverride);
  if (!auth) return emptyResult;
  const effectiveToken = callerOverride || auth.token;
  adminToken = effectiveToken;

  const pending = db.pendingFirestoreSync && typeof db.pendingFirestoreSync === 'object'
    ? db.pendingFirestoreSync
    : {};
  const deletedDonSet = new Set(Array.isArray(db.deletedDonationIds) ? db.deletedDonationIds : []);
  const deletedSongSubSet = new Set(
    Array.isArray(db.deletedSongSubmissionIds) ? db.deletedSongSubmissionIds : []
  );
  const deletedPoemSubSet = new Set(
    Array.isArray(db.deletedPoemSubmissionIds) ? db.deletedPoemSubmissionIds : []
  );
  const deletedProseSubSet = new Set(
    Array.isArray(db.deletedProseSubmissionIds) ? db.deletedProseSubmissionIds : []
  );
  const deletedFeedbackSet = new Set(
    Array.isArray(db.deletedFeedbackIds) ? db.deletedFeedbackIds : []
  );

  const pendingDonIds = Array.isArray(pending.donationIds) ? [...pending.donationIds] : [];
  const pendingDeletedDonIds = Array.isArray(pending.deletedDonationIds)
    ? [...pending.deletedDonationIds]
    : [];
  const pendingSongSubIds = Array.isArray(pending.songSubmissionIds)
    ? [...pending.songSubmissionIds]
    : [];
  const pendingDeletedSongSubIds = Array.isArray(pending.deletedSongSubmissionIds)
    ? [...pending.deletedSongSubmissionIds]
    : [];
  const pendingPoemSubIds = Array.isArray(pending.poemSubmissionIds)
    ? [...pending.poemSubmissionIds]
    : [];
  const pendingDeletedPoemSubIds = Array.isArray(pending.deletedPoemSubmissionIds)
    ? [...pending.deletedPoemSubmissionIds]
    : [];
  const pendingProseSubIds = Array.isArray(pending.proseSubmissionIds)
    ? [...pending.proseSubmissionIds]
    : [];
  const pendingDeletedProseSubIds = Array.isArray(pending.deletedProseSubmissionIds)
    ? [...pending.deletedProseSubmissionIds]
    : [];
  const pendingFeedbackIds = Array.isArray(pending.feedbackIds)
    ? [...pending.feedbackIds]
    : [];
  const pendingDeletedFeedbackIds = Array.isArray(pending.deletedFeedbackIds)
    ? [...pending.deletedFeedbackIds]
    : [];
  const pendingOrderCodes = Array.isArray(pending.orderCodes) ? [...pending.orderCodes] : [];
  const pendingSlices = Array.isArray(pending.slices) ? [...pending.slices] : [];

  const donTargetIds = new Set<string>(pendingDonIds);
  const donationById = new Map((db.donations || []).map((d) => [d.id, d]));

  const flushedDonationIds: string[] = [];
  for (const donId of donTargetIds) {
    if (isFirestoreQuotaBlocked()) break;
    if (deletedDonSet.has(donId)) {
      flushedDonationIds.push(donId);
      continue;
    }
    const d = donationById.get(donId);
    if (!d) {
      flushedDonationIds.push(donId);
      continue;
    }
    const ok = await syncDonationToFirestore(d, adminToken).catch(() => false);
    if (ok) {
      flushedDonationIds.push(donId);
    }
  }

  const flushedDeletedDonationIds: string[] = [];
  for (const donId of pendingDeletedDonIds) {
    if (isFirestoreQuotaBlocked()) break;
    const ok = await deleteDonationInFirestore(donId, adminToken).catch(() => false);
    if (ok) flushedDeletedDonationIds.push(donId);
  }

  const songSubById = new Map((db.songSubmissions || []).map((s) => [s.id, s]));
  const flushedSongSubmissionIds: string[] = [];
  for (const subId of pendingSongSubIds) {
    if (isFirestoreQuotaBlocked()) break;
    if (deletedSongSubSet.has(subId)) {
      flushedSongSubmissionIds.push(subId);
      continue;
    }
    const sub = songSubById.get(subId);
    if (!sub) {
      flushedSongSubmissionIds.push(subId);
      continue;
    }
    const ok = await syncSongSubmissionToFirestore(sub, adminToken, { isAdmin: true }).catch(() => false);
    if (ok) flushedSongSubmissionIds.push(subId);
  }

  const flushedDeletedSongSubmissionIds: string[] = [];
  for (const subId of pendingDeletedSongSubIds) {
    if (isFirestoreQuotaBlocked()) break;
    const ok = await deleteSongSubmissionInFirestore(subId, adminToken).catch(() => false);
    if (ok) flushedDeletedSongSubmissionIds.push(subId);
  }

  const poemSubById = new Map((db.poemSubmissions || []).map((s) => [s.id, s]));
  const flushedPoemSubmissionIds: string[] = [];
  for (const subId of pendingPoemSubIds) {
    if (isFirestoreQuotaBlocked()) break;
    if (deletedPoemSubSet.has(subId)) {
      flushedPoemSubmissionIds.push(subId);
      continue;
    }
    const sub = poemSubById.get(subId);
    if (!sub) {
      flushedPoemSubmissionIds.push(subId);
      continue;
    }
    const ok = await syncPoemSubmissionToFirestore(sub, adminToken, { isAdmin: true }).catch(() => false);
    if (ok) flushedPoemSubmissionIds.push(subId);
  }

  const flushedDeletedPoemSubmissionIds: string[] = [];
  for (const subId of pendingDeletedPoemSubIds) {
    if (isFirestoreQuotaBlocked()) break;
    const ok = await deletePoemSubmissionInFirestore(subId, adminToken).catch(() => false);
    if (ok) flushedDeletedPoemSubmissionIds.push(subId);
  }

  const proseSubById = new Map((db.proseSubmissions || []).map((s) => [s.id, s]));
  const flushedProseSubmissionIds: string[] = [];
  for (const subId of pendingProseSubIds) {
    if (isFirestoreQuotaBlocked()) break;
    if (deletedProseSubSet.has(subId)) {
      flushedProseSubmissionIds.push(subId);
      continue;
    }
    const sub = proseSubById.get(subId);
    if (!sub) {
      flushedProseSubmissionIds.push(subId);
      continue;
    }
    const ok = await syncProseSubmissionToFirestore(sub, adminToken, { isAdmin: true }).catch(() => false);
    if (ok) flushedProseSubmissionIds.push(subId);
  }

  const flushedDeletedProseSubmissionIds: string[] = [];
  for (const subId of pendingDeletedProseSubIds) {
    if (isFirestoreQuotaBlocked()) break;
    const ok = await deleteProseSubmissionInFirestore(subId, adminToken).catch(() => false);
    if (ok) flushedDeletedProseSubmissionIds.push(subId);
  }

  const feedbackById = new Map((db.feedback || []).map((f) => [f.id, f]));
  const flushedFeedbackIds: string[] = [];
  for (const fbId of pendingFeedbackIds) {
    if (isFirestoreQuotaBlocked()) break;
    if (deletedFeedbackSet.has(fbId)) {
      flushedFeedbackIds.push(fbId);
      continue;
    }
    const fb = feedbackById.get(fbId);
    if (!fb) {
      flushedFeedbackIds.push(fbId);
      continue;
    }
    const ok = await syncSiteFeedbackToFirestore(fb, adminToken).catch(() => false);
    if (ok) flushedFeedbackIds.push(fbId);
  }

  const flushedDeletedFeedbackIds: string[] = [];
  for (const fbId of pendingDeletedFeedbackIds) {
    if (isFirestoreQuotaBlocked()) break;
    const ok = await deleteSiteFeedbackInFirestore(fbId, adminToken).catch(() => false);
    if (ok) flushedDeletedFeedbackIds.push(fbId);
  }

  const orderTargetCodes = new Set<string>(pendingOrderCodes);
  for (const o of (db.orders || []).slice(0, 50)) {
    if (o?.orderCode && (!o.payment || o.payment.status === 'paid')) {
      orderTargetCodes.add(o.orderCode);
    }
  }
  const orderByCode = new Map((db.orders || []).map((o) => [o.orderCode, o]));
  const flushedOrderCodes: string[] = [];
  for (const code of orderTargetCodes) {
    if (isFirestoreQuotaBlocked()) break;
    const o = orderByCode.get(code);
    if (!o) {
      if (pendingOrderCodes.includes(code)) flushedOrderCodes.push(code);
      continue;
    }
    const ok = await syncOrderToFirestore(o, o.guestUid, adminToken).catch(() => false);
    if (ok && pendingOrderCodes.includes(code)) {
      flushedOrderCodes.push(code);
    }
  }

  let flushedMonobank = false;
  if (pending.monobankDirty && !isFirestoreQuotaBlocked()) {
    flushedMonobank = await syncAdminMonobankStateToFirestore(db, adminToken).catch(() => false);
  }

  let flushedSlices: string[] = [];
  if (pendingSlices.length > 0 && !isFirestoreQuotaBlocked()) {
    const ok = await syncDatabaseToFirestore(db, adminToken, '', pendingSlices).catch(() => false);
    if (ok) {
      flushedSlices = pendingSlices;
    }
  }

  const flushedAny =
    flushedDonationIds.length > 0 ||
    flushedDeletedDonationIds.length > 0 ||
    flushedSongSubmissionIds.length > 0 ||
    flushedDeletedSongSubmissionIds.length > 0 ||
    flushedPoemSubmissionIds.length > 0 ||
    flushedDeletedPoemSubmissionIds.length > 0 ||
    flushedProseSubmissionIds.length > 0 ||
    flushedDeletedProseSubmissionIds.length > 0 ||
    flushedFeedbackIds.length > 0 ||
    flushedDeletedFeedbackIds.length > 0 ||
    flushedOrderCodes.length > 0 ||
    flushedMonobank ||
    flushedSlices.length > 0;

  return {
    flushedAny,
    flushedDonationIds,
    flushedDeletedDonationIds,
    flushedSongSubmissionIds,
    flushedDeletedSongSubmissionIds,
    flushedPoemSubmissionIds,
    flushedDeletedPoemSubmissionIds,
    flushedProseSubmissionIds,
    flushedDeletedProseSubmissionIds,
    flushedFeedbackIds,
    flushedDeletedFeedbackIds,
    flushedMonobank,
    flushedOrderCodes,
    flushedSlices,
  };
}

// ============================================================================
// Submissions, Site Feedback & Weekly Highlights
// ============================================================================

export async function syncPoemSubmissionToFirestore(
  sub: any,
  token: string,
  options?: { isAdmin?: boolean }
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  token = await resolveFirestoreWriteToken(token);
  const urls = getBaseUrls();
  if (!urls || !token) return false;
  const id = sanitizeId(sub?.id);
  const rawAuthorUid = sanitizeId(sub?.authorUid);
  if (!id || !rawAuthorUid) return false;

  const existing = await fetchFsGet(`poemSubmissions/${id}`, token);
  if (existing.status !== 200 && existing.status !== 404) return false;
  const existingCreatedAt = existing.doc?.fields?.createdAt;
  const existingData = existing.doc ? fromFsDocument(existing.doc).data : null;
  const authorUid = sanitizeId(existingData?.authorUid) || rawAuthorUid;
  const guestUid = sanitizeId(existingData?.guestUid ?? sub?.guestUid);
  const includeAdmin = Boolean(options?.isAdmin || existingData);
  const status =
    includeAdmin && (sub.status === 'approved' || sub.status === 'rejected')
      ? sub.status
      : existingData?.status === 'approved' || existingData?.status === 'rejected'
        ? existingData.status
        : 'pending';

  const scTrack = cleanSoundCloudTrackForRule(sub.soundcloudTrack);
  const scTracks = Array.isArray(sub.soundcloudTracks)
    ? sub.soundcloudTracks.map(cleanSoundCloudTrackForRule).filter(Boolean).slice(0, 10)
    : undefined;

  const res = await commitWritesDetailed(
    [
      buildUpdateWithServerUpdatedAt(
        `${urls.docRoot}/poemSubmissions/${id}`,
        {
          id,
          authorUid,
          ...(guestUid ? { guestUid } : {}),
          authorName: (String(sub.authorName || 'Читач').trim() || 'Читач').slice(0, 80),
          ...(sub.authorPhotoUrl && sanitizeMediaUrl(sub.authorPhotoUrl, 500)
            ? { authorPhotoUrl: sanitizeMediaUrl(sub.authorPhotoUrl, 500) }
            : {}),
          title: (String(sub.title || 'Без назви').trim() || 'Без назви').slice(0, 200),
          cycle: String(sub.cycle || '').slice(0, 160),
          year: Math.max(1900, Math.min(2200, Math.round(Number(sub.year) || 2026))),
          content: String(sub.content || ' ').slice(0, 50000),
          ...(sub.note ? { note: String(sub.note).slice(0, 1000) } : {}),
          ...(sub.fontSize ? { fontSize: String(sub.fontSize).slice(0, 10) } : {}),
          ...(sub.textAlign ? { textAlign: String(sub.textAlign).slice(0, 10) } : {}),
          ...(sub.lineSpacing ? { lineSpacing: String(sub.lineSpacing).slice(0, 10) } : {}),
          ...(sub.textColor ? { textColor: String(sub.textColor).slice(0, 32) } : {}),
          ...(sub.backgroundColor ? { backgroundColor: String(sub.backgroundColor).slice(0, 32) } : {}),
          ...(sub.imageUrl && sanitizeMediaUrl(sub.imageUrl, 1000)
            ? { imageUrl: sanitizeMediaUrl(sub.imageUrl, 1000) }
            : {}),
          ...(sub.imagePalette ? { imagePalette: sub.imagePalette } : {}),
          ...(scTrack ? { soundcloudTrack: scTrack } : {}),
          ...(scTracks && scTracks.length > 0 ? { soundcloudTracks: scTracks } : {}),
          status,
          ...(sub.workStatus ? { workStatus: sub.workStatus } : {}),
          ...(includeAdmin && sub.moderationNote ? { moderationNote: String(sub.moderationNote).slice(0, 1000) } : {}),
          ...(includeAdmin && sub.publishedPoemId && sanitizeId(sub.publishedPoemId)
            ? { publishedPoemId: sanitizeId(sub.publishedPoemId) }
            : {}),
          ...(includeAdmin && sub.userNotifiedAt
            ? { userNotifiedAt: String(sub.userNotifiedAt).slice(0, 64) }
            : {}),
          ...(includeAdmin && typeof sub.readByAuthorUser === 'boolean'
            ? { readByAuthorUser: sub.readByAuthorUser }
            : {}),
        },
        existingCreatedAt
          ? { timestampCreatedAtField: existingCreatedAt }
          : { transformCreatedAt: true }
      ),
    ],
    token
  );
  return res.ok;
}

export async function deletePoemSubmissionInFirestore(subId: string, token: string): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  token = await resolveFirestoreWriteToken(token);
  const urls = getBaseUrls();
  if (!urls || !token) return false;
  const id = sanitizeId(subId);
  if (!id) return false;
  const res = await commitWritesDetailed([{ delete: `${urls.docRoot}/poemSubmissions/${id}` }], token);
  return res.ok;
}

export function hydrateAdminPoemSubmissionsFromFirestore(
  db: SiteDatabase,
  adminToken: string
): Promise<boolean> {
  return dedupeAdminCollectionHydration(db, 'poemSubmissions', () => hydrateAdminPoemSubmissionsFromFirestoreImpl(db, adminToken));
}

async function hydrateAdminPoemSubmissionsFromFirestoreImpl(
  db: SiteDatabase,
  adminToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive() || isFirestoreQuotaBlocked()) return false;
  const auth = await resolveServerOnlyAuthToken(adminToken);
  if (!auth) return false;
  const res = await fetchFsList('poemSubmissions', auth.token);
  if (!res.ok) return false;
  if (!Array.isArray(db.poemSubmissions)) db.poemSubmissions = [];

  const deletedSet = new Set(Array.isArray(db.deletedPoemSubmissionIds) ? db.deletedPoemSubmissionIds : []);
  const dirtySet = new Set(
    Array.isArray(db.pendingFirestoreSync?.poemSubmissionIds) ? db.pendingFirestoreSync.poemSubmissionIds : []
  );
  let changed = false;
  if (deletedSet.size > 0) {
    const beforeLen = db.poemSubmissions.length;
    db.poemSubmissions = db.poemSubmissions.filter((s) => s && !deletedSet.has(s.id));
    if (db.poemSubmissions.length !== beforeLen) changed = true;
  }

  const byId = new Map(db.poemSubmissions.map((s) => [s.id, s]));
  for (const doc of res.docs) {
    const { id, data } = fromFsDocument(doc);
    const subId = sanitizeId(data.id || id);
    if (!subId || deletedSet.has(subId)) continue;
    const remoteCreatedAt = String(data.createdAt || doc.createTime || new Date().toISOString());
    const remoteUpdatedAt = String(data.updatedAt || doc.updateTime || remoteCreatedAt);
    const existing = byId.get(subId);
    if (!existing) {
      const created = {
        ...data,
        id: subId,
        createdAt: remoteCreatedAt,
        updatedAt: remoteUpdatedAt,
      } as any;
      db.poemSubmissions.push(created);
      byId.set(subId, created);
      changed = true;
      continue;
    }
    if (dirtySet.has(subId)) continue;
    if (parseIsoTimestampMs(remoteUpdatedAt) > parseIsoTimestampMs(existing.updatedAt)) {
      Object.assign(existing, {
        ...data,
        id: subId,
        createdAt: remoteCreatedAt,
        updatedAt: remoteUpdatedAt,
      });
      changed = true;
    }
  }
  return changed;
}

export async function hydrateUserPoemSubmissionsFromFirestore(
  db: SiteDatabase,
  fbUid: string,
  idToken: string
): Promise<boolean> {
  return hydrateAdminPoemSubmissionsFromFirestore(db, idToken).then((changed) => {
    void fbUid;
    return changed;
  });
}

export async function syncProseSubmissionToFirestore(
  sub: any,
  token: string,
  options?: { isAdmin?: boolean }
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  token = await resolveFirestoreWriteToken(token);
  const urls = getBaseUrls();
  if (!urls || !token) return false;
  const id = sanitizeId(sub?.id);
  const rawAuthorUid = sanitizeId(sub?.authorUid);
  if (!id || !rawAuthorUid) return false;

  const existing = await fetchFsGet(`proseSubmissions/${id}`, token);
  if (existing.status !== 200 && existing.status !== 404) return false;
  const existingCreatedAt = existing.doc?.fields?.createdAt;
  const existingData = existing.doc ? fromFsDocument(existing.doc).data : null;
  const authorUid = sanitizeId(existingData?.authorUid) || rawAuthorUid;
  const guestUid = sanitizeId(existingData?.guestUid ?? sub?.guestUid);
  const includeAdmin = Boolean(options?.isAdmin || existingData);
  const status =
    includeAdmin && (sub.status === 'approved' || sub.status === 'rejected')
      ? sub.status
      : existingData?.status === 'approved' || existingData?.status === 'rejected'
        ? existingData.status
        : 'pending';

  const safeMood = (Array.isArray(sub.moodboardUrls) ? sub.moodboardUrls : [])
    .map((u: unknown) => sanitizeMediaUrl(u, 1000))
    .filter(Boolean)
    .slice(0, 8);

  const res = await commitWritesDetailed(
    [
      buildUpdateWithServerUpdatedAt(
        `${urls.docRoot}/proseSubmissions/${id}`,
        {
          id,
          authorUid,
          ...(guestUid ? { guestUid } : {}),
          authorName: (String(sub.authorName || 'Читач').trim() || 'Читач').slice(0, 80),
          ...(sub.authorPhotoUrl && sanitizeMediaUrl(sub.authorPhotoUrl, 500)
            ? { authorPhotoUrl: sanitizeMediaUrl(sub.authorPhotoUrl, 500) }
            : {}),
          title: (String(sub.title || 'Без назви').trim() || 'Без назви').slice(0, 240),
          genre: String(sub.genre || '').slice(0, 120),
          ...(sub.slogan ? { slogan: String(sub.slogan).slice(0, 500) } : {}),
          ...(sub.excerpt ? { excerpt: String(sub.excerpt).slice(0, 2000) } : {}),
          content: String(sub.content || ' ').slice(0, 250000),
          pages: Math.max(1, Math.min(50000, Math.round(Number(sub.pages) || 1))),
          ...(typeof sub.totalWords === 'number'
            ? { totalWords: Math.max(0, Math.min(500000, Math.round(sub.totalWords))) }
            : {}),
          ...(safeMood.length > 0 ? { moodboardUrls: safeMood } : {}),
          status,
          ...(sub.workStatus ? { workStatus: sub.workStatus } : {}),
          ...(includeAdmin && sub.moderationNote ? { moderationNote: String(sub.moderationNote).slice(0, 1000) } : {}),
          ...(includeAdmin && sub.publishedProseId && sanitizeId(sub.publishedProseId)
            ? { publishedProseId: sanitizeId(sub.publishedProseId) }
            : {}),
          ...(includeAdmin && sub.userNotifiedAt
            ? { userNotifiedAt: String(sub.userNotifiedAt).slice(0, 64) }
            : {}),
          ...(includeAdmin && typeof sub.readByAuthorUser === 'boolean'
            ? { readByAuthorUser: sub.readByAuthorUser }
            : {}),
        },
        existingCreatedAt
          ? { timestampCreatedAtField: existingCreatedAt }
          : { transformCreatedAt: true }
      ),
    ],
    token
  );
  return res.ok;
}

export async function deleteProseSubmissionInFirestore(subId: string, token: string): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  token = await resolveFirestoreWriteToken(token);
  const urls = getBaseUrls();
  if (!urls || !token) return false;
  const id = sanitizeId(subId);
  if (!id) return false;
  const res = await commitWritesDetailed([{ delete: `${urls.docRoot}/proseSubmissions/${id}` }], token);
  return res.ok;
}

export function hydrateAdminProseSubmissionsFromFirestore(
  db: SiteDatabase,
  adminToken: string
): Promise<boolean> {
  return dedupeAdminCollectionHydration(db, 'proseSubmissions', () => hydrateAdminProseSubmissionsFromFirestoreImpl(db, adminToken));
}

async function hydrateAdminProseSubmissionsFromFirestoreImpl(
  db: SiteDatabase,
  adminToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive() || isFirestoreQuotaBlocked()) return false;
  const auth = await resolveServerOnlyAuthToken(adminToken);
  if (!auth) return false;
  const res = await fetchFsList('proseSubmissions', auth.token);
  if (!res.ok) return false;
  if (!Array.isArray(db.proseSubmissions)) db.proseSubmissions = [];

  const deletedSet = new Set(Array.isArray(db.deletedProseSubmissionIds) ? db.deletedProseSubmissionIds : []);
  const dirtySet = new Set(
    Array.isArray(db.pendingFirestoreSync?.proseSubmissionIds) ? db.pendingFirestoreSync.proseSubmissionIds : []
  );
  let changed = false;
  if (deletedSet.size > 0) {
    const beforeLen = db.proseSubmissions.length;
    db.proseSubmissions = db.proseSubmissions.filter((s) => s && !deletedSet.has(s.id));
    if (db.proseSubmissions.length !== beforeLen) changed = true;
  }

  const byId = new Map(db.proseSubmissions.map((s) => [s.id, s]));
  for (const doc of res.docs) {
    const { id, data } = fromFsDocument(doc);
    const subId = sanitizeId(data.id || id);
    if (!subId || deletedSet.has(subId)) continue;
    const remoteCreatedAt = String(data.createdAt || doc.createTime || new Date().toISOString());
    const remoteUpdatedAt = String(data.updatedAt || doc.updateTime || remoteCreatedAt);
    const existing = byId.get(subId);
    if (!existing) {
      const created = {
        ...data,
        id: subId,
        createdAt: remoteCreatedAt,
        updatedAt: remoteUpdatedAt,
      } as any;
      db.proseSubmissions.push(created);
      byId.set(subId, created);
      changed = true;
      continue;
    }
    if (dirtySet.has(subId)) continue;
    if (parseIsoTimestampMs(remoteUpdatedAt) > parseIsoTimestampMs(existing.updatedAt)) {
      Object.assign(existing, {
        ...data,
        id: subId,
        createdAt: remoteCreatedAt,
        updatedAt: remoteUpdatedAt,
      });
      changed = true;
    }
  }
  return changed;
}

export async function hydrateUserProseSubmissionsFromFirestore(
  db: SiteDatabase,
  _fbUid: string,
  idToken: string
): Promise<boolean> {
  return hydrateAdminProseSubmissionsFromFirestore(db, idToken);
}

export async function syncSongSubmissionToFirestore(
  sub: SongSubmissionRecord,
  token: string,
  options?: { isAdmin?: boolean }
): Promise<boolean> {
  return withFirestoreWriteLock(async () => {
    if (!isFirestorePersistenceActive()) return true;
    token = await resolveFirestoreWriteToken(token);
    const urls = getBaseUrls();
    if (!urls || !token) return false;
    const id = sanitizeId(sub?.id);
    if (!id) return false;

    const existing = await fetchFsGet(`songSubmissions/${id}`, token);
    if (existing.status !== 200 && existing.status !== 404) return false;
    const existingCreatedAt = existing.doc?.fields?.createdAt;
    const existingAuthorUid = existing.doc ? sanitizeId(fromFsDocument(existing.doc).data.authorUid) : '';

    const fieldsObj = songSubmissionToFsObj(sub, {
      isAdmin: options?.isAdmin,
      existingAuthorUid: existingAuthorUid || undefined,
    });
    if (!fieldsObj) return false;

    const res = await commitWritesDetailed(
      [
        buildUpdateWithServerUpdatedAt(
          `${urls.docRoot}/songSubmissions/${id}`,
          fieldsObj,
          existingCreatedAt
            ? { timestampCreatedAtField: existingCreatedAt }
            : { transformCreatedAt: true }
        ),
      ],
      token
    );
    if (res.ok) invalidateCollectionDiffCache('songSubmissions');
    return res.ok;
  });
}

export async function deleteSongSubmissionInFirestore(subId: string, token: string): Promise<boolean> {
  return withFirestoreWriteLock(async () => {
    if (!isFirestorePersistenceActive()) return true;
    token = await resolveFirestoreWriteToken(token);
    const urls = getBaseUrls();
    if (!urls || !token) return false;
    const id = sanitizeId(subId);
    if (!id) return false;
    const res = await commitWritesDetailed([{ delete: `${urls.docRoot}/songSubmissions/${id}` }], token);
    if (res.ok) invalidateCollectionDiffCache('songSubmissions');
    return res.ok;
  });
}

export function hydrateAdminSongSubmissionsFromFirestore(
  db: SiteDatabase,
  adminToken: string
): Promise<boolean> {
  return dedupeAdminCollectionHydration(db, 'songSubmissions', () => hydrateAdminSongSubmissionsFromFirestoreImpl(db, adminToken));
}

async function hydrateAdminSongSubmissionsFromFirestoreImpl(
  db: SiteDatabase,
  adminToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive() || isFirestoreQuotaBlocked()) return false;
  const auth = await resolveServerOnlyAuthToken(adminToken);
  if (!auth) return false;
  const res = await fetchFsList('songSubmissions', auth.token);
  if (!res.ok) return false;
  if (!Array.isArray(db.songSubmissions)) db.songSubmissions = [];

  const deletedSet = new Set(Array.isArray(db.deletedSongSubmissionIds) ? db.deletedSongSubmissionIds : []);
  const dirtySubIds = new Set(
    Array.isArray(db.pendingFirestoreSync?.songSubmissionIds)
      ? db.pendingFirestoreSync.songSubmissionIds
      : []
  );

  let changed = false;
  if (deletedSet.size > 0) {
    const beforeLen = db.songSubmissions.length;
    db.songSubmissions = db.songSubmissions.filter((s) => s && !deletedSet.has(s.id));
    if (db.songSubmissions.length !== beforeLen) changed = true;
  }

  const byId = new Map(db.songSubmissions.map((s) => [s.id, s]));
  for (const doc of res.docs) {
    const parsed = songSubmissionFromFsDoc(doc);
    if (!parsed || deletedSet.has(parsed.id)) continue;
    const existing = byId.get(parsed.id);
    if (!existing) {
      db.songSubmissions.push(parsed);
      byId.set(parsed.id, parsed);
      changed = true;
      continue;
    }
    if (dirtySubIds.has(parsed.id)) continue;
    if (parseIsoTimestampMs(parsed.updatedAt) > parseIsoTimestampMs(existing.updatedAt)) {
      Object.assign(existing, parsed);
      changed = true;
    }
  }
  return changed;
}

export async function hydrateUserSongSubmissionsFromFirestore(
  db: SiteDatabase,
  _fbUid: string,
  idToken: string
): Promise<boolean> {
  return hydrateAdminSongSubmissionsFromFirestore(db, idToken);
}

export async function syncSiteFeedbackToFirestore(record: any, token: string): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  token = await resolveFirestoreWriteToken(token);
  const urls = getBaseUrls();
  if (!urls || !token) return false;
  const id = sanitizeId(record?.id);
  if (!id) return false;

  const existing = await fetchFsGet(`siteFeedback/${id}`, token);
  if (existing.status !== 200 && existing.status !== 404) return false;
  const existingCreatedAt = existing.doc?.fields?.createdAt;
  const existingData = existing.doc ? fromFsDocument(existing.doc).data : null;

  const authorUid = sanitizeId(existingData ? existingData.authorUid : record.firebaseUid);
  const guestUid = sanitizeId(existingData ? existingData.guestUid : record.guestUid);
  const clientId = sanitizeId(existingData ? existingData.clientId : record.clientId);
  const displayName = existingData?.displayName
    ? String(existingData.displayName).slice(0, 80)
    : (String(record.displayName || 'Гість').trim() || 'Гість').slice(0, 80);
  const authorPhotoUrl = existingData
    ? (typeof existingData.authorPhotoUrl === 'string' && sanitizeMediaUrl(existingData.authorPhotoUrl, 500)
        ? sanitizeMediaUrl(existingData.authorPhotoUrl, 500)
        : '')
    : (record.authorPhotoUrl && sanitizeMediaUrl(record.authorPhotoUrl, 500)
        ? sanitizeMediaUrl(record.authorPhotoUrl, 500)
        : '');
  const contact = existingData
    ? (typeof existingData.contact === 'string' ? String(existingData.contact).slice(0, 100) : '')
    : (record.contact ? String(record.contact).slice(0, 100) : '');
  const message = existingData?.message
    ? String(existingData.message).slice(0, 2000)
    : (String(record.message || ' ').trim() || ' ').slice(0, 2000);

  const res = await commitWritesDetailed(
    [
      buildUpdateWithServerUpdatedAt(
        `${urls.docRoot}/siteFeedback/${id}`,
        {
          id,
          ...(authorUid ? { authorUid } : {}),
          ...(guestUid ? { guestUid } : {}),
          ...(clientId ? { clientId } : {}),
          displayName,
          ...(authorPhotoUrl ? { authorPhotoUrl } : {}),
          ...(contact ? { contact } : {}),
          message,
          readByAdmin: Boolean(record.readByAdmin),
          readByUser: record.readByUser !== false,
          ...(record.adminReply ? { adminReply: String(record.adminReply).slice(0, 2000) } : {}),
          ...(record.adminReplyAt ? { adminReplyAt: String(record.adminReplyAt).slice(0, 64) } : {}),
          ...(record.adminReplyAuthorName
            ? { adminReplyAuthorName: String(record.adminReplyAuthorName).slice(0, 80) }
            : {}),
        },
        existingCreatedAt
          ? { timestampCreatedAtField: existingCreatedAt }
          : { transformCreatedAt: true }
      ),
    ],
    token
  );
  return res.ok;
}

export function hydrateAdminSiteFeedbackFromFirestore(
  db: SiteDatabase,
  adminToken: string
): Promise<boolean> {
  return dedupeAdminCollectionHydration(db, 'siteFeedback', () => hydrateAdminSiteFeedbackFromFirestoreImpl(db, adminToken));
}

async function hydrateAdminSiteFeedbackFromFirestoreImpl(
  db: SiteDatabase,
  adminToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive() || isFirestoreQuotaBlocked()) return false;
  adminToken = await resolveFirestoreWriteToken(adminToken);
  const auth = await resolveServerOnlyAuthToken(adminToken);
  if (!auth) return false;
  const res = await fetchFsList('siteFeedback', auth.token);
  if (!res.ok) return false;
  if (!Array.isArray(db.feedback)) db.feedback = [];

  const deletedSet = new Set(Array.isArray(db.deletedFeedbackIds) ? db.deletedFeedbackIds : []);
  const dirtySet = new Set(
    Array.isArray(db.pendingFirestoreSync?.feedbackIds) ? db.pendingFirestoreSync.feedbackIds : []
  );
  let changed = false;
  if (deletedSet.size > 0) {
    const beforeLen = db.feedback.length;
    db.feedback = db.feedback.filter((f) => f && !deletedSet.has(f.id));
    if (db.feedback.length !== beforeLen) changed = true;
  }

  const byId = new Map(db.feedback.map((f) => [f.id, f]));
  for (const doc of res.docs) {
    const { id, data } = fromFsDocument(doc);
    const fbId = sanitizeId(data.id || id);
    if (!fbId || deletedSet.has(fbId)) continue;
    const createdAt = String(data.createdAt || doc.createTime || new Date().toISOString());
    const updatedAt = String(data.updatedAt || doc.updateTime || createdAt);
    const mapped = {
      id: fbId,
      ...(typeof data.authorUid === 'string' && data.authorUid ? { firebaseUid: data.authorUid } : {}),
      ...(typeof data.guestUid === 'string' && data.guestUid ? { guestUid: data.guestUid } : {}),
      ...(typeof data.clientId === 'string' && data.clientId ? { clientId: data.clientId } : {}),
      displayName: String(data.displayName || 'Гість'),
      ...(typeof data.authorPhotoUrl === 'string' ? { authorPhotoUrl: data.authorPhotoUrl } : {}),
      ...(typeof data.contact === 'string' ? { contact: data.contact } : {}),
      message: String(data.message || ''),
      readByAdmin: Boolean(data.readByAdmin),
      readByUser: data.readByUser !== false,
      ...(typeof data.adminReply === 'string' ? { adminReply: data.adminReply } : {}),
      ...(typeof data.adminReplyAt === 'string' ? { adminReplyAt: data.adminReplyAt } : {}),
      ...(typeof data.adminReplyAuthorName === 'string' ? { adminReplyAuthorName: data.adminReplyAuthorName } : {}),
      createdAt,
      updatedAt,
    };
    const existing = byId.get(fbId);
    if (!existing) {
      db.feedback.push(mapped);
      byId.set(fbId, mapped);
      changed = true;
      continue;
    }
    if (dirtySet.has(fbId)) continue;
    if (parseIsoTimestampMs(updatedAt) > parseIsoTimestampMs(existing.updatedAt)) {
      Object.assign(existing, mapped);
      changed = true;
    }
  }
  return changed;
}

export async function hydrateUserSiteFeedbackFromFirestore(
  db: SiteDatabase,
  _fbUid: string,
  idToken: string
): Promise<boolean> {
  return hydrateAdminSiteFeedbackFromFirestore(db, idToken);
}

export async function deleteSiteFeedbackInFirestore(feedbackId: string, adminToken: string): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  adminToken = await resolveFirestoreWriteToken(adminToken);
  const urls = getBaseUrls();
  if (!urls || !adminToken) return false;
  const id = sanitizeId(feedbackId);
  if (!id) return false;
  const res = await commitWritesDetailed([{ delete: `${urls.docRoot}/siteFeedback/${id}` }], adminToken);
  return res.ok;
}

export async function deleteWeeklyHighlightInFirestore(
  highlightId: string,
  adminToken: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return true;
  const urls = getBaseUrls();
  if (!urls || !adminToken) return false;
  const id = sanitizeId(highlightId);
  if (!id) return false;
  collectionDiffCache.delete('weeklyHighlights');
  const res = await commitWritesDetailed([{ delete: `${urls.docRoot}/weeklyHighlights/${id}` }], adminToken);
  return res.ok;
}

// ============================================================================
// Unidirectional Firestore -> Local Cache Reconciliation
// ============================================================================

export interface FullReconciliationResult {
  ok: boolean;
  quotaBlocked: boolean;
  pulledSlices: string[];
  pushedOk: boolean;
  flushedPending: boolean;
  clearedPending: Awaited<ReturnType<typeof syncPendingDonationsAndOrdersToFirestore>>;
  error?: string;
}

export async function reconcileFullDatabaseWithFirestore(
  db: SiteDatabase,
  adminTokenOverride?: string,
  options?: { onTelegramBotToken?: (botToken: string) => void }
): Promise<FullReconciliationResult> {
  const emptyCleared: Awaited<ReturnType<typeof syncPendingDonationsAndOrdersToFirestore>> = {
    flushedAny: false,
    flushedDonationIds: [],
    flushedDeletedDonationIds: [],
    flushedSongSubmissionIds: [],
    flushedDeletedSongSubmissionIds: [],
    flushedPoemSubmissionIds: [],
    flushedDeletedPoemSubmissionIds: [],
    flushedProseSubmissionIds: [],
    flushedDeletedProseSubmissionIds: [],
    flushedFeedbackIds: [],
    flushedDeletedFeedbackIds: [],
    flushedMonobank: false,
    flushedOrderCodes: [],
    flushedSlices: [],
  };

  if (!isFirestorePersistenceActive()) {
    return {
      ok: true,
      quotaBlocked: false,
      pulledSlices: [],
      pushedOk: true,
      flushedPending: false,
      clearedPending: emptyCleared,
    };
  }

  if (isFirestoreQuotaBlocked()) {
    return {
      ok: false,
      quotaBlocked: true,
      pulledSlices: [],
      pushedOk: false,
      flushedPending: false,
      clearedPending: emptyCleared,
      error: lastQuotaError || 'Firestore quota cooldown active (HTTP 429)',
    };
  }

  const auth = await resolveServerOnlyAuthToken(adminTokenOverride);
  const pulledSlices: string[] = [];
  let clearedPending = emptyCleared;

  const pending = db.pendingFirestoreSync;
  const hasExplicitPending = Boolean(
    pending &&
      (pending.monobankDirty ||
        (pending.slices?.length || 0) > 0 ||
        (pending.donationIds?.length || 0) > 0 ||
        (pending.deletedDonationIds?.length || 0) > 0 ||
        (pending.orderCodes?.length || 0) > 0 ||
        (pending.songSubmissionIds?.length || 0) > 0 ||
        (pending.deletedSongSubmissionIds?.length || 0) > 0 ||
        (pending.poemSubmissionIds?.length || 0) > 0 ||
        (pending.deletedPoemSubmissionIds?.length || 0) > 0 ||
        (pending.proseSubmissionIds?.length || 0) > 0 ||
        (pending.deletedProseSubmissionIds?.length || 0) > 0 ||
        (pending.feedbackIds?.length || 0) > 0 ||
        (pending.deletedFeedbackIds?.length || 0) > 0)
  );

  // Step 1: Flush only explicit queued writes if any exist
  if (auth && hasExplicitPending && !isFirestoreQuotaBlocked()) {
    clearedPending = await syncPendingDonationsAndOrdersToFirestore(db, auth.token);
  }

  // Step 2: Pull authoritative state from Firestore (never overwrite Firestore from stale SQLite cache)
  collectionDiffCache.clear();
  if (!isFirestoreQuotaBlocked()) {
    if (await hydratePublicCatalogFromFirestore(db, auth?.token)) {
      pulledSlices.push('meta', 'poems', 'prose', 'blog', 'products', 'songs');
    }
    if (!isFirestoreQuotaBlocked() && (await hydrateCommunityStateFromFirestore(db, auth?.token))) {
      pulledSlices.push('community');
    }
    if (auth && !isFirestoreQuotaBlocked()) {
      const [secOk, ordOk, donOk, poemSubOk, proseSubOk, songSubOk, fbOk] = await Promise.all([
        hydrateAdminSecretsFromFirestore(db, auth.token, {
          onTelegramBotToken: options?.onTelegramBotToken,
        }),
        hydrateAdminOrdersFromFirestore(db, auth.token),
        hydrateAdminDonationsFromFirestore(db, auth.token),
        hydrateAdminPoemSubmissionsFromFirestore(db, auth.token),
        hydrateAdminProseSubmissionsFromFirestore(db, auth.token),
        hydrateAdminSongSubmissionsFromFirestore(db, auth.token),
        hydrateAdminSiteFeedbackFromFirestore(db, auth.token),
      ]);
      if (secOk) pulledSlices.push('adminSecrets');
      if (ordOk) pulledSlices.push('orders');
      if (donOk) pulledSlices.push('donations');
      if (poemSubOk) pulledSlices.push('poemSubmissions');
      if (proseSubOk) pulledSlices.push('proseSubmissions');
      if (songSubOk) pulledSlices.push('songSubmissions');
      if (fbOk) pulledSlices.push('feedback');
    }
    if (pruneDbByResetTimestamps(db)) {
      pulledSlices.push('community');
    }
  }

  const quotaBlocked = isFirestoreQuotaBlocked();
  return {
    ok: !quotaBlocked && cloudSyncState.cloudConfigVerification !== 'error',
    quotaBlocked,
    pulledSlices: Array.from(new Set(pulledSlices)),
    pushedOk: clearedPending.flushedAny,
    flushedPending: clearedPending.flushedAny,
    clearedPending,
    ...(quotaBlocked
      ? { error: lastQuotaError || 'Firestore quota exceeded (HTTP 429)' }
      : cloudSyncState.lastSyncError
        ? { error: cloudSyncState.lastSyncError }
        : !auth
          ? { error: 'Увійдіть як адміністратор через Google для повного оновлення з Firestore' }
          : {}),
  };
}

// ============================================================================
// Purge Helpers (Reset for Launch & Activity Reset)
// ============================================================================

async function purgeCollectionsList(
  collections: string[],
  adminToken?: string
): Promise<{ ok: boolean; deletedDocs: number; failedCollections: string[] }> {
  if (!isFirestorePersistenceActive()) {
    return { ok: true, deletedDocs: 0, failedCollections: [] };
  }
  const auth = await resolveServerOnlyAuthToken(adminToken);
  if (!auth) {
    return { ok: false, deletedDocs: 0, failedCollections: [...collections] };
  }

  let deletedDocs = 0;
  const failedCollections: string[] = [];

  for (const col of collections) {
    collectionDiffCache.delete(col);
    const listRes = await fetchFsList(col, auth.token);
    if (!listRes.ok) {
      failedCollections.push(col);
      continue;
    }
    const writes = listRes.docs
      .map((doc) => doc.name)
      .filter(Boolean)
      .map((name) => ({ delete: name }));
    if (writes.length === 0) continue;
    const commitRes = await commitWritesDetailed(writes, auth.token);
    if (commitRes.ok) {
      deletedDocs += writes.length;
    } else {
      failedCollections.push(col);
    }
  }

  return {
    ok: failedCollections.length === 0,
    deletedDocs,
    failedCollections,
  };
}

export async function purgeActivityCollectionsInFirestore(
  adminToken?: string
): Promise<{ ok: boolean; deletedDocs: number; failedCollections: string[] }> {
  return purgeCollectionsList(
    [
      'poemLikes',
      'songLikes',
      'reviews',
      'workVotes',
      'chatMessages',
      'donations',
      'orders',
      'siteFeedback',
      'weeklyHighlights',
      'poemSubmissions',
      'proseSubmissions',
      'songSubmissions',
      'users',
      'publicProfiles',
    ],
    adminToken
  );
}

export async function purgeLeaderboardCollectionsInFirestore(
  adminToken?: string
): Promise<{ ok: boolean; deletedDocs: number; failedCollections: string[] }> {
  return purgeCollectionsList(
    ['poemLikes', 'songLikes', 'reviews', 'workVotes', 'donations', 'users', 'publicProfiles'],
    adminToken
  );
}

// ============================================================================
// Chunked Public & Private Media Assets
// ============================================================================

const MEDIA_CHUNK_BYTES = 480_000; // Multiple of 3 -> 640,000 base64 chars (< 750,000 rule limit)

function splitBufferToBase64Chunks(buffer: Buffer): string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < buffer.byteLength; offset += MEDIA_CHUNK_BYTES) {
    const slice = buffer.subarray(offset, offset + MEDIA_CHUNK_BYTES);
    chunks.push(slice.toString('base64'));
  }
  return chunks;
}

function makePrivateAssetDocId(kind: 'ebook' | 'prose_pdf', storageKey: string): string {
  const hash = crypto.createHash('sha1').update(`${kind}:${storageKey}`).digest('hex').slice(0, 12);
  const safeTail = sanitizeId(storageKey).slice(0, 96);
  return `${kind}_${hash}_${safeTail}`.slice(0, 128);
}

async function commitChunkedAsset(manifestWrite: any, chunkWrites: any[], token: string): Promise<boolean> {
  // Firestore REST commits are limited to 10 MiB. Keep binary chunk batches small
  // and publish the manifest last so readers cannot observe an incomplete asset.
  for (let i = 0; i < chunkWrites.length; i += 12) {
    const result = await commitWritesDetailed(chunkWrites.slice(i, i + 12), token);
    if (!result.ok) return false;
  }
  return (await commitWritesDetailed([manifestWrite], token)).ok;
}

export async function saveMediaAssetToFirestore(
  filename: string,
  mimeType: string,
  buffer: Buffer,
  token?: string,
  options?: { ownerUid?: string }
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return false;
  const urls = getBaseUrls();
  if (!urls || !buffer || buffer.byteLength === 0) return false;
  const auth = await resolveServerOnlyAuthToken(token);
  if (!auth) return false;

  const assetId = sanitizeId(filename);
  if (!assetId) return false;
  const ownerUid = sanitizeId(options?.ownerUid);
  const bucket = getFirebaseStorageBucket();
  const storagePath = `site-media/${assetId}`;
  if (
    bucket &&
    auth.isServerToken &&
    await uploadFirebaseStorageObject(bucket, storagePath, mimeType, buffer, auth.token)
  ) {
    const manifest = buildUpdateWithServerUpdatedAt(`${urls.docRoot}/mediaAssets/${assetId}`, {
      id: assetId,
      filename: String(filename).slice(0, 128),
      mimeType: String(mimeType).slice(0, 32),
      dataBase64: '',
      chunkCount: 0,
      totalSize: buffer.byteLength,
      storagePath,
      ...(ownerUid ? { ownerUid } : {}),
    });
    if ((await commitWritesDetailed([manifest], auth.token)).ok) return true;
    await deleteFirebaseStorageObject(bucket, storagePath, auth.token);
  }

  const writes: any[] = [];
  if (buffer.byteLength <= MEDIA_CHUNK_BYTES) {
    writes.push(
      buildUpdateWithServerUpdatedAt(`${urls.docRoot}/mediaAssets/${assetId}`, {
        id: assetId,
        filename: String(filename).slice(0, 128),
        mimeType: String(mimeType).slice(0, 32),
        dataBase64: buffer.toString('base64'),
        chunkCount: 0,
        totalSize: buffer.byteLength,
        ...(ownerUid ? { ownerUid } : {}),
      })
    );
  } else {
    const chunks = splitBufferToBase64Chunks(buffer);
    if (chunks.length > 25) return false;
    const manifest = buildUpdateWithServerUpdatedAt(`${urls.docRoot}/mediaAssets/${assetId}`, {
        id: assetId,
        filename: String(filename).slice(0, 128),
        mimeType: String(mimeType).slice(0, 32),
        dataBase64: '',
        chunkCount: chunks.length,
        totalSize: buffer.byteLength,
        ...(ownerUid ? { ownerUid } : {}),
      });
    const chunkWrites: any[] = [];
    chunks.forEach((b64, idx) => {
      const chunkId = sanitizeCompositeId(`${assetId}__part_${idx}`);
      chunkWrites.push(
        buildUpdateWithServerUpdatedAt(`${urls.docRoot}/mediaAssetChunks/${chunkId}`, {
          id: chunkId,
          assetId,
          partIndex: idx,
          dataBase64: b64,
          ...(ownerUid ? { ownerUid } : {}),
        })
      );
    });
    return commitChunkedAsset(manifest, chunkWrites, auth.token);
  }

  const res = await commitWritesDetailed(writes, auth.token);
  return res.ok;
}

export async function loadMediaAssetFromFirestore(
  filename: string
): Promise<{ mimeType: string; buffer: Buffer } | null> {
  if (!isFirestorePersistenceActive() || isFirestoreQuotaBlocked()) return null;
  const assetId = sanitizeId(filename);
  if (!assetId) return null;

  const auth = await resolveServerOnlyAuthToken();
  const rootRes = await fetchPublicFsGet(`mediaAssets/${assetId}`, auth);
  if (rootRes.status === 404) return null;
  if (!rootRes.ok || !rootRes.doc) {
    throw new Error(`Firestore media asset fetch failed (${rootRes.status})`);
  }

  const { data } = fromFsDocument(rootRes.doc);
  const mimeType = typeof data.mimeType === 'string' ? data.mimeType : 'application/octet-stream';
  const chunkCount = typeof data.chunkCount === 'number' ? data.chunkCount : 0;
  const storagePath = typeof data.storagePath === 'string' ? data.storagePath : '';
  if (storagePath) {
    const bucket = getFirebaseStorageBucket();
    const storageAuth = await resolveServerOnlyAuthToken(auth?.token);
    if (bucket && storageAuth?.isServerToken) {
      const asset = await loadFirebaseStorageObject(bucket, storagePath, storageAuth.token);
      if (asset) return asset;
    }
  }

  if (chunkCount <= 0) {
    const b64 = typeof data.dataBase64 === 'string' ? data.dataBase64 : '';
    if (!b64) return null;
    return { mimeType, buffer: Buffer.from(b64, 'base64') };
  }

  const partBuffers: Buffer[] = [];
  for (let i = 0; i < chunkCount; i += 1) {
    const chunkId = sanitizeCompositeId(`${assetId}__part_${i}`);
    const chunkRes = await fetchPublicFsGet(`mediaAssetChunks/${chunkId}`, auth);
    if (!chunkRes.ok || !chunkRes.doc) {
      throw new Error(`Firestore media asset fetch failed (chunk ${i}: ${chunkRes.status})`);
    }
    const cData = fromFsDocument(chunkRes.doc).data;
    if (typeof cData.dataBase64 !== 'string' || !cData.dataBase64) {
      throw new Error(`Firestore media asset fetch failed (empty chunk ${i})`);
    }
    partBuffers.push(Buffer.from(cData.dataBase64, 'base64'));
  }

  return { mimeType, buffer: Buffer.concat(partBuffers) };
}

export async function savePrivateMediaAssetToFirestore(
  kind: 'ebook' | 'prose_pdf',
  storageKey: string,
  mimeType: string,
  buffer: Buffer,
  token?: string,
  options?: { fileName?: string }
): Promise<boolean> {
  if (!isFirestorePersistenceActive()) return false;
  const urls = getBaseUrls();
  if (!urls || !storageKey || !buffer || buffer.byteLength === 0) return false;
  const auth = await resolveServerOnlyAuthToken(token);
  if (!auth) return false;

  const assetId = makePrivateAssetDocId(kind, storageKey);
  const fileName = String(options?.fileName || path.basename(storageKey) || 'file').slice(0, 250);
  const bucket = getFirebaseStorageBucket();
  const storagePath = `private-media/${kind}/${sanitizeId(storageKey)}`;
  if (
    bucket &&
    auth.isServerToken &&
    await uploadFirebaseStorageObject(bucket, storagePath, mimeType || 'application/octet-stream', buffer, auth.token)
  ) {
    const manifest = buildUpdateWithServerUpdatedAt(`${urls.docRoot}/privateMediaAssets/${assetId}`, {
      id: assetId,
      kind,
      storageKey: String(storageKey).slice(0, 250),
      fileName,
      mimeType: String(mimeType || 'application/octet-stream').slice(0, 150),
      fileSize: buffer.byteLength,
      chunkCount: 0,
      dataBase64: '',
      storagePath,
    });
    if ((await commitWritesDetailed([manifest], auth.token)).ok) return true;
    await deleteFirebaseStorageObject(bucket, storagePath, auth.token);
  }
  const writes: any[] = [];

  if (buffer.byteLength <= MEDIA_CHUNK_BYTES) {
    writes.push(
      buildUpdateWithServerUpdatedAt(`${urls.docRoot}/privateMediaAssets/${assetId}`, {
        id: assetId,
        kind,
        storageKey: String(storageKey).slice(0, 250),
        fileName,
        mimeType: String(mimeType || 'application/octet-stream').slice(0, 150),
        fileSize: buffer.byteLength,
        chunkCount: 0,
        dataBase64: buffer.toString('base64'),
      })
    );
  } else {
    const chunks = splitBufferToBase64Chunks(buffer);
    if (chunks.length > 100) return false;
    const manifest = buildUpdateWithServerUpdatedAt(`${urls.docRoot}/privateMediaAssets/${assetId}`, {
        id: assetId,
        kind,
        storageKey: String(storageKey).slice(0, 250),
        fileName,
        mimeType: String(mimeType || 'application/octet-stream').slice(0, 150),
        fileSize: buffer.byteLength,
        chunkCount: chunks.length,
        dataBase64: '',
      });
    const chunkWrites: any[] = [];
    chunks.forEach((b64, idx) => {
      const chunkId = sanitizeCompositeId(`${assetId}__part_${idx}`);
      chunkWrites.push(
        buildUpdateWithServerUpdatedAt(`${urls.docRoot}/privateMediaChunks/${chunkId}`, {
          id: chunkId,
          assetId,
          partIndex: idx,
          dataBase64: b64,
        })
      );
    });
    return commitChunkedAsset(manifest, chunkWrites, auth.token);
  }

  const res = await commitWritesDetailed(writes, auth.token);
  return res.ok;
}

export async function hasPrivateMediaAssetInFirestore(
  kind: 'ebook' | 'prose_pdf',
  storageKey: string,
  token?: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive() || !storageKey) return false;
  const auth = await resolveServerOnlyAuthToken(token);
  if (!auth) return false;
  const assetId = makePrivateAssetDocId(kind, storageKey);
  const res = await fetchFsGet(`privateMediaAssets/${assetId}`, auth.token);
  return res.ok && Boolean(res.doc);
}

export async function loadPrivateMediaAssetFromFirestore(
  kind: 'ebook' | 'prose_pdf',
  storageKey: string,
  token?: string
): Promise<{ mimeType: string; fileName: string; buffer: Buffer } | null> {
  if (!isFirestorePersistenceActive() || !storageKey) return null;
  const auth = await resolveServerOnlyAuthToken(token);
  if (!auth) return null;
  const assetId = makePrivateAssetDocId(kind, storageKey);
  const rootRes = await fetchFsGet(`privateMediaAssets/${assetId}`, auth.token);
  if (!rootRes.ok || !rootRes.doc) return null;

  const { data } = fromFsDocument(rootRes.doc);
  const mimeType = typeof data.mimeType === 'string' ? data.mimeType : 'application/octet-stream';
  const fileName = typeof data.fileName === 'string' ? data.fileName : path.basename(storageKey);
  const chunkCount = typeof data.chunkCount === 'number' ? data.chunkCount : 0;
  const storagePath = typeof data.storagePath === 'string' ? data.storagePath : '';
  if (storagePath) {
    const bucket = getFirebaseStorageBucket();
    if (bucket && auth.isServerToken) {
      const asset = await loadFirebaseStorageObject(bucket, storagePath, auth.token);
      if (asset) return { mimeType: asset.mimeType || mimeType, fileName, buffer: asset.buffer };
    }
  }

  if (chunkCount <= 0) {
    const b64 = typeof data.dataBase64 === 'string' ? data.dataBase64 : '';
    if (!b64) return null;
    return { mimeType, fileName, buffer: Buffer.from(b64, 'base64') };
  }

  const parts: Buffer[] = [];
  for (let i = 0; i < chunkCount; i += 1) {
    const chunkId = sanitizeCompositeId(`${assetId}__part_${i}`);
    const chunkRes = await fetchFsGet(`privateMediaChunks/${chunkId}`, auth.token);
    if (!chunkRes.ok || !chunkRes.doc) return null;
    const cData = fromFsDocument(chunkRes.doc).data;
    if (typeof cData.dataBase64 !== 'string' || !cData.dataBase64) return null;
    parts.push(Buffer.from(cData.dataBase64, 'base64'));
  }

  return { mimeType, fileName, buffer: Buffer.concat(parts) };
}

export async function deletePrivateMediaAssetFromFirestore(
  kind: 'ebook' | 'prose_pdf',
  storageKey: string,
  token?: string
): Promise<boolean> {
  if (!isFirestorePersistenceActive() || !storageKey) return true;
  const urls = getBaseUrls();
  if (!urls) return true;
  const auth = await resolveServerOnlyAuthToken(token);
  if (!auth) return false;

  const assetId = makePrivateAssetDocId(kind, storageKey);
  const rootRes = await fetchFsGet(`privateMediaAssets/${assetId}`, auth.token);
  if (rootRes.status === 404) return true;
  if (!rootRes.ok || !rootRes.doc) return false;

  const { data } = fromFsDocument(rootRes.doc);
  const chunkCount = typeof data.chunkCount === 'number' ? data.chunkCount : 0;
  const storagePath = typeof data.storagePath === 'string' ? data.storagePath : '';
  const writes: any[] = [{ delete: `${urls.docRoot}/privateMediaAssets/${assetId}` }];
  for (let i = 0; i < chunkCount; i += 1) {
    const chunkId = sanitizeCompositeId(`${assetId}__part_${i}`);
    writes.push({ delete: `${urls.docRoot}/privateMediaChunks/${chunkId}` });
  }

  const res = await commitWritesDetailed(writes, auth.token);
  if (res.ok && storagePath) {
    const bucket = getFirebaseStorageBucket();
    if (bucket && auth.isServerToken) await deleteFirebaseStorageObject(bucket, storagePath, auth.token);
  }
  return res.ok;
}

export async function backupReferencedLocalMediaToFirestore(
  db: SiteDatabase,
  token?: string,
  dataDir?: string
): Promise<number> {
  if (!isFirestorePersistenceActive() || !dataDir) return 0;
  const auth = await resolveServerOnlyAuthToken(token);
  if (!auth) return 0;

  const uploadNames = new Set<string>();
  const addUrl = (u?: string) => {
    if (typeof u === 'string' && u.startsWith('/uploads/')) {
      const name = path.basename(u.slice('/uploads/'.length).split('?')[0]);
      if (name) uploadNames.add(name);
    }
  };

  addUrl(db.authorPhotoUrl);
  for (const u of db.authorPhotos || []) addUrl(u);
  for (const p of db.poems || []) addUrl(p.imageUrl);
  for (const w of db.prose || []) {
    for (const u of w.moodboardUrls || []) addUrl(u);
  }
  for (const b of db.blog || []) addUrl(b.coverImage);
  for (const p of db.products || []) addUrl(p.coverImage);
  for (const c of db.songCollections || []) {
    for (const u of c.photos || []) addUrl(u);
  }
  const scanForUploadUrls = (value: unknown): void => {
    if (typeof value === 'string') {
      addUrl(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) scanForUploadUrls(item);
      return;
    }
    if (value && typeof value === 'object') {
      for (const nested of Object.values(value as Record<string, unknown>)) {
        scanForUploadUrls(nested);
      }
    }
  };
  scanForUploadUrls(db);

  let backedUp = 0;
  const uploadsDir = path.join(dataDir, 'uploads');
  for (const name of uploadNames) {
    const fullPath = path.join(uploadsDir, name);
    try {
      if (!fs.existsSync(fullPath)) continue;
      const assetId = sanitizeId(name);
      const exists = await fetchFsGet(`mediaAssets/${assetId}`, auth.token);
      if (exists.ok && exists.doc) continue;
      const buf = await fs.promises.readFile(fullPath);
      const ext = path.extname(name).toLowerCase();
      const mime =
        ext === '.png'
          ? 'image/png'
          : ext === '.webp'
            ? 'image/webp'
            : ext === '.gif'
              ? 'image/gif'
              : 'image/jpeg';
      const ok = await saveMediaAssetToFirestore(name, mime, buf, auth.token);
      if (ok) backedUp += 1;
    } catch {
      // Non-fatal backup error
    }
  }

  const privateAssets: Array<{
    kind: 'ebook' | 'prose_pdf';
    storageKey: string;
    localDir: string;
    fileName: string;
    mimeType: string;
  }> = [];
  for (const product of db.products || []) {
    if (!product?.ebookStorageKey) continue;
    privateAssets.push({
      kind: 'ebook',
      storageKey: path.basename(product.ebookStorageKey),
      localDir: path.join(dataDir, 'ebooks'),
      fileName: String(product.ebookFileName || path.basename(product.ebookStorageKey)),
      mimeType: String(product.ebookMimeType || 'application/octet-stream'),
    });
  }
  for (const prose of db.prose || []) {
    if (!prose?.pdfStorageKey) continue;
    privateAssets.push({
      kind: 'prose_pdf',
      storageKey: path.basename(prose.pdfStorageKey),
      localDir: path.join(dataDir, 'prose-pdfs'),
      fileName: String(prose.pdfFileName || path.basename(prose.pdfStorageKey)),
      mimeType: 'application/pdf',
    });
  }
  for (const asset of privateAssets) {
    try {
      if (await hasPrivateMediaAssetInFirestore(asset.kind, asset.storageKey, auth.token)) continue;
      const localPath = path.join(asset.localDir, asset.storageKey);
      if (!fs.existsSync(localPath)) continue;
      const buffer = await fs.promises.readFile(localPath);
      if (await savePrivateMediaAssetToFirestore(
        asset.kind,
        asset.storageKey,
        asset.mimeType,
        buffer,
        auth.token,
        { fileName: asset.fileName }
      )) backedUp += 1;
    } catch {
      // Retry missing legacy private assets on the next deployment or explicit upload.
    }
  }
  return backedUp;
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
  if (!isFirestorePersistenceActive()) return true;
  if (isFirestoreQuotaBlocked()) return false;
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
      } else if (res.status !== 429 && !isFirestoreQuotaBlocked()) {
        logFirestoreError('deleteGuestAccountDocFromFirestore', `Delete failed (${res.status}) for ${safeUid}`);
      }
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
  if (!isFirestorePersistenceActive()) return true;
  if (isFirestoreQuotaBlocked()) return false;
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
      return false;
    }
    if (existingResp.status !== 200 && existingResp.status !== 404) {
      if (existingResp.status !== 429 && !isFirestoreQuotaBlocked()) {
        logFirestoreError('syncGuestAccountToFirestore', `GET status ${existingResp.status} for ${safeUid}`);
      }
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
          return true;
        }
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
      } else if (res.status !== 429 && !isFirestoreQuotaBlocked()) {
        logFirestoreError('syncGuestAccountToFirestore', `Commit failed (${res.status}) for ${safeUid}`);
      }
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
  if (!isFirestorePersistenceActive()) return { ok: true, changed: false };
  if (isFirestoreQuotaBlocked()) return { ok: false, changed: false };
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
      return { ok: false, changed: false };
    }
    if (!listRes.ok) {
      if (listRes.status !== 429 && !isFirestoreQuotaBlocked()) {
        logFirestoreError('hydrateGuestAccountsFromFirestore', `List failed (${listRes.status})`);
      }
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

      const localLikeMs = parseIsoTimestampMs(existing.likedUpdatedAt);
      const cloudLikeMs = parseIsoTimestampMs(cloudAcc.likedUpdatedAt);
      if (cloudLikeMs > localLikeMs || (cloudLikeMs === localLikeMs && cloudIsFresher && cloudAcc.likedPoemIds)) {
        existing.likedPoemIds = cloudAcc.likedPoemIds ? [...cloudAcc.likedPoemIds] : [];
        if (cloudAcc.likedUpdatedAt) existing.likedUpdatedAt = cloudAcc.likedUpdatedAt;
      }

      const localSongLikeMs = parseIsoTimestampMs(existing.songLikesUpdatedAt);
      const cloudSongLikeMs = parseIsoTimestampMs(cloudAcc.songLikesUpdatedAt);
      if (
        cloudSongLikeMs > localSongLikeMs ||
        (cloudSongLikeMs === localSongLikeMs && cloudIsFresher && cloudAcc.likedSongIds)
      ) {
        existing.likedSongIds = cloudAcc.likedSongIds ? [...cloudAcc.likedSongIds] : [];
        if (cloudAcc.songLikesUpdatedAt) existing.songLikesUpdatedAt = cloudAcc.songLikesUpdatedAt;
      }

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

      if (typeof cloudAcc.totalTimeSeconds === 'number') {
        existing.totalTimeSeconds = Math.max(existing.totalTimeSeconds || 0, cloudAcc.totalTimeSeconds);
      }
      if (typeof cloudAcc.purchasesCount === 'number') {
        existing.purchasesCount = Math.max(existing.purchasesCount || 0, cloudAcc.purchasesCount);
      }

      if (Array.isArray(cloudAcc.uploadedAvatars) && cloudAcc.uploadedAvatars.length > 0) {
        existing.uploadedAvatars = Array.from(
          new Set([...(existing.uploadedAvatars || []), ...cloudAcc.uploadedAvatars])
        ).slice(0, 20);
      }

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
  if (!isFirestorePersistenceActive()) return true;
  if (isFirestoreQuotaBlocked()) return false;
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
      return false;
    }
    if (existingResp.status !== 200 && existingResp.status !== 404) {
      if (existingResp.status !== 429 && !isFirestoreQuotaBlocked()) {
        logFirestoreError('syncPaymentIntentToFirestore', `GET status ${existingResp.status} for ${docId}`);
      }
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
      } else if (res.status !== 429 && !isFirestoreQuotaBlocked()) {
        logFirestoreError('syncPaymentIntentToFirestore', `Commit failed (${res.status}) for ${docId}`);
      }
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
  if (!isFirestorePersistenceActive()) return { ok: true, records: [] };
  if (isFirestoreQuotaBlocked()) return { ok: false, records: [] };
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
      return { ok: false, records: [] };
    }
    if (!listRes.ok) {
      if (listRes.status !== 429 && !isFirestoreQuotaBlocked()) {
        logFirestoreError('hydratePaymentIntentsFromFirestore', `List failed (${listRes.status})`);
      }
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
  if (!isFirestorePersistenceActive()) return true;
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
