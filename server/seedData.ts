import {
  DEFAULT_HOME_MARQUEE,
  DEFAULT_HOME_REPEATERS,
  type ChatMetaState,
  type ChatReportRecord,
  type ContactMessageRecord,
  type GlobalChatMessage,
  type HomeMarqueeConfig,
  type HomeRepeatersConfig,
  type InterviewLinkItem,
  type OrderRecord,
  type PoemSubmissionStatus,
  type ProductType,
  type ProseAccessMode,
  type ProseChapter,
  type ProseStatus,
  type ProseSubmissionStatus,
  type ProseTag,
  type ReviewItem,
  type SiteAnalyticsData,
  type SocialLinkItem,
  type SongSubmissionStatus,
  type WeeklyPoemWinner,
  type WeeklyProseWinner,
} from '../src/types.ts';

export interface RawProseWork {
  id: string;
  title: string;
  genre: string;
  pages: number;
  publishedAt: string;
  slogan: string;
  excerpt: string;
  content: string;
  chapters?: ProseChapter[];
  tagIds?: string[];
  status?: ProseStatus;
  accessMode?: ProseAccessMode;
  requiresAuth?: boolean;
  isPaid?: boolean;
  priceUah?: number;
  pdfFileName?: string;
  pdfFileSize?: number;
  pdfStorageKey?: string;
  moodboardUrls?: string[];
  isCommunity?: boolean;
  authorUid?: string;
  authorName?: string;
  authorPhotoUrl?: string;
  submissionId?: string;
  updatedAt?: string;
}

export interface ProseSubmissionRecord {
  id: string;
  authorUid: string;
  guestUid?: string;
  authorName: string;
  authorPhotoUrl?: string;
  title: string;
  genre: string;
  slogan?: string;
  excerpt?: string;
  content: string;
  pages: number;
  totalWords?: number;
  moodboardUrls?: string[];
  status: ProseSubmissionStatus;
  workStatus?: ProseStatus;
  moderationNote?: string;
  publishedProseId?: string;
  userNotifiedAt?: string;
  readByAuthorUser?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RawPoem {
  id: string;
  title: string;
  cycle: string;
  year: number;
  excerpt: string;
  content: string;
  note?: string;
  fontSize?: 'sm' | 'base' | 'lg' | 'xl' | '2xl';
  textAlign?: 'left' | 'center' | 'right';
  lineSpacing?: 'tight' | 'normal' | 'relaxed' | 'loose';
  textColor?: string;
  backgroundColor?: string;
  imageUrl?: string;
  imagePalette?: {
    background: string;
    secondaryBackground?: string;
    text: string;
    isDark?: boolean;
  };
  soundcloudTrack?: {
    id: string;
    title: string;
    artist: string;
    soundcloudUrl: string;
    embedTargetUrl: string;
    artworkUrl?: string;
  };
  soundcloudTracks?: Array<{
    id: string;
    title: string;
    artist: string;
    soundcloudUrl: string;
    embedTargetUrl: string;
    artworkUrl?: string;
  }>;
  isCommunity?: boolean;
  authorUid?: string;
  authorName?: string;
  authorPhotoUrl?: string;
  submissionId?: string;
  workStatus?: ProseStatus;
  updatedAt?: string;
}

export interface PoemSubmissionRecord {
  id: string;
  authorUid: string;
  guestUid?: string;
  authorName: string;
  authorPhotoUrl?: string;
  title: string;
  cycle: string;
  year: number;
  content: string;
  note?: string;
  fontSize?: 'sm' | 'base' | 'lg' | 'xl' | '2xl';
  textAlign?: 'left' | 'center' | 'right';
  lineSpacing?: 'tight' | 'normal' | 'relaxed' | 'loose';
  textColor?: string;
  backgroundColor?: string;
  imageUrl?: string;
  imagePalette?: {
    background: string;
    secondaryBackground?: string;
    text: string;
    isDark?: boolean;
  };
  soundcloudTrack?: {
    id: string;
    title: string;
    artist: string;
    soundcloudUrl: string;
    embedTargetUrl: string;
    artworkUrl?: string;
  };
  soundcloudTracks?: Array<{
    id: string;
    title: string;
    artist: string;
    soundcloudUrl: string;
    embedTargetUrl: string;
    artworkUrl?: string;
  }>;
  status: PoemSubmissionStatus;
  workStatus?: ProseStatus;
  moderationNote?: string;
  publishedPoemId?: string;
  userNotifiedAt?: string;
  readByAuthorUser?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RawBlogPost {
  id: string;
  title: string;
  category: string;
  publishedAt: string;
  readingMinutes: number;
  coverImage?: string;
  excerpt: string;
  content: string;
  updatedAt?: string;
}

export interface RawStoreProduct {
  id: string;
  type: ProductType;
  title: string;
  subtitle: string;
  priceUah: number;
  discountPercent?: number;
  promoActive?: boolean;
  promoLabel?: string;
  coverImage: string;
  description: string;
  sampleExcerpt: string;
  formats?: string;
  pages?: number;
  year?: number;
  ebookFullText?: string;
  ebookFileName?: string;
  ebookMimeType?: string;
  ebookFileSize?: number;
  ebookStorageKey?: string;
  binding?: string;
  dimensions?: string;
  material?: string;
  progressLabel?: string;
  wordCount?: number;
  lastUpdated?: string;
  gdocGuestUrl?: string;
  updatedAt?: string;
}

export interface GuestAccountRecord {
  uid: string;
  displayName: string;
  email: string;
  emailVerified?: boolean;
  photoUrl?: string;
  customAvatar?: boolean;
  googlePhotoUrl?: string;
  uploadedAvatars?: string[];
  googleUid?: string;
  passwordHash?: string;
  salt?: string;
  pinHash?: string;
  pinSalt?: string;
  pinFailedAttempts?: number;
  pinFailedAttemptsByIp?: Record<string, { count: number; lockedUntil?: string }>;
  pinDailyFailedTimestamps?: number[];
  pinLockedUntil?: string;
  pinUpdatedAt?: string;
  likedPoemIds?: string[];
  donorChatText?: string;
  likedUpdatedAt?: string;
  likedSongIds?: string[];
  songLikesUpdatedAt?: string;
  seenSectionItems?: Partial<Record<'poetry' | 'prose' | 'blog' | 'store', string[]>>;
  purchasesCount?: number;
  totalTimeSeconds?: number;
  lastSeenAt?: string;
  createdAt: string;
  updatedAt?: string;
  blocked?: boolean;
  blockedAt?: string;
  blockedReason?: string;
}

export interface DonorRecord {
  id: string;
  guestUid?: string;
  displayName: string;
  photoUrl?: string;
  amountUah: number;
  note?: string;
  donatedAt: string;
  monobankTxId?: string;
  isAnonymous?: boolean;
}

export interface FeedbackRecord {
  id: string;
  guestUid?: string;
  firebaseUid?: string;
  clientId?: string;
  displayName: string;
  authorPhotoUrl?: string;
  contact?: string;
  message: string;
  createdAt: string;
  updatedAt?: string;
  readByAdmin?: boolean;
  adminReply?: string;
  adminReplyAt?: string;
  adminReplyAuthorName?: string;
  readByUser?: boolean;
}

export interface WeeklyVoteLogEntry {
  targetType: 'poem' | 'prose';
  targetId: string;
  voterKey: string;
  rating: number;
  weekKey: string;
  createdAt: string;
}

export interface MonobankJarWatermark {
  jarId: string;
  extJarId?: string;
  lastAmountKopecks: number;
  reconciledAt?: string;
  updatedAt: string;
}

export interface RawSong {
  id: string;
  title: string;
  artist: string;
  soundcloudUrl: string;
  embedTargetUrl: string;
  artworkUrl?: string;
  addedAt: string;
  updatedAt?: string;
}

export interface RawSongCollection {
  id: string;
  title?: string;
  text: string;
  photos: string[];
  tracks: RawSong[];
  createdAt: string;
  updatedAt?: string;
}

export interface SongSubmissionRecord {
  id: string;
  authorUid: string;
  guestUid?: string;
  authorName: string;
  authorPhotoUrl?: string;
  title: string;
  artist: string;
  soundcloudUrl: string;
  embedTargetUrl: string;
  artworkUrl?: string;
  note?: string;
  status: SongSubmissionStatus;
  moderationNote?: string;
  publishedSongId?: string;
  userNotifiedAt?: string;
  readByAuthorUser?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PendingFirestoreSyncState {
  slices?: string[];
  donationIds?: string[];
  deletedDonationIds?: string[];
  songSubmissionIds?: string[];
  deletedSongSubmissionIds?: string[];
  poemSubmissionIds?: string[];
  deletedPoemSubmissionIds?: string[];
  proseSubmissionIds?: string[];
  deletedProseSubmissionIds?: string[];
  feedbackIds?: string[];
  deletedFeedbackIds?: string[];
  monobankDirty?: boolean;
  orderCodes?: string[];
  updatedAt?: string;
}

export interface SiteDatabase {
  activityResetAt?: string;
  chatClearedAt?: string;
  siteConfigUpdatedAt?: string;
  heroLeadText: string;
  authorAboutText: string;
  authorPhotoUrl: string;
  authorPhotos: string[];
  socialLinks: SocialLinkItem[];
  monobankJarUrl: string;
  monobankJarWatermark?: MonobankJarWatermark;
  processedMonobankTxIds?: string[];
  monobankPersonalJarMap?: Record<string, string>;
  monobankModalTitle: string;
  monobankModalSubtitle: string;
  monobankCardLabel: string;
  monobankModalText: string;
  monobankEmptyText: string;
  contactEmail: string;
  interviews: InterviewLinkItem[];
  homeActionAboutTitle: string;
  homeActionContactTitle: string;
  homeActionMonobankTitle: string;
  homeActionInterviewsTitle: string;
  homeRepeaters: HomeRepeatersConfig;
  homeMarquee: HomeMarqueeConfig;
  contactMessages: ContactMessageRecord[];
  poems: RawPoem[];
  poemSubmissions: PoemSubmissionRecord[];
  deletedPoemSubmissionIds?: string[];
  prose: RawProseWork[];
  proseSubmissions: ProseSubmissionRecord[];
  deletedProseSubmissionIds?: string[];
  proseTags: ProseTag[];
  proseAuthDiscountPercent: number;
  proseTelegramDiscountPercent: number;
  telegramChannelId?: string;
  storeAuthDiscountPercent: number;
  showVisitorCounter: boolean;
  blog: RawBlogPost[];
  products: RawStoreProduct[];
  orders: OrderRecord[];
  poemVotes: Record<string, Record<string, number>>;
  proseVotes: Record<string, Record<string, number>>;
  productVotes: Record<string, Record<string, number>>;
  weeklyVoteLog: WeeklyVoteLogEntry[];
  weeklyPoems: WeeklyPoemWinner[];
  weeklyProse: WeeklyProseWinner[];
  dismissedWeeklyPoemKeys?: string[];
  dismissedWeeklyProseKeys?: string[];
  reviews: ReviewItem[];
  recentRatings?: ReviewItem[];
  deletedReviewIds?: string[];
  poemViews: Record<string, number>;
  proseViews: Record<string, number>;
  blogViews: Record<string, number>;
  visitorIpHashes: string[];
  guestAccounts: GuestAccountRecord[];
  deletedAccountHashes?: string[];
  donations: DonorRecord[];
  deletedDonationIds?: string[];
  feedback: FeedbackRecord[];
  deletedFeedbackIds?: string[];
  chatMessages: GlobalChatMessage[];
  deletedChatMessageIds?: string[];
  chatMeta?: ChatMetaState;
  chatReports?: ChatReportRecord[];
  adminNotificationState?: {
    readIds: string[];
    readAllBefore?: string;
    deletedIds?: string[];
    deletedAllBefore?: string;
  };
  userReadNotificationIds?: Record<string, string[]>;
  userDeletedNotificationIds?: Record<string, string[]>;
  songs: RawSong[];
  deletedSongIds?: string[];
  songLikes: Record<string, string[]>;
  songCollections: RawSongCollection[];
  deletedSongCollectionIds?: string[];
  songSubmissions: SongSubmissionRecord[];
  deletedSongSubmissionIds?: string[];
  pendingFirestoreSync?: PendingFirestoreSyncState;
  analytics: SiteAnalyticsData;
}

export const DEFAULT_HERO_LEAD_TEXT = '';

export const DEFAULT_AUTHOR_PHOTO_URL =
  '/src/assets/images/author_portrait_desk_1795025673568.webp';

export const DEFAULT_AUTHOR_ABOUT_TEXT = '';

export const DEFAULT_SOCIAL_LINKS: SocialLinkItem[] = [
  { platform: 'telegram', label: 'Telegram', url: 'https://t.me/andriidankiv', enabled: true },
  { platform: 'instagram', label: 'Instagram', url: '', enabled: false },
  { platform: 'facebook', label: 'Facebook', url: '', enabled: false },
  { platform: 'youtube', label: 'YouTube', url: '', enabled: false },
  { platform: 'threads', label: 'Threads', url: '', enabled: false },
  { platform: 'x', label: 'X (Twitter)', url: '', enabled: false },
  { platform: 'tiktok', label: 'TikTok', url: '', enabled: false },
];

export const DEFAULT_MONOBANK_JAR_URL = '';

export const DEFAULT_MONOBANK_MODAL_TITLE = 'Підтримати через Монобанк';
export const DEFAULT_MONOBANK_MODAL_SUBTITLE = '';
export const DEFAULT_MONOBANK_CARD_LABEL = 'Банка Монобанку';
export const DEFAULT_MONOBANK_MODAL_TEXT =
  'Якщо вірші чи проза відгукнулися вам, можна підтримати мене довільним донатом через Монобанк. Мені буде приємно.';
export const DEFAULT_MONOBANK_EMPTY_TEXT = '';

export const DEFAULT_CONTACT_EMAIL =
  process.env.ADMIN_CONTACT_EMAIL ||
  process.env.ADMIN_EMAIL ||
  process.env.ADMIN_EMAILS?.split(',')[0]?.trim() ||
  'contact@example.com';

export const DEFAULT_HOME_ACTION_ABOUT = 'Про мене';
export const DEFAULT_HOME_ACTION_CONTACT = 'Зв’язок';
export const DEFAULT_HOME_ACTION_MONOBANK = 'Підтримати';
export const DEFAULT_HOME_ACTION_INTERVIEWS = 'Розмови';

export const DEFAULT_INTERVIEWS: InterviewLinkItem[] = [];

export const INITIAL_DATABASE: SiteDatabase = {
  heroLeadText: DEFAULT_HERO_LEAD_TEXT,
  authorAboutText: DEFAULT_AUTHOR_ABOUT_TEXT,
  authorPhotoUrl: DEFAULT_AUTHOR_PHOTO_URL,
  authorPhotos: [DEFAULT_AUTHOR_PHOTO_URL],
  socialLinks: DEFAULT_SOCIAL_LINKS,
  monobankJarUrl: DEFAULT_MONOBANK_JAR_URL,
  monobankModalTitle: DEFAULT_MONOBANK_MODAL_TITLE,
  monobankModalSubtitle: DEFAULT_MONOBANK_MODAL_SUBTITLE,
  monobankCardLabel: DEFAULT_MONOBANK_CARD_LABEL,
  monobankModalText: DEFAULT_MONOBANK_MODAL_TEXT,
  monobankEmptyText: DEFAULT_MONOBANK_EMPTY_TEXT,
  contactEmail: DEFAULT_CONTACT_EMAIL,
  interviews: DEFAULT_INTERVIEWS,
  homeActionAboutTitle: DEFAULT_HOME_ACTION_ABOUT,
  homeActionContactTitle: DEFAULT_HOME_ACTION_CONTACT,
  homeActionMonobankTitle: DEFAULT_HOME_ACTION_MONOBANK,
  homeActionInterviewsTitle: DEFAULT_HOME_ACTION_INTERVIEWS,
  homeRepeaters: { ...DEFAULT_HOME_REPEATERS },
  homeMarquee: { ...DEFAULT_HOME_MARQUEE },
  contactMessages: [],
  poems: [],
  poemSubmissions: [],
  prose: [],
  proseSubmissions: [],
  proseTags: [],
  proseAuthDiscountPercent: 15,
  proseTelegramDiscountPercent: 50,
  telegramChannelId: '',
  storeAuthDiscountPercent: 0,
  showVisitorCounter: false,
  blog: [],
  products: [],
  orders: [],
  poemVotes: {},
  proseVotes: {},
  productVotes: {},
  weeklyVoteLog: [],
  weeklyPoems: [],
  weeklyProse: [],
  dismissedWeeklyPoemKeys: [],
  dismissedWeeklyProseKeys: [],
  reviews: [],
  recentRatings: [],
  deletedReviewIds: [],
  poemViews: {},
  proseViews: {},
  blogViews: {},
  visitorIpHashes: [],
  guestAccounts: [],
  deletedAccountHashes: [],
  donations: [],
  deletedDonationIds: [],
  feedback: [],
  chatMessages: [],
  deletedChatMessageIds: [],
  chatMeta: {
    pinnedMessage: null,
    slowModeSeconds: 0,
    mutedUsers: {},
  },
  chatReports: [],
  adminNotificationState: { readIds: [], deletedIds: [] },
  userReadNotificationIds: {},
  userDeletedNotificationIds: {},
  songs: [],
  deletedSongIds: [],
  songLikes: {},
  songCollections: [],
  deletedSongCollectionIds: [],
  songSubmissions: [],
  deletedSongSubmissionIds: [],
  analytics: {
    totalSessions: 0,
    seenSessionIds: [],
    totalClicks: 0,
    totalTrackedSeconds: 0,
    clicksByTarget: {},
    dwellByTarget: {},
    exitsByMoment: {},
    recentEvents: [],
    visitRecords: [],
  },
};
