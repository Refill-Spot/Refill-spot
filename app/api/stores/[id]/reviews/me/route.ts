import { NextRequest, NextResponse } from "next/server";
import {
  isOtherReviewAccount,
  parseReviewStoreId,
  readReviewVersion,
  REVIEW_ACCOUNT_MISMATCH,
} from "@/lib/review-contract";
import { storeVisibility } from "@/lib/store-visibility";
import { createRouteHandlerSupabaseClient } from "@/lib/supabase/server";

function respond(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const storeId = parseReviewStoreId((await params).id);
  if (storeId === null) {
    return respond({ error: "올바르지 않은 가게 ID입니다." }, 400);
  }

  try {
    const supabase = createRouteHandlerSupabaseClient(request);
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return respond({ error: "로그인이 필요합니다." }, 401);
    }
    if (isOtherReviewAccount(request.headers, user.id)) {
      return respond(REVIEW_ACCOUNT_MISMATCH, 409);
    }

    const visibility = await storeVisibility(supabase, storeId);
    if (visibility === "error") {
      return respond({ error: "가게 정보를 가져오지 못했습니다." }, 500);
    }
    if (visibility === "missing") {
      return respond({ error: "해당 가게를 찾을 수 없습니다." }, 404);
    }

    // This is an editor snapshot. A missing profile or a truncated public
    // list must not hide an existing review or clear its attachments.
    const { data, error } = await supabase
      .from("reviews")
      .select(
        "id, user_id, created_at, updated_at, rating, content, image_urls, keywords, atmosphere, detailed_ratings, menus",
      )
      .eq("store_id", storeId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (error) {
      throw error;
    }
    if (data === null) {
      return respond({ review: null });
    }
    if (
      data.user_id !== user.id ||
      !readReviewVersion({ reviewId: data.id, updatedAt: data.updated_at })
    ) {
      throw new Error("Invalid review snapshot");
    }

    return respond({
      review: {
        id: data.id,
        userId: user.id,
        user: { id: user.id, username: "사용자", avatar_url: null },
        createdAt: data.created_at,
        updatedAt: data.updated_at,
        rating: data.rating,
        content: data.content,
        imageUrls: data.image_urls ?? [],
        keywords: data.keywords ?? [],
        atmosphere: data.atmosphere ?? [],
        detailedRatings: data.detailed_ratings ?? {},
        menus: data.menus ?? [],
      },
    });
  } catch {
    return respond({ error: "내 리뷰 조회 중 오류가 발생했습니다." }, 500);
  }
}
