import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Clock,
  CornerUpLeft,
  Crown,
  Filter,
  Heart,
  Lock,
  Maximize2,
  MessageSquare,
  Minus,
  Music,
  Pause,
  Pin,
  PinOff,
  Play,
  Search,
  SendHorizontal,
  Shield,
  Trash2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  ChatMentionUser,
  ChatMessageAttachment,
  ChatMetaState,
  ChatMutedUserEntry,
  GlobalChatMessage,
  GuestUser,
  RadioTrack,
  UserLeaderboardResponse,
  UserTopBadges,
} from '../types.ts';
import { useAuthStore } from '../store/useAuthStore.ts';
import { useRadioStore } from '../store/useRadioStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import { useToggleTrackLike } from '../hooks/useToggleTrackLike.ts';
import { AllSongsModal } from './AllSongsModal.tsx';
import {
  clearCachedGlobalChatState,
  deleteChatMessageDirectInFirestore,
  generateChatMessageId,
  getCachedGlobalChatState,
  prewarmChatFirestore,
  saveCachedGlobalChatState,
  sendChatMessageDirectToFirestore,
  subscribeGlobalChatMessages,
  type ChatAuthorMeta,
} from '../utils/chatFirestore.ts';
import {
  ensureCatalogItemReady,
  playOrToggleChatRadioAttachment,
  refreshCatalogForNewsMessageIfNeeded,
} from '../utils/chatPlayback.ts';
import { shouldShowChatMessage, useChatSystemFilters } from '../utils/chatFeedSettings.ts';
import { triggerHapticFeedback } from '../utils/haptics.ts';
import { LEADERBOARD_REFRESH_EVENT } from '../utils/pendingPayments.ts';
import { sortUnifiedRadioTracks, useRadioDerivedState } from '../utils/radioSelectors.ts';
import { fetchJsonWithRetry } from '../utils/safeFetchJson.ts';
import {
  applyMentionToDraft,
  useChatMentionAutocomplete,
} from '../utils/useChatMentionAutocomplete.ts';
import {
  AttachmentBadgeIcon,
  ChatAvatar,
  formatMessageTime,
  getAttachmentTypeLabel,
  renderHighlightedText,
  SLOW_MODE_OPTIONS,
  SystemNewsIcon,
} from './chat/chatHelpers.tsx';
import { UserRankBadges } from './UserRankBadges.tsx';

interface HeroCommunityHubProps {
  guestUser: GuestUser;
  isAdmin: boolean;
  showChat?: boolean;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  getAdminToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onOpenChat?: () => void;
  onOpenLeaderboard: () => void;
  onOpenRadio: () => void;
  onOpenWeeklyMusic?: () => void;
  onOpenLikedRadio?: () => void;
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



function TrackMiniArtwork({ artworkUrl, isActive, isPlaying }: {
  artworkUrl?: string;
  isActive: boolean;
  isPlaying: boolean;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [artworkUrl]);

  return (
    <span className="relative w-7 h-7 rounded-md bg-ink/8 dark:bg-white/8 inline-flex items-center justify-center overflow-hidden text-ink-muted dark:text-silver shrink-0">
      {artworkUrl && !failed ? (
        <img
          src={artworkUrl}
          alt=""
          width={28}
          height={28}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <Music className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
      )}
      <span
        aria-hidden="true"
        className={`absolute inset-0 bg-black/45 text-white flex items-center justify-center transition-opacity ${
          isActive
            ? 'opacity-100'
            : 'opacity-0 group-hover/song:opacity-100 group-focus-visible/song:opacity-100'
        }`}
      >
        {isActive && isPlaying ? (
          <Pause className="w-3 h-3 fill-current" />
        ) : (
          <Play className="w-3 h-3 fill-current translate-x-[0.5px]" />
        )}
      </span>
    </span>
  );
}

function getRankNumberClass(rank: number): string {
  if (rank === 1) return 'text-amber-600 dark:text-amber-300 font-semibold';
  if (rank === 2) return 'text-slate-600 dark:text-slate-200 font-semibold';
  if (rank === 3) return 'text-orange-700 dark:text-orange-300 font-semibold';
  return 'text-ink-muted/80 dark:text-parchment/60 font-normal';
}

export const HeroCommunityHub = memo(function HeroCommunityHub({
  guestUser,
  isAdmin,
  showChat = true,
  getGuestToken,
  getAdminToken,
  onOpenChat,
  onOpenLeaderboard,
  onOpenRadio,
  onOpenWeeklyMusic,
  onOpenLikedRadio,
}: HeroCommunityHubProps) {
  const chatModalOpen = useUiStore((s) => s.chatOpen);
  const setChatFullscreen = useUiStore((s) => s.setChatFullscreen);
  const setActiveSection = useUiStore((s) => s.setActiveSection);
  const setDeepLinkItemId = useUiStore((s) => s.setDeepLinkItemId);
  const selectRadioTrack = useRadioStore((s) => s.handlers.selectTrack);
  const toggleRadioPlay = useRadioStore((s) => s.handlers.togglePlay);
  const radioListSort = useRadioStore((s) => s.radioListSort);
  const setRadioListSort = useRadioStore((s) => s.setRadioListSort);
  const radioCurrentTrackId = useRadioStore((s) => s.radioCurrentTrackId);
  const radioIsPlaying = useRadioStore((s) => s.radioIsPlaying);
  const { allRadioTracks, savedRadioTracks } = useRadioDerivedState();
  const { likingTrackId, isTrackLiked, toggleTrackLike } = useToggleTrackLike(getGuestToken);
  const [songTab, setSongTab] = useState<'all' | 'liked'>('all');
  const [allSongsModalOpen, setAllSongsModalOpen] = useState(false);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!filterMenuOpen) return;
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (filterMenuRef.current && !filterMenuRef.current.contains(e.target as Node)) {
        setFilterMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, [filterMenuOpen]);

  const initialCache = useMemo(() => getCachedGlobalChatState(), []);
  const [messages, setMessages] = useState<GlobalChatMessage[]>(initialCache.messages);
  const [chatMeta, setChatMeta] = useState<ChatMetaState>(() => initialCache.chatMeta ?? {});
  const [loadingChat, setLoadingChat] = useState(initialCache.messages.length === 0);
  const [draft, setDraft] = useState('');
  const [draftCursorPos, setDraftCursorPos] = useState<number | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [adminNotice, setAdminNotice] = useState<string | null>(null);
  const [slowModeCooldownSec, setSlowModeCooldownSec] = useState(0);
  const [myMute, setMyMute] = useState<ChatMutedUserEntry | null>(null);
  const [mutedUsers, setMutedUsers] = useState<Record<string, ChatMutedUserEntry>>({});
  const [replyingTo, setReplyingTo] = useState<GlobalChatMessage | null>(null);
  const [longPressMenuId, setLongPressMenuId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [adminPanelOpen, setAdminPanelOpen] = useState(false);
  const [adminUserQuery, setAdminUserQuery] = useState('');
  const [adminUserResults, setAdminUserResults] = useState<ChatMentionUser[]>([]);
  const [searchingAdminUsers, setSearchingAdminUsers] = useState(false);
  const [liveBadges, setLiveBadges] = useState<UserTopBadges | undefined>(guestUser.badges);
  const [savedDonorText, setSavedDonorText] = useState<string>(guestUser.donorChatText || '');
  const [chatFilters] = useChatSystemFilters();
  const [chatMinimized, setChatMinimized] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem('dankiv_hero_chat_minimized') === 'true';
    } catch {
      return false;
    }
  });
  const [songsMinimized, setSongsMinimized] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem('dankiv_hero_songs_minimized') === 'true';
    } catch {
      return false;
    }
  });


  const [topDonors, setTopDonors] = useState<UserLeaderboardResponse['donors']>([]);
  const [topActivity, setTopActivity] = useState<UserLeaderboardResponse['activity']>([]);

  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLInputElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const deletedIdsRef = useRef<Set<string>>(new Set());
  const pendingSendTimersRef = useRef<Map<string, number>>(new Map());
  const longPressTimerRef = useRef<number | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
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

  const clearPendingTimer = useCallback((messageId?: string) => {
    if (!messageId) return;
    const timer = pendingSendTimersRef.current.get(messageId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      pendingSendTimersRef.current.delete(messageId);
    }
  }, []);

  const scrollChatToBottom = useCallback(() => {
    const el = listContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const mergeIncomingMessages = useCallback(
    (incoming: GlobalChatMessage[], mode: 'merge' | 'server-full' | 'firestore' = 'merge') => {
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

        for (const rawMsg of incoming) {
          if (rawMsg?.id) {
            incomingIds.add(rawMsg.id);
            captureAuthorMeta(rawMsg);
          }
        }

        for (const existing of prev) {
          if (!existing?.id || deletedIdsRef.current.has(existing.id)) continue;
          if (mode === 'server-full' && !incomingIds.has(existing.id)) {
            if (!pendingIdsRef.current.has(existing.id)) continue;
          }
          captureAuthorMeta(existing);
          byId.set(existing.id, enrichWithMeta(existing));
        }

        for (const rawMsg of incoming) {
          if (!rawMsg?.id || deletedIdsRef.current.has(rawMsg.id)) continue;
          const prevEntry = byId.get(rawMsg.id);
          const preserveExtras = mode === 'firestore' && Boolean(prevEntry);
          const merged: GlobalChatMessage = enrichWithMeta({
            ...rawMsg,
            text:
              preserveExtras && prevEntry?.editedAt && !rawMsg.editedAt
                ? prevEntry.text
                : rawMsg.text,
            ...(rawMsg.editedAt ?? (preserveExtras ? prevEntry?.editedAt : undefined)
              ? { editedAt: rawMsg.editedAt ?? prevEntry?.editedAt }
              : {}),
            ...((rawMsg.reactions ?? (preserveExtras ? prevEntry?.reactions : undefined))
              ? { reactions: rawMsg.reactions ?? prevEntry?.reactions }
              : {}),
            ...(rawMsg.attachment ?? prevEntry?.attachment
              ? { attachment: rawMsg.attachment ?? prevEntry?.attachment }
              : {}),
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
    if (slowModeCooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setSlowModeCooldownSec((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [slowModeCooldownSec]);

  useEffect(() => {
    if (!showChat) return;
    if (chatModalOpen) {
      const cached = getCachedGlobalChatState();
      if (cached.messages.length > 0) {
        setMessages(cached.messages);
      }
      return;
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
        const res = await fetch('/api/chat/messages', { headers });
        if (!res.ok || unmounted) return;
        const json = (await res.json()) as {
          messages?: GlobalChatMessage[];
          hasMore?: boolean;
          onlineCount?: number;
          chatMeta?: ChatMetaState;
          currentUserBadges?: UserTopBadges;
          currentUserDonorText?: string;
          myMute?: ChatMutedUserEntry | null;
          mutedUsers?: Record<string, ChatMutedUserEntry>;
        };
        if (unmounted) return;
        if (Array.isArray(json.messages)) {
          mergeIncomingRef.current(json.messages, json.hasMore ? 'merge' : 'server-full');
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
        if (json.currentUserBadges !== undefined) {
          setLiveBadges(json.currentUserBadges);
        }
        if (typeof json.currentUserDonorText === 'string') {
          setSavedDonorText(json.currentUserDonorText);
        }
        if (json.myMute !== undefined) {
          setMyMute(json.myMute);
        }
        if (json.mutedUsers) {
          setMutedUsers(json.mutedUsers);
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
            clientMessageId?: string;
            id?: string;
            reactions?: Record<string, string[]>;
            onlineCount?: number;
            badges?: UserTopBadges;
            donorChatText?: string;
            authenticated?: boolean;
            myMute?: ChatMutedUserEntry | null;
            mutedUsers?: Record<string, ChatMutedUserEntry>;
            retryAfterSec?: number;
            error?: string;
          };

          if (payload.type === 'chat:init' || payload.type === 'chat:refresh') {
            if (Array.isArray(payload.messages)) {
              mergeIncomingRef.current(
                payload.messages,
                payload.hasMore ? 'merge' : 'server-full'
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
            return;
          }

          if (payload.type === 'chat:auth') {
            if (payload.authenticated) {
              setLiveBadges(payload.badges);
              if (typeof payload.donorChatText === 'string') {
                setSavedDonorText(payload.donorChatText);
              }
              if (payload.myMute !== undefined) {
                setMyMute(payload.myMute);
              }
              if (payload.mutedUsers) {
                setMutedUsers(payload.mutedUsers);
              }
            }
            return;
          }

          if (payload.type === 'chat:self-mute') {
            setMyMute(payload.myMute ?? null);
            return;
          }

          if (payload.type === 'chat:muted-users' && payload.mutedUsers) {
            setMutedUsers(payload.mutedUsers);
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
            for (const timer of pendingSendTimersRef.current.values()) {
              window.clearTimeout(timer);
            }
            pendingSendTimersRef.current.clear();
            setMessages([]);
            setReplyingTo(null);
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
            clearPendingTimer(payload.clientMessageId);
            clearPendingTimer(payload.message.id);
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
            setMessages((prev) => {
              const next = prev.filter((msg) => msg.id !== payload.id);
              saveCachedGlobalChatState(next, authorMetaByUidRef.current);
              return next;
            });
            return;
          }

          if (payload.type === 'chat:error' && payload.error) {
            if (payload.clientMessageId) {
              clearPendingTimer(payload.clientMessageId);
              pendingIdsRef.current.delete(payload.clientMessageId);
              setMessages((prev) => prev.filter((msg) => msg.id !== payload.clientMessageId));
            }
            if (typeof payload.retryAfterSec === 'number' && payload.retryAfterSec > 0) {
              setSlowModeCooldownSec(payload.retryAfterSec);
            }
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
      for (const timer of pendingSendTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      pendingSendTimersRef.current.clear();
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [showChat, chatModalOpen, clearPendingTimer, resolveToken, scrollChatToBottom]);

  // Fetch Top Donors and Top Activity for the semi-transparent marquee above chat
  const fetchMarqueeData = useCallback(async () => {
    if (!showChat) return;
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
  }, [resolveToken, showChat]);

  useEffect(() => {
    if (!showChat) return;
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
  }, [fetchMarqueeData, showChat]);

  const sendViaHttp = async (params: {
    id: string;
    cleanText: string;
    replyToId?: string;
    token: string;
    skipFirestoreSync?: boolean;
  }) => {
    const res = await fetch('/api/chat/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.token}`,
      },
      body: JSON.stringify({
        id: params.id,
        text: params.cleanText,
        clientMessageId: params.id,
        ...(params.replyToId ? { replyToId: params.replyToId } : {}),
        ...(params.skipFirestoreSync ? { skipFirestoreSync: true } : {}),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      message?: GlobalChatMessage;
      retryAfterSec?: number;
      error?: string;
    };
    if (!res.ok) {
      pendingIdsRef.current.delete(params.id);
      if (typeof data.retryAfterSec === 'number' && data.retryAfterSec > 0) {
        setSlowModeCooldownSec(data.retryAfterSec);
      }
      if (!params.skipFirestoreSync) {
        setMessages((prev) => prev.filter((msg) => msg.id !== params.id));
        setChatError(data.error || 'Не вдалося надіслати повідомлення.');
      }
      return;
    }
    if (data.message) {
      pendingIdsRef.current.delete(params.id);
      mergeIncomingRef.current([data.message], 'merge');
      window.requestAnimationFrame(scrollChatToBottom);
    }
  };

  const isUserMutedActive = Boolean(
    !isAdmin &&
      myMute &&
      (!myMute.mutedUntil ||
        (Number.isFinite(Date.parse(myMute.mutedUntil)) && Date.parse(myMute.mutedUntil) > Date.now()))
  );
  const isAdminOnlyLocked = Boolean(chatMeta.adminOnly && !isAdmin);
  const isComposerLocked = isUserMutedActive || isAdminOnlyLocked;

  const {
    suggestions: mentionSuggestions,
    activeIndex: mentionIndex,
    setActiveIndex: setMentionIndex,
  } = useChatMentionAutocomplete({
    enabled: showChat && !chatMinimized && !isComposerLocked,
    draft,
    cursorPos: draftCursorPos,
    messages,
    currentUserUid: guestUser.uid,
    currentUserFirebaseUid: guestUser.firebaseUid,
    resolveToken: () => resolveToken(false),
    limit: 7,
  });

  const handleApplyMention = useCallback(
    (displayName: string) => {
      const cursor = chatInputRef.current?.selectionStart ?? draftCursorPos;
      const { nextDraft, nextCursor } = applyMentionToDraft(displayName, draft, cursor);
      setDraft(nextDraft);
      setDraftCursorPos(nextCursor);
      window.requestAnimationFrame(() => {
        const el = chatInputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [draft, draftCursorPos]
  );

  // Sync moderation details & DB user list when inline admin panel is open
  useEffect(() => {
    if (!showChat || chatMinimized || !adminPanelOpen || !isAdmin) return;
    let cancelled = false;
    void (async () => {
      try {
        const token = await resolveToken(true);
        if (!token || cancelled) return;
        const res = await fetch('/api/chat/moderation', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          chatMeta?: ChatMetaState;
          mutedUsers?: Record<string, ChatMutedUserEntry>;
        };
        if (cancelled) return;
        if (data.chatMeta) {
          chatMetaRef.current = data.chatMeta;
          setChatMeta(data.chatMeta);
        }
        if (data.mutedUsers) {
          setMutedUsers(data.mutedUsers);
        }
      } catch {
        // Ignore transient moderation fetch error
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [adminPanelOpen, chatMinimized, isAdmin, resolveToken, showChat]);

  useEffect(() => {
    if (!showChat || chatMinimized || !adminPanelOpen || !isAdmin) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        setSearchingAdminUsers(true);
        try {
          const token = await resolveToken(true);
          if (!token || cancelled) return;
          const q = adminUserQuery.trim();
          const res = await fetch(
            `/api/chat/users?q=${encodeURIComponent(q)}&limit=8`,
            {
              headers: { Authorization: `Bearer ${token}` },
              signal: controller.signal,
            }
          );
          if (!res.ok || cancelled) return;
          const data = (await res.json()) as { users?: ChatMentionUser[] };
          if (!cancelled && Array.isArray(data.users)) {
            setAdminUserResults(data.users);
          }
        } catch {
          // Ignore abort / network errors
        } finally {
          if (!cancelled) setSearchingAdminUsers(false);
        }
      })();
    }, adminUserQuery.trim() ? 140 : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [adminPanelOpen, adminUserQuery, chatMinimized, isAdmin, resolveToken, showChat]);

  const showAdminFlash = useCallback((msg: string) => {
    setAdminNotice(msg);
    window.setTimeout(() => setAdminNotice(null), 2400);
  }, []);

  const handleSetSendMode = useCallback(
    async (seconds: number, adminOnly: boolean) => {
      if (!isAdmin) return;
      setChatError(null);
      try {
        const token = await resolveToken(true);
        if (!token) return;
        const res = await fetch('/api/chat/moderation/slow-mode', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ seconds, adminOnly }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          chatMeta?: ChatMetaState;
          error?: string;
        };
        if (res.ok && data.chatMeta) {
          chatMetaRef.current = data.chatMeta;
          setChatMeta(data.chatMeta);
          saveCachedGlobalChatState(
            messagesRefSnapshot.current,
            authorMetaByUidRef.current,
            data.chatMeta
          );
          showAdminFlash(
            data.chatMeta.adminOnly
              ? 'Режим чату: пише лише адміністратор'
              : data.chatMeta.slowModeSeconds
                ? `Інтервал відправки: ${data.chatMeta.slowModeSeconds} с`
                : 'Вільний режим відправки увімкнено'
          );
        } else if (data.error) {
          setChatError(data.error);
        }
      } catch {
        setChatError('Не вдалося змінити режим відправки.');
      }
    },
    [isAdmin, resolveToken, showAdminFlash]
  );

  const handleMuteUser = useCallback(
    async (targetUid: string, displayName: string, durationMinutes: number, unmute = false) => {
      if (!isAdmin) return;
      setChatError(null);
      setLongPressMenuId(null);
      try {
        const token = await resolveToken(true);
        if (!token) return;
        const res = await fetch('/api/chat/moderation/mute', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            targetUid,
            displayName,
            durationMinutes,
            unmute,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          mutedUsers?: Record<string, ChatMutedUserEntry>;
          error?: string;
        };
        if (!res.ok) {
          setChatError(data.error || 'Не вдалося оновити блокування.');
          return;
        }
        if (data.mutedUsers) {
          setMutedUsers(data.mutedUsers);
        }
        showAdminFlash(
          unmute
            ? `${displayName} розблоковано`
            : `${displayName} заблоковано в чаті`
        );
      } catch {
        setChatError('Помилка мережі при блокуванні.');
      }
    },
    [isAdmin, resolveToken, showAdminFlash]
  );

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
        const [directDeleted, token] = await Promise.all([
          deleteChatMessageDirectInFirestore(id),
          resolveToken(isAdmin),
        ]);
        if (!directDeleted && !token) {
          deletedIdsRef.current.delete(id);
          setMessages(previousSnapshot);
          saveCachedGlobalChatState(previousSnapshot, authorMetaByUidRef.current, chatMetaRef.current);
          setChatError('Потрібна авторизація для видалення.');
          return;
        }
        if (token) {
          const res = await fetch(
            `/api/chat/messages/${encodeURIComponent(id)}${directDeleted ? '?skipFirestoreSync=1' : ''}`,
            {
              method: 'DELETE',
              headers: { Authorization: `Bearer ${token}` },
            }
          );
          if (!res.ok && !directDeleted) {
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

  const activateMessageReply = useCallback((msg: GlobalChatMessage) => {
    setReplyingTo(msg);
    setLongPressMenuId(msg.id);
    setConfirmDeleteId(null);
    window.requestAnimationFrame(() => chatInputRef.current?.focus());
  }, []);

  const handleMessagePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, msg: GlobalChatMessage) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, input, textarea')) return;

      cancelMessageLongPress();
      longPressOriginRef.current = { x: e.clientX, y: e.clientY };
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        longPressOriginRef.current = null;
        triggerHapticFeedback(14);
        activateMessageReply(msg);
      }, 420);
    },
    [activateMessageReply, cancelMessageLongPress]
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

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    if (isAdminOnlyLocked) {
      setChatError('Зараз у чаті ввімкнено режим відправки лише для адміністратора.');
      return;
    }
    if (isUserMutedActive) {
      setChatError('Вам обмежено можливість писати в чат.');
      return;
    }
    if (slowModeCooldownSec > 0 && !isAdmin) {
      setChatError(`Зачекайте ${slowModeCooldownSec} с.`);
      return;
    }
    const cleanText = draft.trim().slice(0, 600);
    if (!cleanText) return;

    setChatError(null);
    shouldAutoScrollRef.current = true;
    const replyTarget = replyingTo;
    const replyToId = replyTarget?.id;
    const replyPayload = replyTarget
      ? {
          id: replyTarget.id,
          authorUid: replyTarget.authorUid,
          authorName: replyTarget.authorName,
          text: replyTarget.text.slice(0, 180),
        }
      : undefined;

    const messageId = generateChatMessageId();
    pendingIdsRef.current.add(messageId);

    const optimistic: GlobalChatMessage = {
      id: messageId,
      authorUid: guestUser.firebaseUid || guestUser.uid,
      authorName: guestUser.displayName || 'Читач',
      ...(guestUser.photoUrl ? { authorPhotoUrl: guestUser.photoUrl } : {}),
      ...(isAdmin ? { isAdmin: true } : {}),
      ...(liveBadges || guestUser.badges ? { authorBadges: liveBadges || guestUser.badges } : {}),
      ...(savedDonorText ? { authorDonorText: savedDonorText } : {}),
      text: cleanText,
      ...(replyPayload ? { replyTo: replyPayload } : {}),
      createdAt: new Date().toISOString(),
    };

    setMessages((prev) => {
      const next = [...prev, optimistic].slice(-250);
      saveCachedGlobalChatState(next, authorMetaByUidRef.current, chatMetaRef.current);
      return next;
    });
    setDraft('');
    setDraftCursorPos(null);
    setReplyingTo(null);
    setLongPressMenuId(null);
    if ((chatMetaRef.current.slowModeSeconds || 0) > 0 && !isAdmin) {
      setSlowModeCooldownSec(chatMetaRef.current.slowModeSeconds || 0);
    }
    window.requestAnimationFrame(scrollChatToBottom);

    try {
      const directPromise = sendChatMessageDirectToFirestore({
        id: messageId,
        text: cleanText,
        authorName: guestUser.displayName || 'Читач',
        authorPhotoUrl: guestUser.photoUrl,
        isAdmin,
        ...(replyPayload ? { replyTo: replyPayload } : {}),
      });
      const tokenPromise = (async () => {
        let token = await resolveToken();
        if (token?.startsWith('guest_v1.')) {
          const refreshed = await resolveToken(true);
          if (refreshed) token = refreshed;
        }
        return token;
      })();

      const [directResult, token] = await Promise.all([directPromise, tokenPromise]);

      if (directResult.ok) {
        pendingIdsRef.current.delete(messageId);
        if (token) {
          const socket = wsRef.current;
          if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(
              JSON.stringify({
                type: 'chat:send',
                id: messageId,
                text: cleanText,
                clientMessageId: messageId,
                ...(replyToId ? { replyToId } : {}),
                skipFirestoreSync: true,
                token,
              })
            );
          } else {
            void sendViaHttp({
              id: messageId,
              cleanText,
              replyToId,
              token,
              skipFirestoreSync: true,
            });
          }
        }
        return;
      }

      if (directResult.permissionDenied) {
        pendingIdsRef.current.delete(messageId);
        setMessages((prev) => prev.filter((msg) => msg.id !== messageId));
        setDraft(cleanText);
        setChatError('Немає прав на надсилання повідомлення.');
        return;
      }

      if (!token) {
        pendingIdsRef.current.delete(messageId);
        setMessages((prev) => prev.filter((msg) => msg.id !== messageId));
        setDraft(cleanText);
        setChatError('Сесія входу застаріла. Увійдіть повторно.');
        return;
      }

      const socket = wsRef.current;
      if (socket && socket.readyState === WebSocket.OPEN) {
        const fallbackTimer = window.setTimeout(() => {
          pendingSendTimersRef.current.delete(messageId);
          void sendViaHttp({ id: messageId, cleanText, replyToId, token });
        }, 450);
        pendingSendTimersRef.current.set(messageId, fallbackTimer);

        socket.send(
          JSON.stringify({
            type: 'chat:send',
            id: messageId,
            text: cleanText,
            clientMessageId: messageId,
            ...(replyToId ? { replyToId } : {}),
            token,
          })
        );
      } else {
        await sendViaHttp({ id: messageId, cleanText, replyToId, token });
      }
    } catch {
      clearPendingTimer(messageId);
      pendingIdsRef.current.delete(messageId);
      setMessages((prev) => prev.filter((msg) => msg.id !== messageId));
      setChatError('Помилка мережі при надсиланні.');
    }
  };

  const handleAttachmentClick = useCallback(
    (attachment: ChatMessageAttachment) => {
      if (attachment.type === 'poem') {
        void ensureCatalogItemReady('poem', attachment.id);
        setActiveSection('poetry');
        setDeepLinkItemId(attachment.id);
        window.history.pushState(null, '', `#poetry/${encodeURIComponent(attachment.id)}`);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (attachment.type === 'prose') {
        void ensureCatalogItemReady('prose', attachment.id);
        setActiveSection('prose');
        setDeepLinkItemId(attachment.id);
        window.history.pushState(null, '', `#prose/${encodeURIComponent(attachment.id)}`);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (attachment.type === 'product') {
        void ensureCatalogItemReady('product', attachment.id);
        setActiveSection('store');
        setDeepLinkItemId(attachment.id);
        window.history.pushState(null, '', `#store/${encodeURIComponent(attachment.id)}`);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      void playOrToggleChatRadioAttachment(attachment);
    },
    [setActiveSection, setDeepLinkItemId]
  );

  const handlePlaySong = useCallback(
    (track: RadioTrack) => {
      const scope = songTab === 'liked' ? 'saved' : 'all';
      if (radioCurrentTrackId === track.id) {
        toggleRadioPlay();
        return;
      }
      selectRadioTrack(track.id, true, scope);
    },
    [radioCurrentTrackId, selectRadioTrack, songTab, toggleRadioPlay]
  );

  const handleChatScroll = useCallback(() => {
    const el = listContainerRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distanceToBottom < 48;
  }, []);

  const visibleMessages = useMemo(
    () =>
      messages
        .filter((msg) => shouldShowChatMessage(msg, chatFilters))
        .slice(-60),
    [messages, chatFilters]
  );
  const latestChatMessage = visibleMessages.length > 0 ? visibleMessages[visibleMessages.length - 1] : null;
  const latestChatPreview = latestChatMessage
    ? `${latestChatMessage.authorName}: ${
        latestChatMessage.text || latestChatMessage.attachment?.title || ''
      }`.trim()
    : '';

  const handleToggleChatMinimized = useCallback(() => {
    setChatMinimized((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('dankiv_hero_chat_minimized', next ? 'true' : 'false');
      } catch {
        // Ignore storage error
      }
      return next;
    });
  }, []);

  const handleToggleSongsMinimized = useCallback(() => {
    setSongsMinimized((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('dankiv_hero_songs_minimized', next ? 'true' : 'false');
      } catch {
        // Ignore storage error
      }
      return next;
    });
  }, []);

  const handleOpenFullscreenChat = useCallback(() => {
    setChatFullscreen(true);
    onOpenChat?.();
  }, [onOpenChat, setChatFullscreen]);

  useEffect(() => {
    if (!showChat || chatMinimized) return;
    shouldAutoScrollRef.current = true;
    const raf = window.requestAnimationFrame(scrollChatToBottom);
    return () => window.cancelAnimationFrame(raf);
  }, [chatMinimized, showChat, scrollChatToBottom]);

  const displayedSongs = useMemo(() => {
    const source = songTab === 'liked' ? savedRadioTracks : allRadioTracks;
    return sortUnifiedRadioTracks(source, radioListSort);
  }, [songTab, savedRadioTracks, allRadioTracks, radioListSort]);

  const homeSongs = useMemo(() => displayedSongs.slice(0, 10), [displayedSongs]);

  // Combine Top 3 Activity and Top 20 Donors for the marquee items (section label once, followed by list)
  const marqueeItems = useMemo(() => {
    const list: Array<{
      key: string;
      text: string;
      icon?: 'activity' | 'donation';
      isHeader?: boolean;
    }> = [];
    const activityList = topActivity.slice(0, 3);
    if (activityList.length > 0) {
      list.push({
        key: 'act-header',
        text: 'Активність:',
        icon: 'activity',
        isHeader: true,
      });
      for (const act of activityList) {
        list.push({
          key: `act-${act.uid}`,
          text: `#${act.rank} ${act.displayName} · ${formatPointsLabel(act.points)}`,
        });
      }
    }
    const donorsList = topDonors.slice(0, 20);
    if (donorsList.length > 0) {
      list.push({
        key: 'don-header',
        text: 'Донати:',
        icon: 'donation',
        isHeader: true,
      });
      for (const don of donorsList) {
        list.push({
          key: `don-${don.id}`,
          text: `#${don.rank} ${don.displayName} · ${don.totalAmountUah.toLocaleString('uk-UA')} ₴`,
        });
      }
    }
    return list;
  }, [topActivity, topDonors]);

  const marqueeHalfItems = useMemo(() => {
    if (marqueeItems.length === 0) return [];
    const repeatCount = marqueeItems.length < 8 ? Math.ceil(8 / marqueeItems.length) : 1;
    const repeated: Array<{ key: string; item: (typeof marqueeItems)[number] }> = [];
    for (let r = 0; r < repeatCount; r += 1) {
      for (const item of marqueeItems) {
        repeated.push({ key: `${r}-${item.key}`, item });
      }
    }
    return repeated;
  }, [marqueeItems]);

  const marqueeDurationSec = Math.max(14, Math.round(marqueeHalfItems.length * 2.4));

  const marqueeElement =
    marqueeHalfItems.length > 0 ? (
      <button
        type="button"
        onClick={onOpenLeaderboard}
        aria-label="Рейтинг активності та донатів — відкрити повний список"
        title="Топ активності та донатів"
        className="group/donors block relative w-full min-w-0 py-1 text-left bg-transparent border-0 opacity-70 hover:opacity-100 transition-opacity duration-200 cursor-pointer"
      >
        <div className="relative w-full overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_5%,black_95%,transparent)] [-webkit-mask-image:linear-gradient(to_right,transparent,black_5%,black_95%,transparent)]">
          <div
            style={{
              '--donor-marquee-duration': `${marqueeDurationSec}s`,
              animationDuration: `${marqueeDurationSec}s`,
            } as React.CSSProperties}
            className="hero-donor-marquee flex flex-nowrap w-max items-center text-[11.5px] text-pine-night dark:text-cream/85 whitespace-nowrap"
          >
            <div className="flex shrink-0 items-center gap-5 pr-5 whitespace-nowrap">
              {marqueeHalfItems.map(({ key, item }) => (
                <span key={`a-${key}`} className="inline-flex shrink-0 items-center gap-1.5">
                  {item.icon === 'donation' && (
                    <Heart className="w-3 h-3 text-rose-500 fill-current shrink-0" aria-hidden="true" />
                  )}
                  {item.icon === 'activity' && (
                    <Crown className="w-3 h-3 text-amber-500 dark:text-amber-300 shrink-0" aria-hidden="true" />
                  )}
                  <span className={item.isHeader ? 'font-semibold' : 'font-medium'}>
                    {item.text}
                  </span>
                </span>
              ))}
            </div>
            <div
              aria-hidden="true"
              className="hero-donor-marquee-dup flex shrink-0 items-center gap-5 pr-5 whitespace-nowrap"
            >
              {marqueeHalfItems.map(({ key, item }) => (
                <span key={`b-${key}`} className="inline-flex shrink-0 items-center gap-1.5">
                  {item.icon === 'donation' && (
                    <Heart className="w-3 h-3 text-rose-500 fill-current shrink-0" aria-hidden="true" />
                  )}
                  {item.icon === 'activity' && (
                    <Crown className="w-3 h-3 text-amber-500 dark:text-amber-300 shrink-0" aria-hidden="true" />
                  )}
                  <span className={item.isHeader ? 'font-semibold' : 'font-medium'}>
                    {item.text}
                  </span>
                </span>
              ))}
            </div>
          </div>
        </div>
      </button>
    ) : null;

  const hasMinimizedPanel = showChat ? chatMinimized || songsMinimized : songsMinimized;

  const minimizedDockElement = hasMinimizedPanel ? (
    <div className="flex items-center justify-end gap-1.5">
      {songsMinimized && (
        <button
          type="button"
          onClick={handleToggleSongsMinimized}
          aria-expanded={false}
          aria-label="Розгорнути список пісень"
          title={`Розгорнути список пісень (${displayedSongs.length})`}
          className="relative inline-flex items-center justify-center w-9 h-9 rounded-xl bg-paper-sand/85 dark:bg-white/[0.06] border border-ink/12 dark:border-white/12 text-pine-night dark:text-cream hover:text-pine dark:hover:text-emerald-300 hover:bg-ink/[0.08] dark:hover:bg-white/[0.11] shadow-xs transition-all cursor-pointer active:scale-95"
        >
          <Music className="w-4 h-4" strokeWidth={1.9} />
          {radioIsPlaying && (
            <span
              aria-hidden="true"
              className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"
            />
          )}
        </button>
      )}
      {showChat && chatMinimized && (
        <button
          type="button"
          onClick={handleToggleChatMinimized}
          aria-expanded={false}
          aria-label="Розгорнути глобальний чат"
          title={
            latestChatPreview
              ? `Розгорнути чат · ${latestChatPreview}`
              : 'Розгорнути глобальний чат'
          }
          className="relative inline-flex items-center justify-center w-9 h-9 rounded-xl bg-paper-sand/85 dark:bg-white/[0.06] border border-ink/12 dark:border-white/12 text-pine-night dark:text-cream hover:text-pine dark:hover:text-emerald-300 hover:bg-ink/[0.08] dark:hover:bg-white/[0.11] shadow-xs transition-all cursor-pointer active:scale-95"
        >
          <MessageSquare className="w-4 h-4" strokeWidth={1.9} />
          <span
            aria-hidden="true"
            className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-emerald-500"
          />
        </button>
      )}
    </div>
  ) : null;

  return (
    <div
      className={`relative z-10 w-full max-w-5xl mx-auto px-3 sm:px-6 ${
        showChat ? 'pt-3 sm:pt-4 pb-6 sm:pb-8' : 'pt-6 sm:pt-7 pb-2'
      }`}
    >
      {showChat && hasMinimizedPanel && (
        <div className="mb-2.5 flex flex-col gap-1.5">
          {marqueeElement && (
            <div className="min-h-[26px] flex items-center">{marqueeElement}</div>
          )}
          {minimizedDockElement}
        </div>
      )}

      {!showChat && songsMinimized && (
        <div className="mb-2">{minimizedDockElement}</div>
      )}

      <div
        className={
          showChat && !chatMinimized && !songsMinimized
            ? 'grid grid-cols-1 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-7 lg:gap-10 items-start'
            : 'w-full flex flex-col gap-5'
        }
      >
        {/* Global Chat (with semi-transparent Top-20 Donors & Top-3 Activity marquee right above it) */}
        {showChat && !chatMinimized && (
        <div className="min-w-0 flex flex-col">
          {!hasMinimizedPanel && marqueeElement && (
            <div className="mb-1.5 min-h-[26px] flex items-center">{marqueeElement}</div>
          )}

            <div className="border-t border-ink/10 dark:border-white/10 pt-1.5">
              {/* Top Bar inside Chat Field (status left, admin + fullscreen + minimize right) */}
              <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-ink/[0.06] dark:border-white/[0.06]">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    aria-hidden="true"
                    className="w-1.5 h-1.5 rounded-full bg-emerald-500/85 shrink-0"
                  />
                  <span className="text-[11.5px] font-semibold text-pine-night/85 dark:text-cream/85 truncate">
                    Глобальний чат
                  </span>
                  {chatMeta.adminOnly ? (
                    <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-amber-700 dark:text-amber-300 shrink-0">
                      <Lock className="w-2.5 h-2.5" />
                      <span>Лише адмін</span>
                    </span>
                  ) : (chatMeta.slowModeSeconds || 0) > 0 ? (
                    <span className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-amber-700 dark:text-amber-300 tabular-nums shrink-0">
                      <Clock className="w-2.5 h-2.5" />
                      <span>{chatMeta.slowModeSeconds}с</span>
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => setAdminPanelOpen((prev) => !prev)}
                      aria-expanded={adminPanelOpen}
                      aria-label="Керування чатом для адміністратора"
                      title="Керування чатом (режим і блокування)"
                      className={`relative shrink-0 inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors cursor-pointer ${
                        adminPanelOpen
                          ? 'text-pine dark:text-emerald-300 bg-ink/[0.08] dark:bg-white/[0.12]'
                          : 'text-ink-muted/75 dark:text-parchment/65 hover:text-pine-night dark:hover:text-cream hover:bg-ink/[0.06] dark:hover:bg-white/[0.08]'
                      }`}
                    >
                      <Shield className="w-3.5 h-3.5" strokeWidth={1.9} />
                      {(chatMeta.adminOnly || (chatMeta.slowModeSeconds || 0) > 0) && (
                        <span
                          className={`absolute top-1 right-1 w-1.5 h-1.5 rounded-full ${
                            chatMeta.adminOnly ? 'bg-amber-500' : 'bg-emerald-500'
                          }`}
                        />
                      )}
                    </button>
                  )}

                  {onOpenChat && (
                    <button
                      type="button"
                      onClick={handleOpenFullscreenChat}
                      aria-label="Розгорнути чат на весь екран"
                      title="Повноекранний режим чату"
                      className="shrink-0 inline-flex items-center justify-center w-7 h-7 rounded-lg text-ink-muted/75 dark:text-parchment/65 hover:text-pine-night dark:hover:text-cream hover:bg-ink/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                    >
                      <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.9} />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleToggleChatMinimized}
                    aria-expanded={true}
                    aria-label="Згорнути чат до піктограми"
                    title="Згорнути чат"
                    className="shrink-0 inline-flex items-center justify-center w-7 h-7 rounded-lg text-ink-muted/75 dark:text-parchment/65 hover:text-pine-night dark:hover:text-cream hover:bg-ink/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" strokeWidth={2} />
                  </button>
                </div>
              </div>

              {/* Compact Inline Admin Moderation Bar */}
              {isAdmin && adminPanelOpen && (
                <div className="mb-2 p-2.5 rounded-xl bg-ink/[0.035] dark:bg-white/[0.045] border border-ink/10 dark:border-white/10 space-y-2.5 text-xs">
                  {/* Send Mode */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1.5 font-medium text-pine-night dark:text-cream">
                      <Clock className="w-3.5 h-3.5 text-pine dark:text-silver" />
                      Режим відправки:
                    </span>
                    <div className="inline-flex items-center gap-1 flex-wrap">
                      {SLOW_MODE_OPTIONS.map((sec) => {
                        const active = !chatMeta.adminOnly && (chatMeta.slowModeSeconds || 0) === sec;
                        return (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => void handleSetSendMode(sec, false)}
                            className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer tabular-nums ${
                              active
                                ? 'bg-pine text-paper dark:bg-silver dark:text-night font-semibold'
                                : 'bg-ink/[0.06] dark:bg-white/[0.08] text-ink-muted dark:text-parchment hover:text-pine-night dark:hover:text-paper'
                            }`}
                          >
                            {sec === 0 ? 'Всі' : `${sec}с`}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() =>
                          void handleSetSendMode(
                            chatMeta.slowModeSeconds || 0,
                            !Boolean(chatMeta.adminOnly)
                          )
                        }
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                          chatMeta.adminOnly
                            ? 'bg-amber-500 text-night font-semibold'
                            : 'bg-ink/[0.06] dark:bg-white/[0.08] text-amber-800 dark:text-amber-200 hover:bg-amber-500/20'
                        }`}
                      >
                        <Lock className="w-3 h-3" />
                        <span>Лише адмін</span>
                      </button>
                    </div>
                  </div>

                  {/* Quick User Search & Mute / Active Muted List */}
                  <div className="space-y-1.5 pt-1 border-t border-ink/8 dark:border-white/8">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-ink-muted dark:text-parchment/60 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={adminUserQuery}
                        onChange={(e) => setAdminUserQuery(e.target.value)}
                        placeholder="Знайти читача для блокування в чаті..."
                        className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-white/70 dark:bg-night-deep/80 border border-ink/10 dark:border-white/10 text-xs text-pine-night dark:text-paper placeholder:text-ink-muted/65 dark:placeholder:text-parchment/50 focus:outline-none focus:border-pine/50 dark:focus:border-silver/50"
                      />
                      {adminUserQuery && (
                        <button
                          type="button"
                          onClick={() => setAdminUserQuery('')}
                          aria-label="Очистити пошук читача"
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-paper cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {searchingAdminUsers ? (
                      <p className="text-[11px] text-ink-muted dark:text-parchment/60 px-1">
                        Пошук...
                      </p>
                    ) : (
                      adminUserResults.filter((u) => !u.isAdmin).length > 0 && (
                        <div className="max-h-28 overflow-y-auto space-y-1 pr-0.5">
                          {adminUserResults
                            .filter((u) => !u.isAdmin)
                            .slice(0, 5)
                            .map((person) => {
                              const isAlreadyMuted = Boolean(mutedUsers[person.uid]);
                              return (
                                <div
                                  key={person.uid}
                                  className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-white/50 dark:bg-white/[0.04]"
                                >
                                  <span className="flex items-center gap-1.5 min-w-0">
                                    <span className="w-5 h-5 rounded-full overflow-hidden bg-ink/10 dark:bg-white/10 flex items-center justify-center shrink-0">
                                      <ChatAvatar
                                        photoUrl={person.photoUrl}
                                        displayName={person.displayName}
                                      />
                                    </span>
                                    <span className="truncate text-[11.5px] font-medium text-pine-night dark:text-cream">
                                      {person.displayName}
                                    </span>
                                  </span>
                                  {isAlreadyMuted ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleMuteUser(person.uid, person.displayName, 0, true)
                                      }
                                      className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium cursor-pointer shrink-0"
                                    >
                                      Розблокувати
                                    </button>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleMuteUser(person.uid, person.displayName, 15)
                                        }
                                        className="px-1.5 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-200 text-[10.5px] cursor-pointer"
                                      >
                                        15хв
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleMuteUser(person.uid, person.displayName, 60)
                                        }
                                        className="px-1.5 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-200 text-[10.5px] cursor-pointer"
                                      >
                                        1год
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleMuteUser(person.uid, person.displayName, 0)
                                        }
                                        className="px-1.5 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-200 text-[10.5px] cursor-pointer"
                                      >
                                        ∞
                                      </button>
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                        </div>
                      )
                    )}

                    {Object.values(mutedUsers).length > 0 && (
                      <div className="pt-1 flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] text-ink-muted dark:text-parchment/70">
                          Заблоковані:
                        </span>
                        {Object.values(mutedUsers).map((entry) => (
                          <button
                            key={entry.uid}
                            type="button"
                            onClick={() =>
                              void handleMuteUser(entry.uid, entry.displayName || 'Читач', 0, true)
                            }
                            title="Натисніть, щоб розблокувати"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/12 hover:bg-emerald-500/15 text-[11px] text-rose-800 dark:text-rose-200 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors cursor-pointer"
                          >
                            <VolumeX className="w-3 h-3" />
                            <span className="truncate max-w-[120px]">
                              {entry.displayName || entry.uid}
                            </span>
                            <X className="w-3 h-3 opacity-75" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {adminNotice && (
                    <p className="text-[11px] text-emerald-700 dark:text-emerald-300 font-medium">
                      {adminNotice}
                    </p>
                  )}
                </div>
              )}

              {/* Active Send-Mode / Pinned Status Banner */}
              {(chatMeta.pinnedMessage || (chatMeta.adminOnly && !isAdmin)) && (
                <div className="mb-1.5 space-y-1">
                  {chatMeta.pinnedMessage && (
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          const targetEl = document.getElementById(
                            `hero-chat-msg-${chatMeta.pinnedMessage!.id}`
                          );
                          targetEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }}
                        className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <Pin className="w-3 h-3 text-amber-600 dark:text-amber-300 shrink-0" />
                        <span className="font-semibold text-amber-800 dark:text-amber-200 shrink-0">
                          {chatMeta.pinnedMessage.authorName}:
                        </span>
                        <span className="truncate text-pine-night/90 dark:text-cream/90">
                          {chatMeta.pinnedMessage.text}
                        </span>
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => void handleTogglePin(null)}
                          aria-label="Відкріпити повідомлення"
                          className="p-0.5 text-ink-muted hover:text-pine-night dark:text-parchment/70 dark:hover:text-paper cursor-pointer shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="border-b border-ink/10 dark:border-white/10">
                <div
                  ref={listContainerRef}
                  onScroll={handleChatScroll}
                  aria-label="Глобальний чат"
                  className="h-[280px] sm:h-[320px] overflow-y-auto overscroll-contain py-3 pr-1 space-y-2.5 [mask-image:linear-gradient(to_bottom,transparent_0%,rgba(0,0,0,0.4)_5%,rgba(0,0,0,0.85)_10%,black_15%,black_100%)] [-webkit-mask-image:linear-gradient(to_bottom,transparent_0%,rgba(0,0,0,0.4)_5%,rgba(0,0,0,0.85)_10%,black_15%,black_100%)]"
                >
                {loadingChat && visibleMessages.length === 0 ? (
                  <p className="py-10 text-center text-xs text-ink-muted dark:text-parchment/60">
                    Завантаження повідомлень...
                  </p>
                ) : visibleMessages.length === 0 ? (
                  <p className="py-10 text-center text-xs text-ink-muted dark:text-parchment/60 px-3">
                    {messages.length > 0
                      ? 'Сповіщення приховані фільтрами. Напишіть повідомлення або змініть налаштування в меню.'
                      : 'Поки тихо. Напишіть перше повідомлення.'}
                  </p>
                ) : (
                  visibleMessages.map((msg) => {
                    const isSystemMsg = Boolean(msg.isSystem || msg.authorUid === 'system_news');
                    const isOwn =
                      !isSystemMsg &&
                      (msg.authorUid === guestUser.uid ||
                        (Boolean(guestUser.firebaseUid) && msg.authorUid === guestUser.firebaseUid));
                    const canDelete = isOwn || isAdmin;
                    const isPinnedMsg = chatMeta.pinnedMessage?.id === msg.id;
                    const showQuickStrip = longPressMenuId === msg.id || confirmDeleteId === msg.id;
                    const isRadioAttachmentPlaying =
                      msg.attachment?.type === 'radio' &&
                      radioCurrentTrackId === msg.attachment.id &&
                      radioIsPlaying;
                    return (
                      <div
                        id={`hero-chat-msg-${msg.id}`}
                        key={msg.id}
                        onPointerDown={(e) => handleMessagePointerDown(e, msg)}
                        onPointerMove={handleMessagePointerMove}
                        onPointerUp={cancelMessageLongPress}
                        onPointerCancel={cancelMessageLongPress}
                        onContextMenu={(e) => {
                          const target = e.target as HTMLElement | null;
                          if (target?.closest('button, a, input, textarea')) return;
                          e.preventDefault();
                          triggerHapticFeedback(12);
                          activateMessageReply(msg);
                        }}
                        className={`group/msg flex items-start gap-2.5 min-w-0 rounded-lg px-1 py-0.5 transition-colors select-text ${
                          showQuickStrip
                            ? 'bg-ink/[0.045] dark:bg-white/[0.05]'
                            : 'hover:bg-ink/[0.025] dark:hover:bg-white/[0.025]'
                        }`}
                      >
                        <span
                          className={`w-6 h-6 rounded-full flex items-center justify-center overflow-hidden shrink-0 mt-0.5 ${
                            isSystemMsg
                              ? 'bg-amber-500/12 dark:bg-white/10'
                              : 'bg-ink/8 dark:bg-white/10'
                          }`}
                        >
                          {isSystemMsg ? (
                            <SystemNewsIcon kind={msg.systemKind} className="w-3.5 h-3.5" />
                          ) : (
                            <ChatAvatar photoUrl={msg.authorPhotoUrl} displayName={msg.authorName} />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5 min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap text-xs leading-tight min-w-0">
                              <span
                                className={`font-semibold truncate max-w-[180px] sm:max-w-[240px] ${
                                  isSystemMsg
                                    ? 'text-amber-700 dark:text-amber-300'
                                    : msg.isAdmin
                                    ? 'text-amber-700 dark:text-amber-300'
                                    : isOwn
                                    ? 'text-pine dark:text-emerald-300'
                                    : 'text-pine-night dark:text-cream'
                                }`}
                              >
                                {msg.authorName}
                              </span>
                              {!isSystemMsg && (
                                <>
                                  {msg.isAdmin && (
                                    <Crown
                                      className="w-3 h-3 text-amber-500 dark:text-amber-300 shrink-0"
                                      aria-label="Автор"
                                    />
                                  )}
                                  <UserRankBadges badges={msg.authorBadges} size="xs" />
                                </>
                              )}
                              {isPinnedMsg && (
                                <Pin className="w-2.5 h-2.5 text-amber-600 dark:text-amber-300 shrink-0" />
                              )}
                              <span className="text-[11px] text-ink-muted/75 dark:text-parchment/55 tabular-nums">
                                · {formatMessageTime(msg.createdAt)}
                              </span>
                            </div>

                            <button
                              type="button"
                              onClick={() => activateMessageReply(msg)}
                              aria-label={`Відповісти ${msg.authorName}`}
                              title="Відповісти (або утримуйте повідомлення)"
                              className="opacity-0 group-hover/msg:opacity-100 focus:opacity-100 p-1 rounded text-ink-muted/70 hover:text-pine-night dark:text-parchment/55 dark:hover:text-paper transition-opacity cursor-pointer shrink-0"
                            >
                              <CornerUpLeft className="w-3 h-3" />
                            </button>
                          </div>

                          {msg.replyTo && (
                            <p className="mt-0.5 text-[11px] text-ink-muted dark:text-parchment/60 truncate">
                              ↳ {msg.replyTo.authorName}: {msg.replyTo.text}
                            </p>
                          )}

                          {isSystemMsg && (msg.attachment || msg.systemKind === 'donation') ? (
                            <button
                              type="button"
                              onClick={() => {
                                if (msg.attachment) {
                                  handleAttachmentClick(msg.attachment);
                                } else {
                                  onOpenLeaderboard();
                                }
                              }}
                              className="mt-0.5 block w-full text-left text-[13.5px] leading-snug text-ink/90 dark:text-cream/90 hover:text-amber-800 dark:hover:text-amber-200 hover:underline decoration-amber-600/50 dark:decoration-amber-300/50 underline-offset-2 break-words whitespace-pre-wrap transition-colors cursor-pointer"
                            >
                              {renderHighlightedText(msg.text, '', guestUser.displayName)}
                            </button>
                          ) : (
                            <p className="mt-0.5 text-[13.5px] leading-snug text-ink/90 dark:text-cream/90 break-words whitespace-pre-wrap">
                              {renderHighlightedText(msg.text, '', guestUser.displayName)}
                            </p>
                          )}

                          {msg.attachment && (
                            msg.attachment.type === 'radio' ? (
                              <button
                                type="button"
                                onClick={() => handleAttachmentClick(msg.attachment!)}
                                className={`mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer max-w-full ${
                                  isRadioAttachmentPlaying
                                    ? 'bg-pine text-paper dark:bg-emerald-400/20 dark:text-emerald-200 border border-pine/25 dark:border-emerald-400/35'
                                    : 'bg-ink/[0.06] hover:bg-ink/[0.1] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-pine-night dark:text-cream border border-ink/10 dark:border-white/10'
                                }`}
                              >
                                {isRadioAttachmentPlaying ? (
                                  <Pause className="w-3.5 h-3.5 fill-current shrink-0" />
                                ) : (
                                  <Play className="w-3.5 h-3.5 fill-current shrink-0 translate-x-[0.5px]" />
                                )}
                                <span className="shrink-0">
                                  {isRadioAttachmentPlaying ? 'Пауза' : 'Слухати'}
                                </span>
                                <span className="truncate opacity-85">
                                  · {msg.attachment.title}
                                </span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleAttachmentClick(msg.attachment!)}
                                className="mt-1 inline-flex items-center gap-1.5 text-xs text-pine dark:text-emerald-300 hover:underline underline-offset-2 cursor-pointer max-w-full"
                              >
                                <AttachmentBadgeIcon type={msg.attachment.type} />
                                <span className="truncate">
                                  {getAttachmentTypeLabel(msg.attachment.type)}: {msg.attachment.title}
                                </span>
                                <ArrowUpRight className="w-3 h-3 shrink-0 opacity-75" />
                              </button>
                            )
                          )}

                          {/* Long-press Quick Action Bar (Reply + Admin/Owner actions) */}
                          {showQuickStrip && (
                            <div className="mt-1.5 flex items-center gap-1 flex-wrap text-[11px]">
                              {confirmDeleteId === msg.id ? (
                                <>
                                  <span className="text-rose-600 dark:text-rose-300 font-medium mr-0.5">
                                    Видалити?
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteMessage(msg.id)}
                                    className="px-2 py-0.5 rounded bg-rose-500 text-white font-semibold cursor-pointer"
                                  >
                                    Так
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="px-2 py-0.5 rounded bg-ink/10 dark:bg-white/10 text-pine-night dark:text-cream cursor-pointer"
                                  >
                                    Ні
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => activateMessageReply(msg)}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-ink/[0.07] dark:bg-white/10 text-pine-night dark:text-paper cursor-pointer"
                                  >
                                    <CornerUpLeft className="w-3 h-3" />
                                    <span>Відповісти</span>
                                  </button>
                                  {isAdmin && (
                                    <button
                                      type="button"
                                      onClick={() => void handleTogglePin(msg)}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 text-amber-800 dark:text-amber-200 cursor-pointer"
                                    >
                                      {isPinnedMsg ? (
                                        <PinOff className="w-3 h-3" />
                                      ) : (
                                        <Pin className="w-3 h-3" />
                                      )}
                                      <span>{isPinnedMsg ? 'Відкріпити' : 'Закріпити'}</span>
                                    </button>
                                  )}
                                  {isAdmin && !isOwn && !msg.isAdmin && !isSystemMsg && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleMuteUser(msg.authorUid, msg.authorName, 15)
                                        }
                                        className="px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-200 cursor-pointer"
                                      >
                                        Блок 15хв
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleMuteUser(msg.authorUid, msg.authorName, 60)
                                        }
                                        className="px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-200 cursor-pointer"
                                      >
                                        1год
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleMuteUser(msg.authorUid, msg.authorName, 0)
                                        }
                                        className="px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-200 cursor-pointer"
                                      >
                                        ∞
                                      </button>
                                    </>
                                  )}
                                  {canDelete && (
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteMessage(msg.id)}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/15 text-rose-700 dark:text-rose-200 cursor-pointer"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                      <span>Видалити</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setLongPressMenuId(null)}
                                    aria-label="Сховати дії"
                                    className="p-0.5 text-ink-muted dark:text-parchment/60 hover:text-pine-night dark:hover:text-paper cursor-pointer ml-auto"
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
              </div>

              {isAdminOnlyLocked && (
                <div className="mt-2 px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[11.5px] text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  <span>Зараз у чаті ввімкнено режим: писати може лише адміністратор.</span>
                </div>
              )}

              {replyingTo && (
                <div className="mt-2 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-ink/[0.045] dark:bg-white/[0.06] border border-ink/10 dark:border-white/10">
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold text-pine dark:text-emerald-300 flex items-center gap-1 truncate">
                      <CornerUpLeft className="w-3 h-3 shrink-0" />
                      <span>Відповідь {replyingTo.authorName}</span>
                    </p>
                    <p className="text-[11px] text-ink-muted dark:text-parchment/75 truncate">
                      {replyingTo.text}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyingTo(null)}
                    aria-label="Скасувати відповідь"
                    className="p-1 text-ink-muted hover:text-pine-night dark:text-parchment/70 dark:hover:text-paper cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <form
                onSubmit={handleSend}
                className="relative pt-2 flex items-center gap-2"
              >
                {mentionSuggestions.length > 0 && (
                  <div className="absolute bottom-full left-0 right-0 mb-1.5 z-30 rounded-xl bg-paper dark:bg-night-panel border border-ink/12 dark:border-white/15 shadow-2xl overflow-hidden py-1 max-h-52 overflow-y-auto">
                    {mentionSuggestions.map((person, idx) => (
                      <button
                        key={person.uid}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleApplyMention(person.displayName);
                        }}
                        className={`w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-xs transition-colors cursor-pointer ${
                          idx === mentionIndex
                            ? 'bg-ink/[0.08] dark:bg-white/12 text-pine-night dark:text-paper'
                            : 'text-ink-muted dark:text-cream hover:bg-ink/[0.04] dark:hover:bg-white/[0.06]'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="w-5 h-5 rounded-full bg-ink/10 dark:bg-night-elevated overflow-hidden flex items-center justify-center shrink-0">
                            <ChatAvatar
                              photoUrl={person.photoUrl}
                              displayName={person.displayName}
                            />
                          </span>
                          <span className="font-medium truncate">@{person.displayName}</span>
                        </span>
                        <span className="flex items-center gap-1 shrink-0">
                          {person.isAdmin && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-800 dark:text-amber-200 font-semibold">
                              Адмін
                            </span>
                          )}
                          {!person.isAdmin && person.badges && (
                            <UserRankBadges badges={person.badges} size="xs" />
                          )}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                <input
                  ref={chatInputRef}
                  type="text"
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value.slice(0, 600));
                    setDraftCursorPos(e.currentTarget.selectionStart);
                  }}
                  onClick={(e) => setDraftCursorPos(e.currentTarget.selectionStart)}
                  onKeyUp={(e) => setDraftCursorPos(e.currentTarget.selectionStart)}
                  onSelect={(e) => setDraftCursorPos(e.currentTarget.selectionStart)}
                  onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
                    if (mentionSuggestions.length > 0) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setMentionIndex((i) => (i + 1) % mentionSuggestions.length);
                        return;
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setMentionIndex(
                          (i) => (i - 1 + mentionSuggestions.length) % mentionSuggestions.length
                        );
                        return;
                      }
                      if (e.key === 'Tab' || e.key === 'Enter') {
                        e.preventDefault();
                        const chosen = mentionSuggestions[mentionIndex];
                        if (chosen) handleApplyMention(chosen.displayName);
                        return;
                      }
                    }
                  }}
                  placeholder={
                    isAdminOnlyLocked
                      ? 'Пише лише адміністратор'
                      : isUserMutedActive
                      ? 'Можливість писати тимчасово обмежено'
                      : slowModeCooldownSec > 0 && !isAdmin
                      ? `Зачекайте ${slowModeCooldownSec} с...`
                      : replyingTo
                      ? `Відповідь ${replyingTo.authorName}...`
                      : 'Написати в чат (або @імʼя)...'
                  }
                  disabled={isComposerLocked}
                  maxLength={600}
                  className="min-w-0 flex-1 bg-transparent border-0 py-2 text-sm text-pine-night dark:text-cream placeholder:text-ink-muted/65 dark:placeholder:text-parchment/50 focus:outline-none disabled:opacity-55"
                />
                <button
                  type="submit"
                  disabled={!draft.trim() || isComposerLocked || (slowModeCooldownSec > 0 && !isAdmin)}
                  aria-label="Надіслати повідомлення"
                  className="inline-flex items-center justify-center w-9 h-9 text-pine-night dark:text-cream hover:text-pine dark:hover:text-emerald-300 disabled:opacity-35 transition-colors cursor-pointer disabled:cursor-default shrink-0"
                >
                  <SendHorizontal className="w-4 h-4" strokeWidth={1.9} />
                </button>
              </form>

              {chatError && (
                <p className="mt-1 text-xs text-red-600 dark:text-red-400">{chatError}</p>
              )}
            </div>
        </div>
        )}

        {/* Unified Song List (Frameless & Simplified) */}
        {!songsMinimized && (
        <div className="min-w-0 flex flex-col">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-ink/10 dark:border-white/10">
            {/* Left: Усі, Вподобано, Плейлист */}
            <div className="flex items-center gap-1 sm:gap-1.5 overflow-x-auto no-scrollbar">
              <button
                type="button"
                onClick={() => {
                  setSongTab('all');
                  useRadioStore.getState().setRadioPlaybackScope('all');
                }}
                className={`min-h-[32px] px-2.5 py-1 rounded-md text-xs transition-colors whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5 ${
                  songTab === 'all'
                    ? 'font-semibold text-pine-night dark:text-cream bg-ink/[0.07] dark:bg-white/[0.1]'
                    : 'font-medium text-ink-muted/80 dark:text-parchment/65 hover:text-pine-night dark:hover:text-cream hover:bg-ink/[0.03] dark:hover:bg-white/[0.04]'
                }`}
              >
                <span>Усі</span>
                <span className="font-mono text-[11px] tabular-nums opacity-60">
                  {allRadioTracks.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSongTab('liked');
                  useRadioStore.getState().setRadioPlaybackScope('saved');
                }}
                className={`min-h-[32px] px-2.5 py-1 rounded-md text-xs transition-colors whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5 ${
                  songTab === 'liked'
                    ? 'font-semibold text-pine-night dark:text-cream bg-ink/[0.07] dark:bg-white/[0.1]'
                    : 'font-medium text-ink-muted/80 dark:text-parchment/65 hover:text-pine-night dark:hover:text-cream hover:bg-ink/[0.03] dark:hover:bg-white/[0.04]'
                }`}
              >
                <span>Вподобано</span>
                {savedRadioTracks.length > 0 && (
                  <span className="font-mono text-[11px] tabular-nums opacity-60">
                    {savedRadioTracks.length}
                  </span>
                )}
              </button>

              {onOpenWeeklyMusic && (
                <button
                  type="button"
                  onClick={onOpenWeeklyMusic}
                  aria-label="Відкрити музичні плейлисти"
                  className="min-h-[32px] px-2.5 py-1 rounded-md text-xs font-medium text-ink-muted/80 dark:text-parchment/65 hover:text-pine-night dark:hover:text-cream hover:bg-ink/[0.03] dark:hover:bg-white/[0.04] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <span>Плейлист</span>
                </button>
              )}
            </div>

            {/* Right: Filter (лійка) with options По новизні / За популярністю (лайки) */}
            <div className="flex items-center gap-1 shrink-0 relative" ref={filterMenuRef}>
              <button
                type="button"
                onClick={() => setFilterMenuOpen((prev) => !prev)}
                aria-expanded={filterMenuOpen}
                aria-label="Фільтри сортування пісень"
                title="Фільтрувати пісні"
                className="inline-flex items-center gap-1.5 min-h-[32px] px-2 rounded-md text-xs font-medium text-ink-muted dark:text-parchment/80 hover:text-pine-night dark:hover:text-cream hover:bg-ink/[0.04] dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                <Filter className="w-3.5 h-3.5 text-pine dark:text-silver shrink-0" />
                <span className="hidden sm:inline">
                  {radioListSort === 'likes' ? 'За популярністю' : 'По новизні'}
                </span>
                <ChevronDown
                  className={`w-3 h-3 opacity-60 transition-transform duration-200 ${
                    filterMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              <button
                type="button"
                onClick={onOpenRadio}
                aria-label="Відкрити сторінку всіх пісень"
                title="Відкрити сторінку «Пісні»"
                className="inline-flex items-center justify-center min-h-[32px] min-w-[32px] rounded-md text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-cream hover:bg-ink/[0.04] dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.8} />
              </button>

              <button
                type="button"
                onClick={handleToggleSongsMinimized}
                aria-expanded={true}
                aria-label="Згорнути список пісень до піктограми"
                title="Згорнути список пісень"
                className="inline-flex items-center justify-center min-h-[32px] min-w-[32px] rounded-md text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-cream hover:bg-ink/[0.04] dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                <Minus className="w-3.5 h-3.5" strokeWidth={2} />
              </button>

              {filterMenuOpen && (
                <div className="absolute right-0 top-full mt-1.5 z-30 w-52 rounded-xl bg-paper dark:bg-night-panel border border-ink/10 dark:border-white/10 shadow-xl p-1.5 space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setRadioListSort('newest');
                      setFilterMenuOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                      radioListSort === 'newest'
                        ? 'bg-ink/[0.06] dark:bg-white/[0.1] text-pine-night dark:text-cream font-semibold'
                        : 'text-ink-muted dark:text-parchment hover:bg-ink/[0.04] dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    <span>По новизні</span>
                    {radioListSort === 'newest' && (
                      <Check className="w-3.5 h-3.5 text-pine dark:text-emerald-400" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setRadioListSort('likes');
                      setFilterMenuOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                      radioListSort === 'likes'
                        ? 'bg-ink/[0.06] dark:bg-white/[0.1] text-pine-night dark:text-cream font-semibold'
                        : 'text-ink-muted dark:text-parchment hover:bg-ink/[0.04] dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    <span>За популярністю (лайки)</span>
                    {radioListSort === 'likes' && (
                      <Check className="w-3.5 h-3.5 text-pine dark:text-emerald-400" />
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="py-2 space-y-0.5">
            {displayedSongs.length === 0 ? (
              <p className="py-10 text-center text-xs text-ink-muted dark:text-parchment/60">
                {songTab === 'liked'
                  ? 'У вас ще немає вподобаних пісень. Натисніть сердечко біля будь-якої пісні, щоб додати її сюди.'
                  : 'Список пісень завантажується...'}
              </p>
            ) : (
              <ol className="space-y-0.5">
                {homeSongs.map((track, index) => {
                  const rank = index + 1;
                  const isActive = radioCurrentTrackId === track.id;
                  const likes = Number(track.likesCount || 0);
                  const liked = isTrackLiked(track);
                  return (
                    <li key={track.id}>
                      <div
                        className={`group/song w-full flex items-center justify-between gap-2.5 py-1.5 px-1.5 rounded-md text-left transition-colors ${
                          isActive
                            ? 'bg-ink/[0.06] dark:bg-white/[0.07]'
                            : 'hover:bg-ink/[0.03] dark:hover:bg-white/[0.03]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handlePlaySong(track)}
                          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <span
                            className={`w-5 text-xs font-mono tabular-nums text-right shrink-0 ${
                              radioListSort === 'likes'
                                ? getRankNumberClass(rank)
                                : 'text-ink-muted/80 dark:text-parchment/60 font-normal'
                            }`}
                          >
                            {rank}
                          </span>
                          <TrackMiniArtwork
                            artworkUrl={track.artworkUrl}
                            isActive={isActive}
                            isPlaying={radioIsPlaying}
                          />
                          <div className="min-w-0 flex-1">
                            <p
                              className={`text-[13px] font-medium truncate ${
                                isActive
                                  ? 'text-pine dark:text-emerald-300'
                                  : 'text-pine-night dark:text-cream'
                              }`}
                            >
                              {track.title}
                            </p>
                            {track.artist && (
                              <p className="text-[11px] text-ink-muted dark:text-parchment/65 truncate">
                                {track.artist}
                              </p>
                            )}
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void toggleTrackLike(track, 'home_song_list');
                          }}
                          disabled={likingTrackId === track.id}
                          aria-label={
                            liked
                              ? `Прибрати «${track.title}» з вподобаних`
                              : `Додати «${track.title}» до вподобаних`
                          }
                          title={liked ? 'Вподобано' : 'Вподобати'}
                          className="inline-flex items-center gap-1 min-h-[32px] px-2 rounded-md text-xs font-mono tabular-nums text-ink-muted dark:text-parchment/80 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer shrink-0 disabled:opacity-40"
                        >
                          <Heart
                            className={`w-3.5 h-3.5 transition-colors ${
                              liked
                                ? 'text-rose-500 fill-rose-500'
                                : 'opacity-65 hover:opacity-100 hover:text-rose-500'
                            }`}
                            aria-hidden="true"
                          />
                          <span>{likes}</span>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            {displayedSongs.length > 10 && (
              <div className="pt-2.5">
                <button
                  type="button"
                  onClick={() => setAllSongsModalOpen(true)}
                  aria-label="Розгорнути список пісень у новому вікні"
                  className="w-full min-h-[38px] py-2 px-3 rounded-xl text-xs font-semibold text-pine-night dark:text-cream bg-ink/[0.04] dark:bg-white/[0.05] hover:bg-ink/[0.08] dark:hover:bg-white/[0.09] transition-colors cursor-pointer inline-flex items-center justify-center gap-2"
                >
                  <Music className="w-3.5 h-3.5 opacity-70" />
                  <span>Розгорнути список пісень</span>
                  <span className="font-mono text-[11px] opacity-60">
                    ({displayedSongs.length})
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
        )}
      </div>

      <AllSongsModal
        isOpen={allSongsModalOpen}
        onClose={() => setAllSongsModalOpen(false)}
        allTracks={allRadioTracks}
        savedTracks={savedRadioTracks}
        currentTrackId={radioCurrentTrackId}
        isPlaying={radioIsPlaying}
        onPlaySong={handlePlaySong}
        likingTrackId={likingTrackId}
        isTrackLiked={isTrackLiked}
        onToggleLike={(track) => void toggleTrackLike(track, 'all_songs_modal')}
        listSort={radioListSort}
        onListSortChange={setRadioListSort}
        onOpenFullSection={onOpenRadio}
        initialTab={songTab}
      />
    </div>
  );
});
