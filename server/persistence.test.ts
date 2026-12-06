import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { loadSiteDatabaseFromSqlite, mergeRemoteSqliteSnapshotIntoLocal } from './sqliteStore.ts';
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
  hydrateCommunityStateFromFirestore,
  hydrateGuestLikesFromFirestore,
  hydratePublicCatalogFromFirestore,
  loadMediaAssetFromFirestore,
  loadPrivateMediaAssetFromFirestore,
  queueDatabaseSyncToFirestore,
  reconcileSongLikesFromAccounts,
  resetFirestoreSyncStateForTest,
  saveMediaAssetToFirestore,
  savePrivateMediaAssetToFirestore,
  setFirestoreSyncFetchForTest,
  syncAdminMonobankStateToFirestore,
  syncDatabaseToFirestore,
  syncDonationToFirestore,
  syncGuestLikesToFirestore,
  syncPendingDonationsAndOrdersToFirestore,
} from './firestoreSync.ts';
import { ensureAllPublicStateHydrated, resetLikesRuntimeCache } from './auth.ts';
import {
  clearFlushedPendingFirestoreSync,
  enqueuePendingFirestoreSync,
  isSiteDatabaseEmpty,
  recordDeletedEntityId,
  shouldHydrateCatalogFromFirestore,
} from './db.ts';
import { INITIAL_DATABASE } from './seedData.ts';
import { hydrateAnalyticsFromFirestore, syncAnalyticsToFirestore } from './firestoreSync.ts';
import {
  inspectMissingMediaFiles,
  restoreSqliteFromGcsIfNeeded,
  setGcsBackupHooksForTest,
  wasSqliteRestoredFromGcs,
} from './gcsBackup.ts';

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
      { products: [], prose: [db.prose[0]], orders: [] },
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

test('mergeRemoteSqliteSnapshotIntoLocal respects chatClearedAt and activityResetAt so stale backup does not resurrect cleared chat or leaderboard', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dankiv-sqlite-merge-test-'));
  const localPath = path.join(tmpDir, 'local.db');
  const remotePath = path.join(tmpDir, 'remote.db');

  const initSliceTable = (conn: DatabaseSync) => {
    conn.exec(`
      CREATE TABLE IF NOT EXISTS db_slices (
        slice_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
    `);
  };

  const resetIso = '2026-06-10T12:00:00.000Z';
  const clearedIso = '2026-06-10T13:00:00.000Z';
  const beforeResetIso = '2026-06-09T10:00:00.000Z';
  const betweenIso = '2026-06-10T12:30:00.000Z';
  const afterClearedIso = '2026-06-10T14:00:00.000Z';

  const localConn = new DatabaseSync(localPath);
  const remoteConn = new DatabaseSync(remotePath);

  try {
    initSliceTable(localConn);
    initSliceTable(remoteConn);

    // Local DB has newer meta cutoffs and empty community state after reset/clear
    localConn
      .prepare('INSERT INTO db_slices (slice_key, payload_json, content_hash, updated_at_ms) VALUES (?, ?, ?, ?)')
      .run(
        'meta',
        JSON.stringify({ activityResetAt: resetIso, chatClearedAt: clearedIso }),
        'local-meta-hash',
        2000
      );
    localConn
      .prepare('INSERT INTO db_slices (slice_key, payload_json, content_hash, updated_at_ms) VALUES (?, ?, ?, ?)')
      .run(
        'community',
        JSON.stringify({
          chatMessages: [],
          chatReports: [],
          chatMeta: { pinnedMessage: null, slowModeSeconds: 0, mutedUsers: {} },
          donations: [],
          guestAccounts: [
            {
              uid: 'reader-1',
              displayName: 'Читач',
              likedPoemIds: [],
              likedSongIds: [],
              purchasesCount: 0,
              totalTimeSeconds: 0,
              lastSeenAt: resetIso,
              createdAt: beforeResetIso,
            },
          ],
        }),
        'local-comm-hash',
        2000
      );

    // Remote GCS snapshot has older meta, plus stale pre-clear chat messages, pre-reset donation & pre-reset points
    remoteConn
      .prepare('INSERT INTO db_slices (slice_key, payload_json, content_hash, updated_at_ms) VALUES (?, ?, ?, ?)')
      .run(
        'meta',
        JSON.stringify({}),
        'remote-meta-hash',
        1000
      );
    remoteConn
      .prepare('INSERT INTO db_slices (slice_key, payload_json, content_hash, updated_at_ms) VALUES (?, ?, ?, ?)')
      .run(
        'community',
        JSON.stringify({
          chatMessages: [
            { id: 'old-msg-1', authorUid: 'reader-1', authorName: 'Читач', text: 'Старе до очищення', createdAt: betweenIso },
            { id: 'new-msg-1', authorUid: 'reader-1', authorName: 'Читач', text: 'Нове після очищення', createdAt: afterClearedIso },
          ],
          chatReports: [
            { id: 'old-rep-1', messageId: 'old-msg-1', messageText: 'Старе', messageAuthorUid: 'reader-1', messageAuthorName: 'Читач', reporterUid: 'r2', reporterName: 'R2', reason: 'spam', createdAt: betweenIso },
          ],
          chatMeta: {
            pinnedMessage: { id: 'old-msg-1', authorName: 'Читач', text: 'Старе до очищення', pinnedAt: betweenIso },
            slowModeSeconds: 5,
            mutedUsers: {},
          },
          donations: [
            { id: 'old-don-1', displayName: 'Старий донат', amountUah: 300, donatedAt: beforeResetIso },
            { id: 'new-don-1', displayName: 'Новий донат', amountUah: 100, donatedAt: afterClearedIso },
          ],
          guestAccounts: [
            {
              uid: 'reader-1',
              displayName: 'Читач',
              likedPoemIds: ['poem-old'],
              likedSongIds: ['song-old'],
              purchasesCount: 4,
              totalTimeSeconds: 9999,
              donorChatText: 'Старий бейдж донатера',
              lastSeenAt: beforeResetIso,
              createdAt: beforeResetIso,
            },
          ],
        }),
        'remote-comm-hash',
        3000
      );

    mergeRemoteSqliteSnapshotIntoLocal(remotePath, localConn);

    const mergedMetaRow = localConn
      .prepare('SELECT payload_json FROM db_slices WHERE slice_key = ?')
      .get('meta') as { payload_json: string };
    const mergedMeta = JSON.parse(mergedMetaRow.payload_json) as Record<string, unknown>;
    assert.strictEqual(mergedMeta.activityResetAt, resetIso);
    assert.strictEqual(mergedMeta.chatClearedAt, clearedIso);

    const mergedCommRow = localConn
      .prepare('SELECT payload_json FROM db_slices WHERE slice_key = ?')
      .get('community') as { payload_json: string };
    const mergedComm = JSON.parse(mergedCommRow.payload_json) as {
      chatMessages: Array<{ id: string }>;
      chatReports: Array<{ id: string }>;
      chatMeta: { pinnedMessage: unknown };
      donations: Array<{ id: string }>;
      guestAccounts: Array<{
        uid: string;
        likedPoemIds?: string[];
        likedSongIds?: string[];
        purchasesCount?: number;
        totalTimeSeconds?: number;
        donorChatText?: string;
      }>;
    };

    assert.deepStrictEqual(
      mergedComm.chatMessages.map((m) => m.id),
      ['new-msg-1']
    );
    assert.deepStrictEqual(mergedComm.chatReports, []);
    assert.strictEqual(mergedComm.chatMeta.pinnedMessage, null);
    assert.deepStrictEqual(
      mergedComm.donations.map((d) => d.id),
      ['new-don-1']
    );
    const reader = mergedComm.guestAccounts.find((a) => a.uid === 'reader-1');
    assert.ok(reader);
    assert.deepStrictEqual(reader.likedPoemIds, []);
    assert.deepStrictEqual(reader.likedSongIds, []);
    assert.strictEqual(reader.purchasesCount, 0);
    assert.strictEqual(reader.totalTimeSeconds, 0);
    assert.strictEqual(reader.donorChatText, undefined);
  } finally {
    localConn.close();
    remoteConn.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('shouldHydrateCatalogFromFirestore skips Firestore overwrite when restored from GCS or non-empty, and hydrates only when DB is empty', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();
  resetLikesRuntimeCache({ markHydrated: false });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dankiv-gcs-restore-guard-'));
  const snapshotPath = path.join(tmpDir, 'remote-app.db');
  const snapshotDb = new DatabaseSync(snapshotPath);
  snapshotDb.exec('CREATE TABLE IF NOT EXISTS test_marker (id INTEGER PRIMARY KEY); INSERT INTO test_marker (id) VALUES (1);');
  snapshotDb.close();
  const snapshotBytes = fs.readFileSync(snapshotPath);
  fs.unlinkSync(snapshotPath);

  const store = new Map<string, StoredFsDoc>();
  let firestoreGetCalls = 0;
  setFirestoreSyncFetchForTest(
    createInMemoryFirestoreFetch(store, {
      onRequest: (url) => {
        if (!url.includes(':commit')) firestoreGetCalls += 1;
        return null;
      },
    })
  );

  // Put a different poem in Firestore to verify it does NOT overwrite GCS-restored DB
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

  setGcsBackupHooksForTest({
    retryDelaysMs: [0, 0, 0],
    resetStatus: true,
    restoreHook: async () => ({
      outcome: 'restored',
      bytes: snapshotBytes,
      generation: '42',
    }),
  });

  try {
    // 1. Restore from GCS -> wasSqliteRestoredFromGcs() === true, shouldHydrateCatalogFromFirestore === false
    const restoreRes = await restoreSqliteFromGcsIfNeeded(tmpDir);
    assert.strictEqual(restoreRes.restored, true);
    assert.strictEqual(wasSqliteRestoredFromGcs(), true);

    const gcsDb = structuredClone(INITIAL_DATABASE);
    gcsDb.poems = [
      {
        id: 'gcs-poem-1',
        title: 'Вірш із GCS',
        cycle: 'Цикл',
        year: 2026,
        excerpt: '...',
        content: 'Текст з GCS',
      },
    ];
    assert.strictEqual(shouldHydrateCatalogFromFirestore(gcsDb), false);

    // Even if a GCS-restored DB happens to have empty arrays, it must NOT be overwritten from Firestore
    const gcsEmptyCatalogDb = structuredClone(INITIAL_DATABASE);
    assert.strictEqual(isSiteDatabaseEmpty(gcsEmptyCatalogDb), true);
    assert.strictEqual(shouldHydrateCatalogFromFirestore(gcsEmptyCatalogDb), false);

    await ensureAllPublicStateHydrated(gcsDb);
    assert.strictEqual(gcsDb.poems.length, 1);
    assert.strictEqual(gcsDb.poems[0].id, 'gcs-poem-1');
    assert.strictEqual(firestoreGetCalls, 0);

    // 2. Non-GCS local DB with items -> shouldHydrateCatalogFromFirestore === false
    setGcsBackupHooksForTest({ resetStatus: true, restoreHook: null });
    resetFirestoreSyncStateForTest();
    assert.strictEqual(wasSqliteRestoredFromGcs(), false);
    assert.strictEqual(shouldHydrateCatalogFromFirestore(gcsDb), false);

    // 3. Empty DB and NOT restored from GCS -> shouldHydrateCatalogFromFirestore === true and hydrates from Firestore
    const emptyDb = structuredClone(INITIAL_DATABASE);
    assert.strictEqual(shouldHydrateCatalogFromFirestore(emptyDb), true);
    await ensureAllPublicStateHydrated(emptyDb);
    assert.strictEqual(emptyDb.poems.length, 1);
    assert.strictEqual(emptyDb.poems[0].id, 'fs-poem-1');
    assert.strictEqual(emptyDb.heroLeadText, 'З Firestore');

    // 4. syncDatabaseToFirestore probes siteConfig/main without overwriting SQLite when publicHydrated is true
    resetFirestoreSyncStateForTest();
    cloudSyncState.publicHydrated = true;
    const authoritativeDb = structuredClone(INITIAL_DATABASE);
    authoritativeDb.poems = [
      {
        id: 'sqlite-author-poem',
        title: 'Новий вірш із Author Studio',
        cycle: 'Цикл',
        year: 2026,
        excerpt: '...',
        content: '...',
      },
    ];
    const synced = await syncDatabaseToFirestore(authoritativeDb, 'admin-token-123', 'admin-uid-1', ['poems']);
    assert.strictEqual(synced, true);
    assert.strictEqual(authoritativeDb.poems.length, 1);
    assert.strictEqual(authoritativeDb.poems[0].id, 'sqlite-author-poem');
  } finally {
    setGcsBackupHooksForTest({ restoreHook: null, retryDelaysMs: null, resetStatus: true });
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    resetLikesRuntimeCache({ markHydrated: false });
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});

test('cloudbuild.yaml uses --update-env-vars and periodic GCS backup interval is 1 minute', () => {
  const cloudbuild = fs.readFileSync(path.join(process.cwd(), 'cloudbuild.yaml'), 'utf-8');
  assert.ok(cloudbuild.includes('--update-env-vars=NODE_ENV=production,SITE_DATA_DIR=/app/data'));
  assert.ok(!cloudbuild.includes('--set-env-vars='));

  const dbSrc = fs.readFileSync(path.join(process.cwd(), 'server', 'db.ts'), 'utf-8');
  assert.ok(dbSrc.includes('}, 60 * 1000);'));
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

test('non-GCS partial SQLite boot triggers hydrateAdditiveMissingStateFromFirestore to restore missing songs, collections, and donations without overwriting local records', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();
  resetLikesRuntimeCache({ markHydrated: false });
  setGcsBackupHooksForTest({ resetStatus: true, restoreHook: null });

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
    assert.strictEqual(wasSqliteRestoredFromGcs(), false);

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
    setGcsBackupHooksForTest({ restoreHook: null, retryDelaysMs: null, resetStatus: true });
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
