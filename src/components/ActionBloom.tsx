import { Bookmark, Check, ShoppingBag, Star } from 'lucide-react';
import type { CSSProperties } from 'react';

const SPARK_ANGLES = [0, 60, 120, 180, 240, 300] as const;

interface BookmarkBloomIconProps {
  saved: boolean;
  bloomKey?: number;
  phase?: 'idle' | 'save' | 'unsave';
  bloomOnUnsaved?: boolean;
  className?: string;
  strokeWidth?: number;
}

export function BookmarkBloomIcon({
  saved,
  bloomKey = 0,
  phase = 'idle',
  bloomOnUnsaved = false,
  className = 'w-4 h-4',
  strokeWidth = 1.85,
}: BookmarkBloomIconProps) {
  const showBloom = bloomKey > 0 && phase === 'save' && (saved || bloomOnUnsaved);
  const iconAnimClass = showBloom
    ? 'heart-bloom-pop'
    : bloomKey > 0 && phase === 'unsave' && !saved
      ? 'heart-unlike-pop'
      : '';

  return (
    <span className="relative inline-flex items-center justify-center shrink-0">
      {showBloom && (
        <span
          key={`bm-bloom-${bloomKey}`}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <span className="heart-bloom-ring absolute w-5 h-5 rounded-full border border-cinema-red/75 dark:border-[#FDA4AF]/80" />
          {SPARK_ANGLES.map((angle) => (
            <span
              key={angle}
              style={{ '--petal-angle': `${angle}deg` } as CSSProperties}
              className="heart-bloom-petal absolute w-1 h-1 rounded-full bg-cinema-red dark:bg-[#FDA4AF]"
            />
          ))}
        </span>
      )}
      <Bookmark
        key={bloomKey > 0 ? `bm-${bloomKey}-${phase}` : 'bm-static'}
        className={`${className} transition-transform duration-150 ${
          saved ? 'fill-current' : ''
        } ${iconAnimClass}`}
        strokeWidth={strokeWidth}
      />
    </span>
  );
}

interface CartBloomIconProps {
  bloomKey?: number;
  iconType?: 'check' | 'bag';
  className?: string;
  strokeWidth?: number;
}

export function CartBloomIcon({
  bloomKey = 0,
  iconType = 'check',
  className = 'w-3.5 h-3.5',
  strokeWidth = 2,
}: CartBloomIconProps) {
  const showBloom = bloomKey > 0;
  const Icon = iconType === 'bag' ? ShoppingBag : Check;

  return (
    <span className="relative inline-flex items-center justify-center shrink-0">
      {showBloom && (
        <span
          key={`cart-bloom-${bloomKey}`}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <span className="heart-bloom-ring absolute w-5 h-5 rounded-full border border-emerald-500/75 dark:border-[#BCD369]/80" />
          {SPARK_ANGLES.map((angle) => (
            <span
              key={angle}
              style={{ '--petal-angle': `${angle}deg` } as CSSProperties}
              className="heart-bloom-petal absolute w-1 h-1 rounded-full bg-emerald-500 dark:bg-[#BCD369]"
            />
          ))}
        </span>
      )}
      <Icon
        key={bloomKey > 0 ? `cart-icon-${bloomKey}` : 'cart-icon-static'}
        className={`${className} ${showBloom ? 'heart-bloom-pop' : ''}`}
        strokeWidth={strokeWidth}
      />
    </span>
  );
}

interface StarBloomIconProps {
  bloomKey?: number;
  className?: string;
  strokeWidth?: number;
}

export function StarBloomIcon({
  bloomKey = 0,
  className = 'w-3.5 h-3.5',
  strokeWidth = 1.85,
}: StarBloomIconProps) {
  const showBloom = bloomKey > 0;

  return (
    <span className="relative inline-flex items-center justify-center shrink-0">
      {showBloom && (
        <span
          key={`star-bloom-${bloomKey}`}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <span className="heart-bloom-ring absolute w-5 h-5 rounded-full border border-[#FACC15]/85" />
          {SPARK_ANGLES.map((angle) => (
            <span
              key={angle}
              style={{ '--petal-angle': `${angle}deg` } as CSSProperties}
              className="heart-bloom-petal absolute w-1 h-1 rounded-full bg-[#FACC15]"
            />
          ))}
        </span>
      )}
      <Star
        key={bloomKey > 0 ? `star-icon-${bloomKey}` : 'star-icon-static'}
        className={`${className} ${showBloom ? 'heart-bloom-pop' : ''}`}
        strokeWidth={strokeWidth}
      />
    </span>
  );
}
