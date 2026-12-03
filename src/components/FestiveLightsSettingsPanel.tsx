import { Check, Palette, RotateCcw } from 'lucide-react';
import type { CSSProperties } from 'react';
import {
  DEFAULT_FESTIVE_LIGHTS_SETTINGS,
  FESTIVE_BRIGHTNESS_OPTIONS,
  FESTIVE_MODE_OPTIONS,
  FESTIVE_PALETTE_DEFINITIONS,
  FESTIVE_SPEED_OPTIONS,
  resolveFestivePaletteTheme,
  type FestiveLightsMode,
  type FestiveLightsSettings,
} from '../utils/festiveLights.ts';

interface FestiveLightsSettingsPanelProps {
  settings: FestiveLightsSettings;
  onUpdate: (patch: Partial<FestiveLightsSettings>) => void;
}

const PREVIEW_BULBS = [
  { leftPct: 6, topPx: 8.5, dur: '4.4s', delay: '0.1s', sparkleDur: '2.6s', sparkleDelay: '0.2s' },
  { leftPct: 16, topPx: 11.5, dur: '5.2s', delay: '1.1s', sparkleDur: '3.2s', sparkleDelay: '0.9s' },
  { leftPct: 26, topPx: 8.5, dur: '4.1s', delay: '2.0s', sparkleDur: '2.8s', sparkleDelay: '1.5s' },
  { leftPct: 36, topPx: 5.5, dur: '5.6s', delay: '0.6s', sparkleDur: '3.5s', sparkleDelay: '0.4s' },
  { leftPct: 46, topPx: 11, dur: '4.9s', delay: '1.7s', sparkleDur: '2.9s', sparkleDelay: '1.8s' },
  { leftPct: 56, topPx: 11, dur: '5.4s', delay: '0.3s', sparkleDur: '3.1s', sparkleDelay: '0.7s' },
  { leftPct: 66, topPx: 5.5, dur: '4.5s', delay: '2.3s', sparkleDur: '3.6s', sparkleDelay: '1.3s' },
  { leftPct: 76, topPx: 10.5, dur: '5.8s', delay: '0.9s', sparkleDur: '2.7s', sparkleDelay: '2.1s' },
  { leftPct: 86, topPx: 11.5, dur: '4.7s', delay: '1.4s', sparkleDur: '3.3s', sparkleDelay: '0.5s' },
  { leftPct: 95, topPx: 8, dur: '5.1s', delay: '2.2s', sparkleDur: '2.9s', sparkleDelay: '1.1s' },
];

function getModeClass(mode: FestiveLightsMode): string {
  switch (mode) {
    case 'wave':
      return 'festive-bulb-wave';
    case 'alternating':
      return 'festive-bulb-alternating';
    case 'sparkle':
      return 'festive-bulb-sparkle';
    case 'pulse':
      return 'festive-bulb-pulse';
    case 'steady':
      return 'festive-bulb-steady';
    case 'twinkle':
    default:
      return 'festive-bulb-twinkle';
  }
}

export function FestiveLightsSettingsPanel({
  settings,
  onUpdate,
}: FestiveLightsSettingsPanelProps) {
  const theme = resolveFestivePaletteTheme(settings.palette, settings.customColor);
  const speedSpec =
    FESTIVE_SPEED_OPTIONS.find((item) => item.id === settings.speed) ??
    FESTIVE_SPEED_OPTIONS[1];
  const brightnessSpec =
    FESTIVE_BRIGHTNESS_OPTIONS.find((item) => item.id === settings.brightness) ??
    FESTIVE_BRIGHTNESS_OPTIONS[1];
  const modeClass = getModeClass(settings.mode);
  const isSteady = settings.mode === 'steady';
  const isModified =
    settings.mode !== DEFAULT_FESTIVE_LIGHTS_SETTINGS.mode ||
    settings.speed !== DEFAULT_FESTIVE_LIGHTS_SETTINGS.speed ||
    settings.brightness !== DEFAULT_FESTIVE_LIGHTS_SETTINGS.brightness ||
    settings.palette !== DEFAULT_FESTIVE_LIGHTS_SETTINGS.palette ||
    (settings.palette === 'custom' &&
      settings.customColor !== DEFAULT_FESTIVE_LIGHTS_SETTINGS.customColor);

  const activePaletteLabel =
    settings.palette === 'custom'
      ? `Свій · ${settings.customColor}`
      : theme.label;

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="mx-1 mt-1 mb-1.5 rounded-xl bg-paper-warm/80 dark:bg-night-card/90 border border-black/[0.06] dark:border-white/[0.08] p-2.5 space-y-3"
    >
      {/* Live Mini Preview Strip */}
      <div
        aria-hidden="true"
        className="relative h-7 rounded-lg bg-night overflow-hidden border border-white/10 shadow-inner"
      >
        <div
          className="absolute inset-x-2 top-0 h-px transition-all duration-300"
          style={{
            background: theme.rimGradient,
            opacity: brightnessSpec.opacityScale,
          }}
        />
        <div
          className="absolute inset-x-0 top-0 h-6 transition-all duration-300"
          style={{
            background: theme.washGradient,
            opacity: Math.min(1, 0.85 * brightnessSpec.opacityScale),
          }}
        />
        <svg
          viewBox="0 0 320 26"
          preserveAspectRatio="none"
          className="absolute inset-0 w-full h-full"
        >
          <path
            d="M -4,4 Q 58,15 115,5.5 Q 165,15 212,5.5 Q 268,15 324,4"
            fill="none"
            stroke={theme.threadStroke}
            strokeWidth="0.9"
          />
        </svg>
        {PREVIEW_BULBS.map((b, index) => {
          const bulbColors = theme.getBulbColors(index);
          const haloPx = Math.round(14 * brightnessSpec.haloScale);
          const minOp = Math.max(0.16, Math.min(0.85, 0.34 * brightnessSpec.opacityScale));
          const maxOp = Math.min(1, 0.94 * brightnessSpec.opacityScale);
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
              key={b.leftPct}
              style={{
                ...style,
                ...(isSteady ? { animation: 'none' } : {}),
              }}
              className={`${modeClass} absolute -translate-x-1/2 -translate-y-1/2 flex items-center justify-center`}
            >
              <span
                className="absolute inset-0 rounded-full"
                style={{
                  background: `radial-gradient(circle, ${bulbColors.glow} 0%, transparent 70%)`,
                }}
              />
              <span
                className="relative w-[3px] h-[3px] rounded-full"
                style={{
                  backgroundColor: bulbColors.core,
                  boxShadow: `0 0 6px 1px ${bulbColors.glow}`,
                }}
              />
            </span>
          );
        })}
      </div>

      {/* Blinking Modes */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted dark:text-parchment/80">
            Режим миготіння
          </span>
          {isModified && (
            <button
              type="button"
              onClick={() =>
                onUpdate({
                  mode: DEFAULT_FESTIVE_LIGHTS_SETTINGS.mode,
                  speed: DEFAULT_FESTIVE_LIGHTS_SETTINGS.speed,
                  brightness: DEFAULT_FESTIVE_LIGHTS_SETTINGS.brightness,
                  palette: DEFAULT_FESTIVE_LIGHTS_SETTINGS.palette,
                  customColor: DEFAULT_FESTIVE_LIGHTS_SETTINGS.customColor,
                })
              }
              className="inline-flex items-center gap-1 text-[10.5px] font-medium text-ink-muted hover:text-ink dark:text-parchment/75 dark:hover:text-cream transition-colors cursor-pointer"
            >
              <RotateCcw className="w-2.5 h-2.5" strokeWidth={2} />
              <span>Стандарт</span>
            </button>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1">
          {FESTIVE_MODE_OPTIONS.map((opt) => {
            const active = settings.mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => onUpdate({ mode: opt.id })}
                className={`min-h-[30px] px-1.5 py-1 rounded-lg text-[11px] font-medium transition-all cursor-pointer truncate ${
                  active
                    ? 'bg-pine text-paper dark:bg-cream dark:text-night font-semibold shadow-xs'
                    : 'bg-paper/85 dark:bg-night-elevated/80 text-ink dark:text-parchment hover:bg-white dark:hover:bg-night-surface'
                }`}
              >
                {opt.label === 'Рівне світло' ? 'Рівне' : opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Speed & Brightness */}
      <div className="grid grid-cols-1 gap-2">
        <div className={`space-y-1 transition-opacity ${isSteady ? 'opacity-45 pointer-events-none' : ''}`}>
          <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted dark:text-parchment/80">
            Темп анімації
          </span>
          <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-paper-stone/55 dark:bg-night-elevated/90">
            {FESTIVE_SPEED_OPTIONS.map((opt) => {
              const active = settings.speed === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isSteady}
                  aria-pressed={active}
                  onClick={() => onUpdate({ speed: opt.id })}
                  className={`py-1 px-1.5 rounded-md text-[11px] transition-all cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-night-surface text-ink dark:text-cream font-semibold shadow-xs'
                      : 'text-ink-muted dark:text-parchment/75 hover:text-ink dark:hover:text-cream font-medium'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1">
          <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted dark:text-parchment/80">
            Яскравість
          </span>
          <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-paper-stone/55 dark:bg-night-elevated/90">
            {FESTIVE_BRIGHTNESS_OPTIONS.map((opt) => {
              const active = settings.brightness === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onUpdate({ brightness: opt.id })}
                  className={`py-1 px-1.5 rounded-md text-[11px] transition-all cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-night-surface text-ink dark:text-cream font-semibold shadow-xs'
                      : 'text-ink-muted dark:text-parchment/75 hover:text-ink dark:hover:text-cream font-medium'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Color Selection */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted dark:text-parchment/80">
            Колір вогників
          </span>
          <span className="text-[11px] font-medium text-ink dark:text-cream truncate">
            {activePaletteLabel}
          </span>
        </div>

        <div className="flex items-center justify-between gap-1.5 pt-0.5">
          {FESTIVE_PALETTE_DEFINITIONS.map((pal) => {
            const active = settings.palette === pal.id;
            return (
              <button
                key={pal.id}
                type="button"
                aria-label={pal.label}
                aria-pressed={active}
                title={pal.label}
                onClick={() => onUpdate({ palette: pal.id })}
                style={{ background: pal.swatchBackground }}
                className={`relative w-7 h-7 rounded-full shrink-0 transition-transform cursor-pointer flex items-center justify-center ${
                  active
                    ? 'ring-2 ring-pine dark:ring-cream ring-offset-2 ring-offset-paper-warm dark:ring-offset-night-card scale-105'
                    : 'ring-1 ring-black/15 dark:ring-white/20 hover:scale-105'
                }`}
              >
                {active && (
                  <Check
                    className="w-3.5 h-3.5 text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.75)]"
                    strokeWidth={2.75}
                  />
                )}
              </button>
            );
          })}

          {/* Custom Color Picker Swatch */}
          <label
            title="Вибрати довільний колір"
            aria-label="Вибрати довільний колір"
            style={
              settings.palette === 'custom'
                ? { backgroundColor: settings.customColor }
                : {
                    background:
                      'conic-gradient(from 0deg, #F43F5E, #F59E0B, #10B981, #06B6D4, #6366F1, #EC4899, #F43F5E)',
                  }
            }
            className={`relative w-7 h-7 rounded-full shrink-0 transition-transform cursor-pointer flex items-center justify-center ${
              settings.palette === 'custom'
                ? 'ring-2 ring-pine dark:ring-cream ring-offset-2 ring-offset-paper-warm dark:ring-offset-night-card scale-105'
                : 'ring-1 ring-black/15 dark:ring-white/20 hover:scale-105'
            }`}
          >
            <input
              type="color"
              value={settings.customColor}
              onChange={(e) =>
                onUpdate({
                  palette: 'custom',
                  customColor: e.target.value.toUpperCase(),
                })
              }
              aria-label="Колір ілюмінації"
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
            <Palette
              className="w-3.5 h-3.5 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.85)] pointer-events-none"
              strokeWidth={2.2}
            />
          </label>
        </div>
      </div>
    </div>
  );
}
