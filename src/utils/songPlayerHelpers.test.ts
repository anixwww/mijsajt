import assert from 'node:assert/strict';
import test from 'node:test';
import type { Song } from '../types.ts';
import {
  findSongIndexInPlaylist,
  getNextSongInPlaylist,
  getPreviousSongInPlaylist,
  isNearTrackEnd,
} from './songPlayerHelpers.ts';

function makeSong(id: string, url: string, embedUrl?: string): Song {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Artist',
    soundcloudUrl: url,
    embedTargetUrl: embedUrl || url,
    addedAt: '2026-01-01T00:00:00.000Z',
    likesCount: 0,
  };
}

test('findSongIndexInPlaylist matches by id, reference, and canonical SoundCloud URL', () => {
  const s1 = makeSong('1', 'https://soundcloud.com/a/one/');
  const s2 = makeSong('2', 'https://m.soundcloud.com/a/two', 'https://api.soundcloud.com/tracks/22');
  const s3 = makeSong('3', 'https://soundcloud.com/a/three');
  const playlist = [s1, s2, s3];

  assert.strictEqual(findSongIndexInPlaylist(s2, playlist), 1);
  assert.strictEqual(
    findSongIndexInPlaylist(makeSong('other-id', 'https://soundcloud.com/a/two'), playlist),
    1
  );
  assert.strictEqual(
    findSongIndexInPlaylist(
      makeSong('other-id', 'https://soundcloud.com/other', 'https://api.soundcloud.com/tracks/22'),
      playlist
    ),
    1
  );
  assert.strictEqual(findSongIndexInPlaylist(makeSong('99', 'https://soundcloud.com/x/y'), playlist), -1);
});

test('getNextSongInPlaylist advances and wraps around, and getPreviousSongInPlaylist steps backward', () => {
  const s1 = makeSong('1', 'https://soundcloud.com/a/one');
  const s2 = makeSong('2', 'https://soundcloud.com/a/two');
  const s3 = makeSong('3', 'https://soundcloud.com/a/three');
  const playlist = [s1, s2, s3];

  assert.strictEqual(getNextSongInPlaylist(s1, playlist)?.id, '2');
  assert.strictEqual(getNextSongInPlaylist(s3, playlist)?.id, '1');
  assert.strictEqual(getPreviousSongInPlaylist(s1, playlist)?.id, '3');
  assert.strictEqual(getNextSongInPlaylist(s1, [s1]), null);
});

test('isNearTrackEnd detects EOF even when SoundCloud resets getPosition() to 0 on track finish', () => {
  assert.strictEqual(
    isNearTrackEnd({
      durationMs: 180000,
      positionMs: 0,
      lastPositionMs: 179100,
      lastRelativePosition: 0.995,
    }),
    true
  );

  // HLS / VBR duration padding up to ~3.5s
  assert.strictEqual(
    isNearTrackEnd({
      durationMs: 180000,
      positionMs: 176500,
      lastPositionMs: 176500,
      lastRelativePosition: 0.98,
    }),
    true
  );

  // Duration unavailable (0) but relativePosition reached EOF
  assert.strictEqual(
    isNearTrackEnd({
      durationMs: 0,
      positionMs: 0,
      lastPositionMs: 124000,
      lastRelativePosition: 0.985,
    }),
    true
  );

  // Normal mid-track manual pause
  assert.strictEqual(
    isNearTrackEnd({
      durationMs: 180000,
      positionMs: 62000,
      lastPositionMs: 62000,
      lastRelativePosition: 0.34,
    }),
    false
  );

  // User scrubbed backwards from near end to 10s before pausing
  assert.strictEqual(
    isNearTrackEnd({
      durationMs: 180000,
      positionMs: 10000,
      lastPositionMs: 179000,
      lastRelativePosition: 0.99,
    }),
    false
  );
});
