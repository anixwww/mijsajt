import type { CatalogResponse, SectionId } from '../types.ts';

export type TrackedNewSection = 'poetry' | 'prose' | 'blog' | 'store';

export type NewSectionCounts = Record<TrackedNewSection, number>;

type SeenSectionItemsMap = Record<TrackedNewSection, string[]>;

export const SEEN_SECTIONS_STORAGE_KEY = 'dankiv_seen_section_items_v1';
const LEGACY_SEEN_STORAGE_KEY = 'dankiv_seen_catalog_ids';

export const EMPTY_NEW_SECTION_COUNTS: NewSectionCounts = {
  poetry: 0,
  prose: 0,
  blog: 0,
  store: 0,
};

const TRACKED_SECTIONS: TrackedNewSection[] = ['poetry', 'prose', 'blog', 'store'];

let memorySeenFallback: SeenSectionItemsMap | null = null;

export function isTrackedNewSection(section: SectionId): section is TrackedNewSection {
  return section === 'poetry' || section === 'prose' || section === 'blog' || section === 'store';
}

function getCatalogIdsBySection(catalog: CatalogResponse): SeenSectionItemsMap {
  return {
    poetry: (catalog.poems || []).map((p) => p.id).filter(Boolean),
    prose: (catalog.prose || []).map((w) => w.id).filter(Boolean),
    blog: (catalog.blog || []).map((b) => b.id).filter(Boolean),
    store: (catalog.products || []).map((prod) => prod.id).filter(Boolean),
  };
}

function normalizeSeenMap(raw: unknown): SeenSectionItemsMap | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (
    !Array.isArray(obj.poetry) &&
    !Array.isArray(obj.prose) &&
    !Array.isArray(obj.blog) &&
    !Array.isArray(obj.store)
  ) {
    return null;
  }
  return {
    poetry: Array.isArray(obj.poetry) ? obj.poetry.map(String) : [],
    prose: Array.isArray(obj.prose) ? obj.prose.map(String) : [],
    blog: Array.isArray(obj.blog) ? obj.blog.map(String) : [],
    store: Array.isArray(obj.store) ? obj.store.map(String) : [],
  };
}

function readLegacySeenMap(): SeenSectionItemsMap | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LEGACY_SEEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return null;

    const map: SeenSectionItemsMap = {
      poetry: [],
      prose: [],
      blog: [],
      store: [],
    };
    for (const entry of parsed) {
      const key = String(entry);
      if (key.startsWith('poem:')) map.poetry.push(key.slice(5));
      else if (key.startsWith('prose:')) map.prose.push(key.slice(6));
      else if (key.startsWith('blog:')) map.blog.push(key.slice(5));
      else if (key.startsWith('store:')) map.store.push(key.slice(6));
    }
    return map;
  } catch {
    return null;
  }
}

function readStoredSeenMap(): SeenSectionItemsMap | null {
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(SEEN_SECTIONS_STORAGE_KEY);
      if (raw) {
        const parsed = normalizeSeenMap(JSON.parse(raw));
        if (parsed) {
          memorySeenFallback = parsed;
          return parsed;
        }
      }
    } catch {
      // Ignore storage read errors
    }
  }
  return memorySeenFallback;
}

function writeStoredSeenMap(map: SeenSectionItemsMap): void {
  memorySeenFallback = map;
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SEEN_SECTIONS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function syncNewSectionCounts(
  catalog: CatalogResponse,
  activeSection: SectionId
): NewSectionCounts {
  const idsBySection = getCatalogIdsBySection(catalog);
  let seenMap = readStoredSeenMap();

  if (!seenMap) {
    seenMap = readLegacySeenMap() ?? {
      poetry: [...idsBySection.poetry],
      prose: [...idsBySection.prose],
      blog: [...idsBySection.blog],
      store: [...idsBySection.store],
    };
  }

  const nextMap: SeenSectionItemsMap = {
    poetry: [],
    prose: [],
    blog: [],
    store: [],
  };

  const counts: NewSectionCounts = {
    poetry: 0,
    prose: 0,
    blog: 0,
    store: 0,
  };

  for (const section of TRACKED_SECTIONS) {
    const currentIds = idsBySection[section];
    if (section === activeSection) {
      nextMap[section] = [...currentIds];
      counts[section] = 0;
      continue;
    }

    const currentSet = new Set(currentIds);
    const prunedSeen = Array.from(new Set(seenMap[section].filter((id) => currentSet.has(id))));
    const seenSet = new Set(prunedSeen);
    nextMap[section] = prunedSeen;
    counts[section] = currentIds.reduce((acc, id) => (seenSet.has(id) ? acc : acc + 1), 0);
  }

  writeStoredSeenMap(nextMap);
  return counts;
}

export function computeNewSectionCountsFromStorage(catalog: CatalogResponse): NewSectionCounts {
  const seenMap = readStoredSeenMap();
  if (!seenMap) return EMPTY_NEW_SECTION_COUNTS;

  const idsBySection = getCatalogIdsBySection(catalog);
  const counts: NewSectionCounts = {
    poetry: 0,
    prose: 0,
    blog: 0,
    store: 0,
  };

  for (const section of TRACKED_SECTIONS) {
    const seenSet = new Set(seenMap[section]);
    counts[section] = idsBySection[section].reduce(
      (acc, id) => (seenSet.has(id) ? acc : acc + 1),
      0
    );
  }

  return counts;
}

export const SEEN_STORE_ACTIVITY_KEY = 'dankiv_seen_store_activity_v1';

interface SeenStoreActivity {
  cartIds: string[];
  unlockedIds: string[];
}

let memoryStoreSeenFallback: SeenStoreActivity | null = null;

function readStoredStoreActivity(): SeenStoreActivity | null {
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(SEEN_STORE_ACTIVITY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object') {
          const obj = parsed as Record<string, unknown>;
          const normalized: SeenStoreActivity = {
            cartIds: Array.isArray(obj.cartIds) ? obj.cartIds.map(String) : [],
            unlockedIds: Array.isArray(obj.unlockedIds) ? obj.unlockedIds.map(String) : [],
          };
          memoryStoreSeenFallback = normalized;
          return normalized;
        }
      }
    } catch {
      // Ignore storage read errors
    }
  }
  return memoryStoreSeenFallback;
}

function writeStoredStoreActivity(activity: SeenStoreActivity): void {
  memoryStoreSeenFallback = activity;
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SEEN_STORE_ACTIVITY_KEY, JSON.stringify(activity));
  } catch {
    // Ignore storage quota errors
  }
}

export function syncUnseenStoreActivity(
  cartIds: string[],
  unlockedIds: string[],
  isStoreViewed: boolean
): number {
  const cleanCartIds = Array.from(new Set(cartIds.filter(Boolean)));
  const cleanUnlockedIds = Array.from(new Set(unlockedIds.filter(Boolean)));

  if (isStoreViewed) {
    writeStoredStoreActivity({
      cartIds: cleanCartIds,
      unlockedIds: cleanUnlockedIds,
    });
    return 0;
  }

  let seen = readStoredStoreActivity();
  if (!seen) {
    seen = {
      cartIds: [],
      unlockedIds: [...cleanUnlockedIds],
    };
  }

  const currentCartSet = new Set(cleanCartIds);
  const currentUnlockedSet = new Set(cleanUnlockedIds);
  const prunedSeenCart = Array.from(new Set(seen.cartIds.filter((id) => currentCartSet.has(id))));
  const prunedSeenUnlocked = Array.from(
    new Set(seen.unlockedIds.filter((id) => currentUnlockedSet.has(id)))
  );

  writeStoredStoreActivity({
    cartIds: prunedSeenCart,
    unlockedIds: prunedSeenUnlocked,
  });

  const seenCartSet = new Set(prunedSeenCart);
  const seenUnlockedSet = new Set(prunedSeenUnlocked);
  const unseenCart = cleanCartIds.reduce((acc, id) => (seenCartSet.has(id) ? acc : acc + 1), 0);
  const unseenUnlocked = cleanUnlockedIds.reduce(
    (acc, id) => (seenUnlockedSet.has(id) ? acc : acc + 1),
    0
  );

  return unseenCart + unseenUnlocked;
}


