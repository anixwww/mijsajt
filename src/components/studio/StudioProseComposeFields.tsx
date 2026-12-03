import { CheckCircle2, Clock, ImagePlus, Plus, Upload, X } from 'lucide-react';
import type { ProseTag } from '../../types.ts';
import { countPagesForText, countProseWords, PROSE_WORDS_PER_PAGE } from '../../utils/prosePagination.ts';
import { getProseTagPreset } from '../../utils/proseTagColors.ts';
import {
  formatFileSize,
  STUDIO_INPUT_CLASS,
  STUDIO_INPUT_SM_CLASS,
  STUDIO_LABEL_CLASS,
} from './studioShared.ts';
import type { StudioComposeController } from './useStudioCompose.ts';

interface StudioProseComposeMetaFieldsProps {
  proseTags: ProseTag[];
  compose: StudioComposeController;
}

export function StudioProseComposeMetaFields({
  proseTags,
  compose,
}: StudioProseComposeMetaFieldsProps) {
  const {
    pubContent,
    pubProsePdfMeta,
    pubProsePages,
    setPubProsePages,
    pubProseDate,
    setPubProseDate,
    pubProseSlogan,
    setPubProseSlogan,
    pubProseStatus,
    setPubProseStatus,
    pubExcerpt,
    setPubExcerpt,
    pubProseTagIds,
    setPubProseTagIds,
  } = compose;

  return (
    <div className="space-y-4 pt-2">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className={STUDIO_LABEL_CLASS}>
            Кількість сторінок{' '}
            {pubProsePdfMeta && countProseWords(pubContent) < PROSE_WORDS_PER_PAGE
              ? '(PDF)'
              : `(авто · по ${PROSE_WORDS_PER_PAGE} слів)`}
          </label>
          {pubProsePdfMeta && countProseWords(pubContent) < PROSE_WORDS_PER_PAGE ? (
            <input
              type="number"
              min={1}
              required
              value={pubProsePages}
              onChange={(e) => setPubProsePages(e.target.value)}
              className={`${STUDIO_INPUT_CLASS} font-mono tabular-nums`}
            />
          ) : (
            <div className="w-full px-3 py-2 text-sm bg-paper-warm dark:bg-night-deep rounded-lg flex items-center justify-between gap-2">
              <span className="font-mono font-semibold text-ink dark:text-cream-soft tabular-nums">
                {pubContent.trim() ? Math.max(1, countPagesForText(pubContent)) : 0} стор.
              </span>
              <span className="text-xs font-mono text-ink-muted dark:text-sandstone tabular-nums">
                {countProseWords(pubContent).toLocaleString('uk-UA')} слів
              </span>
            </div>
          )}
        </div>

        <div>
          <label className={STUDIO_LABEL_CLASS}>Дата публікації</label>
          <input
            type="date"
            required
            value={pubProseDate}
            onChange={(e) => setPubProseDate(e.target.value)}
            className={`${STUDIO_INPUT_CLASS} font-mono`}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className={STUDIO_LABEL_CLASS}>Короткий слоган</label>
          <input
            type="text"
            maxLength={180}
            value={pubProseSlogan}
            onChange={(e) => setPubProseSlogan(e.target.value)}
            placeholder="Один рядок про настрій твору..."
            className={STUDIO_INPUT_CLASS}
          />
        </div>
        <div>
          <label className={STUDIO_LABEL_CLASS}>Готовність твору</label>
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => setPubProseStatus((prev) => (prev === 'completed' ? '' : 'completed'))}
              className={`inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                pubProseStatus === 'completed'
                  ? 'bg-emerald-50 text-emerald-800 dark:bg-night-elevated dark:text-silver'
                  : 'bg-paper dark:bg-night-card text-ink-muted dark:text-sandstone'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Закінчено</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setPubProseStatus((prev) => (prev === 'in_progress' ? '' : 'in_progress'))
              }
              className={`inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                pubProseStatus === 'in_progress'
                  ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                  : 'bg-paper dark:bg-night-card text-ink-muted dark:text-sandstone'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>У процесі</span>
            </button>
          </div>
        </div>
      </div>

      <div>
        <label className={STUDIO_LABEL_CLASS}>Короткий опис / анотація</label>
        <textarea
          rows={4}
          value={pubExcerpt}
          onChange={(e) => setPubExcerpt(e.target.value)}
          placeholder="Про що ця історія (кілька речень для картки твору)..."
          className={`${STUDIO_INPUT_CLASS} min-h-[108px] leading-relaxed whitespace-pre-wrap resize-y`}
        />
      </div>

      {proseTags.length > 0 && (
        <div>
          <label className={STUDIO_LABEL_CLASS}>Належність до збірки або книги</label>
          <div className="flex flex-wrap gap-1.5">
            {proseTags.map((tag) => {
              const preset = getProseTagPreset(tag.color);
              const selected = pubProseTagIds.includes(tag.id);
              return (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() =>
                    setPubProseTagIds((prev) =>
                      prev.includes(tag.id)
                        ? prev.filter((id) => id !== tag.id)
                        : [...prev, tag.id]
                    )
                  }
                  style={selected ? preset.badgeStyle : undefined}
                  className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    selected
                      ? `${preset.badgeClass} shadow-md`
                      : 'bg-paper dark:bg-night-card text-ink-muted dark:text-sandstone'
                  }`}
                >
                  <span
                    style={!selected ? preset.swatchStyle : undefined}
                    className={`w-2 h-2 rounded-full ${
                      selected ? 'bg-current opacity-85' : preset.swatchClass
                    }`}
                  />
                  <span>{tag.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

interface StudioProseComposeAccessFieldsProps {
  compose: StudioComposeController;
  uploadingNewPdf: boolean;
  onUploadProsePdfFile: (file: File) => void;
}

export function StudioProseComposeAccessFields({
  compose,
  uploadingNewPdf,
  onUploadProsePdfFile,
}: StudioProseComposeAccessFieldsProps) {
  const {
    pubProseAccessMode,
    setPubProseAccessMode,
    pubProsePrice,
    setPubProsePrice,
    pubProsePdfMeta,
    setPubProsePdfMeta,
    pubProseMoodboardUrls,
    setPubProseMoodboardUrls,
    prosePhotoUploadBusy,
    prosePhotoUrlDraft,
    setProsePhotoUrlDraft,
    handleUploadProseComposePhoto,
    handleAddProseComposePhotoUrl,
  } = compose;

  return (
    <div className="p-4 bg-paper dark:bg-night-card rounded-xl space-y-3.5">
      <div className="space-y-2">
        <span className="block text-xs font-medium text-ink-muted dark:text-sandstone">
          Режим доступу до твору
        </span>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="radiogroup">
          {(
            [
              { id: 'public', label: 'Відкритий' },
              { id: 'authorized', label: 'Авторизованим' },
              { id: 'paid', label: 'Платний' },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              role="radio"
              aria-checked={pubProseAccessMode === mode.id}
              onClick={() => setPubProseAccessMode(mode.id)}
              className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                pubProseAccessMode === mode.id
                  ? 'bg-pear-pine-gradient text-white'
                  : 'bg-white dark:bg-night-panel text-ink-muted dark:text-sandstone'
              }`}
            >
              {mode.label}
            </button>
          ))}
        </div>
      </div>

      {(pubProseAccessMode === 'paid' ||
        pubProseAccessMode === 'authorized' ||
        Boolean(pubProsePdfMeta)) && (
        <div className="flex flex-wrap items-end gap-4 pt-1">
          {pubProseAccessMode === 'paid' && (
            <div className="w-36">
              <label className={STUDIO_LABEL_CLASS}>Ціна (₴)</label>
              <input
                type="number"
                min={10}
                required
                value={pubProsePrice}
                onChange={(e) => setPubProsePrice(e.target.value)}
                className={`${STUDIO_INPUT_SM_CLASS} font-mono tabular-nums`}
              />
            </div>
          )}

          <div className="flex-1 min-w-[220px] flex flex-wrap items-center justify-between gap-2 p-2.5 bg-white dark:bg-night-panel rounded-lg">
            <div className="min-w-0">
              <p className="text-xs font-medium text-ink dark:text-cream-soft truncate">
                {pubProsePdfMeta
                  ? `${pubProsePdfMeta.fileName} (${formatFileSize(pubProsePdfMeta.fileSize)})`
                  : 'PDF-документ (необов’язково)'}
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <label className="btn-editorial-secondary min-h-[40px] px-3 text-xs cursor-pointer">
                <Upload className="w-3.5 h-3.5 text-pine dark:text-silver" />
                <span>
                  {uploadingNewPdf
                    ? 'Завантаження...'
                    : pubProsePdfMeta
                      ? 'Змінити'
                      : 'Завантажити PDF'}
                </span>
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onUploadProsePdfFile(file);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </label>
              {pubProsePdfMeta && (
                <button
                  type="button"
                  onClick={() => setPubProsePdfMeta(null)}
                  className="btn-editorial-ghost min-h-[40px] min-w-[40px] px-0"
                  aria-label="Прибрати PDF"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Prose Photos / Cover Upload */}
      <div className="p-3.5 bg-white dark:bg-night-panel rounded-xl space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink dark:text-cream-soft">
            <ImagePlus className="w-3.5 h-3.5 text-pine dark:text-silver" />
            <span>Фото до твору ({pubProseMoodboardUrls.length}/20)</span>
          </span>
          <span className="text-xs text-ink-muted dark:text-sandstone">
            Перше фото — обкладинка
          </span>
        </div>

        {pubProseMoodboardUrls.length > 0 && (
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
            {pubProseMoodboardUrls.map((url, idx) => (
              <div
                key={`${url}-${idx}`}
                className="relative rounded-lg overflow-hidden aspect-[4/3] bg-paper-warm dark:bg-night-deep"
              >
                <img
                  src={url}
                  alt={`Фото прози ${idx + 1}`}
                  width={400}
                  height={300}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover"
                />
                {idx === 0 && (
                  <span className="absolute left-1 bottom-1 px-1.5 py-0.5 rounded bg-black/75 text-white text-xs font-medium">
                    Обкладинка
                  </span>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setPubProseMoodboardUrls((prev) => prev.filter((_, i) => i !== idx))
                  }
                  aria-label="Прибрати фото"
                  className="absolute top-1 right-1 w-8 h-8 rounded-full bg-black/75 text-white flex items-center justify-center cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {pubProseMoodboardUrls.length < 20 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="btn-editorial-secondary w-full justify-center min-h-[40px] text-xs cursor-pointer">
              <Upload className="w-3.5 h-3.5 text-pine dark:text-silver" />
              <span>{prosePhotoUploadBusy ? 'Завантаження...' : 'Завантажити фото'}</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={(e) => void handleUploadProseComposePhoto(e)}
                disabled={prosePhotoUploadBusy}
                className="sr-only"
              />
            </label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={prosePhotoUrlDraft}
                onChange={(e) => setProsePhotoUrlDraft(e.target.value)}
                placeholder="Або URL фото (https://...)"
                className={`flex-1 min-w-0 ${STUDIO_INPUT_SM_CLASS}`}
              />
              <button
                type="button"
                disabled={!prosePhotoUrlDraft.trim()}
                onClick={handleAddProseComposePhotoUrl}
                className="btn-editorial-secondary min-h-[40px] px-3 text-xs shrink-0 disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Додати</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
