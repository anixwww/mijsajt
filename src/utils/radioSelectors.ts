import { useMemo } from 'react';
import { useAuthStore } from '../store/useAuthStore.ts';
import { useCatalogStore } from '../store/useCatalogStore.ts';
import {
  useRadioStore,
  type RadioListSort,
  type RadioPlaybackScope,
} from '../store/useRadioStore.ts';
import type { GuestUser, RadioTrack } from '../types.ts';
import { getSavedRadioTracks } from './radioFavorites.ts';

function getTrackAddedTimestamp(track: RadioTrack): number {
  if (!track.addedAt) return 0;
  const parsed = Date.parse(track.addedAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function sortUnifiedRadioTracks(
  tracks: RadioTrack[],
  sortMode: RadioListSort = 'newest'
): RadioTrack[] {
  return [...tracks].sort((a, b) => {
    if (sortMode === 'likes') {
      const likesDiff = Number(b.likesCount || 0) - Number(a.likesCount || 0);
      if (likesDiff !== 0) return likesDiff;
    }
    const timeDiff = getTrackAddedTimestamp(b) - getTrackAddedTimestamp(a);
    if (timeDiff !== 0) return timeDiff;
    const orderDiff = (b.order ?? 0) - (a.order ?? 0);
    if (orderDiff !== 0) return orderDiff;
    return a.id.localeCompare(b.id);
  });
}

export function buildAllRadioTracks(
  firestoreRadioTracks: RadioTrack[] | null,
  hasHydratedFirestoreRadio: boolean,
  serverTracks: RadioTrack[],
  guestUser: GuestUser | null
): RadioTrack[] {
  const byId = new Map<string, RadioTrack>();
  for (const track of serverTracks) {
    if (track?.id) byId.set(track.id, track);
  }
  if (Array.isArray(firestoreRadioTracks)) {
    for (const track of firestoreRadioTracks) {
      if (!track?.id) continue;
      const existing = byId.get(track.id);
      byId.set(track.id, {
        ...(existing || {}),
        ...track,
        likesCount:
          typeof track.likesCount === 'number'
            ? track.likesCount
            : (existing?.likesCount ?? 0),
        ...(typeof track.playsCount === 'number'
          ? { playsCount: track.playsCount }
          : typeof existing?.playsCount === 'number'
            ? { playsCount: existing.playsCount }
            : {}),
      });
    }
  }

  const baseTracks =
    byId.size > 0
      ? Array.from(byId.values())
      : firestoreRadioTracks !== null &&
        (firestoreRadioTracks.length > 0 || hasHydratedFirestoreRadio)
        ? firestoreRadioTracks
        : serverTracks;

  const serverById = new Map(serverTracks.map((t) => [t.id, t]));
  const likedSet = new Set(guestUser?.likedRadioTrackIds ?? []);

  return baseTracks.map((track) => {
    const serverTrack = serverById.get(track.id);
    const likesCount =
      typeof track.likesCount === 'number'
        ? track.likesCount
        : (serverTrack?.likesCount ?? 0);
    const playsCount =
      typeof serverTrack?.playsCount === 'number'
        ? serverTrack.playsCount
        : typeof track.playsCount === 'number'
          ? track.playsCount
          : undefined;
    const lastPlayedAt = serverTrack?.lastPlayedAt ?? track.lastPlayedAt;
    const isLiked = guestUser
      ? guestUser.likedRadioTrackIds !== undefined
        ? likedSet.has(track.id)
        : Boolean(track.isLiked ?? serverTrack?.isLiked)
      : false;
    return {
      ...track,
      likesCount,
      isLiked,
      ...(playsCount !== undefined ? { playsCount } : {}),
      ...(lastPlayedAt ? { lastPlayedAt } : {}),
    };
  });
}

export function resolveActiveRadioTrack(
  guestUser: GuestUser | null,
  radioPlaybackScope: RadioPlaybackScope,
  savedRadioTracks: RadioTrack[],
  radioTracks: RadioTrack[],
  allRadioTracks: RadioTrack[],
  radioCurrentTrackId: string | null
): RadioTrack | null {
  if (!guestUser) return null;
  const preferredList =
    radioPlaybackScope === 'saved' && savedRadioTracks.length > 0
      ? savedRadioTracks
      : radioTracks;
  if (radioCurrentTrackId) {
    const inPreferred = preferredList.find((t) => t.id === radioCurrentTrackId);
    if (inPreferred) return inPreferred;
    const inAll = allRadioTracks.find((t) => t.id === radioCurrentTrackId);
    if (inAll) return inAll;
  }
  return preferredList[0] ?? radioTracks[0] ?? null;
}

export function useAllRadioTracks(): RadioTrack[] {
  const firestoreRadioTracks = useRadioStore((s) => s.firestoreRadioTracks);
  const hasHydratedFirestoreRadio = useRadioStore((s) => s.hasHydratedFirestoreRadio);
  const serverTracks = useCatalogStore((s) => s.catalog?.radioTracks);
  const guestUser = useAuthStore((s) => s.guestUser);

  return useMemo(
    () =>
      buildAllRadioTracks(
        firestoreRadioTracks,
        hasHydratedFirestoreRadio,
        serverTracks ?? [],
        guestUser
      ),
    [firestoreRadioTracks, hasHydratedFirestoreRadio, serverTracks, guestUser]
  );
}

export function useRadioDerivedState() {
  const allRadioTracks = useAllRadioTracks();
  const guestUser = useAuthStore((s) => s.guestUser);
  const radioPlaybackScope = useRadioStore((s) => s.radioPlaybackScope);
  const radioListSort = useRadioStore((s) => s.radioListSort);
  const radioCurrentTrackId = useRadioStore((s) => s.radioCurrentTrackId);
  const firestoreWeeklyMusic = useRadioStore((s) => s.firestoreWeeklyMusic);
  const serverWeeklyMusic = useCatalogStore((s) => s.catalog?.weeklyMusicSelections);
  const catalogPoems = useCatalogStore((s) => s.catalog?.poems);

  const effectiveWeeklySelections = useMemo(() => {
    if (!firestoreWeeklyMusic) return serverWeeklyMusic;
    if (firestoreWeeklyMusic.length === 0 && serverWeeklyMusic && serverWeeklyMusic.length > 0) {
      return serverWeeklyMusic;
    }
    return firestoreWeeklyMusic;
  }, [firestoreWeeklyMusic, serverWeeklyMusic]);

  const unifiedTracks = useMemo(
    () => sortUnifiedRadioTracks(allRadioTracks, radioListSort),
    [allRadioTracks, radioListSort]
  );

  const savedRadioTracks = useMemo(
    () =>
      getSavedRadioTracks(
        allRadioTracks,
        guestUser?.likedRadioTrackIds,
        effectiveWeeklySelections,
        catalogPoems
      ),
    [allRadioTracks, guestUser?.likedRadioTrackIds, effectiveWeeklySelections, catalogPoems]
  );

  const activeRadioTrack = useMemo(
    () =>
      resolveActiveRadioTrack(
        guestUser,
        radioPlaybackScope,
        savedRadioTracks,
        unifiedTracks,
        allRadioTracks,
        radioCurrentTrackId
      ),
    [
      guestUser,
      radioPlaybackScope,
      savedRadioTracks,
      unifiedTracks,
      allRadioTracks,
      radioCurrentTrackId,
    ]
  );

  return {
    allRadioTracks,
    radioTracks: unifiedTracks,
    savedRadioTracks,
    activeRadioTrack,
  };
}
