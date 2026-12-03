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
  ROOT_DIR,
  saveDatabase,
} from './db.ts';
import { cloudSyncState } from './firestoreSync.ts';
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

    // 5. SQLite persistence check (no cloud sync slice triggered)
    assert.deepStrictEqual(consumePendingCloudSyncSlices(), []);
    saveDatabase(db, { flushDelayMs: 0, slices: ['songs'], bumpCatalogRevision: false });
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
