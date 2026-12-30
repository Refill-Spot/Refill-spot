import assert from "node:assert/strict";
import { test } from "node:test";
import * as reviewReport from "../lib/review-report";
import { invalidBodies, invalidIds, invoke } from "./api-route-fixture";

const path = "reviews/[id]/report";
const review = { data: { id: 12 } };

async function submit(body: unknown) {
  const result = await invoke(path, "POST", {
    body: JSON.stringify(body),
    results: [review, { data: null }],
  });
  return {
    ...result,
    inserted: result.queries
      .filter((query) => query.insert)
      .map((query) => {
        assert.equal(query.table, "review_reports");
        return query.insert;
      }),
  };
}

test("every offered reason is stored as a pending report with its description", async () => {
  for (const { value } of reviewReport.REPORT_REASONS) {
    const result = await submit({ reason: value, description: "상세 설명" });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, {
      message: "신고가 접수되었습니다. 검토 후 조치하겠습니다.",
    });
    assert.deepEqual(result.inserted, [
      {
        user_id: "reporter",
        review_id: 12,
        reason: value,
        description: "상세 설명",
        status: "pending",
      },
    ]);
  }
});

test("unknown reasons are rejected without storing a report", async () => {
  for (const reason of [undefined, "", "unknown", ["spam"]]) {
    const result = await submit({ reason });
    assert.equal(result.status, 400);
    assert.deepEqual(result.inserted, []);
  }
});

test("reasons are shown to administrators by name", () => {
  assert.equal(reviewReport.reportReasonLabel("spam"), "스팸 또는 광고");
  assert.equal(reviewReport.reportReasonLabel("legacy"), "legacy");
});

test("report rejects malformed IDs before auth and checks auth before reading JSON", async () => {
  for (const id of [...invalidIds, "2147483648"]) {
    const result = await invoke(path, "POST", { id, auth: 401 });
    assert.equal(result.status, 400);
    assert.equal(result.authChecks, 0);
    assert.deepEqual(result.queries, []);
  }
  const denied = await invoke(path, "POST", { body: "{", auth: 401 });
  assert.equal(denied.status, 401);
  assert.equal(denied.bodyUsed, false);
  assert.deepEqual(denied.queries, []);
});

test("report validates JSON and optional descriptions before the review lookup", async () => {
  for (const body of invalidBodies) {
    const result = await invoke(path, "POST", { body });
    assert.equal(result.status, 400);
    assert.equal(typeof result.body.error, "string");
    assert.deepEqual(result.queries, []);
  }
  for (const description of [false, 42, [], {}, "가".repeat(501)]) {
    const result = await submit({ reason: "spam", description });
    assert.equal(result.status, 400);
    assert.deepEqual(result.queries, []);
  }
  for (const description of [undefined, null, "  ", "가".repeat(500)]) {
    const result = await submit({ reason: "spam", description });
    assert.equal(result.status, 200);
    assert.equal(result.inserted[0]?.description, description?.trim() || null);
  }
});

test("report preserves missing, lookup failure and duplicate outcomes", async () => {
  const body = JSON.stringify({ reason: "spam" });
  const missing = await invoke(path, "POST", { body });
  assert.equal(missing.status, 404);
  const failed = await invoke(path, "POST", {
    body,
    results: [{ error: { code: "DB" } }],
  });
  assert.equal(failed.status, 500);
  const duplicate = await invoke(path, "POST", {
    body,
    results: [review, { data: { id: 99 } }],
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.queries.length, 2);
});
