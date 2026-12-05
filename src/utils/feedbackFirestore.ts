import type { FeedbackRecord } from '../types.ts';

export function mergeSiteFeedbackLists(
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
    const authorNorm = (item.guestUid || item.firebaseUid || item.displayName || '').trim().toLowerCase();
    const createdMs = Date.parse(item.createdAt) || 0;
    const existingIdx = deduped.findIndex((existing) => {
      const exMsg = existing.message.trim().toLowerCase();
      const exAuthor = (existing.guestUid || existing.firebaseUid || existing.displayName || '').trim().toLowerCase();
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

export async function subscribeUserSiteFeedback(_options: {
  firebaseUid: string;
  onItems: (items: FeedbackRecord[]) => void;
  onError?: (error: unknown) => void;
}): Promise<() => void> {
  return () => {};
}

export async function subscribeAdminSiteFeedback(_options: {
  limitCount?: number;
  onItems: (items: FeedbackRecord[]) => void;
  onError?: (error: unknown) => void;
}): Promise<() => void> {
  return () => {};
}

export async function markSiteFeedbackReadByUserInFirestore(_feedbackId: string): Promise<boolean> {
  return true;
}
