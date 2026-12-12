import type { ChatMetaState, GlobalChatMessage, UserTopBadges } from '../types.ts';

const CHAT_CACHE_STORAGE_KEY = 'dankiv_global_chat_cache_v1';
const CHAT_CACHE_LIMIT = 250;

export interface ChatAuthorMeta {
  badges?: UserTopBadges;
  donorText?: string;
  photoUrl?: string;
}

interface PersistedChatCache {
  messages: GlobalChatMessage[];
  authorMetaByUid: Record<string, ChatAuthorMeta>;
  chatMeta?: ChatMetaState;
  clearedAtMs?: number;
  updatedAt: number;
}

let memoryMessagesCache: GlobalChatMessage[] | null = null;
let memoryAuthorMetaCache: Record<string, ChatAuthorMeta> | null = null;
let memoryChatMetaCache: ChatMetaState | undefined = undefined;
let memoryClearedAtMs = 0;

function filterMessagesAfterClear(
  list: GlobalChatMessage[],
  clearedAtMs: number
): GlobalChatMessage[] {
  if (!Number.isFinite(clearedAtMs) || clearedAtMs <= 0) return list;
  return list.filter((m) => (Date.parse(m.createdAt) || 0) > clearedAtMs);
}

function normalizeAuthorMetaMap(raw: unknown): Record<string, ChatAuthorMeta> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, ChatAuthorMeta> = {};
  for (const [uid, entry] of Object.entries(raw as Record<string, unknown>).slice(0, 300)) {
    if (!uid || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const meta: ChatAuthorMeta = {};
    if (obj.badges && typeof obj.badges === 'object' && !Array.isArray(obj.badges)) {
      meta.badges = obj.badges as UserTopBadges;
    }
    if (typeof obj.donorText === 'string' && obj.donorText.trim()) {
      meta.donorText = obj.donorText.trim().slice(0, 80);
    }
    if (typeof obj.photoUrl === 'string' && obj.photoUrl.trim()) {
      meta.photoUrl = obj.photoUrl.trim().slice(0, 500);
    }
    if (meta.badges || meta.donorText || meta.photoUrl) {
      out[uid] = meta;
    }
  }
  return out;
}

function loadCacheFromStorage(): PersistedChatCache {
  if (memoryMessagesCache && memoryAuthorMetaCache) {
    return {
      messages: filterMessagesAfterClear(memoryMessagesCache, memoryClearedAtMs),
      authorMetaByUid: memoryAuthorMetaCache,
      chatMeta: memoryChatMetaCache,
      clearedAtMs: memoryClearedAtMs,
      updatedAt: Date.now(),
    };
  }
  if (typeof window === 'undefined') {
    memoryMessagesCache = [];
    memoryAuthorMetaCache = {};
    return { messages: [], authorMetaByUid: {}, clearedAtMs: 0, updatedAt: 0 };
  }
  try {
    const raw = window.localStorage.getItem(CHAT_CACHE_STORAGE_KEY);
    if (!raw) {
      memoryMessagesCache = [];
      memoryAuthorMetaCache = {};
      return { messages: [], authorMetaByUid: {}, clearedAtMs: 0, updatedAt: 0 };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedChatCache>;
    const clearedAtMs =
      typeof parsed.clearedAtMs === 'number' && Number.isFinite(parsed.clearedAtMs)
        ? Math.max(0, parsed.clearedAtMs)
        : 0;
    const messages = Array.isArray(parsed.messages)
      ? filterMessagesAfterClear(
          parsed.messages
            .filter(
              (m): m is GlobalChatMessage =>
                Boolean(
                  m &&
                    typeof m.id === 'string' &&
                    !/^chat_hist_\d+$/.test(m.id) &&
                    typeof m.text === 'string'
                )
            )
            .slice(-CHAT_CACHE_LIMIT),
          clearedAtMs
        )
      : [];
    const authorMetaByUid = normalizeAuthorMetaMap(parsed.authorMetaByUid);
    const chatMeta =
      parsed.chatMeta && typeof parsed.chatMeta === 'object' ? parsed.chatMeta : undefined;
    memoryMessagesCache = messages;
    memoryAuthorMetaCache = authorMetaByUid;
    memoryChatMetaCache = chatMeta;
    memoryClearedAtMs = clearedAtMs;
    return {
      messages,
      authorMetaByUid,
      chatMeta,
      clearedAtMs,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    };
  } catch {
    memoryMessagesCache = [];
    memoryAuthorMetaCache = {};
    return { messages: [], authorMetaByUid: {}, clearedAtMs: 0, updatedAt: 0 };
  }
}

export function getCachedGlobalChatState(): {
  messages: GlobalChatMessage[];
  authorMetaByUid: Record<string, ChatAuthorMeta>;
  chatMeta?: ChatMetaState;
  clearedAtMs: number;
} {
  const cached = loadCacheFromStorage();
  return {
    messages: cached.messages,
    authorMetaByUid: cached.authorMetaByUid,
    chatMeta: cached.chatMeta,
    clearedAtMs: cached.clearedAtMs || 0,
  };
}

export function saveCachedGlobalChatState(
  messages: GlobalChatMessage[],
  authorMetaByUid: Record<string, ChatAuthorMeta>,
  chatMeta?: ChatMetaState,
  clearedAtMs?: number
): void {
  if (typeof clearedAtMs === 'number' && Number.isFinite(clearedAtMs) && clearedAtMs > memoryClearedAtMs) {
    memoryClearedAtMs = clearedAtMs;
  }
  const trimmedMessages = filterMessagesAfterClear(messages, memoryClearedAtMs).slice(-CHAT_CACHE_LIMIT);
  const trimmedMeta: Record<string, ChatAuthorMeta> = {};
  const entries = Object.entries(authorMetaByUid);
  for (const [uid, meta] of entries.slice(-250)) {
    if (meta && (meta.badges || meta.donorText || meta.photoUrl)) {
      trimmedMeta[uid] = meta;
    }
  }
  memoryMessagesCache = trimmedMessages;
  memoryAuthorMetaCache = trimmedMeta;
  if (chatMeta !== undefined) {
    memoryChatMetaCache = chatMeta;
  }

  if (typeof window === 'undefined') return;
  try {
    const payload: PersistedChatCache = {
      messages: trimmedMessages,
      authorMetaByUid: trimmedMeta,
      ...(memoryChatMetaCache ? { chatMeta: memoryChatMetaCache } : {}),
      ...(memoryClearedAtMs > 0 ? { clearedAtMs: memoryClearedAtMs } : {}),
      updatedAt: Date.now(),
    };
    window.localStorage.setItem(CHAT_CACHE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearCachedGlobalChatState(nextChatMeta?: ChatMetaState, clearedAtMs?: number): void {
  memoryMessagesCache = [];
  if (nextChatMeta !== undefined) {
    memoryChatMetaCache = nextChatMeta;
  }
  const nextCutoff =
    typeof clearedAtMs === 'number' && Number.isFinite(clearedAtMs) && clearedAtMs > 0
      ? Math.max(memoryClearedAtMs, clearedAtMs)
      : Math.max(memoryClearedAtMs, Date.now());
  memoryClearedAtMs = nextCutoff;
  if (typeof window === 'undefined') return;
  try {
    const payload: PersistedChatCache = {
      messages: [],
      authorMetaByUid: memoryAuthorMetaCache || {},
      ...(memoryChatMetaCache ? { chatMeta: memoryChatMetaCache } : {}),
      ...(memoryClearedAtMs > 0 ? { clearedAtMs: memoryClearedAtMs } : {}),
      updatedAt: Date.now(),
    };
    window.localStorage.setItem(CHAT_CACHE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage errors
  }
}

export function purgeCachedGlobalChatState(): void {
  memoryMessagesCache = [];
  memoryAuthorMetaCache = {};
  memoryChatMetaCache = undefined;
  memoryClearedAtMs = 0;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(CHAT_CACHE_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function prewarmChatFirestore(): void {
  // Chat now runs solely over WebSocket + Express REST API backed by Cloud SQL PostgreSQL.
}

export function generateChatMessageId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
      ? Array.from(crypto.getRandomValues(new Uint8Array(4)))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('')
      : Math.random().toString(36).slice(2, 10);
  return `chat_${Date.now().toString(36)}_${rand}`;
}

export async function subscribeGlobalChatMessages(_options: {
  limitCount?: number;
  onMessages: (messages: GlobalChatMessage[]) => void;
  onConnected?: () => void;
  onError?: (error: unknown) => void;
}): Promise<() => void> {
  return () => {};
}

export async function fetchOlderGlobalChatMessagesFromFirestore(_options: {
  beforeCreatedAt: string;
  limitCount?: number;
}): Promise<{ messages: GlobalChatMessage[]; hasMore: boolean }> {
  return { messages: [], hasMore: false };
}

export async function sendChatMessageDirectToFirestore(_params: {
  id: string;
  text: string;
  authorName: string;
  authorPhotoUrl?: string;
  isAdmin?: boolean;
  replyTo?: {
    id: string;
    authorUid: string;
    authorName: string;
    text: string;
  };
}): Promise<{ ok: true } | { ok: false; permissionDenied?: boolean }> {
  return { ok: false };
}

export async function deleteChatMessageDirectInFirestore(_messageId: string): Promise<boolean> {
  return false;
}

export async function clearAllChatMessagesInFirestore(): Promise<{
  ok: boolean;
  deletedCount: number;
  permissionDenied?: boolean;
}> {
  return { ok: true, deletedCount: 0 };
}
