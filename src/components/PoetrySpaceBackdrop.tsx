import { AnimatePresence, m, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { parseHexRgb } from '../utils/imagePalette.ts';

interface PoetrySpaceBackdropProps {
  accentColor?: string;
  swipeKey?: string;
  swipeDirection?: number;
}

function getDeepNebulaTint(hex?: string): { primary: string; secondary: string } {
  const fallback = {
    primary: 'rgba(56, 189, 248, 0.14)',
    secondary: 'rgba(99, 102, 241, 0.16)',
  };
  if (!hex) return fallback;
  const rgb = parseHexRgb(hex);
  if (!rgb) return fallback;

  // Keep nebula dark, muted, and atmospheric so text always stays legible
  const r1 = Math.round(rgb.r * 0.65 + 24);
  const g1 = Math.round(rgb.g * 0.65 + 28);
  const b1 = Math.round(rgb.b * 0.75 + 48);

  const r2 = Math.round(rgb.r * 0.4 + 34);
  const g2 = Math.round(rgb.g * 0.45 + 32);
  const b2 = Math.round(rgb.b * 0.65 + 72);

  return {
    primary: `rgba(${Math.min(220, r1)}, ${Math.min(220, g1)}, ${Math.min(240, b1)}, 0.19)`,
    secondary: `rgba(${Math.min(200, r2)}, ${Math.min(200, g2)}, ${Math.min(245, b2)}, 0.17)`,
  };
}

export function PoetrySpaceBackdrop({
  accentColor,
  swipeKey,
  swipeDirection = 1,
}: PoetrySpaceBackdropProps) {
  const prefersReducedMotion = useReducedMotion();
  const [depthPhase, setDepthPhase] = useState(0);
  const [scrollDepth, setScrollDepth] = useState(0);
  const [cosmicParallaxX, setCosmicParallaxX] = useState(0);
  const prevSwipeKeyRef = useRef<string | undefined>(swipeKey);

  // Progressive immersion depth curve: deepens smoothly after entering focus mode
  useEffect(() => {
    const startTimer = window.setTimeout(() => setDepthPhase(1), 500);
    const deepTimer = window.setTimeout(() => setDepthPhase(2), 2800);
    const abyssTimer = window.setTimeout(() => setDepthPhase(3), 7500);
    return () => {
      window.clearTimeout(startTimer);
      window.clearTimeout(deepTimer);
      window.clearTimeout(abyssTimer);
    };
  }, []);

  // Scroll-reactive depth deepening as the reader moves down long poems (rAF-throttled & quantized)
  useEffect(() => {
    let rafId: number | null = null;
    const measureScrollDepth = () => {
      rafId = null;
      const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const ratio = Math.min(1, Math.max(0, window.scrollY / Math.min(maxScroll, 900)));
      setScrollDepth((prev) => {
        if (
          (ratio === 0 && prev !== 0) ||
          (ratio === 1 && prev !== 1) ||
          Math.abs(ratio - prev) >= 0.025
        ) {
          return ratio;
        }
        return prev;
      });
    };
    const scheduleScrollMeasure = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(measureScrollDepth);
    };
    measureScrollDepth();
    window.addEventListener('scroll', scheduleScrollMeasure, { passive: true });
    return () => {
      window.removeEventListener('scroll', scheduleScrollMeasure);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, []);

  // Gentle spatial parallax drift in response to poem switching
  useEffect(() => {
    if (!swipeKey || swipeKey === prevSwipeKeyRef.current) {
      prevSwipeKeyRef.current = swipeKey;
      return;
    }
    prevSwipeKeyRef.current = swipeKey;
    if (prefersReducedMotion) return;
    const impulse = swipeDirection >= 0 ? -18 : 18;
    setCosmicParallaxX((prev) => Math.max(-28, Math.min(28, Math.round(prev * 0.35 + impulse))));
  }, [swipeKey, swipeDirection, prefersReducedMotion]);

  const nebula = getDeepNebulaTint(accentColor);
  const nebulaKey = accentColor || 'default-nebula';
  const baseBgColor =
    depthPhase === 0
      ? '#14171F'
      : depthPhase === 1
        ? '#090C15'
        : depthPhase === 2
          ? '#04060C'
          : '#020307';

  // Deepen vignette subtly with both time and scroll depth
  const vignetteStrength = Math.min(
    0.94,
    (depthPhase >= 2 ? 0.86 : depthPhase === 1 ? 0.68 : 0.42) + scrollDepth * 0.1
  );
  const nebulaTargetOpacity = depthPhase === 0 ? 0.28 : Math.max(0.45, 0.95 - scrollDepth * 0.25);

  return (
    <m.div
      aria-hidden="true"
      initial={{ opacity: 0 }}
      animate={{
        opacity: 1,
        transition: { duration: prefersReducedMotion ? 0.35 : 2.3, ease: [0.22, 1, 0.36, 1] },
      }}
      exit={{
        opacity: 0,
        transition: { duration: prefersReducedMotion ? 0.25 : 0.9, ease: [0.4, 0, 0.2, 1] },
      }}
      className="fixed inset-0 z-[1] pointer-events-none overflow-hidden transition-colors duration-[3800ms] ease-out"
      style={{ backgroundColor: baseBgColor }}
    >
      {/* Spatial parallax container responding gently to poem switches */}
      <div
        className="absolute inset-0 transition-transform duration-[2200ms] ease-[cubic-bezier(0.16,1,0.3,1)] will-change-transform"
        style={{
          transform: prefersReducedMotion
            ? undefined
            : `translate3d(${cosmicParallaxX}px, 0, 0)`,
        }}
      >
        {/* Crossfaded cosmic nebula clouds tinted by the active poem's mood */}
        <AnimatePresence initial={false} mode="sync">
          <m.div
            key={nebulaKey}
            initial={{ opacity: 0 }}
            animate={{
              opacity: nebulaTargetOpacity,
              transition: {
                duration: prefersReducedMotion ? 0.3 : 2.2,
                ease: [0.22, 1, 0.36, 1],
              },
            }}
            exit={{
              opacity: 0,
              transition: {
                duration: prefersReducedMotion ? 0.25 : 1.9,
                ease: [0.4, 0, 0.2, 1],
              },
            }}
            className="absolute inset-0 will-change-[opacity]"
          >
            <div
              className="poetry-nebula-primary absolute -inset-[22%]"
              style={{
                backgroundImage: `radial-gradient(46% 42% at 32% 36%, ${nebula.primary} 0%, transparent 72%), radial-gradient(42% 40% at 72% 66%, ${nebula.secondary} 0%, transparent 74%)`,
              }}
            />
          </m.div>
        </AnimatePresence>
      </div>

      {/* Secondary deeper abyssal core */}
      <div
        className="poetry-nebula-secondary absolute -inset-[18%] transition-opacity duration-[3800ms] ease-out"
        style={{
          opacity: depthPhase >= 2 ? 0.9 : 0.38,
          backgroundImage:
            'radial-gradient(55% 48% at 50% 48%, rgba(15, 23, 42, 0.34) 0%, rgba(2, 4, 10, 0.74) 68%, rgba(1, 2, 5, 0.97) 100%)',
        }}
      />

      {/* Progressive outer vignette pulling attention inward into the poem */}
      <div
        className="absolute inset-0 transition-opacity duration-[3400ms] ease-out"
        style={{
          opacity: vignetteStrength,
          background:
            'radial-gradient(74% 68% at 50% 48%, transparent 26%, rgba(2, 3, 7, 0.58) 70%, rgba(1, 1, 4, 0.96) 100%)',
        }}
      />
    </m.div>
  );
}
