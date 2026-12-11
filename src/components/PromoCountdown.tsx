import { Clock } from 'lucide-react';
import { memo, useState } from 'react';
import { usePageVisibility } from '../hooks/useViewportActivity.ts';
import { useSharedInterval } from '../hooks/useSharedInterval.ts';
import { formatPromoCountdown } from '../types.ts';

export type PromoBadgeSize = 'compact' | 'card' | 'modal';
export type PromoBadgeVariant = 'badge' | 'inline';

interface PromoCountdownProps {
  endsAtIso?: string;
  size?: PromoBadgeSize;
  variant?: PromoBadgeVariant;
  hasCustomSurface?: boolean;
  isLightCustomSurface?: boolean;
}

export const PromoCountdown = memo(function PromoCountdown({
  endsAtIso,
  size = 'card',
  variant = 'badge',
  hasCustomSurface = false,
  isLightCustomSurface = false,
}: PromoCountdownProps) {
  const isVisible = usePageVisibility();
  const [nowMs, setNowMs] = useState(() => Date.now());

  const targetMs = endsAtIso ? Date.parse(endsAtIso) : NaN;
  const isFuture = Number.isFinite(targetMs) && targetMs > nowMs;

  useSharedInterval(() => {
    if (!endsAtIso || !Number.isFinite(targetMs) || !isVisible) return;
    setNowMs(Date.now());
  }, 1000);

  if (!endsAtIso || !isFuture) return null;
  const countdownText = formatPromoCountdown(endsAtIso, nowMs);
  if (!countdownText) return null;

  if (variant === 'inline') {
    const inlineClass = hasCustomSurface
      ? isLightCustomSurface
        ? 'bg-black/[0.08] text-[#141413]/85'
        : 'bg-white/[0.14] text-[#FDFCFA]/90'
      : 'bg-black/[0.06] dark:bg-white/[0.08] text-ink-muted dark:text-parchment';
    const iconClass = hasCustomSurface
      ? isLightCustomSurface
        ? 'text-[#B91C1C]'
        : 'text-rose-200'
      : 'text-rose-600 dark:text-rose-400';
    return (
      <span
        title="До завершення акції"
        className={`inline-flex items-center gap-1 rounded px-1.5 py-[1px] font-sans text-xs font-medium leading-tight tabular-nums whitespace-nowrap ${inlineClass}`}
      >
        <Clock className={`w-2.5 h-2.5 shrink-0 ${iconClass}`} strokeWidth={2.1} />
        <span>{countdownText}</span>
      </span>
    );
  }

  const boxClass =
    size === 'modal'
      ? 'px-2.5 py-0.5 text-xs gap-1'
      : size === 'compact'
        ? 'px-1.5 py-0.5 text-xs gap-1'
        : 'px-2 py-0.5 text-xs gap-1';

  const iconClass = size === 'modal' ? 'w-3 h-3' : 'w-2.5 h-2.5';

  return (
    <span
      className={`inline-flex items-center rounded-md bg-black/85 text-white border border-white/15 font-sans font-semibold leading-tight tabular-nums shadow-sm whitespace-nowrap ${boxClass}`}
    >
      <Clock className={`${iconClass} shrink-0 text-rose-400`} strokeWidth={2.2} />
      <span>{countdownText}</span>
    </span>
  );
});
