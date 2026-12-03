import { useEffect, useState, type ReactNode } from 'react';
import {
  BookOpen,
  FileText,
  Heart,
  MessageSquare,
  Music,
  ShoppingBag,
  Sparkles,
  Star,
  User,
} from 'lucide-react';
import type { ChatAttachmentType, ChatSystemNewsKind, GlobalChatMessage } from '../../types.ts';

export const EDIT_WINDOW_MS = 5 * 60 * 1000;
export const GROUP_WINDOW_MS = 5 * 60 * 1000;
export const SLOW_MODE_OPTIONS = [0, 10, 30, 60] as const;

export function ChatAvatar({
  photoUrl,
  displayName,
}: {
  photoUrl?: string;
  displayName?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [photoUrl]);

  if (photoUrl && !failed) {
    return (
      <img
        src={photoUrl}
        alt=""
        width={36}
        height={36}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="w-full h-full object-cover"
      />
    );
  }

  const initial = displayName?.trim().charAt(0).toUpperCase();
  if (initial) {
    return (
      <span className="text-xs font-semibold text-silver select-none" aria-hidden="true">
        {initial}
      </span>
    );
  }

  return <User className="w-4 h-4 text-parchment/80" />;
}

export function getDateKey(isoStr: string): string {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatDateDivider(isoStr: string): string {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const todayKey = getDateKey(now.toISOString());
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayKey = getDateKey(yesterday.toISOString());
  const key = getDateKey(isoStr);
  if (key === todayKey) return 'Сьогодні';
  if (key === yesterdayKey) return 'Вчора';
  return d.toLocaleDateString('uk-UA', {
    day: 'numeric',
    month: 'long',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

export function formatMessageTime(isoStr: string): string {
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('uk-UA', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function isFramedAuthorMessage(msg: GlobalChatMessage): boolean {
  if (msg.isAdmin || msg.isSystem) return false;
  const donorRank = msg.authorBadges?.donorRank;
  const isTop3Donor = donorRank === 1 || donorRank === 2 || donorRank === 3;
  const isTop1Activity = msg.authorBadges?.activityRank === 1;
  return isTop3Donor || isTop1Activity;
}

export function canGroupMessages(prev: GlobalChatMessage | undefined, curr: GlobalChatMessage): boolean {
  if (!prev) return false;
  if (prev.isSystem || curr.isSystem) return false;
  if (prev.authorUid === 'system_news' || curr.authorUid === 'system_news') return false;
  if (prev.authorUid !== curr.authorUid) return false;
  if (getDateKey(prev.createdAt) !== getDateKey(curr.createdAt)) return false;
  if (curr.replyTo) return false;
  if (isFramedAuthorMessage(prev) || isFramedAuthorMessage(curr)) return false;
  const prevMs = Date.parse(prev.createdAt);
  const currMs = Date.parse(curr.createdAt);
  if (!Number.isFinite(prevMs) || !Number.isFinite(currMs)) return false;
  return currMs - prevMs >= 0 && currMs - prevMs <= GROUP_WINDOW_MS;
}

export function renderHighlightedText(
  text: string,
  searchQuery: string,
  currentUserDisplayName?: string
): ReactNode {
  const trimmedSearch = searchQuery.trim();
  const lowerCurrent = currentUserDisplayName?.trim().toLowerCase() || '';
  const mentionPattern = /(@[A-Za-zА-Яа-яІіЇїЄєҐґ0-9_.-]+(?:\s+[A-Za-zА-Яа-яІіЇїЄєҐґ0-9_.-]+)?)/g;

  const renderSearchMarks = (segment: string, keyPrefix: string): ReactNode => {
    if (!trimmedSearch) return segment;
    const lowerSeg = segment.toLowerCase();
    const lowerQ = trimmedSearch.toLowerCase();
    if (!lowerSeg.includes(lowerQ)) return segment;
    const nodes: ReactNode[] = [];
    let cursor = 0;
    let idx = lowerSeg.indexOf(lowerQ, cursor);
    let partIdx = 0;
    while (idx !== -1) {
      if (idx > cursor) {
        nodes.push(segment.slice(cursor, idx));
      }
      nodes.push(
        <mark
          key={`${keyPrefix}-m-${partIdx++}`}
          className="bg-amber-400/25 text-paper rounded-sm px-0.5"
        >
          {segment.slice(idx, idx + trimmedSearch.length)}
        </mark>
      );
      cursor = idx + trimmedSearch.length;
      idx = lowerSeg.indexOf(lowerQ, cursor);
    }
    if (cursor < segment.length) {
      nodes.push(segment.slice(cursor));
    }
    return nodes;
  };

  const parts = text.split(mentionPattern);
  return parts.map((part, idx) => {
    if (part.startsWith('@') && part.length > 1) {
      const mentionBody = part.slice(1).toLowerCase();
      const mentionsSelf =
        Boolean(lowerCurrent) &&
        (mentionBody === lowerCurrent ||
          mentionBody.startsWith(`${lowerCurrent} `) ||
          lowerCurrent.startsWith(mentionBody));
      return (
        <span
          key={`p-${idx}`}
          className={
            mentionsSelf
              ? 'bg-amber-400/15 text-amber-200 font-semibold px-1 py-0.5 rounded'
              : 'text-paper font-medium underline decoration-white/25 underline-offset-2'
          }
        >
          {renderSearchMarks(part, `p-${idx}`)}
        </span>
      );
    }
    return <span key={`p-${idx}`}>{renderSearchMarks(part, `p-${idx}`)}</span>;
  });
}

export function AttachmentBadgeIcon({ type }: { type: ChatAttachmentType }) {
  if (type === 'poem') return <BookOpen className="w-4 h-4 shrink-0 text-amber-500 dark:text-amber-300" />;
  if (type === 'prose') return <FileText className="w-4 h-4 shrink-0 text-sky-600 dark:text-sky-300" />;
  if (type === 'product') return <ShoppingBag className="w-4 h-4 shrink-0 text-violet-600 dark:text-violet-300" />;
  return <Sparkles className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-300" />;
}

export function getAttachmentTypeLabel(type: ChatAttachmentType): string {
  if (type === 'poem') return 'Вірш';
  if (type === 'prose') return 'Проза';
  if (type === 'product') return 'Крамниця';
  return 'Допис';
}

export function SystemNewsIcon({
  kind,
  className = 'w-4 h-4 shrink-0',
}: {
  kind?: ChatSystemNewsKind;
  className?: string;
}) {
  if (kind === 'new_poem') {
    return <BookOpen className={`${className} text-amber-600 dark:text-amber-300`} />;
  }
  if (kind === 'new_prose') {
    return <FileText className={`${className} text-sky-600 dark:text-sky-300`} />;
  }
  if (kind === 'new_blog') {
    return <Sparkles className={`${className} text-emerald-600 dark:text-emerald-300`} />;
  }
  if (kind === 'new_song') {
    return <Music className={`${className} text-amber-600 dark:text-amber-300`} />;
  }
  if (kind === 'donation') {
    return <Heart className={`${className} text-rose-500 dark:text-rose-300 fill-current`} />;
  }
  if (kind === 'new_product') {
    return <ShoppingBag className={`${className} text-violet-500 dark:text-violet-300`} />;
  }
  if (kind === 'user_like') {
    return <Heart className={`${className} text-rose-500 dark:text-rose-300`} />;
  }
  if (kind === 'user_rating') {
    return <Star className={`${className} text-amber-500 dark:text-amber-300`} />;
  }
  if (kind === 'user_comment') {
    return <MessageSquare className={`${className} text-sky-500 dark:text-sky-300`} />;
  }
  return <Sparkles className={`${className} text-amber-500 dark:text-amber-300`} />;
}

