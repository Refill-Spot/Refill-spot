import { errorResponse } from "@/lib/api-response";
import { summarizeReviewTotals } from "@/lib/review-summary";
import { storeQuerySchema } from "@/lib/store-query";
import { getStoreReviewSummaries } from "@/lib/store-review-summary";
import { mapStoreFromDb } from "@/lib/stores";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import type { StoreFromDb } from "@/types/store";
import type { Database } from "@/types/supabase";
import { NextRequest, NextResponse } from "next/server";

interface DbStore extends StoreFromDb {
  distance_km: number;
}

type PageArgs =
  Database["public"]["Functions"]["get_store_page_with_reviews"]["Args"];

// Same budget as the separate review summaries.
const COMBINED_PAGE_TIMEOUT_MS = 4000;

async function tryCombinedPage(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  args: PageArgs,
  requestSignal: AbortSignal,
) {
  // Do not probe for a missing function on databases without this migration.
  if (process.env.STORE_PAGE_REVIEWS_RPC !== "true") {
    return null;
  }

  const signal = AbortSignal.any([
    requestSignal,
    AbortSignal.timeout(COMBINED_PAGE_TIMEOUT_MS),
  ]);
  let reason: string | undefined;
  try {
    const { data, error } = await supabase
      .rpc("get_store_page_with_reviews", args)
      .abortSignal(signal);
    if (
      !error &&
      Array.isArray(data) &&
      data.every((row) => Number.isSafeInteger(row?.store?.id))
    ) {
      return data;
    }
    reason = error?.code;
  } catch {
    reason = "요청 실패";
  }
  // Nobody is waiting for a cancelled request, so do not query again.
  if (requestSignal.aborted) {
    return "cancelled";
  }
  console.error(
    "통합 매장 조회 실패, 기존 조회 사용:",
    signal.aborted ? "시간 초과" : reason,
  );
  // A review error must not take the store page down. Reuse the same RLS client.
  return null;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const queryParameters: Record<string, string | string[]> =
    Object.create(null);
  searchParams.forEach((_value, key) => {
    const values = searchParams.getAll(key);
    queryParameters[key] = values.length === 1 ? values[0] : values;
  });
  const parsedQuery = storeQuerySchema.safeParse(queryParameters);
  if (!parsedQuery.success) {
    return errorResponse(
      {
        code: "validation_error",
        message: "요청 데이터가 유효하지 않습니다.",
        details: parsedQuery.error.issues,
      },
      400,
    );
  }

  const { lat, lng, radius, minRating, categories, query, sort, page, limit } =
    parsedQuery.data;
  if (minRating > 0 || sort === "rating") {
    return errorResponse(
      {
        code: "EXTERNAL_RATINGS_UNAVAILABLE",
        message: "외부 평점 검증 전에는 평점 필터와 정렬을 사용할 수 없습니다.",
      },
      503,
    );
  }

  try {
    const supabase = await createServerSupabaseClient();
    const hasLocation = lat !== undefined && lng !== undefined;
    // 필터와 페이지는 DB에서 처리합니다. 한 행을 더 읽어 다음 페이지 유무만 확인합니다.
    const pageArgs = {
      category_names: categories?.length ? categories : undefined,
      search_query: query || undefined,
      page_limit: limit + 1,
      page_offset: (page - 1) * limit,
    };
    const location = hasLocation
      ? { user_lat: lat, user_lng: lng, radius_km: radius }
      : undefined;

    const combinedPage = await tryCombinedPage(
      supabase,
      { ...pageArgs, ...location },
      request.signal,
    );
    if (combinedPage === "cancelled") {
      return errorResponse(
        { code: "request_cancelled", message: "요청이 취소되었습니다." },
        499,
      );
    }
    const { data: stores, error: storeError } = combinedPage
      ? { data: combinedPage.map((row) => row.store), error: null }
      : location
        ? await supabase.rpc("get_stores_within_radius", {
            ...location,
            ...pageArgs,
          })
        : await supabase.rpc("get_default_recommended_stores", pageArgs);

    if (storeError || !Array.isArray(stores)) {
      throw storeError || new Error("Store query did not return an array");
    }

    const paginatedStores = (stores as DbStore[]).slice(0, limit);
    // 통합 조회가 꺼져 있거나 실패하면 현재 페이지의 리뷰만 집계 함수로 따로 조회합니다.
    const summaries = combinedPage
      ? new Map(
          combinedPage.map((row) => [
            row.store.id,
            summarizeReviewTotals(row.review_count, row.rating_sum),
          ]),
        )
      : await getStoreReviewSummaries(
          supabase,
          paginatedStores.map((store) => store.id),
          request.signal,
        );
    const formattedStores = paginatedStores.map((store) => {
      const summary = summaries.get(store.id);
      return mapStoreFromDb(
        store,
        Number.isFinite(store.distance_km) ? String(store.distance_km) : null,
        summary?.avgRating,
        summary?.reviewCount,
      );
    });

    return NextResponse.json(
      {
        success: true,
        data: formattedStores,
        pagination: {
          page,
          limit,
          hasMore: stores.length > limit,
        },
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "private, no-store",
        },
      },
    );
  } catch (error: unknown) {
    console.error("가게 정보 조회 API 오류:", error);
    return errorResponse(
      {
        code: "database_error",
        message: "가게 정보를 불러오는 중 오류가 발생했습니다.",
      },
      500,
    );
  }
}
