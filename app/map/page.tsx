"use client";

import { ErrorBoundary } from "@/components/error-boundary";
import Header from "@/components/header";
import KakaoMap from "@/components/kakao-map";
import SearchFilters, { type FilterIntent } from "@/components/search-filters";
import { StoreListSkeleton } from "@/components/skeleton-loader";
import StoreList from "@/components/store-list";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "@/components/ui/use-toast";
import { useGeolocation } from "@/hooks/use-geolocation";
import { useMediaQuery } from "@/hooks/use-media-query";
import type { StoreFilters } from "@/hooks/use-stores";
import {
  getUserLocation,
  isLocationValid,
  saveUserLocation,
  type UserLocation,
} from "@/lib/location-storage";
import { apiLogger, geolocationLogger } from "@/lib/logger";
import { reconcileSelectedStore } from "@/lib/map-selection";
import { parseCoordinates } from "@/lib/coordinate-input";
import { Store } from "@/types/store";
import { List, Loader2, Map, SlidersHorizontal, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

// 메모이제이션된 StoreList 컴포넌트
const MemoizedStoreList = memo(StoreList);

const categories = [
  "고기",
  "해산물",
  "한식",
  "양식",
  "중식",
  "일식",
  "카페",
  "디저트",
];

type StoreQuery = {
  key: string;
  filters: {
    lat?: number;
    lng?: number;
    radius?: number;
    minRating?: number;
    categories?: string[];
    query?: string;
  };
  page: number;
  hasMore: boolean;
  baseLoading: boolean;
};

type MapCenter = Omit<UserLocation, "timestamp">;

function sameCenter(previous: MapCenter | null, next: MapCenter) {
  return (
    previous?.lat === next.lat &&
    previous?.lng === next.lng &&
    previous?.source === next.source
  );
}

function HomeContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const geolocation = useGeolocation();
  const [stores, setStores] = useState<Store[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [center, setCenter] = useState<MapCenter | null>(null);
  const userLocation = useMemo(
    () => (center ? { lat: center.lat, lng: center.lng } : null),
    [center],
  );
  const confirmedCenter = useRef<MapCenter | null>(null);
  const confirmCenter = useCallback((next: MapCenter) => {
    const previous = confirmedCenter.current;
    confirmedCenter.current = next;
    return !sameCenter(previous, next);
  }, []);

  // 지도 및 페이지네이션 관련 상태
  const [selectedStore, setSelectedStore] = useState<Store | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [allStores, setAllStores] = useState<Store[]>([]);
  const activeQueryRef = useRef<StoreQuery | null>(null);
  const pendingRequestRef = useRef<{ cancel: () => void } | null>(null);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  // 처음 열기 전에는 패널을 만들지 않고, 닫을 때는 애니메이션과 포커스 복귀를 유지한다.
  const [filterUsesSheet, setFilterUsesSheet] = useState<boolean | null>(null);
  const [isResultsExpanded, setIsResultsExpanded] = useState(false);
  const [isMapExpanded, setIsMapExpanded] = useState(false);
  // 두 레이아웃을 모두 사용한 뒤에는 각각의 스크롤과 사진 상태를 보존한다.
  const [keepBothLists, setKeepBothLists] = useState(false);
  const onLayoutChange = useCallback(() => setKeepBothLists(true), []);
  const isDesktop = useMediaQuery("(min-width: 1024px)", onLayoutChange);
  const filterTriggerRef = useRef<HTMLElement | null>(null);
  const resultsToggleRef = useRef<HTMLButtonElement | null>(null);
  const mobileResultsRef = useRef<HTMLDivElement | null>(null);
  const previewTitleRef = useRef<HTMLHeadingElement | null>(null);
  const selectionOriginRef = useRef<{
    element: HTMLElement;
    storeId: number;
    resultsExpanded: boolean;
  } | null>(null);
  const pendingSelectionFocusRef = useRef<"preview" | "results" | null>(null);

  const activeCategories =
    searchParams.get("categories")?.split(",").filter(Boolean) || [];
  const activeConditions = [
    {
      key: "q",
      label: searchParams.get("q") ? `검색: ${searchParams.get("q")}` : null,
    },
    {
      key: "distance",
      label: searchParams.get("distance")
        ? `반경 ${searchParams.get("distance")}km`
        : null,
    },
    {
      key: "rating",
      label:
        Number(searchParams.get("rating")) > 0
          ? `평점 ${searchParams.get("rating")} 이상`
          : null,
    },
  ].filter((condition) => condition.label);

  // 주소는 이동이 끝나야 바뀌므로, 그 사이의 조작이 직전 변경을 지우지 않도록
  // 마지막으로 요청한 주소를 기준으로 다음 조건을 만듭니다.
  const latestParamsRef = useRef(searchParams.toString());
  useEffect(() => {
    latestParamsRef.current = searchParams.toString();
  }, [searchParams]);

  const replaceParams = useCallback(
    (params: URLSearchParams) => {
      latestParamsRef.current = params.toString();
      const queryString = params.toString();
      const path = window.location.pathname;
      router.replace(queryString ? `${path}?${queryString}` : path, {
        scroll: false,
      });
    },
    [router],
  );

  const removeCondition = (key: string) => {
    const params = new URLSearchParams(latestParamsRef.current);
    params.delete(key);
    replaceParams(params);
  };

  const handleCategorySelect = (category: string | null) => {
    const params = new URLSearchParams(latestParamsRef.current);
    const categories =
      params.get("categories")?.split(",").filter(Boolean) || [];
    const nextCategories = category
      ? categories.includes(category)
        ? categories.filter((value) => value !== category)
        : [...categories, category]
      : [];

    if (nextCategories.length > 0) {
      params.set("categories", nextCategories.join(","));
    } else {
      params.delete("categories");
    }

    replaceParams(params);
  };

  const handleStoreSelect = useCallback(
    (store: Store | null) => {
      const focusedElement = document.activeElement;
      const focusedResult =
        !isDesktop &&
        focusedElement instanceof HTMLElement &&
        mobileResultsRef.current?.contains(focusedElement)
          ? focusedElement
          : null;
      const restoreResultsFocus =
        !store &&
        !isDesktop &&
        previewTitleRef.current?.closest("section")?.contains(focusedElement);

      if (store) {
        selectionOriginRef.current = focusedResult
          ? {
              element: focusedResult,
              storeId: store.id,
              resultsExpanded: isResultsExpanded,
            }
          : null;
        pendingSelectionFocusRef.current = focusedResult ? "preview" : null;
      } else {
        pendingSelectionFocusRef.current = restoreResultsFocus
          ? "results"
          : null;
      }

      setSelectedStore(store);
      setIsResultsExpanded(
        restoreResultsFocus
          ? (selectionOriginRef.current?.resultsExpanded ?? false)
          : false,
      );
      setIsMapExpanded(Boolean(store));
    },
    [isDesktop, isResultsExpanded],
  );

  useEffect(() => {
    const pendingFocus = pendingSelectionFocusRef.current;
    if (!pendingFocus) {
      return;
    }
    pendingSelectionFocusRef.current = null;
    if (isDesktop) {
      return;
    }

    if (pendingFocus === "preview") {
      const target = selectedStore ? previewTitleRef.current : null;
      (target ?? resultsToggleRef.current)?.focus({ preventScroll: true });
      return;
    }

    const origin = selectionOriginRef.current;
    const result = origin?.element.isConnected
      ? origin.element
      : origin
        ? mobileResultsRef.current?.querySelector<HTMLElement>(
            `[data-store-select-id="${origin.storeId}"]`,
          )
        : null;
    if (result && result.getClientRects().length > 0) {
      result.focus({ preventScroll: true });
      result.scrollIntoView({ block: "nearest" });
    } else {
      resultsToggleRef.current?.focus({ preventScroll: true });
    }
    selectionOriginRef.current = null;
  }, [selectedStore, isMapExpanded, isResultsExpanded, isDesktop]);

  const cancelStoreRequest = useCallback(() => {
    activeQueryRef.current = null;
    const pendingRequest = pendingRequestRef.current;
    pendingRequestRef.current = null;
    pendingRequest?.cancel();
  }, []);

  useEffect(() => cancelStoreRequest, [cancelStoreRequest]);

  // 가게 목록 가져오기 (페이지네이션 지원)
  const fetchStores = useCallback(
    async (
      lat?: number,
      lng?: number,
      radius?: number,
      minRating?: number,
      categories?: string[],
      page: number = 1,
      append: boolean = false,
      query?: string,
    ) => {
      apiLogger.debug("fetchStores 호출됨", {
        lat: lat?.toFixed(8),
        lng: lng?.toFixed(8),
        radius,
        page,
        append,
        minRating,
        categories,
        query,
      });

      const coordinates = parseCoordinates({
        latitude: lat,
        longitude: lng,
      });
      const params = new URLSearchParams();
      if (coordinates.success) {
        params.set("lat", coordinates.data.latitude.toString());
        params.set("lng", coordinates.data.longitude.toString());
        params.set("radius", (radius || 5).toString());
        params.set("limit", "20");
        if (minRating && minRating > 0) {
          params.set("minRating", minRating.toString());
        }
        if (categories && categories.length > 0) {
          params.set("categories", categories.join(","));
        }
        if (query?.trim()) {
          params.set("query", query.trim());
        }
      }

      const key = params.toString();
      let activeQuery = activeQueryRef.current;
      if (append) {
        if (
          activeQuery?.key !== key ||
          activeQuery.baseLoading ||
          pendingRequestRef.current ||
          !activeQuery.hasMore ||
          page !== activeQuery.page + 1
        ) {
          return null;
        }
        setLoadingMore(true);
      } else {
        cancelStoreRequest();
        activeQuery = {
          key,
          filters: {
            lat,
            lng,
            radius,
            minRating,
            categories: categories && [...categories],
            query,
          },
          page: 1,
          hasMore: false,
          baseLoading: true,
        };
        activeQueryRef.current = activeQuery;
        setLoading(true);
        setLoadingMore(false);
        setHasMore(false);
        setError(null);
        setSelectedStore(null);
      }

      const queryOwner = activeQuery;
      const controller = new AbortController();
      let timedOut = false;
      let interrupt!: (error: Error) => void;
      const interrupted = new Promise<never>((_, reject) => {
        interrupt = reject;
      });
      const timeoutId = setTimeout(() => {
        timedOut = true;
        interrupt(new Error("Store request timed out"));
        controller.abort();
      }, 10000);
      const request = {
        cancel: () => {
          clearTimeout(timeoutId);
          interrupt(new Error("Store request superseded"));
          controller.abort();
        },
      };
      pendingRequestRef.current = request;
      const ownsRequest = () =>
        pendingRequestRef.current === request &&
        activeQueryRef.current === queryOwner;

      try {
        if (coordinates.success) {
          params.set("page", page.toString());
        }
        const url = `/api/stores${params.size ? `?${params.toString()}` : ""}`;

        apiLogger.debug("API 요청 URL", { url });
        // The deadline also covers body parsing when the transport ignores abort.
        const data = await Promise.race([
          (async () => {
            const response = await fetch(url, {
              signal: controller.signal,
              headers: { "Cache-Control": "no-cache" },
            });
            if (!response.ok) {
              const errorText = await response.text();
              throw new Error(
                `HTTP error! status: ${response.status} - ${errorText}`,
              );
            }
            return response.json();
          })(),
          interrupted,
        ]);
        if (!ownsRequest()) {
          return null;
        }

        apiLogger.debug("API 응답 데이터", data);
        if (!data.success || data.error) {
          throw new Error(
            data.error?.message ||
              "가게 정보를 불러오는 중 오류가 발생했습니다.",
          );
        }

        const storeData = data.data || [];
        const pagination = data.pagination || {};

        if (append) {
          setStores((prevStores) => [...prevStores, ...storeData]);
          setAllStores((prevStores) => [...prevStores, ...storeData]);
        } else {
          setStores(storeData);
          setAllStores(storeData);
          setSelectedStore((current) =>
            reconcileSelectedStore(current, storeData),
          );
        }

        queryOwner.hasMore = Boolean(pagination.hasMore);
        queryOwner.page = page;
        setHasMore(queryOwner.hasMore);

        if (storeData.length === 0 && !append) {
          toast({
            title: "알림",
            description: "해당 지역에 등록된 가게가 없습니다.",
          });
        }
        return queryOwner;
      } catch (err) {
        if (!ownsRequest()) {
          return null;
        }
        apiLogger.error("fetchStores 오류:", err);
        const errorMessage = timedOut
          ? "요청 시간이 초과되었습니다. 다시 시도해주세요."
          : "가게 정보를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.";
        if (!append) {
          setStores([]);
          setAllStores([]);
          setHasMore(false);
          setSelectedStore(null);
          setError(errorMessage);
        }
        toast({
          title: timedOut ? "시간 초과" : "오류",
          description: timedOut
            ? "요청 시간이 초과되었습니다. 네트워크 상태를 확인해주세요."
            : errorMessage,
          variant: "destructive",
        });
        return null;
      } finally {
        clearTimeout(timeoutId);
        if (ownsRequest()) {
          pendingRequestRef.current = null;
          queryOwner.baseLoading = false;
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [cancelStoreRequest],
  );

  // 더보기 함수
  const loadMoreStores = useCallback(() => {
    const activeQuery = activeQueryRef.current;
    if (!activeQuery) {
      return;
    }
    const { lat, lng, radius, minRating, categories, query } =
      activeQuery.filters;
    fetchStores(
      lat,
      lng,
      radius,
      minRating,
      categories,
      activeQuery.page + 1,
      true,
      query,
    );
  }, [fetchStores]);

  const retryStores = useCallback(() => {
    const activeQuery = activeQueryRef.current;
    if (!activeQuery) {
      return;
    }
    const { lat, lng, radius, minRating, categories, query } =
      activeQuery.filters;
    fetchStores(lat, lng, radius, minRating, categories, 1, false, query);
  }, [fetchStores]);

  // 초기 로드
  useEffect(() => {
    let cancelled = false;
    const restoreCenter = (location: MapCenter) => {
      setCenter((previous) =>
        sameCenter(previous, location) ? previous : location,
      );
    };
    const loadInitialData = async () => {
      // URL 파라미터에서 위치 정보 및 필터 정보 확인
      const urlLat = searchParams.get("lat");
      const urlLng = searchParams.get("lng");
      const urlCategories = searchParams.get("categories");
      const urlDistance = searchParams.get("distance");
      const urlRating = searchParams.get("rating");
      const urlQuery = searchParams.get("q");
      const urlSource = searchParams.get("source");
      const searchLocation = searchParams.get("searchLocation");
      const radius = urlDistance ? parseFloat(urlDistance) : undefined;
      const minRating = urlRating ? parseFloat(urlRating) : undefined;
      const selectedCategories = urlCategories
        ? urlCategories.split(",")
        : undefined;
      const query = urlQuery || undefined;

      if (urlLat && urlLng) {
        // URL 파라미터에 위치 정보가 있으면 사용
        const lat = parseFloat(urlLat);
        const lng = parseFloat(urlLng);

        if (!isNaN(lat) && !isNaN(lng)) {
          const location: MapCenter = {
            lat,
            lng,
            source:
              urlSource === "gps" || urlSource === "default"
                ? urlSource
                : "manual",
          };
          restoreCenter(location);

          const owner = await fetchStores(
            lat,
            lng,
            radius ?? 5,
            minRating,
            selectedCategories,
            1,
            false,
            query,
          );
          if (cancelled || !owner || activeQueryRef.current !== owner) {
            return;
          }

          // 같은 검색 중심에서 조건만 바뀌면 위치를 다시 저장하거나 알리지 않습니다.
          if (!confirmCenter(location)) {
            return;
          }
          saveUserLocation(location);

          const sourceText = searchLocation
            ? `${searchLocation}`
            : urlSource === "gps"
              ? "이전에 확인한 위치"
              : urlSource === "manual"
                ? "설정한 위치"
                : "이전 위치";

          // 필터 적용 메시지 생성
          const filterDesc = [];
          if (radius !== undefined && radius !== 5) {
            filterDesc.push(`반경 ${radius}km`);
          }
          if (minRating && minRating > 0) {
            filterDesc.push(`평점 ${minRating}점 이상`);
          }
          if (selectedCategories && selectedCategories.length > 0) {
            filterDesc.push(`카테고리: ${selectedCategories.join(", ")}`);
          }
          if (query) {
            filterDesc.push(`검색어: "${query}"`);
          }

          toast({
            title: "위치 설정 완료",
            description:
              filterDesc.length > 0
                ? `${sourceText} 주변에서 ${filterDesc.join(", ")} 조건으로 검색합니다.`
                : `${sourceText} 주변의 가게를 표시합니다.`,
          });
          return;
        }
      }

      // URL 파라미터가 없으면 저장된 위치 정보 복원 시도
      const savedLocation = getUserLocation();

      if (savedLocation && isLocationValid(savedLocation)) {
        // 저장된 위치 정보가 있으면 사용
        restoreCenter(savedLocation);
        const owner = await fetchStores(
          savedLocation.lat,
          savedLocation.lng,
          radius ?? 5,
          minRating,
          selectedCategories,
          1,
          false,
          query,
        );
        if (cancelled || !owner || activeQueryRef.current !== owner) {
          return;
        }

        if (!confirmCenter(savedLocation)) {
          return;
        }
        const sourceText =
          savedLocation.source === "gps"
            ? "이전에 확인한 위치"
            : savedLocation.source === "manual"
              ? "이전에 설정한 위치"
              : "기본 위치";

        toast({
          title: "위치 복원 완료",
          description: `${sourceText} 주변의 가게를 표시합니다.`,
        });
      } else {
        // 저장된 위치 정보가 없으면 기본 위치 사용 (강남역 - 헬로 브라질강남역 좌표)
        const defaultLocation: MapCenter = {
          lat: 37.5006249,
          lng: 127.0277083,
          source: "default",
        };

        geolocationLogger.info(
          "기본 위치 설정 (서울 강남구 중심)",
          defaultLocation,
        );
        restoreCenter(defaultLocation);
        const owner = await fetchStores(
          defaultLocation.lat,
          defaultLocation.lng,
          radius ?? 10,
          minRating,
          selectedCategories,
          1,
          false,
          query,
        );
        if (cancelled || !owner || activeQueryRef.current !== owner) {
          return;
        }

        // 기본 위치 저장
        if (!confirmCenter(defaultLocation)) {
          return;
        }
        saveUserLocation(defaultLocation);

        toast({
          title: "기본 위치 적용",
          description:
            "서울 강남역 주변의 가게를 표시합니다. 위치 버튼을 눌러 현재 위치로 변경할 수 있습니다.",
        });
      }
    };

    loadInitialData();
    return () => {
      cancelled = true;
      cancelStoreRequest();
    };
  }, [searchParams, fetchStores, cancelStoreRequest, confirmCenter]);

  // 검색어 파라미터 처리 (별도 useEffect)
  useEffect(() => {
    const searchQuery = searchParams.get("search");

    if (searchQuery && !loading && allStores.length > 0) {
      const filteredStores = allStores.filter(
        (store) =>
          store.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
          store.address.toLowerCase().includes(searchQuery.toLowerCase()),
      );

      setStores(filteredStores);

      if (filteredStores.length === 0) {
        toast({
          title: "검색 결과 없음",
          description: "검색 조건에 맞는 가게가 없습니다.",
        });
      } else {
        toast({
          title: "검색 완료",
          description: `"${searchQuery}" 검색 결과 ${filteredStores.length}개를 표시합니다.`,
        });
      }
    }
  }, [searchParams, loading, allStores]);

  // 현재 위치 가져오기 요청
  const handleGetCurrentLocation = useCallback(async () => {
    try {
      const coordinates = await geolocation.getCurrentPosition({
        saveToStorage: true,
        source: "gps",
        showToast: true,
        customSuccessMessage: "현재 위치 주변의 가게를 표시합니다.",
      });

      const location: MapCenter = { ...coordinates, source: "gps" };
      setCenter(location);
      confirmCenter(location);
      fetchStores(coordinates.lat, coordinates.lng, 5);

      // 지도에 위치 업데이트
    } catch (error) {
      // 에러는 useGeolocation 훅에서 이미 처리됨
      geolocationLogger.error("위치 정보 가져오기 실패:", error);
    }
  }, [geolocation, fetchStores, confirmCenter]);

  // 사용자 지정 위치 설정
  const setCustomLocation = useCallback(
    (lat: number, lng: number, radius: number = 5) => {
      geolocationLogger.debug("수동 검색으로 위치 설정", {
        lat: lat.toFixed(8),
        lng: lng.toFixed(8),
        radius,
      });

      const location: MapCenter = { lat, lng, source: "manual" };
      setCenter(location);

      // 새 위치의 가게는 주소가 바뀌면 초기 로드 effect가 가져옵니다.
      // 음식 종류는 유지하고 이전 위치의 이름·반경과 가게 검색어는 지웁니다.
      const params = new URLSearchParams(latestParamsRef.current);
      const previousParams = params.toString();
      params.set("lat", String(lat));
      params.set("lng", String(lng));
      params.set("source", location.source);
      params.delete("searchLocation");
      params.delete("q");
      if (radius === 5) {
        params.delete("distance");
      } else {
        params.set("distance", String(radius));
      }
      if (params.toString() === previousParams) {
        fetchStores(
          lat,
          lng,
          radius,
          Number(params.get("rating")) || undefined,
          params.get("categories")?.split(","),
        );
      } else {
        replaceParams(params);
      }

      // 수동 설정 위치 정보 저장
      confirmCenter(location);
      saveUserLocation(location);

      // 지도에 위치 업데이트

      toast({
        title: "위치 설정 완료",
        description: "설정한 위치 주변의 가게를 표시합니다.",
      });
    },
    [replaceParams, fetchStores, confirmCenter],
  );

  // 등록된 가게 검색. 다른 조건에 가려지지 않도록 검색어만 남기고 API 최대 반경에서 찾습니다.
  const handleSearch = useCallback(
    (query: string) => {
      const params = new URLSearchParams();
      if (center) {
        params.set("lat", String(center.lat));
        params.set("lng", String(center.lng));
        params.set("source", center.source);
      }
      params.set("q", query.trim());
      params.set("distance", "50");
      replaceParams(params);
    },
    [center, replaceParams],
  );

  // 사이드바 필터 적용
  const handleApplyFilters = useCallback(
    (filters: StoreFilters, intent: FilterIntent = "filters") => {
      apiLogger.debug("필터 적용", filters);

      // 위치 정보 결정 (필터에서 제공된 위치 또는 현재 사용자 위치)
      const hasLocation = "latitude" in filters || "longitude" in filters;
      const coordinates = parseCoordinates(
        hasLocation || intent === "gps"
          ? filters
          : { latitude: userLocation?.lat, longitude: userLocation?.lng },
      );
      const radius = filters.maxDistance || 5;

      if (coordinates.success) {
        const { latitude: lat, longitude: lng } = coordinates.data;
        if (intent === "gps") {
          const location: MapCenter = { lat, lng, source: "gps" };
          setCenter(location);
          confirmCenter(location);
          saveUserLocation(location);
        }

        // 필터가 적용된 조건으로 가게 목록 다시 로드 (페이지 초기화)
        fetchStores(
          lat,
          lng,
          radius,
          filters.minRating,
          filters.categories,
          1,
          false,
          filters.query,
        );

        // 검색어 필터링은 서버에서 처리되므로 클라이언트 사이드 필터링 제거

        const filterDesc = [];
        if (radius !== 5) {
          filterDesc.push(`반경 ${radius}km`);
        }
        if (filters.minRating && filters.minRating > 0) {
          filterDesc.push(`평점 ${filters.minRating}점 이상`);
        }
        if (filters.categories && filters.categories.length > 0) {
          filterDesc.push(`카테고리: ${filters.categories.join(", ")}`);
        }
        if (filters.query) {
          filterDesc.push(`검색어: "${filters.query}"`);
        }

        const conditions = filterDesc.length
          ? filterDesc.join(", ") + " 조건"
          : "모든 조건";
        toast({
          title: intent === "gps" ? "위치 및 필터 적용 완료" : "필터 적용 완료",
          description: `${intent === "gps" ? "현재 위치 주변에서 " : ""}${conditions}으로 검색합니다.`,
        });
      } else {
        if (hasLocation) {
          setCenter(null);
        }
        toast({
          title: "위치 정보 필요",
          description: "필터를 적용하려면 위치 정보가 필요합니다.",
          variant: "destructive",
        });
      }
    },
    [userLocation, fetchStores, confirmCenter],
  );

  const applyPanelFilters = (filters: StoreFilters, intent: FilterIntent) => {
    handleApplyFilters(filters, intent);
    setIsFilterOpen(false);
  };

  // 필터 토글 핸들러
  const handleFilterToggle = useCallback(() => {
    if (!isFilterOpen) {
      setFilterUsesSheet(isDesktop);
      if (document.activeElement instanceof HTMLElement) {
        filterTriggerRef.current = document.activeElement;
      }
    }
    setIsFilterOpen(!isFilterOpen);
  }, [isFilterOpen, isDesktop]);

  // 데스크톱 목록과 모바일 결과 패널에서 같은 상태와 페이지네이션 사용
  const ResultsContent = useMemo(() => {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-card">
        {loading ? (
          <StoreListSkeleton />
        ) : error ? (
          <div className="flex h-full items-center justify-center p-6">
            <div className="text-center">
              <p className="mb-4 text-sm text-destructive" role="alert">
                {error}
              </p>
              <Button onClick={retryStores}>다시 시도</Button>
            </div>
          </div>
        ) : (
          <div className="pb-3">
            <MemoizedStoreList
              stores={stores}
              selectedStore={selectedStore}
              onStoreSelect={handleStoreSelect}
            />

            {/* 더보기 버튼 */}
            {hasMore && !loading && !error && (
              <div className="px-3 pt-3">
                <Button
                  onClick={loadMoreStores}
                  disabled={loadingMore}
                  variant="outline"
                  className="h-9 w-full rounded-sm bg-card text-xs"
                >
                  {loadingMore ? (
                    <>
                      <Loader2
                        className="mr-2 h-4 w-4 animate-spin"
                        aria-hidden="true"
                      />
                      로딩 중...
                    </>
                  ) : (
                    `가게 더 보기 (${stores.length}개 표시 중)`
                  )}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }, [
    loading,
    error,
    stores,
    selectedStore,
    handleStoreSelect,
    hasMore,
    loadingMore,
    loadMoreStores,
    retryStores,
  ]);

  // 뷰 모드별 컴포넌트 메모이제이션
  const MapView = useMemo(() => {
    return (
      <div className="map-surface h-full w-full">
        <KakaoMap
          stores={error ? [] : allStores}
          userLocation={userLocation}
          enableClustering={true}
          selectedStore={error ? null : selectedStore}
          onStoreSelect={handleStoreSelect}
          previewTitleRef={previewTitleRef}
          onLocationChange={() => {}} // 위치 변경 시 아무 작업 안함 (자동 검색 비활성화)
          onManualSearch={setCustomLocation} // 수동 검색 시 위치 업데이트 및 데이터 로드
          isVisible={true}
        />
      </div>
    );
  }, [
    error,
    allStores,
    userLocation,
    selectedStore,
    handleStoreSelect,
    setCustomLocation,
  ]);

  return (
    <ErrorBoundary fallback={<div className="p-4">오류가 발생했습니다.</div>}>
      <main className="map-page flex h-dvh flex-col overflow-hidden bg-background text-foreground">
        <Header
          onSearch={handleSearch}
          onLocationRequest={handleGetCurrentLocation}
          onCustomLocationSet={setCustomLocation}
          userLocation={userLocation}
          onFilterToggle={handleFilterToggle}
        />

        <div
          className="flex shrink-0 flex-wrap items-center border-b border-border bg-card px-2 sm:px-4"
          role="group"
          aria-label="음식 종류"
        >
          <Button
            type="button"
            variant="ghost"
            className={`h-10 flex-auto rounded-none border-b-2 px-1 text-xs sm:flex-none sm:px-3 sm:text-sm lg:px-4 ${
              activeCategories.length === 0
                ? "border-primary bg-primary/[0.08] font-semibold text-primary hover:bg-primary/10 hover:text-primary"
                : "border-transparent text-muted-foreground"
            }`}
            aria-pressed={activeCategories.length === 0}
            onClick={() => handleCategorySelect(null)}
          >
            전체
          </Button>
          {categories.map((category) => (
            <Button
              key={category}
              type="button"
              variant="ghost"
              className={`h-10 flex-auto rounded-none border-b-2 px-1 text-xs sm:flex-none sm:px-3 sm:text-sm lg:px-4 ${
                activeCategories.includes(category)
                  ? "border-primary bg-primary/[0.08] font-semibold text-primary hover:bg-primary/10 hover:text-primary"
                  : "border-transparent text-muted-foreground"
              }`}
              aria-pressed={activeCategories.includes(category)}
              onClick={() => handleCategorySelect(category)}
            >
              {category}
            </Button>
          ))}
        </div>

        {activeConditions.length > 0 && (
          <div
            className="flex shrink-0 flex-wrap items-center gap-x-3 border-b border-border bg-muted/30 px-4"
            aria-label="적용한 검색 조건"
          >
            <span className="shrink-0 text-xs text-muted-foreground">
              적용 중
            </span>
            {activeConditions.map((condition) => (
              <button
                key={condition.key}
                type="button"
                onClick={() => removeCondition(condition.key)}
                className="flex min-h-10 shrink-0 items-center gap-2 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                aria-label={`${condition.label} 해제`}
              >
                {condition.label}
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            ))}
          </div>
        )}

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <aside
            className="hidden w-[24rem] shrink-0 flex-col overflow-hidden border-r border-border bg-card lg:flex xl:w-[26rem]"
            aria-label="주변 가게 검색 결과"
          >
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4 py-3">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <p className="mb-1 w-full truncate text-xs text-muted-foreground">
                  {searchParams.get("searchLocation") || "설정한 지도 위치"}{" "}
                  주변
                </p>
                <h1 className="text-xl font-semibold tracking-tight">
                  무한리필 가게
                </h1>
                <p className="text-sm font-semibold text-primary" role="status">
                  {loading
                    ? "불러오는 중"
                    : error
                      ? "불러오기 실패"
                      : `${stores.length}개 표시`}
                </p>
              </div>
              <Button
                variant="outline"
                onClick={handleFilterToggle}
                aria-label="검색 필터 열기"
                className="h-10 shrink-0 gap-2 rounded-sm px-3"
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                필터
              </Button>
            </div>
            {(isDesktop || keepBothLists || loading || error) && ResultsContent}
          </aside>

          <div className="relative isolate flex min-w-0 flex-1 flex-col">
            {/* 기본 목록은 실제 높이만 차지하고 펼친 목록만 지도 위에 겹친다. */}
            <div
              className={`min-h-0 flex-1 ${isResultsExpanded ? "pb-[calc(4rem+env(safe-area-inset-bottom))] lg:pb-0" : ""}`}
            >
              {MapView}
            </div>

            {/* 배경과 지도 조작을 막지 않는 모바일 결과 패널 */}
            <section
              className={`z-30 flex shrink-0 flex-col overflow-hidden border-t border-border bg-card pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_16px_rgb(32_36_43/0.07)] lg:hidden ${
                isResultsExpanded
                  ? "absolute inset-x-0 bottom-0 h-[65%] max-h-[38rem]"
                  : isMapExpanded
                    ? "h-[calc(4rem+env(safe-area-inset-bottom))]"
                    : "h-[calc(13rem+env(safe-area-inset-bottom))] max-h-[55%] min-h-[calc(4rem+env(safe-area-inset-bottom))]"
              }`}
              aria-label="모바일 가게 검색 결과"
              onKeyDown={(event) => {
                if (event.key === "Escape" && isResultsExpanded) {
                  event.preventDefault();
                  event.stopPropagation();
                  setIsResultsExpanded(false);
                  resultsToggleRef.current?.focus();
                }
              }}
            >
              <div className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-1 px-3 py-2">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold" role="status">
                    {loading
                      ? "가게 불러오는 중"
                      : error
                        ? "가게 불러오기 실패"
                        : `가게 ${stores.length}개 표시`}
                  </h2>
                  {hasMore && !loading && !error && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      목록에서 더 보기
                    </p>
                  )}
                </div>
                <div
                  className="flex shrink-0 items-center gap-1"
                  role="group"
                  aria-label="지도와 목록 보기"
                >
                  <Button
                    size="sm"
                    variant={
                      isMapExpanded && !isResultsExpanded ? "default" : "ghost"
                    }
                    className="h-9 gap-2 rounded-sm px-2"
                    aria-pressed={isMapExpanded && !isResultsExpanded}
                    onClick={() => {
                      setIsResultsExpanded(false);
                      setIsMapExpanded(true);
                    }}
                  >
                    <Map className="h-4 w-4" aria-hidden="true" />
                    지도
                  </Button>
                  <Button
                    ref={resultsToggleRef}
                    size="sm"
                    variant={isResultsExpanded ? "default" : "ghost"}
                    className="h-9 gap-2 rounded-lg px-2 font-semibold aria-[expanded=false]:bg-primary/[0.08] aria-[expanded=false]:text-primary aria-[expanded=false]:hover:bg-primary/10"
                    aria-expanded={isResultsExpanded}
                    aria-controls="mobile-store-results"
                    onClick={() => {
                      setIsResultsExpanded((expanded) => !expanded);
                      setIsMapExpanded(false);
                    }}
                  >
                    <List className="h-4 w-4" aria-hidden="true" />
                    {isResultsExpanded ? "목록 줄이기" : "목록 펼치기"}
                  </Button>
                </div>
              </div>
              <div
                ref={mobileResultsRef}
                id="mobile-store-results"
                className="min-h-0 flex-1 flex-col border-t border-border"
                hidden={isMapExpanded && !isResultsExpanded}
              >
                <div className="flex h-full min-h-0 flex-col">
                  {(!isDesktop || keepBothLists || loading || error) &&
                    ResultsContent}
                </div>
              </div>
            </section>
          </div>
        </div>

        {filterUsesSheet === null ? null : filterUsesSheet ? (
          <Sheet open={isFilterOpen} onOpenChange={setIsFilterOpen}>
            <SheetContent
              side="left"
              className="flex w-full flex-col gap-0 bg-card p-0 sm:max-w-[400px] motion-reduce:animate-none motion-reduce:transition-none data-[state=open]:duration-200 data-[state=closed]:duration-200"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                filterTriggerRef.current?.focus();
              }}
            >
              <SheetHeader className="shrink-0 border-b border-border p-4 pr-12 text-left">
                <SheetTitle className="text-base">검색 필터</SheetTitle>
                <SheetDescription className="text-xs">
                  음식 종류, 거리, 평점 조건을 설정합니다.
                </SheetDescription>
              </SheetHeader>
              <div className="min-h-0 flex-1">
                <SearchFilters
                  showHeading={false}
                  userLocation={userLocation}
                  locationSource={center?.source}
                  onApplyFilters={applyPanelFilters}
                />
              </div>
            </SheetContent>
          </Sheet>
        ) : (
          <Drawer
            open={isFilterOpen}
            onOpenChange={setIsFilterOpen}
            shouldScaleBackground={false}
            autoFocus
          >
            <DrawerContent
              className="h-[90dvh] max-h-[90dvh] overflow-hidden rounded-t-sm bg-card"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                filterTriggerRef.current?.focus();
              }}
            >
              <DrawerHeader className="shrink-0 border-b border-border p-4 pr-16 text-left">
                <DrawerTitle className="text-base">검색 필터</DrawerTitle>
                <DrawerDescription className="text-xs">
                  음식 종류, 거리, 평점 조건을 설정합니다.
                </DrawerDescription>
              </DrawerHeader>
              <DrawerClose asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute right-3 top-6 h-9 w-9 rounded-sm"
                  aria-label="필터 닫기"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </Button>
              </DrawerClose>
              <div className="min-h-0 flex-1">
                <SearchFilters
                  showHeading={false}
                  userLocation={userLocation}
                  locationSource={center?.source}
                  onApplyFilters={applyPanelFilters}
                />
              </div>
            </DrawerContent>
          </Drawer>
        )}
      </main>
    </ErrorBoundary>
  );
}

export default function MapPage() {
  return (
    <Suspense
      fallback={
        <div
          className="flex min-h-dvh items-center justify-center bg-background text-sm text-muted-foreground"
          role="status"
        >
          지도 검색을 불러오는 중입니다.
        </div>
      }
    >
      <HomeContent />
    </Suspense>
  );
}
