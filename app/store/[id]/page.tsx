"use client";

import { Badge } from "@/components/ui/badge";
import { HoursText } from "@/components/hours-text";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "@/components/ui/carousel";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/use-toast";
import { SearchInput } from "@/components/header/search-input";
import { StoreReviews } from "@/components/store-reviews";
import { ReviewWriteDialog } from "@/components/review-write-dialog";
import { PlatformLinks } from "@/components/platform-links";
import { ExternalRatings } from "@/components/external-ratings";
import { MenuPriceNotice } from "@/components/menu-price-notice";
import { BrandMark } from "@/components/brand-mark";
import {
  businessHoursEntries,
  formatVerifiedDate,
  weekdayOf,
} from "@/lib/business-hours";
import { getUserLocation, isLocationValid } from "@/lib/location-storage";
import type { LocationResult } from "@/lib/location-search";
import { FormattedReview, Store } from "@/types/store";
import { MenuItem } from "@/types/menu";
import { useAuth } from "@/contexts/AuthContext";
import { useReviewEntry } from "@/hooks/use-reviews";
import { useFavorites } from "@/hooks/use-favorites";
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Clock,
  Expand,
  Heart,
  LogOut,
  Map,
  MapPin,
  Phone,
  Settings,
  Share,
  Star,
  Utensils,
  User,
} from "lucide-react";
import Image from "next/image";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

export default function StorePage() {
  const { id } = useParams();
  return <StoreDetail key={String(id)} storeId={String(id)} />;
}

function StoreDetail({ storeId }: { storeId: string }) {
  const router = useRouter();
  const { user, profile, loading: authLoading, signOut } = useAuth();
  const { isFavorite, toggleFavorite } = useFavorites();
  const [store, setStore] = useState<Store | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAllHours, setShowAllHours] = useState(false);
  const [refreshReviews, setRefreshReviews] = useState(0);
  const [summaryRetry, setSummaryRetry] = useState(0);
  const [summaryPending, setSummaryPending] = useState(true);
  const owner = user?.id ?? null;
  const [reviewOwner, setReviewOwner] = useState(owner);
  // undefined는 내 리뷰가 있는지 아직 모르는 상태입니다.
  const [myReview, setMyReview] = useState<FormattedReview | null>();
  const [showAllMenus, setShowAllMenus] = useState(false);
  const [showLoginAlert, setShowLoginAlert] = useState(false);
  const [photoIndex, setPhotoIndex] = useState<number | null>(null);
  const [failedImages, setFailedImages] = useState<Set<string>>(new Set());
  const photoTriggerRef = useRef<HTMLButtonElement | null>(null);

  // 계정이 바뀌면 이전 사용자의 편집 상태를 자식에게 전달하지 않습니다.
  if (reviewOwner !== owner) {
    setReviewOwner(owner);
    setMyReview(undefined);
  }

  const handleReviewChanged = () => {
    setSummaryPending(true);
    setStore(
      (current) =>
        current && { ...current, reviewCount: undefined, avgRating: undefined },
    );
    setMyReview(undefined);
    setRefreshReviews((previous) => previous + 1);
  };

  const { entry, pending, begin, close, onDraftChange, onSignOut } =
    useReviewEntry(Number(storeId), owner, authLoading, handleReviewChanged);
  const locked = authLoading || !!entry || !!pending;

  useEffect(() => {
    const controller = new AbortController();
    const fetchStore = async () => {
      try {
        const response = await fetch(
          `/api/stores/${storeId}?includeReviews=false`,
          { cache: "no-store", signal: controller.signal },
        );
        if (controller.signal.aborted) {
          return;
        }
        if (response.ok) {
          const data = await response.json();
          if (!controller.signal.aborted) {
            setStore(data.data);
          }
        } else {
          if (response.status === 404) {
            setStore(null);
          }
          toast({
            title: "오류",
            description: "가게 정보를 불러올 수 없습니다.",
            variant: "destructive",
          });
        }
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }
        console.error("가게 정보 조회 오류:", error);
        toast({
          title: "오류",
          description: "가게 정보를 불러오는 중 오류가 발생했습니다.",
          variant: "destructive",
        });
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setSummaryPending(false);
        }
      }
    };

    void fetchStore();

    return () => controller.abort();
  }, [storeId, refreshReviews, summaryRetry]);

  const handleViewInNaverMap = () => {
    if (!store) {
      return;
    }

    // 네이버 지도 앱으로 열기 시도
    const naverMapUrl = `nmap://place?lat=${store.position.lat}&lng=${
      store.position.lng
    }&name=${encodeURIComponent(store.name)}&appname=com.refillspot.app`;

    // 앱이 설치되어 있지 않으면 웹으로 리다이렉트
    const webMapUrl = `https://map.naver.com/v5/search/${encodeURIComponent(
      store.name,
    )}?c=${store.position.lng},${store.position.lat},15,0,0,0,dh`;

    // 모바일에서는 앱 링크 시도, 데스크톱에서는 바로 웹으로
    if (
      /Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
        navigator.userAgent,
      )
    ) {
      window.location.href = naverMapUrl;
      // 1초 후 앱이 열리지 않으면 웹으로 이동
      setTimeout(() => {
        window.open(webMapUrl, "_blank");
      }, 1000);
    } else {
      window.open(webMapUrl, "_blank");
    }
  };

  // 뒤로가기 핸들러
  const handleGoBack = () => {
    // 브라우저 히스토리를 확인하여 이전 페이지로 돌아가기
    if (window.history.length > 1) {
      router.back();
    } else {
      // 히스토리가 없으면 메인 페이지로 이동
      const savedLocation = getUserLocation();
      if (savedLocation && isLocationValid(savedLocation)) {
        const params = new URLSearchParams({
          lat: savedLocation.lat.toString(),
          lng: savedLocation.lng.toString(),
          source: savedLocation.source,
        });
        router.push(`/?${params.toString()}`);
      } else {
        router.push("/");
      }
    }
  };

  // 즐겨찾기 토글 핸들러
  const handleToggleFavorite = async () => {
    if (!store) {
      return;
    }

    if (!user) {
      setShowLoginAlert(true);
      return;
    }

    await toggleFavorite(store.id, false);
  };

  // 로그아웃 핸들러
  const handleLogout = async () => {
    onSignOut(true);
    try {
      await signOut();
    } catch (error) {
      onSignOut(false);
      console.error("로그아웃 오류:", error);
    }
  };

  // 공유 핸들러
  const handleShare = async () => {
    if (!store) {
      return;
    }

    const shareData = {
      title: `${store.name} - Refill Spot`,
      text: `${store.name}\n${store.address}\n무한리필 가게 정보를 확인해보세요!`,
      url: window.location.href,
    };

    try {
      // Web Share API 지원 확인 (주로 모바일)
      if (navigator.share && navigator.canShare?.(shareData)) {
        await navigator.share(shareData);
        return;
      }
    } catch (error) {
      console.error("Web Share API 오류:", error);
    }

    // Web Share API를 지원하지 않는 경우 클립보드로 복사
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast({
        title: "링크 복사 완료",
        description: "가게 링크가 클립보드에 복사되었습니다.",
      });
    } catch (error) {
      console.error("클립보드 복사 오류:", error);
      // 클립보드 API도 실패한 경우 fallback
      const textArea = document.createElement("textarea");
      textArea.value = window.location.href;
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand("copy");
      document.body.removeChild(textArea);

      toast({
        title: "링크 복사 완료",
        description: "가게 링크가 클립보드에 복사되었습니다.",
      });
    }
  };

  // 검색 핸들러
  const handlePlaceSelect = (place: LocationResult) => {
    if (
      !place ||
      !Number.isFinite(place.lat) ||
      !Number.isFinite(place.lng) ||
      place.lat < -90 ||
      place.lat > 90 ||
      place.lng < -180 ||
      place.lng > 180
    ) {
      toast({
        title: "오류",
        description: "유효한 위치 정보를 찾을 수 없습니다.",
        variant: "destructive",
      });
      return;
    }

    router.push(`/map?lat=${place.lat}&lng=${place.lng}&distance=5`);
  };

  if (loading) {
    return (
      <div
        className="min-h-screen bg-background flex items-center justify-center"
        role="status"
        aria-busy="true"
      >
        <div className="motion-safe:animate-spin rounded-full h-12 w-12 border-b-2 border-primary"></div>
        <span className="sr-only">가게 정보를 불러오는 중입니다.</span>
      </div>
    );
  }

  if (!store) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-xl font-semibold text-foreground mb-2">
            가게를 찾을 수 없습니다
          </h2>
          <Button onClick={handleGoBack} variant="outline">
            <ArrowLeft className="w-4 h-4 mr-2" />
            돌아가기
          </Button>
        </div>
      </div>
    );
  }

  const refillItems = Array.isArray(store.refillItems) ? store.refillItems : [];
  const photos =
    store.imageUrls?.map((url) => url.trim()).filter(Boolean) || [];
  const distance = store.distance?.trim();
  const distanceLabel =
    distance && /^\d+(?:\.\d+)?$/.test(distance) ? `${distance}km` : distance;
  const rating =
    typeof store.avgRating === "number" &&
    Number.isFinite(store.avgRating) &&
    store.avgRating > 0
      ? store.avgRating
      : null;
  const businessHours = businessHoursEntries(store.businessHours);
  const hoursNote = store.businessHours?.note ?? null;
  const todayName = weekdayOf(new Date());
  const todayHours = businessHours.find((item) => item.day === todayName);
  const saved = isFavorite(store.id);
  const handlePhotoError = (url: string) => {
    setFailedImages((previous) => new Set(previous).add(url));
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* 헤더 */}
      <header className="bg-background border-b border-border sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 py-3 md:px-6">
          <div className="flex flex-wrap items-center gap-3 md:gap-6">
            <Button
              variant="ghost"
              size="icon"
              onClick={handleGoBack}
              aria-label="이전 페이지로 돌아가기"
              className="flex-shrink-0"
            >
              <ArrowLeft className="h-5 w-5" aria-hidden="true" />
            </Button>

            {/* 중간: 로고 + 프로젝트명 + 검색창 */}
            <div className="contents">
              <button
                onClick={() => router.push("/map")}
                className="flex items-center space-x-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Refill Spot 가게 지도"
              >
                <BrandMark size={38} className="shrink-0" />
                <div>
                  <span className="text-base font-semibold text-foreground md:text-xl">
                    Refill Spot
                  </span>
                  <p className="hidden text-xs text-muted-foreground sm:block">
                    우리 동네 무한리필 찾기
                  </p>
                </div>
              </button>
              <SearchInput
                className="order-last w-full md:order-none md:min-w-0 md:flex-1 md:max-w-xl"
                onPlaceSelect={handlePlaceSelect}
                placeholder="지역, 주소를 입력하세요"
              />
            </div>

            {/* 오른쪽: 로그인/사용자 정보 */}
            <div className="ml-auto flex flex-shrink-0 items-center gap-3 justify-end">
              {authLoading ? (
                <div className="motion-safe:animate-pulse flex items-center space-x-2">
                  <div className="h-8 w-8 bg-muted rounded-full"></div>
                  <div className="h-4 w-16 bg-muted rounded hidden md:block"></div>
                </div>
              ) : user ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="relative"
                      aria-label="내 계정 메뉴"
                    >
                      <User className="h-5 w-5" />
                      {profile?.username && (
                        <span className="ml-2 hidden md:inline">
                          {profile.username}
                        </span>
                      )}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    <DropdownMenuItem asChild>
                      <button
                        onClick={() => router.push("/profile")}
                        className="w-full flex items-center"
                      >
                        <Settings className="h-4 w-4 mr-2 text-muted-foreground" />
                        프로필 설정
                      </button>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <button
                        onClick={() => router.push("/my-reviews")}
                        className="w-full flex items-center"
                      >
                        <Star className="h-4 w-4 mr-2 text-primary" />
                        내가 작성한 리뷰
                      </button>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <button
                        onClick={() => router.push("/favorites")}
                        className="w-full flex items-center"
                      >
                        <Heart className="h-4 w-4 mr-2 text-primary" />
                        즐겨찾기한 가게 보기
                      </button>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <button
                        onClick={() => router.push("/")}
                        className="w-full flex items-center"
                      >
                        <Map className="h-4 w-4 mr-2" />
                        지도로 돌아가기
                      </button>
                    </DropdownMenuItem>
                    {profile?.is_admin === true && (
                      <>
                        <DropdownMenuItem asChild>
                          <button
                            onClick={() => router.push("/admin/announcements")}
                            className="w-full flex items-center text-primary"
                          >
                            <Settings className="h-4 w-4 mr-2" />
                            공지사항 관리
                          </button>
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                          <button
                            onClick={() => router.push("/admin/contacts")}
                            className="w-full flex items-center text-primary"
                          >
                            <Settings className="h-4 w-4 mr-2" />
                            문의 관리
                          </button>
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                          <button
                            onClick={() => router.push("/admin/stores")}
                            className="w-full flex items-center text-primary"
                          >
                            <Settings className="h-4 w-4 mr-2" />
                            매장 데이터 관리
                          </button>
                        </DropdownMenuItem>
                      </>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem asChild>
                      <button
                        onClick={handleLogout}
                        className="w-full flex items-center text-destructive"
                      >
                        <LogOut className="h-4 w-4 mr-2" />
                        로그아웃
                      </button>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : (
                <Button
                  onClick={() => {
                    const currentUrl =
                      window.location.pathname + window.location.search;
                    router.push(
                      `/login?returnUrl=${encodeURIComponent(currentUrl)}`,
                    );
                  }}
                  variant="outline"
                  size="sm"
                >
                  로그인
                </Button>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* 메인 콘텐츠 */}
      <main className="mx-auto w-full max-w-4xl px-4 pt-4 md:pt-6 lg:max-w-5xl">
        <div className="grid items-start gap-6 lg:grid-cols-2">
          {/* 매장 사진과 방문 정보 */}
          <div className="col-span-full grid min-w-0 items-center gap-4 md:grid-cols-[2fr_3fr] md:gap-6">
            <figure className="min-w-0">
              {photos.length > 0 ? (
                <Carousel
                  className="overflow-hidden rounded-xl bg-muted"
                  aria-label="매장 사진"
                >
                  <CarouselContent>
                    {photos.map((url, index) => (
                      <CarouselItem
                        key={`${url}-${index}`}
                        aria-label={`사진 ${index + 1} / ${photos.length}`}
                      >
                        {failedImages.has(url) ? (
                          <div className="flex h-56 flex-col items-center justify-center gap-3 text-muted-foreground sm:h-72 md:h-64">
                            <Utensils className="h-8 w-8" aria-hidden="true" />
                            <p className="text-sm">
                              사진을 불러올 수 없습니다.
                            </p>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="relative block h-56 w-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-ring sm:h-72 md:h-64"
                            onClick={(event) => {
                              photoTriggerRef.current = event.currentTarget;
                              setPhotoIndex(index);
                            }}
                            aria-label={`${store.name} 사진 ${index + 1} 크게 보기`}
                          >
                            <Image
                              src={url}
                              alt={`${store.name} 사진 ${index + 1}`}
                              fill
                              sizes="(max-width: 768px) 100vw, 864px"
                              className="object-cover"
                              unoptimized
                              loading={index === 0 ? "eager" : "lazy"}
                              onError={() => handlePhotoError(url)}
                            />
                            <span className="absolute bottom-3 right-3 flex items-center gap-2 rounded-full border border-border bg-card px-3 py-2 text-xs font-medium text-card-foreground">
                              <Expand
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              크게 보기
                            </span>
                          </button>
                        )}
                      </CarouselItem>
                    ))}
                  </CarouselContent>
                  {photos.length > 1 && (
                    <>
                      <CarouselPrevious
                        className="left-3 h-10 w-10 shadow-none"
                        aria-label="이전 매장 사진"
                      />
                      <CarouselNext
                        className="right-3 h-10 w-10 shadow-none"
                        aria-label="다음 매장 사진"
                      />
                    </>
                  )}
                </Carousel>
              ) : (
                <div className="flex min-h-48 flex-col items-center justify-center gap-3 rounded-xl border border-border bg-muted px-4 py-6 text-center text-muted-foreground">
                  <Utensils className="h-8 w-8" aria-hidden="true" />
                  <p className="text-sm">아직 등록된 매장 사진이 없습니다.</p>
                  <p className="text-xs">
                    메뉴와 방문 정보를 아래에서 확인해보세요.
                  </p>
                </div>
              )}
              {photos.length > 0 && (
                <figcaption className="mt-2 text-xs text-muted-foreground">
                  매장 사진 {photos.length}장 · 사진을 눌러 크게 볼 수 있어요
                </figcaption>
              )}
            </figure>

            <div className="min-w-0 space-y-4">
              <div className="space-y-4">
                <div className="min-w-0">
                  <h1 className="break-words text-2xl font-bold leading-snug tracking-tight">
                    {store.name}
                  </h1>
                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
                    {rating !== null && (
                      <span className="inline-flex items-center gap-2 font-semibold">
                        <Star
                          className="h-4 w-4 fill-primary text-primary"
                          aria-hidden="true"
                        />
                        {rating.toFixed(1)}
                        <span className="text-xs font-normal text-muted-foreground">
                          자체 리뷰 평점
                        </span>
                      </span>
                    )}
                    {typeof store.reviewCount === "number" && (
                      <a
                        href="#reviews-section"
                        className="rounded-sm text-muted-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        자체 리뷰 {store.reviewCount}개
                      </a>
                    )}
                    {rating === null && (
                      <span className="text-muted-foreground">
                        {store.reviewCount === 0
                          ? "아직 작성된 자체 리뷰가 없습니다"
                          : summaryPending
                            ? "자체 리뷰 집계 중"
                            : "자체 리뷰 평점 정보 없음"}
                        {!summaryPending && store.reviewCount === undefined && (
                          <button
                            type="button"
                            className="ml-2 underline"
                            onClick={() => {
                              setSummaryPending(true);
                              setSummaryRetry((value) => value + 1);
                            }}
                          >
                            집계 다시 시도
                          </button>
                        )}
                      </span>
                    )}
                    {distanceLabel && (
                      <span className="font-medium text-muted-foreground">
                        {distanceLabel}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 [&_button]:grow [&_button]:rounded-lg md:[&_button]:grow-0">
                  <Button
                    variant="outline"
                    size="sm"
                    className={`h-10 gap-2 ${saved ? "border-primary text-primary" : ""}`}
                    onClick={handleToggleFavorite}
                    aria-label={`${store.name} 즐겨찾기 ${saved ? "해제" : "추가"}`}
                    aria-pressed={saved}
                  >
                    <Heart
                      className={`h-4 w-4 ${saved ? "fill-primary text-primary" : ""}`}
                      aria-hidden="true"
                    />
                    {saved ? "저장됨" : "저장"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-10 gap-2"
                    onClick={handleShare}
                    aria-label={`${store.name} 공유`}
                  >
                    <Share className="h-4 w-4" aria-hidden="true" />
                    공유
                  </Button>
                  <Button
                    size="sm"
                    className="h-10 gap-2"
                    onClick={() => begin("dialog")}
                    disabled={locked}
                  >
                    <Star className="h-4 w-4" aria-hidden="true" />
                    {pending === "read"
                      ? "내 리뷰 확인 중…"
                      : myReview
                        ? "리뷰 수정"
                        : "리뷰 작성"}
                  </Button>
                  {pending === "read" && (
                    <Button size="sm" variant="outline" onClick={close}>
                      조회 취소
                    </Button>
                  )}
                </div>
              </div>
              <address className="flex items-start gap-2 text-sm not-italic text-muted-foreground">
                <MapPin
                  className="mt-1 h-4 w-4 flex-shrink-0"
                  aria-hidden="true"
                />
                <span>{store.address}</span>
              </address>
              <div className="flex flex-wrap items-center gap-2">
                {store.categories.map((category, index) => (
                  <Badge
                    key={index}
                    variant="secondary"
                    className="text-xs font-normal"
                  >
                    {category}
                  </Badge>
                ))}
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto gap-2"
                  onClick={handleViewInNaverMap}
                >
                  <MapPin
                    className="h-4 w-4 text-primary"
                    aria-hidden="true"
                  />
                  네이버 길찾기
                </Button>
              </div>
            </div>
          </div>

          {/* 메뉴와 가격 */}
          <section
            className="min-w-0"
            aria-labelledby="menu-prices-heading"
          >
            <Card className="border-border shadow-none">
              <CardHeader className="pb-1">
                <CardTitle
                  id="menu-prices-heading"
                  className="flex items-center gap-2 text-xl"
                >
                  <Utensils
                    className="h-5 w-5 text-primary"
                    aria-hidden="true"
                  />
                  등록된 메뉴와 가격
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div id="store-menu-list" className="divide-y divide-border">
                  {refillItems.length > 0 ? (
                    [...refillItems]
                      .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
                      .slice(0, showAllMenus ? refillItems.length : 3)
                      .map((item: MenuItem, index: number) => (
                        <div
                          key={index}
                          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-3 lg:py-4"
                        >
                          <div className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-2 lg:block">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="break-words font-medium text-foreground">
                                {item.name}
                              </span>
                              {item.is_recommended && (
                                <Badge
                                  variant="secondary"
                                  className="border-none bg-primary/[0.08] text-xs font-semibold text-primary hover:bg-primary/10"
                                >
                                  추천
                                </Badge>
                              )}
                            </div>
                            {item.type && (
                              <p className="text-sm text-muted-foreground lg:mt-1">
                                {item.type}
                              </p>
                            )}
                          </div>
                          <span className="break-words text-xl font-semibold tabular-nums text-primary">
                            {item.price?.trim() || "가격 정보 없음"}
                          </span>
                        </div>
                      ))
                  ) : (
                    <p className="rounded-lg bg-muted p-4 text-sm text-muted-foreground">
                      <MenuPriceNotice sourceUrl={store.priceCheckUrl} />
                    </p>
                  )}
                </div>
                {refillItems.length > 3 && (
                  <div className="mt-4 text-center">
                    <Button
                      variant="outline"
                      onClick={() => setShowAllMenus(!showAllMenus)}
                      className="gap-2 text-primary"
                      aria-expanded={showAllMenus}
                      aria-controls="store-menu-list"
                    >
                      {showAllMenus ? (
                        <ChevronUp className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-4 w-4" aria-hidden="true" />
                      )}
                      {showAllMenus ? "메뉴 접기" : "모든 메뉴 보기"}
                    </Button>
                  </div>
                )}
                <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                  {store.menuVerifiedAt
                    ? `${formatVerifiedDate(store.menuVerifiedAt)} 출처 확인. `
                    : ""}
                  가격과 이용 조건은 방문 전 매장에 확인해주세요.
                </p>
              </CardContent>
            </Card>
          </section>

          {/* 운영 정보 */}
          <div className="min-w-0">
            <Card className="border-border shadow-none">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-xl">
                  <Clock className="w-5 h-5 text-primary" aria-hidden="true" />
                  운영 정보
                </CardTitle>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <ExternalRatings ratings={store.rating} />
                  <PlatformLinks store={store} />
                </div>
              </CardHeader>
              <CardContent className="grid gap-4 md:grid-cols-2">
                {/* 주소 */}
                <div className="col-span-full flex min-w-0 items-start gap-3">
                  <MapPin
                    className="w-5 h-5 text-muted-foreground mt-1 flex-shrink-0"
                    aria-hidden="true"
                  />
                  <div>
                    <h4 className="font-medium text-foreground mb-1">주소</h4>
                    <p className="text-muted-foreground text-sm">
                      {store.address}
                    </p>
                  </div>
                </div>

                {/* 전화번호 */}
                {store.phoneNumber && (
                  <div className="flex min-w-0 items-start gap-3">
                    <Phone
                      className="w-5 h-5 text-muted-foreground mt-1 flex-shrink-0"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <h4 className="font-medium text-foreground mb-1">
                        전화번호
                      </h4>
                      <p className="text-muted-foreground text-sm">
                        {store.phoneNumber}
                      </p>
                    </div>
                  </div>
                )}

                {/* 카테고리 */}
                <div className="flex min-w-0 items-start gap-3">
                  <Utensils
                    className="w-5 h-5 text-muted-foreground mt-1 flex-shrink-0"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <h4 className="font-medium text-foreground mb-2">
                      카테고리
                    </h4>
                    <div className="flex flex-wrap gap-2">
                      {store.categories.map((category, index) => (
                        <Badge
                          key={index}
                          variant="secondary"
                          className="text-xs"
                        >
                          {category}
                        </Badge>
                      ))}
                    </div>
                  </div>
                </div>

                {/* 운영시간 */}
                {store.businessHours && (
                  <div className="col-span-full flex min-w-0 items-start gap-3">
                    <Clock
                      className="w-5 h-5 text-muted-foreground mt-1 flex-shrink-0"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between">
                        <h4 className="font-medium text-foreground mb-1">
                          운영시간
                        </h4>
                        {businessHours.length > 0 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setShowAllHours(!showAllHours)}
                            className="h-10 w-10 p-2 text-muted-foreground hover:text-primary"
                            aria-label={
                              showAllHours
                                ? "주간 운영시간 접기"
                                : "주간 운영시간 보기"
                            }
                            aria-expanded={showAllHours}
                            aria-controls="store-business-hours"
                          >
                            {showAllHours ? (
                              <ChevronUp className="w-4 h-4" />
                            ) : (
                              <ChevronDown className="w-4 h-4" />
                            )}
                          </Button>
                        )}
                      </div>
                      <div
                        id="store-business-hours"
                        className="text-foreground text-sm"
                      >
                        {businessHours.length === 0 ? (
                          <p className="text-muted-foreground">
                            요일별 영업시간을 확인하지 못했습니다.
                          </p>
                        ) : showAllHours ? (
                          <div className="space-y-3">
                            {businessHours.map((item) => (
                              <div
                                key={item.day}
                                className={`p-3 rounded-lg border ${
                                  item.day === todayName
                                    ? "border-primary/40 bg-primary/5"
                                    : "border-border bg-muted/40"
                                }`}
                              >
                                <div className="flex flex-wrap justify-between items-start gap-2">
                                  <div className="flex items-center gap-2">
                                    <span
                                      className={`font-semibold ${
                                        item.day === todayName
                                          ? "text-primary"
                                          : "text-foreground"
                                      }`}
                                    >
                                      {item.day}요일
                                    </span>
                                    {item.day === todayName && (
                                      <span className="text-xs bg-primary text-primary-foreground px-2 py-1 rounded-full">
                                        오늘
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-right">
                                    <div
                                      className={`font-medium tabular-nums ${
                                        item.isClosed
                                          ? "text-muted-foreground"
                                          : "text-foreground"
                                      }`}
                                    >
                                      <HoursText segments={item.segments} />
                                    </div>
                                    {item.lastOrder && (
                                      <div className="text-xs text-muted-foreground mt-1 tabular-nums">
                                        라스트오더: {item.lastOrder}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div>
                            <p className="font-medium text-primary">
                              오늘 ({todayName})
                            </p>
                            <p
                              className={`tabular-nums ${
                                todayHours?.isClosed
                                  ? "text-muted-foreground"
                                  : "text-foreground"
                              }`}
                            >
                              {todayHours ? (
                                <HoursText segments={todayHours.segments} />
                              ) : (
                                "정보 없음"
                              )}
                            </p>
                            {todayHours?.lastOrder && (
                              <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                                라스트오더: {todayHours.lastOrder}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                      {hoursNote && (
                        <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">
                          {hoursNote}
                        </p>
                      )}
                      <p className="mt-2 text-xs text-muted-foreground">
                        {store.hoursVerifiedAt
                          ? `${formatVerifiedDate(store.hoursVerifiedAt)} 출처 확인. `
                          : ""}
                        영업시간과 라스트오더는 방문 전 매장에 확인해주세요.
                      </p>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* 이미지 갤러리 */}
          {photos.length > 1 && (
            <div className="col-span-full min-w-0">
              <Card className="border-border shadow-none">
                <CardHeader>
                  <CardTitle className="text-xl">추가 사진</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                    {photos.slice(1).map((url, index) => (
                      <button
                        key={`${url}-${index}`}
                        type="button"
                        className="aspect-square relative rounded-lg overflow-hidden bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                        onClick={(event) => {
                          photoTriggerRef.current = event.currentTarget;
                          setPhotoIndex(index + 1);
                        }}
                        aria-label={`${store.name} 사진 ${index + 2} 크게 보기`}
                        disabled={failedImages.has(url)}
                      >
                        {failedImages.has(url) ? (
                          <span className="flex h-full items-center justify-center px-3 text-xs text-muted-foreground">
                            사진을 불러올 수 없습니다.
                          </span>
                        ) : (
                          <Image
                            src={url}
                            alt={`${store.name} 사진 ${index + 2}`}
                            fill
                            sizes="(max-width: 768px) 50vw, 288px"
                            className="object-cover"
                            unoptimized
                            loading="lazy"
                            onError={() => handlePhotoError(url)}
                          />
                        )}
                      </button>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </div>
          )}

          {/* 리뷰 섹션 */}
          <div className="col-span-full min-w-0">
            <div id="reviews-section" className="scroll-mt-36">
              <StoreReviews
                storeId={store.id}
                storeName={store.name}
                key={owner ?? "guest"}
                refreshVersion={refreshReviews}
                reviewCount={store.reviewCount}
                avgRating={store.avgRating}
                showWriteForm={entry?.surface === "inline"}
                original={
                  entry?.surface === "inline" ? entry.original : undefined
                }
                onShowWriteFormChange={(show) =>
                  show ? begin("inline") : close()
                }
                entryLocked={locked}
                onDeleteOwn={(row) => begin("inline", row)}
                onReviewChanged={handleReviewChanged}
                onDraftChange={onDraftChange}
                onMyReviewChange={setMyReview}
              />
            </div>
          </div>
        </div>
      </main>

      <Dialog
        open={photoIndex !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPhotoIndex(null);
          }
        }}
      >
        <DialogContent
          className="max-h-[95dvh] w-[calc(100%_-_2rem)] max-w-5xl overflow-y-auto rounded-xl border-border bg-card p-4 shadow-none md:p-6"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            photoTriggerRef.current?.focus();
          }}
        >
          <DialogHeader className="pr-8 text-left">
            <DialogTitle>{store.name} 사진</DialogTitle>
            <DialogDescription>
              등록된 사진 {photos.length}장입니다. 좌우 버튼 또는 방향키로
              사진을 넘길 수 있습니다.
            </DialogDescription>
          </DialogHeader>
          {photoIndex !== null && (
            <Carousel
              opts={{ startIndex: photoIndex }}
              aria-label="전체 매장 사진"
            >
              <CarouselContent>
                {photos.map((url, index) => (
                  <CarouselItem
                    key={`${url}-${index}`}
                    aria-label={`사진 ${index + 1} / ${photos.length}`}
                  >
                    <div className="relative flex h-[65dvh] items-center justify-center overflow-hidden rounded-lg bg-muted md:h-[72dvh]">
                      {failedImages.has(url) ? (
                        <p className="text-sm text-muted-foreground">
                          사진을 불러올 수 없습니다.
                        </p>
                      ) : (
                        <Image
                          src={url}
                          alt={`${store.name} 전체 사진 ${index + 1}`}
                          fill
                          sizes="(max-width: 768px) 100vw, 1024px"
                          className="object-contain"
                          unoptimized
                          loading="lazy"
                          onError={() => handlePhotoError(url)}
                        />
                      )}
                    </div>
                  </CarouselItem>
                ))}
              </CarouselContent>
              {photos.length > 1 && (
                <div className="mt-3 flex justify-center gap-3">
                  <CarouselPrevious
                    className="static h-10 w-10 translate-y-0 shadow-none"
                    aria-label="이전 전체 사진"
                  />
                  <CarouselNext
                    className="static h-10 w-10 translate-y-0 shadow-none"
                    aria-label="다음 전체 사진"
                  />
                </div>
              )}
            </Carousel>
          )}
        </DialogContent>
      </Dialog>

      {/* Footer */}
      <footer className="bg-card border-t border-border mt-6">
        <div className="mx-auto max-w-4xl px-4 py-6 lg:max-w-5xl">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
            {/* 로고 및 설명 */}
            <div className="space-y-4">
              <div className="flex items-center space-x-2">
                <BrandMark size={40} className="shrink-0" />
                <div>
                  <h3 className="text-xl font-semibold text-foreground">
                    Refill Spot
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    우리 동네 무한리필 찾기
                  </p>
                </div>
              </div>
            </div>

            {/* 서비스 링크 */}
            <div className="space-y-4">
              <h4 className="text-sm font-semibold text-foreground">서비스</h4>
              <ul className="space-y-1 text-sm text-muted-foreground">
                <li>
                  <button
                    onClick={() => router.push("/")}
                    className="min-h-8 rounded-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    서비스 소개
                  </button>
                </li>
                <li>
                  <button
                    onClick={() => router.push("/map")}
                    className="min-h-8 rounded-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    가게 찾기
                  </button>
                </li>
                <li>
                  <button
                    onClick={() => router.push("/announcements")}
                    className="min-h-8 rounded-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    공지사항
                  </button>
                </li>
                <li>
                  <button
                    onClick={() => router.push("/contact")}
                    className="min-h-8 rounded-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    문의하기
                  </button>
                </li>
              </ul>
            </div>

            {/* 계정 링크 */}
            <div className="space-y-4">
              <h4 className="text-sm font-semibold text-foreground">계정</h4>
              <ul className="space-y-1 text-sm text-muted-foreground">
                {user && profile ? (
                  <>
                    <li>
                      <button
                        onClick={() => router.push("/profile")}
                        className="min-h-8 rounded-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        프로필
                      </button>
                    </li>
                    <li>
                      <button
                        onClick={() => router.push("/favorites")}
                        className="min-h-8 rounded-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        즐겨찾기
                      </button>
                    </li>
                  </>
                ) : (
                  <li>
                    <button
                      onClick={() => {
                        const currentUrl =
                          window.location.pathname + window.location.search;
                        router.push(
                          `/login?returnUrl=${encodeURIComponent(currentUrl)}`,
                        );
                      }}
                      className="min-h-8 rounded-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      로그인 / 회원가입
                    </button>
                  </li>
                )}
              </ul>
            </div>
          </div>

          {/* 하단 구분선 및 저작권 */}
          <div className="border-t border-border mt-6 pt-6 space-y-4">
            {/* 약관 링크들 */}
            <div className="flex flex-wrap justify-center gap-4 text-sm text-muted-foreground">
              <a
                href="/privacy"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-primary"
              >
                개인정보처리방침
              </a>
              <span>|</span>
              <a
                href="/terms"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-primary"
              >
                이용약관
              </a>
              <span>|</span>
              <a
                href="/location-terms"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-primary"
              >
                위치기반 서비스 이용약관
              </a>
            </div>

            {/* 회사 정보 */}
            <div className="text-center space-y-2 text-sm text-muted-foreground">
              <div>
                <span className="font-medium text-foreground">
                  (주)리필스팟
                </span>
              </div>
              <div>이메일 문의 : refillspot.official@gmail.com</div>
            </div>

            {/* 저작권 */}
            <div className="text-center pt-4">
              <p className="text-sm text-muted-foreground">
                Copyright ⓒ 2025 Refill-spot
              </p>
            </div>
          </div>
        </div>
      </footer>

      {/* 리뷰 작성 다이얼로그 */}
      {store && (
        <ReviewWriteDialog
          key={owner ?? "guest"}
          refillItems={refillItems}
          open={entry?.surface === "dialog"}
          onOpenChange={(open) => {
            if (!open) {
              close();
            }
          }}
          storeId={store.id}
          storeName={store.name}
          existingReview={
            entry?.surface === "dialog" ? entry.original : undefined
          }
          onReviewSubmitted={handleReviewChanged}
          onDraftChange={onDraftChange}
        />
      )}

      {/* 로그인 필요 다이얼로그 */}
      <Dialog open={showLoginAlert} onOpenChange={setShowLoginAlert}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>로그인이 필요합니다</DialogTitle>
            <DialogDescription>
              즐겨찾기를 추가하려면 먼저 로그인해주세요.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowLoginAlert(false)}>
              취소
            </Button>
            <Button
              onClick={() => {
                const currentUrl =
                  window.location.pathname + window.location.search;
                router.push(
                  `/login?returnUrl=${encodeURIComponent(currentUrl)}`,
                );
              }}
            >
              로그인하기
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
