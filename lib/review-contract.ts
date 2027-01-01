export function parseReviewStoreId(id: string): number | null {
  const value = Number(id);
  return /^[1-9]\d*$/.test(id) && value <= 2_147_483_647 ? value : null;
}

export const REVIEW_ACCOUNT_HEADER = "X-Review-Account";
export const REVIEW_ACCOUNT_MISMATCH = {
  code: "review_account_mismatch",
  error:
    "로그인한 계정이 바뀌어 요청을 처리하지 않았습니다. 작성 중인 내용이 있으면 먼저 복사해 두세요.",
};

// The session cookie can change in another tab while an editor stays open.
// Only a client from before this header may omit it; an empty or repeated
// value never matches, so it cannot fall back to the unchecked behavior.
export function isOtherReviewAccount(headers: Headers, userId: string) {
  const account = headers.get(REVIEW_ACCOUNT_HEADER);
  return account !== null && account !== userId;
}

type ReviewVersion = { reviewId: number; updatedAt: string };
type ReviewWrite =
  | { intent: "legacy" }
  | { intent: "create" }
  | ({ intent: "update" } & ReviewVersion);

// Only reviewId and updatedAt name a snapshot. A copied response id or
// database-style key must not silently select a legacy write.
function hasReviewFieldAlias(payload: object): boolean {
  return Object.keys(payload).some(
    (key) =>
      key !== "reviewId" &&
      key !== "updatedAt" &&
      /^(?:id|review[_-]?id|updated[_-]?at)$/i.test(key),
  );
}

// Keep PostgreSQL microseconds and the UTC offset intact. The client echoes
// the exact value it received when editing began, without a Date round trip.
export function readReviewVersion(value: unknown): ReviewVersion | null {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    hasReviewFieldAlias(value)
  ) {
    return null;
  }
  const { reviewId, updatedAt } = value as Record<string, unknown>;
  if (
    typeof reviewId !== "number" ||
    !Number.isInteger(reviewId) ||
    reviewId <= 0 ||
    reviewId > 2_147_483_647 ||
    typeof updatedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      updatedAt,
    ) ||
    !Number.isFinite(Date.parse(updatedAt))
  ) {
    return null;
  }
  return { reviewId, updatedAt };
}

// Only old POSTs without any operation or version fields may auto-detect
// create vs. edit. Incomplete or mixed preconditions must never fall back.
export function parseReviewWrite(
  payload: Record<string, unknown>,
): ReviewWrite | null {
  if (payload.intent === "update") {
    const version = readReviewVersion(payload);
    return version && { intent: "update", ...version };
  }
  if (
    "reviewId" in payload ||
    "updatedAt" in payload ||
    hasReviewFieldAlias(payload)
  ) {
    return null;
  }
  if (!("intent" in payload)) {
    return { intent: "legacy" };
  }
  return payload.intent === "create" ? { intent: "create" } : null;
}

export function matchesReviewVersion(
  current: { id: number; updated_at: string } | null,
  expected: ReviewVersion,
): boolean {
  return (
    current?.id === expected.reviewId &&
    current.updated_at === expected.updatedAt
  );
}
