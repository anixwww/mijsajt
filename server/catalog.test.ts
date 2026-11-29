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
      station: 'indie',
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

test('selectRadioStationRepertoire includes 10 newest plus 10 top-rated tracks (20 total) even when likes are 0 or overlap', async () => {
  const { selectRadioStationRepertoire } = await import('../src/utils/radioRepertoire.ts');
  const baseTracks = Array.from({ length: 25 }, (_, i) => ({
    id: `tr-${String(i + 1).padStart(2, '0')}`,
    title: `Track ${i + 1}`,
    artist: 'Artist',
    soundcloudUrl: `https://soundcloud.com/a/t-${i + 1}`,
    station: 'indie' as const,
    order: i,
    addedAt: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
    likesCount: 0,
  }));

  // Case 1: all 0 likes -> 10 newest (tr-16..tr-25) + 10 from remaining (20 total)
  const zeroLikesRep = selectRadioStationRepertoire(baseTracks, 'indie');
  assert.strictEqual(zeroLikesRep.repertoireTracks.length, 20);
  assert.strictEqual(zeroLikesRep.newestIds.size, 10);
  assert.strictEqual(zeroLikesRep.topLikedIds.size, 10);

  // Case 2: newest tracks also have top likes -> still 20 distinct tracks (10 newest + 10 top-rated from rest)
  const withOverlapLikes = baseTracks.map((t, i) => ({
    ...t,
    likesCount: i >= 20 ? 50 : i === 2 ? 12 : i === 5 ? 8 : 0,
  }));
  const overlapRep = selectRadioStationRepertoire(withOverlapLikes, 'indie');
  assert.strictEqual(overlapRep.repertoireTracks.length, 20);
  assert.ok(overlapRep.newestIds.has('tr-25'));
  assert.ok(overlapRep.topLikedIds.has('tr-03'));
  assert.ok(overlapRep.topLikedIds.has('tr-06'));
});


