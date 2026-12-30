import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../types/supabase";
import type { ReviewSummary } from "./review-summary";

type SummaryRows =
  Database["public"]["Functions"]["get_store_review_summaries"]["Returns"];

function isStoreId(id: number) {
  return Number.isInteger(id) && id > 0 && id <= 2147483647;
}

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
  for (const row of data) {
    if (!row || !isStoreId(row.store_id)) {
      continue;
    }
    const { store_id, review_count, avg_rating } = row;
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

// The SQL function accepts one store page per call. Searches can span pages.
const BATCH_SIZE = 100;
const MAX_CONCURRENCY = 2;
const SUMMARY_TIMEOUT_MS = 4000;

export async function getStoreReviewSummaries(
  supabase: Pick<SupabaseClient<Database>, "rpc">,
  storeIds: readonly number[],
  requestSignal: AbortSignal,
): Promise<Map<number, ReviewSummary>> {
  const ids = [...new Set(storeIds.filter(isStoreId))];
  const summaries = new Map<number, ReviewSummary>();
  if (ids.length === 0 || requestSignal.aborted) {
    return summaries;
  }

  // Share a single time budget across batches, including queued work.
  const signal = AbortSignal.any([
    requestSignal,
    AbortSignal.timeout(SUMMARY_TIMEOUT_MS),
  ]);
  let offset = 0;
  async function worker() {
    while (offset < ids.length && !signal.aborted) {
      const batch = ids.slice(offset, offset + BATCH_SIZE);
      offset += BATCH_SIZE;
      try {
        const result = await supabase
          .rpc("get_store_review_summaries", { p_store_ids: batch })
          .abortSignal(signal);
        const rows = mapStoreReviewSummaries(result);
        if (!rows) {
          console.error("리뷰 집계 조회 실패", result.error?.code);
          continue;
        }
        for (const id of batch) {
          const summary = rows.get(id);
          if (summary) {
            summaries.set(id, summary);
          }
        }
      } catch {
        // A failed batch must not discard other stores or invent zeroes.
        console.error("리뷰 집계 요청 실패");
      }
    }
  }

  const workers = Math.min(MAX_CONCURRENCY, Math.ceil(ids.length / BATCH_SIZE));
  await Promise.all(Array.from({ length: workers }, worker));
  return summaries;
}
