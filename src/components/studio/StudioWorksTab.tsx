import { ArrowLeft } from 'lucide-react';
import { lazy, memo, Suspense, useCallback, useEffect, useState } from 'react';
import type {
  BlogPost,
  Poem,
  PoemSubmission,
  ProseSubmission,
  ProseTag,
  ProseWork,
} from '../../types.ts';
import { StudioPoemSubmissionsPanel } from './StudioPoemSubmissionsPanel.tsx';
import { StudioProseSubmissionsPanel } from './StudioProseSubmissionsPanel.tsx';
import type { GetAuthHeadersFn } from './studioShared.ts';
import { StudioWorksListTab } from './StudioWorksListTab.tsx';
import {
  POEM_THEME_PRESETS,
  type PoemThemePreset,
  type UploadedProsePdfMeta,
  type WorksSubTab,
} from './studioWorksHelpers.ts';
import { useStudioCompose } from './useStudioCompose.ts';

export { POEM_THEME_PRESETS, type PoemThemePreset, type WorksSubTab };

const StudioWorksComposeTab = lazy(() => import('./StudioWorksComposeTab.tsx'));
const StudioWorksSettingsTab = lazy(() => import('./StudioWorksSettingsTab.tsx'));

interface StudioWorksTabProps {
  poems: Poem[];
  setPoems: (updater: (prev: Poem[]) => Poem[]) => void;
  poemSubmissions: PoemSubmission[];
  setPoemSubmissions: (updater: (prev: PoemSubmission[]) => PoemSubmission[]) => void;
  proseSubmissions: ProseSubmission[];
  setProseSubmissions: (updater: (prev: ProseSubmission[]) => ProseSubmission[]) => void;
  prose: ProseWork[];
  setProse: (updater: (prev: ProseWork[]) => ProseWork[]) => void;
  blog: BlogPost[];
  setBlog: (updater: (prev: BlogPost[]) => BlogPost[]) => void;
  proseTags: ProseTag[];
  setProseTags: (tags: ProseTag[]) => void;
  proseAuthDiscountDraft: string;
  setProseAuthDiscountDraft: (val: string) => void;
  proseTelegramDiscountDraft: string;
  setProseTelegramDiscountDraft: (val: string) => void;
  getAuthHeaders: GetAuthHeadersFn;
  setFeedback: (msg: string | null) => void;
  onCatalogUpdated: () => void;
  onReloadAuthorData: () => void;
  subTab: WorksSubTab;
  setSubTab: (tab: WorksSubTab) => void;
  requestedSubmissionKind?: 'poems' | 'prose' | null;
  onConsumeRequestedSubmissionKind?: () => void;
  onOpenTelegramSettings?: () => void;
}

export const StudioWorksTab = memo(function StudioWorksTab({
  poems,
  setPoems,
  poemSubmissions,
  setPoemSubmissions,
  proseSubmissions,
  setProseSubmissions,
  prose,
  setProse,
  blog,
  setBlog,
  proseTags,
  setProseTags,
  proseAuthDiscountDraft,
  setProseAuthDiscountDraft,
  proseTelegramDiscountDraft,
  setProseTelegramDiscountDraft,
  getAuthHeaders,
  setFeedback,
  onCatalogUpdated,
  onReloadAuthorData,
  subTab,
  setSubTab,
  requestedSubmissionKind,
  onConsumeRequestedSubmissionKind,
  onOpenTelegramSettings,
}: StudioWorksTabProps) {
  const [submissionKindTab, setSubmissionKindTab] = useState<'poems' | 'prose'>(() =>
    requestedSubmissionKind
      ? requestedSubmissionKind
      : proseSubmissions.some((s) => s.status === 'pending') &&
          !poemSubmissions.some((s) => s.status === 'pending')
        ? 'prose'
        : 'poems'
  );
  const [uploadingProsePdfId, setUploadingProsePdfId] = useState<string | null>(null);

  useEffect(() => {
    if (!requestedSubmissionKind) return;
    setSubmissionKindTab(requestedSubmissionKind);
    onConsumeRequestedSubmissionKind?.();
  }, [requestedSubmissionKind, onConsumeRequestedSubmissionKind]);

  const compose = useStudioCompose({
    poemsCount: poems.length,
    setPoems,
    setBlog,
    getAuthHeaders,
    setFeedback,
    onCatalogUpdated,
    onReloadAuthorData,
    setSubTab,
  });

  const { attachProsePdfMeta } = compose;

  const uploadProsePdfFile = useCallback(
    async (file: File, proseId?: string) => {
      const targetKey = proseId || 'new-prose-pdf';
      setUploadingProsePdfId(targetKey);
      setFeedback(null);
      try {
        const headers = await getAuthHeaders({
          'Content-Type': 'application/pdf',
          'X-File-Name': encodeURIComponent(file.name),
          ...(proseId ? { 'X-Prose-Id': proseId } : {}),
        });
        if (!headers) return;
        const response = await fetch('/api/author/upload-prose-pdf', {
          method: 'POST',
          headers,
          body: file,
        });
        const data = await response.json();
        if (!response.ok) {
          setFeedback(data.error || 'Не вдалося завантажити PDF-документ.');
          return;
        }

        if (proseId && data.prose) {
          setProse((prev) => prev.map((p) => (p.id === proseId ? data.prose : p)));
          setFeedback(`PDF «${data.fileName}» прикріплено до твору.`);
          onCatalogUpdated();
        } else {
          const meta: UploadedProsePdfMeta = {
            fileName: data.fileName,
            fileSize: data.fileSize,
            storageKey: data.storageKey,
          };
          attachProsePdfMeta(meta);
        }
      } catch {
        setFeedback('Помилка під час завантаження PDF-документа.');
      } finally {
        setUploadingProsePdfId(null);
      }
    },
    [attachProsePdfMeta, getAuthHeaders, onCatalogUpdated, setFeedback, setProse]
  );

  const pendingPoemSubmissionsCount = poemSubmissions.filter((s) => s.status === 'pending').length;
  const pendingProseSubmissionsCount = proseSubmissions.filter((s) => s.status === 'pending').length;
  const pendingSubmissionsCount = pendingPoemSubmissionsCount + pendingProseSubmissionsCount;

  return (
    <div className="space-y-6">
      {/* Sub-navigation bar: 2 tabs (Твори, Заявки читачів) */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => setSubTab('list')}
            className={`inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 rounded-lg text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              subTab === 'list'
                ? 'bg-ink dark:bg-cream-soft text-white dark:text-night font-semibold'
                : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated'
            }`}
          >
            <span>Твори</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('submissions')}
            className={`inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 rounded-lg text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              subTab === 'submissions'
                ? 'bg-ink dark:bg-cream-soft text-white dark:text-night font-semibold'
                : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated'
            }`}
          >
            <span>Заявки читачів</span>
            {pendingSubmissionsCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-red-700 text-white font-mono text-xs font-semibold tabular-nums">
                {pendingSubmissionsCount}
              </span>
            )}
          </button>
        </div>

        {(subTab === 'compose' || subTab === 'settings') && (
          <button
            type="button"
            onClick={() => setSubTab('list')}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-[13px] font-medium text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-elevated transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Назад до творів</span>
          </button>
        )}
      </div>

      {/* 1. Works List View */}
      {subTab === 'list' && (
        <StudioWorksListTab
          poems={poems}
          setPoems={setPoems}
          prose={prose}
          setProse={setProse}
          blog={blog}
          setBlog={setBlog}
          proseTags={proseTags}
          proseAuthDiscountDraft={proseAuthDiscountDraft}
          pendingSubmissionsCount={pendingSubmissionsCount}
          uploadingProsePdfId={uploadingProsePdfId}
          onUploadProsePdfFile={uploadProsePdfFile}
          getAuthHeaders={getAuthHeaders}
          setFeedback={setFeedback}
          onCatalogUpdated={onCatalogUpdated}
          onReloadAuthorData={onReloadAuthorData}
          setSubTab={setSubTab}
          onStartEditPoem={compose.handleStartEditPoem}
          onStartEditBlog={compose.handleStartEditBlog}
        />
      )}

      {/* 2. Compose New Work View */}
      {subTab === 'compose' && (
        <Suspense
          fallback={
            <div className="py-12 text-center text-xs text-ink-muted dark:text-sandstone">
              Завантаження редактора...
            </div>
          }
        >
          <StudioWorksComposeTab
            poemsCount={poems.length}
            proseTags={proseTags}
            compose={compose}
            uploadingNewPdf={uploadingProsePdfId === 'new-prose-pdf'}
            onUploadProsePdfFile={(file) => {
              void uploadProsePdfFile(file);
            }}
            setFeedback={setFeedback}
            setSubTab={setSubTab}
          />
        </Suspense>
      )}

      {/* 2b. Reader Submissions Moderation View (Poems + Prose) */}
      {subTab === 'submissions' && (
        <div className="space-y-4">
          <div
            role="tablist"
            aria-label="Тип заявок читачів"
            className="inline-flex items-center gap-1 p-1 rounded-xl bg-paper-sand dark:bg-night-deep"
          >
            <button
              type="button"
              role="tab"
              aria-selected={submissionKindTab === 'poems'}
              onClick={() => setSubmissionKindTab('poems')}
              className={`inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 rounded-lg text-[13px] font-medium cursor-pointer transition-colors ${
                submissionKindTab === 'poems'
                  ? 'bg-pear-pine-gradient text-white font-semibold shadow-2xs'
                  : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
              }`}
            >
              <span>Вірші</span>
              {pendingPoemSubmissionsCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-red-700 text-white font-mono text-xs font-semibold tabular-nums">
                  {pendingPoemSubmissionsCount}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={submissionKindTab === 'prose'}
              onClick={() => setSubmissionKindTab('prose')}
              className={`inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 rounded-lg text-[13px] font-medium cursor-pointer transition-colors ${
                submissionKindTab === 'prose'
                  ? 'bg-pear-pine-gradient text-white font-semibold shadow-2xs'
                  : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
              }`}
            >
              <span>Проза</span>
              {pendingProseSubmissionsCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-red-700 text-white font-mono text-xs font-semibold tabular-nums">
                  {pendingProseSubmissionsCount}
                </span>
              )}
            </button>
          </div>

          {submissionKindTab === 'poems' ? (
            <StudioPoemSubmissionsPanel
              submissions={poemSubmissions}
              setSubmissions={setPoemSubmissions}
              setPoems={setPoems}
              getAuthHeaders={getAuthHeaders}
              setFeedback={setFeedback}
              onCatalogUpdated={onCatalogUpdated}
              onReloadAuthorData={onReloadAuthorData}
            />
          ) : (
            <StudioProseSubmissionsPanel
              submissions={proseSubmissions}
              setSubmissions={setProseSubmissions}
              setProse={setProse}
              getAuthHeaders={getAuthHeaders}
              setFeedback={setFeedback}
              onCatalogUpdated={onCatalogUpdated}
              onReloadAuthorData={onReloadAuthorData}
            />
          )}
        </div>
      )}

      {/* 3. Prose Tags & Reader Discount Settings */}
      {subTab === 'settings' && (
        <Suspense
          fallback={
            <div className="py-12 text-center text-xs text-ink-muted dark:text-sandstone">
              Завантаження налаштувань...
            </div>
          }
        >
          <StudioWorksSettingsTab
            proseTags={proseTags}
            setProseTags={setProseTags}
            setProse={setProse}
            proseAuthDiscountDraft={proseAuthDiscountDraft}
            setProseAuthDiscountDraft={setProseAuthDiscountDraft}
            proseTelegramDiscountDraft={proseTelegramDiscountDraft}
            setProseTelegramDiscountDraft={setProseTelegramDiscountDraft}
            getAuthHeaders={getAuthHeaders}
            setFeedback={setFeedback}
            onCatalogUpdated={onCatalogUpdated}
            onTagDeleted={compose.removeTagFromDraft}
            onOpenTelegramSettings={onOpenTelegramSettings}
          />
        </Suspense>
      )}
    </div>
  );
});
