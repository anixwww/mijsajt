import type { CatalogResponse, SectionId } from '../types.ts';
import { saveOfflineSeenSections } from './offlineCache.ts';

export type TrackedNewSection = 'poetry' | 'prose' | 'blog' | 'store';

export type NewSectionCounts = Record<TrackedNewSection, number>;

export type SeenSectionItemsMap = Record<TrackedNewSection, string[]>;

export const SEEN_SECTIONS_STORAGE_KEY = 'dankiv_seen_section_items_v1';
const LEGACY_SEEN_STORAGE_KEY = 'dankiv_seen_catalog_ids';
const MAX_STORED_SEEN_IDS_PER_SECTION = 2000;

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

function dedupeCappedIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of ids) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  if (result.length > MAX_STORED_SEEN_IDS_PER_SECTION) {
    return result.slice(result.length - MAX_STORED_SEEN_IDS_PER_SECTION);
  }
  return result;
}

export function normalizeSeenSectionMap(raw: unknown): SeenSectionItemsMap | null {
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
    poetry: Array.isArray(obj.poetry) ? dedupeCappedIds(obj.poetry.map(String)) : [],
    prose: Array.isArray(obj.prose) ? dedupeCappedIds(obj.prose.map(String)) : [],
    blog: Array.isArray(obj.blog) ? dedupeCappedIds(obj.blog.map(String)) : [],
    store: Array.isArray(obj.store) ? dedupeCappedIds(obj.store.map(String)) : [],
  };
}

function readLegacySeenMap(idsBySection: SeenSectionItemsMap): SeenSectionItemsMap | null {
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

    // If a section had no legacy prefix entries at all, avoid flooding a first-time user with old items
    for (const section of TRACKED_SECTIONS) {
      if (map[section].length === 0 && idsBySection[section].length > 0) {
        map[section] = [...idsBySection[section]];
      } else {
        map[section] = dedupeCappedIds(map[section]);
      }
    }
    return map;
  } catch {
    return null;
  }
}

export function readStoredSeenSectionItems(): SeenSectionItemsMap | null {
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(SEEN_SECTIONS_STORAGE_KEY);
      if (raw) {
        const parsed = normalizeSeenSectionMap(JSON.parse(raw));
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
  const normalized: SeenSectionItemsMap = {
    poetry: dedupeCappedIds(map.poetry),
    prose: dedupeCappedIds(map.prose),
    blog: dedupeCappedIds(map.blog),
    store: dedupeCappedIds(map.store),
  };
  memorySeenFallback = normalized;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(SEEN_SECTIONS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota errors
    }
    void saveOfflineSeenSections(normalized);
  }
}

function computeCountsAndPersist(
  catalog: CatalogResponse,
  activeSection: SectionId,
  baseSeenMap: SeenSectionItemsMap
): { counts: NewSectionCounts; nextMap: SeenSectionItemsMap; activeMarkedNew: boolean } {
  const idsBySection = getCatalogIdsBySection(catalog);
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
  let activeMarkedNew = false;

  for (const section of TRACKED_SECTIONS) {
    const currentIds = idsBySection[section];
    const existingSeen = dedupeCappedIds(baseSeenMap[section]);

    if (section === activeSection) {
      const existingSet = new Set(existingSeen);
      if (currentIds.some((id) => !existingSet.has(id))) {
        activeMarkedNew = true;
      }
      // Keep union of previously seen IDs and current IDs so transient empty/partial catalogs never erase history
      nextMap[section] = dedupeCappedIds([...existingSeen, ...currentIds]);
      counts[section] = 0;
      continue;
    }

    const seenSet = new Set(existingSeen);
    nextMap[section] = existingSeen;
    counts[section] = currentIds.reduce((acc, id) => (seenSet.has(id) ? acc : acc + 1), 0);
  }

  writeStoredSeenMap(nextMap);
  return { counts, nextMap, activeMarkedNew };
}

export function syncNewSectionCounts(
  catalog: CatalogResponse,
  activeSection: SectionId
): NewSectionCounts {
  const idsBySection = getCatalogIdsBySection(catalog);
  let seenMap = readStoredSeenSectionItems();

  if (!seenMap) {
    seenMap = readLegacySeenMap(idsBySection) ?? {
      poetry: [...idsBySection.poetry],
      prose: [...idsBySection.prose],
      blog: [...idsBySection.blog],
      store: [...idsBySection.store],
    };
  }

  return computeCountsAndPersist(catalog, activeSection, seenMap).counts;
}

export function markSectionItemsSeen(
  section: SectionId,
  catalog: CatalogResponse | null
): { counts: NewSectionCounts; map: SeenSectionItemsMap | null; changed: boolean } {
  if (!catalog) {
    return { counts: { ...EMPTY_NEW_SECTION_COUNTS }, map: readStoredSeenSectionItems(), changed: false };
  }
  const existing = readStoredSeenSectionItems();
  if (!existing) {
    const counts = syncNewSectionCounts(catalog, section);
    return { counts, map: readStoredSeenSectionItems(), changed: isTrackedNewSection(section) };
  }
  const result = computeCountsAndPersist(catalog, section, existing);
  return { counts: result.counts, map: result.nextMap, changed: result.activeMarkedNew };
}

export function mergeServerSeenSectionItems(
  catalog: CatalogResponse | null,
  activeSection: SectionId,
  serverSeen: Partial<Record<TrackedNewSection, string[]>> | null | undefined
): NewSectionCounts {
  const localSeen = readStoredSeenSectionItems();
  const normalizedServer = serverSeen ? normalizeSeenSectionMap(serverSeen) : null;

  if (!normalizedServer) {
    return catalog ? syncNewSectionCounts(catalog, activeSection) : { ...EMPTY_NEW_SECTION_COUNTS };
  }

  const merged: SeenSectionItemsMap = {
    poetry: dedupeCappedIds([
      ...(localSeen?.poetry ?? []),
      ...normalizedServer.poetry,
    ]),
    prose: dedupeCappedIds([
      ...(localSeen?.prose ?? []),
      ...normalizedServer.prose,
    ]),
    blog: dedupeCappedIds([
      ...(localSeen?.blog ?? []),
      ...normalizedServer.blog,
    ]),
    store: dedupeCappedIds([
      ...(localSeen?.store ?? []),
      ...normalizedServer.store,
    ]),
  };

  if (!catalog) {
    writeStoredSeenMap(merged);
    return { ...EMPTY_NEW_SECTION_COUNTS };
  }

  return computeCountsAndPersist(catalog, activeSection, merged).counts;
}

export function restoreSeenSectionItemsFromBackup(
  backup: unknown,
  catalog: CatalogResponse | null,
  activeSection: SectionId
): NewSectionCounts | null {
  const normalizedBackup = normalizeSeenSectionMap(backup);
  if (!normalizedBackup) return null;
  const existing = readStoredSeenSectionItems();
  if (existing) {
    return mergeServerSeenSectionItems(catalog, activeSection, normalizedBackup);
  }
  if (!catalog) {
    writeStoredSeenMap(normalizedBackup);
    return null;
  }
  return computeCountsAndPersist(catalog, activeSection, normalizedBackup).counts;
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
      cartIds: [...cleanCartIds],
      unlockedIds: [...cleanUnlockedIds],
    };
  }

  const mergedCart = Array.from(new Set([...seen.cartIds, ...cleanCartIds]));
  const mergedUnlocked = Array.from(new Set([...seen.unlockedIds, ...cleanUnlockedIds]));

  writeStoredStoreActivity({
    cartIds: mergedCart,
    unlockedIds: mergedUnlocked,
  });

  return 0;
}
