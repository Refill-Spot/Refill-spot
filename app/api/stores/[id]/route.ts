import { errorResponse, successResponse } from "@/lib/api-response";
import { getStoreReviewSummaries } from "@/lib/store-review-summary";
import { mapStoreFromDb } from "@/lib/stores";
import { serialIdParamSchema, storeDetailQuerySchema } from "@/lib/validations";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { ReviewFromDb, Store } from "@/types/store";
import { NextRequest } from "next/server";

interface FormattedStore extends Store {
  reviews: Array<{
    id: number;
    rating: number;
    content: string;
    createdAt: string;
    user: {
      id: string;
      username: string;
    };
  }>;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const parsedId = serialIdParamSchema.safeParse(id);
  if (!parsedId.success) {
    return errorResponse(
      {
        code: "invalid_id",
        message: "올바르지 않은 가게 ID입니다.",
      },
      400,
    );
  }
  const storeId = parsedId.data;
  const query = storeDetailQuerySchema.safeParse({
    includeReviews: request.nextUrl.searchParams.getAll("includeReviews"),
  });
  if (!query.success) {
    return errorResponse(
      {
        code: "validation_error",
        message: "요청 데이터가 유효하지 않습니다.",
        details: query.error.issues,
      },
      400,
    );
  }

  try {
    const supabase = await createServerSupabaseClient();

    // 가게 정보 조회 (비공개 가게는 RLS가 제외하여 404가 됩니다)
    const { data: store, error: storeError } = await supabase
      .from("stores")
      .select(
        `
        *,
        categories:store_categories(
          category:categories(name)
        )
      `,
      )
      .eq("id", storeId)
      .single();

    if (storeError) {
      if (storeError.code === "PGRST116") {
        return errorResponse(
          {
            code: "store_not_found",
            message: "가게를 찾을 수 없습니다.",
          },
          404,
        );
      }
      throw storeError;
    }

    // 프로필 조인이나 본문 행 제한이 통계에 영향을 주지 않도록 분리합니다.
    const [summaries, reviews] = await Promise.all([
      getStoreReviewSummaries(supabase, [storeId], request.signal),
      query.data.includeReviews
        ? supabase
            .from("reviews")
            .select(
              "id, rating, content, created_at, user_id, profiles:profiles!inner(username)",
            )
            .eq("store_id", storeId)
            .order("created_at", { ascending: false })
        : null,
    ]);
    const baseStore = {
      ...mapStoreFromDb(store),
      ...summaries.get(storeId),
    };
    if (!reviews) {
      return successResponse(baseStore);
    }
    if (reviews.error) {
      console.error("리뷰 조회 오류", reviews.error.code);
    }
    const formattedStore: FormattedStore = {
      ...baseStore,
      reviews: (reviews.error ? [] : reviews.data || []).map(
        (
          review: Pick<
            ReviewFromDb,
            "id" | "rating" | "content" | "created_at" | "user_id" | "profiles"
          >,
        ) => ({
          id: review.id,
          rating: review.rating,
          content: review.content,
          createdAt: review.created_at,
          user: {
            id: review.user_id,
            username: review.profiles?.username || "사용자", // 실제 사용자명 사용
          },
        }),
      ),
    };

    return successResponse(formattedStore);
  } catch (error: any) {
    console.error("가게 상세 정보 조회 오류:", error);
    return errorResponse(
      {
        code: "database_error",
        message: "가게 정보를 불러오는 중 오류가 발생했습니다.",
        details: error,
      },
      500,
    );
  }
}
