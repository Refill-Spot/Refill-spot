import { parseFavoriteQuery, readFavoritePage } from "@/lib/favorite-query";
import { storeVisibility } from "@/lib/store-visibility";
import { createRouteHandlerSupabaseClient } from "@/lib/supabase/server";
import { storeIdQuerySchema, favoriteSchema } from "@/lib/validations";
import { NextRequest, NextResponse } from "next/server";

function favoriteResponse(body: unknown, { status = 200 } = {}) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

// The optional client precondition can reject a stale tab after a session
// switch. Only getUser() determines whose rows may be read or changed.
function ownerChanged(request: NextRequest, userId: string) {
  const expected = request.headers.get("X-Favorites-Owner");
  return expected !== null && expected !== userId;
}

export async function GET(request: NextRequest) {
  try {
    const supabase = createRouteHandlerSupabaseClient(request);

    // 사용자 인증 확인
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return favoriteResponse({ error: "인증이 필요합니다." }, { status: 401 });
    }
    if (ownerChanged(request, user.id)) {
      return favoriteResponse(
        { error: "사용자가 변경되었습니다." },
        { status: 403 },
      );
    }

    const { searchParams } = new URL(request.url);
    if (searchParams.has("view")) {
      const query = parseFavoriteQuery(searchParams);
      if (!query) {
        return favoriteResponse(
          { error: "올바른 조회 조건이 필요합니다." },
          { status: 400 },
        );
      }
      const page = await readFavoritePage(
        supabase,
        user.id,
        query,
        request.signal,
      );
      return favoriteResponse({ success: true, ...page });
    }

    // 사용자의 즐겨찾기 목록 조회
    const { data: favorites, error } = await supabase
      .from("favorites")
      .select(
        `
        id,
        store_id,
        created_at,
        stores (
          id,
          name,
          address,
          naver_rating,
          kakao_rating,
          image_urls,
          position_lat,
          position_lng
        )
      `,
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });

    if (error) {
      console.error("즐겨찾기 DB 조회 오류:", error);
      return favoriteResponse(
        { error: "즐겨찾기 목록을 불러오는데 실패했습니다." },
        { status: 500 },
      );
    }

    // 비공개 가게는 RLS로 stores가 비어 오며, 즐겨찾기 행은 그대로 보존합니다.
    return favoriteResponse({
      success: true,
      data: favorites?.filter((favorite) => favorite.stores !== null) ?? [],
    });
  } catch (error) {
    console.error("즐겨찾기 조회 오류:", error);
    return favoriteResponse(
      { error: "서버 오류가 발생했습니다." },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const supabase = createRouteHandlerSupabaseClient(request);

    // 사용자 인증 확인
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return favoriteResponse({ error: "인증이 필요합니다." }, { status: 401 });
    }
    if (ownerChanged(request, user.id)) {
      return favoriteResponse(
        { error: "사용자가 변경되었습니다." },
        { status: 403 },
      );
    }

    const validation = favoriteSchema
      .pick({ store_id: true })
      .safeParse(await request.json().catch(() => null));
    if (!validation.success) {
      return favoriteResponse(
        { error: "올바른 가게 ID가 필요합니다." },
        { status: 400 },
      );
    }
    const { store_id } = validation.data;

    const visibility = await storeVisibility(supabase, store_id);
    if (visibility !== "visible") {
      return favoriteResponse(
        {
          error:
            visibility === "error"
              ? "가게 정보를 가져오지 못했습니다."
              : "가게 정보를 찾을 수 없습니다.",
        },
        { status: visibility === "error" ? 500 : 404 },
      );
    }

    // 이미 즐겨찾기에 있는지 확인
    const { data: existing, error: existingError } = await supabase
      .from("favorites")
      .select("id")
      .eq("user_id", user.id)
      .eq("store_id", store_id)
      .maybeSingle();

    if (existingError) {
      return favoriteResponse(
        { error: "즐겨찾기 상태를 확인하지 못했습니다." },
        { status: 500 },
      );
    }

    if (existing) {
      return favoriteResponse(
        { error: "이미 즐겨찾기에 추가된 가게입니다." },
        { status: 409 },
      );
    }

    // 즐겨찾기 추가
    const { data, error } = await supabase
      .from("favorites")
      .insert([
        {
          user_id: user.id,
          store_id: store_id,
        },
      ])
      .select()
      .single();

    if (error) {
      return favoriteResponse(
        {
          error:
            error.code === "23505"
              ? "이미 즐겨찾기에 추가된 가게입니다."
              : "즐겨찾기 추가에 실패했습니다.",
        },
        { status: error.code === "23505" ? 409 : 500 },
      );
    }

    return favoriteResponse({
      success: true,
      data: data,
    });
  } catch (error) {
    console.error("즐겨찾기 추가 오류:", error);
    return favoriteResponse(
      { error: "서버 오류가 발생했습니다." },
      { status: 500 },
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const supabase = createRouteHandlerSupabaseClient(request);

    // 사용자 인증 확인
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return favoriteResponse({ error: "인증이 필요합니다." }, { status: 401 });
    }
    if (ownerChanged(request, user.id)) {
      return favoriteResponse(
        { error: "사용자가 변경되었습니다." },
        { status: 403 },
      );
    }

    const { searchParams } = new URL(request.url);
    const validation = storeIdQuerySchema.safeParse(
      searchParams.get("store_id"),
    );
    if (!validation.success) {
      return favoriteResponse(
        { error: "올바른 가게 ID가 필요합니다." },
        { status: 400 },
      );
    }

    // 즐겨찾기 제거
    const { error } = await supabase
      .from("favorites")
      .delete()
      .eq("user_id", user.id)
      .eq("store_id", validation.data);

    if (error) {
      return favoriteResponse(
        { error: "즐겨찾기 제거에 실패했습니다." },
        { status: 500 },
      );
    }

    return favoriteResponse({
      success: true,
      message: "즐겨찾기에서 제거되었습니다.",
    });
  } catch (error) {
    console.error("즐겨찾기 제거 오류:", error);
    return favoriteResponse(
      { error: "서버 오류가 발생했습니다." },
      { status: 500 },
    );
  }
}
