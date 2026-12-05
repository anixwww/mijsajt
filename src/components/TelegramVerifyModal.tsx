import { ArrowRight, CheckCircle2, ExternalLink, Loader2, RefreshCw, X } from 'lucide-react';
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
  const [step, setStep] = useState<1 | 2>(1);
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
          setStep(1);
          setStatusNote({
            kind: 'error',
            text: data.error || 'Підписку на канал не знайдено. Підпишіться й повторіть перевірку.',
          });
          return;
        }

        if (data.status === 'expired' || data.status === 'invalid') {
          setStatusNote({
            kind: 'error',
            text: data.error || 'Код застарів. Натисніть «Оновити код».',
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
    setStep(1);
    setBotOpened(false);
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
        className="w-full max-w-sm bg-paper dark:bg-night-panel rounded-2xl shadow-2xl overflow-hidden text-ink dark:text-cream"
      >
        <div className="px-5 py-4 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-3">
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
            className="w-9 h-9 rounded-lg inline-flex items-center justify-center text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-sand/60 dark:hover:bg-night-elevated transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {subscription.subscribed ? (
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 text-sm">
                <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
                <div className="space-y-1">
                  <p className="font-semibold text-ink dark:text-cream-soft">
                    Підписку підтверджено
                  </p>
                  <p className="text-xs text-ink-muted dark:text-sandstone-light leading-relaxed">
                    Знижка −{discountPercent}% автоматично застосовується до платних творів у Прозі.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                className="btn-editorial-primary w-full min-h-[44px] px-4 py-2.5 text-xs sm:text-sm justify-center"
              >
                Повернутися до Прози
              </button>
            </div>
          ) : loadingChallenge ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-ink-muted dark:text-sandstone">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Підготовка перевірки...</span>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Simple 2-step navigation */}
              <div
                role="tablist"
                aria-label="Кроки підтвердження Telegram"
                className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-paper-sand dark:bg-night-card"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={step === 1}
                  onClick={() => setStep(1)}
                  className={`min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs transition-colors whitespace-nowrap cursor-pointer ${
                    step === 1
                      ? 'bg-ink dark:bg-cream text-white dark:text-night font-semibold'
                      : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream font-medium'
                  }`}
                >
                  1. Канал
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={step === 2}
                  onClick={() => setStep(2)}
                  className={`min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs transition-colors whitespace-nowrap cursor-pointer ${
                    step === 2
                      ? 'bg-ink dark:bg-cream text-white dark:text-night font-semibold'
                      : 'text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream font-medium'
                  }`}
                >
                  2. Підтвердження
                </button>
              </div>

              {step === 1 ? (
                <div className="space-y-3.5">
                  <p className="text-xs sm:text-sm text-ink-muted dark:text-sandstone-light leading-relaxed">
                    Підпишіться на канал{' '}
                    <span className="font-medium text-ink dark:text-cream">{channelLabel}</span>,
                    щоб активувати знижку −{discountPercent}% у Прозі.
                  </p>

                  <a
                    href={channelUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setStep(2)}
                    className="btn-editorial-primary w-full min-h-[44px] px-4 py-2.5 text-xs sm:text-sm justify-center"
                  >
                    <span>Підписатися на канал</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>

                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="w-full min-h-[36px] inline-flex items-center justify-center gap-1.5 text-xs font-medium text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream transition-colors cursor-pointer"
                  >
                    <span>Я вже підписаний(-а)</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <div className="space-y-3.5">
                  <p className="text-xs sm:text-sm text-ink-muted dark:text-sandstone-light leading-relaxed">
                    {botOpened
                      ? 'Натисніть «Start» у боті Telegram — сайт перевіряє підписку автоматично.'
                      : 'Відкрийте бота та натисніть «Start», щоб ми підтвердили підписку.'}
                  </p>

                  {challenge?.configured && challenge?.deepLinkUrl && !botOpened ? (
                    <a
                      href={challenge.deepLinkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setBotOpened(true)}
                      className="btn-editorial-primary w-full min-h-[44px] px-4 py-2.5 text-xs sm:text-sm justify-center"
                    >
                      <span>Відкрити бота в Telegram</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        if (challenge?.code) {
                          void verifyCode(false);
                        } else {
                          void loadChallenge();
                        }
                      }}
                      disabled={checking || loadingChallenge}
                      className="btn-editorial-primary w-full min-h-[44px] px-4 py-2.5 text-xs sm:text-sm justify-center disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                      <span>
                        {checking
                          ? 'Перевірка...'
                          : challenge?.code
                            ? 'Перевірити підписку'
                            : 'Отримати код'}
                      </span>
                    </button>
                  )}

                  <div className="flex items-center justify-between gap-3 pt-0.5 text-xs">
                    {challenge?.deepLinkUrl && botOpened ? (
                      <a
                        href={challenge.deepLinkUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream transition-colors"
                      >
                        <span>Відкрити бота ще раз</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setStep(1)}
                        className="text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream transition-colors cursor-pointer"
                      >
                        ← До каналу
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void loadChallenge()}
                      disabled={loadingChallenge}
                      className="text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Оновити код
                    </button>
                  </div>
                </div>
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
