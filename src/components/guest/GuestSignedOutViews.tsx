import { memo } from 'react';
import { ArrowLeft, User, UserX } from 'lucide-react';
import type { RememberedGuestHint } from '../../types.ts';
import { PinPad } from '../PinPad.tsx';
import { GoogleLogoIcon, maskEmailForHint } from './guestHelpers.tsx';

interface GuestSignedOutViewsProps {
  isOpen: boolean;
  rememberedGuest: RememberedGuestHint | null;
  forceGoogleView: boolean;
  showRememberedPinLogin: boolean;
  showRememberedGoogleResume: boolean;
  loadingAction: null | 'google' | 'pin';
  loginPin: string;
  loginPinErrorTick: number;
  pinLockedUntilMs: number | null;
  onChangeLoginPin: (value: string) => void;
  onCompletePinLogin: (completedPin: string) => void;
  onGoogleLogin: (options?: { loginHint?: string; selectAccount?: boolean }) => void;
  onSetForceGoogleView: (value: boolean) => void;
  onClearError: () => void;
  onForgetRemembered?: () => void;
}

export const GuestSignedOutViews = memo(function GuestSignedOutViews({
  isOpen,
  rememberedGuest,
  forceGoogleView,
  showRememberedPinLogin,
  showRememberedGoogleResume,
  loadingAction,
  loginPin,
  loginPinErrorTick,
  pinLockedUntilMs,
  onChangeLoginPin,
  onCompletePinLogin,
  onGoogleLogin,
  onSetForceGoogleView,
  onClearError,
  onForgetRemembered,
}: GuestSignedOutViewsProps) {
  if (showRememberedPinLogin && rememberedGuest) {
    return (
      <div className="space-y-5 pt-1">
        <div className="flex flex-col items-center text-center gap-2">
          {rememberedGuest.photoUrl ? (
            <img
              src={rememberedGuest.photoUrl}
              alt={rememberedGuest.displayName}
              width={56}
              height={56}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="w-14 h-14 rounded-full object-cover shadow-xs"
            />
          ) : (
            <span className="w-14 h-14 rounded-full bg-paper-warm dark:bg-night-hover inline-flex items-center justify-center text-ink-muted dark:text-parchment">
              <User className="w-6 h-6" />
            </span>
          )}
          <div className="space-y-0.5 max-w-full">
            <p className="text-sm font-semibold text-ink dark:text-cream truncate">
              {rememberedGuest.displayName}
            </p>
            {rememberedGuest.email && (
              <p className="text-xs text-ink-muted dark:text-parchment truncate">
                {maskEmailForHint(rememberedGuest.email)}
              </p>
            )}
          </div>
          <p className="text-xs text-ink-muted dark:text-parchment pt-1">
            {loadingAction === 'pin' ? 'Перевіряємо ПІН-код...' : 'Введіть 6 цифр для швидкого входу'}
          </p>
        </div>

        <PinPad
          value={loginPin}
          onChange={onChangeLoginPin}
          onComplete={onCompletePinLogin}
          loading={loadingAction === 'pin'}
          disabled={loadingAction === 'google' || Boolean(pinLockedUntilMs && Date.now() < pinLockedUntilMs)}
          errorTrigger={loginPinErrorTick}
          keyboardActive={isOpen && showRememberedPinLogin}
          leftActionLabel="Google"
          onLeftAction={() => {
            onClearError();
            onSetForceGoogleView(true);
            onGoogleLogin({ selectAccount: true });
          }}
        />

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-black/5 dark:border-white/10 text-xs">
          <button
            type="button"
            disabled={loadingAction !== null}
            onClick={() => {
              onClearError();
              onSetForceGoogleView(true);
            }}
            className="text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream transition-colors cursor-pointer"
          >
            Увійти через Google
          </button>
          {onForgetRemembered && (
            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => {
                onClearError();
                onChangeLoginPin('');
                onForgetRemembered();
              }}
              className="inline-flex items-center gap-1 text-ink-muted dark:text-parchment hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
            >
              <UserX className="w-3.5 h-3.5" />
              <span>Інший акаунт</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  if (showRememberedGoogleResume && rememberedGuest) {
    return (
      <div className="space-y-4 pt-1">
        <div className="flex items-center gap-3 p-3 bg-white dark:bg-night-card rounded-xl">
          {rememberedGuest.photoUrl ? (
            <img
              src={rememberedGuest.photoUrl}
              alt={rememberedGuest.displayName}
              width={40}
              height={40}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="w-10 h-10 rounded-full object-cover shrink-0"
            />
          ) : (
            <span className="w-10 h-10 rounded-full bg-paper-warm dark:bg-night-elevated inline-flex items-center justify-center text-ink-muted dark:text-parchment shrink-0">
              <User className="w-4 h-4" />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-xs text-ink-muted dark:text-parchment">З поверненням</p>
            <p className="text-xs font-semibold text-ink dark:text-cream truncate">
              {rememberedGuest.displayName}
            </p>
            {rememberedGuest.email && (
              <p className="text-xs text-ink-muted dark:text-parchment truncate">
                {maskEmailForHint(rememberedGuest.email)}
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={loadingAction !== null}
          onClick={() =>
            onGoogleLogin({
              loginHint: rememberedGuest.email,
              selectAccount: false,
            })
          }
          className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-3 rounded-xl bg-white dark:bg-night-card hover:bg-paper-warm dark:hover:bg-night-elevated shadow-xs text-xs font-medium text-ink dark:text-cream transition-colors cursor-pointer disabled:opacity-55"
        >
          <GoogleLogoIcon />
          <span>
            {loadingAction === 'google' ? 'Підключення...' : 'Продовжити через Google'}
          </span>
        </button>

        {onForgetRemembered && (
          <div className="pt-1 text-right">
            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => {
                onClearError();
                onForgetRemembered();
              }}
              className="text-xs text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream cursor-pointer"
            >
              Увійти в інший акаунт
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4 pt-1">
      {rememberedGuest && forceGoogleView && (
        <button
          type="button"
          onClick={() => {
            onClearError();
            onSetForceGoogleView(false);
          }}
          className="inline-flex items-center gap-1.5 text-xs text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Назад до швидкого входу ({rememberedGuest.displayName})</span>
        </button>
      )}

      <button
        type="button"
        disabled={loadingAction !== null}
        onClick={() => onGoogleLogin({ selectAccount: true })}
        className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-3 rounded-xl bg-white dark:bg-night-card hover:bg-paper-warm dark:hover:bg-night-elevated shadow-xs text-xs font-medium text-ink dark:text-cream transition-colors cursor-pointer disabled:opacity-55"
      >
        <GoogleLogoIcon />
        <span>
          {loadingAction === 'google' ? 'Підключення...' : 'Увійти через Google'}
        </span>
      </button>
    </div>
  );
});
