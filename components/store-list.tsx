"use client";

import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useFavorites } from "@/hooks/use-favorites";
import { usePWADetection } from "@/hooks/use-pwa-detection";
import { shouldBeUnoptimized } from "@/lib/image-utils";
import {
  formatStoreDistance,
  getRepresentativeMenu,
} from "@/lib/store-presentation";
import { Store } from "@/types/store";
import { Heart, Star } from "lucide-react";
import Image from "next/image";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

interface StoreListProps {
  stores: Store[];
  selectedStore: Store | null;
  onStoreSelect: (store: Store) => void;
}

// Native lazy loading can fetch photos well beyond a clipped results panel.
// Keep the slot in layout and attach the original image on first visibility.
const StorePhoto = memo(function StorePhoto({
  src,
  alt,
  first,
  onError,
}: {
  src: string;
  alt: string;
  first: boolean;
  onError: (src: string) => void;
}) {
  const slot = useRef<HTMLSpanElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [visible, setVisible] = useState(false);
  // Next Image reassigns src when its error callback changes.
  const handleError = useCallback(() => onError(src), [onError, src]);

  useEffect(() => {
    const target = slot.current;
    if (!target) {
      return;
    }
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        setVisible(true);
      }
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  // Next Image reassigns src on mount when onError is set. Start the first
  // visible photo after that assignment to avoid restarting a cached request.
  useLayoutEffect(() => {
    if (
      visible &&
      image.current &&
      typeof IntersectionObserver !== "undefined"
    ) {
      image.current.loading = first ? "eager" : "lazy";
    }
  }, [first, visible]);

  if (!visible) {
    return (
      <span
        ref={slot}
        className="absolute inset-0"
        role="img"
        aria-label={alt}
      />
    );
  }

  return (
    <Image
      ref={image}
      src={src}
      alt={alt}
      fill
      sizes="80px"
      className="object-cover"
      loading="lazy"
      unoptimized={shouldBeUnoptimized(80, 68, src)}
      onError={handleError}
    />
  );
});

function StoreList({
  stores = [],
  selectedStore,
  onStoreSelect,
}: StoreListProps) {
  const listRef = useRef<HTMLElement>(null);
  const [failedImages, setFailedImages] = useState<Set<string>>(new Set());
  const handleImageError = useCallback((src: string) => {
    setFailedImages((previous) => new Set(previous).add(src));
  }, []);
  const { user } = useAuth();
  const { isFavorite, toggleFavorite } = useFavorites();
  const { isPWA, navigateConditionally } = usePWADetection();

  useEffect(() => {
    const selected = listRef.current?.querySelector<HTMLElement>(
      '[data-selected="true"]',
    );
    if (selected && selected.getClientRects().length > 0) {
      selected.scrollIntoView({ block: "nearest" });
    }
  }, [selectedStore?.id]);

  const handleFavoriteClick = async (e: React.MouseEvent, storeId: number) => {
    e.stopPropagation();
    await toggleFavorite(storeId);
  };

  return (
    <section ref={listRef} className="bg-card" aria-label="가게 목록">
      <div>
        {stores.length > 0 ? (
          stores.map((store, index) => {
            const imageUrl = store.imageUrls?.find((url) => url.trim())?.trim();
            const menu = getRepresentativeMenu(store);
            const distanceLabel = formatStoreDistance(store.distance);
            const rating =
              typeof store.avgRating === "number" &&
              Number.isFinite(store.avgRating) &&
              store.avgRating > 0
                ? store.avgRating
                : null;
            const saved = isFavorite(store.id);

            return (
              <article
                key={store.id}
                data-selected={selectedStore?.id === store.id}
                className={`relative grid grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_min-content] gap-x-3 border-b border-l-2 border-border px-4 py-4 transition-colors lg:py-3 hover:bg-muted/40 ${
                  selectedStore?.id === store.id
                    ? "border-l-primary bg-muted/60"
                    : "border-l-transparent"
                }`}
              >
                {imageUrl && !failedImages.has(imageUrl) && (
                  <figure
                    className={`relative col-start-2 row-start-1 h-[68px] w-20 self-start overflow-hidden rounded-xl bg-muted ${user ? "mt-9" : ""}`}
                  >
                    <StorePhoto
                      key={imageUrl}
                      src={imageUrl}
                      first={index === 0}
                      alt={`${store.name} 대표 사진`}
                      onError={handleImageError}
                    />
                  </figure>
                )}

                <div className="col-start-1 row-span-2 row-start-1 min-w-0 self-center">
                  <h3 className="break-words text-base font-bold leading-6 tracking-tight text-foreground">
                    <button
                      type="button"
                      data-store-select-id={store.id}
                      className="text-left text-base after:absolute after:inset-0 after:z-10 focus:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                      onClick={() => onStoreSelect(store)}
                      aria-pressed={selectedStore?.id === store.id}
                      aria-label={`${store.name} 지도에서 선택`}
                    >
                      {store.name}
                    </button>
                  </h3>

                  {menu ? (
                    <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                      <span className="break-words text-sm text-foreground">
                        {menu.name}
                        {menu.type && (
                          <span className="ml-1 text-muted-foreground">
                            ({menu.type})
                          </span>
                        )}
                      </span>
                      <span className="break-words text-base font-semibold tabular-nums text-primary">
                        {menu.price.trim()}
                      </span>
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {store.refillItems?.length
                        ? "이용요금 상세 확인"
                        : "메뉴·가격 정보 미등록"}
                    </p>
                  )}

                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <span className="inline-flex items-center gap-1 text-foreground">
                      <Star
                        className={`h-3.5 w-3.5 ${rating !== null ? "fill-current text-primary" : "text-muted-foreground"}`}
                        aria-hidden="true"
                      />
                      <span className="font-medium">
                        {rating?.toFixed(1) || "평점 없음"}
                      </span>
                      <span className="text-muted-foreground">
                        {typeof store.reviewCount === "number"
                          ? `리뷰 ${store.reviewCount}개`
                          : "리뷰 정보 없음"}
                      </span>
                    </span>
                    {distanceLabel && (
                      <span className="border-l pl-3 text-muted-foreground">
                        {distanceLabel}
                      </span>
                    )}
                  </div>

                  <address className="mt-1 text-sm not-italic text-muted-foreground">
                    <span className="break-words">{store.address}</span>
                  </address>
                  {!menu && store.categories.length > 0 && (
                    <p
                      className="text-xs text-muted-foreground"
                      aria-label="카테고리"
                    >
                      {store.categories.slice(0, 2).join(" · ")}
                      {store.categories.length > 2 &&
                        ` +${store.categories.length - 2}`}
                    </p>
                  )}
                </div>
                <a
                  href={`/store/${store.id}`}
                  target={isPWA ? undefined : "_blank"}
                  rel={isPWA ? undefined : "noopener noreferrer"}
                  className="relative z-20 col-start-2 row-start-2 inline-flex min-h-8 min-w-16 items-center justify-center rounded-md text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-primary hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                  aria-label={`${store.name} 전체 상세${isPWA ? "" : " (새 탭)"}`}
                  onClick={(event) => {
                    if (
                      isPWA &&
                      !event.metaKey &&
                      !event.ctrlKey &&
                      !event.shiftKey &&
                      !event.altKey
                    ) {
                      event.preventDefault();
                      navigateConditionally(`/store/${store.id}`);
                    }
                  }}
                >
                  전체 상세{isPWA ? "" : " ↗"}
                </a>

                {user && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={(event) => handleFavoriteClick(event, store.id)}
                    className="absolute right-2 top-2 z-20 h-9 w-9 rounded-sm text-muted-foreground hover:text-primary"
                    aria-label={`${store.name} 즐겨찾기 ${saved ? "해제" : "추가"}`}
                    aria-pressed={saved}
                  >
                    <Heart
                      className={`h-4 w-4 ${saved ? "fill-primary text-primary" : ""}`}
                      aria-hidden="true"
                    />
                  </Button>
                )}
              </article>
            );
          })
        ) : (
          <div
            className="px-4 py-6 text-center"
            role="status"
            aria-live="polite"
          >
            <p className="text-sm font-medium text-foreground">
              검색 결과가 없습니다
            </p>
            <p className="mt-2 text-xs text-muted-foreground">
              다른 검색어나 필터 조건을 시도해보세요
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

export default memo(StoreList);
