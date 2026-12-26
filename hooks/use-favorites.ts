import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { useCallback, useEffect } from "react";
import { create } from "zustand";

interface FavoriteIdsState {
  ownerId: string | null;
  storeIds: ReadonlySet<number>;
}

const CACHE_DURATION = 30000; // 30초 캐시

// 데스크톱·모바일 목록처럼 동시에 떠 있는 화면이 같은 즐겨찾기 상태를 쓴다.
const useFavoriteIds = create<FavoriteIdsState>(() => ({
  ownerId: null,
  storeIds: new Set(),
}));

let loadedAt = 0;
let currentLoad: { ownerId: string; promise: Promise<void> } | null = null;
// 조회 중에 사용자가 바꾼 가게는 늦게 온 조회 결과로 되돌리지 않는다.
const changedDuringLoad = new Set<number>();
const pendingStores = new Set<number>();

/** 다른 화면에서 즐겨찾기를 바꾼 뒤 다음 조회가 서버 값을 다시 읽게 한다. */
export function invalidateFavorites() {
  loadedAt = 0;
}

function setSaved(ownerId: string, storeId: number, saved: boolean) {
  const state = useFavoriteIds.getState();
  if (state.ownerId !== ownerId) {
    return;
  }
  changedDuringLoad.add(storeId);
  const storeIds = new Set(state.storeIds);
  if (saved) {
    storeIds.add(storeId);
  } else {
    storeIds.delete(storeId);
  }
  useFavoriteIds.setState({ storeIds });
}

function loadFavorites(ownerId: string): Promise<void> {
  if (currentLoad?.ownerId === ownerId) {
    return currentLoad.promise;
  }
  if (useFavoriteIds.getState().ownerId !== ownerId) {
    loadedAt = 0;
    useFavoriteIds.setState({ ownerId, storeIds: new Set() });
  }
  if (Date.now() - loadedAt < CACHE_DURATION) {
    return Promise.resolve();
  }

  changedDuringLoad.clear();
  const load = { ownerId, promise: Promise.resolve() };
  currentLoad = load;
  load.promise = (async () => {
    const response = await fetch("/api/favorites");
    if (!response.ok) {
      throw new Error("즐겨찾기 목록을 불러올 수 없습니다.");
    }
    const { data } = (await response.json()) as {
      data?: Array<{ store_id: number }>;
    };
    if (currentLoad !== load) {
      return;
    }
    const local = useFavoriteIds.getState().storeIds;
    const storeIds = new Set((data ?? []).map(({ store_id }) => store_id));
    for (const storeId of [...changedDuringLoad, ...pendingStores]) {
      if (local.has(storeId)) {
        storeIds.add(storeId);
      } else {
        storeIds.delete(storeId);
      }
    }
    loadedAt = Date.now();
    useFavoriteIds.setState({ storeIds });
  })().finally(() => {
    if (currentLoad === load) {
      currentLoad = null;
    }
  });
  return load.promise;
}

export function useFavorites() {
  const { user } = useAuth();
  const userId = user?.id;
  const { toast } = useToast();
  const { ownerId, storeIds } = useFavoriteIds();

  useEffect(() => {
    if (userId) {
      loadFavorites(userId).catch((error) => {
        console.error("즐겨찾기 조회 오류:", error);
      });
    }
  }, [userId]);

  const isFavorite = useCallback(
    (storeId: number) =>
      userId !== undefined && ownerId === userId && storeIds.has(storeId),
    [userId, ownerId, storeIds],
  );

  const toggleFavorite = useCallback(
    async (storeId: number, showLoginToast = true) => {
      if (!userId) {
        if (showLoginToast) {
          toast({
            title: "로그인 필요",
            description: "즐겨찾기를 추가하려면 로그인이 필요합니다.",
            variant: "destructive",
          });
        }
        return false;
      }
      if (pendingStores.has(storeId)) {
        return false;
      }

      const saving = !isFavorite(storeId);
      const action = saving ? "추가" : "제거";
      pendingStores.add(storeId);
      setSaved(userId, storeId, saving);
      try {
        const response = saving
          ? await fetch("/api/favorites", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ store_id: storeId }),
            })
          : await fetch(`/api/favorites?store_id=${storeId}`, {
              method: "DELETE",
            });

        // 409는 이미 저장된 가게이므로 원하는 상태와 같다.
        if (!response.ok && !(saving && response.status === 409)) {
          const result = await response.json().catch(() => null);
          throw new Error(
            typeof result?.error === "string"
              ? result.error
              : `즐겨찾기 ${action}에 실패했습니다.`,
          );
        }

        toast({
          title: `즐겨찾기 ${action}`,
          description: saving
            ? "즐겨찾기에 추가되었습니다."
            : "즐겨찾기에서 제거되었습니다.",
        });
        return true;
      } catch (error) {
        console.error(`즐겨찾기 ${action} 오류:`, error);
        setSaved(userId, storeId, !saving);
        toast({
          title: "오류",
          description:
            error instanceof Error
              ? error.message
              : `즐겨찾기 ${action}에 실패했습니다.`,
          variant: "destructive",
        });
        return false;
      } finally {
        pendingStores.delete(storeId);
      }
    },
    [userId, isFavorite, toast],
  );

  return { isFavorite, toggleFavorite };
}
