import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  adminChangesQuerySchema,
  adminIssuesQuerySchema,
  adminPublicationQuerySchema,
  buildIssueUpdatePayload,
  formatChangeFieldLabel,
  issueCreateSchema,
  issueUpdateSchema,
  mapPublicationRpcError,
  normalizeSourcesText,
  parsePositiveIdParam,
  publicationUpdateSchema,
} from "../lib/admin-store-management";

test("publicationUpdateSchema validates status, required reason, and bounded sources", () => {
  const valid = publicationUpdateSchema.safeParse({
    storeId: "2087",
    status: "hidden",
    reason: "  사업자 폐업 확인  ",
    sources: [" https://example.com/evidence "],
  });
  assert.equal(valid.success, true);
  if (valid.success) {
    assert.equal(valid.data.storeId, 2087);
    assert.equal(valid.data.reason, "사업자 폐업 확인");
    assert.deepEqual(valid.data.sources, ["https://example.com/evidence"]);
  }

  for (const invalid of [
    { storeId: 0, status: "hidden", reason: "사유" },
    { storeId: -1, status: "hidden", reason: "사유" },
    { storeId: 2087, status: "archived", reason: "사유" },
    { storeId: 2087, status: "hidden", reason: "   " },
    { storeId: 2087, status: "hidden", reason: "사유", sources: ["line1\nline2"] },
    {
      storeId: 2087,
      status: "hidden",
      reason: "사유",
      sources: Array.from({ length: 11 }, (_, i) => `https://example.com/${i}`),
    },
  ]) {
    assert.equal(publicationUpdateSchema.safeParse(invalid).success, false);
  }
});

test("issueCreateSchema and issueUpdateSchema mirror store_data_issues DB constraints", () => {
  const created = issueCreateSchema.safeParse({
    storeId: 2267,
    field: "business_hours",
    detail: "주말 브레이크타임 전화 확인 필요",
    sources: ["https://example.com/hours"],
  });
  assert.equal(created.success, true);

  assert.equal(
    issueCreateSchema.safeParse({
      storeId: 2267,
      field: "unknown_field",
      detail: "내용",
    }).success,
    false,
  );
  assert.equal(
    issueCreateSchema.safeParse({
      storeId: 2267,
      field: "business_hours",
      detail: "   ",
    }).success,
    false,
  );

  // resolved / dismissed require non-empty resolution
  for (const status of ["resolved", "dismissed"] as const) {
    assert.equal(
      issueUpdateSchema.safeParse({ status, resolution: "   " }).success,
      false,
    );
    assert.equal(issueUpdateSchema.safeParse({ status }).success, false);
    const parsed = issueUpdateSchema.parse({
      status,
      resolution: "  매장 전화 확인 완료  ",
    });
    assert.deepEqual(
      buildIssueUpdatePayload(parsed, "2026-12-19T10:00:00.000Z"),
      {
        status,
        resolution: "매장 전화 확인 완료",
        resolved_at: "2026-12-19T10:00:00.000Z",
      },
    );
  }

  // reopening to open clears resolution and resolved_at
  const reopened = issueUpdateSchema.parse({
    status: "open",
    resolution: "ignored when reopened",
  });
  assert.deepEqual(
    buildIssueUpdatePayload(reopened, "2026-12-19T10:00:00.000Z"),
    {
      status: "open",
      resolution: null,
      resolved_at: null,
    },
  );
});

test("query schemas, id parser, sources normalizer, and RPC error mapper handle boundaries", () => {
  assert.equal(parsePositiveIdParam("2267"), 2267);
  for (const bad of ["", "0", "-5", "12.3", "1e3", "abc", "2147483648"]) {
    assert.equal(parsePositiveIdParam(bad), null);
  }

  assert.deepEqual(normalizeSourcesText(" https://a.test \n\n https://b.test \r\n "), [
    "https://a.test",
    "https://b.test",
  ]);

  assert.deepEqual(adminIssuesQuerySchema.parse({}), {
    page: 1,
    limit: 20,
    status: "open",
  });
  assert.equal(adminIssuesQuerySchema.safeParse({ limit: 51 }).success, false);
  assert.equal(
    adminChangesQuerySchema.safeParse({ storeId: 2267, field: "business_hours" })
      .success,
    true,
  );
  assert.equal(
    adminPublicationQuerySchema.safeParse({ q: "강남" }).success,
    true,
  );

  assert.equal(formatChangeFieldLabel("publication_status"), "공개 상태");
  assert.equal(formatChangeFieldLabel("business_hours"), "영업시간");
  assert.equal(formatChangeFieldLabel("custom_field"), "custom_field");

  assert.equal(mapPublicationRpcError({ code: "42501" }).status, 403);
  assert.equal(mapPublicationRpcError({ code: "22023" }).status, 400);
  assert.equal(mapPublicationRpcError({ code: "P0002" }).status, 409);
  const unknown = mapPublicationRpcError({
    code: "XX000",
    message: "private database schema detail",
  });
  assert.equal(unknown.status, 500);
  assert.doesNotMatch(unknown.message, /private database/);
});

test("all /api/admin/stores route handlers enforce admin auth before DB access and preserve RPC boundaries", () => {
  const routes = [
    "app/api/admin/stores/publication/route.ts",
    "app/api/admin/stores/issues/route.ts",
    "app/api/admin/stores/issues/[id]/route.ts",
    "app/api/admin/stores/changes/route.ts",
  ];
  for (const relativePath of routes) {
    const source = readFileSync(resolve(relativePath), "utf8");
    const handlers = source.split(/export async function (?:GET|POST|PATCH)\(/).slice(1);
    assert.ok(handlers.length > 0, `${relativePath} must export handlers`);
    for (const handler of handlers) {
      const authPos = handler.indexOf("checkAdminAccessForAPI(");
      assert.ok(authPos >= 0, `${relativePath} handler must call checkAdminAccessForAPI`);
      const dbPos = Math.min(
        ...[
          handler.indexOf("createRouteHandlerSupabaseClient("),
          handler.indexOf("createServiceRoleSupabaseClient("),
        ].filter((index) => index >= 0),
      );
      assert.ok(
        authPos < dbPos,
        `${relativePath} must check admin access before creating any Supabase client`,
      );
    }
    assert.match(source, /apiResponse\.(success|error)/);
  }

  // Publication route must use session client + admin_* RPCs so auth.uid() is audited
  const publicationRoute = readFileSync(
    resolve("app/api/admin/stores/publication/route.ts"),
    "utf8",
  );
  assert.doesNotMatch(publicationRoute, /createServiceRoleSupabaseClient|set_store_publication\(/);
  assert.match(publicationRoute, /admin_hidden_stores/);
  assert.match(publicationRoute, /admin_set_store_publication/);
});
