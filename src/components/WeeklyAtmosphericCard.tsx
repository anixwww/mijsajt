import type { ButtonHTMLAttributes, ReactNode } from 'react';

export const WEEKLY_ATMOSPHERIC_SURFACE_CLASS =
  'relative overflow-hidden rounded-[28px] bg-gradient-to-b from-paper-warm via-[#EAE6DC] to-[#E2DDD1] dark:from-night-card dark:via-night-panel dark:to-night-deep px-6 py-8 sm:px-12 sm:py-12 shadow-[0_24px_60px_-32px_rgba(20,30,22,0.2)] dark:shadow-[0_28px_70px_-30px_rgba(0,0,0,0.8)]';

export const WEEKLY_ICON_BTN_CLASS =
  'inline-flex items-center justify-center w-9 h-9 rounded-xl bg-pine/10 dark:bg-white/[0.07] text-[#242B26] dark:text-[#F1EFE7] hover:bg-pine/18 dark:hover:bg-white/[0.15] active:scale-[0.94] transition-all duration-150 shrink-0 cursor-pointer disabled:opacity-45 disabled:pointer-events-none';

export function WeeklyAtmosphericBackdrop() {
  return (
    <>
      {/* Soft ambient lighting */}
      <div
        aria-hidden="true"
        style={{
          background:
            'radial-gradient(ellipse at center, rgba(116, 150, 42, 0.14) 0%, transparent 72%)',
        }}
        className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-[420px] h-[240px] rounded-full"
      />
      <div
        aria-hidden="true"
        style={{
          background:
            'radial-gradient(ellipse at center, rgba(44, 89, 55, 0.1) 0%, transparent 72%)',
        }}
        className="pointer-events-none absolute -bottom-24 left-1/2 -translate-x-1/2 w-[340px] h-[180px] rounded-full"
      />

      {/* Delicate corner botanical filigree */}
      <svg
        aria-hidden="true"
        viewBox="0 0 64 64"
        fill="none"
        className="pointer-events-none absolute top-4 left-4 sm:top-5 sm:left-5 w-11 h-11 text-pine/18 dark:text-white/15"
      >
        <path
          d="M6 44C7 24 19 11 42 7"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <path
          d="M14 27c-3.5-1.2-5.2-3.8-4.5-6.8 3 .3 5.5 2.2 6.1 5.2"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M26 14c-1.4-3.4-.3-6.4 2.3-8.1 2.5 1.8 3.4 4.9 2.2 7.8"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <svg
        aria-hidden="true"
        viewBox="0 0 64 64"
        fill="none"
        className="pointer-events-none absolute bottom-4 right-4 sm:bottom-5 sm:right-5 w-11 h-11 rotate-180 text-pine/18 dark:text-white/15"
      >
        <path
          d="M6 44C7 24 19 11 42 7"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <path
          d="M14 27c-3.5-1.2-5.2-3.8-4.5-6.8 3 .3 5.5 2.2 6.1 5.2"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M26 14c-1.4-3.4-.3-6.4 2.3-8.1 2.5 1.8 3.4 4.9 2.2 7.8"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </>
  );
}

export function EditorialDiamondDivider({ className = 'my-5' }: { className?: string }) {
  return (
    <div aria-hidden="true" className={`${className} flex items-center justify-center gap-3 w-36 mx-auto`}>
      <span className="h-px flex-1 bg-gradient-to-r from-transparent to-pine/30 dark:to-white/25" />
      <span className="w-1.5 h-1.5 rotate-45 bg-pine/45 dark:bg-white/45" />
      <span className="h-px flex-1 bg-gradient-to-l from-transparent to-pine/30 dark:to-white/25" />
    </div>
  );
}

interface CosmicHighlightButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode;
}

export function CosmicHighlightButton({
  children,
  className = '',
  type = 'button',
  ...rest
}: CosmicHighlightButtonProps) {
  return (
    <button
      type={type}
      {...rest}
      className={`group relative overflow-hidden inline-flex items-center justify-center gap-2.5 min-h-[44px] px-7 py-3 rounded-2xl bg-[linear-gradient(135deg,#090D1A_0%,#141B33_50%,#1E1635_100%)] border border-[#818CF8]/40 hover:border-[#C4B5FD]/75 text-[#F4F6FF] text-sm font-medium tracking-[0.03em] shadow-[0_14px_34px_-12px_rgba(10,14,32,0.85),0_0_24px_-8px_rgba(129,140,248,0.38),inset_0_1px_0_rgba(255,255,255,0.18)] hover:shadow-[0_18px_40px_-10px_rgba(10,14,32,0.92),0_0_32px_-4px_rgba(167,139,250,0.55),inset_0_1px_0_rgba(255,255,255,0.28)] hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.98] transition-all duration-250 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:pointer-events-none ${className}`}
    >
      {/* Nebula glow layers */}
      <span
        aria-hidden="true"
        style={{
          background: 'radial-gradient(circle, rgba(99, 102, 241, 0.34) 0%, transparent 72%)',
        }}
        className="pointer-events-none absolute -left-5 -top-5 w-24 h-24 rounded-full opacity-80 group-hover:opacity-100 transition-opacity duration-300"
      />
      <span
        aria-hidden="true"
        style={{
          background: 'radial-gradient(circle, rgba(168, 85, 247, 0.28) 0%, transparent 72%)',
        }}
        className="pointer-events-none absolute -right-5 -bottom-5 w-24 h-24 rounded-full opacity-80 group-hover:opacity-100 transition-opacity duration-300"
      />

      {/* Subtle starfield inside the button */}
      <svg
        aria-hidden="true"
        viewBox="0 0 160 52"
        fill="none"
        className="pointer-events-none absolute inset-0 w-full h-full opacity-75 group-hover:opacity-100 transition-opacity duration-300"
      >
        <circle cx="18" cy="12" r="0.8" fill="#E0E7FF" opacity="0.7" />
        <circle cx="34" cy="39" r="0.6" fill="#C4B5FD" opacity="0.6" />
        <circle cx="58" cy="9" r="0.7" fill="#FDE68A" opacity="0.75" />
        <circle cx="116" cy="11" r="0.8" fill="#E0E7FF" opacity="0.65" />
        <circle
          cx="141"
          cy="17"
          r="1"
          fill="#FDE68A"
          opacity="0.85"
          className="animate-pulse motion-reduce:animate-none"
        />
        <circle cx="132" cy="40" r="0.7" fill="#A5B4FC" opacity="0.75" />
        <circle cx="88" cy="43" r="0.6" fill="#E0E7FF" opacity="0.5" />
      </svg>

      {/* Starlight sweep on hover */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -translate-x-full group-hover:translate-x-full transition-transform duration-700 motion-reduce:transition-none ease-out bg-gradient-to-r from-transparent via-white/14 to-transparent"
      />

      <span className="relative z-10 inline-flex items-center gap-2 drop-shadow-[0_1px_8px_rgba(165,180,252,0.45)]">
        {children}
      </span>
    </button>
  );
}
