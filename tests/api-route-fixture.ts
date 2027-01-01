import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { NextRequest, NextResponse } from "next/server";
import ts from "typescript";
import * as apiResponse from "../lib/api-response";
import * as storeReviewSummary from "../lib/store-review-summary";
import * as validations from "../lib/validations";

export const invalidIds = [
  "",
  "0",
  "000",
  "-1",
  "+1",
  "1.5",
  "1e2",
  "0x10",
  "12abc",
  " 12",
  "12 ",
  "12\n",
  "9007199254740992",
];
export const invalidBodies = [
  "",
  "{",
  "null",
  "[]",
  "false",
  "42",
  '"text"',
  "{}",
];

type Row = Record<string, unknown>;
type Result = { data?: unknown; error?: { code: string }; count?: number };
type Query = {
  table: string;
  filters: Row;
  insert?: Row;
  update?: Row;
  deleted?: boolean;
};
type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => Promise<NextResponse>;

const compiled = new Map<string, string>();

// Load the real handlers without importing Supabase clients or project secrets.
// Supply one response per .from() call and record the exact target and payload.
export async function invoke(
  path: string,
  method: string,
  {
    id = "12",
    body,
    auth = 200,
    results = [],
    query = "",
    summary,
  }: {
    id?: string;
    body?: string;
    auth?: 200 | 401 | 403;
    results?: Result[];
    query?: string;
    summary?: Result;
  } = {},
) {
  const file = `app/api/${path}/route.ts`;
  let code = compiled.get(file);
  if (!code) {
    code = ts.transpileModule(readFileSync(file, "utf8"), {
      fileName: file,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText;
    compiled.set(file, code);
  }

  const queries: Query[] = [];
  const rpcs: { name: string; args: Row }[] = [];
  let authChecks = 0;
  const user = auth === 401 ? null : { id: "reporter" };
  const client = {
    auth: {
      async getUser() {
        authChecks++;
        return { data: { user }, error: null };
      },
    },
    rpc(name: string, args: Row) {
      rpcs.push({ name, args: structuredClone(args) });
      return {
        abortSignal: async () => ({ data: null, error: null, ...summary }),
      };
    },
    from(table: string) {
      const result = { data: null, error: null, ...results[queries.length] };
      const query: Query = { table, filters: {} };
      queries.push(query);
      return {
        ...result,
        select() {
          return this;
        },
        order() {
          return this;
        },
        eq(key: string, value: unknown) {
          query.filters[key] = value;
          return this;
        },
        insert(value: Row) {
          query.insert = structuredClone(value);
          return this;
        },
        update(value: Row) {
          query.update = structuredClone(value);
          return this;
        },
        delete() {
          query.deleted = true;
          return this;
        },
        single: async () => result,
        maybeSingle: async () => result,
      };
    },
  };
  const modules: Record<string, unknown> = {
    "next/server": { NextRequest, NextResponse },
    "@/lib/validations": validations,
    "@/lib/api-response": apiResponse,
    "@/lib/store-review-summary": storeReviewSummary,
    "@/lib/stores": { mapStoreFromDb: (row: Row) => row },
    "@/lib/auth-utils": {
      async checkAdminAccessForAPI() {
        authChecks++;
        return { isAdmin: auth === 200, user, status: auth };
      },
    },
    "@/lib/supabase/server": {
      createRouteHandlerSupabaseClient: () => client,
      createServerSupabaseClient: async () => client,
    },
  };
  const handlers: Record<string, Handler> = {};
  runInNewContext(code, {
    exports: handlers,
    console: { error() {}, warn() {} },
    require(name: string) {
      assert.ok(Object.hasOwn(modules, name), name);
      return modules[name];
    },
  });
  const request = new NextRequest(`http://localhost/api/test${query}`, {
    method,
    body,
  });
  const response = await handlers[method](request, {
    params: Promise.resolve({ id }),
  });
  return {
    status: response.status,
    body: await response.json(),
    queries,
    rpcs,
    authChecks,
    cacheControl: response.headers.get("cache-control"),
    bodyUsed: request.bodyUsed,
  };
}
