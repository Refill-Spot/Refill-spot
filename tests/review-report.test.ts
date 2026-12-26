import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { NextRequest, NextResponse } from "next/server";
import ts from "typescript";
import * as reviewReport from "../lib/review-report";

const routePath = "app/api/reviews/[id]/report/route.ts";
const compiledRoute = ts.transpileModule(readFileSync(routePath, "utf8"), {
  fileName: routePath,
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;

// Load the production handler with an isolated DB boundary; no network access.
async function submit(body: unknown) {
  const inserted: unknown[] = [];
  const supabase = {
    auth: {
      getUser: async () => ({
        data: { user: { id: "reporter" } },
        error: null,
      }),
    },
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        single: async () => ({ data: { id: 12 }, error: null }),
        maybeSingle: async () => ({ data: null, error: null }),
        insert: async (row: object) => {
          assert.equal(table, "review_reports");
          inserted.push({ ...row });
          return { error: null };
        },
      };
      return builder;
    },
  };
  const modules: Record<string, unknown> = {
    "next/server": { NextRequest, NextResponse },
    "@/lib/review-report": reviewReport,
    "@/lib/supabase/server": {
      createRouteHandlerSupabaseClient: () => supabase,
    },
  };
  const handlers: { POST?: Function } = {};
  runInNewContext(compiledRoute, {
    exports: handlers,
    console: { error: () => {} },
    require: (name: string) => {
      assert.ok(name in modules, `unexpected import ${name}`);
      return modules[name];
    },
  });
  const response: NextResponse = await handlers.POST!(
    new NextRequest("http://localhost/api/reviews/12/report", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "12" }) },
  );
  return { status: response.status, body: await response.json(), inserted };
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
