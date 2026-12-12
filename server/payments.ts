import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import type {
  DonorRecord,
  GuestAccountRecord,
  RawProseWork,
  RawStoreProduct,
  SiteDatabase,
} from './seedData.ts';
import {
  getEffectivePriceUah,
  getProseDiscountCalculation,
  isPhysicalProduct,
  type EncryptedPaymentEnvelope,
  type EncryptedPiiEnvelope,
  type OrderRecord,
  type PaymentSummary,
  type PurchasedAccess,
  type ShippingDetails,
} from '../src/types.ts';
import {
  DATA_DIR,
  EBOOKS_DIR,
  PROSE_PDF_DIR,
  bumpCatalogRevision,
  checkRateLimit,
  clearFlushedPendingFirestoreSync,
  createEndpointRateLimiter,
  enqueuePendingFirestoreSync,
  ensureDataDirectories,
  ensureDatabase,
  getClientIpHash,
  registerPostPostgresHydrateHook,
  resolveConfinedFilePath,
  resolveProseAccessMode,
  saveDatabase,
  verifySameOrigin,
} from './db.ts';
import { emitProductionAlert, reportProductionError } from './monitoring.ts';
import {
  authenticateAdminRequest,
  authenticateGuestRequest,
  ensureAllPublicStateHydrated,
  extractBearerToken,
  getCachedAdminToken,
  isVerifiedAdminClaims,
  tryAuthenticateOptionalGuest,
  verifyFirebaseIdToken,
} from './auth.ts';
import {
  cloudSyncState,
  hydrateAdminOrdersFromFirestore,
  hydrateAdminSecretsFromFirestore,
  hydrateCommunityStateFromFirestore,
  hydratePaymentIntentsFromFirestore,
  hydrateSingleAuthorizedProse,
  isFirestorePersistenceActive,
  isFirestoreQuotaBlocked,
  loadPrivateMediaAssetFromFirestore,
  syncAdminMonobankStateToFirestore,
  syncDonationToFirestore,
  syncGuestAccountToFirestore,
  syncOrderToFirestore,
  syncPaymentIntentToFirestore,
  syncPublicUserProfileToFirestore,
  type FirestorePaymentJarIntent,
} from './firestoreSync.ts';
import {
  applyHydratedInvoiceRecord,
  ensurePendingInvoicesLoaded,
  ensurePendingInvoicesLoadedAsync,
  getMonobankPersonalToken,
  getMonobankToken,
  getPaymentStateStatusRank,
  paymentSessions,
  pendingMonobankProseInvoices,
  pendingMonobankStoreInvoices,
  persistPendingInvoicesAsync,
  schedulePaymentStateFirestoreSync,
  type PendingMonobankStoreInvoice,
} from './paymentState.ts';
import {
  getMonobankJarIntentSqlite,
  listActivePendingDonationJarIntentsSqlite,
  listActivePendingPurchaseJarIntentsSqlite,
  listAllMonobankJarIntentsSqlite,
  purgeExpiredMonobankInvoicesSqlite,
  purgeExpiredMonobankJarIntentsSqlite,
  purgeExpiredPaymentSessionsSqlite,
  upsertMonobankJarIntentSqlite,
  type SqliteMonobankJarIntent,
} from './sqliteStore.ts';
import {
  isPostgresActiveRuntime,
  listAllActivePendingJarIntentsPostgres,
  loadMediaAssetPostgres,
  purgeExpiredMonobankInvoicesPostgres,
  purgeExpiredMonobankJarIntentsPostgres,
  upsertMonobankJarIntentPostgres,
} from './postgresStore.ts';
import { sendOrderReceiptEmailIfNeeded } from './mailer.ts';
import { verifyTelegramSubscriberForRequest } from '../src/api/telegramBot.ts';
import { appendSystemNewsMessage } from './chat.ts';

const DEV_VAULT_KEY_FILE = path.join(DATA_DIR, '.dev-vault-key');
const ORDER_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function getOrderVaultKey(): Buffer {
  const envSecret = process.env.PAYMENT_ENCRYPTION_KEY?.trim();
  if (process.env.NODE_ENV === 'production') {
    if (!envSecret || envSecret === 'MY_PAYMENT_ENCRYPTION_KEY' || envSecret.length < 16) {
      console.error('CRITICAL: PAYMENT_ENCRYPTION_KEY must be configured with a secure secret (>= 16 chars) in production.');
      process.exit(1);
    }
    return crypto.scryptSync(envSecret, 'dankiv-order-vault-v1', 32);
  }

  if (envSecret && envSecret !== 'MY_PAYMENT_ENCRYPTION_KEY') {
    return crypto.scryptSync(envSecret, 'dankiv-order-vault-v1', 32);
  }

  try {
    ensureDataDirectories();
    if (fs.existsSync(DEV_VAULT_KEY_FILE)) {
      const stored = fs.readFileSync(DEV_VAULT_KEY_FILE, 'utf-8').trim();
      if (stored.length >= 32) {
        return crypto.scryptSync(stored, 'dankiv-order-vault-v1', 32);
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(DEV_VAULT_KEY_FILE, generated, { encoding: 'utf-8', mode: 0o600 });
    console.warn('WARNING: PAYMENT_ENCRYPTION_KEY not set. Generated persistent development vault key in data/.dev-vault-key.');
    return crypto.scryptSync(generated, 'dankiv-order-vault-v1', 32);
  } catch {
    const generated = crypto.randomBytes(32).toString('hex');
    return crypto.scryptSync(generated, 'dankiv-order-vault-v1', 32);
  }
}

export function getOrderHmacKey(): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      getOrderVaultKey(),
      Buffer.from('dankiv-hmac-salt-v1', 'utf8'),
      Buffer.from('order-integrity-v1', 'utf8'),
      32
    )
  );
}

export function hashBuyerEmailLookup(email: string): string {
  return crypto
    .createHash('sha256')
    .update(`dankiv-email-lookup-v1:${email.trim().toLowerCase()}`)
    .digest('hex');
}

export function maskPersonName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Гість';
  return parts
    .map((part) => (part.length <= 1 ? `${part}***` : `${part[0]}${'•'.repeat(Math.min(4, part.length - 1))}`))
    .join(' ');
}

export function maskEmailAddress(email: string): string {
  const clean = email.trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  const maskedLocal = local.length <= 1 ? `${local}***` : `${local[0]}***${local.length > 3 ? local.slice(-1) : ''}`;
  return `${maskedLocal}@${domain}`;
}

export interface EncryptedPiiPayload {
  buyerName: string;
  buyerEmail: string;
  shipping?: ShippingDetails;
}

export function encryptOrderPii(payload: EncryptedPiiPayload, orderCode: string): EncryptedPiiEnvelope {
  const key = getOrderVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`order-pii:${orderCode}`, 'utf8'));
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    alg: 'AES-256-GCM',
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    ciphertext: encrypted.toString('base64url'),
  };
}

export function decryptOrderPii(envelope: EncryptedPiiEnvelope, orderCode: string): EncryptedPiiPayload | null {
  try {
    const key = getOrderVaultKey();
    const iv = Buffer.from(envelope.iv, 'base64url');
    const tag = Buffer.from(envelope.tag, 'base64url');
    const ciphertext = Buffer.from(envelope.ciphertext, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(`order-pii:${orderCode}`, 'utf8'));
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return JSON.parse(decrypted) as EncryptedPiiPayload;
  } catch {
    return null;
  }
}

export function signOrderReceipt(params: {
  orderCode: string;
  transactionId: string;
  totalUah: number;
  paidAt: string;
  cardLast4?: string;
}): string {
  const canonical = `${params.orderCode}|${params.transactionId}|${params.totalUah}|${params.paidAt}|${params.cardLast4 || ''}`;
  return crypto.createHmac('sha256', getOrderHmacKey()).update(canonical, 'utf8').digest('hex');
}

export function verifyOrderReceipt(order: OrderRecord): boolean {
  const sig = order.payment?.receiptSignature;
  const txId = order.payment?.transactionId;
  const paidAt = order.payment?.paidAt;
  if (!sig || !txId || !paidAt) return false;
  const expected = signOrderReceipt({
    orderCode: order.orderCode,
    transactionId: txId,
    totalUah: order.totalUah,
    paidAt,
    cardLast4: order.payment?.cardLast4,
  });
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

export function generateHighEntropyOrderCode(db: SiteDatabase): string {
  const generateChunk = (len: number) => {
    const bytes = crypto.randomBytes(len);
    let out = '';
    for (let i = 0; i < len; i++) {
      out += ORDER_CODE_ALPHABET[bytes[i] % ORDER_CODE_ALPHABET.length];
    }
    return out;
  };
  let code = `AD-${generateChunk(4)}-${generateChunk(4)}`;
  while (db.orders.some((o) => o.orderCode.toLowerCase() === code.toLowerCase())) {
    code = `AD-${generateChunk(4)}-${generateChunk(4)}`;
  }
  return code;
}

export function purgeExpiredPaymentSessions(): void {
  if (isPostgresActiveRuntime()) return;
  purgeExpiredPaymentSessionsSqlite();
}

export interface DecryptedPaymentAssertion {
  sessionId: string;
  nonce: string;
  amountUah: number;
  method: 'card' | 'apple_google_pay' | 'monobank';
  cardBrand?: string;
  cardLast4?: string;
  cardFingerprint?: string;
  buyerName: string;
  buyerEmail: string;
  shipping?: Partial<ShippingDetails>;
  clientIssuedAt?: string;
}

export type MonobankInvoiceStatus =
  | 'created'
  | 'processing'
  | 'hold'
  | 'success'
  | 'failure'
  | 'reversed'
  | 'expired';

let cachedMonobankPubKey: { pem: string; fetchedAtMs: number } | null = null;

export function purgeExpiredMonobankInvoices(): void {
  if (isPostgresActiveRuntime()) {
    void purgeExpiredMonobankInvoicesPostgres().catch(() => {});
    return;
  }
  purgeExpiredMonobankInvoicesSqlite();
}

export function getServerPublicBaseUrl(req: Request): string {
  const envUrl = (process.env.APP_URL || '').trim();
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/+$/, '');
  }
  const rawHost = (req.get('x-forwarded-host') || req.get('host') || 'localhost:3000')
    .split(',')[0]
    .trim();
  const protoHeader = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  return `${protoHeader}://${rawHost}`;
}

export async function getMonobankWebhookPubKey(token: string): Promise<string | null> {
  const now = Date.now();
  if (cachedMonobankPubKey && now - cachedMonobankPubKey.fetchedAtMs < 6 * 60 * 60 * 1000) {
    return cachedMonobankPubKey.pem;
  }
  const res = await fetch('https://api.monobank.ua/api/merchant/pubkey', {
    headers: { 'X-Token': token },
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { key?: string };
  if (typeof data.key !== 'string' || !data.key.trim()) return null;
  const pem = Buffer.from(data.key.trim(), 'base64').toString('utf8');
  cachedMonobankPubKey = { pem, fetchedAtMs: now };
  return pem;
}

export async function verifyMonobankWebhookSignature(
  rawBody: Buffer | undefined,
  xSignHeader: string | undefined,
  token: string
): Promise<boolean> {
  if (!rawBody || !xSignHeader || !token) return false;
  try {
    const pubKeyPem = await getMonobankWebhookPubKey(token);
    if (!pubKeyPem) return false;
    const signature = Buffer.from(xSignHeader.trim(), 'base64');
    return crypto.verify('sha256', rawBody, pubKeyPem, signature);
  } catch {
    return false;
  }
}

export function buildPurchasedAccess(
  product: RawStoreProduct,
  orderCode: string,
  createdAt: string,
  shipping?: ShippingDetails,
  paymentTransactionId?: string
): PurchasedAccess {
  if (product.type === 'wip_gdoc') {
    return {
      productId: product.id,
      orderCode,
      title: product.title,
      type: product.type,
      purchasedAt: createdAt,
      gdocGuestUrl: product.gdocGuestUrl,
      progressLabel: product.progressLabel,
      paymentTransactionId,
    };
  }
  if (isPhysicalProduct(product.type)) {
    const carrierLabel =
      shipping?.carrier === 'nova_poshta'
        ? 'Нова Пошта'
        : shipping?.carrier === 'ukrposhta'
          ? 'Укрпошта'
          : 'Кур’єрська доставка';
    const shippingSummary = shipping ? `Доставку оформлено · ${carrierLabel}` : 'Фізичне відправлення';
    return {
      productId: product.id,
      orderCode,
      title: product.title,
      type: product.type,
      purchasedAt: createdAt,
      shippingSummary,
      paymentTransactionId,
    };
  }
  return {
    productId: product.id,
    orderCode,
    title: product.title,
    type: product.type,
    purchasedAt: createdAt,
    downloadUrl: `/api/ebooks/${encodeURIComponent(product.id)}/download?order=${encodeURIComponent(orderCode)}`,
    ebookFileName: product.ebookFileName,
    ebookFileSize: product.ebookFileSize,
    formats: product.formats,
    paymentTransactionId,
  };
}

export function hasVerifiedAccountEmail(
  account: Pick<GuestAccountRecord, 'email' | 'googleUid' | 'emailVerified'> | undefined | null
): boolean {
  if (!account?.email?.trim()) return false;
  if (account.emailVerified === false) return false;
  return account.emailVerified === true || Boolean(account.googleUid);
}

export function doesOrderBelongToGuestAccount(
  order: OrderRecord,
  account: GuestAccountRecord | undefined | null,
  options?: { allowEmailMatch?: boolean }
): boolean {
  if (!account) return false;
  if (order.guestUid) {
    if (order.guestUid === account.uid) return true;
    if (account.googleUid && order.guestUid === account.googleUid) return true;
  }
  if (options?.allowEmailMatch !== false && hasVerifiedAccountEmail(account)) {
    const normalizedEmail = account.email.trim().toLowerCase();
    const emailHash = hashBuyerEmailLookup(normalizedEmail);
    if (order.buyerEmailHash && order.buyerEmailHash === emailHash) return true;
    if (
      !order.encryptedPii &&
      order.buyerEmail?.trim().toLowerCase() === normalizedEmail
    ) {
      return true;
    }
  }
  return false;
}

export function enrichPurchasedAccessItem(
  item: PurchasedAccess,
  order: Pick<OrderRecord, 'orderCode' | 'createdAt' | 'payment'>,
  db: Pick<SiteDatabase, 'products' | 'prose'>
): PurchasedAccess {
  const orderCode = item.orderCode || order.orderCode;
  const purchasedAt = item.purchasedAt || order.payment?.paidAt || order.createdAt;
  const safeShippingSummary = item.shippingSummary
    ? item.shippingSummary.replace(/\([^)]*\)/g, '').split('·')[0].trim() || 'Доставку оформлено'
    : isPhysicalProduct(item.type)
      ? 'Доставку оформлено'
      : undefined;

  let enriched: PurchasedAccess = {
    ...item,
    orderCode,
    purchasedAt,
    ...(safeShippingSummary ? { shippingSummary: safeShippingSummary } : { shippingSummary: undefined }),
  };

  if (enriched.type === 'prose_access') {
    const targetProseId = enriched.proseId || enriched.productId;
    const work = db.prose.find((p) => p.id === targetProseId);
    if (work) {
      enriched = {
        ...enriched,
        proseId: work.id,
        title: work.title || enriched.title,
        hasPdf: Boolean(work.pdfStorageKey),
        pdfFileName: work.pdfFileName || enriched.pdfFileName,
        pdfFileSize: work.pdfFileSize ?? enriched.pdfFileSize,
      };
    }
    return enriched;
  }

  const product = db.products.find((p) => p.id === enriched.productId);
  if (enriched.type === 'ebook') {
    enriched = {
      ...enriched,
      title: product?.title || enriched.title,
      downloadUrl:
        enriched.downloadUrl ||
        (orderCode
          ? `/api/ebooks/${encodeURIComponent(enriched.productId)}/download?order=${encodeURIComponent(orderCode)}`
          : undefined),
      ebookFileName: product?.ebookFileName || enriched.ebookFileName,
      ebookFileSize: product?.ebookFileSize ?? enriched.ebookFileSize,
      formats: product?.formats || enriched.formats,
    };
  } else if (enriched.type === 'wip_gdoc') {
    enriched = {
      ...enriched,
      title: product?.title || enriched.title,
      gdocGuestUrl: product?.gdocGuestUrl || enriched.gdocGuestUrl,
      progressLabel: product?.progressLabel || enriched.progressLabel,
    };
  } else if (product?.title) {
    enriched = {
      ...enriched,
      title: product.title,
    };
  }

  return enriched;
}

export function createPendingProseOrder(
  db: SiteDatabase,
  work: RawProseWork,
  options: {
    orderCode: string;
    invoiceId: string;
    cleanName: string;
    cleanEmail: string;
    effectivePriceUah: number;
    guestUid?: string;
    providerLabel?: string;
    encryptionProtocol?: string;
  }
): OrderRecord {
  const createdAt = new Date().toISOString();
  const paymentSummary: PaymentSummary = {
    status: 'pending',
    providerLabel: options.providerLabel || 'monobank Acquiring',
    method: 'monobank',
    encryptionProtocol: options.encryptionProtocol || 'monobank Acquiring · ECDH P-256 + AES-256-GCM',
    transactionId: options.invoiceId,
    paidAt: '',
  };

  const encryptedPii = encryptOrderPii(
    {
      buyerName: options.cleanName,
      buyerEmail: options.cleanEmail,
    },
    options.orderCode
  );

  const pendingOrder: OrderRecord = {
    orderCode: options.orderCode,
    ...(options.guestUid ? { guestUid: options.guestUid } : {}),
    buyerName: maskPersonName(options.cleanName),
    buyerEmail: maskEmailAddress(options.cleanEmail),
    buyerNameMasked: maskPersonName(options.cleanName),
    buyerEmailMasked: maskEmailAddress(options.cleanEmail),
    buyerEmailHash: hashBuyerEmailLookup(options.cleanEmail),
    encryptedPii,
    createdAt,
    totalUah: options.effectivePriceUah,
    payment: paymentSummary,
    items: [],
    pendingProseId: work.id,
  };

  db.orders.unshift(pendingOrder);
  saveDatabase(db, { flushDelayMs: 0, slices: [], ordersDirty: [pendingOrder.orderCode] });
  return pendingOrder;
}

export function finalizeProsePaidOrder(
  db: SiteDatabase,
  work: RawProseWork,
  options: {
    cleanName: string;
    cleanEmail: string;
    effectivePriceUah: number;
    providerLabel: string;
    transactionId: string;
    orderCode: string;
    encryptionProtocol?: string;
    guestUid?: string;
  }
): { orderCode: string; unlockedAccess: PurchasedAccess; orderRecord: OrderRecord } {
  const existing = db.orders.find((o) => o.orderCode === options.orderCode);
  if (existing && existing.payment?.status === 'paid' && existing.items.length > 0) {
    return {
      orderCode: existing.orderCode,
      unlockedAccess: existing.items[0],
      orderRecord: existing,
    };
  }

  const paidAt = new Date().toISOString();
  const orderCode = options.orderCode;
  const receiptSignature = signOrderReceipt({
    orderCode,
    transactionId: options.transactionId,
    totalUah: options.effectivePriceUah,
    paidAt,
  });

  const paymentSummary: PaymentSummary = {
    status: 'paid',
    providerLabel: options.providerLabel,
    method: 'monobank',
    encryptionProtocol: options.encryptionProtocol || 'monobank Acquiring · ECDH P-256 + AES-256-GCM',
    receiptSignature,
    transactionId: options.transactionId,
    paidAt,
  };

  const unlockedAccess: PurchasedAccess = {
    productId: work.id,
    proseId: work.id,
    orderCode,
    title: work.title,
    type: 'prose_access',
    purchasedAt: paidAt,
    paymentTransactionId: options.transactionId,
    hasPdf: Boolean(work.pdfStorageKey),
    pdfFileName: work.pdfFileName,
    pdfFileSize: work.pdfFileSize,
  };

  let targetOrder: OrderRecord;
  if (existing) {
    if (!existing.guestUid && options.guestUid) {
      existing.guestUid = options.guestUid;
    }
    existing.payment = paymentSummary;
    existing.items = [unlockedAccess];
    delete existing.pendingProseId;
    targetOrder = existing;
  } else {
    const encryptedPii = encryptOrderPii(
      {
        buyerName: options.cleanName,
        buyerEmail: options.cleanEmail,
      },
      orderCode
    );
    targetOrder = {
      orderCode,
      ...(options.guestUid ? { guestUid: options.guestUid } : {}),
      buyerName: maskPersonName(options.cleanName),
      buyerEmail: maskEmailAddress(options.cleanEmail),
      buyerNameMasked: maskPersonName(options.cleanName),
      buyerEmailMasked: maskEmailAddress(options.cleanEmail),
      buyerEmailHash: hashBuyerEmailLookup(options.cleanEmail),
      encryptedPii,
      createdAt: paidAt,
      totalUah: options.effectivePriceUah,
      payment: paymentSummary,
      items: [unlockedAccess],
    };
    db.orders.unshift(targetOrder);
  }

  const effectiveGuestUid = targetOrder.guestUid || options.guestUid;
  if (effectiveGuestUid) {
    const acc = db.guestAccounts.find((g) => g.uid === effectiveGuestUid);
    if (acc) {
      acc.purchasesCount = Math.round(Number(acc.purchasesCount) || 0) + 1;
      acc.updatedAt = paidAt;
    }
  }

  saveDatabase(db, { flushDelayMs: 0, slices: ['community'], ordersDirty: [targetOrder.orderCode] });
  return { orderCode, unlockedAccess, orderRecord: targetOrder };
}

export function finalizePendingStoreOrder(
  db: SiteDatabase,
  pending: PendingMonobankStoreInvoice,
  paymentMeta?: {
    providerLabel?: string;
    encryptionProtocol?: string;
  }
): { orderRecord: OrderRecord; unlockedItems: PurchasedAccess[] } {
  const existing = db.orders.find((o) => o.orderCode === pending.orderCode);
  if (existing && existing.payment?.status === 'paid' && existing.items.length > 0) {
    return { orderRecord: existing, unlockedItems: existing.items };
  }

  const paidAt = new Date().toISOString();
  const matchedProducts = pending.productIds
    .map((id: string) => db.products.find((p: RawStoreProduct) => p.id === id))
    .filter((p: RawStoreProduct | undefined): p is RawStoreProduct => Boolean(p));

  const shippingFromEncrypted =
    existing?.encryptedPii
      ? decryptOrderPii(existing.encryptedPii, pending.orderCode)?.shipping
      : undefined;
  const resolvedShipping = pending.shipping || shippingFromEncrypted;

  const unlockedItems = matchedProducts.map((p: RawStoreProduct) =>
    buildPurchasedAccess(p, pending.orderCode, paidAt, resolvedShipping, pending.invoiceId)
  );

  const receiptSignature = signOrderReceipt({
    orderCode: pending.orderCode,
    transactionId: pending.invoiceId,
    totalUah: pending.amountUah,
    paidAt,
  });

  const paymentSummary: PaymentSummary = {
    status: 'paid',
    providerLabel: paymentMeta?.providerLabel || 'monobank Acquiring',
    method: 'monobank',
    encryptionProtocol:
      paymentMeta?.encryptionProtocol || 'monobank Acquiring · ECDH P-256 + AES-256-GCM',
    receiptSignature,
    transactionId: pending.invoiceId,
    paidAt,
  };

  let targetOrder: OrderRecord;
  if (existing) {
    existing.payment = paymentSummary;
    existing.items = unlockedItems;
    delete existing.pendingProductIds;
    targetOrder = existing;
  } else {
    const encryptedPii = encryptOrderPii(
      {
        buyerName: pending.buyerName,
        buyerEmail: pending.buyerEmail,
        shipping: resolvedShipping,
      },
      pending.orderCode
    );
    targetOrder = {
      orderCode: pending.orderCode,
      ...(pending.guestUid ? { guestUid: pending.guestUid } : {}),
      buyerName: maskPersonName(pending.buyerName),
      buyerEmail: maskEmailAddress(pending.buyerEmail),
      buyerNameMasked: maskPersonName(pending.buyerName),
      buyerEmailMasked: maskEmailAddress(pending.buyerEmail),
      buyerEmailHash: hashBuyerEmailLookup(pending.buyerEmail),
      encryptedPii,
      createdAt: paidAt,
      totalUah: pending.amountUah,
      payment: paymentSummary,
      items: unlockedItems,
    };
    db.orders.unshift(targetOrder);
  }

  const effectiveGuestUid = targetOrder.guestUid || pending.guestUid;
  if (effectiveGuestUid) {
    const acc = db.guestAccounts.find((g) => g.uid === effectiveGuestUid);
    if (acc) {
      acc.purchasesCount = Math.round(Number(acc.purchasesCount) || 0) + Math.max(1, unlockedItems.length);
      acc.updatedAt = paidAt;
    }
  }

  saveDatabase(db, { flushDelayMs: 0, slices: ['community'], ordersDirty: [targetOrder.orderCode] });
  return { orderRecord: targetOrder, unlockedItems };
}

export function decryptPaymentEnvelope(
  envelope: Partial<EncryptedPaymentEnvelope> | undefined,
  expectedKind: 'store' | 'prose',
  expectedItemIds: string[],
  expectedAmountUah: number
): { ok: true; payload: DecryptedPaymentAssertion } | { ok: false; status: number; error: string } {
  if (
    !envelope ||
    typeof envelope.sessionId !== 'string' ||
    !envelope.clientPublicKeyJwk ||
    typeof envelope.iv !== 'string' ||
    typeof envelope.ciphertext !== 'string'
  ) {
    return {
      ok: false,
      status: 400,
      error: 'Відсутній криптографічний конверт оплати (ECDH + AES-256-GCM). Оновіть сторінку та спробуйте знову.',
    };
  }

  const session = paymentSessions.get(envelope.sessionId);
  if (!session) {
    return { ok: false, status: 400, error: 'Платіжну сесію не знайдено або її термін дії завершився.' };
  }
  if (session.consumed) {
    return { ok: false, status: 409, error: 'Цю платіжну сесію вже використано (захист від повторного запиту).' };
  }
  if (Date.now() > session.expiresAtMs) {
    paymentSessions.delete(session.sessionId);
    return { ok: false, status: 408, error: 'Час дії платіжної сесії вийшов. Повторіть підтвердження оплати.' };
  }
  if (session.kind !== expectedKind || session.expectedAmountUah !== expectedAmountUah) {
    return { ok: false, status: 400, error: 'Сума або тип замовлення не збігаються із захищеною сесією.' };
  }
  const expectedSet = new Set(session.expectedItemIds);
  if (expectedItemIds.length !== expectedSet.size || expectedItemIds.some((id) => !expectedSet.has(id))) {
    return { ok: false, status: 400, error: 'Склад замовлення змінився. Оновіть платіжну сесію.' };
  }

  session.consumed = true;

  try {
    const clientJwk = envelope.clientPublicKeyJwk;
    if (clientJwk.kty !== 'EC' || clientJwk.crv !== 'P-256') {
      return { ok: false, status: 400, error: 'Недійсний відкритий ключ пристрою клієнта.' };
    }
    const clientPublicKey = crypto.createPublicKey({ key: clientJwk as crypto.JsonWebKey, format: 'jwk' });
    const sharedSecret = crypto.diffieHellman({
      privateKey: session.serverPrivateKey,
      publicKey: clientPublicKey,
    });
    const derivedAesKey = Buffer.from(
      crypto.hkdfSync(
        'sha256',
        sharedSecret,
        Buffer.from(session.nonce, 'utf8'),
        Buffer.from(`dankiv-e2ee-payment-v1:${session.sessionId}`, 'utf8'),
        32
      )
    );

    const rawIv = Buffer.from(envelope.iv, 'base64url');
    const rawCiphertext = Buffer.from(envelope.ciphertext, 'base64url');
    if (rawIv.length !== 12 || rawCiphertext.length <= 16) {
      return { ok: false, status: 400, error: 'Пошкоджені зашифровані дані платежу.' };
    }

    const authTag = rawCiphertext.subarray(rawCiphertext.length - 16);
    const encData = rawCiphertext.subarray(0, rawCiphertext.length - 16);
    const aad = Buffer.from(`${session.sessionId}|${session.nonce}|${session.expectedAmountUah}`, 'utf8');

    const decipher = crypto.createDecipheriv('aes-256-gcm', derivedAesKey, rawIv);
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);

    const decryptedJson = Buffer.concat([decipher.update(encData), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decryptedJson) as DecryptedPaymentAssertion;

    if (
      parsed.sessionId !== session.sessionId ||
      parsed.nonce !== session.nonce ||
      Number(parsed.amountUah) !== session.expectedAmountUah
    ) {
      return { ok: false, status: 400, error: 'Порушено цілісність платіжного підтвердження.' };
    }

    return { ok: true, payload: parsed };
  } catch {
    return {
      ok: false,
      status: 400,
      error: 'Не вдалося розшифрувати або перевірити підпис оплати. Повторіть спробу.',
    };
  }
}

export function validateMonobankPaymentAmount(paidKopecks: unknown, expectedAmountUah: number): boolean {
  const expectedKopecks = Math.max(100, Math.round(expectedAmountUah * 100));
  return typeof paidKopecks === 'number' && Number.isFinite(paidKopecks) && paidKopecks >= expectedKopecks;
}

interface LiveMonobankJarSnapshot {
  jarId: string;
  extJarId: string;
  title: string;
  ownerName: string;
  amountKopecks: number;
  goalKopecks: number | null;
  minAmountKopecks: number | null;
  closed: boolean;
  fetchedAtMs: number;
}

interface MonobankJarIntent {
  intentId: string;
  jarId: string;
  baselineKopecks: number;
  guestUid?: string;
  displayName: string;
  photoUrl?: string;
  isAnonymous?: boolean;
  ipHash: string;
  checkTokenHash?: string;
  createdAtMs: number;
  expiresAtMs: number;
  updatedAtMs?: number;
  status: 'pending' | 'credited' | 'cancelled';
  creditedAmountUah?: number;
  donationId?: string;
}

interface MonobankProseJarIntent {
  intentId: string;
  jarId: string;
  baselineKopecks: number;
  proseId: string;
  expectedAmountUah: number;
  expectedAmountKopecks: number;
  orderCode: string;
  buyerName: string;
  buyerEmail: string;
  guestUid?: string;
  ipHash: string;
  checkTokenHash?: string;
  createdAtMs: number;
  expiresAtMs: number;
  updatedAtMs?: number;
  status: 'pending' | 'paid' | 'cancelled';
  finalizedOrderCode?: string;
}

interface MonobankStoreJarIntent {
  intentId: string;
  jarId: string;
  baselineKopecks: number;
  productIds: string[];
  expectedAmountUah: number;
  expectedAmountKopecks: number;
  orderCode: string;
  buyerName: string;
  buyerEmail: string;
  guestUid?: string;
  ipHash: string;
  checkTokenHash?: string;
  createdAtMs: number;
  expiresAtMs: number;
  updatedAtMs?: number;
  status: 'pending' | 'paid' | 'cancelled';
  finalizedOrderCode?: string;
}

const DEFAULT_MONOBANK_JAR_CACHE_TTL_MS = process.env.NODE_TEST_CONTEXT ? 0 : 4000;
let monobankJarCacheTtlMs = DEFAULT_MONOBANK_JAR_CACHE_TTL_MS;
let sharedMonobankJarSnapshot: LiveMonobankJarSnapshot | null = null;
let sharedInflightMonobankJarFetch: {
  jarId: string;
  forceFresh: boolean;
  promise: Promise<LiveMonobankJarSnapshot | null>;
} | null = null;
let sharedMonobankJarBackoffUntilMs = 0;

// Module-level Monobank Jar intent caches & per-jar async mutex
const monobankJarIntents = new Map<string, MonobankJarIntent>();
const monobankProseJarIntents = new Map<string, MonobankProseJarIntent>();
const monobankStoreJarIntents = new Map<string, MonobankStoreJarIntent>();
const jarTaskQueues = new Map<string, Promise<unknown>>();
let sqliteJarIntentsLoaded = false;
let cloudPaymentIntentsHydrated = false;
let pendingPaymentIntentsHydrationPromise: Promise<boolean> | null = null;

function enqueueJarTask<T>(jarId: string, fn: () => Promise<T>): Promise<T> {
  const previous = jarTaskQueues.get(jarId) ?? Promise.resolve();
  const next = previous.then(fn, fn);
  const tail = next.then(
    () => {
      if (jarTaskQueues.get(jarId) === tail) {
        jarTaskQueues.delete(jarId);
      }
    },
    () => {
      if (jarTaskQueues.get(jarId) === tail) {
        jarTaskQueues.delete(jarId);
      }
    }
  );
  jarTaskQueues.set(jarId, tail);
  return next;
}

export function resetMonobankJarCacheForTest(): void {
  sharedMonobankJarSnapshot = null;
  sharedInflightMonobankJarFetch = null;
  sharedMonobankJarBackoffUntilMs = 0;
  personalFallbackSnapshot = null;
  lastJarFallbackWarnAtMs = 0;
}

export function resetPaymentRuntimeCaches(): void {
  monobankJarIntents.clear();
  monobankProseJarIntents.clear();
  monobankStoreJarIntents.clear();
  sqliteJarIntentsLoaded = false;
  cloudPaymentIntentsHydrated = false;
  pendingPaymentIntentsHydrationPromise = null;
}

export function setMonobankJarCacheTtlForTest(ttlMs: number): void {
  monobankJarCacheTtlMs = Math.max(0, ttlMs);
  resetMonobankJarCacheForTest();
}

// Monobank Acquiring capability detection & Personal API state
interface MonobankPersonalJarAccount {
  id: string;
  sendId: string;
  title: string;
  balance: number;
  currencyCode: number;
}

export interface MonobankPersonalStatementItem {
  id: string;
  time: number;
  description: string;
  comment?: string;
  amount: number;
  balance?: number;
  currencyCode?: number;
}

const DEFAULT_MONOBANK_PERSONAL_COOLDOWN_MS = 65_000;
let monobankPersonalCooldownMs = DEFAULT_MONOBANK_PERSONAL_COOLDOWN_MS;
let acquiringCapabilityCache: { tokenHash: string; live: boolean; checkedAtMs: number } | null = null;
let acquiringCapabilityInflight: { tokenHash: string; promise: Promise<boolean> } | null = null;

let personalClientInfoCache: {
  tokenHash: string;
  jars: MonobankPersonalJarAccount[];
  fetchedAtMs: number;
} | null = null;
let personalClientInfoBackoffUntilMs = 0;
let personalClientInfoInflight: {
  tokenHash: string;
  promise: Promise<MonobankPersonalJarAccount[] | null>;
} | null = null;

const personalStatementNextAllowedAtByJar = new Map<string, number>();
const personalStatementInflight = new Map<string, Promise<MonobankPersonalStatementItem[] | null>>();
let registeredPersonalWebhookKey: string | null = null;

function hashTokenShort(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
}

export function resetMonobankPersonalCacheForTest(): void {
  acquiringCapabilityCache = null;
  acquiringCapabilityInflight = null;
  personalClientInfoCache = null;
  personalClientInfoBackoffUntilMs = 0;
  personalClientInfoInflight = null;
  personalStatementNextAllowedAtByJar.clear();
  personalStatementInflight.clear();
  registeredPersonalWebhookKey = null;
  personalFallbackSnapshot = null;
  lastJarFallbackWarnAtMs = 0;
}

export function setMonobankPersonalCooldownForTest(cooldownMs: number): void {
  monobankPersonalCooldownMs = Math.max(0, cooldownMs);
  resetMonobankPersonalCacheForTest();
}

export async function refreshMonobankAcquiringCapability(options?: {
  forceFresh?: boolean;
}): Promise<boolean> {
  const token = getMonobankToken();
  if (!token) {
    acquiringCapabilityCache = null;
    return false;
  }
  if (process.env.MONOBANK_ALLOW_TEST_ACQUIRING === 'true') {
    return true;
  }

  const tokenHash = hashTokenShort(token);
  const now = Date.now();
  const forceFresh = options?.forceFresh === true;
  if (
    !forceFresh &&
    acquiringCapabilityCache &&
    acquiringCapabilityCache.tokenHash === tokenHash &&
    now - acquiringCapabilityCache.checkedAtMs < 15 * 60 * 1000
  ) {
    return acquiringCapabilityCache.live;
  }

  if (acquiringCapabilityInflight && acquiringCapabilityInflight.tokenHash === tokenHash) {
    return acquiringCapabilityInflight.promise;
  }

  const prevLive =
    acquiringCapabilityCache && acquiringCapabilityCache.tokenHash === tokenHash
      ? acquiringCapabilityCache.live
      : false;

  let probePromise!: Promise<boolean>;
  probePromise = (async () => {
    try {
      const res = await fetch('https://api.monobank.ua/api/merchant/details', {
        headers: { 'X-Token': token },
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { merchantId?: unknown };
        const merchantId = typeof data.merchantId === 'string' ? data.merchantId.trim() : '';
        const live = merchantId.length > 0 && !merchantId.startsWith('test_');
        acquiringCapabilityCache = { tokenHash, live, checkedAtMs: Date.now() };
        if (live !== prevLive) {
          bumpCatalogRevision();
        }
        return live;
      }
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        acquiringCapabilityCache = { tokenHash, live: false, checkedAtMs: Date.now() };
        if (prevLive) {
          bumpCatalogRevision();
        }
        return false;
      }
      acquiringCapabilityCache = {
        tokenHash,
        live: prevLive,
        checkedAtMs: Date.now() - 13 * 60 * 1000,
      };
      return prevLive;
    } catch {
      acquiringCapabilityCache = {
        tokenHash,
        live: prevLive,
        checkedAtMs: Date.now() - 13 * 60 * 1000,
      };
      return prevLive;
    } finally {
      if (acquiringCapabilityInflight?.promise === probePromise) {
        acquiringCapabilityInflight = null;
      }
    }
  })();

  acquiringCapabilityInflight = { tokenHash, promise: probePromise };
  return probePromise;
}

export function isMonobankAcquiringConfiguredCached(): boolean {
  const token = getMonobankToken();
  if (!token) return false;
  if (process.env.MONOBANK_ALLOW_TEST_ACQUIRING === 'true') return true;
  const tokenHash = hashTokenShort(token);
  if (acquiringCapabilityCache && acquiringCapabilityCache.tokenHash === tokenHash) {
    return acquiringCapabilityCache.live;
  }
  if (!process.env.NODE_TEST_CONTEXT) {
    void refreshMonobankAcquiringCapability().catch(() => {});
  }
  return false;
}

async function fetchPersonalClientInfo(
  token: string,
  options?: { forceFresh?: boolean }
): Promise<MonobankPersonalJarAccount[] | null> {
  if (!token) return null;
  const tokenHash = hashTokenShort(token);
  const now = Date.now();
  const cached =
    personalClientInfoCache && personalClientInfoCache.tokenHash === tokenHash
      ? personalClientInfoCache
      : null;

  if (!options?.forceFresh && cached && now - cached.fetchedAtMs < 12 * 60 * 60 * 1000) {
    return cached.jars;
  }
  if (now < personalClientInfoBackoffUntilMs) {
    return cached?.jars ?? null;
  }
  if (personalClientInfoInflight && personalClientInfoInflight.tokenHash === tokenHash) {
    return personalClientInfoInflight.promise;
  }

  let fetchPromise!: Promise<MonobankPersonalJarAccount[] | null>;
  fetchPromise = (async () => {
    try {
      const res = await fetch('https://api.monobank.ua/personal/client-info', {
        headers: { 'X-Token': token },
        signal: AbortSignal.timeout(7000),
      });
      if (res.status === 429) {
        personalClientInfoBackoffUntilMs = Date.now() + Math.max(monobankPersonalCooldownMs, 90_000);
        return cached?.jars ?? null;
      }
      if (!res.ok) {
        if (res.status >= 500) {
          personalClientInfoBackoffUntilMs = Date.now() + Math.max(monobankPersonalCooldownMs, 65_000);
        }
        return cached?.jars ?? null;
      }
      const data = (await res.json().catch(() => ({}))) as {
        jars?: Array<Partial<MonobankPersonalJarAccount>>;
      };
      const jars: MonobankPersonalJarAccount[] = Array.isArray(data.jars)
        ? data.jars
            .filter(
              (j): j is Partial<MonobankPersonalJarAccount> & { id: string; sendId: string } =>
                typeof j?.id === 'string' && j.id.length > 0 && typeof j?.sendId === 'string'
            )
            .map((j) => ({
              id: j.id,
              sendId: j.sendId,
              title: typeof j.title === 'string' ? j.title : 'Банка',
              balance: typeof j.balance === 'number' && Number.isFinite(j.balance) ? Math.round(j.balance) : 0,
              currencyCode: typeof j.currencyCode === 'number' ? j.currencyCode : 980,
            }))
        : [];
      personalClientInfoCache = { tokenHash, jars, fetchedAtMs: Date.now() };
      personalClientInfoBackoffUntilMs = 0;
      return jars;
    } catch {
      personalClientInfoBackoffUntilMs = Date.now() + Math.max(monobankPersonalCooldownMs, 65_000);
      return cached?.jars ?? null;
    } finally {
      if (personalClientInfoInflight?.promise === fetchPromise) {
        personalClientInfoInflight = null;
      }
    }
  })();

  personalClientInfoInflight = { tokenHash, promise: fetchPromise };
  return fetchPromise;
}

async function resolvePersonalJarAccountId(
  db: SiteDatabase,
  token: string,
  jarShortId: string
): Promise<string | null> {
  const cleanShortId = jarShortId.trim();
  if (!token || !cleanShortId) return null;
  const cachedMapped = db.monobankPersonalJarMap?.[cleanShortId];
  if (typeof cachedMapped === 'string' && cachedMapped.trim().length > 0) {
    return cachedMapped.trim();
  }
  const jars = await fetchPersonalClientInfo(token);
  if (!jars || jars.length === 0) return null;
  const matched = jars.find((j) => {
    const send = j.sendId.trim().replace(/^\/+/, '');
    return send === `jar/${cleanShortId}` || send.endsWith(`/${cleanShortId}`) || send === cleanShortId;
  });
  if (!matched) return null;
  db.monobankPersonalJarMap = {
    ...(db.monobankPersonalJarMap || {}),
    [cleanShortId]: matched.id,
  };
  saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 2500, slices: ['meta'] });
  return matched.id;
}

export async function ensurePersonalWebhookRegistered(db: SiteDatabase): Promise<boolean> {
  const token = getMonobankPersonalToken();
  if (!token || !db.monobankJarUrl) return false;
  const jarShortId = extractMonobankJarShortId(db.monobankJarUrl);
  if (!jarShortId) return false;

  const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (
    !envUrl ||
    !envUrl.startsWith('https://') ||
    envUrl.includes('MY_APP_URL') ||
    /localhost|127\.0\.0\.1/i.test(envUrl)
  ) {
    return false;
  }

  const webHookUrl = `${envUrl}/api/monobank/personal/webhook`;
  const key = `${hashTokenShort(token)}:${webHookUrl}`;
  if (registeredPersonalWebhookKey === key) return true;

  try {
    await resolvePersonalJarAccountId(db, token, jarShortId);
    const res = await fetch('https://api.monobank.ua/personal/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Token': token,
      },
      body: JSON.stringify({ webHookUrl }),
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      registeredPersonalWebhookKey = key;
      return true;
    }
    console.warn(`Monobank Personal webhook setup returned status ${res.status}`);
    return false;
  } catch {
    return false;
  }
}

async function fetchPersonalJarStatement(
  token: string,
  accountId: string,
  fromEpochSec: number
): Promise<MonobankPersonalStatementItem[] | null> {
  if (!token || !accountId) return null;
  const now = Date.now();
  const nextAllowedAt = personalStatementNextAllowedAtByJar.get(accountId) ?? 0;
  if (monobankPersonalCooldownMs > 0 && now < nextAllowedAt) {
    return null;
  }

  const existingInflight = personalStatementInflight.get(accountId);
  if (existingInflight) {
    return existingInflight;
  }

  const safeFromSec = Math.max(0, Math.floor(fromEpochSec));
  let fetchPromise!: Promise<MonobankPersonalStatementItem[] | null>;
  fetchPromise = (async () => {
    try {
      const res = await fetch(
        `https://api.monobank.ua/personal/statement/${encodeURIComponent(accountId)}/${safeFromSec}`,
        {
          headers: { 'X-Token': token },
          signal: AbortSignal.timeout(8000),
        }
      );
      if (res.status === 429) {
        personalStatementNextAllowedAtByJar.set(
          accountId,
          Date.now() + Math.max(monobankPersonalCooldownMs, 90_000)
        );
        return null;
      }
      personalStatementNextAllowedAtByJar.set(accountId, Date.now() + monobankPersonalCooldownMs);
      if (!res.ok) {
        return null;
      }
      const raw = (await res.json().catch(() => null)) as unknown;
      if (!Array.isArray(raw)) return null;
      return raw
        .filter(
          (item): item is MonobankPersonalStatementItem =>
            Boolean(item) &&
            typeof (item as MonobankPersonalStatementItem).id === 'string' &&
            typeof (item as MonobankPersonalStatementItem).time === 'number' &&
            typeof (item as MonobankPersonalStatementItem).amount === 'number'
        )
        .map((item) => ({
          id: item.id.trim(),
          time: item.time,
          description: typeof item.description === 'string' ? item.description.trim() : '',
          ...(typeof item.comment === 'string' && item.comment.trim() ? { comment: item.comment.trim() } : {}),
          amount: Math.round(item.amount),
          ...(typeof item.balance === 'number' && Number.isFinite(item.balance)
            ? { balance: Math.round(item.balance) }
            : {}),
          ...(typeof item.currencyCode === 'number' ? { currencyCode: item.currencyCode } : {}),
        }));
    } catch {
      personalStatementNextAllowedAtByJar.set(accountId, Date.now() + Math.max(monobankPersonalCooldownMs, 30_000));
      return null;
    } finally {
      if (personalStatementInflight.get(accountId) === fetchPromise) {
        personalStatementInflight.delete(accountId);
      }
    }
  })();

  personalStatementInflight.set(accountId, fetchPromise);
  return fetchPromise;
}

function extractOrderCodeFromStatementText(comment?: string, description?: string): string | null {
  const sources = [comment || '', description || ''];
  for (const src of sources) {
    const match = src.match(/(?:^|[^A-Z0-9])(AD-[A-Z0-9]{4}-[A-Z0-9]{4}|AD-[A-Z0-9]{4,})(?:[^A-Z0-9]|$)/i);
    if (match?.[1]) {
      return match[1].toUpperCase();
    }
  }
  return null;
}

function isGenericAnonymousDonorName(rawName?: string): boolean {
  const normalized = (rawName || '').replace(/\s+/g, ' ').trim().toLowerCase();
  return !normalized || normalized === 'добродій' || normalized === 'анонім';
}

function extractDonorNameFromMonobankDescription(rawDescription?: string): string {
  const trimmed = String(rawDescription || '').trim();
  if (!trimmed) return 'Анонім';
  const withoutPrefix = trimmed.replace(/^Від:\s*/i, '').trim();
  if (
    !withoutPrefix ||
    /^Поповнення/i.test(withoutPrefix) ||
    /^Переказ/i.test(withoutPrefix) ||
    /^Зарахування/i.test(withoutPrefix)
  ) {
    return 'Анонім';
  }
  return withoutPrefix.slice(0, 80);
}

const hashJarCheckToken = (token: string): string =>
  crypto.createHash('sha256').update(`dankiv-jar-check-v1:${token}`).digest('hex');

const generateJarCheckToken = (): { checkToken: string; checkTokenHash: string } => {
  const checkToken = crypto.randomBytes(18).toString('base64url');
  return { checkToken, checkTokenHash: hashJarCheckToken(checkToken) };
};

const verifyJarIntentAccess = (
  reqIpHash: string,
  intent: { ipHash: string; guestUid?: string; checkTokenHash?: string },
  rawCheckToken: unknown,
  optionalAuthUid?: string | null
): boolean => {
  if (typeof rawCheckToken === 'string' && rawCheckToken.trim() && intent.checkTokenHash) {
    const providedHash = Buffer.from(hashJarCheckToken(rawCheckToken.trim()), 'utf8');
    const expectedHash = Buffer.from(intent.checkTokenHash, 'utf8');
    if (
      providedHash.length === expectedHash.length &&
      crypto.timingSafeEqual(providedHash, expectedHash)
    ) {
      return true;
    }
  }
  if (optionalAuthUid && intent.guestUid && optionalAuthUid === intent.guestUid) {
    return true;
  }
  return intent.ipHash === reqIpHash;
};

const extractMonobankJarShortId = (rawUrl: string): string | null => {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname.toLowerCase().endsWith('monobank.ua')) return null;
    const match = parsed.pathname.match(/\/jar\/([a-zA-Z0-9_-]{3,40})/);
    return match?.[1] || null;
  } catch {
    return null;
  }
};

function computeJarMinAmountUah(snap: LiveMonobankJarSnapshot): number {
  if (typeof snap.minAmountKopecks === 'number' && snap.minAmountKopecks > 0) {
    return Math.max(1, Math.ceil(snap.minAmountKopecks / 100));
  }
  return 1;
}

const fetchWebMonobankJarSnapshot = async (
  jarUrl: string,
  options?: { forceFresh?: boolean }
): Promise<LiveMonobankJarSnapshot | null> => {
  const jarId = extractMonobankJarShortId(jarUrl);
  if (!jarId) return null;

  const forceFresh = options?.forceFresh === true;
  const now = Date.now();
  const cachedForJar =
    sharedMonobankJarSnapshot && sharedMonobankJarSnapshot.jarId === jarId
      ? sharedMonobankJarSnapshot
      : null;

  if (
    !forceFresh &&
    monobankJarCacheTtlMs > 0 &&
    cachedForJar &&
    now - cachedForJar.fetchedAtMs < monobankJarCacheTtlMs
  ) {
    return cachedForJar;
  }

  if (monobankJarCacheTtlMs > 0 && now < sharedMonobankJarBackoffUntilMs) {
    return cachedForJar;
  }

  if (
    sharedInflightMonobankJarFetch &&
    sharedInflightMonobankJarFetch.jarId === jarId &&
    (!forceFresh || sharedInflightMonobankJarFetch.forceFresh)
  ) {
    return sharedInflightMonobankJarFetch.promise;
  }

  let fetchPromise!: Promise<LiveMonobankJarSnapshot | null>;
  fetchPromise = (async () => {
    try {
      const res = await fetch('https://send.monobank.ua/api/handler', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (compatible; DankivJarSync/1.0)',
        },
        body: JSON.stringify({ c: 'hello', clientId: jarId, Pc: '1' }),
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) {
        if (monobankJarCacheTtlMs > 0 && (res.status === 429 || res.status >= 500)) {
          const retryAfterSec = Number(res.headers.get('retry-after') || 0);
          const backoffMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? Math.min(30_000, Math.round(retryAfterSec * 1000))
              : Math.max(monobankJarCacheTtlMs, 6000);
          sharedMonobankJarBackoffUntilMs = Date.now() + backoffMs;
        }
        return cachedForJar;
      }
      const data = (await res.json()) as {
        clientType?: string;
        name?: string;
        ownerName?: string;
        jarAmount?: number;
        jarGoal?: number;
        extJarId?: string;
        jarStatus?: string;
        config?: {
          minAmount?: number;
          maxAmount?: number;
        };
      };
      if (typeof data.jarAmount !== 'number' || !Number.isFinite(data.jarAmount)) {
        return cachedForJar;
      }
      const rawMin = data.config?.minAmount;
      const minAmountKopecks =
        typeof rawMin === 'number' && Number.isFinite(rawMin) && rawMin > 0
          ? Math.round(rawMin)
          : null;
      const snap: LiveMonobankJarSnapshot = {
        jarId,
        extJarId: typeof data.extJarId === 'string' ? data.extJarId : '',
        title: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : 'Банка Монобанку',
        ownerName: typeof data.ownerName === 'string' ? data.ownerName.trim() : '',
        amountKopecks: Math.max(0, Math.round(data.jarAmount)),
        goalKopecks:
          typeof data.jarGoal === 'number' && Number.isFinite(data.jarGoal) && data.jarGoal > 0
            ? Math.round(data.jarGoal)
            : null,
        minAmountKopecks,
        closed: data.jarStatus === 'CLOSED',
        fetchedAtMs: Date.now(),
      };
      sharedMonobankJarSnapshot = snap;
      sharedMonobankJarBackoffUntilMs = 0;
      return snap;
    } catch {
      if (monobankJarCacheTtlMs > 0) {
        sharedMonobankJarBackoffUntilMs = Date.now() + Math.max(monobankJarCacheTtlMs, 5000);
      }
      return cachedForJar;
    } finally {
      if (sharedInflightMonobankJarFetch?.promise === fetchPromise) {
        sharedInflightMonobankJarFetch = null;
      }
    }
  })();

  sharedInflightMonobankJarFetch = { jarId, forceFresh, promise: fetchPromise };
  return fetchPromise;
};

const WEB_SNAPSHOT_MAX_STALE_MS = 45_000;
const PERSONAL_SNAPSHOT_MAX_AGE_MS = 130_000;
let personalFallbackSnapshot: LiveMonobankJarSnapshot | null = null;
let lastJarFallbackWarnAtMs = 0;

const fetchPersonalJarSnapshot = async (
  jarId: string,
  webSnap: LiveMonobankJarSnapshot | null
): Promise<LiveMonobankJarSnapshot | null> => {
  const token = getMonobankPersonalToken();
  if (!token) return null;
  const now = Date.now();
  if (
    personalFallbackSnapshot &&
    personalFallbackSnapshot.jarId === jarId &&
    now - personalFallbackSnapshot.fetchedAtMs < monobankPersonalCooldownMs
  ) {
    return personalFallbackSnapshot;
  }
  const tokenHash = hashTokenShort(token);
  const jars = await fetchPersonalClientInfo(token, { forceFresh: true });
  const cache = personalClientInfoCache;
  // Не довіряти балансу старшому за ~2 хвилини (кеш живе під час backoff після 429/5xx).
  if (!jars || !cache || cache.tokenHash !== tokenHash || Date.now() - cache.fetchedAtMs > PERSONAL_SNAPSHOT_MAX_AGE_MS) {
    return null;
  }
  const matched = jars.find((j) => {
    const send = j.sendId.trim().replace(/^\/+/, '');
    return send === `jar/${jarId}` || send.endsWith(`/${jarId}`) || send === jarId;
  });
  if (!matched || matched.currencyCode !== 980) return null;
  personalFallbackSnapshot = {
    jarId,
    extJarId: webSnap?.extJarId || '',
    title: matched.title || webSnap?.title || 'Банка Монобанку',
    ownerName: webSnap?.ownerName || '',
    amountKopecks: Math.max(0, Math.round(matched.balance)),
    goalKopecks: webSnap?.goalKopecks ?? null,
    minAmountKopecks: webSnap?.minAmountKopecks ?? null,
    closed: webSnap?.closed ?? false,
    fetchedAtMs: cache.fetchedAtMs,
  };
  return personalFallbackSnapshot;
};

const fetchLiveMonobankJarSnapshot = async (
  jarUrl: string,
  options?: { forceFresh?: boolean }
): Promise<LiveMonobankJarSnapshot | null> => {
  const webSnap = await fetchWebMonobankJarSnapshot(jarUrl, options);
  const jarId = extractMonobankJarShortId(jarUrl);
  if (!jarId) return webSnap;
  if (webSnap && Date.now() - webSnap.fetchedAtMs < WEB_SNAPSHOT_MAX_STALE_MS) return webSnap;

  const personalSnap = await fetchPersonalJarSnapshot(jarId, webSnap);
  if (personalSnap) {
    if (Date.now() - lastJarFallbackWarnAtMs > 60_000 && !process.env.NODE_TEST_CONTEXT) {
      lastJarFallbackWarnAtMs = Date.now();
      console.warn('[monobank] send.monobank.ua snapshot unavailable/stale; using Personal API balance fallback.');
    }
    return personalSnap;
  }
  if (!webSnap && Date.now() - lastJarFallbackWarnAtMs > 60_000 && !process.env.NODE_TEST_CONTEXT) {
    lastJarFallbackWarnAtMs = Date.now();
    console.warn(
      '[monobank] Jar balance unavailable: send.monobank.ua failed and Personal API fallback is not usable ' +
        '(is MONOBANK_PERSONAL_TOKEN set and does it own this jar?).'
    );
  }
  return webSnap;
};

function shouldAdoptIncomingJarIntent(
  existing:
    | {
        status: string;
        finalizedOrderCode?: string;
        donationId?: string;
        updatedAtMs?: number;
        createdAtMs: number;
      }
    | undefined,
  incoming: {
    status: string;
    finalizedOrderCode?: string;
    donationId?: string;
    updatedAtMs?: number;
    createdAtMs: number;
  }
): boolean {
  if (!existing) return true;
  const existingRank = getPaymentStateStatusRank(
    existing.status,
    existing.finalizedOrderCode || existing.donationId
  );
  const incomingRank = getPaymentStateStatusRank(
    incoming.status,
    incoming.finalizedOrderCode || incoming.donationId
  );
  if (incomingRank !== existingRank) {
    return incomingRank > existingRank;
  }
  const existingTs = existing.updatedAtMs ?? existing.createdAtMs ?? 0;
  const incomingTs = incoming.updatedAtMs ?? incoming.createdAtMs ?? 0;
  return incomingTs > existingTs;
}

function hydrateJarIntentRowIntoMemory(
  row: SqliteMonobankJarIntent,
  options?: { persistSqlite?: boolean }
): boolean {
  if (row.kind === 'donation') {
    const existing = monobankJarIntents.get(row.intentId);
    if (!shouldAdoptIncomingJarIntent(existing, row)) return false;
    monobankJarIntents.set(row.intentId, {
      intentId: row.intentId,
      jarId: row.jarId,
      baselineKopecks: row.baselineKopecks,
      ...(row.guestUid && !row.isAnonymous ? { guestUid: row.guestUid } : {}),
      displayName: row.isAnonymous ? 'Анонім' : row.displayName || 'Анонім',
      ...(row.photoUrl && !row.isAnonymous ? { photoUrl: row.photoUrl } : {}),
      ...(row.isAnonymous ? { isAnonymous: true } : {}),
      ipHash: row.ipHash,
      ...(row.checkTokenHash ? { checkTokenHash: row.checkTokenHash } : {}),
      createdAtMs: row.createdAtMs,
      expiresAtMs: row.expiresAtMs,
      ...(typeof row.updatedAtMs === 'number' ? { updatedAtMs: row.updatedAtMs } : {}),
      status:
        row.status === 'credited' ? 'credited' : row.status === 'cancelled' ? 'cancelled' : 'pending',
      ...(row.creditedAmountUah !== undefined ? { creditedAmountUah: row.creditedAmountUah } : {}),
      ...(row.donationId ? { donationId: row.donationId } : {}),
    });
    if (options?.persistSqlite && !isPostgresActiveRuntime()) {
      try {
        upsertMonobankJarIntentSqlite(row);
      } catch (err) {
        console.error('[payments] Failed to upsert hydrated donation jar intent to SQLite:', err);
      }
    }
    return true;
  }

  if (row.kind === 'prose' && row.proseId && row.orderCode && row.buyerName && row.buyerEmail) {
    const existing = monobankProseJarIntents.get(row.intentId);
    if (!shouldAdoptIncomingJarIntent(existing, row)) return false;
    monobankProseJarIntents.set(row.intentId, {
      intentId: row.intentId,
      jarId: row.jarId,
      baselineKopecks: row.baselineKopecks,
      proseId: row.proseId,
      expectedAmountUah: Number(row.expectedAmountUah) || 0,
      expectedAmountKopecks: Number(row.expectedAmountKopecks) || 100,
      orderCode: row.orderCode,
      buyerName: row.buyerName,
      buyerEmail: row.buyerEmail,
      ...(row.guestUid ? { guestUid: row.guestUid } : {}),
      ipHash: row.ipHash,
      ...(row.checkTokenHash ? { checkTokenHash: row.checkTokenHash } : {}),
      createdAtMs: row.createdAtMs,
      expiresAtMs: row.expiresAtMs,
      ...(typeof row.updatedAtMs === 'number' ? { updatedAtMs: row.updatedAtMs } : {}),
      status: row.status === 'paid' ? 'paid' : row.status === 'cancelled' ? 'cancelled' : 'pending',
      ...(row.finalizedOrderCode ? { finalizedOrderCode: row.finalizedOrderCode } : {}),
    });
    if (options?.persistSqlite && !isPostgresActiveRuntime()) {
      try {
        upsertMonobankJarIntentSqlite(row);
      } catch (err) {
        console.error('[payments] Failed to upsert hydrated prose jar intent to SQLite:', err);
      }
    }
    return true;
  }

  if (
    row.kind === 'store' &&
    Array.isArray(row.productIds) &&
    row.productIds.length > 0 &&
    row.orderCode &&
    row.buyerName &&
    row.buyerEmail
  ) {
    const existing = monobankStoreJarIntents.get(row.intentId);
    if (!shouldAdoptIncomingJarIntent(existing, row)) return false;
    monobankStoreJarIntents.set(row.intentId, {
      intentId: row.intentId,
      jarId: row.jarId,
      baselineKopecks: row.baselineKopecks,
      productIds: row.productIds,
      expectedAmountUah: Number(row.expectedAmountUah) || 0,
      expectedAmountKopecks: Number(row.expectedAmountKopecks) || 100,
      orderCode: row.orderCode,
      buyerName: row.buyerName,
      buyerEmail: row.buyerEmail,
      ...(row.guestUid ? { guestUid: row.guestUid } : {}),
      ipHash: row.ipHash,
      ...(row.checkTokenHash ? { checkTokenHash: row.checkTokenHash } : {}),
      createdAtMs: row.createdAtMs,
      expiresAtMs: row.expiresAtMs,
      ...(typeof row.updatedAtMs === 'number' ? { updatedAtMs: row.updatedAtMs } : {}),
      status: row.status === 'paid' ? 'paid' : row.status === 'cancelled' ? 'cancelled' : 'pending',
      ...(row.finalizedOrderCode ? { finalizedOrderCode: row.finalizedOrderCode } : {}),
    });
    if (options?.persistSqlite && !isPostgresActiveRuntime()) {
      try {
        upsertMonobankJarIntentSqlite(row);
      } catch (err) {
        console.error('[payments] Failed to upsert hydrated store jar intent to SQLite:', err);
      }
    }
    return true;
  }

  return false;
}

function ensureSqliteJarIntentsLoaded(): void {
  if (isPostgresActiveRuntime() || sqliteJarIntentsLoaded) return;
  sqliteJarIntentsLoaded = true;
  try {
    const rows = listAllMonobankJarIntentsSqlite();
    for (const row of rows) {
      hydrateJarIntentRowIntoMemory(row);
    }
  } catch (err) {
    sqliteJarIntentsLoaded = false;
    console.error('[payments] Failed to load Monobank jar intents from SQLite:', err);
  }
}

export async function hydratePaymentIntentsStateFromCloud(): Promise<boolean> {
  if (isPostgresActiveRuntime()) {
    return false;
  }
  await ensurePendingInvoicesLoadedAsync();
  ensureSqliteJarIntentsLoaded();
  if (cloudPaymentIntentsHydrated) return false;
  if (pendingPaymentIntentsHydrationPromise) return pendingPaymentIntentsHydrationPromise;

  pendingPaymentIntentsHydrationPromise = (async () => {
    try {
      const res = await hydratePaymentIntentsFromFirestore();
      if (!res.ok) return false;
      cloudPaymentIntentsHydrated = true;
      let changed = false;
      for (const rec of res.records) {
        if (rec.docType === 'invoice') {
          if (applyHydratedInvoiceRecord(rec)) {
            changed = true;
          }
        } else if (rec.docType === 'jar_intent') {
          if (hydrateJarIntentRowIntoMemory(rec, { persistSqlite: true })) {
            changed = true;
          }
        }
      }
      return changed;
    } catch (err) {
      console.error('[payments] Failed to hydrate paymentIntents from Firestore:', err);
      return false;
    } finally {
      pendingPaymentIntentsHydrationPromise = null;
    }
  })();

  return pendingPaymentIntentsHydrationPromise;
}

export function isPaymentIntentsCloudHydrated(): boolean {
  return cloudPaymentIntentsHydrated;
}

registerPostPostgresHydrateHook(async () => {
  await ensurePendingInvoicesLoadedAsync().catch((err) => {
    console.error('[payments] Post-Postgres invoice load failed:', err);
  });
  try {
    const activeIntents = await listAllActivePendingJarIntentsPostgres();
    for (const row of activeIntents) {
      hydrateJarIntentRowIntoMemory(row);
    }
  } catch (err) {
    console.error('[payments] Post-Postgres jar intent hydration failed:', err);
  }
});

const cleanupExpiredMonobankIntents = () => {
  const now = Date.now();
  for (const [id, item] of monobankJarIntents.entries()) {
    if (now > item.expiresAtMs + 10 * 60 * 1000) {
      monobankJarIntents.delete(id);
    }
  }
  if (monobankJarIntents.size > 300) {
    const oldest = Array.from(monobankJarIntents.entries()).sort(
      (a, b) => a[1].createdAtMs - b[1].createdAtMs
    );
    for (const [id] of oldest.slice(0, oldest.length - 200)) {
      monobankJarIntents.delete(id);
    }
  }
  for (const [id, item] of monobankProseJarIntents.entries()) {
    if (now > item.expiresAtMs + 10 * 60 * 1000) {
      monobankProseJarIntents.delete(id);
    }
  }
  if (monobankProseJarIntents.size > 300) {
    const oldest = Array.from(monobankProseJarIntents.entries()).sort(
      (a, b) => a[1].createdAtMs - b[1].createdAtMs
    );
    for (const [id] of oldest.slice(0, oldest.length - 200)) {
      monobankProseJarIntents.delete(id);
    }
  }
  for (const [id, item] of monobankStoreJarIntents.entries()) {
    if (now > item.expiresAtMs + 10 * 60 * 1000) {
      monobankStoreJarIntents.delete(id);
    }
  }
  if (monobankStoreJarIntents.size > 300) {
    const oldest = Array.from(monobankStoreJarIntents.entries()).sort(
      (a, b) => a[1].createdAtMs - b[1].createdAtMs
    );
    for (const [id] of oldest.slice(0, oldest.length - 200)) {
      monobankStoreJarIntents.delete(id);
    }
  }
  if (isPostgresActiveRuntime()) {
    void purgeExpiredMonobankJarIntentsPostgres().catch((err) => {
      console.error('[payments] Postgres jar intent purge failed:', err);
    });
  } else {
    try {
      purgeExpiredMonobankJarIntentsSqlite();
    } catch (err) {
      console.error('[payments] SQLite jar intent purge failed:', err);
    }
  }
};

function toFirestoreJarIntentRecord(record: SqliteMonobankJarIntent): FirestorePaymentJarIntent {
  return {
    docType: 'jar_intent',
    intentId: record.intentId,
    kind: record.kind,
    jarId: record.jarId,
    baselineKopecks: record.baselineKopecks,
    ...(record.proseId ? { proseId: record.proseId } : {}),
    ...(record.productIds ? { productIds: record.productIds } : {}),
    ...(typeof record.expectedAmountUah === 'number'
      ? { expectedAmountUah: record.expectedAmountUah }
      : {}),
    ...(typeof record.expectedAmountKopecks === 'number'
      ? { expectedAmountKopecks: record.expectedAmountKopecks }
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
    createdAtMs: record.createdAtMs,
    expiresAtMs: record.expiresAtMs,
    updatedAtMs: record.updatedAtMs ?? Date.now(),
  };
}

const saveJarIntentRecord = (record: SqliteMonobankJarIntent) => {
  const withTs: SqliteMonobankJarIntent = {
    ...record,
    updatedAtMs: record.updatedAtMs ?? Date.now(),
  };
  if (isPostgresActiveRuntime()) {
    void upsertMonobankJarIntentPostgres(withTs).catch((err) => {
      console.error('[payments] Postgres jar intent upsert failed:', err);
    });
    return;
  }
  try {
    upsertMonobankJarIntentSqlite(withTs);
  } catch (err) {
    console.error('[payments] SQLite jar intent upsert failed:', err);
  }
  if (isFirestorePersistenceActive()) {
    void syncPaymentIntentToFirestore(toFirestoreJarIntentRecord(withTs)).catch((err) => {
      console.error('[payments] Async Firestore jar intent sync failed:', err);
    });
    schedulePaymentStateFirestoreSync();
  }
};

async function saveJarIntentRecordAsync(record: SqliteMonobankJarIntent): Promise<boolean> {
  const withTs: SqliteMonobankJarIntent = {
    ...record,
    updatedAtMs: record.updatedAtMs ?? Date.now(),
  };
  if (isPostgresActiveRuntime()) {
    try {
      await upsertMonobankJarIntentPostgres(withTs);
      return true;
    } catch (err) {
      console.error('[payments] Postgres jar intent upsert failed:', err);
      return false;
    }
  }
  try {
    upsertMonobankJarIntentSqlite(withTs);
  } catch (err) {
    console.error('[payments] SQLite jar intent upsert failed:', err);
    return false;
  }
  schedulePaymentStateFirestoreSync();
  if (!isFirestorePersistenceActive()) {
    return process.env.NODE_ENV !== 'production';
  }
  return syncPaymentIntentToFirestore(toFirestoreJarIntentRecord(withTs));
}

function buildDonationJarRecord(intent: MonobankJarIntent): SqliteMonobankJarIntent {
  intent.updatedAtMs = Date.now();
  return {
    intentId: intent.intentId,
    kind: 'donation',
    jarId: intent.jarId,
    baselineKopecks: intent.baselineKopecks,
    guestUid: intent.guestUid,
    displayName: intent.displayName,
    photoUrl: intent.photoUrl,
    isAnonymous: Boolean(intent.isAnonymous),
    ipHash: intent.ipHash,
    checkTokenHash: intent.checkTokenHash,
    status: intent.status,
    creditedAmountUah: intent.creditedAmountUah,
    donationId: intent.donationId,
    createdAtMs: intent.createdAtMs,
    expiresAtMs: intent.expiresAtMs,
    updatedAtMs: intent.updatedAtMs,
  };
}

const persistDonationJarIntent = (intent: MonobankJarIntent) => {
  monobankJarIntents.set(intent.intentId, intent);
  saveJarIntentRecord(buildDonationJarRecord(intent));
};

const persistDonationJarIntentAsync = async (intent: MonobankJarIntent): Promise<boolean> => {
  monobankJarIntents.set(intent.intentId, intent);
  return saveJarIntentRecordAsync(buildDonationJarRecord(intent));
};

const loadDonationJarIntent = (intentId: string): MonobankJarIntent | undefined => {
  const inMem = monobankJarIntents.get(intentId);
  if (inMem) return inMem;
  if (isPostgresActiveRuntime()) return undefined;
  const fromSqlite = getMonobankJarIntentSqlite(intentId);
  if (!fromSqlite || fromSqlite.kind !== 'donation') return undefined;
  hydrateJarIntentRowIntoMemory(fromSqlite);
  return monobankJarIntents.get(intentId);
};

function buildProseJarRecord(intent: MonobankProseJarIntent): SqliteMonobankJarIntent {
  intent.updatedAtMs = Date.now();
  return {
    intentId: intent.intentId,
    kind: 'prose',
    jarId: intent.jarId,
    baselineKopecks: intent.baselineKopecks,
    proseId: intent.proseId,
    expectedAmountUah: intent.expectedAmountUah,
    expectedAmountKopecks: intent.expectedAmountKopecks,
    orderCode: intent.orderCode,
    buyerName: intent.buyerName,
    buyerEmail: intent.buyerEmail,
    guestUid: intent.guestUid,
    ipHash: intent.ipHash,
    checkTokenHash: intent.checkTokenHash,
    status: intent.status,
    finalizedOrderCode: intent.finalizedOrderCode,
    createdAtMs: intent.createdAtMs,
    expiresAtMs: intent.expiresAtMs,
    updatedAtMs: intent.updatedAtMs,
  };
}

const persistProseJarIntent = (intent: MonobankProseJarIntent) => {
  monobankProseJarIntents.set(intent.intentId, intent);
  saveJarIntentRecord(buildProseJarRecord(intent));
};

const persistProseJarIntentAsync = async (intent: MonobankProseJarIntent): Promise<boolean> => {
  monobankProseJarIntents.set(intent.intentId, intent);
  return saveJarIntentRecordAsync(buildProseJarRecord(intent));
};

const loadProseJarIntent = (intentId: string, proseId?: string): MonobankProseJarIntent | undefined => {
  const inMem = monobankProseJarIntents.get(intentId);
  if (inMem && (!proseId || inMem.proseId === proseId)) return inMem;
  if (isPostgresActiveRuntime()) return undefined;
  const fromSqlite = getMonobankJarIntentSqlite(intentId);
  if (
    !fromSqlite ||
    fromSqlite.kind !== 'prose' ||
    !fromSqlite.proseId ||
    (proseId && fromSqlite.proseId !== proseId) ||
    !fromSqlite.orderCode ||
    !fromSqlite.buyerName ||
    !fromSqlite.buyerEmail
  ) {
    return undefined;
  }
  hydrateJarIntentRowIntoMemory(fromSqlite);
  return monobankProseJarIntents.get(intentId);
};

function buildStoreJarRecord(intent: MonobankStoreJarIntent): SqliteMonobankJarIntent {
  intent.updatedAtMs = Date.now();
  return {
    intentId: intent.intentId,
    kind: 'store',
    jarId: intent.jarId,
    baselineKopecks: intent.baselineKopecks,
    productIds: intent.productIds,
    expectedAmountUah: intent.expectedAmountUah,
    expectedAmountKopecks: intent.expectedAmountKopecks,
    orderCode: intent.orderCode,
    buyerName: intent.buyerName,
    buyerEmail: intent.buyerEmail,
    guestUid: intent.guestUid,
    ipHash: intent.ipHash,
    checkTokenHash: intent.checkTokenHash,
    status: intent.status,
    finalizedOrderCode: intent.finalizedOrderCode,
    createdAtMs: intent.createdAtMs,
    expiresAtMs: intent.expiresAtMs,
    updatedAtMs: intent.updatedAtMs,
  };
}

const persistStoreJarIntent = (intent: MonobankStoreJarIntent) => {
  monobankStoreJarIntents.set(intent.intentId, intent);
  saveJarIntentRecord(buildStoreJarRecord(intent));
};

const persistStoreJarIntentAsync = async (intent: MonobankStoreJarIntent): Promise<boolean> => {
  monobankStoreJarIntents.set(intent.intentId, intent);
  return saveJarIntentRecordAsync(buildStoreJarRecord(intent));
};

const loadStoreJarIntent = (intentId: string): MonobankStoreJarIntent | undefined => {
  const inMem = monobankStoreJarIntents.get(intentId);
  if (inMem) return inMem;
  if (isPostgresActiveRuntime()) return undefined;
  const fromSqlite = getMonobankJarIntentSqlite(intentId);
  if (
    !fromSqlite ||
    fromSqlite.kind !== 'store' ||
    !Array.isArray(fromSqlite.productIds) ||
    fromSqlite.productIds.length === 0 ||
    !fromSqlite.orderCode ||
    !fromSqlite.buyerName ||
    !fromSqlite.buyerEmail
  ) {
    return undefined;
  }
  hydrateJarIntentRowIntoMemory(fromSqlite);
  return monobankStoreJarIntents.get(intentId);
};

type OptionalGuestAuthResult = Awaited<ReturnType<typeof tryAuthenticateOptionalGuest>>;

function enqueuePaymentSyncIfNeeded(
  db: SiteDatabase,
  patch: Parameters<typeof enqueuePendingFirestoreSync>[1],
  options?: { persistMeta?: boolean }
): void {
  if (isPostgresActiveRuntime() || !isFirestorePersistenceActive()) return;
  enqueuePendingFirestoreSync(db, patch, { persistMeta: options?.persistMeta ?? false });
}

async function persistAndSyncDonationRecord(
  db: SiteDatabase,
  donation: DonorRecord,
  tokenOverride?: string
): Promise<boolean> {
  if (isPostgresActiveRuntime()) return true;
  if (!isFirestorePersistenceActive()) return process.env.NODE_ENV !== 'production';
  const syncToken = tokenOverride || getCachedAdminToken()?.token || '';
  const ok = await syncDonationToFirestore(donation, syncToken).catch(() => false);
  if (ok) {
    clearFlushedPendingFirestoreSync(db, { donationIds: [donation.id] });
    return true;
  }
  enqueuePendingFirestoreSync(db, { donationIds: [donation.id] });
  return false;
}

async function persistAndSyncMonobankState(
  db: SiteDatabase,
  tokenOverride?: string
): Promise<boolean> {
  if (isPostgresActiveRuntime()) return true;
  if (!isFirestorePersistenceActive()) return process.env.NODE_ENV !== 'production';
  const syncToken = tokenOverride || getCachedAdminToken()?.token || '';
  const ok = await syncAdminMonobankStateToFirestore(db, syncToken).catch(() => false);
  if (ok) {
    clearFlushedPendingFirestoreSync(db, { monobankDirty: true });
    return true;
  }
  enqueuePendingFirestoreSync(db, { monobankDirty: true });
  return false;
}

async function persistAndSyncOrderRecord(
  db: SiteDatabase,
  orderRecord: OrderRecord,
  targetUid?: string,
  tokenOverride?: string
): Promise<boolean> {
  if (isPostgresActiveRuntime()) return true;
  if (!isFirestorePersistenceActive()) return process.env.NODE_ENV !== 'production';
  const syncToken = tokenOverride || getCachedAdminToken()?.token || '';
  const ok = await syncOrderToFirestore(orderRecord, targetUid, syncToken).catch(() => false);
  if (ok) {
    clearFlushedPendingFirestoreSync(db, { orderCodes: [orderRecord.orderCode] });
    return true;
  }
  enqueuePendingFirestoreSync(db, { orderCodes: [orderRecord.orderCode] });
  return false;
}

async function syncFinalizedOrderToCloud(
  db: SiteDatabase,
  orderRecord: OrderRecord,
  optionalAuth?: OptionalGuestAuthResult
): Promise<boolean> {
  const tasks: Promise<boolean>[] = [];
  const targetGuestUid = orderRecord.guestUid || optionalAuth?.account.uid;
  const acc = targetGuestUid
    ? db.guestAccounts.find((g) => g.uid === targetGuestUid)
    : undefined;

  if (acc) {
    tasks.push(syncGuestAccountToFirestore(acc));
    const profileUid = optionalAuth?.firebaseClaims?.uid || acc.googleUid || acc.uid;
    tasks.push(
      syncPublicUserProfileToFirestore(
        {
          firebaseUid: profileUid,
          guestUid: acc.uid,
          displayName: acc.displayName,
          photoUrl: acc.photoUrl,
          likedPoemIds: acc.likedPoemIds,
          totalTimeSeconds: acc.totalTimeSeconds,
          purchasesCount: acc.purchasesCount,
          donorChatText: acc.donorChatText,
        },
        optionalAuth?.firebaseIdToken || ''
      )
    );
  }

  const orderSyncToken =
    getCachedAdminToken()?.token ||
    (optionalAuth?.firebaseClaims && optionalAuth?.firebaseIdToken
      ? optionalAuth.firebaseIdToken
      : '');
  const orderTargetUid =
    optionalAuth?.firebaseClaims?.uid || acc?.googleUid || orderRecord.guestUid || undefined;
  tasks.push(persistAndSyncOrderRecord(db, orderRecord, orderTargetUid, orderSyncToken));

  const results = await Promise.all(tasks);
  return results.every(Boolean);
}

const computeReservedPurchaseKopecks = (jarId: string, deltaKopecks: number): number => {
  if (deltaKopecks <= 0) return 0;
  const now = Date.now();
  const candidates = new Map<string, { expectedAmountKopecks: number; createdAtMs: number }>();

  if (!isPostgresActiveRuntime()) {
    for (const row of listActivePendingPurchaseJarIntentsSqlite(jarId, now)) {
      if ((row.expectedAmountKopecks || 0) > 0) {
        candidates.set(row.intentId, {
          expectedAmountKopecks: Math.round(row.expectedAmountKopecks!),
          createdAtMs: row.createdAtMs,
        });
      }
    }
  }
  for (const item of monobankProseJarIntents.values()) {
    if (
      item.jarId === jarId &&
      item.status === 'pending' &&
      item.expiresAtMs > now &&
      item.expectedAmountKopecks > 0
    ) {
      candidates.set(item.intentId, {
        expectedAmountKopecks: item.expectedAmountKopecks,
        createdAtMs: item.createdAtMs,
      });
    }
  }
  for (const item of monobankStoreJarIntents.values()) {
    if (
      item.jarId === jarId &&
      item.status === 'pending' &&
      item.expiresAtMs > now &&
      item.expectedAmountKopecks > 0
    ) {
      candidates.set(item.intentId, {
        expectedAmountKopecks: item.expectedAmountKopecks,
        createdAtMs: item.createdAtMs,
      });
    }
  }

  if (candidates.size === 0) return 0;
  const sorted = Array.from(candidates.values()).sort((a, b) => {
    const aExact = a.expectedAmountKopecks === deltaKopecks ? 1 : 0;
    const bExact = b.expectedAmountKopecks === deltaKopecks ? 1 : 0;
    if (aExact !== bExact) return bExact - aExact;
    return b.createdAtMs - a.createdAtMs;
  });

  let remaining = deltaKopecks;
  let reserved = 0;
  for (const c of sorted) {
    if (c.expectedAmountKopecks <= remaining) {
      reserved += c.expectedAmountKopecks;
      remaining -= c.expectedAmountKopecks;
    }
  }
  return reserved;
};

const getInternalFallbackBaseUrl = (): string => {
  const envUrl = (process.env.APP_URL || '').trim();
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/+$/, '');
  }
  return `http://127.0.0.1:${Number(process.env.PORT) || 3000}`;
};

const dispatchReceiptAsync = (
  db: SiteDatabase,
  req: Request | null,
  orderRecord: OrderRecord,
  cleanName?: string,
  cleanEmail?: string
) => {
  void sendOrderReceiptEmailIfNeeded(db, orderRecord, {
    baseUrl: req ? getServerPublicBaseUrl(req) : getInternalFallbackBaseUrl(),
    cleanName,
    cleanEmail,
    decryptPii: (order) =>
      order.encryptedPii ? decryptOrderPii(order.encryptedPii, order.orderCode) : null,
  });
};

const lowerPendingJarBaselinesForWithdrawal = (jarId: string, newAmountKopecks: number) => {
  const now = Date.now();
  for (const intent of monobankJarIntents.values()) {
    if (
      intent.jarId === jarId &&
      intent.status === 'pending' &&
      intent.expiresAtMs > now &&
      intent.baselineKopecks > newAmountKopecks
    ) {
      intent.baselineKopecks = newAmountKopecks;
      persistDonationJarIntent(intent);
    }
  }
  for (const intent of monobankProseJarIntents.values()) {
    if (
      intent.jarId === jarId &&
      intent.status === 'pending' &&
      intent.expiresAtMs > now &&
      intent.baselineKopecks > newAmountKopecks
    ) {
      intent.baselineKopecks = newAmountKopecks;
      persistProseJarIntent(intent);
    }
  }
  for (const intent of monobankStoreJarIntents.values()) {
    if (
      intent.jarId === jarId &&
      intent.status === 'pending' &&
      intent.expiresAtMs > now &&
      intent.baselineKopecks > newAmountKopecks
    ) {
      intent.baselineKopecks = newAmountKopecks;
      persistStoreJarIntent(intent);
    }
  }
  if (!isPostgresActiveRuntime()) {
    for (const row of listActivePendingPurchaseJarIntentsSqlite(jarId, now)) {
      if (row.baselineKopecks > newAmountKopecks) {
        upsertMonobankJarIntentSqlite({ ...row, baselineKopecks: newAmountKopecks });
      }
    }
    for (const row of listActivePendingDonationJarIntentsSqlite(jarId, now)) {
      if (row.baselineKopecks > newAmountKopecks) {
        upsertMonobankJarIntentSqlite({ ...row, baselineKopecks: newAmountKopecks });
      }
    }
  }
};

export interface ReconcileMonobankJarOptions {
  forceFresh?: boolean;
  autoFinalizePurchases?: boolean;
  autoCreditDonations?: boolean;
  req?: Request | null;
}

export interface ReconcileMonobankJarResult {
  snap: LiveMonobankJarSnapshot;
  changed: boolean;
  finalizedCount: number;
  creditedDonationsCount: number;
  cloudOk?: boolean;
}

function listAllPendingPurchaseIntents(
  jarId: string,
  nowMs: number
): Array<
  | { kind: 'prose'; intent: MonobankProseJarIntent }
  | { kind: 'store'; intent: MonobankStoreJarIntent }
> {
  const byId = new Map<
    string,
    { kind: 'prose'; intent: MonobankProseJarIntent } | { kind: 'store'; intent: MonobankStoreJarIntent }
  >();

  if (!isPostgresActiveRuntime()) {
    for (const row of listActivePendingPurchaseJarIntentsSqlite(jarId, nowMs)) {
      if (row.kind === 'prose') {
        const loaded = loadProseJarIntent(row.intentId);
        if (loaded && loaded.status === 'pending' && loaded.expiresAtMs > nowMs) {
          byId.set(loaded.intentId, { kind: 'prose', intent: loaded });
        }
      } else if (row.kind === 'store') {
        const loaded = loadStoreJarIntent(row.intentId);
        if (loaded && loaded.status === 'pending' && loaded.expiresAtMs > nowMs) {
          byId.set(loaded.intentId, { kind: 'store', intent: loaded });
        }
      }
    }
  }
  for (const intent of monobankProseJarIntents.values()) {
    if (intent.jarId === jarId && intent.status === 'pending' && intent.expiresAtMs > nowMs) {
      byId.set(intent.intentId, { kind: 'prose', intent });
    }
  }
  for (const intent of monobankStoreJarIntents.values()) {
    if (intent.jarId === jarId && intent.status === 'pending' && intent.expiresAtMs > nowMs) {
      byId.set(intent.intentId, { kind: 'store', intent });
    }
  }
  return Array.from(byId.values());
}

function listAllPendingDonationIntents(jarId: string, nowMs: number): MonobankJarIntent[] {
  const byId = new Map<string, MonobankJarIntent>();
  if (!isPostgresActiveRuntime()) {
    for (const row of listActivePendingDonationJarIntentsSqlite(jarId, nowMs)) {
      const loaded = loadDonationJarIntent(row.intentId);
      if (loaded && loaded.status === 'pending' && loaded.expiresAtMs > nowMs) {
        byId.set(loaded.intentId, loaded);
      }
    }
  }
  for (const intent of monobankJarIntents.values()) {
    if (intent.jarId === jarId && intent.status === 'pending' && intent.expiresAtMs > nowMs) {
      byId.set(intent.intentId, intent);
    }
  }
  return Array.from(byId.values());
}

function reconcileMonobankJarLocked(
  db: SiteDatabase,
  snap: LiveMonobankJarSnapshot,
  options?: ReconcileMonobankJarOptions
): ReconcileMonobankJarResult & { pendingCloudWrites: Promise<boolean>[] } {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const autoFinalizePurchases = options?.autoFinalizePurchases !== false;
  const autoCreditDonations = options?.autoCreditDonations !== false;
  const req = options?.req ?? null;
  const pendingCloudWrites: Promise<boolean>[] = [];

  const watermarkMatchesJar = Boolean(db.monobankJarWatermark && db.monobankJarWatermark.jarId === snap.jarId);
  let currentFloor = watermarkMatchesJar ? db.monobankJarWatermark!.lastAmountKopecks : 0;

  if (watermarkMatchesJar && snap.amountKopecks < currentFloor) {
    db.monobankJarWatermark = {
      jarId: snap.jarId,
      ...(snap.extJarId ? { extJarId: snap.extJarId } : {}),
      lastAmountKopecks: snap.amountKopecks,
      reconciledAt: nowIso,
      updatedAt: nowIso,
    };
    lowerPendingJarBaselinesForWithdrawal(snap.jarId, snap.amountKopecks);
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 2500, slices: ['meta'] });
    return { snap, changed: true, finalizedCount: 0, creditedDonationsCount: 0, pendingCloudWrites };
  }

  let finalizedCount = 0;
  let creditedDonationsCount = 0;
  const dirtyOrders: string[] = [];

  if (autoFinalizePurchases && snap.amountKopecks - currentFloor >= 100) {
    let remaining = true;
    while (remaining) {
      remaining = false;
      const availableDelta = snap.amountKopecks - currentFloor;
      if (availableDelta < 100) break;

      const eligible = listAllPendingPurchaseIntents(snap.jarId, nowMs)
        .filter((entry) => {
          const effectiveFloor = Math.max(entry.intent.baselineKopecks, currentFloor);
          return snap.amountKopecks - effectiveFloor >= entry.intent.expectedAmountKopecks;
        })
        .sort((a, b) => {
          const aExact = a.intent.expectedAmountKopecks === availableDelta ? 1 : 0;
          const bExact = b.intent.expectedAmountKopecks === availableDelta ? 1 : 0;
          if (aExact !== bExact) return bExact - aExact;
          return b.intent.createdAtMs - a.intent.createdAtMs;
        });

      const candidate = eligible[0];
      if (!candidate) break;

      const effectiveFloor = Math.max(candidate.intent.baselineKopecks, currentFloor);
      if (candidate.kind === 'prose') {
        const work = db.prose.find((p) => p.id === candidate.intent.proseId);
        if (!work) {
          candidate.intent.status = 'cancelled';
          pendingCloudWrites.push(persistProseJarIntentAsync(candidate.intent));
          remaining = true;
          continue;
        }
        const { orderCode, orderRecord } = finalizeProsePaidOrder(db, work, {
          cleanName: candidate.intent.buyerName,
          cleanEmail: candidate.intent.buyerEmail,
          effectivePriceUah: candidate.intent.expectedAmountUah,
          providerLabel: 'Монобанк (Банка)',
          transactionId: candidate.intent.intentId,
          orderCode: candidate.intent.orderCode,
          encryptionProtocol: 'Monobank Jar · Live Verification',
          guestUid: candidate.intent.guestUid,
        });
        candidate.intent.status = 'paid';
        candidate.intent.finalizedOrderCode = orderCode;
        pendingCloudWrites.push(persistProseJarIntentAsync(candidate.intent));
        dirtyOrders.push(orderRecord.orderCode);
        dispatchReceiptAsync(db, req, orderRecord, candidate.intent.buyerName, candidate.intent.buyerEmail);
        pendingCloudWrites.push(syncFinalizedOrderToCloud(db, orderRecord));
      } else {
        const { orderRecord } = finalizePendingStoreOrder(
          db,
          {
            invoiceId: candidate.intent.intentId,
            orderCode: candidate.intent.orderCode,
            productIds: candidate.intent.productIds,
            amountUah: candidate.intent.expectedAmountUah,
            buyerName: candidate.intent.buyerName,
            buyerEmail: candidate.intent.buyerEmail,
            guestUid: candidate.intent.guestUid,
            status: 'success',
            createdAtMs: candidate.intent.createdAtMs,
            expiresAtMs: candidate.intent.expiresAtMs,
          },
          {
            providerLabel: 'Монобанк (Банка)',
            encryptionProtocol: 'Monobank Jar · Live Verification',
          }
        );
        candidate.intent.status = 'paid';
        candidate.intent.finalizedOrderCode = orderRecord.orderCode;
        pendingCloudWrites.push(persistStoreJarIntentAsync(candidate.intent));
        dirtyOrders.push(orderRecord.orderCode);
        dispatchReceiptAsync(db, req, orderRecord, candidate.intent.buyerName, candidate.intent.buyerEmail);
        pendingCloudWrites.push(syncFinalizedOrderToCloud(db, orderRecord));
      }

      currentFloor = Math.min(
        snap.amountKopecks,
        effectiveFloor + candidate.intent.expectedAmountKopecks
      );
      finalizedCount += 1;
      remaining = true;
    }
  }

  if (autoCreditDonations) {
    const deltaAfterPurchases = snap.amountKopecks - currentFloor;
    const reservedPurchaseKopecks = computeReservedPurchaseKopecks(snap.jarId, deltaAfterPurchases);
    const availableDonationKopecks = Math.max(0, deltaAfterPurchases - reservedPurchaseKopecks);

    if (availableDonationKopecks >= 100) {
      const pendingDonationIntents = listAllPendingDonationIntents(snap.jarId, nowMs)
        .filter((intent) => {
          const intentFloor = Math.max(intent.baselineKopecks, currentFloor);
          const intentDelta = snap.amountKopecks - intentFloor;
          const intentReserved = computeReservedPurchaseKopecks(snap.jarId, intentDelta);
          return intentDelta - intentReserved >= 100;
        })
        .sort((a, b) => {
          const aExplicit =
            a.isAnonymous === true || Boolean(a.guestUid) || !isGenericAnonymousDonorName(a.displayName)
              ? 1
              : 0;
          const bExplicit =
            b.isAnonymous === true || Boolean(b.guestUid) || !isGenericAnonymousDonorName(b.displayName)
              ? 1
              : 0;
          if (aExplicit !== bExplicit) return bExplicit - aExplicit;
          return b.createdAtMs - a.createdAtMs;
        });

      const matchedIntent = pendingDonationIntents[0];
      const effectiveFloor = matchedIntent
        ? Math.max(matchedIntent.baselineKopecks, currentFloor)
        : currentFloor;
      const effectiveDelta = snap.amountKopecks - effectiveFloor;
      const reservedForMatched = computeReservedPurchaseKopecks(snap.jarId, effectiveDelta);
      const creditKopecks = Math.max(0, effectiveDelta - reservedForMatched);
      const amountUah = Math.round(creditKopecks / 100);

      if (creditKopecks >= 100 && amountUah >= 1) {
        const isAnon = Boolean(matchedIntent?.isAnonymous);
        let resolvedName = isAnon ? 'Анонім' : matchedIntent?.displayName || 'Анонім';
        let resolvedPhoto = isAnon ? undefined : matchedIntent?.photoUrl;
        if (!isAnon && matchedIntent?.guestUid) {
          const acc = db.guestAccounts.find((g) => g.uid === matchedIntent.guestUid);
          if (acc) {
            resolvedName = acc.displayName || resolvedName;
            resolvedPhoto = acc.photoUrl || resolvedPhoto;
          }
        }

        const record: DonorRecord = {
          id: `don_mono_${nowMs.toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
          ...(!isAnon && matchedIntent?.guestUid ? { guestUid: matchedIntent.guestUid } : {}),
          displayName: resolvedName || 'Анонім',
          ...(!isAnon && resolvedPhoto ? { photoUrl: resolvedPhoto } : {}),
          ...(isAnon ? { isAnonymous: true } : {}),
          amountUah,
          note: 'Донат у банку Монобанку',
          donatedAt: nowIso,
        };

        if (matchedIntent) {
          matchedIntent.status = 'credited';
          matchedIntent.creditedAmountUah = amountUah;
          matchedIntent.donationId = record.id;
          pendingCloudWrites.push(persistDonationJarIntentAsync(matchedIntent));
        }

        db.donations.unshift(record);
        currentFloor = Math.min(snap.amountKopecks, effectiveFloor + creditKopecks);
        creditedDonationsCount += 1;

        const chatDonorLabel = record.isAnonymous ? 'Анонім' : record.displayName || 'Анонім';
        appendSystemNewsMessage(db, {
          systemKind: 'donation',
          dedupeKey: `donation:${record.id}`,
          text: `${chatDonorLabel} підтримав(ла) проєкт донатом на ${record.amountUah.toLocaleString('uk-UA')} ₴`,
          createdAt: record.donatedAt,
        });

        enqueuePaymentSyncIfNeeded(db, { donationIds: [record.id] });
        pendingCloudWrites.push(persistAndSyncDonationRecord(db, record));
      }
    }
  }

  const needsWatermarkSave =
    !watermarkMatchesJar ||
    db.monobankJarWatermark!.lastAmountKopecks !== currentFloor ||
    !db.monobankJarWatermark!.reconciledAt ||
    finalizedCount > 0 ||
    creditedDonationsCount > 0;

  if (needsWatermarkSave) {
    db.monobankJarWatermark = {
      jarId: snap.jarId,
      ...(snap.extJarId ? { extJarId: snap.extJarId } : {}),
      lastAmountKopecks: currentFloor,
      reconciledAt: nowIso,
      updatedAt: nowIso,
    };
    enqueuePaymentSyncIfNeeded(db, {
      monobankDirty: true,
      ...(dirtyOrders.length > 0 ? { orderCodes: dirtyOrders } : {}),
    });
    const hasCommunityChanges = finalizedCount > 0 || creditedDonationsCount > 0;
    saveDatabase(db, {
      flushDelayMs: hasCommunityChanges ? 0 : 2500,
      bumpCatalogRevision: hasCommunityChanges,
      slices: hasCommunityChanges ? ['meta', 'community'] : ['meta'],
      ...(dirtyOrders.length > 0 ? { ordersDirty: dirtyOrders } : {}),
    });
    pendingCloudWrites.push(persistAndSyncMonobankState(db));
  }

  return {
    snap,
    changed: needsWatermarkSave,
    finalizedCount,
    creditedDonationsCount,
    pendingCloudWrites,
  };
}

function processPersonalStatementItemsLocked(
  db: SiteDatabase,
  snap: LiveMonobankJarSnapshot,
  items: MonobankPersonalStatementItem[],
  options?: {
    req?: Request | null;
    autoFinalizePurchases?: boolean;
    autoCreditDonations?: boolean;
  }
): {
  changed: boolean;
  finalizedCount: number;
  creditedDonationsCount: number;
  pendingCloudWrites: Promise<boolean>[];
} {
  const pendingCloudWrites: Promise<boolean>[] = [];
  if (!Array.isArray(items) || items.length === 0) {
    return { changed: false, finalizedCount: 0, creditedDonationsCount: 0, pendingCloudWrites };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const autoFinalizePurchases = options?.autoFinalizePurchases !== false;
  const autoCreditDonations = options?.autoCreditDonations !== false;
  const req = options?.req ?? null;

  const processedSet = new Set<string>(
    Array.isArray(db.processedMonobankTxIds) ? db.processedMonobankTxIds : []
  );
  const watermarkMatchesJar = Boolean(
    db.monobankJarWatermark && db.monobankJarWatermark.jarId === snap.jarId
  );
  const watermarkReconciledMs =
    watermarkMatchesJar && db.monobankJarWatermark?.reconciledAt
      ? Date.parse(db.monobankJarWatermark.reconciledAt) || 0
      : 0;
  let currentFloor = watermarkMatchesJar ? db.monobankJarWatermark!.lastAmountKopecks : 0;

  let processedChanged = false;
  let communityUpdated = false;
  let finalizedCount = 0;
  let creditedDonationsCount = 0;
  const dirtyOrders: string[] = [];

  const sortedItems = [...items].sort((a, b) => a.time - b.time);

  for (const tx of sortedItems) {
    const txId = String(tx.id || '').trim();
    if (!txId || processedSet.has(txId)) continue;

    if (db.donations.some((d) => d.monobankTxId === txId)) {
      processedSet.add(txId);
      processedChanged = true;
      continue;
    }

    if (typeof tx.amount !== 'number' || !Number.isFinite(tx.amount)) continue;

    // Withdrawal or micro-amount (< 1 UAH): mark processed cleanly without crediting donations
    if (tx.amount < 100) {
      processedSet.add(txId);
      processedChanged = true;
      continue;
    }

    const txTimeMs = Number.isFinite(tx.time) ? Math.round(tx.time * 1000) : nowMs;
    const txIso = new Date(txTimeMs).toISOString();
    const extractedOrderCode = extractOrderCodeFromStatementText(tx.comment, tx.description);

    // 1. Check if already tied to a paid order
    if (extractedOrderCode) {
      const alreadyPaidOrder = db.orders.find(
        (o) => o.orderCode.toUpperCase() === extractedOrderCode && o.payment?.status === 'paid'
      );
      if (alreadyPaidOrder) {
        processedSet.add(txId);
        processedChanged = true;
        continue;
      }
    }

    // 2. Match pending Prose or Store jar intent (exact order code first, else amount if newer than watermark)
    let matchedPurchase:
      | { kind: 'prose'; intent: MonobankProseJarIntent }
      | { kind: 'store'; intent: MonobankStoreJarIntent }
      | undefined;

    if (autoFinalizePurchases) {
      const pendingPurchases = listAllPendingPurchaseIntents(snap.jarId, nowMs);
      if (extractedOrderCode) {
        matchedPurchase = pendingPurchases.find(
          (p) =>
            p.intent.orderCode.toUpperCase() === extractedOrderCode &&
            tx.amount >= p.intent.expectedAmountKopecks
        );
      }
      if (!matchedPurchase && (!watermarkMatchesJar || watermarkReconciledMs === 0 || txTimeMs > watermarkReconciledMs)) {
        matchedPurchase = pendingPurchases
          .filter(
            (p) =>
              p.intent.expectedAmountKopecks === tx.amount &&
              p.intent.createdAtMs <= txTimeMs + 60_000
          )
          .sort((a, b) => b.intent.createdAtMs - a.intent.createdAtMs)[0];
      }
    }

    if (matchedPurchase) {
      if (matchedPurchase.kind === 'prose') {
        const work = db.prose.find((p) => p.id === matchedPurchase.intent.proseId);
        if (!work) {
          matchedPurchase.intent.status = 'cancelled';
          pendingCloudWrites.push(persistProseJarIntentAsync(matchedPurchase.intent));
          processedSet.add(txId);
          processedChanged = true;
          continue;
        }
        const { orderCode, orderRecord } = finalizeProsePaidOrder(db, work, {
          cleanName: matchedPurchase.intent.buyerName,
          cleanEmail: matchedPurchase.intent.buyerEmail,
          effectivePriceUah: matchedPurchase.intent.expectedAmountUah,
          providerLabel: 'Монобанк (Банка · API)',
          transactionId: txId,
          orderCode: matchedPurchase.intent.orderCode,
          encryptionProtocol: 'Monobank Personal API · Statement Verification',
          guestUid: matchedPurchase.intent.guestUid,
        });
        matchedPurchase.intent.status = 'paid';
        matchedPurchase.intent.finalizedOrderCode = orderCode;
        pendingCloudWrites.push(persistProseJarIntentAsync(matchedPurchase.intent));
        dirtyOrders.push(orderRecord.orderCode);
        dispatchReceiptAsync(
          db,
          req,
          orderRecord,
          matchedPurchase.intent.buyerName,
          matchedPurchase.intent.buyerEmail
        );
        pendingCloudWrites.push(syncFinalizedOrderToCloud(db, orderRecord));
      } else {
        const { orderRecord } = finalizePendingStoreOrder(
          db,
          {
            invoiceId: txId,
            orderCode: matchedPurchase.intent.orderCode,
            productIds: matchedPurchase.intent.productIds,
            amountUah: matchedPurchase.intent.expectedAmountUah,
            buyerName: matchedPurchase.intent.buyerName,
            buyerEmail: matchedPurchase.intent.buyerEmail,
            guestUid: matchedPurchase.intent.guestUid,
            status: 'success',
            createdAtMs: matchedPurchase.intent.createdAtMs,
            expiresAtMs: matchedPurchase.intent.expiresAtMs,
          },
          {
            providerLabel: 'Монобанк (Банка · API)',
            encryptionProtocol: 'Monobank Personal API · Statement Verification',
          }
        );
        matchedPurchase.intent.status = 'paid';
        matchedPurchase.intent.finalizedOrderCode = orderRecord.orderCode;
        pendingCloudWrites.push(persistStoreJarIntentAsync(matchedPurchase.intent));
        dirtyOrders.push(orderRecord.orderCode);
        dispatchReceiptAsync(
          db,
          req,
          orderRecord,
          matchedPurchase.intent.buyerName,
          matchedPurchase.intent.buyerEmail
        );
        pendingCloudWrites.push(syncFinalizedOrderToCloud(db, orderRecord));
      }

      const prevOrderConsumed =
        watermarkMatchesJar && watermarkReconciledMs > 0 && txTimeMs <= watermarkReconciledMs;
      if (!prevOrderConsumed) {
        currentFloor = Math.min(snap.amountKopecks, currentFloor + tx.amount);
      }
      finalizedCount += 1;
      processedSet.add(txId);
      processedChanged = true;
      continue;
    }

    // 3. Deduplicate if recent 4s snapshot fallback already credited this exact donation without txId
    const txAmountUah = Math.round(tx.amount / 100);
    const recentUnlinkedDonation = db.donations.find((d) => {
      if (d.monobankTxId) return false;
      if (d.amountUah !== txAmountUah) return false;
      if (d.note !== 'Донат у банку Монобанку') return false;
      const dMs = Date.parse(d.donatedAt) || 0;
      return Math.abs(dMs - txTimeMs) <= 5 * 60 * 1000;
    });
    if (recentUnlinkedDonation) {
      recentUnlinkedDonation.monobankTxId = txId;
      const parsedName = extractDonorNameFromMonobankDescription(tx.description);
      if (
        !recentUnlinkedDonation.isAnonymous &&
        isGenericAnonymousDonorName(recentUnlinkedDonation.displayName) &&
        !isGenericAnonymousDonorName(parsedName)
      ) {
        recentUnlinkedDonation.displayName = parsedName;
      }
      communityUpdated = true;
      processedSet.add(txId);
      processedChanged = true;
      enqueuePaymentSyncIfNeeded(db, { donationIds: [recentUnlinkedDonation.id] });
      pendingCloudWrites.push(persistAndSyncDonationRecord(db, recentUnlinkedDonation));
      continue;
    }

    // 4. Historical transactions up to watermark.reconciledAt: seed as processed without double-crediting
    if (watermarkMatchesJar && watermarkReconciledMs > 0 && txTimeMs <= watermarkReconciledMs) {
      processedSet.add(txId);
      processedChanged = true;
      continue;
    }

    // 5. Deduplicate against a recent paid Jar order within ±5 min of matching amount
    const recentMatchingJarOrder = db.orders.find((o) => {
      if (o.payment?.status !== 'paid') return false;
      if (o.totalUah !== txAmountUah) return false;
      if (!o.payment.providerLabel?.includes('Монобанк')) return false;
      const paidMs = Date.parse(o.payment.paidAt || o.createdAt) || 0;
      return Math.abs(paidMs - txTimeMs) <= 5 * 60 * 1000;
    });
    if (recentMatchingJarOrder) {
      processedSet.add(txId);
      processedChanged = true;
      continue;
    }

    // 6. Credit genuine new donation using intent identity or Monobank sender name
    if (autoCreditDonations && txAmountUah >= 1) {
      const pendingDonationIntents = listAllPendingDonationIntents(snap.jarId, nowMs)
        .filter((intent) => intent.createdAtMs <= txTimeMs + 60_000)
        .sort((a, b) => {
          const aExplicit =
            a.isAnonymous === true || Boolean(a.guestUid) || !isGenericAnonymousDonorName(a.displayName)
              ? 1
              : 0;
          const bExplicit =
            b.isAnonymous === true || Boolean(b.guestUid) || !isGenericAnonymousDonorName(b.displayName)
              ? 1
              : 0;
          if (aExplicit !== bExplicit) return bExplicit - aExplicit;
          return b.createdAtMs - a.createdAtMs;
        });

      const matchedIntent = pendingDonationIntents[0];
      const isAnon = Boolean(matchedIntent?.isAnonymous);
      let resolvedName = isAnon
        ? 'Анонім'
        : extractDonorNameFromMonobankDescription(tx.description);
      let resolvedPhoto = isAnon ? undefined : matchedIntent?.photoUrl;
      let resolvedGuestUid = !isAnon ? matchedIntent?.guestUid : undefined;
      if (!isAnon && resolvedGuestUid) {
        const acc = db.guestAccounts.find((g) => g.uid === resolvedGuestUid || g.googleUid === resolvedGuestUid);
        if (acc) {
          resolvedGuestUid = acc.uid;
          resolvedName = acc.displayName || resolvedName;
          resolvedPhoto = acc.photoUrl || acc.googlePhotoUrl || resolvedPhoto;
        }
      } else if (!isAnon) {
        if (matchedIntent?.displayName && !isGenericAnonymousDonorName(matchedIntent.displayName)) {
          resolvedName = matchedIntent.displayName;
        }
        const normalizedDonorKey = (resolvedName || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (normalizedDonorKey && !isGenericAnonymousDonorName(normalizedDonorKey)) {
          const reversedKey = (() => {
            const parts = normalizedDonorKey.split(' ');
            return parts.length === 2 ? `${parts[1]} ${parts[0]}` : '';
          })();
          const nameMatches = db.guestAccounts.filter((g) => {
            const k = (g.displayName || '').replace(/\s+/g, ' ').trim().toLowerCase();
            return k === normalizedDonorKey || (reversedKey && k === reversedKey);
          });
          if (nameMatches.length === 1) {
            const matchedAcc = nameMatches[0];
            resolvedGuestUid = matchedAcc.uid;
            resolvedName = matchedAcc.displayName || resolvedName;
            resolvedPhoto = matchedAcc.photoUrl || matchedAcc.googlePhotoUrl || resolvedPhoto;
          }
        }
      }

      const record: DonorRecord = {
        id: `don_mono_${txTimeMs.toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        ...(!isAnon && resolvedGuestUid ? { guestUid: resolvedGuestUid } : {}),
        displayName: resolvedName || 'Анонім',
        ...(!isAnon && resolvedPhoto ? { photoUrl: resolvedPhoto } : {}),
        ...(isAnon ? { isAnonymous: true } : {}),
        amountUah: txAmountUah,
        note: 'Донат у банку Монобанку',
        donatedAt: txIso,
        monobankTxId: txId,
      };

      if (matchedIntent) {
        matchedIntent.status = 'credited';
        matchedIntent.creditedAmountUah = txAmountUah;
        matchedIntent.donationId = record.id;
        pendingCloudWrites.push(persistDonationJarIntentAsync(matchedIntent));
      }

      db.donations.unshift(record);
      currentFloor = Math.min(snap.amountKopecks, currentFloor + tx.amount);
      creditedDonationsCount += 1;
      communityUpdated = true;

      const chatDonorLabel = record.isAnonymous ? 'Анонім' : record.displayName || 'Анонім';
      appendSystemNewsMessage(db, {
        systemKind: 'donation',
        dedupeKey: `donation:${record.id}`,
        text: `${chatDonorLabel} підтримав(ла) проєкт донатом на ${record.amountUah.toLocaleString('uk-UA')} ₴`,
        createdAt: record.donatedAt,
      });

      enqueuePaymentSyncIfNeeded(db, { donationIds: [record.id] });
      pendingCloudWrites.push(persistAndSyncDonationRecord(db, record));
    }

    processedSet.add(txId);
    processedChanged = true;
  }

  const hasCommunityChanges = finalizedCount > 0 || creditedDonationsCount > 0 || communityUpdated;
  const watermarkUpdated =
    !watermarkMatchesJar ||
    db.monobankJarWatermark!.lastAmountKopecks !== currentFloor ||
    finalizedCount > 0 ||
    creditedDonationsCount > 0;

  if (processedChanged || hasCommunityChanges || watermarkUpdated) {
    if (processedChanged) {
      db.processedMonobankTxIds = Array.from(processedSet).slice(-500);
    }
    if (watermarkUpdated) {
      db.monobankJarWatermark = {
        jarId: snap.jarId,
        ...(snap.extJarId ? { extJarId: snap.extJarId } : {}),
        lastAmountKopecks: Math.max(0, Math.min(snap.amountKopecks, currentFloor)),
        reconciledAt: nowIso,
        updatedAt: nowIso,
      };
    }
    if (processedChanged || watermarkUpdated || dirtyOrders.length > 0) {
      enqueuePaymentSyncIfNeeded(db, {
        ...(processedChanged || watermarkUpdated ? { monobankDirty: true } : {}),
        ...(dirtyOrders.length > 0 ? { orderCodes: dirtyOrders } : {}),
      });
    }
    saveDatabase(db, {
      flushDelayMs: hasCommunityChanges ? 0 : 2500,
      bumpCatalogRevision: hasCommunityChanges,
      slices: hasCommunityChanges ? ['meta', 'community'] : ['meta'],
      ...(dirtyOrders.length > 0 ? { ordersDirty: dirtyOrders } : {}),
    });
    if (processedChanged || watermarkUpdated) {
      pendingCloudWrites.push(persistAndSyncMonobankState(db));
    }
  }

  return {
    changed: processedChanged || hasCommunityChanges || watermarkUpdated,
    finalizedCount,
    creditedDonationsCount,
    pendingCloudWrites,
  };
}

async function syncMonobankPersonalStatementForJar(
  db: SiteDatabase,
  snap: LiveMonobankJarSnapshot,
  options?: {
    req?: Request | null;
    autoFinalizePurchases?: boolean;
    autoCreditDonations?: boolean;
  }
): Promise<{ changed: boolean; finalizedCount: number; creditedDonationsCount: number; cloudOk: boolean }> {
  const token = getMonobankPersonalToken();
  if (!token) {
    return { changed: false, finalizedCount: 0, creditedDonationsCount: 0, cloudOk: true };
  }

  const jarAccountId = await resolvePersonalJarAccountId(db, token, snap.jarId);
  if (!jarAccountId) {
    return { changed: false, finalizedCount: 0, creditedDonationsCount: 0, cloudOk: true };
  }

  const twoWeeksAgoSec = Math.floor((Date.now() - 14 * 24 * 60 * 60 * 1000) / 1000);
  const reconciledSec =
    db.monobankJarWatermark?.jarId === snap.jarId && db.monobankJarWatermark.reconciledAt
      ? Math.floor((Date.parse(db.monobankJarWatermark.reconciledAt) || 0) / 1000) - 300
      : 0;
  const fromSec = Math.max(twoWeeksAgoSec, reconciledSec || twoWeeksAgoSec);

  const items = await fetchPersonalJarStatement(token, jarAccountId, fromSec);
  if (!items || items.length === 0) {
    return { changed: false, finalizedCount: 0, creditedDonationsCount: 0, cloudOk: true };
  }

  const stmtRes = processPersonalStatementItemsLocked(db, snap, items, options);
  const writeResults = await Promise.all(stmtRes.pendingCloudWrites);
  const cloudOk = writeResults.every(Boolean);
  if (!cloudOk) {
    console.error('[payments] Failed to persist one or more statement reconciliation records to Firestore');
  }
  return {
    changed: stmtRes.changed,
    finalizedCount: stmtRes.finalizedCount,
    creditedDonationsCount: stmtRes.creditedDonationsCount,
    cloudOk,
  };
}

export async function reconcileMonobankJarIfConfigured(
  db: SiteDatabase,
  options?: ReconcileMonobankJarOptions
): Promise<ReconcileMonobankJarResult | null> {
  if (!db.monobankJarUrl) return null;
  const jarId = extractMonobankJarShortId(db.monobankJarUrl);
  if (!jarId) return null;

  if (!isPostgresActiveRuntime() && isFirestorePersistenceActive() && !isFirestoreQuotaBlocked()) {
    if (!cloudSyncState.adminSecretsHydrated) {
      await hydrateAdminSecretsFromFirestore(db).catch(() => false);
    }
    if (!cloudSyncState.communityHydrated) {
      await hydrateCommunityStateFromFirestore(db).catch(() => false);
    }
    await hydratePaymentIntentsStateFromCloud().catch(() => false);
  }

  return enqueueJarTask(jarId, async () => {
    const snap = await fetchLiveMonobankJarSnapshot(db.monobankJarUrl, {
      forceFresh: options?.forceFresh,
    });
    if (!snap) return null;
    cleanupExpiredMonobankIntents();
    const personalRes = await syncMonobankPersonalStatementForJar(db, snap, {
      req: options?.req,
      autoFinalizePurchases: options?.autoFinalizePurchases,
      autoCreditDonations: options?.autoCreditDonations,
    });
    const balanceRes = reconcileMonobankJarLocked(db, snap, options);
    const balanceWrites = await Promise.all(balanceRes.pendingCloudWrites);
    const cloudOk = personalRes.cloudOk && balanceWrites.every(Boolean);
    if (!cloudOk) {
      console.error('[payments] Failed to persist reconciled Monobank jar updates to Firestore');
    }
    return {
      snap: balanceRes.snap,
      changed: personalRes.changed || balanceRes.changed,
      finalizedCount: personalRes.finalizedCount + balanceRes.finalizedCount,
      creditedDonationsCount: personalRes.creditedDonationsCount + balanceRes.creditedDonationsCount,
      cloudOk,
    };
  });
}

export function registerPaymentRoutes(app: express.Express): void {
  ensurePendingInvoicesLoaded();
  ensureSqliteJarIntentsLoaded();
  const ensureCloudPaymentStateHydrated = async (res: Response): Promise<boolean> => {
    await hydratePaymentIntentsStateFromCloud();
    const db = ensureDatabase();
    if (!isPostgresActiveRuntime()) {
      await ensureAllPublicStateHydrated(db);
    }
    if (
      process.env.NODE_ENV === 'production' &&
      !isPostgresActiveRuntime() &&
      (!isFirestorePersistenceActive() || !isPaymentIntentsCloudHydrated() || !cloudSyncState.publicHydrated)
    ) {
      res.status(503).json({ error: 'Платіжний стан тимчасово не завантажився з Firebase. Спробуйте ще раз.' });
      return false;
    }
    return true;
  };
  const paySessionLimiter = createEndpointRateLimiter(
    'erl:pay-session',
    25,
    5 * 60 * 1000,
    'Забагато запитів на оплату. Зачекайте кілька секунд.'
  );
  const ordersCreateLimiter = createEndpointRateLimiter(
    'erl:orders-create',
    12,
    10 * 60 * 1000,
    'Перевищено ліміт спроб оплати. Спробуйте через кілька хвилин.'
  );
  const ordersStatusLimiter = createEndpointRateLimiter(
    'erl:orders-status',
    120,
    5 * 60 * 1000,
    'Забагато перевірок статусу оплати. Зачекайте кілька секунд.'
  );
  const ordersRestoreLimiter = createEndpointRateLimiter(
    'erl:orders-restore',
    10,
    10 * 60 * 1000,
    'Забагато спроб відновлення. Зачекайте кілька хвилин.'
  );
  const prosePurchaseLimiter = createEndpointRateLimiter(
    'erl:prose-purchase',
    12,
    10 * 60 * 1000,
    'Забагато спроб оплати. Спробуйте трохи пізніше.'
  );
  const proseStatusLimiter = createEndpointRateLimiter(
    'erl:prose-status',
    120,
    5 * 60 * 1000,
    'Забагато перевірок статусу оплати. Зачекайте кілька секунд.'
  );
  const ebookDownloadLimiter = createEndpointRateLimiter(
    'erl:ebook-download',
    40,
    10 * 60 * 1000,
    'Забагато спроб завантаження. Зачекайте кілька хвилин.'
  );

  app.get('/api/monobank/jar/info', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const hasBearer = Boolean(extractBearerToken(req));
    res.setHeader('Vary', 'Authorization');
    res.setHeader(
      'Cache-Control',
      hasBearer ? 'private, no-store, no-cache, must-revalidate' : 'public, max-age=5, must-revalidate'
    );
    if (!db.monobankJarUrl) {
      res.json({ enabled: false });
      return;
    }
    const reconciled = await reconcileMonobankJarIfConfigured(db, {
      autoFinalizePurchases: true,
      autoCreditDonations: true,
      req,
    });
    if (!reconciled) {
      res.json({ enabled: false });
      return;
    }
    const { snap } = reconciled;
    let includeAdminBalance = false;
    if (hasBearer) {
      const adminAuth = await authenticateAdminRequest(req);
      includeAdminBalance = adminAuth.ok;
    }
    res.json({
      enabled: true,
      jarId: snap.jarId,
      title: snap.title,
      ownerName: snap.ownerName,
      minAmountUah: computeJarMinAmountUah(snap),
      closed: snap.closed,
      ...(includeAdminBalance
        ? {
            amountUah: Math.round(snap.amountKopecks / 100),
            goalUah: snap.goalKopecks ? Math.round(snap.goalKopecks / 100) : null,
          }
        : {}),
    });
  });

  app.post('/api/monobank/jar/intent', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    if (!(await ensureCloudPaymentStateHydrated(res))) return;
    const ipHash = getClientIpHash(req);
    const rate = checkRateLimit(`mono-jar-intent:${ipHash}`, 30, 5 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Забагато запитів. Зачекайте трохи.' });
      return;
    }

    const db = ensureDatabase();
    if (!db.monobankJarUrl) {
      res.status(400).json({ error: 'Посилання на банку Монобанку ще не налаштовано.' });
      return;
    }
    const jarId = extractMonobankJarShortId(db.monobankJarUrl);
    if (!jarId) {
      res.status(400).json({ error: 'Некоректне посилання на банку Монобанку.' });
      return;
    }

    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
    const {
      donorName,
      updateIntentId,
      checkToken: rawCheckToken,
      isAnonymous: rawIsAnonymous,
    } = req.body as {
      donorName?: unknown;
      updateIntentId?: unknown;
      checkToken?: unknown;
      isAnonymous?: unknown;
    };
    const wantsAnonymous = rawIsAnonymous === true;
    const cleanCustomName =
      !wantsAnonymous && typeof donorName === 'string' ? donorName.trim().slice(0, 80) : '';
    const resolvedName = wantsAnonymous
      ? 'Анонім'
      : optionalAuth?.account.displayName || cleanCustomName || 'Анонім';
    const cleanUpdateIntentId = typeof updateIntentId === 'string' ? updateIntentId.trim() : '';

    const result = await enqueueJarTask(jarId, async () => {
      const snap = await fetchLiveMonobankJarSnapshot(db.monobankJarUrl);
      if (!snap) return null;

      cleanupExpiredMonobankIntents();
      const now = Date.now();

      if (cleanUpdateIntentId) {
        const existing = loadDonationJarIntent(cleanUpdateIntentId);
        if (
          existing &&
          existing.jarId === snap.jarId &&
          existing.status === 'pending' &&
          now <= existing.expiresAtMs &&
          verifyJarIntentAccess(ipHash, existing, rawCheckToken, optionalAuth?.account.uid)
        ) {
          if (wantsAnonymous) {
            existing.isAnonymous = true;
            delete existing.guestUid;
            delete existing.photoUrl;
            existing.displayName = 'Анонім';
          } else {
            if (rawIsAnonymous === false) {
              existing.isAnonymous = false;
            }
            if (!existing.isAnonymous) {
              if (optionalAuth?.account) {
                existing.guestUid = optionalAuth.account.uid;
                existing.displayName = optionalAuth.account.displayName || existing.displayName;
                if (optionalAuth.account.photoUrl) {
                  existing.photoUrl = optionalAuth.account.photoUrl;
                }
              } else if (cleanCustomName) {
                existing.displayName = cleanCustomName;
              } else if (rawIsAnonymous === false) {
                existing.displayName = 'Анонім';
              }
            }
          }
          persistDonationJarIntent(existing);
          return {
            snap,
            intentId: existing.intentId,
            checkToken: typeof rawCheckToken === 'string' ? rawCheckToken.trim() : undefined,
            donorName: existing.displayName,
            isAnonymous: Boolean(existing.isAnonymous),
            updated: true,
          };
        }
      }

      // Credit any pre-existing unattributed jar deposits BEFORE establishing the new donor baseline
      await syncMonobankPersonalStatementForJar(db, snap, {
        autoFinalizePurchases: true,
        autoCreditDonations: true,
        req,
      });
      reconcileMonobankJarLocked(db, snap, {
        autoFinalizePurchases: true,
        autoCreditDonations: true,
        req,
      });

      const intentId = `mji_${now.toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
      const { checkToken, checkTokenHash } = generateJarCheckToken();
      const intent: MonobankJarIntent = {
        intentId,
        jarId: snap.jarId,
        baselineKopecks: snap.amountKopecks,
        ...(!wantsAnonymous && optionalAuth?.account.uid
          ? { guestUid: optionalAuth.account.uid }
          : {}),
        displayName: resolvedName,
        ...(!wantsAnonymous && optionalAuth?.account.photoUrl
          ? { photoUrl: optionalAuth.account.photoUrl }
          : {}),
        ...(wantsAnonymous ? { isAnonymous: true } : {}),
        ipHash,
        checkTokenHash,
        createdAtMs: now,
        expiresAtMs: now + 60 * 60 * 1000,
        status: 'pending',
      };
      persistDonationJarIntent(intent);

      return {
        snap,
        intentId,
        checkToken,
        donorName: resolvedName,
        isAnonymous: wantsAnonymous,
        updated: false,
      };
    });

    if (!result) {
      res.status(503).json({ error: 'Не вдалося з’єднатися з Monobank для перевірки банки.' });
      return;
    }

    res.status(result.updated ? 200 : 201).json({
      intentId: result.intentId,
      ...(result.checkToken ? { checkToken: result.checkToken } : {}),
      jarTitle: result.snap.title,
      minAmountUah: computeJarMinAmountUah(result.snap),
      donorName: result.donorName,
      isAnonymous: result.isAnonymous,
    });
  });

  app.post('/api/monobank/jar/check', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    const ipHash = getClientIpHash(req);
    const rate = checkRateLimit(`mono-jar-check:${ipHash}`, 120, 5 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Забагато перевірок. Зачекайте кілька секунд.' });
      return;
    }

    const db = ensureDatabase();
    if (!(await ensureCloudPaymentStateHydrated(res))) return;
    const { intentId, donorName, checkToken, manual, isAnonymous: rawIsAnonymous } = req.body as {
      intentId?: unknown;
      donorName?: unknown;
      checkToken?: unknown;
      manual?: unknown;
      isAnonymous?: unknown;
    };
    const cleanIntentId = typeof intentId === 'string' ? intentId.trim() : '';
    const initialIntent = cleanIntentId ? loadDonationJarIntent(cleanIntentId) : undefined;
    if (!initialIntent) {
      res.status(404).json({ status: 'expired' });
      return;
    }
    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
    if (!verifyJarIntentAccess(ipHash, initialIntent, checkToken, optionalAuth?.account.uid)) {
      res.status(403).json({ error: 'Немає доступу до цієї перевірки.' });
      return;
    }

    const outcome = await enqueueJarTask(initialIntent.jarId, async () => {
      const intent = loadDonationJarIntent(cleanIntentId);
      if (!intent) {
        return { httpStatus: 404, body: { status: 'expired' } };
      }

      const effectiveAnonymous =
        rawIsAnonymous === true || (rawIsAnonymous !== false && Boolean(intent.isAnonymous));

      const syncToken =
        getCachedAdminToken()?.token ||
        (isVerifiedAdminClaims(optionalAuth?.firebaseClaims ?? null) && optionalAuth?.firebaseIdToken
          ? optionalAuth.firebaseIdToken
          : null);
      const cleanCustomDonorName =
        !effectiveAnonymous &&
        typeof donorName === 'string' &&
        !isGenericAnonymousDonorName(donorName)
          ? donorName.trim().slice(0, 80)
          : '';
      const hasUpgradedIdentity =
        !effectiveAnonymous && Boolean(optionalAuth?.account || cleanCustomDonorName);

      const maybeUpgradeAnonymousDonation = (donation: DonorRecord): boolean => {
        if (!hasUpgradedIdentity || donation.isAnonymous) return false;
        const isGenericAnon =
          !donation.guestUid && isGenericAnonymousDonorName(donation.displayName);
        if (!isGenericAnon) return false;
        if (optionalAuth?.account) {
          donation.guestUid = optionalAuth.account.uid;
          donation.displayName = optionalAuth.account.displayName || cleanCustomDonorName || 'Анонім';
          if (optionalAuth.account.photoUrl) {
            donation.photoUrl = optionalAuth.account.photoUrl;
          }
        } else if (cleanCustomDonorName) {
          donation.displayName = cleanCustomDonorName;
        }
        return true;
      };

      if (intent.status === 'credited') {
        const existingDonation = intent.donationId
          ? db.donations.find((d) => d.id === intent.donationId)
          : undefined;
        if (existingDonation && maybeUpgradeAnonymousDonation(existingDonation)) {
          enqueuePaymentSyncIfNeeded(db, { donationIds: [existingDonation.id] });
          saveDatabase(db, { flushDelayMs: 0, slices: ['community', 'meta'] });
          void persistAndSyncDonationRecord(db, existingDonation, syncToken || undefined);
        }
        return {
          httpStatus: 200,
          body: {
            status: 'credited',
            amountUah: intent.creditedAmountUah,
            donationId: intent.donationId,
            ...(existingDonation ? { donation: existingDonation } : {}),
          },
        };
      }

      if (intent.status === 'cancelled' || Date.now() > intent.expiresAtMs) {
        return { httpStatus: 200, body: { status: 'expired' } };
      }

      if (effectiveAnonymous) {
        if (!intent.isAnonymous || intent.guestUid || intent.photoUrl || intent.displayName !== 'Анонім') {
          intent.isAnonymous = true;
          delete intent.guestUid;
          delete intent.photoUrl;
          intent.displayName = 'Анонім';
          persistDonationJarIntent(intent);
        }
      } else {
        if (rawIsAnonymous === false && intent.isAnonymous) {
          intent.isAnonymous = false;
        }
        if (optionalAuth?.account) {
          intent.guestUid = optionalAuth.account.uid;
          intent.displayName = optionalAuth.account.displayName || intent.displayName;
          if (optionalAuth.account.photoUrl) {
            intent.photoUrl = optionalAuth.account.photoUrl;
          }
          persistDonationJarIntent(intent);
        } else if (cleanCustomDonorName) {
          intent.displayName = cleanCustomDonorName;
          persistDonationJarIntent(intent);
        }
      }

      const snap = await fetchLiveMonobankJarSnapshot(db.monobankJarUrl, {
        forceFresh: manual === true,
      });
      if (!snap || snap.jarId !== intent.jarId) {
        return { httpStatus: 200, body: { status: 'pending' } };
      }

      await syncMonobankPersonalStatementForJar(db, snap, {
        autoFinalizePurchases: true,
        autoCreditDonations: true,
        req,
      });
      const reloadedIntent = loadDonationJarIntent(cleanIntentId);
      if (reloadedIntent && reloadedIntent.status === 'credited') {
        const existingDonation = reloadedIntent.donationId
          ? db.donations.find((d) => d.id === reloadedIntent.donationId)
          : undefined;
        if (existingDonation && maybeUpgradeAnonymousDonation(existingDonation)) {
          enqueuePaymentSyncIfNeeded(db, { donationIds: [existingDonation.id] });
          saveDatabase(db, { flushDelayMs: 0, slices: ['community', 'meta'] });
          void persistAndSyncDonationRecord(db, existingDonation, syncToken || undefined);
        }
        return {
          httpStatus: 200,
          body: {
            status: 'credited',
            amountUah: reloadedIntent.creditedAmountUah,
            donationId: reloadedIntent.donationId,
            ...(existingDonation ? { donation: existingDonation } : {}),
          },
        };
      }

      const watermarkKopecks =
        db.monobankJarWatermark && db.monobankJarWatermark.jarId === snap.jarId
          ? db.monobankJarWatermark.lastAmountKopecks
          : 0;

      if (db.monobankJarWatermark?.jarId === snap.jarId && snap.amountKopecks < watermarkKopecks) {
        const nowIso = new Date().toISOString();
        db.monobankJarWatermark = {
          jarId: snap.jarId,
          ...(snap.extJarId ? { extJarId: snap.extJarId } : {}),
          lastAmountKopecks: snap.amountKopecks,
          reconciledAt: nowIso,
          updatedAt: nowIso,
        };
        lowerPendingJarBaselinesForWithdrawal(snap.jarId, snap.amountKopecks);
        enqueuePaymentSyncIfNeeded(db, { monobankDirty: true });
        saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 3500, slices: ['meta'] });
        void persistAndSyncMonobankState(db, syncToken || undefined);
        return {
          httpStatus: 200,
          body: {
            status: 'pending',
          },
        };
      }

      const effectiveFloor = Math.max(intent.baselineKopecks, watermarkKopecks);
      const deltaKopecks = snap.amountKopecks - effectiveFloor;
      const reservedPurchaseKopecks = computeReservedPurchaseKopecks(snap.jarId, deltaKopecks);
      const availableDonationDeltaKopecks = Math.max(0, deltaKopecks - reservedPurchaseKopecks);
      const amountUah = Math.round(availableDonationDeltaKopecks / 100);

      if (availableDonationDeltaKopecks >= 100 && amountUah >= 1) {
        const nowIso = new Date().toISOString();
        const isAnon = Boolean(intent.isAnonymous || effectiveAnonymous);
        const record: DonorRecord = {
          id: `don_mono_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
          ...(!isAnon && intent.guestUid ? { guestUid: intent.guestUid } : {}),
          displayName: isAnon ? 'Анонім' : intent.displayName || 'Анонім',
          ...(!isAnon && intent.photoUrl ? { photoUrl: intent.photoUrl } : {}),
          ...(isAnon ? { isAnonymous: true } : {}),
          amountUah,
          note: 'Донат у банку Монобанку',
          donatedAt: nowIso,
        };

        const nextWatermarkKopecks = Math.min(
          snap.amountKopecks,
          effectiveFloor + availableDonationDeltaKopecks
        );
        db.monobankJarWatermark = {
          jarId: snap.jarId,
          ...(snap.extJarId ? { extJarId: snap.extJarId } : {}),
          lastAmountKopecks: nextWatermarkKopecks,
          reconciledAt: nowIso,
          updatedAt: nowIso,
        };
        intent.status = 'credited';
        intent.creditedAmountUah = amountUah;
        intent.donationId = record.id;
        persistDonationJarIntent(intent);

        db.donations.unshift(record);
        enqueuePaymentSyncIfNeeded(db, {
          donationIds: [record.id],
          monobankDirty: true,
        });
        saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'community'] });

        const chatDonorLabel = record.isAnonymous ? 'Анонім' : record.displayName || 'Анонім';
        appendSystemNewsMessage(db, {
          systemKind: 'donation',
          dedupeKey: `donation:${record.id}`,
          text: `${chatDonorLabel} підтримав(ла) проєкт донатом на ${record.amountUah.toLocaleString('uk-UA')} ₴`,
          createdAt: record.donatedAt,
        });

        void persistAndSyncDonationRecord(db, record, syncToken || undefined);
        void persistAndSyncMonobankState(db, syncToken || undefined);

        return {
          httpStatus: 200,
          body: {
            status: 'credited',
            amountUah,
            donation: record,
          },
        };
      }

      // If background reconciliation or leaderboard polling credited this jar deposit as 'Анонім'
      // right before the user polled with their account/name, attribute that recent deposit to them.
      if (hasUpgradedIdentity) {
        const nowMs = Date.now();
        const recentUnlinkedDonation = db.donations.find((d) => {
          if (d.isAnonymous) return false;
          if (d.note !== 'Донат у банку Монобанку') return false;
          if (d.guestUid || !isGenericAnonymousDonorName(d.displayName)) return false;
          const donatedMs = Date.parse(d.donatedAt) || 0;
          return donatedMs >= intent.createdAtMs - 5_000 && nowMs - donatedMs <= 180_000;
        });
        if (recentUnlinkedDonation && maybeUpgradeAnonymousDonation(recentUnlinkedDonation)) {
          intent.status = 'credited';
          intent.creditedAmountUah = recentUnlinkedDonation.amountUah;
          intent.donationId = recentUnlinkedDonation.id;
          persistDonationJarIntent(intent);
          enqueuePaymentSyncIfNeeded(db, { donationIds: [recentUnlinkedDonation.id] });
          saveDatabase(db, { flushDelayMs: 0, slices: ['community', 'meta'] });
          void persistAndSyncDonationRecord(db, recentUnlinkedDonation, syncToken || undefined);
          return {
            httpStatus: 200,
            body: {
              status: 'credited',
              amountUah: recentUnlinkedDonation.amountUah,
              donationId: recentUnlinkedDonation.id,
              donation: recentUnlinkedDonation,
            },
          };
        }
      }

      return {
        httpStatus: 200,
        body: {
          status: 'pending',
        },
      };
    });

    res.status(outcome.httpStatus).json(outcome.body);
  });

  app.post('/api/prose/:id/monobank-jar/intent', prosePurchaseLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    if (!(await ensureCloudPaymentStateHydrated(res))) return;

    const db = ensureDatabase();
    if (!db.monobankJarUrl) {
      res.status(503).json({ error: 'Оплата через «Підтримати через Монобанк» ще не налаштована.' });
      return;
    }
    const jarId = extractMonobankJarShortId(db.monobankJarUrl);
    if (!jarId) {
      res.status(503).json({ error: 'Некоректне посилання на банку Монобанку.' });
      return;
    }

    const { id } = req.params;
    const work = db.prose.find((p) => p.id === id);
    if (!work) {
      res.status(404).json({ error: 'Твір не знайдено.' });
      return;
    }

    const basePriceUah = Number(work.priceUah || 0);
    if (resolveProseAccessMode(work) !== 'paid' || basePriceUah <= 0) {
      res.status(400).json({ error: 'Цей твір не потребує оплати.' });
      return;
    }

    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
    const tgSub = await verifyTelegramSubscriberForRequest(req, db, { forceFresh: true });
    if (tgSub.tokenValid && !tgSub.subscribed) {
      res.status(403).json({
        error:
          tgSub.error ||
          'Підписку на Telegram-канал не підтверджено. Оновіть перевірку підписки для оплати зі знижкою.',
      });
      return;
    }

    const pricing = getProseDiscountCalculation(basePriceUah, {
      authDiscountPercent: db.proseAuthDiscountPercent,
      isAuthorized: Boolean(optionalAuth),
      telegramDiscountPercent: db.proseTelegramDiscountPercent ?? 50,
      isTelegramSubscribed: tgSub.subscribed,
    });
    const effectivePriceUah = pricing.finalPriceUah;

    const { buyerName, buyerEmail } = req.body as {
      buyerName?: unknown;
      buyerEmail?: unknown;
    };
    const cleanName = typeof buyerName === 'string' ? buyerName.trim().slice(0, 80) : '';
    const cleanEmail = typeof buyerEmail === 'string' ? buyerEmail.trim().toLowerCase().slice(0, 140) : '';
    if (cleanName.length < 2 || !cleanEmail.includes('@')) {
      res.status(400).json({ error: 'Будь ласка, вкажіть ім’я та коректний email.' });
      return;
    }

    const ipHash = getClientIpHash(req);

    const created = await enqueueJarTask(jarId, async () => {
      const snap = await fetchLiveMonobankJarSnapshot(db.monobankJarUrl);
      if (!snap) return null;

      cleanupExpiredMonobankIntents();
      await syncMonobankPersonalStatementForJar(db, snap, {
        autoFinalizePurchases: true,
        autoCreditDonations: true,
        req,
      });
      reconcileMonobankJarLocked(db, snap, {
        autoFinalizePurchases: true,
        autoCreditDonations: true,
        req,
      });

      const jarMinAmountUah = computeJarMinAmountUah(snap);
      const jarPayAmountUah = Math.max(effectivePriceUah, jarMinAmountUah);
      const expectedAmountKopecks = Math.max(100, Math.round(jarPayAmountUah * 100));

      const now = Date.now();
      const orderCode = generateHighEntropyOrderCode(db);
      const intentId = `mpj_${now.toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
      const { checkToken, checkTokenHash } = generateJarCheckToken();

      createPendingProseOrder(db, work, {
        orderCode,
        invoiceId: intentId,
        cleanName,
        cleanEmail,
        effectivePriceUah: jarPayAmountUah,
        guestUid: optionalAuth?.account.uid,
        providerLabel: 'Монобанк (Банка)',
        encryptionProtocol: 'Monobank Jar · Live Verification',
      });

      const intent: MonobankProseJarIntent = {
        intentId,
        jarId: snap.jarId,
        baselineKopecks: snap.amountKopecks,
        proseId: work.id,
        expectedAmountUah: jarPayAmountUah,
        expectedAmountKopecks,
        orderCode,
        buyerName: cleanName,
        buyerEmail: cleanEmail,
        ...(optionalAuth?.account.uid ? { guestUid: optionalAuth.account.uid } : {}),
        ipHash,
        checkTokenHash,
        createdAtMs: now,
        expiresAtMs: now + 60 * 60 * 1000,
        status: 'pending',
      };
      if (!(await persistProseJarIntentAsync(intent))) return null;

      return {
        intentId,
        checkToken,
        jarTitle: snap.title,
        orderCode,
        jarPayAmountUah,
        jarMinAmountUah,
      };
    });

    if (!created) {
      res.status(503).json({ error: 'Не вдалося з’єднатися з Monobank для перевірки банки.' });
      return;
    }

    res.status(201).json({
      intentId: created.intentId,
      checkToken: created.checkToken,
      mode: 'jar',
      jarUrl: db.monobankJarUrl,
      jarTitle: created.jarTitle,
      orderCode: created.orderCode,
      amountUah: created.jarPayAmountUah,
      discountedPriceUah: effectivePriceUah,
      jarMinAmountUah: created.jarMinAmountUah,
      minAmountAdjusted: created.jarPayAmountUah > effectivePriceUah,
    });
  });

  const buildPaidProseResponse = (
    work: RawProseWork,
    orderCode: string,
    unlockedAccess: PurchasedAccess
  ) => ({
    paid: true,
    status: 'paid' as const,
    orderCode,
    unlockedAccess,
    content: work.content,
    chapters: Array.isArray(work.chapters) ? work.chapters : [],
    hasPdf: Boolean(work.pdfStorageKey),
    pdfFileName: work.pdfFileName,
    pdfFileSize: work.pdfFileSize,
  });

  app.post('/api/prose/:id/monobank-jar/check', proseStatusLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const db = ensureDatabase();
    if (!(await ensureCloudPaymentStateHydrated(res))) return;
    const { id } = req.params;
    const work = db.prose.find((p) => p.id === id);
    if (!work) {
      res.status(404).json({ error: 'Твір не знайдено.' });
      return;
    }

    const { intentId, checkToken, manual } = req.body as {
      intentId?: unknown;
      checkToken?: unknown;
      manual?: unknown;
    };
    const cleanIntentId = typeof intentId === 'string' ? intentId.trim() : '';
    const initialIntent = cleanIntentId ? loadProseJarIntent(cleanIntentId, work.id) : undefined;
    if (!initialIntent || initialIntent.status === 'cancelled') {
      res.status(404).json({
        paid: false,
        status: initialIntent?.status === 'cancelled' ? 'cancelled' : 'expired',
        error: 'Запит на оплату не знайдено або його термін дії завершився.',
      });
      return;
    }

    const ipHash = getClientIpHash(req);
    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
    if (!verifyJarIntentAccess(ipHash, initialIntent, checkToken, optionalAuth?.account.uid)) {
      res.status(403).json({ error: 'Немає доступу до цієї перевірки оплати.' });
      return;
    }

    const outcome = await enqueueJarTask(initialIntent.jarId, async () => {
      const intent = loadProseJarIntent(cleanIntentId, work.id);
      if (!intent || intent.status === 'cancelled') {
        return {
          httpStatus: 404,
          body: {
            paid: false,
            status: intent?.status === 'cancelled' ? 'cancelled' : 'expired',
            error: 'Запит на оплату не знайдено або його термін дії завершився.',
          },
        };
      }

      if (intent.status === 'paid' && intent.finalizedOrderCode) {
        const existingOrder = db.orders.find((o) => o.orderCode === intent.finalizedOrderCode);
        if (existingOrder) {
          dispatchReceiptAsync(db, req, existingOrder, intent.buyerName, intent.buyerEmail);
        }
        const unlockedItem =
          existingOrder?.items.find((it) => it.proseId === work.id || it.productId === work.id) || {
            productId: work.id,
            proseId: work.id,
            orderCode: intent.finalizedOrderCode,
            title: work.title,
            type: 'prose_access' as const,
            purchasedAt: existingOrder?.createdAt || new Date().toISOString(),
            paymentTransactionId: intent.intentId,
            hasPdf: Boolean(work.pdfStorageKey),
            pdfFileName: work.pdfFileName,
            pdfFileSize: work.pdfFileSize,
          };
        return {
          httpStatus: 200,
          body: buildPaidProseResponse(work, intent.finalizedOrderCode, unlockedItem),
        };
      }

      if (Date.now() > intent.expiresAtMs) {
        return { httpStatus: 200, body: { paid: false, status: 'expired' } };
      }

      const snap = await fetchLiveMonobankJarSnapshot(db.monobankJarUrl, {
        forceFresh: manual === true,
      });
      if (!snap || snap.jarId !== intent.jarId) {
        return { httpStatus: 200, body: { paid: false, status: 'pending' } };
      }

      await syncMonobankPersonalStatementForJar(db, snap, {
        autoFinalizePurchases: true,
        autoCreditDonations: true,
        req,
      });
      if (intent.status === 'paid' && intent.finalizedOrderCode) {
        const existingOrder = db.orders.find((o) => o.orderCode === intent.finalizedOrderCode);
        const unlockedItem =
          existingOrder?.items.find((it) => it.proseId === work.id || it.productId === work.id) || {
            productId: work.id,
            proseId: work.id,
            orderCode: intent.finalizedOrderCode,
            title: work.title,
            type: 'prose_access' as const,
            purchasedAt: existingOrder?.createdAt || new Date().toISOString(),
            paymentTransactionId: existingOrder?.payment?.transactionId || intent.intentId,
            hasPdf: Boolean(work.pdfStorageKey),
            pdfFileName: work.pdfFileName,
            pdfFileSize: work.pdfFileSize,
          };
        return {
          httpStatus: 200,
          body: buildPaidProseResponse(work, intent.finalizedOrderCode, unlockedItem),
        };
      }

      const watermarkKopecks =
        db.monobankJarWatermark && db.monobankJarWatermark.jarId === snap.jarId
          ? db.monobankJarWatermark.lastAmountKopecks
          : 0;

      if (db.monobankJarWatermark?.jarId === snap.jarId && snap.amountKopecks < watermarkKopecks) {
        const nowIso = new Date().toISOString();
        db.monobankJarWatermark = {
          jarId: snap.jarId,
          ...(snap.extJarId ? { extJarId: snap.extJarId } : {}),
          lastAmountKopecks: snap.amountKopecks,
          reconciledAt: nowIso,
          updatedAt: nowIso,
        };
        lowerPendingJarBaselinesForWithdrawal(snap.jarId, snap.amountKopecks);
        enqueuePaymentSyncIfNeeded(db, { monobankDirty: true });
        saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 3500, slices: ['meta'] });
        void persistAndSyncMonobankState(db);
        return {
          httpStatus: 200,
          body: {
            paid: false,
            status: 'pending',
            remainingUah: intent.expectedAmountUah,
          },
        };
      }

      const effectiveFloor = Math.max(intent.baselineKopecks, watermarkKopecks);
      const deltaKopecks = snap.amountKopecks - effectiveFloor;

      if (deltaKopecks >= intent.expectedAmountKopecks) {
        const nowIso = new Date().toISOString();
        const nextWatermarkKopecks = Math.min(
          snap.amountKopecks,
          effectiveFloor + intent.expectedAmountKopecks
        );
        db.monobankJarWatermark = {
          jarId: snap.jarId,
          ...(snap.extJarId ? { extJarId: snap.extJarId } : {}),
          lastAmountKopecks: nextWatermarkKopecks,
          reconciledAt: nowIso,
          updatedAt: nowIso,
        };

        const { orderCode, unlockedAccess, orderRecord } = finalizeProsePaidOrder(db, work, {
          cleanName: intent.buyerName,
          cleanEmail: intent.buyerEmail,
          effectivePriceUah: intent.expectedAmountUah,
          providerLabel: 'Монобанк (Банка)',
          transactionId: intent.intentId,
          orderCode: intent.orderCode,
          encryptionProtocol: 'Monobank Jar · Live Verification',
          guestUid: intent.guestUid || optionalAuth?.account.uid,
        });

        intent.status = 'paid';
        intent.finalizedOrderCode = orderCode;
        const intentSynced = await persistProseJarIntentAsync(intent);

        enqueuePaymentSyncIfNeeded(db, {
          monobankDirty: true,
          orderCodes: [orderRecord.orderCode],
        });
        saveDatabase(db, {
          flushDelayMs: 0,
          slices: ['meta', 'community'],
          ordersDirty: [orderRecord.orderCode],
        });
        const orderSynced = await persistAndSyncOrderRecord(
          db,
          orderRecord,
          optionalAuth?.firebaseClaims?.uid || orderRecord.guestUid || undefined,
          getCachedAdminToken()?.token || optionalAuth?.firebaseIdToken
        );
        const monobankSynced = await persistAndSyncMonobankState(db);
        if (!intentSynced || !orderSynced || !monobankSynced) {
          return {
            httpStatus: 503,
            body: { error: 'Оплату підтверджено, але доступ іще зберігається у Firebase. Спробуйте оновити сторінку.' },
          };
        }
        dispatchReceiptAsync(db, req, orderRecord, intent.buyerName, intent.buyerEmail);

        if (optionalAuth?.account && optionalAuth.firebaseClaims && optionalAuth.firebaseIdToken) {
          if (!orderRecord.guestUid || orderRecord.guestUid === optionalAuth.account.uid) {
            void syncPublicUserProfileToFirestore(
              {
                firebaseUid: optionalAuth.firebaseClaims.uid,
                guestUid: optionalAuth.account.uid,
                displayName: optionalAuth.account.displayName,
                photoUrl: optionalAuth.account.photoUrl,
                likedPoemIds: optionalAuth.account.likedPoemIds,
                totalTimeSeconds: optionalAuth.account.totalTimeSeconds,
                purchasesCount: optionalAuth.account.purchasesCount,
                donorChatText: optionalAuth.account.donorChatText,
              },
              optionalAuth.firebaseIdToken
            );
          }
        }

        return {
          httpStatus: 200,
          body: buildPaidProseResponse(work, orderCode, unlockedAccess),
        };
      }

      return {
        httpStatus: 200,
        body: {
          paid: false,
          status: 'pending',
          remainingUah: Math.max(
            1,
            Math.ceil((intent.expectedAmountKopecks - Math.max(0, deltaKopecks)) / 100)
          ),
        },
      };
    });

    res.status(outcome.httpStatus).json(outcome.body);
  });

  app.post('/api/prose/:id/monobank-jar/cancel', proseStatusLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const db = ensureDatabase();
    if (!(await ensureCloudPaymentStateHydrated(res))) return;
    const { id } = req.params;
    const work = db.prose.find((p) => p.id === id);
    if (!work) {
      res.status(404).json({ error: 'Твір не знайдено.' });
      return;
    }

    const { intentId, checkToken } = req.body as { intentId?: unknown; checkToken?: unknown };
    const cleanIntentId = typeof intentId === 'string' ? intentId.trim() : '';
    const initialIntent = cleanIntentId ? loadProseJarIntent(cleanIntentId, work.id) : undefined;
    if (!initialIntent) {
      res.json({ cancelled: true, paid: false, status: 'cancelled' });
      return;
    }

    const ipHash = getClientIpHash(req);
    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
    if (!verifyJarIntentAccess(ipHash, initialIntent, checkToken, optionalAuth?.account.uid)) {
      res.status(403).json({ error: 'Немає доступу до цього запиту оплати.' });
      return;
    }

    const outcome = await enqueueJarTask(initialIntent.jarId, async () => {
      const intent = loadProseJarIntent(cleanIntentId, work.id);
      if (!intent) {
        return { cancelled: true, paid: false, status: 'cancelled' };
      }
      if (intent.status === 'paid' && intent.finalizedOrderCode) {
        const existingOrder = db.orders.find((o) => o.orderCode === intent.finalizedOrderCode);
        const unlockedItem =
          existingOrder?.items.find((it) => it.proseId === work.id || it.productId === work.id) || {
            productId: work.id,
            proseId: work.id,
            orderCode: intent.finalizedOrderCode,
            title: work.title,
            type: 'prose_access' as const,
            purchasedAt: existingOrder?.createdAt || new Date().toISOString(),
            paymentTransactionId: intent.intentId,
            hasPdf: Boolean(work.pdfStorageKey),
            pdfFileName: work.pdfFileName,
            pdfFileSize: work.pdfFileSize,
          };
        return {
          cancelled: false,
          ...buildPaidProseResponse(work, intent.finalizedOrderCode, unlockedItem),
        };
      }

      if (intent.status === 'pending' && db.monobankJarUrl) {
        const snap = await fetchLiveMonobankJarSnapshot(db.monobankJarUrl, { forceFresh: true });
        if (snap && snap.jarId === intent.jarId) {
          const watermarkKopecks =
            db.monobankJarWatermark && db.monobankJarWatermark.jarId === snap.jarId
              ? db.monobankJarWatermark.lastAmountKopecks
              : 0;
          if (!(db.monobankJarWatermark?.jarId === snap.jarId && snap.amountKopecks < watermarkKopecks)) {
            const effectiveFloor = Math.max(intent.baselineKopecks, watermarkKopecks);
            const deltaKopecks = snap.amountKopecks - effectiveFloor;
            if (deltaKopecks >= intent.expectedAmountKopecks) {
              const nowIso = new Date().toISOString();
              db.monobankJarWatermark = {
                jarId: snap.jarId,
                ...(snap.extJarId ? { extJarId: snap.extJarId } : {}),
                lastAmountKopecks: Math.min(snap.amountKopecks, effectiveFloor + intent.expectedAmountKopecks),
                reconciledAt: nowIso,
                updatedAt: nowIso,
              };
              const { orderCode, unlockedAccess, orderRecord } = finalizeProsePaidOrder(db, work, {
                cleanName: intent.buyerName,
                cleanEmail: intent.buyerEmail,
                effectivePriceUah: intent.expectedAmountUah,
                providerLabel: 'Монобанк (Банка)',
                transactionId: intent.intentId,
                orderCode: intent.orderCode,
                encryptionProtocol: 'Monobank Jar · Live Verification',
                guestUid: intent.guestUid || optionalAuth?.account.uid,
              });
              intent.status = 'paid';
              intent.finalizedOrderCode = orderCode;
              persistProseJarIntent(intent);
              enqueuePaymentSyncIfNeeded(db, {
                monobankDirty: true,
                orderCodes: [orderRecord.orderCode],
              });
              saveDatabase(db, {
                flushDelayMs: 0,
                slices: ['meta', 'community'],
                ordersDirty: [orderRecord.orderCode],
              });
              dispatchReceiptAsync(db, req, orderRecord, intent.buyerName, intent.buyerEmail);
              void persistAndSyncOrderRecord(db, orderRecord, orderRecord.guestUid || undefined);
              void persistAndSyncMonobankState(db);
              return {
                cancelled: false,
                ...buildPaidProseResponse(work, orderCode, unlockedAccess),
              };
            }
          }
        }
      }

      if (intent.status !== 'cancelled') {
        intent.status = 'cancelled';
        persistProseJarIntent(intent);
        const pendingOrder = db.orders.find(
          (o) => o.orderCode === intent.orderCode && o.payment?.status === 'pending'
        );
        if (pendingOrder?.payment) {
          pendingOrder.payment.status = 'failed';
          saveDatabase(db, { flushDelayMs: 0, slices: [], ordersDirty: [pendingOrder.orderCode] });
        }
      }
      return { cancelled: true, paid: false, status: 'cancelled' };
    });

    res.json(outcome);
  });

  app.post('/api/orders/monobank-jar/intent', ordersCreateLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    if (!(await ensureCloudPaymentStateHydrated(res))) return;

    const db = ensureDatabase();
    if (!db.monobankJarUrl) {
      res.status(503).json({ error: 'Оплата через «Підтримати через Монобанк» ще не налаштована.' });
      return;
    }
    const jarId = extractMonobankJarShortId(db.monobankJarUrl);
    if (!jarId) {
      res.status(503).json({ error: 'Некоректне посилання на банку Монобанку.' });
      return;
    }

    const { productIds, buyerName, buyerEmail, shipping } = req.body as {
      productIds?: unknown;
      buyerName?: unknown;
      buyerEmail?: unknown;
      shipping?: Partial<ShippingDetails>;
    };

    if (!Array.isArray(productIds) || productIds.length === 0) {
      res.status(400).json({ error: 'Оберіть хоча б одне видання.' });
      return;
    }

    const uniqueIds = Array.from(new Set(productIds.filter((id): id is string => typeof id === 'string')));
    const matchedProducts = uniqueIds
      .map((id) => db.products.find((p) => p.id === id))
      .filter((p): p is RawStoreProduct => Boolean(p));

    if (matchedProducts.length === 0) {
      res.status(404).json({ error: 'Обрані видання не знайдено.' });
      return;
    }

    const totalUah = matchedProducts.reduce((sum, p) => sum + getEffectivePriceUah(p), 0);
    if (!Number.isFinite(totalUah) || totalUah <= 0) {
      res.status(400).json({ error: 'Сума замовлення має перевищувати 0 грн.' });
      return;
    }

    const cleanName = typeof buyerName === 'string' ? buyerName.trim().slice(0, 80) : '';
    const cleanEmail = typeof buyerEmail === 'string' ? buyerEmail.trim().toLowerCase().slice(0, 140) : '';
    if (cleanName.length < 2 || !cleanEmail.includes('@')) {
      res.status(400).json({ error: 'Будь ласка, вкажіть ім’я та коректний email.' });
      return;
    }

    const requiresShipping = matchedProducts.some((p) => isPhysicalProduct(p.type));
    let sanitizedShipping: ShippingDetails | undefined;

    if (requiresShipping) {
      const recipientName =
        typeof shipping?.recipientName === 'string' && shipping.recipientName.trim()
          ? shipping.recipientName.trim().slice(0, 100)
          : cleanName;
      const phone = typeof shipping?.phone === 'string' ? shipping.phone.trim().slice(0, 40) : '';
      const city = typeof shipping?.city === 'string' ? shipping.city.trim().slice(0, 80) : '';
      const addressOrBranch =
        typeof shipping?.addressOrBranch === 'string' ? shipping.addressOrBranch.trim().slice(0, 180) : '';
      if (shipping?.carrier && shipping.carrier !== 'nova_poshta') {
        res.status(400).json({ error: 'Доставка доступна лише Новою Поштою.' });
        return;
      }
      if (phone.replace(/\D/g, '').length < 9 || city.length < 2 || addressOrBranch.length < 3) {
        res.status(400).json({
          error: 'Для доставки фізичної книги або антирамки заповніть телефон, місто та відділення або поштомат Нової Пошти.',
        });
        return;
      }
      sanitizedShipping = {
        recipientName,
        phone,
        carrier: 'nova_poshta',
        city,
        addressOrBranch,
        comment:
          typeof shipping?.comment === 'string' && shipping.comment.trim()
            ? shipping.comment.trim().slice(0, 200)
            : undefined,
      };
    }

    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
    const ipHash = getClientIpHash(req);

    const created = await enqueueJarTask(jarId, async () => {
      const snap = await fetchLiveMonobankJarSnapshot(db.monobankJarUrl);
      if (!snap) return null;

      cleanupExpiredMonobankIntents();
      await syncMonobankPersonalStatementForJar(db, snap, {
        autoFinalizePurchases: true,
        autoCreditDonations: true,
        req,
      });
      reconcileMonobankJarLocked(db, snap, {
        autoFinalizePurchases: true,
        autoCreditDonations: true,
        req,
      });

      const jarMinAmountUah = computeJarMinAmountUah(snap);
      const jarPayAmountUah = Math.max(totalUah, jarMinAmountUah);
      const expectedAmountKopecks = Math.max(100, Math.round(jarPayAmountUah * 100));

      const now = Date.now();
      const orderCode = generateHighEntropyOrderCode(db);
      const intentId = `msj_${now.toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
      const { checkToken, checkTokenHash } = generateJarCheckToken();

      const createdAt = new Date().toISOString();
      const encryptedPii = encryptOrderPii(
        {
          buyerName: cleanName,
          buyerEmail: cleanEmail,
          shipping: sanitizedShipping,
        },
        orderCode
      );
      const pendingOrderRecord: OrderRecord = {
        orderCode,
        ...(optionalAuth?.account.uid ? { guestUid: optionalAuth.account.uid } : {}),
        buyerName: maskPersonName(cleanName),
        buyerEmail: maskEmailAddress(cleanEmail),
        buyerNameMasked: maskPersonName(cleanName),
        buyerEmailMasked: maskEmailAddress(cleanEmail),
        buyerEmailHash: hashBuyerEmailLookup(cleanEmail),
        encryptedPii,
        createdAt,
        totalUah: jarPayAmountUah,
        payment: {
          status: 'pending',
          providerLabel: 'Монобанк (Банка)',
          method: 'monobank',
          encryptionProtocol: 'Monobank Jar · Live Verification',
          transactionId: intentId,
          paidAt: '',
        },
        items: [],
        pendingProductIds: matchedProducts.map((p) => p.id),
      };
      db.orders.unshift(pendingOrderRecord);
      saveDatabase(db, { flushDelayMs: 0, slices: [], ordersDirty: [pendingOrderRecord.orderCode] });

      const intent: MonobankStoreJarIntent = {
        intentId,
        jarId: snap.jarId,
        baselineKopecks: snap.amountKopecks,
        productIds: matchedProducts.map((p) => p.id),
        expectedAmountUah: jarPayAmountUah,
        expectedAmountKopecks,
        orderCode,
        buyerName: cleanName,
        buyerEmail: cleanEmail,
        ...(optionalAuth?.account.uid ? { guestUid: optionalAuth.account.uid } : {}),
        ipHash,
        checkTokenHash,
        createdAtMs: now,
        expiresAtMs: now + 60 * 60 * 1000,
        status: 'pending',
      };
      if (!(await persistStoreJarIntentAsync(intent))) return null;

      return {
        intentId,
        checkToken,
        jarTitle: snap.title,
        orderCode,
        jarPayAmountUah,
        jarMinAmountUah,
      };
    });

    if (!created) {
      res.status(503).json({ error: 'Не вдалося з’єднатися з Monobank для перевірки банки.' });
      return;
    }

    res.status(201).json({
      mode: 'jar',
      intentId: created.intentId,
      checkToken: created.checkToken,
      jarUrl: db.monobankJarUrl,
      jarTitle: created.jarTitle,
      orderCode: created.orderCode,
      totalUah: created.jarPayAmountUah,
      orderTotalUah: totalUah,
      jarMinAmountUah: created.jarMinAmountUah,
      minAmountAdjusted: created.jarPayAmountUah > totalUah,
    });
  });

  const buildPaidOrderResponse = (orderRecord: OrderRecord, unlockedItems: PurchasedAccess[]) => ({
    paid: true,
    status: 'paid' as const,
    order: {
      orderCode: orderRecord.orderCode,
      createdAt: orderRecord.createdAt,
      totalUah: orderRecord.totalUah,
      payment: orderRecord.payment,
      items: unlockedItems,
    },
  });

  app.post('/api/orders/monobank-jar/check', ordersStatusLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const db = ensureDatabase();
    if (!(await ensureCloudPaymentStateHydrated(res))) return;
    const { intentId, checkToken, manual } = req.body as {
      intentId?: unknown;
      checkToken?: unknown;
      manual?: unknown;
    };
    const cleanIntentId = typeof intentId === 'string' ? intentId.trim() : '';
    const initialIntent = cleanIntentId ? loadStoreJarIntent(cleanIntentId) : undefined;
    if (!initialIntent || initialIntent.status === 'cancelled') {
      res.status(404).json({
        paid: false,
        status: initialIntent?.status === 'cancelled' ? 'cancelled' : 'expired',
        error: 'Запит на оплату не знайдено або його термін дії завершився.',
      });
      return;
    }

    const ipHash = getClientIpHash(req);
    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
    if (!verifyJarIntentAccess(ipHash, initialIntent, checkToken, optionalAuth?.account.uid)) {
      res.status(403).json({ error: 'Немає доступу до цієї перевірки оплати.' });
      return;
    }

    const outcome = await enqueueJarTask(initialIntent.jarId, async () => {
      const intent = loadStoreJarIntent(cleanIntentId);
      if (!intent || intent.status === 'cancelled') {
        return {
          httpStatus: 404,
          body: {
            paid: false,
            status: intent?.status === 'cancelled' ? 'cancelled' : 'expired',
            error: 'Запит на оплату не знайдено або його термін дії завершився.',
          },
        };
      }

      if (intent.status === 'paid' && intent.finalizedOrderCode) {
        const existingOrder = db.orders.find((o) => o.orderCode === intent.finalizedOrderCode);
        if (existingOrder && existingOrder.payment?.status === 'paid' && existingOrder.items.length > 0) {
          dispatchReceiptAsync(db, req, existingOrder, intent.buyerName, intent.buyerEmail);
          return {
            httpStatus: 200,
            body: buildPaidOrderResponse(existingOrder, existingOrder.items),
          };
        }
      }

      if (Date.now() > intent.expiresAtMs) {
        return { httpStatus: 200, body: { paid: false, status: 'expired' } };
      }

      const snap = await fetchLiveMonobankJarSnapshot(db.monobankJarUrl, {
        forceFresh: manual === true,
      });
      if (!snap || snap.jarId !== intent.jarId) {
        return { httpStatus: 200, body: { paid: false, status: 'pending' } };
      }

      await syncMonobankPersonalStatementForJar(db, snap, {
        autoFinalizePurchases: true,
        autoCreditDonations: true,
        req,
      });
      if (intent.status === 'paid' && intent.finalizedOrderCode) {
        const existingOrder = db.orders.find((o) => o.orderCode === intent.finalizedOrderCode);
        if (existingOrder && existingOrder.payment?.status === 'paid' && existingOrder.items.length > 0) {
          return {
            httpStatus: 200,
            body: buildPaidOrderResponse(existingOrder, existingOrder.items),
          };
        }
      }

      const watermarkKopecks =
        db.monobankJarWatermark && db.monobankJarWatermark.jarId === snap.jarId
          ? db.monobankJarWatermark.lastAmountKopecks
          : 0;

      if (db.monobankJarWatermark?.jarId === snap.jarId && snap.amountKopecks < watermarkKopecks) {
        const nowIso = new Date().toISOString();
        db.monobankJarWatermark = {
          jarId: snap.jarId,
          ...(snap.extJarId ? { extJarId: snap.extJarId } : {}),
          lastAmountKopecks: snap.amountKopecks,
          reconciledAt: nowIso,
          updatedAt: nowIso,
        };
        lowerPendingJarBaselinesForWithdrawal(snap.jarId, snap.amountKopecks);
        enqueuePaymentSyncIfNeeded(db, { monobankDirty: true });
        saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 3500, slices: ['meta'] });
        void persistAndSyncMonobankState(db);
        return {
          httpStatus: 200,
          body: {
            paid: false,
            status: 'pending',
            remainingUah: intent.expectedAmountUah,
          },
        };
      }

      const effectiveFloor = Math.max(intent.baselineKopecks, watermarkKopecks);
      const deltaKopecks = snap.amountKopecks - effectiveFloor;

      if (deltaKopecks >= intent.expectedAmountKopecks) {
        const nowIso = new Date().toISOString();
        const nextWatermarkKopecks = Math.min(
          snap.amountKopecks,
          effectiveFloor + intent.expectedAmountKopecks
        );
        db.monobankJarWatermark = {
          jarId: snap.jarId,
          ...(snap.extJarId ? { extJarId: snap.extJarId } : {}),
          lastAmountKopecks: nextWatermarkKopecks,
          reconciledAt: nowIso,
          updatedAt: nowIso,
        };

        const { orderRecord, unlockedItems } = finalizePendingStoreOrder(
          db,
          {
            invoiceId: intent.intentId,
            orderCode: intent.orderCode,
            productIds: intent.productIds,
            amountUah: intent.expectedAmountUah,
            buyerName: intent.buyerName,
            buyerEmail: intent.buyerEmail,
            guestUid: intent.guestUid,
            status: 'success',
            createdAtMs: intent.createdAtMs,
            expiresAtMs: intent.expiresAtMs,
          },
          {
            providerLabel: 'Монобанк (Банка)',
            encryptionProtocol: 'Monobank Jar · Live Verification',
          }
        );

        intent.status = 'paid';
        intent.finalizedOrderCode = orderRecord.orderCode;
        const intentSynced = await persistStoreJarIntentAsync(intent);

        enqueuePaymentSyncIfNeeded(db, {
          monobankDirty: true,
          orderCodes: [orderRecord.orderCode],
        });
        saveDatabase(db, {
          flushDelayMs: 0,
          slices: ['meta', 'community'],
          ordersDirty: [orderRecord.orderCode],
        });
        const orderSynced = await persistAndSyncOrderRecord(
          db,
          orderRecord,
          orderRecord.guestUid || optionalAuth?.firebaseClaims?.uid || undefined,
          getCachedAdminToken()?.token || optionalAuth?.firebaseIdToken
        );
        const monobankSynced = await persistAndSyncMonobankState(db);
        if (!intentSynced || !orderSynced || !monobankSynced) {
          return {
            httpStatus: 503,
            body: { error: 'Оплату підтверджено, але доступ іще зберігається у Firebase. Спробуйте оновити сторінку.' },
          };
        }
        dispatchReceiptAsync(db, req, orderRecord, intent.buyerName, intent.buyerEmail);

        if (optionalAuth?.account && optionalAuth.firebaseClaims && optionalAuth.firebaseIdToken) {
          if (!orderRecord.guestUid || orderRecord.guestUid === optionalAuth.account.uid) {
            void syncPublicUserProfileToFirestore(
              {
                firebaseUid: optionalAuth.firebaseClaims.uid,
                guestUid: optionalAuth.account.uid,
                displayName: optionalAuth.account.displayName,
                photoUrl: optionalAuth.account.photoUrl,
                likedPoemIds: optionalAuth.account.likedPoemIds,
                totalTimeSeconds: optionalAuth.account.totalTimeSeconds,
                purchasesCount: optionalAuth.account.purchasesCount,
                donorChatText: optionalAuth.account.donorChatText,
              },
              optionalAuth.firebaseIdToken
            );
          }
        }

        return {
          httpStatus: 200,
          body: buildPaidOrderResponse(orderRecord, unlockedItems),
        };
      }

      return {
        httpStatus: 200,
        body: {
          paid: false,
          status: 'pending',
          remainingUah: Math.max(
            1,
            Math.ceil((intent.expectedAmountKopecks - Math.max(0, deltaKopecks)) / 100)
          ),
        },
      };
    });

    res.status(outcome.httpStatus).json(outcome.body);
  });

  app.post('/api/orders/monobank-jar/cancel', ordersStatusLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const db = ensureDatabase();
    if (!(await ensureCloudPaymentStateHydrated(res))) return;
    const { intentId, checkToken } = req.body as { intentId?: unknown; checkToken?: unknown };
    const cleanIntentId = typeof intentId === 'string' ? intentId.trim() : '';
    const initialIntent = cleanIntentId ? loadStoreJarIntent(cleanIntentId) : undefined;
    if (!initialIntent) {
      res.json({ cancelled: true, paid: false, status: 'cancelled' });
      return;
    }

    const ipHash = getClientIpHash(req);
    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
    if (!verifyJarIntentAccess(ipHash, initialIntent, checkToken, optionalAuth?.account.uid)) {
      res.status(403).json({ error: 'Немає доступу до цього запиту оплати.' });
      return;
    }

    const outcome = await enqueueJarTask(initialIntent.jarId, async () => {
      const intent = loadStoreJarIntent(cleanIntentId);
      if (!intent) {
        return { cancelled: true, paid: false, status: 'cancelled' };
      }

      if (intent.status === 'paid' && intent.finalizedOrderCode) {
        const existingOrder = db.orders.find((o) => o.orderCode === intent.finalizedOrderCode);
        if (existingOrder && existingOrder.payment?.status === 'paid' && existingOrder.items.length > 0) {
          return {
            cancelled: false,
            ...buildPaidOrderResponse(existingOrder, existingOrder.items),
          };
        }
      }

      if (intent.status === 'pending' && db.monobankJarUrl) {
        const snap = await fetchLiveMonobankJarSnapshot(db.monobankJarUrl, { forceFresh: true });
        if (snap && snap.jarId === intent.jarId) {
          const watermarkKopecks =
            db.monobankJarWatermark && db.monobankJarWatermark.jarId === snap.jarId
              ? db.monobankJarWatermark.lastAmountKopecks
              : 0;
          if (!(db.monobankJarWatermark?.jarId === snap.jarId && snap.amountKopecks < watermarkKopecks)) {
            const effectiveFloor = Math.max(intent.baselineKopecks, watermarkKopecks);
            const deltaKopecks = snap.amountKopecks - effectiveFloor;
            if (deltaKopecks >= intent.expectedAmountKopecks) {
              const nowIso = new Date().toISOString();
              db.monobankJarWatermark = {
                jarId: snap.jarId,
                ...(snap.extJarId ? { extJarId: snap.extJarId } : {}),
                lastAmountKopecks: Math.min(snap.amountKopecks, effectiveFloor + intent.expectedAmountKopecks),
                reconciledAt: nowIso,
                updatedAt: nowIso,
              };
              const { orderRecord, unlockedItems } = finalizePendingStoreOrder(
                db,
                {
                  invoiceId: intent.intentId,
                  orderCode: intent.orderCode,
                  productIds: intent.productIds,
                  amountUah: intent.expectedAmountUah,
                  buyerName: intent.buyerName,
                  buyerEmail: intent.buyerEmail,
                  guestUid: intent.guestUid,
                  status: 'success',
                  createdAtMs: intent.createdAtMs,
                  expiresAtMs: intent.expiresAtMs,
                },
                {
                  providerLabel: 'Монобанк (Банка)',
                  encryptionProtocol: 'Monobank Jar · Live Verification',
                }
              );
              intent.status = 'paid';
              intent.finalizedOrderCode = orderRecord.orderCode;
              persistStoreJarIntent(intent);
              enqueuePaymentSyncIfNeeded(db, {
                monobankDirty: true,
                orderCodes: [orderRecord.orderCode],
              });
              saveDatabase(db, {
                flushDelayMs: 0,
                slices: ['meta', 'community'],
                ordersDirty: [orderRecord.orderCode],
              });
              dispatchReceiptAsync(db, req, orderRecord, intent.buyerName, intent.buyerEmail);
              void persistAndSyncOrderRecord(db, orderRecord, orderRecord.guestUid || '');
              void persistAndSyncMonobankState(db);
              return {
                cancelled: false,
                ...buildPaidOrderResponse(orderRecord, unlockedItems),
              };
            }
          }
        }
      }

      if (intent.status !== 'cancelled') {
        intent.status = 'cancelled';
        persistStoreJarIntent(intent);
        const pendingOrder = db.orders.find(
          (o) => o.orderCode === intent.orderCode && o.payment?.status === 'pending'
        );
        if (pendingOrder?.payment) {
          pendingOrder.payment.status = 'failed';
          saveDatabase(db, { flushDelayMs: 0, slices: [], ordersDirty: [pendingOrder.orderCode] });
        }
      }
      return { cancelled: true, paid: false, status: 'cancelled' };
    });

    res.json(outcome);
  });

  // Issue single-use cryptographic payment session
  app.post('/api/payments/session', paySessionLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    if (!(await ensureCloudPaymentStateHydrated(res))) return;

    const db = ensureDatabase();
    purgeExpiredPaymentSessions();
    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);

    const { kind, productIds, proseId } = req.body as {
      kind?: 'store' | 'prose';
      productIds?: string[];
      proseId?: string;
    };

    let expectedItemIds: string[] = [];
    let expectedAmountUah = 0;
    let authorizedDiscountUid: string | undefined;
    let telegramDiscountTgId: number | undefined;

    if (kind === 'prose') {
      if (!proseId || typeof proseId !== 'string') {
        res.status(400).json({ error: 'Не вказано твір для оплати.' });
        return;
      }
      const work = db.prose.find((p) => p.id === proseId);
      const basePriceUah = Number(work?.priceUah || 0);
      if (!work || resolveProseAccessMode(work) !== 'paid' || basePriceUah <= 0) {
        res.status(404).json({ error: 'Платний твір не знайдено.' });
        return;
      }
      const tgSub = await verifyTelegramSubscriberForRequest(req, db, { forceFresh: true });
      if (tgSub.tokenValid && !tgSub.subscribed) {
        res.status(403).json({
          error:
            tgSub.error ||
            'Підписку на Telegram-канал не підтверджено. Підпишіться та перевірте статус знову, щоб отримати знижку.',
        });
        return;
      }
      const pricing = getProseDiscountCalculation(basePriceUah, {
        authDiscountPercent: db.proseAuthDiscountPercent,
        isAuthorized: Boolean(optionalAuth),
        telegramDiscountPercent: db.proseTelegramDiscountPercent ?? 50,
        isTelegramSubscribed: tgSub.subscribed,
      });
      expectedItemIds = [work.id];
      expectedAmountUah = pricing.finalPriceUah;
      if (
        (pricing.appliedSource === 'telegram' || pricing.appliedSource === 'both') &&
        tgSub.subscribed &&
        tgSub.tgId
      ) {
        telegramDiscountTgId = tgSub.tgId;
      }
      if (
        (pricing.appliedSource === 'auth' || pricing.appliedSource === 'both') &&
        optionalAuth &&
        pricing.finalPriceUah < basePriceUah
      ) {
        authorizedDiscountUid = optionalAuth.account.uid;
      }
    } else {
      if (!Array.isArray(productIds) || productIds.length === 0) {
        res.status(400).json({ error: 'Кошик порожній.' });
        return;
      }
      const uniqueIds = Array.from(new Set(productIds.filter((id) => typeof id === 'string')));
      const matched = uniqueIds
        .map((id) => db.products.find((p) => p.id === id))
        .filter((p): p is RawStoreProduct => Boolean(p));
      if (matched.length === 0) {
        res.status(404).json({ error: 'Обрані видання не знайдено.' });
        return;
      }
      expectedItemIds = matched.map((p) => p.id);
      expectedAmountUah = matched.reduce((sum, p) => sum + getEffectivePriceUah(p), 0);
    }

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const serverPublicKeyJwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
    const sessionId = `ps_${crypto.randomBytes(12).toString('hex')}`;
    const nonce = crypto.randomBytes(16).toString('hex');
    const expiresAtMs = Date.now() + 5 * 60 * 1000;

    paymentSessions.set(sessionId, {
      sessionId,
      nonce,
      serverPrivateKey: privateKey,
      kind: kind === 'prose' ? 'prose' : 'store',
      expectedItemIds,
      expectedAmountUah,
      authorizedDiscountUid,
      telegramDiscountTgId,
      expiresAtMs,
      consumed: false,
    });

    const monobankAcquiringAvailable = await refreshMonobankAcquiringCapability();
    res.json({
      sessionId,
      nonce,
      amountUah: expectedAmountUah,
      expiresAt: new Date(expiresAtMs).toISOString(),
      algorithm: 'ECDH-P256+HKDF-SHA256+AES-256-GCM',
      serverPublicKeyJwk,
      monobankAcquiringAvailable,
    });
  });

  app.post('/api/orders', ordersCreateLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    if (!(await ensureCloudPaymentStateHydrated(res))) return;

    const monobankToken = getMonobankToken();
    if (!monobankToken) {
      res.status(503).json({
        error: 'Оплата замовлень тимчасово недоступна: платіжний шлюз monobank не налаштовано.',
      });
      return;
    }

    purgeExpiredMonobankInvoices();

    const db = ensureDatabase();
    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
    const { productIds, encryptedPayment } = req.body as {
      productIds?: string[];
      encryptedPayment?: EncryptedPaymentEnvelope;
    };

    if (!Array.isArray(productIds) || productIds.length === 0) {
      res.status(400).json({ error: 'Оберіть хоча б одне видання.' });
      return;
    }

    const uniqueIds = Array.from(new Set(productIds.filter((id) => typeof id === 'string')));
    const matchedProducts = uniqueIds
      .map((id) => db.products.find((p) => p.id === id))
      .filter((p): p is RawStoreProduct => Boolean(p));

    if (matchedProducts.length === 0) {
      res.status(404).json({ error: 'Обрані видання не знайдено.' });
      return;
    }

    const totalUah = matchedProducts.reduce((sum, p) => sum + getEffectivePriceUah(p), 0);
    if (!Number.isFinite(totalUah) || totalUah <= 0) {
      res.status(400).json({ error: 'Сума замовлення має перевищувати 0 грн.' });
      return;
    }

    const decryptedResult = decryptPaymentEnvelope(
      encryptedPayment,
      'store',
      matchedProducts.map((p) => p.id),
      totalUah
    );

    if (!decryptedResult.ok) {
      res.status(decryptedResult.status).json({ error: decryptedResult.error });
      return;
    }

    const assertion = decryptedResult.payload;
    const cleanBuyerName = assertion.buyerName?.trim() || '';
    const cleanBuyerEmail = assertion.buyerEmail?.trim().toLowerCase() || '';

    if (cleanBuyerName.length < 2 || !cleanBuyerEmail.includes('@')) {
      res.status(400).json({ error: 'Будь ласка, вкажіть ім’я та дійсний email.' });
      return;
    }

    const requiresShipping = matchedProducts.some((p) => isPhysicalProduct(p.type));
    let sanitizedShipping: ShippingDetails | undefined;

    if (requiresShipping) {
      const shipping = assertion.shipping;
      const recipientName = shipping?.recipientName?.trim() || cleanBuyerName;
      const phone = shipping?.phone?.trim() || '';
      const city = shipping?.city?.trim() || '';
      const addressOrBranch = shipping?.addressOrBranch?.trim() || '';
      if (shipping?.carrier && shipping.carrier !== 'nova_poshta') {
        res.status(400).json({ error: 'Доставка доступна лише Новою Поштою.' });
        return;
      }
      const carrier = 'nova_poshta' as const;

      if (phone.length < 9 || city.length < 2 || addressOrBranch.length < 3) {
        res.status(400).json({
          error: 'Для доставки фізичної книги або антирамки заповніть телефон, місто та відділення або поштомат Нової Пошти.',
        });
        return;
      }

      sanitizedShipping = {
        recipientName,
        phone,
        carrier,
        city,
        addressOrBranch,
        comment: shipping?.comment?.trim() || undefined,
      };
    }

    if (assertion.method !== 'monobank') {
      res.status(400).json({ error: 'Оплата замовлення доступна лише через Монобанк.' });
      return;
    }

    const orderCode = generateHighEntropyOrderCode(db);
    const baseUrl = getServerPublicBaseUrl(req);
    const redirectUrl = `${baseUrl}/store`;
    const webHookUrl = `${baseUrl}/api/monobank/webhook`;

    try {
      const monoRes = await fetch('https://api.monobank.ua/api/merchant/invoice/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Token': monobankToken,
        },
        body: JSON.stringify({
          amount: Math.max(100, Math.round(totalUah * 100)),
          ccy: 980,
          merchantPaymInfo: {
            reference: orderCode,
            destination: `Замовлення у крамниці #${orderCode} (${matchedProducts.map((p) => p.title).join(', ').slice(0, 100)})`,
            comment: `Покупець: ${cleanBuyerName}`,
          },
          redirectUrl,
          webHookUrl,
          validity: 3600,
        }),
      });

      const monoData = (await monoRes.json().catch(() => ({}))) as {
        invoiceId?: string;
        pageUrl?: string;
        errText?: string;
      };

      if (!monoRes.ok || !monoData.invoiceId || !monoData.pageUrl) {
        res.status(502).json({
          error: monoData.errText || 'Не вдалося створити рахунок monobank. Спробуйте ще раз.',
        });
        return;
      }

      const createdAt = new Date().toISOString();
      const paymentSummary: PaymentSummary = {
        status: 'pending',
        providerLabel: 'monobank Acquiring',
        method: 'monobank',
        encryptionProtocol: 'monobank Acquiring · ECDH P-256 + AES-256-GCM',
        transactionId: monoData.invoiceId,
        paidAt: '',
      };

      const encryptedPii = encryptOrderPii(
        {
          buyerName: cleanBuyerName,
          buyerEmail: cleanBuyerEmail,
          shipping: sanitizedShipping,
        },
        orderCode
      );

      const pendingOrderRecord: OrderRecord = {
        orderCode,
        ...(optionalAuth?.account.uid ? { guestUid: optionalAuth.account.uid } : {}),
        buyerName: maskPersonName(cleanBuyerName),
        buyerEmail: maskEmailAddress(cleanBuyerEmail),
        buyerNameMasked: maskPersonName(cleanBuyerName),
        buyerEmailMasked: maskEmailAddress(cleanBuyerEmail),
        buyerEmailHash: hashBuyerEmailLookup(cleanBuyerEmail),
        encryptedPii,
        createdAt,
        totalUah,
        payment: paymentSummary,
        items: [],
        pendingProductIds: matchedProducts.map((p) => p.id),
      };

      db.orders.unshift(pendingOrderRecord);
      saveDatabase(db, { flushDelayMs: 0, slices: [], ordersDirty: [pendingOrderRecord.orderCode] });

      const now = Date.now();
      pendingMonobankStoreInvoices.set(monoData.invoiceId, {
        invoiceId: monoData.invoiceId,
        orderCode,
        productIds: matchedProducts.map((p) => p.id),
        amountUah: totalUah,
        buyerName: cleanBuyerName,
        buyerEmail: cleanBuyerEmail,
        shipping: sanitizedShipping,
        ...(optionalAuth?.account.uid ? { guestUid: optionalAuth.account.uid } : {}),
        status: 'created',
        createdAtMs: now,
        expiresAtMs: now + 60 * 60 * 1000,
      });
      if (!(await persistPendingInvoicesAsync())) {
        res.status(503).json({ error: 'Не вдалося надійно зберегти платіж у Firebase. Спробуйте ще раз.' });
        return;
      }

      res.status(201).json({
        mode: 'acquiring',
        status: 'pending',
        orderCode,
        invoiceId: monoData.invoiceId,
        pageUrl: monoData.pageUrl,
        totalUah,
      });
    } catch {
      res.status(502).json({
        error: 'Тимчасово не вдалося з’єднатися з платіжним сервісом monobank.',
      });
    }
  });

  app.get('/api/orders/monobank/status', ordersStatusLimiter, async (req: Request, res: Response) => {
    if (!(await ensureCloudPaymentStateHydrated(res))) return;
    ensurePendingInvoicesLoaded();
    purgeExpiredMonobankInvoices();
    const db = ensureDatabase();
    const invoiceId = typeof req.query.invoiceId === 'string' ? req.query.invoiceId.trim() : '';
    const orderCodeQuery = typeof req.query.orderCode === 'string' ? req.query.orderCode.trim() : '';
    if (!invoiceId || !orderCodeQuery) {
      res.status(400).json({ error: 'Відсутній ідентифікатор рахунку або номер замовлення.' });
      return;
    }

    const pending = pendingMonobankStoreInvoices.get(invoiceId);
    if (!pending || pending.orderCode.toLowerCase() !== orderCodeQuery.toLowerCase()) {
      res.status(404).json({ error: 'Рахунок на оплату не знайдено або його термін дії завершився.' });
      return;
    }

    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);

    const buildPaidOrderResponse = (orderRecord: OrderRecord, unlockedItems: PurchasedAccess[]) => ({
      paid: true,
      status: 'success' as const,
      order: {
        orderCode: orderRecord.orderCode,
        createdAt: orderRecord.createdAt,
        totalUah: orderRecord.totalUah,
        payment: orderRecord.payment,
        items: unlockedItems,
      },
    });

    if (pending.finalizedOrderCode) {
      const existingOrder = db.orders.find((o) => o.orderCode === pending.finalizedOrderCode);
      if (existingOrder && existingOrder.payment?.status === 'paid' && existingOrder.items.length > 0) {
        dispatchReceiptAsync(db, req, existingOrder, pending.buyerName, pending.buyerEmail);
        res.json(buildPaidOrderResponse(existingOrder, existingOrder.items));
        return;
      }
    }

    const monobankToken = getMonobankToken();
    if (!monobankToken) {
      res.status(503).json({
        error: 'Платіжний шлюз monobank не налаштовано.',
      });
      return;
    }

    if (pending.status !== 'success') {
      try {
        const statusRes = await fetch(
          `https://api.monobank.ua/api/merchant/invoice/status?invoiceId=${encodeURIComponent(invoiceId)}`,
          {
            headers: { 'X-Token': monobankToken },
          }
        );
        if (statusRes.ok) {
          const statusData = (await statusRes.json()) as {
            status?: MonobankInvoiceStatus;
            amount?: number;
            failureReason?: string;
          };
          if (statusData.status === 'success' && !validateMonobankPaymentAmount(statusData.amount, pending.amountUah)) {
            pending.status = 'failure';
            pending.failureReason = 'Сума платежу не відповідає сумі замовлення.';
          } else if (statusData.status) {
            pending.status = statusData.status;
          }
          if (statusData.failureReason) {
            pending.failureReason = statusData.failureReason;
          }
          if (!(await persistPendingInvoicesAsync())) {
            res.status(503).json({ error: 'Не вдалося зберегти статус платежу у Firebase.' });
            return;
          }
        }
      } catch {
        // Keep current status on transient network failure
      }
    }

    if (pending.status === 'success') {
      const { orderRecord, unlockedItems } = finalizePendingStoreOrder(db, pending);
      pending.finalizedOrderCode = orderRecord.orderCode;
      const paymentStateSynced = await persistPendingInvoicesAsync();
      const orderSynced = await persistAndSyncOrderRecord(
        db,
        orderRecord,
        optionalAuth?.firebaseClaims?.uid || orderRecord.guestUid || undefined,
        optionalAuth?.firebaseIdToken
      );
      if (!paymentStateSynced || !orderSynced) {
        res.status(503).json({ error: 'Оплату підтверджено, але доступ ще синхронізується. Оновіть сторінку за хвилину.' });
        return;
      }
      dispatchReceiptAsync(db, req, orderRecord, pending.buyerName, pending.buyerEmail);

      if (optionalAuth?.account && optionalAuth.firebaseClaims && optionalAuth.firebaseIdToken) {
        if (!orderRecord.guestUid || orderRecord.guestUid === optionalAuth.account.uid) {
          void syncPublicUserProfileToFirestore(
            {
              firebaseUid: optionalAuth.firebaseClaims.uid,
              guestUid: optionalAuth.account.uid,
              displayName: optionalAuth.account.displayName,
              photoUrl: optionalAuth.account.photoUrl,
              likedPoemIds: optionalAuth.account.likedPoemIds,
              totalTimeSeconds: optionalAuth.account.totalTimeSeconds,
              purchasesCount: optionalAuth.account.purchasesCount,
              donorChatText: optionalAuth.account.donorChatText,
            },
            optionalAuth.firebaseIdToken
          );
        }
      }

      res.json(buildPaidOrderResponse(orderRecord, unlockedItems));
      return;
    }

    if (pending.status === 'failure' || pending.status === 'expired' || pending.status === 'reversed') {
      const existingOrder = db.orders.find((o) => o.orderCode === pending.orderCode);
      if (existingOrder && existingOrder.payment && existingOrder.payment.status === 'pending') {
        existingOrder.payment.status = pending.status === 'expired' ? 'expired' : 'failed';
        saveDatabase(db, { slices: [], ordersDirty: [existingOrder.orderCode] });
      }
    }

    res.json({
      paid: false,
      status: pending.status,
      failureReason: pending.failureReason,
    });
  });

  let lastPrivateOrdersHydrateMs = 0;
  const ensurePrivateOrdersAndSecretsHydrated = async (db: SiteDatabase, forceOrders = false) => {
    if (isPostgresActiveRuntime()) return;
    const cachedAdminToken = getCachedAdminToken()?.token;
    let dirtyCatalog = false;
    let dirtyOrders = false;
    if (!cloudSyncState.adminSecretsHydrated) {
      const secretsChanged = await hydrateAdminSecretsFromFirestore(db, cachedAdminToken);
      if (secretsChanged) dirtyCatalog = true;
    }
    const now = Date.now();
    if (forceOrders || now - lastPrivateOrdersHydrateMs > 20_000) {
      lastPrivateOrdersHydrateMs = now;
      const ordersChanged = await hydrateAdminOrdersFromFirestore(db, cachedAdminToken);
      if (ordersChanged) dirtyOrders = true;
    }
    if (dirtyCatalog || dirtyOrders) {
      saveDatabase(db, {
        slices: dirtyCatalog ? ['prose', 'products'] : [],
        ordersDirty: dirtyOrders,
      });
    }
  };

  app.post('/api/prose/:id/read', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const work = db.prose.find((p) => p.id === id);
    if (!work) {
      res.status(404).json({ error: 'Твір не знайдено.' });
      return;
    }

    const accessMode = resolveProseAccessMode(work);

    if (accessMode === 'public') {
      res.json({
        id: work.id,
        content: work.content,
        chapters: Array.isArray(work.chapters) ? work.chapters : [],
        unlocked: true,
      });
      return;
    }

    if (accessMode === 'authorized') {
      const guestAuth = await authenticateGuestRequest(req, db);
      if (!guestAuth.ok) {
        res.status(401).json({
          error: 'Увійдіть в акаунт, щоб читати твори для авторизованих читачів.',
          requiresAuth: true,
        });
        return;
      }
      if (!work.content && (!work.chapters || work.chapters.length === 0)) {
        if (guestAuth.provider === 'google') {
          const bearer = extractBearerToken(req);
          if (bearer) {
            const hydrated = await hydrateSingleAuthorizedProse(db, work.id, bearer);
            if (hydrated) saveDatabase(db, { slices: ['prose'] });
          }
        }
        if (!work.content && (!work.chapters || work.chapters.length === 0)) {
          await ensurePrivateOrdersAndSecretsHydrated(db);
        }
      }
      res.json({
        id: work.id,
        content: work.content,
        chapters: Array.isArray(work.chapters) ? work.chapters : [],
        unlocked: true,
      });
      return;
    }

    const bearer = extractBearerToken(req);
    if (bearer) {
      try {
        const claims = await verifyFirebaseIdToken(bearer);
        if (isVerifiedAdminClaims(claims)) {
          if (!cloudSyncState.adminSecretsHydrated && !work.content) {
            await hydrateAdminSecretsFromFirestore(db, bearer);
          }
          res.json({
            id: work.id,
            content: work.content,
            chapters: Array.isArray(work.chapters) ? work.chapters : [],
            unlocked: true,
            adminPreview: true,
          });
          return;
        }
      } catch {
        // Fall through to order verification
      }
    }

    const rawCode = typeof req.body?.orderCode === 'string' ? req.body.orderCode.trim().toLowerCase() : '';
    const optionalAuth = rawCode ? null : await tryAuthenticateOptionalGuest(req, db);
    const findMatchedOrder = () => {
      if (rawCode) {
        const byCode = db.orders.find(
          (o) =>
            o.orderCode.toLowerCase() === rawCode &&
            o.payment?.status === 'paid' &&
            o.items.some((it) => it.proseId === work.id || it.productId === work.id)
        );
        if (byCode) return byCode;
      }
      if (optionalAuth?.account) {
        return db.orders.find(
          (o) =>
            o.payment?.status === 'paid' &&
            doesOrderBelongToGuestAccount(o, optionalAuth.account, {
              allowEmailMatch: optionalAuth.emailVerifiedByGoogle,
            }) &&
            o.items.some((it) => it.proseId === work.id || it.productId === work.id)
        );
      }
      return undefined;
    };

    let matchedOrder = findMatchedOrder();
    if (!matchedOrder || (!work.content && (!work.chapters || work.chapters.length === 0))) {
      await ensurePrivateOrdersAndSecretsHydrated(db, !matchedOrder);
      matchedOrder = findMatchedOrder();
    }

    if (!matchedOrder) {
      res.status(403).json({
        error: rawCode
          ? 'Замовлення для доступу до цього твору не знайдено.'
          : 'Для читання повного тексту придбайте доступ.',
      });
      return;
    }

    res.json({
      id: work.id,
      content: work.content,
      chapters: Array.isArray(work.chapters) ? work.chapters : [],
      orderCode: matchedOrder.orderCode,
      unlocked: true,
    });
  });

  app.post('/api/prose/:id/monobank/invoice', prosePurchaseLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    if (!(await ensureCloudPaymentStateHydrated(res))) return;

    const monobankToken = getMonobankToken();
    if (!monobankToken) {
      res.status(503).json({
        error: 'Оплата платної прози тимчасово недоступна: платіжний шлюз monobank не налаштовано.',
      });
      return;
    }

    purgeExpiredMonobankInvoices();

    const db = ensureDatabase();
    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
    const { id } = req.params;
    const work = db.prose.find((p) => p.id === id);
    if (!work) {
      res.status(404).json({ error: 'Твір не знайдено.' });
      return;
    }

    const basePriceUah = Number(work.priceUah || 0);
    if (resolveProseAccessMode(work) !== 'paid' || basePriceUah <= 0) {
      res.status(400).json({ error: 'Цей твір не потребує оплати.' });
      return;
    }

    const tgSub = await verifyTelegramSubscriberForRequest(req, db, { forceFresh: true });
    if (tgSub.tokenValid && !tgSub.subscribed) {
      res.status(403).json({
        error:
          tgSub.error ||
          'Підписку на Telegram-канал не підтверджено. Оновіть перевірку підписки для оплати зі знижкою.',
      });
      return;
    }

    const pricing = getProseDiscountCalculation(basePriceUah, {
      authDiscountPercent: db.proseAuthDiscountPercent,
      isAuthorized: Boolean(optionalAuth),
      telegramDiscountPercent: db.proseTelegramDiscountPercent ?? 50,
      isTelegramSubscribed: tgSub.subscribed,
    });
    const effectivePriceUah = pricing.finalPriceUah;

    const { encryptedPayment } = req.body as {
      encryptedPayment?: EncryptedPaymentEnvelope;
    };

    if (encryptedPayment?.sessionId) {
      const pendingSession = paymentSessions.get(encryptedPayment.sessionId);
      if (
        pendingSession?.authorizedDiscountUid &&
        optionalAuth?.account.uid !== pendingSession.authorizedDiscountUid
      ) {
        res.status(403).json({
          error: 'Для оплати зі знижкою авторизованого читача підтвердіть активну сесію входу.',
        });
        return;
      }
      if (
        pendingSession?.telegramDiscountTgId &&
        (!tgSub.subscribed || tgSub.tgId !== pendingSession.telegramDiscountTgId)
      ) {
        res.status(403).json({
          error: 'Для оплати зі знижкою підписника Telegram-каналу підтвердіть активну підписку.',
        });
        return;
      }
    }

    const decryptedResult = decryptPaymentEnvelope(
      encryptedPayment,
      'prose',
      [work.id],
      effectivePriceUah
    );
    if (!decryptedResult.ok) {
      res.status(decryptedResult.status).json({ error: decryptedResult.error });
      return;
    }

    const assertion = decryptedResult.payload;
    if (assertion.method !== 'monobank') {
      res.status(400).json({ error: 'Оплата прози доступна лише через monobank.' });
      return;
    }

    const cleanName = assertion.buyerName?.trim() || '';
    const cleanEmail = assertion.buyerEmail?.trim().toLowerCase() || '';
    if (cleanName.length < 2 || !cleanEmail.includes('@')) {
      res.status(400).json({ error: 'Будь ласка, вкажіть коректне ім’я та email.' });
      return;
    }

    const orderCode = generateHighEntropyOrderCode(db);
    const baseUrl = getServerPublicBaseUrl(req);
    const redirectUrl = `${baseUrl}/prose/${encodeURIComponent(work.id)}`;
    const webHookUrl = `${baseUrl}/api/monobank/webhook`;

    try {
      const monoRes = await fetch('https://api.monobank.ua/api/merchant/invoice/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Token': monobankToken,
        },
        body: JSON.stringify({
          amount: Math.max(100, Math.round(effectivePriceUah * 100)),
          ccy: 980,
          merchantPaymInfo: {
            reference: orderCode,
            destination: `Повний доступ до твору «${work.title}»`,
            comment: `Читач: ${cleanName}`,
          },
          redirectUrl,
          webHookUrl,
          validity: 3600,
        }),
      });

      const monoData = (await monoRes.json().catch(() => ({}))) as {
        invoiceId?: string;
        pageUrl?: string;
        errText?: string;
      };

      if (!monoRes.ok || !monoData.invoiceId || !monoData.pageUrl) {
        res.status(502).json({
          error: monoData.errText || 'Не вдалося створити рахунок monobank. Спробуйте ще раз.',
        });
        return;
      }

      createPendingProseOrder(db, work, {
        orderCode,
        invoiceId: monoData.invoiceId,
        cleanName,
        cleanEmail,
        effectivePriceUah,
        guestUid: optionalAuth?.account.uid,
      });

      const now = Date.now();
      pendingMonobankProseInvoices.set(monoData.invoiceId, {
        invoiceId: monoData.invoiceId,
        proseId: work.id,
        orderCode,
        amountUah: effectivePriceUah,
        buyerName: cleanName,
        buyerEmail: cleanEmail,
        ...(optionalAuth?.account.uid ? { guestUid: optionalAuth.account.uid } : {}),
        status: 'created',
        createdAtMs: now,
        expiresAtMs: now + 60 * 60 * 1000,
      });
      if (!(await persistPendingInvoicesAsync())) {
        res.status(503).json({ error: 'Не вдалося надійно зберегти платіж у Firebase. Спробуйте ще раз.' });
        return;
      }

      res.status(201).json({
        mode: 'acquiring',
        invoiceId: monoData.invoiceId,
        pageUrl: monoData.pageUrl,
        orderCode,
        amountUah: effectivePriceUah,
      });
    } catch {
      res.status(502).json({
        error: 'Тимчасово не вдалося з’єднатися з платіжним сервісом monobank.',
      });
    }
  });

  app.get('/api/prose/:id/monobank/status', proseStatusLimiter, async (req: Request, res: Response) => {
    if (!(await ensureCloudPaymentStateHydrated(res))) return;
    ensurePendingInvoicesLoaded();
    purgeExpiredMonobankInvoices();
    const db = ensureDatabase();
    const { id } = req.params;
    const invoiceId = typeof req.query.invoiceId === 'string' ? req.query.invoiceId.trim() : '';
    if (!invoiceId) {
      res.status(400).json({ error: 'Відсутній ідентифікатор рахунку monobank.' });
      return;
    }

    const work = db.prose.find((p) => p.id === id);
    if (!work) {
      res.status(404).json({ error: 'Твір не знайдено.' });
      return;
    }

    const pending = pendingMonobankProseInvoices.get(invoiceId);
    if (!pending || pending.proseId !== work.id) {
      res.status(404).json({ error: 'Рахунок на оплату не знайдено або його термін дії завершився.' });
      return;
    }

    const optionalAuth = await tryAuthenticateOptionalGuest(req, db);

    if (pending.finalizedOrderCode) {
      const existingOrder = db.orders.find((o) => o.orderCode === pending.finalizedOrderCode);
      if (existingOrder && existingOrder.payment?.status === 'paid') {
        dispatchReceiptAsync(db, req, existingOrder, pending.buyerName, pending.buyerEmail);
        const unlockedItem =
          existingOrder.items.find((it) => it.proseId === work.id || it.productId === work.id) || {
            productId: work.id,
            proseId: work.id,
            orderCode: pending.finalizedOrderCode,
            title: work.title,
            type: 'prose_access' as const,
            purchasedAt: existingOrder.createdAt || new Date().toISOString(),
            paymentTransactionId: invoiceId,
            hasPdf: Boolean(work.pdfStorageKey),
            pdfFileName: work.pdfFileName,
            pdfFileSize: work.pdfFileSize,
          };

        res.json({
          paid: true,
          status: 'success',
          orderCode: pending.finalizedOrderCode,
          unlockedAccess: unlockedItem,
          content: work.content,
          chapters: Array.isArray(work.chapters) ? work.chapters : [],
          hasPdf: Boolean(work.pdfStorageKey),
          pdfFileName: work.pdfFileName,
          pdfFileSize: work.pdfFileSize,
        });
        return;
      }
    }

    const monobankToken = getMonobankToken();
    if (!monobankToken) {
      res.status(503).json({ error: 'Платіжний шлюз monobank не налаштовано.' });
      return;
    }

    if (pending.status !== 'success') {
      try {
        const statusRes = await fetch(
          `https://api.monobank.ua/api/merchant/invoice/status?invoiceId=${encodeURIComponent(invoiceId)}`,
          {
            headers: { 'X-Token': monobankToken },
          }
        );
        if (statusRes.ok) {
          const statusData = (await statusRes.json()) as {
            status?: MonobankInvoiceStatus;
            amount?: number;
            failureReason?: string;
          };
          if (statusData.status === 'success' && !validateMonobankPaymentAmount(statusData.amount, pending.amountUah)) {
            pending.status = 'failure';
            pending.failureReason = 'Сума платежу не відповідає вартості твору.';
          } else if (statusData.status) {
            pending.status = statusData.status;
          }
          if (statusData.failureReason) {
            pending.failureReason = statusData.failureReason;
          }
          if (!(await persistPendingInvoicesAsync())) {
            res.status(503).json({ error: 'Не вдалося зберегти статус платежу у Firebase.' });
            return;
          }
        }
      } catch {
        // Keep cached status
      }
    }

    if (pending.status === 'success') {
      const { orderCode, unlockedAccess, orderRecord } = finalizeProsePaidOrder(db, work, {
        cleanName: pending.buyerName,
        cleanEmail: pending.buyerEmail,
        effectivePriceUah: pending.amountUah,
        providerLabel: 'monobank Acquiring',
        transactionId: pending.invoiceId,
        orderCode: pending.orderCode,
        encryptionProtocol: 'monobank Acquiring · ECDH P-256 + AES-256-GCM',
        guestUid: pending.guestUid || optionalAuth?.account.uid,
      });
      pending.finalizedOrderCode = orderCode;
      const paymentStateSynced = await persistPendingInvoicesAsync();
      const orderSynced = await persistAndSyncOrderRecord(
        db,
        orderRecord,
        optionalAuth?.firebaseClaims?.uid || orderRecord.guestUid || undefined,
        optionalAuth?.firebaseIdToken
      );
      if (!paymentStateSynced || !orderSynced) {
        res.status(503).json({ error: 'Оплату підтверджено, але доступ ще синхронізується. Оновіть сторінку за хвилину.' });
        return;
      }
      dispatchReceiptAsync(db, req, orderRecord, pending.buyerName, pending.buyerEmail);

      if (optionalAuth?.account && optionalAuth.firebaseClaims && optionalAuth.firebaseIdToken) {
        if (!orderRecord.guestUid || orderRecord.guestUid === optionalAuth.account.uid) {
          void syncPublicUserProfileToFirestore(
            {
              firebaseUid: optionalAuth.firebaseClaims.uid,
              guestUid: optionalAuth.account.uid,
              displayName: optionalAuth.account.displayName,
              photoUrl: optionalAuth.account.photoUrl,
              likedPoemIds: optionalAuth.account.likedPoemIds,
              totalTimeSeconds: optionalAuth.account.totalTimeSeconds,
              purchasesCount: optionalAuth.account.purchasesCount,
              donorChatText: optionalAuth.account.donorChatText,
            },
            optionalAuth.firebaseIdToken
          );
        }
      }

      res.json({
        paid: true,
        status: 'success',
        orderCode,
        unlockedAccess,
        content: work.content,
        chapters: Array.isArray(work.chapters) ? work.chapters : [],
        hasPdf: Boolean(work.pdfStorageKey),
        pdfFileName: work.pdfFileName,
        pdfFileSize: work.pdfFileSize,
      });
      return;
    }

    if (pending.status === 'failure' || pending.status === 'expired' || pending.status === 'reversed') {
      const existingOrder = db.orders.find((o) => o.orderCode === pending.orderCode);
      if (existingOrder && existingOrder.payment && existingOrder.payment.status === 'pending') {
        existingOrder.payment.status = pending.status === 'expired' ? 'expired' : 'failed';
        saveDatabase(db, { slices: [], ordersDirty: [existingOrder.orderCode] });
      }
    }

    res.json({
      paid: false,
      status: pending.status,
      failureReason: pending.failureReason,
    });
  });

  app.post('/api/monobank/webhook', async (req: Request, res: Response) => {
    const monobankToken = getMonobankToken();
    if (!monobankToken) {
      emitProductionAlert({
        alertType: 'MONOBANK_WEBHOOK_REJECTED',
        severity: 'WARNING',
        message: 'Monobank webhook received while MONOBANK_TOKEN is not configured',
      });
      res.status(200).json({ ok: true });
      return;
    }

    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    const xSign = req.get('x-sign');
    const signatureValid = await verifyMonobankWebhookSignature(rawBody, xSign, monobankToken);
    if (!signatureValid) {
      emitProductionAlert({
        alertType: 'MONOBANK_WEBHOOK_REJECTED',
        severity: 'ERROR',
        message: 'Monobank webhook rejected: invalid X-Sign signature',
        context: {
          hasXSign: Boolean(xSign),
          bodyBytes: rawBody?.length || 0,
        },
      });
      res.status(401).json({ error: 'Invalid monobank signature' });
      return;
    }

    if (!(await ensureCloudPaymentStateHydrated(res))) return;
    ensurePendingInvoicesLoaded();
    let orderSyncOk = true;

    const payload = req.body as {
      invoiceId?: string;
      status?: MonobankInvoiceStatus;
      amount?: number;
      failureReason?: string;
    };

    if (payload.invoiceId) {
      const pendingProse = pendingMonobankProseInvoices.get(payload.invoiceId);
      if (pendingProse) {
        if (payload.status === 'success' && !validateMonobankPaymentAmount(payload.amount, pendingProse.amountUah)) {
          pendingProse.status = 'failure';
          pendingProse.failureReason = 'Сума платежу не відповідає вартості твору.';
          emitProductionAlert({
            alertType: 'MONOBANK_PAYMENT_MISMATCH',
            severity: 'ERROR',
            message: 'Monobank prose webhook amount mismatch',
            context: {
              invoiceId: payload.invoiceId,
              expectedUah: pendingProse.amountUah,
              receivedAmount: payload.amount,
            },
          });
        } else if (payload.status) {
          pendingProse.status = payload.status;
        }
        if (payload.failureReason) {
          pendingProse.failureReason = payload.failureReason;
        }
        if (pendingProse.status === 'success' && !pendingProse.finalizedOrderCode) {
          const db = ensureDatabase();
          const work = db.prose.find((p) => p.id === pendingProse.proseId);
          if (work) {
            const { orderCode, orderRecord } = finalizeProsePaidOrder(db, work, {
              cleanName: pendingProse.buyerName,
              cleanEmail: pendingProse.buyerEmail,
              effectivePriceUah: pendingProse.amountUah,
              providerLabel: 'monobank Acquiring',
              transactionId: pendingProse.invoiceId,
              orderCode: pendingProse.orderCode,
              encryptionProtocol: 'monobank Acquiring · ECDH P-256 + AES-256-GCM',
              guestUid: pendingProse.guestUid,
            });
            pendingProse.finalizedOrderCode = orderCode;
            dispatchReceiptAsync(db, req, orderRecord, pendingProse.buyerName, pendingProse.buyerEmail);
          }
        } else if (pendingProse.status === 'failure' || pendingProse.status === 'expired' || pendingProse.status === 'reversed') {
          const db = ensureDatabase();
          const existingOrder = db.orders.find((o) => o.orderCode === pendingProse.orderCode);
          if (existingOrder && existingOrder.payment && existingOrder.payment.status === 'pending') {
            existingOrder.payment.status = pendingProse.status === 'expired' ? 'expired' : 'failed';
            saveDatabase(db, { slices: [], ordersDirty: [existingOrder.orderCode] });
          }
        }
      }

      const pendingStore = pendingMonobankStoreInvoices.get(payload.invoiceId);
      if (pendingStore) {
        if (payload.status === 'success' && !validateMonobankPaymentAmount(payload.amount, pendingStore.amountUah)) {
          pendingStore.status = 'failure';
          pendingStore.failureReason = 'Сума платежу не відповідає сумі замовлення.';
          emitProductionAlert({
            alertType: 'MONOBANK_PAYMENT_MISMATCH',
            severity: 'ERROR',
            message: 'Monobank store webhook amount mismatch',
            context: {
              invoiceId: payload.invoiceId,
              expectedUah: pendingStore.amountUah,
              receivedAmount: payload.amount,
            },
          });
        } else if (payload.status) {
          pendingStore.status = payload.status;
        }
        if (payload.failureReason) {
          pendingStore.failureReason = payload.failureReason;
        }
        if (pendingStore.status === 'success' && !pendingStore.finalizedOrderCode) {
          const db = ensureDatabase();
          const { orderRecord } = finalizePendingStoreOrder(db, pendingStore);
          pendingStore.finalizedOrderCode = orderRecord.orderCode;
          dispatchReceiptAsync(db, req, orderRecord, pendingStore.buyerName, pendingStore.buyerEmail);
        } else if (pendingStore.status === 'failure' || pendingStore.status === 'expired' || pendingStore.status === 'reversed') {
          const db = ensureDatabase();
          const existingOrder = db.orders.find((o) => o.orderCode === pendingStore.orderCode);
          if (existingOrder && existingOrder.payment && existingOrder.payment.status === 'pending') {
            existingOrder.payment.status = pendingStore.status === 'expired' ? 'expired' : 'failed';
            saveDatabase(db, { slices: [], ordersDirty: [existingOrder.orderCode] });
          }
        }
      }

      const db = ensureDatabase();
      if (pendingProse?.status === 'success') {
        const work = db.prose.find((item) => item.id === pendingProse.proseId);
        const orderCode = pendingProse.finalizedOrderCode || pendingProse.orderCode;
        let orderRecord = db.orders.find((item) => item.orderCode === orderCode);
        if (!orderRecord && work) {
          orderRecord = finalizeProsePaidOrder(db, work, {
            cleanName: pendingProse.buyerName,
            cleanEmail: pendingProse.buyerEmail,
            effectivePriceUah: pendingProse.amountUah,
            providerLabel: 'monobank Acquiring',
            transactionId: pendingProse.invoiceId,
            orderCode,
            encryptionProtocol: 'monobank Acquiring · ECDH P-256 + AES-256-GCM',
            guestUid: pendingProse.guestUid,
          }).orderRecord;
        }
        if (orderRecord) {
          orderSyncOk = await persistAndSyncOrderRecord(db, orderRecord, orderRecord.guestUid || undefined);
        }
      }
      if (pendingStore?.status === 'success') {
        const orderCode = pendingStore.finalizedOrderCode || pendingStore.orderCode;
        let orderRecord = db.orders.find((item) => item.orderCode === orderCode);
        if (!orderRecord) {
          orderRecord = finalizePendingStoreOrder(db, pendingStore).orderRecord;
        }
        orderSyncOk =
          (await persistAndSyncOrderRecord(db, orderRecord, orderRecord.guestUid || undefined)) && orderSyncOk;
      }
    }

    const paymentStateSynced = await persistPendingInvoicesAsync();
    if (!paymentStateSynced || !orderSyncOk) {
      res.status(500).json({ error: 'Firebase не підтвердив збереження платежу. Monobank може повторити webhook.' });
      return;
    }

    res.status(200).json({ ok: true });
  });

  app.get('/api/monobank/personal/webhook', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true });
  });

  app.post('/api/monobank/personal/webhook', async (req: Request, res: Response) => {
    const token = getMonobankPersonalToken();
    const db = ensureDatabase();
    if (!token || !db.monobankJarUrl) {
      res.status(200).json({ ok: true });
      return;
    }

    if (!(await ensureCloudPaymentStateHydrated(res))) return;

    const jarId = extractMonobankJarShortId(db.monobankJarUrl);
    if (!jarId) {
      res.status(200).json({ ok: true });
      return;
    }

    const body = req.body as {
      type?: unknown;
      data?: {
        account?: unknown;
        statementItem?: Partial<MonobankPersonalStatementItem>;
      };
    };

    if (body?.type !== 'StatementItem' || typeof body.data?.account !== 'string') {
      res.status(200).json({ ok: true, ignored: true });
      return;
    }

    const rawItem = body.data.statementItem;
    if (
      !rawItem ||
      typeof rawItem.id !== 'string' ||
      !rawItem.id.trim() ||
      typeof rawItem.time !== 'number' ||
      typeof rawItem.amount !== 'number' ||
      !Number.isFinite(rawItem.amount)
    ) {
      res.status(400).json({ error: 'Некоректний формат StatementItem.' });
      return;
    }

    const expectedAccountId = await resolvePersonalJarAccountId(db, token, jarId);
    if (!expectedAccountId || body.data.account.trim() !== expectedAccountId) {
      res.status(200).json({ ok: true, ignored: true });
      return;
    }

    const normalizedItem: MonobankPersonalStatementItem = {
      id: rawItem.id.trim(),
      time: rawItem.time,
      description: typeof rawItem.description === 'string' ? rawItem.description.trim() : '',
      ...(typeof rawItem.comment === 'string' && rawItem.comment.trim()
        ? { comment: rawItem.comment.trim() }
        : {}),
      amount: Math.round(rawItem.amount),
      ...(typeof rawItem.balance === 'number' && Number.isFinite(rawItem.balance)
        ? { balance: Math.round(rawItem.balance) }
        : {}),
      ...(typeof rawItem.currencyCode === 'number' ? { currencyCode: rawItem.currencyCode } : {}),
    };

    const result = await enqueueJarTask(jarId, async () => {
      const snap = await fetchLiveMonobankJarSnapshot(db.monobankJarUrl, { forceFresh: true });
      if (!snap || snap.jarId !== jarId) {
        return { httpStatus: 202, body: { ok: true, deferred: true } };
      }

      // Security corroboration: Monobank Personal API webhooks do not carry an HMAC/ECDSA signature,
      // so positive deposits MUST be corroborated against live jar balance before unlocking/crediting.
      if (normalizedItem.amount >= 100) {
        const alreadyProcessed =
          (Array.isArray(db.processedMonobankTxIds) && db.processedMonobankTxIds.includes(normalizedItem.id)) ||
          db.donations.some((d) => d.monobankTxId === normalizedItem.id);
        if (!alreadyProcessed) {
          const watermarkFloor =
            db.monobankJarWatermark?.jarId === snap.jarId
              ? db.monobankJarWatermark.lastAmountKopecks
              : 0;
          const balanceBelowReported =
            typeof normalizedItem.balance === 'number' && snap.amountKopecks + 100 < normalizedItem.balance;
          const balanceDidNotAdvance =
            watermarkFloor > 0 && snap.amountKopecks < watermarkFloor + normalizedItem.amount;
          if (balanceBelowReported || balanceDidNotAdvance) {
            emitProductionAlert({
              alertType: 'MONOBANK_WEBHOOK_REJECTED',
              severity: 'WARNING',
              message: 'Unverified Monobank Personal webhook rejected due to live jar balance mismatch',
              context: {
                txId: normalizedItem.id,
                reportedAmount: normalizedItem.amount,
              },
            });
            return {
              httpStatus: 403,
              body: { error: 'Баланс банки не підтверджує отримання переказу.' },
            };
          }
        }
      }

      cleanupExpiredMonobankIntents();
      const stmtRes = processPersonalStatementItemsLocked(db, snap, [normalizedItem], {
        req,
        autoFinalizePurchases: true,
        autoCreditDonations: true,
      });
      await Promise.all(stmtRes.pendingCloudWrites).catch(() => []);
      return { httpStatus: 200, body: { ok: true } };
    });

    res.status(result.httpStatus).json(result.body);
  });

  app.post('/api/prose/:id/purchase', prosePurchaseLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    if (!(await ensureCloudPaymentStateHydrated(res))) return;
    if (!getMonobankToken()) {
      res.status(503).json({
        error: 'Оплата платної прози тимчасово недоступна: платіжний шлюз monobank не налаштовано.',
      });
      return;
    }
    res.status(400).json({ error: 'Для оплати використовуйте рахунок monobank.' });
  });

  const handleProsePdfRequest = async (req: Request, res: Response, orderCodeInput?: string) => {
    const db = ensureDatabase();
    const { id } = req.params;
    let work = db.prose.find((p) => p.id === id);
    if (!work) {
      res.status(404).json({ error: 'PDF-документ для цього твору не знайдено.' });
      return;
    }
    if (!work.pdfStorageKey && !cloudSyncState.adminSecretsHydrated) {
      await ensurePrivateOrdersAndSecretsHydrated(db);
      work = db.prose.find((p) => p.id === id);
    }
    if (!work || !work.pdfStorageKey) {
      res.status(404).json({ error: 'PDF-документ для цього твору не знайдено.' });
      return;
    }

    const accessMode = resolveProseAccessMode(work);
    if (accessMode === 'authorized') {
      const guestAuth = await authenticateGuestRequest(req, db);
      if (!guestAuth.ok) {
        res.status(401).json({ error: 'Увійдіть в акаунт гостя, щоб відкрити PDF-документ.' });
        return;
      }
    } else if (accessMode === 'paid') {
      let authorized = false;
      const bearer = extractBearerToken(req);
      if (bearer) {
        try {
          const claims = await verifyFirebaseIdToken(bearer);
          if (isVerifiedAdminClaims(claims)) {
            authorized = true;
          }
        } catch {
          // Fall back to order code check
        }
      }

      const normalizedCode = (orderCodeInput || '').trim().toLowerCase();
      const optionalAuth = !authorized && !normalizedCode ? await tryAuthenticateOptionalGuest(req, db) : null;
      const checkPaidProseOrder = () => {
        if (normalizedCode) {
          return db.orders.some(
            (o) =>
              o.orderCode.toLowerCase() === normalizedCode &&
              o.payment?.status === 'paid' &&
              o.items.some((it) => it.proseId === work!.id || it.productId === work!.id)
          );
        }
        if (optionalAuth?.account) {
          return db.orders.some(
            (o) =>
              o.payment?.status === 'paid' &&
              doesOrderBelongToGuestAccount(o, optionalAuth.account, {
                allowEmailMatch: optionalAuth.emailVerifiedByGoogle,
              }) &&
              o.items.some((it) => it.proseId === work!.id || it.productId === work!.id)
          );
        }
        return false;
      };

      if (!authorized) {
        authorized = checkPaidProseOrder();
        if (!authorized) {
          await ensurePrivateOrdersAndSecretsHydrated(db, true);
          authorized = checkPaidProseOrder();
        }
      }

      if (!authorized) {
        res.status(403).json({ error: 'Доступ до PDF-документа можливий лише після оплати.' });
        return;
      }
    }

    const safePdfName = path.basename(work.pdfStorageKey);
    const pdfPath = resolveConfinedFilePath(PROSE_PDF_DIR, work.pdfStorageKey);
    let pdfExists = pdfPath
      ? await fs.promises
          .access(pdfPath, fs.constants.F_OK)
          .then(() => true)
          .catch(() => false)
      : false;
    if (pdfPath && !pdfExists) {
      if (isPostgresActiveRuntime()) {
        const pgAsset = await loadMediaAssetPostgres('prose-pdfs', safePdfName).catch(() => null);
        if (pgAsset) {
          try {
            await fs.promises.mkdir(PROSE_PDF_DIR, { recursive: true });
            await fs.promises.writeFile(pdfPath, pgAsset.buffer);
            pdfExists = true;
          } catch {
            const downloadName = work.pdfFileName || `${work.id}.pdf`;
            const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_');
            const disposition = req.query.download === '1' ? 'attachment' : 'inline';
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader(
              'Content-Disposition',
              `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
            );
            res.send(pgAsset.buffer);
            return;
          }
        }
      } else {
        const fsAsset = await loadPrivateMediaAssetFromFirestore(
          'prose_pdf',
          safePdfName,
          getCachedAdminToken()?.token
        );
        if (fsAsset) {
          try {
            await fs.promises.mkdir(PROSE_PDF_DIR, { recursive: true });
            await fs.promises.writeFile(pdfPath, fsAsset.buffer);
            pdfExists = true;
          } catch {
            const downloadName = work.pdfFileName || `${work.id}.pdf`;
            const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_');
            const disposition = req.query.download === '1' ? 'attachment' : 'inline';
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader(
              'Content-Disposition',
              `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
            );
            res.send(fsAsset.buffer);
            return;
          }
        }
      }
    }
    if (!pdfPath || !pdfExists) {
      emitProductionAlert({
        alertType: 'MISSING_PROSE_PDF_FILE',
        severity: 'ERROR',
        message: 'Purchased prose PDF file missing on disk and in cloud storage',
        context: { proseId: work.id, storageKey: work.pdfStorageKey },
      });
      res.status(404).json({
        error: 'PDF-файл цього твору наразі відсутній на сервері. Повідомте автора — доступ буде відновлено.',
        missingFile: true,
      });
      return;
    }

    const downloadName = work.pdfFileName || `${work.id}.pdf`;
    const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_');
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
    );
    res.sendFile(pdfPath);
  };

  app.post('/api/prose/:id/pdf', async (req: Request, res: Response) => {
    const orderCode = typeof req.body?.orderCode === 'string' ? req.body.orderCode : '';
    await handleProsePdfRequest(req, res, orderCode);
  });

  app.get('/api/prose/:id/pdf', async (req: Request, res: Response) => {
    const orderCode = typeof req.query?.order === 'string' ? req.query.order : '';
    await handleProsePdfRequest(req, res, orderCode);
  });

  app.post('/api/orders/restore', ordersRestoreLimiter, async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    const db = ensureDatabase();
    const { query, orderCode } = req.body as { query?: string; orderCode?: string };
    const rawLookup =
      typeof orderCode === 'string' && orderCode.trim()
        ? orderCode
        : typeof query === 'string'
          ? query
          : '';
    const normalized = rawLookup.trim().toLowerCase();
    if (!normalized) {
      res.status(400).json({ error: 'Введіть код замовлення (напр. AD-1042).' });
      return;
    }

    let authedVerifiedEmail = '';
    if (normalized.includes('@')) {
      const optionalAuth = await tryAuthenticateOptionalGuest(req, db);
      const authedAccount = optionalAuth?.account;
      authedVerifiedEmail =
        optionalAuth?.emailVerifiedByGoogle &&
        authedAccount &&
        hasVerifiedAccountEmail(authedAccount)
          ? authedAccount.email.trim().toLowerCase()
          : '';
      if (!authedVerifiedEmail || authedVerifiedEmail !== normalized) {
        res.status(403).json({
          error:
            'Пошук за email доступний лише після входу через Google із підтвердженим email (ПІН-код не підтверджує email). Щоб відновити покупку без Google, введіть код замовлення (напр. AD-1042).',
        });
        return;
      }
    }

    const findRestorableOrders = () => {
      if (normalized.includes('@')) {
        const lookupHash = hashBuyerEmailLookup(normalized);
        return db.orders.filter((o) => {
          if (o.payment?.status !== 'paid' || !Array.isArray(o.items) || o.items.length === 0) {
            return false;
          }
          if (o.buyerEmailHash && o.buyerEmailHash === lookupHash) return true;
          if (!o.encryptedPii && o.buyerEmail.toLowerCase() === normalized) return true;
          return false;
        });
      }
      return db.orders.filter(
        (o) =>
          o.payment?.status === 'paid' &&
          Array.isArray(o.items) &&
          o.items.length > 0 &&
          o.orderCode.toLowerCase() === normalized
      );
    };

    let matchedOrders = findRestorableOrders();
    if (matchedOrders.length === 0) {
      await ensurePrivateOrdersAndSecretsHydrated(db, true);
      matchedOrders = findRestorableOrders();
    }

    const items = matchedOrders.flatMap((o) =>
      o.items.map((item) => {
        const { paymentTransactionId: _omittedTxId, ...safeItem } = enrichPurchasedAccessItem(
          item,
          o,
          db
        );
        return safeItem;
      })
    );
    res.json({ items, ordersCount: matchedOrders.length });
  });

  app.get('/api/ebooks/:id/download', ebookDownloadLimiter, async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const { order, preview } = req.query as { order?: string; preview?: string };
    let product = db.products.find((p) => p.id === id && p.type === 'ebook');
    if (!product) {
      res.status(404).json({ error: 'Видання не знайдено.' });
      return;
    }

    if (preview === 'author') {
      const authResult = await authenticateAdminRequest(req);
      if (!authResult.ok) {
        res.status(authResult.status).json({ error: authResult.error });
        return;
      }
      if (!product.ebookStorageKey && !cloudSyncState.adminSecretsHydrated) {
        await hydrateAdminSecretsFromFirestore(db, extractBearerToken(req) || undefined);
        product = db.products.find((p) => p.id === id && p.type === 'ebook') || product;
      }
    } else {
      const normalizedOrder = typeof order === 'string' ? order.trim().toLowerCase() : '';
      const optionalAuth =
        normalizedOrder.length === 0 ? await tryAuthenticateOptionalGuest(req, db) : null;
      const checkEbookPurchased = () => {
        if (normalizedOrder.length > 0) {
          const byOrder = db.orders.some(
            (o) =>
              o.orderCode.toLowerCase() === normalizedOrder &&
              o.payment?.status === 'paid' &&
              o.items.some((item) => item.productId === id)
          );
          if (byOrder) return true;
        }
        if (optionalAuth?.account) {
          return db.orders.some(
            (o) =>
              o.payment?.status === 'paid' &&
              doesOrderBelongToGuestAccount(o, optionalAuth.account, {
                allowEmailMatch: optionalAuth.emailVerifiedByGoogle,
              }) &&
              o.items.some((item) => item.productId === id)
          );
        }
        return false;
      };
      let isPurchased = checkEbookPurchased();
      if (!isPurchased || (!product.ebookStorageKey && !product.ebookFullText)) {
        await ensurePrivateOrdersAndSecretsHydrated(db, !isPurchased);
        product = db.products.find((p) => p.id === id && p.type === 'ebook') || product;
        if (!isPurchased) {
          isPurchased = checkEbookPurchased();
        }
      }
      if (!isPurchased) {
        res.status(403).json({ error: 'Файл доступний для завантаження лише після оплати електронної книги.' });
        return;
      }
    }

    if (product.ebookStorageKey) {
      const safeName = path.basename(product.ebookStorageKey);
      const safeStoragePath = resolveConfinedFilePath(EBOOKS_DIR, safeName);
      let fileExists = safeStoragePath
        ? await fs.promises
            .stat(safeStoragePath)
            .then((s) => s.isFile() && s.size > 0)
            .catch(() => false)
        : false;
      if (safeStoragePath && !fileExists) {
        if (isPostgresActiveRuntime()) {
          const pgAsset = await loadMediaAssetPostgres('ebooks', safeName).catch(() => null);
          if (pgAsset) {
            try {
              await fs.promises.mkdir(EBOOKS_DIR, { recursive: true });
              await fs.promises.writeFile(safeStoragePath, pgAsset.buffer);
              fileExists = true;
            } catch {
              const downloadName = product.ebookFileName || `${product.id}${path.extname(safeStoragePath)}`;
              const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_');
              res.setHeader('Content-Type', product.ebookMimeType || pgAsset.mimeType || 'application/octet-stream');
              res.setHeader(
                'Content-Disposition',
                `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
              );
              res.send(pgAsset.buffer);
              return;
            }
          }
        } else {
          const fsAsset = await loadPrivateMediaAssetFromFirestore(
            'ebook',
            safeName,
            getCachedAdminToken()?.token || extractBearerToken(req) || undefined
          );
          if (fsAsset) {
            try {
              await fs.promises.mkdir(EBOOKS_DIR, { recursive: true });
              await fs.promises.writeFile(safeStoragePath, fsAsset.buffer);
              fileExists = true;
            } catch {
              const downloadName = product.ebookFileName || `${product.id}${path.extname(safeStoragePath)}`;
              const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_');
              res.setHeader('Content-Type', product.ebookMimeType || fsAsset.mimeType || 'application/octet-stream');
              res.setHeader(
                'Content-Disposition',
                `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
              );
              res.send(fsAsset.buffer);
              return;
            }
          }
        }
      }
      if (safeStoragePath && fileExists) {
        const downloadName = product.ebookFileName || `${product.id}${path.extname(safeStoragePath)}`;
        const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_');
        res.setHeader('Content-Type', product.ebookMimeType || 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
        );
        res.sendFile(safeStoragePath);
        return;
      }

      emitProductionAlert({
        alertType: 'MISSING_EBOOK_FILE',
        severity: 'ERROR',
        message: 'Purchased ebook file missing on disk and in cloud storage',
        context: { productId: product.id, storageKey: product.ebookStorageKey },
      });
      reportProductionError('Purchased ebook file missing on disk and in cloud storage', new Error('MISSING_EBOOK_FILE'), {
        productId: product.id,
        storageKey: product.ebookStorageKey,
      });
      res.status(404).json({
        error:
          'Файл купленої електронної книги наразі відсутній на сервері. Повідомте автора — ми відновимо доступ до файлу.',
        missingFile: true,
      });
      return;
    }

    if (product.ebookFullText && product.ebookFullText.trim().length > 0) {
      const safeFileName = `${product.id}-andrij-dankiv.txt`;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
      res.send(product.ebookFullText);
      return;
    }

    emitProductionAlert({
      alertType: 'MISSING_EBOOK_FILE',
      severity: 'ERROR',
      message: 'Ebook product has neither binary file nor ebookFullText configured',
      context: { productId: product.id },
    });
    res.status(404).json({
      error:
        'Файл електронної книги ще не завантажено на сервер. Зверніться до автора для отримання файлу.',
      missingFile: true,
    });
  });
}
