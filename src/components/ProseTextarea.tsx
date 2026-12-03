import { Maximize2, Minimize2, X } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { countPagesForText, countProseWords } from '../utils/prosePagination.ts';

interface ProseTextareaProps {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  label?: string;
  required?: boolean;
  maxLength?: number;
  minLength?: number;
  rows?: number;
  placeholder?: string;
  minHeightClass?: string;
  className?: string;
  statsMode?: 'pages' | 'chars' | 'none';
  canExpandFullscreen?: boolean;
  headerActions?: ReactNode;
  helperText?: string;
  fullscreenTitle?: string;
}

export function ProseTextarea({
  value,
  onChange,
  id,
  label,
  required,
  maxLength,
  minLength,
  rows = 10,
  placeholder,
  minHeightClass = 'min-h-[240px]',
  className = '',
  statsMode = 'pages',
  canExpandFullscreen = true,
  headerActions,
  helperText,
  fullscreenTitle,
}: ProseTextareaProps) {
  const autoId = useId();
  const fieldId = id || autoId;
  const [isFullscreen, setIsFullscreen] = useState(false);
  const fullscreenRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const timer = window.setTimeout(() => {
      const el = fullscreenRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    }, 10);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsFullscreen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isFullscreen]);

  const words = statsMode !== 'none' ? countProseWords(value) : 0;
  const pages = statsMode === 'pages' ? (value.trim() ? Math.max(1, countPagesForText(value)) : 0) : 0;
  const chars = value.length;

  const statsLabel =
    statsMode === 'pages'
      ? `${words.toLocaleString('uk-UA')} слів · ~${pages} стор.`
      : statsMode === 'chars'
        ? `${words.toLocaleString('uk-UA')} слів · ${chars.toLocaleString('uk-UA')} симв.`
        : null;

  const textareaBaseClass =
    'w-full px-4 py-3 text-sm sm:text-[15px] leading-[1.7] bg-paper-warm dark:bg-night-deep rounded-xl text-ink dark:text-cream-soft placeholder:text-ink-subtle dark:placeholder:text-ink-subtle whitespace-pre-wrap break-words resize-y focus:bg-paper dark:focus:bg-night-elevated focus:outline-none focus:ring-1 focus:ring-pine/30 dark:focus:ring-silver/30 transition-colors';

  return (
    <div>
      {(label || headerActions || statsLabel || canExpandFullscreen) && (
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
          {label ? (
            <label
              htmlFor={fieldId}
              className="text-xs font-medium text-ink-muted dark:text-sandstone"
            >
              {label}
            </label>
          ) : (
            <span />
          )}

          <div className="flex flex-wrap items-center gap-2">
            {headerActions}
            {statsLabel && (
              <span className="font-mono text-[11px] text-ink-muted dark:text-sandstone tabular-nums">
                {statsLabel}
              </span>
            )}
            {canExpandFullscreen && (
              <button
                type="button"
                onClick={() => setIsFullscreen(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-paper-warm dark:bg-night-card text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-sand dark:hover:bg-night-elevated transition-colors cursor-pointer"
                title="Відкрити просторий редактор на весь екран"
              >
                <Maximize2 className="w-3 h-3" />
                <span>Розгорнути</span>
              </button>
            )}
          </div>
        </div>
      )}

      <textarea
        id={fieldId}
        rows={rows}
        required={required}
        maxLength={maxLength}
        minLength={minLength}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`${textareaBaseClass} ${minHeightClass} ${className}`}
      />

      {helperText && (
        <p className="mt-1.5 text-[11px] text-ink-muted dark:text-sandstone leading-relaxed">
          {helperText}
        </p>
      )}

      {isFullscreen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[75] bg-ink/75 dark:bg-black/85 backdrop-blur-xs flex items-center justify-center p-2 sm:p-6"
            onClick={() => setIsFullscreen(false)}
            role="dialog"
            aria-modal="true"
            aria-label={fullscreenTitle || label || 'Редактор тексту'}
          >
            <div
              className="w-full max-w-4xl h-full max-h-[92vh] bg-white dark:bg-night-panel rounded-2xl shadow-2xl flex flex-col overflow-hidden text-ink dark:text-cream-soft"
              onClick={(e) => e.stopPropagation()}
            >
              <header className="px-4 sm:px-6 py-3.5 bg-paper-oat dark:bg-night flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div className="min-w-0">
                  <h4 className="text-sm sm:text-base font-semibold text-ink dark:text-cream-soft truncate">
                    {fullscreenTitle || label?.replace(/\s*\*$/, '') || 'Редактор тексту'}
                  </h4>
                  {statsLabel && (
                    <p className="font-mono text-[11px] text-ink-muted dark:text-sandstone tabular-nums">
                      {statsLabel}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {headerActions}
                  <button
                    type="button"
                    onClick={() => setIsFullscreen(false)}
                    className="btn-editorial-primary py-1.5 px-3.5 text-xs"
                  >
                    <Minimize2 className="w-3.5 h-3.5" />
                    <span>Готово</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsFullscreen(false)}
                    aria-label="Закрити повноекранний редактор"
                    className="p-1.5 rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-sand dark:hover:bg-night-elevated cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </header>

              <div className="flex-1 p-4 sm:p-6 flex flex-col min-h-0">
                <textarea
                  ref={fullscreenRef}
                  maxLength={maxLength}
                  minLength={minLength}
                  value={value}
                  onChange={(e) => onChange(e.target.value)}
                  placeholder={placeholder}
                  className="w-full flex-1 min-h-0 px-5 py-4 text-base leading-[1.8] bg-paper-warm dark:bg-night-deep rounded-xl text-ink dark:text-cream-soft placeholder:text-ink-subtle whitespace-pre-wrap break-words resize-none focus:bg-paper dark:focus:bg-night-elevated focus:outline-none focus:ring-1 focus:ring-pine/30 dark:focus:ring-silver/30 transition-colors"
                />
                {helperText && (
                  <p className="mt-2 text-xs text-ink-muted dark:text-sandstone">
                    {helperText}
                  </p>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
