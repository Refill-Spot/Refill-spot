import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import {
  getStoreReviewSummaries,
  mapStoreReviewSummaries,
} from "../lib/store-review-summary";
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

function testClient(fetch: typeof globalThis.fetch) {
  return createClient<Database>("https://example.invalid", "test-key", {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: { fetch },
  });
}

test("empty, invalid and cancelled input never reaches the RPC", async () => {
  let calls = 0;
  const client = testClient(async () => {
    calls++;
    return Response.json([]);
  });
  const signal = new AbortController().signal;
  for (const ids of [[], [0, -1, 1.5, NaN, 2147483648]]) {
    assert.equal((await getStoreReviewSummaries(client, ids, signal)).size, 0);
  }
  await getStoreReviewSummaries(client, [1], AbortSignal.abort());
  assert.equal(calls, 0);
});

test("deduplicate IDs, bound concurrent batches and isolate failures and unexpected rows", async () => {
  const batches: number[][] = [];
  let active = 0;
  let peak = 0;
  const client = testClient(async (_url, init) => {
    const { p_store_ids: ids }: SummaryRpc["Args"] = JSON.parse(
      String(init?.body),
    );
    batches.push(ids);
    peak = Math.max(peak, ++active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    active--;
    if (ids[0] === 101) {
      return Response.json({ code: "42501" }, { status: 403 });
    }
    return Response.json([
      null,
      { store_id: 101, review_count: 99, avg_rating: 5 },
      { store_id: 999, review_count: 0, avg_rating: null },
      ...ids.map((store_id) => ({ store_id, review_count: 1, avg_rating: 3 })),
    ]);
  });
  const ids = Array.from({ length: 301 }, (_, i) => i + 1);
  const summaries = await getStoreReviewSummaries(
    client,
    [0, ...ids, 2, 300],
    new AbortController().signal,
  );
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [100, 100, 100, 1],
  );
  assert.deepEqual(batches.flat(), ids);
  assert.equal(peak, 2);
  assert.equal(summaries.size, 201);
  assert.equal(summaries.has(101), false);
  assert.equal(summaries.has(999), false);
  assert.deepEqual(summaries.get(301), { reviewCount: 1, avgRating: 3 });
});

test("request cancellation reaches in-flight RPCs and stops queued batches", async () => {
  const request = new AbortController();
  const signals: AbortSignal[] = [];
  const client = testClient(async (_url, init) => {
    if (init?.signal) {
      signals.push(init.signal);
    }
    request.abort();
    throw new Error("cancelled");
  });
  const ids = Array.from({ length: 301 }, (_, i) => i + 1);
  const result = await getStoreReviewSummaries(client, ids, request.signal);
  assert.equal(result.size, 0);
  assert.ok(signals.length > 0 && signals.length <= 2);
  assert.ok(signals.every((signal) => signal.aborted));
});
