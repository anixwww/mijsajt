import { memo, useEffect, useState } from 'react';
import { Clock, Lock, Search, Trash2, VolumeX, X } from 'lucide-react';
import type { ChatMentionUser, ChatMutedUserEntry, ChatReportRecord } from '../../types.ts';
import { ChatAvatar, SLOW_MODE_OPTIONS } from './chatHelpers.tsx';

interface ChatModerationPanelProps {
  slowModeSec: number;
  adminOnly: boolean;
  clearingChat: boolean;
  confirmClearChat: boolean;
  activeMutedList: ChatMutedUserEntry[];
  reports: ChatReportRecord[];
  unresolvedReportsCount: number;
  loadingReports?: boolean;
  resolveModerationToken: () => Promise<string | null>;
  onSetSendMode: (seconds: number, adminOnly: boolean) => void;
  onRequestClearChat: () => void;
  onCancelClearChat: () => void;
  onConfirmClearChat: () => void;
  onUnmuteUser: (uid: string, displayName: string) => void;
  onResolveReport: (reportId: string) => void;
  onJumpToMessage: (messageId: string) => void;
  onMuteUser: (uid: string, displayName: string, minutes: number) => void;
  onClose: () => void;
}

export const ChatModerationPanel = memo(function ChatModerationPanel({
  slowModeSec,
  adminOnly,
  clearingChat,
  confirmClearChat,
  activeMutedList,
  reports,
  unresolvedReportsCount,
  loadingReports = false,
  resolveModerationToken,
  onSetSendMode,
  onRequestClearChat,
  onCancelClearChat,
  onConfirmClearChat,
  onUnmuteUser,
  onResolveReport,
  onJumpToMessage,
  onMuteUser,
  onClose,
}: ChatModerationPanelProps) {
  const [userQuery, setUserQuery] = useState('');
  const [userResults, setUserResults] = useState<ChatMentionUser[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [reportFilter, setReportFilter] = useState<'new' | 'resolved'>('new');

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        setSearchingUsers(true);
        try {
          const token = await resolveModerationToken();
          if (!token || cancelled) return;
          const res = await fetch(
            `/api/chat/users?q=${encodeURIComponent(userQuery.trim())}&limit=8`,
            {
              headers: { Authorization: `Bearer ${token}` },
              signal: controller.signal,
            }
          );
          if (!res.ok || cancelled) return;
          const data = (await res.json()) as { users?: ChatMentionUser[] };
          if (!cancelled && Array.isArray(data.users)) {
            setUserResults(data.users);
          }
        } catch {
          // Ignore abort / network errors
        } finally {
          if (!cancelled) setSearchingUsers(false);
        }
      })();
    }, userQuery.trim() ? 140 : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [resolveModerationToken, userQuery]);

  const mutedUidSet = new Set(activeMutedList.map((entry) => entry.uid));
  const resolvedReportsCount = reports.filter((report) => report.resolved).length;
  const visibleReports = reports.filter((report) => Boolean(report.resolved) === (reportFilter === 'resolved')).slice(0, 20);

  return (
    <div className="px-3 sm:px-5 py-3 bg-night-deep border-b border-white/10 shrink-0 flex flex-col gap-3.5 max-h-[min(60dvh,560px)] overflow-y-auto">
      <div className="order-1 flex items-center justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-wider text-parchment/80">
          Керування чатом
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрити панель модерації"
          className="w-7 h-7 rounded-lg hover:bg-white/10 flex items-center justify-center text-parchment hover:text-paper transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Send Mode (Free / Slow-mode / Admin-only) & Clear Chat */}
      <div className="order-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-medium text-paper flex items-center gap-1.5 whitespace-nowrap">
            <Clock className="w-3.5 h-3.5 text-silver" />
            Режим відправки
          </span>
          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/10 flex-wrap">
            {SLOW_MODE_OPTIONS.map((sec) => {
              const active = !adminOnly && slowModeSec === sec;
              return (
                <button
                  key={sec}
                  type="button"
                  onClick={() => onSetSendMode(sec, false)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                    active
                      ? 'bg-silver text-night'
                      : 'text-parchment hover:text-paper hover:bg-white/[0.06]'
                  }`}
                >
                  {sec === 0 ? 'Всі' : `${sec}с`}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => onSetSendMode(slowModeSec, !adminOnly)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                adminOnly
                  ? 'bg-amber-400 text-night font-semibold'
                  : 'text-amber-200 hover:bg-amber-400/15'
              }`}
            >
              <Lock className="w-3 h-3" />
              <span>Лише адмін</span>
            </button>
          </div>
        </div>

        {!confirmClearChat ? (
          <button
            type="button"
            onClick={onRequestClearChat}
            disabled={clearingChat}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/12 hover:bg-rose-500/22 border border-rose-400/25 text-xs font-medium text-rose-200 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Очистити чат</span>
          </button>
        ) : (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onCancelClearChat}
              disabled={clearingChat}
              className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-medium text-paper transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              Скасувати
            </button>
            <button
              type="button"
              onClick={onConfirmClearChat}
              disabled={clearingChat}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{clearingChat ? 'Очищення...' : 'Підтвердити'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Quick User Search & Mute */}
      <div className="order-4 space-y-2">
        <p className="text-xs font-semibold text-parchment flex items-center gap-1.5">
          <VolumeX className="w-3.5 h-3.5 text-amber-300" />
          <span>Блокування учасника</span>
        </p>
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-parchment/60 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={userQuery}
            onChange={(e) => setUserQuery(e.target.value)}
            placeholder="Пошук читача за іменем..."
            className="w-full pl-8 pr-8 py-1.5 rounded-lg bg-white/[0.04] border border-white/10 text-xs text-paper placeholder:text-parchment/50 focus:outline-none focus:border-silver/50"
          />
          {userQuery && (
            <button
              type="button"
              onClick={() => setUserQuery('')}
              aria-label="Очистити пошук"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-parchment/70 hover:text-paper cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        {searchingUsers ? (
          <p className="text-xs text-parchment/60">Пошук...</p>
        ) : (
          userResults.filter((u) => !u.isAdmin).length > 0 && (
            <div className="space-y-1 max-h-32 overflow-y-auto pr-0.5">
              {userResults
                .filter((u) => !u.isAdmin)
                .slice(0, 6)
                .map((person) => {
                  const isMuted = mutedUidSet.has(person.uid);
                  return (
                    <div
                      key={person.uid}
                      className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/[0.04] border border-white/5 text-xs"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span className="w-5 h-5 rounded-full bg-night-elevated overflow-hidden flex items-center justify-center shrink-0">
                          <ChatAvatar photoUrl={person.photoUrl} displayName={person.displayName} />
                        </span>
                        <span className="text-paper truncate">{person.displayName}</span>
                      </span>
                      {isMuted ? (
                        <button
                          type="button"
                          onClick={() => onUnmuteUser(person.uid, person.displayName)}
                          className="text-xs font-medium text-emerald-300 hover:underline shrink-0 cursor-pointer whitespace-nowrap"
                        >
                          Зняти мут
                        </button>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => onMuteUser(person.uid, person.displayName, 15)}
                            className="px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-xs cursor-pointer"
                          >
                            15 хв
                          </button>
                          <button
                            type="button"
                            onClick={() => onMuteUser(person.uid, person.displayName, 60)}
                            className="px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-xs cursor-pointer"
                          >
                            1 год
                          </button>
                          <button
                            type="button"
                            onClick={() => onMuteUser(person.uid, person.displayName, 0)}
                            className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-xs cursor-pointer"
                          >
                            Назавжди
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          )
        )}
      </div>

      {/* Muted Users */}
      {activeMutedList.length > 0 && (
        <div className="order-5 space-y-1.5">
          <p className="text-xs font-semibold text-parchment">
            Обмежені читачі ({activeMutedList.length})
          </p>
          <div className="space-y-1">
            {activeMutedList.map((entry) => (
              <div
                key={entry.uid}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white/[0.04] border border-white/5 text-xs"
              >
                <span className="text-paper truncate">
                  {entry.displayName || entry.uid}
                  <span className="text-xs text-parchment/80 ml-2 tabular-nums">
                    {entry.mutedUntil
                      ? `до ${new Date(entry.mutedUntil).toLocaleTimeString('uk-UA', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}`
                      : 'назавжди'}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => onUnmuteUser(entry.uid, entry.displayName || 'Читач')}
                  className="text-xs font-medium text-emerald-300 hover:underline shrink-0 cursor-pointer whitespace-nowrap"
                >
                  Зняти мут
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Reports */}
      <div className="order-2 space-y-2 rounded-xl border border-white/10 bg-white/[0.025] p-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-paper">
            Черга скарг <span className="ml-1 rounded-md bg-amber-400/15 px-1.5 py-0.5 text-amber-200 tabular-nums">{unresolvedReportsCount}</span>
          </p>
          <div className="flex items-center gap-1 rounded-lg bg-white/[0.04] p-0.5">
            <button type="button" onClick={() => setReportFilter('new')} aria-pressed={reportFilter === 'new'} className={`rounded-md px-2 py-1 text-[11px] ${reportFilter === 'new' ? 'bg-white/10 text-paper' : 'text-parchment/65 hover:text-paper'}`}>
              Нові
            </button>
            <button type="button" onClick={() => setReportFilter('resolved')} aria-pressed={reportFilter === 'resolved'} className={`rounded-md px-2 py-1 text-[11px] ${reportFilter === 'resolved' ? 'bg-white/10 text-paper' : 'text-parchment/65 hover:text-paper'}`}>
              Архів{resolvedReportsCount ? ` · ${resolvedReportsCount}` : ''}
            </button>
          </div>
        </div>
        {loadingReports && reports.length === 0 ? (
          <p className="text-xs text-parchment/70">Завантаження скарг…</p>
        ) : visibleReports.length === 0 ? (
          <p className="text-xs text-parchment/70">{reportFilter === 'new' ? 'Нових скарг немає.' : 'Архів поки порожній.'}</p>
        ) : (
          <div className="space-y-1.5">
            {visibleReports.map((rep) => (
              <div
                key={rep.id}
                className={`p-2.5 rounded-xl border text-xs space-y-1.5 ${
                  rep.resolved
                    ? 'bg-white/[0.02] border-white/5 opacity-60'
                    : 'bg-amber-500/10 border-amber-400/25'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-paper truncate">
                    На {rep.messageAuthorName} · від {rep.reporterName}
                  </span>
                  {!rep.resolved && (
                    <button
                      type="button"
                      onClick={() => onResolveReport(rep.id)}
                      className="text-emerald-300 hover:underline shrink-0 cursor-pointer whitespace-nowrap"
                    >
                      Розглянуто
                    </button>
                  )}
                </div>
                <p className="text-cream/90 line-clamp-3">«{rep.messageText}»</p>
                <p className="text-[11px] text-parchment/55">{rep.reason || 'Порушення правил спілкування'} · {new Date(rep.createdAt).toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short' })}</p>
                <div className="flex items-center gap-3 pt-0.5">
                  <button
                    type="button"
                    onClick={() => onJumpToMessage(rep.messageId)}
                    className="text-silver hover:underline cursor-pointer whitespace-nowrap"
                  >
                    Перейти
                  </button>
                  <button
                    type="button"
                    onClick={() => onMuteUser(rep.messageAuthorUid, rep.messageAuthorName, 60)}
                    className="text-amber-300 hover:underline cursor-pointer whitespace-nowrap"
                  >
                    Мут 1 год
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
