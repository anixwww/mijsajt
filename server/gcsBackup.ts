import type { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import { reportProductionError } from './monitoring.ts';

const VALID_BUCKET_RE = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;
const VALID_PREFIX_RE = /^[a-zA-Z0-9._/-]{1,128}$/;
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');
const METADATA_TOKEN_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

let cachedToken: { token: string; expiresAtMs: number } | null = null;
let backupInFlight: Promise<boolean> | null = null;

function getBackupConfig(): { bucket: string; objectName: string } | null {
  if (process.env.NODE_TEST_CONTEXT) return null;
  const bucket = (process.env.GCS_BACKUP_BUCKET || '').trim();
  if (!bucket || !VALID_BUCKET_RE.test(bucket)) {
    return null;
  }
  const rawPrefix = (process.env.GCS_BACKUP_PREFIX || 'dankiv-writer-site')
    .trim()
    .replace(/^\/+|\/+$/g, '');
  const prefix = rawPrefix && VALID_PREFIX_RE.test(rawPrefix) ? rawPrefix : 'dankiv-writer-site';
  return {
    bucket,
    objectName: `${prefix}/app.db`,
  };
}

export function isGcsBackupConfigured(): boolean {
  return getBackupConfig() !== null;
}

async function getGcsAccessToken(): Promise<string | null> {
  const overrideToken = (process.env.GCS_BACKUP_ACCESS_TOKEN || '').trim();
  if (overrideToken) return overrideToken;

  const now = Date.now();
  if (cachedToken && now < cachedToken.expiresAtMs) {
    return cachedToken.token;
  }

  try {
    const res = await fetch(METADATA_TOKEN_URL, {
      headers: { 'Metadata-Flavor': 'Google' },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token || typeof json.access_token !== 'string') return null;
    const ttlSec = Math.max(60, Number(json.expires_in) || 300);
    cachedToken = {
      token: json.access_token,
      expiresAtMs: now + (ttlSec - 30) * 1000,
    };
    return cachedToken.token;
  } catch {
    return null;
  }
}

export async function restoreSqliteFromGcsIfNeeded(dataDir: string): Promise<boolean> {
  const cfg = getBackupConfig();
  if (!cfg) return false;

  const dbPath = path.join(dataDir, 'app.db');
  try {
    if (fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0) {
      return false;
    }
  } catch {
    // Continue to restore attempt
  }

  const token = await getGcsAccessToken();
  if (!token) return false;

  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o/${encodeURIComponent(cfg.objectName)}?alt=media`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404) {
      return false;
    }
    if (!res.ok) {
      reportProductionError('GCS SQLite restore HTTP failure', new Error(`HTTP ${res.status}`), {
        bucket: cfg.bucket,
        objectName: cfg.objectName,
      });
      return false;
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 100 || !buf.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC)) {
      reportProductionError(
        'GCS SQLite restore rejected invalid database header',
        new Error('INVALID_SQLITE_MAGIC'),
        { bucket: cfg.bucket, objectName: cfg.objectName }
      );
      return false;
    }

    fs.mkdirSync(dataDir, { recursive: true });
    const tmpPath = path.join(dataDir, `.app.db.restore-${process.pid}-${Date.now()}.tmp`);
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, dbPath);
    console.log(`[GCSBackup] Restored SQLite database from gs://${cfg.bucket}/${cfg.objectName}`);
    return true;
  } catch (err) {
    reportProductionError('GCS SQLite restore failed', err, {
      bucket: cfg.bucket,
      objectName: cfg.objectName,
    });
    return false;
  }
}

export async function backupSqliteToGcs(
  sqliteDb: DatabaseSync,
  dataDir: string
): Promise<boolean> {
  const cfg = getBackupConfig();
  if (!cfg) return false;

  if (backupInFlight) {
    return backupInFlight;
  }

  backupInFlight = (async () => {
    const snapPath = path.join(dataDir, `.app.db.snap-${process.pid}-${Date.now()}.tmp`);
    try {
      const token = await getGcsAccessToken();
      if (!token) return false;

      fs.mkdirSync(dataDir, { recursive: true });
      const escapedSnapPath = snapPath.replace(/'/g, "''");
      sqliteDb.exec(`VACUUM INTO '${escapedSnapPath}';`);

      const bytes = fs.readFileSync(snapPath);
      const uploadUrl = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o?uploadType=media&name=${encodeURIComponent(cfg.objectName)}`;
      const res = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/x-sqlite3',
        },
        body: bytes,
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) {
        reportProductionError('GCS SQLite backup upload failed', new Error(`HTTP ${res.status}`), {
          bucket: cfg.bucket,
          objectName: cfg.objectName,
        });
        return false;
      }
      return true;
    } catch (err) {
      reportProductionError('GCS SQLite backup failed', err, {
        bucket: cfg.bucket,
        objectName: cfg.objectName,
      });
      return false;
    } finally {
      try {
        if (fs.existsSync(snapPath)) fs.unlinkSync(snapPath);
      } catch {
        // Ignore cleanup failure
      }
      backupInFlight = null;
    }
  })();

  return backupInFlight;
}
