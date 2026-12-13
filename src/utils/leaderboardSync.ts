import type { UserLeaderboardResponse } from '../types.ts';
import { fetchJsonWithRetry } from './safeFetchJson.ts';

export const LEADERBOARD_DATA_EVENT = 'dankiv:leaderboard-data';
const LEADERBOARD_CACHE_TTL_MS = 20_000;

interface LeaderboardCacheEntry {
  key: string;
  fetchedAt: number;
  data: UserLeaderboardResponse;
}

let cachedEntry: LeaderboardCacheEntry | null = null;
const inFlightByKey = new Map<string, Promise<UserLeaderboardResponse | null>>();

function buildCacheKey(token?: string | null): string {
  if (!token) return 'anon';
  return `auth:${token.slice(-16)}`;
}

export async function fetchLeaderboardShared(options?: {
  token?: string | null;
  force?: boolean;
  retries?: number;
}): Promise<UserLeaderboardResponse | null> {
  const token = options?.token || null;
  const force = Boolean(options?.force);
  const retries = typeof options?.retries === 'number' ? options.retries : 1;
  const key = buildCacheKey(token);
  const now = Date.now();

  if (
    !force &&
    cachedEntry &&
    cachedEntry.key === key &&
    now - cachedEntry.fetchedAt < LEADERBOARD_CACHE_TTL_MS
  ) {
    return cachedEntry.data;
  }

  const existing = inFlightByKey.get(key);
  if (existing && !force) {
    return existing;
  }

  const task = (async (): Promise<UserLeaderboardResponse | null> => {
    try {
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const result = await fetchJsonWithRetry<UserLeaderboardResponse>('/api/leaderboard', {
        headers,
        credentials: token ? 'include' : 'omit',
        cache: 'no-store',
        retries,
      });
      if (result.ok && result.data) {
        cachedEntry = {
          key,
          fetchedAt: Date.now(),
          data: result.data,
        };
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent<UserLeaderboardResponse>(LEADERBOARD_DATA_EVENT, {
              detail: result.data,
            })
          );
        }
        return result.data;
      }
      return cachedEntry?.key === key ? cachedEntry.data : null;
    } catch {
      return cachedEntry?.key === key ? cachedEntry.data : null;
    } finally {
      inFlightByKey.delete(key);
    }
  })();

  inFlightByKey.set(key, task);
  return task;
}
