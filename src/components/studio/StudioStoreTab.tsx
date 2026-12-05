import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  Download,
  FileText,
  MoreHorizontal,
  Palette,
  PenTool,
  Percent,
  Plus,
  RotateCcw,
  Save,
  Sliders,
  Tablet,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  getEffectivePriceUah,
  parseStoreProductPromo,
  serializeStoreProductPromoLabel,
  type GcsMissingMediaFile,
  type ProductType,
  type StoreProduct,
} from '../../types.ts';
import {
  clearDraft,
  loadDraft,
  saveDraft,
  STUDIO_STORE_NEW_DRAFT_KEY,
} from '../../utils/draftStorage.ts';
import { readImageAsOptimizedDataUrl } from '../../utils/imageUpload.ts';
import { EditorialImage } from '../EditorialImage.tsx';
import { ProseTextarea } from '../ProseTextarea.tsx';
import { AntiFrameIcon } from '../StoreIcons.tsx';
import { StudioAccordionSection } from './StudioAccordion.tsx';
import {
  COVER_PRESETS,
  formatFileSize,
  STUDIO_INPUT_CLASS,
  STUDIO_INPUT_SM_CLASS,
  STUDIO_LABEL_CLASS,
  type GetAuthHeadersFn,
} from './studioShared.ts';

type CreateAccordionKey = 'main' | 'pricing' | 'format' | 'texts';
type EditAccordionKey = 'main' | 'texts' | 'pricing' | 'format';

interface StoreNewProductDraft {
  newProdType: ProductType;
  newProdTitle: string;
  newProdSubtitle: string;
  newProdCover: string;
  newProdPrice: string;
  newProdDiscount: string;
  newProdPromoActive: boolean;
  newProdPromoLabel: string;
  newProdIsBestseller: boolean;
  newProdPromoEndsAt: string;
  newProdProgress: string;
  newProdGdocUrl: string;
  newProdFormats: string;
  newProdPages: string;
  newProdEbookMeta: {
    fileName: string;
    mimeType: string;
    fileSize: number;
    storageKey: string;
  } | null;
  newProdBinding: string;
  newProdDimensions: string;
  newProdMaterial: string;
  newProdDesc: string;
  newProdExcerpt: string;
}

function isMeaningfulStoreDraft(d: Partial<StoreNewProductDraft> | null): boolean {
  if (!d) return false;
  return Boolean(
    d.newProdTitle?.trim() ||
      d.newProdSubtitle?.trim() ||
      d.newProdDesc?.trim() ||
      d.newProdExcerpt?.trim() ||
      d.newProdGdocUrl?.trim() ||
      d.newProdEbookMeta ||
      d.newProdPromoLabel?.trim() ||
      d.newProdPromoEndsAt ||
      d.newProdPromoActive ||
      d.newProdIsBestseller ||
      (Number(d.newProdDiscount) || 0) > 0
  );
}

interface StudioStoreTabProps {
  products: StoreProduct[];
  setProducts: (updater: (prev: StoreProduct[]) => StoreProduct[]) => void;
  loading: boolean;
  getAuthHeaders: GetAuthHeadersFn;
  setFeedback: (msg: string | null) => void;
  onCatalogUpdated: () => void;
  isCreatingNew: boolean;
  setIsCreatingNew: (val: boolean) => void;
  missingFiles?: GcsMissingMediaFile[];
}

function renderTypeIcon(type: ProductType) {
  switch (type) {
    case 'ebook':
      return <Tablet className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />;
    case 'paper_book':
      return <BookOpen className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />;
    case 'wip_gdoc':
      return <PenTool className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />;
    case 'poem_frame':
      return <AntiFrameIcon className="w-3.5 h-3.5 shrink-0" />;
    case 'painting':
      return <Palette className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />;
  }
}

export function StudioStoreTab({
  products,
  setProducts,
  loading,
  getAuthHeaders,
  setFeedback,
  onCatalogUpdated,
  isCreatingNew,
  setIsCreatingNew,
  missingFiles = [],
}: StudioStoreTabProps) {
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [uploadingEbookId, setUploadingEbookId] = useState<string | null>(null);

  const [openCreateSection, setOpenCreateSection] = useState<CreateAccordionKey | null>('main');
  const [openEditSection, setOpenEditSection] = useState<EditAccordionKey | null>('main');

  const [productMenuOpen, setProductMenuOpen] = useState(false);
  const [confirmDeleteProduct, setConfirmDeleteProduct] = useState(false);
  const [ebookMenuOpen, setEbookMenuOpen] = useState(false);
  const [confirmDeleteEbook, setConfirmDeleteEbook] = useState(false);

  // New Product form state (restored from draft if interrupted)
  const [savedNewDraft] = useState<Partial<StoreNewProductDraft> | null>(() =>
    loadDraft<Partial<StoreNewProductDraft>>(STUDIO_STORE_NEW_DRAFT_KEY)
  );
  const [newProdType, setNewProdType] = useState<ProductType>(() =>
    savedNewDraft?.newProdType || 'wip_gdoc'
  );
  const [newProdTitle, setNewProdTitle] = useState(() =>
    typeof savedNewDraft?.newProdTitle === 'string' ? savedNewDraft.newProdTitle : ''
  );
  const [newProdSubtitle, setNewProdSubtitle] = useState(() =>
    typeof savedNewDraft?.newProdSubtitle === 'string' ? savedNewDraft.newProdSubtitle : ''
  );
  const [newProdCover, setNewProdCover] = useState(() =>
    typeof savedNewDraft?.newProdCover === 'string' && savedNewDraft.newProdCover
      ? savedNewDraft.newProdCover
      : COVER_PRESETS[2].url
  );
  const [newProdPrice, setNewProdPrice] = useState(() =>
    typeof savedNewDraft?.newProdPrice === 'string' ? savedNewDraft.newProdPrice : '280'
  );
  const [newProdDiscount, setNewProdDiscount] = useState(() =>
    typeof savedNewDraft?.newProdDiscount === 'string' ? savedNewDraft.newProdDiscount : '0'
  );
  const [newProdPromoActive, setNewProdPromoActive] = useState(() =>
    Boolean(savedNewDraft?.newProdPromoActive)
  );
  const [newProdPromoLabel, setNewProdPromoLabel] = useState(() =>
    typeof savedNewDraft?.newProdPromoLabel === 'string' ? savedNewDraft.newProdPromoLabel : ''
  );
  const [newProdIsBestseller, setNewProdIsBestseller] = useState(() =>
    Boolean(savedNewDraft?.newProdIsBestseller)
  );
  const [newProdPromoEndsAt, setNewProdPromoEndsAt] = useState(() =>
    typeof savedNewDraft?.newProdPromoEndsAt === 'string' ? savedNewDraft.newProdPromoEndsAt : ''
  );
  const [newProdProgress, setNewProdProgress] = useState(() =>
    typeof savedNewDraft?.newProdProgress === 'string' ? savedNewDraft.newProdProgress : 'Розділи 1–3'
  );
  const [newProdGdocUrl, setNewProdGdocUrl] = useState(() =>
    typeof savedNewDraft?.newProdGdocUrl === 'string' ? savedNewDraft.newProdGdocUrl : ''
  );
  const [newProdFormats, setNewProdFormats] = useState(() =>
    typeof savedNewDraft?.newProdFormats === 'string'
      ? savedNewDraft.newProdFormats
      : 'EPUB · PDF · TXT'
  );
  const [newProdPages, setNewProdPages] = useState(() =>
    typeof savedNewDraft?.newProdPages === 'string' ? savedNewDraft.newProdPages : '180'
  );
  const [newProdEbookMeta, setNewProdEbookMeta] = useState<{
    fileName: string;
    mimeType: string;
    fileSize: number;
    storageKey: string;
  } | null>(() =>
    savedNewDraft?.newProdEbookMeta && typeof savedNewDraft.newProdEbookMeta === 'object'
      ? savedNewDraft.newProdEbookMeta
      : null
  );
  const [newProdBinding, setNewProdBinding] = useState(() =>
    typeof savedNewDraft?.newProdBinding === 'string'
      ? savedNewDraft.newProdBinding
      : 'Тверда палітурка'
  );
  const [newProdDimensions, setNewProdDimensions] = useState(() =>
    typeof savedNewDraft?.newProdDimensions === 'string'
      ? savedNewDraft.newProdDimensions
      : '21 × 30 см (А4)'
  );
  const [newProdMaterial, setNewProdMaterial] = useState(() =>
    typeof savedNewDraft?.newProdMaterial === 'string'
      ? savedNewDraft.newProdMaterial
      : 'Загартоване скло, металеві кліпси, бавовняний папір'
  );
  const [newProdDesc, setNewProdDesc] = useState(() =>
    typeof savedNewDraft?.newProdDesc === 'string' ? savedNewDraft.newProdDesc : ''
  );
  const [newProdExcerpt, setNewProdExcerpt] = useState(() =>
    typeof savedNewDraft?.newProdExcerpt === 'string' ? savedNewDraft.newProdExcerpt : ''
  );

  const newProductDraftSnapshot = useMemo<StoreNewProductDraft>(
    () => ({
      newProdType,
      newProdTitle,
      newProdSubtitle,
      newProdCover,
      newProdPrice,
      newProdDiscount,
      newProdPromoActive,
      newProdPromoLabel,
      newProdIsBestseller,
      newProdPromoEndsAt,
      newProdProgress,
      newProdGdocUrl,
      newProdFormats,
      newProdPages,
      newProdEbookMeta,
      newProdBinding,
      newProdDimensions,
      newProdMaterial,
      newProdDesc,
      newProdExcerpt,
    }),
    [
      newProdType,
      newProdTitle,
      newProdSubtitle,
      newProdCover,
      newProdPrice,
      newProdDiscount,
      newProdPromoActive,
      newProdPromoLabel,
      newProdIsBestseller,
      newProdPromoEndsAt,
      newProdProgress,
      newProdGdocUrl,
      newProdFormats,
      newProdPages,
      newProdEbookMeta,
      newProdBinding,
      newProdDimensions,
      newProdMaterial,
      newProdDesc,
      newProdExcerpt,
    ]
  );

  const hasNewProductDraft = useMemo(
    () => isMeaningfulStoreDraft(newProductDraftSnapshot),
    [newProductDraftSnapshot]
  );

  useEffect(() => {
    if (isMeaningfulStoreDraft(newProductDraftSnapshot)) {
      saveDraft(STUDIO_STORE_NEW_DRAFT_KEY, newProductDraftSnapshot);
    } else {
      clearDraft(STUDIO_STORE_NEW_DRAFT_KEY);
    }
  }, [newProductDraftSnapshot]);

  useEffect(() => {
    setProductMenuOpen(false);
    setConfirmDeleteProduct(false);
    setEbookMenuOpen(false);
    setConfirmDeleteEbook(false);
  }, [selectedProductId]);

  const resetNewProductForm = useCallback(() => {
    setNewProdType('wip_gdoc');
    setNewProdTitle('');
    setNewProdSubtitle('');
    setNewProdCover(COVER_PRESETS[2].url);
    setNewProdPrice('280');
    setNewProdDiscount('0');
    setNewProdPromoActive(false);
    setNewProdPromoLabel('');
    setNewProdIsBestseller(false);
    setNewProdPromoEndsAt('');
    setNewProdProgress('Розділи 1–3');
    setNewProdGdocUrl('');
    setNewProdFormats('EPUB · PDF · TXT');
    setNewProdPages('180');
    setNewProdEbookMeta(null);
    setNewProdBinding('Тверда палітурка');
    setNewProdDimensions('21 × 30 см (А4)');
    setNewProdMaterial('Загартоване скло, металеві кліпси, бавовняний папір');
    setNewProdDesc('');
    setNewProdExcerpt('');
    clearDraft(STUDIO_STORE_NEW_DRAFT_KEY);
  }, []);

  useEffect(() => {
    setSelectedProductId((prev) =>
      prev && products.some((p) => p.id === prev) ? prev : products[0]?.id || null
    );
  }, [products]);

  const selectedProduct = products.find((p) => p.id === selectedProductId) || null;

  const updateProductField = <K extends keyof StoreProduct>(
    id: string,
    field: K,
    value: StoreProduct[K]
  ) => {
    setProducts((prev) => prev.map((p) => (p.id === id ? { ...p, [field]: value } : p)));
  };

  const uploadCoverFile = async (file: File, onUrlReady: (url: string) => void, targetKey: string) => {
    setUploadingId(targetKey);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const dataUrl = await readImageAsOptimizedDataUrl(file);

      const response = await fetch('/api/author/upload-cover', {
        method: 'POST',
        headers,
        body: JSON.stringify({ dataUrl }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося завантажити обкладинку.');
        return;
      }
      onUrlReady(data.url);
    } catch {
      setFeedback('Не вдалося завантажити файл зображення.');
    } finally {
      setUploadingId(null);
    }
  };

  const uploadEbookFile = async (file: File, productId?: string) => {
    const targetKey = productId || 'new-ebook';
    setUploadingEbookId(targetKey);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name),
        'X-File-Type': file.type || 'application/octet-stream',
        ...(productId ? { 'X-Product-Id': productId } : {}),
      });
      if (!headers) return;
      const response = await fetch('/api/author/upload-ebook', {
        method: 'POST',
        headers,
        body: file,
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося завантажити файл книги.');
        return;
      }

      if (productId && data.product) {
        setProducts((prev) => prev.map((p) => (p.id === productId ? data.product : p)));
        setFeedback(`Файл «${data.fileName}» збережено у базі даних.`);
        onCatalogUpdated();
      } else {
        setNewProdEbookMeta({
          fileName: data.fileName,
          mimeType: data.mimeType,
          fileSize: data.fileSize,
          storageKey: data.storageKey,
        });
        setFeedback(`Файл «${data.fileName}» підготовлено для нової книги.`);
      }
    } catch {
      setFeedback('Помилка під час завантаження файлу книги.');
    } finally {
      setUploadingEbookId(null);
    }
  };

  const handlePreviewEbookDownload = async (product: StoreProduct) => {
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const res = await fetch(
        `/api/ebooks/${encodeURIComponent(product.id)}/download?preview=author`,
        { headers }
      );
      if (!res.ok) {
        setFeedback('Не вдалося завантажити файл для перевірки.');
        return;
      }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = product.ebookFileName || `${product.id}.txt`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(blobUrl);
    } catch {
      setFeedback('Помилка перевірки файлу.');
    }
  };

  const handleClearExistingEbook = async (productId: string) => {
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const response = await fetch(`/api/author/products/${productId}/ebook`, {
        method: 'DELETE',
        headers,
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося видалити файл книги.');
        return;
      }
      setProducts((prev) => prev.map((p) => (p.id === productId ? data.product : p)));
      setEbookMenuOpen(false);
      setConfirmDeleteEbook(false);
      setFeedback('Файл електронної книги видалено з бази.');
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося видалити файл книги.');
    }
  };

  const handleSaveProduct = async (product: StoreProduct) => {
    setFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch(`/api/author/products/${product.id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(product),
      });
      if (!response.ok) {
        const data = await response.json();
        setFeedback(data.error || 'Помилка збереження.');
        return;
      }
      setSavedId(product.id);
      setTimeout(() => setSavedId(null), 2000);
      setFeedback(`Збережено зміни для «${product.title}».`);
      onCatalogUpdated();
    } catch {
      setFeedback('Помилка збереження.');
    }
  };

  const handleDeleteProduct = async (id: string) => {
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      if (!headers) return;
      const response = await fetch(`/api/author/products/${id}`, {
        method: 'DELETE',
        headers,
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося видалити позицію.');
        return;
      }
      setProducts((prev) => {
        const nextList = prev.filter((p) => p.id !== id);
        if (selectedProductId === id) {
          setSelectedProductId(nextList[0]?.id || null);
        }
        return nextList;
      });
      setProductMenuOpen(false);
      setConfirmDeleteProduct(false);
      setFeedback('Позицію видалено з крамниці.');
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося видалити позицію.');
    }
  };

  const handleCreateProduct = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!newProdTitle.trim()) {
      setOpenCreateSection('main');
      setFeedback('Вкажіть назву нової позиції.');
      return;
    }
    if (!newProdPrice || Number(newProdPrice) < 1) {
      setOpenCreateSection('pricing');
      setFeedback('Вкажіть коректну ціну позиції (від 1 ₴).');
      return;
    }
    if (newProdType === 'wip_gdoc' && !newProdGdocUrl.trim()) {
      setOpenCreateSection('format');
      setFeedback('Вкажіть гостьове посилання Google Docs.');
      return;
    }
    if (!newProdDesc.trim()) {
      setOpenCreateSection('texts');
      setFeedback('Додайте опис позиції для вітрини крамниці.');
      return;
    }

    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      if (!headers) return;
      const response = await fetch('/api/author/products', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          type: newProdType,
          title: newProdTitle,
          subtitle: newProdSubtitle,
          coverImage: newProdCover,
          priceUah: Number(newProdPrice),
          discountPercent: Number(newProdDiscount),
          promoActive: newProdPromoActive,
          promoLabel: serializeStoreProductPromoLabel({
            promoLabel: newProdPromoLabel,
            isBestseller: newProdIsBestseller,
            promoEndsAt: newProdPromoEndsAt,
          }),
          progressLabel: newProdProgress,
          gdocGuestUrl: newProdGdocUrl,
          formats: newProdFormats,
          pages: Number(newProdPages),
          ebookFileName: newProdEbookMeta?.fileName,
          ebookMimeType: newProdEbookMeta?.mimeType,
          ebookFileSize: newProdEbookMeta?.fileSize,
          ebookStorageKey: newProdEbookMeta?.storageKey,
          binding: newProdBinding,
          dimensions: newProdDimensions,
          material: newProdMaterial,
          description: newProdDesc,
          sampleExcerpt: newProdExcerpt,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFeedback(data.error || 'Не вдалося додати видання.');
        return;
      }
      setProducts((prev) => [data.product, ...prev]);
      setSelectedProductId(data.product.id);
      resetNewProductForm();
      setFeedback('Нову позицію додано до крамниці.');
      setIsCreatingNew(false);
      onCatalogUpdated();
    } catch {
      setFeedback('Не вдалося додати видання.');
    }
  };

  if (isCreatingNew) {
    return (
      <form onSubmit={handleCreateProduct} className="max-w-3xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-2">
          <div>
            <h4 className="text-base font-semibold text-ink dark:text-cream-soft">
              Нова позиція у крамниці
            </h4>
            <p className="text-xs text-ink-muted dark:text-sandstone">
              Заповніть розділи нижче — чернетка зберігається автоматично.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setIsCreatingNew(false)}
            className="btn-editorial-secondary min-h-[40px]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Назад до каталогу</span>
          </button>
        </div>

        {hasNewProductDraft && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl bg-[#EEF3E8] dark:bg-night-elevated text-xs">
            <span className="text-[#1F4229] dark:text-cream font-medium">
              Чернетку нової позиції збережено автоматично.
            </span>
            <button
              type="button"
              onClick={() => {
                resetNewProductForm();
                setFeedback('Чернетку очищено.');
              }}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-2.5 rounded-lg text-xs font-medium text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat/60 dark:hover:bg-night-hover cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Очистити чернетку</span>
            </button>
          </div>
        )}

        <StudioAccordionSection
          title="Основне та обкладинка"
          subtitle="Тип позиції, назва, підзаголовок і візуальна обкладинка"
          icon={renderTypeIcon(newProdType)}
          isOpen={openCreateSection === 'main'}
          onToggle={() => setOpenCreateSection((prev) => (prev === 'main' ? null : 'main'))}
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className={STUDIO_LABEL_CLASS}>Тип позиції</label>
              <select
                value={newProdType}
                onChange={(e) => setNewProdType(e.target.value as ProductType)}
                className={STUDIO_INPUT_CLASS}
              >
                <option value="wip_gdoc">Роман у роботі (Google Документ)</option>
                <option value="ebook">Електронна книга</option>
                <option value="paper_book">Паперова книга (фізична)</option>
                <option value="poem_frame">Тіло вірша (скляна антирамка)</option>
                <option value="painting">Оригінальна картина (живопис)</option>
              </select>
            </div>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Назва *</label>
              <input
                type="text"
                value={newProdTitle}
                onChange={(e) => setNewProdTitle(e.target.value)}
                placeholder="Наприклад: Готель біля залізниці"
                className={STUDIO_INPUT_CLASS}
              />
            </div>
          </div>

          <div>
            <label className={STUDIO_LABEL_CLASS}>Підзаголовок</label>
            <input
              type="text"
              value={newProdSubtitle}
              onChange={(e) => setNewProdSubtitle(e.target.value)}
              placeholder="Коротке уточнення формату"
              className={STUDIO_INPUT_CLASS}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center pt-1">
            <div className="sm:col-span-3 max-w-[130px]">
              <EditorialImage
                src={newProdCover}
                alt="Прев’ю обкладинки"
                titleFallback="Обкладинка"
                aspectClassName="aspect-[3/4]"
                className="rounded-lg"
              />
            </div>
            <div className="sm:col-span-9 space-y-2.5">
              <label className={STUDIO_LABEL_CLASS}>Обкладинка / фото</label>
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={newProdCover}
                  onChange={(e) => setNewProdCover(e.target.value)}
                  className={`flex-1 min-w-[180px] ${STUDIO_INPUT_SM_CLASS} font-mono`}
                />
                <label className="btn-editorial-secondary min-h-[40px] cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{uploadingId === 'new-product' ? 'Завантаження...' : 'Завантажити фото'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) uploadCoverFile(f, (url) => setNewProdCover(url), 'new-product');
                    }}
                    className="hidden"
                  />
                </label>
              </div>
              <p className="text-xs text-ink-muted dark:text-sandstone">
                Вставте посилання або оберіть один із готових варіантів нижче.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {COVER_PRESETS.map((preset) => (
                  <button
                    key={preset.url}
                    type="button"
                    onClick={() => setNewProdCover(preset.url)}
                    className={`min-h-[40px] px-3 py-1.5 text-xs rounded-lg cursor-pointer transition-colors ${
                      newProdCover === preset.url
                        ? 'bg-paper-sand dark:bg-night-elevated text-pine dark:text-silver font-medium'
                        : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-hover'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </StudioAccordionSection>

        <StudioAccordionSection
          title="Ціна, знижка й акція"
          subtitle="Базова ціна у гривнях, промо-позначка та таймер акції"
          icon={<Percent className="w-4 h-4" />}
          badge={
            <span className="font-mono text-xs tabular-nums text-ink-muted dark:text-sandstone">
              {Number(newProdPrice) || 0} ₴
            </span>
          }
          isOpen={openCreateSection === 'pricing'}
          onToggle={() => setOpenCreateSection((prev) => (prev === 'pricing' ? null : 'pricing'))}
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={STUDIO_LABEL_CLASS}>Ціна (₴) *</label>
              <input
                type="number"
                min={1}
                value={newProdPrice}
                onChange={(e) => setNewProdPrice(e.target.value)}
                className={`${STUDIO_INPUT_CLASS} font-mono tabular-nums`}
              />
            </div>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Знижка (%)</label>
              <input
                type="number"
                min={0}
                max={90}
                value={newProdDiscount}
                onChange={(e) => setNewProdDiscount(e.target.value)}
                className={`${STUDIO_INPUT_CLASS} font-mono tabular-nums`}
              />
            </div>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Текст акції</label>
              <input
                type="text"
                value={newProdPromoLabel}
                onChange={(e) => setNewProdPromoLabel(e.target.value)}
                placeholder="Ранній доступ"
                className={STUDIO_INPUT_CLASS}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
            <div className="flex flex-wrap items-center gap-4 min-h-[40px]">
              <label className="inline-flex items-center gap-2 min-h-[40px] text-xs text-ink dark:text-cream-soft cursor-pointer">
                <input
                  type="checkbox"
                  checked={newProdPromoActive}
                  onChange={(e) => setNewProdPromoActive(e.target.checked)}
                  className="accent-pine dark:accent-silver w-4 h-4"
                />
                <span>Увімкнути акцію одразу</span>
              </label>
              <label className="inline-flex items-center gap-2 min-h-[40px] text-xs text-ink dark:text-cream-soft cursor-pointer">
                <input
                  type="checkbox"
                  checked={newProdIsBestseller}
                  onChange={(e) => setNewProdIsBestseller(e.target.checked)}
                  className="accent-pine dark:accent-silver w-4 h-4"
                />
                <span>Бестселлер</span>
              </label>
            </div>
            <div>
              <label className={STUDIO_LABEL_CLASS}>Таймер акції (до дати й часу)</label>
              <input
                type="datetime-local"
                value={newProdPromoEndsAt}
                onChange={(e) => setNewProdPromoEndsAt(e.target.value)}
                className={`${STUDIO_INPUT_SM_CLASS} font-mono`}
              />
              <p className="text-xs text-ink-muted dark:text-sandstone mt-1">
                Залиште порожнім, якщо акція безстрокова.
              </p>
            </div>
          </div>
        </StudioAccordionSection>

        {newProdType !== 'painting' && (
          <StudioAccordionSection
            title="Параметри формату"
            subtitle="Спеціальні поля для вибраного типу видання"
            icon={<Sliders className="w-4 h-4" />}
            isOpen={openCreateSection === 'format'}
            onToggle={() => setOpenCreateSection((prev) => (prev === 'format' ? null : 'format'))}
          >
            {newProdType === 'wip_gdoc' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className={STUDIO_LABEL_CLASS}>Гостьове посилання Google Docs *</label>
                  <input
                    type="url"
                    value={newProdGdocUrl}
                    onChange={(e) => setNewProdGdocUrl(e.target.value)}
                    placeholder="https://docs.google.com/document/d/.../view"
                    className={`${STUDIO_INPUT_CLASS} font-mono text-xs`}
                  />
                  <p className="text-xs text-ink-muted dark:text-sandstone mt-1">
                    Посилання відкриється покупцю одразу після оплати.
                  </p>
                </div>
                <div>
                  <label className={STUDIO_LABEL_CLASS}>Прогрес написання</label>
                  <input
                    type="text"
                    value={newProdProgress}
                    onChange={(e) => setNewProdProgress(e.target.value)}
                    className={STUDIO_INPUT_CLASS}
                  />
                </div>
              </div>
            )}

            {newProdType === 'ebook' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className={STUDIO_LABEL_CLASS}>Формати</label>
                    <input
                      type="text"
                      value={newProdFormats}
                      onChange={(e) => setNewProdFormats(e.target.value)}
                      className={STUDIO_INPUT_CLASS}
                    />
                  </div>
                  <div>
                    <label className={STUDIO_LABEL_CLASS}>Кількість сторінок</label>
                    <input
                      type="number"
                      value={newProdPages}
                      onChange={(e) => setNewProdPages(e.target.value)}
                      className={`${STUDIO_INPUT_CLASS} font-mono tabular-nums`}
                    />
                  </div>
                </div>

                <div className="p-3.5 bg-paper-warm dark:bg-night-elevated rounded-xl flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-ink dark:text-cream-soft">
                      Файл електронної книги
                    </p>
                    <p className="text-xs text-ink-muted dark:text-sandstone">
                      {newProdEbookMeta
                        ? `${newProdEbookMeta.fileName} (${formatFileSize(newProdEbookMeta.fileSize)})`
                        : 'EPUB, PDF, FB2, MOBI або TXT — до 40 МБ.'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="btn-editorial-primary min-h-[40px] cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>
                        {uploadingEbookId === 'new-ebook'
                          ? 'Завантаження...'
                          : newProdEbookMeta
                            ? 'Змінити файл'
                            : 'Завантажити книгу'}
                      </span>
                      <input
                        type="file"
                        accept=".epub,.pdf,.fb2,.mobi,.azw3,.txt,.rtf,.docx,.zip"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) uploadEbookFile(f);
                          e.target.value = '';
                        }}
                        className="hidden"
                      />
                    </label>
                    {newProdEbookMeta && (
                      <button
                        type="button"
                        onClick={() => setNewProdEbookMeta(null)}
                        className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-hover cursor-pointer"
                        aria-label="Прибрати файл"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {newProdType === 'paper_book' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className={STUDIO_LABEL_CLASS}>Тип палітурки</label>
                  <input
                    type="text"
                    value={newProdBinding}
                    onChange={(e) => setNewProdBinding(e.target.value)}
                    className={STUDIO_INPUT_CLASS}
                  />
                </div>
                <div>
                  <label className={STUDIO_LABEL_CLASS}>Кількість сторінок</label>
                  <input
                    type="number"
                    value={newProdPages}
                    onChange={(e) => setNewProdPages(e.target.value)}
                    className={`${STUDIO_INPUT_CLASS} font-mono tabular-nums`}
                  />
                </div>
              </div>
            )}

            {newProdType === 'poem_frame' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className={STUDIO_LABEL_CLASS}>Розміри антирамки</label>
                  <input
                    type="text"
                    value={newProdDimensions}
                    onChange={(e) => setNewProdDimensions(e.target.value)}
                    className={STUDIO_INPUT_CLASS}
                  />
                </div>
                <div>
                  <label className={STUDIO_LABEL_CLASS}>Матеріал</label>
                  <input
                    type="text"
                    value={newProdMaterial}
                    onChange={(e) => setNewProdMaterial(e.target.value)}
                    className={STUDIO_INPUT_CLASS}
                  />
                </div>
              </div>
            )}
          </StudioAccordionSection>
        )}

        <StudioAccordionSection
          title="Опис та ознайомчий уривок"
          subtitle="Анотація для картки товару та фрагмент для читача"
          icon={<FileText className="w-4 h-4" />}
          isOpen={openCreateSection === 'texts'}
          onToggle={() => setOpenCreateSection((prev) => (prev === 'texts' ? null : 'texts'))}
        >
          <ProseTextarea
            label="Опис *"
            rows={5}
            minHeightClass="min-h-[140px]"
            statsMode="chars"
            value={newProdDesc}
            onChange={setNewProdDesc}
            placeholder="Анотація, ідея книжки або деталі видання..."
            fullscreenTitle="Опис позиції у крамниці"
          />

          <ProseTextarea
            label="Ознайомчий уривок"
            rows={9}
            minHeightClass="min-h-[220px]"
            statsMode="pages"
            value={newProdExcerpt}
            onChange={setNewProdExcerpt}
            placeholder="Вставте ознайомчий фрагмент прози або тексту..."
            helperText="Абзаци, пробіли й переноси рядків зберігаються для читача."
            fullscreenTitle="Ознайомчий уривок"
          />
        </StudioAccordionSection>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button type="submit" className="btn-editorial-primary min-h-[40px]">
            <Plus className="w-4 h-4" />
            <span>Додати до крамниці</span>
          </button>
          <button
            type="button"
            onClick={() => setIsCreatingNew(false)}
            className="btn-editorial-secondary min-h-[40px]"
          >
            Скасувати
          </button>
        </div>
      </form>
    );
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-12 rounded-xl bg-paper-oat dark:bg-night-card animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-4 h-64 rounded-xl bg-paper-oat dark:bg-night-card animate-pulse" />
          <div className="lg:col-span-8 h-96 rounded-xl bg-paper-oat dark:bg-night-card animate-pulse" />
        </div>
      </div>
    );
  }

  const missingEbooks = missingFiles.filter((file) => file.kind === 'ebook');

  return (
    <div className="space-y-5">
      {missingEbooks.length > 0 && (
        <div
          role="alert"
          className="px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300/80 dark:border-amber-700/60 flex items-start gap-2.5 text-xs text-amber-950 dark:text-amber-100"
        >
          <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">
              Увага: для {missingEbooks.length} електронних книг не знайдено файл на диску чи в бакеті GCS:
            </p>
            <ul className="list-disc pl-4 space-y-0.5">
              {missingEbooks.map((f) => (
                <li key={f.id}>
                  <span className={f.hasPaidOrders ? 'font-bold' : 'font-medium'}>{f.title}</span>
                  {f.hasPaidOrders ? ' — є оплачені замовлення, перезавантажте файл!' : ''}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {/* Split Master-Detail Store Catalog */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Product List */}
        <div className="lg:col-span-4 rounded-xl space-y-1.5">
          {products.length === 0 ? (
            <div className="p-6 text-center text-xs text-ink-muted dark:text-sandstone rounded-xl bg-paper dark:bg-night-card">
              У крамниці ще немає товарів.
            </div>
          ) : (
            products.map((prod) => {
              const isActive = prod.id === selectedProduct?.id;
              const price = getEffectivePriceUah(prod);
              return (
                <button
                  key={prod.id}
                  type="button"
                  onClick={() => setSelectedProductId(prod.id)}
                  className={`w-full min-h-[48px] px-3.5 py-3 rounded-xl text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[#F2F6EE] dark:bg-night-elevated text-pine-dark dark:text-silver'
                      : 'bg-paper dark:bg-night-card hover:bg-paper-warm dark:hover:bg-night-hover text-ink dark:text-cream-soft'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className={isActive ? 'text-pine dark:text-silver' : 'text-ink-muted dark:text-sandstone'}>
                      {renderTypeIcon(prod.type)}
                    </span>
                    <span className={`text-xs truncate ${isActive ? 'font-semibold' : 'font-medium'}`}>
                      {prod.title}
                    </span>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-ink-muted dark:text-sandstone shrink-0">
                    {price} ₴
                  </span>
                </button>
              );
            })
          )}
        </div>

        {/* Right: Single-Elevation Detail Editor with Accordions */}
        {selectedProduct && (
          <div className="lg:col-span-8 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
              <div className="min-w-0 flex-1">
                <h4 className="text-lg font-semibold text-ink dark:text-cream-soft truncate">
                  {selectedProduct.title}
                </h4>
              </div>

              <div className="flex items-center gap-2 shrink-0 relative">
                <span className="font-mono text-sm font-semibold text-ink dark:text-cream-soft tabular-nums">
                  {getEffectivePriceUah(selectedProduct)} ₴
                  {(selectedProduct.discountPercent || 0) > 0 && (
                    <span className="ml-1.5 text-xs text-ink-muted line-through">
                      {selectedProduct.priceUah} ₴
                    </span>
                  )}
                </span>

                <button
                  type="button"
                  onClick={() => {
                    setProductMenuOpen((prev) => !prev);
                    setConfirmDeleteProduct(false);
                  }}
                  className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-hover transition-colors cursor-pointer"
                  aria-label={`Дії для ${selectedProduct.title}`}
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>

                {productMenuOpen && (
                  <div className="absolute right-0 top-full mt-1.5 z-30 w-56 rounded-xl bg-paper dark:bg-night-elevated border border-paper-sand dark:border-night-hover shadow-lg p-1.5 space-y-1">
                    {!confirmDeleteProduct ? (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteProduct(true)}
                        className="w-full min-h-[40px] px-3 py-2 rounded-lg text-left text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center gap-2 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Видалити позицію</span>
                      </button>
                    ) : (
                      <div className="p-2 space-y-2">
                        <p className="text-xs text-ink dark:text-cream-soft">
                          Видалити «{selectedProduct.title}» з крамниці?
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleDeleteProduct(selectedProduct.id)}
                            className="flex-1 min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 cursor-pointer"
                          >
                            Підтвердити
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteProduct(false);
                              setProductMenuOpen(false);
                            }}
                            className="min-h-[40px] px-3 py-1.5 rounded-lg text-xs text-ink-muted dark:text-sandstone hover:bg-paper-oat dark:hover:bg-night-hover cursor-pointer"
                          >
                            Скасувати
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <StudioAccordionSection
              title="Назва й обкладинка"
              subtitle="Основні відомості та зображення позиції на вітрині"
              icon={renderTypeIcon(selectedProduct.type)}
              isOpen={openEditSection === 'main'}
              onToggle={() => setOpenEditSection((prev) => (prev === 'main' ? null : 'main'))}
            >
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
                <div className="md:col-span-3 max-w-[140px]">
                  <EditorialImage
                    src={selectedProduct.coverImage}
                    alt={selectedProduct.title}
                    titleFallback={selectedProduct.title}
                    aspectClassName="aspect-[3/4]"
                    className="rounded-lg"
                  />
                </div>

                <div className="md:col-span-9 space-y-3">
                  <div>
                    <label className={STUDIO_LABEL_CLASS}>Обкладинка (URL або файл)</label>
                    <div className="flex flex-wrap gap-2">
                      <input
                        type="text"
                        value={selectedProduct.coverImage}
                        onChange={(e) => updateProductField(selectedProduct.id, 'coverImage', e.target.value)}
                        className={`flex-1 min-w-[180px] ${STUDIO_INPUT_SM_CLASS} font-mono`}
                      />
                      <label className="btn-editorial-secondary min-h-[40px] py-1.5 px-3 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        <span>
                          {uploadingId === selectedProduct.id ? 'Завантаження...' : 'Завантажити фото'}
                        </span>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) {
                              uploadCoverFile(
                                f,
                                (url) => updateProductField(selectedProduct.id, 'coverImage', url),
                                selectedProduct.id
                              );
                            }
                          }}
                          className="hidden"
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {COVER_PRESETS.map((preset) => (
                        <button
                          key={preset.url}
                          type="button"
                          onClick={() => updateProductField(selectedProduct.id, 'coverImage', preset.url)}
                          className={`min-h-[40px] px-3 py-1.5 text-xs rounded-lg cursor-pointer transition-colors ${
                            selectedProduct.coverImage === preset.url
                              ? 'bg-paper-sand dark:bg-night-elevated text-pine dark:text-silver font-medium'
                              : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-warm dark:hover:bg-night-hover'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className={STUDIO_LABEL_CLASS}>Назва</label>
                      <input
                        type="text"
                        value={selectedProduct.title}
                        onChange={(e) => updateProductField(selectedProduct.id, 'title', e.target.value)}
                        className={STUDIO_INPUT_SM_CLASS}
                      />
                    </div>
                    <div>
                      <label className={STUDIO_LABEL_CLASS}>Підзаголовок</label>
                      <input
                        type="text"
                        value={selectedProduct.subtitle}
                        onChange={(e) => updateProductField(selectedProduct.id, 'subtitle', e.target.value)}
                        className={STUDIO_INPUT_SM_CLASS}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </StudioAccordionSection>

            <StudioAccordionSection
              title="Опис та ознайомчий уривок"
              subtitle="Текст картки товару та фрагмент для читача"
              icon={<FileText className="w-4 h-4" />}
              isOpen={openEditSection === 'texts'}
              onToggle={() => setOpenEditSection((prev) => (prev === 'texts' ? null : 'texts'))}
            >
              <ProseTextarea
                label="Опис у крамниці"
                rows={5}
                minHeightClass="min-h-[135px]"
                statsMode="chars"
                value={selectedProduct.description}
                onChange={(val) => updateProductField(selectedProduct.id, 'description', val)}
                placeholder="Анотація або деталі видання..."
                fullscreenTitle={`${selectedProduct.title} — Опис`}
              />
              <ProseTextarea
                label="Ознайомчий уривок"
                rows={8}
                minHeightClass="min-h-[210px]"
                statsMode="pages"
                value={selectedProduct.sampleExcerpt}
                onChange={(val) => updateProductField(selectedProduct.id, 'sampleExcerpt', val)}
                placeholder="Ознайомчий фрагмент тексту для читача..."
                helperText="Абзаци, пробіли й переноси рядків зберігаються."
                fullscreenTitle={`${selectedProduct.title} — Ознайомчий уривок`}
              />
            </StudioAccordionSection>

            <StudioAccordionSection
              title="Ціна, знижка й акція"
              subtitle="Вартість, відсоток знижки, бестселлер і таймер"
              icon={<Percent className="w-4 h-4" />}
              badge={
                <span className="font-mono text-xs tabular-nums text-ink-muted dark:text-sandstone">
                  {getEffectivePriceUah(selectedProduct)} ₴
                </span>
              }
              isOpen={openEditSection === 'pricing'}
              onToggle={() => setOpenEditSection((prev) => (prev === 'pricing' ? null : 'pricing'))}
            >
              {(() => {
                const parsedPromo = parseStoreProductPromo(selectedProduct);
                return (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                      <div>
                        <label className={STUDIO_LABEL_CLASS}>Ціна (₴)</label>
                        <input
                          type="number"
                          min={1}
                          value={selectedProduct.priceUah}
                          onChange={(e) =>
                            updateProductField(selectedProduct.id, 'priceUah', Number(e.target.value))
                          }
                          className={`${STUDIO_INPUT_SM_CLASS} font-mono tabular-nums`}
                        />
                      </div>
                      <div>
                        <label className={STUDIO_LABEL_CLASS}>Знижка (%)</label>
                        <input
                          type="number"
                          min={0}
                          max={90}
                          value={selectedProduct.discountPercent ?? 0}
                          onChange={(e) =>
                            updateProductField(selectedProduct.id, 'discountPercent', Number(e.target.value))
                          }
                          className={`${STUDIO_INPUT_SM_CLASS} font-mono tabular-nums`}
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className={STUDIO_LABEL_CLASS}>Назва акції</label>
                        <input
                          type="text"
                          value={parsedPromo.cleanPromoLabel}
                          onChange={(e) =>
                            updateProductField(
                              selectedProduct.id,
                              'promoLabel',
                              serializeStoreProductPromoLabel({
                                promoLabel: e.target.value,
                                isBestseller: parsedPromo.isBestseller,
                                promoEndsAt: parsedPromo.promoEndsAt,
                              })
                            )
                          }
                          placeholder="Наприклад: Осіння пропозиція"
                          className={STUDIO_INPUT_SM_CLASS}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                      <div className="flex flex-wrap items-center gap-4 min-h-[40px]">
                        <label className="inline-flex items-center gap-2 min-h-[40px] text-xs text-ink dark:text-cream-soft cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(selectedProduct.promoActive)}
                            onChange={(e) =>
                              updateProductField(selectedProduct.id, 'promoActive', e.target.checked)
                            }
                            className="accent-pine dark:accent-silver w-4 h-4"
                          />
                          <span>Акція активна на вітрині</span>
                        </label>

                        <label className="inline-flex items-center gap-2 min-h-[40px] text-xs text-ink dark:text-cream-soft cursor-pointer">
                          <input
                            type="checkbox"
                            checked={parsedPromo.isBestseller}
                            onChange={(e) =>
                              updateProductField(
                                selectedProduct.id,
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

                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <label className={STUDIO_LABEL_CLASS}>Таймер закінчення акції</label>
                          {parsedPromo.promoEndsAt && (
                            <button
                              type="button"
                              onClick={() =>
                                updateProductField(
                                  selectedProduct.id,
                                  'promoLabel',
                                  serializeStoreProductPromoLabel({
                                    promoLabel: parsedPromo.cleanPromoLabel,
                                    isBestseller: parsedPromo.isBestseller,
                                    promoEndsAt: '',
                                  })
                                )
                              }
                              className="min-h-[40px] px-2 text-xs text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft cursor-pointer"
                            >
                              Скинути
                            </button>
                          )}
                        </div>
                        <input
                          type="datetime-local"
                          value={parsedPromo.promoEndsAt}
                          onChange={(e) =>
                            updateProductField(
                              selectedProduct.id,
                              'promoLabel',
                              serializeStoreProductPromoLabel({
                                promoLabel: parsedPromo.cleanPromoLabel,
                                isBestseller: parsedPromo.isBestseller,
                                promoEndsAt: e.target.value,
                              })
                            )
                          }
                          className={`${STUDIO_INPUT_SM_CLASS} font-mono`}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-ink-muted dark:text-sandstone">
                      <span>Залиште таймер порожнім, щоб акція діяла без обмеження часу.</span>
                      <span className="font-mono tabular-nums">
                        На вітрині:{' '}
                        <strong className="text-ink dark:text-[#EDEAE4]">
                          {getEffectivePriceUah(selectedProduct)} ₴
                        </strong>
                      </span>
                    </div>
                  </div>
                );
              })()}
            </StudioAccordionSection>

            {selectedProduct.type !== 'painting' && (
              <StudioAccordionSection
                title="Параметри формату"
                subtitle="Файл книги, посилання Google Docs або фізичні характеристики"
                icon={<Sliders className="w-4 h-4" />}
                isOpen={openEditSection === 'format'}
                onToggle={() => setOpenEditSection((prev) => (prev === 'format' ? null : 'format'))}
              >
                {selectedProduct.type === 'wip_gdoc' && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div className="md:col-span-2">
                      <label className={STUDIO_LABEL_CLASS}>Гостьове посилання Google Docs</label>
                      <input
                        type="url"
                        value={selectedProduct.gdocGuestUrl || ''}
                        onChange={(e) =>
                          updateProductField(selectedProduct.id, 'gdocGuestUrl', e.target.value)
                        }
                        className={`${STUDIO_INPUT_SM_CLASS} font-mono`}
                      />
                    </div>
                    <div>
                      <label className={STUDIO_LABEL_CLASS}>Прогрес розділів</label>
                      <input
                        type="text"
                        value={selectedProduct.progressLabel || ''}
                        onChange={(e) =>
                          updateProductField(selectedProduct.id, 'progressLabel', e.target.value)
                        }
                        className={STUDIO_INPUT_SM_CLASS}
                      />
                    </div>
                  </div>
                )}

                {selectedProduct.type === 'ebook' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className={STUDIO_LABEL_CLASS}>Формати</label>
                        <input
                          type="text"
                          value={selectedProduct.formats || ''}
                          onChange={(e) =>
                            updateProductField(selectedProduct.id, 'formats', e.target.value)
                          }
                          className={STUDIO_INPUT_SM_CLASS}
                        />
                      </div>
                      <div>
                        <label className={STUDIO_LABEL_CLASS}>Сторінок</label>
                        <input
                          type="number"
                          value={selectedProduct.pages || 160}
                          onChange={(e) =>
                            updateProductField(selectedProduct.id, 'pages', Number(e.target.value))
                          }
                          className={`${STUDIO_INPUT_SM_CLASS} font-mono tabular-nums`}
                        />
                      </div>
                      <div>
                        <label className={STUDIO_LABEL_CLASS}>Рік видання</label>
                        <input
                          type="number"
                          value={selectedProduct.year || 2026}
                          onChange={(e) =>
                            updateProductField(selectedProduct.id, 'year', Number(e.target.value))
                          }
                          className={`${STUDIO_INPUT_SM_CLASS} font-mono tabular-nums`}
                        />
                      </div>
                    </div>

                    <div className="p-3.5 bg-paper-warm dark:bg-night-elevated rounded-xl space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-semibold text-ink dark:text-cream-soft">
                            Файл електронної книги
                          </p>
                          <p className="text-xs text-ink-muted dark:text-sandstone">
                            EPUB, PDF, FB2, MOBI, TXT — передається покупцю після оплати.
                          </p>
                        </div>
                        <label className="btn-editorial-primary min-h-[40px] cursor-pointer py-1.5 px-3">
                          <Upload className="w-3.5 h-3.5" />
                          <span>
                            {uploadingEbookId === selectedProduct.id
                              ? 'Завантаження...'
                              : selectedProduct.ebookFileName
                                ? 'Замінити файл'
                                : 'Завантажити файл'}
                          </span>
                          <input
                            type="file"
                            accept=".epub,.pdf,.fb2,.mobi,.azw3,.txt,.rtf,.docx,.zip"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) uploadEbookFile(f, selectedProduct.id);
                              e.target.value = '';
                            }}
                            className="hidden"
                          />
                        </label>
                      </div>

                      {selectedProduct.ebookFileName ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <FileText className="w-4 h-4 text-pine dark:text-silver shrink-0" />
                            <span className="text-xs font-mono text-ink dark:text-cream-soft truncate">
                              {selectedProduct.ebookFileName}
                            </span>
                            {selectedProduct.ebookFileSize && (
                              <span className="text-xs font-mono text-ink-muted dark:text-sandstone tabular-nums shrink-0">
                                ({formatFileSize(selectedProduct.ebookFileSize)})
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0 relative">
                            <button
                              type="button"
                              onClick={() => handlePreviewEbookDownload(selectedProduct)}
                              className="btn-editorial-secondary min-h-[40px] py-1.5 px-3 text-xs"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Перевірити</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEbookMenuOpen((prev) => !prev);
                                setConfirmDeleteEbook(false);
                              }}
                              className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft hover:bg-paper-oat dark:hover:bg-night-hover cursor-pointer"
                              aria-label="Дії з файлом книги"
                            >
                              <MoreHorizontal className="w-4 h-4" />
                            </button>

                            {ebookMenuOpen && (
                              <div className="absolute right-0 top-full mt-1.5 z-30 w-56 rounded-xl bg-paper dark:bg-night-card border border-paper-sand dark:border-night-hover shadow-lg p-1.5 space-y-1">
                                {!confirmDeleteEbook ? (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteEbook(true)}
                                    className="w-full min-h-[40px] px-3 py-2 rounded-lg text-left text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center gap-2 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    <span>Видалити файл книги</span>
                                  </button>
                                ) : (
                                  <div className="p-2 space-y-2">
                                    <p className="text-xs text-ink dark:text-cream-soft">
                                      Видалити файл із бази даних?
                                    </p>
                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => void handleClearExistingEbook(selectedProduct.id)}
                                        className="flex-1 min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 cursor-pointer"
                                      >
                                        Підтвердити
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setConfirmDeleteEbook(false);
                                          setEbookMenuOpen(false);
                                        }}
                                        className="min-h-[40px] px-3 py-1.5 rounded-lg text-xs text-ink-muted dark:text-sandstone hover:bg-paper-oat dark:hover:bg-night-hover cursor-pointer"
                                      >
                                        Скасувати
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      ) : (
                        <p className="text-xs text-ink-muted dark:text-sandstone">
                          Файл не завантажено — передається резервний .txt.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {selectedProduct.type === 'paper_book' && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <label className={STUDIO_LABEL_CLASS}>Палітурка / видання</label>
                      <input
                        type="text"
                        value={selectedProduct.binding || ''}
                        onChange={(e) => updateProductField(selectedProduct.id, 'binding', e.target.value)}
                        className={STUDIO_INPUT_SM_CLASS}
                      />
                    </div>
                    <div>
                      <label className={STUDIO_LABEL_CLASS}>Сторінок</label>
                      <input
                        type="number"
                        value={selectedProduct.pages || 200}
                        onChange={(e) =>
                          updateProductField(selectedProduct.id, 'pages', Number(e.target.value))
                        }
                        className={`${STUDIO_INPUT_SM_CLASS} font-mono tabular-nums`}
                      />
                    </div>
                    <div>
                      <label className={STUDIO_LABEL_CLASS}>Рік видання</label>
                      <input
                        type="number"
                        value={selectedProduct.year || 2026}
                        onChange={(e) =>
                          updateProductField(selectedProduct.id, 'year', Number(e.target.value))
                        }
                        className={`${STUDIO_INPUT_SM_CLASS} font-mono tabular-nums`}
                      />
                    </div>
                  </div>
                )}

                {selectedProduct.type === 'poem_frame' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className={STUDIO_LABEL_CLASS}>Розміри антирамки</label>
                      <input
                        type="text"
                        value={selectedProduct.dimensions || ''}
                        onChange={(e) =>
                          updateProductField(selectedProduct.id, 'dimensions', e.target.value)
                        }
                        className={STUDIO_INPUT_SM_CLASS}
                      />
                    </div>
                    <div>
                      <label className={STUDIO_LABEL_CLASS}>Матеріал (скло, папір)</label>
                      <input
                        type="text"
                        value={selectedProduct.material || ''}
                        onChange={(e) =>
                          updateProductField(selectedProduct.id, 'material', e.target.value)
                        }
                        className={STUDIO_INPUT_SM_CLASS}
                      />
                    </div>
                  </div>
                )}
              </StudioAccordionSection>
            )}

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => handleSaveProduct(selectedProduct)}
                className="btn-editorial-primary min-h-[40px]"
              >
                {savedId === selectedProduct.id ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Збережено</span>
                  </>
                ) : (
                  <>
                    <Save className="w-3.5 h-3.5" />
                    <span>Зберегти зміни</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
