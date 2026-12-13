import { Star } from 'lucide-react';
import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type SyntheticEvent,
} from 'react';

const STAR_SPARK_ANGLES = [0, 60, 120, 180, 240, 300] as const;

interface SwipeStarRatingProps {
  value: number;
  onChange?: (rating: number) => void;
  onDraggingChange?: (dragging: boolean) => void;
  readOnly?: boolean;
  locked?: boolean;
  disabled?: boolean;
  size?: 'sm' | 'md' | 'lg';
  showHint?: boolean;
  showValue?: boolean | 'active';
  ariaLabel?: string;
  transparent?: boolean;
  textColor?: string;
}

function clampToTenth(raw: number): number {
  const clamped = Math.max(0.1, Math.min(5, raw));
  return Math.round(clamped * 10) / 10;
}

export function SwipeStarRating({
  value,
  onChange,
  onDraggingChange,
  readOnly = false,
  locked = false,
  disabled = false,
  size = 'md',
  showHint = false,
  showValue = true,
  ariaLabel = 'Оцінка від 0.1 до 5.0 свайпом по зірочках',
  transparent = false,
  textColor,
}: SwipeStarRatingProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [draggingValue, setDraggingValue] = useState<number | null>(null);
  const [hoverValue, setHoverValue] = useState<number | null>(null);
  const [burstState, setBurstState] = useState<{ key: number; rating: number }>({
    key: 0,
    rating: 0,
  });
  const isDraggingRef = useRef(false);

  const isInteractive = !readOnly && !locked && !disabled && Boolean(onChange);
  const numericValue = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const displayValue = draggingValue ?? hoverValue ?? numericValue;

  const iconSizeClass =
    size === 'sm' ? 'w-4 h-4' : size === 'lg' ? 'w-7 h-7' : 'w-6 h-6';

  const triggerBurst = (finalRating: number) => {
    setBurstState((prev) => ({ key: prev.key + 1, rating: finalRating }));
  };

  const computeRatingFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return value || 5;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return value || 5;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return clampToTenth(ratio * 5);
  };

  const stopParentDrag = (e: SyntheticEvent) => {
    e.stopPropagation();
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!isInteractive) return;
    isDraggingRef.current = true;
    onDraggingChange?.(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors on synthetic events
    }
    const next = computeRatingFromClientX(e.clientX);
    setDraggingValue(next);
    setHoverValue(null);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (isDraggingRef.current) {
      e.stopPropagation();
      if (!isInteractive) return;
      const next = computeRatingFromClientX(e.clientX);
      setDraggingValue(next);
      return;
    }
    if (!isInteractive) return;
    if (e.pointerType === 'mouse') {
      const next = computeRatingFromClientX(e.clientX);
      setHoverValue(next);
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!isInteractive || !isDraggingRef.current) return;
    isDraggingRef.current = false;
    onDraggingChange?.(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
    const finalRating = computeRatingFromClientX(e.clientX);
    setDraggingValue(null);
    setHoverValue(null);
    triggerBurst(finalRating);
    onChange?.(finalRating);
  };

  const handlePointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    isDraggingRef.current = false;
    onDraggingChange?.(false);
    setDraggingValue(null);
    setHoverValue(null);
  };

  const handlePointerLeave = () => {
    if (!isDraggingRef.current) {
      setHoverValue(null);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!isInteractive) return;
    const base = value > 0 ? value : 3;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const next = clampToTenth(base + 0.1);
      triggerBurst(next);
      onChange?.(next);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      const next = clampToTenth(base - 0.1);
      triggerBurst(next);
      onChange?.(next);
    }
  };

  const burstTargetStar = Math.min(5, Math.max(1, Math.ceil(burstState.rating)));
  const isFiveStarBurst = burstState.key > 0 && burstState.rating >= 4.8;

  return (
    <div
      className="inline-flex flex-col gap-1 touch-none select-none"
      onPointerDown={stopParentDrag}
      onPointerMove={stopParentDrag}
      onPointerUp={stopParentDrag}
      onTouchStart={stopParentDrag}
      onTouchMove={stopParentDrag}
      onTouchEnd={stopParentDrag}
      onMouseDown={stopParentDrag}
    >
      <div className="inline-flex items-center gap-2.5">
        <div
          ref={trackRef}
          role={isInteractive ? 'slider' : 'img'}
          tabIndex={isInteractive ? 0 : undefined}
          aria-label={ariaLabel}
          aria-valuemin={isInteractive ? 0.1 : undefined}
          aria-valuemax={isInteractive ? 5 : undefined}
          aria-valuenow={isInteractive ? Number(displayValue.toFixed(1)) : undefined}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onPointerLeave={handlePointerLeave}
          onMouseDown={stopParentDrag}
          onTouchStart={stopParentDrag}
          onTouchMove={stopParentDrag}
          onTouchEnd={stopParentDrag}
          onKeyDown={handleKeyDown}
          className={`relative inline-flex items-center gap-1 min-h-[44px] py-2.5 px-2 -my-2 -mx-2 rounded-lg touch-none select-none transition-transform ${
            isInteractive
              ? transparent
                ? 'cursor-ew-resize focus-visible:outline-2 focus-visible:outline-pine dark:focus-visible:outline-silver'
                : 'cursor-ew-resize hover:bg-paper dark:hover:bg-night-elevated focus-visible:outline-2 focus-visible:outline-pine dark:focus-visible:outline-silver'
              : ''
          } ${
            draggingValue !== null
              ? transparent
                ? 'scale-[1.03]'
                : 'bg-paper dark:bg-night-elevated scale-[1.03]'
              : ''
          }`}
        >
          {[1, 2, 3, 4, 5].map((starIndex) => {
            const fillRatio = Math.max(0, Math.min(1, displayValue - (starIndex - 1)));
            const fillPercent = Math.round(fillRatio * 100);
            const shouldPopStar =
              burstState.key > 0 && starIndex <= burstTargetStar;
            const shouldSparkHere =
              burstState.key > 0 &&
              (starIndex === burstTargetStar || (isFiveStarBurst && starIndex === 3));
            const popStyle: CSSProperties | undefined = shouldPopStar
              ? { animationDelay: `${(starIndex - 1) * 32}ms` }
              : undefined;

            return (
              <span
                key={shouldPopStar ? `star-${starIndex}-${burstState.key}` : `star-${starIndex}`}
                style={popStyle}
                className={`relative inline-flex shrink-0 ${
                  shouldPopStar ? 'heart-bloom-pop' : ''
                }`}
              >
                {shouldSparkHere && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 flex items-center justify-center"
                  >
                    <span className="heart-bloom-ring absolute w-5 h-5 rounded-full border border-[#FACC15]/85" />
                    {STAR_SPARK_ANGLES.map((angle) => (
                      <span
                        key={angle}
                        style={{ '--petal-angle': `${angle}deg` } as CSSProperties}
                        className="heart-bloom-petal absolute w-1 h-1 rounded-full bg-[#FACC15]"
                      />
                    ))}
                  </span>
                )}
                <Star className={`${iconSizeClass} text-[#D4D4CE] dark:text-[#454545]`} strokeWidth={1.75} />
                {fillPercent > 0 && (
                  <span
                    className="absolute inset-y-0 left-0 overflow-hidden pointer-events-none"
                    style={{ width: `${fillPercent}%` }}
                  >
                    <Star
                      className={`${iconSizeClass} fill-[#FACC15] text-[#EAB308]`}
                      strokeWidth={1.75}
                    />
                  </span>
                )}
              </span>
            );
          })}
        </div>

        {(showValue === true && displayValue > 0) ||
        (showValue === 'active' && (draggingValue !== null || hoverValue !== null)) ? (
          <span
            key={burstState.key > 0 ? `val-${burstState.key}` : 'val-static'}
            style={transparent && textColor ? { color: textColor } : undefined}
            className={`font-mono text-xs tabular-nums transition-colors ${
              draggingValue !== null || hoverValue !== null
                ? transparent
                  ? `font-semibold bg-transparent ${textColor ? '' : 'text-amber-700 dark:text-[#FACC15]'}`
                  : 'font-semibold text-ink bg-[#FEF08A] dark:bg-[#FACC15] px-2 py-0.5 rounded'
                : transparent && textColor
                  ? ''
                  : 'text-ink-muted dark:text-sandstone-light'
            } ${burstState.key > 0 ? 'counter-pop-bump' : ''}`}
          >
            {displayValue.toFixed(1)}
          </span>
        ) : null}
      </div>

      {showHint && isInteractive && (
        <span className="text-xs text-ink-subtle dark:text-[#8E8A82]">
          Проведіть пальцем або мишею по зірочках (крок 0.1)
        </span>
      )}
    </div>
  );
}
