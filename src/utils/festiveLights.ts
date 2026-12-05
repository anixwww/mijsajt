import { useCallback, useSyncExternalStore } from 'react';

export type FestiveLightsMode =
  | 'twinkle'
  | 'wave'
  | 'alternating'
  | 'sparkle'
  | 'pulse'
  | 'steady';

export type FestiveLightsSpeed = 'slow' | 'normal' | 'fast';

export type FestiveLightsBrightness = 'soft' | 'normal' | 'bright';

export type FestiveLightsPalette =
  | 'warm_brass'
  | 'multicolor'
  | 'frost_ice'
  | 'emerald_pine'
  | 'rose_berry'
  | 'amber_fire'
  | 'custom';

export interface FestiveLightsSettings {
  enabled: boolean;
  mode: FestiveLightsMode;
  speed: FestiveLightsSpeed;
  brightness: FestiveLightsBrightness;
  palette: FestiveLightsPalette;
  customColor: string;
}

export const FESTIVE_LIGHTS_STORAGE_KEY = 'dankiv_festive_lights_enabled';
export const FESTIVE_LIGHTS_CONFIG_KEY = 'dankiv_festive_lights_config_v1';
export const FESTIVE_LIGHTS_EVENT = 'dankiv:festive-lights-changed';

export const DEFAULT_FESTIVE_LIGHTS_SETTINGS: FestiveLightsSettings = {
  enabled: true,
  mode: 'twinkle',
  speed: 'normal',
  brightness: 'normal',
  palette: 'warm_brass',
  customColor: '#F59E0B',
};

export const FESTIVE_MODE_OPTIONS: ReadonlyArray<{
  id: FestiveLightsMode;
  label: string;
}> = [
  { id: 'twinkle', label: 'Мерехтіння' },
  { id: 'wave', label: 'Хвиля' },
  { id: 'alternating', label: 'Чергування' },
  { id: 'sparkle', label: 'Іскри' },
  { id: 'pulse', label: 'Пульсація' },
  { id: 'steady', label: 'Рівне світло' },
];

export const FESTIVE_SPEED_OPTIONS: ReadonlyArray<{
  id: FestiveLightsSpeed;
  label: string;
  multiplier: number;
}> = [
  { id: 'slow', label: 'Повільно', multiplier: 1.65 },
  { id: 'normal', label: 'Звичайно', multiplier: 1 },
  { id: 'fast', label: 'Жваво', multiplier: 0.55 },
];

export const FESTIVE_BRIGHTNESS_OPTIONS: ReadonlyArray<{
  id: FestiveLightsBrightness;
  label: string;
  opacityScale: number;
  haloScale: number;
}> = [
  { id: 'soft', label: 'Ніжно', opacityScale: 0.72, haloScale: 0.85 },
  { id: 'normal', label: 'Стандарт', opacityScale: 1, haloScale: 1 },
  { id: 'bright', label: 'Яскраво', opacityScale: 1.24, haloScale: 1.18 },
];

export interface FestiveBulbColorSpec {
  core: string;
  glow: string;
}

export interface FestivePaletteDefinition {
  id: Exclude<FestiveLightsPalette, 'custom'>;
  label: string;
  swatchBackground: string;
  accentHex: string;
  threadStroke: string;
  rimGradient: string;
  washGradient: string;
  bulbs: FestiveBulbColorSpec[];
}

export const FESTIVE_PALETTE_DEFINITIONS: ReadonlyArray<FestivePaletteDefinition> = [
  {
    id: 'warm_brass',
    label: 'Тепле золото',
    swatchBackground: 'radial-gradient(circle at 35% 35%, #FEF3C7 0%, #F59E0B 65%, #B45309 100%)',
    accentHex: '#F59E0B',
    threadStroke: 'rgba(253,230,138,0.18)',
    rimGradient:
      'linear-gradient(90deg, transparent 0%, rgba(253,230,138,0.16) 18%, rgba(254,243,199,0.34) 50%, rgba(253,230,138,0.16) 82%, transparent 100%)',
    washGradient:
      'radial-gradient(65% 100% at 22% 0%, rgba(251,191,36,0.09) 0%, transparent 72%), radial-gradient(60% 100% at 52% 0%, rgba(254,243,199,0.11) 0%, transparent 72%), radial-gradient(65% 100% at 82% 0%, rgba(251,191,36,0.08) 0%, transparent 72%)',
    bulbs: [
      { core: '#FEF3C7', glow: 'rgba(245, 158, 11, 0.44)' },
      { core: '#FDE68A', glow: 'rgba(217, 119, 6, 0.42)' },
      { core: '#FFFBEB', glow: 'rgba(251, 191, 36, 0.44)' },
      { core: '#FCD34D', glow: 'rgba(245, 158, 11, 0.44)' },
      { core: '#FDE8E8', glow: 'rgba(251, 113, 133, 0.34)' },
      { core: '#FEF3C7', glow: 'rgba(245, 158, 11, 0.44)' },
      { core: '#ECFDF5', glow: 'rgba(52, 211, 153, 0.30)' },
      { core: '#FDE68A', glow: 'rgba(245, 158, 11, 0.46)' },
    ],
  },
  {
    id: 'multicolor',
    label: 'Святковий мікс',
    swatchBackground:
      'conic-gradient(from 30deg, #F87171, #FBBF24, #34D399, #38BDF8, #A78BFA, #F87171)',
    accentHex: '#FB7185',
    threadStroke: 'rgba(228,228,231,0.2)',
    rimGradient:
      'linear-gradient(90deg, transparent 0%, rgba(251,113,133,0.24) 22%, rgba(52,211,153,0.26) 50%, rgba(56,189,248,0.24) 78%, transparent 100%)',
    washGradient:
      'radial-gradient(65% 100% at 18% 0%, rgba(248,113,113,0.11) 0%, transparent 72%), radial-gradient(60% 100% at 50% 0%, rgba(52,211,153,0.10) 0%, transparent 72%), radial-gradient(65% 100% at 82% 0%, rgba(56,189,248,0.11) 0%, transparent 72%)',
    bulbs: [
      { core: '#FECACA', glow: 'rgba(239, 68, 68, 0.52)' },
      { core: '#FEF08A', glow: 'rgba(245, 158, 11, 0.50)' },
      { core: '#A7F3D0', glow: 'rgba(16, 185, 129, 0.50)' },
      { core: '#BAE6FD', glow: 'rgba(14, 165, 233, 0.52)' },
      { core: '#DDD6FE', glow: 'rgba(139, 92, 246, 0.50)' },
    ],
  },
  {
    id: 'frost_ice',
    label: 'Зимовий лід',
    swatchBackground: 'radial-gradient(circle at 35% 35%, #F8FAFC 0%, #7DD3FC 58%, #0284C7 100%)',
    accentHex: '#38BDF8',
    threadStroke: 'rgba(186,230,253,0.22)',
    rimGradient:
      'linear-gradient(90deg, transparent 0%, rgba(125,211,252,0.22) 20%, rgba(240,249,255,0.38) 50%, rgba(125,211,252,0.22) 80%, transparent 100%)',
    washGradient:
      'radial-gradient(65% 100% at 22% 0%, rgba(56,189,248,0.11) 0%, transparent 72%), radial-gradient(60% 100% at 52% 0%, rgba(224,242,254,0.13) 0%, transparent 72%), radial-gradient(65% 100% at 82% 0%, rgba(56,189,248,0.10) 0%, transparent 72%)',
    bulbs: [
      { core: '#F8FAFC', glow: 'rgba(186, 230, 253, 0.52)' },
      { core: '#BAE6FD', glow: 'rgba(56, 189, 248, 0.50)' },
      { core: '#CFFAFE', glow: 'rgba(34, 211, 238, 0.48)' },
      { core: '#E0E7FF', glow: 'rgba(129, 140, 248, 0.42)' },
    ],
  },
  {
    id: 'emerald_pine',
    label: 'Смарагд',
    swatchBackground: 'radial-gradient(circle at 35% 35%, #D1FAE5 0%, #10B981 62%, #065F46 100%)',
    accentHex: '#10B981',
    threadStroke: 'rgba(167,243,208,0.2)',
    rimGradient:
      'linear-gradient(90deg, transparent 0%, rgba(52,211,153,0.2) 20%, rgba(254,243,199,0.28) 50%, rgba(52,211,153,0.2) 80%, transparent 100%)',
    washGradient:
      'radial-gradient(65% 100% at 22% 0%, rgba(16,185,129,0.11) 0%, transparent 72%), radial-gradient(60% 100% at 52% 0%, rgba(253,230,138,0.09) 0%, transparent 72%), radial-gradient(65% 100% at 82% 0%, rgba(5,150,105,0.11) 0%, transparent 72%)',
    bulbs: [
      { core: '#A7F3D0', glow: 'rgba(16, 185, 129, 0.50)' },
      { core: '#D1FAE5', glow: 'rgba(52, 211, 153, 0.48)' },
      { core: '#FEF3C7', glow: 'rgba(245, 158, 11, 0.40)' },
      { core: '#6EE7B7', glow: 'rgba(5, 150, 105, 0.48)' },
    ],
  },
  {
    id: 'rose_berry',
    label: 'Ягідний',
    swatchBackground: 'radial-gradient(circle at 35% 35%, #FFE4E6 0%, #F43F5E 62%, #9F1239 100%)',
    accentHex: '#F43F5E',
    threadStroke: 'rgba(254,205,211,0.2)',
    rimGradient:
      'linear-gradient(90deg, transparent 0%, rgba(251,113,133,0.22) 20%, rgba(254,226,226,0.34) 50%, rgba(244,114,182,0.22) 80%, transparent 100%)',
    washGradient:
      'radial-gradient(65% 100% at 22% 0%, rgba(244,63,94,0.11) 0%, transparent 72%), radial-gradient(60% 100% at 52% 0%, rgba(251,113,133,0.11) 0%, transparent 72%), radial-gradient(65% 100% at 82% 0%, rgba(236,72,153,0.10) 0%, transparent 72%)',
    bulbs: [
      { core: '#FECDD3', glow: 'rgba(244, 63, 94, 0.50)' },
      { core: '#FBCFE8', glow: 'rgba(236, 72, 153, 0.46)' },
      { core: '#FEF3C7', glow: 'rgba(251, 191, 36, 0.40)' },
      { core: '#FFE4E6', glow: 'rgba(251, 113, 133, 0.48)' },
    ],
  },
  {
    id: 'amber_fire',
    label: 'Вогники каміну',
    swatchBackground: 'radial-gradient(circle at 35% 35%, #FED7AA 0%, #EA580C 64%, #9A3412 100%)',
    accentHex: '#F97316',
    threadStroke: 'rgba(254,215,170,0.2)',
    rimGradient:
      'linear-gradient(90deg, transparent 0%, rgba(249,115,22,0.22) 20%, rgba(254,215,170,0.34) 50%, rgba(234,88,12,0.22) 80%, transparent 100%)',
    washGradient:
      'radial-gradient(65% 100% at 22% 0%, rgba(249,115,22,0.12) 0%, transparent 72%), radial-gradient(60% 100% at 52% 0%, rgba(251,146,60,0.12) 0%, transparent 72%), radial-gradient(65% 100% at 82% 0%, rgba(245,158,11,0.10) 0%, transparent 72%)',
    bulbs: [
      { core: '#FED7AA', glow: 'rgba(249, 115, 22, 0.52)' },
      { core: '#FDE68A', glow: 'rgba(245, 158, 11, 0.48)' },
      { core: '#FDBA74', glow: 'rgba(234, 88, 12, 0.50)' },
      { core: '#FEF3C7', glow: 'rgba(251, 191, 36, 0.44)' },
    ],
  },
];

function isValidHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim());
}

export function normalizeHexColor(value: unknown, fallback = '#F59E0B'): string {
  if (!isValidHexColor(value)) return fallback;
  return value.trim().toUpperCase();
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = normalizeHexColor(hex).slice(1);
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function mixWithWhite(rgb: { r: number; g: number; b: number }, amount: number): string {
  const r = Math.min(255, Math.round(rgb.r + (255 - rgb.r) * amount));
  const g = Math.min(255, Math.round(rgb.g + (255 - rgb.g) * amount));
  const b = Math.min(255, Math.round(rgb.b + (255 - rgb.b) * amount));
  return `rgb(${r}, ${g}, ${b})`;
}

export interface ResolvedPaletteTheme {
  label: string;
  accentHex: string;
  threadStroke: string;
  rimGradient: string;
  washGradient: string;
  getBulbColors: (index: number) => FestiveBulbColorSpec;
}

export function resolveFestivePaletteTheme(
  palette: FestiveLightsPalette,
  customColor: string
): ResolvedPaletteTheme {
  if (palette === 'custom') {
    const safeHex = normalizeHexColor(customColor, DEFAULT_FESTIVE_LIGHTS_SETTINGS.customColor);
    const rgb = hexToRgb(safeHex);
    const brightCore = mixWithWhite(rgb, 0.6);
    const warmCore = mixWithWhite(rgb, 0.42);
    const glowStrong = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.54)`;
    const glowSoft = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.40)`;
    return {
      label: 'Свій колір',
      accentHex: safeHex,
      threadStroke: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.22)`,
      rimGradient: `linear-gradient(90deg, transparent 0%, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.22) 20%, rgba(255,255,255,0.32) 50%, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.22) 80%, transparent 100%)`,
      washGradient: `radial-gradient(65% 100% at 22% 0%, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.12) 0%, transparent 72%), radial-gradient(60% 100% at 52% 0%, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.14) 0%, transparent 72%), radial-gradient(65% 100% at 82% 0%, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.11) 0%, transparent 72%)`,
      getBulbColors: (index) =>
        index % 2 === 0
          ? { core: brightCore, glow: glowStrong }
          : { core: warmCore, glow: glowSoft },
    };
  }

  const def =
    FESTIVE_PALETTE_DEFINITIONS.find((item) => item.id === palette) ??
    FESTIVE_PALETTE_DEFINITIONS[0];

  return {
    label: def.label,
    accentHex: def.accentHex,
    threadStroke: def.threadStroke,
    rimGradient: def.rimGradient,
    washGradient: def.washGradient,
    getBulbColors: (index) => def.bulbs[index % def.bulbs.length],
  };
}

function sanitizeSettings(raw: unknown): FestiveLightsSettings {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<FestiveLightsSettings>;

  const validModes: FestiveLightsMode[] = [
    'twinkle',
    'wave',
    'alternating',
    'sparkle',
    'pulse',
    'steady',
  ];
  const validSpeeds: FestiveLightsSpeed[] = ['slow', 'normal', 'fast'];
  const validBrightness: FestiveLightsBrightness[] = ['soft', 'normal', 'bright'];
  const validPalettes: FestiveLightsPalette[] = [
    'warm_brass',
    'multicolor',
    'frost_ice',
    'emerald_pine',
    'rose_berry',
    'amber_fire',
    'custom',
  ];

  return {
    enabled:
      typeof input.enabled === 'boolean'
        ? input.enabled
        : DEFAULT_FESTIVE_LIGHTS_SETTINGS.enabled,
    mode: validModes.includes(input.mode as FestiveLightsMode)
      ? (input.mode as FestiveLightsMode)
      : DEFAULT_FESTIVE_LIGHTS_SETTINGS.mode,
    speed: validSpeeds.includes(input.speed as FestiveLightsSpeed)
      ? (input.speed as FestiveLightsSpeed)
      : DEFAULT_FESTIVE_LIGHTS_SETTINGS.speed,
    brightness: validBrightness.includes(input.brightness as FestiveLightsBrightness)
      ? (input.brightness as FestiveLightsBrightness)
      : DEFAULT_FESTIVE_LIGHTS_SETTINGS.brightness,
    palette: validPalettes.includes(input.palette as FestiveLightsPalette)
      ? (input.palette as FestiveLightsPalette)
      : DEFAULT_FESTIVE_LIGHTS_SETTINGS.palette,
    customColor: normalizeHexColor(input.customColor, DEFAULT_FESTIVE_LIGHTS_SETTINGS.customColor),
  };
}

export function readFestiveLightsSettings(): FestiveLightsSettings {
  if (typeof window === 'undefined') {
    return DEFAULT_FESTIVE_LIGHTS_SETTINGS;
  }
  try {
    const legacyEnabledRaw = localStorage.getItem(FESTIVE_LIGHTS_STORAGE_KEY);
    const legacyEnabled = legacyEnabledRaw !== 'false';
    const rawConfig = localStorage.getItem(FESTIVE_LIGHTS_CONFIG_KEY);
    if (!rawConfig) {
      return {
        ...DEFAULT_FESTIVE_LIGHTS_SETTINGS,
        enabled: legacyEnabled,
      };
    }
    const parsed = sanitizeSettings(JSON.parse(rawConfig));
    return {
      ...parsed,
      enabled: legacyEnabledRaw === null ? parsed.enabled : legacyEnabled,
    };
  } catch {
    return DEFAULT_FESTIVE_LIGHTS_SETTINGS;
  }
}

let currentSnapshot: FestiveLightsSettings | null = null;
const storeListeners = new Set<() => void>();
let activeWindowListeners = 0;
let isInternalDispatch = false;

function getFestiveLightsSnapshot(): FestiveLightsSettings {
  if (!currentSnapshot) {
    currentSnapshot = readFestiveLightsSettings();
  }
  return currentSnapshot;
}

function notifyStoreListeners() {
  for (const listener of storeListeners) {
    listener();
  }
}

function handleExternalFestiveEvent(e: Event) {
  if (isInternalDispatch) return;
  const detail = (e as CustomEvent<Partial<FestiveLightsSettings>>).detail;
  const base = getFestiveLightsSnapshot();
  const next =
    detail && typeof detail === 'object'
      ? sanitizeSettings({ ...base, ...detail })
      : readFestiveLightsSettings();
  currentSnapshot = next;
  notifyStoreListeners();
}

function handleStorageFestiveEvent(e: StorageEvent) {
  if (e.key === FESTIVE_LIGHTS_STORAGE_KEY || e.key === FESTIVE_LIGHTS_CONFIG_KEY) {
    currentSnapshot = readFestiveLightsSettings();
    notifyStoreListeners();
  }
}

function subscribeFestiveLights(listener: () => void): () => void {
  storeListeners.add(listener);
  if (typeof window !== 'undefined' && activeWindowListeners === 0) {
    window.addEventListener(FESTIVE_LIGHTS_EVENT, handleExternalFestiveEvent);
    window.addEventListener('storage', handleStorageFestiveEvent);
  }
  activeWindowListeners += 1;

  return () => {
    storeListeners.delete(listener);
    activeWindowListeners = Math.max(0, activeWindowListeners - 1);
    if (typeof window !== 'undefined' && activeWindowListeners === 0) {
      window.removeEventListener(FESTIVE_LIGHTS_EVENT, handleExternalFestiveEvent);
      window.removeEventListener('storage', handleStorageFestiveEvent);
    }
  };
}

export function writeFestiveLightsSettings(next: FestiveLightsSettings): FestiveLightsSettings {
  const sanitized = sanitizeSettings(next);
  currentSnapshot = sanitized;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(FESTIVE_LIGHTS_STORAGE_KEY, sanitized.enabled ? 'true' : 'false');
      localStorage.setItem(FESTIVE_LIGHTS_CONFIG_KEY, JSON.stringify(sanitized));
    } catch {
      // Ignore storage error
    }
  }
  notifyStoreListeners();
  if (typeof window !== 'undefined') {
    isInternalDispatch = true;
    try {
      window.dispatchEvent(
        new CustomEvent<FestiveLightsSettings>(FESTIVE_LIGHTS_EVENT, { detail: sanitized })
      );
    } finally {
      isInternalDispatch = false;
    }
  }
  return sanitized;
}

export function getFestiveLightsSummary(settings: FestiveLightsSettings): string {
  if (!settings.enabled) return 'Вимкнено';
  const modeLabel =
    FESTIVE_MODE_OPTIONS.find((item) => item.id === settings.mode)?.label ?? 'Мерехтіння';
  const paletteLabel =
    settings.palette === 'custom'
      ? `Свій (${settings.customColor})`
      : FESTIVE_PALETTE_DEFINITIONS.find((item) => item.id === settings.palette)?.label ??
        'Тепле золото';
  return `${modeLabel} · ${paletteLabel}`;
}

export function useFestiveLightsSettings() {
  const settings = useSyncExternalStore(
    subscribeFestiveLights,
    getFestiveLightsSnapshot,
    () => DEFAULT_FESTIVE_LIGHTS_SETTINGS
  );

  const updateSettings = useCallback(
    (
      updater:
        | Partial<FestiveLightsSettings>
        | ((prev: FestiveLightsSettings) => FestiveLightsSettings)
    ) => {
      const prev = getFestiveLightsSnapshot();
      const candidate =
        typeof updater === 'function' ? updater(prev) : { ...prev, ...updater };
      writeFestiveLightsSettings(candidate);
    },
    []
  );

  return [settings, updateSettings] as const;
}
