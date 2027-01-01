import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { NextRequest, NextResponse } from "next/server";
import ts from "typescript";
import * as apiResponse from "../lib/api-response";
import * as distance from "../lib/distance";
import * as storeReviewSummary from "../lib/store-review-summary";
import * as reviewSummary from "../lib/review-summary";
import { storeQuerySchema } from "../lib/store-query";
import * as validations from "../lib/validations";

type Handler = (request: NextRequest) => Promise<NextResponse>;
type RpcResult = { data: unknown; error: unknown };
type StoreQuery = Promise<{ data: unknown; error: unknown }> & {
  select: () => StoreQuery;
  or: (filter: string) => StoreQuery;
};
type TestStore = {
  id: number;
  name: string;
  address: string;
  position_lat: number;
  position_lng: number;
  categories: unknown;
  distance_km: number;
};

function store(id: number, overrides: Partial<TestStore> = {}): TestStore {
  return {
    id,
    name: "Zero 카페",
    address: "테스트 주소",
    position_lat: 0,
    position_lng: 0,
    categories: ["카페"],
    distance_km: 0,
    ...overrides,
  };
}

// 실제 라우트를 격리하여 로드합니다. DB, 쿠키, 네트워크는 접근하지 않습니다.
function loadRoute(
  path: string,
  options: {
    stores?: unknown;
    storeError?: unknown;
    summaries?: unknown;
    summaryError?: unknown;
    throwSummaryQuery?: boolean;
    throwStoreQuery?: boolean;
    combined?:
      RpcResult | "throw" | ((signal: AbortSignal) => Promise<RpcResult>);
    timer?: AbortController;
  } = {},
) {
  const calls = {
    clients: 0,
    rpc: [] as Array<{ name: string; args: unknown }>,
    tables: [] as string[],
    summaryBatches: [] as number[][],
    timeouts: [] as number[],
    search: "",
  };
  const timer = options.timer ?? new AbortController();
  const storeResult = {
    data: options.stores === undefined ? [] : options.stores,
    error: options.storeError ?? null,
  };
  const storeQuery: StoreQuery = Object.assign(Promise.resolve(storeResult), {
    select: (): StoreQuery => storeQuery,
    or: (filter: string): StoreQuery => {
      calls.search = filter;
      return storeQuery;
    },
  });
  const supabase = {
    rpc: (name: string, args: { p_store_ids: number[] }) => {
      if (name === "get_store_review_summaries") {
        const ids = [...args.p_store_ids];
        calls.summaryBatches.push(ids);
        return {
          abortSignal: async () => {
            if (options.throwSummaryQuery) {
              throw new Error("RPC unavailable");
            }
            const empty = ids.map((store_id) => ({
              store_id,
              review_count: 0,
              avg_rating: null,
            }));
            return {
              data: options.summaries === undefined ? empty : options.summaries,
              error: options.summaryError ?? null,
            };
          },
        };
      }
      // supabase-js sends JSON, so undefined arguments never reach the database.
      calls.rpc.push({ name, args: args && JSON.parse(JSON.stringify(args)) });
      if (name === "get_store_page_with_reviews") {
        const { combined } = options;
        return {
          abortSignal: async (signal: AbortSignal) => {
            if (combined === "throw") throw new Error("RPC unavailable");
            return typeof combined === "function" ? combined(signal) : combined;
          },
        };
      }
      if (options.throwStoreQuery) {
        throw new Error("Mock database failure");
      }
      return storeResult;
    },
    from: (table: string) => {
      calls.tables.push(table);
      if (options.throwStoreQuery) {
        throw new Error("Mock database failure");
      }
      if (table === "stores") {
        return storeQuery;
      }
      assert.fail(`Unexpected table: ${table}`);
    },
  };
  const dependencies: Record<string, unknown> = {
    "@/lib/api-response": apiResponse,
    "@/lib/distance": distance,
    "@/lib/store-review-summary": storeReviewSummary,
    "@/lib/review-summary": reviewSummary,
    "@/lib/store-query": { storeQuerySchema },
    ...(path === "app/api/stores/filter/route.ts"
      ? { "@/lib/validations": validations }
      : {}),
    "@/lib/supabase/server": {
      createServerSupabaseClient: async () => {
        calls.clients += 1;
        return supabase;
      },
    },
    "@/lib/stores": {
      mapStoreFromDb: (
        row: TestStore,
        storeDistance?: string | null,
        avgRating?: number,
        reviewCount?: number,
      ) => ({
        avgRating,
        reviewCount,
        id: row.id,
        name: row.name,
        address: row.address,
        categories: Array.isArray(row.categories)
          ? row.categories.map((item) =>
              typeof item === "string" ? item : item.category.name,
            )
          : [],
        distance: storeDistance ?? null,
      }),
    },
    "next/server": { NextResponse },
  };
  const exported: { GET?: Handler; POST?: Handler } = {};
  const compiled = ts.transpileModule(readFileSync(resolve(path), "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: path,
  }).outputText;
  runInNewContext(compiled, {
    exports: exported,
    process: {
      env: { STORE_PAGE_REVIEWS_RPC: options.combined ? "true" : undefined },
    },
    URL,
    AbortSignal: {
      any: (signals: AbortSignal[]) => AbortSignal.any(signals),
      timeout: (ms: number) => {
        calls.timeouts.push(ms);
        return timer.signal;
      },
    },
    console: { error: () => {} },
    require: (specifier: string) => {
      assert.ok(Object.hasOwn(dependencies, specifier), specifier);
      return dependencies[specifier];
    },
  });
  const handler = exported.GET ?? exported.POST;
  assert.ok(handler);
  return { handler, calls };
}

function getRequest(query: string, signal?: AbortSignal) {
  return new NextRequest(`http://localhost/api/stores?${query}`, { signal });
}

function postRequest(body: string) {
  return new NextRequest("http://localhost/api/stores/filter", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

test("GET rejects malformed, out-of-bounds and ambiguous parameters before DB access", async () => {
  const { handler, calls } = loadRoute("app/api/stores/route.ts");
  for (const query of [
    "lat=0",
    "lng=0",
    "lat=&lng=0",
    "lat=0&lng=",
    "lat=abc&lng=0",
    "lat=NaN&lng=0",
    "lat=Infinity&lng=0",
    "lat=1e309&lng=0",
    "lat=91&lng=0",
    "lat=-91&lng=0",
    "lat=0&lng=181",
    "lat=0&lng=-181",
    "lat=1junk&lng=0",
    "lat=0x10&lng=0",
    "lat=0&lat=1&lng=0",
    "radius=",
    "radius=0",
    "radius=-1",
    "radius=50.01",
    "radius=Infinity",
    "radius=5junk",
    "page=",
    "page=0",
    "page=-1",
    "page=1.5",
    "page=1junk",
    "page=10001",
    "page=9007199254740992",
    "page=1e3",
    "limit=0",
    "limit=-1",
    "limit=101",
    "limit=2.5",
    "limit=10junk",
    "limit=NaN",
    "minRating=NaN",
    "minRating=-1",
    "minRating=6",
    "minRating=4junk",
    "sort=unknown",
    "sort=default&sort=rating",
    "categories=",
    "categories=카페,,한식",
    "categories=%20",
    `categories=${"a".repeat(51)}`,
    `categories=${Array(21).fill("카페").join(",")}`,
    `query=${"a".repeat(101)}`,
    "query=a%00b",
    "unknown=1",
    "__proto__=1",
    "lat=bad&lng=0&minRating=4",
  ]) {
    const response = await handler(getRequest(query));
    assert.equal(response.status, 400, query);
    assert.equal((await response.json()).success, false, query);
  }
  assert.equal(calls.clients, 0);
  assert.deepEqual(calls.rpc, []);
});

test("POST rejects malformed JSON and invalid filters before DB access", async () => {
  const { handler, calls } = loadRoute("app/api/stores/filter/route.ts");
  for (const body of ["", "{", "null", "[]", "1", '"query"', "{}"]) {
    assert.equal((await handler(postRequest(body))).status, 400, body);
  }
  for (const body of [
    { latitude: 0 },
    { longitude: 0 },
    { latitude: null, longitude: 0 },
    { latitude: "0", longitude: 0 },
    { latitude: 91, longitude: 0 },
    { latitude: 0, longitude: -181 },
    { maxDistance: 0 },
    { maxDistance: 50.1 },
    { categories: "카페" },
    { categories: [""] },
    { categories: [" "] },
    { categories: [1] },
    { categories: ["a".repeat(51)] },
    { categories: Array(21).fill("카페") },
    { query: "a".repeat(101) },
    { query: "a\u0000b" },
    { minRating: -1 },
    { minRating: 6 },
    { minRating: "4" },
    { sort: "unknown" },
    { sort: null },
    { unknown: true },
    { page: 0 },
    { limit: 1000000 },
    { latitude: null, minRating: 4 },
  ]) {
    const response = await handler(postRequest(JSON.stringify(body)));
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((await response.json()).success, false);
  }
  assert.equal(calls.clients, 0);
  assert.deepEqual(calls.tables, []);
});

test("schemas reject non-finite numbers without converting missing or blank coordinates to zero", () => {
  for (const value of [NaN, Infinity, -Infinity]) {
    assert.equal(
      validations.storeFilterSchema.safeParse({ latitude: value, longitude: 0 })
        .success,
      false,
    );
    assert.equal(
      validations.storeFilterSchema.safeParse({ maxDistance: value }).success,
      false,
    );
    assert.equal(
      validations.radiusSearchSchema.safeParse({ lat: value, lng: 0 }).success,
      false,
    );
  }
  for (const value of [null, true, "", " ", "1junk"]) {
    assert.equal(
      validations.radiusSearchSchema.safeParse({ lat: value, lng: "0" })
        .success,
      false,
    );
  }
  assert.equal(
    validations.radiusSearchSchema.safeParse({ lng: "0" }).success,
    false,
  );
  assert.equal(
    validations.radiusSearchSchema.safeParse({ lat: 0, lng: 0, radius: 50000 })
      .success,
    true,
  );
  assert.equal(
    validations.storeQuerySchema.safeParse({
      lat: "-90",
      lng: "180",
      radius: "50",
      page: "10000",
      limit: "100",
    }).success,
    true,
  );
  assert.equal(
    validations.storeFilterSchema.safeParse({
      latitude: 90,
      longitude: -180,
      maxDistance: 50,
      categories: [],
    }).success,
    true,
  );
});

test("valid external-rating filters and sorts remain 503 before DB access", async () => {
  const get = loadRoute("app/api/stores/route.ts");
  const post = loadRoute("app/api/stores/filter/route.ts");
  for (const query of [
    "minRating=4",
    "sort=rating",
    "lat=0&lng=0&minRating=1",
  ]) {
    const response = await get.handler(getRequest(query));
    assert.equal(response.status, 503);
    assert.equal(
      (await response.json()).error.code,
      "EXTERNAL_RATINGS_UNAVAILABLE",
    );
  }
  for (const body of [{ minRating: 4 }, { sort: "rating" }]) {
    const response = await post.handler(postRequest(JSON.stringify(body)));
    assert.equal(response.status, 503);
    assert.equal(
      (await response.json()).error.code,
      "EXTERNAL_RATINGS_UNAVAILABLE",
    );
  }
  assert.equal(get.calls.clients, 0);
  assert.equal(post.calls.clients, 0);
});

test("search escaping keeps regex metacharacters, wildcards and filter syntax literal", () => {
  for (const query of [
    "100%_*",
    "a.b[c](d)+?^$|{x}\\",
    'a",address.not.is.null,or(name.eq."x',
    "카페:한식",
  ]) {
    const filter = validations.buildStoreSearchFilter(query);
    const parts = filter.match(
      /^name\.imatch\.("(?:\\.|[^"\\])*"),address\.imatch\.("(?:\\.|[^"\\])*")$/,
    );
    assert.ok(parts, filter);
    assert.equal(parts[1], parts[2]);
    const pattern = new RegExp(JSON.parse(parts[1]), "i");
    assert.equal(pattern.test(`prefix ${query} suffix`), true, query);
    assert.equal(pattern.test("unrelated cafe"), false, query);
  }
});

test("store list responses cannot share refreshed authentication cookies through a cache", async () => {
  for (const query of ["", "?lat=0&lng=0"]) {
    const { handler } = loadRoute("app/api/stores/route.ts", {
      stores: [store(1)],
    });
    const response = await handler(
      new NextRequest(`http://localhost/api/stores${query}`),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
});

test("GET accepts zero coordinates and sends the literal query and categories to the database", async () => {
  const query = "100%_*(안녕)";
  const { handler, calls } = loadRoute("app/api/stores/route.ts", {
    stores: [
      store(1, {
        name: `카페 ${query}`,
        categories: [{ category: { name: "카페" } }],
      }),
    ],
    summaries: [{ store_id: 1, review_count: 2, avg_rating: 4.5 }],
  });
  const response = await handler(
    getRequest(
      new URLSearchParams({
        lat: "0",
        lng: "0",
        radius: "50",
        categories: " 카페 ",
        query,
      }).toString(),
    ),
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(calls.rpc, [
    {
      name: "get_stores_within_radius",
      args: {
        user_lat: 0,
        user_lng: 0,
        radius_km: 50,
        category_names: ["카페"],
        search_query: query,
        page_limit: 21,
        page_offset: 0,
      },
    },
  ]);
  assert.deepEqual(calls.summaryBatches, [[1]]);
  assert.deepEqual(
    body.data.map((row: { id: number }) => row.id),
    [1],
  );
  assert.equal(body.data[0].distance, "0");
  assert.equal(body.data[0].avgRating, 4.5);
  assert.equal(body.data[0].reviewCount, 2);
});

test("GET without coordinates filters and pages the default recommendations in the database", async () => {
  const { handler, calls } = loadRoute("app/api/stores/route.ts", {
    stores: [store(2)],
  });
  const response = await handler(
    getRequest("categories=카페&query=zero&page=2&limit=1"),
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(calls.rpc, [
    {
      name: "get_default_recommended_stores",
      args: {
        category_names: ["카페"],
        search_query: "zero",
        page_limit: 2,
        page_offset: 1,
      },
    },
  ]);
  assert.deepEqual(
    body.data.map((row: { id: number }) => row.id),
    [2],
  );
  assert.deepEqual(calls.summaryBatches, [[2]]);
  assert.deepEqual(body.pagination, { page: 2, limit: 1, hasMore: false });
  assert.equal(body.data[0].reviewCount, 0);
  assert.equal(Object.hasOwn(body.data[0], "avgRating"), false);
});

test("GET reports another page from one extra row without returning or reviewing it", async () => {
  const { handler, calls } = loadRoute("app/api/stores/route.ts", {
    stores: [store(51), store(52), store(53)],
  });
  const response = await handler(getRequest("lat=0&lng=0&page=26&limit=2"));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(calls.rpc[0].args, {
    user_lat: 0,
    user_lng: 0,
    radius_km: 5,
    page_limit: 3,
    page_offset: 50,
  });
  assert.deepEqual(
    body.data.map((row: { id: number }) => row.id),
    [51, 52],
  );
  assert.deepEqual(calls.summaryBatches, [[51, 52]]);
  assert.deepEqual(calls.tables, []);
  assert.deepEqual(body.pagination, { page: 26, limit: 2, hasMore: true });
});

test("POST filters and sorts around zero coordinates without dropping zero distance or mutating rows", async () => {
  const query = '카페%,or(name.eq."x")';
  const stores = [
    store(1, { name: query, position_lng: 0.001 }),
    store(2, { name: query }),
    store(3, { name: query, position_lat: 1 }),
    store(4, { name: query, categories: ["한식"] }),
    store(5, { name: query, position_lat: NaN }),
  ];
  const { handler, calls } = loadRoute("app/api/stores/filter/route.ts", {
    stores,
  });
  const response = await handler(
    postRequest(
      JSON.stringify({
        latitude: 0,
        longitude: 0,
        maxDistance: 1,
        minRating: 0,
        categories: [" 카페 "],
        query,
        sort: "distance",
      }),
    ),
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(calls.search, validations.buildStoreSearchFilter(query));
  assert.deepEqual(calls.summaryBatches, [[2, 1]]);
  assert.deepEqual(calls.tables, ["stores"]);
  assert.deepEqual(
    body.data.map((row: { id: number }) => row.id),
    [2, 1],
  );
  assert.equal(body.data[0].distance, "0");
  assert.equal(body.data[1].distance, "0.11");
  assert.equal(
    stores.some((row) => Object.hasOwn(row, "distance")),
    false,
  );
});

test("distance-only POST filters retain the current no-coordinate behavior", async () => {
  const { handler } = loadRoute("app/api/stores/filter/route.ts", {
    stores: [store(1)],
  });
  const response = await handler(
    postRequest(JSON.stringify({ maxDistance: 3, sort: "distance" })),
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data[0].distance, null);
});

test("empty store results succeed while null results, DB errors and thrown failures return 500", async () => {
  for (const path of [
    "app/api/stores/route.ts",
    "app/api/stores/filter/route.ts",
  ]) {
    const request = () =>
      path.includes("/filter/")
        ? postRequest('{"query":"카페"}')
        : getRequest("lat=0&lng=0");
    const empty = loadRoute(path);
    const response = await empty.handler(request());
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, []);
    assert.deepEqual(empty.calls.summaryBatches, []);
    assert.equal(empty.calls.tables.includes("reviews"), false);
    for (const options of [
      { stores: null },
      {
        stores: [store(1)],
        storeError: { message: "private database details" },
      },
      { throwStoreQuery: true },
    ]) {
      const failure = loadRoute(path, options);
      const response = await failure.handler(request());
      const body = await response.json();
      assert.equal(response.status, 500);
      assert.equal(body.success, false);
      assert.equal(body.error.code, "database_error");
      assert.deepEqual(failure.calls.summaryBatches, []);
      assert.equal(Object.hasOwn(body.error, "details"), false);
    }
  }
});

for (const method of ["GET", "POST"]) {
  const path =
    method === "GET"
      ? "app/api/stores/route.ts"
      : "app/api/stores/filter/route.ts";
  const request = () =>
    method === "GET"
      ? getRequest("query=카페")
      : postRequest('{"query":"카페"}');

  test(`${method} attaches only confirmed stats by ID without altering order or cache policy`, async () => {
    const { handler, calls } = loadRoute(path, {
      stores: [store(4), store(1), store(3)],
      summaries: [
        { store_id: 1, review_count: 0, avg_rating: null },
        { store_id: 4, review_count: 10001, avg_rating: 4.6 },
      ],
    });
    const response = await handler(request());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const { data } = await response.json();
    assert.deepEqual(
      data.map((row: TestStore) => row.id),
      [4, 1, 3],
    );
    assert.equal(data[0].avgRating, 4.6);
    assert.equal(data[0].reviewCount, 10001);
    assert.equal(data[1].reviewCount, 0);
    assert.equal(Object.hasOwn(data[1], "avgRating"), false);
    assert.equal(Object.hasOwn(data[2], "reviewCount"), false);
    assert.equal(Object.hasOwn(data[2], "avgRating"), false);
    assert.equal(calls.clients, 1);
    assert.deepEqual(calls.summaryBatches, [[4, 1, 3]]);
    assert.equal(calls.tables.includes("reviews"), false);
  });

  test(`${method} keeps stores without inventing counts or falling back to raw reviews on RPC failure`, async () => {
    for (const options of [
      {
        summaries: [{ store_id: 1, review_count: 1, avg_rating: 5 }],
        summaryError: { code: "42501" },
      },
      { summaries: null },
      { summaries: [] },
      { summaries: [{ store_id: 1, review_count: 1, avg_rating: NaN }] },
      { throwSummaryQuery: true },
    ]) {
      const { handler, calls } = loadRoute(path, {
        stores: [store(1)],
        ...options,
      });
      const response = await handler(request());
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.equal(Object.hasOwn(body.data[0], "avgRating"), false);
      assert.equal(Object.hasOwn(body.data[0], "reviewCount"), false);
      assert.deepEqual(calls.summaryBatches, [[1]]);
      assert.equal(calls.tables.includes("reviews"), false);
    }
  });
}

test("POST batches only retained store IDs even with more than one page of search results", async () => {
  const ids = Array.from({ length: 201 }, (_, index) => index + 1);
  const { handler, calls } = loadRoute("app/api/stores/filter/route.ts", {
    stores: [
      ...ids.map((id) => store(id)),
      store(202, { categories: ["한식"] }),
    ],
  });
  const response = await handler(postRequest('{"categories":["카페"]}'));
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.deepEqual(
    data.map((row: TestStore) => row.id),
    ids,
  );
  assert.equal(data[200].reviewCount, 0);
  assert.deepEqual(calls.summaryBatches, [
    ids.slice(0, 100),
    ids.slice(100, 200),
    [201],
  ]);
  assert.deepEqual(calls.tables, ["stores"]);
});

test("combined pages use one RPC and preserve pagination, filters and review rounding", async () => {
  const { handler, calls } = loadRoute("app/api/stores/route.ts", {
    combined: {
      data: [
        { store: store(5), review_count: 3, rating_sum: 8 },
        { store: store(3), review_count: 0, rating_sum: null },
        { store: store(2), review_count: null, rating_sum: null },
      ],
      error: null,
    },
  });
  const response = await handler(
    getRequest(
      "lat=0&lng=0&radius=10&query=강남&categories=고기&page=2&limit=2",
    ),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const body = await response.json();
  assert.deepEqual(calls.rpc, [
    {
      name: "get_store_page_with_reviews",
      args: {
        user_lat: 0,
        user_lng: 0,
        radius_km: 10,
        category_names: ["고기"],
        search_query: "강남",
        page_limit: 3,
        page_offset: 2,
      },
    },
  ]);
  assert.deepEqual(calls.tables, []);
  assert.deepEqual(body.pagination, { page: 2, limit: 2, hasMore: true });
  assert.deepEqual(
    body.data.map((s: TestStore) => s.id),
    [5, 3],
  );
  assert.equal(body.data[0].avgRating, 2.7);
  assert.equal(body.data[0].reviewCount, 3);
  assert.equal(body.data[1].reviewCount, 0);
  assert.equal(Object.hasOwn(body.data[1], "avgRating"), false);
  assert.equal(Object.hasOwn(body.data[0], "rating_sum"), false);
});

test("combined default search does not send coordinates or repeat an empty query", async () => {
  const { handler, calls } = loadRoute("app/api/stores/route.ts", {
    combined: { data: [], error: null },
  });
  const body = await (await handler(getRequest("query=zero"))).json();
  assert.deepEqual(body.data, []);
  assert.deepEqual(calls.rpc, [
    {
      name: "get_store_page_with_reviews",
      args: { search_query: "zero", page_limit: 21, page_offset: 0 },
    },
  ]);
  assert.deepEqual(calls.tables, []);
});

test("an absent, malformed or failing RPC falls back under the same session", async () => {
  for (const combined of [
    { data: null, error: { code: "PGRST202" } },
    { data: [{}], error: null },
    { data: null, error: null },
    "throw" as const,
  ]) {
    const { handler, calls } = loadRoute("app/api/stores/route.ts", {
      combined,
      stores: [store(1)],
      summaries: [{ store_id: 1, review_count: 1, avg_rating: 4 }],
    });
    const response = await handler(getRequest("lat=0&lng=0"));
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(calls.clients, 1);
    assert.deepEqual(
      calls.rpc.map((r) => r.name),
      ["get_store_page_with_reviews", "get_stores_within_radius"],
    );
    assert.deepEqual(calls.rpc[0].args, calls.rpc[1].args);
    assert.deepEqual(calls.summaryBatches, [[1]]);
    assert.deepEqual(calls.tables, []);
    assert.equal(body.data[0].avgRating, 4);
  }
});

// supabase-js resolves an aborted request with an error that has no code.
function resolveOnAbort(signal: AbortSignal) {
  return new Promise<RpcResult>((resolve) => {
    signal.addEventListener("abort", () =>
      resolve({ data: null, error: { code: "" } }),
    );
  });
}

function rejectOnAbort(signal: AbortSignal) {
  return new Promise<RpcResult>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  });
}

test("a combined page over its 4 second budget is cancelled and falls back", async () => {
  for (const combined of [resolveOnAbort, rejectOnAbort]) {
    const timer = new AbortController();
    const { handler, calls } = loadRoute("app/api/stores/route.ts", {
      combined,
      timer,
      stores: [store(1)],
      summaries: [{ store_id: 1, review_count: 1, avg_rating: 4 }],
    });
    const pending = handler(getRequest("lat=0&lng=0"));
    await nextTurn();
    assert.deepEqual(calls.timeouts, [4000]);
    assert.deepEqual(
      calls.rpc.map((r) => r.name),
      ["get_store_page_with_reviews"],
    );

    timer.abort();
    const response = await pending;
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(
      calls.rpc.map((r) => r.name),
      ["get_store_page_with_reviews", "get_stores_within_radius"],
    );
    assert.deepEqual(calls.rpc[0].args, calls.rpc[1].args);
    assert.equal(body.data[0].avgRating, 4);
  }
});

test("a request cancelled during the combined page starts no other query", async () => {
  for (const combined of [resolveOnAbort, rejectOnAbort]) {
    const client = new AbortController();
    const { handler, calls } = loadRoute("app/api/stores/route.ts", {
      combined,
      stores: [store(1)],
    });
    const pending = handler(getRequest("lat=0&lng=0", client.signal));
    await nextTurn();
    client.abort();
    const response = await pending;
    assert.equal(response.status, 499);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(
      calls.rpc.map((r) => r.name),
      ["get_store_page_with_reviews"],
    );
    assert.deepEqual(calls.summaryBatches, []);
  }
});

test("a cancelled request keeps the previous behavior while the combined page is off", async () => {
  const { handler, calls } = loadRoute("app/api/stores/route.ts", {
    stores: [store(1)],
  });
  const response = await handler(
    getRequest("lat=0&lng=0", AbortSignal.abort()),
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(
    calls.rpc.map((r) => r.name),
    ["get_stores_within_radius"],
  );
  assert.deepEqual(calls.timeouts, []);
  assert.equal(body.data[0].id, 1);
});

test("review failures omit statistics and store failures stay private on fallback", async () => {
  const error = { code: "42501", message: "private" };
  const options = {
    combined: {
      data: [{ store: store(9), review_count: 1, rating_sum: 4 }],
      error,
    },
    stores: [store(1)],
    summaries: [{ store_id: 1, review_count: 1, avg_rating: 5 }],
    summaryError: error,
  };
  const ok = loadRoute("app/api/stores/route.ts", options);
  const response = await ok.handler(getRequest(""));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.data[0].id, 1);
  assert.equal(Object.hasOwn(body.data[0], "reviewCount"), false);
  assert.equal(Object.hasOwn(body.data[0], "avgRating"), false);
  assert.equal(ok.calls.rpc[1].name, "get_default_recommended_stores");
  const failed = loadRoute("app/api/stores/route.ts", {
    ...options,
    storeError: error,
  });
  const failure = await failed.handler(getRequest(""));
  assert.equal(failure.status, 500);
  assert.doesNotMatch(await failure.text(), /private|42501/);
});
