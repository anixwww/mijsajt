import type { FirebaseApp } from 'firebase/app';
import type { Auth, GoogleAuthProvider, User, UserCredential } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import type { Messaging } from 'firebase/messaging';
import firebaseConfig from '../firebase-applet-config.json';

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const DEFAULT_GOOGLE_AUTH_BRIDGE_URL = `https://${firebaseConfig.projectId}.web.app/google-auth-bridge.html`;
const AUTH_BRIDGE_STORAGE_KEY = 'dankiv_google_auth_bridge_url';

export function normalizeBridgeUrl(rawUrl: string | null | undefined): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const isLocalhost =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && !isLocalhost) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function getConfiguredAuthBridgeUrl(): string | null {
  const envUrl = normalizeBridgeUrl(
    import.meta.env.VITE_FIREBASE_AUTH_BRIDGE_URL as string | undefined
  );
  if (envUrl) return envUrl;
  if (typeof window === 'undefined') return null;
  try {
    return normalizeBridgeUrl(window.localStorage.getItem(AUTH_BRIDGE_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function saveCustomAuthBridgeUrl(rawUrl: string | null): string | null {
  if (typeof window === 'undefined') return null;
  const normalized = normalizeBridgeUrl(rawUrl);
  try {
    if (normalized) {
      window.localStorage.setItem(AUTH_BRIDGE_STORAGE_KEY, normalized);
    } else {
      window.localStorage.removeItem(AUTH_BRIDGE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
  return normalized;
}

let appPromise: Promise<FirebaseApp> | null = null;
let authPromise: Promise<Auth> | null = null;
let firestorePromise: Promise<Firestore> | null = null;
let providerPromise: Promise<GoogleAuthProvider> | null = null;
let messagingPromise: Promise<Messaging | null> | null = null;
let cachedAuthInstance: Auth | null = null;
let connectionTestStarted = false;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const user = cachedAuthInstance?.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid,
      email: user?.email,
      emailVerified: user?.emailVerified,
      isAnonymous: user?.isAnonymous,
      tenantId: user?.tenantId,
      providerInfo:
        user?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let appCheckInitialized = false;
let appCheckPromise: Promise<void> | null = null;

function getAppCheckSiteKey(): string | undefined {
  return (
    (import.meta.env.VITE_FIREBASE_APP_CHECK_SITE_KEY as string | undefined)?.trim() ||
    firebaseConfig.recaptchaSiteKey?.trim() ||
    undefined
  );
}

export function initFirebaseAppCheck(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const siteKey = getAppCheckSiteKey();
  if (!siteKey) return Promise.resolve();
  if (appCheckPromise) return appCheckPromise;

  appCheckPromise = (async () => {
    if (appCheckInitialized) return;
    appCheckInitialized = true;
    try {
      if (import.meta.env.DEV) {
        const debugToken = (
          import.meta.env.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN as string | undefined
        )?.trim();
        if (debugToken) {
          (
            self as typeof self & {
              FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean | string;
            }
          ).FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken === 'true' ? true : debugToken;
        }
      }

      const providerMode = (
        (import.meta.env.VITE_FIREBASE_APP_CHECK_PROVIDER as string | undefined)?.trim() || 'v3'
      ).toLowerCase();

      const [app, appCheckModule] = await Promise.all([
        getFirebaseApp(),
        import('firebase/app-check'),
      ]);
      const provider =
        providerMode === 'enterprise'
          ? new appCheckModule.ReCaptchaEnterpriseProvider(siteKey)
          : new appCheckModule.ReCaptchaV3Provider(siteKey);

      appCheckModule.initializeAppCheck(app, {
        provider,
        isTokenAutoRefreshEnabled: true,
      });
    } catch {
      // App Check optional fallback
    }
  })();

  return appCheckPromise;
}

export function getFirebaseApp(): Promise<FirebaseApp> {
  if (!appPromise) {
    appPromise = import('firebase/app')
      .then(({ getApps, initializeApp }) => {
        const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
        return app;
      })
      .catch((err) => {
        appPromise = null;
        throw err;
      });
  }
  return appPromise;
}

export async function testConnection(): Promise<void> {
  if (typeof window === 'undefined' || connectionTestStarted) return;
  connectionTestStarted = true;
  try {
    const [db, { doc, getDocFromServer }] = await Promise.all([
      getFirestoreDb(),
      import('firebase/firestore'),
    ]);
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export function getFirestoreDb(): Promise<Firestore> {
  if (!firestorePromise) {
    firestorePromise = Promise.all([
      getFirebaseApp(),
      initFirebaseAppCheck(),
      import('firebase/firestore'),
    ])
      .then(([app, _appCheck, { getFirestore }]) => {
        const databaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
        const db =
          databaseId && databaseId !== '(default)' ? getFirestore(app, databaseId) : getFirestore(app);
        void testConnection();
        return db;
      })
      .catch((err) => {
        firestorePromise = null;
        throw err;
      });
  }
  return firestorePromise;
}

export function getFirebaseAuth(): Promise<Auth> {
  if (!authPromise) {
    authPromise = Promise.all([
      getFirebaseApp(),
      initFirebaseAppCheck(),
      import('firebase/auth'),
    ])
      .then(
        ([
          app,
          _appCheck,
          {
            browserLocalPersistence,
            browserPopupRedirectResolver,
            browserSessionPersistence,
            getAuth,
            indexedDBLocalPersistence,
            initializeAuth,
            inMemoryPersistence,
          },
        ]) => {
          let instance: Auth;
          try {
            instance = initializeAuth(app, {
              popupRedirectResolver: browserPopupRedirectResolver,
              persistence: [
                indexedDBLocalPersistence,
                browserLocalPersistence,
                browserSessionPersistence,
                inMemoryPersistence,
              ],
            });
          } catch {
            instance = getAuth(app);
          }
          cachedAuthInstance = instance;
          void instance.authStateReady().catch(() => {
            // Ignore transient IndexedDB AbortError during iframe reload or storage teardown
          });
          return instance;
        }
      )
      .catch((err) => {
        authPromise = null;
        throw err;
      });
  }
  return authPromise;
}

export function getCachedAuthUser(): User | null {
  return cachedAuthInstance?.currentUser ?? null;
}

export function getGoogleAuthProvider(): Promise<GoogleAuthProvider> {
  if (!providerPromise) {
    providerPromise = import('firebase/auth')
      .then(({ GoogleAuthProvider }) => {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        return provider;
      })
      .catch((err) => {
        providerPromise = null;
        throw err;
      });
  }
  return providerPromise;
}

export interface GoogleAuthBundle {
  auth: Auth;
  googleProvider: GoogleAuthProvider;
  GoogleAuthProviderClass: typeof import('firebase/auth').GoogleAuthProvider;
  signInWithPopup: typeof import('firebase/auth').signInWithPopup;
  signInWithRedirect: typeof import('firebase/auth').signInWithRedirect;
  getRedirectResult: typeof import('firebase/auth').getRedirectResult;
  browserPopupRedirectResolver: typeof import('firebase/auth').browserPopupRedirectResolver;
}

let cachedGoogleAuthBundle: GoogleAuthBundle | null = null;
let googleAuthBundlePromise: Promise<GoogleAuthBundle> | null = null;

export function getCachedGoogleAuthBundle(): GoogleAuthBundle | null {
  return cachedGoogleAuthBundle;
}

export function createGoogleAuthProviderSync(
  GoogleAuthProviderClass: typeof import('firebase/auth').GoogleAuthProvider,
  options?: { loginHint?: string | null; selectAccount?: boolean }
): GoogleAuthProvider {
  const provider = new GoogleAuthProviderClass();
  const cleanHint = options?.loginHint?.trim();
  if (cleanHint && !options?.selectAccount) {
    provider.setCustomParameters({ login_hint: cleanHint });
  } else {
    provider.setCustomParameters({ prompt: 'select_account' });
  }
  return provider;
}

export function preloadGoogleAuthBundle(): Promise<GoogleAuthBundle> {
  if (cachedGoogleAuthBundle) {
    return Promise.resolve(cachedGoogleAuthBundle);
  }
  if (!googleAuthBundlePromise) {
    googleAuthBundlePromise = Promise.all([
      getFirebaseAuth(),
      getGoogleAuthProvider(),
      import('firebase/auth'),
    ])
      .then(([auth, googleProvider, authModule]) => {
        const bundle: GoogleAuthBundle = {
          auth,
          googleProvider,
          GoogleAuthProviderClass: authModule.GoogleAuthProvider,
          signInWithPopup: authModule.signInWithPopup,
          signInWithRedirect: authModule.signInWithRedirect,
          getRedirectResult: authModule.getRedirectResult,
          browserPopupRedirectResolver: authModule.browserPopupRedirectResolver,
        };
        cachedGoogleAuthBundle = bundle;
        return bundle;
      })
      .catch((err) => {
        googleAuthBundlePromise = null;
        throw err;
      });
  }
  return googleAuthBundlePromise;
}

export async function signInWithGoogleTokens(
  googleIdToken: string | null,
  googleAccessToken?: string | null
): Promise<UserCredential> {
  if (!googleIdToken && !googleAccessToken) {
    throw new Error('Missing Google OAuth credentials');
  }
  const [auth, { GoogleAuthProvider, signInWithCredential }] = await Promise.all([
    getFirebaseAuth(),
    import('firebase/auth'),
  ]);
  const credential = GoogleAuthProvider.credential(
    googleIdToken || null,
    googleAccessToken || null
  );
  return signInWithCredential(auth, credential);
}

export function getMessagingInstance(): Promise<Messaging | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (!messagingPromise) {
    messagingPromise = Promise.all([
      getFirebaseApp(),
      initFirebaseAppCheck(),
      import('firebase/messaging'),
    ])
      .then(async ([app, _appCheck, { getMessaging, isSupported }]) => {
        const supported = await isSupported();
        return supported ? getMessaging(app) : null;
      })
      .catch(() => null);
  }
  return messagingPromise;
}
