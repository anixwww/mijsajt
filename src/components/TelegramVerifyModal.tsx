import { CheckCircle2, ExternalLink, ShieldCheck, X } from 'lucide-react';
import { m } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TelegramSubscriptionState } from '../types.ts';

interface TelegramVerifyModalProps {
  isOpen: boolean;
  onClose: () => void;
  discountPercent: number;
  subscription: TelegramSubscriptionState;
  onVerified: (next: TelegramSubscriptionState) => void;
  onClearVerification?: () => void;
}

interface ChallengePayload {
  configured: boolean;
  code?: string;
  botUsername?: string;
  deepLinkUrl?: string;
  channelUrl: string;
  channelLabel: string;
  error?: string;
}

export function TelegramVerifyModal({
  isOpen,
  onClose,
  discountPercent,
  subscription,
  onVerified,
}: TelegramVerifyModalProps) {
  const [loadingChallenge, setLoadingChallenge] = useState(false);
  const [challenge, setChallenge] = useState<ChallengePayload | null>(null);
  const [checking, setChecking] = useState(false);
  const [statusNote, setStatusNote] = useState<{ kind: 'info' | 'error' | 'success'; text: string } | null>(null);
  const [botOpened, setBotOpened] = useState(false);
  const pollTimerRef = useRef<number | null>(null);

  const loadChallenge = useCallback(async () => {
    setLoadingChallenge(true);
    setStatusNote(null);
    setBotOpened(false);
    try {
      const res = await fetch('/api/telegram/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = (await res.json()) as ChallengePayload;
      setChallenge(data);
      if (!res.ok && data.error) {
        setStatusNote({ kind: 'error', text: data.error });
      }
    } catch {
      setStatusNote({
        kind: 'error',
        text: 'Помилка з’єднання із сервером.',
      });
    } finally {
      setLoadingChallenge(false);
    }
  }, []);

  const verifyCode = useCallback(
    async (silent = false) => {
      if (!challenge?.code) return;
      if (!silent) {
        setChecking(true);
        setStatusNote(null);
      }
      try {
        const res = await fetch('/api/telegram/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: challenge.code }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          status?: 'pending' | 'not_subscribed' | 'verified' | 'expired' | 'invalid';
          subscription?: TelegramSubscriptionState;
          error?: string;
        };

        if (data.status === 'verified' && data.subscription?.subscribed) {
          setStatusNote(null);
          onVerified(data.subscription);
          return;
        }

        if (data.status === 'not_subscribed') {
          setStatusNote({
            kind: 'error',
            text: data.error || 'Підписку на канал не знайдено.',
          });
          return;
        }

        if (data.status === 'expired' || data.status === 'invalid') {
          setStatusNote({
            kind: 'error',
            text: data.error || 'Код застарів. Оновіть код.',
          });
          setChallenge((prev) => (prev ? { ...prev, code: undefined, deepLinkUrl: undefined } : prev));
          return;
        }

        if (!silent && data.status === 'pending') {
          setStatusNote({
            kind: 'info',
            text: 'Запустіть бота в Telegram та натисніть «Start».',
          });
        }
      } catch {
        if (!silent) {
          setStatusNote({
            kind: 'error',
            text: 'Помилка перевірки. Спробуйте ще раз.',
          });
        }
      } finally {
        if (!silent) {
          setChecking(false);
        }
      }
    },
    [challenge?.code, onVerified]
  );

  useEffect(() => {
    if (!isOpen) return;
    setStatusNote(null);
    if (!subscription.subscribed) {
      void loadChallenge();
    }
  }, [isOpen, subscription.subscribed, loadChallenge]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || subscription.subscribed || !challenge?.configured || !challenge?.code) {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    const intervalMs = botOpened ? 2200 : 3500;
    pollTimerRef.current = window.setInterval(() => {
      void verifyCode(true);
    }, intervalMs);

    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [isOpen, subscription.subscribed, challenge?.configured, challenge?.code, botOpened, verifyCode]);

  if (!isOpen) return null;

  const channelUrl = subscription.channelUrl || challenge?.channelUrl || 'https://t.me/andriidankiv';
  const channelLabel = subscription.channelLabel || challenge?.channelLabel || '@andriidankiv';
  const subscriberHandle = subscription.telegramUser?.username
    ? `@${subscription.telegramUser.username}`
    : subscription.telegramUser?.firstName || 'Підписник';

  return (
    <m.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      className="fixed inset-0 z-50 bg-ink/55 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="tg-verify-modal-title"
    >
      <m.div
        initial={{ opacity: 0, scale: 0.98, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.98, y: 8 }}
        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm bg-paper dark:bg-night-panel rounded-2xl shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 bg-paper-warm dark:bg-night-card flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3
              id="tg-verify-modal-title"
              className="text-base font-semibold text-ink dark:text-cream-soft truncate"
            >
              Знижка −{discountPercent}% у Прозі
            </h3>
            <p className="text-xs text-ink-muted dark:text-sandstone truncate">
              {channelLabel}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Закрити"
            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-sand/60 dark:hover:bg-night-elevated transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          {subscription.subscribed ? (
            <div className="p-4 rounded-xl bg-[#ECF3EE] dark:bg-night-card space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-pine-deep dark:text-silver">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Підписку підтверджено</span>
              </div>
              <p className="text-xs text-[#344038] dark:text-[#D4D4D4]">
                {subscriberHandle} · знижка −{discountPercent}% активна
              </p>
            </div>
          ) : loadingChallenge ? (
            <div className="py-6 text-center text-xs text-ink-muted dark:text-sandstone">
              Завантаження...
            </div>
          ) : (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-white dark:bg-night-card flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-ink dark:text-cream-soft">
                    1. Підписка
                  </p>
                  <p className="text-[11px] text-ink-muted dark:text-sandstone truncate">
                    {channelLabel}
                  </p>
                </div>
                <a
                  href={channelUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-editorial-secondary min-h-[38px] px-3 py-1.5 text-xs shrink-0"
                >
                  <span>Підписатися</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>

              {challenge?.configured && challenge?.deepLinkUrl ? (
                <div className="p-3.5 rounded-xl bg-white dark:bg-night-card space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink dark:text-cream-soft">
                        2. Перевірка
                      </p>
                      <p className="text-[11px] text-ink-muted dark:text-sandstone truncate">
                        Бот @{challenge.botUsername}
                      </p>
                    </div>
                    <a
                      href={challenge.deepLinkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setBotOpened(true)}
                      className="btn-editorial-primary min-h-[38px] px-3.5 py-1.5 text-xs shrink-0"
                    >
                      <span>Підтвердити</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>

                  <div className="pt-1 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono text-ink-muted dark:text-stone-warm truncate">
                      {challenge.code}
                    </span>
                    <button
                      type="button"
                      onClick={() => void verifyCode(false)}
                      disabled={checking}
                      className="text-xs font-semibold text-pine dark:text-silver hover:underline underline-offset-4 cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      {checking ? 'Перевірка...' : 'Перевірити'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="p-3.5 rounded-xl bg-white dark:bg-night-card flex items-center gap-2 text-xs text-ink-muted dark:text-sandstone">
                  <ShieldCheck className="w-4 h-4 text-pine dark:text-silver shrink-0" />
                  <span>Перевірка тимчасово недоступна.</span>
                </div>
              )}

              {!challenge?.code && challenge?.configured !== false && !loadingChallenge && (
                <button
                  type="button"
                  onClick={() => void loadChallenge()}
                  className="btn-editorial-secondary w-full min-h-[38px] text-xs"
                >
                  Оновити код
                </button>
              )}
            </div>
          )}

          {statusNote && (
            <p
              role="status"
              className={`text-xs leading-relaxed ${
                statusNote.kind === 'success'
                  ? 'text-pine-deep dark:text-silver font-medium'
                  : statusNote.kind === 'error'
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-ink-muted dark:text-sandstone'
              }`}
            >
              {statusNote.text}
            </p>
          )}
        </div>
      </m.div>
    </m.div>
  );
}
