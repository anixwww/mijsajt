import {
  ArrowDown,
  ArrowUp,
  ImagePlus,
  Music2,
  Palette,
  Plus,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { preserveFormattedText } from '../../utils/textFormatting.ts';
import { STUDIO_INPUT_SM_CLASS, STUDIO_LABEL_CLASS } from './studioShared.ts';
import { POEM_THEME_PRESETS } from './studioWorksHelpers.ts';
import type { StudioComposeController } from './useStudioCompose.ts';

interface StudioPoemComposeFieldsProps {
  poemsCount: number;
  compose: StudioComposeController;
}

export function StudioPoemComposeFields({ poemsCount, compose }: StudioPoemComposeFieldsProps) {
  const {
    pubTitle,
    pubContent,
    editingPoemId,
    pubPoemYear,
    setPubPoemYear,
    pubPoemPositionMode,
    setPubPoemPositionMode,
    pubPoemCustomPosition,
    setPubPoemCustomPosition,
    pubPoemNote,
    setPubPoemNote,
    pubPoemFontSize,
    setPubPoemFontSize,
    pubPoemTextAlign,
    setPubPoemTextAlign,
    pubPoemLineSpacing,
    setPubPoemLineSpacing,
    pubPoemTextColor,
    setPubPoemTextColor,
    pubPoemBackgroundColor,
    setPubPoemBackgroundColor,
    pubPoemImageUrl,
    pubPoemImagePalette,
    poemPhotoUploadBusy,
    poemPhotoUrlDraft,
    setPoemPhotoUrlDraft,
    poemPaletteExtracting,
    pubPoemSoundCloudTracks,
    setPubPoemSoundCloudTracks,
    poemScUrlDraft,
    setPoemScUrlDraft,
    poemScImporting,
    extractAndApplyPoemPalette,
    handleUploadPoemPhoto,
    handleSetPoemPhotoUrl,
    handleClearPoemPhoto,
    handleImportPoemSoundCloud,
    movePoemSoundCloudTrack,
    removePoemSoundCloudTrack,
  } = compose;

  const previewBg =
    pubPoemBackgroundColor ||
    (pubPoemImageUrl && pubPoemImagePalette?.background) ||
    undefined;
  const previewGradient =
    !pubPoemBackgroundColor && pubPoemImageUrl && pubPoemImagePalette?.secondaryBackground
      ? `linear-gradient(150deg, ${pubPoemImagePalette.background} 0%, ${pubPoemImagePalette.secondaryBackground} 100%)`
      : undefined;
  const previewText =
    pubPoemTextColor ||
    (!pubPoemBackgroundColor && pubPoemImageUrl && pubPoemImagePalette?.text) ||
    undefined;

  return (
    <div className="p-4 bg-paper dark:bg-night-card rounded-xl space-y-4">
      {/* Year & Display Order Position */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pb-2 border-b border-paper-sand/70 dark:border-night-elevated">
        <div>
          <label className={STUDIO_LABEL_CLASS}>Рік написання</label>
          <input
            type="number"
            min={1900}
            max={2200}
            value={pubPoemYear}
            onChange={(e) => setPubPoemYear(e.target.value)}
            className={`${STUDIO_INPUT_SM_CLASS} font-mono tabular-nums`}
          />
        </div>

        {!editingPoemId && (
          <div className="sm:col-span-2 space-y-1.5">
            <label className={STUDIO_LABEL_CLASS}>Місце у списку показу</label>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'start', label: 'На початок (#1 — найновіший)' },
                  { id: 'end', label: `В кінець (#${poemsCount + 1} — давніший)` },
                  { id: 'custom', label: 'Обрати позицію №' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPubPoemPositionMode(opt.id)}
                  className={`min-h-[40px] px-3 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                    pubPoemPositionMode === opt.id
                      ? 'bg-pear-pine-gradient text-white font-semibold'
                      : 'bg-white dark:bg-night-panel text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
                  }`}
                >
                  {opt.label}
                </button>
              ))}

              {pubPoemPositionMode === 'custom' && (
                <input
                  type="number"
                  min={1}
                  max={poemsCount + 1}
                  value={pubPoemCustomPosition}
                  onChange={(e) => setPubPoemCustomPosition(e.target.value)}
                  aria-label="Номер позиції вірша у списку"
                  className="w-16 min-h-[40px] px-2.5 rounded-lg bg-white dark:bg-night-panel font-mono text-xs tabular-nums text-ink dark:text-cream-soft ring-1 ring-[#D7D2C6] dark:ring-[#3E3E3E] focus:outline-none"
                />
              )}
            </div>
            <p className="text-xs text-ink-muted dark:text-sandstone">
              Якщо публікуєте давній вірш, оберіть «В кінець» або вкажіть позицію — тоді він не витіснить найновіший вірш із головної сторінки.
            </p>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        <Palette className="w-4 h-4 text-pine dark:text-silver" />
        <h4 className="text-xs font-semibold text-ink dark:text-cream-soft">
          Верстка та візуальна тема вірша
        </h4>
      </div>
      <p className="text-xs text-ink-muted dark:text-sandstone">
        Налаштуйте кегль, вирівнювання, інтервал між рядками, колір тексту та колір фону для створення унікальної естетики твору.
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className={STUDIO_LABEL_CLASS}>Кегль (розмір тексту)</label>
          <select
            value={pubPoemFontSize}
            onChange={(e) => setPubPoemFontSize(e.target.value as typeof pubPoemFontSize)}
            className={STUDIO_INPUT_SM_CLASS}
          >
            <option value="sm">Маленький (sm)</option>
            <option value="base">Стандартний (base)</option>
            <option value="lg">Великий (lg)</option>
            <option value="xl">Дуже великий (xl)</option>
            <option value="2xl">Величезний (2xl)</option>
          </select>
        </div>

        <div>
          <label className={STUDIO_LABEL_CLASS}>Вирівнювання тексту</label>
          <select
            value={pubPoemTextAlign}
            onChange={(e) => setPubPoemTextAlign(e.target.value as typeof pubPoemTextAlign)}
            className={STUDIO_INPUT_SM_CLASS}
          >
            <option value="left">Зліва (класичне)</option>
            <option value="center">По центру</option>
            <option value="right">Справа</option>
          </select>
        </div>

        <div>
          <label className={STUDIO_LABEL_CLASS}>Міжрядковий інтервал</label>
          <select
            value={pubPoemLineSpacing}
            onChange={(e) => setPubPoemLineSpacing(e.target.value as typeof pubPoemLineSpacing)}
            className={STUDIO_INPUT_SM_CLASS}
          >
            <option value="tight">Щільний</option>
            <option value="normal">Нормальний</option>
            <option value="relaxed">Збільшений (рекомендовано)</option>
            <option value="loose">Вільний (просторий)</option>
          </select>
        </div>
      </div>

      {/* Visual Theme Presets */}
      <div className="space-y-1.5 pt-1">
        <label className={STUDIO_LABEL_CLASS}>Готові палітри для вірша</label>
        <div className="flex flex-wrap items-center gap-1.5">
          {pubPoemImageUrl && pubPoemImagePalette && (
            <button
              type="button"
              onClick={() => {
                setPubPoemBackgroundColor('');
                setPubPoemTextColor('');
              }}
              className={`inline-flex items-center gap-2 min-h-[40px] px-3 rounded-lg text-xs font-medium cursor-pointer transition-all ${
                !pubPoemBackgroundColor && !pubPoemTextColor
                  ? 'bg-paper-sand dark:bg-night-elevated text-ink dark:text-cream-soft shadow-xs'
                  : 'bg-white dark:bg-night-panel text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
              }`}
            >
              <span
                className="w-4 h-4 rounded-full shrink-0 ring-1 ring-black/10 dark:ring-white/15"
                style={{ backgroundColor: pubPoemImagePalette.background }}
              />
              <span>З палітри фото</span>
            </button>
          )}
          {POEM_THEME_PRESETS.map((preset) => {
            const isActive =
              pubPoemBackgroundColor === preset.bg &&
              pubPoemTextColor === preset.text &&
              !(preset.id === 'default' && pubPoemImageUrl && pubPoemImagePalette);
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setPubPoemBackgroundColor(preset.bg);
                  setPubPoemTextColor(preset.text);
                }}
                className={`inline-flex items-center gap-2 min-h-[40px] px-3 rounded-lg text-xs font-medium cursor-pointer transition-all ${
                  isActive
                    ? 'bg-paper-sand dark:bg-night-elevated text-ink dark:text-cream-soft shadow-xs'
                    : 'bg-white dark:bg-night-panel text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
                }`}
              >
                <span
                  className="w-4 h-4 rounded-full shrink-0 ring-1 ring-black/10 dark:ring-white/15"
                  style={{ backgroundColor: preset.bg || '#F5F4EE' }}
                />
                <span>{preset.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Poem Photo & SoundCloud Track */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
        {/* Photo Uploader / URL */}
        <div className="p-3.5 rounded-xl bg-white dark:bg-night-panel space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink dark:text-cream-soft">
              <ImagePlus className="w-4 h-4 text-pine dark:text-silver" />
              <span>Фотографія до вірша</span>
            </div>
            {pubPoemImageUrl && (
              <button
                type="button"
                onClick={handleClearPoemPhoto}
                className="btn-editorial-ghost min-h-[40px] px-3 text-xs"
              >
                Видалити
              </button>
            )}
          </div>

          <p className="text-xs text-ink-muted dark:text-sandstone leading-relaxed">
            Фон картки вірша автоматично підлаштується під переважаючий тон фотографії.
          </p>

          {pubPoemImageUrl ? (
            <div className="space-y-2.5">
              <div className="relative overflow-hidden rounded-xl bg-paper-warm dark:bg-night-deep">
                <img
                  src={pubPoemImageUrl}
                  alt="Фото до вірша"
                  width={400}
                  height={144}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-36 object-cover block"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  {poemPaletteExtracting ? (
                    <span className="text-ink-muted dark:text-sandstone">Визначення палітри...</span>
                  ) : pubPoemImagePalette ? (
                    <>
                      <span
                        className="w-5 h-5 rounded-md shrink-0 shadow-xs"
                        style={{
                          backgroundColor: pubPoemImagePalette.background,
                          backgroundImage: pubPoemImagePalette.secondaryBackground
                            ? `linear-gradient(135deg, ${pubPoemImagePalette.background}, ${pubPoemImagePalette.secondaryBackground})`
                            : undefined,
                        }}
                      />
                      <span className="font-mono text-ink dark:text-cream-soft">
                        {pubPoemImagePalette.background}
                      </span>
                    </>
                  ) : (
                    <span className="text-ink-muted dark:text-sandstone">
                      Палітра визначиться автоматично
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={poemPaletteExtracting}
                  onClick={() => void extractAndApplyPoemPalette(pubPoemImageUrl, true)}
                  className="btn-editorial-ghost min-h-[40px] px-3 text-xs disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${poemPaletteExtracting ? 'animate-spin' : ''}`} />
                  <span>Оновити фон із фото</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <label className="btn-editorial-secondary w-full justify-center cursor-pointer min-h-[40px] text-xs">
                <Upload className="w-3.5 h-3.5" />
                <span>{poemPhotoUploadBusy ? 'Завантаження...' : 'Завантажити фото з пристрою'}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={handleUploadPoemPhoto}
                  disabled={poemPhotoUploadBusy}
                  className="sr-only"
                />
              </label>

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={poemPhotoUrlDraft}
                  onChange={(e) => setPoemPhotoUrlDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSetPoemPhotoUrl();
                    }
                  }}
                  placeholder="Або URL фото (https://...)"
                  className={`${STUDIO_INPUT_SM_CLASS} font-mono text-xs flex-1 min-w-0`}
                />
                <button
                  type="button"
                  onClick={() => void handleSetPoemPhotoUrl()}
                  disabled={!poemPhotoUrlDraft.trim()}
                  className="btn-editorial-secondary min-h-[40px] min-w-[40px] px-3 shrink-0 text-xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* SoundCloud Track Importer */}
        <div className="p-3.5 rounded-xl bg-white dark:bg-night-panel space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink dark:text-cream-soft">
              <Music2 className="w-4 h-4 text-pine dark:text-silver" />
              <span>Пісні з SoundCloud</span>
              {pubPoemSoundCloudTracks.length > 0 && (
                <span className="font-mono text-xs text-ink-subtle dark:text-stone-warm">
                  {pubPoemSoundCloudTracks.length}/10
                </span>
              )}
            </div>
            {pubPoemSoundCloudTracks.length > 0 && (
              <button
                type="button"
                onClick={() => setPubPoemSoundCloudTracks([])}
                className="btn-editorial-ghost min-h-[40px] px-3 text-xs"
              >
                {pubPoemSoundCloudTracks.length > 1 ? 'Очистити все' : 'Прибрати'}
              </button>
            )}
          </div>

          {pubPoemSoundCloudTracks.length > 0 && (
            <div className="space-y-1.5">
              {pubPoemSoundCloudTracks.map((trackItem, idx) => (
                <div
                  key={`${trackItem.id}-${idx}`}
                  className="p-2 rounded-xl bg-paper dark:bg-night-card flex items-center gap-2.5"
                >
                  <span className="font-mono text-xs text-ink-subtle dark:text-stone-warm w-4 text-center shrink-0">
                    {idx + 1}
                  </span>
                  {trackItem.artworkUrl ? (
                    <img
                      src={trackItem.artworkUrl}
                      alt={trackItem.title}
                      width={36}
                      height={36}
                      loading="lazy"
                      decoding="async"
                      className="w-9 h-9 rounded-lg object-cover shrink-0 bg-paper-warm dark:bg-night-elevated"
                    />
                  ) : (
                    <div className="w-9 h-9 rounded-lg shrink-0 flex items-center justify-center bg-paper-warm dark:bg-night-elevated text-pine dark:text-silver">
                      <Music2 className="w-4 h-4" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-ink dark:text-cream-soft truncate">
                      {trackItem.title}
                    </p>
                    <p className="text-xs text-ink-muted dark:text-sandstone truncate">
                      {trackItem.artist}
                    </p>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    {pubPoemSoundCloudTracks.length > 1 && (
                      <>
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => movePoemSoundCloudTrack(idx, -1)}
                          aria-label="Перемістити вгору"
                          className="btn-editorial-ghost min-h-[40px] min-w-[40px] px-0 disabled:opacity-30"
                        >
                          <ArrowUp className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === pubPoemSoundCloudTracks.length - 1}
                          onClick={() => movePoemSoundCloudTrack(idx, 1)}
                          aria-label="Перемістити вниз"
                          className="btn-editorial-ghost min-h-[40px] min-w-[40px] px-0 disabled:opacity-30"
                        >
                          <ArrowDown className="w-4 h-4" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => removePoemSoundCloudTrack(trackItem.id)}
                      aria-label={`Видалити «${trackItem.title}»`}
                      className="btn-editorial-ghost min-h-[40px] min-w-[40px] px-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {pubPoemSoundCloudTracks.length < 10 && (
            <div className="space-y-2">
              <textarea
                rows={2}
                value={poemScUrlDraft}
                onChange={(e) => setPoemScUrlDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleImportPoemSoundCloud();
                  }
                }}
                placeholder="https://soundcloud.com/artist/song (можна кілька з нового рядка)"
                className={`${STUDIO_INPUT_SM_CLASS} font-mono text-xs resize-none`}
              />
              <button
                type="button"
                onClick={() => void handleImportPoemSoundCloud()}
                disabled={poemScImporting || !poemScUrlDraft.trim()}
                className="btn-editorial-secondary w-full justify-center min-h-[40px] text-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>
                  {poemScImporting
                    ? 'Додаємо...'
                    : pubPoemSoundCloudTracks.length > 0
                      ? 'Додати ще пісню'
                      : 'Додати з SoundCloud'}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Custom Color Pickers */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className={STUDIO_LABEL_CLASS}>Колір тексту</label>
            {pubPoemTextColor && (
              <button
                type="button"
                onClick={() => setPubPoemTextColor('')}
                className="text-xs font-medium text-ink-muted hover:text-ink dark:hover:text-cream-soft cursor-pointer"
              >
                Скинути
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <div className="relative w-10 h-10 rounded-lg overflow-hidden shrink-0 cursor-pointer shadow-xs">
              <input
                type="color"
                value={pubPoemTextColor || pubPoemImagePalette?.text || '#141413'}
                onChange={(e) => setPubPoemTextColor(e.target.value)}
                className="absolute -top-2 -left-2 w-14 h-14 cursor-pointer opacity-0"
                aria-label="Обрати колір тексту"
              />
              <div
                className="w-full h-full"
                style={{ backgroundColor: pubPoemTextColor || pubPoemImagePalette?.text || '#141413' }}
              />
            </div>
            <input
              type="text"
              maxLength={24}
              value={pubPoemTextColor}
              onChange={(e) => setPubPoemTextColor(e.target.value)}
              placeholder={pubPoemImagePalette ? `Авто з фото (${pubPoemImagePalette.text})` : 'За замовчуванням (#141413)'}
              className={`${STUDIO_INPUT_SM_CLASS} font-mono text-xs flex-1 min-w-0`}
            />
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-1">
            <label className={STUDIO_LABEL_CLASS}>Колір фону картки</label>
            {pubPoemBackgroundColor && (
              <button
                type="button"
                onClick={() => setPubPoemBackgroundColor('')}
                className="text-xs font-medium text-ink-muted hover:text-ink dark:hover:text-cream-soft cursor-pointer"
              >
                Скинути
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <div className="relative w-10 h-10 rounded-lg overflow-hidden shrink-0 cursor-pointer shadow-xs">
              <input
                type="color"
                value={pubPoemBackgroundColor || pubPoemImagePalette?.background || '#FFFFFF'}
                onChange={(e) => setPubPoemBackgroundColor(e.target.value)}
                className="absolute -top-2 -left-2 w-14 h-14 cursor-pointer opacity-0"
                aria-label="Обрати колір фону картки"
              />
              <div
                className="w-full h-full"
                style={{ backgroundColor: pubPoemBackgroundColor || pubPoemImagePalette?.background || '#FFFFFF' }}
              />
            </div>
            <input
              type="text"
              maxLength={24}
              value={pubPoemBackgroundColor}
              onChange={(e) => setPubPoemBackgroundColor(e.target.value)}
              placeholder={pubPoemImagePalette ? `Авто з фото (${pubPoemImagePalette.background})` : 'За замовчуванням (#FFFFFF / #262626)'}
              className={`${STUDIO_INPUT_SM_CLASS} font-mono text-xs flex-1 min-w-0`}
            />
          </div>
        </div>
      </div>

      <div>
        <label className={STUDIO_LABEL_CLASS}>Примітка під віршем (необов’язково)</label>
        <input
          type="text"
          maxLength={280}
          value={pubPoemNote}
          onChange={(e) => setPubPoemNote(e.target.value)}
          placeholder="Наприклад: Карпати, листопад 2025..."
          className={STUDIO_INPUT_SM_CLASS}
        />
      </div>

      {/* Live Preview Box */}
      <div className="space-y-1.5 pt-2">
        <div className="flex items-center justify-between text-xs font-semibold text-ink-muted dark:text-sandstone">
          <span>Попередній перегляд теми вірша</span>
          <span className="font-mono text-xs opacity-75">
            {pubPoemBackgroundColor
              ? pubPoemBackgroundColor
              : pubPoemImageUrl && pubPoemImagePalette
                ? `Палітра з фото (${pubPoemImagePalette.background})`
                : 'Тема сайту'}{' '}
            · {previewText || 'Автоколір'}
          </span>
        </div>
        <div
          style={{
            backgroundColor: previewBg,
            backgroundImage: previewGradient,
            color: previewText,
          }}
          className={`p-4 rounded-xl transition-all duration-200 overflow-hidden space-y-3 ${
            previewBg ? 'shadow-xs' : 'bg-white dark:bg-night-panel'
          }`}
        >
          {pubPoemImageUrl && (
            <img
              src={pubPoemImageUrl}
              alt="Попередній перегляд фото"
              width={400}
              height={144}
              loading="lazy"
              decoding="async"
              className="w-full h-36 object-cover rounded-lg block"
            />
          )}
          <h4
            style={previewText ? { color: previewText } : undefined}
            className={`text-base font-semibold tracking-[-0.01em] mb-2 ${
              previewText ? '' : 'text-ink dark:text-cream'
            }`}
          >
            {pubTitle.trim() || 'Назва вірша'}
          </h4>
          <div
            style={previewText ? { color: previewText } : undefined}
            className={`whitespace-pre-wrap ${
              previewText ? '' : 'text-ink dark:text-[#E5E2DA]'
            } ${
              pubPoemFontSize === 'sm'
                ? 'text-xs'
                : pubPoemFontSize === 'base'
                  ? 'text-sm'
                  : pubPoemFontSize === 'xl'
                    ? 'text-base'
                    : pubPoemFontSize === '2xl'
                      ? 'text-lg'
                      : 'text-sm'
            } ${
              pubPoemTextAlign === 'center'
                ? 'text-center'
                : pubPoemTextAlign === 'right'
                  ? 'text-right'
                  : 'text-left'
            } ${
              pubPoemLineSpacing === 'tight'
                ? 'leading-snug'
                : pubPoemLineSpacing === 'normal'
                  ? 'leading-normal'
                  : pubPoemLineSpacing === 'loose'
                    ? 'leading-[2.1]'
                    : 'leading-[1.75]'
            }`}
          >
            {preserveFormattedText(pubContent).trim()
              ? preserveFormattedText(pubContent).slice(0, 240) +
                (preserveFormattedText(pubContent).length > 240 ? '…' : '')
              : 'Тут відображатиметься фрагмент вірша у вибраній кольоровій темі та верстці...'}
          </div>
          {pubPoemNote.trim() && (
            <p
              style={previewText ? { color: previewText, opacity: 0.8 } : undefined}
              className={`italic text-xs mt-3 ${
                previewText ? '' : 'text-ink-muted dark:text-sandstone-light'
              } ${
                pubPoemTextAlign === 'center'
                  ? 'text-center'
                  : pubPoemTextAlign === 'right'
                    ? 'text-right'
                    : 'text-left'
              }`}
            >
              {pubPoemNote.trim()}
            </p>
          )}
          {pubPoemSoundCloudTracks.length > 0 && (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-black/15 text-xs font-medium max-w-full">
              <Music2 className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {pubPoemSoundCloudTracks[0].title} — {pubPoemSoundCloudTracks[0].artist}
                {pubPoemSoundCloudTracks.length > 1
                  ? ` (+${pubPoemSoundCloudTracks.length - 1})`
                  : ''}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
