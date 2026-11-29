import { useCallback, useEffect, useMemo, type MutableRefObject } from 'react';
import { testFirestoreConnection } from '../firebase.ts';
import { getOrCreateFeedbackClientId, useAuthStore } from '../store/useAuthStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import type { FeedbackRecord, GlobalChatMessage } from '../types.ts';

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
  const setMySiteFeedback = useAuthStore((s) => s.setMySiteFeedback);

  const chatOpen = useUiStore((s) => s.chatOpen);
  const setChatOpen = useUiStore((s) => s.setChatOpen);

  // Unread reply indicator polling / Firestore subscription
  useEffect(() => {
    if (!guestUser?.uid || chatOpen) {
      setHasUnreadReply(false);
      return;
    }
    let active = true;
    let unsubscribeFs: () => void = () => {};
    let fallbackTimer: number | null = null;
    let idleHandle: number | null = null;

    const runChatSub = () => {
      if (!active) return;

      const ownUids = new Set(
        [guestUser.uid, guestUser.firebaseUid].filter((v): v is string => Boolean(v))
      );

      const evaluateMessages = (list: GlobalChatMessage[]) => {
        if (!active) return;
        const lastReadTime = Number(localStorage.getItem('dankiv_last_read_chat_reply') || '0');
        const hasUnread = list.some((msg) => {
          if (!msg.replyTo) return false;
          if (!ownUids.has(msg.replyTo.authorUid)) return false;
          if (ownUids.has(msg.authorUid)) return false;
          const msgTime = new Date(msg.createdAt).getTime();
          return msgTime > lastReadTime;
        });
        setHasUnreadReply(hasUnread);

        // Ghost message preview for any new incoming message when chat is closed
        if (list.length > 0 && !chatOpen) {
          const sorted = [...list].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          const latest = sorted[0];
          if (latest && !ownUids.has(latest.authorUid)) {
            const seenGhostId = sessionStorage.getItem('dankiv_seen_ghost_msg_id');
            if (latest.id !== seenGhostId) {
              sessionStorage.setItem('dankiv_seen_ghost_msg_id', latest.id);
              useUiStore.getState().setLatestGhostMessage({
                authorName: latest.authorName || 'Читач',
                text: latest.text,
                id: latest.id,
              });
              window.setTimeout(() => {
                const current = useUiStore.getState().latestGhostMessage;
                if (current?.id === latest.id) {
                  useUiStore.getState().setLatestGhostMessage(null);
                }
              }, 7500);
            }
          }
        }
      };

      const startFallbackPoll = () => {
        if (fallbackTimer !== null) return;
        const checkReplies = async () => {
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
            // Ignore
          }
        };
        void checkReplies();
        fallbackTimer = window.setInterval(() => {
          if (document.visibilityState === 'hidden') return;
          if (document.visibilityState === 'visible') {
            void checkReplies();
          }
        }, 30000);
      };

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
              startFallbackPoll();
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
          if (active) startFallbackPoll();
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
      if (fallbackTimer !== null) {
        window.clearInterval(fallbackTimer);
      }
    };
  }, [
    guestUser?.uid,
    guestUser?.firebaseUid,
    chatOpen,
    getGuestToken,
    guestSessionTokenRef,
    setHasUnreadReply,
  ]);

  const handleOpenChatModal = useCallback(() => {
    setChatOpen(true);
    localStorage.setItem('dankiv_last_read_chat_reply', Date.now().toString());
    setHasUnreadReply(false);
  }, [setChatOpen, setHasUnreadReply]);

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
  const setAdminDonationNotification = useUiStore((s) => s.setAdminDonationNotification);
  const setUnreadDonationsCount = useUiStore((s) => s.setUnreadDonationsCount);
  const unreadDonationsCount = useUiStore((s) => s.unreadDonationsCount);

  useEffect(() => {
    if (!isAdmin) {
      setUnreadDonationsCount(0);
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
            setAdminDonationNotification({
              donorName: latest.displayName,
              amountUah: latest.amountUah,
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
      } catch {}
    };

    void checkDonations();
    const interval = window.setInterval(checkDonations, 25000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [isAdmin, setAdminDonationNotification, setUnreadDonationsCount]);

  useEffect(() => {
    if (!guestUser?.uid) return;
    const sendHeartbeat = async () => {
      if (document.visibilityState !== 'visible') return;
      const token = (await getGuestToken().catch(() => null)) || guestSessionTokenRef.current;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      fetch('/api/users/time-heartbeat', {
        method: 'POST',
        headers,
        body: JSON.stringify({ uid: guestUser.uid, seconds: 90 }),
      }).catch(() => {});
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
