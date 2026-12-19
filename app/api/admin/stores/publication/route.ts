import { NextRequest } from "next/server";
import { apiResponse } from "@/lib/api-response";
import { checkAdminAccessForAPI } from "@/lib/auth-utils";
import {
  adminPublicationQuerySchema,
  buildAdminStoreSearchOrFilter,
  mapPublicationRpcError,
  publicationUpdateSchema,
} from "@/lib/admin-store-management";
import { createRouteHandlerSupabaseClient } from "@/lib/supabase/server";

export async function GET(request: NextRequest) {
  try {
    const adminCheck = await checkAdminAccessForAPI(request);
    if (!adminCheck.isAdmin) {
      return apiResponse.error(
        adminCheck.error || "관리자 권한이 필요합니다.",
        adminCheck.status || 403,
      );
    }

    const { searchParams } = new URL(request.url);
    const parsedQuery = adminPublicationQuerySchema.safeParse({
      q: searchParams.get("q") ?? undefined,
      storeId: searchParams.get("store_id") ?? undefined,
    });
    if (!parsedQuery.success) {
      return apiResponse.error("올바른 검색 조건을 입력해 주세요.", 400);
    }

    const supabase = createRouteHandlerSupabaseClient(request);

    const { data: hiddenStores, error: hiddenError } = await supabase.rpc(
      "admin_hidden_stores",
    );
    if (hiddenError) {
      console.error("비공개 매장 목록 조회 오류:", hiddenError);
      const mapped = mapPublicationRpcError(hiddenError);
      return apiResponse.error(mapped.message, mapped.status);
    }

    let publishedMatches: Array<{
      id: number;
      name: string;
      address: string;
      publication_status: "published" | "hidden";
      hours_verified_at: string | null;
      menu_verified_at: string | null;
      updated_at: string;
    }> = [];

    const { q, storeId } = parsedQuery.data;
    if (storeId !== undefined || (q && q.length > 0)) {
      let storeQuery = supabase
        .from("stores")
        .select(
          "id, name, address, publication_status, hours_verified_at, menu_verified_at, updated_at",
        )
        .order("id", { ascending: true })
        .limit(20);

      if (storeId !== undefined) {
        storeQuery = storeQuery.eq("id", storeId);
      } else if (q) {
        storeQuery = storeQuery.or(buildAdminStoreSearchOrFilter(q));
      }

      const { data: stores, error: storeError } = await storeQuery;
      if (storeError) {
        console.error("공개 매장 검색 오류:", storeError);
        return apiResponse.error("공개 매장 검색에 실패했습니다.", 500);
      }
      publishedMatches = stores ?? [];
    }

    return apiResponse.success({
      hiddenStores: hiddenStores ?? [],
      publishedMatches,
    });
  } catch (error) {
    console.error("관리자 공개 상태 조회 오류:", error);
    return apiResponse.error(
      "매장 공개 상태를 불러오는데 실패했습니다.",
      500,
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const adminCheck = await checkAdminAccessForAPI(request);
    if (!adminCheck.isAdmin) {
      return apiResponse.error(
        adminCheck.error || "관리자 권한이 필요합니다.",
        adminCheck.status || 403,
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return apiResponse.error("올바른 JSON 요청을 제공해 주세요.", 400);
    }

    const parsed = publicationUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return apiResponse.error(
        parsed.error.issues[0]?.message || "입력값이 유효하지 않습니다.",
        400,
      );
    }

    const { storeId, status, reason, sources } = parsed.data;
    const supabase = createRouteHandlerSupabaseClient(request);

    const { error } = await supabase.rpc("admin_set_store_publication", {
      p_store_id: storeId,
      p_status: status,
      p_reason: reason,
      p_sources: sources,
    });

    if (error) {
      console.error("매장 공개 상태 변경 오류:", error);
      const mapped = mapPublicationRpcError(error);
      return apiResponse.error(mapped.message, mapped.status);
    }

    return apiResponse.success({
      storeId,
      status,
      reason,
      sources,
    });
  } catch (error) {
    console.error("관리자 공개 상태 변경 오류:", error);
    return apiResponse.error(
      "매장 공개 상태 변경 중 오류가 발생했습니다.",
      500,
    );
  }
}
