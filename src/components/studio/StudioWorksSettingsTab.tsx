import {
  BookMarked,
  MoreHorizontal,
  Palette,
  Percent,
  Plus,
  RefreshCw,
  Save,
  Send,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  getProseEffectivePriceUah,
  type ProseTag,
  type ProseTagColor,
  type ProseWork,
} from '../../types.ts';
import { getProseTagPreset, isHexTagColor, PROSE_TAG_COLOR_LIST } from '../../utils/proseTagColors.ts';
import { StudioAccordionSection } from './StudioAccordion.tsx';
import {
  STUDIO_INPUT_CLASS,
  STUDIO_INPUT_SM_CLASS,
  type GetAuthHeadersFn,
} from './studioShared.ts';

type SettingsAccordionKey = 'auth-discount' | 'tg-discount' | 'tags';

interface TgHealthState {
  botConfigured: boolean;
  botUsername: string | null;
  channelLabel: string;
  channelAccessible: boolean;
  webhookActive?: boolean;
  webhookUrl?: string | null;
  error: string | null;
}

interface StudioWorksSettingsTabProps {
  proseTags: ProseTag[];
  setProseTags: (tags: ProseTag[]) => void;
  setProse: (updater: (prev: ProseWork[]) => ProseWork[]) => void;
  proseAuthDiscountDraft: string;
  setProseAuthDiscountDraft: (val: string) => void;
  proseTelegramDiscountDraft: string;
  setProseTelegramDiscountDraft: (val: string) => void;
  getAuthHeaders: GetAuthHeadersFn;
  setFeedback: (msg: string | null) => void;
  onCatalogUpdated: () => void;
  onTagDeleted: (tagId: string) => void;
  onOpenTelegramSettings?: () => void;
}

export function StudioWorksSettingsTab({
  proseTags,
  setProseTags,
  setProse,
  proseAuthDiscountDraft,
  setProseAuthDiscountDraft,
  proseTelegramDiscountDraft,
  setProseTelegramDiscountDraft,
  getAuthHeaders,
  setFeedback,
  onCatalogUpdated,
  onTagDeleted,
  onOpenTelegramSettings,
}: StudioWorksSettingsTabProps) {
  const [openSection, setOpenSection] = useState<SettingsAccordionKey | null>('auth-discount');
  const [savingProseDiscount, setSavingProseDiscount] = useState(false);
  const [savingProseTelegramDiscount, setSavingProseTelegramDiscount] = useState(false);
  const [tgHealth, setTgHealth] = useState<TgHealthState | null>(null);
  const [checkingTgHealth, setCheckingTgHealth] = useState(false);
  const [configuringWebhook, setConfiguringWebhook] = useState(false);
  const [newTagLabel, setNewTagLabel] = useState('');
  const [newTagColor, setNewTagColor] = useState<ProseTagColor>('rose');
  const [customHexDraft, setCustomHexDraft] = useState('#4D7C3F');
  const [savingTag, setSavingTag] = useState(false);

  const [openTagMenuId, setOpenTagMenuId] = useState<string | null>(null);
  const [confirmDeleteTagId, setConfirmDeleteTagId] = useState<string | null>(null);

  const loadTgHealth = useCallback(async () => {
    setCheckingTgHealth(true);
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const res = await fetch('/api/author/telegram-health', { headers });
      if (!res.ok) return;
      const data = (await res.json()) as TgHealthState;
      setTgHealth(data);
    } catch {
      // Ignore transient errors
    } finally {
      setCheckingTgHealth(false);
    }
  }, [getAuthHeaders]);

  useEffect(() => {
    void loadTgHealth();
  }, [loadTgHealth]);

  const handleToggleWebhook = async (enabled: boolean) => {
    setConfiguringWebhook(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const res = await fetch('/api/author/telegram-webhook', {
        method: 'POST',
        headers,
        body: JSON.stringify({ enabled }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        webhookActive?: boolean;
        webhookUrl?: string | null;
        error?: string;
      };
      if (!res.ok) {
        setFeedback(data.error || 'Не вдалося налаштувати Telegram Webhook.');
        return;
      }
      setFeedback(
        data.webhookActive
          ? 'Telegram Webhook увімкнено — нотифікації про підписки надходитимуть миттєво.'
          : 'Telegram Webhook вимкнено (перевірка через опитування API).'
      );
      await loadTgHealth();
    } catch {
      setFeedback('Помилка під час налаштування Telegram Webhook.');
    } finally {
      setConfiguringWebhook(false);
    }
  };

  const handleSaveProseDiscount = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = Math.max(0, Math.min(90, Math.round(Number(proseAuthDiscountDraft) || 0)));
    setFeedback(null);
    setSavingProseDiscount(true);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch('/api/author/prose-discount', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ proseAuthDiscountPercent: parsed }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося зберегти знижку для авторизованих читачів.');
        return;
      }
      const nextPercent = Number(data.proseAuthDiscountPercent ?? parsed);
      setProseAuthDiscountDraft(String(nextPercent));
      setFeedback(
        nextPercent > 0
          ? `Спеціальну знижку −${nextPercent}% на платну прозу для авторизованих збережено.`
          : 'Спеціальну знижку на платну прозу вимкнено (0%).'
      );
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося зберегти знижку для авторизованих читачів.');
    } finally {
      setSavingProseDiscount(false);
    }
  };

  const handleSaveProseTelegramDiscount = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = Math.max(0, Math.min(90, Math.round(Number(proseTelegramDiscountDraft) || 0)));
    setFeedback(null);
    setSavingProseTelegramDiscount(true);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch('/api/author/prose-telegram-discount', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ proseTelegramDiscountPercent: parsed }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося зберегти знижку для підписників Telegram у Прозі.');
        return;
      }
      const nextPercent = Number(data.proseTelegramDiscountPercent ?? parsed);
      setProseTelegramDiscountDraft(String(nextPercent));
      setFeedback(
        nextPercent > 0
          ? `Знижку −${nextPercent}% на платну прозу для підписників Telegram-каналу збережено.`
          : 'Знижку для підписників Telegram-каналу в Прозі вимкнено (0%).'
      );
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося зберегти знижку для підписників Telegram у Прозі.');
    } finally {
      setSavingProseTelegramDiscount(false);
    }
  };

  const handleCreateProseTag = async (e: FormEvent) => {
    e.preventDefault();
    const cleanLabel = newTagLabel.trim();
    if (cleanLabel.length < 2) {
      setFeedback('Вкажіть назву тегу (мінімум 2 символи).');
      return;
    }
    setFeedback(null);
    setSavingTag(true);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch('/api/author/prose-tags', {
        method: 'POST',
        headers,
        body: JSON.stringify({ label: cleanLabel, color: newTagColor }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося створити тег.');
        return;
      }
      setProseTags(data.proseTags || []);
      setNewTagLabel('');
      setFeedback(`Створено тег «${data.tag.label}».`);
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося створити тег.');
    } finally {
      setSavingTag(false);
    }
  };

  const handleDeleteProseTag = async (tagId: string) => {
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const response = await fetch(`/api/author/prose-tags/${encodeURIComponent(tagId)}`, {
        method: 'DELETE',
        headers,
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося видалити тег.');
        return;
      }
      setProseTags(data.proseTags || []);
      setProse((prev) =>
        prev.map((w) => ({
          ...w,
          tagIds: (w.tagIds || []).filter((id) => id !== tagId),
        }))
      );
      onTagDeleted(tagId);
      setOpenTagMenuId(null);
      setConfirmDeleteTagId(null);
      setFeedback('Тег видалено.');
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося видалити тег.');
    }
  };

  const handleUpdateProseTagColor = async (tagId: string, nextColor: string) => {
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch(`/api/author/prose-tags/${encodeURIComponent(tagId)}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ color: nextColor }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося оновити колір тегу.');
        return;
      }
      setProseTags(data.proseTags || []);
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося оновити колір тегу.');
    }
  };

  const toggleSection = (key: SettingsAccordionKey) => {
    setOpenSection((prev) => (prev === key ? null : key));
  };

  return (
    <div className="max-w-2xl space-y-4">
      <StudioAccordionSection
        title="Знижка на платну прозу для авторизованих"
        subtitle="Автоматична знижка для всіх читачів, які увійшли в акаунт"
        icon={<Percent className="w-4 h-4" />}
        badge={
          <span className="font-mono text-xs tabular-nums text-ink-muted dark:text-sandstone">
            −{Number(proseAuthDiscountDraft) || 0}%
          </span>
        }
        isOpen={openSection === 'auth-discount'}
        onToggle={() => toggleSection('auth-discount')}
      >
        <form onSubmit={handleSaveProseDiscount} className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-24">
              <input
                type="number"
                min={0}
                max={90}
                step={1}
                value={proseAuthDiscountDraft}
                onChange={(e) => setProseAuthDiscountDraft(e.target.value)}
                aria-label="Відсоток знижки для авторизованих читачів"
                className={`${STUDIO_INPUT_SM_CLASS} pr-7 font-mono tabular-nums`}
              />
              <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-mono text-ink-muted">
                %
              </span>
            </div>

            <button
              type="submit"
              disabled={savingProseDiscount}
              className="btn-editorial-primary min-h-[40px] py-2 px-4"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingProseDiscount ? 'Збереження...' : 'Зберегти'}</span>
            </button>

            {Number(proseAuthDiscountDraft) > 0 && (
              <span className="text-xs font-mono tabular-nums text-pine-deep dark:text-silver">
                100 ₴ → {getProseEffectivePriceUah(100, Number(proseAuthDiscountDraft) || 0, true)} ₴
              </span>
            )}
          </div>
          <p className="text-xs text-ink-muted dark:text-sandstone">
            Діє в межах 0–90% на всі платні прозові твори.
          </p>
        </form>
      </StudioAccordionSection>

      <StudioAccordionSection
        title="Знижка на платну прозу для підписників Telegram"
        subtitle="Знижка за активну підписку на ваш канал у Telegram"
        icon={<Send className="w-4 h-4" />}
        badge={
          <span className="font-mono text-xs tabular-nums text-ink-muted dark:text-sandstone">
            −{Number(proseTelegramDiscountDraft) || 0}%
          </span>
        }
        isOpen={openSection === 'tg-discount'}
        onToggle={() => toggleSection('tg-discount')}
      >
        <form onSubmit={handleSaveProseTelegramDiscount} className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-24">
              <input
                type="number"
                min={0}
                max={90}
                step={1}
                value={proseTelegramDiscountDraft}
                onChange={(e) => setProseTelegramDiscountDraft(e.target.value)}
                aria-label="Відсоток знижки у Прозі для підписників Telegram-каналу"
                className={`${STUDIO_INPUT_SM_CLASS} pr-7 font-mono tabular-nums`}
              />
              <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-mono text-ink-muted">
                %
              </span>
            </div>

            <button
              type="submit"
              disabled={savingProseTelegramDiscount}
              className="btn-editorial-primary min-h-[40px] py-2 px-4"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingProseTelegramDiscount ? 'Збереження...' : 'Зберегти'}</span>
            </button>

            {Number(proseTelegramDiscountDraft) > 0 && (
              <span className="text-xs font-mono tabular-nums text-pine-deep dark:text-silver">
                100 ₴ → {getProseEffectivePriceUah(100, Number(proseTelegramDiscountDraft) || 0, true)} ₴
              </span>
            )}
          </div>
          <p className="text-xs text-ink-muted dark:text-sandstone">
            Підписники каналу отримують вказаний відсоток знижки після перевірки ботом (0–90%).
          </p>

          {tgHealth && (
            <div className="pt-2 border-t border-paper-sand/70 dark:border-night-elevated flex flex-col gap-2 text-xs text-ink-muted dark:text-sandstone">
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <Send className="w-3.5 h-3.5 text-pine dark:text-silver shrink-0" />
                {tgHealth.botConfigured && tgHealth.channelAccessible ? (
                  <span className="text-pine-deep dark:text-silver">
                    Перевірка активна: @{tgHealth.botUsername} перевіряє підписку на {tgHealth.channelLabel}
                    {tgHealth.webhookActive ? ' · Webhook увімкнено' : ''}
                  </span>
                ) : (
                  <span>
                    {tgHealth.error || 'Вставте токен бота у вкладці «ТГ-бот» та призначте бота адміністратором каналу.'}
                  </span>
                )}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {onOpenTelegramSettings && (
                  <button
                    type="button"
                    onClick={onOpenTelegramSettings}
                    className="min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-medium text-pine dark:text-silver hover:bg-paper-warm dark:hover:bg-night-hover cursor-pointer"
                  >
                    Налаштувати токен бота →
                  </button>
                )}
                {tgHealth.botConfigured && tgHealth.channelAccessible && (
                  <button
                    type="button"
                    onClick={() => void handleToggleWebhook(!tgHealth.webhookActive)}
                    disabled={configuringWebhook}
                    className="btn-editorial-secondary min-h-[40px] py-1.5 px-3 text-xs"
                  >
                    {configuringWebhook
                      ? 'Налаштування...'
                      : tgHealth.webhookActive
                        ? 'Вимкнути webhook'
                        : 'Підключити webhook'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void loadTgHealth()}
                  disabled={checkingTgHealth}
                  className="min-h-[40px] px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 text-xs font-medium text-pine dark:text-silver hover:bg-paper-warm dark:hover:bg-night-hover cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingTgHealth ? 'animate-spin' : ''}`} />
                  <span>Оновити статус</span>
                </button>
              </div>
            </div>
          )}
        </form>
      </StudioAccordionSection>

      <StudioAccordionSection
        title="Теги збірок і книг (Проза)"
        subtitle="Групування прозових творів за збірками або книгами"
        icon={<BookMarked className="w-4 h-4" />}
        badge={
          proseTags.length > 0 ? (
            <span className="font-mono text-xs tabular-nums text-ink-muted dark:text-sandstone">
              {proseTags.length}
            </span>
          ) : undefined
        }
        isOpen={openSection === 'tags'}
        onToggle={() => toggleSection('tags')}
      >
        <form onSubmit={handleCreateProseTag} className="space-y-3">
          <div>
            <input
              type="text"
              maxLength={60}
              value={newTagLabel}
              onChange={(e) => setNewTagLabel(e.target.value)}
              placeholder="Напр.: Книга «Сіль на кінчиках пальців»"
              className={STUDIO_INPUT_CLASS}
            />
            <p className="text-xs text-ink-muted dark:text-sandstone mt-1">
              Позначайте тегом кожен прозовий твір, що входить до збірки або книги.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-0.5" role="radiogroup" aria-label="Колір тегу">
              {PROSE_TAG_COLOR_LIST.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setNewTagColor(preset.id);
                    setCustomHexDraft(preset.hex);
                  }}
                  title={preset.name}
                  aria-label={preset.name}
                  className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-paper-warm dark:hover:bg-night-hover cursor-pointer"
                >
                  <span
                    className={`w-6 h-6 rounded-full ${preset.swatchClass} transition-transform ${
                      newTagColor === preset.id ? 'scale-125 shadow-md' : 'opacity-75'
                    }`}
                  />
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 pl-1">
              <label
                className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-medium bg-paper-warm dark:bg-night-elevated cursor-pointer ${
                  isHexTagColor(newTagColor) ? 'font-semibold text-ink dark:text-cream-soft' : 'text-ink-muted dark:text-sandstone'
                }`}
              >
                <span
                  className="w-3.5 h-3.5 rounded-full shrink-0"
                  style={{ backgroundColor: getProseTagPreset(newTagColor).hex }}
                />
                <Palette className="w-3.5 h-3.5" />
                <span>Свій</span>
                <input
                  type="color"
                  value={getProseTagPreset(newTagColor).hex}
                  onChange={(e) => {
                    const hex = e.target.value.toUpperCase();
                    setCustomHexDraft(hex);
                    setNewTagColor(hex);
                  }}
                  className="sr-only"
                />
              </label>
              <input
                type="text"
                value={customHexDraft}
                onChange={(e) => {
                  const val = e.target.value.toUpperCase();
                  setCustomHexDraft(val);
                  if (isHexTagColor(val)) {
                    setNewTagColor(val.trim().toUpperCase());
                  }
                }}
                maxLength={7}
                aria-label="HEX код кольору"
                className="w-24 min-h-[40px] px-2.5 py-2 text-xs font-mono bg-paper-warm dark:bg-night-deep rounded-lg tabular-nums focus:outline-none focus:bg-paper dark:focus:bg-night-elevated"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2 text-xs text-ink-muted dark:text-sandstone">
              <span>Вигляд:</span>
              <span
                style={getProseTagPreset(newTagColor).badgeStyle}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold ${getProseTagPreset(newTagColor).badgeClass}`}
              >
                <BookMarked className="w-3.5 h-3.5 shrink-0" strokeWidth={2.1} />
                <span>{newTagLabel.trim() || 'Назва тегу'}</span>
              </span>
            </div>

            <button
              type="submit"
              disabled={savingTag || newTagLabel.trim().length < 2}
              className="btn-editorial-primary min-h-[40px] py-2 px-4"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{savingTag ? 'Створення...' : 'Створити тег'}</span>
            </button>
          </div>
        </form>

        {proseTags.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-2">
            {proseTags.map((tag) => {
              const preset = getProseTagPreset(tag.color);
              const isMenuOpen = openTagMenuId === tag.id;
              const isConfirmingDelete = confirmDeleteTagId === tag.id;
              return (
                <div key={tag.id} className="relative inline-flex items-center">
                  <span
                    style={preset.badgeStyle}
                    className={`inline-flex items-center gap-1.5 min-h-[40px] pl-3 pr-1.5 py-1 rounded-lg text-xs font-semibold ${preset.badgeClass}`}
                  >
                    <BookMarked className="w-3.5 h-3.5 shrink-0" strokeWidth={2.1} />
                    <span>{tag.label}</span>
                    <label
                      className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-md hover:bg-black/15 cursor-pointer"
                      title="Змінити колір тегу"
                      aria-label={`Змінити колір тегу ${tag.label}`}
                    >
                      <Palette className="w-3.5 h-3.5" strokeWidth={2} />
                      <input
                        type="color"
                        value={preset.hex}
                        onChange={(e) => handleUpdateProseTagColor(tag.id, e.target.value.toUpperCase())}
                        className="sr-only"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenTagMenuId((prev) => (prev === tag.id ? null : tag.id));
                        setConfirmDeleteTagId(null);
                      }}
                      className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-md hover:bg-black/15 cursor-pointer"
                      aria-label={`Дії для тегу ${tag.label}`}
                    >
                      <MoreHorizontal className="w-3.5 h-3.5" />
                    </button>
                  </span>

                  {isMenuOpen && (
                    <div className="absolute left-0 top-full mt-1.5 z-30 w-52 rounded-xl bg-paper dark:bg-night-elevated border border-paper-sand dark:border-night-hover shadow-lg p-1.5">
                      {!isConfirmingDelete ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteTagId(tag.id)}
                          className="w-full min-h-[40px] px-3 py-2 rounded-lg text-left text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center gap-2 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Видалити тег</span>
                        </button>
                      ) : (
                        <div className="p-2 space-y-2">
                          <p className="text-xs text-ink dark:text-cream-soft">
                            Видалити «{tag.label}» з усіх творів?
                          </p>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleDeleteProseTag(tag.id)}
                              className="flex-1 min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 cursor-pointer"
                            >
                              Підтвердити
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteTagId(null);
                                setOpenTagMenuId(null);
                              }}
                              className="min-h-[40px] px-3 py-1.5 rounded-lg text-xs text-ink-muted dark:text-sandstone hover:bg-paper-oat dark:hover:bg-night-hover cursor-pointer"
                            >
                              Скасувати
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </StudioAccordionSection>
    </div>
  );
}

export default StudioWorksSettingsTab;
