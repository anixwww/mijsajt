import {
  createElement,
  lazy,
  type ComponentProps,
  type ComponentType,
  type LazyExoticComponent,
} from 'react';

const CHUNK_RELOAD_STORAGE_KEY = 'dankiv_chunk_reload_ts';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;
const LAZY_SECTION_CACHE_NAME = 'lazy-section-assets';

function isChunkLoadError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  const lower = msg.toLowerCase();
  return (
    lower.includes('chunkloaderror') ||
    lower.includes('failed to fetch dynamically imported module') ||
    lower.includes('importing a module script failed') ||
    lower.includes('error loading dynamically imported module') ||
    lower.includes('unable to preload css') ||
    lower.includes('expected a javascript-or-wasm module script')
  );
}

function canAttemptChunkReload(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  try {
    const raw = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    const prevTs = raw ? Number(raw) : 0;
    if (Number.isFinite(prevTs) && Date.now() - prevTs < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

async function clearStaleLazyChunkCaches(): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    await window.caches.delete(LAZY_SECTION_CACHE_NAME);
  } catch {
    // Ignore CacheStorage errors
  }
}

export async function retryDynamicImport<T>(loader: () => Promise<T>): Promise<T> {
  try {
    return await loader();
  } catch (firstErr) {
    if (!isChunkLoadError(firstErr)) {
      throw firstErr;
    }

    await new Promise<void>((resolve) => {
      if (typeof window === 'undefined') {
        resolve();
        return;
      }
      window.setTimeout(resolve, 250);
    });

    try {
      return await loader();
    } catch (secondErr) {
      if (isChunkLoadError(secondErr) && canAttemptChunkReload()) {
        await clearStaleLazyChunkCaches();
        window.location.reload();
        return new Promise<T>(() => {});
      }
      throw secondErr;
    }
  }
}

export function lazyWithRetry<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>
): ComponentType<ComponentProps<T>> {
  let ResolvedComponent: T | null = null;
  let activeLazy: LazyExoticComponent<T> | null = null;

  return function RetryableLazyComponent(props: ComponentProps<T>) {
    if (ResolvedComponent) {
      return createElement(ResolvedComponent, props);
    }
    if (!activeLazy) {
      activeLazy = lazy(() =>
        retryDynamicImport(loader)
          .then((mod) => {
            ResolvedComponent = mod.default;
            return mod;
          })
          .catch((err) => {
            // Reset so clicking ErrorBoundary "Спробувати знову" starts a fresh import attempt
            activeLazy = null;
            throw err;
          })
      );
    }
    return createElement(activeLazy, props);
  };
}
