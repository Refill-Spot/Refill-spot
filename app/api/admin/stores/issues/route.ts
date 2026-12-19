import { NextRequest } from "next/server";
import { apiResponse } from "@/lib/api-response";
import { checkAdminAccessForAPI } from "@/lib/auth-utils";
import {
  adminIssuesQuerySchema,
  issueCreateSchema,
  type AdminStoreSummary,
} from "@/lib/admin-store-management";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/server";

export async function GET(request: NextRequest) {
  try {
    const adminCheck = await checkAdminAccessForAPI(request);
    if (!adminCheck.isAdmin) {
      return apiResponse.error(
        adminCheck.error || "관리자 권한이 필요합니다.",
        adminCheck.status || 403,
      );
    }

    const serviceClient = createServiceRoleSupabaseClient();
    if (!serviceClient) {
      return apiResponse.error(
        "서버 관리자 키가 설정되지 않아 확인 필요 항목을 조회할 수 없습니다.",
        503,
      );
    }

    const { searchParams } = new URL(request.url);
    const parsedQuery = adminIssuesQuerySchema.safeParse({
      status: searchParams.get("status") ?? undefined,
      field: searchParams.get("field") ?? undefined,
      storeId: searchParams.get("store_id") ?? undefined,
      page: searchParams.get("page") ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
    });
    if (!parsedQuery.success) {
      return apiResponse.error("올바른 조회 조건을 입력해 주세요.", 400);
    }

    const { status, field, storeId, page, limit } = parsedQuery.data;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    let query = serviceClient
      .from("store_data_issues")
      .select("*", { count: "exact" })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);

    if (status !== "all") {
      query = query.eq("status", status);
    }
    if (field) {
      query = query.eq("field", field);
    }
    if (storeId !== undefined) {
      query = query.eq("store_id", storeId);
    }

    const { data: issues, count, error } = await query;
    if (error) {
      console.error("확인 필요 항목 조회 오류:", error);
      return apiResponse.error(
        "확인 필요 항목을 불러오는데 실패했습니다.",
        500,
      );
    }

    const rows = issues ?? [];
    const storeIds = [...new Set(rows.map((row) => row.store_id))];
    const storeMap = new Map<number, AdminStoreSummary>();
    if (storeIds.length > 0) {
      const { data: stores, error: storeError } = await serviceClient
        .from("stores")
        .select("id, name, address, publication_status")
        .in("id", storeIds);
      if (storeError) {
        console.error("이슈 연관 매장 조회 오류:", storeError);
      } else {
        for (const store of stores ?? []) {
          storeMap.set(store.id, store);
        }
      }
    }

    const total = count ?? 0;
    return apiResponse.success({
      issues: rows.map((row) => ({
        ...row,
        store: storeMap.get(row.store_id) ?? null,
      })),
      pagination: {
        page,
        limit,
        total,
        hasMore: from + rows.length < total,
      },
    });
  } catch (error) {
    console.error("확인 필요 항목 조회 오류:", error);
    return apiResponse.error(
      "확인 필요 항목을 불러오는데 실패했습니다.",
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

    const serviceClient = createServiceRoleSupabaseClient();
    if (!serviceClient) {
      return apiResponse.error(
        "서버 관리자 키가 설정되지 않아 확인 필요 항목을 등록할 수 없습니다.",
        503,
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return apiResponse.error("올바른 JSON 요청을 제공해 주세요.", 400);
    }

    const parsed = issueCreateSchema.safeParse(body);
    if (!parsed.success) {
      return apiResponse.error(
        parsed.error.issues[0]?.message || "입력값이 유효하지 않습니다.",
        400,
      );
    }

    const { storeId, field, detail, sources } = parsed.data;

    const { data: store, error: storeError } = await serviceClient
      .from("stores")
      .select("id, name, address, publication_status")
      .eq("id", storeId)
      .maybeSingle();

    if (storeError) {
      console.error("이슈 등록 대상 매장 조회 오류:", storeError);
      return apiResponse.error("매장 정보를 확인하지 못했습니다.", 500);
    }
    if (!store) {
      return apiResponse.error("해당 매장을 찾을 수 없습니다.", 404);
    }

    const { data: inserted, error: insertError } = await serviceClient
      .from("store_data_issues")
      .insert({
        store_id: storeId,
        field,
        detail,
        sources,
        status: "open",
      })
      .select("*")
      .single();

    if (insertError || !inserted) {
      console.error("확인 필요 항목 등록 오류:", insertError);
      return apiResponse.error("확인 필요 항목 등록에 실패했습니다.", 500);
    }

    return apiResponse.success(
      {
        ...inserted,
        store,
      },
      201,
    );
  } catch (error) {
    console.error("확인 필요 항목 등록 오류:", error);
    return apiResponse.error("확인 필요 항목 등록 중 오류가 발생했습니다.", 500);
  }
}
