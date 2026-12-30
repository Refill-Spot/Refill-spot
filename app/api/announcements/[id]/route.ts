import { NextRequest } from "next/server";
import { apiResponse } from "@/lib/api-response";
import { checkAdminAccessForAPI } from "@/lib/auth-utils";
import { createRouteHandlerSupabaseClient } from "@/lib/supabase/server";
import { announcementBodySchema, announcementIdSchema } from "@/lib/validations";
import type { Database } from "@/types/supabase";

function announcementLookupError(error: { code: string }) {
  if (error.code === "22P02") {
    return apiResponse.error("유효하지 않은 공지사항 ID입니다.", 400);
  }
  if (error.code === "PGRST116") {
    return apiResponse.error("공지사항을 찾을 수 없습니다.", 404);
  }
  console.error("공지사항 조회 오류:", error);
  return apiResponse.error("공지사항 조회 중 오류가 발생했습니다.", 500);
}

// 공지사항 상세 조회 (게시된 공지사항은 모든 사용자 가능)
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    if (!announcementIdSchema.safeParse(id).success) {
      return apiResponse.error("유효하지 않은 공지사항 ID입니다.", 400);
    }
    const supabase = createRouteHandlerSupabaseClient(request);

    const { data: announcement, error } = await supabase
      .from("announcements")
      .select(`
        id,
        title,
        content,
        is_important,
        is_published,
        created_at,
        updated_at,
        published_at,
        author_id,
        profiles:author_id (
          id,
          username
        )
      `)
      .eq("id", id)
      .single();

    if (error) {
      return announcementLookupError(error);
    }

    // 게시되지 않은 공지사항은 관리자만 조회 가능
    if (!announcement.is_published) {
      const adminCheck = await checkAdminAccessForAPI(request);
      if (!adminCheck.isAdmin) {
        return apiResponse.error("게시되지 않은 공지사항입니다.", 403);
      }
    }

    return apiResponse.success(announcement);
  } catch (error) {
    console.error("공지사항 조회 API 오류:", error);
    return apiResponse.error("공지사항 조회 중 오류가 발생했습니다.", 500);
  }
}

// 공지사항 수정 (관리자 전용)
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    
    // 관리자 권한 확인
    const adminCheck = await checkAdminAccessForAPI(request);
    if (!adminCheck.isAdmin) {
      return apiResponse.error("관리자 권한이 필요합니다.", 403);
    }

    if (!announcementIdSchema.safeParse(id).success) {
      return apiResponse.error("유효하지 않은 공지사항 ID입니다.", 400);
    }
    const parsed = announcementBodySchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) {
      return apiResponse.error("공지사항 입력값을 확인해주세요.", 400);
    }

    const supabase = createRouteHandlerSupabaseClient(request);
    // 기존 공지사항 조회
    const { data: existingAnnouncement, error: fetchError } = await supabase
      .from("announcements")
      .select("is_published")
      .eq("id", id)
      .single();

    if (fetchError) {
      return announcementLookupError(fetchError);
    }

    // 같은 상태를 다시 보내도 다른 관리자가 변경한 게시 여부와 게시일은 덮어쓰지 않습니다.
    const { is_published: published, ...fields } = parsed.data;
    const wasPublished = existingAnnouncement.is_published;
    const publicationChanged =
      published !== undefined && published !== wasPublished;
    const updateData: Database["public"]["Tables"]["announcements"]["Update"] =
      fields;
    if (publicationChanged) {
      updateData.is_published = published;
      updateData.published_at = published ? new Date().toISOString() : null;
    }

    // 게시 전환은 조회 당시 상태가 일치할 때만 두 필드를 함께 저장합니다.
    const update = supabase
      .from("announcements")
      .update(updateData)
      .eq("id", id);
    const guardedUpdate = publicationChanged
      ? update.eq("is_published", wasPublished)
      : update;

    const { data: announcement, error } = await guardedUpdate
      .select(`
        id,
        title,
        content,
        is_important,
        is_published,
        created_at,
        updated_at,
        published_at,
        author_id,
        profiles:author_id (
          id,
          username
        )
      `)
      .maybeSingle();

    if (error) {
      console.error("공지사항 수정 오류:", error);
      return apiResponse.error("공지사항 수정 중 오류가 발생했습니다.", 500);
    }

    if (!announcement) {
      if (publicationChanged) {
        return apiResponse.error(
          "공지사항이 변경되었거나 삭제되었습니다. 새로고침 후 다시 시도해주세요.",
          409,
        );
      }
      return apiResponse.error("공지사항을 찾을 수 없습니다.", 404);
    }

    return apiResponse.success(announcement);
  } catch (error) {
    console.error("공지사항 수정 API 오류:", error);
    return apiResponse.error("공지사항 수정 중 오류가 발생했습니다.", 500);
  }
}

// 공지사항 삭제 (관리자 전용)
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    
    // 관리자 권한 확인
    const adminCheck = await checkAdminAccessForAPI(request);
    if (!adminCheck.isAdmin) {
      return apiResponse.error("관리자 권한이 필요합니다.", 403);
    }

    if (!announcementIdSchema.safeParse(id).success) {
      return apiResponse.error("유효하지 않은 공지사항 ID입니다.", 400);
    }
    const supabase = createRouteHandlerSupabaseClient(request);

    const { data: deleted, error } = await supabase
      .from("announcements")
      .delete()
      .eq("id", id)
      .select("id")
      .maybeSingle();

    if (error?.code === "22P02") {
      return apiResponse.error("유효하지 않은 공지사항 ID입니다.", 400);
    }
    if (error) {
      console.error("공지사항 삭제 오류:", error);
      return apiResponse.error("공지사항 삭제 중 오류가 발생했습니다.", 500);
    }

    if (!deleted) {
      return apiResponse.error("공지사항을 찾을 수 없습니다.", 404);
    }
    return apiResponse.success({ message: "공지사항이 삭제되었습니다." });
  } catch (error) {
    console.error("공지사항 삭제 API 오류:", error);
    return apiResponse.error("공지사항 삭제 중 오류가 발생했습니다.", 500);
  }
}
