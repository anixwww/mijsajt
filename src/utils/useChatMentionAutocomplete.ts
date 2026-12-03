import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatMentionUser, GlobalChatMessage } from '../types.ts';

const MENTION_TRIGGER_RE = /(?:^|[\s(\["«])@([^\n@]{0,32})$/;
const PRELOAD_TTL_MS = 45_000;

export function extractMentionQuery(text: string, cursorPos?: number | null): string | null {
  const safeCursor =
    typeof cursorPos === 'number' && Number.isFinite(cursorPos) && cursorPos >= 0
      ? Math.min(cursorPos, text.length)
      : text.length;
  const beforeCursor = text.slice(0, safeCursor);
  const match = beforeCursor.match(MENTION_TRIGGER_RE);
  if (!match) return null;
  return match[1];
}

export function applyMentionToDraft(
  displayName: string,
  draft: string,
  cursorPos?: number | null
): { nextDraft: string; nextCursor: number } {
  const safeCursor =
    typeof cursorPos === 'number' && Number.isFinite(cursorPos) && cursorPos >= 0
      ? Math.min(cursorPos, draft.length)
      : draft.length;
  const beforeCursor = draft.slice(0, safeCursor);
  const afterCursor = draft.slice(safeCursor);
  const match = beforeCursor.match(MENTION_TRIGGER_RE);
  const cleanName = displayName.replace(/\s+/g, ' ').trim();

  if (!match) {
    const inserted = `@${cleanName} `;
    const nextDraft = `${beforeCursor}${inserted}${afterCursor}`.slice(0, 600);
    return {
      nextDraft,
      nextCursor: Math.min(nextDraft.length, beforeCursor.length + inserted.length),
    };
  }

  const typedQuery = match[1];
  const atIndex = beforeCursor.length - typedQuery.length - 1;
  const prefix = beforeCursor.slice(0, Math.max(0, atIndex));
  const cleanAfter = afterCursor.startsWith(' ') ? afterCursor.slice(1) : afterCursor;
  const inserted = `@${cleanName} `;
  const nextDraft = `${prefix}${inserted}${cleanAfter}`.slice(0, 600);
  return {
    nextDraft,
    nextCursor: Math.min(nextDraft.length, prefix.length + inserted.length),
  };
}

function getMatchTier(displayName: string, qLower: string): number {
  if (!qLower) return 0;
  const lower = displayName.toLowerCase();
  if (lower.startsWith(qLower)) return 0;
  if (lower.split(/\s+/).some((word) => word.startsWith(qLower))) return 1;
  if (lower.includes(qLower)) return 2;
  return -1;
}

export function useChatMentionAutocomplete(options: {
  enabled: boolean;
  draft: string;
  cursorPos?: number | null;
  messages: GlobalChatMessage[];
  currentUserUid?: string;
  currentUserFirebaseUid?: string;
  resolveToken: () => Promise<string | null>;
  limit?: number;
}) {
  const {
    enabled,
    draft,
    cursorPos,
    messages,
    currentUserUid,
    currentUserFirebaseUid,
    resolveToken,
    limit = 8,
  } = options;

  const mentionQuery = useMemo(
    () => (enabled ? extractMentionQuery(draft, cursorPos) : null),
    [enabled, draft, cursorPos]
  );

  const [preloadedUsers, setPreloadedUsers] = useState<ChatMentionUser[]>([]);
  const [searchedUsers, setSearchedUsers] = useState<ChatMentionUser[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);

  const resolveTokenRef = useRef(resolveToken);
  resolveTokenRef.current = resolveToken;
  const lastPreloadMsRef = useRef(0);
  const queryCacheRef = useRef<Map<string, { ts: number; users: ChatMentionUser[] }>>(new Map());

  // Preload initial directory of active users when chat composer is active
  useEffect(() => {
    if (!enabled) return;
    const now = Date.now();
    if (now - lastPreloadMsRef.current < PRELOAD_TTL_MS && preloadedUsers.length > 0) {
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

    void (async () => {
      try {
        const token = await resolveTokenRef.current();
        if (!token || cancelled) return;
        const res = await fetch('/api/chat/users?limit=25', {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json().catch(() => ({}))) as { users?: ChatMentionUser[] };
        if (!cancelled && Array.isArray(data.users)) {
          lastPreloadMsRef.current = Date.now();
          setPreloadedUsers(data.users);
          queryCacheRef.current.set('', { ts: Date.now(), users: data.users });
        }
      } catch {
        // Ignore abort / network errors; local message participants remain available
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [enabled, preloadedUsers.length]);

  // Query backend database whenever user types after "@"
  useEffect(() => {
    if (!enabled || mentionQuery === null) {
      setSearchedUsers([]);
      return;
    }

    const normalizedQ = mentionQuery.trim().toLowerCase();
    const cached = queryCacheRef.current.get(normalizedQ);
    if (cached && Date.now() - cached.ts < PRELOAD_TTL_MS) {
      setSearchedUsers(cached.users);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const delayMs = normalizedQ.length === 0 ? 0 : 110;

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const token = await resolveTokenRef.current();
          if (!token || cancelled) return;
          const res = await fetch(
            `/api/chat/users?q=${encodeURIComponent(normalizedQ)}&limit=12`,
            {
              headers: { Authorization: `Bearer ${token}` },
              signal: controller.signal,
            }
          );
          if (!res.ok || cancelled) return;
          const data = (await res.json().catch(() => ({}))) as { users?: ChatMentionUser[] };
          if (!cancelled && Array.isArray(data.users)) {
            queryCacheRef.current.set(normalizedQ, { ts: Date.now(), users: data.users });
            setSearchedUsers(data.users);
          }
        } catch {
          // Ignore abort / network failures
        }
      })();
    }, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, mentionQuery]);

  const suggestions = useMemo(() => {
    if (!enabled || mentionQuery === null) return [] as ChatMentionUser[];
    const qLower = mentionQuery.trim().toLowerCase();

    const recentSpeakerOrder = new Map<string, number>();
    const recentParticipants: ChatMentionUser[] = [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (!m?.authorUid || !m.authorName) continue;
      if (m.isSystem || m.authorUid === 'system_news') continue;
      const cleanName = m.authorName.replace(/\s+/g, ' ').trim();
      if (!cleanName) continue;
      const nameKey = cleanName.toLowerCase();
      if (!recentSpeakerOrder.has(nameKey)) {
        recentSpeakerOrder.set(nameKey, messages.length - 1 - i);
      }
      recentParticipants.push({
        uid: m.authorUid,
        displayName: cleanName,
        ...(m.authorPhotoUrl ? { photoUrl: m.authorPhotoUrl } : {}),
        ...(m.isAdmin ? { isAdmin: true } : {}),
        ...(m.authorBadges ? { badges: m.authorBadges } : {}),
      });
    }

    const combined = [...searchedUsers, ...preloadedUsers, ...recentParticipants];
    const seenNames = new Set<string>();
    const seenUids = new Set<string>();
    const matched: Array<{ user: ChatMentionUser; tier: number; recency: number }> = [];

    for (const candidate of combined) {
      if (!candidate.uid || !candidate.displayName) continue;
      if (candidate.uid === 'system_news') continue;
      if (
        (currentUserUid && candidate.uid === currentUserUid) ||
        (currentUserFirebaseUid && candidate.uid === currentUserFirebaseUid)
      ) {
        continue;
      }

      const cleanName = candidate.displayName.replace(/\s+/g, ' ').trim();
      if (!cleanName) continue;
      const nameKey = cleanName.toLowerCase();
      if (seenNames.has(nameKey) || seenUids.has(candidate.uid)) continue;

      const tier = getMatchTier(cleanName, qLower);
      if (tier < 0) continue;

      seenNames.add(nameKey);
      seenUids.add(candidate.uid);
      matched.push({
        user: {
          ...candidate,
          displayName: cleanName,
        },
        tier,
        recency: recentSpeakerOrder.get(nameKey) ?? Number.MAX_SAFE_INTEGER,
      });
    }

    matched.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.recency !== b.recency) return a.recency - b.recency;
      return a.user.displayName.localeCompare(b.user.displayName, 'uk-UA');
    });

    return matched.slice(0, limit).map((item) => item.user);
  }, [
    currentUserFirebaseUid,
    currentUserUid,
    enabled,
    limit,
    mentionQuery,
    messages,
    preloadedUsers,
    searchedUsers,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [mentionQuery, suggestions.length]);

  return {
    mentionQuery,
    suggestions,
    activeIndex,
    setActiveIndex,
  };
}
