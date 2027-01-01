import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import ts from "typescript";
import * as favoriteQuery from "../lib/favorite-query";
import * as validations from "../lib/validations";
import type { Database } from "../types/supabase";

const routeCode = ts.transpileModule(
  readFileSync("app/api/favorites/route.ts", "utf8"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  },
).outputText;

type Method = "GET" | "POST" | "DELETE";
type Route = (request: NextRequest) => Promise<NextResponse>;

function setup({
  userId = "A",
  favorites = [],
  summaries = [],
}: {
  userId?: string | null;
  favorites?: Array<{ id: number; stores: unknown }> | null;
  summaries?: unknown[] | null;
} = {}) {
  const reads: URLSearchParams[] = [];
  const batches: number[][] = [];
  const methods: string[] = [];
  // Exercise the installed SDK's query builder without any network traffic.
  const client = createClient<Database>("https://test.invalid", "test-key", {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const params = url.searchParams;
        if (url.pathname === "/rest/v1/favorites") {
          methods.push(init?.method ?? "GET");
          reads.push(params);
          if (init?.method === "DELETE") {
            return new Response(null, { status: 204 });
          }
          if (!favorites) {
            return Response.json({ code: "42501" }, { status: 403 });
          }
          const before = Number(params.get("id")?.slice(3) ?? Infinity);
          return Response.json(
            favorites
              .filter((row) => row.id < before)
              .slice(0, Number(params.get("limit") ?? 1000)),
          );
        }
        assert.equal(url.pathname, "/rest/v1/rpc/get_store_review_summaries");
        batches.push(JSON.parse(String(init?.body)).p_store_ids);
        return summaries
          ? Response.json(summaries)
          : Response.json({ code: "42501" }, { status: 403 });
      },
    },
  });
  const deps: Record<string, unknown> = {
    "next/server": { NextResponse },
    "@/lib/favorite-query": favoriteQuery,
    "@/lib/validations": validations,
    "@/lib/store-visibility": {},
    "@/lib/supabase/server": {
      createRouteHandlerSupabaseClient: () => ({
        auth: {
          getUser: async () => ({
            data: { user: userId ? { id: userId } : null },
            error: null,
          }),
        },
        from: client.from.bind(client),
        rpc: client.rpc.bind(client),
      }),
    },
  };
  const routes = {} as Record<Method, Route>;
  runInNewContext(routeCode, {
    exports: routes,
    require: (key: string) => deps[key],
    URL,
    console: { error() {} },
  });
  async function request(
    query: string,
    owner?: string,
    method: Method = "GET",
  ) {
    const result = await routes[method](
      new NextRequest("https://test.invalid/api/favorites" + query, {
        method,
        headers: owner ? { "X-Favorites-Owner": owner } : {},
      }),
    );
    assert.equal(result.headers.get("cache-control"), "private, no-store");
    return { status: result.status, body: await result.json() };
  }
  return { reads, batches, methods, request };
}

const hours = {
  days: Array.from({ length: 7 }, () => ({ status: "closed" })),
  note: null,
};
const menu = {
  name: "Lunch",
  type: "regular",
  order: 1,
  price: "10000",
  price_numeric: 10000,
  is_recommended: false,
};
function favorite(id: number) {
  const store_id = id + 100;
  return {
    id,
    store_id,
    created_at: "2026-01-01",
    stores: {
      id: store_id,
      name: "Store " + store_id,
      address: "Address",
      position_lat: 37,
      position_lng: 127,
      position_x: 0,
      position_y: 0,
      naver_rating: 4.1,
      kakao_rating: 3.9,
      naver_place_id: "n1",
      kakao_place_id: "k1",
      business_hours: hours,
      refill_items: [menu],
      image_urls: ["store.jpg"],
      phone_number: "123",
      categories: [{ category: { name: "Lunch" } }],
    },
  };
}

test("legacy favorites preserve their nested shape and skip reviews", async () => {
  const row = favorite(2);
  const { request, reads, batches } = setup({
    favorites: [row, { ...favorite(1), stores: null }],
  });
  assert.deepEqual(await request(""), {
    status: 200,
    body: { success: true, data: [row] },
  });
  assert.equal(reads[0].get("order"), "created_at.desc");
  assert.equal(reads[0].get("user_id"), "eq.A");
  assert.deepEqual(batches, []);
});

test("authentication precedes query validation and stale tabs cannot read, save or delete", async () => {
  const guest = setup({ userId: null });
  const loggedIn = setup();
  for (const method of ["GET", "POST", "DELETE"] as const) {
    assert.equal(
      (await guest.request("?view=unknown", "B", method)).status,
      401,
    );
    assert.equal(
      (await loggedIn.request("?view=unknown", "B", method)).status,
      403,
    );
  }
  assert.deepEqual(guest.reads, []);
  assert.deepEqual(loggedIn.reads, []);
});

test("bad or duplicated view, limit and cursor values are rejected before a read", async () => {
  const { request, reads } = setup();
  for (const query of [
    "view=",
    "view=all",
    "view=ids&view=ids",
    "view=cards&limit=101",
    "view=ids&limit=1000",
    "view=ids&limit=1&limit=2",
    "view=cards&before=1&before=2",
    "view=cards&before=2147483648",
    ...["", "0", "-1", "1.5", "1e2", "3x", "%201"].flatMap((value) => [
      "view=ids&before=" + value,
      "view=cards&limit=" + value,
    ]),
  ]) {
    assert.equal((await request("?" + query)).status, 400, query);
  }
  assert.deepEqual(reads, []);
});

test("heart IDs page beyond 1000 saves with minimal columns and no review calls", async () => {
  const { request, reads, batches } = setup({
    favorites: Array.from({ length: 1001 }, (_, i) => favorite(1001 - i)),
  });
  const { body } = await request("?view=ids&user_id=B", "A");
  assert.equal(body.data.length, 999);
  assert.equal(body.nextCursor, 3);
  assert.deepEqual(body.data[998], { store_id: 103 });
  const second = await request("?view=ids&before=3", "A");
  assert.deepEqual(second.body, {
    success: true,
    data: [{ store_id: 102 }, { store_id: 101 }],
    nextCursor: null,
  });
  assert.equal(reads.length, 2);
  assert.equal(reads[1].get("id"), "lt.3");
  for (const read of reads) {
    assert.equal(read.get("select"), "id,store_id,stores!inner(id)");
    assert.equal(read.get("order"), "id.desc");
    assert.equal(read.get("user_id"), "eq.A");
    assert.equal(read.get("stores.publication_status"), "eq.published");
    assert.equal(read.get("limit"), "1000");
  }
  assert.deepEqual(batches, []);
});

test("cards join only the current page to a single review batch by store ID", async () => {
  const { request, reads, batches } = setup({
    favorites: [
      favorite(6),
      { ...favorite(5), stores: null },
      favorite(4),
      favorite(3),
      favorite(2),
      favorite(1),
    ],
    summaries: [
      { store_id: 104, review_count: 0, avg_rating: null },
      { store_id: 106, review_count: 10001, avg_rating: 4.6 },
      { store_id: 102, review_count: 0, avg_rating: 3 },
    ],
  });
  const { body, status } = await request("?view=cards&limit=5", "A");
  assert.equal(status, 200);
  assert.equal(body.nextCursor, 2);
  assert.equal(body.data.length, 4);
  const [first, empty, missing, invalid] = body.data;
  assert.equal(first.id, 106);
  assert.equal(first.reviewCount, 10001);
  assert.equal(first.avgRating, 4.6);
  assert.equal(first.rating.naver.score, 4.1);
  assert.equal(first.rating.kakao.score, 3.9);
  assert.deepEqual(first.imageUrls, ["store.jpg"]);
  assert.deepEqual(first.categories, ["Lunch"]);
  assert.deepEqual(first.refillItems, [menu]);
  assert.deepEqual(first.businessHours, hours);
  assert.equal(empty.reviewCount, 0);
  assert.equal("avgRating" in empty, false);
  for (const row of [missing, invalid]) {
    assert.equal("reviewCount" in row, false);
    assert.equal("avgRating" in row, false);
  }
  assert.equal(reads.length, 1);
  assert.equal(reads[0].get("user_id"), "eq.A");
  assert.equal(reads[0].get("stores.publication_status"), "eq.published");
  assert.match(reads[0].get("select") ?? "", /stores!inner\(id,name,address/);
  assert.equal(reads[0].get("limit"), "6");
  assert.deepEqual(batches, [[106, 104, 103, 102]]);
});

test("100-card pages exclude lookahead from the RPC and resume at the favorite ID", async () => {
  const { request, batches } = setup({
    favorites: Array.from({ length: 101 }, (_, i) => favorite(101 - i)),
  });
  const first = await request("?view=cards");
  assert.equal(first.body.data.length, 100);
  assert.equal(first.body.nextCursor, 2);
  assert.equal(batches[0].length, 100);
  assert.equal(batches[0].includes(101), false);
  const second = await request("?view=cards&before=2");
  assert.equal(second.body.nextCursor, null);
  assert.equal(second.body.data[0].id, 101);
  assert.equal(batches.length, 2);
  assert.deepEqual(batches[1], [101]);
});

test("empty or hidden favorites skip the RPC, primary read errors fail the request", async () => {
  for (const favorites of [[], [{ ...favorite(1), stores: null }]]) {
    const empty = setup({ favorites });
    for (const view of ["cards", "ids"]) {
      assert.deepEqual((await empty.request("?view=" + view)).body, {
        success: true,
        data: [],
        nextCursor: null,
      });
    }
    assert.deepEqual(empty.batches, []);
  }
  const failed = setup({ favorites: null });
  assert.equal((await failed.request("?view=cards")).status, 500);
  assert.deepEqual(failed.batches, []);
});

test("an unavailable summary does not remove a card or invent a zero", async () => {
  const { request, batches } = setup({
    favorites: [favorite(1)],
    summaries: null,
  });
  const { status, body } = await request("?view=cards");
  assert.equal(status, 200);
  assert.deepEqual(batches, [[101]]);
  assert.equal(body.data[0].id, 101);
  assert.equal("reviewCount" in body.data[0], false);
  assert.equal("avgRating" in body.data[0], false);
});

test("a stale delete is idempotent and targets only the authenticated user's store", async () => {
  const { request, reads, batches, methods } = setup();
  assert.equal(methods.length, 0);
  const result = await request("?store_id=4&user_id=B", "A", "DELETE");
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.deepEqual(methods, ["DELETE"]);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].get("user_id"), "eq.A");
  assert.equal(reads[0].get("store_id"), "eq.4");
  assert.deepEqual(batches, []);
});
