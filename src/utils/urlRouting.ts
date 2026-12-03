import type { CatalogResponse, SectionId, WeeklyMusicSelection } from '../types.ts';

export const VALID_SECTIONS: SectionId[] = ['home', 'poetry', 'prose', 'blog', 'radio', 'store'];

export function sanitizeSafeHref(
  rawUrl: string | undefined | null,
  fallback = '#',
  options?: { allowMailto?: boolean }
): string {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) return fallback;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    if (options?.allowMailto && parsed.protocol === 'mailto:') {
      return parsed.toString();
    }
  } catch {
    return fallback;
  }
  return fallback;
}

export function getMusicSelectionShareUrl(selectionId?: string | null): string {
  if (typeof window === 'undefined') return '';
  const base = `${window.location.origin}${window.location.pathname}`;
  return selectionId ? `${base}#music/${encodeURIComponent(selectionId)}` : `${base}#music`;
}

export function getProseReaderWindowUrl(proseId: string): string {
  if (typeof window === 'undefined') return `#prose/${encodeURIComponent(proseId)}`;
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}?reader=1#prose/${encodeURIComponent(proseId)}`;
}

export function parseLocationHash(): {
  section: SectionId;
  itemId: string | null;
  isSecretAuth: boolean;
  isMusicSelections: boolean;
  musicSelectionId: string | null;
} {
  const raw = window.location.hash.replace(/^#/, '');
  if (!raw) {
    return {
      section: 'home',
      itemId: null,
      isSecretAuth: false,
      isMusicSelections: false,
      musicSelectionId: null,
    };
  }
  const [sectionPart, itemPart] = raw.split('/');
  if (sectionPart === 'admin' || sectionPart === 'login') {
    return {
      section: 'home',
      itemId: null,
      isSecretAuth: true,
      isMusicSelections: false,
      musicSelectionId: null,
    };
  }
  if (sectionPart === 'music') {
    return {
      section: 'home',
      itemId: null,
      isSecretAuth: false,
      isMusicSelections: true,
      musicSelectionId: itemPart ? decodeURIComponent(itemPart) : null,
    };
  }
  const section = VALID_SECTIONS.includes(sectionPart as SectionId)
    ? (sectionPart as SectionId)
    : 'home';
  return {
    section,
    itemId: itemPart ? decodeURIComponent(itemPart) : null,
    isSecretAuth: false,
    isMusicSelections: false,
    musicSelectionId: null,
  };
}

export function parseInitialSecretSearch(): boolean {
  const params = new URLSearchParams(window.location.search);
  return params.get('admin') === '1' || params.get('auth') === '1';
}

export function parseInitialReaderMode(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('reader') === '1';
}

export function updateDocumentSeoMetadata(
  activeSection: SectionId,
  deepLinkItemId: string | null,
  catalog: CatalogResponse | null,
  musicSelectionsContext?: {
    isOpen: boolean;
    selectionId: string | null;
    selections?: WeeklyMusicSelection[];
  }
): void {
  if (!catalog && !musicSelectionsContext?.isOpen) return;

  const baseTitle = 'Андрій Даньків — Вірші, Проза, БДК, Крамниця';
  const baseDesc =
    'Офіційний сайт письменника Андрія Даньківа: поезія, мала і велика проза, БДК (Будда дивиться кіно) та крамниця електронних книг і гостьового доступу до поточних романів у Google Документах.';

  let pageTitle = baseTitle;
  let pageDesc = baseDesc;

  let pageImagePath = '/og-image.jpg';

  if (musicSelectionsContext?.isOpen) {
    const list = musicSelectionsContext.selections ?? catalog?.weeklyMusicSelections ?? [];
    const matchedSelection = musicSelectionsContext.selectionId
      ? list.find(
          (item) =>
            item.id === musicSelectionsContext.selectionId ||
            item.weekKey === musicSelectionsContext.selectionId
        )
      : list[0];
    if (matchedSelection) {
      pageTitle = 'Щомісячні підбірки | Андрій Даньків';
      const trimmedText = matchedSelection.text?.trim();
      const tracksSummary = matchedSelection.tracks
        .slice(0, 4)
        .map((t) => `${t.artist} — ${t.title}`)
        .join(', ');
      pageDesc = trimmedText || (tracksSummary ? `Музична підбірка: ${tracksSummary}` : baseDesc);
      if (matchedSelection.photos?.[0]) {
        pageImagePath = matchedSelection.photos[0];
      }
    } else {
      pageTitle = 'Щомісячні підбірки — Музика | Андрій Даньків';
      pageDesc = 'Щомісячні музичні підбірки, фото та настрій на сайті Андрія Даньківа.';
    }
  } else if (activeSection === 'poetry' && deepLinkItemId && catalog) {
    const poem = catalog.poems.find((p) => p.id === deepLinkItemId);
    if (poem) {
      pageTitle = `«${poem.title}» — Вірш | Андрій Даньків`;
      pageDesc = poem.excerpt || poem.content || baseDesc;
      if (poem.imageUrl) {
        pageImagePath = poem.imageUrl;
      }
    }
  } else if (activeSection === 'poetry') {
    pageTitle = 'Поезія — Вірші та рядки | Андрій Даньків';
    pageDesc =
      'Добірка поезій письменника Андрія Даньківа: вірші, обрамлені в художні рядки та інтерактивні візуальні відгуки.';
  } else if (activeSection === 'prose' && deepLinkItemId && catalog) {
    const prose = catalog.prose.find((w) => w.id === deepLinkItemId);
    if (prose) {
      pageTitle = `«${prose.title}» — Проза | Андрій Даньків`;
      pageDesc = prose.excerpt || prose.previewText || baseDesc;
      if (prose.moodboardUrls?.[0]) {
        pageImagePath = prose.moodboardUrls[0];
      }
    }
  } else if (activeSection === 'prose') {
    pageTitle = 'Проза — Оповідання та історії | Андрій Даньків';
    pageDesc =
      'Розділ прози письменника Андрія Даньківа: оповідання, уривки та платний доступ до повних історій і PDF-документів.';
  } else if (activeSection === 'blog' && deepLinkItemId && catalog) {
    const post = catalog.blog.find((b) => b.id === deepLinkItemId);
    if (post) {
      pageTitle = `«${post.title}» — БДК (Будда дивиться кіно) | Андрій Даньків`;
      pageDesc = post.excerpt || post.content || baseDesc;
      if (post.coverImage) {
        pageImagePath = post.coverImage;
      }
    }
  } else if (activeSection === 'blog') {
    pageTitle = 'БДК (Будда дивиться кіно) — Рецензії та кінороздуми | Андрій Даньків';
    pageDesc =
      'БДК (Будда дивиться кіно) Андрія Даньківа: рецензії на фільми, розбори режисерських рішень, кінороздуми та саундтреки стрічок.';
  } else if (activeSection === 'radio') {
    pageTitle = 'Пісні — Музичний список | Андрій Даньків';
    pageDesc =
      'Авторський список пісень Андрія Даньківа із SoundCloud: слухайте за новизною або вподобайками та зберігайте улюблене.';
  } else if (activeSection === 'store' && deepLinkItemId && catalog) {
    const product = catalog.products.find((prod) => prod.id === deepLinkItemId);
    if (product) {
      pageTitle = `«${product.title}» — Крамниця | Андрій Даньків`;
      pageDesc = product.description || product.sampleExcerpt || baseDesc;
      if (product.coverImage) {
        pageImagePath = product.coverImage;
      }
    }
  } else if (activeSection === 'store') {
    pageTitle = 'Крамниця — Книги та видання | Андрій Даньків';
    pageDesc =
      'Офіційна крамниця Андрія Даньківа: паперові та електронні книги, скляні антирамки та гостьовий доступ до романів у процесі написання.';
  }

  document.title = pageTitle;

  const setMetaTag = (selector: string, attr: string, value: string) => {
    let el = document.querySelector(selector);
    if (!el) {
      el = document.createElement('meta');
      if (selector.includes('name=')) {
        const nameMatch = selector.match(/name="([^"]+)"/);
        if (nameMatch) el.setAttribute('name', nameMatch[1]);
      } else if (selector.includes('property=')) {
        const propMatch = selector.match(/property="([^"]+)"/);
        if (propMatch) el.setAttribute('property', propMatch[1]);
      }
      document.head.appendChild(el);
    }
    el.setAttribute(attr, value);
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const canonicalUrl =
    typeof window !== 'undefined' ? `${origin}${window.location.pathname}` : '';
  const resolvedImageUrl =
    /^https?:\/\//i.test(pageImagePath)
      ? pageImagePath
      : pageImagePath.startsWith('/') && origin
        ? `${origin}${pageImagePath}`
        : origin
          ? `${origin}/og-image.jpg`
          : '/og-image.jpg';

  setMetaTag('meta[name="description"]', 'content', pageDesc);
  setMetaTag('meta[property="og:title"]', 'content', pageTitle);
  setMetaTag('meta[property="og:description"]', 'content', pageDesc);
  setMetaTag('meta[property="og:image"]', 'content', resolvedImageUrl);
  setMetaTag('meta[name="twitter:title"]', 'content', pageTitle);
  setMetaTag('meta[name="twitter:description"]', 'content', pageDesc);
  setMetaTag('meta[name="twitter:image"]', 'content', resolvedImageUrl);

  if (canonicalUrl) {
    setMetaTag('meta[property="og:url"]', 'content', canonicalUrl);
    let canonicalLink = document.querySelector('link[rel="canonical"]');
    if (!canonicalLink) {
      canonicalLink = document.createElement('link');
      canonicalLink.setAttribute('rel', 'canonical');
      document.head.appendChild(canonicalLink);
    }
    canonicalLink.setAttribute('href', canonicalUrl);
  }
}
