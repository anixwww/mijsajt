import assert from 'node:assert';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import express, { type Request } from 'express';
import { ensureDatabase, saveDatabase } from './db.ts';
import { setReceiptMailerTestTransport, type ReceiptDispatchPayload } from './mailer.ts';
import { registerPaymentRoutes, setMonobankJarCacheTtlForTest } from './payments.ts';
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


