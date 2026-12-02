import { Crown, Flame, Heart } from 'lucide-react';
import type { TopRankNumber, UserTopBadges } from '../types.ts';

interface UserRankBadgesProps {
  badges?: UserTopBadges | null;
  size?: 'xs' | 'md';
  className?: string;
}

const ACTIVITY_TIER_STYLES: Record<
  TopRankNumber,
  { text: string; icon: string; title: string; label: string }
> = {
  1: {
    text: 'text-amber-700/80 dark:text-amber-200/70',
    icon: 'text-amber-600/80 dark:text-amber-300/70',
    title: 'Топ-1 у рейтингу активності',
    label: 'Топ-1 активність',
  },
  2: {
    text: 'text-slate-600/80 dark:text-slate-300/65',
    icon: 'text-slate-500/80 dark:text-slate-300/65',
    title: 'Топ-2 у рейтингу активності',
    label: 'Топ-2 активність',
  },
  3: {
    text: 'text-amber-800/75 dark:text-orange-200/60',
    icon: 'text-amber-700/75 dark:text-orange-300/60',
    title: 'Топ-3 у рейтингу активності',
    label: 'Топ-3 активність',
  },
  4: {
    text: 'text-ink-muted/75 dark:text-parchment/55',
    icon: 'text-ink-muted/70 dark:text-parchment/50',
    title: 'Топ-4 у рейтингу активності',
    label: 'Топ-4 активність',
  },
  5: {
    text: 'text-ink-muted/75 dark:text-parchment/55',
    icon: 'text-ink-muted/70 dark:text-parchment/50',
    title: 'Топ-5 у рейтингу активності',
    label: 'Топ-5 активність',
  },
};

const DONOR_TIER_STYLES: Record<
  TopRankNumber,
  { text: string; icon: string; title: string; label: string }
> = {
  1: {
    text: 'text-rose-700/80 dark:text-rose-200/70',
    icon: 'text-rose-600/75 dark:text-rose-300/70 fill-rose-400/20',
    title: 'Топ-1 у рейтингу донатерів',
    label: 'Топ-1 донат',
  },
  2: {
    text: 'text-rose-600/75 dark:text-rose-300/60',
    icon: 'text-rose-500/70 dark:text-rose-300/60 fill-rose-400/15',
    title: 'Топ-2 у рейтингу донатерів',
    label: 'Топ-2 донат',
  },
  3: {
    text: 'text-pink-700/70 dark:text-pink-200/55',
    icon: 'text-pink-600/65 dark:text-pink-300/55 fill-pink-400/12',
    title: 'Топ-3 у рейтингу донатерів',
    label: 'Топ-3 донат',
  },
  4: {
    text: 'text-ink-muted/75 dark:text-parchment/55',
    icon: 'text-ink-muted/70 dark:text-parchment/50',
    title: 'Топ-4 у рейтингу донатерів',
    label: 'Топ-4 донат',
  },
  5: {
    text: 'text-ink-muted/75 dark:text-parchment/55',
    icon: 'text-ink-muted/70 dark:text-parchment/50',
    title: 'Топ-5 у рейтингу донатерів',
    label: 'Топ-5 донат',
  },
};

function isTop5(rank: unknown): rank is TopRankNumber {
  return typeof rank === 'number' && Number.isInteger(rank) && rank >= 1 && rank <= 5;
}

export function UserRankBadges({
  badges,
  size = 'xs',
  className = '',
}: UserRankBadgesProps) {
  if (!badges) return null;
  const hasActivity = isTop5(badges.activityRank);
  const hasDonor = isTop5(badges.donorRank);
  if (!hasActivity && !hasDonor) return null;

  const isProfileSize = size === 'md';

  return (
    <span
      className={`inline-flex items-center flex-wrap ${
        isProfileSize ? 'gap-3' : 'gap-1.5'
      } ${className}`}
    >
      {hasActivity && badges.activityRank && (() => {
        const tier = ACTIVITY_TIER_STYLES[badges.activityRank];
        return (
          <span
            title={tier.title}
            aria-label={tier.title}
            className={`inline-flex items-center font-medium tracking-tight select-none shrink-0 ${
              isProfileSize
                ? 'gap-1 text-xs leading-none'
                : 'gap-0.5 text-[10.5px] leading-none'
            } ${tier.text}`}
          >
            {badges.activityRank === 1 ? (
              <Crown
                className={`${isProfileSize ? 'w-3.5 h-3.5' : 'w-2.5 h-2.5'} shrink-0 ${tier.icon}`}
                strokeWidth={1.85}
              />
            ) : (
              <Flame
                className={`${isProfileSize ? 'w-3.5 h-3.5' : 'w-2.5 h-2.5'} shrink-0 ${tier.icon}`}
                strokeWidth={1.85}
              />
            )}
            <span className="tabular-nums">
              {isProfileSize ? tier.label : `#${badges.activityRank}`}
            </span>
          </span>
        );
      })()}

      {hasDonor && badges.donorRank && (() => {
        const tier = DONOR_TIER_STYLES[badges.donorRank];
        return (
          <span
            title={tier.title}
            aria-label={tier.title}
            className={`inline-flex items-center font-medium tracking-tight select-none shrink-0 ${
              isProfileSize
                ? 'gap-1 text-xs leading-none'
                : 'gap-0.5 text-[10.5px] leading-none'
            } ${tier.text}`}
          >
            <Heart
              className={`${isProfileSize ? 'w-3.5 h-3.5' : 'w-2.5 h-2.5'} shrink-0 ${tier.icon}`}
              strokeWidth={1.85}
            />
            <span className="tabular-nums">
              {isProfileSize ? tier.label : `#${badges.donorRank}`}
            </span>
          </span>
        );
      })()}
    </span>
  );
}
