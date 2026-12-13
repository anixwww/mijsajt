import assert from 'node:assert';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { ensureDatabase, visitorIpSet } from './db.ts';
import {
  CATALOG_TEXT_MAX_CHARS,
  computeLeaderboardRankings,
  enrichProseForPublic,
  registerCatalogRoutes,
  truncateBlogForCatalog,
  truncatePoemForCatalog,
} from './catalog.ts';
import type { BlogPost, Poem } from '../src/types.ts';
import { INITIAL_DATABASE, type RawProseWork } from './seedData.ts';

function createBasePoem(content: string): Poem {
  return {
    id: 'poem-test-1',
    title: 'Тестовий вірш',
    cycle: 'Цикл',
    year: 2025,
    excerpt: 'Уривок',
    content,
    viewsCount: 10,
    ratingAverage: 4.8,
    ratingCount: 5,
    userRating: null,
    reviews: [],
  };
}

function createBasePost(content: string): BlogPost {
  return {
    id: 'blog-test-1',
    title: 'Тестовий допис',
    category: 'Нотатки',
    publishedAt: '2025-05-01',
    readingMinutes: 3,
    excerpt: 'Короткий опис',
    content,
    viewsCount: 7,
  };
}

test('truncatePoemForCatalog keeps short poems untouched and truncates long poems', () => {
  const shortPoem = createBasePoem('Короткий рядок\nДругий рядок');
  const shortResult = truncatePoemForCatalog(shortPoem);
  assert.strictEqual(shortResult.content, shortPoem.content);
  assert.strictEqual(shortResult.contentTruncated, undefined);

  const longContent = Array.from({ length: 14 }, (_, idx) => `Рядок ${idx + 1}: тихий вечір над ставом лягає на воду`).join('\n');
  assert.ok(longContent.length > CATALOG_TEXT_MAX_CHARS);

  const longPoem = createBasePoem(longContent);
  const truncated = truncatePoemForCatalog(longPoem);
  assert.strictEqual(truncated.contentTruncated, true);
  assert.ok(truncated.content.endsWith('…'));
  assert.ok(truncated.content.length < longContent.length);
  assert.ok(truncated.content.length <= CATALOG_TEXT_MAX_CHARS);
});

test('truncateBlogForCatalog preserves blog-media directives while truncating prose body', () => {
  const longProse = Array.from(
    { length: 8 },
    (_, idx) => `Абзац ${idx + 1} із роздумами про літературу, тишу осіннього саду та роботу над текстом.`
  ).join(' ');
  const mediaDirective = ':::blog-media {"type":"image","url":"/uploads/sample.webp"} :::';
  const post = createBasePost(`${longProse}\n${mediaDirective}`);

  const truncated = truncateBlogForCatalog(post);
  assert.strictEqual(truncated.contentTruncated, true);
  assert.ok(truncated.content.includes('…'));
  assert.ok(truncated.content.includes(mediaDirective));
  assert.ok(truncated.content.length < post.content.length);
});

test('enrichProseForPublic omits full prose content in catalog mode and enforces lock for paid/auth works', () => {
  const db = ensureDatabase();
  const publicWork: RawProseWork = {
    id: 'prose-public-1',
    title: 'Відкрите оповідання',
    genre: 'Оповідання',
    pages: 4,
    publishedAt: '2025-05-01',
    slogan: 'Слоган',
    excerpt: 'Уривок оповідання',
    content: 'Повний текст першого розділу оповідання з багатьма подробицями.',
    chapters: [
      {
        id: 'ch-1',
        title: 'Розділ 1',
        publishedAt: '2025-05-01',
        content: 'Докладний зміст розділу.',
      },
    ],
    accessMode: 'public',
  };

  const catalogView = enrichProseForPublic(publicWork, db, 'ip', false, false);
  assert.strictEqual(catalogView.content, '');
  assert.strictEqual(catalogView.chapters?.[0]?.content, '');
  assert.strictEqual(catalogView.isLocked, false);

  const fullView = enrichProseForPublic(publicWork, db, 'ip', false, true);
  assert.strictEqual(fullView.content, publicWork.content);
  assert.strictEqual(fullView.chapters?.[0]?.content, publicWork.chapters?.[0]?.content);

  const paidWork: RawProseWork = {
    ...publicWork,
    id: 'prose-paid-1',
    accessMode: 'paid',
    isPaid: true,
    priceUah: 150,
  };
  const lockedView = enrichProseForPublic(paidWork, db, 'ip', false, true);
  assert.strictEqual(lockedView.isLocked, true);
  assert.strictEqual(lockedView.content, '');
  assert.ok(typeof lockedView.previewText === 'string' && lockedView.previewText.length > 0);
});

test('Public catalog, read endpoints, and cache headers work end-to-end', async () => {
  const db = ensureDatabase();
  const originalPoems = [...db.poems];
  const originalBlog = [...db.blog];

  const longPoemText = Array.from({ length: 16 }, (_, idx) => `Строфа ${idx + 1}: вітер гойдає траву на схилі пагорба`).join('\n');
  const longBlogText = Array.from({ length: 10 }, (_, idx) => `Нотатка ${idx + 1} про книгу, чорновик і довгі прогулянки містом.`).join(' ');

  db.poems = [
    {
      id: 'unit-poem-long',
      title: 'Довгий вірш',
      cycle: 'Тест',
      year: 2026,
      excerpt: 'Коротко',
      content: longPoemText,
    },
  ];
  db.blog = [
    {
      id: 'unit-blog-long',
      title: 'Довгий допис',
      category: 'Есеї',
      publishedAt: '2026-01-10',
      readingMinutes: 4,
      excerpt: 'Есе',
      content: longBlogText,
    },
  ];

  const app = express();
  registerCatalogRoutes(app);
  const server = http.createServer(app);

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const homeRes = await fetch(`${baseUrl}/api/home`);
    assert.strictEqual(homeRes.status, 200);
    assert.strictEqual(homeRes.headers.get('cache-control'), 'public, max-age=60, stale-while-revalidate=300');

    const catalogRes = await fetch(`${baseUrl}/api/catalog`);
    assert.strictEqual(catalogRes.status, 200);
    assert.strictEqual(catalogRes.headers.get('cache-control'), 'public, max-age=60, stale-while-revalidate=300');
    const catalogVary = catalogRes.headers.get('vary') || '';
    assert.strictEqual(/Authorization/i.test(catalogVary), false);
    assert.strictEqual(/Cookie/i.test(catalogVary), false);
    const catalogEtag = catalogRes.headers.get('etag');
    assert.ok(catalogEtag && catalogEtag.startsWith('W/"cat-pub-'));

    const catalogJson = (await catalogRes.json()) as {
      poems: Poem[];
      blog: BlogPost[];
      prose: Array<{ content: string }>;
    };
    assert.strictEqual(catalogJson.poems[0].contentTruncated, true);
    assert.ok(catalogJson.poems[0].content.length < longPoemText.length);
    assert.strictEqual(catalogJson.blog[0].contentTruncated, true);
    assert.ok(catalogJson.blog[0].content.length < longBlogText.length);
    for (const work of catalogJson.prose) {
      assert.strictEqual(work.content, '');
    }

    const notModifiedRes = await fetch(`${baseUrl}/api/catalog`, {
      headers: { 'If-None-Match': catalogEtag },
    });
    assert.strictEqual(notModifiedRes.status, 304);

    // Anonymous /api/catalog/me returns private no-store unauthenticated payload
    const anonMeRes = await fetch(`${baseUrl}/api/catalog/me`);
    assert.strictEqual(anonMeRes.status, 200);
    assert.match(anonMeRes.headers.get('cache-control') || '', /private/i);
    assert.match(anonMeRes.headers.get('cache-control') || '', /no-store/i);
    assert.match(anonMeRes.headers.get('vary') || '', /Authorization/i);
    const anonMeJson = (await anonMeRes.json()) as {
      authenticated: boolean;
      isAuthorized: boolean;
      likedPoemIds: string[];
    };
    assert.strictEqual(anonMeJson.authenticated, false);
    assert.strictEqual(anonMeJson.isAuthorized, false);
    assert.deepStrictEqual(anonMeJson.likedPoemIds, []);

    const poemReadRes = await fetch(`${baseUrl}/api/poems/unit-poem-long/read`);
    assert.strictEqual(poemReadRes.status, 200);
    assert.strictEqual(poemReadRes.headers.get('cache-control'), 'public, max-age=60, stale-while-revalidate=300');
    const poemReadJson = (await poemReadRes.json()) as { id: string; content: string };
    assert.strictEqual(poemReadJson.content, longPoemText);

    const blogReadRes = await fetch(`${baseUrl}/api/blog/unit-blog-long/read`);
    assert.strictEqual(blogReadRes.status, 200);
    assert.strictEqual(blogReadRes.headers.get('cache-control'), 'public, max-age=60, stale-while-revalidate=300');
    const blogReadJson = (await blogReadRes.json()) as { id: string; content: string };
    assert.strictEqual(blogReadJson.content, longBlogText);

    const missingRes = await fetch(`${baseUrl}/api/poems/does-not-exist/read`);
    assert.strictEqual(missingRes.status, 404);
  } finally {
    db.poems = originalPoems;
    db.blog = originalBlog;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Authenticated /api/catalog/me returns user likes and ratings while /api/catalog remains public', async () => {
  const { issueGuestSessionToken } = await import('./auth.ts');
  const db = ensureDatabase();
  const originalPoems = [...db.poems];
  const originalProse = [...db.prose];
  const originalProducts = [...db.products];
  const originalAccounts = [...db.guestAccounts];
  const originalPoemVotes = { ...db.poemVotes };
  const originalProseVotes = { ...db.proseVotes };
  const originalProductVotes = { ...db.productVotes };

  const testAccount = {
    uid: 'guest_me_test_1',
    googleUid: 'fb_me_test_1',
    displayName: 'Ольга',
    email: 'olga@example.com',
    likedPoemIds: ['poem-me-1'],
    purchasesCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  db.poems = [
    {
      id: 'poem-me-1',
      title: 'Тестовий вірш',
      cycle: 'Тест',
      year: 2026,
      excerpt: '...',
      content: 'Короткий текст',
    },
  ];
  db.prose = [
    {
      id: 'prose-me-auth-1',
      title: 'Закрита проза',
      genre: 'Новела',
      pages: 2,
      publishedAt: '2026-01-01',
      slogan: 'Слоган',
      excerpt: 'Уривок',
      content: 'Повний текст',
      accessMode: 'authorized',
    },
  ];
  db.products = [
    {
      id: 'prod-me-1',
      type: 'ebook',
      title: 'Книга',
      subtitle: 'Підзаголовок',
      priceUah: 100,
      coverImage: '/uploads/cover.webp',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
    },
  ];
  db.guestAccounts = [...originalAccounts, testAccount];
  db.poemVotes = { ...originalPoemVotes, 'poem-me-1': { 'u:fb_me_test_1': 4.7 } };
  db.proseVotes = { ...originalProseVotes, 'prose-me-auth-1': { 'u:fb_me_test_1': 5 } };
  db.productVotes = { ...originalProductVotes, 'prod-me-1': { 'u:fb_me_test_1': 4.5 } };

  const app = express();
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const token = issueGuestSessionToken(testAccount, 'google');

    // /api/catalog must strip personal fields even if Authorization is passed
    const publicRes = await fetch(`${baseUrl}/api/catalog`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.strictEqual(publicRes.status, 200);
    const publicJson = (await publicRes.json()) as {
      poems: Poem[];
      prose: Array<{ id: string; isLocked?: boolean; userRating: number | null }>;
    };
    assert.strictEqual(publicJson.poems[0].isLiked, false);
    assert.strictEqual(publicJson.poems[0].userRating, null);
    assert.strictEqual(publicJson.prose[0].isLocked, true);

    // /api/catalog/me returns user's personal overlay
    const meRes = await fetch(`${baseUrl}/api/catalog/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.strictEqual(meRes.status, 200);
    assert.match(meRes.headers.get('cache-control') || '', /private/i);
    assert.match(meRes.headers.get('cache-control') || '', /no-store/i);
    const meJson = (await meRes.json()) as {
      authenticated: boolean;
      isAuthorized: boolean;
      likedPoemIds: string[];
      poemUserRatings: Record<string, number>;
      proseUserRatings: Record<string, number>;
      productUserRatings: Record<string, number>;
    };
    assert.strictEqual(meJson.authenticated, true);
    assert.strictEqual(meJson.isAuthorized, true);
    assert.deepStrictEqual(meJson.likedPoemIds, ['poem-me-1']);
    assert.strictEqual(meJson.poemUserRatings['poem-me-1'], 4.7);
    assert.strictEqual(meJson.proseUserRatings['prose-me-auth-1'], 5);
    assert.strictEqual(meJson.productUserRatings['prod-me-1'], 4.5);
  } finally {
    db.poems = originalPoems;
    db.prose = originalProse;
    db.products = originalProducts;
    db.guestAccounts = originalAccounts;
    db.poemVotes = originalPoemVotes;
    db.proseVotes = originalProseVotes;
    db.productVotes = originalProductVotes;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Authenticated /api/catalog/me duplicates purchased paid prose access with live prose PDF metadata', async () => {
  const crypto = await import('node:crypto');
  const { issueGuestSessionToken } = await import('./auth.ts');
  const db = ensureDatabase();
  const originalProse = [...db.prose];
  const originalAccounts = [...db.guestAccounts];
  const originalOrders = [...db.orders];

  const account = {
    uid: 'guest_cabinet_prose_1',
    googleUid: 'fb_cabinet_prose_1',
    displayName: 'Читач',
    email: 'reader-prose@example.com',
    likedPoemIds: [],
    purchasesCount: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  const paidProse: RawProseWork = {
    id: 'prose-paid-cabinet-1',
    title: 'Платна повість (оновлена назва)',
    genre: 'Повість',
    pages: 24,
    publishedAt: '2026-02-01',
    slogan: 'Слоган',
    excerpt: 'Уривок',
    content: 'Повний текст повісті.',
    accessMode: 'paid',
    isPaid: true,
    priceUah: 180,
    pdfStorageKey: 'prose-paid-cabinet-1.pdf',
    pdfFileName: 'povist.pdf',
    pdfFileSize: 204800,
  };

  const buyerEmailHash = crypto
    .createHash('sha256')
    .update('dankiv-email-lookup-v1:reader-prose@example.com')
    .digest('hex');

  db.prose = [paidProse];
  db.guestAccounts = [...originalAccounts, account];
  db.orders = [
    ...originalOrders,
    {
      orderCode: 'AD-CAB-901',
      buyerName: 'Читач',
      buyerEmail: 'reader-prose@example.com',
      buyerEmailHash,
      totalUah: 180,
      createdAt: '2026-02-02T10:00:00.000Z',
      payment: {
        status: 'paid',
        providerLabel: 'Монобанк',
        method: 'monobank',
        transactionId: 'mb_test_901',
        paidAt: '2026-02-02T10:01:00.000Z',
      },
      items: [
        {
          productId: 'prose-paid-cabinet-1',
          proseId: 'prose-paid-cabinet-1',
          type: 'prose_access',
          title: 'Стара назва твору',
          orderCode: 'AD-CAB-901',
          purchasedAt: '2026-02-02T10:01:00.000Z',
          hasPdf: false,
        },
      ],
    },
  ];

  const app = express();
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const token = issueGuestSessionToken(account, 'google');

    const meRes = await fetch(`${baseUrl}/api/catalog/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.strictEqual(meRes.status, 200);
    const meJson = (await meRes.json()) as {
      purchasedAccess?: Array<{
        productId: string;
        proseId?: string;
        type: string;
        title: string;
        orderCode: string;
        hasPdf?: boolean;
        pdfFileName?: string;
        pdfFileSize?: number;
      }>;
    };
    assert.ok(Array.isArray(meJson.purchasedAccess));
    const entry = meJson.purchasedAccess.find((it) => it.productId === 'prose-paid-cabinet-1');
    assert.ok(entry);
    assert.strictEqual(entry.type, 'prose_access');
    assert.strictEqual(entry.proseId, 'prose-paid-cabinet-1');
    assert.strictEqual(entry.orderCode, 'AD-CAB-901');
    assert.strictEqual(entry.title, 'Платна повість (оновлена назва)');
    assert.strictEqual(entry.hasPdf, true);
    assert.strictEqual(entry.pdfFileName, 'povist.pdf');
    assert.strictEqual(entry.pdfFileSize, 204800);
  } finally {
    db.prose = originalProse;
    db.guestAccounts = originalAccounts;
    db.orders = originalOrders;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Admin accounts are excluded from activity leaderboard and never receive activityRank badges', () => {
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = 'admin-leader@example.com';

  try {
    const db = structuredClone(INITIAL_DATABASE);
    db.poems = [
      {
        id: 'poem-lb-1',
        title: 'Тест',
        cycle: 'Цикл',
        year: 2026,
        excerpt: '...',
        content: 'Текст',
      },
    ];
    db.guestAccounts = [
      {
        uid: 'guest_admin_1',
        googleUid: 'fb_admin_1',
        displayName: 'Адмін',
        email: 'admin-leader@example.com',
        likedPoemIds: ['poem-lb-1'],
        purchasesCount: 10,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        uid: 'guest_reader_1',
        googleUid: 'fb_reader_1',
        displayName: 'Читачка',
        email: 'reader@example.com',
        likedPoemIds: ['poem-lb-1'],
        purchasesCount: 0,
        createdAt: '2026-01-02T00:00:00.000Z',
      },
    ];

    const { activityRanked, lookup } = computeLeaderboardRankings(db);
    assert.strictEqual(activityRanked.some((e) => e.uid === 'guest_admin_1'), false);
    assert.strictEqual(activityRanked.length, 1);
    assert.strictEqual(activityRanked[0].uid, 'guest_reader_1');
    assert.strictEqual(activityRanked[0].rank, 1);
    assert.strictEqual(lookup.get('guest_admin_1', 'Адмін')?.activityRank, undefined);
    assert.strictEqual(lookup.get('fb_admin_1', 'Адмін')?.activityRank, undefined);
    assert.strictEqual(lookup.get('guest_reader_1', 'Читачка')?.activityRank, 1);
  } finally {
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
  }
});

test('Visitor tracking records unique human visitors for today and all time while skipping bots', async () => {
  const db = ensureDatabase();
  const originalHashes = [...db.visitorIpHashes];
  const originalRecords = [...(db.analytics.visitRecords || [])];
  db.visitorIpHashes = [];
  db.analytics.visitRecords = [];
  visitorIpSet.clear();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Bot request should not increment unique human counters
    const botRes = await fetch(`${baseUrl}/api/visitors/track`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Googlebot/2.1',
        'X-Forwarded-For': '203.0.113.10',
      },
      body: JSON.stringify({ sessionId: 'bot-s1', entrySection: 'home' }),
    });
    assert.strictEqual(botRes.status, 200);
    const botJson = (await botRes.json()) as {
      uniqueVisitors: number;
      todayUniqueVisitors: number;
      isNewVisitor: boolean;
    };
    assert.strictEqual(botJson.uniqueVisitors, 0);
    assert.strictEqual(botJson.todayUniqueVisitors, 0);
    assert.strictEqual(botJson.isNewVisitor, false);

    // 2. First human visitor increments both counters to 1
    const v1Res = await fetch(`${baseUrl}/api/visitors/track`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 Chrome/120.0.0.0',
        'X-Forwarded-For': '203.0.113.11',
      },
      body: JSON.stringify({ sessionId: 'human-s1', entrySection: 'home' }),
    });
    const v1Json = (await v1Res.json()) as {
      uniqueVisitors: number;
      todayUniqueVisitors: number;
      isNewVisitor: boolean;
    };
    assert.strictEqual(v1Json.uniqueVisitors, 1);
    assert.strictEqual(v1Json.todayUniqueVisitors, 1);
    assert.strictEqual(v1Json.isNewVisitor, true);

    // 3. Repeat visit from same IP does not inflate counters
    const v1RepeatRes = await fetch(`${baseUrl}/api/visitors/track`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 Chrome/120.0.0.0',
        'X-Forwarded-For': '203.0.113.11',
      },
      body: JSON.stringify({ sessionId: 'human-s1-tab2', entrySection: 'poetry' }),
    });
    const v1RepeatJson = (await v1RepeatRes.json()) as {
      uniqueVisitors: number;
      todayUniqueVisitors: number;
      isNewVisitor: boolean;
    };
    assert.strictEqual(v1RepeatJson.uniqueVisitors, 1);
    assert.strictEqual(v1RepeatJson.todayUniqueVisitors, 1);
    assert.strictEqual(v1RepeatJson.isNewVisitor, false);

    // 4. Second distinct human visitor increments both to 2 and /api/home reflects them
    const v2Res = await fetch(`${baseUrl}/api/visitors/track`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 Safari/605.1.15',
        'X-Forwarded-For': '203.0.113.12',
      },
      body: JSON.stringify({ sessionId: 'human-s2', entrySection: 'home' }),
    });
    const v2Json = (await v2Res.json()) as {
      uniqueVisitors: number;
      todayUniqueVisitors: number;
      isNewVisitor: boolean;
    };
    assert.strictEqual(v2Json.uniqueVisitors, 2);
    assert.strictEqual(v2Json.todayUniqueVisitors, 2);
    assert.strictEqual(v2Json.isNewVisitor, true);

    const homeRes = await fetch(`${baseUrl}/api/home`);
    const homeJson = (await homeRes.json()) as {
      uniqueVisitors: number;
      todayUniqueVisitors: number;
    };
    assert.strictEqual(homeJson.uniqueVisitors, 2);
    assert.strictEqual(homeJson.todayUniqueVisitors, 2);
  } finally {
    db.visitorIpHashes = originalHashes;
    db.analytics.visitRecords = originalRecords;
    visitorIpSet.clear();
    for (const h of originalHashes) visitorIpSet.add(h);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Site feedback with clientId and admin reply persists in SQLite and updates unread count cleanly', async () => {
  const { saveDatabase } = await import('./db.ts');
  const { loadSiteDatabaseFromSqlite } = await import('./sqliteStore.ts');

  const db = ensureDatabase();
  const originalFeedback = [...(db.feedback || [])];
  db.feedback = [];

  const app = express();
  app.use(express.json());
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const clientId = 'fbc_unit_test_client_12345';

    // 1. Submit feedback anonymously using X-Feedback-Client-Id
    const postRes = await fetch(`${baseUrl}/api/feedback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Feedback-Client-Id': clientId,
      },
      body: JSON.stringify({
        message: 'Дуже зручний сайт, дякую!',
        displayName: 'Анонім',
        clientId,
      }),
    });
    assert.strictEqual(postRes.status, 201);
    const postJson = (await postRes.json()) as { record: { id: string; clientId?: string } };
    assert.strictEqual(postJson.record.clientId, clientId);

    // 2. Simulate admin reply and flush community slice to SQLite
    const target = db.feedback.find((f) => f.id === postJson.record.id);
    assert.ok(target);
    target.adminReply = 'Дякую за теплі слова!';
    target.adminReplyAt = new Date().toISOString();
    target.adminReplyAuthorName = 'Андрій Даньків';
    target.readByAdmin = true;
    target.readByUser = false;
    saveDatabase(db, { flushDelayMs: 0, slices: ['community'] });

    // 3. Reload directly from SQLite to confirm persistence
    const reloaded = loadSiteDatabaseFromSqlite();
    const persisted = reloaded.feedback.find((f) => f.id === postJson.record.id);
    assert.ok(persisted);
    assert.strictEqual(persisted.clientId, clientId);
    assert.strictEqual(persisted.adminReply, 'Дякую за теплі слова!');

    // 4. Query /api/feedback/my with same clientId
    const myRes = await fetch(`${baseUrl}/api/feedback/my`, {
      headers: { 'X-Feedback-Client-Id': clientId },
    });
    assert.strictEqual(myRes.status, 200);
    const myJson = (await myRes.json()) as {
      feedback: Array<{ id: string; adminReply?: string; readByUser?: boolean }>;
      unreadRepliesCount: number;
    };
    assert.strictEqual(myJson.unreadRepliesCount, 1);
    assert.strictEqual(myJson.feedback.length, 1);
    assert.strictEqual(myJson.feedback[0].adminReply, 'Дякую за теплі слова!');

    // 5. Mark reply read and verify persistence
    const readRes = await fetch(`${baseUrl}/api/feedback/my/read`, {
      method: 'PATCH',
      headers: { 'X-Feedback-Client-Id': clientId },
    });
    assert.strictEqual(readRes.status, 200);
    const readJson = (await readRes.json()) as { ok: boolean; updatedCount: number };
    assert.strictEqual(readJson.ok, true);
    assert.strictEqual(readJson.updatedCount, 1);

    const myAfterRes = await fetch(`${baseUrl}/api/feedback/my`, {
      headers: { 'X-Feedback-Client-Id': clientId },
    });
    const myAfterJson = (await myAfterRes.json()) as { unreadRepliesCount: number };
    assert.strictEqual(myAfterJson.unreadRepliesCount, 0);
  } finally {
    db.feedback = originalFeedback;
    saveDatabase(db, { flushDelayMs: 0, slices: ['community'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Admin deleting a user review removes it immediately from SQLite and records deletedReviewIds tombstone', async () => {
  const { saveDatabase } = await import('./db.ts');
  const { loadSiteDatabaseFromSqlite } = await import('./sqliteStore.ts');
  const { issueGuestSessionToken } = await import('./auth.ts');

  const prevAdminEmails = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = 'admin-rev-test@example.com';

  const db = ensureDatabase();
  const originalPoems = [...db.poems];
  const originalReviews = [...db.reviews];
  const originalDeletedReviewIds = [...(db.deletedReviewIds || [])];
  const originalAccounts = [...db.guestAccounts];

  const targetPoemId = 'poem-rev-del-test';
  const targetReviewId = `rev_del_test_${Date.now()}`;
  const adminAccount = {
    uid: 'guest_admin_rev_test',
    googleUid: 'fb_admin_rev_test',
    displayName: 'Адмін Тест',
    email: 'admin-rev-test@example.com',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  db.poems = [
    {
      id: targetPoemId,
      title: 'Вірш для тесту видалення коментаря',
      cycle: 'Тест',
      year: 2026,
      excerpt: '...',
      content: 'Рядок перший',
    },
  ];
  db.reviews = [
    {
      id: targetReviewId,
      targetType: 'poem',
      targetId: targetPoemId,
      authorUid: 'guest_some_user_1',
      authorName: 'Читач Тестовий',
      rating: 5,
      comment: 'Коментар, який має видалитися на сервері',
      createdAt: '2026-11-28T10:00:00.000Z',
    },
  ];
  db.guestAccounts = [...originalAccounts, adminAccount];
  saveDatabase(db, { flushDelayMs: 0, slices: ['poems', 'products', 'community'] });

  const app = express();
  app.use(express.json());
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const adminSessionToken = issueGuestSessionToken(adminAccount, 'google');

    const delRes = await fetch(`${baseUrl}/api/reviews/${encodeURIComponent(targetReviewId)}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${adminSessionToken}`,
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    assert.strictEqual(delRes.status, 200);

    // Must immediately persist to SQLite (flushDelayMs: 0) and record tombstone
    const reloaded = loadSiteDatabaseFromSqlite();
    assert.strictEqual(
      reloaded.reviews.some((r) => r.id === targetReviewId),
      false
    );
    assert.strictEqual(
      (reloaded.deletedReviewIds || []).includes(targetReviewId),
      true
    );
  } finally {
    db.poems = originalPoems;
    db.reviews = originalReviews;
    db.deletedReviewIds = originalDeletedReviewIds;
    db.guestAccounts = originalAccounts;
    saveDatabase(db, { flushDelayMs: 0, slices: ['poems', 'products', 'community'] });
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('ensureWeeklyWinnersUpToDate skips weekKeys in dismissedWeeklyPoemKeys and dismissedWeeklyProseKeys', async () => {
  const { ensureWeeklyWinnersUpToDate, getPreviousWeekPeriod } = await import('./weeklyHighlights.ts');

  const now = new Date('2026-11-29T12:00:00Z');
  const prevWeek = getPreviousWeekPeriod(now, 1);

  const db = structuredClone(INITIAL_DATABASE);
  db.poems = [
    {
      id: 'comm-poem-1',
      title: 'Громадський вірш',
      cycle: 'Вірші читачів',
      year: 2026,
      excerpt: '...',
      content: 'Тест рядок',
      isCommunity: true,
      authorName: 'Авторка',
    },
  ];
  db.prose = [
    {
      id: 'comm-prose-1',
      title: 'Громадська проза',
      genre: 'Оповідання',
      pages: 1,
      publishedAt: '2026-11-28',
      slogan: 'Тестовий слоган',
      excerpt: '...',
      content: 'Текст оповідання.',
      isCommunity: true,
      authorName: 'Автор',
    },
  ];
  db.poemVotes = { 'comm-poem-1': { 'u:r1': 5 } };
  db.proseVotes = { 'comm-prose-1': { 'u:r1': 5 } };
  db.dismissedWeeklyPoemKeys = [prevWeek.weekKey];
  db.dismissedWeeklyProseKeys = [prevWeek.weekKey];

  const result = ensureWeeklyWinnersUpToDate(db, now);
  assert.strictEqual(result.addedPoems.some((w) => w.weekKey === prevWeek.weekKey), false);
  assert.strictEqual(result.addedProse.some((w) => w.weekKey === prevWeek.weekKey), false);
  assert.strictEqual(db.weeklyPoems.some((w) => w.weekKey === prevWeek.weekKey), false);
  assert.strictEqual(db.weeklyProse.some((w) => w.weekKey === prevWeek.weekKey), false);
});

test('weekly winners skip empty weeks, select the top-rated publication, and break ties by views', async () => {
  const { ensureWeeklyWinnersUpToDate, getPreviousWeekPeriod, getWeekPeriodForDate, recordWeeklyVoteLog } =
    await import('./weeklyHighlights.ts');
  const now = new Date('2026-11-29T12:00:00Z');
  const workPeriod = getPreviousWeekPeriod(now, 2);
  const publishedAt = `${workPeriod.periodStart}T12:00:00+02:00`;
  const db = structuredClone(INITIAL_DATABASE);

  const poems = ['poem-low-rating', 'poem-low-views', 'poem-high-views'];
  db.poems = poems.map((id) => ({
    id, title: id, cycle: 'Community', year: 2026, excerpt: '', content: 'Text',
    isCommunity: true, submissionId: `submission-${id}`,
  }));
  db.poemSubmissions = poems.map((id) => ({
    id: `submission-${id}`, authorUid: `author-${id}`, authorName: id, title: id,
    cycle: 'Community', year: 2026, excerpt: '', content: 'Text', status: 'approved',
    createdAt: publishedAt, updatedAt: publishedAt,
  }));

  const prose = ['prose-low-rating', 'prose-low-views', 'prose-high-views'];
  db.prose = prose.map((id) => ({
    id, title: id, genre: 'Story', pages: 1, publishedAt, slogan: '', excerpt: '', content: 'Text',
    isCommunity: true,
  }));
  db.weeklyVoteLog = [...poems.map((targetId) => ({
    targetType: 'poem' as const, targetId, voterKey: 'reader', rating: targetId.endsWith('low-rating') ? 4.4 : 4.5,
    weekKey: workPeriod.weekKey, createdAt: publishedAt,
  })), ...prose.map((targetId) => ({
    targetType: 'prose' as const, targetId, voterKey: 'reader', rating: targetId.endsWith('low-rating') ? 4.4 : 4.5,
    weekKey: workPeriod.weekKey, createdAt: publishedAt,
  }))];
  db.poemViews = { 'poem-low-rating': 100, 'poem-low-views': 1, 'poem-high-views': 8 };
  db.proseViews = { 'prose-low-rating': 100, 'prose-low-views': 2, 'prose-high-views': 9 };

  const result = ensureWeeklyWinnersUpToDate(db, now);
  assert.strictEqual(result.addedPoems.find((winner) => winner.weekKey === workPeriod.weekKey)?.sourcePoemId, 'poem-high-views');
  assert.strictEqual(result.addedProse.find((winner) => winner.weekKey === workPeriod.weekKey)?.sourceProseId, 'prose-high-views');
  assert.strictEqual(db.weeklyPoems.some((winner) => winner.weekKey === getPreviousWeekPeriod(now, 1).weekKey), false);
  assert.strictEqual(db.weeklyProse.some((winner) => winner.weekKey === getPreviousWeekPeriod(now, 1).weekKey), false);

  recordWeeklyVoteLog(db, {
    targetType: 'poem', targetId: 'poem-high-views', voterKey: 'reader', rating: 5,
    createdAt: now.toISOString(),
  });
  const movedVote = db.weeklyVoteLog.find((entry) => entry.targetType === 'poem' && entry.targetId === 'poem-high-views');
  assert.strictEqual(movedVote?.weekKey, getWeekPeriodForDate(now).weekKey);
  assert.strictEqual(movedVote?.createdAt, now.toISOString());
});

test('Readers and admins can update existing ratings for poems and prose without duplicate votes or weekly logs', async () => {
  const { saveDatabase } = await import('./db.ts');
  const { issueGuestSessionToken } = await import('./auth.ts');

  const prevAdminEmails = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = 'admin-rate-test@example.com';

  const db = ensureDatabase();
  const originalPoems = [...db.poems];
  const originalProse = [...db.prose];
  const originalPoemVotes = structuredClone(db.poemVotes);
  const originalProseVotes = structuredClone(db.proseVotes);
  const originalReviews = [...db.reviews];
  const originalRecentRatings = [...(db.recentRatings || [])];
  const originalWeeklyVoteLog = [...(db.weeklyVoteLog || [])];
  const originalAccounts = [...db.guestAccounts];

  const readerAccount = {
    uid: 'guest_reader_rate_test',
    googleUid: 'fb_reader_rate_test',
    displayName: 'Читач Оцінка',
    email: 'reader-rate-test@example.com',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const adminAccount = {
    uid: 'guest_admin_rate_test',
    googleUid: 'fb_admin_rate_test',
    displayName: 'Адмін Оцінка',
    email: 'admin-rate-test@example.com',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  db.poems = [
    {
      id: 'poem-rate-update-test',
      title: 'Вірш для зміни оцінки',
      cycle: 'Тест',
      year: 2026,
      excerpt: '...',
      content: 'Рядок перший',
      isCommunity: true,
      authorName: 'Автор',
    },
  ];
  db.prose = [
    {
      id: 'prose-rate-update-test',
      title: 'Проза для зміни оцінки',
      genre: 'Оповідання',
      pages: 1,
      publishedAt: '2026-11-29',
      slogan: 'Слоган',
      excerpt: '...',
      content: 'Текст оповідання.',
      isCommunity: true,
      authorName: 'Автор',
    },
  ];
  db.poemVotes = {};
  db.proseVotes = {};
  db.reviews = [];
  db.recentRatings = [];
  db.weeklyVoteLog = [];
  db.guestAccounts = [...originalAccounts, readerAccount, adminAccount];
  saveDatabase(db, { flushDelayMs: 0, slices: ['poems', 'prose', 'community'] });

  const app = express();
  app.use(express.json());
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const readerToken = issueGuestSessionToken(readerAccount, 'google');
    const adminToken = issueGuestSessionToken(adminAccount, 'google');

    // Reader rates poem 3.2 -> updates to 4.8
    const p1 = await fetch(`${baseUrl}/api/poems/poem-rate-update-test/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readerToken}` },
      body: JSON.stringify({ rating: 3.2 }),
    });
    assert.strictEqual(p1.status, 200);
    const p1Json = (await p1.json()) as { updated: boolean; poem: Poem };
    assert.strictEqual(p1Json.updated, false);
    assert.strictEqual(p1Json.poem.ratingCount, 1);
    assert.strictEqual(p1Json.poem.userRating, 3.2);

    const p2 = await fetch(`${baseUrl}/api/poems/poem-rate-update-test/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readerToken}` },
      body: JSON.stringify({ rating: 4.8 }),
    });
    assert.strictEqual(p2.status, 200);
    const p2Json = (await p2.json()) as { updated: boolean; poem: Poem };
    assert.strictEqual(p2Json.updated, true);
    assert.strictEqual(p2Json.poem.ratingCount, 1);
    assert.strictEqual(p2Json.poem.ratingAverage, 4.8);
    assert.strictEqual(p2Json.poem.userRating, 4.8);

    // Admin rates same poem 4.0 -> updates to 5.0 via /api/reviews
    const a1 = await fetch(`${baseUrl}/api/poems/poem-rate-update-test/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ rating: 4.0 }),
    });
    assert.strictEqual(a1.status, 200);
    const a1Json = (await a1.json()) as { poem: Poem };
    assert.strictEqual(a1Json.poem.ratingCount, 2);
    assert.strictEqual(a1Json.poem.ratingAverage, 4.4);

    const a2 = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        targetType: 'poem',
        targetId: 'poem-rate-update-test',
        rating: 5.0,
        comment: 'Оновлена оцінка адміна',
      }),
    });
    assert.strictEqual(a2.status, 201);
    const a2Json = (await a2.json()) as { ratingUpdated: boolean; alreadyRatedIp: boolean; poem: Poem };
    assert.strictEqual(a2Json.ratingUpdated, true);
    assert.strictEqual(a2Json.alreadyRatedIp, false);
    assert.strictEqual(a2Json.poem.ratingCount, 2);
    assert.strictEqual(a2Json.poem.ratingAverage, 4.9);
    assert.strictEqual(a2Json.poem.userRating, 5.0);

    // Prose: reader rates 2.5 -> changes to 4.5
    const pr1 = await fetch(`${baseUrl}/api/prose/prose-rate-update-test/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readerToken}` },
      body: JSON.stringify({ rating: 2.5 }),
    });
    assert.strictEqual(pr1.status, 200);

    const pr2 = await fetch(`${baseUrl}/api/prose/prose-rate-update-test/rate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readerToken}` },
      body: JSON.stringify({ rating: 4.5 }),
    });
    assert.strictEqual(pr2.status, 200);
    const pr2Json = (await pr2.json()) as { updated: boolean; prose: { ratingCount: number; ratingAverage: number; userRating: number | null } };
    assert.strictEqual(pr2Json.updated, true);
    assert.strictEqual(pr2Json.prose.ratingCount, 1);
    assert.strictEqual(pr2Json.prose.ratingAverage, 4.5);
    assert.strictEqual(pr2Json.prose.userRating, 4.5);

    // Weekly vote log has exactly 2 entries for poem (reader + admin) and 1 entry for prose (reader)
    const voteLogs = db.weeklyVoteLog || [];
    const poemLogs = voteLogs.filter((v) => v.targetType === 'poem' && v.targetId === 'poem-rate-update-test');
    const proseLogs = voteLogs.filter((v) => v.targetType === 'prose' && v.targetId === 'prose-rate-update-test');
    assert.strictEqual(poemLogs.length, 2);
    assert.strictEqual(proseLogs.length, 1);
    assert.strictEqual(proseLogs[0].rating, 4.5);
  } finally {
    db.poems = originalPoems;
    db.prose = originalProse;
    db.poemVotes = originalPoemVotes;
    db.proseVotes = originalProseVotes;
    db.reviews = originalReviews;
    db.recentRatings = originalRecentRatings;
    db.weeklyVoteLog = originalWeeklyVoteLog;
    db.guestAccounts = originalAccounts;
    saveDatabase(db, { flushDelayMs: 0, slices: ['poems', 'prose', 'community'] });
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('authenticated owners can delete rejected submissions and bulk-clear rejected history, but cannot delete pending/approved or others', async () => {
  const { saveDatabase } = await import('./db.ts');
  const { issueGuestSessionToken } = await import('./auth.ts');

  const db = ensureDatabase();
  const originalPoemsSubs = [...(db.poemSubmissions || [])];
  const originalProseSubs = [...(db.proseSubmissions || [])];
  const originalAccounts = [...db.guestAccounts];

  const alice = {
    uid: 'guest_alice_sub_del',
    googleUid: 'fb_alice_sub_del',
    displayName: 'Аліса',
    email: 'alice-sub-del@example.com',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const bob = {
    uid: 'guest_bob_sub_del',
    googleUid: 'fb_bob_sub_del',
    displayName: 'Боб',
    email: 'bob-sub-del@example.com',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  db.guestAccounts = [...originalAccounts, alice, bob];
  db.poemSubmissions = [
    {
      id: 'psub_rej_1',
      authorUid: alice.googleUid,
      guestUid: alice.uid,
      authorName: alice.displayName,
      title: 'Відхилений вірш 1',
      cycle: '',
      year: 2026,
      content: 'Текст 1',
      status: 'rejected',
      createdAt: '2026-11-28T10:00:00.000Z',
      updatedAt: '2026-11-28T10:00:00.000Z',
    },
    {
      id: 'psub_rej_2',
      authorUid: alice.googleUid,
      guestUid: alice.uid,
      authorName: alice.displayName,
      title: 'Відхилений вірш 2',
      cycle: '',
      year: 2026,
      content: 'Текст 2',
      status: 'rejected',
      createdAt: '2026-11-28T11:00:00.000Z',
      updatedAt: '2026-11-28T11:00:00.000Z',
    },
    {
      id: 'psub_pend_1',
      authorUid: alice.googleUid,
      guestUid: alice.uid,
      authorName: alice.displayName,
      title: 'На розгляді',
      cycle: '',
      year: 2026,
      content: 'Текст 3',
      status: 'pending',
      createdAt: '2026-11-28T12:00:00.000Z',
      updatedAt: '2026-11-28T12:00:00.000Z',
    },
  ];
  db.proseSubmissions = [
    {
      id: 'prsub_rej_1',
      authorUid: alice.googleUid,
      guestUid: alice.uid,
      authorName: alice.displayName,
      title: 'Відхилена проза 1',
      genre: 'Оповідання',
      content: 'Проза 1',
      pages: 1,
      totalWords: 2,
      status: 'rejected',
      createdAt: '2026-11-28T10:00:00.000Z',
      updatedAt: '2026-11-28T10:00:00.000Z',
    },
    {
      id: 'prsub_app_1',
      authorUid: alice.googleUid,
      guestUid: alice.uid,
      authorName: alice.displayName,
      title: 'Опублікована проза',
      genre: 'Оповідання',
      content: 'Проза 2',
      pages: 1,
      totalWords: 2,
      status: 'approved',
      publishedProseId: 'prose_pub_1',
      createdAt: '2026-11-28T11:00:00.000Z',
      updatedAt: '2026-11-28T11:00:00.000Z',
    },
  ];
  saveDatabase(db, { flushDelayMs: 0, slices: ['poems', 'prose'] });

  const app = express();
  app.use(express.json());
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const aliceToken = issueGuestSessionToken(alice, 'google');
    const bobToken = issueGuestSessionToken(bob, 'google');

    // Cross-user deletion must fail with 403
    const bobAttempt = await fetch(`${baseUrl}/api/poems/submissions/psub_rej_1`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Authorization: `Bearer ${bobToken}` },
    });
    assert.strictEqual(bobAttempt.status, 403);

    // Pending poem & approved prose cannot be deleted
    const pendAttempt = await fetch(`${baseUrl}/api/poems/submissions/psub_pend_1`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Authorization: `Bearer ${aliceToken}` },
    });
    assert.strictEqual(pendAttempt.status, 400);

    const appAttempt = await fetch(`${baseUrl}/api/prose/submissions/prsub_app_1`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Authorization: `Bearer ${aliceToken}` },
    });
    assert.strictEqual(appAttempt.status, 400);

    // Alice deletes single rejected poem
    const singlePoemDel = await fetch(`${baseUrl}/api/poems/submissions/psub_rej_1`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Authorization: `Bearer ${aliceToken}` },
    });
    assert.strictEqual(singlePoemDel.status, 200);
    assert.ok(!(db.poemSubmissions || []).some((s) => s.id === 'psub_rej_1'));

    // Alice bulk-clears remaining rejected poems (leaves pending intact)
    const bulkPoemClear = await fetch(`${baseUrl}/api/poems/my-submissions/rejected`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Authorization: `Bearer ${aliceToken}` },
    });
    assert.strictEqual(bulkPoemClear.status, 200);
    const bulkPoemJson = (await bulkPoemClear.json()) as { deletedIds: string[]; deletedCount: number };
    assert.deepStrictEqual(bulkPoemJson.deletedIds, ['psub_rej_2']);
    assert.strictEqual(db.poemSubmissions?.length, 1);
    assert.strictEqual(db.poemSubmissions?.[0]?.id, 'psub_pend_1');

    // Alice deletes single rejected prose (leaves approved intact)
    const singleProseDel = await fetch(`${baseUrl}/api/prose/submissions/prsub_rej_1`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Authorization: `Bearer ${aliceToken}` },
    });
    assert.strictEqual(singleProseDel.status, 200);
    assert.strictEqual(db.proseSubmissions?.length, 1);
    assert.strictEqual(db.proseSubmissions?.[0]?.id, 'prsub_app_1');
  } finally {
    db.poemSubmissions = originalPoemsSubs;
    db.proseSubmissions = originalProseSubs;
    db.guestAccounts = originalAccounts;
    saveDatabase(db, { flushDelayMs: 0, slices: ['poems', 'prose'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Guest users and admins can withdraw ratings across poems, prose, and store products with average/weekly/recent cleanup', async () => {
  const { saveDatabase } = await import('./db.ts');
  const { issueGuestSessionToken } = await import('./auth.ts');

  const prevAdminEmails = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = 'admin-withdraw@example.com';

  const db = ensureDatabase();
  const originalPoems = [...db.poems];
  const originalProse = [...db.prose];
  const originalProducts = [...db.products];
  const originalPoemVotes = structuredClone(db.poemVotes || {});
  const originalProseVotes = structuredClone(db.proseVotes || {});
  const originalProductVotes = structuredClone(db.productVotes || {});
  const originalWeeklyVoteLog = structuredClone(db.weeklyVoteLog || []);
  const originalRecentRatings = structuredClone(db.recentRatings || []);
  const originalReviews = [...db.reviews];
  const originalAccounts = [...db.guestAccounts];

  const reader = {
    uid: 'guest_withdraw_reader',
    googleUid: 'fb_withdraw_reader',
    displayName: 'Читач Відгуків',
    email: 'reader-withdraw@example.com',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-11-28T09:00:00.000Z',
  };
  const admin = {
    uid: 'guest_withdraw_admin',
    googleUid: 'fb_withdraw_admin',
    displayName: 'Адмін Відкликач',
    email: 'admin-withdraw@example.com',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-11-28T09:00:00.000Z',
  };

  db.guestAccounts = [...originalAccounts, reader, admin];
  db.poems = [
    {
      id: 'poem-wd-1',
      title: 'Вірш Тест',
      cycle: 'Цикл',
      year: 2026,
      excerpt: '...',
      content: 'Рядок',
    },
  ];
  db.prose = [
    {
      id: 'prose-wd-1',
      title: 'Проза Тест',
      genre: 'Оповідання',
      pages: 1,
      publishedAt: '2026-11-28',
      slogan: 'Слоган',
      excerpt: '...',
      content: 'Текст оповідання',
    },
  ];
  db.products = [
    {
      id: 'prod-wd-1',
      type: 'ebook',
      title: 'Книга Тест',
      subtitle: 'Електронна книга',
      priceUah: 100,
      description: 'Опис',
      coverImage: '/cover.jpg',
      formats: 'EPUB, PDF',
      pages: 100,
      sampleExcerpt: '',
    },
  ];
  db.poemVotes = { 'poem-wd-1': { 'u:other': 4 } };
  db.proseVotes = { 'prose-wd-1': { 'u:other': 3 } };
  db.productVotes = { 'prod-wd-1': { 'u:other': 4 } };
  db.weeklyVoteLog = [];
  db.recentRatings = [];
  db.reviews = [];
  saveDatabase(db, { flushDelayMs: 0, slices: ['poems', 'prose', 'products', 'community'] });

  const app = express();
  app.use(express.json());
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const readerToken = issueGuestSessionToken(reader, 'google');
    const adminToken = issueGuestSessionToken(admin, 'google');

    // 1. Reader rates poem, then withdraws rating
    const ratePoemRes = await fetch(`${baseUrl}/api/poems/poem-wd-1/rate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${readerToken}`,
      },
      body: JSON.stringify({ rating: 5 }),
    });
    assert.strictEqual(ratePoemRes.status, 200);
    const ratePoemJson = (await ratePoemRes.json()) as {
      poem: { ratingAverage: number; ratingCount: number; userRating: number | null };
    };
    assert.strictEqual(ratePoemJson.poem.ratingCount, 2);
    assert.strictEqual(ratePoemJson.poem.ratingAverage, 4.5);
    assert.strictEqual(ratePoemJson.poem.userRating, 5);
    assert.ok(db.weeklyVoteLog.some((l) => l.targetType === 'poem' && l.targetId === 'poem-wd-1'));
    assert.ok(db.recentRatings.some((r) => r.targetType === 'poem' && r.targetId === 'poem-wd-1'));

    const delPoemRes = await fetch(`${baseUrl}/api/poems/poem-wd-1/rate`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Authorization: `Bearer ${readerToken}` },
    });
    assert.strictEqual(delPoemRes.status, 200);
    const delPoemJson = (await delPoemRes.json()) as {
      removed: boolean;
      poem: { ratingAverage: number; ratingCount: number; userRating: number | null };
    };
    assert.strictEqual(delPoemJson.removed, true);
    assert.strictEqual(delPoemJson.poem.ratingCount, 1);
    assert.strictEqual(delPoemJson.poem.ratingAverage, 4);
    assert.strictEqual(delPoemJson.poem.userRating, null);
    assert.strictEqual(
      db.weeklyVoteLog.some((l) => l.targetType === 'poem' && l.targetId === 'poem-wd-1'),
      false
    );
    assert.strictEqual(
      db.recentRatings.some((r) => r.targetType === 'poem' && r.targetId === 'poem-wd-1'),
      false
    );

    // 2. Admin rates prose and withdraws rating
    const rateProseRes = await fetch(`${baseUrl}/api/prose/prose-wd-1/rate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ rating: 5 }),
    });
    assert.strictEqual(rateProseRes.status, 200);
    const rateProseJson = (await rateProseRes.json()) as {
      prose: { ratingAverage: number; ratingCount: number; userRating: number | null };
    };
    assert.strictEqual(rateProseJson.prose.ratingCount, 2);
    assert.strictEqual(rateProseJson.prose.ratingAverage, 4);
    assert.strictEqual(rateProseJson.prose.userRating, 5);

    const delProseRes = await fetch(`${baseUrl}/api/prose/prose-wd-1/rate`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(delProseRes.status, 200);
    const delProseJson = (await delProseRes.json()) as {
      removed: boolean;
      prose: { ratingAverage: number; ratingCount: number; userRating: number | null };
    };
    assert.strictEqual(delProseJson.removed, true);
    assert.strictEqual(delProseJson.prose.ratingCount, 1);
    assert.strictEqual(delProseJson.prose.ratingAverage, 3);
    assert.strictEqual(delProseJson.prose.userRating, null);

    // 3. Admin rates store product, updates rating via /api/reviews, then withdraws product rating
    const rateProdRes = await fetch(`${baseUrl}/api/products/prod-wd-1/rate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ rating: 2 }),
    });
    assert.strictEqual(rateProdRes.status, 200);
    const rateProdJson = (await rateProdRes.json()) as {
      product: { ratingAverage: number; ratingCount: number; userRating: number | null };
    };
    assert.strictEqual(rateProdJson.product.ratingCount, 2);
    assert.strictEqual(rateProdJson.product.ratingAverage, 3);
    assert.strictEqual(rateProdJson.product.userRating, 2);

    const updateProdViaReview = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        targetType: 'product',
        targetId: 'prod-wd-1',
        rating: 5,
        comment: 'Чудова книга!',
      }),
    });
    assert.strictEqual(updateProdViaReview.status, 201);
    const revJson = (await updateProdViaReview.json()) as {
      ratingUpdated?: boolean;
      product: { ratingAverage: number; ratingCount: number; userRating: number | null };
    };
    assert.strictEqual(revJson.ratingUpdated, true);
    assert.strictEqual(revJson.product.ratingCount, 2);
    assert.strictEqual(revJson.product.ratingAverage, 4.5);
    assert.strictEqual(revJson.product.userRating, 5);

    const delProdRes = await fetch(`${baseUrl}/api/products/prod-wd-1/rate`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(delProdRes.status, 200);
    const delProdJson = (await delProdRes.json()) as {
      removed: boolean;
      product: { ratingAverage: number; ratingCount: number; userRating: number | null };
    };
    assert.strictEqual(delProdJson.removed, true);
    assert.strictEqual(delProdJson.product.ratingCount, 1);
    assert.strictEqual(delProdJson.product.ratingAverage, 4);
    assert.strictEqual(delProdJson.product.userRating, null);
  } finally {
    db.poems = originalPoems;
    db.prose = originalProse;
    db.products = originalProducts;
    db.poemVotes = originalPoemVotes;
    db.proseVotes = originalProseVotes;
    db.productVotes = originalProductVotes;
    db.weeklyVoteLog = originalWeeklyVoteLog;
    db.recentRatings = originalRecentRatings;
    db.reviews = originalReviews;
    db.guestAccounts = originalAccounts;
    saveDatabase(db, { flushDelayMs: 0, slices: ['poems', 'prose', 'products', 'community'] });
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('paid prose blocks rating and reviews until purchased (via orderCode or buyer account)', async () => {
  const { saveDatabase } = await import('./db.ts');
  const { issueGuestSessionToken } = await import('./auth.ts');

  const db = ensureDatabase();
  const originalProse = [...db.prose];
  const originalOrders = [...db.orders];
  const originalVotes = { ...db.proseVotes };
  const originalReviews = [...db.reviews];
  const originalAccounts = [...db.guestAccounts];
  const prevDisableTestBypass = process.env.DISABLE_DEV_AUTH_BYPASS;
  process.env.DISABLE_DEV_AUTH_BYPASS = '1';

  const app = express();
  app.use(express.json());
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const proseId = 'paid-prose-review-gate';
    db.prose.push({
      id: proseId,
      title: 'Платна проза з доступом',
      genre: 'Оповідання',
      pages: 4,
      publishedAt: '1 грудня 2026',
      slogan: '',
      excerpt: 'Фрагмент...',
      content: 'Повний текст твору.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 10,
      chapters: [],
    });

    const buyerAccount = {
      uid: 'buyer-prose-gate-1',
      googleUid: 'fb-buyer-prose-gate-1',
      displayName: 'Покупець',
      email: 'buyer@example.com',
      createdAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    };
    db.guestAccounts.push(buyerAccount);
    saveDatabase(db, { flushDelayMs: 0, slices: ['prose', 'community'] });
    const buyerToken = issueGuestSessionToken(buyerAccount, 'google');

    // 1. Unpurchased reader cannot rate or comment
    const deniedRate = await fetch(`${baseUrl}/api/prose/${proseId}/rate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({ rating: 5 }),
    });
    assert.strictEqual(deniedRate.status, 403);

    const deniedReview = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({
        targetType: 'prose',
        targetId: proseId,
        rating: 5,
        comment: 'Спроба до покупки',
      }),
    });
    assert.strictEqual(deniedReview.status, 403);

    // 2. Paid order unlocks rating and commenting
    db.orders.push({
      orderCode: 'PR-GATE-1',
      createdAt: new Date().toISOString(),
      guestUid: buyerAccount.uid,
      buyerName: 'Покупець',
      buyerEmail: 'buyer@example.com',
      items: [
        {
          productId: proseId,
          proseId,
          orderCode: 'PR-GATE-1',
          title: 'Платна проза з доступом',
          type: 'prose_access',
          purchasedAt: new Date().toISOString(),
        },
      ],
      totalUah: 10,
      payment: {
        status: 'paid',
        providerLabel: 'Monobank',
        method: 'monobank',
        transactionId: 'tx_prose_gate_1',
        paidAt: new Date().toISOString(),
      },
    });
    saveDatabase(db, { flushDelayMs: 0, ordersDirty: ['PR-GATE-1'] });

    const okRate = await fetch(`${baseUrl}/api/prose/${proseId}/rate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({ rating: 4.5 }),
    });
    assert.strictEqual(okRate.status, 200);

    const okReview = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({
        targetType: 'prose',
        targetId: proseId,
        comment: 'Чудовий текст!',
        orderCode: 'PR-GATE-1',
      }),
    });
    assert.strictEqual(okReview.status, 201);
  } finally {
    db.prose = originalProse;
    db.orders = originalOrders;
    db.proseVotes = originalVotes;
    db.reviews = originalReviews;
    db.guestAccounts = originalAccounts;
    saveDatabase(db, { flushDelayMs: 0, slices: ['prose', 'community'], ordersDirty: ['PR-GATE-1'] });
    if (prevDisableTestBypass === undefined) {
      delete process.env.DISABLE_DEV_AUTH_BYPASS;
    } else {
      process.env.DISABLE_DEV_AUTH_BYPASS = prevDisableTestBypass;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Notification bells: Admin colored indicators (yellow/red/white), auth guard, and User reply isolation & read state', async () => {
  const { saveDatabase } = await import('./db.ts');
  const { issueGuestSessionToken } = await import('./auth.ts');
  const {
    buildAdminNotificationsPayload,
    registerAuthorMiddlewareAndRawRoutes,
    registerAuthorRoutes,
  } = await import('./author.ts');

  const db = ensureDatabase();
  const originalOrders = structuredClone(db.orders);
  const originalPoemSubs = structuredClone(db.poemSubmissions || []);
  const originalProseSubs = structuredClone(db.proseSubmissions || []);
  const originalFeedback = structuredClone(db.feedback || []);
  const originalAccounts = [...db.guestAccounts];
  const { default: crypto } = await import('node:crypto');
  const { default: fs } = await import('node:fs');
  const { default: path } = await import('node:path');
  const { ROOT_DIR } = await import('./db.ts');
  const cfgPath = path.join(ROOT_DIR, 'firebase-applet-config.json');
  const projectId = (JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { projectId: string }).projectId;

  const originalAdminNotifState = structuredClone(db.adminNotificationState);
  const originalUserReadIds = structuredClone(db.userReadNotificationIds);
  const originalUserDeletedIds = structuredClone(db.userDeletedNotificationIds);
  const prevDisableTestBypass = process.env.DISABLE_DEV_AUTH_BYPASS;
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  process.env.DISABLE_DEV_AUTH_BYPASS = '1';
  process.env.ADMIN_EMAILS = 'admin-notif-test@example.com';

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const kid = `notif-test-kid-${Date.now()}`;
  const nowSec = Math.floor(Date.now() / 1000);
  const hdrB64 = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const payB64 = Buffer.from(
    JSON.stringify({
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      sub: 'fb_notif_admin',
      email: 'admin-notif-test@example.com',
      email_verified: true,
      name: 'Адмін Тест',
      iat: nowSec - 10,
      auth_time: nowSec - 10,
      exp: nowSec + 3600,
    })
  ).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${hdrB64}.${payB64}`);
  signer.end();
  const adminToken = `${hdrB64}.${payB64}.${signer.sign(privateKey).toString('base64url')}`;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('https://www.googleapis.com/robot/v1/metadata/x509/')) {
      return new Response(JSON.stringify({ [kid]: publicKeyPem }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const nowIso = new Date().toISOString();
  const adminAccount = {
    uid: 'guest_notif_admin',
    googleUid: 'fb_notif_admin',
    displayName: 'Адмін Тест',
    email: 'admin-notif-test@example.com',
    createdAt: nowIso,
    lastSeenAt: nowIso,
  };
  const userOne = {
    uid: 'guest_notif_user_1',
    googleUid: 'fb_notif_user_1',
    displayName: 'Читач 1',
    email: 'notif1@example.com',
    createdAt: nowIso,
    lastSeenAt: nowIso,
  };
  const userTwo = {
    uid: 'guest_notif_user_2',
    googleUid: 'fb_notif_user_2',
    displayName: 'Читач 2',
    email: 'notif2@example.com',
    createdAt: nowIso,
    lastSeenAt: nowIso,
  };

  db.guestAccounts = [...originalAccounts, adminAccount, userOne, userTwo];
  db.adminNotificationState = { readIds: [], deletedIds: [] };
  db.userReadNotificationIds = {};
  db.userDeletedNotificationIds = {};
  db.orders = [
    ...originalOrders,
    {
      orderCode: 'NP-101',
      createdAt: nowIso,
      buyerName: 'Тест Проза',
      buyerEmail: 'prose-buyer@example.com',
      items: [
        {
          productId: 'prose-1',
          proseId: 'prose-1',
          orderCode: 'NP-101',
          title: 'Платна проза тест',
          type: 'prose_access',
          purchasedAt: nowIso,
        },
      ],
      totalUah: 75,
      payment: {
        status: 'paid',
        providerLabel: 'Monobank',
        method: 'monobank',
        transactionId: 'tx-np-101',
        paidAt: nowIso,
      },
    },
    {
      orderCode: 'NS-102',
      createdAt: nowIso,
      buyerName: 'Тест Крамниця',
      buyerEmail: 'store-buyer@example.com',
      items: [
        {
          productId: 'book-1',
          orderCode: 'NS-102',
          title: 'Збірка віршів',
          type: 'paper_book',
          purchasedAt: nowIso,
        },
      ],
      totalUah: 350,
      payment: {
        status: 'paid',
        providerLabel: 'Monobank',
        method: 'monobank',
        transactionId: 'tx-ns-102',
        paidAt: nowIso,
      },
    },
  ];
  db.poemSubmissions = [
    ...originalPoemSubs,
    {
      id: 'sub-poem-pending-1',
      title: 'Світанок на розгляд',
      cycle: 'Нове',
      year: 2026,
      content: 'Рядок вірша',
      authorUid: userTwo.googleUid,
      guestUid: userTwo.uid,
      authorName: userTwo.displayName,
      status: 'pending',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'sub-poem-approved-1',
      title: 'Прийнятий вірш',
      cycle: 'Нове',
      year: 2026,
      content: 'Рядок вірша',
      authorUid: userOne.googleUid,
      guestUid: userOne.uid,
      authorName: userOne.displayName,
      status: 'approved',
      moderationNote: 'Чудовий ритм!',
      userNotifiedAt: nowIso,
      readByAuthorUser: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
  db.proseSubmissions = [
    ...originalProseSubs,
    {
      id: 'sub-prose-pending-1',
      title: 'Проза на розгляд',
      genre: 'Оповідання',
      pages: 2,
      content: 'Текст оповідання',
      authorUid: userTwo.googleUid,
      guestUid: userTwo.uid,
      authorName: userTwo.displayName,
      status: 'pending',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'sub-prose-rejected-1',
      title: 'Доопрацювання прози',
      genre: 'Есе',
      pages: 2,
      content: 'Текст есе',
      authorUid: userOne.googleUid,
      guestUid: userOne.uid,
      authorName: userOne.displayName,
      status: 'rejected',
      moderationNote: 'Потрібно додати фінал.',
      userNotifiedAt: nowIso,
      readByAuthorUser: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
  db.feedback = [
    ...originalFeedback,
    {
      id: 'fb-notif-1',
      message: 'Пропоную додати пошук',
      displayName: userOne.displayName,
      guestUid: userOne.uid,
      firebaseUid: userOne.googleUid,
      clientId: 'client_notif_1_abcdefgh',
      adminReply: 'Дякуємо, додамо!',
      adminReplyAt: nowIso,
      readByUser: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
  saveDatabase(db, {
    flushDelayMs: 0,
    slices: ['meta', 'poems', 'prose', 'community'],
    ordersDirty: ['NP-101', 'NS-102'],
  });

  // 1. Admin payload checks: yellow for prose, red for store, white for pending submissions
  const adminPayload = buildAdminNotificationsPayload(db);
  assert.strictEqual(adminPayload.unreadIndicators.yellow, true);
  assert.strictEqual(adminPayload.unreadIndicators.red, true);
  assert.strictEqual(adminPayload.unreadIndicators.white, true);
  assert.ok(adminPayload.notifications.some((n) => n.id === 'order-prose:NP-101' && n.indicatorColor === 'yellow'));
  assert.ok(adminPayload.notifications.some((n) => n.id === 'order-store:NS-102' && n.indicatorColor === 'red'));
  assert.ok(adminPayload.notifications.some((n) => n.submissionId === 'sub-poem-pending-1' && n.indicatorColor === 'white'));
  assert.ok(adminPayload.notifications.some((n) => n.submissionId === 'sub-prose-pending-1' && n.indicatorColor === 'white'));

  // Auth guard server check + User HTTP route checks
  const app = express();
  registerAuthorMiddlewareAndRawRoutes(app);
  app.use(express.json());
  registerCatalogRoutes(app);
  registerAuthorRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const token1 = issueGuestSessionToken(userOne, 'google');
    const token2 = issueGuestSessionToken(userTwo, 'google');

    // 2. Unauthenticated or non-admin callers must be rejected on admin notifications
    const unauthAdminGet = await fetch(`${baseUrl}/api/author/notifications`);
    assert.strictEqual(unauthAdminGet.status, 401);
    const readerAdminGet = await fetch(`${baseUrl}/api/author/notifications`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    assert.strictEqual(readerAdminGet.status, 401);

    // 3. Authenticated User 1 receives poem reply (emerald), prose reply (red), and feedback reply (yellow)
    const user1Res = await fetch(`${baseUrl}/api/user/notifications`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    assert.strictEqual(user1Res.status, 200);
    const user1Json = (await user1Res.json()) as {
      unreadCount: number;
      unreadIndicators: { submission: boolean; feedback: boolean; colors: string[] };
      notifications: Array<{ id: string; kind: string; indicatorColor: string; unread: boolean }>;
    };
    assert.strictEqual(user1Json.unreadCount, 3);
    assert.strictEqual(user1Json.unreadIndicators.submission, true);
    assert.strictEqual(user1Json.unreadIndicators.feedback, true);
    assert.ok(user1Json.unreadIndicators.colors.includes('emerald'));
    assert.ok(user1Json.unreadIndicators.colors.includes('red'));
    assert.ok(user1Json.unreadIndicators.colors.includes('yellow'));

    // 4. Isolation: User 2 cannot see User 1's replies or feedback
    const user2Res = await fetch(`${baseUrl}/api/user/notifications`, {
      headers: { Authorization: `Bearer ${token2}` },
    });
    assert.strictEqual(user2Res.status, 200);
    const user2Json = (await user2Res.json()) as { unreadCount: number; notifications: unknown[] };
    assert.strictEqual(user2Json.unreadCount, 0);
    assert.strictEqual(user2Json.notifications.length, 0);

    // 5. Cross-origin POST /api/user/notifications/read is blocked with 403
    const crossOriginRead = await fetch(`${baseUrl}/api/user/notifications/read`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
        Authorization: `Bearer ${token1}`,
      },
      body: JSON.stringify({ markAll: true }),
    });
    assert.strictEqual(crossOriginRead.status, 403);

    // 6. Same-origin mark-all-read marks User 1's submission & feedback notifications read
    const okRead = await fetch(`${baseUrl}/api/user/notifications/read`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${token1}`,
      },
      body: JSON.stringify({ markAll: true }),
    });
    assert.strictEqual(okRead.status, 200);

    const afterReadRes = await fetch(`${baseUrl}/api/user/notifications`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    const afterReadJson = (await afterReadRes.json()) as {
      unreadCount: number;
      notifications: Array<{ id: string }>;
    };
    assert.strictEqual(afterReadJson.unreadCount, 0);
    assert.strictEqual(afterReadJson.notifications.length, 3);
    assert.strictEqual(
      db.poemSubmissions.find((s) => s.id === 'sub-poem-approved-1')?.readByAuthorUser,
      true
    );
    assert.strictEqual(
      db.proseSubmissions.find((s) => s.id === 'sub-prose-rejected-1')?.readByAuthorUser,
      true
    );
    assert.strictEqual(db.feedback.find((f) => f.id === 'fb-notif-1')?.readByUser, true);

    // 7. Cross-origin POST /api/user/notifications/delete is blocked with 403
    const crossOriginUserDelete = await fetch(`${baseUrl}/api/user/notifications/delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
        Authorization: `Bearer ${token1}`,
      },
      body: JSON.stringify({ deleteAll: true }),
    });
    assert.strictEqual(crossOriginUserDelete.status, 403);

    // 8. Delete single user notification, then delete all remaining user notifications
    const targetUserNotifId = afterReadJson.notifications[0].id;
    const singleUserDelete = await fetch(`${baseUrl}/api/user/notifications/delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${token1}`,
      },
      body: JSON.stringify({ ids: [targetUserNotifId] }),
    });
    assert.strictEqual(singleUserDelete.status, 200);

    const afterSingleUserDelRes = await fetch(`${baseUrl}/api/user/notifications`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    const afterSingleUserDelJson = (await afterSingleUserDelRes.json()) as {
      notifications: Array<{ id: string }>;
    };
    assert.strictEqual(afterSingleUserDelJson.notifications.length, 2);
    assert.strictEqual(
      afterSingleUserDelJson.notifications.some((n) => n.id === targetUserNotifId),
      false
    );

    const bulkUserDelete = await fetch(`${baseUrl}/api/user/notifications/delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${token1}`,
      },
      body: JSON.stringify({ deleteAll: true }),
    });
    assert.strictEqual(bulkUserDelete.status, 200);

    const afterBulkUserDelRes = await fetch(`${baseUrl}/api/user/notifications`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    const afterBulkUserDelJson = (await afterBulkUserDelRes.json()) as {
      notifications: unknown[];
      unreadCount: number;
    };
    assert.strictEqual(afterBulkUserDelJson.notifications.length, 0);
    assert.strictEqual(afterBulkUserDelJson.unreadCount, 0);

    // 9. Admin notification deletion auth, CSRF guard, single & bulk delete (underlying records remain intact)
    const nonAdminDelete = await fetch(`${baseUrl}/api/author/notifications/delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${token1}`,
      },
      body: JSON.stringify({ ids: ['order-prose:NP-101'] }),
    });
    assert.strictEqual(nonAdminDelete.status, 401);

    const crossOriginAdminDelete = await fetch(`${baseUrl}/api/author/notifications/delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ ids: ['order-prose:NP-101'] }),
    });
    assert.strictEqual(crossOriginAdminDelete.status, 403);

    const singleAdminDelete = await fetch(`${baseUrl}/api/author/notifications/delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ ids: ['order-prose:NP-101'] }),
    });
    assert.strictEqual(singleAdminDelete.status, 200);

    const afterSingleAdminRes = await fetch(`${baseUrl}/api/author/notifications`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const afterSingleAdminJson = (await afterSingleAdminRes.json()) as {
      notifications: Array<{ id: string }>;
    };
    assert.strictEqual(
      afterSingleAdminJson.notifications.some((n) => n.id === 'order-prose:NP-101'),
      false
    );
    assert.strictEqual(
      afterSingleAdminJson.notifications.some((n) => n.id === 'order-store:NS-102'),
      true
    );

    const bulkAdminDelete = await fetch(`${baseUrl}/api/author/notifications/delete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ deleteAll: true, upToIso: nowIso }),
    });
    assert.strictEqual(bulkAdminDelete.status, 200);

    const afterBulkAdminRes = await fetch(`${baseUrl}/api/author/notifications`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const afterBulkAdminJson = (await afterBulkAdminRes.json()) as {
      notifications: unknown[];
      unreadCount: number;
    };
    assert.strictEqual(afterBulkAdminJson.notifications.length, 0);
    assert.strictEqual(afterBulkAdminJson.unreadCount, 0);
    assert.ok(db.orders.some((o) => o.orderCode === 'NP-101'));
  } finally {
    db.orders = originalOrders;
    db.poemSubmissions = originalPoemSubs;
    db.proseSubmissions = originalProseSubs;
    db.feedback = originalFeedback;
    db.guestAccounts = originalAccounts;
    db.adminNotificationState = originalAdminNotifState;
    db.userReadNotificationIds = originalUserReadIds;
    db.userDeletedNotificationIds = originalUserDeletedIds;
    saveDatabase(db, {
      flushDelayMs: 0,
      slices: ['meta', 'poems', 'prose', 'community'],
      ordersDirty: ['NP-101', 'NS-102'],
    });
    if (prevDisableTestBypass === undefined) {
      delete process.env.DISABLE_DEV_AUTH_BYPASS;
    } else {
      process.env.DISABLE_DEV_AUTH_BYPASS = prevDisableTestBypass;
    }
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Activity leaderboard awards +1 point per published community poem and prose work', () => {
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = 'admin-works-lb@example.com';

  try {
    const db = structuredClone(INITIAL_DATABASE);
    db.reviews = [];
    db.orders = [];
    db.poems = [
      {
        id: 'admin-poem-1',
        title: 'Авторський вірш',
        cycle: 'Цикл',
        year: 2026,
        excerpt: '...',
        content: 'Текст',
        isCommunity: false,
        authorUid: 'guest_author_1',
      },
      {
        id: 'comm-poem-by-uid',
        title: 'Вірш читачки 1',
        cycle: 'Вірші читачів',
        year: 2026,
        excerpt: '...',
        content: 'Текст 1',
        isCommunity: true,
        authorUid: 'guest_writer_1',
        authorName: 'Поетеса',
      },
      {
        id: 'comm-poem-by-google-uid',
        title: 'Вірш читачки 2',
        cycle: 'Вірші читачів',
        year: 2026,
        excerpt: '...',
        content: 'Текст 2',
        isCommunity: true,
        authorUid: 'fb_writer_1',
        authorName: 'Поетеса',
      },
    ];
    db.prose = [
      {
        id: 'comm-prose-by-uid',
        title: 'Оповідання читачки',
        genre: 'Оповідання',
        pages: 2,
        publishedAt: '2026-12-01',
        slogan: 'Слоган',
        excerpt: 'Уривок',
        content: 'Повний текст оповідання',
        isCommunity: true,
        authorUid: 'fb_writer_1',
        authorName: 'Поетеса',
      },
      {
        id: 'comm-prose-same-uid-no-double',
        title: 'Проза автора з однаковим uid',
        genre: 'Есе',
        pages: 1,
        publishedAt: '2026-12-01',
        slogan: 'Слоган',
        excerpt: 'Уривок',
        content: 'Текст',
        isCommunity: true,
        authorUid: 'same_uid_user',
        authorName: 'Есеїст',
      },
    ];
    db.guestAccounts = [
      {
        uid: 'guest_admin_works',
        googleUid: 'fb_admin_works',
        displayName: 'Адмін',
        email: 'admin-works-lb@example.com',
        likedPoemIds: [],
        purchasesCount: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        uid: 'guest_writer_1',
        googleUid: 'fb_writer_1',
        displayName: 'Поетеса',
        email: 'writer1@example.com',
        likedPoemIds: [],
        purchasesCount: 0,
        createdAt: '2026-01-02T00:00:00.000Z',
      },
      {
        uid: 'same_uid_user',
        googleUid: 'same_uid_user',
        displayName: 'Есеїст',
        email: 'essayist@example.com',
        likedPoemIds: [],
        purchasesCount: 0,
        createdAt: '2026-01-03T00:00:00.000Z',
      },
    ];

    const { activityRanked } = computeLeaderboardRankings(db);
    const writerEntry = activityRanked.find((e) => e.uid === 'guest_writer_1');
    const essayistEntry = activityRanked.find((e) => e.uid === 'same_uid_user');
    assert.ok(writerEntry);
    assert.strictEqual(writerEntry.publishedWorksCount, 3);
    assert.strictEqual(writerEntry.points, 3);
    assert.ok(essayistEntry);
    assert.strictEqual(essayistEntry.publishedWorksCount, 1);
    assert.strictEqual(essayistEntry.points, 1);
  } finally {
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
  }
});

test('Activity leaderboard excludes pre-reset community works after activityResetAt and counts new post-reset works', () => {
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = 'admin-reset-works-lb@example.com';

  try {
    const preResetMs = Date.parse('2026-12-09T08:27:06.164Z');
    const resetIso = '2026-12-10T14:30:16.427Z';
    const postResetMs = Date.parse('2026-12-11T10:00:00.000Z');

    const db = structuredClone(INITIAL_DATABASE);
    db.activityResetAt = resetIso;
    db.reviews = [];
    db.orders = [];
    db.poems = [
      {
        id: `poem-comm-${preResetMs.toString(36)}-a1b2`,
        title: 'Старий вірш',
        cycle: 'Вірші читачів',
        year: 2026,
        excerpt: '...',
        content: 'Текст',
        isCommunity: true,
        authorUid: 'reader_old_1',
        authorName: 'Intro',
      },
      {
        id: `poem-comm-${postResetMs.toString(36)}-c3d4`,
        title: 'Новий вірш',
        cycle: 'Вірші читачів',
        year: 2026,
        excerpt: '...',
        content: 'Текст 2',
        isCommunity: true,
        authorUid: 'reader_new_1',
        authorName: 'Новачок',
      },
    ];
    db.prose = [
      {
        id: `prose-comm-${preResetMs.toString(36)}-e5f6`,
        title: 'Стара проза',
        genre: 'Оповідання',
        pages: 1,
        publishedAt: '9 грудня 2026 р.',
        slogan: '',
        excerpt: '...',
        content: 'Текст',
        isCommunity: true,
        authorUid: 'reader_old_1',
        authorName: 'Intro',
      },
    ];
    db.guestAccounts = [
      {
        uid: 'reader_old_1',
        displayName: 'Intro',
        email: 'intro@example.com',
        likedPoemIds: [],
        purchasesCount: 0,
        createdAt: '2026-12-01T00:00:00.000Z',
      },
      {
        uid: 'reader_new_1',
        displayName: 'Новачок',
        email: 'new@example.com',
        likedPoemIds: [],
        purchasesCount: 0,
        createdAt: '2026-12-11T09:00:00.000Z',
      },
    ];

    const { activityRanked, lookup } = computeLeaderboardRankings(db);
    assert.strictEqual(activityRanked.some((e) => e.uid === 'reader_old_1'), false);
    assert.strictEqual(lookup.get('reader_old_1', 'Intro')?.activityRank, undefined);
    const newEntry = activityRanked.find((e) => e.uid === 'reader_new_1');
    assert.ok(newEntry);
    assert.strictEqual(newEntry.publishedWorksCount, 1);
    assert.strictEqual(newEntry.points, 1);
    assert.strictEqual(newEntry.rank, 1);
  } finally {
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
  }
});

test('GET /api/users/:uid/works returns published community poems and prose with full readable text', async () => {
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = 'admin-works-route@example.com';

  const db = ensureDatabase();
  const originalPoems = [...db.poems];
  const originalProse = [...db.prose];
  const originalAccounts = [...db.guestAccounts];
  const originalChatMessages = [...(db.chatMessages || [])];

  const userAccount = {
    uid: 'guest_works_user_1',
    googleUid: 'fb_works_user_1',
    displayName: 'Наталія',
    email: 'natalia-works@example.com',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const adminAccount = {
    uid: 'guest_works_admin_1',
    googleUid: 'fb_works_admin_1',
    displayName: 'Андрій Даньків',
    email: 'admin-works-route@example.com',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  db.guestAccounts = [...originalAccounts, userAccount, adminAccount];
  db.poems = [
    {
      id: 'author-poem-works-1',
      title: 'Авторський вірш',
      cycle: 'Збірка',
      year: 2026,
      excerpt: 'Уривок',
      content: 'Повний авторський вірш',
      isCommunity: false,
    },
    {
      id: 'user-poem-works-1',
      title: 'Вірш Наталії',
      cycle: 'Вірші читачів',
      year: 2026,
      excerpt: 'Коротко',
      content: 'Повний текст вірша Наталії',
      isCommunity: true,
      authorUid: 'fb_works_user_1',
      authorName: 'Наталія',
    },
    {
      id: 'other-user-poem-works-1',
      title: 'Чужий вірш',
      cycle: 'Вірші читачів',
      year: 2026,
      excerpt: 'Коротко',
      content: 'Чужий текст',
      isCommunity: true,
      authorUid: 'someone_else',
      authorName: 'Інший',
    },
  ];
  db.prose = [
    {
      id: 'user-prose-works-1',
      title: 'Проза Наталії',
      genre: 'Новела',
      pages: 3,
      publishedAt: '2026-12-01',
      slogan: 'Слоган',
      excerpt: 'Уривок',
      content: 'Повний текст прози Наталії.',
      accessMode: 'public',
      isCommunity: true,
      authorUid: 'guest_works_user_1',
      authorName: 'Наталія',
    },
  ];
  db.chatMessages = [
    {
      id: 'msg-works-1',
      authorUid: 'fb_works_user_1',
      authorName: 'Наталія',
      text: 'Привіт!',
      createdAt: '2026-12-01T10:00:00.000Z',
    },
  ];

  const app = express();
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // System news pseudo-uid returns 404
    const sysRes = await fetch(`${baseUrl}/api/users/system_news/works`);
    assert.strictEqual(sysRes.status, 404);

    // Querying by firebaseUid resolves both googleUid-authored poem and guestUid-authored prose
    const userRes = await fetch(`${baseUrl}/api/users/${encodeURIComponent('fb_works_user_1')}/works`);
    assert.strictEqual(userRes.status, 200);
    const userJson = (await userRes.json()) as {
      user: { uid: string; displayName: string; isAdmin?: boolean };
      poems: Array<{ id: string; content: string }>;
      prose: Array<{ id: string; content: string; isLocked?: boolean }>;
    };
    assert.strictEqual(userJson.user.displayName, 'Наталія');
    assert.strictEqual(userJson.poems.length, 1);
    assert.strictEqual(userJson.poems[0].id, 'user-poem-works-1');
    assert.strictEqual(userJson.poems[0].content, 'Повний текст вірша Наталії');
    assert.strictEqual(userJson.prose.length, 1);
    assert.strictEqual(userJson.prose[0].id, 'user-prose-works-1');
    assert.strictEqual(userJson.prose[0].content, 'Повний текст прози Наталії.');
    assert.strictEqual(userJson.prose[0].isLocked, false);

    // Querying admin account returns only non-community (author) works
    const adminRes = await fetch(`${baseUrl}/api/users/${encodeURIComponent('fb_works_admin_1')}/works`);
    assert.strictEqual(adminRes.status, 200);
    const adminJson = (await adminRes.json()) as {
      user: { isAdmin?: boolean };
      poems: Array<{ id: string }>;
      prose: Array<{ id: string }>;
    };
    assert.strictEqual(adminJson.user.isAdmin, true);
    assert.deepStrictEqual(
      adminJson.poems.map((p) => p.id),
      ['author-poem-works-1']
    );
    assert.strictEqual(adminJson.prose.length, 0);
  } finally {
    db.poems = originalPoems;
    db.prose = originalProse;
    db.guestAccounts = originalAccounts;
    db.chatMessages = originalChatMessages;
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('/api/catalog/me returns all purchase types (ebook, physical, wip_gdoc, prose_access) and blocks unverified email claims', async () => {
  const crypto = await import('node:crypto');
  const { issueGuestSessionToken } = await import('./auth.ts');
  const db = ensureDatabase();
  const originalProducts = [...db.products];
  const originalProse = [...db.prose];
  const originalAccounts = [...db.guestAccounts];
  const originalOrders = [...db.orders];

  const buyerEmail = 'all-purchases-verified@example.com';
  const buyerEmailHash = crypto
    .createHash('sha256')
    .update(`dankiv-email-lookup-v1:${buyerEmail}`)
    .digest('hex');

  const verifiedAccount = {
    uid: 'guest_all_purchases_1',
    googleUid: 'fb_all_purchases_1',
    displayName: 'Верифікована Читачка',
    email: buyerEmail,
    emailVerified: true,
    likedPoemIds: [],
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  const unverifiedEmailAccount = {
    uid: 'guest_unverified_email_1',
    displayName: 'Непідтверджений Гість',
    email: buyerEmail,
    emailVerified: false,
    likedPoemIds: [],
    createdAt: '2026-01-02T00:00:00.000Z',
  };

  db.products = [
    {
      id: 'ebook-me-1',
      type: 'ebook',
      title: 'Електронна книга',
      subtitle: 'PDF',
      priceUah: 150,
      coverImage: '/eb.jpg',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
      formats: 'EPUB, PDF',
      ebookFileName: 'book.epub',
    },
    {
      id: 'paper-me-1',
      type: 'paper_book',
      title: 'Паперова книга',
      subtitle: 'Тверда обкладинка',
      priceUah: 420,
      coverImage: '/pb.jpg',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
    },
    {
      id: 'gdoc-me-1',
      type: 'wip_gdoc',
      title: 'Робоча чернетка роману',
      subtitle: 'Google Docs',
      priceUah: 120,
      coverImage: '/gd.jpg',
      description: 'Опис',
      sampleExcerpt: 'Уривок',
      gdocGuestUrl: 'https://docs.google.com/document/d/demo-doc',
      progressLabel: 'Розділ 4',
    },
  ];
  db.prose = [
    {
      id: 'prose-me-1',
      title: 'Платна новела',
      genre: 'Новела',
      pages: 18,
      publishedAt: '2026-03-01',
      slogan: 'Слоган',
      excerpt: 'Вступ',
      content: 'Повний текст новели.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 90,
    },
  ];
  db.guestAccounts = [...originalAccounts, verifiedAccount, unverifiedEmailAccount];
  db.orders = [
    ...originalOrders,
    {
      orderCode: 'AD-ME-STORE-1',
      guestUid: 'fb_all_purchases_1',
      buyerName: 'Верифікована Читачка',
      buyerEmail,
      buyerEmailHash,
      totalUah: 690,
      createdAt: '2026-04-01T10:00:00.000Z',
      payment: {
        status: 'paid',
        providerLabel: 'monobank',
        method: 'monobank',
        transactionId: 'tx-me-1',
        paidAt: '2026-04-01T10:01:00.000Z',
      },
      items: [
        {
          productId: 'ebook-me-1',
          orderCode: 'AD-ME-STORE-1',
          title: 'Стара назва електронної книги',
          type: 'ebook',
          purchasedAt: '2026-04-01T10:01:00.000Z',
        },
        {
          productId: 'paper-me-1',
          orderCode: 'AD-ME-STORE-1',
          title: 'Паперова книга',
          type: 'paper_book',
          purchasedAt: '2026-04-01T10:01:00.000Z',
        },
        {
          productId: 'gdoc-me-1',
          orderCode: 'AD-ME-STORE-1',
          title: 'Робоча чернетка роману',
          type: 'wip_gdoc',
          purchasedAt: '2026-04-01T10:01:00.000Z',
        },
      ],
    },
    {
      orderCode: 'AD-ME-PROSE-2',
      buyerName: 'Верифікована Читачка',
      buyerEmail,
      buyerEmailHash,
      totalUah: 90,
      createdAt: '2026-04-02T12:00:00.000Z',
      payment: {
        status: 'paid',
        providerLabel: 'monobank',
        method: 'monobank',
        transactionId: 'tx-me-2',
        paidAt: '2026-04-02T12:01:00.000Z',
      },
      items: [
        {
          productId: 'prose-me-1',
          proseId: 'prose-me-1',
          orderCode: 'AD-ME-PROSE-2',
          title: 'Платна новела',
          type: 'prose_access',
          purchasedAt: '2026-04-02T12:01:00.000Z',
        },
      ],
    },
  ];

  const app = express();
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Verified user gets ALL 4 purchase types across googleUid & verified emailHash
    const verifiedToken = issueGuestSessionToken(verifiedAccount, 'google');
    const verifiedRes = await fetch(`${baseUrl}/api/catalog/me`, {
      headers: { Authorization: `Bearer ${verifiedToken}` },
    });
    assert.strictEqual(verifiedRes.status, 200);
    const verifiedJson = (await verifiedRes.json()) as {
      purchasedAccess: Array<{
        productId: string;
        type: string;
        title: string;
        orderCode: string;
        downloadUrl?: string;
        gdocGuestUrl?: string;
        shippingSummary?: string;
      }>;
    };
    assert.strictEqual(verifiedJson.purchasedAccess.length, 4);
    const eb = verifiedJson.purchasedAccess.find((i) => i.productId === 'ebook-me-1');
    const pb = verifiedJson.purchasedAccess.find((i) => i.productId === 'paper-me-1');
    const gd = verifiedJson.purchasedAccess.find((i) => i.productId === 'gdoc-me-1');
    const pr = verifiedJson.purchasedAccess.find((i) => i.productId === 'prose-me-1');
    assert.ok(eb && pb && gd && pr);
    assert.strictEqual(eb.title, 'Електронна книга');
    assert.strictEqual(eb.downloadUrl, '/api/ebooks/ebook-me-1/download?order=AD-ME-STORE-1');
    assert.strictEqual(pb.shippingSummary, 'Доставку оформлено');
    assert.strictEqual(gd.gdocGuestUrl, 'https://docs.google.com/document/d/demo-doc');
    assert.strictEqual(pr.orderCode, 'AD-ME-PROSE-2');

    // 2. Unverified email account MUST NOT receive orders belonging to that email
    const unverifiedToken = issueGuestSessionToken(unverifiedEmailAccount, 'google');
    const unverifiedRes = await fetch(`${baseUrl}/api/catalog/me`, {
      headers: { Authorization: `Bearer ${unverifiedToken}` },
    });
    assert.strictEqual(unverifiedRes.status, 200);
    const unverifiedJson = (await unverifiedRes.json()) as {
      purchasedAccess: unknown[];
    };
    assert.strictEqual(unverifiedJson.purchasedAccess.length, 0);
  } finally {
    db.products = originalProducts;
    db.prose = originalProse;
    db.guestAccounts = originalAccounts;
    db.orders = originalOrders;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Reader poem & prose submissions support photo upload, persistence, editing, and clearing', async () => {
  const fs = await import('fs');
  const path = await import('path');
  const { saveDatabase, UPLOADS_DIR } = await import('./db.ts');
  const { issueGuestSessionToken } = await import('./auth.ts');

  const db = ensureDatabase();
  const originalPoemSubs = [...(db.poemSubmissions || [])];
  const originalProseSubs = [...(db.proseSubmissions || [])];
  const originalAccounts = [...db.guestAccounts];
  const createdUploadFiles: string[] = [];

  const reader = {
    uid: 'guest_photo_submitter',
    googleUid: 'fb_photo_submitter',
    displayName: 'Автор Фото',
    email: 'photo-submitter@example.com',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-12-05T09:00:00.000Z',
  };

  db.guestAccounts = [...db.guestAccounts.filter((a) => a.uid !== reader.uid), reader];
  db.poemSubmissions = [];
  db.proseSubmissions = [];
  saveDatabase(db, { flushDelayMs: 0, slices: ['poems', 'prose'] });

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  // Minimal 1x1 transparent PNG
  const tinyPngDataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const token = issueGuestSessionToken(reader, 'google');

    // 1. Unauthenticated upload must fail with 401
    const unauthRes = await fetch(`${baseUrl}/api/poems/upload-image`, {
      method: 'POST',
      headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl: tinyPngDataUrl }),
    });
    assert.strictEqual(unauthRes.status, 401);

    // 2. Invalid dataUrl must fail with 400
    const badRes = await fetch(`${baseUrl}/api/prose/upload-image`, {
      method: 'POST',
      headers: { Origin: baseUrl, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl: 'https://example.com/not-data-url.png' }),
    });
    assert.strictEqual(badRes.status, 400);

    // 3. Upload poem image
    const poemUpRes = await fetch(`${baseUrl}/api/poems/upload-image`, {
      method: 'POST',
      headers: { Origin: baseUrl, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl: tinyPngDataUrl }),
    });
    assert.strictEqual(poemUpRes.status, 201);
    const poemUpJson = (await poemUpRes.json()) as { url: string };
    assert.match(poemUpJson.url, /^\/uploads\/poem-sub-/);
    createdUploadFiles.push(path.join(UPLOADS_DIR, path.basename(poemUpJson.url)));

    // 4. Upload two prose images
    const proseUrls: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const proseUpRes = await fetch(`${baseUrl}/api/prose/upload-image`, {
        method: 'POST',
        headers: { Origin: baseUrl, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl: tinyPngDataUrl }),
      });
      assert.strictEqual(proseUpRes.status, 201);
      const proseUpJson = (await proseUpRes.json()) as { url: string };
      assert.match(proseUpJson.url, /^\/uploads\/prose-sub-/);
      proseUrls.push(proseUpJson.url);
      createdUploadFiles.push(path.join(UPLOADS_DIR, path.basename(proseUpJson.url)));
    }

    // 5. Submit poem with uploaded imageUrl + imagePalette
    const poemCreateRes = await fetch(`${baseUrl}/api/poems/submissions`, {
      method: 'POST',
      headers: { Origin: baseUrl, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Вірш із фото',
        content: 'Рядок перший\nРядок другий',
        imageUrl: poemUpJson.url,
        imagePalette: { background: '#1A2B3C', text: '#F5F5F5', isDark: true },
      }),
    });
    assert.strictEqual(poemCreateRes.status, 201);
    const poemCreateJson = (await poemCreateRes.json()) as {
      submission: { id: string; imageUrl?: string; imagePalette?: { background: string } };
    };
    assert.strictEqual(poemCreateJson.submission.imageUrl, poemUpJson.url);
    assert.strictEqual(poemCreateJson.submission.imagePalette?.background, '#1A2B3C');

    // 6. Edit poem submission to clear imageUrl
    const poemClearRes = await fetch(
      `${baseUrl}/api/poems/submissions/${encodeURIComponent(poemCreateJson.submission.id)}`,
      {
        method: 'PUT',
        headers: { Origin: baseUrl, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageUrl: null, imagePalette: null }),
      }
    );
    assert.strictEqual(poemClearRes.status, 200);
    const poemClearJson = (await poemClearRes.json()) as {
      submission: { imageUrl?: string; imagePalette?: unknown };
    };
    assert.strictEqual(poemClearJson.submission.imageUrl, undefined);
    assert.strictEqual(poemClearJson.submission.imagePalette, undefined);

    // 7. Submit prose with moodboardUrls
    const proseCreateRes = await fetch(`${baseUrl}/api/prose/submissions`, {
      method: 'POST',
      headers: { Origin: baseUrl, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Проза з фото',
        content: 'Перший абзац тексту.\n\nДругий абзац тексту.',
        moodboardUrls: proseUrls,
      }),
    });
    assert.strictEqual(proseCreateRes.status, 201);
    const proseCreateJson = (await proseCreateRes.json()) as {
      submission: { id: string; moodboardUrls?: string[] };
    };
    assert.deepStrictEqual(proseCreateJson.submission.moodboardUrls, proseUrls);

    // 8. Edit prose submission to keep 1 photo, then clear all photos
    const proseUpdateRes = await fetch(
      `${baseUrl}/api/prose/submissions/${encodeURIComponent(proseCreateJson.submission.id)}`,
      {
        method: 'PUT',
        headers: { Origin: baseUrl, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ moodboardUrls: [proseUrls[0]] }),
      }
    );
    assert.strictEqual(proseUpdateRes.status, 200);
    const proseUpdateJson = (await proseUpdateRes.json()) as {
      submission: { moodboardUrls?: string[] };
    };
    assert.deepStrictEqual(proseUpdateJson.submission.moodboardUrls, [proseUrls[0]]);

    const proseClearRes = await fetch(
      `${baseUrl}/api/prose/submissions/${encodeURIComponent(proseCreateJson.submission.id)}`,
      {
        method: 'PUT',
        headers: { Origin: baseUrl, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ moodboardUrls: null }),
      }
    );
    assert.strictEqual(proseClearRes.status, 200);
    const proseClearJson = (await proseClearRes.json()) as {
      submission: { moodboardUrls?: string[] };
    };
    assert.strictEqual(proseClearJson.submission.moodboardUrls, undefined);
  } finally {
    for (const filePath of createdUploadFiles) {
      await fs.promises.unlink(filePath).catch(() => {});
    }
    db.poemSubmissions = originalPoemSubs;
    db.proseSubmissions = originalProseSubs;
    db.guestAccounts = originalAccounts;
    saveDatabase(db, { flushDelayMs: 0, slices: ['poems', 'prose'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
