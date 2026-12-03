import { useEffect } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { retainPwaUpdater, usePwaUpdateStore } from '../store/usePwaUpdateStore.ts';

export function PWAUpdateToast({ stackOffsetCount = 0 }: { stackOffsetCount?: number }) {
  const updateAvailable = usePwaUpdateStore((s) => s.updateAvailable);
  const toastDismissed = usePwaUpdateStore((s) => s.toastDismissed);
  const isUpdating = usePwaUpdateStore((s) => s.isUpdating);
  const dismissToast = usePwaUpdateStore((s) => s.dismissToast);
  const forceUpdateApp = usePwaUpdateStore((s) => s.forceUpdateApp);

  useEffect(() => retainPwaUpdater(), []);

  if (!updateAvailable || toastDismissed) return null;

  const bottomStylePx = 80 + Math.max(0, stackOffsetCount) * 68;

  return (
    <aside
      aria-label="Оновлення сайту"
      style={{ bottom: `${bottomStylePx}px` }}
      className="fixed left-4 right-4 sm:left-auto sm:right-6 sm:max-w-sm z-[9999] animate-slideUp transition-[bottom] duration-200"
    >
      <div className="p-3.5 sm:p-4 rounded-2xl bg-night-panel border border-white/10 shadow-2xl flex items-center gap-3 text-paper">
        <div className="w-10 h-10 rounded-xl bg-pear-pine-gradient flex items-center justify-center text-white shrink-0 shadow-sm">
          <RefreshCw className={`w-5 h-5 ${isUpdating ? 'animate-spin' : ''}`} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xs sm:text-sm font-bold text-paper">Доступна нова версія</p>
          <p className="text-[11px] text-parchment truncate">
            Оновіть додаток для отримання останніх змін
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={isUpdating}
            onClick={() => void forceUpdateApp()}
            className="px-3 py-2 rounded-xl bg-silver text-night font-semibold text-xs hover:bg-white transition-colors cursor-pointer shadow-sm disabled:opacity-60"
          >
            {isUpdating ? 'Оновлення...' : 'Оновити'}
          </button>
          <button
            type="button"
            onClick={dismissToast}
            aria-label="Приховати сповіщення"
            className="p-1.5 rounded-lg text-paper/60 hover:text-paper hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}
