import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import type { GuestAccountRecord, SiteDatabase } from './seedData.ts';
import type { GuestUser, UserTopBadges } from '../src/types.ts';
import {
  DATA_DIR,
  ROOT_DIR,
  UPLOADS_DIR,
  bumpCatalogRevision,
  checkRateLimit,
  clearFlushedPendingFirestoreSync,
  createEndpointRateLimiter,
  ensureDataDirectories,
  ensureDatabase,
  getClientIpHash,
  missingUploadCache,
  registerPostPostgresHydrateHook,
  resolveConfinedFilePath,
  saveDatabase,
  shouldHydrateCatalogFromFirestore,
  verifySameOrigin,
} from './db.ts';
import { deleteMediaFileFromGcs, uploadMediaFileToGcs } from './gcsBackup.ts';
import {
  anonymizeUserPaymentRecordsSqlite,
  getSqliteSecret,
  setSqliteSecret,
  wasSqliteRestoredFromGcs,
  type DbSliceKey,
} from './sqliteStore.ts';
import {
  anonymizeUserPaymentRecordsPostgres,
  deleteMediaAssetPostgres,
  getPostgresSecret,
  isPostgresActiveRuntime,
  saveMediaAssetPostgres,
  setPostgresSecret,
} from './postgresStore.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';
import { getOrCreateUser } from '../src/db/users.ts';
import {
  cloudSyncState,
  deleteGuestAccountFromFirestore,
  hydrateAdditiveMissingStateFromFirestore,
  hydrateAdminSecretsFromFirestore,
  hydrateCommunityStateFromFirestore,
  hydrateGuestLikesFromFirestore,
  hydratePoemLikesFromFirestore,
  hydratePublicCatalogFromFirestore,
  markCatalogAuthoritativeFromSqlite,
  queueDatabaseSyncToFirestore,
  reconcileSongLikesFromAccounts,
  saveMediaAssetToFirestore,
  syncGuestLikesToFirestore,
  syncPendingDonationsAndOrdersToFirestore,
  syncPublicUserProfileToFirestore,
  syncUserPoemLikeEntriesToFirestore,
} from './firestoreSync.ts';
import { applyCloudTelegramBotToken } from '../src/api/telegramBot.ts';
import { ensureWeeklyWinnersUpToDate } from './weeklyHighlights.ts';

const DEFAULT_ADMIN_EMAILS = [
  'andrijdankiv5@gmail.com',
  'andriidankiv.writer@gmail.com',
];

export function getAdminEmails(): Set<string> {
  const emails = new Set<string>(DEFAULT_ADMIN_EMAILS);
  const envEmails = [process.env.ADMIN_EMAILS, process.env.ADMIN_EMAIL]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(',');
  if (envEmails.trim()) {
    for (const raw of envEmails.split(',')) {
      const normalized = raw.trim().toLowerCase();
      if (normalized) {
        emails.add(normalized);
      }
    }
  }
  return emails;
}

export function isAdminEmailAddress(email?: string | null): boolean {
  if (!email) return false;
  const emails = getAdminEmails();
  return emails.has(email.trim().toLowerCase());
}

export function isAccountBlocked(account?: GuestAccountRecord | null): boolean {
  if (!account || isAdminEmailAddress(account.email)) return false;
  return Boolean(account.blocked);
}

export function formatAccountBlockedError(account?: GuestAccountRecord | null): string {
  const reason = typeof account?.blockedReason === 'string' ? account.blockedReason.trim() : '';
  return reason
    ? `Ваш акаунт заблоковано на сайті. Причина: ${reason}`
    : 'Ваш акаунт заблоковано адміністратором на сайті.';
}

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

const FIREBASE_PROJECT_ID = (() => {
  const candidates = [
    path.join(ROOT_DIR, 'firebase-applet-config.json'),
    path.join(process.cwd(), 'firebase-applet-config.json'),
  ];
  for (const configPath of candidates) {
    try {
      if (!fs.existsSync(configPath)) continue;
      const raw = fs.readFileSync(configPath, 'utf-8');
      const parsed = JSON.parse(raw) as { projectId?: string };
      if (parsed.projectId) return parsed.projectId;
    } catch {
      // Try next candidate
    }
  }
  return '';
})();

export interface VerifiedFirebaseClaims {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  email_verified?: boolean;
  name: string | null;
  picture: string | null;
}

export interface UserBadgesLookup {
  get: (uid?: string | null, displayName?: string | null) => UserTopBadges | undefined;
}

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

async function getFirebasePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && now < cachedCerts.expiresAt) {
    return cachedCerts.certs;
  }

  const response = await fetch(GOOGLE_CERTS_URL);
  if (!response.ok) {
    if (cachedCerts) return cachedCerts.certs;
    throw new Error('Не вдалося отримати публічні сертифікати Firebase.');
  }

  const certs = (await response.json()) as Record<string, string>;
  const cacheControl = response.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = {
    certs,
    expiresAt: now + Math.max(60, maxAgeSec) * 1000,
  };
  return certs;
}

export function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    const jsonStr = Buffer.from(segment, 'base64url').toString('utf-8');
    return JSON.parse(jsonStr) as T;
  } catch {
    return null;
  }
}

const verifiedFirebaseTokenCache = new Map<
  string,
  { claims: VerifiedFirebaseClaims; expiresAtMs: number }
>();

export async function verifyFirebaseIdToken(token: string): Promise<VerifiedFirebaseClaims | null> {
  if (!FIREBASE_PROJECT_ID || !token) return null;
  const nowMs = Date.now();
  const cached = verifiedFirebaseTokenCache.get(token);
  if (cached) {
    if (cached.expiresAtMs > nowMs) {
      return cached.claims;
    }
    verifiedFirebaseTokenCache.delete(token);
  }

  if (isPostgresActiveRuntime()) {
    try {
      const decoded = await adminAuth.verifyIdToken(token);
      if (!decoded?.uid) return null;
      const claims: VerifiedFirebaseClaims = {
        uid: decoded.uid,
        email: typeof decoded.email === 'string' ? decoded.email : null,
        emailVerified: decoded.email_verified === true,
        name: typeof decoded.name === 'string' ? decoded.name : null,
        picture: typeof decoded.picture === 'string' ? decoded.picture : null,
      };
      if (verifiedFirebaseTokenCache.size >= 1000) {
        verifiedFirebaseTokenCache.clear();
      }
      const expMs =
        typeof decoded.exp === 'number'
          ? Math.min(decoded.exp * 1000 - 10_000, nowMs + 30_000)
          : nowMs + 30_000;
      verifiedFirebaseTokenCache.set(token, { claims, expiresAtMs: expMs });
      if (claims.emailVerified && claims.email) {
        void getOrCreateUser(claims.uid, claims.email, claims.name, claims.picture).catch(() => {});
      }
      return claims;
    } catch {
      return null;
    }
  }

  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, signatureB64] = parts;

  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerB64);
  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  let certs = await getFirebasePublicCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    certs = await getFirebasePublicCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) return null;

  try {
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const signature = Buffer.from(signatureB64, 'base64url');
    if (!verifier.verify(certPem, signature)) {
      return null;
    }
  } catch {
    return null;
  }

  const payload = decodeBase64UrlJson<{
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
  }>(payloadB64);

  if (!payload) return null;
  const nowSec = Math.floor(nowMs / 1000);
  const expectedIssuer = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;

  if (payload.aud !== FIREBASE_PROJECT_ID || payload.iss !== expectedIssuer) {
    return null;
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    return null;
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    return null;
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    return null;
  }
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 300) {
    return null;
  }

  const claims: VerifiedFirebaseClaims = {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : null,
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === 'string' ? payload.name : null,
    picture: typeof payload.picture === 'string' ? payload.picture : null,
  };

  if (verifiedFirebaseTokenCache.size >= 1000) {
    verifiedFirebaseTokenCache.clear();
  }
  verifiedFirebaseTokenCache.set(token, {
    claims,
    expiresAtMs: Math.min(payload.exp * 1000 - 10_000, nowMs + 30_000),
  });

  return claims;
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]) return match[1].trim();
  }
  const guestHeader = req.headers['x-guest-token'];
  if (typeof guestHeader === 'string' && guestHeader.trim()) {
    return guestHeader.trim();
  }
  return null;
}

export function isVerifiedAdminClaims(claims: VerifiedFirebaseClaims | null): boolean {
  if (!claims) return false;
  const customClaimsAdmin = (claims as unknown as { admin?: boolean; role?: string }).admin === true || 
    (claims as unknown as { admin?: boolean; role?: string }).role === 'admin';
  return Boolean((claims.emailVerified && isAdminEmailAddress(claims.email)) || customClaimsAdmin);
}

let cachedAdminSession: { token: string; uid: string; expiresAtMs: number } | null = null;

export function recordVerifiedAdminToken(token: string, claims: VerifiedFirebaseClaims): void {
  if (!token || !isVerifiedAdminClaims(claims)) return;
  const parts = token.split('.');
  const payload = parts.length === 3 ? decodeBase64UrlJson<{ exp?: number }>(parts[1]) : null;
  const expMs =
    typeof payload?.exp === 'number' ? payload.exp * 1000 - 30_000 : Date.now() + 30 * 60 * 1000;
  if (expMs > Date.now()) {
    cachedAdminSession = { token, uid: claims.uid, expiresAtMs: expMs };
    if (!isPostgresActiveRuntime()) {
      try {
        const db = ensureDatabase();
        void syncPendingDonationsAndOrdersToFirestore(db, token)
          .then((res) => {
            if (res.flushedAny) {
              clearFlushedPendingFirestoreSync(db, {
                slices: res.flushedSlices,
                donationIds: res.flushedDonationIds,
                deletedDonationIds: res.flushedDeletedDonationIds,
                songSubmissionIds: res.flushedSongSubmissionIds,
                deletedSongSubmissionIds: res.flushedDeletedSongSubmissionIds,
                poemSubmissionIds: res.flushedPoemSubmissionIds,
                deletedPoemSubmissionIds: res.flushedDeletedPoemSubmissionIds,
                proseSubmissionIds: res.flushedProseSubmissionIds,
                deletedProseSubmissionIds: res.flushedDeletedProseSubmissionIds,
                feedbackIds: res.flushedFeedbackIds,
                deletedFeedbackIds: res.flushedDeletedFeedbackIds,
                monobankDirty: res.flushedMonobank,
                orderCodes: res.flushedOrderCodes,
              });
            }
          })
          .catch(() => {});
      } catch {
        // Non-fatal if DB is not initialized yet
      }
    }
  }
}

export function getCachedAdminToken(): { token: string; uid: string } | null {
  if (!cachedAdminSession) return null;
  if (Date.now() >= cachedAdminSession.expiresAtMs) {
    cachedAdminSession = null;
    return null;
  }
  return { token: cachedAdminSession.token, uid: cachedAdminSession.uid };
}

export async function authenticateAdminRequest(
  req: Request
): Promise<{ ok: true; claims: VerifiedFirebaseClaims } | { ok: false; status: number; error: string }> {
  const token = extractBearerToken(req);
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: 'Увійдіть через Google-пошту адміністратора, щоб виконувати зміни.',
    };
  }
  try {
    const claims = await verifyFirebaseIdToken(token);
    if (!claims) {
      return {
        ok: false,
        status: 401,
        error: 'Сесія адміністратора недійсна або закінчилась. Увійдіть повторно.',
      };
    }
    if (!isVerifiedAdminClaims(claims)) {
      return {
        ok: false,
        status: 403,
        error: 'Редагування дозволено лише в ролі Адміністратора сайту.',
      };
    }
    recordVerifiedAdminToken(token, claims);
    return { ok: true, claims };
  } catch {
    return {
      ok: false,
      status: 401,
      error: 'Не вдалося перевірити авторизацію адміністратора.',
    };
  }
}

const GUEST_SESSION_SECRET_FILE = path.join(DATA_DIR, '.guest-session-secret');
export const GUEST_SESSION_COOKIE_NAME = 'dankiv_guest_session';
export const GUEST_SESSION_TTL_SEC = 90 * 24 * 60 * 60;
export const PIN_MAX_FAILED_ATTEMPTS = 5;
export const PIN_LOCKOUT_MS = 15 * 60 * 1000;
export const PIN_ACCOUNT_MAX_DAILY_FAILED_ATTEMPTS = 20;
export const PIN_ACCOUNT_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;

function prunePinDailyFailures(account: GuestAccountRecord, nowMs: number): number[] {
  const raw = Array.isArray(account.pinDailyFailedTimestamps)
    ? account.pinDailyFailedTimestamps
    : [];
  const pruned = raw.filter(
    (ts) => typeof ts === 'number' && Number.isFinite(ts) && ts <= nowMs && nowMs - ts < PIN_ACCOUNT_DAILY_WINDOW_MS
  );
  if (pruned.length > 0) {
    account.pinDailyFailedTimestamps = pruned;
  } else {
    delete account.pinDailyFailedTimestamps;
  }
  return pruned;
}
let cachedGuestSessionSecret: string | null = null;

registerPostPostgresHydrateHook(async () => {
  if (process.env.GUEST_SESSION_SECRET?.trim() || cachedGuestSessionSecret) return;
  try {
    const stored = await getPostgresSecret('guest_session_secret');
    if (stored && stored.length >= 32) {
      cachedGuestSessionSecret = stored;
      return;
    }
    const secret = getGuestSessionSecret();
    if (typeof secret === 'string' && secret.length >= 32) {
      await setPostgresSecret('guest_session_secret', secret);
    }
  } catch {
    // Non-fatal secret preload failure
  }
});

export function getGuestSessionSecret(): Buffer | string {
  const envSecret = process.env.GUEST_SESSION_SECRET?.trim();
  if (envSecret) return envSecret;
  if (cachedGuestSessionSecret) return cachedGuestSessionSecret;

  if (!isPostgresActiveRuntime()) {
    try {
      const sqliteStored = getSqliteSecret('guest_session_secret');
      if (sqliteStored && sqliteStored.length >= 32) {
        cachedGuestSessionSecret = sqliteStored;
        return cachedGuestSessionSecret;
      }
    } catch {
      // Ignore SQLite secret lookup errors during early init/tests
    }
  }

  try {
    if (fs.existsSync(GUEST_SESSION_SECRET_FILE)) {
      const stored = fs.readFileSync(GUEST_SESSION_SECRET_FILE, 'utf-8').trim();
      if (stored.length >= 32) {
        cachedGuestSessionSecret = stored;
        try {
          if (isPostgresActiveRuntime()) {
            void setPostgresSecret('guest_session_secret', stored).catch(() => {});
          } else {
            setSqliteSecret('guest_session_secret', stored);
          }
        } catch {
          // Ignore sync failure
        }
        return cachedGuestSessionSecret;
      }
    }
  } catch {
    // Ignore legacy file read error
  }

  const paymentKey = process.env.PAYMENT_ENCRYPTION_KEY?.trim();
  if (paymentKey && paymentKey !== 'MY_PAYMENT_ENCRYPTION_KEY' && paymentKey.length >= 16) {
    cachedGuestSessionSecret = crypto
      .createHmac('sha256', paymentKey)
      .update('dankiv-guest-session-key-v1', 'utf8')
      .digest('hex');
    try {
      if (isPostgresActiveRuntime()) {
        void setPostgresSecret('guest_session_secret', cachedGuestSessionSecret).catch(() => {});
      } else {
        setSqliteSecret('guest_session_secret', cachedGuestSessionSecret);
      }
    } catch {
      // Ignore store failure
    }
    return cachedGuestSessionSecret;
  }

  const generated = crypto.randomBytes(32).toString('hex');
  cachedGuestSessionSecret = generated;
  try {
    ensureDataDirectories();
    if (isPostgresActiveRuntime()) {
      void setPostgresSecret('guest_session_secret', generated).catch(() => {});
    } else {
      setSqliteSecret('guest_session_secret', generated);
    }
  } catch {
    // Keep in-memory generated secret if store is unavailable
  }
  return cachedGuestSessionSecret;
}

export function parseCookies(req: Request): Record<string, string> {
  const rawCookie = req.headers.cookie;
  if (typeof rawCookie !== 'string' || !rawCookie) return {};
  const result: Record<string, string> = {};
  for (const part of rawCookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function extractCookieGuestSessionToken(req: Request): string | null {
  const cookies = parseCookies(req);
  const val = cookies[GUEST_SESSION_COOKIE_NAME];
  return typeof val === 'string' && val.startsWith('guest_v1.') ? val : null;
}

function isHttpsRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || '').toLowerCase();
  const origin = String(req.headers.origin || '').toLowerCase();
  const referer = String(req.headers.referer || '').toLowerCase();
  const sslHeader = String(req.headers['x-forwarded-ssl'] || '').toLowerCase();
  return (
    req.secure ||
    proto.includes('https') ||
    sslHeader === 'on' ||
    origin.startsWith('https://') ||
    referer.startsWith('https://')
  );
}

export function setGuestSessionCookie(req: Request, res: Response, token: string): void {
  const httpsReq = isHttpsRequest(req);
  const parts = [
    `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${GUEST_SESSION_TTL_SEC}`,
  ];
  if (httpsReq) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function clearGuestSessionCookie(req: Request, res: Response): void {
  const httpsReq = isHttpsRequest(req);
  const parts = [
    `${GUEST_SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (httpsReq) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function isValidSecurePasscode(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[0-9]{6,32}$/.test(raw.trim());
}

export function hashGuestPin(pin: string): { pinHash: string; pinSalt: string } {
  const pinSalt = crypto.randomBytes(16).toString('hex');
  const pinHash = crypto.scryptSync(pin, pinSalt, 64).toString('hex');
  return { pinHash, pinSalt };
}

export function verifyGuestPinHash(pin: string, pinHash: string, pinSalt: string): boolean {
  if (!pinHash || !pinSalt) return false;
  try {
    const derived = crypto.scryptSync(pin, pinSalt, 64);
    const stored = Buffer.from(pinHash, 'hex');
    if (derived.length !== stored.length) return false;
    return crypto.timingSafeEqual(derived, stored);
  } catch {
    return false;
  }
}

export interface GuestSessionTokenPayload {
  uid: string;
  email: string;
  provider: 'google';
  authMethod?: 'google' | 'pin';
  exp: number;
}

export function issueGuestSessionToken(
  account: Pick<GuestAccountRecord, 'uid' | 'email'>,
  provider: 'google',
  authMethod: 'google' | 'pin' = 'google'
): string {
  const payload: GuestSessionTokenPayload = {
    uid: account.uid,
    email: account.email,
    provider,
    authMethod,
    exp: Math.floor(Date.now() / 1000) + GUEST_SESSION_TTL_SEC,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getGuestSessionSecret())
    .update(`guest_v1.${payloadB64}`, 'utf8')
    .digest('base64url');
  return `guest_v1.${payloadB64}.${sig}`;
}

export function verifyGuestSessionToken(token: string): GuestSessionTokenPayload | null {
  if (!token.startsWith('guest_v1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;
  try {
    const expectedSig = crypto
      .createHmac('sha256', getGuestSessionSecret())
      .update(`guest_v1.${payloadB64}`, 'utf8')
      .digest('base64url');
    const sigBuf = Buffer.from(sigB64, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const payload = decodeBase64UrlJson<GuestSessionTokenPayload>(payloadB64);
    if (!payload || typeof payload.uid !== 'string' || typeof payload.exp !== 'number') {
      return null;
    }
    if (payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function sanitizeGuestUser(
  account: GuestAccountRecord,
  provider: GuestUser['provider'],
  sessionToken?: string,
  badgeLookup?: UserBadgesLookup
): GuestUser {
  const likedPoemIds = Array.isArray(account.likedPoemIds) ? account.likedPoemIds : [];
  const donorChatText =
    typeof account.donorChatText === 'string' && account.donorChatText.trim()
      ? account.donorChatText.trim().slice(0, 80)
      : undefined;
  const rawBadges = badgeLookup?.get(account.uid, account.displayName);
  const badges =
    rawBadges && isAdminEmailAddress(account.email)
      ? rawBadges.donorRank
        ? { donorRank: rawBadges.donorRank }
        : undefined
      : rawBadges;
  return {
    uid: account.uid,
    ...(account.googleUid ? { firebaseUid: account.googleUid } : {}),
    displayName: account.displayName,
    email: account.email,
    photoUrl: account.photoUrl,
    provider,
    likedPoemIds,
    totalTimeSeconds: Math.max(0, Math.round(Number(account.totalTimeSeconds) || 0)),
    createdAt: account.createdAt,
    hasPin: Boolean(account.pinHash && account.pinSalt),
    ...(sessionToken ? { sessionToken } : {}),
    ...(badges ? { badges } : {}),
    ...(donorChatText ? { donorChatText } : {}),
  };
}

export function normalizeEmailAddress(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase().slice(0, 254) : '';
}

export const hydratedGuestLikesUids = new Set<string>();
let cloudPoemLikesHydrated = false;
let pendingPoemLikesHydration: Promise<boolean> | null = null;
export const cloudPoemLikesByPoemId = new Map<string, Set<string>>();
export const cloudPoemLikesByUid = new Map<string, Set<string>>();

export async function ensureCloudPoemLikesHydrated(): Promise<boolean> {
  if (isPostgresActiveRuntime()) {
    cloudPoemLikesHydrated = true;
    return true;
  }
  if (cloudPoemLikesHydrated) return true;
  if (pendingPoemLikesHydration) return pendingPoemLikesHydration;
  pendingPoemLikesHydration = (async () => {
    try {
      const res = await hydratePoemLikesFromFirestore();
      if (!res.ok) return false;
      cloudPoemLikesByPoemId.clear();
      cloudPoemLikesByUid.clear();
      for (const [poemId, uids] of res.likesByPoemId.entries()) {
        cloudPoemLikesByPoemId.set(poemId, new Set(uids));
      }
      for (const [uid, poemIds] of res.likesByUid.entries()) {
        cloudPoemLikesByUid.set(uid, new Set(poemIds));
      }
      cloudPoemLikesHydrated = true;
      bumpCatalogRevision();
      return true;
    } catch {
      return false;
    } finally {
      pendingPoemLikesHydration = null;
    }
  })();
  return pendingPoemLikesHydration;
}

export function resetLikesRuntimeCache(options?: { markHydrated?: boolean }): void {
  cloudPoemLikesByPoemId.clear();
  cloudPoemLikesByUid.clear();
  hydratedGuestLikesUids.clear();
  const hydrated = options?.markHydrated !== false;
  cloudPoemLikesHydrated = hydrated;
}

export async function ensureAllPublicStateHydrated(db: SiteDatabase): Promise<boolean> {
  if (isPostgresActiveRuntime()) {
    const weeklyRollover = ensureWeeklyWinnersUpToDate(db);
    if (weeklyRollover.changed) {
      bumpCatalogRevision();
      saveDatabase(db, {
        bumpCatalogRevision: false,
        flushDelayMs: 300,
        slices: ['poems', 'prose'],
      });
      return true;
    }
    return false;
  }

  if (!shouldHydrateCatalogFromFirestore(db)) {
    if (!wasSqliteRestoredFromGcs() && !cloudSyncState.publicHydrated) {
      const added = await hydrateAdditiveMissingStateFromFirestore(db);
      const songLikesReconciled = added ? reconcileSongLikesFromAccounts(db) : false;
      const weeklyRollover = ensureWeeklyWinnersUpToDate(db);
      if (added || songLikesReconciled || weeklyRollover.changed) {
        bumpCatalogRevision();
        saveDatabase(db, {
          bumpCatalogRevision: false,
          flushDelayMs: 300,
          slices: ['meta', 'poems', 'prose', 'songs', 'community'],
        });
        return true;
      }
      return false;
    }
    markCatalogAuthoritativeFromSqlite();
    const weeklyRollover = ensureWeeklyWinnersUpToDate(db);
    if (weeklyRollover.changed) {
      bumpCatalogRevision();
      saveDatabase(db, {
        bumpCatalogRevision: false,
        flushDelayMs: 300,
        slices: ['poems', 'prose'],
      });
      return true;
    }
    return false;
  }

  const needPublic = !cloudSyncState.publicHydrated;
  const needCommunity = !cloudSyncState.communityHydrated;
  const needLikes = !cloudPoemLikesHydrated;
  if (!needPublic && !needCommunity && !needLikes) return false;

  const [publicRes, communityRes, likesRes] = await Promise.all([
    needPublic ? hydratePublicCatalogFromFirestore(db) : Promise.resolve(false),
    needCommunity ? hydrateCommunityStateFromFirestore(db) : Promise.resolve(false),
    needLikes ? ensureCloudPoemLikesHydrated() : Promise.resolve(false),
  ]);

  const songLikesReconciled =
    publicRes || communityRes ? reconcileSongLikesFromAccounts(db) : false;

  const weeklyRollover = ensureWeeklyWinnersUpToDate(db);

  if (publicRes || communityRes || likesRes || songLikesReconciled || weeklyRollover.changed) {
    const dirtySlices = new Set<DbSliceKey>();
    if (publicRes) {
      dirtySlices.add('meta');
      dirtySlices.add('poems');
      dirtySlices.add('prose');
      dirtySlices.add('blog');
      dirtySlices.add('products');
      dirtySlices.add('songs');
    }
    if (communityRes || likesRes || songLikesReconciled) {
      dirtySlices.add('community');
    }
    if (songLikesReconciled) {
      dirtySlices.add('songs');
    }
    if (weeklyRollover.changed) {
      dirtySlices.add('poems');
      dirtySlices.add('prose');
    }
    bumpCatalogRevision();
    saveDatabase(db, {
      bumpCatalogRevision: false,
      flushDelayMs: 300,
      slices: Array.from(dirtySlices),
    });
    return true;
  }
  return false;
}

export function recordCloudPoemLikeState(poemId: string, firebaseUid: string, liked: boolean): void {
  if (!poemId || !firebaseUid) return;
  let poemSet = cloudPoemLikesByPoemId.get(poemId);
  let uidSet = cloudPoemLikesByUid.get(firebaseUid);
  if (liked) {
    if (!poemSet) {
      poemSet = new Set<string>();
      cloudPoemLikesByPoemId.set(poemId, poemSet);
    }
    poemSet.add(firebaseUid);
    if (!uidSet) {
      uidSet = new Set<string>();
      cloudPoemLikesByUid.set(firebaseUid, uidSet);
    }
    uidSet.add(poemId);
  } else {
    poemSet?.delete(firebaseUid);
    if (poemSet && poemSet.size === 0) cloudPoemLikesByPoemId.delete(poemId);
    uidSet?.delete(poemId);
    if (uidSet && uidSet.size === 0) cloudPoemLikesByUid.delete(firebaseUid);
  }
}

export function syncCloudPoemLikesForUid(firebaseUid: string, likedPoemIds: string[]): void {
  if (!firebaseUid) return;
  const oldSet = cloudPoemLikesByUid.get(firebaseUid);
  if (oldSet) {
    for (const oldPoemId of oldSet) {
      const poemSet = cloudPoemLikesByPoemId.get(oldPoemId);
      poemSet?.delete(firebaseUid);
      if (poemSet && poemSet.size === 0) {
        cloudPoemLikesByPoemId.delete(oldPoemId);
      }
    }
  }
  const cleanSet = new Set(likedPoemIds.filter((id) => typeof id === 'string' && id.trim().length > 0));
  if (cleanSet.size === 0) {
    cloudPoemLikesByUid.delete(firebaseUid);
    return;
  }
  cloudPoemLikesByUid.set(firebaseUid, cleanSet);
  for (const poemId of cleanSet) {
    let poemSet = cloudPoemLikesByPoemId.get(poemId);
    if (!poemSet) {
      poemSet = new Set<string>();
      cloudPoemLikesByPoemId.set(poemId, poemSet);
    }
    poemSet.add(firebaseUid);
  }
}

export function findOrCreateGoogleGuestAccount(
  db: SiteDatabase,
  claims: VerifiedFirebaseClaims
): { account: GuestAccountRecord; createdNow: boolean } {
  const email = normalizeEmailAddress(claims.email);
  const existing = db.guestAccounts.find(
    (acc) => acc.googleUid === claims.uid || (email && acc.email.toLowerCase() === email)
  );
  const resolvedName =
    (claims.name || email.split('@')[0] || 'Читач').trim().slice(0, 80) || 'Читач';
  const resolvedPhoto =
    typeof claims.picture === 'string' && claims.picture.startsWith('https://')
      ? claims.picture
      : undefined;

  if (existing) {
    let changed = false;
    const nowIso = new Date().toISOString();
    if (!existing.googleUid) {
      existing.googleUid = claims.uid;
      changed = true;
    }
    if (!existing.emailVerified) {
      existing.emailVerified = true;
      changed = true;
    }
    if (resolvedPhoto && existing.googlePhotoUrl !== resolvedPhoto) {
      existing.googlePhotoUrl = resolvedPhoto;
      changed = true;
    }
    if (resolvedPhoto && !existing.customAvatar && existing.photoUrl !== resolvedPhoto) {
      existing.photoUrl = resolvedPhoto;
      changed = true;
    }
    if (claims.name && !existing.displayName) {
      existing.displayName = resolvedName;
      changed = true;
    }
    existing.lastSeenAt = nowIso;
    if (changed) {
      existing.updatedAt = nowIso;
    }
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 500, slices: ['community'] });
    return { account: existing, createdNow: false };
  }

  const nowIso = new Date().toISOString();
  const created: GuestAccountRecord = {
    uid: `guest_${crypto.randomBytes(10).toString('hex')}`,
    displayName: resolvedName,
    email,
    emailVerified: true,
    photoUrl: resolvedPhoto,
    ...(resolvedPhoto ? { googlePhotoUrl: resolvedPhoto } : {}),
    googleUid: claims.uid,
    likedPoemIds: [],
    totalTimeSeconds: 0,
    lastSeenAt: nowIso,
    createdAt: nowIso,
  };
  db.guestAccounts.push(created);
  saveDatabase(db, { flushDelayMs: 1000, slices: ['community'] });
  return { account: created, createdNow: true };
}

export async function hydrateAccountLikesFromFirestoreIfNeeded(
  db: SiteDatabase,
  account: GuestAccountRecord,
  firebaseUid: string,
  idToken: string,
  options?: { force?: boolean }
): Promise<boolean> {
  if (isPostgresActiveRuntime()) return false;
  if (!firebaseUid || !idToken) return false;
  if (!options?.force && hydratedGuestLikesUids.has(firebaseUid)) {
    return true;
  }

  await ensureCloudPoemLikesHydrated();
  const fsLikes = await hydrateGuestLikesFromFirestore(firebaseUid, idToken);
  const cloudEntryLikes = Array.from(cloudPoemLikesByUid.get(firebaseUid) || []);
  const localLikes = Array.isArray(account.likedPoemIds) ? account.likedPoemIds : [];

  const localSongLikes = Array.isArray(account.likedSongIds) ? account.likedSongIds : [];
  const dbSongLikesForAccount: string[] = [];
  if (db.songLikes && typeof db.songLikes === 'object') {
    for (const [sId, uids] of Object.entries(db.songLikes)) {
      if (Array.isArray(uids) && uids.includes(account.uid)) {
        dbSongLikesForAccount.push(sId);
      }
    }
  }

  let profileChanged = false;
  if (typeof fsLikes.totalTimeSeconds === 'number' && fsLikes.totalTimeSeconds > (account.totalTimeSeconds || 0)) {
    account.totalTimeSeconds = fsLikes.totalTimeSeconds;
    profileChanged = true;
  }
  if (typeof fsLikes.purchasesCount === 'number' && fsLikes.purchasesCount > (account.purchasesCount || 0)) {
    account.purchasesCount = fsLikes.purchasesCount;
    profileChanged = true;
  }
  if (fsLikes.donorChatText && !account.donorChatText) {
    account.donorChatText = fsLikes.donorChatText;
    profileChanged = true;
  }
  if (profileChanged) {
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 2000, slices: ['community'] });
  }

  let songLikesDirty = false;
  let needsSongSyncBackToCloud = false;
  if (fsLikes.found && fsLikes.hasLikedSongsField) {
    const localSongUpdatedMs = account.songLikesUpdatedAt
      ? Date.parse(account.songLikesUpdatedAt)
      : 0;
    const fsUpdatedMs = fsLikes.updatedAt ? Date.parse(fsLikes.updatedAt) : 0;
    const mergedSongLikes = Array.from(
      new Set([...localSongLikes, ...fsLikes.likedSongIds, ...dbSongLikesForAccount])
    ).slice(0, 500);

    const shouldTakeFirestoreSongs =
      (fsLikes.likedSongIds.length > 0 &&
        (!account.songLikesUpdatedAt ||
          (Number.isFinite(fsUpdatedMs) &&
            Number.isFinite(localSongUpdatedMs) &&
            fsUpdatedMs >= localSongUpdatedMs) ||
          localSongLikes.length === 0)) ||
      (fsLikes.likedSongIds.length === 0 &&
        localSongLikes.length === 0 &&
        dbSongLikesForAccount.length === 0) ||
      (Boolean(account.songLikesUpdatedAt) &&
        Number.isFinite(fsUpdatedMs) &&
        Number.isFinite(localSongUpdatedMs) &&
        fsUpdatedMs > localSongUpdatedMs);

    const nextSongLikes =
      !account.songLikesUpdatedAt && mergedSongLikes.length > fsLikes.likedSongIds.length
        ? mergedSongLikes
        : shouldTakeFirestoreSongs
          ? fsLikes.likedSongIds
          : account.songLikesUpdatedAt
            ? localSongLikes
            : mergedSongLikes;

    const sameSongs =
      localSongLikes.length === nextSongLikes.length &&
      localSongLikes.every((id, idx) => nextSongLikes[idx] === id);
    if (!sameSongs) {
      account.likedSongIds = nextSongLikes;
      account.songLikesUpdatedAt = fsLikes.updatedAt || new Date().toISOString();
      account.updatedAt = new Date().toISOString();
      songLikesDirty = true;
    } else if (!account.songLikesUpdatedAt && fsLikes.updatedAt) {
      account.songLikesUpdatedAt = fsLikes.updatedAt;
    }

    if (reconcileSongLikesFromAccounts(db)) {
      songLikesDirty = true;
    }

    const currentAccountSongLikes = Array.isArray(account.likedSongIds)
      ? account.likedSongIds
      : [];
    const fsSongSet = new Set(fsLikes.likedSongIds);
    const localSongTs = account.songLikesUpdatedAt;
    const localNewerThanFs =
      typeof localSongTs === 'string' &&
      localSongTs.length > 0 &&
      (!Number.isFinite(fsUpdatedMs) || Date.parse(localSongTs) > fsUpdatedMs);
    if (
      localNewerThanFs ||
      currentAccountSongLikes.some((id) => !fsSongSet.has(id))
    ) {
      needsSongSyncBackToCloud = true;
    }
  } else {
    const mergedSongLikes = Array.from(
      new Set([...localSongLikes, ...dbSongLikesForAccount])
    ).slice(0, 500);
    if (mergedSongLikes.length > 0) {
      const sameSongs =
        localSongLikes.length === mergedSongLikes.length &&
        localSongLikes.every((id, idx) => mergedSongLikes[idx] === id);
      if (!sameSongs) {
        account.likedSongIds = mergedSongLikes;
        account.songLikesUpdatedAt = account.songLikesUpdatedAt || new Date().toISOString();
        account.updatedAt = new Date().toISOString();
        songLikesDirty = true;
      }
      if (reconcileSongLikesFromAccounts(db)) {
        songLikesDirty = true;
      }
      needsSongSyncBackToCloud = true;
    }
  }

  if (songLikesDirty) {
    saveDatabase(db, {
      bumpCatalogRevision: true,
      flushAsync: true,
      slices: ['community', 'songs'],
    });
  }

  if (fsLikes.found && fsLikes.hasLikedField) {
    const localUpdatedMs = account.likedUpdatedAt ? Date.parse(account.likedUpdatedAt) : 0;
    const fsUpdatedMs = fsLikes.updatedAt ? Date.parse(fsLikes.updatedAt) : 0;

    const mergedReconciled = Array.from(
      new Set([...localLikes, ...fsLikes.likedPoemIds, ...cloudEntryLikes])
    ).slice(0, 500);

    const shouldTakeFirestore =
      (fsLikes.likedPoemIds.length > 0 &&
        (!account.likedUpdatedAt ||
          (Number.isFinite(fsUpdatedMs) && Number.isFinite(localUpdatedMs) && fsUpdatedMs >= localUpdatedMs) ||
          localLikes.length === 0)) ||
      (fsLikes.likedPoemIds.length === 0 &&
        localLikes.length === 0 &&
        cloudEntryLikes.length === 0) ||
      (Boolean(account.likedUpdatedAt) &&
        Number.isFinite(fsUpdatedMs) &&
        Number.isFinite(localUpdatedMs) &&
        fsUpdatedMs > localUpdatedMs &&
        fsLikes.likedPoemIds.length >= localLikes.length);

    const nextLikes = !account.likedUpdatedAt && mergedReconciled.length > fsLikes.likedPoemIds.length
      ? mergedReconciled
      : shouldTakeFirestore
        ? fsLikes.likedPoemIds
        : mergedReconciled;

    const sameLength = localLikes.length === nextLikes.length;
    const sameValues =
      sameLength && localLikes.every((id, idx) => nextLikes[idx] === id);
    if (!sameValues) {
      account.likedPoemIds = nextLikes;
      account.likedUpdatedAt = fsLikes.updatedAt || new Date().toISOString();
      account.updatedAt = new Date().toISOString();
      saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 2000, slices: ['community'] });
    } else if (!account.likedUpdatedAt && fsLikes.updatedAt) {
      account.likedUpdatedAt = fsLikes.updatedAt;
    }

    syncCloudPoemLikesForUid(firebaseUid, account.likedPoemIds || []);

    const needsSyncBackToCloud =
      needsSongSyncBackToCloud ||
      (account.likedPoemIds?.length || 0) > fsLikes.likedPoemIds.length;

    if (needsSyncBackToCloud) {
      const synced = await syncGuestLikesToFirestore(
        {
          firebaseUid,
          email: account.email,
          displayName: account.displayName,
          likedPoemIds: account.likedPoemIds || [],
          ...(Array.isArray(account.likedSongIds) ? { likedSongIds: account.likedSongIds } : {}),
          photoUrl: account.photoUrl,
          guestUid: account.uid,
          totalTimeSeconds: account.totalTimeSeconds,
          purchasesCount: account.purchasesCount,
          donorChatText: account.donorChatText,
        },
        idToken
      );
      void syncUserPoemLikeEntriesToFirestore(
        { firebaseUid, likedPoemIds: account.likedPoemIds || [] },
        idToken
      );
      if (synced) hydratedGuestLikesUids.add(firebaseUid);
    } else {
      hydratedGuestLikesUids.add(firebaseUid);
      if (
        (account.likedPoemIds?.length || 0) > 0 &&
        (cloudPoemLikesByUid.get(firebaseUid)?.size || 0) < (account.likedPoemIds?.length || 0)
      ) {
        void syncUserPoemLikeEntriesToFirestore(
          { firebaseUid, likedPoemIds: account.likedPoemIds || [] },
          idToken
        );
      }
    }
    return true;
  }

  const mergedLikes = Array.from(new Set([...localLikes, ...cloudEntryLikes])).slice(0, 500);
  if (mergedLikes.length > 0 || needsSongSyncBackToCloud) {
    const sameLength = localLikes.length === mergedLikes.length;
    const sameValues = sameLength && localLikes.every((id, idx) => mergedLikes[idx] === id);
    if (!sameValues) {
      account.likedPoemIds = mergedLikes;
      account.likedUpdatedAt = account.likedUpdatedAt || new Date().toISOString();
      account.updatedAt = new Date().toISOString();
      saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 2000, slices: ['community'] });
    }
    if (mergedLikes.length > 0) {
      syncCloudPoemLikesForUid(firebaseUid, mergedLikes);
    }
    const synced = await syncGuestLikesToFirestore(
      {
        firebaseUid,
        email: account.email,
        displayName: account.displayName,
        likedPoemIds: mergedLikes,
        ...(Array.isArray(account.likedSongIds) ? { likedSongIds: account.likedSongIds } : {}),
        photoUrl: account.photoUrl,
        guestUid: account.uid,
        totalTimeSeconds: account.totalTimeSeconds,
        purchasesCount: account.purchasesCount,
        donorChatText: account.donorChatText,
      },
      idToken
    );
    if (mergedLikes.length > 0) {
      void syncUserPoemLikeEntriesToFirestore({ firebaseUid, likedPoemIds: mergedLikes }, idToken);
    }
    if (synced) {
      hydratedGuestLikesUids.add(firebaseUid);
    }
    return true;
  }
  return false;
}

function findGuestAccountForSessionPayload(
  db: SiteDatabase,
  payload: GuestSessionTokenPayload
): GuestAccountRecord | undefined {
  const byUid = db.guestAccounts.find((a) => a.uid === payload.uid);
  if (byUid) return byUid;
  if (payload.uid) {
    const byGoogleUid = db.guestAccounts.find((a) => a.googleUid === payload.uid);
    if (byGoogleUid) return byGoogleUid;
  }
  const payloadEmail = normalizeEmailAddress(payload.email);
  if (payloadEmail) {
    return db.guestAccounts.find(
      (a) =>
        a.email.toLowerCase() === payloadEmail &&
        a.emailVerified !== false &&
        (a.emailVerified === true || Boolean(a.googleUid))
    );
  }
  return undefined;
}

export async function authenticateGuestTokenFast(
  token: string,
  db: SiteDatabase
): Promise<
  | {
      ok: true;
      account: GuestAccountRecord;
      provider: GuestUser['provider'];
      isAdmin: boolean;
      emailVerifiedByGoogle: boolean;
      firebaseClaims?: VerifiedFirebaseClaims;
      firebaseIdToken?: string;
    }
  | { ok: false; status: number; error: string; blocked?: boolean }
> {
  if (!token) {
    return { ok: false, status: 401, error: 'Потрібно увійти в акаунт гостя.' };
  }

  const sessionPayload = verifyGuestSessionToken(token);
  if (sessionPayload) {
    const account = findGuestAccountForSessionPayload(db, sessionPayload);
    if (!account) {
      return { ok: false, status: 401, error: 'Акаунт не знайдено. Увійдіть повторно.' };
    }
    if (isAccountBlocked(account)) {
      return { ok: false, status: 403, error: formatAccountBlockedError(account), blocked: true };
    }
    if (!account.email && sessionPayload.email) {
      account.email = normalizeEmailAddress(sessionPayload.email);
    }
    const emailVerifiedByGoogle =
      sessionPayload.authMethod !== 'pin' &&
      Boolean(account.email?.trim()) &&
      account.emailVerified !== false &&
      (account.emailVerified === true || Boolean(account.googleUid));
    return {
      ok: true,
      account,
      provider: sessionPayload.provider,
      isAdmin: isAdminEmailAddress(account.email),
      emailVerifiedByGoogle,
    };
  }

  try {
    const claims = await verifyFirebaseIdToken(token);
    if (!claims || !claims.emailVerified || !claims.email) {
      return { ok: false, status: 401, error: 'Сесія Google недійсна або закінчилась. Увійдіть знову.' };
    }
    const { account } = findOrCreateGoogleGuestAccount(db, claims);
    if (isAccountBlocked(account)) {
      return { ok: false, status: 403, error: formatAccountBlockedError(account), blocked: true };
    }
    const isAdmin = isVerifiedAdminClaims(claims);
    if (isAdmin) {
      recordVerifiedAdminToken(token, claims);
    }
    return {
      ok: true,
      account,
      provider: 'google',
      isAdmin,
      emailVerifiedByGoogle: true,
      firebaseClaims: claims,
      firebaseIdToken: token,
    };
  } catch {
    return { ok: false, status: 401, error: 'Не вдалося перевірити авторизацію.' };
  }
}

export async function authenticateGuestToken(
  token: string,
  db: SiteDatabase
): Promise<
  | {
      ok: true;
      account: GuestAccountRecord;
      provider: GuestUser['provider'];
      isAdmin: boolean;
      emailVerifiedByGoogle: boolean;
      firebaseClaims?: VerifiedFirebaseClaims;
      firebaseIdToken?: string;
    }
  | { ok: false; status: number; error: string; blocked?: boolean }
> {
  const fast = await authenticateGuestTokenFast(token, db);
  if (!fast.ok) return fast;
  if (!isPostgresActiveRuntime() && fast.firebaseClaims && fast.firebaseIdToken) {
    await hydrateAccountLikesFromFirestoreIfNeeded(
      db,
      fast.account,
      fast.firebaseClaims.uid,
      fast.firebaseIdToken
    );
  }
  return fast;
}

export type GuestAuthSuccess = {
  ok: true;
  account: GuestAccountRecord;
  provider: GuestUser['provider'];
  isAdmin: boolean;
  emailVerifiedByGoogle: boolean;
  firebaseClaims?: VerifiedFirebaseClaims;
  firebaseIdToken?: string;
};

const preAuthenticatedGuestCache = new WeakMap<Request, GuestAuthSuccess>();

export async function authenticateGuestRequest(
  req: Request,
  db: SiteDatabase
): Promise<GuestAuthSuccess | { ok: false; status: number; error: string; blocked?: boolean }> {
  const cachedAuth = preAuthenticatedGuestCache.get(req);
  if (cachedAuth) {
    if (isAccountBlocked(cachedAuth.account)) {
      return { ok: false, status: 403, error: formatAccountBlockedError(cachedAuth.account), blocked: true };
    }
    return cachedAuth;
  }
  const bearerToken = extractBearerToken(req);
  if (bearerToken) {
    return authenticateGuestToken(bearerToken, db);
  }
  const cookieToken = extractCookieGuestSessionToken(req);
  if (cookieToken) {
    const isReadMethod = req.method === 'GET' || req.method === 'HEAD';
    const hasCustomHeader = Boolean(req.headers['x-requested-with']);
    if (isReadMethod || (verifySameOrigin(req) && hasCustomHeader)) {
      return authenticateGuestToken(cookieToken, db);
    }
  }
  return { ok: false, status: 401, error: 'Потрібно увійти в акаунт гостя.' };
}

export function createBlockedAccountGuardMiddleware(): express.RequestHandler {
  return async (req: Request, res: Response, next) => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      next();
      return;
    }
    if (req.path === '/api/guest/logout' || req.path.startsWith('/api/author')) {
      next();
      return;
    }

    const headerGuestToken =
      typeof req.headers['x-guest-token'] === 'string' ? req.headers['x-guest-token'].trim() : '';
    const bearerToken = extractBearerToken(req);
    const cookieToken = extractCookieGuestSessionToken(req);
    const candidateToken = bearerToken || headerGuestToken || cookieToken;
    if (!candidateToken) {
      next();
      return;
    }

    try {
      const db = ensureDatabase();
      const auth = await authenticateGuestTokenFast(candidateToken, db);
      if (!auth.ok && auth.blocked) {
        clearGuestSessionCookie(req, res);
        res.status(403).json({ error: auth.error, blocked: true });
        return;
      }
    } catch {
      // Ignore transient lookup errors and let downstream route handle authentication
    }
    next();
  };
}

export function createAuthenticatedGuestPreBodyMiddleware(): express.RequestHandler {
  return async (req: Request, res: Response, next) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    const db = ensureDatabase();
    const authResult = await authenticateGuestRequest(req, db);
    if (!authResult.ok) {
      if (authResult.blocked) {
        clearGuestSessionCookie(req, res);
      }
      res.status(authResult.status).json({
        error: authResult.error,
        ...(authResult.blocked ? { blocked: true } : {}),
      });
      return;
    }
    preAuthenticatedGuestCache.set(req, authResult);
    next();
  };
}

export async function tryAuthenticateOptionalGuest(
  req: Request,
  db: SiteDatabase
): Promise<{
  account: GuestAccountRecord;
  provider: GuestUser['provider'];
  isAdmin: boolean;
  emailVerifiedByGoogle: boolean;
  firebaseClaims?: VerifiedFirebaseClaims;
  firebaseIdToken?: string;
} | null> {
  const bearerToken = extractBearerToken(req);
  if (bearerToken) {
    const result = await authenticateGuestToken(bearerToken, db);
    return result.ok ? result : null;
  }
  const cookieToken = extractCookieGuestSessionToken(req);
  if (cookieToken) {
    const isReadMethod = req.method === 'GET' || req.method === 'HEAD';
    const hasCustomHeader = Boolean(req.headers['x-requested-with']);
    if (isReadMethod || (verifySameOrigin(req) && hasCustomHeader)) {
      const result = await authenticateGuestToken(cookieToken, db);
      return result.ok ? result : null;
    }
  }
  return null;
}

export function registerAuthRoutes(
  app: express.Express,
  deps: {
    createBadgeLookup: (db: SiteDatabase) => UserBadgesLookup;
    getBroadcastGlobalChatRefresh: () => ((db: SiteDatabase) => void) | null;
  }
): void {
  const pinSetLimiter = createEndpointRateLimiter(
    'erl:pin-set',
    15,
    10 * 60 * 1000,
    'Забагато спроб зміни ПІН-коду. Спробуйте трохи пізніше.'
  );
  const pinLoginLimiter = createEndpointRateLimiter(
    'erl:pin-login',
    20,
    10 * 60 * 1000,
    'Забагато спроб входу за ПІН-кодом. Зачекайте кілька хвилин або увійдіть через Google.'
  );

  // Check current user's verified role
  app.get('/api/auth/role', async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.json({ isAdmin: false, role: 'guest', email: null });
      return;
    }
    try {
      const claims = await verifyFirebaseIdToken(token);
      const isAdmin = isVerifiedAdminClaims(claims);
      if (claims?.uid && claims.emailVerified && claims.email && isPostgresActiveRuntime()) {
        await getOrCreateUser(claims.uid, claims.email, claims.name, claims.picture).catch(() => {});
      }
      if (isAdmin && claims?.uid) {
        recordVerifiedAdminToken(token, claims);
        if (!isPostgresActiveRuntime()) {
          const db = ensureDatabase();
          if (shouldHydrateCatalogFromFirestore(db)) {
            const hadPublic = await hydratePublicCatalogFromFirestore(db);
            const hadSecrets = await hydrateAdminSecretsFromFirestore(db, token, {
              onTelegramBotToken: applyCloudTelegramBotToken,
            });
            if (hadPublic || hadSecrets) {
              saveDatabase(db, {
                slices: hadPublic
                  ? ['meta', 'poems', 'prose', 'blog', 'products', 'songs']
                  : ['meta'],
              });
            }
            if (cloudSyncState.cloudConfigVerification === 'verified_absent') {
              queueDatabaseSyncToFirestore(db, token, claims.uid);
            }
          } else {
            markCatalogAuthoritativeFromSqlite();
          }
        }
      }
      res.json({
        isAdmin,
        role: isAdmin ? 'admin' : 'guest',
        email: claims?.email || null,
      });
    } catch {
      res.json({ isAdmin: false, role: 'guest', email: null });
    }
  });

  // Track authenticated user's active time on site
  const userHeartbeatLastMs = new Map<string, number>();
  const userTimeCloudSyncLastMs = new Map<string, number>();

  app.post(
    '/api/users/time-heartbeat',
    express.text({ type: 'text/plain', limit: '16kb' }),
    async (req: Request, res: Response) => {
      if (!verifySameOrigin(req)) {
        res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
        return;
      }

      let body = req.body as unknown;
      if (typeof body === 'string') {
        try {
          body = JSON.parse(body);
        } catch {
          res.status(400).json({ error: 'Invalid payload' });
          return;
        }
      }
      if (!body || typeof body !== 'object') {
        res.status(400).json({ error: 'Invalid payload' });
        return;
      }

      const { seconds, guestToken } = body as {
        seconds?: number;
        guestToken?: string;
      };

      const rawSec = Math.round(Number(seconds) || 0);
      if (rawSec <= 0) {
        res.status(200).json({ ok: true, creditedSeconds: 0 });
        return;
      }

      const db = ensureDatabase();
      let account: GuestAccountRecord | undefined;
      let firebaseUidForSync: string | undefined;
      let firebaseTokenForSync: string | undefined;

      const bearer =
        extractBearerToken(req) ||
        (typeof guestToken === 'string' && guestToken.trim() ? guestToken.trim() : null);

      if (!bearer) {
        res.status(200).json({ ok: true, creditedSeconds: 0 });
        return;
      }

      const sessionPayload = verifyGuestSessionToken(bearer);
      if (sessionPayload) {
        account = findGuestAccountForSessionPayload(db, sessionPayload);
      } else {
        try {
          const claims = await verifyFirebaseIdToken(bearer);
          if (claims && claims.emailVerified && claims.email) {
            account = findOrCreateGoogleGuestAccount(db, claims).account;
            firebaseUidForSync = claims.uid;
            firebaseTokenForSync = bearer;
          }
        } catch {
          account = undefined;
        }
      }

      if (!account) {
        res.status(200).json({ ok: true, creditedSeconds: 0 });
        return;
      }
      if (isAccountBlocked(account)) {
        clearGuestSessionCookie(req, res);
        res.status(403).json({ error: formatAccountBlockedError(account), blocked: true });
        return;
      }

      const nowMs = Date.now();
      const prevMs = userHeartbeatLastMs.get(account.uid);
      const maxWallDelta =
        typeof prevMs === 'number'
          ? Math.max(2, Math.ceil((nowMs - prevMs) / 1000) + 5)
          : 60;
      const credited = Math.max(0, Math.min(rawSec, 180, maxWallDelta));

      userHeartbeatLastMs.set(account.uid, nowMs);
      if (userHeartbeatLastMs.size > 5000) {
        const entries = Array.from(userHeartbeatLastMs.entries()).sort((a, b) => a[1] - b[1]);
        for (const [k] of entries.slice(0, entries.length - 3000)) {
          userHeartbeatLastMs.delete(k);
        }
      }

      if (credited > 0) {
        account.totalTimeSeconds = Math.max(0, Math.round(account.totalTimeSeconds || 0)) + credited;
        account.lastSeenAt = new Date(nowMs).toISOString();
        saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 5000, slices: ['community'] });

        if (!isPostgresActiveRuntime() && firebaseUidForSync && firebaseTokenForSync) {
          const prevSyncMs = userTimeCloudSyncLastMs.get(firebaseUidForSync) || 0;
          if (nowMs - prevSyncMs >= 55_000) {
            userTimeCloudSyncLastMs.set(firebaseUidForSync, nowMs);
            void syncPublicUserProfileToFirestore(
              {
                firebaseUid: firebaseUidForSync,
                guestUid: account.uid,
                displayName: account.displayName,
                photoUrl: account.photoUrl,
                likedPoemIds: account.likedPoemIds,
                ...(Array.isArray(account.likedSongIds) ? { likedSongIds: account.likedSongIds } : {}),
                totalTimeSeconds: account.totalTimeSeconds,
                purchasesCount: account.purchasesCount,
                donorChatText: account.donorChatText,
              },
              firebaseTokenForSync
            );
          }
        }
      }

      res.status(200).json({
        ok: true,
        creditedSeconds: credited,
        totalTimeSeconds: account.totalTimeSeconds || 0,
      });
    }
  );

  // Guest Google Sign-In session sync
  app.post('/api/guest/google-session', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Відсутній токен авторизації Google.' });
      return;
    }
    try {
      const claims = await verifyFirebaseIdToken(token);
      if (!claims || !claims.email) {
        res.status(401).json({ error: 'Не вдалося підтвердити Google-акаунт.' });
        return;
      }
      if (!claims.emailVerified) {
        res.status(401).json({ error: 'Електронна пошта цього Google-акаунту не підтверджена.' });
        return;
      }
      if (isPostgresActiveRuntime()) {
        await getOrCreateUser(claims.uid, claims.email, claims.name, claims.picture);
      }
      const db = ensureDatabase();
      if (!isPostgresActiveRuntime() && !cloudSyncState.publicHydrated && shouldHydrateCatalogFromFirestore(db)) {
        const hadPublic = await hydratePublicCatalogFromFirestore(db);
        if (hadPublic) {
          saveDatabase(db, { slices: ['meta', 'poems', 'prose', 'blog', 'products', 'songs'] });
        }
      } else if (!isPostgresActiveRuntime() && !shouldHydrateCatalogFromFirestore(db)) {
        markCatalogAuthoritativeFromSqlite();
      }
      const { account } = findOrCreateGoogleGuestAccount(db, claims);
      if (isAccountBlocked(account)) {
        clearGuestSessionCookie(req, res);
        res.status(403).json({ error: formatAccountBlockedError(account), blocked: true });
        return;
      }
      const hydratedFromFs = !isPostgresActiveRuntime()
        ? await hydrateAccountLikesFromFirestoreIfNeeded(
            db,
            account,
            claims.uid,
            token,
            { force: true }
          )
        : false;

      const rawFallbackLikes = (req.body as { fallbackLikedPoemIds?: unknown } | undefined)
        ?.fallbackLikedPoemIds;
      if (
        !hydratedFromFs &&
        (!account.likedPoemIds || account.likedPoemIds.length === 0) &&
        !account.likedUpdatedAt &&
        Array.isArray(rawFallbackLikes) &&
        rawFallbackLikes.length > 0
      ) {
        const validPoemIds = new Set(db.poems.map((p) => p.id));
        const restoredLikes = Array.from(
          new Set(
            rawFallbackLikes.filter(
              (id): id is string => typeof id === 'string' && validPoemIds.has(id)
            )
          )
        ).slice(0, 500);
        if (restoredLikes.length > 0) {
          account.likedPoemIds = restoredLikes;
          account.likedUpdatedAt = new Date().toISOString();
          account.updatedAt = account.likedUpdatedAt;
          saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 1500, slices: ['community'] });
          if (!isPostgresActiveRuntime()) {
            syncCloudPoemLikesForUid(claims.uid, restoredLikes);
            void syncGuestLikesToFirestore(
              {
                firebaseUid: claims.uid,
                email: account.email,
                displayName: account.displayName,
                likedPoemIds: restoredLikes,
                ...(Array.isArray(account.likedSongIds) ? { likedSongIds: account.likedSongIds } : {}),
                photoUrl: account.photoUrl,
                guestUid: account.uid,
                totalTimeSeconds: account.totalTimeSeconds,
                purchasesCount: account.purchasesCount,
                donorChatText: account.donorChatText,
              },
              token
            ).then((ok) => {
              if (ok) hydratedGuestLikesUids.add(claims.uid);
            });
            void syncUserPoemLikeEntriesToFirestore(
              { firebaseUid: claims.uid, likedPoemIds: restoredLikes },
              token
            );
          }
        }
      } else if (!isPostgresActiveRuntime()) {
        void syncPublicUserProfileToFirestore(
          {
            firebaseUid: claims.uid,
            guestUid: account.uid,
            displayName: account.displayName,
            photoUrl: account.photoUrl,
            likedPoemIds: account.likedPoemIds,
            ...(Array.isArray(account.likedSongIds) ? { likedSongIds: account.likedSongIds } : {}),
            totalTimeSeconds: account.totalTimeSeconds,
            purchasesCount: account.purchasesCount,
            donorChatText: account.donorChatText,
          },
          token
        );
      }

      const isAdmin = isVerifiedAdminClaims(claims);
      if (isAdmin) {
        recordVerifiedAdminToken(token, claims);
      }
      const sessionToken = issueGuestSessionToken(account, 'google', 'google');
      setGuestSessionCookie(req, res, sessionToken);
      res.json({
        user: sanitizeGuestUser(account, 'google', sessionToken, deps.createBadgeLookup(db)),
        isAdmin,
        role: isAdmin ? 'admin' : 'guest',
      });
    } catch {
      res.status(401).json({ error: 'Помилка перевірки Google-сесії.' });
    }
  });

  // Restore remembered guest session transparently from HttpOnly cookie
  app.get('/api/guest/session', async (req: Request, res: Response) => {
    const cookieToken = extractCookieGuestSessionToken(req);
    const bearerToken = extractBearerToken(req);
    const token = bearerToken || cookieToken;
    if (!token) {
      res.json({ authenticated: false, user: null });
      return;
    }
    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);
    const authResult = await authenticateGuestToken(token, db);
    if (!authResult.ok) {
      if (authResult.blocked) {
        clearGuestSessionCookie(req, res);
        res.status(403).json({
          authenticated: false,
          user: null,
          blocked: true,
          error: authResult.error,
        });
        return;
      }
      if (cookieToken && !bearerToken) {
        const verifiedPayload = verifyGuestSessionToken(cookieToken);
        if (!verifiedPayload || db.guestAccounts.length > 0) {
          clearGuestSessionCookie(req, res);
        }
      }
      res.json({ authenticated: false, user: null });
      return;
    }
    const account = authResult.account;
    account.lastSeenAt = new Date().toISOString();
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 5000, slices: ['community'] });
    const freshSessionToken = issueGuestSessionToken(
      account,
      'google',
      authResult.emailVerifiedByGoogle ? 'google' : 'pin'
    );
    setGuestSessionCookie(req, res, freshSessionToken);
    const requiresGoogleForAdmin =
      !authResult.firebaseClaims && isAdminEmailAddress(account.email);
    res.json({
      authenticated: true,
      user: sanitizeGuestUser(
        account,
        'google',
        freshSessionToken,
        deps.createBadgeLookup(db)
      ),
      isAdmin: Boolean(authResult.firebaseClaims && authResult.isAdmin),
      requiresGoogleForAdmin,
    });
  });

  // Clear remembered HttpOnly session cookie on explicit logout
  app.post('/api/guest/logout', (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    clearGuestSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Set or update 4-digit PIN
  app.post('/api/guest/pin/set', pinSetLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    const db = ensureDatabase();
    const authResult = await authenticateGuestRequest(req, db);
    if (!authResult.ok) {
      res.status(authResult.status).json({ error: authResult.error });
      return;
    }

    const ipHash = getClientIpHash(req);
    const rate = checkRateLimit(`pin-set:${authResult.account.uid}:${ipHash}`, 15, 10 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Забагато спроб зміни ПІН-коду. Спробуйте трохи пізніше.' });
      return;
    }

    const { pin, currentPin } = req.body as { pin?: unknown; currentPin?: unknown };
    if (!isValidSecurePasscode(pin)) {
      res.status(400).json({ error: 'ПІН-код має складатися щонайменше з 6 цифр.' });
      return;
    }

    const account = authResult.account;
    const alreadyHasPin = Boolean(account.pinHash && account.pinSalt);
    if (alreadyHasPin && !authResult.firebaseClaims) {
      if (!isValidSecurePasscode(currentPin) || !verifyGuestPinHash(currentPin as string, account.pinHash!, account.pinSalt!)) {
        res.status(401).json({ error: 'Неправильний поточний ПІН-код.' });
        return;
      }
    }

    const { pinHash, pinSalt } = hashGuestPin(pin);
    const nowIso = new Date().toISOString();
    account.pinHash = pinHash;
    account.pinSalt = pinSalt;
    account.pinFailedAttempts = 0;
    delete account.pinLockedUntil;
    delete account.pinFailedAttemptsByIp;
    delete account.pinDailyFailedTimestamps;
    account.pinUpdatedAt = nowIso;
    account.updatedAt = nowIso;
    saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['community'] });

    const freshSessionToken = issueGuestSessionToken(
      account,
      'google',
      authResult.emailVerifiedByGoogle ? 'google' : 'pin'
    );
    setGuestSessionCookie(req, res, freshSessionToken);

    res.json({
      ok: true,
      user: sanitizeGuestUser(account, 'google', freshSessionToken, deps.createBadgeLookup(db)),
    });
  });

  // Disable PIN for current account
  app.delete('/api/guest/pin', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    const db = ensureDatabase();
    const authResult = await authenticateGuestRequest(req, db);
    if (!authResult.ok) {
      res.status(authResult.status).json({ error: authResult.error });
      return;
    }

    const account = authResult.account;
    delete account.pinHash;
    delete account.pinSalt;
    delete account.pinFailedAttempts;
    delete account.pinLockedUntil;
    delete account.pinFailedAttemptsByIp;
    delete account.pinDailyFailedTimestamps;
    delete account.pinUpdatedAt;
    account.updatedAt = new Date().toISOString();
    saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['community'] });

    const freshSessionToken = issueGuestSessionToken(
      account,
      'google',
      authResult.emailVerifiedByGoogle ? 'google' : 'pin'
    );
    setGuestSessionCookie(req, res, freshSessionToken);

    res.json({
      ok: true,
      user: sanitizeGuestUser(account, 'google', freshSessionToken, deps.createBadgeLookup(db)),
    });
  });

  // Quick PIN sign-in with per-IP + account lockout tracking
  app.post('/api/guest/pin-login', pinLoginLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const { uid, email, pin } = req.body as { uid?: unknown; email?: unknown; pin?: unknown };
    const cleanUid = typeof uid === 'string' ? uid.trim() : '';
    const cleanEmail = normalizeEmailAddress(email);

    if ((!cleanUid && !cleanEmail) || !isValidSecurePasscode(pin)) {
      res.status(400).json({ error: 'Введіть ПІН-код (найменше 6 цифр).' });
      return;
    }

    const db = ensureDatabase();
    await ensureAllPublicStateHydrated(db);

    const account = db.guestAccounts.find(
      (acc) =>
        (cleanUid && (acc.uid === cleanUid || acc.googleUid === cleanUid)) ||
        (cleanEmail && acc.email.toLowerCase() === cleanEmail)
    );

    if (!account) {
      res.status(401).json({
        error: 'Швидкий ПІН-вхід для цього акаунту не налаштовано. Увійдіть через Google.',
      });
      return;
    }
    if (isAccountBlocked(account)) {
      clearGuestSessionCookie(req, res);
      res.status(403).json({
        error: formatAccountBlockedError(account),
        blocked: true,
      });
      return;
    }
    if (!account.pinHash || !account.pinSalt) {
      res.status(401).json({
        error: 'Швидкий ПІН-вхід для цього акаунту не налаштовано. Увійдіть через Google.',
      });
      return;
    }

    const ipHash = getClientIpHash(req);
    const nowMs = Date.now();

    if (account.pinLockedUntil) {
      const accountLockedUntilMs = Date.parse(account.pinLockedUntil);
      if (Number.isFinite(accountLockedUntilMs) && accountLockedUntilMs > nowMs) {
        const retryAfterSec = Math.max(1, Math.ceil((accountLockedUntilMs - nowMs) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json({
          error:
            'Швидкий ПІН-вхід для цього акаунту тимчасово вимкнено на 24 години через перевищення ліміту невдалих спроб. Увійдіть через Google.',
          retryAfterSec,
          lockedUntil: account.pinLockedUntil,
          pinTemporarilyDisabled: true,
        });
        return;
      }
      delete account.pinLockedUntil;
      delete account.pinDailyFailedTimestamps;
      account.pinFailedAttempts = 0;
    }

    const dailyFailures = prunePinDailyFailures(account, nowMs);

    if (!account.pinFailedAttemptsByIp) {
      account.pinFailedAttemptsByIp = {};
    }
    const ipRecord = account.pinFailedAttemptsByIp[ipHash] || { count: 0 };

    if (ipRecord.lockedUntil) {
      const lockedUntilMs = Date.parse(ipRecord.lockedUntil);
      if (Number.isFinite(lockedUntilMs) && lockedUntilMs > nowMs) {
        const retryAfterSec = Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000));
        const mins = Math.ceil(retryAfterSec / 60);
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json({
          error: `ПІН-вхід з вашої IP-адреси тимчасово заблоковано на ${mins} хв через невдалі спроби. Використайте вхід через Google.`,
          retryAfterSec,
          lockedUntil: ipRecord.lockedUntil,
        });
        return;
      }
      ipRecord.count = 0;
      delete ipRecord.lockedUntil;
    }

    const isPinValid = verifyGuestPinHash(pin as string, account.pinHash, account.pinSalt);
    if (!isPinValid) {
      dailyFailures.push(nowMs);
      account.pinDailyFailedTimestamps = dailyFailures;
      account.pinFailedAttempts = dailyFailures.length;

      ipRecord.count = (ipRecord.count || 0) + 1;
      account.pinFailedAttemptsByIp[ipHash] = ipRecord;

      if (dailyFailures.length >= PIN_ACCOUNT_MAX_DAILY_FAILED_ATTEMPTS) {
        const accountLockIso = new Date(nowMs + PIN_ACCOUNT_DAILY_WINDOW_MS).toISOString();
        account.pinLockedUntil = accountLockIso;
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['community'] });
        const retryAfterSec = Math.ceil(PIN_ACCOUNT_DAILY_WINDOW_MS / 1000);
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json({
          error:
            'Перевищено добовий ліміт невдалих спроб для акаунту. Швидкий ПІН-вхід тимчасово вимкнено на 24 години — увійдіть через Google.',
          retryAfterSec,
          lockedUntil: accountLockIso,
          pinTemporarilyDisabled: true,
          attemptsRemaining: 0,
        });
        return;
      }

      if (ipRecord.count >= PIN_MAX_FAILED_ATTEMPTS) {
        const lockIso = new Date(nowMs + PIN_LOCKOUT_MS).toISOString();
        ipRecord.lockedUntil = lockIso;
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['community'] });
        res.setHeader('Retry-After', String(Math.ceil(PIN_LOCKOUT_MS / 1000)));
        res.status(429).json({
          error: 'Забагато невірних спроб з цієї IP-адреси. ПІН-вхід заблоковано на 15 хвилин — увійдіть через Google.',
          retryAfterSec: Math.ceil(PIN_LOCKOUT_MS / 1000),
          lockedUntil: lockIso,
          attemptsRemaining: 0,
        });
        return;
      }
      saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 1500, slices: ['community'] });
      const ipRemaining = Math.max(0, PIN_MAX_FAILED_ATTEMPTS - ipRecord.count);
      const dailyRemaining = Math.max(0, PIN_ACCOUNT_MAX_DAILY_FAILED_ATTEMPTS - dailyFailures.length);
      const attemptsRemaining = Math.min(ipRemaining, dailyRemaining);
      res.status(401).json({
        error: `Невірний ПІН-код. Залишилось спроб: ${attemptsRemaining}.`,
        attemptsRemaining,
      });
      return;
    }

    delete account.pinFailedAttemptsByIp[ipHash];
    account.pinFailedAttempts = 0;
    delete account.pinLockedUntil;
    delete account.pinDailyFailedTimestamps;
    account.lastSeenAt = new Date().toISOString();
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 3000, slices: ['community'] });

    const sessionToken = issueGuestSessionToken(account, 'google', 'pin');
    setGuestSessionCookie(req, res, sessionToken);
    const isAdmin = isAdminEmailAddress(account.email);
    const requiresGoogleForAdmin = isAdmin;

    res.json({
      user: sanitizeGuestUser(account, 'google', sessionToken, deps.createBadgeLookup(db)),
      sessionToken,
      isAdmin,
      requiresGoogleForAdmin,
      role: isAdmin ? 'admin' : 'guest',
    });
  });

  const isSafeAvatarUrl = (raw: string): boolean => {
    if (!raw) return true;
    if (raw.length > 500) return false;
    if (raw.includes('..') || raw.includes('\\')) return false;
    if (/^\/(uploads|src\/assets|assets)\/[^\s]+$/i.test(raw)) return true;
    try {
      const parsed = new URL(raw);
      return parsed.protocol === 'https:';
    } catch {
      return false;
    }
  };

  const rememberAccountUploadedAvatar = (account: GuestAccountRecord, url: string) => {
    if (!url || !url.startsWith('/uploads/')) return;
    const existing = Array.isArray(account.uploadedAvatars) ? account.uploadedAvatars : [];
    account.uploadedAvatars = [url, ...existing.filter((item) => item !== url)].slice(0, 24);
  };

  const collectSelectableAvatarPhotos = async (
    db: SiteDatabase,
    account: GuestAccountRecord,
    isAdminSession: boolean
  ): Promise<string[]> => {
    const seen = new Set<string>();
    const result: string[] = [];
    const addUrl = async (raw?: string | null) => {
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      if (!trimmed || !isSafeAvatarUrl(trimmed)) return;
      if (trimmed.startsWith('/uploads/')) {
        const rawName = trimmed.slice('/uploads/'.length).split('?')[0];
        const safeName = path.basename(rawName);
        const localPath = safeName ? resolveConfinedFilePath(UPLOADS_DIR, safeName) : null;
        if (localPath && missingUploadCache.has(safeName)) {
          const exists = await fs.promises
            .access(localPath, fs.constants.F_OK)
            .then(() => true)
            .catch(() => false);
          if (!exists) {
            return;
          }
        }
      }
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    };

    await addUrl(account.photoUrl);
    for (const u of account.uploadedAvatars ?? []) {
      await addUrl(u);
    }
    await addUrl(account.googlePhotoUrl);

    for (const sub of db.poemSubmissions ?? []) {
      if (
        sub.authorUid === account.uid ||
        (account.googleUid && sub.authorUid === account.googleUid)
      ) {
        await addUrl(sub.imageUrl);
      }
    }
    for (const sub of db.proseSubmissions ?? []) {
      if (
        sub.authorUid === account.uid ||
        (account.googleUid && sub.authorUid === account.googleUid)
      ) {
        for (const img of sub.moodboardUrls ?? []) {
          await addUrl(img);
        }
      }
    }

    for (const u of db.authorPhotos ?? []) {
      await addUrl(u);
    }
    await addUrl(db.authorPhotoUrl);

    if (isAdminSession || isAdminEmailAddress(account.email)) {
      try {
        const dirEntries = await fs.promises.readdir(UPLOADS_DIR);
        const imageEntries = dirEntries.filter((name) => /\.(jpg|jpeg|png|webp|gif)$/i.test(name));
        const filesWithMtime = await Promise.all(
          imageEntries.map(async (name) => {
            const fullPath = resolveConfinedFilePath(UPLOADS_DIR, name);
            let mtimeMs = 0;
            if (fullPath) {
              try {
                mtimeMs = (await fs.promises.stat(fullPath)).mtimeMs;
              } catch {
                mtimeMs = 0;
              }
            }
            return { name, mtimeMs };
          })
        );
        const sortedFiles = filesWithMtime.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 60);
        for (const f of sortedFiles) {
          await addUrl(`/uploads/${f.name}`);
        }
      } catch {
        // Ignore directory read error
      }
    }

    return result.slice(0, 80);
  };

  const avatarUploadLimiter = createEndpointRateLimiter(
    'erl:avatar-upload',
    20,
    10 * 60 * 1000,
    'Забагато завантажень аватара. Зачекайте кілька хвилин.'
  );

  app.get('/api/guest/avatar-photos', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const authResult = await authenticateGuestRequest(req, db);
    if (!authResult.ok) {
      res.status(authResult.status).json({ error: authResult.error });
      return;
    }
    const photos = await collectSelectableAvatarPhotos(db, authResult.account, authResult.isAdmin);
    res.json({ photos });
  });

  app.post('/api/guest/upload-avatar', avatarUploadLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    const db = ensureDatabase();
    const authResult = await authenticateGuestRequest(req, db);
    if (!authResult.ok) {
      res.status(authResult.status).json({ error: authResult.error });
      return;
    }

    const { dataUrl } = req.body as { dataUrl?: unknown };
    if (!dataUrl || typeof dataUrl !== 'string') {
      res.status(400).json({ error: 'Файл зображення не передано.' });
      return;
    }

    const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/i);
    if (!match) {
      res.status(400).json({ error: 'Підтримуються лише зображення PNG, JPG, WEBP або GIF.' });
      return;
    }

    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.byteLength === 0 || buffer.byteLength > 6 * 1024 * 1024) {
      res.status(400).json({ error: 'Розмір зображення не повинен перевищувати 6 МБ.' });
      return;
    }

    let processedBuffer = buffer;
    try {
      processedBuffer = await sharp(buffer, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize(320, 320, { fit: 'cover', position: 'centre' })
        .jpeg({ quality: 88, progressive: true })
        .toBuffer();
    } catch {
      res.status(400).json({ error: 'Не вдалося обробити зображення. Спробуйте інший файл.' });
      return;
    }

    ensureDataDirectories();
    const filename = `avatar-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.jpg`;
    const destPath = resolveConfinedFilePath(UPLOADS_DIR, filename);
    if (!destPath) {
      res.status(400).json({ error: 'Неприпустиме ім’я файлу.' });
      return;
    }
    await fs.promises.writeFile(destPath, processedBuffer);
    missingUploadCache.delete(filename);

    let cloudSynced = false;
    if (isPostgresActiveRuntime()) {
      cloudSynced = await saveMediaAssetPostgres('uploads', filename, processedBuffer, 'image/jpeg').catch(() => false);
    } else {
      cloudSynced = await uploadMediaFileToGcs('uploads', filename, processedBuffer, 'image/jpeg');
      try {
        const fsToken =
          authResult.firebaseIdToken ||
          (authResult.isAdmin ? getCachedAdminToken()?.token : undefined) ||
          undefined;
        const fsSynced = await saveMediaAssetToFirestore(filename, 'image/jpeg', processedBuffer, fsToken, {
          ownerUid: authResult.firebaseClaims?.uid,
        });
        cloudSynced = cloudSynced || fsSynced;
      } catch {
        // Ignore Firestore secondary upload failure if GCS succeeded
      }
    }

    const nextUrl = `/uploads/${filename}`;
    authResult.account.photoUrl = nextUrl;
    authResult.account.customAvatar = true;
    rememberAccountUploadedAvatar(authResult.account, nextUrl);
    authResult.account.updatedAt = new Date().toISOString();

    saveDatabase(db, { flushDelayMs: 500, bumpCatalogRevision: true, slices: ['community'] });
    const broadcastFn = deps.getBroadcastGlobalChatRefresh();
    if (broadcastFn) {
      broadcastFn(db);
    }

    if (!isPostgresActiveRuntime() && authResult.firebaseClaims && authResult.firebaseIdToken) {
      void syncGuestLikesToFirestore(
        {
          firebaseUid: authResult.firebaseClaims.uid,
          email: authResult.account.email,
          displayName: authResult.account.displayName,
          likedPoemIds: Array.isArray(authResult.account.likedPoemIds)
            ? authResult.account.likedPoemIds
            : [],
          ...(Array.isArray(authResult.account.likedSongIds)
            ? { likedSongIds: authResult.account.likedSongIds }
            : {}),
          photoUrl: authResult.account.photoUrl,
          guestUid: authResult.account.uid,
          totalTimeSeconds: authResult.account.totalTimeSeconds,
          purchasesCount: authResult.account.purchasesCount,
          donorChatText: authResult.account.donorChatText,
        },
        authResult.firebaseIdToken
      );
    }

    const badgeLookup = deps.createBadgeLookup(db);
    const token = extractBearerToken(req) || undefined;
    res.status(201).json({
      url: nextUrl,
      cloudSynced,
      user: sanitizeGuestUser(authResult.account, authResult.provider, token, badgeLookup),
      isAdmin: authResult.isAdmin,
      photos: collectSelectableAvatarPhotos(db, authResult.account, authResult.isAdmin),
    });
  });

  // Update guest profile
  app.post('/api/guest/profile', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    const db = ensureDatabase();
    const authResult = await authenticateGuestRequest(req, db);
    if (!authResult.ok) {
      res.status(authResult.status).json({ error: authResult.error });
      return;
    }
    const { displayName, photoUrl, donorChatText } = req.body as {
      displayName?: string;
      photoUrl?: string;
      donorChatText?: string;
    };
    const cleanName = typeof displayName === 'string' ? displayName.trim().slice(0, 80) : '';
    const hasPhotoUpdate = typeof photoUrl === 'string';
    const cleanPhoto = hasPhotoUpdate ? photoUrl.trim() : undefined;

    if (hasPhotoUpdate && cleanPhoto !== undefined && !isSafeAvatarUrl(cleanPhoto)) {
      res.status(400).json({ error: 'Неприпустиме посилання на фото аватара.' });
      return;
    }

    if (cleanName) {
      authResult.account.displayName = cleanName;
    }
    let photoChanged = false;
    if (hasPhotoUpdate) {
      const nextPhoto = cleanPhoto || undefined;
      photoChanged = authResult.account.photoUrl !== nextPhoto;
      authResult.account.photoUrl = nextPhoto;
      authResult.account.customAvatar = true;
      if (nextPhoto) {
        rememberAccountUploadedAvatar(authResult.account, nextPhoto);
      }
    }

    const badgeLookup = deps.createBadgeLookup(db);
    const liveBadges = badgeLookup.get(authResult.account.uid, authResult.account.displayName);
    let donorTextUpdated = false;
    if (typeof donorChatText === 'string' && liveBadges?.donorRank && liveBadges.donorRank <= 3) {
      const normalizedDonorText = donorChatText.replace(/\s+/g, ' ').trim().slice(0, 80);
      authResult.account.donorChatText = normalizedDonorText || undefined;
      donorTextUpdated = true;
    }

    authResult.account.updatedAt = new Date().toISOString();
    saveDatabase(db, {
      flushDelayMs: 1000,
      bumpCatalogRevision: photoChanged,
      slices: ['community'],
    });
    const broadcastFn = deps.getBroadcastGlobalChatRefresh();
    if ((donorTextUpdated || photoChanged) && broadcastFn) {
      broadcastFn(db);
    }

    if (!isPostgresActiveRuntime() && authResult.firebaseClaims && authResult.firebaseIdToken) {
      void syncGuestLikesToFirestore(
        {
          firebaseUid: authResult.firebaseClaims.uid,
          email: authResult.account.email,
          displayName: authResult.account.displayName,
          likedPoemIds: Array.isArray(authResult.account.likedPoemIds)
            ? authResult.account.likedPoemIds
            : [],
          ...(Array.isArray(authResult.account.likedSongIds)
            ? { likedSongIds: authResult.account.likedSongIds }
            : {}),
          photoUrl: authResult.account.photoUrl,
          guestUid: authResult.account.uid,
          totalTimeSeconds: authResult.account.totalTimeSeconds,
          purchasesCount: authResult.account.purchasesCount,
          donorChatText: authResult.account.donorChatText,
        },
        authResult.firebaseIdToken
      );
    }

    const token = extractBearerToken(req) || undefined;
    res.json({
      user: sanitizeGuestUser(authResult.account, authResult.provider, token, badgeLookup),
      isAdmin: authResult.isAdmin,
    });
  });

  // Persist seen section item IDs on authenticated guest account so nav badges never reappear across sessions/deploys
  app.post('/api/guest/seen-sections', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    const db = ensureDatabase();
    const authResult = await authenticateGuestRequest(req, db);
    if (!authResult.ok) {
      res.status(authResult.status).json({ error: authResult.error });
      return;
    }

    const TRACKED_KEYS = ['poetry', 'prose', 'blog', 'store'] as const;
    type TrackedKey = (typeof TRACKED_KEYS)[number];
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      section?: unknown;
      itemIds?: unknown;
      seen?: unknown;
    };

    const existingSeen =
      authResult.account.seenSectionItems && typeof authResult.account.seenSectionItems === 'object'
        ? authResult.account.seenSectionItems
        : {};
    const nextSeen: Partial<Record<TrackedKey, string[]>> = {};
    let changed = false;

    const incomingPatch: Partial<Record<TrackedKey, unknown[]>> = {};
    if (body.seen && typeof body.seen === 'object') {
      const seenObj = body.seen as Record<string, unknown>;
      for (const key of TRACKED_KEYS) {
        if (Array.isArray(seenObj[key])) {
          incomingPatch[key] = seenObj[key] as unknown[];
        }
      }
    }
    if (typeof body.section === 'string' && TRACKED_KEYS.includes(body.section as TrackedKey) && Array.isArray(body.itemIds)) {
      incomingPatch[body.section as TrackedKey] = body.itemIds;
    }

    for (const key of TRACKED_KEYS) {
      const prevArr = Array.isArray(existingSeen[key]) ? existingSeen[key]! : [];
      const addArr = Array.isArray(incomingPatch[key]) ? incomingPatch[key]! : [];
      const prevSet = new Set(prevArr);
      const merged = [...prevArr];
      for (const rawId of addArr) {
        if (typeof rawId !== 'string') continue;
        const clean = rawId.trim().slice(0, 128);
        if (!clean || prevSet.has(clean)) continue;
        prevSet.add(clean);
        merged.push(clean);
        changed = true;
      }
      if (merged.length > 0) {
        nextSeen[key] = merged.slice(-2000);
      }
    }

    if (changed) {
      authResult.account.seenSectionItems = nextSeen;
      authResult.account.updatedAt = new Date().toISOString();
      saveDatabase(db, {
        flushDelayMs: 1000,
        slices: ['community'],
      });
    }

    res.json({
      ok: true,
      seenSectionItems: authResult.account.seenSectionItems ?? nextSeen,
    });
  });

  // Delete guest account & personal data while anonymizing payment/donation history
  app.delete('/api/guest/account', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const db = ensureDatabase();
    const authResult = await authenticateGuestRequest(req, db);
    if (!authResult.ok) {
      res.status(authResult.status).json({ error: authResult.error });
      return;
    }

    const account = authResult.account;
    if (authResult.isAdmin || isAdminEmailAddress(account.email)) {
      res.status(403).json({
        error: 'Акаунт адміністратора сайту не можна видалити через кабінет користувача.',
      });
      return;
    }

    const confirmText =
      typeof (req.body as { confirmText?: unknown } | undefined)?.confirmText === 'string'
        ? (req.body as { confirmText: string }).confirmText.trim()
        : '';
    if (confirmText !== 'ВИДАЛИТИ') {
      res.status(400).json({
        error: 'Для видалення акаунту введіть слово ВИДАЛИТИ.',
      });
      return;
    }

    const targetUids = new Set<string>(
      [account.uid, account.googleUid, authResult.firebaseClaims?.uid].filter(
        (v): v is string => typeof v === 'string' && v.trim().length > 0
      )
    );
    const emailNorm = normalizeEmailAddress(account.email);
    const emailHash = emailNorm
      ? crypto.createHash('sha256').update(`dankiv-email-lookup-v1:${emailNorm}`).digest('hex')
      : null;
    const savedLikedPoemIds = Array.isArray(account.likedPoemIds) ? [...account.likedPoemIds] : [];
    const savedFirebaseUid = authResult.firebaseClaims?.uid || account.googleUid;

    const dirtySlices = new Set<DbSliceKey>(['community']);
    const dirtyOrderCodes: string[] = [];
    let anonymizedOrdersCount = 0;
    let anonymizedDonationsCount = 0;
    let chatMessagesModified = false;

    // 1. Anonymize financial order records without deleting transaction history
    if (Array.isArray(db.orders)) {
      for (const order of db.orders) {
        if (!order || !order.orderCode) continue;
        const matchesUid = Boolean(order.guestUid && targetUids.has(order.guestUid));
        const matchesHash = Boolean(emailHash && order.buyerEmailHash === emailHash);
        const matchesEmail = Boolean(
          emailNorm && typeof order.buyerEmail === 'string' && order.buyerEmail.trim().toLowerCase() === emailNorm
        );
        if (!matchesUid && !matchesHash && !matchesEmail) continue;

        delete order.guestUid;
        delete order.buyerEmailMasked;
        delete order.buyerEmailHash;
        delete order.shipping;
        delete order.encryptedPii;
        delete order.piiLocked;
        order.buyerName = 'Видалений акаунт';
        order.buyerNameMasked = 'Видалений акаунт';
        order.buyerEmail = '';
        if (Array.isArray(order.items)) {
          for (const item of order.items) {
            if (item && 'shippingSummary' in item) {
              delete item.shippingSummary;
            }
          }
        }
        dirtyOrderCodes.push(order.orderCode);
        anonymizedOrdersCount += 1;
      }
    }

    // 2. Anonymize donation records while preserving financial amounts and transaction IDs
    if (Array.isArray(db.donations)) {
      for (const don of db.donations) {
        if (!don || !don.guestUid || !targetUids.has(don.guestUid)) continue;
        delete don.guestUid;
        delete don.photoUrl;
        don.displayName = 'Видалений користувач';
        don.isAnonymous = true;
        anonymizedDonationsCount += 1;
      }
    }

    // 3. Anonymize Monobank invoice and jar intent rows
    try {
      if (isPostgresActiveRuntime()) {
        await anonymizeUserPaymentRecordsPostgres(Array.from(targetUids), emailNorm);
      } else {
        anonymizeUserPaymentRecordsSqlite(Array.from(targetUids), emailNorm);
      }
    } catch {
      // Non-fatal if tables are empty in minimal test context
    }

    // 4. Record tombstone hashes to block Firestore publicProfile re-hydration
    const hashAccountUid = (uid: string): string =>
      crypto.createHash('sha256').update(`dankiv-deleted-account-v1:${uid.trim()}`).digest('hex');
    const deletedHashes = new Set<string>(
      Array.isArray(db.deletedAccountHashes) ? db.deletedAccountHashes : []
    );
    for (const uid of targetUids) {
      deletedHashes.add(hashAccountUid(uid));
    }
    db.deletedAccountHashes = Array.from(deletedHashes).slice(-2000);

    // 5. Collect avatar filenames uploaded by this account before removing account record
    const candidateAvatarUrls = new Set<string>(
      [
        account.photoUrl,
        ...(Array.isArray(account.uploadedAvatars) ? account.uploadedAvatars : []),
      ].filter((u): u is string => typeof u === 'string' && u.startsWith('/uploads/'))
    );

    // 6. Remove guest account record(s)
    db.guestAccounts = (db.guestAccounts || []).filter(
      (acc) => !targetUids.has(acc.uid) && !(acc.googleUid && targetUids.has(acc.googleUid))
    );

    // 7. Clear poem likes cache and song likes
    for (const uid of targetUids) {
      syncCloudPoemLikesForUid(uid, []);
      hydratedGuestLikesUids.delete(uid);
      if (db.userReadNotificationIds && uid in db.userReadNotificationIds) {
        delete db.userReadNotificationIds[uid];
        dirtySlices.add('meta');
      }
      if (db.userDeletedNotificationIds && uid in db.userDeletedNotificationIds) {
        delete db.userDeletedNotificationIds[uid];
        dirtySlices.add('meta');
      }
    }
    if (db.songLikes && typeof db.songLikes === 'object') {
      let songLikesChanged = false;
      for (const [songId, likedUids] of Object.entries(db.songLikes)) {
        if (!Array.isArray(likedUids)) continue;
        const filtered = likedUids.filter((u) => !targetUids.has(u));
        if (filtered.length !== likedUids.length) {
          db.songLikes[songId] = filtered;
          songLikesChanged = true;
        }
      }
      if (songLikesChanged) {
        dirtySlices.add('songs');
      }
    }

    // 8. Delete private personal feedback & contact messages
    if (Array.isArray(db.feedback)) {
      db.feedback = db.feedback.filter(
        (item) =>
          !(item?.guestUid && targetUids.has(item.guestUid)) &&
          !(item?.firebaseUid && targetUids.has(item.firebaseUid))
      );
    }
    if (emailNorm && Array.isArray(db.contactMessages)) {
      db.contactMessages = db.contactMessages.filter(
        (msg) => normalizeEmailAddress(msg?.contact) !== emailNorm
      );
    }

    // 9. Scrub user PII (name/avatar) from chat messages, reviews, and community works
    if (Array.isArray(db.chatMessages)) {
      for (const msg of db.chatMessages) {
        if (msg && targetUids.has(msg.authorUid)) {
          msg.authorName = 'Видалений користувач';
          delete msg.authorPhotoUrl;
          chatMessagesModified = true;
        }
        if (msg?.replyTo && targetUids.has(msg.replyTo.authorUid)) {
          msg.replyTo.authorName = 'Видалений користувач';
        }
      }
    }
    for (const reviewList of [db.reviews, db.recentRatings]) {
      if (!Array.isArray(reviewList)) continue;
      for (const rev of reviewList) {
        if (rev && targetUids.has(rev.authorUid)) {
          rev.authorName = 'Видалений користувач';
          delete rev.authorPhotoUrl;
          dirtySlices.add('products');
        }
      }
    }
    if (Array.isArray(db.poemSubmissions)) {
      const before = db.poemSubmissions.length;
      db.poemSubmissions = db.poemSubmissions.filter((sub) => {
        const owns =
          targetUids.has(sub.authorUid) || Boolean(sub.guestUid && targetUids.has(sub.guestUid));
        if (!owns) return true;
        if (sub.status === 'approved') {
          sub.authorName = 'Видалений користувач';
          delete sub.authorPhotoUrl;
          delete sub.guestUid;
          return true;
        }
        return false;
      });
      if (db.poemSubmissions.length !== before || db.poemSubmissions.some((s) => s.authorName === 'Видалений користувач')) {
        dirtySlices.add('poems');
      }
    }
    if (Array.isArray(db.proseSubmissions)) {
      const before = db.proseSubmissions.length;
      db.proseSubmissions = db.proseSubmissions.filter((sub) => {
        const owns =
          targetUids.has(sub.authorUid) || Boolean(sub.guestUid && targetUids.has(sub.guestUid));
        if (!owns) return true;
        if (sub.status === 'approved') {
          sub.authorName = 'Видалений користувач';
          delete sub.authorPhotoUrl;
          delete sub.guestUid;
          return true;
        }
        return false;
      });
      if (db.proseSubmissions.length !== before || db.proseSubmissions.some((s) => s.authorName === 'Видалений користувач')) {
        dirtySlices.add('prose');
      }
    }
    for (const poem of db.poems || []) {
      if (poem.authorUid && targetUids.has(poem.authorUid)) {
        poem.authorName = 'Видалений користувач';
        delete poem.authorPhotoUrl;
        dirtySlices.add('poems');
      }
    }
    for (const work of db.prose || []) {
      if (work.authorUid && targetUids.has(work.authorUid)) {
        work.authorName = 'Видалений користувач';
        delete work.authorPhotoUrl;
        dirtySlices.add('prose');
      }
    }

    // 10. Delete orphaned uploaded avatar files owned solely by this user
    for (const avatarUrl of candidateAvatarUrls) {
      const isReferencedElsewhere =
        db.authorPhotoUrl === avatarUrl ||
        (db.authorPhotos || []).includes(avatarUrl) ||
        (db.guestAccounts || []).some(
          (acc) => acc.photoUrl === avatarUrl || (acc.uploadedAvatars || []).includes(avatarUrl)
        ) ||
        (db.poems || []).some((p) => p.imageUrl === avatarUrl || p.authorPhotoUrl === avatarUrl) ||
        (db.prose || []).some(
          (w) => w.authorPhotoUrl === avatarUrl || (w.moodboardUrls || []).includes(avatarUrl)
        ) ||
        (db.blog || []).some((b) => b.coverImage === avatarUrl) ||
        (db.products || []).some((p) => p.coverImage === avatarUrl) ||
        (db.poemSubmissions || []).some((s) => s.imageUrl === avatarUrl || s.authorPhotoUrl === avatarUrl) ||
        (db.proseSubmissions || []).some(
          (s) => s.authorPhotoUrl === avatarUrl || (s.moodboardUrls || []).includes(avatarUrl)
        ) ||
        (db.reviews || []).some((r) => r.authorPhotoUrl === avatarUrl) ||
        (db.chatMessages || []).some((m) => m.authorPhotoUrl === avatarUrl);
      if (isReferencedElsewhere) continue;

      const rawName = avatarUrl.slice('/uploads/'.length).split('?')[0];
      const safeName = path.basename(rawName);
      if (!safeName) continue;
      const localPath = resolveConfinedFilePath(UPLOADS_DIR, safeName);
      if (localPath) {
        await fs.promises.unlink(localPath).catch(() => {});
      }
      if (isPostgresActiveRuntime()) {
        void deleteMediaAssetPostgres('uploads', safeName).catch(() => false);
      } else {
        void deleteMediaFileFromGcs('uploads', safeName).catch(() => false);
      }
    }

    saveDatabase(db, {
      bumpCatalogRevision: true,
      flushDelayMs: 0,
      slices: Array.from(dirtySlices),
      ...(dirtyOrderCodes.length > 0 ? { ordersDirty: dirtyOrderCodes } : {}),
    });

    if (chatMessagesModified) {
      const broadcastFn = deps.getBroadcastGlobalChatRefresh();
      if (broadcastFn) {
        broadcastFn(db);
      }
    }

    if (!isPostgresActiveRuntime() && savedFirebaseUid) {
      void deleteGuestAccountFromFirestore({
        firebaseUid: savedFirebaseUid,
        likedPoemIds: savedLikedPoemIds,
        idToken: authResult.firebaseIdToken,
        adminToken: getCachedAdminToken()?.token,
      });
    }

    clearGuestSessionCookie(req, res);
    res.json({
      ok: true,
      anonymizedOrdersCount,
      anonymizedDonationsCount,
    });
  });
}
