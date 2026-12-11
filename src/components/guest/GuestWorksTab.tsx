import { memo, useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent, type ReactElement } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  Clock,
  ImagePlus,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { List, useDynamicRowHeight, type RowComponentProps } from 'react-window';
import type { PoemImagePalette, PoemSubmission, ProseStatus, ProseSubmission } from '../../types.ts';
import {
  clearDraft,
  getGuestWorkEditDraftKey,
  loadDraft,
  saveDraft,
} from '../../utils/draftStorage.ts';
import { extractImagePalette } from '../../utils/imagePalette.ts';
import { readImageAsOptimizedDataUrl } from '../../utils/imageUpload.ts';
import { preserveFormattedText } from '../../utils/textFormatting.ts';
import { ProseTextarea } from '../ProseTextarea.tsx';
import type { UserWorkEditDraft, UserWorkEntry } from './guestHelpers.tsx';

const UserWorkSummaryCard = memo(function UserWorkSummaryCard({
  entry,
  onStartEditPoem,
  onStartEditProse,
  onOpenPublished,
  onDeleteRejected,
  deletingWorkKey,
  clearingRejected,
}: {
  entry: UserWorkEntry;
  onStartEditPoem: (sub: PoemSubmission) => void;
  onStartEditProse: (sub: ProseSubmission) => void;
  onOpenPublished: (kind: 'poem' | 'prose', publishedId: string) => void;
  onDeleteRejected: (kind: 'poem' | 'prose', id: string) => void;
  deletingWorkKey: string | null;
  clearingRejected: boolean;
}) {
  const sub = entry.item;
  const isApproved = sub.status === 'approved';
  const isRejected = sub.status === 'rejected';
  const workStatusValue: ProseStatus = sub.workStatus || 'completed';
  const publishedId =
    entry.kind === 'poem'
      ? (sub as PoemSubmission).publishedPoemId
      : (sub as ProseSubmission).publishedProseId;

  return (
    <div className="p-3.5 rounded-xl bg-white dark:bg-night-card space-y-2.5 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 mb-1">
            <span className="px-1.5 py-0.5 rounded bg-paper-warm dark:bg-night-elevated text-xs font-semibold text-ink-muted dark:text-parchment">
              {entry.kind === 'poem' ? 'Вірш' : 'Проза'}
            </span>
            {entry.kind === 'prose' && (
              <span
                className={`px-1.5 py-0.5 rounded text-xs font-semibold ${
                  workStatusValue === 'completed'
                    ? 'bg-emerald-50 text-emerald-800 dark:bg-night-elevated dark:text-silver'
                    : 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                }`}
              >
                {workStatusValue === 'completed' ? 'Закінчено' : 'У процесі'}
              </span>
            )}
          </div>
          <p className="text-sm font-semibold text-ink dark:text-cream">
            {sub.title}
          </p>
          <p className="text-xs text-ink-muted dark:text-parchment">
            {entry.kind === 'poem'
              ? (sub as PoemSubmission).cycle || 'Стрічка віршів'
              : (sub as ProseSubmission).genre || 'Оповідання'}
            {' · '}
            {new Date(sub.updatedAt || sub.createdAt).toLocaleDateString('uk-UA')}
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-xs font-semibold shrink-0 ${
            isApproved
              ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
              : isRejected
                ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                : 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
          }`}
        >
          {isApproved ? (
            <>
              <CheckCircle2 className="w-3 h-3" />
              <span>Опубліковано</span>
            </>
          ) : isRejected ? (
            <>
              <XCircle className="w-3 h-3" />
              <span>Відхилено</span>
            </>
          ) : (
            <>
              <Clock className="w-3 h-3" />
              <span>На розгляді</span>
            </>
          )}
        </span>
      </div>

      <p className="text-xs text-ink-muted dark:text-parchment whitespace-pre-wrap line-clamp-4 leading-relaxed">
        {sub.content}
      </p>

      {entry.kind === 'poem' && (sub as PoemSubmission).imageUrl && (
        <div className="flex flex-wrap items-center gap-2">
          <img
            src={(sub as PoemSubmission).imageUrl}
            alt={sub.title}
            loading="lazy"
            decoding="async"
            className="w-16 h-12 rounded-lg object-cover bg-paper-warm dark:bg-night-deep shrink-0"
          />
        </div>
      )}

      {entry.kind === 'prose' &&
        (sub as ProseSubmission).moodboardUrls &&
        (sub as ProseSubmission).moodboardUrls!.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(sub as ProseSubmission).moodboardUrls!.map((url, idx) => (
              <img
                key={`${url}-${idx}`}
                src={url}
                alt={`${sub.title} фото ${idx + 1}`}
                loading="lazy"
                decoding="async"
                className="w-14 h-10 rounded-lg object-cover bg-paper-warm dark:bg-night-deep shrink-0"
              />
            ))}
          </div>
        )}

      {sub.moderationNote && (
        <div className="px-2.5 py-1.5 rounded-lg bg-paper dark:bg-night-panel text-xs">
          <span className="font-semibold">Коментар адміністратора: </span>
          <span className="text-ink-muted dark:text-parchment">{sub.moderationNote}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <button
          type="button"
          onClick={() =>
            entry.kind === 'poem'
              ? onStartEditPoem(sub as PoemSubmission)
              : onStartEditProse(sub as ProseSubmission)
          }
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-paper-warm dark:bg-night-elevated hover:bg-paper-sand dark:hover:bg-night-muted text-xs font-medium text-ink dark:text-cream cursor-pointer transition-colors"
        >
          <Pencil className="w-3 h-3" />
          <span>Редагувати / доповнити</span>
        </button>

        {isRejected && (
          <button
            type="button"
            disabled={deletingWorkKey === `${entry.kind}:${sub.id}` || clearingRejected}
            onClick={() => onDeleteRejected(entry.kind, sub.id)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-50/85 dark:bg-rose-950/35 hover:bg-rose-100 dark:hover:bg-rose-950/60 text-xs font-medium text-rose-700 dark:text-rose-300 cursor-pointer transition-colors disabled:opacity-50"
          >
            <Trash2 className="w-3 h-3" />
            <span>
              {deletingWorkKey === `${entry.kind}:${sub.id}` ? 'Видалення...' : 'Видалити'}
            </span>
          </button>
        )}

        {isApproved && publishedId && (
          <button
            type="button"
            onClick={() => onOpenPublished(entry.kind, publishedId)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-pine dark:text-silver hover:underline cursor-pointer"
          >
            <span>Відкрити</span>
            <ArrowUpRight className="w-3 h-3" />
          </button>
        )}
      </div>
    </div>
  );
});

interface VirtualUserWorkRowData {
  works: UserWorkEntry[];
  onStartEditPoem: (sub: PoemSubmission) => void;
  onStartEditProse: (sub: ProseSubmission) => void;
  onOpenPublished: (kind: 'poem' | 'prose', publishedId: string) => void;
  onDeleteRejected: (kind: 'poem' | 'prose', id: string) => void;
  deletingWorkKey: string | null;
  clearingRejected: boolean;
}

function VirtualUserWorkRow({
  ariaAttributes,
  index,
  style,
  works,
  onStartEditPoem,
  onStartEditProse,
  onOpenPublished,
  onDeleteRejected,
  deletingWorkKey,
  clearingRejected,
}: RowComponentProps<VirtualUserWorkRowData>): ReactElement | null {
  const entry = works[index];
  if (!entry) return null;
  return (
    <div {...ariaAttributes} style={style}>
      <div className="pb-2.5 pr-1">
        <UserWorkSummaryCard
          entry={entry}
          onStartEditPoem={onStartEditPoem}
          onStartEditProse={onStartEditProse}
          onOpenPublished={onOpenPublished}
          onDeleteRejected={onDeleteRejected}
          deletingWorkKey={deletingWorkKey}
          clearingRejected={clearingRejected}
        />
      </div>
    </div>
  );
}

interface GuestWorksTabProps {
  myWorksList: UserWorkEntry[];
  loadingMyWorks: boolean;
  onRefreshWorks: () => void;
  fetchValidToken: () => Promise<string | null>;
  getGuestToken: (forceRefresh?: boolean) => Promise<string | null>;
  onPoemUpdated: (updated: PoemSubmission) => void;
  onProseUpdated: (updated: ProseSubmission) => void;
  onPoemDeleted: (id: string) => void;
  onProseDeleted: (id: string) => void;
  onRejectedCleared: (poemIds: string[], proseIds: string[]) => void;
  onOpenPublishedWork: (kind: 'poem' | 'prose', publishedId: string) => void;
  onCatalogUpdated?: () => void;
  resetTriggerKey: string;
}

export const GuestWorksTab = memo(function GuestWorksTab({
  myWorksList,
  loadingMyWorks,
  onRefreshWorks,
  fetchValidToken,
  getGuestToken,
  onPoemUpdated,
  onProseUpdated,
  onPoemDeleted,
  onProseDeleted,
  onRejectedCleared,
  onOpenPublishedWork,
  onCatalogUpdated,
  resetTriggerKey,
}: GuestWorksTabProps) {
  const [worksFeedback, setWorksFeedback] = useState<{ text: string; isError?: boolean } | null>(null);
  const [editingWorkKey, setEditingWorkKey] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<UserWorkEditDraft | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [uploadingEditPhoto, setUploadingEditPhoto] = useState(false);
  const [deletingWorkKey, setDeletingWorkKey] = useState<string | null>(null);
  const [clearingRejected, setClearingRejected] = useState(false);

  const hasRejectedWorks = useMemo(
    () => myWorksList.some((entry) => entry.item.status === 'rejected'),
    [myWorksList]
  );

  useEffect(() => {
    setWorksFeedback(null);
    setEditingWorkKey(null);
    setEditDraft(null);
    setUploadingEditPhoto(false);
    setDeletingWorkKey(null);
    setClearingRejected(false);
  }, [resetTriggerKey]);

  useEffect(() => {
    if (!editDraft) return;
    const key = getGuestWorkEditDraftKey(editDraft.kind, editDraft.id);
    const original = myWorksList.find(
      (entry) => entry.kind === editDraft.kind && entry.item.id === editDraft.id
    )?.item;
    const origImageUrl =
      editDraft.kind === 'poem' ? (original as PoemSubmission | undefined)?.imageUrl || '' : '';
    const draftImageUrl = editDraft.kind === 'poem' ? editDraft.imageUrl || '' : '';
    const origMoodboard =
      editDraft.kind === 'prose'
        ? (original as ProseSubmission | undefined)?.moodboardUrls || []
        : [];
    const draftMoodboard = editDraft.kind === 'prose' ? editDraft.moodboardUrls || [] : [];
    const sameMoodboard =
      origMoodboard.length === draftMoodboard.length &&
      origMoodboard.every((u, idx) => u === draftMoodboard[idx]);

    if (
      original &&
      editDraft.title === original.title &&
      editDraft.content === original.content &&
      draftImageUrl === origImageUrl &&
      sameMoodboard
    ) {
      clearDraft(key);
      return;
    }
    saveDraft(key, {
      title: editDraft.title,
      content: editDraft.content,
      ...(editDraft.kind === 'poem'
        ? {
            imageUrl: editDraft.imageUrl || '',
            imagePalette: editDraft.imagePalette ?? null,
          }
        : {
            moodboardUrls: editDraft.moodboardUrls || [],
          }),
    });
  }, [editDraft, myWorksList]);

  const worksRowHeight = useDynamicRowHeight({
    defaultRowHeight: 168,
    key: `${resetTriggerKey}-${myWorksList.length}`,
  });

  const handleStartEditPoem = useCallback((sub: PoemSubmission) => {
    setWorksFeedback(null);
    setEditingWorkKey(`poem:${sub.id}`);
    const saved = loadDraft<{
      title?: string;
      content?: string;
      imageUrl?: string;
      imagePalette?: PoemImagePalette | null;
    }>(getGuestWorkEditDraftKey('poem', sub.id));
    setEditDraft({
      kind: 'poem',
      id: sub.id,
      title: typeof saved?.title === 'string' ? saved.title : sub.title,
      content: typeof saved?.content === 'string' ? saved.content : sub.content,
      imageUrl: typeof saved?.imageUrl === 'string' ? saved.imageUrl : sub.imageUrl || '',
      imagePalette:
        saved && 'imagePalette' in saved
          ? saved.imagePalette ?? null
          : sub.imagePalette ?? null,
    });
  }, []);

  const handleStartEditProse = useCallback((sub: ProseSubmission) => {
    setWorksFeedback(null);
    setEditingWorkKey(`prose:${sub.id}`);
    const saved = loadDraft<{
      title?: string;
      content?: string;
      moodboardUrls?: string[];
    }>(getGuestWorkEditDraftKey('prose', sub.id));
    setEditDraft({
      kind: 'prose',
      id: sub.id,
      title: typeof saved?.title === 'string' ? saved.title : sub.title,
      content: typeof saved?.content === 'string' ? saved.content : sub.content,
      moodboardUrls: Array.isArray(saved?.moodboardUrls)
        ? saved.moodboardUrls.filter((u): u is string => typeof u === 'string' && Boolean(u.trim())).slice(0, 8)
        : Array.isArray(sub.moodboardUrls)
          ? [...sub.moodboardUrls].slice(0, 8)
          : [],
    });
  }, []);

  const handleDeleteRejectedWork = useCallback(
    async (kind: 'poem' | 'prose', id: string) => {
      const workKey = `${kind}:${id}`;
      if (deletingWorkKey || clearingRejected) return;
      setDeletingWorkKey(workKey);
      setWorksFeedback(null);
      try {
        let token = await fetchValidToken();
        if (!token) {
          setWorksFeedback({ text: 'Потрібна повторна авторизація.', isError: true });
          return;
        }
        const url =
          kind === 'poem'
            ? `/api/poems/submissions/${encodeURIComponent(id)}`
            : `/api/prose/submissions/${encodeURIComponent(id)}`;
        let res = await fetch(url, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          const refreshed = await getGuestToken(true);
          if (refreshed && refreshed !== token) {
            token = refreshed;
            res = await fetch(url, {
              method: 'DELETE',
              headers: { Authorization: `Bearer ${token}` },
            });
          }
        }
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          setWorksFeedback({ text: data.error || 'Не вдалося видалити заявку.', isError: true });
          return;
        }
        clearDraft(getGuestWorkEditDraftKey(kind, id));
        if (kind === 'poem') {
          onPoemDeleted(id);
        } else {
          onProseDeleted(id);
        }
      } catch {
        setWorksFeedback({ text: 'Помилка з’єднання із сервером.', isError: true });
      } finally {
        setDeletingWorkKey(null);
      }
    },
    [clearingRejected, deletingWorkKey, fetchValidToken, getGuestToken, onPoemDeleted, onProseDeleted]
  );

  const handleClearRejectedWorks = useCallback(async () => {
    if (clearingRejected || deletingWorkKey) return;
    const hasRejectedPoems = myWorksList.some(
      (entry) => entry.kind === 'poem' && entry.item.status === 'rejected'
    );
    const hasRejectedProse = myWorksList.some(
      (entry) => entry.kind === 'prose' && entry.item.status === 'rejected'
    );
    if (!hasRejectedPoems && !hasRejectedProse) return;

    setClearingRejected(true);
    setWorksFeedback(null);
    try {
      let token = await fetchValidToken();
      if (!token) {
        setWorksFeedback({ text: 'Потрібна повторна авторизація.', isError: true });
        return;
      }

      const callDelete = async (url: string, authToken: string) => {
        let res = await fetch(url, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${authToken}` },
        });
        if (res.status === 401) {
          const refreshed = await getGuestToken(true);
          if (refreshed && refreshed !== authToken) {
            token = refreshed;
            res = await fetch(url, {
              method: 'DELETE',
              headers: { Authorization: `Bearer ${refreshed}` },
            });
          }
        }
        return res;
      };

      const deletedPoemIds: string[] = [];
      const deletedProseIds: string[] = [];

      if (hasRejectedPoems) {
        const res = await callDelete('/api/poems/my-submissions/rejected', token);
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          deletedIds?: string[];
        };
        if (!res.ok) {
          setWorksFeedback({
            text: data.error || 'Не вдалося очистити відхилені вірші.',
            isError: true,
          });
          return;
        }
        if (Array.isArray(data.deletedIds)) {
          deletedPoemIds.push(...data.deletedIds);
        }
      }

      if (hasRejectedProse) {
        const res = await callDelete('/api/prose/my-submissions/rejected', token);
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          deletedIds?: string[];
        };
        if (!res.ok) {
          setWorksFeedback({
            text: data.error || 'Не вдалося очистити відхилену прозу.',
            isError: true,
          });
          return;
        }
        if (Array.isArray(data.deletedIds)) {
          deletedProseIds.push(...data.deletedIds);
        }
      }

      for (const id of deletedPoemIds) clearDraft(getGuestWorkEditDraftKey('poem', id));
      for (const id of deletedProseIds) clearDraft(getGuestWorkEditDraftKey('prose', id));
      onRejectedCleared(deletedPoemIds, deletedProseIds);
      setWorksFeedback({ text: 'Історію відхилених заявок очищено.' });
    } catch {
      setWorksFeedback({ text: 'Помилка з’єднання із сервером.', isError: true });
    } finally {
      setClearingRejected(false);
    }
  }, [clearingRejected, deletingWorkKey, fetchValidToken, getGuestToken, myWorksList, onRejectedCleared]);

  const userWorkRowProps = useMemo<VirtualUserWorkRowData>(
    () => ({
      works: myWorksList,
      onStartEditPoem: handleStartEditPoem,
      onStartEditProse: handleStartEditProse,
      onOpenPublished: onOpenPublishedWork,
      onDeleteRejected: (kind, id) => void handleDeleteRejectedWork(kind, id),
      deletingWorkKey,
      clearingRejected,
    }),
    [
      myWorksList,
      handleStartEditPoem,
      handleStartEditProse,
      onOpenPublishedWork,
      handleDeleteRejectedWork,
      deletingWorkKey,
      clearingRejected,
    ]
  );

  const handleUploadEditPhotos = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0 || !editDraft) return;

    const endpoint =
      editDraft.kind === 'poem' ? '/api/poems/upload-image' : '/api/prose/upload-image';
    const currentUrls = editDraft.moodboardUrls || [];
    const remainingSlots = editDraft.kind === 'poem' ? 1 : Math.max(0, 8 - currentUrls.length);
    if (editDraft.kind === 'prose' && remainingSlots <= 0) {
      setWorksFeedback({ text: 'Можна додати щонайбільше 8 фотографій.', isError: true });
      return;
    }

    const filesToUpload = files.slice(0, remainingSlots);
    setUploadingEditPhoto(true);
    setWorksFeedback(null);
    try {
      let token = await fetchValidToken();
      if (!token) {
        setWorksFeedback({ text: 'Потрібна повторна авторизація.', isError: true });
        return;
      }

      const uploaded: string[] = [];
      let lastError = '';
      for (const file of filesToUpload) {
        try {
          const dataUrl = await readImageAsOptimizedDataUrl(file);
          let res = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ dataUrl }),
          });
          if (res.status === 401) {
            const refreshed = await getGuestToken(true);
            if (refreshed && refreshed !== token) {
              token = refreshed;
              res = await fetch(endpoint, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ dataUrl }),
              });
            }
          }
          const data = (await res.json().catch(() => ({}))) as { error?: string; url?: string };
          if (!res.ok || typeof data.url !== 'string' || !data.url) {
            lastError = data.error || 'Не вдалося завантажити фотографію.';
            continue;
          }
          uploaded.push(data.url);
        } catch {
          lastError = 'Помилка під час завантаження фотографії.';
        }
      }

      if (uploaded.length === 0) {
        setWorksFeedback({ text: lastError || 'Не вдалося завантажити фотографію.', isError: true });
        return;
      }

      if (editDraft.kind === 'poem') {
        const nextUrl = uploaded[0];
        let nextPalette: PoemImagePalette | null = null;
        try {
          nextPalette = await extractImagePalette(nextUrl);
        } catch {
          nextPalette = null;
        }
        setEditDraft((prev) =>
          prev && prev.kind === 'poem'
            ? { ...prev, imageUrl: nextUrl, imagePalette: nextPalette }
            : prev
        );
      } else {
        setEditDraft((prev) => {
          if (!prev || prev.kind !== 'prose') return prev;
          const next = [...(prev.moodboardUrls || [])];
          for (const url of uploaded) {
            if (!next.includes(url) && next.length < 8) {
              next.push(url);
            }
          }
          return { ...prev, moodboardUrls: next };
        });
      }
    } catch {
      setWorksFeedback({ text: 'Помилка під час завантаження фотографії.', isError: true });
    } finally {
      setUploadingEditPhoto(false);
    }
  };

  const handleSaveWorkEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editDraft || savingEdit || uploadingEditPhoto) return;
    const cleanTitle = editDraft.title.trim();
    const cleanContent = preserveFormattedText(editDraft.content);
    if (!cleanTitle) {
      setWorksFeedback({ text: 'Вкажіть назву твору.', isError: true });
      return;
    }
    if (!cleanContent.trim()) {
      setWorksFeedback({ text: 'Текст твору не може бути порожнім.', isError: true });
      return;
    }

    setSavingEdit(true);
    setWorksFeedback(null);
    try {
      let token = await fetchValidToken();
      if (!token) {
        setWorksFeedback({ text: 'Потрібна повторна авторизація.', isError: true });
        return;
      }

      const url =
        editDraft.kind === 'poem'
          ? `/api/poems/submissions/${encodeURIComponent(editDraft.id)}`
          : `/api/prose/submissions/${encodeURIComponent(editDraft.id)}`;
      const bodyPayload =
        editDraft.kind === 'poem'
          ? {
              title: cleanTitle,
              content: cleanContent,
              imageUrl: editDraft.imageUrl?.trim() ? editDraft.imageUrl.trim() : null,
              imagePalette: editDraft.imageUrl?.trim() ? editDraft.imagePalette ?? null : null,
            }
          : {
              title: cleanTitle,
              content: cleanContent,
              moodboardUrls:
                editDraft.moodboardUrls && editDraft.moodboardUrls.length > 0
                  ? editDraft.moodboardUrls
                  : null,
            };

      let res = await fetch(url, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(bodyPayload),
      });

      if (res.status === 401) {
        const refreshed = await getGuestToken(true);
        if (refreshed && refreshed !== token) {
          token = refreshed;
          res = await fetch(url, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(bodyPayload),
          });
        }
      }

      const data = (await res.json()) as {
        error?: string;
        submission?: PoemSubmission | ProseSubmission;
        unpublishedLive?: boolean;
      };
      if (!res.ok || !data.submission) {
        setWorksFeedback({
          text: data.error || 'Не вдалося зберегти оновлений твір.',
          isError: true,
        });
        return;
      }

      if (editDraft.kind === 'poem') {
        onPoemUpdated(data.submission as PoemSubmission);
      } else {
        onProseUpdated(data.submission as ProseSubmission);
      }

      clearDraft(getGuestWorkEditDraftKey(editDraft.kind, editDraft.id));
      setEditingWorkKey(null);
      setEditDraft(null);
      setWorksFeedback({
        text: data.unpublishedLive
          ? 'Зміни збережено! Твір надіслано на повторну перевірку адміністратором (до підтвердження він тимчасово прихований зі стрічки).'
          : 'Зміни збережено та надіслано на перевірку адміністратором.',
      });
      onCatalogUpdated?.();
    } catch {
      setWorksFeedback({ text: 'Помилка з’єднання із сервером.', isError: true });
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="space-y-3 pt-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-ink-muted dark:text-parchment">
          Ваші запропоновані вірші та проза
        </p>
        <div className="flex items-center gap-1.5">
          {hasRejectedWorks && (
            <button
              type="button"
              disabled={clearingRejected || Boolean(deletingWorkKey)}
              onClick={() => void handleClearRejectedWorks()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3 h-3" />
              <span>{clearingRejected ? 'Очищення...' : 'Очистити відхилені'}</span>
            </button>
          )}
          <button
            type="button"
            disabled={loadingMyWorks}
            onClick={onRefreshWorks}
            aria-label="Оновити мої твори"
            className="p-1.5 rounded-lg text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-elevated cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingMyWorks ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {worksFeedback && (
        <div
          role="status"
          className={`px-3 py-2 rounded-xl text-xs leading-relaxed flex items-start justify-between gap-2 ${
            worksFeedback.isError
              ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
              : 'bg-[#F2F6EE] dark:bg-[#2B332C] text-pine-dark dark:text-[#E5F2E6]'
          }`}
        >
          <span>{worksFeedback.text}</span>
          <button
            type="button"
            onClick={() => setWorksFeedback(null)}
            aria-label="Сховати"
            className="p-0.5 rounded hover:bg-black/5 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {loadingMyWorks && myWorksList.length === 0 ? (
        <div className="py-8 text-center text-xs text-ink-muted dark:text-parchment">
          Завантаження ваших творів...
        </div>
      ) : myWorksList.length === 0 ? (
        <div className="py-8 text-center space-y-2 rounded-xl bg-white dark:bg-night-card p-5 text-ink-muted dark:text-parchment">
          <BookOpen className="w-5 h-5 mx-auto opacity-45" strokeWidth={1.6} />
          <p className="text-xs">
            Ви ще не пропонували власних віршів або прози.
          </p>
        </div>
      ) : myWorksList.length > 8 && !editingWorkKey ? (
        <div className="h-[min(54vh,420px)] w-full overflow-hidden">
          <List
            rowCount={myWorksList.length}
            rowHeight={worksRowHeight}
            rowComponent={VirtualUserWorkRow}
            rowProps={userWorkRowProps}
            overscanCount={3}
            className="h-full w-full overflow-x-hidden"
          />
        </div>
      ) : (
        <div className="space-y-2.5 max-h-[54vh] overflow-y-auto pr-1">
          {myWorksList.map((entry) => {
            const sub = entry.item;
            const workKey = `${entry.kind}:${sub.id}`;
            const isEditing = editingWorkKey === workKey && editDraft !== null;
            const isApproved = sub.status === 'approved';
            const isRejected = sub.status === 'rejected';
            const workStatusValue: ProseStatus = sub.workStatus || 'completed';

            if (!isEditing) {
              return (
                <UserWorkSummaryCard
                  key={workKey}
                  entry={entry}
                  onStartEditPoem={handleStartEditPoem}
                  onStartEditProse={handleStartEditProse}
                  onOpenPublished={onOpenPublishedWork}
                  onDeleteRejected={(kind, id) => void handleDeleteRejectedWork(kind, id)}
                  deletingWorkKey={deletingWorkKey}
                  clearingRejected={clearingRejected}
                />
              );
            }

            return (
              <div
                key={workKey}
                className="p-3.5 rounded-xl bg-white dark:bg-night-card space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 mb-1">
                      <span className="px-1.5 py-0.5 rounded bg-paper-warm dark:bg-night-elevated text-xs font-semibold text-ink-muted dark:text-parchment">
                        {entry.kind === 'poem' ? 'Вірш' : 'Проза'}
                      </span>
                      {entry.kind === 'prose' && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-xs font-semibold ${
                            workStatusValue === 'completed'
                              ? 'bg-emerald-50 text-emerald-800 dark:bg-night-elevated dark:text-silver'
                              : 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                          }`}
                        >
                          {workStatusValue === 'completed' ? 'Закінчено' : 'У процесі'}
                        </span>
                      )}
                    </div>
                    <p className="text-sm font-semibold text-ink dark:text-cream">
                      {sub.title}
                    </p>
                    <p className="text-xs text-ink-muted dark:text-parchment">
                      {entry.kind === 'poem'
                        ? (sub as PoemSubmission).cycle || 'Стрічка віршів'
                        : (sub as ProseSubmission).genre || 'Оповідання'}
                      {' · '}
                      {new Date(sub.updatedAt || sub.createdAt).toLocaleDateString('uk-UA')}
                    </p>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-xs font-semibold shrink-0 ${
                      isApproved
                        ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                        : isRejected
                          ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                          : 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                    }`}
                  >
                    {isApproved ? (
                      <>
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Опубліковано</span>
                      </>
                    ) : isRejected ? (
                      <>
                        <XCircle className="w-3 h-3" />
                        <span>Відхилено</span>
                      </>
                    ) : (
                      <>
                        <Clock className="w-3 h-3" />
                        <span>На розгляді</span>
                      </>
                    )}
                  </span>
                </div>

                <form
                  onSubmit={handleSaveWorkEdit}
                  className="p-3 rounded-xl bg-paper dark:bg-night-panel space-y-2.5"
                >
                  <p className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50/90 dark:bg-amber-950/40 px-2.5 py-2 rounded-lg leading-relaxed">
                    Після збереження правок твір знову надійде на підтвердження адміністратору (і тимчасово не показуватиметься на сайті до схвалення).
                  </p>

                  <div>
                    <label className="block text-xs font-medium text-ink-muted dark:text-parchment mb-1">
                      Назва *
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={editDraft.kind === 'poem' ? 200 : 240}
                      value={editDraft.title}
                      onChange={(e) =>
                        setEditDraft({ ...editDraft, title: e.target.value })
                      }
                      className="w-full bg-paper-warm dark:bg-night-lift rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:bg-white dark:focus:bg-night-elevated"
                    />
                  </div>

                  <ProseTextarea
                    label="Текст *"
                    required
                    rows={editDraft.kind === 'prose' ? 12 : 9}
                    minHeightClass={editDraft.kind === 'prose' ? 'min-h-[280px]' : 'min-h-[200px]'}
                    maxLength={editDraft.kind === 'poem' ? 50000 : 250000}
                    statsMode={editDraft.kind === 'prose' ? 'pages' : 'chars'}
                    value={editDraft.content}
                    onChange={(val) =>
                      setEditDraft({ ...editDraft, content: val })
                    }
                    helperText="Відступи, абзаци й перенесення рядків зберігаються."
                    fullscreenTitle={editDraft.title.trim() || sub.title}
                  />

                  {editDraft.kind === 'poem' ? (
                    <div>
                      <label className="block text-xs font-medium text-ink-muted dark:text-parchment mb-1">
                        Фотографія (необов’язково)
                      </label>
                      {editDraft.imageUrl ? (
                        <div className="p-2.5 rounded-lg bg-paper-warm dark:bg-night-lift flex flex-wrap items-center gap-2.5">
                          <img
                            src={editDraft.imageUrl}
                            alt={editDraft.title.trim() || sub.title}
                            className="w-20 h-14 rounded-lg object-cover bg-white dark:bg-night-panel shrink-0"
                          />
                          <div className="flex flex-wrap items-center gap-1.5">
                            <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-night-panel text-xs font-medium cursor-pointer hover:bg-paper-oat dark:hover:bg-night-elevated">
                              <ImagePlus className="w-3.5 h-3.5 text-pine dark:text-silver" />
                              <span>{uploadingEditPhoto ? 'Завантаження...' : 'Замінити фото'}</span>
                              <input
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/gif"
                                disabled={uploadingEditPhoto}
                                onChange={(ev) => void handleUploadEditPhotos(ev)}
                                className="sr-only"
                              />
                            </label>
                            <button
                              type="button"
                              disabled={uploadingEditPhoto}
                              onClick={() =>
                                setEditDraft({ ...editDraft, imageUrl: '', imagePalette: null })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-rose-700 dark:text-rose-300 bg-rose-50/85 dark:bg-rose-950/35 hover:bg-rose-100 dark:hover:bg-rose-950/60 cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>Прибрати</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="p-2.5 rounded-lg bg-paper-warm dark:bg-night-lift flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs text-ink-muted dark:text-parchment">
                            PNG, JPG, WEBP або GIF до 6 МБ
                          </span>
                          <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-night-panel text-xs font-semibold cursor-pointer hover:bg-paper-oat dark:hover:bg-night-elevated">
                            <ImagePlus className="w-3.5 h-3.5 text-pine dark:text-silver" />
                            <span>{uploadingEditPhoto ? 'Завантаження...' : 'Завантажити фото'}</span>
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp,image/gif"
                              disabled={uploadingEditPhoto}
                              onChange={(ev) => void handleUploadEditPhotos(ev)}
                              className="sr-only"
                            />
                          </label>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs font-medium text-ink-muted dark:text-parchment mb-1">
                        Фотографії (необов’язково, {(editDraft.moodboardUrls || []).length}/8)
                      </label>
                      <div className="p-2.5 rounded-lg bg-paper-warm dark:bg-night-lift space-y-2.5">
                        {(editDraft.moodboardUrls || []).length > 0 && (
                          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                            {(editDraft.moodboardUrls || []).map((url, idx) => (
                              <div
                                key={`${url}-${idx}`}
                                className="relative aspect-[4/3] rounded-lg overflow-hidden bg-white dark:bg-night-panel"
                              >
                                <img
                                  src={url}
                                  alt={`Фото ${idx + 1}`}
                                  className="w-full h-full object-cover"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditDraft({
                                      ...editDraft,
                                      moodboardUrls: (editDraft.moodboardUrls || []).filter(
                                        (_, i) => i !== idx
                                      ),
                                    })
                                  }
                                  aria-label={`Прибрати фото ${idx + 1}`}
                                  className="absolute top-1 right-1 p-0.5 rounded-full bg-ink/70 text-white hover:bg-rose-700 cursor-pointer"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                        {(editDraft.moodboardUrls || []).length < 8 && (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs text-ink-muted dark:text-parchment">
                              PNG, JPG, WEBP або GIF до 6 МБ
                            </span>
                            <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-night-panel text-xs font-semibold cursor-pointer hover:bg-paper-oat dark:hover:bg-night-elevated">
                              <ImagePlus className="w-3.5 h-3.5 text-pine dark:text-silver" />
                              <span>{uploadingEditPhoto ? 'Завантаження...' : 'Додати фото'}</span>
                              <input
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/gif"
                                multiple
                                disabled={uploadingEditPhoto}
                                onChange={(ev) => void handleUploadEditPhotos(ev)}
                                className="sr-only"
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={savingEdit || uploadingEditPhoto}
                      onClick={() => {
                        if (editDraft) {
                          clearDraft(getGuestWorkEditDraftKey(editDraft.kind, editDraft.id));
                        }
                        setEditingWorkKey(null);
                        setEditDraft(null);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-paper-warm dark:bg-night-hover text-xs font-medium cursor-pointer"
                    >
                      Скасувати
                    </button>
                    <button
                      type="submit"
                      disabled={savingEdit || uploadingEditPhoto}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-ink text-paper dark:bg-cream dark:text-ink text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>
                        {savingEdit ? 'Збереження...' : 'Зберегти й на перевірку'}
                      </span>
                    </button>
                  </div>
                </form>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
