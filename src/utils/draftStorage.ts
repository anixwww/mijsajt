export const STUDIO_COMPOSE_DRAFT_KEY = 'dankiv_studio_compose_draft_v1';
export const STUDIO_STORE_NEW_DRAFT_KEY = 'dankiv_studio_store_new_draft_v1';
export const STUDIO_PROSE_CHAPTER_DRAFT_KEY = 'dankiv_studio_chapter_draft_v1';

export function getPoemSubmissionDraftKey(uid?: string | null): string {
  return `dankiv_poem_submission_draft_v1:${uid || 'anon'}`;
}

export function getProseSubmissionDraftKey(uid?: string | null): string {
  return `dankiv_prose_submission_draft_v1:${uid || 'anon'}`;
}

export function getGuestWorkEditDraftKey(kind: 'poem' | 'prose', id: string): string {
  return `dankiv_guest_work_edit_draft_v1:${kind}:${id}`;
}

export function loadDraft<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}

export function saveDraft<T>(key: string, data: T): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Ignore storage quota or private mode failures
  }
}

export function clearDraft(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage failures
  }
}
