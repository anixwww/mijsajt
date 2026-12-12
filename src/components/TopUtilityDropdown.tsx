import {
  Activity,
  ArrowLeft,
  Bell,
  BellRing,
  Calendar,
  Camera,
  Check,
  ChevronDown,
  Clock,
  Download,
  ExternalLink,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  MessageSquare,
  Palette,
  Pencil,
  RefreshCw,
  Trash2,
  Table,
  User,
  UserX,
  X,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { getMessagingInstance } from '../firebase.ts';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import { useAuthStore, writeRememberedGuestHint } from '../store/useAuthStore.ts';
import { retainPwaUpdater, usePwaUpdateStore } from '../store/usePwaUpdateStore.ts';
import { useUiStore, type SiteTheme } from '../store/useUiStore.ts';
import type { FeedbackRecord, GuestUser, UserTopBadges } from '../types.ts';
import { SITE_VERSION } from '../constants/siteVersion.ts';
import { trackClick } from '../utils/analytics.ts';
import { fetchLeaderboardShared } from '../utils/leaderboardSync.ts';
import {
  getEnabledChatFiltersCount,
  useChatSystemFilters,
  type ChatSystemNotificationFilters,
} from '../utils/chatFeedSettings.ts';
import {
  getFestiveLightsSummary,
  resolveFestivePaletteTheme,
  useFestiveLightsSettings,
  type FestiveLightsSettings,
} from '../utils/festiveLights.ts';
import { FestiveLightsSettingsPanel } from './FestiveLightsSettingsPanel.tsx';
import { PinPad } from './PinPad.tsx';
import { PWAInstallGuideModal } from './PWAInstallButton.tsx';
import { UserRankBadges } from './UserRankBadges.tsx';
import { GuestAvatarPickerPanel } from './guest/GuestAvatarPickerPanel.tsx';
import { NotificationBellControl } from './NotificationBellControl.tsx';
const SiteFeedbackModal = lazy(() =>
  import('./SiteFeedbackModal.tsx').then((m) => ({ default: m.SiteFeedbackModal }))
);

interface TopUtilityDropdownProps {
  guestUser?: GuestUser | null;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onUserUpdated?: (user: GuestUser) => void;
  onCatalogUpdated?: () => void;
  siteFeedbackItems?: FeedbackRecord[];
  onSiteFeedbackItemsChange?: (items: FeedbackRecord[]) => void;
  unreadFeedbackRepliesCount?: number;
  isAdmin?: boolean;
  getAdminToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onFeedbackRepliesMarkedRead?: () => void;
  onOpenAuthorStudio?: () => void;
  initialMenuOpen?: boolean;
  onOpenAuthModal?: () => void;
  onLogout?: (mode?: 'lock' | 'forget') => Promise<void> | void;
}

function formatSiteTime(totalSeconds?: number): string {
  const sec = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (sec < 60) return `${sec} с`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins} хв`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours} год ${remMins} хв` : `${hours} год`;
}

function formatRegisteredDate(createdAt?: string): string | null {
  if (!createdAt) return null;
  const parsed = new Date(createdAt);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('uk-UA', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function FestiveLightsIcon({
  active,
  className = 'w-4 h-4',
}: {
  active: boolean;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 3.5v2.2" />
      <path d="M12 18.3v2.2" />
      <path d="M3.5 12h2.2" />
      <path d="M18.3 12h2.2" />
      <path
        d="M12 6.8c.55 2.7 2.5 4.65 5.2 5.2-2.7.55-4.65 2.5-5.2 5.2-.55-2.7-2.5-4.65-5.2-5.2 2.7-.55 4.65-2.5 5.2-5.2Z"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.25 : 0}
      />
    </svg>
  );
}

function SnowfallIcon({
  active,
  className = 'w-4 h-4',
}: {
  active: boolean;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 3v18" />
      <path d="M4.2 7.5l15.6 9" />
      <path d="M19.8 7.5l-15.6 9" />
      <path d="M9.5 5.2L12 7.4l2.5-2.2" />
      <path d="M9.5 18.8L12 16.6l2.5 2.2" />
      {active && <circle cx="12" cy="12" r="2" fill="currentColor" fillOpacity={0.28} stroke="none" />}
    </svg>
  );
}

function WarmReadingLightIcon({
  active,
  className = 'w-4 h-4',
}: {
  active: boolean;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M9 18h6" />
      <path d="M10 21h4" />
      <path
        d="M15.1 14.8c.95-.95 1.9-2.25 1.9-4.05a5 5 0 1 0-10 0c0 1.8.95 3.1 1.9 4.05.45.45.75 1.05.85 1.7h4.5c.1-.65.4-1.25.85-1.7Z"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.24 : 0}
      />
      <path d="M12 2.5v1.3" />
      <path d="M4.6 5.6l.95.95" />
      <path d="M19.4 5.6l-.95.95" />
    </svg>
  );
}

function ToggleSwitchControl({
  checked,
  label,
  onToggle,
  size = 'md',
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
  size?: 'md' | 'sm';
}) {
  const isSm = size === 'sm';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={`relative inline-flex shrink-0 items-center rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 cursor-pointer ${
        isSm ? 'h-5 w-9' : 'h-6 w-11'
      } ${
        checked
          ? 'bg-emerald-500 hover:bg-emerald-400 dark:bg-emerald-500 dark:hover:bg-emerald-400'
          : 'bg-paper-stone dark:bg-night-muted'
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-block rounded-full bg-white shadow-sm transition-transform duration-200 will-change-transform ${
          isSm
            ? `h-4 w-4 ${checked ? 'translate-x-[18px]' : 'translate-x-[2px]'}`
            : `h-5 w-5 ${checked ? 'translate-x-[22px]' : 'translate-x-[2px]'}`
        }`}
      />
    </button>
  );
}

export function TopUtilityDropdown({
  guestUser,
  getGuestToken,
  onUserUpdated,
  onCatalogUpdated,
  siteFeedbackItems,
  onSiteFeedbackItemsChange,
  unreadFeedbackRepliesCount = 0,
  isAdmin = false,
  getAdminToken,
  onFeedbackRepliesMarkedRead,
  onOpenAuthorStudio,
  initialMenuOpen = false,
  onOpenAuthModal,
  onLogout,
}: TopUtilityDropdownProps) {
  const [menuOpen, setMenuOpen] = useState(initialMenuOpen);
  const [bellCloseSignal, setBellCloseSignal] = useState(0);
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const feedbackOpen = useUiStore((s) => s.feedbackModalOpen);
  const setFeedbackOpen = useUiStore((s) => s.setFeedbackModalOpen);
  const menuWrapperRef = useRef<HTMLDivElement | null>(null);
  const avatarFileInputRef = useRef<HTMLInputElement | null>(null);
  const pinSubmitTimerRef = useRef<number | null>(null);

  const hasFirebaseSession = useAuthStore((s) => s.hasFirebaseSession);
  const requiresGoogleForAdmin = useAuthStore((s) => s.requiresGoogleForAdmin);

  const [editingDisplayName, setEditingDisplayName] = useState(false);
  const [displayNameInput, setDisplayNameInput] = useState('');
  const [savingDisplayName, setSavingDisplayName] = useState(false);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [avatarPhotos, setAvatarPhotos] = useState<string[]>([]);
  const [loadingAvatarPhotos, setLoadingAvatarPhotos] = useState(false);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [avatarSavingUrl, setAvatarSavingUrl] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);

  const [liveBadges, setLiveBadges] = useState<UserTopBadges | undefined>(guestUser?.badges);
  const [pinSetupStep, setPinSetupStep] = useState<null | 'current' | 'new' | 'confirm'>(null);
  const [pinSetupCurrentValue, setPinSetupCurrentValue] = useState('');
  const [pinSetupFirstValue, setPinSetupFirstValue] = useState('');
  const [pinSetupInput, setPinSetupInput] = useState('');
  const [pinSetupErrorTick, setPinSetupErrorTick] = useState(0);
  const [pinSetupSaving, setPinSetupSaving] = useState(false);
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isAndroid,
    isMacSafari,
    isInIframe: isPWAInIframe,
    install: installPWA,
  } = usePWAInstall();
  const updateAvailable = usePwaUpdateStore((s) => s.updateAvailable);
  const isUpdatingApp = usePwaUpdateStore((s) => s.isUpdating);
  const forceUpdateApp = usePwaUpdateStore((s) => s.forceUpdateApp);

  useEffect(() => retainPwaUpdater(), []);

  const isInIframe = typeof window !== 'undefined' && window.self !== window.top;

  const [notifStatus, setNotifStatus] = useState<'default' | 'granted' | 'denied'>(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission as 'default' | 'granted' | 'denied';
    }
    return 'default';
  });

  const [festiveLights, updateFestiveLights] = useFestiveLightsSettings();
  const [festiveLightsExpanded, setFestiveLightsExpanded] = useState(false);
  const festivePaletteTheme = resolveFestivePaletteTheme(
    festiveLights.palette,
    festiveLights.customColor
  );

  const siteTheme = useUiStore((s) => s.siteTheme);
  const setSiteTheme = useUiStore((s) => s.setSiteTheme);
  const [themesExpanded, setThemesExpanded] = useState(false);

  const snowfallEnabled = useUiStore((s) => s.snowfallEnabled);
  const setSnowfallEnabled = useUiStore((s) => s.setSnowfallEnabled);
  const heroMarqueeVisible = useUiStore((s) => s.heroMarqueeVisible);
  const setHeroMarqueeVisible = useUiStore((s) => s.setHeroMarqueeVisible);
  const [chatFilters, updateChatFilters] = useChatSystemFilters();
  const [chatSettingsExpanded, setChatSettingsExpanded] = useState(false);
  const enabledChatFiltersCount = getEnabledChatFiltersCount(chatFilters);

  const [warmReadingLightEnabled, setWarmReadingLightEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem('dankiv_warm_reading_light_enabled') === 'true';
    } catch {
      return false;
    }
  });

  const [notifEnabled, setNotifEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const stored = localStorage.getItem('dankiv_notifications_enabled');
      if (
        !isInIframe &&
        'Notification' in window &&
        Notification.permission === 'granted'
      ) {
        return stored !== 'false';
      }
      return stored === 'true';
    } catch {
      return (
        !isInIframe &&
        'Notification' in window &&
        Notification.permission === 'granted'
      );
    }
  });

  const [notifNotice, setNotifNotice] = useState<{
    text: string;
    needsStandaloneTab?: boolean;
  } | null>(null);
  const notifTimeoutRef = useRef<number | null>(null);

  const standaloneNotifyUrl = (() => {
    if (typeof window === 'undefined') return '/?notify=1';
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('notify', '1');
      return url.toString();
    } catch {
      return '/?notify=1';
    }
  })();

  const showNotifBanner = (
    notice: { text: string; needsStandaloneTab?: boolean },
    durationMs = 6500
  ) => {
    if (notifTimeoutRef.current) {
      window.clearTimeout(notifTimeoutRef.current);
    }
    setNotifNotice(notice);
    notifTimeoutRef.current = window.setTimeout(() => {
      setNotifNotice(null);
    }, durationMs);
  };

  useEffect(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    const perm = Notification.permission as 'default' | 'granted' | 'denied';
    setNotifStatus(perm);
    if (!isInIframe && perm === 'granted') {
      try {
        setNotifEnabled(localStorage.getItem('dankiv_notifications_enabled') !== 'false');
      } catch {
        setNotifEnabled(true);
      }
    }

    let permStatus: PermissionStatus | null = null;
    if ('permissions' in navigator && typeof navigator.permissions.query === 'function') {
      navigator.permissions
        .query({ name: 'notifications' as PermissionName })
        .then((status) => {
          permStatus = status;
          const syncState = () => {
            const nextPerm = Notification.permission as 'default' | 'granted' | 'denied';
            setNotifStatus(nextPerm);
          };
          status.onchange = syncState;
        })
        .catch(() => {
          // Ignore Permissions API fallback
        });
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get('notify') === '1' && !isInIframe && Notification.permission === 'default') {
      setMenuOpen(true);
      setNotifNotice({
        text: 'Натисніть перемикач «Сповіщення», щоб підтвердити системні сповіщення у браузері.',
      });
    }

    return () => {
      if (permStatus) {
        permStatus.onchange = null;
      }
      if (notifTimeoutRef.current) {
        window.clearTimeout(notifTimeoutRef.current);
      }
    };
  }, [isInIframe]);

  useEffect(() => {
    if (!menuOpen) {
      setEditingDisplayName(false);
      setAvatarPickerOpen(false);
      setProfileError(null);
      setProfileSuccess(null);
      setPinSetupStep(null);
      setPinSetupInput('');
      setPinSetupCurrentValue('');
      setPinSetupFirstValue('');
      if (pinSubmitTimerRef.current !== null) {
        window.clearTimeout(pinSubmitTimerRef.current);
        pinSubmitTimerRef.current = null;
      }
      return;
    }
    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (menuWrapperRef.current && target && !menuWrapperRef.current.contains(target)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (pinSetupStep) {
          setPinSetupStep(null);
          setPinSetupInput('');
          setPinSetupCurrentValue('');
          setPinSetupFirstValue('');
          setProfileError(null);
        } else if (editingDisplayName) {
          setEditingDisplayName(false);
          setDisplayNameInput(guestUser?.displayName || '');
          setProfileError(null);
        } else {
          setMenuOpen(false);
        }
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen, editingDisplayName, pinSetupStep, guestUser?.displayName]);

  useEffect(() => {
    if (!guestUser) {
      setLiveBadges(undefined);
      return;
    }
    setLiveBadges(guestUser.badges);
    if (!menuOpen) return;
    let active = true;
    const loadBadges = async () => {
      try {
        const token = getGuestToken ? await getGuestToken() : null;
        const json = await fetchLeaderboardShared({ token });
        if (!active || !json) return;
        setLiveBadges(json.currentUserBadges);
      } catch {
        // Ignore transient badge fetch errors
      }
    };
    void loadBadges();
    return () => {
      active = false;
    };
  }, [menuOpen, guestUser, getGuestToken]);

  useEffect(() => {
    return () => {
      if (pinSubmitTimerRef.current !== null) {
        window.clearTimeout(pinSubmitTimerRef.current);
        pinSubmitTimerRef.current = null;
      }
    };
  }, []);

  const fetchValidToken = useCallback(async (): Promise<string | null> => {
    if (!getGuestToken) return null;
    let token = await getGuestToken();
    if (token?.startsWith('guest_v1.')) {
      const refreshed = await getGuestToken(true);
      if (refreshed) token = refreshed;
    }
    return token;
  }, [getGuestToken]);

  const applyUserUpdate = useCallback(
    (nextUser: GuestUser) => {
      if (onUserUpdated) {
        onUserUpdated(nextUser);
      } else {
        const cleanUser: GuestUser = { ...nextUser, sessionToken: undefined };
        useAuthStore.getState().setGuestUser(cleanUser);
        useAuthStore.getState().setRememberedGuest(writeRememberedGuestHint(cleanUser));
      }
    },
    [onUserUpdated]
  );

  const loadAvatarPhotos = useCallback(async () => {
    if (!guestUser) return;
    setLoadingAvatarPhotos(true);
    try {
      const token = await fetchValidToken();
      if (!token) return;
      const res = await fetch('/api/guest/avatar-photos', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = (await res.json()) as { photos?: string[] };
      if (Array.isArray(data.photos)) {
        setAvatarPhotos(data.photos);
      }
    } catch {
      // Ignore transient error
    } finally {
      setLoadingAvatarPhotos(false);
    }
  }, [fetchValidToken, guestUser]);

  const handleToggleAvatarPicker = useCallback(() => {
    setProfileError(null);
    setProfileSuccess(null);
    setAvatarPickerOpen((prev) => {
      const next = !prev;
      if (next) {
        void loadAvatarPhotos();
      }
      return next;
    });
  }, [loadAvatarPhotos]);

  const handleSaveDisplayName = async () => {
    if (!guestUser || savingDisplayName) return;
    const nextDisplayName = displayNameInput.trim();
    if (!nextDisplayName) {
      setProfileError('Вкажіть нікнейм.');
      return;
    }
    setSavingDisplayName(true);
    setProfileError(null);
    setProfileSuccess(null);
    try {
      const token = await fetchValidToken();
      if (!token) {
        setProfileError('Сесія авторизації закінчилась. Увійдіть повторно.');
        return;
      }
      const res = await fetch('/api/guest/profile', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          displayName: nextDisplayName,
        }),
      });
      const data = (await res.json()) as { user?: GuestUser; error?: string };
      if (!res.ok || !data.user) {
        setProfileError(data.error || 'Не вдалося оновити нікнейм.');
        return;
      }
      applyUserUpdate(data.user);
      onCatalogUpdated?.();
      setEditingDisplayName(false);
      setProfileSuccess('Нікнейм оновлено');
    } catch {
      setProfileError('Помилка з’єднання із сервером.');
    } finally {
      setSavingDisplayName(false);
    }
  };

  const handleSelectAvatarPhoto = async (photoUrl: string) => {
    if (!guestUser || avatarSavingUrl !== null || avatarUploading) return;
    setAvatarSavingUrl(photoUrl || '__clear__');
    setProfileError(null);
    setProfileSuccess(null);
    try {
      const token = await fetchValidToken();
      if (!token) {
        setProfileError('Сесія авторизації закінчилась. Увійдіть повторно.');
        return;
      }
      const res = await fetch('/api/guest/profile', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          displayName: guestUser.displayName,
          photoUrl,
        }),
      });
      const data = (await res.json()) as { user?: GuestUser; error?: string };
      if (!res.ok || !data.user) {
        setProfileError(data.error || 'Не вдалося оновити аватар.');
        return;
      }
      applyUserUpdate(data.user);
      onCatalogUpdated?.();
      setProfileSuccess(photoUrl ? 'Аватар оновлено' : 'Аватар прибрано');
      setAvatarPickerOpen(false);
    } catch {
      setProfileError('Помилка з’єднання із сервером.');
    } finally {
      setAvatarSavingUrl(null);
    }
  };

  const handleAvatarFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !guestUser || avatarUploading) return;

    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      setProfileError('Підтримуються лише зображення PNG, JPG, WEBP або GIF.');
      return;
    }
    if (file.size > 6 * 1024 * 1024) {
      setProfileError('Розмір зображення не повинен перевищувати 6 МБ.');
      return;
    }

    setAvatarUploading(true);
    setProfileError(null);
    setProfileSuccess(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('read_failed'));
        reader.readAsDataURL(file);
      });

      const token = await fetchValidToken();
      if (!token) {
        setProfileError('Сесія авторизації закінчилась. Увійдіть повторно.');
        return;
      }

      const res = await fetch('/api/guest/upload-avatar', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ dataUrl }),
      });
      const data = (await res.json()) as {
        user?: GuestUser;
        photos?: string[];
        error?: string;
      };
      if (!res.ok || !data.user) {
        setProfileError(data.error || 'Не вдалося завантажити фото.');
        return;
      }
      if (Array.isArray(data.photos)) {
        setAvatarPhotos(data.photos);
      }
      applyUserUpdate(data.user);
      onCatalogUpdated?.();
      setProfileSuccess('Аватар оновлено');
      setAvatarPickerOpen(false);
    } catch {
      setProfileError('Не вдалося завантажити фото.');
    } finally {
      setAvatarUploading(false);
    }
  };

  const startPinSetup = () => {
    setProfileError(null);
    setProfileSuccess(null);
    setPinSetupInput('');
    setPinSetupCurrentValue('');
    setPinSetupFirstValue('');
    if (guestUser?.hasPin && !hasFirebaseSession) {
      setPinSetupStep('current');
    } else {
      setPinSetupStep('new');
    }
  };

  const handlePinSetupDigitComplete = (digits: string) => {
    if (pinSetupSaving) return;
    if (pinSubmitTimerRef.current !== null) {
      window.clearTimeout(pinSubmitTimerRef.current);
    }

    pinSubmitTimerRef.current = window.setTimeout(async () => {
      pinSubmitTimerRef.current = null;
      if (pinSetupStep === 'current') {
        setPinSetupCurrentValue(digits);
        setPinSetupInput('');
        setPinSetupStep('new');
        setProfileError(null);
        return;
      }
      if (pinSetupStep === 'new') {
        setPinSetupFirstValue(digits);
        setPinSetupInput('');
        setPinSetupStep('confirm');
        setProfileError(null);
        return;
      }
      if (pinSetupStep === 'confirm') {
        if (digits !== pinSetupFirstValue) {
          setPinSetupInput('');
          setPinSetupErrorTick((t) => t + 1);
          setProfileError('ПІН-коди не збігаються. Повторіть ще раз.');
          return;
        }
        setPinSetupSaving(true);
        setProfileError(null);
        try {
          const token = await fetchValidToken();
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          };
          if (token) headers['Authorization'] = `Bearer ${token}`;

          const res = await fetch('/api/guest/pin/set', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({
              pin: digits,
              ...(pinSetupCurrentValue ? { currentPin: pinSetupCurrentValue } : {}),
            }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            user?: GuestUser;
            error?: string;
          };
          if (!res.ok || !data.user) {
            setPinSetupInput('');
            setPinSetupErrorTick((t) => t + 1);
            if (res.status === 401 && guestUser?.hasPin) {
              setPinSetupCurrentValue('');
              setPinSetupFirstValue('');
              setPinSetupStep('current');
            }
            setProfileError(data.error || 'Не вдалося зберегти ПІН-код.');
            return;
          }
          applyUserUpdate(data.user);
          setPinSetupStep(null);
          setPinSetupInput('');
          setPinSetupCurrentValue('');
          setPinSetupFirstValue('');
          setProfileSuccess('6-значний ПІН-код увімкнено');
        } catch {
          setPinSetupInput('');
          setPinSetupErrorTick((t) => t + 1);
          setProfileError('Помилка з’єднання із сервером.');
        } finally {
          setPinSetupSaving(false);
        }
      }
    }, 110);
  };

  const handleDisablePin = async () => {
    setPinSetupSaving(true);
    setProfileError(null);
    setProfileSuccess(null);
    try {
      const token = await fetchValidToken();
      const headers: Record<string, string> = {
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const res = await fetch('/api/guest/pin', {
        method: 'DELETE',
        credentials: 'include',
        headers,
      });
      const data = (await res.json().catch(() => ({}))) as {
        user?: GuestUser;
        error?: string;
      };
      if (!res.ok || !data.user) {
        setProfileError(data.error || 'Не вдалося вимкнути ПІН-код.');
        return;
      }
      applyUserUpdate(data.user);
      setPinSetupStep(null);
      setProfileSuccess('Швидкий ПІН-код вимкнено');
    } catch {
      setProfileError('Помилка з’єднання із сервером.');
    } finally {
      setPinSetupSaving(false);
    }
  };

  const emitNotificationsPreference = (enabled: boolean) => {
    try {
      localStorage.setItem('dankiv_notifications_enabled', enabled ? 'true' : 'false');
    } catch {
      // Ignore storage error
    }
    window.dispatchEvent(
      new CustomEvent('dankiv:notifications-changed', { detail: { enabled } })
    );
  };

  const handleToggleFestiveLights = () => {
    const next = !festiveLights.enabled;
    updateFestiveLights({ enabled: next });
    if (!next) {
      setFestiveLightsExpanded(false);
    }
    trackClick(
      'settings:festive_lights',
      `Святкова ілюмінація: ${next ? 'Увімкнено' : 'Вимкнено'}`,
      'action'
    );
  };

  const handleUpdateFestiveLights = (patch: Partial<FestiveLightsSettings>) => {
    updateFestiveLights(patch);
    if (patch.mode) {
      trackClick('settings:festive_lights_mode', `Ілюмінація режим: ${patch.mode}`, 'action');
    } else if (patch.palette) {
      trackClick(
        'settings:festive_lights_color',
        `Ілюмінація колір: ${patch.palette === 'custom' ? patch.customColor || 'custom' : patch.palette}`,
        'action'
      );
    }
  };

  const handleSelectSiteTheme = (nextTheme: SiteTheme) => {
    setSiteTheme(nextTheme);
    trackClick(
      `settings:theme_${nextTheme}`,
      `Тема: ${nextTheme === 'aurora' ? 'Полярне сяйво' : 'Стандартна'}`,
      'action'
    );
  };



  const handleToggleSnowfall = () => {
    const next = !snowfallEnabled;
    setSnowfallEnabled(next);
    trackClick(
      'settings:snowfall',
      `Снігопад: ${next ? 'Увімкнено' : 'Вимкнено'}`,
      'action'
    );
  };

  const handleToggleMarqueeVisible = () => {
    const next = !heroMarqueeVisible;
    setHeroMarqueeVisible(next);
    trackClick(
      'settings:hero_marquee',
      `Біжуча стрічка: ${next ? 'Показано' : 'Приховано'}`,
      'action'
    );
  };

  const handleToggleChatFilter = (
    key: keyof ChatSystemNotificationFilters,
    label: string
  ) => {
    const nextValue = !chatFilters[key];
    updateChatFilters({ [key]: nextValue });
    trackClick(
      `settings:chat_filter_${key}`,
      `Фільтр чату (${label}): ${nextValue ? 'Увімкнено' : 'Вимкнено'}`,
      'action'
    );
  };

  const handleToggleWarmReadingLight = () => {
    const next = !warmReadingLightEnabled;
    setWarmReadingLightEnabled(next);
    try {
      localStorage.setItem('dankiv_warm_reading_light_enabled', next ? 'true' : 'false');
    } catch {
      // Ignore storage error
    }
    window.dispatchEvent(
      new CustomEvent('dankiv:warm-reading-light-changed', { detail: { enabled: next } })
    );
    trackClick(
      'settings:warm_reading_light',
      `Тепле освітлення: ${next ? 'Увімкнено' : 'Вимкнено'}`,
      'action'
    );
  };

  const handleToggleNotifications = async () => {
    if (notifEnabled) {
      setNotifEnabled(false);
      emitNotificationsPreference(false);
      showNotifBanner({ text: 'Сповіщення про новинки вимкнено.' }, 3500);
      return;
    }

    // Always enable on-site alerts immediately so the switch works in all environments
    setNotifEnabled(true);
    emitNotificationsPreference(true);

    if (typeof window === 'undefined' || !('Notification' in window)) {
      showNotifBanner({
        text: 'Сповіщення на сайті увімкнено! Повідомлятимемо про нові публікації.',
      });
      return;
    }

    if (isInIframe) {
      showNotifBanner(
        {
          text: 'Сповіщення на сайті увімкнено. Щоб отримувати також системні сповіщення поза вкладкою, відкрийте сайт окремо:',
          needsStandaloneTab: true,
        },
        9000
      );
      return;
    }

    try {
      const permission: NotificationPermission =
        Notification.permission === 'granted'
          ? 'granted'
          : Notification.permission === 'denied'
            ? 'denied'
            : await new Promise((resolve, reject) => {
                try {
                  const maybePromise = Notification.requestPermission((legacyResult) => {
                    resolve(legacyResult);
                  });
                  if (maybePromise && typeof maybePromise.then === 'function') {
                    maybePromise.then(resolve, reject);
                  }
                } catch (err) {
                  reject(err);
                }
              });

      setNotifStatus(permission as 'default' | 'granted' | 'denied');

      if (permission === 'granted') {
        let swReg: ServiceWorkerRegistration | undefined;
        if ('serviceWorker' in navigator) {
          try {
            swReg = await navigator.serviceWorker.getRegistration('/');
            if (!swReg) {
              swReg = await navigator.serviceWorker.register('/sw-notifications.js');
            }
            const readyWithTimeout = Promise.race([
              navigator.serviceWorker.ready,
              new Promise<undefined>((resolve) =>
                window.setTimeout(() => resolve(undefined), 1500)
              ),
            ]);
            const resolvedReady = await readyWithTimeout;
            if (resolvedReady) {
              swReg = resolvedReady;
            }
          } catch (e) {
            console.warn('ServiceWorker registration warning:', e);
          }
        }

        const vapidKey = (import.meta.env.VITE_FIREBASE_VAPID_KEY as string | undefined)?.trim();
        if (vapidKey) {
          try {
            const messaging = await getMessagingInstance();
            if (messaging) {
              const { getToken } = await import('firebase/messaging');
              await getToken(messaging, {
                vapidKey,
                serviceWorkerRegistration: swReg,
              });
            }
          } catch (e) {
            console.warn('FCM getToken notice:', e);
          }
        }

        showNotifBanner({
          text: 'Сповіщення увімкнено! Ви отримуватимете новини про публікації.',
        });

        const title = 'Андрій Даньків';
        const options: NotificationOptions = {
          body: 'Дякуємо! Ви отримуватимете сповіщення про вихід нових віршів, оповідань та публікацій.',
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
        };

        if (swReg && typeof swReg.showNotification === 'function') {
          try {
            await swReg.showNotification(title, options);
            return;
          } catch {
            // Fall back to direct Notification constructor
          }
        }

        try {
          new Notification(title, options);
        } catch {
          // Ignore if direct Notification constructor is restricted
        }
      } else if (permission === 'denied') {
        showNotifBanner(
          {
            text: 'Сповіщення на сайті увімкнено. Щоб дозволити й системні push у браузері, натисніть значок налаштувань зліва від адреси сайту.',
          },
          7000
        );
      } else {
        showNotifBanner({
          text: 'Сповіщення на сайті увімкнено. Підтвердьте запит браузера для системних сповіщень.',
        });
      }
    } catch {
      showNotifBanner({
        text: 'Сповіщення на сайті увімкнено! Ви отримуватимете повідомлення про нові публікації.',
      });
    }
  };

  const isNotifActive = notifEnabled;
  const hasSystemPush = !isInIframe && notifStatus === 'granted' && notifEnabled;

  const handleInstallFromMenu = async () => {
    setMenuOpen(false);
    trackClick('pwa:install_menu', 'Встановити додаток (меню)', 'action');
    if (isInstallable) {
      const accepted = await installPWA();
      if (!accepted) {
        setInstallGuideOpen(true);
      }
      return;
    }
    setInstallGuideOpen(true);
  };

  const handleForceUpdateFromMenu = () => {
    trackClick('pwa:force_update_menu', 'Оновлення додатку (меню)', 'action');
    void forceUpdateApp();
  };

  return (
    <div className="relative flex flex-col items-end gap-2">
      <div className="flex items-center gap-1 sm:gap-1.5">
        <NotificationBellControl
          isAdmin={isAdmin}
          guestUser={guestUser}
          getAdminToken={getAdminToken}
          getGuestToken={getGuestToken}
          externalOpenSignal={bellCloseSignal}
          onBeforeOpen={() => setMenuOpen(false)}
        />

        {isAdmin && onOpenAuthorStudio && (
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              setBellCloseSignal((n) => n + 1);
              trackClick('header:admin_studio', 'Кнопка адмін-панелі', 'action');
              onOpenAuthorStudio();
            }}
            aria-label="Адмін-панель (керування контентом і статистика)"
            title="Адмін-панель"
            className="relative touch-surface inline-flex items-center justify-center w-9 h-9 sm:w-10 sm:h-10 rounded-xl text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-ink/[0.06] dark:hover:bg-white/10 transition-colors duration-150 cursor-pointer shrink-0"
          >
            <LayoutDashboard className="w-[18px] h-[18px]" strokeWidth={1.9} />
          </button>
        )}

        {/* Burger Menu Controls */}
        <div ref={menuWrapperRef} className="relative inline-flex items-center shrink-0">
          <button
            type="button"
            onClick={() => {
              setMenuOpen((prev) => {
                const next = !prev;
                if (next) setBellCloseSignal((n) => n + 1);
                return next;
              });
            }}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={menuOpen ? 'Закрити меню налаштувань' : 'Відкрити меню налаштувань'}
            title={
              updateAvailable
                ? 'Налаштування · Доступне оновлення додатку'
                : unreadFeedbackRepliesCount > 0
                  ? 'Налаштування · Є відповідь автора на ваш відгук'
                  : 'Налаштування, сповіщення та відгук'
            }
            className={`relative touch-surface inline-flex items-center justify-center w-9 h-9 sm:w-10 sm:h-10 rounded-xl transition-colors duration-150 shrink-0 cursor-pointer ${
              menuOpen
                ? 'bg-ink/[0.08] dark:bg-white/12 text-ink dark:text-cream'
                : updateAvailable
                  ? 'text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15'
                  : 'text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-ink/[0.06] dark:hover:bg-white/10'
            }`}
          >
            {menuOpen ? (
              <X className="w-[18px] h-[18px]" strokeWidth={1.9} />
            ) : (
              <Menu className="w-[18px] h-[18px]" strokeWidth={1.9} />
            )}
            {(unreadFeedbackRepliesCount > 0 || updateAvailable) && !menuOpen && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 right-1.5 flex h-2 w-2"
              >
                {updateAvailable && (
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                )}
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500 ring-[1.5px] ring-paper dark:ring-night" />
              </span>
            )}
          </button>

          <AnimatePresence>
            {menuOpen && (
              <m.div
                role="menu"
                aria-label="Налаштування, сповіщення та відгук"
                initial={{ opacity: 0, y: 6, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.97 }}
                transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                className="absolute right-0 top-full mt-2 w-[min(calc(100vw-1.5rem),21.5rem)] max-h-[82vh] overflow-y-auto z-50 rounded-2xl bg-paper dark:bg-night-panel shadow-[0_18px_40px_-14px_rgba(20,20,19,0.28)] dark:shadow-[0_22px_48px_-14px_rgba(0,0,0,0.8)] p-3 space-y-2 text-left"
              >
                {/* 1st Position: Профіль */}
                {guestUser ? (
                  <div className="px-2.5 py-2.5 rounded-xl bg-paper-warm/75 dark:bg-night-card space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold uppercase tracking-wider text-ink-muted dark:text-parchment">
                        Профіль
                      </span>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={handleToggleAvatarPicker}
                        title="Змінити аватар"
                        aria-label="Змінити аватар"
                        className="relative shrink-0 group cursor-pointer rounded-full focus-visible:outline-2 focus-visible:outline-pine dark:focus-visible:outline-cream"
                      >
                        {guestUser.photoUrl ? (
                          <img
                            src={guestUser.photoUrl}
                            alt={guestUser.displayName}
                            width={48}
                            height={48}
                            decoding="async"
                            referrerPolicy="no-referrer"
                            className="w-12 h-12 rounded-full object-cover ring-1 ring-black/10 dark:ring-white/15 group-hover:opacity-90 transition-opacity"
                          />
                        ) : (
                          <span className="w-12 h-12 rounded-full bg-paper-sand dark:bg-night-elevated text-pine dark:text-silver inline-flex items-center justify-center ring-1 ring-black/10 dark:ring-white/12">
                            <User className="w-5 h-5" strokeWidth={1.85} />
                          </span>
                        )}
                        <span
                          aria-hidden="true"
                          className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full bg-paper dark:bg-night-panel text-ink dark:text-cream shadow-xs ring-1 ring-black/10 dark:ring-white/15 inline-flex items-center justify-center"
                        >
                          <Camera className="w-2.5 h-2.5" strokeWidth={2} />
                        </span>
                      </button>

                      <div className="min-w-0 flex-1 space-y-1">
                        {editingDisplayName ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              maxLength={40}
                              autoFocus
                              value={displayNameInput}
                              onChange={(e) => setDisplayNameInput(e.target.value.slice(0, 40))}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleSaveDisplayName();
                                } else if (e.key === 'Escape') {
                                  e.stopPropagation();
                                  setEditingDisplayName(false);
                                  setDisplayNameInput(guestUser.displayName || '');
                                  setProfileError(null);
                                }
                              }}
                              aria-label="Нікнейм"
                              placeholder="Ваш нікнейм"
                              className="min-w-0 flex-1 bg-white dark:bg-night-lift rounded-lg px-2 py-1 text-xs font-medium text-ink dark:text-cream ring-1 ring-black/10 dark:ring-white/12 focus:outline-none focus:ring-pine dark:focus:ring-silver"
                            />
                            <button
                              type="button"
                              disabled={savingDisplayName}
                              onClick={() => void handleSaveDisplayName()}
                              aria-label="Зберегти нікнейм"
                              className="w-6 h-6 rounded-md bg-pine-dark text-white dark:bg-cream dark:text-night inline-flex items-center justify-center shrink-0 hover:opacity-90 cursor-pointer disabled:opacity-50"
                            >
                              <Check className="w-3.5 h-3.5" strokeWidth={2.2} />
                            </button>
                            <button
                              type="button"
                              disabled={savingDisplayName}
                              onClick={() => {
                                setEditingDisplayName(false);
                                setDisplayNameInput(guestUser.displayName || '');
                                setProfileError(null);
                              }}
                              aria-label="Скасувати редагування нікнейму"
                              className="w-6 h-6 rounded-md bg-paper-sand dark:bg-night-elevated text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream inline-flex items-center justify-center shrink-0 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" strokeWidth={2} />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1 min-w-0">
                            <p className="text-[13px] font-semibold text-ink dark:text-cream truncate">
                              {guestUser.displayName}
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                setDisplayNameInput(guestUser.displayName || '');
                                setEditingDisplayName(true);
                                setProfileError(null);
                                setProfileSuccess(null);
                              }}
                              title="Змінити нікнейм"
                              aria-label="Змінити нікнейм"
                              className="p-1 rounded-md text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-paper-sand/80 dark:hover:bg-night-elevated transition-colors cursor-pointer shrink-0"
                            >
                              <Pencil className="w-3 h-3" strokeWidth={1.9} />
                            </button>
                          </div>
                        )}

                        {guestUser.email && (
                          <p
                            title={guestUser.email}
                            className="flex items-center gap-1.5 text-xs text-ink-muted dark:text-parchment truncate"
                          >
                            <Mail className="w-3 h-3 shrink-0 opacity-75" strokeWidth={1.8} />
                            <span className="truncate">{guestUser.email}</span>
                          </p>
                        )}

                      </div>

                      {!editingDisplayName && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={pinSetupSaving}
                            onClick={() => {
                              if (pinSetupStep) {
                                setPinSetupStep(null);
                                setPinSetupInput('');
                                setPinSetupCurrentValue('');
                                setPinSetupFirstValue('');
                                setProfileError(null);
                              } else {
                                startPinSetup();
                              }
                            }}
                            aria-label={guestUser.hasPin ? 'Змінити швидкий ПІН-код' : 'Встановити швидкий ПІН-код'}
                            title={guestUser.hasPin ? 'Змінити швидкий ПІН-код' : 'Встановити швидкий ПІН-код'}
                            className={`inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                              guestUser.hasPin
                                ? 'bg-paper-sand dark:bg-night-elevated hover:bg-paper-stone dark:hover:bg-night-muted text-ink dark:text-cream'
                                : 'bg-ink text-paper dark:bg-cream dark:text-ink hover:opacity-90'
                            }`}
                          >
                            <KeyRound className="w-3.5 h-3.5 shrink-0" strokeWidth={1.85} />
                            <span>PIN</span>
                          </button>

                          {guestUser.hasPin && (
                            <button
                              type="button"
                              disabled={pinSetupSaving}
                              onClick={() => void handleDisablePin()}
                              aria-label="Вимкнути ПІН-код"
                              title="Вимкнути ПІН-код"
                              className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="w-3.5 h-3.5 shrink-0" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {onOpenAuthModal && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onOpenAuthModal();
                        }}
                        className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-pear-pine-gradient text-white text-sm font-semibold shadow-[0_6px_16px_-8px_rgba(30,58,41,0.48)] dark:shadow-[0_6px_16px_-8px_rgba(0,0,0,0.6)] hover:opacity-95 active:scale-[0.98] transition-all duration-150 inline-flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <Table className="w-4 h-4 shrink-0" strokeWidth={2} />
                        <span>Кабінет</span>
                      </button>
                    )}

                    <div className="pt-2 border-t border-black/[0.06] dark:border-white/[0.08] space-y-1 text-xs text-ink-muted dark:text-parchment">
                      {formatRegisteredDate(guestUser.createdAt) && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5">
                            <Calendar className="w-3 h-3 shrink-0 opacity-75" strokeWidth={1.8} />
                            <span>Дата реєстрації</span>
                          </span>
                          <span className="font-medium text-ink dark:text-cream tabular-nums">
                            {formatRegisteredDate(guestUser.createdAt)}
                          </span>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5">
                          <Clock className="w-3 h-3 shrink-0 opacity-75" strokeWidth={1.8} />
                          <span>Сумарно часу на сайті</span>
                        </span>
                        <span className="font-mono font-medium text-ink dark:text-cream tabular-nums">
                          {formatSiteTime(guestUser.totalTimeSeconds)}
                        </span>
                      </div>
                    </div>

                    {((!(isAdmin || requiresGoogleForAdmin) && liveBadges?.activityRank) || liveBadges?.donorRank) && (
                      <div className="pt-2 border-t border-black/[0.06] dark:border-white/[0.08] space-y-1.5">
                        <p className="text-xs text-ink-muted dark:text-parchment">
                          Відзнаки рейтингу:
                        </p>
                        <UserRankBadges
                          badges={
                            (isAdmin || requiresGoogleForAdmin) && liveBadges
                              ? liveBadges.donorRank
                                ? { donorRank: liveBadges.donorRank }
                                : undefined
                              : liveBadges
                          }
                          size="md"
                        />
                      </div>
                    )}

                    {pinSetupStep && (
                      <div className="pt-2 border-t border-black/[0.06] dark:border-white/[0.08] space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            disabled={pinSetupSaving}
                            onClick={() => {
                              setPinSetupStep(null);
                              setPinSetupInput('');
                              setPinSetupCurrentValue('');
                              setPinSetupFirstValue('');
                              setProfileError(null);
                            }}
                            className="inline-flex items-center gap-1 text-xs text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream cursor-pointer"
                          >
                            <ArrowLeft className="w-3.5 h-3.5" />
                            <span>Назад</span>
                          </button>
                          <span className="text-xs font-medium text-ink-muted dark:text-parchment">
                            {pinSetupStep === 'current'
                              ? 'Поточний ПІН'
                              : pinSetupStep === 'new'
                                ? 'Крок 1 з 2'
                                : 'Крок 2 з 2'}
                          </span>
                        </div>

                        <p className="text-center text-xs font-medium text-ink dark:text-cream">
                          {pinSetupStep === 'current'
                            ? 'Введіть поточний 6-значний ПІН-код'
                            : pinSetupStep === 'new'
                              ? 'Придумайте 6-значний ПІН-код'
                              : 'Повторіть новий ПІН-код'}
                        </p>

                        <PinPad
                          value={pinSetupInput}
                          onChange={setPinSetupInput}
                          onComplete={handlePinSetupDigitComplete}
                          loading={pinSetupSaving}
                          errorTrigger={pinSetupErrorTick}
                          keyboardActive={menuOpen && Boolean(pinSetupStep)}
                        />
                      </div>
                    )}

                    {profileError && (
                      <p className="text-xs text-rose-600 dark:text-rose-400 leading-snug">
                        {profileError}
                      </p>
                    )}
                    {profileSuccess && (
                      <p className="text-xs text-emerald-700 dark:text-emerald-300 font-medium leading-snug">
                        {profileSuccess}
                      </p>
                    )}

                    {avatarPickerOpen && (
                      <div className="pt-1">
                        <GuestAvatarPickerPanel
                          currentPhotoUrl={guestUser.photoUrl}
                          avatarPhotos={avatarPhotos}
                          loadingAvatarPhotos={loadingAvatarPhotos}
                          avatarUploading={avatarUploading}
                          avatarSavingUrl={avatarSavingUrl}
                          avatarFileInputRef={avatarFileInputRef}
                          onAvatarFileChange={handleAvatarFileChange}
                          onSelectAvatarPhoto={(url) => void handleSelectAvatarPhoto(url)}
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenAuthModal?.();
                    }}
                    className="w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer text-left"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-8 h-8 rounded-lg bg-paper-sand dark:bg-night-elevated text-pine dark:text-silver inline-flex items-center justify-center shrink-0">
                        <User className="w-4 h-4" strokeWidth={1.9} />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                          Профіль
                        </p>
                        <p className="text-xs text-ink-muted dark:text-parchment truncate">
                          Увійдіть для налаштування профілю
                        </p>
                      </div>
                    </div>
                  </button>
                )}

                <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />

                {/* Notifications Toggle Switch Row */}
                <div
                  role="menuitem"
                  onClick={() => void handleToggleNotifications()}
                  className="flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer select-none"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-lg bg-paper-sand dark:bg-night-elevated text-pine dark:text-silver inline-flex items-center justify-center shrink-0">
                      {isNotifActive ? (
                        <BellRing className="w-4 h-4" strokeWidth={1.9} />
                      ) : (
                        <Bell className="w-4 h-4" strokeWidth={1.9} />
                      )}
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                        Сповіщення
                      </p>
                      <p className="text-xs text-ink-muted dark:text-parchment truncate">
                        {isInstalled && hasSystemPush
                          ? 'Увімкнено у додатку'
                          : hasSystemPush
                            ? 'Системні й на сайті увімк.'
                            : isNotifActive
                              ? 'Увімкнено на сайті'
                              : 'Нові вірші, проза та дописи'}
                      </p>
                    </div>
                  </div>
                  <ToggleSwitchControl
                    checked={isNotifActive}
                    label="Увімкнути або вимкнути сповіщення"
                    onToggle={() => void handleToggleNotifications()}
                  />
                </div>

                {notifNotice && (
                  <div className="mx-1 px-2.5 py-2 rounded-xl bg-paper-warm dark:bg-night-lift text-xs leading-relaxed text-[#3B3B37] dark:text-paper-stone space-y-1.5">
                    <p>{notifNotice.text}</p>
                    {notifNotice.needsStandaloneTab && (
                      <a
                        href={standaloneNotifyUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-pine-dark text-white dark:bg-cream dark:text-night font-semibold hover:opacity-90 transition-opacity whitespace-nowrap"
                      >
                        <span>Відкрити вкладку</span>
                        <ExternalLink className="w-3 h-3" strokeWidth={2} />
                      </a>
                    )}
                  </div>
                )}

                <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />

                {/* Site Themes Button & Switcher */}
                <div>
                  <button
                    type="button"
                    role="menuitem"
                    aria-expanded={themesExpanded}
                    onClick={() => setThemesExpanded((prev) => !prev)}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer select-none text-left"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-8 h-8 rounded-lg inline-flex items-center justify-center shrink-0 transition-colors bg-paper-sand dark:bg-night-elevated ${
                          siteTheme === 'aurora'
                            ? 'text-emerald-600 dark:text-emerald-300'
                            : 'text-pine dark:text-silver'
                        }`}
                      >
                        <Palette className="w-4 h-4" strokeWidth={1.9} />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                          Теми
                        </p>
                        <p className="text-xs text-ink-muted dark:text-parchment truncate">
                          {siteTheme === 'aurora' ? 'Полярне сяйво' : 'Стандартна'}
                        </p>
                      </div>
                    </div>
                    <ChevronDown
                      className={`w-4 h-4 text-ink-muted dark:text-parchment shrink-0 transition-transform duration-200 ${
                        themesExpanded ? 'rotate-180' : ''
                      }`}
                      strokeWidth={2}
                    />
                  </button>

                  {themesExpanded && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      role="radiogroup"
                      aria-label="Вибір теми оформлення"
                      className="mx-1 mt-1 mb-1.5 rounded-xl bg-paper-warm/80 dark:bg-night-card/90 border border-black/[0.06] dark:border-white/[0.08] p-2 space-y-1.5"
                    >
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={siteTheme === 'default'}
                        onClick={() => handleSelectSiteTheme('default')}
                        className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg transition-colors cursor-pointer text-left ${
                          siteTheme === 'default'
                            ? 'bg-white/90 dark:bg-night-elevated ring-1 ring-black/15 dark:ring-white/25'
                            : 'hover:bg-white/60 dark:hover:bg-night-surface'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            aria-hidden="true"
                            className="w-6 h-6 rounded-md shrink-0 ring-1 ring-white/15 bg-gradient-to-br from-[#181818] via-[#222222] to-[#323232]"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                              Стандартна
                            </p>
                            <p className="text-xs text-ink-muted dark:text-parchment/75 truncate">
                              Класичний темний фон
                            </p>
                          </div>
                        </div>
                        {siteTheme === 'default' && (
                          <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-300 shrink-0" strokeWidth={2.2} />
                        )}
                      </button>

                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={siteTheme === 'aurora'}
                        onClick={() => handleSelectSiteTheme('aurora')}
                        className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg transition-colors cursor-pointer text-left ${
                          siteTheme === 'aurora'
                            ? 'bg-white/90 dark:bg-night-elevated ring-1 ring-emerald-500/45 dark:ring-emerald-400/50'
                            : 'hover:bg-white/60 dark:hover:bg-night-surface'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            aria-hidden="true"
                            className="w-6 h-6 rounded-md shrink-0 ring-1 ring-white/20"
                            style={{
                              background:
                                'linear-gradient(135deg, #040911 10%, #24E08C 52%, #C8326E 92%)',
                            }}
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                              Полярне сяйво
                            </p>
                            <p className="text-xs text-ink-muted dark:text-parchment/75 truncate">
                              Живі атмосферні хвилі
                            </p>
                          </div>
                        </div>
                        {siteTheme === 'aurora' && (
                          <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-300 shrink-0" strokeWidth={2.2} />
                        )}
                      </button>
                    </div>
                  )}
                </div>

                <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />

                {/* Site Themes Button & Switcher */}
                <div>
                  <button
                    type="button"
                    role="menuitem"
                    aria-expanded={themesExpanded}
                    onClick={() => setThemesExpanded((prev) => !prev)}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer select-none text-left"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-8 h-8 rounded-lg inline-flex items-center justify-center shrink-0 transition-colors bg-paper-sand dark:bg-night-elevated ${
                          siteTheme === 'aurora'
                            ? 'text-emerald-600 dark:text-emerald-300'
                            : 'text-pine dark:text-silver'
                        }`}
                      >
                        <Palette className="w-4 h-4" strokeWidth={1.9} />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                          Теми
                        </p>
                        <p className="text-xs text-ink-muted dark:text-parchment truncate">
                          {siteTheme === 'aurora' ? 'Полярне сяйво' : 'Стандартна'}
                        </p>
                      </div>
                    </div>
                    <ChevronDown
                      className={`w-4 h-4 text-ink-muted dark:text-parchment shrink-0 transition-transform duration-200 ${
                        themesExpanded ? 'rotate-180' : ''
                      }`}
                      strokeWidth={2}
                    />
                  </button>

                  {themesExpanded && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      role="radiogroup"
                      aria-label="Вибір теми оформлення"
                      className="mx-1 mt-1 mb-1.5 rounded-xl bg-paper-warm/80 dark:bg-night-card/90 border border-black/[0.06] dark:border-white/[0.08] p-2 space-y-1.5"
                    >
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={siteTheme === 'default'}
                        onClick={() => handleSelectSiteTheme('default')}
                        className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg transition-colors cursor-pointer text-left ${
                          siteTheme === 'default'
                            ? 'bg-white/90 dark:bg-night-elevated ring-1 ring-black/15 dark:ring-white/25'
                            : 'hover:bg-white/60 dark:hover:bg-night-surface'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            aria-hidden="true"
                            className="w-6 h-6 rounded-md shrink-0 ring-1 ring-white/15 bg-gradient-to-br from-[#181818] via-[#222222] to-[#323232]"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                              Стандартна
                            </p>
                            <p className="text-xs text-ink-muted dark:text-parchment/75 truncate">
                              Класичний темний фон
                            </p>
                          </div>
                        </div>
                        {siteTheme === 'default' && (
                          <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-300 shrink-0" strokeWidth={2.2} />
                        )}
                      </button>

                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={siteTheme === 'aurora'}
                        onClick={() => handleSelectSiteTheme('aurora')}
                        className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg transition-colors cursor-pointer text-left ${
                          siteTheme === 'aurora'
                            ? 'bg-white/90 dark:bg-night-elevated ring-1 ring-emerald-500/45 dark:ring-emerald-400/50'
                            : 'hover:bg-white/60 dark:hover:bg-night-surface'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            aria-hidden="true"
                            className="w-6 h-6 rounded-md shrink-0 ring-1 ring-white/20"
                            style={{
                              background:
                                'linear-gradient(135deg, #040911 10%, #24E08C 52%, #C8326E 92%)',
                            }}
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                              Полярне сяйво
                            </p>
                            <p className="text-xs text-ink-muted dark:text-parchment/75 truncate">
                              Живі атмосферні хвилі
                            </p>
                          </div>
                        </div>
                        {siteTheme === 'aurora' && (
                          <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-300 shrink-0" strokeWidth={2.2} />
                        )}
                      </button>
                    </div>
                  )}
                </div>

                <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />

                {/* Festive Bottom Navigation Illumination Toggle & Settings */}
                <div>
                  <div
                    role="menuitem"
                    onClick={() => {
                      if (!festiveLights.enabled) {
                        updateFestiveLights({ enabled: true });
                        setFestiveLightsExpanded(true);
                      } else {
                        setFestiveLightsExpanded((prev) => !prev);
                      }
                    }}
                    className="flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer select-none"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        style={
                          festiveLights.enabled
                            ? { color: festivePaletteTheme.accentHex }
                            : undefined
                        }
                        className={`w-8 h-8 rounded-lg inline-flex items-center justify-center shrink-0 transition-colors bg-paper-sand dark:bg-night-elevated ${
                          festiveLights.enabled ? '' : 'text-pine dark:text-silver'
                        }`}
                      >
                        <FestiveLightsIcon active={festiveLights.enabled} className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                          Святкова ілюмінація
                        </p>
                        <p className="text-xs text-ink-muted dark:text-parchment truncate">
                          {getFestiveLightsSummary(festiveLights)}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {festiveLights.enabled && (
                        <button
                          type="button"
                          aria-expanded={festiveLightsExpanded}
                          aria-label="Налаштування анімації та кольору ілюмінації"
                          title="Налаштувати режим, темп і колір"
                          onClick={(e) => {
                            e.stopPropagation();
                            setFestiveLightsExpanded((prev) => !prev);
                          }}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-ink-muted dark:text-parchment hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                        >
                          <ChevronDown
                            className={`w-4 h-4 transition-transform duration-200 ${
                              festiveLightsExpanded ? 'rotate-180' : ''
                            }`}
                            strokeWidth={2}
                          />
                        </button>
                      )}
                      <ToggleSwitchControl
                        checked={festiveLights.enabled}
                        label="Увімкнути або вимкнути святкову ілюмінацію"
                        onToggle={handleToggleFestiveLights}
                      />
                    </div>
                  </div>

                  {festiveLights.enabled && festiveLightsExpanded && (
                    <FestiveLightsSettingsPanel
                      settings={festiveLights}
                      onUpdate={handleUpdateFestiveLights}
                    />
                  )}
                </div>

                <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />

                {/* Calm Cozy Falling Snow Toggle Row */}
                <div
                  role="menuitem"
                  onClick={handleToggleSnowfall}
                  className="flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer select-none"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-8 h-8 rounded-lg inline-flex items-center justify-center shrink-0 transition-colors ${
                        snowfallEnabled
                          ? 'bg-paper-sand dark:bg-night-elevated text-[#0284C7] dark:text-[#BAE6FD]'
                          : 'bg-paper-sand dark:bg-night-elevated text-pine dark:text-silver'
                      }`}
                    >
                      <SnowfallIcon active={snowfallEnabled} className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                        Снігопад
                      </p>
                      <p className="text-xs text-ink-muted dark:text-parchment truncate">
                        {snowfallEnabled ? 'Увімкнено' : 'Вимкнено'}
                      </p>
                    </div>
                  </div>
                  <ToggleSwitchControl
                    checked={snowfallEnabled}
                    label="Увімкнути або вимкнути сніжинки"
                    onToggle={handleToggleSnowfall}
                  />
                </div>

                <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />

                {/* Warm Reading Light Toggle Row */}
                <div
                  role="menuitem"
                  onClick={handleToggleWarmReadingLight}
                  className="flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer select-none"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-8 h-8 rounded-lg inline-flex items-center justify-center shrink-0 transition-colors ${
                        warmReadingLightEnabled
                          ? 'bg-paper-sand dark:bg-night-elevated text-[#D97706] dark:text-[#FBBF24]'
                          : 'bg-paper-sand dark:bg-night-elevated text-pine dark:text-silver'
                      }`}
                    >
                      <WarmReadingLightIcon active={warmReadingLightEnabled} className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                        Тепле освітлення
                      </p>
                      <p className="text-xs text-ink-muted dark:text-parchment truncate">
                        {warmReadingLightEnabled ? 'Увімкнено' : 'Для комфортного читання'}
                      </p>
                    </div>
                  </div>
                  <ToggleSwitchControl
                    checked={warmReadingLightEnabled}
                    label="Увімкнути або вимкнути тепле освітлення для читання"
                    onToggle={handleToggleWarmReadingLight}
                  />
                </div>

                {guestUser && (
                  <>
                    <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />

                    {/* Marquee Visibility Toggle Row */}
                    <div
                      role="menuitem"
                      onClick={handleToggleMarqueeVisible}
                      className="flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer select-none"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-8 h-8 rounded-lg inline-flex items-center justify-center shrink-0 transition-colors bg-paper-sand dark:bg-night-elevated ${
                            heroMarqueeVisible
                              ? 'text-amber-600 dark:text-amber-300'
                              : 'text-pine dark:text-silver'
                          }`}
                        >
                          <Activity className="w-4 h-4" strokeWidth={1.85} />
                        </span>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                            Біжуча стрічка
                          </p>
                          <p className="text-xs text-ink-muted dark:text-parchment truncate">
                            {heroMarqueeVisible ? 'Показано' : 'Приховано'}
                          </p>
                        </div>
                      </div>
                      <ToggleSwitchControl
                        checked={heroMarqueeVisible}
                        label="Показувати або приховати біжучу стрічку"
                        onToggle={handleToggleMarqueeVisible}
                      />
                    </div>

                    <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />
                    <div>
                      <button
                        type="button"
                        role="menuitem"
                        aria-expanded={chatSettingsExpanded}
                        onClick={() => setChatSettingsExpanded((prev) => !prev)}
                        className="w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer select-none text-left"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-8 h-8 rounded-lg inline-flex items-center justify-center shrink-0 bg-paper-sand dark:bg-night-elevated text-emerald-700 dark:text-emerald-300">
                            <MessageSquare className="w-4 h-4" strokeWidth={1.85} />
                          </span>
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                              Чат
                            </p>
                            <p className="text-xs text-ink-muted dark:text-parchment truncate">
                              {enabledChatFiltersCount === 3
                                ? 'Усі сповіщення увімкнено'
                                : `Сповіщення в чаті: ${enabledChatFiltersCount}/3`}
                            </p>
                          </div>
                        </div>
                        <ChevronDown
                          className={`w-4 h-4 text-ink-muted dark:text-parchment shrink-0 transition-transform duration-200 ${
                            chatSettingsExpanded ? 'rotate-180' : ''
                          }`}
                          strokeWidth={2}
                        />
                      </button>

                      {chatSettingsExpanded && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="mx-1 mt-1 mb-1.5 rounded-xl bg-paper-warm/80 dark:bg-night-card/90 border border-black/[0.06] dark:border-white/[0.08] p-2.5 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2 px-0.5">
                            <span className="text-xs font-semibold uppercase tracking-wider text-ink-muted dark:text-parchment/80">
                              Сповіщення в чаті
                            </span>
                            <span className="text-xs font-mono tabular-nums text-ink-muted dark:text-parchment/70">
                              {enabledChatFiltersCount}/3
                            </span>
                          </div>

                          {/* Дії юзерів */}
                          <div
                            role="menuitemcheckbox"
                            aria-checked={chatFilters.userActions}
                            onClick={() => handleToggleChatFilter('userActions', 'дії юзерів')}
                            className="flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg hover:bg-white/75 dark:hover:bg-night-surface transition-colors cursor-pointer select-none"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-ink dark:text-cream truncate">
                                Дії юзерів
                              </p>
                              <p className="text-xs text-ink-muted dark:text-parchment/70 truncate">
                                Лайки, оцінки та коментарі
                              </p>
                            </div>
                            <ToggleSwitchControl
                              size="sm"
                              checked={chatFilters.userActions}
                              label="Показувати сповіщення про дії юзерів у чаті"
                              onToggle={() => handleToggleChatFilter('userActions', 'дії юзерів')}
                            />
                          </div>

                          {/* Дії адміна */}
                          <div
                            role="menuitemcheckbox"
                            aria-checked={chatFilters.adminActions}
                            onClick={() => handleToggleChatFilter('adminActions', 'дії адміна')}
                            className="flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg hover:bg-white/75 dark:hover:bg-night-surface transition-colors cursor-pointer select-none"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-ink dark:text-cream truncate">
                                Дії адміна
                              </p>
                              <p className="text-xs text-ink-muted dark:text-parchment/70 truncate">
                                Нові вірші, проза та товари
                              </p>
                            </div>
                            <ToggleSwitchControl
                              size="sm"
                              checked={chatFilters.adminActions}
                              label="Показувати сповіщення про дії адміна у чаті"
                              onToggle={() => handleToggleChatFilter('adminActions', 'дії адміна')}
                            />
                          </div>

                          {/* Донати */}
                          <div
                            role="menuitemcheckbox"
                            aria-checked={chatFilters.donations}
                            onClick={() => handleToggleChatFilter('donations', 'донати')}
                            className="flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg hover:bg-white/75 dark:hover:bg-night-surface transition-colors cursor-pointer select-none"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-ink dark:text-cream truncate">
                                Донати
                              </p>
                              <p className="text-xs text-ink-muted dark:text-parchment/70 truncate">
                                Подяки за підтримку у стрічці
                              </p>
                            </div>
                            <ToggleSwitchControl
                              size="sm"
                              checked={chatFilters.donations}
                              label="Показувати сповіщення про донати у чаті"
                              onToggle={() => handleToggleChatFilter('donations', 'донати')}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )}

                <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    setFeedbackOpen(true);
                  }}
                  className="w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer text-left"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-lg bg-paper-sand dark:bg-night-elevated text-pine dark:text-silver inline-flex items-center justify-center shrink-0">
                      <MessageSquare className="w-4 h-4" strokeWidth={1.9} />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                        Відгук про сайт
                      </p>
                      <p className="text-xs text-ink-muted dark:text-parchment truncate">
                        {unreadFeedbackRepliesCount > 0
                          ? 'Є нова відповідь автора'
                          : 'Що змінити чи додати'}
                      </p>
                    </div>
                  </div>
                  {unreadFeedbackRepliesCount > 0 && (
                    <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-emerald-600 text-white text-xs leading-none inline-flex items-center justify-center font-semibold tabular-nums shrink-0">
                      {unreadFeedbackRepliesCount}
                    </span>
                  )}
                </button>

                <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleInstallFromMenu()}
                  className="w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer text-left"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-lg bg-paper-sand dark:bg-night-elevated text-pine dark:text-silver inline-flex items-center justify-center shrink-0">
                      <Download className="w-4 h-4" strokeWidth={1.9} />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                        Встановити додаток
                      </p>
                      <p className="text-xs text-ink-muted dark:text-parchment truncate">
                        {isInstalled
                          ? 'Встановлено на пристрій'
                          : isInstallable
                            ? 'На робочий стіл або екран'
                            : isIOS
                              ? 'На екран «Додому» (Apple)'
                              : isMacSafari
                                ? 'Додати до Dock (Safari)'
                                : 'ПК, Android, iPhone / iPad'}
                      </p>
                    </div>
                  </div>
                </button>

                <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />
                <button
                  type="button"
                  role="menuitem"
                  disabled={isUpdatingApp}
                  onClick={handleForceUpdateFromMenu}
                  className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl transition-all cursor-pointer text-left disabled:opacity-70 ${
                    updateAvailable
                      ? 'bg-emerald-500/12 dark:bg-emerald-500/15 ring-1 ring-emerald-500/40 hover:bg-emerald-500/18 dark:hover:bg-emerald-500/22 shadow-[0_0_18px_-6px_rgba(16,185,129,0.45)]'
                      : 'hover:bg-paper-warm dark:hover:bg-night-surface'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-8 h-8 rounded-lg inline-flex items-center justify-center shrink-0 transition-colors ${
                        updateAvailable
                          ? 'bg-pear-pine-gradient text-white shadow-xs'
                          : 'bg-paper-sand dark:bg-night-elevated text-pine dark:text-silver'
                      }`}
                    >
                      <RefreshCw
                        className={`w-4 h-4 ${isUpdatingApp ? 'animate-spin' : ''}`}
                        strokeWidth={1.9}
                      />
                    </span>
                    <div className="min-w-0">
                      <p
                        className={`text-xs font-semibold truncate ${
                          updateAvailable
                            ? 'text-emerald-900 dark:text-emerald-200'
                            : 'text-ink dark:text-cream'
                        }`}
                      >
                        Оновлення
                      </p>
                      <p
                        className={`text-xs truncate ${
                          updateAvailable
                            ? 'text-emerald-700 dark:text-emerald-300 font-medium'
                            : 'text-ink-muted dark:text-parchment'
                        }`}
                      >
                        {isUpdatingApp
                          ? 'Оновлюємо застосунок...'
                          : updateAvailable
                            ? 'Доступна нова версія'
                            : 'До останньої версії'}
                      </p>
                    </div>
                  </div>
                </button>

                {guestUser && onLogout && (
                  <>
                    <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />
                    <div className="space-y-1">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={async () => {
                          setMenuOpen(false);
                          await onLogout('lock');
                        }}
                        className="w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors cursor-pointer text-left"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-8 h-8 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 inline-flex items-center justify-center shrink-0">
                            <LogOut className="w-4 h-4" strokeWidth={1.9} />
                          </span>
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-rose-600 dark:text-rose-400 truncate">
                              Вийти
                            </p>
                            <p className="text-xs text-ink-muted dark:text-parchment truncate">
                              Завершити поточну сесію
                            </p>
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={async () => {
                          setMenuOpen(false);
                          await onLogout('forget');
                        }}
                        title="Вийти та не запам’ятовувати акаунт на цьому пристрої"
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-surface transition-colors cursor-pointer text-left"
                      >
                        <UserX className="w-3.5 h-3.5 shrink-0 opacity-75" strokeWidth={1.85} />
                        <span>Забути пристрій</span>
                      </button>
                    </div>
                  </>
                )}
                <div className="h-px bg-paper-stone/75 dark:bg-night-soft mx-1" />
                <div className="px-2.5 pt-1 pb-0.5 flex items-center justify-between text-xs text-ink-muted dark:text-parchment select-none">
                  <span>Версія сайту</span>
                  <span className="font-mono font-medium tabular-nums">{SITE_VERSION}</span>
                </div>
              </m.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      <PWAInstallGuideModal
        open={installGuideOpen}
        onClose={() => setInstallGuideOpen(false)}
        isIOS={isIOS}
        isAndroid={isAndroid}
        isMacSafari={isMacSafari}
        isInIframe={isPWAInIframe}
      />

      {feedbackOpen && (
        <Suspense fallback={null}>
          <SiteFeedbackModal
            isOpen={feedbackOpen}
            onClose={() => setFeedbackOpen(false)}
            guestUser={guestUser}
            getGuestToken={getGuestToken}
            items={siteFeedbackItems}
            onItemsChange={onSiteFeedbackItemsChange}
            onRepliesMarkedRead={onFeedbackRepliesMarkedRead}
          />
        </Suspense>
      )}

      {!menuOpen && notifNotice && (
        <div className="absolute right-0 top-full mt-2 z-40 w-[min(90vw,24rem)] px-3.5 py-2.5 rounded-xl bg-emerald-100/95 dark:bg-night-card text-xs text-emerald-900 dark:text-cream shadow-md flex flex-wrap items-center justify-end gap-2 text-right">
          <span>{notifNotice.text}</span>
          {notifNotice.needsStandaloneTab && (
            <a
              href={standaloneNotifyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-pine-dark text-white dark:bg-cream dark:text-night font-semibold hover:opacity-90 transition-opacity whitespace-nowrap"
            >
              <span>Відкрити вкладку</span>
              <ExternalLink className="w-3 h-3" strokeWidth={2} />
            </a>
          )}
        </div>
      )}
    </div>
  );
}
