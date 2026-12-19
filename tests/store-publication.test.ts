import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { NextRequest, NextResponse } from "next/server";
import ts from "typescript";
import * as apiResponse from "../lib/api-response";
import * as imageUtils from "../lib/image-utils";
import * as reviewImages from "../lib/review-images";
import * as reviewSummary from "../lib/review-summary";
import * as storeVisibility from "../lib/store-visibility";
import * as validations from "../lib/validations";

// Publication is enforced by row-level security on public.stores
// (supabase/migrations/202612130001_store_data_management.sql). These tests
// emulate that policy in the database mock and check that every route treats
// an RLS-hidden row exactly like a missing store without touching user data.
const USER_ID = "publication-test-owner";
const VISIBLE_ID = 1850;
const HIDDEN_ID = 1848;
const ROUTES = {
  list: "app/api/stores/route.ts",
  detail: "app/api/stores/[id]/route.ts",
  reviews: "app/api/stores/[id]/reviews/route.ts",
  upload: "app/api/stores/[id]/upload/route.ts",
  favorites: "app/api/favorites/route.ts",
};
const MIGRATION = readFileSync(
  "supabase/migrations/202612130001_store_data_management.sql",
  "utf8",
).replace(/\r\n/g, "\n");

type Row = Record<string, any>;
type Query = {
  table: string;
  operation: "select" | "delete";
  filters: { column: string; operator: string; value: unknown }[];
  selection?: string;
};
type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => Promise<NextResponse>;
type Options = {
  reviews?: Row[];
  favorites?: Row[];
  existingReview?: Row | null;
  user?: { id: string } | null;
  allowReviewDelete?: boolean;
  allowUpload?: boolean;
  storeError?: { code: string; message: string };
};

function store(id: number): Row {
  return {
    id,
    name: `Store ${id}`,
    address: "서울특별시 테스트 주소",
    categories: ["한식"],
    distance_km: 1,
  };
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

const compiled = new Map<string, string>();

function loadRoute(path: string, options: Options = {}) {
  const calls = {
    clients: 0,
    auth: 0,
    queries: [] as Query[],
    mutations: [] as { table: string; operation: string }[],
    uploads: [] as string[],
    errors: [] as unknown[][],
  };
  // The stores table behaves like PostgREST under the published-only policy.
  function storesResult(query: Query, single: "single" | "maybe") {
    if (options.storeError) {
      return { data: null, error: options.storeError };
    }
    const id = query.filters.find((filter) => filter.column === "id")?.value;
    if (id === HIDDEN_ID || id === undefined) {
      return single === "single"
        ? { data: null, error: { code: "PGRST116", message: "0 rows" } }
        : { data: null, error: null };
    }
    return { data: store(id as number), error: null };
  }
  function result(query: Query, single: "single" | "maybe" | null) {
    if (query.operation === "delete") {
      assert.equal(query.table, "reviews");
      return { data: options.existingReview ?? null, error: null };
    }
    switch (query.table) {
      case "stores":
        assert.ok(single, "stores are only read one at a time here");
        return storesResult(query, single);
      case "reviews":
        return {
          data: single
            ? (options.existingReview ?? null)
            : (options.reviews ?? []),
          error: null,
        };
      case "review_likes":
        return { data: [], error: null };
      case "favorites":
        return { data: single ? null : (options.favorites ?? []), error: null };
      default:
        assert.fail(`Unexpected table: ${query.table}`);
    }
  }
  function forbiddenMutation(table: string, operation: string): never {
    calls.mutations.push({ table, operation });
    assert.fail(`Unexpected ${operation} on ${table}`);
  }
  const supabase = {
    auth: {
      async getUser() {
        calls.auth++;
        return {
          data: {
            user: options.user === undefined ? { id: USER_ID } : options.user,
          },
          error: null,
        };
      },
    },
    from(table: string) {
      const query: Query = { table, operation: "select", filters: [] };
      calls.queries.push(query);
      const filter = (column: string, operator: string, value: unknown) => {
        query.filters.push({ column, operator, value: structuredClone(value) });
        return builder;
      };
      const builder = {
        select(selection?: string) {
          query.selection = selection;
          return builder;
        },
        eq: (column: string, value: unknown) => filter(column, "eq", value),
        in: (column: string, value: unknown) => filter(column, "in", value),
        order: () => builder,
        limit: () => builder,
        insert: () => forbiddenMutation(table, "insert"),
        update: () => forbiddenMutation(table, "update"),
        delete() {
          if (!options.allowReviewDelete || table !== "reviews") {
            return forbiddenMutation(table, "delete");
          }
          calls.mutations.push({ table, operation: "delete" });
          query.operation = "delete";
          return builder;
        },
        single: async () => result(query, "single"),
        maybeSingle: async () => result(query, "maybe"),
        then(
          resolve: (value: unknown) => unknown,
          reject: (error: unknown) => unknown,
        ) {
          return Promise.resolve(result(query, null)).then(resolve, reject);
        },
      };
      return builder;
    },
    storage: {
      from(bucket: string) {
        return {
          getPublicUrl: (path: string) => ({
            data: { publicUrl: `https://media.example.test/${bucket}/${path}` },
          }),
          async upload(path: string) {
            calls.uploads.push(path);
            assert.equal(
              options.allowUpload,
              true,
              "Unexpected storage upload",
            );
            return { data: { path }, error: null };
          },
          remove: () => forbiddenMutation("storage", "remove"),
        };
      },
    },
  };
  const dependencies: Record<string, unknown> = {
    "@/lib/api-response": apiResponse,
    "@/lib/image-utils": imageUtils,
    "@/lib/review-images": reviewImages,
    "@/lib/review-summary": reviewSummary,
    "@/lib/store-visibility": storeVisibility,
    "@/lib/validations": validations,
    "@/lib/stores": {
      mapStoreFromDb: (row: Row) => ({ id: row.id, name: row.name }),
    },
    "@/lib/supabase/server": {
      createServerSupabaseClient: async () => {
        calls.clients++;
        return supabase;
      },
      createRouteHandlerSupabaseClient: () => {
        calls.clients++;
        return supabase;
      },
    },
    "next/server": { NextRequest, NextResponse },
    uuid: { v4: () => "11111111-1111-4111-8111-111111111111" },
  };
  let code = compiled.get(path);
  if (!code) {
    code = ts.transpileModule(readFileSync(path, "utf8"), {
      fileName: path,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText;
    compiled.set(path, code);
  }
  const handlers = {} as Record<string, Handler>;
  runInNewContext(code, {
    exports: handlers,
    URL,
    process: { env: {} },
    console: {
      error: (...args: unknown[]) => calls.errors.push(args),
      warn: (...args: unknown[]) => calls.errors.push(args),
      log() {},
    },
    require(specifier: string) {
      assert.ok(Object.hasOwn(dependencies, specifier), specifier);
      return dependencies[specifier];
    },
  });
  return {
    calls,
    async invoke(
      method: string,
      request: NextRequest,
      id = String(VISIBLE_ID),
    ) {
      const response = await handlers[method](request, {
        params: Promise.resolve({ id }),
      });
      return { response, body: await response.json() };
    },
  };
}

function request(path: string, method = "GET", body?: string | FormData) {
  return new NextRequest(`https://refill.example${path}`, {
    method,
    ...(body === undefined
      ? {}
      : typeof body === "string"
        ? { headers: { "Content-Type": "application/json" }, body }
        : { body }),
  });
}

function storeLookups(calls: ReturnType<typeof loadRoute>["calls"]) {
  return calls.queries.filter((query) => query.table === "stores");
}

test("store detail returns 404 for an RLS-hidden row and 200 for a published row", async () => {
  for (const [id, status] of [
    [HIDDEN_ID, 404],
    [VISIBLE_ID, 200],
  ] as const) {
    const route = loadRoute(ROUTES.detail);
    const { response, body } = await route.invoke(
      "GET",
      request(`/api/stores/${id}`),
      String(id),
    );
    assert.equal(response.status, status, String(id));
    if (status === 404) {
      assert.equal(body.error.code, "store_not_found");
      assert.ok(route.calls.queries.every((query) => query.table === "stores"));
    }
    assert.deepEqual(route.calls.mutations, []);
  }
});

test("hidden store reviews are not listed; review rows are never read", async () => {
  const route = loadRoute(ROUTES.reviews, { reviews: [{ id: 1 }] });
  const { response, body } = await route.invoke(
    "GET",
    request(`/api/stores/${HIDDEN_ID}/reviews`),
    String(HIDDEN_ID),
  );
  assert.equal(response.status, 404);
  assert.equal(typeof body.error, "string");
  assert.deepEqual(
    route.calls.queries.map((query) => query.table),
    ["stores"],
  );
  assert.equal(route.calls.auth, 0);
});

test("a failed publication lookup is a 500, not a silent 404", async () => {
  const route = loadRoute(ROUTES.reviews, {
    storeError: { code: "57014", message: "statement timeout" },
  });
  const { response } = await route.invoke(
    "GET",
    request(`/api/stores/${VISIBLE_ID}/reviews`),
  );
  assert.equal(response.status, 500);
});

test("hidden store review POST is rejected after authentication without writes", async () => {
  const route = loadRoute(ROUTES.reviews);
  const { response } = await route.invoke(
    "POST",
    request(
      `/api/stores/${HIDDEN_ID}/reviews`,
      "POST",
      JSON.stringify({ rating: 5, content: "충분히 긴 리뷰 내용입니다." }),
    ),
    String(HIDDEN_ID),
  );
  assert.equal(response.status, 404);
  assert.equal(route.calls.auth, 1);
  assert.deepEqual(route.calls.mutations, []);
  assert.deepEqual(storeLookups(route.calls)[0].filters, [
    { column: "id", operator: "eq", value: HIDDEN_ID },
  ]);
});

test("hidden stores still permit deletion of only the user's exact own review", async () => {
  const existingReview = freeze({
    id: 71,
    store_id: HIDDEN_ID,
    user_id: USER_ID,
    updated_at: "2026-01-02T00:00:00Z",
    image_urls: [],
  });
  const route = loadRoute(ROUTES.reviews, {
    existingReview,
    allowReviewDelete: true,
  });
  const { response, body } = await route.invoke(
    "DELETE",
    request(`/api/stores/${HIDDEN_ID}/reviews`, "DELETE"),
    String(HIDDEN_ID),
  );
  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.deepEqual(route.calls.mutations, [
    { table: "reviews", operation: "delete" },
  ]);
  assert.deepEqual(
    route.calls.queries.find((query) => query.operation === "delete")?.filters,
    [
      { column: "id", operator: "eq", value: existingReview.id },
      { column: "user_id", operator: "eq", value: USER_ID },
      { column: "store_id", operator: "eq", value: HIDDEN_ID },
      {
        column: "updated_at",
        operator: "eq",
        value: existingReview.updated_at,
      },
    ],
  );
});

test("hidden store image POST is a 404 and never reaches Storage", async () => {
  const formData = new FormData();
  formData.append(
    "file",
    new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], {
      type: "image/jpeg",
    }),
    "store.jpg",
  );
  const route = loadRoute(ROUTES.upload);
  const { response } = await route.invoke(
    "POST",
    request(`/api/stores/${HIDDEN_ID}/upload`, "POST", formData),
    String(HIDDEN_ID),
  );
  assert.equal(response.status, 404);
  assert.deepEqual(route.calls.uploads, []);
  assert.deepEqual(route.calls.mutations, []);
});

test("favorites GET omits favorites whose store RLS hides, without changing them", async () => {
  const favorites = freeze([
    {
      id: 1,
      store_id: HIDDEN_ID,
      created_at: "2026-01-02T00:00:00Z",
      stores: null,
    },
    {
      id: 2,
      store_id: VISIBLE_ID,
      created_at: "2026-01-01T00:00:00Z",
      stores: store(VISIBLE_ID),
    },
  ]);
  const before = structuredClone(favorites);
  const route = loadRoute(ROUTES.favorites, { favorites });
  const { response, body } = await route.invoke(
    "GET",
    request("/api/favorites"),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(body.data, [before[1]]);
  assert.deepEqual(favorites, before);
  assert.deepEqual(route.calls.mutations, []);
  assert.ok(
    route.calls.queries.every((query) =>
      query.filters.some(
        (filter) => filter.column === "user_id" && filter.value === USER_ID,
      ),
    ),
  );
});

test("favorites POST for a hidden store is a 404 before any insert", async () => {
  const route = loadRoute(ROUTES.favorites);
  const { response } = await route.invoke(
    "POST",
    request("/api/favorites", "POST", JSON.stringify({ store_id: HIDDEN_ID })),
  );
  assert.equal(response.status, 404);
  assert.deepEqual(route.calls.mutations, []);
  assert.deepEqual(
    route.calls.queries.map((query) => query.table),
    ["stores"],
  );
});

test("routes no longer carry a code-level exclusion list", () => {
  for (const path of Object.values(ROUTES)) {
    const source = readFileSync(path, "utf8");
    assert.doesNotMatch(
      source,
      /store-publication|excludedStoreIds|isStorePublished/,
      path,
    );
  }
});

test("the migration hides rows from clients and blocks new favorites and reviews on them", () => {
  assert.match(
    MIGRATION,
    /drop policy "Enable read access for all users" on public\.stores;/,
  );
  assert.match(
    MIGRATION,
    /create policy stores_published_read on public\.stores\s+for select to anon, authenticated\s+using \(publication_status = 'published'\);/,
  );
  for (const table of ["favorites", "reviews"]) {
    assert.match(
      MIGRATION,
      new RegExp(
        `alter policy "Users can insert their own ${table}" on public\\.${table}[\\s\\S]*?s\\.publication_status = 'published'`,
      ),
    );
  }
  // Hidden rows need a reason; publishing clears it.
  assert.match(
    MIGRATION,
    /publication_status = 'hidden' and btrim\(coalesce\(publication_reason, ''\)\) <> ''/,
  );
  // Only the service role may call the unchecked entry point.
  assert.match(
    MIGRATION,
    /revoke execute on function public\.set_store_publication\(integer, text, text, text\[\], text\) from public, anon, authenticated;/,
  );
  assert.match(
    MIGRATION,
    /if not public\.is_admin\(\) then\s+raise exception 'administrator only'/,
  );
  // The audit tables are not readable by clients.
  for (const table of ["store_changes", "store_data_issues"]) {
    assert.match(
      MIGRATION,
      new RegExp(`alter table public\\.${table} enable row level security;`),
    );
    assert.match(
      MIGRATION,
      new RegExp(
        `revoke all privileges on table public\\.${table} from anon, authenticated;`,
      ),
    );
  }
});
