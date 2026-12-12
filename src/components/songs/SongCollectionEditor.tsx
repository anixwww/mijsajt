import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ImagePlus,
  Loader2,
  Music,
  X,
} from 'lucide-react';
import type {
  ResolvedSongTrack,
  SongCollection,
  SongsResolveResponse,
} from '../../types.ts';
import { triggerHapticFeedback } from '../../utils/haptics.ts';
import { readImageAsOptimizedDataUrl } from '../../utils/imageUpload.ts';

interface SongCollectionEditorProps {
  mode: 'create' | 'edit';
  initialCollection: SongCollection | null;
  getAdminToken?: () => Promise<string | null>;
  onClose: () => void;
  onSaved: (payload: {
    isEdit: boolean;
    collection: SongCollection;
    collections?: SongCollection[];
  }) => void;
}

export function SongCollectionEditor({
  mode,
  initialCollection,
  getAdminToken,
  onClose,
  onSaved,
}: SongCollectionEditorProps) {
  const [draftTitle, setDraftTitle] = useState('');
  const [draftText, setDraftText] = useState('');
  const [draftPhotos, setDraftPhotos] = useState<string[]>([]);
  const [draftTracks, setDraftTracks] = useState<ResolvedSongTrack[]>([]);
  const [scInput, setScInput] = useState('');
  const [photoUrlInput, setPhotoUrlInput] = useState('');
  const [resolvingSc, setResolvingSc] = useState(false);
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [savingCollection, setSavingCollection] = useState(false);
  const [editorMessage, setEditorMessage] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const photoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (mode === 'edit' && initialCollection) {
      setDraftTitle(initialCollection.title || '');
      setDraftText(initialCollection.text || '');
      setDraftPhotos([...(initialCollection.photos || [])]);
      setDraftTracks(
        (initialCollection.tracks || []).map((t) => ({
          id: t.id,
          title: t.title,
          artist: t.artist,
          soundcloudUrl: t.soundcloudUrl,
          embedTargetUrl: t.embedTargetUrl || t.soundcloudUrl,
          ...(t.artworkUrl ? { artworkUrl: t.artworkUrl } : {}),
          addedAt: t.addedAt,
        }))
      );
    } else {
      setDraftTitle('');
      setDraftText('');
      setDraftPhotos([]);
      setDraftTracks([]);
    }
    setScInput('');
    setPhotoUrlInput('');
    setEditorMessage(null);
  }, [mode, initialCollection]);

  const handlePhotoFilesChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const remainingSlots = Math.max(0, 12 - draftPhotos.length);
    const files = Array.from(fileList).slice(0, remainingSlots);
    e.target.value = '';
    if (files.length === 0) {
      setEditorMessage({ type: 'err', text: 'Можна додати до 12 фото.' });
      return;
    }

    setUploadingPhotos(true);
    setEditorMessage(null);
    try {
      const token = await getAdminToken?.();
      if (!token) {
        setEditorMessage({ type: 'err', text: 'Сесія адміністратора закінчилась.' });
        return;
      }

      const uploadedUrls: string[] = [];
      for (const file of files) {
        const dataUrl = await readImageAsOptimizedDataUrl(file);
        const res = await fetch('/api/author/upload-cover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ dataUrl }),
        });
        const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
        if (!res.ok || !data.url) {
          throw new Error(data.error || 'Не вдалося завантажити фото.');
        }
        uploadedUrls.push(data.url);
      }

      setDraftPhotos((prev) => Array.from(new Set([...prev, ...uploadedUrls])).slice(0, 12));
    } catch (err) {
      setEditorMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Не вдалося завантажити фото.',
      });
    } finally {
      setUploadingPhotos(false);
    }
  };

  const handleAddPhotoUrl = () => {
    const clean = photoUrlInput.trim();
    if (!clean) return;
    if (!/^(\/uploads\/[A-Za-z0-9._-]+|https:\/\/[^\s]+)$/i.test(clean)) {
      setEditorMessage({
        type: 'err',
        text: 'Вкажіть коректне HTTPS-посилання на фото або завантажте файл.',
      });
      return;
    }
    setDraftPhotos((prev) => Array.from(new Set([...prev, clean])).slice(0, 12));
    setPhotoUrlInput('');
    setEditorMessage(null);
  };

  const moveDraftPhoto = (idx: number, delta: -1 | 1) => {
    setDraftPhotos((prev) => {
      const nextIdx = idx + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const moveDraftTrack = (idx: number, delta: -1 | 1) => {
    setDraftTracks((prev) => {
      const nextIdx = idx + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const resolveSoundCloudInput = async (rawUrl: string): Promise<ResolvedSongTrack[] | null> => {
    const token = await getAdminToken?.();
    if (!token) {
      setEditorMessage({ type: 'err', text: 'Сесія адміністратора закінчилась.' });
      return null;
    }
    const res = await fetch('/api/author/songs/resolve', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ url: rawUrl }),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<SongsResolveResponse> & {
      error?: string;
    };
    if (!res.ok || !Array.isArray(data.tracks)) {
      setEditorMessage({
        type: 'err',
        text: data.error || 'Не вдалося розпізнати посилання SoundCloud.',
      });
      return null;
    }
    return data.tracks;
  };

  const handleImportSoundCloud = async () => {
    const trimmed = scInput.trim();
    if (!trimmed || resolvingSc) return;
    setResolvingSc(true);
    setEditorMessage(null);
    triggerHapticFeedback(10);
    try {
      const resolved = await resolveSoundCloudInput(trimmed);
      if (!resolved) return;
      setDraftTracks((prev) => {
        const existingUrls = new Set(prev.map((t) => t.soundcloudUrl.toLowerCase()));
        const uniqueNew = resolved.filter((t) => !existingUrls.has(t.soundcloudUrl.toLowerCase()));
        return [...prev, ...uniqueNew].slice(0, 50);
      });
      setScInput('');
    } catch {
      setEditorMessage({ type: 'err', text: 'Помилка мережі під час імпорту із SoundCloud.' });
    } finally {
      setResolvingSc(false);
    }
  };

  const handleSaveCollection = async () => {
    if (savingCollection || uploadingPhotos || resolvingSc) return;
    setSavingCollection(true);
    setEditorMessage(null);
    triggerHapticFeedback(14);

    try {
      let finalTracks = [...draftTracks];
      const pendingSc = scInput.trim();
      if (pendingSc) {
        const resolved = await resolveSoundCloudInput(pendingSc);
        if (!resolved) {
          setSavingCollection(false);
          return;
        }
        const existingUrls = new Set(finalTracks.map((t) => t.soundcloudUrl.toLowerCase()));
        const uniqueNew = resolved.filter((t) => !existingUrls.has(t.soundcloudUrl.toLowerCase()));
        finalTracks = [...finalTracks, ...uniqueNew].slice(0, 50);
      }

      const trimmedText = draftText.trim();
      if (!trimmedText && draftPhotos.length === 0 && finalTracks.length === 0) {
        setEditorMessage({ type: 'err', text: 'Додайте пісні SoundCloud, текст або фото.' });
        setSavingCollection(false);
        return;
      }

      const token = await getAdminToken?.();
      if (!token) {
        setEditorMessage({ type: 'err', text: 'Сесія адміністратора закінчилась.' });
        setSavingCollection(false);
        return;
      }

      const editingId = initialCollection?.id ?? null;
      const isEdit = mode === 'edit' && Boolean(editingId);
      const endpoint =
        isEdit && editingId
          ? `/api/author/song-collections/${encodeURIComponent(editingId)}`
          : '/api/author/song-collections';

      const res = await fetch(endpoint, {
        method: isEdit ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: draftTitle.trim(),
          text: trimmedText,
          photos: draftPhotos,
          tracks: finalTracks,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        collection?: SongCollection;
        collections?: SongCollection[];
      };

      if (!res.ok || !data.collection) {
        setEditorMessage({
          type: 'err',
          text: data.error || 'Не вдалося зберегти підбірку.',
        });
        setSavingCollection(false);
        return;
      }

      onSaved({
        isEdit,
        collection: data.collection,
        ...(Array.isArray(data.collections) ? { collections: data.collections } : {}),
      });
    } catch {
      setEditorMessage({ type: 'err', text: 'Помилка мережі під час збереження підбірки.' });
    } finally {
      setSavingCollection(false);
    }
  };

  return (
    <div className="rounded-2xl bg-paper-warm/95 dark:bg-night-panel p-4 sm:p-5 space-y-3.5 border border-ink/10 dark:border-white/12 shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-pine dark:text-silver">
          {mode === 'create' ? 'Нова підбірка' : 'Редагування підбірки'}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрити редактор"
          className="w-7 h-7 rounded-lg text-ink-muted dark:text-parchment/70 hover:text-ink dark:hover:text-paper hover:bg-ink/[0.06] dark:hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <input
        type="text"
        value={draftTitle}
        onChange={(e) => setDraftTitle(e.target.value)}
        maxLength={160}
        placeholder="Назва підбірки (необовʼязково)..."
        className="w-full rounded-xl bg-white/80 dark:bg-night-deep px-3 py-2 text-xs font-semibold text-ink dark:text-cream placeholder:text-ink-subtle dark:placeholder:text-parchment/45 border border-ink/10 dark:border-white/10 focus:outline-none focus:ring-2 focus:ring-pine/25"
      />

      <textarea
        rows={3}
        value={draftText}
        onChange={(e) => setDraftText(e.target.value)}
        maxLength={6000}
        placeholder="Текст до підбірки..."
        className="w-full rounded-xl bg-white/80 dark:bg-night-deep px-3 py-2.5 text-xs sm:text-[13px] leading-relaxed text-ink dark:text-cream placeholder:text-ink-subtle dark:placeholder:text-parchment/45 border border-ink/10 dark:border-white/10 resize-y focus:outline-none focus:ring-2 focus:ring-pine/25"
      />

      {/* Photos Upload & List */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={photoInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            onChange={(e) => void handlePhotoFilesChange(e)}
            className="hidden"
          />
          <button
            type="button"
            disabled={uploadingPhotos || draftPhotos.length >= 12}
            onClick={() => photoInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-ink/[0.06] dark:bg-white/[0.08] hover:bg-ink/[0.1] dark:hover:bg-white/[0.14] text-xs font-medium text-ink dark:text-cream transition-colors cursor-pointer disabled:opacity-50"
          >
            {uploadingPhotos ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ImagePlus className="w-3.5 h-3.5" />
            )}
            <span>Додати фото</span>
          </button>

          <div className="flex flex-1 min-w-[160px] items-center gap-1.5">
            <input
              type="url"
              value={photoUrlInput}
              onChange={(e) => setPhotoUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddPhotoUrl();
                }
              }}
              placeholder="або HTTPS URL фото..."
              className="flex-1 rounded-xl bg-white/80 dark:bg-night-deep px-2.5 py-1.5 text-xs text-ink dark:text-cream placeholder:text-ink-subtle dark:placeholder:text-parchment/45 border border-ink/10 dark:border-white/10 focus:outline-none"
            />
            {photoUrlInput.trim() && (
              <button
                type="button"
                onClick={handleAddPhotoUrl}
                className="px-2.5 py-1.5 rounded-xl bg-pine dark:bg-night-soft text-white text-xs font-semibold cursor-pointer"
              >
                +
              </button>
            )}
          </div>
        </div>

        {draftPhotos.length > 0 && (
          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
            {draftPhotos.map((src, idx) => (
              <div
                key={`${src}-${idx}`}
                className="group relative aspect-square rounded-xl overflow-hidden bg-black/10"
              >
                <img
                  src={src}
                  alt=""
                  width="400"
                  height="400"
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-x-1 bottom-1 flex items-center justify-between gap-1 opacity-95 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                  <div className="flex items-center gap-0.5">
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() => moveDraftPhoto(idx, -1)}
                        aria-label="Перемістити вліво"
                        className="w-6 h-6 rounded bg-black/65 text-white flex items-center justify-center cursor-pointer"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {idx < draftPhotos.length - 1 && (
                      <button
                        type="button"
                        onClick={() => moveDraftPhoto(idx, 1)}
                        aria-label="Перемістити вправо"
                        className="w-6 h-6 rounded bg-black/65 text-white flex items-center justify-center cursor-pointer"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftPhotos((prev) => prev.filter((_, i) => i !== idx))
                    }
                    aria-label="Прибрати фото"
                    className="w-6 h-6 rounded bg-rose-700 text-white flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* SoundCloud Tracks Import */}
      <div className="space-y-2">
        <div className="flex gap-2">
          <input
            type="url"
            value={scInput}
            onChange={(e) => setScInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleImportSoundCloud();
              }
            }}
            placeholder="https://soundcloud.com/... (трек або плейлист)"
            disabled={resolvingSc}
            className="flex-1 rounded-xl bg-white/80 dark:bg-night-deep px-3 py-2 font-mono text-xs text-ink dark:text-cream placeholder:text-ink-subtle dark:placeholder:text-parchment/45 border border-ink/10 dark:border-white/10 focus:outline-none"
          />
          <button
            type="button"
            disabled={resolvingSc || !scInput.trim()}
            onClick={() => void handleImportSoundCloud()}
            className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0 transition-colors"
          >
            {resolvingSc && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Імпорт</span>
          </button>
        </div>

        {draftTracks.length > 0 && (
          <div className="rounded-xl bg-white/60 dark:bg-night-deep/75 divide-y divide-black/5 dark:divide-white/8 overflow-hidden border border-ink/8 dark:border-white/8">
            {draftTracks.map((track, idx) => (
              <div
                key={`${track.soundcloudUrl}-${idx}`}
                className="flex items-center gap-2.5 px-3 py-2"
              >
                <div className="w-8 h-8 rounded-lg bg-ink/[0.06] dark:bg-night-elevated overflow-hidden flex items-center justify-center shrink-0">
                  {track.artworkUrl ? (
                    <img
                      src={track.artworkUrl}
                      alt=""
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Music className="w-3.5 h-3.5 text-ink-muted dark:text-parchment/60" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-ink dark:text-cream truncate">
                    {track.title}
                  </p>
                  <p className="text-xs text-ink-muted dark:text-parchment/65 truncate">
                    {track.artist}
                  </p>
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  {idx > 0 && (
                    <button
                      type="button"
                      onClick={() => moveDraftTrack(idx, -1)}
                      aria-label="Вгору"
                      className="p-1 rounded text-ink-muted hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {idx < draftTracks.length - 1 && (
                    <button
                      type="button"
                      onClick={() => moveDraftTrack(idx, 1)}
                      aria-label="Вниз"
                      className="p-1 rounded text-ink-muted hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setDraftTracks((prev) => prev.filter((_, i) => i !== idx))
                    }
                    aria-label="Видалити трек"
                    className="p-1 rounded text-rose-600 hover:bg-rose-500/10 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {editorMessage && (
        <p
          className={`text-xs font-medium ${
            editorMessage.type === 'ok'
              ? 'text-emerald-700 dark:text-emerald-300'
              : 'text-rose-700 dark:text-rose-400'
          }`}
        >
          {editorMessage.text}
        </p>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onClose}
          className="px-3.5 py-2 rounded-xl text-xs font-medium text-ink-muted dark:text-parchment/75 hover:bg-ink/[0.06] dark:hover:bg-white/10 transition-colors cursor-pointer"
        >
          Скасувати
        </button>
        <button
          type="button"
          disabled={savingCollection || uploadingPhotos || resolvingSc}
          onClick={() => void handleSaveCollection()}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-pine dark:bg-silver text-white dark:text-night text-xs font-semibold hover:opacity-95 transition-opacity cursor-pointer disabled:opacity-50"
        >
          {savingCollection && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>Зберегти</span>
        </button>
      </div>
    </div>
  );
}
