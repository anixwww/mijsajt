import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  Lock,
  RefreshCw,
  Send,
  UserCheck,
} from 'lucide-react';
import type { Dispatch, FormEvent, SetStateAction } from 'react';
import {
  getProseDiscountCalculation,
  type GuestUser,
  type ProseChapter,
  type ProseWork,
} from '../../types.ts';
import { trackClick } from '../../utils/analytics.ts';
import { buildMonobankJarPayUrl } from '../../utils/paymentCrypto.ts';
import {
  clearPendingProseInvoice,
  type PendingProseInvoice,
  type PendingProseJarIntent,
} from '../../utils/pendingPayments.ts';
import { formatFileSize, type PaywallView } from './proseHelpers.ts';

export interface ProsePaywallPanelProps {
  activeWork: ProseWork;
  activeChapters: ProseChapter[];
  activeWorkAuthorizedOnly: boolean;
  activeWorkBasePrice: number;
  activeWorkEffectivePrice: number;
  activeWorkAppliedDiscountPercent: number;
  activeWorkHasDiscount: boolean;
  activeWorkAppliedSource: ReturnType<typeof getProseDiscountCalculation>['appliedSource'];
  activeWorkPotentialTgPrice: number;
  activeWorkPotentialGuestPrice: number;
  proseAuthDiscountPercent: number;
  proseTelegramDiscountPercent: number;
  isTelegramSubscribed: boolean;
  guestUser: GuestUser | null;
  paywallView: PaywallView;
  setPaywallView: Dispatch<SetStateAction<PaywallView>>;
  buyerName: string;
  setBuyerName: Dispatch<SetStateAction<string>>;
  buyerEmail: string;
  setBuyerEmail: Dispatch<SetStateAction<string>>;
  submittingPayment: boolean;
  paymentError: string | null;
  setPaymentError: Dispatch<SetStateAction<string | null>>;
  hasMonobankJar: boolean;
  monobankAcquiringEnabled: boolean;
  pendingProseJarIntent: PendingProseJarIntent | null;
  setPendingProseJarIntent: Dispatch<SetStateAction<PendingProseJarIntent | null>>;
  clearStoredProseJarIntent: () => void | Promise<void>;
  cancellingProseJar?: boolean;
  pendingMonobankInvoice: PendingProseInvoice | null;
  setPendingMonobankInvoice: Dispatch<SetStateAction<PendingProseInvoice | null>>;
  copiedJarLink: boolean;
  setCopiedJarLink: Dispatch<SetStateAction<boolean>>;
  checkingMonobankStatus: boolean;
  checkMonobankJarProseStatus: (
    work: ProseWork,
    intentId: string,
    options?: { manual?: boolean; checkToken?: string }
  ) => Promise<void>;
  checkMonobankInvoiceStatus: (
    work: ProseWork,
    invoiceId: string,
    options?: { manual?: boolean }
  ) => Promise<void>;
  handlePurchaseProse: (e: FormEvent) => Promise<void>;
  onOpenTelegramModal?: () => void;
  onOpenAuthModal: () => void;
}

export function ProsePaywallPanel({
  activeWork,
  activeChapters,
  activeWorkAuthorizedOnly,
  activeWorkBasePrice,
  activeWorkEffectivePrice,
  activeWorkAppliedDiscountPercent,
  activeWorkHasDiscount,
  activeWorkAppliedSource,
  activeWorkPotentialTgPrice,
  activeWorkPotentialGuestPrice,
  proseAuthDiscountPercent,
  proseTelegramDiscountPercent,
  isTelegramSubscribed,
  guestUser,
  paywallView,
  setPaywallView,
  buyerName,
  setBuyerName,
  buyerEmail,
  setBuyerEmail,
  submittingPayment,
  paymentError,
  setPaymentError,
  hasMonobankJar,
  monobankAcquiringEnabled,
  pendingProseJarIntent,
  clearStoredProseJarIntent,
  cancellingProseJar = false,
  pendingMonobankInvoice,
  setPendingMonobankInvoice,
  copiedJarLink,
  setCopiedJarLink,
  checkingMonobankStatus,
  checkMonobankJarProseStatus,
  checkMonobankInvoiceStatus,
  handlePurchaseProse,
  onOpenTelegramModal,
  onOpenAuthModal,
}: ProsePaywallPanelProps) {
  const hasPendingJar = Boolean(pendingProseJarIntent && pendingProseJarIntent.workId === activeWork.id);
  const hasPendingInvoice = Boolean(pendingMonobankInvoice && pendingMonobankInvoice.workId === activeWork.id);

  const canClaimTgDiscount =
    !isTelegramSubscribed &&
    proseTelegramDiscountPercent > 0 &&
    Boolean(onOpenTelegramModal) &&
    activeWorkPotentialTgPrice < activeWorkEffectivePrice;

  const canClaimAuthDiscount =
    !guestUser &&
    proseAuthDiscountPercent > 0 &&
    activeWorkPotentialGuestPrice < activeWorkEffectivePrice;

  const showDiscountNavigator =
    proseTelegramDiscountPercent > 0 || proseAuthDiscountPercent > 0;

  const prefillBuyerFromGuest = () => {
    if (!guestUser) return;
    if (!buyerName.trim() && guestUser.displayName) {
      setBuyerName(guestUser.displayName);
    }
    if (!buyerEmail.trim() && guestUser.email) {
      setBuyerEmail(guestUser.email);
    }
  };

  const scopeSummary =
    activeChapters.length > 0
      ? `${activeWork.pages} стор. · ${activeChapters.length + 1} розд. у теці`
      : activeWork.hasPdf
        ? `${activeWork.pages} стор. · PDF${
            activeWork.pdfFileSize ? ` (${formatFileSize(activeWork.pdfFileSize)})` : ''
          }`
        : `${activeWork.pages} стор. · повний текст`;

  return (
    <div className="mt-6 pt-6 border-t border-black/[0.08] dark:border-white/[0.08]">
      {activeWorkAuthorizedOnly ? (
        <div className="space-y-5">
          <div className="space-y-1.5">
            <h4 className="font-serif text-2xl sm:text-3xl font-semibold text-ink dark:text-cream flex items-center gap-2">
              <UserCheck className="w-5 h-5 text-pine dark:text-silver shrink-0" />
              <span>Читати повністю після входу</span>
            </h4>
            <p className="text-sm text-ink-muted dark:text-sandstone-light leading-relaxed">
              Твір ({activeWork.pages} стор.) безкоштовний для авторизованих читачів. Увійдіть — і текст
              {activeWork.hasPdf ? ' та PDF' : ''} відкриються одразу тут.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              trackClick(
                `prose_auth_gate:${activeWork.id}`,
                `Вхід для читання прози: «${activeWork.title}»`,
                'action'
              );
              onOpenAuthModal();
            }}
            className="btn-editorial-primary w-full sm:w-auto min-h-[46px] px-6 py-3 text-sm"
          >
            <UserCheck className="w-4 h-4" />
            <span>Увійти та читати безкоштовно</span>
          </button>
        </div>
      ) : hasPendingJar && pendingProseJarIntent ? (
        (() => {
          const jarPayUrl = buildMonobankJarPayUrl(
            pendingProseJarIntent.jarUrl,
            pendingProseJarIntent.amountUah,
            `Проза: ${activeWork.title} (${pendingProseJarIntent.orderCode})`
          );
          return (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={cancellingProseJar}
                  onClick={() => {
                    void Promise.resolve(clearStoredProseJarIntent()).then(() => {
                      setCopiedJarLink(false);
                      setPaymentError(null);
                    });
                  }}
                  className="inline-flex items-center gap-1.5 min-h-[38px] -ml-1.5 px-2 text-xs font-medium text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-white rounded-lg transition-colors cursor-pointer disabled:opacity-55 whitespace-nowrap shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>{cancellingProseJar ? 'Скасування...' : 'Змінити дані'}</span>
                </button>

                <div className="flex items-center gap-2 text-xs text-ink-muted dark:text-sandstone-light font-mono tabular-nums">
                  <span>Монобанк</span>
                  {pendingProseJarIntent.orderCode && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>#{pendingProseJarIntent.orderCode}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-ink dark:text-cream">
                    {pendingProseJarIntent.amountUah} ₴
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <h4 className="font-serif text-xl sm:text-2xl font-semibold text-ink dark:text-cream">
                  Завершіть оплату в Монобанку
                </h4>
                <p className="text-xs sm:text-sm text-ink-muted dark:text-sandstone-light leading-relaxed">
                  Суму{' '}
                  <strong className="text-ink dark:text-cream font-mono tabular-nums">
                    {pendingProseJarIntent.amountUah} ₴
                  </strong>{' '}
                  вже підставлено. Щойно переказ надійде, твір відкриється автоматично.
                </p>

                {pendingProseJarIntent.minAmountAdjusted &&
                  typeof pendingProseJarIntent.discountedPriceUah === 'number' && (
                    <p className="text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                      Мінімальне поповнення Банки —{' '}
                      <strong className="font-mono tabular-nums">
                        {pendingProseJarIntent.jarMinAmountUah || pendingProseJarIntent.amountUah} ₴
                      </strong>{' '}
                      (ціна твору зі знижкою — {pendingProseJarIntent.discountedPriceUah} ₴).
                    </p>
                  )}

                {pendingProseJarIntent.statusText && (
                  <p className="text-xs font-medium text-pine dark:text-silver" role="status">
                    {pendingProseJarIntent.statusText}
                  </p>
                )}
              </div>

              <a
                href={jarPayUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-editorial-primary w-full min-h-[48px] px-6 py-3 text-sm justify-center tabular-nums"
              >
                <span>Відкрити Монобанк · {pendingProseJarIntent.amountUah} ₴</span>
                <ExternalLink className="w-4 h-4 shrink-0" />
              </a>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  disabled={checkingMonobankStatus}
                  onClick={() =>
                    checkMonobankJarProseStatus(activeWork, pendingProseJarIntent.intentId, {
                      manual: true,
                      checkToken: pendingProseJarIntent.checkToken,
                    })
                  }
                  className="inline-flex items-center gap-1.5 min-h-[36px] text-xs font-medium text-ink dark:text-cream hover:text-pine dark:hover:text-silver transition-colors cursor-pointer disabled:opacity-55 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingMonobankStatus ? 'animate-spin' : ''}`} />
                  <span>{checkingMonobankStatus ? 'Перевірка...' : 'Я вже оплатив(ла)'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (jarPayUrl && navigator.clipboard?.writeText) {
                      void navigator.clipboard.writeText(jarPayUrl).then(() => {
                        setCopiedJarLink(true);
                        window.setTimeout(() => setCopiedJarLink(false), 2500);
                      });
                    }
                  }}
                  className="inline-flex items-center gap-1.5 min-h-[36px] text-xs text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream transition-colors cursor-pointer whitespace-nowrap"
                >
                  {copiedJarLink ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-silver" />
                      <span>Посилання скопійовано</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Скопіювати посилання</span>
                    </>
                  )}
                </button>
              </div>

              {paymentError && (
                <p className="text-xs text-rose-700 dark:text-rose-400 font-medium" role="alert">
                  {paymentError}
                </p>
              )}
            </div>
          );
        })()
      ) : hasPendingInvoice && pendingMonobankInvoice ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                clearPendingProseInvoice();
                setPendingMonobankInvoice(null);
                setPaymentError(null);
              }}
              className="inline-flex items-center gap-1.5 min-h-[38px] -ml-1.5 px-2 text-xs font-medium text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-white rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Змінити дані</span>
            </button>

            <div className="flex items-center gap-2 text-xs text-ink-muted dark:text-sandstone-light font-mono tabular-nums">
              <span>Монобанк</span>
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-ink dark:text-cream">
                {pendingMonobankInvoice.amountUah} ₴
              </span>
            </div>
          </div>

          <div className="space-y-2">
            <h4 className="font-serif text-xl sm:text-2xl font-semibold text-ink dark:text-cream">
              Рахунок Монобанк готовий
            </h4>
            <p className="text-xs sm:text-sm text-ink-muted dark:text-sandstone-light leading-relaxed">
              Перейдіть до оплати в Монобанку — після підтвердження текст відкриється автоматично.
            </p>
            {pendingMonobankInvoice.statusText && (
              <p className="text-xs font-medium text-pine dark:text-silver" role="status">
                {pendingMonobankInvoice.statusText}
              </p>
            )}
          </div>

          <a
            href={pendingMonobankInvoice.pageUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-editorial-primary w-full min-h-[48px] px-6 py-3 text-sm justify-center tabular-nums"
          >
            <span>Відкрити оплату Монобанк · {pendingMonobankInvoice.amountUah} ₴</span>
            <ExternalLink className="w-4 h-4 shrink-0" />
          </a>

          <div className="flex items-center justify-start pt-1">
            <button
              type="button"
              disabled={checkingMonobankStatus}
              onClick={() =>
                checkMonobankInvoiceStatus(activeWork, pendingMonobankInvoice.invoiceId, {
                  manual: true,
                })
              }
              className="inline-flex items-center gap-1.5 min-h-[36px] text-xs font-medium text-ink dark:text-cream hover:text-pine dark:hover:text-silver transition-colors cursor-pointer disabled:opacity-55 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingMonobankStatus ? 'animate-spin' : ''}`} />
              <span>{checkingMonobankStatus ? 'Перевірка...' : 'Я вже оплатив(ла)'}</span>
            </button>
          </div>

          {paymentError && (
            <p className="text-xs text-rose-700 dark:text-rose-400 font-medium" role="alert">
              {paymentError}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {paywallView === 'offer' ? (
            <div className="space-y-5">
              <div className="space-y-1">
                <h4 className="font-serif text-2xl sm:text-3xl font-semibold text-ink dark:text-cream">
                  Продовжити читання
                </h4>
                <p className="text-xs sm:text-sm text-ink-muted dark:text-sandstone-light tabular-nums">
                  {scopeSummary}
                </p>
              </div>

              {showDiscountNavigator && (
                <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08] border-y border-black/[0.06] dark:border-white/[0.08]">
                  {proseTelegramDiscountPercent > 0 &&
                    (isTelegramSubscribed ? (
                      <div className="py-3 flex items-center justify-between gap-3 text-xs sm:text-sm">
                        <span className="inline-flex items-center gap-2 text-ink dark:text-cream font-medium min-w-0">
                          <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <span className="truncate">Підписку Telegram підтверджено</span>
                        </span>
                        <span className="font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
                          −{proseTelegramDiscountPercent}%
                        </span>
                      </div>
                    ) : (
                      canClaimTgDiscount && (
                        <button
                          type="button"
                          onClick={onOpenTelegramModal}
                          className="w-full py-3 min-h-[48px] flex items-center justify-between gap-3 text-left group cursor-pointer transition-colors hover:text-pine dark:hover:text-white"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Send className="w-4 h-4 text-pine dark:text-silver shrink-0" />
                            <div className="min-w-0">
                              <p className="text-xs sm:text-sm font-medium text-ink dark:text-cream truncate">
                                Знижка для підписників Telegram
                              </p>
                              <p className="text-[11px] text-ink-muted dark:text-sandstone-light font-mono tabular-nums">
                                {activeWorkPotentialTgPrice} ₴ замість {activeWorkBasePrice} ₴
                              </p>
                            </div>
                          </div>
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-pine dark:text-silver whitespace-nowrap shrink-0">
                            <span>Підтвердити −{proseTelegramDiscountPercent}%</span>
                            <ChevronRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                          </span>
                        </button>
                      )
                    ))}

                  {proseAuthDiscountPercent > 0 &&
                    (guestUser ? (
                      (activeWorkAppliedSource === 'auth' || !isTelegramSubscribed) && (
                        <div className="py-3 flex items-center justify-between gap-3 text-xs sm:text-sm">
                          <span className="inline-flex items-center gap-2 text-ink dark:text-cream font-medium min-w-0">
                            <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            <span className="truncate">Знижка для акаунта активна</span>
                          </span>
                          <span className="font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
                            −{proseAuthDiscountPercent}%
                          </span>
                        </div>
                      )
                    ) : (
                      canClaimAuthDiscount && (
                        <button
                          type="button"
                          onClick={onOpenAuthModal}
                          className="w-full py-3 min-h-[48px] flex items-center justify-between gap-3 text-left group cursor-pointer transition-colors hover:text-pine dark:hover:text-white"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <UserCheck className="w-4 h-4 text-pine dark:text-silver shrink-0" />
                            <div className="min-w-0">
                              <p className="text-xs sm:text-sm font-medium text-ink dark:text-cream truncate">
                                Знижка через вхід в акаунт
                              </p>
                              <p className="text-[11px] text-ink-muted dark:text-sandstone-light font-mono tabular-nums">
                                {activeWorkPotentialGuestPrice} ₴ замість {activeWorkBasePrice} ₴
                              </p>
                            </div>
                          </div>
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-pine dark:text-silver whitespace-nowrap shrink-0">
                            <span>Увійти −{proseAuthDiscountPercent}%</span>
                            <ChevronRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                          </span>
                        </button>
                      )
                    ))}
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  trackClick(
                    `prose_unlock_start:${activeWork.id}`,
                    `Початок придбання прози: «${activeWork.title}»`,
                    'store'
                  );
                  prefillBuyerFromGuest();
                  setPaywallView('checkout');
                  setPaymentError(null);
                }}
                className="btn-editorial-primary w-full min-h-[48px] px-6 py-3 text-sm justify-center tabular-nums"
              >
                <span>
                  {activeWorkHasDiscount
                    ? `Читати повністю · ${activeWorkEffectivePrice} ₴`
                    : `Читати повністю · ${activeWorkBasePrice} ₴`}
                </span>
                {activeWorkHasDiscount && (
                  <span className="line-through opacity-70 text-xs">{activeWorkBasePrice} ₴</span>
                )}
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>
            </div>
          ) : (
            <form onSubmit={handlePurchaseProse} className="space-y-4">
              {canClaimTgDiscount && (
                <button
                  type="button"
                  onClick={onOpenTelegramModal}
                  className="w-full py-2.5 px-3 rounded-xl bg-paper-warm dark:bg-night-card flex items-center justify-between gap-2 text-left text-xs hover:bg-paper-sand dark:hover:bg-night-elevated transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2 text-ink dark:text-cream min-w-0">
                    <Send className="w-3.5 h-3.5 text-pine dark:text-silver shrink-0" />
                    <span className="truncate">
                      Отримайте −{proseTelegramDiscountPercent}% ({activeWorkPotentialTgPrice} ₴) за підписку на Telegram
                    </span>
                  </span>
                  <ChevronRight className="w-4 h-4 text-ink-muted dark:text-sandstone shrink-0" />
                </button>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPaywallView('offer');
                    setPaymentError(null);
                  }}
                  className="inline-flex items-center gap-1.5 min-h-[36px] -ml-1.5 px-2 text-xs font-medium text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-white rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Назад до знижок</span>
                </button>

                <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-ink-muted dark:text-sandstone-light">
                  <Lock className="w-3 h-3" />
                  <span>
                    {!monobankAcquiringEnabled && hasMonobankJar ? 'Монобанк · Банка' : 'Монобанк'}
                  </span>
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="prose-buyer-name"
                    className="block text-xs font-medium text-ink-muted dark:text-sandstone-light mb-1.5"
                  >
                    Ім’я та прізвище
                  </label>
                  <input
                    id="prose-buyer-name"
                    type="text"
                    required
                    autoComplete="name"
                    value={buyerName}
                    onChange={(e) => setBuyerName(e.target.value)}
                    placeholder="Олена Ковальчук"
                    className="input-editorial min-h-[44px]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="prose-buyer-email"
                    className="block text-xs font-medium text-ink-muted dark:text-sandstone-light mb-1.5"
                  >
                    Email для доступу й квитанції
                  </label>
                  <input
                    id="prose-buyer-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={buyerEmail}
                    onChange={(e) => setBuyerEmail(e.target.value)}
                    placeholder="reader@example.com"
                    className="input-editorial min-h-[44px]"
                  />
                </div>
              </div>

              {paymentError && (
                <p className="text-xs text-rose-700 dark:text-rose-400 font-medium" role="alert">
                  {paymentError}
                </p>
              )}

              {!hasMonobankJar && !monobankAcquiringEnabled && (
                <p className="text-xs text-amber-800 dark:text-amber-300 font-medium" role="status">
                  Оплату через Монобанк наразі не налаштовано.
                </p>
              )}

              <button
                type="submit"
                disabled={submittingPayment || (!hasMonobankJar && !monobankAcquiringEnabled)}
                className="btn-editorial-primary w-full min-h-[48px] px-6 py-3 text-sm justify-center tabular-nums"
              >
                <span>
                  {submittingPayment
                    ? 'Підготовка оплати...'
                    : `Перейти до оплати · ${activeWorkEffectivePrice} ₴`}
                </span>
              </button>

              {activeWorkHasDiscount && activeWorkAppliedSource === 'telegram' && (
                <p className="text-[11px] text-center text-ink-muted dark:text-sandstone-light tabular-nums">
                  Застосовано знижку Telegram −{activeWorkAppliedDiscountPercent}% (заощаджено{' '}
                  {activeWorkBasePrice - activeWorkEffectivePrice} ₴)
                </p>
              )}
            </form>
          )}
        </div>
      )}
    </div>
  );
}
