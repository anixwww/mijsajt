import type { ProseChapter } from '../types.ts';
import { preserveFormattedText } from './textFormatting.ts';

export type ProseExportFormat = 'epub' | 'fb2' | 'txt' | 'rtf' | 'html' | 'md';

export interface ProseExportFormatOption {
  id: ProseExportFormat;
  label: string;
  ext: string;
  hint: string;
}

export const PROSE_EXPORT_FORMATS: ProseExportFormatOption[] = [
  { id: 'epub', label: 'EPUB', ext: '.epub', hint: 'Електронна книга' },
  { id: 'fb2', label: 'FB2', ext: '.fb2', hint: 'PocketBook / ReadEra' },
  { id: 'txt', label: 'TXT', ext: '.txt', hint: 'Простий текст' },
  { id: 'rtf', label: 'RTF', ext: '.rtf', hint: 'Word / Документ' },
  { id: 'html', label: 'HTML', ext: '.html', hint: 'Веб-сторінка' },
  { id: 'md', label: 'MD', ext: '.md', hint: 'Markdown' },
];

export interface ExportableProseWork {
  id: string;
  title: string;
  authorName?: string;
  genre?: string;
  slogan?: string;
  content: string;
  chapters?: ProseChapter[];
}

interface ExportSection {
  title?: string;
  paragraphs: string[];
}

function stripInvalidXmlChars(text: string): string {
  // Remove XML 1.0 disallowed control characters except \t, \n, \r
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

function escapeXml(text: string): string {
  return stripInvalidXmlChars(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeHtml(text: string): string {
  return escapeXml(text);
}

function splitParagraphs(raw: string): string[] {
  const normalized = preserveFormattedText(raw);
  if (!normalized) return [];
  return normalized.split('\n');
}

function buildExportSections(work: ExportableProseWork): ExportSection[] {
  const sections: ExportSection[] = [];
  const mainParagraphs = splitParagraphs(work.content || '');
  const chapters = (work.chapters || []).filter((ch) => Boolean(ch.content?.trim()));

  if (mainParagraphs.length > 0) {
    sections.push({
      title: chapters.length > 0 ? 'Основний текст' : undefined,
      paragraphs: mainParagraphs,
    });
  }

  for (const ch of chapters) {
    const chParagraphs = splitParagraphs(ch.content || '');
    if (chParagraphs.length > 0) {
      sections.push({
        title: ch.title?.trim() || 'Розділ',
        paragraphs: chParagraphs,
      });
    }
  }

  return sections;
}

export function hasExportableProseText(work: {
  content?: string;
  chapters?: ProseChapter[];
}): boolean {
  if (work.content && work.content.trim().length > 0) return true;
  if (Array.isArray(work.chapters)) {
    return work.chapters.some((ch) => Boolean(ch.content && ch.content.trim().length > 0));
  }
  return false;
}

function sanitizeExportFileName(title: string, fallbackId: string, ext: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 96);
  const base = cleaned || fallbackId || 'tvir';
  return `${base}${ext}`;
}

function generateTxt(work: ExportableProseWork, sections: ExportSection[]): Blob {
  const author = work.authorName?.trim() || 'Андрій Даньків';
  const lines: string[] = [work.title.trim(), author];
  if (work.genre?.trim()) lines.push(work.genre.trim());
  if (work.slogan?.trim()) lines.push('', work.slogan.trim());
  lines.push('', '—'.repeat(24), '');

  for (const sec of sections) {
    if (sec.title) {
      lines.push(sec.title, '');
    }
    for (const p of sec.paragraphs) {
      lines.push(p);
    }
    lines.push('', '');
  }

  const content = '\uFEFF' + lines.join('\r\n').replace(/(\r\n){3,}$/, '\r\n');
  return new Blob([content], { type: 'text/plain;charset=utf-8' });
}

function generateMarkdown(work: ExportableProseWork, sections: ExportSection[]): Blob {
  const author = work.authorName?.trim() || 'Андрій Даньків';
  const parts: string[] = [`# ${work.title.trim()}`, ''];
  const metaParts = [author, work.genre?.trim()].filter(Boolean);
  if (metaParts.length > 0) {
    parts.push(`*${metaParts.join(' · ')}*`, '');
  }
  if (work.slogan?.trim()) {
    parts.push(`> ${work.slogan.trim()}`, '');
  }
  parts.push('---', '');

  for (const sec of sections) {
    if (sec.title) {
      parts.push(`## ${sec.title}`, '');
    }
    for (const p of sec.paragraphs) {
      if (p.trim()) {
        parts.push(p, '');
      }
    }
  }

  const content = '\uFEFF' + parts.join('\n').trim() + '\n';
  return new Blob([content], { type: 'text/markdown;charset=utf-8' });
}

function generateHtml(work: ExportableProseWork, sections: ExportSection[]): Blob {
  const author = work.authorName?.trim() || 'Андрій Даньків';
  const hasMultipleTitledSections = sections.filter((s) => Boolean(s.title)).length > 1;

  const tocHtml = hasMultipleTitledSections
    ? `<nav class="toc" aria-label="Зміст"><h2>Зміст</h2><ol>${sections
        .map((s, idx) =>
          s.title ? `<li><a href="#sec-${idx + 1}">${escapeHtml(s.title)}</a></li>` : ''
        )
        .join('')}</ol></nav>`
    : '';

  const bodyHtml = sections
    .map((sec, idx) => {
      const heading = sec.title
        ? `<h2 id="sec-${idx + 1}">${escapeHtml(sec.title)}</h2>`
        : '';
      const paras = sec.paragraphs
        .map((line) => (line.trim() ? `<p>${escapeHtml(line)}</p>` : '<div class="spacer"></div>'))
        .join('\n');
      return `<section>${heading}\n${paras}</section>`;
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="uk">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(work.title)} — ${escapeHtml(author)}</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0;
    padding: 2.5rem 1.25rem 4rem;
    font-family: Georgia, "Times New Roman", serif;
    font-size: 18px;
    line-height: 1.75;
    color: #1f1f1c;
    background: #faf8f4;
  }
  @media (prefers-color-scheme: dark) {
    body { color: #edeae2; background: #141614; }
    header, .toc { border-color: rgba(255,255,255,0.12); }
    .meta, .slogan { color: #b7b3a8; }
    a { color: #9fc49e; }
  }
  main { max-width: 66ch; margin: 0 auto; }
  header { padding-bottom: 1.5rem; margin-bottom: 2rem; border-bottom: 1px solid rgba(0,0,0,0.1); }
  h1 { margin: 0 0 0.5rem; font-size: 2rem; line-height: 1.2; }
  .meta { margin: 0; font-size: 0.9rem; color: #66635a; font-family: system-ui, sans-serif; }
  .slogan { margin: 0.85rem 0 0; font-style: italic; color: #525049; }
  .toc { margin: 0 0 2rem; padding: 1rem 1.25rem; border: 1px solid rgba(0,0,0,0.08); border-radius: 0.75rem; }
  .toc h2 { margin: 0 0 0.5rem; font-size: 1rem; font-family: system-ui, sans-serif; }
  .toc ol { margin: 0; padding-left: 1.25rem; font-size: 0.95rem; }
  section { margin-bottom: 2.25rem; }
  section h2 { margin: 2rem 0 1rem; font-size: 1.35rem; line-height: 1.3; }
  p { margin: 0 0 0.85rem; text-indent: 1.25em; }
  .spacer { height: 0.9rem; }
  @media print {
    body { background: #fff; color: #000; font-size: 12pt; }
    .toc a { color: #000; text-decoration: none; }
  }
</style>
</head>
<body>
<main>
  <header>
    <h1>${escapeHtml(work.title.trim())}</h1>
    <p class="meta">${escapeHtml([author, work.genre?.trim()].filter(Boolean).join(' · '))}</p>
    ${work.slogan?.trim() ? `<p class="slogan">${escapeHtml(work.slogan.trim())}</p>` : ''}
  </header>
  ${tocHtml}
  ${bodyHtml}
</main>
</body>
</html>`;

  return new Blob([html], { type: 'text/html;charset=utf-8' });
}

function encodeRtfText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x5c) {
      out += '\\\\';
    } else if (code === 0x7b) {
      out += '\\{';
    } else if (code === 0x7d) {
      out += '\\}';
    } else if (code === 0x09) {
      out += '\\tab ';
    } else if (code < 0x20) {
      // Skip other ASCII control chars
    } else if (code <= 0x7f) {
      out += text[i];
    } else {
      const signed = code >= 32768 ? code - 65536 : code;
      out += `\\u${signed}?`;
    }
  }
  return out;
}

function generateRtf(work: ExportableProseWork, sections: ExportSection[]): Blob {
  const author = work.authorName?.trim() || 'Андрій Даньків';
  const chunks: string[] = [
    '{\\rtf1\\ansi\\ansicpg1251\\uc1\\deff0',
    '{\\fonttbl{\\f0\\froman\\fcharset204 Georgia;}{\\f1\\fswiss\\fcharset204 Arial;}}',
    `{\\info{\\title ${encodeRtfText(work.title.trim())}}{\\author ${encodeRtfText(author)}}}`,
    '\\paperw11906\\paperh16838\\margl1440\\margr1440\\margt1440\\margb1440',
    `\\pard\\sa120\\sl360\\slmult1\\f0\\fs36\\b ${encodeRtfText(work.title.trim())}\\b0\\par`,
    `\\pard\\sa240\\f1\\fs20 ${encodeRtfText([author, work.genre?.trim()].filter(Boolean).join(' · '))}\\par`,
  ];

  if (work.slogan?.trim()) {
    chunks.push(
      `\\pard\\sa240\\f0\\fs22\\i ${encodeRtfText(work.slogan.trim())}\\i0\\par`
    );
  }

  for (const sec of sections) {
    if (sec.title) {
      chunks.push(
        `\\pard\\sb240\\sa160\\f0\\fs28\\b ${encodeRtfText(sec.title)}\\b0\\par`
      );
    }
    for (const line of sec.paragraphs) {
      if (line.trim()) {
        chunks.push(
          `\\pard\\fi420\\sa120\\sl340\\slmult1\\f0\\fs24 ${encodeRtfText(line)}\\par`
        );
      } else {
        chunks.push('\\pard\\sa120\\par');
      }
    }
  }

  chunks.push('}');
  return new Blob([chunks.join('\r\n')], { type: 'application/rtf' });
}

function generateFb2(work: ExportableProseWork, sections: ExportSection[]): Blob {
  const authorFull = work.authorName?.trim() || 'Андрій Даньків';
  const nameParts = authorFull.split(/\s+/).filter(Boolean);
  const firstName = nameParts[0] || authorFull;
  const lastName = nameParts.slice(1).join(' ');
  const todayIso = new Date().toISOString().slice(0, 10);

  const fb2Sections = sections
    .map((sec) => {
      const titleXml = sec.title
        ? `<title><p>${escapeXml(sec.title)}</p></title>\n`
        : '';
      const bodyXml = sec.paragraphs
        .map((line) => (line.trim() ? `<p>${escapeXml(line)}</p>` : '<empty-line/>'))
        .join('\n');
      return `<section>\n${titleXml}${bodyXml}\n</section>`;
    })
    .join('\n');

  const xml = `<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
  <description>
    <title-info>
      <genre>prose</genre>
      <author>
        <first-name>${escapeXml(firstName)}</first-name>
        ${lastName ? `<last-name>${escapeXml(lastName)}</last-name>` : ''}
      </author>
      <book-title>${escapeXml(work.title.trim())}</book-title>
      ${work.slogan?.trim() ? `<annotation><p>${escapeXml(work.slogan.trim())}</p></annotation>` : ''}
      <lang>uk</lang>
    </title-info>
    <document-info>
      <author>
        <first-name>${escapeXml(firstName)}</first-name>
        ${lastName ? `<last-name>${escapeXml(lastName)}</last-name>` : ''}
      </author>
      <date value="${todayIso}">${todayIso}</date>
      <id>${escapeXml(`dankiv-${work.id}`)}</id>
      <version>1.0</version>
    </document-info>
  </description>
  <body>
    <title><p>${escapeXml(work.title.trim())}</p></title>
    ${fb2Sections}
  </body>
</FictionBook>`;

  return new Blob([xml], { type: 'application/x-fictionbook+xml;charset=utf-8' });
}

// --- Minimal zero-dependency ZIP writer for valid EPUB 2/3 packages ---

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipInputEntry {
  name: string;
  data: Uint8Array;
  utf8?: boolean;
}

function buildZipArchive(entries: ZipInputEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);
    const flags = entry.utf8 === false ? 0 : 0x0800;

    // Local File Header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, 0, true); // STORE compression
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    // Central Directory Header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, data);
    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const result = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of localParts) {
    result.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    result.set(part, cursor);
    cursor += part.length;
  }
  result.set(eocd, cursor);
  return result;
}

function generateEpub(work: ExportableProseWork, sections: ExportSection[]): Blob {
  const encoder = new TextEncoder();
  const author = work.authorName?.trim() || 'Андрій Даньків';
  const bookTitle = work.title.trim();
  const uid = `urn:uuid:dankiv-${work.id.replace(/[^a-zA-Z0-9_-]/g, '') || 'work'}`;
  const modifiedIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const stylesCss = `body { font-family: Georgia, serif; line-height: 1.65; margin: 1.5em; }
h1 { font-size: 1.8em; line-height: 1.25; margin: 0 0 0.4em; }
h2 { font-size: 1.3em; line-height: 1.3; margin: 1.2em 0 0.8em; }
p { margin: 0 0 0.7em; text-indent: 1.2em; }
p.no-indent { text-indent: 0; }
.title-page { text-align: center; margin-top: 25%; }
.meta { font-size: 0.95em; opacity: 0.75; margin-top: 0.6em; }
.spacer { height: 0.8em; }`;

  const titleXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="uk" lang="uk">
<head>
  <meta charset="UTF-8"/>
  <title>${escapeXml(bookTitle)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <div class="title-page">
    <h1>${escapeXml(bookTitle)}</h1>
    <p class="no-indent meta">${escapeXml(author)}</p>
    ${work.genre?.trim() ? `<p class="no-indent meta">${escapeXml(work.genre.trim())}</p>` : ''}
    ${work.slogan?.trim() ? `<p class="no-indent meta"><em>${escapeXml(work.slogan.trim())}</em></p>` : ''}
  </div>
</body>
</html>`;

  const chapterFiles = sections.map((sec, idx) => {
    const fileName = `chapter-${idx + 1}.xhtml`;
    const chapterTitle = sec.title || (idx === 0 ? bookTitle : `Частина ${idx + 1}`);
    const bodyParas = sec.paragraphs
      .map((line) => (line.trim() ? `<p>${escapeXml(line)}</p>` : '<div class="spacer"></div>'))
      .join('\n    ');

    const xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="uk" lang="uk">
<head>
  <meta charset="UTF-8"/>
  <title>${escapeXml(chapterTitle)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  ${sec.title ? `<h2>${escapeXml(sec.title)}</h2>` : ''}
  ${bodyParas}
</body>
</html>`;

    return {
      id: `chapter-${idx + 1}`,
      fileName,
      title: chapterTitle,
      xhtml,
    };
  });

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="uk" lang="uk">
<head>
  <meta charset="UTF-8"/>
  <title>Зміст</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Зміст</h1>
    <ol>
      <li><a href="title.xhtml">${escapeXml(bookTitle)}</a></li>
      ${chapterFiles
        .map((ch) => `<li><a href="${ch.fileName}">${escapeXml(ch.title)}</a></li>`)
        .join('\n      ')}
    </ol>
  </nav>
</body>
</html>`;

  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeXml(uid)}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(bookTitle)}</text></docTitle>
  <navMap>
    <navPoint id="navpoint-title" playOrder="1">
      <navLabel><text>${escapeXml(bookTitle)}</text></navLabel>
      <content src="title.xhtml"/>
    </navPoint>
    ${chapterFiles
      .map(
        (ch, idx) => `<navPoint id="navpoint-${idx + 2}" playOrder="${idx + 2}">
      <navLabel><text>${escapeXml(ch.title)}</text></navLabel>
      <content src="${ch.fileName}"/>
    </navPoint>`
      )
      .join('\n    ')}
  </navMap>
</ncx>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId" xml:lang="uk">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="BookId">${escapeXml(uid)}</dc:identifier>
    <dc:title>${escapeXml(bookTitle)}</dc:title>
    <dc:creator>${escapeXml(author)}</dc:creator>
    <dc:language>uk</dc:language>
    <meta property="dcterms:modified">${modifiedIso}</meta>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="styles.css" media-type="text/css"/>
    <item id="title" href="title.xhtml" media-type="application/xhtml+xml"/>
    ${chapterFiles
      .map((ch) => `<item id="${ch.id}" href="${ch.fileName}" media-type="application/xhtml+xml"/>`)
      .join('\n    ')}
  </manifest>
  <spine toc="ncx">
    <itemref idref="title"/>
    ${chapterFiles.map((ch) => `<itemref idref="${ch.id}"/>`).join('\n    ')}
  </spine>
</package>`;

  const zipBytes = buildZipArchive([
    { name: 'mimetype', data: encoder.encode('application/epub+zip'), utf8: false },
    { name: 'META-INF/container.xml', data: encoder.encode(containerXml) },
    { name: 'OEBPS/content.opf', data: encoder.encode(contentOpf) },
    { name: 'OEBPS/styles.css', data: encoder.encode(stylesCss) },
    { name: 'OEBPS/toc.ncx', data: encoder.encode(tocNcx) },
    { name: 'OEBPS/nav.xhtml', data: encoder.encode(navXhtml) },
    { name: 'OEBPS/title.xhtml', data: encoder.encode(titleXhtml) },
    ...chapterFiles.map((ch) => ({
      name: `OEBPS/${ch.fileName}`,
      data: encoder.encode(ch.xhtml),
    })),
  ]);

  return new Blob([zipBytes as Uint8Array<ArrayBuffer>], { type: 'application/epub+zip' });
}

export function exportProseWorkToBlob(
  work: ExportableProseWork,
  format: ProseExportFormat
): { blob: Blob; fileName: string } {
  const sections = buildExportSections(work);
  const formatMeta = PROSE_EXPORT_FORMATS.find((f) => f.id === format);
  const ext = formatMeta?.ext || `.${format}`;
  const fileName = sanitizeExportFileName(work.title, work.id, ext);

  let blob: Blob;
  switch (format) {
    case 'epub':
      blob = generateEpub(work, sections);
      break;
    case 'fb2':
      blob = generateFb2(work, sections);
      break;
    case 'rtf':
      blob = generateRtf(work, sections);
      break;
    case 'html':
      blob = generateHtml(work, sections);
      break;
    case 'md':
      blob = generateMarkdown(work, sections);
      break;
    case 'txt':
    default:
      blob = generateTxt(work, sections);
      break;
  }

  return { blob, fileName };
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}
