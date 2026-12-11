import { memo, useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Package,
  RefreshCw,
  Search,
  Truck,
  X,
} from 'lucide-react';
import { isPhysicalProduct, type ProseChapter, type PurchasedAccess } from '../../types.ts';
import {
  exportProseWorkToBlob,
  hasExportableProseText,
  PROSE_EXPORT_FORMATS,
  triggerBlobDownload,
  type ProseExportFormat,
} from '../../utils/ebookExport.ts';
import { readOfflineProseContent, saveOfflineProseContent } from '../../utils/offlineCache.ts';
import { preserveFormattedText } from '../../utils/textFormatting.ts';
import { getProseReaderWindowUrl, sanitizeSafeHref } from '../../utils/urlRouting.ts';
import {
  formatPurchaseDateLabel,
  getPurchaseTypeLabel,
  type CabinetPurchaseEntry,
  type UnlockedPaidProseEntry,
} from './guestHelpers.tsx';

interface GuestPurchasedTabProps {
  purchasedEntries: CabinetPurchaseEntry[];
  syncingPurchased: boolean;
  onSyncPurchased: () => Promise<void> | void;
  fetchValidToken: () => Promise<string | null>;
  onPurchasedAccessMerged?: (items: PurchasedAccess[]) => void;
  onOpenProse?: (proseId: string) => void;
  onClose: () => void;
  resetTriggerKey: string;
}

export const GuestPurchasedTab = memo(function GuestPurchasedTab({
  purchasedEntries,
  syncingPurchased,
  onSyncPurchased,
  fetchValidToken,
  onPurchasedAccessMerged,
  onOpenProse: _onOpenProse,
  onClose,
  resetTriggerKey,
}: GuestPurchasedTabProps) {
  const [expandedPurchasedId, setExpandedPurchasedId] = useState<string | null>(null);
  const [purchasedReaderChapterId, setPurchasedReaderChapterId] = useState<string>('base');
  const [purchasedLoadedTexts, setPurchasedLoadedTexts] = useState<
    Record<string, { content: string; chapters: ProseChapter[] }>
  >({});
  const [loadingPurchasedTextId, setLoadingPurchasedTextId] = useState<string | null>(null);
  const [downloadingPurchasedPdfId, setDownloadingPurchasedPdfId] = useState<string | null>(null);
  const [downloadingEbookKey, setDownloadingEbookKey] = useState<string | null>(null);
  const [downloadMenuProseId, setDownloadMenuProseId] = useState<string | null>(null);
  const [exportingFormatKey, setExportingFormatKey] = useState<string | null>(null);
  const [copiedGdocKey, setCopiedGdocKey] = useState<string | null>(null);
  const [purchasedReaderError, setPurchasedReaderError] = useState<string | null>(null);
  const [cabinetRestoreCode, setCabinetRestoreCode] = useState('');
  const [cabinetRestoring, setCabinetRestoring] = useState(false);
  const [cabinetRestoreFeedback, setCabinetRestoreFeedback] = useState<{
    text: string;
    isError?: boolean;
  } | null>(null);

  useEffect(() => {
    setExpandedPurchasedId(null);
    setPurchasedReaderChapterId('base');
    setDownloadMenuProseId(null);
    setExportingFormatKey(null);
    setCopiedGdocKey(null);
    setPurchasedReaderError(null);
    setCabinetRestoreFeedback(null);
  }, [resetTriggerKey]);

  const ensurePurchasedProseText = useCallback(
    async (
      entry: UnlockedPaidProseEntry
    ): Promise<{ content: string; chapters: ProseChapter[] } | null> => {
      const cachedInState = purchasedLoadedTexts[entry.proseId];
      if (cachedInState) {
        return cachedInState;
      }

      const inlineText = entry.work?.content?.trim() || '';
      const inlineChapters = Array.isArray(entry.work?.chapters) ? entry.work.chapters : [];
      if (inlineText || inlineChapters.some((ch) => Boolean(ch.content?.trim()))) {
        const record = {
          content: entry.work?.content || '',
          chapters: inlineChapters,
        };
        setPurchasedLoadedTexts((prev) => ({
          ...prev,
          [entry.proseId]: record,
        }));
        return record;
      }

      setLoadingPurchasedTextId(entry.proseId);
      try {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          const cached = await readOfflineProseContent(entry.proseId);
          if (cached) {
            const record = {
              content: cached.content,
              chapters: cached.chapters ?? [],
            };
            setPurchasedLoadedTexts((prev) => ({
              ...prev,
              [entry.proseId]: record,
            }));
            return record;
          }
          setPurchasedReaderError(
            'Текст ще не збережений на цьому пристрої для читання або експорту без інтернету.'
          );
          return null;
        }

        const token = await fetchValidToken();
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }

        const res = await fetch(`/api/prose/${encodeURIComponent(entry.proseId)}/read`, {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify(entry.orderCode ? { orderCode: entry.orderCode } : {}),
        });
        const data = (await res.json().catch(() => ({}))) as {
          content?: string;
          chapters?: ProseChapter[];
          error?: string;
        };

        if (!res.ok || typeof data.content !== 'string') {
          const cached = await readOfflineProseContent(entry.proseId);
          if (cached) {
            const record = {
              content: cached.content,
              chapters: cached.chapters ?? [],
            };
            setPurchasedLoadedTexts((prev) => ({
              ...prev,
              [entry.proseId]: record,
            }));
            return record;
          }
          setPurchasedReaderError(data.error || 'Не вдалося завантажити повний текст твору.');
          return null;
        }

        const chapters = Array.isArray(data.chapters) ? data.chapters : [];
        const record = {
          content: data.content ?? '',
          chapters,
        };
        setPurchasedLoadedTexts((prev) => ({
          ...prev,
          [entry.proseId]: record,
        }));
        void saveOfflineProseContent(entry.proseId, data.content ?? '', chapters);
        return record;
      } catch {
        const cached = await readOfflineProseContent(entry.proseId);
        if (cached) {
          const record = {
            content: cached.content,
            chapters: cached.chapters ?? [],
          };
          setPurchasedLoadedTexts((prev) => ({
            ...prev,
            [entry.proseId]: record,
          }));
          return record;
        }
        setPurchasedReaderError('Помилка з’єднання із сервером.');
        return null;
      } finally {
        setLoadingPurchasedTextId((curr) => (curr === entry.proseId ? null : curr));
      }
    },
    [purchasedLoadedTexts, fetchValidToken]
  );

  const handleToggleReadPurchasedProse = useCallback(
    async (entry: UnlockedPaidProseEntry) => {
      if (expandedPurchasedId === entry.proseId) {
        setExpandedPurchasedId(null);
        setPurchasedReaderError(null);
        return;
      }

      setExpandedPurchasedId(entry.proseId);
      setPurchasedReaderChapterId('base');
      setPurchasedReaderError(null);
      await ensurePurchasedProseText(entry);
    },
    [expandedPurchasedId, ensurePurchasedProseText]
  );

  const handleDownloadEbook = useCallback(
    async (entryKey: string, access: PurchasedAccess, href: string) => {
      if (downloadingEbookKey) return;
      setDownloadingEbookKey(entryKey);
      setPurchasedReaderError(null);
      try {
        const token = await fetchValidToken();
        const headers: Record<string, string> = {};
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
        const res = await fetch(href, {
          credentials: 'include',
          headers,
        });
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          setPurchasedReaderError(
            errData.error ||
              'Файл електронної книги наразі недоступний. Зверніться до автора або спробуйте пізніше.'
          );
          return;
        }
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = access.ebookFileName || `${access.productId}.epub`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      } catch {
        setPurchasedReaderError('Помилка з’єднання із сервером під час завантаження книги.');
      } finally {
        setDownloadingEbookKey(null);
      }
    },
    [downloadingEbookKey, fetchValidToken]
  );

  const handleDownloadPurchasedPdf = useCallback(
    async (entry: UnlockedPaidProseEntry) => {
      if (downloadingPurchasedPdfId) return;
      setDownloadingPurchasedPdfId(entry.proseId);
      setPurchasedReaderError(null);
      try {
        const token = await fetchValidToken();
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
        const res = await fetch(`/api/prose/${encodeURIComponent(entry.proseId)}/pdf`, {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({ orderCode: entry.orderCode || '' }),
        });
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          setPurchasedReaderError(errData.error || 'Не вдалося завантажити PDF-файл.');
          return;
        }
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = entry.pdfFileName || `${entry.proseId}.pdf`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      } catch {
        setPurchasedReaderError('Помилка з’єднання із сервером під час завантаження PDF.');
      } finally {
        setDownloadingPurchasedPdfId(null);
      }
    },
    [downloadingPurchasedPdfId, fetchValidToken]
  );

  const handleDownloadPurchasedFormat = useCallback(
    async (entry: UnlockedPaidProseEntry, format: ProseExportFormat) => {
      const activeKey = `${entry.proseId}:${format}`;
      if (exportingFormatKey) return;
      setExportingFormatKey(activeKey);
      setPurchasedReaderError(null);
      try {
        const loaded = await ensurePurchasedProseText(entry);
        if (!loaded) return;

        if (!hasExportableProseText(loaded)) {
          setPurchasedReaderError(
            entry.hasPdf
              ? 'Цей твір завантажено автором у форматі PDF — скористайтеся кнопкою PDF.'
              : 'Текст твору наразі порожній.'
          );
          return;
        }

        const { blob, fileName } = exportProseWorkToBlob(
          {
            id: entry.proseId,
            title: entry.title,
            authorName: entry.authorName,
            genre: entry.genre,
            slogan: entry.slogan,
            content: loaded.content,
            chapters: loaded.chapters,
          },
          format
        );
        triggerBlobDownload(blob, fileName);
      } catch {
        setPurchasedReaderError('Не вдалося сформувати файл для завантаження.');
      } finally {
        setExportingFormatKey(null);
      }
    },
    [exportingFormatKey, ensurePurchasedProseText]
  );

  const handleCopyGdocUrl = useCallback(async (key: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedGdocKey(key);
      window.setTimeout(() => {
        setCopiedGdocKey((curr) => (curr === key ? null : curr));
      }, 2200);
    } catch {
      // Ignore if clipboard unavailable
    }
  }, []);

  const handleRestoreInCabinet = async (e: FormEvent) => {
    e.preventDefault();
    const orderCode = cabinetRestoreCode.trim();
    if (!orderCode || cabinetRestoring) return;
    setCabinetRestoring(true);
    setCabinetRestoreFeedback(null);
    try {
      const token = await fetchValidToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch('/api/orders/restore', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ orderCode, query: orderCode }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        items?: PurchasedAccess[];
        ordersCount?: number;
        error?: string;
      };
      if (!res.ok) {
        setCabinetRestoreFeedback({
          text: data.error || 'Не вдалося знайти замовлення.',
          isError: true,
        });
        return;
      }
      const items = Array.isArray(data.items) ? data.items : [];
      if (items.length === 0) {
        setCabinetRestoreFeedback({
          text: 'Оплачених замовлень за цим кодом не знайдено.',
          isError: true,
        });
        return;
      }
      onPurchasedAccessMerged?.(items);
      setCabinetRestoreFeedback({
        text: `Покупки відновлено! Додано позицій: ${items.length}.`,
      });
      setCabinetRestoreCode('');
    } catch {
      setCabinetRestoreFeedback({
        text: 'Помилка з’єднання із сервером.',
        isError: true,
      });
    } finally {
      setCabinetRestoring(false);
    }
  };

  return (
    <div className="space-y-3.5 pt-1">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-ink-muted dark:text-parchment">
          Придбані книги, товари крамниці та платна проза
        </p>
        <button
          type="button"
          disabled={syncingPurchased}
          onClick={() => void onSyncPurchased()}
          aria-label="Оновити мої покупки"
          className="p-1.5 rounded-lg text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-elevated cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncingPurchased ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {purchasedReaderError && (
        <div
          role="alert"
          className="px-3 py-2 rounded-xl text-xs bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2"
        >
          <span>{purchasedReaderError}</span>
          <button
            type="button"
            onClick={() => setPurchasedReaderError(null)}
            aria-label="Сховати помилку"
            className="p-0.5 rounded hover:bg-black/5 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {purchasedEntries.length === 0 ? (
        <div className="py-7 text-center space-y-2 rounded-xl bg-white dark:bg-night-card p-5 text-ink-muted dark:text-parchment">
          <Package className="w-5 h-5 mx-auto opacity-45" strokeWidth={1.6} />
          <p className="text-xs leading-relaxed">
            Поки немає придбаних товарів чи платної прози. Після оплати покупки з’являються тут і синхронізуються між пристроями.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5 max-h-[54vh] overflow-y-auto pr-1">
          {purchasedEntries.map((entry) => {
            const { access, proseEntry } = entry;
            const typeLabel = getPurchaseTypeLabel(access.type);
            const dateLabel = formatPurchaseDateLabel(access.purchasedAt);
            const isPhysical = isPhysicalProduct(access.type);

            if (access.type === 'prose_access' && proseEntry) {
              const isExpanded = expandedPurchasedId === proseEntry.proseId;
              const loadedRecord = purchasedLoadedTexts[proseEntry.proseId];
              const isLoadingText = loadingPurchasedTextId === proseEntry.proseId;
              const chapters = loadedRecord?.chapters ?? [];
              const selectedChapter =
                purchasedReaderChapterId === 'base'
                  ? null
                  : chapters.find((ch) => ch.id === purchasedReaderChapterId) || null;
              const displayedContent = selectedChapter
                ? selectedChapter.content
                : loadedRecord?.content || '';

              return (
                <article
                  key={entry.key}
                  className="p-3.5 rounded-xl bg-white dark:bg-night-card border border-black/[0.06] dark:border-white/[0.08] space-y-3 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <h4 className="font-serif text-sm font-semibold text-ink dark:text-cream leading-snug">
                        {proseEntry.title}
                      </h4>
                      <p className="text-xs text-ink-muted dark:text-parchment">
                        {[
                          typeLabel,
                          proseEntry.genre && proseEntry.genre !== 'Проза' ? proseEntry.genre : null,
                          proseEntry.pages ? `${proseEntry.pages} стор.` : null,
                          dateLabel,
                          proseEntry.orderCode ? `#${proseEntry.orderCode}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>

                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300 shrink-0">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Відкрито</span>
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isLoadingText}
                      onClick={() => void handleToggleReadPurchasedProse(proseEntry)}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-ink text-paper dark:bg-cream dark:text-ink text-xs font-semibold hover:opacity-90 active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {isLoadingText ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : (
                        <FileText className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{isExpanded ? 'Згорнути текст' : 'Читати тут'}</span>
                    </button>

                    <a
                      href={getProseReaderWindowUrl(proseEntry.proseId)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={onClose}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-paper-warm dark:bg-night-elevated hover:bg-paper-sand dark:hover:bg-night-muted text-xs font-medium text-ink dark:text-cream transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5 shrink-0" />
                      <span>Читати у новому вікні</span>
                    </a>

                    <button
                      type="button"
                      aria-expanded={downloadMenuProseId === proseEntry.proseId}
                      onClick={() => {
                        setPurchasedReaderError(null);
                        setDownloadMenuProseId((curr) =>
                          curr === proseEntry.proseId ? null : proseEntry.proseId
                        );
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        downloadMenuProseId === proseEntry.proseId
                          ? 'border-pine/45 dark:border-silver/40 bg-paper-warm dark:bg-night-elevated text-ink dark:text-cream'
                          : 'border-black/10 dark:border-white/15 hover:bg-paper-warm dark:hover:bg-night-elevated text-ink dark:text-cream'
                      }`}
                    >
                      <Download className="w-3.5 h-3.5 shrink-0" />
                      <span>Завантажити</span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
                          downloadMenuProseId === proseEntry.proseId ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                  </div>

                  {downloadMenuProseId === proseEntry.proseId && (
                    <div className="pt-2.5 border-t border-black/[0.06] dark:border-white/[0.08] space-y-2">
                      <p className="text-xs font-medium text-ink-muted dark:text-parchment">
                        Оберіть формат для завантаження:
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                        {PROSE_EXPORT_FORMATS.map((fmt) => {
                          const fmtKey = `${proseEntry.proseId}:${fmt.id}`;
                          const isExportingThis = exportingFormatKey === fmtKey;
                          return (
                            <button
                              key={fmt.id}
                              type="button"
                              disabled={Boolean(exportingFormatKey)}
                              onClick={() =>
                                void handleDownloadPurchasedFormat(proseEntry, fmt.id)
                              }
                              className="flex items-center justify-between gap-2 min-h-[40px] px-2.5 py-1.5 rounded-lg bg-paper-warm/80 dark:bg-night-elevated hover:bg-paper-sand dark:hover:bg-night-muted text-left transition-colors cursor-pointer disabled:opacity-50"
                            >
                              <div className="min-w-0">
                                <span className="block font-mono text-xs font-semibold text-ink dark:text-cream">
                                  {fmt.label}
                                </span>
                                <span className="block text-xs text-ink-muted dark:text-parchment truncate">
                                  {fmt.hint}
                                </span>
                              </div>
                              {isExportingThis ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-pine dark:text-silver" />
                              ) : (
                                <Download className="w-3.5 h-3.5 shrink-0 text-ink-muted dark:text-parchment" />
                              )}
                            </button>
                          );
                        })}

                        {proseEntry.hasPdf && (
                          <button
                            type="button"
                            disabled={downloadingPurchasedPdfId === proseEntry.proseId}
                            onClick={() => void handleDownloadPurchasedPdf(proseEntry)}
                            className="flex items-center justify-between gap-2 min-h-[40px] px-2.5 py-1.5 rounded-lg bg-paper-warm/80 dark:bg-night-elevated hover:bg-paper-sand dark:hover:bg-night-muted text-left transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <div className="min-w-0">
                              <span className="block font-mono text-xs font-semibold text-ink dark:text-cream">
                                PDF
                              </span>
                              <span className="block text-xs text-ink-muted dark:text-parchment truncate">
                                Авторський файл
                              </span>
                            </div>
                            {downloadingPurchasedPdfId === proseEntry.proseId ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-pine dark:text-silver" />
                            ) : (
                              <Download className="w-3.5 h-3.5 shrink-0 text-ink-muted dark:text-parchment" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {isExpanded && (
                    <div className="pt-2 border-t border-black/[0.06] dark:border-white/[0.08] space-y-2.5">
                      {isLoadingText && !loadedRecord ? (
                        <div className="py-6 flex items-center justify-center gap-2 text-ink-muted dark:text-parchment">
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Завантаження тексту твору...</span>
                        </div>
                      ) : (
                        <>
                          {chapters.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                onClick={() => setPurchasedReaderChapterId('base')}
                                className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                  purchasedReaderChapterId === 'base'
                                    ? 'bg-ink text-paper dark:bg-cream dark:text-ink'
                                    : 'bg-paper-warm dark:bg-night-elevated text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                                }`}
                              >
                                Основний текст
                              </button>
                              {chapters.map((ch) => (
                                <button
                                  key={ch.id}
                                  type="button"
                                  onClick={() => setPurchasedReaderChapterId(ch.id)}
                                  className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                    purchasedReaderChapterId === ch.id
                                      ? 'bg-ink text-paper dark:bg-cream dark:text-ink'
                                      : 'bg-paper-warm dark:bg-night-elevated text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                                  }`}
                                >
                                  {ch.title}
                                </button>
                              ))}
                            </div>
                          )}

                          {displayedContent.trim() ? (
                            <div className="max-h-[38vh] overflow-y-auto rounded-lg bg-paper dark:bg-night-panel p-3.5 font-serif text-[13px] leading-relaxed text-ink dark:text-cream whitespace-pre-wrap">
                              {preserveFormattedText(displayedContent)}
                            </div>
                          ) : (
                            <p className="text-xs text-ink-muted dark:text-parchment py-2">
                              {proseEntry.hasPdf
                                ? 'Цей твір доступний у форматі PDF — скористайтеся кнопкою завантаження вище або відкрийте його у розділі «Проза».'
                                : 'Текст твору наразі порожній.'}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </article>
              );
            }

            const ebookDownloadHref =
              access.downloadUrl ||
              (access.orderCode
                ? `/api/ebooks/${encodeURIComponent(access.productId)}/download?order=${encodeURIComponent(access.orderCode)}`
                : `/api/ebooks/${encodeURIComponent(access.productId)}/download`);

            return (
              <article
                key={entry.key}
                className="p-3.5 rounded-xl bg-white dark:bg-night-card border border-black/[0.06] dark:border-white/[0.08] space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <h4 className="font-serif text-sm font-semibold text-ink dark:text-cream leading-snug">
                      {access.title}
                    </h4>
                    <p className="text-xs text-ink-muted dark:text-parchment">
                      {[
                        typeLabel,
                        dateLabel,
                        access.orderCode ? `#${access.orderCode}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>

                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300 shrink-0">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>{isPhysical ? 'Оплачено' : 'Відкрито'}</span>
                  </span>
                </div>

                {access.type === 'ebook' && (
                  <div className="space-y-2 pt-0.5">
                    {(access.formats || access.ebookFileName) && (
                      <p className="text-xs text-ink-muted dark:text-parchment truncate">
                        {[access.formats ? `Формати: ${access.formats}` : null, access.ebookFileName]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}
                    <button
                      type="button"
                      disabled={downloadingEbookKey === entry.key}
                      onClick={() =>
                        void handleDownloadEbook(entry.key, access, sanitizeSafeHref(ebookDownloadHref))
                      }
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-ink text-paper dark:bg-cream dark:text-ink text-xs font-semibold hover:opacity-90 active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                    >
                      {downloadingEbookKey === entry.key ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : (
                        <Download className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>
                        {access.ebookFileName
                          ? `Завантажити (${access.ebookFileName.split('.').pop()?.toUpperCase() || 'файл'})`
                          : 'Завантажити електронну книгу'}
                      </span>
                    </button>
                  </div>
                )}

                {access.type === 'wip_gdoc' && (
                  <div className="space-y-2 pt-0.5">
                    {access.progressLabel && (
                      <p className="text-xs text-ink-muted dark:text-parchment">
                        Актуальний обсяг: {access.progressLabel}
                      </p>
                    )}
                    {access.gdocGuestUrl ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={sanitizeSafeHref(access.gdocGuestUrl)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-ink text-paper dark:bg-cream dark:text-ink text-xs font-semibold hover:opacity-90 active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                          <span>Читати Google Документ</span>
                        </a>
                        <button
                          type="button"
                          onClick={() => void handleCopyGdocUrl(entry.key, access.gdocGuestUrl!)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-paper-warm dark:bg-night-elevated hover:bg-paper-sand dark:hover:bg-night-muted text-xs font-medium text-ink dark:text-cream transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {copiedGdocKey === entry.key ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300 shrink-0" />
                              <span>Скопійовано</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5 shrink-0" />
                              <span>Копіювати посилання</span>
                            </>
                          )}
                        </button>
                      </div>
                    ) : (
                      <p className="text-xs text-ink-muted dark:text-parchment">
                        Доступ активовано. Посилання буде надано автором.
                      </p>
                    )}
                  </div>
                )}

                {isPhysical && (
                  <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-paper-warm/70 dark:bg-night-elevated text-xs text-ink dark:text-cream">
                    <Truck className="w-3.5 h-3.5 text-pine dark:text-silver shrink-0" />
                    <span>{access.shippingSummary || 'Доставку оформлено'}</span>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Restore purchase by order code */}
      <form
        onSubmit={handleRestoreInCabinet}
        className="p-3 rounded-xl bg-white/80 dark:bg-night-card border border-black/[0.06] dark:border-white/[0.08] space-y-2"
      >
        <p className="text-xs font-semibold text-ink dark:text-cream">
          Відновити покупку за кодом
        </p>
        <p className="text-xs text-ink-muted dark:text-parchment">
          Купували без входу або з іншого пристрою? Введіть код замовлення (напр. AD-1042):
        </p>
        <div className="flex gap-2">
          <input
            type="text"
            value={cabinetRestoreCode}
            onChange={(e) => setCabinetRestoreCode(e.target.value)}
            placeholder="Код замовлення (напр. AD-1042)"
            aria-label="Код замовлення для відновлення покупки"
            className="flex-1 min-w-0 bg-paper-warm dark:bg-night-lift rounded-lg px-3 py-2 text-xs text-ink dark:text-cream focus:outline-none focus:bg-white dark:focus:bg-night-elevated"
          />
          <button
            type="submit"
            disabled={cabinetRestoring || !cabinetRestoreCode.trim()}
            className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 py-2 rounded-lg bg-paper-warm dark:bg-night-elevated hover:bg-paper-sand dark:hover:bg-night-muted text-xs font-medium text-ink dark:text-cream transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            {cabinetRestoring ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <Search className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>Знайти</span>
          </button>
        </div>
        {cabinetRestoreFeedback && (
          <p
            className={`text-xs ${
              cabinetRestoreFeedback.isError
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-emerald-700 dark:text-emerald-300'
            }`}
          >
            {cabinetRestoreFeedback.text}
          </p>
        )}
      </form>
    </div>
  );
});
