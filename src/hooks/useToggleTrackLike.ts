import { useCallback } from 'react';
import { useAuthStore } from '../store/useAuthStore.ts';
import { useCatalogStore } from '../store/useCatalogStore.ts';
import { useRadioStore } from '../store/useRadioStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import { trackClick } from '../utils/analytics.ts';
import { resolveClientGuestToken } from '../utils/guestToken.ts';
import { triggerLikeHapticFeedback } from '../utils/haptics.ts';
import { isTrackFavorite, resolveTrackFavoriteId } from '../utils/radioFavorites.ts';
import { useAllRadioTracks } from '../utils/radioSelectors.ts';

export interface LikeableTrackInput {
  id: string;
  title: string;
  artist?: string;
  soundcloudUrl?: string;
  likesCount?: number;
  isLiked?: boolean;
}

export function useToggleTrackLike(
  getGuestTokenOverride?: (forceRefresh?: boolean) => Promise<string | null>
) {
  const guestUser = useAuthStore((s) => s.guestUser);
  const setGuestUser = useAuthStore((s) => s.setGuestUser);
  const setAuthModalOpen = useUiStore((s) => s.setAuthModalOpen);
  const updateRadioTrackLikeInCatalog = useCatalogStore((s) => s.updateRadioTrackLikeInCatalog);
  const setFirestoreRadioTracks = useRadioStore((s) => s.setFirestoreRadioTracks);
  const likingTrackId = useRadioStore((s) => s.likingTrackId);
  const trackLikeAnim = useRadioStore((s) => s.trackLikeAnim);
  const setLikingTrackId = useRadioStore((s) => s.setLikingTrackId);
  const triggerTrackLikeAnim = useRadioStore((s) => s.triggerTrackLikeAnim);

  const allRadioTracks = useAllRadioTracks();

  const isTrackLiked = useCallback(
    (track: LikeableTrackInput | null | undefined): boolean => {
      if (!guestUser || !track) return false;
      return isTrackFavorite(track, guestUser.likedRadioTrackIds, allRadioTracks);
    },
    [allRadioTracks, guestUser]
  );

  const getTrackBloomState = useCallback(
    (track: LikeableTrackInput | null | undefined): { bloomKey: number; phase: 'idle' | 'like' | 'unlike' } => {
      if (!track || !trackLikeAnim) {
        return { bloomKey: 0, phase: 'idle' };
      }
      const canonicalId = resolveTrackFavoriteId(track, allRadioTracks);
      const matches =
        trackLikeAnim.trackId === track.id ||
        trackLikeAnim.trackId === canonicalId ||
        trackLikeAnim.aliasTrackId === track.id ||
        trackLikeAnim.aliasTrackId === canonicalId;
      if (!matches) {
        return { bloomKey: 0, phase: 'idle' };
      }
      return { bloomKey: trackLikeAnim.key, phase: trackLikeAnim.phase };
    },
    [allRadioTracks, trackLikeAnim]
  );

  const toggleTrackLike = useCallback(
    async (
      track: LikeableTrackInput | null | undefined,
      sourceTag = 'radio'
    ): Promise<'added' | 'removed' | null> => {
      if (!track) return null;
      const currentGuest = useAuthStore.getState().guestUser;
      if (!currentGuest) {
        triggerLikeHapticFeedback(false);
        setAuthModalOpen(true);
        return null;
      }

      const targetId = resolveTrackFavoriteId(track, allRadioTracks);
      const currentLikingId = useRadioStore.getState().likingTrackId;
      if (currentLikingId === targetId || currentLikingId === track.id) return null;

      trackClick(
        `like_${sourceTag}:${targetId}`,
        `Вподобайка треку: «${track.title}»`,
        'action'
      );

      const matchedRadio = allRadioTracks.find((rt) => rt.id === targetId);
      const prevLikedIds = Array.isArray(currentGuest.likedRadioTrackIds)
        ? currentGuest.likedRadioTrackIds
        : [];
      const prevLiked = isTrackFavorite(track, prevLikedIds, allRadioTracks);
      const nextLiked = !prevLiked;
      const prevCount = matchedRadio?.likesCount ?? track.likesCount ?? 0;

      const optimisticLikedIds = nextLiked
        ? Array.from(new Set([targetId, ...prevLikedIds]))
        : prevLikedIds.filter((id) => id !== targetId && id !== track.id);
      const optimisticCount = Math.max(0, prevCount + (nextLiked ? 1 : -1));

      // Instant haptic, visual dopamine bloom & optimistic UI state
      triggerLikeHapticFeedback(nextLiked);
      triggerTrackLikeAnim(
        targetId,
        nextLiked ? 'like' : 'unlike',
        track.id !== targetId ? track.id : undefined
      );

      const applyLikeState = (count: number, liked: boolean, likedIds: string[]) => {
        updateRadioTrackLikeInCatalog(targetId, count, liked);
        setFirestoreRadioTracks((prev) =>
          prev
            ? prev.map((t) => (t.id === targetId ? { ...t, likesCount: count, isLiked: liked } : t))
            : prev
        );
        setGuestUser((prev) => (prev ? { ...prev, likedRadioTrackIds: likedIds } : prev));
      };

      applyLikeState(optimisticCount, nextLiked, optimisticLikedIds);

      const rollback = () => {
        applyLikeState(prevCount, prevLiked, prevLikedIds);
      };

      const fetchToken = getGuestTokenOverride ?? resolveClientGuestToken;
      setLikingTrackId(targetId);
      try {
        let token = await fetchToken(false);
        if (token?.startsWith('guest_v1.')) {
          const refreshed = await fetchToken(true);
          if (refreshed) token = refreshed;
        }
        if (!token) {
          rollback();
          setAuthModalOpen(true);
          return null;
        }

        const postLike = (authToken: string) =>
          fetch(`/api/radio/tracks/${encodeURIComponent(targetId)}/like`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
          });

        let res = await postLike(token);
        if (res.status === 401) {
          const refreshedToken = await fetchToken(true);
          if (refreshedToken && refreshedToken !== token) {
            token = refreshedToken;
            res = await postLike(token);
          }
        }
        if (res.status === 401) {
          rollback();
          setAuthModalOpen(true);
          return null;
        }

        const data = (await res.json()) as {
          liked?: boolean;
          likedRadioTrackIds?: string[];
          likesCount?: number;
        };
        if (!res.ok) {
          rollback();
          return null;
        }

        const finalLiked = Boolean(data.liked);
        applyLikeState(
          typeof data.likesCount === 'number' ? data.likesCount : optimisticCount,
          finalLiked,
          Array.isArray(data.likedRadioTrackIds) ? data.likedRadioTrackIds : optimisticLikedIds
        );
        return finalLiked ? 'added' : 'removed';
      } catch {
        rollback();
        return null;
      } finally {
        setLikingTrackId(null);
      }
    },
    [
      allRadioTracks,
      getGuestTokenOverride,
      setAuthModalOpen,
      setFirestoreRadioTracks,
      setGuestUser,
      setLikingTrackId,
      triggerTrackLikeAnim,
      updateRadioTrackLikeInCatalog,
    ]
  );

  return {
    likingTrackId,
    isTrackLiked,
    getTrackBloomState,
    toggleTrackLike,
  };
}
