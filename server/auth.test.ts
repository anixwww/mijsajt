import crypto from 'crypto';
import test from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import express from 'express';
import {
  getAdminEmails,
  hashGuestPin,
  isAdminEmailAddress,
  issueGuestSessionToken,
  isVerifiedAdminClaims,
  registerAuthRoutes,
} from './auth.ts';
import { ensureDatabase, saveDatabase } from './db.ts';
import { getSqliteDb, loadSiteDatabaseFromSqlite } from './sqliteStore.ts';
import type { GuestAccountRecord } from './seedData.ts';

test('Authentication role validation and admin emails from environment', () => {
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = 'admin@example.com, superadmin@example.com';

  try {
    const emails = getAdminEmails();
    assert.strictEqual(emails.has('admin@example.com'), true);
    assert.strictEqual(emails.has('superadmin@example.com'), true);
    assert.strictEqual(emails.has('andriidankiv.writer@gmail.com'), true);
    assert.strictEqual(emails.has('andrijdankiv5@gmail.com'), true);
    assert.strictEqual(emails.has('attacker@example.com'), false);

    assert.strictEqual(isAdminEmailAddress('admin@example.com'), true);
    assert.strictEqual(isAdminEmailAddress('AndriiDankiv.Writer@gmail.com'), true);
    assert.strictEqual(isAdminEmailAddress('ATTACKER@example.com'), false);

    // Test custom claims
    const claimsAdmin = {
      uid: '123',
      email: 'admin@example.com',
      emailVerified: true,
      name: 'Admin',
      picture: null,
    };
    assert.strictEqual(isVerifiedAdminClaims(claimsAdmin), true);

    const claimsWriterAdmin = {
      uid: '124',
      email: 'andriidankiv.writer@gmail.com',
      emailVerified: true,
      name: 'Andrii Dankiv',
      picture: null,
    };
    assert.strictEqual(isVerifiedAdminClaims(claimsWriterAdmin), true);

    const claimsCustomRole = {
      uid: '456',
      email: 'random@example.com',
      emailVerified: true,
      name: 'Custom',
      picture: null,
      role: 'admin',
    };
    assert.strictEqual(isVerifiedAdminClaims(claimsCustomRole), true);

    const claimsUnauthorized = {
      uid: '789',
      email: 'attacker@example.com',
      emailVerified: true,
      name: 'Attacker',
      picture: null,
    };
    assert.strictEqual(isVerifiedAdminClaims(claimsUnauthorized), false);
  } finally {
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
  }
});

test('Guest PIN login rejects legacy 4-digit PIN and rejects old 6-digit PIN after PIN change', async () => {
  const db = ensureDatabase();
  const uid = `guest_pin_test_${Date.now()}`;
  const email = `${uid}@example.com`;
  const { pinHash, pinSalt } = hashGuestPin('654321');
  const testAccount: GuestAccountRecord = {
    uid,
    displayName: 'PIN Test Reader',
    email,
    likedPoemIds: [],
    totalTimeSeconds: 0,
    lastSeenAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    pinHash,
    pinSalt,
  };
  db.guestAccounts.push(testAccount);
  const initialToken = issueGuestSessionToken(testAccount, 'google');

  const app = express();
  app.use(express.json());
  registerAuthRoutes(app, {
    createBadgeLookup: () => ({ get: () => undefined }),
    getBroadcastGlobalChatRefresh: () => null,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const originHeaders = {
      'Content-Type': 'application/json',
      Origin: baseUrl,
    };

    // 1. Legacy 4-digit PIN is rejected with 400
    const legacyRes = await fetch(`${baseUrl}/api/guest/pin-login`, {
      method: 'POST',
      headers: originHeaders,
      body: JSON.stringify({ email, pin: '1234' }),
    });
    assert.strictEqual(legacyRes.status, 400);

    // 2. Active 6-digit PIN succeeds
    const validRes = await fetch(`${baseUrl}/api/guest/pin-login`, {
      method: 'POST',
      headers: originHeaders,
      body: JSON.stringify({ email, pin: '654321' }),
    });
    assert.strictEqual(validRes.status, 200);
    const validJson = (await validRes.json()) as { sessionToken?: string };
    assert.ok(validJson.sessionToken);

    // 3. Rotate PIN from 654321 -> 789012
    const rotateRes = await fetch(`${baseUrl}/api/guest/pin/set`, {
      method: 'POST',
      headers: {
        ...originHeaders,
        Authorization: `Bearer ${initialToken}`,
      },
      body: JSON.stringify({ currentPin: '654321', pin: '789012' }),
    });
    assert.strictEqual(rotateRes.status, 200);

    // 4. Old PIN (654321) must be rejected with 401
    const oldPinRes = await fetch(`${baseUrl}/api/guest/pin-login`, {
      method: 'POST',
      headers: originHeaders,
      body: JSON.stringify({ email, pin: '654321' }),
    });
    assert.strictEqual(oldPinRes.status, 401);

    // 5. New PIN (789012) succeeds
    const newPinRes = await fetch(`${baseUrl}/api/guest/pin-login`, {
      method: 'POST',
      headers: originHeaders,
      body: JSON.stringify({ email, pin: '789012' }),
    });
    assert.strictEqual(newPinRes.status, 200);
  } finally {
    db.guestAccounts = db.guestAccounts.filter((acc) => acc.uid !== uid);
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 0, slices: ['community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Returning device session restores transparently from HttpOnly cookie and clears on explicit logout', async () => {
  const db = ensureDatabase();
  const uid = `guest_cookie_test_${Date.now()}`;
  const googleUid = `fb_cookie_${Date.now()}`;
  const email = `${uid}@example.com`;
  const testAccount: GuestAccountRecord = {
    uid,
    googleUid,
    displayName: 'Returning Reader',
    email,
    likedPoemIds: [],
    totalTimeSeconds: 120,
    lastSeenAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };
  db.guestAccounts.push(testAccount);
  const signedToken = issueGuestSessionToken(testAccount, 'google');

  const app = express();
  app.use(express.json());
  registerAuthRoutes(app, {
    createBadgeLookup: () => ({ get: () => undefined }),
    getBroadcastGlobalChatRefresh: () => null,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Valid HttpOnly cookie restores user without re-auth
    const restoreRes = await fetch(`${baseUrl}/api/guest/session`, {
      method: 'GET',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: `dankiv_guest_session=${encodeURIComponent(signedToken)}`,
      },
    });
    assert.strictEqual(restoreRes.status, 200);
    const restoreJson = (await restoreRes.json()) as {
      authenticated?: boolean;
      user?: { uid?: string; email?: string; displayName?: string };
    };
    assert.strictEqual(restoreJson.authenticated, true);
    assert.strictEqual(restoreJson.user?.uid, uid);
    assert.strictEqual(restoreJson.user?.email, email);
    assert.ok(restoreRes.headers.get('set-cookie')?.includes('dankiv_guest_session='));

    // 2. Tampered cookie is rejected and does not authenticate
    const tamperedRes = await fetch(`${baseUrl}/api/guest/session`, {
      method: 'GET',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: `dankiv_guest_session=${encodeURIComponent(signedToken + 'tamper')}`,
      },
    });
    assert.strictEqual(tamperedRes.status, 200);
    const tamperedJson = (await tamperedRes.json()) as { authenticated?: boolean; user?: unknown };
    assert.strictEqual(tamperedJson.authenticated, false);
    assert.strictEqual(tamperedJson.user, null);

    // 3. Explicit logout clears the cookie
    const logoutRes = await fetch(`${baseUrl}/api/guest/logout`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    assert.strictEqual(logoutRes.status, 200);
    assert.ok(logoutRes.headers.get('set-cookie')?.includes('Max-Age=0'));
  } finally {
    db.guestAccounts = db.guestAccounts.filter((acc) => acc.uid !== uid);
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 0, slices: ['community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Account-wide daily PIN failure limit (20 attempts across IPs) disables PIN while Google session still works', async () => {
  const db = ensureDatabase();
  const uid = `guest_daily_pin_${Date.now()}`;
  const googleUid = `fb_daily_pin_${Date.now()}`;
  const email = `${uid}@example.com`;
  const { pinHash, pinSalt } = hashGuestPin('654321');
  const testAccount: GuestAccountRecord = {
    uid,
    googleUid,
    displayName: 'Daily PIN Limit Reader',
    email,
    emailVerified: true,
    likedPoemIds: [],
    totalTimeSeconds: 0,
    lastSeenAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    pinHash,
    pinSalt,
  };
  db.guestAccounts.push(testAccount);
  const googleSessionToken = issueGuestSessionToken(testAccount, 'google', 'google');

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  registerAuthRoutes(app, {
    createBadgeLookup: () => ({ get: () => undefined }),
    getBroadcastGlobalChatRefresh: () => null,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // Send 19 wrong PIN attempts across 5 distinct IPs (4 per IP < 5 per-IP limit)
    for (let i = 0; i < 19; i++) {
      const ipOctet = Math.floor(i / 4) + 10;
      const res = await fetch(`${baseUrl}/api/guest/pin-login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          'X-Forwarded-For': `10.10.0.${ipOctet}`,
        },
        body: JSON.stringify({ email, pin: '000000' }),
      });
      assert.strictEqual(res.status, 401, `Attempt ${i + 1} should return 401`);
    }

    // 20th wrong attempt across all IPs triggers 24h account-wide PIN disable
    const lockRes = await fetch(`${baseUrl}/api/guest/pin-login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        'X-Forwarded-For': '10.10.0.14',
      },
      body: JSON.stringify({ email, pin: '000000' }),
    });
    assert.strictEqual(lockRes.status, 429);
    const lockJson = (await lockRes.json()) as {
      pinTemporarilyDisabled?: boolean;
      lockedUntil?: string;
    };
    assert.strictEqual(lockJson.pinTemporarilyDisabled, true);
    assert.ok(lockJson.lockedUntil);

    // Even valid PIN from a brand new IP is blocked while PIN is temporarily disabled
    const blockedValidRes = await fetch(`${baseUrl}/api/guest/pin-login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        'X-Forwarded-For': '10.10.0.99',
      },
      body: JSON.stringify({ email, pin: '654321' }),
    });
    assert.strictEqual(blockedValidRes.status, 429);
    const blockedValidJson = (await blockedValidRes.json()) as { pinTemporarilyDisabled?: boolean };
    assert.strictEqual(blockedValidJson.pinTemporarilyDisabled, true);

    // Google sign-in session remains fully functional while PIN is temporarily disabled
    const googleSessionRes = await fetch(`${baseUrl}/api/guest/session`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${googleSessionToken}`,
        'X-Requested-With': 'XMLHttpRequest',
        'X-Forwarded-For': '10.10.0.99',
      },
    });
    assert.strictEqual(googleSessionRes.status, 200);
    const googleSessionJson = (await googleSessionRes.json()) as {
      authenticated?: boolean;
      user?: { uid?: string };
    };
    assert.strictEqual(googleSessionJson.authenticated, true);
    assert.strictEqual(googleSessionJson.user?.uid, uid);
  } finally {
    db.guestAccounts = db.guestAccounts.filter((acc) => acc.uid !== uid);
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 0, slices: ['community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('DELETE /api/guest/account removes personal data and anonymizes orders, donations, and Monobank records', async () => {
  const db = ensureDatabase();
  const stamp = Date.now();
  const uid = `guest_delete_test_${stamp}`;
  const googleUid = `fb_delete_${stamp}`;
  const email = `${uid}@example.com`;
  const emailHash = crypto
    .createHash('sha256')
    .update(`dankiv-email-lookup-v1:${email}`)
    .digest('hex');
  const orderCode = `AD-DEL-${String(stamp).slice(-4)}`;
  const donationId = `don_del_${stamp}`;
  const feedbackId = `fbk_del_${stamp}`;
  const contactId = `cnt_del_${stamp}`;
  const chatId = `chat_del_${stamp}`;
  const invoiceId = `inv_del_${stamp}`;
  const intentId = `int_del_${stamp}`;

  const testAccount: GuestAccountRecord = {
    uid,
    googleUid,
    displayName: 'Приватний Користувач',
    email,
    emailVerified: true,
    photoUrl: 'https://example.com/private-avatar.jpg',
    likedPoemIds: ['poem_1'],
    totalTimeSeconds: 300,
    createdAt: new Date().toISOString(),
  };

  db.guestAccounts.push(testAccount);
  db.orders.unshift({
    orderCode,
    guestUid: uid,
    buyerName: 'Приватне Ім’я',
    buyerEmail: email,
    buyerNameMasked: 'П*** І***',
    buyerEmailMasked: 'g***@example.com',
    buyerEmailHash: emailHash,
    shipping: {
      recipientName: 'Приватне Ім’я',
      phone: '+380501234567',
      city: 'Львів',
      carrier: 'nova_poshta',
      addressOrBranch: 'Відділення №1',
    },
    encryptedPii: {
      alg: 'AES-256-GCM',
      iv: 'testiv',
      tag: 'testtag',
      ciphertext: 'secretciphertext',
    },
    createdAt: new Date().toISOString(),
    totalUah: 450,
    payment: {
      status: 'paid',
      providerLabel: 'monobank',
      method: 'monobank',
      transactionId: `tx_${stamp}`,
      paidAt: new Date().toISOString(),
      receiptSignature: 'sig_abc123',
    },
    items: [
      {
        productId: 'book-1',
        orderCode,
        title: 'Тестова книга',
        type: 'paper_book',
        purchasedAt: new Date().toISOString(),
        shippingSummary: 'Львів · Нова Пошта №1',
        paymentTransactionId: `tx_${stamp}`,
      },
    ],
  });

  db.donations.unshift({
    id: donationId,
    guestUid: uid,
    displayName: 'Приватний Користувач',
    photoUrl: 'https://example.com/private-avatar.jpg',
    amountUah: 200,
    donatedAt: new Date().toISOString(),
    monobankTxId: `mono_tx_${stamp}`,
  });

  db.feedback.unshift({
    id: feedbackId,
    guestUid: uid,
    displayName: 'Приватний Користувач',
    contact: '@private_tg',
    message: 'Особисте повідомлення',
    createdAt: new Date().toISOString(),
  });

  db.contactMessages.unshift({
    id: contactId,
    name: 'Приватне Ім’я',
    contact: email,
    message: 'Конфіденційний лист',
    createdAt: new Date().toISOString(),
    read: false,
  });

  db.chatMessages.push({
    id: chatId,
    authorUid: uid,
    authorName: 'Приватний Користувач',
    authorPhotoUrl: 'https://example.com/private-avatar.jpg',
    text: 'Повідомлення у чаті',
    createdAt: new Date().toISOString(),
  });

  const sqlite = getSqliteDb();
  const nowMs = Date.now();
  sqlite
    .prepare(
      `INSERT INTO monobank_invoices (
        invoice_id, kind, order_code, amount_uah, buyer_name, buyer_email, shipping_json, guest_uid, status, finalized_order_code, created_at_ms, expires_at_ms, updated_at_ms
      ) VALUES (?, 'store', ?, 450, 'Приватне Ім’я', ?, '{"city":"Львів"}', ?, 'success', ?, ?, ?, ?)`
    )
    .run(invoiceId, orderCode, email, uid, orderCode, nowMs, nowMs + 60_000, nowMs);

  sqlite
    .prepare(
      `INSERT INTO monobank_jar_intents (
        intent_id, kind, jar_id, baseline_kopecks, order_code, buyer_name, buyer_email, guest_uid, display_name, photo_url, ip_hash, status, credited_amount_uah, finalized_order_code, created_at_ms, expires_at_ms, updated_at_ms
      ) VALUES (?, 'store', 'jar_1', 1000, ?, 'Приватне Ім’я', ?, ?, 'Приватний Користувач', 'https://example.com/p.jpg', 'iphash', 'paid', 450, ?, ?, ?, ?)`
    )
    .run(intentId, orderCode, email, uid, orderCode, nowMs, nowMs + 60_000, nowMs);

  saveDatabase(db, {
    bumpCatalogRevision: false,
    flushDelayMs: 0,
    slices: ['community'],
    ordersDirty: [orderCode],
  });

  const token = issueGuestSessionToken(testAccount, 'google', 'google');
  const app = express();
  app.use(express.json());
  registerAuthRoutes(app, {
    createBadgeLookup: () => ({ get: () => undefined }),
    getBroadcastGlobalChatRefresh: () => null,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Missing/wrong confirmation text is rejected with 400
    const badConfirmRes = await fetch(`${baseUrl}/api/guest/account`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ confirmText: 'delete' }),
    });
    assert.strictEqual(badConfirmRes.status, 400);

    // 2. Valid ВИДАЛИТИ confirmation deletes account and anonymizes payment history
    const delRes = await fetch(`${baseUrl}/api/guest/account`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ confirmText: 'ВИДАЛИТИ' }),
    });
    assert.strictEqual(delRes.status, 200);
    const delJson = (await delRes.json()) as {
      ok?: boolean;
      anonymizedOrdersCount?: number;
      anonymizedDonationsCount?: number;
    };
    assert.strictEqual(delJson.ok, true);
    assert.strictEqual(delJson.anonymizedOrdersCount, 1);
    assert.strictEqual(delJson.anonymizedDonationsCount, 1);
    assert.ok(delRes.headers.get('set-cookie')?.includes('Max-Age=0'));

    // Account profile & personal feedback/contact messages removed
    assert.strictEqual(db.guestAccounts.some((acc) => acc.uid === uid), false);
    assert.strictEqual(db.feedback.some((f) => f.id === feedbackId), false);
    assert.strictEqual(db.contactMessages.some((m) => m.id === contactId), false);

    // Chat message scrubbed without deleting thread structure
    const scrubbedChat = db.chatMessages.find((m) => m.id === chatId);
    assert.strictEqual(scrubbedChat?.authorName, 'Видалений користувач');
    assert.strictEqual(scrubbedChat?.authorPhotoUrl, undefined);

    // Financial order record preserved in anonymized form (in RAM & SQLite)
    const anonymizedOrder = db.orders.find((o) => o.orderCode === orderCode);
    assert.ok(anonymizedOrder, 'Order record must not be deleted');
    assert.strictEqual(anonymizedOrder.totalUah, 450);
    assert.strictEqual(anonymizedOrder.payment?.status, 'paid');
    assert.strictEqual(anonymizedOrder.payment?.transactionId, `tx_${stamp}`);
    assert.strictEqual(anonymizedOrder.buyerName, 'Видалений акаунт');
    assert.strictEqual(anonymizedOrder.buyerEmail, '');
    assert.strictEqual(anonymizedOrder.guestUid, undefined);
    assert.strictEqual(anonymizedOrder.buyerEmailHash, undefined);
    assert.strictEqual(anonymizedOrder.shipping, undefined);
    assert.strictEqual(anonymizedOrder.encryptedPii, undefined);
    assert.strictEqual(anonymizedOrder.items[0]?.shippingSummary, undefined);

    const reloadedFromSqlite = loadSiteDatabaseFromSqlite();
    const sqliteOrder = reloadedFromSqlite.orders.find((o) => o.orderCode === orderCode);
    assert.ok(sqliteOrder);
    assert.strictEqual(sqliteOrder.buyerName, 'Видалений акаунт');
    assert.strictEqual(sqliteOrder.guestUid, undefined);
    assert.strictEqual(sqliteOrder.encryptedPii, undefined);

    // Donation preserved financially & anonymized
    const anonDonation = db.donations.find((d) => d.id === donationId);
    assert.ok(anonDonation);
    assert.strictEqual(anonDonation.amountUah, 200);
    assert.strictEqual(anonDonation.displayName, 'Видалений користувач');
    assert.strictEqual(anonDonation.isAnonymous, true);
    assert.strictEqual(anonDonation.guestUid, undefined);
    assert.strictEqual(anonDonation.photoUrl, undefined);

    // Monobank SQLite tables anonymized
    const invRow = sqlite
      .prepare('SELECT buyer_name, buyer_email, shipping_json, guest_uid, amount_uah, finalized_order_code FROM monobank_invoices WHERE invoice_id = ?')
      .get(invoiceId) as Record<string, unknown>;
    assert.strictEqual(invRow.buyer_name, 'Видалений акаунт');
    assert.strictEqual(invRow.buyer_email, '');
    assert.strictEqual(invRow.shipping_json, null);
    assert.strictEqual(invRow.guest_uid, null);
    assert.strictEqual(invRow.amount_uah, 450);
    assert.strictEqual(invRow.finalized_order_code, orderCode);

    const intRow = sqlite
      .prepare('SELECT buyer_name, buyer_email, display_name, photo_url, guest_uid, is_anonymous, credited_amount_uah FROM monobank_jar_intents WHERE intent_id = ?')
      .get(intentId) as Record<string, unknown>;
    assert.strictEqual(intRow.buyer_name, 'Видалений акаунт');
    assert.strictEqual(intRow.buyer_email, null);
    assert.strictEqual(intRow.display_name, 'Видалений користувач');
    assert.strictEqual(intRow.photo_url, null);
    assert.strictEqual(intRow.guest_uid, null);
    assert.strictEqual(intRow.is_anonymous, 1);
    assert.strictEqual(intRow.credited_amount_uah, 450);

    // Deleted session token is rejected
    const sessionCheckRes = await fetch(`${baseUrl}/api/guest/session`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    assert.strictEqual(sessionCheckRes.status, 200);
    const sessionCheckJson = (await sessionCheckRes.json()) as { authenticated?: boolean };
    assert.strictEqual(sessionCheckJson.authenticated, false);
  } finally {
    db.guestAccounts = db.guestAccounts.filter((acc) => acc.uid !== uid);
    db.orders = db.orders.filter((o) => o.orderCode !== orderCode);
    db.donations = db.donations.filter((d) => d.id !== donationId);
    db.feedback = db.feedback.filter((f) => f.id !== feedbackId);
    db.contactMessages = db.contactMessages.filter((m) => m.id !== contactId);
    db.chatMessages = db.chatMessages.filter((m) => m.id !== chatId);
    sqlite.prepare('DELETE FROM orders_records WHERE order_code = ?').run(orderCode);
    sqlite.prepare('DELETE FROM monobank_invoices WHERE invoice_id = ?').run(invoiceId);
    sqlite.prepare('DELETE FROM monobank_jar_intents WHERE intent_id = ?').run(intentId);
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 0, slices: ['community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('POST /api/guest/seen-sections merges and persists seen items across /api/catalog/me', async () => {
  const { registerCatalogRoutes } = await import('./catalog.ts');
  const db = ensureDatabase();
  const uid = `guest_seen_${Date.now()}`;
  const testAccount: GuestAccountRecord = {
    uid,
    displayName: 'Читач',
    email: `seen_${Date.now()}@example.com`,
    likedPoemIds: [],
    createdAt: new Date().toISOString(),
  };
  db.guestAccounts.push(testAccount);

  const app = express();
  app.use(express.json());
  registerAuthRoutes(app, {
    createBadgeLookup: () => new Map(),
    getBroadcastGlobalChatRefresh: () => null,
  });
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const token = issueGuestSessionToken(testAccount, 'google');

    const res1 = await fetch(`${baseUrl}/api/guest/seen-sections`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        section: 'poetry',
        itemIds: ['poem-1', 'poem-2'],
      }),
    });
    assert.strictEqual(res1.status, 200);
    const json1 = (await res1.json()) as {
      ok: boolean;
      seenSectionItems: Record<string, string[]>;
    };
    assert.strictEqual(json1.ok, true);
    assert.deepStrictEqual(json1.seenSectionItems.poetry, ['poem-1', 'poem-2']);

    const res2 = await fetch(`${baseUrl}/api/guest/seen-sections`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        seen: {
          poetry: ['poem-2', 'poem-3'],
          store: ['prod-1'],
        },
      }),
    });
    assert.strictEqual(res2.status, 200);
    const json2 = (await res2.json()) as {
      ok: boolean;
      seenSectionItems: Record<string, string[]>;
    };
    assert.deepStrictEqual(json2.seenSectionItems.poetry, ['poem-1', 'poem-2', 'poem-3']);
    assert.deepStrictEqual(json2.seenSectionItems.store, ['prod-1']);

    const meRes = await fetch(`${baseUrl}/api/catalog/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.strictEqual(meRes.status, 200);
    const meJson = (await meRes.json()) as {
      seenSectionItems?: Record<string, string[]>;
    };
    assert.deepStrictEqual(meJson.seenSectionItems?.poetry, ['poem-1', 'poem-2', 'poem-3']);
    assert.deepStrictEqual(meJson.seenSectionItems?.store, ['prod-1']);
  } finally {
    db.guestAccounts = db.guestAccounts.filter((acc) => acc.uid !== uid);
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 0, slices: ['community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

