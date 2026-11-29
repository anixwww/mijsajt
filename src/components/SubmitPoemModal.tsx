import {
  CheckCircle2,
  Clock,
  ImagePlus,
  Music2,
  RefreshCw,
  Send,
  X,
  XCircle,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { GuestUser, PoemSubmission } from '../types.ts';
import { preserveFormattedText } from '../utils/textFormatting.ts';

interface SubmitPoemModalProps {
  isOpen: boolean;
  guestUser: GuestUser | null;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onClose: () => void;
  onOpenAuthModal: () => void;
  onOpenPublishedPoem?: (poemId: string) => void;
}

type ModalTab = 'form' | 'mine';

const INPUT_CLASS =
  'w-full px-3.5 py-2.5 text-sm bg-paper-warm dark:bg-night-deep rounded-xl text-ink dark:text-cream-soft placeholder:text-ink-subtle focus:outline-none focus:bg-paper dark:focus:bg-night-hover transition-colors';

const LABEL_CLASS =
  'block text-xs font-medium text-ink-muted dark:text-sandstone mb-1.5';

export function SubmitPoemModal({
  isOpen,
  guestUser,
  getGuestToken,
  onClose,
  onOpenAuthModal,
  onOpenPublishedPoem,
}: SubmitPoemModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>('form');

  // Simplified form state (only Title and Text; extra settings are configured by Admin)
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');

  // UI & submissions state
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; isError?: boolean } | null>(null);
  const [mySubmissions, setMySubmissions] = useState<PoemSubmission[]>([]);
  const [loadingSubmissions, setLoadingSubmissions] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const fetchValidToken = useCallback(async (): Promise<string | null> => {
    if (!getGuestToken) return null;
    let token = await getGuestToken();
    if (token?.startsWith('guest_v1.')) {
      const refreshed = await getGuestToken(true);
      if (refreshed) token = refreshed;
    }
    return token;
  }, [getGuestToken]);

  const loadMySubmissions = useCallback(async () => {
    if (!guestUser) return;
    setLoadingSubmissions(true);
    try {
      let token = await fetchValidToken();
      if (!token) return;
      let res = await fetch('/api/poems/my-submissions', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 && getGuestToken) {
        const refreshed = await getGuestToken(true);
        if (refreshed && refreshed !== token) {
          token = refreshed;
          res = await fetch('/api/poems/my-submissions', {
            headers: { Authorization: `Bearer ${token}` },
          });
        }
      }
      if (!res.ok) return;
      const data = (await res.json()) as { submissions?: PoemSubmission[] };
      if (Array.isArray(data.submissions)) {
        setMySubmissions(data.submissions);
      }
    } catch {
      // Ignore transient load error
    } finally {
      setLoadingSubmissions(false);
    }
  }, [guestUser, fetchValidToken, getGuestToken]);

  useEffect(() => {
    if (isOpen && guestUser) {
      void loadMySubmissions();
    }
  }, [isOpen, guestUser, loadMySubmissions]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!guestUser) {
      onOpenAuthModal();
      return;
    }
    const cleanTitle = title.trim();
    const cleanContent = preserveFormattedText(content);
    if (!cleanTitle) {
      setFeedback({ text: 'Вкажіть назву вірша.', isError: true });
      return;
    }
    if (!cleanContent.trim()) {
      setFeedback({ text: 'Введіть текст вірша.', isError: true });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      let token = await fetchValidToken();
      if (!token) {
        onOpenAuthModal();
        return;
      }
      const payload = {
        title: cleanTitle,
        content: cleanContent,
      };

      let res = await fetch('/api/poems/submissions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      if (res.status === 401 && getGuestToken) {
        const refreshed = await getGuestToken(true);
        if (refreshed && refreshed !== token) {
          token = refreshed;
          res = await fetch('/api/poems/submissions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(payload),
          });
        }
      }

      const data = (await res.json()) as {
        error?: string;
        submission?: PoemSubmission;
      };
      if (!res.ok || !data.submission) {
        setFeedback({
          text: data.error || 'Не вдалося надіслати вірш. Спробуйте ще раз.',
          isError: true,
        });
        return;
      }

      setMySubmissions((prev) => [data.submission!, ...prev]);
      setTitle('');
      setContent('');
      setFeedback({
        text: 'Вірш надіслано на модерацію! Коли автор сайту погодить його, він з’явиться у вкладці «Стрічка віршів».',
      });
      setActiveTab('mine');
    } catch {
      setFeedback({ text: 'Помилка з’єднання із сервером.', isError: true });
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-ink/55 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-0 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Запропонувати вірш"
    >
      <div
        className="relative bg-white dark:bg-night-panel sm:rounded-2xl w-full max-w-2xl h-full sm:h-auto sm:max-h-[90vh] flex flex-col overflow-hidden shadow-2xl text-ink dark:text-cream-soft"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="px-5 sm:px-6 py-4 flex items-center justify-between gap-3 bg-paper-oat dark:bg-night shrink-0">
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-semibold text-ink dark:text-cream-soft truncate">
              Запропонувати вірш
            </h3>
            <p className="text-xs text-ink-muted dark:text-sandstone truncate">
              Після перевірки автором твір з’явиться у вкладці «Стрічка віршів»
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрити вікно"
            className="p-2 rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-sand dark:hover:bg-night-elevated cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </header>

        {/* Tabs */}
        <div className="px-5 sm:px-6 pt-3 pb-2 flex items-center justify-between gap-2 bg-white dark:bg-night-panel shrink-0 border-b border-paper-warm dark:border-night-hover">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setActiveTab('form');
                setFeedback(null);
              }}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'form'
                  ? 'bg-pear-pine-gradient text-white font-semibold'
                  : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated'
              }`}
            >
              Надіслати вірш
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('mine');
                void loadMySubmissions();
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'mine'
                  ? 'bg-pear-pine-gradient text-white font-semibold'
                  : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated'
              }`}
            >
              <span>Мої заявки</span>
              {mySubmissions.length > 0 && (
                <span className="font-mono text-[11px] tabular-nums opacity-85">
                  {mySubmissions.length}
                </span>
              )}
            </button>
          </div>

          {activeTab === 'mine' && guestUser && (
            <button
              type="button"
              onClick={() => void loadMySubmissions()}
              disabled={loadingSubmissions}
              aria-label="Оновити заявки"
              className="p-1.5 rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingSubmissions ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-4 space-y-4">
          {feedback && (
            <div
              role="status"
              className={`px-4 py-2.5 rounded-xl flex items-center justify-between gap-3 text-xs font-medium ${
                feedback.isError
                  ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                  : 'bg-[#F2F6EE] dark:bg-night-elevated text-pine-dark dark:text-cream'
              }`}
            >
              <span>{feedback.text}</span>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                aria-label="Сховати повідомлення"
                className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {!guestUser ? (
            <div className="py-10 text-center space-y-3 bg-paper dark:bg-night-card rounded-xl p-6">
              <p className="text-sm text-ink-muted dark:text-sandstone">
                Щоб запропонувати свій вірш, увійдіть на сайт.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAuthModal();
                }}
                className="btn-editorial-primary px-6 py-2.5 text-xs font-semibold"
              >
                Увійти
              </button>
            </div>
          ) : activeTab === 'form' ? (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="text-xs text-ink-muted dark:text-sandstone bg-paper dark:bg-night-card px-3.5 py-2.5 rounded-xl leading-relaxed space-y-1">
                <p>
                  Вкажіть лише назву та текст вірша. Додаткові налаштування (підпис, цикл, оформлення, фото та музику) за потреби додасть адміністратор під час публікації.
                </p>
                <p>
                  Авторство підтягується автоматично:{' '}
                  <span className="font-semibold text-ink dark:text-cream-soft">
                    {guestUser.displayName?.trim() || 'Читач'}
                  </span>
                </p>
              </div>

              <div>
                <label className={LABEL_CLASS}>Назва вірша *</label>
                <input
                  type="text"
                  required
                  maxLength={200}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Наприклад: Вечірній вітер"
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label className="block text-xs font-medium text-ink-muted dark:text-sandstone">
                    Текст вірша *
                  </label>
                  <span className="text-[11px] text-ink-subtle dark:text-stone-warm">
                    Відступи й слова в стовпчик зберігаються точно
                  </span>
                </div>
                <textarea
                  required
                  rows={10}
                  maxLength={50000}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="Впишіть або вставте текст вірша..."
                  className={`${INPUT_CLASS} leading-relaxed`}
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="btn-editorial-secondary px-4 py-2 text-xs"
                >
                  Скасувати
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-editorial-primary px-5 py-2 text-xs font-semibold"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{submitting ? 'Надсилання...' : 'Надіслати вірш'}</span>
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-3">
              {loadingSubmissions && mySubmissions.length === 0 ? (
                <div className="py-10 text-center text-xs text-ink-muted dark:text-sandstone">
                  Завантаження ваших заявок...
                </div>
              ) : mySubmissions.length === 0 ? (
                <div className="py-10 text-center space-y-2.5 bg-paper dark:bg-night-card rounded-xl p-6">
                  <p className="text-sm text-ink-muted dark:text-sandstone">
                    Ви ще не пропонували власних віршів.
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('form')}
                    className="btn-editorial-primary px-5 py-2 text-xs font-semibold"
                  >
                    Написати перший вірш
                  </button>
                </div>
              ) : (
                mySubmissions.map((sub) => {
                  const isApproved = sub.status === 'approved';
                  const isRejected = sub.status === 'rejected';
                  return (
                    <div
                      key={sub.id}
                      className="p-4 rounded-xl bg-paper dark:bg-night-card space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h4 className="text-sm font-semibold text-ink dark:text-cream-soft">
                            {sub.title}
                          </h4>
                          <p className="text-[11px] text-ink-muted dark:text-sandstone">
                            {sub.authorName}
                            {sub.cycle ? ` · ${sub.cycle}` : ''}
                            {' · '}
                            {new Date(sub.createdAt).toLocaleDateString('uk-UA')}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {sub.workStatus && (
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                                sub.workStatus === 'completed'
                                  ? 'bg-emerald-50 text-emerald-800 dark:bg-night-elevated dark:text-silver'
                                  : 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                              }`}
                            >
                              {sub.workStatus === 'completed' ? 'Закінчено' : 'У процесі'}
                            </span>
                          )}
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold shrink-0 ${
                              isApproved
                                ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                                : isRejected
                                  ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                                  : 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                            }`}
                          >
                            {isApproved ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Опубліковано</span>
                              </>
                            ) : isRejected ? (
                              <>
                                <XCircle className="w-3.5 h-3.5" />
                                <span>Відхилено</span>
                              </>
                            ) : (
                              <>
                                <Clock className="w-3.5 h-3.5" />
                                <span>На розгляді</span>
                              </>
                            )}
                          </span>
                        </div>
                      </div>

                      <p className="text-xs text-ink-muted dark:text-sandstone whitespace-pre-wrap line-clamp-3">
                        {sub.content}
                      </p>

                      {(sub.imageUrl || (sub.soundcloudTracks && sub.soundcloudTracks.length > 0) || sub.soundcloudTrack) && (
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-pine dark:text-silver">
                          {sub.imageUrl && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-night-panel">
                              <ImagePlus className="w-3 h-3" />
                              <span>Фото</span>
                            </span>
                          )}
                          {(sub.soundcloudTracks && sub.soundcloudTracks.length > 0
                            ? sub.soundcloudTracks
                            : sub.soundcloudTrack
                              ? [sub.soundcloudTrack]
                              : []
                          ).map((t, idx) => (
                            <span
                              key={`${t.id}-${idx}`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-night-panel max-w-full truncate"
                            >
                              <Music2 className="w-3 h-3 shrink-0" />
                              <span className="truncate">
                                {t.artist} — {t.title}
                              </span>
                            </span>
                          ))}
                        </div>
                      )}

                      {sub.moderationNote && (
                        <div className="px-3 py-2 rounded-lg bg-white dark:bg-night-panel text-xs">
                          <span className="font-semibold text-ink dark:text-cream-soft">
                            Коментар редактора:{' '}
                          </span>
                          <span className="text-ink-muted dark:text-sandstone">
                            {sub.moderationNote}
                          </span>
                        </div>
                      )}

                      {isApproved && sub.publishedPoemId && onOpenPublishedPoem && (
                        <div className="pt-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              onOpenPublishedPoem(sub.publishedPoemId!);
                              onClose();
                            }}
                            className="text-xs font-semibold text-pine dark:text-silver hover:underline cursor-pointer"
                          >
                            Відкрити опублікований вірш →
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
