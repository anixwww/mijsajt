import { lazy, memo } from 'react';
import type {
  HomeMarqueeConfig,
  HomePayload,
  HomeRepeatersConfig,
  InterviewLinkItem,
  SocialLinkItem,
} from '../types.ts';
import { FALLBACK_SOCIAL_LINKS } from './SocialIcons.tsx';

export const FALLBACK_AUTHOR_PHOTO_URL = '/src/assets/images/author_portrait_desk_1795025673568.webp';
export const FALLBACK_AUTHOR_ABOUT_TEXT = '';

export const loadPoetrySection = () => import('./PoetrySection.tsx');
export const loadProseSection = () => import('./ProseSection.tsx');
export const loadBlogSection = () => import('./BlogSection.tsx');
export const loadStoreSection = () => import('./StoreSection.tsx');
export const loadSongsSection = () => import('./SongsWindow.tsx');

export const AuthorStudioModal = lazy(() =>
  import('./AuthorStudioModal.tsx').then((mod) => ({ default: mod.AuthorStudioModal }))
);
export const BlogSection = lazy(() =>
  loadBlogSection().then((mod) => ({ default: mod.BlogSection }))
);
export const CartLibraryDrawer = lazy(() =>
  import('./CartLibraryDrawer.tsx').then((mod) => ({ default: mod.CartLibraryDrawer }))
);
export const GuestAuthModal = lazy(() =>
  import('./GuestAuthModal.tsx').then((mod) => ({ default: mod.GuestAuthModal }))
);
export const PoetrySection = lazy(() =>
  loadPoetrySection().then((mod) => ({ default: mod.PoetrySection }))
);
export const ProseSection = lazy(() =>
  loadProseSection().then((mod) => ({ default: mod.ProseSection }))
);
export const SongsSection = lazy(() =>
  loadSongsSection().then((mod) => ({ default: mod.SongsWindow }))
);
export const StoreSection = lazy(() =>
  loadStoreSection().then((mod) => ({ default: mod.StoreSection }))
);
export const TelegramVerifyModal = lazy(() =>
  import('./TelegramVerifyModal.tsx').then((mod) => ({ default: mod.TelegramVerifyModal }))
);
export const loadGlobalChatModal = () => import('./GlobalChatModal.tsx');
export const GlobalChatModal = lazy(() =>
  loadGlobalChatModal().then((mod) => ({ default: mod.GlobalChatModal }))
);
export const UserLeaderboardModal = lazy(() =>
  import('./UserLeaderboardModal.tsx').then((mod) => ({ default: mod.UserLeaderboardModal }))
);
export const UserPublishedWorksModal = lazy(() =>
  import('./UserPublishedWorksModal.tsx').then((mod) => ({ default: mod.UserPublishedWorksModal }))
);

export interface AuthorStudioModalConnectedProps {
  isOpen: boolean;
  isAdmin: boolean;
  getAdminToken: (forceRefresh?: boolean) => Promise<string | null>;
  onClose: () => void;
  onCatalogUpdated: () => Promise<void>;
  homeViewData: HomePayload | null;
  uniqueVisitors: number;
  onHeroLeadUpdated: (nextText: string) => void;
  onAuthorAboutUpdated: (nextAbout: string) => void;
  onAuthorPhotoUpdated: (nextPhotoUrl: string) => void;
  onAuthorPhotosUpdated: (nextPhotos: string[]) => void;
  onSocialLinksUpdated: (nextLinks: SocialLinkItem[]) => void;
  onMonobankJarUpdated: (nextUrl: string) => void;
  onMonobankModalTextsUpdated: (next: {
    monobankModalTitle: string;
    monobankModalSubtitle: string;
    monobankCardLabel: string;
    monobankModalText: string;
    monobankEmptyText: string;
  }) => void;
  onContactEmailUpdated: (nextEmail: string) => void;
  onInterviewsUpdated: (nextInterviews: InterviewLinkItem[]) => void;
  onHomeActionAboutUpdated: (title: string) => void;
  onHomeActionContactUpdated: (title: string) => void;
  onHomeActionMonobankUpdated: (title: string) => void;
  onHomeActionInterviewsUpdated: (title: string) => void;
  onHomeRepeatersUpdated: (nextRepeaters: HomeRepeatersConfig) => void;
  onHomeMarqueeUpdated?: (nextMarquee: HomeMarqueeConfig) => void;
  onShowVisitorCounterUpdated?: (show: boolean) => void;
}

export const AuthorStudioModalConnected = memo(function AuthorStudioModalConnected({
  isOpen,
  isAdmin,
  getAdminToken,
  onClose,
  onCatalogUpdated,
  homeViewData,
  uniqueVisitors,
  onHeroLeadUpdated,
  onAuthorAboutUpdated,
  onAuthorPhotoUpdated,
  onAuthorPhotosUpdated,
  onSocialLinksUpdated,
  onMonobankJarUpdated,
  onMonobankModalTextsUpdated,
  onContactEmailUpdated,
  onInterviewsUpdated,
  onHomeActionAboutUpdated,
  onHomeActionContactUpdated,
  onHomeActionMonobankUpdated,
  onHomeActionInterviewsUpdated,
  onHomeRepeatersUpdated,
  onHomeMarqueeUpdated,
  onShowVisitorCounterUpdated,
}: AuthorStudioModalConnectedProps) {
  return (
    <AuthorStudioModal
      isOpen={isOpen}
      isAdmin={isAdmin}
      getAdminToken={getAdminToken}
      onClose={onClose}
      onCatalogUpdated={onCatalogUpdated}
      heroLeadText={homeViewData?.heroLeadText || ''}
      onHeroLeadUpdated={onHeroLeadUpdated}
      authorAboutText={homeViewData?.authorAboutText ?? FALLBACK_AUTHOR_ABOUT_TEXT}
      onAuthorAboutUpdated={onAuthorAboutUpdated}
      authorPhotoUrl={homeViewData?.authorPhotoUrl ?? FALLBACK_AUTHOR_PHOTO_URL}
      authorPhotos={
        homeViewData?.authorPhotos && homeViewData.authorPhotos.length > 0
          ? homeViewData.authorPhotos
          : [homeViewData?.authorPhotoUrl ?? FALLBACK_AUTHOR_PHOTO_URL]
      }
      onAuthorPhotoUpdated={onAuthorPhotoUpdated}
      onAuthorPhotosUpdated={onAuthorPhotosUpdated}
      socialLinks={homeViewData?.socialLinks ?? FALLBACK_SOCIAL_LINKS}
      onSocialLinksUpdated={onSocialLinksUpdated}
      monobankJarUrl={homeViewData?.monobankJarUrl ?? ''}
      onMonobankJarUpdated={onMonobankJarUpdated}
      monobankModalTitle={homeViewData?.monobankModalTitle ?? 'Підтримати через Монобанк'}
      monobankModalSubtitle={homeViewData?.monobankModalSubtitle ?? ''}
      monobankCardLabel={homeViewData?.monobankCardLabel ?? 'Банка Монобанку'}
      monobankModalText={homeViewData?.monobankModalText ?? ''}
      monobankEmptyText={homeViewData?.monobankEmptyText ?? ''}
      onMonobankModalTextsUpdated={onMonobankModalTextsUpdated}
      contactEmail={homeViewData?.contactEmail ?? ''}
      onContactEmailUpdated={onContactEmailUpdated}
      interviews={homeViewData?.interviews ?? []}
      onInterviewsUpdated={onInterviewsUpdated}
      homeActionAboutTitle={homeViewData?.homeActionAboutTitle ?? 'Про мене'}
      onHomeActionAboutUpdated={onHomeActionAboutUpdated}
      homeActionContactTitle={homeViewData?.homeActionContactTitle ?? 'Зв’язок'}
      onHomeActionContactUpdated={onHomeActionContactUpdated}
      homeActionMonobankTitle={homeViewData?.homeActionMonobankTitle ?? 'Підтримати через Монобанк'}
      onHomeActionMonobankUpdated={onHomeActionMonobankUpdated}
      homeActionInterviewsTitle={homeViewData?.homeActionInterviewsTitle ?? 'Розмови'}
      onHomeActionInterviewsUpdated={onHomeActionInterviewsUpdated}
      homeRepeaters={homeViewData?.homeRepeaters}
      onHomeRepeatersUpdated={onHomeRepeatersUpdated}
      homeMarquee={homeViewData?.homeMarquee}
      onHomeMarqueeUpdated={onHomeMarqueeUpdated}
      showVisitorCounter={homeViewData?.showVisitorCounter ?? false}
      onShowVisitorCounterUpdated={onShowVisitorCounterUpdated}
      uniqueVisitors={uniqueVisitors}
    />
  );
});
