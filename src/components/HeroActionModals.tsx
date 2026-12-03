import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  Mail,
  Pencil,
  Settings2,
  X,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { memo, useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import type { GuestUser, InterviewLinkItem, SocialLinkItem } from '../types.ts';
import { trackClick } from '../utils/analytics.ts';
import { startMonobankDonationIntent } from '../utils/pendingPayments.ts';
import {
  extractSafeApiError,
  parseJsonResponseSafe,
} from '../utils/safeFetchJson.ts';
import { sanitizeSafeHref } from '../utils/urlRouting.ts';
import { SocialPlatformIcon } from './SocialIcons.tsx';

export type HeroModalKind = 'about' | 'contact' | 'monobank' | 'interviews';

export interface HeroActionModalsProps {
  activeModal: HeroModalKind;
  onClose: () => void;
  onSwitchModal: (modal: HeroModalKind) => void;
  authorAboutText: string;
  socialLinks: SocialLinkItem[];
  monobankJarUrl: string;
  monobankEmptyText: string;
  contactEmail: string;
  interviews: InterviewLinkItem[];
  homeActionContactTitle: string;
  onAuthorAboutUpdated: (nextAbout: string) => void;
  onContactEmailUpdated?: (nextEmail: string) => void;
  onSocialLinksUpdated?: (nextLinks: SocialLinkItem[]) => void;
  onOpenAuthorStudio: () => void;
  guestUser: GuestUser | null;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  isAdmin: boolean;
  getAdminToken: () => Promise<string | null>;
}

export const HeroActionModals = memo(function HeroActionModals({
  activeModal,
  onClose,
  onSwitchModal,
  authorAboutText,
  socialLinks,
  monobankJarUrl,
  monobankEmptyText,
  contactEmail,
  interviews,
  homeActionContactTitle,
  onAuthorAboutUpdated,
  onContactEmailUpdated,
  onSocialLinksUpdated,
  onOpenAuthorStudio,
  guestUser,
  getGuestToken,
  isAdmin,
  getAdminToken,
}: HeroActionModalsProps) {
  const [editingAbout, setEditingAbout] = useState(false);
  const [aboutDraft, setAboutDraft] = useState(authorAboutText);
  const [savingAbout, setSavingAbout] = useState(false);
  const [aboutError, setAboutError] = useState<string | null>(null);

  const [selectedInterviewId, setSelectedInterviewId] = useState<string | null>(null);
  const modalScrollRef = useRef<HTMLDivElement | null>(null);
  const [editingContact, setEditingContact] = useState(false);
  const [contactEmailDraft, setContactEmailDraft] = useState(contactEmail);
  const [contactTelegramDraft, setContactTelegramDraft] = useState(
    () => socialLinks.find((s) => s.platform === 'telegram')?.url || ''
  );
  const [savingContact, setSavingContact] = useState(false);
  const [contactEditError, setContactEditError] = useState<string | null>(null);
  const [copiedEmail, setCopiedEmail] = useState(false);

  const selectedInterview =
    activeModal === 'interviews' && selectedInterviewId
      ? interviews.find((item) => item.id === selectedInterviewId) || null
      : null;

  useEffect(() => {
    setAboutDraft(authorAboutText);
  }, [authorAboutText]);

  useEffect(() => {
    setContactEmailDraft(contactEmail);
  }, [contactEmail]);

  useEffect(() => {
    setContactTelegramDraft(socialLinks.find((s) => s.platform === 'telegram')?.url || '');
  }, [socialLinks]);

  useEffect(() => {
    if (!isAdmin && editingAbout) {
      setEditingAbout(false);
      setAboutError(null);
    }
    if (!isAdmin && editingContact) {
      setEditingContact(false);
      setContactEditError(null);
    }
  }, [isAdmin, editingAbout, editingContact]);

  useEffect(() => {
    setSelectedInterviewId(null);
    setEditingAbout(false);
    setAboutError(null);
    setEditingContact(false);
    setContactEditError(null);
  }, [activeModal]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (activeModal === 'interviews' && selectedInterviewId) {
          setSelectedInterviewId(null);
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeModal, selectedInterviewId, onClose]);

  useEffect(() => {
    if (selectedInterviewId && modalScrollRef.current) {
      modalScrollRef.current.scrollTop = 0;
    }
  }, [selectedInterviewId]);

  const handleDonateChoice = (isAnonymous: boolean) => {
    trackClick(
      isAnonymous ? 'monobank:open_anonymous' : 'monobank:open_named',
      isAnonymous
        ? 'Донат: Відкрито банку Монобанку (Анонімно)'
        : 'Донат: Відкрито банку Монобанку (Під власним іменем)',
      'action'
    );
    void startMonobankDonationIntent({
      isAnonymous,
      guestUser,
      getGuestToken,
    });
    onClose();
  };

  const handleSaveDirectContact = async (e: FormEvent) => {
    e.preventDefault();
    if (!isAdmin || savingContact) return;
    setSavingContact(true);
    setContactEditError(null);
    try {
      const token = await getAdminToken();
      if (!token) {
        setContactEditError('Потрібна авторизація в ролі Адміністратора.');
        return;
      }
      const rawTg = contactTelegramDraft.trim();
      const normalizedTg = rawTg
        ? rawTg.startsWith('@')
          ? `https://t.me/${rawTg.slice(1)}`
          : /^t\.me\//i.test(rawTg)
            ? `https://${rawTg}`
            : rawTg
        : '';

      const hasTelegramRow = socialLinks.some((row) => row.platform === 'telegram');
      const nextSocialLinks = hasTelegramRow
        ? socialLinks.map((row) =>
            row.platform === 'telegram'
              ? {
                  ...row,
                  url: normalizedTg,
                  enabled: normalizedTg.length > 0,
                }
              : row
          )
        : [
            ...socialLinks,
            {
              platform: 'telegram' as const,
              label: 'Telegram',
              url: normalizedTg,
              enabled: normalizedTg.length > 0,
            },
          ];

      const response = await fetch('/api/author/settings', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          contactEmail: contactEmailDraft.trim(),
          socialLinks: nextSocialLinks,
        }),
      });
      const parsed = await parseJsonResponseSafe<any>(response);
      const data = parsed.data || {};
      if (!parsed.ok) {
        setContactEditError(extractSafeApiError(parsed, 'Не вдалося зберегти контакти.'));
        return;
      }
      if (typeof data.contactEmail === 'string') {
        setContactEmailDraft(data.contactEmail);
        onContactEmailUpdated?.(data.contactEmail);
      }
      if (Array.isArray(data.socialLinks)) {
        const tg = (data.socialLinks as SocialLinkItem[]).find((s) => s.platform === 'telegram');
        setContactTelegramDraft(tg?.url || '');
        onSocialLinksUpdated?.(data.socialLinks);
      }
      setEditingContact(false);
    } catch {
      setContactEditError('Помилка з’єднання із сервером.');
    } finally {
      setSavingContact(false);
    }
  };

  const handleCopyEmail = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedEmail(true);
      window.setTimeout(() => setCopiedEmail(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleSaveAbout = async (e: FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setSavingAbout(true);
    setAboutError(null);
    try {
      const token = await getAdminToken();
      if (!token) {
        setAboutError('Потрібна авторизація в ролі Адміністратора.');
        return;
      }
      const response = await fetch('/api/author/settings', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ authorAboutText: aboutDraft.trim() }),
      });
      const parsed = await parseJsonResponseSafe<any>(response);
      const data = parsed.data || {};
      if (!parsed.ok) {
        setAboutError(extractSafeApiError(parsed, 'Не вдалося зберегти текст.'));
        return;
      }
      onAuthorAboutUpdated(data.authorAboutText);
      setEditingAbout(false);
    } catch {
      setAboutError('Помилка з’єднання із сервером.');
    } finally {
      setSavingAbout(false);
    }
  };

  const aboutParagraphs = authorAboutText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      <m.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.16 }}
        className="fixed inset-0 z-50 bg-black/45 dark:bg-black/65 backdrop-blur-xs flex items-center justify-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]"
        onClick={onClose}
      >
        <m.div
          ref={modalScrollRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="home-action-modal-title"
          initial={{ opacity: 0, y: 12, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 8, scale: 0.98 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          onClick={(e) => e.stopPropagation()}
          className={`w-full ${
            selectedInterview
              ? 'max-w-2xl'
              : activeModal === 'monobank' && monobankJarUrl
                ? 'max-w-md'
                : 'max-w-lg'
          } max-h-[85vh] overflow-y-auto bg-paper dark:bg-night-panel rounded-2xl p-6 sm:p-7 shadow-[0_24px_60px_-20px_rgba(0,0,0,0.45)] text-ink dark:text-cream transition-[max-width] duration-200`}
        >
          <div className="flex items-start justify-between gap-4 mb-5">
            <div className="min-w-0 flex-1">
              {activeModal === 'interviews' && selectedInterview ? (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setSelectedInterviewId(null)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-pine dark:text-silver hover:opacity-80 transition-opacity cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" strokeWidth={2} />
                    <span>До списку розмов</span>
                  </button>

                  {(selectedInterview.outlet || selectedInterview.dateLabel) && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted dark:text-parchment">
                      {selectedInterview.outlet && <span>{selectedInterview.outlet}</span>}
                      {selectedInterview.outlet && selectedInterview.dateLabel && (
                        <span aria-hidden="true">·</span>
                      )}
                      {selectedInterview.dateLabel && <span>{selectedInterview.dateLabel}</span>}
                    </div>
                  )}

                  <h3
                    id="home-action-modal-title"
                    className="font-serif text-xl sm:text-2xl font-semibold tracking-[-0.015em] text-ink dark:text-cream leading-snug"
                  >
                    {selectedInterview.title}
                  </h3>
                </div>
              ) : (
                <h3
                  id="home-action-modal-title"
                  className="font-serif text-2xl sm:text-[26px] font-semibold tracking-[-0.01em] text-ink dark:text-cream leading-tight"
                >
                  {activeModal === 'about' && 'Про мене'}
                  {activeModal === 'contact' && (homeActionContactTitle || 'Зв’язок')}
                  {activeModal === 'monobank' && 'Як ви хочете зробити донат?'}
                  {activeModal === 'interviews' && 'Розмови'}
                </h3>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {activeModal === 'about' && isAdmin && !editingAbout && (
                <button
                  type="button"
                  onClick={() => setEditingAbout(true)}
                  title="Редагувати блок «Про мене»"
                  aria-label="Редагувати блок «Про мене»"
                  className="btn-editorial-icon"
                >
                  <Pencil className="w-4 h-4" strokeWidth={1.75} />
                </button>
              )}
              {activeModal === 'contact' && isAdmin && !editingContact && (
                <button
                  type="button"
                  onClick={() => {
                    setContactEmailDraft(contactEmail);
                    setContactTelegramDraft(
                      socialLinks.find((s) => s.platform === 'telegram')?.url || ''
                    );
                    setContactEditError(null);
                    setEditingContact(true);
                  }}
                  title="Редагувати пошту та Telegram"
                  aria-label="Редагувати пошту та Telegram"
                  className="btn-editorial-icon"
                >
                  <Pencil className="w-4 h-4" strokeWidth={1.75} />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Закрити вікно"
                className="btn-editorial-icon"
              >
                <X className="w-4 h-4" strokeWidth={1.85} />
              </button>
            </div>
          </div>

          {activeModal === 'about' && (
            <div className="space-y-4">
              {isAdmin && editingAbout ? (
                <form onSubmit={handleSaveAbout} className="space-y-3">
                  <textarea
                    rows={7}
                    maxLength={2500}
                    value={aboutDraft}
                    onChange={(e) => setAboutDraft(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm leading-relaxed text-ink dark:text-cream bg-paper-warm dark:bg-night-lift rounded-xl focus:outline-none focus:bg-white dark:focus:bg-night-elevated transition-colors"
                    aria-label="Текст блоку Про мене"
                  />
                  {aboutError && (
                    <p className="text-xs text-rose-700 dark:text-rose-400 font-medium">
                      {aboutError}
                    </p>
                  )}
                  <div className="flex items-center gap-2.5">
                    <button
                      type="submit"
                      disabled={savingAbout}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-pear-pine-gradient active:scale-[0.98] rounded-lg transition-all duration-150 whitespace-nowrap cursor-pointer disabled:opacity-60"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{savingAbout ? 'Збереження...' : 'Зберегти'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAbout(false);
                        setAboutDraft(authorAboutText);
                        setAboutError(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-ink dark:text-cream bg-paper-sand dark:bg-night-elevated dark:hover:bg-night-muted active:scale-[0.98] rounded-lg transition-all duration-150 whitespace-nowrap cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Скасувати</span>
                    </button>
                  </div>
                </form>
              ) : aboutParagraphs.length > 0 ? (
                <div className="p-5 rounded-xl bg-white dark:bg-night-card space-y-3.5 text-[15px] leading-[1.74] text-[#1E3025] dark:text-[#D4D4D4]">
                  {aboutParagraphs.map((paragraph, index) => (
                    <p key={index} className="whitespace-pre-line">
                      {paragraph}
                    </p>
                  ))}
                </div>
              ) : (
                <div className="p-5 rounded-xl bg-white dark:bg-night-card text-center space-y-3">
                  <p className="text-sm text-ink-muted dark:text-sandstone-light">
                    Інформації поки що немає.
                  </p>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => setEditingAbout(true)}
                      className="btn-editorial-primary px-4 py-2 text-xs"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Додати текст</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {activeModal === 'contact' && (
            <div className="space-y-3">
              {isAdmin && editingContact ? (
                <form onSubmit={handleSaveDirectContact} className="space-y-3">
                  <div>
                    <label
                      htmlFor="contact-email-inline"
                      className="block text-xs font-medium text-ink-muted dark:text-sandstone-light mb-1"
                    >
                      Електронна пошта
                    </label>
                    <input
                      id="contact-email-inline"
                      type="email"
                      value={contactEmailDraft}
                      onChange={(e) => setContactEmailDraft(e.target.value)}
                      placeholder="email@example.com"
                      className="w-full px-3.5 py-2.5 text-sm bg-paper-warm dark:bg-night-lift text-ink dark:text-cream placeholder:text-stone-warm rounded-xl focus:outline-none focus:bg-white dark:focus:bg-night-elevated transition-colors"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="contact-telegram-inline"
                      className="block text-xs font-medium text-ink-muted dark:text-sandstone-light mb-1"
                    >
                      Посилання на Telegram (@username або URL)
                    </label>
                    <input
                      id="contact-telegram-inline"
                      type="text"
                      value={contactTelegramDraft}
                      onChange={(e) => setContactTelegramDraft(e.target.value)}
                      placeholder="https://t.me/username або @username"
                      className="w-full px-3.5 py-2.5 text-sm bg-paper-warm dark:bg-night-lift text-ink dark:text-cream placeholder:text-stone-warm rounded-xl focus:outline-none focus:bg-white dark:focus:bg-night-elevated transition-colors"
                    />
                  </div>

                  {contactEditError && (
                    <p className="text-xs font-medium text-rose-700 dark:text-rose-400">
                      {contactEditError}
                    </p>
                  )}

                  <div className="flex items-center gap-2.5 pt-1">
                    <button
                      type="submit"
                      disabled={savingContact}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-pear-pine-gradient active:scale-[0.98] rounded-lg transition-all duration-150 whitespace-nowrap cursor-pointer disabled:opacity-60"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{savingContact ? 'Збереження...' : 'Зберегти'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingContact(false);
                        setContactEmailDraft(contactEmail);
                        setContactTelegramDraft(
                          socialLinks.find((s) => s.platform === 'telegram')?.url || ''
                        );
                        setContactEditError(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-ink dark:text-cream bg-paper-sand dark:bg-night-elevated dark:hover:bg-night-muted active:scale-[0.98] rounded-lg transition-all duration-150 whitespace-nowrap cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Скасувати</span>
                    </button>
                  </div>
                </form>
              ) : (
                (() => {
                  const tg = socialLinks.find(
                    (s) => s.platform === 'telegram' && s.enabled && s.url.trim()
                  );
                  const tgHandle = tg?.url
                    ? tg.url.replace(/^https?:\/\/(www\.)?t\.me\//i, '@').replace(/\/+$/, '')
                    : '';
                  const hasEmail = Boolean(contactEmail.trim());
                  const hasTelegram = Boolean(tg);

                  if (!hasEmail && !hasTelegram) {
                    return (
                      <div className="p-5 rounded-xl bg-white dark:bg-night-card space-y-3 text-center">
                        <p className="text-sm text-ink-muted dark:text-sandstone-light">
                          Пошта та посилання на Telegram ще не вказані.
                        </p>
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => setEditingContact(true)}
                            className="btn-editorial-primary px-4 py-2 text-xs"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>Вказати контакти</span>
                          </button>
                        )}
                      </div>
                    );
                  }

                  return (
                    <div className="space-y-3">
                      {hasEmail && (
                        <div className="p-4 sm:p-5 rounded-xl bg-white dark:bg-night-card space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[11px] font-medium uppercase tracking-wider text-ink-muted dark:text-parchment">
                              Електронна пошта
                            </p>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleCopyEmail(contactEmail)}
                                title={copiedEmail ? 'Пошту скопійовано' : 'Скопіювати пошту'}
                                aria-label={copiedEmail ? 'Пошту скопійовано' : 'Скопіювати пошту'}
                                className="inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 rounded-lg bg-paper-sand dark:bg-night-elevated text-ink dark:text-cream hover:opacity-85 transition-opacity cursor-pointer"
                              >
                                {copiedEmail ? (
                                  <Check
                                    className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-pine dark:text-silver"
                                    strokeWidth={2}
                                  />
                                ) : (
                                  <Copy className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={1.85} />
                                )}
                              </button>
                              <a
                                href={`mailto:${contactEmail}`}
                                aria-label={`Написати на ${contactEmail}`}
                                title="Написати листа"
                                className="inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 rounded-lg bg-pear-pine-gradient text-white hover:opacity-95 transition-opacity"
                              >
                                <Mail className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={1.9} />
                              </a>
                            </div>
                          </div>
                          <a
                            href={`mailto:${contactEmail}`}
                            className="block text-[13px] sm:text-[15px] font-semibold text-pine dark:text-silver hover:underline break-words"
                          >
                            {contactEmail}
                          </a>
                        </div>
                      )}

                      {hasTelegram && tg && (
                        <a
                          href={sanitizeSafeHref(tg.url)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full touch-surface flex items-center justify-between gap-3 p-4 sm:p-5 rounded-xl bg-white dark:bg-night-card hover:bg-paper-warm dark:hover:bg-night-elevated transition-colors group"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="w-10 h-10 rounded-xl bg-pear-pine-gradient text-white inline-flex items-center justify-center shrink-0 shadow-xs">
                              <SocialPlatformIcon platform="telegram" className="w-4 h-4" />
                            </span>
                            <div className="min-w-0">
                              <p className="text-[11px] font-medium uppercase tracking-wider text-ink-muted dark:text-parchment">
                                Telegram
                              </p>
                              <p className="text-sm sm:text-base font-semibold text-ink dark:text-cream truncate">
                                {tgHandle.startsWith('@') ? tgHandle : 'Написати у Telegram'}
                              </p>
                            </div>
                          </div>
                          <ExternalLink className="w-4 h-4 text-ink-muted dark:text-parchment group-hover:text-pine dark:group-hover:text-cream shrink-0 transition-colors" />
                        </a>
                      )}
                    </div>
                  );
                })()
              )}
            </div>
          )}

          {activeModal === 'monobank' &&
            (monobankJarUrl ? (
              <div className="grid grid-cols-1 gap-2.5">
                <a
                  href={sanitizeSafeHref(monobankJarUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => handleDonateChoice(false)}
                  className="w-full touch-surface inline-flex items-center justify-center min-h-[48px] px-5 py-3 text-sm font-semibold text-white bg-pear-pine-gradient rounded-xl shadow-[0_8px_20px_-8px_rgba(30,58,41,0.5)] dark:shadow-[0_8px_20px_-8px_rgba(0,0,0,0.65)] active:scale-[0.98] transition-all duration-150 cursor-pointer"
                >
                  Під власним іменем
                </a>
                <a
                  href={sanitizeSafeHref(monobankJarUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => handleDonateChoice(true)}
                  className="w-full touch-surface inline-flex items-center justify-center min-h-[48px] px-5 py-3 text-sm font-semibold text-ink dark:text-cream bg-paper-sand dark:bg-night-elevated hover:bg-paper-stone dark:hover:bg-night-muted rounded-xl active:scale-[0.98] transition-all duration-150 cursor-pointer"
                >
                  Анонімно
                </a>
              </div>
            ) : (
              <div className="space-y-3">
                {monobankEmptyText.trim().length > 0 && (
                  <p className="text-xs text-ink-muted dark:text-sandstone-light leading-relaxed whitespace-pre-line">
                    {monobankEmptyText}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onSwitchModal('contact')}
                    className="flex-1 touch-surface inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 text-xs font-semibold text-white bg-pear-pine-gradient rounded-xl cursor-pointer"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    <span>Написати автору</span>
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenAuthorStudio();
                      }}
                      className="touch-surface inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 text-xs font-medium text-ink dark:text-cream bg-paper-sand dark:bg-night-elevated dark:hover:bg-night-muted rounded-xl cursor-pointer"
                    >
                      <Settings2 className="w-3.5 h-3.5" />
                      <span>Додати банку</span>
                    </button>
                  )}
                </div>
              </div>
            ))}

          {activeModal === 'interviews' && (
            <div className="space-y-2.5">
              {selectedInterview ? (
                <div className="space-y-5">
                  {selectedInterview.content && (
                    <div className="p-5 sm:p-6 rounded-xl bg-white dark:bg-night-card text-[15px] sm:text-base leading-[1.78] text-[#1C1C1A] dark:text-[#E5E2DA] whitespace-pre-line">
                      {selectedInterview.content}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setSelectedInterviewId(null)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream bg-paper-sand dark:bg-night-elevated hover:bg-paper-stone dark:hover:bg-night-muted rounded-xl transition-colors cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.85} />
                      <span>Усі розмови</span>
                    </button>

                    {selectedInterview.url && (
                      <a
                        href={sanitizeSafeHref(selectedInterview.url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() =>
                          trackClick(
                            `interview_link:${selectedInterview.id}`,
                            `Посилання на розмову: «${selectedInterview.title}»`,
                            'action'
                          )
                        }
                        className="btn-editorial-primary px-4 py-2 text-xs"
                      >
                        <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.85} />
                        <span>Відкрити посилання</span>
                      </a>
                    )}
                  </div>
                </div>
              ) : interviews.length === 0 ? (
                <div className="p-6 rounded-xl bg-white dark:bg-night-card text-center space-y-3">
                  <p className="text-sm text-ink-muted dark:text-sandstone-light">
                    Розмов поки що немає.
                  </p>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenAuthorStudio();
                      }}
                      className="btn-editorial-primary px-4 py-2 text-xs"
                    >
                      Додати в Кабінеті автора
                    </button>
                  )}
                </div>
              ) : (
                interviews.map((item) => {
                  const hasContent = Boolean(item.content && item.content.trim());
                  if (hasContent) {
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          trackClick(`interview:${item.id}`, `Розмова: «${item.title}»`, 'action');
                          setSelectedInterviewId(item.id);
                        }}
                        className="touch-surface group w-full text-left block p-4 rounded-xl bg-white dark:bg-night-card hover:bg-[#F3F5EE] dark:hover:bg-night-elevated transition-colors duration-150 cursor-pointer"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1.5">
                            {(item.outlet || item.dateLabel) && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-ink-muted dark:text-parchment">
                                {item.outlet && <span>{item.outlet}</span>}
                                {item.outlet && item.dateLabel && <span aria-hidden="true">·</span>}
                                {item.dateLabel && <span>{item.dateLabel}</span>}
                              </div>
                            )}
                            <h4 className="font-serif text-base sm:text-lg font-semibold text-ink dark:text-cream group-hover:text-pine dark:group-hover:text-[#F5F5F5] leading-snug transition-colors">
                              {item.title}
                            </h4>
                            {item.content && (
                              <p className="text-xs text-ink-muted dark:text-sandstone-light line-clamp-2 leading-relaxed">
                                {item.content}
                              </p>
                            )}
                          </div>
                          <span className="w-8 h-8 rounded-lg bg-paper-sand dark:bg-night-elevated text-ink-muted dark:text-sandstone-light group-hover:bg-pear-pine-gradient group-hover:text-white dark:group-hover:text-white inline-flex items-center justify-center shrink-0 transition-all duration-150">
                            <ChevronRight className="w-4 h-4" strokeWidth={1.85} />
                          </span>
                        </div>
                      </button>
                    );
                  }

                  return (
                    <a
                      key={item.id}
                      href={sanitizeSafeHref(item.url)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() =>
                        trackClick(`interview:${item.id}`, `Розмова: «${item.title}»`, 'action')
                      }
                      className="touch-surface group block p-4 rounded-xl bg-white dark:bg-night-card hover:bg-[#F3F5EE] dark:hover:bg-night-elevated transition-colors duration-150"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          {(item.outlet || item.dateLabel) && (
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-ink-muted dark:text-parchment">
                              {item.outlet && <span>{item.outlet}</span>}
                              {item.outlet && item.dateLabel && <span aria-hidden="true">·</span>}
                              {item.dateLabel && <span>{item.dateLabel}</span>}
                            </div>
                          )}
                          <h4 className="font-serif text-base sm:text-lg font-semibold text-ink dark:text-cream group-hover:text-pine dark:group-hover:text-[#F5F5F5] leading-snug transition-colors">
                            {item.title}
                          </h4>
                        </div>
                        <span className="w-8 h-8 rounded-lg bg-paper-sand dark:bg-night-elevated text-ink-muted dark:text-sandstone-light group-hover:bg-pear-pine-gradient group-hover:text-white dark:group-hover:text-white inline-flex items-center justify-center shrink-0 transition-all duration-150">
                          <ArrowUpRight className="w-4 h-4" strokeWidth={1.85} />
                        </span>
                      </div>
                    </a>
                  );
                })
              )}
            </div>
          )}
        </m.div>
      </m.div>
    </AnimatePresence>,
    document.body
  );
});
