import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  ImagePlus,
  Music2,
  Plus,
  Upload,
  X,
} from 'lucide-react';
import { STUDIO_INPUT_SM_CLASS, STUDIO_LABEL_CLASS } from './studioShared.ts';
import type { StudioComposeController } from './useStudioCompose.ts';

interface StudioPoemComposeFieldsProps {
  poemsCount: number;
  compose: StudioComposeController;
}

export function StudioPoemComposeFields({ poemsCount, compose }: StudioPoemComposeFieldsProps) {
  const {
    editingPoemId,
    pubPoemYear,
    setPubPoemYear,
    pubPoemWorkStatus,
    setPubPoemWorkStatus,
    pubPoemPositionMode,
    setPubPoemPositionMode,
    pubPoemCustomPosition,
    setPubPoemCustomPosition,
    pubPoemNote,
    setPubPoemNote,
    pubPoemImageUrl,
    poemPhotoUploadBusy,
    poemPhotoUrlDraft,
    setPoemPhotoUrlDraft,
    pubPoemSoundCloudTracks,
    setPubPoemSoundCloudTracks,
    poemScUrlDraft,
    setPoemScUrlDraft,
    poemScImporting,
    handleUploadPoemPhoto,
    handleSetPoemPhotoUrl,
    handleClearPoemPhoto,
    handleImportPoemSoundCloud,
    movePoemSoundCloudTrack,
    removePoemSoundCloudTrack,
  } = compose;

  return (
    <div className="p-4 bg-paper dark:bg-night-card rounded-xl space-y-4">
      {/* Year & Work Status */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-2 border-b border-paper-sand/70 dark:border-night-elevated">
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

        <div>
          <label className={STUDIO_LABEL_CLASS}>Статус</label>
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() =>
                setPubPoemWorkStatus((prev) => (prev === 'completed' ? '' : 'completed'))
              }
              className={`inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                pubPoemWorkStatus === 'completed'
                  ? 'bg-emerald-50 text-emerald-800 dark:bg-night-elevated dark:text-silver'
                  : 'bg-white dark:bg-night-panel text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Закінчено</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setPubPoemWorkStatus((prev) => (prev === 'in_progress' ? '' : 'in_progress'))
              }
              className={`inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                pubPoemWorkStatus === 'in_progress'
                  ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                  : 'bg-white dark:bg-night-panel text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>У процесі</span>
            </button>
          </div>
        </div>
      </div>

      {/* Display Order Position */}
      {!editingPoemId && (
        <div className="space-y-1.5">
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

      {/* Poem Photo & SoundCloud Track */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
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

          {pubPoemImageUrl ? (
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
    </div>
  );
}
