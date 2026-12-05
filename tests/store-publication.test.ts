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
import * as publication from "../lib/store-publication";
import * as validations from "../lib/validations";

const REVIEWED_EXCLUSIONS = [
  1848, 1849, 1854, 1856, 1858, 1859, 1860, 1862, 1870, 1872, 1876, 1878, 1881, 1885,
  1895, 1908, 1911, 1913, 1917, 1922, 1924, 1926, 1938, 1941, 1944, 1945, 1955, 1956, 1960,
  1961, 1962, 1963, 1965, 1967, 1968, 1976, 1984, 1995, 1998, 2002, 2005, 2010,
  2014, 2015, 2020, 2026, 2036, 2041, 2054, 2057, 2070, 2080, 2084, 2085, 2087, 2088, 2089, 2090,
  2094, 2097, 2103, 2107, 2111, 2112, 2113, 2120, 2123, 2127, 2129, 2131, 2132, 2137, 2139, 2140, 2142,
  2147, 2148, 2149, 2155, 2158, 2159, 2162, 2163, 2164, 2165, 2166, 2169, 2175, 2177,
  2178, 2188, 2189, 2193, 2194, 2199, 2201, 2206, 2207, 2212, 2215, 2221, 2225,
  2229, 2239, 2240, 2243, 2249, 2250, 2256, 2257, 2259, 2263, 2270, 2271, 2275, 2279,
  2281, 2283, 2298,
];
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
  stores?: Row[];
  store?: Row | null;
  reviews?: Row[];
  favorites?: Row[];
  existingReview?: Row | null;
  user?: { id: string } | null;
  allowReviewDelete?: boolean;
  allowUpload?: boolean;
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

// Execute the production handlers with real validation and publication policy.
// Only identity, database, storage, and presentation mapping are isolated.
function loadRoute(path: string, options: Options = {}) {
  const calls = {
    clients: 0,
    auth: 0,
    rpc: [] as { name: string; args: unknown }[],
    queries: [] as Query[],
    mutations: [] as { table: string; operation: string }[],
    buckets: [] as string[],
    uploads: [] as string[],
    errors: [] as unknown[][],
  };
  function result(query: Query, single: boolean) {
    if (query.operation === "delete") {
      assert.equal(query.table, "reviews");
      return { data: options.existingReview ?? null, error: null };
    }
    switch (query.table) {
      case "stores":
        return {
          data: options.store === undefined ? store(VISIBLE_ID) : options.store,
          error: null,
        };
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
        return { data: options.favorites ?? [], error: null };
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
    async rpc(name: string, args?: unknown) {
      calls.rpc.push({ name, args: structuredClone(args) });
      return { data: options.stores ?? [], error: null };
    },
    from(table: string) {
      const query: Query = { table, operation: "select", filters: [] };
      calls.queries.push(query);
      function filter(column: string, operator: string, value: unknown) {
        query.filters.push({ column, operator, value: structuredClone(value) });
        return builder;
      }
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
        single: async () => result(query, true),
        maybeSingle: async () => result(query, true),
        then(
          resolveResult: (value: unknown) => unknown,
          rejectResult: (error: unknown) => unknown,
        ) {
          return Promise.resolve(result(query, false)).then(
            resolveResult,
            rejectResult,
          );
        },
      };
      return builder;
    },
    storage: {
      from(bucket: string) {
        calls.buckets.push(bucket);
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
    "@/lib/store-publication": publication,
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

function request(path: string, method = "GET", body?: string) {
  return new NextRequest(`https://refill.example${path}`, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body }),
  });
}

function assertUntouched(calls: ReturnType<typeof loadRoute>["calls"]) {
  assert.equal(calls.clients, 0);
  assert.equal(calls.auth, 0);
  assert.deepEqual(calls.queries, []);
  assert.deepEqual(calls.rpc, []);
  assert.deepEqual(calls.buckets, []);
  assert.deepEqual(calls.uploads, []);
  assert.deepEqual(calls.mutations, []);
  assert.deepEqual(calls.errors, []);
}

test("publication policy excludes exactly the reviewed IDs, not adjacent stores", () => {
  assert.deepEqual(publication.excludedStoreIds, REVIEWED_EXCLUSIONS);
  const excluded = new Set(REVIEWED_EXCLUSIONS);
  for (let id = 1; id <= 2300; id++) {
    assert.equal(
      publication.isStorePublished(id),
      !excluded.has(id),
      String(id),
    );
  }
  assert.equal(publication.isStorePublished(Number.MAX_SAFE_INTEGER), true);
  for (const id of [
    0,
    -1,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.equal(publication.isStorePublished(id), false, String(id));
  }
});

test("both stores GET RPC paths exclude hidden rows before pagination, totals, and review lookup", async () => {
  const rows = freeze([
    store(HIDDEN_ID),
    store(VISIBLE_ID),
    ...REVIEWED_EXCLUSIONS.slice(1).map(store),
    store(1851),
    store(1852),
  ]);
  const before = structuredClone(rows);
  for (const location of ["", "&lat=37.5&lng=127&radius=5"]) {
    for (const page of [1, 2, 3]) {
      const route = loadRoute(ROUTES.list, { stores: rows });
      const { response, body } = await route.invoke(
        "GET",
        request(`/api/stores?page=${page}&limit=2${location}`),
      );
      const ids = page === 1 ? [VISIBLE_ID, 1851] : page === 2 ? [1852] : [];
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      assert.deepEqual(
        body.data.map((row: Row) => row.id),
        ids,
      );
      assert.deepEqual(body.pagination, {
        page,
        limit: 2,
        total: 3,
        hasMore: page === 1,
        totalPages: 2,
      });
      assert.equal(
        route.calls.rpc[0].name,
        location
          ? "get_stores_within_radius"
          : "get_default_recommended_stores",
      );
      assert.deepEqual(
        route.calls.queries.flatMap((query) =>
          query.filters
            .filter((filter) => filter.operator === "in")
            .map((filter) => filter.value),
        ),
        ids.length ? [ids] : [],
      );
      assert.deepEqual(route.calls.mutations, []);
      assert.deepEqual(route.calls.errors, []);
    }
  }
  assert.deepEqual(rows, before);
});

test("an all-hidden result has zero public stores and performs no review reads", async () => {
  const route = loadRoute(ROUTES.list, {
    stores: REVIEWED_EXCLUSIONS.map(store),
  });
  const { response, body } = await route.invoke("GET", request("/api/stores"));
  assert.equal(response.status, 200);
  assert.deepEqual(body.data, []);
  assert.equal(body.pagination.total, 0);
  assert.equal(body.pagination.totalPages, 0);
  assert.equal(body.pagination.hasMore, false);
  assert.deepEqual(route.calls.queries, []);
});

test("every hidden detail is a noncached 404 before Supabase initialization", async () => {
  const route = loadRoute(ROUTES.detail);
  for (const id of REVIEWED_EXCLUSIONS) {
    const { response, body } = await route.invoke(
      "GET",
      request(`/api/stores/${id}`),
      String(id),
    );
    assert.equal(response.status, 404, String(id));
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(body.error.code, "store_not_found");
    assert.equal(Object.hasOwn(body, "data"), false);
  }
  assertUntouched(route.calls);
});

test("visible store details and review GET retain their normal read behavior", async () => {
  for (const path of [ROUTES.detail, ROUTES.reviews]) {
    const route = loadRoute(path);
    const { response, body } = await route.invoke(
      "GET",
      request(`/api/stores/${VISIBLE_ID}`),
    );
    assert.equal(response.status, 200);
    if (path === ROUTES.detail) {
      assert.equal(body.data.id, VISIBLE_ID);
    } else {
      assert.deepEqual(body.reviews, []);
      assert.equal(body.totalReviews, 0);
    }
    assert.equal(route.calls.clients, 1);
    assert.ok(
      route.calls.queries.some(
        (query) =>
          query.table === "reviews" &&
          query.filters.some(
            (filter) =>
              filter.column === "store_id" && filter.value === VISIBLE_ID,
          ),
      ),
    );
    assert.deepEqual(route.calls.mutations, []);
    assert.deepEqual(route.calls.errors, []);
  }
});

test("hidden review GET and POST stop before auth, body reads, or database access", async () => {
  const route = loadRoute(ROUTES.reviews);
  for (const id of REVIEWED_EXCLUSIONS) {
    for (const method of ["GET", "POST"]) {
      const req = request(
        `/api/stores/${id}/reviews`,
        method,
        method === "POST" ? "not valid JSON" : undefined,
      );
      const { response, body } = await route.invoke(method, req, String(id));
      assert.equal(response.status, 404, `${method} ${id}`);
      assert.equal(typeof body.error, "string");
      assert.equal(req.bodyUsed, false);
    }
  }
  assertUntouched(route.calls);
});

test("review and image guards reject malformed IDs as 400 before publication lookup effects", async () => {
  for (const [path, methods] of [
    [ROUTES.reviews, ["GET", "POST", "DELETE"]],
    [ROUTES.upload, ["POST"]],
  ] as const) {
    const route = loadRoute(path);
    for (const id of [
      "0",
      "-1",
      "01",
      "1.5",
      "1e3",
      "1848junk",
      " 1848",
      "NaN",
      "9007199254740992",
    ]) {
      for (const method of methods) {
        const req = request(
          "/api/stores/invalid",
          method,
          method === "POST" ? "invalid body" : undefined,
        );
        assert.equal(
          (await route.invoke(method, req, id)).response.status,
          400,
          `${method} ${id}`,
        );
        assert.equal(req.bodyUsed, false);
      }
    }
    assertUntouched(route.calls);
  }
});

test("hidden image POST never consumes the upload or touches storage", async () => {
  const route = loadRoute(ROUTES.upload);
  for (const id of REVIEWED_EXCLUSIONS) {
    const req = request(
      `/api/stores/${id}/upload`,
      "POST",
      "invalid multipart body",
    );
    assert.equal(
      (await route.invoke("POST", req, String(id))).response.status,
      404,
      String(id),
    );
    assert.equal(req.bodyUsed, false);
  }
  assertUntouched(route.calls);
});

test("visible image POST still authenticates, validates, and uploads to the exact store path", async () => {
  const route = loadRoute(ROUTES.upload, { allowUpload: true });
  const formData = new FormData();
  formData.append(
    "file",
    new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], {
      type: "image/jpeg",
    }),
    "store.jpg",
  );
  const req = new NextRequest(
    `https://refill.example/api/stores/${VISIBLE_ID}/upload`,
    { method: "POST", body: formData },
  );
  const { response, body } = await route.invoke("POST", req);
  assert.equal(response.status, 200);
  assert.equal(route.calls.auth, 1);
  assert.deepEqual(route.calls.uploads, [
    `${VISIBLE_ID}/11111111-1111-4111-8111-111111111111.jpg`,
  ]);
  assert.equal(
    body.url,
    `https://media.example.test/store-images/${route.calls.uploads[0]}`,
  );
  assert.deepEqual(route.calls.queries[0].filters, [
    { column: "id", operator: "eq", value: VISIBLE_ID },
  ]);
  assert.deepEqual(route.calls.mutations, []);
  assert.deepEqual(route.calls.errors, []);
});

test("hidden stores still permit authenticated deletion of only the user's exact own review", async () => {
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
  const mutation = route.calls.queries.find(
    (query) => query.operation === "delete",
  );
  assert.deepEqual(mutation?.filters, [
    { column: "id", operator: "eq", value: existingReview.id },
    { column: "user_id", operator: "eq", value: USER_ID },
    { column: "store_id", operator: "eq", value: HIDDEN_ID },
    { column: "updated_at", operator: "eq", value: existingReview.updated_at },
  ]);
  assert.deepEqual(route.calls.uploads, []);
  assert.deepEqual(route.calls.errors, []);
  const anonymous = loadRoute(ROUTES.reviews, { user: null });
  assert.equal(
    (
      await anonymous.invoke(
        "DELETE",
        request(`/api/stores/${HIDDEN_ID}/reviews`, "DELETE"),
        String(HIDDEN_ID),
      )
    ).response.status,
    401,
  );
  assert.deepEqual(anonymous.calls.queries, []);
  assert.deepEqual(anonymous.calls.mutations, []);
});

test("favorites GET hides excluded stores without changing either stored favorite", async () => {
  const favorites = freeze([
    {
      id: 1,
      store_id: HIDDEN_ID,
      created_at: "2026-01-02T00:00:00Z",
      stores: store(HIDDEN_ID),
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
  for (let attempt = 0; attempt < 2; attempt++) {
    const { response, body } = await route.invoke(
      "GET",
      request("/api/favorites"),
    );
    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.deepEqual(body.data, [before[1]]);
    assert.deepEqual(favorites, before);
  }
  assert.ok(
    route.calls.queries.every(
      (query) => query.table === "favorites" && query.operation === "select",
    ),
  );
  assert.ok(
    route.calls.queries.every((query) =>
      query.filters.some(
        (filter) => filter.column === "user_id" && filter.value === USER_ID,
      ),
    ),
  );
  assert.deepEqual(route.calls.mutations, []);
  assert.deepEqual(route.calls.buckets, []);
  assert.deepEqual(route.calls.errors, []);
});
