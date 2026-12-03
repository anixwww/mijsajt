import { Loader2, Save, Upload, X } from 'lucide-react';
import { memo, useEffect, useState, type FormEvent } from 'react';
import {
  getEffectivePriceUah,
  parseStoreProductPromo,
  serializeStoreProductPromoLabel,
  type ProductType,
  type StoreProduct,
} from '../types.ts';
import { readImageAsOptimizedDataUrl } from '../utils/imageUpload.ts';
import { EditorialImage } from './EditorialImage.tsx';

interface StoreProductQuickEditorProps {
  product: StoreProduct;
  getAdminToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onSaved: (updatedProduct: StoreProduct) => void;
  onCancel: () => void;
}

const INPUT_CLASS =
  'w-full bg-paper-warm dark:bg-night-lift rounded-lg px-3 py-2 text-xs text-ink dark:text-cream focus:outline-none focus:bg-white dark:focus:bg-night-elevated transition-colors';
const LABEL_CLASS =
  'block text-[11px] font-medium text-ink-muted dark:text-sandstone-light mb-1';

export const StoreProductQuickEditor = memo(function StoreProductQuickEditor({
  product,
  getAdminToken,
  onSaved,
  onCancel,
}: StoreProductQuickEditorProps) {
  const [draft, setDraft] = useState<StoreProduct>(product);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setDraft(product);
    setErrorMsg(null);
  }, [product]);

  const parsedPromo = parseStoreProductPromo(draft);

  const updateField = <K extends keyof StoreProduct>(field: K, value: StoreProduct[K]) => {
    setDraft((prev) => ({ ...prev, [field]: value }));
  };

  const handleCoverUpload = async (file: File) => {
    if (!getAdminToken || uploadingCover) return;
    setUploadingCover(true);
    setErrorMsg(null);
    try {
      const token = await getAdminToken();
      if (!token) {
        setErrorMsg('Не вдалося отримати права адміністратора для завантаження обкладинки.');
        return;
      }
      const dataUrl = await readImageAsOptimizedDataUrl(file);
      const response = await fetch('/api/author/upload-cover', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ dataUrl }),
      });
      const data = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!response.ok || !data.url) {
        setErrorMsg(data.error || 'Не вдалося завантажити обкладинку.');
        return;
      }
      updateField('coverImage', data.url);
    } catch {
      setErrorMsg('Помилка під час завантаження зображення.');
    } finally {
      setUploadingCover(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!getAdminToken || saving) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const token = await getAdminToken();
      if (!token) {
        setErrorMsg('Сесія адміністратора неактивна. Увійдіть повторно.');
        return;
      }
      const response = await fetch(`/api/author/products/${encodeURIComponent(product.id)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(draft),
      });
      const data = (await response.json().catch(() => ({}))) as {
        product?: StoreProduct;
        error?: string;
      };
      if (!response.ok || !data.product) {
        setErrorMsg(data.error || 'Не вдалося зберегти зміни товару.');
        return;
      }
      onSaved(data.product);
    } catch {
      setErrorMsg('Помилка з’єднання із сервером під час збереження.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex items-center justify-between gap-3 pb-2 border-b border-black/8 dark:border-white/10">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-pine dark:text-silver">
            Швидке редагування товару
          </p>
          <h3 className="font-serif text-xl font-semibold text-ink dark:text-cream leading-tight">
            {draft.title || product.title}
          </h3>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="w-9 h-9 inline-flex items-center justify-center text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-elevated rounded-lg transition-colors cursor-pointer shrink-0"
          aria-label="Скасувати редагування"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300 font-medium"
        >
          {errorMsg}
        </div>
      )}

      {/* Cover Image */}
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center p-3 rounded-xl bg-white/80 dark:bg-night-card">
        <div className="sm:col-span-3">
          <EditorialImage
            src={draft.coverImage}
            alt={draft.title}
            titleFallback={draft.title}
            aspectClassName="aspect-[3/4]"
            className="rounded-lg max-h-28 mx-auto"
          />
        </div>
        <div className="sm:col-span-9 space-y-2">
          <label className={LABEL_CLASS}>Обкладинка (URL або файл)</label>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={draft.coverImage}
              onChange={(e) => updateField('coverImage', e.target.value)}
              placeholder="/uploads/..."
              className={`flex-1 min-w-[160px] font-mono ${INPUT_CLASS}`}
            />
            <label className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg bg-paper-warm dark:bg-night-elevated hover:bg-paper-sand dark:hover:bg-night-muted text-xs font-medium text-ink dark:text-cream transition-colors cursor-pointer whitespace-nowrap shrink-0">
              {uploadingCover ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <Upload className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{uploadingCover ? 'Завантаження...' : 'Фото'}</span>
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleCoverUpload(file);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>
      </div>

      {/* Main metadata */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="sm:col-span-2">
          <label className={LABEL_CLASS}>Назва *</label>
          <input
            type="text"
            required
            value={draft.title}
            onChange={(e) => updateField('title', e.target.value)}
            className={INPUT_CLASS}
          />
        </div>
        <div>
          <label className={LABEL_CLASS}>Тип позиції</label>
          <select
            value={draft.type}
            onChange={(e) => updateField('type', e.target.value as ProductType)}
            className={INPUT_CLASS}
          >
            <option value="paper_book">Паперова книга</option>
            <option value="ebook">Електронна книга</option>
            <option value="wip_gdoc">Google Документ</option>
            <option value="poem_frame">Скляна антирамка</option>
            <option value="painting">Оригінальна картина</option>
          </select>
        </div>
      </div>

      <div>
        <label className={LABEL_CLASS}>Підзаголовок</label>
        <input
          type="text"
          value={draft.subtitle || ''}
          onChange={(e) => updateField('subtitle', e.target.value)}
          className={INPUT_CLASS}
        />
      </div>

      {/* Price & Promo */}
      <div className="p-3.5 rounded-xl bg-white/80 dark:bg-night-card space-y-3">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
          <div>
            <label className={LABEL_CLASS}>Ціна (₴) *</label>
            <input
              type="number"
              min={1}
              required
              value={draft.priceUah}
              onChange={(e) => updateField('priceUah', Math.max(1, Number(e.target.value) || 1))}
              className={`${INPUT_CLASS} font-mono tabular-nums`}
            />
          </div>
          <div>
            <label className={LABEL_CLASS}>Знижка (%)</label>
            <input
              type="number"
              min={0}
              max={90}
              value={draft.discountPercent ?? 0}
              onChange={(e) =>
                updateField('discountPercent', Math.max(0, Math.min(90, Number(e.target.value) || 0)))
              }
              className={`${INPUT_CLASS} font-mono tabular-nums`}
            />
          </div>
          <div className="col-span-2">
            <label className={LABEL_CLASS}>Назва акції</label>
            <input
              type="text"
              value={parsedPromo.cleanPromoLabel}
              onChange={(e) =>
                updateField(
                  'promoLabel',
                  serializeStoreProductPromoLabel({
                    promoLabel: e.target.value,
                    isBestseller: parsedPromo.isBestseller,
                    promoEndsAt: parsedPromo.promoEndsAt,
                  })
                )
              }
              placeholder="Наприклад: Осіння пропозиція"
              className={INPUT_CLASS}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 text-xs text-ink dark:text-cream cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(draft.promoActive)}
                onChange={(e) => updateField('promoActive', e.target.checked)}
                className="accent-pine dark:accent-silver w-4 h-4"
              />
              <span>Акція активна</span>
            </label>

            <label className="inline-flex items-center gap-2 text-xs text-ink dark:text-cream cursor-pointer">
              <input
                type="checkbox"
                checked={parsedPromo.isBestseller}
                onChange={(e) =>
                  updateField(
                    'promoLabel',
                    serializeStoreProductPromoLabel({
                      promoLabel: parsedPromo.cleanPromoLabel,
                      isBestseller: e.target.checked,
                      promoEndsAt: parsedPromo.promoEndsAt,
                    })
                  )
                }
                className="accent-pine dark:accent-silver w-4 h-4"
              />
              <span>Бестселлер</span>
            </label>
          </div>

          <span className="text-xs font-mono tabular-nums text-ink-muted dark:text-sandstone-light">
            На вітрині:{' '}
            <strong className="text-ink dark:text-cream">
              {getEffectivePriceUah(draft)} ₴
            </strong>
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
          <div>
            <div className="flex items-center justify-between gap-2">
              <label className={LABEL_CLASS}>Таймер закінчення акції</label>
              {parsedPromo.promoEndsAt && (
                <button
                  type="button"
                  onClick={() =>
                    updateField(
                      'promoLabel',
                      serializeStoreProductPromoLabel({
                        promoLabel: parsedPromo.cleanPromoLabel,
                        isBestseller: parsedPromo.isBestseller,
                        promoEndsAt: '',
                      })
                    )
                  }
                  className="text-[11px] text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream cursor-pointer"
                >
                  Скинути
                </button>
              )}
            </div>
            <input
              type="datetime-local"
              value={parsedPromo.promoEndsAt}
              onChange={(e) =>
                updateField(
                  'promoLabel',
                  serializeStoreProductPromoLabel({
                    promoLabel: parsedPromo.cleanPromoLabel,
                    isBestseller: parsedPromo.isBestseller,
                    promoEndsAt: e.target.value,
                  })
                )
              }
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>

          {draft.type === 'paper_book' && (
            <div>
              <label className={LABEL_CLASS}>Палітурка / видання</label>
              <input
                type="text"
                value={draft.binding || ''}
                onChange={(e) => updateField('binding', e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
          )}
          {draft.type === 'ebook' && (
            <div>
              <label className={LABEL_CLASS}>Формати</label>
              <input
                type="text"
                value={draft.formats || ''}
                onChange={(e) => updateField('formats', e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
          )}
          {draft.type === 'wip_gdoc' && (
            <div>
              <label className={LABEL_CLASS}>Прогрес розділів</label>
              <input
                type="text"
                value={draft.progressLabel || ''}
                onChange={(e) => updateField('progressLabel', e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
          )}
          {(draft.type === 'poem_frame' || draft.type === 'painting') && (
            <div>
              <label className={LABEL_CLASS}>Розміри</label>
              <input
                type="text"
                value={draft.dimensions || ''}
                onChange={(e) => updateField('dimensions', e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
          )}
        </div>

        {(draft.type === 'paper_book' || draft.type === 'ebook') && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={LABEL_CLASS}>Сторінок</label>
              <input
                type="number"
                min={1}
                value={draft.pages || 200}
                onChange={(e) => updateField('pages', Math.max(1, Number(e.target.value) || 1))}
                className={`${INPUT_CLASS} font-mono tabular-nums`}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Рік видання</label>
              <input
                type="number"
                min={1900}
                max={2100}
                value={draft.year || 2026}
                onChange={(e) => updateField('year', Math.max(1900, Number(e.target.value) || 2026))}
                className={`${INPUT_CLASS} font-mono tabular-nums`}
              />
            </div>
          </div>
        )}

        {(draft.type === 'poem_frame' || draft.type === 'painting') && (
          <div>
            <label className={LABEL_CLASS}>Матеріал</label>
            <input
              type="text"
              value={draft.material || ''}
              onChange={(e) => updateField('material', e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
        )}

        {draft.type === 'wip_gdoc' && (
          <div>
            <label className={LABEL_CLASS}>Посилання Google Docs</label>
            <input
              type="url"
              value={draft.gdocGuestUrl || ''}
              onChange={(e) => updateField('gdocGuestUrl', e.target.value)}
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>
        )}
      </div>

      {/* Description & Sample Excerpt */}
      <div>
        <label className={LABEL_CLASS}>Опис у крамниці</label>
        <textarea
          rows={3}
          value={draft.description}
          onChange={(e) => updateField('description', e.target.value)}
          className={`${INPUT_CLASS} leading-relaxed`}
        />
      </div>

      <div>
        <label className={LABEL_CLASS}>Ознайомчий фрагмент</label>
        <textarea
          rows={6}
          value={draft.sampleExcerpt || ''}
          onChange={(e) => updateField('sampleExcerpt', e.target.value)}
          className={`${INPUT_CLASS} leading-relaxed`}
        />
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
        <button
          type="button"
          disabled={saving}
          onClick={onCancel}
          className="min-h-[40px] px-4 py-2 rounded-lg bg-paper-warm dark:bg-night-elevated hover:bg-paper-sand dark:hover:bg-night-muted text-xs font-medium text-ink dark:text-cream transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
        >
          Скасувати
        </button>
        <button
          type="submit"
          disabled={saving || uploadingCover}
          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-ink text-paper dark:bg-cream dark:text-ink text-xs font-semibold hover:opacity-90 active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
        >
          {saving ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          ) : (
            <Save className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{saving ? 'Збереження...' : 'Зберегти зміни'}</span>
        </button>
      </div>
    </form>
  );
});
