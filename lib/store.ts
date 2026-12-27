"use client";

import { fetchAllStores, fetchFilteredStores } from "@/lib/api-utils";
import { supabaseBrowser } from "@/lib/supabase/client";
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

  // 액션
  fetchStores: () => Promise<void>;
  fetchFilteredStores: () => Promise<void>;
  updateFilters: (newFilters: StoreState["filters"]) => void;
  resetFilters: () => void;
  toggleFavorite: (storeId: number, userId: string) => Promise<void>;
  fetchFavorites: (userId: string) => Promise<void>;
  setFavoritesOwner: (userId: string | null) => void;
}

let favoritesAbortController: AbortController | null = null;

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

  setFavoritesOwner: (userId) => {
    if (get().favoritesOwnerId === userId) {
      return;
    }
    favoritesAbortController?.abort();
    favoritesAbortController = null;
    set((state) => ({
      favorites: [],
      favoritesOwnerId: userId,
      favoritesOwnerVersion: state.favoritesOwnerVersion + 1,
      favoritesRequestId: state.favoritesRequestId + 1,
      favoritesLoading: false,
      favoritesLoaded: false,
      favoritesError: null,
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

  // 즐겨찾기 추가/삭제
  toggleFavorite: async (storeId, userId) => {
    const ownerVersion = get().favoritesOwnerVersion;
    const isCurrentOwner = () =>
      get().favoritesOwnerId === userId &&
      get().favoritesOwnerVersion === ownerVersion;

    try {
      if (!isCurrentOwner()) {
        throw new Error("로그인이 필요합니다.");
      }

      // 현재 즐겨찾기 상태 확인
      const { data, error: favoriteError } = await supabaseBrowser
        .from("favorites")
        .select("id")
        .eq("user_id", userId)
        .eq("store_id", storeId)
        .maybeSingle();

      if (favoriteError) {
        throw favoriteError;
      }
      if (!isCurrentOwner()) {
        throw new Error("사용자가 변경되었습니다.");
      }

      if (data) {
        // 즐겨찾기 삭제
        const { error } = await supabaseBrowser
          .from("favorites")
          .delete()
          .eq("user_id", userId)
          .eq("store_id", storeId);

        if (error) {
          throw error;
        }
      } else {
        // 즐겨찾기 추가 (비공개 가게는 RLS 정책이 거부합니다)
        const { error } = await supabaseBrowser.from("favorites").insert({
          user_id: userId,
          store_id: storeId,
        });

        if (error) {
          throw error;
        }
      }

      // 즐겨찾기 목록 갱신
      if (!isCurrentOwner()) {
        throw new Error("사용자가 변경되었습니다.");
      }
      await get().fetchFavorites(userId);
      if (!isCurrentOwner()) {
        throw new Error("사용자가 변경되었습니다.");
      }
    } catch (err) {
      console.error("즐겨찾기 토글 오류:", err);
      throw err;
    }
  },

  // 즐겨찾기 목록 가져오기
  fetchFavorites: async (userId) => {
    // 인증 컨텍스트가 정한 소유자만 요청할 수 있으며 오래된 호출은 소유자를 바꾸지 않는다.
    if (get().favoritesOwnerId !== userId) {
      return;
    }
    favoritesAbortController?.abort();
    const controller = new AbortController();
    favoritesAbortController = controller;
    const requestId = get().favoritesRequestId + 1;
    const isCurrent = () =>
      get().favoritesOwnerId === userId &&
      get().favoritesRequestId === requestId &&
      !controller.signal.aborted;
    set({
      favoritesRequestId: requestId,
      favoritesLoading: true,
      favoritesError: null,
    });

    try {
      // 즐겨찾기 ID 목록 가져오기
      const { data: favoriteData, error: favoriteError } = await supabaseBrowser
        .from("favorites")
        .select("store_id")
        .eq("user_id", userId)
        .abortSignal(controller.signal);

      if (!isCurrent()) {
        return;
      }
      if (favoriteError) {
        throw favoriteError;
      }
      if (!favoriteData) {
        throw new Error("즐겨찾기 목록을 확인할 수 없습니다.");
      }

      const storeIds = favoriteData.map((item) => item.store_id);
      if (storeIds.length > 0) {
        const storesQuery = supabaseBrowser
          .from("stores")
          .select(
            `
            *,
            categories:store_categories(
              category:categories(name)
            )
          `,
          )
          .in("id", storeIds)
          .abortSignal(controller.signal);
        // 매장 변환에 쓰는 검증 코드는 즐겨찾기가 있을 때만 조회와 함께 불러온다.
        const [{ data: storesData, error: storesError }, { mapStoreFromDb }] =
          await Promise.all([storesQuery, import("@/lib/stores")]);

        if (!isCurrent()) {
          return;
        }
        if (storesError) {
          throw storesError;
        }
        if (!storesData) {
          throw new Error("즐겨찾기 가게 정보를 확인할 수 없습니다.");
        }

        // 비공개 가게는 RLS가 제외하므로 즐겨찾기 행은 보존한 채 목록에서만 빠집니다.
        const formattedStores = storesData.map((store) =>
          mapStoreFromDb(store),
        );

        set({
          favorites: formattedStores,
          favoritesLoading: false,
          favoritesLoaded: true,
        });
      } else {
        set({ favorites: [], favoritesLoading: false, favoritesLoaded: true });
      }
    } catch (err) {
      if (!isCurrent()) {
        return;
      }
      console.error("즐겨찾기 로드 오류:", err);
      const errMsg = err instanceof Error ? err.message : String(err);
      set({ favoritesError: errMsg, favoritesLoading: false });
    } finally {
      if (favoritesAbortController === controller) {
        favoritesAbortController = null;
      }
    }
  },
}));
