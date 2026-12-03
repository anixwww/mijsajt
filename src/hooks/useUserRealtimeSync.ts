import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import { testFirestoreConnection } from '../firebase.ts';
import { getOrCreateFeedbackClientId, useAuthStore } from '../store/useAuthStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import type {
  AdminNotificationsResponse,
  FeedbackRecord,
  GlobalChatMessage,
  UserNotificationsResponse,
} from '../types.ts';
import { countUserMentionsInText } from '../utils/chatMentions.ts';

function mergeSiteFeedbackLists(
  primary: FeedbackRecord[],
  secondary: FeedbackRecord[]
): FeedbackRecord[] {
  const byId = new Map<string, FeedbackRecord>();
  const freshness = (item: FeedbackRecord) => {
    const times = [item.updatedAt, item.adminReplyAt, item.createdAt]
      .filter((t): t is string => typeof t === 'string' && t.length > 0)
      .map((t) => Date.parse(t))
      .filter((ms) => Number.isFinite(ms));
    return times.length > 0 ? Math.max(...times) : 0;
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
    (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
  );
  for (const item of sorted) {
    const msgNorm = item.message.trim().toLowerCase();
    const authorNorm = (item.guestUid || item.firebaseUid || item.displayName || '')
      .trim()
      .toLowerCase();
    const createdMs = Date.parse(item.createdAt) || 0;
    const existingIdx = deduped.findIndex((existing) => {
      const exMsg = existing.message.trim().toLowerCase();
      const exAuthor = (existing.guestUid || existing.firebaseUid || existing.displayName || '')
        .trim()
        .toLowerCase();
      const exMs = Date.parse(existing.createdAt) || 0;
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
  getAdminToken: (forceRefresh?: boolean) => Promise<string | null>;
  guestSessionTokenRef: MutableRefObject<string | null>;
}

export function useUserRealtimeSync({
  getGuestToken,
  getAdminToken,
  guestSessionTokenRef,
}: UseUserRealtimeSyncOptions) {
  const guestUser = useAuthStore((s) => s.guestUser);
  const hasFirebaseSession = useAuthStore((s) => s.hasFirebaseSession);
  const mySiteFeedback = useAuthStore((s) => s.mySiteFeedback);
  const setHasUnreadReply = useAuthStore((s) => s.setHasUnreadReply);
  const setUnreadChatMentionsCount = useAuthStore((s) => s.setUnreadChatMentionsCount);
  const setMySiteFeedback = useAuthStore((s) => s.setMySiteFeedback);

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
    let unsubscribeFs: () => void = () => {};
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
          const msgTime = Date.parse(msg.createdAt) || 0;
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
          const sorted = [...list].sort(
            (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
          );
          const latest = sorted[0];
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

      void checkApiMessages();
      pollTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void checkApiMessages();
        }
      }, 15000);

      void import('../utils/chatFirestore.ts')
        .then(({ prewarmChatFirestore, subscribeGlobalChatMessages }) => {
          if (!active) return () => {};
          prewarmChatFirestore();
          return subscribeGlobalChatMessages({
            limitCount: 30,
            onMessages: (fsMessages) => {
              evaluateMessages(fsMessages);
            },
            onError: () => {
              // REST API polling is already active as a fallback & companion source
            },
          });
        })
        .then((unsub) => {
          if (!active) {
            unsub();
          } else {
            unsubscribeFs = unsub;
          }
        })
        .catch(() => {
          // REST API polling handles non-Firestore clients
        });
    };

    if (typeof window !== 'undefined' && typeof (window as any).requestIdleCallback === 'function') {
      idleHandle = (window as any).requestIdleCallback(
        () => {
          if (active) runChatSub();
        },
        { timeout: 4000 }
      );
    } else {
      idleHandle = window.setTimeout(() => {
        if (active) runChatSub();
      }, 1500) as any;
    }

    return () => {
      active = false;
      if (
        typeof window !== 'undefined' &&
        typeof (window as any).cancelIdleCallback === 'function' &&
        typeof idleHandle === 'number'
      ) {
        (window as any).cancelIdleCallback(idleHandle);
      } else if (idleHandle !== null) {
        window.clearTimeout(idleHandle as number);
      }
      unsubscribeFs();
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
      }
      if (ghostDismissTimerRef.current !== null) {
        window.clearTimeout(ghostDismissTimerRef.current);
        ghostDismissTimerRef.current = null;
      }
    };
  }, [
    guestUser?.uid,
    guestUser?.firebaseUid,
    guestUser?.displayName,
    chatOpen,
    getGuestToken,
    guestSessionTokenRef,
    setHasUnreadReply,
    setUnreadChatMentionsCount,
  ]);

  useEffect(() => {
    if (!guestUser?.uid && chatOpen) {
      setChatOpen(false);
    }
  }, [guestUser?.uid, chatOpen, setChatOpen]);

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

  // Sync user's own site feedback & unread admin replies (Firestore realtime + API polling)
  useEffect(() => {
    let active = true;
    let unsubscribeFs = () => {};

    const syncFromApi = async () => {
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

    void syncFromApi();

    const fbUid = guestUser?.firebaseUid;
    if (hasFirebaseSession && fbUid) {
      void import('../utils/feedbackFirestore.ts')
        .then(({ subscribeUserSiteFeedback }) => {
          if (!active) return () => {};
          return subscribeUserSiteFeedback({
            firebaseUid: fbUid,
            onItems: (fsItems) => {
              if (!active) return;
              setMySiteFeedback((prev) => mergeSiteFeedbackLists(fsItems, prev));
            },
          });
        })
        .then((unsub) => {
          if (active) {
            unsubscribeFs = unsub;
          } else {
            unsub();
          }
        })
        .catch(() => {});
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncFromApi();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (document.visibilityState === 'visible') {
        void syncFromApi();
      }
    }, 45000);

    return () => {
      active = false;
      unsubscribeFs();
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

  const isAdmin = useAuthStore((s) => s.isAdmin);
  const setUnreadDonationsCount = useUiStore((s) => s.setUnreadDonationsCount);
  const setAdminDonationNotification = useUiStore((s) => s.setAdminDonationNotification);
  const unreadDonationsCount = useUiStore((s) => s.unreadDonationsCount);

  useEffect(() => {
    if (!isAdmin) {
      setUnreadDonationsCount(0);
      setAdminDonationNotification(null);
      return;
    }
    let active = true;

    const checkDonations = async () => {
      try {
        const res = await fetch('/api/leaderboard', { cache: 'no-store' });
        if (!active || !res.ok) return;
        const data = (await res.json()) as { donors?: Array<{ id: string; displayName: string; amountUah: number }> };
        if (!active || !Array.isArray(data.donors) || data.donors.length === 0) return;

        const latest = data.donors[0];
        const lastSeenId = localStorage.getItem('dankiv_last_seen_donation_id');

        if (!lastSeenId) {
          localStorage.setItem('dankiv_last_seen_donation_id', latest.id);
          return;
        }

        if (latest.id !== lastSeenId) {
          let unreadCount = 0;
          for (const d of data.donors) {
            if (d.id === lastSeenId) break;
            unreadCount++;
          }
          if (unreadCount > 0) {
            setUnreadDonationsCount(unreadCount);
            const notifiedId = localStorage.getItem('dankiv_notified_donation_id');
            if (latest.id !== notifiedId) {
              localStorage.setItem('dankiv_notified_donation_id', latest.id);
              setAdminDonationNotification({
                id: latest.id,
                donorName: latest.displayName,
                amountUah: latest.amountUah,
                message: (latest as any).message,
                donatedAt: (latest as any).donatedAt || new Date().toISOString(),
              });
              if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
                try {
                  new Notification('Новий донат! ☕', {
                    body: `${latest.displayName} підтримав(ла) проєкт на ${latest.amountUah} ₴`,
                    icon: '/pwa-192x192.png',
                  });
                } catch {}
              }
            }
          }
        }
      } catch {}
    };

    void checkDonations();
    const interval = window.setInterval(checkDonations, 25000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [isAdmin, setUnreadDonationsCount]);

  // Admin notification bell polling (Prose = yellow, Store = red, Submissions = white)
  useEffect(() => {
    const {
      setAdminNotificationsState,
      clearAdminNotificationsState,
    } = useUiStore.getState();

    if (!isAdmin) {
      clearAdminNotificationsState();
      return;
    }

    let active = true;
    const syncAdminNotifications = async () => {
      try {
        const token = await getAdminToken().catch(() => null);
        if (!active || !token) return;
        const res = await fetch('/api/author/notifications', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        if (!active || !res.ok) return;
        const data = (await res.json()) as AdminNotificationsResponse;
        if (active && Array.isArray(data.notifications)) {
          setAdminNotificationsState(data);
        }
      } catch {
        // Ignore transient polling failures
      }
    };

    void syncAdminNotifications();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncAdminNotifications();
      }
    };
    const onCustomRefresh = () => {
      void syncAdminNotifications();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('dankiv:refresh-notifications', onCustomRefresh);
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void syncAdminNotifications();
      }
    }, 20000);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('dankiv:refresh-notifications', onCustomRefresh);
      window.clearInterval(interval);
    };
  }, [isAdmin, getAdminToken]);

  // User notification bell polling (Admin replies on submitted works & feedback proposals)
  useEffect(() => {
    const {
      setUserNotificationsState,
      clearUserNotificationsState,
    } = useUiStore.getState();

    if (isAdmin) {
      clearUserNotificationsState();
      return;
    }

    let active = true;
    const syncUserNotifications = async () => {
      try {
        const token = guestUser?.uid ? await getGuestToken().catch(() => null) : null;
        const headers: Record<string, string> = {
          'X-Feedback-Client-Id': getOrCreateFeedbackClientId(),
        };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const res = await fetch('/api/user/notifications', {
          credentials: 'include',
          headers,
          cache: 'no-store',
        });
        if (!active || !res.ok) return;
        const data = (await res.json()) as UserNotificationsResponse;
        if (active && Array.isArray(data.notifications)) {
          setUserNotificationsState(data);
        }
      } catch {
        // Ignore transient polling failures
      }
    };

    void syncUserNotifications();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncUserNotifications();
      }
    };
    const onCustomRefresh = () => {
      void syncUserNotifications();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('dankiv:refresh-notifications', onCustomRefresh);
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void syncUserNotifications();
      }
    }, 25000);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('dankiv:refresh-notifications', onCustomRefresh);
      window.clearInterval(interval);
    };
  }, [isAdmin, guestUser?.uid, guestUser?.firebaseUid, getGuestToken]);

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

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let active = true;
    let idleHandle: number | null = null;
    let loadHandlerAttached = false;

    const runPrewarm = () => {
      if (!active) return;
      void import('../utils/chatFirestore.ts')
        .then(({ prewarmChatFirestore }) => {
          if (active) prewarmChatFirestore();
        })
        .catch(() => {});
      void testFirestoreConnection();
    };

    const scheduleIdlePrewarm = () => {
      if (!active) return;
      if (typeof (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback === 'function') {
        idleHandle = (window as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback(
          runPrewarm,
          { timeout: 2500 }
        );
      } else {
        idleHandle = window.setTimeout(runPrewarm, 1200);
      }
    };

    if (document.readyState === 'complete') {
      scheduleIdlePrewarm();
    } else {
      loadHandlerAttached = true;
      window.addEventListener('load', scheduleIdlePrewarm, { once: true });
    }

    return () => {
      active = false;
      if (loadHandlerAttached) {
        window.removeEventListener('load', scheduleIdlePrewarm);
      }
      if (
        typeof window !== 'undefined' &&
        'cancelIdleCallback' in window &&
        typeof idleHandle === 'number'
      ) {
        window.cancelIdleCallback(idleHandle);
      } else if (idleHandle !== null) {
        window.clearTimeout(idleHandle);
      }
    };
  }, []);

  return {
    unreadFeedbackRepliesCount,
    unreadDonationsCount,
    handleOpenChatModal,
  };
}
