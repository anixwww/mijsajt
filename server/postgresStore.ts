import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { and, desc, eq, gt, inArray, like, lt, lte, or, sql } from 'drizzle-orm';
import { db as pgDb } from '../src/db/index.ts';
import {
  appSecrets,
  dbSlices,
  mediaAssets,
  monobankInvoices,
  monobankJarIntents,
  ordersRecords,
  paymentSessions,
  rateLimits,
} from '../src/db/schema.ts';
import { INITIAL_DATABASE, type SiteDatabase } from './seedData.ts';
import {
  ALL_DB_SLICES,
  type DbSliceKey,
  type SqliteMonobankInvoice,
  type SqliteMonobankJarIntent,
} from './sqliteStore.ts';
import type { OrderRecord } from '../src/types.ts';

export type MediaAssetFolder = 'uploads' | 'ebooks' | 'prose-pdfs';

export function isPostgresActiveRuntime(): boolean {
  return false;
}

const lastSavedSliceHashes = new Map<DbSliceKey, string>();
const lastSavedOrderJsonByCode = new Map<string, string>();

const COMPROMISED_SMOKE_UIDS = new Set([
  'guest_95cbc965b30ef33ae906',
  'guest_9f9183f4a6cc0d3869c9',
  'guest_dd146e3913c6b21481de',
  'guest_9ac2e2758fc9e9d87382',
  'guest_fc689b98ea7841e7cd13',
]);

export function buildSlicePayload(key: DbSliceKey, dbObj: SiteDatabase): unknown {
  switch (key) {
    case 'meta':
      return {
        heroLeadText: dbObj.heroLeadText,
        authorAboutText: dbObj.authorAboutText,
        authorPhotoUrl: dbObj.authorPhotoUrl,
        authorPhotos: dbObj.authorPhotos,
        socialLinks: dbObj.socialLinks,
        monobankJarUrl: dbObj.monobankJarUrl,
        monobankJarWatermark: dbObj.monobankJarWatermark,
        processedMonobankTxIds: dbObj.processedMonobankTxIds,
        monobankPersonalJarMap: dbObj.monobankPersonalJarMap,
        monobankModalTitle: dbObj.monobankModalTitle,
        monobankModalSubtitle: dbObj.monobankModalSubtitle,
        monobankCardLabel: dbObj.monobankCardLabel,
        monobankModalText: dbObj.monobankModalText,
        monobankEmptyText: dbObj.monobankEmptyText,
        contactEmail: dbObj.contactEmail,
        interviews: dbObj.interviews,
        homeActionAboutTitle: dbObj.homeActionAboutTitle,
        homeActionContactTitle: dbObj.homeActionContactTitle,
        homeActionMonobankTitle: dbObj.homeActionMonobankTitle,
        homeActionInterviewsTitle: dbObj.homeActionInterviewsTitle,
        homeRepeaters: dbObj.homeRepeaters,
        homeMarquee: dbObj.homeMarquee,
        telegramChannelId: dbObj.telegramChannelId,
        storeAuthDiscountPercent: dbObj.storeAuthDiscountPercent,
        proseAuthDiscountPercent: dbObj.proseAuthDiscountPercent,
        proseTelegramDiscountPercent: dbObj.proseTelegramDiscountPercent,
        showVisitorCounter: dbObj.showVisitorCounter,
        activityResetAt: dbObj.activityResetAt,
        chatClearedAt: dbObj.chatClearedAt,
        adminNotificationState: dbObj.adminNotificationState,
        userReadNotificationIds: dbObj.userReadNotificationIds,
        userDeletedNotificationIds: dbObj.userDeletedNotificationIds,
      };
    case 'poems':
      return {
        poems: dbObj.poems,
        poemSubmissions: dbObj.poemSubmissions,
        poemVotes: dbObj.poemVotes,
        poemViews: dbObj.poemViews,
        weeklyPoems: dbObj.weeklyPoems,
        dismissedWeeklyPoemKeys: dbObj.dismissedWeeklyPoemKeys ?? [],
        weeklyVoteLog: dbObj.weeklyVoteLog,
      };
    case 'prose':
      return {
        prose: dbObj.prose,
        proseSubmissions: dbObj.proseSubmissions,
        proseTags: dbObj.proseTags,
        proseVotes: dbObj.proseVotes,
        proseViews: dbObj.proseViews,
        weeklyProse: dbObj.weeklyProse,
        dismissedWeeklyProseKeys: dbObj.dismissedWeeklyProseKeys ?? [],
      };
    case 'blog':
      return { blog: dbObj.blog, blogViews: dbObj.blogViews };
    case 'products':
      return {
        products: dbObj.products,
        productVotes: dbObj.productVotes,
        reviews: dbObj.reviews,
        recentRatings: dbObj.recentRatings,
        deletedReviewIds: dbObj.deletedReviewIds ?? [],
      };
    case 'community':
      return {
        guestAccounts: dbObj.guestAccounts,
        deletedAccountHashes: dbObj.deletedAccountHashes ?? [],
        donations: dbObj.donations,
        feedback: dbObj.feedback,
        chatMessages: dbObj.chatMessages,
        chatMeta: dbObj.chatMeta,
        chatReports: dbObj.chatReports,
        contactMessages: dbObj.contactMessages,
        visitorIpHashes: dbObj.visitorIpHashes,
      };
    case 'songs':
      return {
        songs: Array.isArray(dbObj.songs) ? dbObj.songs : [],
        songLikes: dbObj.songLikes && typeof dbObj.songLikes === 'object' ? dbObj.songLikes : {},
        songCollections: Array.isArray(dbObj.songCollections) ? dbObj.songCollections : [],
        songSubmissions: Array.isArray(dbObj.songSubmissions) ? dbObj.songSubmissions : [],
      };
    case 'analytics':
      return { analytics: dbObj.analytics };
  }
}

function hydrateSiteDatabaseFromSlicesAndOrders(
  sliceRows: Array<{ sliceKey: string; payloadJson: string; contentHash: string }>,
  orderRows: Array<{ payloadJson: string }>
): SiteDatabase {
  const merged: Record<string, unknown> = {};
  lastSavedSliceHashes.clear();

  for (const row of sliceRows) {
    if (row.sliceKey === 'radio') continue;
    if (ALL_DB_SLICES.includes(row.sliceKey as DbSliceKey) && row.contentHash) {
      lastSavedSliceHashes.set(row.sliceKey as DbSliceKey, row.contentHash);
    }
    try {
      const parsed = JSON.parse(row.payloadJson);
      if (parsed && typeof parsed === 'object') {
        Object.assign(merged, parsed);
      }
    } catch {
      // Ignore malformed slice JSON
    }
  }

  const orders: OrderRecord[] = [];
  lastSavedOrderJsonByCode.clear();
  for (const orow of orderRows) {
    try {
      const order = JSON.parse(orow.payloadJson) as OrderRecord;
      if (order?.orderCode) {
        orders.push(order);
        lastSavedOrderJsonByCode.set(order.orderCode, JSON.stringify(order));
      }
    } catch {
      // Ignore malformed order JSON
    }
  }

  const base = structuredClone(INITIAL_DATABASE);
  const loadedSongs = Array.isArray(merged.songs) ? merged.songs : [];
  const loadedSongLikes =
    merged.songLikes && typeof merged.songLikes === 'object' && !Array.isArray(merged.songLikes)
      ? (merged.songLikes as Record<string, string[]>)
      : {};
  const loadedSongCollections = Array.isArray(merged.songCollections) ? merged.songCollections : [];
  const loadedSongSubmissions = Array.isArray(merged.songSubmissions) ? merged.songSubmissions : [];

  return {
    ...base,
    ...merged,
    songs: loadedSongs,
    songLikes: loadedSongLikes,
    songCollections: loadedSongCollections,
    songSubmissions: loadedSongSubmissions,
    orders,
  } as SiteDatabase;
}

export async function loadSiteDatabaseFromPostgres(): Promise<SiteDatabase> {
  try {
    const [sliceRows, orderRows] = await Promise.all([
      pgDb
        .select({
          sliceKey: dbSlices.sliceKey,
          payloadJson: dbSlices.payloadJson,
          contentHash: dbSlices.contentHash,
        })
        .from(dbSlices),
      pgDb
        .select({ payloadJson: ordersRecords.payloadJson })
        .from(ordersRecords)
        .orderBy(desc(ordersRecords.createdAt)),
    ]);

    return hydrateSiteDatabaseFromSlicesAndOrders(sliceRows, orderRows);
  } catch (error) {
    throw new Error('Database query failed while loading site state', { cause: error });
  }
}

function guessMimeTypeFromFileName(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.epub') return 'application/epub+zip';
  if (ext === '.txt') return 'text/plain; charset=utf-8';
  if (ext === '.zip') return 'application/zip';
  return 'application/octet-stream';
}

export async function loadOrMigrateFromLocalIfPostgresEmpty(dataDir: string): Promise<SiteDatabase> {
  try {
    const existingSlices = await pgDb
      .select({
        sliceKey: dbSlices.sliceKey,
        payloadJson: dbSlices.payloadJson,
        contentHash: dbSlices.contentHash,
      })
      .from(dbSlices);

    if (existingSlices.length > 0) {
      const orderRows = await pgDb
        .select({ payloadJson: ordersRecords.payloadJson })
        .from(ordersRecords)
        .orderBy(desc(ordersRecords.createdAt));
      return hydrateSiteDatabaseFromSlicesAndOrders(existingSlices, orderRows);
    }

    const nowMs = Date.now();
    const localDbPath = path.join(dataDir, 'app.db');
    const localStoreJsonPath = path.join(dataDir, 'store.json');

    let initialDb: SiteDatabase | null = null;
    const legacyInvoices: Array<Record<string, any>> = [];
    const legacyJarIntents: Array<Record<string, any>> = [];
    const legacySecrets: Array<{ secretKey: string; secretValue: string; updatedAtMs: number }> = [];

    if (fs.existsSync(localDbPath)) {
      try {
        const localSqlite = new DatabaseSync(localDbPath, { readOnly: true });
        try {
          const tables = new Set(
            (
              localSqlite
                .prepare("SELECT name FROM sqlite_master WHERE type='table'")
                .all() as Array<{ name: string }>
            ).map((r) => r.name)
          );
          if (tables.has('db_slices')) {
            const rows = localSqlite
              .prepare('SELECT slice_key, payload_json, content_hash FROM db_slices')
              .all() as Array<{ slice_key: string; payload_json: string; content_hash: string }>;
            const orderRows = tables.has('orders_records')
              ? (localSqlite
                  .prepare('SELECT payload_json FROM orders_records ORDER BY created_at DESC')
                  .all() as Array<{ payload_json: string }>)
              : [];
            if (rows.length > 0) {
              initialDb = hydrateSiteDatabaseFromSlicesAndOrders(
                rows.map((r) => ({
                  sliceKey: r.slice_key,
                  payloadJson: r.payload_json,
                  contentHash: r.content_hash,
                })),
                orderRows.map((o) => ({ payloadJson: o.payload_json }))
              );
            }
          }
          if (tables.has('monobank_invoices')) {
            legacyInvoices.push(
              ...(localSqlite.prepare('SELECT * FROM monobank_invoices').all() as Array<Record<string, any>>)
            );
          }
          if (tables.has('monobank_jar_intents')) {
            legacyJarIntents.push(
              ...(localSqlite.prepare('SELECT * FROM monobank_jar_intents').all() as Array<Record<string, any>>)
            );
          }
          if (tables.has('app_secrets')) {
            const secRows = localSqlite
              .prepare('SELECT secret_key, secret_value, updated_at_ms FROM app_secrets')
              .all() as Array<{ secret_key: string; secret_value: string; updated_at_ms: number }>;
            for (const s of secRows) {
              if (s.secret_key && s.secret_value) {
                legacySecrets.push({
                  secretKey: s.secret_key,
                  secretValue: s.secret_value,
                  updatedAtMs: Number(s.updated_at_ms) || nowMs,
                });
              }
            }
          }
        } finally {
          localSqlite.close();
        }
      } catch {
        // Ignore unreadable legacy sqlite file and fall back cleanly
      }
    }

    if (!initialDb && fs.existsSync(localStoreJsonPath)) {
      try {
        const rawStore = JSON.parse(fs.readFileSync(localStoreJsonPath, 'utf-8')) as Partial<SiteDatabase>;
        const seeded = structuredClone(INITIAL_DATABASE);
        initialDb = {
          ...seeded,
          ...rawStore,
          guestAccounts: Array.isArray(rawStore.guestAccounts)
            ? rawStore.guestAccounts.filter((acc) => !COMPROMISED_SMOKE_UIDS.has(acc?.uid))
            : seeded.guestAccounts,
          orders: Array.isArray(rawStore.orders) ? rawStore.orders : seeded.orders,
          songs: Array.isArray(rawStore.songs) ? rawStore.songs : [],
          songLikes:
            rawStore.songLikes && typeof rawStore.songLikes === 'object' ? rawStore.songLikes : {},
          songCollections: Array.isArray(rawStore.songCollections) ? rawStore.songCollections : [],
          songSubmissions: Array.isArray(rawStore.songSubmissions) ? rawStore.songSubmissions : [],
        };
      } catch {
        // Fall back to starter database
      }
    }

    if (!initialDb) {
      initialDb = structuredClone(INITIAL_DATABASE);
    }

    await saveSiteDatabaseToPostgres(initialDb, {
      dirtySlices: new Set(ALL_DB_SLICES),
      dirtyOrderCodes: 'all',
      forceWriteAll: true,
    });

    for (const inv of legacyInvoices) {
      if (!inv?.invoice_id) continue;
      await pgDb
        .insert(monobankInvoices)
        .values({
          invoiceId: String(inv.invoice_id),
          kind: String(inv.kind || 'store'),
          orderCode: String(inv.order_code || ''),
          proseId: inv.prose_id ? String(inv.prose_id) : null,
          productIdsJson: inv.product_ids_json ? String(inv.product_ids_json) : null,
          amountUah: Number(inv.amount_uah) || 0,
          buyerName: String(inv.buyer_name || ''),
          buyerEmail: String(inv.buyer_email || ''),
          shippingJson: inv.shipping_json ? String(inv.shipping_json) : null,
          guestUid: inv.guest_uid ? String(inv.guest_uid) : null,
          status: String(inv.status || 'created'),
          failureReason: inv.failure_reason ? String(inv.failure_reason) : null,
          finalizedOrderCode: inv.finalized_order_code ? String(inv.finalized_order_code) : null,
          createdAtMs: Number(inv.created_at_ms) || nowMs,
          expiresAtMs: Number(inv.expires_at_ms) || nowMs + 3_600_000,
          updatedAtMs: Number(inv.updated_at_ms) || nowMs,
        })
        .onConflictDoNothing();
    }

    for (const intent of legacyJarIntents) {
      if (!intent?.intent_id) continue;
      await pgDb
        .insert(monobankJarIntents)
        .values({
          intentId: String(intent.intent_id),
          kind: String(intent.kind || 'donation'),
          jarId: String(intent.jar_id || ''),
          baselineKopecks: Math.round(Number(intent.baseline_kopecks) || 0),
          proseId: intent.prose_id ? String(intent.prose_id) : null,
          productIdsJson: intent.product_ids_json ? String(intent.product_ids_json) : null,
          expectedAmountUah:
            intent.expected_amount_uah !== null && intent.expected_amount_uah !== undefined
              ? Number(intent.expected_amount_uah)
              : null,
          expectedAmountKopecks:
            intent.expected_amount_kopecks !== null && intent.expected_amount_kopecks !== undefined
              ? Math.round(Number(intent.expected_amount_kopecks))
              : null,
          orderCode: intent.order_code ? String(intent.order_code) : null,
          buyerName: intent.buyer_name ? String(intent.buyer_name) : null,
          buyerEmail: intent.buyer_email ? String(intent.buyer_email) : null,
          guestUid: intent.guest_uid ? String(intent.guest_uid) : null,
          displayName: intent.display_name ? String(intent.display_name) : null,
          photoUrl: intent.photo_url ? String(intent.photo_url) : null,
          isAnonymous: intent.is_anonymous ? 1 : 0,
          ipHash: String(intent.ip_hash || ''),
          checkTokenHash: intent.check_token_hash ? String(intent.check_token_hash) : null,
          status: String(intent.status || 'pending'),
          creditedAmountUah:
            intent.credited_amount_uah !== null && intent.credited_amount_uah !== undefined
              ? Number(intent.credited_amount_uah)
              : null,
          donationId: intent.donation_id ? String(intent.donation_id) : null,
          finalizedOrderCode: intent.finalized_order_code ? String(intent.finalized_order_code) : null,
          createdAtMs: Number(intent.created_at_ms) || nowMs,
          expiresAtMs: Number(intent.expires_at_ms) || nowMs + 3_600_000,
          updatedAtMs: Number(intent.updated_at_ms) || nowMs,
        })
        .onConflictDoNothing();
    }

    for (const sec of legacySecrets) {
      await pgDb
        .insert(appSecrets)
        .values(sec)
        .onConflictDoNothing();
    }

    // Import any local media files present on disk into PostgreSQL media_assets
    const folders: MediaAssetFolder[] = ['uploads', 'ebooks', 'prose-pdfs'];
    for (const folder of folders) {
      const folderDir = path.join(dataDir, folder);
      if (!fs.existsSync(folderDir)) continue;
      let files: string[] = [];
      try {
        files = fs.readdirSync(folderDir);
      } catch {
        files = [];
      }
      for (const fileName of files) {
        if (!fileName || fileName.startsWith('.')) continue;
        const fullPath = path.join(folderDir, fileName);
        try {
          const stat = fs.statSync(fullPath);
          if (!stat.isFile() || stat.size <= 0 || stat.size > 45 * 1024 * 1024) continue;
          const buf = fs.readFileSync(fullPath);
          await saveMediaAssetPostgres(folder, fileName, buf, guessMimeTypeFromFileName(fileName));
        } catch {
          // Non-fatal single media import failure
        }
      }
    }

    return initialDb;
  } catch (error) {
    throw new Error('Database initialization failed while loading or migrating state', { cause: error });
  }
}

export interface SavePostgresOptions {
  dirtySlices?: ReadonlySet<DbSliceKey>;
  dirtyOrderCodes?: ReadonlySet<string> | 'all';
  forceWriteAll?: boolean;
}

export async function saveSiteDatabaseToPostgres(
  dbObj: SiteDatabase,
  options?: SavePostgresOptions
): Promise<void> {
  try {
    const nowMs = Date.now();
    const targetSlices: readonly DbSliceKey[] =
      options?.dirtySlices !== undefined ? Array.from(options.dirtySlices) : ALL_DB_SLICES;

    const slicesToWrite: Array<{ key: DbSliceKey; json: string; hash: string }> = [];
    for (const sk of targetSlices) {
      const payload = buildSlicePayload(sk, dbObj);
      const json = JSON.stringify(payload);
      const hash = crypto.createHash('sha256').update(json).digest('hex');
      const knownHash = lastSavedSliceHashes.get(sk);
      if (options?.forceWriteAll || knownHash !== hash) {
        slicesToWrite.push({ key: sk, json, hash });
      }
    }

    const ordersToWrite: Array<{ order: OrderRecord; json: string }> = [];
    const orderCodesToKeep = new Set<string>();
    const ordersMode = options?.dirtyOrderCodes;
    const shouldScanAllOrders =
      Boolean(options?.forceWriteAll) ||
      ordersMode === 'all' ||
      (ordersMode === undefined &&
        Array.isArray(dbObj.orders) &&
        dbObj.orders.length !== lastSavedOrderJsonByCode.size);

    if (Array.isArray(dbObj.orders)) {
      for (const order of dbObj.orders) {
        if (!order?.orderCode) continue;
        orderCodesToKeep.add(order.orderCode);
        if (
          !shouldScanAllOrders &&
          ordersMode instanceof Set &&
          !ordersMode.has(order.orderCode) &&
          lastSavedOrderJsonByCode.has(order.orderCode)
        ) {
          continue;
        }
        if (!shouldScanAllOrders && !(ordersMode instanceof Set)) {
          continue;
        }
        const json = JSON.stringify(order);
        if (options?.forceWriteAll || lastSavedOrderJsonByCode.get(order.orderCode) !== json) {
          ordersToWrite.push({ order, json });
        }
      }
    }

    const removedOrderCodes: string[] = [];
    if (ordersMode === 'all' || options?.forceWriteAll) {
      for (const existingCode of lastSavedOrderJsonByCode.keys()) {
        if (!orderCodesToKeep.has(existingCode)) {
          removedOrderCodes.push(existingCode);
        }
      }
    }

    if (slicesToWrite.length === 0 && ordersToWrite.length === 0 && removedOrderCodes.length === 0) {
      return;
    }

    await pgDb.transaction(async (tx) => {
      for (const entry of slicesToWrite) {
        await tx
          .insert(dbSlices)
          .values({
            sliceKey: entry.key,
            payloadJson: entry.json,
            contentHash: entry.hash,
            updatedAtMs: nowMs,
          })
          .onConflictDoUpdate({
            target: dbSlices.sliceKey,
            set: {
              payloadJson: entry.json,
              contentHash: entry.hash,
              updatedAtMs: nowMs,
            },
          });
      }

      if (removedOrderCodes.length > 0) {
        await tx.delete(ordersRecords).where(inArray(ordersRecords.orderCode, removedOrderCodes));
      }

      for (const entry of ordersToWrite) {
        const { order, json } = entry;
        await tx
          .insert(ordersRecords)
          .values({
            orderCode: order.orderCode,
            guestUid: order.guestUid || null,
            buyerEmailHash: order.buyerEmailHash || null,
            paymentStatus: order.payment?.status || null,
            transactionId: order.payment?.transactionId || null,
            payloadJson: json,
            createdAt: order.createdAt || new Date().toISOString(),
            updatedAtMs: nowMs,
          })
          .onConflictDoUpdate({
            target: ordersRecords.orderCode,
            set: {
              guestUid: order.guestUid || null,
              buyerEmailHash: order.buyerEmailHash || null,
              paymentStatus: order.payment?.status || null,
              transactionId: order.payment?.transactionId || null,
              payloadJson: json,
              createdAt: order.createdAt || new Date().toISOString(),
              updatedAtMs: nowMs,
            },
          });
      }
    });

    for (const entry of slicesToWrite) {
      lastSavedSliceHashes.set(entry.key, entry.hash);
    }
    for (const removedCode of removedOrderCodes) {
      lastSavedOrderJsonByCode.delete(removedCode);
    }
    for (const entry of ordersToWrite) {
      lastSavedOrderJsonByCode.set(entry.order.orderCode, entry.json);
    }
  } catch (error) {
    throw new Error('Database query failed while saving site state', { cause: error });
  }
}

export async function upsertMonobankInvoicePostgres(inv: SqliteMonobankInvoice): Promise<void> {
  try {
    const nowMs = Date.now();
    await pgDb
      .insert(monobankInvoices)
      .values({
        invoiceId: inv.invoiceId,
        kind: inv.kind,
        orderCode: inv.orderCode,
        proseId: inv.proseId || null,
        productIdsJson: inv.productIds ? JSON.stringify(inv.productIds) : null,
        amountUah: inv.amountUah,
        buyerName: inv.buyerName,
        buyerEmail: inv.buyerEmail,
        shippingJson: inv.shipping ? JSON.stringify(inv.shipping) : null,
        guestUid: inv.guestUid || null,
        status: inv.status,
        failureReason: inv.failureReason || null,
        finalizedOrderCode: inv.finalizedOrderCode || null,
        createdAtMs: inv.createdAtMs,
        expiresAtMs: inv.expiresAtMs,
        updatedAtMs: nowMs,
      })
      .onConflictDoUpdate({
        target: monobankInvoices.invoiceId,
        set: {
          kind: inv.kind,
          orderCode: inv.orderCode,
          proseId: inv.proseId || null,
          productIdsJson: inv.productIds ? JSON.stringify(inv.productIds) : null,
          amountUah: inv.amountUah,
          buyerName: inv.buyerName,
          buyerEmail: inv.buyerEmail,
          shippingJson: inv.shipping ? JSON.stringify(inv.shipping) : null,
          guestUid: inv.guestUid || null,
          status: inv.status,
          failureReason: inv.failureReason || null,
          finalizedOrderCode: inv.finalizedOrderCode || null,
          createdAtMs: inv.createdAtMs,
          expiresAtMs: inv.expiresAtMs,
          updatedAtMs: nowMs,
        },
      });
  } catch (error) {
    throw new Error('Database query failed while saving invoice', { cause: error });
  }
}

export async function listMonobankInvoicesPostgres(): Promise<SqliteMonobankInvoice[]> {
  try {
    const rows = await pgDb.select().from(monobankInvoices);
    return rows.map((row) => ({
      invoiceId: row.invoiceId,
      kind: row.kind === 'prose' ? 'prose' : 'store',
      orderCode: row.orderCode,
      proseId: row.proseId || undefined,
      productIds: row.productIdsJson ? JSON.parse(row.productIdsJson) : undefined,
      amountUah: row.amountUah,
      buyerName: row.buyerName,
      buyerEmail: row.buyerEmail,
      shipping: row.shippingJson ? JSON.parse(row.shippingJson) : undefined,
      guestUid: row.guestUid || undefined,
      status: row.status,
      failureReason: row.failureReason || undefined,
      finalizedOrderCode: row.finalizedOrderCode || undefined,
      createdAtMs: row.createdAtMs,
      expiresAtMs: row.expiresAtMs,
    }));
  } catch (error) {
    throw new Error('Database query failed while listing invoices', { cause: error });
  }
}

export async function purgeExpiredMonobankInvoicesPostgres(): Promise<void> {
  try {
    const nowMs = Date.now();
    const cutoff = nowMs - 90 * 24 * 60 * 60 * 1000;
    await pgDb
      .delete(monobankInvoices)
      .where(
        and(
          lte(monobankInvoices.expiresAtMs, nowMs),
          sql`${monobankInvoices.finalizedOrderCode} IS NULL`,
          lt(monobankInvoices.createdAtMs, cutoff)
        )
      );
  } catch (error) {
    throw new Error('Database query failed while purging expired invoices', { cause: error });
  }
}

function mapPostgresJarIntentRow(
  row: typeof monobankJarIntents.$inferSelect
): SqliteMonobankJarIntent {
  let parsedProductIds: string[] | undefined;
  if (typeof row.productIdsJson === 'string' && row.productIdsJson) {
    try {
      const parsed = JSON.parse(row.productIdsJson);
      if (Array.isArray(parsed)) {
        parsedProductIds = parsed.filter((id): id is string => typeof id === 'string');
      }
    } catch {
      parsedProductIds = undefined;
    }
  }
  const kind: SqliteMonobankJarIntent['kind'] =
    row.kind === 'prose' ? 'prose' : row.kind === 'store' ? 'store' : 'donation';

  return {
    intentId: row.intentId,
    kind,
    jarId: row.jarId,
    baselineKopecks: Number(row.baselineKopecks) || 0,
    proseId: row.proseId || undefined,
    productIds: parsedProductIds,
    expectedAmountUah:
      row.expectedAmountUah !== null && row.expectedAmountUah !== undefined
        ? Number(row.expectedAmountUah)
        : undefined,
    expectedAmountKopecks:
      row.expectedAmountKopecks !== null && row.expectedAmountKopecks !== undefined
        ? Number(row.expectedAmountKopecks)
        : undefined,
    orderCode: row.orderCode || undefined,
    buyerName: row.buyerName || undefined,
    buyerEmail: row.buyerEmail || undefined,
    guestUid: row.guestUid || undefined,
    displayName: row.displayName || undefined,
    photoUrl: row.photoUrl || undefined,
    ...(row.isAnonymous ? { isAnonymous: true } : {}),
    ipHash: row.ipHash,
    checkTokenHash: row.checkTokenHash || undefined,
    status: row.status as SqliteMonobankJarIntent['status'],
    creditedAmountUah:
      row.creditedAmountUah !== null && row.creditedAmountUah !== undefined
        ? Number(row.creditedAmountUah)
        : undefined,
    donationId: row.donationId || undefined,
    finalizedOrderCode: row.finalizedOrderCode || undefined,
    createdAtMs: Number(row.createdAtMs) || 0,
    expiresAtMs: Number(row.expiresAtMs) || 0,
  };
}

export async function upsertMonobankJarIntentPostgres(
  intent: SqliteMonobankJarIntent
): Promise<void> {
  try {
    const nowMs = Date.now();
    await pgDb
      .insert(monobankJarIntents)
      .values({
        intentId: intent.intentId,
        kind: intent.kind,
        jarId: intent.jarId,
        baselineKopecks: Math.round(intent.baselineKopecks),
        proseId: intent.proseId || null,
        productIdsJson: intent.productIds ? JSON.stringify(intent.productIds) : null,
        expectedAmountUah: intent.expectedAmountUah ?? null,
        expectedAmountKopecks: intent.expectedAmountKopecks ?? null,
        orderCode: intent.orderCode || null,
        buyerName: intent.buyerName || null,
        buyerEmail: intent.buyerEmail || null,
        guestUid: intent.guestUid || null,
        displayName: intent.displayName || null,
        photoUrl: intent.photoUrl || null,
        isAnonymous: intent.isAnonymous ? 1 : 0,
        ipHash: intent.ipHash,
        checkTokenHash: intent.checkTokenHash || null,
        status: intent.status,
        creditedAmountUah: intent.creditedAmountUah ?? null,
        donationId: intent.donationId || null,
        finalizedOrderCode: intent.finalizedOrderCode || null,
        createdAtMs: intent.createdAtMs,
        expiresAtMs: intent.expiresAtMs,
        updatedAtMs: nowMs,
      })
      .onConflictDoUpdate({
        target: monobankJarIntents.intentId,
        set: {
          kind: intent.kind,
          jarId: intent.jarId,
          baselineKopecks: Math.round(intent.baselineKopecks),
          proseId: intent.proseId || null,
          productIdsJson: intent.productIds ? JSON.stringify(intent.productIds) : null,
          expectedAmountUah: intent.expectedAmountUah ?? null,
          expectedAmountKopecks: intent.expectedAmountKopecks ?? null,
          orderCode: intent.orderCode || null,
          buyerName: intent.buyerName || null,
          buyerEmail: intent.buyerEmail || null,
          guestUid: intent.guestUid || null,
          displayName: intent.displayName || null,
          photoUrl: intent.photoUrl || null,
          isAnonymous: intent.isAnonymous ? 1 : 0,
          ipHash: intent.ipHash,
          checkTokenHash: intent.checkTokenHash || null,
          status: intent.status,
          creditedAmountUah: intent.creditedAmountUah ?? null,
          donationId: intent.donationId || null,
          finalizedOrderCode: intent.finalizedOrderCode || null,
          createdAtMs: intent.createdAtMs,
          expiresAtMs: intent.expiresAtMs,
          updatedAtMs: nowMs,
        },
      });
  } catch (error) {
    throw new Error('Database query failed while saving jar intent', { cause: error });
  }
}

export async function getMonobankJarIntentPostgres(
  intentId: string
): Promise<SqliteMonobankJarIntent | null> {
  try {
    const [row] = await pgDb
      .select()
      .from(monobankJarIntents)
      .where(eq(monobankJarIntents.intentId, intentId))
      .limit(1);
    return row ? mapPostgresJarIntentRow(row) : null;
  } catch (error) {
    throw new Error('Database query failed while loading jar intent', { cause: error });
  }
}

export async function listAllActivePendingJarIntentsPostgres(
  nowMs = Date.now()
): Promise<SqliteMonobankJarIntent[]> {
  try {
    const rows = await pgDb
      .select()
      .from(monobankJarIntents)
      .where(
        and(
          eq(monobankJarIntents.status, 'pending'),
          gt(monobankJarIntents.expiresAtMs, nowMs)
        )
      )
      .orderBy(desc(monobankJarIntents.createdAtMs));
    return rows.map(mapPostgresJarIntentRow);
  } catch (error) {
    throw new Error('Database query failed while listing active pending jar intents', {
      cause: error,
    });
  }
}

export async function listActivePendingPurchaseJarIntentsPostgres(
  jarId: string,
  nowMs = Date.now()
): Promise<SqliteMonobankJarIntent[]> {
  try {
    const rows = await pgDb
      .select()
      .from(monobankJarIntents)
      .where(
        and(
          eq(monobankJarIntents.jarId, jarId),
          inArray(monobankJarIntents.kind, ['prose', 'store']),
          eq(monobankJarIntents.status, 'pending'),
          gt(monobankJarIntents.expiresAtMs, nowMs)
        )
      )
      .orderBy(desc(monobankJarIntents.createdAtMs));
    return rows.map(mapPostgresJarIntentRow);
  } catch (error) {
    throw new Error('Database query failed while listing pending purchase intents', {
      cause: error,
    });
  }
}

export async function listActivePendingDonationJarIntentsPostgres(
  jarId: string,
  nowMs = Date.now()
): Promise<SqliteMonobankJarIntent[]> {
  try {
    const rows = await pgDb
      .select()
      .from(monobankJarIntents)
      .where(
        and(
          eq(monobankJarIntents.jarId, jarId),
          eq(monobankJarIntents.kind, 'donation'),
          eq(monobankJarIntents.status, 'pending'),
          gt(monobankJarIntents.expiresAtMs, nowMs)
        )
      )
      .orderBy(desc(monobankJarIntents.createdAtMs));
    return rows.map(mapPostgresJarIntentRow);
  } catch (error) {
    throw new Error('Database query failed while listing pending donation intents', {
      cause: error,
    });
  }
}

export async function purgeExpiredMonobankJarIntentsPostgres(): Promise<void> {
  try {
    const nowMs = Date.now();
    const cutoff = nowMs - 24 * 60 * 60 * 1000;
    await pgDb
      .delete(monobankJarIntents)
      .where(
        and(
          lte(monobankJarIntents.expiresAtMs, nowMs),
          eq(monobankJarIntents.status, 'pending'),
          lt(monobankJarIntents.createdAtMs, cutoff)
        )
      );
  } catch (error) {
    throw new Error('Database query failed while purging expired jar intents', { cause: error });
  }
}

export async function getPostgresSecret(secretKey: string): Promise<string | null> {
  if (!secretKey) return null;
  try {
    const [row] = await pgDb
      .select({ secretValue: appSecrets.secretValue })
      .from(appSecrets)
      .where(eq(appSecrets.secretKey, secretKey))
      .limit(1);
    return typeof row?.secretValue === 'string' && row.secretValue.length > 0
      ? row.secretValue
      : null;
  } catch (error) {
    throw new Error('Database query failed while loading secret', { cause: error });
  }
}

export async function setPostgresSecret(secretKey: string, secretValue: string): Promise<void> {
  if (!secretKey || !secretValue) return;
  try {
    const nowMs = Date.now();
    await pgDb
      .insert(appSecrets)
      .values({ secretKey, secretValue, updatedAtMs: nowMs })
      .onConflictDoUpdate({
        target: appSecrets.secretKey,
        set: { secretValue, updatedAtMs: nowMs },
      });
  } catch (error) {
    throw new Error('Database query failed while saving secret', { cause: error });
  }
}

export async function anonymizeUserPaymentRecordsPostgres(
  targetUids: string[],
  emailNorm?: string
): Promise<void> {
  const cleanUids = Array.from(
    new Set(targetUids.map((u) => u.trim()).filter((u) => u.length > 0))
  );
  const cleanEmail = typeof emailNorm === 'string' ? emailNorm.trim().toLowerCase() : '';
  if (cleanUids.length === 0 && !cleanEmail) return;

  try {
    const nowMs = Date.now();
    await pgDb.transaction(async (tx) => {
      const invConds = [];
      if (cleanUids.length > 0) invConds.push(inArray(monobankInvoices.guestUid, cleanUids));
      if (cleanEmail) {
        invConds.push(sql`LOWER(TRIM(${monobankInvoices.buyerEmail})) = ${cleanEmail}`);
      }
      if (invConds.length > 0) {
        await tx
          .update(monobankInvoices)
          .set({
            guestUid: null,
            buyerName: 'Видалений акаунт',
            buyerEmail: '',
            shippingJson: null,
            updatedAtMs: nowMs,
          })
          .where(invConds.length > 1 ? or(...invConds) : invConds[0]);
      }

      const jarConds = [];
      if (cleanUids.length > 0) jarConds.push(inArray(monobankJarIntents.guestUid, cleanUids));
      if (cleanEmail) {
        jarConds.push(
          sql`LOWER(TRIM(COALESCE(${monobankJarIntents.buyerEmail}, ''))) = ${cleanEmail}`
        );
      }
      if (jarConds.length > 0) {
        await tx
          .update(monobankJarIntents)
          .set({
            guestUid: null,
            buyerName: 'Видалений акаунт',
            buyerEmail: null,
            displayName: 'Видалений користувач',
            photoUrl: null,
            isAnonymous: 1,
            updatedAtMs: nowMs,
          })
          .where(jarConds.length > 1 ? or(...jarConds) : jarConds[0]);
      }
    });
  } catch (error) {
    throw new Error('Database query failed while anonymizing payment records', { cause: error });
  }
}

export async function resetActivityTablesInPostgres(): Promise<void> {
  try {
    await pgDb.transaction(async (tx) => {
      await tx.delete(ordersRecords);
      await tx.delete(paymentSessions);
      await tx.delete(monobankInvoices);
      await tx.delete(monobankJarIntents);
      await tx.delete(rateLimits);
    });
    lastSavedOrderJsonByCode.clear();
  } catch (error) {
    throw new Error('Database query failed while resetting activity tables', { cause: error });
  }
}

function buildMediaAssetKey(folder: MediaAssetFolder, fileName: string): string {
  return `${folder}/${path.basename(fileName)}`;
}

export async function saveMediaAssetPostgres(
  folder: MediaAssetFolder,
  fileName: string,
  buffer: Buffer,
  mimeType: string,
  originalFileName?: string
): Promise<boolean> {
  const safeName = path.basename(fileName);
  if (!safeName || !buffer || buffer.byteLength === 0) return false;
  try {
    const assetKey = buildMediaAssetKey(folder, safeName);
    const nowMs = Date.now();
    await pgDb
      .insert(mediaAssets)
      .values({
        assetKey,
        folder,
        fileName: safeName,
        mimeType: mimeType || 'application/octet-stream',
        originalFileName: originalFileName || safeName,
        sizeBytes: buffer.byteLength,
        dataBase64: buffer.toString('base64'),
        updatedAtMs: nowMs,
      })
      .onConflictDoUpdate({
        target: mediaAssets.assetKey,
        set: {
          mimeType: mimeType || 'application/octet-stream',
          originalFileName: originalFileName || safeName,
          sizeBytes: buffer.byteLength,
          dataBase64: buffer.toString('base64'),
          updatedAtMs: nowMs,
        },
      });
    return true;
  } catch (error) {
    throw new Error('Database query failed while saving media asset', { cause: error });
  }
}

export async function loadMediaAssetPostgres(
  folder: MediaAssetFolder,
  fileName: string
): Promise<{ buffer: Buffer; mimeType: string; originalFileName?: string } | null> {
  const safeName = path.basename(fileName);
  if (!safeName) return null;
  try {
    const assetKey = buildMediaAssetKey(folder, safeName);
    const [row] = await pgDb
      .select({
        dataBase64: mediaAssets.dataBase64,
        mimeType: mediaAssets.mimeType,
        originalFileName: mediaAssets.originalFileName,
      })
      .from(mediaAssets)
      .where(eq(mediaAssets.assetKey, assetKey))
      .limit(1);
    if (!row?.dataBase64) return null;
    return {
      buffer: Buffer.from(row.dataBase64, 'base64'),
      mimeType: row.mimeType || 'application/octet-stream',
      originalFileName: row.originalFileName || undefined,
    };
  } catch (error) {
    throw new Error('Database query failed while loading media asset', { cause: error });
  }
}

export async function hasMediaAssetPostgres(
  folder: MediaAssetFolder,
  fileName: string
): Promise<boolean> {
  const safeName = path.basename(fileName);
  if (!safeName) return false;
  try {
    const assetKey = buildMediaAssetKey(folder, safeName);
    const [row] = await pgDb
      .select({ assetKey: mediaAssets.assetKey })
      .from(mediaAssets)
      .where(eq(mediaAssets.assetKey, assetKey))
      .limit(1);
    return Boolean(row);
  } catch (error) {
    throw new Error('Database query failed while checking media asset', { cause: error });
  }
}

export async function deleteMediaAssetPostgres(
  folder: MediaAssetFolder,
  fileName: string
): Promise<boolean> {
  const safeName = path.basename(fileName);
  if (!safeName) return false;
  try {
    const assetKey = buildMediaAssetKey(folder, safeName);
    await pgDb.delete(mediaAssets).where(eq(mediaAssets.assetKey, assetKey));
    return true;
  } catch (error) {
    throw new Error('Database query failed while deleting media asset', { cause: error });
  }
}

export async function listMediaAssetNamesPostgres(folder: MediaAssetFolder): Promise<string[]> {
  try {
    const rows = await pgDb
      .select({ fileName: mediaAssets.fileName })
      .from(mediaAssets)
      .where(eq(mediaAssets.folder, folder));
    return rows.map((r) => r.fileName).filter(Boolean);
  } catch (error) {
    throw new Error('Database query failed while listing media assets', { cause: error });
  }
}

export async function restoreMediaFileFromPostgres(
  folder: MediaAssetFolder,
  fileName: string,
  targetDir: string
): Promise<boolean> {
  const safeName = path.basename(fileName);
  if (!safeName) return false;
  const asset = await loadMediaAssetPostgres(folder, safeName);
  if (!asset) return false;
  try {
    await fs.promises.mkdir(targetDir, { recursive: true });
    await fs.promises.writeFile(path.join(targetDir, safeName), asset.buffer);
    return true;
  } catch {
    return false;
  }
}

export async function checkRateLimitPostgres(
  bucketKey: string,
  maxRequests: number,
  windowMs: number
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const now = Date.now();
  try {
    return await pgDb.transaction(async (tx) => {
      const [row] = await tx
        .select({ timestampsJson: rateLimits.timestampsJson })
        .from(rateLimits)
        .where(eq(rateLimits.bucketKey, bucketKey))
        .limit(1);

      let timestamps: number[] = [];
      if (row?.timestampsJson) {
        try {
          const parsed = JSON.parse(row.timestampsJson);
          if (Array.isArray(parsed)) {
            timestamps = parsed.filter(
              (ts): ts is number => typeof ts === 'number' && Number.isFinite(ts) && ts > now - windowMs
            );
          }
        } catch {
          timestamps = [];
        }
      }

      if (timestamps.length >= maxRequests) {
        const oldest = timestamps[0] ?? now;
        const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
        return { allowed: false, retryAfterSec };
      }

      timestamps.push(now);
      await tx
        .insert(rateLimits)
        .values({
          bucketKey,
          count: timestamps.length,
          resetAtMs: now + windowMs,
          timestampsJson: JSON.stringify(timestamps),
          updatedAtMs: now,
        })
        .onConflictDoUpdate({
          target: rateLimits.bucketKey,
          set: {
            count: timestamps.length,
            resetAtMs: now + windowMs,
            timestampsJson: JSON.stringify(timestamps),
            updatedAtMs: now,
          },
        });

      return { allowed: true, retryAfterSec: 0 };
    });
  } catch {
    return { allowed: true, retryAfterSec: 0 };
  }
}

export async function getRateLimitInfoPostgres(
  fullKey: string
): Promise<{ totalHits: number; resetTime: Date } | undefined> {
  try {
    const now = Date.now();
    const [row] = await pgDb
      .select({ count: rateLimits.count, resetAtMs: rateLimits.resetAtMs })
      .from(rateLimits)
      .where(eq(rateLimits.bucketKey, fullKey))
      .limit(1);
    if (!row || row.resetAtMs <= now) {
      if (row) {
        await pgDb.delete(rateLimits).where(eq(rateLimits.bucketKey, fullKey));
      }
      return undefined;
    }
    return {
      totalHits: row.count,
      resetTime: new Date(row.resetAtMs),
    };
  } catch {
    return undefined;
  }
}

export async function incrementRateLimitPostgres(
  fullKey: string,
  windowMs: number
): Promise<{ totalHits: number; resetTime: Date }> {
  const now = Date.now();
  try {
    return await pgDb.transaction(async (tx) => {
      const [row] = await tx
        .select({
          count: rateLimits.count,
          resetAtMs: rateLimits.resetAtMs,
          timestampsJson: rateLimits.timestampsJson,
        })
        .from(rateLimits)
        .where(eq(rateLimits.bucketKey, fullKey))
        .limit(1);

      let count = 1;
      let resetAtMs = now + windowMs;
      if (row && row.resetAtMs > now) {
        count = row.count + 1;
        resetAtMs = row.resetAtMs;
      }

      await tx
        .insert(rateLimits)
        .values({
          bucketKey: fullKey,
          count,
          resetAtMs,
          timestampsJson: row?.timestampsJson || '[]',
          updatedAtMs: now,
        })
        .onConflictDoUpdate({
          target: rateLimits.bucketKey,
          set: {
            count,
            resetAtMs,
            timestampsJson: row?.timestampsJson || '[]',
            updatedAtMs: now,
          },
        });

      return {
        totalHits: count,
        resetTime: new Date(resetAtMs),
      };
    });
  } catch {
    return {
      totalHits: 1,
      resetTime: new Date(now + windowMs),
    };
  }
}

export async function decrementRateLimitPostgres(fullKey: string): Promise<void> {
  try {
    const [row] = await pgDb
      .select({ count: rateLimits.count })
      .from(rateLimits)
      .where(eq(rateLimits.bucketKey, fullKey))
      .limit(1);
    if (!row) return;
    await pgDb
      .update(rateLimits)
      .set({ count: Math.max(0, row.count - 1), updatedAtMs: Date.now() })
      .where(eq(rateLimits.bucketKey, fullKey));
  } catch {
    // Non-fatal
  }
}

export async function resetRateLimitKeyPostgres(fullKey: string): Promise<void> {
  try {
    await pgDb.delete(rateLimits).where(eq(rateLimits.bucketKey, fullKey));
  } catch {
    // Non-fatal
  }
}

export async function resetRateLimitsByPrefixPostgres(prefix: string): Promise<void> {
  try {
    await pgDb.delete(rateLimits).where(like(rateLimits.bucketKey, `${prefix}:%`));
  } catch {
    // Non-fatal
  }
}
