export const PROSE_BOOKMARKS_STORAGE_KEY = 'dankiv_prose_bookmarks_v1';
export const PROSE_HIGHLIGHTS_STORAGE_KEY = 'dankiv_prose_highlights_v1';

export interface ProseBookmark {
  id: string;
  workId: string;
  chapterId: string;
  chapterTitle: string;
  pageIndex: number;
  scrollRatio: number;
  excerpt: string;
  createdAt: string;
}

export interface ProseHighlight {
  id: string;
  workId: string;
  chapterId: string;
  chapterTitle: string;
  pageIndex: number;
  paragraphIndex: number;
  startOffset: number;
  endOffset: number;
  quoteText: string;
  createdAt: string;
}

export interface ProseTextSegment {
  text: string;
  highlight: ProseHighlight | null;
}

function getScopedStorageKey(baseKey: string, userKey?: string | null): string {
  const cleanUser = (userKey || '').trim();
  return cleanUser ? `${baseKey}:${cleanUser}` : baseKey;
}

function safeReadJson<T>(storageKey: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson<T>(storageKey: string, value: T): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    // Ignore private mode / quota errors
  }
}

function generateAnnotationId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function readProseBookmarks(userKey: string | null | undefined, workId: string): ProseBookmark[] {
  const key = getScopedStorageKey(PROSE_BOOKMARKS_STORAGE_KEY, userKey);
  const all = safeReadJson<Record<string, ProseBookmark[]>>(key, {});
  const list = all[workId];
  return Array.isArray(list) ? list : [];
}

export function saveProseBookmark(
  userKey: string | null | undefined,
  input: Omit<ProseBookmark, 'id' | 'createdAt'>
): ProseBookmark[] {
  const key = getScopedStorageKey(PROSE_BOOKMARKS_STORAGE_KEY, userKey);
  const all = safeReadJson<Record<string, ProseBookmark[]>>(key, {});
  const current = Array.isArray(all[input.workId]) ? all[input.workId] : [];
  const filtered = current.filter(
    (b) => !(b.chapterId === input.chapterId && b.pageIndex === input.pageIndex)
  );
  const nextEntry: ProseBookmark = {
    ...input,
    id: generateAnnotationId('bm'),
    createdAt: new Date().toISOString(),
  };
  const nextList = [nextEntry, ...filtered].slice(0, 30);
  safeWriteJson(key, { ...all, [input.workId]: nextList });
  return nextList;
}

export function removeProseBookmark(
  userKey: string | null | undefined,
  workId: string,
  bookmarkId: string
): ProseBookmark[] {
  const key = getScopedStorageKey(PROSE_BOOKMARKS_STORAGE_KEY, userKey);
  const all = safeReadJson<Record<string, ProseBookmark[]>>(key, {});
  const current = Array.isArray(all[workId]) ? all[workId] : [];
  const nextList = current.filter((b) => b.id !== bookmarkId);
  safeWriteJson(key, { ...all, [workId]: nextList });
  return nextList;
}

export function readProseHighlights(userKey: string | null | undefined, workId: string): ProseHighlight[] {
  const key = getScopedStorageKey(PROSE_HIGHLIGHTS_STORAGE_KEY, userKey);
  const all = safeReadJson<Record<string, ProseHighlight[]>>(key, {});
  const list = all[workId];
  return Array.isArray(list) ? list : [];
}

export function addProseHighlight(
  userKey: string | null | undefined,
  input: Omit<ProseHighlight, 'id' | 'createdAt'>,
  fullParagraphText?: string
): ProseHighlight[] {
  const key = getScopedStorageKey(PROSE_HIGHLIGHTS_STORAGE_KEY, userKey);
  const all = safeReadJson<Record<string, ProseHighlight[]>>(key, {});
  const current = Array.isArray(all[input.workId]) ? all[input.workId] : [];

  let nextStart = Math.max(0, Math.min(input.startOffset, input.endOffset));
  let nextEnd = Math.max(nextStart, Math.max(input.startOffset, input.endOffset));
  if (nextEnd - nextStart <= 0) return current;

  const sameParagraph = current.filter(
    (h) =>
      h.chapterId === input.chapterId &&
      h.pageIndex === input.pageIndex &&
      h.paragraphIndex === input.paragraphIndex
  );
  const others = current.filter(
    (h) =>
      !(
        h.chapterId === input.chapterId &&
        h.pageIndex === input.pageIndex &&
        h.paragraphIndex === input.paragraphIndex
      )
  );

  const nonOverlappingSamePara: ProseHighlight[] = [];
  for (const h of sameParagraph) {
    if (h.endOffset >= nextStart && h.startOffset <= nextEnd) {
      nextStart = Math.min(nextStart, h.startOffset);
      nextEnd = Math.max(nextEnd, h.endOffset);
    } else {
      nonOverlappingSamePara.push(h);
    }
  }

  const mergedQuoteText = fullParagraphText
    ? fullParagraphText.slice(nextStart, nextEnd)
    : input.quoteText;

  const created: ProseHighlight = {
    ...input,
    startOffset: nextStart,
    endOffset: nextEnd,
    quoteText: mergedQuoteText,
    id: generateAnnotationId('hl'),
    createdAt: new Date().toISOString(),
  };

  const nextList = [created, ...nonOverlappingSamePara, ...others].slice(0, 120);
  safeWriteJson(key, { ...all, [input.workId]: nextList });
  return nextList;
}

export function removeProseHighlight(
  userKey: string | null | undefined,
  workId: string,
  highlightId: string
): ProseHighlight[] {
  const key = getScopedStorageKey(PROSE_HIGHLIGHTS_STORAGE_KEY, userKey);
  const all = safeReadJson<Record<string, ProseHighlight[]>>(key, {});
  const current = Array.isArray(all[workId]) ? all[workId] : [];
  const nextList = current.filter((h) => h.id !== highlightId);
  safeWriteJson(key, { ...all, [workId]: nextList });
  return nextList;
}

export function splitParagraphWithHighlights(
  paragraph: string,
  highlights: ProseHighlight[]
): ProseTextSegment[] {
  if (!paragraph || highlights.length === 0) {
    return [{ text: paragraph, highlight: null }];
  }

  const sorted = [...highlights]
    .filter((h) => h.endOffset > h.startOffset && h.startOffset < paragraph.length)
    .sort((a, b) => a.startOffset - b.startOffset);

  if (sorted.length === 0) {
    return [{ text: paragraph, highlight: null }];
  }

  const segments: ProseTextSegment[] = [];
  let cursor = 0;

  for (const h of sorted) {
    const start = Math.max(cursor, Math.max(0, h.startOffset));
    const end = Math.min(paragraph.length, h.endOffset);
    if (end <= start) continue;
    if (start > cursor) {
      segments.push({ text: paragraph.slice(cursor, start), highlight: null });
    }
    segments.push({ text: paragraph.slice(start, end), highlight: h });
    cursor = end;
  }

  if (cursor < paragraph.length) {
    segments.push({ text: paragraph.slice(cursor), highlight: null });
  }

  return segments.length > 0 ? segments : [{ text: paragraph, highlight: null }];
}

export function getParagraphSelectionOffsets(
  paragraphElement: HTMLElement,
  range: Range
): { startOffset: number; endOffset: number; text: string } | null {
  if (!paragraphElement.contains(range.commonAncestorContainer)) {
    return null;
  }

  const preRange = document.createRange();
  preRange.selectNodeContents(paragraphElement);
  preRange.setEnd(range.startContainer, range.startOffset);
  const startOffset = preRange.toString().length;

  const selectedText = range.toString();
  if (!selectedText.trim()) return null;

  const endOffset = startOffset + selectedText.length;
  if (endOffset <= startOffset) return null;

  return {
    startOffset,
    endOffset,
    text: selectedText,
  };
}
