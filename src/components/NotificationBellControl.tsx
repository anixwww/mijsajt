import { Bell, CheckCheck, RefreshCw, Trash2 } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getOrCreateFeedbackClientId, useAuthStore } from '../store/useAuthStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import type {
  AdminNotificationItem,
  AdminNotificationsResponse,
  GuestUser,
  UserNotificationItem,
  UserNotificationsResponse,
} from '../types.ts';

interface NotificationBellControlProps {
  isAdmin: boolean;
  guestUser?: GuestUser | null;
  getAdminToken?: (forceRefresh?: boolean) => Promise<string | null>;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onBeforeOpen?: () => void;
  externalOpenSignal?: number;
}

function formatShortRelativeDate(iso?: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'щойно';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} хв`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} год`;
  try {
    return new Intl.DateTimeFormat('uk-UA', {
      day: '2-digit',
      month: 'short',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

const RED_INDICATOR_DOT_CLASS = 'bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.7)]';

export function NotificationBellControl({
  isAdmin,
  guestUser,
  getAdminToken,
  getGuestToken,
  onBeforeOpen,
  externalOpenSignal = 0,
}: NotificationBellControlProps) {
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [panelCoords, setPanelCoords] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const adminNotifications = useUiStore((s) => s.adminNotifications);
  const adminUnreadCount = useUiStore((s) => s.adminUnreadNotificationsCount);
  const setAdminNotificationsState = useUiStore((s) => s.setAdminNotificationsState);
  const removeAdminNotifications = useUiStore((s) => s.removeAdminNotifications);

  const userNotifications = useUiStore((s) => s.userNotifications);
  const userUnreadCount = useUiStore((s) => s.userUnreadNotificationsCount);
  const setUserNotificationsState = useUiStore((s) => s.setUserNotificationsState);
  const removeUserNotifications = useUiStore((s) => s.removeUserNotifications);

  const setAuthorStudioTarget = useUiStore((s) => s.setAuthorStudioTarget);
  const setAuthorStudioOpen = useUiStore((s) => s.setAuthorStudioOpen);
  const setAuthModalInitialTab = useUiStore((s) => s.setAuthModalInitialTab);
  const setAuthModalOpen = useUiStore((s) => s.setAuthModalOpen);
  const setFeedbackModalOpen = useUiStore((s) => s.setFeedbackModalOpen);
  const setActiveSection = useUiStore((s) => s.setActiveSection);
  const setSongsWindowTab = useUiStore((s) => s.setSongsWindowTab);
  const markFeedbackRepliesRead = useAuthStore((s) => s.markFeedbackRepliesRead);

  const updatePanelPosition = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn || typeof window === 'undefined') return;
    const rect = btn.getBoundingClientRect();
    const viewportW = document.documentElement.clientWidth || window.innerWidth;
    const viewportH = window.innerHeight;
    const margin = 12;
    const width = Math.max(220, Math.min(viewportW - margin * 2, 360));
    const idealLeft = rect.right - width;
    const left = Math.max(margin, Math.min(idealLeft, viewportW - width - margin));
    const top = Math.max(margin, rect.bottom + 8);
    const maxHeight = Math.max(180, Math.min(viewportH * 0.75, viewportH - top - 16));
    setPanelCoords({ top, left, width, maxHeight });
  }, []);

  // Close bell when utility burger menu opens
  useEffect(() => {
    if (externalOpenSignal > 0) {
      setOpen(false);
    }
  }, [externalOpenSignal]);

  // Keep popover clamped within the viewport on open, resize, and scroll
  useLayoutEffect(() => {
    if (!open) return;
    updatePanelPosition();
    window.addEventListener('resize', updatePanelPosition);
    window.addEventListener('scroll', updatePanelPosition, true);
    const btn = buttonRef.current;
    const observer =
      btn && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => updatePanelPosition())
        : null;
    if (observer && btn) {
      observer.observe(btn);
    }
    return () => {
      window.removeEventListener('resize', updatePanelPosition);
      window.removeEventListener('scroll', updatePanelPosition, true);
      observer?.disconnect();
    };
  }, [open, updatePanelPosition]);

  // Close on click outside or Escape
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      const insideWrapper = Boolean(wrapperRef.current?.contains(target));
      const insidePanel = Boolean(panelRef.current?.contains(target));
      if (!insideWrapper && !insidePanel) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const activeItems = isAdmin ? adminNotifications : userNotifications;
  const activeUnreadCount = isAdmin ? adminUnreadCount : userUnreadCount;

  const refreshFeed = useCallback(
    async (forceCloud = false) => {
      setRefreshing(true);
      try {
        if (isAdmin) {
          const token = await getAdminToken?.();
          if (!token) return;
          const res = await fetch(
            `/api/author/notifications${forceCloud ? '?refresh=1' : ''}`,
            {
              headers: { Authorization: `Bearer ${token}` },
              cache: 'no-store',
            }
          );
          if (!res.ok) return;
          const data = (await res.json()) as AdminNotificationsResponse;
          if (Array.isArray(data.notifications)) {
            setAdminNotificationsState(data);
          }
        } else {
          const token = guestUser?.uid ? await getGuestToken?.().catch(() => null) : null;
          const headers: Record<string, string> = {
            'X-Feedback-Client-Id': getOrCreateFeedbackClientId(),
          };
          if (token) headers['Authorization'] = `Bearer ${token}`;
          const res = await fetch(
            `/api/user/notifications${forceCloud ? '?refresh=1' : ''}`,
            {
              credentials: 'include',
              headers,
              cache: 'no-store',
            }
          );
          if (!res.ok) return;
          const data = (await res.json()) as UserNotificationsResponse;
          if (Array.isArray(data.notifications)) {
            setUserNotificationsState(data);
          }
        }
      } catch {
        // Ignore transient network errors
      } finally {
        setRefreshing(false);
      }
    },
    [
      isAdmin,
      guestUser?.uid,
      getAdminToken,
      getGuestToken,
      setAdminNotificationsState,
      setUserNotificationsState,
    ]
  );

  const handleToggle = () => {
    if (!open) {
      onBeforeOpen?.();
      updatePanelPosition();
      setOpen(true);
      void refreshFeed(false);
    } else {
      setOpen(false);
    }
  };

  const markAdminItemsRead = useCallback(
    async (ids?: string[], markAll = false) => {
      const nextList = adminNotifications.map((item) =>
        markAll || (ids && ids.includes(item.id)) ? { ...item, unread: false } : item
      );
      const nextUnread = nextList.filter((item) => item.unread);
      setAdminNotificationsState({
        notifications: nextList,
        unreadCount: nextUnread.length,
        unreadIndicators: {
          yellow: nextUnread.some((item) => item.indicatorColor === 'yellow'),
          red: nextUnread.some((item) => item.indicatorColor === 'red'),
          white: nextUnread.some((item) => item.indicatorColor === 'white'),
        },
      });

      try {
        const token = await getAdminToken?.();
        if (!token) return;
        const newestIso = adminNotifications[0]?.createdAt;
        await fetch('/api/author/notifications/read', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            ...(ids && ids.length > 0 ? { ids } : {}),
            ...(markAll ? { markAll: true, upToIso: newestIso } : {}),
          }),
        });
      } catch {
        // Non-fatal
      }
    },
    [adminNotifications, getAdminToken, setAdminNotificationsState]
  );

  const markUserItemsRead = useCallback(
    async (ids?: string[], markAll = false) => {
      const nextList = userNotifications.map((item) =>
        markAll || (ids && ids.includes(item.id)) ? { ...item, unread: false } : item
      );
      const nextUnread = nextList.filter((item) => item.unread);
      setUserNotificationsState({
        notifications: nextList,
        unreadCount: nextUnread.length,
        unreadIndicators: {
          submission: nextUnread.some(
            (item) =>
              item.kind === 'poem_reply' ||
              item.kind === 'prose_reply' ||
              item.kind === 'song_reply'
          ),
          feedback: nextUnread.some((item) => item.kind === 'feedback_reply'),
          colors: Array.from(new Set(nextUnread.map((item) => item.indicatorColor))),
        },
      });

      const affectedFeedback = nextList.some(
        (item) =>
          item.kind === 'feedback_reply' &&
          (markAll || (ids && ids.includes(item.id)))
      );
      if (affectedFeedback) {
        markFeedbackRepliesRead();
      }

      try {
        const token = guestUser?.uid ? await getGuestToken?.().catch(() => null) : null;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-Feedback-Client-Id': getOrCreateFeedbackClientId(),
        };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        await fetch('/api/user/notifications/read', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            ...(ids && ids.length > 0 ? { ids } : {}),
            ...(markAll ? { markAll: true } : {}),
          }),
        });
      } catch {
        // Non-fatal
      }
    },
    [userNotifications, guestUser?.uid, getGuestToken, setUserNotificationsState, markFeedbackRepliesRead]
  );

  const handleClickAdminItem = (item: AdminNotificationItem) => {
    if (item.unread) {
      void markAdminItemsRead([item.id], false);
    }
    setOpen(false);
    if (item.kind === 'prose_purchase' || item.kind === 'store_purchase') {
      setAuthorStudioTarget({ section: 'orders' });
      setAuthorStudioOpen(true);
    } else if (item.kind === 'poem_submission') {
      setAuthorStudioTarget({
        section: 'works',
        worksSubTab: 'submissions',
        submissionKind: 'poems',
      });
      setAuthorStudioOpen(true);
    } else if (item.kind === 'prose_submission') {
      setAuthorStudioTarget({
        section: 'works',
        worksSubTab: 'submissions',
        submissionKind: 'prose',
      });
      setAuthorStudioOpen(true);
    } else if (item.kind === 'song_submission') {
      setAuthorStudioTarget({ section: 'songs' });
      setAuthorStudioOpen(true);
    }
  };

  const handleClickUserItem = (item: UserNotificationItem) => {
    if (item.unread) {
      void markUserItemsRead([item.id], false);
    }
    setOpen(false);
    if (item.kind === 'feedback_reply') {
      setFeedbackModalOpen(true);
    } else if (item.kind === 'song_reply') {
      setSongsWindowTab('propose');
      setActiveSection('songs');
    } else {
      setAuthModalInitialTab('works');
      setAuthModalOpen(true);
    }
  };

  const deleteAdminItems = useCallback(
    async (ids?: string[], deleteAll = false) => {
      const newestIso = adminNotifications[0]?.createdAt;
      removeAdminNotifications(ids, deleteAll);

      try {
        const token = await getAdminToken?.();
        if (!token) return;
        await fetch('/api/author/notifications/delete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            ...(ids && ids.length > 0 ? { ids } : {}),
            ...(deleteAll ? { deleteAll: true, upToIso: newestIso } : {}),
          }),
        });
      } catch {
        // Non-fatal
      }
    },
    [adminNotifications, getAdminToken, removeAdminNotifications]
  );

  const deleteUserItems = useCallback(
    async (ids?: string[], deleteAll = false) => {
      const affectedFeedback = userNotifications.some(
        (item) =>
          item.kind === 'feedback_reply' &&
          (deleteAll || (ids && ids.includes(item.id)))
      );
      removeUserNotifications(ids, deleteAll);
      if (affectedFeedback) {
        markFeedbackRepliesRead();
      }

      try {
        const token = guestUser?.uid ? await getGuestToken?.().catch(() => null) : null;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-Feedback-Client-Id': getOrCreateFeedbackClientId(),
        };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        await fetch('/api/user/notifications/delete', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            ...(ids && ids.length > 0 ? { ids } : {}),
            ...(deleteAll ? { deleteAll: true } : {}),
          }),
        });
      } catch {
        // Non-fatal
      }
    },
    [userNotifications, guestUser?.uid, getGuestToken, removeUserNotifications, markFeedbackRepliesRead]
  );

  const handleMarkAllRead = () => {
    if (isAdmin) {
      void markAdminItemsRead(undefined, true);
    } else {
      void markUserItemsRead(undefined, true);
    }
  };

  const handleDeleteAll = () => {
    if (isAdmin) {
      void deleteAdminItems(undefined, true);
    } else {
      void deleteUserItems(undefined, true);
    }
  };

  const shouldRender = isAdmin || Boolean(guestUser) || userNotifications.length > 0 || userUnreadCount > 0;
  if (!shouldRender) return null;

  return (
    <div ref={wrapperRef} className="relative flex items-center">
      <button
        ref={buttonRef}
        type="button"
        onClick={handleToggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          activeUnreadCount > 0
            ? `Сповіщення (${activeUnreadCount} непрочитаних)`
            : 'Сповіщення'
        }
        title={
          activeUnreadCount > 0
            ? `Сповіщення · ${activeUnreadCount} нових`
            : 'Сповіщення'
        }
        className={`relative touch-surface inline-flex items-center justify-center w-9 h-9 sm:w-10 sm:h-10 rounded-xl transition-colors duration-150 shrink-0 cursor-pointer ${
          open
            ? 'bg-ink/[0.08] dark:bg-white/12 text-ink dark:text-cream'
            : activeUnreadCount > 0
              ? 'text-ink dark:text-cream hover:bg-ink/[0.06] dark:hover:bg-white/10'
              : 'text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-ink/[0.06] dark:hover:bg-white/10'
        }`}
      >
        <Bell className="w-[18px] h-[18px]" strokeWidth={1.9} />
        {activeUnreadCount > 0 && (
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-1.5 right-1.5 inline-block w-2 h-2 rounded-full ring-[1.5px] ring-paper dark:ring-night ${RED_INDICATOR_DOT_CLASS}`}
          />
        )}
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && panelCoords && (
              <m.div
                ref={panelRef}
                role="dialog"
                aria-label="Сповіщення"
                initial={{ opacity: 0, y: 6, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.97 }}
                transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                style={{
                  top: panelCoords.top,
                  left: panelCoords.left,
                  width: panelCoords.width,
                  maxHeight: panelCoords.maxHeight,
                }}
                className="fixed flex flex-col z-50 rounded-2xl bg-paper dark:bg-night-panel shadow-[0_18px_40px_-14px_rgba(20,20,19,0.28)] dark:shadow-[0_22px_48px_-14px_rgba(0,0,0,0.82)] border border-black/[0.06] dark:border-white/[0.08] overflow-hidden text-left"
              >
            {/* Header */}
            <div className="px-3.5 py-2.5 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                  Сповіщення
                </p>
                {activeUnreadCount > 0 && (
                  <span className="text-xs font-mono font-semibold text-ink-muted dark:text-parchment tabular-nums">
                    {activeUnreadCount}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {activeUnreadCount > 0 && (
                  <button
                    type="button"
                    onClick={handleMarkAllRead}
                    title="Позначити все прочитаним"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-pine dark:text-silver hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <CheckCheck className="w-3.5 h-3.5" strokeWidth={1.9} />
                    <span>Прочитати все</span>
                  </button>
                )}
                {activeItems.length > 0 && (
                  <button
                    type="button"
                    onClick={handleDeleteAll}
                    title="Видалити всі сповіщення"
                    aria-label="Видалити всі сповіщення"
                    className="p-1.5 rounded-lg text-ink-muted dark:text-parchment hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={1.9} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void refreshFeed(true)}
                  disabled={refreshing}
                  title="Оновити сповіщення"
                  aria-label="Оновити сповіщення"
                  className="p-1.5 rounded-lg text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`}
                    strokeWidth={1.9}
                  />
                </button>
              </div>
            </div>

            {/* List */}
            <div className="overflow-y-auto p-2 space-y-1.5">
              {activeItems.length === 0 ? (
                <div className="py-8 px-4 text-center space-y-1.5">
                  <Bell
                    className="w-5 h-5 mx-auto text-ink-muted/60 dark:text-parchment/50"
                    strokeWidth={1.6}
                  />
                  <p className="text-xs font-medium text-ink-muted dark:text-parchment">
                    {isAdmin
                      ? 'Поки немає покупок або творів на розгляд.'
                      : 'Поки немає нових відповідей автора.'}
                  </p>
                </div>
              ) : isAdmin ? (
                (activeItems as AdminNotificationItem[]).map((item) => (
                  <div
                    key={item.id}
                    className={`group flex items-start gap-1 rounded-xl transition-colors ${
                      item.unread
                        ? 'bg-paper-warm/90 dark:bg-night-card hover:bg-paper-sand/80 dark:hover:bg-night-elevated ring-1 ring-black/[0.06] dark:ring-white/[0.09]'
                        : 'hover:bg-paper-warm/60 dark:hover:bg-night-surface opacity-75 hover:opacity-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleClickAdminItem(item)}
                      className="min-w-0 flex-1 text-left pl-3 pr-1 py-2.5 flex items-start gap-2.5 cursor-pointer"
                    >
                      <span
                        aria-hidden="true"
                        className={`w-2.5 h-2.5 rounded-full shrink-0 mt-1 ${RED_INDICATOR_DOT_CLASS}`}
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                            {item.title}
                          </p>
                          <span className="text-xs text-ink-muted dark:text-parchment tabular-nums shrink-0">
                            {formatShortRelativeDate(item.createdAt)}
                          </span>
                        </div>
                        <p className="text-xs text-ink dark:text-cream/90 line-clamp-2 leading-snug">
                          {item.subtitle}
                        </p>
                        {item.meta && (
                          <p className="text-xs text-ink-muted dark:text-parchment truncate">
                            {item.meta}
                          </p>
                        )}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteAdminItems([item.id], false);
                      }}
                      title="Видалити сповіщення"
                      aria-label="Видалити сповіщення"
                      className="shrink-0 mt-1.5 mr-1.5 p-1.5 rounded-lg text-ink-muted/65 dark:text-parchment/55 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" strokeWidth={1.85} />
                    </button>
                  </div>
                ))
              ) : (
                (activeItems as UserNotificationItem[]).map((item) => (
                  <div
                    key={item.id}
                    className={`group flex items-start gap-1 rounded-xl transition-colors ${
                      item.unread
                        ? 'bg-paper-warm/90 dark:bg-night-card hover:bg-paper-sand/80 dark:hover:bg-night-elevated ring-1 ring-black/[0.06] dark:ring-white/[0.09]'
                        : 'hover:bg-paper-warm/60 dark:hover:bg-night-surface opacity-75 hover:opacity-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleClickUserItem(item)}
                      className="min-w-0 flex-1 text-left pl-3 pr-1 py-2.5 flex items-start gap-2.5 cursor-pointer"
                    >
                      <span
                        aria-hidden="true"
                        className={`w-2.5 h-2.5 rounded-full shrink-0 mt-1 ${RED_INDICATOR_DOT_CLASS}`}
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                            {item.title}
                          </p>
                          <span className="text-xs text-ink-muted dark:text-parchment tabular-nums shrink-0">
                            {formatShortRelativeDate(item.createdAt)}
                          </span>
                        </div>
                        <p className="text-xs text-ink dark:text-cream/90 line-clamp-1 leading-snug">
                          {item.subtitle}
                        </p>
                        {item.replyText && (
                          <p className="text-xs text-ink-muted dark:text-parchment line-clamp-2 leading-snug italic">
                            «{item.replyText}»
                          </p>
                        )}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteUserItems([item.id], false);
                      }}
                      title="Видалити сповіщення"
                      aria-label="Видалити сповіщення"
                      className="shrink-0 mt-1.5 mr-1.5 p-1.5 rounded-lg text-ink-muted/65 dark:text-parchment/55 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" strokeWidth={1.85} />
                    </button>
                  </div>
                ))
              )}
            </div>
          </m.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
}
