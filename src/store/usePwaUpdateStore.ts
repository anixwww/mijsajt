import { registerSW } from 'virtual:pwa-register';
import { create } from 'zustand';

interface PwaUpdateState {
  updateAvailable: boolean;
  toastDismissed: boolean;
  isUpdating: boolean;
  dismissToast: () => void;
  markUpdateAvailable: () => void;
  forceUpdateApp: () => Promise<void>;
}

let updaterInitialized = false;
let activeListenersCount = 0;
let teardownFn: (() => void) | null = null;
let mainRegistration: ServiceWorkerRegistration | null = null;
let reloading = false;
let suppressControllerReload = false;

function raceTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) => {
      window.setTimeout(() => resolve(undefined), ms);
    }),
  ]);
}

function waitForWorkerInstalled(worker: ServiceWorker, timeoutMs: number): Promise<ServiceWorkerState> {
  if (
    worker.state === 'installed' ||
    worker.state === 'activating' ||
    worker.state === 'activated' ||
    worker.state === 'redundant'
  ) {
    return Promise.resolve(worker.state);
  }
  return new Promise<ServiceWorkerState>((resolve) => {
    const timer = window.setTimeout(() => {
      worker.removeEventListener('statechange', onStateChange);
      resolve(worker.state);
    }, timeoutMs);

    function onStateChange() {
      if (
        worker.state === 'installed' ||
        worker.state === 'activating' ||
        worker.state === 'activated' ||
        worker.state === 'redundant'
      ) {
        window.clearTimeout(timer);
        worker.removeEventListener('statechange', onStateChange);
        resolve(worker.state);
      }
    }

    worker.addEventListener('statechange', onStateChange);
  });
}

function waitForWorkerActivated(worker: ServiceWorker, timeoutMs: number): Promise<void> {
  if (worker.state === 'activated' || worker.state === 'redundant') {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = window.setTimeout(() => {
      worker.removeEventListener('statechange', onStateChange);
      resolve();
    }, timeoutMs);

    function onStateChange() {
      if (worker.state === 'activated' || worker.state === 'redundant') {
        window.clearTimeout(timer);
        worker.removeEventListener('statechange', onStateChange);
        resolve();
      }
    }

    worker.addEventListener('statechange', onStateChange);
  });
}

function attachRegistrationWatchers(
  registration: ServiceWorkerRegistration,
  onWaitingDetected: () => void
) {
  if (registration.waiting) {
    onWaitingDetected();
  }

  registration.addEventListener('updatefound', () => {
    const installing = registration.installing;
    if (!installing) return;
    installing.addEventListener('statechange', () => {
      if (
        installing.state === 'installed' &&
        typeof navigator !== 'undefined' &&
        navigator.serviceWorker?.controller
      ) {
        onWaitingDetected();
      }
    });
  });
}

export const usePwaUpdateStore = create<PwaUpdateState>((set, get) => ({
  updateAvailable: false,
  toastDismissed: false,
  isUpdating: false,

  dismissToast: () => set({ toastDismissed: true }),

  markUpdateAvailable: () => set({ updateAvailable: true, toastDismissed: false }),

  forceUpdateApp: async () => {
    if (get().isUpdating) return;
    set({ isUpdating: true });

    if (typeof window === 'undefined') {
      set({ isUpdating: false });
      return;
    }

    // Prevent an intermediate waiting SW's controllerchange from reloading the page
    // before we fetch and activate the absolute latest SW from the server.
    suppressControllerReload = true;

    const triggerReload = () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    };

    try {
      // 1. Clear stale Cache Storage entries first so any newly installing SW
      //    populates fresh precache entries and runtime SWR caches are purged.
      if ('caches' in window) {
        try {
          const cacheKeys = await raceTimeout(window.caches.keys(), 1000);
          if (cacheKeys && cacheKeys.length > 0) {
            await raceTimeout(
              Promise.all(cacheKeys.map((key) => window.caches.delete(key))),
              1500
            );
          }
        } catch {
          // Ignore cache clear failures
        }
      }

      // 2. Revalidate sw.js against origin before calling registration.update()
      try {
        await raceTimeout(
          fetch('/sw.js', { cache: 'reload', credentials: 'same-origin' }).catch(() => undefined),
          1500
        );
      } catch {
        // Ignore network probe failures
      }

      // 3. Force-fetch latest SW on all registrations, wait for any newly installing SW
      //    to finish installing (instead of promoting an older intermediate waiting SW),
      //    and activate the latest worker before reloading.
      if ('serviceWorker' in navigator) {
        try {
          const regs = await raceTimeout(navigator.serviceWorker.getRegistrations(), 1200);
          const registrations =
            regs && regs.length > 0 ? regs : mainRegistration ? [mainRegistration] : [];

          if (registrations.length > 0) {
            await raceTimeout(
              Promise.all(
                registrations.map(async (reg) => {
                  try {
                    await reg.update();
                  } catch {
                    // Ignore update errors when offline or unbundled dev SW
                  }

                  const newestInstalling = reg.installing;
                  if (newestInstalling) {
                    const state = await waitForWorkerInstalled(newestInstalling, 6000);
                    if (state === 'installed') {
                      newestInstalling.postMessage({ type: 'SKIP_WAITING' });
                    }
                    await waitForWorkerActivated(newestInstalling, 2500);
                  } else if (reg.waiting) {
                    reg.waiting.postMessage({ type: 'SKIP_WAITING' });
                    await waitForWorkerActivated(reg.waiting, 2500);
                  }
                })
              ),
              8500
            );
          }
        } catch {
          // Ignore SW update inspection failures
        }
      }

      // 4. Purge any non-precache runtime caches that might have been written mid-update
      if ('caches' in window) {
        try {
          const cacheKeys = await raceTimeout(window.caches.keys(), 1000);
          const runtimeKeys = (cacheKeys ?? []).filter((key) => !key.startsWith('workbox-precache'));
          if (runtimeKeys.length > 0) {
            await raceTimeout(
              Promise.all(runtimeKeys.map((key) => window.caches.delete(key))),
              1200
            );
          }
        } catch {
          // Ignore cache clear failures
        }
      }

      // 5. Bypass browser disk cache for index HTML shell before reloading
      try {
        const cleanUrl = window.location.href.split('#')[0] || '/';
        await raceTimeout(
          fetch(cleanUrl, { cache: 'reload', credentials: 'same-origin' }).catch(() => undefined),
          1500
        );
      } catch {
        // Ignore network reload probe failures
      }
    } finally {
      set({ updateAvailable: false });
      triggerReload();
    }
  },
}));

/**
 * Initializes the shared singleton PWA Service Worker updater.
 * Safe to mount from multiple components via reference counting.
 */
export function retainPwaUpdater(): () => void {
  activeListenersCount += 1;

  if (!updaterInitialized && typeof window !== 'undefined' && 'serviceWorker' in navigator) {
    updaterInitialized = true;
    const hadController = Boolean(navigator.serviceWorker.controller);

    const handleControllerChange = () => {
      if (!hadController || reloading || suppressControllerReload) return;
      reloading = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);

    const checkForUpdates = () => {
      if (navigator.onLine === false) return;
      if (mainRegistration) {
        void mainRegistration.update().catch(() => {});
      }
    };

    const markAvailable = () => {
      usePwaUpdateStore.getState().markUpdateAvailable();
    };

    registerSW({
      immediate: true,
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;
        mainRegistration = registration;
        attachRegistrationWatchers(registration, markAvailable);
        void registration.update().catch(() => {});
      },
      onNeedRefresh() {
        markAvailable();
      },
      onOfflineReady() {
        // App is ready for offline use
      },
    });

    // Also inspect any already-registered SW immediately on boot
    void navigator.serviceWorker
      .getRegistration('/')
      .then((reg) => {
        if (!reg) return;
        if (!mainRegistration) {
          mainRegistration = reg;
          attachRegistrationWatchers(reg, markAvailable);
        } else if (reg.waiting) {
          markAvailable();
        }
      })
      .catch(() => {});

    const interval = window.setInterval(checkForUpdates, 15 * 60 * 1000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkForUpdates();
      }
    };
    const handleFocus = () => {
      checkForUpdates();
    };
    const handleOnline = () => {
      checkForUpdates();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);

    teardownFn = () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      updaterInitialized = false;
      teardownFn = null;
    };
  }

  return () => {
    activeListenersCount = Math.max(0, activeListenersCount - 1);
    if (activeListenersCount === 0 && teardownFn) {
      teardownFn();
    }
  };
}
