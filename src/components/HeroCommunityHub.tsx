import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Coffee,
  ChevronDown,
  Flame,
  Pause,
  Pin,
  PinOff,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import {
  normalizeHomeMarqueeConfig,
  type ChatMessageAttachment,
  type ChatMetaState,
  type GlobalChatMessage,
  type GuestUser,
  type HomeMarqueeConfig,
  type Song,
  type UserLeaderboardResponse,
} from '../types.ts';
import { useAuthStore } from '../store/useAuthStore.ts';
import { useCatalogStore } from '../store/useCatalogStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import {
  CHAT_CACHE_UPDATED_EVENT,
  clearCachedGlobalChatState,
  getCachedGlobalChatState,
  prewarmChatFirestore,
  resolveSystemNewsKind,
  saveCachedGlobalChatState,
  subscribeGlobalChatMessages,
  type ChatAuthorMeta,
} from '../utils/chatFirestore.ts';
import {
  attachmentToPlayableSong,
  doesChatSongMatchActive,
  ensureCatalogItemReady,
  refreshCatalogForNewsMessageIfNeeded,
  resolveFullSongAttachment,
  resolveMessageSongAttachment,
} from '../utils/chatPlayback.ts';
import { shouldShowChatMessage, useChatSystemFilters } from '../utils/chatFeedSettings.ts';
import { triggerHapticFeedback } from '../utils/haptics.ts';
import { LEADERBOARD_REFRESH_EVENT } from '../utils/pendingPayments.ts';
import { getSectionUrl } from '../utils/urlRouting.ts';
import { fetchJsonWithRetry } from '../utils/safeFetchJson.ts';
import {
  ChatAvatar,
  formatMessageTime,
  renderHighlightedText,
  SystemNewsIcon,
} from './chat/chatHelpers.tsx';

interface HeroCommunityHubProps {
  guestUser: GuestUser;
  isAdmin: boolean;
  showNews?: boolean;
  showMarquee?: boolean;
  showChat?: boolean;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  getAdminToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onOpenLeaderboard: () => void;
  activePlayingSongId?: string | null;
  activePlayingSongUrl?: string | null;
  isSongPlaying?: boolean;
  onPlaySong?: (song: Song, playlist: Song[]) => void;
  onPauseSong?: () => void;
}

function formatPointsLabel(points: number): string {
  const abs = Math.abs(Math.round(points));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${abs} балів`;
  if (mod10 === 1) return `${abs} бал`;
  if (mod10 >= 2 && mod10 <= 4) return `${abs} бали`;
  return `${abs} балів`;
}

export const HeroCommunityHub = memo(function HeroCommunityHub({
  guestUser,
  isAdmin,
  showNews = true,
  showMarquee = true,
  showChat = true,
  getGuestToken,
  getAdminToken,
  onOpenLeaderboard,
  activePlayingSongId = null,
  activePlayingSongUrl = null,
  isSongPlaying = false,
  onPlaySong,
  onPauseSong,
}: HeroCommunityHubProps) {
  const chatModalOpen = useUiStore((s) => s.chatOpen);
  const setChatOpen = useUiStore((s) => s.setChatOpen);
  const setActiveSection = useUiStore((s) => s.setActiveSection);
  const setDeepLinkItemId = useUiStore((s) => s.setDeepLinkItemId);

  const initialCache = useMemo(() => getCachedGlobalChatState(), []);
  const [messages, setMessages] = useState<GlobalChatMessage[]>(initialCache.messages);
  const [chatMeta, setChatMeta] = useState<ChatMetaState>(() => initialCache.chatMeta ?? {});
  const [loadingChat, setLoadingChat] = useState(initialCache.messages.length === 0);
  const [chatError, setChatError] = useState<string | null>(null);
  const [newsOpen, setNewsOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const raw = localStorage.getItem('dankiv_hero_news_expanded_v1');
      if (raw === null) return true;
      return raw === 'true';
    } catch {
      return true;
    }
  });
  const setNewsOpenPersisted = useCallback((next: boolean) => {
    setNewsOpen(next);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('dankiv_hero_news_expanded_v1', next ? 'true' : 'false');
      } catch {
        // Ignore storage error
      }
    }
  }, []);
  const [newsHasMore, setNewsHasMore] = useState(false);
  const [loadingOlderNews, setLoadingOlderNews] = useState(false);
  const [newsMaxHeight, setNewsMaxHeight] = useState<number | null>(null);
  const [longPressMenuId, setLongPressMenuId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [chatFilters] = useChatSystemFilters();
  const heroMarqueeVisible = useUiStore((s) => s.heroMarqueeVisible);
  const hasUnreadReply = useAuthStore((s) => s.hasUnreadReply);
  const unreadChatMentionsCount = useAuthStore((s) => s.unreadChatMentionsCount);
  const hasChatUnread = !chatModalOpen && (hasUnreadReply || unreadChatMentionsCount > 0);

  const rawHomeMarquee = useCatalogStore(
    (s) => s.catalog?.homeMarquee ?? s.homeShell?.homeMarquee
  );
  const marqueeConfig = useMemo(
    () => normalizeHomeMarqueeConfig(rawHomeMarquee),
    [rawHomeMarquee]
  );

  const [topDonors, setTopDonors] = useState<UserLeaderboardResponse['donors']>([]);
  const [topActivity, setTopActivity] = useState<UserLeaderboardResponse['activity']>([]);
  const [shouldScrollMarquee, setShouldScrollMarquee] = useState(false);
  const [marqueeTrackWidth, setMarqueeTrackWidth] = useState(0);

  const marqueeContainerRef = useRef<HTMLDivElement | null>(null);
  const marqueeTrackRef = useRef<HTMLDivElement | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsAuthedRef = useRef(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const deletedIdsRef = useRef<Set<string>>(new Set());
  const firestoreKnownIdsRef = useRef<Set<string>>(new Set());
  const longPressTimerRef = useRef<number | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTriggeredRef = useRef(false);
  const authorMetaByUidRef = useRef<Record<string, ChatAuthorMeta>>(initialCache.authorMetaByUid);
  const chatMetaRef = useRef<ChatMetaState>(chatMeta);
  chatMetaRef.current = chatMeta;
  const messagesRefSnapshot = useRef<GlobalChatMessage[]>(initialCache.messages);
  messagesRefSnapshot.current = messages;

  const getGuestTokenRef = useRef(getGuestToken);
  getGuestTokenRef.current = getGuestToken;
  const getAdminTokenRef = useRef(getAdminToken);
  getAdminTokenRef.current = getAdminToken;

  const resolveToken = useCallback(
    async (preferAdminOrForce?: boolean): Promise<string | null> => {
      if (preferAdminOrForce && getAdminTokenRef.current) {
        const adminToken = await getAdminTokenRef.current(false).catch(() => null);
        if (adminToken) return adminToken;
      }
      const token = await getGuestTokenRef.current?.(Boolean(preferAdminOrForce)).catch(() => null);
      return token ?? useAuthStore.getState().guestSessionToken ?? null;
    },
    []
  );

  const scrollChatToBottom = useCallback(() => {
    const el = listContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const mergeIncomingMessages = useCallback(
    (
      incoming: GlobalChatMessage[],
      mode: 'merge' | 'server-latest' | 'server-full' | 'firestore' = 'merge'
    ) => {
      setMessages((prev) => {
        const byId = new Map<string, GlobalChatMessage>();
        const metaMap = authorMetaByUidRef.current;
        const incomingIds = new Set<string>();

        const captureAuthorMeta = (msg: GlobalChatMessage) => {
          if (!msg.authorUid || msg.isSystem || msg.authorUid === 'system_news') return;
          const prevMeta = metaMap[msg.authorUid] || {};
          const nextBadges = msg.authorBadges ?? prevMeta.badges;
          const nextDonor = msg.authorDonorText ?? prevMeta.donorText;
          const nextPhoto = msg.authorPhotoUrl ?? prevMeta.photoUrl;
          if (nextBadges || nextDonor || nextPhoto) {
            metaMap[msg.authorUid] = {
              ...(nextBadges ? { badges: nextBadges } : {}),
              ...(nextDonor ? { donorText: nextDonor } : {}),
              ...(nextPhoto ? { photoUrl: nextPhoto } : {}),
            };
          }
        };

        const enrichWithMeta = (msg: GlobalChatMessage): GlobalChatMessage => {
          if (msg.isSystem || msg.authorUid === 'system_news') return msg;
          const cachedMeta = msg.authorUid ? metaMap[msg.authorUid] : undefined;
          if (!cachedMeta) return msg;
          return {
            ...msg,
            ...(!msg.authorBadges && cachedMeta.badges ? { authorBadges: cachedMeta.badges } : {}),
            ...(!msg.authorDonorText && cachedMeta.donorText
              ? { authorDonorText: cachedMeta.donorText }
              : {}),
            ...(!msg.authorPhotoUrl && cachedMeta.photoUrl
              ? { authorPhotoUrl: cachedMeta.photoUrl }
              : {}),
          };
        };

        let oldestIncomingMs = Infinity;
        for (const rawMsg of incoming) {
          if (rawMsg?.id) {
            incomingIds.add(rawMsg.id);
            captureAuthorMeta(rawMsg);
            const ms = Date.parse(rawMsg.createdAt);
            if (Number.isFinite(ms) && ms < oldestIncomingMs) {
              oldestIncomingMs = ms;
            }
          }
        }

        if (mode === 'firestore') {
          const isWindowTruncated = incoming.length >= 60;
          for (const existing of prev) {
            if (!existing?.id || deletedIdsRef.current.has(existing.id)) continue;
            const existingMs = Date.parse(existing.createdAt) || 0;
            const isPending = pendingIdsRef.current.has(existing.id);
            const inWindow = incomingIds.has(existing.id);
            const olderThanWindow = isWindowTruncated && existingMs < oldestIncomingMs;
            const notOwnedByFirestoreSnapshot = !firestoreKnownIdsRef.current.has(existing.id);
            if (isPending || inWindow || olderThanWindow || notOwnedByFirestoreSnapshot) {
              captureAuthorMeta(existing);
              byId.set(existing.id, enrichWithMeta(existing));
            }
          }
          for (const knownId of Array.from(firestoreKnownIdsRef.current)) {
            if (incomingIds.has(knownId)) continue;
            const prevEntry = prev.find((p) => p.id === knownId);
            const prevMs = prevEntry ? Date.parse(prevEntry.createdAt) || 0 : 0;
            if (!isWindowTruncated || prevMs >= oldestIncomingMs) {
              firestoreKnownIdsRef.current.delete(knownId);
            }
          }
          for (const id of incomingIds) {
            firestoreKnownIdsRef.current.add(id);
          }
        } else {
          for (const existing of prev) {
            if (!existing?.id || deletedIdsRef.current.has(existing.id)) continue;
            if (mode === 'server-full' && !incomingIds.has(existing.id)) {
              if (!pendingIdsRef.current.has(existing.id)) continue;
            } else if (mode === 'server-latest' && !incomingIds.has(existing.id)) {
              const existingMs = Date.parse(existing.createdAt) || 0;
              if (!pendingIdsRef.current.has(existing.id) && existingMs >= oldestIncomingMs) {
                continue;
              }
            }
            captureAuthorMeta(existing);
            byId.set(existing.id, enrichWithMeta(existing));
          }
        }

        for (const rawMsg of incoming) {
          if (!rawMsg?.id || deletedIdsRef.current.has(rawMsg.id)) continue;
          const prevEntry = byId.get(rawMsg.id);
          const preserveExtras = mode === 'firestore' && Boolean(prevEntry);
          const mergedText =
            preserveExtras && prevEntry?.editedAt && !rawMsg.editedAt
              ? prevEntry.text
              : rawMsg.text;
          const resolvedAttachment = rawMsg.attachment ?? prevEntry?.attachment;
          const resolvedIsSystem = Boolean(
            rawMsg.isSystem || prevEntry?.isSystem || rawMsg.authorUid === 'system_news'
          );
          const resolvedKind = resolveSystemNewsKind({
            systemKind: rawMsg.systemKind ?? prevEntry?.systemKind,
            isSystem: resolvedIsSystem,
            authorUid: rawMsg.authorUid || prevEntry?.authorUid || '',
            text: mergedText,
            attachment: resolvedAttachment,
          });
          const merged: GlobalChatMessage = enrichWithMeta({
            ...rawMsg,
            ...(resolvedIsSystem ? { isSystem: true } : {}),
            ...(resolvedKind ? { systemKind: resolvedKind } : {}),
            text: mergedText,
            ...(rawMsg.editedAt ?? (preserveExtras ? prevEntry?.editedAt : undefined)
              ? { editedAt: rawMsg.editedAt ?? prevEntry?.editedAt }
              : {}),
            ...((rawMsg.reactions ?? (preserveExtras ? prevEntry?.reactions : undefined))
              ? { reactions: rawMsg.reactions ?? prevEntry?.reactions }
              : {}),
            ...(resolvedAttachment ? { attachment: resolvedAttachment } : {}),
            ...(rawMsg.authorPhotoUrl || prevEntry?.authorPhotoUrl
              ? { authorPhotoUrl: rawMsg.authorPhotoUrl || prevEntry?.authorPhotoUrl }
              : {}),
            ...(rawMsg.authorBadges || prevEntry?.authorBadges
              ? { authorBadges: rawMsg.authorBadges || prevEntry?.authorBadges }
              : {}),
            ...(rawMsg.authorDonorText || prevEntry?.authorDonorText
              ? { authorDonorText: rawMsg.authorDonorText || prevEntry?.authorDonorText }
              : {}),
          });
          byId.set(rawMsg.id, merged);
          pendingIdsRef.current.delete(rawMsg.id);
        }

        const sorted = Array.from(byId.values())
          .sort((a, b) => {
            const ta = Date.parse(a.createdAt) || 0;
            const tb = Date.parse(b.createdAt) || 0;
            if (ta !== tb) return ta - tb;
            return a.id.localeCompare(b.id);
          })
          .slice(-250);

        saveCachedGlobalChatState(sorted, metaMap, chatMetaRef.current);
        return sorted;
      });
    },
    []
  );

  const mergeIncomingRef = useRef(mergeIncomingMessages);
  mergeIncomingRef.current = mergeIncomingMessages;

  useEffect(() => {
    if (!showNews) return;
    if (chatModalOpen) {
      const syncFromCache = () => {
        const cached = getCachedGlobalChatState();
        setMessages(cached.messages);
        if (cached.chatMeta) {
          chatMetaRef.current = cached.chatMeta;
          setChatMeta(cached.chatMeta);
        }
        setLoadingChat(false);
      };
      const initial = getCachedGlobalChatState();
      if (initial.messages.length > 0) {
        setMessages(initial.messages);
        if (initial.chatMeta) {
          chatMetaRef.current = initial.chatMeta;
          setChatMeta(initial.chatMeta);
        }
        setLoadingChat(false);
      }
      window.addEventListener(CHAT_CACHE_UPDATED_EVENT, syncFromCache);
      return () => {
        window.removeEventListener(CHAT_CACHE_UPDATED_EVENT, syncFromCache);
      };
    }

    const cached = getCachedGlobalChatState();
    if (cached.messages.length > 0) {
      setMessages(cached.messages);
      setLoadingChat(false);
    }

    let unmounted = false;
    let attempt = 0;
    let unsubscribeFirestore: () => void = () => {};
    prewarmChatFirestore();

    void subscribeGlobalChatMessages({
      limitCount: 60,
      onConnected: () => {
        if (!unmounted) setLoadingChat(false);
      },
      onMessages: (fsMessages) => {
        if (unmounted) return;
        setLoadingChat(false);
        mergeIncomingRef.current(fsMessages, 'firestore');
        if (shouldAutoScrollRef.current) {
          window.requestAnimationFrame(scrollChatToBottom);
        }
      },
      onError: () => {},
    }).then((unsub) => {
      if (unmounted) {
        unsub();
      } else {
        unsubscribeFirestore = unsub;
      }
    });

    const fetchSnapshot = async () => {
      try {
        const headers: Record<string, string> = {};
        const token = await resolveToken();
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const res = await fetch('/api/chat/messages', { headers, cache: 'no-store' });
        if (!res.ok || unmounted) return;
        const json = (await res.json()) as {
          messages?: GlobalChatMessage[];
          hasMore?: boolean;
          onlineCount?: number;
          chatMeta?: ChatMetaState;
        };
        if (unmounted) return;
        setNewsHasMore(Boolean(json.hasMore));
        if (Array.isArray(json.messages)) {
          mergeIncomingRef.current(
            json.messages,
            json.hasMore ? 'server-latest' : 'server-full'
          );
        }
        if (json.chatMeta) {
          chatMetaRef.current = json.chatMeta;
          setChatMeta(json.chatMeta);
          saveCachedGlobalChatState(
            messagesRefSnapshot.current,
            authorMetaByUidRef.current,
            json.chatMeta
          );
        }
      } catch {
        // Ignore transient network errors
      } finally {
        if (!unmounted) {
          setLoadingChat(false);
          if (shouldAutoScrollRef.current) {
            window.requestAnimationFrame(scrollChatToBottom);
          }
        }
      }
    };

    void fetchSnapshot();

    const connectWs = () => {
      if (unmounted) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${protocol}//${window.location.host}/ws/chat`);
      wsRef.current = socket;
      wsAuthedRef.current = false;

      socket.onopen = () => {
        if (unmounted) {
          socket.close();
          return;
        }
        attempt = 0;
        void resolveToken().then((token) => {
          if (unmounted || socket.readyState !== WebSocket.OPEN) return;
          socket.send(JSON.stringify({ type: 'auth', token: token || '' }));
        });

        if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
        pingTimerRef.current = window.setInterval(() => {
          if (document.visibilityState === 'hidden') return;
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25000);
      };

      socket.onmessage = (event) => {
        if (unmounted) return;
        try {
          const payload = JSON.parse(event.data as string) as {
            type?: string;
            messages?: GlobalChatMessage[];
            hasMore?: boolean;
            message?: GlobalChatMessage;
            chatMeta?: ChatMetaState;
            homeMarquee?: HomeMarqueeConfig;
            clientMessageId?: string;
            id?: string;
            reactions?: Record<string, string[]>;
            onlineCount?: number;
            authenticated?: boolean;
            error?: string;
          };

          if (payload.type === 'site:marquee' && payload.homeMarquee) {
            useCatalogStore.getState().updateHomeFields({
              homeMarquee: normalizeHomeMarqueeConfig(payload.homeMarquee),
            });
            return;
          }

          if (payload.type === 'chat:init' || payload.type === 'chat:refresh') {
            if (Array.isArray(payload.messages)) {
              mergeIncomingRef.current(
                payload.messages,
                payload.hasMore ? 'server-latest' : 'server-full'
              );
              setLoadingChat(false);
              if (shouldAutoScrollRef.current) {
                window.requestAnimationFrame(scrollChatToBottom);
              }
            }
            if (payload.chatMeta) {
              chatMetaRef.current = payload.chatMeta;
              setChatMeta(payload.chatMeta);
            }
            if (payload.homeMarquee) {
              useCatalogStore.getState().updateHomeFields({
                homeMarquee: normalizeHomeMarqueeConfig(payload.homeMarquee),
              });
            }
            return;
          }

          if (payload.type === 'chat:auth') {
            wsAuthedRef.current = Boolean(payload.authenticated);
            return;
          }

          if (payload.type === 'chat:meta' && payload.chatMeta) {
            chatMetaRef.current = payload.chatMeta;
            setChatMeta(payload.chatMeta);
            saveCachedGlobalChatState(
              messagesRefSnapshot.current,
              authorMetaByUidRef.current,
              payload.chatMeta
            );
            return;
          }

          if (payload.type === 'chat:cleared') {
            deletedIdsRef.current.clear();
            pendingIdsRef.current.clear();
            setMessages([]);
            setLongPressMenuId(null);
            setConfirmDeleteId(null);
            const nextMeta: ChatMetaState = payload.chatMeta || {
              pinnedMessage: null,
              slowModeSeconds: chatMetaRef.current.slowModeSeconds || 0,
              adminOnly: Boolean(chatMetaRef.current.adminOnly),
            };
            chatMetaRef.current = nextMeta;
            setChatMeta(nextMeta);
            clearCachedGlobalChatState(nextMeta);
            return;
          }

          if (payload.type === 'chat:message' && payload.message) {
            pendingIdsRef.current.delete(payload.message.id);
            if (payload.clientMessageId) {
              pendingIdsRef.current.delete(payload.clientMessageId);
            }
            refreshCatalogForNewsMessageIfNeeded(payload.message);
            mergeIncomingRef.current([payload.message], 'merge');
            setChatError(null);
            if (shouldAutoScrollRef.current) {
              window.requestAnimationFrame(scrollChatToBottom);
            }
            return;
          }

          if (payload.type === 'chat:edited' && payload.message) {
            mergeIncomingRef.current([payload.message], 'merge');
            return;
          }

          if (payload.type === 'chat:reacted' && payload.id) {
            const nextReactions = payload.reactions || {};
            setMessages((prev) => {
              const next = prev.map((msg) =>
                msg.id === payload.id
                  ? {
                      ...msg,
                      ...(Object.keys(nextReactions).length > 0
                        ? { reactions: nextReactions }
                        : { reactions: undefined }),
                    }
                  : msg
              );
              saveCachedGlobalChatState(next, authorMetaByUidRef.current);
              return next;
            });
            return;
          }

          if (payload.type === 'chat:deleted' && payload.id) {
            deletedIdsRef.current.add(payload.id);
            pendingIdsRef.current.delete(payload.id);
            firestoreKnownIdsRef.current.delete(payload.id);
            if (chatMetaRef.current?.pinnedMessage?.id === payload.id) {
              const nextMeta: ChatMetaState = { ...chatMetaRef.current, pinnedMessage: null };
              chatMetaRef.current = nextMeta;
              setChatMeta(nextMeta);
            }
            setMessages((prev) => {
              const next = prev.filter((msg) => msg.id !== payload.id);
              saveCachedGlobalChatState(next, authorMetaByUidRef.current, chatMetaRef.current);
              return next;
            });
            return;
          }

          if (payload.type === 'chat:error' && payload.error) {
            setChatError(payload.error);
          }
        } catch {
          // Ignore malformed frame
        }
      };

      socket.onclose = () => {
        if (pingTimerRef.current) {
          window.clearInterval(pingTimerRef.current);
          pingTimerRef.current = null;
        }
        if (wsRef.current === socket) {
          wsRef.current = null;
          wsAuthedRef.current = false;
        }
        if (unmounted) return;
        attempt += 1;
        const delayMs = Math.min(8000, 800 * Math.pow(1.5, Math.min(attempt, 5)));
        reconnectTimerRef.current = window.setTimeout(connectWs, delayMs);
      };

      socket.onerror = () => {
        socket.close();
      };
    };

    connectWs();

    return () => {
      unmounted = true;
      unsubscribeFirestore();
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (pingTimerRef.current) {
        window.clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [showNews, chatModalOpen, resolveToken, scrollChatToBottom]);

  // Fetch Top Donors and Top Activity for the semi-transparent marquee above news
  const fetchMarqueeData = useCallback(async () => {
    if (!heroMarqueeVisible) return;
    try {
      const token = await resolveToken();
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const result = await fetchJsonWithRetry<UserLeaderboardResponse>('/api/leaderboard', {
        headers,
        credentials: 'include',
        cache: 'no-store',
        retries: 1,
      });
      if (result.ok && result.data) {
        if (Array.isArray(result.data.donors)) {
          setTopDonors(result.data.donors.slice(0, 20));
        }
        if (Array.isArray(result.data.activity)) {
          setTopActivity(result.data.activity.slice(0, 3));
        }
      }
    } catch {
      // Ignore transient leaderboard fetch failures for optional marquee
    }
  }, [heroMarqueeVisible, resolveToken]);

  useEffect(() => {
    if (!heroMarqueeVisible) return;
    void fetchMarqueeData();
    const onRefresh = () => {
      void fetchMarqueeData();
    };
    window.addEventListener(LEADERBOARD_REFRESH_EVENT, onRefresh);
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchMarqueeData();
      }
    }, 30000);
    return () => {
      window.removeEventListener(LEADERBOARD_REFRESH_EVENT, onRefresh);
      window.clearInterval(interval);
    };
  }, [fetchMarqueeData, heroMarqueeVisible]);

  const handleTogglePin = useCallback(
    async (msg?: GlobalChatMessage | null) => {
      if (!isAdmin) return;
      const isClear = !msg || chatMetaRef.current.pinnedMessage?.id === msg.id;
      setLongPressMenuId(null);
      try {
        const token = await resolveToken(true);
        if (!token) return;
        const res = await fetch('/api/chat/pin', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(isClear ? { clear: true } : { messageId: msg.id }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          chatMeta?: ChatMetaState;
          error?: string;
        };
        if (!res.ok) {
          setChatError(data.error || 'Не вдалося оновити закріплення.');
          return;
        }
        if (data.chatMeta) {
          chatMetaRef.current = data.chatMeta;
          setChatMeta(data.chatMeta);
        }
      } catch {
        setChatError('Помилка мережі при закріпленні.');
      }
    },
    [isAdmin, resolveToken]
  );

  const handleDeleteMessage = useCallback(
    async (id: string) => {
      if (confirmDeleteId !== id) {
        setConfirmDeleteId(id);
        return;
      }
      setConfirmDeleteId(null);
      setLongPressMenuId(null);
      setChatError(null);
      deletedIdsRef.current.add(id);
      pendingIdsRef.current.delete(id);

      const previousSnapshot = messagesRefSnapshot.current;
      setMessages((prev) => {
        const next = prev.filter((m) => m.id !== id);
        saveCachedGlobalChatState(next, authorMetaByUidRef.current, chatMetaRef.current);
        return next;
      });

      try {
        const token = await resolveToken(isAdmin);
        if (!token) {
          deletedIdsRef.current.delete(id);
          setMessages(previousSnapshot);
          saveCachedGlobalChatState(previousSnapshot, authorMetaByUidRef.current, chatMetaRef.current);
          setChatError('Потрібна авторизація для видалення.');
          return;
        }
        if (token) {
          const res = await fetch(`/api/chat/messages/${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          });
          if (!res.ok) {
            const errData = (await res.json().catch(() => ({}))) as { error?: string };
            deletedIdsRef.current.delete(id);
            setMessages(previousSnapshot);
            saveCachedGlobalChatState(previousSnapshot, authorMetaByUidRef.current, chatMetaRef.current);
            setChatError(errData.error || 'Не вдалося видалити повідомлення.');
          }
        }
      } catch {
        deletedIdsRef.current.delete(id);
        setMessages(previousSnapshot);
        saveCachedGlobalChatState(previousSnapshot, authorMetaByUidRef.current, chatMetaRef.current);
        setChatError('Не вдалося видалити повідомлення.');
      }
    },
    [confirmDeleteId, isAdmin, resolveToken]
  );

  const cancelMessageLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  }, []);

  const openMessageActionMenu = useCallback((msg: GlobalChatMessage) => {
    setLongPressMenuId(msg.id);
    setConfirmDeleteId(null);
  }, []);

  const handleMessagePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, msg: GlobalChatMessage) => {
      if (!isAdmin) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      const isNews = Boolean(msg.isSystem || msg.authorUid === 'system_news');
      if (
        target?.closest('button, a, input, textarea') &&
        !(isNews && target.closest('[data-chat-news-content]'))
      ) return;

      cancelMessageLongPress();
      longPressTriggeredRef.current = false;
      longPressOriginRef.current = { x: e.clientX, y: e.clientY };
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        longPressOriginRef.current = null;
        longPressTriggeredRef.current = true;
        triggerHapticFeedback(14);
        openMessageActionMenu(msg);
      }, 420);
    },
    [cancelMessageLongPress, isAdmin, openMessageActionMenu]
  );

  const handleMessagePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!longPressOriginRef.current || longPressTimerRef.current === null) return;
      const dx = Math.abs(e.clientX - longPressOriginRef.current.x);
      const dy = Math.abs(e.clientY - longPressOriginRef.current.y);
      if (dx > 8 || dy > 8) {
        cancelMessageLongPress();
      }
    },
    [cancelMessageLongPress]
  );

  useEffect(() => cancelMessageLongPress, [cancelMessageLongPress]);

  useEffect(() => {
    if (!longPressMenuId && !confirmDeleteId) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setLongPressMenuId(null);
      setConfirmDeleteId(null);
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [confirmDeleteId, longPressMenuId]);

  const handlePlaySongAttachment = useCallback(
    (attachment: ChatMessageAttachment) => {
      if (attachment.type !== 'song') return;
      triggerHapticFeedback(12);
      if (
        isSongPlaying &&
        doesChatSongMatchActive(attachment, activePlayingSongId, activePlayingSongUrl)
      ) {
        onPauseSong?.();
        return;
      }

      const immediateSong = attachmentToPlayableSong(attachment, guestUser.uid);
      if (immediateSong) {
        onPlaySong?.(immediateSong, [immediateSong]);
        return;
      }

      void resolveFullSongAttachment(attachment, guestUser.uid).then((resolved) => {
        if (!resolved) return;
        const songItem = attachmentToPlayableSong(resolved, guestUser.uid);
        if (songItem) {
          onPlaySong?.(songItem, [songItem]);
        }
      });
    },
    [
      activePlayingSongId,
      activePlayingSongUrl,
      guestUser.uid,
      isSongPlaying,
      onPauseSong,
      onPlaySong,
    ]
  );

  const handleAttachmentClick = useCallback(
    (attachment: ChatMessageAttachment) => {
      if (attachment.type === 'song') {
        triggerHapticFeedback(12);
        const navigateToSong = (resolved: ChatMessageAttachment) => {
          const uiState = useUiStore.getState();
          const targetTab = resolved.collectionId ? 'collections' : 'all';
          uiState.setSongsWindowTab(targetTab);
          uiState.setSongsFocusTarget({
            songId: resolved.id,
            soundcloudUrl: resolved.soundcloudUrl || resolved.embedTargetUrl,
            collectionId: resolved.collectionId,
            tab: targetTab,
            nonce: Date.now(),
          });
          setActiveSection('songs');
          setDeepLinkItemId(null);
          window.history.pushState(null, '', getSectionUrl('songs'));
          window.scrollTo({ top: 0, behavior: 'smooth' });
        };

        if (attachment.soundcloudUrl || attachment.embedTargetUrl) {
          navigateToSong(attachment);
          return;
        }
        void resolveFullSongAttachment(attachment, guestUser.uid).then((resolved) => {
          if (resolved) {
            navigateToSong(resolved);
          } else {
            useUiStore.getState().setSongsWindowTab('all');
            setActiveSection('songs');
            setDeepLinkItemId(null);
            window.history.pushState(null, '', getSectionUrl('songs'));
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }
        });
        return;
      }
      if (attachment.type === 'song_collection') {
        triggerHapticFeedback(12);
        useUiStore.getState().setSongsWindowTab('collections');
        setActiveSection('songs');
        setDeepLinkItemId(null);
        window.history.pushState(null, '', getSectionUrl('songs'));
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (attachment.type === 'poem') {
        void ensureCatalogItemReady('poem', attachment.id);
        setActiveSection('poetry');
        setDeepLinkItemId(attachment.id);
        window.history.pushState(null, '', getSectionUrl('poetry', attachment.id));
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (attachment.type === 'prose') {
        void ensureCatalogItemReady('prose', attachment.id);
        setActiveSection('prose');
        setDeepLinkItemId(attachment.id);
        window.history.pushState(null, '', getSectionUrl('prose', attachment.id));
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (attachment.type === 'product') {
        void ensureCatalogItemReady('product', attachment.id);
        setActiveSection('store');
        setDeepLinkItemId(attachment.id);
        window.history.pushState(null, '', getSectionUrl('store', attachment.id));
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (attachment.type === 'blog') {
        void ensureCatalogItemReady('blog', attachment.id);
        setActiveSection('blog');
        setDeepLinkItemId(attachment.id);
        window.history.pushState(null, '', getSectionUrl('blog', attachment.id));
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
    },
    [guestUser.uid, setActiveSection, setDeepLinkItemId]
  );

  const handleChatScroll = useCallback(() => {
    const el = listContainerRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distanceToBottom < 48;
  }, []);

  const visibleMessages = useMemo(
    () =>
      messages.filter((msg) => {
        const isSystemMsg = Boolean(msg.isSystem || msg.authorUid === 'system_news');
        return isSystemMsg && shouldShowChatMessage(msg, chatFilters);
      }),
    [messages, chatFilters]
  );

  const loadOlderNews = useCallback(async () => {
    if (loadingOlderNews || !newsHasMore) return;
    const oldest = [...messages].sort(
      (a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0)
    )[0];
    if (!oldest) return;
    setLoadingOlderNews(true);
    try {
      const headers: Record<string, string> = {};
      const token = await resolveToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(
        `/api/chat/messages?limit=100&before=${encodeURIComponent(oldest.id)}`,
        { headers }
      );
      if (!response.ok) throw new Error('Не вдалося завантажити попередні новини.');
      const page = (await response.json()) as { messages?: GlobalChatMessage[]; hasMore?: boolean };
      if (Array.isArray(page.messages)) mergeIncomingRef.current(page.messages, 'merge');
      setNewsHasMore(Boolean(page.hasMore));
    } catch (error) {
      setChatError(error instanceof Error ? error.message : 'Не вдалося завантажити новини.');
    } finally {
      setLoadingOlderNews(false);
    }
  }, [loadingOlderNews, messages, newsHasMore, resolveToken]);

  const updateNewsViewportHeight = useCallback(() => {
    const container = listContainerRef.current;
    if (!container || !showNews || !newsOpen) {
      setNewsMaxHeight(null);
      return;
    }
    const items = Array.from(
      container.querySelectorAll<HTMLElement>('[data-news-item="true"]')
    );
    if (items.length === 0) {
      setNewsMaxHeight(null);
      return;
    }
    if (items.length <= 3 && !newsHasMore) {
      setNewsMaxHeight(null);
      return;
    }
    const targetItems = items.slice(-3);
    const firstItem = targetItems[0];
    const lastItem = targetItems[targetItems.length - 1];
    const span = Math.ceil(
      lastItem.getBoundingClientRect().bottom - firstItem.getBoundingClientRect().top
    );
    if (span <= 0) {
      setNewsMaxHeight(null);
      return;
    }
    const styles = window.getComputedStyle(container);
    const paddingBottom = parseFloat(styles.paddingBottom) || 4;
    const nextHeight = Math.min(420, span + Math.ceil(paddingBottom) + 2);
    setNewsMaxHeight((prev) => (prev === nextHeight ? prev : nextHeight));
  }, [newsHasMore, newsOpen, showNews]);

  useLayoutEffect(() => {
    updateNewsViewportHeight();
    const container = listContainerRef.current;
    if (!container || !showNews || !newsOpen) return;
    if (shouldAutoScrollRef.current) {
      container.scrollTop = container.scrollHeight;
    }
  }, [
    updateNewsViewportHeight,
    showNews,
    newsOpen,
    visibleMessages,
    loadingChat,
    longPressMenuId,
    confirmDeleteId,
  ]);

  useEffect(() => {
    const container = listContainerRef.current;
    if (!container || !showNews || !newsOpen) return;
    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => updateNewsViewportHeight();
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }
    const observer = new ResizeObserver(() => {
      updateNewsViewportHeight();
      if (shouldAutoScrollRef.current && listContainerRef.current) {
        listContainerRef.current.scrollTop = listContainerRef.current.scrollHeight;
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [updateNewsViewportHeight, showNews, newsOpen]);

  useEffect(() => {
    if (!showNews || !newsOpen) return;
    shouldAutoScrollRef.current = true;
    const raf = window.requestAnimationFrame(scrollChatToBottom);
    return () => window.cancelAnimationFrame(raf);
  }, [showNews, newsOpen, scrollChatToBottom]);

  // Combine Activity and Donors for the marquee items using admin marquee settings
  const marqueeItems = useMemo(() => {
    const list: Array<{
      key: string;
      text: string;
      rankPrefix?: string;
      displayName?: string;
      valueSuffix?: string;
      icon?: 'activity' | 'donation';
      isHeader?: boolean;
    }> = [];
    if (marqueeConfig.showActivity) {
      const activityList = topActivity.slice(0, marqueeConfig.activityLimit);
      if (activityList.length > 0) {
        list.push({
          key: 'act-header',
          text: marqueeConfig.activityTitle,
          icon: 'activity',
          isHeader: true,
        });
        for (const act of activityList) {
          const suffix = `· ${formatPointsLabel(act.points)}`;
          list.push({
            key: `act-${act.uid}`,
            text: `#${act.rank} ${act.displayName} ${suffix}`,
            rankPrefix: `#${act.rank}`,
            displayName: act.displayName,
            valueSuffix: suffix,
            icon: 'activity',
          });
        }
      }
    }
    if (marqueeConfig.showDonations) {
      const donorsList = topDonors.slice(0, marqueeConfig.donationsLimit);
      if (donorsList.length > 0) {
        list.push({
          key: 'don-header',
          text: marqueeConfig.donationsTitle,
          icon: 'donation',
          isHeader: true,
        });
        for (const don of donorsList) {
          const suffix = `· ${don.totalAmountUah.toLocaleString('uk-UA')} ₴`;
          list.push({
            key: `don-${don.id}`,
            text: `#${don.rank} ${don.displayName} ${suffix}`,
            rankPrefix: `#${don.rank}`,
            displayName: don.displayName,
            valueSuffix: suffix,
            icon: 'donation',
          });
        }
      }
    }
    return list;
  }, [
    topActivity,
    topDonors,
    marqueeConfig.showActivity,
    marqueeConfig.activityLimit,
    marqueeConfig.activityTitle,
    marqueeConfig.showDonations,
    marqueeConfig.donationsLimit,
    marqueeConfig.donationsTitle,
  ]);

  useEffect(() => {
    if (!marqueeConfig.enabled || !heroMarqueeVisible || marqueeItems.length === 0) {
      setShouldScrollMarquee(false);
      setMarqueeTrackWidth(0);
      return;
    }
    const containerEl = marqueeContainerRef.current;
    const trackEl = marqueeTrackRef.current;
    if (!containerEl || !trackEl) {
      setShouldScrollMarquee(false);
      setMarqueeTrackWidth(0);
      return;
    }

    const updateScrollState = () => {
      const containerWidth = containerEl.clientWidth;
      const trackWidth = trackEl.scrollWidth;
      setMarqueeTrackWidth(trackWidth);
      setShouldScrollMarquee(containerWidth > 0 && trackWidth > containerWidth + 2);
    };

    updateScrollState();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateScrollState);
      return () => window.removeEventListener('resize', updateScrollState);
    }

    const observer = new ResizeObserver(updateScrollState);
    observer.observe(containerEl);
    observer.observe(trackEl);
    return () => observer.disconnect();
  }, [
    marqueeConfig.enabled,
    marqueeConfig.fontSizePx,
    marqueeConfig.gapPx,
    marqueeConfig.showIcons,
    marqueeConfig.showRank,
    marqueeConfig.nameBold,
    heroMarqueeVisible,
    marqueeItems,
  ]);

  const effectiveSpeedPx = Math.max(15, Math.min(200, marqueeConfig.speed));
  const marqueeDurationSec =
    marqueeTrackWidth > 0
      ? Math.max(3, Number((marqueeTrackWidth / effectiveSpeedPx).toFixed(2)))
      : Math.max(8, Math.round((marqueeItems.length * 140) / effectiveSpeedPx));

  const marqueeMetaFontSize = Math.max(9, Math.round(marqueeConfig.fontSizePx * 0.85));
  const marqueeIconSize = Math.max(11, Math.round(marqueeConfig.fontSizePx * 1.15));

  const renderMarqueeItemContent = (item: (typeof marqueeItems)[number]) => {
    const headerColor =
      item.icon === 'donation'
        ? marqueeConfig.donationsHeaderColor || undefined
        : marqueeConfig.activityHeaderColor || undefined;
    const iconColor =
      item.icon === 'donation'
        ? marqueeConfig.donationsIconColor || marqueeConfig.donationsHeaderColor || undefined
        : marqueeConfig.activityIconColor || marqueeConfig.activityHeaderColor || undefined;

    return (
      <>
        {marqueeConfig.showIcons && item.isHeader && item.icon === 'donation' && (
          <Coffee
            style={{
              width: `${marqueeIconSize}px`,
              height: `${marqueeIconSize}px`,
              ...(iconColor ? { color: iconColor } : {}),
            }}
            className={`${iconColor ? '' : 'text-amber-600 dark:text-amber-300'} shrink-0`}
            aria-hidden="true"
          />
        )}
        {marqueeConfig.showIcons && item.isHeader && item.icon === 'activity' && (
          <Flame
            style={{
              width: `${marqueeIconSize}px`,
              height: `${marqueeIconSize}px`,
              ...(iconColor ? { color: iconColor } : {}),
            }}
            className={`${iconColor ? '' : 'text-amber-500 dark:text-amber-300'} shrink-0`}
            aria-hidden="true"
          />
        )}
        {item.displayName ? (
          <span className="inline-flex items-baseline gap-1.5">
            {marqueeConfig.showRank && (
              <span
                style={{
                  fontSize: `${marqueeMetaFontSize}px`,
                  ...(marqueeConfig.rankColor ? { color: marqueeConfig.rankColor } : {}),
                }}
                className={`font-semibold tabular-nums ${
                  marqueeConfig.rankColor ? '' : 'text-ink-muted/80 dark:text-zinc-400'
                }`}
              >
                {item.rankPrefix}
              </span>
            )}
            <span
              style={marqueeConfig.nameColor ? { color: marqueeConfig.nameColor } : undefined}
              className={`${marqueeConfig.nameBold ? 'font-semibold' : 'font-medium'} ${
                marqueeConfig.nameColor ? '' : 'text-ink dark:text-white'
              }`}
            >
              {item.displayName}
            </span>
            <span
              style={{
                fontSize: `${marqueeMetaFontSize}px`,
                ...(marqueeConfig.amountColor ? { color: marqueeConfig.amountColor } : {}),
              }}
              className={`font-medium tabular-nums ${
                marqueeConfig.amountColor ? '' : 'text-ink-muted/80 dark:text-zinc-400'
              }`}
            >
              {item.valueSuffix}
            </span>
          </span>
        ) : (
          <span
            style={{
              fontSize: `${marqueeMetaFontSize}px`,
              ...(headerColor ? { color: headerColor } : {}),
            }}
            className={
              item.isHeader
                ? `font-bold uppercase tracking-[0.11em] ${
                    headerColor
                      ? ''
                      : item.icon === 'donation' || item.icon === 'activity'
                        ? 'text-amber-700 dark:text-amber-300'
                        : 'text-ink-muted dark:text-zinc-400'
                  }`
                : 'font-medium text-ink-muted dark:text-zinc-400'
            }
          >
            {item.text}
          </span>
        )}
      </>
    );
  };

  const marqueeElement =
    marqueeItems.length > 0 ? (
      <button
        type="button"
        onClick={onOpenLeaderboard}
        aria-label="Рейтинг активності та донатів — відкрити повний список"
        title="Топ активності та донатів"
        style={
          marqueeConfig.backgroundColor
            ? { backgroundColor: marqueeConfig.backgroundColor }
            : undefined
        }
        className={`group/donors relative block w-full min-w-0 overflow-hidden text-left transition-opacity duration-200 hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600/50 cursor-pointer ${
          marqueeConfig.backgroundColor ? 'rounded-xl px-2.5 py-1' : 'bg-transparent py-0'
        }`}
      >
        <div
          ref={marqueeContainerRef}
          className={`relative w-full overflow-hidden ${
            shouldScrollMarquee
              ? '[mask-image:linear-gradient(to_right,transparent,black_3%,black_97%,transparent)] [-webkit-mask-image:linear-gradient(to_right,transparent,black_3%,black_97%,transparent)]'
              : ''
          }`}
        >
          <div
            style={
              {
                fontSize: `${marqueeConfig.fontSizePx}px`,
                ...(shouldScrollMarquee
                  ? {
                      '--donor-marquee-duration': `${marqueeDurationSec}s`,
                      animationDuration: `${marqueeDurationSec}s`,
                      gap: `${marqueeConfig.gapPx}px`,
                      paddingRight: `${marqueeConfig.gapPx}px`,
                    }
                  : {}),
              } as React.CSSProperties
            }
            className={`${
              shouldScrollMarquee
                ? `hero-donor-marquee ${
                    marqueeConfig.direction === 'right' ? 'hero-donor-marquee-right' : ''
                  } ${marqueeConfig.pauseOnHover ? 'hover:[animation-play-state:paused]' : ''}`
                : 'flex'
            } flex-nowrap w-max items-center text-ink-muted dark:text-parchment/75 whitespace-nowrap`}
          >
            <div
              ref={marqueeTrackRef}
              style={{ gap: `${marqueeConfig.gapPx}px` }}
              className="flex w-max shrink-0 items-center whitespace-nowrap"
            >
              {marqueeItems.map((item) => (
                <span key={`a-${item.key}`} className="inline-flex shrink-0 items-center gap-1.5 py-0.5">
                  {renderMarqueeItemContent(item)}
                </span>
              ))}
            </div>
            {shouldScrollMarquee && (
              <div
                aria-hidden="true"
                style={{ gap: `${marqueeConfig.gapPx}px` }}
                className="hero-donor-marquee-dup flex w-max shrink-0 items-center whitespace-nowrap"
              >
                {marqueeItems.map((item) => (
                  <span key={`b-${item.key}`} className="inline-flex shrink-0 items-center gap-1.5 py-0.5">
                    {renderMarqueeItemContent(item)}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </button>
    ) : null;

  const visibleMarqueeElement =
    marqueeConfig.enabled && showMarquee && heroMarqueeVisible ? marqueeElement : null;

  return (
    <div className="relative z-10 w-full max-w-5xl mx-auto px-3 sm:px-6 pt-3 sm:pt-4 pb-6 sm:pb-8">
      {!showNews && visibleMarqueeElement && (
        <div className="mb-1 min-h-[26px] flex items-center">{visibleMarqueeElement}</div>
      )}

      {showNews && (
        <div className="w-full flex flex-col">
          {visibleMarqueeElement && (
            <div className="mb-2 min-h-[26px] flex items-center">{visibleMarqueeElement}</div>
          )}

          {!newsOpen ? (
            <div className="w-full">
              <button
                type="button"
                onClick={() => {
                  triggerHapticFeedback(10);
                  setNewsOpenPersisted(true);
                }}
                aria-expanded={false}
                aria-label="Відкрити новини"
                className="relative inline-flex h-10 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-ink hover:bg-ink/[0.05] dark:text-paper dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                <span>Новини</span>
                <ChevronDown className="ml-1 h-4 w-4" />
              </button>
            </div>
          ) : (
            <div className="relative z-10 w-full animate-fadeIn py-2 sm:py-3">
              <div className="relative w-full max-w-4xl mx-auto overflow-hidden flex flex-col rounded-none border-0 bg-transparent shadow-none">
                {/* Site News Header */}
                <div className="px-3 sm:px-5 h-12 flex items-center justify-between gap-2 bg-transparent shrink-0">
                  <h2 className="text-sm font-bold text-ink dark:text-paper leading-tight">
                    Новини
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      triggerHapticFeedback(10);
                      setNewsOpenPersisted(false);
                    }}
                    aria-expanded={true}
                    aria-label="Згорнути новини"
                    title="Згорнути новини"
                    className="w-10 h-10 rounded-xl hover:bg-ink/[0.06] dark:hover:bg-white/10 flex items-center justify-center text-ink-muted dark:text-paper/75 hover:text-ink dark:hover:text-paper transition-colors cursor-pointer"
                  >
                    <ChevronDown className="w-5 h-5" />
                  </button>
                </div>

            {/* Pinned News Banner */}
            {chatMeta.pinnedMessage &&
              (chatMeta.pinnedMessage.isSystem ||
                chatMeta.pinnedMessage.authorUid === 'system_news') &&
              (() => {
                const pinnedMeta = chatMeta.pinnedMessage;
                const liveMsg = messages.find((m) => m.id === pinnedMeta.id);
                const pinnedMsg: GlobalChatMessage = liveMsg || {
                  id: pinnedMeta.id,
                  authorUid: pinnedMeta.authorUid || '',
                  authorName: pinnedMeta.authorName,
                  ...(pinnedMeta.authorPhotoUrl
                    ? { authorPhotoUrl: pinnedMeta.authorPhotoUrl }
                    : {}),
                  ...(pinnedMeta.authorBadges ? { authorBadges: pinnedMeta.authorBadges } : {}),
                  ...(pinnedMeta.authorDonorText
                    ? { authorDonorText: pinnedMeta.authorDonorText }
                    : {}),
                  ...(pinnedMeta.isAdmin ? { isAdmin: pinnedMeta.isAdmin } : {}),
                  ...(pinnedMeta.isSystem ? { isSystem: pinnedMeta.isSystem } : {}),
                  ...(pinnedMeta.systemKind ? { systemKind: pinnedMeta.systemKind } : {}),
                  text: pinnedMeta.text,
                  ...(pinnedMeta.editedAt ? { editedAt: pinnedMeta.editedAt } : {}),
                  ...(pinnedMeta.attachment ? { attachment: pinnedMeta.attachment } : {}),
                  ...(pinnedMeta.replyTo ? { replyTo: pinnedMeta.replyTo } : {}),
                  createdAt: pinnedMeta.createdAt || pinnedMeta.pinnedAt,
                };
                const isSystemMsg = Boolean(
                  pinnedMsg.isSystem || pinnedMsg.authorUid === 'system_news'
                );
                const pinnedSystemKind = resolveSystemNewsKind(pinnedMsg);
                const isOwn =
                  !isSystemMsg &&
                  Boolean(pinnedMsg.authorUid) &&
                  (pinnedMsg.authorUid === guestUser.uid ||
                    (Boolean(guestUser.firebaseUid) &&
                      pinnedMsg.authorUid === guestUser.firebaseUid));
                const isAdminMsg = Boolean(pinnedMsg.isAdmin) && !isSystemMsg;

                return (
                  <div className="px-2 sm:px-3 py-1.5 bg-transparent">
                    <div
                      onClick={() => {
                        const targetEl = document.getElementById(
                          `hero-chat-msg-${pinnedMsg.id}`
                        );
                        targetEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      }}
                      className={`group/pin relative flex items-start gap-2.5 min-w-0 rounded-xl px-2.5 py-2 transition-colors cursor-pointer ${
                        isOwn && !isAdminMsg
                          ? 'bg-ink/[0.025] hover:bg-ink/[0.045] dark:bg-white/[0.03] dark:hover:bg-white/[0.055]'
                          : 'hover:bg-ink/[0.035] dark:hover:bg-white/[0.035]'
                      }`}
                    >
                      {!isSystemMsg && pinnedMsg.authorUid ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            useUiStore.getState().setUserWorksTarget({
                              uid: pinnedMsg.authorUid,
                              displayName: pinnedMsg.authorName,
                              photoUrl: pinnedMsg.authorPhotoUrl,
                              badges: pinnedMsg.authorBadges,
                              isAdmin: isAdminMsg,
                            });
                          }}
                          title={`Опубліковані твори: ${pinnedMsg.authorName}`}
                          aria-label={`Переглянути опубліковані твори ${pinnedMsg.authorName}`}
                          className="w-7 h-7 sm:w-8 sm:h-8 rounded-full border border-ink/10 dark:border-white/10 flex items-center justify-center overflow-hidden shrink-0 mt-0.5 bg-ink/[0.06] dark:bg-night-elevated cursor-pointer hover:ring-2 hover:ring-pine/40 dark:hover:ring-silver/45 transition-all"
                        >
                          <ChatAvatar
                            photoUrl={pinnedMsg.authorPhotoUrl}
                            displayName={pinnedMsg.authorName}
                          />
                        </button>
                      ) : (
                        <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-full border border-ink/10 dark:border-white/10 flex items-center justify-center overflow-hidden shrink-0 mt-0.5 bg-ink/[0.06] dark:bg-night-elevated">
                          {isSystemMsg ? (
                            <SystemNewsIcon
                              kind={pinnedSystemKind}
                              className={`w-3.5 h-3.5 ${
                                pinnedSystemKind === 'literary_news'
                                  ? 'text-red-600 dark:text-red-400'
                                  : pinnedSystemKind === 'donation'
                                    ? 'text-ink dark:text-white'
                                    : 'text-ink-muted dark:text-parchment/80'
                              }`}
                            />
                          ) : (
                            <ChatAvatar
                              photoUrl={pinnedMsg.authorPhotoUrl}
                              displayName={pinnedMsg.authorName}
                            />
                          )}
                        </span>
                      )}

                      <div className="min-w-0 flex-1 space-y-1">
                        {!isSystemMsg && (
                          <div className="flex items-center justify-between gap-1.5 min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap leading-none min-w-0">
                              {pinnedMsg.authorUid ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    useUiStore.getState().setUserWorksTarget({
                                      uid: pinnedMsg.authorUid,
                                      displayName: pinnedMsg.authorName,
                                      photoUrl: pinnedMsg.authorPhotoUrl,
                                      badges: pinnedMsg.authorBadges,
                                      isAdmin: isAdminMsg,
                                    });
                                  }}
                                  title={`Опубліковані твори: ${pinnedMsg.authorName}`}
                                  className={`inline-flex items-center text-[13px] leading-none font-semibold truncate max-w-[180px] sm:max-w-[240px] hover:underline decoration-ink/35 dark:decoration-white/40 underline-offset-2 cursor-pointer text-left ${
                                    isOwn
                                      ? 'text-pine dark:text-paper'
                                      : 'text-pine-night dark:text-cream'
                                  }`}
                                >
                                  {pinnedMsg.authorName}
                                </button>
                              ) : (
                                <span
                                  className={`inline-flex items-center text-[13px] leading-none font-semibold truncate max-w-[180px] sm:max-w-[240px] ${
                                    isOwn
                                      ? 'text-pine dark:text-paper'
                                      : 'text-pine-night dark:text-cream'
                                  }`}
                                >
                                  {pinnedMsg.authorName}
                                </span>
                              )}
                              <span className="inline-flex items-center gap-0.5 text-xs leading-none text-amber-700 dark:text-amber-300 font-medium whitespace-nowrap shrink-0">
                                <Pin className="w-2.5 h-2.5" />
                                Закріплено
                              </span>
                              {pinnedMsg.createdAt && (
                                <span className="inline-flex items-center text-xs leading-none text-ink-muted/75 dark:text-parchment/60 tabular-nums whitespace-nowrap">
                                  {formatMessageTime(pinnedMsg.createdAt)}
                                  {pinnedMsg.editedAt ? ' · ред.' : ''}
                                </span>
                              )}
                            </div>

                            {isAdmin && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleTogglePin(null);
                                }}
                                aria-label="Відкріпити повідомлення"
                                title="Відкріпити"
                                className="w-7 h-7 rounded-lg text-ink-muted hover:text-pine-night hover:bg-ink/[0.06] dark:text-parchment/70 dark:hover:text-paper dark:hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        )}

                        {(() => {
                          const resolvedPinnedSongAttachment = isSystemMsg
                            ? resolveMessageSongAttachment(pinnedMsg, guestUser.uid)
                            : null;
                          const pinnedAttachment =
                            resolvedPinnedSongAttachment ?? pinnedMsg.attachment;
                          const isPinnedSong = pinnedAttachment?.type === 'song';
                          const isPinnedSongPlaying =
                            isPinnedSong &&
                            isSongPlaying &&
                            doesChatSongMatchActive(
                              pinnedAttachment,
                              activePlayingSongId,
                              activePlayingSongUrl
                            );

                          let bodyNode;
                          if (
                            isSystemMsg &&
                            ((pinnedAttachment && (pinnedAttachment.type as string) !== 'radio') ||
                              pinnedSystemKind === 'donation')
                          ) {
                            if (isPinnedSong && pinnedAttachment) {
                              bodyNode = (
                                <div className="flex items-baseline gap-1.5 flex-1 min-w-0">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handlePlaySongAttachment(pinnedAttachment);
                                    }}
                                    aria-label={
                                      isPinnedSongPlaying ? 'Пауза пісні' : 'Увімкнути пісню'
                                    }
                                    title={isPinnedSongPlaying ? 'Пауза' : 'Увімкнути пісню'}
                                    className={`self-center w-5 h-5 rounded-full inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                                      isPinnedSongPlaying
                                        ? 'bg-emerald-500/20 text-emerald-500 dark:text-emerald-400 hover:bg-emerald-500/30'
                                        : 'bg-ink/[0.07] dark:bg-white/10 text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-white hover:bg-ink/[0.12] dark:hover:bg-white/20'
                                    }`}
                                  >
                                    {isPinnedSongPlaying ? (
                                      <Pause className="w-2.5 h-2.5 fill-current" />
                                    ) : (
                                      <Play className="w-2.5 h-2.5 fill-current ml-0.5" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleAttachmentClick(pinnedAttachment);
                                    }}
                                    title="Перейти до пісні"
                                    className={`flex-1 min-w-0 text-left text-[13px] sm:text-sm leading-snug break-words whitespace-pre-wrap transition-colors cursor-pointer ${
                                      pinnedSystemKind === 'literary_news'
                                        ? 'text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 decoration-red-500/40'
                                        : pinnedSystemKind === 'donation'
                                          ? 'font-medium text-ink dark:text-white hover:text-pine-night dark:hover:text-white decoration-ink/35 dark:decoration-white/45'
                                          : 'text-ink-muted dark:text-parchment/75 hover:text-ink dark:hover:text-paper decoration-ink/30 dark:decoration-white/35'
                                    } hover:underline underline-offset-2`}
                                  >
                                    {renderHighlightedText(
                                      pinnedMsg.text,
                                      '',
                                      guestUser.displayName
                                    )}
                                  </button>
                                </div>
                              );
                            } else {
                              bodyNode = (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (
                                      pinnedAttachment &&
                                      (pinnedAttachment.type as string) !== 'radio'
                                    ) {
                                      handleAttachmentClick(pinnedAttachment);
                                    } else {
                                      onOpenLeaderboard();
                                    }
                                  }}
                                  className={`block w-full flex-1 min-w-0 text-left text-[13px] sm:text-sm leading-snug break-words whitespace-pre-wrap transition-colors cursor-pointer ${
                                    pinnedSystemKind === 'literary_news'
                                      ? 'text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 decoration-red-500/40'
                                      : pinnedSystemKind === 'donation'
                                        ? 'font-medium text-ink dark:text-white hover:text-pine-night dark:hover:text-white decoration-ink/35 dark:decoration-white/45'
                                        : 'text-ink-muted dark:text-parchment/75 hover:text-ink dark:hover:text-paper decoration-ink/30 dark:decoration-white/35'
                                  } hover:underline underline-offset-2`}
                                >
                                  {renderHighlightedText(pinnedMsg.text, '', guestUser.displayName)}
                                </button>
                              );
                            }
                          } else {
                            bodyNode = (
                              <p
                                className={`flex-1 min-w-0 text-[13px] sm:text-sm leading-snug ${
                                  pinnedSystemKind === 'literary_news'
                                    ? 'text-red-600 dark:text-red-400'
                                    : pinnedSystemKind === 'donation'
                                      ? 'font-medium text-ink dark:text-white'
                                      : 'text-ink-muted dark:text-parchment/75'
                                } break-words whitespace-pre-wrap`}
                              >
                                {renderHighlightedText(pinnedMsg.text, '', guestUser.displayName)}
                              </p>
                            );
                          }

                          if (!isSystemMsg) {
                            return bodyNode;
                          }

                          return (
                            <div className="flex items-start justify-between gap-1.5 min-w-0">
                              <div className="flex items-baseline gap-2 min-w-0 flex-1 pt-[3px]">
                                <span
                                  className="inline-flex items-center gap-1 text-xs leading-snug text-amber-700 dark:text-amber-300 font-medium whitespace-nowrap shrink-0"
                                  title="Закріплено"
                                >
                                  <Pin className="w-2.5 h-2.5 shrink-0" />
                                  {pinnedMsg.createdAt && (
                                    <span className="text-ink-muted/75 dark:text-parchment/60 font-normal tabular-nums">
                                      {formatMessageTime(pinnedMsg.createdAt)}
                                      {pinnedMsg.editedAt ? ' · ред.' : ''}
                                    </span>
                                  )}
                                </span>
                                {bodyNode}
                              </div>
                              {isAdmin && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleTogglePin(null);
                                  }}
                                  aria-label="Відкріпити повідомлення"
                                  title="Відкріпити"
                                  className="w-7 h-7 rounded-lg text-ink-muted hover:text-pine-night hover:bg-ink/[0.06] dark:text-parchment/70 dark:hover:text-paper dark:hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                  </div>
                );
              })()}

            {/* News Feed */}
            <div
              ref={listContainerRef}
              onScroll={handleChatScroll}
              aria-label="Новини"
              style={newsMaxHeight ? { maxHeight: `${newsMaxHeight}px` } : undefined}
              className={`${
                newsMaxHeight || (visibleMessages.length <= 3 && !newsHasMore)
                  ? ''
                  : 'max-h-[200px]'
              } overflow-y-auto overscroll-contain px-2 sm:px-3 py-1 space-y-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden`}
            >
              {newsHasMore && (
                <button
                  type="button"
                  onClick={() => void loadOlderNews()}
                  disabled={loadingOlderNews}
                  className="mx-auto mb-2 block rounded-full px-3 py-1.5 text-xs font-medium text-ink-muted hover:bg-ink/[0.06] hover:text-ink disabled:opacity-50 dark:text-parchment/70 dark:hover:bg-white/10 dark:hover:text-paper cursor-pointer"
                >
                  {loadingOlderNews ? 'Завантаження…' : 'Завантажити попередні'}
                </button>
              )}
              {loadingChat && visibleMessages.length === 0 ? (
                <p className="py-6 text-center text-xs text-ink-muted dark:text-parchment/70 animate-pulse">
                  Завантаження новин...
                </p>
              ) : visibleMessages.length === 0 ? (
                <p className="py-6 text-center text-xs text-ink-muted dark:text-parchment/70 px-3">
                  {messages.some((m) => m.isSystem || m.authorUid === 'system_news')
                    ? 'Сповіщення приховані фільтрами. Змініть налаштування в меню.'
                    : 'Поки новин немає.'}
                </p>
              ) : (
                visibleMessages.map((msg) => {
                  const isSystemMsg = Boolean(msg.isSystem || msg.authorUid === 'system_news');
                  const msgSystemKind = resolveSystemNewsKind(msg);
                  const isOwn =
                    !isSystemMsg &&
                    (msg.authorUid === guestUser.uid ||
                      (Boolean(guestUser.firebaseUid) && msg.authorUid === guestUser.firebaseUid));
                  const isAdminMsg = Boolean(msg.isAdmin) && !isSystemMsg;
                  const canDelete = isOwn || isAdmin;
                  const isPinnedMsg = chatMeta.pinnedMessage?.id === msg.id;
                  const isConfirmingDelete = confirmDeleteId === msg.id;
                  const showActionStrip =
                    longPressMenuId === msg.id || isConfirmingDelete;
                  return (
                    <div
                      id={`hero-chat-msg-${msg.id}`}
                      data-news-item="true"
                      key={msg.id}
                      onPointerDown={(e) => handleMessagePointerDown(e, msg)}
                      onPointerMove={handleMessagePointerMove}
                      onPointerUp={cancelMessageLongPress}
                      onPointerCancel={cancelMessageLongPress}
                      onClickCapture={(event) => {
                        if (!longPressTriggeredRef.current) return;
                        event.preventDefault();
                        event.stopPropagation();
                        longPressTriggeredRef.current = false;
                      }}
                      onContextMenu={(e) => {
                        if (!isAdmin) return;
                        const target = e.target as HTMLElement | null;
                        if (target?.closest('button, a, input, textarea')) return;
                        e.preventDefault();
                        triggerHapticFeedback(12);
                        openMessageActionMenu(msg);
                      }}
                      className={`group/msg relative flex items-start gap-2.5 min-w-0 rounded-xl px-2.5 py-1 transition-colors select-text ${
                        showActionStrip
                          ? 'bg-ink/[0.05] dark:bg-white/[0.055]'
                          : isOwn && !isAdminMsg
                            ? 'bg-ink/[0.025] hover:bg-ink/[0.045] dark:bg-white/[0.03] dark:hover:bg-white/[0.055]'
                            : 'hover:bg-ink/[0.035] dark:hover:bg-white/[0.035]'
                      }`}
                    >
                      {!isSystemMsg && msg.authorUid ? (
                        <button
                          type="button"
                          onClick={() =>
                            useUiStore.getState().setUserWorksTarget({
                              uid: msg.authorUid,
                              displayName: msg.authorName,
                              photoUrl: msg.authorPhotoUrl,
                              badges: msg.authorBadges,
                              isAdmin: isAdminMsg,
                            })
                          }
                          title={`Опубліковані твори: ${msg.authorName}`}
                          aria-label={`Переглянути опубліковані твори ${msg.authorName}`}
                          className="w-7 h-7 sm:w-8 sm:h-8 rounded-full border border-ink/10 dark:border-white/10 flex items-center justify-center overflow-hidden shrink-0 mt-0.5 bg-ink/[0.06] dark:bg-night-elevated cursor-pointer hover:ring-2 hover:ring-pine/40 dark:hover:ring-silver/45 transition-all"
                        >
                          <ChatAvatar photoUrl={msg.authorPhotoUrl} displayName={msg.authorName} />
                        </button>
                      ) : (
                        <span className="w-7 h-7 rounded-full border border-ink/10 dark:border-white/10 flex items-center justify-center overflow-hidden shrink-0 bg-ink/[0.06] dark:bg-night-elevated">
                          {isSystemMsg ? (
                            <SystemNewsIcon
                              kind={msgSystemKind}
                              className={`w-3.5 h-3.5 ${
                                msgSystemKind === 'literary_news'
                                  ? 'text-red-600 dark:text-red-400'
                                  : msgSystemKind === 'donation'
                                    ? 'text-ink dark:text-white'
                                    : 'text-ink-muted dark:text-parchment/80'
                              }`}
                            />
                          ) : (
                            <ChatAvatar photoUrl={msg.authorPhotoUrl} displayName={msg.authorName} />
                          )}
                        </span>
                      )}

                      <div className="min-w-0 flex-1 space-y-0.5">
                        {!isSystemMsg && (
                          <div className="flex items-center justify-between gap-1.5 min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap leading-none min-w-0">
                              {msg.authorUid ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    useUiStore.getState().setUserWorksTarget({
                                      uid: msg.authorUid,
                                      displayName: msg.authorName,
                                      photoUrl: msg.authorPhotoUrl,
                                      badges: msg.authorBadges,
                                      isAdmin: isAdminMsg,
                                    })
                                  }
                                  title={`Опубліковані твори: ${msg.authorName}`}
                                  className={`inline-flex items-center text-[13px] leading-none font-semibold truncate max-w-[180px] sm:max-w-[240px] hover:underline decoration-ink/35 dark:decoration-white/40 underline-offset-2 cursor-pointer text-left ${
                                    isOwn
                                      ? 'text-pine dark:text-paper'
                                      : 'text-pine-night dark:text-cream'
                                  }`}
                                >
                                  {msg.authorName}
                                </button>
                              ) : (
                                <span
                                  className={`inline-flex items-center text-[13px] leading-none font-semibold truncate max-w-[180px] sm:max-w-[240px] ${
                                    isOwn
                                      ? 'text-pine dark:text-paper'
                                      : 'text-pine-night dark:text-cream'
                                  }`}
                                >
                                  {msg.authorName}
                                </span>
                              )}
                              {isPinnedMsg && (
                                <span className="inline-flex items-center gap-0.5 text-xs leading-none text-amber-700 dark:text-amber-300 font-medium whitespace-nowrap shrink-0">
                                  <Pin className="w-2.5 h-2.5" />
                                  Закріплено
                                </span>
                              )}
                              <span className="inline-flex items-center text-xs leading-none text-ink-muted/75 dark:text-parchment/60 tabular-nums whitespace-nowrap">
                                {formatMessageTime(msg.createdAt)}
                                {msg.editedAt ? ' · ред.' : ''}
                              </span>
                            </div>
                          </div>
                        )}

                        {(() => {
                          const resolvedMsgSongAttachment = isSystemMsg
                            ? resolveMessageSongAttachment(msg, guestUser.uid)
                            : null;
                          const effectiveAttachment =
                            resolvedMsgSongAttachment ?? msg.attachment;
                          const isSongAttachment = effectiveAttachment?.type === 'song';
                          const isMsgSongPlaying =
                            isSongAttachment &&
                            isSongPlaying &&
                            doesChatSongMatchActive(
                              effectiveAttachment,
                              activePlayingSongId,
                              activePlayingSongUrl
                            );

                          let bodyNode;
                          if (
                            isSystemMsg &&
                            ((effectiveAttachment &&
                              (effectiveAttachment.type as string) !== 'radio') ||
                              msgSystemKind === 'donation')
                          ) {
                            if (isSongAttachment && effectiveAttachment) {
                              bodyNode = (
                                <div className="flex items-baseline gap-1.5 flex-1 min-w-0">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handlePlaySongAttachment(effectiveAttachment);
                                    }}
                                    aria-label={
                                      isMsgSongPlaying ? 'Пауза пісні' : 'Увімкнути пісню'
                                    }
                                    title={isMsgSongPlaying ? 'Пауза' : 'Увімкнути пісню'}
                                    className={`self-center w-5 h-5 rounded-full inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                                      isMsgSongPlaying
                                        ? 'bg-emerald-500/20 text-emerald-500 dark:text-emerald-400 hover:bg-emerald-500/30'
                                        : 'bg-ink/[0.07] dark:bg-white/10 text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-white hover:bg-ink/[0.12] dark:hover:bg-white/20'
                                    }`}
                                  >
                                    {isMsgSongPlaying ? (
                                      <Pause className="w-2.5 h-2.5 fill-current" />
                                    ) : (
                                      <Play className="w-2.5 h-2.5 fill-current ml-0.5" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleAttachmentClick(effectiveAttachment)}
                                    data-chat-news-content="true"
                                    title="Перейти до пісні"
                                    className={`flex-1 min-w-0 text-left text-[13px] sm:text-sm leading-snug break-words whitespace-pre-wrap transition-colors cursor-pointer ${
                                      msgSystemKind === 'literary_news'
                                        ? 'text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 decoration-red-500/40'
                                        : msgSystemKind === 'donation'
                                          ? 'font-medium text-ink dark:text-white hover:text-pine-night dark:hover:text-white decoration-ink/35 dark:decoration-white/45'
                                          : 'text-ink-muted dark:text-parchment/75 hover:text-ink dark:hover:text-paper decoration-ink/30 dark:decoration-white/35'
                                    } hover:underline underline-offset-2`}
                                  >
                                    {renderHighlightedText(msg.text, '', guestUser.displayName)}
                                  </button>
                                </div>
                              );
                            } else {
                              bodyNode = (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (
                                      effectiveAttachment &&
                                      (effectiveAttachment.type as string) !== 'radio'
                                    ) {
                                      handleAttachmentClick(effectiveAttachment);
                                    } else {
                                      onOpenLeaderboard();
                                    }
                                  }}
                                  data-chat-news-content="true"
                                  className={`block w-full flex-1 min-w-0 text-left text-[13px] sm:text-sm leading-snug break-words whitespace-pre-wrap transition-colors cursor-pointer ${
                                    msgSystemKind === 'literary_news'
                                      ? 'text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 decoration-red-500/40'
                                      : msgSystemKind === 'donation'
                                        ? 'font-medium text-ink dark:text-white hover:text-pine-night dark:hover:text-white decoration-ink/35 dark:decoration-white/45'
                                        : 'text-ink-muted dark:text-parchment/75 hover:text-ink dark:hover:text-paper decoration-ink/30 dark:decoration-white/35'
                                  } hover:underline underline-offset-2`}
                                >
                                  {renderHighlightedText(msg.text, '', guestUser.displayName)}
                                </button>
                              );
                            }
                          } else {
                            bodyNode = (
                              <p
                                className={`flex-1 min-w-0 text-[13px] sm:text-sm leading-snug ${
                                  msgSystemKind === 'literary_news'
                                    ? 'text-red-600 dark:text-red-400'
                                    : msgSystemKind === 'donation'
                                      ? 'font-medium text-ink dark:text-white'
                                      : 'text-ink-muted dark:text-parchment/75'
                                } break-words whitespace-pre-wrap`}
                              >
                                {renderHighlightedText(msg.text, '', guestUser.displayName)}
                              </p>
                            );
                          }

                          if (!isSystemMsg) {
                            return bodyNode;
                          }

                          return (
                            <div className="flex items-start justify-between gap-1.5 min-w-0">
                              <div className="flex items-baseline gap-2 min-w-0 flex-1 pt-[3px]">
                                <span className="inline-flex items-center gap-1 text-xs leading-snug text-ink-muted/75 dark:text-parchment/60 tabular-nums whitespace-nowrap shrink-0">
                                  {isPinnedMsg && (
                                    <Pin
                                      className="w-2.5 h-2.5 text-amber-700 dark:text-amber-300 shrink-0"
                                      aria-label="Закріплено"
                                    />
                                  )}
                                  {formatMessageTime(msg.createdAt)}
                                  {msg.editedAt ? ' · ред.' : ''}
                                </span>
                                {bodyNode}
                              </div>
                            </div>
                          );
                        })()}

                        {/* Long-press Action Bar (Admin Pin/Delete) */}
                        {showActionStrip && (
                          <div className="pt-1 flex items-center gap-1.5 flex-wrap">
                            {isConfirmingDelete ? (
                              <div className="flex items-center gap-1.5 flex-wrap text-xs">
                                <span className="text-rose-700 dark:text-rose-200 mr-1">
                                  Видалити новину?
                                </span>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteMessage(msg.id)}
                                  className="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-semibold cursor-pointer whitespace-nowrap"
                                >
                                  Видалити
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-2.5 py-1 rounded-lg bg-ink/10 hover:bg-ink/15 dark:bg-white/10 dark:hover:bg-white/15 text-pine-night dark:text-paper cursor-pointer whitespace-nowrap"
                                >
                                  Скасувати
                                </button>
                              </div>
                            ) : (
                              <>
                                {isAdmin && (
                                  <button
                                    type="button"
                                    onClick={() => void handleTogglePin(msg)}
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer whitespace-nowrap ${
                                      isPinnedMsg
                                        ? 'bg-amber-500/18 text-amber-800 dark:bg-amber-400/15 dark:text-amber-200'
                                        : 'bg-ink/[0.06] hover:bg-ink/[0.12] dark:bg-white/[0.06] dark:hover:bg-white/12 text-pine-night dark:text-paper'
                                    }`}
                                  >
                                    {isPinnedMsg ? (
                                      <PinOff className="w-3.5 h-3.5" />
                                    ) : (
                                      <Pin className="w-3.5 h-3.5" />
                                    )}
                                    <span>{isPinnedMsg ? 'Відкріпити' : 'Закріпити'}</span>
                                  </button>
                                )}
                                {canDelete && (
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteMessage(msg.id)}
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-xs text-rose-700 dark:text-rose-200 transition-colors cursor-pointer whitespace-nowrap"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    <span>Видалити</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setLongPressMenuId(null);
                                    setConfirmDeleteId(null);
                                  }}
                                  aria-label="Сховати дії"
                                  className="ml-auto p-1 rounded-lg text-ink-muted/75 hover:text-pine-night hover:bg-ink/[0.08] dark:text-parchment/70 dark:hover:text-paper dark:hover:bg-white/10 transition-colors cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {chatError && (
              <div className="px-3 sm:px-4 pb-2.5">
                <div className="px-3 py-1.5 rounded-xl bg-rose-500/12 border border-rose-500/20 text-rose-700 dark:text-rose-200 text-xs flex items-center justify-between gap-2">
                  <span className="flex-1 text-center">{chatError}</span>
                  <button
                    type="button"
                    onClick={() => setChatError(null)}
                    aria-label="Сховати помилку"
                    className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
              </div>
            </div>
          )}
        </div>
      )}
      <div id="home-inline-chat" className={`${showChat ? 'w-full mt-2' : 'hidden'}`}>
        {showChat && !chatModalOpen && (
          <button
            type="button"
            onClick={() => {
              triggerHapticFeedback(10);
              setChatOpen(true, true);
            }}
            aria-expanded={false}
            aria-label="Відкрити чат"
            className="relative inline-flex h-10 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-ink hover:bg-ink/[0.05] dark:text-paper dark:hover:bg-white/[0.06] transition-colors"
          >
            <span>Чат</span>
            {hasChatUnread && <span className="h-2 w-2 rounded-full bg-emerald-500" />}
            <ChevronDown className="ml-1 h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
});
