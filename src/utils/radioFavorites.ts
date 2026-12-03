import type { Poem, RadioTrack, WeeklyMusicSelection } from '../types.ts';

function parseTimestampMs(raw?: string): number {
  if (!raw) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

export function normalizeSoundCloudTrackUrl(rawUrl?: string): string {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
    const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    return `${host}${pathname}`;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

export function resolveTrackFavoriteId(
  track: { id: string; soundcloudUrl?: string },
  allRadioTracks: readonly RadioTrack[]
): string {
  if (allRadioTracks.some((rt) => rt.id === track.id)) {
    return track.id;
  }
  const normalizedUrl = normalizeSoundCloudTrackUrl(track.soundcloudUrl);
  if (normalizedUrl) {
    const byUrl = allRadioTracks.find(
      (rt) => normalizeSoundCloudTrackUrl(rt.soundcloudUrl) === normalizedUrl
    );
    if (byUrl) return byUrl.id;
  }
  return track.id;
}

export function isTrackFavorite(
  track: { id: string; soundcloudUrl?: string; isLiked?: boolean },
  likedTrackIds: readonly string[] | undefined,
  allRadioTracks: readonly RadioTrack[]
): boolean {
  if (track.isLiked) return true;
  if (!Array.isArray(likedTrackIds) || likedTrackIds.length === 0) return false;
  const likedSet = new Set(likedTrackIds);
  if (likedSet.has(track.id)) return true;
  const canonicalId = resolveTrackFavoriteId(track, allRadioTracks);
  if (canonicalId !== track.id && likedSet.has(canonicalId)) return true;
  const normalizedUrl = normalizeSoundCloudTrackUrl(track.soundcloudUrl);
  if (normalizedUrl) {
    const radioMatch = allRadioTracks.find(
      (rt) =>
        normalizeSoundCloudTrackUrl(rt.soundcloudUrl) === normalizedUrl &&
        (likedSet.has(rt.id) || Boolean(rt.isLiked))
    );
    if (radioMatch) return true;
  }
  return false;
}

export function getSavedRadioTracks(
  allTracks: readonly RadioTrack[],
  likedTrackIds?: readonly string[],
  weeklySelections?: readonly WeeklyMusicSelection[],
  poems?: readonly Poem[]
): RadioTrack[] {
  const likedOrder = Array.isArray(likedTrackIds) ? likedTrackIds : [];
  const likedSet = new Set(likedOrder);
  const orderIndex = new Map<string, number>();
  likedOrder.forEach((id, idx) => orderIndex.set(id, idx));

  // Include URL cross-links if a liked ID originates from a weekly selection or poem
  const likedNormalizedUrls = new Map<string, number>();
  if (Array.isArray(weeklySelections)) {
    for (const sel of weeklySelections) {
      for (const track of sel.tracks ?? []) {
        if (likedSet.has(track.id)) {
          const normUrl = normalizeSoundCloudTrackUrl(track.soundcloudUrl);
          const idx = orderIndex.get(track.id) ?? Number.MAX_SAFE_INTEGER;
          if (normUrl && (!likedNormalizedUrls.has(normUrl) || idx < likedNormalizedUrls.get(normUrl)!)) {
            likedNormalizedUrls.set(normUrl, idx);
          }
        }
      }
    }
  }
  if (Array.isArray(poems)) {
    for (const poem of poems) {
      const pTracks = [
        ...(Array.isArray(poem.soundcloudTracks) ? poem.soundcloudTracks : []),
        ...(poem.soundcloudTrack ? [poem.soundcloudTrack] : []),
      ];
      for (const track of pTracks) {
        if (likedSet.has(track.id)) {
          const normUrl = normalizeSoundCloudTrackUrl(track.soundcloudUrl);
          const idx = orderIndex.get(track.id) ?? Number.MAX_SAFE_INTEGER;
          if (normUrl && (!likedNormalizedUrls.has(normUrl) || idx < likedNormalizedUrls.get(normUrl)!)) {
            likedNormalizedUrls.set(normUrl, idx);
          }
        }
      }
    }
  }

  const results: RadioTrack[] = [];
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  const orderByResolvedId = new Map<string, number>(orderIndex);

  for (const track of allTracks) {
    const normUrl = normalizeSoundCloudTrackUrl(track.soundcloudUrl);
    const matchesByUrl = normUrl ? likedNormalizedUrls.has(normUrl) : false;
    if (Boolean(track.isLiked) || likedSet.has(track.id) || matchesByUrl) {
      const normalizedTrack: RadioTrack = {
        ...track,
        isLiked: true,
        likesCount: Math.max(1, track.likesCount ?? 1),
      };
      results.push(normalizedTrack);
      seenIds.add(track.id);
      if (normUrl) seenUrls.add(normUrl);
      if (!orderByResolvedId.has(track.id) && normUrl && likedNormalizedUrls.has(normUrl)) {
        orderByResolvedId.set(track.id, likedNormalizedUrls.get(normUrl)!);
      }
    }
  }

  if (Array.isArray(weeklySelections)) {
    for (const sel of weeklySelections) {
      const selTracks = sel.tracks ?? [];
      for (let i = 0; i < selTracks.length; i++) {
        const track = selTracks[i];
        if (!likedSet.has(track.id)) continue;
        const normUrl = normalizeSoundCloudTrackUrl(track.soundcloudUrl);
        if (seenIds.has(track.id) || (normUrl && seenUrls.has(normUrl))) continue;
        seenIds.add(track.id);
        if (normUrl) seenUrls.add(normUrl);
        results.push({
          id: track.id,
          title: track.title,
          artist: track.artist,
          soundcloudUrl: track.soundcloudUrl,
          embedTargetUrl: track.embedTargetUrl || track.soundcloudUrl,
          artworkUrl: track.artworkUrl,
          order: i,
          addedAt: sel.createdAt || '',
          likesCount: 1,
          isLiked: true,
          sourceLabel: sel.periodLabel ? `Підбірка · ${sel.periodLabel}` : 'Підбірка',
        });
      }
    }
  }

  if (Array.isArray(poems)) {
    for (const poem of poems) {
      const pTracks = [
        ...(Array.isArray(poem.soundcloudTracks) ? poem.soundcloudTracks : []),
        ...(poem.soundcloudTrack ? [poem.soundcloudTrack] : []),
      ];
      for (let i = 0; i < pTracks.length; i++) {
        const track = pTracks[i];
        if (!likedSet.has(track.id)) continue;
        const normUrl = normalizeSoundCloudTrackUrl(track.soundcloudUrl);
        if (seenIds.has(track.id) || (normUrl && seenUrls.has(normUrl))) continue;
        seenIds.add(track.id);
        if (normUrl) seenUrls.add(normUrl);
        results.push({
          id: track.id,
          title: track.title,
          artist: track.artist,
          soundcloudUrl: track.soundcloudUrl,
          embedTargetUrl: track.embedTargetUrl || track.soundcloudUrl,
          artworkUrl: track.artworkUrl,
          order: i,
          addedAt: poem.createdAt || '',
          likesCount: 1,
          isLiked: true,
          sourceLabel: poem.title ? `Вірші · ${poem.title}` : 'Вірші',
        });
      }
    }
  }

  return results.sort((a, b) => {
    const idxA = orderByResolvedId.has(a.id)
      ? orderByResolvedId.get(a.id)!
      : Number.MAX_SAFE_INTEGER;
    const idxB = orderByResolvedId.has(b.id)
      ? orderByResolvedId.get(b.id)!
      : Number.MAX_SAFE_INTEGER;
    if (idxA !== idxB) return idxA - idxB;
    return parseTimestampMs(b.addedAt) - parseTimestampMs(a.addedAt);
  });
}
