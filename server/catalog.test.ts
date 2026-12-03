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
      radioTracks?: Array<{ id: string; embedTargetUrl?: string }>;
    };
    assert.strictEqual(catalogJson.poems[0].contentTruncated, true);
    assert.ok(catalogJson.poems[0].content.length < longPoemText.length);
    assert.strictEqual(catalogJson.blog[0].contentTruncated, true);
    assert.ok(catalogJson.blog[0].content.length < longBlogText.length);
    for (const work of catalogJson.prose) {
      assert.strictEqual(work.content, '');
    }
    for (const track of catalogJson.radioTracks || []) {
      assert.strictEqual(track.embedTargetUrl, undefined);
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
      likedRadioTrackIds: string[];
    };
    assert.strictEqual(anonMeJson.authenticated, false);
    assert.strictEqual(anonMeJson.isAuthorized, false);
    assert.deepStrictEqual(anonMeJson.likedPoemIds, []);
    assert.deepStrictEqual(anonMeJson.likedRadioTrackIds, []);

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

test('Authenticated /api/catalog/me returns user likes, ratings, and radio embed targets while /api/catalog remains public', async () => {
  const { issueGuestSessionToken } = await import('./auth.ts');
  const db = ensureDatabase();
  const originalPoems = [...db.poems];
  const originalProse = [...db.prose];
  const originalProducts = [...db.products];
  const originalRadio = [...db.radioTracks];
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
    likedRadioTrackIds: ['radio-me-1'],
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
  db.radioTracks = [
    {
      id: 'radio-me-1',
      title: 'Нічний трек',
      artist: 'Гурт',
      soundcloudUrl: 'https://soundcloud.com/artist/track',
      embedTargetUrl: 'https://api.soundcloud.com/tracks/123456',
      addedAt: '2026-01-01T00:00:00.000Z',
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
      radioTracks: Array<{ id: string; isLiked?: boolean; embedTargetUrl?: string }>;
    };
    assert.strictEqual(publicJson.poems[0].isLiked, false);
    assert.strictEqual(publicJson.poems[0].userRating, null);
    assert.strictEqual(publicJson.prose[0].isLocked, true);
    assert.strictEqual(publicJson.radioTracks[0].embedTargetUrl, undefined);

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
      likedRadioTrackIds: string[];
      poemUserRatings: Record<string, number>;
      proseUserRatings: Record<string, number>;
      productUserRatings: Record<string, number>;
      radioEmbedTargets: Record<string, string>;
    };
    assert.strictEqual(meJson.authenticated, true);
    assert.strictEqual(meJson.isAuthorized, true);
    assert.deepStrictEqual(meJson.likedPoemIds, ['poem-me-1']);
    assert.deepStrictEqual(meJson.likedRadioTrackIds, ['radio-me-1']);
    assert.strictEqual(meJson.poemUserRatings['poem-me-1'], 4.7);
    assert.strictEqual(meJson.proseUserRatings['prose-me-auth-1'], 5);
    assert.strictEqual(meJson.productUserRatings['prod-me-1'], 4.5);
    assert.strictEqual(meJson.radioEmbedTargets['radio-me-1'], 'https://api.soundcloud.com/tracks/123456');
  } finally {
    db.poems = originalPoems;
    db.prose = originalProse;
    db.products = originalProducts;
    db.radioTracks = originalRadio;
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
    likedRadioTrackIds: [],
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

test('Weekly music selection view counter requires auth, deduplicates per user, and persists across edits', async () => {
  const { saveDatabase } = await import('./db.ts');
  const { issueGuestSessionToken } = await import('./auth.ts');
  const { registerAuthorRoutes } = await import('./author.ts');

  const db = ensureDatabase();
  const originalSelections = structuredClone(db.weeklyMusicSelections || []);
  const originalViews = structuredClone(db.weeklyMusicViews || {});
  const originalViewerIds = structuredClone(db.weeklyMusicViewerIds || {});
  const originalAccounts = [...db.guestAccounts];

  const prevDisableTestBypass = process.env.DISABLE_DEV_AUTH_BYPASS;
  const userOne = {
    uid: 'guest_wmusic_viewer_1',
    googleUid: 'fb_wmusic_viewer_1',
    displayName: 'Слухач 1',
    email: 'wmusic1@example.com',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-12-01T08:00:00.000Z',
  };
  const userTwo = {
    uid: 'guest_wmusic_viewer_2',
    googleUid: 'fb_wmusic_viewer_2',
    displayName: 'Слухач 2',
    email: 'wmusic2@example.com',
    likedPoemIds: [],
    purchasesCount: 0,
    createdAt: '2026-12-01T08:05:00.000Z',
  };

  const selectionId = 'wmusic_2026-W49';
  db.guestAccounts = [...originalAccounts, userOne, userTwo];
  db.weeklyMusicSelections = [
    {
      id: selectionId,
      weekKey: '2026-W49',
      periodStart: '2026-11-30',
      periodEnd: '2026-12-06',
      periodLabel: '30 листопада — 6 грудня',
      text: 'Атмосферний треклист',
      photos: [],
      tracks: [
        {
          id: 'tr-1',
          title: 'Нічний блюз',
          artist: 'Виконавець',
          soundcloudUrl: 'https://soundcloud.com/example/night-blues',
          embedTargetUrl: 'https://soundcloud.com/example/night-blues',
        },
      ],
      createdAt: '2026-12-01T08:00:00.000Z',
      updatedAt: '2026-12-01T08:00:00.000Z',
    },
  ];
  db.weeklyMusicViews = {};
  db.weeklyMusicViewerIds = {};
  saveDatabase(db, { flushDelayMs: 0, slices: ['radio', 'community'] });

  const app = express();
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

    // 1. Unauthenticated request must be rejected with 401
    const unauthRes = await fetch(`${baseUrl}/api/weekly-music/${selectionId}/view`, {
      method: 'POST',
      headers: { Origin: baseUrl, 'X-Requested-With': 'XMLHttpRequest' },
    });
    assert.strictEqual(unauthRes.status, 401);

    // 2. First user starts playing a track -> adds 1 view
    const firstPlayRes = await fetch(`${baseUrl}/api/weekly-music/${selectionId}/view`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        'X-Requested-With': 'XMLHttpRequest',
        Authorization: `Bearer ${token1}`,
      },
    });
    assert.strictEqual(firstPlayRes.status, 200);
    const firstPlayJson = (await firstPlayRes.json()) as {
      id: string;
      viewsCount: number;
      added: boolean;
    };
    assert.strictEqual(firstPlayJson.id, selectionId);
    assert.strictEqual(firstPlayJson.viewsCount, 1);
    assert.strictEqual(firstPlayJson.added, true);

    // 3. Same user starts another track in the same selection -> deduplicated
    const repeatPlayRes = await fetch(`${baseUrl}/api/weekly-music/${selectionId}/view`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        'X-Requested-With': 'XMLHttpRequest',
        Authorization: `Bearer ${token1}`,
      },
    });
    assert.strictEqual(repeatPlayRes.status, 200);
    const repeatPlayJson = (await repeatPlayRes.json()) as {
      viewsCount: number;
      added: boolean;
    };
    assert.strictEqual(repeatPlayJson.viewsCount, 1);
    assert.strictEqual(repeatPlayJson.added, false);

    // 4. Second user plays a track -> increments to 2
    const secondUserRes = await fetch(`${baseUrl}/api/weekly-music/${selectionId}/view`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        'X-Requested-With': 'XMLHttpRequest',
        Authorization: `Bearer ${token2}`,
      },
    });
    assert.strictEqual(secondUserRes.status, 200);
    const secondUserJson = (await secondUserRes.json()) as {
      viewsCount: number;
      added: boolean;
    };
    assert.strictEqual(secondUserJson.viewsCount, 2);
    assert.strictEqual(secondUserJson.added, true);

    // 5. Public catalog serializes enriched viewsCount
    const catRes = await fetch(`${baseUrl}/api/catalog`);
    assert.strictEqual(catRes.status, 200);
    const catJson = (await catRes.json()) as {
      weeklyMusicSelections?: Array<{ id: string; viewsCount?: number }>;
    };
    const found = catJson.weeklyMusicSelections?.find((s) => s.id === selectionId);
    assert.strictEqual(found?.viewsCount, 2);
  } finally {
    db.weeklyMusicSelections = originalSelections;
    db.weeklyMusicViews = originalViews;
    db.weeklyMusicViewerIds = originalViewerIds;
    db.guestAccounts = originalAccounts;
    saveDatabase(db, { flushDelayMs: 0, slices: ['radio', 'community'] });
    if (prevDisableTestBypass === undefined) {
      delete process.env.DISABLE_DEV_AUTH_BYPASS;
    } else {
      process.env.DISABLE_DEV_AUTH_BYPASS = prevDisableTestBypass;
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

test('Unified songs catalog and /api/radio serve full list without daily playlists or station tags and keep play stats admin-only', async () => {
  const { saveDatabase } = await import('./db.ts');
  const { issueGuestSessionToken } = await import('./auth.ts');
  const { buildRadioTracks, resetCatalogResponseCaches } = await import('./catalog.ts');

  const db = ensureDatabase();
  const originalRadioTracks = structuredClone(db.radioTracks);
  const originalRadioPlayCounts = structuredClone(db.radioPlayCounts || {});
  const originalRadioLastPlayedAt = structuredClone(db.radioLastPlayedAt || {});
  const originalAccounts = [...db.guestAccounts];
  const prevDisableTestBypass = process.env.DISABLE_DEV_AUTH_BYPASS;
  process.env.DISABLE_DEV_AUTH_BYPASS = '1';

  const nowIso = new Date().toISOString();
  const listener = {
    uid: 'guest-radio-play-listener-1',
    displayName: 'Слухач Пісень',
    email: 'listener-radio@example.com',
    passwordHash: 'hash',
    createdAt: nowIso,
    updatedAt: nowIso,
    likedPoemIds: [] as string[],
    likedRadioTrackIds: [] as string[],
    provider: 'google' as const,
  };

  const testTracks = Array.from({ length: 12 }, (_, i) => ({
    id: `rad-play-test-${String(i + 1).padStart(2, '0')}`,
    title: `Track ${i + 1}`,
    artist: 'Tester',
    soundcloudUrl: `https://soundcloud.com/tester/radio-${i + 1}`,
    order: i,
    addedAt: nowIso,
  }));

  db.guestAccounts = [...originalAccounts, listener];
  db.radioTracks = testTracks;
  db.radioPlayCounts = { 'rad-play-test-02': 15 };
  db.radioLastPlayedAt = { 'rad-play-test-02': nowIso };
  resetCatalogResponseCaches();
  saveDatabase(db, { flushDelayMs: 0, slices: ['radio', 'community'], bumpCatalogRevision: true });

  const app = express();
  app.use(express.json());
  registerCatalogRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const listenerToken = issueGuestSessionToken(listener, 'google');

    // 1. Public catalog serves unified radioTracks without radioDailyPlaylists, station, or admin play stats
    const initialCatalogRes = await fetch(`${baseUrl}/api/catalog`);
    assert.strictEqual(initialCatalogRes.status, 200);
    const initialCatalogJson = (await initialCatalogRes.json()) as {
      radioTracks: Array<Record<string, unknown>>;
      radioDailyPlaylists?: unknown;
    };
    assert.strictEqual(initialCatalogJson.radioTracks.length, 12);
    assert.strictEqual('radioDailyPlaylists' in initialCatalogJson, false);
    assert.strictEqual(
      initialCatalogJson.radioTracks.some(
        (t) => 'playsCount' in t || 'lastPlayedAt' in t || 'station' in t || 'inRepertoire' in t
      ),
      false,
      'Public /api/catalog must never expose playsCount, lastPlayedAt, station, or repertoire fields'
    );

    // 2. Unauthenticated / cross-origin / 404 play tracking rejected
    const unauthPlay = await fetch(`${baseUrl}/api/radio/tracks/rad-play-test-01/play`, {
      method: 'POST',
      headers: { Origin: baseUrl },
    });
    assert.strictEqual(unauthPlay.status, 401);

    const crossOriginPlay = await fetch(`${baseUrl}/api/radio/tracks/rad-play-test-01/play`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        Authorization: `Bearer ${listenerToken}`,
      },
    });
    assert.strictEqual(crossOriginPlay.status, 403);

    const missingPlay = await fetch(`${baseUrl}/api/radio/tracks/nonexistent-track-id/play`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        Authorization: `Bearer ${listenerToken}`,
      },
    });
    assert.strictEqual(missingPlay.status, 404);

    // 3. Valid play increments count + lastPlayedAt silently while omitting private stats for non-admin
    const playRes1 = await fetch(`${baseUrl}/api/radio/tracks/rad-play-test-01/play`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        Authorization: `Bearer ${listenerToken}`,
      },
    });
    assert.strictEqual(playRes1.status, 200);
    const playJson1 = (await playRes1.json()) as Record<string, unknown>;
    assert.strictEqual(playJson1.ok, true);
    assert.strictEqual('playsCount' in playJson1, false);
    assert.strictEqual(db.radioPlayCounts['rad-play-test-01'], 1);
    assert.ok(db.radioLastPlayedAt?.['rad-play-test-01']);

    // 4. Authenticated /api/radio returns all tracks without dailyPlaylists or private play stats for regular listeners
    const guestRadioRes = await fetch(`${baseUrl}/api/radio`, {
      headers: { Authorization: `Bearer ${listenerToken}` },
    });
    assert.strictEqual(guestRadioRes.status, 200);
    const guestRadioJson = (await guestRadioRes.json()) as {
      tracks: Array<Record<string, unknown>>;
      dailyPlaylists?: unknown;
    };
    assert.strictEqual(guestRadioJson.tracks.length, 12);
    assert.strictEqual('dailyPlaylists' in guestRadioJson, false);
    assert.strictEqual(
      guestRadioJson.tracks.some((t) => 'playsCount' in t || 'lastPlayedAt' in t || 'station' in t),
      false,
      'Authenticated regular users must never see playsCount, lastPlayedAt, or station'
    );

    // 5. Admin helper still gets accurate play statistics
    const adminTracks = buildRadioTracks(db, true, listener, true);
    assert.strictEqual(adminTracks.find((t) => t.id === 'rad-play-test-01')?.playsCount, 1);
    assert.strictEqual(adminTracks.find((t) => t.id === 'rad-play-test-02')?.playsCount, 15);
  } finally {
    db.radioTracks = originalRadioTracks;
    db.radioPlayCounts = originalRadioPlayCounts;
    db.radioLastPlayedAt = originalRadioLastPlayedAt;
    db.guestAccounts = originalAccounts;
    resetCatalogResponseCaches();
    saveDatabase(db, { flushDelayMs: 0, slices: ['radio', 'community'], bumpCatalogRevision: true });
    if (prevDisableTestBypass === undefined) {
      delete process.env.DISABLE_DEV_AUTH_BYPASS;
    } else {
      process.env.DISABLE_DEV_AUTH_BYPASS = prevDisableTestBypass;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

