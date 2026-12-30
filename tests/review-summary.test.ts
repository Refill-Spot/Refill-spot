import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeReviews } from "../lib/review-summary";

test("a single review keeps its rating and counts once", () => {
  assert.deepEqual(summarizeReviews([{ rating: 4 }]), {
    avgRating: 4,
    reviewCount: 1,
  });
});

test("review summary averages valid ratings and rounds to one decimal", () => {
  assert.deepEqual(
    summarizeReviews([{ rating: 1 }, { rating: 2 }, { rating: 5 }]),
    { avgRating: 2.7, reviewCount: 3 },
  );
});

test("invalid ratings and malformed rows do not contribute to aggregates", () => {
  const reviews = [
    { rating: 4 },
    { rating: 5 },
    ...[0, -1, 0.5, 5.1, NaN, Infinity, -Infinity, "4", null, true].map(
      (rating) => ({ rating }),
    ),
    {},
    null,
    undefined,
    "review",
  ];

  assert.deepEqual(summarizeReviews(reviews), {
    avgRating: 4.5,
    reviewCount: 2,
  });
});

test("a successful empty query reports zero reviews without a zero-star rating", () => {
  assert.deepEqual(summarizeReviews([], null), { reviewCount: 0 });
});

test("failed queries never claim zero reviews or use partially returned data", () => {
  const error = { code: "query_failed", message: "Reviews unavailable" };

  for (const reviews of [null, [], [{ rating: 5 }]]) {
    assert.deepEqual(summarizeReviews(reviews, error), {});
  }
});

test("missing or malformed results remain unavailable rather than empty", () => {
  for (const reviews of [null, undefined, {}, "reviews"]) {
    assert.deepEqual(summarizeReviews(reviews), {});
  }
});

test("nonempty results with no valid rating are not represented as zero reviews", () => {
  assert.deepEqual(summarizeReviews([{ rating: NaN }, { rating: 0 }]), {});
});
