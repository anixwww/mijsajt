import {
  ArrowLeft,
  BookOpen,
  Check,
  ExternalLink,
  Feather,
  Loader2,
  Lock,
  MessageSquare,
  RotateCcw,
  Star,
  User,
  X,
} from 'lucide-react';
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCatalogStore } from '../store/useCatalogStore.ts';
import type {
  ChatUserWorksTarget,
  GuestUser,
  Poem,
  ProseWork,
  UserPublishedWorksResponse,
} from '../types.ts';
import { trackClick } from '../utils/analytics.ts';
import {
  extractSafeApiError,
  fetchJsonWithRetry,
  parseJsonResponseSafe,
} from '../utils/safeFetchJson.ts';
import { preserveFormattedText } from '../utils/textFormatting.ts';
import { SwipeStarRating } from './SwipeStarRating.tsx';
import { UserRankBadges } from './UserRankBadges.tsx';

const ReviewsBlock = lazy(() =>
  import('./ReviewsBlock.tsx').then((m) => ({ default: m.ReviewsBlock }))
);

interface UserPublishedWorksModalProps {
  targetUser: ChatUserWorksTarget | null;
  onClose: () => void;
  guestUser: GuestUser | null;
  isAdmin?: boolean;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  getAdminToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onOpenAuthModal: () => void;
  onOpenSectionItem?: (section: 'poetry' | 'prose', itemId: string) => void;
}

type WorksFilterTab = 'all' | 'poems' | 'prose';

type SelectedWorkRef =
  | { kind: 'poem'; id: string }
  | { kind: 'prose'; id: string }
  | null;

function mergeProsePreservingContent(prev: ProseWork, next: ProseWork): ProseWork {
  const nextHasChaptersContent =
    Array.isArray(next.chapters) && next.chapters.some((c) => Boolean(c.content?.trim()));
  return {
    ...prev,
    ...next,
    content: next.content?.trim() ? next.content : prev.content,
    chapters: nextHasChaptersContent ? next.chapters : prev.chapters,
  };
}

function UserWorksAvatar({ photoUrl, displayName }: { photoUrl?: string; displayName: string }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [photoUrl]);

  if (photoUrl && !failed) {
    return (
      <img
        src={photoUrl}
        alt={displayName}
        width={40}
        height={40}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="w-10 h-10 rounded-full object-cover shrink-0 border border-white/10"
      />
    );
  }

  const initial = displayName.trim().charAt(0).toUpperCase();
  return (
    <div className="w-10 h-10 rounded-full bg-night-elevated border border-white/10 flex items-center justify-center text-silver font-semibold text-sm shrink-0">
      {initial || <User className="w-4 h-4" />}
    </div>
  );
}

export const UserPublishedWorksModal = memo(function UserPublishedWorksModal({
  targetUser,
  onClose,
  guestUser,
  isAdmin = false,
  getGuestToken,
  getAdminToken,
  onOpenAuthModal,
  onOpenSectionItem,
}: UserPublishedWorksModalProps) {
  const updatePoemInStore = useCatalogStore((s) => s.updatePoem);
  const updateProseInStore = useCatalogStore((s) => s.updateProse);

  const [profile, setProfile] = useState<ChatUserWorksTarget | null>(targetUser);
  const [poems, setPoems] = useState<Poem[]>([]);
  const [prose, setProse] = useState<ProseWork[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterTab, setFilterTab] = useState<WorksFilterTab>('all');
  const [selectedWork, setSelectedWork] = useState<SelectedWorkRef>(null);
  const [activeChapterId, setActiveChapterId] = useState<string>('base');

  const [pendingRating, setPendingRating] = useState<number | null>(null);
  const [ratingSubmitting, setRatingSubmitting] = useState(false);
  const [ratingFeedback, setRatingFeedback] = useState<{ text: string; isError?: boolean } | null>(
    null
  );

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const getGuestTokenRef = useRef(getGuestToken);
  getGuestTokenRef.current = getGuestToken;
  const getAdminTokenRef = useRef(getAdminToken);
  getAdminTokenRef.current = getAdminToken;

  const resolveOptionalAuthHeader = useCallback(async (): Promise<Record<string, string>> => {
    const token =
      (await getGuestTokenRef.current?.().catch(() => null)) ||
      guestUser?.sessionToken ||
      (isAdmin ? await getAdminTokenRef.current?.().catch(() => null) : null) ||
      null;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [guestUser?.sessionToken, isAdmin]);

  useEffect(() => {
    if (!targetUser) {
      setProfile(null);
      setPoems([]);
      setProse([]);
      setSelectedWork(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setProfile(targetUser);
    setSelectedWork(null);
    setFilterTab('all');
    setError(null);
    setPendingRating(null);
    setRatingFeedback(null);

    const loadWorks = async () => {
      setLoading(true);
      try {
        const authHeaders = await resolveOptionalAuthHeader();
        const result = await fetchJsonWithRetry<UserPublishedWorksResponse>(
          `/api/users/${encodeURIComponent(targetUser.uid)}/works`,
          {
            credentials: 'include',
            cache: 'no-store',
            retries: 1,
            headers: authHeaders,
          }
        );
        if (cancelled) return;
        if (!result.ok || !result.data) {
          setError(extractSafeApiError(result, 'Не вдалося завантажити твори користувача.'));
          return;
        }
        setProfile(result.data.user || targetUser);
        setPoems(Array.isArray(result.data.poems) ? result.data.poems : []);
        setProse(Array.isArray(result.data.prose) ? result.data.prose : []);
      } catch {
        if (!cancelled) {
          setError('Помилка з’єднання із сервером.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void loadWorks();
    return () => {
      cancelled = true;
    };
  }, [targetUser, resolveOptionalAuthHeader]);

  useEffect(() => {
    if (!targetUser) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (selectedWork) {
          setSelectedWork(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, selectedWork, targetUser]);

  const activePoem = useMemo(
    () => (selectedWork?.kind === 'poem' ? poems.find((p) => p.id === selectedWork.id) || null : null),
    [poems, selectedWork]
  );

  const activeProse = useMemo(
    () => (selectedWork?.kind === 'prose' ? prose.find((w) => w.id === selectedWork.id) || null : null),
    [prose, selectedWork]
  );

  useEffect(() => {
    setPendingRating(null);
    setRatingFeedback(null);
    setActiveChapterId('base');
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [selectedWork?.kind, selectedWork?.id]);

  const handleUpdatedPoem = useCallback(
    (updatedPoem: Poem) => {
      setPoems((prev) => prev.map((p) => (p.id === updatedPoem.id ? updatedPoem : p)));
      updatePoemInStore(updatedPoem);
    },
    [updatePoemInStore]
  );

  const handleUpdatedProse = useCallback(
    (updatedProse: ProseWork) => {
      setProse((prev) =>
        prev.map((w) => (w.id === updatedProse.id ? mergeProsePreservingContent(w, updatedProse) : w))
      );
      const existingInStore = useCatalogStore
        .getState()
        .catalog?.prose.find((w) => w.id === updatedProse.id);
      if (existingInStore) {
        updateProseInStore(mergeProsePreservingContent(existingInStore, updatedProse));
      } else {
        updateProseInStore(updatedProse);
      }
    },
    [updateProseInStore]
  );

  const handleConfirmRating = async (kind: 'poem' | 'prose', id: string, rating: number) => {
    if (!guestUser && !isAdmin) {
      onOpenAuthModal();
      return;
    }
    if (ratingSubmitting) return;
    trackClick(`chat_user_works_rate:${kind}:${id}`, 'Оцінка твору зі списку автора', 'action');
    setRatingSubmitting(true);
    setRatingFeedback(null);
    try {
      const authHeaders = await resolveOptionalAuthHeader();
      const endpoint =
        kind === 'poem'
          ? `/api/poems/${encodeURIComponent(id)}/rate`
          : `/api/prose/${encodeURIComponent(id)}/rate`;
      const result = await fetchJsonWithRetry<{ poem?: Poem; prose?: ProseWork; updated?: boolean }>(
        endpoint,
        {
          method: 'POST',
          credentials: 'include',
          retries: 1,
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...authHeaders,
          },
          body: JSON.stringify({ rating }),
        }
      );
      const data = result.data || {};
      if (data.poem) handleUpdatedPoem(data.poem);
      if (data.prose) handleUpdatedProse(data.prose);
      if (!result.ok) {
        setRatingFeedback({
          text: extractSafeApiError(result, 'Не вдалося зберегти оцінку.'),
          isError: true,
        });
        return;
      }
      setPendingRating(null);
      setRatingFeedback({
        text: data.updated
          ? `Оцінку змінено на ${rating.toFixed(1)} ★`
          : `Оцінку ${rating.toFixed(1)} ★ збережено`,
      });
    } catch {
      setRatingFeedback({ text: 'Помилка з’єднання із сервером.', isError: true });
    } finally {
      setRatingSubmitting(false);
    }
  };

  const handleWithdrawRating = async (kind: 'poem' | 'prose', id: string) => {
    if (!guestUser && !isAdmin) {
      onOpenAuthModal();
      return;
    }
    if (ratingSubmitting) return;
    setRatingSubmitting(true);
    setRatingFeedback(null);
    try {
      const authHeaders = await resolveOptionalAuthHeader();
      const endpoint =
        kind === 'poem'
          ? `/api/poems/${encodeURIComponent(id)}/rate`
          : `/api/prose/${encodeURIComponent(id)}/rate`;
      const res = await fetch(endpoint, {
        method: 'DELETE',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          ...authHeaders,
        },
      });
      const result = await parseJsonResponseSafe<{ poem?: Poem; prose?: ProseWork }>(res);
      const data = result.data || {};
      if (data.poem) handleUpdatedPoem(data.poem);
      if (data.prose) handleUpdatedProse(data.prose);
      if (!result.ok) {
        setRatingFeedback({
          text: extractSafeApiError(result, 'Не вдалося зняти оцінку.'),
          isError: true,
        });
        return;
      }
      setPendingRating(null);
      setRatingFeedback({ text: 'Оцінку знято.' });
    } catch {
      setRatingFeedback({ text: 'Помилка з’єднання із сервером.', isError: true });
    } finally {
      setRatingSubmitting(false);
    }
  };

  if (!targetUser) return null;

  const displayProfile = profile || targetUser;
  const totalWorksCount = poems.length + prose.length;
  const hasBothTypes = poems.length > 0 && prose.length > 0;
  const currentUserRating = activePoem
    ? activePoem.userRating
    : activeProse
      ? activeProse.userRating
      : null;
  const currentAverage = activePoem
    ? activePoem.ratingAverage
    : activeProse
      ? activeProse.ratingAverage
      : 0;
  const currentRatingCount = activePoem
    ? activePoem.ratingCount
    : activeProse
      ? activeProse.ratingCount
      : 0;
  const sliderDisplayValue = pendingRating ?? currentUserRating ?? currentAverage ?? 0;

  const activeProseChapter =
    activeProse && activeChapterId !== 'base'
      ? activeProse.chapters?.find((ch) => ch.id === activeChapterId) || null
      : null;
  const displayedProseText = activeProse
    ? activeProseChapter
      ? activeProseChapter.content
      : activeProse.content || ''
    : '';

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-xs animate-fadeIn"
      role="dialog"
      aria-modal="true"
      aria-label={`Твори користувача ${displayProfile.displayName}`}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full sm:max-w-2xl bg-night-panel rounded-t-2xl sm:rounded-2xl shadow-2xl border border-white/10 overflow-hidden flex flex-col max-h-[92dvh] sm:max-h-[88vh]"
      >
        {/* Header */}
        <div className="px-4 py-3.5 sm:px-5 sm:py-4 flex items-center justify-between gap-2 bg-night-card border-b border-white/10 shrink-0">
          {selectedWork && (activePoem || activeProse) ? (
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <button
                type="button"
                onClick={() => setSelectedWork(null)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-medium text-paper transition-colors cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>До списку</span>
              </button>
              <div className="min-w-0 flex-1">
                <p className="text-xs sm:text-sm font-semibold text-paper truncate">
                  {activePoem ? activePoem.title : activeProse?.title}
                </p>
                <p className="text-xs text-parchment/75 truncate">
                  {displayProfile.displayName} · {activePoem ? 'Вірш' : 'Проза'}
                </p>
              </div>
              {onOpenSectionItem && (
                <button
                  type="button"
                  onClick={() => {
                    const section = activePoem ? 'poetry' : 'prose';
                    const id = activePoem ? activePoem.id : activeProse!.id;
                    onClose();
                    onOpenSectionItem(section, id);
                  }}
                  title="Відкрити в розділі"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-medium text-parchment hover:text-paper transition-colors cursor-pointer shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">У розділ</span>
                </button>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <UserWorksAvatar
                photoUrl={displayProfile.photoUrl}
                displayName={displayProfile.displayName}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                  <h2 className="text-sm sm:text-base font-bold text-paper truncate max-w-full">
                    {displayProfile.displayName}
                  </h2>
                  {!displayProfile.isAdmin && (
                    <UserRankBadges badges={displayProfile.badges} size="xs" />
                  )}
                  {displayProfile.isAdmin && (
                    <span className="inline-flex items-center text-xs leading-none px-1.5 py-0.5 rounded bg-silver text-night font-semibold shrink-0">
                      Адмін
                    </span>
                  )}
                </div>
                <p className="text-xs text-parchment/75 truncate">
                  {loading
                    ? 'Завантаження опублікованих творів...'
                    : `Опубліковані твори: ${totalWorksCount}`}
                </p>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Закрити"
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl hover:bg-white/10 flex items-center justify-center text-paper/75 hover:text-paper transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>
        </div>

        {/* Filter tabs when viewing list with both poems & prose */}
        {!selectedWork && hasBothTypes && !loading && (
          <div className="grid grid-cols-3 p-1.5 gap-1 bg-night-card border-b border-white/10 shrink-0">
            <button
              type="button"
              onClick={() => setFilterTab('all')}
              className={`py-1.5 px-2 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                filterTab === 'all'
                  ? 'bg-silver text-night shadow-sm'
                  : 'text-paper/70 hover:bg-white/5'
              }`}
            >
              Усі ({totalWorksCount})
            </button>
            <button
              type="button"
              onClick={() => setFilterTab('poems')}
              className={`py-1.5 px-2 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                filterTab === 'poems'
                  ? 'bg-silver text-night shadow-sm'
                  : 'text-paper/70 hover:bg-white/5'
              }`}
            >
              Вірші ({poems.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterTab('prose')}
              className={`py-1.5 px-2 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                filterTab === 'prose'
                  ? 'bg-silver text-night shadow-sm'
                  : 'text-paper/70 hover:bg-white/5'
              }`}
            >
              Проза ({prose.length})
            </button>
          </div>
        )}

        {/* Body */}
        <div ref={bodyRef} className="flex-1 overflow-y-auto overflow-x-hidden p-4 sm:p-5 space-y-4">
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-parchment/80">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span className="text-xs sm:text-sm">Завантаження творів...</span>
            </div>
          ) : error ? (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs sm:text-sm text-center">
              {error}
            </div>
          ) : selectedWork && (activePoem || activeProse) ? (
            /* Reader + Rating + Comments View */
            <div className="space-y-5">
              {activePoem ? (
                <article className="space-y-4">
                  {activePoem.imageUrl && (
                    <div className="overflow-hidden rounded-xl border border-white/10 bg-night-deep max-h-72 flex items-center justify-center">
                      <img
                        src={activePoem.imageUrl}
                        alt={activePoem.title}
                        className="w-full h-full max-h-72 object-cover"
                      />
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap text-xs text-parchment/75">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/5 text-silver font-medium">
                        <Feather className="w-3 h-3" />
                        Вірш
                      </span>
                      {activePoem.cycle && <span>{activePoem.cycle}</span>}
                      {activePoem.year ? <span>· {activePoem.year}</span> : null}
                      {activePoem.workStatus === 'in_progress' && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 font-medium">
                          В процесі
                        </span>
                      )}
                    </div>
                    <h3 className="text-lg sm:text-xl font-bold text-paper">{activePoem.title}</h3>
                  </div>

                  <div className="p-4 sm:p-5 rounded-xl bg-night-card border border-white/10 text-sm sm:text-[15px] text-cream/95 leading-relaxed whitespace-pre-wrap font-serif">
                    {preserveFormattedText(activePoem.content)}
                  </div>

                  {activePoem.note && (
                    <p className="text-xs italic text-parchment/80 px-1">{activePoem.note}</p>
                  )}
                </article>
              ) : activeProse ? (
                <article className="space-y-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap text-xs text-parchment/75">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/5 text-silver font-medium">
                        <BookOpen className="w-3 h-3" />
                        Проза
                      </span>
                      {activeProse.genre && <span>{activeProse.genre}</span>}
                      {activeProse.publishedAt && <span>· {activeProse.publishedAt}</span>}
                      {activeProse.status === 'in_progress' && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 font-medium">
                          В процесі
                        </span>
                      )}
                    </div>
                    <h3 className="text-lg sm:text-xl font-bold text-paper">{activeProse.title}</h3>
                    {activeProse.slogan && (
                      <p className="text-xs sm:text-sm italic text-parchment/85">
                        {activeProse.slogan}
                      </p>
                    )}
                  </div>

                  {Array.isArray(activeProse.moodboardUrls) && activeProse.moodboardUrls.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {activeProse.moodboardUrls.map((url, idx) => (
                        <div
                          key={`${url}-${idx}`}
                          className="overflow-hidden rounded-xl border border-white/10 bg-night-deep aspect-[4/3]"
                        >
                          <img
                            src={url}
                            alt=""
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  {activeProse.isLocked ? (
                    <div className="p-4 rounded-xl bg-night-card border border-white/10 space-y-3 text-center">
                      <Lock className="w-5 h-5 text-amber-300 mx-auto" />
                      <p className="text-xs sm:text-sm text-parchment">
                        Повний текст цього твору доступний у розділі «Проза».
                      </p>
                      {activeProse.previewText && (
                        <p className="text-xs text-cream/80 text-left whitespace-pre-wrap border-t border-white/10 pt-3">
                          {activeProse.previewText}
                        </p>
                      )}
                    </div>
                  ) : (
                    <>
                      {Array.isArray(activeProse.chapters) && activeProse.chapters.length > 0 && (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setActiveChapterId('base')}
                            className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                              activeChapterId === 'base'
                                ? 'bg-silver text-night'
                                : 'bg-white/5 text-parchment hover:bg-white/10'
                            }`}
                          >
                            Початок
                          </button>
                          {activeProse.chapters.map((ch, idx) => (
                            <button
                              key={ch.id}
                              type="button"
                              onClick={() => setActiveChapterId(ch.id)}
                              className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                                activeChapterId === ch.id
                                  ? 'bg-silver text-night'
                                  : 'bg-white/5 text-parchment hover:bg-white/10'
                              }`}
                            >
                              {ch.title || `Розділ ${idx + 1}`}
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="p-4 sm:p-5 rounded-xl bg-night-card border border-white/10 text-sm sm:text-[15px] text-cream/95 leading-relaxed whitespace-pre-wrap">
                        {displayedProseText
                          ? preserveFormattedText(displayedProseText)
                          : activeProse.excerpt || 'Текст відсутній.'}
                      </div>
                    </>
                  )}
                </article>
              ) : null}

              {/* Rating Card */}
              <div className="p-3.5 sm:p-4 rounded-xl bg-night-card border border-white/10 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 text-xs text-parchment">
                    <Star className="w-3.5 h-3.5 fill-[#FACC15] text-[#EAB308]" />
                    {currentRatingCount > 0 ? (
                      <span>
                        Середня оцінка:{' '}
                        <strong className="text-paper font-semibold tabular-nums">
                          {currentAverage.toFixed(1)}
                        </strong>{' '}
                        / 5.0 ({currentRatingCount})
                      </span>
                    ) : (
                      <span>Ще немає оцінок — будьте першим</span>
                    )}
                  </div>
                  {currentUserRating !== null && (
                    <button
                      type="button"
                      disabled={ratingSubmitting}
                      onClick={() =>
                        void handleWithdrawRating(
                          activePoem ? 'poem' : 'prose',
                          activePoem ? activePoem.id : activeProse!.id
                        )
                      }
                      className="inline-flex items-center gap-1 text-xs text-parchment/75 hover:text-paper cursor-pointer disabled:opacity-50"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Зняти ({currentUserRating.toFixed(1)})</span>
                    </button>
                  )}
                </div>

                {!(activeProse && activeProse.isLocked) && (
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <SwipeStarRating
                      value={sliderDisplayValue}
                      onChange={(val) => {
                        setPendingRating(val);
                        setRatingFeedback(null);
                      }}
                      disabled={ratingSubmitting}
                      size="md"
                      showHint
                    />

                    {pendingRating !== null && (
                      <button
                        type="button"
                        disabled={ratingSubmitting}
                        onClick={() =>
                          void handleConfirmRating(
                            activePoem ? 'poem' : 'prose',
                            activePoem ? activePoem.id : activeProse!.id,
                            pendingRating
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>
                          {currentUserRating !== null
                            ? `Змінити на ${pendingRating.toFixed(1)}`
                            : `Оцінити ${pendingRating.toFixed(1)}`}
                        </span>
                      </button>
                    )}
                  </div>
                )}

                {ratingFeedback && (
                  <p
                    className={`text-xs font-medium ${
                      ratingFeedback.isError ? 'text-rose-400' : 'text-emerald-400'
                    }`}
                  >
                    {ratingFeedback.text}
                  </p>
                )}
              </div>

              {/* Reviews / Comments Block */}
              <div className="border-t border-white/10 pt-2">
                <Suspense fallback={null}>
                  <ReviewsBlock
                    targetType={activePoem ? 'poem' : 'prose'}
                    targetId={activePoem ? activePoem.id : activeProse!.id}
                    ratingAverage={currentAverage}
                    ratingCount={currentRatingCount}
                    reviews={activePoem ? activePoem.reviews : activeProse!.reviews}
                    guestUser={guestUser}
                    getGuestToken={getGuestToken}
                    isAdmin={isAdmin}
                    getAdminToken={getAdminToken}
                    onOpenAuthModal={onOpenAuthModal}
                    compact
                    hideRatingSummary
                    linkedRating={pendingRating}
                    onLinkedRatingChange={setPendingRating}
                    userHasRated={currentUserRating !== null}
                    userRatingValue={currentUserRating}
                    withdrawingRating={ratingSubmitting}
                    onReviewSubmitted={({ poem: updatedP, prose: updatedPr }) => {
                      if (updatedP) handleUpdatedPoem(updatedP);
                      if (updatedPr) handleUpdatedProse(updatedPr);
                    }}
                  />
                </Suspense>
              </div>
            </div>
          ) : totalWorksCount === 0 ? (
            <div className="py-12 text-center space-y-2">
              <p className="text-sm font-medium text-paper/85">
                У цього учасника ще немає опублікованих творів
              </p>
              <p className="text-xs text-parchment/65">
                Коли адмін схвалить вірш або прозу автора, вони з’являться тут.
              </p>
            </div>
          ) : (
            /* List View */
            <div className="space-y-4">
              {(filterTab === 'all' || filterTab === 'poems') && poems.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-parchment/85 px-0.5">
                    <Feather className="w-3.5 h-3.5" />
                    <span>Вірші ({poems.length})</span>
                  </div>
                  <div className="space-y-2">
                    {poems.map((poem) => (
                      <button
                        key={poem.id}
                        type="button"
                        onClick={() => setSelectedWork({ kind: 'poem', id: poem.id })}
                        className="w-full text-left p-3.5 rounded-xl bg-night-card hover:bg-night-elevated border border-white/10 hover:border-white/20 transition-all cursor-pointer space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h4 className="text-sm font-semibold text-paper truncate">
                              {poem.title}
                            </h4>
                            <p className="text-xs text-parchment/70 truncate">
                              {poem.cycle || 'Вірш'}
                              {poem.year ? ` · ${poem.year}` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-2.5 text-xs text-parchment/80 shrink-0 tabular-nums">
                            <span className="inline-flex items-center gap-1">
                              <Star className="w-3 h-3 fill-[#FACC15] text-[#EAB308]" />
                              {poem.ratingCount > 0 ? poem.ratingAverage.toFixed(1) : '—'}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <MessageSquare className="w-3 h-3" />
                              {poem.reviews.length}
                            </span>
                          </div>
                        </div>
                        {poem.excerpt && (
                          <p className="text-xs text-cream/75 line-clamp-2 leading-relaxed">
                            {poem.excerpt}
                          </p>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(filterTab === 'all' || filterTab === 'prose') && prose.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-parchment/85 px-0.5">
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Проза ({prose.length})</span>
                  </div>
                  <div className="space-y-2">
                    {prose.map((work) => (
                      <button
                        key={work.id}
                        type="button"
                        onClick={() => setSelectedWork({ kind: 'prose', id: work.id })}
                        className="w-full text-left p-3.5 rounded-xl bg-night-card hover:bg-night-elevated border border-white/10 hover:border-white/20 transition-all cursor-pointer space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h4 className="text-sm font-semibold text-paper truncate">
                              {work.title}
                            </h4>
                            <p className="text-xs text-parchment/70 truncate">
                              {work.genre || 'Проза'}
                              {work.publishedAt ? ` · ${work.publishedAt}` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-2.5 text-xs text-parchment/80 shrink-0 tabular-nums">
                            <span className="inline-flex items-center gap-1">
                              <Star className="w-3 h-3 fill-[#FACC15] text-[#EAB308]" />
                              {work.ratingCount > 0 ? work.ratingAverage.toFixed(1) : '—'}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <MessageSquare className="w-3 h-3" />
                              {work.reviews.length}
                            </span>
                          </div>
                        </div>
                        {(work.slogan || work.excerpt) && (
                          <p className="text-xs text-cream/75 line-clamp-2 leading-relaxed">
                            {work.slogan || work.excerpt}
                          </p>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
