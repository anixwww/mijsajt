import { useCallback, useEffect, useRef } from 'react';
import { useAuthStore } from '../store/useAuthStore.ts';
import { useCartStore } from '../store/useCartStore.ts';
import { useCatalogStore, writeCachedHomeShell } from '../store/useCatalogStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import type {
  CatalogMeResponse,
  CatalogResponse,
  HomePayload,
  SectionId,
} from '../types.ts';
import {
  collectCatalogMediaUrls,
  readOfflineCatalog,
  readOfflineSeenSections,
  saveOfflineCatalog,
  warmOfflineMediaCache,
} from '../utils/offlineCache.ts';
import {
  mergeServerSeenSectionItems,
  readStoredSeenSectionItems,
  restoreSeenSectionItemsFromBackup,
  syncNewSectionCounts,
} from '../utils/newItemsTracker.ts';
import {
  loadBlogSection,
  loadPoetrySection,
  loadProseSection,
  loadStoreSection,
} from '../components/ConnectedSections.tsx';

interface UseCatalogSyncOptions {
  initialSection: SectionId;
  getGuestToken: (forceRefresh?: boolean) => Promise<string | null>;
}

export function useCatalogSync({ initialSection, getGuestToken }: UseCatalogSyncOptions) {
  const homeShell = useCatalogStore((s) => s.homeShell);
  const catalog = useCatalogStore((s) => s.catalog);
  const setHomeShell = useCatalogStore((s) => s.setHomeShell);
  const setCatalog = useCatalogStore((s) => s.setCatalog);
  const setCatalogMe = useCatalogStore((s) => s.setCatalogMe);
  const setLoading = useCatalogStore((s) => s.setLoading);
  const setLoadError = useCatalogStore((s) => s.setLoadError);
  const setUniqueVisitors = useCatalogStore((s) => s.setUniqueVisitors);
  const setTodayUniqueVisitors = useCatalogStore((s) => s.setTodayUniqueVisitors);
  const guestUid = useAuthStore((s) => s.guestUser?.uid ?? null);

  const catalogPromiseRef = useRef<Promise<void> | null>(null);
  const catalogMePromiseRef = useRef<Promise<void> | null>(null);
  const catalogMutationVersionRef = useRef(0);
  const lastFetchedMutationVersionRef = useRef(0);
  const lastCatalogFetchAtRef = useRef(0);
  const lastMediaWarmAtRef = useRef(0);
  const homeShellRef = useRef<HomePayload | null>(homeShell);
  homeShellRef.current = homeShell;

  const markCatalogMutated = useCallback(() => {
    catalogMutationVersionRef.current += 1;
  }, []);

  const scheduleMediaWarmup = useCallback((data: CatalogResponse) => {
    if (!useAuthStore.getState().guestUser?.uid) return;
    const now = Date.now();
    if (now - lastMediaWarmAtRef.current < 5 * 60_000) return;
    lastMediaWarmAtRef.current = now;
    const urls = collectCatalogMediaUrls(data);
    if (urls.length === 0) return;
    const runWarm = () => {
      if (document.visibilityState === 'visible') {
        void warmOfflineMediaCache(urls);
      }
    };
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(runWarm, { timeout: 3000 });
    } else {
      globalThis.setTimeout(runWarm, 2000);
    }
  }, []);

  const fetchCatalog = useCallback(async (forceFresh?: unknown) => {
    if (catalogPromiseRef.current) {
      return catalogPromiseRef.current;
    }
    const task = (async () => {
      try {
        const startMutationVersion = catalogMutationVersionRef.current;
        const shouldBypassCache =
          forceFresh === true || startMutationVersion > lastFetchedMutationVersionRef.current;
        const response = await fetch('/api/catalog', {
          cache: shouldBypassCache ? 'no-cache' : 'default',
        });
        if (!response.ok) {
          throw new Error('Помилка завантаження даних');
        }
        const data: CatalogResponse = await response.json();
        lastFetchedMutationVersionRef.current = startMutationVersion;
        lastCatalogFetchAtRef.current = Date.now();
        const mutatedDuringFetch = catalogMutationVersionRef.current !== startMutationVersion;
        setCatalog((prev) => {
          if (mutatedDuringFetch && prev) {
            return {
              ...data,
              poems: prev.poems,
              prose: prev.prose,
              blog: prev.blog,
              products: prev.products,
              recentFeedback: prev.recentFeedback,
            };
          }
          return data;
        });
        setHomeShell(data);
        writeCachedHomeShell(data);
        if (useAuthStore.getState().guestUser?.uid) {
          void saveOfflineCatalog(data);
          scheduleMediaWarmup(data);
        }
        if (!useCatalogStore.getState().hasLiveVisitorCounts) {
          if (typeof data.uniqueVisitors === 'number') {
            setUniqueVisitors(data.uniqueVisitors);
          }
          if (typeof data.todayUniqueVisitors === 'number') {
            setTodayUniqueVisitors(data.todayUniqueVisitors);
          }
        }

        // Update quantitative new-item indicators per section before updating legacy notification key
        try {
          const uiState = useUiStore.getState();
          const nextCounts = syncNewSectionCounts(data, uiState.activeSection);
          uiState.setNewSectionCounts(nextCounts);
        } catch {
          // Ignore storage errors
        }

        // Check for newly published works & notify subscribed readers
        try {
          const allItems: Array<{
            key: string;
            section: 'poetry' | 'prose' | 'blog' | 'store';
            itemId: string;
            kindLabel: string;
            title: string;
          }> = [
            ...(data.poems || []).map((p) => ({
              key: `poem:${p.id}`,
              section: 'poetry' as const,
              itemId: p.id,
              kindLabel: 'Новий вірш',
              title: p.title,
            })),
            ...(data.prose || []).map((w) => ({
              key: `prose:${w.id}`,
              section: 'prose' as const,
              itemId: w.id,
              kindLabel: 'Нова проза',
              title: w.title,
            })),
            ...(data.blog || []).map((b) => ({
              key: `blog:${b.id}`,
              section: 'blog' as const,
              itemId: b.id,
              kindLabel: 'Новий допис',
              title: b.title,
            })),
            ...(data.products || []).map((prod) => ({
              key: `store:${prod.id}`,
              section: 'store' as const,
              itemId: prod.id,
              kindLabel: 'Новинка крамниці',
              title: prod.title,
            })),
          ];

          const SEEN_KEY = 'dankiv_seen_catalog_ids';
          const rawSeen = localStorage.getItem(SEEN_KEY);
          const allKeys = allItems.map((entry) => entry.key);
          if (!rawSeen) {
            localStorage.setItem(SEEN_KEY, JSON.stringify(allKeys));
          } else {
            const parsedSeen = JSON.parse(rawSeen) as unknown;
            const seenSet = new Set(Array.isArray(parsedSeen) ? parsedSeen.map(String) : []);
            const firstNew = allItems.find((entry) => !seenSet.has(entry.key));
            localStorage.setItem(SEEN_KEY, JSON.stringify(allKeys));

            if (firstNew) {
              const isInIframeNow = window.self !== window.top;
              const storedPref = localStorage.getItem('dankiv_notifications_enabled');
              const sysGranted =
                !isInIframeNow &&
                'Notification' in window &&
                Notification.permission === 'granted';
              const notificationsActive =
                storedPref === 'true' || (sysGranted && storedPref !== 'false');

              if (notificationsActive) {
                if (sysGranted) {
                  const notifTitle = `${firstNew.kindLabel}: «${firstNew.title}»`;
                  const notifOptions: NotificationOptions = {
                    body: 'Натисніть, щоб відкрити публікацію.',
                    icon: '/pwa-192x192.png',
                    badge: '/pwa-192x192.png',
                    data: { url: `/#${firstNew.section}/${encodeURIComponent(firstNew.itemId)}` },
                  };
                  if ('serviceWorker' in navigator) {
                    void navigator.serviceWorker
                      .getRegistration('/')
                      .then((reg) => {
                        if (reg && typeof reg.showNotification === 'function') {
                          return reg.showNotification(notifTitle, notifOptions);
                        }
                        new Notification(notifTitle, notifOptions);
                        return undefined;
                      })
                      .catch(() => {
                        try {
                          new Notification(notifTitle, notifOptions);
                        } catch {
                          // Ignore system notification fallback errors
                        }
                      });
                  } else {
                    try {
                      new Notification(notifTitle, notifOptions);
                    } catch {
                      // Ignore system notification fallback errors
                    }
                  }
                }
              }
            }
          }
        } catch {
          // Ignore storage/notification parsing errors
        }

        setLoadError(null);
      } catch {
        const cachedCatalog = await readOfflineCatalog();
        if (cachedCatalog) {
          setCatalog((prev) => prev ?? cachedCatalog);
          setHomeShell((prev) => prev ?? cachedCatalog);
          if (!useCatalogStore.getState().hasLiveVisitorCounts) {
            if (typeof cachedCatalog.uniqueVisitors === 'number') {
              setUniqueVisitors((prev) => (prev > 0 ? prev : cachedCatalog.uniqueVisitors!));
            }
            if (typeof cachedCatalog.todayUniqueVisitors === 'number') {
              setTodayUniqueVisitors((prev) =>
                prev > 0 ? prev : cachedCatalog.todayUniqueVisitors!
              );
            }
          }
          setLoadError(null);
        } else {
          setLoadError((prev) =>
            prev ||
            (!homeShellRef.current
              ? 'Не вдалося завантажити матеріали сайту. Оновіть сторінку.'
              : null)
          );
        }
      } finally {
        setLoading(false);
        catalogPromiseRef.current = null;
      }
    })();
    catalogPromiseRef.current = task;
    return task;
  }, [
    scheduleMediaWarmup,
    setCatalog,
    setHomeShell,
    setLoadError,
    setLoading,
    setTodayUniqueVisitors,
    setUniqueVisitors,
  ]);

  const fetchCatalogMe = useCallback(async () => {
    if (catalogMePromiseRef.current) {
      return catalogMePromiseRef.current;
    }
    const task = (async () => {
      try {
        const token = await getGuestToken().catch(() => null);
        const response = await fetch('/api/catalog/me', {
          credentials: 'include',
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (!response.ok) return;
        const data = (await response.json()) as CatalogMeResponse;
        setCatalogMe(data);
        if (Array.isArray(data.purchasedAccess) && data.purchasedAccess.length > 0) {
          useCartStore.getState().mergeUnlocked(data.purchasedAccess);
        }
        try {
          const uiState = useUiStore.getState();
          const currentCatalog = useCatalogStore.getState().catalog;
          if (data.seenSectionItems) {
            const mergedCounts = mergeServerSeenSectionItems(
              currentCatalog,
              uiState.activeSection,
              data.seenSectionItems
            );
            if (currentCatalog) {
              uiState.setNewSectionCounts(mergedCounts);
            }
          }
          const localSeen = readStoredSeenSectionItems();
          if (localSeen && token) {
            const serverSeen = data.seenSectionItems || {};
            const hasLocalAdditions = (['poetry', 'prose', 'blog', 'store'] as const).some((sec) => {
              const serverSet = new Set(Array.isArray(serverSeen[sec]) ? serverSeen[sec] : []);
              return localSeen[sec].some((id) => !serverSet.has(id));
            });
            if (hasLocalAdditions) {
              void fetch('/api/guest/seen-sections', {
                method: 'POST',
                credentials: 'include',
                headers: {
                  'Content-Type': 'application/json',
                  'X-Requested-With': 'XMLHttpRequest',
                  Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ seen: localSeen }),
              }).catch(() => {});
            }
          }
        } catch {
          // Ignore seen-sections sync errors
        }
      } catch {
        // Ignore transient personal overlay fetch errors
      } finally {
        catalogMePromiseRef.current = null;
      }
    })();
    catalogMePromiseRef.current = task;
    return task;
  }, [fetchCatalog, getGuestToken, setCatalogMe]);

  useEffect(() => {
    if (!guestUid) return;
    let active = true;
    void Promise.all([readOfflineCatalog(), readOfflineSeenSections()]).then(
      ([cached, seenBackup]) => {
        if (!active) return;
        if (seenBackup) {
          const restoredCounts = restoreSeenSectionItemsFromBackup(
            seenBackup,
            cached ?? useCatalogStore.getState().catalog,
            useUiStore.getState().activeSection
          );
          if (restoredCounts) {
            useUiStore.getState().setNewSectionCounts(restoredCounts);
          }
        }
        if (!cached) return;
        setCatalog((prev) => prev ?? cached);
        setHomeShell((prev) => prev ?? cached);
        if (!useCatalogStore.getState().hasLiveVisitorCounts) {
          if (typeof cached.uniqueVisitors === 'number') {
            setUniqueVisitors((prev) => (prev > 0 ? prev : cached.uniqueVisitors!));
          }
          if (typeof cached.todayUniqueVisitors === 'number') {
            setTodayUniqueVisitors((prev) => (prev > 0 ? prev : cached.todayUniqueVisitors!));
          }
        }
        setLoading(false);
        setLoadError(null);
      }
    );
    return () => {
      active = false;
    };
  }, [guestUid, setCatalog, setHomeShell, setLoadError, setLoading, setTodayUniqueVisitors, setUniqueVisitors]);

  useEffect(() => {
    if (!catalog || !guestUid) return;
    void saveOfflineCatalog(catalog);
  }, [catalog, guestUid]);

  useEffect(() => {
    if (!guestUid) return;
    const checkEnabled = () => {
      try {
        const stored = localStorage.getItem('dankiv_notifications_enabled');
        const isInIframeNow = window.self !== window.top;
        const sysGranted =
          !isInIframeNow && 'Notification' in window && Notification.permission === 'granted';
        return stored === 'true' || (sysGranted && stored !== 'false');
      } catch {
        return false;
      }
    };

    let intervalId: number | null = null;
    const syncPolling = () => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
      const intervalMs = checkEnabled() ? 90000 : 120000;
      intervalId = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void fetchCatalog();
        }
      }, intervalMs);
    };

    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      const elapsed = Date.now() - lastCatalogFetchAtRef.current;
      if (checkEnabled() || elapsed >= 45000) {
        void fetchCatalog();
      }
    };

    syncPolling();
    window.addEventListener('dankiv:notifications-changed', syncPolling);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
      window.removeEventListener('dankiv:notifications-changed', syncPolling);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [fetchCatalog, guestUid]);

  const prevGuestUidRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevGuestUidRef.current === guestUid) return;
    prevGuestUidRef.current = guestUid;
    if (!guestUid) {
      catalogMePromiseRef.current = null;
      setCatalogMe(null);
      return;
    }
    catalogMePromiseRef.current = null;
    void fetchCatalogMe();
    if (!useCatalogStore.getState().catalog) {
      void fetchCatalog();
    }
  }, [guestUid, fetchCatalog, fetchCatalogMe, setCatalogMe]);

  useEffect(() => {
    if (!guestUid) return;
    if (initialSection === 'home') {
      let cancelled = false;
      let idleHandle: number | null = null;
      let fallbackTimer: ReturnType<typeof globalThis.setTimeout> | null = null;

      const scheduleSectionsIdle = () => {
        if (cancelled) return;
        const warmSections = () => {
          if (cancelled || document.visibilityState !== 'visible') return;
          void Promise.allSettled([
            loadPoetrySection(),
            loadProseSection(),
            loadStoreSection(),
            loadBlogSection(),
          ]);
        };
        if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
          idleHandle = window.requestIdleCallback(warmSections, { timeout: 2600 });
        } else {
          fallbackTimer = globalThis.setTimeout(warmSections, 1800);
        }
      };

      // Fire /api/home and /api/catalog in parallel once authenticated
      void fetchCatalog().finally(() => {
        if (!cancelled) {
          scheduleSectionsIdle();
        }
      });

      if (!useCatalogStore.getState().homeShell) {
        fetch('/api/home', { cache: 'default' })
          .then((res) => (res.ok ? (res.json() as Promise<HomePayload>) : Promise.reject()))
          .then((data) => {
            if (cancelled) return;
            if (!useCatalogStore.getState().catalog) {
              setHomeShell(data);
              writeCachedHomeShell(data);
            }
            if (!useCatalogStore.getState().hasLiveVisitorCounts) {
              if (typeof data.uniqueVisitors === 'number') {
                setUniqueVisitors(data.uniqueVisitors);
              }
              if (typeof data.todayUniqueVisitors === 'number') {
                setTodayUniqueVisitors(data.todayUniqueVisitors);
              }
            }
            setLoadError(null);
            setLoading(false);
          })
          .catch(() => {
            // /api/catalog is already in flight in parallel
          });
      }

      return () => {
        cancelled = true;
        if (
          idleHandle !== null &&
          typeof window !== 'undefined' &&
          typeof window.cancelIdleCallback === 'function'
        ) {
          window.cancelIdleCallback(idleHandle);
        }
        if (fallbackTimer !== null) {
          globalThis.clearTimeout(fallbackTimer);
        }
      };
    }
    void fetchCatalog();
    return undefined;
  }, [
    fetchCatalog,
    guestUid,
    initialSection,
    setHomeShell,
    setLoadError,
    setLoading,
    setTodayUniqueVisitors,
    setUniqueVisitors,
  ]);

  return {
    fetchCatalog,
    fetchCatalogMe,
    markCatalogMutated,
  };
}
