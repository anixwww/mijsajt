import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  ChevronDown,
  Cloud,
  Home,
  LayoutDashboard,
  MessageSquare,
  Mic,
  Music,
  Package,
  PenTool,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { lazy, memo, Suspense, useCallback, useEffect, useState } from 'react';
import type {
  BlogPost,
  ContactMessageRecord,
  FeedbackRecord,
  HomeMarqueeConfig,
  HomeRepeatersConfig,
  InterviewLinkItem,
  OrderRecord,
  Poem,
  PoemSubmission,
  ProseSubmission,
  ProseTag,
  ProseWork,
  SocialLinkItem,
  SongSubmission,
  StoreProduct,
} from '../types.ts';
import {
  mergeSiteFeedbackLists,
  subscribeAdminSiteFeedback,
} from '../utils/feedbackFirestore.ts';
import { purgeCachedGlobalChatState } from '../utils/chatFirestore.ts';
import { clearOfflineCatalogCache } from '../utils/offlineCache.ts';
import { useAuthStore } from '../store/useAuthStore.ts';
import { useCartStore } from '../store/useCartStore.ts';
import { useUiStore } from '../store/useUiStore.ts';
import type { WorksSubTab } from './studio/StudioWorksTab.tsx';

function clearClientActivityCaches(): void {
  purgeCachedGlobalChatState();
  void clearOfflineCatalogCache();
  useCartStore.getState().clearDeviceLibrary();

  const authStore = useAuthStore.getState();
  authStore.setMySiteFeedback([]);
  authStore.setHasUnreadReply(false);
  authStore.setUnreadChatMentionsCount(0);
  authStore.setGuestUser((prev) =>
    prev
      ? {
          ...prev,
          likedPoemIds: [],
          purchasesCount: 0,
          totalTimeSeconds: 0,
          donorChatText: undefined,
        }
      : prev
  );

  const uiStore = useUiStore.getState();
  uiStore.setAdminDonationNotification(null);
  uiStore.setLatestGhostMessage(null);

  if (typeof window === 'undefined') return;
  try {
    const exactLocalKeys = [
      'dankiv_last_seen_donation_id',
      'dankiv_notified_donation_id',
      'dankiv_site_feedback_cache_v1',
      'dankiv_offline_catalog_fallback_v1',
      'dankiv_home_shell_v1',
      'dankiv_seen_store_activity_v1',
      'dankiv_pending_monobank_intent',
      'dankiv_pending_prose_jar_intent',
      'dankiv_pending_prose_invoice_v1',
      'dankiv_pending_store_payment_v1',
    ];
    for (const key of exactLocalKeys) {
      window.localStorage.removeItem(key);
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (
        key &&
        (key.startsWith('dankiv_user_liked_poems_v1:') ||
          key.startsWith('dankiv_last_read_chat_reply:'))
      ) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }

  try {
    window.sessionStorage.removeItem('dankiv_analytics_session_v1');
    window.sessionStorage.removeItem('dankiv_seen_ghost_msg_id');
  } catch {
    // Ignore sessionStorage errors
  }
}

const StudioWorksTab = lazy(() =>
  import('./studio/StudioWorksTab.tsx').then((m) => ({ default: m.StudioWorksTab }))
);
const StudioStoreTab = lazy(() =>
  import('./studio/StudioStoreTab.tsx').then((m) => ({ default: m.StudioStoreTab }))
);
const StudioSongsTab = lazy(() =>
  import('./studio/StudioSongsTab.tsx').then((m) => ({ default: m.StudioSongsTab }))
);
const StudioHomeTab = lazy(() =>
  import('./studio/StudioHomeTab.tsx').then((m) => ({ default: m.StudioHomeTab }))
);
const StudioFeedbackTab = lazy(() =>
  import('./studio/StudioFeedbackTab.tsx').then((m) => ({ default: m.StudioFeedbackTab }))
);
const StudioTelegramTab = lazy(() =>
  import('./studio/StudioTelegramTab.tsx').then((m) => ({ default: m.StudioTelegramTab }))
);
const StudioOrdersTab = lazy(() =>
  import('./studio/StudioOrdersTab.tsx').then((m) => ({ default: m.StudioOrdersTab }))
);
const BehaviorAnalyticsTab = lazy(() =>
  import('./BehaviorAnalyticsTab.tsx').then((m) => ({ default: m.BehaviorAnalyticsTab }))
);
const StudioUsersTab = lazy(() =>
  import('./studio/StudioUsersTab.tsx').then((m) => ({ default: m.StudioUsersTab }))
);

interface AuthorStudioModalProps {
  isOpen: boolean;
  isAdmin: boolean;
  getAdminToken: () => Promise<string | null>;
  onClose: () => void;
  onCatalogUpdated: () => void;
  heroLeadText: string;
  onHeroLeadUpdated: (text: string) => void;
  authorAboutText: string;
  onAuthorAboutUpdated: (text: string) => void;
  authorPhotoUrl: string;
  authorPhotos?: string[];
  onAuthorPhotoUpdated: (url: string) => void;
  onAuthorPhotosUpdated?: (urls: string[]) => void;
  socialLinks: SocialLinkItem[];
  onSocialLinksUpdated: (links: SocialLinkItem[]) => void;
  monobankJarUrl: string;
  onMonobankJarUpdated: (url: string) => void;
  monobankModalTitle: string;
  monobankModalSubtitle: string;
  monobankCardLabel: string;
  monobankModalText: string;
  monobankEmptyText: string;
  onMonobankModalTextsUpdated?: (next: {
    monobankModalTitle: string;
    monobankModalSubtitle: string;
    monobankCardLabel: string;
    monobankModalText: string;
    monobankEmptyText: string;
  }) => void;
  contactEmail: string;
  onContactEmailUpdated: (email: string) => void;
  interviews: InterviewLinkItem[];
  onInterviewsUpdated: (items: InterviewLinkItem[]) => void;
  homeActionAboutTitle: string;
  onHomeActionAboutUpdated: (title: string) => void;
  homeActionContactTitle: string;
  onHomeActionContactUpdated: (title: string) => void;
  homeActionMonobankTitle: string;
  onHomeActionMonobankUpdated: (title: string) => void;
  homeActionInterviewsTitle: string;
  onHomeActionInterviewsUpdated: (title: string) => void;
  homeRepeaters?: HomeRepeatersConfig;
  onHomeRepeatersUpdated?: (next: HomeRepeatersConfig) => void;
  homeMarquee?: HomeMarqueeConfig;
  onHomeMarqueeUpdated?: (next: HomeMarqueeConfig) => void;
  showVisitorCounter?: boolean;
  onShowVisitorCounterUpdated?: (show: boolean) => void;
  uniqueVisitors: number;
}

type StudioSection =
  | 'overview'
  | 'works'
  | 'store'
  | 'songs'
  | 'home'
  | 'interviews'
  | 'feedback'
  | 'telegram'
  | 'orders'
  | 'analytics'
  | 'users';

const SECTION_TITLES: Record<StudioSection, string> = {
  overview: 'Огляд',
  works: 'Тексти й публікація',
  store: 'Крамниця',
  songs: 'Пісні',
  home: 'Головна сторінка',
  interviews: 'Розмови та інтервʼю',
  feedback: 'Відгуки про сайт',
  telegram: 'Telegram-бот',
  orders: 'Замовлення',
  analytics: 'Аналітика поведінки',
  users: 'Користувачі',
};

export const AuthorStudioModal = memo(function AuthorStudioModal({
  isOpen,
  isAdmin,
  getAdminToken,
  onClose,
  onCatalogUpdated,
  heroLeadText,
  onHeroLeadUpdated,
  authorAboutText,
  onAuthorAboutUpdated,
  authorPhotoUrl,
  authorPhotos = [],
  onAuthorPhotoUpdated,
  onAuthorPhotosUpdated,
  socialLinks,
  onSocialLinksUpdated,
  monobankJarUrl,
  onMonobankJarUpdated,
  monobankModalTitle,
  monobankModalSubtitle,
  monobankCardLabel,
  monobankModalText,
  monobankEmptyText,
  onMonobankModalTextsUpdated,
  contactEmail,
  onContactEmailUpdated,
  interviews,
  onInterviewsUpdated,
  homeActionAboutTitle,
  onHomeActionAboutUpdated,
  homeActionContactTitle,
  onHomeActionContactUpdated,
  homeActionMonobankTitle,
  onHomeActionMonobankUpdated,
  homeActionInterviewsTitle,
  onHomeActionInterviewsUpdated,
  homeRepeaters,
  onHomeRepeatersUpdated,
  homeMarquee,
  onHomeMarqueeUpdated,
  showVisitorCounter,
  onShowVisitorCounterUpdated,
  uniqueVisitors,
}: AuthorStudioModalProps) {
  const [section, setSection] = useState<StudioSection>('overview');
  const [worksSubTab, setWorksSubTab] = useState<WorksSubTab>('list');
  const [requestedSubmissionKind, setRequestedSubmissionKind] = useState<'poems' | 'prose' | null>(null);
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [requestedHomeSubTab, setRequestedHomeSubTab] = useState<'messages' | null>(null);
  const authorStudioTarget = useUiStore((s) => s.authorStudioTarget);
  const setAuthorStudioTarget = useUiStore((s) => s.setAuthorStudioTarget);

  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [products, setProducts] = useState<StoreProduct[]>([]);
  const [poems, setPoems] = useState<Poem[]>([]);
  const [poemSubmissions, setPoemSubmissions] = useState<PoemSubmission[]>([]);
  const [proseSubmissions, setProseSubmissions] = useState<ProseSubmission[]>([]);
  const [songSubmissions, setSongSubmissions] = useState<SongSubmission[]>([]);
  const [prose, setProse] = useState<ProseWork[]>([]);
  const [proseTags, setProseTags] = useState<ProseTag[]>([]);
  const [blog, setBlog] = useState<BlogPost[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [contactMessages, setContactMessages] = useState<ContactMessageRecord[]>([]);
  const [siteFeedback, setSiteFeedback] = useState<FeedbackRecord[]>([]);
  const [studioVisitors, setStudioVisitors] = useState<number>(uniqueVisitors);
  const [proseAuthDiscountDraft, setProseAuthDiscountDraft] = useState('15');
  const [proseTelegramDiscountDraft, setProseTelegramDiscountDraft] = useState('50');
  const [launchResetModalOpen, setLaunchResetModalOpen] = useState(false);
  const [launchResetConfirmed, setLaunchResetConfirmed] = useState(false);
  const [launchResetting, setLaunchResetting] = useState(false);
  const [analyticsResetVersion, setAnalyticsResetVersion] = useState(0);
  const [firestoreSyncing, setFirestoreSyncing] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [firestoreQuotaBlocked, setFirestoreQuotaBlocked] = useState(false);

  const getAuthHeaders = useCallback(
    async (extra?: Record<string, string>): Promise<Record<string, string> | null> => {
      const token = await getAdminToken();
      if (!token) {
        setFeedback('Сесія адміністратора відсутня або закінчилась. Увійдіть повторно через Google.');
        return null;
      }
      return {
        ...(extra || {}),
        Authorization: `Bearer ${token}`,
      };
    },
    [getAdminToken]
  );

  const loadFirestoreStatus = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const res = await fetch('/api/author/firestore/status', { headers });
      if (!res.ok) return;
      const statusData = (await res.json()) as {
        pendingCount?: number;
        quotaBlocked?: boolean;
      };
      if (typeof statusData.pendingCount === 'number') {
        setPendingSyncCount(statusData.pendingCount);
      }
      setFirestoreQuotaBlocked(Boolean(statusData.quotaBlocked));
    } catch {
      // Non-fatal status check
    }
  }, [isAdmin, getAuthHeaders]);

  const loadAuthorData = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const res = await fetch('/api/author/catalog', { headers });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(data.error || 'Не вдалося завантажити дані автора.');
        return;
      }
      setProducts(data.products || []);
      setPoems(data.poems || []);
      setPoemSubmissions(Array.isArray(data.poemSubmissions) ? data.poemSubmissions : []);
      setProseSubmissions(Array.isArray(data.proseSubmissions) ? data.proseSubmissions : []);
      setSongSubmissions(Array.isArray(data.songSubmissions) ? data.songSubmissions : []);
      setProse(data.prose || []);
      setProseTags(Array.isArray(data.proseTags) ? data.proseTags : []);
      setBlog(data.blog || []);
      setOrders(data.orders || []);
      if (typeof data.proseAuthDiscountPercent === 'number') {
        setProseAuthDiscountDraft(String(data.proseAuthDiscountPercent));
      }
      if (typeof data.proseTelegramDiscountPercent === 'number') {
        setProseTelegramDiscountDraft(String(data.proseTelegramDiscountPercent));
      }
      if (Array.isArray(data.contactMessages)) {
        setContactMessages(data.contactMessages);
      }
      if (Array.isArray(data.siteFeedback)) {
        setSiteFeedback((prev) => mergeSiteFeedbackLists(data.siteFeedback, prev));
      }
      if (typeof data.uniqueVisitors === 'number') {
        setStudioVisitors(data.uniqueVisitors);
      }
      if (data.homeMarquee && typeof data.homeMarquee === 'object') {
        onHomeMarqueeUpdated?.(data.homeMarquee as HomeMarqueeConfig);
      }
      void loadFirestoreStatus();
    } catch {
      setFeedback('Не вдалося завантажити дані автора.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin, getAuthHeaders, loadFirestoreStatus]);

  useEffect(() => {
    if (!isOpen || !isAdmin) return;
    loadAuthorData();
  }, [isOpen, isAdmin, loadAuthorData]);

  useEffect(() => {
    if (!isOpen || !isAdmin || !authorStudioTarget) return;
    setSection(authorStudioTarget.section);
    if (authorStudioTarget.worksSubTab) {
      setWorksSubTab(authorStudioTarget.worksSubTab);
    }
    if (authorStudioTarget.submissionKind) {
      setRequestedSubmissionKind(authorStudioTarget.submissionKind);
    }
    setAuthorStudioTarget(null);
  }, [isOpen, isAdmin, authorStudioTarget, setAuthorStudioTarget]);

  useEffect(() => {
    if (!isOpen || !isAdmin) return;
    let active = true;
    let unsubscribe = () => {};
    void subscribeAdminSiteFeedback({
      onItems: (fsItems) => {
        if (!active) return;
        setSiteFeedback((prev) => mergeSiteFeedbackLists(fsItems, prev));
      },
    }).then((unsub) => {
      if (active) {
        unsubscribe = unsub;
      } else {
        unsub();
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [isOpen, isAdmin]);

  // Close with Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (launchResetModalOpen) {
        if (!launchResetting) {
          setLaunchResetModalOpen(false);
        }
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, launchResetModalOpen, launchResetting]);

  // Auto-dismiss non-blocking toast after 5 seconds
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 5000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  if (!isOpen || !isAdmin) return null;

  const pendingSubmissionsCount =
    poemSubmissions.filter((s) => s.status === 'pending').length +
    proseSubmissions.filter((s) => s.status === 'pending').length;
  const pendingSongSubmissionsCount = songSubmissions.filter(
    (s) => s.status === 'pending'
  ).length;
  const unreadMessagesCount = contactMessages.filter((m) => !m.read).length;
  const unreadSiteFeedbackCount = siteFeedback.filter(
    (f) => !f.readByAdmin && !f.adminReply?.trim()
  ).length;

  const navGroups: {
    id: string;
    title: string;
    items: {
      id: StudioSection;
      label: string;
      icon: typeof PenTool;
      attentionCount?: number;
    }[];
  }[] = [
    {
      id: 'content',
      title: 'Контент',
      items: [
        {
          id: 'works',
          label: 'Тексти',
          icon: PenTool,
          attentionCount: pendingSubmissionsCount > 0 ? pendingSubmissionsCount : undefined,
        },
        {
          id: 'songs',
          label: 'Пісні',
          icon: Music,
          attentionCount: pendingSongSubmissionsCount > 0 ? pendingSongSubmissionsCount : undefined,
        },
        { id: 'interviews', label: 'Розмови', icon: Mic },
      ],
    },
    {
      id: 'shop',
      title: 'Крамниця',
      items: [
        { id: 'store', label: 'Товари', icon: BookOpen },
        { id: 'orders', label: 'Замовлення', icon: Package },
      ],
    },
    {
      id: 'communication',
      title: 'Спілкування',
      items: [
        {
          id: 'feedback',
          label: 'Відгуки про сайт',
          icon: MessageSquare,
          attentionCount: unreadSiteFeedbackCount > 0 ? unreadSiteFeedbackCount : undefined,
        },
        { id: 'users', label: 'Користувачі', icon: Users },
      ],
    },
    {
      id: 'site',
      title: 'Сайт',
      items: [
        {
          id: 'home',
          label: 'Головна',
          icon: Home,
          attentionCount: unreadMessagesCount > 0 ? unreadMessagesCount : undefined,
        },
        { id: 'telegram', label: 'ТГ-бот', icon: Send },
        { id: 'analytics', label: 'Аналітика', icon: BarChart3 },
      ],
    },
  ];

  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const handleSelectSection = (next: StudioSection) => {
    setSection(next);
    setCreatingProduct(false);
    setMobileNavOpen(false);
    setFeedback(null);
  };

  const openLaunchResetModal = () => {
    setLaunchResetConfirmed(false);
    setLaunchResetModalOpen(true);
    setMobileNavOpen(false);
  };

  const handleLaunchReset = async () => {
    if (!launchResetConfirmed || launchResetting) return;
    setLaunchResetting(true);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const res = await fetch('/api/author/reset-for-launch', {
        method: 'POST',
        headers,
        body: JSON.stringify({ confirm: 'RESET_FOR_LAUNCH' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback(data.error || 'Не вдалося очистити дані перед запуском.');
        return;
      }

      clearClientActivityCaches();
      setOrders([]);
      setContactMessages([]);
      setSiteFeedback([]);
      setPoemSubmissions([]);
      setProseSubmissions([]);
      setSongSubmissions([]);
      setStudioVisitors(0);
      setAnalyticsResetVersion((prev) => prev + 1);

      setLaunchResetModalOpen(false);
      setLaunchResetConfirmed(false);

      await Promise.allSettled([
        Promise.resolve(onCatalogUpdated()),
        loadAuthorData(),
      ]);

      const failedCols: string[] = Array.isArray(data?.firestore?.failedCollections)
        ? data.firestore.failedCollections
        : [];
      if (failedCols.length > 0) {
        setFeedback(
          `Локальну базу й статистику очищено, але не всі хмарні колекції вдалося оновити (${failedCols.join(', ')}). Спробуйте ще раз.`
        );
      } else {
        setFeedback(
          'Базу даних, активність і статистику очищено. Усі твори, налаштування та інтеграції збережено й готові до публічного запуску.'
        );
      }
    } catch {
      setFeedback('Помилка з’єднання під час очищення бази даних.');
    } finally {
      setLaunchResetting(false);
    }
  };

  const handleManualFirestoreSync = async () => {
    if (firestoreSyncing) return;
    setFirestoreSyncing(true);
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const res = await fetch('/api/author/firestore/sync', {
        method: 'POST',
        headers,
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        quotaBlocked?: boolean;
        pulledSlices?: number;
        pushedOk?: boolean;
        flushedPending?: number;
        pendingCount?: number;
        error?: string | null;
      };
      if (typeof data.pendingCount === 'number') {
        setPendingSyncCount(data.pendingCount);
      }
      setFirestoreQuotaBlocked(Boolean(data.quotaBlocked));
      if (!res.ok) {
        setFeedback(data.error || 'Не вдалося оновити кеш із Firestore.');
        return;
      }
      if (data.quotaBlocked) {
        setFeedback(
          'Денну квоту Firestore вичерпано. Повторіть синхронізацію пізніше.'
        );
        return;
      }
      if ((data.pulledSlices || 0) > 0) {
        await Promise.allSettled([
          Promise.resolve(onCatalogUpdated()),
          loadAuthorData(),
        ]);
      }
      setFeedback(
        `Синхронізацію з Firestore завершено (оновлено розділів: ${data.pulledSlices || 0}, передано з черги: ${data.flushedPending || 0}).`
      );
    } catch {
      setFeedback('Помилка з’єднання під час синхронізації баз даних.');
    } finally {
      setFirestoreSyncing(false);
    }
  };

  const totalAttentionCount =
    pendingSubmissionsCount +
    pendingSongSubmissionsCount +
    unreadMessagesCount +
    unreadSiteFeedbackCount;
  const activeNavItem =
    navGroups.flatMap((g) => g.items).find((item) => item.id === section) ?? {
      id: 'overview' as const,
      label: 'Огляд',
      icon: LayoutDashboard,
    };
  const ActiveSectionIcon = activeNavItem.icon;

  const attentionItems: {
    id: string;
    label: string;
    count: number;
    onClick: () => void;
  }[] = [];

  if (pendingSubmissionsCount > 0) {
    attentionItems.push({
      id: 'submissions',
      label: 'Заявки читачів',
      count: pendingSubmissionsCount,
      onClick: () => {
        setSection('works');
        setWorksSubTab('submissions');
        setCreatingProduct(false);
        setFeedback(null);
      },
    });
  }

  if (pendingSongSubmissionsCount > 0) {
    attentionItems.push({
      id: 'song-submissions',
      label: 'Запропоновані пісні',
      count: pendingSongSubmissionsCount,
      onClick: () => handleSelectSection('songs'),
    });
  }

  if (unreadSiteFeedbackCount > 0) {
    attentionItems.push({
      id: 'feedback',
      label: 'Нові відгуки про сайт',
      count: unreadSiteFeedbackCount,
      onClick: () => handleSelectSection('feedback'),
    });
  }

  if (unreadMessagesCount > 0) {
    attentionItems.push({
      id: 'messages',
      label: 'Непрочитані повідомлення',
      count: unreadMessagesCount,
      onClick: () => {
        setSection('home');
        setRequestedHomeSubTab('messages');
        setCreatingProduct(false);
        setFeedback(null);
      },
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-ink/70 dark:bg-black/82 flex items-center justify-center p-0 sm:p-4 md:p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Кабінет автора — Адміністратор"
    >
      <div
        className="relative bg-white dark:bg-night-panel sm:rounded-2xl w-full max-w-6xl h-full sm:h-[90vh] flex flex-col md:flex-row overflow-hidden shadow-2xl text-ink dark:text-cream-soft"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile Compact Collapsible Navigation (< 768px) */}
        <aside className="md:hidden shrink-0 bg-paper-oat dark:bg-night border-b border-paper-sand/80 dark:border-night-elevated">
          <div className="px-4 py-2 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setMobileNavOpen((prev) => !prev)}
              aria-expanded={mobileNavOpen}
              aria-label="Обрати розділ кабінету автора"
              className="flex-1 min-w-0 min-h-[40px] px-3 py-1.5 rounded-xl bg-white dark:bg-night-panel flex items-center justify-between gap-2 text-left cursor-pointer"
            >
              <span className="flex items-center gap-2 min-w-0">
                <ActiveSectionIcon className="w-4 h-4 text-pine dark:text-silver shrink-0" />
                <span className="text-sm font-semibold text-ink dark:text-cream-soft truncate">
                  {activeNavItem.label}
                </span>
                {totalAttentionCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full font-mono text-xs tabular-nums bg-red-700 text-white font-semibold shrink-0">
                    {totalAttentionCount}
                  </span>
                )}
              </span>
              <ChevronDown
                className={`w-4 h-4 text-ink-muted dark:text-sandstone shrink-0 transition-transform duration-200 ${
                  mobileNavOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-sand dark:hover:bg-night-elevated cursor-pointer shrink-0"
              aria-label="Закрити кабінет"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {mobileNavOpen && (
            <nav
              aria-label="Мобільна навігація адмін-панелі"
              className="px-4 pb-3 pt-1 max-h-[55vh] overflow-y-auto space-y-3 border-t border-paper-sand/60 dark:border-night-elevated"
            >
              <button
                type="button"
                onClick={() => handleSelectSection('overview')}
                className={`w-full flex items-center gap-2 min-h-[40px] px-3 py-2 rounded-lg text-xs font-medium text-left transition-colors cursor-pointer ${section === 'overview' ? 'bg-white dark:bg-night-elevated text-pine-dark dark:text-silver font-semibold' : 'text-ink-muted dark:text-sandstone hover:bg-paper-sand/70 dark:hover:bg-night-elevated'}`}
              >
                <LayoutDashboard className="w-4 h-4" />
                Огляд
              </button>
              {navGroups.map((group) => (
                <div key={group.id} className="space-y-1">
                  <p className="px-2 text-xs font-semibold text-ink-muted dark:text-sandstone">
                    {group.title}
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const isActive = section === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleSelectSection(item.id)}
                          className={`flex items-center justify-between gap-2 min-h-[40px] px-3 py-2 rounded-lg text-xs font-medium text-left transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-white dark:bg-night-elevated text-pine-dark dark:text-silver font-semibold'
                              : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-sand/70 dark:hover:bg-night-elevated'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <Icon
                              className={`w-4 h-4 shrink-0 ${
                                isActive ? 'text-pine dark:text-silver' : ''
                              }`}
                              strokeWidth={1.85}
                            />
                            <span className="truncate">{item.label}</span>
                          </span>
                          {typeof item.attentionCount === 'number' && item.attentionCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded-full font-mono text-xs tabular-nums bg-red-700 text-white font-semibold shrink-0">
                              {item.attentionCount}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              <details className="group pt-2 border-t border-paper-sand/60 dark:border-night-elevated">
                <summary className="px-2 pb-1 text-xs font-semibold text-ink-muted dark:text-sandstone cursor-pointer select-none list-none flex items-center justify-between">
                  <span>Небезпечна зона</span>
                  <ChevronDown className="w-3.5 h-3.5 transition-transform group-open:rotate-180" />
                </summary>
                <button
                  type="button"
                  onClick={openLaunchResetModal}
                  className="mt-1 w-full flex items-center gap-2 min-h-[40px] px-3 py-2 rounded-lg text-xs font-medium text-rose-700 dark:text-rose-300 bg-rose-50/70 dark:bg-rose-950/30 hover:bg-rose-100/90 dark:hover:bg-rose-950/60 transition-colors cursor-pointer text-left"
                >
                  <RotateCcw className="w-4 h-4 shrink-0" strokeWidth={1.85} />
                  <span>Очистити дані і статистику</span>
                </button>
              </details>
            </nav>
          )}
        </aside>

        {/* Left Navigation Sidebar (Desktop >= 768px) */}
        <aside className="hidden md:flex md:w-64 shrink-0 bg-paper-oat dark:bg-night flex-col">
          {/* Sidebar Header */}
          <div className="px-5 py-5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-ink-muted dark:text-sandstone">
                Адмін-панель
              </p>
              <h3 className="text-base font-semibold text-ink dark:text-cream-soft truncate">
                Кабінет автора
              </h3>
            </div>
          </div>

          {/* Navigation Groups */}
          <nav
            aria-label="Розділи адмін-панелі"
            className="px-3 py-2 flex flex-col gap-4 overflow-y-auto flex-1"
          >
            <button
              type="button"
              onClick={() => handleSelectSection('overview')}
              aria-current={section === 'overview' ? 'page' : undefined}
              className={`flex items-center gap-2.5 min-h-[40px] px-3 py-2 rounded-lg text-[13px] font-medium text-left transition-colors cursor-pointer ${section === 'overview' ? 'bg-white dark:bg-night-elevated text-pine-dark dark:text-silver font-semibold shadow-2xs' : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-sand/70 dark:hover:bg-night-elevated'}`}
            >
              <LayoutDashboard className="w-4 h-4" strokeWidth={1.85} />
              Огляд
            </button>
            {navGroups.map((group) => (
              <div key={group.id} className="flex flex-col items-stretch gap-1 shrink-0">
                <p className="px-3 pb-1 text-xs font-semibold text-ink-muted dark:text-sandstone whitespace-nowrap shrink-0">
                  {group.title}
                </p>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectSection(item.id)}
                      className={`flex items-center justify-between gap-2.5 min-h-[40px] px-3 py-2 rounded-lg text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-white dark:bg-night-elevated text-pine-dark dark:text-silver font-semibold shadow-2xs'
                          : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-sand/70 dark:hover:bg-night-elevated'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon
                          className={`w-4 h-4 shrink-0 ${
                            isActive ? 'text-pine dark:text-silver' : ''
                          }`}
                          strokeWidth={1.85}
                        />
                        <span>{item.label}</span>
                      </span>

                      {typeof item.attentionCount === 'number' && item.attentionCount > 0 && (
                        <span className="px-2 py-0.5 rounded-full font-mono text-xs tabular-nums bg-red-700 text-white font-semibold shadow-2xs">
                          {item.attentionCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          <details className="group p-3 border-t border-paper-sand/80 dark:border-night-elevated shrink-0">
            <summary className="px-2 py-1 text-xs font-semibold uppercase tracking-wide text-ink-muted dark:text-sandstone cursor-pointer select-none list-none flex items-center justify-between">
              <span>Небезпечна зона</span>
              <ChevronDown className="w-3.5 h-3.5 transition-transform group-open:rotate-180" />
            </summary>
            <button
              type="button"
              onClick={openLaunchResetModal}
              className="mt-2 w-full flex items-center gap-2.5 min-h-[40px] px-3 py-2 rounded-lg text-[13px] font-medium text-rose-700 dark:text-rose-300 bg-rose-50/70 dark:bg-rose-950/30 hover:bg-rose-100/90 dark:hover:bg-rose-950/60 transition-colors cursor-pointer text-left"
            >
              <RotateCcw className="w-4 h-4 shrink-0" strokeWidth={1.85} />
              <span>Очистити дані і статистику</span>
            </button>
          </details>
        </aside>

        {/* Main Workspace Viewport */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-white dark:bg-night-panel">
          {/* Sticky Top Bar */}
          <header className="px-4 sm:px-7 py-2.5 md:py-3.5 flex items-center justify-between gap-3 shrink-0">
            <div className="min-w-0 hidden md:block">
              <h4 className="text-lg sm:text-xl font-semibold text-ink dark:text-cream-soft truncate">
                {SECTION_TITLES[section]}
              </h4>
            </div>

            <div className="flex items-center justify-end gap-2 w-full md:w-auto shrink-0">
              {section === 'works' && worksSubTab !== 'compose' && (
                <button
                  type="button"
                  onClick={() => setWorksSubTab('compose')}
                  className="btn-editorial-primary min-h-[40px] py-2 px-4 text-[13px]"
                >
                  <Plus className="w-4 h-4" />
                  <span>Новий текст</span>
                </button>
              )}

              {section === 'store' && !creatingProduct && (
                <button
                  type="button"
                  onClick={() => setCreatingProduct(true)}
                  className="btn-editorial-primary min-h-[40px] py-2 px-4 text-[13px]"
                >
                  <Plus className="w-4 h-4" />
                  <span>Новий товар</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleManualFirestoreSync}
                disabled={firestoreSyncing}
                title={
                  firestoreQuotaBlocked
                    ? 'Денна квота Firestore тимчасово вичерпана (дані в черзі SQLite)'
                    : pendingSyncCount > 0
                      ? `Синхронізувати SQLite та Firestore (у черзі: ${pendingSyncCount})`
                      : 'Синхронізувати SQLite та Firestore'
                }
                aria-label="Синхронізувати SQLite та Firestore"
                className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50 transition-colors ${
                  firestoreQuotaBlocked
                    ? 'text-amber-800 dark:text-amber-200 bg-amber-100/80 dark:bg-amber-950/50 hover:bg-amber-200/80'
                    : pendingSyncCount > 0
                      ? 'text-pine-dark dark:text-cream bg-[#F2F6EE] dark:bg-night-elevated hover:bg-[#E7EFE0]'
                      : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated'
                }`}
              >
                <Cloud className={`w-4 h-4 shrink-0 ${firestoreSyncing ? 'animate-pulse' : ''}`} />
                <span className="hidden sm:inline">
                  {firestoreSyncing ? 'Синхронізація...' : 'Синхронізувати БД'}
                </span>
                {pendingSyncCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full font-mono text-[11px] tabular-nums bg-pine dark:bg-silver text-white dark:text-night font-semibold">
                    {pendingSyncCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={loadAuthorData}
                disabled={loading}
                title="Оновити дані"
                aria-label="Оновити дані"
                className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>

              <button
                type="button"
                onClick={onClose}
                className="hidden md:inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated cursor-pointer"
                aria-label="Закрити кабінет"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </header>

          {/* Non-intrusive Feedback Banner */}
          {feedback && (
            <div
              role="status"
              className="mx-4 sm:mx-7 mt-3 px-4 py-2.5 rounded-xl bg-[#F2F6EE] dark:bg-night-elevated flex items-center justify-between gap-3 text-[13px] font-medium text-pine-dark dark:text-cream shrink-0"
            >
              <span>{feedback}</span>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                aria-label="Приховати повідомлення"
                className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Scrollable Content Area */}
          <div className="flex-1 overflow-y-auto px-4 sm:px-7 py-4 sm:py-6">
            {section === 'overview' ? (
              <div className="mx-auto max-w-5xl space-y-6">
                <section className="rounded-2xl bg-paper-oat dark:bg-night-card p-5 sm:p-7">
                  <p className="text-sm font-medium text-pine dark:text-silver">Кабінет автора</p>
                  <h2 className="mt-1 text-2xl sm:text-3xl font-semibold text-ink dark:text-cream-soft">Що зробимо сьогодні?</h2>
                  <p className="mt-2 text-sm text-ink-muted dark:text-sandstone">Оберіть дію — одразу відкриється потрібне місце.</p>
                  <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                    <button type="button" onClick={() => { handleSelectSection('works'); setWorksSubTab('compose'); }} className="flex items-center gap-3 rounded-xl bg-white dark:bg-night-panel p-4 text-left hover:-translate-y-0.5 hover:shadow-md transition-all cursor-pointer">
                      <span className="grid place-items-center w-10 h-10 rounded-xl bg-[#F2F6EE] dark:bg-night-elevated text-pine-dark dark:text-silver"><Plus className="w-5 h-5" /></span>
                      <span><span className="block text-sm font-semibold text-ink dark:text-cream-soft">Новий текст</span><span className="block mt-0.5 text-xs text-ink-muted dark:text-sandstone">Створити й опублікувати</span></span>
                    </button>
                    <button type="button" onClick={() => { handleSelectSection('store'); setCreatingProduct(true); }} className="flex items-center gap-3 rounded-xl bg-white dark:bg-night-panel p-4 text-left hover:-translate-y-0.5 hover:shadow-md transition-all cursor-pointer">
                      <span className="grid place-items-center w-10 h-10 rounded-xl bg-[#F2F6EE] dark:bg-night-elevated text-pine-dark dark:text-silver"><Package className="w-5 h-5" /></span>
                      <span><span className="block text-sm font-semibold text-ink dark:text-cream-soft">Новий товар</span><span className="block mt-0.5 text-xs text-ink-muted dark:text-sandstone">Додати до крамниці</span></span>
                    </button>
                    <button type="button" onClick={() => { handleSelectSection('home'); setRequestedHomeSubTab('messages'); }} className="flex items-center gap-3 rounded-xl bg-white dark:bg-night-panel p-4 text-left hover:-translate-y-0.5 hover:shadow-md transition-all cursor-pointer">
                      <span className="grid place-items-center w-10 h-10 rounded-xl bg-[#F2F6EE] dark:bg-night-elevated text-pine-dark dark:text-silver"><MessageSquare className="w-5 h-5" /></span>
                      <span><span className="block text-sm font-semibold text-ink dark:text-cream-soft">Повідомлення</span><span className="block mt-0.5 text-xs text-ink-muted dark:text-sandstone">Перейти до звернень</span></span>
                    </button>
                    <button type="button" onClick={() => handleSelectSection('analytics')} className="flex items-center gap-3 rounded-xl bg-white dark:bg-night-panel p-4 text-left hover:-translate-y-0.5 hover:shadow-md transition-all cursor-pointer">
                      <span className="grid place-items-center w-10 h-10 rounded-xl bg-[#F2F6EE] dark:bg-night-elevated text-pine-dark dark:text-silver"><BarChart3 className="w-5 h-5" /></span>
                      <span><span className="block text-sm font-semibold text-ink dark:text-cream-soft">Аналітика</span><span className="block mt-0.5 text-xs text-ink-muted dark:text-sandstone">Переглянути активність</span></span>
                    </button>
                  </div>
                </section>

                <section>
                  <div className="flex items-end justify-between gap-3 mb-3">
                    <div><h3 className="text-base font-semibold text-ink dark:text-cream-soft">Потребує уваги</h3><p className="mt-0.5 text-sm text-ink-muted dark:text-sandstone">Натисніть, щоб перейти прямо до черги.</p></div>
                    <span className="rounded-full bg-paper-oat dark:bg-night-card px-3 py-1 text-sm font-semibold tabular-nums text-ink dark:text-cream-soft">{totalAttentionCount}</span>
                  </div>
                  {attentionItems.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {attentionItems.map((item) => (
                        <button key={item.id} type="button" onClick={item.onClick} className="flex items-center justify-between gap-4 rounded-xl border border-paper-sand dark:border-night-elevated p-4 text-left hover:border-pine/40 hover:bg-paper/50 dark:hover:bg-night-card transition-colors cursor-pointer">
                          <span><span className="block text-sm font-semibold text-ink dark:text-cream-soft">{item.label}</span><span className="block mt-1 text-xs text-ink-muted dark:text-sandstone">Відкрити й опрацювати</span></span>
                          <span className="min-w-9 h-9 grid place-items-center rounded-full bg-red-700 px-2 text-sm font-bold tabular-nums text-white">{item.count}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-paper-sand dark:border-night-elevated p-5 text-sm text-ink-muted dark:text-sandstone">Усе опрацьовано — нових заявок і повідомлень немає.</div>
                  )}
                </section>

                <section className="flex flex-wrap items-center gap-2">
                  <span className="mr-1 text-sm font-semibold text-ink dark:text-cream-soft">Розділи:</span>
                  {[
                    { id: 'works' as const, label: 'Тексти', icon: PenTool },
                    { id: 'store' as const, label: 'Крамниця', icon: BookOpen },
                    { id: 'orders' as const, label: 'Замовлення', icon: Package },
                    { id: 'feedback' as const, label: 'Відгуки', icon: MessageSquare },
                    { id: 'home' as const, label: 'Сайт', icon: Home },
                    { id: 'telegram' as const, label: 'Telegram', icon: Send },
                  ].map((item) => {
                    const Icon = item.icon;
                    return <button key={item.id} type="button" onClick={() => handleSelectSection(item.id)} className="inline-flex items-center gap-2 min-h-10 rounded-lg bg-paper-oat dark:bg-night-card px-3 text-sm font-medium text-ink dark:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-elevated transition-colors cursor-pointer"><Icon className="w-4 h-4" />{item.label}</button>;
                  })}
                </section>
              </div>
            ) : attentionItems.length > 0 && (
              <div
                aria-label="Потребує уваги"
                className="mb-5 px-4 py-3 rounded-xl bg-paper dark:bg-night-card flex flex-wrap items-center gap-2.5"
              >
                <span className="text-[13px] font-semibold text-ink dark:text-cream-soft mr-1">
                  Потребує уваги:
                </span>
                {attentionItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.onClick}
                    className="inline-flex items-center gap-2 min-h-[40px] px-3 rounded-lg text-[13px] font-medium bg-white dark:bg-night-panel text-ink dark:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-elevated transition-colors cursor-pointer"
                  >
                    <span>{item.label}</span>
                    <span className="px-2 py-0.5 rounded-full text-xs font-mono font-semibold tabular-nums bg-red-700 text-white">
                      {item.count}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <Suspense
              fallback={
                <div className="py-12 text-center text-sm text-ink-muted dark:text-sandstone">
                  Завантаження вкладки студії...
                </div>
              }
            >
              {section === 'works' && (
                <StudioWorksTab
                  poems={poems}
                  setPoems={setPoems}
                  poemSubmissions={poemSubmissions}
                  setPoemSubmissions={setPoemSubmissions}
                  proseSubmissions={proseSubmissions}
                  setProseSubmissions={setProseSubmissions}
                  prose={prose}
                  setProse={setProse}
                  blog={blog}
                  setBlog={setBlog}
                  proseTags={proseTags}
                  setProseTags={setProseTags}
                  proseAuthDiscountDraft={proseAuthDiscountDraft}
                  setProseAuthDiscountDraft={setProseAuthDiscountDraft}
                  proseTelegramDiscountDraft={proseTelegramDiscountDraft}
                  setProseTelegramDiscountDraft={setProseTelegramDiscountDraft}
                  getAuthHeaders={getAuthHeaders}
                  setFeedback={setFeedback}
                  onCatalogUpdated={onCatalogUpdated}
                  onReloadAuthorData={loadAuthorData}
                  subTab={worksSubTab}
                  setSubTab={setWorksSubTab}
                  requestedSubmissionKind={requestedSubmissionKind}
                  onConsumeRequestedSubmissionKind={() => setRequestedSubmissionKind(null)}
                  onOpenTelegramSettings={() => handleSelectSection('telegram')}
                />
              )}

              {section === 'store' && (
                <StudioStoreTab
                  products={products}
                  setProducts={setProducts}
                  loading={loading}
                  getAuthHeaders={getAuthHeaders}
                  setFeedback={setFeedback}
                  onCatalogUpdated={onCatalogUpdated}
                  isCreatingNew={creatingProduct}
                  setIsCreatingNew={setCreatingProduct}
                />
              )}

              {section === 'interviews' && (
                <StudioHomeTab
                  heroLeadText={heroLeadText}
                  authorAboutText={authorAboutText}
                  authorPhotoUrl={authorPhotoUrl}
                  authorPhotos={authorPhotos}
                  socialLinks={socialLinks}
                  monobankJarUrl={monobankJarUrl}
                  monobankModalTitle={monobankModalTitle}
                  monobankModalSubtitle={monobankModalSubtitle}
                  monobankCardLabel={monobankCardLabel}
                  monobankModalText={monobankModalText}
                  monobankEmptyText={monobankEmptyText}
                  contactEmail={contactEmail}
                  interviews={interviews}
                  contactMessages={contactMessages}
                  setContactMessages={setContactMessages}
                  homeActionAboutTitle={homeActionAboutTitle}
                  homeActionContactTitle={homeActionContactTitle}
                  homeActionMonobankTitle={homeActionMonobankTitle}
                  homeActionInterviewsTitle={homeActionInterviewsTitle}
                  homeRepeaters={homeRepeaters}
                  onHomeRepeatersUpdated={onHomeRepeatersUpdated}
                  onHeroLeadUpdated={onHeroLeadUpdated}
                  onAuthorAboutUpdated={onAuthorAboutUpdated}
                  onAuthorPhotoUpdated={onAuthorPhotoUpdated}
                  onAuthorPhotosUpdated={onAuthorPhotosUpdated}
                  onSocialLinksUpdated={onSocialLinksUpdated}
                  onMonobankJarUpdated={onMonobankJarUpdated}
                  onMonobankModalTextsUpdated={onMonobankModalTextsUpdated}
                  onContactEmailUpdated={onContactEmailUpdated}
                  onInterviewsUpdated={onInterviewsUpdated}
                  onHomeActionAboutUpdated={onHomeActionAboutUpdated}
                  onHomeActionContactUpdated={onHomeActionContactUpdated}
                  onHomeActionMonobankUpdated={onHomeActionMonobankUpdated}
                  onHomeActionInterviewsUpdated={onHomeActionInterviewsUpdated}
                  getAuthHeaders={getAuthHeaders}
                  setFeedback={setFeedback}
                  requestedSubTab="interviews"
                  visibleSections={['interviews']}
                />
              )}

              {section === 'songs' && (
                <StudioSongsTab
                  getAdminToken={getAdminToken}
                  onCatalogUpdated={onCatalogUpdated}
                  songSubmissions={songSubmissions}
                  onSongSubmissionsChange={setSongSubmissions}
                />
              )}

              {section === 'home' && (
                <StudioHomeTab
                  heroLeadText={heroLeadText}
                  authorAboutText={authorAboutText}
                  authorPhotoUrl={authorPhotoUrl}
                  authorPhotos={authorPhotos}
                  socialLinks={socialLinks}
                  monobankJarUrl={monobankJarUrl}
                  monobankModalTitle={monobankModalTitle}
                  monobankModalSubtitle={monobankModalSubtitle}
                  monobankCardLabel={monobankCardLabel}
                  monobankModalText={monobankModalText}
                  monobankEmptyText={monobankEmptyText}
                  contactEmail={contactEmail}
                  interviews={interviews}
                  contactMessages={contactMessages}
                  setContactMessages={setContactMessages}
                  homeActionAboutTitle={homeActionAboutTitle}
                  homeActionContactTitle={homeActionContactTitle}
                  homeActionMonobankTitle={homeActionMonobankTitle}
                  homeActionInterviewsTitle={homeActionInterviewsTitle}
                  homeRepeaters={homeRepeaters}
                  onHomeRepeatersUpdated={onHomeRepeatersUpdated}
                  homeMarquee={homeMarquee}
                  onHomeMarqueeUpdated={onHomeMarqueeUpdated}
                  showVisitorCounter={showVisitorCounter}
                  onShowVisitorCounterUpdated={onShowVisitorCounterUpdated}
                  onHeroLeadUpdated={onHeroLeadUpdated}
                  onAuthorAboutUpdated={onAuthorAboutUpdated}
                  onAuthorPhotoUpdated={onAuthorPhotoUpdated}
                  onAuthorPhotosUpdated={onAuthorPhotosUpdated}
                  onSocialLinksUpdated={onSocialLinksUpdated}
                  onMonobankJarUpdated={onMonobankJarUpdated}
                  onMonobankModalTextsUpdated={onMonobankModalTextsUpdated}
                  onContactEmailUpdated={onContactEmailUpdated}
                  onInterviewsUpdated={onInterviewsUpdated}
                  onHomeActionAboutUpdated={onHomeActionAboutUpdated}
                  onHomeActionContactUpdated={onHomeActionContactUpdated}
                  onHomeActionMonobankUpdated={onHomeActionMonobankUpdated}
                  onHomeActionInterviewsUpdated={onHomeActionInterviewsUpdated}
                  getAuthHeaders={getAuthHeaders}
                  setFeedback={setFeedback}
                  requestedSubTab={requestedHomeSubTab}
                  onSubTabHandled={() => setRequestedHomeSubTab(null)}
                  visibleSections={['texts', 'marquee', 'repeaters', 'profile', 'contacts', 'socials', 'messages']}
                />
              )}

              {section === 'feedback' && (
                <StudioFeedbackTab
                  items={siteFeedback}
                  setItems={setSiteFeedback}
                  getAuthHeaders={getAuthHeaders}
                  setFeedback={setFeedback}
                />
              )}

              {section === 'telegram' && (
                <StudioTelegramTab
                  proseTelegramDiscountDraft={proseTelegramDiscountDraft}
                  setProseTelegramDiscountDraft={setProseTelegramDiscountDraft}
                  getAuthHeaders={getAuthHeaders}
                  setFeedback={setFeedback}
                  onCatalogUpdated={onCatalogUpdated}
                />
              )}

              {section === 'orders' && (
                <StudioOrdersTab
                  orders={orders}
                  isActive={section === 'orders'}
                />
              )}

              {section === 'analytics' && (
                <BehaviorAnalyticsTab
                  getAdminToken={getAdminToken}
                  uniqueVisitors={studioVisitors || uniqueVisitors}
                  onOpenLaunchReset={openLaunchResetModal}
                  resetVersion={analyticsResetVersion}
                />
              )}

              {section === 'users' && (
                <StudioUsersTab
                  getAuthHeaders={getAuthHeaders}
                  setFeedback={setFeedback}
                />
              )}
            </Suspense>
          </div>
        </div>
      </div>

      {launchResetModalOpen && (
        <div
          className="fixed inset-0 z-[60] bg-ink/75 dark:bg-black/85 flex items-center justify-center p-4"
          onClick={() => {
            if (!launchResetting) setLaunchResetModalOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="launch-reset-modal-title"
        >
          <div
            className="bg-white dark:bg-night-panel rounded-2xl w-full max-w-xl shadow-2xl border border-paper-sand dark:border-night-elevated overflow-hidden text-ink dark:text-cream-soft"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-5 border-b border-paper-sand/80 dark:border-night-elevated flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 flex items-center justify-center shrink-0 mt-0.5">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h4
                    id="launch-reset-modal-title"
                    className="text-base sm:text-lg font-semibold text-ink dark:text-cream-soft"
                  >
                    Підготовка до публічного запуску
                  </h4>
                  <p className="text-xs sm:text-[13px] text-ink-muted dark:text-sandstone mt-1">
                    Повне скидання тестової активності, взаємодій та статистики без видалення контенту чи налаштувань.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!launchResetting) setLaunchResetModalOpen(false);
                }}
                disabled={launchResetting}
                aria-label="Закрити вікно підтвердження"
                className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated cursor-pointer disabled:opacity-50 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-6 py-5 space-y-4 max-h-[70vh] overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl bg-rose-50/70 dark:bg-rose-950/25 border border-rose-200/80 dark:border-rose-500/30 p-3.5 space-y-1.5">
                  <p className="text-xs font-semibold text-rose-800 dark:text-rose-300">
                    Буде очищено (незворотно):
                  </p>
                  <ul className="text-xs text-ink dark:text-cream-soft/90 space-y-1 list-disc pl-4">
                    <li>Лайки віршів, оцінки й тижневі підсумки</li>
                    <li>Коментарі, відгуки про твори та відгуки про сайт</li>
                    <li>Історія донатів і тестові замовлення</li>
                    <li>Чат, скарги та режим чату</li>
                    <li>Перегляди й уся аналітика візитів</li>
                    <li>Заявки читачів, звернення й профілі тестових користувачів</li>
                  </ul>
                </div>

                <div className="rounded-xl bg-[#F2F6EE] dark:bg-night-elevated border border-pine/20 dark:border-silver/20 p-3.5 space-y-1.5">
                  <p className="text-xs font-semibold text-pine-dark dark:text-silver flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>Залишиться без змін:</span>
                  </p>
                  <ul className="text-xs text-ink dark:text-cream-soft/90 space-y-1 list-disc pl-4">
                    <li>Усі вірші, проза, блоги, товари й файли</li>
                    <li>Оформлення головної сторінки, знижки, тексти й фото</li>
                    <li>Інтеграції (Монобанк-банка, Telegram-бот, пошта)</li>
                    <li>Стан банок Монобанку без повторного дублювання старих донатів</li>
                    <li>Ваш обліковий запис адміністратора й доступ до студії</li>
                  </ul>
                </div>
              </div>

              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-paper dark:bg-night-card border border-paper-sand dark:border-night-elevated cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={launchResetConfirmed}
                  disabled={launchResetting}
                  onChange={(e) => setLaunchResetConfirmed(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-rose-700 cursor-pointer shrink-0"
                />
                <span className="text-xs sm:text-[13px] font-medium text-ink dark:text-cream-soft leading-snug">
                  Підтверджую повне очищення активності та статистики перед публічним запуском
                </span>
              </label>
            </div>

            <div className="px-6 py-4 bg-paper-oat/60 dark:bg-night border-t border-paper-sand/80 dark:border-night-elevated flex flex-wrap items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setLaunchResetModalOpen(false)}
                disabled={launchResetting}
                className="btn-editorial-ghost min-h-[40px] px-4 text-xs sm:text-[13px] disabled:opacity-50"
              >
                Скасувати
              </button>
              <button
                type="button"
                onClick={handleLaunchReset}
                disabled={!launchResetConfirmed || launchResetting}
                className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 rounded-lg text-xs sm:text-[13px] font-semibold text-white bg-rose-700 hover:bg-rose-800 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <RotateCcw className={`w-4 h-4 ${launchResetting ? 'animate-spin' : ''}`} />
                <span>{launchResetting ? 'Очищення...' : 'Очистити базу даних'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
