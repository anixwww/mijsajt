/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Eye,
  Film,
  Heart,
  ImagePlus,
  Loader2,
  Music2,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat1,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { createPortal } from 'react-dom';
import { useOnlineStatus } from '../hooks/useOnlineStatus.ts';
import { useToggleTrackLike } from '../hooks/useToggleTrackLike.ts';
import { useWeeklyMusicStore } from '../store/useWeeklyMusicStore.ts';
import type {
  WeeklyMusicSelection,
  WeeklyMusicTrack,
  WeeklyPeriodInfo,
} from '../types.ts';
import { readImageAsOptimizedDataUrl } from '../utils/imageUpload.ts';
import { formatDurationMs } from '../utils/soundcloudWidget.ts';
import { preserveFormattedText } from '../utils/textFormatting.ts';
import { getMusicSelectionShareUrl } from '../utils/urlRouting.ts';
import {
  deleteWeeklyMusicSelectionFromFirestore,
  saveWeeklyMusicSelectionToFirestore,
} from '../utils/weeklyMusicFirestore.ts';
import { HeartBloomIcon } from './HeartBloomIcon.tsx';
import { ShareButton } from './ShareButton.tsx';

interface WeeklyMusicBoxProps {
  selections: WeeklyMusicSelection[];
  currentPeriod?: WeeklyPeriodInfo;
  isAdmin: boolean;
  getAdminToken: () => Promise<string | null>;
  onSelectionsUpdated: (nextSelections: WeeklyMusicSelection[]) => void;
  onBeforePlay?: () => void;
  initialSelectionId?: string | null;
  onActiveSelectionChange?: (selection: WeeklyMusicSelection | null) => void;
  createRequestTick?: number;
}

function WeeklyTrackThumb({
  artworkUrl,
  title,
}: {
  artworkUrl?: string;
  title: string;
}) {
  const [failed, setFailed] = useState(false);
  const safeArt = useMemo(() => {
    if (!artworkUrl) return null;
    try {
      const parsed = new URL(artworkUrl);
      return parsed.protocol === 'https:' ? parsed.toString() : null;
    } catch {
      return null;
    }
  }, [artworkUrl]);

  if (safeArt && !failed) {
    return (
      <img
        src={safeArt}
        alt={title}
        width={40}
        height={40}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="w-10 h-10 rounded-lg object-cover shrink-0 bg-night-card"
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className="w-10 h-10 rounded-lg shrink-0 flex items-center justify-center bg-paper-sand dark:bg-night-elevated text-ink-muted dark:text-parchment"
    >
      <Music2 className="w-4 h-4" strokeWidth={1.65} />
    </div>
  );
}

export function WeeklyMusicBox({
  selections,
  currentPeriod,
  isAdmin,
  getAdminToken,
  onSelectionsUpdated,
  onBeforePlay,
  initialSelectionId = null,
  onActiveSelectionChange,
  createRequestTick = 0,
}: WeeklyMusicBoxProps) {
  const isOnline = useOnlineStatus();
  const [lightbox, setLightbox] = useState<{ selectionId: string; photoIndex: number } | null>(null);
  const appliedInitialKeyRef = useRef<string | null>(null);

  // Composer / editor state
  const [editingMode, setEditingMode] = useState<'none' | 'create' | 'edit'>('none');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftWeekKey, setDraftWeekKey] = useState(currentPeriod?.weekKey || '');
  const [draftText, setDraftText] = useState('');
  const [draftPhotos, setDraftPhotos] = useState<string[]>([]);
  const [draftTracks, setDraftTracks] = useState<WeeklyMusicTrack[]>([]);
  const [scInput, setScInput] = useState('');
  const [photoUrlInput, setPhotoUrlInput] = useState('');
  const [pinterestInput, setPinterestInput] = useState('');
  const [resolvingSc, setResolvingSc] = useState(false);
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [importingPinterest, setImportingPinterest] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [editorMessage, setEditorMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  // Persistent SoundCloud player store
  const playingSelectionId = useWeeklyMusicStore((s) => s.playingSelectionId);
  const playingTrackIndex = useWeeklyMusicStore((s) => s.playingTrackIndex);
  const isPlaying = useWeeklyMusicStore((s) => s.isPlaying);
  const isLoadingTrack = useWeeklyMusicStore((s) => s.isLoadingTrack);
  const positionMs = useWeeklyMusicStore((s) => s.positionMs);
  const durationMs = useWeeklyMusicStore((s) => s.durationMs);
  const playerError = useWeeklyMusicStore((s) => s.playerError);
  const repeatMode = useWeeklyMusicStore((s) => s.repeatMode);
  const setRepeatMode = useWeeklyMusicStore((s) => s.setRepeatMode);
  const weeklyMusicHandlers = useWeeklyMusicStore((s) => s.handlers);
  const { likingTrackId, isTrackLiked, getTrackBloomState, toggleTrackLike } =
    useToggleTrackLike();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cardRefsMap = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    if (!initialSelectionId || selections.length === 0) return;
    const match = selections.find(
      (item) => item.id === initialSelectionId || item.weekKey === initialSelectionId
    );
    if (match) {
      const key = `${initialSelectionId}:${match.id}`;
      if (appliedInitialKeyRef.current !== key) {
        appliedInitialKeyRef.current = key;
        const el = cardRefsMap.current.get(match.id);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    }
  }, [initialSelectionId, selections]);

  useEffect(() => {
    onActiveSelectionChange?.(selections[0] ?? null);
  }, [selections, onActiveSelectionChange]);

  const handleTrackPlayToggle = (selection: WeeklyMusicSelection, index: number) => {
    if (!selection || index < 0 || index >= selection.tracks.length) return;
    onBeforePlay?.();
    weeklyMusicHandlers.toggleTrackInSelection(selection, index);
  };

  const handleSeek = (nextMs: number) => {
    weeklyMusicHandlers.seekTo(nextMs);
  };

  const openCreateEditor = () => {
    setEditingMode('create');
    setEditingId(null);
    setDraftWeekKey(currentPeriod?.weekKey || '');
    setDraftText('');
    setDraftPhotos([]);
    setDraftTracks([]);
    setScInput('');
    setPhotoUrlInput('');
    setPinterestInput('');
    setEditorMessage(null);
  };

  const [addedToListNotice, setAddedToListNotice] = useState<{
    key: number;
    title: string;
  } | null>(null);
  const addedNoticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (addedNoticeTimerRef.current !== null) {
        window.clearTimeout(addedNoticeTimerRef.current);
        addedNoticeTimerRef.current = null;
      }
    };
  }, []);

  const showAddedToListNotice = (trackTitle: string) => {
    if (addedNoticeTimerRef.current !== null) {
      window.clearTimeout(addedNoticeTimerRef.current);
      addedNoticeTimerRef.current = null;
    }
    setAddedToListNotice({ key: Date.now(), title: trackTitle });
    addedNoticeTimerRef.current = window.setTimeout(() => {
      addedNoticeTimerRef.current = null;
      setAddedToListNotice(null);
    }, 3000);
  };

  const lastCreateTickRef = useRef(0);
  useEffect(() => {
    if (createRequestTick > 0 && createRequestTick !== lastCreateTickRef.current) {
      lastCreateTickRef.current = createRequestTick;
      if (isAdmin) {
        openCreateEditor();
      }
    }
  }, [createRequestTick, isAdmin, currentPeriod?.weekKey]);

  const openEditEditor = (sel: WeeklyMusicSelection) => {
    setEditingMode('edit');
    setEditingId(sel.id);
    setDraftWeekKey(sel.weekKey);
    setDraftText(sel.text || '');
    setDraftPhotos([...sel.photos]);
    setDraftTracks([...sel.tracks]);
    setScInput('');
    setPhotoUrlInput('');
    setPinterestInput('');
    setEditorMessage(null);
  };

  const closeEditor = () => {
    setEditingMode('none');
    setEditingId(null);
    setPinterestInput('');
    setEditorMessage(null);
  };

  const handlePhotoFilesChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).slice(0, Math.max(0, 12 - draftPhotos.length));
    e.target.value = '';
    if (files.length === 0) {
      setEditorMessage({ type: 'err', text: 'Можна додати до 12 фото.' });
      return;
    }

    setUploadingPhotos(true);
    setEditorMessage(null);
    try {
      const token = await getAdminToken();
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
        const data = (await res.json()) as { url?: string; error?: string };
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

  const handleImportPinterestGif = async (explicitUrl?: string) => {
    const trimmed = (explicitUrl ?? pinterestInput).trim();
    if (!trimmed || importingPinterest) return;
    if (draftPhotos.length >= 12) {
      setEditorMessage({ type: 'err', text: 'Можна додати до 12 фото або GIF.' });
      return;
    }

    setImportingPinterest(true);
    setEditorMessage(null);
    try {
      const token = await getAdminToken();
      if (!token) {
        setEditorMessage({ type: 'err', text: 'Сесія адміністратора закінчилась.' });
        return;
      }

      const res = await fetch('/api/author/weekly-music/import-pinterest-gif', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ url: trimmed }),
      });

      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setEditorMessage({
          type: 'err',
          text: data.error || 'Не вдалося імпортувати GIF з Pinterest.',
        });
        return;
      }

      setDraftPhotos((prev) => Array.from(new Set([...prev, data.url!])).slice(0, 12));
      if (!explicitUrl) {
        setPinterestInput('');
      } else {
        setPhotoUrlInput('');
      }
      setEditorMessage({ type: 'ok', text: 'GIF з Pinterest додано до підбірки.' });
    } catch {
      setEditorMessage({
        type: 'err',
        text: 'Помилка мережі під час імпорту GIF з Pinterest.',
      });
    } finally {
      setImportingPinterest(false);
    }
  };

  const handleAddPhotoUrl = () => {
    const clean = photoUrlInput.trim();
    if (!clean) return;
    if (/^https?:\/\/(?:[a-z0-9-]+\.)?(?:pinterest\.[a-z.]+|pin\.it)\//i.test(clean)) {
      void handleImportPinterestGif(clean);
      return;
    }
    if (!/^(\/uploads\/[^\s]+|https?:\/\/[^\s]+)$/i.test(clean)) {
      setEditorMessage({ type: 'err', text: 'Вкажіть коректне посилання на фото.' });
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

  const resolveSoundCloudLinks = async (rawText: string): Promise<WeeklyMusicTrack[] | null> => {
    const token = await getAdminToken();
    if (!token) {
      setEditorMessage({ type: 'err', text: 'Сесія адміністратора закінчилась.' });
      return null;
    }
    const res = await fetch('/api/author/weekly-music/resolve-soundcloud', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ url: rawText }),
    });
    const data = (await res.json()) as {
      error?: string;
      tracks?: WeeklyMusicTrack[];
    };
    if (!res.ok || !Array.isArray(data.tracks)) {
      setEditorMessage({
        type: 'err',
        text: data.error || 'Не вдалося імпортувати посилання SoundCloud.',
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
    try {
      const resolved = await resolveSoundCloudLinks(trimmed);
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

  const handleSave = async () => {
    if (saving || uploadingPhotos || resolvingSc || importingPinterest) return;
    setSaving(true);
    setEditorMessage(null);

    try {
      let finalTracks = [...draftTracks];
      const pendingSc = scInput.trim();
      if (pendingSc) {
        const resolved = await resolveSoundCloudLinks(pendingSc);
        if (!resolved) {
          setSaving(false);
          return;
        }
        const existingUrls = new Set(finalTracks.map((t) => t.soundcloudUrl.toLowerCase()));
        const uniqueNew = resolved.filter((t) => !existingUrls.has(t.soundcloudUrl.toLowerCase()));
        finalTracks = [...finalTracks, ...uniqueNew].slice(0, 50);
      }

      const trimmedText = draftText.trim();
      if (!trimmedText && draftPhotos.length === 0 && finalTracks.length === 0) {
        setEditorMessage({ type: 'err', text: 'Додайте музику, фото або текст.' });
        setSaving(false);
        return;
      }

      const token = await getAdminToken();
      if (!token) {
        setEditorMessage({ type: 'err', text: 'Сесія адміністратора закінчилась.' });
        setSaving(false);
        return;
      }

      const isEdit = editingMode === 'edit' && editingId;
      const endpoint = isEdit
        ? `/api/author/weekly-music/${encodeURIComponent(editingId)}`
        : '/api/author/weekly-music';

      const res = await fetch(endpoint, {
        method: isEdit ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          weekKey: draftWeekKey.trim() || undefined,
          text: trimmedText,
          photos: draftPhotos,
          tracks: finalTracks,
        }),
      });

      const data = (await res.json()) as {
        error?: string;
        selection?: WeeklyMusicSelection;
        weeklyMusicSelections?: WeeklyMusicSelection[];
      };

      if (!res.ok || !data.selection) {
        setEditorMessage({ type: 'err', text: data.error || 'Не вдалося зберегти підбірку.' });
        setSaving(false);
        return;
      }

      void saveWeeklyMusicSelectionToFirestore(data.selection).catch(() => {});

      const nextList = Array.isArray(data.weeklyMusicSelections)
        ? data.weeklyMusicSelections
        : [data.selection];
      onSelectionsUpdated(nextList);

      closeEditor();
    } catch {
      setEditorMessage({ type: 'err', text: 'Помилка мережі під час збереження.' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSelection = async (selId: string) => {
    if (!isAdmin || deletingId) return;
    setDeletingId(selId);
    try {
      const token = await getAdminToken();
      if (!token) return;
      const res = await fetch(`/api/author/weekly-music/${encodeURIComponent(selId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json()) as {
        weeklyMusicSelections?: WeeklyMusicSelection[];
      };
      void deleteWeeklyMusicSelectionFromFirestore(selId).catch(() => {});
      const nextList = Array.isArray(data.weeklyMusicSelections)
        ? data.weeklyMusicSelections
        : selections.filter((s) => s.id !== selId);
      onSelectionsUpdated(nextList);
    } catch {
      // Ignore delete error
    } finally {
      setDeletingId(null);
    }
  };

  if (selections.length === 0 && !isAdmin && editingMode === 'none') {
    return null;
  }

  return (
    <aside className="space-y-6">

      {/* Editor Modal / Card */}
      {editingMode !== 'none' && (
        <m.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22 }}
          className="rounded-[26px] bg-paper-warm/95 dark:bg-night-panel p-5 sm:p-6 space-y-4 shadow-xl border border-pine/15 dark:border-white/10"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-pine dark:text-silver">
              {editingMode === 'create' ? 'Нова щомісячна підбірка' : 'Редагування підбірки'}
            </span>
            <button
              type="button"
              onClick={closeEditor}
              aria-label="Закрити"
              className="p-1.5 rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="week"
              aria-label="Тиждень / місяць"
              value={draftWeekKey}
              onChange={(e) => setDraftWeekKey(e.target.value)}
              className="rounded-lg bg-paper-sand/80 dark:bg-night-surface px-3 py-2 text-xs font-mono text-ink dark:text-cream border-0 focus:outline-none"
            />
          </div>

          <textarea
            rows={4}
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            placeholder="Кілька слів про підбірку..."
            className="w-full rounded-xl bg-white/75 dark:bg-night-lift px-3.5 py-3 text-sm leading-[1.7] text-ink dark:text-cream placeholder:text-ink-subtle resize-y focus:outline-none"
          />

          {/* Photos */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                onChange={handlePhotoFilesChange}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploadingPhotos || draftPhotos.length >= 12}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-paper-sand/90 dark:bg-night-hover text-xs font-medium text-ink dark:text-cream transition-colors cursor-pointer disabled:opacity-50"
              >
                {uploadingPhotos ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5" />}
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
                  placeholder="або URL фото..."
                  className="flex-1 rounded-xl bg-white/65 dark:bg-night-lift px-2.5 py-1.5 text-xs text-ink dark:text-cream placeholder:text-ink-subtle focus:outline-none"
                />
                {photoUrlInput.trim() && (
                  <button
                    type="button"
                    onClick={handleAddPhotoUrl}
                    className="px-2.5 py-1.5 rounded-xl bg-pine dark:bg-night-soft text-white text-xs cursor-pointer"
                  >
                    +
                  </button>
                )}
              </div>
            </div>

            {/* Pinterest GIF */}
            <div className="flex gap-2">
              <input
                type="url"
                value={pinterestInput}
                onChange={(e) => setPinterestInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleImportPinterestGif();
                  }
                }}
                placeholder="https://pinterest.com/pin/... (GIF)"
                disabled={importingPinterest || draftPhotos.length >= 12 || !isOnline}
                className="flex-1 min-h-[38px] rounded-xl bg-white/75 dark:bg-night-lift px-3 py-2 font-mono text-xs text-ink dark:text-cream placeholder:text-ink-subtle focus:outline-none disabled:opacity-50"
              />
              <button
                type="button"
                disabled={importingPinterest || !pinterestInput.trim() || draftPhotos.length >= 12 || !isOnline}
                onClick={() => void handleImportPinterestGif()}
                className="px-3.5 py-2 rounded-xl bg-paper-sand dark:bg-night-elevated text-xs font-medium text-ink dark:text-cream cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                {importingPinterest ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Film className="w-3.5 h-3.5" />}
                <span>Імпорт GIF</span>
              </button>
            </div>

            {draftPhotos.length > 0 && (
              <div className="grid grid-cols-3 gap-2">
                {draftPhotos.map((src, idx) => (
                  <div key={`${src}-${idx}`} className="group relative aspect-square rounded-xl overflow-hidden bg-black/10">
                    <img src={src} alt="" width={300} height={300} className="w-full h-full object-cover" />
                    <div className="absolute inset-x-1 bottom-1 flex items-center justify-between gap-1 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                      <div className="flex items-center gap-0.5">
                        {idx > 0 && (
                          <button
                            type="button"
                            onClick={() => moveDraftPhoto(idx, -1)}
                            className="w-6 h-6 rounded bg-black/65 text-white flex items-center justify-center cursor-pointer"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {idx < draftPhotos.length - 1 && (
                          <button
                            type="button"
                            onClick={() => moveDraftPhoto(idx, 1)}
                            className="w-6 h-6 rounded bg-black/65 text-white flex items-center justify-center cursor-pointer"
                          >
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setDraftPhotos((prev) => prev.filter((_, i) => i !== idx))}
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

          {/* SoundCloud */}
          <div className="space-y-2">
            <div className="flex gap-2">
              <input
                type="text"
                value={scInput}
                onChange={(e) => setScInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleImportSoundCloud();
                  }
                }}
                placeholder="https://soundcloud.com/... (трек або плейлист)"
                disabled={resolvingSc || !isOnline}
                className="flex-1 min-h-[38px] rounded-xl bg-white/75 dark:bg-night-lift px-3 py-2 font-mono text-xs text-ink dark:text-cream placeholder:text-ink-subtle focus:outline-none"
              />
              <button
                type="button"
                disabled={resolvingSc || !scInput.trim() || !isOnline}
                onClick={() => void handleImportSoundCloud()}
                className="px-3.5 py-2 rounded-xl bg-paper-sand dark:bg-night-elevated text-xs font-medium text-ink dark:text-cream cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                {resolvingSc && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Імпорт</span>
              </button>
            </div>

            {draftTracks.length > 0 && (
              <div className="rounded-xl bg-white/50 dark:bg-night-deep/65 divide-y divide-black/5 dark:divide-white/5 overflow-hidden">
                {draftTracks.map((track, idx) => (
                  <div key={track.id} className="flex items-center gap-2.5 px-3 py-2">
                    <WeeklyTrackThumb artworkUrl={track.artworkUrl} title={track.title} />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-ink dark:text-cream truncate">{track.title}</p>
                      <p className="text-[11px] text-ink-muted dark:text-sandstone truncate">{track.artist}</p>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      {idx > 0 && (
                        <button type="button" onClick={() => moveDraftTrack(idx, -1)} className="p-1 rounded text-ink-muted hover:bg-black/5 cursor-pointer">
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {idx < draftTracks.length - 1 && (
                        <button type="button" onClick={() => moveDraftTrack(idx, 1)} className="p-1 rounded text-ink-muted hover:bg-black/5 cursor-pointer">
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDraftTracks((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1 rounded text-rose-700 hover:bg-rose-500/10 cursor-pointer"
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
            <p className={`text-xs ${editorMessage.type === 'ok' ? 'text-pine' : 'text-rose-700'}`}>
              {editorMessage.text}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button type="button" onClick={closeEditor} className="btn-editorial-secondary px-3.5 py-2 text-xs">
              Скасувати
            </button>
            <button
              type="button"
              disabled={saving || uploadingPhotos || resolvingSc || importingPinterest}
              onClick={() => void handleSave()}
              className="btn-editorial-primary px-4 py-2 text-xs"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Зберегти</span>
            </button>
          </div>
        </m.div>
      )}

      {/* Render ALL Selections Stacked Vertically */}
      {selections.map((sel) => {
        const photos = sel.photos ?? [];
        const tracks = sel.tracks ?? [];
        const sharePayload = {
          title: 'Щомісячна підбірка — Андрій Даньків',
          text: sel.text ? `Щомісячна підбірка: «${sel.text.slice(0, 120)}»` : 'Щомісячна підбірка',
          url: getMusicSelectionShareUrl(sel.id),
        };

        return (
          <div
            key={sel.id}
            ref={(node) => {
              if (node) cardRefsMap.current.set(sel.id, node);
              else cardRefsMap.current.delete(sel.id);
            }}
            className="rounded-[26px] bg-paper-warm/85 dark:bg-night-panel p-5 sm:p-6 space-y-4 shadow-[0_18px_42px_-28px_rgba(20,30,22,0.18)] dark:shadow-[0_24px_54px_-28px_rgba(0,0,0,0.75)] border border-pine/8 dark:border-white/8"
          >
            {tracks.length > 0 && (
              <div className="flex items-center justify-end pb-1 border-b border-black/5 dark:border-white/8">
                <button
                  type="button"
                  onClick={() => handleTrackPlayToggle(sel, 0)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-pine dark:bg-night-soft text-white text-xs font-medium cursor-pointer shadow-sm hover:opacity-95 transition-opacity"
                >
                  <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                  <span>Слухати</span>
                </button>
              </div>
            )}

            {/* Photos Grid */}
            {photos.length === 1 && (
              <button
                type="button"
                onClick={() => setLightbox({ selectionId: sel.id, photoIndex: 0 })}
                className="block w-full overflow-hidden rounded-2xl bg-black/5 dark:bg-black/30 cursor-zoom-in focus:outline-none"
              >
                <img
                  src={photos[0]}
                  alt=""
                  width={800}
                  height={500}
                  loading="lazy"
                  decoding="async"
                  className="w-full aspect-[16/10] max-h-[340px] object-cover transition-transform duration-500 hover:scale-[1.015]"
                />
              </button>
            )}

            {photos.length === 2 && (
              <div className="grid grid-cols-2 gap-2">
                {photos.map((src, idx) => (
                  <button
                    key={`${src}-${idx}`}
                    type="button"
                    onClick={() => setLightbox({ selectionId: sel.id, photoIndex: idx })}
                    className="block w-full aspect-[4/3] overflow-hidden rounded-2xl bg-black/5 dark:bg-black/30 cursor-zoom-in"
                  >
                    <img src={src} alt="" width={480} height={360} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                  </button>
                ))}
              </div>
            )}

            {photos.length >= 3 && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {photos.map((src, idx) => (
                  <button
                    key={`${src}-${idx}`}
                    type="button"
                    onClick={() => setLightbox({ selectionId: sel.id, photoIndex: idx })}
                    className={`block w-full overflow-hidden rounded-2xl bg-black/5 dark:bg-black/30 cursor-zoom-in ${
                      idx === 0 ? 'col-span-2 sm:col-span-3 aspect-[16/10]' : 'aspect-square'
                    }`}
                  >
                    <img src={src} alt="" width={400} height={300} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                  </button>
                ))}
              </div>
            )}

            {/* Text */}
            {sel.text && (
              <p className="text-[14.5px] sm:text-[15px] leading-[1.78] text-[#282B27] dark:text-[#E2DDD3] whitespace-pre-line">
                {preserveFormattedText(sel.text)}
              </p>
            )}

            {/* Tracks */}
            {tracks.length > 0 && (
              <div className="space-y-1.5 pt-0.5">
                {tracks.map((track, idx) => {
                  const isCurrent = playingSelectionId === sel.id && idx === playingTrackIndex;
                  const isCurrentActive = isCurrent && (isPlaying || isLoadingTrack || positionMs > 0 || durationMs > 0);
                  const isCurrentPlaying = isCurrent && isPlaying;
                  const isCurrentLoading = isCurrent && isLoadingTrack;

                  return (
                    <div
                      key={track.id}
                      className={`rounded-xl px-3 py-2 transition-colors ${
                        isCurrentActive
                          ? 'bg-white/75 dark:bg-night-surface'
                          : 'bg-white/40 dark:bg-night-lift/70 hover:bg-white/65 dark:hover:bg-night-hover'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="w-4 text-right font-mono text-[11px] text-ink-subtle dark:text-sandstone/70 select-none shrink-0">
                          {idx + 1}
                        </span>

                        <button
                          type="button"
                          onClick={() => handleTrackPlayToggle(sel, idx)}
                          aria-label={isCurrentPlaying ? `Пауза ${track.title}` : `Відтворити ${track.title}`}
                          className="w-8 h-8 rounded-full shrink-0 flex items-center justify-center bg-pine dark:bg-night-soft text-white cursor-pointer"
                        >
                          {isCurrentLoading ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : isCurrentPlaying ? (
                            <Pause className="w-3.5 h-3.5 fill-current" />
                          ) : (
                            <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                          )}
                        </button>

                        <WeeklyTrackThumb artworkUrl={track.artworkUrl} title={track.title} />

                        <button
                          type="button"
                          onClick={() => handleTrackPlayToggle(sel, idx)}
                          className="min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <p className="text-[13px] font-medium text-ink dark:text-cream truncate">{track.title}</p>
                          <p className="text-[11px] text-[#6B6B65] dark:text-sandstone truncate">{track.artist}</p>
                        </button>

                        {isCurrentActive && (() => {
                          const isRepeatingThisTrack = repeatMode === 'one';
                          return (
                            <button
                              type="button"
                              onClick={() => setRepeatMode(isRepeatingThisTrack ? 'off' : 'one')}
                              className={`p-1 rounded-md transition-colors cursor-pointer ${
                                isRepeatingThisTrack ? 'text-pine dark:text-emerald-400 bg-pine/10' : 'text-ink-muted'
                              }`}
                              title={isRepeatingThisTrack ? 'Повтор пісні увімкнено' : 'Повторювати пісню'}
                            >
                              <Repeat1 className="w-4 h-4" />
                            </button>
                          );
                        })()}

                        {(() => {
                          const trackLiked = isTrackLiked(track);
                          const trackBloom = getTrackBloomState(track);
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                void toggleTrackLike(track, 'weekly_music').then((res) => {
                                  if (res === 'added') showAddedToListNotice(track.title);
                                });
                              }}
                              className={`p-1 bg-transparent cursor-pointer ${trackLiked ? 'text-rose-600' : 'text-ink-muted'}`}
                            >
                              <HeartBloomIcon
                                liked={trackLiked}
                                bloomKey={trackBloom.bloomKey}
                                phase={trackBloom.phase}
                                className="w-4 h-4"
                              />
                            </button>
                          );
                        })()}
                      </div>

                      {isCurrentActive && (
                        <div className="mt-2 flex items-center gap-2.5 px-0.5">
                          <span className="font-mono text-[10px] text-ink-muted tabular-nums w-8 shrink-0">{formatDurationMs(positionMs)}</span>
                          <input
                            type="range"
                            min={0}
                            max={Math.max(1000, durationMs || 1000)}
                            value={Math.min(positionMs, Math.max(1000, durationMs || 1000))}
                            disabled={!durationMs}
                            onChange={(e) => handleSeek(Number(e.target.value))}
                            className="flex-1 h-1 rounded-full appearance-none bg-black/15 dark:bg-white/15 accent-pine cursor-pointer"
                          />
                          <span className="font-mono text-[10px] text-ink-muted tabular-nums w-8 text-right shrink-0">{durationMs > 0 ? formatDurationMs(durationMs) : '--:--'}</span>
                        </div>
                      )}
                    </div>
                  );
                })}

                {playerError && playingSelectionId === sel.id && (
                  <p className="text-[11px] text-rose-700 dark:text-rose-400 px-1 pt-1">{playerError}</p>
                )}
              </div>
            )}

            {/* Footer views/share/admin */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[#70706A] dark:text-[#989388]">
              <span className="inline-flex items-center gap-1.5 font-mono text-xs font-medium tabular-nums select-none shrink-0">
                <Eye className="w-3.5 h-3.5 shrink-0" strokeWidth={1.85} />
                <span>{sel.viewsCount ?? 0}</span>
              </span>

              <div className="flex flex-wrap items-center gap-1.5">
                <ShareButton title={sharePayload.title} text={sharePayload.text} url={sharePayload.url} variant="compact-icon" />

                {isAdmin && (
                  <>
                    <button
                      type="button"
                      onClick={() => openEditEditor(sel)}
                      className="p-1 rounded-md hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                      title="Редагувати"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === sel.id}
                      onClick={() => void handleDeleteSelection(sel.id)}
                      className="p-1 rounded-md text-rose-700/80 hover:bg-rose-500/10 cursor-pointer disabled:opacity-40"
                      title="Видалити"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })}

      {/* Lightbox Modal */}
      {lightbox && (() => {
        const targetSel = selections.find((s) => s.id === lightbox.selectionId);
        const photos = targetSel?.photos ?? [];
        const currentSrc = photos[lightbox.photoIndex];
        if (!currentSrc) return null;

        return (
          <div
            role="dialog"
            aria-modal="true"
            onClick={() => setLightbox(null)}
            className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4 sm:p-8"
          >
            <button
              type="button"
              onClick={() => setLightbox(null)}
              className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            {photos.length > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightbox({
                    selectionId: lightbox.selectionId,
                    photoIndex: (lightbox.photoIndex - 1 + photos.length) % photos.length,
                  });
                }}
                className="absolute left-3 sm:left-6 w-10 h-10 rounded-full bg-white/10 text-white flex items-center justify-center cursor-pointer"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            )}

            <img
              src={currentSrc}
              alt=""
              width={1200}
              height={800}
              onClick={(e) => e.stopPropagation()}
              className="max-w-full max-h-[88vh] rounded-2xl object-contain shadow-2xl"
            />

            {photos.length > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightbox({
                    selectionId: lightbox.selectionId,
                    photoIndex: (lightbox.photoIndex + 1) % photos.length,
                  });
                }}
                className="absolute right-3 sm:right-6 w-10 h-10 rounded-full bg-white/10 text-white flex items-center justify-center cursor-pointer"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            )}
          </div>
        );
      })()}

      {/* Added to list notice portal */}
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {addedToListNotice && (
              <m.div
                key={addedToListNotice.key}
                role="status"
                aria-live="polite"
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.96 }}
                className="pointer-events-none fixed bottom-6 left-1/2 -translate-x-1/2 z-[75] max-w-[calc(100vw-2rem)] px-4 py-2.5 rounded-full bg-night-panel/95 text-cream shadow-2xl backdrop-blur-md flex items-center gap-2 text-xs font-medium"
              >
                <Heart className="w-3.5 h-3.5 text-rose-400 fill-rose-400 shrink-0" />
                <span className="truncate">Пісню «{addedToListNotice.title}» додано до «Вподобано»</span>
              </m.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </aside>
  );
}
