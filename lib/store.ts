"use client";

import { fetchAllStores, fetchFilteredStores } from "@/lib/api-utils";
import {
  beginFavoriteChange,
  deleteFavorite,
  getFavoritePage,
  invalidateFavorites,
  setFavoriteIdsOwner,
  setSaved,
} from "@/lib/favorites-client";
import { parseCoordinates } from "@/lib/coordinate-input";
import { Store } from "@/types/store";
import { create } from "zustand";

// 스토어 상태 정의
interface StoreState {
  // 스토어 목록 관련 상태
  stores: Store[];
  loading: boolean;
  error: string | null;

  // 필터 관련 상태
  filters: {
    categories?: string[];
    maxDistance?: number;
    minRating?: number;
    latitude?: number;
    longitude?: number;
    query?: string;
  };

  // 즐겨찾기 관련 상태
  favorites: Store[];
  favoritesOwnerId: string | null;
  favoritesOwnerVersion: number;
  favoritesRequestId: number;
  favoritesLoading: boolean;
  favoritesLoaded: boolean;
  favoritesError: string | null;
  favoritesNextCursor: number | null;

  // 액션
  fetchStores: () => Promise<void>;
  fetchFilteredStores: () => Promise<void>;
  updateFilters: (newFilters: StoreState["filters"]) => void;
  resetFilters: () => void;
  removeFavorite: (storeId: number, userId: string) => Promise<boolean>;
  onHeartChange: (userId: string, storeId: number, saved: boolean) => void;
  fetchFavorites: (
    userId: string,
    mode?: "initial" | "more" | "retry",
  ) => Promise<void>;
  setFavoritesOwner: (userId: string | null) => void;
}

let currentPage: {
  controller: AbortController;
  before: number | null;
  previousCursor: number | null;
  promise: Promise<void>;
} | null = null;

// 스토어 생성
export const useStoreStore = create<StoreState>((set, get) => ({
  // 스토어 목록 관련 상태
  stores: [],
  loading: false,
  error: null,

  // 필터 관련 상태
  filters: {},

  // 즐겨찾기 관련 상태
  favorites: [],
  favoritesOwnerId: null,
  favoritesOwnerVersion: 0,
  favoritesRequestId: 0,
  favoritesLoading: false,
  favoritesLoaded: false,
  favoritesError: null,
  favoritesNextCursor: null,

  setFavoritesOwner: (userId) => {
    if (get().favoritesOwnerId === userId) {
      return;
    }
    currentPage?.controller.abort();
    currentPage = null;
    setFavoriteIdsOwner(userId);
    set((state) => ({
      favorites: [],
      favoritesOwnerId: userId,
      favoritesOwnerVersion: state.favoritesOwnerVersion + 1,
      favoritesRequestId: state.favoritesRequestId + 1,
      favoritesLoading: false,
      favoritesLoaded: false,
      favoritesError: null,
      favoritesNextCursor: null,
    }));
  },

  // 모든 가게 목록 가져오기
  fetchStores: async () => {
    try {
      set({ loading: true, error: null });
      // 비공개 가게는 서버(RLS)가 응답에서 제외합니다.
      const data: Store[] = await fetchAllStores();
      set({ stores: data, loading: false });
    } catch (err) {
      console.error("가게 데이터 로드 오류:", err);
      const errMsg = err instanceof Error ? err.message : String(err);
      set({ error: errMsg, loading: false });
    }
  },

  // 필터링된 가게 목록 가져오기
  fetchFilteredStores: async () => {
    const { filters } = get();

    try {
      set({ loading: true, error: null });

      if (
        parseCoordinates(filters).success ||
        filters.categories?.length ||
        filters.minRating ||
        filters.query
      ) {
        const data: Store[] = await fetchFilteredStores(filters);
        set({ stores: data, loading: false });
      } else {
        await get().fetchStores();
      }
    } catch (err) {
      console.error("필터링된 가게 데이터 로드 오류:", err);
      const errMsg = err instanceof Error ? err.message : String(err);
      set({ error: errMsg, loading: false });
    }
  },

  // 필터 업데이트
  updateFilters: (newFilters) => {
    set((state) => ({ filters: { ...state.filters, ...newFilters } }));
    get().fetchFilteredStores();
  },

  // 필터 초기화
  resetFilters: () => {
    set({ filters: {} });
    get().fetchStores();
  },

  // A successful write from the map or detail page can overtake a card read.
  // Replace only a pending request. A normal toggle needs no extra card query.
  onHeartChange: (userId, storeId, saved) => {
    if (get().favoritesOwnerId !== userId) {
      return;
    }
    if (!saved) {
      set((state) => ({
        favorites: state.favorites.filter((store) => store.id !== storeId),
      }));
    }
    if (currentPage) {
      void get().fetchFavorites(userId, "retry");
    }
  },

  // A stale card can only be removed, never re-added by a toggle.
  removeFavorite: async (storeId, userId) => {
    const { favoritesOwnerId, favoritesOwnerVersion } = get();
    if (favoritesOwnerId !== userId) {
      throw new Error("로그인이 필요합니다.");
    }
    const change = beginFavoriteChange(userId, storeId);
    if (!change) {
      return false;
    }
    try {
      await deleteFavorite(storeId, userId);
      if (
        !change.active() ||
        get().favoritesOwnerVersion !== favoritesOwnerVersion
      ) {
        throw new Error("사용자가 변경되었습니다.");
      }
      // Cancelling an initial reload must preserve the cursor of the visible cards.
      const cursor = currentPage?.previousCursor ?? get().favoritesNextCursor;
      currentPage?.controller.abort();
      currentPage = null;
      invalidateFavorites();
      setSaved(userId, storeId, false);
      set((state) => ({
        favorites: state.favorites.filter((store) => store.id !== storeId),
        favoritesRequestId: state.favoritesRequestId + 1,
        favoritesNextCursor: cursor,
        favoritesLoading: false,
      }));
      return true;
    } finally {
      change.finish();
    }
  },

  fetchFavorites: (userId, mode = "initial") => {
    const state = get();
    const before = mode === "more" ? state.favoritesNextCursor : null;
    if (
      state.favoritesOwnerId !== userId ||
      (mode === "more" && before === null)
    ) {
      return Promise.resolve();
    }
    if (currentPage?.before === before && mode !== "retry") {
      return currentPage.promise;
    }
    currentPage?.controller.abort();
    const controller = new AbortController();
    const requestId = state.favoritesRequestId + 1;
    const request = {
      controller,
      before,
      previousCursor: currentPage?.previousCursor ?? state.favoritesNextCursor,
      promise: Promise.resolve(),
    };
    currentPage = request;
    const isCurrent = () =>
      get().favoritesOwnerId === userId &&
      get().favoritesRequestId === requestId &&
      !controller.signal.aborted;
    set({
      favoritesRequestId: requestId,
      favoritesLoading: true,
      favoritesError: null,
      ...(before === null ? { favoritesNextCursor: null } : {}),
    });
    request.promise = (async () => {
      try {
        const { data, nextCursor } = await getFavoritePage(
          "cards",
          userId,
          before,
          controller.signal,
        );
        if (!isCurrent()) {
          return;
        }
        const stores = new Map<number, Store>();
        if (before !== null) {
          for (const store of get().favorites) {
            stores.set(store.id, store);
          }
        }
        for (const store of data) {
          stores.set(store.id, store);
        }
        set({
          favorites: [...stores.values()],
          favoritesNextCursor: nextCursor,
          favoritesLoading: false,
          favoritesLoaded: true,
        });
      } catch (err) {
        if (isCurrent()) {
          set({
            favoritesError:
              err instanceof Error ? err.message : "즐겨찾기 로드 오류",
            favoritesLoading: false,
          });
        }
      } finally {
        if (currentPage === request) {
          currentPage = null;
        }
      }
    })();
    return request.promise;
  },
}));
