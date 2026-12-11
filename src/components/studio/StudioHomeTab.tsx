import {
  ArrowLeft,
  ArrowRight,
  Heart,
  Image as ImageIcon,
  LayoutGrid,
  Mail,
  Mic,
  MoreHorizontal,
  Pencil,
  Plus,
  Save,
  Share2,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  DEFAULT_HOME_REPEATERS,
  normalizeHomeRepeatersConfig,
  type BlogRepeaterMode,
  type ContactMessageRecord,
  type HomeRepeatersConfig,
  type InterviewLinkItem,
  type PoemRepeaterMode,
  type ProseRepeaterMode,
  type SocialLinkItem,
  type StoreRepeaterMode,
} from '../../types.ts';
import { readImageAsOptimizedDataUrl } from '../../utils/imageUpload.ts';
import { EditorialImage } from '../EditorialImage.tsx';
import { SOCIAL_PLATFORM_META, SocialPlatformIcon } from '../SocialIcons.tsx';
import { StudioAccordionSection } from './StudioAccordion.tsx';
import { STUDIO_INPUT_CLASS, STUDIO_LABEL_CLASS, type GetAuthHeadersFn } from './studioShared.ts';

type HomeSubTab = 'texts' | 'repeaters' | 'profile' | 'contacts' | 'interviews' | 'messages';
type HomeAccordionSection = HomeSubTab | 'socials';

interface StudioHomeTabProps {
  heroLeadText: string;
  authorAboutText: string;
  authorPhotoUrl: string;
  authorPhotos: string[];
  socialLinks: SocialLinkItem[];
  monobankJarUrl: string;
  monobankModalTitle: string;
  monobankModalSubtitle: string;
  monobankCardLabel: string;
  monobankModalText: string;
  monobankEmptyText: string;
  contactEmail: string;
  interviews: InterviewLinkItem[];
  contactMessages: ContactMessageRecord[];
  setContactMessages: (items: ContactMessageRecord[]) => void;
  homeActionAboutTitle: string;
  homeActionContactTitle: string;
  homeActionMonobankTitle: string;
  homeActionInterviewsTitle: string;
  homeRepeaters?: HomeRepeatersConfig;
  showVisitorCounter?: boolean;
  onShowVisitorCounterUpdated?: (show: boolean) => void;
  onHeroLeadUpdated: (text: string) => void;
  onAuthorAboutUpdated: (text: string) => void;
  onAuthorPhotoUpdated: (url: string) => void;
  onAuthorPhotosUpdated?: (urls: string[]) => void;
  onSocialLinksUpdated: (links: SocialLinkItem[]) => void;
  onMonobankJarUpdated: (url: string) => void;
  onMonobankModalTextsUpdated?: (next: {
    monobankModalTitle: string;
    monobankModalSubtitle: string;
    monobankCardLabel: string;
    monobankModalText: string;
    monobankEmptyText: string;
  }) => void;
  onContactEmailUpdated: (email: string) => void;
  onInterviewsUpdated: (items: InterviewLinkItem[]) => void;
  onHomeActionAboutUpdated: (title: string) => void;
  onHomeActionContactUpdated: (title: string) => void;
  onHomeActionMonobankUpdated: (title: string) => void;
  onHomeActionInterviewsUpdated: (title: string) => void;
  onHomeRepeatersUpdated?: (next: HomeRepeatersConfig) => void;
  getAuthHeaders: GetAuthHeadersFn;
  setFeedback: (msg: string | null) => void;
  requestedSubTab?: HomeSubTab | null;
  /** Limits which accordion blocks are rendered; all are shown when omitted. */
  visibleSections?: readonly HomeAccordionSection[];
  onSubTabHandled?: () => void;
}

export function StudioHomeTab({
  heroLeadText,
  authorAboutText,
  authorPhotoUrl,
  authorPhotos,
  socialLinks,
  monobankJarUrl,
  monobankModalTitle,
  monobankModalSubtitle,
  monobankCardLabel,
  monobankModalText,
  monobankEmptyText,
  contactEmail,
  interviews,
  contactMessages,
  setContactMessages,
  homeActionAboutTitle,
  homeActionContactTitle,
  homeActionMonobankTitle,
  homeActionInterviewsTitle,
  homeRepeaters,
  showVisitorCounter,
  onShowVisitorCounterUpdated,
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
  getAuthHeaders,
  setFeedback,
  requestedSubTab,
  visibleSections,
  onSubTabHandled,
}: StudioHomeTabProps) {
  const isSectionVisible = (id: HomeAccordionSection) =>
    !visibleSections || visibleSections.includes(id);
  const [openSection, setOpenSection] = useState<HomeAccordionSection | null>(
    () => requestedSubTab || 'texts'
  );

  useEffect(() => {
    if (requestedSubTab) {
      setOpenSection(requestedSubTab);
      onSubTabHandled?.();
    }
  }, [requestedSubTab, onSubTabHandled]);

  const baselinePhotos = useMemo(
    () =>
      authorPhotos && authorPhotos.length > 0
        ? authorPhotos
        : authorPhotoUrl
          ? [authorPhotoUrl]
          : [],
    [authorPhotos, authorPhotoUrl]
  );

  const baselineRepeaters = useMemo(
    () => normalizeHomeRepeatersConfig(homeRepeaters),
    [homeRepeaters]
  );

  const baselineTelegram = useMemo(
    () => socialLinks.find((s) => s.platform === 'telegram')?.url || '',
    [socialLinks]
  );

  const [leadDraft, setLeadDraft] = useState(heroLeadText);
  const [aboutDraft, setAboutDraft] = useState(authorAboutText);
  const [photoDraft, setPhotoDraft] = useState(authorPhotoUrl);
  const [photosDraft, setPhotosDraft] = useState<string[]>(baselinePhotos);
  const [manualPhotoUrlDraft, setManualPhotoUrlDraft] = useState('');
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [photoUploadProgress, setPhotoUploadProgress] = useState<string | null>(null);
  const [socialDraft, setSocialDraft] = useState<SocialLinkItem[]>(socialLinks);
  const [monobankDraft, setMonobankDraft] = useState(monobankJarUrl);
  const [monobankModalTitleDraft, setMonobankModalTitleDraft] = useState(monobankModalTitle);
  const [monobankSubtitleDraft, setMonobankModalSubtitleDraft] = useState(monobankModalSubtitle);
  const [monobankCardLabelDraft, setMonobankCardLabelDraft] = useState(monobankCardLabel);
  const [monobankTextDraft, setMonobankModalTextDraft] = useState(monobankModalText);
  const [monobankEmptyDraft, setMonobankEmptyTextDraft] = useState(monobankEmptyText);
  const [contactEmailDraft, setContactEmailDraft] = useState(contactEmail);
  const [telegramDraft, setTelegramDraft] = useState(baselineTelegram);
  const [interviewsDraft, setInterviewsDraft] = useState<InterviewLinkItem[]>(interviews);
  const [aboutTitleDraft, setAboutTitleDraft] = useState(homeActionAboutTitle);
  const [contactTitleDraft, setContactTitleDraft] = useState(homeActionContactTitle);
  const [monobankTitleDraft, setMonobankTitleDraft] = useState(homeActionMonobankTitle);
  const [interviewsTitleDraft, setInterviewsTitleDraft] = useState(homeActionInterviewsTitle);
  const [showVisitorCounterDraft, setShowVisitorCounterDraft] = useState(showVisitorCounter ?? false);
  const [repeatersDraft, setRepeatersDraft] = useState<HomeRepeatersConfig>(baselineRepeaters);
  const [savingAll, setSavingAll] = useState(false);

  const [newInterviewTitle, setNewInterviewTitle] = useState('');
  const [newInterviewOutlet, setNewInterviewOutlet] = useState('');
  const [newInterviewDate, setNewInterviewDate] = useState('');
  const [newInterviewContent, setNewInterviewContent] = useState('');
  const [newInterviewUrl, setNewInterviewUrl] = useState('');
  const [editingInterviewId, setEditingInterviewId] = useState<string | null>(null);

  const [interviewMenuId, setInterviewMenuId] = useState<string | null>(null);
  const [confirmDeleteInterviewId, setConfirmDeleteInterviewId] = useState<string | null>(null);
  const [messageMenuId, setMessageMenuId] = useState<string | null>(null);
  const [confirmDeleteMessageId, setConfirmDeleteMessageId] = useState<string | null>(null);

  useEffect(() => setLeadDraft(heroLeadText), [heroLeadText]);
  useEffect(() => setAboutDraft(authorAboutText), [authorAboutText]);
  useEffect(() => setPhotoDraft(authorPhotoUrl), [authorPhotoUrl]);
  useEffect(() => setPhotosDraft(baselinePhotos), [baselinePhotos]);
  useEffect(() => {
    setSocialDraft(socialLinks);
    setTelegramDraft(baselineTelegram);
  }, [socialLinks, baselineTelegram]);
  useEffect(() => setMonobankDraft(monobankJarUrl), [monobankJarUrl]);
  useEffect(() => setMonobankModalTitleDraft(monobankModalTitle), [monobankModalTitle]);
  useEffect(() => setMonobankModalSubtitleDraft(monobankModalSubtitle), [monobankModalSubtitle]);
  useEffect(() => setMonobankCardLabelDraft(monobankCardLabel), [monobankCardLabel]);
  useEffect(() => setMonobankModalTextDraft(monobankModalText), [monobankModalText]);
  useEffect(() => setMonobankEmptyTextDraft(monobankEmptyText), [monobankEmptyText]);
  useEffect(() => setContactEmailDraft(contactEmail), [contactEmail]);
  useEffect(() => setInterviewsDraft(interviews), [interviews]);
  useEffect(() => {
    setAboutTitleDraft(homeActionAboutTitle);
    setContactTitleDraft(homeActionContactTitle);
    setMonobankTitleDraft(homeActionMonobankTitle);
    setInterviewsTitleDraft(homeActionInterviewsTitle);
  }, [homeActionAboutTitle, homeActionContactTitle, homeActionMonobankTitle, homeActionInterviewsTitle]);
  useEffect(() => setRepeatersDraft(baselineRepeaters), [baselineRepeaters]);
  useEffect(() => setShowVisitorCounterDraft(showVisitorCounter ?? false), [showVisitorCounter]);

  const unreadCount = contactMessages.filter((m) => !m.read).length;

  const textsDirty = useMemo(
    () =>
      leadDraft !== heroLeadText ||
      aboutTitleDraft !== homeActionAboutTitle ||
      contactTitleDraft !== homeActionContactTitle ||
      monobankTitleDraft !== homeActionMonobankTitle ||
      interviewsTitleDraft !== homeActionInterviewsTitle ||
      showVisitorCounterDraft !== (showVisitorCounter ?? false),
    [
      leadDraft,
      heroLeadText,
      aboutTitleDraft,
      homeActionAboutTitle,
      contactTitleDraft,
      homeActionContactTitle,
      monobankTitleDraft,
      homeActionMonobankTitle,
      interviewsTitleDraft,
      homeActionInterviewsTitle,
      showVisitorCounterDraft,
      showVisitorCounter,
    ]
  );

  const repeatersDirty = useMemo(
    () => JSON.stringify(repeatersDraft) !== JSON.stringify(baselineRepeaters),
    [repeatersDraft, baselineRepeaters]
  );

  const profileDirty = useMemo(
    () =>
      aboutDraft !== authorAboutText ||
      JSON.stringify(photosDraft) !== JSON.stringify(baselinePhotos),
    [aboutDraft, authorAboutText, photosDraft, baselinePhotos]
  );

  const contactsDirty = useMemo(
    () =>
      contactEmailDraft !== contactEmail ||
      telegramDraft !== baselineTelegram ||
      monobankDraft !== monobankJarUrl ||
      monobankModalTitleDraft !== monobankModalTitle ||
      monobankSubtitleDraft !== monobankModalSubtitle ||
      monobankCardLabelDraft !== monobankCardLabel ||
      monobankTextDraft !== monobankModalText ||
      monobankEmptyDraft !== monobankEmptyText,
    [
      contactEmailDraft,
      contactEmail,
      telegramDraft,
      baselineTelegram,
      monobankDraft,
      monobankJarUrl,
      monobankModalTitleDraft,
      monobankModalTitle,
      monobankSubtitleDraft,
      monobankModalSubtitle,
      monobankCardLabelDraft,
      monobankCardLabel,
      monobankTextDraft,
      monobankModalText,
      monobankEmptyDraft,
      monobankEmptyText,
    ]
  );

  const socialsDirty = useMemo(
    () => JSON.stringify(socialDraft) !== JSON.stringify(socialLinks),
    [socialDraft, socialLinks]
  );

  const contactsOrSocialsDirty = contactsDirty || socialsDirty;
  const hasUnsavedChanges = textsDirty || repeatersDirty || profileDirty || contactsOrSocialsDirty;

  const saveRepeaters = async (): Promise<boolean> => {
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return false;
      const response = await fetch('/api/author/settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ homeRepeaters: repeatersDraft }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося зберегти налаштування ретрансляторів.');
        return false;
      }
      const next = normalizeHomeRepeatersConfig(data.homeRepeaters ?? repeatersDraft);
      setRepeatersDraft(next);
      onHomeRepeatersUpdated?.(next);
      return true;
    } catch {
      setFeedback('Помилка з’єднання із сервером.');
      return false;
    }
  };

  const saveHomeTitlesAndLead = async (): Promise<boolean> => {
    if (leadDraft.trim().length < 3) {
      setOpenSection('texts');
      setFeedback('Підпис під іменем має містити щонайменше 3 символи.');
      return false;
    }
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return false;
      const response = await fetch('/api/author/settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          heroLeadText: leadDraft,
          homeActionAboutTitle: aboutTitleDraft,
          homeActionContactTitle: contactTitleDraft,
          homeActionMonobankTitle: monobankTitleDraft,
          homeActionInterviewsTitle: interviewsTitleDraft,
          showVisitorCounter: showVisitorCounterDraft,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Помилка збереження головної сторінки.');
        return false;
      }
      if (typeof data.heroLeadText === 'string') {
        setLeadDraft(data.heroLeadText);
        onHeroLeadUpdated(data.heroLeadText);
      }
      if (typeof data.homeActionAboutTitle === 'string') {
        setAboutTitleDraft(data.homeActionAboutTitle);
        onHomeActionAboutUpdated(data.homeActionAboutTitle);
      }
      if (typeof data.homeActionContactTitle === 'string') {
        setContactTitleDraft(data.homeActionContactTitle);
        onHomeActionContactUpdated(data.homeActionContactTitle);
      }
      if (typeof data.homeActionMonobankTitle === 'string') {
        setMonobankTitleDraft(data.homeActionMonobankTitle);
        onHomeActionMonobankUpdated(data.homeActionMonobankTitle);
      }
      if (typeof data.homeActionInterviewsTitle === 'string') {
        setInterviewsTitleDraft(data.homeActionInterviewsTitle);
        onHomeActionInterviewsUpdated(data.homeActionInterviewsTitle);
      }
      if (typeof data.showVisitorCounter === 'boolean') {
        setShowVisitorCounterDraft(data.showVisitorCounter);
        onShowVisitorCounterUpdated?.(data.showVisitorCounter);
      }
      return true;
    } catch {
      setFeedback('Помилка з’єднання із сервером.');
      return false;
    }
  };

  const saveAuthorProfile = async (): Promise<boolean> => {
    if (aboutDraft.trim().length < 10) {
      setOpenSection('profile');
      setFeedback('Текст «Про мене» має містити щонайменше 10 символів.');
      return false;
    }
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return false;
      const response = await fetch('/api/author/settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          authorAboutText: aboutDraft,
          authorPhotos: photosDraft,
          authorPhotoUrl: photosDraft[0] || photoDraft,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Помилка збереження профілю автора.');
        return false;
      }
      if (typeof data.authorAboutText === 'string') {
        setAboutDraft(data.authorAboutText);
        onAuthorAboutUpdated(data.authorAboutText);
      }
      if (Array.isArray(data.authorPhotos) && data.authorPhotos.length > 0) {
        setPhotosDraft(data.authorPhotos);
        setPhotoDraft(data.authorPhotos[0]);
        onAuthorPhotoUpdated(data.authorPhotos[0]);
        onAuthorPhotosUpdated?.(data.authorPhotos);
      } else if (typeof data.authorPhotoUrl === 'string') {
        setPhotoDraft(data.authorPhotoUrl);
        setPhotosDraft([data.authorPhotoUrl]);
        onAuthorPhotoUpdated(data.authorPhotoUrl);
        onAuthorPhotosUpdated?.([data.authorPhotoUrl]);
      }
      return true;
    } catch {
      setFeedback('Помилка з’єднання із сервером.');
      return false;
    }
  };

  const saveContactsAndSocials = async (): Promise<boolean> => {
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return false;
      const rawTg = telegramDraft.trim();
      const normalizedTg = rawTg
        ? rawTg.startsWith('@')
          ? `https://t.me/${rawTg.slice(1)}`
          : /^t\.me\//i.test(rawTg)
            ? `https://${rawTg}`
            : rawTg
        : '';
      const hasTelegramRow = socialDraft.some((row) => row.platform === 'telegram');
      const nextSocialLinks = hasTelegramRow
        ? socialDraft.map((row) =>
            row.platform === 'telegram'
              ? {
                  ...row,
                  url: normalizedTg,
                  enabled: normalizedTg.length > 0 ? row.enabled : false,
                }
              : row
          )
        : [
            ...socialDraft,
            {
              platform: 'telegram' as const,
              label: 'Telegram',
              url: normalizedTg,
              enabled: normalizedTg.length > 0,
            },
          ];
      const response = await fetch('/api/author/settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          monobankJarUrl: monobankDraft,
          monobankModalTitle: monobankModalTitleDraft,
          monobankModalSubtitle: monobankSubtitleDraft,
          monobankCardLabel: monobankCardLabelDraft,
          monobankModalText: monobankTextDraft,
          monobankEmptyText: monobankEmptyDraft,
          contactEmail: contactEmailDraft,
          socialLinks: nextSocialLinks,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Помилка збереження контактів та мереж.');
        return false;
      }
      if (typeof data.monobankJarUrl === 'string') {
        setMonobankDraft(data.monobankJarUrl);
        onMonobankJarUpdated(data.monobankJarUrl);
      }
      const nextModalTitle =
        typeof data.monobankModalTitle === 'string'
          ? data.monobankModalTitle
          : monobankModalTitleDraft;
      const nextModalSubtitle =
        typeof data.monobankModalSubtitle === 'string'
          ? data.monobankModalSubtitle
          : monobankSubtitleDraft;
      const nextCardLabel =
        typeof data.monobankCardLabel === 'string' ? data.monobankCardLabel : monobankCardLabelDraft;
      const nextModalText =
        typeof data.monobankModalText === 'string' ? data.monobankModalText : monobankTextDraft;
      const nextEmptyText =
        typeof data.monobankEmptyText === 'string' ? data.monobankEmptyText : monobankEmptyDraft;
      setMonobankModalTitleDraft(nextModalTitle);
      setMonobankModalSubtitleDraft(nextModalSubtitle);
      setMonobankCardLabelDraft(nextCardLabel);
      setMonobankModalTextDraft(nextModalText);
      setMonobankEmptyTextDraft(nextEmptyText);
      onMonobankModalTextsUpdated?.({
        monobankModalTitle: nextModalTitle,
        monobankModalSubtitle: nextModalSubtitle,
        monobankCardLabel: nextCardLabel,
        monobankModalText: nextModalText,
        monobankEmptyText: nextEmptyText,
      });
      if (typeof data.contactEmail === 'string') {
        setContactEmailDraft(data.contactEmail);
        onContactEmailUpdated(data.contactEmail);
      }
      if (Array.isArray(data.socialLinks)) {
        setSocialDraft(data.socialLinks);
        const tg = (data.socialLinks as SocialLinkItem[]).find((s) => s.platform === 'telegram');
        setTelegramDraft(tg?.url || '');
        onSocialLinksUpdated(data.socialLinks);
      }
      return true;
    } catch {
      setFeedback('Помилка з’єднання із сервером.');
      return false;
    }
  };

  const handleSaveAllDirty = async () => {
    if (savingAll || !hasUnsavedChanges) return;
    setSavingAll(true);
    setFeedback(null);
    let savedCount = 0;
    let hadError = false;

    try {
      if (textsDirty) {
        const ok = await saveHomeTitlesAndLead();
        if (ok) savedCount += 1;
        else hadError = true;
      }
      if (!hadError && repeatersDirty) {
        const ok = await saveRepeaters();
        if (ok) savedCount += 1;
        else hadError = true;
      }
      if (!hadError && profileDirty) {
        const ok = await saveAuthorProfile();
        if (ok) savedCount += 1;
        else hadError = true;
      }
      if (!hadError && contactsOrSocialsDirty) {
        const ok = await saveContactsAndSocials();
        if (ok) savedCount += 1;
        else hadError = true;
      }

      if (!hadError && savedCount > 0) {
        setFeedback('Зміни головної сторінки збережено.');
      }
    } finally {
      setSavingAll(false);
    }
  };

  const handleDiscardAllChanges = useCallback(() => {
    setLeadDraft(heroLeadText);
    setAboutTitleDraft(homeActionAboutTitle);
    setContactTitleDraft(homeActionContactTitle);
    setMonobankTitleDraft(homeActionMonobankTitle);
    setInterviewsTitleDraft(homeActionInterviewsTitle);
    setShowVisitorCounterDraft(showVisitorCounter ?? false);
    setRepeatersDraft(baselineRepeaters);
    setAboutDraft(authorAboutText);
    setPhotoDraft(authorPhotoUrl);
    setPhotosDraft(baselinePhotos);
    setContactEmailDraft(contactEmail);
    setTelegramDraft(baselineTelegram);
    setMonobankDraft(monobankJarUrl);
    setMonobankModalTitleDraft(monobankModalTitle);
    setMonobankModalSubtitleDraft(monobankModalSubtitle);
    setMonobankCardLabelDraft(monobankCardLabel);
    setMonobankModalTextDraft(monobankModalText);
    setMonobankEmptyTextDraft(monobankEmptyText);
    setSocialDraft(socialLinks);
    setFeedback(null);
  }, [
    heroLeadText,
    homeActionAboutTitle,
    homeActionContactTitle,
    homeActionMonobankTitle,
    homeActionInterviewsTitle,
    showVisitorCounter,
    baselineRepeaters,
    authorAboutText,
    authorPhotoUrl,
    baselinePhotos,
    contactEmail,
    baselineTelegram,
    monobankJarUrl,
    monobankModalTitle,
    monobankModalSubtitle,
    monobankCardLabel,
    monobankModalText,
    monobankEmptyText,
    socialLinks,
    setFeedback,
  ]);

  const handleAuthorPhotosUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(e.target.files || []);
    e.target.value = '';
    if (selectedFiles.length === 0) return;

    const remainingSlots = Math.max(0, 20 - photosDraft.length);
    if (remainingSlots <= 0) {
      setFeedback('Досягнуто максимум у 20 фото в галереї.');
      return;
    }

    const filesToUpload = selectedFiles.slice(0, remainingSlots);
    setUploadingPhotos(true);
    setFeedback(null);

    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;

      const uploadedUrls: string[] = [];
      for (let i = 0; i < filesToUpload.length; i += 1) {
        const file = filesToUpload[i];
        setPhotoUploadProgress(
          filesToUpload.length > 1
            ? `Завантаження (${i + 1}/${filesToUpload.length})...`
            : 'Завантаження...'
        );
        const dataUrl = await readImageAsOptimizedDataUrl(file);
        const response = await fetch('/api/author/upload-cover', {
          method: 'POST',
          headers,
          body: JSON.stringify({ dataUrl }),
        });
        const data = await response.json();
        if (!response.ok) {
          setFeedback(data.error || `Не вдалося завантажити фото «${file.name}».`);
          break;
        }
        if (typeof data.url === 'string' && data.url) {
          uploadedUrls.push(data.url);
        }
      }

      if (uploadedUrls.length > 0) {
        setPhotosDraft((prev) => {
          const merged = Array.from(new Set([...prev, ...uploadedUrls])).slice(0, 20);
          setPhotoDraft(merged[0] || '');
          return merged;
        });
        setFeedback(
          uploadedUrls.length > 1
            ? `Додано ${uploadedUrls.length} фото до галереї. Натисніть «Зберегти зміни» внизу.`
            : 'Фото додано до галереї. Натисніть «Зберегти зміни» внизу.'
        );
      }
    } catch {
      setFeedback('Не вдалося завантажити файл зображення.');
    } finally {
      setPhotoUploadProgress(null);
      setUploadingPhotos(false);
    }
  };

  const handleAddManualPhotoUrl = () => {
    const trimmed = manualPhotoUrlDraft.trim();
    if (!trimmed) return;
    if (!/^(\/src\/assets\/|\/uploads\/|\/assets\/|https?:\/\/)/i.test(trimmed)) {
      setFeedback('Посилання на фото має починатися з https://, http:// або /uploads/...');
      return;
    }
    if (photosDraft.length >= 20) {
      setFeedback('У галереї може бути щонайбільше 20 фото.');
      return;
    }
    setPhotosDraft((prev) => {
      if (prev.includes(trimmed)) return prev;
      const next = [...prev, trimmed];
      setPhotoDraft(next[0] || '');
      return next;
    });
    setManualPhotoUrlDraft('');
    setFeedback(null);
  };

  const handleMovePhoto = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= photosDraft.length) return;
    setPhotosDraft((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      setPhotoDraft(next[0] || '');
      return next;
    });
  };

  const handleRemovePhoto = (index: number) => {
    setPhotosDraft((prev) => {
      const next = prev.filter((_, i) => i !== index);
      setPhotoDraft(next[0] || '');
      return next;
    });
  };

  const persistInterviews = async (nextItems: InterviewLinkItem[], successText: string) => {
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch('/api/author/settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ interviews: nextItems }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Помилка збереження списку розмов.');
        return;
      }
      if (Array.isArray(data.interviews)) {
        setInterviewsDraft(data.interviews);
        onInterviewsUpdated(data.interviews);
      }
      setFeedback(successText);
    } catch {
      setFeedback('Помилка з’єднання із сервером.');
    }
  };

  const handleAddInterviewDraft = async (e: FormEvent) => {
    e.preventDefault();
    const title = newInterviewTitle.trim();
    const content = newInterviewContent.trim();
    const url = newInterviewUrl.trim();
    if (!title || (!content && !url)) {
      setFeedback('Вкажіть назву розмови та текст або посилання.');
      return;
    }

    if (editingInterviewId) {
      const nextItems = interviewsDraft.map((row) =>
        row.id === editingInterviewId
          ? {
              ...row,
              title,
              outlet: newInterviewOutlet.trim(),
              dateLabel: newInterviewDate.trim(),
              ...(content ? { content } : { content: undefined }),
              ...(url ? { url } : { url: undefined }),
            }
          : row
      );
      await persistInterviews(nextItems, 'Розмову оновлено.');
      setEditingInterviewId(null);
    } else {
      const item: InterviewLinkItem = {
        id: `interview-${Date.now()}`,
        title,
        outlet: newInterviewOutlet.trim(),
        dateLabel: newInterviewDate.trim(),
        ...(content ? { content } : {}),
        ...(url ? { url } : {}),
      };
      const nextItems = [item, ...interviewsDraft];
      await persistInterviews(nextItems, 'Розмову додано до списку.');
    }

    setNewInterviewTitle('');
    setNewInterviewOutlet('');
    setNewInterviewDate('');
    setNewInterviewContent('');
    setNewInterviewUrl('');
  };

  const handleMarkMessageRead = async (id: string) => {
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const response = await fetch(`/api/author/messages/${encodeURIComponent(id)}/read`, {
        method: 'PATCH',
        headers,
      });
      const data = await response.json();
      if (response.ok && Array.isArray(data.contactMessages)) {
        setContactMessages(data.contactMessages);
      }
    } catch {
      // Ignore transient error
    }
  };

  const handleDeleteMessage = async (id: string) => {
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const response = await fetch(`/api/author/messages/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers,
      });
      const data = await response.json();
      if (response.ok && Array.isArray(data.contactMessages)) {
        setContactMessages(data.contactMessages);
      }
    } catch {
      // Ignore transient error
    }
  };

  const toggleSection = (id: HomeAccordionSection) => {
    setOpenSection((prev) => (prev === id ? null : id));
  };

  const dirtyBadge = (dirty: boolean) =>
    dirty ? (
      <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 text-xs font-medium">
        Є зміни
      </span>
    ) : null;

  return (
    <div className="space-y-3 max-w-3xl pb-4">
      {/* 1. Texts & Home Buttons */}
      {isSectionVisible('texts') && (
      <StudioAccordionSection
        title="Тексти й кнопки головної"
        subtitle="Епіграф, назви чотирьох кнопок та лічильник відвідувачів"
        icon={<Type className="w-4 h-4" />}
        badge={dirtyBadge(textsDirty)}
        isOpen={openSection === 'texts'}
        onToggle={() => toggleSection('texts')}
      >
        <div className="space-y-5">
          <div>
            <label htmlFor="studio-hero-lead" className={STUDIO_LABEL_CLASS}>
              Короткий підпис під іменем
            </label>
            <textarea
              id="studio-hero-lead"
              rows={3}
              minLength={3}
              maxLength={500}
              value={leadDraft}
              onChange={(e) => setLeadDraft(e.target.value)}
              className={STUDIO_INPUT_CLASS}
            />
            <p className="mt-1.5 text-xs text-ink-muted dark:text-sandstone">
              Показується одразу під вашим ім’ям на першому екрані.
            </p>
          </div>

          <div className="space-y-3">
            <p className="text-xs font-semibold text-ink dark:text-cream-soft">
              Назви чотирьох кнопок під фото
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={STUDIO_LABEL_CLASS}>Кнопка «Про мене»</label>
                <input
                  type="text"
                  maxLength={60}
                  value={aboutTitleDraft}
                  onChange={(e) => setAboutTitleDraft(e.target.value)}
                  className={STUDIO_INPUT_CLASS}
                />
              </div>
              <div>
                <label className={STUDIO_LABEL_CLASS}>Кнопка «Зв’язок»</label>
                <input
                  type="text"
                  maxLength={60}
                  value={contactTitleDraft}
                  onChange={(e) => setContactTitleDraft(e.target.value)}
                  className={STUDIO_INPUT_CLASS}
                />
                <button
                  type="button"
                  onClick={() => setOpenSection('contacts')}
                  className="mt-1.5 min-h-[40px] inline-flex items-center text-xs font-medium text-pine dark:text-silver hover:underline cursor-pointer"
                >
                  Редагувати пошту й Telegram →
                </button>
              </div>
              <div>
                <label className={STUDIO_LABEL_CLASS}>Кнопка «Підтримати»</label>
                <input
                  type="text"
                  maxLength={60}
                  value={monobankTitleDraft}
                  onChange={(e) => setMonobankTitleDraft(e.target.value)}
                  className={STUDIO_INPUT_CLASS}
                />
                <button
                  type="button"
                  onClick={() => setOpenSection('contacts')}
                  className="mt-1.5 min-h-[40px] inline-flex items-center text-xs font-medium text-pine dark:text-silver hover:underline cursor-pointer"
                >
                  Редагувати вікно Монобанку →
                </button>
              </div>
              <div>
                <label className={STUDIO_LABEL_CLASS}>Кнопка «Розмови»</label>
                <input
                  type="text"
                  maxLength={60}
                  value={interviewsTitleDraft}
                  onChange={(e) => setInterviewsTitleDraft(e.target.value)}
                  className={STUDIO_INPUT_CLASS}
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 p-4 rounded-xl bg-white dark:bg-night-panel">
            <div className="space-y-1 min-w-0 flex-1">
              <p className="text-xs font-semibold text-ink dark:text-cream-soft">
                Лічильник відвідувачів на головній сторінці
              </p>
              <p className="text-xs text-ink-muted dark:text-sandstone leading-relaxed">
                Показує внизу головної кількість відвідувачів за сьогодні та за весь час.
              </p>
            </div>
            <label className="relative inline-flex items-center min-h-[40px] cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={showVisitorCounterDraft}
                onChange={(e) => setShowVisitorCounterDraft(e.target.checked)}
                aria-label="Показувати лічильник відвідувачів на головній"
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-paper-sand rounded-full peer dark:bg-night-elevated peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[10px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-pine dark:peer-checked:bg-silver" />
            </label>
          </div>
        </div>
      </StudioAccordionSection>
      )}

      {/* 2. Home Repeaters */}
      {isSectionVisible('repeaters') && (
      <StudioAccordionSection
        title="Ретранслятори вітрини"
        subtitle="Добірки віршів, прози, БДК і крамниці на головній"
        icon={<LayoutGrid className="w-4 h-4" />}
        badge={dirtyBadge(repeatersDirty)}
        isOpen={openSection === 'repeaters'}
        onToggle={() => toggleSection('repeaters')}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="p-4 rounded-xl bg-white dark:bg-night-panel space-y-3">
            <p className="text-xs font-semibold text-ink dark:text-cream-soft">
              Ретранслятор «Вірші»
            </p>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Добірка віршів</label>
              <select
                value={repeatersDraft.poemMode}
                onChange={(e) =>
                  setRepeatersDraft((prev) => ({
                    ...prev,
                    poemMode: e.target.value as PoemRepeaterMode,
                  }))
                }
                className={STUDIO_INPUT_CLASS}
              >
                <option value="latest">Найновіші (та «Вірш тижня»)</option>
                <option value="top_rated">За рейтингом читачів</option>
                <option value="most_liked">За вподобаннями</option>
                <option value="most_viewed">За переглядами</option>
              </select>
            </div>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Кількість у циклі</label>
              <select
                value={repeatersDraft.poemLimit}
                onChange={(e) =>
                  setRepeatersDraft((prev) => ({
                    ...prev,
                    poemLimit: Number(e.target.value) || DEFAULT_HOME_REPEATERS.poemLimit,
                  }))
                }
                className={STUDIO_INPUT_CLASS}
              >
                {[1, 2, 3, 4, 5, 6, 8, 10, 12].map((n) => (
                  <option key={n} value={n}>
                    {n} шт.
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-white dark:bg-night-panel space-y-3">
            <p className="text-xs font-semibold text-ink dark:text-cream-soft">
              Ретранслятор «Проза»
            </p>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Добірка прози</label>
              <select
                value={repeatersDraft.proseMode}
                onChange={(e) =>
                  setRepeatersDraft((prev) => ({
                    ...prev,
                    proseMode: e.target.value as ProseRepeaterMode,
                  }))
                }
                className={STUDIO_INPUT_CLASS}
              >
                <option value="latest">Найновіші твори</option>
                <option value="top_rated">За рейтингом читачів</option>
                <option value="free_only">Лише у вільному доступі</option>
                <option value="paid_only">Платні видання</option>
              </select>
            </div>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Кількість у циклі</label>
              <select
                value={repeatersDraft.proseLimit}
                onChange={(e) =>
                  setRepeatersDraft((prev) => ({
                    ...prev,
                    proseLimit: Number(e.target.value) || DEFAULT_HOME_REPEATERS.proseLimit,
                  }))
                }
                className={STUDIO_INPUT_CLASS}
              >
                {[1, 2, 3, 4, 5, 6, 8, 10, 12].map((n) => (
                  <option key={n} value={n}>
                    {n} шт.
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-white dark:bg-night-panel space-y-3">
            <p className="text-xs font-semibold text-ink dark:text-cream-soft">
              Ретранслятор «БДК»
            </p>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Добірка дописів</label>
              <select
                value={repeatersDraft.blogMode}
                onChange={(e) =>
                  setRepeatersDraft((prev) => ({
                    ...prev,
                    blogMode: e.target.value as BlogRepeaterMode,
                  }))
                }
                className={STUDIO_INPUT_CLASS}
              >
                <option value="latest">Найновіші дописи</option>
                <option value="most_viewed">Найпопулярніші за переглядами</option>
                <option value="quick_read">Коротке читання (найменше хвилин)</option>
              </select>
            </div>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Кількість у циклі</label>
              <select
                value={repeatersDraft.blogLimit}
                onChange={(e) =>
                  setRepeatersDraft((prev) => ({
                    ...prev,
                    blogLimit: Number(e.target.value) || DEFAULT_HOME_REPEATERS.blogLimit,
                  }))
                }
                className={STUDIO_INPUT_CLASS}
              >
                {[1, 2, 3, 4, 5, 6, 8, 10, 12].map((n) => (
                  <option key={n} value={n}>
                    {n} шт.
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-white dark:bg-night-panel space-y-3">
            <p className="text-xs font-semibold text-ink dark:text-cream-soft">
              Ретранслятор «Крамниця»
            </p>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Які товари показувати</label>
              <select
                value={repeatersDraft.storeMode}
                onChange={(e) =>
                  setRepeatersDraft((prev) => ({
                    ...prev,
                    storeMode: e.target.value as StoreRepeaterMode,
                  }))
                }
                className={STUDIO_INPUT_CLASS}
              >
                <option value="smart_highlights">Акції, знижки та бестселери</option>
                <option value="discounted">Лише товари зі знижкою</option>
                <option value="promo_active">Лише товари на акції</option>
                <option value="bestsellers">Лише бестселери</option>
                <option value="top_rated">За рейтингом покупців</option>
                <option value="latest">Найновіші товари</option>
              </select>
            </div>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Кількість у циклі</label>
              <select
                value={repeatersDraft.storeLimit}
                onChange={(e) =>
                  setRepeatersDraft((prev) => ({
                    ...prev,
                    storeLimit: Number(e.target.value) || DEFAULT_HOME_REPEATERS.storeLimit,
                  }))
                }
                className={STUDIO_INPUT_CLASS}
              >
                {[1, 2, 3, 4, 5, 6, 8, 10, 12].map((n) => (
                  <option key={n} value={n}>
                    {n} шт.
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        <p className="text-xs text-ink-muted dark:text-sandstone">
          Визначає порядок та кількість елементів, які по черзі гортаються у чотирьох блоках вітрини.
        </p>
      </StudioAccordionSection>
      )}

      {/* 3. Author Photo Gallery & Bio */}
      {isSectionVisible('profile') && (
      <StudioAccordionSection
        title="Фотогалерея та «Про мене»"
        subtitle={`Фото для каруселі (${photosDraft.length}/20) і текст біографії`}
        icon={<ImageIcon className="w-4 h-4" />}
        badge={dirtyBadge(profileDirty)}
        isOpen={openSection === 'profile'}
        onToggle={() => toggleSection('profile')}
      >
        <div className="space-y-4">
          {photosDraft.length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-3">
              {photosDraft.map((url, idx) => (
                <div
                  key={`${url}-${idx}`}
                  className="relative group rounded-xl overflow-hidden bg-paper-oat dark:bg-night-panel"
                >
                  <EditorialImage
                    key={url}
                    src={url}
                    alt={`Фото автора ${idx + 1}`}
                    titleFallback={`Фото ${idx + 1}`}
                    aspectClassName="aspect-[3/4]"
                    className="w-full"
                  />
                  <span className="absolute top-1.5 left-1.5 px-2 py-0.5 text-xs font-semibold rounded bg-black/70 text-white tabular-nums">
                    {idx === 0 ? 'Головне' : `#${idx + 1}`}
                  </span>
                  <div className="absolute inset-x-1.5 bottom-1.5 flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleMovePhoto(idx, -1)}
                        disabled={idx === 0}
                        title="Пересунути ліворуч"
                        aria-label="Пересунути фото ліворуч"
                        className="w-9 h-9 rounded-lg bg-black/75 hover:bg-black/90 text-white inline-flex items-center justify-center disabled:opacity-35 cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMovePhoto(idx, 1)}
                        disabled={idx === photosDraft.length - 1}
                        title="Пересунути праворуч"
                        aria-label="Пересунути фото праворуч"
                        className="w-9 h-9 rounded-lg bg-black/75 hover:bg-black/90 text-white inline-flex items-center justify-center disabled:opacity-35 cursor-pointer"
                      >
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemovePhoto(idx)}
                      title="Видалити фото"
                      aria-label="Видалити фото"
                      className="w-9 h-9 rounded-lg bg-black/75 hover:bg-black/90 text-white inline-flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-white dark:bg-night-panel text-xs text-ink-muted dark:text-sandstone">
              Список порожній — при збереженні відновиться стандартний портрет.
            </div>
          )}

          <p className="text-xs text-ink-muted dark:text-sandstone">
            Перше фото відображається головним, решта плавно змінюються в галереї (до 20 фото).
          </p>

          <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center">
            <label className="btn-editorial-secondary min-h-[40px] cursor-pointer shrink-0">
              <Upload className="w-3.5 h-3.5" />
              <span>
                {uploadingPhotos ? photoUploadProgress || 'Завантаження...' : 'Завантажити фото'}
              </span>
              <input
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={handleAuthorPhotosUpload}
                disabled={uploadingPhotos}
                className="sr-only"
              />
            </label>

            <div className="flex-1 flex items-center gap-2">
              <input
                type="text"
                value={manualPhotoUrlDraft}
                onChange={(e) => setManualPhotoUrlDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddManualPhotoUrl();
                  }
                }}
                placeholder="Або URL фото (https://...)"
                className={`${STUDIO_INPUT_CLASS} font-mono text-xs`}
              />
              <button
                type="button"
                onClick={handleAddManualPhotoUrl}
                disabled={!manualPhotoUrlDraft.trim()}
                className="btn-editorial-secondary min-h-[40px] shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Додати</span>
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="studio-about-text" className={STUDIO_LABEL_CLASS}>
              Текст блоку «Про мене»
            </label>
            <textarea
              id="studio-about-text"
              rows={6}
              minLength={10}
              maxLength={2500}
              value={aboutDraft}
              onChange={(e) => setAboutDraft(e.target.value)}
              className={`${STUDIO_INPUT_CLASS} leading-relaxed`}
            />
            <p className="mt-1.5 text-xs text-ink-muted dark:text-sandstone">
              Порожні рядки розділяють текст на окремі абзаци.
            </p>
          </div>
        </div>
      </StudioAccordionSection>
      )}

      {/* 4. Contacts & Monobank */}
      {isSectionVisible('contacts') && (
      <StudioAccordionSection
        title="Контакти та Монобанк"
        subtitle="Пошта, Telegram і тексти вікна підтримки"
        icon={<Heart className="w-4 h-4" />}
        badge={dirtyBadge(contactsDirty)}
        isOpen={openSection === 'contacts'}
        onToggle={() => toggleSection('contacts')}
      >
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className={STUDIO_LABEL_CLASS}>Електронна пошта для зв’язку</label>
              <input
                type="email"
                value={contactEmailDraft}
                onChange={(e) => setContactEmailDraft(e.target.value)}
                placeholder="andrijdankiv5@gmail.com"
                className={STUDIO_INPUT_CLASS}
              />
            </div>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Посилання на Telegram</label>
              <input
                type="text"
                value={telegramDraft}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setTelegramDraft(nextVal);
                  setSocialDraft((prev) => {
                    const hasTg = prev.some((row) => row.platform === 'telegram');
                    if (!hasTg) {
                      return [
                        ...prev,
                        {
                          platform: 'telegram',
                          label: 'Telegram',
                          url: nextVal,
                          enabled: nextVal.trim().length > 0,
                        },
                      ];
                    }
                    return prev.map((row) =>
                      row.platform === 'telegram'
                        ? { ...row, url: nextVal, enabled: nextVal.trim().length > 0 }
                        : row
                    );
                  });
                }}
                placeholder="https://t.me/username або @username"
                className={STUDIO_INPUT_CLASS}
              />
              <p className="mt-1.5 text-xs text-ink-muted dark:text-sandstone">
                Підтримується формат @username або повне посилання t.me.
              </p>
            </div>
            <div className="sm:col-span-2">
              <label className={STUDIO_LABEL_CLASS}>Посилання на банку Монобанку</label>
              <input
                type="url"
                value={monobankDraft}
                onChange={(e) => setMonobankDraft(e.target.value)}
                placeholder="https://send.monobank.ua/jar/..."
                className={`${STUDIO_INPUT_CLASS} font-mono text-xs`}
              />
            </div>
          </div>

          <div className="space-y-3.5 pt-2 border-t border-paper-sand/80 dark:border-night-elevated">
            <p className="text-xs font-semibold text-ink dark:text-cream-soft">
              Текст вікна «Підтримати через Монобанк»
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className={STUDIO_LABEL_CLASS}>Заголовок вікна</label>
                <input
                  type="text"
                  maxLength={120}
                  value={monobankModalTitleDraft}
                  onChange={(e) => setMonobankModalTitleDraft(e.target.value)}
                  placeholder="Підтримати через Монобанк"
                  className={STUDIO_INPUT_CLASS}
                />
              </div>
              <div>
                <label className={STUDIO_LABEL_CLASS}>Підпис картки (біля серця)</label>
                <input
                  type="text"
                  maxLength={80}
                  value={monobankCardLabelDraft}
                  onChange={(e) => setMonobankCardLabelDraft(e.target.value)}
                  placeholder="Банка Монобанку"
                  className={STUDIO_INPUT_CLASS}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={STUDIO_LABEL_CLASS}>Підзаголовок вікна</label>
                <input
                  type="text"
                  maxLength={300}
                  value={monobankSubtitleDraft}
                  onChange={(e) => setMonobankModalSubtitleDraft(e.target.value)}
                  className={STUDIO_INPUT_CLASS}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={STUDIO_LABEL_CLASS}>Основний текст у картці</label>
                <textarea
                  rows={3}
                  maxLength={1500}
                  value={monobankTextDraft}
                  onChange={(e) => setMonobankModalTextDraft(e.target.value)}
                  placeholder="Якщо вірші чи проза відгукнулися вам, можна підтримати мене довільним донатом через Монобанк."
                  className={`${STUDIO_INPUT_CLASS} leading-relaxed`}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={STUDIO_LABEL_CLASS}>
                  Текст, коли посилання на банку не додано
                </label>
                <textarea
                  rows={2}
                  maxLength={1000}
                  value={monobankEmptyDraft}
                  onChange={(e) => setMonobankEmptyTextDraft(e.target.value)}
                  placeholder="Пряме посилання на банку наразі оновлюється автором."
                  className={`${STUDIO_INPUT_CLASS} leading-relaxed`}
                />
                <p className="mt-1.5 text-xs text-ink-muted dark:text-sandstone">
                  Показується замість кнопки оплати, якщо поле посилання на банку порожнє.
                </p>
              </div>
            </div>
          </div>
        </div>
      </StudioAccordionSection>
      )}

      {/* 5. Footer Social Links */}
      {isSectionVisible('socials') && (
      <StudioAccordionSection
        title="Соціальні мережі у футері"
        subtitle="Увімкнення та посилання для іконок у нижній частині сайту"
        icon={<Share2 className="w-4 h-4" />}
        badge={dirtyBadge(socialsDirty)}
        isOpen={openSection === 'socials'}
        onToggle={() => toggleSection('socials')}
      >
        <div className="space-y-2">
          {socialDraft.map((item) => {
            const meta = SOCIAL_PLATFORM_META[item.platform];
            return (
              <div
                key={item.platform}
                className="px-3.5 py-2.5 rounded-xl flex flex-col sm:flex-row sm:items-center gap-2.5 bg-white dark:bg-night-panel"
              >
                <label className="inline-flex items-center gap-2.5 min-w-[140px] min-h-[40px] text-xs font-medium text-ink dark:text-cream-soft cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={item.enabled}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setSocialDraft((prev) =>
                        prev.map((row) =>
                          row.platform === item.platform ? { ...row, enabled: checked } : row
                        )
                      );
                    }}
                    className="accent-pine dark:accent-silver w-4 h-4 rounded cursor-pointer"
                  />
                  <SocialPlatformIcon
                    platform={item.platform}
                    className="w-4 h-4 text-ink-muted dark:text-sandstone"
                  />
                  <span>{meta?.label || item.label}</span>
                </label>

                <input
                  type={item.platform === 'telegram' ? 'text' : 'url'}
                  value={item.url}
                  placeholder={meta?.placeholder || 'https://...'}
                  onChange={(e) => {
                    const nextUrl = e.target.value;
                    if (item.platform === 'telegram') {
                      setTelegramDraft(nextUrl);
                    }
                    setSocialDraft((prev) =>
                      prev.map((row) =>
                        row.platform === item.platform
                          ? {
                              ...row,
                              url: nextUrl,
                              enabled:
                                nextUrl.trim().length > 0
                                  ? row.url.trim().length === 0
                                    ? true
                                    : row.enabled
                                  : false,
                            }
                          : row
                      )
                    );
                  }}
                  className={`${STUDIO_INPUT_CLASS} flex-1 min-w-0 font-mono text-xs`}
                />
              </div>
            );
          })}
        </div>
      </StudioAccordionSection>
      )}

      {/* 6. Conversations / Interviews */}
      {isSectionVisible('interviews') && (
      <StudioAccordionSection
        title="Розмови та інтерв’ю"
        subtitle="Додавання та редагування матеріалів у розділі «Розмови»"
        icon={<Mic className="w-4 h-4" />}
        badge={
          interviewsDraft.length > 0 ? (
            <span className="px-2 py-0.5 rounded-full bg-paper-sand dark:bg-night-elevated text-ink-muted dark:text-sandstone font-mono text-xs tabular-nums">
              {interviewsDraft.length}
            </span>
          ) : null
        }
        isOpen={openSection === 'interviews'}
        onToggle={() => toggleSection('interviews')}
      >
        <div className="space-y-5">
          <form onSubmit={handleAddInterviewDraft} className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-ink dark:text-cream-soft">
                {editingInterviewId ? 'Редагувати розмову' : 'Додати розмову'}
              </p>
              {editingInterviewId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingInterviewId(null);
                    setNewInterviewTitle('');
                    setNewInterviewOutlet('');
                    setNewInterviewDate('');
                    setNewInterviewContent('');
                    setNewInterviewUrl('');
                  }}
                  className="min-h-[40px] px-3 rounded-lg text-xs font-medium text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated cursor-pointer"
                >
                  Скасувати редагування
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                required
                value={newInterviewTitle}
                onChange={(e) => setNewInterviewTitle(e.target.value)}
                placeholder="Назва розмови або заголовок *"
                className={`sm:col-span-2 ${STUDIO_INPUT_CLASS}`}
              />
              <input
                type="text"
                value={newInterviewOutlet}
                onChange={(e) => setNewInterviewOutlet(e.target.value)}
                placeholder="Медіа або співрозмовник"
                className={STUDIO_INPUT_CLASS}
              />
              <input
                type="text"
                value={newInterviewDate}
                onChange={(e) => setNewInterviewDate(e.target.value)}
                placeholder="Період (напр., Осінь 2026)"
                className={STUDIO_INPUT_CLASS}
              />
              <textarea
                rows={5}
                value={newInterviewContent}
                onChange={(e) => setNewInterviewContent(e.target.value)}
                placeholder="Текст розмови (відкриватиметься прямо на сайті)..."
                className={`sm:col-span-2 ${STUDIO_INPUT_CLASS} leading-relaxed`}
              />
              <div className="sm:col-span-2">
                <input
                  type="url"
                  value={newInterviewUrl}
                  onChange={(e) => setNewInterviewUrl(e.target.value)}
                  placeholder="Зовнішнє посилання https://... (необов’язково)"
                  className={`${STUDIO_INPUT_CLASS} font-mono text-xs`}
                />
                <p className="mt-1.5 text-xs text-ink-muted dark:text-sandstone">
                  Достатньо вказати текст розмови або зовнішнє посилання.
                </p>
              </div>
            </div>

            <button type="submit" className="btn-editorial-primary min-h-[40px]">
              {editingInterviewId ? <Save className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              <span>{editingInterviewId ? 'Зберегти розмову' : 'Додати розмову'}</span>
            </button>
          </form>

          {interviewsDraft.length === 0 ? (
            <p className="text-xs text-ink-muted dark:text-sandstone py-4 text-center">
              Список розмов поки порожній.
            </p>
          ) : (
            <div className="space-y-2 pt-2 border-t border-paper-sand/80 dark:border-night-elevated">
              {interviewsDraft.map((item) => {
                const menuOpen = interviewMenuId === item.id;
                const confirmingDelete = confirmDeleteInterviewId === item.id;
                return (
                  <div
                    key={item.id}
                    className="px-4 py-3 rounded-xl flex items-center justify-between gap-3 bg-white dark:bg-night-panel"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="text-sm font-medium text-ink dark:text-cream-soft">
                        {item.title}
                      </p>
                      <p className="text-xs text-ink-muted dark:text-sandstone truncate">
                        {[item.outlet, item.dateLabel, item.content ? 'Текст на сайті' : '', item.url]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>

                    <div className="relative flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingInterviewId(item.id);
                          setNewInterviewTitle(item.title);
                          setNewInterviewOutlet(item.outlet || '');
                          setNewInterviewDate(item.dateLabel || '');
                          setNewInterviewContent(item.content || '');
                          setNewInterviewUrl(item.url || '');
                          setInterviewMenuId(null);
                        }}
                        title="Редагувати"
                        aria-label={`Редагувати: ${item.title}`}
                        className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-xs font-medium text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Редагувати</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteInterviewId(null);
                          setInterviewMenuId((prev) => (prev === item.id ? null : item.id));
                        }}
                        aria-label={`Дії для розмови ${item.title}`}
                        aria-expanded={menuOpen}
                        className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated cursor-pointer"
                      >
                        <MoreHorizontal className="w-4 h-4" />
                      </button>

                      {menuOpen && (
                        <div className="absolute right-0 top-11 z-20 min-w-[190px] rounded-xl bg-white dark:bg-night-elevated shadow-lg border border-paper-sand dark:border-night-muted p-1.5 space-y-1">
                          {confirmingDelete ? (
                            <div className="p-2 space-y-2">
                              <p className="text-xs font-medium text-ink dark:text-cream-soft">
                                Видалити цю розмову?
                              </p>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const nextItems = interviewsDraft.filter(
                                      (row) => row.id !== item.id
                                    );
                                    if (editingInterviewId === item.id) {
                                      setEditingInterviewId(null);
                                      setNewInterviewTitle('');
                                      setNewInterviewOutlet('');
                                      setNewInterviewDate('');
                                      setNewInterviewContent('');
                                      setNewInterviewUrl('');
                                    }
                                    setInterviewMenuId(null);
                                    setConfirmDeleteInterviewId(null);
                                    void persistInterviews(nextItems, 'Розмову видалено зі списку.');
                                  }}
                                  className="flex-1 min-h-[40px] px-3 rounded-lg text-xs font-semibold bg-rose-700 hover:bg-rose-800 text-white cursor-pointer"
                                >
                                  Видалити
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteInterviewId(null)}
                                  className="min-h-[40px] px-3 rounded-lg text-xs font-medium bg-paper-warm dark:bg-night-panel text-ink dark:text-cream-soft cursor-pointer"
                                >
                                  Ні
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteInterviewId(item.id)}
                              className="w-full min-h-[40px] px-3 rounded-lg flex items-center gap-2 text-xs font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-700/10 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Видалити</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </StudioAccordionSection>
      )}

      {/* 7. Contact Messages Inbox */}
      {isSectionVisible('messages') && (
      <StudioAccordionSection
        title="Звернення читачів"
        subtitle="Повідомлення з форми зворотного зв’язку"
        icon={<Mail className="w-4 h-4" />}
        badge={
          unreadCount > 0 ? (
            <span className="px-2 py-0.5 rounded-full bg-red-700 text-white font-mono text-xs font-semibold tabular-nums">
              {unreadCount}
            </span>
          ) : null
        }
        isOpen={openSection === 'messages'}
        onToggle={() => toggleSection('messages')}
      >
        {contactMessages.length === 0 ? (
          <div className="py-10 text-center space-y-2 bg-white dark:bg-night-panel rounded-xl">
            <Mail className="w-7 h-7 text-ink-muted dark:text-sandstone mx-auto" strokeWidth={1.5} />
            <p className="text-sm font-medium text-ink dark:text-cream-soft">
              Нових звернень немає
            </p>
            <p className="text-xs text-ink-muted dark:text-sandstone">
              Повідомлення з форми «Зв’язатися з автором» з’являтимуться тут.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {contactMessages.map((msg) => {
              const menuOpen = messageMenuId === msg.id;
              const confirmingDelete = confirmDeleteMessageId === msg.id;
              return (
                <div
                  key={msg.id}
                  className={`p-4 rounded-xl space-y-2 ${
                    msg.read
                      ? 'bg-white dark:bg-night-panel'
                      : 'bg-[#F2F6EE] dark:bg-night-elevated'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-ink dark:text-cream-soft">
                      {msg.name}{' '}
                      <span className="font-normal text-ink-muted dark:text-sandstone">
                        · {msg.contact}
                      </span>
                    </div>
                    <div className="relative flex items-center gap-2 shrink-0">
                      <span className="text-xs font-mono text-ink-muted dark:text-parchment tabular-nums">
                        {new Date(msg.createdAt).toLocaleDateString('uk-UA')}
                      </span>
                      {!msg.read && (
                        <button
                          type="button"
                          onClick={() => handleMarkMessageRead(msg.id)}
                          className="min-h-[40px] px-3 text-xs font-medium rounded-lg bg-white dark:bg-night-panel text-pine dark:text-silver hover:bg-paper-warm dark:hover:bg-night-hover cursor-pointer whitespace-nowrap"
                        >
                          Прочитано
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteMessageId(null);
                          setMessageMenuId((prev) => (prev === msg.id ? null : msg.id));
                        }}
                        aria-label="Дії для повідомлення"
                        aria-expanded={menuOpen}
                        className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-hover cursor-pointer"
                      >
                        <MoreHorizontal className="w-4 h-4" />
                      </button>

                      {menuOpen && (
                        <div className="absolute right-0 top-11 z-20 min-w-[190px] rounded-xl bg-white dark:bg-night-elevated shadow-lg border border-paper-sand dark:border-night-muted p-1.5">
                          {confirmingDelete ? (
                            <div className="p-2 space-y-2">
                              <p className="text-xs font-medium text-ink dark:text-cream-soft">
                                Видалити повідомлення?
                              </p>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMessageMenuId(null);
                                    setConfirmDeleteMessageId(null);
                                    void handleDeleteMessage(msg.id);
                                  }}
                                  className="flex-1 min-h-[40px] px-3 rounded-lg text-xs font-semibold bg-rose-700 hover:bg-rose-800 text-white cursor-pointer"
                                >
                                  Видалити
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteMessageId(null)}
                                  className="min-h-[40px] px-3 rounded-lg text-xs font-medium bg-paper-warm dark:bg-night-panel text-ink dark:text-cream-soft cursor-pointer"
                                >
                                  Ні
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteMessageId(msg.id)}
                              className="w-full min-h-[40px] px-3 rounded-lg flex items-center gap-2 text-xs font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-700/10 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Видалити</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  <p className="text-[13px] text-night-lift dark:text-paper-stone leading-relaxed whitespace-pre-line">
                    {msg.message}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </StudioAccordionSection>
      )}

      {/* Sticky Bottom Save Bar (shown ONLY when unsaved changes exist) */}
      {hasUnsavedChanges && (!visibleSections || visibleSections.some((id) => id !== 'interviews' && id !== 'messages')) && (
        <div
          role="region"
          aria-label="Незбережені зміни"
          className="sticky bottom-0 z-20 -mx-5 sm:-mx-7 px-5 sm:px-7 py-3 mt-4 bg-white/95 dark:bg-night-panel/95 backdrop-blur-xs border-t border-paper-sand dark:border-night-elevated flex flex-wrap items-center justify-between gap-3"
        >
          <span className="text-[13px] font-medium text-ink dark:text-cream-soft">
            Є незбережені зміни
          </span>

          <div className="flex items-center gap-2.5 ml-auto">
            <button
              type="button"
              disabled={savingAll}
              onClick={handleDiscardAllChanges}
              className="btn-editorial-secondary min-h-[40px] px-4 text-[13px]"
            >
              Скасувати
            </button>
            <button
              type="button"
              disabled={savingAll}
              onClick={() => void handleSaveAllDirty()}
              className="btn-editorial-primary min-h-[40px] px-5 text-[13px]"
            >
              <Save className="w-4 h-4" />
              <span>{savingAll ? 'Збереження...' : 'Зберегти зміни'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
