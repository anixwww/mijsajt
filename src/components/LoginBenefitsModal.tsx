import {
  Award,
  BookmarkCheck,
  Disc3,
  Headphones,
  LogIn,
  MessageCircle,
  PenTool,
  ShieldCheck,
  X,
} from 'lucide-react';
import { m } from 'motion/react';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useCatalogStore } from '../store/useCatalogStore.ts';

interface LoginBenefitsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onLoginClick: () => void;
}

export function LoginBenefitsModal({
  isOpen,
  onClose,
  onLoginClick,
}: LoginBenefitsModalProps) {
  const proseAuthDiscountPercent = useCatalogStore(
    (s) =>
      s.catalog?.proseAuthDiscountPercent ??
      s.homeShell?.proseAuthDiscountPercent ??
      0
  );

  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  const benefits = [
    {
      icon: Headphones,
      title: 'Список пісень',
      description:
        'Авторська музична добірка із SoundCloud, що оновлюється по мірі додавання нових композицій. Фільтруй за новизною чи вподобайками, слухай онлайн і зберігай улюблені треки у розділі «Вподобано».',
    },
    {
      icon: Disc3,
      title: 'Щомісячні музичні підбірки',
      description:
        'Особливий музичний настрій кожного місяця. Авторські добірки з фотографіями, особистими нотатками та музикою, яку можна слухати просто на сайті. Зберігай те, що зачепило, у своєму «Моєму списку».',
    },
    {
      icon: MessageCircle,
      title: 'Глобальний чат спільноти',
      description:
        'Місце, де можна не лише читати, а й бути почутим. Спілкуйся з автором та іншими читачами, ділися враженнями, реагуй на повідомлення, цитуй відповіді, згадуй учасників через @ та долучайся до опитувань. А сповіщення допоможуть не загубити важливе.',
    },
    {
      icon: PenTool,
      title: 'Твоя творчість — частина спільноти',
      description:
        'Маєш вірш або прозу, якими хочеться поділитися? Публікуй свої твори у «Стрічці спільноти», за потреби редагуй подання та отримуй шанс побачити свій текст серед відзначених у рубриках «Вірш тижня» або «Проза тижня».',
    },
    {
      icon: Award,
      title: 'Оцінки, відгуки та визнання',
      description:
        'Тут твоя думка має значення. Оцінюй вірші, прозу й видання за шкалою від 0.1 до 5.0, залишай коментарі та стеж за рейтингами активності й меценатів. А для найактивніших учасників передбачені особливі відзнаки — Топ-1, Топ-2 та Топ-3.',
    },
    {
      icon: BookmarkCheck,
      title: 'Закрита проза, приємні знижки та покупки',
      description:
        proseAuthDiscountPercent > 0
          ? `Деякі історії відкриваються лише авторизованим читачам. Після входу ти також отримуєш персональну знижку ${proseAuthDiscountPercent}% на придбання творів, а всі покупки зберігаються в особистому розділі «Мої покупки». Улюблені тексти завжди можна знайти знову.`
          : 'Деякі історії відкриваються лише авторизованим читачам, а всі покупки зберігаються в особистому розділі «Мої покупки». Улюблені тексти завжди можна знайти знову.',
    },
    {
      icon: ShieldCheck,
      title: 'Особистий кабінет і швидкий вхід',
      description:
        'Твої вподобання синхронізуються між пристроями, а сповіщення повідомляють, коли автор відповідає на твої звернення. Обирай аватар, налаштовуй свій простір і встановлюй власний 6-значний ПІН-код у меню кабінету, щоб наступного разу входити ще швидше.',
    },
  ];

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/55 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="login-benefits-title"
      onClick={onClose}
    >
      <m.div
        initial={{ opacity: 0, y: 12, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 8, scale: 0.98 }}
        transition={{ duration: 0.2 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[88dvh] flex flex-col overflow-hidden rounded-2xl bg-paper dark:bg-night-panel border border-black/10 dark:border-white/10 shadow-2xl text-ink dark:text-cream"
      >
        <div className="flex items-start justify-between gap-4 px-5 sm:px-6 pt-5 pb-4 border-b border-black/8 dark:border-white/10 shrink-0">
          <div className="min-w-0">
            <h2
              id="login-benefits-title"
              className="font-serif text-xl sm:text-2xl font-normal tracking-tight text-ink dark:text-cream"
            >
              Що відкривається після входу?
            </h2>
            <p className="mt-1 text-xs sm:text-sm text-ink-muted dark:text-sandstone-light leading-relaxed">
              Після авторизації стають доступними всі інтерактивні розділи та персональні можливості сайту.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрити вікно"
            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 sm:px-6 divide-y divide-black/6 dark:divide-white/8">
          {benefits.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="py-3.5 flex items-start gap-3.5">
                <span className="mt-0.5 w-8 h-8 rounded-lg bg-pine/10 dark:bg-white/[0.06] text-pine-deep dark:text-silver inline-flex items-center justify-center shrink-0">
                  <Icon className="w-4 h-4" strokeWidth={1.85} />
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-medium text-ink dark:text-cream leading-snug">
                    {item.title}
                  </h3>
                  <p className="mt-0.5 text-xs sm:text-[13px] text-ink-muted dark:text-sandstone-light leading-relaxed">
                    {item.description}
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        <div className="px-5 sm:px-6 py-4 border-t border-black/8 dark:border-white/10 flex items-center justify-end gap-2.5 shrink-0 bg-paper/95 dark:bg-night-panel/95">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg text-xs sm:text-sm font-medium text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-black/5 dark:hover:bg-white/8 transition-colors cursor-pointer whitespace-nowrap"
          >
            Закрити
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onLoginClick();
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-ink text-paper dark:bg-cream dark:text-ink hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap"
          >
            <LogIn className="w-4 h-4 shrink-0" strokeWidth={1.85} />
            <span>Увійти в акаунт</span>
          </button>
        </div>
      </m.div>
    </div>,
    document.body
  );
}
