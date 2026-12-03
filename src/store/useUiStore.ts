import { create } from 'zustand';
import type {
  AdminNotificationItem,
  AdminNotificationsResponse,
  SectionId,
  UserNotificationIndicator,
  UserNotificationItem,
  UserNotificationsResponse,
} from '../types.ts';
import {
  EMPTY_NEW_SECTION_COUNTS,
  type NewSectionCounts,
} from '../utils/newItemsTracker.ts';

export interface AuthorStudioTarget {
  section: 'orders' | 'works' | 'feedback';
  worksSubTab?: 'list' | 'compose' | 'settings' | 'submissions';
  submissionKind?: 'poems' | 'prose';
}

export interface NewWorkNotificationState {
  section: 'poetry' | 'prose' | 'blog' | 'store';
  itemId: string;
  kindLabel: string;
  title: string;
}

export interface AdminDonationNotification {
  id?: string;
  donorName: string;
  amountUah: number;
  message?: string;
  donatedAt?: string;
}

export interface GhostMessageState {
  authorName: string;
  text: string;
  id: string;
}

export interface PoetrySpaceState {
  accentColor?: string;
  swipeKey?: string;
  swipeDirection: number;
}

export interface PoetryBackdropStyle {
  backgroundColor?: string;
  backgroundImage?: string;
}

const SNOWFALL_STORAGE_KEY = 'dankiv_snowfall_enabled';
const SNOWFALL_EVENT = 'dankiv:snowfall-changed';
const HOME_COMMUNITY_HUB_STORAGE_KEY = 'dankiv_home_community_hub_enabled';
const HERO_CHAT_MINIMIZED_STORAGE_KEY = 'dankiv_hero_chat_minimized';
const HOME_SONGS_MINIMIZED_STORAGE_KEY = 'dankiv_home_songs_minimized';
const HERO_MARQUEE_VISIBLE_STORAGE_KEY = 'dankiv_hero_marquee_visible';

function readInitialBooleanFlag(key: string, defaultValue: boolean): boolean {
  if (typeof window === 'undefined') return defaultValue;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return defaultValue;
    return raw === 'true';
  } catch {
    return defaultValue;
  }
}

function readInitialSnowfallEnabled(): boolean {
  return readInitialBooleanFlag(SNOWFALL_STORAGE_KEY, true);
}

function readInitialHomeCommunityHubEnabled(): boolean {
  return true;
}

interface UiState {
  activeSection: SectionId;
  deepLinkItemId: string | null;
  drawerOpen: boolean;
  drawerTab: 'cart' | 'library';
  authorStudioOpen: boolean;
  authorStudioTarget: AuthorStudioTarget | null;
  authModalOpen: boolean;
  authModalInitialTab: 'purchased' | 'works' | 'likes' | null;
  feedbackModalOpen: boolean;
  telegramModalOpen: boolean;
  leaderboardOpen: boolean;
  chatOpen: boolean;
  chatFullscreen: boolean;
  poetryBackdropStyle: PoetryBackdropStyle | null;
  proseHomeBackdrop: boolean;
  poetryImmersionMode: boolean;
  poetrySpaceState: PoetrySpaceState;
  snowfallEnabled: boolean;
  homeCommunityHubEnabled: boolean;
  heroChatMinimized: boolean;
  homeSongsMinimized: boolean;
  heroChatUnreadPing: boolean;
  heroMarqueeVisible: boolean;
  newWorkNotification: NewWorkNotificationState | null;
  adminDonationNotification: AdminDonationNotification | null;
  unreadDonationsCount: number;
  latestGhostMessage: GhostMessageState | null;
  newSectionCounts: NewSectionCounts;
  adminNotifications: AdminNotificationItem[];
  adminUnreadNotificationsCount: number;
  adminUnreadIndicators: { yellow: boolean; red: boolean; white: boolean };
  userNotifications: UserNotificationItem[];
  userUnreadNotificationsCount: number;
  userUnreadIndicators: {
    submission: boolean;
    feedback: boolean;
    colors: UserNotificationIndicator[];
  };
  setActiveSection: (section: SectionId) => void;
  setDeepLinkItemId: (itemId: string | null) => void;
  setDrawerOpen: (open: boolean) => void;
  setDrawerTab: (tab: 'cart' | 'library') => void;
  openDrawer: (tab?: 'cart' | 'library') => void;
  setAuthorStudioOpen: (open: boolean) => void;
  setAuthorStudioTarget: (target: AuthorStudioTarget | null) => void;
  setAuthModalOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  setAuthModalInitialTab: (tab: 'purchased' | 'works' | 'likes' | null) => void;
  setFeedbackModalOpen: (open: boolean) => void;
  setTelegramModalOpen: (open: boolean) => void;
  setLeaderboardOpen: (open: boolean) => void;
  setChatOpen: (open: boolean) => void;
  setChatFullscreen: (fullscreen: boolean | ((prev: boolean) => boolean)) => void;
  setPoetryBackdropStyle: (style: PoetryBackdropStyle | null) => void;
  setProseHomeBackdrop: (active: boolean) => void;
  setPoetryImmersionMode: (active: boolean | ((prev: boolean) => boolean)) => void;
  setPoetrySpaceState: (state: PoetrySpaceState) => void;
  setSnowfallEnabled: (enabled: boolean | ((prev: boolean) => boolean)) => void;
  setHomeCommunityHubEnabled: (enabled: boolean | ((prev: boolean) => boolean)) => void;
  setHeroChatMinimized: (minimized: boolean | ((prev: boolean) => boolean)) => void;
  toggleHeroChatMinimized: () => void;
  setHomeSongsMinimized: (minimized: boolean | ((prev: boolean) => boolean)) => void;
  toggleHomeSongsMinimized: () => void;
  setHeroChatUnreadPing: (hasPing: boolean) => void;
  setHeroMarqueeVisible: (visible: boolean | ((prev: boolean) => boolean)) => void;
  setNewWorkNotification: (notif: NewWorkNotificationState | null) => void;
  setAdminDonationNotification: (notif: AdminDonationNotification | null) => void;
  setUnreadDonationsCount: (count: number) => void;
  markDonationsSeen: (latestId?: string) => void;
  setLatestGhostMessage: (msg: GhostMessageState | null) => void;
  setNewSectionCounts: (counts: NewSectionCounts) => void;
  setAdminNotificationsState: (payload: AdminNotificationsResponse) => void;
  removeAdminNotifications: (ids?: string[], deleteAll?: boolean) => void;
  clearAdminNotificationsState: () => void;
  setUserNotificationsState: (payload: UserNotificationsResponse) => void;
  removeUserNotifications: (ids?: string[], deleteAll?: boolean) => void;
  clearUserNotificationsState: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  activeSection: 'home',
  deepLinkItemId: null,
  drawerOpen: false,
  drawerTab: 'cart',
  authorStudioOpen: false,
  authorStudioTarget: null,
  authModalOpen: false,
  authModalInitialTab: null,
  feedbackModalOpen: false,
  telegramModalOpen: false,
  leaderboardOpen: false,
  chatOpen: false,
  chatFullscreen: false,
  poetryBackdropStyle: null,
  proseHomeBackdrop: false,
  poetryImmersionMode: false,
  poetrySpaceState: { swipeDirection: 1 },
  snowfallEnabled: readInitialSnowfallEnabled(),
  homeCommunityHubEnabled: readInitialHomeCommunityHubEnabled(),
  heroChatMinimized: readInitialBooleanFlag(HERO_CHAT_MINIMIZED_STORAGE_KEY, false),
  homeSongsMinimized: readInitialBooleanFlag(HOME_SONGS_MINIMIZED_STORAGE_KEY, false),
  heroChatUnreadPing: false,
  heroMarqueeVisible: readInitialBooleanFlag(HERO_MARQUEE_VISIBLE_STORAGE_KEY, true),
  newWorkNotification: null,
  adminDonationNotification: null,
  unreadDonationsCount: 0,
  latestGhostMessage: null,
  newSectionCounts: EMPTY_NEW_SECTION_COUNTS,
  adminNotifications: [],
  adminUnreadNotificationsCount: 0,
  adminUnreadIndicators: { yellow: false, red: false, white: false },
  userNotifications: [],
  userUnreadNotificationsCount: 0,
  userUnreadIndicators: { submission: false, feedback: false, colors: [] },

  setActiveSection: (activeSection) => set({ activeSection }),
  setDeepLinkItemId: (deepLinkItemId) => set({ deepLinkItemId }),
  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
  setDrawerTab: (drawerTab) => set({ drawerTab }),
  openDrawer: (tab) =>
    set((state) => ({
      drawerTab: tab ?? state.drawerTab,
      drawerOpen: true,
    })),
  setAuthorStudioOpen: (authorStudioOpen) => set({ authorStudioOpen }),
  setAuthorStudioTarget: (authorStudioTarget) => set({ authorStudioTarget }),
  setAuthModalOpen: (open) =>
    set((state) => ({
      authModalOpen: typeof open === 'function' ? open(state.authModalOpen) : open,
    })),
  setAuthModalInitialTab: (authModalInitialTab) => set({ authModalInitialTab }),
  setFeedbackModalOpen: (feedbackModalOpen) => set({ feedbackModalOpen }),
  setTelegramModalOpen: (telegramModalOpen) => set({ telegramModalOpen }),
  setLeaderboardOpen: (leaderboardOpen) => set({ leaderboardOpen }),
  setChatOpen: (chatOpen) =>
    set((state) => ({
      chatOpen,
      chatFullscreen: chatOpen ? state.chatFullscreen : false,
    })),
  setChatFullscreen: (fullscreen) =>
    set((state) => ({
      chatFullscreen:
        typeof fullscreen === 'function' ? fullscreen(state.chatFullscreen) : fullscreen,
    })),
  setPoetryBackdropStyle: (poetryBackdropStyle) => set({ poetryBackdropStyle }),
  setProseHomeBackdrop: (proseHomeBackdrop) => set({ proseHomeBackdrop }),
  setPoetryImmersionMode: (active) =>
    set((state) => ({
      poetryImmersionMode:
        typeof active === 'function' ? active(state.poetryImmersionMode) : active,
    })),
  setPoetrySpaceState: (poetrySpaceState) => set({ poetrySpaceState }),
  setSnowfallEnabled: (enabled) =>
    set((state) => {
      const next = typeof enabled === 'function' ? enabled(state.snowfallEnabled) : enabled;
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(SNOWFALL_STORAGE_KEY, next ? 'true' : 'false');
        } catch {
          // Ignore storage error
        }
        window.dispatchEvent(new CustomEvent(SNOWFALL_EVENT, { detail: { enabled: next } }));
      }
      return { snowfallEnabled: next };
    }),
  setHomeCommunityHubEnabled: (enabled) =>
    set((state) => {
      const next =
        typeof enabled === 'function' ? enabled(state.homeCommunityHubEnabled) : enabled;
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(HOME_COMMUNITY_HUB_STORAGE_KEY, next ? 'true' : 'false');
        } catch {
          // Ignore storage error
        }
      }
      return { homeCommunityHubEnabled: next };
    }),
  setHeroChatMinimized: (minimized) =>
    set((state) => {
      const next = typeof minimized === 'function' ? minimized(state.heroChatMinimized) : minimized;
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(HERO_CHAT_MINIMIZED_STORAGE_KEY, next ? 'true' : 'false');
        } catch {
          // Ignore storage error
        }
      }
      return {
        heroChatMinimized: next,
        ...(next ? {} : { heroChatUnreadPing: false }),
      };
    }),
  toggleHeroChatMinimized: () =>
    set((state) => {
      const next = !state.heroChatMinimized;
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(HERO_CHAT_MINIMIZED_STORAGE_KEY, next ? 'true' : 'false');
        } catch {
          // Ignore storage error
        }
      }
      return {
        heroChatMinimized: next,
        ...(next ? {} : { heroChatUnreadPing: false }),
      };
    }),
  setHomeSongsMinimized: (minimized) =>
    set((state) => {
      const next =
        typeof minimized === 'function' ? minimized(state.homeSongsMinimized) : minimized;
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(HOME_SONGS_MINIMIZED_STORAGE_KEY, next ? 'true' : 'false');
        } catch {
          // Ignore storage error
        }
      }
      return { homeSongsMinimized: next };
    }),
  toggleHomeSongsMinimized: () =>
    set((state) => {
      const next = !state.homeSongsMinimized;
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(HOME_SONGS_MINIMIZED_STORAGE_KEY, next ? 'true' : 'false');
        } catch {
          // Ignore storage error
        }
      }
      return { homeSongsMinimized: next };
    }),
  setHeroChatUnreadPing: (heroChatUnreadPing) => set({ heroChatUnreadPing }),
  setHeroMarqueeVisible: (visible) =>
    set((state) => {
      const next = typeof visible === 'function' ? visible(state.heroMarqueeVisible) : visible;
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(HERO_MARQUEE_VISIBLE_STORAGE_KEY, next ? 'true' : 'false');
        } catch {
          // Ignore storage error
        }
      }
      return { heroMarqueeVisible: next };
    }),
  setNewWorkNotification: (newWorkNotification) => set({ newWorkNotification }),
  setAdminDonationNotification: (adminDonationNotification) => set({ adminDonationNotification }),
  setUnreadDonationsCount: (unreadDonationsCount) => set({ unreadDonationsCount }),
  markDonationsSeen: (latestId) => {
    if (latestId) {
      try {
        localStorage.setItem('dankiv_last_seen_donation_id', latestId);
      } catch {}
    }
    set({ unreadDonationsCount: 0, adminDonationNotification: null });
  },
  setLatestGhostMessage: (latestGhostMessage) => set({ latestGhostMessage }),
  setNewSectionCounts: (newSectionCounts) => set({ newSectionCounts }),
  setAdminNotificationsState: (payload) =>
    set({
      adminNotifications: payload.notifications,
      adminUnreadNotificationsCount: payload.unreadCount,
      adminUnreadIndicators: payload.unreadIndicators,
    }),
  removeAdminNotifications: (ids, deleteAll = false) =>
    set((state) => {
      const idSet = new Set(ids || []);
      const nextList = deleteAll
        ? []
        : state.adminNotifications.filter((item) => !idSet.has(item.id));
      const nextUnread = nextList.filter((item) => item.unread);
      return {
        adminNotifications: nextList,
        adminUnreadNotificationsCount: nextUnread.length,
        adminUnreadIndicators: {
          yellow: nextUnread.some((item) => item.indicatorColor === 'yellow'),
          red: nextUnread.some((item) => item.indicatorColor === 'red'),
          white: nextUnread.some((item) => item.indicatorColor === 'white'),
        },
      };
    }),
  clearAdminNotificationsState: () =>
    set({
      adminNotifications: [],
      adminUnreadNotificationsCount: 0,
      adminUnreadIndicators: { yellow: false, red: false, white: false },
    }),
  setUserNotificationsState: (payload) =>
    set({
      userNotifications: payload.notifications,
      userUnreadNotificationsCount: payload.unreadCount,
      userUnreadIndicators: payload.unreadIndicators,
    }),
  removeUserNotifications: (ids, deleteAll = false) =>
    set((state) => {
      const idSet = new Set(ids || []);
      const nextList = deleteAll
        ? []
        : state.userNotifications.filter((item) => !idSet.has(item.id));
      const nextUnread = nextList.filter((item) => item.unread);
      return {
        userNotifications: nextList,
        userUnreadNotificationsCount: nextUnread.length,
        userUnreadIndicators: {
          submission: nextUnread.some(
            (item) => item.kind === 'poem_reply' || item.kind === 'prose_reply'
          ),
          feedback: nextUnread.some((item) => item.kind === 'feedback_reply'),
          colors: Array.from(new Set(nextUnread.map((item) => item.indicatorColor))),
        },
      };
    }),
  clearUserNotificationsState: () =>
    set({
      userNotifications: [],
      userUnreadNotificationsCount: 0,
      userUnreadIndicators: { submission: false, feedback: false, colors: [] },
    }),
}));
