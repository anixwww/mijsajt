import type crypto from 'crypto';
import type { ShippingDetails } from '../src/types.ts';
import {
  listMonobankInvoicesSqlite,
  upsertMonobankInvoiceSqlite,
} from './sqliteStore.ts';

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
}

export const paymentSessions = new Map<string, PaymentSessionRecord>();
export const pendingMonobankStoreInvoices = new Map<string, PendingMonobankStoreInvoice>();
export const pendingMonobankProseInvoices = new Map<string, PendingMonobankProseInvoice>();

let pendingInvoicesLoaded = false;

export function getMonobankToken(): string {
  return (process.env.MONOBANK_TOKEN || '').trim();
}

export function getMonobankPersonalToken(): string {
  return (process.env.MONOBANK_PERSONAL_TOKEN || process.env.MONOBANK_TOKEN || '').trim();
}

export function ensurePendingInvoicesLoaded(): void {
  if (pendingInvoicesLoaded) return;
  pendingInvoicesLoaded = true;
  try {
    const rows = listMonobankInvoicesSqlite();
    for (const row of rows) {
      if (row.kind === 'store') {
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
        });
      } else if (row.kind === 'prose' && row.proseId) {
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
        });
      }
    }
  } catch {
    // Ignore SQLite read error on startup
  }
}

export function persistPendingInvoices(): void {
  try {
    for (const inv of pendingMonobankStoreInvoices.values()) {
      upsertMonobankInvoiceSqlite({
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
      });
    }
    for (const inv of pendingMonobankProseInvoices.values()) {
      upsertMonobankInvoiceSqlite({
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
      });
    }
  } catch {
    // Ignore SQLite write error
  }
}
