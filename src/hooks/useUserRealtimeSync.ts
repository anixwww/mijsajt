import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import { getOrCreateFeedbackClientId, useAuthStore } from '../store/useAuthStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import type {
  FeedbackRecord,
  GlobalChatMessage,
} from '../types.ts';
import { countUserMentionsInText } from '../utils/chatMentions.ts';
import {
  CHAT_CACHE_UPDATED_EVENT,
  getCachedGlobalChatState,
} from '../utils/chatFirestore.ts';
import { CHAT_MESSAGES_SYNCED_EVENT, isChatWsActive } from '../utils/chatSyncBridge.ts';

const parsedTimeCache = new Map<string, number>();

function parseTimestampCached(iso?: string | null): number {
  if (!iso || typeof iso !== 'string') return 0;
  const hit = parsedTimeCache.get(iso);
  if (hit !== undefined) return hit;
  const ms = Date.parse(iso);
  const safeMs = Number.isFinite(ms) ? ms : 0;
  if (parsedTimeCache.size >= 600) {
    parsedTimeCache.clear();
  }
  parsedTimeCache.set(iso, safeMs);
  return safeMs;
}

function mergeSiteFeedbackLists(
  primary: FeedbackRecord[],
  secondary: FeedbackRecord[]
): FeedbackRecord[] {
  const byId = new Map<string, FeedbackRecord>();
  const freshness = (item: FeedbackRecord) => {
    let maxMs = 0;
    const candidates = [item.updatedAt, item.adminReplyAt, item.createdAt];
    for (let i = 0; i < candidates.length; i += 1) {
      const ms = parseTimestampCached(candidates[i]);
      if (ms > maxMs) maxMs = ms;
    }
    return maxMs;
  };

  for (const item of secondary) {
    if (item?.id) byId.set(item.id, item);
  }
  for (const item of primary) {
    if (!item?.id) continue;
    const prev = byId.get(item.id);
    if (!prev || freshness(item) >= freshness(prev)) {
      byId.set(item.id, { ...prev, ...item });
    }
  }

  const deduped: FeedbackRecord[] = [];
  const sorted = Array.from(byId.values()).sort(
    (a, b) => parseTimestampCached(b.createdAt) - parseTimestampCached(a.createdAt)
  );
  for (const item of sorted) {
    const msgNorm = item.message.trim().toLowerCase();
    const authorNorm = (item.guestUid || item.firebaseUid || item.displayName || '')
      .trim()
      .toLowerCase();
    const createdMs = parseTimestampCached(item.createdAt);
    const existingIdx = deduped.findIndex((existing) => {
      const exMsg = existing.message.trim().toLowerCase();
      const exAuthor = (existing.guestUid || existing.firebaseUid || existing.displayName || '')
        .trim()
        .toLowerCase();
      const exMs = parseTimestampCached(existing.createdAt);
      return exMsg === msgNorm && exAuthor === authorNorm && Math.abs(exMs - createdMs) <= 15_000;
    });
    if (existingIdx >= 0) {
      if (freshness(item) > freshness(deduped[existingIdx])) {
        deduped[existingIdx] = item;
      }
      continue;
    }
    deduped.push(item);
  }

  return deduped;
}

interface UseUserRealtimeSyncOptions {
  getGuestToken: (forceRefresh?: boolean) => Promise<string | null>;
  guestSessionTokenRef: MutableRefObject<string | null>;
}

export function useUserRealtimeSync({
  getGuestToken,
  guestSessionTokenRef,
}: UseUserRealtimeSyncOptions) {
  const guestUser = useAuthStore((s) => s.guestUser);
  const hasFirebaseSession = useAuthStore((s) => s.hasFirebaseSession);
  const mySiteFeedback = useAuthStore((s) => s.mySiteFeedback);
  const setHasUnreadReply = useAuthStore((s) => s.setHasUnreadReply);
  const setUnreadChatMentionsCount = useAuthStore((s) => s.setUnreadChatMentionsCount);
  const setMySiteFeedback = useAuthStore((s) => s.setMySiteFeedback);

  const activeSection = useUiStore((s) => s.activeSection);
  const chatOpen = useUiStore((s) => s.chatOpen);
  const setChatOpen = useUiStore((s) => s.setChatOpen);
  const ghostDismissTimerRef = useRef<number | null>(null);

  // Unread reply & @mention indicator polling / Firestore subscription
  useEffect(() => {
    if (!guestUser?.uid) {
      setHasUnreadReply(false);
      setUnreadChatMentionsCount(0);
      if (ghostDismissTimerRef.current !== null) {
        window.clearTimeout(ghostDismissTimerRef.current);
        ghostDismissTimerRef.current = null;
      }
      useUiStore.getState().setLatestGhostMessage(null);
      return;
    }

    const lastReadKey = `dankiv_last_read_chat_reply:${guestUser.uid}`;

    if (chatOpen) {
      localStorage.setItem(lastReadKey, Date.now().toString());
      setHasUnreadReply(false);
      setUnreadChatMentionsCount(0);
      if (ghostDismissTimerRef.current !== null) {
        window.clearTimeout(ghostDismissTimerRef.current);
        ghostDismissTimerRef.current = null;
      }
      useUiStore.getState().setLatestGhostMessage(null);
      return () => {
        localStorage.setItem(lastReadKey, Date.now().toString());
      };
    }

    let active = true;
    let pollTimer: number | null = null;
    let idleHandle: number | null = null;
    const mergedById = new Map<string, GlobalChatMessage>();

    const runChatSub = () => {
      if (!active) return;

      const ownUids = new Set(
        [guestUser.uid, guestUser.firebaseUid].filter((v): v is string => Boolean(v))
      );

      const evaluateMessages = (incoming: GlobalChatMessage[]) => {
        if (!active) return;
        for (const msg of incoming) {
          if (msg?.id) {
            mergedById.set(msg.id, msg);
          }
        }
        const list = Array.from(mergedById.values());
        let rawLastRead = localStorage.getItem(lastReadKey);
        if (!rawLastRead) {
          rawLastRead = Date.now().toString();
          try {
            localStorage.setItem(lastReadKey, rawLastRead);
          } catch {
            // Ignore storage error
          }
        }
        const lastReadTime = Number(rawLastRead) || 0;
        let hasUnread = false;
        let mentionsTotal = 0;

        for (const msg of list) {
          if (msg.isSystem || msg.authorUid === 'system_news') continue;
          if (ownUids.has(msg.authorUid)) continue;
          const msgTime = parseTimestampCached(msg.createdAt);
          if (msgTime <= lastReadTime) continue;

          if (msg.replyTo && ownUids.has(msg.replyTo.authorUid)) {
            hasUnread = true;
          }
          if (guestUser.displayName) {
            mentionsTotal += countUserMentionsInText(msg.text, guestUser.displayName);
          }
        }

        setHasUnreadReply(hasUnread);
        setUnreadChatMentionsCount(mentionsTotal);

        // Ghost message preview for any new incoming message when chat is closed
        if (list.length > 0) {
          let latest: GlobalChatMessage | null = null;
          let latestMs = -1;
          for (let i = 0; i < list.length; i += 1) {
            const candidate = list[i];
            const ms = parseTimestampCached(candidate.createdAt);
            if (!latest || ms > latestMs) {
              latest = candidate;
              latestMs = ms;
            }
          }
          if (latest && !ownUids.has(latest.authorUid)) {
            const seenGhostId = sessionStorage.getItem('dankiv_seen_ghost_msg_id');
            if (latest.id !== seenGhostId) {
              sessionStorage.setItem('dankiv_seen_ghost_msg_id', latest.id);
              if (ghostDismissTimerRef.current !== null) {
                window.clearTimeout(ghostDismissTimerRef.current);
                ghostDismissTimerRef.current = null;
              }
              useUiStore.getState().setLatestGhostMessage({
                authorName: latest.authorName || 'Читач',
                text: latest.text,
                id: latest.id,
              });
              ghostDismissTimerRef.current = window.setTimeout(() => {
                ghostDismissTimerRef.current = null;
                const current = useUiStore.getState().latestGhostMessage;
                if (current?.id === latest.id) {
                  useUiStore.getState().setLatestGhostMessage(null);
                }
              }, 6000);
            }
          }
        }
      };

      const checkCachedMessages = () => {
        if (!active) return;
        const cached = getCachedGlobalChatState();
        if (cached.messages.length > 0) {
          evaluateMessages(cached.messages);
        }
      };

      const checkApiMessages = async () => {
        try {
          const token =
            guestSessionTokenRef.current || (await getGuestToken().catch(() => null));
          const headers: Record<string, string> = {};
          if (token) headers['Authorization'] = `Bearer ${token}`;

          const res = await fetch('/api/chat/messages', { headers });
          if (!res.ok) return;
          const json = await res.json();
          if (active && Array.isArray(json.messages)) {
            evaluateMessages(json.messages as GlobalChatMessage[]);
          }
        } catch {
          // Ignore transient polling failures
        }
      };

      const onWsChatSynced = (e: Event) => {
        const synced = (e as CustomEvent<{ messages?: GlobalChatMessage[] }>).detail?.messages;
        if (Array.isArray(synced) && synced.length > 0) {
          evaluateMessages(synced);
        }
      };

      window.addEventListener(CHAT_MESSAGES_SYNCED_EVENT, onWsChatSynced);
      checkCachedMessages();

      if (activeSection === 'home') {
        // HeroCommunityHub already maintains /ws/chat and writes CHAT_CACHE_UPDATED_EVENT
        window.addEventListener(CHAT_CACHE_UPDATED_EVENT, checkCachedMessages);
        return () => {
          window.removeEventListener(CHAT_MESSAGES_SYNCED_EVENT, onWsChatSynced);
          window.removeEventListener(CHAT_CACHE_UPDATED_EVENT, checkCachedMessages);
        };
      }

      if (!isChatWsActive()) {
        void checkApiMessages();
      }
      pollTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible' && !isChatWsActive()) {
          void checkApiMessages();
        }
      }, 45000);
      return () => {
        window.removeEventListener(CHAT_MESSAGES_SYNCED_EVENT, onWsChatSynced);
      };
    };

    let cleanupChatListener: (() => void) | undefined;
    if (typeof window !== 'undefined' && typeof (window as any).requestIdleCallback === 'function') {
      idleHandle = (window as any).requestIdleCallback(
        () => {
          if (active) cleanupChatListener = runChatSub();
        },
        { timeout: 4000 }
      );
    } else {
      idleHandle = window.setTimeout(() => {
        if (active) cleanupChatListener = runChatSub();
      }, 1500) as any;
    }

    return () => {
      active = false;
      cleanupChatListener?.();
      if (
        typeof window !== 'undefined' &&
        typeof (window as any).cancelIdleCallback === 'function' &&
        typeof idleHandle === 'number'
      ) {
        (window as any).cancelIdleCallback(idleHandle);
      } else if (idleHandle !== null) {
        window.clearTimeout(idleHandle as number);
      }
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
      }
      if (ghostDismissTimerRef.current !== null) {
        window.clearTimeout(ghostDismissTimerRef.current);
        ghostDismissTimerRef.current = null;
      }
    };
  }, [
    activeSection,
    guestUser?.uid,
    guestUser?.firebaseUid,
    guestUser?.displayName,
    chatOpen,
    getGuestToken,
    guestSessionTokenRef,
    setHasUnreadReply,
    setUnreadChatMentionsCount,
  ]);

  const handleOpenChatModal = useCallback(() => {
    if (!guestUser?.uid) {
      setChatOpen(false);
      useUiStore.getState().setAuthModalOpen(true);
      return;
    }
    setChatOpen(true);
    localStorage.setItem(`dankiv_last_read_chat_reply:${guestUser.uid}`, Date.now().toString());
    setHasUnreadReply(false);
    setUnreadChatMentionsCount(0);
  }, [guestUser?.uid, setChatOpen, setHasUnreadReply, setUnreadChatMentionsCount]);

  // Sync user's own site feedback & unread admin replies (REST API polling)
  useEffect(() => {
    let active = true;
    let lastFeedbackSyncAt = 0;

    const syncFromApi = async () => {
      lastFeedbackSyncAt = Date.now();
      try {
        const token = guestUser?.uid ? await getGuestToken() : null;
        const headers: Record<string, string> = {
          'X-Feedback-Client-Id': getOrCreateFeedbackClientId(),
        };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const res = await fetch('/api/feedback/my', {
          credentials: 'include',
          headers,
        });
        if (!active || !res.ok) return;
        const data = (await res.json()) as { feedback?: FeedbackRecord[] };
        if (active && Array.isArray(data.feedback)) {
          setMySiteFeedback((prev) => mergeSiteFeedbackLists(data.feedback!, prev));
        }
      } catch {
        // Ignore transient polling failures
      }
    };

    let feedbackIdleId: number | null = null;
    let feedbackTimerId: number | null = null;
    const w =
      typeof window !== 'undefined'
        ? (window as unknown as {
            requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
            cancelIdleCallback?: (id: number) => void;
          })
        : null;
    if (w?.requestIdleCallback) {
      feedbackIdleId = w.requestIdleCallback(
        () => {
          feedbackIdleId = null;
          if (active) void syncFromApi();
        },
        { timeout: 2500 }
      );
    } else {
      feedbackTimerId = window.setTimeout(() => {
        feedbackTimerId = null;
        if (active) void syncFromApi();
      }, 2000);
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFeedbackSyncAt >= 15000) {
        void syncFromApi();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (document.visibilityState === 'visible') {
        void syncFromApi();
      }
    }, 90000);

    return () => {
      active = false;
      if (feedbackTimerId !== null) {
        window.clearTimeout(feedbackTimerId);
      }
      if (feedbackIdleId !== null) {
        w?.cancelIdleCallback?.(feedbackIdleId);
      }
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(interval);
    };
  }, [guestUser?.uid, guestUser?.firebaseUid, hasFirebaseSession, getGuestToken, setMySiteFeedback]);

  const unreadFeedbackRepliesCount = useMemo(
    () =>
      mySiteFeedback.filter(
        (item) => Boolean(item.adminReply?.trim()) && item.readByUser === false
      ).length,
    [mySiteFeedback]
  );

  useEffect(() => {
    if (!guestUser?.uid) return;
    const sendHeartbeat = async () => {
      if (document.visibilityState !== 'visible') return;
      const token = (await getGuestToken().catch(() => null)) || guestSessionTokenRef.current;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      try {
        const res = await fetch('/api/users/time-heartbeat', {
          method: 'POST',
          headers,
          body: JSON.stringify({ uid: guestUser.uid, seconds: 90 }),
        });
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as { totalTimeSeconds?: number } | null;
        if (data && typeof data.totalTimeSeconds === 'number' && Number.isFinite(data.totalTimeSeconds)) {
          const nextTotal = Math.max(0, Math.round(data.totalTimeSeconds));
          useAuthStore.getState().setGuestUser((prev) =>
            prev && prev.uid === guestUser.uid ? { ...prev, totalTimeSeconds: nextTotal } : prev
          );
        }
      } catch {
        // Ignore transient heartbeat errors
      }
    };
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void sendHeartbeat();
    }, 90000);
    return () => window.clearInterval(interval);
  }, [guestUser?.uid, getGuestToken, guestSessionTokenRef]);

  return {
    unreadFeedbackRepliesCount,
    handleOpenChatModal,
  };
}
