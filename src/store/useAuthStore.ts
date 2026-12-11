import { create } from 'zustand';
import type {
  FeedbackRecord,
  GuestUser,
  RememberedGuestHint,
  TelegramSubscriptionState,
} from '../types.ts';

export const GUEST_HINT_STORAGE_KEY = 'dankiv_guest_hint_v1';
export const TELEGRAM_SUB_STORAGE_KEY = 'dankiv_tg_subscription_v1';
export const FEEDBACK_CLIENT_ID_KEY = 'dankiv_feedback_client_id_v1';
export const FEEDBACK_CACHE_KEY = 'dankiv_site_feedback_cache_v1';

export function getOrCreateFeedbackClientId(): string {
  try {
    let id = localStorage.getItem(FEEDBACK_CLIENT_ID_KEY);
    if (!id || !/^[a-zA-Z0-9_\-]{8,128}$/.test(id)) {
      id = 'fbc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(FEEDBACK_CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    return 'fbc_local_client';
  }
}

export function readCachedSiteFeedback(): FeedbackRecord[] {
  try {
    const raw = localStorage.getItem(FEEDBACK_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as FeedbackRecord[]) : [];
  } catch {
    return [];
  }
}

export function writeCachedSiteFeedback(items: FeedbackRecord[]): void {
  try {
    localStorage.setItem(FEEDBACK_CACHE_KEY, JSON.stringify(items.slice(0, 50)));
  } catch {
    // Ignore storage quota errors
  }
}

export function readRememberedGuestHint(): RememberedGuestHint | null {
  try {
    const raw = localStorage.getItem(GUEST_HINT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RememberedGuestHint>;
    if (!parsed || typeof parsed.email !== 'string' || typeof parsed.displayName !== 'string') {
      return null;
    }
    return {
      uid: typeof parsed.uid === 'string' ? parsed.uid : '',
      displayName: parsed.displayName,
      email: parsed.email,
      photoUrl: typeof parsed.photoUrl === 'string' ? parsed.photoUrl : undefined,
      hasPin: Boolean(parsed.hasPin),
    };
  } catch {
    return null;
  }
}

export function writeRememberedGuestHint(user: GuestUser): RememberedGuestHint {
  const hint: RememberedGuestHint = {
    uid: user.uid,
    displayName: user.displayName,
    email: user.email,
    photoUrl: user.photoUrl,
    hasPin: Boolean(user.hasPin),
  };
  try {
    localStorage.setItem(GUEST_HINT_STORAGE_KEY, JSON.stringify(hint));
  } catch {
    // Ignore storage errors
  }
  return hint;
}

function readInitialTelegramSubscription(): TelegramSubscriptionState {
  try {
    const raw = localStorage.getItem(TELEGRAM_SUB_STORAGE_KEY);
    if (!raw) return { subscribed: false };
    const parsed = JSON.parse(raw) as TelegramSubscriptionState;
    if (parsed && typeof parsed.token === 'string' && parsed.token.startsWith('tgsub_v1.')) {
      return { ...parsed, subscribed: Boolean(parsed.subscribed) };
    }
  } catch {
    // Ignore storage errors
  }
  return { subscribed: false };
}

interface AuthState {
  guestUser: GuestUser | null;
  rememberedGuest: RememberedGuestHint | null;
  isAdmin: boolean;
  hasFirebaseSession: boolean;
  requiresGoogleForAdmin: boolean;
  telegramSubscription: TelegramSubscriptionState;
  hasUnreadReply: boolean;
  unreadChatMentionsCount: number;
  mySiteFeedback: FeedbackRecord[];
  guestSessionToken: string | null;
  authSessionChecked: boolean;
  setGuestUser: (user: GuestUser | null | ((prev: GuestUser | null) => GuestUser | null)) => void;
  setRememberedGuest: (hint: RememberedGuestHint | null) => void;
  setIsAdmin: (isAdmin: boolean) => void;
  setHasFirebaseSession: (has: boolean) => void;
  setRequiresGoogleForAdmin: (req: boolean) => void;
  setTelegramSubscription: (
    next:
      | TelegramSubscriptionState
      | ((prev: TelegramSubscriptionState) => TelegramSubscriptionState)
  ) => void;
  setHasUnreadReply: (hasUnread: boolean) => void;
  setUnreadChatMentionsCount: (count: number) => void;
  setMySiteFeedback: (
    items: FeedbackRecord[] | ((prev: FeedbackRecord[]) => FeedbackRecord[])
  ) => void;
  markFeedbackRepliesRead: () => void;
  setGuestSessionToken: (token: string | null) => void;
  setAuthSessionChecked: (checked: boolean) => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  guestUser: null,
  rememberedGuest: readRememberedGuestHint(),
  isAdmin: false,
  hasFirebaseSession: false,
  requiresGoogleForAdmin: false,
  telegramSubscription: readInitialTelegramSubscription(),
  hasUnreadReply: false,
  unreadChatMentionsCount: 0,
  mySiteFeedback: readCachedSiteFeedback(),
  guestSessionToken: null,
  authSessionChecked: false,

  setGuestUser: (user) =>
    set((state) => ({
      guestUser: typeof user === 'function' ? user(state.guestUser) : user,
    })),
  setRememberedGuest: (rememberedGuest) => set({ rememberedGuest }),
  setIsAdmin: (isAdmin) => set({ isAdmin }),
  setHasFirebaseSession: (hasFirebaseSession) => set({ hasFirebaseSession }),
  setRequiresGoogleForAdmin: (requiresGoogleForAdmin) => set({ requiresGoogleForAdmin }),
  setTelegramSubscription: (next) =>
    set((state) => ({
      telegramSubscription:
        typeof next === 'function' ? next(state.telegramSubscription) : next,
    })),
  setHasUnreadReply: (hasUnreadReply) => set({ hasUnreadReply }),
  setUnreadChatMentionsCount: (unreadChatMentionsCount) => set({ unreadChatMentionsCount }),
  setMySiteFeedback: (items) =>
    set((state) => {
      const next = typeof items === 'function' ? items(state.mySiteFeedback) : items;
      writeCachedSiteFeedback(next);
      return { mySiteFeedback: next };
    }),
  markFeedbackRepliesRead: () =>
    set((state) => {
      const nowIso = new Date().toISOString();
      const next = state.mySiteFeedback.map((item) =>
        Boolean(item.adminReply?.trim()) && item.readByUser === false
          ? { ...item, readByUser: true, updatedAt: nowIso }
          : item
      );
      writeCachedSiteFeedback(next);
      return { mySiteFeedback: next };
    }),
  setGuestSessionToken: (guestSessionToken) => set({ guestSessionToken }),
  setAuthSessionChecked: (authSessionChecked) => set({ authSessionChecked }),
}));
