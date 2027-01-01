import assert from "node:assert/strict";
import { test } from "node:test";
import { invalidBodies, invalidIds, invoke } from "./api-route-fixture";

const path = "contact/[id]";

test("contact routes authorize before parsing IDs or bodies", async () => {
  for (const method of ["GET", "PATCH", "DELETE"]) {
    for (const auth of [401, 403] as const) {
      const result = await invoke(path, method, {
        id: "12abc",
        body: method === "PATCH" ? "{" : undefined,
        auth,
      });
      assert.equal(result.status, auth);
      assert.equal(result.authChecks, 1);
      assert.equal(result.bodyUsed, false);
      assert.deepEqual(result.queries, []);
    }
    for (const id of invalidIds) {
      const result = await invoke(path, method, { id });
      assert.equal(result.status, 400);
      assert.equal(result.body.success, false);
      assert.deepEqual(result.queries, []);
    }
  }
});

test("contact PATCH rejects malformed JSON and unsupported status values", async () => {
  for (const body of [
    ...invalidBodies,
    '{"status":null}',
    '{"status":["closed"]}',
    '{"status":"deleted"}',
  ]) {
    const result = await invoke(path, "PATCH", { body });
    assert.equal(result.status, 400, body);
    assert.deepEqual(result.queries, []);
  }
});

test("valid contact reads and updates target the original row only", async () => {
  const row = { id: 12, message: "문의" };
  const found = await invoke(path, "GET", {
    id: "0012",
    results: [{ data: row }],
  });
  assert.deepEqual(found.body, { success: true, data: row });
  assert.deepEqual(found.queries[0].filters, { id: 12 });
  for (const status of ["pending", "in_progress", "completed", "closed"]) {
    const result = await invoke(path, "PATCH", {
      body: JSON.stringify({ status, id: 77 }),
      results: [{ data: { ...row, status } }],
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.status, status);
    assert.deepEqual(result.queries[0].filters, { id: 12 });
    assert.equal(result.queries[0].update?.status, status);
    assert.equal(result.queries[0].update?.id, undefined);
  }
});

test("contact DELETE distinguishes a removed row, a missing row and a DB error", async () => {
  const removed = await invoke(path, "DELETE", {
    results: [{ data: { id: 12 } }],
  });
  assert.equal(removed.body.success, true);
  assert.deepEqual(removed.queries, [
    { table: "contacts", filters: { id: 12 }, deleted: true },
  ]);
  assert.equal((await invoke(path, "DELETE")).status, 404);
  const failed = await invoke(path, "DELETE", {
    results: [{ error: { code: "DB" } }],
  });
  assert.equal(failed.status, 500);
});
