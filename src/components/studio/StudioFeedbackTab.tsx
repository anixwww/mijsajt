import {
  Check,
  CheckCheck,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Reply,
  Send,
  Trash2,
  User,
} from 'lucide-react';
import { useState } from 'react';
import type { FeedbackRecord } from '../../types.ts';
import { STUDIO_INPUT_CLASS, type GetAuthHeadersFn } from './studioShared.ts';

type FeedbackFilter = 'all' | 'unreplied' | 'replied';

interface StudioFeedbackTabProps {
  items: FeedbackRecord[];
  setItems: (updater: FeedbackRecord[] | ((prev: FeedbackRecord[]) => FeedbackRecord[])) => void;
  getAuthHeaders: GetAuthHeadersFn;
  setFeedback: (msg: string | null) => void;
}

function formatDateTime(iso?: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Intl.DateTimeFormat('uk-UA', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

export function StudioFeedbackTab({
  items,
  setItems,
  getAuthHeaders,
  setFeedback,
}: StudioFeedbackTabProps) {
  const [filter, setFilter] = useState<FeedbackFilter>('all');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [editingReplyIds, setEditingReplyIds] = useState<Record<string, boolean>>({});
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmRemoveReplyId, setConfirmRemoveReplyId] = useState<string | null>(null);

  const unrepliedCount = items.filter((item) => !item.adminReply?.trim()).length;
  const repliedCount = items.filter((item) => Boolean(item.adminReply?.trim())).length;

  const filteredItems = items.filter((item) => {
    if (filter === 'unreplied') return !item.adminReply?.trim();
    if (filter === 'replied') return Boolean(item.adminReply?.trim());
    return true;
  });

  const handleSendReply = async (item: FeedbackRecord, overrideText?: string) => {
    const rawText = overrideText !== undefined ? overrideText : replyDrafts[item.id] ?? '';
    const trimmed = rawText.trim();
    if (overrideText === undefined && !trimmed) {
      setFeedback('Введіть текст відповіді користувачеві.');
      return;
    }

    setBusyIds((prev) => ({ ...prev, [item.id]: true }));
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;

      const res = await fetch(`/api/author/feedback/${encodeURIComponent(item.id)}/reply`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ reply: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error || 'Не вдалося зберегти відповідь.');
        return;
      }

      if (data.record) {
        setItems((prev) => prev.map((row) => (row.id === item.id ? data.record : row)));
      }
      setEditingReplyIds((prev) => ({ ...prev, [item.id]: false }));
      setConfirmRemoveReplyId(null);
      setReplyDrafts((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      setFeedback(trimmed ? 'Відповідь надіслано користувачеві.' : 'Відповідь видалено.');
    } catch {
      setFeedback('Не вдалося надіслати відповідь.');
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const handleMarkRead = async (item: FeedbackRecord) => {
    setBusyIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const res = await fetch(`/api/author/feedback/${encodeURIComponent(item.id)}/read`, {
        method: 'PATCH',
        headers,
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.record) {
        setItems((prev) => prev.map((row) => (row.id === item.id ? data.record : row)));
      }
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const handleDelete = async (item: FeedbackRecord) => {
    setBusyIds((prev) => ({ ...prev, [item.id]: true }));
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const res = await fetch(`/api/author/feedback/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
        headers,
      });
      if (!res.ok) {
        setFeedback('Не вдалося видалити відгук.');
        return;
      }
      setItems((prev) => prev.filter((row) => row.id !== item.id));
      setOpenMenuId(null);
      setConfirmDeleteId(null);
      setFeedback('Відгук видалено.');
    } catch {
      setFeedback('Не вдалося видалити відгук.');
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const openInlineEditor = (item: FeedbackRecord) => {
    setEditingReplyIds((prev) => ({ ...prev, [item.id]: true }));
    setConfirmRemoveReplyId(null);
    setReplyDrafts((prev) => ({
      ...prev,
      [item.id]: prev[item.id] ?? item.adminReply ?? '',
    }));
  };

  return (
    <div className="max-w-3xl space-y-5">
      {/* Header summary + Filter controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-paper-oat dark:bg-night">
          {(
            [
              { id: 'all', label: `Усі (${items.length})` },
              { id: 'unreplied', label: `Без відповіді (${unrepliedCount})` },
              { id: 'replied', label: `З відповіддю (${repliedCount})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                filter === tab.id
                  ? 'bg-white dark:bg-night-elevated text-ink dark:text-cream font-semibold shadow-2xs'
                  : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <p className="text-xs text-ink-muted dark:text-sandstone">
          Відповіді синхронізуються у формі «Відгук про сайт»
        </p>
      </div>

      {filteredItems.length === 0 ? (
        <div className="py-12 text-center space-y-2 bg-paper dark:bg-night-card rounded-xl">
          <MessageSquare
            className="w-7 h-7 text-ink-muted dark:text-sandstone mx-auto"
            strokeWidth={1.5}
          />
          <p className="text-sm font-medium text-ink dark:text-cream-soft">
            {items.length === 0
              ? 'Відгуків про сайт поки немає'
              : 'У цьому фільтрі відгуків немає'}
          </p>
          <p className="text-xs text-ink-muted dark:text-sandstone">
            Повідомлення користувачів із кнопки «Відгук про сайт» з’являтимуться тут.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredItems.map((item) => {
            const hasReply = Boolean(item.adminReply?.trim());
            const isEditingReply = Boolean(editingReplyIds[item.id]);
            const showReplyComposer = !hasReply || isEditingReply;
            const isBusy = Boolean(busyIds[item.id]);
            const draftValue = replyDrafts[item.id] ?? '';
            const isUnread = !item.readByAdmin && !hasReply;
            const isMenuOpen = openMenuId === item.id;
            const isConfirmingDelete = confirmDeleteId === item.id;

            return (
              <article
                key={item.id}
                className={`p-4 sm:p-5 rounded-xl space-y-3 transition-colors ${
                  isUnread
                    ? 'bg-[#F2F6EE] dark:bg-night-hover'
                    : 'bg-paper dark:bg-night-card'
                }`}
              >
                {/* Top Row: User Info + Date + Actions */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {item.authorPhotoUrl ? (
                      <img
                        src={item.authorPhotoUrl}
                        alt={item.displayName}
                        width={32}
                        height={32}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="w-8 h-8 rounded-full object-cover shrink-0 bg-paper-sand dark:bg-night-elevated"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-paper-sand dark:bg-night-elevated flex items-center justify-center text-ink-muted dark:text-parchment shrink-0">
                        <User className="w-4 h-4" strokeWidth={1.75} />
                      </div>
                    )}

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-ink dark:text-cream-soft truncate">
                          {item.displayName}
                        </span>
                        {item.contact && (
                          <span className="text-xs text-ink-muted dark:text-sandstone truncate">
                            · {item.contact}
                          </span>
                        )}
                        {isUnread && (
                          <span className="px-2 py-0.5 rounded-md bg-pine/12 dark:bg-white/12 text-pine dark:text-cream text-xs font-semibold">
                            Новий
                          </span>
                        )}
                        {hasReply && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-paper-sand dark:bg-night-elevated text-pine dark:text-paper-stone text-xs font-medium">
                            <Check className="w-3 h-3" />
                            <span>Відповідь надіслано</span>
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-mono text-ink-muted dark:text-sandstone tabular-nums mt-0.5">
                        {formatDateTime(item.createdAt)}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0 relative">
                    {isUnread && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleMarkRead(item)}
                        className="btn-editorial-secondary min-h-[40px] py-1.5 px-3 text-xs whitespace-nowrap"
                      >
                        Прочитано
                      </button>
                    )}

                    {hasReply && !isEditingReply && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => openInlineEditor(item)}
                        title="Редагувати відповідь"
                        className="btn-editorial-secondary min-h-[40px] py-1.5 px-3 text-xs whitespace-nowrap"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Змінити відповідь</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setOpenMenuId((prev) => (prev === item.id ? null : item.id));
                        setConfirmDeleteId(null);
                      }}
                      aria-label={`Дії для відгуку від ${item.displayName}`}
                      className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-elevated cursor-pointer disabled:opacity-50"
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>

                    {isMenuOpen && (
                      <div className="absolute right-0 top-full mt-1.5 z-30 w-52 rounded-xl bg-paper dark:bg-night-elevated border border-paper-sand dark:border-night-hover shadow-lg p-1.5">
                        {!isConfirmingDelete ? (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(item.id)}
                            className="w-full min-h-[40px] px-3 py-2 rounded-lg text-left text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center gap-2 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Видалити відгук</span>
                          </button>
                        ) : (
                          <div className="p-2 space-y-2">
                            <p className="text-xs text-ink dark:text-cream-soft">
                              Видалити відгук від {item.displayName}?
                            </p>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDelete(item)}
                                className="flex-1 min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 cursor-pointer disabled:opacity-50"
                              >
                                Підтвердити
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  setOpenMenuId(null);
                                }}
                                className="min-h-[40px] px-3 py-1.5 rounded-lg text-xs text-ink-muted dark:text-sandstone hover:bg-paper-oat dark:hover:bg-night-hover cursor-pointer"
                              >
                                Скасувати
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* User Message Body */}
                <p className="text-sm text-night-lift dark:text-[#E5E2DA] leading-relaxed whitespace-pre-wrap">
                  {item.message}
                </p>

                {/* Existing Admin Reply Display (when not editing) */}
                {hasReply && !isEditingReply && (
                  <div className="ml-2 sm:ml-4 pl-3.5 py-2.5 pr-3 rounded-xl bg-white/80 dark:bg-night-panel border-l-2 border-pine dark:border-[#9CA3AF] space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 font-semibold text-pine-dark dark:text-cream">
                        <Reply className="w-3.5 h-3.5" />
                        <span>{item.adminReplyAuthorName || 'Андрій Даньків'}</span>
                      </div>
                      <div className="flex items-center gap-2 text-ink-muted dark:text-sandstone">
                        {item.adminReplyAt && (
                          <span className="font-mono tabular-nums">
                            {formatDateTime(item.adminReplyAt)}
                          </span>
                        )}
                        {item.guestUid || item.firebaseUid ? (
                          <span
                            title={
                              item.readByUser
                                ? 'Користувач переглянув відповідь'
                                : 'Користувач ще не відкривав відповідь'
                            }
                            className="inline-flex items-center gap-1 text-xs"
                          >
                            <CheckCheck
                              className={`w-3.5 h-3.5 ${
                                item.readByUser
                                  ? 'text-pine dark:text-emerald-400'
                                  : 'opacity-50'
                              }`}
                            />
                            <span>{item.readByUser ? 'Переглянуто' : 'Не переглянуто'}</span>
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <p className="text-xs text-night-lift dark:text-paper-stone leading-relaxed whitespace-pre-wrap">
                      {item.adminReply}
                    </p>
                  </div>
                )}

                {/* Inline Direct Reply Composer inside the feedback card */}
                {showReplyComposer && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSendReply(item);
                    }}
                    className="pt-1 space-y-2"
                  >
                    <textarea
                      value={draftValue}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      placeholder={
                        hasReply
                          ? 'Оновіть вашу відповідь користувачеві...'
                          : 'Відповісти прямо на цей відгук...'
                      }
                      rows={2}
                      maxLength={2000}
                      className={`${STUDIO_INPUT_CLASS} text-xs resize-y min-h-[64px]`}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {!item.guestUid && !item.firebaseUid ? (
                        <span className="text-xs text-ink-muted dark:text-sandstone">
                          Анонімний відгук (відповідь збережеться у базі)
                        </span>
                      ) : (
                        <span className="text-xs text-ink-muted dark:text-sandstone">
                          Користувач побачить відповідь у розділі «Відгук про сайт»
                        </span>
                      )}

                      <div className="flex flex-wrap items-center gap-2 ml-auto">
                        {isEditingReply && (
                          <>
                            {confirmRemoveReplyId === item.id ? (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleSendReply(item, '')}
                                className="min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 cursor-pointer disabled:opacity-50"
                              >
                                Підтвердити видалення
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmRemoveReplyId(item.id)}
                                className="btn-editorial-ghost"
                              >
                                Прибрати відповідь
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setConfirmRemoveReplyId(null);
                                setEditingReplyIds((prev) => ({ ...prev, [item.id]: false }));
                              }}
                              className="btn-editorial-secondary"
                            >
                              Скасувати
                            </button>
                          </>
                        )}

                        <button
                          type="submit"
                          disabled={isBusy || !draftValue.trim()}
                          className="btn-editorial-primary text-xs disabled:opacity-45"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>
                            {isBusy
                              ? 'Надсилання...'
                              : hasReply
                                ? 'Зберегти відповідь'
                                : 'Відповісти'}
                          </span>
                        </button>
                      </div>
                    </div>
                  </form>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
