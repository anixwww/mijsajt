import test from 'node:test';
import assert from 'node:assert';
import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { ensureDatabase, saveDatabase } from './db.ts';
import { registerProductionFrontend, registerSeoRoutes, seoMiddleware } from './seoRoutes.ts';

test('SEO sitemap.xml and robots.txt generation', async () => {
  const db = ensureDatabase();
  const originalPoems = [...db.poems];
  const originalProse = [...db.prose];

  db.poems = [
    {
      id: 'test-poem-1',
      title: 'Тестовий вірш',
      cycle: 'Цикл',
      year: 2026,
      excerpt: 'Уривок вірша',
      content: 'Повний текст вірша',
    },
  ];
  db.prose = [
    {
      id: 'free-prose-1',
      title: 'Безкоштовна проза',
      genre: 'Новела',
      pages: 10,
      publishedAt: '2026-01-01',
      slogan: 'Слоган',
      excerpt: 'Уривок',
      content: 'Текст',
      accessMode: 'public',
      isPaid: false,
    },
    {
      id: 'paid-prose-1',
      title: 'Платна проза',
      genre: 'Роман',
      pages: 100,
      publishedAt: '2026-01-01',
      slogan: 'Слоган',
      excerpt: 'Уривок платний',
      content: 'Секретний платний текст який не має з’являтися у sitemap',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 200,
    },
  ];

  const app = express();
  registerSeoRoutes(app, process.cwd());

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Robots.txt
    const robotsRes = await fetch(`${baseUrl}/robots.txt`);
    assert.strictEqual(robotsRes.status, 200);
    const robotsText = await robotsRes.text();
    assert.ok(robotsText.includes('Allow: /'));

    // 2. Sitemap.xml
    const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`);
    assert.strictEqual(sitemapRes.status, 200);
    const sitemapXml = await sitemapRes.text();
    assert.ok(sitemapXml.includes('/poetry/test-poem-1'));
    assert.ok(sitemapXml.includes('/prose/free-prose-1'));
    assert.strictEqual(sitemapXml.includes('paid-prose-1'), false);
    assert.strictEqual(sitemapXml.includes('Секретний платний текст'), false);
  } finally {
    db.poems = originalPoems;
    db.prose = originalProse;
    saveDatabase(db, { flushDelayMs: 0, slices: ['poems', 'prose'] });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('SEO 404 guard and escaping / paid prose protection', async () => {
  const db = ensureDatabase();
  const originalProse = [...db.prose];

  db.prose = [
    {
      id: 'secret-paid-prose',
      title: 'Супер Платний Роман',
      genre: 'Роман',
      pages: 200,
      publishedAt: '2026-01-01',
      slogan: 'Супер слоган &amp; <script>alert(1)</script>',
      excerpt: 'Уривок',
      content: 'Цей секретний текст платної прози ніколи не повинен витікати у серверний HTML.',
      accessMode: 'paid',
      isPaid: true,
      priceUah: 350,
    },
  ];

  const tmpDist = path.join(process.cwd(), 'tmp-dist');
  fs.mkdirSync(tmpDist, { recursive: true });
  fs.writeFileSync(path.join(tmpDist, 'index.html'), '<html lang="uk"><head><title>Base</title></head><body><div id="root"></div></body></html>', 'utf8');

  const app = express();
  app.use(seoMiddleware as any);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Invalid path returns 404 with noindex
    const notFoundRes = await fetch(`${baseUrl}/nonexistent-page-12345`);
    assert.strictEqual(notFoundRes.status, 404);
    const notFoundHtml = await notFoundRes.text();
    assert.ok(notFoundHtml.includes('noindex'));

    // 2. Paid prose URL returns 404 and escapes special characters without leaking content
    const paidProseRes = await fetch(`${baseUrl}/prose/secret-paid-prose`);
    assert.strictEqual(paidProseRes.status, 404);
    const paidProseHtml = await paidProseRes.text();
    assert.strictEqual(paidProseHtml.includes('Цей секретний текст платної прози'), false);
    assert.ok(paidProseHtml.includes('noindex'));

    // 3. Reader query (?reader=1) on prose never returns 404
    const readerRes = await fetch(`${baseUrl}/prose/secret-paid-prose?reader=1`);
    assert.strictEqual(readerRes.status, 200);

    // 4. Payment query on any path never returns 404
    const paymentReturnRes = await fetch(`${baseUrl}/return-path?payment=success&orderCode=TEST1234`);
    assert.strictEqual(paymentReturnRes.status, 200);
  } finally {
    db.prose = originalProse;
    saveDatabase(db, { flushDelayMs: 0, slices: ['prose'] });
    fs.rmSync(tmpDist, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('SEO dev environment emits noindex and respects APP_URL', async () => {
  const oldAppUrl = process.env.APP_URL;
  process.env.APP_URL = 'https://ais-dev-mytestapp.example.com';

  const tmpDist = path.join(process.cwd(), 'tmp-dist-dev');
  fs.mkdirSync(tmpDist, { recursive: true });
  fs.writeFileSync(path.join(tmpDist, 'index.html'), '<html lang="uk"><head><title>Base</title></head><body><div id="root"></div></body></html>', 'utf8');

  const app = express();
  app.use(seoMiddleware as any);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const res = await fetch(`${baseUrl}/`);
    assert.strictEqual(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('content="noindex, nofollow"'));
    assert.ok(html.includes('canonical'));
    assert.ok(html.includes('https://ais-dev-mytestapp.example.com'));
  } finally {
    process.env.APP_URL = oldAppUrl;
    fs.rmSync(tmpDist, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Production middleware order serves SEO meta tags on "/" and "/index.html" and preserves static caching', async () => {
  const oldAppUrl = process.env.APP_URL;
  const oldKService = process.env.K_SERVICE;
  const oldAisDev = process.env.AIS_DEV;

  process.env.APP_URL = 'https://dankiv.example.com';
  delete process.env.K_SERVICE;
  delete process.env.AIS_DEV;

  const tmpDist = path.join(process.cwd(), `tmp-dist-prod-${process.pid}`);
  fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });

  const baseHtml = `<!doctype html><html lang="uk"><head>
    <title>Base Title</title>
    <meta name="robots" content="index, follow" />
    <meta
      name="description"
      content="Old static description"
    />
    <meta property="og:site_name" content="Old Site" />
    <meta property="og:locale" content="uk_UA" />
    <meta property="og:title" content="Old OG Title" />
    <meta property="og:description" content="Old OG Desc" />
    <meta property="og:type" content="website" />
    <meta property="og:image" content="/old.jpg" />
    <meta name="twitter:card" content="summary" />
    <meta name="twitter:title" content="Old Twitter Title" />
    <meta name="twitter:description" content="Old Twitter Desc" />
    <meta name="twitter:image" content="/old.jpg" />
    <link rel="canonical" href="https://old.example.com/" />
  </head><body><div id="root"></div></body></html>`;
  fs.writeFileSync(path.join(tmpDist, 'index.html'), baseHtml, 'utf8');
  fs.writeFileSync(path.join(tmpDist, 'index.html.gz'), zlib.gzipSync(baseHtml));

  const assetJs = 'console.log("asset");';
  fs.writeFileSync(path.join(tmpDist, 'assets', 'app-123.js'), assetJs, 'utf8');
  fs.writeFileSync(path.join(tmpDist, 'assets', 'app-123.js.gz'), zlib.gzipSync(assetJs));

  fs.writeFileSync(path.join(tmpDist, 'sw.js'), 'self.addEventListener("fetch", () => {});', 'utf8');
  fs.writeFileSync(path.join(tmpDist, 'manifest.webmanifest'), '{"name":"Test"}', 'utf8');
  fs.writeFileSync(path.join(tmpDist, 'og-image.jpg'), 'fake-jpg-bytes', 'utf8');

  const app = express();
  registerProductionFrontend(app, tmpDist);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Production "/" receives deduplicated SEO meta tags and index, follow
    const rootRes = await fetch(`${baseUrl}/`);
    assert.strictEqual(rootRes.status, 200);
    assert.strictEqual(rootRes.headers.get('cache-control'), 'no-cache');
    const rootHtml = await rootRes.text();
    assert.ok(rootHtml.includes('<title>Андрій Даньків — Вірші, Проза, БДК, Крамниця</title>'));
    assert.ok(rootHtml.includes('content="index, follow"'));
    assert.ok(rootHtml.includes('<meta property="og:title"'));
    assert.ok(rootHtml.includes('application/ld+json'));
    assert.ok(rootHtml.includes('id="seo-prerendered-content"'));

    const countMatches = (re: RegExp) => (rootHtml.match(re) || []).length;
    assert.strictEqual(countMatches(/<title\b/gi), 1);
    assert.strictEqual(countMatches(/<meta\b[^>]*name=["']robots["']/gi), 1);
    assert.strictEqual(countMatches(/<meta\b[^>]*name=["']description["']/gi), 1);
    assert.strictEqual(countMatches(/<meta\b[^>]*property=["']og:site_name["']/gi), 1);
    assert.strictEqual(countMatches(/<meta\b[^>]*property=["']og:title["']/gi), 1);
    assert.strictEqual(countMatches(/<meta\b[^>]*property=["']og:description["']/gi), 1);
    assert.strictEqual(countMatches(/<meta\b[^>]*property=["']og:type["']/gi), 1);
    assert.strictEqual(countMatches(/<meta\b[^>]*property=["']og:locale["']/gi), 1);
    assert.strictEqual(countMatches(/<meta\b[^>]*property=["']og:image["']/gi), 1);
    assert.strictEqual(countMatches(/<meta\b[^>]*name=["']twitter:card["']/gi), 1);
    assert.strictEqual(countMatches(/<meta\b[^>]*name=["']twitter:title["']/gi), 1);
    assert.strictEqual(countMatches(/<meta\b[^>]*name=["']twitter:description["']/gi), 1);
    assert.strictEqual(countMatches(/<meta\b[^>]*name=["']twitter:image["']/gi), 1);
    assert.strictEqual(countMatches(/<link\b[^>]*rel=["']canonical["']/gi), 1);
    assert.strictEqual(rootHtml.includes('Old static description'), false);
    assert.strictEqual(rootHtml.includes('https://old.example.com/'), false);

    // 2. "/index.html" also receives SEO meta tags (not bypassed by static/precompressed)
    const indexRes = await fetch(`${baseUrl}/index.html`, {
      headers: { 'Accept-Encoding': 'gzip' },
    });
    assert.strictEqual(indexRes.status, 200);
    assert.strictEqual(indexRes.headers.get('cache-control'), 'no-cache');
    const indexHtml = await indexRes.text();
    assert.ok(indexHtml.includes('<title>Андрій Даньків — Вірші, Проза, БДК, Крамниця</title>'));
    assert.ok(indexHtml.includes('content="index, follow"'));
    assert.ok(indexHtml.includes('href="https://dankiv.example.com/"'));

    // 3. Static assets keep their expected Cache-Control headers
    const assetRes = await fetch(`${baseUrl}/assets/app-123.js`);
    assert.strictEqual(assetRes.status, 200);
    assert.ok(
      (assetRes.headers.get('cache-control') || '').includes('immutable'),
      'Asset should preserve immutable cache header'
    );

    const swRes = await fetch(`${baseUrl}/sw.js`);
    assert.strictEqual(swRes.status, 200);
    assert.strictEqual(swRes.headers.get('cache-control'), 'no-cache');

    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.strictEqual(manifestRes.status, 200);
    assert.strictEqual(manifestRes.headers.get('cache-control'), 'no-cache');

    const ogRes = await fetch(`${baseUrl}/og-image.jpg`);
    assert.strictEqual(ogRes.status, 200);
    assert.strictEqual(
      ogRes.headers.get('cache-control'),
      'public, max-age=3600, stale-while-revalidate=86400'
    );

    // 4. K_SERVICE starting with "ais-dev-" forces noindex on "/" and "/index.html"
    process.env.APP_URL = 'https://custom-host.example.com';
    process.env.K_SERVICE = 'ais-dev-3iszfs2b56qr7avnxdqwuy';

    const devRootRes = await fetch(`${baseUrl}/`);
    assert.strictEqual(devRootRes.status, 200);
    const devRootHtml = await devRootRes.text();
    assert.ok(devRootHtml.includes('content="noindex, nofollow"'));
    assert.strictEqual((devRootHtml.match(/<meta\b[^>]*name=["']robots["']/gi) || []).length, 1);

    const devIndexRes = await fetch(`${baseUrl}/index.html`);
    assert.strictEqual(devIndexRes.status, 200);
    const devIndexHtml = await devIndexRes.text();
    assert.ok(devIndexHtml.includes('content="noindex, nofollow"'));
  } finally {
    if (oldAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = oldAppUrl;
    if (oldKService === undefined) delete process.env.K_SERVICE;
    else process.env.K_SERVICE = oldKService;
    if (oldAisDev === undefined) delete process.env.AIS_DEV;
    else process.env.AIS_DEV = oldAisDev;
    fs.rmSync(tmpDist, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
