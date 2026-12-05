import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import type { ProseLightboxState } from './proseHelpers.ts';

interface ProseLightboxModalProps {
  lightboxState: ProseLightboxState | null;
  setLightboxState: Dispatch<SetStateAction<ProseLightboxState | null>>;
}

export function ProseLightboxModal({ lightboxState, setLightboxState }: ProseLightboxModalProps) {
  useEffect(() => {
    if (!lightboxState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxState(null);
        return;
      }
      if (lightboxState.urls.length > 1) {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          setLightboxState((prev) =>
            prev ? { ...prev, index: (prev.index + 1) % prev.urls.length } : null
          );
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          setLightboxState((prev) =>
            prev ? { ...prev, index: (prev.index - 1 + prev.urls.length) % prev.urls.length } : null
          );
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxState, setLightboxState]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {lightboxState && (
        <m.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-[70] bg-black/92 flex flex-col items-center justify-center p-4 sm:p-6"
          onClick={() => setLightboxState(null)}
          role="dialog"
          aria-modal="true"
          aria-label={lightboxState.alt}
        >
          <button
            type="button"
            onClick={() => setLightboxState(null)}
            aria-label="Закрити перегляд фото"
            className="absolute top-4 right-4 z-10 w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white inline-flex items-center justify-center cursor-pointer transition-colors"
          >
            <X className="w-5 h-5" />
          </button>

          {lightboxState.urls.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightboxState((prev) =>
                    prev
                      ? {
                          ...prev,
                          index: (prev.index - 1 + prev.urls.length) % prev.urls.length,
                        }
                      : null
                  );
                }}
                aria-label="Попереднє фото"
                className="absolute left-3 sm:left-6 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white inline-flex items-center justify-center cursor-pointer transition-colors"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightboxState((prev) =>
                    prev ? { ...prev, index: (prev.index + 1) % prev.urls.length } : null
                  );
                }}
                aria-label="Наступне фото"
                className="absolute right-3 sm:right-6 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white inline-flex items-center justify-center cursor-pointer transition-colors"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            </>
          )}

          <img
            src={lightboxState.urls[lightboxState.index] || lightboxState.urls[0]}
            alt={lightboxState.alt}
            width={1200}
            height={800}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onClick={(e) => e.stopPropagation()}
            className="max-w-full max-h-[85vh] object-contain rounded-xl shadow-2xl"
          />

          {lightboxState.urls.length > 1 && (
            <div className="mt-3 text-xs font-mono text-white/75 tabular-nums">
              {lightboxState.index + 1} / {lightboxState.urls.length}
            </div>
          )}
        </m.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
