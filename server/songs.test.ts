import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { issueGuestSessionToken } from './auth.ts';
import { registerAuthorMiddlewareAndRawRoutes, registerAuthorRoutes } from './author.ts';
import {
  consumePendingCloudSyncSlices,
  ensureDatabase,
  recordDeletedEntityId,
  ROOT_DIR,
  saveDatabase,
} from './db.ts';
import {
  buildCollectionTrackLikeKey,
  cloudSyncState,
  hydrateAdminSongSubmissionsFromFirestore,
  hydratePublicCatalogFromFirestore,
  reconcileSongLikesFromAccounts,
  resetFirestoreSyncStateForTest,
  setFirestoreSyncFetchForTest,
  syncDatabaseToFirestore,
  syncSongSubmissionToFirestore,
} from './firestoreSync.ts';
import { ALL_DB_SLICES, loadSiteDatabaseFromSqlite } from './sqliteStore.ts';
import { MAX_LIKES_PER_SONG, registerSongsRoutes, resetSongsResponseCache } from './songs.ts';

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
      name: 'Songs Admin',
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

test('Songs API: resolve, strict server validation, dedupe, cursor sorting, idempotent likes, SQLite isolation, and delete cleanup', async () => {
  const projectId = readFirebaseProjectId();
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  const adminEmail = 'songs-admin@example.com';
  process.env.ADMIN_EMAILS = adminEmail;

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const kid = `songs-kid-${Date.now()}`;
  const adminToken = createSignedFirebaseIdToken({
    privateKey,
    kid,
    projectId,
    uid: 'songs-admin-fb-uid',
    email: adminEmail,
  });
  const nonAdminFirebaseToken = createSignedFirebaseIdToken({
    privateKey,
    kid,
    projectId,
    uid: 'songs-non-admin-fb-uid',
    email: 'not-an-admin@example.com',
  });

  const prevPublicHydrated = cloudSyncState.publicHydrated;
  const prevAdminSecretsHydrated = cloudSyncState.adminSecretsHydrated;
  cloudSyncState.publicHydrated = true;
  cloudSyncState.adminSecretsHydrated = true;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.startsWith('https://www.googleapis.com/robot/v1/metadata/x509/')) {
      return new Response(JSON.stringify({ [kid]: publicKeyPem }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
      });
    }

    if (url.startsWith('https://soundcloud.com/oembed')) {
      const target = new URL(url).searchParams.get('url') || '';
      if (target.includes('artist/track-one')) {
        return new Response(
          JSON.stringify({
            title: 'Осінній дощ by Автор',
            author_name: 'Автор',
            thumbnail_url: 'https://i1.sndcdn.com/artworks-one-large.jpg',
            html: '<iframe src="https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/101"></iframe>',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (target.includes('artist/track-two')) {
        return new Response(
          JSON.stringify({
            title: 'Тиха вулиця',
            author_name: 'Гурт Два',
            thumbnail_url: 'https://i1.sndcdn.com/artworks-two-large.jpg',
            html: '<iframe src="https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/102"></iframe>',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (target.includes('artist/track-three')) {
        return new Response(
          JSON.stringify({
            title: 'Нічний вітер',
            author_name: 'Соліст Три',
            thumbnail_url: 'https://i1.sndcdn.com/artworks-three-large.jpg',
            html: '<iframe src="https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/103"></iframe>',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    }

    if (url === 'https://soundcloud.com/curated/sets/autumn-mix') {
      const hydration = [
        {
          hydratable: 'playlist',
          data: {
            title: 'Осінній мікс',
            tracks: [
              {
                id: 201,
                title: 'Плейлист Трек А',
                permalink_url: 'https://soundcloud.com/curated/track-a',
                uri: 'https://api.soundcloud.com/tracks/201',
                artwork_url: 'https://i1.sndcdn.com/artworks-a-large.jpg',
                user: { username: 'Виконавець А' },
              },
              {
                id: 202,
                title: 'Плейлист Трек Б',
                permalink_url: 'https://soundcloud.com/curated/track-b',
                uri: 'https://api.soundcloud.com/tracks/202',
                artwork_url: 'https://i1.sndcdn.com/artworks-b-large.jpg',
                user: { username: 'Виконавець Б' },
              },
            ],
          },
        },
      ];
      return new Response(
        `<html><body><script>window.__sc_hydration = ${JSON.stringify(hydration)};</script></body></html>`,
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }

    if (url === 'https://soundcloud.com/') {
      return new Response('<html><body></body></html>', { status: 200 });
    }

    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;

  const app = express();
  registerAuthorMiddlewareAndRawRoutes(app);
  app.use(express.json({ limit: '100kb' }));
  registerAuthorRoutes(app);
  registerSongsRoutes(app);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  const db = ensureDatabase();
  const savedSnapshot = JSON.stringify(db);

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // Clean starter songs & add 2 real guest accounts
    db.songs = [];
    db.songLikes = {};
    db.guestAccounts = [
      {
        uid: 'song_guest_1',
        displayName: 'Гість Перший',
        email: 'guest1@example.com',
        createdAt: new Date().toISOString(),
      },
      {
        uid: 'song_guest_2',
        displayName: 'Гість Другий',
        email: 'guest2@example.com',
        createdAt: new Date().toISOString(),
      },
    ];
    saveDatabase(db, { flushDelayMs: 0, slices: ['songs', 'community'], bumpCatalogRevision: false });
    consumePendingCloudSyncSlices();
    resetSongsResponseCache();

    const guest1Token = issueGuestSessionToken(db.guestAccounts[0], 'google');
    const guest2Token = issueGuestSessionToken(db.guestAccounts[1], 'google');

    // 1. Admin resolve: track, foreign domain rejected, playlist
    const resolveForeignRes = await fetch(`${baseUrl}/api/author/songs/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ url: 'https://evil.example.com/artist/track' }),
    });
    assert.strictEqual(resolveForeignRes.status, 400);

    const resolveTrackRes = await fetch(`${baseUrl}/api/author/songs/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ url: 'https://soundcloud.com/artist/track-one?si=abc' }),
    });
    assert.strictEqual(resolveTrackRes.status, 200);
    const resolvedTrackJson = (await resolveTrackRes.json()) as {
      kind: string;
      totalFound: number;
      tracks: Array<{ title: string; artist: string; embedTargetUrl: string; artworkUrl?: string }>;
    };
    assert.strictEqual(resolvedTrackJson.kind, 'track');
    assert.strictEqual(resolvedTrackJson.totalFound, 1);
    assert.strictEqual(resolvedTrackJson.tracks[0].title, 'Осінній дощ');
    assert.strictEqual(resolvedTrackJson.tracks[0].artist, 'Автор');
    assert.strictEqual(resolvedTrackJson.tracks[0].embedTargetUrl, 'https://api.soundcloud.com/tracks/101');
    assert.strictEqual(resolvedTrackJson.tracks[0].artworkUrl, 'https://i1.sndcdn.com/artworks-one-large.jpg');

    const resolvePlaylistRes = await fetch(`${baseUrl}/api/author/songs/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ url: 'https://soundcloud.com/curated/sets/autumn-mix' }),
    });
    assert.strictEqual(resolvePlaylistRes.status, 200);
    const playlistJson = (await resolvePlaylistRes.json()) as {
      kind: string;
      playlistTitle: string;
      totalFound: number;
      tracks: Array<{ title: string; soundcloudUrl: string }>;
    };
    assert.strictEqual(playlistJson.kind, 'playlist');
    assert.strictEqual(playlistJson.playlistTitle, 'Осінній мікс');
    assert.strictEqual(playlistJson.totalFound, 2);
    assert.strictEqual(playlistJson.tracks.length, 2);

    // 2. Non-admin access to POST /api/author/songs -> 401 or 403
    const unauthAdminAdd = await fetch(`${baseUrl}/api/author/songs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ urls: ['https://soundcloud.com/artist/track-one'] }),
    });
    assert.strictEqual(unauthAdminAdd.status, 401);

    const guestAdminAdd = await fetch(`${baseUrl}/api/author/songs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${nonAdminFirebaseToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ urls: ['https://soundcloud.com/artist/track-one'] }),
    });
    assert.strictEqual(guestAdminAdd.status, 403);

    // 3. Server-side validation rejects spoofed embedTargetUrl and strips foreign artworkUrl
    const forgedEmbedRes = await fetch(`${baseUrl}/api/author/songs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({
        tracks: [
          {
            soundcloudUrl: 'https://soundcloud.com/artist/track-one',
            embedTargetUrl: 'https://evil.example.com/payload',
            title: 'Хак',
            artist: 'Хакер',
          },
        ],
      }),
    });
    assert.strictEqual(forgedEmbedRes.status, 400);

    // Add 3 tracks (2 via urls, 1 via tracks with untrusted artwork URL stripped + 1 duplicate inside batch)
    const addRes = await fetch(`${baseUrl}/api/author/songs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({
        tracks: [
          {
            soundcloudUrl: 'https://soundcloud.com/artist/track-one',
            embedTargetUrl: 'https://api.soundcloud.com/tracks/101',
            title: 'Перша пісня',
            artist: 'Андрій',
            artworkUrl: 'https://evil.example.com/bad-cover.png',
          },
          {
            soundcloudUrl: 'https://soundcloud.com/artist/track-two',
            embedTargetUrl: 'https://api.soundcloud.com/tracks/102',
            title: 'Друга пісня',
            artist: 'Гурт Два',
            artworkUrl: 'https://i1.sndcdn.com/artworks-two-large.jpg',
          },
          {
            soundcloudUrl: 'https://soundcloud.com/artist/track-one/',
            embedTargetUrl: 'https://api.soundcloud.com/tracks/101',
            title: 'Дубль першої',
            artist: 'Андрій',
          },
        ],
      }),
    });
    assert.strictEqual(addRes.status, 201);
    const addJson = (await addRes.json()) as {
      added: number;
      skippedDuplicates: number;
      songs: Array<{ id: string; title: string; artworkUrl?: string; soundcloudUrl: string }>;
    };
    assert.strictEqual(addJson.added, 2);
    assert.strictEqual(addJson.skippedDuplicates, 1);
    const songOne = addJson.songs.find((s) => s.soundcloudUrl.includes('track-one'))!;
    const songTwo = addJson.songs.find((s) => s.soundcloudUrl.includes('track-two'))!;
    assert.ok(songOne && songTwo);
    assert.strictEqual(songOne.artworkUrl, undefined, 'Foreign artwork host must be stripped');
    assert.strictEqual(songTwo.artworkUrl, 'https://i1.sndcdn.com/artworks-two-t500x500.jpg');

    // Add 3rd track via urls array and confirm duplicate against existing track-two is skipped
    const addMoreRes = await fetch(`${baseUrl}/api/author/songs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({
        urls: [
          'https://soundcloud.com/artist/track-two?utm_source=test',
          'https://soundcloud.com/artist/track-three',
        ],
      }),
    });
    assert.strictEqual(addMoreRes.status, 201);
    const addMoreJson = (await addMoreRes.json()) as {
      added: number;
      skippedDuplicates: number;
      songs: Array<{ id: string; soundcloudUrl: string }>;
    };
    assert.strictEqual(addMoreJson.added, 1);
    assert.strictEqual(addMoreJson.skippedDuplicates, 1);
    const songThree = addMoreJson.songs.find((s) => s.soundcloudUrl.includes('track-three'))!;
    assert.ok(songThree);

    // Multi-song batch (2 added) should NOT attach single-song player metadata, while 1-song batch SHOULD
    const songNewsMessages = db.chatMessages.filter((m) => m.systemKind === 'new_song');
    assert.strictEqual(songNewsMessages.length, 2);
    assert.strictEqual(songNewsMessages[0].attachment, undefined);
    assert.ok(songNewsMessages[1].attachment);
    assert.strictEqual(songNewsMessages[1].attachment?.type, 'song');
    assert.strictEqual(songNewsMessages[1].attachment?.id, songThree.id);
    assert.strictEqual(songNewsMessages[1].attachment?.soundcloudUrl, songThree.soundcloudUrl);

    // Ensure SQLite persistence & NO Firestore cloud sync slice triggered
    assert.deepStrictEqual(consumePendingCloudSyncSlices(), []);
    saveDatabase(db, { flushDelayMs: 0, slices: ['songs'], bumpCatalogRevision: false });
    const reloadedAfterAdd = loadSiteDatabaseFromSqlite();
    assert.strictEqual(reloadedAfterAdd.songs.length, 3);

    // 4. Likes: unauthenticated blocked, idempotent like/unlike, max likes guard
    const unauthLikeRes = await fetch(`${baseUrl}/api/songs/${songTwo.id}/like`, {
      method: 'PUT',
      headers: { Origin: baseUrl },
    });
    assert.strictEqual(unauthLikeRes.status, 401);

    const like1Res = await fetch(`${baseUrl}/api/songs/${songTwo.id}/like`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${guest1Token}`, Origin: baseUrl },
    });
    assert.strictEqual(like1Res.status, 200);
    assert.deepStrictEqual(await like1Res.json(), {
      songId: songTwo.id,
      liked: true,
      likesCount: 1,
    });

    const songLikeNews = db.chatMessages.find(
      (m) => m.systemKind === 'user_like' && m.attachment?.id === songTwo.id
    );
    assert.ok(songLikeNews, 'Liking a song should emit a user_like chat news message with attachment');
    assert.strictEqual(songLikeNews.attachment?.type, 'song');
    assert.strictEqual(songLikeNews.attachment?.soundcloudUrl, songTwo.soundcloudUrl);
    assert.strictEqual(songLikeNews.attachment?.collectionId, undefined);

    // Idempotent repeat like by guest1
    const like1RepeatRes = await fetch(`${baseUrl}/api/songs/${songTwo.id}/like`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${guest1Token}`, Origin: baseUrl },
    });
    assert.strictEqual(like1RepeatRes.status, 200);
    assert.deepStrictEqual(await like1RepeatRes.json(), {
      songId: songTwo.id,
      liked: true,
      likesCount: 1,
    });

    // Guest2 likes songTwo and songOne
    const like2TwoRes = await fetch(`${baseUrl}/api/songs/${songTwo.id}/like`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${guest2Token}`, Origin: baseUrl },
    });
    assert.deepStrictEqual(await like2TwoRes.json(), {
      songId: songTwo.id,
      liked: true,
      likesCount: 2,
    });

    const like2OneRes = await fetch(`${baseUrl}/api/songs/${songOne.id}/like`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${guest2Token}`, Origin: baseUrl },
    });
    assert.deepStrictEqual(await like2OneRes.json(), {
      songId: songOne.id,
      liked: true,
      likesCount: 1,
    });

    // 5. GET /api/songs: cursor pagination, sort=new & sort=likes, ETag + 304, likedByMe for guest
    const page1Res = await fetch(`${baseUrl}/api/songs?sort=new&limit=2`, {
      headers: { Authorization: `Bearer ${guest1Token}` },
    });
    assert.strictEqual(page1Res.status, 200);
    const etag1 = page1Res.headers.get('etag');
    const cacheControl1 = page1Res.headers.get('cache-control') || '';
    assert.ok(etag1);
    assert.ok(cacheControl1.includes('private') && cacheControl1.includes('max-age='));
    const page1Json = (await page1Res.json()) as {
      songs: Array<{ id: string; likedByMe?: boolean; likesCount: number }>;
      nextCursor: string | null;
      totalCount: number;
    };
    assert.strictEqual(page1Json.totalCount, 3);
    assert.strictEqual(page1Json.songs.length, 2);
    assert.ok(page1Json.nextCursor);
    // Newest is songThree (added later), then songOne (added before songTwo with idx=0 > idx=1)
    assert.strictEqual(page1Json.songs[0].id, songThree.id);
    assert.strictEqual(page1Json.songs[0].likedByMe, false);

    // Conditional ETag check -> 304
    const notModifiedRes = await fetch(`${baseUrl}/api/songs?sort=new&limit=2`, {
      headers: { Authorization: `Bearer ${guest1Token}`, 'If-None-Match': etag1 },
    });
    assert.strictEqual(notModifiedRes.status, 304);

    // Second page via cursor
    const page2Res = await fetch(
      `${baseUrl}/api/songs?sort=new&limit=2&cursor=${encodeURIComponent(page1Json.nextCursor!)}`
    );
    assert.strictEqual(page2Res.status, 200);
    const anonCache = page2Res.headers.get('cache-control') || '';
    assert.ok(anonCache.includes('public') && anonCache.includes('max-age='));
    const page2Json = (await page2Res.json()) as {
      songs: Array<{ id: string; likedByMe?: boolean }>;
      nextCursor: string | null;
    };
    assert.strictEqual(page2Json.songs.length, 1);
    assert.strictEqual(page2Json.songs[0].likedByMe, undefined);
    assert.strictEqual(page2Json.nextCursor, null);

    // Sort by likes (songTwo: 2 likes, songOne: 1 like, songThree: 0 likes)
    const byLikesRes = await fetch(`${baseUrl}/api/songs?sort=likes&limit=10`);
    assert.strictEqual(byLikesRes.status, 200);
    const byLikesJson = (await byLikesRes.json()) as {
      songs: Array<{ id: string; likesCount: number }>;
    };
    assert.deepStrictEqual(
      byLikesJson.songs.map((s) => s.id),
      [songTwo.id, songOne.id, songThree.id]
    );

    // 6. GET /api/songs/liked: strictly isolated per user + 401 for anonymous
    const anonLikedRes = await fetch(`${baseUrl}/api/songs/liked`);
    assert.strictEqual(anonLikedRes.status, 401);

    const g1LikedRes = await fetch(`${baseUrl}/api/songs/liked`, {
      headers: { Authorization: `Bearer ${guest1Token}` },
    });
    assert.strictEqual(g1LikedRes.status, 200);
    const g1LikedJson = (await g1LikedRes.json()) as {
      songs: Array<{ id: string; likedByMe?: boolean }>;
      totalCount: number;
    };
    assert.strictEqual(g1LikedJson.totalCount, 1);
    assert.strictEqual(g1LikedJson.songs[0].id, songTwo.id);
    assert.strictEqual(g1LikedJson.songs[0].likedByMe, true);

    // Idempotent unlike by guest1
    const unlike1Res = await fetch(`${baseUrl}/api/songs/${songTwo.id}/like`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${guest1Token}`, Origin: baseUrl },
    });
    assert.deepStrictEqual(await unlike1Res.json(), {
      songId: songTwo.id,
      liked: false,
      likesCount: 1,
    });
    const unlike1RepeatRes = await fetch(`${baseUrl}/api/songs/${songTwo.id}/like`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${guest1Token}`, Origin: baseUrl },
    });
    assert.deepStrictEqual(await unlike1RepeatRes.json(), {
      songId: songTwo.id,
      liked: false,
      likesCount: 1,
    });

    // Enforce MAX_LIKES_PER_SONG limit cleanly
    db.songLikes[songThree.id] = Array.from({ length: MAX_LIKES_PER_SONG }, (_, idx) => {
      const uid = `cap_uid_${idx}`;
      db.guestAccounts.push({
        uid,
        displayName: `U${idx}`,
        email: `${uid}@example.com`,
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      return uid;
    });
    const capRes = await fetch(`${baseUrl}/api/songs/${songThree.id}/like`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${guest1Token}`, Origin: baseUrl },
    });
    assert.strictEqual(capRes.status, 400);
    delete db.songLikes[songThree.id];
    db.guestAccounts = db.guestAccounts.filter((acc) => !acc.uid.startsWith('cap_uid_'));

    // 7. Admin rename & delete (cleans db.songLikes[id])
    const renameRes = await fetch(`${baseUrl}/api/author/songs/${songOne.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ title: 'Оновлена назва', artist: 'Оновлений виконавець' }),
    });
    assert.strictEqual(renameRes.status, 200);
    const renameJson = (await renameRes.json()) as { song: { title: string; artist: string } };
    assert.strictEqual(renameJson.song.title, 'Оновлена назва');
    assert.strictEqual(renameJson.song.artist, 'Оновлений виконавець');

    const deleteRes = await fetch(`${baseUrl}/api/author/songs/${songTwo.id}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
    });
    assert.strictEqual(deleteRes.status, 200);
    assert.strictEqual(db.songs.some((s) => s.id === songTwo.id), false);
    assert.strictEqual(db.songLikes[songTwo.id], undefined, 'Deleting song must clean songLikes');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
    cloudSyncState.publicHydrated = prevPublicHydrated;
    cloudSyncState.adminSecretsHydrated = prevAdminSecretsHydrated;

    const restored = JSON.parse(savedSnapshot) as typeof db;
    Object.assign(db, restored);
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 0, slices: [...ALL_DB_SLICES], ordersDirty: true });
    resetSongsResponseCache();

    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Song Collections API: auth guards, photo/track validation, catalog enrichment, ETag, SQLite persistence, and edit/delete', async () => {
  const projectId = readFirebaseProjectId();
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  const adminEmail = 'collections-admin@example.com';
  process.env.ADMIN_EMAILS = adminEmail;

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const kid = `cols-kid-${Date.now()}`;
  const adminToken = createSignedFirebaseIdToken({
    privateKey,
    kid,
    projectId,
    uid: 'cols-admin-fb-uid',
    email: adminEmail,
  });
  const nonAdminToken = createSignedFirebaseIdToken({
    privateKey,
    kid,
    projectId,
    uid: 'cols-non-admin-fb-uid',
    email: 'listener@example.com',
  });

  const prevPublicHydrated = cloudSyncState.publicHydrated;
  const prevAdminSecretsHydrated = cloudSyncState.adminSecretsHydrated;
  cloudSyncState.publicHydrated = true;
  cloudSyncState.adminSecretsHydrated = true;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.startsWith('https://www.googleapis.com/robot/v1/metadata/x509/')) {
      return new Response(JSON.stringify({ [kid]: publicKeyPem }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
      });
    }

    if (url.startsWith('https://soundcloud.com/oembed')) {
      const target = new URL(url).searchParams.get('url') || '';
      if (target.includes('artist/track-one')) {
        return new Response(
          JSON.stringify({
            title: 'Перший трек',
            author_name: 'Автор Один',
            thumbnail_url: 'https://i1.sndcdn.com/artworks-c1-large.jpg',
            html: '<iframe src="https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/501"></iframe>',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (target.includes('artist/track-extra')) {
        return new Response(
          JSON.stringify({
            title: 'Додатковий трек',
            author_name: 'Автор Додатковий',
            thumbnail_url: 'https://i1.sndcdn.com/artworks-extra-large.jpg',
            html: '<iframe src="https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/502"></iframe>',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    }

    if (url === 'https://soundcloud.com/') {
      return new Response('<html><body></body></html>', { status: 200 });
    }

    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;

  const app = express();
  registerAuthorMiddlewareAndRawRoutes(app);
  app.use(express.json({ limit: '100kb' }));
  registerAuthorRoutes(app);
  registerSongsRoutes(app);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  const db = ensureDatabase();
  const savedSnapshot = JSON.stringify(db);

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    db.guestAccounts = [
      {
        uid: 'col_guest_1',
        displayName: 'Слухач Підбірок',
        email: 'colguest@example.com',
        createdAt: new Date().toISOString(),
      },
    ];
    db.songs = [
      {
        id: 'catalog_song_1',
        title: 'Перший трек',
        artist: 'Автор Один',
        soundcloudUrl: 'https://soundcloud.com/artist/track-one',
        embedTargetUrl: 'https://api.soundcloud.com/tracks/501',
        addedAt: new Date().toISOString(),
      },
    ];
    db.songLikes = {
      catalog_song_1: ['col_guest_1'],
    };
    db.songCollections = [];
    saveDatabase(db, { flushDelayMs: 0, slices: ['songs', 'community'], bumpCatalogRevision: false });
    consumePendingCloudSyncSlices();
    resetSongsResponseCache();

    const guestToken = issueGuestSessionToken(db.guestAccounts[0], 'google');

    // 1. Auth guards on admin collection routes
    const anonCreate = await fetch(`${baseUrl}/api/author/song-collections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ title: 'Тест', text: 'Текст' }),
    });
    assert.strictEqual(anonCreate.status, 401);

    const nonAdminCreate = await fetch(`${baseUrl}/api/author/song-collections`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${nonAdminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ title: 'Тест', text: 'Текст' }),
    });
    assert.strictEqual(nonAdminCreate.status, 403);

    // 2. Validation guards: empty body & unsafe/private photo URLs
    const emptyCreate = await fetch(`${baseUrl}/api/author/song-collections`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ title: 'Лише заголовок' }),
    });
    assert.strictEqual(emptyCreate.status, 400);

    for (const badPhoto of [
      'http://example.com/photo.jpg',
      'https://localhost/evil.png',
      'https://192.168.1.10/img.jpg',
      'javascript:alert(1)',
      '/uploads/../secret.txt',
    ]) {
      const badPhotoRes = await fetch(`${baseUrl}/api/author/song-collections`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
          Origin: baseUrl,
        },
        body: JSON.stringify({
          text: 'Підпис',
          photos: [badPhoto],
        }),
      });
      assert.strictEqual(badPhotoRes.status, 400, `Bad photo URL must fail: ${badPhoto}`);
    }

    // 3. Create valid collection with photos (local + external https), text, and SoundCloud tracks
    const createRes = await fetch(`${baseUrl}/api/author/song-collections`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({
        title: 'Нічний ліс',
        text: 'Перший абзац\n\nДругий абзац',
        photos: [
          '/uploads/collection_cover_1.webp',
          '/uploads/collection_cover_1.webp',
          'https://cdn.example.com/forest.jpg',
        ],
        urls: [
          'https://soundcloud.com/artist/track-one/?utm_source=test',
          'https://soundcloud.com/artist/track-extra',
          'https://soundcloud.com/artist/track-one',
        ],
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const createdJson = (await createRes.json()) as {
      collection: {
        id: string;
        title?: string;
        text: string;
        photos: string[];
        tracks: Array<{ id: string; catalogSongId?: string; likesCount?: number; likedByMe?: boolean; soundcloudUrl: string }>;
      };
      collections: unknown[];
    };
    assert.strictEqual(createdJson.collection.title, 'Нічний ліс');
    assert.deepStrictEqual(createdJson.collection.photos, [
      '/uploads/collection_cover_1.webp',
      'https://cdn.example.com/forest.jpg',
    ]);
    assert.strictEqual(createdJson.collection.tracks.length, 2, 'Duplicate track URL in collection must be deduped');
    const colId = createdJson.collection.id;

    const collectionNews = db.chatMessages.filter(
      (m) => m.systemKind === 'new_song_collection' && m.attachment?.id === colId
    );
    assert.strictEqual(collectionNews.length, 1, 'Creating a collection must emit a Site News notification');
    assert.strictEqual(collectionNews[0].authorName, 'Новини сайту');
    assert.strictEqual(collectionNews[0].text, 'Додано нову підбірку: «Нічний ліс»');
    assert.strictEqual(collectionNews[0].attachment?.type, 'song_collection');
    assert.strictEqual(collectionNews[0].attachment?.title, 'Нічний ліс');
    assert.strictEqual(collectionNews[0].attachment?.artworkUrl, '/uploads/collection_cover_1.webp');

    // 4. GET /api/songs/collections enriches matching catalog track likesCount/likedByMe + supports ETag 304
    const listRes = await fetch(`${baseUrl}/api/songs/collections`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    assert.strictEqual(listRes.status, 200);
    const colEtag = listRes.headers.get('etag');
    assert.ok(colEtag);
    const listJson = (await listRes.json()) as {
      collections: Array<{
        id: string;
        tracks: Array<{ catalogSongId?: string; likesCount?: number; likedByMe?: boolean; soundcloudUrl: string }>;
      }>;
    };
    assert.strictEqual(listJson.collections.length, 1);
    const catalogMatched = listJson.collections[0].tracks.find((t) =>
      t.soundcloudUrl.includes('track-one')
    )!;
    const standaloneTrack = listJson.collections[0].tracks.find((t) =>
      t.soundcloudUrl.includes('track-extra')
    )!;
    assert.strictEqual(catalogMatched.catalogSongId, 'catalog_song_1');
    assert.strictEqual(catalogMatched.likesCount, 1);
    assert.strictEqual(catalogMatched.likedByMe, true);
    assert.strictEqual(standaloneTrack.catalogSongId, undefined);
    assert.strictEqual(standaloneTrack.likesCount, 0);

    const notModifiedCols = await fetch(`${baseUrl}/api/songs/collections`, {
      headers: { Authorization: `Bearer ${guestToken}`, 'If-None-Match': colEtag },
    });
    assert.strictEqual(notModifiedCols.status, 304);

    // 4b. Liking a standalone collection track adds it to Вподобано (/api/songs/liked) WITHOUT adding it to Усі (db.songs / /api/songs)
    const songsCountBeforeColLike = db.songs.length;
    const standaloneTrackRaw = createdJson.collection.tracks.find((t) =>
      t.soundcloudUrl.includes('track-extra')
    )!;
    const likeColTrackRes = await fetch(
      `${baseUrl}/api/songs/collections/${encodeURIComponent(colId)}/tracks/${encodeURIComponent(standaloneTrackRaw.id)}/like`,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${guestToken}`, Origin: baseUrl },
      }
    );
    assert.strictEqual(likeColTrackRes.status, 200);
    const likeColTrackJson = (await likeColTrackRes.json()) as {
      songId: string;
      catalogSongId: string;
      liked: boolean;
      likesCount: number;
      song: { id: string; likedByMe?: boolean; soundcloudUrl: string };
    };
    assert.strictEqual(likeColTrackJson.liked, true);
    assert.strictEqual(likeColTrackJson.likesCount, 1);
    assert.ok(likeColTrackJson.songId.startsWith('ctrk_'));
    assert.strictEqual(likeColTrackJson.song.likedByMe, true);
    assert.strictEqual(
      db.songs.length,
      songsCountBeforeColLike,
      'Standalone liked collection track must NOT be inserted into db.songs (Усі)'
    );

    const colTrackLikeNews = db.chatMessages.find(
      (m) => m.systemKind === 'user_like' && m.attachment?.id === likeColTrackJson.songId
    );
    assert.ok(
      colTrackLikeNews,
      'Liking a standalone collection track should emit a user_like chat news message with attachment'
    );
    assert.strictEqual(colTrackLikeNews.attachment?.type, 'song');
    assert.strictEqual(colTrackLikeNews.attachment?.collectionId, colId);
    assert.strictEqual(colTrackLikeNews.attachment?.soundcloudUrl, likeColTrackJson.song.soundcloudUrl);

    const allSongsAfterColLike = await fetch(`${baseUrl}/api/songs`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    assert.strictEqual(allSongsAfterColLike.status, 200);
    const allSongsAfterColJson = (await allSongsAfterColLike.json()) as {
      songs: Array<{ id: string; soundcloudUrl: string }>;
    };
    assert.ok(
      !allSongsAfterColJson.songs.some((s) => s.soundcloudUrl.includes('track-extra')),
      'Liked standalone collection track must NOT appear in /api/songs (Усі)'
    );

    const likedAfterColLike = await fetch(`${baseUrl}/api/songs/liked`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    assert.strictEqual(likedAfterColLike.status, 200);
    const likedAfterColJson = (await likedAfterColLike.json()) as {
      songs: Array<{ id: string; soundcloudUrl: string }>;
    };
    assert.ok(
      likedAfterColJson.songs.some((s) => s.id === likeColTrackJson.songId),
      'Liked collection track must appear in /api/songs/liked (Вподобано)'
    );

    const refreshedCols = await fetch(`${baseUrl}/api/songs/collections`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    assert.strictEqual(refreshedCols.status, 200);
    const refreshedColsJson = (await refreshedCols.json()) as {
      collections: Array<{
        tracks: Array<{ id: string; catalogSongId?: string; likedByMe?: boolean; likesCount?: number }>;
      }>;
    };
    const syncedStandalone = refreshedColsJson.collections[0].tracks.find(
      (t) => t.id === standaloneTrackRaw.id
    )!;
    assert.strictEqual(syncedStandalone.catalogSongId, likeColTrackJson.songId);
    assert.strictEqual(syncedStandalone.likedByMe, true);
    assert.strictEqual(syncedStandalone.likesCount, 1);

    // 4c. Standalone liked collection track stays persisted across SQLite save & reload and can be unliked via /api/songs/:id/like
    saveDatabase(db, { flushDelayMs: 0, slices: ['songs', 'community'], bumpCatalogRevision: false });
    const reloadedWithLike = loadSiteDatabaseFromSqlite();
    assert.ok(
      Array.isArray(reloadedWithLike.songLikes[likeColTrackJson.songId]) &&
        reloadedWithLike.songLikes[likeColTrackJson.songId].length === 1,
      'Standalone collection track like must persist in SQLite songLikes'
    );

    const unlikeViaLikedTab = await fetch(
      `${baseUrl}/api/songs/${encodeURIComponent(likeColTrackJson.songId)}/like`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${guestToken}`, Origin: baseUrl },
      }
    );
    assert.strictEqual(unlikeViaLikedTab.status, 200);
    const unlikeViaLikedJson = (await unlikeViaLikedTab.json()) as { liked: boolean; likesCount: number };
    assert.strictEqual(unlikeViaLikedJson.liked, false);
    assert.strictEqual(unlikeViaLikedJson.likesCount, 0);

    // 5. SQLite persistence check (no cloud sync slice triggered)
    assert.deepStrictEqual(consumePendingCloudSyncSlices(), []);
    saveDatabase(db, { flushDelayMs: 0, slices: ['songs', 'community'], bumpCatalogRevision: false });
    const reloaded = loadSiteDatabaseFromSqlite();
    assert.strictEqual(reloaded.songCollections.length, 1);
    assert.strictEqual(reloaded.songCollections[0].title, 'Нічний ліс');

    // 6. Edit collection
    const updateRes = await fetch(`${baseUrl}/api/author/song-collections/${colId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({
        title: 'Оновлена підбірка',
        text: 'Оновлений текст',
        photos: ['https://cdn.example.com/updated.jpg'],
        tracks: [
          {
            soundcloudUrl: 'https://soundcloud.com/artist/track-extra',
            embedTargetUrl: 'https://api.soundcloud.com/tracks/502',
            title: 'Додатковий трек',
            artist: 'Автор Додатковий',
          },
        ],
      }),
    });
    assert.strictEqual(updateRes.status, 200);
    const updatedJson = (await updateRes.json()) as {
      collection: { title?: string; text: string; photos: string[]; tracks: unknown[]; updatedAt?: string };
    };
    assert.strictEqual(updatedJson.collection.title, 'Оновлена підбірка');
    assert.strictEqual(updatedJson.collection.text, 'Оновлений текст');
    assert.deepStrictEqual(updatedJson.collection.photos, ['https://cdn.example.com/updated.jpg']);
    assert.strictEqual(updatedJson.collection.tracks.length, 1);
    assert.ok(updatedJson.collection.updatedAt);

    // Non-admin cannot delete
    const nonAdminDelete = await fetch(`${baseUrl}/api/author/song-collections/${colId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${nonAdminToken}`, Origin: baseUrl },
    });
    assert.strictEqual(nonAdminDelete.status, 403);

    // Admin delete succeeds
    const deleteColRes = await fetch(`${baseUrl}/api/author/song-collections/${colId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}`, Origin: baseUrl },
    });
    assert.strictEqual(deleteColRes.status, 200);
    assert.strictEqual(db.songCollections.length, 0);

    const afterDeleteList = await fetch(`${baseUrl}/api/songs/collections`);
    assert.strictEqual(afterDeleteList.status, 200);
    const afterDeleteJson = (await afterDeleteList.json()) as { collections: unknown[] };
    assert.strictEqual(afterDeleteJson.collections.length, 0);

    const collectionNewsAfterEditDelete = db.chatMessages.filter(
      (m) => m.systemKind === 'new_song_collection' && m.attachment?.id === colId
    );
    assert.strictEqual(
      collectionNewsAfterEditDelete.length,
      1,
      'Editing or deleting a collection must not emit duplicate creation news'
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
    cloudSyncState.publicHydrated = prevPublicHydrated;
    cloudSyncState.adminSecretsHydrated = prevAdminSecretsHydrated;

    const restored = JSON.parse(savedSnapshot) as typeof db;
    Object.assign(db, restored);
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 0, slices: [...ALL_DB_SLICES], ordersDirty: true });
    resetSongsResponseCache();

    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Song Submissions API: guest auth, resolve, duplicate check, owner delete, admin moderation, and notifications', async () => {
  const projectId = readFirebaseProjectId();
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  const adminEmail = 'songsubs-admin@example.com';
  process.env.ADMIN_EMAILS = adminEmail;

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const kid = `ssub-kid-${Date.now()}`;
  const adminToken = createSignedFirebaseIdToken({
    privateKey,
    kid,
    projectId,
    uid: 'ssub-admin-fb-uid',
    email: adminEmail,
  });
  const nonAdminToken = createSignedFirebaseIdToken({
    privateKey,
    kid,
    projectId,
    uid: 'ssub-non-admin-fb-uid',
    email: 'reader@example.com',
  });

  const prevPublicHydrated = cloudSyncState.publicHydrated;
  const prevAdminSecretsHydrated = cloudSyncState.adminSecretsHydrated;
  cloudSyncState.publicHydrated = true;
  cloudSyncState.adminSecretsHydrated = true;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.startsWith('https://www.googleapis.com/robot/v1/metadata/x509/')) {
      return new Response(JSON.stringify({ [kid]: publicKeyPem }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
      });
    }

    if (url.startsWith('https://soundcloud.com/oembed')) {
      const target = new URL(url).searchParams.get('url') || '';
      if (target.includes('artist/proposed-track')) {
        return new Response(
          JSON.stringify({
            title: 'Запропонована мелодія',
            author_name: 'Гурт Світанок',
            thumbnail_url: 'https://i1.sndcdn.com/artworks-prop1-large.jpg',
            html: '<iframe src="https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/701"></iframe>',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (target.includes('artist/rejected-track')) {
        return new Response(
          JSON.stringify({
            title: 'Непідходящий трек',
            author_name: 'Невідомий',
            thumbnail_url: 'https://i1.sndcdn.com/artworks-prop2-large.jpg',
            html: '<iframe src="https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/702"></iframe>',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    }

    if (url === 'https://soundcloud.com/') {
      return new Response('<html><body></body></html>', { status: 200 });
    }

    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;

  const app = express();
  registerAuthorMiddlewareAndRawRoutes(app);
  app.use(express.json({ limit: '100kb' }));
  registerAuthorRoutes(app);
  registerSongsRoutes(app);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  const db = ensureDatabase();
  const savedSnapshot = JSON.stringify(db);

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    db.guestAccounts = [
      {
        uid: 'ssub_guest_1',
        displayName: 'Юля',
        email: 'yulia@example.com',
        createdAt: new Date().toISOString(),
      },
      {
        uid: 'ssub_guest_2',
        displayName: 'Тарас',
        email: 'taras@example.com',
        createdAt: new Date().toISOString(),
      },
    ];
    db.songs = [
      {
        id: 'existing_song_1',
        title: 'Вже є у каталозі',
        artist: 'Автор',
        soundcloudUrl: 'https://soundcloud.com/artist/already-in-all',
        embedTargetUrl: 'https://api.soundcloud.com/tracks/700',
        addedAt: new Date().toISOString(),
      },
    ];
    db.songSubmissions = [];
    saveDatabase(db, { flushDelayMs: 0, slices: ['songs', 'community'], bumpCatalogRevision: false });
    consumePendingCloudSyncSlices();
    resetSongsResponseCache();

    const guest1Token = issueGuestSessionToken(db.guestAccounts[0], 'google');
    const guest2Token = issueGuestSessionToken(db.guestAccounts[1], 'google');

    // 1. Unauthenticated requests blocked
    const anonPost = await fetch(`${baseUrl}/api/songs/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ url: 'https://soundcloud.com/artist/proposed-track' }),
    });
    assert.strictEqual(anonPost.status, 401);

    const anonMy = await fetch(`${baseUrl}/api/songs/my-submissions`);
    assert.strictEqual(anonMy.status, 401);

    // 2. Guest resolve & propose a track
    const resolveRes = await fetch(`${baseUrl}/api/songs/submissions/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guest1Token}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ url: 'https://soundcloud.com/artist/proposed-track?si=123' }),
    });
    assert.strictEqual(resolveRes.status, 200);
    const resolvedJson = (await resolveRes.json()) as {
      kind: string;
      duplicateUrls: string[];
      tracks: Array<{ title: string; artist: string }>;
    };
    assert.strictEqual(resolvedJson.kind, 'track');
    assert.deepStrictEqual(resolvedJson.duplicateUrls, []);
    assert.strictEqual(resolvedJson.tracks[0].title, 'Запропонована мелодія');

    const submitRes = await fetch(`${baseUrl}/api/songs/submissions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guest1Token}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({
        url: 'https://soundcloud.com/artist/proposed-track',
        note: 'Дуже атмосферна композиція',
      }),
    });
    assert.strictEqual(submitRes.status, 201);
    const submitJson = (await submitRes.json()) as {
      added: number;
      submissions: Array<{ id: string; status: string; title: string; note?: string }>;
    };
    assert.strictEqual(submitJson.added, 1);
    assert.strictEqual(submitJson.submissions[0].status, 'pending');
    assert.strictEqual(submitJson.submissions[0].note, 'Дуже атмосферна композиція');
    const sub1Id = submitJson.submissions[0].id;

    // 3. Duplicate against existing catalog or pending submission -> 409
    const dupCatalogRes = await fetch(`${baseUrl}/api/songs/submissions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guest2Token}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ url: 'https://soundcloud.com/artist/already-in-all' }),
    });
    assert.strictEqual(dupCatalogRes.status, 409);

    const dupPendingRes = await fetch(`${baseUrl}/api/songs/submissions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guest2Token}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ url: 'https://soundcloud.com/artist/proposed-track/' }),
    });
    assert.strictEqual(dupPendingRes.status, 409);

    // 4. Guest 2 proposes another track, Guest 1 cannot delete Guest 2's submission
    const submit2Res = await fetch(`${baseUrl}/api/songs/submissions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guest2Token}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ url: 'https://soundcloud.com/artist/rejected-track' }),
    });
    assert.strictEqual(submit2Res.status, 201);
    const submit2Json = (await submit2Res.json()) as {
      submissions: Array<{ id: string }>;
    };
    const sub2Id = submit2Json.submissions[0].id;

    const foreignDeleteRes = await fetch(`${baseUrl}/api/songs/submissions/${sub2Id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${guest1Token}`, Origin: baseUrl },
    });
    assert.strictEqual(foreignDeleteRes.status, 404);

    // 5. Non-admin blocked from /api/author/song-submissions*
    const nonAdminList = await fetch(`${baseUrl}/api/author/song-submissions`, {
      headers: { Authorization: `Bearer ${nonAdminToken}` },
    });
    assert.strictEqual(nonAdminList.status, 403);

    // 6. Admin approves sub1 -> promotes to db.songs & /api/songs (Усі)
    const approveRes = await fetch(`${baseUrl}/api/author/song-submissions/${sub1Id}/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ moderationNote: 'Дякую, чудова знахідка!' }),
    });
    assert.strictEqual(approveRes.status, 200);
    const approveJson = (await approveRes.json()) as {
      submission: { status: string; publishedSongId?: string; moderationNote?: string };
      song: { id: string; title: string };
    };
    assert.strictEqual(approveJson.submission.status, 'approved');
    assert.strictEqual(approveJson.submission.publishedSongId, approveJson.song.id);
    assert.strictEqual(approveJson.submission.moderationNote, 'Дякую, чудова знахідка!');

    const allSongsRes = await fetch(`${baseUrl}/api/songs`);
    assert.strictEqual(allSongsRes.status, 200);
    const allSongsJson = (await allSongsRes.json()) as {
      songs: Array<{ id: string; title: string }>;
    };
    assert.ok(allSongsJson.songs.some((s) => s.id === approveJson.song.id));

    // Approved proposal cannot be deleted by user
    const deleteApprovedRes = await fetch(`${baseUrl}/api/songs/submissions/${sub1Id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${guest1Token}`, Origin: baseUrl },
    });
    assert.strictEqual(deleteApprovedRes.status, 400);

    // 7. Admin rejects sub2 -> user sees status & moderationNote, and can clear rejected
    const rejectRes = await fetch(`${baseUrl}/api/author/song-submissions/${sub2Id}/reject`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ moderationNote: 'Не зовсім підходить за настроєм' }),
    });
    assert.strictEqual(rejectRes.status, 200);

    const g2MyRes = await fetch(`${baseUrl}/api/songs/my-submissions`, {
      headers: { Authorization: `Bearer ${guest2Token}` },
    });
    assert.strictEqual(g2MyRes.status, 200);
    const g2MyJson = (await g2MyRes.json()) as {
      submissions: Array<{ id: string; status: string; moderationNote?: string }>;
    };
    assert.strictEqual(g2MyJson.submissions.length, 1);
    assert.strictEqual(g2MyJson.submissions[0].status, 'rejected');
    assert.strictEqual(g2MyJson.submissions[0].moderationNote, 'Не зовсім підходить за настроєм');

    const clearRejectedRes = await fetch(`${baseUrl}/api/songs/my-submissions/rejected`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${guest2Token}`, Origin: baseUrl },
    });
    assert.strictEqual(clearRejectedRes.status, 200);
    assert.deepStrictEqual(await clearRejectedRes.json(), { ok: true, deletedCount: 1 });
  } finally {
    globalThis.fetch = originalFetch;
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
    cloudSyncState.publicHydrated = prevPublicHydrated;
    cloudSyncState.adminSecretsHydrated = prevAdminSecretsHydrated;

    const restored = JSON.parse(savedSnapshot) as typeof db;
    Object.assign(db, restored);
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 0, slices: [...ALL_DB_SLICES], ordersDirty: true });
    resetSongsResponseCache();

    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('hydratePublicCatalogFromFirestore preserves songs and collections across activityResetAt and empty cloud songs responses', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();

  const db = ensureDatabase();
  const savedSnapshot = JSON.stringify(db);
  const originalFetch = globalThis.fetch;

  let remoteSongsDocs: Array<{ name: string; fields: Record<string, unknown>; createTime: string; updateTime: string }> = [
    {
      name: 'projects/test-proj/databases/(default)/documents/songs/song-cloud-old',
      fields: {
        id: { stringValue: 'song-cloud-old' },
        title: { stringValue: 'Стара пісня' },
        artist: { stringValue: 'Виконавець' },
        soundcloudUrl: { stringValue: 'https://soundcloud.com/artist/old-song' },
        embedTargetUrl: { stringValue: 'https://soundcloud.com/artist/old-song' },
        addedAt: { stringValue: '2025-01-10T10:00:00.000Z' },
        order: { integerValue: '0' },
      },
      createTime: '2025-01-10T10:00:00.000Z',
      updateTime: '2025-01-10T10:00:00.000Z',
    },
  ];
  let remoteCollectionDocs: Array<{ name: string; fields: Record<string, unknown>; createTime: string; updateTime: string }> = [
    {
      name: 'projects/test-proj/databases/(default)/documents/songCollections/scol-cloud-old',
      fields: {
        id: { stringValue: 'scol-cloud-old' },
        title: { stringValue: 'Осіння підбірка' },
        text: { stringValue: 'Опис підбірки' },
        photos: { arrayValue: {} },
        tracks: { arrayValue: {} },
        createdAt: { stringValue: '2025-01-10T10:00:00.000Z' },
        order: { integerValue: '0' },
      },
      createTime: '2025-01-10T10:00:00.000Z',
      updateTime: '2025-01-10T10:00:00.000Z',
    },
  ];

  setFirestoreSyncFetchForTest((async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/siteConfig/main')) {
      return new Response(
        JSON.stringify({
          name: 'projects/test-proj/databases/(default)/documents/siteConfig/main',
          fields: {
            songsSynced: { booleanValue: true },
            activityResetAt: { stringValue: '2026-06-01T00:00:00.000Z' },
          },
          createTime: '2025-01-01T00:00:00.000Z',
          updateTime: '2026-06-01T00:00:00.000Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes(':runQuery')) {
      const body = JSON.parse(String(init?.body || '{}')) as {
        structuredQuery?: { from?: Array<{ collectionId?: string }> };
      };
      const col = body.structuredQuery?.from?.[0]?.collectionId || '';
      if (col === 'songs') {
        return new Response(
          JSON.stringify(remoteSongsDocs.map((document) => ({ document }))),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (col === 'songCollections') {
        return new Response(
          JSON.stringify(remoteCollectionDocs.map((document) => ({ document }))),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ error: { code: 404, message: 'Not found' } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch);

  try {
    // 1. Song added BEFORE activityResetAt must NOT be filtered out during hydration
    db.songs = [];
    db.songCollections = [];
    db.activityResetAt = '2026-06-01T00:00:00.000Z';

    const okFirst = await hydratePublicCatalogFromFirestore(db);
    assert.strictEqual(okFirst, true);
    assert.strictEqual(db.songs.length, 1);
    assert.strictEqual(db.songs[0].id, 'song-cloud-old');
    assert.strictEqual(db.songCollections.length, 1);
    assert.strictEqual(db.songCollections[0].id, 'scol-cloud-old');

    // 2. Empty Firestore songs/songCollections must NOT wipe non-empty local songs/collections
    remoteSongsDocs = [];
    remoteCollectionDocs = [];
    resetFirestoreSyncStateForTest();

    const okSecond = await hydratePublicCatalogFromFirestore(db);
    assert.strictEqual(okSecond, true);
    assert.strictEqual(db.songs.length, 1);
    assert.strictEqual(db.songs[0].id, 'song-cloud-old');
    assert.strictEqual(db.songCollections.length, 1);
    assert.strictEqual(db.songCollections[0].id, 'scol-cloud-old');
  } finally {
    setFirestoreSyncFetchForTest(null);
    globalThis.fetch = originalFetch;
    resetFirestoreSyncStateForTest();
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;

    const restored = JSON.parse(savedSnapshot) as typeof db;
    Object.assign(db, restored);
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 0, slices: [...ALL_DB_SLICES], ordersDirty: true });
    resetSongsResponseCache();
  }
});

test('buildCollectionTrackLikeKey bounds long URLs <= 128 chars and reconcileSongLikesFromAccounts maps both hashed and legacy truncated keys', () => {
  const longUrl = `https://soundcloud.com/very-long-artist-namespace-with-many-segments/${'track-segment-'.repeat(16)}final`;
  assert.ok(longUrl.length > 200);

  const key = buildCollectionTrackLikeKey(longUrl);
  assert.ok(key.startsWith('ctrk__'));
  assert.ok(key.length <= 128, `Expected key length <= 128, got ${key.length}`);
  assert.strictEqual(key.includes('/'), false);

  const sanitizedLong = longUrl.replace(/[^a-zA-Z0-9._-]/g, '_');
  const legacyTruncated = `ctrk__${sanitizedLong}`.slice(0, 128);
  assert.notStrictEqual(key, legacyTruncated);

  const db = structuredClone(ensureDatabase());
  db.songs = [
    {
      id: 'song-long-1',
      title: 'Довгий трек',
      artist: 'Автор',
      soundcloudUrl: longUrl,
      embedTargetUrl: longUrl,
      addedAt: '2026-02-01T00:00:00.000Z',
    },
  ];
  db.songLikes = {
    [legacyTruncated]: ['uid-legacy'],
    [key]: ['uid-hashed'],
  };
  db.guestAccounts = [
    {
      uid: 'uid-legacy',
      displayName: 'Legacy User',
      email: 'legacy@example.com',
      likedPoemIds: [],
      likedSongIds: [legacyTruncated],
      purchasesCount: 0,
      totalTimeSeconds: 0,
      lastSeenAt: '2026-02-01T00:00:00.000Z',
      createdAt: '2026-02-01T00:00:00.000Z',
    },
    {
      uid: 'uid-hashed',
      displayName: 'Hashed User',
      email: 'hashed@example.com',
      likedPoemIds: [],
      likedSongIds: [key],
      purchasesCount: 0,
      totalTimeSeconds: 0,
      lastSeenAt: '2026-02-01T00:00:00.000Z',
      createdAt: '2026-02-01T00:00:00.000Z',
    },
  ];

  const changed = reconcileSongLikesFromAccounts(db);
  assert.strictEqual(changed, true);
  assert.deepStrictEqual(new Set(db.songLikes['song-long-1']), new Set(['uid-legacy', 'uid-hashed']));
  assert.deepStrictEqual(db.guestAccounts[0].likedSongIds, ['song-long-1']);
  assert.deepStrictEqual(db.guestAccounts[1].likedSongIds, ['song-long-1']);
});

test('songSubmissions and deleted song/collection/submission tombstones round-trip through Firestore without resurrecting deleted items', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();

  const db = ensureDatabase();
  const savedSnapshot = JSON.stringify(db);
  const store = new Map<string, { name: string; fields: Record<string, unknown>; createTime: string; updateTime: string }>();

  setFirestoreSyncFetchForTest((async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes(':commit')) {
      const body = JSON.parse(String(init?.body || '{}')) as {
        writes?: Array<{ update?: { name: string; fields?: Record<string, unknown> }; delete?: string }>;
      };
      const nowIso = new Date().toISOString();
      for (const w of body.writes || []) {
        if (w.update?.name) {
          const prev = store.get(w.update.name);
          store.set(w.update.name, {
            name: w.update.name,
            fields: { ...(w.update.fields || {}) },
            createTime: prev?.createTime || nowIso,
            updateTime: nowIso,
          });
        } else if (w.delete) {
          store.delete(w.delete);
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
      const col = body.structuredQuery?.from?.[0]?.collectionId || '';
      const marker = `/documents/${col}/`;
      const rows = Array.from(store.values())
        .filter((doc) => doc.name.includes(marker))
        .map((document) => ({ document }));
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const parsedUrl = new URL(url);
    const pIdx = parsedUrl.pathname.indexOf('projects/');
    const docName = pIdx >= 0 ? parsedUrl.pathname.slice(pIdx) : '';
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
  }) as typeof fetch);

  try {
    db.songs = [
      {
        id: 'song-keep-1',
        title: 'Жива пісня',
        artist: 'Автор',
        soundcloudUrl: 'https://soundcloud.com/artist/alive-song',
        embedTargetUrl: 'https://soundcloud.com/artist/alive-song',
        addedAt: '2026-03-01T00:00:00.000Z',
      },
      {
        id: 'song-tomb-1',
        title: 'Видалена пісня',
        artist: 'Автор',
        soundcloudUrl: 'https://soundcloud.com/artist/deleted-song',
        embedTargetUrl: 'https://soundcloud.com/artist/deleted-song',
        addedAt: '2026-03-01T00:00:00.000Z',
      },
    ];
    db.songCollections = [
      {
        id: 'scol-tomb-1',
        title: 'Видалена підбірка',
        text: 'Опис',
        photos: [],
        tracks: [],
        createdAt: '2026-03-01T00:00:00.000Z',
      },
    ];
    db.songSubmissions = [
      {
        id: 'ssub-keep-1',
        authorUid: 'reader-uid-1',
        authorName: 'Читач',
        title: 'Пропозиція треку',
        artist: 'Виконавець',
        soundcloudUrl: 'https://soundcloud.com/artist/sub-keep',
        embedTargetUrl: 'https://soundcloud.com/artist/sub-keep',
        status: 'pending',
        createdAt: '2026-03-02T00:00:00.000Z',
        updatedAt: '2026-03-02T00:00:00.000Z',
      },
      {
        id: 'ssub-tomb-1',
        authorUid: 'reader-uid-2',
        authorName: 'Інший читач',
        title: 'Видалена пропозиція',
        artist: 'Виконавець',
        soundcloudUrl: 'https://soundcloud.com/artist/sub-tomb',
        embedTargetUrl: 'https://soundcloud.com/artist/sub-tomb',
        status: 'rejected',
        createdAt: '2026-03-02T00:00:00.000Z',
        updatedAt: '2026-03-02T00:00:00.000Z',
      },
    ];
    db.deletedSongIds = [];
    db.deletedSongCollectionIds = [];
    db.deletedSongSubmissionIds = [];

    await hydratePublicCatalogFromFirestore(db);
    const synced = await syncDatabaseToFirestore(db, 'admin-token-123', 'admin-uid-1', ['songs', 'meta']);
    assert.strictEqual(synced, true);
    await syncSongSubmissionToFirestore(db.songSubmissions[0], 'admin-token-123', { isAdmin: true });
    await syncSongSubmissionToFirestore(db.songSubmissions[1], 'admin-token-123', { isAdmin: true });

    // Simulate local deletion with tombstones (even if remote docs still exist in Firestore)
    const freshDb = structuredClone(db);
    freshDb.songs = [];
    freshDb.songCollections = [];
    freshDb.songSubmissions = [];
    recordDeletedEntityId(freshDb, 'song', 'song-tomb-1');
    recordDeletedEntityId(freshDb, 'songCollection', 'scol-tomb-1');
    recordDeletedEntityId(freshDb, 'songSubmission', 'ssub-tomb-1');

    resetFirestoreSyncStateForTest();
    await hydratePublicCatalogFromFirestore(freshDb);
    await hydrateAdminSongSubmissionsFromFirestore(freshDb, 'admin-token-123');

    assert.deepStrictEqual(
      freshDb.songs.map((s) => s.id),
      ['song-keep-1']
    );
    assert.deepStrictEqual(freshDb.songCollections, []);
    assert.deepStrictEqual(
      freshDb.songSubmissions.map((s) => s.id),
      ['ssub-keep-1']
    );
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;

    const restored = JSON.parse(savedSnapshot) as typeof db;
    Object.assign(db, restored);
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 0, slices: [...ALL_DB_SLICES], ordersDirty: true });
    resetSongsResponseCache();
  }
});


