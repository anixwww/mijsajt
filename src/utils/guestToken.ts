import { getCachedAuthUser, getFirebaseAuth } from '../firebase.ts';
import { useAuthStore } from '../store/useAuthStore.ts';

export async function resolveClientGuestToken(forceRefresh = false): Promise<string | null> {
  try {
    const cachedUser = getCachedAuthUser();
    if (cachedUser) {
      try {
        return await cachedUser.getIdToken(forceRefresh);
      } catch {
        return forceRefresh ? null : await cachedUser.getIdToken(true);
      }
    }
    const auth = await getFirebaseAuth();
    await auth.authStateReady().catch(() => {});
    if (auth.currentUser) {
      try {
        return await auth.currentUser.getIdToken(forceRefresh);
      } catch {
        return forceRefresh ? null : await auth.currentUser.getIdToken(true);
      }
    }
  } catch {
    // Fallback to guest session token below
  }
  return useAuthStore.getState().guestSessionToken;
}
