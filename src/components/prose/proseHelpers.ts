import type { ProseAccessMode, ProseChapter, ProseWork } from '../../types.ts';
import { countProseWords } from '../../utils/prosePagination.ts';

export type ProseSourceTab = 'author' | 'community' | 'weekly';
export type ProseFilter = 'all' | 'free' | 'authorized' | 'paid' | 'unlocked';
export type ProseSort = 'newest' | 'rating';
export type PaywallView = 'offer' | 'checkout';

export interface ProseLightboxState {
  urls: string[];
  index: number;
  alt: string;
}

const UKRAINIAN_MONTHS: Record<string, number> = {
  січня: 0,
  січень: 0,
  лютого: 1,
  лютий: 1,
  березня: 2,
  березень: 2,
  квітня: 3,
  квітень: 3,
  травня: 4,
  травень: 4,
  червня: 5,
  червень: 5,
  липня: 6,
  липень: 6,
  серпня: 7,
  серпень: 7,
  вересня: 8,
  вересень: 8,
  жовтня: 9,
  жовтень: 9,
  листопада: 10,
  листопад: 10,
  грудня: 11,
  грудень: 11,
};

export function parseUkrainianDateMs(rawDate?: string): number {
  if (!rawDate) return 0;
  const normalized = rawDate
    .trim()
    .toLowerCase()
    .replace(/\s*р\.?$/i, '');

  const isoMatch = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    return new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3])).getTime();
  }

  const dotMatch = normalized.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (dotMatch) {
    return new Date(Number(dotMatch[3]), Number(dotMatch[2]) - 1, Number(dotMatch[1])).getTime();
  }

  const textMatch = normalized.match(/^(\d{1,2})\s+([а-яіїєґ']+)\s+(\d{4})$/u);
  if (textMatch) {
    const day = Number(textMatch[1]);
    const month = UKRAINIAN_MONTHS[textMatch[2]];
    const year = Number(textMatch[3]);
    if (month !== undefined && Number.isFinite(day) && Number.isFinite(year)) {
      return new Date(year, month, day).getTime();
    }
  }

  const parsed = Date.parse(rawDate);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function getWorkTotalWords(
  work: ProseWork,
  loadedText?: string,
  chaptersOverride?: ProseChapter[]
): number {
  if (typeof work.totalWords === 'number' && work.totalWords > 0) {
    return work.totalWords;
  }
  const baseWords = countProseWords(work.content || loadedText || '');
  const chapters = chaptersOverride ?? work.chapters ?? [];
  const chaptersWords = chapters.reduce((sum, ch) => sum + countProseWords(ch.content), 0);
  return baseWords + chaptersWords;
}

export function formatUkrainianWords(count: number): string {
  const abs = Math.abs(Math.floor(count));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  let unit = 'слів';
  if (mod100 < 11 || mod100 > 14) {
    if (mod10 === 1) unit = 'слово';
    else if (mod10 >= 2 && mod10 <= 4) unit = 'слова';
  }
  return `${abs.toLocaleString('uk-UA')} ${unit}`;
}

export function getWorkAccessMode(work: ProseWork): ProseAccessMode {
  if (work.accessMode === 'paid' || (Boolean(work.isPaid) && Number(work.priceUah || 0) > 0)) {
    return 'paid';
  }
  if (work.accessMode === 'authorized' || Boolean(work.requiresAuth)) {
    return 'authorized';
  }
  return 'public';
}

export function isWorkPaid(work: ProseWork): boolean {
  return getWorkAccessMode(work) === 'paid';
}

export function isWorkAuthorizedOnly(work: ProseWork): boolean {
  return getWorkAccessMode(work) === 'authorized';
}
