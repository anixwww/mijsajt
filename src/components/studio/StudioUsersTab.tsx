/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Lock, MoreHorizontal, Search, Shield, ShieldAlert, ShieldCheck, Unlock, User, X } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import type { AdminSiteUserSummary } from '../../types.ts';

interface StudioUsersTabProps {
  getAuthHeaders: (extra?: Record<string, string>) => Promise<Record<string, string> | null>;
  setFeedback: (msg: string | null) => void;
}

function formatDuration(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds));
  if (sec < 60) return `${sec} с`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (mins < 60) return `${mins} хв ${rem} с`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours} год ${remMins} хв`;
}

export const StudioUsersTab = memo(function StudioUsersTab({
  getAuthHeaders,
  setFeedback,
}: StudioUsersTabProps) {
  const [users, setUsers] = useState<AdminSiteUserSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'blocked'>('all');
  const [blockingUid, setBlockingUid] = useState<string | null>(null);
  const [blockReasonInput, setBlockReasonInput] = useState('');
  const [targetBlockUser, setTargetBlockUser] = useState<AdminSiteUserSummary | null>(null);
  const [openMenuUid, setOpenMenuUid] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const res = await fetch('/api/author/users', { headers });
      const data = (await res.json()) as { users?: AdminSiteUserSummary[]; error?: string };
      if (!res.ok) {
        setFeedback(data.error || 'Не вдалося завантажити список користувачів.');
        return;
      }
      if (Array.isArray(data.users)) {
        setUsers(data.users);
      }
    } catch {
      setFeedback('Помилка завантаження користувачів.');
    } finally {
      setLoading(false);
    }
  }, [getAuthHeaders, setFeedback]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleToggleBlock = async (user: AdminSiteUserSummary, nextBlocked: boolean) => {
    if (user.isAdmin) {
      setFeedback('Неможливо заблокувати адміністратора сайту.');
      return;
    }
    if (nextBlocked && targetBlockUser?.uid !== user.uid) {
      setOpenMenuUid(null);
      setTargetBlockUser(user);
      setBlockReasonInput(user.blockedReason || 'Порушення правил спільноти сайту.');
      return;
    }

    setBlockingUid(user.uid);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const res = await fetch(`/api/author/users/${encodeURIComponent(user.uid)}/block`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          blocked: nextBlocked,
          ...(nextBlocked && blockReasonInput.trim() ? { reason: blockReasonInput.trim() } : {}),
        }),
      });
      const data = (await res.json()) as { user?: AdminSiteUserSummary; error?: string };
      if (!res.ok) {
        setFeedback(data.error || 'Не вдалося змінити статус блокування.');
        return;
      }
      if (data.user) {
        setUsers((prev) => prev.map((u) => (u.uid === data.user?.uid ? data.user! : u)));
      }
      setTargetBlockUser(null);
      setOpenMenuUid(null);
      setBlockReasonInput('');
      setFeedback(nextBlocked ? 'Користувача заблоковано на сайті.' : 'Користувача розблоковано.');
    } catch {
      setFeedback('Помилка з’єднання із сервером.');
    } finally {
      setBlockingUid(null);
    }
  };

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (statusFilter === 'active' && u.blocked) return false;
      if (statusFilter === 'blocked' && !u.blocked) return false;
      if (!q) return true;
      return (
        u.displayName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q)
      );
    });
  }, [users, searchQuery, statusFilter]);

  const renderStatusBadge = (u: AdminSiteUserSummary) => {
    if (u.isAdmin) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-pine/10 dark:bg-silver/10 text-pine dark:text-silver text-xs font-semibold">
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>Адміністратор</span>
        </span>
      );
    }
    if (u.blocked) {
      return (
        <span
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-semibold"
          title={u.blockedReason ? `Причина: ${u.blockedReason}` : undefined}
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          <span>Заблоковано</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-xs font-medium">
        <Shield className="w-3.5 h-3.5" />
        <span>Активний</span>
      </span>
    );
  };

  const renderRowActionMenu = (u: AdminSiteUserSummary) => {
    if (u.isAdmin) return null;
    const isExpanded = openMenuUid === u.uid;

    if (!isExpanded) {
      return (
        <div className="inline-flex justify-end">
          <button
            type="button"
            disabled={blockingUid === u.uid}
            onClick={() => setOpenMenuUid(u.uid)}
            aria-label={`Дії для ${u.displayName}`}
            title="Дії"
            className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-elevated cursor-pointer transition-colors disabled:opacity-50"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        </div>
      );
    }

    return (
      <div className="inline-flex items-center justify-end gap-1.5">
        {u.blocked ? (
          <button
            type="button"
            disabled={blockingUid === u.uid}
            onClick={() => void handleToggleBlock(u, false)}
            className="min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold text-emerald-800 dark:text-emerald-300 bg-emerald-100/80 dark:bg-emerald-950/60 hover:bg-emerald-200/70 dark:hover:bg-emerald-900/60 inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <Unlock className="w-3.5 h-3.5 shrink-0" />
            <span>Розблокувати</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={blockingUid === u.uid}
            onClick={() => void handleToggleBlock(u, true)}
            className="min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-700 dark:text-rose-300 bg-rose-100/80 dark:bg-rose-950/60 hover:bg-rose-200/70 dark:hover:bg-rose-900/60 inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>Заблокувати</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => setOpenMenuUid(null)}
          aria-label="Згорнути дії"
          title="Згорнути"
          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-elevated cursor-pointer transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Search & Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-paper dark:bg-night-card p-3.5 sm:p-4 rounded-xl">
        <div className="relative w-full sm:flex-1 sm:min-w-[220px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-muted dark:text-sandstone-light" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Пошук за ім'ям, поштою чи ID..."
            className="w-full min-h-[40px] pl-9 pr-3 py-2 text-xs rounded-lg bg-white dark:bg-night-panel border border-stone-warm/30 dark:border-white/10 text-ink dark:text-cream placeholder:text-ink-muted/60 focus:outline-none focus:ring-1 focus:ring-pine"
          />
        </div>

        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-paper-sand dark:bg-night-panel rounded-lg text-xs">
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`min-h-[40px] px-3 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
              statusFilter === 'all'
                ? 'bg-white dark:bg-night-elevated text-ink dark:text-cream shadow-2xs font-semibold'
                : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream'
            }`}
          >
            Усі ({users.length})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('active')}
            className={`min-h-[40px] px-3 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
              statusFilter === 'active'
                ? 'bg-white dark:bg-night-elevated text-ink dark:text-cream shadow-2xs font-semibold'
                : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream'
            }`}
          >
            Активні
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('blocked')}
            className={`min-h-[40px] px-3 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
              statusFilter === 'blocked'
                ? 'bg-white dark:bg-night-elevated text-ink dark:text-cream shadow-2xs font-semibold'
                : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream'
            }`}
          >
            Заблоковані ({users.filter((u) => u.blocked).length})
          </button>
        </div>
      </div>

      {/* Users List */}
      {loading ? (
        <div className="py-12 text-center text-xs text-ink-muted dark:text-sandstone-light animate-pulse">
          Завантаження списку користувачів...
        </div>
      ) : filteredUsers.length === 0 ? (
        <div className="py-12 text-center text-xs text-ink-muted dark:text-sandstone-light bg-paper dark:bg-night-card rounded-xl">
          Користувачів не знайдено.
        </div>
      ) : (
        <>
          {/* Mobile & Tablet Card Layout (< 1024px) */}
          <div className="lg:hidden space-y-3">
            {filteredUsers.map((u) => (
              <div
                key={u.uid}
                className={`p-4 rounded-xl space-y-2.5 ${
                  u.blocked ? 'bg-rose-50/70 dark:bg-rose-950/20' : 'bg-paper dark:bg-night-card'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-full bg-paper-warm dark:bg-night-elevated overflow-hidden flex items-center justify-center shrink-0">
                      {u.photoUrl ? (
                        <img
                          src={u.photoUrl}
                          alt=""
                          width={36}
                          height={36}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <User className="w-4 h-4 text-ink-muted dark:text-sandstone-light" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-ink dark:text-cream truncate">
                        {u.displayName}
                      </p>
                      <p className="text-xs text-ink-muted dark:text-sandstone-light truncate">
                        {u.email || u.uid}
                      </p>
                    </div>
                  </div>
                  {renderRowActionMenu(u)}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted dark:text-sandstone-light">
                  {renderStatusBadge(u)}
                  <span className="font-mono tabular-nums">
                    {formatDuration(u.totalTimeSeconds)} · {u.purchasesCount} пок.
                  </span>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Table (>= 1024px, standalone card without inner scroll clipping) */}
          <div className="hidden lg:block bg-paper dark:bg-night-card rounded-xl overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-paper-warm dark:bg-night-panel text-ink-muted dark:text-sandstone-light border-b border-stone-warm/20 dark:border-white/5">
                  <th className="py-3 px-4 font-medium">Користувач</th>
                  <th className="py-3 px-3 font-medium">Пошта / ID</th>
                  <th className="py-3 px-3 font-medium">Час на сайті</th>
                  <th className="py-3 px-3 font-medium">Покупки</th>
                  <th className="py-3 px-3 font-medium">Статус</th>
                  <th className="py-3 px-4 font-medium text-right">Дії</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-warm/15 dark:divide-white/5">
                {filteredUsers.map((u) => (
                  <tr
                    key={u.uid}
                    className={`hover:bg-paper-warm/50 dark:hover:bg-night-hover transition-colors ${
                      u.blocked ? 'bg-rose-50/50 dark:bg-rose-950/20' : ''
                    }`}
                  >
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-8 h-8 rounded-full bg-paper-warm dark:bg-night-elevated overflow-hidden flex items-center justify-center shrink-0">
                          {u.photoUrl ? (
                            <img
                              src={u.photoUrl}
                              alt=""
                              width={32}
                              height={32}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <User className="w-4 h-4 text-ink-muted dark:text-sandstone-light" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="font-semibold text-ink dark:text-cream truncate max-w-[150px] xl:max-w-[200px]">
                            {u.displayName}
                          </p>
                          <p className="text-xs font-mono text-ink-muted dark:text-sandstone-light whitespace-nowrap">
                            Створено:{' '}
                            {new Date(u.createdAt).toLocaleDateString('uk-UA', {
                              day: '2-digit',
                              month: '2-digit',
                              year: 'numeric',
                            })}
                          </p>
                        </div>
                      </div>
                    </td>

                    <td className="py-3 px-3 max-w-[180px] xl:max-w-[240px]">
                      <p
                        title={u.email || undefined}
                        className="text-ink dark:text-cream truncate"
                      >
                        {u.email || '—'}
                      </p>
                      <p
                        title={u.uid}
                        className="font-mono text-xs text-ink-muted dark:text-sandstone-light truncate"
                      >
                        {u.uid}
                      </p>
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap font-mono tabular-nums text-ink dark:text-cream">
                      {formatDuration(u.totalTimeSeconds)}
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap font-mono tabular-nums text-ink dark:text-cream">
                      {u.purchasesCount}
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap">{renderStatusBadge(u)}</td>

                    <td className="py-3 px-4 whitespace-nowrap text-right">
                      {renderRowActionMenu(u)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Block Reason Modal Dialog */}
      {targetBlockUser && (
        <div
          className="fixed inset-0 z-[80] bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setTargetBlockUser(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white dark:bg-night-panel rounded-2xl p-6 w-full max-w-md shadow-2xl space-y-4 text-ink dark:text-cream"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h4 className="text-base font-semibold text-rose-700 dark:text-rose-400">
                Блокування користувача: {targetBlockUser.displayName}
              </h4>
              <p className="text-xs text-ink-muted dark:text-sandstone-light">
                Вкажіть причину блокування (буде показано користувачу при спробі входу або взаємодії з сайтом):
              </p>
            </div>

            <div>
              <textarea
                value={blockReasonInput}
                onChange={(e) => setBlockReasonInput(e.target.value)}
                rows={3}
                placeholder="Напр.: Порушення правил чату та образливі висловлювання..."
                className="w-full p-3 text-xs rounded-xl bg-paper dark:bg-night-card border border-stone-warm/30 dark:border-white/10 text-ink dark:text-cream placeholder:text-ink-muted/60 focus:outline-none focus:ring-1 focus:ring-rose-500 resize-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setTargetBlockUser(null)}
                className="btn-editorial-secondary"
              >
                Скасувати
              </button>
              <button
                type="button"
                disabled={blockingUid === targetBlockUser.uid}
                onClick={() => void handleToggleBlock(targetBlockUser, true)}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg bg-rose-700 hover:bg-rose-800 text-white shadow-xs cursor-pointer transition-colors disabled:opacity-50"
              >
                {blockingUid === targetBlockUser.uid ? 'Блокування...' : 'Заблокувати на сайті'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
