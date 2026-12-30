import type { Database } from "../types/supabase";
import type { ReviewSummary } from "./review-summary";

type SummaryRows =
  Database["public"]["Functions"]["get_store_review_summaries"]["Returns"];

// Only the RPC can confirm a zero. Failed queries and omitted stores have no
// summary, even if a failing response contains partial data.
export function mapStoreReviewSummaries({
  data,
  error,
}: {
  data: SummaryRows | null;
  error: unknown;
}): Map<number, ReviewSummary> | undefined {
  if (error !== null || !Array.isArray(data)) {
    return undefined;
  }

  const summaries = new Map<number, ReviewSummary>();
  for (const { store_id, review_count, avg_rating } of data) {
    if (review_count === 0 && avg_rating === null) {
      summaries.set(store_id, { reviewCount: 0 });
    } else if (
      review_count !== null &&
      Number.isSafeInteger(review_count) &&
      review_count > 0 &&
      avg_rating !== null &&
      Number.isFinite(avg_rating) &&
      avg_rating >= 1 &&
      avg_rating <= 5
    ) {
      summaries.set(store_id, {
        reviewCount: review_count,
        avgRating: avg_rating,
      });
    }
  }
  return summaries;
}
