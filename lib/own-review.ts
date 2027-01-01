import {
  readReviewVersion,
  REVIEW_ACCOUNT_HEADER,
  REVIEW_ACCOUNT_MISMATCH,
} from "./review-contract";
import type { FormattedReview } from "../types/store";

export type OwnReview = FormattedReview & { updatedAt: string };
export type ReviewDraft = Pick<
  FormattedReview,
  | "rating"
  | "content"
  | "imageUrls"
  | "keywords"
  | "menus"
  | "atmosphere"
  | "detailedRatings"
>;

export function versionOf(review: FormattedReview) {
  const version = readReviewVersion({
    reviewId: review.id,
    updatedAt: review.updatedAt,
  });
  if (!version) {
    throw new Error("리뷰 원본 버전을 확인할 수 없습니다. 다시 열어 주세요.");
  }
  return version;
}

function strings(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

// Never interpret an incomplete response as permission to create a review.
export async function readOwnReview(
  storeId: number,
  owner: string,
  signal: AbortSignal,
): Promise<OwnReview | null> {
  const response = await fetch(`/api/stores/${storeId}/reviews/me`, {
    cache: "no-store",
    signal,
    headers: { [REVIEW_ACCOUNT_HEADER]: owner },
  });
  signal.throwIfAborted();
  if (!response.ok) {
    if (response.status === 401) {
      throw new Error("로그인 상태를 다시 확인해 주세요.");
    }
    if (response.status === 409) {
      throw new Error(REVIEW_ACCOUNT_MISMATCH.error);
    }
    if (response.status === 404) {
      throw new Error("현재 볼 수 없는 매장입니다.");
    }
    throw new Error("내 리뷰를 조회하지 못했습니다. 다시 시도해 주세요.");
  }
  const data = await response.json();
  signal.throwIfAborted();
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    "error" in data
  ) {
    throw new Error("내 리뷰 응답을 확인할 수 없습니다.");
  }
  if (data.review === null) {
    return null;
  }
  const row = data?.review;
  if (
    row?.userId !== owner ||
    row.user?.id !== owner ||
    !Number.isFinite(row.rating) ||
    row.rating < 1 ||
    row.rating > 5 ||
    typeof row.content !== "string" ||
    typeof row.createdAt !== "string" ||
    !strings(row.imageUrls) ||
    !strings(row.keywords) ||
    !strings(row.atmosphere) ||
    !strings(row.menus) ||
    !row.detailedRatings ||
    typeof row.detailedRatings !== "object" ||
    Array.isArray(row.detailedRatings) ||
    !Object.values(row.detailedRatings).every(
      (value) => typeof value === "number" && Number.isFinite(value),
    )
  ) {
    throw new Error("내 리뷰 정보를 확인할 수 없습니다. 다시 시도해 주세요.");
  }
  versionOf(row);
  return row;
}

// Keep the exact timestamp (including PostgreSQL microseconds). Never spread
// the response into a request: id and reviewId are distinct API fields.
export function reviewRequest(
  owner: string,
  original: OwnReview | null,
  draft: ReviewDraft | null,
  signal: AbortSignal,
): RequestInit {
  const headers = {
    "Content-Type": "application/json",
    [REVIEW_ACCOUNT_HEADER]: owner,
  };
  if (draft === null) {
    if (!original) {
      throw new Error("삭제할 리뷰의 원본이 없습니다.");
    }
    return {
      method: "DELETE",
      signal,
      headers: { ...headers, "X-Review-Require-Version": "1" },
      body: JSON.stringify(versionOf(original)),
    };
  }
  const operation =
    original === null
      ? { intent: "create" }
      : { intent: "update", ...versionOf(original) };
  return {
    method: "POST",
    signal,
    headers,
    body: JSON.stringify({ ...draft, ...operation }),
  };
}
