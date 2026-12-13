import { Award, Tag } from 'lucide-react';
import { memo } from 'react';
import {
  getEffectivePriceUah,
  parseStoreProductPromo,
  type StoreProduct,
} from '../types.ts';
import { PromoCountdown, type PromoBadgeSize } from './PromoCountdown.tsx';

export interface ProductPromoSummary {
  basePriceUah: number;
  finalPriceUah: number;
  discountPct: number;
  hasDiscount: boolean;
  isBestseller: boolean;
  promoLabel: string;
  promoEndsAt: string;
  hasFutureCountdown: boolean;
  hasAnyBadge: boolean;
}

export function getProductPromoSummary(
  product: StoreProduct,
  nowMs = Date.now()
): ProductPromoSummary {
  const basePriceUah = Math.max(0, Math.round(Number(product.priceUah) || 0));
  const finalPriceUah = getEffectivePriceUah(product);
  const discountPct =
    finalPriceUah < basePriceUah
      ? Math.max(0, Math.min(90, Math.round(Number(product.discountPercent) || 0)))
      : 0;
  const hasDiscount = discountPct > 0 && finalPriceUah < basePriceUah;
  const parsed = parseStoreProductPromo(product);
  const promoLabel = product.promoActive
    ? parsed.cleanPromoLabel || (!parsed.isBestseller && !hasDiscount ? 'Акція' : '')
    : '';
  const promoEndsAt = product.promoActive ? parsed.promoEndsAt : '';
  const hasFutureCountdown = Boolean(
    promoEndsAt && Number.isFinite(Date.parse(promoEndsAt)) && Date.parse(promoEndsAt) > nowMs
  );
  const hasAnyBadge =
    parsed.isBestseller || Boolean(promoLabel) || hasDiscount || hasFutureCountdown;

  return {
    basePriceUah,
    finalPriceUah,
    discountPct,
    hasDiscount,
    isBestseller: parsed.isBestseller,
    promoLabel,
    promoEndsAt,
    hasFutureCountdown,
    hasAnyBadge,
  };
}

export const ProductPromoBadges = memo(function ProductPromoBadges({
  product,
  size = 'card',
  className = '',
}: {
  product: StoreProduct;
  size?: PromoBadgeSize;
  className?: string;
}) {
  const summary = getProductPromoSummary(product);
  if (!summary.hasAnyBadge) return null;

  const badgeSizeClass =
    size === 'modal'
      ? 'px-2.5 py-0.5 text-xs gap-1'
      : size === 'compact'
        ? 'px-1.5 py-0.5 text-xs gap-1'
        : 'px-2 py-0.5 text-xs gap-1';

  const discountSizeClass =
    size === 'modal'
      ? 'px-2 py-0.5 text-xs'
      : size === 'compact'
        ? 'px-1.5 py-0.5 text-xs'
        : 'px-2 py-0.5 text-xs';

  const iconClass = size === 'modal' ? 'w-3 h-3' : 'w-2.5 h-2.5';

  return (
    <div
      className={`flex flex-wrap items-center ${
        size === 'compact' ? 'gap-1' : 'gap-1.5'
      } ${className}`}
    >
      {summary.isBestseller && (
        <span
          className={`inline-flex items-center rounded-md bg-[#2A2012]/95 text-[#F7DF9C] border border-[#F7DF9C]/25 font-semibold leading-tight tracking-wide shadow-sm whitespace-nowrap ${badgeSizeClass}`}
        >
          <Award className={`${iconClass} shrink-0`} strokeWidth={2.1} />
          <span>Бестселлер</span>
        </span>
      )}

      {summary.promoLabel && (
        <span
          className={`inline-flex items-center rounded-md bg-[#18291F]/95 text-[#E8F1C8] border border-[#BCD369]/30 font-semibold leading-tight tracking-wide shadow-sm max-w-full truncate ${badgeSizeClass}`}
        >
          <Tag className={`${iconClass} shrink-0 text-[#BCD369]`} strokeWidth={2.1} />
          <span className="truncate">{summary.promoLabel}</span>
        </span>
      )}

      {summary.hasDiscount && (
        <span
          className={`inline-flex items-center rounded-md bg-[#BCD369] text-[#122218] font-mono font-bold leading-tight tabular-nums shadow-sm whitespace-nowrap ${discountSizeClass}`}
        >
          −{summary.discountPct}%
        </span>
      )}

      {summary.hasFutureCountdown && (
        <PromoCountdown endsAtIso={summary.promoEndsAt} size={size} />
      )}
    </div>
  );
});

export type PriceDisplaySize = 'repeater' | 'compact' | 'card' | 'modal';

export const ProductPriceDisplay = memo(function ProductPriceDisplay({
  product,
  size = 'card',
  hasCustomSurface = false,
  isLightCustomSurface = false,
  showDiscountBadge = false,
}: {
  product: StoreProduct;
  size?: PriceDisplaySize;
  hasCustomSurface?: boolean;
  isLightCustomSurface?: boolean;
  showDiscountBadge?: boolean;
}) {
  const { basePriceUah, finalPriceUah, discountPct, hasDiscount } = getProductPromoSummary(product);

  const salePriceClass =
    size === 'modal'
      ? 'text-2xl sm:text-[26px] leading-none'
      : size === 'repeater'
        ? 'text-[15px] sm:text-base leading-none'
        : size === 'compact'
          ? 'text-sm leading-tight'
          : 'text-base sm:text-[17px] leading-tight';

  const oldPriceClass =
    size === 'modal'
      ? 'text-sm sm:text-base'
      : 'text-xs';

  const plainPriceClass =
    size === 'modal'
      ? 'text-2xl sm:text-[26px] leading-none'
      : size === 'repeater'
        ? 'text-[15px] sm:text-base leading-none'
        : size === 'compact'
          ? 'text-sm leading-tight'
          : 'text-base sm:text-[17px] leading-tight';

  const plainPriceColorClass = hasCustomSurface
    ? isLightCustomSurface
      ? 'text-[#141413]'
      : 'text-[#F4F1EA]'
    : 'text-ink dark:text-cream';

  const salePriceColorClass = hasCustomSurface
    ? isLightCustomSurface
      ? 'text-[#B91C1C]'
      : 'text-[#FECDD3]'
    : 'text-[#E11D48] dark:text-[#FB7185]';

  const discountBadgeClass = hasCustomSurface
    ? isLightCustomSurface
      ? 'bg-black/[0.1] text-[#991B1B]'
      : 'bg-white/[0.16] text-[#FDFCFA]'
    : 'bg-rose-500/14 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300';

  if (hasDiscount) {
    return (
      <div className="inline-flex flex-wrap items-baseline gap-1.5 font-sans tabular-nums min-w-0 shrink-0">
        <span
          className={`inline-flex items-baseline font-bold tracking-[-0.02em] whitespace-nowrap ${salePriceClass} ${salePriceColorClass}`}
        >
          <span>{finalPriceUah}</span>
          <span className={`ml-0.5 font-medium opacity-80 ${size === 'modal' ? 'text-base' : 'text-xs'}`}>₴</span>
        </span>
        <span
          className={`inline-flex items-baseline line-through whitespace-nowrap ${oldPriceClass} ${
            hasCustomSurface ? 'opacity-65' : 'text-ink-muted/75 dark:text-parchment/55'
          }`}
        >
          <span>{basePriceUah}</span>
          <span className={`ml-0.5 ${size === 'modal' ? 'text-sm' : 'text-xs'}`}>₴</span>
        </span>
        {showDiscountBadge && discountPct > 0 && (
          <span className={`self-center inline-flex items-center rounded px-1.5 py-[1px] text-xs font-semibold leading-tight tabular-nums whitespace-nowrap ${discountBadgeClass}`}>
            −{discountPct}%
          </span>
        )}
      </div>
    );
  }

  return (
    <span
      className={`inline-flex items-baseline font-sans font-bold tracking-[-0.02em] tabular-nums whitespace-nowrap shrink-0 ${plainPriceClass} ${plainPriceColorClass}`}
    >
      <span>{finalPriceUah}</span>
      <span className={`ml-0.5 font-medium opacity-70 ${size === 'modal' ? 'text-base' : 'text-xs'}`}>₴</span>
    </span>
  );
});
