import { memo, useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Music,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ResolvedSongTrack,
  Song,
  SongsResolveResponse,
  SongSubmission,
} from '../../types.ts';
import { triggerHapticFeedback } from '../../utils/haptics.ts';
import { invalidateSongsCache } from '../SongsWindow.tsx';

interface StudioSongsTabProps {
  getAdminToken: () => Promise<string | null>;
  onCatalogUpdated: () => void;
  songSubmissions?: SongSubmission[];
  onSongSubmissionsChange?: (next: SongSubmission[]) => void;
}

export const StudioSongsTab = memo(function StudioSongsTab({
  getAdminToken,
  onCatalogUpdated,
  songSubmissions: initialSubmissions,
  onSongSubmissionsChange,
}: StudioSongsTabProps) {
  const [songs, setSongs] = useState<Song[]>([]);
  const [submissions, setSubmissions] = useState<SongSubmission[]>(
    () => initialSubmissions ?? []
  );
  const [moderationNotes, setModerationNotes] = useState<Record<string, string>>({});
  const [moderatingId, setModeratingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [inputUrl, setInputUrl] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolveResult, setResolveResult] = useState<SongsResolveResponse | null>(null);
  const [selectedTrackIds, setSelectedTrackIds] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (Array.isArray(initialSubmissions)) {
      setSubmissions(initialSubmissions);
    }
  }, [initialSubmissions]);

  const updateSubmissionsState = useCallback(
    (updater: (prev: SongSubmission[]) => SongSubmission[]) => {
      setSubmissions((prev) => {
        const next = updater(prev);
        onSongSubmissionsChange?.(next);
        return next;
      });
    },
    [onSongSubmissionsChange]
  );

  const fetchAdminSongs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = await getAdminToken().catch(() => null);
      const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      const [songsRes, subsRes] = await Promise.all([
        fetch('/api/songs?limit=100&sort=new', { headers: authHeaders }),
        token
          ? fetch('/api/author/song-submissions', { headers: authHeaders })
          : Promise.resolve(null),
      ]);
      if (!songsRes.ok) throw new Error('Failed to fetch songs');
      const data = (await songsRes.json()) as { songs: Song[] };
      setSongs(data.songs || []);
      if (subsRes && subsRes.ok) {
        const subsData = (await subsRes.json()) as { submissions?: SongSubmission[] };
        if (Array.isArray(subsData.submissions)) {
          setSubmissions(subsData.submissions);
          onSongSubmissionsChange?.(subsData.submissions);
        }
      }
    } catch {
      setError('Не вдалося завантажити пісні.');
    } finally {
      setLoading(false);
    }
  }, [getAdminToken, onSongSubmissionsChange]);

  useEffect(() => {
    void fetchAdminSongs();
  }, [fetchAdminSongs]);

  const handleResolve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputUrl.trim()) return;
    setResolving(true);
    setResolveResult(null);
    setError(null);
    setSuccessMessage(null);
    triggerHapticFeedback(12);

    try {
      const token = await getAdminToken().catch(() => null);
      const res = await fetch('/api/author/songs/resolve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ url: inputUrl.trim() }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Не вдалося розпізнати посилання SoundCloud.');
      }
      const data = (await res.json()) as SongsResolveResponse;
      setResolveResult(data);
      setSelectedTrackIds(new Set(data.tracks.map((t: ResolvedSongTrack) => t.id || t.soundcloudUrl)));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Помилка розпізнавання посилання.');
    } finally {
      setResolving(false);
    }
  };

  const handleToggleSelectTrack = (trackId: string) => {
    setSelectedTrackIds((prev) => {
      const next = new Set(prev);
      if (next.has(trackId)) {
        next.delete(trackId);
      } else {
        next.add(trackId);
      }
      return next;
    });
  };

  const handleAddSelectedTracks = async () => {
    if (!resolveResult || selectedTrackIds.size === 0) return;
    setAdding(true);
    setError(null);
    setSuccessMessage(null);
    triggerHapticFeedback(15);

    try {
      const tracksToAdd = resolveResult.tracks.filter((t: ResolvedSongTrack) =>
        selectedTrackIds.has(t.id || t.soundcloudUrl)
      );
      const token = await getAdminToken().catch(() => null);
      const res = await fetch('/api/author/songs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          soundcloudUrl: resolveResult.soundcloudUrl,
          tracks: tracksToAdd,
        }),
      });

      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Не вдалося додати пісні в каталог.');
      }

      const data = (await res.json()) as { added: number };
      setSuccessMessage(`Успішно додано нових пісень: ${data.added}!`);
      setResolveResult(null);
      setInputUrl('');
      setSelectedTrackIds(new Set());
      await fetchAdminSongs();
      invalidateSongsCache();
      onCatalogUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Помилка додавання пісень.');
    } finally {
      setAdding(false);
    }
  };

  const handleDeleteSong = async (songId: string) => {
    if (!window.confirm('Видалити цю пісню з каталогу?')) return;
    setDeletingId(songId);
    setError(null);
    triggerHapticFeedback(14);

    try {
      const token = await getAdminToken().catch(() => null);
      const res = await fetch(`/api/author/songs/${encodeURIComponent(songId)}`, {
        method: 'DELETE',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Не вдалося видалити пісню.');

      setSongs((prev) => prev.filter((s) => s.id !== songId));
      invalidateSongsCache();
      onCatalogUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Помилка видалення.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleModerateSubmission = async (
    subId: string,
    action: 'approve' | 'reject' | 'delete'
  ) => {
    if (moderatingId) return;
    setModeratingId(subId);
    setError(null);
    setSuccessMessage(null);
    triggerHapticFeedback(14);

    try {
      const token = await getAdminToken().catch(() => null);
      if (!token) {
        throw new Error('Сесія адміністратора закінчилась.');
      }
      const note = (moderationNotes[subId] || '').trim();

      if (action === 'delete') {
        const res = await fetch(`/api/author/song-submissions/${encodeURIComponent(subId)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errData.error || 'Не вдалося видалити заявку.');
        }
        updateSubmissionsState((prev) => prev.filter((s) => s.id !== subId));
        window.dispatchEvent(new CustomEvent('dankiv:refresh-notifications'));
        return;
      }

      const res = await fetch(
        `/api/author/song-submissions/${encodeURIComponent(subId)}/${action}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ ...(note ? { moderationNote: note } : {}) }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        submission?: SongSubmission;
        song?: Song;
        error?: string;
      };
      if (!res.ok || !data.submission) {
        throw new Error(data.error || 'Не вдалося оновити статус пропозиції.');
      }

      updateSubmissionsState((prev) =>
        prev.map((s) => (s.id === subId ? data.submission! : s))
      );
      setModerationNotes((prev) => {
        const next = { ...prev };
        delete next[subId];
        return next;
      });
      if (action === 'approve') {
        setSuccessMessage(`Пісню «${data.submission.title}» схвалено та додано в «Усі»!`);
        invalidateSongsCache();
        await fetchAdminSongs();
        onCatalogUpdated();
      } else {
        setSuccessMessage(`Пропозицію «${data.submission.title}» відхилено.`);
      }
      window.dispatchEvent(new CustomEvent('dankiv:refresh-notifications'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Помилка модерації.');
    } finally {
      setModeratingId(null);
    }
  };

  const pendingSubmissionsCount = submissions.filter((s) => s.status === 'pending').length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-base font-bold text-pine-night dark:text-cream">
            Керування піснями (SoundCloud)
          </h3>
          <p className="text-xs text-ink-muted dark:text-parchment/70">
            Додавайте треки або плейлисти SoundCloud за посиланням. Метадані та відтворення оновлюються автоматично.
          </p>
        </div>
        <div className="w-8 h-8 rounded-xl bg-amber-500/12 dark:bg-amber-400/10 border border-amber-500/20 flex items-center justify-center text-amber-700 dark:text-amber-300">
          <Music className="w-4 h-4" />
        </div>
      </div>

      {/* Add new song form */}
      <div className="p-4 rounded-2xl bg-paper-sand/50 dark:bg-night-card border border-ink/10 dark:border-white/10 space-y-4">
        <h4 className="text-xs font-bold text-pine-night dark:text-paper uppercase tracking-wider">
          Додати трек або плейлист
        </h4>
        <form onSubmit={(e) => void handleResolve(e)} className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-ink-muted dark:text-parchment/70 mb-1">
              Посилання SoundCloud (трек або публічний плейлист)
            </label>
            <div className="flex flex-wrap sm:flex-nowrap gap-2">
              <input
                type="url"
                value={inputUrl}
                onChange={(e) => setInputUrl(e.target.value)}
                placeholder="https://soundcloud.com/artist/track-name"
                required
                className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-paper dark:bg-night-deep border border-ink/12 dark:border-white/12 text-xs text-pine-night dark:text-cream placeholder:text-ink-muted/50 focus:outline-none focus:ring-2 focus:ring-amber-500/30"
              />
              <button
                type="submit"
                disabled={resolving || !inputUrl.trim()}
                className="px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-semibold text-xs inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
              >
                {resolving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Аналіз...</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-4 h-4" />
                    <span>Розпізнати</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </form>

        {/* Resolve preview results */}
        {resolveResult && (
          <div className="pt-3 border-t border-ink/10 dark:border-white/10 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-pine-night dark:text-cream">
                  {resolveResult.kind === 'playlist' ? 'Плейлист SoundCloud' : 'Трек SoundCloud'}
                  {resolveResult.playlistTitle ? `: ${resolveResult.playlistTitle}` : ''}
                </p>
                <p className="text-xs text-ink-muted dark:text-parchment/70">
                  Знайдено треків: {resolveResult.tracks.length}
                </p>
              </div>
              <button
                type="button"
                disabled={adding || selectedTrackIds.size === 0}
                onClick={() => void handleAddSelectedTracks()}
                className="px-4 py-2 rounded-xl bg-pine dark:bg-pine-light text-white dark:text-pine-night text-xs font-semibold hover:opacity-90 transition-opacity inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {adding ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Додавання...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Додати вибрані ({selectedTrackIds.size})</span>
                  </>
                )}
              </button>
            </div>

            <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
              {resolveResult.tracks.map((track: ResolvedSongTrack) => {
                const trackKey = track.id || track.soundcloudUrl;
                const isSelected = selectedTrackIds.has(trackKey);
                return (
                  <div
                    key={trackKey}
                    onClick={() => handleToggleSelectTrack(trackKey)}
                    className={`flex items-center justify-between gap-3 p-2 rounded-xl border text-xs cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-amber-500/10 dark:bg-amber-400/12 border-amber-500/40 text-pine-night dark:text-paper font-semibold'
                        : 'bg-paper dark:bg-night-deep border-ink/8 dark:border-white/8 text-ink-muted dark:text-parchment/70'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => handleToggleSelectTrack(trackKey)}
                        className="rounded border-ink/20 accent-amber-600 cursor-pointer"
                      />
                      <span className="truncate flex-1">{track.title}</span>
                      <span className="truncate max-w-[32%] text-xs opacity-75">{track.artist}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {successMessage && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-800 dark:text-emerald-200 text-xs font-medium flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
          <span>{successMessage}</span>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-800 dark:text-rose-200 text-xs font-medium flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {/* Proposed songs from readers */}
      {submissions.length > 0 && (
        <div className="p-4 rounded-2xl bg-paper-sand/45 dark:bg-night-card border border-ink/10 dark:border-white/10 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h4 className="text-xs font-bold text-pine-night dark:text-paper uppercase tracking-wider">
                Запропоновані пісні ({submissions.length})
              </h4>
              {pendingSubmissionsCount > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-red-700 text-white tabular-nums">
                  {pendingSubmissionsCount} нових
                </span>
              )}
            </div>
          </div>

          <div className="space-y-2.5 max-h-[360px] overflow-y-auto pr-1">
            {submissions.map((sub) => {
              const isBusy = moderatingId === sub.id;
              return (
                <div
                  key={sub.id}
                  className="p-3 rounded-xl bg-paper dark:bg-night-deep border border-ink/10 dark:border-white/10 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <div className="w-9 h-9 rounded-lg bg-ink/[0.06] dark:bg-night-card border border-ink/10 dark:border-white/10 overflow-hidden flex items-center justify-center shrink-0">
                        {sub.artworkUrl ? (
                          <img
                            src={sub.artworkUrl}
                            alt=""
                            width="36"
                            height="36"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Music className="w-4 h-4 text-ink-muted dark:text-parchment/60" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-pine-night dark:text-paper truncate">
                          {sub.title}
                        </p>
                        <p className="text-xs text-ink-muted dark:text-parchment/70 truncate">
                          {sub.artist} · від {sub.authorName || 'Слухача'}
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
                          ? 'Схвалено'
                          : sub.status === 'rejected'
                            ? 'Відхилено'
                            : 'На розгляді'}
                      </span>
                      <a
                        href={sub.soundcloudUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Відкрити на SoundCloud"
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10 transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleModerateSubmission(sub.id, 'delete')}
                        title="Видалити заявку"
                        aria-label="Видалити заявку"
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {sub.note && (
                    <p className="text-xs text-ink-muted dark:text-parchment/80 bg-paper-sand/50 dark:bg-night-card px-2.5 py-1.5 rounded-lg break-words">
                      Коментар: {sub.note}
                    </p>
                  )}

                  {sub.status === 'pending' ? (
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                      <input
                        type="text"
                        value={moderationNotes[sub.id] || ''}
                        onChange={(e) =>
                          setModerationNotes((prev) => ({
                            ...prev,
                            [sub.id]: e.target.value,
                          }))
                        }
                        maxLength={500}
                        placeholder="Коментар користувачу (необовʼязково)..."
                        disabled={isBusy}
                        className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-lg bg-paper-sand/40 dark:bg-night-card border border-ink/10 dark:border-white/10 text-xs text-pine-night dark:text-cream placeholder:text-ink-muted/50 focus:outline-none"
                      />
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleModerateSubmission(sub.id, 'approve')}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Check className="w-3.5 h-3.5" />
                          )}
                          <span>Схвалити в «Усі»</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleModerateSubmission(sub.id, 'reject')}
                          className="px-3 py-1.5 rounded-lg bg-rose-600/12 hover:bg-rose-600/20 text-rose-700 dark:text-rose-300 text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>Відхилити</span>
                        </button>
                      </div>
                    </div>
                  ) : sub.moderationNote ? (
                    <p className="text-xs text-ink-muted dark:text-parchment/75 italic break-words">
                      Відповідь: «{sub.moderationNote}»
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Current catalog songs list */}
      <div className="space-y-3">
        <h4 className="text-xs font-bold text-pine-night dark:text-paper uppercase tracking-wider">
          Пісні в каталозі ({songs.length})
        </h4>

        {loading ? (
          <div className="py-10 text-center text-xs text-ink-muted dark:text-parchment/70 animate-pulse">
            Завантаження списку пісень...
          </div>
        ) : songs.length === 0 ? (
          <div className="py-12 text-center text-xs text-ink-muted dark:text-parchment/70 bg-paper-sand/30 dark:bg-night-card rounded-2xl border border-dashed border-ink/10 dark:border-white/10">
            У каталозі поки немає жодної пісні. Додайте першу за допомогою посилання вище.
          </div>
        ) : (
          <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
            {songs.map((song) => (
              <div
                key={song.id}
                className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-paper dark:bg-night-card border border-ink/10 dark:border-white/10"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="w-9 h-9 rounded-xl bg-ink/[0.06] dark:bg-night-deep border border-ink/10 dark:border-white/10 overflow-hidden flex items-center justify-center shrink-0">
                    {song.artworkUrl ? (
                      <img src={song.artworkUrl} alt="" width="36" height="36" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                    ) : (
                      <Music className="w-4 h-4 text-ink-muted dark:text-parchment/60" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs sm:text-[13px] font-semibold text-pine-night dark:text-paper truncate">
                      {song.title}
                    </p>
                    <p className="text-xs text-ink-muted dark:text-parchment/70 truncate">
                      {song.artist} · Вподобань: {song.likesCount}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <a
                    href={song.soundcloudUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Відкрити на SoundCloud"
                    className="w-8 h-8 rounded-xl flex items-center justify-center text-ink-muted dark:text-parchment/70 hover:text-pine-night dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10 transition-colors"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                  <button
                    type="button"
                    disabled={deletingId === song.id}
                    onClick={() => void handleDeleteSong(song.id)}
                    title="Видалити пісню"
                    aria-label="Видалити пісню"
                    className="w-8 h-8 rounded-xl flex items-center justify-center text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {deletingId === song.id ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Trash2 className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
