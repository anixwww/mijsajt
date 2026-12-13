import { create } from 'zustand';
import type {
  BlogPost,
  CatalogMeResponse,
  CatalogResponse,
  HomePayload,
  Poem,
  ProseWork,
  StoreProduct,
} from '../types.ts';

export const HOME_SHELL_STORAGE_KEY = 'dankiv_home_shell_v1';

export function readCachedHomeShell(): HomePayload | null {
  try {
    const raw = localStorage.getItem(HOME_SHELL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as HomePayload;
    return typeof parsed?.heroLeadText === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

export function writeCachedHomeShell(payload: HomePayload): void {
  try {
    const compact: HomePayload = {
      heroLeadText: payload.heroLeadText,
      authorAboutText: payload.authorAboutText,
      authorPhotoUrl: payload.authorPhotoUrl,
      authorPhotos: payload.authorPhotos,
      socialLinks: payload.socialLinks,
      monobankJarUrl: payload.monobankJarUrl,
      monobankModalTitle: payload.monobankModalTitle,
      monobankModalSubtitle: payload.monobankModalSubtitle,
      monobankCardLabel: payload.monobankCardLabel,
      monobankModalText: payload.monobankModalText,
      monobankEmptyText: payload.monobankEmptyText,
      contactEmail: payload.contactEmail,
      interviews: payload.interviews,
      homeActionAboutTitle: payload.homeActionAboutTitle,
      homeActionContactTitle: payload.homeActionContactTitle,
      homeActionMonobankTitle: payload.homeActionMonobankTitle,
      homeActionInterviewsTitle: payload.homeActionInterviewsTitle,
      homeRepeaters: payload.homeRepeaters,
      homeMarquee: payload.homeMarquee,
      proseAuthDiscountPercent: payload.proseAuthDiscountPercent,
      storeAuthDiscountPercent: payload.storeAuthDiscountPercent,
      uniqueVisitors: payload.uniqueVisitors,
      todayUniqueVisitors: payload.todayUniqueVisitors,
      showVisitorCounter: payload.showVisitorCounter,
    };
    localStorage.setItem(HOME_SHELL_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota errors
  }
}

function isAuthorizedOnlyProse(work: ProseWork): boolean {
  return (
    work.accessMode === 'authorized' ||
    (Boolean(work.requiresAuth) && work.accessMode !== 'paid' && !work.isPaid)
  );
}

export function applyCatalogMeOverlay(
  catalog: CatalogResponse,
  me: CatalogMeResponse | null
): CatalogResponse {
  const poemsList = Array.isArray(catalog.poems) ? catalog.poems : [];
  const proseList = Array.isArray(catalog.prose) ? catalog.prose : [];
  const blogList = Array.isArray(catalog.blog) ? catalog.blog : [];
  const productsList = Array.isArray(catalog.products) ? catalog.products : [];

  if (!me || !me.authenticated) {
    return {
      ...catalog,
      poems: poemsList.map((p) =>
        p.isLiked || p.userRating !== null ? { ...p, isLiked: false, userRating: null } : p
      ),
      prose: proseList.map((w) => {
        const nextLocked = isAuthorizedOnlyProse(w) ? true : w.isLocked;
        if (nextLocked !== w.isLocked || w.userRating !== null) {
          return { ...w, isLocked: nextLocked, userRating: null };
        }
        return w;
      }),
      blog: blogList,
      products: productsList.map((prod) =>
        prod.userRating !== null ? { ...prod, userRating: null } : prod
      ),
    };
  }

  const likedPoemSet = new Set(me.likedPoemIds ?? []);
  const poemRatings = me.poemUserRatings ?? {};
  const proseRatings = me.proseUserRatings ?? {};
  const productRatings = me.productUserRatings ?? {};

  return {
    ...catalog,
    poems: poemsList.map((p) => {
      const nextLiked = likedPoemSet.has(p.id);
      const nextRating = typeof poemRatings[p.id] === 'number' ? poemRatings[p.id] : null;
      if (p.isLiked === nextLiked && p.userRating === nextRating) return p;
      return { ...p, isLiked: nextLiked, userRating: nextRating };
    }),
    prose: proseList.map((w) => {
      const nextLocked = isAuthorizedOnlyProse(w) ? !me.isAuthorized : w.isLocked;
      const nextRating = typeof proseRatings[w.id] === 'number' ? proseRatings[w.id] : null;
      if (w.isLocked === nextLocked && w.userRating === nextRating) return w;
      return { ...w, isLocked: nextLocked, userRating: nextRating };
    }),
    blog: blogList,
    products: productsList.map((prod) => {
      const nextRating =
        typeof productRatings[prod.id] === 'number' ? productRatings[prod.id] : null;
      if (prod.userRating === nextRating) return prod;
      return { ...prod, userRating: nextRating };
    }),
  };
}

interface CatalogState {
  homeShell: HomePayload | null;
  catalog: CatalogResponse | null;
  catalogMe: CatalogMeResponse | null;
  loading: boolean;
  loadError: string | null;
  uniqueVisitors: number;
  todayUniqueVisitors: number;
  hasLiveVisitorCounts: boolean;
  setHomeShell: (
    shell: HomePayload | null | ((prev: HomePayload | null) => HomePayload | null)
  ) => void;
  setCatalog: (
    next: CatalogResponse | null | ((prev: CatalogResponse | null) => CatalogResponse | null)
  ) => void;
  setCatalogMe: (me: CatalogMeResponse | null) => void;
  setLoading: (loading: boolean) => void;
  setLoadError: (err: string | null | ((prev: string | null) => string | null)) => void;
  setUniqueVisitors: (count: number | ((prev: number) => number)) => void;
  setTodayUniqueVisitors: (count: number | ((prev: number) => number)) => void;
  setLiveVisitorCounts: (uniqueVisitors: number, todayUniqueVisitors: number) => void;
  updatePoem: (poem: Poem) => void;
  updateProse: (prose: ProseWork) => void;
  updateBlogPost: (post: BlogPost) => void;
  updateProduct: (product: StoreProduct) => void;
  setPoemViews: (poemId: string, viewsCount: number) => void;
  setProseViews: (proseId: string, viewsCount: number) => void;
  setBlogViews: (postId: string, viewsCount: number) => void;
  updateHomeFields: (patch: Partial<HomePayload>) => void;
  removeWeeklyPoem: (id: string) => void;
  removeWeeklyProse: (id: string) => void;
  removeReviewFromCatalog: (
    targetType: 'poem' | 'prose' | 'product',
    targetId: string,
    reviewId: string
  ) => void;
}

const initialHomeShell = readCachedHomeShell();

export const useCatalogStore = create<CatalogState>((set) => ({
  homeShell: initialHomeShell,
  catalog: null,
  catalogMe: null,
  loading: !initialHomeShell,
  loadError: null,
  uniqueVisitors: initialHomeShell?.uniqueVisitors ?? 0,
  todayUniqueVisitors: initialHomeShell?.todayUniqueVisitors ?? 0,
  hasLiveVisitorCounts: false,

  setHomeShell: (shell) =>
    set((state) => ({
      homeShell: typeof shell === 'function' ? shell(state.homeShell) : shell,
    })),
  setCatalog: (next) =>
    set((state) => {
      const resolved = typeof next === 'function' ? next(state.catalog) : next;
      if (!resolved) return { catalog: null };
      return {
        catalog: state.catalogMe ? applyCatalogMeOverlay(resolved, state.catalogMe) : resolved,
      };
    }),
  setCatalogMe: (me) =>
    set((state) => ({
      catalogMe: me,
      catalog: state.catalog ? applyCatalogMeOverlay(state.catalog, me) : state.catalog,
    })),
  setLoading: (loading) => set({ loading }),
  setLoadError: (err) =>
    set((state) => ({
      loadError: typeof err === 'function' ? err(state.loadError) : err,
    })),
  setUniqueVisitors: (count) =>
    set((state) => ({
      uniqueVisitors: typeof count === 'function' ? count(state.uniqueVisitors) : count,
    })),
  setTodayUniqueVisitors: (count) =>
    set((state) => ({
      todayUniqueVisitors: typeof count === 'function' ? count(state.todayUniqueVisitors) : count,
    })),
  setLiveVisitorCounts: (uniqueVisitors, todayUniqueVisitors) =>
    set((state) => {
      const nextShell = state.homeShell
        ? { ...state.homeShell, uniqueVisitors, todayUniqueVisitors }
        : state.homeShell;
      if (nextShell) writeCachedHomeShell(nextShell);
      return {
        uniqueVisitors,
        todayUniqueVisitors,
        hasLiveVisitorCounts: true,
        homeShell: nextShell,
        catalog: state.catalog
          ? { ...state.catalog, uniqueVisitors, todayUniqueVisitors }
          : state.catalog,
      };
    }),
  updatePoem: (updatedPoem) =>
    set((state) => {
      let nextMe = state.catalogMe;
      if (nextMe) {
        const prevLiked = new Set(nextMe.likedPoemIds);
        if (updatedPoem.isLiked) prevLiked.add(updatedPoem.id);
        else prevLiked.delete(updatedPoem.id);
        const nextRatings = { ...nextMe.poemUserRatings };
        if (typeof updatedPoem.userRating === 'number') {
          nextRatings[updatedPoem.id] = updatedPoem.userRating;
        } else {
          delete nextRatings[updatedPoem.id];
        }
        nextMe = {
          ...nextMe,
          likedPoemIds: Array.from(prevLiked),
          poemUserRatings: nextRatings,
        };
      }
      return {
        catalogMe: nextMe,
        catalog: state.catalog
          ? {
              ...state.catalog,
              poems: state.catalog.poems.map((p) => (p.id === updatedPoem.id ? updatedPoem : p)),
              ...(Array.isArray(state.catalog.recentFeedback)
                ? {
                    recentFeedback: state.catalog.recentFeedback
                      .filter(
                        (fb) =>
                          fb.targetType !== 'poem' ||
                          fb.targetId !== updatedPoem.id ||
                          !fb.comment?.trim() ||
                          updatedPoem.reviews.some((r) => r.id === fb.id)
                      )
                      .map((fb) => {
                        if (fb.targetType !== 'poem' || fb.targetId !== updatedPoem.id) return fb;
                        const match = updatedPoem.reviews.find((r) => r.id === fb.id);
                        return match ? { ...fb, comment: match.comment } : fb;
                      }),
                  }
                : {}),
            }
          : state.catalog,
      };
    }),
  updateProse: (updatedProse) =>
    set((state) => {
      let nextMe = state.catalogMe;
      if (nextMe) {
        const nextRatings = { ...nextMe.proseUserRatings };
        if (typeof updatedProse.userRating === 'number') {
          nextRatings[updatedProse.id] = updatedProse.userRating;
        } else {
          delete nextRatings[updatedProse.id];
        }
        nextMe = {
          ...nextMe,
          proseUserRatings: nextRatings,
        };
      }
      return {
        catalogMe: nextMe,
        catalog: state.catalog
          ? {
              ...state.catalog,
              prose: state.catalog.prose.map((w) => (w.id === updatedProse.id ? updatedProse : w)),
              ...(Array.isArray(state.catalog.recentFeedback)
                ? {
                    recentFeedback: state.catalog.recentFeedback
                      .filter(
                        (fb) =>
                          fb.targetType !== 'prose' ||
                          fb.targetId !== updatedProse.id ||
                          !fb.comment?.trim() ||
                          updatedProse.reviews.some((r) => r.id === fb.id)
                      )
                      .map((fb) => {
                        if (fb.targetType !== 'prose' || fb.targetId !== updatedProse.id) return fb;
                        const match = updatedProse.reviews.find((r) => r.id === fb.id);
                        return match ? { ...fb, comment: match.comment } : fb;
                      }),
                  }
                : {}),
            }
          : state.catalog,
      };
    }),
  updateBlogPost: (updatedPost) =>
    set((state) => ({
      catalog: state.catalog
        ? {
            ...state.catalog,
            blog: state.catalog.blog.map((b) => (b.id === updatedPost.id ? updatedPost : b)),
          }
        : state.catalog,
    })),
  updateProduct: (updatedProduct) =>
    set((state) => {
      let nextMe = state.catalogMe;
      if (nextMe) {
        const nextRatings = { ...nextMe.productUserRatings };
        if (typeof updatedProduct.userRating === 'number') {
          nextRatings[updatedProduct.id] = updatedProduct.userRating;
        } else {
          delete nextRatings[updatedProduct.id];
        }
        nextMe = {
          ...nextMe,
          productUserRatings: nextRatings,
        };
      }
      return {
        catalogMe: nextMe,
        catalog: state.catalog
          ? {
              ...state.catalog,
              products: state.catalog.products.map((prod) =>
                prod.id === updatedProduct.id ? updatedProduct : prod
              ),
              ...(Array.isArray(state.catalog.recentFeedback)
                ? {
                    recentFeedback: state.catalog.recentFeedback
                      .filter(
                        (fb) =>
                          fb.targetType !== 'product' ||
                          fb.targetId !== updatedProduct.id ||
                          !fb.comment?.trim() ||
                          updatedProduct.reviews.some((r) => r.id === fb.id)
                      )
                      .map((fb) => {
                        if (fb.targetType !== 'product' || fb.targetId !== updatedProduct.id) return fb;
                        const match = updatedProduct.reviews.find((r) => r.id === fb.id);
                        return match ? { ...fb, comment: match.comment } : fb;
                      }),
                  }
                : {}),
            }
          : state.catalog,
      };
    }),
  setPoemViews: (poemId, viewsCount) =>
    set((state) => ({
      catalog: state.catalog
        ? {
            ...state.catalog,
            poems: state.catalog.poems.map((p) => (p.id === poemId ? { ...p, viewsCount } : p)),
          }
        : state.catalog,
    })),
  setProseViews: (proseId, viewsCount) =>
    set((state) => ({
      catalog: state.catalog
        ? {
            ...state.catalog,
            prose: state.catalog.prose.map((work) =>
              work.id === proseId ? { ...work, viewsCount } : work
            ),
          }
        : state.catalog,
    })),
  setBlogViews: (postId, viewsCount) =>
    set((state) => ({
      catalog: state.catalog
        ? {
            ...state.catalog,
            blog: state.catalog.blog.map((b) => (b.id === postId ? { ...b, viewsCount } : b)),
          }
        : state.catalog,
    })),
  updateHomeFields: (patch) =>
    set((state) => {
      const nextShell = state.homeShell ? { ...state.homeShell, ...patch } : state.homeShell;
      if (nextShell) writeCachedHomeShell(nextShell);
      return {
        catalog: state.catalog ? { ...state.catalog, ...patch } : state.catalog,
        homeShell: nextShell,
      };
    }),
  removeWeeklyPoem: (id) =>
    set((state) => ({
      catalog: state.catalog
        ? {
            ...state.catalog,
            weeklyPoems: (state.catalog.weeklyPoems ?? []).filter((w) => w.id !== id),
          }
        : state.catalog,
    })),
  removeWeeklyProse: (id) =>
    set((state) => ({
      catalog: state.catalog
        ? {
            ...state.catalog,
            weeklyProse: (state.catalog.weeklyProse ?? []).filter((w) => w.id !== id),
          }
        : state.catalog,
    })),
  removeReviewFromCatalog: (targetType, targetId, reviewId) =>
    set((state) => {
      if (!state.catalog) return {};
      return {
        catalog: {
          ...state.catalog,
          poems:
            targetType === 'poem'
              ? state.catalog.poems.map((p) =>
                  p.id === targetId
                    ? { ...p, reviews: p.reviews.filter((r) => r.id !== reviewId) }
                    : p
                )
              : state.catalog.poems,
          prose:
            targetType === 'prose'
              ? state.catalog.prose.map((w) =>
                  w.id === targetId
                    ? { ...w, reviews: w.reviews.filter((r) => r.id !== reviewId) }
                    : w
                )
              : state.catalog.prose,
          products:
            targetType === 'product'
              ? state.catalog.products.map((prod) =>
                  prod.id === targetId
                    ? { ...prod, reviews: prod.reviews.filter((r) => r.id !== reviewId) }
                    : prod
                )
              : state.catalog.products,
          ...(Array.isArray(state.catalog.recentFeedback)
            ? {
                recentFeedback: state.catalog.recentFeedback.filter((fb) => fb.id !== reviewId),
              }
            : {}),
        },
      };
    }),
}));
