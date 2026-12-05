import {
  Check,
  ChevronDown,
  ChevronUp,
  FileText,
  FolderOpen,
  FolderPlus,
  ImagePlus,
  MoreHorizontal,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  memo,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  getProseEffectivePriceUah,
  type ProseAccessMode,
  type ProseStatus,
  type ProseTag,
  type ProseWork,
} from '../../types.ts';
import { PROSE_WORDS_PER_PAGE } from '../../utils/prosePagination.ts';
import { getProseTagPreset } from '../../utils/proseTagColors.ts';
import { ProseTextarea } from '../ProseTextarea.tsx';
import { getProseItemAccessMode } from './studioWorksHelpers.ts';

interface StudioProseWorkRowProps {
  work: ProseWork;
  proseAuthDiscountDraft: string;
  proseTags: ProseTag[];
  priceDraft: string;
  onPriceDraftChange: (value: string) => void;
  uploadingProsePdfId: string | null;
  onUploadProsePdfFile: (file: File, proseId: string) => void;
  onClearProsePdf: (proseId: string) => void;
  onUpdateAccessMode: (work: ProseWork, nextMode: ProseAccessMode, nextPriceUah?: number) => void;
  onUpdateStatus: (work: ProseWork, nextStatus: ProseStatus | null) => void;
  onToggleTag: (work: ProseWork, tagId: string) => void;
  onDeleteWork: (id: string) => void;
  expandedFolder: boolean;
  onToggleFolder: () => void;
  newChapterTitle: string;
  onNewChapterTitleChange: (val: string) => void;
  newChapterDate: string;
  onNewChapterDateChange: (val: string) => void;
  newChapterContent: string;
  onNewChapterContentChange: (val: string) => void;
  savingChapter: boolean;
  onImportChapterTextFile: (e: ChangeEvent<HTMLInputElement>) => void;
  onAddChapter: (proseId: string, e: FormEvent) => void;
  onDeleteChapter: (proseId: string, chapterId: string) => void;
  expandedPhotos: boolean;
  onTogglePhotos: () => void;
  cardPhotoBusy: boolean;
  cardPhotoUrlDraft: string;
  onCardPhotoUrlDraftChange: (val: string) => void;
  onSaveCardPhotos: (work: ProseWork, nextUrls: string[]) => void;
  onUploadCardPhoto: (work: ProseWork, e: ChangeEvent<HTMLInputElement>) => void;
  onAddCardPhotoUrl: (work: ProseWork) => void;
}

const INPUT_CLASS =
  'w-full min-h-[40px] px-3 py-2 text-[13px] bg-paper-warm dark:bg-night-deep rounded-lg text-ink dark:text-cream-soft placeholder:text-ink-muted/70 dark:placeholder:text-sandstone/70 focus:bg-white dark:focus:bg-night-elevated focus:outline-none transition-colors';

export const StudioProseWorkRow = memo(function StudioProseWorkRow({
  work: p,
  proseAuthDiscountDraft,
  proseTags,
  priceDraft,
  onPriceDraftChange,
  uploadingProsePdfId,
  onUploadProsePdfFile,
  onClearProsePdf,
  onUpdateAccessMode,
  onUpdateStatus,
  onToggleTag,
  onDeleteWork,
  expandedFolder,
  onToggleFolder,
  newChapterTitle,
  onNewChapterTitleChange,
  newChapterDate,
  onNewChapterDateChange,
  newChapterContent,
  onNewChapterContentChange,
  savingChapter,
  onImportChapterTextFile,
  onAddChapter,
  onDeleteChapter,
  expandedPhotos,
  onTogglePhotos,
  cardPhotoBusy,
  cardPhotoUrlDraft,
  onCardPhotoUrlDraftChange,
  onSaveCardPhotos,
  onUploadCardPhoto,
  onAddCardPhotoUrl,
}: StudioProseWorkRowProps) {
  const pMode = getProseItemAccessMode(p);
  const [isEditing, setIsEditing] = useState(() => expandedFolder || expandedPhotos);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDeleteChapterId, setConfirmDeleteChapterId] = useState<string | null>(null);
  const [draftAccessMode, setDraftAccessMode] = useState<ProseAccessMode>(pMode);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (expandedFolder || expandedPhotos) {
      setIsEditing(true);
    }
  }, [expandedFolder, expandedPhotos]);

  useEffect(() => {
    setDraftAccessMode(pMode);
  }, [p.id, pMode]);

  useEffect(() => {
    if (!menuOpen) {
      setConfirmDelete(false);
      return;
    }
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const activeDiscountPct = Math.max(0, Math.min(90, Number(proseAuthDiscountDraft) || 0));
  const parsedDraftPrice = Number(priceDraft);
  const resolvedDraftPrice = Number.isFinite(parsedDraftPrice)
    ? Math.round(parsedDraftPrice)
    : Number(p.priceUah || 75);
  const priceInvalid =
    draftAccessMode === 'paid' && (!Number.isFinite(parsedDraftPrice) || parsedDraftPrice < 10);

  const discountedDraftPreview =
    draftAccessMode === 'paid' && activeDiscountPct > 0 && !priceInvalid
      ? getProseEffectivePriceUah(resolvedDraftPrice, activeDiscountPct, true)
      : null;

  const isAccessDirty =
    draftAccessMode !== pMode ||
    (draftAccessMode === 'paid' && resolvedDraftPrice !== Math.round(p.priceUah || 0));

  const accessPillLabel =
    pMode === 'paid'
      ? `Платний · ${p.priceUah || 0} ₴`
      : pMode === 'authorized'
        ? 'Для зареєстрованих'
        : 'Відкритий';

  const accessPillClass =
    pMode === 'paid'
      ? 'bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
      : pMode === 'authorized'
        ? 'bg-[#EEF3E8] text-[#1E462A] dark:bg-emerald-950/60 dark:text-emerald-200'
        : 'bg-paper-warm text-ink-muted dark:bg-night-panel dark:text-sandstone';

  return (
    <div className="px-4 py-3 rounded-xl bg-paper dark:bg-night-card space-y-3">
      {/* Collapsed row */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <span className="text-[13px] font-medium text-ink-muted dark:text-sandstone shrink-0">
            {p.isCommunity ? `Проза · ${p.authorName || 'Читач'}` : 'Проза'}
          </span>
          <span className="text-sm font-semibold text-ink dark:text-cream-soft truncate">
            {p.title}
          </span>
          <span
            className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium tabular-nums shrink-0 ${accessPillClass}`}
          >
            {accessPillLabel}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setIsEditing((prev) => !prev)}
            aria-expanded={isEditing}
            aria-label={`Редагувати твір ${p.title}`}
            className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-[13px] font-medium transition-colors cursor-pointer ${
              isEditing
                ? 'bg-paper-sand dark:bg-night-elevated text-ink dark:text-cream-soft font-semibold'
                : 'text-ink dark:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-elevated'
            }`}
          >
            <span>{isEditing ? 'Згорнути' : 'Редагувати'}</span>
            {isEditing ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>

          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label={`Меню дій для твору ${p.title}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-elevated transition-colors cursor-pointer"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {menuOpen && (
              <div
                role="menu"
                aria-label={`Дії для ${p.title}`}
                className="absolute right-0 top-full mt-1 z-30 min-w-[220px] p-1.5 rounded-xl bg-white dark:bg-night-elevated shadow-lg ring-1 ring-paper-stone/70 dark:ring-white/10 space-y-1"
              >
                {!confirmDelete ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setConfirmDelete(true)}
                    className="w-full min-h-[40px] px-3 rounded-lg flex items-center gap-2 text-[13px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer text-left"
                  >
                    <Trash2 className="w-4 h-4 shrink-0" />
                    <span>Видалити</span>
                  </button>
                ) : (
                  <div className="p-2 space-y-2">
                    <p className="text-xs font-medium text-ink dark:text-cream-soft">
                      Видалити «{p.title}»?
                    </p>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onDeleteWork(p.id);
                        }}
                        className="flex-1 min-h-[40px] px-3 rounded-lg text-xs font-semibold bg-rose-700 text-white hover:bg-rose-800 transition-colors cursor-pointer"
                      >
                        Так, видалити
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="flex-1 min-h-[40px] px-3 rounded-lg text-xs font-medium bg-paper-warm dark:bg-night-panel text-ink dark:text-cream-soft hover:bg-paper-sand dark:hover:bg-night-soft transition-colors cursor-pointer"
                      >
                        Скасувати
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Expanded editing panel */}
      {isEditing && (
        <div className="pt-3 border-t border-paper-sand/80 dark:border-night-elevated space-y-5">
          {/* 1. Доступ */}
          <section className="space-y-2.5">
            <h5 className="text-xs font-semibold text-ink-muted dark:text-sandstone">Доступ</h5>

            <div className="flex flex-wrap items-center gap-2.5">
              <div
                className="inline-flex flex-wrap items-center gap-1 p-1 bg-paper-warm dark:bg-night-panel rounded-xl"
                role="group"
                aria-label={`Доступ для ${p.title}`}
              >
                {(['public', 'authorized', 'paid'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setDraftAccessMode(mode)}
                    className={`min-h-[40px] px-3.5 rounded-lg text-[13px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      draftAccessMode === mode
                        ? 'bg-pear-pine-gradient text-white font-semibold'
                        : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
                    }`}
                  >
                    {mode === 'public'
                      ? 'Відкритий'
                      : mode === 'authorized'
                        ? 'Для зареєстрованих'
                        : 'Платний'}
                  </button>
                ))}
              </div>

              {draftAccessMode === 'paid' && (
                <div className="inline-flex items-center gap-2 bg-paper-warm dark:bg-night-panel rounded-xl px-3 min-h-[42px]">
                  <label
                    htmlFor={`prose-price-${p.id}`}
                    className="text-[13px] text-ink-muted dark:text-sandstone"
                  >
                    Ціна
                  </label>
                  <input
                    id={`prose-price-${p.id}`}
                    type="number"
                    min={10}
                    value={priceDraft}
                    onChange={(e) => onPriceDraftChange(e.target.value)}
                    aria-label={`Ціна для ${p.title}`}
                    className="w-20 min-h-[40px] py-1 text-[13px] font-mono tabular-nums bg-transparent text-ink dark:text-cream-soft focus:outline-none"
                  />
                  <span className="text-[13px] font-mono text-ink-muted dark:text-sandstone">₴</span>
                </div>
              )}

              <button
                type="button"
                disabled={!isAccessDirty || priceInvalid}
                onClick={() =>
                  onUpdateAccessMode(
                    p,
                    draftAccessMode,
                    draftAccessMode === 'paid' ? Math.max(10, resolvedDraftPrice) : undefined
                  )
                }
                className="btn-editorial-primary min-h-[40px] px-4 text-[13px]"
              >
                Зберегти
              </button>
            </div>

            {priceInvalid && (
              <p className="text-xs text-rose-700 dark:text-rose-300">
                Мінімальна ціна для платного твору — 10 ₴.
              </p>
            )}

            {discountedDraftPreview !== null && (
              <p className="text-xs text-ink-muted dark:text-sandstone tabular-nums">
                Знижка для зареєстрованих читачів ({activeDiscountPct}%): {discountedDraftPreview} ₴
              </p>
            )}
          </section>

          {/* 2. Файли і розділи */}
          <section className="space-y-3">
            <h5 className="text-xs font-semibold text-ink-muted dark:text-sandstone">
              Файли і розділи
            </h5>

            <div className="flex flex-wrap items-center gap-2">
              <label className="btn-editorial-secondary min-h-[40px] px-3.5 text-[13px] cursor-pointer">
                <Upload className="w-4 h-4 text-pine dark:text-silver" />
                <span>
                  {uploadingProsePdfId === p.id
                    ? 'Завантаження...'
                    : p.hasPdf || p.pdfFileName
                      ? 'Оновити PDF'
                      : 'Додати PDF'}
                </span>
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onUploadProsePdfFile(file, p.id);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </label>

              {(p.hasPdf || p.pdfFileName) && (
                <button
                  type="button"
                  onClick={() => onClearProsePdf(p.id)}
                  className="btn-editorial-ghost min-h-[40px] px-3 text-[13px]"
                  title={p.pdfFileName || 'Прибрати PDF'}
                >
                  <FileText className="w-4 h-4" />
                  <span>Прибрати PDF{p.pdfFileName ? ` (${p.pdfFileName})` : ''}</span>
                </button>
              )}

              <button
                type="button"
                onClick={onToggleFolder}
                aria-expanded={expandedFolder}
                className={`inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-lg text-[13px] font-medium cursor-pointer whitespace-nowrap transition-colors ${
                  expandedFolder
                    ? 'bg-pear-pine-gradient text-white'
                    : 'bg-paper-warm dark:bg-night-panel text-ink dark:text-cream-soft hover:bg-paper-sand dark:hover:bg-night-elevated'
                }`}
              >
                <FolderPlus className="w-4 h-4" />
                <span className="tabular-nums">Розділи ({(p.chapters || []).length})</span>
              </button>

              <button
                type="button"
                onClick={onTogglePhotos}
                aria-expanded={expandedPhotos}
                className={`inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-lg text-[13px] font-medium cursor-pointer whitespace-nowrap transition-colors ${
                  expandedPhotos
                    ? 'bg-pear-pine-gradient text-white'
                    : 'bg-paper-warm dark:bg-night-panel text-ink dark:text-cream-soft hover:bg-paper-sand dark:hover:bg-night-elevated'
                }`}
              >
                <ImagePlus className="w-4 h-4" />
                <span className="tabular-nums">Фото ({(p.moodboardUrls || []).length})</span>
              </button>
            </div>

            {expandedFolder && (
              <div className="p-4 rounded-xl bg-white dark:bg-night-panel space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-ink dark:text-cream-soft">
                    <FolderOpen className="w-4 h-4 text-pine dark:text-silver" />
                    <span>Тека твору · {(p.chapters || []).length + 1} ч.</span>
                  </div>
                  <span className="text-xs text-ink-muted dark:text-sandstone">
                    {p.isPaid && (p.priceUah || 0) > 0
                      ? 'Платний твір: розділи відкриються після покупки'
                      : 'Доступні читачам одразу'}
                  </span>
                </div>

                {(p.chapters || []).length > 0 && (
                  <div className="space-y-1.5">
                    {(p.chapters || []).map((ch, chIdx) => (
                      <div
                        key={ch.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-paper dark:bg-night-card"
                      >
                        <div className="min-w-0">
                          <p className="text-[13px] font-medium text-ink dark:text-cream-soft truncate">
                            {chIdx + 2}. {ch.title}
                          </p>
                          <p className="text-xs font-mono text-ink-muted dark:text-sandstone tabular-nums">
                            {ch.publishedAt}
                          </p>
                        </div>
                        {confirmDeleteChapterId === ch.id ? (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteChapterId(null);
                                onDeleteChapter(p.id, ch.id);
                              }}
                              className="min-h-[40px] px-3 rounded-lg text-xs font-semibold bg-rose-700 hover:bg-rose-800 text-white cursor-pointer"
                            >
                              Видалити
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteChapterId(null)}
                              className="btn-editorial-ghost min-h-[40px] px-2.5 text-xs"
                            >
                              Скасувати
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteChapterId(ch.id)}
                            className="btn-editorial-ghost min-h-[40px] min-w-[40px] px-0 shrink-0"
                            aria-label={`Видалити розділ ${ch.title}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <form onSubmit={(e) => onAddChapter(p.id, e)} className="space-y-2.5 pt-1">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="text"
                      required
                      minLength={2}
                      maxLength={140}
                      value={newChapterTitle}
                      onChange={(e) => onNewChapterTitleChange(e.target.value)}
                      placeholder="Назва нового розділу"
                      className={`sm:col-span-2 ${INPUT_CLASS}`}
                    />
                    <input
                      type="date"
                      value={newChapterDate}
                      onChange={(e) => onNewChapterDateChange(e.target.value)}
                      className={`${INPUT_CLASS} font-mono`}
                    />
                  </div>
                  <ProseTextarea
                    label="Текст нового розділу *"
                    required
                    minLength={2}
                    rows={11}
                    minHeightClass="min-h-[260px]"
                    statsMode="pages"
                    value={newChapterContent}
                    onChange={onNewChapterContentChange}
                    placeholder={`Текст нового розділу (автоматично розбивається по ${PROSE_WORDS_PER_PAGE} слів на сторінку)...`}
                    helperText="Абзаци, відступи й переноси рядків зберігаються."
                    fullscreenTitle={`${p.title} — ${newChapterTitle.trim() || 'Новий розділ'}`}
                    headerActions={
                      <label className="btn-editorial-secondary min-h-[40px] py-1.5 px-3 text-xs cursor-pointer">
                        <Upload className="w-3.5 h-3.5 text-pine dark:text-silver" />
                        <span>Завантажити .txt / .md</span>
                        <input
                          type="file"
                          accept=".txt,.md,text/plain,text/markdown"
                          onChange={onImportChapterTextFile}
                          className="hidden"
                        />
                      </label>
                    }
                  />
                  <button
                    type="submit"
                    disabled={savingChapter}
                    className="btn-editorial-primary min-h-[40px] px-4 text-[13px]"
                  >
                    <Plus className="w-4 h-4" />
                    <span>{savingChapter ? 'Збереження...' : 'Додати розділ'}</span>
                  </button>
                </form>
              </div>
            )}

            {expandedPhotos && (
              <div className="p-4 rounded-xl bg-white dark:bg-night-panel space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-ink dark:text-cream-soft">
                    <ImagePlus className="w-4 h-4 text-pine dark:text-silver" />
                    <span>Фото твору ({(p.moodboardUrls || []).length}/20)</span>
                  </div>
                  <span className="text-xs text-ink-muted dark:text-sandstone">
                    Перше фото стає обкладинкою картки
                  </span>
                </div>

                {(p.moodboardUrls || []).length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2.5">
                    {(p.moodboardUrls || []).map((url, idx) => (
                      <div
                        key={`${url}-${idx}`}
                        className="relative rounded-lg overflow-hidden aspect-[4/3] bg-paper-warm dark:bg-night-deep"
                      >
                        <img
                          src={url}
                          alt={`${p.title} — фото ${idx + 1}`}
                          width={400}
                          height={300}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                        {idx === 0 && (
                          <span className="absolute left-1.5 bottom-1.5 px-2 py-0.5 rounded bg-black/75 text-white text-xs font-medium">
                            Обкладинка
                          </span>
                        )}
                        <button
                          type="button"
                          disabled={cardPhotoBusy}
                          onClick={() => {
                            const nextUrls = (p.moodboardUrls || []).filter((_, i) => i !== idx);
                            onSaveCardPhotos(p, nextUrls);
                          }}
                          aria-label="Прибрати фото"
                          className="absolute top-1 right-1 min-w-[40px] min-h-[40px] rounded-full bg-black/70 text-white flex items-center justify-center cursor-pointer disabled:opacity-50"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {(p.moodboardUrls || []).length < 20 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="btn-editorial-secondary w-full justify-center min-h-[40px] text-[13px] cursor-pointer">
                      <Upload className="w-4 h-4 text-pine dark:text-silver" />
                      <span>{cardPhotoBusy ? 'Завантаження...' : 'Завантажити фото'}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        onChange={(e) => onUploadCardPhoto(p, e)}
                        disabled={cardPhotoBusy}
                        className="sr-only"
                      />
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={cardPhotoUrlDraft}
                        onChange={(e) => onCardPhotoUrlDraftChange(e.target.value)}
                        placeholder="Або посилання https://..."
                        className={`flex-1 ${INPUT_CLASS}`}
                      />
                      <button
                        type="button"
                        disabled={cardPhotoBusy || !cardPhotoUrlDraft.trim()}
                        onClick={() => onAddCardPhotoUrl(p)}
                        className="btn-editorial-secondary min-h-[40px] px-3.5 text-[13px] shrink-0 disabled:opacity-50"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Додати</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* 3. Позначки */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h5 className="text-xs font-semibold text-ink-muted dark:text-sandstone">
                Позначки
              </h5>
              <span className="text-xs font-mono tabular-nums text-ink-muted dark:text-sandstone">
                Обсяг: {p.pages} стор.
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label
                htmlFor={`prose-status-${p.id}`}
                className="text-[13px] font-medium text-ink dark:text-cream-soft"
              >
                Стан роботи
              </label>
              <select
                id={`prose-status-${p.id}`}
                value={p.status ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  onUpdateStatus(
                    p,
                    val === 'in_progress' || val === 'completed' ? val : null
                  );
                }}
                aria-label={`Стан роботи для ${p.title}`}
                className="min-h-[40px] px-3 py-2 rounded-lg text-[13px] bg-paper-warm dark:bg-night-panel text-ink dark:text-cream-soft focus:outline-none cursor-pointer"
              >
                <option value="">Не вказано</option>
                <option value="in_progress">У процесі</option>
                <option value="completed">Закінчено</option>
              </select>
            </div>

            {proseTags.length > 0 && (
              <div className="space-y-1.5">
                <span className="block text-[13px] font-medium text-ink dark:text-cream-soft">
                  Теги
                </span>
                <div className="flex items-center gap-2 overflow-x-auto pb-1">
                  {proseTags.map((tag) => {
                    const assigned = (p.tagIds || []).includes(tag.id);
                    const preset = getProseTagPreset(tag.color);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        onClick={() => onToggleTag(p, tag.id)}
                        aria-pressed={assigned}
                        style={assigned ? preset.badgeStyle : undefined}
                        className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-all cursor-pointer ${
                          assigned
                            ? preset.badgeClass
                            : 'bg-paper-warm dark:bg-night-panel text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
                        }`}
                      >
                        {assigned ? (
                          <Check className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <span
                            style={preset.swatchStyle}
                            className={`w-2 h-2 rounded-full shrink-0 ${preset.swatchClass}`}
                          />
                        )}
                        <span>{tag.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
});
