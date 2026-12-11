import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import express from 'express';
import { loadSiteDatabaseFromSqlite } from './sqliteStore.ts';
import {
  buildCollectionTrackLikeKey,
  cloudSyncState,
  deletePrivateMediaAssetFromFirestore,
  flushQueuedFirestoreSync,
  getFirestoreSyncStatus,
  hasPrivateMediaAssetInFirestore,
  hydrateAdditiveMissingStateFromFirestore,
  hydrateAdminDonationsFromFirestore,
  hydrateAdminSecretsFromFirestore,
  hydrateAnalyticsFromFirestore,
  hydrateCommunityStateFromFirestore,
  hydrateGuestLikesFromFirestore,
  hydratePublicCatalogFromFirestore,
  loadMediaAssetFromFirestore,
  loadPrivateMediaAssetFromFirestore,
  queueDatabaseSyncToFirestore,
  reconcileFullDatabaseWithFirestore,
  reconcileSongLikesFromAccounts,
  resetFirestoreSyncStateForTest,
  saveMediaAssetToFirestore,
  savePrivateMediaAssetToFirestore,
  setFirestoreSyncFetchForTest,
  syncAdminMonobankStateToFirestore,
  syncAnalyticsToFirestore,
  syncDatabaseToFirestore,
  syncDonationToFirestore,
  syncGuestLikesToFirestore,
  syncPendingDonationsAndOrdersToFirestore,
} from './firestoreSync.ts';
import { ensureAllPublicStateHydrated, resetLikesRuntimeCache } from './auth.ts';
import { registerAuthorMiddlewareAndRawRoutes, registerAuthorRoutes } from './author.ts';
import {
  clearFlushedPendingFirestoreSync,
  enqueuePendingFirestoreSync,
  ensureDatabase,
  inspectMissingMediaFiles,
  isSiteDatabaseEmpty,
  recordDeletedEntityId,
  ROOT_DIR,
  saveDatabase,
  shouldHydrateCatalogFromFirestore,
} from './db.ts';
import { registerAuthorSongsRoutes, registerSongsRoutes } from './songs.ts';
import { INITIAL_DATABASE } from './seedData.ts';

interface StoredFsDoc {
  name: string;
  fields: Record<string, unknown>;
  createTime: string;
  updateTime: string;
}

function createInMemoryFirestoreFetch(store: Map<string, StoredFsDoc>, options?: {
  onRequest?: (url: string, init?: RequestInit) => Response | Promise<Response> | null;
}) {
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.includes('metadata.google.internal')) {
      return new Response('metadata disabled in unit test', { status: 404 });
    }

    if (options?.onRequest) {
      const override = await options.onRequest(url, init);
      if (override) return override;
    }

    if (url.includes(':commit')) {
      const body = JSON.parse(String(init?.body || '{}')) as {
        writes?: Array<{
          update?: { name: string; fields?: Record<string, unknown> };
          delete?: string;
        }>;
      };
      const nowIso = new Date().toISOString();
      for (const write of body.writes || []) {
        if (write.update?.name) {
          const prev = store.get(write.update.name);
          const nextFields = (write as { updateMask?: { fieldPaths?: string[] } }).updateMask
            ? { ...(prev?.fields || {}), ...(write.update.fields || {}) }
            : { ...(write.update.fields || {}) };
          store.set(write.update.name, {
            name: write.update.name,
            fields: {
              ...nextFields,
              createdAt: nextFields.createdAt || prev?.fields?.createdAt || { timestampValue: nowIso },
              updatedAt: { timestampValue: nowIso },
            },
            createTime: prev?.createTime || nowIso,
            updateTime: nowIso,
          });
        } else if (write.delete) {
          store.delete(write.delete);
        }
      }
      return new Response(JSON.stringify({ writeResults: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes(':runQuery')) {
      const body = JSON.parse(String(init?.body || '{}')) as {
        structuredQuery?: { from?: Array<{ collectionId?: string }> };
      };
      const collectionId = body.structuredQuery?.from?.[0]?.collectionId || '';
      const marker = `/documents/${collectionId}/`;
      const rows: Array<{ document: StoredFsDoc }> = [];
      for (const [docName, doc] of store.entries()) {
        if (docName.includes(marker)) {
          rows.push({ document: doc });
        }
      }
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const parsedUrl = new URL(url);
    const docsIdx = parsedUrl.pathname.indexOf('/documents/');
    if (docsIdx >= 0) {
      const docName = parsedUrl.pathname.slice(parsedUrl.pathname.indexOf('projects/'));
      const found = store.get(docName);
      if (!found) {
        return new Response(JSON.stringify({ error: { code: 404, message: 'Not found' } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(found), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ error: { code: 404, message: 'Unknown route' } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

test('anti-wipe protection refuses sync when remote state verification fails (HTTP 500)', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();

  const store = new Map<string, StoredFsDoc>();
  let commitCalls = 0;

  setFirestoreSyncFetchForTest(
    createInMemoryFirestoreFetch(store, {
      onRequest: (url) => {
        if (url.includes(':commit')) {
          commitCalls++;
        }
        if (url.includes('/siteConfig/main')) {
          return new Response('Upstream error', { status: 500 });
        }
        return null;
      },
    })
  );

  try {
    const db = loadSiteDatabaseFromSqlite();
    const hydrated = await hydratePublicCatalogFromFirestore(db);
    assert.strictEqual(hydrated, false);
    assert.strictEqual(cloudSyncState.cloudConfigVerification, 'error');

    const synced = await syncDatabaseToFirestore(db, 'admin-token-123', 'admin-uid-1', ['poems']);
    assert.strictEqual(synced, false);
    assert.strictEqual(commitCalls, 0);
    const status = getFirestoreSyncStatus();
    assert.strictEqual(status.lastSyncOk, false);
    assert.ok(status.lastSyncError);
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});

test('syncDatabaseToFirestore preserves ebookStorageKey and restores it via hydrateAdminSecretsFromFirestore', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();

  const store = new Map<string, StoredFsDoc>();
  setFirestoreSyncFetchForTest(createInMemoryFirestoreFetch(store));

  try {
    const db = loadSiteDatabaseFromSqlite();
    await hydratePublicCatalogFromFirestore(db);
    assert.strictEqual(cloudSyncState.cloudConfigVerification, 'verified_absent');

    if (!db.products.length) {
      db.products.push({ id: 'prod-1', title: 'Test Product', type: 'ebook', priceUah: 100, coverImage: '', active: true } as any);
    }
    const ebookProduct = db.products.find((p: any) => p.type === 'ebook') || db.products[0];
    ebookProduct.type = 'ebook';
    ebookProduct.ebookStorageKey = 'ebook-test-persist-123.epub';
    ebookProduct.ebookFileName = 'Knyha.epub';
    ebookProduct.ebookMimeType = 'application/epub+zip';
    ebookProduct.ebookFileSize = 123456;

    const ok = await syncDatabaseToFirestore(db, 'admin-token-123', 'admin-uid-1', ['products']);
    assert.strictEqual(ok, true);
    assert.strictEqual(cloudSyncState.cloudConfigVerification, 'verified_exists');

    const freshDb = loadSiteDatabaseFromSqlite();
    if (!freshDb.products.some((p: any) => p.id === ebookProduct.id)) {
      freshDb.products.push({ ...ebookProduct, ebookStorageKey: undefined, ebookFileName: undefined });
    }
    const targetFresh = freshDb.products.find((p: any) => p.id === ebookProduct.id);
    assert.ok(targetFresh);
    targetFresh.ebookStorageKey = undefined;
    targetFresh.ebookFileName = undefined;

    resetFirestoreSyncStateForTest();
    const pubHydrated = await hydratePublicCatalogFromFirestore(freshDb);
    assert.strictEqual(pubHydrated, true);
    const secHydrated = await hydrateAdminSecretsFromFirestore(freshDb, 'admin-token-123');
    assert.strictEqual(secHydrated, true);

    const restoredProd = freshDb.products.find((p: any) => p.id === ebookProduct.id);
    assert.strictEqual(restoredProd?.ebookStorageKey, 'ebook-test-persist-123.epub');
    assert.strictEqual(restoredProd?.ebookFileName, 'Knyha.epub');
    assert.strictEqual(restoredProd?.ebookMimeType, 'application/epub+zip');
    assert.strictEqual(restoredProd?.ebookFileSize, 123456);
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});

test('chunked public media (>650 KB GIF) round-trips through Firestore and throws on transient 503', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();

  const store = new Map<string, StoredFsDoc>();
  let force503 = false;
  setFirestoreSyncFetchForTest(
    createInMemoryFirestoreFetch(store, {
      onRequest: () => (force503 ? new Response('Service Unavailable', { status: 503 }) : null),
    })
  );

  try {
    const gifHeader = Buffer.from('GIF89a', 'ascii');
    const payload = Buffer.alloc(1_150_000, 0x42);
    gifHeader.copy(payload, 0);

    const saved = await saveMediaAssetToFirestore(
      'big-cover.gif',
      'image/gif',
      payload,
      'admin-token-123',
      { ownerUid: 'user-uid-77' }
    );
    assert.strictEqual(saved, true);

    const chunkDocs = Array.from(store.keys()).filter((k) => k.includes('/mediaAssetChunks/'));
    assert.strictEqual(chunkDocs.length, 3);

    const loaded = await loadMediaAssetFromFirestore('big-cover.gif');
    assert.ok(loaded);
    assert.strictEqual(loaded.mimeType, 'image/gif');
    assert.strictEqual(Buffer.compare(loaded.buffer, payload), 0);

    const missing = await loadMediaAssetFromFirestore('non-existent.png');
    assert.strictEqual(missing, null);

    force503 = true;
    await assert.rejects(
      () => loadMediaAssetFromFirestore('big-cover.gif'),
      /Firestore media asset fetch failed/
    );
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});

test('chunked private media persists ebooks & prose PDFs across redeploy and clears missing-files warning', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();

  const store = new Map<string, StoredFsDoc>();
  setFirestoreSyncFetchForTest(createInMemoryFirestoreFetch(store));
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dankiv-persist-test-'));

  try {
    const pdfPayload = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(1_100_000, 0x2a)]);
    const saved = await savePrivateMediaAssetToFirestore(
      'prose_pdf',
      'prose-persist-test.pdf',
      'application/pdf',
      pdfPayload,
      'admin-token-123',
      { fileName: 'Novel.pdf' }
    );
    assert.strictEqual(saved, true);

    const exists = await hasPrivateMediaAssetInFirestore(
      'prose_pdf',
      'prose-persist-test.pdf',
      'admin-token-123'
    );
    assert.strictEqual(exists, true);

    const restored = await loadPrivateMediaAssetFromFirestore(
      'prose_pdf',
      'prose-persist-test.pdf',
      'admin-token-123'
    );
    assert.ok(restored);
    assert.strictEqual(restored.fileName, 'Novel.pdf');
    assert.strictEqual(restored.mimeType, 'application/pdf');
    assert.strictEqual(Buffer.compare(restored.buffer, pdfPayload), 0);

    const db = loadSiteDatabaseFromSqlite();
    if (!db.prose.length) {
      db.prose.push({ id: 'prose-1', title: 'Test Prose', text: '...', author: 'Andrii', date: '2026', pages: 10, words: 1000, priceUah: 50, tag: 'novel' } as any);
    }
    db.prose[0].pdfStorageKey = 'prose-persist-test.pdf';
    db.prose[0].pdfFileName = 'Novel.pdf';

    const missingWithFirestore = await inspectMissingMediaFiles(
      { ...INITIAL_DATABASE, products: [], prose: [db.prose[0]], orders: [] },
      tempDataDir,
      'admin-token-123'
    );
    assert.strictEqual(missingWithFirestore.length, 0);

    const deleted = await deletePrivateMediaAssetFromFirestore(
      'prose_pdf',
      'prose-persist-test.pdf',
      'admin-token-123'
    );
    assert.strictEqual(deleted, true);
    const remainingPrivateDocs = Array.from(store.keys()).filter(
      (k) => k.includes('/privateMediaAssets/') || k.includes('/privateMediaChunks/')
    );
    assert.strictEqual(remainingPrivateDocs.length, 0);
  } finally {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});

test('flushQueuedFirestoreSync flushes debounced writes immediately before shutdown', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();

  const store = new Map<string, StoredFsDoc>();
  setFirestoreSyncFetchForTest(createInMemoryFirestoreFetch(store));

  try {
    const db = loadSiteDatabaseFromSqlite();
    await hydratePublicCatalogFromFirestore(db);
    db.heroLeadText = 'Оновлений текст для перевірки flush';

    queueDatabaseSyncToFirestore(db, 'admin-token-123', 'admin-uid-1', ['meta']);
    assert.strictEqual(getFirestoreSyncStatus().pendingQueued, true);

    const flushed = await flushQueuedFirestoreSync(3000);
    assert.strictEqual(flushed, true);
    assert.strictEqual(getFirestoreSyncStatus().pendingQueued, false);

    const siteConfigEntry = Array.from(store.values()).find((d) =>
      d.name.endsWith('/siteConfig/main')
    );
    assert.ok(siteConfigEntry);
    assert.deepStrictEqual(siteConfigEntry.fields.heroLeadText, {
      stringValue: 'Оновлений текст для перевірки flush',
    });
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});

test('non-admin song and collection-track likes persist via Firestore users/publicProfiles across cold restart', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();

  const store = new Map<string, StoredFsDoc>();
  setFirestoreSyncFetchForTest(
    createInMemoryFirestoreFetch(store, {
      onRequest: (url, init) => {
        // Simulate Firestore rule: non-admin owner receives 403 when trying to write privileged fields like guestUid
        if (url.includes(':commit')) {
          const bodyStr = String(init?.body || '');
          const isNonAdminToken = (init?.headers as Record<string, string> | undefined)?.Authorization === 'Bearer guest-fb-token';
          if (isNonAdminToken && bodyStr.includes('/publicProfiles/') && bodyStr.includes('"guestUid"')) {
            return new Response(JSON.stringify({ error: { code: 403, message: 'PERMISSION_DENIED' } }), {
              status: 403,
              headers: { 'Content-Type': 'application/json' },
            });
          }
        }
        return null;
      },
    })
  );

  try {
    const db = loadSiteDatabaseFromSqlite();
    await hydratePublicCatalogFromFirestore(db);

    const catalogSong = {
      id: 'song_persist_1',
      title: 'Нічна зоря',
      artist: 'Автор',
      soundcloudUrl: 'https://soundcloud.com/artist/night-star',
      embedTargetUrl: 'https://soundcloud.com/artist/night-star',
      addedAt: '2026-01-01T00:00:00.000Z',
    };
    const collectionTrack = {
      id: 'coltrack_persist_1',
      title: 'Трек з підбірки',
      artist: 'Автор',
      soundcloudUrl: 'https://soundcloud.com/artist/collection-only',
      embedTargetUrl: 'https://soundcloud.com/artist/collection-only',
      addedAt: '2026-01-02T00:00:00.000Z',
    };
    const ctrkKey = buildCollectionTrackLikeKey(collectionTrack.soundcloudUrl);

    db.songs = [catalogSong];
    db.songCollections = [
      {
        id: 'scol_persist_1',
        title: 'Зимова',
        text: 'Опис',
        photos: [],
        tracks: [collectionTrack],
        createdAt: '2026-01-02T00:00:00.000Z',
      },
    ];
    await syncDatabaseToFirestore(db, 'admin-token-123', 'admin-uid-1', ['songs']);

    // Non-admin user likes both catalogSong and standalone collection track ctrkKey
    const guestSynced = await syncGuestLikesToFirestore(
      {
        firebaseUid: 'fb_guest_uid_99',
        email: 'reader@example.com',
        displayName: 'Читач',
        likedPoemIds: [],
        likedSongIds: [catalogSong.id, ctrkKey],
        guestUid: 'guest_local_99',
        totalTimeSeconds: 120,
      },
      'guest-fb-token'
    );
    assert.strictEqual(guestSynced, true);

    // Simulate cold restart with empty songLikes & guestAccounts
    const freshDb = loadSiteDatabaseFromSqlite();
    freshDb.songs = [];
    freshDb.songCollections = [];
    freshDb.songLikes = {};
    freshDb.guestAccounts = [];
    resetFirestoreSyncStateForTest();

    const [pubOk, commOk] = await Promise.all([
      hydratePublicCatalogFromFirestore(freshDb),
      hydrateCommunityStateFromFirestore(freshDb),
    ]);
    assert.strictEqual(pubOk, true);
    assert.strictEqual(commOk, true);
    reconcileSongLikesFromAccounts(freshDb);

    // Standalone collection track must NOT be duplicated into freshDb.songs
    assert.strictEqual(freshDb.songs.length, 1);
    assert.strictEqual(freshDb.songs[0].id, catalogSong.id);

    const restoredGuest = freshDb.guestAccounts.find((a) => a.googleUid === 'fb_guest_uid_99');
    assert.ok(restoredGuest);
    assert.ok(restoredGuest.likedSongIds?.includes(catalogSong.id));
    assert.ok(restoredGuest.likedSongIds?.includes(ctrkKey));
    assert.ok(freshDb.songLikes[catalogSong.id]?.includes(restoredGuest.uid));
    assert.ok(freshDb.songLikes[ctrkKey]?.includes(restoredGuest.uid));

    const hydratedUser = await hydrateGuestLikesFromFirestore('fb_guest_uid_99', 'guest-fb-token');
    assert.strictEqual(hydratedUser.hasLikedSongsField, true);
    assert.deepStrictEqual(
      new Set(hydratedUser.likedSongIds),
      new Set([catalogSong.id, ctrkKey])
    );
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});

test('reconcileFullDatabaseWithFirestore pulls Firestore as source of truth without pushing stale SQLite cache over Firestore', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();
  resetLikesRuntimeCache({ markHydrated: false });

  const store = new Map<string, StoredFsDoc>();
  const docRoot = 'projects/awesome-ripsaw-nlxdt/databases/ai-studio-4cf756a5-3cad-4969-b2c6-f7bf0abf804f/documents';
  setFirestoreSyncFetchForTest(createInMemoryFirestoreFetch(store));

  store.set(`${docRoot}/siteConfig/main`, {
    name: `${docRoot}/siteConfig/main`,
    fields: { heroLeadText: { stringValue: 'Правда з Firestore' }, songsSynced: { booleanValue: true } },
    createTime: '2026-01-01T00:00:00.000Z',
    updateTime: '2026-01-01T00:00:00.000Z',
  });
  store.set(`${docRoot}/songs/song-truth-1`, {
    name: `${docRoot}/songs/song-truth-1`,
    fields: {
      id: { stringValue: 'song-truth-1' },
      title: { stringValue: 'Актуальна пісня з Firestore' },
      artist: { stringValue: 'Автор' },
      soundcloudUrl: { stringValue: 'https://soundcloud.com/a/truth' },
      embedTargetUrl: { stringValue: 'https://soundcloud.com/a/truth' },
      addedAt: { stringValue: '2026-01-10T00:00:00.000Z' },
      order: { integerValue: '0' },
    },
    createTime: '2026-01-10T00:00:00.000Z',
    updateTime: '2026-01-10T00:00:00.000Z',
  });
  store.set(`${docRoot}/donations/don-live-1`, {
    name: `${docRoot}/donations/don-live-1`,
    fields: {
      id: { stringValue: 'don-live-1' },
      displayName: { stringValue: 'Живий Донат' },
      amountUah: { integerValue: '300' },
      donatedAt: { stringValue: '2026-02-01T10:00:00.000Z' },
    },
    createTime: '2026-02-01T10:00:00.000Z',
    updateTime: '2026-02-01T10:00:00.000Z',
  });

  try {
    // Stale local cache contains an unqueued old song & a donation that was already deleted in Firestore
    const staleLocalDb = structuredClone(INITIAL_DATABASE);
    staleLocalDb.songs = [
      {
        id: 'song-stale-local',
        title: 'Застаріла локальна пісня',
        artist: 'Автор',
        soundcloudUrl: 'https://soundcloud.com/a/stale',
        embedTargetUrl: 'https://soundcloud.com/a/stale',
        addedAt: '2025-12-01T00:00:00.000Z',
      },
    ];
    staleLocalDb.donations = [
      {
        id: 'don-deleted-in-cloud',
        displayName: 'Видалений в іншому контейнері',
        amountUah: 500,
        donatedAt: '2026-01-05T10:00:00.000Z',
      },
    ];

    const res = await reconcileFullDatabaseWithFirestore(staleLocalDb, 'admin-token-123');
    assert.strictEqual(res.pushedOk, false);
    assert.ok(res.pulledSlices.includes('songs'));
    assert.ok(res.pulledSlices.includes('community'));

    // Stale cache must NOT be uploaded back to Firestore
    assert.strictEqual(store.has(`${docRoot}/songs/song-stale-local`), false);
    assert.strictEqual(store.has(`${docRoot}/donations/don-deleted-in-cloud`), false);

    // Local cache now reflects Firestore truth
    assert.deepStrictEqual(
      staleLocalDb.songs.map((s) => s.id),
      ['song-truth-1']
    );
    assert.deepStrictEqual(
      staleLocalDb.donations.map((d) => d.id),
      ['don-live-1']
    );
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    resetLikesRuntimeCache({ markHydrated: false });
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});

test('shouldHydrateCatalogFromFirestore depends only on isSiteDatabaseEmpty and hydrates public catalog from Firestore', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();
  resetLikesRuntimeCache({ markHydrated: false });

  const store = new Map<string, StoredFsDoc>();
  setFirestoreSyncFetchForTest(createInMemoryFirestoreFetch(store));

  const docRoot = 'projects/awesome-ripsaw-nlxdt/databases/ai-studio-4cf756a5-3cad-4969-b2c6-f7bf0abf804f/documents';
  store.set(`${docRoot}/siteConfig/main`, {
    name: `${docRoot}/siteConfig/main`,
    fields: { heroLeadText: { stringValue: 'З Firestore' } },
    createTime: '2026-01-01T00:00:00.000Z',
    updateTime: '2026-01-01T00:00:00.000Z',
  });
  store.set(`${docRoot}/poems/fs-poem-1`, {
    name: `${docRoot}/poems/fs-poem-1`,
    fields: {
      id: { stringValue: 'fs-poem-1' },
      title: { stringValue: 'Вірш із Firestore' },
      cycle: { stringValue: 'Цикл' },
      year: { integerValue: '2026' },
      excerpt: { stringValue: '...' },
      content: { stringValue: '...' },
      order: { integerValue: '0' },
    },
    createTime: '2026-01-01T00:00:00.000Z',
    updateTime: '2026-01-01T00:00:00.000Z',
  });

  try {
    const emptyDb = structuredClone(INITIAL_DATABASE);
    assert.strictEqual(isSiteDatabaseEmpty(emptyDb), true);
    assert.strictEqual(shouldHydrateCatalogFromFirestore(emptyDb), true);
    await ensureAllPublicStateHydrated(emptyDb);
    assert.strictEqual(emptyDb.poems.length, 1);
    assert.strictEqual(emptyDb.poems[0].id, 'fs-poem-1');
    assert.strictEqual(emptyDb.heroLeadText, 'З Firestore');

    assert.strictEqual(shouldHydrateCatalogFromFirestore(emptyDb), false);

    resetFirestoreSyncStateForTest();
    cloudSyncState.publicHydrated = true;
    const synced = await syncDatabaseToFirestore(emptyDb, 'admin-token-123', 'admin-uid-1', ['poems']);
    assert.strictEqual(synced, true);
    assert.strictEqual(emptyDb.poems.length, 1);
    assert.strictEqual(emptyDb.poems[0].id, 'fs-poem-1');
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    resetLikesRuntimeCache({ markHydrated: false });
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});

test('cloudbuild.yaml and deploy/cloudrun-service.yaml have no GCS backup bucket configuration', () => {
  const cloudbuild = fs.readFileSync(path.join(process.cwd(), 'cloudbuild.yaml'), 'utf-8');
  assert.ok(cloudbuild.includes('--update-env-vars=NODE_ENV=production,SITE_DATA_DIR=/app/data'));
  assert.ok(!cloudbuild.includes('--set-env-vars='));
  assert.ok(!cloudbuild.includes('GCS_BACKUP_BUCKET'));

  const cloudrunYaml = fs.readFileSync(
    path.join(process.cwd(), 'deploy', 'cloudrun-service.yaml'),
    'utf-8'
  );
  assert.ok(!cloudrunYaml.includes('GCS_BACKUP_BUCKET'));
});

test('syncDatabaseToFirestore preserves remote addedAt/createdAt, isolates write-group errors, and recovers from verification error state', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();

  const store = new Map<string, StoredFsDoc>();
  const docRoot = 'projects/awesome-ripsaw-nlxdt/databases/ai-studio-4cf756a5-3cad-4969-b2c6-f7bf0abf804f/documents';
  let failSiteConfigProbe = true;
  let rejectBlogCommit = true;

  store.set(`${docRoot}/siteConfig/main`, {
    name: `${docRoot}/siteConfig/main`,
    fields: { songsSynced: { booleanValue: true } },
    createTime: '2026-01-01T00:00:00.000Z',
    updateTime: '2026-01-01T00:00:00.000Z',
  });
  store.set(`${docRoot}/songs/song-immut-1`, {
    name: `${docRoot}/songs/song-immut-1`,
    fields: {
      id: { stringValue: 'song-immut-1' },
      title: { stringValue: 'Стара назва' },
      artist: { stringValue: 'Автор' },
      soundcloudUrl: { stringValue: 'https://soundcloud.com/a/immut' },
      embedTargetUrl: { stringValue: 'https://soundcloud.com/a/immut' },
      addedAt: { stringValue: '2025-05-05T12:00:00.000Z' },
      order: { integerValue: '0' },
    },
    createTime: '2025-05-05T12:00:00.000Z',
    updateTime: '2025-05-05T12:00:00.000Z',
  });
  store.set(`${docRoot}/songCollections/scol-immut-1`, {
    name: `${docRoot}/songCollections/scol-immut-1`,
    fields: {
      id: { stringValue: 'scol-immut-1' },
      title: { stringValue: 'Колекція' },
      text: { stringValue: 'Опис' },
      photos: { arrayValue: {} },
      tracks: { arrayValue: {} },
      createdAt: { stringValue: '2025-06-06T08:00:00.000Z' },
      order: { integerValue: '0' },
    },
    createTime: '2025-06-06T08:00:00.000Z',
    updateTime: '2025-06-06T08:00:00.000Z',
  });

  setFirestoreSyncFetchForTest(
    createInMemoryFirestoreFetch(store, {
      onRequest: (url, init) => {
        if (failSiteConfigProbe && url.includes('/siteConfig/main') && !url.includes(':commit')) {
          return new Response('Transient 503', { status: 503 });
        }
        if (rejectBlogCommit && url.includes(':commit')) {
          const bodyStr = String(init?.body || '');
          if (bodyStr.includes('/documents/blog/')) {
            return new Response(JSON.stringify({ error: { code: 400, message: 'INVALID_ARGUMENT' } }), {
              status: 400,
              headers: { 'Content-Type': 'application/json' },
            });
          }
        }
        return null;
      },
    })
  );

  try {
    const db = structuredClone(INITIAL_DATABASE);
    db.songs = [
      {
        id: 'song-immut-1',
        title: 'Оновлена назва',
        artist: 'Автор',
        soundcloudUrl: 'https://soundcloud.com/a/immut',
        embedTargetUrl: 'https://soundcloud.com/a/immut',
        addedAt: '2026-12-01T00:00:00.000Z',
      },
    ];
    db.songCollections = [
      {
        id: 'scol-immut-1',
        title: 'Оновлена колекція',
        text: 'Опис',
        photos: [],
        tracks: [],
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ];
    db.blog = [
      {
        id: 'blog-fail-1',
        title: 'Тест блогу',
        category: 'Думки',
        publishedAt: '2026-12-01',
        readingMinutes: 3,
        excerpt: 'Уривок',
        content: 'Контент',
      },
    ];

    // 1. Initial probe fails -> error state
    await hydratePublicCatalogFromFirestore(db);
    assert.strictEqual(cloudSyncState.cloudConfigVerification, 'error');

    // 2. SiteConfig recovers on re-probe, and blog group 400 must not prevent songs & songCollections from committing
    failSiteConfigProbe = false;
    await syncDatabaseToFirestore(db, 'admin-token-123', 'admin-uid-1', ['blog', 'songs']);
    assert.strictEqual(cloudSyncState.cloudConfigVerification, 'verified_exists');

    const syncedSong = store.get(`${docRoot}/songs/song-immut-1`);
    assert.ok(syncedSong);
    assert.deepStrictEqual(syncedSong.fields.title, { stringValue: 'Оновлена назва' });
    assert.deepStrictEqual(syncedSong.fields.addedAt, { stringValue: '2025-05-05T12:00:00.000Z' });

    const syncedCol = store.get(`${docRoot}/songCollections/scol-immut-1`);
    assert.ok(syncedCol);
    assert.deepStrictEqual(syncedCol.fields.createdAt, { stringValue: '2025-06-06T08:00:00.000Z' });
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});

test('donations & adminSecrets/monobank sync, identity upgrade, dirty-local protection, and queue flush work across cold restart', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();

  const store = new Map<string, StoredFsDoc>();
  const docRoot = 'projects/awesome-ripsaw-nlxdt/databases/ai-studio-4cf756a5-3cad-4969-b2c6-f7bf0abf804f/documents';
  setFirestoreSyncFetchForTest(createInMemoryFirestoreFetch(store));

  try {
    // 1. Remote Firestore has an identified donation + Monobank secrets state
    const db = structuredClone(INITIAL_DATABASE);
    db.donations = [
      {
        id: 'don-upgrade-1',
        guestUid: 'guest-maria-1',
        displayName: 'Марія Донор',
        note: 'Дякую за вірші!',
        amountUah: 250,
        donatedAt: '2026-04-01T10:00:00.000Z',
        monobankTxId: 'mono_tx_upgrade_1',
      },
      {
        id: 'don-dirty-local',
        displayName: 'Чисте Віддалене Імʼя',
        amountUah: 150,
        donatedAt: '2026-04-02T10:00:00.000Z',
      },
      {
        id: 'don-deleted-1',
        displayName: 'Видалений донат',
        amountUah: 90,
        donatedAt: '2026-04-03T10:00:00.000Z',
      },
    ];
    for (const d of db.donations) {
      const ok = await syncDonationToFirestore(d, 'admin-token-123');
      assert.strictEqual(ok, true);
    }

    db.monobankJarWatermark = {
      jarId: 'jar_persist_9',
      extJarId: 'ext_9',
      lastAmountKopecks: 125000,
      reconciledAt: '2026-04-04T12:00:00.000Z',
      updatedAt: '2026-04-04T12:00:00.000Z',
    };
    db.processedMonobankTxIds = ['mono_tx_upgrade_1', 'mono_tx_extra_2'];
    const monoSynced = await syncAdminMonobankStateToFirestore(db, 'admin-token-123');
    assert.strictEqual(monoSynced, true);
    assert.ok(store.has(`${docRoot}/adminSecrets/monobank`));

    // 2. Local DB has Добродій placeholder for don-upgrade-1, a dirty pending edit for don-dirty-local, and tombstone for don-deleted-1
    const localDb = structuredClone(INITIAL_DATABASE);
    localDb.donations = [
      {
        id: 'don-upgrade-1',
        displayName: 'Добродій',
        amountUah: 250,
        donatedAt: '2026-04-01T10:00:00.000Z',
        monobankTxId: 'mono_tx_upgrade_1',
      },
      {
        id: 'don-dirty-local',
        displayName: 'Новий Локальний Автор',
        amountUah: 150,
        donatedAt: '2026-04-02T10:00:00.000Z',
      },
      {
        id: 'don-queued-offline',
        displayName: 'Офлайн Донат',
        amountUah: 300,
        donatedAt: '2026-04-05T10:00:00.000Z',
        monobankTxId: 'mono_tx_offline_3',
      },
    ];
    enqueuePendingFirestoreSync(localDb, {
      donationIds: ['don-dirty-local', 'don-queued-offline'],
      deletedDonationIds: ['don-deleted-1'],
      monobankDirty: true,
    });
    recordDeletedEntityId(localDb, 'donation', 'don-deleted-1');
    localDb.monobankJarWatermark = {
      jarId: 'jar_persist_9',
      extJarId: 'ext_9',
      lastAmountKopecks: 155000,
      reconciledAt: '2026-04-05T12:00:00.000Z',
      updatedAt: '2026-04-05T12:00:00.000Z',
    };
    localDb.processedMonobankTxIds = ['mono_tx_offline_3'];

    await hydrateAdminDonationsFromFirestore(localDb, 'admin-token-123');
    // Добродій upgraded from remote
    const upgraded = localDb.donations.find((d) => d.id === 'don-upgrade-1');
    assert.strictEqual(upgraded?.displayName, 'Марія Донор');
    assert.strictEqual(upgraded?.guestUid, 'guest-maria-1');
    assert.strictEqual(upgraded?.note, 'Дякую за вірші!');
    // Dirty local record preserved instead of overwritten by remote
    const dirtyPreserved = localDb.donations.find((d) => d.id === 'don-dirty-local');
    assert.strictEqual(dirtyPreserved?.displayName, 'Новий Локальний Автор');
    // Tombstoned donation did not resurrect
    assert.strictEqual(localDb.donations.some((d) => d.id === 'don-deleted-1'), false);

    // Hydrate monobank secrets -> preserves higher local watermark & merges txIds
    await hydrateAdminSecretsFromFirestore(localDb, 'admin-token-123');
    assert.strictEqual(localDb.monobankJarWatermark?.lastAmountKopecks, 155000);
    assert.ok(localDb.processedMonobankTxIds?.includes('mono_tx_upgrade_1'));
    assert.ok(localDb.processedMonobankTxIds?.includes('mono_tx_extra_2'));
    assert.ok(localDb.processedMonobankTxIds?.includes('mono_tx_offline_3'));

    // 3. Flush pending queue -> pushes dirty/offline donations + monobank state + deletes tombstoned donation
    const flushRes = await syncPendingDonationsAndOrdersToFirestore(localDb, 'admin-token-123');
    assert.strictEqual(flushRes.flushedAny, true);
    assert.ok(flushRes.flushedDonationIds.includes('don-queued-offline'));
    assert.ok(flushRes.flushedDeletedDonationIds.includes('don-deleted-1'));
    assert.strictEqual(flushRes.flushedMonobank, true);
    assert.strictEqual(store.has(`${docRoot}/donations/don-deleted-1`), false);
    assert.ok(store.has(`${docRoot}/donations/don-queued-offline`));

    clearFlushedPendingFirestoreSync(localDb, {
      donationIds: flushRes.flushedDonationIds,
      deletedDonationIds: flushRes.flushedDeletedDonationIds,
      monobankDirty: flushRes.flushedMonobank,
      orderCodes: flushRes.flushedOrderCodes,
      songSubmissionIds: flushRes.flushedSongSubmissionIds,
      deletedSongSubmissionIds: flushRes.flushedDeletedSongSubmissionIds,
      slices: flushRes.flushedSlices,
    });
    assert.deepStrictEqual(localDb.pendingFirestoreSync?.donationIds || [], []);
    assert.deepStrictEqual(localDb.pendingFirestoreSync?.deletedDonationIds || [], []);
    assert.strictEqual(Boolean(localDb.pendingFirestoreSync?.monobankDirty), false);
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});

test('partial SQLite boot triggers hydrateAdditiveMissingStateFromFirestore to restore missing songs, collections, and donations without overwriting local records', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();
  resetLikesRuntimeCache({ markHydrated: false });

  const store = new Map<string, StoredFsDoc>();
  const docRoot = 'projects/awesome-ripsaw-nlxdt/databases/ai-studio-4cf756a5-3cad-4969-b2c6-f7bf0abf804f/documents';
  setFirestoreSyncFetchForTest(createInMemoryFirestoreFetch(store));

  store.set(`${docRoot}/siteConfig/main`, {
    name: `${docRoot}/siteConfig/main`,
    fields: { songsSynced: { booleanValue: true } },
    createTime: '2026-01-01T00:00:00.000Z',
    updateTime: '2026-01-01T00:00:00.000Z',
  });
  store.set(`${docRoot}/songs/remote-song-1`, {
    name: `${docRoot}/songs/remote-song-1`,
    fields: {
      id: { stringValue: 'remote-song-1' },
      title: { stringValue: 'Відновлена пісня' },
      artist: { stringValue: 'Автор' },
      soundcloudUrl: { stringValue: 'https://soundcloud.com/a/restored' },
      embedTargetUrl: { stringValue: 'https://soundcloud.com/a/restored' },
      addedAt: { stringValue: '2026-01-10T00:00:00.000Z' },
      order: { integerValue: '0' },
    },
    createTime: '2026-01-10T00:00:00.000Z',
    updateTime: '2026-01-10T00:00:00.000Z',
  });
  store.set(`${docRoot}/songCollections/remote-col-1`, {
    name: `${docRoot}/songCollections/remote-col-1`,
    fields: {
      id: { stringValue: 'remote-col-1' },
      title: { stringValue: 'Відновлена підбірка' },
      text: { stringValue: 'Опис' },
      photos: { arrayValue: {} },
      tracks: { arrayValue: {} },
      createdAt: { stringValue: '2026-01-11T00:00:00.000Z' },
      order: { integerValue: '0' },
    },
    createTime: '2026-01-11T00:00:00.000Z',
    updateTime: '2026-01-11T00:00:00.000Z',
  });
  store.set(`${docRoot}/donations/remote-don-1`, {
    name: `${docRoot}/donations/remote-don-1`,
    fields: {
      id: { stringValue: 'remote-don-1' },
      displayName: { stringValue: 'Віддалений Донатер' },
      amountUah: { integerValue: '500' },
      donatedAt: { stringValue: '2026-01-12T00:00:00.000Z' },
    },
    createTime: '2026-01-12T00:00:00.000Z',
    updateTime: '2026-01-12T00:00:00.000Z',
  });

  try {
    // Partial DB (has 1 local poem so isSiteDatabaseEmpty === false, yet missing songs/collections/donations)
    const partialDb = structuredClone(INITIAL_DATABASE);
    partialDb.poems = [
      {
        id: 'local-poem-1',
        title: 'Локальний вірш',
        cycle: 'Цикл',
        year: 2026,
        excerpt: '...',
        content: '...',
      },
    ];
    assert.strictEqual(shouldHydrateCatalogFromFirestore(partialDb), false);

    const added = await ensureAllPublicStateHydrated(partialDb);
    assert.strictEqual(added, true);
    assert.strictEqual(partialDb.poems.length, 1);
    assert.strictEqual(partialDb.poems[0].id, 'local-poem-1');
    assert.ok(partialDb.songs.some((s) => s.id === 'remote-song-1'));
    assert.ok(partialDb.songCollections.some((c) => c.id === 'remote-col-1'));
    assert.ok(partialDb.donations.some((d) => d.id === 'remote-don-1'));

    // Calling hydrateAdditiveMissingStateFromFirestore directly again is idempotent
    const addedAgain = await hydrateAdditiveMissingStateFromFirestore(partialDb);
    assert.strictEqual(addedAgain, false);
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    resetLikesRuntimeCache({ markHydrated: false });
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});




test('analytics round-trips through Firestore (chunked) and survives a fresh database', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  const prevToken = process.env.FIRESTORE_ACCESS_TOKEN;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  process.env.FIRESTORE_ACCESS_TOKEN = 'server-token';
  resetFirestoreSyncStateForTest();
  const store = new Map<string, StoredFsDoc>();
  setFirestoreSyncFetchForTest(createInMemoryFirestoreFetch(store));
  try {
    const source = structuredClone(INITIAL_DATABASE);
    source.analytics.totalSessions = 7;
    source.analytics.totalClicks = 3;
    source.analytics.visitRecords = Array.from({ length: 1700 }, (_, i) => ({
      id: `v${i}`,
      ipHash: `ip${i}`,
      timestamp: '2026-01-01T00:00:00.000Z',
      dateKey: '2026-01-01',
      hour: 1,
      entrySection: 'home',
      deviceType: 'desktop' as const,
      browser: 'x',
      os: 'y',
      referrerHost: '',
      isNewVisitor: true,
    }));
    assert.strictEqual(await syncAnalyticsToFirestore(source), true);
    assert.ok([...store.keys()].some((k) => k.endsWith('/analytics/summary')));
    assert.ok([...store.keys()].some((k) => k.endsWith('/analytics/visits_0002')));

    const fresh = structuredClone(INITIAL_DATABASE);
    assert.strictEqual(await hydrateAnalyticsFromFirestore(fresh), true);
    assert.strictEqual(fresh.analytics.totalSessions, 7);
    assert.strictEqual(fresh.analytics.visitRecords?.length, 1700);

    // Local data that is larger than remote must not be overwritten by a smaller remote copy
    const bigger = structuredClone(source);
    bigger.analytics.totalSessions = 50;
    assert.strictEqual(await hydrateAnalyticsFromFirestore(bigger), false);
    assert.strictEqual(bigger.analytics.totalSessions, 50);
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
    if (prevToken === undefined) delete process.env.FIRESTORE_ACCESS_TOKEN;
    else process.env.FIRESTORE_ACCESS_TOKEN = prevToken;
  }
});

function createSignedTestAdminToken(options: {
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
      name: 'Persistence Admin',
      iat: nowSec - 10,
      auth_time: nowSec - 10,
      exp: nowSec + 3600,
    })
  ).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${headerB64}.${payloadB64}`);
  signer.end();
  return `${headerB64}.${payloadB64}.${signer.sign(options.privateKey).toString('base64url')}`;
}

test('Author song routes isolate songSubmissions 403, refresh stale diff cache, roll back with HTTP 503 on Firestore failure, and restore across restart', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  const adminEmail = 'songs-audit-admin@example.com';
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  process.env.ADMIN_EMAILS = adminEmail;
  resetFirestoreSyncStateForTest();
  resetLikesRuntimeCache({ markHydrated: true });

  const cfgPath = path.join(ROOT_DIR, 'firebase-applet-config.json');
  const projectId = (JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { projectId: string }).projectId;
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const kid = `songs-kid-${Date.now()}`;
  const adminToken = createSignedTestAdminToken({
    privateKey,
    kid,
    projectId,
    uid: 'songs-admin-uid-1',
    email: adminEmail,
  });

  const store = new Map<string, StoredFsDoc>();
  let forceSongsFail = false;
  const baseFetch = createInMemoryFirestoreFetch(store, {
    onRequest: (url, init) => {
      if (url.includes(':commit')) {
        const bodyStr = String(init?.body || '');
        if (bodyStr.includes('/documents/songSubmissions/')) {
          return new Response(JSON.stringify({ error: { code: 403, message: 'PERMISSION_DENIED' } }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (forceSongsFail && bodyStr.includes('/documents/songs/')) {
          return new Response(JSON.stringify({ error: { code: 503, message: 'UNAVAILABLE' } }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
      }
      return null;
    },
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('https://www.googleapis.com/robot/v1/metadata/x509/')) {
      return new Response(JSON.stringify({ [kid]: publicKeyPem }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
      });
    }
    if (url.includes('firestore.googleapis.com') || url.includes('metadata.google.internal')) {
      return baseFetch(input, init);
    }
    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;
  setFirestoreSyncFetchForTest(baseFetch);

  const db = ensureDatabase();
  const savedSnapshot = JSON.stringify(db);
  cloudSyncState.publicHydrated = true;
  cloudSyncState.adminSecretsHydrated = true;
  cloudSyncState.cloudConfigExists = true;

  const app = express();
  registerAuthorMiddlewareAndRawRoutes(app);
  app.use(express.json({ limit: '100kb' }));
  registerSongsRoutes(app);
  registerAuthorRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Inject a song submission whose Firestore commit fails with 403 — must NOT block saving songs!
    db.songSubmissions = [
      {
        id: 'ssub-blocked-1',
        authorUid: 'user-1',
        authorName: 'Користувач',
        title: 'Застрягла заявка',
        artist: 'Автор',
        soundcloudUrl: 'https://soundcloud.com/a/blocked-sub',
        embedTargetUrl: 'https://soundcloud.com/a/blocked-sub',
        status: 'pending',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    db.songs = [];

    // 1. Firestore outage on POST /api/author/songs -> returns HTTP 503 & rolls back db.songs
    forceSongsFail = true;
    const failAddRes = await fetch(`${baseUrl}/api/author/songs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        tracks: [
          {
            soundcloudUrl: 'https://soundcloud.com/test/rollback-song',
            title: 'Незбережена пісня',
            artist: 'Тест',
          },
        ],
      }),
    });
    assert.strictEqual(failAddRes.status, 503);
    assert.strictEqual(db.songs.length, 0);

    // 2. Restore Firestore availability -> POST succeeds even while songSubmissions returns 403
    forceSongsFail = false;
    const okAddRes = await fetch(`${baseUrl}/api/author/songs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        tracks: [
          {
            soundcloudUrl: 'https://soundcloud.com/test/saved-song-1',
            title: 'Збережена пісня',
            artist: 'Виконавець 1',
          },
          {
            soundcloudUrl: 'https://soundcloud.com/test/saved-song-2',
            title: 'Видалена потім',
            artist: 'Виконавець 2',
          },
        ],
      }),
    });
    assert.strictEqual(okAddRes.status, 201);
    const addedJson = (await okAddRes.json()) as { addedSongs: Array<{ id: string; title: string }> };
    assert.strictEqual(addedJson.addedSongs.length, 2);
    const songKeepId = addedJson.addedSongs.find((s) => s.title === 'Збережена пісня')!.id;
    const songDelId = addedJson.addedSongs.find((s) => s.title === 'Видалена потім')!.id;

    // 3. PUT succeeds cleanly right after POST; on Firestore outage PUT & DELETE return 503 and roll back
    forceSongsFail = true;
    const failPutRes = await fetch(`${baseUrl}/api/author/songs/${songKeepId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ title: 'Зірване оновлення', artist: 'Хтось' }),
    });
    assert.strictEqual(failPutRes.status, 503);
    assert.strictEqual(db.songs.find((s) => s.id === songKeepId)?.title, 'Збережена пісня');

    const failDelRes = await fetch(`${baseUrl}/api/author/songs/${songDelId}`, {
      method: 'DELETE',
      headers: {
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
    });
    assert.strictEqual(failDelRes.status, 503);
    assert.ok(db.songs.some((s) => s.id === songDelId));

    // 4. PUT and DELETE succeed when Firestore recovers, and cold-restart hydration restores only kept song
    forceSongsFail = false;
    const okPutRes = await fetch(`${baseUrl}/api/author/songs/${songKeepId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ title: 'Оновлена пісня', artist: 'Оновлений артист' }),
    });
    assert.strictEqual(okPutRes.status, 200);

    const okDelRes = await fetch(`${baseUrl}/api/author/songs/${songDelId}`, {
      method: 'DELETE',
      headers: {
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
    });
    assert.strictEqual(okDelRes.status, 200);

    const coldBootDb = structuredClone(INITIAL_DATABASE);
    resetFirestoreSyncStateForTest();
    await hydratePublicCatalogFromFirestore(coldBootDb);
    assert.deepStrictEqual(
      coldBootDb.songs.map((s) => ({ id: s.id, title: s.title })),
      [{ id: songKeepId, title: 'Оновлена пісня' }]
    );
  } finally {
    globalThis.fetch = originalFetch;
    setFirestoreSyncFetchForTest(null);
    Object.assign(db, JSON.parse(savedSnapshot));
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'songs', 'community'], ordersDirty: true });
    resetFirestoreSyncStateForTest();
    resetLikesRuntimeCache({ markHydrated: false });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
    if (prevAdminEmails === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = prevAdminEmails;
  }
});

test('Author donation POST/DELETE require Firestore confirmation, record monobankTxId on delete, and never resurrect from stale caches', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  const adminEmail = 'donations-audit-admin@example.com';
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  process.env.ADMIN_EMAILS = adminEmail;
  resetFirestoreSyncStateForTest();
  resetLikesRuntimeCache({ markHydrated: true });

  const cfgPath = path.join(ROOT_DIR, 'firebase-applet-config.json');
  const projectId = (JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { projectId: string }).projectId;
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const kid = `don-kid-${Date.now()}`;
  const adminToken = createSignedTestAdminToken({
    privateKey,
    kid,
    projectId,
    uid: 'don-admin-uid-1',
    email: adminEmail,
  });

  const store = new Map<string, StoredFsDoc>();
  const docRoot = `projects/${projectId}/databases/ai-studio-4cf756a5-3cad-4969-b2c6-f7bf0abf804f/documents`;
  let failDonationsCommit = false;

  const baseFetch = createInMemoryFirestoreFetch(store, {
    onRequest: (url, init) => {
      if (failDonationsCommit && url.includes(':commit')) {
        const bodyStr = String(init?.body || '');
        if (bodyStr.includes('/documents/donations/')) {
          return new Response(JSON.stringify({ error: { code: 503, message: 'UNAVAILABLE' } }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
      }
      return null;
    },
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('https://www.googleapis.com/robot/v1/metadata/x509/')) {
      return new Response(JSON.stringify({ [kid]: publicKeyPem }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
      });
    }
    if (url.includes('firestore.googleapis.com') || url.includes('metadata.google.internal')) {
      return baseFetch(input, init);
    }
    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;
  setFirestoreSyncFetchForTest(baseFetch);

  const db = ensureDatabase();
  const savedSnapshot = JSON.stringify(db);
  cloudSyncState.publicHydrated = true;
  cloudSyncState.adminSecretsHydrated = true;
  cloudSyncState.cloudConfigExists = true;

  const app = express();
  registerAuthorMiddlewareAndRawRoutes(app);
  app.use(express.json({ limit: '100kb' }));
  registerAuthorRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    db.donations = [];
    db.deletedDonationIds = [];
    db.processedMonobankTxIds = [];

    // 1. Failing Firestore on POST /api/author/donations returns 503 & leaves db.donations clean
    failDonationsCommit = true;
    const failCreate = await fetch(`${baseUrl}/api/author/donations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ displayName: 'Невдалий Донат', amountUah: 100 }),
    });
    assert.strictEqual(failCreate.status, 503);
    assert.strictEqual(db.donations.length, 0);

    // 2. Working Firestore on POST persists donation + seed a Monobank-backed donation
    failDonationsCommit = false;
    const okCreate = await fetch(`${baseUrl}/api/author/donations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ displayName: 'Справжній Донатер', amountUah: 400 }),
    });
    assert.strictEqual(okCreate.status, 201);
    const createdDon = ((await okCreate.json()) as { donation: { id: string } }).donation;
    assert.ok(store.has(`${docRoot}/donations/${createdDon.id}`));

    const monoDon = {
      id: 'don-mono-delete-1',
      displayName: 'Моно Донатер',
      amountUah: 250,
      donatedAt: '2026-04-10T10:00:00.000Z',
      monobankTxId: 'mono_tx_deleted_99',
    };
    db.donations.push(monoDon);
    assert.strictEqual(await syncDonationToFirestore(monoDon, adminToken), true);

    // 3. Failing Firestore on DELETE returns 503 & restores donation + avoids fake deletion
    failDonationsCommit = true;
    const failDel = await fetch(`${baseUrl}/api/author/donations/${monoDon.id}`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(failDel.status, 503);
    assert.ok(db.donations.some((d) => d.id === monoDon.id));

    // 4. Working Firestore DELETE clears Firestore doc, records monobankTxId, and persists meta
    failDonationsCommit = false;
    const okDel = await fetch(`${baseUrl}/api/author/donations/${monoDon.id}`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(okDel.status, 200);
    assert.strictEqual(store.has(`${docRoot}/donations/${monoDon.id}`), false);
    assert.ok(db.processedMonobankTxIds.includes('mono_tx_deleted_99'));

    // Also delete the last donation so Firestore has 0 donations
    const okDel2 = await fetch(`${baseUrl}/api/author/donations/${createdDon.id}`, {
      method: 'DELETE',
      headers: { Origin: baseUrl, Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(okDel2.status, 200);
    assert.strictEqual(store.has(`${docRoot}/donations/${createdDon.id}`), false);

    // 5. Even a stale SQLite cache containing old donations WITHOUT tombstones must prune them & NEVER re-upload
    const staleDb = structuredClone(INITIAL_DATABASE);
    staleDb.donations = [structuredClone(monoDon)];
    staleDb.deletedDonationIds = [];
    await syncPendingDonationsAndOrdersToFirestore(staleDb, adminToken);
    assert.strictEqual(store.has(`${docRoot}/donations/${monoDon.id}`), false);

    await hydrateAdminDonationsFromFirestore(staleDb, adminToken);
    assert.deepStrictEqual(staleDb.donations, []);

    staleDb.donations = [structuredClone(monoDon)];
    resetFirestoreSyncStateForTest();
    await hydrateCommunityStateFromFirestore(staleDb);
    assert.deepStrictEqual(staleDb.donations, []);
  } finally {
    globalThis.fetch = originalFetch;
    setFirestoreSyncFetchForTest(null);
    Object.assign(db, JSON.parse(savedSnapshot));
    saveDatabase(db, { flushDelayMs: 0, slices: ['meta', 'community'], ordersDirty: true });
    resetFirestoreSyncStateForTest();
    resetLikesRuntimeCache({ markHydrated: false });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
    if (prevAdminEmails === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = prevAdminEmails;
  }
});
