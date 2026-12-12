import { useEffect, useRef } from 'react';
import { usePageVisibility, usePrefersReducedMotion } from '../hooks/useViewportActivity.ts';

type CurtainPalette = 'classic' | 'high-oxygen' | 'emerald-cyan';

interface AuroraCurtainSpec {
  palette: CurtainPalette;
  baseY: number;
  heightFactor: number;
  opacity: number;
  amp1: number;
  k1: number;
  w1: number;
  p1: number;
  amp2: number;
  k2: number;
  w2: number;
  p2: number;
  amp3: number;
  k3: number;
  w3: number;
  p3: number;
  rayFreq1: number;
  raySpeed1: number;
  rayFreq2: number;
  raySpeed2: number;
  breathPhase: number;
}

const AURORA_CURTAINS: readonly AuroraCurtainSpec[] = [
  // High-altitude diffuse oxygen curtain (dominant 630.0 nm crimson/magenta upper glow + soft 557.7 nm teal-green)
  {
    palette: 'high-oxygen',
    baseY: 0.61,
    heightFactor: 0.62,
    opacity: 0.145,
    amp1: 0.085,
    k1: 4.1,
    w1: 0.11,
    p1: 0.4,
    amp2: 0.042,
    k2: 7.4,
    w2: -0.075,
    p2: 1.9,
    amp3: 0.02,
    k3: 11.8,
    w3: 0.14,
    p3: 0.8,
    rayFreq1: 19,
    raySpeed1: 0.22,
    rayFreq2: 31,
    raySpeed2: -0.17,
    breathPhase: 0.3,
  },
  // Primary active magnetospheric arc (427.8 nm N2+ lower violet-blue fringe -> 557.7 nm emerald green -> 630.0 nm ruby crown)
  {
    palette: 'classic',
    baseY: 0.68,
    heightFactor: 0.54,
    opacity: 0.175,
    amp1: 0.075,
    k1: 4.8,
    w1: 0.16,
    p1: 2.1,
    amp2: 0.048,
    k2: 8.6,
    w2: 0.11,
    p2: 0.6,
    amp3: 0.022,
    k3: 14.2,
    w3: -0.19,
    p3: 3.1,
    rayFreq1: 24,
    raySpeed1: -0.28,
    rayFreq2: 37,
    raySpeed2: 0.21,
    breathPhase: 2.1,
  },
  // Foreground shimmering emerald-cyan ribbon (counter-propagating Alfvén wave drift for subtle parallax)
  {
    palette: 'emerald-cyan',
    baseY: 0.56,
    heightFactor: 0.46,
    opacity: 0.14,
    amp1: 0.068,
    k1: 5.4,
    w1: -0.145,
    p1: 4.2,
    amp2: 0.036,
    k2: 9.8,
    w2: 0.135,
    p2: 2.7,
    amp3: 0.018,
    k3: 15.6,
    w3: 0.18,
    p3: 1.4,
    rayFreq1: 27,
    raySpeed1: 0.31,
    rayFreq2: 43,
    raySpeed2: -0.24,
    breathPhase: 4.4,
  },
];

const SLICE_COUNT = 72;
const FRAME_INTERVAL_MS = 34; // ~29 fps cap — smooth organic drift with minimal GPU/CPU load
const MAX_CANVAS_WIDTH = 256;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Pre-renders a physically stratified 2D auroral emission curtain slice:
 * - Horizontal profile: smooth raised-sine bell so neighboring slices blend seamlessly.
 * - Vertical profile (altitude 95 km -> 300 km):
 *   - ~95–108 km: N2+ First Negative (427.8 nm) violet-blue lower fringe
 *   - ~110–160 km: O(1S) (557.7 nm) luminous emerald green peak
 *   - ~180–300+ km: O(1D) (630.0 nm) diffuse crimson/ruby & deep magenta upper crown
 */
function createCurtainSprite(palette: CurtainPalette): HTMLCanvasElement {
  const w = 24;
  const h = 160;
  const sprite = document.createElement('canvas');
  sprite.width = w;
  sprite.height = h;
  const sCtx = sprite.getContext('2d');
  if (!sCtx) return sprite;

  const img = sCtx.createImageData(w, h);
  const data = img.data;

  const horizGain = new Float32Array(w);
  for (let x = 0; x < w; x += 1) {
    const u = (x + 0.5) / w;
    horizGain[x] = Math.pow(Math.sin(Math.PI * u), 1.65);
  }

  for (let y = 0; y < h; y += 1) {
    // vAlt = 0 at lower E-region border (bottom), 1 at upper thermosphere crown (top)
    const vAlt = 1 - (y + 0.5) / h;

    // Lower atmospheric absorption/ionization cutoff
    const lowerCut = smoothstep(0.0, 0.085, vAlt);
    // Gentle upper exosphere fade
    const upperCut = 1 - smoothstep(0.68, 1.0, vAlt);

    // Physical emission bands along geomagnetic field line
    const n2LowerBand = Math.exp(-Math.pow((vAlt - 0.095) / 0.06, 2)) * (palette === 'classic' ? 0.52 : 0.34);
    const o1sGreenPeak = Math.exp(-Math.pow((vAlt - (vAlt < 0.24 ? 0.22 : 0.22)) / (vAlt < 0.24 ? 0.11 : 0.26), 2));
    const o1dRedUpper = Math.exp(-Math.pow((vAlt - 0.58) / 0.25, 2)) * smoothstep(0.24, 0.44, vAlt);

    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;

    if (palette === 'classic') {
      r = 108 * n2LowerBand + 34 * o1sGreenPeak + 218 * o1dRedUpper * 0.72;
      g = 96 * n2LowerBand + 244 * o1sGreenPeak + 52 * o1dRedUpper * 0.45;
      b = 248 * n2LowerBand + 148 * o1sGreenPeak + 132 * o1dRedUpper * 0.75;
      a = Math.min(1, n2LowerBand * 0.72 + o1sGreenPeak * 0.96 + o1dRedUpper * 0.56);
    } else if (palette === 'high-oxygen') {
      r = 95 * n2LowerBand + 38 * o1sGreenPeak * 0.65 + 224 * o1dRedUpper * 0.95;
      g = 112 * n2LowerBand + 216 * o1sGreenPeak * 0.65 + 58 * o1dRedUpper * 0.42;
      b = 238 * n2LowerBand + 178 * o1sGreenPeak * 0.65 + 148 * o1dRedUpper * 0.82;
      a = Math.min(1, n2LowerBand * 0.48 + o1sGreenPeak * 0.62 + o1dRedUpper * 0.88);
    } else {
      // emerald-cyan foreground ribbon
      r = 86 * n2LowerBand + 40 * o1sGreenPeak + 188 * o1dRedUpper * 0.65;
      g = 152 * n2LowerBand + 246 * o1sGreenPeak + 68 * o1dRedUpper * 0.42;
      b = 246 * n2LowerBand + 196 * o1sGreenPeak + 168 * o1dRedUpper * 0.72;
      a = Math.min(1, n2LowerBand * 0.58 + o1sGreenPeak * 0.9 + o1dRedUpper * 0.48);
    }

    const rowAlpha = a * lowerCut * upperCut;
    const clampedR = Math.min(255, Math.round(r));
    const clampedG = Math.min(255, Math.round(g));
    const clampedB = Math.min(255, Math.round(b));

    for (let x = 0; x < w; x += 1) {
      const idx = (y * w + x) * 4;
      data[idx] = clampedR;
      data[idx + 1] = clampedG;
      data[idx + 2] = clampedB;
      data[idx + 3] = Math.round(255 * rowAlpha * horizGain[x]);
    }
  }

  sCtx.putImageData(img, 0, 0);
  return sprite;
}

function evaluateCurtainY(c: AuroraCurtainSpec, u: number, t: number): number {
  return (
    c.baseY +
    c.amp1 * Math.sin(c.k1 * u - t * c.w1 + c.p1) +
    c.amp2 * Math.sin(c.k2 * u + t * c.w2 + c.p2) +
    c.amp3 * Math.cos(c.k3 * u - t * c.w3 + c.p3)
  );
}

export function AuroraThemeBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isPageVisible = usePageVisibility();
  const prefersReducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const sprites: Record<CurtainPalette, HTMLCanvasElement> = {
      classic: createCurtainSprite('classic'),
      'high-oxygen': createCurtainSprite('high-oxygen'),
      'emerald-cyan': createCurtainSprite('emerald-cyan'),
    };

    let width = MAX_CANVAS_WIDTH;
    let height = 160;

    const syncCanvasSize = () => {
      const vw = Math.max(1, window.innerWidth || 1280);
      const vh = Math.max(1, window.innerHeight || 720);
      const aspect = vh / vw;
      width = MAX_CANVAS_WIDTH;
      height = Math.max(128, Math.min(280, Math.round(MAX_CANVAS_WIDTH * aspect)));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
    };

    syncCanvasSize();
    window.addEventListener('resize', syncCanvasSize, { passive: true });

    let simTime = 14.5; // Start on an expressive, balanced phase
    let lastTickMs = performance.now();
    let lastRenderMs = 0;
    let rafId = 0;

    const drawAuroraFrame = (t: number) => {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, width, height);

      // Additive photon emission across atmospheric curtains
      ctx.globalCompositeOperation = 'lighter';

      const uMin = -0.08;
      const uMax = 1.08;
      const uSpan = uMax - uMin;
      const du = uSpan / (SLICE_COUNT - 1);
      const stepPx = (width * uSpan) / (SLICE_COUNT - 1);
      const drawWidth = stepPx * 2.85;

      for (let cIdx = 0; cIdx < AURORA_CURTAINS.length; cIdx += 1) {
        const c = AURORA_CURTAINS[cIdx];
        const sprite = sprites[c.palette];

        for (let i = 0; i < SLICE_COUNT; i += 1) {
          const u = uMin + i * du;
          const yNorm = evaluateCurtainY(c, u, t);
          const yPrev = evaluateCurtainY(c, u - du, t);
          const yNext = evaluateCurtainY(c, u + du, t);
          const dydu = (yNext - yPrev) / (2 * du);

          // Optical limb brightening when curtain folds align closer to line of sight
          const limbFactor = Math.min(1.85, 0.72 + 0.54 * Math.sqrt(1 + dydu * dydu * 8.5));

          // Smooth electron-beam ray modulation (kept soft, never harsh streaks)
          const rayWave =
            0.55 * Math.sin(u * c.rayFreq1 - t * c.raySpeed1) +
            0.45 * Math.sin(u * c.rayFreq2 + t * c.raySpeed2);
          const rayMod = 0.74 + 0.26 * rayWave;

          // Slow large-scale breathing envelope & gentle viewport edge taper
          const breath = 0.78 + 0.22 * Math.sin(u * 2.2 + t * 0.16 + c.breathPhase);
          const edgeFade = smoothstep(-0.08, 0.1, u) * (1 - smoothstep(0.9, 1.08, u));

          const alpha = c.opacity * limbFactor * rayMod * breath * edgeFade;
          if (alpha <= 0.004) continue;

          const heightMod =
            0.86 +
            0.16 * Math.sin(u * 3.7 - t * 0.19 + c.p2) +
            0.1 * Math.cos(u * 6.3 + t * 0.13);
          const sliceHeight = height * c.heightFactor * heightMod;

          // Field-aligned convergence toward magnetic zenith above top-center
          const tiltAngle = (u - 0.5) * -0.15 + dydu * 0.05;

          const xPx = u * width;
          const yPx = yNorm * height;

          ctx.globalAlpha = alpha;
          ctx.save();
          ctx.translate(xPx, yPx);
          ctx.rotate(tiltAngle);
          ctx.drawImage(sprite, -drawWidth * 0.5, -sliceHeight, drawWidth, sliceHeight);
          ctx.restore();
        }
      }

      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    };

    // Draw initial frame immediately
    drawAuroraFrame(simTime);

    if (prefersReducedMotion || !isPageVisible) {
      return () => {
        window.removeEventListener('resize', syncCanvasSize);
      };
    }

    const tick = (now: number) => {
      const elapsedSinceRender = now - lastRenderMs;
      if (elapsedSinceRender >= FRAME_INTERVAL_MS) {
        const dt = Math.min(0.08, Math.max(0, (now - lastTickMs) / 1000));
        lastTickMs = now;
        lastRenderMs = now;
        simTime += dt;
        drawAuroraFrame(simTime);
      }
      rafId = window.requestAnimationFrame(tick);
    };

    lastTickMs = performance.now();
    lastRenderMs = lastTickMs;
    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', syncCanvasSize);
    };
  }, [isPageVisible, prefersReducedMotion]);

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-0 pointer-events-none overflow-hidden select-none"
      style={{
        background: 'linear-gradient(180deg, #02060D 0%, #050E1C 54%, #081726 100%)',
      }}
    >
      {/* Subtle lower polar atmospheric airglow */}
      <div
        className="absolute inset-0 opacity-70"
        style={{
          background:
            'radial-gradient(90% 42% at 50% 98%, rgba(16, 68, 76, 0.28) 0%, rgba(10, 32, 48, 0.1) 55%, transparent 100%)',
        }}
      />

      {/* Downsampled + GPU-blurred aurora curtain canvas */}
      <canvas
        ref={canvasRef}
        className="w-full h-full block scale-[1.14] blur-[22px] sm:blur-[28px] opacity-90 will-change-transform"
        style={{ transformOrigin: 'center center' }}
      />

      {/* Soft atmospheric vignette so foreground typography & cards remain effortless to read */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 84% 72% at 50% 40%, rgba(3, 8, 16, 0.08) 0%, rgba(3, 7, 15, 0.28) 70%, rgba(2, 5, 11, 0.48) 100%)',
        }}
      />
    </div>
  );
}
