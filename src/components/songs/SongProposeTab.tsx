import { type Dispatch, type FormEvent, type SetStateAction, useMemo, useState } from 'react';
import {
  ExternalLink,
  Loader2,
  Music,
  Pause,
  Play,
  RefreshCw,
  Send,
  Trash2,
} from 'lucide-react';
import type {
  GuestUser,
  Song,
  SongsResolveResponse,
  SongSubmission,
} from '../../types.ts';
import {
  buildContinuousSongPlaylist,
  resolveContinuousSongPlaylist,
} from '../../utils/chatPlayback.ts';
import { triggerHapticFeedback } from '../../utils/haptics.ts';
import { canonicalSongClientUrl, songsCache } from '../../utils/songsCache.ts';
import { syncExpandActiveSongPlaylist } from '../../utils/songsPlayerBridge.ts';

interface SongProposeTabProps {
  guestUser: GuestUser | null;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  buildAuthHeaders: (
    includeContentType?: boolean,
    forceRefresh?: boolean
  ) => Promise<Record<string, string>>;
  cacheUidKey: string;
  mySubmissions: SongSubmission[];
  onUpdateSubmissions: Dispatch<SetStateAction<SongSubmission[]>>;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onOpenAuthModal: () => void;
  isCurrentPlaying: (songId: string, altSongId?: string | null) => boolean;
  onPlaySongCard: (song: Song, playlist?: Song[], altSongId?: string | null) => void;
}

export function SongProposeTab({
  guestUser,
  getGuestToken,
  buildAuthHeaders,
  cacheUidKey,
  mySubmissions,
  onUpdateSubmissions,
  loading,
  error,
  onRefresh,
  onOpenAuthModal,
  isCurrentPlaying,
  onPlaySongCard,
}: SongProposeTabProps) {
  const [proposeUrl, setProposeUrl] = useState('');
  const [proposeNote, setProposeNote] = useState('');
  const [resolvingProposal, setResolvingProposal] = useState(false);
  const [proposalResolveResult, setProposalResolveResult] = useState<
    (SongsResolveResponse & { duplicateUrls?: string[] }) | null
  >(null);
  const [selectedProposalIds, setSelectedProposalIds] = useState<Set<string>>(new Set());
  const [submittingProposal, setSubmittingProposal] = useState(false);
  const [proposalMessage, setProposalMessage] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [deletingSubmissionId, setDeletingSubmissionId] = useState<string | null>(null);
  const [clearingRejectedSubs, setClearingRejectedSubs] = useState(false);

  const playableSubmissions = useMemo<Song[]>(
    () =>
      mySubmissions
        .filter((sub) => Boolean(sub.embedTargetUrl || sub.soundcloudUrl))
        .map((sub) => ({
          id: sub.publishedSongId || sub.id,
          title: sub.title,
          artist: sub.artist,
          soundcloudUrl: sub.soundcloudUrl,
          embedTargetUrl: sub.embedTargetUrl || sub.soundcloudUrl,
          ...(sub.artworkUrl ? { artworkUrl: sub.artworkUrl } : {}),
          addedAt: sub.createdAt,
          likesCount: 0,
        })),
    [mySubmissions]
  );

  const handleResolveProposal = async (e: FormEvent) => {
    e.preventDefault();
    if (!guestUser) {
      onOpenAuthModal();
      return;
    }
    const cleanUrl = proposeUrl.trim();
    if (!cleanUrl || resolvingProposal) return;

    setResolvingProposal(true);
    setProposalResolveResult(null);
    setProposalMessage(null);
    triggerHapticFeedback(10);

    try {
      let res = await fetch('/api/songs/submissions/resolve', {
        method: 'POST',
        headers: await buildAuthHeaders(true, false),
        credentials: 'include',
        body: JSON.stringify({ url: cleanUrl }),
      });
      if (res.status === 401 && getGuestToken) {
        res = await fetch('/api/songs/submissions/resolve', {
          method: 'POST',
          headers: await buildAuthHeaders(true, true),
          credentials: 'include',
          body: JSON.stringify({ url: cleanUrl }),
        });
      }
      const data = (await res.json().catch(() => ({}))) as Partial<
        SongsResolveResponse & { duplicateUrls?: string[]; error?: string }
      >;
      if (!res.ok || !Array.isArray(data.tracks)) {
        setProposalMessage({
          type: 'err',
          text: data.error || 'Не вдалося розпізнати посилання SoundCloud.',
        });
        return;
      }

      const duplicateSet = new Set(
        (data.duplicateUrls || []).map((u) => canonicalSongClientUrl(u))
      );
      const selectableIds = new Set(
        data.tracks
          .filter((t) => !duplicateSet.has(canonicalSongClientUrl(t.soundcloudUrl)))
          .map((t) => t.id || t.soundcloudUrl)
      );
      setProposalResolveResult(data as SongsResolveResponse & { duplicateUrls?: string[] });
      setSelectedProposalIds(selectableIds);
    } catch {
      setProposalMessage({
        type: 'err',
        text: 'Помилка мережі під час перевірки посилання SoundCloud.',
      });
    } finally {
      setResolvingProposal(false);
    }
  };

  const handleToggleProposalTrack = (trackKey: string) => {
    setSelectedProposalIds((prev) => {
      const next = new Set(prev);
      if (next.has(trackKey)) next.delete(trackKey);
      else next.add(trackKey);
      return next;
    });
  };

  const handleSubmitProposal = async () => {
    if (!guestUser) {
      onOpenAuthModal();
      return;
    }
    if (submittingProposal || resolvingProposal) return;

    const cleanUrl = proposeUrl.trim();
    const tracksToSend = proposalResolveResult
      ? proposalResolveResult.tracks.filter((t) =>
          selectedProposalIds.has(t.id || t.soundcloudUrl)
        )
      : [];

    if (!proposalResolveResult && !cleanUrl) {
      setProposalMessage({
        type: 'err',
        text: 'Вставте посилання на трек або плейлист SoundCloud.',
      });
      return;
    }
    if (proposalResolveResult && tracksToSend.length === 0) {
      setProposalMessage({
        type: 'err',
        text: 'Оберіть хоча б одну нову пісню для пропозиції.',
      });
      return;
    }

    setSubmittingProposal(true);
    setProposalMessage(null);
    triggerHapticFeedback(14);

    try {
      const payload = proposalResolveResult
        ? {
            tracks: tracksToSend,
            ...(proposeNote.trim() ? { note: proposeNote.trim() } : {}),
          }
        : {
            url: cleanUrl,
            ...(proposeNote.trim() ? { note: proposeNote.trim() } : {}),
          };

      let res = await fetch('/api/songs/submissions', {
        method: 'POST',
        headers: await buildAuthHeaders(true, false),
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      if (res.status === 401 && getGuestToken) {
        res = await fetch('/api/songs/submissions', {
          method: 'POST',
          headers: await buildAuthHeaders(true, true),
          credentials: 'include',
          body: JSON.stringify(payload),
        });
      }
      const data = (await res.json().catch(() => ({}))) as {
        added?: number;
        skippedDuplicates?: number;
        submissions?: SongSubmission[];
        error?: string;
      };
      if (!res.ok) {
        setProposalMessage({
          type: 'err',
          text: data.error || 'Не вдалося надіслати пропозицію пісні.',
        });
        return;
      }

      const addedSubs = Array.isArray(data.submissions) ? data.submissions : [];
      onUpdateSubmissions((prev) => {
        const next = [...addedSubs, ...prev];
        songsCache.submissions[cacheUidKey] = next;
        return next;
      });
      setProposeUrl('');
      setProposeNote('');
      setProposalResolveResult(null);
      setSelectedProposalIds(new Set());
      const addedCount = data.added ?? addedSubs.length;
      setProposalMessage({
        type: 'ok',
        text:
          addedCount === 1
            ? 'Пісню надіслано на розгляд автора!'
            : `Надіслано пісень на розгляд: ${addedCount}!`,
      });
    } catch {
      setProposalMessage({
        type: 'err',
        text: 'Помилка мережі під час надсилання пропозиції.',
      });
    } finally {
      setSubmittingProposal(false);
    }
  };

  const handleDeleteMySubmission = async (subId: string) => {
    if (!guestUser || deletingSubmissionId) return;
    setDeletingSubmissionId(subId);
    triggerHapticFeedback(10);
    try {
      let res = await fetch(`/api/songs/submissions/${encodeURIComponent(subId)}`, {
        method: 'DELETE',
        headers: await buildAuthHeaders(false, false),
        credentials: 'include',
      });
      if (res.status === 401 && getGuestToken) {
        res = await fetch(`/api/songs/submissions/${encodeURIComponent(subId)}`, {
          method: 'DELETE',
          headers: await buildAuthHeaders(false, true),
          credentials: 'include',
        });
      }
      if (!res.ok) return;
      onUpdateSubmissions((prev) => {
        const next = prev.filter((s) => s.id !== subId);
        songsCache.submissions[cacheUidKey] = next;
        return next;
      });
    } catch {
      // Ignore transient delete error
    } finally {
      setDeletingSubmissionId(null);
    }
  };

  const handleClearRejectedSubmissions = async () => {
    if (!guestUser || clearingRejectedSubs) return;
    setClearingRejectedSubs(true);
    triggerHapticFeedback(10);
    try {
      let res = await fetch('/api/songs/my-submissions/rejected', {
        method: 'DELETE',
        headers: await buildAuthHeaders(false, false),
        credentials: 'include',
      });
      if (res.status === 401 && getGuestToken) {
        res = await fetch('/api/songs/my-submissions/rejected', {
          method: 'DELETE',
          headers: await buildAuthHeaders(false, true),
          credentials: 'include',
        });
      }
      if (!res.ok) return;
      onUpdateSubmissions((prev) => {
        const next = prev.filter((s) => s.status !== 'rejected');
        songsCache.submissions[cacheUidKey] = next;
        return next;
      });
    } catch {
      // Ignore transient clear error
    } finally {
      setClearingRejectedSubs(false);
    }
  };

  return (
    <div className="space-y-5">
      {!guestUser ? (
        <div className="py-10 px-4 text-center space-y-3 rounded-2xl bg-paper-warm/45 dark:bg-white/[0.03] border border-ink/8 dark:border-white/8">
          <Music className="w-8 h-8 mx-auto text-ink-muted/60 dark:text-parchment/50 stroke-[1.5]" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-pine-night dark:text-cream">
              Запропонуйте пісню зі SoundCloud
            </p>
            <p className="text-xs text-ink-muted dark:text-parchment/70 max-w-sm mx-auto">
              Увійдіть через Google, щоб пропонувати треки або плейлисти до розділу «Усі» та бачити статус розгляду.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenAuthModal}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-pine dark:bg-silver text-white dark:text-night text-xs font-semibold hover:opacity-95 transition-opacity cursor-pointer"
          >
            <span>Увійти</span>
          </button>
        </div>
      ) : (
        <>
          {/* Propose SoundCloud track/playlist form */}
          <div className="rounded-2xl bg-paper-warm/50 dark:bg-white/[0.03] border border-ink/10 dark:border-white/10 p-3.5 sm:p-4 space-y-3">
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-pine-night dark:text-cream">
                Запропонувати пісню зі SoundCloud до розділу «Усі»
              </p>
              <p className="text-xs text-ink-muted dark:text-parchment/65">
                Вставте посилання на трек або публічний плейлист SoundCloud. Після схвалення автором пісня зʼявиться у списку «Усі».
              </p>
            </div>

            <form onSubmit={(e) => void handleResolveProposal(e)} className="space-y-2.5">
              <div className="flex flex-wrap sm:flex-nowrap gap-2">
                <input
                  type="url"
                  value={proposeUrl}
                  onChange={(e) => {
                    setProposeUrl(e.target.value);
                    if (proposalResolveResult) {
                      setProposalResolveResult(null);
                      setSelectedProposalIds(new Set());
                    }
                  }}
                  placeholder="https://soundcloud.com/artist/track"
                  required
                  disabled={resolvingProposal || submittingProposal}
                  className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-white/85 dark:bg-night-deep border border-ink/12 dark:border-white/12 text-xs text-pine-night dark:text-cream placeholder:text-ink-muted/50 focus:outline-none focus:ring-2 focus:ring-pine/25"
                />
                <button
                  type="submit"
                  disabled={resolvingProposal || submittingProposal || !proposeUrl.trim()}
                  className="px-3.5 py-2 rounded-xl bg-ink/[0.07] dark:bg-white/[0.1] hover:bg-ink/[0.12] dark:hover:bg-white/[0.16] text-pine-night dark:text-cream text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                >
                  {resolvingProposal ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Перевірка...</span>
                    </>
                  ) : (
                    <span>Перевірити</span>
                  )}
                </button>
              </div>

              <input
                type="text"
                value={proposeNote}
                onChange={(e) => setProposeNote(e.target.value)}
                maxLength={500}
                placeholder="Коментар автору (необовʼязково)..."
                disabled={submittingProposal}
                className="w-full px-3 py-2 rounded-xl bg-white/85 dark:bg-night-deep border border-ink/10 dark:border-white/10 text-xs text-pine-night dark:text-cream placeholder:text-ink-muted/50 focus:outline-none focus:ring-2 focus:ring-pine/25"
              />
            </form>

            {proposalResolveResult && (
              <div className="pt-2 border-t border-ink/10 dark:border-white/10 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium text-pine-night dark:text-cream">
                    {proposalResolveResult.kind === 'playlist'
                      ? `Плейлист${proposalResolveResult.playlistTitle ? `: ${proposalResolveResult.playlistTitle}` : ''} · знайдено ${proposalResolveResult.tracks.length}`
                      : 'Знайдено трек SoundCloud'}
                  </p>
                  <button
                    type="button"
                    disabled={submittingProposal || selectedProposalIds.size === 0}
                    onClick={() => void handleSubmitProposal()}
                    className="px-3.5 py-1.5 rounded-xl bg-pine dark:bg-silver text-white dark:text-night text-xs font-semibold hover:opacity-95 transition-opacity inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {submittingProposal ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {submittingProposal
                        ? 'Надсилання...'
                        : `Запропонувати (${selectedProposalIds.size})`}
                    </span>
                  </button>
                </div>

                <div className="max-h-52 overflow-y-auto space-y-1.5 pr-0.5">
                  {proposalResolveResult.tracks.map((track) => {
                    const trackKey = track.id || track.soundcloudUrl;
                    const isDup = Boolean(
                      proposalResolveResult.duplicateUrls?.some(
                        (u) => canonicalSongClientUrl(u) === canonicalSongClientUrl(track.soundcloudUrl)
                      )
                    );
                    const isChecked = !isDup && selectedProposalIds.has(trackKey);
                    return (
                      <div
                        key={trackKey}
                        onClick={() => {
                          if (!isDup) handleToggleProposalTrack(trackKey);
                        }}
                        className={`flex items-center justify-between gap-2.5 p-2 rounded-xl border text-xs transition-colors ${
                          isDup
                            ? 'bg-black/[0.03] dark:bg-white/[0.03] border-ink/8 dark:border-white/8 text-ink-muted/60 dark:text-parchment/45 cursor-not-allowed'
                            : isChecked
                              ? 'bg-amber-500/10 dark:bg-amber-400/12 border-amber-500/35 text-pine-night dark:text-cream cursor-pointer'
                              : 'bg-white/70 dark:bg-night-deep border-ink/10 dark:border-white/10 text-ink-muted dark:text-parchment/75 cursor-pointer'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={isDup}
                            onChange={() => {
                              if (!isDup) handleToggleProposalTrack(trackKey);
                            }}
                            className="rounded border-ink/20 accent-amber-600 cursor-pointer disabled:cursor-not-allowed"
                          />
                          <span className="truncate font-medium flex-1">{track.title}</span>
                          <span className="truncate max-w-[30%] opacity-75">
                            {track.artist}
                          </span>
                        </div>
                        {isDup && (
                          <span className="text-[11px] font-medium shrink-0 text-ink-muted dark:text-parchment/55">
                            Вже є / на розгляді
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {!proposalResolveResult && (
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={submittingProposal || resolvingProposal || !proposeUrl.trim()}
                  onClick={() => void handleSubmitProposal()}
                  className="px-4 py-2 rounded-xl bg-pine dark:bg-silver text-white dark:text-night text-xs font-semibold hover:opacity-95 transition-opacity inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {submittingProposal ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{submittingProposal ? 'Надсилання...' : 'Запропонувати'}</span>
                </button>
              </div>
            )}

            {proposalMessage && (
              <p
                className={`text-xs font-medium ${
                  proposalMessage.type === 'ok'
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-rose-700 dark:text-rose-300'
                }`}
              >
                {proposalMessage.text}
              </p>
            )}
          </div>

          {/* User's own submitted songs & statuses */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-pine-night dark:text-cream">
                Мої пропозиції ({mySubmissions.length})
              </p>
              <div className="flex items-center gap-2">
                {mySubmissions.some((s) => s.status === 'rejected') && (
                  <button
                    type="button"
                    disabled={clearingRejectedSubs}
                    onClick={() => void handleClearRejectedSubmissions()}
                    className="text-xs font-medium text-ink-muted dark:text-parchment/70 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Очистити відхилені
                  </button>
                )}
                <button
                  type="button"
                  disabled={loading}
                  onClick={onRefresh}
                  title="Оновити статус"
                  aria-label="Оновити мої пропозиції"
                  className="p-1 text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-cream transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {loading && mySubmissions.length === 0 ? (
              <div className="py-6 text-center text-xs text-ink-muted dark:text-parchment/70 animate-pulse">
                Завантаження пропозицій...
              </div>
            ) : error && mySubmissions.length === 0 ? (
              <p className="text-xs text-rose-700 dark:text-rose-300">{error}</p>
            ) : mySubmissions.length === 0 ? (
              <p className="py-6 text-center text-xs text-ink-muted dark:text-parchment/65">
                Ви ще не пропонували пісень. Вставте посилання SoundCloud вище, щоб поділитися треком.
              </p>
            ) : (
              <div className="space-y-2">
                {mySubmissions.map((sub) => {
                  const playableSong: Song = {
                    id: sub.publishedSongId || sub.id,
                    title: sub.title,
                    artist: sub.artist,
                    soundcloudUrl: sub.soundcloudUrl,
                    embedTargetUrl: sub.embedTargetUrl || sub.soundcloudUrl,
                    ...(sub.artworkUrl ? { artworkUrl: sub.artworkUrl } : {}),
                    addedAt: sub.createdAt,
                    likesCount: 0,
                  };
                  const playing = isCurrentPlaying(playableSong.id);
                  return (
                    <div
                      key={sub.id}
                      className="p-2.5 sm:p-3 rounded-xl bg-paper-warm/40 dark:bg-white/[0.03] border border-ink/8 dark:border-white/8 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2.5">
                        <div
                          onClick={() => {
                            const playlist =
                              playableSubmissions.length > 1
                                ? playableSubmissions
                                : buildContinuousSongPlaylist(playableSong, guestUser?.uid);
                            onPlaySongCard(playableSong, playlist);
                            if (playlist.length <= 1) {
                              void resolveContinuousSongPlaylist(playableSong, guestUser?.uid).then(
                                (expanded) => {
                                  if (expanded.length > 1) {
                                    syncExpandActiveSongPlaylist(playableSong.id, expanded);
                                  }
                                }
                              );
                            }
                          }}
                          className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer group"
                        >
                          <div className="relative w-9 h-9 rounded-lg bg-ink/[0.06] dark:bg-night-deep overflow-hidden flex items-center justify-center shrink-0">
                            {sub.artworkUrl ? (
                              <img
                                src={sub.artworkUrl}
                                alt=""
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <Music className="w-4 h-4 text-ink-muted/65 dark:text-parchment/60" />
                            )}
                            <div
                              className={`absolute inset-0 flex items-center justify-center bg-black/35 transition-opacity ${
                                playing ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                              }`}
                            >
                              {playing ? (
                                <Pause className="w-3.5 h-3.5 text-white fill-current" />
                              ) : (
                                <Play className="w-3.5 h-3.5 text-white fill-current ml-0.5" />
                              )}
                            </div>
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-pine-night dark:text-cream truncate">
                              {sub.title}
                            </p>
                            <p className="text-xs text-ink-muted dark:text-parchment/70 truncate">
                              {sub.artist}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${
                              sub.status === 'approved'
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : sub.status === 'rejected'
                                  ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                  : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            {sub.status === 'approved'
                              ? 'Додано в «Усі»'
                              : sub.status === 'rejected'
                                ? 'Відхилено'
                                : 'На розгляді'}
                          </span>
                          <a
                            href={sub.soundcloudUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Відкрити на SoundCloud"
                            className="w-7 h-7 flex items-center justify-center text-ink-muted dark:text-parchment/65 hover:text-pine-night dark:hover:text-cream transition-colors"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                          {sub.status !== 'approved' && (
                            <button
                              type="button"
                              disabled={deletingSubmissionId === sub.id}
                              onClick={() => void handleDeleteMySubmission(sub.id)}
                              title={sub.status === 'pending' ? 'Скасувати' : 'Видалити'}
                              aria-label="Видалити пропозицію"
                              className="w-7 h-7 flex items-center justify-center text-ink-muted dark:text-parchment/65 hover:text-rose-500 transition-colors cursor-pointer disabled:opacity-50"
                            >
                              {deletingSubmissionId === sub.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                        </div>
                      </div>

                      {sub.note && (
                        <p className="text-xs text-ink-muted dark:text-parchment/70 pl-11 break-words">
                          Ваш коментар: {sub.note}
                        </p>
                      )}
                      {sub.moderationNote && (
                        <p className="text-xs text-pine-night dark:text-parchment/90 pl-11 italic break-words">
                          Відповідь автора: «{sub.moderationNote}»
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
