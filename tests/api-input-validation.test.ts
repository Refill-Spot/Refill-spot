import assert from "node:assert/strict";
import { test } from "node:test";
import { positiveIdParamSchema, serialIdParamSchema } from "../lib/validations";
import { invalidIds, invoke } from "./api-route-fixture";

test("decimal IDs preserve leading zeroes in input and respect column bounds", () => {
  for (const id of invalidIds) {
    assert.equal(positiveIdParamSchema.safeParse(id).success, false, id);
  }
  assert.equal(positiveIdParamSchema.parse("0012"), 12);
  assert.equal(
    positiveIdParamSchema.parse("9007199254740991"),
    Number.MAX_SAFE_INTEGER,
  );
  assert.equal(serialIdParamSchema.parse("2147483647"), 2147483647);
  assert.equal(serialIdParamSchema.safeParse("2147483648").success, false);
});

test("store detail rejects partial and out-of-range IDs before querying", async () => {
  for (const id of [...invalidIds, "2147483648"]) {
    const result = await invoke("stores/[id]", "GET", { id });
    assert.equal(result.status, 400, id);
    assert.equal(result.body.error.code, "invalid_id");
    assert.deepEqual(result.queries, []);
    assert.deepEqual(result.rpcs, []);
  }
});

test("store detail keeps its summary and existing not-found response", async () => {
  const result = await invoke("stores/[id]", "GET", {
    id: "0012",
    summary: { data: [{ store_id: 12, review_count: 0, avg_rating: null }] },
    results: [{ data: { id: 12 } }, { data: [] }],
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.queries[0].filters, { id: 12 });
  assert.deepEqual(result.body.data, { id: 12, reviews: [], reviewCount: 0 });
  const missing = await invoke("stores/[id]", "GET", {
    results: [{ error: { code: "PGRST116" } }],
  });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, "store_not_found");
  assert.equal(missing.queries.length, 1);
  assert.deepEqual(missing.rpcs, []);
});

const review = {
  id: 5,
  rating: 2,
  content: "테스트",
  created_at: "2026-12-01",
  user_id: "owner",
  profiles: { username: "작성자" },
};
const summary = {
  data: [{ store_id: 12, review_count: 10001, avg_rating: 4.6 }],
};

test("detail validates includeReviews before store and summary reads", async () => {
  for (const query of [
    "?includeReviews",
    "?includeReviews=0",
    "?includeReviews=FALSE",
    "?includeReviews=true&includeReviews=false",
  ]) {
    const result = await invoke("stores/[id]", "GET", { query });
    assert.equal(result.status, 400);
    assert.equal(result.body.error.code, "validation_error");
    assert.deepEqual(result.queries, []);
    assert.deepEqual(result.rpcs, []);
  }
});

test("detail summary is independent of profile joins and limited review bodies", async () => {
  for (const query of ["", "?includeReviews=true", "?includeReviews=false"]) {
    const result = await invoke("stores/[id]", "GET", {
      query,
      summary,
      results: [{ data: { id: 12 } }, { data: [review] }],
    });
    assert.equal(result.status, 200);
    assert.equal(result.cacheControl, "private, no-store");
    assert.deepEqual(result.rpcs, [
      { name: "get_store_review_summaries", args: { p_store_ids: [12] } },
    ]);
    const stats = { id: 12, reviewCount: 10001, avgRating: 4.6 };
    if (query === "?includeReviews=false") {
      assert.deepEqual(
        result.queries.map((q) => q.table),
        ["stores"],
      );
      assert.deepEqual(result.body.data, stats);
    } else {
      assert.deepEqual(
        result.queries.map((q) => q.table),
        ["stores", "reviews"],
      );
      assert.deepEqual(result.queries[1].filters, { store_id: 12 });
      assert.deepEqual(result.body.data, {
        ...stats,
        reviews: [
          {
            id: 5,
            rating: 2,
            content: "테스트",
            createdAt: review.created_at,
            user: { id: "owner", username: "작성자" },
          },
        ],
      });
    }
  }
});

test("detail degrades independently on summary and review body errors", async () => {
  const store = { data: { id: 12 } };
  const failed = { error: { code: "42501" } };
  const bodiesFailed = await invoke("stores/[id]", "GET", {
    summary,
    results: [store, { ...failed, data: [review] }],
  });
  assert.equal(bodiesFailed.status, 200);
  assert.deepEqual(bodiesFailed.body.data, {
    id: 12,
    reviewCount: 10001,
    avgRating: 4.6,
    reviews: [],
  });
  for (const response of [
    { ...summary, ...failed },
    { data: [] },
    { data: null },
  ]) {
    const result = await invoke("stores/[id]", "GET", {
      summary: response,
      results: [store, { data: [review] }],
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.reviews[0].rating, 2);
    assert.equal(Object.hasOwn(result.body.data, "reviewCount"), false);
    assert.equal(Object.hasOwn(result.body.data, "avgRating"), false);
    assert.equal(result.queries.length, 2);
  }
});
