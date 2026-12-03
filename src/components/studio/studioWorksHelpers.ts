import type { ChangeEvent } from 'react';
import type { ProseAccessMode, ProseWork } from '../../types.ts';
import type { BlogMediaPlacement } from '../../utils/blogMedia.ts';
import { countPagesForText, countProseWords } from '../../utils/prosePagination.ts';
import { preserveFormattedText } from '../../utils/textFormatting.ts';

export type WorksSubTab = 'list' | 'compose' | 'submissions' | 'settings';
export type WorkTypeFilter = 'all' | 'prose' | 'poem' | 'blog';

export interface UploadedProsePdfMeta {
  fileName: string;
  fileSize: number;
  storageKey: string;
}

export function getProseItemAccessMode(work: ProseWork): ProseAccessMode {
  if (work.accessMode === 'paid' || (Boolean(work.isPaid) && Number(work.priceUah || 0) > 0)) {
    return 'paid';
  }
  if (work.accessMode === 'authorized' || Boolean(work.requiresAuth)) {
    return 'authorized';
  }
  return 'public';
}

export function encodePlacement(p: BlogMediaPlacement): string {
  return p === 'start' || p === 'end' ? p : String(p);
}

export function decodePlacement(raw: string): BlogMediaPlacement {
  if (raw === 'start' || raw === 'end') return raw;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.round(n) : 'end';
}

export function importTextFileFromEvent(
  e: ChangeEvent<HTMLInputElement>,
  onLoaded: (content: string) => void,
  setFeedback: (msg: string | null) => void
): void {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const raw = typeof reader.result === 'string' ? reader.result : '';
    const text = preserveFormattedText(raw);
    if (!text.trim()) {
      setFeedback('Файл порожній або не містить тексту.');
      return;
    }
    onLoaded(text);
    const words = countProseWords(text);
    const pages = Math.max(1, countPagesForText(text));
    setFeedback(
      `Текст із «${file.name}» завантажено (${words.toLocaleString('uk-UA')} слів · ${pages} стор.).`
    );
  };
  reader.onerror = () => {
    setFeedback('Не вдалося прочитати текстовий файл.');
  };
  reader.readAsText(file, 'UTF-8');
  e.target.value = '';
}
