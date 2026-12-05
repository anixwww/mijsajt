import {
  createGoogleAuthProviderSync,
  getCachedGoogleAuthBundle,
  getConfiguredAuthBridgeUrl,
  normalizeBridgeUrl,
  preloadGoogleAuthBundle,
  signInWithGoogleTokens,
  type GoogleAuthBundle,
} from '../firebase.ts';
import type { GuestUser } from '../types.ts';
import { readLocalUserLikedPoemIds, writeLocalUserLikedPoemIds } from './offlineCache.ts';

export const BRIDGE_SUCCESS_TYPE = 'dankiv-google-auth-bridge-success';
export const BRIDGE_ERROR_TYPE = 'dankiv-google-auth-bridge-error';

export type GoogleSignInOutcome =
  | {
      status: 'success';
      user: GuestUser;
      isAdmin: boolean;
      sessionToken?: string;
    }
  | {
      status: 'cancelled';
    }
  | {
      status: 'popup_blocked';
      message: string;
    }
  | {
      status: 'error';
      message: string;
    };

export interface GoogleSignInOptions {
  loginHint?: string;
  selectAccount?: boolean;
  preloadedBundle?: GoogleAuthBundle | null;
  onBundleLoaded?: (bundle: GoogleAuthBundle) => void;
  onBridgeCleanup?: (cleanup: () => void) => void;
}

export async function completeGoogleFirebaseSession(
  fbToken: string,
  userEmail?: string | null
): Promise<
  | { ok: true; user: GuestUser; isAdmin: boolean }
  | { ok: false; message: string }
> {
  const fallbackLikedPoemIds = readLocalUserLikedPoemIds(userEmail);
  const sessionRes = await fetch('/api/guest/google-session', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      Authorization: `Bearer ${fbToken}`,
    },
    body: JSON.stringify(
      fallbackLikedPoemIds.length > 0 ? { fallbackLikedPoemIds } : {}
    ),
  });
  const sessionData = (await sessionRes.json().catch(() => ({}))) as {
    user?: GuestUser;
    isAdmin?: boolean;
    error?: string;
  };

  if (!sessionRes.ok || !sessionData.user) {
    return {
      ok: false,
      message:
        sessionData.error ||
        `Не вдалося підтвердити Google-акаунт на сервері (код ${sessionRes.status}).`,
    };
  }

  const syncedUser = sessionData.user;
  writeLocalUserLikedPoemIds(syncedUser.email, syncedUser.likedPoemIds ?? []);
  return {
    ok: true,
    user: syncedUser,
    isAdmin: Boolean(sessionData.isAdmin),
  };
}

export function openGoogleAuthBridgeFlow(
  bridgeUrlRaw: string,
  authOptions?: { loginHint?: string; selectAccount?: boolean },
  onBridgeCleanup?: (cleanup: () => void) => void
): Promise<GoogleSignInOutcome> {
  const normalizedBridgeUrl = normalizeBridgeUrl(bridgeUrlRaw);
  if (!normalizedBridgeUrl) {
    return Promise.resolve({
      status: 'error',
      message: 'Вкажіть коректний HTTPS-адрес Auth Bridge сторінки.',
    });
  }

  const bridgeTarget = new URL(normalizedBridgeUrl);
  bridgeTarget.searchParams.set('origin', window.location.origin);
  const cleanHint = authOptions?.loginHint?.trim();
  if (cleanHint && !authOptions?.selectAccount) {
    bridgeTarget.searchParams.set('login_hint', cleanHint);
  } else {
    bridgeTarget.searchParams.set('prompt', 'select_account');
  }
  const expectedOrigin = bridgeTarget.origin;

  const popup = window.open(
    bridgeTarget.toString(),
    'dankiv-google-auth-bridge',
    'width=480,height=640,menubar=no,toolbar=no,location=no,status=no'
  );

  if (!popup) {
    return Promise.resolve({
      status: 'popup_blocked',
      message: 'Сталася помилка.',
    });
  }

  return new Promise<GoogleSignInOutcome>((resolve) => {
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(closedPoll);
    };

    const finish = (outcome: GoogleSignInOutcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const closedPoll = window.setInterval(() => {
      if (popup.closed && !settled) {
        finish({ status: 'cancelled' });
      }
    }, 350);

    const onMessage = async (event: MessageEvent) => {
      if (event.origin !== expectedOrigin || event.source !== popup) return;
      const data = event.data as
        | {
            type?: string;
            googleIdToken?: string | null;
            googleAccessToken?: string | null;
            code?: string;
            message?: string;
          }
        | undefined;
      if (!data?.type) return;

      if (data.type === BRIDGE_SUCCESS_TYPE) {
        settled = true;
        cleanup();
        try {
          popup.close();
        } catch {
          // Ignore popup close error
        }
        try {
          const userCred = await signInWithGoogleTokens(
            data.googleIdToken ?? null,
            data.googleAccessToken ?? null
          );
          const fbToken = await userCred.user.getIdToken();
          const sessionResult = await completeGoogleFirebaseSession(
            fbToken,
            userCred.user.email
          );
          if (!sessionResult.ok) {
            resolve({ status: 'error', message: sessionResult.message });
            return;
          }
          resolve({
            status: 'success',
            user: sessionResult.user,
            isAdmin: sessionResult.isAdmin,
            sessionToken: sessionResult.user.sessionToken,
          });
        } catch {
          resolve({ status: 'error', message: 'Сталася помилка.' });
        }
      } else if (data.type === BRIDGE_ERROR_TYPE) {
        if (data.code === 'auth/popup-closed-by-user') {
          finish({ status: 'cancelled' });
        } else if (data.code === 'auth/popup-blocked') {
          finish({ status: 'popup_blocked', message: 'Сталася помилка.' });
        } else {
          finish({ status: 'error', message: 'Сталася помилка.' });
        }
      }
    };

    onBridgeCleanup?.(() => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve({ status: 'cancelled' });
      }
    });
    window.addEventListener('message', onMessage);
  });
}

function classifyFirebasePopupError(err: unknown): GoogleSignInOutcome {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
      ? err.code
      : '';
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request'
  ) {
    return { status: 'cancelled' };
  }
  if (code === 'auth/popup-blocked') {
    return { status: 'popup_blocked', message: 'Сталася помилка.' };
  }
  return { status: 'error', message: 'Сталася помилка.' };
}

export function signInWithGoogleDirect(
  options?: GoogleSignInOptions
): Promise<GoogleSignInOutcome> {
  const resolvedOptions = options?.loginHint && !options?.selectAccount
    ? { loginHint: options.loginHint, selectAccount: false }
    : { selectAccount: true };

  const configuredBridge = getConfiguredAuthBridgeUrl();
  if (configuredBridge && typeof window !== 'undefined') {
    try {
      const bridgeOrigin = new URL(configuredBridge).origin;
      if (bridgeOrigin !== window.location.origin) {
        return openGoogleAuthBridgeFlow(
          configuredBridge,
          resolvedOptions,
          options?.onBridgeCleanup
        );
      }
    } catch {
      // Fall through to standard Firebase popup
    }
  }

  const preloaded = options?.preloadedBundle ?? getCachedGoogleAuthBundle();

  const runPopup = async (): Promise<GoogleSignInOutcome> => {
    try {
      let result;
      if (preloaded) {
        options?.onBundleLoaded?.(preloaded);
        const provider = createGoogleAuthProviderSync(
          preloaded.GoogleAuthProviderClass,
          resolvedOptions
        );
        result = await preloaded.signInWithPopup(
          preloaded.auth,
          provider,
          preloaded.browserPopupRedirectResolver
        );
      } else {
        const bundle = await preloadGoogleAuthBundle();
        options?.onBundleLoaded?.(bundle);
        const provider = createGoogleAuthProviderSync(
          bundle.GoogleAuthProviderClass,
          resolvedOptions
        );
        result = await bundle.signInWithPopup(
          bundle.auth,
          provider,
          bundle.browserPopupRedirectResolver
        );
      }

      const fbUser = result.user;
      const fbToken = await fbUser.getIdToken();
      const sessionResult = await completeGoogleFirebaseSession(fbToken, fbUser.email);
      if (!sessionResult.ok) {
        return { status: 'error', message: sessionResult.message };
      }
      return {
        status: 'success',
        user: sessionResult.user,
        isAdmin: sessionResult.isAdmin,
        sessionToken: sessionResult.user.sessionToken,
      };
    } catch (err) {
      return classifyFirebasePopupError(err);
    }
  };

  return runPopup();
}
