import { useCallback, useSyncExternalStore } from 'react';
import type { GlobalChatMessage } from '../types.ts';

export interface ChatSystemNotificationFilters {
  userActions: boolean;
  adminActions: boolean;
  donations: boolean;
}

export const CHAT_SYSTEM_FILTERS_STORAGE_KEY = 'dankiv_chat_system_filters_v1';
export const CHAT_SYSTEM_FILTERS_EVENT = 'dankiv:chat-system-filters-changed';

export const DEFAULT_CHAT_SYSTEM_FILTERS: ChatSystemNotificationFilters = {
  userActions: true,
  adminActions: true,
  donations: true,
};

function sanitizeChatSystemFilters(raw: unknown): ChatSystemNotificationFilters {
  const input = (raw && typeof raw === 'object'
    ? raw
    : {}) as Partial<ChatSystemNotificationFilters>;

  return {
    userActions:
      typeof input.userActions === 'boolean'
        ? input.userActions
        : DEFAULT_CHAT_SYSTEM_FILTERS.userActions,
    adminActions:
      typeof input.adminActions === 'boolean'
        ? input.adminActions
        : DEFAULT_CHAT_SYSTEM_FILTERS.adminActions,
    donations:
      typeof input.donations === 'boolean'
        ? input.donations
        : DEFAULT_CHAT_SYSTEM_FILTERS.donations,
  };
}

export function readChatSystemFilters(): ChatSystemNotificationFilters {
  if (typeof window === 'undefined') {
    return DEFAULT_CHAT_SYSTEM_FILTERS;
  }
  try {
    const raw = localStorage.getItem(CHAT_SYSTEM_FILTERS_STORAGE_KEY);
    if (!raw) return DEFAULT_CHAT_SYSTEM_FILTERS;
    return sanitizeChatSystemFilters(JSON.parse(raw));
  } catch {
    return DEFAULT_CHAT_SYSTEM_FILTERS;
  }
}

let currentSnapshot: ChatSystemNotificationFilters | null = null;
const storeListeners = new Set<() => void>();
let activeWindowListeners = 0;
let isInternalDispatch = false;

function getChatSystemFiltersSnapshot(): ChatSystemNotificationFilters {
  if (!currentSnapshot) {
    currentSnapshot = readChatSystemFilters();
  }
  return currentSnapshot;
}

function notifyListeners() {
  for (const listener of storeListeners) {
    listener();
  }
}

function handleExternalEvent(e: Event) {
  if (isInternalDispatch) return;
  const detail = (e as CustomEvent<Partial<ChatSystemNotificationFilters>>).detail;
  const base = getChatSystemFiltersSnapshot();
  currentSnapshot =
    detail && typeof detail === 'object'
      ? sanitizeChatSystemFilters({ ...base, ...detail })
      : readChatSystemFilters();
  notifyListeners();
}

function handleStorageEvent(e: StorageEvent) {
  if (e.key === CHAT_SYSTEM_FILTERS_STORAGE_KEY) {
    currentSnapshot = readChatSystemFilters();
    notifyListeners();
  }
}

function subscribeChatSystemFilters(listener: () => void): () => void {
  storeListeners.add(listener);
  if (typeof window !== 'undefined' && activeWindowListeners === 0) {
    window.addEventListener(CHAT_SYSTEM_FILTERS_EVENT, handleExternalEvent);
    window.addEventListener('storage', handleStorageEvent);
  }
  activeWindowListeners += 1;

  return () => {
    storeListeners.delete(listener);
    activeWindowListeners = Math.max(0, activeWindowListeners - 1);
    if (typeof window !== 'undefined' && activeWindowListeners === 0) {
      window.removeEventListener(CHAT_SYSTEM_FILTERS_EVENT, handleExternalEvent);
      window.removeEventListener('storage', handleStorageEvent);
    }
  };
}

export function writeChatSystemFilters(
  next: ChatSystemNotificationFilters
): ChatSystemNotificationFilters {
  const sanitized = sanitizeChatSystemFilters(next);
  currentSnapshot = sanitized;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(CHAT_SYSTEM_FILTERS_STORAGE_KEY, JSON.stringify(sanitized));
    } catch {
      // Ignore storage error
    }
  }
  notifyListeners();
  if (typeof window !== 'undefined') {
    isInternalDispatch = true;
    try {
      window.dispatchEvent(
        new CustomEvent<ChatSystemNotificationFilters>(CHAT_SYSTEM_FILTERS_EVENT, {
          detail: sanitized,
        })
      );
    } finally {
      isInternalDispatch = false;
    }
  }
  return sanitized;
}

export function useChatSystemFilters() {
  const filters = useSyncExternalStore(
    subscribeChatSystemFilters,
    getChatSystemFiltersSnapshot,
    () => DEFAULT_CHAT_SYSTEM_FILTERS
  );

  const updateFilters = useCallback(
    (
      updater:
        | Partial<ChatSystemNotificationFilters>
        | ((prev: ChatSystemNotificationFilters) => ChatSystemNotificationFilters)
    ) => {
      const prev = getChatSystemFiltersSnapshot();
      const candidate =
        typeof updater === 'function' ? updater(prev) : { ...prev, ...updater };
      writeChatSystemFilters(candidate);
    },
    []
  );

  return [filters, updateFilters] as const;
}

export function shouldShowChatMessage(
  msg: GlobalChatMessage,
  filters: ChatSystemNotificationFilters
): boolean {
  const isSystemMsg = Boolean(msg.isSystem || msg.authorUid === 'system_news');
  if (!isSystemMsg) return true;

  if (msg.systemKind === 'donation') {
    return filters.donations;
  }
  if (
    msg.systemKind === 'user_like' ||
    msg.systemKind === 'user_comment' ||
    msg.systemKind === 'user_rating'
  ) {
    return filters.userActions;
  }
  // Admin/author publications ('new_song', 'new_song_collection', 'new_poem', 'new_prose', 'new_blog', 'new_product') and general system news
  return filters.adminActions;
}

export function getEnabledChatFiltersCount(filters: ChatSystemNotificationFilters): number {
  let count = 0;
  if (filters.userActions) count += 1;
  if (filters.adminActions) count += 1;
  if (filters.donations) count += 1;
  return count;
}
