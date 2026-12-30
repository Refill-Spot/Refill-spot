import assert from "node:assert/strict";
import { test } from "node:test";
import { invalidIds, invoke } from "./api-route-fixture";

const path = "reviews/[id]/like";

test("likes reject malformed IDs before auth or DB access", async () => {
  for (const method of ["GET", "POST"]) {
    for (const id of [...invalidIds, "2147483648"]) {
      const result = await invoke(path, method, { id, auth: 401 });
      assert.equal(result.status, 400, id);
      assert.equal(typeof result.body.error, "string");
      assert.equal(result.authChecks, 0);
      assert.deepEqual(result.queries, []);
    }
  }
});

test("likes allow public counts and require login for changes", async () => {
  const count = await invoke(path, "GET", {
    id: "0012",
    auth: 401,
    results: [{ count: 3 }],
  });
  assert.deepEqual(count.body, { likeCount: 3 });
  assert.deepEqual(count.queries[0].filters, { review_id: 12 });
  const denied = await invoke(path, "POST", { auth: 401 });
  assert.equal(denied.status, 401);
  assert.deepEqual(denied.queries, []);
});

test("like POST targets only the signed-in user's like and keeps the toggle response", async () => {
  for (const existing of [null, { id: 7 }]) {
    const result = await invoke(path, "POST", {
      id: "0012",
      results: [{ data: { id: 12 } }, { data: existing }],
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.liked, !existing);
    assert.equal(typeof result.body.message, "string");
    const [review, lookup, mutation] = result.queries;
    assert.deepEqual(review.filters, { id: 12 });
    assert.deepEqual(lookup.filters, { user_id: "reporter", review_id: 12 });
    assert.equal(mutation.table, "review_likes");
    if (existing) {
      assert.equal(mutation.deleted, true);
      assert.deepEqual(mutation.filters, { id: 7 });
    } else {
      assert.deepEqual(mutation.insert, lookup.filters);
    }
  }
});

test("like lookup separates missing reviews from DB failures without writing", async () => {
  for (const code of ["PGRST116", "DB"]) {
    const result = await invoke(path, "POST", {
      results: [{ error: { code } }],
    });
    assert.equal(result.status, code === "PGRST116" ? 404 : 500);
    assert.equal(result.queries.length, 1);
  }
});
