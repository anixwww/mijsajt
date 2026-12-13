import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import {
  cloudPoemLikesByPoemId,
  cloudPoemLikesByUid,
  registerAuthRoutes,
} from './auth.ts';
import { registerAuthorMiddlewareAndRawRoutes, registerAuthorRoutes } from './author.ts';
import { createBadgeLookup, registerCatalogRoutes } from './catalog.ts';
import { broadcastGlobalChatRefresh, registerChatRoutes } from './chat.ts';
import {
  ensureDatabase,
  ROOT_DIR,
  saveDatabase,
  seenAnalyticsSessionsSet,
  visitorIpSet,
} from './db.ts';
import { cloudSyncState } from './firestoreSync.ts';
import { ALL_DB_SLICES, getSqliteDb, loadSiteDatabaseFromSqlite } from './sqliteStore.ts';

function readFirebaseProjectId(): string {
  const cfgPath = path.join(ROOT_DIR, 'firebase-applet-config.json');
  const raw = fs.readFileSync(cfgPath, 'utf-8');
  const parsed = JSON.parse(raw) as { projectId?: string };
  assert.ok(parsed.projectId, 'Expected firebase-applet-config.json projectId');
  return parsed.projectId;
}

function createSignedFirebaseIdToken(options: {
  privateKey: crypto.KeyObject;
  kid: string;
  projectId: string;
  uid: string;
  email: string;
}): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: options.kid })
  ).toString('base64url');
  const payloadB64 = Buffer.from(
    JSON.stringify({
      aud: options.projectId,
      iss: `https://securetoken.google.com/${options.projectId}`,
      sub: options.uid,
      email: options.email,
      email_verified: true,
      name: 'Site Admin',
      iat: nowSec - 10,
      auth_time: nowSec - 10,
      exp: nowSec + 3600,
    })
  ).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${headerB64}.${payloadB64}`);
  signer.end();
  const signatureB64 = signer.sign(options.privateKey).toString('base64url');
  return `${headerB64}.${payloadB64}.${signatureB64}`;
}

test('POST /api/author/reset-for-launch clears all activity/stats while keeping works, settings, Monobank watermark, and live systems', async () => {
  const projectId = readFirebaseProjectId();
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  const prevEnableFirestoreInTests = process.env.ENABLE_FIRESTORE_IN_TESTS;
  const adminEmail = 'launch-admin@example.com';
  process.env.ADMIN_EMAILS = adminEmail;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const kid = `test-kid-${Date.now()}`;
  const adminToken = createSignedFirebaseIdToken({
    privateKey,
    kid,
    projectId,
    uid: 'admin-fb-uid-1',
    email: adminEmail,
  });

  const prevPublicHydrated = cloudSyncState.publicHydrated;
  const prevCommunityHydrated = cloudSyncState.communityHydrated;
  const prevAdminSecretsHydrated = cloudSyncState.adminSecretsHydrated;
  const prevCloudConfigExists = cloudSyncState.cloudConfigExists;
  cloudSyncState.publicHydrated = true;
  cloudSyncState.communityHydrated = true;
  cloudSyncState.adminSecretsHydrated = true;
  cloudSyncState.cloudConfigExists = true;

  const listedCollections: string[] = [];
  const deletedDocPaths: string[] = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.startsWith('https://www.googleapis.com/robot/v1/metadata/x509/')) {
      return new Response(JSON.stringify({ [kid]: publicKeyPem }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
      });
    }

    if (url.startsWith('https://firestore.googleapis.com/v1/')) {
      if (url.includes(':commit')) {
        const rawBody = typeof init?.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(rawBody) as { writes?: Array<{ delete?: string }> };
        const writes = Array.isArray(parsed.writes) ? parsed.writes : [];
        for (const w of writes) {
          if (w.delete) deletedDocPaths.push(w.delete);
        }
        return new Response(JSON.stringify({ writeResults: writes.map(() => ({})) }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url.includes(':runQuery')) {
        const rawBody = typeof init?.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(rawBody) as {
          structuredQuery?: {
            from?: Array<{ collectionId?: string }>;
            where?: unknown;
          };
        };
        const collection = parsed.structuredQuery?.from?.[0]?.collectionId || '';
        if (collection) {
          listedCollections.push(collection);
        }
        const docRootMatch = url.match(/https:\/\/firestore\.googleapis\.com\/v1\/(.+):runQuery/);
        const docRoot = docRootMatch?.[1] || `projects/${projectId}/databases/(default)/documents`;
        const rows =
          collection && !parsed.structuredQuery?.where
            ? [
                {
                  document: {
                    name: `${docRoot}/${collection}/sample_${collection}_1`,
                    fields: {},
                  },
                },
              ]
            : [];
        return new Response(JSON.stringify(rows), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;

  const app = express();
  registerAuthorMiddlewareAndRawRoutes(app);
  app.use(express.json({ limit: '100kb' }));
  registerAuthRoutes(app, {
    createBadgeLookup,
    getBroadcastGlobalChatRefresh: () => broadcastGlobalChatRefresh,
  });
  registerCatalogRoutes(app);
  registerAuthorRoutes(app);
  registerChatRoutes(app);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  const db = ensureDatabase();
  const savedSnapshot = JSON.stringify(db);

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // Seed preserved content & integrations alongside noisy pre-launch test activity
    db.heroLeadText = 'Збережений підзаголовок';
    db.monobankJarUrl = 'https://send.monobank.ua/jar/testjar123';
    db.monobankJarWatermark = {
      jarId: 'jar_test_1',
      extJarId: 'testjar123',
      lastAmountKopecks: 50000,
      reconciledAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    db.processedMonobankTxIds = ['tx_old_1'];
    db.monobankPersonalJarMap = { testjar123: 'jar_test_1' };

    db.poems = [
      {
        id: 'poem-launch-1',
        title: 'Зимовий текст',
        cycle: 'Тиша',
        year: 2026,
        excerpt: 'Рядок...',
        content: 'Перший рядок\nДругий рядок',
      },
    ];
    db.prose = [
      {
        id: 'prose-launch-1',
        title: 'Оповідання',
        genre: 'Проза',
        pages: 1,
        publishedAt: '2026-01-01',
        slogan: 'Слоган',
        excerpt: 'Уривок',
        content: 'Текст прози',
      },
    ];
    db.blog = [
      {
        id: 'blog-launch-1',
        title: 'Нотатка',
        category: 'Думки',
        publishedAt: '2026-01-01',
        readingMinutes: 3,
        excerpt: 'Уривок',
        content: 'Текст нотатки',
      },
    ];
    db.products = [
      {
        id: 'prod-launch-1',
        title: 'Електронна збірка',
        subtitle: 'Слоган збірки',
        type: 'ebook',
        priceUah: 199,
        description: 'Опис',
        sampleExcerpt: 'Уривок...',
        coverImage: '/src/assets/images/book_cover_1.webp',
        formats: 'EPUB',
      },
    ];
    db.songs = [
      {
        id: 'song-launch-1',
        title: 'Нічна мелодія',
        artist: 'Автор',
        soundcloudUrl: 'https://soundcloud.com/test/night-melody',
        embedTargetUrl: 'https://soundcloud.com/test/night-melody',
        addedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    db.songCollections = [
      {
        id: 'scol-launch-1',
        title: 'Грудень',
        text: 'Зимова підбірка',
        photos: [],
        tracks: [
          {
            id: 'strk-launch-1',
            title: 'Сніг',
            artist: 'Автор',
            soundcloudUrl: 'https://soundcloud.com/test/snow',
            embedTargetUrl: 'https://soundcloud.com/test/snow',
            addedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    db.songLikes = {
      'song-launch-1': ['admin-guest-1', 'reader-guest-1'],
    };
    // Seed pre-launch test activity that MUST be cleared
    db.poemViews = { 'poem-launch-1': 42 };
    db.blogViews = { 'blog-launch-1': 17 };
    db.visitorIpHashes = ['hash1', 'hash2'];
    db.analytics = {
      totalSessions: 5,
      seenSessionIds: ['s1', 's2'],
      totalClicks: 20,
      totalTrackedSeconds: 450,
      clicksByTarget: {
        'poem:poem-launch-1': {
          targetKey: 'poem:poem-launch-1',
          label: 'Зимовий текст',
          category: 'content',
          clicks: 5,
          lastClickedAt: new Date().toISOString(),
        },
      },
      dwellByTarget: {
        'section:home': {
          targetKey: 'section:home',
          label: 'Головна',
          category: 'section',
          totalSeconds: 120,
          sessionsCount: 3,
          maxSeconds: 60,
          lastActiveAt: new Date().toISOString(),
        },
      },
      exitsByMoment: {
        'section:home': {
          momentKey: 'section:home',
          label: 'Головна',
          section: 'home',
          exits: 2,
          totalSessionSeconds: 90,
          avgSessionSeconds: 45,
          lastExitAt: new Date().toISOString(),
        },
      },
      recentEvents: [
        {
          id: 'ev1',
          sessionId: 's1',
          type: 'click',
          targetKey: 'poem:poem-launch-1',
          label: 'Зимовий текст',
          createdAt: new Date().toISOString(),
        },
      ],
      visitRecords: [],
      pwaInstallsCount: 3,
    };
    db.poemVotes = { 'poem-launch-1': { reader_1: 5 } };
    db.proseVotes = { 'prose-launch-1': { reader_1: 5 } };
    db.productVotes = { 'prod-launch-1': { reader_1: 5 } };
    db.weeklyVoteLog = [
      {
        targetType: 'poem',
        targetId: 'poem-launch-1',
        voterKey: 'reader_1',
        rating: 5,
        weekKey: '2026-W01',
        createdAt: new Date().toISOString(),
      },
    ];
    db.weeklyPoems = [
      {
        id: 'wp-1',
        weekKey: '2026-W01',
        periodStart: '2026-01-01',
        periodEnd: '2026-01-07',
        periodLabel: 'Тиждень 1',
        selectedAt: new Date().toISOString(),
        sourcePoemId: 'poem-launch-1',
        authorName: 'Автор',
        title: 'Зимовий текст',
        cycle: 'Тиша',
        content: 'Перший рядок',
        ratingAverage: 5,
        ratingCount: 1,
      },
    ];
    db.weeklyProse = [
      {
        id: 'wpr-1',
        weekKey: '2026-W01',
        periodStart: '2026-01-01',
        periodEnd: '2026-01-07',
        periodLabel: 'Тиждень 1',
        selectedAt: new Date().toISOString(),
        sourceProseId: 'prose-launch-1',
        authorName: 'Автор',
        title: 'Оповідання',
        genre: 'Проза',
        pages: 1,
        content: 'Текст прози',
        ratingAverage: 5,
        ratingCount: 1,
      },
    ];
    db.dismissedWeeklyPoemKeys = ['2026-W01'];
    db.dismissedWeeklyProseKeys = ['2026-W01'];
    db.reviews = [
      {
        id: 'rev-test-1',
        targetType: 'poem',
        targetId: 'poem-launch-1',
        authorUid: 'reader_1',
        authorName: 'Тестовий читач',
        rating: 5,
        comment: 'Тестовий коментар',
        createdAt: new Date().toISOString(),
      },
    ];
    db.recentRatings = [...db.reviews];
    db.deletedReviewIds = ['rev-old-deleted'];
    db.donations = [
      {
        id: 'don-test-1',
        displayName: 'Тестовий донатер',
        amountUah: 250,
        donatedAt: new Date().toISOString(),
      },
    ];
    db.orders = [
      {
        orderCode: 'ORD-TEST-1',
        buyerName: 'Тест Покупець',
        buyerEmail: 'buyer@example.com',
        createdAt: new Date().toISOString(),
        totalUah: 199,
        items: [{ productId: 'prod-launch-1', orderCode: 'ORD-TEST-1', title: 'Електронна збірка', type: 'ebook', purchasedAt: new Date().toISOString() }],
      },
    ];
    db.feedback = [
      {
        id: 'fb-test-1',
        displayName: 'Читач',
        message: 'Тестовий відгук про сайт',
        createdAt: new Date().toISOString(),
      },
    ];
    db.contactMessages = [
      {
        id: 'msg-test-1',
        name: 'Тест',
        contact: 'test@example.com',
        message: 'Тестове повідомлення',
        createdAt: new Date().toISOString(),
        read: false,
      },
    ];
    db.poemSubmissions = [
      {
        id: 'sub-poem-1',
        authorUid: 'reader_1',
        authorName: 'Тест Автор',
        title: 'Тестова заявка',
        cycle: '',
        year: 2026,
        content: 'Текст',
        status: 'pending',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    db.proseSubmissions = [
      {
        id: 'sub-prose-1',
        authorUid: 'reader_1',
        authorName: 'Тест Прозаїк',
        title: 'Заявка прози',
        genre: 'Оповідання',
        slogan: '',
        content: 'Текст прози',
        pages: 1,
        status: 'pending',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    db.chatMessages = [
      {
        id: 'chat-test-1',
        authorUid: 'reader_1',
        authorName: 'Читач',
        text: 'Привіт у чаті',
        createdAt: new Date().toISOString(),
      },
    ];
    db.chatReports = [
      {
        id: 'rep-1',
        messageId: 'chat-test-1',
        messageText: 'Привіт у чаті',
        messageAuthorUid: 'reader_1',
        messageAuthorName: 'Читач',
        reporterUid: 'reader_2',
        reporterName: 'Читач 2',
        reason: 'Спам',
        createdAt: new Date().toISOString(),
      },
    ];
    db.chatMeta = {
      pinnedMessage: {
        id: 'chat-test-1',
        authorName: 'Читач',
        text: 'Привіт у чаті',
        pinnedAt: new Date().toISOString(),
        pinnedBy: 'admin-fb-uid-1',
      },
      slowModeSeconds: 15,
      mutedUsers: {
        reader_1: {
          uid: 'reader_1',
          mutedAt: new Date().toISOString(),
          mutedUntil: new Date(Date.now() + 60_000).toISOString(),
        },
      },
    };
    db.adminNotificationState = { readIds: ['notif-1'] };
    db.userReadNotificationIds = { reader_1: ['n1'] };
    db.guestAccounts = [
      {
        uid: 'admin-guest-1',
        googleUid: 'admin-fb-uid-1',
        displayName: 'Site Admin',
        email: adminEmail,
        likedPoemIds: ['poem-launch-1'],
        likedSongIds: ['song-launch-1'],
        songLikesUpdatedAt: new Date().toISOString(),
        purchasesCount: 2,
        totalTimeSeconds: 900,
        donorChatText: 'Підтримка',
        lastSeenAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      },
      {
        uid: 'reader-guest-1',
        displayName: 'Test Reader',
        email: 'reader@example.com',
        likedPoemIds: ['poem-launch-1'],
        purchasesCount: 1,
        totalTimeSeconds: 300,
        lastSeenAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      },
    ];

    seenAnalyticsSessionsSet.add('s1');
    visitorIpSet.add('hash1');
    cloudPoemLikesByPoemId.set('poem-launch-1', new Set(['admin-fb-uid-1']));
    cloudPoemLikesByUid.set('admin-fb-uid-1', new Set(['poem-launch-1']));

    saveDatabase(db, { flushDelayMs: 0, slices: [...ALL_DB_SLICES], ordersDirty: true });

    // 1. Unauthenticated must return 401
    const unauthRes = await fetch(`${baseUrl}/api/author/reset-for-launch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ confirm: 'RESET_FOR_LAUNCH' }),
    });
    assert.strictEqual(unauthRes.status, 401);

    // 2. Cross-origin must return 403
    const crossOriginRes = await fetch(`${baseUrl}/api/author/reset-for-launch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ confirm: 'RESET_FOR_LAUNCH' }),
    });
    assert.strictEqual(crossOriginRes.status, 403);

    // 3. Missing explicit confirmation must return 400
    const noConfirmRes = await fetch(`${baseUrl}/api/author/reset-for-launch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({}),
    });
    assert.strictEqual(noConfirmRes.status, 400);

    // 4. Valid admin request resets everything cleanly
    const okRes = await fetch(`${baseUrl}/api/author/reset-for-launch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ confirm: 'RESET_FOR_LAUNCH' }),
    });
    assert.strictEqual(okRes.status, 200);
    const okBody = (await okRes.json()) as {
      ok?: boolean;
      activityResetAt?: string;
      firestore?: { ok?: boolean; deletedDocs?: number; failedCollections?: string[] };
    };
    assert.strictEqual(okBody.ok, true);
    assert.ok(okBody.activityResetAt);
    assert.strictEqual(okBody.firestore?.ok, true);
    assert.strictEqual(okBody.firestore?.deletedDocs, 14);
    assert.deepStrictEqual(okBody.firestore?.failedCollections, []);

    // Verify Firestore purge hit activity collections only and never deleted content collections
    for (const col of [
      'poemLikes',
      'songLikes',
      'reviews',
      'workVotes',
      'chatMessages',
      'donations',
      'orders',
      'siteFeedback',
      'weeklyHighlights',
      'poemSubmissions',
      'proseSubmissions',
      'songSubmissions',
      'users',
      'publicProfiles',
    ]) {
      assert.ok(listedCollections.includes(col), `Expected Firestore collection ${col} to be purged`);
      assert.ok(
        deletedDocPaths.some((p) => p.includes(`/${col}/sample_${col}_1`)),
        `Expected batch delete for ${col}`
      );
    }
    assert.strictEqual(
      deletedDocPaths.some(
        (p) =>
          p.includes('/poems/') ||
          p.includes('/prose/') ||
          p.includes('/blog/') ||
          p.includes('/products/') ||
          p.includes('/songs/') ||
          p.includes('/songCollections/') ||
          p.includes('/siteConfig/')
      ),
      false
    );

    // Verify SQLite + in-memory DB state
    const reloaded = loadSiteDatabaseFromSqlite();
    assert.deepStrictEqual(reloaded.poemViews, {});
    assert.deepStrictEqual(reloaded.blogViews, {});
    assert.deepStrictEqual(reloaded.visitorIpHashes, []);
    assert.strictEqual(reloaded.analytics.totalSessions, 0);
    assert.strictEqual(reloaded.analytics.totalClicks, 0);
    assert.strictEqual(reloaded.analytics.pwaInstallsCount, 0);
    assert.deepStrictEqual(reloaded.reviews, []);
    assert.deepStrictEqual(reloaded.recentRatings, []);
    assert.deepStrictEqual(reloaded.donations, []);
    assert.deepStrictEqual(reloaded.orders, []);
    assert.deepStrictEqual(reloaded.feedback, []);
    assert.deepStrictEqual(reloaded.contactMessages, []);
    assert.deepStrictEqual(reloaded.poemSubmissions, []);
    assert.deepStrictEqual(reloaded.proseSubmissions, []);
    assert.deepStrictEqual(reloaded.chatMessages, []);
    assert.deepStrictEqual(reloaded.chatReports, []);
    assert.deepStrictEqual(reloaded.weeklyPoems, []);
    assert.deepStrictEqual(reloaded.weeklyProse, []);
    assert.deepStrictEqual(reloaded.weeklyVoteLog, []);
    assert.deepStrictEqual(reloaded.songLikes, {});
    assert.strictEqual(reloaded.chatMeta?.pinnedMessage, null);
    assert.strictEqual(reloaded.chatMeta?.slowModeSeconds, 0);
    assert.deepStrictEqual(reloaded.chatMeta?.mutedUsers, {});

    // Admin account preserved with zeroed stats, test reader removed
    assert.strictEqual(reloaded.guestAccounts.length, 1);
    assert.strictEqual(reloaded.guestAccounts[0].email, adminEmail);
    assert.deepStrictEqual(reloaded.guestAccounts[0].likedPoemIds, []);
    assert.deepStrictEqual(reloaded.guestAccounts[0].likedSongIds, []);
    assert.strictEqual(reloaded.guestAccounts[0].songLikesUpdatedAt, undefined);
    assert.strictEqual(reloaded.guestAccounts[0].purchasesCount, 0);
    assert.strictEqual(reloaded.guestAccounts[0].totalTimeSeconds, 0);
    assert.strictEqual(reloaded.guestAccounts[0].donorChatText, undefined);

    // Runtime sets/maps cleared
    assert.strictEqual(seenAnalyticsSessionsSet.size, 0);
    assert.strictEqual(visitorIpSet.size, 0);
    assert.strictEqual(cloudPoemLikesByPoemId.size, 0);
    assert.strictEqual(cloudPoemLikesByUid.size, 0);

    const orderCountRow = getSqliteDb()
      .prepare('SELECT COUNT(*) as cnt FROM orders_records')
      .get() as { cnt: number };
    assert.strictEqual(orderCountRow.cnt, 0);

    // Preserved works, settings, and Monobank watermarks
    assert.strictEqual(reloaded.heroLeadText, 'Збережений підзаголовок');
    assert.strictEqual(reloaded.monobankJarUrl, 'https://send.monobank.ua/jar/testjar123');
    assert.strictEqual(reloaded.monobankJarWatermark?.lastAmountKopecks, 50000);
    assert.deepStrictEqual(reloaded.processedMonobankTxIds, ['tx_old_1']);
    assert.deepStrictEqual(reloaded.monobankPersonalJarMap, { testjar123: 'jar_test_1' });
    assert.strictEqual(reloaded.poems.length, 1);
    assert.strictEqual(reloaded.prose.length, 1);
    assert.strictEqual(reloaded.blog.length, 1);
    assert.strictEqual(reloaded.products.length, 1);
    assert.strictEqual(reloaded.songs.length, 1);
    assert.strictEqual(reloaded.songCollections.length, 1);

    // 5. Verify live systems work cleanly right after reset
    const catalogRes = await fetch(`${baseUrl}/api/catalog`);
    assert.strictEqual(catalogRes.status, 200);
    const catalogJson = (await catalogRes.json()) as {
      poems: Array<{ id: string; likesCount?: number; viewsCount?: number }>;
      uniqueVisitors?: number;
    };
    assert.strictEqual(catalogJson.poems.length, 1);
    assert.strictEqual(catalogJson.poems[0].likesCount ?? 0, 0);
    assert.strictEqual(catalogJson.poems[0].viewsCount ?? 0, 0);
    assert.strictEqual(catalogJson.uniqueVisitors ?? 0, 0);

    const viewRes = await fetch(`${baseUrl}/api/poems/poem-launch-1/view`, {
      method: 'POST',
      headers: { Origin: baseUrl },
    });
    assert.strictEqual(viewRes.status, 200);
    const viewJson = (await viewRes.json()) as { viewsCount?: number };
    assert.strictEqual(viewJson.viewsCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
    if (prevEnableFirestoreInTests === undefined) {
      delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    } else {
      process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnableFirestoreInTests;
    }
    cloudSyncState.publicHydrated = prevPublicHydrated;
    cloudSyncState.communityHydrated = prevCommunityHydrated;
    cloudSyncState.adminSecretsHydrated = prevAdminSecretsHydrated;
    cloudSyncState.cloudConfigExists = prevCloudConfigExists;

    const restored = JSON.parse(savedSnapshot) as typeof db;
    Object.assign(db, restored);
    seenAnalyticsSessionsSet.clear();
    visitorIpSet.clear();
    cloudPoemLikesByPoemId.clear();
    cloudPoemLikesByUid.clear();
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 0, slices: [...ALL_DB_SLICES], ordersDirty: true });

    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('POST /api/author/leaderboard/reset-activity clears activity and donations leaderboards while keeping orders, works, songs, and chat', async () => {
  const projectId = readFirebaseProjectId();
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  const prevEnableFirestoreInTests = process.env.ENABLE_FIRESTORE_IN_TESTS;
  const adminEmail = 'leaderboard-admin@example.com';
  process.env.ADMIN_EMAILS = adminEmail;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const kid = `lb-kid-${Date.now()}`;
  const adminToken = createSignedFirebaseIdToken({
    privateKey,
    kid,
    projectId,
    uid: 'admin-lb-uid-1',
    email: adminEmail,
  });

  const prevPublicHydrated = cloudSyncState.publicHydrated;
  const prevCommunityHydrated = cloudSyncState.communityHydrated;
  const prevAdminSecretsHydrated = cloudSyncState.adminSecretsHydrated;
  const prevCloudConfigExists = cloudSyncState.cloudConfigExists;
  cloudSyncState.publicHydrated = true;
  cloudSyncState.communityHydrated = true;
  cloudSyncState.adminSecretsHydrated = true;
  cloudSyncState.cloudConfigExists = true;

  const listedCollections: string[] = [];
  const deletedDocPaths: string[] = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.startsWith('https://www.googleapis.com/robot/v1/metadata/x509/')) {
      return new Response(JSON.stringify({ [kid]: publicKeyPem }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
      });
    }

    if (url.startsWith('https://firestore.googleapis.com/v1/')) {
      if (url.includes(':commit')) {
        const rawBody = typeof init?.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(rawBody) as { writes?: Array<{ delete?: string }> };
        const writes = Array.isArray(parsed.writes) ? parsed.writes : [];
        for (const w of writes) {
          if (w.delete) deletedDocPaths.push(w.delete);
        }
        return new Response(JSON.stringify({ writeResults: writes.map(() => ({})) }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url.includes(':runQuery')) {
        const rawBody = typeof init?.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(rawBody) as {
          structuredQuery?: { from?: Array<{ collectionId?: string }>; where?: unknown };
        };
        const collection = parsed.structuredQuery?.from?.[0]?.collectionId || '';
        if (collection) listedCollections.push(collection);
        const docRootMatch = url.match(/https:\/\/firestore\.googleapis\.com\/v1\/(.+):runQuery/);
        const docRoot = docRootMatch?.[1] || `projects/${projectId}/databases/(default)/documents`;
        const rows =
          collection && !parsed.structuredQuery?.where
            ? [{ document: { name: `${docRoot}/${collection}/sample_${collection}_1`, fields: {} } }]
            : [];
        return new Response(JSON.stringify(rows), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;

  const app = express();
  registerAuthorMiddlewareAndRawRoutes(app);
  app.use(express.json({ limit: '100kb' }));
  registerAuthRoutes(app, {
    createBadgeLookup,
    getBroadcastGlobalChatRefresh: () => broadcastGlobalChatRefresh,
  });
  registerCatalogRoutes(app);
  registerAuthorRoutes(app);
  registerChatRoutes(app);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  const db = ensureDatabase();
  const savedSnapshot = JSON.stringify(db);

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    db.poems = [
      {
        id: 'poem-lb-1',
        title: 'Ранковий вірш',
        cycle: 'Цикл',
        year: 2026,
        excerpt: 'Рядок',
        content: 'Повний текст',
      },
    ];
    db.songs = [
      {
        id: 'song-lb-1',
        title: 'Мелодія',
        artist: 'Автор',
        soundcloudUrl: 'https://soundcloud.com/test/melody',
        embedTargetUrl: 'https://soundcloud.com/test/melody',
        addedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    db.songLikes = { 'song-lb-1': ['reader-lb-1'] };
    db.poemVotes = { 'poem-lb-1': { reader_1: 5 } };
    db.proseVotes = { 'prose-lb-1': { reader_1: 4 } };
    db.productVotes = { 'prod-lb-1': { reader_1: 5 } };
    db.weeklyVoteLog = [
      {
        targetType: 'poem',
        targetId: 'poem-lb-1',
        voterKey: 'reader_1',
        rating: 5,
        weekKey: '2026-W01',
        createdAt: '2026-02-01T00:00:00.000Z',
      },
    ];
    db.reviews = [
      {
        id: 'rev-lb-1',
        targetType: 'poem',
        targetId: 'poem-lb-1',
        authorUid: 'reader-lb-1',
        authorName: 'Читач',
        rating: 5,
        comment: 'Гарно',
        createdAt: '2026-02-01T00:00:00.000Z',
      },
    ];
    db.recentRatings = [...db.reviews];
    db.deletedReviewIds = ['rev-old'];
    db.donations = [
      {
        id: 'don-lb-1',
        displayName: 'Благодійник',
        amountUah: 500,
        donatedAt: '2026-02-01T00:00:00.000Z',
      },
    ];
    db.monobankJarWatermark = {
      jarId: 'jar_lb_1',
      extJarId: 'extjar1',
      lastAmountKopecks: 50000,
      reconciledAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    db.orders = [
      {
        orderCode: 'ORD-KEEP-1',
        buyerName: 'Покупець',
        buyerEmail: 'keep@example.com',
        createdAt: '2026-02-01T00:00:00.000Z',
        totalUah: 199,
        items: [{ productId: 'prod-1', orderCode: 'ORD-KEEP-1', title: 'Книга', type: 'ebook', purchasedAt: '2026-02-01T00:00:00.000Z' }],
      },
    ];
    db.chatMessages = [
      {
        id: 'chat-keep-1',
        authorUid: 'reader-lb-1',
        authorName: 'Читач',
        text: 'Збережений чат',
        createdAt: '2026-02-01T00:00:00.000Z',
      },
    ];
    db.guestAccounts = [
      {
        uid: 'reader-lb-1',
        displayName: 'Читач',
        email: 'reader-lb@example.com',
        likedPoemIds: ['poem-lb-1'],
        likedSongIds: ['song-lb-1'],
        songLikesUpdatedAt: '2026-02-01T00:00:00.000Z',
        purchasesCount: 3,
        totalTimeSeconds: 600,
        donorChatText: 'Топ донатер',
        lastSeenAt: '2026-02-01T00:00:00.000Z',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    cloudPoemLikesByPoemId.set('poem-lb-1', new Set(['reader-lb-1']));
    cloudPoemLikesByUid.set('reader-lb-1', new Set(['poem-lb-1']));
    saveDatabase(db, { flushDelayMs: 0, slices: [...ALL_DB_SLICES], ordersDirty: true });

    const unauthRes = await fetch(`${baseUrl}/api/author/leaderboard/reset-activity`, {
      method: 'POST',
      headers: { Origin: baseUrl },
    });
    assert.strictEqual(unauthRes.status, 401);

    const okRes = await fetch(`${baseUrl}/api/author/leaderboard/reset-activity`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
    });
    assert.strictEqual(okRes.status, 200);
    const okJson = (await okRes.json()) as { ok?: boolean; activityResetAt?: string };
    assert.strictEqual(okJson.ok, true);
    assert.ok(okJson.activityResetAt);

    const reloaded = loadSiteDatabaseFromSqlite();
    assert.strictEqual(reloaded.activityResetAt, okJson.activityResetAt);
    assert.deepStrictEqual(reloaded.donations, []);
    assert.deepStrictEqual(reloaded.reviews, []);
    assert.deepStrictEqual(reloaded.recentRatings, []);
    assert.deepStrictEqual(reloaded.deletedReviewIds, []);
    assert.deepStrictEqual(reloaded.poemVotes, {});
    assert.deepStrictEqual(reloaded.proseVotes, {});
    assert.deepStrictEqual(reloaded.productVotes, {});
    assert.deepStrictEqual(reloaded.songLikes, {});
    assert.deepStrictEqual(reloaded.weeklyVoteLog, []);
    assert.ok(reloaded.monobankJarWatermark?.reconciledAt);
    assert.ok(
      Date.parse(reloaded.monobankJarWatermark.reconciledAt) >= Date.parse(okJson.activityResetAt)
    );

    const acc = reloaded.guestAccounts.find((a) => a.uid === 'reader-lb-1');
    assert.ok(acc);
    assert.deepStrictEqual(acc.likedPoemIds, []);
    assert.deepStrictEqual(acc.likedSongIds, []);
    assert.strictEqual(acc.purchasesCount, 0);
    assert.strictEqual(acc.totalTimeSeconds, 0);
    assert.strictEqual(acc.donorChatText, undefined);

    // Preserved: paid orders, poems, songs, chat messages
    assert.strictEqual(reloaded.orders.length, 1);
    assert.strictEqual(reloaded.orders[0].orderCode, 'ORD-KEEP-1');
    assert.strictEqual(reloaded.poems.length, 1);
    assert.strictEqual(reloaded.songs.length, 1);
    assert.strictEqual(reloaded.chatMessages.length, 1);
    assert.strictEqual(reloaded.chatMessages[0].id, 'chat-keep-1');

    // Firestore leaderboard collections purged; orders/chat/catalog untouched
    for (const col of ['poemLikes', 'songLikes', 'reviews', 'workVotes', 'donations', 'users', 'publicProfiles']) {
      assert.ok(listedCollections.includes(col), `Expected Firestore collection ${col} to be purged`);
    }
    assert.strictEqual(
      deletedDocPaths.some(
        (p) => p.includes('/orders/') || p.includes('/chatMessages/') || p.includes('/songs/') || p.includes('/poems/')
      ),
      false
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (prevAdminEmails === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = prevAdminEmails;
    if (prevEnableFirestoreInTests === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnableFirestoreInTests;

    cloudSyncState.publicHydrated = prevPublicHydrated;
    cloudSyncState.communityHydrated = prevCommunityHydrated;
    cloudSyncState.adminSecretsHydrated = prevAdminSecretsHydrated;
    cloudSyncState.cloudConfigExists = prevCloudConfigExists;

    const restored = JSON.parse(savedSnapshot) as typeof db;
    Object.assign(db, restored);
    seenAnalyticsSessionsSet.clear();
    visitorIpSet.clear();
    cloudPoemLikesByPoemId.clear();
    cloudPoemLikesByUid.clear();
    saveDatabase(db, { flushDelayMs: 0, slices: [...ALL_DB_SLICES], ordersDirty: true });

    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

