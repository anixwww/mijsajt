import { Feather } from 'lucide-react';

interface EmptySectionStateProps {
  className?: string;
}

export function EmptySectionState({ className = '' }: EmptySectionStateProps) {
  return (
    <div
      aria-hidden="true"
      className={`py-16 sm:py-20 px-6 flex flex-col items-center justify-center text-center select-none ${className}`}
    >
      <div className="flex items-center gap-3">
        <span className="h-px w-8 bg-gradient-to-r from-transparent to-pine/35 dark:to-white/25" />
        <span className="w-8 h-8 rounded-full bg-pine/[0.07] dark:bg-white/[0.06] inline-flex items-center justify-center text-pine dark:text-silver">
          <Feather className="w-3.5 h-3.5" strokeWidth={1.6} />
        </span>
        <span className="h-px w-8 bg-gradient-to-l from-transparent to-pine/35 dark:to-white/25" />
      </div>
    </div>
  );
}
