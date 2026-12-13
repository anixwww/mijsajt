import type { FeedbackRecord } from '../types.ts';
import { getFirebaseAuth, getFirestoreDb } from '../firebase.ts';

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

function toFeedbackIso(value: unknown, fallback?: string): string {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return fallback || new Date().toISOString();
    }
  }
  return fallback || new Date().toISOString();
}

function fsDocToFeedbackRecord(docId: string, data: Record<string, unknown>): FeedbackRecord | null {
  const id = typeof data.id === 'string' && data.id.trim() ? data.id.trim() : docId;
  const displayName = typeof data.displayName === 'string' ? data.displayName.trim() : '';
  const message = typeof data.message === 'string' ? data.message : '';
  if (!id || !displayName || !message) return null;

  const createdAt = toFeedbackIso(data.createdAt);
  const updatedAt = toFeedbackIso(data.updatedAt, createdAt);

  return {
    id,
    ...(typeof data.authorUid === 'string' && data.authorUid.trim()
      ? { firebaseUid: data.authorUid.trim() }
      : {}),
    ...(typeof data.guestUid === 'string' && data.guestUid.trim()
      ? { guestUid: data.guestUid.trim() }
      : {}),
    ...(typeof data.clientId === 'string' && data.clientId.trim()
      ? { clientId: data.clientId.trim() }
      : {}),
    displayName,
    ...(typeof data.authorPhotoUrl === 'string' && data.authorPhotoUrl.trim()
      ? { authorPhotoUrl: data.authorPhotoUrl.trim() }
      : {}),
    ...(typeof data.contact === 'string' && data.contact.trim()
      ? { contact: data.contact.trim() }
      : {}),
    message,
    createdAt,
    updatedAt,
    readByAdmin: data.readByAdmin === true,
    readByUser: data.readByUser !== false,
    ...(typeof data.adminReply === 'string' && data.adminReply.trim()
      ? { adminReply: data.adminReply.trim() }
      : {}),
    ...(typeof data.adminReplyAt === 'string' && data.adminReplyAt.trim()
      ? { adminReplyAt: data.adminReplyAt.trim() }
      : {}),
    ...(typeof data.adminReplyAuthorName === 'string' && data.adminReplyAuthorName.trim()
      ? { adminReplyAuthorName: data.adminReplyAuthorName.trim() }
      : {}),
  };
}

export async function subscribeUserSiteFeedback(options: {
  firebaseUid: string;
  onItems: (items: FeedbackRecord[]) => void;
  onError?: (error: unknown) => void;
}): Promise<() => void> {
  const uid = options.firebaseUid.trim();
  if (!uid) return () => {};

  let unsub: () => void = () => {};
  let disposed = false;

  try {
    const [db, auth, { collection, limit, onSnapshot, query, where }] = await Promise.all([
      getFirestoreDb(),
      getFirebaseAuth(),
      import('firebase/firestore'),
    ]);
    const currentUser = auth.currentUser;
    if (
      disposed ||
      !currentUser ||
      !currentUser.emailVerified ||
      currentUser.uid !== uid
    ) {
      return () => {};
    }

    const q = query(collection(db, 'siteFeedback'), where('authorUid', '==', uid), limit(100));
    unsub = onSnapshot(
      q,
      (snap) => {
        if (disposed) return;
        const items: FeedbackRecord[] = [];
        for (const docSnap of snap.docs) {
          const parsed = fsDocToFeedbackRecord(
            docSnap.id,
            docSnap.data() as Record<string, unknown>
          );
          if (parsed) items.push(parsed);
        }
        items.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
        options.onItems(items);
      },
      (err) => {
        options.onError?.(err);
      }
    );
  } catch (err) {
    options.onError?.(err);
    return () => {};
  }

  return () => {
    disposed = true;
    unsub();
  };
}

export async function subscribeAdminSiteFeedback(options: {
  limitCount?: number;
  onItems: (items: FeedbackRecord[]) => void;
  onError?: (error: unknown) => void;
}): Promise<() => void> {
  const limitCount = Math.max(10, Math.min(300, options.limitCount ?? 200));
  let unsub: () => void = () => {};
  let disposed = false;

  try {
    const [db, auth, { collection, limit, onSnapshot, orderBy, query }] = await Promise.all([
      getFirestoreDb(),
      getFirebaseAuth(),
      import('firebase/firestore'),
    ]);
    const currentUser = auth.currentUser;
    if (disposed || !currentUser || !currentUser.emailVerified) {
      return () => {};
    }

    const q = query(
      collection(db, 'siteFeedback'),
      orderBy('createdAt', 'desc'),
      limit(limitCount)
    );
    unsub = onSnapshot(
      q,
      (snap) => {
        if (disposed) return;
        const items: FeedbackRecord[] = [];
        for (const docSnap of snap.docs) {
          const parsed = fsDocToFeedbackRecord(
            docSnap.id,
            docSnap.data() as Record<string, unknown>
          );
          if (parsed) items.push(parsed);
        }
        options.onItems(items);
      },
      (err) => {
        options.onError?.(err);
      }
    );
  } catch (err) {
    options.onError?.(err);
    return () => {};
  }

  return () => {
    disposed = true;
    unsub();
  };
}

export async function markSiteFeedbackReadByUserInFirestore(feedbackId: string): Promise<boolean> {
  const cleanId = feedbackId.trim();
  if (!cleanId || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) return false;

  try {
    const [db, auth, { doc, serverTimestamp, updateDoc }] = await Promise.all([
      getFirestoreDb(),
      getFirebaseAuth(),
      import('firebase/firestore'),
    ]);
    const currentUser = auth.currentUser;
    if (!currentUser || !currentUser.emailVerified) return false;

    await updateDoc(doc(db, 'siteFeedback', cleanId), {
      readByUser: true,
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch {
    return false;
  }
}
