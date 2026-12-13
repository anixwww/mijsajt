import { BookOpen, Check, ExternalLink, Pencil, ShoppingBag, Star, Trash2, X } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { memo, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  isPhysicalProduct,
  type GuestUser,
  type ProductType,
  type PurchasedAccess,
  type StoreProduct,
} from '../types.ts';
import { setActiveMoment, trackClick } from '../utils/analytics.ts';
import { lazyWithRetry } from '../utils/lazyWithRetry.ts';
import {
  extractSafeApiError,
  fetchJsonWithRetry,
  parseJsonResponseSafe,
} from '../utils/safeFetchJson.ts';
import { useTouchFeedback } from '../utils/useTouchFeedback.ts';
import { CartBloomIcon } from './ActionBloom.tsx';
import { EditorialImage } from './EditorialImage.tsx';
import { EmptySectionState } from './EmptySectionState.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import {
  getProductPromoSummary,
  ProductPriceDisplay,
  ProductPromoBadges,
} from './ProductPromoDisplay.tsx';
import { SwipeStarRating } from './SwipeStarRating.tsx';

const ReviewsBlock = lazyWithRetry(() =>
  import('./ReviewsBlock.tsx').then((m) => ({ default: m.ReviewsBlock }))
);
const StoreProductQuickEditor = lazyWithRetry(() =>
  import('./StoreProductQuickEditor.tsx').then((m) => ({ default: m.StoreProductQuickEditor }))
);

interface StoreSectionProps {
  products: StoreProduct[];
  cartIds: string[];
  unlockedMap: Record<string, PurchasedAccess>;
  guestUser: GuestUser | null;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  isAdmin?: boolean;
  getAdminToken?: (forceRefresh?: boolean) => Promise<string | null>;
  onOpenAuthModal: () => void;
  onAddToCart: (productId: string) => void;
  onOpenLibrary: () => void;
  onProductUpdated: (product: StoreProduct) => void;
  initialProductId?: string | null;
  onActiveProductChange?: (productId: string | null) => void;
}

function getTypeLabel(type: ProductType): string {
  switch (type) {
    case 'ebook':
      return 'Електронна книга';
    case 'paper_book':
      return 'Паперова книга';
    case 'wip_gdoc':
      return 'Google Документ';
    case 'poem_frame':
      return 'Скляна антирамка';
    case 'painting':
      return 'Оригінальна картина';
  }
}

type StoreViewColumns = 1 | 2 | 3;

const STORE_VIEW_STORAGE_KEY = 'dankiv_store_view_columns';

function getInitialStoreViewColumns(): StoreViewColumns {
  if (typeof window === 'undefined') return 1;
  try {
    const saved = window.localStorage.getItem(STORE_VIEW_STORAGE_KEY);
    if (saved === '1' || saved === '2' || saved === '3') {
      return Number(saved) as StoreViewColumns;
    }
  } catch {
    // Ignore storage read issues
  }
  return 1;
}

function ColumnsLayoutIcon({ columns }: { columns: StoreViewColumns }) {
  if (columns === 1) {
    return (
      <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    );
  }
  if (columns === 2) {
    return (
      <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="1.75" y="2.5" width="5.25" height="11" rx="1.4" stroke="currentColor" strokeWidth="1.4" />
        <rect x="9" y="2.5" width="5.25" height="11" rx="1.4" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    );
  }
  return (
    <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.5" y="2.5" width="3.3" height="11" rx="1" stroke="currentColor" strokeWidth="1.35" />
      <rect x="6.35" y="2.5" width="3.3" height="11" rx="1" stroke="currentColor" strokeWidth="1.35" />
      <rect x="11.2" y="2.5" width="3.3" height="11" rx="1" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

const StoreProductCard = memo(function StoreProductCard({
  product,
  index,
  isInCart,
  unlocked,
  isAdmin = false,
  viewColumns,
  touchProps,
  isTouchActive,
  onOpenProduct,
  onEditProduct,
  onOpenLibrary,
  onAddToCart,
}: {
  product: StoreProduct;
  index: number;
  isInCart: boolean;
  unlocked: boolean;
  isAdmin?: boolean;
  viewColumns: StoreViewColumns;
  touchProps: Record<string, unknown>;
  isTouchActive: boolean;
  onOpenProduct: (product: StoreProduct) => void;
  onEditProduct?: (product: StoreProduct) => void;
  onOpenLibrary: () => void;
  onAddToCart: (productId: string) => void;
}) {
  const isPhysical = isPhysicalProduct(product.type);
  const { hasAnyBadge } = getProductPromoSummary(product);
  const ratingCount =
    typeof product.ratingCount === 'number' && Number.isFinite(product.ratingCount)
      ? product.ratingCount
      : 0;
  const ratingAverage =
    typeof product.ratingAverage === 'number' && Number.isFinite(product.ratingAverage)
      ? product.ratingAverage
      : 0;
  const isSingle = viewColumns === 1;
  const isTwoCols = viewColumns === 2;
  const isCompactThree = viewColumns === 3;
  const prevInCartRef = useRef(isInCart);
  const [cartBloomKey, setCartBloomKey] = useState(0);

  useEffect(() => {
    if (isInCart && !prevInCartRef.current) {
      setCartBloomKey((prev) => prev + 1);
    }
    prevInCartRef.current = isInCart;
  }, [isInCart]);

  const actionButtonWidthClass = isCompactThree
    ? 'w-full md:w-auto px-2.5 py-1.5 sm:px-3.5 sm:py-2 text-xs'
    : isTwoCols
      ? 'w-full sm:w-auto px-3 py-2 sm:px-3.5 text-xs'
      : 'px-4 py-2 text-xs';

  return (
    <m.article
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16, delay: Math.min(index * 0.025, 0.1), ease: [0.16, 1, 0.3, 1] }}
      className="perf-card"
    >
      <div
        {...touchProps}
        data-touch-active={isTouchActive ? 'true' : undefined}
        className={`touch-card h-full bg-white dark:bg-night-card rounded-xl overflow-hidden flex flex-col ${
          isSingle ? 'sm:flex-row' : 'justify-between'
        } transition-colors duration-200`}
      >
        <button
          type="button"
          onClick={() => onOpenProduct(product)}
          className={`relative block text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-pine dark:focus-visible:outline-silver ${
            isSingle ? 'w-full sm:w-[40%] md:w-[38%] sm:shrink-0' : 'w-full'
          }`}
          aria-label={`Детальніше про ${product.title}`}
        >
          <EditorialImage
            src={product.coverImage}
            alt={product.title}
            titleFallback={product.title}
            aspectClassName={isSingle ? 'aspect-[16/10] sm:aspect-auto sm:min-h-[210px] sm:h-full' : 'aspect-[4/3]'}
            className="h-full"
          />
        </button>

        <div className="flex-1 min-w-0 flex flex-col justify-between">
          <div
            className={
              isSingle
                ? 'p-4 sm:p-5 space-y-2'
                : isTwoCols
                  ? 'p-2.5 sm:p-4 space-y-1.5'
                  : 'p-2 sm:p-3.5 space-y-1'
            }
          >
            <div className="flex items-center justify-between gap-1.5 text-xs text-ink-muted dark:text-sandstone-light">
              <span className="truncate min-w-0">{getTypeLabel(product.type)}</span>

              <div className="flex items-center gap-1 shrink-0">
                {ratingCount > 0 && (
                  <span className="inline-flex items-center gap-0.5 font-mono text-ink dark:text-cream tabular-nums shrink-0">
                    <Star className="w-3 h-3 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                    <span>{ratingAverage.toFixed(1)}</span>
                  </span>
                )}
                {isAdmin && onEditProduct && (
                  <button
                    type="button"
                    data-card-action="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      onEditProduct(product);
                    }}
                    title="Редагувати товар"
                    aria-label={`Редагувати ${product.title}`}
                    className="w-6 h-6 inline-flex items-center justify-center rounded-md text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-elevated active:scale-[0.95] transition-colors cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" strokeWidth={1.8} />
                  </button>
                )}
              </div>
            </div>

            {isSingle ? (
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                <button
                  type="button"
                  onClick={() => onOpenProduct(product)}
                  className="text-left cursor-pointer min-w-0 flex-1"
                >
                  <h3 className="font-serif font-semibold text-lg sm:text-xl text-ink dark:text-cream hover:text-pine dark:hover:text-[#FFFFFF] leading-snug line-clamp-2 transition-colors duration-150">
                    {product.title}
                  </h3>
                </button>
                {hasAnyBadge && (
                  <ProductPromoBadges product={product} size="card" className="shrink-0" />
                )}
              </div>
            ) : (
              <div className={isTwoCols ? 'space-y-1.5' : 'space-y-1'}>
                <button
                  type="button"
                  onClick={() => onOpenProduct(product)}
                  className="block w-full text-left cursor-pointer min-w-0"
                >
                  <h3
                    className={`font-serif font-semibold text-ink dark:text-cream hover:text-pine dark:hover:text-[#FFFFFF] leading-snug line-clamp-2 transition-colors duration-150 ${
                      isCompactThree ? 'text-xs sm:text-[15px]' : 'text-[15px] sm:text-lg'
                    }`}
                  >
                    {product.title}
                  </h3>
                </button>
                {hasAnyBadge && (
                  <ProductPromoBadges
                    product={product}
                    size="compact"
                    className="max-w-full"
                  />
                )}
              </div>
            )}

            {product.subtitle && (
              <p className="text-ink-muted dark:text-sandstone-light truncate text-xs">
                {product.subtitle}
              </p>
            )}

            {isSingle && product.description && (
              <p className="pt-0.5 text-xs sm:text-sm text-[#444440] dark:text-parchment leading-relaxed line-clamp-2 sm:line-clamp-3">
                {product.description}
              </p>
            )}
          </div>

          {/* Price + Action Row Below Details */}
          <div
            className={`flex ${
              isSingle
                ? 'px-4 sm:px-5 pb-4 pt-1 flex-row items-center justify-between gap-3'
                : isTwoCols
                  ? 'px-2.5 pb-2.5 pt-1 sm:px-4 sm:pb-4 flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between'
                  : 'px-2 pb-2 pt-1 sm:px-3.5 sm:pb-3.5 flex-col items-stretch gap-1.5 md:flex-row md:flex-wrap md:items-center md:justify-between md:gap-2'
            }`}
          >
            <div className="min-w-0 shrink-0">
              <ProductPriceDisplay
                product={product}
                size={isCompactThree ? 'compact' : 'card'}
              />
            </div>

            {unlocked && !isPhysical ? (
              <button
                type="button"
                data-card-action="true"
                onClick={onOpenLibrary}
                className={`inline-flex items-center justify-center gap-1.5 font-semibold text-white bg-pine-deep hover:bg-pine-deep dark:bg-night-soft dark:hover:bg-[#444444] active:scale-[0.96] rounded-xl transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer shadow-sm ${actionButtonWidthClass}`}
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" strokeWidth={1.8} />
                <span>Відкрити</span>
              </button>
            ) : isInCart ? (
              <button
                type="button"
                data-card-action="true"
                onClick={onOpenLibrary}
                className={`inline-flex items-center justify-center gap-1.5 font-semibold text-ink dark:text-cream bg-paper-warm dark:bg-night-elevated hover:bg-paper-sand dark:hover:bg-night-muted active:scale-[0.96] rounded-xl transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer shadow-sm ${actionButtonWidthClass}`}
              >
                <CartBloomIcon
                  bloomKey={cartBloomKey}
                  iconType="check"
                  className="w-3.5 h-3.5 text-pine-deep dark:text-[#BCD369] shrink-0"
                  strokeWidth={2}
                />
                <span>У кошику</span>
              </button>
            ) : (
              <button
                type="button"
                data-card-action="true"
                onClick={() => onAddToCart(product.id)}
                className={`btn-editorial-primary font-bold rounded-xl shrink-0 shadow-sm ${actionButtonWidthClass}`}
              >
                <span>{isPhysical ? 'Замовити' : 'Придбати'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </m.article>
  );
});

export const StoreSection = memo(function StoreSection({
  products,
  cartIds,
  unlockedMap,
  guestUser,
  getGuestToken,
  isAdmin = false,
  getAdminToken,
  onOpenAuthModal,
  onAddToCart,
  onOpenLibrary,
  onProductUpdated,
  initialProductId,
  onActiveProductChange,
}: StoreSectionProps) {
  const safeProducts = useMemo(
    () =>
      Array.isArray(products)
        ? products.filter((p): p is StoreProduct => Boolean(p && typeof p.id === 'string'))
        : [],
    [products]
  );
  const safeCartIds = Array.isArray(cartIds) ? cartIds : [];
  const safeUnlockedMap = unlockedMap && typeof unlockedMap === 'object' ? unlockedMap : {};
  const [inspectProductId, setInspectProductId] = useState<string | null>(null);
  const [isEditingProduct, setIsEditingProduct] = useState(false);
  const [isExcerptModalOpen, setIsExcerptModalOpen] = useState(false);
  const [viewColumns, setViewColumns] = useState<StoreViewColumns>(getInitialStoreViewColumns);
  const [pendingProductRating, setPendingProductRating] = useState<number | null>(null);
  const [productRatingSubmittingId, setProductRatingSubmittingId] = useState<string | null>(null);
  const [productRatingFeedback, setProductRatingFeedback] = useState<{
    productId: string;
    text: string;
    isError?: boolean;
  } | null>(null);
  const handledDeepLinkRef = useRef<string | null>(null);
  const { getTouchProps, isTouchActive } = useTouchFeedback();

  useEffect(() => {
    setPendingProductRating(null);
    setProductRatingFeedback(null);
  }, [inspectProductId]);

  useEffect(() => {
    if (!isAdmin) {
      setIsEditingProduct(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!initialProductId) {
      handledDeepLinkRef.current = null;
      return;
    }
    if (handledDeepLinkRef.current === initialProductId) return;
    const matched = safeProducts.find((p) => p.id === initialProductId);
    if (matched) {
      handledDeepLinkRef.current = initialProductId;
      setInspectProductId(matched.id);
      setIsEditingProduct(false);
      setIsExcerptModalOpen(false);
    }
  }, [initialProductId, safeProducts]);

  const handleOpenProduct = (product: StoreProduct) => {
    trackClick(`product:${product.id}`, `Перегляд позиції: «${product.title}»`, 'store');
    handledDeepLinkRef.current = product.id;
    setInspectProductId(product.id);
    setIsEditingProduct(false);
    setIsExcerptModalOpen(false);
    onActiveProductChange?.(product.id);
  };

  const handleStartEditProduct = (product: StoreProduct) => {
    if (!isAdmin) return;
    handledDeepLinkRef.current = product.id;
    setInspectProductId(product.id);
    setIsExcerptModalOpen(false);
    setIsEditingProduct(true);
    onActiveProductChange?.(product.id);
  };

  const handleCloseProduct = () => {
    handledDeepLinkRef.current = null;
    setIsExcerptModalOpen(false);
    setIsEditingProduct(false);
    setInspectProductId(null);
    onActiveProductChange?.(null);
  };

  const handleChangeViewColumns = (cols: StoreViewColumns) => {
    setViewColumns(cols);
    try {
      window.localStorage.setItem(STORE_VIEW_STORAGE_KEY, String(cols));
    } catch {
      // Ignore storage write issues
    }
  };

  const handleConfirmProductRating = async (product: StoreProduct, rating: number) => {
    if (!guestUser && !isAdmin) {
      onOpenAuthModal();
      return;
    }
    if (productRatingSubmittingId === product.id) return;
    const isChanging = product.userRating !== null;
    trackClick(`rate_product:${product.id}`, `Оцінка товару: «${product.title}»`, 'store');
    setProductRatingSubmittingId(product.id);
    setProductRatingFeedback(null);
    try {
      const token =
        (await getGuestToken?.()) ||
        guestUser?.sessionToken ||
        (isAdmin ? await getAdminToken?.() : null) ||
        null;
      const result = await fetchJsonWithRetry<any>(`/api/products/${encodeURIComponent(product.id)}/rate`, {
        method: 'POST',
        credentials: 'include',
        retries: 1,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ rating }),
      });
      const data = result.data || {};
      if (data.product) {
        onProductUpdated(data.product);
      }
      if (!result.ok) {
        setProductRatingFeedback({
          productId: product.id,
          text: extractSafeApiError(result, 'Не вдалося зберегти оцінку.'),
          isError: !data.alreadyRated,
        });
        return;
      }
      setPendingProductRating(null);
      setProductRatingFeedback({
        productId: product.id,
        text:
          data.updated || isChanging
            ? `Оцінку змінено на ${rating.toFixed(1)}.`
            : `Оцінку ${rating.toFixed(1)} підтверджено.`,
      });
    } catch {
      setProductRatingFeedback({
        productId: product.id,
        text: 'Помилка з’єднання із сервером.',
        isError: true,
      });
    } finally {
      setProductRatingSubmittingId(null);
    }
  };

  const handleWithdrawProductRating = async (product: StoreProduct) => {
    if (!guestUser && !isAdmin) {
      onOpenAuthModal();
      return;
    }
    if (productRatingSubmittingId === product.id) return;
    trackClick(`withdraw_product_rate:${product.id}`, `Відкликання оцінки товару: «${product.title}»`, 'store');
    setProductRatingSubmittingId(product.id);
    setProductRatingFeedback(null);
    try {
      const sendWithdraw = async (authToken: string | null) => {
        const res = await fetch(`/api/products/${encodeURIComponent(product.id)}/rate`, {
          method: 'DELETE',
          credentials: 'include',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          },
        });
        return parseJsonResponseSafe<any>(res);
      };

      const token =
        (await getGuestToken?.()) ||
        guestUser?.sessionToken ||
        (isAdmin ? await getAdminToken?.() : null) ||
        null;
      let result = await sendWithdraw(token);
      if ((result.status === 401 || result.status === 403) && getGuestToken) {
        const refreshed = await getGuestToken(true);
        if (refreshed && refreshed !== token) {
          result = await sendWithdraw(refreshed);
        }
      }
      const data = result.data || {};
      if (data.product) {
        onProductUpdated(data.product);
      }
      if (!result.ok) {
        setProductRatingFeedback({
          productId: product.id,
          text: extractSafeApiError(result, 'Не вдалося відкликати оцінку.'),
          isError: true,
        });
        return;
      }
      setPendingProductRating(null);
      setProductRatingFeedback({
        productId: product.id,
        text: 'Вашу оцінку відкликано.',
      });
    } catch {
      setProductRatingFeedback({
        productId: product.id,
        text: 'Помилка з’єднання із сервером.',
        isError: true,
      });
    } finally {
      setProductRatingSubmittingId(null);
    }
  };

  const inspectProduct = useMemo(
    () => safeProducts.find((p) => p.id === inspectProductId) || null,
    [safeProducts, inspectProductId]
  );

  useEffect(() => {
    if (!inspectProduct) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isExcerptModalOpen) {
          setIsExcerptModalOpen(false);
          return;
        }
        handleCloseProduct();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectProduct, isExcerptModalOpen]);

  useEffect(() => {
    if (inspectProduct) {
      setActiveMoment({
        targetKey: `product:${inspectProduct.id}`,
        momentKey: `store:${inspectProduct.id}`,
        label: `Крамниця: «${inspectProduct.title}»`,
        category: 'product',
        section: 'store',
      });
    } else {
      setActiveMoment({
        targetKey: 'section:store',
        momentKey: 'store',
        label: 'Розділ: Крамниця',
        category: 'section',
        section: 'store',
      });
    }
  }, [inspectProduct]);

  const gridClassName =
    viewColumns === 1
      ? 'grid grid-cols-1 gap-4 sm:gap-5'
      : viewColumns === 2
        ? 'grid grid-cols-2 gap-3.5 sm:gap-5'
        : 'grid grid-cols-3 gap-2 sm:gap-4';

  return (
    <section id="store">
      <div className="space-y-6">
        <h2 className="sr-only">Крамниця</h2>

        {/* View Controls Bar */}
        {safeProducts.length > 0 && (
          <div className="flex items-center justify-end gap-2.5">
            <div
              role="group"
              aria-label="Перегляд сітки товарів"
              className="inline-flex items-center gap-1 p-1 rounded-xl bg-paper-warm dark:bg-night-card"
            >
              {(
                [
                  { cols: 1, title: 'По одній картці', label: '1' },
                  { cols: 2, title: '2 стовпці', label: '2' },
                  { cols: 3, title: '3 стовпці', label: '3' },
                ] as const
              ).map(({ cols, title, label }) => {
                const isActive = viewColumns === cols;
                return (
                  <button
                    key={cols}
                    type="button"
                    onClick={() => handleChangeViewColumns(cols)}
                    aria-label={title}
                    aria-pressed={isActive}
                    title={title}
                    className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isActive
                        ? 'bg-white dark:bg-night-elevated text-ink dark:text-cream shadow-xs'
                        : 'text-ink-muted dark:text-parchment hover:text-ink dark:hover:text-cream'
                    }`}
                  >
                    <ColumnsLayoutIcon columns={cols} />
                    <span className="font-mono tabular-nums">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Gallery Product Tiles */}
        {safeProducts.length === 0 ? (
          <EmptySectionState />
        ) : (
          <div className={gridClassName}>
            {safeProducts.map((product, index) => (
              <StoreProductCard
                key={product.id}
                product={product}
                index={index}
                isInCart={safeCartIds.includes(product.id)}
                unlocked={Boolean(safeUnlockedMap[product.id])}
                isAdmin={isAdmin}
                viewColumns={viewColumns}
                touchProps={getTouchProps(product.id, '[data-card-action]')}
                isTouchActive={isTouchActive(product.id)}
                onOpenProduct={handleOpenProduct}
                onEditProduct={handleStartEditProduct}
                onOpenLibrary={onOpenLibrary}
                onAddToCart={onAddToCart}
              />
            ))}
          </div>
        )}
      </div>

      {/* Product Detail, Excerpt & Reviews Modal */}
      <AnimatePresence>
        {inspectProduct && (
          <m.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-50 bg-ink/55 dark:bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 md:p-6"
            onClick={handleCloseProduct}
            role="dialog"
            aria-modal="true"
            aria-labelledby="product-modal-title"
          >
            <m.div
              initial={{ opacity: 0, scale: 0.97, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 12 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="bg-paper dark:bg-night-panel rounded-2xl max-w-4xl w-full max-h-[90vh] overflow-y-auto shadow-xl will-change-transform text-ink dark:text-cream"
              onClick={(e) => e.stopPropagation()}
            >
              {isEditingProduct && isAdmin ? (
                <div className="p-6 md:p-8">
                  <ErrorBoundary
                    variant="inline"
                    message="Редактор товару тимчасово недоступний."
                    resetKeys={[inspectProduct.id]}
                  >
                    <Suspense
                      fallback={
                        <div className="p-6 text-xs text-ink-muted dark:text-sandstone-light">
                          Завантаження редактора...
                        </div>
                      }
                    >
                      <StoreProductQuickEditor
                        product={inspectProduct}
                        getAdminToken={getAdminToken}
                        onSaved={(updated) => {
                          onProductUpdated(updated);
                          setIsEditingProduct(false);
                        }}
                        onCancel={() => setIsEditingProduct(false)}
                      />
                    </Suspense>
                  </ErrorBoundary>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-12">
                <div className="md:col-span-5 bg-paper-warm dark:bg-night-card p-6 flex flex-col justify-between">
                  <EditorialImage
                    src={inspectProduct.coverImage}
                    alt={inspectProduct.title}
                    titleFallback={inspectProduct.title}
                    aspectClassName="aspect-[3/4]"
                    className="rounded-xl"
                  />

                  <div className="mt-5 pt-4 text-xs text-[#444440] dark:text-sandstone-light space-y-1.5">
                    {inspectProduct.type === 'wip_gdoc' && (
                      <>
                        <p className="font-semibold text-ink dark:text-cream">Формат: Google Документи</p>
                        <p className="tabular-nums">Статус: {inspectProduct.progressLabel}</p>
                      </>
                    )}
                    {inspectProduct.type === 'ebook' && (
                      <>
                        <p className="font-semibold text-ink dark:text-cream">Формати: {inspectProduct.formats}</p>
                        <p className="tabular-nums">Обсяг: {inspectProduct.pages} сторінок</p>
                      </>
                    )}
                    {inspectProduct.type === 'paper_book' && (
                      <>
                        <p className="font-semibold text-ink dark:text-cream">
                          {inspectProduct.binding || 'Тверда палітурка'}
                        </p>
                        <p className="tabular-nums">Обсяг: {inspectProduct.pages || 200} сторінок</p>
                      </>
                    )}
                    {inspectProduct.type === 'poem_frame' && (
                      <>
                        <p className="font-semibold text-ink dark:text-cream">Скляна антирамка</p>
                        <p>{inspectProduct.dimensions || '21 × 30 см (А4)'}</p>
                      </>
                    )}
                    {inspectProduct.type === 'painting' && (
                      <>
                        <p className="font-semibold text-ink dark:text-cream">Оригінальна картина</p>
                        {inspectProduct.dimensions && <p>{inspectProduct.dimensions}</p>}
                        {inspectProduct.material && <p>{inspectProduct.material}</p>}
                      </>
                    )}
                  </div>
                </div>

                <div className="md:col-span-7 p-6 md:p-8 flex flex-col justify-between">
                  <div>
                    <div className="flex items-start justify-between gap-4 mb-4">
                      <div>
                        <p className="text-xs text-ink-muted dark:text-sandstone-light mb-1">{inspectProduct.subtitle}</p>
                        <h3
                          id="product-modal-title"
                          className="font-serif text-3xl font-semibold tracking-[-0.015em] text-ink dark:text-cream leading-tight"
                        >
                          {inspectProduct.title}
                        </h3>
                        <ProductPromoBadges
                          product={inspectProduct}
                          size="modal"
                          className="mt-2.5"
                        />
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => setIsEditingProduct(true)}
                            title="Редагувати товар"
                            aria-label="Редагувати товар"
                            className="w-9 h-9 inline-flex items-center justify-center text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-elevated active:scale-[0.96] rounded-lg transition-all duration-150 cursor-pointer shrink-0"
                          >
                            <Pencil className="w-4 h-4" strokeWidth={1.8} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleCloseProduct}
                          className="w-9 h-9 inline-flex items-center justify-center text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-elevated active:scale-[0.96] rounded-lg transition-all duration-150 cursor-pointer shrink-0"
                          aria-label="Закрити вікно"
                        >
                          <X className="w-5 h-5" />
                        </button>
                      </div>
                    </div>

                    <p className="text-sm text-[#444440] dark:text-parchment leading-relaxed mb-6">
                      {inspectProduct.description}
                    </p>

                    {inspectProduct.sampleExcerpt && inspectProduct.sampleExcerpt.trim().length > 0 && (
                      <button
                        type="button"
                        onClick={() => setIsExcerptModalOpen(true)}
                        className="w-full text-left p-4 bg-white dark:bg-night-card hover:bg-paper-warm/70 dark:hover:bg-night-elevated active:scale-[0.99] rounded-xl mb-6 transition-all duration-150 cursor-pointer group"
                      >
                        <div className="flex items-center justify-between gap-3 mb-1.5">
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted dark:text-sandstone-light">
                            <BookOpen className="w-3.5 h-3.5 shrink-0" strokeWidth={1.8} />
                            <span>Ознайомчий фрагмент</span>
                          </span>
                          <span className="text-xs font-semibold text-pine dark:text-silver group-hover:underline whitespace-nowrap shrink-0">
                            Читати →
                          </span>
                        </div>
                        <p className="text-sm text-ink/80 dark:text-cream/85 leading-relaxed line-clamp-2">
                          {inspectProduct.sampleExcerpt.trim()}
                        </p>
                      </button>
                    )}
                  </div>

                  <div className="pt-5 flex flex-wrap items-center justify-between gap-4 mb-6">
                    <ProductPriceDisplay product={inspectProduct} size="modal" />

                    {safeUnlockedMap[inspectProduct.id] && !isPhysicalProduct(inspectProduct.type) ? (
                      <button
                        type="button"
                        onClick={() => {
                          handleCloseProduct();
                          onOpenLibrary();
                        }}
                        className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-pine-deep hover:bg-pine-deep dark:bg-night-soft dark:hover:bg-[#444444] active:scale-[0.98] rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <ExternalLink className="w-4 h-4" />
                        <span>Перейти до мого доступу</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          onAddToCart(inspectProduct.id);
                          handleCloseProduct();
                        }}
                        className="btn-editorial-primary px-5 py-2.5"
                      >
                        <ShoppingBag className="w-4 h-4" strokeWidth={1.8} />
                        <span>
                          {safeCartIds.includes(inspectProduct.id)
                            ? 'Вже у кошику'
                            : isPhysicalProduct(inspectProduct.type)
                              ? 'Оформити замовлення'
                              : 'Додати до кошика'}
                        </span>
                      </button>
                    )}
                  </div>

                  {(() => {
                    const inspectUserRating =
                      typeof inspectProduct.userRating === 'number' &&
                      Number.isFinite(inspectProduct.userRating)
                        ? inspectProduct.userRating
                        : null;
                    const inspectRatingAverage =
                      typeof inspectProduct.ratingAverage === 'number' &&
                      Number.isFinite(inspectProduct.ratingAverage)
                        ? inspectProduct.ratingAverage
                        : 0;
                    const inspectRatingCount =
                      typeof inspectProduct.ratingCount === 'number' &&
                      Number.isFinite(inspectProduct.ratingCount)
                        ? inspectProduct.ratingCount
                        : 0;
                    const inspectReviews = Array.isArray(inspectProduct.reviews)
                      ? inspectProduct.reviews
                      : [];
                    const hasPendingProductRatingChange =
                      pendingProductRating !== null &&
                      (inspectUserRating === null ||
                        Math.abs(pendingProductRating - inspectUserRating) > 0.001);

                    return (
                      <>
                        {(guestUser || isAdmin) && (
                          <div className="mb-4 space-y-2.5 border-t border-black/8 dark:border-white/10 pt-5">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div className="flex flex-wrap items-center gap-3">
                                <SwipeStarRating
                                  value={
                                    pendingProductRating ??
                                    inspectUserRating ??
                                    inspectRatingAverage
                                  }
                                  onChange={(val) => {
                                    setPendingProductRating(val);
                                    setProductRatingFeedback(null);
                                  }}
                                  locked={productRatingSubmittingId === inspectProduct.id}
                                  size="sm"
                                  showValue="active"
                                  ariaLabel={`Оцінити «${inspectProduct.title}» від 0.1 до 5.0`}
                                />
                                <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-ink-muted dark:text-sandstone-light">
                                  {hasPendingProductRatingChange ? (
                                    <span className="font-semibold text-pine dark:text-silver">
                                      Обрано · {pendingProductRating.toFixed(1)} / 5.0
                                    </span>
                                  ) : inspectRatingCount > 0 ? (
                                    <span className="inline-flex items-center gap-1">
                                      <Star className="w-3 h-3 fill-[#FACC15] text-[#EAB308]" strokeWidth={1.75} />
                                      <strong className="font-semibold text-ink dark:text-cream">
                                        {inspectRatingAverage.toFixed(1)}
                                      </strong>
                                      <span>({inspectRatingCount})</span>
                                    </span>
                                  ) : (
                                    <span>Оцінити</span>
                                  )}

                                  {inspectUserRating !== null && (
                                    <button
                                      type="button"
                                      disabled={productRatingSubmittingId === inspectProduct.id}
                                      onClick={() => void handleWithdrawProductRating(inspectProduct)}
                                      title="Відкликати свою оцінку"
                                      aria-label="Відкликати свою оцінку"
                                      className="inline-flex items-center justify-center p-1 rounded-md text-xs font-sans font-medium text-ink-muted dark:text-sandstone-light hover:text-rose-700 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer disabled:opacity-50"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" strokeWidth={1.8} />
                                    </button>
                                  )}
                                </div>
                              </div>

                              {hasPendingProductRatingChange && pendingProductRating !== null && (
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setPendingProductRating(null)}
                                    className="px-3 py-1.5 text-xs font-medium text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream rounded-lg transition-colors cursor-pointer"
                                  >
                                    Скасувати
                                  </button>
                                  <button
                                    type="button"
                                    disabled={productRatingSubmittingId === inspectProduct.id}
                                    onClick={() =>
                                      void handleConfirmProductRating(inspectProduct, pendingProductRating)
                                    }
                                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors cursor-pointer disabled:opacity-55"
                                  >
                                    <Check className="w-3.5 h-3.5" strokeWidth={2.2} />
                                    <span>
                                      {productRatingSubmittingId === inspectProduct.id
                                        ? 'Збереження...'
                                        : inspectUserRating !== null
                                          ? 'Змінити оцінку'
                                          : 'Підтвердити оцінку'}
                                    </span>
                                  </button>
                                </div>
                              )}
                            </div>

                            {productRatingFeedback?.productId === inspectProduct.id && (
                              <p
                                className={`text-xs font-medium ${
                                  productRatingFeedback.isError
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : 'text-pine-deep dark:text-silver'
                                }`}
                              >
                                {productRatingFeedback.text}
                              </p>
                            )}
                          </div>
                        )}

                        <ErrorBoundary
                          variant="inline"
                          message="Відгуки тимчасово недоступні."
                          resetKeys={[inspectProduct.id]}
                        >
                          <Suspense fallback={null}>
                            <ReviewsBlock
                              targetType="product"
                              targetId={inspectProduct.id}
                              ratingAverage={inspectRatingAverage}
                              ratingCount={inspectRatingCount}
                              reviews={inspectReviews}
                              guestUser={guestUser}
                              getGuestToken={getGuestToken}
                              isAdmin={isAdmin}
                              getAdminToken={getAdminToken}
                              onOpenAuthModal={onOpenAuthModal}
                              linkedRating={pendingProductRating}
                              onLinkedRatingChange={setPendingProductRating}
                              userHasRated={inspectUserRating !== null}
                              userRatingValue={inspectUserRating}
                              withdrawingRating={productRatingSubmittingId === inspectProduct.id}
                              onReviewSubmitted={({ product }) => {
                                if (product) onProductUpdated(product);
                              }}
                            />
                          </Suspense>
                        </ErrorBoundary>
                      </>
                    );
                  })()}
                </div>
              </div>
              )}
            </m.div>
          </m.div>
        )}
      </AnimatePresence>

      {/* Dedicated Sample Excerpt Reader Modal */}
      <AnimatePresence>
        {inspectProduct && isExcerptModalOpen && (
          <m.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-[60] bg-ink/65 dark:bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 md:p-6"
            onClick={() => setIsExcerptModalOpen(false)}
            role="dialog"
            aria-modal="true"
            aria-labelledby="product-excerpt-modal-title"
          >
            <m.div
              initial={{ opacity: 0, scale: 0.97, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 12 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="bg-paper dark:bg-night-panel rounded-2xl max-w-2xl w-full max-h-[88vh] flex flex-col shadow-2xl will-change-transform text-ink dark:text-cream overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-black/8 dark:border-white/10 shrink-0">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-ink-muted dark:text-sandstone-light mb-0.5">
                    Ознайомчий фрагмент
                  </p>
                  <h3
                    id="product-excerpt-modal-title"
                    className="font-serif text-xl sm:text-2xl font-semibold text-ink dark:text-cream leading-snug truncate"
                  >
                    {inspectProduct.title}
                  </h3>
                </div>

                <button
                  type="button"
                  onClick={() => setIsExcerptModalOpen(false)}
                  className="w-9 h-9 inline-flex items-center justify-center text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-elevated active:scale-[0.96] rounded-lg transition-all duration-150 cursor-pointer shrink-0"
                  aria-label="Закрити ознайомчий фрагмент"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 overflow-y-auto flex-1">
                <p className="text-sm sm:text-[15px] text-ink dark:text-cream leading-[1.75] whitespace-pre-wrap">
                  {inspectProduct.sampleExcerpt}
                </p>
              </div>

              <div className="px-6 py-4 border-t border-black/8 dark:border-white/10 flex justify-end shrink-0">
                <button
                  type="button"
                  onClick={() => setIsExcerptModalOpen(false)}
                  className="min-h-[40px] px-4 py-2 rounded-lg bg-paper-warm dark:bg-night-elevated hover:bg-paper-sand dark:hover:bg-night-muted text-xs font-semibold text-ink dark:text-cream transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Закрити
                </button>
              </div>
            </m.div>
          </m.div>
        )}
      </AnimatePresence>
    </section>
  );
});
