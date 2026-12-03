/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AuthorAnalyticsReport } from '../types.ts';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatDurationSec(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds));
  if (sec < 60) return `${sec} с`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (mins < 60) return `${mins} хв ${rem.toString().padStart(2, '0')} с`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours} год ${remMins} хв`;
}

export function formatAnalyticsAsTxt(report: AuthorAnalyticsReport, generatedAt: string): string {
  const lines: string[] = [];
  lines.push('========================================================================');
  lines.push('                    АНАЛІТИЧНИЙ ЗВІТ САЙТУ');
  lines.push(`                    Згенеровано: ${generatedAt}`);
  lines.push('========================================================================');
  lines.push('');

  lines.push('--- ПІДСУМОК ЗАГАЛЬНИХ ПОКАЗНИКІВ ---');
  lines.push(`Унікальних відвідувачів (увесь час): ${report.visits.allTimeUniqueVisitors}`);
  lines.push(`Сесій відстежено: ${report.summary.totalSessions}`);
  lines.push(`Кліків усього: ${report.summary.totalClicks}`);
  lines.push(`Зафіксовано виходів: ${report.summary.totalExits}`);
  lines.push(`Середній час на сайті: ${formatDurationSec(report.summary.avgSessionSeconds)}`);
  lines.push(`Встановлень PWA на пристрій: ${report.pwaInstallsCount}`);
  lines.push('');

  for (const periodKey of ['day', 'week', 'month'] as const) {
    const p = report.visits[periodKey];
    lines.push(`--- ПЕРІОД: ${p.label.toUpperCase()} ---`);
    lines.push(`Усього візитів: ${p.totalVisits}`);
    lines.push(`Унікальних відвідувачів: ${p.uniqueVisitors}`);
    lines.push(`Нових відвідувачів: ${p.newVisitors}`);
    lines.push(`Повторних візитів: ${p.returningVisitors}`);
    if (p.peakLabel) {
      lines.push(`Піковий момент: ${p.peakLabel} (${p.peakVisits} віз.)`);
    }
    if (p.deltaPercent !== null) {
      lines.push(`Динаміка до попереднього періоду: ${p.deltaPercent > 0 ? `+${p.deltaPercent}%` : `${p.deltaPercent}%`}`);
    }
    lines.push('');

    if (p.referrers.length > 0) {
      lines.push('Джерела переходів:');
      for (const r of p.referrers) {
        lines.push(`  - ${r.label}: ${r.visits} віз. (${r.sharePercent}%)`);
      }
      lines.push('');
    }

    if (p.entrySections.length > 0) {
      lines.push('Точки входу (розділи):');
      for (const e of p.entrySections) {
        lines.push(`  - ${e.label}: ${e.visits} віз. (${e.sharePercent}%)`);
      }
      lines.push('');
    }

    if (p.devices.length > 0) {
      lines.push('Пристрої:');
      for (const d of p.devices) {
        lines.push(`  - ${d.label}: ${d.visits} віз. (${d.sharePercent}%)`);
      }
      lines.push('');
    }
  }

  if (report.clicks.length > 0) {
    lines.push('--- ТОП КЛІКІВ ТА ВЗАЄМОДІЙ ---');
    for (const c of report.clicks) {
      lines.push(`  - [${c.category}] ${c.label}: ${c.clicks} кліків`);
    }
    lines.push('');
  }

  if (report.dwell.length > 0) {
    lines.push('--- НА ЧОМУ ЗАТРИМУЮТЬСЯ НАЙДОВШЕ ---');
    for (const dw of report.dwell) {
      lines.push(`  - ${dw.label}: загалом ${formatDurationSec(dw.totalSeconds)} (сер. ${formatDurationSec(dw.avgSeconds)}, макс. ${formatDurationSec(dw.maxSeconds)}, сесій: ${dw.sessionsCount})`);
    }
    lines.push('');
  }

  if (report.exits.length > 0) {
    lines.push('--- МОМЕНТИ ВИХОДУ З САЙТУ ---');
    for (const ex of report.exits) {
      lines.push(`  - ${ex.label}: ${ex.exits} виходів (${ex.sharePercent}%)`);
    }
    lines.push('');
  }

  lines.push('========================================================================');
  lines.push('Кінець аналітичного звіту');
  lines.push('========================================================================');

  return lines.join('\n');
}

export function formatAnalyticsAsDocHtml(report: AuthorAnalyticsReport, generatedAt: string): string {
  const escape = escapeHtml;
  const p = report.visits.week;

  return `<!DOCTYPE html>
<html lang="uk">
<head>
<meta charset="utf-8">
<title>Аналітичний звіт сайту</title>
<style>
  body { font-family: 'Segoe UI', Arial, sans-serif; color: #1e1e1e; padding: 24px; line-height: 1.5; }
  h1 { font-size: 22px; border-bottom: 2px solid #2d4a22; padding-bottom: 8px; color: #2d4a22; }
  h2 { font-size: 16px; margin-top: 24px; color: #333; border-bottom: 1px solid #ddd; padding-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin-top: 10px; margin-bottom: 20px; font-size: 12px; }
  th, td { border: 1px solid #d0d0d0; padding: 8px 10px; text-align: left; }
  th { background-color: #f2f6ee; color: #2d4a22; }
  .kpi-grid { display: flex; gap: 15px; margin-bottom: 20px; }
  .kpi-box { background: #f8faf6; border: 1px solid #d8e4d0; padding: 12px 16px; border-radius: 8px; flex: 1; }
  .kpi-val { font-size: 20px; font-weight: bold; color: #2d4a22; margin-top: 4px; }
  .meta { font-size: 11px; color: #666; margin-bottom: 20px; }
</style>
</head>
<body>
  <h1>Аналітичний звіт відвідувань та поведінки</h1>
  <div class="meta">Згенеровано: ${escape(generatedAt)}</div>

  <div class="kpi-grid">
    <div class="kpi-box">
      <div>Унікальних відвідувачів</div>
      <div class="kpi-val">${report.visits.allTimeUniqueVisitors}</div>
    </div>
    <div class="kpi-box">
      <div>Сесій відстежено</div>
      <div class="kpi-val">${report.summary.totalSessions}</div>
    </div>
    <div class="kpi-box">
      <div>Середній час</div>
      <div class="kpi-val">${escape(formatDurationSec(report.summary.avgSessionSeconds))}</div>
    </div>
    <div class="kpi-box">
      <div>Встановлень PWA</div>
      <div class="kpi-val">${report.pwaInstallsCount}</div>
    </div>
  </div>

  <h2>Основні показники за тиждень</h2>
  <table>
    <tr><th>Показник</th><th>Значення</th></tr>
    <tr><td>Усього візитів</td><td><b>${p.totalVisits}</b></td></tr>
    <tr><td>Унікальних відвідувачів</td><td><b>${p.uniqueVisitors}</b></td></tr>
    <tr><td>Нових відвідувачів</td><td>${p.newVisitors}</td></tr>
    <tr><td>Повторних візитів</td><td>${p.returningVisitors}</td></tr>
    <tr><td>Піковий момент</td><td>${escape(p.peakLabel || '—')} (${p.peakVisits} віз.)</td></tr>
  </table>

  <h2>Джерела переходів</h2>
  <table>
    <tr><th>Джерело</th><th>Візитів</th><th>Частка</th></tr>
    ${
      p.referrers.length === 0
        ? '<tr><td colspan="3">Немає даних</td></tr>'
        : p.referrers.map((r) => `<tr><td>${escape(r.label)}</td><td>${r.visits}</td><td>${r.sharePercent}%</td></tr>`).join('')
    }
  </table>

  <h2>Точки входу</h2>
  <table>
    <tr><th>Розділ</th><th>Візитів</th><th>Частка</th></tr>
    ${
      p.entrySections.length === 0
        ? '<tr><td colspan="3">Немає даних</td></tr>'
        : p.entrySections.map((e) => `<tr><td>${escape(e.label)}</td><td>${e.visits}</td><td>${e.sharePercent}%</td></tr>`).join('')
    }
  </table>

  <h2>Топ кліків</h2>
  <table>
    <tr><th>Елемент / Дія</th><th>Категорія</th><th>Кліків</th></tr>
    ${
      report.clicks.length === 0
        ? '<tr><td colspan="3">Немає даних</td></tr>'
        : report.clicks.map((c) => `<tr><td>${escape(c.label)}</td><td>${escape(c.category)}</td><td><b>${c.clicks}</b></td></tr>`).join('')
    }
  </table>

  <h2>На чому затримуються найдовше</h2>
  <table>
    <tr><th>Елемент</th><th>Загальний час</th><th>Середній час</th><th>Сесій</th></tr>
    ${
      report.dwell.length === 0
        ? '<tr><td colspan="4">Немає даних</td></tr>'
        : report.dwell.map((dw) => `<tr><td>${escape(dw.label)}</td><td><b>${escape(formatDurationSec(dw.totalSeconds))}</b></td><td>${escape(formatDurationSec(dw.avgSeconds))}</td><td>${dw.sessionsCount}</td></tr>`).join('')
    }
  </table>

  <h2>Моменти виходу з сайту</h2>
  <table>
    <tr><th>Момент / Розділ виходу</th><th>Виходів</th><th>Частка</th></tr>
    ${
      report.exits.length === 0
        ? '<tr><td colspan="3">Немає даних</td></tr>'
        : report.exits.map((ex) => `<tr><td>${escape(ex.label)}</td><td><b>${ex.exits}</b></td><td>${ex.sharePercent}%</td></tr>`).join('')
    }
  </table>
</body>
</html>`;
}

export async function renderAnalyticsPdfBytes(report: AuthorAnalyticsReport, generatedAt: string): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 1700; // A4 ratio ~ 1:1.414 at high resolution
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  // Page 1: Summary & Week visits
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 1200, 1700);

  ctx.fillStyle = '#2d4a22';
  ctx.font = 'bold 36px "Segoe UI", Arial, sans-serif';
  ctx.fillText('Аналітичний звіт сайту', 80, 100);

  ctx.fillStyle = '#666666';
  ctx.font = '16px "Segoe UI", Arial, sans-serif';
  ctx.fillText(`Згенеровано: ${generatedAt}`, 80, 140);

  // Draw KPI Boxes
  const kpis = [
    { label: 'Унікальних (увесь час)', val: String(report.visits.allTimeUniqueVisitors) },
    { label: 'Сесій відстежено', val: String(report.summary.totalSessions) },
    { label: 'Середній час', val: formatDurationSec(report.summary.avgSessionSeconds) },
    { label: 'Встановлень PWA', val: String(report.pwaInstallsCount) },
  ];

  let startX = 80;
  let startY = 180;
  const boxW = 245;
  const boxH = 110;
  for (const kpi of kpis) {
    ctx.fillStyle = '#f4f8f0';
    ctx.strokeStyle = '#d0e2c4';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(startX, startY, boxW, boxH, 12);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#555555';
    ctx.font = '14px "Segoe UI", Arial, sans-serif';
    ctx.fillText(kpi.label, startX + 20, startY + 35);

    ctx.fillStyle = '#1e3814';
    ctx.font = 'bold 26px "Segoe UI", Arial, sans-serif';
    ctx.fillText(kpi.val, startX + 20, startY + 80);

    startX += boxW + 20;
  }

  // Week visits table headers
  startY = 340;
  ctx.fillStyle = '#2d4a22';
  ctx.font = 'bold 22px "Segoe UI", Arial, sans-serif';
  ctx.fillText('Основні показники за тиждень', 80, startY);

  startY += 20;
  const p = report.visits.week;
  const rows = [
    ['Усього візитів', String(p.totalVisits)],
    ['Унікальних відвідувачів', String(p.uniqueVisitors)],
    ['Нових відвідувачів', String(p.newVisitors)],
    ['Повторних візитів', String(p.returningVisitors)],
    ['Піковий момент', `${p.peakLabel || '—'} (${p.peakVisits} віз.)`],
  ];

  for (const row of rows) {
    startY += 50;
    ctx.fillStyle = '#f9fbf7';
    ctx.fillRect(80, startY, 1040, 45);
    ctx.fillStyle = '#333333';
    ctx.font = '16px "Segoe UI", Arial, sans-serif';
    ctx.fillText(row[0], 100, startY + 28);
    ctx.font = 'bold 16px "Segoe UI", Arial, sans-serif';
    ctx.fillText(row[1], 800, startY + 28);
  }

  // Top clicks section
  startY += 80;
  ctx.fillStyle = '#2d4a22';
  ctx.font = 'bold 22px "Segoe UI", Arial, sans-serif';
  ctx.fillText('Топ кліків та взаємодій', 80, startY);

  const topClicks = report.clicks.slice(0, 6);
  for (const c of topClicks) {
    startY += 46;
    ctx.fillStyle = '#f9fbf7';
    ctx.fillRect(80, startY, 1040, 40);
    ctx.fillStyle = '#333333';
    ctx.font = '15px "Segoe UI", Arial, sans-serif';
    ctx.fillText(c.label, 100, startY + 26);
    ctx.fillStyle = '#2d4a22';
    ctx.font = 'bold 15px "Segoe UI", Arial, sans-serif';
    ctx.fillText(`${c.clicks} кліків`, 940, startY + 26);
  }

  const jpegUrl = canvas.toDataURL('image/jpeg', 0.92);
  const base64Data = jpegUrl.split(',')[1];
  const binaryString = atob(base64Data);
  const jpegBytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    jpegBytes[i] = binaryString.charCodeAt(i);
  }

  // Construct valid %PDF-1.4 with embedded JPEG
  const obj1 = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  const obj2 = '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n';
  const obj3 = `3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources 4 0 R /MediaBox [0 0 612 892] /Contents 5 0 R >>\nendobj\n`;
  const obj4 = '4 0 obj\n<< /ProcSet [/PDF /ImageC] /XObject << /Im1 6 0 R >> >>\nendobj\n';
  const contentStream = 'q\n612 0 0 892 0 0 cm\n/Im1 Do\nQ\n';
  const obj5 = `5 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream\nendobj\n`;
  const obj6 = `6 0 obj\n<< /Type /XObject /Subtype /Image /Width 1200 /Height 1700 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`;

  const enc = new TextEncoder();
  const header = enc.encode('%PDF-1.4\n');
  const part1 = enc.encode(obj1 + obj2 + obj3 + obj4 + obj5 + obj6);
  const part2 = jpegBytes;
  const part3 = enc.encode('\nendstream\nendobj\n');

  const offsets = [
    header.length,
    header.length + enc.encode(obj1).length,
    header.length + enc.encode(obj1 + obj2).length,
    header.length + enc.encode(obj1 + obj2 + obj3).length,
    header.length + enc.encode(obj1 + obj2 + obj3 + obj4).length,
    header.length + enc.encode(obj1 + obj2 + obj3 + obj4 + obj5).length,
    header.length + enc.encode(obj1 + obj2 + obj3 + obj4 + obj5 + obj6).length + part2.length + enc.encode('\nendstream\n').length,
  ];

  const xrefStr = `xref\n0 7\n0000000000 65535 f \n` +
    offsets.slice(0, 6).map((off) => String(off).padStart(10, '0') + ' 00000 n \n').join('') +
    `trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n` +
    (header.length + part1.length + part2.length + part3.length) +
    `\n%%EOF`;

  const trailerBytes = enc.encode(xrefStr);
  const totalLength = header.length + part1.length + part2.length + part3.length + trailerBytes.length;
  const pdfBytes = new Uint8Array(totalLength);

  let offset = 0;
  pdfBytes.set(header, offset); offset += header.length;
  pdfBytes.set(part1, offset); offset += part1.length;
  pdfBytes.set(part2, offset); offset += part2.length;
  pdfBytes.set(part3, offset); offset += part3.length;
  pdfBytes.set(trailerBytes, offset);

  return pdfBytes;
}

export function exportAnalyticsReport(report: AuthorAnalyticsReport, format: 'txt' | 'doc' | 'pdf'): void {
  const dateStr = new Date().toISOString().slice(0, 10);
  if (format === 'txt') {
    const txtContent = '\uFEFF' + formatAnalyticsAsTxt(report, new Date().toLocaleString('uk-UA'));
    const blob = new Blob([txtContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `analytics_report_${dateStr}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } else if (format === 'doc') {
    const htmlContent = formatAnalyticsAsDocHtml(report, new Date().toLocaleString('uk-UA'));
    const blob = new Blob(['\uFEFF' + htmlContent], { type: 'application/msword;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `analytics_report_${dateStr}.doc`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } else if (format === 'pdf') {
    void renderAnalyticsPdfBytes(report, new Date().toLocaleString('uk-UA')).then((pdfBytes) => {
      const blob = new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `analytics_report_${dateStr}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    });
  }
}
