import dns from 'dns/promises';
import http from 'http';
import https from 'https';
import net from 'net';
import { isPrivateOrReservedIp } from './db.ts';

const PINTEREST_HOST_RE =
  /^(?:[a-z0-9-]+\.)?pinterest\.(?:com|co\.uk|ca|de|fr|es|it|jp|com\.au|com\.mx|at|ch|nl|pl|pt|se|dk|no|fi|ie|nz|cl|co\.kr|ph|co|in|id|vn|th|tr|cz|hu|ro|gr|ua|be|ru)$/;

const MAX_HTML_BYTES = 3 * 1024 * 1024;
const MAX_GIF_BYTES = 12 * 1024 * 1024;
const MAX_REDIRECTS = 6;

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export function isAllowedPinterestPageHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  if (!h) return false;
  if (h === 'pin.it') return true;
  return PINTEREST_HOST_RE.test(h);
}

export function isAllowedPinimgHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  if (!h) return false;
  return h === 'pinimg.com' || h.endsWith('.pinimg.com');
}

export function isGifMagicBytes(buffer: Buffer): boolean {
  if (buffer.byteLength < 6) return false;
  const header = buffer.subarray(0, 6).toString('ascii');
  return header === 'GIF87a' || header === 'GIF89a';
}

interface PinnedTarget {
  url: URL;
  pinIp: string;
}

export async function validateAndResolvePinterestTarget(
  rawUrl: string,
  options: { allowPageHosts: boolean; allowPinimgHosts: boolean }
): Promise<PinnedTarget | null> {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1000) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return null;

  const hostname = parsed.hostname.toLowerCase();
  const hostOk =
    (options.allowPageHosts && isAllowedPinterestPageHost(hostname)) ||
    (options.allowPinimgHosts && isAllowedPinimgHost(hostname));
  if (!hostOk) return null;

  if (net.isIP(hostname)) {
    return null;
  }

  try {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    if (!records || records.length === 0) return null;
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return null;
      }
    }
    return { url: parsed, pinIp: records[0].address };
  } catch {
    return null;
  }
}

function fetchPinnedOnce(
  targetUrl: URL,
  pinIp: string,
  acceptHeader: string,
  maxBytes: number
): Promise<{ status: number; headers: Map<string, string>; buffer: Buffer } | null> {
  return new Promise((resolve) => {
    const lib = targetUrl.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (val: { status: number; headers: Map<string, string>; buffer: Buffer } | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const req = lib.request(
      targetUrl,
      {
        method: 'GET',
        headers: {
          Accept: acceptHeader,
          'Accept-Language': 'en-US,en;q=0.9,uk;q=0.8',
          'User-Agent': BROWSER_USER_AGENT,
        },
        lookup: (_hostname, _options, callback) => {
          callback(null, pinIp, net.isIP(pinIp));
        },
        timeout: 9000,
      },
      (res) => {
        const status = res.statusCode || 200;
        const headersMap = new Map<string, string>();
        for (const [k, v] of Object.entries(res.headers)) {
          if (typeof v === 'string') headersMap.set(k.toLowerCase(), v);
        }

        if (status >= 300 && status < 400 && headersMap.has('location')) {
          res.resume();
          finish({ status, headers: headersMap, buffer: Buffer.alloc(0) });
          return;
        }

        const chunks: Buffer[] = [];
        let totalLen = 0;
        res.on('data', (chunk: Buffer) => {
          totalLen += chunk.length;
          if (totalLen > maxBytes) {
            req.destroy();
            finish(null);
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          finish({
            status,
            headers: headersMap,
            buffer: Buffer.concat(chunks),
          });
        });
        res.on('error', () => finish(null));
      }
    );

    req.on('error', () => finish(null));
    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.end();
  });
}

async function fetchPinnedWithRedirects(
  initialUrl: string,
  options: {
    allowPageHosts: boolean;
    allowPinimgHosts: boolean;
    acceptHeader: string;
    maxBytes: number;
  }
): Promise<{
  finalUrl: URL;
  status: number;
  headers: Map<string, string>;
  buffer: Buffer;
} | null> {
  let currentUrlStr = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const target = await validateAndResolvePinterestTarget(currentUrlStr, options);
    if (!target) return null;

    const res = await fetchPinnedOnce(
      target.url,
      target.pinIp,
      options.acceptHeader,
      options.maxBytes
    );
    if (!res) return null;

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) return null;
      try {
        currentUrlStr = new URL(location, target.url.toString()).toString();
      } catch {
        return null;
      }
      continue;
    }

    return {
      finalUrl: target.url,
      status: res.status,
      headers: res.headers,
      buffer: res.buffer,
    };
  }

  return null;
}

function rankPinimgGifUrl(urlStr: string): number {
  const lower = urlStr.toLowerCase();
  if (lower.includes('/originals/')) return 100;
  if (lower.includes('/736x/')) return 80;
  if (lower.includes('/564x/')) return 70;
  if (lower.includes('/474x/')) return 60;
  if (lower.includes('/236x/')) return 20;
  return 40;
}

export function extractPinterestGifCandidates(html: string): string[] {
  if (!html) return [];

  const normalized = html
    .replace(/\\u002[fF]/g, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&');

  const candidates: string[] = [];
  const seen = new Set<string>();

  const pushCandidate = (raw: string) => {
    let candidate = raw.trim().replace(/["'<>\\]+$/g, '');
    if (candidate.startsWith('//')) {
      candidate = `https:${candidate}`;
    }
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
      if (!isAllowedPinimgHost(parsed.hostname)) return;
      if (!/\.gif(?:$|\?)/i.test(parsed.pathname + parsed.search)) return;
      const normalizedUrl = parsed.toString();
      if (!seen.has(normalizedUrl)) {
        seen.add(normalizedUrl);
        candidates.push(normalizedUrl);
      }
    } catch {
      // Ignore malformed candidate
    }
  };

  const urlRegex = /(?:https?:)?\/\/(?:[a-z0-9-]+\.)?pinimg\.com\/[^\s"'<>\\`]+?\.gif(?:\?[^\s"'<>\\`]*)?/gi;
  let match: RegExpExecArray | null;
  while ((match = urlRegex.exec(normalized)) !== null) {
    pushCandidate(match[0]);
  }

  candidates.sort((a, b) => rankPinimgGifUrl(b) - rankPinimgGifUrl(a));
  return candidates;
}

function extractFallbackPinterestPinUrl(html: string, baseUrl: URL): string | null {
  const canonicalMatch = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);
  if (canonicalMatch?.[1]) {
    try {
      const resolved = new URL(canonicalMatch[1], baseUrl.toString());
      if (
        isAllowedPinterestPageHost(resolved.hostname) &&
        resolved.toString() !== baseUrl.toString()
      ) {
        return resolved.toString();
      }
    } catch {
      // Ignore
    }
  }

  const refreshMatch = html.match(
    /<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"'\s;>]+)/i
  );
  if (refreshMatch?.[1]) {
    try {
      const resolved = new URL(refreshMatch[1], baseUrl.toString());
      if (
        isAllowedPinterestPageHost(resolved.hostname) &&
        resolved.toString() !== baseUrl.toString()
      ) {
        return resolved.toString();
      }
    } catch {
      // Ignore
    }
  }

  return null;
}

export async function importPinterestGif(
  rawUrl: string
): Promise<
  | { ok: true; buffer: Buffer; sourceGifUrl: string }
  | { ok: false; error: string }
> {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    return { ok: false, error: 'Вставте посилання на пін Pinterest із GIF.' };
  }

  const initialTarget = await validateAndResolvePinterestTarget(trimmed, {
    allowPageHosts: true,
    allowPinimgHosts: true,
  });
  if (!initialTarget) {
    return {
      ok: false,
      error: 'Дозволені лише коректні посилання Pinterest (pinterest.com, pin.it або i.pinimg.com).',
    };
  }

  // Direct pinimg.com GIF link
  if (isAllowedPinimgHost(initialTarget.url.hostname)) {
    const directRes = await fetchPinnedWithRedirects(initialTarget.url.toString(), {
      allowPageHosts: false,
      allowPinimgHosts: true,
      acceptHeader: 'image/gif,image/*;q=0.8',
      maxBytes: MAX_GIF_BYTES,
    });
    if (!directRes || directRes.status >= 400 || !isGifMagicBytes(directRes.buffer)) {
      return {
        ok: false,
        error: 'За вказаним посиланням не вдалося завантажити коректний GIF-файл.',
      };
    }
    return {
      ok: true,
      buffer: directRes.buffer,
      sourceGifUrl: directRes.finalUrl.toString(),
    };
  }

  // Pinterest pin page or pin.it shortlink
  const pageRes = await fetchPinnedWithRedirects(initialTarget.url.toString(), {
    allowPageHosts: true,
    allowPinimgHosts: true,
    acceptHeader: 'text/html,application/xhtml+xml,image/gif;q=0.9,*/*;q=0.8',
    maxBytes: MAX_HTML_BYTES,
  });
  if (!pageRes || pageRes.status >= 400) {
    return {
      ok: false,
      error: 'Не вдалося завантажити сторінку Pinterest. Перевірте, чи пін публічний.',
    };
  }

  if (isAllowedPinimgHost(pageRes.finalUrl.hostname) && isGifMagicBytes(pageRes.buffer)) {
    return {
      ok: true,
      buffer: pageRes.buffer,
      sourceGifUrl: pageRes.finalUrl.toString(),
    };
  }

  let html = pageRes.buffer.toString('utf8');
  let candidates = extractPinterestGifCandidates(html);

  if (candidates.length === 0) {
    const fallbackPinUrl = extractFallbackPinterestPinUrl(html, pageRes.finalUrl);
    if (fallbackPinUrl) {
      const followRes = await fetchPinnedWithRedirects(fallbackPinUrl, {
        allowPageHosts: true,
        allowPinimgHosts: true,
        acceptHeader: 'text/html,application/xhtml+xml,*/*;q=0.8',
        maxBytes: MAX_HTML_BYTES,
      });
      if (followRes && followRes.status < 400) {
        html = followRes.buffer.toString('utf8');
        candidates = extractPinterestGifCandidates(html);
      }
    }
  }

  if (candidates.length === 0) {
    return {
      ok: false,
      error:
        'На цій сторінці Pinterest не знайдено GIF-анімації (можливо, це звичайне фото або відео).',
    };
  }

  for (const candidateUrl of candidates.slice(0, 4)) {
    const gifRes = await fetchPinnedWithRedirects(candidateUrl, {
      allowPageHosts: false,
      allowPinimgHosts: true,
      acceptHeader: 'image/gif,image/*;q=0.8',
      maxBytes: MAX_GIF_BYTES,
    });
    if (gifRes && gifRes.status < 400 && isGifMagicBytes(gifRes.buffer)) {
      return {
        ok: true,
        buffer: gifRes.buffer,
        sourceGifUrl: gifRes.finalUrl.toString(),
      };
    }
  }

  return {
    ok: false,
    error: 'Не вдалося завантажити GIF із Pinterest (або перевищено ліміт 12 МБ).',
  };
}
