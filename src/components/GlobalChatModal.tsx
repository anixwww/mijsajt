import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ChevronDown,
  Clock,
  CornerUpLeft,
  History,
  Lock,
  LogIn,
  MessagesSquare,
  Pause,
  Pin,
  Play,
  Search,
  Shield,
  VolumeX,
  X,
} from 'lucide-react';
import { List, useDynamicRowHeight, type ListImperativeAPI } from 'react-window';
import type {
  ChatMessageAttachment,
  ChatMetaState,
  ChatMutedUserEntry,
  ChatReportRecord,
  GlobalChatMessage,
  GuestUser,
  UserTopBadges,
} from '../types.ts';
import { useUiStore } from '../store/useUiStore.ts';
import {
  doesChatSongMatchActive,
  refreshCatalogForNewsMessageIfNeeded,
  resolveMessageSongAttachment,
} from '../utils/chatPlayback.ts';
import { triggerHapticFeedback, triggerLikeHapticFeedback } from '../utils/haptics.ts';
import {
  applyMentionToDraft,
  useChatMentionAutocomplete,
} from '../utils/useChatMentionAutocomplete.ts';
import {
  clearAllChatMessagesInFirestore,
  clearCachedGlobalChatState,
  fetchOlderGlobalChatMessagesFromFirestore,
  generateChatMessageId,
  getCachedGlobalChatState,
  prewarmChatFirestore,
  resolveSystemNewsKind,
  saveCachedGlobalChatState,
  subscribeGlobalChatMessages,
  type ChatAuthorMeta,
} from '../utils/chatFirestore.ts';
import {
  ChatAvatar,
  formatMessageTime,
  getSystemNewsIconColorClass,
  renderHighlightedText,
  SystemNewsIcon,
} from './chat/chatHelpers.tsx';
import { ChatMessageRow, type ChatMessageRowData } from './chat/ChatMessageItem.tsx';
import { ChatSearchBar } from './chat/ChatSearchBar.tsx';
import { ChatModerationPanel } from './chat/ChatModerationPanel.tsx';
import { SocialPlatformIcon } from './SocialIcons.tsx';
import { UserRankBadges } from './UserRankBadges.tsx';

interface GlobalChatModalProps {
  isOpen: boolean;
  inline?: boolean;
  onClose: () => void;
  guestUser: GuestUser | null;
  isAdmin: boolean;
  getGuestToken: (forceRefresh?: boolean) => Promise<string | null>;
  getAdminToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onOpenAuthModal: () => void;
  onGuestUserUpdated?: (user: GuestUser) => void;
  onOpenAttachment?: (attachment: ChatMessageAttachment) => void;
  onPlaySongAttachment?: (attachment: ChatMessageAttachment) => void;
  activePlayingSongId?: string | null;
  activePlayingSongUrl?: string | null;
  isSongPlaying?: boolean;
}

type WsStatus = 'connecting' | 'connected' | 'reconnecting';

export const GlobalChatModal = memo(function GlobalChatModal({
  isOpen,
  inline = false,
  onClose,
  guestUser,
  isAdmin,
  getGuestToken,
  getAdminToken,
  onOpenAuthModal,
  onOpenAttachment,
  onPlaySongAttachment,
  activePlayingSongId = null,
  activePlayingSongUrl = null,
  isSongPlaying = false,
}: GlobalChatModalProps) {
  const initialCacheRef = useRef<ReturnType<typeof getCachedGlobalChatState> | null>(null);
  if (!initialCacheRef.current) {
    initialCacheRef.current = getCachedGlobalChatState();
  }

  const isFullscreen = useUiStore((s) => s.chatFullscreen);
  const setChatFullscreen = useUiStore((s) => s.setChatFullscreen);

  const [messages, setMessages] = useState<GlobalChatMessage[]>(
    () => initialCacheRef.current?.messages || []
  );
  const [chatMeta, setChatMeta] = useState<ChatMetaState>(
    () =>
      initialCacheRef.current?.chatMeta || {
        pinnedMessage: null,
        slowModeSeconds: 0,
      }
  );
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingOlderHistory, setLoadingOlderHistory] = useState(false);
  const [isNearTop, setIsNearTop] = useState(false);
  const [myMute, setMyMute] = useState<ChatMutedUserEntry | null>(null);
  const [mutedUsers, setMutedUsers] = useState<Record<string, ChatMutedUserEntry>>({});
  const [reports, setReports] = useState<ChatReportRecord[]>([]);
  const [unresolvedReportsCount, setUnresolvedReportsCount] = useState(0);
  const [reportingMessage, setReportingMessage] = useState<GlobalChatMessage | null>(null);
  const [reportReason, setReportReason] = useState('Образи або переслідування');
  const [submittingReport, setSubmittingReport] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [loadingReports, setLoadingReports] = useState(false);
  const loadAdminModerationRef = useRef<() => Promise<void>>(async () => {});

  const [wsStatus, setWsStatus] = useState<WsStatus>('connecting');
  const [firestoreConnected, setFirestoreConnected] = useState<boolean>(false);
  const [loadingInitial, setLoadingInitial] = useState<boolean>(
    () => (initialCacheRef.current?.messages.length || 0) === 0
  );
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [replyingTo, setReplyingTo] = useState<GlobalChatMessage | null>(null);

  const [activeActionMenuId, setActiveActionMenuId] = useState<string | null>(null);
  const [activeReactionPickerId, setActiveReactionPickerId] = useState<string | null>(null);
  const [activeMuteMenuId, setActiveMuteMenuId] = useState<string | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [reportedMessageIds, setReportedMessageIds] = useState<Set<string>>(() => new Set());

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatchCursor, setSearchMatchCursor] = useState(0);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);

  const [moderationPanelOpen, setModerationPanelOpen] = useState(false);
  const moderationPanelOpenRef = useRef(moderationPanelOpen);
  moderationPanelOpenRef.current = moderationPanelOpen;
  const isAdminRef = useRef(isAdmin);
  isAdminRef.current = isAdmin;
  const [confirmClearChat, setConfirmClearChat] = useState(false);
  const [clearingChat, setClearingChat] = useState(false);
  const [pinnedExpanded, setPinnedExpanded] = useState(false);

  const [typingUsers, setTypingUsers] = useState<Record<string, { displayName: string; expiresAt: number }>>({});
  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const [unreadWhileScrolled, setUnreadWhileScrolled] = useState(0);
  const [slowModeCooldownSec, setSlowModeCooldownSec] = useState(0);
  const [draftCursorPos, setDraftCursorPos] = useState<number | null>(null);

  const [liveBadges, setLiveBadges] = useState<UserTopBadges | undefined>(guestUser?.badges);
  const [savedDonorText, setSavedDonorText] = useState(guestUser?.donorChatText || '');

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const fallbackPollRef = useRef<number | null>(null);
  const typingStopTimerRef = useRef<number | null>(null);
  const lastTypingEmitMsRef = useRef<number>(0);
  const isTypingActiveRef = useRef<boolean>(false);
  const highlightTimerRef = useRef<number | null>(null);
  const pendingSendTimersRef = useRef<Map<string, number>>(new Map());
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const deletedIdsRef = useRef<Set<string>>(new Set());
  const firestoreKnownIdsRef = useRef<Set<string>>(new Set());
  const serverHasMoreRef = useRef(false);
  const firestoreHasMoreRef = useRef(false);
  const pendingHistoryAnchorIdRef = useRef<string | null>(null);
  const chatMetaRef = useRef<ChatMetaState>(chatMeta);
  chatMetaRef.current = chatMeta;
  const chatClearedAtMsRef = useRef<number>(initialCacheRef.current?.clearedAtMs || 0);
  const authorMetaByUidRef = useRef<Record<string, ChatAuthorMeta>>(
    initialCacheRef.current?.authorMetaByUid || {}
  );
  const visibleMessages = useMemo(
    () => messages.filter((m) => !m.isSystem && m.authorUid !== 'system_news'),
    [messages]
  );
  const listRef = useRef<ListImperativeAPI | null>(null);
  const messagesCountRef = useRef(visibleMessages.length);
  messagesCountRef.current = visibleMessages.length;
  const messagesRefSnapshot = useRef(messages);
  messagesRefSnapshot.current = messages;
  const dynamicRowHeight = useDynamicRowHeight({
    defaultRowHeight: 88,
    key: `${isOpen ? 'open' : 'closed'}-${visibleMessages[0]?.id ?? 'empty'}`,
  });
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const guestUserRef = useRef(guestUser);
  guestUserRef.current = guestUser;
  const getGuestTokenRef = useRef(getGuestToken);
  getGuestTokenRef.current = getGuestToken;
  const getAdminTokenRef = useRef(getAdminToken);
  getAdminTokenRef.current = getAdminToken;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const scrollToBottom = useCallback(
    (smooth = false) => {
      const api = listRef.current;
      const count = messagesCountRef.current;
      if (!api || count <= 0) return;
      shouldAutoScrollRef.current = true;
      setIsScrolledUp(false);
      setUnreadWhileScrolled(0);
      api.scrollToRow({
        index: count - 1,
        align: 'end',
        behavior: smooth ? 'smooth' : 'auto',
      });
    },
    [listRef]
  );

  const scrollToBottomRef = useRef(scrollToBottom);
  scrollToBottomRef.current = scrollToBottom;

  const resolveToken = useCallback(async (preferAdmin = false): Promise<string | null> => {
    if (preferAdmin && getAdminTokenRef.current) {
      const adminToken = await getAdminTokenRef.current().catch(() => null);
      if (adminToken) return adminToken;
    }
    return getGuestTokenRef.current().catch(() => null);
  }, []);

  const syncAuthOnSocket = useCallback(async (socket: WebSocket) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      const token = await getGuestTokenRef.current();
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'auth', token: token || '' }));
      }
    } catch {
      // Ignore auth sync failure
    }
  }, []);

  const syncAuthOnSocketRef = useRef(syncAuthOnSocket);
  syncAuthOnSocketRef.current = syncAuthOnSocket;

  const clearPendingTimer = useCallback((clientMessageId?: string) => {
    if (!clientMessageId) return;
    const timer = pendingSendTimersRef.current.get(clientMessageId);
    if (timer) {
      window.clearTimeout(timer);
      pendingSendTimersRef.current.delete(clientMessageId);
    }
  }, []);

  const applyChatClearedCutoff = useCallback((rawIso?: string | null) => {
    if (typeof rawIso !== 'string' || !rawIso.trim()) return;
    const parsedMs = Date.parse(rawIso);
    if (!Number.isFinite(parsedMs) || parsedMs <= chatClearedAtMsRef.current) return;
    chatClearedAtMsRef.current = parsedMs;
    setMessages((prev) => {
      const next = prev.filter((m) => (Date.parse(m.createdAt) || 0) > parsedMs);
      if (next.length !== prev.length) {
        const keptIds = new Set(next.map((m) => m.id));
        for (const knownId of Array.from(firestoreKnownIdsRef.current)) {
          if (!keptIds.has(knownId)) firestoreKnownIdsRef.current.delete(knownId);
        }
      }
      saveCachedGlobalChatState(next, authorMetaByUidRef.current, chatMetaRef.current, parsedMs);
      return next;
    });
  }, []);

  const applyChatClearedCutoffRef = useRef(applyChatClearedCutoff);
  applyChatClearedCutoffRef.current = applyChatClearedCutoff;

  const mergeIncomingMessages = useCallback(
    (
      incomingList: GlobalChatMessage[],
      mode: 'merge' | 'authoritative' | 'firestore' | 'server-latest' | 'server-full' = 'merge'
    ) => {
      const clearCutoffMs = chatClearedAtMsRef.current;
      const metaMap = authorMetaByUidRef.current;
      for (const msg of incomingList) {
        if (!msg.authorUid || msg.isSystem || msg.authorUid === 'system_news') continue;
        const prevMeta = metaMap[msg.authorUid] || {};
        if (msg.authorBadges || msg.authorDonorText || msg.authorPhotoUrl) {
          metaMap[msg.authorUid] = {
            badges: msg.authorBadges ?? prevMeta.badges,
            donorText: msg.authorDonorText ?? prevMeta.donorText,
            photoUrl: msg.authorPhotoUrl ?? prevMeta.photoUrl,
          };
        }
      }

      const enrichWithMeta = (msg: GlobalChatMessage): GlobalChatMessage => {
        if (msg.isSystem || msg.authorUid === 'system_news') return msg;
        const meta = metaMap[msg.authorUid];
        if (!meta) return msg;
        const resolvedBadges = msg.authorBadges || meta.badges;
        const resolvedDonorText =
          resolvedBadges?.donorRank && resolvedBadges.donorRank <= 3
            ? msg.authorDonorText || meta.donorText
            : undefined;
        const resolvedPhoto = msg.authorPhotoUrl || meta.photoUrl;
        if (
          resolvedBadges === msg.authorBadges &&
          resolvedDonorText === msg.authorDonorText &&
          resolvedPhoto === msg.authorPhotoUrl
        ) {
          return msg;
        }
        return {
          ...msg,
          ...(resolvedPhoto ? { authorPhotoUrl: resolvedPhoto } : {}),
          ...(resolvedBadges ? { authorBadges: resolvedBadges } : {}),
          ...(resolvedDonorText ? { authorDonorText: resolvedDonorText } : {}),
        };
      };

      setMessages((prev) => {
        const byId = new Map<string, GlobalChatMessage>();
        if (mode === 'merge') {
          for (const existing of prev) {
            if (!deletedIdsRef.current.has(existing.id)) {
              byId.set(existing.id, enrichWithMeta(existing));
            }
          }
        } else if (mode === 'server-latest') {
          const incomingIds = new Set(incomingList.map((m) => m.id));
          let oldestIncomingMs = Infinity;
          for (const m of incomingList) {
            const ms = Date.parse(m.createdAt);
            if (Number.isFinite(ms) && ms < oldestIncomingMs) {
              oldestIncomingMs = ms;
            }
          }
          for (const existing of prev) {
            if (deletedIdsRef.current.has(existing.id)) continue;
            const existingMs = Date.parse(existing.createdAt) || 0;
            if (clearCutoffMs > 0 && existingMs <= clearCutoffMs) continue;
            if (
              pendingIdsRef.current.has(existing.id) ||
              incomingIds.has(existing.id) ||
              existingMs < oldestIncomingMs
            ) {
              byId.set(existing.id, enrichWithMeta(existing));
            }
          }
        } else if (mode === 'server-full') {
          const incomingIds = new Set(incomingList.map((m) => m.id));
          for (const existing of prev) {
            if (deletedIdsRef.current.has(existing.id)) continue;
            if (clearCutoffMs > 0 && (Date.parse(existing.createdAt) || 0) <= clearCutoffMs) continue;
            if (
              pendingIdsRef.current.has(existing.id) ||
              firestoreKnownIdsRef.current.has(existing.id) ||
              incomingIds.has(existing.id)
            ) {
              byId.set(existing.id, enrichWithMeta(existing));
            }
          }
        } else if (mode === 'firestore') {
          const incomingIds = new Set(incomingList.map((m) => m.id));
          const isWindowTruncated = incomingList.length >= 100;
          const oldestIncomingMs =
            isWindowTruncated && incomingList.length > 0
              ? Date.parse(incomingList[0].createdAt) || 0
              : Infinity;

          for (const existing of prev) {
            if (deletedIdsRef.current.has(existing.id)) continue;
            const existingMs = Date.parse(existing.createdAt) || 0;
            if (clearCutoffMs > 0 && existingMs <= clearCutoffMs) continue;
            const isPending = pendingIdsRef.current.has(existing.id);
            const inWindow = incomingIds.has(existing.id);
            const olderThanWindow = isWindowTruncated && existingMs < oldestIncomingMs;
            // Preserve non-Firestore messages (e.g. PIN guest / SQLite history) alongside Firestore updates
            const notOwnedByFirestoreSnapshot = !firestoreKnownIdsRef.current.has(existing.id);
            if (isPending || inWindow || olderThanWindow || notOwnedByFirestoreSnapshot) {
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
            const matched = incomingList.find((m) => m.id === id);
            if (!matched || clearCutoffMs <= 0 || (Date.parse(matched.createdAt) || 0) > clearCutoffMs) {
              firestoreKnownIdsRef.current.add(id);
            }
          }
        } else {
          for (const existing of prev) {
            if (
              !deletedIdsRef.current.has(existing.id) &&
              pendingIdsRef.current.has(existing.id)
            ) {
              byId.set(existing.id, enrichWithMeta(existing));
            }
          }
        }

        for (const rawMsg of incomingList) {
          if (!rawMsg?.id || deletedIdsRef.current.has(rawMsg.id)) continue;
          if (clearCutoffMs > 0 && (Date.parse(rawMsg.createdAt) || 0) <= clearCutoffMs) continue;
          const prevEntry = prev.find((p) => p.id === rawMsg.id) || byId.get(rawMsg.id);
          const preserveFirestoreExtras = mode === 'firestore' && prevEntry;
          const mergedText =
            preserveFirestoreExtras && prevEntry.editedAt && !rawMsg.editedAt
              ? prevEntry.text
              : rawMsg.text;
          const mergedEditedAt =
            rawMsg.editedAt ?? (preserveFirestoreExtras ? prevEntry.editedAt : undefined);
          const mergedReactions =
            rawMsg.reactions ?? (preserveFirestoreExtras ? prevEntry.reactions : undefined);
          const mergedAttachment =
            rawMsg.attachment ?? prevEntry?.attachment;
          const resolvedIsSystem = Boolean(
            rawMsg.isSystem || prevEntry?.isSystem || rawMsg.authorUid === 'system_news'
          );
          const resolvedKind = resolveSystemNewsKind({
            systemKind: rawMsg.systemKind ?? prevEntry?.systemKind,
            isSystem: resolvedIsSystem,
            authorUid: rawMsg.authorUid || prevEntry?.authorUid || '',
            text: mergedText,
            attachment: mergedAttachment,
          });

          const merged: GlobalChatMessage = enrichWithMeta({
            ...rawMsg,
            ...(resolvedIsSystem ? { isSystem: true } : {}),
            ...(resolvedKind ? { systemKind: resolvedKind } : {}),
            text: mergedText,
            ...(mergedEditedAt ? { editedAt: mergedEditedAt } : {}),
            ...(mergedReactions && Object.keys(mergedReactions).length > 0
              ? { reactions: mergedReactions }
              : {}),
            ...(mergedAttachment ? { attachment: mergedAttachment } : {}),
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

        const filteredFinal =
          clearCutoffMs > 0
            ? Array.from(byId.values()).filter((m) => (Date.parse(m.createdAt) || 0) > clearCutoffMs)
            : Array.from(byId.values());
        const sorted = filteredFinal
          .sort((a, b) => {
            const ta = Date.parse(a.createdAt) || 0;
            const tb = Date.parse(b.createdAt) || 0;
            if (ta !== tb) return ta - tb;
            return a.id.localeCompare(b.id);
          })
          .slice(-1000);

        saveCachedGlobalChatState(sorted, metaMap, chatMetaRef.current, clearCutoffMs);
        return sorted;
      });
    },
    []
  );

  const mergeIncomingMessagesRef = useRef(mergeIncomingMessages);
  mergeIncomingMessagesRef.current = mergeIncomingMessages;

  useEffect(() => {
    prewarmChatFirestore();
  }, []);

  // Expire typing indicators automatically
  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setTypingUsers((prev) => {
        let changed = false;
        const next: Record<string, { displayName: string; expiresAt: number }> = {};
        for (const [uid, entry] of Object.entries(prev)) {
          if (entry.expiresAt > now) {
            next[uid] = entry;
          } else {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 800);
    return () => window.clearInterval(timer);
  }, [isOpen]);

  // Countdown slow mode timer
  useEffect(() => {
    if (!isOpen || slowModeCooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setSlowModeCooldownSec((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isOpen, slowModeCooldownSec]);

  useEffect(() => {
    if (!isOpen) {
      setConfirmDeleteId(null);
      setReplyingTo(null);
      setActiveActionMenuId(null);
      setActiveReactionPickerId(null);
      setActiveMuteMenuId(null);
      setEditingMessageId(null);
      setSearchOpen(false);
      setSearchQuery('');
      setModerationPanelOpen(false);
      setConfirmClearChat(false);
      setTypingUsers({});
      setFirestoreConnected(false);
      for (const timer of pendingSendTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      pendingSendTimersRef.current.clear();
      if (typingStopTimerRef.current) {
        window.clearTimeout(typingStopTimerRef.current);
        typingStopTimerRef.current = null;
      }
      return;
    }

    let unmounted = false;
    let attempt = 0;
    let unsubscribeFirestore: () => void = () => {};
    shouldAutoScrollRef.current = true;
    setIsScrolledUp(false);
    setIsNearTop(false);
    setUnreadWhileScrolled(0);
    setError(null);
    prewarmChatFirestore();

    void subscribeGlobalChatMessages({
      limitCount: 100,
      onConnected: () => {
        if (!unmounted) {
          setFirestoreConnected(true);
          setLoadingInitial(false);
        }
      },
      onMessages: (fsMessages) => {
        if (unmounted) return;
        setLoadingInitial(false);
        firestoreHasMoreRef.current = fsMessages.length >= 100;
        setHasMoreHistory(serverHasMoreRef.current || firestoreHasMoreRef.current);
        mergeIncomingMessagesRef.current(fsMessages, 'firestore');
        if (shouldAutoScrollRef.current) {
          window.requestAnimationFrame(() => scrollToBottomRef.current(false));
        }
      },
      onError: () => {
        if (!unmounted) {
          setFirestoreConnected(false);
        }
      },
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
        const token = await getGuestTokenRef.current().catch(() => null);
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const res = await fetch('/api/chat/messages', { headers, cache: 'no-store' });
        if (!res.ok) return;
        const json = (await res.json()) as {
          messages?: GlobalChatMessage[];
          hasMore?: boolean;
          chatMeta?: ChatMetaState;
          chatClearedAt?: string;
          currentUserBadges?: UserTopBadges;
          currentUserDonorText?: string;
          myMute?: ChatMutedUserEntry | null;
          mutedUsers?: Record<string, ChatMutedUserEntry>;
          unresolvedReportsCount?: number;
        };
        if (unmounted) return;
        if (json.chatClearedAt) {
          applyChatClearedCutoffRef.current(json.chatClearedAt);
        }
        serverHasMoreRef.current = Boolean(json.hasMore);
        setHasMoreHistory(serverHasMoreRef.current || firestoreHasMoreRef.current);
        if (Array.isArray(json.messages)) {
          mergeIncomingMessagesRef.current(
            json.messages,
            json.hasMore ? 'server-latest' : 'server-full'
          );
        }
        if (json.chatMeta) {
          setChatMeta(json.chatMeta);
          saveCachedGlobalChatState(messagesRefSnapshot.current, authorMetaByUidRef.current, json.chatMeta, chatClearedAtMsRef.current);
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
        if (typeof json.unresolvedReportsCount === 'number') {
          setUnresolvedReportsCount(json.unresolvedReportsCount);
        }
      } catch {
        // Firestore onSnapshot and WebSocket hydrate state
      } finally {
        if (!unmounted) {
          setLoadingInitial(false);
          window.requestAnimationFrame(() => scrollToBottomRef.current(false));
        }
      }
    };

    void fetchSnapshot();

    const connect = () => {
      if (unmounted) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws/chat`;
      setWsStatus(attempt === 0 ? 'connecting' : 'reconnecting');

      const socket = new WebSocket(wsUrl);
      wsRef.current = socket;

      socket.onopen = () => {
        if (unmounted) {
          socket.close();
          return;
        }
        attempt = 0;
        setWsStatus('connected');
        void syncAuthOnSocketRef.current(socket);

        if (pingTimerRef.current) {
          window.clearInterval(pingTimerRef.current);
        }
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
            chatClearedAt?: string;
            clientMessageId?: string;
            id?: string;
            reactions?: Record<string, string[]>;
            uid?: string;
            displayName?: string;
            isTyping?: boolean;
            badges?: UserTopBadges;
            donorChatText?: string;
            authenticated?: boolean;
            myMute?: ChatMutedUserEntry | null;
            mutedUsers?: Record<string, ChatMutedUserEntry>;
            unresolvedReportsCount?: number;
            unresolvedCount?: number;
            retryAfterSec?: number;
            error?: string;
          };

          if (payload.type === 'chat:init') {
            if (payload.chatClearedAt) {
              applyChatClearedCutoffRef.current(payload.chatClearedAt);
            }
            serverHasMoreRef.current = Boolean(payload.hasMore);
            setHasMoreHistory(serverHasMoreRef.current || firestoreHasMoreRef.current);
            if (Array.isArray(payload.messages)) {
              mergeIncomingMessagesRef.current(
                payload.messages,
                payload.hasMore ? 'server-latest' : 'server-full'
              );
              setLoadingInitial(false);
              window.requestAnimationFrame(() => scrollToBottomRef.current(false));
            }
            if (payload.chatMeta) {
              setChatMeta(payload.chatMeta);
              saveCachedGlobalChatState(messagesRefSnapshot.current, authorMetaByUidRef.current, payload.chatMeta, chatClearedAtMsRef.current);
            }
            return;
          }

          if (payload.type === 'chat:refresh' && Array.isArray(payload.messages)) {
            if (payload.chatClearedAt) {
              applyChatClearedCutoffRef.current(payload.chatClearedAt);
            }
            serverHasMoreRef.current = Boolean(payload.hasMore);
            setHasMoreHistory(serverHasMoreRef.current || firestoreHasMoreRef.current);
            mergeIncomingMessagesRef.current(
              payload.messages,
              payload.hasMore ? 'server-latest' : 'server-full'
            );
            if (payload.chatMeta) {
              setChatMeta(payload.chatMeta);
              saveCachedGlobalChatState(messagesRefSnapshot.current, authorMetaByUidRef.current, payload.chatMeta, chatClearedAtMsRef.current);
            }
            return;
          }

          if (payload.type === 'chat:cleared') {
            const parsedClearedMs =
              typeof payload.chatClearedAt === 'string' && payload.chatClearedAt.trim()
                ? Date.parse(payload.chatClearedAt) || Date.now()
                : Date.now();
            chatClearedAtMsRef.current = Math.max(chatClearedAtMsRef.current, parsedClearedMs);
            deletedIdsRef.current.clear();
            firestoreKnownIdsRef.current.clear();
            pendingIdsRef.current.clear();
            for (const timer of pendingSendTimersRef.current.values()) {
              window.clearTimeout(timer);
            }
            pendingSendTimersRef.current.clear();
            serverHasMoreRef.current = false;
            firestoreHasMoreRef.current = false;
            setHasMoreHistory(false);
            setMessages([]);
            setIsScrolledUp(false);
            setIsNearTop(false);
            setUnreadWhileScrolled(0);
            setReplyingTo(null);
            setEditingMessageId(null);
            setConfirmDeleteId(null);
            setReports([]);
            setUnresolvedReportsCount(0);
            const nextMeta: ChatMetaState = payload.chatMeta || {
              pinnedMessage: null,
              slowModeSeconds: chatMetaRef.current.slowModeSeconds || 0,
            };
            setChatMeta(nextMeta);
            clearCachedGlobalChatState(nextMeta, chatClearedAtMsRef.current);
            return;
          }

          if (payload.type === 'chat:meta' && payload.chatMeta) {
            setChatMeta(payload.chatMeta);
            saveCachedGlobalChatState(messagesRefSnapshot.current, authorMetaByUidRef.current, payload.chatMeta);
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

          if (payload.type === 'chat:reports-updated' && typeof payload.unresolvedCount === 'number') {
            setUnresolvedReportsCount(payload.unresolvedCount);
            if (moderationPanelOpenRef.current && isAdminRef.current) {
              void loadAdminModerationRef.current();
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
              if (typeof payload.unresolvedReportsCount === 'number') {
                setUnresolvedReportsCount(payload.unresolvedReportsCount);
              }
            } else {
              setLiveBadges(undefined);
              setMyMute(null);
            }
            return;
          }

          if (payload.type === 'chat:presence') {
            return;
          }

          if (payload.type === 'chat:typing' && payload.uid) {
            const currentUid = guestUserRef.current?.firebaseUid || guestUserRef.current?.uid;
            if (payload.uid === currentUid || payload.uid === guestUserRef.current?.uid) return;
            const tUid = payload.uid;
            if (payload.isTyping && payload.displayName) {
              setTypingUsers((prev) => ({
                ...prev,
                [tUid]: { displayName: payload.displayName!, expiresAt: Date.now() + 3500 },
              }));
            } else {
              setTypingUsers((prev) => {
                if (!(tUid in prev)) return prev;
                const next = { ...prev };
                delete next[tUid];
                return next;
              });
            }
            return;
          }

          if (payload.type === 'chat:message' && payload.message) {
            const incoming = payload.message;
            const clientId = payload.clientMessageId;
            clearPendingTimer(clientId);
            clearPendingTimer(incoming.id);
            pendingIdsRef.current.delete(incoming.id);
            if (clientId) pendingIdsRef.current.delete(clientId);

            // Clear typing indicator for sender
            setTypingUsers((prev) => {
              if (!(incoming.authorUid in prev)) return prev;
              const next = { ...prev };
              delete next[incoming.authorUid];
              return next;
            });

            refreshCatalogForNewsMessageIfNeeded(incoming);
            mergeIncomingMessagesRef.current([incoming], 'merge');
            setError(null);
            const isSystemIncoming = Boolean(
              incoming.isSystem || incoming.authorUid === 'system_news'
            );
            if (!isSystemIncoming) {
              if (shouldAutoScrollRef.current) {
                window.requestAnimationFrame(() => scrollToBottomRef.current(true));
              } else {
                const myUid = guestUserRef.current?.uid;
                const myFbUid = guestUserRef.current?.firebaseUid;
                const fromMe = incoming.authorUid === myUid || (myFbUid && incoming.authorUid === myFbUid);
                if (!fromMe) {
                  setUnreadWhileScrolled((c) => c + 1);
                }
              }
            }
            return;
          }

          if (payload.type === 'chat:edited' && payload.message) {
            mergeIncomingMessagesRef.current([payload.message], 'merge');
            return;
          }

          if (payload.type === 'chat:reacted' && payload.id) {
            const targetId = payload.id;
            const nextReactions = payload.reactions || {};
            setMessages((prev) => {
              const next = prev.map((m) =>
                m.id === targetId
                  ? {
                      ...m,
                      ...(Object.keys(nextReactions).length > 0
                        ? { reactions: nextReactions }
                        : { reactions: undefined }),
                    }
                  : m
              );
              saveCachedGlobalChatState(next, authorMetaByUidRef.current);
              return next;
            });
            return;
          }

          if (payload.type === 'chat:deleted' && payload.id) {
            const deletedId = payload.id;
            deletedIdsRef.current.add(deletedId);
            pendingIdsRef.current.delete(deletedId);
            setMessages((prev) => {
              const next = prev.filter((m) => m.id !== deletedId);
              saveCachedGlobalChatState(next, authorMetaByUidRef.current);
              return next;
            });
            return;
          }

          if (payload.type === 'chat:error' && payload.error) {
            if (payload.clientMessageId) {
              clearPendingTimer(payload.clientMessageId);
              pendingIdsRef.current.delete(payload.clientMessageId);
              setMessages((prev) => prev.filter((m) => m.id !== payload.clientMessageId));
            }
            if (typeof payload.retryAfterSec === 'number' && payload.retryAfterSec > 0) {
              setSlowModeCooldownSec(payload.retryAfterSec);
            }
            setError(payload.error);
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
        setWsStatus('reconnecting');
        attempt += 1;
        const delayMs = Math.min(6000, 700 * Math.pow(1.5, Math.min(attempt, 5)));
        reconnectTimerRef.current = window.setTimeout(connect, delayMs);
      };

      socket.onerror = () => {
        socket.close();
      };
    };

    connect();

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
      if (fallbackPollRef.current) {
        window.clearInterval(fallbackPollRef.current);
        fallbackPollRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [isOpen, clearPendingTimer]);

  // Layered Escape key handling without tearing down socket connections
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (reportingMessage) {
        if (!submittingReport) setReportingMessage(null);
        return;
      }
      if (confirmClearChat) {
        setConfirmClearChat(false);
        return;
      }
      if (editingMessageId) {
        setEditingMessageId(null);
        setEditingDraft('');
        return;
      }
      if (confirmDeleteId) {
        setConfirmDeleteId(null);
        return;
      }
      if (activeActionMenuId || activeReactionPickerId || activeMuteMenuId) {
        setActiveActionMenuId(null);
        setActiveReactionPickerId(null);
        setActiveMuteMenuId(null);
        return;
      }
      if (searchOpen) {
        setSearchOpen(false);
        setSearchQuery('');
        return;
      }
      if (moderationPanelOpen) {
        setModerationPanelOpen(false);
        return;
      }
      if (replyingTo) {
        setReplyingTo(null);
        return;
      }
      onCloseRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isOpen,
    confirmClearChat,
    editingMessageId,
    confirmDeleteId,
    activeActionMenuId,
    activeReactionPickerId,
    activeMuteMenuId,
    searchOpen,
    moderationPanelOpen,
    replyingTo,
    reportingMessage,
    submittingReport,
  ]);

  // Auto-grow composer textarea smoothly with draft content
  useEffect(() => {
    const el = inputRef.current;
    if (!el || !isOpen) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(el.scrollHeight, 128);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > 128 ? 'auto' : 'hidden';
  }, [draft, isOpen]);

  // Fallback HTTP poll ONLY when BOTH WebSocket and Firestore real-time listener are disconnected
  useEffect(() => {
    if (!isOpen || wsStatus === 'connected' || firestoreConnected) return;
    const poll = async () => {
      try {
        const headers: Record<string, string> = {};
        const token = await getGuestTokenRef.current().catch(() => null);
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const res = await fetch('/api/chat/messages', { headers, cache: 'no-store' });
        if (!res.ok) return;
        const json = (await res.json()) as {
          messages?: GlobalChatMessage[];
          hasMore?: boolean;
          chatMeta?: ChatMetaState;
          chatClearedAt?: string;
          myMute?: ChatMutedUserEntry | null;
        };
        if (json.chatClearedAt) {
          applyChatClearedCutoffRef.current(json.chatClearedAt);
        }
        if (Array.isArray(json.messages)) {
          mergeIncomingMessagesRef.current(
            json.messages,
            json.hasMore ? 'server-latest' : 'server-full'
          );
        }
        if (json.chatMeta) setChatMeta(json.chatMeta);
        if (json.myMute !== undefined) setMyMute(json.myMute);
      } catch {
        // Ignore poll failure
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 3500);
    return () => window.clearInterval(timer);
  }, [isOpen, wsStatus, firestoreConnected]);

  // Sync local donor badge/text when guestUser changes
  useEffect(() => {
    setLiveBadges(guestUser?.badges);
    setSavedDonorText(guestUser?.donorChatText || '');
    const uids = [guestUser?.firebaseUid, guestUser?.uid].filter((v): v is string => Boolean(v));
    for (const uid of uids) {
      authorMetaByUidRef.current[uid] = {
        badges: guestUser?.badges ?? authorMetaByUidRef.current[uid]?.badges,
        donorText: guestUser?.donorChatText ?? authorMetaByUidRef.current[uid]?.donorText,
        photoUrl: guestUser?.photoUrl ?? authorMetaByUidRef.current[uid]?.photoUrl,
      };
    }
  }, [guestUser?.uid, guestUser?.firebaseUid, guestUser?.badges, guestUser?.donorChatText, guestUser?.photoUrl]);

  // Re-authenticate active WebSocket whenever guestUser changes
  useEffect(() => {
    if (!isOpen || !wsRef.current) return;
    void syncAuthOnSocketRef.current(wsRef.current);
  }, [guestUser?.uid, isOpen]);

  // Load admin moderation details when panel opens
  const loadAdminModeration = useCallback(async () => {
    if (!isAdmin) return;
    setLoadingReports(true);
    try {
      const token = await resolveToken(true);
      if (!token) return;
      const res = await fetch('/api/chat/moderation', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        chatMeta?: ChatMetaState;
        mutedUsers?: Record<string, ChatMutedUserEntry>;
        reports?: ChatReportRecord[];
        unresolvedReportsCount?: number;
      };
      if (data.chatMeta) setChatMeta(data.chatMeta);
      if (data.mutedUsers) setMutedUsers(data.mutedUsers);
      if (Array.isArray(data.reports)) setReports(data.reports);
      if (typeof data.unresolvedReportsCount === 'number') {
        setUnresolvedReportsCount(data.unresolvedReportsCount);
      }
    } catch {
      // Ignore moderation fetch errors
    } finally {
      setLoadingReports(false);
    }
  }, [isAdmin, resolveToken]);
  loadAdminModerationRef.current = loadAdminModeration;

  useEffect(() => {
    if (isOpen && moderationPanelOpen && isAdmin) {
      void loadAdminModeration();
    }
  }, [isOpen, moderationPanelOpen, isAdmin, loadAdminModeration]);

  const handleScroll = useCallback(() => {
    const el = listRef.current?.element;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distFromBottom < 80;
    const nearTop = el.scrollTop <= 72;
    shouldAutoScrollRef.current = nearBottom;
    setIsScrolledUp(!nearBottom);
    setIsNearTop(nearTop);
    if (nearBottom) {
      setUnreadWhileScrolled(0);
    }
  }, [listRef]);

  const handleLoadOlderMessages = useCallback(async () => {
    if (loadingOlderHistory || messages.length === 0) return;
    const oldestMsg = messages[0];
    if (!oldestMsg?.createdAt) return;

    setLoadingOlderHistory(true);
    shouldAutoScrollRef.current = false;
    pendingHistoryAnchorIdRef.current = oldestMsg.id;

    try {
      const token = await getGuestTokenRef.current().catch(() => null);
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const [serverRes, fsResult] = await Promise.all([
        fetch(
          `/api/chat/messages?before=${encodeURIComponent(oldestMsg.createdAt)}&limit=80`,
          { headers }
        )
          .then(async (r) => {
            if (!r.ok) return null;
            return (await r.json()) as {
              messages?: GlobalChatMessage[];
              hasMore?: boolean;
            };
          })
          .catch(() => null),
        fetchOlderGlobalChatMessagesFromFirestore({
          beforeCreatedAt: oldestMsg.createdAt,
          limitCount: 80,
        }).catch(() => ({ messages: [] as GlobalChatMessage[], hasMore: false })),
      ]);

      const combinedOlder: GlobalChatMessage[] = [
        ...(Array.isArray(serverRes?.messages) ? serverRes.messages : []),
        ...(Array.isArray(fsResult?.messages) ? fsResult.messages : []),
      ];

      if (fsResult?.messages?.length) {
        for (const m of fsResult.messages) {
          firestoreKnownIdsRef.current.add(m.id);
        }
      }

      if (combinedOlder.length > 0) {
        mergeIncomingMessagesRef.current(combinedOlder, 'merge');
      } else {
        pendingHistoryAnchorIdRef.current = null;
      }

      serverHasMoreRef.current = Boolean(serverRes?.hasMore);
      firestoreHasMoreRef.current = Boolean(fsResult?.hasMore);
      setHasMoreHistory(serverHasMoreRef.current || firestoreHasMoreRef.current);
    } catch {
      pendingHistoryAnchorIdRef.current = null;
    } finally {
      setLoadingOlderHistory(false);
    }
  }, [loadingOlderHistory, messages]);

  const handleJumpToMessage = useCallback(
    (targetId: string) => {
      const targetIndex = visibleMessages.findIndex((m) => m.id === targetId);
      if (targetIndex >= 0 && listRef.current) {
        shouldAutoScrollRef.current = false;
        listRef.current.scrollToRow({
          index: targetIndex,
          align: 'center',
          behavior: 'smooth',
        });
        setHighlightedMessageId(targetId);
        if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = window.setTimeout(() => {
          setHighlightedMessageId(null);
        }, 1800);
      }
    },
    [listRef, visibleMessages]
  );

  useEffect(() => {
    if (!isOpen || visibleMessages.length === 0) return;
    if (pendingHistoryAnchorIdRef.current) {
      const anchorId = pendingHistoryAnchorIdRef.current;
      pendingHistoryAnchorIdRef.current = null;
      const anchorIdx = visibleMessages.findIndex((m) => m.id === anchorId);
      if (anchorIdx > 0 && listRef.current) {
        const frameId = window.requestAnimationFrame(() => {
          listRef.current?.scrollToRow({
            index: anchorIdx,
            align: 'start',
            behavior: 'auto',
          });
        });
        return () => window.cancelAnimationFrame(frameId);
      }
      return;
    }
    if (!shouldAutoScrollRef.current) return;
    const frameId = window.requestAnimationFrame(() => {
      scrollToBottomRef.current(false);
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [isOpen, visibleMessages, visibleMessages.length]);

  // Search matches
  const searchMatchIds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return visibleMessages
      .filter(
        (m) =>
          m.text.toLowerCase().includes(q) ||
          m.authorName.toLowerCase().includes(q) ||
          Boolean(m.attachment?.title.toLowerCase().includes(q))
      )
      .map((m) => m.id);
  }, [visibleMessages, searchQuery]);

  const activeSearchMatchId =
    searchMatchIds.length > 0
      ? searchMatchIds[Math.min(searchMatchCursor, searchMatchIds.length - 1)]
      : null;

  useEffect(() => {
    setSearchMatchCursor(searchMatchIds.length > 0 ? searchMatchIds.length - 1 : 0);
  }, [searchQuery, searchMatchIds.length]);

  const jumpToSearchMatch = useCallback(
    (direction: -1 | 1) => {
      if (searchMatchIds.length === 0) return;
      const nextCursor =
        (searchMatchCursor + direction + searchMatchIds.length) % searchMatchIds.length;
      setSearchMatchCursor(nextCursor);
      handleJumpToMessage(searchMatchIds[nextCursor]);
    },
    [handleJumpToMessage, searchMatchCursor, searchMatchIds]
  );

  const isUserMutedActiveForMentions = Boolean(
    !isAdmin &&
      myMute &&
      (!myMute.mutedUntil ||
        (Number.isFinite(Date.parse(myMute.mutedUntil)) && Date.parse(myMute.mutedUntil) > Date.now()))
  );
  const isAdminOnlyLockedForMentions = Boolean(chatMeta.adminOnly && !isAdmin);

  // Database-backed + recent participants @mention autocomplete
  const {
    suggestions: mentionSuggestions,
    activeIndex: mentionIndex,
    setActiveIndex: setMentionIndex,
  } = useChatMentionAutocomplete({
    enabled:
      isOpen &&
      Boolean(guestUser) &&
      !isUserMutedActiveForMentions &&
      !isAdminOnlyLockedForMentions,
    draft,
    cursorPos: draftCursorPos,
    messages,
    currentUserUid: guestUser?.uid,
    currentUserFirebaseUid: guestUser?.firebaseUid,
    resolveToken: () => resolveToken(false),
    limit: 8,
  });

  const applyMentionSuggestion = useCallback(
    (name: string) => {
      const cursor = inputRef.current?.selectionStart ?? draftCursorPos;
      const { nextDraft, nextCursor } = applyMentionToDraft(name, draft, cursor);
      setDraft(nextDraft);
      setDraftCursorPos(nextCursor);
      window.requestAnimationFrame(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [draft, draftCursorPos]
  );



  const emitTypingState = useCallback((isTyping: boolean) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (!guestUserRef.current) return;
    const now = Date.now();
    if (isTyping && isTypingActiveRef.current && now - lastTypingEmitMsRef.current < 1500) {
      return;
    }
    isTypingActiveRef.current = isTyping;
    lastTypingEmitMsRef.current = now;
    socket.send(JSON.stringify({ type: 'chat:typing', isTyping }));
  }, []);

  const handleDraftChange = useCallback(
    (nextVal: string) => {
      const clamped = nextVal.slice(0, 600);
      setDraft(clamped);
      if (clamped.trim().length > 0) {
        emitTypingState(true);
        if (typingStopTimerRef.current) window.clearTimeout(typingStopTimerRef.current);
        typingStopTimerRef.current = window.setTimeout(() => {
          emitTypingState(false);
        }, 2500);
      } else {
        if (typingStopTimerRef.current) window.clearTimeout(typingStopTimerRef.current);
        emitTypingState(false);
      }
    },
    [emitTypingState]
  );

  const handleReplyMessage = useCallback(
    (msg: GlobalChatMessage) => {
      if (!guestUser) {
        onClose();
        onOpenAuthModal();
        return;
      }
      const isSystemMsg = Boolean(msg.isSystem || msg.authorUid === 'system_news');
      const isOwnMsg =
        !isSystemMsg &&
        (msg.authorUid === guestUser.uid ||
          (Boolean(guestUser.firebaseUid) && msg.authorUid === guestUser.firebaseUid));
      if (isOwnMsg) return;
      setReplyingTo(msg);
      window.requestAnimationFrame(() => inputRef.current?.focus());
    },
    [guestUser, onClose, onOpenAuthModal]
  );

  const handleToggleActionMenu = useCallback((id: string) => {
    setActiveActionMenuId((prev) => (prev === id ? null : id));
    setActiveReactionPickerId(null);
    setActiveMuteMenuId(null);
    setConfirmDeleteId(null);
  }, []);

  const handleToggleReactionPicker = useCallback((id: string) => {
    setActiveReactionPickerId((prev) => (prev === id ? null : id));
    setActiveActionMenuId(null);
    setActiveMuteMenuId(null);
    setConfirmDeleteId(null);
  }, []);

  const handleToggleMuteMenu = useCallback((id: string) => {
    setActiveMuteMenuId((prev) => (prev === id ? null : id));
    setActiveActionMenuId(null);
    setActiveReactionPickerId(null);
  }, []);

  const handleToggleReaction = useCallback(
    async (id: string, emoji: string) => {
      if (!guestUser) {
        onClose();
        onOpenAuthModal();
        return;
      }
      setActiveReactionPickerId(null);
      const actorUid = guestUser.firebaseUid || guestUser.uid;
      const targetMsg = messages.find((m) => m.id === id);
      const currentUsers = targetMsg?.reactions?.[emoji] || [];
      const alreadyReacted = Boolean(
        currentUsers.includes(actorUid) ||
          currentUsers.includes(guestUser.uid) ||
          (guestUser.firebaseUid && currentUsers.includes(guestUser.firebaseUid))
      );
      if (emoji === '❤️') {
        triggerLikeHapticFeedback(!alreadyReacted);
      } else {
        triggerHapticFeedback(10);
      }

      // Optimistic reaction update
      const prevMessagesSnapshot = messages;
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== id) return m;
          const nextMap: Record<string, string[]> = { ...(m.reactions || {}) };
          const list = nextMap[emoji] || [];
          if (alreadyReacted) {
            const filtered = list.filter(
              (u) => u !== actorUid && u !== guestUser.uid && u !== guestUser.firebaseUid
            );
            if (filtered.length > 0) nextMap[emoji] = filtered;
            else delete nextMap[emoji];
          } else {
            nextMap[emoji] = [...list, actorUid];
          }
          return {
            ...m,
            ...(Object.keys(nextMap).length > 0 ? { reactions: nextMap } : { reactions: undefined }),
          };
        })
      );

      const socket = wsRef.current;
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'chat:react', id, emoji }));
        return;
      }

      try {
        const token = await getGuestToken();
        if (!token) {
          setMessages(prevMessagesSnapshot);
          return;
        }
        const res = await fetch(`/api/chat/messages/${encodeURIComponent(id)}/react`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ emoji }),
        });
        if (!res.ok) {
          setMessages(prevMessagesSnapshot);
        }
      } catch {
        setMessages(prevMessagesSnapshot);
      }
    },
    [getGuestToken, guestUser, messages, onClose, onOpenAuthModal]
  );

  const handleStartEdit = useCallback((msg: GlobalChatMessage) => {
    setEditingMessageId(msg.id);
    setEditingDraft(msg.text);
    setActiveActionMenuId(null);
    setActiveReactionPickerId(null);
    setActiveMuteMenuId(null);
    setConfirmDeleteId(null);
  }, []);

  const handleCancelEdit = useCallback(() => {
    setEditingMessageId(null);
    setEditingDraft('');
  }, []);

  const handleSaveEdit = useCallback(
    async (id: string) => {
      const clean = editingDraft.trim();
      if (!clean) return;
      setError(null);
      try {
        const token = await getGuestToken();
        if (!token) {
          setError('Сесія входу застаріла.');
          return;
        }
        const res = await fetch(`/api/chat/messages/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ text: clean }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          message?: GlobalChatMessage;
          error?: string;
        };
        if (!res.ok) {
          setError(data.error || 'Не вдалося зберегти редагування.');
          return;
        }
        if (data.message) {
          mergeIncomingMessagesRef.current([data.message], 'merge');
        }
        setEditingMessageId(null);
        setEditingDraft('');
      } catch {
        setError('Помилка мережі при редагуванні.');
      }
    },
    [editingDraft, getGuestToken]
  );

  const handleTogglePin = useCallback(
    async (msg: GlobalChatMessage) => {
      if (!isAdmin) return;
      const isCurrentlyPinned = chatMeta.pinnedMessage?.id === msg.id;
      try {
        const token = await resolveToken(true);
        if (!token) return;
        const res = await fetch('/api/chat/pin', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(isCurrentlyPinned ? { clear: true } : { messageId: msg.id }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          chatMeta?: ChatMetaState;
          error?: string;
        };
        if (!res.ok) {
          setError(data.error || 'Не вдалося змінити закріплення.');
          return;
        }
        if (data.chatMeta) setChatMeta(data.chatMeta);
      } catch {
        setError('Помилка мережі при закріпленні.');
      }
    },
    [chatMeta.pinnedMessage?.id, isAdmin, resolveToken]
  );

  const handleClearPin = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const token = await resolveToken(true);
      if (!token) return;
      const res = await fetch('/api/chat/pin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ clear: true }),
      });
      const data = (await res.json().catch(() => ({}))) as { chatMeta?: ChatMetaState };
      if (res.ok && data.chatMeta) setChatMeta(data.chatMeta);
    } catch {
      // Ignore
    }
  }, [isAdmin, resolveToken]);

  const handleSetSendMode = useCallback(
    async (seconds: number, adminOnly: boolean) => {
      if (!isAdmin) return;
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
          setChatMeta(data.chatMeta);
          saveCachedGlobalChatState(
            messagesRefSnapshot.current,
            authorMetaByUidRef.current,
            data.chatMeta
          );
        } else if (data.error) {
          setError(data.error);
        }
      } catch {
        setError('Не вдалося оновити режим відправки.');
      }
    },
    [isAdmin, resolveToken]
  );

  const handleMuteUser = useCallback(
    async (targetUid: string, displayName: string, durationMinutes: number, unmute = false) => {
      if (!isAdmin) return;
      setActiveMuteMenuId(null);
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
          setError(data.error || 'Не вдалося оновити обмеження.');
          return;
        }
        if (data.mutedUsers) {
          setMutedUsers(data.mutedUsers);
        }
        setInfoNotice(
          unmute
            ? `Користувача ${displayName} розблоковано.`
            : `Користувача ${displayName} обмежено в чаті.`
        );
        window.setTimeout(() => setInfoNotice(null), 2400);
      } catch {
        setError('Помилка мережі при модерації.');
      }
    },
    [isAdmin, resolveToken]
  );

  const handleReportMessage = useCallback((msg: GlobalChatMessage) => {
    setReportReason('Образи або переслідування');
    setReportError(null);
    setReportingMessage(msg);
  }, []);

  const submitChatReport = useCallback(async () => {
    if (!guestUser || !reportingMessage || submittingReport) return;
    setSubmittingReport(true);
    try {
      const token = await getGuestToken(true);
      if (!token) {
        setReportError('Потрібно оновити сесію. Спробуйте ще раз.');
        return;
      }
      const res = await fetch('/api/chat/reports', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ messageId: reportingMessage.id, reason: reportReason }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setReportError(data.error || 'Не вдалося надіслати скаргу.');
        return;
      }
      setReportedMessageIds((prev) => new Set(prev).add(reportingMessage.id));
      setInfoNotice('Скаргу надіслано модератору.');
      window.setTimeout(() => setInfoNotice(null), 2200);
      setReportError(null);
      setReportingMessage(null);
    } catch {
      setReportError('Не вдалося надіслати скаргу. Перевірте з’єднання й повторіть.');
    } finally {
      setSubmittingReport(false);
    }
  }, [getGuestToken, guestUser, reportReason, reportingMessage, submittingReport]);

  const handleResolveReport = useCallback(
    async (reportId: string) => {
      if (!isAdmin) return;
      try {
        const token = await resolveToken(true);
        if (!token) return;
        const res = await fetch(`/api/chat/reports/${encodeURIComponent(reportId)}/resolve`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = (await res.json().catch(() => ({}))) as { unresolvedReportsCount?: number };
        if (res.ok) {
          setReports((prev) => prev.map((r) => (r.id === reportId ? { ...r, resolved: true } : r)));
          if (typeof data.unresolvedReportsCount === 'number') {
            setUnresolvedReportsCount(data.unresolvedReportsCount);
          }
        }
      } catch {
        // Ignore
      }
    },
    [isAdmin, resolveToken]
  );

  const handleClearAllChat = useCallback(async () => {
    if (!isAdmin || clearingChat) return;
    setClearingChat(true);
    setError(null);
    try {
      const [fsResult, token] = await Promise.all([
        clearAllChatMessagesInFirestore().catch(() => ({ ok: false, deletedCount: 0 })),
        resolveToken(true),
      ]);

      if (!token) {
        setError('Потрібна авторизація адміністратора для очищення чату.');
        return;
      }

      const res = await fetch('/api/chat/messages', {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        chatMeta?: ChatMetaState;
        chatClearedAt?: string;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error || 'Не вдалося очистити чат.');
        return;
      }

      const parsedClearedMs =
        typeof data.chatClearedAt === 'string' && data.chatClearedAt.trim()
          ? Date.parse(data.chatClearedAt) || Date.now()
          : Date.now();
      chatClearedAtMsRef.current = Math.max(chatClearedAtMsRef.current, parsedClearedMs);

      const nextMeta: ChatMetaState = data.chatMeta || {
        pinnedMessage: null,
        slowModeSeconds: chatMetaRef.current.slowModeSeconds || 0,
      };
      deletedIdsRef.current.clear();
      firestoreKnownIdsRef.current.clear();
      pendingIdsRef.current.clear();
      for (const timer of pendingSendTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      pendingSendTimersRef.current.clear();

      serverHasMoreRef.current = false;
      firestoreHasMoreRef.current = false;
      setHasMoreHistory(false);
      setMessages([]);
      setIsScrolledUp(false);
      setIsNearTop(false);
      setUnreadWhileScrolled(0);
      setReplyingTo(null);
      setEditingMessageId(null);
      setConfirmDeleteId(null);
      setReports([]);
      setUnresolvedReportsCount(0);
      setChatMeta(nextMeta);
      clearCachedGlobalChatState(nextMeta, chatClearedAtMsRef.current);
      setConfirmClearChat(false);
      setInfoNotice(
        fsResult.ok
          ? 'Чат повністю очищено.'
          : 'Серверну історію чату очищено.'
      );
      window.setTimeout(() => setInfoNotice(null), 2400);
    } catch {
      setError('Помилка мережі при очищенні чату.');
    } finally {
      setClearingChat(false);
    }
  }, [clearingChat, isAdmin, resolveToken]);

  const handleDelete = useCallback(
    async (id: string) => {
      if (confirmDeleteId !== id) {
        setConfirmDeleteId(id);
        return;
      }
      setConfirmDeleteId(null);
      setError(null);
      deletedIdsRef.current.add(id);
      pendingIdsRef.current.delete(id);

      const previousSnapshot = messages;
      setMessages((prev) => {
        const next = prev.filter((m) => m.id !== id);
        saveCachedGlobalChatState(next, authorMetaByUidRef.current);
        return next;
      });

      try {
        const token = await getGuestToken().catch(() => null);
        if (!token) {
          deletedIdsRef.current.delete(id);
          setMessages(previousSnapshot);
          saveCachedGlobalChatState(previousSnapshot, authorMetaByUidRef.current);
          setError('Потрібна авторизація для видалення.');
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
            saveCachedGlobalChatState(previousSnapshot, authorMetaByUidRef.current);
            setError(errData.error || 'Не вдалося видалити повідомлення.');
            return;
          }
        }
      } catch {
        deletedIdsRef.current.delete(id);
        setMessages(previousSnapshot);
        saveCachedGlobalChatState(previousSnapshot, authorMetaByUidRef.current);
        setError('Не вдалося видалити повідомлення.');
      }
    },
    [confirmDeleteId, getGuestToken, messages]
  );

  const handleDeleteRef = useRef(handleDelete);
  handleDeleteRef.current = handleDelete;
  const stableDeleteHandler = useCallback((id: string) => {
    setActiveActionMenuId(null);
    void handleDeleteRef.current(id);
  }, []);

  const handleCancelDelete = useCallback(() => {
    setConfirmDeleteId(null);
  }, []);

  const sendViaHttp = async (params: {
    id: string;
    cleanText: string;
    replyToId: string | undefined;
    attachment?: ChatMessageAttachment;
    clientMessageId: string;
    token: string;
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
        clientMessageId: params.clientMessageId,
        ...(params.replyToId ? { replyToId: params.replyToId } : {}),
        ...(params.attachment ? { attachment: params.attachment } : {}),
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
      setMessages((prev) => prev.filter((m) => m.id !== params.id));
      setError(data.error || 'Не вдалося надіслати повідомлення.');
      return false;
    }
    if (data.message) {
      pendingIdsRef.current.delete(params.id);
      mergeIncomingMessagesRef.current([data.message], 'merge');
      window.requestAnimationFrame(() => scrollToBottom(true));
    }
    return true;
  };

  const isUserMutedActive = Boolean(
    !isAdmin &&
      myMute &&
      (!myMute.mutedUntil ||
        (Number.isFinite(Date.parse(myMute.mutedUntil)) && Date.parse(myMute.mutedUntil) > Date.now()))
  );
  const isAdminOnlyLocked = Boolean(chatMeta.adminOnly && !isAdmin);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!guestUser) {
      onOpenAuthModal();
      return;
    }
    if (isAdminOnlyLocked) {
      setError('Зараз у чаті ввімкнено режим відправки лише для адміністратора.');
      return;
    }
    if (isUserMutedActive) {
      setError('Вам обмежено можливість писати в чат.');
      return;
    }
    if (slowModeCooldownSec > 0 && !isAdmin) {
      setError(`Повільний режим: зачекайте ${slowModeCooldownSec} с.`);
      return;
    }

    const cleanText = draft.trim();
    if (!cleanText) return;

    emitTypingState(false);
    if (typingStopTimerRef.current) {
      window.clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = null;
    }

    setError(null);
    shouldAutoScrollRef.current = true;
    setIsScrolledUp(false);
    setUnreadWhileScrolled(0);

    const replyTarget = replyingTo;
    const replyToId = replyTarget?.id;
    const messageId = generateChatMessageId();
    pendingIdsRef.current.add(messageId);

    const optimisticMessage: GlobalChatMessage = {
      id: messageId,
      authorUid: guestUser.firebaseUid || guestUser.uid,
      authorName: guestUser.displayName || 'Читач',
      ...(guestUser.photoUrl ? { authorPhotoUrl: guestUser.photoUrl } : {}),
      ...(isAdmin ? { isAdmin: true } : {}),
      ...(liveBadges || guestUser.badges ? { authorBadges: liveBadges || guestUser.badges } : {}),
      ...(savedDonorText ? { authorDonorText: savedDonorText } : {}),
      text: cleanText,
      ...(replyTarget
        ? {
            replyTo: {
              id: replyTarget.id,
              authorUid: replyTarget.authorUid,
              authorName: replyTarget.authorName,
              text: replyTarget.text.slice(0, 180),
            },
          }
        : {}),
      createdAt: new Date().toISOString(),
    };

    setMessages((prev) => {
      const next = [...prev, optimisticMessage].slice(-1000);
      saveCachedGlobalChatState(next, authorMetaByUidRef.current, chatMetaRef.current);
      return next;
    });
    setDraft('');
    setReplyingTo(null);
    if ((chatMeta.slowModeSeconds || 0) > 0 && !isAdmin) {
      setSlowModeCooldownSec(chatMeta.slowModeSeconds || 0);
    }
    window.requestAnimationFrame(() => scrollToBottom(true));

    try {
      const tokenPromise = (async () => {
        let token = await getGuestToken();
        if (token?.startsWith('guest_v1.')) {
          const refreshed = await getGuestToken(true);
          if (refreshed) token = refreshed;
        }
        return token;
      })();

      const token = await tokenPromise;

      if (!token) {
        pendingIdsRef.current.delete(messageId);
        setMessages((prev) => prev.filter((m) => m.id !== messageId));
        setDraft(cleanText);
        setError('Сесія входу застаріла. Увійдіть повторно.');
        return;
      }

      const socket = wsRef.current;
      if (socket && socket.readyState === WebSocket.OPEN) {
        const fallbackTimer = window.setTimeout(() => {
          pendingSendTimersRef.current.delete(messageId);
          void sendViaHttp({
            id: messageId,
            cleanText,
            replyToId,
            clientMessageId: messageId,
            token,
          });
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
        await sendViaHttp({
          id: messageId,
          cleanText,
          replyToId,
          clientMessageId: messageId,
          token,
        });
      }
    } catch {
      clearPendingTimer(messageId);
      pendingIdsRef.current.delete(messageId);
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
      setError('Помилка мережі при надсиланні повідомлення.');
    }
  };

  const chatRowProps = useMemo<ChatMessageRowData>(
    () => ({
      messages: visibleMessages,
      compact: inline,
      guestUserUid: guestUser?.uid,
      guestUserFirebaseUid: guestUser?.firebaseUid,
      guestUserDisplayName: guestUser?.displayName,
      isAdmin,
      isSignedIn: Boolean(guestUser),
      confirmDeleteId,
      activeActionMenuId,
      activeReactionPickerId,
      activeMuteMenuId,
      editingMessageId,
      editingDraft,
      reportedMessageIds,
      pinnedMessageId: chatMeta.pinnedMessage?.id ?? null,
      searchQuery,
      activeSearchMatchId,
      highlightedMessageId,
      onReply: handleReplyMessage,
      onDelete: stableDeleteHandler,
      onCancelDelete: handleCancelDelete,
      onJumpToMessage: handleJumpToMessage,
      onToggleReaction: (id, emoji) => void handleToggleReaction(id, emoji),
      onToggleActionMenu: handleToggleActionMenu,
      onToggleReactionPicker: handleToggleReactionPicker,
      onStartEdit: handleStartEdit,
      onChangeEditDraft: setEditingDraft,
      onSaveEdit: (id) => void handleSaveEdit(id),
      onCancelEdit: handleCancelEdit,
      onTogglePin: (msg) => void handleTogglePin(msg),
      onToggleMuteMenu: handleToggleMuteMenu,
      onMuteUser: (targetUid, displayName, minutes) =>
        void handleMuteUser(targetUid, displayName, minutes),
      onReportMessage: (msg) => void handleReportMessage(msg),
      onLongPress: handleReplyMessage,
      onOpenAttachment,
      onPlaySongAttachment,
      activePlayingSongId,
      activePlayingSongUrl,
      isSongPlaying,
    }),
    [
      inline,
      visibleMessages,
      guestUser,
      isAdmin,
      confirmDeleteId,
      activeActionMenuId,
      activeReactionPickerId,
      activeMuteMenuId,
      editingMessageId,
      editingDraft,
      reportedMessageIds,
      chatMeta.pinnedMessage?.id,
      searchQuery,
      activeSearchMatchId,
      highlightedMessageId,
      handleReplyMessage,
      stableDeleteHandler,
      handleCancelDelete,
      handleJumpToMessage,
      handleToggleReaction,
      handleToggleActionMenu,
      handleToggleReactionPicker,
      handleStartEdit,
      handleSaveEdit,
      handleCancelEdit,
      handleTogglePin,
      handleToggleMuteMenu,
      handleMuteUser,
      handleReportMessage,
      handleReplyMessage,
      onOpenAttachment,
      onPlaySongAttachment,
      activePlayingSongId,
      activePlayingSongUrl,
      isSongPlaying,
    ]
  );

  const typingLabel = useMemo(() => {
    const names = Object.values(typingUsers)
      .map((t) => t.displayName)
      .filter(Boolean);
    if (names.length === 0) return null;
    if (names.length === 1) return `${names[0]} друкує...`;
    if (names.length === 2) return `${names[0]}, ${names[1]} друкують...`;
    return `${names.slice(0, 2).join(', ')} та ще ${names.length - 2} друкують...`;
  }, [typingUsers]);

  const activeMutedList = useMemo(() => Object.values(mutedUsers), [mutedUsers]);
  const resolveModerationToken = useCallback(() => resolveToken(true), [resolveToken]);
  const handlePanelUnmuteUser = useCallback(
    (uid: string, displayName: string) => void handleMuteUser(uid, displayName, 0, true),
    [handleMuteUser]
  );
  const handlePanelMuteUser = useCallback(
    (uid: string, displayName: string, minutes: number) =>
      void handleMuteUser(uid, displayName, minutes),
    [handleMuteUser]
  );
  const handlePanelRequestClearChat = useCallback(() => setConfirmClearChat(true), []);
  const handlePanelCancelClearChat = useCallback(() => setConfirmClearChat(false), []);
  const handlePanelConfirmClearChat = useCallback(
    () => void handleClearAllChat(),
    [handleClearAllChat]
  );
  const handleCloseModerationPanel = useCallback(() => {
    setModerationPanelOpen(false);
    setConfirmClearChat(false);
  }, []);

  if (!isOpen) return null;

  const slowModeSec = chatMeta.slowModeSeconds || 0;
  const adminOnlyMode = Boolean(chatMeta.adminOnly);

  return (
    <div
      onClick={inline ? undefined : onClose}
      className={inline
        ? 'relative z-10 w-full animate-fadeIn py-2 sm:py-3'
        : `fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-[2px] animate-fadeIn ${isFullscreen ? 'p-0' : 'p-0 sm:p-4'}`}
      role="dialog"
      aria-modal={inline ? false : true}
      aria-labelledby="global-chat-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`relative w-full overflow-hidden flex flex-col ${inline
          ? 'max-w-4xl mx-auto rounded-none border-0 bg-transparent shadow-none h-[min(52dvh,520px)] min-h-[320px]'
          : isFullscreen
            ? 'max-w-none rounded-none border-0 bg-paper dark:bg-night-panel shadow-2xl h-[100dvh]'
            : 'bg-paper dark:bg-night-panel shadow-2xl sm:max-w-2xl rounded-none sm:rounded-2xl border-0 sm:border sm:border-ink/15 dark:border-white/15 h-[100dvh] sm:h-[min(86dvh,760px)]'
        }`}
      >
        {/* Header */}
        <div className={`px-3 sm:px-5 ${inline ? 'h-12' : 'h-14 sm:h-[60px]'} flex items-center justify-between gap-2 bg-transparent shrink-0`}>
          <div className="flex items-center gap-3 min-w-0">
            <div className="min-w-0">
              <h2
                id="global-chat-title"
                className="text-sm font-bold text-ink dark:text-paper leading-tight"
              >
                Чат
              </h2>
              {(adminOnlyMode || slowModeSec > 0) && (
                <p className="text-xs text-ink-muted dark:text-parchment/85 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
                  {adminOnlyMode && (
                    <span className="inline-flex items-center gap-1 text-xs text-amber-300/95 ml-1">
                      <span>·</span>
                      <Lock className="w-3 h-3" />
                      <span>Лише адмін</span>
                    </span>
                  )}
                  {!adminOnlyMode && slowModeSec > 0 && (
                    <span className="inline-flex items-center gap-1 text-xs text-amber-300/90 ml-1 tabular-nums">
                      <span>·</span>
                      <Clock className="w-3 h-3" />
                      <span>{slowModeSec}с</span>
                    </span>
                  )}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                setSearchOpen((prev) => {
                  if (prev) setSearchQuery('');
                  return !prev;
                });
              }}
              aria-label="Пошук у чаті"
              title="Пошук у чаті"
              aria-pressed={searchOpen}
              className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                searchOpen
                  ? 'bg-white/15 text-paper'
                  : 'text-paper/75 hover:text-paper hover:bg-white/10'
              }`}
            >
              <Search className="w-[18px] h-[18px]" />
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setModerationPanelOpen((prev) => !prev)}
                aria-label="Модерація чату"
                title="Модерація чату"
                aria-pressed={moderationPanelOpen}
                className={`relative w-10 h-10 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                  moderationPanelOpen
                    ? 'bg-white/15 text-paper'
                    : 'text-paper/75 hover:text-paper hover:bg-white/10'
                }`}
              >
                <Shield className="w-[18px] h-[18px]" />
                {unresolvedReportsCount > 0 && (
                  <span className="absolute top-1 right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-night text-xs leading-none font-bold flex items-center justify-center tabular-nums">
                    {unresolvedReportsCount}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="w-10 h-10 rounded-xl hover:bg-white/10 flex items-center justify-center text-paper/75 hover:text-paper transition-colors cursor-pointer"
              aria-label={inline ? 'Згорнути чат' : 'Закрити чат'}
              title={inline ? 'Згорнути чат' : 'Закрити чат'}
            >
              {inline ? <ChevronDown className="w-5 h-5" /> : <X className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {reportingMessage && (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
            onClick={() => !submittingReport && setReportingMessage(null)}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="chat-report-title"
              onClick={(event) => event.stopPropagation()}
              className="w-full max-w-md rounded-2xl border border-white/10 bg-night-panel p-4 shadow-2xl sm:p-5"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 id="chat-report-title" className="text-sm font-semibold text-paper">Поскаржитися на повідомлення</h3>
                  <p className="mt-1 text-xs text-parchment/70">Скаргу побачать модератори чату.</p>
                </div>
                <button
                  type="button"
                  onClick={() => setReportingMessage(null)}
                  disabled={submittingReport}
                  aria-label="Закрити"
                  className="rounded-lg p-1.5 text-parchment/70 hover:bg-white/10 hover:text-paper disabled:opacity-50"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <blockquote className="mt-3 rounded-xl bg-white/[0.045] px-3 py-2 text-xs leading-relaxed text-parchment/85 line-clamp-3">
                <span className="mb-1 block font-medium text-paper">{reportingMessage.authorName}</span>
                {reportingMessage.text}
              </blockquote>
              <fieldset className="mt-4 space-y-1.5">
                <legend className="mb-2 text-xs font-medium text-paper">Причина скарги</legend>
                {[
                  'Образи або переслідування',
                  'Спам або реклама',
                  'Неприйнятний контент',
                  'Інше порушення правил',
                ].map((reason) => (
                  <label key={reason} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-parchment hover:bg-white/[0.05]">
                    <input
                      type="radio"
                      name="chat-report-reason"
                      value={reason}
                      checked={reportReason === reason}
                      onChange={() => setReportReason(reason)}
                      className="accent-amber-400"
                    />
                    {reason}
                  </label>
                ))}
              </fieldset>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReportingMessage(null)}
                  disabled={submittingReport}
                  className="rounded-lg px-3 py-2 text-xs text-parchment hover:bg-white/10 disabled:opacity-50"
                >
                  Скасувати
                </button>
                <button
                  type="button"
                  onClick={() => void submitChatReport()}
                  disabled={submittingReport}
                  className="rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-semibold text-night hover:bg-amber-300 disabled:opacity-50"
                >
                  {submittingReport ? 'Надсилання…' : 'Надіслати скаргу'}
                </button>
              </div>
              {reportError && <p role="alert" className="mt-3 rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{reportError}</p>}
            </section>
          </div>
        )}

        {/* Search Bar */}
        {searchOpen && (
          <ChatSearchBar
            searchQuery={searchQuery}
            onChangeSearchQuery={setSearchQuery}
            searchMatchCount={searchMatchIds.length}
            searchMatchCursor={searchMatchCursor}
            onJumpToMatch={jumpToSearchMatch}
            hasMoreHistory={hasMoreHistory}
            loadingOlderHistory={loadingOlderHistory}
            onLoadOlderMessages={() => void handleLoadOlderMessages()}
            onClose={() => {
              setSearchOpen(false);
              setSearchQuery('');
            }}
          />
        )}

        {/* Admin Moderation Panel */}
        {isAdmin && moderationPanelOpen && (
          <ChatModerationPanel
            slowModeSec={slowModeSec}
            adminOnly={adminOnlyMode}
            clearingChat={clearingChat}
            confirmClearChat={confirmClearChat}
            activeMutedList={activeMutedList}
            reports={reports}
            unresolvedReportsCount={unresolvedReportsCount}
            loadingReports={loadingReports}
            resolveModerationToken={resolveModerationToken}
            onSetSendMode={handleSetSendMode}
            onRequestClearChat={handlePanelRequestClearChat}
            onCancelClearChat={handlePanelCancelClearChat}
            onConfirmClearChat={handlePanelConfirmClearChat}
            onUnmuteUser={handlePanelUnmuteUser}
            onResolveReport={handleResolveReport}
            onJumpToMessage={handleJumpToMessage}
            onMuteUser={handlePanelMuteUser}
            onClose={handleCloseModerationPanel}
          />
        )}



        {/* Pinned Message Banner at top of chat window */}
        {chatMeta.pinnedMessage &&
          !chatMeta.pinnedMessage.isSystem &&
          chatMeta.pinnedMessage.authorUid !== 'system_news' &&
          (() => {
            const pinnedMeta = chatMeta.pinnedMessage;
            const liveMsg = messages.find((m) => m.id === pinnedMeta.id);
            const pinnedMsg: GlobalChatMessage = liveMsg || {
              id: pinnedMeta.id,
              authorUid: pinnedMeta.authorUid || '',
              authorName: pinnedMeta.authorName,
              ...(pinnedMeta.authorPhotoUrl ? { authorPhotoUrl: pinnedMeta.authorPhotoUrl } : {}),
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
            const isSystemMsg = Boolean(pinnedMsg.isSystem || pinnedMsg.authorUid === 'system_news');
            const isOwn =
              !isSystemMsg &&
              Boolean(guestUser && pinnedMsg.authorUid) &&
              (pinnedMsg.authorUid === guestUser?.uid ||
                (Boolean(guestUser?.firebaseUid) &&
                  pinnedMsg.authorUid === guestUser?.firebaseUid));
            const isAdminMsg = Boolean(pinnedMsg.isAdmin) && !isSystemMsg;

            return (
              <div className="px-2 sm:px-3.5 py-1.5 bg-transparent shrink-0">
                <div
                  onClick={() => {
                    if (liveMsg) {
                      handleJumpToMessage(pinnedMsg.id);
                    } else {
                      setPinnedExpanded((p) => !p);
                    }
                  }}
                  className={`group/pin relative flex items-start gap-2.5 sm:gap-3 rounded-xl px-2.5 sm:px-3 py-2 transition-colors cursor-pointer ${
                    isOwn && !isAdminMsg
                      ? 'bg-white/[0.03] hover:bg-white/[0.055]'
                      : 'hover:bg-white/[0.035]'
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
                      className="w-8 h-8 sm:w-9 sm:h-9 rounded-full border border-white/10 flex items-center justify-center overflow-hidden shrink-0 mt-0.5 bg-night-elevated cursor-pointer hover:ring-2 hover:ring-silver/45 transition-all"
                    >
                      <ChatAvatar
                        photoUrl={pinnedMsg.authorPhotoUrl}
                        displayName={pinnedMsg.authorName}
                      />
                    </button>
                  ) : (
                    <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-full border border-white/10 flex items-center justify-center overflow-hidden shrink-0 mt-0.5 bg-night-elevated">
                      {isSystemMsg ? (
                        <SystemNewsIcon
                          kind={resolveSystemNewsKind(pinnedMsg)}
                          className={`w-4 h-4 ${getSystemNewsIconColorClass(resolveSystemNewsKind(pinnedMsg), 'dark')}`}
                        />
                      ) : (
                        <ChatAvatar
                          photoUrl={pinnedMsg.authorPhotoUrl}
                          displayName={pinnedMsg.authorName}
                        />
                      )}
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap leading-none min-w-0">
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
                            className={`inline-flex items-center text-[13px] leading-none font-semibold truncate max-w-full hover:underline decoration-white/40 underline-offset-2 cursor-pointer text-left ${
                              isOwn ? 'text-paper' : 'text-cream'
                            }`}
                          >
                            {pinnedMsg.authorName}
                          </button>
                        ) : (
                          <span
                            className={`inline-flex items-center text-[13px] leading-none font-semibold truncate max-w-full ${
                              isSystemMsg
                                ? 'text-red-400'
                                : isOwn
                                  ? 'text-paper'
                                  : 'text-cream'
                            }`}
                          >
                            {pinnedMsg.authorName}
                          </span>
                        )}
                        {!isSystemMsg && (
                          <>
                            {!isAdminMsg && (
                              <UserRankBadges badges={pinnedMsg.authorBadges} size="xs" />
                            )}
                            {isAdminMsg && (
                              <span className="inline-flex items-center text-xs leading-none px-1.5 py-0.5 rounded bg-silver text-night font-semibold whitespace-nowrap shrink-0">
                                Адмін
                              </span>
                            )}
                          </>
                        )}
                        <span className="inline-flex items-center gap-0.5 text-xs leading-none text-amber-300 font-medium whitespace-nowrap shrink-0">
                          <Pin className="w-2.5 h-2.5" />
                          Закріплено
                        </span>
                        {pinnedMsg.createdAt && (
                          <span className="inline-flex items-center text-xs leading-none text-parchment/60 tabular-nums whitespace-nowrap">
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
                            void handleClearPin();
                          }}
                          title="Відкріпити"
                          aria-label="Відкріпити повідомлення"
                          className="w-7 h-7 rounded-lg text-parchment hover:text-paper hover:bg-white/10 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    {pinnedMsg.replyTo && (
                      <div className="w-full text-left pl-2.5 py-0.5 border-l-2 border-silver/40">
                        <span className="flex items-center gap-1 text-xs font-semibold text-silver truncate">
                          <CornerUpLeft className="w-2.5 h-2.5 shrink-0 opacity-75" />
                          <span className="truncate">{pinnedMsg.replyTo.authorName}</span>
                        </span>
                        <span className="block text-xs text-parchment/85 truncate">
                          {pinnedMsg.replyTo.text}
                        </span>
                      </div>
                    )}

                    {(() => {
                      const resolvedPinnedSongAttachment = isSystemMsg
                        ? resolveMessageSongAttachment(pinnedMsg, guestUser?.uid)
                        : null;
                      const pinnedAttachment =
                        resolvedPinnedSongAttachment ?? pinnedMsg.attachment;
                      const isPinnedSong = pinnedAttachment?.type === 'song';
                      const isPinnedSongPlaying =
                        isPinnedSong &&
                        Boolean(isSongPlaying) &&
                        doesChatSongMatchActive(
                          pinnedAttachment,
                          activePlayingSongId,
                          activePlayingSongUrl
                        );

                      if (
                        isSystemMsg &&
                        ((pinnedAttachment && (pinnedAttachment.type as string) !== 'radio') ||
                          pinnedMsg.systemKind === 'donation')
                      ) {
                        if (isPinnedSong && pinnedAttachment) {
                          return (
                            <div className="flex items-start gap-1.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onPlaySongAttachment?.(pinnedAttachment);
                                }}
                                aria-label={
                                  isPinnedSongPlaying ? 'Пауза пісні' : 'Увімкнути пісню'
                                }
                                title={isPinnedSongPlaying ? 'Пауза' : 'Увімкнути пісню'}
                                className={`mt-0.5 w-6 h-6 rounded-full inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                                  isPinnedSongPlaying
                                    ? 'bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30'
                                    : 'bg-white/10 text-parchment hover:text-white hover:bg-white/20'
                                }`}
                              >
                                {isPinnedSongPlaying ? (
                                  <Pause className="w-3 h-3 fill-current" />
                                ) : (
                                  <Play className="w-3 h-3 fill-current ml-0.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenAttachment?.(pinnedAttachment);
                                }}
                                title="Перейти до пісні"
                                className={`flex-1 min-w-0 text-left text-[13px] sm:text-sm leading-relaxed break-words transition-colors cursor-pointer text-cream/95 hover:text-paper hover:underline decoration-white/35 underline-offset-2 ${
                                  pinnedExpanded || liveMsg
                                    ? 'whitespace-pre-wrap'
                                    : 'line-clamp-3 whitespace-pre-wrap'
                                }`}
                              >
                                {renderHighlightedText(
                                  pinnedMsg.text,
                                  searchQuery,
                                  guestUser?.displayName
                                )}
                              </button>
                            </div>
                          );
                        }

                        return (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (
                                pinnedAttachment &&
                                (pinnedAttachment.type as string) !== 'radio'
                              ) {
                                onOpenAttachment?.(pinnedAttachment);
                                return;
                              }
                              if (pinnedMsg.systemKind === 'donation') {
                                const uiState = useUiStore.getState();
                                uiState.setChatOpen(false);
                                uiState.setLeaderboardOpen(true);
                              }
                            }}
                            className={`block w-full text-left text-[13px] sm:text-sm leading-relaxed break-words transition-colors cursor-pointer ${
                              pinnedMsg.systemKind === 'donation'
                                ? 'font-medium text-white hover:text-white'
                                : 'text-cream/95 hover:text-paper'
                            } hover:underline decoration-white/35 underline-offset-2 ${
                              pinnedExpanded || liveMsg
                                ? 'whitespace-pre-wrap'
                                : 'line-clamp-3 whitespace-pre-wrap'
                            }`}
                          >
                            {renderHighlightedText(
                              pinnedMsg.text,
                              searchQuery,
                              guestUser?.displayName
                            )}
                          </button>
                        );
                      }

                      return (
                        <p
                          className={`text-[13px] sm:text-sm text-cream/95 leading-relaxed break-words ${
                            pinnedExpanded || liveMsg
                              ? 'whitespace-pre-wrap'
                              : 'line-clamp-3 whitespace-pre-wrap'
                          }`}
                        >
                          {renderHighlightedText(
                            pinnedMsg.text,
                            searchQuery,
                            guestUser?.displayName
                          )}
                        </p>
                      );
                    })()}
                  </div>
                </div>
              </div>
            );
          })()}

        {/* Message List */}
        <div className="relative flex-1 min-h-0 overflow-hidden">
          {messages.length > 0 && hasMoreHistory && (isNearTop || messages.length <= 105) && (
            <div className="absolute top-2.5 left-1/2 -translate-x-1/2 z-20">
              <button
                type="button"
                onClick={() => void handleLoadOlderMessages()}
                disabled={loadingOlderHistory}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-night-card/95 border border-white/15 shadow-lg text-xs font-medium text-paper hover:bg-night-elevated transition-all cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                <History className={`w-3.5 h-3.5 ${loadingOlderHistory ? 'animate-spin' : ''}`} />
                <span>
                  {loadingOlderHistory ? 'Завантаження історії...' : 'Показати попередні повідомлення'}
                </span>
              </button>
            </div>
          )}

          {loadingInitial && visibleMessages.length === 0 ? (
            <div className="h-full p-4 flex items-center justify-center text-sm text-parchment animate-pulse">
              Завантаження чату...
            </div>
          ) : visibleMessages.length === 0 ? (
            <div className="h-full p-6 flex flex-col items-center justify-center text-center gap-2.5 text-parchment">
              <div className="w-12 h-12 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-center">
                <MessagesSquare className="w-6 h-6 opacity-50" />
              </div>
              <p className="text-sm font-semibold text-paper">Поки немає повідомлень</p>
              <p className="text-xs text-parchment/80 max-w-xs leading-relaxed">
                Напишіть першим, щоб почати розмову з читачами сайту.
              </p>
            </div>
          ) : (
            <List
              listRef={listRef}
              rowCount={visibleMessages.length}
              rowHeight={dynamicRowHeight}
              rowComponent={ChatMessageRow}
              rowProps={chatRowProps}
              overscanCount={6}
              onScroll={handleScroll}
              className={`h-full w-full overflow-x-hidden ${inline ? 'px-1.5 pt-1.5' : 'px-1.5 sm:px-3 pt-2 sm:pt-3'} [scrollbar-width:none] [&::-webkit-scrollbar]:hidden`}
            />
          )}

          {/* Jump to bottom button */}
          {isScrolledUp && visibleMessages.length > 0 && (
            <button
              type="button"
              onClick={() => scrollToBottom(true)}
              className="absolute bottom-3 right-3.5 z-20 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-night-card/95 border border-white/15 shadow-xl text-xs font-medium text-paper hover:bg-night-elevated transition-all cursor-pointer whitespace-nowrap"
            >
              <span>До останніх</span>
              {unreadWhileScrolled > 0 && (
                <span className="min-w-[20px] h-5 px-1.5 rounded-md bg-silver text-night text-xs leading-none font-bold flex items-center justify-center tabular-nums">
                  {unreadWhileScrolled}
                </span>
              )}
              <ArrowDown className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Typing indicator bar */}
        {typingLabel && (
          <div className={`px-4 sm:px-5 py-1.5 text-xs text-parchment/90 flex items-center gap-2 shrink-0 bg-transparent ${inline ? '' : 'border-t border-white/[0.06]'}`}>
            <span className="inline-flex gap-0.5" aria-hidden="true">
              <span className="w-1 h-1 rounded-full bg-silver animate-bounce" />
              <span className="w-1 h-1 rounded-full bg-silver animate-bounce [animation-delay:120ms]" />
              <span className="w-1 h-1 rounded-full bg-silver animate-bounce [animation-delay:240ms]" />
            </span>
            <span className="truncate">{typingLabel}</span>
          </div>
        )}

        {/* Notice & Error banners */}
        {infoNotice && (
          <div className="mx-3 sm:mx-5 mb-2 px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-400/20 text-emerald-200 text-xs text-center">
            {infoNotice}
          </div>
        )}
        {error && (
          <div className="mx-3 sm:mx-5 mb-2 px-3 py-2 rounded-xl bg-rose-500/15 border border-rose-400/25 text-rose-200 text-xs flex items-center justify-between gap-2">
            <span className="flex-1 text-center">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Сховати помилку"
              className="p-1 rounded hover:bg-white/10 text-rose-200/80 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Composer */}
        <div className={`relative ${inline ? 'px-2 pt-2 pb-2 sm:px-4' : 'px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:py-3.5'} bg-transparent shrink-0 space-y-2`}>
          {guestUser ? (
            isUserMutedActive ? (
              <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-400/25 text-xs text-amber-200 flex items-center gap-2.5">
                <VolumeX className="w-4 h-4 shrink-0" />
                <span>
                  Вам обмежено можливість писати в чат
                  {myMute?.mutedUntil
                    ? ` до ${new Date(myMute.mutedUntil).toLocaleString('uk-UA', {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`
                    : ''}
                  .
                </span>
              </div>
            ) : isAdminOnlyLocked ? (
              <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-400/25 text-xs text-amber-200 flex items-center gap-2.5">
                <Lock className="w-4 h-4 shrink-0" />
                <span>Зараз у чаті ввімкнено режим відправки лише для адміністратора.</span>
              </div>
            ) : (
              <form onSubmit={(e) => void handleSend(e)} className="relative space-y-2">
                {/* @mention Autocomplete Popup */}
                {mentionSuggestions.length > 0 && (
                  <div className="absolute bottom-full left-0 right-0 mb-2 z-30 rounded-xl bg-night-deep border border-white/15 shadow-2xl overflow-hidden py-1 max-h-60 overflow-y-auto">
                    {mentionSuggestions.map((person, idx) => (
                      <button
                        key={person.uid}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          applyMentionSuggestion(person.displayName);
                        }}
                        className={`w-full px-3.5 py-2 flex items-center justify-between gap-2.5 text-left text-xs sm:text-[13px] transition-colors cursor-pointer ${
                          idx === mentionIndex
                            ? 'bg-white/12 text-paper'
                            : 'text-cream hover:bg-white/[0.06]'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <span className="w-6 h-6 rounded-full bg-night-elevated overflow-hidden flex items-center justify-center shrink-0">
                            <ChatAvatar photoUrl={person.photoUrl} displayName={person.displayName} />
                          </span>
                          <span className="font-medium truncate">@{person.displayName}</span>
                        </span>
                        <span className="flex items-center gap-1 shrink-0">
                          {person.isAdmin && (
                            <span className="text-xs px-1.5 py-0.5 rounded bg-silver text-night font-semibold">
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

                {replyingTo && (
                  <div className="flex items-center justify-between gap-2 pl-2.5 pr-1 py-0.5 border-l-2 border-silver/40">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-silver flex items-center gap-1.5 truncate">
                        <CornerUpLeft className="w-3 h-3 shrink-0" />
                        <span>Відповідь для {replyingTo.authorName}</span>
                      </p>
                      <p className="text-xs text-parchment/85 truncate">{replyingTo.text}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReplyingTo(null)}
                      aria-label="Скасувати відповідь"
                      className="w-8 h-8 rounded-lg text-parchment hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Unified Input Dock */}
                <div className="flex items-end gap-1.5 p-1.5 bg-transparent">
                  <textarea
                    ref={inputRef}
                    value={draft}
                    onChange={(e) => {
                      handleDraftChange(e.target.value);
                      setDraftCursorPos(e.currentTarget.selectionStart);
                    }}
                    onClick={(e) => setDraftCursorPos(e.currentTarget.selectionStart)}
                    onKeyUp={(e) => setDraftCursorPos(e.currentTarget.selectionStart)}
                    onSelect={(e) => setDraftCursorPos(e.currentTarget.selectionStart)}
                    onKeyDown={(e) => {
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
                        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                          e.preventDefault();
                          const chosen = mentionSuggestions[mentionIndex];
                          if (chosen) applyMentionSuggestion(chosen.displayName);
                          return;
                        }
                      }
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSend();
                      }
                    }}
                    placeholder={
                      replyingTo
                        ? `Відповісти ${replyingTo.authorName}...`
                        : 'Повідомлення...'
                    }
                    rows={1}
                    className="flex-1 min-w-0 max-h-32 px-2 py-2.5 text-sm text-paper placeholder:text-ink-subtle bg-transparent border-0 shadow-none appearance-none outline-none focus:outline-none focus-visible:outline-none resize-none overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden leading-snug"
                  />
                  <button
                    type="submit"
                    disabled={
                      !draft.trim() ||
                      (slowModeCooldownSec > 0 && !isAdmin)
                    }
                    aria-label="Відправити повідомлення"
                    className="inline-flex items-center justify-center gap-1 h-10 px-2 sm:px-2.5 bg-transparent border-0 shadow-none ring-0 outline-none focus:outline-none focus-visible:outline-none text-ink dark:text-paper hover:opacity-80 active:scale-[0.95] transition-all shrink-0 cursor-pointer disabled:opacity-40 disabled:pointer-events-none text-xs font-medium tabular-nums whitespace-nowrap"
                  >
                    {slowModeCooldownSec > 0 && !isAdmin ? (
                      <span>{slowModeCooldownSec} с</span>
                    ) : (
                      <>
                        <span>Відправити</span>
                        <SocialPlatformIcon platform="telegram" className="w-3.5 h-3.5 shrink-0" />
                      </>
                    )}
                  </button>
                </div>

                {draft.length > 480 && (
                  <p className="text-xs text-parchment/80 text-right tabular-nums px-1">
                    {draft.length} / 600
                  </p>
                )}
              </form>
            )
          ) : (
            <div className="flex items-center justify-between gap-3 py-0.5">
              <p className="text-xs sm:text-sm text-parchment">
                Увійдіть в акаунт, щоб писати в чат
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAuthModal();
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-silver text-night text-xs font-semibold hover:opacity-95 transition-opacity shrink-0 cursor-pointer whitespace-nowrap"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Увійти</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
