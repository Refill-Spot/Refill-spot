import { reviewReportSchema, serialIdParamSchema } from "@/lib/validations";
import { createRouteHandlerSupabaseClient } from "@/lib/supabase/server";
import { NextRequest, NextResponse } from "next/server";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const parsedId = serialIdParamSchema.safeParse(id);
  if (!parsedId.success) {
    return NextResponse.json(
      { error: "올바르지 않은 리뷰 ID입니다." },
      { status: 400 },
    );
  }
  const reviewId = parsedId.data;

  try {
    const supabase = createRouteHandlerSupabaseClient(request);

    // 현재 로그인한 사용자 확인
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: "로그인이 필요합니다." },
        { status: 401 },
      );
    }

    const userId = user.id;
    const parsed = reviewReportSchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.path[0] === "description"
              ? "상세 설명은 500자 이내의 문자열로 입력해주세요."
              : "올바른 신고 사유를 선택해주세요.",
        },
        { status: 400 },
      );
    }
    const { reason, description } = parsed.data;

    // 리뷰 존재 확인
    const { data: review, error: reviewError } = await supabase
      .from("reviews")
      .select("id")
      .eq("id", reviewId)
      .single();

    if (reviewError && reviewError.code !== "PGRST116") {
      throw reviewError;
    }
    if (reviewError || !review) {
      return NextResponse.json(
        { error: "리뷰를 찾을 수 없습니다." },
        { status: 404 },
      );
    }

    // 이미 신고했는지 확인
    const { data: existingReport, error: checkError } = await supabase
      .from("review_reports")
      .select("id")
      .eq("user_id", userId)
      .eq("review_id", reviewId)
      .maybeSingle();

    if (checkError) {
      throw checkError;
    }

    if (existingReport) {
      return NextResponse.json(
        { error: "이미 신고한 리뷰입니다." },
        { status: 409 },
      );
    }

    // 신고 추가
    const { error: insertError } = await supabase
      .from("review_reports")
      .insert({
        user_id: userId,
        review_id: reviewId,
        reason,
        description: description || null,
        status: "pending", // 기본 상태는 pending
      });

    if (insertError) {
      throw insertError;
    }

    return NextResponse.json({
      message: "신고가 접수되었습니다. 검토 후 조치하겠습니다.",
    });
  } catch (error) {
    console.error("리뷰 신고 오류:", error);
    return NextResponse.json(
      { error: "신고 처리 중 오류가 발생했습니다." },
      { status: 500 },
    );
  }
}
