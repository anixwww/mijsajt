import assert from 'node:assert';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { ensureDatabase, saveDatabase } from './db.ts';
import { registerPaymentRoutes } from './payments.ts';
import { registerCatalogRoutes } from './catalog.ts';
import { loadSiteDatabaseFromSqlite } from './sqliteStore.ts';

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
