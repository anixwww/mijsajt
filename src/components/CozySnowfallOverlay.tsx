import { useEffect, useRef } from 'react';
import { usePageVisibility } from '../hooks/useViewportActivity.ts';

interface Snowflake {
  x: number;
  y: number;
  radius: number;
  speedY: number;
  baseSpeedX: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  opacity: number;
  layer: 0 | 1 | 2;
  warmTint: boolean;
}

const TARGET_FRAME_INTERVAL_MS = 32; // ~31 FPS — smooth gentle drift at half GPU/CPU cost
const SPRITE_SIZE = 48;

interface SnowflakeSprites {
  crispCool: HTMLCanvasElement;
  crispWarm: HTMLCanvasElement;
  bokehCool: HTMLCanvasElement;
  bokehWarm: HTMLCanvasElement;
}

let cachedSprites: SnowflakeSprites | null = null;

function createSpriteCanvas(rgb: string, soft: boolean): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = SPRITE_SIZE;
  c.height = SPRITE_SIZE;
  const sctx = c.getContext('2d');
  if (!sctx) return c;
  const half = SPRITE_SIZE / 2;
  if (soft) {
    const grad = sctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0, `rgba(${rgb}, 1)`);
    grad.addColorStop(0.45, `rgba(${rgb}, 0.58)`);
    grad.addColorStop(1, `rgba(${rgb}, 0)`);
    sctx.fillStyle = grad;
    sctx.beginPath();
    sctx.arc(half, half, half, 0, Math.PI * 2);
    sctx.fill();
  } else {
    const grad = sctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0, `rgba(${rgb}, 1)`);
    grad.addColorStop(0.7, `rgba(${rgb}, 0.9)`);
    grad.addColorStop(1, `rgba(${rgb}, 0)`);
    sctx.fillStyle = grad;
    sctx.beginPath();
    sctx.arc(half, half, half, 0, Math.PI * 2);
    sctx.fill();
  }
  return c;
}

function getSnowflakeSprites(): SnowflakeSprites {
  if (!cachedSprites) {
    cachedSprites = {
      crispCool: createSpriteCanvas('244, 241, 234', false),
      crispWarm: createSpriteCanvas('253, 240, 208', false),
      bokehCool: createSpriteCanvas('244, 241, 234', true),
      bokehWarm: createSpriteCanvas('253, 240, 208', true),
    };
  }
  return cachedSprites;
}

function getViewportSize(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 0, height: 0 };
  const width = window.innerWidth || document.documentElement?.clientWidth || 0;
  const height = window.innerHeight || document.documentElement?.clientHeight || 0;
  return { width, height };
}

function createSnowflake(width: number, height: number, scatterY: boolean): Snowflake {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const roll = Math.random();
  // 55% distant tiny flakes, 35% soft midground flakes, 10% dreamy foreground bokeh
  const layer: 0 | 1 | 2 = roll < 0.55 ? 0 : roll < 0.9 ? 1 : 2;

  const radius =
    layer === 0
      ? 1.05 + Math.random() * 0.85
      : layer === 1
        ? 1.95 + Math.random() * 1.25
        : 3.4 + Math.random() * 1.8;

  const speedY =
    layer === 0
      ? 12 + Math.random() * 7
      : layer === 1
        ? 19 + Math.random() * 9
        : 25 + Math.random() * 10;

  const opacity =
    layer === 0
      ? 0.16 + Math.random() * 0.14
      : layer === 1
        ? 0.24 + Math.random() * 0.18
        : 0.1 + Math.random() * 0.09;

  return {
    x: Math.random() * safeW,
    y: scatterY ? Math.random() * safeH : -radius * 3 - Math.random() * 32,
    radius,
    speedY,
    baseSpeedX: (Math.random() - 0.5) * 4,
    swayAmp: layer === 0 ? 7 + Math.random() * 7 : 12 + Math.random() * 11,
    swayFreq: 0.32 + Math.random() * 0.4,
    phase: Math.random() * Math.PI * 2,
    opacity,
    layer,
    warmTint: Math.random() < 0.18,
  };
}

export function CozySnowfallOverlay({ active }: { active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeRef = useRef(active);
  const masterAlphaRef = useRef(0);
  const startLoopRef = useRef<(() => void) | null>(null);
  const stopLoopRef = useRef<(() => void) | null>(null);
  const isVisible = usePageVisibility();
  const isVisibleRef = useRef(isVisible);

  activeRef.current = active;
  isVisibleRef.current = isVisible;

  useEffect(() => {
    if (active && isVisible) {
      masterAlphaRef.current = Math.max(masterAlphaRef.current, 0.08);
      startLoopRef.current?.();
    } else if (!isVisible) {
      stopLoopRef.current?.();
    }
  }, [active, isVisible]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const sprites = getSnowflakeSprites();
    const initialSize = getViewportSize();
    let width = initialSize.width;
    let height = initialSize.height;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const computeTargetCount = (w: number) => {
      if (w < 640) return 22;
      if (w < 1024) return 32;
      return 42;
    };

    const flakes: Snowflake[] = Array.from({ length: computeTargetCount(width) }, () =>
      createSnowflake(width, height, true)
    );

    const resize = () => {
      const prevWidth = width;
      const prevHeight = height;
      const nextSize = getViewportSize();
      width = nextSize.width;
      height = nextSize.height;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const target = computeTargetCount(width);
      if ((prevWidth <= 0 || prevHeight <= 0) && width > 0 && height > 0) {
        flakes.length = 0;
        for (let i = 0; i < target; i += 1) {
          flakes.push(createSnowflake(width, height, true));
        }
        return;
      }

      while (flakes.length < target) {
        flakes.push(createSnowflake(width, height, true));
      }
      if (flakes.length > target) {
        flakes.length = target;
      }
    };

    resize();
    window.addEventListener('resize', resize, { passive: true });

    let rafId = 0;
    let running = false;
    let lastDrawTime = performance.now();
    let elapsed = 0;

    const renderFrame = (now: number) => {
      if (!running || !isVisibleRef.current) {
        running = false;
        rafId = 0;
        return;
      }

      const deltaMs = now - lastDrawTime;
      if (deltaMs < TARGET_FRAME_INTERVAL_MS) {
        rafId = window.requestAnimationFrame(renderFrame);
        return;
      }

      lastDrawTime = now - (deltaMs % TARGET_FRAME_INTERVAL_MS);
      const dt = Math.min(Math.max(deltaMs / 1000, 0), 0.08);

      if (width <= 0 || height <= 0) {
        resize();
      }

      const isNowActive = activeRef.current;
      const targetAlpha = isNowActive ? 1 : 0;
      const fadeSpeed = isNowActive ? 1.15 : 1.3;

      if (masterAlphaRef.current < targetAlpha) {
        masterAlphaRef.current = Math.min(targetAlpha, masterAlphaRef.current + dt * fadeSpeed);
      } else if (masterAlphaRef.current > targetAlpha) {
        masterAlphaRef.current = Math.max(targetAlpha, masterAlphaRef.current - dt * fadeSpeed);
      }

      const masterAlpha = masterAlphaRef.current;
      ctx.clearRect(0, 0, width, height);

      if (masterAlpha > 0.005 && width > 0 && height > 0) {
        elapsed += dt;
        const gentleBreeze = Math.sin(elapsed * 0.14) * 5;

        for (let i = 0; i < flakes.length; i += 1) {
          const f = flakes[i];
          f.y += f.speedY * dt;
          const sway = Math.sin(elapsed * f.swayFreq + f.phase) * f.swayAmp;
          const drawX = f.x + sway;
          f.x += (f.baseSpeedX + gentleBreeze * (0.4 + f.layer * 0.25)) * dt;

          if (f.y - f.radius * 2 > height) {
            flakes[i] = createSnowflake(width, height, false);
            continue;
          }
          if (f.x < -28) {
            f.x = width + 24;
          } else if (f.x > width + 28) {
            f.x = -24;
          }

          ctx.globalAlpha = f.opacity * masterAlpha;
          const radius =
            f.layer === 0 ? f.radius * 1.15 : f.radius * (f.layer === 2 ? 2.15 : 1.55);
          const size = radius * 2;
          const sprite =
            f.layer === 0
              ? f.warmTint
                ? sprites.crispWarm
                : sprites.crispCool
              : f.warmTint
                ? sprites.bokehWarm
                : sprites.bokehCool;

          ctx.drawImage(sprite, drawX - radius, f.y - radius, size, size);
        }
        ctx.globalAlpha = 1;
      }

      if (isNowActive || masterAlpha > 0.005) {
        rafId = window.requestAnimationFrame(renderFrame);
      } else {
        running = false;
        rafId = 0;
      }
    };

    const startLoop = () => {
      if (running || !isVisibleRef.current) return;
      if (width <= 0 || height <= 0) {
        resize();
      }
      running = true;
      lastDrawTime = performance.now();
      rafId = window.requestAnimationFrame(renderFrame);
    };

    const stopLoop = () => {
      running = false;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    startLoopRef.current = startLoop;
    stopLoopRef.current = stopLoop;

    if (isVisibleRef.current && (activeRef.current || masterAlphaRef.current > 0.005)) {
      if (activeRef.current) {
        masterAlphaRef.current = Math.max(masterAlphaRef.current, 0.08);
      }
      startLoop();
    }

    return () => {
      startLoopRef.current = null;
      stopLoopRef.current = null;
      stopLoop();
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[35]"
    />
  );
}
