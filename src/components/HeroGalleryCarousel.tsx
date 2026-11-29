import { ChevronLeft, ChevronRight } from 'lucide-react';
import { AnimatePresence, m, type Variants } from 'motion/react';
import { memo, useEffect, useRef, useState } from 'react';
import { useViewportActivity } from '../hooks/useViewportActivity.ts';
import { useSharedInterval } from '../hooks/useSharedInterval.ts';
import { EditorialImage } from './EditorialImage.tsx';

const HERO_CENTER_SLIDE_VARIANTS: Variants = {
  enter: (dir: 1 | -1) => ({
    opacity: 0,
    x: dir * 18,
    scale: 1.03,
    zIndex: 2,
  }),
  center: {
    opacity: 1,
    x: 0,
    scale: 1,
    zIndex: 2,
    transition: {
      opacity: { duration: 1.05, ease: [0.25, 0.1, 0.25, 1] as const },
      x: { duration: 1.15, ease: [0.22, 1, 0.36, 1] as const },
      scale: { duration: 1.25, ease: [0.22, 1, 0.36, 1] as const },
    },
  },
  exit: (dir: 1 | -1) => ({
    opacity: [1, 0.92, 0],
    x: dir * -14,
    scale: 0.975,
    zIndex: 1,
    transition: {
      opacity: { duration: 1.05, times: [0, 0.65, 1], ease: 'easeInOut' },
      x: { duration: 1.15, ease: [0.32, 0, 0.2, 1] as const },
      scale: { duration: 1.15, ease: [0.32, 0, 0.2, 1] as const },
    },
  }),
};

interface HeroGalleryCarouselProps {
  photos: string[];
  pausedByModal: boolean;
  onPhotoFailed: (url: string) => void;
}

export const HeroGalleryCarousel = memo(function HeroGalleryCarousel({
  photos,
  pausedByModal,
  onPhotoFailed,
}: HeroGalleryCarouselProps) {
  const galleryRef = useRef<HTMLDivElement | null>(null);
  const galleryActivity = useViewportActivity(galleryRef);

  const [activePhotoIndex, setActivePhotoIndex] = useState(0);
  const [photoDirection, setPhotoDirection] = useState<1 | -1>(1);
  const [isGalleryPaused, setIsGalleryPaused] = useState(false);

  const safePhotoIndex = photos.length > 0 ? activePhotoIndex % photos.length : 0;
  const currentGalleryPhoto = photos[safePhotoIndex] || photos[0] || '';
  const prevPhotoIndex =
    photos.length > 1 ? (safePhotoIndex - 1 + photos.length) % photos.length : 0;
  const nextPhotoIndex = photos.length > 1 ? (safePhotoIndex + 1) % photos.length : 0;

  useEffect(() => {
    setActivePhotoIndex(0);
  }, [photos.length]);

  useEffect(() => {
    if (photos.length <= 1 || typeof Image === 'undefined') return;
    let cancelled = false;
    const warmSecondaryPhotos = () => {
      if (cancelled) return;
      photos.slice(1).forEach((src) => {
        const img = new Image();
        img.src = src;
      });
    };
    let idleId: number | null = null;
    let timerId: number | null = null;
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(warmSecondaryPhotos, { timeout: 2000 });
    } else {
      timerId = window.setTimeout(warmSecondaryPhotos, 900);
    }
    return () => {
      cancelled = true;
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [photos]);

  useEffect(() => {
    if (photos.length <= 1 || typeof Image === 'undefined') return;
    const lookAheadIndices = [
      prevPhotoIndex,
      nextPhotoIndex,
      (safePhotoIndex + 2) % photos.length,
      (safePhotoIndex - 2 + photos.length) % photos.length,
    ];
    const seen = new Set<string>();
    lookAheadIndices.forEach((idx) => {
      const src = photos[idx];
      if (!src || seen.has(src)) return;
      seen.add(src);
      const img = new Image();
      img.src = src;
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {});
      }
    });
  }, [photos, prevPhotoIndex, nextPhotoIndex, safePhotoIndex]);

  const [elapsed, setElapsed] = useState(0);
  useSharedInterval(() => {
    if (
      photos.length <= 1 ||
      isGalleryPaused ||
      pausedByModal ||
      !galleryActivity.isActive
    ) {
      setElapsed(0);
      return;
    }
    setElapsed((prev) => {
      if (prev >= 4) {
        setPhotoDirection(1);
        setActivePhotoIndex((p) => (p + 1) % photos.length);
        return 0;
      }
      return prev + 1;
    });
  }, 1000);

  const handleNextGalleryPhoto = () => {
    if (photos.length <= 1) return;
    setPhotoDirection(1);
    setActivePhotoIndex((prev) => (prev + 1) % photos.length);
  };

  const handlePrevGalleryPhoto = () => {
    if (photos.length <= 1) return;
    setPhotoDirection(-1);
    setActivePhotoIndex((prev) => (prev - 1 + photos.length) % photos.length);
  };

  const handleSelectGalleryPhoto = (index: number) => {
    if (index === safePhotoIndex || photos.length <= 1) return;
    setPhotoDirection(index > safePhotoIndex ? 1 : -1);
    setActivePhotoIndex(index);
  };

  return (
    <div
      ref={galleryRef}
      onPointerEnter={() => {
        if (photos.length > 1) setIsGalleryPaused(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') setIsGalleryPaused(false);
      }}
      className="group relative w-full h-full overflow-hidden select-none"
    >
      <div
        onClick={photos.length > 1 ? handleNextGalleryPhoto : undefined}
        className={`relative w-full h-full ${photos.length > 1 ? 'cursor-pointer' : ''}`}
        role={photos.length > 1 ? 'region' : undefined}
        aria-roledescription={photos.length > 1 ? 'carousel' : undefined}
        aria-label="Галерея фото Андрія Даньківа"
      >
        <AnimatePresence initial={false} mode="sync" custom={photoDirection}>
          <m.div
            key={`${currentGalleryPhoto}-${safePhotoIndex}`}
            custom={photoDirection}
            variants={HERO_CENTER_SLIDE_VARIANTS}
            initial="enter"
            animate="center"
            exit="exit"
            style={{ willChange: 'transform, opacity' }}
            className="absolute inset-0"
          >
            <EditorialImage
              src={currentGalleryPhoto}
              alt={`Андрій Даньків — фото автора${
                photos.length > 1 ? ` (${safePhotoIndex + 1} з ${photos.length})` : ''
              }`}
              titleFallback="Андрій Даньків"
              priority
              transparentBg
              width={1200}
              height={800}
              aspectClassName="w-full h-full"
              className="w-full h-full"
              onImageError={() => onPhotoFailed(currentGalleryPhoto)}
            />
          </m.div>
        </AnimatePresence>
      </div>

      {photos.length > 1 && (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/38 via-black/12 to-transparent"
          />

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handlePrevGalleryPhoto();
            }}
            aria-label="Попереднє фото"
            className="absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/55 hover:bg-black/75 text-white inline-flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity duration-200 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" strokeWidth={2} />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleNextGalleryPhoto();
            }}
            aria-label="Наступне фото"
            className="absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/55 hover:bg-black/75 text-white inline-flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity duration-200 cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" strokeWidth={2} />
          </button>

          <div className="absolute inset-x-3 bottom-3 flex items-center justify-center gap-1.5 z-10">
            {(() => {
              const total = photos.length;
              const maxVisible = 9;
              let start = 0;
              let end = total;
              if (total > maxVisible) {
                const half = Math.floor(maxVisible / 2);
                start = Math.max(0, Math.min(safePhotoIndex - half, total - maxVisible));
                end = start + maxVisible;
              }
              return photos.slice(start, end).map((photoUrl, offset) => {
                const idx = start + offset;
                const active = idx === safePhotoIndex;
                const isEdge =
                  total > maxVisible &&
                  ((offset === 0 && start > 0) ||
                    (offset === maxVisible - 1 && end < total));
                return (
                  <button
                    key={`${photoUrl}-${idx}`}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSelectGalleryPhoto(idx);
                    }}
                    aria-label={`Показати фото ${idx + 1} з ${total}`}
                    aria-current={active ? 'true' : undefined}
                    className={`h-1 rounded-full transition-all duration-300 cursor-pointer ${
                      active
                        ? 'w-5 bg-white shadow-xs'
                        : isEdge
                          ? 'w-1 bg-white/35 hover:bg-white/70'
                          : 'w-1.5 bg-white/48 hover:bg-white/80'
                    }`}
                  />
                );
              });
            })()}
          </div>
        </>
      )}
    </div>
  );
});
