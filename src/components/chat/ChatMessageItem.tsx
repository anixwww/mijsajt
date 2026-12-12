import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from 'react';
import {
  Check,
  CornerUpLeft,
  Flag,
  MoreHorizontal,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Trash2,
  VolumeX,
  X,
} from 'lucide-react';
import type { RowComponentProps } from 'react-window';
import {
  CHAT_REACTION_EMOJIS,
  type ChatMessageAttachment,
  type GlobalChatMessage,
} from '../../types.ts';
import { useUiStore } from '../../store/useUiStore.ts';
import {
  doesChatSongMatchActive,
  resolveMessageSongAttachment,
} from '../../utils/chatPlayback.ts';
import { doesMessageMentionUser } from '../../utils/chatMentions.ts';
import { resolveSystemNewsKind } from '../../utils/chatFirestore.ts';
import { triggerHapticFeedback } from '../../utils/haptics.ts';
import { UserRankBadges } from '../UserRankBadges.tsx';
import {
  canGroupMessages,
  ChatAvatar,
  EDIT_WINDOW_MS,
  formatDateDivider,
  formatMessageTime,
  getDateKey,
  getSystemNewsIconColorClass,
  renderHighlightedText,
  SystemNewsIcon,
} from './chatHelpers.tsx';

export interface ChatMessageRowData {
  messages: GlobalChatMessage[];
  compact?: boolean;
  guestUserUid?: string;
  guestUserFirebaseUid?: string;
  guestUserDisplayName?: string;
  isAdmin: boolean;
  isSignedIn: boolean;
  confirmDeleteId: string | null;
  activeActionMenuId: string | null;
  activeReactionPickerId: string | null;
  activeMuteMenuId: string | null;
  editingMessageId: string | null;
  editingDraft: string;
  reportedMessageIds: ReadonlySet<string>;
  pinnedMessageId?: string | null;
  searchQuery: string;
  activeSearchMatchId: string | null;
  highlightedMessageId: string | null;
  onReply: (msg: GlobalChatMessage) => void;
  onDelete: (id: string) => void;
  onCancelDelete: () => void;
  onJumpToMessage: (id: string) => void;
  onToggleReaction: (id: string, emoji: string) => void;
  onToggleActionMenu: (id: string) => void;
  onToggleReactionPicker: (id: string) => void;
  onStartEdit: (msg: GlobalChatMessage) => void;
  onChangeEditDraft: (value: string) => void;
  onSaveEdit: (id: string) => void;
  onCancelEdit: () => void;
  onTogglePin: (msg: GlobalChatMessage) => void;
  onToggleMuteMenu: (id: string) => void;
  onMuteUser: (targetUid: string, displayName: string, minutes: number) => void;
  onReportMessage: (msg: GlobalChatMessage) => void;
  onLongPress?: (msg: GlobalChatMessage) => void;
  onOpenAttachment?: (attachment: ChatMessageAttachment) => void;
  onPlaySongAttachment?: (attachment: ChatMessageAttachment) => void;
  activePlayingSongId?: string | null;
  activePlayingSongUrl?: string | null;
  isSongPlaying?: boolean;
}

export const ChatMessageItem = memo(function ChatMessageItem({
  msg,
  prevMsg,
  nextMsg,
  isFirst,
  isLast,
  guestUserUid,
  guestUserFirebaseUid,
  guestUserDisplayName,
  isAdmin,
  isSignedIn,
  compact = false,
  confirmDeleteId,
  activeActionMenuId,
  activeReactionPickerId,
  activeMuteMenuId,
  editingMessageId,
  editingDraft,
  isReported,
  isPinned,
  searchQuery,
  isSearchMatchActive,
  isJumpHighlighted,
  onReply,
  onDelete,
  onCancelDelete,
  onJumpToMessage,
  onToggleReaction,
  onToggleActionMenu,
  onToggleReactionPicker,
  onStartEdit,
  onChangeEditDraft,
  onSaveEdit,
  onCancelEdit,
  onTogglePin,
  onToggleMuteMenu,
  onMuteUser,
  onReportMessage,
  onLongPress,
  onOpenAttachment,
  onPlaySongAttachment,
  activePlayingSongId,
  activePlayingSongUrl,
  isSongPlaying,
}: {
  msg: GlobalChatMessage;
  prevMsg?: GlobalChatMessage;
  nextMsg?: GlobalChatMessage;
  isFirst: boolean;
  isLast: boolean;
  guestUserUid?: string;
  guestUserFirebaseUid?: string;
  guestUserDisplayName?: string;
  isAdmin: boolean;
  isSignedIn: boolean;
  compact?: boolean;
  confirmDeleteId: string | null;
  activeActionMenuId: string | null;
  activeReactionPickerId: string | null;
  activeMuteMenuId: string | null;
  editingMessageId: string | null;
  editingDraft: string;
  isReported: boolean;
  isPinned: boolean;
  searchQuery: string;
  isSearchMatchActive: boolean;
  isJumpHighlighted: boolean;
  onReply: (msg: GlobalChatMessage) => void;
  onDelete: (id: string) => void;
  onCancelDelete: () => void;
  onJumpToMessage: (id: string) => void;
  onToggleReaction: (id: string, emoji: string) => void;
  onToggleActionMenu: (id: string) => void;
  onToggleReactionPicker: (id: string) => void;
  onStartEdit: (msg: GlobalChatMessage) => void;
  onChangeEditDraft: (value: string) => void;
  onSaveEdit: (id: string) => void;
  onCancelEdit: () => void;
  onTogglePin: (msg: GlobalChatMessage) => void;
  onToggleMuteMenu: (id: string) => void;
  onMuteUser: (targetUid: string, displayName: string, minutes: number) => void;
  onReportMessage: (msg: GlobalChatMessage) => void;
  onLongPress?: (msg: GlobalChatMessage) => void;
  onOpenAttachment?: (attachment: ChatMessageAttachment) => void;
  onPlaySongAttachment?: (attachment: ChatMessageAttachment) => void;
  activePlayingSongId?: string | null;
  activePlayingSongUrl?: string | null;
  isSongPlaying?: boolean;
}) {
  const longPressTimerRef = useRef<number | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const lastLongPressAtRef = useRef(0);

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  }, []);

  useEffect(() => cancelLongPress, [cancelLongPress]);

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!onLongPress) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, input, textarea')) return;

      cancelLongPress();
      longPressOriginRef.current = { x: e.clientX, y: e.clientY };
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        longPressOriginRef.current = null;
        lastLongPressAtRef.current = Date.now();
        triggerHapticFeedback(14);
        onLongPress(msg);
      }, 420);
    },
    [cancelLongPress, msg, onLongPress]
  );

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!longPressOriginRef.current || longPressTimerRef.current === null) return;
      const dx = Math.abs(e.clientX - longPressOriginRef.current.x);
      const dy = Math.abs(e.clientY - longPressOriginRef.current.y);
      if (dx > 8 || dy > 8) {
        cancelLongPress();
      }
    },
    [cancelLongPress]
  );

  const showDateDivider =
    isFirst || (prevMsg ? getDateKey(prevMsg.createdAt) !== getDateKey(msg.createdAt) : false);
  const isGrouped = !isFirst && canGroupMessages(prevMsg, msg);
  const nextIsGrouped = nextMsg ? canGroupMessages(msg, nextMsg) : false;

  const isSystemMsg = Boolean(msg.isSystem || msg.authorUid === 'system_news');
  const isOwn =
    !isSystemMsg &&
    Boolean(
      guestUserUid &&
        (msg.authorUid === guestUserUid ||
          (guestUserFirebaseUid && msg.authorUid === guestUserFirebaseUid))
    );
  const canDelete = isOwn || isAdmin;
  const createdMs = Date.parse(msg.createdAt);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isConfirmingDelete = confirmDeleteId === msg.id;
  const isEditing = editingMessageId === msg.id;
  const showActionMenu = activeActionMenuId === msg.id;
  const showReactionPicker = activeReactionPickerId === msg.id;
  const showMuteMenu = activeMuteMenuId === msg.id;
  const anyTrayOpen = showActionMenu || showReactionPicker || showMuteMenu || isConfirmingDelete;

  useEffect(() => {
    if (
      !showActionMenu ||
      isEditing ||
      isSystemMsg ||
      !isOwn ||
      !Number.isFinite(createdMs)
    ) {
      return;
    }
    const now = Date.now();
    setNowMs(now);
    if (now - createdMs >= EDIT_WINDOW_MS) {
      return;
    }
    const intervalId = window.setInterval(() => {
      const tickNow = Date.now();
      setNowMs(tickNow);
      if (tickNow - createdMs >= EDIT_WINDOW_MS) {
        window.clearInterval(intervalId);
      }
    }, 500);
    return () => window.clearInterval(intervalId);
  }, [showActionMenu, isEditing, isSystemMsg, isOwn, createdMs]);

  const effectiveNowMs = Math.max(nowMs, Date.now());
  const remainingEditMs = Number.isFinite(createdMs)
    ? EDIT_WINDOW_MS - (effectiveNowMs - createdMs)
    : -1;
  const canEdit =
    !isSystemMsg &&
    isOwn &&
    (isAdmin || (Number.isFinite(createdMs) && remainingEditMs > 0));
  const editCountdownLabel =
    canEdit && Number.isFinite(createdMs) && remainingEditMs > 0
      ? (() => {
          const totalSeconds = Math.min(
            Math.ceil(EDIT_WINDOW_MS / 1000),
            Math.max(1, Math.ceil(remainingEditMs / 1000))
          );
          const minutes = Math.floor(totalSeconds / 60);
          const seconds = totalSeconds % 60;
          return `${minutes}:${String(seconds).padStart(2, '0')}`;
        })()
      : null;

  const isAdminMsg = Boolean(msg.isAdmin) && !isSystemMsg;
  const donorRank = !isAdminMsg && !isSystemMsg ? msg.authorBadges?.donorRank : undefined;
  const isTop3Donor = donorRank === 1 || donorRank === 2 || donorRank === 3;
  const isTop1Activity = !isAdminMsg && !isSystemMsg && msg.authorBadges?.activityRank === 1;
  const hasFramedCard = isTop3Donor || isTop1Activity;
  const hasDonorCustomText = Boolean(
    !isAdminMsg &&
      !isSystemMsg &&
      !isGrouped &&
      isTop3Donor &&
      msg.authorDonorText &&
      msg.authorDonorText.trim()
  );
  const mentionsMe = !isOwn && !isSystemMsg && doesMessageMentionUser(msg.text, guestUserDisplayName);
  const reactionEntries = msg.reactions
    ? Object.entries(msg.reactions).filter(([, list]) => Array.isArray(list) && list.length > 0)
    : [];

  const outerFrameClass = 'rounded-xl';

  const innerSurfaceClass = compact
    ? 'rounded-xl bg-transparent'
    : 'rounded-xl bg-white/[0.028] hover:bg-white/[0.045]';

  const avatarRingClass = '';

  const donorCustomTextColorClass =
    donorRank === 1
      ? 'text-amber-200/75'
      : donorRank === 2
        ? 'text-slate-200/75'
        : 'text-orange-200/75';

  const highlightSurfaceClass = isSearchMatchActive
    ? 'bg-amber-400/[0.1] ring-1 ring-inset ring-amber-400/60'
    : isJumpHighlighted
      ? 'bg-white/[0.08] ring-1 ring-inset ring-silver/50'
      : mentionsMe && !hasFramedCard
        ? 'bg-amber-400/[0.06] ring-1 ring-inset ring-amber-300/20'
        : anyTrayOpen && !hasFramedCard
          ? 'bg-white/[0.045]'
          : '';

  const hasSecondaryActions =
    canEdit || isAdmin || (isSignedIn && !isOwn && !isSystemMsg) || canDelete;

  const messageRowBody = (
    <div
      id={hasFramedCard ? undefined : `chat-msg-${msg.id}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={cancelLongPress}
      onPointerCancel={cancelLongPress}
      onDoubleClick={(e) => {
        if (!isSignedIn || (e.target as HTMLElement | null)?.closest('button, a, input, textarea')) {
          return;
        }
        triggerHapticFeedback(8);
        onToggleReactionPicker(msg.id);
      }}
      onContextMenu={(e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, a, input, textarea')) return;
        e.preventDefault();
        if (Date.now() - lastLongPressAtRef.current < 1200) {
          lastLongPressAtRef.current = 0;
          return;
        }
        if (hasSecondaryActions) onToggleActionMenu(msg.id);
      }}
      className={`group relative flex items-start touch-manipulation ${compact ? 'gap-2' : 'gap-2.5 sm:gap-3'} transition-colors select-text ${
        hasFramedCard
          ? `${compact ? 'px-2.5 py-2' : 'px-3 py-2.5'} ${innerSurfaceClass}`
          : `${compact ? (isGrouped ? 'px-2 py-0.5' : 'px-2 pt-1.5 pb-1') : isGrouped ? 'px-2.5 sm:px-3 py-1' : 'px-2.5 sm:px-3 pt-2 pb-1.5'} rounded-xl ${
              compact
                ? 'bg-transparent'
                : isOwn && !isAdminMsg
                  ? 'bg-white/[0.03] hover:bg-white/[0.055]'
                  : 'hover:bg-white/[0.035]'
            }`
      } ${highlightSurfaceClass}`}
    >
      {/* Left gutter: Avatar or grouped hover timestamp */}
      {isGrouped ? (
        <div className="w-8 sm:w-9 shrink-0 flex items-center justify-end pt-0.5 select-none">
          <span
            className="text-xs text-parchment/55 tabular-nums whitespace-nowrap opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
            title={formatMessageTime(msg.createdAt)}
          >
            {formatMessageTime(msg.createdAt)}
          </span>
        </div>
      ) : !isSystemMsg && msg.authorUid ? (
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
          className={`w-8 h-8 sm:w-9 sm:h-9 rounded-full border border-white/10 flex items-center justify-center overflow-hidden shrink-0 mt-0.5 bg-night-elevated cursor-pointer hover:ring-2 hover:ring-silver/45 transition-all ${avatarRingClass}`}
        >
          <ChatAvatar photoUrl={msg.authorPhotoUrl} displayName={msg.authorName} />
        </button>
      ) : (
        <div
          className={`w-8 h-8 sm:w-9 sm:h-9 rounded-full border border-white/10 flex items-center justify-center overflow-hidden shrink-0 mt-0.5 bg-night-elevated ${avatarRingClass}`}
        >
          {isSystemMsg ? (
            <SystemNewsIcon
              kind={resolveSystemNewsKind(msg)}
              className={`w-4 h-4 ${getSystemNewsIconColorClass(resolveSystemNewsKind(msg), 'dark')}`}
            />
          ) : (
            <ChatAvatar photoUrl={msg.authorPhotoUrl} displayName={msg.authorName} />
          )}
        </div>
      )}

      {/* Right content column */}
      <div className="min-w-0 flex-1 space-y-1">
        {!isGrouped && (
          <div className="flex items-center justify-between gap-2 min-w-0 pr-1">
            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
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
                  className={`inline-flex items-center text-[13px] leading-none font-semibold truncate max-w-full hover:underline decoration-white/40 underline-offset-2 cursor-pointer text-left ${
                    isOwn ? 'text-paper' : 'text-cream'
                  }`}
                >
                  {msg.authorName}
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
                  {msg.authorName}
                </span>
              )}
              {!isSystemMsg && (
                <>
                  {!isAdminMsg && <UserRankBadges badges={msg.authorBadges} size="xs" />}
                  {isAdminMsg && (
                    <span className="inline-flex items-center text-xs leading-none px-1.5 py-0.5 rounded bg-silver text-night font-semibold whitespace-nowrap shrink-0">
                      Адмін
                    </span>
                  )}
                </>
              )}
              {isPinned && (
                <span className="inline-flex items-center gap-0.5 text-xs leading-none text-amber-300 font-medium whitespace-nowrap shrink-0">
                  <Pin className="w-2.5 h-2.5" />
                  Закріплено
                </span>
              )}
              <span className="inline-flex items-center text-xs leading-none text-parchment/60 tabular-nums whitespace-nowrap">
                {formatMessageTime(msg.createdAt)}
                {msg.editedAt ? ' · ред.' : ''}
              </span>
            </div>
          </div>
        )}

        {/* Quick floating action trigger (clean icon without box/background) */}
        {!isEditing && hasSecondaryActions && (
          <div
            className={`absolute ${
              isGrouped ? 'top-0.5' : 'top-1.5'
            } right-2 z-10 flex items-center transition-opacity ${
              anyTrayOpen
                ? 'opacity-100 pointer-events-auto'
                : 'opacity-85 md:opacity-0 md:pointer-events-none md:group-hover:opacity-100 md:group-hover:pointer-events-auto md:group-focus-within:opacity-100 md:group-focus-within:pointer-events-auto'
            }`}
          >
            <button
              type="button"
              onClick={() => onToggleActionMenu(msg.id)}
              title="Ще дії"
              aria-label="Додаткові дії для повідомлення"
              aria-expanded={showActionMenu}
              className={`w-7 h-7 flex items-center justify-center bg-transparent border-0 transition-colors cursor-pointer ${
                showActionMenu || showMuteMenu || isConfirmingDelete
                  ? 'text-paper'
                  : 'text-parchment/75 hover:text-paper'
              }`}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
          </div>
        )}

        {hasDonorCustomText && (
          <p className={`text-xs italic leading-snug break-words ${donorCustomTextColorClass}`}>
            {msg.authorDonorText}
          </p>
        )}

        {msg.replyTo && (
          <button
            type="button"
            onClick={() => onJumpToMessage(msg.replyTo!.id)}
            className="w-full text-left pl-2.5 py-0.5 border-l-2 border-silver/40 hover:opacity-80 transition-opacity cursor-pointer"
          >
            <span className="flex items-center gap-1 text-xs font-semibold text-silver truncate">
              <CornerUpLeft className="w-2.5 h-2.5 shrink-0 opacity-75" />
              <span className="truncate">{msg.replyTo.authorName}</span>
            </span>
            <span className="block text-xs text-parchment/85 truncate">
              {msg.replyTo.text}
            </span>
          </button>
        )}

        {isEditing ? (
          <div className="space-y-2 pt-0.5">
            <textarea
              value={editingDraft}
              onChange={(e) => onChangeEditDraft(e.target.value.slice(0, 600))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  onSaveEdit(msg.id);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onCancelEdit();
                }
              }}
              rows={2}
              autoFocus
              className="w-full px-3 py-2 text-xs sm:text-sm rounded-xl bg-night-deep text-paper border border-white/15 focus:outline-none focus:border-silver/60 resize-none"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onCancelEdit}
                className="px-3 py-1.5 rounded-lg text-xs text-parchment hover:bg-white/10 cursor-pointer whitespace-nowrap"
              >
                Скасувати
              </button>
              <button
                type="button"
                onClick={() => onSaveEdit(msg.id)}
                disabled={!editingDraft.trim()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-silver text-night text-xs font-semibold hover:opacity-95 disabled:opacity-45 cursor-pointer whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" />
                Зберегти
              </button>
            </div>
          </div>
        ) : (() => {
          const resolvedSongAttachment = isSystemMsg
            ? resolveMessageSongAttachment(msg, guestUserUid)
            : null;
          const effectiveAttachment = resolvedSongAttachment ?? msg.attachment;
          const isSongAttachment = effectiveAttachment?.type === 'song';
          const isMsgSongPlaying =
            isSongAttachment &&
            Boolean(isSongPlaying) &&
            doesChatSongMatchActive(
              effectiveAttachment,
              activePlayingSongId,
              activePlayingSongUrl
            );

          if (
            isSystemMsg &&
            ((effectiveAttachment && (effectiveAttachment.type as string) !== 'radio') ||
              resolveSystemNewsKind(msg) === 'donation')
          ) {
            if (isSongAttachment && effectiveAttachment) {
              return (
                <div className="flex items-start gap-1.5 pr-10 md:pr-4">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPlaySongAttachment?.(effectiveAttachment);
                    }}
                    aria-label={isMsgSongPlaying ? 'Пауза пісні' : 'Увімкнути пісню'}
                    title={isMsgSongPlaying ? 'Пауза' : 'Увімкнути пісню'}
                    className={`mt-0.5 w-6 h-6 rounded-full inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                      isMsgSongPlaying
                        ? 'bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30'
                        : 'bg-white/10 text-parchment hover:text-white hover:bg-white/20'
                    }`}
                  >
                    {isMsgSongPlaying ? (
                      <Pause className="w-3 h-3 fill-current" />
                    ) : (
                      <Play className="w-3 h-3 fill-current ml-0.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenAttachment?.(effectiveAttachment)}
                    title="Перейти до пісні"
                    className="flex-1 min-w-0 text-left text-[13px] sm:text-sm leading-relaxed break-words whitespace-pre-wrap transition-colors cursor-pointer text-cream/95 hover:text-paper hover:underline decoration-white/35 underline-offset-2"
                  >
                    {renderHighlightedText(msg.text, searchQuery, guestUserDisplayName)}
                    {isGrouped && msg.editedAt && (
                      <span className="ml-1.5 text-xs text-parchment/55">(ред.)</span>
                    )}
                  </button>
                </div>
              );
            }

            return (
              <button
                type="button"
                onClick={() => {
                  if (
                    effectiveAttachment &&
                    (effectiveAttachment.type as string) !== 'radio'
                  ) {
                    onOpenAttachment?.(effectiveAttachment);
                    return;
                  }
                  if (resolveSystemNewsKind(msg) === 'donation') {
                    const uiState = useUiStore.getState();
                    uiState.setChatOpen(false);
                    uiState.setLeaderboardOpen(true);
                  }
                }}
                className={`block w-full text-left text-[13px] sm:text-sm leading-relaxed break-words whitespace-pre-wrap pr-10 md:pr-4 transition-colors cursor-pointer ${
                  resolveSystemNewsKind(msg) === 'donation'
                    ? 'font-medium text-white hover:text-white'
                    : 'text-cream/95 hover:text-paper'
                } hover:underline decoration-white/35 underline-offset-2`}
              >
                {renderHighlightedText(msg.text, searchQuery, guestUserDisplayName)}
                {isGrouped && msg.editedAt && (
                  <span className="ml-1.5 text-xs text-parchment/55">(ред.)</span>
                )}
              </button>
            );
          }

          return (
            <p className="text-[13px] sm:text-sm text-cream/95 leading-relaxed break-words whitespace-pre-wrap pr-10 md:pr-4">
              {renderHighlightedText(msg.text, searchQuery, guestUserDisplayName)}
              {isGrouped && msg.editedAt && (
                <span className="ml-1.5 text-xs text-parchment/55">(ред.)</span>
              )}
            </p>
          );
        })()}

        {/* Reactions Row */}
        {reactionEntries.length > 0 && (
          <div className="flex items-center gap-2.5 pt-0.5 flex-wrap">
            {reactionEntries.map(([emoji, users]) => {
              const reactedByMe = Boolean(
                (guestUserUid && users.includes(guestUserUid)) ||
                  (guestUserFirebaseUid && users.includes(guestUserFirebaseUid))
              );
              return (
                <button
                  key={emoji}
                  type="button"
                  data-haptic-like="1"
                  onClick={() => onToggleReaction(msg.id, emoji)}
                  disabled={!isSignedIn}
                  className={`inline-flex items-center gap-1 p-0 bg-transparent border-0 text-xs transition-opacity ${
                    reactedByMe
                      ? 'text-paper font-semibold opacity-100'
                      : 'text-parchment/75 hover:text-paper hover:opacity-100'
                  } ${isSignedIn ? 'cursor-pointer active:scale-95' : 'cursor-default'}`}
                >
                  <span className="text-sm leading-none">{emoji}</span>
                  <span className="tabular-nums font-medium">{users.length}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Inline Quick Reaction Picker */}
        {showReactionPicker && (
          <div className="flex items-center gap-2 pt-1 flex-wrap">
            {CHAT_REACTION_EMOJIS.map((emoji) => {
              const list = msg.reactions?.[emoji];
              const reactedByMe = Boolean(
                list &&
                  ((guestUserUid && list.includes(guestUserUid)) ||
                    (guestUserFirebaseUid && list.includes(guestUserFirebaseUid)))
              );
              return (
                <button
                  key={emoji}
                  type="button"
                  data-haptic-like="1"
                  onClick={() => onToggleReaction(msg.id, emoji)}
                  className={`inline-flex items-center justify-center p-1 bg-transparent border-0 text-base leading-none transition-transform hover:scale-110 active:scale-90 cursor-pointer ${
                    reactedByMe ? 'opacity-100 scale-110' : 'opacity-75 hover:opacity-100'
                  }`}
                >
                  {emoji}
                </button>
              );
            })}
          </div>
        )}

        {/* Inline Contextual Secondary Action Tray */}
        {(showActionMenu || showMuteMenu || isConfirmingDelete) && !isEditing && (
          <div className="pt-1.5 flex flex-wrap items-center gap-1.5">
            {showActionMenu && !isConfirmingDelete && !showMuteMenu && (
              <>
                {!isOwn && (
                  <button
                    type="button"
                    onClick={() => {
                      onReply(msg);
                      onToggleActionMenu(msg.id);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/15 text-xs font-medium text-paper transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <CornerUpLeft className="w-3.5 h-3.5" />
                    <span>Відповісти</span>
                  </button>
                )}
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => onStartEdit(msg)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/12 text-xs text-paper transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>Редагувати</span>
                    {editCountdownLabel && (
                      <span className="tabular-nums text-parchment/80">
                        {editCountdownLabel}
                      </span>
                    )}
                  </button>
                )}
                {isSignedIn && !isOwn && !isSystemMsg && (
                  <button
                    type="button"
                    onClick={() => {
                      onReportMessage(msg);
                      onToggleActionMenu(msg.id);
                    }}
                    disabled={isReported}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer whitespace-nowrap disabled:cursor-default ${
                      isReported
                        ? 'bg-amber-400/10 text-amber-200/70'
                        : 'bg-white/[0.06] hover:bg-amber-500/15 text-amber-100'
                    }`}
                  >
                    <Flag className="w-3.5 h-3.5" />
                    <span>{isReported ? 'Скаргу надіслано' : 'Поскаржитись'}</span>
                  </button>
                )}
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      onTogglePin(msg);
                      onToggleActionMenu(msg.id);
                    }}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer whitespace-nowrap ${
                      isPinned
                        ? 'bg-amber-400/15 text-amber-200 hover:bg-amber-400/25'
                        : 'bg-white/[0.06] hover:bg-white/12 text-paper'
                    }`}
                  >
                    {isPinned ? (
                      <PinOff className="w-3.5 h-3.5" />
                    ) : (
                      <Pin className="w-3.5 h-3.5" />
                    )}
                    <span>{isPinned ? 'Відкріпити' : 'Закріпити'}</span>
                  </button>
                )}
                {isAdmin && !isOwn && !isAdminMsg && !isSystemMsg && (
                  <button
                    type="button"
                    onClick={() => onToggleMuteMenu(msg.id)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-amber-500/20 text-xs text-amber-200 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <VolumeX className="w-3.5 h-3.5" />
                    <span>Обмежити</span>
                  </button>
                )}
                {canDelete && (
                  <button
                    type="button"
                    onClick={() => onDelete(msg.id)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-xs text-rose-200 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Видалити</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onToggleActionMenu(msg.id)}
                  aria-label="Сховати дії"
                  className="ml-auto p-1 rounded-lg text-parchment/70 hover:text-paper hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </>
            )}

            {isConfirmingDelete && (
              <div className="flex items-center gap-1.5 flex-wrap text-xs">
                <span className="text-rose-200 mr-1">Видалити повідомлення?</span>
                <button
                  type="button"
                  onClick={() => onDelete(msg.id)}
                  className="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-semibold cursor-pointer whitespace-nowrap"
                >
                  Видалити
                </button>
                <button
                  type="button"
                  onClick={onCancelDelete}
                  className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-paper cursor-pointer whitespace-nowrap"
                >
                  Скасувати
                </button>
              </div>
            )}

            {showMuteMenu && isAdmin && (
              <div className="flex items-center gap-1.5 flex-wrap text-xs">
                <span className="text-parchment mr-0.5">Мут для {msg.authorName}:</span>
                <button
                  type="button"
                  onClick={() => onMuteUser(msg.authorUid, msg.authorName, 15)}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 cursor-pointer whitespace-nowrap"
                >
                  15 хв
                </button>
                <button
                  type="button"
                  onClick={() => onMuteUser(msg.authorUid, msg.authorName, 60)}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 cursor-pointer whitespace-nowrap"
                >
                  1 год
                </button>
                <button
                  type="button"
                  onClick={() => onMuteUser(msg.authorUid, msg.authorName, 0)}
                  className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 cursor-pointer whitespace-nowrap"
                >
                  Назавжди
                </button>
                <button
                  type="button"
                  onClick={() => onToggleMuteMenu(msg.id)}
                  aria-label="Закрити меню муту"
                  className="p-1 rounded-lg text-parchment hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className={compact ? (isLast ? 'pb-2' : 'pb-0.5') : isLast ? 'pb-3 sm:pb-4' : nextIsGrouped ? 'pb-0.5' : 'pb-2'}>
      {showDateDivider && (
        <div
          className={`flex items-center gap-3 py-2.5 px-1 ${compact ? 'justify-center' : ''}`}
          aria-label={formatDateDivider(msg.createdAt)}
        >
          <div className={`flex-1 h-px ${compact ? 'hidden' : 'bg-white/10'}`} />
          <span className="text-xs font-medium text-parchment/75 tracking-wide">
            {formatDateDivider(msg.createdAt)}
          </span>
          <div className={`flex-1 h-px ${compact ? 'hidden' : 'bg-white/10'}`} />
        </div>
      )}
      {hasFramedCard ? (
        <div id={`chat-msg-${msg.id}`} className={outerFrameClass}>
          {messageRowBody}
        </div>
      ) : (
        messageRowBody
      )}
    </div>
  );
});

export function ChatMessageRow({
  ariaAttributes,
  index,
  style,
  messages,
  guestUserUid,
  guestUserFirebaseUid,
  guestUserDisplayName,
  isAdmin,
  isSignedIn,
  compact,
  confirmDeleteId,
  activeActionMenuId,
  activeReactionPickerId,
  activeMuteMenuId,
  editingMessageId,
  editingDraft,
  reportedMessageIds,
  pinnedMessageId,
  searchQuery,
  activeSearchMatchId,
  highlightedMessageId,
  onReply,
  onDelete,
  onCancelDelete,
  onJumpToMessage,
  onToggleReaction,
  onToggleActionMenu,
  onToggleReactionPicker,
  onStartEdit,
  onChangeEditDraft,
  onSaveEdit,
  onCancelEdit,
  onTogglePin,
  onToggleMuteMenu,
  onMuteUser,
  onReportMessage,
  onLongPress,
  onOpenAttachment,
  onPlaySongAttachment,
  activePlayingSongId,
  activePlayingSongUrl,
  isSongPlaying,
}: RowComponentProps<ChatMessageRowData>): ReactElement | null {
  const msg = messages[index];
  if (!msg) return null;
  return (
    <div {...ariaAttributes} style={style}>
      <ChatMessageItem
        msg={msg}
        prevMsg={index > 0 ? messages[index - 1] : undefined}
        nextMsg={index < messages.length - 1 ? messages[index + 1] : undefined}
        isFirst={index === 0}
        isLast={index === messages.length - 1}
        guestUserUid={guestUserUid}
        guestUserFirebaseUid={guestUserFirebaseUid}
        guestUserDisplayName={guestUserDisplayName}
        isAdmin={isAdmin}
        isSignedIn={isSignedIn}
        compact={compact}
        confirmDeleteId={confirmDeleteId}
        activeActionMenuId={activeActionMenuId}
        activeReactionPickerId={activeReactionPickerId}
        activeMuteMenuId={activeMuteMenuId}
        editingMessageId={editingMessageId}
        editingDraft={editingDraft}
        isReported={reportedMessageIds.has(msg.id)}
        isPinned={pinnedMessageId === msg.id}
        searchQuery={searchQuery}
        isSearchMatchActive={activeSearchMatchId === msg.id}
        isJumpHighlighted={highlightedMessageId === msg.id}
        onReply={onReply}
        onDelete={onDelete}
        onCancelDelete={onCancelDelete}
        onJumpToMessage={onJumpToMessage}
        onToggleReaction={onToggleReaction}
        onToggleActionMenu={onToggleActionMenu}
        onToggleReactionPicker={onToggleReactionPicker}
        onStartEdit={onStartEdit}
        onChangeEditDraft={onChangeEditDraft}
        onSaveEdit={onSaveEdit}
        onCancelEdit={onCancelEdit}
        onTogglePin={onTogglePin}
        onToggleMuteMenu={onToggleMuteMenu}
        onMuteUser={onMuteUser}
        onReportMessage={onReportMessage}
        onLongPress={onLongPress}
        onOpenAttachment={onOpenAttachment}
        onPlaySongAttachment={onPlaySongAttachment}
        activePlayingSongId={activePlayingSongId}
        activePlayingSongUrl={activePlayingSongUrl}
        isSongPlaying={isSongPlaying}
      />
    </div>
  );
}
