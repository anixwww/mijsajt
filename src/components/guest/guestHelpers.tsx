import type {
  PoemImagePalette,
  PoemSubmission,
  ProseSubmission,
  ProseWork,
  PurchasedAccess,
} from '../../types.ts';

export type CabinetTab = 'purchased' | 'works' | 'likes';

export interface UnlockedPaidProseEntry {
  proseId: string;
  title: string;
  authorName?: string;
  genre?: string;
  slogan?: string;
  pages?: number;
  orderCode: string;
  hasPdf: boolean;
  pdfFileName?: string;
  pdfFileSize?: number;
  work?: ProseWork;
}

export interface CabinetPurchaseEntry {
  key: string;
  access: PurchasedAccess;
  proseEntry?: UnlockedPaidProseEntry;
}

export function getPurchaseTypeLabel(type: PurchasedAccess['type']): string {
  switch (type) {
    case 'ebook':
      return 'Електронна книга';
    case 'paper_book':
      return 'Паперова книга';
    case 'poem_frame':
      return 'Скляна антирамка';
    case 'painting':
      return 'Оригінальна картина';
    case 'wip_gdoc':
      return 'Google Документ';
    case 'prose_access':
      return 'Платна проза';
  }
}

export function formatPurchaseDateLabel(iso?: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  try {
    return new Intl.DateTimeFormat('uk-UA', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(new Date(ts));
  } catch {
    return null;
  }
}

export interface UserWorkEditDraft {
  kind: 'poem' | 'prose';
  id: string;
  title: string;
  content: string;
  imageUrl?: string;
  imagePalette?: PoemImagePalette | null;
  moodboardUrls?: string[];
}

export type UserWorkEntry =
  | { kind: 'poem'; sortTs: number; item: PoemSubmission }
  | { kind: 'prose'; sortTs: number; item: ProseSubmission };

export const BRIDGE_SUCCESS_TYPE = 'dankiv-google-auth-bridge-success';
export const BRIDGE_ERROR_TYPE = 'dankiv-google-auth-bridge-error';

export function GoogleLogoIcon() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export function maskEmailForHint(email: string): string {
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 1) return trimmed;
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}
