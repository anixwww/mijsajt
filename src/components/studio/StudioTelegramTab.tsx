import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  HelpCircle,
  KeyRound,
  MoreHorizontal,
  RefreshCw,
  Save,
  Send,
  Trash2,
  Webhook,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { getProseEffectivePriceUah } from '../../types.ts';
import { StudioAccordionSection } from './StudioAccordion.tsx';
import {
  STUDIO_INPUT_CLASS,
  STUDIO_INPUT_SM_CLASS,
  STUDIO_LABEL_CLASS,
  type GetAuthHeadersFn,
} from './studioShared.ts';

type TelegramAccordionKey = 'status' | 'token' | 'channel' | 'guide';

export interface TelegramAdminHealth {
  botConfigured: boolean;
  botUsername: string | null;
  botFirstName?: string | null;
  tokenSource?: 'admin' | 'env' | 'none';
  hasStoredToken?: boolean;
  maskedToken?: string | null;
  channelInput?: string;
  socialTelegramUrl?: string;
  channelChatId: string;
  channelUrl: string;
  channelLabel: string;
  channelTitle?: string | null;
  channelAccessible: boolean;
  webhookActive?: boolean;
  webhookUrl?: string | null;
  webhookPendingCount?: number;
  webhookError?: string | null;
  proseTelegramDiscountPercent?: number;
  error: string | null;
}

interface StudioTelegramTabProps {
  proseTelegramDiscountDraft: string;
  setProseTelegramDiscountDraft: (val: string) => void;
  getAuthHeaders: GetAuthHeadersFn;
  setFeedback: (msg: string | null) => void;
  onCatalogUpdated: () => void;
}

export function StudioTelegramTab({
  proseTelegramDiscountDraft,
  setProseTelegramDiscountDraft,
  getAuthHeaders,
  setFeedback,
  onCatalogUpdated,
}: StudioTelegramTabProps) {
  const [openSection, setOpenSection] = useState<TelegramAccordionKey | null>('status');
  const [health, setHealth] = useState<TelegramAdminHealth | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);

  const [botTokenDraft, setBotTokenDraft] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [channelInputDraft, setChannelInputDraft] = useState('');
  const [savingToken, setSavingToken] = useState(false);
  const [clearingToken, setClearingToken] = useState(false);
  const [tokenMenuOpen, setTokenMenuOpen] = useState(false);
  const [confirmClearToken, setConfirmClearToken] = useState(false);
  const [savingChannelSettings, setSavingChannelSettings] = useState(false);
  const [configuringWebhook, setConfiguringWebhook] = useState(false);

  const applyHealthState = useCallback(
    (data: TelegramAdminHealth, syncInputs: boolean) => {
      setHealth(data);
      if (syncInputs) {
        setChannelInputDraft(data.channelInput || '');
        if (typeof data.proseTelegramDiscountPercent === 'number') {
          setProseTelegramDiscountDraft(String(data.proseTelegramDiscountPercent));
        }
      }
    },
    [setProseTelegramDiscountDraft]
  );

  const loadHealth = useCallback(
    async (syncInputs = true) => {
      setLoadingHealth(true);
      try {
        const headers = await getAuthHeaders();
        if (!headers) return;
        const res = await fetch('/api/author/telegram-health', { headers });
        const data = (await res.json()) as TelegramAdminHealth & { error?: string };
        if (!res.ok) {
          setFeedback(data.error || 'Не вдалося завантажити статус Telegram-бота.');
          return;
        }
        applyHealthState(data, syncInputs);
      } catch {
        setFeedback('Помилка з’єднання під час перевірки Telegram-бота.');
      } finally {
        setLoadingHealth(false);
      }
    },
    [getAuthHeaders, applyHealthState, setFeedback]
  );

  useEffect(() => {
    void loadHealth(true);
  }, [loadHealth]);

  const handleSaveToken = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = botTokenDraft.trim();
    if (!trimmed) {
      setFeedback('Вставте токен Telegram-бота від @BotFather.');
      return;
    }

    setSavingToken(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const res = await fetch('/api/author/telegram-settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          botToken: trimmed,
        }),
      });
      const data = (await res.json()) as TelegramAdminHealth & { ok?: boolean; error?: string };
      if (!res.ok) {
        setFeedback(data.error || 'Не вдалося зберегти токен Telegram-бота.');
        return;
      }
      applyHealthState(data, false);
      setBotTokenDraft('');
      setShowToken(false);
      onCatalogUpdated();
      setFeedback(
        data.botUsername
          ? `Токен збережено — підключено бота @${data.botUsername}.`
          : 'Токен Telegram-бота збережено.'
      );
    } catch {
      setFeedback('Помилка під час збереження токена Telegram-бота.');
    } finally {
      setSavingToken(false);
    }
  };

  const handleClearToken = async () => {
    setClearingToken(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const res = await fetch('/api/author/telegram-settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          clearBotToken: true,
        }),
      });
      const data = (await res.json()) as TelegramAdminHealth & { ok?: boolean; error?: string };
      if (!res.ok) {
        setFeedback(data.error || 'Не вдалося видалити збережений токен.');
        return;
      }
      applyHealthState(data, false);
      setBotTokenDraft('');
      setConfirmClearToken(false);
      setTokenMenuOpen(false);
      onCatalogUpdated();
      setFeedback('Збережений токен Telegram-бота видалено.');
    } catch {
      setFeedback('Помилка під час видалення токена.');
    } finally {
      setClearingToken(false);
    }
  };

  const handleSaveChannelAndDiscount = async (e: FormEvent) => {
    e.preventDefault();
    setSavingChannelSettings(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const parsedDiscount = Math.max(
        0,
        Math.min(90, Math.round(Number(proseTelegramDiscountDraft) || 0))
      );
      const res = await fetch('/api/author/telegram-settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          channelId: channelInputDraft.trim(),
          proseTelegramDiscountPercent: parsedDiscount,
        }),
      });
      const data = (await res.json()) as TelegramAdminHealth & { ok?: boolean; error?: string };
      if (!res.ok) {
        setFeedback(data.error || 'Не вдалося зберегти налаштування Telegram-каналу.');
        return;
      }
      applyHealthState(data, true);
      onCatalogUpdated();
      setFeedback('Налаштування Telegram-каналу та знижки збережено.');
    } catch {
      setFeedback('Помилка під час збереження налаштувань Telegram-каналу.');
    } finally {
      setSavingChannelSettings(false);
    }
  };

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
          ? 'Telegram Webhook увімкнено — перевірка підписок працюватиме миттєво.'
          : 'Telegram Webhook вимкнено (перевірка через опитування API).'
      );
      await loadHealth(false);
    } catch {
      setFeedback('Помилка під час налаштування Telegram Webhook.');
    } finally {
      setConfiguringWebhook(false);
    }
  };

  const isFullyReady = Boolean(health?.botConfigured && health?.channelAccessible);

  const toggleSection = (key: TelegramAccordionKey) => {
    setOpenSection((prev) => (prev === key ? null : key));
  };

  return (
    <div className="max-w-3xl space-y-4">
      <StudioAccordionSection
        title="Стан підключення Telegram-бота"
        subtitle={
          health?.botConfigured && health.botUsername
            ? `Бот @${health.botUsername} підключений`
            : 'Перевірка доступу до бота, каналу й webhook'
        }
        icon={<Send className="w-4 h-4" />}
        badge={
          <span
            className={`px-2 py-0.5 rounded-md text-xs font-medium ${
              isFullyReady
                ? 'bg-[#E6F2EA] dark:bg-night-elevated text-pine-deep dark:text-silver'
                : 'bg-paper-warm dark:bg-night-elevated text-ink-muted dark:text-sandstone'
            }`}
          >
            {isFullyReady ? 'Активний' : 'Потребує уваги'}
          </span>
        }
        isOpen={openSection === 'status'}
        onToggle={() => toggleSection('status')}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-ink-muted dark:text-sandstone">
            Поточний стан перевірки підписок читачів на ваш Telegram-канал.
          </p>
          <button
            type="button"
            onClick={() => void loadHealth(false)}
            disabled={loadingHealth}
            className="btn-editorial-secondary min-h-[40px] py-1.5 px-3 text-xs shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingHealth ? 'animate-spin' : ''}`} />
            <span>Оновити статус</span>
          </button>
        </div>

        {health && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="px-3 py-2.5 rounded-lg bg-paper-warm dark:bg-night-panel">
              <p className="text-xs text-ink-muted dark:text-sandstone">Бот</p>
              <p className="mt-1 text-xs font-medium text-ink dark:text-cream-soft flex items-center gap-1.5">
                {health.botConfigured ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-pine dark:text-silver shrink-0" />
                    <span className="truncate">@{health.botUsername}</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>Не налаштовано</span>
                  </>
                )}
              </p>
            </div>

            <div className="px-3 py-2.5 rounded-lg bg-paper-warm dark:bg-night-panel">
              <p className="text-xs text-ink-muted dark:text-sandstone">Канал</p>
              <p className="mt-1 text-xs font-medium text-ink dark:text-cream-soft flex items-center gap-1.5">
                {health.channelAccessible ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-pine dark:text-silver shrink-0" />
                    <span className="truncate">{health.channelLabel}</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span className="truncate">
                      {health.channelChatId ? `${health.channelLabel} (немає прав)` : 'Не вказано'}
                    </span>
                  </>
                )}
              </p>
            </div>

            <div className="px-3 py-2.5 rounded-lg bg-paper-warm dark:bg-night-panel">
              <p className="text-xs text-ink-muted dark:text-sandstone">Режим оновлень</p>
              <p className="mt-1 text-xs font-medium text-ink dark:text-cream-soft flex items-center gap-1.5">
                <Webhook className="w-3.5 h-3.5 text-pine dark:text-silver shrink-0" />
                <span>{health.webhookActive ? 'Webhook активний' : 'Опитування API'}</span>
              </p>
            </div>
          </div>
        )}

        {health?.error && (
          <div className="px-3 py-2.5 rounded-lg bg-amber-50/90 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{health.error}</span>
          </div>
        )}
      </StudioAccordionSection>

      <StudioAccordionSection
        title="Токен Telegram-бота"
        subtitle="Підключення бота від @BotFather для перевірки підписок"
        icon={<KeyRound className="w-4 h-4" />}
        badge={
          health?.maskedToken ? (
            <span className="font-mono text-xs text-ink-muted dark:text-sandstone">
              {health.maskedToken}
            </span>
          ) : undefined
        }
        isOpen={openSection === 'token'}
        onToggle={() => toggleSection('token')}
      >
        <form onSubmit={handleSaveToken} className="space-y-4">
          {health?.maskedToken && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="px-2.5 py-1 rounded-md text-xs font-mono bg-paper-warm dark:bg-night-elevated text-[#3E4C42] dark:text-[#D4D4D4]">
                {health.tokenSource === 'admin' ? 'У кабінеті: ' : 'Із сервера: '}
                {health.maskedToken}
              </span>
            </div>
          )}

          <div>
            <label htmlFor="tg-bot-token-input" className={STUDIO_LABEL_CLASS}>
              {health?.hasStoredToken ? 'Замінити токен бота' : 'Вставте токен бота'}
            </label>
            <div className="relative">
              <input
                id="tg-bot-token-input"
                type={showToken ? 'text' : 'password'}
                value={botTokenDraft}
                onChange={(e) => setBotTokenDraft(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="1234567890:AAFxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                className={`${STUDIO_INPUT_CLASS} pr-11 font-mono text-xs`}
              />
              <button
                type="button"
                onClick={() => setShowToken((prev) => !prev)}
                aria-label={showToken ? 'Приховати токен' : 'Показати токен'}
                className="absolute right-0.5 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-md text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft cursor-pointer"
              >
                {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <p className="text-xs text-ink-muted dark:text-sandstone mt-1">
              Токен зберігається виключно на сервері й недоступний читачам.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <button
              type="submit"
              disabled={savingToken || !botTokenDraft.trim()}
              className="btn-editorial-primary min-h-[40px] py-2 px-4 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingToken ? 'Перевірка та збереження...' : 'Перевірити й зберегти токен'}</span>
            </button>

            {health?.hasStoredToken && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setTokenMenuOpen((prev) => !prev);
                    setConfirmClearToken(false);
                  }}
                  className="btn-editorial-secondary min-h-[40px] py-2 px-3 text-xs"
                  aria-label="Додаткові дії з токеном"
                >
                  <MoreHorizontal className="w-4 h-4" />
                  <span>Дії</span>
                </button>

                {tokenMenuOpen && (
                  <div className="absolute right-0 top-full mt-1.5 z-30 w-60 rounded-xl bg-paper dark:bg-night-elevated border border-paper-sand dark:border-night-hover shadow-lg p-1.5">
                    {!confirmClearToken ? (
                      <button
                        type="button"
                        onClick={() => setConfirmClearToken(true)}
                        className="w-full min-h-[40px] px-3 py-2 rounded-lg text-left text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center gap-2 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Видалити збережений токен</span>
                      </button>
                    ) : (
                      <div className="p-2 space-y-2">
                        <p className="text-xs text-ink dark:text-cream-soft">
                          Видалити збережений токен бота?
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleClearToken()}
                            disabled={clearingToken}
                            className="flex-1 min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 cursor-pointer disabled:opacity-50"
                          >
                            {clearingToken ? 'Видалення...' : 'Підтвердити'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmClearToken(false);
                              setTokenMenuOpen(false);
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
            )}
          </div>
        </form>
      </StudioAccordionSection>

      <StudioAccordionSection
        title="Канал і знижка у «Прозі»"
        subtitle="Цільовий Telegram-канал, розмір знижки та режим webhook"
        icon={<Webhook className="w-4 h-4" />}
        badge={
          <span className="font-mono text-xs tabular-nums text-ink-muted dark:text-sandstone">
            −{Number(proseTelegramDiscountDraft) || 0}%
          </span>
        }
        isOpen={openSection === 'channel'}
        onToggle={() => toggleSection('channel')}
      >
        <form onSubmit={handleSaveChannelAndDiscount} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="sm:col-span-2">
              <label htmlFor="tg-channel-input" className={STUDIO_LABEL_CLASS}>
                Канал (@username, посилання t.me/... або ID -100...)
              </label>
              <input
                id="tg-channel-input"
                type="text"
                maxLength={200}
                value={channelInputDraft}
                onChange={(e) => setChannelInputDraft(e.target.value)}
                placeholder={health?.socialTelegramUrl || 'https://t.me/andriidankiv або @andriidankiv'}
                className={`${STUDIO_INPUT_CLASS} font-mono text-xs`}
              />
              <p className="text-xs text-ink-muted dark:text-sandstone mt-1">
                Якщо залишити порожнім, використовується Telegram із розділу «Контакти».
              </p>
            </div>

            <div>
              <label htmlFor="tg-discount-input" className={STUDIO_LABEL_CLASS}>
                Знижка у «Прозі» (0–90%)
              </label>
              <div className="flex items-center gap-2.5">
                <div className="relative w-24 shrink-0">
                  <input
                    id="tg-discount-input"
                    type="number"
                    min={0}
                    max={90}
                    step={1}
                    value={proseTelegramDiscountDraft}
                    onChange={(e) => setProseTelegramDiscountDraft(e.target.value)}
                    className={`${STUDIO_INPUT_SM_CLASS} py-2 pr-7 font-mono tabular-nums`}
                  />
                  <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-mono text-ink-muted">
                    %
                  </span>
                </div>
                {Number(proseTelegramDiscountDraft) > 0 && (
                  <span className="text-xs font-mono tabular-nums text-pine-deep dark:text-silver whitespace-nowrap">
                    100 ₴ →{' '}
                    {getProseEffectivePriceUah(100, Number(proseTelegramDiscountDraft) || 0, true)} ₴
                  </span>
                )}
              </div>
              <p className="text-xs text-ink-muted dark:text-sandstone mt-1">
                Діє на платні твори після перевірки підписки.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <button
              type="submit"
              disabled={savingChannelSettings}
              className="btn-editorial-primary min-h-[40px] py-2 px-4 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingChannelSettings ? 'Збереження...' : 'Зберегти канал і знижку'}</span>
            </button>

            {health?.botConfigured && (
              <button
                type="button"
                onClick={() => void handleToggleWebhook(!health.webhookActive)}
                disabled={configuringWebhook}
                className="btn-editorial-secondary min-h-[40px] py-2 px-3.5 text-xs"
              >
                <Webhook className="w-3.5 h-3.5" />
                <span>
                  {configuringWebhook
                    ? 'Налаштування...'
                    : health.webhookActive
                      ? 'Вимкнути webhook'
                      : 'Підключити webhook'}
                </span>
              </button>
            )}
          </div>

          {health?.webhookActive && health.webhookUrl && (
            <p className="text-xs font-mono text-ink-muted dark:text-sandstone break-all">
              Webhook URL: {health.webhookUrl}
            </p>
          )}
        </form>
      </StudioAccordionSection>

      <StudioAccordionSection
        title="Як швидко підключити"
        subtitle="Коротка покрокова інструкція для запуску бота"
        icon={<HelpCircle className="w-4 h-4" />}
        isOpen={openSection === 'guide'}
        onToggle={() => toggleSection('guide')}
      >
        <div className="text-xs text-ink-muted dark:text-sandstone space-y-2 leading-relaxed">
          <p>1. Відкрийте @BotFather у Telegram, створіть бота командою /newbot та скопіюйте токен.</p>
          <p>2. Вставте токен у розділі «Токен Telegram-бота» вище й збережіть його.</p>
          <p>
            3. Додайте вашого бота адміністратором каналу {health?.channelLabel || ''}, щоб він міг перевіряти підписку читачів.
          </p>
        </div>
      </StudioAccordionSection>
    </div>
  );
}
