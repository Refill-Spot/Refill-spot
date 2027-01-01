"use client";

import { ExternalRatings } from "@/components/external-ratings";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { toast } from "@/components/ui/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { usePWADetection } from "@/hooks/use-pwa-detection";
import { summarizeBusinessHours, weekdayOf } from "@/lib/business-hours";
import { shouldBeUnoptimized } from "@/lib/image-utils";
import { useStoreStore } from "@/lib/store";
import { Store } from "@/types/store";
import {
  ChevronLeft,
  Heart,
  MapPin,
  Navigation,
  Trash2,
  Utensils,
} from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

export default function FavoritesPage() {
  const { user, loading } = useAuth();
  const userId = user?.id;
  const router = useRouter();
  const { navigateConditionally } = usePWADetection();
  const {
    favorites,
    favoritesOwnerId,
    favoritesOwnerVersion,
    favoritesLoading,
    favoritesLoaded,
    favoritesError,
    fetchFavorites,
    removeFavorite,
    favoritesNextCursor,
  } = useStoreStore();

  // 뒤로가기 핸들러
  const handleGoBack = () => {
    // 브라우저 히스토리를 확인하여 이전 페이지로 돌아가기
    if (window.history.length > 1) {
      router.back();
    } else {
      // 히스토리가 없으면 지도 페이지로 이동
      router.push("/map");
    }
  };

  // 첫 로딩시 및 사용자 변경시 즐겨찾기 목록 불러오기
  useEffect(() => {
    if (!loading && userId && favoritesOwnerId === userId) {
      fetchFavorites(userId);
    } else if (!loading && !userId) {
      router.replace("/login");
      toast({
        title: "로그인 필요",
        description: "즐겨찾기를 보려면 로그인이 필요합니다.",
      });
    }
  }, [
    userId,
    loading,
    router,
    fetchFavorites,
    favoritesOwnerId,
    favoritesOwnerVersion,
  ]);

  // 즐겨찾기 삭제 처리
  const handleRemoveFavorite = async (storeId: number) => {
    if (!user || loading || favoritesOwnerId !== user.id) {
      return;
    }
    const ownerVersion = useStoreStore.getState().favoritesOwnerVersion;
    const isCurrentOwner = () => {
      const state = useStoreStore.getState();
      return (
        state.favoritesOwnerId === user.id &&
        state.favoritesOwnerVersion === ownerVersion
      );
    };

    try {
      const removed = await removeFavorite(storeId, user.id);
      if (!removed || !isCurrentOwner()) {
        return;
      }

      toast({
        title: "즐겨찾기 삭제",
        description: "즐겨찾기에서 삭제되었습니다.",
      });
    } catch (error) {
      if (!isCurrentOwner()) {
        return;
      }
      console.error("즐겨찾기 삭제 오류:", error);
      toast({
        title: "오류",
        description: "즐겨찾기 삭제 중 오류가 발생했습니다.",
        variant: "destructive",
      });
    }
  };

  if (
    loading ||
    favoritesOwnerId !== user?.id ||
    (favoritesLoading && favoritesNextCursor === null) ||
    (!favoritesLoaded && !favoritesError)
  ) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary" />
      </div>
    );
  }

  const today = weekdayOf(new Date());
  return (
    <div className="container max-w-4xl mx-auto py-6 px-4">
      <div className="flex items-center mb-6">
        <Button
          variant="ghost"
          size="icon"
          onClick={handleGoBack}
          className="mr-2"
        >
          <ChevronLeft className="h-5 w-5" />
          <span className="sr-only">뒤로 가기</span>
        </Button>
        <h1 className="text-2xl font-bold">내 즐겨찾기</h1>
      </div>

      {favoritesError && favoritesNextCursor === null ? (
        <Card>
          <CardContent className="text-center py-6" role="alert">
            <h2 className="text-xl font-semibold text-foreground">
              즐겨찾기를 불러오지 못했습니다
            </h2>
            <p className="mt-2 text-muted-foreground">
              잠시 후 다시 시도해주세요.
            </p>
            <Button
              className="mt-6 bg-primary hover:bg-primary/90"
              onClick={() => fetchFavorites(user.id, "retry")}
            >
              다시 시도
            </Button>
          </CardContent>
        </Card>
      ) : favorites.length > 0 || favoritesNextCursor !== null ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {favorites.map((store: Store) => (
            <Card key={store.id} className="overflow-hidden">
              <div className="flex h-full flex-col">
                <div className="relative h-36 shrink-0 sm:h-48 lg:h-40">
                  <Image
                    src={
                      store.imageUrls && store.imageUrls.length > 0
                        ? store.imageUrls[0]
                        : "/placeholder.svg"
                    }
                    alt={`${store.name} 이미지`}
                    fill
                    sizes="(min-width: 1024px) 424px, 100vw"
                    style={{ objectFit: "cover" }}
                    unoptimized={
                      store.imageUrls && store.imageUrls.length > 0
                        ? shouldBeUnoptimized(
                            192,
                            undefined,
                            store.imageUrls[0],
                          )
                        : shouldBeUnoptimized(
                            undefined,
                            undefined,
                            "/placeholder.svg",
                          )
                    }
                  />
                </div>
                <CardContent className="flex min-w-0 flex-1 flex-col p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="text-xl font-bold text-foreground">
                        {store.name}
                      </h2>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {store.reviewCount === undefined
                          ? "자체 리뷰 정보 없음"
                          : store.reviewCount === 0
                            ? "아직 작성된 자체 리뷰가 없습니다"
                            : `자체 평점 ${store.avgRating?.toFixed(1) ?? "-"} · 리뷰 ${store.reviewCount}개`}
                      </p>
                      <div className="flex items-center gap-3 mt-1">
                        <ExternalRatings ratings={store.rating} />
                      </div>
                    </div>
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={store.name + " 즐겨찾기 삭제"}
                                className="shrink-0 text-destructive hover:bg-destructive/10"
                              >
                                <Trash2 className="h-5 w-5" />
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>
                                  즐겨찾기 삭제
                                </AlertDialogTitle>
                                <AlertDialogDescription>
                                  정말로 이 가게를 즐겨찾기에서
                                  삭제하시겠습니까?
                                  <div className="mt-2 font-semibold">
                                    {store.name}
                                  </div>
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>취소</AlertDialogCancel>
                                <AlertDialogAction
                                  onClick={() => handleRemoveFavorite(store.id)}
                                  className="bg-red-500 hover:bg-red-600"
                                >
                                  삭제
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        </TooltipTrigger>
                        <TooltipContent>
                          <p>즐겨찾기에서 삭제</p>
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </div>

                  <address className="flex items-center gap-2 mt-3 text-sm text-muted-foreground not-italic">
                    <MapPin className="h-4 w-4 text-primary" />
                    <span>{store.address}</span>
                  </address>

                  {store.businessHours && (
                    <p className="mt-2 text-sm text-muted-foreground">
                      {summarizeBusinessHours(store.businessHours, today)}
                    </p>
                  )}

                  <div className="mt-3 flex flex-wrap gap-2">
                    {store.categories.map((category: string, index: number) => (
                      <Badge key={index} variant="secondary">
                        {category}
                      </Badge>
                    ))}
                  </div>

                  {store.refillItems &&
                    Array.isArray(store.refillItems) &&
                    store.refillItems.length > 0 && (
                      <div className="mt-3">
                        <div className="flex items-center gap-1 text-sm text-primary">
                          <Utensils className="h-4 w-4" />
                          <span className="font-medium">등록 메뉴 및 옵션</span>
                        </div>
                        <ul className="mt-1 text-sm text-muted-foreground grid grid-cols-2 gap-x-2 gap-y-1">
                          {store.refillItems
                            .slice(0, 4)
                            .map((item: any, index: number) => (
                              <li key={index} className="break-keep">
                                • {typeof item === "string" ? item : item.name}
                              </li>
                            ))}
                          {store.refillItems.length > 4 && (
                            <li className="text-muted-foreground">
                              외 {store.refillItems.length - 4}개...
                            </li>
                          )}
                        </ul>
                      </div>
                    )}

                  <div className="mt-auto pt-4">
                    <Separator className="mb-4" />
                  </div>

                  <div className="flex gap-2">
                    <Button
                      className="flex-1 bg-primary hover:bg-primary/90"
                      onClick={() =>
                        navigateConditionally(`/store/${store.id}`)
                      }
                    >
                      상세 보기
                    </Button>
                    <Button
                      variant="outline"
                      className="flex-1"
                      onClick={() => {
                        // 네이버 지도 앱으로 연결
                        const naverMapUrl = `nmap://place?lat=${
                          store.position.lat
                        }&lng=${store.position.lng}&name=${encodeURIComponent(
                          store.name,
                        )}&appname=com.example.myapp`;
                        window.location.href = naverMapUrl;

                        // 앱이 설치되어 있지 않은 경우를 위한 대체 URL (1초 후)
                        setTimeout(() => {
                          window.location.href = `https://map.naver.com/v5/search/${encodeURIComponent(
                            store.name,
                          )}`;
                        }, 1000);
                      }}
                    >
                      <Navigation className="h-4 w-4 mr-1" />
                      길찾기
                    </Button>
                  </div>
                </CardContent>
              </div>
            </Card>
          ))}
          {favoritesNextCursor !== null && (
            <div className="col-span-full text-center">
              {favoritesError && (
                <p role="alert" className="mb-2 text-sm text-destructive">
                  다음 즐겨찾기를 불러오지 못했습니다.
                </p>
              )}
              <Button
                variant="outline"
                disabled={favoritesLoading}
                onClick={() => fetchFavorites(user.id, "more")}
              >
                {favoritesLoading
                  ? "불러오는 중"
                  : favoritesError
                    ? "다시 시도"
                    : "즐겨찾기 더 보기"}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="text-center py-6 bg-muted/50 rounded-lg border border-dashed">
          <Heart className="mx-auto h-12 w-12 text-gray-300" />
          <h2 className="mt-4 text-xl font-semibold text-foreground">
            저장된 즐겨찾기가 없습니다
          </h2>
          <p className="mt-2 text-muted-foreground max-w-md mx-auto">
            가게 상세 페이지에서 즐겨찾기 버튼을 눌러 자주 방문하는 가게를
            저장해보세요.
          </p>
          <Button
            className="mt-6 bg-primary hover:bg-primary/90"
            onClick={() => router.push("/map")}
          >
            가게 찾아보기
          </Button>
        </div>
      )}
    </div>
  );
}
