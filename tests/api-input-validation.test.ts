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
  }
});

test("store detail keeps its summary and existing not-found response", async () => {
  const result = await invoke("stores/[id]", "GET", {
    id: "0012",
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
});
