import type { ChatMetaState, GlobalChatMessage, UserTopBadges } from '../types.ts';
import { getFirebaseAuth, getFirestoreDb } from '../firebase.ts';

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
  if (typeof window === 'undefined') return;
  void getFirestoreDb().catch(() => {});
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

function toIsoTimestamp(value: unknown): string {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  return new Date().toISOString();
}

function sanitizeChatPhotoUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 500);
  if (!trimmed) return undefined;
  if (
    /^https?:\/\/.+/.test(trimmed) ||
    /^\/(uploads|src\/assets)\/.+/.test(trimmed) ||
    /^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,.+/.test(trimmed)
  ) {
    return trimmed;
  }
  return undefined;
}

function fsDocToGlobalChatMessage(
  docId: string,
  data: Record<string, unknown>
): GlobalChatMessage | null {
  const id = typeof data.id === 'string' && data.id.trim() ? data.id.trim() : docId;
  const authorUid = typeof data.authorUid === 'string' ? data.authorUid.trim() : '';
  const authorName = typeof data.authorName === 'string' ? data.authorName.trim() : '';
  const text = typeof data.text === 'string' ? data.text : '';
  if (!id || !authorUid || !authorName || !text) return null;

  let replyTo: GlobalChatMessage['replyTo'] | undefined;
  if (data.replyTo && typeof data.replyTo === 'object' && !Array.isArray(data.replyTo)) {
    const r = data.replyTo as Record<string, unknown>;
    if (
      typeof r.id === 'string' &&
      typeof r.authorUid === 'string' &&
      typeof r.authorName === 'string' &&
      typeof r.text === 'string'
    ) {
      replyTo = {
        id: r.id,
        authorUid: r.authorUid,
        authorName: r.authorName,
        text: r.text,
      };
    }
  }

  return {
    id,
    authorUid,
    authorName,
    ...(typeof data.authorPhotoUrl === 'string' && data.authorPhotoUrl.trim()
      ? { authorPhotoUrl: data.authorPhotoUrl.trim() }
      : {}),
    ...(data.isAdmin === true ? { isAdmin: true } : {}),
    text,
    ...(replyTo ? { replyTo } : {}),
    createdAt: toIsoTimestamp(data.createdAt),
  };
}

export async function subscribeGlobalChatMessages(options: {
  limitCount?: number;
  onMessages: (messages: GlobalChatMessage[]) => void;
  onConnected?: () => void;
  onError?: (error: unknown) => void;
}): Promise<() => void> {
  const limitCount = Math.max(10, Math.min(250, options.limitCount ?? 100));
  let unsub: () => void = () => {};
  let disposed = false;

  try {
    const [db, { collection, limit, onSnapshot, orderBy, query }] = await Promise.all([
      getFirestoreDb(),
      import('firebase/firestore'),
    ]);
    if (disposed) return () => {};

    const q = query(
      collection(db, 'chatMessages'),
      orderBy('createdAt', 'desc'),
      limit(limitCount)
    );

    unsub = onSnapshot(
      q,
      (snapshot) => {
        if (disposed) return;
        const list: GlobalChatMessage[] = [];
        for (const snapDoc of snapshot.docs) {
          const parsed = fsDocToGlobalChatMessage(
            snapDoc.id,
            snapDoc.data() as Record<string, unknown>
          );
          if (parsed) list.push(parsed);
        }
        list.reverse();
        options.onConnected?.();
        options.onMessages(list);
      },
      (error) => {
        options.onError?.(error);
      }
    );
  } catch (error) {
    options.onError?.(error);
    return () => {};
  }

  return () => {
    disposed = true;
    unsub();
  };
}

export async function fetchOlderGlobalChatMessagesFromFirestore(options: {
  beforeCreatedAt: string;
  limitCount?: number;
}): Promise<{ messages: GlobalChatMessage[]; hasMore: boolean }> {
  const limitCount = Math.max(10, Math.min(150, options.limitCount ?? 50));
  const cutoffMs = Date.parse(options.beforeCreatedAt);
  if (!Number.isFinite(cutoffMs)) {
    return { messages: [], hasMore: false };
  }

  try {
    const [db, { collection, getDocs, limit, orderBy, query, startAfter, Timestamp }] =
      await Promise.all([getFirestoreDb(), import('firebase/firestore')]);

    const q = query(
      collection(db, 'chatMessages'),
      orderBy('createdAt', 'desc'),
      startAfter(Timestamp.fromMillis(cutoffMs)),
      limit(limitCount)
    );
    const snap = await getDocs(q);
    const list: GlobalChatMessage[] = [];
    for (const snapDoc of snap.docs) {
      const parsed = fsDocToGlobalChatMessage(
        snapDoc.id,
        snapDoc.data() as Record<string, unknown>
      );
      if (parsed) list.push(parsed);
    }
    list.reverse();
    return {
      messages: list,
      hasMore: snap.docs.length >= limitCount,
    };
  } catch {
    return { messages: [], hasMore: false };
  }
}

export async function sendChatMessageDirectToFirestore(params: {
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
  try {
    const [db, auth, { doc, serverTimestamp, setDoc }] = await Promise.all([
      getFirestoreDb(),
      getFirebaseAuth(),
      import('firebase/firestore'),
    ]);

    const currentUser = auth.currentUser;
    if (!currentUser || !currentUser.emailVerified) {
      return { ok: false };
    }

    const cleanId = params.id.trim().slice(0, 128);
    const cleanText = params.text.trim().slice(0, 600);
    const cleanAuthorName = (params.authorName.trim() || 'Читач').slice(0, 80);
    if (!cleanId || !cleanText || !/^[a-zA-Z0-9_-]+$/.test(cleanId)) {
      return { ok: false };
    }

    const cleanPhotoUrl = sanitizeChatPhotoUrl(params.authorPhotoUrl);
    const replyTo =
      params.replyTo &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(params.replyTo.id) &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(params.replyTo.authorUid) &&
      params.replyTo.authorName.trim() &&
      params.replyTo.text.trim()
        ? {
            id: params.replyTo.id,
            authorUid: params.replyTo.authorUid,
            authorName: params.replyTo.authorName.trim().slice(0, 80),
            text: params.replyTo.text.trim().slice(0, 180),
          }
        : undefined;

    await setDoc(doc(db, 'chatMessages', cleanId), {
      id: cleanId,
      authorUid: currentUser.uid,
      authorName: cleanAuthorName,
      ...(cleanPhotoUrl ? { authorPhotoUrl: cleanPhotoUrl } : {}),
      ...(params.isAdmin ? { isAdmin: true } : {}),
      text: cleanText,
      ...(replyTo ? { replyTo } : {}),
      createdAt: serverTimestamp(),
    });

    return { ok: true };
  } catch (err) {
    const code = (err as { code?: unknown })?.code;
    if (code === 'permission-denied') {
      return { ok: false, permissionDenied: true };
    }
    return { ok: false };
  }
}

export async function deleteChatMessageDirectInFirestore(messageId: string): Promise<boolean> {
  const cleanId = messageId.trim();
  if (!cleanId || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return false;

  try {
    const [db, auth, { deleteDoc, doc }] = await Promise.all([
      getFirestoreDb(),
      getFirebaseAuth(),
      import('firebase/firestore'),
    ]);
    const currentUser = auth.currentUser;
    if (!currentUser || !currentUser.emailVerified) return false;
    await deleteDoc(doc(db, 'chatMessages', cleanId));
    return true;
  } catch {
    return false;
  }
}

export async function clearAllChatMessagesInFirestore(): Promise<{
  ok: boolean;
  deletedCount: number;
  permissionDenied?: boolean;
}> {
  try {
    const [db, auth, { collection, getDocs, limit, query, writeBatch }] = await Promise.all([
      getFirestoreDb(),
      getFirebaseAuth(),
      import('firebase/firestore'),
    ]);
    const currentUser = auth.currentUser;
    if (!currentUser || !currentUser.emailVerified) {
      return { ok: false, deletedCount: 0 };
    }

    let deletedCount = 0;
    for (let round = 0; round < 5; round += 1) {
      const snap = await getDocs(query(collection(db, 'chatMessages'), limit(200)));
      if (snap.empty) break;
      const batch = writeBatch(db);
      for (const docSnap of snap.docs) {
        batch.delete(docSnap.ref);
      }
      await batch.commit();
      deletedCount += snap.docs.length;
      if (snap.docs.length < 200) break;
    }

    return { ok: true, deletedCount };
  } catch (err) {
    const code = (err as { code?: unknown })?.code;
    return {
      ok: false,
      deletedCount: 0,
      ...(code === 'permission-denied' ? { permissionDenied: true } : {}),
    };
  }
}
