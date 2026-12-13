import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { ensureDatabase } from './db.ts';

export function escapeHtml(str: unknown): string {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeXml(str: unknown): string {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getBaseUrl(): string {
  const envUrl = process.env.APP_URL;
  if (!envUrl || typeof envUrl !== 'string') return '';
  return envUrl.trim().replace(/\/+$/, '');
}

function isDevEnvironment(): boolean {
  const kService = (process.env.K_SERVICE || '').trim();
  if (kService.startsWith('ais-dev-')) return true;
  const appUrl = process.env.APP_URL || '';
  if (appUrl.includes('ais-dev-')) return true;
  if (process.env.AIS_DEV === 'true') return true;
  return false;
}

function resolveIndexHtmlPath(customDistPath?: string): string | null {
  const candidates: string[] = [];
  if (customDistPath) {
    candidates.push(path.join(customDistPath, 'index.html'));
  }
  candidates.push(
    path.join(process.cwd(), 'tmp-dist', 'index.html'),
    path.join(process.cwd(), 'dist', 'index.html'),
    path.join(process.cwd(), 'index.html')
  );

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore filesystem access check errors
    }
  }
  return null;
}

export function registerSeoRoutes(app: Express, _distPath?: string): void {
  // 1. Dynamic robots.txt
  app.get('/robots.txt', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');

    const baseUrl = getBaseUrl();
    const sitemapLine = baseUrl ? `\nSitemap: ${baseUrl}/sitemap.xml\n` : '';
    const content = `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin/\nDisallow: /login/${sitemapLine}`;
    res.send(content);
  });

  // 2. Dynamic sitemap.xml
  app.get('/sitemap.xml', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');

    const baseUrl = getBaseUrl();
    const db = ensureDatabase();

    const staticUrls = [
      { loc: `${baseUrl}/`, changefreq: 'daily', priority: '1.0' },
      { loc: `${baseUrl}/poetry`, changefreq: 'daily', priority: '0.9' },
      { loc: `${baseUrl}/prose`, changefreq: 'weekly', priority: '0.8' },
      { loc: `${baseUrl}/blog`, changefreq: 'weekly', priority: '0.8' },
      { loc: `${baseUrl}/store`, changefreq: 'weekly', priority: '0.8' },
    ];

    const poemUrls = (db.poems || [])
      .filter((p) => Boolean(p.id))
      .map((p) => ({
        loc: `${baseUrl}/poetry/${encodeURIComponent(p.id)}`,
        changefreq: 'monthly',
        priority: '0.7',
      }));

    // CRITICAL: Exclude paid prose and in-progress items
    const proseUrls = (db.prose || [])
      .filter(
        (w) =>
          Boolean(w.id) &&
          !w.isPaid &&
          w.accessMode !== 'paid' &&
          w.status !== 'in_progress'
      )
      .map((w) => ({
        loc: `${baseUrl}/prose/${encodeURIComponent(w.id)}`,
        changefreq: 'monthly',
        priority: '0.7',
      }));

    const blogUrls = (db.blog || [])
      .filter((b) => Boolean(b.id))
      .map((b) => ({
        loc: `${baseUrl}/blog/${encodeURIComponent(b.id)}`,
        changefreq: 'monthly',
        priority: '0.7',
      }));

    const storeUrls = (db.products || [])
      .filter((prod) => Boolean(prod.id))
      .map((prod) => ({
        loc: `${baseUrl}/store/${encodeURIComponent(prod.id)}`,
        changefreq: 'monthly',
        priority: '0.7',
      }));

    const allUrls = [
      ...staticUrls,
      ...poemUrls,
      ...proseUrls,
      ...blogUrls,
      ...storeUrls,
    ];

    const xmlLines: string[] = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ];

    for (const entry of allUrls) {
      xmlLines.push('  <url>');
      xmlLines.push(`    <loc>${escapeXml(entry.loc)}</loc>`);
      xmlLines.push(`    <changefreq>${entry.changefreq}</changefreq>`);
      xmlLines.push(`    <priority>${entry.priority}</priority>`);
      xmlLines.push('  </url>');
    }

    xmlLines.push('</urlset>');
    res.send(xmlLines.join('\n'));
  });
}

interface SeoPageMeta {
  status: 200 | 404;
  title: string;
  description: string;
  imageUrl?: string;
  publicSnippetHtml?: string;
  jsonLd?: Record<string, unknown>;
  noIndex?: boolean;
}

function resolvePageSeo(
  reqPath: string,
  query: Record<string, unknown>
): SeoPageMeta {
  const db = ensureDatabase();
  const rawNormalizedPath = reqPath.replace(/\/+$/, '') || '/';
  const normalizedPath = rawNormalizedPath === '/index.html' ? '/' : rawNormalizedPath;

  const defaultTitle = 'Андрій Даньків — Вірші, Проза, БДК, Крамниця';
  const defaultDesc =
    'Офіційний сайт письменника Андрія Даньківа: поезія, мала і велика проза, БДК (Будда дивиться кіно) та крамниця електронних книг і гостьового доступу до поточних романів у Google Документах.';

  if (normalizedPath === '/') {
    return {
      status: 200,
      title: defaultTitle,
      description: defaultDesc,
      imageUrl: '/og-image.jpg',
      publicSnippetHtml: `<h1>Андрій Даньків — Письменник</h1><p>${escapeHtml(defaultDesc)}</p>`,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        name: 'Андрій Даньків',
        url: getBaseUrl() || '/',
        description: defaultDesc,
        inLanguage: 'uk',
        author: {
          '@type': 'Person',
          name: 'Андрій Даньків',
        },
      },
    };
  }

  if (normalizedPath === '/poetry') {
    const title = 'Поезія — Вірші та рядки | Андрій Даньків';
    const description =
      'Добірка поезій письменника Андрія Даньківа: вірші, обрамлені в художні рядки та інтерактивні візуальні відгуки.';
    return {
      status: 200,
      title,
      description,
      imageUrl: '/og-image.jpg',
      publicSnippetHtml: `<h1>Поезія — Андрій Даньків</h1><p>${escapeHtml(description)}</p>`,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: title,
        description,
        inLanguage: 'uk',
      },
    };
  }

  if (normalizedPath.startsWith('/poetry/')) {
    const poemId = decodeURIComponent(normalizedPath.slice('/poetry/'.length));
    const poem = (db.poems || []).find((p) => p.id === poemId);
    if (!poem) {
      return {
        status: 404,
        title: '404 — Вірш не знайдено | Андрій Даньків',
        description: 'Запитуваного вірша не знайдено або він був переміщений.',
        noIndex: true,
      };
    }

    const title = `«${poem.title}» — Вірш | Андрій Даньків`;
    const description = (poem.excerpt || poem.content || defaultDesc).slice(0, 200);
    const publicContent = poem.content || poem.excerpt || '';

    return {
      status: 200,
      title,
      description,
      imageUrl: poem.imageUrl || '/og-image.jpg',
      publicSnippetHtml: `<h1>«${escapeHtml(poem.title)}» — Вірш Андрія Даньківа</h1><article>${escapeHtml(publicContent).replace(/\n/g, '<br/>')}</article>`,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CreativeWork',
        name: poem.title,
        headline: poem.title,
        author: {
          '@type': 'Person',
          name: 'Андрій Даньків',
        },
        inLanguage: 'uk',
        description,
      },
    };
  }

  if (normalizedPath === '/prose') {
    const title = 'Проза — Оповідання та історії | Андрій Даньків';
    const description =
      'Розділ прози письменника Андрія Даньківа: оповідання, уривки та доступ до повних історій і PDF-документів.';
    return {
      status: 200,
      title,
      description,
      imageUrl: '/og-image.jpg',
      publicSnippetHtml: `<h1>Проза — Андрій Даньків</h1><p>${escapeHtml(description)}</p>`,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: title,
        description,
        inLanguage: 'uk',
      },
    };
  }

  if (normalizedPath.startsWith('/prose/')) {
    const proseId = decodeURIComponent(normalizedPath.slice('/prose/'.length));
    const prose = (db.prose || []).find((w) => w.id === proseId);

    // If query has ?reader=1, allow client app to render reader without 404
    const isReaderParam = String(query.reader) === '1';

    if (!prose) {
      if (isReaderParam) {
        return {
          status: 200,
          title: defaultTitle,
          description: defaultDesc,
        };
      }
      return {
        status: 404,
        title: '404 — Твір не знайдено | Андрій Даньків',
        description: 'Запитуваного твору не знайдено або він був переміщений.',
        noIndex: true,
      };
    }

    const isPaid =
      prose.isPaid ||
      prose.accessMode === 'paid' ||
      prose.status === 'in_progress';

    if (isPaid) {
      if (isReaderParam) {
        return {
          status: 200,
          title: `«${prose.title}» — Рідер | Андрій Даньків`,
          description: defaultDesc,
          noIndex: true,
        };
      }
      // CRITICAL: Paid prose without reader token/param returns 404 with noindex and NEVER leaks content
      return {
        status: 404,
        title: '404 — Матеріал недоступний | Андрій Даньків',
        description: 'Цей матеріал недоступний для прямого публічного перегляду.',
        noIndex: true,
      };
    }

    const title = `«${prose.title}» — Проза | Андрій Даньків`;
    const description = (prose.excerpt || prose.slogan || defaultDesc).slice(0, 200);
    // CRITICAL: Only free public text is rendered
    const publicContent = prose.excerpt || prose.content || '';

    return {
      status: 200,
      title,
      description,
      imageUrl: prose.moodboardUrls?.[0] || '/og-image.jpg',
      publicSnippetHtml: `<h1>«${escapeHtml(prose.title)}» — Проза Андрія Даньківа</h1><article>${escapeHtml(publicContent).replace(/\n/g, '<br/>')}</article>`,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CreativeWork',
        name: prose.title,
        headline: prose.title,
        author: {
          '@type': 'Person',
          name: 'Андрій Даньків',
        },
        inLanguage: 'uk',
        description,
      },
    };
  }

  if (normalizedPath === '/blog') {
    const title = 'БДК (Будда дивиться кіно) — Рецензії та кінороздуми | Андрій Даньків';
    const description =
      'БДК (Будда дивиться кіно) Андрія Даньківа: рецензії на фільми, розбори режисерських рішень, кінороздуми та саундтреки стрічок.';
    return {
      status: 200,
      title,
      description,
      imageUrl: '/og-image.jpg',
      publicSnippetHtml: `<h1>БДК (Будда дивиться кіно) — Андрій Даньків</h1><p>${escapeHtml(description)}</p>`,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: title,
        description,
        inLanguage: 'uk',
      },
    };
  }

  if (normalizedPath.startsWith('/blog/')) {
    const postId = decodeURIComponent(normalizedPath.slice('/blog/'.length));
    const post = (db.blog || []).find((b) => b.id === postId);
    if (!post) {
      return {
        status: 404,
        title: '404 — Допис не знайдено | Андрій Даньків',
        description: 'Запитуваного допису не знайдено або він був переміщений.',
        noIndex: true,
      };
    }

    const title = `«${post.title}» — БДК (Будда дивиться кіно) | Андрій Даньків`;
    const description = (post.excerpt || post.content || defaultDesc).slice(0, 200);
    const publicContent = post.content || post.excerpt || '';

    return {
      status: 200,
      title,
      description,
      imageUrl: post.coverImage || '/og-image.jpg',
      publicSnippetHtml: `<h1>«${escapeHtml(post.title)}» — БДК Андрія Даньківа</h1><article>${escapeHtml(publicContent).replace(/\n/g, '<br/>')}</article>`,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        name: post.title,
        headline: post.title,
        author: {
          '@type': 'Person',
          name: 'Андрій Даньків',
        },
        inLanguage: 'uk',
        description,
      },
    };
  }

  if (normalizedPath === '/store') {
    const title = 'Крамниця — Книги та видання | Андрій Даньків';
    const description =
      'Офіційна крамниця Андрія Даньківа: паперові та електронні книги, скляні антирамки та гостьовий доступ до романів у процесі написання.';
    return {
      status: 200,
      title,
      description,
      imageUrl: '/og-image.jpg',
      publicSnippetHtml: `<h1>Крамниця — Андрій Даньків</h1><p>${escapeHtml(description)}</p>`,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: title,
        description,
        inLanguage: 'uk',
      },
    };
  }

  if (normalizedPath.startsWith('/store/')) {
    const productId = decodeURIComponent(normalizedPath.slice('/store/'.length));
    const product = (db.products || []).find((p) => p.id === productId);
    if (!product) {
      return {
        status: 404,
        title: '404 — Товар не знайдено | Андрій Даньків',
        description: 'Запитуваного товару не знайдено або він закінчився.',
        noIndex: true,
      };
    }

    const title = `«${product.title}» — Крамниця | Андрій Даньків`;
    const description = (product.description || product.sampleExcerpt || defaultDesc).slice(0, 200);

    return {
      status: 200,
      title,
      description,
      imageUrl: product.coverImage || '/og-image.jpg',
      publicSnippetHtml: `<h1>«${escapeHtml(product.title)}» — Крамниця Андрія Даньківа</h1><p>${escapeHtml(description)}</p>`,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: product.title,
        description,
        offers: {
          '@type': 'Offer',
          price: product.priceUah || 0,
          priceCurrency: 'UAH',
        },
      },
    };
  }

  if (normalizedPath === '/songs') {
    const title = 'Пісні — Музика та підбірки | Андрій Даньків';
    const description = 'Добірка пісень, улюблених треків та музичних підбірок Андрія Даньківа.';
    return {
      status: 200,
      title,
      description,
      imageUrl: '/og-image.jpg',
      publicSnippetHtml: `<h1>Пісні — Андрій Даньків</h1><p>${escapeHtml(description)}</p>`,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: title,
        description,
        inLanguage: 'uk',
      },
    };
  }

  // Admin and Login paths are preserved for client-side authentication modal/screen
  if (normalizedPath === '/admin' || normalizedPath === '/login') {
    return {
      status: 200,
      title: 'Вхід — Андрій Даньків',
      description: defaultDesc,
      noIndex: true,
    };
  }

  // Any other path is 404
  return {
    status: 404,
    title: '404 — Сторінку не знайдено | Андрій Даньків',
    description: 'Запитувану сторінку не знайдено на сайті письменника Андрія Даньківа.',
    noIndex: true,
  };
}

export function createSeoMiddleware(distPath?: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }

    const reqPath = req.path || '/';

    // Whitelist paths that MUST NOT be intercepted by 404 or SEO middleware
    if (
      reqPath.startsWith('/api/') ||
      reqPath.startsWith('/ws') ||
      reqPath.startsWith('/uploads/') ||
      reqPath.startsWith('/ebooks/') ||
      reqPath.startsWith('/prose-pdfs/') ||
      reqPath === '/robots.txt' ||
      reqPath === '/sitemap.xml' ||
      reqPath === '/google-auth-bridge.html' ||
      reqPath === '/sw.js' ||
      reqPath === '/manifest.webmanifest' ||
      reqPath.startsWith('/workbox-') ||
      /\.(js|mjs|css|svg|png|jpg|jpeg|webp|ico|json|woff|woff2|ttf|txt|xml|map|webmanifest)$/i.test(
        reqPath
      )
    ) {
      next();
      return;
    }

    const htmlPath = resolveIndexHtmlPath(distPath);
    if (!htmlPath) {
      next();
      return;
    }

    let rawHtml: string;
    try {
      rawHtml = await fs.promises.readFile(htmlPath, 'utf8');
    } catch {
      next();
      return;
    }

    // Payment callbacks, reader params, and session returns should never be 404
    const isPaymentOrReader =
      req.query.payment === 'success' ||
      Boolean(req.query.order) ||
      Boolean(req.query.orderCode) ||
      Boolean(req.query.session) ||
      Boolean(req.query.guest_session) ||
      String(req.query.reader) === '1';

    let seo = resolvePageSeo(reqPath, req.query as Record<string, unknown>);
    if (isPaymentOrReader && seo.status === 404) {
      seo = {
        status: 200,
        title: 'Андрій Даньків — Вірші, Проза, БДК, Крамниця',
        description:
          'Офіційний сайт письменника Андрія Даньківа: поезія, мала і велика проза, БДК (Будда дивиться кіно) та крамниця.',
        noIndex: true,
      };
    }

    const isDev = isDevEnvironment();
    const shouldNoIndex = seo.noIndex || seo.status === 404 || isDev;
    const robotsContent = shouldNoIndex ? 'noindex, nofollow' : 'index, follow';

    const baseUrl = getBaseUrl();
    const rawCanonicalPath = reqPath.replace(/\/+$/, '') || '/';
    const canonicalPath = rawCanonicalPath === '/index.html' ? '/' : rawCanonicalPath;
    const canonicalUrl = baseUrl ? `${baseUrl}${canonicalPath}` : '';

    let transformedHtml = rawHtml;

    // Strip existing SEO meta & canonical tags so every injected tag appears exactly once
    transformedHtml = transformedHtml
      .replace(
        /<meta\b[^>]*\b(?:name|property)\s*=\s*(?:"(?:description|robots|og:[^"]*|twitter:[^"]*)"|'(?:description|robots|og:[^']*|twitter:[^']*)')[^>]*\/?>[ \t]*\r?\n?/gi,
        ''
      )
      .replace(
        /<link\b[^>]*\brel\s*=\s*(?:"canonical"|'canonical')[^>]*\/?>[ \t]*\r?\n?/gi,
        ''
      );

    // 1. Replace <title> (strip any extra <title> tags first)
    let titleReplaced = false;
    transformedHtml = transformedHtml.replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, () => {
      if (!titleReplaced) {
        titleReplaced = true;
        return `<title>${escapeHtml(seo.title)}</title>`;
      }
      return '';
    });
    if (!titleReplaced) {
      transformedHtml = transformedHtml.replace(
        /<head>/i,
        `<head><title>${escapeHtml(seo.title)}</title>`
      );
    }

    // 2. Prepare Meta tags to inject
    const metaTags: string[] = [
      `<meta name="robots" content="${robotsContent}" />`,
      `<meta name="description" content="${escapeHtml(seo.description)}" />`,
      `<meta property="og:site_name" content="Андрій Даньків" />`,
      `<meta property="og:title" content="${escapeHtml(seo.title)}" />`,
      `<meta property="og:description" content="${escapeHtml(seo.description)}" />`,
      `<meta property="og:type" content="website" />`,
      `<meta property="og:locale" content="uk_UA" />`,
      `<meta name="twitter:card" content="summary_large_image" />`,
      `<meta name="twitter:title" content="${escapeHtml(seo.title)}" />`,
      `<meta name="twitter:description" content="${escapeHtml(seo.description)}" />`,
    ];

    if (canonicalUrl) {
      metaTags.push(`<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`);
      metaTags.push(`<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`);
    }

    if (seo.imageUrl) {
      const fullImageUrl =
        seo.imageUrl.startsWith('http') || !baseUrl
          ? seo.imageUrl
          : `${baseUrl}${seo.imageUrl.startsWith('/') ? '' : '/'}${seo.imageUrl}`;
      metaTags.push(`<meta property="og:image" content="${escapeHtml(fullImageUrl)}" />`);
      metaTags.push(`<meta name="twitter:image" content="${escapeHtml(fullImageUrl)}" />`);
    }

    if (seo.jsonLd) {
      const jsonString = JSON.stringify(seo.jsonLd).replace(/</g, '\\u003c');
      metaTags.push(`<script type="application/ld+json">${jsonString}</script>`);
    }

    // Replace or inject meta into <head>
    transformedHtml = transformedHtml.replace(
      /<\/head>/i,
      `  ${metaTags.join('\n  ')}\n</head>`
    );

    // 3. Inject crawlable SSR content snippet before <div id="root">
    if (seo.publicSnippetHtml && seo.status === 200) {
      const snippetNode = `\n<div id="seo-prerendered-content" style="position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden;" aria-hidden="true">${seo.publicSnippetHtml}</div>\n`;
      if (transformedHtml.includes('<div id="root">')) {
        transformedHtml = transformedHtml.replace('<div id="root">', `${snippetNode}<div id="root">`);
      } else {
        transformedHtml = transformedHtml.replace('</body>', `${snippetNode}</body>`);
      }
    }

    res.status(seo.status);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', seo.status === 200 ? 'no-cache' : 'no-store');
    res.send(transformedHtml);
  };
}

export const seoMiddleware = createSeoMiddleware();

const PRECOMPRESSED_MIME_MAP: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

export function createPrecompressedMiddleware(
  rootDir: string,
  cacheControlForFile: (relPath: string) => string,
  options?: { skipIndexHtml?: boolean }
) {
  const resolvedRoot = path.resolve(rootDir);
  const fileExistsAsync = (targetPath: string): Promise<boolean> =>
    fs.promises
      .access(targetPath, fs.constants.F_OK)
      .then(() => true)
      .catch(() => false);

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(req.path || '/');
    } catch {
      next();
      return;
    }
    const relPath = decodedPath.replace(/^\/+/, '');
    if (!relPath || decodedPath.endsWith('/') || (options?.skipIndexHtml && relPath === 'index.html')) {
      next();
      return;
    }
    const fullPath = path.resolve(resolvedRoot, relPath);
    if (!fullPath.startsWith(resolvedRoot + path.sep)) {
      next();
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const contentType = PRECOMPRESSED_MIME_MAP[ext];
    if (!contentType) {
      next();
      return;
    }

    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    let encodedPath: string | null = null;
    let encoding: 'br' | 'gzip' | null = null;
    if (/\bbr\b/i.test(acceptEncoding) && (await fileExistsAsync(`${fullPath}.br`))) {
      encodedPath = `${fullPath}.br`;
      encoding = 'br';
    } else if (/\bgzip\b/i.test(acceptEncoding) && (await fileExistsAsync(`${fullPath}.gz`))) {
      encodedPath = `${fullPath}.gz`;
      encoding = 'gzip';
    }

    if (!encodedPath || !encoding) {
      next();
      return;
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Encoding', encoding);
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Cache-Control', cacheControlForFile(relPath));
    res.sendFile(encodedPath);
  };
}

export function registerProductionFrontend(app: Express, distPath: string): void {
  const assetsDir = path.join(distPath, 'assets');
  const srcAssetsDir = path.join(distPath, 'src/assets');

  app.use(
    '/assets',
    createPrecompressedMiddleware(assetsDir, () => 'public, max-age=31536000, immutable'),
    express.static(assetsDir, {
      maxAge: '1y',
      immutable: true,
    }),
    (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).end();
    }
  );
  app.use(
    '/src/assets',
    createPrecompressedMiddleware(srcAssetsDir, () => 'public, max-age=31536000, immutable'),
    express.static(srcAssetsDir, {
      maxAge: '1y',
      immutable: true,
    }),
    (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).end();
    }
  );

  // SEO middleware runs BEFORE root static middleware so "/" and "/index.html"
  // always receive dynamic meta tags and robots directives.
  app.use(createSeoMiddleware(distPath));

  app.use(
    createPrecompressedMiddleware(
      distPath,
      (relPath) =>
        relPath === 'index.html' ||
        relPath === 'sw.js' ||
        relPath === 'manifest.webmanifest' ||
        relPath.startsWith('workbox-')
          ? 'no-cache'
          : 'public, max-age=3600, stale-while-revalidate=86400',
      { skipIndexHtml: true }
    ),
    express.static(distPath, {
      index: false,
      maxAge: '1h',
      setHeaders: (res, filePath) => {
        const base = path.basename(filePath);
        if (
          base === 'index.html' ||
          base === 'sw.js' ||
          base === 'manifest.webmanifest' ||
          base.startsWith('workbox-')
        ) {
          res.setHeader('Cache-Control', 'no-cache');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
        }
      },
    })
  );

  app.get('*', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(distPath, 'index.html'));
  });
}
