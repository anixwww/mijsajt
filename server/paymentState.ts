import type crypto from 'crypto';
import type { ShippingDetails } from '../src/types.ts';
import {
  listAllMonobankJarIntentsSqlite,
  listMonobankInvoicesSqlite,
  upsertMonobankInvoiceSqlite,
  type SqliteMonobankInvoice,
} from './sqliteStore.ts';
import {
  isPostgresActiveRuntime,
  listMonobankInvoicesPostgres,
  upsertMonobankInvoicePostgres,
} from './postgresStore.ts';
import {
  isFirestorePersistenceActive,
  syncPaymentIntentToFirestore,
  type FirestorePaymentInvoiceIntent,
} from './firestoreSync.ts';

export interface PaymentSessionRecord {
  sessionId: string;
  nonce: string;
  serverPrivateKey: crypto.KeyObject;
  kind: 'store' | 'prose';
  expectedItemIds: string[];
  expectedAmountUah: number;
  authorizedDiscountUid?: string;
  telegramDiscountTgId?: number;
  expiresAtMs: number;
  consumed: boolean;
}

export interface PendingMonobankStoreInvoice {
  invoiceId: string;
  orderCode: string;
  productIds: string[];
  amountUah: number;
  buyerName: string;
  buyerEmail: string;
  shipping?: ShippingDetails;
  guestUid?: string;
  status: string;
  failureReason?: string;
  finalizedOrderCode?: string;
  createdAtMs: number;
  expiresAtMs: number;
  updatedAtMs?: number;
}

export interface PendingMonobankProseInvoice {
  invoiceId: string;
  proseId: string;
  orderCode: string;
  amountUah: number;
  buyerName: string;
  buyerEmail: string;
  guestUid?: string;
  status: string;
  failureReason?: string;
  finalizedOrderCode?: string;
  createdAtMs: number;
  expiresAtMs: number;
  updatedAtMs?: number;
}

export const paymentSessions = new Map<string, PaymentSessionRecord>();
export const pendingMonobankStoreInvoices = new Map<string, PendingMonobankStoreInvoice>();
export const pendingMonobankProseInvoices = new Map<string, PendingMonobankProseInvoice>();

let pendingInvoicesLoaded = false;
let paymentStateSyncTimer: ReturnType<typeof setTimeout> | null = null;
let paymentStateSyncRetryMs = 2_000;
let paymentStateSyncInProgress = false;

export function getMonobankToken(): string {
  return (process.env.MONOBANK_TOKEN || '').trim();
}

export function getMonobankPersonalToken(): string {
  return (process.env.MONOBANK_PERSONAL_TOKEN || process.env.MONOBANK_TOKEN || '').trim();
}

export function getPaymentStateStatusRank(status: unknown, finalizedOrderCode?: unknown): number {
  if (typeof finalizedOrderCode === 'string' && finalizedOrderCode.trim().length > 0) {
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

function shouldAdoptIncomingInvoice(
  existing: { status: string; finalizedOrderCode?: string; updatedAtMs?: number; createdAtMs: number } | undefined,
  incoming: { status: string; finalizedOrderCode?: string; updatedAtMs?: number; createdAtMs: number }
): boolean {
  if (!existing) return true;
  const existingRank = getPaymentStateStatusRank(existing.status, existing.finalizedOrderCode);
  const incomingRank = getPaymentStateStatusRank(incoming.status, incoming.finalizedOrderCode);
  if (incomingRank !== existingRank) {
    return incomingRank > existingRank;
  }
  const existingTs = existing.updatedAtMs ?? existing.createdAtMs ?? 0;
  const incomingTs = incoming.updatedAtMs ?? incoming.createdAtMs ?? 0;
  return incomingTs > existingTs;
}

function hydrateInvoiceRows(rows: SqliteMonobankInvoice[]): void {
  for (const row of rows) {
    if (row.kind === 'store') {
      const existing = pendingMonobankStoreInvoices.get(row.invoiceId);
      if (!shouldAdoptIncomingInvoice(existing, row)) continue;
      pendingMonobankStoreInvoices.set(row.invoiceId, {
        invoiceId: row.invoiceId,
        orderCode: row.orderCode,
        productIds: Array.isArray(row.productIds) ? row.productIds : [],
        amountUah: row.amountUah,
        buyerName: row.buyerName,
        buyerEmail: row.buyerEmail,
        ...(row.shipping ? { shipping: row.shipping } : {}),
        ...(row.guestUid ? { guestUid: row.guestUid } : {}),
        status: row.status,
        ...(row.failureReason ? { failureReason: row.failureReason } : {}),
        ...(row.finalizedOrderCode ? { finalizedOrderCode: row.finalizedOrderCode } : {}),
        createdAtMs: row.createdAtMs,
        expiresAtMs: row.expiresAtMs,
        ...(typeof row.updatedAtMs === 'number' ? { updatedAtMs: row.updatedAtMs } : {}),
      });
    } else if (row.kind === 'prose' && row.proseId) {
      const existing = pendingMonobankProseInvoices.get(row.invoiceId);
      if (!shouldAdoptIncomingInvoice(existing, row)) continue;
      pendingMonobankProseInvoices.set(row.invoiceId, {
        invoiceId: row.invoiceId,
        proseId: row.proseId,
        orderCode: row.orderCode,
        amountUah: row.amountUah,
        buyerName: row.buyerName,
        buyerEmail: row.buyerEmail,
        ...(row.guestUid ? { guestUid: row.guestUid } : {}),
        status: row.status,
        ...(row.failureReason ? { failureReason: row.failureReason } : {}),
        ...(row.finalizedOrderCode ? { finalizedOrderCode: row.finalizedOrderCode } : {}),
        createdAtMs: row.createdAtMs,
        expiresAtMs: row.expiresAtMs,
        ...(typeof row.updatedAtMs === 'number' ? { updatedAtMs: row.updatedAtMs } : {}),
      });
    }
  }
}

export function applyHydratedInvoiceRecord(rec: FirestorePaymentInvoiceIntent): boolean {
  if (rec.kind === 'store') {
    const existing = pendingMonobankStoreInvoices.get(rec.invoiceId);
    if (!shouldAdoptIncomingInvoice(existing, rec)) return false;
    const next: PendingMonobankStoreInvoice = {
      invoiceId: rec.invoiceId,
      orderCode: rec.orderCode,
      productIds: Array.isArray(rec.productIds) ? rec.productIds : [],
      amountUah: rec.amountUah,
      buyerName: rec.buyerName,
      buyerEmail: rec.buyerEmail,
      ...(rec.shipping ? { shipping: rec.shipping as ShippingDetails } : {}),
      ...(rec.guestUid ? { guestUid: rec.guestUid } : {}),
      status: rec.status,
      ...(rec.failureReason ? { failureReason: rec.failureReason } : {}),
      ...(rec.finalizedOrderCode ? { finalizedOrderCode: rec.finalizedOrderCode } : {}),
      createdAtMs: rec.createdAtMs,
      expiresAtMs: rec.expiresAtMs,
      updatedAtMs: rec.updatedAtMs,
    };
    pendingMonobankStoreInvoices.set(rec.invoiceId, next);
    if (!isPostgresActiveRuntime()) {
      try {
        upsertMonobankInvoiceSqlite({
          ...next,
          kind: 'store',
        });
      } catch (err) {
        console.error('[paymentState] Failed to persist hydrated store invoice to SQLite:', err);
      }
    }
    return true;
  }

  if (rec.kind === 'prose' && rec.proseId) {
    const existing = pendingMonobankProseInvoices.get(rec.invoiceId);
    if (!shouldAdoptIncomingInvoice(existing, rec)) return false;
    const next: PendingMonobankProseInvoice = {
      invoiceId: rec.invoiceId,
      proseId: rec.proseId,
      orderCode: rec.orderCode,
      amountUah: rec.amountUah,
      buyerName: rec.buyerName,
      buyerEmail: rec.buyerEmail,
      ...(rec.guestUid ? { guestUid: rec.guestUid } : {}),
      status: rec.status,
      ...(rec.failureReason ? { failureReason: rec.failureReason } : {}),
      ...(rec.finalizedOrderCode ? { finalizedOrderCode: rec.finalizedOrderCode } : {}),
      createdAtMs: rec.createdAtMs,
      expiresAtMs: rec.expiresAtMs,
      updatedAtMs: rec.updatedAtMs,
    };
    pendingMonobankProseInvoices.set(rec.invoiceId, next);
    if (!isPostgresActiveRuntime()) {
      try {
        upsertMonobankInvoiceSqlite({
          ...next,
          kind: 'prose',
        });
      } catch (err) {
        console.error('[paymentState] Failed to persist hydrated prose invoice to SQLite:', err);
      }
    }
    return true;
  }

  return false;
}

export async function ensurePendingInvoicesLoadedAsync(): Promise<void> {
  if (pendingInvoicesLoaded) return;
  pendingInvoicesLoaded = true;
  try {
    const rows = isPostgresActiveRuntime()
      ? await listMonobankInvoicesPostgres()
      : listMonobankInvoicesSqlite();
    hydrateInvoiceRows(rows);
  } catch (err) {
    pendingInvoicesLoaded = false;
    console.error('[paymentState] Failed to load pending invoices:', err);
  }
}

export function ensurePendingInvoicesLoaded(): void {
  if (pendingInvoicesLoaded) return;
  if (isPostgresActiveRuntime()) {
    void ensurePendingInvoicesLoadedAsync();
    return;
  }
  pendingInvoicesLoaded = true;
  try {
    hydrateInvoiceRows(listMonobankInvoicesSqlite());
  } catch (err) {
    console.error('[paymentState] Failed to load pending invoices from SQLite:', err);
  }
}

function buildInvoiceRecords(): {
  sqliteRecords: SqliteMonobankInvoice[];
  firestoreRecords: FirestorePaymentInvoiceIntent[];
} {
  const nowMs = Date.now();
  const storeRecords: SqliteMonobankInvoice[] = Array.from(
    pendingMonobankStoreInvoices.values()
  ).map((inv) => {
    const updatedAtMs = inv.updatedAtMs ?? nowMs;
    inv.updatedAtMs = updatedAtMs;
    return {
      invoiceId: inv.invoiceId,
      kind: 'store',
      orderCode: inv.orderCode,
      productIds: inv.productIds,
      amountUah: inv.amountUah,
      buyerName: inv.buyerName,
      buyerEmail: inv.buyerEmail,
      shipping: inv.shipping,
      guestUid: inv.guestUid,
      status: inv.status,
      failureReason: inv.failureReason,
      finalizedOrderCode: inv.finalizedOrderCode,
      createdAtMs: inv.createdAtMs,
      expiresAtMs: inv.expiresAtMs,
      updatedAtMs,
    };
  });

  const proseRecords: SqliteMonobankInvoice[] = Array.from(
    pendingMonobankProseInvoices.values()
  ).map((inv) => {
    const updatedAtMs = inv.updatedAtMs ?? nowMs;
    inv.updatedAtMs = updatedAtMs;
    return {
      invoiceId: inv.invoiceId,
      kind: 'prose',
      orderCode: inv.orderCode,
      proseId: inv.proseId,
      amountUah: inv.amountUah,
      buyerName: inv.buyerName,
      buyerEmail: inv.buyerEmail,
      guestUid: inv.guestUid,
      status: inv.status,
      failureReason: inv.failureReason,
      finalizedOrderCode: inv.finalizedOrderCode,
      createdAtMs: inv.createdAtMs,
      expiresAtMs: inv.expiresAtMs,
      updatedAtMs,
    };
  });

  const sqliteRecords = [...storeRecords, ...proseRecords];
  const firestoreRecords: FirestorePaymentInvoiceIntent[] = sqliteRecords.map((rec) => ({
    docType: 'invoice',
    invoiceId: rec.invoiceId,
    kind: rec.kind,
    orderCode: rec.orderCode,
    ...(rec.proseId ? { proseId: rec.proseId } : {}),
    ...(rec.productIds ? { productIds: rec.productIds } : {}),
    amountUah: rec.amountUah,
    buyerName: rec.buyerName,
    buyerEmail: rec.buyerEmail,
    ...(rec.shipping ? { shipping: rec.shipping } : {}),
    ...(rec.guestUid ? { guestUid: rec.guestUid } : {}),
    status: rec.status,
    ...(rec.failureReason ? { failureReason: rec.failureReason } : {}),
    ...(rec.finalizedOrderCode ? { finalizedOrderCode: rec.finalizedOrderCode } : {}),
    createdAtMs: rec.createdAtMs,
    expiresAtMs: rec.expiresAtMs,
    updatedAtMs: rec.updatedAtMs ?? nowMs,
  }));

  return { sqliteRecords, firestoreRecords };
}

export function persistPendingInvoices(targetInvoiceIds?: string[]): void {
  try {
    const targetSet =
      Array.isArray(targetInvoiceIds) && targetInvoiceIds.length > 0
        ? new Set(targetInvoiceIds)
        : null;
    const { sqliteRecords, firestoreRecords } = buildInvoiceRecords();
    const filteredSqlite = targetSet
      ? sqliteRecords.filter((rec) => targetSet.has(rec.invoiceId))
      : sqliteRecords;
    const filteredFs = targetSet
      ? firestoreRecords.filter((rec) => targetSet.has(rec.invoiceId))
      : firestoreRecords;

    if (isPostgresActiveRuntime()) {
      for (const rec of filteredSqlite) {
        void upsertMonobankInvoicePostgres(rec).catch((err) => {
          console.error('[paymentState] Failed to upsert invoice to Postgres:', err);
        });
      }
      return;
    }

    for (const rec of filteredSqlite) {
      upsertMonobankInvoiceSqlite(rec);
    }

    if (isFirestorePersistenceActive()) {
      for (const rec of filteredFs) {
        void syncPaymentIntentToFirestore(rec).catch((err) => {
          console.error('[paymentState] Async Firestore invoice sync failed:', err);
        });
      }
      schedulePaymentStateFirestoreSync();
    }
  } catch (err) {
    console.error('[paymentState] Failed to persist pending invoices:', err);
  }
}

export function schedulePaymentStateFirestoreSync(): void {
  if (process.env.NODE_ENV !== 'production' || isPostgresActiveRuntime() || !isFirestorePersistenceActive()) return;
  if (paymentStateSyncTimer) clearTimeout(paymentStateSyncTimer);
  paymentStateSyncTimer = setTimeout(() => {
    paymentStateSyncTimer = null;
    if (paymentStateSyncInProgress) {
      schedulePaymentStateFirestoreSync();
      return;
    }
    void runPaymentStateFirestoreSync();
  }, paymentStateSyncRetryMs);
  paymentStateSyncTimer.unref();
}

async function runPaymentStateFirestoreSync(): Promise<boolean> {
  if (paymentStateSyncInProgress) return false;
  paymentStateSyncInProgress = true;
  let ok = false;
  try {
    await ensurePendingInvoicesLoadedAsync();
    ok = await persistPendingInvoicesAsync();
    const jarIntents = listAllMonobankJarIntentsSqlite();
    for (let offset = 0; offset < jarIntents.length; offset += 25) {
      const batchResults = await Promise.all(jarIntents.slice(offset, offset + 25).map((record) =>
        syncPaymentIntentToFirestore({
          ...record,
          docType: 'jar_intent' as const,
          updatedAtMs: record.updatedAtMs ?? Date.now(),
        })
      ));
      ok = ok && batchResults.every(Boolean);
      if (!ok) break;
    }
    if (!ok) throw new Error('One or more Firestore payment state writes failed');
    paymentStateSyncRetryMs = 2_000;
    return true;
  } catch (err) {
    console.error('[paymentState] Firestore payment state sync failed; retrying:', err);
    paymentStateSyncRetryMs = Math.min(paymentStateSyncRetryMs * 2, 60_000);
    return false;
  } finally {
    paymentStateSyncInProgress = false;
    if (!ok) schedulePaymentStateFirestoreSync();
  }
}

export async function flushPaymentStateFirestoreSync(timeoutMs = 8_500): Promise<boolean> {
  if (process.env.NODE_ENV !== 'production' || isPostgresActiveRuntime()) {
    return true;
  }
  if (!isFirestorePersistenceActive()) return false;
  if (paymentStateSyncTimer) {
    clearTimeout(paymentStateSyncTimer);
    paymentStateSyncTimer = null;
  }

  const deadline = Date.now() + Math.max(250, timeoutMs);
  while (paymentStateSyncInProgress && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (paymentStateSyncInProgress) return false;

  let timeout: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      runPaymentStateFirestoreSync(),
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function persistPendingInvoicesAsync(targetInvoiceIds?: string[]): Promise<boolean> {
  const targetSet =
    Array.isArray(targetInvoiceIds) && targetInvoiceIds.length > 0
      ? new Set(targetInvoiceIds)
      : null;
  const { sqliteRecords, firestoreRecords } = buildInvoiceRecords();
  const filteredSqlite = targetSet
    ? sqliteRecords.filter((rec) => targetSet.has(rec.invoiceId))
    : sqliteRecords;
  const filteredFs = targetSet
    ? firestoreRecords.filter((rec) => targetSet.has(rec.invoiceId))
    : firestoreRecords;

  if (isPostgresActiveRuntime()) {
    try {
      await Promise.all(filteredSqlite.map((rec) => upsertMonobankInvoicePostgres(rec)));
      return true;
    } catch (err) {
      console.error('[paymentState] Failed to upsert invoices to Postgres:', err);
      return false;
    }
  }

  try {
    for (const rec of filteredSqlite) {
      upsertMonobankInvoiceSqlite(rec);
    }
  } catch (err) {
    console.error('[paymentState] Failed to upsert invoices to SQLite:', err);
    return false;
  }

  if (!isFirestorePersistenceActive()) return process.env.NODE_ENV !== 'production';

  const results = await Promise.all(filteredFs.map((rec) => syncPaymentIntentToFirestore(rec)));
  return results.every(Boolean);
}
