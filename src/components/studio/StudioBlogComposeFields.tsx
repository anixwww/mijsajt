import {
  ArrowDown,
  ArrowUp,
  Clapperboard,
  Film,
  ImagePlus,
  Music2,
  Plus,
  ShieldAlert,
  Star,
  Upload,
  Video,
  X,
} from 'lucide-react';
import { STUDIO_INPUT_CLASS, STUDIO_INPUT_SM_CLASS, STUDIO_LABEL_CLASS } from './studioShared.ts';
import { decodePlacement, encodePlacement } from './studioWorksHelpers.ts';
import type { StudioComposeController } from './useStudioCompose.ts';

interface StudioBlogComposeFieldsProps {
  compose: StudioComposeController;
}

const CINEMA_GENRES = [
  'Авторське кіно',
  'Драма',
  'Трилер / Нуар',
  'Сай-фай',
  'Документальне',
  'Комедія / Сатира',
  'Класика',
  'Анімація',
] as const;

export function StudioBlogComposeMetaFields({ compose }: StudioBlogComposeFieldsProps) {
  const {
    pubMeta,
    setPubMeta,
    pubBlogCoverImage,
    setPubBlogCoverImage,
    blogCoverUploadBusy,
    blogCoverUrlDraft,
    setBlogCoverUrlDraft,
    pubBlogFilmTitle,
    setPubBlogFilmTitle,
    pubBlogDirector,
    setPubBlogDirector,
    pubBlogCountry,
    setPubBlogCountry,
    pubBlogReleaseYear,
    setPubBlogReleaseYear,
    pubBlogRuntimeMinutes,
    setPubBlogRuntimeMinutes,
    pubBlogRating,
    setPubBlogRating,
    pubBlogWatchFormat,
    setPubBlogWatchFormat,
    pubBlogHasSpoilers,
    setPubBlogHasSpoilers,
    pubBlogVerdict,
    setPubBlogVerdict,
    pubExcerpt,
    setPubExcerpt,
    handleUploadBlogCover,
    handleSetBlogCoverUrl,
  } = compose;

  return (
    <div className="space-y-4">
      {/* Quick Cinema Genre Chips */}
      <div className="flex flex-wrap items-center gap-1.5">
        {CINEMA_GENRES.map((genre) => (
          <button
            key={genre}
            type="button"
            onClick={() => setPubMeta(genre)}
            className={`min-h-[40px] px-3 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
              pubMeta.trim().toLowerCase() === genre.toLowerCase()
                ? 'bg-ink text-white dark:bg-cream dark:text-night font-semibold'
                : 'bg-paper-warm dark:bg-night-card text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
            }`}
          >
            {genre}
          </button>
        ))}
      </div>

      {/* Poster / Cover Image + Film Passport Panel */}
      <div className="p-4 bg-paper dark:bg-night-card rounded-xl space-y-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-ink dark:text-cream-soft">
          <Clapperboard className="w-4 h-4 text-cinema-red" />
          <span>Паспорт фільму та постер (необов’язково)</span>
        </div>

        {/* Cover Poster */}
        <div className="p-3.5 rounded-xl bg-white dark:bg-night-panel space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink dark:text-cream-soft">
              <Film className="w-3.5 h-3.5 text-cinema-red" />
              <span>Постер або головний кадр-обкладинка</span>
            </span>
            {pubBlogCoverImage && (
              <button
                type="button"
                onClick={() => setPubBlogCoverImage('')}
                className="btn-editorial-ghost min-h-[40px] px-3 text-xs"
              >
                Прибрати
              </button>
            )}
          </div>

          {pubBlogCoverImage ? (
            <div className="overflow-hidden rounded-xl bg-ink">
              <img
                src={pubBlogCoverImage}
                alt="Постер рецензії"
                width={400}
                height={176}
                loading="lazy"
                decoding="async"
                className="w-full h-44 object-cover block"
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="btn-editorial-secondary justify-center cursor-pointer min-h-[40px] text-xs">
                <Upload className="w-3.5 h-3.5" />
                <span>
                  {blogCoverUploadBusy ? 'Завантаження...' : 'Завантажити постер / кадр'}
                </span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={handleUploadBlogCover}
                  disabled={blogCoverUploadBusy}
                  className="sr-only"
                />
              </label>

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={blogCoverUrlDraft}
                  onChange={(e) => setBlogCoverUrlDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSetBlogCoverUrl();
                    }
                  }}
                  placeholder="Або URL постера (https://...)"
                  className={`${STUDIO_INPUT_SM_CLASS} font-mono text-xs flex-1 min-w-0`}
                />
                <button
                  type="button"
                  onClick={handleSetBlogCoverUrl}
                  disabled={!blogCoverUrlDraft.trim()}
                  className="btn-editorial-secondary min-h-[40px] min-w-[40px] px-3 shrink-0 text-xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Film Passport Fields */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
          <div>
            <label className={STUDIO_LABEL_CLASS}>Назва стрічки</label>
            <input
              type="text"
              maxLength={180}
              value={pubBlogFilmTitle}
              onChange={(e) => setPubBlogFilmTitle(e.target.value)}
              placeholder="Наприклад: Perfect Days"
              className={STUDIO_INPUT_SM_CLASS}
            />
          </div>
          <div>
            <label className={STUDIO_LABEL_CLASS}>Режисер</label>
            <input
              type="text"
              maxLength={140}
              value={pubBlogDirector}
              onChange={(e) => setPubBlogDirector(e.target.value)}
              placeholder="Вім Вендерс"
              className={STUDIO_INPUT_SM_CLASS}
            />
          </div>
          <div>
            <label className={STUDIO_LABEL_CLASS}>Країна</label>
            <input
              type="text"
              maxLength={100}
              value={pubBlogCountry}
              onChange={(e) => setPubBlogCountry(e.target.value)}
              placeholder="Японія, Німеччина"
              className={STUDIO_INPUT_SM_CLASS}
            />
          </div>
          <div>
            <label className={STUDIO_LABEL_CLASS}>Рік виходу</label>
            <input
              type="number"
              min={1888}
              max={2100}
              value={pubBlogReleaseYear}
              onChange={(e) => setPubBlogReleaseYear(e.target.value)}
              placeholder="2023"
              className={`${STUDIO_INPUT_SM_CLASS} font-mono tabular-nums`}
            />
          </div>
          <div>
            <label className={STUDIO_LABEL_CLASS}>Хронометраж (хв)</label>
            <input
              type="number"
              min={1}
              max={1500}
              value={pubBlogRuntimeMinutes}
              onChange={(e) => setPubBlogRuntimeMinutes(e.target.value)}
              placeholder="124"
              className={`${STUDIO_INPUT_SM_CLASS} font-mono tabular-nums`}
            />
          </div>
          <div>
            <label className={STUDIO_LABEL_CLASS}>Оцінка БДК (0 – 5)</label>
            <div className="relative">
              <Star className="w-3.5 h-3.5 text-[#EAB308] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="number"
                min={0}
                max={5}
                step={0.1}
                value={pubBlogRating}
                onChange={(e) => setPubBlogRating(e.target.value)}
                placeholder="4.5"
                className={`${STUDIO_INPUT_SM_CLASS} pl-8 font-mono tabular-nums`}
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={STUDIO_LABEL_CLASS}>Формат перегляду</label>
            <input
              type="text"
              maxLength={80}
              value={pubBlogWatchFormat}
              onChange={(e) => setPubBlogWatchFormat(e.target.value)}
              placeholder="Кінотеатр / 35mm / Нічний сеанс вдома"
              className={STUDIO_INPUT_SM_CLASS}
            />
          </div>
          <div className="flex items-end pb-1">
            <button
              type="button"
              onClick={() => setPubBlogHasSpoilers((prev) => !prev)}
              aria-pressed={pubBlogHasSpoilers}
              className={`inline-flex items-center gap-2 min-h-[40px] px-3 rounded-lg text-xs font-medium cursor-pointer transition-colors w-full sm:w-auto ${
                pubBlogHasSpoilers
                  ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 ring-1 ring-amber-500/35'
                  : 'bg-white dark:bg-night-panel text-ink-muted dark:text-sandstone'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              <span>
                {pubBlogHasSpoilers
                  ? 'Рецензія зі спойлерами (захищено)'
                  : 'Позначити: містить спойлери'}
              </span>
            </button>
          </div>
        </div>

        <div>
          <label className={STUDIO_LABEL_CLASS}>Короткий вердикт одним рядком</label>
          <input
            type="text"
            maxLength={260}
            value={pubBlogVerdict}
            onChange={(e) => setPubBlogVerdict(e.target.value)}
            placeholder="Кіно, яке вчить чути тишу між звичними ранками..."
            className={STUDIO_INPUT_SM_CLASS}
          />
        </div>
      </div>

      <div>
        <label className={STUDIO_LABEL_CLASS}>
          Короткий опис для картки (необов’язково)
        </label>
        <input
          type="text"
          maxLength={280}
          value={pubExcerpt}
          onChange={(e) => setPubExcerpt(e.target.value)}
          placeholder="Якщо залишити порожнім — сформується автоматично з першого абзацу..."
          className={STUDIO_INPUT_CLASS}
        />
      </div>
    </div>
  );
}

export function StudioBlogComposeMediaFields({ compose }: StudioBlogComposeFieldsProps) {
  const {
    pubBlogMedia,
    setPubBlogMedia,
    blogPlacementOptions,
    blogPhotoUploadBusy,
    blogPhotoUrlDraft,
    setBlogPhotoUrlDraft,
    blogPhotoCaptionDraft,
    setBlogPhotoCaptionDraft,
    blogPhotoPlacementDraft,
    setBlogPhotoPlacementDraft,
    blogScUrlDraft,
    setBlogScUrlDraft,
    blogScImporting,
    blogScPlacementDraft,
    setBlogScPlacementDraft,
    blogYtUrlDraft,
    setBlogYtUrlDraft,
    blogYtCaptionDraft,
    setBlogYtCaptionDraft,
    blogYtImporting,
    blogYtPlacementDraft,
    setBlogYtPlacementDraft,
    handleUploadBlogPhotos,
    handleAddBlogPhotoUrl,
    handleImportBlogSoundCloud,
    handleImportBlogYouTube,
  } = compose;

  return (
    <div className="p-4 bg-paper dark:bg-night-card rounded-xl space-y-5">
      <div className="space-y-1">
        <h4 className="text-xs font-semibold text-ink dark:text-cream-soft">
          Фото, відео з YouTube та пісні з SoundCloud у дописі
        </h4>
        <p className="text-xs text-ink-muted dark:text-sandstone">
          Додавайте фото, відео з YouTube або треки SoundCloud і вибирайте, де їх показати: на початку тексту, між абзацами чи під текстом.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Photo Importer */}
        <div className="p-3.5 rounded-xl bg-white dark:bg-night-panel space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-ink dark:text-cream-soft">
            <ImagePlus className="w-4 h-4 text-pine dark:text-silver" />
            <span>Додати фото</span>
          </div>

          <div>
            <label className={STUDIO_LABEL_CLASS}>Де вставити</label>
            <select
              value={encodePlacement(blogPhotoPlacementDraft)}
              onChange={(e) => setBlogPhotoPlacementDraft(decodePlacement(e.target.value))}
              className={STUDIO_INPUT_SM_CLASS}
            >
              {blogPlacementOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className={STUDIO_LABEL_CLASS}>Підпис під фото (необов’язково)</label>
            <input
              type="text"
              maxLength={240}
              value={blogPhotoCaptionDraft}
              onChange={(e) => setBlogPhotoCaptionDraft(e.target.value)}
              placeholder="Наприклад: Львів, ранкова кав’ярня..."
              className={STUDIO_INPUT_SM_CLASS}
            />
          </div>

          <div className="flex flex-col gap-2">
            <label className="btn-editorial-secondary justify-center cursor-pointer min-h-[40px] text-xs">
              <Upload className="w-3.5 h-3.5" />
              <span>
                {blogPhotoUploadBusy ? 'Завантаження...' : 'Завантажити фото з пристрою'}
              </span>
              <input
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={handleUploadBlogPhotos}
                disabled={blogPhotoUploadBusy}
                className="sr-only"
              />
            </label>

            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={blogPhotoUrlDraft}
                onChange={(e) => setBlogPhotoUrlDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddBlogPhotoUrl();
                  }
                }}
                placeholder="Або URL фото (https://...)"
                className={`${STUDIO_INPUT_SM_CLASS} font-mono text-xs flex-1 min-w-0`}
              />
              <button
                type="button"
                onClick={handleAddBlogPhotoUrl}
                disabled={!blogPhotoUrlDraft.trim()}
                className="btn-editorial-secondary min-h-[40px] min-w-[40px] px-3 shrink-0 text-xs"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* YouTube Video Importer */}
        <div className="p-3.5 rounded-xl bg-white dark:bg-night-panel space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-ink dark:text-cream-soft">
            <Video className="w-4 h-4 text-cinema-red dark:text-[#FDA4AF]" />
            <span>Імпортувати відео з YouTube</span>
          </div>

          <div>
            <label className={STUDIO_LABEL_CLASS}>Де вставити</label>
            <select
              value={encodePlacement(blogYtPlacementDraft)}
              onChange={(e) => setBlogYtPlacementDraft(decodePlacement(e.target.value))}
              className={STUDIO_INPUT_SM_CLASS}
            >
              {blogPlacementOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className={STUDIO_LABEL_CLASS}>Підпис під відео (необов’язково)</label>
            <input
              type="text"
              maxLength={240}
              value={blogYtCaptionDraft}
              onChange={(e) => setBlogYtCaptionDraft(e.target.value)}
              placeholder="Наприклад: Офіційний трейлер або сцена..."
              className={STUDIO_INPUT_SM_CLASS}
            />
          </div>

          <div>
            <label className={STUDIO_LABEL_CLASS}>
              Посилання на YouTube (по одному на рядок)
            </label>
            <textarea
              rows={2}
              value={blogYtUrlDraft}
              onChange={(e) => setBlogYtUrlDraft(e.target.value)}
              placeholder={'https://www.youtube.com/watch?v=...'}
              className={`${STUDIO_INPUT_SM_CLASS} font-mono text-xs`}
            />
          </div>

          <button
            type="button"
            onClick={handleImportBlogYouTube}
            disabled={blogYtImporting || !blogYtUrlDraft.trim()}
            className="btn-editorial-secondary w-full justify-center min-h-[40px] text-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{blogYtImporting ? 'Імпортуємо...' : 'Імпортувати з YouTube'}</span>
          </button>
        </div>

        {/* SoundCloud Track Importer */}
        <div className="p-3.5 rounded-xl bg-white dark:bg-night-panel space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-ink dark:text-cream-soft">
            <Music2 className="w-4 h-4 text-pine dark:text-silver" />
            <span>Імпортувати пісню з SoundCloud</span>
          </div>

          <div>
            <label className={STUDIO_LABEL_CLASS}>Де вставити</label>
            <select
              value={encodePlacement(blogScPlacementDraft)}
              onChange={(e) => setBlogScPlacementDraft(decodePlacement(e.target.value))}
              className={STUDIO_INPUT_SM_CLASS}
            >
              {blogPlacementOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className={STUDIO_LABEL_CLASS}>
              Посилання SoundCloud (по одному на рядок)
            </label>
            <textarea
              rows={3}
              value={blogScUrlDraft}
              onChange={(e) => setBlogScUrlDraft(e.target.value)}
              placeholder={'https://soundcloud.com/artist/song'}
              className={`${STUDIO_INPUT_SM_CLASS} font-mono text-xs`}
            />
          </div>

          <button
            type="button"
            onClick={handleImportBlogSoundCloud}
            disabled={blogScImporting || !blogScUrlDraft.trim()}
            className="btn-editorial-secondary w-full justify-center min-h-[40px] text-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{blogScImporting ? 'Імпортуємо...' : 'Імпортувати з SoundCloud'}</span>
          </button>
        </div>
      </div>

      {/* Added Media List */}
      {pubBlogMedia.length > 0 && (
        <div className="space-y-2.5 pt-2">
          <p className="text-xs font-semibold text-ink dark:text-cream-soft">
            Додані медіа ({pubBlogMedia.length})
          </p>
          <div className="space-y-2">
            {pubBlogMedia.map((item, idx) => (
              <div
                key={item.id}
                className="p-3 rounded-xl bg-white dark:bg-night-panel flex flex-col sm:flex-row sm:items-center gap-3 text-xs"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  {item.kind === 'photo' ? (
                    <img
                      src={item.url}
                      alt={item.caption || 'Фото допису'}
                      width={48}
                      height={48}
                      loading="lazy"
                      decoding="async"
                      className="w-12 h-12 rounded-lg object-cover shrink-0 bg-paper-warm dark:bg-night-elevated"
                    />
                  ) : item.kind === 'youtube' ? (
                    item.thumbnailUrl ? (
                      <img
                        src={item.thumbnailUrl}
                        alt={item.title}
                        width={64}
                        height={48}
                        loading="lazy"
                        decoding="async"
                        className="w-16 h-12 rounded-lg object-cover shrink-0 bg-paper-warm dark:bg-night-elevated"
                      />
                    ) : (
                      <div className="w-16 h-12 rounded-lg shrink-0 flex items-center justify-center bg-cinema-red/15 text-cinema-red dark:text-[#FDA4AF]">
                        <Video className="w-5 h-5" />
                      </div>
                    )
                  ) : item.artworkUrl ? (
                    <img
                      src={item.artworkUrl}
                      alt={item.title}
                      width={48}
                      height={48}
                      loading="lazy"
                      decoding="async"
                      className="w-12 h-12 rounded-lg object-cover shrink-0 bg-paper-warm dark:bg-night-elevated"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-lg shrink-0 flex items-center justify-center bg-paper-warm dark:bg-night-elevated text-pine dark:text-silver">
                      <Music2 className="w-5 h-5" />
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-1">
                    {item.kind === 'photo' ? (
                      <>
                        <p className="font-medium text-ink dark:text-cream-soft truncate">
                          Фото #{idx + 1}
                        </p>
                        <input
                          type="text"
                          maxLength={240}
                          value={item.caption || ''}
                          onChange={(e) => {
                            const nextCaption = e.target.value;
                            setPubBlogMedia((prev) =>
                              prev.map((row) =>
                                row.id === item.id && row.kind === 'photo'
                                  ? { ...row, caption: nextCaption }
                                  : row
                              )
                            );
                          }}
                          placeholder="Підпис під фото (необов’язково)..."
                          className="w-full min-h-[40px] px-2.5 py-2 text-xs bg-paper-warm dark:bg-night-deep rounded-lg text-ink dark:text-cream-soft focus:outline-none focus:bg-paper dark:focus:bg-night-elevated"
                        />
                      </>
                    ) : item.kind === 'youtube' ? (
                      <>
                        <p className="font-medium text-ink dark:text-cream-soft truncate">
                          {item.title}
                        </p>
                        <p className="text-xs text-ink-muted dark:text-sandstone truncate">
                          {item.authorName ? `${item.authorName} · ` : ''}YouTube
                        </p>
                        <input
                          type="text"
                          maxLength={240}
                          value={item.caption || ''}
                          onChange={(e) => {
                            const nextCaption = e.target.value;
                            setPubBlogMedia((prev) =>
                              prev.map((row) =>
                                row.id === item.id && row.kind === 'youtube'
                                  ? { ...row, caption: nextCaption }
                                  : row
                              )
                            );
                          }}
                          placeholder="Підпис під відео (необов’язково)..."
                          className="w-full min-h-[40px] px-2.5 py-2 text-xs bg-paper-warm dark:bg-night-deep rounded-lg text-ink dark:text-cream-soft focus:outline-none focus:bg-paper dark:focus:bg-night-elevated"
                        />
                      </>
                    ) : (
                      <>
                        <p className="font-medium text-ink dark:text-cream-soft truncate">
                          {item.title}
                        </p>
                        <p className="text-xs text-ink-muted dark:text-sandstone truncate">
                          {item.artist} · SoundCloud
                        </p>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 shrink-0">
                  <select
                    value={encodePlacement(item.placement)}
                    onChange={(e) => {
                      const nextPlace = decodePlacement(e.target.value);
                      setPubBlogMedia((prev) =>
                        prev.map((row) =>
                          row.id === item.id ? { ...row, placement: nextPlace } : row
                        )
                      );
                    }}
                    aria-label="Розташування елемента"
                    className="min-h-[40px] px-2.5 py-2 text-xs bg-paper-warm dark:bg-night-deep rounded-lg text-ink dark:text-cream-soft focus:outline-none focus:bg-paper dark:focus:bg-night-elevated w-full sm:w-auto sm:max-w-[190px]"
                  >
                    {blogPlacementOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() =>
                      setPubBlogMedia((prev) => {
                        const next = [...prev];
                        const [moved] = next.splice(idx, 1);
                        next.splice(idx - 1, 0, moved);
                        return next;
                      })
                    }
                    aria-label="Підняти вище"
                    className="btn-editorial-ghost min-h-[40px] min-w-[40px] px-0 disabled:opacity-30"
                  >
                    <ArrowUp className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === pubBlogMedia.length - 1}
                    onClick={() =>
                      setPubBlogMedia((prev) => {
                        const next = [...prev];
                        const [moved] = next.splice(idx, 1);
                        next.splice(idx + 1, 0, moved);
                        return next;
                      })
                    }
                    aria-label="Опустити нижче"
                    className="btn-editorial-ghost min-h-[40px] min-w-[40px] px-0 disabled:opacity-30"
                  >
                    <ArrowDown className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPubBlogMedia((prev) => prev.filter((row) => row.id !== item.id))
                    }
                    aria-label="Видалити з допису"
                    className="btn-editorial-ghost min-h-[40px] min-w-[40px] px-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
