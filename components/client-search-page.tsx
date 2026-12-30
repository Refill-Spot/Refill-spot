"use client";

import Header from "@/components/header";
import KakaoMap from "@/components/kakao-map";
import SearchFilters from "@/components/search-filters";
import StoreList from "@/components/store-list";
import { useMapView } from "@/hooks/use-map-view";
import { Store } from "@/types/store";
import { useCallback, useState } from "react";

export default function ClientSearchPage() {
  const {
    stores,
    loading,
    error,
    userLocation,
    handleSearch,
    getCurrentLocation,
    setCustomLocation,
  } = useMapView();

  const [sort, setSort] = useState<"default" | "rating" | "distance">(
    "default",
  );
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [selectedStore, setSelectedStore] = useState<Store | null>(null);

  // 지도는 검색 중에도 유지되므로, 새 검색 전에 이전 가게 선택을 해제합니다.
  const searchStores = useCallback(
    (query: string) => {
      setSelectedStore(null);
      handleSearch(query);
    },
    [handleSearch],
  );
  const searchLocation = useCallback(
    (lat: number, lng: number, maxDistance?: number) => {
      setSelectedStore(null);
      setCustomLocation(lat, lng, maxDistance);
    },
    [setCustomLocation],
  );

  // URL 파라미터 처리는 use-map-view.ts에서 담당하므로 여기서는 제거

  // 네이버 지도로 보기
  const handleViewInNaverMap = useCallback((store: Store) => {
    const naverMapUrl = `nmap://place?lat=${store.position.lat}&lng=${
      store.position.lng
    }&name=${encodeURIComponent(store.name)}&appname=com.refillspot.app`;

    const webMapUrl = `https://map.naver.com/v5/search/${encodeURIComponent(
      store.name,
    )}?c=${store.position.lng},${store.position.lat},15,0,0,0,dh`;

    if (
      /Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
        navigator.userAgent,
      )
    ) {
      window.location.href = naverMapUrl;
      setTimeout(() => {
        window.open(webMapUrl, "_blank");
      }, 1000);
    } else {
      window.open(webMapUrl, "_blank");
    }
  }, []);

  return (
    <main className="flex h-dvh flex-col bg-muted/60">
      <Header
        onSearch={searchStores}
        onLocationRequest={getCurrentLocation}
        onCustomLocationSet={searchLocation}
        onFilterToggle={() => setIsFilterOpen((open) => !open)}
      />

      <div className="flex flex-1 overflow-hidden">
        {/* 왼쪽 사이드바 - 가게 목록 */}
        <aside className="hidden w-[24rem] shrink-0 lg:block xl:w-[26rem] border-r border-border overflow-y-auto bg-white">
          <div className="h-full flex flex-col">
            {/* 가게 목록 헤더 */}
            <div className="flex flex-wrap items-baseline gap-x-2 border-b bg-muted/40 px-4 py-3">
              <h3 className="text-xl font-semibold text-foreground">가게 목록</h3>
              {stores.length > 0 && (
                <p className="text-sm text-muted-foreground mt-1">
                  총{" "}
                  <span className="font-semibold text-primary">
                    {stores.length}
                  </span>
                  개의 가게
                </p>
              )}
            </div>

            {/* 가게 목록 */}
            <div className="flex-1 overflow-y-auto">
              {loading ? (
                <div className="flex items-center justify-center h-full">
                  <div className="text-center">
                    <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mx-auto mb-4"></div>
                    <p className="text-muted-foreground">검색 중...</p>
                  </div>
                </div>
              ) : error ? (
                <div className="flex items-center justify-center h-full p-4">
                  <div className="text-center">
                    <p className="text-red-500 mb-4">{error}</p>
                    <button
                      onClick={() => window.location.reload()}
                      className="px-4 py-2 bg-primary text-primary-foreground rounded-md hover:bg-primary/90"
                    >
                      다시 시도
                    </button>
                  </div>
                </div>
              ) : (
                <StoreList
                  stores={stores}
                  selectedStore={selectedStore}
                  onStoreSelect={setSelectedStore}
                />
              )}
            </div>
          </div>
        </aside>

        {/* 필터 패널 */}
        {isFilterOpen && (
          <div className="fixed inset-0 z-50 bg-black bg-opacity-50">
            <div className="flex h-full w-80 max-w-full flex-col bg-card lg:w-96">
              <div className="flex shrink-0 items-center justify-between border-b px-4 py-2">
                <h2 className="text-xl font-semibold text-foreground">필터</h2>
                <button
                  onClick={() => setIsFilterOpen(false)}
                  aria-label="필터 닫기"
                  className="grid h-10 w-10 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <svg
                    className="w-6 h-6"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M6 18L18 6M6 6l12 12"
                    />
                  </svg>
                </button>
              </div>
              <SearchFilters
                showHeading={false}
                userLocation={userLocation}
                onApplyFilters={() => setIsFilterOpen(false)}
              />
            </div>
          </div>
        )}

        {/* 메인 콘텐츠 영역 - 지도 */}
        <div className="relative min-w-0 flex-1 [--map-action-top:4rem] lg:[--map-action-top:1rem]">
          {/* 상단 필터 버튼 */}
          <div className="absolute left-16 top-4 z-10 md:left-4">
            <button
              className="flex h-10 items-center gap-2 rounded-md border border-primary bg-card px-3 text-sm font-semibold text-primary shadow-sm hover:bg-primary hover:text-primary-foreground lg:hidden"
              onClick={() => setIsFilterOpen(!isFilterOpen)}
            >
              <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                <path
                  fillRule="evenodd"
                  d="M3 3a1 1 0 011-1h12a1 1 0 011 1v3a1 1 0 01-.293.707L12 11.414V15a1 1 0 01-.293.707l-2 2A1 1 0 018 17v-5.586L3.293 6.707A1 1 0 013 6V3z"
                  clipRule="evenodd"
                />
              </svg>
              필터
            </button>
          </div>

          {/* 결과 요약 */}
          {stores.length > 0 && (
            <div className="absolute right-4 top-4 z-10 flex min-h-10 max-w-[calc(100%_-_11rem)] items-center rounded-md border bg-card px-3 py-2 shadow-sm">
              <p className="text-sm text-foreground">
                총{" "}
                <span className="font-semibold text-primary">
                  {stores.length}
                </span>
                개의 가게 표시
              </p>
            </div>
          )}

          {/* 지도 영역 */}
          <KakaoMap
            stores={stores}
            userLocation={userLocation}
            enableClustering={true}
            selectedStore={selectedStore}
            onStoreSelect={setSelectedStore}
            onLocationChange={() => {}} // 위치 변경 시 아무 작업 안함 (자동 검색 비활성화)
            onManualSearch={searchLocation} // 수동 검색 시 위치 업데이트 및 데이터 로드
            isVisible={true}
          />
          {loading && (
            <p
              role="status"
              className="absolute bottom-4 left-1/2 z-30 -translate-x-1/2 rounded bg-white px-4 py-2 text-sm text-muted-foreground shadow"
            >
              검색 중...
            </p>
          )}
          {error && !loading && (
            <div className="absolute inset-0 z-40 flex items-center justify-center bg-muted">
              <div className="text-center">
                <p className="text-red-500 mb-4">가게를 불러올 수 없습니다</p>
                <button
                  onClick={() => window.location.reload()}
                  className="px-4 py-2 bg-primary text-primary-foreground rounded-md hover:bg-primary/90 transition-colors"
                >
                  다시 시도
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
