import crypto from 'crypto';
import dns from 'dns/promises';
import express, { type Request, type Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import fs from 'fs';
import http from 'http';
import https from 'https';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import type { SiteDatabase, RawProseWork } from './seedData.ts';
import type {
  MissingMediaFile,
  ProseAccessMode,
  ProseStatus,
  ProseTagColor,
  SiteAnalyticsData,
} from '../src/types.ts';
import {
  ALL_DB_SLICES,
  loadSiteDatabaseFromSqlite,
  saveSiteDatabaseToSqlite,
  type DbSliceKey,
} from './sqliteStore.ts';
import {
  isPostgresActiveRuntime,
  loadMediaAssetPostgres,
  loadOrMigrateFromLocalIfPostgresEmpty,
  saveSiteDatabaseToPostgres,
} from './postgresStore.ts';
import {
  checkPersistentRateLimit,
  createPersistentRateLimitStore,
} from './persistentRateLimit.ts';
import { flushPaymentStateFirestoreSync } from './paymentState.ts';
import {
  cloudSyncState,
  flushAnalyticsSync,
  flushQueuedFirestoreSync,
  getServerFirestoreAccessToken,
  hasPrivateMediaAssetInFirestore,
  isFirestorePersistenceActive,
  isFirestoreQuotaBlocked,
  loadMediaAssetFromFirestore,
  scheduleAnalyticsSync,
  syncDatabaseToFirestoreDetailed,
  syncPendingDonationsAndOrdersToFirestore,
} from './firestoreSync.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_DATA_DIR = process.env.NODE_TEST_CONTEXT
  ? path.join(os.tmpdir(), `dankiv-test-data-${process.pid}`)
  : path.join(ROOT_DIR, 'data');
export const DATA_DIR = process.env.SITE_DATA_DIR
  ? path.resolve(process.env.SITE_DATA_DIR)
  : DEFAULT_DATA_DIR;
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const EBOOKS_DIR = path.join(DATA_DIR, 'ebooks');
export const PROSE_PDF_DIR = path.join(DATA_DIR, 'prose-pdfs');

const VALID_PRESET_TAG_COLORS = new Set<string>([
  'rose',
  'amber',
  'emerald',
  'sky',
  'violet',
  'coral',
  'teal',
  'indigo',
]);

export function normalizeProseTagColor(rawColor: unknown): ProseTagColor {
  if (typeof rawColor !== 'string') return 'rose';
  const trimmed = rawColor.trim();
  if (VALID_PRESET_TAG_COLORS.has(trimmed)) return trimmed;
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  return 'rose';
}

export function normalizeProseStatus(rawStatus: unknown): ProseStatus | undefined {
  if (rawStatus === 'completed' || rawStatus === 'in_progress') {
    return rawStatus;
  }
  return undefined;
}

export function resolveProseAccessMode(
  work: Pick<RawProseWork, 'accessMode' | 'requiresAuth' | 'isPaid' | 'priceUah'>
): ProseAccessMode {
  if (work.accessMode === 'paid' || (Boolean(work.isPaid) && Number(work.priceUah || 0) > 0)) {
    return 'paid';
  }
  if (work.accessMode === 'authorized' || Boolean(work.requiresAuth)) {
    return 'authorized';
  }
  return 'public';
}

export function createEmptyAnalytics(): SiteAnalyticsData {
  return {
    totalSessions: 0,
    seenSessionIds: [],
    totalClicks: 0,
    totalTrackedSeconds: 0,
    clicksByTarget: {},
    dwellByTarget: {},
    exitsByMoment: {},
    recentEvents: [],
    visitRecords: [],
    pwaInstallsCount: 0,
  };
}

let cachedDb: SiteDatabase | null = null;
let catalogRevision = 1;
export let visitorIpSet: Set<string> = new Set();
export let seenAnalyticsSessionsSet: Set<string> = new Set();
export const missingUploadCache = new Map<string, number>();

let dirsEnsured = false;
export type CloudSyncSlice = Exclude<DbSliceKey, 'analytics'>;
const ALL_CLOUD_SYNC_SLICES: CloudSyncSlice[] = [
  'meta',
  'poems',
  'prose',
  'blog',
  'products',
  'community',
  'songs',
];

let pendingFlushTimer: ReturnType<typeof setTimeout> | null = null;
let pendingFlushImmediate: ReturnType<typeof setImmediate> | null = null;
let pendingFlushDeadlineMs = 0;
let backgroundFirebaseSyncTimer: ReturnType<typeof setTimeout> | null = null;
let backgroundFirebaseSyncInProgress = false;
let backgroundFirebaseSyncRetryMs = 2_000;
let dirtyPendingWrite = false;
let shutdownHooksRegistered = false;
let shutdownInProgress = false;
const pendingDirtySlices = new Set<DbSliceKey>();
const pendingDirtyOrderCodes = new Set<string>();
const pendingCloudSyncSlices = new Set<CloudSyncSlice>();
let pendingAllOrdersDirty = false;

export function isSiteDatabaseEmpty(db: SiteDatabase): boolean {
  return (
    db.poems.length === 0 &&
    db.prose.length === 0 &&
    db.blog.length === 0 &&
    db.products.length === 0 &&
    (db.songs?.length ?? 0) === 0 &&
    (db.songCollections?.length ?? 0) === 0 &&
    db.poemSubmissions.length === 0 &&
    db.proseSubmissions.length === 0 &&
    (db.songSubmissions?.length ?? 0) === 0 &&
    db.orders.length === 0 &&
    db.guestAccounts.length === 0 &&
    db.donations.length === 0 &&
    db.feedback.length === 0 &&
    db.chatMessages.length === 0 &&
    db.interviews.length === 0 &&
    db.proseTags.length === 0
  );
}

export function shouldHydrateCatalogFromFirestore(db: SiteDatabase): boolean {
  return isSiteDatabaseEmpty(db);
}

export function consumePendingCloudSyncSlices(): CloudSyncSlice[] {
  const result = Array.from(pendingCloudSyncSlices);
  pendingCloudSyncSlices.clear();
  return result;
}

export function requeueCloudSyncSlices(slices: readonly CloudSyncSlice[]): void {
  if (isPostgresActiveRuntime()) return;
  for (const sk of slices) {
    if (ALL_CLOUD_SYNC_SLICES.includes(sk)) {
      pendingCloudSyncSlices.add(sk);
    }
  }
}

export type DeletedEntityKind =
  | 'song'
  | 'songCollection'
  | 'donation'
  | 'songSubmission'
  | 'poemSubmission'
  | 'proseSubmission'
  | 'feedback'
  | 'chatMessage';

export function recordDeletedEntityId(
  db: SiteDatabase,
  kind: DeletedEntityKind,
  id: string
): void {
  const cleanId = typeof id === 'string' ? id.trim() : '';
  if (!cleanId) return;
  const field =
    kind === 'song'
      ? 'deletedSongIds'
      : kind === 'songCollection'
        ? 'deletedSongCollectionIds'
        : kind === 'donation'
          ? 'deletedDonationIds'
          : kind === 'songSubmission'
            ? 'deletedSongSubmissionIds'
            : kind === 'poemSubmission'
              ? 'deletedPoemSubmissionIds'
              : kind === 'proseSubmission'
                ? 'deletedProseSubmissionIds'
                : kind === 'chatMessage'
                  ? 'deletedChatMessageIds'
                  : 'deletedFeedbackIds';
  const prev = Array.isArray(db[field]) ? db[field]! : [];
  if (prev.includes(cleanId)) {
    // Move to most recent tail and keep capped at 200
    db[field] = [...prev.filter((item) => item !== cleanId), cleanId].slice(-200);
    return;
  }
  db[field] = [...prev, cleanId].slice(-200);
}

function mergeUniqueLimited(existing: unknown, additions: readonly string[] | undefined, limit: number): string[] {
  const base = Array.isArray(existing)
    ? existing.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : [];
  if (!additions || additions.length === 0) {
    return base.slice(-limit);
  }
  const set = new Set(base);
  for (const raw of additions) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (clean) set.add(clean);
  }
  return Array.from(set).slice(-limit);
}

export function enqueuePendingFirestoreSync(
  db: SiteDatabase,
  patch: {
    slices?: readonly CloudSyncSlice[];
    donationIds?: readonly string[];
    deletedDonationIds?: readonly string[];
    songSubmissionIds?: readonly string[];
    deletedSongSubmissionIds?: readonly string[];
    poemSubmissionIds?: readonly string[];
    deletedPoemSubmissionIds?: readonly string[];
    proseSubmissionIds?: readonly string[];
    deletedProseSubmissionIds?: readonly string[];
    feedbackIds?: readonly string[];
    deletedFeedbackIds?: readonly string[];
    monobankDirty?: boolean;
    orderCodes?: readonly string[];
  },
  options?: { persistMeta?: boolean; flushDelayMs?: number }
): void {
  if (isPostgresActiveRuntime()) return;
  const current = db.pendingFirestoreSync && typeof db.pendingFirestoreSync === 'object'
    ? db.pendingFirestoreSync
    : {};
  const nextSlices = mergeUniqueLimited(current.slices, patch.slices, 32);
  const nextDonationIds = mergeUniqueLimited(current.donationIds, patch.donationIds, 200);
  const nextDeletedDonationIds = mergeUniqueLimited(current.deletedDonationIds, patch.deletedDonationIds, 200);
  const nextSongSubmissionIds = mergeUniqueLimited(current.songSubmissionIds, patch.songSubmissionIds, 200);
  const nextDeletedSongSubmissionIds = mergeUniqueLimited(
    current.deletedSongSubmissionIds,
    patch.deletedSongSubmissionIds,
    200
  );
  const nextPoemSubmissionIds = mergeUniqueLimited(current.poemSubmissionIds, patch.poemSubmissionIds, 200);
  const nextDeletedPoemSubmissionIds = mergeUniqueLimited(
    current.deletedPoemSubmissionIds,
    patch.deletedPoemSubmissionIds,
    200
  );
  const nextProseSubmissionIds = mergeUniqueLimited(current.proseSubmissionIds, patch.proseSubmissionIds, 200);
  const nextDeletedProseSubmissionIds = mergeUniqueLimited(
    current.deletedProseSubmissionIds,
    patch.deletedProseSubmissionIds,
    200
  );
  const nextFeedbackIds = mergeUniqueLimited(current.feedbackIds, patch.feedbackIds, 200);
  const nextDeletedFeedbackIds = mergeUniqueLimited(
    current.deletedFeedbackIds,
    patch.deletedFeedbackIds,
    200
  );
  const nextOrderCodes = mergeUniqueLimited(current.orderCodes, patch.orderCodes, 200);
  const nextMonobankDirty = Boolean(current.monobankDirty || patch.monobankDirty);

  const hasAny =
    nextSlices.length > 0 ||
    nextDonationIds.length > 0 ||
    nextDeletedDonationIds.length > 0 ||
    nextSongSubmissionIds.length > 0 ||
    nextDeletedSongSubmissionIds.length > 0 ||
    nextPoemSubmissionIds.length > 0 ||
    nextDeletedPoemSubmissionIds.length > 0 ||
    nextProseSubmissionIds.length > 0 ||
    nextDeletedProseSubmissionIds.length > 0 ||
    nextFeedbackIds.length > 0 ||
    nextDeletedFeedbackIds.length > 0 ||
    nextOrderCodes.length > 0 ||
    nextMonobankDirty;

  if (!hasAny) return;

  db.pendingFirestoreSync = {
    ...(nextSlices.length > 0 ? { slices: nextSlices } : {}),
    ...(nextDonationIds.length > 0 ? { donationIds: nextDonationIds } : {}),
    ...(nextDeletedDonationIds.length > 0 ? { deletedDonationIds: nextDeletedDonationIds } : {}),
    ...(nextSongSubmissionIds.length > 0 ? { songSubmissionIds: nextSongSubmissionIds } : {}),
    ...(nextDeletedSongSubmissionIds.length > 0
      ? { deletedSongSubmissionIds: nextDeletedSongSubmissionIds }
      : {}),
    ...(nextPoemSubmissionIds.length > 0 ? { poemSubmissionIds: nextPoemSubmissionIds } : {}),
    ...(nextDeletedPoemSubmissionIds.length > 0
      ? { deletedPoemSubmissionIds: nextDeletedPoemSubmissionIds }
      : {}),
    ...(nextProseSubmissionIds.length > 0 ? { proseSubmissionIds: nextProseSubmissionIds } : {}),
    ...(nextDeletedProseSubmissionIds.length > 0
      ? { deletedProseSubmissionIds: nextDeletedProseSubmissionIds }
      : {}),
    ...(nextFeedbackIds.length > 0 ? { feedbackIds: nextFeedbackIds } : {}),
    ...(nextDeletedFeedbackIds.length > 0 ? { deletedFeedbackIds: nextDeletedFeedbackIds } : {}),
    ...(nextOrderCodes.length > 0 ? { orderCodes: nextOrderCodes } : {}),
    ...(nextMonobankDirty ? { monobankDirty: true } : {}),
    updatedAt: new Date().toISOString(),
  };

  if (options?.persistMeta !== false) {
    saveDatabase(db, {
      bumpCatalogRevision: false,
      flushDelayMs: options?.flushDelayMs ?? 500,
      slices: ['meta'],
    });
  }
}

export function clearFlushedPendingFirestoreSync(
  db: SiteDatabase,
  cleared: {
    slices?: readonly string[];
    donationIds?: readonly string[];
    deletedDonationIds?: readonly string[];
    songSubmissionIds?: readonly string[];
    deletedSongSubmissionIds?: readonly string[];
    poemSubmissionIds?: readonly string[];
    deletedPoemSubmissionIds?: readonly string[];
    proseSubmissionIds?: readonly string[];
    deletedProseSubmissionIds?: readonly string[];
    feedbackIds?: readonly string[];
    deletedFeedbackIds?: readonly string[];
    monobankDirty?: boolean;
    orderCodes?: readonly string[];
  }
): boolean {
  const current = db.pendingFirestoreSync;
  if (!current || typeof current !== 'object') return false;

  const removeSet = (list: unknown, toRemove?: readonly string[]): string[] => {
    const arr = Array.isArray(list)
      ? list.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [];
    if (!toRemove || toRemove.length === 0) return arr;
    const drop = new Set(toRemove);
    return arr.filter((item) => !drop.has(item));
  };

  const nextSlices = removeSet(current.slices, cleared.slices);
  const nextDonationIds = removeSet(current.donationIds, cleared.donationIds);
  const nextDeletedDonationIds = removeSet(current.deletedDonationIds, cleared.deletedDonationIds);
  const nextSongSubmissionIds = removeSet(current.songSubmissionIds, cleared.songSubmissionIds);
  const nextDeletedSongSubmissionIds = removeSet(
    current.deletedSongSubmissionIds,
    cleared.deletedSongSubmissionIds
  );
  const nextPoemSubmissionIds = removeSet(current.poemSubmissionIds, cleared.poemSubmissionIds);
  const nextDeletedPoemSubmissionIds = removeSet(
    current.deletedPoemSubmissionIds,
    cleared.deletedPoemSubmissionIds
  );
  const nextProseSubmissionIds = removeSet(current.proseSubmissionIds, cleared.proseSubmissionIds);
  const nextDeletedProseSubmissionIds = removeSet(
    current.deletedProseSubmissionIds,
    cleared.deletedProseSubmissionIds
  );
  const nextFeedbackIds = removeSet(current.feedbackIds, cleared.feedbackIds);
  const nextDeletedFeedbackIds = removeSet(current.deletedFeedbackIds, cleared.deletedFeedbackIds);
  const nextOrderCodes = removeSet(current.orderCodes, cleared.orderCodes);
  const nextMonobankDirty = cleared.monobankDirty ? false : Boolean(current.monobankDirty);

  const hasRemaining =
    nextSlices.length > 0 ||
    nextDonationIds.length > 0 ||
    nextDeletedDonationIds.length > 0 ||
    nextSongSubmissionIds.length > 0 ||
    nextDeletedSongSubmissionIds.length > 0 ||
    nextPoemSubmissionIds.length > 0 ||
    nextDeletedPoemSubmissionIds.length > 0 ||
    nextProseSubmissionIds.length > 0 ||
    nextDeletedProseSubmissionIds.length > 0 ||
    nextFeedbackIds.length > 0 ||
    nextDeletedFeedbackIds.length > 0 ||
    nextOrderCodes.length > 0 ||
    nextMonobankDirty;

  if (!hasRemaining) {
    delete db.pendingFirestoreSync;
  } else {
    db.pendingFirestoreSync = {
      ...(nextSlices.length > 0 ? { slices: nextSlices } : {}),
      ...(nextDonationIds.length > 0 ? { donationIds: nextDonationIds } : {}),
      ...(nextDeletedDonationIds.length > 0 ? { deletedDonationIds: nextDeletedDonationIds } : {}),
      ...(nextSongSubmissionIds.length > 0 ? { songSubmissionIds: nextSongSubmissionIds } : {}),
      ...(nextDeletedSongSubmissionIds.length > 0
        ? { deletedSongSubmissionIds: nextDeletedSongSubmissionIds }
        : {}),
      ...(nextPoemSubmissionIds.length > 0 ? { poemSubmissionIds: nextPoemSubmissionIds } : {}),
      ...(nextDeletedPoemSubmissionIds.length > 0
        ? { deletedPoemSubmissionIds: nextDeletedPoemSubmissionIds }
        : {}),
      ...(nextProseSubmissionIds.length > 0 ? { proseSubmissionIds: nextProseSubmissionIds } : {}),
      ...(nextDeletedProseSubmissionIds.length > 0
        ? { deletedProseSubmissionIds: nextDeletedProseSubmissionIds }
        : {}),
      ...(nextFeedbackIds.length > 0 ? { feedbackIds: nextFeedbackIds } : {}),
      ...(nextDeletedFeedbackIds.length > 0 ? { deletedFeedbackIds: nextDeletedFeedbackIds } : {}),
      ...(nextOrderCodes.length > 0 ? { orderCodes: nextOrderCodes } : {}),
      ...(nextMonobankDirty ? { monobankDirty: true } : {}),
      updatedAt: new Date().toISOString(),
    };
  }

  saveDatabase(db, {
    bumpCatalogRevision: false,
    flushDelayMs: 500,
    slices: ['meta'],
  });
  return true;
}

export function getCatalogRevision(): number {
  return catalogRevision;
}

export function bumpCatalogRevision(): number {
  catalogRevision += 1;
  return catalogRevision;
}

export function syncRuntimeSets(db: SiteDatabase): void {
  visitorIpSet = new Set(db.visitorIpHashes);
  if (Array.isArray(db.analytics?.visitRecords)) {
    for (const rec of db.analytics.visitRecords) {
      if (rec?.ipHash && rec.deviceType !== 'bot' && !visitorIpSet.has(rec.ipHash)) {
        visitorIpSet.add(rec.ipHash);
        db.visitorIpHashes.push(rec.ipHash);
      }
    }
  }
  seenAnalyticsSessionsSet = new Set(db.analytics.seenSessionIds);
}

export function ensureDataDirectories(): void {
  if (dirsEnsured) return;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  if (!fs.existsSync(EBOOKS_DIR)) {
    fs.mkdirSync(EBOOKS_DIR, { recursive: true });
  }
  if (!fs.existsSync(PROSE_PDF_DIR)) {
    fs.mkdirSync(PROSE_PDF_DIR, { recursive: true });
  }
  dirsEnsured = true;
}

let postgresHydrationPromise: Promise<SiteDatabase> | null = null;
let inFlightPostgresSavePromise: Promise<void> = Promise.resolve();
let queuedPostgresSaveRequested = false;
let pendingPostgresDirtySlices = new Set<DbSliceKey>();
let pendingPostgresDirtyOrderCodes = new Set<string>();
let pendingPostgresAllOrdersDirty = false;
const postPostgresHydrateHooks: Array<() => Promise<void>> = [];

export function registerPostPostgresHydrateHook(hook: () => Promise<void>): void {
  postPostgresHydrateHooks.push(hook);
}

export async function ensurePostgresDatabaseHydrated(): Promise<SiteDatabase> {
  if (!isPostgresActiveRuntime()) {
    return ensureDatabase();
  }
  if (cachedDb) {
    return cachedDb;
  }
  if (!postgresHydrationPromise) {
    postgresHydrationPromise = (async () => {
      ensureDataDirectories();
      const loaded = await loadOrMigrateFromLocalIfPostgresEmpty(DATA_DIR);
      cachedDb = loaded;
      syncRuntimeSets(cachedDb);
      registerDatabaseShutdownHooks();
      for (const hook of postPostgresHydrateHooks) {
        await hook();
      }
      return cachedDb;
    })().catch((err) => {
      postgresHydrationPromise = null;
      throw err;
    });
  }
  return postgresHydrationPromise;
}

export async function flushDatabaseAsync(): Promise<void> {
  flushDatabaseSync();
  await inFlightPostgresSavePromise;
}

function schedulePostgresSave(
  dbObj: SiteDatabase,
  slicesSnapshot: Set<DbSliceKey>,
  ordersSnapshot: ReadonlySet<string> | 'all'
): void {
  for (const sk of slicesSnapshot) {
    pendingPostgresDirtySlices.add(sk);
  }
  if (ordersSnapshot === 'all') {
    pendingPostgresAllOrdersDirty = true;
  } else {
    for (const code of ordersSnapshot) {
      pendingPostgresDirtyOrderCodes.add(code);
    }
  }

  if (queuedPostgresSaveRequested) return;
  queuedPostgresSaveRequested = true;

  inFlightPostgresSavePromise = inFlightPostgresSavePromise
    .then(async () => {
      while (queuedPostgresSaveRequested) {
        queuedPostgresSaveRequested = false;
        const nextSlices = new Set(pendingPostgresDirtySlices);
        const nextOrders: ReadonlySet<string> | 'all' = pendingPostgresAllOrdersDirty
          ? 'all'
          : new Set(pendingPostgresDirtyOrderCodes);
        pendingPostgresDirtySlices.clear();
        pendingPostgresDirtyOrderCodes.clear();
        pendingPostgresAllOrdersDirty = false;

        await saveSiteDatabaseToPostgres(dbObj, {
          dirtySlices: nextSlices,
          dirtyOrderCodes: nextOrders,
        });
      }
    })
    .catch((err) => {
      console.error('[PostgreSQL] Failed to flush database state:', err);
    });
}

export function flushDatabaseSync(): void {
  if (pendingFlushTimer) {
    clearTimeout(pendingFlushTimer);
    pendingFlushTimer = null;
  }
  if (pendingFlushImmediate) {
    clearImmediate(pendingFlushImmediate);
    pendingFlushImmediate = null;
  }
  pendingFlushDeadlineMs = 0;

  if (!cachedDb || !dirtyPendingWrite) {
    pendingDirtySlices.clear();
    pendingDirtyOrderCodes.clear();
    pendingAllOrdersDirty = false;
    dirtyPendingWrite = false;
    return;
  }

  const slicesSnapshot = new Set(pendingDirtySlices);
  const ordersSnapshot: ReadonlySet<string> | 'all' = pendingAllOrdersDirty
    ? 'all'
    : new Set(pendingDirtyOrderCodes);

  pendingDirtySlices.clear();
  pendingDirtyOrderCodes.clear();
  pendingAllOrdersDirty = false;
  dirtyPendingWrite = false;

  if (isPostgresActiveRuntime()) {
    schedulePostgresSave(cachedDb, slicesSnapshot, ordersSnapshot);
    return;
  }

  saveSiteDatabaseToSqlite(cachedDb, {
    dirtySlices: slicesSnapshot,
    dirtyOrderCodes: ordersSnapshot,
  });
}

export function queueDatabaseFlush(): void {
  if (!dirtyPendingWrite || pendingFlushImmediate) return;
  if (pendingFlushTimer) {
    clearTimeout(pendingFlushTimer);
    pendingFlushTimer = null;
  }
  pendingFlushDeadlineMs = Date.now();
  pendingFlushImmediate = setImmediate(() => {
    pendingFlushImmediate = null;
    flushDatabaseSync();
  });
}

export function registerDatabaseShutdownHooks(): void {
  if (shutdownHooksRegistered) return;
  shutdownHooksRegistered = true;
  const flushOnExit = () => {
    try {
      flushDatabaseSync();
    } catch {
      // Ignore flush error on process shutdown
    }
  };
  const handleTerminationSignal = () => {
    if (shutdownInProgress) return;
    shutdownInProgress = true;
    flushOnExit();
    if (isPostgresActiveRuntime()) {
      void Promise.race([
        inFlightPostgresSavePromise,
        new Promise((resolve) => setTimeout(resolve, 9000)),
      ]).finally(() => {
        process.exit(0);
      });
      return;
    }
    void Promise.race([
      Promise.allSettled([
        flushQueuedFirestoreSync(8500),
        flushDurableFirebaseSync(8500),
        flushPaymentStateFirestoreSync(8500),
        flushAnalyticsSync(8500),
      ]),
      new Promise((resolve) => setTimeout(resolve, 9000)),
    ]).then((results) => {
      if (Array.isArray(results)) {
        const failed = results.filter((result) =>
          result.status === 'rejected' || result.value === false
        ).length;
        if (failed > 0) {
          console.error(`[shutdown] ${failed} Firebase flush operation(s) did not complete successfully.`);
        }
      } else {
        console.error('[shutdown] Firebase flush timed out before all operations completed.');
      }
    }).finally(() => {
      process.exit(0);
    });
  };
  process.once('beforeExit', flushOnExit);
  process.once('SIGINT', handleTerminationSignal);
  process.once('SIGTERM', handleTerminationSignal);
}

export function ensureDatabase(): SiteDatabase {
  if (cachedDb) {
    return cachedDb;
  }
  if (isPostgresActiveRuntime()) {
    throw new Error('Database has not been hydrated yet; ensurePostgresDatabaseHydrated() must run before route handlers.');
  }
  ensureDataDirectories();
  const db = loadSiteDatabaseFromSqlite();
  cachedDb = db;
  syncRuntimeSets(cachedDb);
  registerDatabaseShutdownHooks();
  return cachedDb;
}

function scheduleDurableFirebaseSync(db: SiteDatabase): void {
  if (
    process.env.NODE_ENV !== 'production' ||
    isPostgresActiveRuntime() ||
    !isFirestorePersistenceActive() ||
    !cloudSyncState.publicHydrated ||
    !cloudSyncState.communityHydrated
  ) return;

  if (backgroundFirebaseSyncTimer) clearTimeout(backgroundFirebaseSyncTimer);
  backgroundFirebaseSyncTimer = setTimeout(() => {
    backgroundFirebaseSyncTimer = null;
    if (backgroundFirebaseSyncInProgress) {
      scheduleDurableFirebaseSync(db);
      return;
    }
    void runDurableFirebaseSync(db);
  }, backgroundFirebaseSyncRetryMs);
  backgroundFirebaseSyncTimer.unref();
}

async function runDurableFirebaseSync(db: SiteDatabase): Promise<boolean> {
  if (backgroundFirebaseSyncInProgress) return false;
  backgroundFirebaseSyncInProgress = true;
  let syncSucceeded = false;
  try {
    if (isFirestoreQuotaBlocked()) throw new Error('Firestore quota cooldown active');
    const token = await getServerFirestoreAccessToken();
    if (!token) throw new Error('Firebase access token unavailable');
    const result = await syncDatabaseToFirestoreDetailed(db, token, undefined, undefined, {
      forceRefreshCollections: true,
    });
    if (!result.ok) throw new Error(result.error || 'Firebase database sync failed');

    const pending = await syncPendingDonationsAndOrdersToFirestore(db, token);
    if (pending.flushedAny) {
      clearFlushedPendingFirestoreSync(db, {
        slices: pending.flushedSlices,
        donationIds: pending.flushedDonationIds,
        deletedDonationIds: pending.flushedDeletedDonationIds,
        songSubmissionIds: pending.flushedSongSubmissionIds,
        deletedSongSubmissionIds: pending.flushedDeletedSongSubmissionIds,
        poemSubmissionIds: pending.flushedPoemSubmissionIds,
        deletedPoemSubmissionIds: pending.flushedDeletedPoemSubmissionIds,
        proseSubmissionIds: pending.flushedProseSubmissionIds,
        deletedProseSubmissionIds: pending.flushedDeletedProseSubmissionIds,
        feedbackIds: pending.flushedFeedbackIds,
        deletedFeedbackIds: pending.flushedDeletedFeedbackIds,
        monobankDirty: pending.flushedMonobank,
        orderCodes: pending.flushedOrderCodes,
      });
    }
    if (db.pendingFirestoreSync) throw new Error('Firebase still has pending data writes');
    backgroundFirebaseSyncRetryMs = 2_000;
    syncSucceeded = true;
    return true;
  } catch (err) {
    console.error('[persistence] Background Firebase sync failed; retrying:', err);
    backgroundFirebaseSyncRetryMs = Math.min(backgroundFirebaseSyncRetryMs * 2, 60_000);
    return false;
  } finally {
    backgroundFirebaseSyncInProgress = false;
    if (!syncSucceeded || db.pendingFirestoreSync || !cloudSyncState.lastSyncOk) {
      scheduleDurableFirebaseSync(db);
    }
  }
}

export async function flushDurableFirebaseSync(timeoutMs = 8_500): Promise<boolean> {
  const db = cachedDb;
  if (!db || process.env.NODE_ENV !== 'production' || isPostgresActiveRuntime()) return true;
  if (!isFirestorePersistenceActive()) return true;
  if (!cloudSyncState.publicHydrated || !cloudSyncState.communityHydrated) return false;

  if (backgroundFirebaseSyncTimer) {
    clearTimeout(backgroundFirebaseSyncTimer);
    backgroundFirebaseSyncTimer = null;
  }

  const deadline = Date.now() + Math.max(250, timeoutMs);
  while (backgroundFirebaseSyncInProgress && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (backgroundFirebaseSyncInProgress) return false;

  const remainingMs = Math.max(0, deadline - Date.now());
  const syncPromise = runDurableFirebaseSync(db);
  let timeout: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      syncPromise,
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(false), remainingMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export function saveDatabase(
  db: SiteDatabase,
  options?: {
    bumpCatalogRevision?: boolean;
    flushDelayMs?: number;
    flushAsync?: boolean;
    slices?: DbSliceKey[];
    ordersDirty?: boolean | string[];
  }
): void {
  cachedDb = db;
  registerDatabaseShutdownHooks();
  const analyticsTrackingSave = Boolean(
    options?.slices?.includes('analytics') &&
    options.bumpCatalogRevision === false &&
    options.slices.every((slice) => slice === 'analytics' || slice === 'community') &&
    !options.ordersDirty
  );
  if (!analyticsTrackingSave) scheduleDurableFirebaseSync(db);

  const shouldBumpRevision = options?.bumpCatalogRevision !== false;
  if (shouldBumpRevision) {
    catalogRevision += 1;
  }

  const enqueueCloudSync = !isPostgresActiveRuntime();

  if (options?.slices && options.slices.length > 0) {
    for (const sk of options.slices) {
      pendingDirtySlices.add(sk);
      if (enqueueCloudSync && shouldBumpRevision && sk !== 'analytics') {
        pendingCloudSyncSlices.add(sk);
      }
      if (enqueueCloudSync && sk === 'analytics') {
        scheduleAnalyticsSync(db);
      }
    }
  } else if (!options?.ordersDirty) {
    if (enqueueCloudSync) scheduleAnalyticsSync(db);
    for (const sk of ALL_DB_SLICES) {
      pendingDirtySlices.add(sk);
    }
    if (enqueueCloudSync && shouldBumpRevision) {
      for (const ck of ALL_CLOUD_SYNC_SLICES) {
        pendingCloudSyncSlices.add(ck);
      }
    }
  }

  if (options?.ordersDirty === true) {
    pendingAllOrdersDirty = true;
  } else if (Array.isArray(options?.ordersDirty)) {
    for (const code of options.ordersDirty) {
      if (code) pendingDirtyOrderCodes.add(code);
    }
  }

  dirtyPendingWrite = true;

  if (options?.flushAsync) {
    queueDatabaseFlush();
    return;
  }

  const delayMs = Math.max(0, Math.min(10000, options?.flushDelayMs ?? 3500));

  if (delayMs === 0) {
    flushDatabaseSync();
    return;
  }

  const targetDeadlineMs = Date.now() + delayMs;
  if ((!pendingFlushTimer && !pendingFlushImmediate) || targetDeadlineMs < pendingFlushDeadlineMs) {
    if (pendingFlushTimer) {
      clearTimeout(pendingFlushTimer);
    }
    pendingFlushDeadlineMs = targetDeadlineMs;
    pendingFlushTimer = setTimeout(() => {
      pendingFlushTimer = null;
      pendingFlushDeadlineMs = 0;
      flushDatabaseSync();
    }, delayMs);
    pendingFlushTimer.unref();
  }
}

export function resolveConfinedFilePath(baseDir: string, storageKey: string): string | null {
  const safeName = path.basename(storageKey);
  if (!safeName) return null;
  const resolved = path.resolve(baseDir, safeName);
  const normalizedBase = path.resolve(baseDir);
  if (!resolved.startsWith(normalizedBase + path.sep)) {
    return null;
  }
  return resolved;
}

export function getNormalizedClientIp(req: Request): string {
  const rawIp = req.ip || req.socket?.remoteAddress || '127.0.0.1';
  return rawIp.startsWith('::ffff:') ? rawIp.slice(7) : rawIp;
}

export function getTrustedWsIp(request: http.IncomingMessage): string {
  const remote = request.socket?.remoteAddress || '127.0.0.1';
  const forwarded = request.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const hops = forwarded
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    if (hops.length > 0) {
      const candidate = hops[hops.length - 1];
      return candidate.startsWith('::ffff:') ? candidate.slice(7) : candidate;
    }
  }
  return remote.startsWith('::ffff:') ? remote.slice(7) : remote;
}

export function getClientIpHash(req: Request): string {
  return crypto.createHash('sha256').update(getNormalizedClientIp(req)).digest('hex');
}

export function checkRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  return checkPersistentRateLimit(bucketKey, maxRequests, windowMs);
}

export function createEndpointRateLimiter(
  prefix: string,
  limit: number,
  windowMs: number,
  errorMessage: string
) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: createPersistentRateLimitStore(prefix),
    keyGenerator: (req) => {
      const normalized = ipKeyGenerator(getNormalizedClientIp(req));
      return crypto.createHash('sha256').update(normalized).digest('hex');
    },
    validate: {
      keyGeneratorIpFallback: false,
    },
    handler: (_req, res) => {
      res.status(429).json({ error: errorMessage });
    },
  });
}

export function verifySameOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  const secFetchSite = req.headers['sec-fetch-site'];

  if (secFetchSite === 'cross-site') {
    return false;
  }

  const allowedHosts = new Set<string>();
  const rawHost = req.get('host');
  if (rawHost) {
    for (const h of rawHost.split(',')) {
      const clean = h.trim().toLowerCase();
      if (clean) allowedHosts.add(clean);
    }
  }

  const trustProxy =
    process.env.TRUST_PROXY === 'true' ||
    process.env.NODE_ENV === 'production' ||
    Boolean(req.app?.get?.('trust proxy'));

  if (trustProxy) {
    const rawForwarded = req.get('x-forwarded-host');
    if (rawForwarded) {
      for (const h of rawForwarded.split(',')) {
        const clean = h.trim().toLowerCase();
        if (clean) allowedHosts.add(clean);
      }
    }
  }

  if (process.env.APP_URL) {
    try {
      allowedHosts.add(new URL(process.env.APP_URL).host.toLowerCase());
    } catch {
      // Ignore
    }
  }

  if (allowedHosts.size === 0) {
    return false;
  }

  const checkHostMatch = (targetUrlStr: string): boolean => {
    try {
      const targetHost = new URL(targetUrlStr).host.toLowerCase();
      return allowedHosts.has(targetHost);
    } catch {
      return false;
    }
  };

  if (origin) {
    return checkHostMatch(origin);
  }
  if (referer) {
    return checkHostMatch(referer);
  }

  if (secFetchSite === 'same-origin' || secFetchSite === 'same-site') {
    return true;
  }

  const isReadMethod = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
  if (isReadMethod) {
    return true;
  }

  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  if (!normalized) return true;
  if (normalized.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(normalized.slice(7));
  }
  const version = net.isIP(normalized);
  if (version === 4) {
    const parts = normalized.split('.').map((p) => Number(p));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) {
      return true;
    }
    return false;
  }
  return true;
}

export async function validateExternalImageUrlForProxy(rawUrl: string): Promise<{ url: URL; pinIp: string } | null> {
  if (!rawUrl || rawUrl.length > 1000) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return null;

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return null;
  }

  let resolvedIp = '';
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) return null;
    resolvedIp = hostname;
  } else {
    try {
      const records = await dns.lookup(hostname, { all: true, verbatim: true });
      if (!records || records.length === 0) return null;
      for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) return null;
      }
      resolvedIp = records[0].address;
    } catch {
      return null;
    }
  }

  return { url: parsed, pinIp: resolvedIp };
}

export function fetchPinnedImageUrl(
  targetUrl: URL,
  pinnedIp: string,
  maxBytes = 5 * 1024 * 1024
): Promise<{ status: number; headers: Map<string, string>; buffer: Buffer } | null> {
  return new Promise((resolve) => {
    const lib = targetUrl.protocol === 'https:' ? https : http;
    const req = lib.request(
      targetUrl,
      {
        method: 'GET',
        headers: {
          Accept: 'image/jpeg,image/png,image/webp,image/gif,image/avif,*/*;q=0.8',
          'User-Agent': 'Mozilla/5.0 (compatible; LiteraryImagePalette/1.0)',
        },
        lookup: (_hostname, _options, callback) => {
          callback(null, pinnedIp, net.isIP(pinnedIp));
        },
        timeout: 7000,
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          resolve({
            status: res.statusCode,
            headers: new Map([['location', res.headers.location]]),
            buffer: Buffer.alloc(0),
          });
          res.resume();
          return;
        }
        const chunks: Buffer[] = [];
        let totalLen = 0;
        res.on('data', (chunk: Buffer) => {
          totalLen += chunk.length;
          if (totalLen > maxBytes) {
            req.destroy();
            resolve(null);
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const headersMap = new Map<string, string>();
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') headersMap.set(k.toLowerCase(), v);
          }
          resolve({ status: res.statusCode || 200, headers: headersMap, buffer: Buffer.concat(chunks) });
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.end();
  });
}

export function registerUploadRoutes(app: express.Express): void {
  ensureDataDirectories();
  app.use(
    '/uploads',
    express.static(UPLOADS_DIR, {
      maxAge: '30d',
      immutable: true,
    })
  );

  app.get('/uploads/:filename', async (req: Request, res: Response) => {
    const safeName = path.basename(req.params.filename || '');
    if (!safeName || !/^[a-z0-9._-]+$/i.test(safeName)) {
      res.status(404).end();
      return;
    }

    const localPath = path.join(UPLOADS_DIR, safeName);
    const localExists = await fs.promises
      .access(localPath, fs.constants.F_OK)
      .then(() => true)
      .catch(() => false);
    if (localExists) {
      res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
      res.sendFile(localPath);
      return;
    }

    const cachedMissingUntil = missingUploadCache.get(safeName);
    if (cachedMissingUntil && cachedMissingUntil > Date.now()) {
      res.status(404).end();
      return;
    }

    let transientError = false;
    try {
      if (isPostgresActiveRuntime()) {
        const asset = await loadMediaAssetPostgres('uploads', safeName);
        if (asset) {
          try {
            await fs.promises.writeFile(localPath, asset.buffer);
          } catch {
            // Serve directly even if local disk cache write fails
          }
          missingUploadCache.delete(safeName);
          res.setHeader('Content-Type', asset.mimeType);
          res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
          res.send(asset.buffer);
          return;
        }
      } else {
        const asset = await loadMediaAssetFromFirestore(safeName);
        if (asset) {
          try {
            await fs.promises.writeFile(localPath, asset.buffer);
          } catch {
            // Serve directly even if local disk write fails
          }
          missingUploadCache.delete(safeName);
          res.setHeader('Content-Type', asset.mimeType);
          res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
          res.send(asset.buffer);
          return;
        }
      }
    } catch (err) {
      transientError = true;
      console.warn('[Uploads] Transient media load error:', safeName, err);
    }

    if (transientError) {
      res.status(503).setHeader('Retry-After', '5').end();
      return;
    }

    missingUploadCache.set(safeName, Date.now() + 60_000);
    if (missingUploadCache.size > 500) {
      missingUploadCache.clear();
    }
    res.status(404).end();
  });
}

export async function inspectMissingMediaFiles(
  db: SiteDatabase,
  dataDir: string,
  authToken?: string
): Promise<MissingMediaFile[]> {
  const missing: MissingMediaFile[] = [];
  const ebooksDir = path.join(dataDir, 'ebooks');
  const prosePdfDir = path.join(dataDir, 'prose-pdfs');
  const paidOrders = Array.isArray(db.orders)
    ? db.orders.filter((o) => !o?.payment || o.payment.status === 'paid')
    : [];

  for (const prod of db.products || []) {
    if (prod.type !== 'ebook' || !prod.ebookStorageKey) continue;
    const safeName = path.basename(prod.ebookStorageKey);
    const localExists = safeName
      ? await fs.promises
          .access(path.join(ebooksDir, safeName), fs.constants.F_OK)
          .then(() => true)
          .catch(() => false)
      : false;
    if (localExists) continue;
    const inFirestore = safeName
      ? await hasPrivateMediaAssetInFirestore('ebook', safeName, authToken).catch(() => false)
      : false;
    if (inFirestore) continue;
    const hasPaidOrders = paidOrders.some((o) => o.items?.some((it) => it.productId === prod.id));
    missing.push({
      kind: 'ebook',
      id: prod.id,
      title: prod.title || prod.id,
      storageKey: safeName || prod.ebookStorageKey,
      hasPaidOrders,
    });
  }

  for (const work of db.prose || []) {
    if (!work.pdfStorageKey) continue;
    const safeName = path.basename(work.pdfStorageKey);
    const localExists = safeName
      ? await fs.promises
          .access(path.join(prosePdfDir, safeName), fs.constants.F_OK)
          .then(() => true)
          .catch(() => false)
      : false;
    if (localExists) continue;
    const inFirestore = safeName
      ? await hasPrivateMediaAssetInFirestore('prose_pdf', safeName, authToken).catch(() => false)
      : false;
    if (inFirestore) continue;
    const hasPaidOrders = paidOrders.some((o) =>
      o.items?.some((it) => it.proseId === work.id || it.productId === work.id)
    );
    missing.push({
      kind: 'prose_pdf',
      id: work.id,
      title: work.title || work.id,
      storageKey: safeName || work.pdfStorageKey,
      hasPaidOrders,
    });
  }

  return missing;
}

