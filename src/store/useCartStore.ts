import { create } from 'zustand';
import type { PurchasedAccess, UnlockedAccessType } from '../types.ts';
import { sanitizePurchasedAccessForDevice } from '../utils/paymentCrypto.ts';

export const CART_STORAGE_KEY = 'dankiv_cart_ids_v1';
export const UNLOCKED_STORAGE_KEY = 'dankiv_unlocked_access_v1';

const VALID_ACCESS_TYPES = new Set<UnlockedAccessType>([
  'ebook',
  'paper_book',
  'wip_gdoc',
  'poem_frame',
  'painting',
  'prose_access',
]);

export function getUnlockedDedupKey(item: PurchasedAccess): string {
  const normalizedCode = (item.orderCode || '').trim().toUpperCase();
  return normalizedCode
    ? `${normalizedCode}:${item.productId}`
    : `${item.type}:local:${item.productId}`;
}

export function migrateUnlockedStorageItems(raw: unknown): {
  items: PurchasedAccess[];
  migrated: boolean;
} {
  let rawArray: unknown[] | null = null;
  let migrated = false;

  if (Array.isArray(raw)) {
    rawArray = raw;
  } else if (raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)) {
    rawArray = (raw as { items: unknown[] }).items;
    migrated = true;
  }
  if (!rawArray) {
    return { items: [], migrated: false };
  }

  const normalizedList: PurchasedAccess[] = [];
  for (const entry of rawArray) {
    if (!entry || typeof entry !== 'object') {
      migrated = true;
      continue;
    }
    const obj = entry as Record<string, unknown>;
    const productId = typeof obj.productId === 'string' ? obj.productId.trim() : '';
    if (!productId) {
      migrated = true;
      continue;
    }

    const rawType = typeof obj.type === 'string' ? obj.type.trim() : '';
    const resolvedType: UnlockedAccessType = VALID_ACCESS_TYPES.has(rawType as UnlockedAccessType)
      ? (rawType as UnlockedAccessType)
      : typeof obj.proseId === 'string' && obj.proseId.trim()
        ? 'prose_access'
        : 'paper_book';
    if (resolvedType !== obj.type) migrated = true;

    const rawCode = typeof obj.orderCode === 'string' ? obj.orderCode.trim() : '';
    const orderCode = rawCode.toUpperCase();
    if (orderCode !== (obj.orderCode ?? '')) migrated = true;

    const purchasedAt =
      typeof obj.purchasedAt === 'string' && obj.purchasedAt.trim()
        ? obj.purchasedAt.trim()
        : '';
    if (!purchasedAt && obj.purchasedAt !== '') {
      migrated = true;
    }

    const title =
      typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : 'Придбаний товар';

    normalizedList.push({
      ...(obj as unknown as PurchasedAccess),
      productId,
      orderCode,
      title,
      type: resolvedType,
      purchasedAt,
    });
  }

  const sanitized = sanitizePurchasedAccessForDevice(normalizedList);
  const merged = mergeUnlockedLists([], sanitized);
  if (merged.length !== rawArray.length) {
    migrated = true;
  } else {
    for (let i = 0; i < merged.length; i++) {
      const a = merged[i];
      const b = rawArray[i] as Record<string, unknown> | undefined;
      if (
        !b ||
        a.shippingSummary !== b.shippingSummary ||
        a.orderCode !== b.orderCode ||
        a.type !== b.type
      ) {
        migrated = true;
        break;
      }
    }
  }

  return { items: merged, migrated };
}

export function mergeUnlockedLists(
  existingItems: PurchasedAccess[],
  incomingItems: PurchasedAccess[]
): PurchasedAccess[] {
  const cleanExisting = sanitizePurchasedAccessForDevice(existingItems);
  const cleanIncoming = sanitizePurchasedAccessForDevice(incomingItems);
  const merged = new Map<string, PurchasedAccess>();

  for (const item of cleanExisting) {
    merged.set(getUnlockedDedupKey(item), item);
  }

  for (const item of cleanIncoming) {
    const normalizedItem: PurchasedAccess = {
      ...item,
      orderCode: (item.orderCode || '').trim().toUpperCase(),
    };
    const key = getUnlockedDedupKey(normalizedItem);
    const localPlaceholderKey = `${normalizedItem.type}:local:${normalizedItem.productId}`;
    const existingByExactKey = merged.get(key);
    const existingPlaceholder =
      normalizedItem.orderCode && key !== localPlaceholderKey
        ? merged.get(localPlaceholderKey)
        : undefined;

    if (existingPlaceholder) {
      merged.delete(localPlaceholderKey);
    }

    const prev = existingByExactKey || existingPlaceholder;
    if (!prev) {
      merged.set(key, normalizedItem);
    } else {
      merged.set(key, {
        ...prev,
        ...normalizedItem,
        orderCode: normalizedItem.orderCode || prev.orderCode,
        downloadUrl: normalizedItem.downloadUrl || prev.downloadUrl,
        gdocGuestUrl: normalizedItem.gdocGuestUrl || prev.gdocGuestUrl,
        purchasedAt: normalizedItem.purchasedAt || prev.purchasedAt,
      });
    }
  }

  return sanitizePurchasedAccessForDevice(Array.from(merged.values())).sort(
    (a, b) => (Date.parse(b.purchasedAt || '') || 0) - (Date.parse(a.purchasedAt || '') || 0)
  );
}

function readInitialCartIds(): string[] {
  try {
    const saved = localStorage.getItem(CART_STORAGE_KEY);
    const parsed = saved ? JSON.parse(saved) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readInitialUnlocked(): PurchasedAccess[] {
  try {
    const saved = localStorage.getItem(UNLOCKED_STORAGE_KEY);
    if (!saved) return [];
    const parsed = JSON.parse(saved);
    const { items, migrated } = migrateUnlockedStorageItems(parsed);
    if (migrated) {
      persistUnlocked(items);
    }
    return items;
  } catch {
    return [];
  }
}

function persistCartIds(cartIds: string[]): void {
  try {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cartIds));
  } catch {
    // Ignore storage errors
  }
}

function persistUnlocked(items: PurchasedAccess[]): void {
  try {
    localStorage.setItem(
      UNLOCKED_STORAGE_KEY,
      JSON.stringify(sanitizePurchasedAccessForDevice(items))
    );
  } catch {
    // Ignore storage errors
  }
}

interface CartState {
  cartIds: string[];
  unlockedItems: PurchasedAccess[];
  addToCart: (productId: string) => void;
  removeFromCart: (productId: string) => void;
  clearCart: () => void;
  mergeUnlocked: (items: PurchasedAccess[]) => void;
  clearDeviceLibrary: () => void;
}

export const useCartStore = create<CartState>((set) => ({
  cartIds: readInitialCartIds(),
  unlockedItems: readInitialUnlocked(),

  addToCart: (productId) =>
    set((state) => {
      if (state.cartIds.includes(productId)) return state;
      const next = [...state.cartIds, productId];
      persistCartIds(next);
      return { cartIds: next };
    }),
  removeFromCart: (productId) =>
    set((state) => {
      const next = state.cartIds.filter((id) => id !== productId);
      persistCartIds(next);
      return { cartIds: next };
    }),
  clearCart: () => {
    persistCartIds([]);
    set({ cartIds: [] });
  },
  mergeUnlocked: (incoming) =>
    set((state) => {
      const next = mergeUnlockedLists(state.unlockedItems, incoming);
      persistUnlocked(next);
      return { unlockedItems: next };
    }),
  clearDeviceLibrary: () => {
    try {
      localStorage.removeItem(UNLOCKED_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    set({ unlockedItems: [] });
  },
}));
