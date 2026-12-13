import { useReducedMotion } from 'motion/react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { triggerHapticFeedback } from '../utils/haptics.ts';

export type DoorEnterOutcome = 'entered' | 'auth' | 'error';

interface CosmicDoorButtonProps {
  onEnter: (waitForAnimation: () => Promise<void>) => Promise<DoorEnterOutcome>;
  isAuthModalOpen: boolean;
  onPreloadAuth?: () => void;
}

type DoorPhase =
  | 'idle'
  | 'click-turn'
  | 'click-open'
  | 'open'
  | 'closing';

interface DustMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  baseAlpha: number;
  twinkleSpeed: number;
  twinklePhase: number;
  color: string;
}

interface CosmicStar {
  x: number;
  y: number;
  size: number;
  baseAlpha: number;
  twinkleSpeed: number;
  twinklePhase: number;
  color: string;
  isSparkle: boolean;
}

const COSY_COSMIC_MOTE_COLORS = [
  '#FDE68A', // warm candle gold
  '#FEF3C7', // soft moonlight cream
  '#C4B5FD', // twilight lavender
  '#DDD6FE', // soft nebula lilac
  '#FCD34D', // amber spark
] as const;

const STAR_COLORS = [
  '#FFFBEB', // warm star white
  '#E0E7FF', // moonlight indigo-white
  '#FDE68A', // amber starlight
  '#C4B5FD', // soft violet star
] as const;

const CLICK_TOTAL_MS = 960;
const CLOSE_DURATION_MS = 560;

function pickRandom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function easeInOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function smootherstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function createDustMotes(count: number): DustMote[] {
  const motes: DustMote[] = [];
  for (let i = 0; i < count; i += 1) {
    motes.push({
      x: Math.random(),
      y: Math.random(),
      size: 0.9 + Math.random() * 1.7,
      baseAlpha: 0.22 + Math.random() * 0.45,
      twinkleSpeed: 0.65 + Math.random() * 1.25,
      twinklePhase: Math.random() * Math.PI * 2,
      vx: (Math.random() - 0.5) * 0.005,
      vy: -0.0035 - Math.random() * 0.007,
      color: pickRandom(COSY_COSMIC_MOTE_COLORS),
    });
  }
  return motes;
}

function createCosmicStars(count: number): CosmicStar[] {
  const stars: CosmicStar[] = [];
  for (let i = 0; i < count; i += 1) {
    const isBright = i % 7 === 0;
    stars.push({
      x: 0.08 + Math.random() * 0.84,
      y: 0.06 + Math.random() * 0.72,
      size: isBright ? 1.15 + Math.random() * 0.55 : 0.45 + Math.random() * 0.8,
      baseAlpha: isBright ? 0.65 + Math.random() * 0.3 : 0.3 + Math.random() * 0.5,
      twinkleSpeed: 0.55 + Math.random() * 1.4,
      twinklePhase: Math.random() * Math.PI * 2,
      color: pickRandom(STAR_COLORS),
      isSparkle: isBright,
    });
  }
  return stars;
}

function traceDoorwayArchPath(
  ctx: CanvasRenderingContext2D,
  left: number,
  top: number,
  width: number,
  height: number,
  archRadius: number
) {
  const r = Math.min(archRadius, width * 0.5, height * 0.45);
  ctx.beginPath();
  ctx.moveTo(left, top + height);
  ctx.lineTo(left, top + r);
  ctx.quadraticCurveTo(left, top, left + r, top);
  ctx.lineTo(left + width - r, top);
  ctx.quadraticCurveTo(left + width, top, left + width, top + r);
  ctx.lineTo(left + width, top + height);
  ctx.closePath();
}

export const CosmicDoorButton = memo(function CosmicDoorButton({
  onEnter,
  isAuthModalOpen,
  onPreloadAuth,
}: CosmicDoorButtonProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [phase, setPhase] = useState<DoorPhase>(() => (isAuthModalOpen ? 'open' : 'idle'));
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < 640 || window.matchMedia?.('(pointer: coarse)').matches === true;
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const doorAnchorRef = useRef<HTMLDivElement | null>(null);
  const doorTiltRef = useRef<HTMLDivElement | null>(null);
  const doorLeafRef = useRef<HTMLDivElement | null>(null);
  const doorFrameSvgRef = useRef<SVGSVGElement | null>(null);
  const handleGroupRef = useRef<SVGGElement | null>(null);
  const knobFlashRef = useRef<SVGCircleElement | null>(null);

  const dustMotesRef = useRef<DustMote[]>([]);
  const cosmicStarsRef = useRef<CosmicStar[]>([]);

  const rafRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);
  const phaseTimersRef = useRef<number[]>([]);
  const closeTimerRef = useRef<number | null>(null);
  const prevModalOpenRef = useRef<boolean>(isAuthModalOpen);
  const isAuthModalOpenRef = useRef<boolean>(isAuthModalOpen);
  const inFlightRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);

  const phaseRef = useRef<DoorPhase>(phase);
  const hoveredRef = useRef<boolean>(hovered || focused);
  const pointerInsideRef = useRef<boolean>(false);
  const isMobileRef = useRef<boolean>(isMobileViewport);
  const reducedMotionRef = useRef<boolean>(prefersReducedMotion);

  const pointerTargetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const pointerCurrentRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const doorAngleRef = useRef<number>(isAuthModalOpen ? -84 : 0);
  const doorVelRef = useRef<number>(0);
  const clickStartAngleRef = useRef<number>(0);
  const handleAngleRef = useRef<number>(0);
  const knobFlashLevelRef = useRef<number>(0);
  const doorOpacityRef = useRef<number>(1);
  const clickStartTimeRef = useRef<number>(0);
  const closeStartTimeRef = useRef<number>(0);

  phaseRef.current = phase;
  hoveredRef.current = hovered || focused;
  isAuthModalOpenRef.current = isAuthModalOpen;
  isMobileRef.current = isMobileViewport;
  reducedMotionRef.current = prefersReducedMotion;

  const clearPhaseTimers = useCallback(() => {
    for (const id of phaseTimersRef.current) {
      window.clearTimeout(id);
    }
    phaseTimersRef.current = [];
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const updateDeviceProfile = () => {
      const coarse = window.matchMedia?.('(pointer: coarse)').matches === true;
      setIsMobileViewport(window.innerWidth < 640 || coarse);
    };
    updateDeviceProfile();
    window.addEventListener('resize', updateDeviceProfile, { passive: true });
    return () => window.removeEventListener('resize', updateDeviceProfile);
  }, []);

  useEffect(() => {
    dustMotesRef.current = createDustMotes(isMobileViewport ? 14 : 24);
    cosmicStarsRef.current = createCosmicStars(isMobileViewport ? 22 : 34);
  }, [isMobileViewport]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPhaseTimers();
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [clearPhaseTimers]);

  const applyDomVisuals = useCallback(
    (
      tiltX: number,
      tiltY: number,
      doorAngle: number,
      handleAngle: number,
      knobFlash: number,
      doorOpacity: number,
      isLit: boolean
    ) => {
      if (doorTiltRef.current) {
        doorTiltRef.current.style.transform = `perspective(920px) rotateX(${tiltX.toFixed(3)}deg) rotateY(${tiltY.toFixed(3)}deg)`;
      }
      if (doorLeafRef.current) {
        doorLeafRef.current.style.transform = `rotateY(${doorAngle.toFixed(3)}deg)`;
        doorLeafRef.current.style.opacity = doorOpacity.toFixed(3);
      }
      if (doorFrameSvgRef.current) {
        doorFrameSvgRef.current.style.opacity = doorOpacity.toFixed(3);
      }
      if (handleGroupRef.current) {
        handleGroupRef.current.style.transform = `rotate(${handleAngle.toFixed(3)}deg)`;
      }
      if (knobFlashRef.current) {
        const haloOpacity = clamp(knobFlash * 0.75 + (isLit ? 0.28 : 0), 0, 1);
        knobFlashRef.current.style.opacity = haloOpacity.toFixed(3);
      }
    },
    []
  );

  useEffect(() => {
    if (prefersReducedMotion) {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
      }
      const modalOpenNow = isAuthModalOpenRef.current;
      const isLitReduced = modalOpenNow || hoveredRef.current || phaseRef.current !== 'idle';
      applyDomVisuals(0, 0, modalOpenNow ? -84 : 0, 0, isLitReduced ? 0.45 : 0, 1, isLitReduced);
      return;
    }

    let cancelled = false;

    const tick = (now: number) => {
      if (cancelled || document.visibilityState !== 'visible') {
        rafRef.current = null;
        return;
      }

      const canvas = canvasRef.current;
      const anchorEl = doorAnchorRef.current;
      if (!canvas || !anchorEl) {
        rafRef.current = window.requestAnimationFrame(tick);
        return;
      }

      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.round(vw * dpr));
      const targetH = Math.max(1, Math.round(vh * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        rafRef.current = null;
        return;
      }

      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTimeRef.current) / 1000));
      lastFrameTimeRef.current = now;

      const currentPhase = phaseRef.current;
      const isHoverActive = hoveredRef.current && currentPhase === 'idle';
      const desktopTiltAllowed = !isMobileRef.current && currentPhase === 'idle' && pointerInsideRef.current;

      const targetPx = desktopTiltAllowed ? pointerTargetRef.current.x : 0;
      const targetPy = desktopTiltAllowed ? pointerTargetRef.current.y : 0;
      const pointerLerp = 1 - Math.exp(-8 * dt);
      pointerCurrentRef.current.x += (targetPx - pointerCurrentRef.current.x) * pointerLerp;
      pointerCurrentRef.current.y += (targetPy - pointerCurrentRef.current.y) * pointerLerp;

      const tiltX = -pointerCurrentRef.current.y * 3.8;
      const tiltY = pointerCurrentRef.current.x * 3.8;

      const rect = anchorEl.getBoundingClientRect();
      const baseWidth = rect.width;
      const baseHeight = rect.height;
      const baseLeft = rect.left;
      const baseTop = rect.top;

      const frameLeft = baseLeft + baseWidth * 0.1273;
      const frameTop = baseTop + baseHeight * 0.06;
      const frameWidth = baseWidth * 0.7454;
      const frameHeight = baseHeight * 0.88;
      const thresholdY = frameTop + frameHeight;
      const doorCenterX = frameLeft + frameWidth * 0.5;
      const doorCenterY = frameTop + frameHeight * 0.5;
      const crackX = frameLeft + frameWidth;
      const archRadius = baseWidth * 0.072;

      let targetDoorAngle = 0;
      let springK = 165;
      let springDamping = 17;
      let targetHandleAngle = 0;
      let targetDoorOpacity = 1;
      let ambientReveal = 0;

      const isClickSequence =
        currentPhase === 'click-turn' || currentPhase === 'click-open';

      if (currentPhase === 'idle') {
        targetDoorAngle = isHoverActive ? -24 : 0;
        springK = isHoverActive ? 155 : 175;
        springDamping = isHoverActive ? 15 : 18;
        targetDoorOpacity = 1;
      } else if (isClickSequence) {
        const totalT = clamp((now - clickStartTimeRef.current) / CLICK_TOTAL_MS, 0, 1);

        if (totalT < 0.28) {
          const hEase = easeInOutCubic(totalT / 0.28);
          targetHandleAngle = -35 * hEase;
          knobFlashLevelRef.current = Math.max(
            knobFlashLevelRef.current,
            Math.sin((totalT / 0.28) * Math.PI) * 0.85
          );
        } else {
          const relEase = smootherstep((totalT - 0.28) / 0.34);
          targetHandleAngle = -35 * (1 - relEase);
        }

        const startAng = clickStartAngleRef.current;
        if (totalT < 0.22) {
          const preOpen = easeInOutCubic(totalT / 0.22);
          targetDoorAngle = startAng + (-6 - startAng) * preOpen;
        } else {
          const swingEase = easeInOutCubic((totalT - 0.22) / 0.78);
          targetDoorAngle = -6 + (-84 - (-6)) * swingEase;
        }

        // Keep door grounded & physical while swinging, fading gently only near the end
        targetDoorOpacity = 1 - smootherstep(clamp((totalT - 0.68) / 0.32, 0, 1)) * 0.72;
        ambientReveal = smootherstep(clamp((totalT - 0.25) / 0.65, 0, 1));
      } else if (currentPhase === 'open') {
        targetDoorAngle = -84;
        springK = 155;
        springDamping = 18;
        targetDoorOpacity = 0.88;
        ambientReveal = 0.65;
      } else if (currentPhase === 'closing') {
        const pc = clamp((now - closeStartTimeRef.current) / CLOSE_DURATION_MS, 0, 1);
        targetDoorAngle = 0;
        springK = 150;
        springDamping = 19;
        targetDoorOpacity = 0.88 + 0.12 * smootherstep(pc);
        ambientReveal = 0.65 * (1 - smootherstep(pc));
      }

      const accel =
        (targetDoorAngle - doorAngleRef.current) * springK -
        doorVelRef.current * springDamping;
      doorVelRef.current += accel * dt;
      doorAngleRef.current += doorVelRef.current * dt;

      const scalarLerp = 1 - Math.exp(-12 * dt);
      handleAngleRef.current += (targetHandleAngle - handleAngleRef.current) * scalarLerp;
      doorOpacityRef.current += (targetDoorOpacity - doorOpacityRef.current) * scalarLerp;
      knobFlashLevelRef.current = Math.max(0, knobFlashLevelRef.current - dt * 2.1);

      applyDomVisuals(
        tiltX,
        tiltY,
        doorAngleRef.current,
        handleAngleRef.current,
        knobFlashLevelRef.current,
        doorOpacityRef.current,
        isHoverActive || currentPhase === 'open'
      );

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, vw, vh);

      const tSec = now / 1000;
      const ajarOpenness = clamp(Math.abs(doorAngleRef.current) / 24, 0, 1);
      const wideOpenness = clamp(Math.abs(doorAngleRef.current) / 84, 0, 1);
      const interiorVisibility =
        currentPhase === 'idle'
          ? Math.max(0.14, ajarOpenness)
          : currentPhase === 'closing'
            ? clamp(Math.abs(doorAngleRef.current) / 30, 0.14, 1)
            : 1;
      const idleBreath = 0.5 + 0.5 * Math.sin((now / 4200) * Math.PI * 2);

      // 0. Subtle Cozy-Cosmic Halo behind the doorframe (stationary, zero zoom)
      {
        ctx.save();
        const haloRadius = Math.max(frameWidth, frameHeight) * 1.15;
        const haloStrength =
          doorOpacityRef.current *
          (0.12 + idleBreath * 0.05 + (isHoverActive ? 0.12 : 0) + wideOpenness * 0.14);
        const haloGrad = ctx.createRadialGradient(
          doorCenterX,
          doorCenterY,
          frameWidth * 0.15,
          doorCenterX,
          doorCenterY,
          haloRadius
        );
        haloGrad.addColorStop(0, `rgba(251, 191, 36, ${clamp(haloStrength * 0.72, 0, 0.35)})`);
        haloGrad.addColorStop(0.48, `rgba(129, 140, 248, ${clamp(haloStrength * 0.65, 0, 0.3)})`);
        haloGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = haloGrad;
        ctx.beginPath();
        ctx.arc(doorCenterX, doorCenterY, haloRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 1. Cozy-Cosmic Sanctuary inside the doorway (midnight indigo cosmos + warm hearth horizon)
      ctx.save();
      traceDoorwayArchPath(ctx, frameLeft, frameTop, frameWidth, frameHeight, archRadius);
      ctx.clip();

      const sanctuaryGrad = ctx.createLinearGradient(
        doorCenterX,
        frameTop,
        doorCenterX,
        thresholdY
      );
      sanctuaryGrad.addColorStop(0, '#070917');
      sanctuaryGrad.addColorStop(0.45, '#13112A');
      sanctuaryGrad.addColorStop(0.82, '#22172B');
      sanctuaryGrad.addColorStop(1, '#311D16');
      ctx.globalAlpha = interiorVisibility;
      ctx.fillStyle = sanctuaryGrad;
      ctx.fillRect(frameLeft, frameTop, frameWidth, frameHeight);

      // Soft drifting twilight nebula inside the doorway
      ctx.globalCompositeOperation = 'lighter';
      const nebulaDriftX = Math.sin(tSec * 0.35) * frameWidth * 0.08;
      const nebulaDriftY = Math.cos(tSec * 0.28) * frameHeight * 0.05;
      const nebulaRad = Math.max(frameWidth, frameHeight) * 0.62;

      const indigoNebula = ctx.createRadialGradient(
        doorCenterX - frameWidth * 0.12 + nebulaDriftX,
        frameTop + frameHeight * 0.32 + nebulaDriftY,
        0,
        doorCenterX - frameWidth * 0.12 + nebulaDriftX,
        frameTop + frameHeight * 0.32 + nebulaDriftY,
        nebulaRad
      );
      indigoNebula.addColorStop(0, 'rgba(129, 140, 248, 0.28)');
      indigoNebula.addColorStop(0.55, 'rgba(99, 102, 241, 0.12)');
      indigoNebula.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = indigoNebula;
      ctx.fillRect(frameLeft, frameTop, frameWidth, frameHeight);

      // Cozy hearth-amber horizon glow along the lower doorway interior
      const hearthGlowRad = Math.max(frameWidth, frameHeight) * 0.72;
      const hearthGlow = ctx.createRadialGradient(
        doorCenterX,
        thresholdY - frameHeight * 0.08,
        0,
        doorCenterX,
        thresholdY - frameHeight * 0.08,
        hearthGlowRad
      );
      hearthGlow.addColorStop(0, 'rgba(253, 224, 138, 0.42)');
      hearthGlow.addColorStop(0.45, 'rgba(245, 158, 11, 0.22)');
      hearthGlow.addColorStop(0.8, 'rgba(192, 132, 252, 0.08)');
      hearthGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = hearthGlow;
      ctx.fillRect(frameLeft, frameTop, frameWidth, frameHeight);

      // Quiet twinkling cosmic stars inside the doorway (stationary sky — zero camera zoom)
      const stars = cosmicStarsRef.current;
      for (let i = 0; i < stars.length; i += 1) {
        const s = stars[i];
        const sx = frameLeft + s.x * frameWidth;
        const sy = frameTop + s.y * frameHeight;
        const twinkle = 0.45 + 0.55 * Math.sin(tSec * s.twinkleSpeed + s.twinklePhase);
        const alpha = interiorVisibility * s.baseAlpha * twinkle;

        ctx.globalAlpha = alpha;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(sx, sy, s.size, 0, Math.PI * 2);
        ctx.fill();

        if (s.isSparkle && twinkle > 0.6) {
          const rayLen = s.size * 2.8 * twinkle;
          ctx.strokeStyle = s.color;
          ctx.lineWidth = 0.7;
          ctx.globalAlpha = alpha * 0.65;
          ctx.beginPath();
          ctx.moveTo(sx - rayLen, sy);
          ctx.lineTo(sx + rayLen, sy);
          ctx.moveTo(sx, sy - rayLen);
          ctx.lineTo(sx, sy + rayLen);
          ctx.stroke();
        }
      }

      // Gentle floating cozy fireflies / star-motes drifting peacefully inside the doorway
      const motes = dustMotesRef.current;
      for (let i = 0; i < motes.length; i += 1) {
        const m = motes[i];
        m.x += m.vx * dt * 60;
        m.y += m.vy * dt * 60;
        if (m.x < 0) m.x += 1;
        if (m.x > 1) m.x -= 1;
        if (m.y < 0) m.y += 1;
        if (m.y > 1) m.y -= 1;

        const mx = frameLeft + m.x * frameWidth;
        const my = frameTop + m.y * frameHeight;
        const twinkle = 0.45 + 0.55 * Math.sin(tSec * m.twinkleSpeed + m.twinklePhase);
        const alpha = interiorVisibility * m.baseAlpha * twinkle;

        ctx.globalAlpha = alpha;
        ctx.fillStyle = m.color;
        ctx.beginPath();
        ctx.arc(mx, my, m.size, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();

      // 2. Threshold Cozy Amber & Starlight Spill onto the sill/floor
      if (doorOpacityRef.current > 0.05) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const fade = doorOpacityRef.current;
        const hoverBoost = isHoverActive ? 1 : 0;

        // Threshold warm candle-amber + lavender edge glow
        const tHalfW = frameWidth * 0.56 + hoverBoost * 10;
        const tAlpha = fade * (0.28 + idleBreath * 0.16 + hoverBoost * 0.28 + wideOpenness * 0.26);

        const thGrad = ctx.createRadialGradient(
          doorCenterX,
          thresholdY + 2,
          1,
          doorCenterX,
          thresholdY + 2,
          Math.max(10, tHalfW)
        );
        thGrad.addColorStop(0, `rgba(253, 230, 138, ${clamp(tAlpha, 0, 0.82)})`);
        thGrad.addColorStop(0.5, `rgba(245, 158, 11, ${clamp(tAlpha * 0.52, 0, 0.65)})`);
        thGrad.addColorStop(0.82, `rgba(167, 139, 250, ${clamp(tAlpha * 0.24, 0, 0.4)})`);
        thGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');

        ctx.save();
        ctx.translate(doorCenterX, thresholdY + 2);
        ctx.scale(1, 0.34);
        ctx.fillStyle = thGrad;
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(10, tHalfW), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Cozy spilled light beam on the floor threshold
        const floorFactor =
          currentPhase === 'idle'
            ? clamp(ajarOpenness, 0, 1) * (0.45 + hoverBoost * 0.55)
            : currentPhase === 'open' || currentPhase === 'click-open'
              ? 0.92
              : currentPhase === 'closing'
                ? wideOpenness * 0.75
                : 0;

        if (floorFactor > 0.03) {
          const beamLen = (26 + rect.height * 0.25) * floorFactor;
          const bLeft = frameLeft + frameWidth * 0.1;
          const bRight = crackX + 4;
          const fLeft = frameLeft - 14;
          const fRight = crackX + 18;

          const floorGrad = ctx.createLinearGradient(
            doorCenterX,
            thresholdY,
            doorCenterX,
            thresholdY + beamLen
          );
          floorGrad.addColorStop(0, `rgba(253, 230, 138, ${0.36 * floorFactor * fade})`);
          floorGrad.addColorStop(0.48, `rgba(245, 158, 11, ${0.18 * floorFactor * fade})`);
          floorGrad.addColorStop(0.82, `rgba(167, 139, 250, ${0.09 * floorFactor * fade})`);
          floorGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');

          ctx.fillStyle = floorGrad;
          ctx.beginPath();
          ctx.moveTo(bLeft, thresholdY + 1);
          ctx.lineTo(bRight, thresholdY + 1);
          ctx.lineTo(fRight, thresholdY + beamLen);
          ctx.lineTo(fLeft, thresholdY + beamLen);
          ctx.closePath();
          ctx.fill();
        }

        ctx.restore();
      }

      // 3. Soft Cozy-Cosmic Ambient Aura Veil on Opening (gentle twilight + amber glow, NO blinding flash)
      if (ambientReveal > 0.005) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const veilRadius = Math.max(vw, vh) * 0.65;
        const veilGrad = ctx.createRadialGradient(
          doorCenterX,
          doorCenterY,
          0,
          doorCenterX,
          doorCenterY,
          veilRadius
        );
        veilGrad.addColorStop(0, `rgba(253, 230, 138, ${ambientReveal * 0.16})`);
        veilGrad.addColorStop(0.38, `rgba(167, 139, 250, ${ambientReveal * 0.1})`);
        veilGrad.addColorStop(0.72, `rgba(99, 102, 241, ${ambientReveal * 0.05})`);
        veilGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = veilGrad;
        ctx.fillRect(0, 0, vw, vh);
        ctx.restore();
      }

      rafRef.current = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      if (rafRef.current !== null) return;
      lastFrameTimeRef.current = performance.now();
      rafRef.current = window.requestAnimationFrame(tick);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        startLoop();
      } else if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };

    startLoop();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [applyDomVisuals, prefersReducedMotion]);

  const closeDoorToIdle = useCallback(() => {
    clearPhaseTimers();
    if (prefersReducedMotion) {
      setPhase('idle');
      return;
    }
    closeStartTimeRef.current = performance.now();
    phaseRef.current = 'closing';
    setPhase('closing');

    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      if (mountedRef.current) {
        setPhase('idle');
      }
    }, CLOSE_DURATION_MS);
  }, [clearPhaseTimers, prefersReducedMotion]);

  useEffect(() => {
    const wasOpen = prevModalOpenRef.current;
    prevModalOpenRef.current = isAuthModalOpen;

    if (isAuthModalOpen) {
      clearPhaseTimers();
      phaseRef.current = 'open';
      setPhase('open');
      return;
    }

    if (wasOpen && !isAuthModalOpen) {
      closeDoorToIdle();
    }
  }, [clearPhaseTimers, closeDoorToIdle, isAuthModalOpen]);

  const handlePointerEnter = (e: React.MouseEvent<HTMLButtonElement>) => {
    onPreloadAuth?.();
    pointerInsideRef.current = true;
    setHovered(true);

    if (!isMobileRef.current && doorAnchorRef.current) {
      const rect = doorAnchorRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const nx = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
        const ny = clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
        pointerTargetRef.current = { x: nx, y: ny };
      }
      if (!prefersReducedMotion && phaseRef.current === 'idle') {
        knobFlashLevelRef.current = 1;
      }
    }
  };

  const handlePointerMove = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (isMobileRef.current || prefersReducedMotion || phaseRef.current !== 'idle') return;
    const rect = doorAnchorRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const nx = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
    const ny = clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
    pointerTargetRef.current = { x: nx, y: ny };
  };

  const handlePointerLeave = () => {
    pointerInsideRef.current = false;
    pointerTargetRef.current = { x: 0, y: 0 };
    setHovered(false);
  };

  const handleClick = async () => {
    if (
      inFlightRef.current ||
      phaseRef.current === 'click-turn' ||
      phaseRef.current === 'click-open' ||
      isAuthModalOpen
    ) {
      return;
    }

    inFlightRef.current = true;
    triggerHapticFeedback(12);
    clearPhaseTimers();

    const animControl: { resolve?: () => void } = {};
    const animPromise = prefersReducedMotion
      ? new Promise<void>((resolve) => {
          animControl.resolve = resolve;
          phaseRef.current = 'click-turn';
          setPhase('click-turn');
          const tReduced = window.setTimeout(() => {
            phaseTimersRef.current = [];
            if (mountedRef.current) {
              phaseRef.current = 'open';
              setPhase('open');
            }
            resolve();
          }, 320);
          phaseTimersRef.current = [tReduced];
        })
      : new Promise<void>((resolve) => {
          animControl.resolve = resolve;
          clickStartTimeRef.current = performance.now();
          clickStartAngleRef.current = doorAngleRef.current;
          phaseRef.current = 'click-turn';
          setPhase('click-turn');
          knobFlashLevelRef.current = 1;

          const tOpen = window.setTimeout(() => {
            if (!mountedRef.current) return;
            phaseRef.current = 'click-open';
            setPhase('click-open');
          }, 260);

          const tEnd = window.setTimeout(() => {
            phaseTimersRef.current = [];
            resolve();
          }, CLICK_TOTAL_MS);

          phaseTimersRef.current = [tOpen, tEnd];
        });

    try {
      const outcome = await onEnter(() => animPromise);
      if (!mountedRef.current) return;
      if (outcome === 'error') {
        clearPhaseTimers();
        animControl.resolve?.();
        closeDoorToIdle();
      } else if (outcome === 'auth') {
        setPhase('open');
      }
    } catch {
      if (!mountedRef.current) return;
      clearPhaseTimers();
      animControl.resolve?.();
      closeDoorToIdle();
    } finally {
      inFlightRef.current = false;
    }
  };

  const reducedAjar = prefersReducedMotion && (hovered || focused) && phase === 'idle';
  const reducedOpen = prefersReducedMotion && phase !== 'idle' && phase !== 'closing';
  const reducedPortalOpacity = reducedOpen ? 0.92 : reducedAjar ? 0.58 : 0.22;

  return (
    <div className="relative inline-flex items-center justify-center select-none">
      {!prefersReducedMotion && (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="fixed inset-0 w-full h-full pointer-events-none z-10"
        />
      )}

      <button
        type="button"
        onClick={() => void handleClick()}
        onMouseEnter={handlePointerEnter}
        onMouseMove={handlePointerMove}
        onMouseLeave={handlePointerLeave}
        onTouchStart={() => onPreloadAuth?.()}
        onFocus={() => {
          onPreloadAuth?.();
          setFocused(true);
        }}
        onBlur={() => setFocused(false)}
        aria-label="Увійти"
        title="Увійти"
        className="group relative z-20 inline-flex items-center justify-center bg-transparent border-0 shadow-none p-5 sm:p-6 rounded-2xl cursor-pointer appearance-none focus-visible:outline-2 focus-visible:outline-offset-6 focus-visible:outline-amber-300/75"
      >
        <div
          ref={doorAnchorRef}
          aria-hidden="true"
          className="relative w-[90px] h-[125px] sm:w-[110px] sm:h-[150px] flex items-center justify-center"
        >
          {prefersReducedMotion && (
            <>
              <div
                className="absolute -inset-4 rounded-3xl pointer-events-none transition-opacity duration-300 ease-out"
                style={{
                  opacity: reducedOpen ? 0.92 : reducedAjar ? 0.65 : 0.3,
                  background:
                    'radial-gradient(ellipse at 52% 52%, rgba(251,191,36,0.22) 0%, rgba(129,140,248,0.2) 48%, rgba(0,0,0,0) 100%)',
                }}
              />
              <div
                className="absolute left-[12.73%] right-[12.73%] top-[6%] bottom-[6%] rounded-t-[8px] pointer-events-none transition-opacity duration-300 ease-out"
                style={{
                  opacity: reducedPortalOpacity,
                  background:
                    'linear-gradient(180deg, rgba(19,17,42,0.95) 0%, rgba(49,29,22,0.88) 85%, rgba(253,230,138,0.42) 100%)',
                  boxShadow:
                    reducedOpen || reducedAjar
                      ? '0 0 22px rgba(167, 139, 250, 0.35), 0 8px 18px rgba(245, 158, 11, 0.25)'
                      : '0 4px 14px rgba(167, 139, 250, 0.18)',
                }}
              />
            </>
          )}

          <div
            ref={doorTiltRef}
            className="relative w-full h-full will-change-transform"
            style={{ transformStyle: 'preserve-3d' }}
          >
            <svg
              ref={doorFrameSvgRef}
              viewBox="0 0 110 150"
              className="absolute inset-0 w-full h-full pointer-events-none overflow-visible"
              fill="none"
            >
              <path
                d="M7 141.5H103"
                stroke={
                  hovered || focused || phase !== 'idle'
                    ? 'rgba(253, 230, 138, 0.72)'
                    : 'rgba(244, 241, 234, 0.45)'
                }
                strokeWidth="1.6"
                strokeLinecap="round"
                className="transition-[stroke] duration-500 ease-out"
              />
              <path
                d="M14 141.5V17C14 12.582 17.582 9 22 9H88C92.418 9 96 12.582 96 17V141.5"
                stroke={
                  hovered || focused || phase !== 'idle'
                    ? 'rgba(253, 230, 138, 0.92)'
                    : 'rgba(224, 231, 255, 0.72)'
                }
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="transition-[stroke] duration-500 ease-out"
              />
            </svg>

            <div
              ref={doorLeafRef}
              className="absolute left-[12.73%] right-[12.73%] top-[6%] bottom-[6%] pointer-events-none will-change-transform"
              style={{
                transformOrigin: 'left center',
                transformStyle: 'preserve-3d',
                transform: prefersReducedMotion ? 'rotateY(0deg)' : undefined,
                opacity: prefersReducedMotion && reducedOpen ? 0.32 : undefined,
                transition: prefersReducedMotion ? 'opacity 300ms ease-out' : undefined,
              }}
            >
              <svg
                viewBox="0 0 82 132"
                className="w-full h-full overflow-visible"
                fill="none"
              >
                <defs>
                  <linearGradient id="doorLeafCozyNight" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#1E1B29" />
                    <stop offset="55%" stopColor="#221A1F" />
                    <stop offset="100%" stopColor="#1B1512" />
                  </linearGradient>
                  <radialGradient id="doorKnobWarmGlow" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#FDE68A" stopOpacity="0.82" />
                    <stop offset="52%" stopColor="#F59E0B" stopOpacity="0.32" />
                    <stop offset="100%" stopColor="#A78BFA" stopOpacity="0" />
                  </radialGradient>
                </defs>
                <path
                  d="M0.7 131.3V8C0.7 3.968 3.968 0.7 8 0.7H74C78.032 0.7 81.3 3.968 81.3 8V131.3H0.7Z"
                  fill="url(#doorLeafCozyNight)"
                  stroke={
                    hovered || focused || phase !== 'idle'
                      ? 'rgba(253, 230, 138, 0.88)'
                      : 'rgba(224, 231, 255, 0.62)'
                  }
                  strokeWidth="1.5"
                  className="transition-[stroke] duration-500 ease-out"
                />
                <rect
                  x="12"
                  y="14"
                  width="58"
                  height="46"
                  rx="4"
                  stroke="rgba(224, 231, 255, 0.18)"
                  strokeWidth="1.25"
                />
                <rect
                  x="12"
                  y="71"
                  width="58"
                  height="46"
                  rx="4"
                  stroke="rgba(224, 231, 255, 0.18)"
                  strokeWidth="1.25"
                />

                <g transform="translate(67 66.5)">
                  <circle
                    ref={knobFlashRef}
                    cx="0"
                    cy="0"
                    r="11.5"
                    fill="url(#doorKnobWarmGlow)"
                    style={{
                      opacity: reducedAjar || reducedOpen ? 0.5 : 0,
                      transformOrigin: '0px 0px',
                    }}
                  />
                  <g
                    ref={handleGroupRef}
                    style={{ transformOrigin: '0px 0px' }}
                  >
                    <circle
                      cx="0"
                      cy="0"
                      r="3.1"
                      fill={
                        hovered || focused || phase !== 'idle'
                          ? '#FDE68A'
                          : 'rgba(244, 241, 234, 0.88)'
                      }
                      className="transition-[fill] duration-500 ease-out"
                    />
                    <path
                      d="M-6.5 0H0.8"
                      stroke={
                        hovered || focused || phase !== 'idle'
                          ? '#FEF3C7'
                          : 'rgba(244, 241, 234, 0.82)'
                      }
                      strokeWidth="2.1"
                      strokeLinecap="round"
                      className="transition-[stroke] duration-500 ease-out"
                    />
                  </g>
                </g>
              </svg>
            </div>
          </div>
        </div>
      </button>
    </div>
  );
});
