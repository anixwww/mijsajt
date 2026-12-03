/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AnimatePresence, LayoutGroup, m } from 'motion/react';
import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import { usePageVisibility, usePrefersReducedMotion } from '../hooks/useViewportActivity.ts';
import { useUiStore } from '../store/useUiStore.ts';
import type { SectionId } from '../types.ts';
import {
  FESTIVE_BRIGHTNESS_OPTIONS,
  FESTIVE_SPEED_OPTIONS,
  resolveFestivePaletteTheme,
  useFestiveLightsSettings,
  type FestiveLightsMode,
  type FestiveLightsSettings,
} from '../utils/festiveLights.ts';
import { isHexColorDark } from '../utils/imagePalette.ts';
import type { NewSectionCounts, TrackedNewSection } from '../utils/newItemsTracker.ts';
import { useTouchFeedback } from '../utils/useTouchFeedback.ts';

function hexToRgba(hex: string, alpha: number): string | undefined {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(clean)) return undefined;
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

interface FairyBulbSpec {
  id: string;
  leftPct: number;
  topPx: number;
  sizePx: number;
  haloPx: number;
  dur: string;
  delay: string;
  sparkleDur: string;
  sparkleDelay: string;
  minOpacity: number;
  maxOpacity: number;
}

// Coordinates aligned directly along the 5 downward quadratic wire arcs (viewBox 0 0 1000 28)
const GARLAND_BULBS: FairyBulbSpec[] = [
  { id: 'b1', leftPct: 3.8, topPx: 7.7, sizePx: 2.5, haloPx: 14, dur: '4.6s', delay: '0.1s', sparkleDur: '2.7s', sparkleDelay: '0.2s', minOpacity: 0.36, maxOpacity: 0.9 },
  { id: 'b2', leftPct: 9.6, topPx: 9.4, sizePx: 3, haloPx: 16, dur: '5.4s', delay: '1.3s', sparkleDur: '3.4s', sparkleDelay: '1.1s', minOpacity: 0.32, maxOpacity: 0.88 },
  { id: 'b3', leftPct: 15.6, topPx: 7.6, sizePx: 2.5, haloPx: 13, dur: '4.2s', delay: '2.4s', sparkleDur: '2.9s', sparkleDelay: '1.8s', minOpacity: 0.38, maxOpacity: 0.9 },
  { id: 'b4', leftPct: 21.4, topPx: 4.5, sizePx: 3, haloPx: 16, dur: '5.8s', delay: '0.7s', sparkleDur: '3.7s', sparkleDelay: '0.5s', minOpacity: 0.34, maxOpacity: 0.88 },
  { id: 'b5', leftPct: 27.6, topPx: 8.5, sizePx: 2.5, haloPx: 14, dur: '6.1s', delay: '1.9s', sparkleDur: '3.1s', sparkleDelay: '2.2s', minOpacity: 0.3, maxOpacity: 0.82 },
  { id: 'b6', leftPct: 33.8, topPx: 8.5, sizePx: 3, haloPx: 16, dur: '4.9s', delay: '0.4s', sparkleDur: '2.8s', sparkleDelay: '0.9s', minOpacity: 0.36, maxOpacity: 0.9 },
  { id: 'b7', leftPct: 39.8, topPx: 4.5, sizePx: 2.5, haloPx: 14, dur: '6.4s', delay: '2.9s', sparkleDur: '3.9s', sparkleDelay: '1.6s', minOpacity: 0.28, maxOpacity: 0.8 },
  { id: 'b8', leftPct: 46, topPx: 8.5, sizePx: 3, haloPx: 17, dur: '5.1s', delay: '1.1s', sparkleDur: '3.2s', sparkleDelay: '0.4s', minOpacity: 0.36, maxOpacity: 0.92 },
  { id: 'b9', leftPct: 52.2, topPx: 8.5, sizePx: 2.5, haloPx: 14, dur: '4.5s', delay: '2.2s', sparkleDur: '2.6s', sparkleDelay: '1.4s', minOpacity: 0.34, maxOpacity: 0.88 },
  { id: 'b10', leftPct: 58.2, topPx: 4.5, sizePx: 3, haloPx: 16, dur: '5.7s', delay: '0.6s', sparkleDur: '3.5s', sparkleDelay: '2.5s', minOpacity: 0.34, maxOpacity: 0.88 },
  { id: 'b11', leftPct: 64.4, topPx: 9.1, sizePx: 2.5, haloPx: 14, dur: '4.8s', delay: '3.1s', sparkleDur: '3.0s', sparkleDelay: '0.7s', minOpacity: 0.36, maxOpacity: 0.88 },
  { id: 'b12', leftPct: 70.4, topPx: 8.9, sizePx: 2.5, haloPx: 14, dur: '6.0s', delay: '1.5s', sparkleDur: '3.6s', sparkleDelay: '1.9s', minOpacity: 0.3, maxOpacity: 0.82 },
  { id: 'b13', leftPct: 76.4, topPx: 5, sizePx: 3, haloPx: 17, dur: '5.2s', delay: '0.2s', sparkleDur: '2.9s', sparkleDelay: '0.3s', minOpacity: 0.36, maxOpacity: 0.92 },
  { id: 'b14', leftPct: 82.6, topPx: 8.6, sizePx: 2.5, haloPx: 14, dur: '6.3s', delay: '2.6s', sparkleDur: '3.8s', sparkleDelay: '1.3s', minOpacity: 0.28, maxOpacity: 0.8 },
  { id: 'b15', leftPct: 88.6, topPx: 9.5, sizePx: 3, haloPx: 16, dur: '4.7s', delay: '1.0s', sparkleDur: '3.1s', sparkleDelay: '2.1s', minOpacity: 0.36, maxOpacity: 0.9 },
  { id: 'b16', leftPct: 94.8, topPx: 7.4, sizePx: 2.5, haloPx: 14, dur: '5.5s', delay: '2.0s', sparkleDur: '2.8s', sparkleDelay: '0.8s', minOpacity: 0.34, maxOpacity: 0.88 },
];

function getBulbModeClassName(mode: FestiveLightsMode, paused: boolean): string {
  if (paused || mode === 'steady') return 'festive-bulb-steady';
  switch (mode) {
    case 'wave':
      return 'festive-bulb-wave';
    case 'alternating':
      return 'festive-bulb-alternating';
    case 'sparkle':
      return 'festive-bulb-sparkle';
    case 'pulse':
      return 'festive-bulb-pulse';
    case 'twinkle':
    default:
      return 'festive-bulb-twinkle';
  }
}

function FestiveBottomIllumination({
  paused,
  settings,
}: {
  paused: boolean;
  settings: FestiveLightsSettings;
}) {
  const theme = resolveFestivePaletteTheme(settings.palette, settings.customColor);
  const speedSpec =
    FESTIVE_SPEED_OPTIONS.find((item) => item.id === settings.speed) ??
    FESTIVE_SPEED_OPTIONS[1];
  const brightnessSpec =
    FESTIVE_BRIGHTNESS_OPTIONS.find((item) => item.id === settings.brightness) ??
    FESTIVE_BRIGHTNESS_OPTIONS[1];

  const modeClass = getBulbModeClassName(settings.mode, paused);
  const washOpacity = Math.min(1, 0.8 * brightnessSpec.opacityScale);

  return (
    <m.div
      aria-hidden="true"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.35, ease: 'easeOut' }}
      className="pointer-events-none absolute inset-0 rounded-t-[20px] overflow-hidden"
    >
      {/* Whisper-soft hairline glow along the upper rim */}
      <div
        className="absolute inset-x-4 top-0 h-px transition-all duration-300"
        style={{
          background: theme.rimGradient,
          opacity: brightnessSpec.opacityScale,
        }}
      />

      {/* Soft ambient candlelight wash hugging the top inside of the dark bar */}
      <div
        className="absolute inset-x-0 top-0 h-8 transition-all duration-300"
        style={{
          background: theme.washGradient,
          opacity: washOpacity,
        }}
      />

      {/* Fine garland thread */}
      <svg
        viewBox="0 0 1000 28"
        preserveAspectRatio="none"
        className="absolute inset-x-0 top-0 w-full h-[28px]"
      >
        <path
          d="M -10,3 Q 102,15 214,4.5 Q 306,13.5 398,4.5 Q 490,13.5 582,4.5 Q 673,14 764,5 Q 887,15 1010,3"
          fill="none"
          stroke={theme.threadStroke}
          strokeWidth="0.8"
        />
      </svg>

      {/* Circular micro-bulbs with soft halos */}
      {GARLAND_BULBS.map((b, index) => {
        const bulbColors = theme.getBulbColors(index);
        const haloPx = Math.round(b.haloPx * brightnessSpec.haloScale);
        const minOp = Math.max(0.14, Math.min(0.85, b.minOpacity * brightnessSpec.opacityScale));
        const maxOp = Math.min(1, b.maxOpacity * brightnessSpec.opacityScale);
        const midOp = (minOp + maxOp) * 0.52;

        const style = {
          left: `${b.leftPct}%`,
          top: `${b.topPx}px`,
          width: `${haloPx}px`,
          height: `${haloPx}px`,
          '--lights-speed': speedSpec.multiplier,
          '--twinkle-dur': b.dur,
          '--twinkle-delay': b.delay,
          '--sparkle-dur': b.sparkleDur,
          '--sparkle-delay': b.sparkleDelay,
          '--bulb-index': index,
          '--alt-phase': index % 2,
          '--bulb-min': minOp,
          '--bulb-max': maxOp,
          '--bulb-mid': midOp,
        } as CSSProperties;

        return (
          <span
            key={b.id}
            style={{
              ...style,
              ...(paused || settings.mode === 'steady' ? { animation: 'none' } : {}),
            }}
            className={`${modeClass} absolute -translate-x-1/2 -translate-y-1/2 flex items-center justify-center`}
          >
            <span
              className="absolute inset-0 rounded-full transition-colors duration-300"
              style={{
                background: `radial-gradient(circle, ${bulbColors.glow} 0%, transparent 70%)`,
              }}
            />
            <span
              className="relative rounded-full transition-colors duration-300"
              style={{
                width: `${b.sizePx}px`,
                height: `${b.sizePx}px`,
                backgroundColor: bulbColors.core,
                boxShadow: `0 0 ${settings.brightness === 'bright' ? 8 : 6}px 1px ${bulbColors.glow}`,
              }}
            />
          </span>
        );
      })}
    </m.div>
  );
}

function CozyHomeIcon({
  isActive,
  isPageVisible,
  prefersReducedMotion,
}: {
  isActive: boolean;
  isPageVisible: boolean;
  prefersReducedMotion: boolean;
}) {
  const showSmoke = isActive && isPageVisible && !prefersReducedMotion;
  const prevActiveRef = useRef(isActive);
  const [igniting, setIgniting] = useState(false);

  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = isActive;
    if (!wasActive && isActive && !prefersReducedMotion) {
      setIgniting(true);
      const timer = window.setTimeout(() => setIgniting(false), 620);
      return () => window.clearTimeout(timer);
    }
    if (!isActive) {
      setIgniting(false);
    }
  }, [isActive, prefersReducedMotion]);

  const litTargetOpacity = isActive ? (igniting ? [0.1, 0.92, 0.45, 1] : 1) : 0;
  const glowTargetOpacity = isActive ? (igniting ? [0.05, 0.9, 0.4, 0.85] : 0.85) : 0;
  const glowTargetScale = isActive ? (igniting ? [0.65, 1.15, 0.9, 1] : 1) : 0.65;

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="relative z-10 w-[19px] h-[19px] overflow-visible transition-transform duration-300 group-hover:scale-110"
    >
      <defs>
        <radialGradient id="bottomNavWindowGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FDE047" stopOpacity="0.95" />
          <stop offset="50%" stopColor="#F59E0B" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="bottomNavWindowPane" x1="12.6" y1="12.6" x2="17" y2="17" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FEF9C3" />
          <stop offset="55%" stopColor="#FDE047" />
          <stop offset="100%" stopColor="#F59E0B" />
        </linearGradient>
      </defs>

      {/* Subtle warm window ambient glow when active */}
      <m.circle
        cx="14.8"
        cy="14.8"
        r="5.6"
        fill="url(#bottomNavWindowGlow)"
        stroke="none"
        initial={false}
        animate={{
          opacity: glowTargetOpacity,
          scale: glowTargetScale,
        }}
        transition={{
          duration: prefersReducedMotion ? 0.15 : isActive ? (igniting ? 0.56 : 0.35) : 0.42,
          times: igniting ? [0, 0.28, 0.52, 1] : undefined,
          ease: 'easeOut',
        }}
        style={{ transformOrigin: '14.8px 14.8px' }}
      />

      {/* Chimney */}
      <path d="M16 6.8V4.5h2.1v4.1" />

      {/* Chimney Smoke Puffs */}
      {showSmoke && (
        <>
          <circle cx="17" cy="3.2" r="1.1" fill="#D4D4D8" stroke="none" opacity="0.65" className="chimney-smoke-puff-1" />
          <circle cx="17" cy="2.2" r="1.4" fill="#A1A1AA" stroke="none" opacity="0.45" className="chimney-smoke-puff-2" />
        </>
      )}

      {/* House walls */}
      <path d="M5 10.2v9.3a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9.3" />

      {/* Overhanging pitched roof */}
      <path d="M2.5 11.6 12 3.6l9.5 8" strokeWidth={1.9} />

      {/* Ground / foundation sill */}
      <path d="M3.8 20.5h16.4" strokeOpacity={0.75} />

      {/* Front door & handle */}
      <rect x="7" y="14.2" width="3.8" height="6.3" rx="0.6" fill="none" />
      <circle
        cx="9.8"
        cy="17.4"
        r="0.45"
        fill="currentColor"
        fillOpacity={0.6}
        stroke="none"
      />

      {/* Unlit night window glass base */}
      <rect
        x="12.6"
        y="12.6"
        width="4.4"
        height="4.4"
        rx="0.65"
        fill="currentColor"
        fillOpacity={0.08}
        stroke="none"
      />

      {/* Warm lit window glass animating on/off based on active tab */}
      <m.rect
        x="12.6"
        y="12.6"
        width="4.4"
        height="4.4"
        rx="0.65"
        fill="url(#bottomNavWindowPane)"
        stroke="none"
        initial={false}
        animate={{ opacity: litTargetOpacity }}
        transition={{
          duration: prefersReducedMotion ? 0.15 : isActive ? (igniting ? 0.56 : 0.35) : 0.45,
          times: igniting ? [0, 0.28, 0.52, 1] : undefined,
          ease: isActive ? 'easeOut' : 'easeInOut',
        }}
      />

      {/* Window frame & mullions */}
      <rect
        x="12.6"
        y="12.6"
        width="4.4"
        height="4.4"
        rx="0.65"
        fill="none"
        stroke={isActive ? '#FEF08A' : 'currentColor'}
        strokeWidth={1.1}
        className="transition-colors duration-300"
      />
      <path
        d="M14.8 12.6v4.4M12.6 14.8h4.4"
        strokeWidth={1.1}
        stroke={isActive ? '#92400E' : 'currentColor'}
        strokeOpacity={isActive ? 0.8 : 0.45}
        className="transition-colors duration-300"
      />
      {/* Window sill */}
      <path
        d="M12.1 17.2h5.4"
        strokeWidth={1.3}
        stroke={isActive ? '#F59E0B' : 'currentColor'}
        strokeOpacity={isActive ? 1 : 0.65}
        className="transition-colors duration-300"
      />
    </svg>
  );
}

interface SiteBottomNavProps {
  activeSection: SectionId;
  onNavigate: (section: SectionId) => void;
  onPrefetchSection?: (section: SectionId) => void;
  cartCount: number;
  unlockedCount: number;
  unseenStoreCount?: number;
  newCounts?: NewSectionCounts;
  onOpenDrawer: (tab?: 'cart' | 'library') => void;
}

interface NavTabItem {
  id: SectionId;
  label: string;
  touchId: string;
  isHome?: boolean;
}

const NAV_TABS: NavTabItem[] = [
  { id: 'home', label: 'Головна', touchId: 'nav-home', isHome: true },
  { id: 'poetry', label: 'Вірші', touchId: 'nav-poetry' },
  { id: 'prose', label: 'Проза', touchId: 'nav-prose' },
  { id: 'blog', label: 'БДК', touchId: 'nav-blog' },
  { id: 'store', label: 'Крамниця', touchId: 'nav-store' },
];

export const SiteBottomNav = memo(function SiteBottomNav({
  activeSection,
  onNavigate,
  onPrefetchSection,
  cartCount,
  unlockedCount,
  unseenStoreCount = 0,
  newCounts,
  onOpenDrawer,
}: SiteBottomNavProps) {
  const { getTouchProps, isTouchActive } = useTouchFeedback();
  const isPageVisible = usePageVisibility();
  const prefersReducedMotion = usePrefersReducedMotion();
  const pauseAnimations = !isPageVisible || prefersReducedMotion;
  const prevUnseenStoreRef = useRef(unseenStoreCount);
  const [cartBumpKey, setCartBumpKey] = useState(0);

  useEffect(() => {
    if (unseenStoreCount > prevUnseenStoreRef.current && activeSection !== 'store') {
      setCartBumpKey((prev) => prev + 1);
    }
    prevUnseenStoreRef.current = unseenStoreCount;
  }, [activeSection, unseenStoreCount]);

  const [festiveLights] = useFestiveLightsSettings();
  const poetryBackdropStyle = useUiStore((s) => s.poetryBackdropStyle);
  const customPoetryBgColor =
    activeSection === 'poetry' ? poetryBackdropStyle?.backgroundColor : undefined;
  const hasCustomPoetryBackdrop = Boolean(customPoetryBgColor);
  const isLightSurface = hasCustomPoetryBackdrop && !isHexColorDark(customPoetryBgColor);
  const dynamicNavBg = customPoetryBgColor
    ? (hexToRgba(customPoetryBgColor, isLightSurface ? 0.78 : 0.72) ?? customPoetryBgColor)
    : undefined;

  const handleTabClick = (id: SectionId) => {
    if (id === 'store' && activeSection === 'store') {
      onOpenDrawer(cartCount > 0 ? 'cart' : unlockedCount > 0 ? 'library' : 'cart');
      return;
    }
    onNavigate(id);
  };

  return (
    <nav
      aria-label="Нижня панель навігації"
      style={dynamicNavBg ? { backgroundColor: dynamicNavBg } : undefined}
      className={`fixed bottom-0 left-0 right-0 z-40 rounded-t-[20px] backdrop-blur-xl border-t transition-[background-color,border-color,color,box-shadow] duration-700 ease-out py-2 px-3 sm:px-6 pb-[max(0.5rem,env(safe-area-inset-bottom))] ${
        hasCustomPoetryBackdrop
          ? isLightSurface
            ? 'border-black/[0.08] shadow-[0_-10px_28px_-18px_rgba(0,0,0,0.16)]'
            : 'border-white/[0.08] shadow-[0_-10px_28px_-18px_rgba(0,0,0,0.45)]'
          : 'bg-[#232323]/60 border-white/[0.08] shadow-[0_-10px_28px_-18px_rgba(0,0,0,0.42)]'
      }`}
    >
      <LayoutGroup id="site-bottom-nav">
        <div
          role="tablist"
          className="relative z-10 max-w-xl mx-auto flex items-stretch gap-1"
        >
          {NAV_TABS.map((tab) => {
            const isActive = activeSection === tab.id;
            const touchProps = getTouchProps(tab.touchId);

            if (tab.isHome) {
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-label="Головна"
                  title="Головна"
                  {...touchProps}
                  data-touch-active={isTouchActive(tab.touchId) ? 'true' : undefined}
                  onPointerDown={(e) => {
                    touchProps.onPointerDown(e);
                    onPrefetchSection?.(tab.id);
                  }}
                  onTouchStart={(e) => {
                    touchProps.onTouchStart(e);
                    onPrefetchSection?.(tab.id);
                  }}
                  onMouseEnter={() => onPrefetchSection?.(tab.id)}
                  onFocus={() => onPrefetchSection?.(tab.id)}
                  onClick={() => handleTabClick(tab.id)}
                  className={`group relative touch-surface inline-flex items-center justify-center w-[38px] sm:w-[42px] h-[38px] sm:h-[40px] rounded-lg transition-colors duration-200 shrink-0 cursor-pointer active:scale-[0.94] ${
                    isLightSurface
                      ? isActive
                        ? 'text-ink/75'
                        : 'text-ink/65 hover:text-ink hover:bg-black/[0.05]'
                      : isActive
                        ? 'text-[#A1A1AA]'
                        : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.05]'
                  }`}
                >
                  <CozyHomeIcon
                    isActive={isActive}
                    isPageVisible={isPageVisible}
                    prefersReducedMotion={prefersReducedMotion}
                  />
                </button>
              );
            }

            const tabNewCount =
              !isActive &&
              (tab.id === 'poetry' || tab.id === 'prose' || tab.id === 'blog' || tab.id === 'store')
                ? (newCounts?.[tab.id as TrackedNewSection] ?? 0)
                : 0;
            const storeActivityCount = tab.id === 'store' && !isActive ? unseenStoreCount : 0;
            const indicatorCount = tabNewCount + storeActivityCount;

            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-label={
                  indicatorCount > 0 ? `${tab.label} — нових: ${indicatorCount}` : tab.label
                }
                title={indicatorCount > 0 ? `${tab.label} (нових: ${indicatorCount})` : tab.label}
                {...touchProps}
                data-touch-active={isTouchActive(tab.touchId) ? 'true' : undefined}
                onPointerDown={(e) => {
                  touchProps.onPointerDown(e);
                  onPrefetchSection?.(tab.id);
                }}
                onTouchStart={(e) => {
                  touchProps.onTouchStart(e);
                  onPrefetchSection?.(tab.id);
                }}
                onMouseEnter={() => onPrefetchSection?.(tab.id)}
                onFocus={() => onPrefetchSection?.(tab.id)}
                onClick={() => handleTabClick(tab.id)}
                className={`relative min-h-[42px] sm:min-h-[44px] py-2 rounded-lg text-xs sm:text-sm transition-colors duration-150 flex items-center justify-center cursor-pointer whitespace-nowrap flex-1 min-w-0 px-2.5 ${
                  isLightSurface
                    ? isActive
                      ? 'font-semibold text-ink'
                      : 'font-medium text-ink/65 hover:text-ink hover:bg-black/[0.05]'
                    : isActive
                      ? 'font-semibold text-white'
                      : 'font-medium text-[#A1A1AA] hover:text-white hover:bg-white/[0.05]'
                }`}
              >
                {isActive && (
                  <m.span
                    layoutId="bottom-nav-active-pill"
                    transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                    className={`absolute inset-0 rounded-lg shadow-inner ${
                      isLightSurface
                        ? 'bg-[linear-gradient(135deg,rgba(20,20,19,0.1)_0%,rgba(20,20,19,0.05)_100%)]'
                        : 'bg-[linear-gradient(135deg,rgba(255,255,255,0.14)_0%,rgba(255,255,255,0.07)_100%)]'
                    }`}
                    aria-hidden="true"
                  />
                )}

                <span className="relative z-10 inline-flex items-center justify-center gap-1.5">
                  <span className="tracking-[-0.01em]">{tab.label}</span>
                </span>

                <AnimatePresence>
                  {indicatorCount > 0 && (
                    <m.span
                      key={`nav-indicator-${tab.id}-${tab.id === 'store' ? cartBumpKey : 0}`}
                      initial={{ scale: 0.5, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0.5, opacity: 0 }}
                      transition={{ duration: 0.16, ease: 'easeOut' }}
                      aria-label={`Нових у розділі «${tab.label}»: ${indicatorCount}`}
                      className={`pointer-events-none absolute top-1.5 right-1.5 z-20 inline-flex items-center justify-center ${
                        tab.id === 'store' && cartBumpKey > 0 ? 'counter-pop-bump' : ''
                      }`}
                    >
                      {tab.id === 'store' && cartBumpKey > 0 && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 flex items-center justify-center"
                        >
                          <span className="heart-bloom-ring absolute w-4 h-4 rounded-full border border-red-400/80" />
                          {([0, 60, 120, 180, 240, 300] as const).map((angle) => (
                            <span
                              key={angle}
                              style={{ '--petal-angle': `${angle}deg` } as CSSProperties}
                              className="heart-bloom-petal absolute w-1 h-1 rounded-full bg-red-400"
                            />
                          ))}
                        </span>
                      )}
                      <span
                        aria-hidden="true"
                        className={`relative z-10 w-2 h-2 rounded-full bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.65)] ring-1 ${
                          isLightSurface ? 'ring-white/80' : 'ring-night/70'
                        }`}
                      />
                    </m.span>
                  )}
                </AnimatePresence>
              </button>
            );
          })}
        </div>
      </LayoutGroup>

      <AnimatePresence>
        {festiveLights.enabled && (
          <div className="absolute inset-0 z-35 pointer-events-none overflow-hidden rounded-t-[20px]">
            <FestiveBottomIllumination
              key="festive-lights"
              paused={pauseAnimations}
              settings={festiveLights}
            />
          </div>
        )}
      </AnimatePresence>
    </nav>
  );
});
