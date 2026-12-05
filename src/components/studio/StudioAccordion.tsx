import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

interface StudioAccordionSectionProps {
  id?: string;
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  badge?: ReactNode;
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
}

export function StudioAccordionSection({
  id,
  title,
  subtitle,
  icon,
  badge,
  isOpen,
  onToggle,
  children,
}: StudioAccordionSectionProps) {
  return (
    <section
      id={id}
      className="rounded-xl bg-paper dark:bg-night-card overflow-hidden transition-colors"
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        className="w-full min-h-[48px] px-4 sm:px-5 py-3 flex items-center justify-between gap-3 text-left hover:bg-paper-warm/70 dark:hover:bg-night-hover transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {icon && (
            <span className="text-pine dark:text-silver shrink-0 flex items-center">
              {icon}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h5 className="text-sm font-semibold text-ink dark:text-cream-soft truncate">
                {title}
              </h5>
              {badge}
            </div>
            {subtitle && (
              <p className="text-xs text-ink-muted dark:text-sandstone mt-0.5 line-clamp-1">
                {subtitle}
              </p>
            )}
          </div>
        </div>

        <ChevronDown
          className={`w-4 h-4 text-ink-muted dark:text-sandstone shrink-0 transition-transform duration-200 ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isOpen && (
        <div className="px-4 sm:px-5 pb-5 pt-4 border-t border-paper-sand/80 dark:border-night-elevated space-y-4">
          {children}
        </div>
      )}
    </section>
  );
}
