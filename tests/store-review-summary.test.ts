import assert from "node:assert/strict";
import { test } from "node:test";
import { mapStoreReviewSummaries } from "../lib/store-review-summary";
import type { Database } from "../types/supabase";

type SummaryRpc = Database["public"]["Functions"]["get_store_review_summaries"];

const rows = [
  { store_id: 7, review_count: 10001, avg_rating: 4.5 },
  { store_id: 3, review_count: 0, avg_rating: null },
  { store_id: 8, review_count: null, avg_rating: null },
] satisfies SummaryRpc["Returns"];

test("map by store ID, preserving confirmed zero and absent summaries", () => {
  const summaries = mapStoreReviewSummaries({ data: rows, error: null });
  assert.ok(summaries);
  assert.deepEqual(summaries.get(3), { reviewCount: 0 });
  assert.deepEqual(summaries.get(7), { reviewCount: 10001, avgRating: 4.5 });
  assert.equal(summaries.has(8), false);
  assert.equal(summaries.has(99), false);
});

test("a successful empty batch differs from errors and missing data", () => {
  assert.deepEqual(
    mapStoreReviewSummaries({ data: [], error: null }),
    new Map(),
  );
  assert.equal(mapStoreReviewSummaries({ data: null, error: null }), undefined);
  for (const data of [rows, [], null]) {
    assert.equal(
      mapStoreReviewSummaries({ data, error: { code: "42501" } }),
      undefined,
    );
  }
});

test("inconsistent rating and count pairs do not become valid summaries", () => {
  const data = [
    { store_id: 1, review_count: 0, avg_rating: 5 },
    { store_id: 2, review_count: 3, avg_rating: null },
    { store_id: 3, review_count: -1, avg_rating: 3 },
    { store_id: 4, review_count: 1, avg_rating: NaN },
    { store_id: 5, review_count: 1, avg_rating: 0 },
  ];
  assert.deepEqual(mapStoreReviewSummaries({ data, error: null }), new Map());
});
