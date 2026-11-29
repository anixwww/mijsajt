import nodemailer from 'nodemailer';
import type { OrderRecord, PurchasedAccess, ShippingDetails } from '../src/types.ts';
import type { SiteDatabase } from './seedData.ts';
import { saveDatabase } from './db.ts';
import { emitProductionAlert } from './monitoring.ts';

export interface ReceiptEmailOptions {
  baseUrl?: string;
  cleanName?: string;
  cleanEmail?: string;
  decryptPii?: (order: OrderRecord) => {
    buyerName?: string;
    buyerEmail?: string;
    shipping?: ShippingDetails;
  } | null;
}

export interface ReceiptDispatchPayload {
  to: string;
  from: string;
  subject: string;
  text: string;
  html: string;
}

type TestReceiptTransport = (payload: ReceiptDispatchPayload) => Promise<void>;

let testReceiptTransport: TestReceiptTransport | null = null;
let missingMailerAlertEmitted = false;
const inflightReceiptOrderCodes = new Set<string>();

export function setReceiptMailerTestTransport(fn: TestReceiptTransport | null): void {
  testReceiptTransport = fn;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidEmailAddress(email: string): boolean {
  const clean = email.trim();
  if (!clean || clean.length > 180) return false;
  if (/[\r\n<>]/.test(clean)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean);
}

function formatKyivDateTime(isoString?: string): string {
  const ms = isoString ? Date.parse(isoString) : Date.now();
  const date = Number.isFinite(ms) ? new Date(ms) : new Date();
  try {
    return new Intl.DateTimeFormat('uk-UA', {
      timeZone: 'Europe/Kyiv',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

function getItemTypeLabel(item: PurchasedAccess): string {
  switch (item.type) {
    case 'prose_access':
      return 'Повний доступ до прози';
    case 'ebook':
      return 'Електронна книга';
    case 'wip_gdoc':
      return 'Гостьовий доступ (Google Документ)';
    case 'paper_book':
      return 'Паперова книга (Нова Пошта)';
    case 'poem_frame':
      return 'Скляна антирамка (Нова Пошта)';
    case 'painting':
      return 'Оригінальна картина (Нова Пошта)';
    default:
      return 'Придбання';
  }
}

function getMailFromAddress(fallbackContactEmail?: string): string {
  const explicitFrom =
    process.env.SMTP_FROM?.trim() ||
    process.env.MAIL_FROM?.trim() ||
    process.env.RESEND_FROM?.trim() ||
    '';
  if (explicitFrom) return explicitFrom;

  const smtpUser = process.env.SMTP_USER?.trim() || '';
  if (isValidEmailAddress(smtpUser)) {
    return `Андрій Даньків <${smtpUser}>`;
  }

  if (fallbackContactEmail && isValidEmailAddress(fallbackContactEmail)) {
    return `Андрій Даньків <${fallbackContactEmail.trim()}>`;
  }
  return 'Андрій Даньків <onboarding@resend.dev>';
}

function buildReceiptContent(params: {
  orderRecord: OrderRecord;
  buyerName: string;
  baseUrl: string;
  shipping?: ShippingDetails;
  contactEmail?: string;
}): { subject: string; text: string; html: string } {
  const { orderRecord, buyerName, baseUrl, shipping, contactEmail } = params;
  const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
  const paidDateLabel = formatKyivDateTime(orderRecord.payment?.paidAt || orderRecord.createdAt);
  const providerLabel = orderRecord.payment?.providerLabel || 'Монобанк';
  const transactionId = orderRecord.payment?.transactionId || orderRecord.orderCode;
  const safeBuyerName = buyerName.trim() || 'Читачу';
  const isProseOnly =
    orderRecord.items.length > 0 && orderRecord.items.every((it) => it.type === 'prose_access');
  const restoreUrl = isProseOnly && orderRecord.items[0]
    ? `${cleanBaseUrl}/#prose/${encodeURIComponent(orderRecord.items[0].proseId || orderRecord.items[0].productId)}`
    : `${cleanBaseUrl}/#store`;

  const subject = `Квитанція про оплату #${orderRecord.orderCode} — Андрій Даньків`;

  const textLines: string[] = [
    `Вітаємо, ${safeBuyerName}!`,
    '',
    `Дякуємо за придбання на сайті «Андрій Даньків — Письменник». Оплату підтверджено.`,
    '',
    `Номер замовлення: #${orderRecord.orderCode}`,
    `Дата та час: ${paidDateLabel}`,
    `Спосіб оплати: ${providerLabel}`,
    `Ідентифікатор операції: ${transactionId}`,
    `Сума до сплати: ${orderRecord.totalUah} грн`,
    '',
    'Придбані позиції:',
    ...orderRecord.items.map((item, idx) => {
      const linkLine =
        item.type === 'prose_access'
          ? ` — Читати: ${cleanBaseUrl}/#prose/${encodeURIComponent(item.proseId || item.productId)}`
          : item.type === 'ebook'
            ? ` — Завантажити: ${cleanBaseUrl}${item.downloadUrl || `/api/ebooks/${encodeURIComponent(item.productId)}/download?order=${encodeURIComponent(orderRecord.orderCode)}`}`
            : item.type === 'wip_gdoc' && item.gdocGuestUrl
              ? ` — Документ: ${item.gdocGuestUrl}`
              : '';
      return `${idx + 1}. ${item.title} (${getItemTypeLabel(item)})${linkLine}`;
    }),
  ];

  if (shipping) {
    textLines.push(
      '',
      'Дані доставки (Нова Пошта):',
      `Отримувач: ${shipping.recipientName}`,
      `Населений пункт: ${shipping.city}`,
      `Відділення / поштомат: ${shipping.addressOrBranch}`
    );
  }

  textLines.push(
    '',
    `Відкрити придбане або відновити доступ на будь-якому пристрої: ${restoreUrl}`,
    `Для відновлення доступу вкажіть код замовлення #${orderRecord.orderCode} або цей email.`,
    contactEmail ? `Підтримка читачів: ${contactEmail}` : ''
  );

  const itemsHtml = orderRecord.items
    .map((item) => {
      const typeLabel = escapeHtml(getItemTypeLabel(item));
      const title = escapeHtml(item.title);
      let actionHtml = '';
      if (item.type === 'prose_access') {
        const href = escapeHtml(
          `${cleanBaseUrl}/#prose/${encodeURIComponent(item.proseId || item.productId)}`
        );
        actionHtml = `<div style="margin-top:8px;"><a href="${href}" style="display:inline-block;padding:8px 14px;background:#161614;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">Читати твір</a></div>`;
      } else if (item.type === 'ebook') {
        const dlPath =
          item.downloadUrl ||
          `/api/ebooks/${encodeURIComponent(item.productId)}/download?order=${encodeURIComponent(orderRecord.orderCode)}`;
        const href = escapeHtml(`${cleanBaseUrl}${dlPath}`);
        actionHtml = `<div style="margin-top:8px;"><a href="${href}" style="display:inline-block;padding:8px 14px;background:#161614;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">Завантажити електронну книгу</a></div>`;
      } else if (item.type === 'wip_gdoc' && item.gdocGuestUrl) {
        const href = escapeHtml(item.gdocGuestUrl);
        actionHtml = `<div style="margin-top:8px;"><a href="${href}" style="display:inline-block;padding:8px 14px;background:#161614;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">Відкрити Google Документ</a></div>`;
      }

      return `
        <tr>
          <td style="padding:14px 0;border-bottom:1px solid #e7e3da;">
            <div style="font-size:12px;color:#6c6a64;margin-bottom:4px;">${typeLabel}</div>
            <div style="font-size:16px;font-weight:600;color:#161614;">${title}</div>
            ${actionHtml}
          </td>
        </tr>
      `;
    })
    .join('');

  const shippingHtml = shipping
    ? `
      <div style="margin-top:20px;padding:14px 16px;background:#f7f4ee;border-radius:10px;font-size:13px;line-height:1.6;color:#2b2b27;">
        <div style="font-weight:600;color:#161614;margin-bottom:4px;">Доставка Новою Поштою</div>
        <div>Отримувач: ${escapeHtml(shipping.recipientName)}</div>
        <div>Місто: ${escapeHtml(shipping.city)}</div>
        <div>Відділення / поштомат: ${escapeHtml(shipping.addressOrBranch)}</div>
      </div>
    `
    : '';

  const html = `<!doctype html>
<html lang="uk">
  <body style="margin:0;padding:24px 12px;background:#f4f0e8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#161614;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e7e3da;">
      <tr>
        <td style="padding:28px 28px 20px;background:#161614;color:#ffffff;">
          <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:#c7c2b8;margin-bottom:6px;">Андрій Даньків · Письменник</div>
          <h1 style="margin:0;font-size:22px;line-height:1.3;font-weight:600;">Квитанція про оплату</h1>
          <div style="margin-top:8px;font-size:13px;color:#d8d3c9;">Замовлення #${escapeHtml(orderRecord.orderCode)}</div>
        </td>
      </tr>
      <tr>
        <td style="padding:24px 28px;">
          <p style="margin:0 0 16px;font-size:15px;line-height:1.6;">Вітаємо, <strong>${escapeHtml(safeBuyerName)}</strong>! Оплату успішно підтверджено, а доступ відкрито.</p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#faf8f4;border-radius:12px;padding:14px 16px;font-size:13px;line-height:1.7;">
            <tr><td style="color:#6c6a64;">Код замовлення</td><td style="text-align:right;font-weight:600;font-family:monospace;">#${escapeHtml(orderRecord.orderCode)}</td></tr>
            <tr><td style="color:#6c6a64;">Дата</td><td style="text-align:right;">${escapeHtml(paidDateLabel)}</td></tr>
            <tr><td style="color:#6c6a64;">Оплата</td><td style="text-align:right;">${escapeHtml(providerLabel)}</td></tr>
            <tr><td style="color:#6c6a64;">Сума</td><td style="text-align:right;font-weight:700;font-size:15px;">${escapeHtml(orderRecord.totalUah)} ₴</td></tr>
          </table>

          <h2 style="margin:22px 0 6px;font-size:14px;text-transform:uppercase;letter-spacing:0.04em;color:#6c6a64;">Придбані позиції</h2>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
            ${itemsHtml}
          </table>

          ${shippingHtml}

          <div style="margin-top:22px;padding-top:16px;border-top:1px solid #e7e3da;font-size:12px;line-height:1.6;color:#6c6a64;">
            Ви завжди можете відновити доступ на будь-якому пристрої у розділі <a href="${escapeHtml(restoreUrl)}" style="color:#161614;font-weight:600;">«Мої придбання»</a> за цим email або кодом <strong>#${escapeHtml(orderRecord.orderCode)}</strong>.
            ${contactEmail ? `<br />Питання щодо замовлення: <a href="mailto:${escapeHtml(contactEmail)}" style="color:#161614;">${escapeHtml(contactEmail)}</a>` : ''}
          </div>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return {
    subject,
    text: textLines.filter(Boolean).join('\n'),
    html,
  };
}

async function dispatchReceiptEmail(payload: ReceiptDispatchPayload): Promise<boolean> {
  if (testReceiptTransport) {
    await testReceiptTransport(payload);
    return true;
  }

  if (process.env.NODE_TEST_CONTEXT) {
    return false;
  }

  const resendApiKey = process.env.RESEND_API_KEY?.trim() || '';
  if (resendApiKey) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: payload.from,
        to: [payload.to],
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Resend HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    return true;
  }

  const smtpUser = process.env.SMTP_USER?.trim() || '';
  const smtpPass = process.env.SMTP_PASS?.trim() || '';
  const rawSmtpHost = process.env.SMTP_HOST?.trim() || '';
  const smtpHost =
    rawSmtpHost ||
    (smtpUser.toLowerCase().endsWith('@gmail.com') ? 'smtp.gmail.com' : '');

  if (smtpHost && smtpUser && smtpPass) {
    const portRaw = Number(process.env.SMTP_PORT || 587);
    const port = Number.isFinite(portRaw) && portRaw > 0 ? Math.round(portRaw) : 587;
    const secureEnv = (process.env.SMTP_SECURE || '').trim().toLowerCase();
    const secure = secureEnv === 'true' || port === 465;

    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port,
      secure,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });

    await transporter.sendMail({
      from: payload.from,
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
    });
    return true;
  }

  if (!missingMailerAlertEmitted) {
    missingMailerAlertEmitted = true;
    emitProductionAlert({
      alertType: 'MAILER_NOT_CONFIGURED',
      severity: 'WARNING',
      message:
        'Receipt email skipped: configure RESEND_API_KEY or SMTP_HOST/SMTP_USER/SMTP_PASS to deliver buyer receipts.',
    });
  }
  return false;
}

export async function sendOrderReceiptEmailIfNeeded(
  db: SiteDatabase,
  orderRecord: OrderRecord,
  options: ReceiptEmailOptions = {}
): Promise<boolean> {
  if (!orderRecord?.orderCode || orderRecord.payment?.status !== 'paid') {
    return false;
  }
  if (orderRecord.payment.receiptEmailSentAt) {
    return false;
  }
  if (inflightReceiptOrderCodes.has(orderRecord.orderCode)) {
    return false;
  }

  const decryptedPii =
    options.decryptPii ? options.decryptPii(orderRecord) : null;
  const resolvedEmail = (
    options.cleanEmail ||
    decryptedPii?.buyerEmail ||
    (!orderRecord.encryptedPii ? orderRecord.buyerEmail : '') ||
    ''
  )
    .trim()
    .toLowerCase();

  if (!isValidEmailAddress(resolvedEmail)) {
    return false;
  }

  const resolvedName = (
    options.cleanName ||
    decryptedPii?.buyerName ||
    orderRecord.buyerName ||
    'Читачу'
  ).trim();

  const resolvedShipping = decryptedPii?.shipping || orderRecord.shipping;
  const baseUrl =
    options.baseUrl ||
    process.env.APP_URL?.trim() ||
    'http://localhost:3000';

  const { subject, text, html } = buildReceiptContent({
    orderRecord,
    buyerName: resolvedName,
    baseUrl,
    shipping: resolvedShipping,
    contactEmail: db.contactEmail,
  });

  const payload: ReceiptDispatchPayload = {
    to: resolvedEmail,
    from: getMailFromAddress(db.contactEmail),
    subject,
    text,
    html,
  };

  inflightReceiptOrderCodes.add(orderRecord.orderCode);
  try {
    const sent = await dispatchReceiptEmail(payload);
    if (sent && orderRecord.payment) {
      orderRecord.payment.receiptEmailSentAt = new Date().toISOString();
      saveDatabase(db, {
        bumpCatalogRevision: false,
        flushDelayMs: 0,
        slices: [],
        ordersDirty: [orderRecord.orderCode],
      });
    }
    return sent;
  } catch (err) {
    emitProductionAlert({
      alertType: 'RECEIPT_EMAIL_FAILED',
      severity: 'ERROR',
      message: 'Failed to send purchase receipt email',
      error: err,
      context: {
        orderCode: orderRecord.orderCode,
      },
    });
    return false;
  } finally {
    inflightReceiptOrderCodes.delete(orderRecord.orderCode);
  }
}
