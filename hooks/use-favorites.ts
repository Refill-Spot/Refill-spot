import { toast } from "@/components/ui/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { useCallback, useEffect } from "react";
import { useStoreStore } from "@/lib/store";
import {
  beginFavoriteChange,
  deleteFavorite,
  loadFavoriteIds,
  setSaved,
  useFavoriteIds,
} from "@/lib/favorites-client";

export { invalidateFavorites } from "@/lib/favorites-client";

export function useFavorites() {
  const { user } = useAuth();
  const userId = user?.id;
  const { ownerId, storeIds } = useFavoriteIds();
  // A failed sign-out can clear and restore the same user between renders.
  const ownerVersion = useStoreStore((state) => state.favoritesOwnerVersion);

  useEffect(() => {
    if (userId) {
      loadFavoriteIds(userId).catch((error) => {
        console.error("즐겨찾기 조회 오류:", error);
      });
    }
  }, [userId, ownerVersion]);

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
      const change = beginFavoriteChange(userId, storeId);
      if (!change) {
        return false;
      }

      const saving = !isFavorite(storeId);
      const action = saving ? "추가" : "제거";
      setSaved(userId, storeId, saving);
      try {
        if (saving) {
          const response = await fetch("/api/favorites", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Favorites-Owner": userId,
            },
            body: JSON.stringify({ store_id: storeId }),
          });
          // 409 means another request already saved this store.
          if (!response.ok && response.status !== 409) {
            const result = await response.json().catch(() => null);
            throw new Error(
              typeof result?.error === "string"
                ? result.error
                : "즐겨찾기 추가에 실패했습니다.",
            );
          }
        } else {
          await deleteFavorite(storeId, userId);
        }
        if (!change.active()) {
          return false;
        }
        setSaved(userId, storeId, saving);
        useStoreStore.getState().onHeartChange(userId, storeId, saving);
        toast({
          title: `즐겨찾기 ${action}`,
          description: saving
            ? "즐겨찾기에 추가되었습니다."
            : "즐겨찾기에서 제거되었습니다.",
        });
        return true;
      } catch (error) {
        if (!change.active()) {
          return false;
        }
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
        change.finish();
      }
    },
    [userId, isFavorite],
  );

  return { isFavorite, toggleFavorite };
}
