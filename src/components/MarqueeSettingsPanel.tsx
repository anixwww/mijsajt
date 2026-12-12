import { ChevronDown, Coffee, Flame, Loader2, RotateCcw, Save } from 'lucide-react';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  DEFAULT_HOME_MARQUEE,
  normalizeHomeMarqueeConfig,
  type HomeMarqueeConfig,
  type MarqueeDirection,
} from '../types.ts';

interface MarqueeSettingsPanelProps {
  config?: HomeMarqueeConfig;
  getAdminToken?: () => Promise<string | null>;
  getFallbackToken?: () => Promise<string | null>;
  onSaved: (nextConfig: HomeMarqueeConfig) => void;
}

const COMPACT_COLOR_SWATCHES = [
  '#fbbf24',
  '#ffffff',
  '#d4d4d8',
  '#9ca3af',
  '#34d399',
  '#60a5fa',
  '#fb7185',
  '#18181b',
] as const;

const SPEED_PRESETS = [
  { label: 'Повільно', val: 28 },
  { label: 'Стандарт', val: 52 },
  { label: 'Швидко', val: 95 },
  { label: 'Турбо', val: 145 },
] as const;

function CompactMarqueeColorField({
  label,
  value,
  onChange,
  defaultLabel = 'Авто',
}: {
  label: string;
  value: string;
  onChange: (nextColor: string) => void;
  defaultLabel?: string;
}) {
  const pickerColor = value || '#fbbf24';
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-ink dark:text-cream truncate">
          {label}
        </span>
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            className="text-[11px] font-medium text-pine dark:text-silver hover:underline cursor-pointer shrink-0"
          >
            {defaultLabel}
          </button>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <label className="relative inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-md border border-black/10 dark:border-white/15 bg-paper dark:bg-night-elevated">
          <input
            type="color"
            value={pickerColor}
            onChange={(e) => onChange(e.target.value)}
            aria-label={label}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
          <span
            className="h-4.5 w-4.5 rounded border border-black/10 dark:border-white/15"
            style={{ backgroundColor: value || 'transparent' }}
          />
        </label>
        <input
          type="text"
          value={value}
          onChange={(e) => {
            const raw = e.target.value.trim();
            if (!raw) {
              onChange('');
              return;
            }
            if (/^#[0-9a-f]{0,8}$/i.test(raw)) {
              onChange(raw.toLowerCase());
            }
          }}
          placeholder={defaultLabel}
          maxLength={9}
          className="min-w-0 flex-1 h-7 rounded-md bg-white dark:bg-night-elevated px-2 font-mono text-[11px] text-ink dark:text-cream border border-black/10 dark:border-white/10 focus:outline-none focus:ring-1 focus:ring-pine dark:focus:ring-silver"
        />
      </div>
      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {COMPACT_COLOR_SWATCHES.map((swatch) => {
          const active = value.toLowerCase() === swatch.toLowerCase();
          return (
            <button
              key={swatch}
              type="button"
              onClick={() => onChange(swatch)}
              title={swatch}
              aria-label={`${label}: ${swatch}`}
              style={{ backgroundColor: swatch }}
              className={`h-4 w-4 rounded-full border transition-transform cursor-pointer ${
                active
                  ? 'scale-110 ring-2 ring-pine dark:ring-silver border-white'
                  : 'border-black/15 dark:border-white/20 hover:scale-105'
              }`}
            />
          );
        })}
      </div>
    </div>
  );
}

export function MarqueeSettingsPanel({
  config,
  getAdminToken,
  getFallbackToken,
  onSaved,
}: MarqueeSettingsPanelProps) {
  const baseline = useMemo(() => normalizeHomeMarqueeConfig(config), [config]);
  const [draft, setDraft] = useState<HomeMarqueeConfig>(baseline);
  const [colorsOpen, setColorsOpen] = useState(false);
  const [blocksOpen, setBlocksOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ text: string; isError?: boolean } | null>(null);

  const isDirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(baseline),
    [draft, baseline]
  );

  useEffect(() => {
    setDraft(baseline);
  }, [baseline]);

  const isDefault = useMemo(
    () => JSON.stringify(draft) === JSON.stringify(DEFAULT_HOME_MARQUEE),
    [draft]
  );

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setStatus(null);
    try {
      const token = (await getAdminToken?.()) || (await getFallbackToken?.()) || null;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
      const payload = normalizeHomeMarqueeConfig(draft);
      const response = await fetch('/api/author/settings', {
        method: 'PUT',
        credentials: 'include',
        headers,
        body: JSON.stringify({ homeMarquee: payload }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        homeMarquee?: HomeMarqueeConfig;
        error?: string;
      };
      if (!response.ok) {
        setStatus({
          text: data.error || 'Не вдалося зберегти налаштування стрічки.',
          isError: true,
        });
        return;
      }
      const next = normalizeHomeMarqueeConfig(data.homeMarquee ?? payload);
      setDraft(next);
      onSaved(next);
      setStatus({ text: 'Налаштування збережено для всіх' });
    } catch {
      setStatus({ text: 'Помилка з’єднання із сервером.', isError: true });
    } finally {
      setSaving(false);
    }
  };

  const previewMetaSize = Math.max(9, Math.round(draft.fontSizePx * 0.85));
  const previewIconSize = Math.max(10, Math.round(draft.fontSizePx * 1.1));
  const previewDuration = Math.max(4, Number((820 / Math.max(15, draft.speed)).toFixed(2)));

  const renderPreviewTrack = (dupKey: string) => (
    <div
      key={dupKey}
      style={{ gap: `${draft.gapPx}px` }}
      className="flex w-max shrink-0 items-center whitespace-nowrap"
    >
      {draft.showActivity && (
        <>
          <span className="inline-flex items-center gap-1">
            {draft.showIcons && (
              <Flame
                style={{
                  width: `${previewIconSize}px`,
                  height: `${previewIconSize}px`,
                  color: draft.activityIconColor || draft.activityHeaderColor || '#ffffff',
                }}
                aria-hidden="true"
              />
            )}
            <span
              style={{
                fontSize: `${previewMetaSize}px`,
                color: draft.activityHeaderColor || '#ffffff',
              }}
              className="font-bold uppercase tracking-[0.1em]"
            >
              {draft.activityTitle || 'Активність:'}
            </span>
          </span>
          <span className="inline-flex items-baseline gap-1">
            {draft.showRank && (
              <span
                style={{
                  fontSize: `${previewMetaSize}px`,
                  color: draft.rankColor || '#a1a1aa',
                }}
                className="font-semibold tabular-nums"
              >
                #1
              </span>
            )}
            <span
              style={{ color: draft.nameColor || '#ffffff' }}
              className={draft.nameBold ? 'font-semibold' : 'font-medium'}
            >
              Intro
            </span>
            <span
              style={{
                fontSize: `${previewMetaSize}px`,
                color: draft.amountColor || '#a1a1aa',
              }}
              className="font-medium tabular-nums"
            >
              · 12 балів
            </span>
          </span>
        </>
      )}
      {draft.showDonations && (
        <>
          <span className="inline-flex items-center gap-1">
            {draft.showIcons && (
              <Coffee
                style={{
                  width: `${previewIconSize}px`,
                  height: `${previewIconSize}px`,
                  color: draft.donationsIconColor || draft.donationsHeaderColor || '#ffffff',
                }}
                aria-hidden="true"
              />
            )}
            <span
              style={{
                fontSize: `${previewMetaSize}px`,
                color: draft.donationsHeaderColor || '#ffffff',
              }}
              className="font-bold uppercase tracking-[0.1em]"
            >
              {draft.donationsTitle || 'Донати:'}
            </span>
          </span>
          <span className="inline-flex items-baseline gap-1">
            {draft.showRank && (
              <span
                style={{
                  fontSize: `${previewMetaSize}px`,
                  color: draft.rankColor || '#a1a1aa',
                }}
                className="font-semibold tabular-nums"
              >
                #1
              </span>
            )}
            <span
              style={{ color: draft.nameColor || '#ffffff' }}
              className={draft.nameBold ? 'font-semibold' : 'font-medium'}
            >
              Добродій
            </span>
            <span
              style={{
                fontSize: `${previewMetaSize}px`,
                color: draft.amountColor || '#a1a1aa',
              }}
              className="font-medium tabular-nums"
            >
              · 500 ₴
            </span>
          </span>
        </>
      )}
      {!draft.showActivity && !draft.showDonations && (
        <span className="text-[11px] text-amber-300">
          Увімкніть хоча б один блок
        </span>
      )}
    </div>
  );

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="mx-1 mt-1 mb-1.5 rounded-xl bg-paper-warm/80 dark:bg-night-card/90 border border-black/[0.06] dark:border-white/[0.08] p-2.5 space-y-2.5 text-left"
    >
      {/* Live Mini Preview */}
      <div
        aria-hidden="true"
        className="rounded-lg bg-night-deep text-cream px-2 py-1.5 border border-white/10 overflow-hidden"
      >
        {draft.enabled ? (
          <div
            style={{ backgroundColor: draft.backgroundColor || 'transparent' }}
            className={`overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_4%,black_96%,transparent)] [-webkit-mask-image:linear-gradient(to_right,transparent,black_4%,black_96%,transparent)] ${
              draft.backgroundColor ? 'rounded-md px-1.5 py-0.5' : ''
            }`}
          >
            <div
              style={
                {
                  fontSize: `${draft.fontSizePx}px`,
                  '--donor-marquee-duration': `${previewDuration}s`,
                  animationDuration: `${previewDuration}s`,
                  gap: `${draft.gapPx}px`,
                  paddingRight: `${draft.gapPx}px`,
                } as CSSProperties
              }
              className={`hero-donor-marquee ${
                draft.direction === 'right' ? 'hero-donor-marquee-right' : ''
              } ${draft.pauseOnHover ? 'hover:[animation-play-state:paused]' : ''} flex-nowrap w-max items-center whitespace-nowrap`}
            >
              {renderPreviewTrack('a')}
              {renderPreviewTrack('b')}
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-parchment/70 text-center">
            Стрічка вимкнена для всіх користувачів
          </p>
        )}
      </div>

      {/* Global Visibility Toggle + Reset */}
      <div className="flex items-center justify-between gap-2">
        <label className="flex items-center gap-2 cursor-pointer min-w-0">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(e) => {
              setStatus(null);
              setDraft((prev) => ({ ...prev, enabled: e.target.checked }));
            }}
            className="h-3.5 w-3.5 accent-pine dark:accent-silver cursor-pointer shrink-0"
          />
          <span className="text-xs font-medium text-ink dark:text-cream truncate">
            Показувати для всіх
          </span>
        </label>
        {!isDefault && (
          <button
            type="button"
            onClick={() => {
              setStatus(null);
              setDraft({ ...DEFAULT_HOME_MARQUEE });
            }}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted hover:text-ink dark:text-parchment/75 dark:hover:text-cream transition-colors cursor-pointer shrink-0"
          >
            <RotateCcw className="w-2.5 h-2.5" strokeWidth={2} />
            <span>Стандарт</span>
          </button>
        )}
      </div>

      {/* Speed */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted dark:text-parchment/80">
            Швидкість
          </span>
          <span className="text-[11px] font-medium text-ink dark:text-cream tabular-nums">
            {draft.speed} px/с
          </span>
        </div>
        <div className="grid grid-cols-4 gap-1 p-0.5 rounded-lg bg-paper-stone/55 dark:bg-night-elevated/90">
          {SPEED_PRESETS.map((preset) => {
            const active = draft.speed === preset.val;
            return (
              <button
                key={preset.val}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setStatus(null);
                  setDraft((prev) => ({ ...prev, speed: preset.val }));
                }}
                className={`py-1 px-1 rounded-md text-[11px] transition-all cursor-pointer truncate ${
                  active
                    ? 'bg-white dark:bg-night-surface text-ink dark:text-cream font-semibold shadow-xs'
                    : 'text-ink-muted dark:text-parchment/75 hover:text-ink dark:hover:text-cream font-medium'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={15}
            max={200}
            step={1}
            value={draft.speed}
            aria-label="Швидкість біжучої стрічки"
            onChange={(e) => {
              setStatus(null);
              setDraft((prev) => ({
                ...prev,
                speed: Math.max(15, Math.min(200, Number(e.target.value) || 52)),
              }));
            }}
            className="flex-1 min-w-0 accent-pine dark:accent-silver cursor-pointer"
          />
          <input
            type="number"
            min={15}
            max={200}
            value={draft.speed}
            aria-label="Швидкість у пікселях за секунду"
            onChange={(e) => {
              setStatus(null);
              setDraft((prev) => ({
                ...prev,
                speed: Math.max(15, Math.min(200, Number(e.target.value) || 52)),
              }));
            }}
            className="w-14 h-7 rounded-md bg-white dark:bg-night-elevated px-1.5 text-center text-xs font-medium text-ink dark:text-cream tabular-nums border border-black/10 dark:border-white/10 focus:outline-none focus:ring-1 focus:ring-pine dark:focus:ring-silver"
          />
        </div>
      </div>

      {/* Direction, Font Size, Gap */}
      <div className="grid grid-cols-3 gap-1.5">
        <div>
          <label className="block text-[11px] font-medium text-ink-muted dark:text-parchment/80 mb-0.5">
            Напрямок
          </label>
          <select
            value={draft.direction}
            onChange={(e) => {
              setStatus(null);
              setDraft((prev) => ({
                ...prev,
                direction: (e.target.value === 'right' ? 'right' : 'left') as MarqueeDirection,
              }));
            }}
            className="w-full h-7 rounded-md bg-white dark:bg-night-elevated px-1.5 text-[11px] text-ink dark:text-cream border border-black/10 dark:border-white/10 focus:outline-none focus:ring-1 focus:ring-pine dark:focus:ring-silver"
          >
            <option value="left">Ліворуч</option>
            <option value="right">Праворуч</option>
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-ink-muted dark:text-parchment/80 mb-0.5">
            Текст (px)
          </label>
          <input
            type="number"
            min={10}
            max={20}
            value={draft.fontSizePx}
            onChange={(e) => {
              setStatus(null);
              setDraft((prev) => ({
                ...prev,
                fontSizePx: Math.max(10, Math.min(20, Number(e.target.value) || 12)),
              }));
            }}
            className="w-full h-7 rounded-md bg-white dark:bg-night-elevated px-1.5 text-center text-[11px] text-ink dark:text-cream tabular-nums border border-black/10 dark:border-white/10 focus:outline-none focus:ring-1 focus:ring-pine dark:focus:ring-silver"
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-ink-muted dark:text-parchment/80 mb-0.5">
            Інтервал
          </label>
          <input
            type="number"
            min={6}
            max={40}
            value={draft.gapPx}
            onChange={(e) => {
              setStatus(null);
              setDraft((prev) => ({
                ...prev,
                gapPx: Math.max(6, Math.min(40, Number(e.target.value) || 12)),
              }));
            }}
            className="w-full h-7 rounded-md bg-white dark:bg-night-elevated px-1.5 text-center text-[11px] text-ink dark:text-cream tabular-nums border border-black/10 dark:border-white/10 focus:outline-none focus:ring-1 focus:ring-pine dark:focus:ring-silver"
          />
        </div>
      </div>

      {/* Behavior Flags */}
      <div className="grid grid-cols-2 gap-1.5 text-[11px]">
        <label className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-paper/80 dark:bg-night-elevated/70 cursor-pointer">
          <input
            type="checkbox"
            checked={draft.pauseOnHover}
            onChange={(e) => {
              setStatus(null);
              setDraft((prev) => ({ ...prev, pauseOnHover: e.target.checked }));
            }}
            className="h-3.5 w-3.5 accent-pine dark:accent-silver cursor-pointer shrink-0"
          />
          <span className="text-ink dark:text-cream truncate">Пауза при навед.</span>
        </label>
        <label className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-paper/80 dark:bg-night-elevated/70 cursor-pointer">
          <input
            type="checkbox"
            checked={draft.showIcons}
            onChange={(e) => {
              setStatus(null);
              setDraft((prev) => ({ ...prev, showIcons: e.target.checked }));
            }}
            className="h-3.5 w-3.5 accent-pine dark:accent-silver cursor-pointer shrink-0"
          />
          <span className="text-ink dark:text-cream truncate">Іконки</span>
        </label>
        <label className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-paper/80 dark:bg-night-elevated/70 cursor-pointer">
          <input
            type="checkbox"
            checked={draft.showRank}
            onChange={(e) => {
              setStatus(null);
              setDraft((prev) => ({ ...prev, showRank: e.target.checked }));
            }}
            className="h-3.5 w-3.5 accent-pine dark:accent-silver cursor-pointer shrink-0"
          />
          <span className="text-ink dark:text-cream truncate">Місце (#1)</span>
        </label>
        <label className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-paper/80 dark:bg-night-elevated/70 cursor-pointer">
          <input
            type="checkbox"
            checked={draft.nameBold}
            onChange={(e) => {
              setStatus(null);
              setDraft((prev) => ({ ...prev, nameBold: e.target.checked }));
            }}
            className="h-3.5 w-3.5 accent-pine dark:accent-silver cursor-pointer shrink-0"
          />
          <span className="text-ink dark:text-cream truncate">Жирні імена</span>
        </label>
      </div>

      {/* Collapsible Colors Section */}
      <div className="rounded-lg bg-paper/75 dark:bg-night-elevated/55 border border-black/[0.05] dark:border-white/[0.06] overflow-hidden">
        <button
          type="button"
          onClick={() => setColorsOpen((prev) => !prev)}
          aria-expanded={colorsOpen}
          className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs font-medium text-ink dark:text-cream hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors cursor-pointer"
        >
          <span>Кольори та фон</span>
          <ChevronDown
            className={`w-3.5 h-3.5 text-ink-muted dark:text-parchment transition-transform ${
              colorsOpen ? 'rotate-180' : ''
            }`}
          />
        </button>
        {colorsOpen && (
          <div className="px-2.5 pb-2.5 pt-1 space-y-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
            <CompactMarqueeColorField
              label="Колір місця"
              value={draft.rankColor}
              onChange={(next) => {
                setStatus(null);
                setDraft((prev) => ({ ...prev, rankColor: next }));
              }}
            />
            <CompactMarqueeColorField
              label="Колір імен"
              value={draft.nameColor}
              onChange={(next) => {
                setStatus(null);
                setDraft((prev) => ({ ...prev, nameColor: next }));
              }}
            />
            <CompactMarqueeColorField
              label="Колір суми та балів"
              value={draft.amountColor}
              onChange={(next) => {
                setStatus(null);
                setDraft((prev) => ({ ...prev, amountColor: next }));
              }}
            />
            <CompactMarqueeColorField
              label="Колір фону стрічки"
              value={draft.backgroundColor}
              defaultLabel="Прозорий"
              onChange={(next) => {
                setStatus(null);
                setDraft((prev) => ({ ...prev, backgroundColor: next }));
              }}
            />
          </div>
        )}
      </div>

      {/* Collapsible Activity & Donations Blocks Section */}
      <div className="rounded-lg bg-paper/75 dark:bg-night-elevated/55 border border-black/[0.05] dark:border-white/[0.06] overflow-hidden">
        <button
          type="button"
          onClick={() => setBlocksOpen((prev) => !prev)}
          aria-expanded={blocksOpen}
          className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs font-medium text-ink dark:text-cream hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors cursor-pointer"
        >
          <span>Блоки: Активність і Донати</span>
          <ChevronDown
            className={`w-3.5 h-3.5 text-ink-muted dark:text-parchment transition-transform ${
              blocksOpen ? 'rotate-180' : ''
            }`}
          />
        </button>
        {blocksOpen && (
          <div className="px-2.5 pb-2.5 pt-1.5 space-y-3 border-t border-black/[0.05] dark:border-white/[0.06]">
            {/* Activity Block */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-ink dark:text-cream">
                  Блок «Активність»
                </span>
                <input
                  type="checkbox"
                  checked={draft.showActivity}
                  aria-label="Показувати блок Активність"
                  onChange={(e) => {
                    setStatus(null);
                    setDraft((prev) => ({ ...prev, showActivity: e.target.checked }));
                  }}
                  className="h-3.5 w-3.5 accent-pine dark:accent-silver cursor-pointer"
                />
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="text"
                  maxLength={40}
                  value={draft.activityTitle}
                  onChange={(e) => {
                    setStatus(null);
                    setDraft((prev) => ({ ...prev, activityTitle: e.target.value }));
                  }}
                  placeholder="Активність:"
                  aria-label="Заголовок Активність"
                  className="col-span-2 h-7 rounded-md bg-white dark:bg-night-elevated px-2 text-[11px] text-ink dark:text-cream border border-black/10 dark:border-white/10 focus:outline-none focus:ring-1 focus:ring-pine dark:focus:ring-silver"
                />
                <select
                  value={draft.activityLimit}
                  aria-label="Кількість активних"
                  onChange={(e) => {
                    setStatus(null);
                    setDraft((prev) => ({
                      ...prev,
                      activityLimit: Number(e.target.value) || DEFAULT_HOME_MARQUEE.activityLimit,
                    }));
                  }}
                  className="h-7 rounded-md bg-white dark:bg-night-elevated px-1 text-[11px] text-ink dark:text-cream border border-black/10 dark:border-white/10 focus:outline-none focus:ring-1 focus:ring-pine dark:focus:ring-silver"
                >
                  {[1, 2, 3, 5, 7, 10].map((n) => (
                    <option key={n} value={n}>
                      Топ {n}
                    </option>
                  ))}
                </select>
              </div>
              <CompactMarqueeColorField
                label="Колір заголовка «Активність»"
                value={draft.activityHeaderColor}
                onChange={(next) => {
                  setStatus(null);
                  setDraft((prev) => ({ ...prev, activityHeaderColor: next }));
                }}
              />
              <CompactMarqueeColorField
                label="Колір іконки 🔥"
                value={draft.activityIconColor}
                onChange={(next) => {
                  setStatus(null);
                  setDraft((prev) => ({ ...prev, activityIconColor: next }));
                }}
              />
            </div>

            <div className="h-px bg-black/[0.06] dark:bg-white/[0.08]" />

            {/* Donations Block */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-ink dark:text-cream">
                  Блок «Донати»
                </span>
                <input
                  type="checkbox"
                  checked={draft.showDonations}
                  aria-label="Показувати блок Донати"
                  onChange={(e) => {
                    setStatus(null);
                    setDraft((prev) => ({ ...prev, showDonations: e.target.checked }));
                  }}
                  className="h-3.5 w-3.5 accent-pine dark:accent-silver cursor-pointer"
                />
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="text"
                  maxLength={40}
                  value={draft.donationsTitle}
                  onChange={(e) => {
                    setStatus(null);
                    setDraft((prev) => ({ ...prev, donationsTitle: e.target.value }));
                  }}
                  placeholder="Донати:"
                  aria-label="Заголовок Донати"
                  className="col-span-2 h-7 rounded-md bg-white dark:bg-night-elevated px-2 text-[11px] text-ink dark:text-cream border border-black/10 dark:border-white/10 focus:outline-none focus:ring-1 focus:ring-pine dark:focus:ring-silver"
                />
                <select
                  value={draft.donationsLimit}
                  aria-label="Кількість донатів"
                  onChange={(e) => {
                    setStatus(null);
                    setDraft((prev) => ({
                      ...prev,
                      donationsLimit: Number(e.target.value) || DEFAULT_HOME_MARQUEE.donationsLimit,
                    }));
                  }}
                  className="h-7 rounded-md bg-white dark:bg-night-elevated px-1 text-[11px] text-ink dark:text-cream border border-black/10 dark:border-white/10 focus:outline-none focus:ring-1 focus:ring-pine dark:focus:ring-silver"
                >
                  {[1, 3, 5, 10, 15, 20].map((n) => (
                    <option key={n} value={n}>
                      Топ {n}
                    </option>
                  ))}
                </select>
              </div>
              <CompactMarqueeColorField
                label="Колір заголовка «Донати»"
                value={draft.donationsHeaderColor}
                onChange={(next) => {
                  setStatus(null);
                  setDraft((prev) => ({ ...prev, donationsHeaderColor: next }));
                }}
              />
              <CompactMarqueeColorField
                label="Колір іконки ☕"
                value={draft.donationsIconColor}
                onChange={(next) => {
                  setStatus(null);
                  setDraft((prev) => ({ ...prev, donationsIconColor: next }));
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Save Action & Status */}
      {status && (
        <p
          className={`text-[11px] font-medium ${
            status.isError
              ? 'text-rose-600 dark:text-rose-400'
              : 'text-emerald-700 dark:text-emerald-300'
          }`}
        >
          {status.text}
        </p>
      )}

      <button
        type="button"
        disabled={saving || !isDirty}
        onClick={() => void handleSave()}
        className="w-full min-h-[34px] px-3 py-1.5 rounded-lg bg-pine-dark text-white dark:bg-cream dark:text-night text-xs font-semibold hover:opacity-90 active:scale-[0.99] transition-all inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:pointer-events-none"
      >
        {saving ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
        ) : (
          <Save className="w-3.5 h-3.5 shrink-0" />
        )}
        <span>{saving ? 'Збереження...' : isDirty ? 'Зберегти для всіх' : 'Збережено'}</span>
      </button>
    </div>
  );
}
