import {
  CheckCircle2,
  Clock,
  ImagePlus,
  RefreshCw,
  RotateCcw,
  Send,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { GuestUser, ProseSubmission } from '../types.ts';
import {
  clearDraft,
  getProseSubmissionDraftKey,
  loadDraft,
  saveDraft,
} from '../utils/draftStorage.ts';
import { countProseWords } from '../utils/prosePagination.ts';
import { preserveFormattedText } from '../utils/textFormatting.ts';
import { ProseTextarea } from './ProseTextarea.tsx';

interface SubmitProseModalProps {
  isOpen: boolean;
  guestUser: GuestUser | null;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onClose: () => void;
  onOpenAuthModal: () => void;
  onOpenPublishedProse?: (proseId: string) => void;
}

type ModalTab = 'form' | 'mine';

const INPUT_CLASS =
  'w-full px-3.5 py-2.5 text-sm bg-paper-warm dark:bg-night-deep rounded-xl text-ink dark:text-cream-soft placeholder:text-ink-subtle focus:outline-none focus:bg-paper dark:focus:bg-night-hover transition-colors';

const LABEL_CLASS =
  'block text-xs font-medium text-ink-muted dark:text-sandstone mb-1.5';

export function SubmitProseModal({
  isOpen,
  guestUser,
  getGuestToken,
  onClose,
  onOpenAuthModal,
  onOpenPublishedProse,
}: SubmitProseModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>('form');

  // Simplified form state (only Title and Text; extra settings are configured by Admin)
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');

  // UI & submissions state
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; isError?: boolean } | null>(null);
  const [mySubmissions, setMySubmissions] = useState<ProseSubmission[]>([]);
  const [loadingSubmissions, setLoadingSubmissions] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [clearingRejected, setClearingRejected] = useState(false);

  const draftKey = getProseSubmissionDraftKey(guestUser?.uid);
  const hydratedDraftKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!guestUser?.uid) return;
    if (hydratedDraftKeyRef.current === draftKey) return;
    hydratedDraftKeyRef.current = draftKey;
    const saved = loadDraft<{ title?: string; content?: string }>(draftKey);
    if (saved && (saved.title?.trim() || saved.content?.trim())) {
      setTitle(typeof saved.title === 'string' ? saved.title : '');
      setContent(typeof saved.content === 'string' ? saved.content : '');
    }
  }, [draftKey, guestUser?.uid]);

  useEffect(() => {
    if (!guestUser?.uid || hydratedDraftKeyRef.current !== draftKey) return;
    if (title.trim() || content.trim()) {
      saveDraft(draftKey, { title, content });
    } else {
      clearDraft(draftKey);
    }
  }, [content, draftKey, guestUser?.uid, title]);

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
      let res = await fetch('/api/prose/my-submissions', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 && getGuestToken) {
        const refreshed = await getGuestToken(true);
        if (refreshed && refreshed !== token) {
          token = refreshed;
          res = await fetch('/api/prose/my-submissions', {
            headers: { Authorization: `Bearer ${token}` },
          });
        }
      }
      if (!res.ok) return;
      const data = (await res.json()) as { submissions?: ProseSubmission[] };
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

  const handleDeleteRejectedSubmission = async (id: string) => {
    if (!guestUser || deletingId || clearingRejected) return;
    setDeletingId(id);
    setFeedback(null);
    try {
      let token = await fetchValidToken();
      if (!token) {
        setFeedback({ text: 'Потрібна повторна авторизація.', isError: true });
        return;
      }
      const url = `/api/prose/submissions/${encodeURIComponent(id)}`;
      let res = await fetch(url, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 && getGuestToken) {
        const refreshed = await getGuestToken(true);
        if (refreshed && refreshed !== token) {
          token = refreshed;
          res = await fetch(url, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          });
        }
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFeedback({ text: data.error || 'Не вдалося видалити заявку.', isError: true });
        return;
      }
      setMySubmissions((prev) => prev.filter((item) => item.id !== id));
    } catch {
      setFeedback({ text: 'Помилка з’єднання із сервером.', isError: true });
    } finally {
      setDeletingId(null);
    }
  };

  const handleClearRejectedSubmissions = async () => {
    if (!guestUser || clearingRejected || deletingId) return;
    setClearingRejected(true);
    setFeedback(null);
    try {
      let token = await fetchValidToken();
      if (!token) {
        setFeedback({ text: 'Потрібна повторна авторизація.', isError: true });
        return;
      }
      const url = '/api/prose/my-submissions/rejected';
      let res = await fetch(url, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 && getGuestToken) {
        const refreshed = await getGuestToken(true);
        if (refreshed && refreshed !== token) {
          token = refreshed;
          res = await fetch(url, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          });
        }
      }
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        deletedIds?: string[];
      };
      if (!res.ok) {
        setFeedback({ text: data.error || 'Не вдалося очистити відхилені заявки.', isError: true });
        return;
      }
      const removed = new Set(Array.isArray(data.deletedIds) ? data.deletedIds : []);
      setMySubmissions((prev) =>
        prev.filter((item) => !(item.status === 'rejected' && (removed.size === 0 || removed.has(item.id))))
      );
      setFeedback({ text: 'Історію відхилених заявок очищено.' });
    } catch {
      setFeedback({ text: 'Помилка з’єднання із сервером.', isError: true });
    } finally {
      setClearingRejected(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!guestUser) {
      onOpenAuthModal();
      return;
    }
    const cleanTitle = title.trim();
    const cleanContent = preserveFormattedText(content);
    if (!cleanTitle) {
      setFeedback({ text: 'Вкажіть назву твору.', isError: true });
      return;
    }
    if (!cleanContent.trim()) {
      setFeedback({ text: 'Введіть текст твору.', isError: true });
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

      let res = await fetch('/api/prose/submissions', {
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
          res = await fetch('/api/prose/submissions', {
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
        submission?: ProseSubmission;
      };
      if (!res.ok || !data.submission) {
        setFeedback({
          text: data.error || 'Не вдалося надіслати прозу. Спробуйте ще раз.',
          isError: true,
        });
        return;
      }

      setMySubmissions((prev) => [data.submission!, ...prev]);
      setTitle('');
      setContent('');
      clearDraft(draftKey);
      setFeedback({
        text: 'Прозу надіслано на модерацію! Коли автор сайту погодить твір, він з’явиться у вкладці «Стрічка».',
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
      aria-label="Запропонувати прозу"
    >
      <div
        className="relative bg-white dark:bg-night-panel sm:rounded-2xl w-full max-w-3xl h-full sm:h-auto sm:max-h-[92vh] flex flex-col overflow-hidden shadow-2xl text-ink dark:text-cream-soft"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="px-5 sm:px-6 py-4 flex items-center justify-between gap-3 bg-paper-oat dark:bg-night shrink-0">
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-semibold text-ink dark:text-cream-soft truncate">
              Запропонувати прозу
            </h3>
            <p className="text-xs text-ink-muted dark:text-sandstone truncate">
              Після перевірки автором твір з’явиться у вкладці «Стрічка»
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
              Надіслати прозу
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
                Щоб запропонувати свою прозу, увійдіть на сайт.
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
              {(title.trim() || content.trim()) && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-[#EEF3E8] dark:bg-night-elevated text-xs">
                  <span className="text-[#1F4229] dark:text-cream font-medium">
                    Чернетку збережено автоматично.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setTitle('');
                      setContent('');
                      clearDraft(draftKey);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-ink-muted dark:text-sandstone hover:text-rose-700 dark:hover:text-rose-400 cursor-pointer shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Очистити чернетку</span>
                  </button>
                </div>
              )}

              <div>
                <label className={LABEL_CLASS}>Назва твору *</label>
                <input
                  type="text"
                  required
                  maxLength={240}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Наприклад: Теплі листи"
                  className={INPUT_CLASS}
                />
              </div>

              <ProseTextarea
                label="Текст твору *"
                required
                rows={14}
                maxLength={250000}
                minHeightClass="min-h-[320px] sm:min-h-[380px]"
                statsMode="pages"
                value={content}
                onChange={setContent}
                placeholder="Впишіть або вставте текст оповідання, новели чи есею..."
                helperText="Абзаци, відступи й переноси рядків зберігаються."
                fullscreenTitle={title.trim() || 'Запропонувати прозу'}
              />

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
                  <span>{submitting ? 'Надсилання...' : 'Надіслати прозу'}</span>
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
                    Ви ще не пропонували власних прозових творів.
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('form')}
                    className="btn-editorial-primary px-5 py-2 text-xs font-semibold"
                  >
                    Написати перший твір
                  </button>
                </div>
              ) : (
                <>
                  {mySubmissions.some((s) => s.status === 'rejected') && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={clearingRejected || Boolean(deletingId)}
                        onClick={() => void handleClearRejectedSubmissions()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{clearingRejected ? 'Очищення...' : 'Очистити відхилені'}</span>
                      </button>
                    </div>
                  )}
                  {mySubmissions.map((sub) => {
                  const isApproved = sub.status === 'approved';
                  const isRejected = sub.status === 'rejected';
                  const words = sub.totalWords ?? countProseWords(sub.content);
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
                            {sub.genre ? ` · ${sub.genre}` : ''}
                            {' · '}
                            {sub.pages} стор. ({words.toLocaleString('uk-UA')} слів)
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

                      {sub.slogan && (
                        <p className="italic text-xs text-ink-muted dark:text-sandstone">
                          «{sub.slogan}»
                        </p>
                      )}

                      <p className="text-xs text-ink-muted dark:text-sandstone whitespace-pre-wrap line-clamp-3">
                        {sub.excerpt || sub.content}
                      </p>

                      {sub.moodboardUrls && sub.moodboardUrls.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-pine dark:text-silver">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-night-panel">
                            <ImagePlus className="w-3 h-3" />
                            <span>Обкладинка ({sub.moodboardUrls.length})</span>
                          </span>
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

                      {(isRejected || (isApproved && sub.publishedProseId && onOpenPublishedProse)) && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                          {isApproved && sub.publishedProseId && onOpenPublishedProse ? (
                            <button
                              type="button"
                              onClick={() => {
                                onOpenPublishedProse(sub.publishedProseId!);
                                onClose();
                              }}
                              className="text-xs font-semibold text-pine dark:text-silver hover:underline cursor-pointer"
                            >
                              Відкрити опублікований твір →
                            </button>
                          ) : (
                            <span />
                          )}
                          {isRejected && (
                            <button
                              type="button"
                              disabled={deletingId === sub.id || clearingRejected}
                              onClick={() => void handleDeleteRejectedSubmission(sub.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium text-rose-700 dark:text-rose-300 bg-rose-50/80 dark:bg-rose-950/35 hover:bg-rose-100 dark:hover:bg-rose-950/60 transition-colors cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>{deletingId === sub.id ? 'Видалення...' : 'Видалити'}</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
