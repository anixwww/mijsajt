import { memo, type ChangeEvent, type RefObject } from 'react';
import { Check, Loader2, Trash2, Upload } from 'lucide-react';

interface GuestAvatarPickerPanelProps {
  currentPhotoUrl?: string | null;
  avatarPhotos: string[];
  loadingAvatarPhotos: boolean;
  avatarUploading: boolean;
  avatarSavingUrl: string | null;
  avatarFileInputRef: RefObject<HTMLInputElement | null>;
  onAvatarFileChange: (e: ChangeEvent<HTMLInputElement>) => void;
  onSelectAvatarPhoto: (photoUrl: string) => void;
}

export const GuestAvatarPickerPanel = memo(function GuestAvatarPickerPanel({
  currentPhotoUrl,
  avatarPhotos,
  loadingAvatarPhotos,
  avatarUploading,
  avatarSavingUrl,
  avatarFileInputRef,
  onAvatarFileChange,
  onSelectAvatarPhoto,
}: GuestAvatarPickerPanelProps) {
  return (
    <div className="p-3.5 bg-white dark:bg-night-card rounded-2xl border border-black/[0.06] dark:border-white/[0.08] space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-xs font-semibold text-ink dark:text-cream">
          Оберіть аватар із завантажених фото
        </p>
        <div className="flex items-center gap-1.5">
          <input
            ref={avatarFileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={onAvatarFileChange}
            className="hidden"
          />
          <button
            type="button"
            disabled={avatarUploading || avatarSavingUrl !== null}
            onClick={() => avatarFileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-paper-warm dark:bg-night-elevated hover:bg-paper-sand dark:hover:bg-night-muted text-[11px] font-medium text-ink dark:text-cream transition-colors cursor-pointer disabled:opacity-50"
          >
            {avatarUploading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Upload className="w-3.5 h-3.5" strokeWidth={1.85} />
            )}
            <span>{avatarUploading ? 'Завантаження...' : 'Завантажити нове'}</span>
          </button>
          {currentPhotoUrl && (
            <button
              type="button"
              disabled={avatarUploading || avatarSavingUrl !== null}
              onClick={() => onSelectAvatarPhoto('')}
              title="Прибрати аватар"
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3 h-3" />
              <span>Прибрати</span>
            </button>
          )}
        </div>
      </div>

      {loadingAvatarPhotos ? (
        <div className="grid grid-cols-5 sm:grid-cols-6 gap-2">
          {[0, 1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="aspect-square rounded-full bg-paper-warm dark:bg-night-elevated animate-pulse"
            />
          ))}
        </div>
      ) : avatarPhotos.length === 0 ? (
        <p className="text-[11px] text-ink-muted dark:text-sandstone py-2">
          Немає збережених фото. Завантажте власне зображення кнопкою вище.
        </p>
      ) : (
        <div className="grid grid-cols-5 sm:grid-cols-6 gap-2 max-h-44 overflow-y-auto p-0.5">
          {avatarPhotos.map((photoUrl) => {
            const isActive = currentPhotoUrl === photoUrl;
            const isSavingThis = avatarSavingUrl === photoUrl;
            return (
              <button
                key={photoUrl}
                type="button"
                disabled={avatarUploading || avatarSavingUrl !== null}
                onClick={() => onSelectAvatarPhoto(photoUrl)}
                aria-label={isActive ? 'Поточний аватар' : 'Обрати цей аватар'}
                className={`relative aspect-square rounded-full overflow-hidden cursor-pointer transition-all focus-visible:outline-2 focus-visible:outline-pine dark:focus-visible:outline-cream disabled:opacity-60 ${
                  isActive
                    ? 'ring-2 ring-pine dark:ring-cream ring-offset-2 ring-offset-white dark:ring-offset-night-card'
                    : 'ring-1 ring-black/10 dark:ring-white/12 hover:scale-105'
                }`}
              >
                <img
                  src={photoUrl}
                  alt="Варіант аватара"
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
                {(isActive || isSavingThis) && (
                  <span className="absolute inset-0 bg-black/35 flex items-center justify-center text-white">
                    {isSavingThis ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Check className="w-4 h-4" strokeWidth={2.5} />
                    )}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});
