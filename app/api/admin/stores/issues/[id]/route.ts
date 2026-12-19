import { NextRequest } from "next/server";
import { apiResponse } from "@/lib/api-response";
import { checkAdminAccessForAPI } from "@/lib/auth-utils";
import {
  buildIssueUpdatePayload,
  issueUpdateSchema,
  parsePositiveIdParam,
} from "@/lib/admin-store-management";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/server";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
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
        "서버 관리자 키가 설정되지 않아 확인 필요 항목을 수정할 수 없습니다.",
        503,
      );
    }

    const { id } = await context.params;
    const issueId = parsePositiveIdParam(id);
    if (issueId === null) {
      return apiResponse.error("올바른 항목 ID가 아닙니다.", 400);
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return apiResponse.error("올바른 JSON 요청을 제공해 주세요.", 400);
    }

    const parsed = issueUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return apiResponse.error(
        parsed.error.issues[0]?.message || "입력값이 유효하지 않습니다.",
        400,
      );
    }

    const payload = buildIssueUpdatePayload(parsed.data);

    const { data: updated, error } = await serviceClient
      .from("store_data_issues")
      .update(payload)
      .eq("id", issueId)
      .select("*")
      .maybeSingle();

    if (error) {
      console.error("확인 필요 항목 수정 오류:", error);
      return apiResponse.error("확인 필요 항목 수정에 실패했습니다.", 500);
    }
    if (!updated) {
      return apiResponse.error("해당 확인 필요 항목을 찾을 수 없습니다.", 404);
    }

    return apiResponse.success(updated);
  } catch (error) {
    console.error("확인 필요 항목 수정 오류:", error);
    return apiResponse.error("확인 필요 항목 수정 중 오류가 발생했습니다.", 500);
  }
}
