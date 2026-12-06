import type { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import type { GcsBackupStatus, GcsMissingMediaFile } from '../src/types.ts';
import type { SiteDatabase } from './seedData.ts';
import { emitProductionAlert, reportProductionError } from './monitoring.ts';
import { mergeRemoteSqliteSnapshotIntoLocal } from './sqliteStore.ts';
import { hasPrivateMediaAssetInFirestore } from './firestoreSync.ts';

const VALID_BUCKET_RE = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;
const VALID_PREFIX_RE = /^[a-zA-Z0-9._/-]{1,128}$/;
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');
const METADATA_TOKEN_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

export type GcsMediaFolder = 'ebooks' | 'prose-pdfs' | 'uploads';

export interface RestoreSqliteResult {
  ok: boolean;
  restored: boolean;
  fatal: boolean;
  outcome: 'disabled' | 'local_exists' | 'restored' | 'not_found_404' | 'failed';
  error?: string;
}

type BackupUploadTestHook = (payload: {
  bucket: string;
  objectName: string;
  bytes: Buffer;
  reason: string;
  attempt: number;
  ifGenerationMatch: string;
}) => Promise<{ ok: boolean; status?: number; generation?: string; errorMessage?: string }>;

type BackupRestoreTestHook = (payload: {
  bucket: string;
  objectName: string;
  attempt: number;
}) => Promise<
  | { outcome: 'restored'; bytes: Buffer; generation?: string }
  | { outcome: 'not_found_404' }
  | { outcome: 'failed'; status?: number; errorMessage?: string }
>;

type MetadataLookupTestHook = (payload: {
  bucket: string;
  objectName: string;
}) => Promise<{ found: boolean; generation?: string; errorMessage?: string }>;

type MediaUploadTestHook = (payload: {
  bucket: string;
  objectName: string;
  folder: GcsMediaFolder;
  fileName: string;
  bytes: Buffer;
  contentType: string;
  ifGenerationMatch?: string;
}) => Promise<{ ok: boolean; status?: number; errorMessage?: string }>;

type MediaDownloadTestHook = (payload: {
  bucket: string;
  objectName: string;
  folder: GcsMediaFolder;
  fileName: string;
}) => Promise<{ found: boolean; bytes?: Buffer; status?: number; errorMessage?: string }>;

type MediaDeleteTestHook = (payload: {
  bucket: string;
  objectName: string;
  folder: GcsMediaFolder;
  fileName: string;
}) => Promise<{ ok: boolean; status?: number; errorMessage?: string }>;

type MediaListTestHook = (payload: {
  bucket: string;
  prefix: string;
  folder: GcsMediaFolder;
}) => Promise<string[] | null>;

let cachedToken: { token: string; expiresAtMs: number } | null = null;
let backupInFlight: Promise<boolean> | null = null;
let followUpQueued = false;
let pendingFollowUpReason = 'queued_followup';
let knownRemoteGeneration: string | null = null;
let restoreFailedLatch = false;
let sqliteRestoredFromGcs = false;

let testUploadHook: BackupUploadTestHook | null = null;
let testRestoreHook: BackupRestoreTestHook | null = null;
let testMetadataHook: MetadataLookupTestHook | null = null;
let testMediaUploadHook: MediaUploadTestHook | null = null;
let testMediaDownloadHook: MediaDownloadTestHook | null = null;
let testMediaDeleteHook: MediaDeleteTestHook | null = null;
let testMediaListHook: MediaListTestHook | null = null;
let testRetryDelaysMs: number[] | null = null;
let testProductionOverride: boolean | null = null;
let preBackupHook: (() => void) | null = null;
let postMergeHook: (() => void) | null = null;

const backupHealth: {
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastOk: boolean | null;
  lastError: string | null;
  consecutiveFailures: number;
  lastTriggerReason: string | null;
  lastConflictAt: string | null;
  conflictCount: number;
  lastConflictMessage: string | null;
} = {
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastOk: null,
  lastError: null,
  consecutiveFailures: 0,
  lastTriggerReason: null,
  lastConflictAt: null,
  conflictCount: 0,
  lastConflictMessage: null,
};

let localDbIsEmptyHook: (() => boolean) | null = null;

export function registerGcsBackupLifecycleHooks(hooks: {
  preBackup?: (() => void) | null;
  postMerge?: (() => void) | null;
  isLocalDbEmpty?: (() => boolean) | null;
}): void {
  if (hooks.preBackup !== undefined) preBackupHook = hooks.preBackup;
  if (hooks.postMerge !== undefined) postMergeHook = hooks.postMerge;
  if (hooks.isLocalDbEmpty !== undefined) localDbIsEmptyHook = hooks.isLocalDbEmpty;
}

export function isProductionRuntime(): boolean {
  if (testProductionOverride !== null) return testProductionOverride;
  if (process.env.NODE_ENV === 'production') return true;
  if (process.env.NODE_ENV === 'development' || process.env.NODE_TEST_CONTEXT) return false;
  const kService = (process.env.K_SERVICE || '').trim();
  return Boolean(kService && !kService.startsWith('ais-dev-'));
}

export function getResolvedBackupPrefix(): string {
  const defaultPrefix = isProductionRuntime() ? 'dankiv-prod' : 'dankiv-dev';
  const rawPrefix = (process.env.GCS_BACKUP_PREFIX || '').trim().replace(/^\/+|\/+$/g, '');
  return rawPrefix && VALID_PREFIX_RE.test(rawPrefix) ? rawPrefix : defaultPrefix;
}

function hasAnyTestHook(): boolean {
  return Boolean(
    testUploadHook ||
      testRestoreHook ||
      testMetadataHook ||
      testMediaUploadHook ||
      testMediaDownloadHook ||
      testMediaDeleteHook ||
      testMediaListHook
  );
}

function getBackupConfig(): { bucket: string; prefix: string; objectName: string } | null {
  if (process.env.NODE_TEST_CONTEXT && !hasAnyTestHook()) return null;
  const rawBucket = (process.env.GCS_BACKUP_BUCKET || '').trim();
  const bucket = rawBucket || (hasAnyTestHook() ? 'test-backup-bucket' : '');
  if (!bucket || !VALID_BUCKET_RE.test(bucket)) {
    return null;
  }
  const prefix = getResolvedBackupPrefix();
  return {
    bucket,
    prefix,
    objectName: `${prefix}/app.db`,
  };
}

export function isGcsBackupConfigured(): boolean {
  return getBackupConfig() !== null;
}

export function wasSqliteRestoredFromGcs(): boolean {
  return sqliteRestoredFromGcs;
}

export function getGcsBackupStatus(): GcsBackupStatus {
  const cfg = getBackupConfig();
  return {
    configured: cfg !== null,
    isProduction: isProductionRuntime(),
    bucket: cfg ? cfg.bucket : null,
    prefix: cfg ? cfg.prefix : getResolvedBackupPrefix(),
    restoreFailed: restoreFailedLatch,
    lastAttemptAt: backupHealth.lastAttemptAt,
    lastSuccessAt: backupHealth.lastSuccessAt,
    lastOk: backupHealth.lastOk,
    lastError: backupHealth.lastError,
    consecutiveFailures: backupHealth.consecutiveFailures,
    lastTriggerReason: backupHealth.lastTriggerReason,
    lastConflictAt: backupHealth.lastConflictAt,
    conflictCount: backupHealth.conflictCount,
    lastConflictMessage: backupHealth.lastConflictMessage,
  };
}

export function setGcsBackupHooksForTest(options: {
  uploadHook?: BackupUploadTestHook | null;
  restoreHook?: BackupRestoreTestHook | null;
  metadataHook?: MetadataLookupTestHook | null;
  mediaUploadHook?: MediaUploadTestHook | null;
  mediaDownloadHook?: MediaDownloadTestHook | null;
  mediaDeleteHook?: MediaDeleteTestHook | null;
  mediaListHook?: MediaListTestHook | null;
  retryDelaysMs?: number[] | null;
  productionOverride?: boolean | null;
  initialKnownGeneration?: string | null;
  resetStatus?: boolean;
}): void {
  if (options.uploadHook !== undefined) testUploadHook = options.uploadHook;
  if (options.restoreHook !== undefined) testRestoreHook = options.restoreHook;
  if (options.metadataHook !== undefined) testMetadataHook = options.metadataHook;
  if (options.mediaUploadHook !== undefined) testMediaUploadHook = options.mediaUploadHook;
  if (options.mediaDownloadHook !== undefined) testMediaDownloadHook = options.mediaDownloadHook;
  if (options.mediaDeleteHook !== undefined) testMediaDeleteHook = options.mediaDeleteHook;
  if (options.mediaListHook !== undefined) testMediaListHook = options.mediaListHook;
  if (options.retryDelaysMs !== undefined) testRetryDelaysMs = options.retryDelaysMs;
  if (options.productionOverride !== undefined) testProductionOverride = options.productionOverride;
  if (options.initialKnownGeneration !== undefined) {
    knownRemoteGeneration = options.initialKnownGeneration;
  }
  if (options.resetStatus) {
    backupHealth.lastAttemptAt = null;
    backupHealth.lastSuccessAt = null;
    backupHealth.lastOk = null;
    backupHealth.lastError = null;
    backupHealth.consecutiveFailures = 0;
    backupHealth.lastTriggerReason = null;
    backupHealth.lastConflictAt = null;
    backupHealth.conflictCount = 0;
    backupHealth.lastConflictMessage = null;
    followUpQueued = false;
    restoreFailedLatch = false;
    sqliteRestoredFromGcs = false;
    if (options.initialKnownGeneration === undefined) {
      knownRemoteGeneration = null;
    }
  }
}

export async function waitForGcsBackupsForTest(): Promise<void> {
  while (backupInFlight || followUpQueued) {
    if (backupInFlight) {
      await backupInFlight.catch(() => false);
    } else {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

async function getGcsAccessToken(retryOnFailure = false): Promise<string | null> {
  const overrideToken = (process.env.GCS_BACKUP_ACCESS_TOKEN || '').trim();
  if (overrideToken) return overrideToken;

  const now = Date.now();
  if (cachedToken && now < cachedToken.expiresAtMs) {
    return cachedToken.token;
  }

  const attempts = retryOnFailure ? 2 : 1;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(METADATA_TOKEN_URL, {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const json = (await res.json()) as { access_token?: string; expires_in?: number };
        if (json.access_token && typeof json.access_token === 'string') {
          const ttlSec = Math.max(60, Number(json.expires_in) || 300);
          cachedToken = {
            token: json.access_token,
            expiresAtMs: Date.now() + (ttlSec - 30) * 1000,
          };
          return cachedToken.token;
        }
      }
    } catch {
      // Retry if allowed
    }
    if (i < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  return null;
}

async function fetchRemoteObjectGeneration(cfg: {
  bucket: string;
  objectName: string;
}): Promise<{ ok: true; found: boolean; generation?: string } | { ok: false; error: string }> {
  if (testMetadataHook) {
    const res = await testMetadataHook({ bucket: cfg.bucket, objectName: cfg.objectName });
    if (res.errorMessage) {
      return { ok: false, error: res.errorMessage };
    }
    return { ok: true, found: res.found, generation: res.generation };
  }
  // In pure upload-hook tests without metadataHook or restoreHook, default initial generation to '0'
  if (process.env.NODE_TEST_CONTEXT && testUploadHook && !testRestoreHook) {
    return { ok: true, found: false, generation: '0' };
  }

  const token = await getGcsAccessToken(true);
  if (!token) {
    return { ok: false, error: 'Не вдалося отримати токен доступу GCS для перевірки покоління' };
  }

  const metaUrl = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o/${encodeURIComponent(cfg.objectName)}?fields=generation`;
  try {
    const res = await fetch(metaUrl, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 404) {
      return { ok: true, found: false, generation: '0' };
    }
    if (!res.ok) {
      return { ok: false, error: `GCS metadata HTTP ${res.status}` };
    }
    const json = (await res.json()) as { generation?: string | number };
    const gen = json.generation !== undefined && json.generation !== null ? String(json.generation) : '';
    if (!gen) {
      return { ok: false, error: 'GCS metadata missing generation' };
    }
    return { ok: true, found: true, generation: gen };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'GCS metadata lookup failed' };
  }
}

async function downloadSqliteRestoreAttempt(cfg: {
  bucket: string;
  objectName: string;
}, attempt: number): Promise<
  | { outcome: 'restored'; bytes: Buffer; generation?: string }
  | { outcome: 'not_found_404' }
  | { outcome: 'failed'; error: string }
> {
  if (testRestoreHook) {
    const res = await testRestoreHook({
      bucket: cfg.bucket,
      objectName: cfg.objectName,
      attempt,
    });
    if (res.outcome === 'not_found_404') return { outcome: 'not_found_404' };
    if (res.outcome === 'failed') {
      return { outcome: 'failed', error: res.errorMessage || `HTTP ${res.status || 500}` };
    }
    if (res.bytes.length < 100 || !res.bytes.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC)) {
      return { outcome: 'failed', error: 'Недійсний заголовок SQLite у резервній копії GCS' };
    }
    return { outcome: 'restored', bytes: res.bytes, generation: res.generation };
  }

  const token = await getGcsAccessToken(true);
  if (!token) {
    return { outcome: 'failed', error: 'Не вдалося отримати токен доступу GCS під час відновлення' };
  }

  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o/${encodeURIComponent(cfg.objectName)}?alt=media`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 404) {
      return { outcome: 'not_found_404' };
    }
    if (!res.ok) {
      return { outcome: 'failed', error: `GCS restore HTTP ${res.status}` };
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 100 || !buf.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC)) {
      return { outcome: 'failed', error: 'Недійсний заголовок SQLite у резервній копії GCS' };
    }

    let generation = res.headers.get('x-goog-generation')?.trim() || undefined;
    if (!generation) {
      const meta = await fetchRemoteObjectGeneration(cfg);
      if (meta.ok && meta.found && meta.generation) {
        generation = meta.generation;
      }
    }
    return { outcome: 'restored', bytes: buf, generation };
  } catch (err) {
    return { outcome: 'failed', error: err instanceof Error ? err.message : 'GCS restore error' };
  }
}

export async function restoreSqliteFromGcsIfNeeded(dataDir: string): Promise<RestoreSqliteResult> {
  const cfg = getBackupConfig();
  if (!cfg) {
    sqliteRestoredFromGcs = false;
    return { ok: true, restored: false, fatal: false, outcome: 'disabled' };
  }

  const dbPath = path.join(dataDir, 'app.db');
  try {
    if (fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0) {
      const meta = await fetchRemoteObjectGeneration(cfg);
      if (meta.ok) {
        knownRemoteGeneration = meta.found ? (meta.generation ?? null) : '0';
      }
      restoreFailedLatch = false;
      sqliteRestoredFromGcs = false;
      return { ok: true, restored: false, fatal: false, outcome: 'local_exists' };
    }
  } catch {
    // Continue to restore attempt
  }

  const retryDelays = testRetryDelaysMs ?? [500, 1500];
  const maxAttempts = 3;
  let lastError = 'GCS restore failed';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const attemptResult = await downloadSqliteRestoreAttempt(cfg, attempt);
    if (attemptResult.outcome === 'not_found_404') {
      knownRemoteGeneration = '0';
      restoreFailedLatch = false;
      sqliteRestoredFromGcs = false;
      return { ok: true, restored: false, fatal: false, outcome: 'not_found_404' };
    }

    if (attemptResult.outcome === 'restored') {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmpPath = path.join(dataDir, `.app.db.restore-${process.pid}-${Date.now()}.tmp`);
      fs.writeFileSync(tmpPath, attemptResult.bytes);
      fs.renameSync(tmpPath, dbPath);
      knownRemoteGeneration = attemptResult.generation ?? null;
      restoreFailedLatch = false;
      sqliteRestoredFromGcs = true;
      backupHealth.lastOk = true;
      backupHealth.lastError = null;
      backupHealth.lastSuccessAt = new Date().toISOString();
      console.log(`[GCSBackup] Restored SQLite database from gs://${cfg.bucket}/${cfg.objectName}`);
      return { ok: true, restored: true, fatal: false, outcome: 'restored' };
    }

    lastError = attemptResult.error;
    if (attempt < maxAttempts) {
      const delayMs = retryDelays[Math.min(attempt - 1, retryDelays.length - 1)] ?? 500;
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  restoreFailedLatch = true;
  backupHealth.lastOk = false;
  backupHealth.lastError = lastError;
  emitProductionAlert({
    alertType: 'SQLITE_RESTORE_FAILED',
    severity: 'CRITICAL',
    message: `GCS SQLite restore failed; writes locked to protect backup (${lastError})`,
    context: {
      bucket: cfg.bucket,
      objectName: cfg.objectName,
      prefix: cfg.prefix,
      isProduction: isProductionRuntime(),
    },
  });
  reportProductionError('GCS SQLite restore failed', new Error(lastError), {
    bucket: cfg.bucket,
    objectName: cfg.objectName,
  });

  const fatal = isProductionRuntime();
  return {
    ok: false,
    restored: false,
    fatal,
    outcome: 'failed',
    error: lastError,
  };
}

async function performSingleUploadAttempt(
  sqliteDb: DatabaseSync,
  dataDir: string,
  cfg: { bucket: string; prefix: string; objectName: string },
  reason: string,
  attempt: number,
  timeoutMs: number
): Promise<{
  ok: boolean;
  conflict412?: boolean;
  nonRetryable?: boolean;
  error?: unknown;
  message: string;
}> {
  const snapPath = path.join(
    dataDir,
    `.app.db.snap-${process.pid}-${Date.now()}-${attempt}.tmp`
  );
  try {
    // Never replace an existing remote snapshot with an empty local database
    // (e.g. fresh disk + failed Firestore hydration): that would destroy the only good copy.
    if (localDbIsEmptyHook && localDbIsEmptyHook() && knownRemoteGeneration !== '0') {
      const message = 'Skipped GCS upload: local database is empty but a remote snapshot exists';
      emitProductionAlert({
        alertType: 'SQLITE_EMPTY_UPLOAD_BLOCKED',
        severity: 'CRITICAL',
        message,
        context: { bucket: cfg.bucket, objectName: cfg.objectName, reason },
      });
      return { ok: false, nonRetryable: true, error: new Error(message), message };
    }
    if (knownRemoteGeneration === null) {
      const meta = await fetchRemoteObjectGeneration(cfg);
      if (!meta.ok) {
        return {
          ok: false,
          error: new Error(meta.error),
          message: meta.error,
        };
      }
      knownRemoteGeneration = meta.found ? (meta.generation ?? null) : '0';
      if (!knownRemoteGeneration) {
        return {
          ok: false,
          error: new Error('GCS_GENERATION_UNKNOWN'),
          message: 'Не вдалося визначити покоління резервної копії у GCS',
        };
      }
    }

    const expectedGeneration = knownRemoteGeneration;
    fs.mkdirSync(dataDir, { recursive: true });
    const escapedSnapPath = snapPath.replace(/'/g, "''");
    sqliteDb.exec(`VACUUM INTO '${escapedSnapPath}';`);
    const bytes = fs.readFileSync(snapPath);

    if (testUploadHook) {
      const hookRes = await testUploadHook({
        bucket: cfg.bucket,
        objectName: cfg.objectName,
        bytes,
        reason,
        attempt,
        ifGenerationMatch: expectedGeneration,
      });
      if (!hookRes.ok) {
        if (hookRes.status === 412) {
          return {
            ok: false,
            conflict412: true,
            error: new Error('GCS_GENERATION_CONFLICT_412'),
            message:
              'У GCS з’явилась новіша копія іншого контейнера (HTTP 412) — виконується безпечне злиття даних',
          };
        }
        const msg = hookRes.errorMessage || `HTTP ${hookRes.status || 500}`;
        return { ok: false, error: new Error(msg), message: msg };
      }
      knownRemoteGeneration = hookRes.generation || String(Number(expectedGeneration || '0') + 1);
      return { ok: true, message: 'OK' };
    }

    const token = await getGcsAccessToken();
    if (!token) {
      return {
        ok: false,
        error: new Error('GCS_ACCESS_TOKEN_UNAVAILABLE'),
        message: 'Відсутній токен доступу сервісного акаунта до GCS',
      };
    }

    const uploadUrl = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o?uploadType=media&name=${encodeURIComponent(cfg.objectName)}&ifGenerationMatch=${encodeURIComponent(expectedGeneration)}`;
    const res = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/x-sqlite3',
      },
      body: bytes,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 412) {
      return {
        ok: false,
        conflict412: true,
        error: new Error('GCS_GENERATION_CONFLICT_412'),
        message:
          'У GCS з’явилась новіша копія іншого контейнера (HTTP 412) — виконується безпечне злиття даних',
      };
    }
    if (!res.ok) {
      const msg = `HTTP ${res.status}`;
      return { ok: false, error: new Error(msg), message: `Помилка GCS (${msg})` };
    }
    try {
      const json = (await res.json()) as { generation?: string | number };
      if (json.generation !== undefined && json.generation !== null) {
        knownRemoteGeneration = String(json.generation);
      }
    } catch {
      // Keep current generation if response body parsing fails
    }
    return { ok: true, message: 'OK' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: err, message: msg || 'Помилка запису в GCS' };
  } finally {
    try {
      if (fs.existsSync(snapPath)) fs.unlinkSync(snapPath);
    } catch {
      // Ignore cleanup failure
    }
  }
}

async function reconcileRemoteConflict412(
  sqliteDb: DatabaseSync,
  dataDir: string,
  cfg: { bucket: string; prefix: string; objectName: string },
  reason: string,
  conflictAttempt: number
): Promise<{ resolved: true } | { resolved: false; error: string }> {
  const remoteResult = await downloadSqliteRestoreAttempt(cfg, conflictAttempt);
  if (remoteResult.outcome === 'not_found_404') {
    knownRemoteGeneration = '0';
    return { resolved: true };
  }

  if (remoteResult.outcome === 'restored') {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpMergePath = path.join(
      dataDir,
      `.app.db.conflict-${process.pid}-${Date.now()}-${conflictAttempt}.tmp`
    );
    try {
      fs.writeFileSync(tmpMergePath, remoteResult.bytes);
      const mergeSummary = mergeRemoteSqliteSnapshotIntoLocal(tmpMergePath, sqliteDb);

      let nextGeneration = remoteResult.generation;
      if (!nextGeneration) {
        const meta = await fetchRemoteObjectGeneration(cfg);
        if (meta.ok) {
          nextGeneration = meta.found ? meta.generation : '0';
        }
      }
      knownRemoteGeneration = nextGeneration || null;

      try {
        postMergeHook?.();
      } catch (hookErr) {
        reportProductionError('GCS post-merge RAM sync failed', hookErr, {
          bucket: cfg.bucket,
          objectName: cfg.objectName,
        });
      }

      backupHealth.conflictCount += 1;
      backupHealth.lastConflictAt = new Date().toISOString();
      const mergedOrdersNote =
        mergeSummary.mergedRemoteOnlyOrders > 0
          ? ` (+${mergeSummary.mergedRemoteOnlyOrders} замовлень із попередньої копії)`
          : '';
      const warningMessage = `Під час передеплою виявлено конкурентний запис у GCS (HTTP 412): дані безпечно об’єднано${mergedOrdersNote}, запис передано новому контейнеру.`;
      backupHealth.lastConflictMessage = warningMessage;

      emitProductionAlert({
        alertType: 'SQLITE_BACKUP_CONFLICT_412_MERGED',
        severity: 'WARNING',
        message: warningMessage,
        context: {
          bucket: cfg.bucket,
          objectName: cfg.objectName,
          reason,
          newGeneration: knownRemoteGeneration,
          conflictCount: backupHealth.conflictCount,
          mergedRemoteOrders: mergeSummary.mergedRemoteOnlyOrders,
          mergedInvoices: mergeSummary.mergedInvoicesCount,
          mergedJarIntents: mergeSummary.mergedJarIntentsCount,
        },
      });

      return { resolved: true };
    } catch (err) {
      knownRemoteGeneration = null;
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        resolved: false,
        error: `Не вдалося об’єднати копії після HTTP 412: ${errMsg}`,
      };
    } finally {
      try {
        if (fs.existsSync(tmpMergePath)) fs.unlinkSync(tmpMergePath);
      } catch {
        // Ignore temp cleanup failure
      }
    }
  }

  // Fallback: refresh generation from metadata (or reset to null so next run re-fetches)
  const meta = await fetchRemoteObjectGeneration(cfg);
  if (meta.ok) {
    knownRemoteGeneration = meta.found ? (meta.generation ?? null) : '0';
  } else {
    knownRemoteGeneration = null;
  }
  return {
    resolved: false,
    error: `HTTP 412: не вдалося завантажити копію з GCS для злиття (${remoteResult.error})`,
  };
}

export async function backupSqliteToGcs(
  sqliteDb: DatabaseSync,
  dataDir: string,
  options?: {
    reason?: string;
    maxRetries?: number;
    timeoutMs?: number;
  }
): Promise<boolean> {
  const cfg = getBackupConfig();
  if (!cfg) return false;

  if (restoreFailedLatch) {
    backupHealth.lastOk = false;
    backupHealth.lastAttemptAt = new Date().toISOString();
    backupHealth.lastTriggerReason = options?.reason || 'blocked_after_restore_failure';
    backupHealth.lastError =
      backupHealth.lastError ||
      'Запис заблоковано після збою відновлення, щоб не перезаписати резервну копію в GCS';
    return false;
  }

  const reason = options?.reason || 'periodic';
  const maxRetries = Math.max(0, Math.min(3, options?.maxRetries ?? 0));
  const timeoutMs = Math.max(2000, Math.min(30000, options?.timeoutMs ?? 12000));

  if (backupInFlight) {
    if (reason !== 'periodic') {
      followUpQueued = true;
      pendingFollowUpReason = reason;
    }
    return backupInFlight;
  }

  backupInFlight = (async () => {
    let currentReason = reason;
    let currentRetries = maxRetries;
    let finalSuccess = false;

    do {
      followUpQueued = false;
      if (restoreFailedLatch) {
        finalSuccess = false;
        break;
      }

      try {
        preBackupHook?.();
      } catch {
        // Continue with current SQLite state
      }

      backupHealth.lastAttemptAt = new Date().toISOString();
      backupHealth.lastTriggerReason = currentReason;

      const retryDelays = testRetryDelaysMs ?? [400, 1200, 2500];
      const MAX_CONFLICT_RESOLUTIONS = 2;
      let attemptSuccess = false;
      let lastFailure: { error?: unknown; message: string } | null = null;
      let normalAttempt = 1;
      let conflictResolutionsUsed = 0;

      while (normalAttempt <= currentRetries + 1) {
        const res = await performSingleUploadAttempt(
          sqliteDb,
          dataDir,
          cfg,
          currentReason,
          normalAttempt + conflictResolutionsUsed,
          timeoutMs
        );
        if (res.ok) {
          attemptSuccess = true;
          break;
        }

        if (res.conflict412) {
          if (conflictResolutionsUsed < MAX_CONFLICT_RESOLUTIONS) {
            conflictResolutionsUsed += 1;
            const reconcile = await reconcileRemoteConflict412(
              sqliteDb,
              dataDir,
              cfg,
              currentReason,
              conflictResolutionsUsed
            );
            if (reconcile.resolved) {
              continue;
            }
            lastFailure = { error: res.error, message: reconcile.error };
            break;
          }
          knownRemoteGeneration = null;
          lastFailure = {
            error: res.error,
            message:
              'Тривалий конфлікт поколінь GCS (HTTP 412) під час передеплою — наступний бекап повторно синхронізує стан',
          };
          break;
        }

        lastFailure = { error: res.error, message: res.message };
        if (res.nonRetryable) {
          break;
        }
        if (normalAttempt <= currentRetries) {
          const delayMs = retryDelays[Math.min(normalAttempt - 1, retryDelays.length - 1)] ?? 500;
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
        }
        normalAttempt += 1;
      }

      if (attemptSuccess) {
        backupHealth.lastSuccessAt = new Date().toISOString();
        backupHealth.lastOk = true;
        backupHealth.lastError = null;
        backupHealth.consecutiveFailures = 0;
        finalSuccess = true;
      } else {
        backupHealth.lastOk = false;
        backupHealth.lastError = lastFailure?.message || 'GCS backup failed';
        backupHealth.consecutiveFailures += 1;
        finalSuccess = false;
        emitProductionAlert({
          alertType: 'SQLITE_SAVE_FAILED',
          severity: 'ERROR',
          message: `GCS SQLite backup failed (${currentReason})`,
          error: lastFailure?.error,
          context: {
            bucket: cfg.bucket,
            objectName: cfg.objectName,
            reason: currentReason,
            consecutiveFailures: backupHealth.consecutiveFailures,
          },
        });
        reportProductionError('GCS SQLite backup failed', lastFailure?.error, {
          bucket: cfg.bucket,
          objectName: cfg.objectName,
          reason: currentReason,
        });
      }

      if (followUpQueued) {
        currentReason = pendingFollowUpReason || 'queued_followup';
        currentRetries = Math.max(currentRetries, 2);
      }
    } while (followUpQueued);

    return finalSuccess;
  })().finally(() => {
    backupInFlight = null;
  });

  return backupInFlight;
}

function sanitizeMediaSafeName(fileName: string): string | null {
  const safe = path.basename(fileName || '').trim();
  if (!safe || safe === '.' || safe === '..' || safe.includes('/') || safe.includes('\\')) {
    return null;
  }
  return safe;
}

export async function uploadMediaFileToGcs(
  folder: GcsMediaFolder,
  fileName: string,
  bytes: Buffer,
  contentType = 'application/octet-stream',
  options?: { ifGenerationMatch?: string }
): Promise<boolean> {
  const cfg = getBackupConfig();
  if (!cfg) return false;
  const safeName = sanitizeMediaSafeName(fileName);
  if (!safeName) return false;
  const objectName = `${cfg.prefix}/${folder}/${safeName}`;

  const retryDelays = testRetryDelaysMs ?? [300, 900];
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (testMediaUploadHook) {
      const hookRes = await testMediaUploadHook({
        bucket: cfg.bucket,
        objectName,
        folder,
        fileName: safeName,
        bytes,
        contentType,
        ...(options?.ifGenerationMatch ? { ifGenerationMatch: options.ifGenerationMatch } : {}),
      });
      if (hookRes.ok || hookRes.status === 412) {
        return true;
      }
      if (attempt < 2) {
        const delayMs = retryDelays[attempt - 1] ?? 300;
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      return false;
    }

    const token = await getGcsAccessToken();
    if (!token) return false;

    const genQuery =
      options?.ifGenerationMatch !== undefined
        ? `&ifGenerationMatch=${encodeURIComponent(options.ifGenerationMatch)}`
        : '';
    const uploadUrl = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o?uploadType=media&name=${encodeURIComponent(objectName)}${genQuery}`;
    try {
      const res = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': contentType,
        },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok || res.status === 412) {
        return true;
      }
    } catch {
      // Retry on transient network failure
    }
    if (attempt < 2) {
      const delayMs = retryDelays[attempt - 1] ?? 300;
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  reportProductionError('GCS media upload failed', new Error(`Failed uploading ${objectName}`), {
    bucket: cfg.bucket,
    objectName,
    folder,
  });
  return false;
}

export async function downloadMediaFileFromGcs(
  folder: GcsMediaFolder,
  fileName: string,
  targetDir: string
): Promise<boolean> {
  const safeName = sanitizeMediaSafeName(fileName);
  if (!safeName) return false;
  const resolvedDir = path.resolve(targetDir);
  const targetPath = path.resolve(resolvedDir, safeName);
  if (!targetPath.startsWith(resolvedDir + path.sep)) return false;

  try {
    const stat = await fs.promises.stat(targetPath);
    if (stat.isFile() && stat.size > 0) return true;
  } catch {
    // Missing locally — continue to GCS
  }

  const cfg = getBackupConfig();
  if (!cfg) return false;
  const objectName = `${cfg.prefix}/${folder}/${safeName}`;

  let fileBytes: Buffer | null = null;
  if (testMediaDownloadHook) {
    const res = await testMediaDownloadHook({
      bucket: cfg.bucket,
      objectName,
      folder,
      fileName: safeName,
    });
    if (!res.found || !res.bytes || res.bytes.length === 0) {
      return false;
    }
    fileBytes = res.bytes;
  } else {
    const token = await getGcsAccessToken();
    if (!token) return false;
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o/${encodeURIComponent(objectName)}?alt=media`;
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      });
      if (res.status === 404 || !res.ok) {
        return false;
      }
      fileBytes = Buffer.from(await res.arrayBuffer());
      if (fileBytes.length === 0) return false;
    } catch {
      return false;
    }
  }

  await fs.promises.mkdir(resolvedDir, { recursive: true });
  const tmpPath = path.join(resolvedDir, `.${safeName}.restore-${process.pid}-${Date.now()}.tmp`);
  await fs.promises.writeFile(tmpPath, fileBytes);
  await fs.promises.rename(tmpPath, targetPath);
  return true;
}

export async function deleteMediaFileFromGcs(
  folder: GcsMediaFolder,
  fileName: string
): Promise<boolean> {
  const cfg = getBackupConfig();
  if (!cfg) return true;
  const safeName = sanitizeMediaSafeName(fileName);
  if (!safeName) return false;
  const objectName = `${cfg.prefix}/${folder}/${safeName}`;

  if (testMediaDeleteHook) {
    const res = await testMediaDeleteHook({
      bucket: cfg.bucket,
      objectName,
      folder,
      fileName: safeName,
    });
    return res.ok || res.status === 404;
  }

  const token = await getGcsAccessToken();
  if (!token) return false;
  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o/${encodeURIComponent(objectName)}`;
  try {
    const res = await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok || res.status === 204 || res.status === 404) {
      return true;
    }
    reportProductionError('GCS media delete HTTP error', new Error(`HTTP ${res.status}`), {
      bucket: cfg.bucket,
      objectName,
    });
    return false;
  } catch (err) {
    reportProductionError('GCS media delete failed', err, {
      bucket: cfg.bucket,
      objectName,
    });
    return false;
  }
}

export async function listGcsMediaFiles(folder: GcsMediaFolder): Promise<Set<string> | null> {
  const cfg = getBackupConfig();
  if (!cfg) return null;

  if (testMediaListHook) {
    const list = await testMediaListHook({
      bucket: cfg.bucket,
      prefix: cfg.prefix,
      folder,
    });
    return list ? new Set(list.map((n) => path.basename(n))) : null;
  }

  const token = await getGcsAccessToken();
  if (!token) return null;

  const folderPrefix = `${cfg.prefix}/${folder}/`;
  const names = new Set<string>();
  let pageToken = '';

  try {
    do {
      const qs = new URLSearchParams({
        prefix: folderPrefix,
        fields: 'nextPageToken,items(name)',
        maxResults: '500',
      });
      if (pageToken) qs.set('pageToken', pageToken);
      const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o?${qs.toString()}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        nextPageToken?: string;
        items?: Array<{ name?: string }>;
      };
      for (const item of json.items || []) {
        if (typeof item.name === 'string' && item.name.startsWith(folderPrefix)) {
          const rel = item.name.slice(folderPrefix.length);
          if (rel && !rel.includes('/')) {
            names.add(rel);
          }
        }
      }
      pageToken = typeof json.nextPageToken === 'string' ? json.nextPageToken : '';
    } while (pageToken);

    return names;
  } catch {
    return null;
  }
}

function guessMediaMime(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.epub') return 'application/epub+zip';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.txt') return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      await worker(items[idx]);
    }
  });
  await Promise.all(runners);
}

export async function syncAndRestoreMediaDirectoriesWithGcs(
  dataDir: string,
  options?: { folders?: GcsMediaFolder[] }
): Promise<{ restoredCount: number; migratedCount: number; errors: string[] }> {
  const cfg = getBackupConfig();
  if (!cfg) {
    return { restoredCount: 0, migratedCount: 0, errors: [] };
  }

  const folders: GcsMediaFolder[] = options?.folders ?? ['ebooks', 'prose-pdfs', 'uploads'];
  let restoredCount = 0;
  let migratedCount = 0;
  const errors: string[] = [];

  for (const folder of folders) {
    const dirPath = path.join(dataDir, folder);
    await fs.promises.mkdir(dirPath, { recursive: true });
    const remoteFiles = await listGcsMediaFiles(folder);
    if (!remoteFiles) {
      errors.push(`Не вдалося отримати список файлів GCS для ${folder}`);
      continue;
    }

    const toRestore: string[] = [];
    for (const remoteName of remoteFiles) {
      const safe = sanitizeMediaSafeName(remoteName);
      if (!safe) continue;
      const localPath = path.join(dirPath, safe);
      const exists = await fs.promises
        .stat(localPath)
        .then((s) => s.isFile() && s.size > 0)
        .catch(() => false);
      if (!exists) {
        toRestore.push(safe);
      }
    }

    await runWithConcurrency(toRestore, 4, async (name) => {
      try {
        const ok = await downloadMediaFileFromGcs(folder, name, dirPath);
        if (ok) restoredCount += 1;
      } catch {
        errors.push(`Помилка відновлення ${folder}/${name}`);
      }
    });

    const localEntries = await fs.promises.readdir(dirPath, { withFileTypes: true }).catch(() => []);
    const toMigrate: string[] = [];
    for (const entry of localEntries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      if (!remoteFiles.has(entry.name)) {
        toMigrate.push(entry.name);
      }
    }

    await runWithConcurrency(toMigrate, 4, async (name) => {
      try {
        const filePath = path.join(dirPath, name);
        const buf = await fs.promises.readFile(filePath);
        if (buf.length === 0) return;
        const ok = await uploadMediaFileToGcs(folder, name, buf, guessMediaMime(name), {
          ifGenerationMatch: '0',
        });
        if (ok) migratedCount += 1;
      } catch {
        errors.push(`Помилка міграції ${folder}/${name}`);
      }
    });
  }

  return { restoredCount, migratedCount, errors };
}

export async function inspectMissingMediaFiles(
  db: Pick<SiteDatabase, 'products' | 'prose' | 'orders'>,
  dataDir: string,
  authToken?: string
): Promise<GcsMissingMediaFile[]> {
  const ebooksDir = path.join(dataDir, 'ebooks');
  const prosePdfDir = path.join(dataDir, 'prose-pdfs');
  const paidProductIds = new Set<string>();
  const paidProseIds = new Set<string>();

  for (const order of db.orders) {
    if (order.payment?.status !== 'paid' || !Array.isArray(order.items)) continue;
    for (const item of order.items) {
      if (item.productId) paidProductIds.add(item.productId);
      if (item.proseId) paidProseIds.add(item.proseId);
    }
  }

  const missing: GcsMissingMediaFile[] = [];

  for (const prod of db.products) {
    if (prod.type !== 'ebook') continue;
    const hasPaidOrders = paidProductIds.has(prod.id);
    if (prod.ebookStorageKey) {
      const safeName = sanitizeMediaSafeName(prod.ebookStorageKey);
      if (!safeName) {
        missing.push({
          kind: 'ebook',
          id: prod.id,
          title: prod.title,
          storageKey: prod.ebookStorageKey,
          hasPaidOrders,
        });
        continue;
      }
      const onDisk = await fs.promises
        .stat(path.join(ebooksDir, safeName))
        .then((s) => s.isFile() && s.size > 0)
        .catch(() => false);
      if (!onDisk) {
        const restored = await downloadMediaFileFromGcs('ebooks', safeName, ebooksDir);
        const inFirestore = !restored && (await hasPrivateMediaAssetInFirestore('ebook', safeName, authToken));
        if (!restored && !inFirestore) {
          missing.push({
            kind: 'ebook',
            id: prod.id,
            title: prod.title,
            storageKey: safeName,
            hasPaidOrders,
          });
        }
      }
    } else if (!prod.ebookFullText?.trim() && (prod.ebookFileName || hasPaidOrders)) {
      missing.push({
        kind: 'ebook',
        id: prod.id,
        title: prod.title,
        storageKey: prod.ebookFileName || '(файл не завантажено)',
        hasPaidOrders,
      });
    }
  }

  for (const work of db.prose) {
    if (!work.pdfStorageKey) continue;
    const safeName = sanitizeMediaSafeName(work.pdfStorageKey);
    const hasPaidOrders = paidProseIds.has(work.id) || paidProductIds.has(work.id);
    if (!safeName) {
      missing.push({
        kind: 'prose_pdf',
        id: work.id,
        title: work.title,
        storageKey: work.pdfStorageKey,
        hasPaidOrders,
      });
      continue;
    }
    const onDisk = await fs.promises
      .stat(path.join(prosePdfDir, safeName))
      .then((s) => s.isFile() && s.size > 0)
      .catch(() => false);
    if (!onDisk) {
      const restored = await downloadMediaFileFromGcs('prose-pdfs', safeName, prosePdfDir);
      const inFirestore = !restored && (await hasPrivateMediaAssetInFirestore('prose_pdf', safeName, authToken));
      if (!restored && !inFirestore) {
        missing.push({
          kind: 'prose_pdf',
          id: work.id,
          title: work.title,
          storageKey: safeName,
          hasPaidOrders,
        });
      }
    }
  }

  return missing;
}
