import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react';
import { RotateCcw, X } from 'lucide-react';

export type ErrorBoundaryVariant = 'root' | 'section' | 'modal' | 'inline';

interface ErrorBoundaryProps {
  children: ReactNode;
  variant?: ErrorBoundaryVariant;
  message?: string;
  onReset?: () => void;
  onCloseModal?: () => void;
  resetKeys?: readonly unknown[];
}

interface ErrorBoundaryState {
  hasError: boolean;
  retryKey: number;
}

function areResetKeysEqual(
  prevKeys: readonly unknown[] | undefined,
  nextKeys: readonly unknown[] | undefined
): boolean {
  if (prevKeys === nextKeys) return true;
  if (!prevKeys || !nextKeys || prevKeys.length !== nextKeys.length) return false;
  for (let i = 0; i < prevKeys.length; i += 1) {
    if (!Object.is(prevKeys[i], nextKeys[i])) return false;
  }
  return true;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    retryKey: 0,
  };

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (
      this.state.hasError &&
      this.props.resetKeys &&
      !areResetKeysEqual(prevProps.resetKeys, this.props.resetKeys)
    ) {
      this.setState((prev) => ({
        hasError: false,
        retryKey: prev.retryKey + 1,
      }));
    }
  }

  handleRetry = (): void => {
    this.props.onReset?.();
    this.setState((prev) => ({
      hasError: false,
      retryKey: prev.retryKey + 1,
    }));
  };

  render(): ReactNode {
    const { hasError, retryKey } = this.state;
    const {
      children,
      variant = 'section',
      message = 'Не вдалося завантажити цей розділ.',
      onCloseModal,
    } = this.props;

    if (!hasError) {
      return <Fragment key={retryKey}>{children}</Fragment>;
    }

    if (variant === 'root') {
      return (
        <div
          role="alert"
          className="min-h-screen w-full flex items-center justify-center p-6 hero-pine-bg text-ink dark:text-cream"
        >
          <div className="max-w-md w-full rounded-2xl bg-paper dark:bg-night-panel border border-black/10 dark:border-white/10 p-6 text-center shadow-2xl space-y-4">
            <p className="text-sm leading-relaxed text-ink dark:text-cream">{message}</p>
            <button
              type="button"
              onClick={this.handleRetry}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-pine hover:bg-pine-deep text-white text-xs sm:text-sm font-medium transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4 shrink-0" />
              <span>Спробувати знову</span>
            </button>
          </div>
        </div>
      );
    }

    if (variant === 'modal') {
      return (
        <div
          role="dialog"
          aria-modal="true"
          onClick={onCloseModal}
          className="fixed inset-0 z-[75] bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            role="alert"
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-sm w-full rounded-2xl bg-paper dark:bg-night-panel border border-black/10 dark:border-white/10 p-6 text-center shadow-2xl space-y-4 text-ink dark:text-cream"
          >
            {onCloseModal && (
              <button
                type="button"
                onClick={onCloseModal}
                aria-label="Закрити"
                className="absolute top-3 right-3 w-8 h-8 inline-flex items-center justify-center rounded-lg text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-elevated transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            <p className="text-sm leading-relaxed text-ink dark:text-cream pr-4">{message}</p>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={this.handleRetry}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-pine hover:bg-pine-deep text-white text-xs sm:text-sm font-medium transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span>Спробувати знову</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (variant === 'inline') {
      return (
        <div
          role="alert"
          className="rounded-xl bg-paper/80 dark:bg-night-panel/80 border border-black/10 dark:border-white/10 px-4 py-3 text-center space-y-2.5 text-ink dark:text-cream"
        >
          <p className="text-xs sm:text-sm text-ink-muted dark:text-parchment">{message}</p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-pine hover:bg-pine-deep text-white text-xs font-medium transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>Спробувати знову</span>
          </button>
        </div>
      );
    }

    return (
      <div
        role="alert"
        className="w-full max-w-md mx-auto my-8 rounded-2xl bg-paper dark:bg-night-panel border border-black/10 dark:border-white/10 p-6 text-center shadow-lg space-y-4 text-ink dark:text-cream"
      >
        <p className="text-sm leading-relaxed text-ink dark:text-cream">{message}</p>
        <button
          type="button"
          onClick={this.handleRetry}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-pine hover:bg-pine-deep text-white text-xs sm:text-sm font-medium transition-colors cursor-pointer"
        >
          <RotateCcw className="w-4 h-4 shrink-0" />
          <span>Спробувати знову</span>
        </button>
      </div>
    );
  }
}
