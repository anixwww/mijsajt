import {
  bigint,
  doublePrecision,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  photoUrl: text('photo_url'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const dbSlices = pgTable('db_slices', {
  sliceKey: text('slice_key').primaryKey(),
  payloadJson: text('payload_json').notNull(),
  contentHash: text('content_hash').notNull(),
  updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
});

export const ordersRecords = pgTable(
  'orders_records',
  {
    orderCode: text('order_code').primaryKey(),
    guestUid: text('guest_uid'),
    buyerEmailHash: text('buyer_email_hash'),
    paymentStatus: text('payment_status'),
    transactionId: text('transaction_id'),
    payloadJson: text('payload_json').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('idx_orders_guest_uid').on(table.guestUid),
    index('idx_orders_email_hash').on(table.buyerEmailHash),
    index('idx_orders_tx_id').on(table.transactionId),
  ]
);

export const paymentSessions = pgTable('payment_sessions', {
  sessionId: text('session_id').primaryKey(),
  nonce: text('nonce').notNull(),
  privateKeyEnc: text('private_key_enc').notNull(),
  kind: text('kind').notNull(),
  expectedItemIdsJson: text('expected_item_ids_json').notNull(),
  expectedAmountUah: doublePrecision('expected_amount_uah').notNull(),
  authorizedDiscountUid: text('authorized_discount_uid'),
  telegramDiscountTgId: bigint('telegram_discount_tg_id', { mode: 'number' }),
  expiresAtMs: bigint('expires_at_ms', { mode: 'number' }).notNull(),
  consumed: integer('consumed').default(0).notNull(),
  createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
});

export const monobankInvoices = pgTable(
  'monobank_invoices',
  {
    invoiceId: text('invoice_id').primaryKey(),
    kind: text('kind').notNull(),
    orderCode: text('order_code').notNull(),
    proseId: text('prose_id'),
    productIdsJson: text('product_ids_json'),
    amountUah: doublePrecision('amount_uah').notNull(),
    buyerName: text('buyer_name').notNull(),
    buyerEmail: text('buyer_email').notNull(),
    shippingJson: text('shipping_json'),
    guestUid: text('guest_uid'),
    status: text('status').notNull(),
    failureReason: text('failure_reason'),
    finalizedOrderCode: text('finalized_order_code'),
    createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
    expiresAtMs: bigint('expires_at_ms', { mode: 'number' }).notNull(),
    updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [index('idx_mono_order_code').on(table.orderCode)]
);

export const rateLimits = pgTable('rate_limits', {
  bucketKey: text('bucket_key').primaryKey(),
  count: integer('count').default(0).notNull(),
  resetAtMs: bigint('reset_at_ms', { mode: 'number' }).default(0).notNull(),
  timestampsJson: text('timestamps_json').default('[]').notNull(),
  updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
});

export const monobankJarIntents = pgTable('monobank_jar_intents', {
  intentId: text('intent_id').primaryKey(),
  kind: text('kind').notNull(),
  jarId: text('jar_id').notNull(),
  baselineKopecks: bigint('baseline_kopecks', { mode: 'number' }).notNull(),
  proseId: text('prose_id'),
  productIdsJson: text('product_ids_json'),
  expectedAmountUah: doublePrecision('expected_amount_uah'),
  expectedAmountKopecks: bigint('expected_amount_kopecks', { mode: 'number' }),
  orderCode: text('order_code'),
  buyerName: text('buyer_name'),
  buyerEmail: text('buyer_email'),
  guestUid: text('guest_uid'),
  displayName: text('display_name'),
  photoUrl: text('photo_url'),
  isAnonymous: integer('is_anonymous').default(0).notNull(),
  ipHash: text('ip_hash').notNull(),
  checkTokenHash: text('check_token_hash'),
  status: text('status').notNull(),
  creditedAmountUah: doublePrecision('credited_amount_uah'),
  donationId: text('donation_id'),
  finalizedOrderCode: text('finalized_order_code'),
  createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
  expiresAtMs: bigint('expires_at_ms', { mode: 'number' }).notNull(),
  updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
});

export const appSecrets = pgTable('app_secrets', {
  secretKey: text('secret_key').primaryKey(),
  secretValue: text('secret_value').notNull(),
  updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
});

export const mediaAssets = pgTable(
  'media_assets',
  {
    assetKey: text('asset_key').primaryKey(),
    folder: text('folder').notNull(),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    originalFileName: text('original_file_name'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    dataBase64: text('data_base64').notNull(),
    updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [index('idx_media_folder').on(table.folder)]
);
