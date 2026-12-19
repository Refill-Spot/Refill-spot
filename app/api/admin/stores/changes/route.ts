import { NextRequest } from "next/server";
import { apiResponse } from "@/lib/api-response";
import { checkAdminAccessForAPI } from "@/lib/auth-utils";
import {
  adminChangesQuerySchema,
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
        "서버 관리자 키가 설정되지 않아 변경 이력을 조회할 수 없습니다.",
        503,
      );
    }

    const { searchParams } = new URL(request.url);
    const parsedQuery = adminChangesQuerySchema.safeParse({
      storeId: searchParams.get("store_id") ?? undefined,
      field: searchParams.get("field") ?? undefined,
      batch: searchParams.get("batch") ?? undefined,
      page: searchParams.get("page") ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
    });
    if (!parsedQuery.success) {
      return apiResponse.error("올바른 조회 조건을 입력해 주세요.", 400);
    }

    const { storeId, field, batch, page, limit } = parsedQuery.data;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    let query = serviceClient
      .from("store_changes")
      .select("*", { count: "exact" })
      .order("changed_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);

    if (storeId !== undefined) {
      query = query.eq("store_id", storeId);
    }
    if (field) {
      query = query.eq("field", field);
    }
    if (batch) {
      query = query.eq("batch", batch);
    }

    const { data: changes, count, error } = await query;
    if (error) {
      console.error("매장 변경 이력 조회 오류:", error);
      return apiResponse.error("매장 변경 이력을 불러오는데 실패했습니다.", 500);
    }

    const rows = changes ?? [];
    const storeIds = [...new Set(rows.map((row) => row.store_id))];
    const storeMap = new Map<number, AdminStoreSummary>();
    if (storeIds.length > 0) {
      const { data: stores, error: storeError } = await serviceClient
        .from("stores")
        .select("id, name, address, publication_status")
        .in("id", storeIds);
      if (storeError) {
        console.error("변경 이력 연관 매장 조회 오류:", storeError);
      } else {
        for (const store of stores ?? []) {
          storeMap.set(store.id, store);
        }
      }
    }

    const total = count ?? 0;
    return apiResponse.success({
      changes: rows.map((row) => ({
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
    console.error("매장 변경 이력 조회 오류:", error);
    return apiResponse.error("매장 변경 이력을 불러오는데 실패했습니다.", 500);
  }
}
