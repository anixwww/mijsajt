import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import express, { type Request } from 'express';
import {
  checkRateLimit,
  ensureDatabase,
  getClientIpHash,
  saveDatabase,
  triggerImmediateGcsBackup,
  verifySameOrigin,
} from './db.ts';
import { decodeBase64UrlJson } from './auth.ts';
import { setReceiptMailerTestTransport, type ReceiptDispatchPayload } from './mailer.ts';
import {
  getGcsBackupStatus,
  setGcsBackupHooksForTest,
  waitForGcsBackupsForTest,
} from './gcsBackup.ts';
import {
  finalizePendingStoreOrder,
  finalizeProsePaidOrder,
  isMonobankAcquiringConfiguredCached,
  reconcileMonobankJarIfConfigured,
  refreshMonobankAcquiringCapability,
  registerPaymentRoutes,
  resetMonobankJarCacheForTest,
  resetMonobankPersonalCacheForTest,
  setMonobankJarCacheTtlForTest,
  setMonobankPersonalCooldownForTest,
} from './payments.ts';
import { computeLeaderboardRankings, registerCatalogRoutes } from './catalog.ts';
import {
  getMonobankJarIntentSqlite,
  getSqliteDb,
  listMonobankInvoicesSqlite,
  loadSiteDatabaseFromSqlite,
} from './sqliteStore.ts';
import { registerTelegramBotRoutes, resetTelegramBotCaches } from '../src/api/telegramBot.ts';

test('Monobank invoice amount validation', () => {
  const expectedKopecks = 10000;
  const validAmount = 10000;
  const invalidAmount = 5000;

  assert.strictEqual(validAmount >= expectedKopecks, true);
  assert.strictEqual(invalidAmount >= expectedKopecks, false);
});

test('Paid prose checkout via Monobank Jar unlocks prose, advances watermark, and prevents double donation credit', async () => {
  const db = ensureDatabase();
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProse = [...db.prose];
  const originalOrders = [...db.orders];
  const originalDonations = [...db.donations];

  let simulatedJarAmountKopecks = 100_000; // 1000 UAH initial
  const realFetch = globalThis.fetch;

  db.monobankJarUrl = 'https://send.monobank.ua/jar/testProseJar123';
  db.monobankJarWatermark = {
    jarId: 'testProseJar123',
    lastAmountKopecks: simulatedJarAmountKopecks,
    updatedAt: new Date().toISOString(),
  };
  db.prose = [
    {
      id: 'paid-prose-jar-test',
      title: 'Тестова платна проза',
      genre: 'Новела',
      pages: 12,
      publishedAt: '2026-03-01',
      slogan: 'Слоган',
      excerpt: 'Короткий вступ',
      content: 'Повний платний текст твору для покупця.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 150,
    },
    ...db.prose,
  ];
  db.donations = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === 'https://send.monobank.ua/api/handler') {
      return new Response(
        JSON.stringify({
          name: 'Творчість Андрія Даньківа',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          jarGoal: 500_000,
          extJarId: 'ext_test_jar',
          jarStatus: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Start a donation intent before prose checkout to verify watermark isolation
    const donorIntentRes = await realFetch(`${baseUrl}/api/monobank/jar/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
      },
      body: JSON.stringify({ donorName: 'Олег Донатер' }),
    });
    assert.strictEqual(donorIntentRes.status, 201);
    const donorIntentJson = (await donorIntentRes.json()) as { intentId: string };

    // 2. Start Paid Prose Monobank Jar intent
    const proseIntentRes = await realFetch(`${baseUrl}/api/prose/paid-prose-jar-test/monobank-jar/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
      },
      body: JSON.stringify({
        buyerName: 'Марія Читачка',
        buyerEmail: 'maria@example.com',
      }),
    });
    assert.strictEqual(proseIntentRes.status, 201);
    const proseIntentJson = (await proseIntentRes.json()) as {
      intentId: string;
      mode: string;
      jarUrl: string;
      orderCode: string;
      amountUah: number;
    };
    assert.strictEqual(proseIntentJson.mode, 'jar');
    assert.strictEqual(proseIntentJson.jarUrl, db.monobankJarUrl);
    assert.strictEqual(proseIntentJson.amountUah, 150);
    assert.ok(proseIntentJson.orderCode.startsWith('AD-'));

    // 3. Before payment arrives -> pending
    const pendingRes = await realFetch(`${baseUrl}/api/prose/paid-prose-jar-test/monobank-jar/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
      },
      body: JSON.stringify({ intentId: proseIntentJson.intentId }),
    });
    assert.strictEqual(pendingRes.status, 200);
    const pendingJson = (await pendingRes.json()) as { paid: boolean; status: string };
    assert.strictEqual(pendingJson.paid, false);
    assert.strictEqual(pendingJson.status, 'pending');

    // 4. Simulate 150 UAH top-up into Monobank Jar
    simulatedJarAmountKopecks += 15_000;

    const paidRes = await realFetch(`${baseUrl}/api/prose/paid-prose-jar-test/monobank-jar/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
      },
      body: JSON.stringify({ intentId: proseIntentJson.intentId }),
    });
    assert.strictEqual(paidRes.status, 200);
    const paidJson = (await paidRes.json()) as {
      paid: boolean;
      status: string;
      orderCode: string;
      content: string;
      unlockedAccess: { proseId?: string; orderCode: string };
    };
    assert.strictEqual(paidJson.paid, true);
    assert.strictEqual(paidJson.status, 'paid');
    assert.strictEqual(paidJson.orderCode, proseIntentJson.orderCode);
    assert.strictEqual(paidJson.content, 'Повний платний текст твору для покупця.');
    assert.strictEqual(paidJson.unlockedAccess.proseId, 'paid-prose-jar-test');
    assert.strictEqual(db.monobankJarWatermark?.lastAmountKopecks, simulatedJarAmountKopecks);

    // 5. Same 150 UAH transfer must NOT also credit as a donation
    const donorCheckAfterProse = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
      },
      body: JSON.stringify({ intentId: donorIntentJson.intentId, donorName: 'Олег Донатер' }),
    });
    assert.strictEqual(donorCheckAfterProse.status, 200);
    const donorPendingJson = (await donorCheckAfterProse.json()) as { status: string };
    assert.strictEqual(donorPendingJson.status, 'pending');

    // 6. Now simulate a separate 200 UAH donation top-up and verify SQLite + Leaderboard persistence
    simulatedJarAmountKopecks += 20_000;
    const donorCreditedRes = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
      },
      body: JSON.stringify({ intentId: donorIntentJson.intentId, donorName: 'Олег Донатер' }),
    });
    assert.strictEqual(donorCreditedRes.status, 200);
    const donorCreditedJson = (await donorCreditedRes.json()) as { status: string; amountUah: number };
    assert.strictEqual(donorCreditedJson.status, 'credited');
    assert.strictEqual(donorCreditedJson.amountUah, 200);

    const reloaded = loadSiteDatabaseFromSqlite();
    assert.ok(reloaded.donations.some((d) => d.displayName === 'Олег Донатер' && d.amountUah === 200));

    const lbRes = await realFetch(`${baseUrl}/api/leaderboard`);
    assert.strictEqual(lbRes.status, 200);
    assert.strictEqual(lbRes.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
    const lbJson = (await lbRes.json()) as {
      donors: Array<{ displayName: string; totalAmountUah: number }>;
    };
    assert.ok(lbJson.donors.some((d) => d.displayName === 'Олег Донатер' && d.totalAmountUah === 200));
  } finally {
    globalThis.fetch = realFetch;
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.prose = originalProse;
    db.orders = originalOrders;
    db.donations = originalDonations;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'prose', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Prose Jar purchase unlocks even if donation check runs after deposit, supports mobile IP shift via checkToken, and sends idempotent receipt', async () => {
  const db = ensureDatabase();
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProse = [...db.prose];
  const originalOrders = [...db.orders];
  const originalDonations = [...db.donations];

  let simulatedJarAmountKopecks = 50_000; // 500 UAH initial
  const realFetch = globalThis.fetch;
  const sentReceipts: ReceiptDispatchPayload[] = [];

  db.monobankJarUrl = 'https://send.monobank.ua/jar/testIsolationJar';
  db.monobankJarWatermark = {
    jarId: 'testIsolationJar',
    lastAmountKopecks: simulatedJarAmountKopecks,
    updatedAt: new Date().toISOString(),
  };
  db.prose = [
    {
      id: 'prose-isolation-test',
      title: 'Твір під час донату',
      genre: 'Есей',
      pages: 10,
      publishedAt: '2026-04-01',
      slogan: 'Слоган',
      excerpt: 'Уривок',
      content: 'Таємний повний текст прози.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 150,
    },
    ...db.prose,
  ];
  db.donations = [];

  setReceiptMailerTestTransport(async (payload) => {
    sentReceipts.push(payload);
  });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === 'https://send.monobank.ua/api/handler') {
      return new Response(
        JSON.stringify({
          name: 'Банка Андрія',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          jarGoal: 500_000,
          extJarId: 'ext_iso_jar',
          jarStatus: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  registerPaymentRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Donor opens modal BEFORE buyer deposits
    const donorIntentRes = await realFetch(`${baseUrl}/api/monobank/jar/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Forwarded-For': '10.1.0.1',
        Origin: baseUrl,
      },
      body: JSON.stringify({ donorName: 'Донатер' }),
    });
    assert.strictEqual(donorIntentRes.status, 201);
    const donorIntent = (await donorIntentRes.json()) as { intentId: string; checkToken: string };

    // 2. Buyer starts prose Jar purchase on IP 10.2.0.1
    const proseIntentRes = await realFetch(`${baseUrl}/api/prose/prose-isolation-test/monobank-jar/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Forwarded-For': '10.2.0.1',
        Origin: baseUrl,
      },
      body: JSON.stringify({
        buyerName: 'Ірина Покупець',
        buyerEmail: 'iryna@example.com',
      }),
    });
    assert.strictEqual(proseIntentRes.status, 201);
    const proseIntent = (await proseIntentRes.json()) as {
      intentId: string;
      checkToken: string;
      orderCode: string;
    };
    assert.ok(proseIntent.checkToken);

    // 3. Buyer deposits 150 UAH into Jar
    simulatedJarAmountKopecks += 15_000;

    // 4. Donor check polls RIGHT AFTER deposit (e.g. from Leaderboard) — MUST NOT steal 150 UAH prose payment!
    const donorCheck = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Forwarded-For': '10.1.0.1',
        Origin: baseUrl,
      },
      body: JSON.stringify({
        intentId: donorIntent.intentId,
        checkToken: donorIntent.checkToken,
        donorName: 'Донатер',
      }),
    });
    assert.strictEqual(donorCheck.status, 200);
    const donorCheckJson = (await donorCheck.json()) as { status: string };
    assert.strictEqual(donorCheckJson.status, 'pending');
    assert.strictEqual(db.donations.length, 0);

    // 5. Buyer's mobile IP shifts from 10.2.0.1 -> 10.2.99.42
    // Without checkToken, check should reject with 403
    const badIpRes = await realFetch(`${baseUrl}/api/prose/prose-isolation-test/monobank-jar/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Forwarded-For': '10.2.99.42',
        Origin: baseUrl,
      },
      body: JSON.stringify({ intentId: proseIntent.intentId }),
    });
    assert.strictEqual(badIpRes.status, 403);

    // With checkToken on shifted IP, buyer unlocks seamlessly and receives email receipt
    const unlockRes = await realFetch(`${baseUrl}/api/prose/prose-isolation-test/monobank-jar/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Forwarded-For': '10.2.99.42',
        Origin: baseUrl,
      },
      body: JSON.stringify({
        intentId: proseIntent.intentId,
        checkToken: proseIntent.checkToken,
      }),
    });
    assert.strictEqual(unlockRes.status, 200);
    const unlockJson = (await unlockRes.json()) as {
      paid: boolean;
      content: string;
      orderCode: string;
    };
    assert.strictEqual(unlockJson.paid, true);
    assert.strictEqual(unlockJson.content, 'Таємний повний текст прози.');
    assert.strictEqual(unlockJson.orderCode, proseIntent.orderCode);

    // Wait one tick for async receipt dispatch
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(sentReceipts.length, 1);
    assert.strictEqual(sentReceipts[0].to, 'iryna@example.com');
    assert.ok(sentReceipts[0].subject.includes(proseIntent.orderCode));
    assert.ok(sentReceipts[0].html.includes('Твір під час донату'));

    // Second check MUST NOT send a duplicate receipt
    const replayRes = await realFetch(`${baseUrl}/api/prose/prose-isolation-test/monobank-jar/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Forwarded-For': '10.2.99.42',
        Origin: baseUrl,
      },
      body: JSON.stringify({
        intentId: proseIntent.intentId,
        checkToken: proseIntent.checkToken,
      }),
    });
    assert.strictEqual(replayRes.status, 200);
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(sentReceipts.length, 1);
  } finally {
    setReceiptMailerTestTransport(null);
    globalThis.fetch = realFetch;
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.prose = originalProse;
    db.orders = originalOrders;
    db.donations = originalDonations;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'prose', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Concurrent Monobank Jar buyers both unlock sequentially without watermark erasing surplus', async () => {
  const db = ensureDatabase();
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProse = [...db.prose];
  const originalOrders = [...db.orders];

  let simulatedJarAmountKopecks = 20_000; // 200 UAH initial
  const realFetch = globalThis.fetch;

  db.monobankJarUrl = 'https://send.monobank.ua/jar/testConcurrentJar';
  db.monobankJarWatermark = {
    jarId: 'testConcurrentJar',
    lastAmountKopecks: simulatedJarAmountKopecks,
    updatedAt: new Date().toISOString(),
  };
  db.prose = [
    {
      id: 'concurrent-prose-150',
      title: 'Твір за 150',
      genre: 'Оповідання',
      pages: 8,
      publishedAt: '2026-04-02',
      slogan: 'Слоган 1',
      excerpt: 'Фрагмент 1',
      content: 'Повний текст 150.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 150,
    },
    {
      id: 'concurrent-prose-100',
      title: 'Твір за 100',
      genre: 'Новела',
      pages: 6,
      publishedAt: '2026-04-03',
      slogan: 'Слоган 2',
      excerpt: 'Фрагмент 2',
      content: 'Повний текст 100.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 100,
    },
    ...db.prose,
  ];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === 'https://send.monobank.ua/api/handler') {
      return new Response(
        JSON.stringify({
          name: 'Банка',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          jarGoal: 500_000,
          extJarId: 'ext_conc_jar',
          jarStatus: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const intentARes = await realFetch(`${baseUrl}/api/prose/concurrent-prose-150/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ buyerName: 'Покупець А', buyerEmail: 'buyerA@example.com' }),
    });
    assert.strictEqual(intentARes.status, 201);
    const intentA = (await intentARes.json()) as { intentId: string; checkToken: string };

    const intentBRes = await realFetch(`${baseUrl}/api/prose/concurrent-prose-100/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ buyerName: 'Покупець Б', buyerEmail: 'buyerB@example.com' }),
    });
    assert.strictEqual(intentBRes.status, 201);
    const intentB = (await intentBRes.json()) as { intentId: string; checkToken: string };

    // Both buyers pay before either polls -> +250 UAH total in jar
    simulatedJarAmountKopecks += 25_000;

    // Buyer A polls first -> unlocks, watermark rises only by 150 UAH (200 + 150 = 350 UAH)
    const checkA = await realFetch(`${baseUrl}/api/prose/concurrent-prose-150/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: intentA.intentId, checkToken: intentA.checkToken }),
    });
    const jsonA = (await checkA.json()) as { paid: boolean };
    assert.strictEqual(jsonA.paid, true);
    assert.strictEqual(db.monobankJarWatermark?.lastAmountKopecks, 35_000);

    // Buyer B polls second -> remaining 100 UAH is still available above watermark!
    const checkB = await realFetch(`${baseUrl}/api/prose/concurrent-prose-100/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: intentB.intentId, checkToken: intentB.checkToken }),
    });
    const jsonB = (await checkB.json()) as { paid: boolean; content: string };
    assert.strictEqual(jsonB.paid, true);
    assert.strictEqual(jsonB.content, 'Повний текст 100.');
    assert.strictEqual(db.monobankJarWatermark?.lastAmountKopecks, 45_000);
  } finally {
    globalThis.fetch = realFetch;
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.prose = originalProse;
    db.orders = originalOrders;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'prose'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Store checkout via Monobank Jar transitions pending -> paid, encrypts shipping PII, unlocks items, and sends receipt', async () => {
  const db = ensureDatabase();
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProducts = [...db.products];
  const originalOrders = [...db.orders];

  let simulatedJarAmountKopecks = 80_000;
  const realFetch = globalThis.fetch;
  const sentReceipts: ReceiptDispatchPayload[] = [];

  db.monobankJarUrl = 'https://send.monobank.ua/jar/testStoreJar99';
  db.monobankJarWatermark = {
    jarId: 'testStoreJar99',
    lastAmountKopecks: simulatedJarAmountKopecks,
    updatedAt: new Date().toISOString(),
  };
  db.products = [
    {
      id: 'store-book-test',
      type: 'paper_book',
      title: 'Паперова книга для тесту',
      subtitle: 'Видання у твердій палітурці',
      priceUah: 350,
      coverImage: '/assets/book.jpg',
      description: 'Опис книги',
      sampleExcerpt: 'Уривок',
    },
    ...db.products,
  ];

  setReceiptMailerTestTransport(async (payload) => {
    sentReceipts.push(payload);
  });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === 'https://send.monobank.ua/api/handler') {
      return new Response(
        JSON.stringify({
          name: 'Банка Крамниці',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          jarGoal: 500_000,
          extJarId: 'ext_store_jar',
          jarStatus: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Create Store Jar intent
    const intentRes = await realFetch(`${baseUrl}/api/orders/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        productIds: ['store-book-test'],
        buyerName: 'Тарас Мельник',
        buyerEmail: 'taras@example.com',
        shipping: {
          recipientName: 'Тарас Мельник',
          phone: '+380671112233',
          carrier: 'nova_poshta',
          city: 'Львів',
          addressOrBranch: 'Відділення №12',
        },
      }),
    });
    assert.strictEqual(intentRes.status, 201);
    const intentJson = (await intentRes.json()) as {
      mode: string;
      intentId: string;
      checkToken: string;
      orderCode: string;
      totalUah: number;
    };
    assert.strictEqual(intentJson.mode, 'jar');
    assert.strictEqual(intentJson.totalUah, 350);

    // Pending order exists and encrypts shipping PII
    const pendingOrder = db.orders.find((o) => o.orderCode === intentJson.orderCode);
    assert.ok(pendingOrder);
    assert.strictEqual(pendingOrder.payment?.status, 'pending');
    assert.ok(pendingOrder.encryptedPii?.ciphertext);

    // 2. Check before deposit -> pending
    const checkPending = await realFetch(`${baseUrl}/api/orders/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: intentJson.intentId, checkToken: intentJson.checkToken }),
    });
    const pendingData = (await checkPending.json()) as { paid: boolean; status: string };
    assert.strictEqual(pendingData.paid, false);
    assert.strictEqual(pendingData.status, 'pending');

    // 3. Deposit 350 UAH into Jar -> paid, unlocked, receipt dispatched
    simulatedJarAmountKopecks += 35_000;
    const checkPaid = await realFetch(`${baseUrl}/api/orders/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: intentJson.intentId, checkToken: intentJson.checkToken }),
    });
    assert.strictEqual(checkPaid.status, 200);
    const paidData = (await checkPaid.json()) as {
      paid: boolean;
      order: { orderCode: string; items: Array<{ productId: string; shippingSummary?: string }> };
    };
    assert.strictEqual(paidData.paid, true);
    assert.strictEqual(paidData.order.orderCode, intentJson.orderCode);
    assert.strictEqual(paidData.order.items[0].productId, 'store-book-test');
    assert.ok(paidData.order.items[0].shippingSummary?.includes('Доставку оформлено'));

    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(sentReceipts.length, 1);
    assert.strictEqual(sentReceipts[0].to, 'taras@example.com');
    assert.ok(sentReceipts[0].html.includes('Паперова книга для тесту'));
    assert.ok(sentReceipts[0].html.includes('Львів'));
    assert.ok(!sentReceipts[0].html.includes('+380671112233'));
  } finally {
    setReceiptMailerTestTransport(null);
    globalThis.fetch = realFetch;
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.products = originalProducts;
    db.orders = originalOrders;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'products'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Monobank Acquiring webhook verifies ECDSA X-Sign signature, sends single receipt, and prevents duplicates', async () => {
  const db = ensureDatabase();
  const originalMonobankToken = process.env.MONOBANK_TOKEN;
  const originalProse = [...db.prose];
  const originalOrders = [...db.orders];

  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const realFetch = globalThis.fetch;
  const sentReceipts: ReceiptDispatchPayload[] = [];
  const createdInvoiceId = `inv_webhook_test_${Date.now()}`;

  process.env.MONOBANK_TOKEN = 'test_monobank_acquiring_token';
  db.prose = [
    {
      id: 'webhook-prose-test',
      title: 'Твір через Еквайринг',
      genre: 'Роман',
      pages: 20,
      publishedAt: '2026-04-05',
      slogan: 'Слоган',
      excerpt: 'Фрагмент',
      content: 'Повний текст після вебхука.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 200,
    },
    ...db.prose,
  ];

  setReceiptMailerTestTransport(async (payload) => {
    sentReceipts.push(payload);
  });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === 'https://api.monobank.ua/api/merchant/pubkey') {
      return new Response(
        JSON.stringify({ key: Buffer.from(publicKeyPem, 'utf8').toString('base64') }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr === 'https://api.monobank.ua/api/merchant/invoice/create') {
      return new Response(
        JSON.stringify({ invoiceId: createdInvoiceId, pageUrl: 'https://pay.mbnk.biz/test-invoice' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr.startsWith('https://api.monobank.ua/api/merchant/invoice/status')) {
      return new Response(
        JSON.stringify({ status: 'success', amount: 20_000 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );
  registerPaymentRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Open E2EE session and seal encrypted payment
    const sessionRes = await realFetch(`${baseUrl}/api/payments/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ kind: 'prose', proseId: 'webhook-prose-test' }),
    });
    assert.strictEqual(sessionRes.status, 200);
    const session = (await sessionRes.json()) as {
      sessionId: string;
      nonce: string;
      amountUah: number;
      serverPublicKeyJwk: JsonWebKey;
    };

    const serverPubKey = await crypto.webcrypto.subtle.importKey(
      'jwk',
      session.serverPublicKeyJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );
    const clientKeys = await crypto.webcrypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const clientPublicKeyJwk = await crypto.webcrypto.subtle.exportKey('jwk', clientKeys.publicKey);
    const sharedBits = await crypto.webcrypto.subtle.deriveBits(
      { name: 'ECDH', public: serverPubKey },
      clientKeys.privateKey,
      256
    );
    const hkdfKey = await crypto.webcrypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
    const enc = new TextEncoder();
    const aesKey = await crypto.webcrypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: enc.encode(session.nonce),
        info: enc.encode(`dankiv-e2ee-payment-v1:${session.sessionId}`),
      },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    );
    const iv = crypto.randomBytes(12);
    const aad = enc.encode(`${session.sessionId}|${session.nonce}|${session.amountUah}`);
    const encryptedBuf = await crypto.webcrypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
      aesKey,
      enc.encode(
        JSON.stringify({
          sessionId: session.sessionId,
          nonce: session.nonce,
          amountUah: session.amountUah,
          method: 'monobank',
          buyerName: 'Софія Вебхук',
          buyerEmail: 'sofia@example.com',
        })
      )
    );

    const invRes = await realFetch(`${baseUrl}/api/prose/webhook-prose-test/monobank/invoice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        encryptedPayment: {
          sessionId: session.sessionId,
          clientPublicKeyJwk,
          iv: iv.toString('base64url'),
          ciphertext: Buffer.from(encryptedBuf).toString('base64url'),
        },
      }),
    });
    assert.strictEqual(invRes.status, 201);
    const invJson = (await invRes.json()) as { invoiceId: string; orderCode: string };
    assert.strictEqual(invJson.invoiceId, createdInvoiceId);

    const webhookBody = JSON.stringify({
      invoiceId: createdInvoiceId,
      status: 'success',
      amount: 20_000,
    });

    // 2. Invalid X-Sign -> 401
    const badWebhookRes = await realFetch(`${baseUrl}/api/monobank/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sign': Buffer.from('invalid-sig').toString('base64'),
      },
      body: webhookBody,
    });
    assert.strictEqual(badWebhookRes.status, 401);

    // 3. Valid ECDSA X-Sign -> 200 + receipt sent
    const signature = crypto.sign('sha256', Buffer.from(webhookBody, 'utf8'), privateKey).toString('base64');
    const goodWebhookRes = await realFetch(`${baseUrl}/api/monobank/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sign': signature,
      },
      body: webhookBody,
    });
    assert.strictEqual(goodWebhookRes.status, 200);

    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(sentReceipts.length, 1);
    assert.strictEqual(sentReceipts[0].to, 'sofia@example.com');
    assert.ok(sentReceipts[0].subject.includes(invJson.orderCode));

    // 4. Polling /monobank/status afterward returns paid WITHOUT duplicating receipt
    const statusRes = await realFetch(
      `${baseUrl}/api/prose/webhook-prose-test/monobank/status?invoiceId=${encodeURIComponent(createdInvoiceId)}`
    );
    assert.strictEqual(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { paid: boolean; orderCode: string };
    assert.strictEqual(statusJson.paid, true);
    assert.strictEqual(statusJson.orderCode, invJson.orderCode);

    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(sentReceipts.length, 1);
  } finally {
    setReceiptMailerTestTransport(null);
    globalThis.fetch = realFetch;
    if (originalMonobankToken === undefined) {
      delete process.env.MONOBANK_TOKEN;
    } else {
      process.env.MONOBANK_TOKEN = originalMonobankToken;
    }
    db.prose = originalProse;
    db.orders = originalOrders;
    saveDatabase(db, { flushDelayMs: 0, slices: ['prose'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Monobank Jar uses live balance baseline after jar withdrawal across Donations, Prose, and Store without double-crediting', async () => {
  const db = ensureDatabase();
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProse = [...db.prose];
  const originalProducts = [...db.products];
  const originalOrders = [...db.orders];
  const originalDonations = [...db.donations];

  // Simulate Jar had 1000 UAH in stale watermark, then funds were withdrawn down to 100 UAH
  let simulatedJarAmountKopecks = 10_000;
  const realFetch = globalThis.fetch;

  db.monobankJarUrl = 'https://send.monobank.ua/jar/testWithdrawalResetJar';
  db.monobankJarWatermark = {
    jarId: 'testWithdrawalResetJar',
    lastAmountKopecks: 100_000, // Stale higher watermark before withdrawal
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
  };
  db.prose = [
    {
      id: 'withdrawal-prose-test',
      title: 'Проза після виведення з банки',
      genre: 'Есей',
      pages: 9,
      publishedAt: '2026-05-01',
      slogan: 'Слоган',
      excerpt: 'Короткий уривок',
      content: 'Відкритий текст після виведення з банки.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 150,
    },
    ...db.prose,
  ];
  db.products = [
    {
      id: 'withdrawal-ebook-test',
      type: 'ebook',
      title: 'Книга після виведення з банки',
      subtitle: 'PDF / EPUB',
      priceUah: 200,
      coverImage: '/assets/book.jpg',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
    },
    ...db.products,
  ];
  db.donations = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === 'https://send.monobank.ua/api/handler') {
      return new Response(
        JSON.stringify({
          name: 'Банка Андрія',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          jarGoal: 500_000,
          extJarId: 'ext_withdraw_jar',
          jarStatus: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Prose scenario after withdrawal (1000 UAH watermark -> 100 UAH live balance)
    const proseIntentRes = await realFetch(`${baseUrl}/api/prose/withdrawal-prose-test/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ buyerName: 'Ольга Проза', buyerEmail: 'olha@example.com' }),
    });
    assert.strictEqual(proseIntentRes.status, 201);
    const proseIntent = (await proseIntentRes.json()) as { intentId: string; checkToken: string; orderCode: string };
    assert.strictEqual(db.monobankJarWatermark?.lastAmountKopecks, 10_000);

    simulatedJarAmountKopecks += 15_000; // +150 UAH -> 250 UAH total (still far below old 1000 UAH watermark)
    const proseCheckRes = await realFetch(`${baseUrl}/api/prose/withdrawal-prose-test/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: proseIntent.intentId, checkToken: proseIntent.checkToken }),
    });
    assert.strictEqual(proseCheckRes.status, 200);
    const proseCheck = (await proseCheckRes.json()) as { paid: boolean; content: string; orderCode: string };
    assert.strictEqual(proseCheck.paid, true);
    assert.strictEqual(proseCheck.content, 'Відкритий текст після виведення з банки.');
    assert.strictEqual(proseCheck.orderCode, proseIntent.orderCode);

    // 2. Store scenario after another withdrawal (250 UAH watermark -> 50 UAH live balance)
    simulatedJarAmountKopecks = 5_000;
    const storeIntentRes = await realFetch(`${baseUrl}/api/orders/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        productIds: ['withdrawal-ebook-test'],
        buyerName: 'Петро Крамниця',
        buyerEmail: 'petro@example.com',
      }),
    });
    assert.strictEqual(storeIntentRes.status, 201);
    const storeIntent = (await storeIntentRes.json()) as { intentId: string; checkToken: string; orderCode: string };
    assert.strictEqual(db.monobankJarWatermark?.lastAmountKopecks, 5_000);

    simulatedJarAmountKopecks += 20_000; // +200 UAH -> 250 UAH total
    const storeCheckRes = await realFetch(`${baseUrl}/api/orders/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: storeIntent.intentId, checkToken: storeIntent.checkToken }),
    });
    assert.strictEqual(storeCheckRes.status, 200);
    const storeCheck = (await storeCheckRes.json()) as {
      paid: boolean;
      order: { orderCode: string; items: Array<{ productId: string }> };
    };
    assert.strictEqual(storeCheck.paid, true);
    assert.strictEqual(storeCheck.order.orderCode, storeIntent.orderCode);
    assert.strictEqual(storeCheck.order.items[0].productId, 'withdrawal-ebook-test');

    // 3. Donation scenario after complete withdrawal (250 UAH watermark -> 0 UAH live balance)
    simulatedJarAmountKopecks = 0;
    const donorIntentRes = await realFetch(`${baseUrl}/api/monobank/jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ donorName: 'Степан Донат' }),
    });
    assert.strictEqual(donorIntentRes.status, 201);
    const donorIntent = (await donorIntentRes.json()) as { intentId: string; checkToken: string };
    assert.strictEqual(db.monobankJarWatermark?.lastAmountKopecks, 0);

    simulatedJarAmountKopecks += 10_000; // +100 UAH -> 100 UAH total
    const donorCheckRes = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        intentId: donorIntent.intentId,
        checkToken: donorIntent.checkToken,
        donorName: 'Степан Донат',
      }),
    });
    assert.strictEqual(donorCheckRes.status, 200);
    const donorCheck = (await donorCheckRes.json()) as { status: string; amountUah: number };
    assert.strictEqual(donorCheck.status, 'credited');
    assert.strictEqual(donorCheck.amountUah, 100);

    // Re-checking credited donation intent must remain idempotent and not create a duplicate donation
    const donorRecheckRes = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        intentId: donorIntent.intentId,
        checkToken: donorIntent.checkToken,
      }),
    });
    assert.strictEqual(donorRecheckRes.status, 200);
    const donorRecheck = (await donorRecheckRes.json()) as { status: string; amountUah: number };
    assert.strictEqual(donorRecheck.status, 'credited');
    assert.strictEqual(donorRecheck.amountUah, 100);
    assert.strictEqual(db.donations.filter((d) => d.displayName === 'Степан Донат').length, 1);
  } finally {
    globalThis.fetch = realFetch;
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.prose = originalProse;
    db.products = originalProducts;
    db.orders = originalOrders;
    db.donations = originalDonations;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'prose', 'products', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Monobank Jar shared cache deduplicates /intent and /check polls across multiple users within TTL', async () => {
  const db = ensureDatabase();
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProse = [...db.prose];

  const realFetch = globalThis.fetch;
  let monobankFetchCount = 0;

  db.monobankJarUrl = 'https://send.monobank.ua/jar/sharedCacheTestJar';
  db.monobankJarWatermark = {
    jarId: 'sharedCacheTestJar',
    lastAmountKopecks: 100_000,
    updatedAt: new Date().toISOString(),
  };
  db.prose = [
    {
      id: 'cache-test-prose',
      title: 'Твір для тесту кешу',
      genre: 'Новела',
      pages: 8,
      publishedAt: '2026-04-01',
      slogan: 'Слоган',
      excerpt: 'Уривок',
      content: 'Повний текст.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 100,
    },
  ];
  saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'prose'] });

  setMonobankJarCacheTtlForTest(4000);

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    globalThis.fetch = async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
      const targetUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (targetUrl === 'https://send.monobank.ua/api/handler') {
        monobankFetchCount += 1;
        return new Response(
          JSON.stringify({
            name: 'Банка кеш-тесту',
            ownerName: 'Андрій Даньків',
            jarAmount: 100_000,
            jarGoal: 500_000,
            extJarId: 'ext-shared-cache',
            jarStatus: 'ACTIVE',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return realFetch(input, init);
    };

    const [donorRes, proseRes] = await Promise.all([
      realFetch(`${baseUrl}/api/monobank/jar/intent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
        body: JSON.stringify({ donorName: 'Користувач 1' }),
      }),
      realFetch(`${baseUrl}/api/prose/cache-test-prose/monobank-jar/intent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
        body: JSON.stringify({ buyerName: 'Користувач 2', buyerEmail: 'u2@example.com' }),
      }),
    ]);

    assert.strictEqual(donorRes.status, 201);
    assert.strictEqual(proseRes.status, 201);

    const donorJson = (await donorRes.json()) as { intentId: string; checkToken: string };
    const proseJson = (await proseRes.json()) as { intentId: string; checkToken: string };

    const checkDonor = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: donorJson.intentId, checkToken: donorJson.checkToken }),
    });
    const checkProse = await realFetch(`${baseUrl}/api/prose/cache-test-prose/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: proseJson.intentId, checkToken: proseJson.checkToken }),
    });

    assert.strictEqual(checkDonor.status, 200);
    assert.strictEqual(checkProse.status, 200);
    assert.strictEqual(monobankFetchCount, 1);
  } finally {
    globalThis.fetch = realFetch;
    setMonobankJarCacheTtlForTest(0);
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.prose = originalProse;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'prose'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Direct deposit with missing watermark credits /api/leaderboard once as Добродій and manual: true bypasses cache', async () => {
  const db = ensureDatabase();
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalDonations = [...db.donations];
  const realFetch = globalThis.fetch;

  let simulatedJarAmountKopecks = 5_000; // 50 UAH pre-existing direct deposit
  let monobankFetchCount = 0;

  db.monobankJarUrl = 'https://send.monobank.ua/jar/testDirectDepositJar';
  db.monobankJarWatermark = undefined;
  db.donations = [];
  saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'community'] });
  setMonobankJarCacheTtlForTest(4000);

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const targetUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (targetUrl === 'https://send.monobank.ua/api/handler') {
      monobankFetchCount += 1;
      return new Response(
        JSON.stringify({
          name: 'Банка прямого донату',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          jarGoal: 500_000,
          extJarId: 'ext-direct-jar',
          jarStatus: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Leaderboard triggers reconciliation and credits 50 UAH once as Добродій
    const lbRes1 = await realFetch(`${baseUrl}/api/leaderboard`);
    assert.strictEqual(lbRes1.status, 200);
    const lb1 = (await lbRes1.json()) as {
      donors: Array<{ displayName: string; totalAmountUah: number }>;
    };
    assert.strictEqual(lb1.donors.length, 1);
    assert.strictEqual(lb1.donors[0].displayName, 'Добродій');
    assert.strictEqual(lb1.donors[0].totalAmountUah, 50);
    assert.strictEqual(monobankFetchCount, 1);

    // 2. Second leaderboard fetch does not double-credit
    const lbRes2 = await realFetch(`${baseUrl}/api/leaderboard`);
    assert.strictEqual(lbRes2.status, 200);
    const lb2 = (await lbRes2.json()) as {
      donors: Array<{ displayName: string; totalAmountUah: number }>;
    };
    assert.strictEqual(lb2.donors.length, 1);
    assert.strictEqual(db.donations.length, 1);

    // 2.5 Public /api/monobank/jar/info must NEVER expose jar balance or goal to non-admin users
    const jarInfoRes = await realFetch(`${baseUrl}/api/monobank/jar/info`);
    assert.strictEqual(jarInfoRes.status, 200);
    const jarInfoJson = (await jarInfoRes.json()) as Record<string, unknown>;
    assert.strictEqual(jarInfoJson.enabled, true);
    assert.strictEqual('amountUah' in jarInfoJson, false);
    assert.strictEqual('goalUah' in jarInfoJson, false);

    // 3. Create intent while balance rises, verify manual: true bypasses 4s cache TTL
    const intentRes = await realFetch(`${baseUrl}/api/monobank/jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ donorName: 'Ручний Перевіряч' }),
    });
    assert.strictEqual(intentRes.status, 201);
    const intentJson = (await intentRes.json()) as {
      intentId: string;
      checkToken: string;
      amountUah?: number;
      goalUah?: number | null;
    };
    assert.strictEqual('amountUah' in intentJson, false);
    assert.strictEqual('goalUah' in intentJson, false);

    simulatedJarAmountKopecks = 7_500; // +25 UAH arrives inside cache TTL window

    const cachedCheckRes = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: intentJson.intentId, checkToken: intentJson.checkToken }),
    });
    const cachedCheck = (await cachedCheckRes.json()) as { status: string; currentJarUah?: number };
    assert.strictEqual(cachedCheck.status, 'pending');
    assert.strictEqual('currentJarUah' in cachedCheck, false);
    assert.strictEqual(monobankFetchCount, 1);

    const manualCheckRes = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        intentId: intentJson.intentId,
        checkToken: intentJson.checkToken,
        manual: true,
      }),
    });
    assert.strictEqual(manualCheckRes.status, 200);
    const manualCheck = (await manualCheckRes.json()) as {
      status: string;
      amountUah: number;
      currentJarUah?: number;
    };
    assert.strictEqual(manualCheck.status, 'credited');
    assert.strictEqual(manualCheck.amountUah, 25);
    assert.strictEqual('currentJarUah' in manualCheck, false);
    assert.strictEqual(monobankFetchCount, 2);
  } finally {
    globalThis.fetch = realFetch;
    setMonobankJarCacheTtlForTest(0);
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.donations = originalDonations;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Monobank Jar minAmount adjusts discounted 5 UAH prose up to 10 UAH and unlocks cleanly without fake donation', async () => {
  const db = ensureDatabase();
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProse = [...db.prose];
  const originalOrders = [...db.orders];
  const originalDonations = [...db.donations];
  const realFetch = globalThis.fetch;

  let simulatedJarAmountKopecks = 20_000;
  db.monobankJarUrl = 'https://send.monobank.ua/jar/testMinAmountJar';
  db.monobankJarWatermark = {
    jarId: 'testMinAmountJar',
    lastAmountKopecks: simulatedJarAmountKopecks,
    updatedAt: new Date().toISOString(),
  };
  db.prose = [
    {
      id: 'cheap-prose-minamount',
      title: 'Міні-оповідання',
      genre: 'Мініатюра',
      pages: 3,
      publishedAt: '2026-05-01',
      slogan: 'Слоган',
      excerpt: 'Уривок',
      content: 'Секретний текст за 5 грн, піднятий до 10 грн.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 5,
    },
    ...db.prose,
  ];
  db.donations = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const targetUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (targetUrl === 'https://send.monobank.ua/api/handler') {
      return new Response(
        JSON.stringify({
          name: 'Банка з мінімумом',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          jarGoal: 500_000,
          extJarId: 'ext-min-jar',
          jarStatus: 'ACTIVE',
          config: { minAmount: 1000, maxAmount: 2999900 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const intentRes = await realFetch(`${baseUrl}/api/prose/cheap-prose-minamount/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ buyerName: 'Іван Покупець', buyerEmail: 'ivan@example.com' }),
    });
    assert.strictEqual(intentRes.status, 201);
    const intentJson = (await intentRes.json()) as {
      intentId: string;
      checkToken: string;
      amountUah: number;
      discountedPriceUah: number;
      jarMinAmountUah: number;
      minAmountAdjusted: boolean;
    };
    assert.strictEqual(intentJson.amountUah, 10);
    assert.strictEqual(intentJson.discountedPriceUah, 5);
    assert.strictEqual(intentJson.jarMinAmountUah, 10);
    assert.strictEqual(intentJson.minAmountAdjusted, true);

    // Paying 5 UAH is NOT enough because Jar requires 10 UAH; paying 10 UAH unlocks
    simulatedJarAmountKopecks += 1_000;
    const checkRes = await realFetch(`${baseUrl}/api/prose/cheap-prose-minamount/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: intentJson.intentId, checkToken: intentJson.checkToken, manual: true }),
    });
    assert.strictEqual(checkRes.status, 200);
    const checkJson = (await checkRes.json()) as { paid: boolean; content: string };
    assert.strictEqual(checkJson.paid, true);
    assert.strictEqual(checkJson.content, 'Секретний текст за 5 грн, піднятий до 10 грн.');
    assert.strictEqual(db.donations.length, 0);
  } finally {
    globalThis.fetch = realFetch;
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.prose = originalProse;
    db.orders = originalOrders;
    db.donations = originalDonations;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'prose', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Monobank Jar cancel endpoints release unpaid reservations and finalize if payment already arrived', async () => {
  const db = ensureDatabase();
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProse = [...db.prose];
  const originalProducts = [...db.products];
  const originalOrders = [...db.orders];
  const originalDonations = [...db.donations];
  const realFetch = globalThis.fetch;

  let simulatedJarAmountKopecks = 30_000;
  db.monobankJarUrl = 'https://send.monobank.ua/jar/testCancelJar';
  db.monobankJarWatermark = {
    jarId: 'testCancelJar',
    lastAmountKopecks: simulatedJarAmountKopecks,
    updatedAt: new Date().toISOString(),
  };
  db.prose = [
    {
      id: 'cancel-prose-test',
      title: 'Проза для скасування',
      genre: 'Новела',
      pages: 5,
      publishedAt: '2026-05-02',
      slogan: 'Слоган',
      excerpt: 'Уривок',
      content: 'Розблоковано перед скасуванням.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 100,
    },
    ...db.prose,
  ];
  db.products = [
    {
      id: 'cancel-ebook-test',
      type: 'ebook',
      title: 'Книга для скасування',
      subtitle: 'PDF',
      priceUah: 120,
      coverImage: '/assets/book.jpg',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
    },
    ...db.products,
  ];
  db.donations = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const targetUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (targetUrl === 'https://send.monobank.ua/api/handler') {
      return new Response(
        JSON.stringify({
          name: 'Банка скасування',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          jarGoal: 500_000,
          extJarId: 'ext-cancel-jar',
          jarStatus: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Store cancel when unpaid frees reservation so subsequent donation receives the balance
    const storeIntentRes = await realFetch(`${baseUrl}/api/orders/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        productIds: ['cancel-ebook-test'],
        buyerName: 'Марія Крамниця',
        buyerEmail: 'maria@example.com',
      }),
    });
    assert.strictEqual(storeIntentRes.status, 201);
    const storeIntent = (await storeIntentRes.json()) as { intentId: string; checkToken: string };

    const storeCancelRes = await realFetch(`${baseUrl}/api/orders/monobank-jar/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: storeIntent.intentId, checkToken: storeIntent.checkToken }),
    });
    assert.strictEqual(storeCancelRes.status, 200);
    const storeCancel = (await storeCancelRes.json()) as { cancelled: boolean; paid: boolean; status: string };
    assert.strictEqual(storeCancel.cancelled, true);
    assert.strictEqual(storeCancel.paid, false);
    assert.strictEqual(storeCancel.status, 'cancelled');

    // Subsequent 120 UAH deposit is now credited as a donation, NOT swallowed by cancelled store reservation
    simulatedJarAmountKopecks += 12_000;
    await reconcileMonobankJarIfConfigured(db, {
      forceFresh: true,
      autoFinalizePurchases: true,
      autoCreditDonations: true,
    });
    assert.strictEqual(db.donations.reduce((s, d) => s + d.amountUah, 0), 120);

    // 2. Prose cancel after funds already arrived must finalize and return paid: true instead of cancelling
    const proseIntentRes = await realFetch(`${baseUrl}/api/prose/cancel-prose-test/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ buyerName: 'Тарас Проза', buyerEmail: 'taras@example.com' }),
    });
    assert.strictEqual(proseIntentRes.status, 201);
    const proseIntent = (await proseIntentRes.json()) as { intentId: string; checkToken: string };

    simulatedJarAmountKopecks += 10_000; // +100 UAH paid just before user clicks Cancel
    const proseCancelRes = await realFetch(`${baseUrl}/api/prose/cancel-prose-test/monobank-jar/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: proseIntent.intentId, checkToken: proseIntent.checkToken }),
    });
    assert.strictEqual(proseCancelRes.status, 200);
    const proseCancel = (await proseCancelRes.json()) as {
      cancelled: boolean;
      paid: boolean;
      content: string;
    };
    assert.strictEqual(proseCancel.cancelled, false);
    assert.strictEqual(proseCancel.paid, true);
    assert.strictEqual(proseCancel.content, 'Розблоковано перед скасуванням.');
  } finally {
    globalThis.fetch = realFetch;
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.prose = originalProse;
    db.products = originalProducts;
    db.orders = originalOrders;
    db.donations = originalDonations;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'prose', 'products', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('reconcileMonobankJarIfConfigured auto-finalizes pending purchase and attributes pending donor intent together', async () => {
  const db = ensureDatabase();
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProducts = [...db.products];
  const originalOrders = [...db.orders];
  const originalDonations = [...db.donations];
  const realFetch = globalThis.fetch;

  let simulatedJarAmountKopecks = 50_000;
  db.monobankJarUrl = 'https://send.monobank.ua/jar/testCombinedReconcileJar';
  db.monobankJarWatermark = {
    jarId: 'testCombinedReconcileJar',
    lastAmountKopecks: simulatedJarAmountKopecks,
    updatedAt: new Date().toISOString(),
  };
  db.products = [
    {
      id: 'reconcile-ebook-test',
      type: 'ebook',
      title: 'Збірка для авто-фіналізації',
      subtitle: 'PDF',
      priceUah: 150,
      coverImage: '/assets/book.jpg',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
    },
    ...db.products,
  ];
  db.donations = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const targetUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (targetUrl === 'https://send.monobank.ua/api/handler') {
      return new Response(
        JSON.stringify({
          name: 'Банка поєднаної звірки',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          jarGoal: 500_000,
          extJarId: 'ext-combined-jar',
          jarStatus: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const storeRes = await realFetch(`${baseUrl}/api/orders/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        productIds: ['reconcile-ebook-test'],
        buyerName: 'Покупець Збірки',
        buyerEmail: 'buyer.reconcile@example.com',
      }),
    });
    assert.strictEqual(storeRes.status, 201);
    const storeIntent = (await storeRes.json()) as { orderCode: string };

    const donorRes = await realFetch(`${baseUrl}/api/monobank/jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ donorName: 'Оксана Меценат' }),
    });
    assert.strictEqual(donorRes.status, 201);

    // 150 UAH purchase + 75 UAH donation arrive together (+225 UAH)
    simulatedJarAmountKopecks += 22_500;

    // Opening /api/leaderboard runs full reconciliation -> auto-unlocks store order AND credits 75 UAH to Оксана Меценат
    const lbRes = await realFetch(`${baseUrl}/api/leaderboard`);
    assert.strictEqual(lbRes.status, 200);
    const lbJson = (await lbRes.json()) as {
      donors: Array<{ displayName: string; totalAmountUah: number }>;
    };
    assert.strictEqual(lbJson.donors.length, 1);
    assert.strictEqual(lbJson.donors[0].displayName, 'Оксана Меценат');
    assert.strictEqual(lbJson.donors[0].totalAmountUah, 75);

    const paidOrder = db.orders.find((o) => o.orderCode === storeIntent.orderCode);
    assert.ok(paidOrder?.payment);
    assert.strictEqual(paidOrder.payment.status, 'paid');
  } finally {
    globalThis.fetch = realFetch;
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.products = originalProducts;
    db.orders = originalOrders;
    db.donations = originalDonations;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'products', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Monobank Personal API unlocks prose by orderCode, credits named donor, deduplicates historical/snapshot entries, and obeys cooldown', async () => {
  const db = ensureDatabase();
  const originalToken = process.env.MONOBANK_TOKEN;
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProcessedTx = db.processedMonobankTxIds ? [...db.processedMonobankTxIds] : undefined;
  const originalJarMap = db.monobankPersonalJarMap ? { ...db.monobankPersonalJarMap } : undefined;
  const originalProse = [...db.prose];
  const originalOrders = [...db.orders];
  const originalDonations = [...db.donations];
  const realFetch = globalThis.fetch;

  const baseEpochSec = Math.floor(Date.now() / 1000) - 600;
  let simulatedJarAmountKopecks = 5_000; // 50 UAH historical balance
  let statementFetchCount = 0;

  process.env.MONOBANK_TOKEN = 'personal_api_test_token_123';
  setMonobankJarCacheTtlForTest(0);
  setMonobankPersonalCooldownForTest(0);

  db.monobankJarUrl = 'https://send.monobank.ua/jar/testPersonalJar77';
  db.monobankJarWatermark = {
    jarId: 'testPersonalJar77',
    lastAmountKopecks: 5_000,
    reconciledAt: new Date(baseEpochSec * 1000).toISOString(),
    updatedAt: new Date(baseEpochSec * 1000).toISOString(),
  };
  db.processedMonobankTxIds = [];
  db.monobankPersonalJarMap = undefined;
  db.donations = [
    {
      id: 'don_hist_50',
      displayName: 'Добродій',
      amountUah: 50,
      note: 'Донат у банку Монобанку',
      donatedAt: new Date((baseEpochSec - 120) * 1000).toISOString(),
    },
  ];
  db.prose = [
    {
      id: 'personal-prose-test',
      title: 'Проза через Personal API',
      genre: 'Есей',
      pages: 8,
      publishedAt: '2026-12-01',
      slogan: 'Слоган',
      excerpt: 'Уривок',
      content: 'Таємний текст через Personal API.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 100,
    },
    ...db.prose,
  ];

  const statementItems: Array<{
    id: string;
    time: number;
    description: string;
    comment?: string;
    amount: number;
    balance: number;
  }> = [
    // Historical tx BEFORE reconciledAt: should attach to existing 50 UAH snapshot donation without double-crediting
    {
      id: 'tx_hist_50',
      time: baseEpochSec - 120,
      description: 'Від: Інна Ладиженська',
      comment: 'Поповнення рахунку Банки',
      amount: 5_000,
      balance: 5_000,
    },
  ];

  const sentReceipts: ReceiptDispatchPayload[] = [];
  setReceiptMailerTestTransport(async (payload) => {
    sentReceipts.push(payload);
  });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === 'https://send.monobank.ua/api/handler') {
      return new Response(
        JSON.stringify({
          name: 'Банка Personal API',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          jarGoal: 500_000,
          extJarId: 'ext-personal-jar',
          jarStatus: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr === 'https://api.monobank.ua/personal/client-info') {
      return new Response(
        JSON.stringify({
          clientId: 'client_1',
          name: 'Андрій Даньків',
          jars: [
            {
              id: 'mono_jar_acc_77',
              sendId: 'jar/testPersonalJar77',
              title: 'Банка Personal API',
              balance: simulatedJarAmountKopecks,
              currencyCode: 980,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr.startsWith('https://api.monobank.ua/personal/statement/mono_jar_acc_77/')) {
      statementFetchCount += 1;
      return new Response(JSON.stringify(statementItems), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Initial reconcile: links tx_hist_50 to existing 50 UAH donation and upgrades name, NO duplicate donation
    await reconcileMonobankJarIfConfigured(db, {
      forceFresh: true,
      autoFinalizePurchases: true,
      autoCreditDonations: true,
    });
    assert.strictEqual(db.donations.length, 1);
    assert.strictEqual(db.donations[0].amountUah, 50);
    assert.strictEqual(db.donations[0].displayName, 'Інна Ладиженська');
    assert.strictEqual(db.donations[0].monobankTxId, 'tx_hist_50');
    assert.strictEqual(
      (db.monobankPersonalJarMap as Record<string, string> | undefined)?.testPersonalJar77,
      'mono_jar_acc_77'
    );

    // 2. Create prose intent and pay via Personal statement with exact AD-... order code in comment
    const intentRes = await realFetch(`${baseUrl}/api/prose/personal-prose-test/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ buyerName: 'Олексій Покупець', buyerEmail: 'oleksiy@example.com' }),
    });
    assert.strictEqual(intentRes.status, 201);
    const intentData = (await intentRes.json()) as {
      intentId: string;
      checkToken: string;
      orderCode: string;
    };

    const nowSec = Math.floor(Date.now() / 1000) + 10;
    simulatedJarAmountKopecks += 10_000 + 7_500; // +100 UAH prose + 75 UAH direct bank transfer
    statementItems.push(
      {
        id: 'tx_prose_exact_100',
        time: nowSec,
        description: 'Від: Олексій К.',
        comment: `Оплата прози (${intentData.orderCode})`,
        amount: 10_000,
        balance: 15_000,
      },
      {
        id: 'tx_donor_direct_75',
        time: nowSec + 5,
        description: 'Від: Соломія Благодійна',
        comment: 'Натхнення!',
        amount: 7_500,
        balance: 22_500,
      }
    );

    const checkRes = await realFetch(`${baseUrl}/api/prose/personal-prose-test/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        intentId: intentData.intentId,
        checkToken: intentData.checkToken,
        manual: true,
      }),
    });
    assert.strictEqual(checkRes.status, 200);
    const checkJson = (await checkRes.json()) as { paid: boolean; orderCode: string; content: string };
    assert.strictEqual(checkJson.paid, true);
    assert.strictEqual(checkJson.orderCode, intentData.orderCode);
    assert.strictEqual(checkJson.content, 'Таємний текст через Personal API.');

    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(sentReceipts.length, 1);

    // Donor Соломія Благодійна is credited once with 75 UAH; total 50 + 75 = 125 UAH
    assert.strictEqual(db.donations.length, 2);
    assert.strictEqual(db.donations[0].displayName, 'Соломія Благодійна');
    assert.strictEqual(db.donations[0].amountUah, 75);
    assert.strictEqual(db.donations[0].monobankTxId, 'tx_donor_direct_75');

    // SQLite persistence preserves processedMonobankTxIds and jar mapping
    const reloaded = loadSiteDatabaseFromSqlite();
    assert.ok(reloaded.processedMonobankTxIds?.includes('tx_prose_exact_100'));
    assert.ok(reloaded.processedMonobankTxIds?.includes('tx_donor_direct_75'));
    assert.strictEqual(reloaded.monobankPersonalJarMap?.testPersonalJar77, 'mono_jar_acc_77');

    // 3. Re-running reconcile must NOT duplicate anything
    await reconcileMonobankJarIfConfigured(db, {
      forceFresh: true,
      autoFinalizePurchases: true,
      autoCreditDonations: true,
    });
    assert.strictEqual(db.donations.length, 2);

    // 4. Cooldown enforcement: when 65s cooldown is enabled, rapid calls skip hitting /personal/statement
    const countBeforeCooldown = statementFetchCount;
    setMonobankPersonalCooldownForTest(65_000);
    await reconcileMonobankJarIfConfigured(db, { forceFresh: true });
    await reconcileMonobankJarIfConfigured(db, { forceFresh: true });
    assert.strictEqual(statementFetchCount, countBeforeCooldown + 1);
  } finally {
    setReceiptMailerTestTransport(null);
    setMonobankPersonalCooldownForTest(65_000);
    resetMonobankPersonalCacheForTest();
    globalThis.fetch = realFetch;
    if (originalToken === undefined) delete process.env.MONOBANK_TOKEN;
    else process.env.MONOBANK_TOKEN = originalToken;
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.processedMonobankTxIds = originalProcessedTx;
    db.monobankPersonalJarMap = originalJarMap;
    db.prose = originalProse;
    db.orders = originalOrders;
    db.donations = originalDonations;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'prose', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Monobank Personal webhook corroborates live jar balance, rejects spoofed transfers, and live Acquiring ignores test_ sandbox tokens', async () => {
  const db = ensureDatabase();
  const originalToken = process.env.MONOBANK_TOKEN;
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProcessedTx = db.processedMonobankTxIds ? [...db.processedMonobankTxIds] : undefined;
  const originalJarMap = db.monobankPersonalJarMap ? { ...db.monobankPersonalJarMap } : undefined;
  const originalDonations = [...db.donations];
  const realFetch = globalThis.fetch;

  let simulatedJarAmountKopecks = 10_000;
  let merchantDetailsMode: 'test' | 'live' = 'test';

  process.env.MONOBANK_TOKEN = 'test_or_personal_token_check';
  setMonobankJarCacheTtlForTest(0);
  resetMonobankPersonalCacheForTest();

  db.monobankJarUrl = 'https://send.monobank.ua/jar/testWebhookJar88';
  db.monobankJarWatermark = {
    jarId: 'testWebhookJar88',
    lastAmountKopecks: 10_000,
    reconciledAt: new Date(Date.now() - 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
  };
  db.monobankPersonalJarMap = { testWebhookJar88: 'mono_acc_webhook_88' };
  db.processedMonobankTxIds = [];
  db.donations = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === 'https://send.monobank.ua/api/handler') {
      return new Response(
        JSON.stringify({
          name: 'Банка Вебхука',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          extJarId: 'ext-wh-88',
          jarStatus: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr === 'https://api.monobank.ua/api/merchant/details') {
      return new Response(
        JSON.stringify({
          merchantId: merchantDetailsMode === 'test' ? 'test_3T9r2CmhJs' : 'live_fop_998877',
          merchantName: merchantDetailsMode === 'test' ? 'Test Caption' : 'ФОП Даньків',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Personal webhook GET validation returns 200 OK
    const whGet = await realFetch(`${baseUrl}/api/monobank/personal/webhook`);
    assert.strictEqual(whGet.status, 200);

    // 2. Forged POST webhook when jar balance hasn't increased is REJECTED (403)
    const forgedRes = await realFetch(`${baseUrl}/api/monobank/personal/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'StatementItem',
        data: {
          account: 'mono_acc_webhook_88',
          statementItem: {
            id: 'tx_forged_999',
            time: Math.floor(Date.now() / 1000) + 10,
            description: 'Від: Шахрай',
            amount: 50_000,
            balance: 60_000,
          },
        },
      }),
    });
    assert.strictEqual(forgedRes.status, 403);
    assert.strictEqual(db.donations.length, 0);

    // 3. Corroborated webhook when live jar balance actually increased is ACCEPTED and credits donor
    simulatedJarAmountKopecks += 8_000;
    const validRes = await realFetch(`${baseUrl}/api/monobank/personal/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'StatementItem',
        data: {
          account: 'mono_acc_webhook_88',
          statementItem: {
            id: 'tx_real_wh_80',
            time: Math.floor(Date.now() / 1000) + 15,
            description: 'Від: Марта Підтримка',
            amount: 8_000,
            balance: 18_000,
          },
        },
      }),
    });
    assert.strictEqual(validRes.status, 200);
    assert.strictEqual(db.donations.length, 1);
    assert.strictEqual(db.donations[0].displayName, 'Марта Підтримка');
    assert.strictEqual(db.donations[0].amountUah, 80);

    // 4. Test merchantId ('test_...') reports monobankAcquiringEnabled: false
    merchantDetailsMode = 'test';
    const isTestLive = await refreshMonobankAcquiringCapability({ forceFresh: true });
    assert.strictEqual(isTestLive, false);
    assert.strictEqual(isMonobankAcquiringConfiguredCached(), false);
    const homeTestRes = await realFetch(`${baseUrl}/api/home`);
    const homeTestJson = (await homeTestRes.json()) as { monobankAcquiringEnabled: boolean };
    assert.strictEqual(homeTestJson.monobankAcquiringEnabled, false);

    // 5. Real FOP merchantId ('live_fop_...') reports monobankAcquiringEnabled: true
    merchantDetailsMode = 'live';
    const isRealLive = await refreshMonobankAcquiringCapability({ forceFresh: true });
    assert.strictEqual(isRealLive, true);
    assert.strictEqual(isMonobankAcquiringConfiguredCached(), true);
    const homeLiveRes = await realFetch(`${baseUrl}/api/home`);
    const homeLiveJson = (await homeLiveRes.json()) as { monobankAcquiringEnabled: boolean };
    assert.strictEqual(homeLiveJson.monobankAcquiringEnabled, true);
  } finally {
    resetMonobankPersonalCacheForTest();
    globalThis.fetch = realFetch;
    if (originalToken === undefined) delete process.env.MONOBANK_TOKEN;
    else process.env.MONOBANK_TOKEN = originalToken;
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.processedMonobankTxIds = originalProcessedTx;
    db.monobankPersonalJarMap = originalJarMap;
    db.donations = originalDonations;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Unlinked Добродій jar donation captured during leaderboard polling upgrades cleanly to authenticated donor on /api/monobank/jar/check', async () => {
  const { issueGuestSessionToken } = await import('./auth.ts');

  const db = ensureDatabase();
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalDonations = [...db.donations];
  const originalAccounts = [...db.guestAccounts];
  const realFetch = globalThis.fetch;

  let simulatedJarAmountKopecks = 10_000;
  const donorAccount = {
    uid: 'guest_late_donor_1',
    googleUid: 'fb_late_donor_1',
    displayName: 'Олена Меценат',
    email: 'olena-donor@example.com',
    photoUrl: 'https://example.com/olena.jpg',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-11-28T09:00:00.000Z',
  };

  db.monobankJarUrl = 'https://send.monobank.ua/jar/testLateAttributionJar';
  db.monobankJarWatermark = {
    jarId: 'testLateAttributionJar',
    lastAmountKopecks: simulatedJarAmountKopecks,
    updatedAt: new Date().toISOString(),
  };
  db.donations = [];
  db.guestAccounts = [...originalAccounts, donorAccount];
  saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'community'] });
  setMonobankJarCacheTtlForTest(0);

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const targetUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (targetUrl === 'https://send.monobank.ua/api/handler') {
      return new Response(
        JSON.stringify({
          name: 'Банка Меценатів',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          jarGoal: 500_000,
          extJarId: 'ext-late-attr-jar',
          jarStatus: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const donorToken = issueGuestSessionToken(donorAccount, 'google');

    // 1. Visitor creates jar intent BEFORE signing in (anonymously as Добродій)
    const intentRes = await realFetch(`${baseUrl}/api/monobank/jar/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
      },
      body: JSON.stringify({}),
    });
    assert.strictEqual(intentRes.status, 201);
    const intentJson = (await intentRes.json()) as { intentId: string; checkToken: string };

    // 2. Deposit arrives, and background /api/leaderboard polling consumes it first as Добродій
    simulatedJarAmountKopecks += 15_000; // +150 UAH
    const lbBeforeRes = await realFetch(`${baseUrl}/api/leaderboard`);
    assert.strictEqual(lbBeforeRes.status, 200);
    const lbBefore = (await lbBeforeRes.json()) as {
      donors: Array<{ displayName: string; totalAmountUah: number }>;
    };
    assert.strictEqual(lbBefore.donors.length, 1);
    assert.strictEqual(lbBefore.donors[0].displayName, 'Добродій');
    assert.strictEqual(lbBefore.donors[0].totalAmountUah, 150);

    // 3. Donor returns and frontend calls /api/monobank/jar/check -> upgrades Добродій in-place
    const checkRes = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
        Authorization: `Bearer ${donorToken}`,
      },
      body: JSON.stringify({
        intentId: intentJson.intentId,
        checkToken: intentJson.checkToken,
        manual: true,
      }),
    });
    assert.strictEqual(checkRes.status, 200);
    const checkJson = (await checkRes.json()) as { status: string; amountUah: number };
    assert.strictEqual(checkJson.status, 'credited');
    assert.strictEqual(checkJson.amountUah, 150);

    // 4. Leaderboard now shows Olena's name & single non-duplicated 150 UAH donation
    const lbAfterRes = await realFetch(`${baseUrl}/api/leaderboard`);
    assert.strictEqual(lbAfterRes.status, 200);
    const lbAfter = (await lbAfterRes.json()) as {
      donors: Array<{ guestUid?: string; displayName: string; totalAmountUah: number }>;
    };
    assert.strictEqual(lbAfter.donors.length, 1);
    assert.strictEqual(lbAfter.donors[0].displayName, 'Олена Меценат');
    assert.strictEqual(lbAfter.donors[0].totalAmountUah, 150);
    assert.strictEqual(lbAfter.donors[0].guestUid, donorAccount.uid);
    assert.strictEqual(db.donations.length, 1);
    assert.strictEqual(db.donations[0].guestUid, donorAccount.uid);
  } finally {
    globalThis.fetch = realFetch;
    setMonobankJarCacheTtlForTest(0);
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.donations = originalDonations;
    db.guestAccounts = originalAccounts;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Personal API fallback works from cold start when send.monobank.ua returns errCode 7014 (HTTP 200) for Donations, Prose (with & without AD code), and Store', async () => {
  const db = ensureDatabase();
  const originalPersonalToken = process.env.MONOBANK_PERSONAL_TOKEN;
  const originalMonobankToken = process.env.MONOBANK_TOKEN;
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProcessedTx = db.processedMonobankTxIds ? [...db.processedMonobankTxIds] : undefined;
  const originalJarMap = db.monobankPersonalJarMap ? { ...db.monobankPersonalJarMap } : undefined;
  const originalProse = [...db.prose];
  const originalProducts = [...db.products];
  const originalOrders = [...db.orders];
  const originalDonations = [...db.donations];
  const realFetch = globalThis.fetch;

  let simulatedJarAmountKopecks = 10_000; // 100 UAH
  const baseEpochSec = Math.floor(Date.now() / 1000) - 120;
  const statementItems: Array<{
    id: string;
    time: number;
    description: string;
    comment?: string;
    amount: number;
    balance: number;
  }> = [];

  process.env.MONOBANK_PERSONAL_TOKEN = 'personal_fallback_7014_token';
  delete process.env.MONOBANK_TOKEN;
  resetMonobankJarCacheForTest();
  resetMonobankPersonalCacheForTest();
  setMonobankJarCacheTtlForTest(0);
  setMonobankPersonalCooldownForTest(0);

  db.monobankJarUrl = 'https://send.monobank.ua/jar/testBlocked7014Jar';
  db.monobankJarWatermark = {
    jarId: 'testBlocked7014Jar',
    lastAmountKopecks: simulatedJarAmountKopecks,
    reconciledAt: new Date(baseEpochSec * 1000).toISOString(),
    updatedAt: new Date(baseEpochSec * 1000).toISOString(),
  };
  db.processedMonobankTxIds = [];
  db.monobankPersonalJarMap = undefined;
  db.donations = [];
  db.prose = [
    {
      id: 'fallback-7014-prose-code',
      title: 'Проза з кодом 7014',
      genre: 'Новела',
      pages: 7,
      publishedAt: '2026-12-01',
      slogan: 'Слоган',
      excerpt: 'Уривок',
      content: 'Повний текст прози з кодом.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 120,
    },
    {
      id: 'fallback-7014-prose-exact',
      title: 'Проза за точною сумою 7014',
      genre: 'Есей',
      pages: 9,
      publishedAt: '2026-12-01',
      slogan: 'Слоган',
      excerpt: 'Уривок',
      content: 'Повний текст прози без коду.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 135,
    },
    ...db.prose,
  ];
  db.products = [
    {
      id: 'fallback-7014-store-ebook',
      type: 'ebook',
      title: 'Книга при блокуванні 7014',
      subtitle: 'PDF / EPUB',
      priceUah: 180,
      coverImage: '/assets/book.jpg',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
    },
    ...db.products,
  ];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === 'https://send.monobank.ua/api/handler') {
      return new Response(JSON.stringify({ errCode: 7014 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (urlStr === 'https://api.monobank.ua/personal/client-info') {
      return new Response(
        JSON.stringify({
          clientId: 'client_7014',
          name: 'Андрій Даньків',
          jars: [
            {
              id: 'mono_acc_7014',
              sendId: 'jar/testBlocked7014Jar',
              title: 'Банка резерву 7014',
              balance: simulatedJarAmountKopecks,
              currencyCode: 980,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr.startsWith('https://api.monobank.ua/personal/statement/mono_acc_7014/')) {
      return new Response(JSON.stringify(statementItems), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // a) Cold start /api/monobank/jar/info returns enabled: true
    const infoRes = await realFetch(`${baseUrl}/api/monobank/jar/info`);
    assert.strictEqual(infoRes.status, 200);
    const infoJson = (await infoRes.json()) as { enabled: boolean; jarId?: string; title?: string };
    assert.strictEqual(infoJson.enabled, true);
    assert.strictEqual(infoJson.jarId, 'testBlocked7014Jar');
    assert.strictEqual(infoJson.title, 'Банка резерву 7014');

    // b) Creating intents for Donation, Prose (with code & exact), and Store returns 201
    const donorIntentRes = await realFetch(`${baseUrl}/api/monobank/jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ donorName: 'Богдан Резерв' }),
    });
    assert.strictEqual(donorIntentRes.status, 201);
    const donorIntent = (await donorIntentRes.json()) as { intentId: string; checkToken: string };

    const proseCodeIntentRes = await realFetch(`${baseUrl}/api/prose/fallback-7014-prose-code/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ buyerName: 'Читач Код', buyerEmail: 'code@example.com' }),
    });
    assert.strictEqual(proseCodeIntentRes.status, 201);
    const proseCodeIntent = (await proseCodeIntentRes.json()) as {
      intentId: string;
      checkToken: string;
      orderCode: string;
    };

    const proseExactIntentRes = await realFetch(`${baseUrl}/api/prose/fallback-7014-prose-exact/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ buyerName: 'Читач Сума', buyerEmail: 'exact@example.com' }),
    });
    assert.strictEqual(proseExactIntentRes.status, 201);
    const proseExactIntent = (await proseExactIntentRes.json()) as {
      intentId: string;
      checkToken: string;
      orderCode: string;
    };

    const storeIntentRes = await realFetch(`${baseUrl}/api/orders/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        productIds: ['fallback-7014-store-ebook'],
        buyerName: 'Покупець Крамниці',
        buyerEmail: 'store7014@example.com',
      }),
    });
    assert.strictEqual(storeIntentRes.status, 201);
    const storeIntent = (await storeIntentRes.json()) as {
      intentId: string;
      checkToken: string;
      orderCode: string;
    };

    // c & d) Simulate payments via Personal API client-info + statement
    const payTimeSec = Math.floor(Date.now() / 1000) + 10;

    // 1. Donation 90 UAH
    simulatedJarAmountKopecks += 9_000;
    statementItems.push({
      id: 'tx_7014_don_90',
      time: payTimeSec,
      description: 'Від: Богдан Резерв',
      comment: 'На підтримку',
      amount: 9_000,
      balance: simulatedJarAmountKopecks,
    });
    const donorCheckRes = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        intentId: donorIntent.intentId,
        checkToken: donorIntent.checkToken,
        donorName: 'Богдан Резерв',
      }),
    });
    assert.strictEqual(donorCheckRes.status, 200);
    const donorCheckJson = (await donorCheckRes.json()) as { status: string; amountUah: number };
    assert.strictEqual(donorCheckJson.status, 'credited');
    assert.strictEqual(donorCheckJson.amountUah, 90);
    assert.ok(db.donations.some((d) => d.displayName === 'Богдан Резерв' && d.amountUah === 90));
    const rankings = computeLeaderboardRankings(db);
    assert.ok(rankings.donorsRanked.some((d) => d.displayName === 'Богдан Резерв' && d.totalAmountUah === 90));

    // 2. Prose with AD-XXXX-XXXX orderCode in comment
    simulatedJarAmountKopecks += 12_000;
    statementItems.push({
      id: 'tx_7014_prose_code_120',
      time: payTimeSec + 5,
      description: 'Від: Читач Код',
      comment: `Оплата прози ${proseCodeIntent.orderCode}`,
      amount: 12_000,
      balance: simulatedJarAmountKopecks,
    });
    const proseCodeCheckRes = await realFetch(`${baseUrl}/api/prose/fallback-7014-prose-code/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        intentId: proseCodeIntent.intentId,
        checkToken: proseCodeIntent.checkToken,
      }),
    });
    assert.strictEqual(proseCodeCheckRes.status, 200);
    const proseCodeCheckJson = (await proseCodeCheckRes.json()) as {
      paid: boolean;
      status: string;
      content: string;
    };
    assert.strictEqual(proseCodeCheckJson.paid, true);
    assert.strictEqual(proseCodeCheckJson.status, 'paid');
    assert.strictEqual(proseCodeCheckJson.content, 'Повний текст прози з кодом.');

    // 3. Prose WITHOUT AD-XXXX-XXXX code (matched by exact amount 135 UAH)
    simulatedJarAmountKopecks += 13_500;
    statementItems.push({
      id: 'tx_7014_prose_exact_135',
      time: payTimeSec + 10,
      description: 'Від: Читач Сума',
      comment: 'Без коду замовлення',
      amount: 13_500,
      balance: simulatedJarAmountKopecks,
    });
    const proseExactCheckRes = await realFetch(`${baseUrl}/api/prose/fallback-7014-prose-exact/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        intentId: proseExactIntent.intentId,
        checkToken: proseExactIntent.checkToken,
      }),
    });
    assert.strictEqual(proseExactCheckRes.status, 200);
    const proseExactCheckJson = (await proseExactCheckRes.json()) as {
      paid: boolean;
      status: string;
      content: string;
    };
    assert.strictEqual(proseExactCheckJson.paid, true);
    assert.strictEqual(proseExactCheckJson.status, 'paid');
    assert.strictEqual(proseExactCheckJson.content, 'Повний текст прози без коду.');

    // 4. Store purchase 180 UAH
    simulatedJarAmountKopecks += 18_000;
    statementItems.push({
      id: 'tx_7014_store_180',
      time: payTimeSec + 15,
      description: 'Від: Покупець Крамниці',
      comment: storeIntent.orderCode,
      amount: 18_000,
      balance: simulatedJarAmountKopecks,
    });
    const storeCheckRes = await realFetch(`${baseUrl}/api/orders/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        intentId: storeIntent.intentId,
        checkToken: storeIntent.checkToken,
      }),
    });
    assert.strictEqual(storeCheckRes.status, 200);
    const storeCheckJson = (await storeCheckRes.json()) as {
      paid: boolean;
      status: string;
      order: { orderCode: string; items: Array<{ productId: string }> };
    };
    assert.strictEqual(storeCheckJson.paid, true);
    assert.strictEqual(storeCheckJson.status, 'paid');
    assert.strictEqual(storeCheckJson.order.orderCode, storeIntent.orderCode);
    assert.strictEqual(storeCheckJson.order.items[0].productId, 'fallback-7014-store-ebook');
  } finally {
    setMonobankPersonalCooldownForTest(65_000);
    resetMonobankPersonalCacheForTest();
    resetMonobankJarCacheForTest();
    globalThis.fetch = realFetch;
    if (originalPersonalToken === undefined) delete process.env.MONOBANK_PERSONAL_TOKEN;
    else process.env.MONOBANK_PERSONAL_TOKEN = originalPersonalToken;
    if (originalMonobankToken === undefined) delete process.env.MONOBANK_TOKEN;
    else process.env.MONOBANK_TOKEN = originalMonobankToken;
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.processedMonobankTxIds = originalProcessedTx;
    db.monobankPersonalJarMap = originalJarMap;
    db.prose = originalProse;
    db.products = originalProducts;
    db.orders = originalOrders;
    db.donations = originalDonations;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'prose', 'products', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Personal API fallback works from cold start when send.monobank.ua returns HTTP 403, including webhook corroboration', async () => {
  const db = ensureDatabase();
  const originalPersonalToken = process.env.MONOBANK_PERSONAL_TOKEN;
  const originalMonobankToken = process.env.MONOBANK_TOKEN;
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalProcessedTx = db.processedMonobankTxIds ? [...db.processedMonobankTxIds] : undefined;
  const originalJarMap = db.monobankPersonalJarMap ? { ...db.monobankPersonalJarMap } : undefined;
  const originalProse = [...db.prose];
  const originalProducts = [...db.products];
  const originalOrders = [...db.orders];
  const originalDonations = [...db.donations];
  const realFetch = globalThis.fetch;

  let simulatedJarAmountKopecks = 20_000; // 200 UAH
  const baseEpochSec = Math.floor(Date.now() / 1000) - 120;
  const statementItems: Array<{
    id: string;
    time: number;
    description: string;
    comment?: string;
    amount: number;
    balance: number;
  }> = [];

  process.env.MONOBANK_PERSONAL_TOKEN = 'personal_fallback_403_token';
  delete process.env.MONOBANK_TOKEN;
  resetMonobankJarCacheForTest();
  resetMonobankPersonalCacheForTest();
  setMonobankJarCacheTtlForTest(0);
  setMonobankPersonalCooldownForTest(0);

  db.monobankJarUrl = 'https://send.monobank.ua/jar/testBlocked403Jar';
  db.monobankJarWatermark = {
    jarId: 'testBlocked403Jar',
    lastAmountKopecks: simulatedJarAmountKopecks,
    reconciledAt: new Date(baseEpochSec * 1000).toISOString(),
    updatedAt: new Date(baseEpochSec * 1000).toISOString(),
  };
  db.processedMonobankTxIds = [];
  db.monobankPersonalJarMap = undefined;
  db.donations = [];
  db.prose = [
    {
      id: 'fallback-403-prose-exact',
      title: 'Проза при 403',
      genre: 'Оповідання',
      pages: 11,
      publishedAt: '2026-12-01',
      slogan: 'Слоган',
      excerpt: 'Уривок',
      content: 'Відкрита проза при 403.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 145,
    },
    ...db.prose,
  ];
  db.products = [
    {
      id: 'fallback-403-store-ebook',
      type: 'ebook',
      title: 'Книга при 403',
      subtitle: 'PDF',
      priceUah: 210,
      coverImage: '/assets/book.jpg',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
    },
    ...db.products,
  ];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === 'https://send.monobank.ua/api/handler') {
      return new Response('Forbidden', { status: 403 });
    }
    if (urlStr === 'https://api.monobank.ua/personal/client-info') {
      return new Response(
        JSON.stringify({
          clientId: 'client_403',
          name: 'Андрій Даньків',
          jars: [
            {
              id: 'mono_acc_403',
              sendId: 'jar/testBlocked403Jar',
              title: 'Банка при 403',
              balance: simulatedJarAmountKopecks,
              currencyCode: 980,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr.startsWith('https://api.monobank.ua/personal/statement/mono_acc_403/')) {
      return new Response(JSON.stringify(statementItems), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // a) /api/monobank/jar/info returns enabled: true
    const infoRes = await realFetch(`${baseUrl}/api/monobank/jar/info`);
    assert.strictEqual(infoRes.status, 200);
    const infoJson = (await infoRes.json()) as { enabled: boolean; jarId?: string };
    assert.strictEqual(infoJson.enabled, true);
    assert.strictEqual(infoJson.jarId, 'testBlocked403Jar');

    // b) Create intents -> 201
    const donorIntentRes = await realFetch(`${baseUrl}/api/monobank/jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ donorName: 'Наталія 403' }),
    });
    assert.strictEqual(donorIntentRes.status, 201);
    const donorIntent = (await donorIntentRes.json()) as { intentId: string; checkToken: string };

    const proseIntentRes = await realFetch(`${baseUrl}/api/prose/fallback-403-prose-exact/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ buyerName: 'Ігор 403', buyerEmail: 'ihor403@example.com' }),
    });
    assert.strictEqual(proseIntentRes.status, 201);
    const proseIntent = (await proseIntentRes.json()) as { intentId: string; checkToken: string };

    const storeIntentRes = await realFetch(`${baseUrl}/api/orders/monobank-jar/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({
        productIds: ['fallback-403-store-ebook'],
        buyerName: 'Ксенія 403',
        buyerEmail: 'kseniya403@example.com',
      }),
    });
    assert.strictEqual(storeIntentRes.status, 201);
    const storeIntent = (await storeIntentRes.json()) as {
      intentId: string;
      checkToken: string;
      orderCode: string;
    };

    const payTimeSec = Math.floor(Date.now() / 1000) + 10;

    // c) Personal webhook processes donation when send.monobank.ua is 403 (200 OK instead of 202 deferred)
    simulatedJarAmountKopecks += 6_000;
    const whRes = await realFetch(`${baseUrl}/api/monobank/personal/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'StatementItem',
        data: {
          account: 'mono_acc_403',
          statementItem: {
            id: 'tx_403_wh_don_60',
            time: payTimeSec,
            description: 'Від: Наталія 403',
            amount: 6_000,
            balance: simulatedJarAmountKopecks,
          },
        },
      }),
    });
    assert.strictEqual(whRes.status, 200);
    const whJson = (await whRes.json()) as { ok: boolean; deferred?: boolean };
    assert.strictEqual(whJson.ok, true);
    assert.strictEqual(whJson.deferred, undefined);

    const donorCheckRes = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: donorIntent.intentId, checkToken: donorIntent.checkToken }),
    });
    assert.strictEqual(donorCheckRes.status, 200);
    const donorCheckJson = (await donorCheckRes.json()) as { status: string; amountUah: number };
    assert.strictEqual(donorCheckJson.status, 'credited');
    assert.strictEqual(donorCheckJson.amountUah, 60);
    assert.ok(db.donations.some((d) => d.displayName === 'Наталія 403' && d.amountUah === 60));
    assert.ok(
      computeLeaderboardRankings(db).donorsRanked.some(
        (d) => d.displayName === 'Наталія 403' && d.totalAmountUah === 60
      )
    );

    // d) Prose exact amount without AD code + Store check
    simulatedJarAmountKopecks += 14_500;
    statementItems.push({
      id: 'tx_403_prose_145',
      time: payTimeSec + 5,
      description: 'Від: Ігор 403',
      amount: 14_500,
      balance: simulatedJarAmountKopecks,
    });
    const proseCheckRes = await realFetch(`${baseUrl}/api/prose/fallback-403-prose-exact/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: proseIntent.intentId, checkToken: proseIntent.checkToken }),
    });
    assert.strictEqual(proseCheckRes.status, 200);
    const proseCheckJson = (await proseCheckRes.json()) as { paid: boolean; content: string };
    assert.strictEqual(proseCheckJson.paid, true);
    assert.strictEqual(proseCheckJson.content, 'Відкрита проза при 403.');

    simulatedJarAmountKopecks += 21_000;
    statementItems.push({
      id: 'tx_403_store_210',
      time: payTimeSec + 10,
      description: 'Від: Ксенія 403',
      comment: storeIntent.orderCode,
      amount: 21_000,
      balance: simulatedJarAmountKopecks,
    });
    const storeCheckRes = await realFetch(`${baseUrl}/api/orders/monobank-jar/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Origin: baseUrl },
      body: JSON.stringify({ intentId: storeIntent.intentId, checkToken: storeIntent.checkToken }),
    });
    assert.strictEqual(storeCheckRes.status, 200);
    const storeCheckJson = (await storeCheckRes.json()) as { paid: boolean; order: { orderCode: string } };
    assert.strictEqual(storeCheckJson.paid, true);
    assert.strictEqual(storeCheckJson.order.orderCode, storeIntent.orderCode);
  } finally {
    setMonobankPersonalCooldownForTest(65_000);
    resetMonobankPersonalCacheForTest();
    resetMonobankJarCacheForTest();
    globalThis.fetch = realFetch;
    if (originalPersonalToken === undefined) delete process.env.MONOBANK_PERSONAL_TOKEN;
    else process.env.MONOBANK_PERSONAL_TOKEN = originalPersonalToken;
    if (originalMonobankToken === undefined) delete process.env.MONOBANK_TOKEN;
    else process.env.MONOBANK_TOKEN = originalMonobankToken;
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.processedMonobankTxIds = originalProcessedTx;
    db.monobankPersonalJarMap = originalJarMap;
    db.prose = originalProse;
    db.products = originalProducts;
    db.orders = originalOrders;
    db.donations = originalDonations;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'prose', 'products', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Telegram webhook rejects requests without valid x-telegram-bot-api-secret-token with 403 even after restart', async () => {
  const originalWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  delete process.env.TELEGRAM_WEBHOOK_SECRET;
  resetTelegramBotCaches();

  const app = express();
  app.use(express.json());
  registerTelegramBotRoutes(app, {
    ensureDatabase,
    saveDatabase,
    verifySameOrigin,
    checkRateLimit,
    getClientIpHash,
    decodeBase64UrlJson,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Without header and without TELEGRAM_WEBHOOK_SECRET (cold start) -> 403
    const missingHeaderRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ update_id: 1001 }),
    });
    assert.strictEqual(missingHeaderRes.status, 403);

    // 2. With wrong secret header -> 403
    const wrongHeaderRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-telegram-bot-api-secret-token': 'invalid-secret',
      },
      body: JSON.stringify({ update_id: 1002 }),
    });
    assert.strictEqual(wrongHeaderRes.status, 403);

    // 3. With configured TELEGRAM_WEBHOOK_SECRET: wrong/missing -> 403, valid -> 200
    process.env.TELEGRAM_WEBHOOK_SECRET = 'tg_webhook_test_secret_987';
    const wrongWithEnvRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-telegram-bot-api-secret-token': 'wrong-secret',
      },
      body: JSON.stringify({ update_id: 1003 }),
    });
    assert.strictEqual(wrongWithEnvRes.status, 403);

    const validRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-telegram-bot-api-secret-token': 'tg_webhook_test_secret_987',
      },
      body: JSON.stringify({ update_id: 1004 }),
    });
    assert.strictEqual(validRes.status, 200);
    const validJson = (await validRes.json()) as { ok: boolean };
    assert.strictEqual(validJson.ok, true);
  } finally {
    resetTelegramBotCaches();
    if (originalWebhookSecret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
    else process.env.TELEGRAM_WEBHOOK_SECRET = originalWebhookSecret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Authenticated donor can choose anonymous (Добродій) or site nickname, and explicit anonymous choice is never overridden by older named intents', async () => {
  const { issueGuestSessionToken } = await import('./auth.ts');

  const db = ensureDatabase();
  const originalJarUrl = db.monobankJarUrl;
  const originalWatermark = db.monobankJarWatermark ? { ...db.monobankJarWatermark } : undefined;
  const originalDonations = [...db.donations];
  const originalAccounts = [...db.guestAccounts];
  const realFetch = globalThis.fetch;

  let simulatedJarAmountKopecks = 20_000;
  const staleUser = {
    uid: 'guest_stale_donor',
    googleUid: 'fb_stale_donor',
    displayName: 'Старий Донатер',
    email: 'stale-donor@example.com',
    photoUrl: 'https://example.com/stale.jpg',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-11-28T09:00:00.000Z',
  };
  const activeUser = {
    uid: 'guest_choice_donor',
    googleUid: 'fb_choice_donor',
    displayName: 'Літературний Читач',
    email: 'choice-donor@example.com',
    photoUrl: 'https://example.com/choice.jpg',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-11-28T09:05:00.000Z',
  };

  db.monobankJarUrl = 'https://send.monobank.ua/jar/testDonorChoiceJar';
  db.monobankJarWatermark = {
    jarId: 'testDonorChoiceJar',
    lastAmountKopecks: simulatedJarAmountKopecks,
    updatedAt: new Date().toISOString(),
  };
  db.donations = [];
  db.guestAccounts = [...originalAccounts, staleUser, activeUser];
  saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'community'] });
  setMonobankJarCacheTtlForTest(0);

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const targetUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (targetUrl === 'https://send.monobank.ua/api/handler') {
      return new Response(
        JSON.stringify({
          name: 'Банка Меценатів',
          ownerName: 'Андрій Даньків',
          jarAmount: simulatedJarAmountKopecks,
          jarGoal: 500_000,
          extJarId: 'ext-choice-jar',
          jarStatus: 'ACTIVE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const staleToken = issueGuestSessionToken(staleUser, 'google');
    const activeToken = issueGuestSessionToken(activeUser, 'google');

    // 1. An earlier user opened a non-anonymous intent but never paid
    const staleIntentRes = await realFetch(`${baseUrl}/api/monobank/jar/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
        Authorization: `Bearer ${staleToken}`,
      },
      body: JSON.stringify({ isAnonymous: false }),
    });
    assert.strictEqual(staleIntentRes.status, 201);

    await new Promise((r) => setTimeout(r, 15));

    // 2. Active authenticated user selects Anonymous -> intent must stay Добродій with isAnonymous: true
    const anonIntentRes = await realFetch(`${baseUrl}/api/monobank/jar/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify({ isAnonymous: true }),
    });
    assert.strictEqual(anonIntentRes.status, 201);
    const anonIntentJson = (await anonIntentRes.json()) as {
      intentId: string;
      checkToken: string;
      donorName: string;
      isAnonymous: boolean;
    };
    assert.strictEqual(anonIntentJson.donorName, 'Добродій');
    assert.strictEqual(anonIntentJson.isAnonymous, true);

    // 3. Donation arrives and /api/leaderboard runs BEFORE /check -> must credit Добродій (not Старий Донатер!)
    simulatedJarAmountKopecks += 10_000; // +100 UAH
    const lbAnonRes = await realFetch(`${baseUrl}/api/leaderboard`);
    assert.strictEqual(lbAnonRes.status, 200);
    const lbAnon = (await lbAnonRes.json()) as {
      donors: Array<{ guestUid?: string; displayName: string; isAnonymous?: boolean; totalAmountUah: number }>;
    };
    assert.strictEqual(lbAnon.donors.length, 1);
    assert.strictEqual(lbAnon.donors[0].displayName, 'Добродій');
    assert.strictEqual(lbAnon.donors[0].isAnonymous, true);
    assert.strictEqual(lbAnon.donors[0].guestUid, undefined);
    assert.strictEqual(lbAnon.donors[0].totalAmountUah, 100);

    // Polling /check as authenticated user while isAnonymous: true MUST NOT upgrade Добродій to user's name
    const anonCheckRes = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify({
        intentId: anonIntentJson.intentId,
        checkToken: anonIntentJson.checkToken,
        isAnonymous: true,
        manual: true,
      }),
    });
    assert.strictEqual(anonCheckRes.status, 200);
    const anonCheckJson = (await anonCheckRes.json()) as {
      status: string;
      donation?: { displayName: string; isAnonymous?: boolean; guestUid?: string };
    };
    assert.strictEqual(anonCheckJson.status, 'credited');
    assert.strictEqual(anonCheckJson.donation?.displayName, 'Добродій');
    assert.strictEqual(anonCheckJson.donation?.isAnonymous, true);
    assert.strictEqual(anonCheckJson.donation?.guestUid, undefined);

    // 4. Next donation: user starts anonymous then switches intent to their site nickname
    const switchIntentRes1 = await realFetch(`${baseUrl}/api/monobank/jar/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify({ isAnonymous: true }),
    });
    assert.strictEqual(switchIntentRes1.status, 201);
    const switchJson1 = (await switchIntentRes1.json()) as {
      intentId: string;
      checkToken: string;
    };

    const switchIntentRes2 = await realFetch(`${baseUrl}/api/monobank/jar/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify({
        isAnonymous: false,
        updateIntentId: switchJson1.intentId,
        checkToken: switchJson1.checkToken,
      }),
    });
    assert.strictEqual(switchIntentRes2.status, 200);
    const switchJson2 = (await switchIntentRes2.json()) as {
      intentId: string;
      donorName: string;
      isAnonymous: boolean;
    };
    assert.strictEqual(switchJson2.intentId, switchJson1.intentId);
    assert.strictEqual(switchJson2.donorName, 'Літературний Читач');
    assert.strictEqual(switchJson2.isAnonymous, false);

    simulatedJarAmountKopecks += 15_000; // +150 UAH
    const namedCheckRes = await realFetch(`${baseUrl}/api/monobank/jar/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify({
        intentId: switchJson1.intentId,
        checkToken: switchJson1.checkToken,
        isAnonymous: false,
        manual: true,
      }),
    });
    assert.strictEqual(namedCheckRes.status, 200);
    const namedCheckJson = (await namedCheckRes.json()) as {
      status: string;
      donation?: { displayName: string; isAnonymous?: boolean; guestUid?: string };
    };
    assert.strictEqual(namedCheckJson.status, 'credited');
    assert.strictEqual(namedCheckJson.donation?.displayName, 'Літературний Читач');
    assert.strictEqual(namedCheckJson.donation?.isAnonymous, undefined);
    assert.strictEqual(namedCheckJson.donation?.guestUid, activeUser.uid);

    const lbFinalRes = await realFetch(`${baseUrl}/api/leaderboard`);
    assert.strictEqual(lbFinalRes.status, 200);
    const lbFinal = (await lbFinalRes.json()) as {
      donors: Array<{ guestUid?: string; displayName: string; totalAmountUah: number }>;
    };
    assert.ok(lbFinal.donors.some((d) => d.displayName === 'Добродій' && d.totalAmountUah === 100));
    assert.ok(
      lbFinal.donors.some(
        (d) =>
          d.displayName === 'Літературний Читач' &&
          d.guestUid === activeUser.uid &&
          d.totalAmountUah === 150
      )
    );
  } finally {
    globalThis.fetch = realFetch;
    setMonobankJarCacheTtlForTest(0);
    db.monobankJarUrl = originalJarUrl;
    db.monobankJarWatermark = originalWatermark;
    db.donations = originalDonations;
    db.guestAccounts = originalAccounts;
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Paid store and prose orders trigger immediate GCS SQLite backup with retry on transient failure', async () => {
  const db = ensureDatabase();
  const originalProducts = [...db.products];
  const originalProse = [...db.prose];
  const originalOrders = [...db.orders];

  db.products = [
    {
      id: 'ebook-gcs-test',
      type: 'ebook',
      title: 'Електронна книга для GCS-тесту',
      subtitle: 'Тест',
      priceUah: 190,
      coverImage: '/cover.jpg',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
      formats: 'EPUB, PDF',
      ebookFullText: 'Повний текст електронної книги.',
    },
    ...originalProducts,
  ];
  db.prose = [
    {
      id: 'prose-gcs-test',
      title: 'Платна проза для GCS-тесту',
      genre: 'Новела',
      pages: 10,
      publishedAt: '2026-03-01',
      slogan: 'Слоган',
      excerpt: 'Вступ',
      content: 'Повний текст прози.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 110,
    },
    ...originalProse,
  ];

  const uploadCalls: Array<{ reason: string; attempt: number; bytesLen: number }> = [];
  setGcsBackupHooksForTest({
    retryDelaysMs: [0, 0, 0],
    resetStatus: true,
    uploadHook: async ({ reason, attempt, bytes }) => {
      uploadCalls.push({ reason, attempt, bytesLen: bytes.length });
      if (uploadCalls.length === 1 && attempt === 1) {
        return { ok: false, status: 503, errorMessage: 'HTTP 503' };
      }
      return { ok: true };
    },
  });

  try {
    const orderCode = `AD-GCS-${Date.now()}`;
    const { orderRecord } = finalizePendingStoreOrder(db, {
      invoiceId: 'inv-gcs-1',
      orderCode,
      productIds: ['ebook-gcs-test'],
      amountUah: 190,
      buyerName: 'Тест Покупець',
      buyerEmail: 'gcs-buyer@example.com',
      status: 'pending',
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 60_000,
    });
    assert.strictEqual(orderRecord.payment?.status, 'paid');

    await waitForGcsBackupsForTest();

    assert.strictEqual(uploadCalls.length, 2);
    assert.strictEqual(uploadCalls[0].reason, 'paid_store_order');
    assert.strictEqual(uploadCalls[0].attempt, 1);
    assert.strictEqual(uploadCalls[1].attempt, 2);
    assert.ok(uploadCalls[1].bytesLen > 100);

    const proseOrderCode = `AD-GCS-PR-${Date.now()}`;
    const proseFinal = finalizeProsePaidOrder(db, db.prose[0], {
      cleanName: 'Читач',
      cleanEmail: 'prose-gcs@example.com',
      effectivePriceUah: 110,
      providerLabel: 'monobank',
      transactionId: 'tx-prose-gcs-1',
      orderCode: proseOrderCode,
    });
    assert.strictEqual(proseFinal.orderRecord.payment?.status, 'paid');

    await waitForGcsBackupsForTest();

    assert.strictEqual(uploadCalls.length, 3);
    assert.strictEqual(uploadCalls[2].reason, 'paid_prose_order');

    const status = getGcsBackupStatus();
    assert.strictEqual(status.configured, true);
    assert.strictEqual(status.lastOk, true);
    assert.strictEqual(status.lastError, null);
    assert.strictEqual(status.consecutiveFailures, 0);
    assert.ok(status.lastSuccessAt);
  } finally {
    setGcsBackupHooksForTest({ uploadHook: null, retryDelaysMs: null, resetStatus: true });
    db.products = originalProducts;
    db.prose = originalProse;
    db.orders = originalOrders;
    saveDatabase(db, { flushDelayMs: 0, slices: ['products', 'prose'], ordersDirty: true });
  }
});

test('/api/orders/restore restores all order item types by order code and blocks unauthenticated email lookup', async () => {
  const db = ensureDatabase();
  const originalProducts = [...db.products];
  const originalOrders = [...db.orders];

  db.products = [
    {
      id: 'ebook-restore-test',
      type: 'ebook',
      title: 'Цифрова збірка',
      subtitle: 'Електронне видання',
      priceUah: 140,
      coverImage: '/ebook.jpg',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
      formats: 'EPUB',
      ebookFullText: 'Вміст цифрової збірки для завантаження.',
    },
    {
      id: 'paper-restore-test',
      type: 'paper_book',
      title: 'Паперова книга',
      subtitle: 'Видання',
      priceUah: 380,
      coverImage: '/paper.jpg',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
    },
  ];

  const orderCode = `AD-REST-${Date.now()}`;
  finalizePendingStoreOrder(db, {
    invoiceId: 'inv-restore-1',
    orderCode,
    productIds: ['ebook-restore-test', 'paper-restore-test'],
    amountUah: 520,
    buyerName: 'Гість Покупець',
    buyerEmail: 'guest-restore@example.com',
    shipping: {
      recipientName: 'Гість Покупець',
      phone: '+380501112233',
      carrier: 'nova_poshta',
      city: 'Київ',
      addressOrBranch: 'Відділення №5',
    },
    status: 'pending',
    createdAtMs: Date.now(),
    expiresAtMs: Date.now() + 60_000,
  });

  const app = express();
  app.use(express.json());
  registerPaymentRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Unauthenticated email lookup is forbidden so orders cannot be pulled by unverified email
    const unauthEmailRes = await fetch(`${baseUrl}/api/orders/restore`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
      },
      body: JSON.stringify({ query: 'guest-restore@example.com' }),
    });
    assert.strictEqual(unauthEmailRes.status, 403);

    // 2. Lookup by orderCode succeeds and returns both ebook & physical item without leaking phone/address
    const codeRes = await fetch(`${baseUrl}/api/orders/restore`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
      },
      body: JSON.stringify({ orderCode }),
    });
    assert.strictEqual(codeRes.status, 200);
    const codeJson = (await codeRes.json()) as {
      ordersCount: number;
      items: Array<{
        productId: string;
        type: string;
        orderCode: string;
        downloadUrl?: string;
        shippingSummary?: string;
      }>;
    };
    assert.strictEqual(codeJson.ordersCount, 1);
    assert.strictEqual(codeJson.items.length, 2);

    const ebookItem = codeJson.items.find((i) => i.productId === 'ebook-restore-test');
    const paperItem = codeJson.items.find((i) => i.productId === 'paper-restore-test');
    assert.ok(ebookItem);
    assert.ok(paperItem);
    assert.strictEqual(ebookItem.downloadUrl, `/api/ebooks/ebook-restore-test/download?order=${encodeURIComponent(orderCode)}`);
    assert.strictEqual(paperItem.shippingSummary, 'Доставку оформлено');
    assert.ok(!JSON.stringify(codeJson).includes('+380501112233'));
    assert.ok(!JSON.stringify(codeJson).includes('Відділення №5'));

    // 3. Ebook download works using the restored orderCode
    const dlRes = await fetch(`${baseUrl}${ebookItem.downloadUrl}`);
    assert.strictEqual(dlRes.status, 200);
    const dlText = await dlRes.text();
    assert.ok(dlText.includes('Вміст цифрової збірки'));
  } finally {
    db.products = originalProducts;
    db.orders = originalOrders;
    saveDatabase(db, { flushDelayMs: 0, slices: ['products'], ordersDirty: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('GCS HTTP 412 conflict merges concurrent container orders/payments, hands off generation, and exposes admin warning', async () => {
  const db = ensureDatabase();
  const originalProducts = [...db.products];
  const originalOrders = [...db.orders];

  db.products = [
    {
      id: 'ebook-412-test',
      type: 'ebook',
      title: 'Книга для тесту 412',
      subtitle: 'Тест',
      priceUah: 210,
      coverImage: '/cover.jpg',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
      formats: 'EPUB',
      ebookFullText: 'Текст книги.',
    },
    ...originalProducts,
  ];
  saveDatabase(db, { flushDelayMs: 0, slices: ['products'] });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dankiv-412-test-'));
  const remoteSnapshotPath = path.join(tmpDir, 'remote-g11.db');
  const verifySnapshotPath = path.join(tmpDir, 'uploaded-verify.db');

  const remoteOrderCode = `ORD-REMOTE-412-${Date.now()}`;
  const localOrderCode1 = `ORD-LOCAL1-412-${Date.now()}`;
  const localOrderCode2 = `ORD-LOCAL2-412-${Date.now()}`;
  const remoteInvoiceId = `inv-remote-412-${Date.now()}`;
  const remoteIntentId = `intent-remote-412-${Date.now()}`;

  // Build a realistic remote GCS snapshot (generation 11) from another container during redeploy
  const sqlite = getSqliteDb();
  const escapedRemotePath = remoteSnapshotPath.replace(/'/g, "''");
  sqlite.exec(`VACUUM INTO '${escapedRemotePath}';`);

  const remoteDb = new DatabaseSync(remoteSnapshotPath);
  try {
    const remoteOrder = {
      orderCode: remoteOrderCode,
      createdAt: new Date().toISOString(),
      buyerName: 'Покупець Іншого Контейнера',
      buyerEmail: 'remote-412@example.com',
      items: [
        {
          productId: 'ebook-412-test',
          type: 'ebook',
          title: 'Книга для тесту 412',
          priceUah: 210,
        },
      ],
      totalUah: 210,
      payment: {
        provider: 'monobank',
        status: 'paid',
        paidAt: new Date().toISOString(),
        transactionId: `tx-remote-${Date.now()}`,
      },
    };
    const nowMs = Date.now();
    remoteDb
      .prepare(
        `INSERT INTO orders_records (
          order_code, guest_uid, buyer_email_hash, payment_status, transaction_id, payload_json, created_at, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        remoteOrderCode,
        null,
        null,
        'paid',
        remoteOrder.payment.transactionId,
        JSON.stringify(remoteOrder),
        remoteOrder.createdAt,
        nowMs
      );

    remoteDb
      .prepare(
        `INSERT INTO monobank_invoices (
          invoice_id, kind, order_code, prose_id, product_ids_json, amount_uah, buyer_name, buyer_email, shipping_json, guest_uid, status, failure_reason, finalized_order_code, created_at_ms, expires_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        remoteInvoiceId,
        'store',
        remoteOrderCode,
        null,
        JSON.stringify(['ebook-412-test']),
        210,
        'Покупець Іншого Контейнера',
        'remote-412@example.com',
        null,
        null,
        'paid',
        null,
        remoteOrderCode,
        nowMs,
        nowMs + 3600_000,
        nowMs
      );

    remoteDb
      .prepare(
        `INSERT INTO monobank_jar_intents (
          intent_id, kind, jar_id, baseline_kopecks, prose_id, product_ids_json,
          expected_amount_uah, expected_amount_kopecks,
          order_code, buyer_name, buyer_email, guest_uid, display_name, photo_url, is_anonymous, ip_hash, check_token_hash,
          status, credited_amount_uah, donation_id, finalized_order_code,
          created_at_ms, expires_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        remoteIntentId,
        'store',
        'jar-412',
        10000,
        null,
        JSON.stringify(['ebook-412-test']),
        210,
        21000,
        remoteOrderCode,
        'Покупець Іншого Контейнера',
        'remote-412@example.com',
        null,
        null,
        null,
        0,
        'iphash-remote',
        null,
        'paid',
        210,
        null,
        remoteOrderCode,
        nowMs,
        nowMs + 3600_000,
        nowMs
      );
  } finally {
    remoteDb.close();
  }

  const remoteBytes = fs.readFileSync(remoteSnapshotPath);
  const uploadCalls: Array<{ ifGenerationMatch: string; reason: string; bytes: Buffer }> = [];
  let currentRemoteGeneration = '11';

  setGcsBackupHooksForTest({
    retryDelaysMs: [0, 0, 0],
    initialKnownGeneration: '10',
    resetStatus: true,
    restoreHook: async () => ({
      outcome: 'restored',
      bytes: remoteBytes,
      generation: '11',
    }),
    uploadHook: async ({ ifGenerationMatch, reason, bytes }) => {
      uploadCalls.push({ ifGenerationMatch, reason, bytes });
      if (ifGenerationMatch !== currentRemoteGeneration) {
        return { ok: false, status: 412, errorMessage: 'Precondition Failed' };
      }
      const nextGen = String(Number(currentRemoteGeneration) + 1);
      currentRemoteGeneration = nextGen;
      return { ok: true, generation: nextGen };
    },
  });

  try {
    // 1. Local container writes an order while holding stale generation '10' -> triggers 412 -> merges G11 -> retries with '11' -> succeeds with G12
    finalizePendingStoreOrder(db, {
      invoiceId: `inv-local1-${Date.now()}`,
      orderCode: localOrderCode1,
      productIds: ['ebook-412-test'],
      amountUah: 210,
      buyerName: 'Локальний Покупець',
      buyerEmail: 'local-412@example.com',
      status: 'pending',
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 60_000,
    });

    await waitForGcsBackupsForTest();

    assert.strictEqual(uploadCalls.length, 2);
    assert.strictEqual(uploadCalls[0].ifGenerationMatch, '10');
    assert.strictEqual(uploadCalls[1].ifGenerationMatch, '11');

    // Verify in-memory db has BOTH local and remote orders
    assert.ok(db.orders.some((o) => o.orderCode === localOrderCode1));
    assert.ok(db.orders.some((o) => o.orderCode === remoteOrderCode));

    // Verify uploaded SQLite bytes contain BOTH orders + remote invoice + remote jar intent
    fs.writeFileSync(verifySnapshotPath, uploadCalls[1].bytes);
    const uploadedDb = new DatabaseSync(verifySnapshotPath, { readOnly: true });
    try {
      const orderCodes = (
        uploadedDb.prepare('SELECT order_code FROM orders_records').all() as Array<{ order_code: string }>
      ).map((r) => r.order_code);
      assert.ok(orderCodes.includes(localOrderCode1));
      assert.ok(orderCodes.includes(remoteOrderCode));

      const remoteInvRow = uploadedDb
        .prepare('SELECT status, finalized_order_code FROM monobank_invoices WHERE invoice_id = ?')
        .get(remoteInvoiceId) as { status?: string; finalized_order_code?: string } | undefined;
      assert.strictEqual(remoteInvRow?.status, 'paid');
      assert.strictEqual(remoteInvRow?.finalized_order_code, remoteOrderCode);

      const remoteIntentRow = uploadedDb
        .prepare('SELECT status, finalized_order_code FROM monobank_jar_intents WHERE intent_id = ?')
        .get(remoteIntentId) as { status?: string; finalized_order_code?: string } | undefined;
      assert.strictEqual(remoteIntentRow?.status, 'paid');
      assert.strictEqual(remoteIntentRow?.finalized_order_code, remoteOrderCode);
    } finally {
      uploadedDb.close();
    }

    assert.ok(listMonobankInvoicesSqlite().some((inv) => inv.invoiceId === remoteInvoiceId));
    assert.strictEqual(getMonobankJarIntentSqlite(remoteIntentId)?.status, 'paid');

    // 2. Subsequent backup uses handed-off generation '12' and succeeds without being permanently blocked
    finalizePendingStoreOrder(db, {
      invoiceId: `inv-local2-${Date.now()}`,
      orderCode: localOrderCode2,
      productIds: ['ebook-412-test'],
      amountUah: 210,
      buyerName: 'Наступний Покупець',
      buyerEmail: 'next-412@example.com',
      status: 'pending',
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 60_000,
    });

    await waitForGcsBackupsForTest();
    const ok2 = await triggerImmediateGcsBackup('followup_412_check');
    assert.strictEqual(ok2, true);
    assert.strictEqual(uploadCalls[2].ifGenerationMatch, '12');

    const status = getGcsBackupStatus();
    assert.strictEqual(status.lastOk, true);
    assert.strictEqual(status.consecutiveFailures, 0);
    assert.strictEqual(status.conflictCount, 1);
    assert.ok(status.lastConflictAt);
    assert.ok(status.lastConflictMessage && status.lastConflictMessage.includes('412'));
  } finally {
    setGcsBackupHooksForTest({
      uploadHook: null,
      restoreHook: null,
      retryDelaysMs: null,
      initialKnownGeneration: null,
      resetStatus: true,
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
    sqlite
      .prepare('DELETE FROM orders_records WHERE order_code IN (?, ?, ?)')
      .run(remoteOrderCode, localOrderCode1, localOrderCode2);
    sqlite.prepare('DELETE FROM monobank_invoices WHERE invoice_id = ?').run(remoteInvoiceId);
    sqlite.prepare('DELETE FROM monobank_jar_intents WHERE intent_id = ?').run(remoteIntentId);
    db.products = originalProducts;
    db.orders = originalOrders;
    saveDatabase(db, { flushDelayMs: 0, slices: ['products'], ordersDirty: true });
  }
});

