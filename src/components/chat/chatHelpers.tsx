import { useEffect, useState, type ReactNode } from 'react';
import {
  BookOpen,
  Coffee,
  Disc3,
  Feather,
  Heart,
  MessageSquare,
  Music,
  ShoppingBag,
  Sparkles,
  Star,
  User,
  Zap,
} from 'lucide-react';
import type { ChatSystemNewsKind, GlobalChatMessage } from '../../types.ts';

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
  const dayMonth = d.toLocaleDateString('uk-UA', {
    day: 'numeric',
    month: 'long',
  });
  if (key === todayKey) return `Сьогодні, ${dayMonth}`;
  if (key === yesterdayKey) return `Вчора, ${dayMonth}`;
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

export function SystemNewsIcon({
  kind,
  className = 'w-4 h-4 shrink-0',
}: {
  kind?: ChatSystemNewsKind;
  className?: string;
}) {
  if (kind === 'literary_news') {
    return <Zap className={className} />;
  }
  if (kind === 'new_poem') {
    return <Feather className={className} />;
  }
  if (kind === 'new_prose') {
    return <BookOpen className={className} />;
  }
  if (kind === 'new_blog') {
    return <Sparkles className={className} />;
  }
  if (kind === 'new_song') {
    return <Music className={className} />;
  }
  if (kind === 'new_song_collection') {
    return <Disc3 className={className} />;
  }
  if (kind === 'donation') {
    return <Coffee className={className} />;
  }
  if (kind === 'new_product') {
    return <ShoppingBag className={className} />;
  }
  if (kind === 'user_like') {
    return <Heart className={className} />;
  }
  if (kind === 'user_rating') {
    return <Star className={className} />;
  }
  if (kind === 'user_comment') {
    return <MessageSquare className={className} />;
  }
  return <Sparkles className={className} />;
}

export function getSystemNewsIconColorClass(
  kind?: ChatSystemNewsKind,
  surface: 'auto' | 'dark' = 'auto'
): string {
  if (kind === 'literary_news') {
    return surface === 'dark' ? 'text-red-400' : 'text-red-600 dark:text-red-400';
  }
  if (kind === 'donation') {
    return surface === 'dark' ? 'text-white' : 'text-ink dark:text-white';
  }
  if (kind === 'user_like') {
    return surface === 'dark'
      ? 'fill-rose-400 text-rose-400'
      : 'fill-rose-600 text-rose-600 dark:fill-rose-400 dark:text-rose-400';
  }
  if (kind === 'user_rating') {
    return 'fill-[#FACC15] text-[#EAB308]';
  }
  return surface === 'dark' ? 'text-parchment/80' : 'text-ink-muted dark:text-parchment/80';
}

export function getSystemNewsTextColorClass(
  kind?: ChatSystemNewsKind,
  interactive = false
): string {
  if (kind === 'literary_news') {
    return interactive
      ? 'text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 decoration-red-500/40'
      : 'text-red-600 dark:text-red-400';
  }
  if (kind === 'donation') {
    return interactive
      ? 'font-medium text-ink dark:text-white hover:text-pine-night dark:hover:text-white decoration-ink/35 dark:decoration-white/45'
      : 'font-medium text-ink dark:text-white';
  }
  if (kind === 'user_like') {
    return interactive
      ? 'text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 decoration-rose-500/40'
      : 'text-rose-600 dark:text-rose-400';
  }
  if (kind === 'user_rating') {
    return interactive
      ? 'text-amber-700 dark:text-[#FACC15] hover:text-amber-800 dark:hover:text-[#FDE047] decoration-amber-600/40 dark:decoration-[#FACC15]/40'
      : 'text-amber-700 dark:text-[#FACC15]';
  }
  return interactive
    ? 'text-ink-muted dark:text-parchment/75 hover:text-ink dark:hover:text-paper decoration-ink/30 dark:decoration-white/35'
    : 'text-ink-muted dark:text-parchment/75';
}

export function AttachmentBadgeIcon({ type }: { type: string }) {
  switch (type) {
    case 'poem':
      return <Feather className="w-4 h-4 text-emerald-400" />;
    case 'prose':
      return <BookOpen className="w-4 h-4 text-amber-400" />;
    case 'product':
      return <ShoppingBag className="w-4 h-4 text-rose-400" />;
    case 'blog':
      return <MessageSquare className="w-4 h-4 text-sky-400" />;
    case 'song':
      return <Music className="w-4 h-4 text-sky-300" />;
    case 'song_collection':
      return <Disc3 className="w-4 h-4 text-amber-300" />;
    default:
      return <Sparkles className="w-4 h-4 text-parchment" />;
  }
}

