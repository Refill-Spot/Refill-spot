import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { NextRequest, NextResponse } from "next/server";
import ts from "typescript";
import * as reviewContract from "../lib/review-contract";
import * as reviewImages from "../lib/review-images";
import * as storeVisibility from "../lib/store-visibility";

const USER_ID = "12345678-1234-4234-9234-123456789abc";
const OTHER_USER_ID = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const BUCKET_URL =
  "https://example.supabase.co/storage/v1/object/public/custom-review-images";
const FILE_A = "11111111-1111-4111-8111-111111111111.jpg";
const FILE_B = "22222222-2222-4222-9222-222222222222.png";
const IMAGE_A = `${BUCKET_URL}/${USER_ID}/${FILE_A}`;
const IMAGE_B = `${BUCKET_URL}/${USER_ID}/${FILE_B}`;
const LEGACY_IMAGE = `${BUCKET_URL}/${USER_ID}/prior-photo.jpeg`;
const OTHER_IMAGE = `${BUCKET_URL}/${OTHER_USER_ID}/${FILE_A}`;
const EXTERNAL_IMAGE = "https://external.example/photo.jpg";
const PAYLOAD = { rating: 4.5, content: "리뷰 내용", imageUrls: [IMAGE_A] };

test("managed image names retain exact owner, bucket and URL boundaries", () => {
  const managed = `${BUCKET_URL}/${USER_ID}/managed-${FILE_A}`;
  assert.equal(
    reviewImages.getOwnedReviewImagePath(managed, USER_ID, BUCKET_URL),
    `${USER_ID}/managed-${FILE_A}`,
  );
  for (const invalid of [
    managed.replace(USER_ID, OTHER_USER_ID),
    managed.replace("managed-", "%6danaged-"),
    `${managed}?download=1`,
    `${managed}#fragment`,
    managed.replace("managed-", "managed-not-a-uuid-"),
    managed.replace(BUCKET_URL, "https://external.example"),
  ]) {
    assert.equal(
      reviewImages.getOwnedReviewImagePath(invalid, USER_ID, BUCKET_URL),
      null,
    );
  }
});

type Method = "POST" | "GET" | "DELETE";
type Review = {
  id: number;
  user_id: string;
  store_id: number;
  rating: number;
  content: string;
  created_at: string;
  updated_at: string;
  image_urls: string[];
  detailed_ratings?: Record<string, number>;
  profiles: { username: string; avatar_url: string | null } | null;
};
type Query = {
  table: string;
  operation: "select" | "insert" | "update" | "delete";
  selection?: string;
  filters: [string, unknown][];
  values?: Record<string, unknown>;
  ordering?: [string, unknown];
  limit?: number;
};
type Result = { data: unknown; error: unknown };
type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => Promise<NextResponse>;
type Options = {
  own?: boolean;
  user?: { id: string } | null;
  authError?: unknown;
  throwAuth?: boolean;
  store?: { id: number } | null;
  storeError?: unknown;
  existing?: Review | null;
  existingError?: unknown;
  recent?: { created_at: string }[];
  recentError?: unknown;
  mutationError?: unknown;
  mutationData?: Review | null;
  throwMutation?: boolean;
  profiles?: Review["profiles"];
  getReviews?: Review[];
  getError?: unknown;
  likes?: { review_id: number; user_id: string }[];
  likeError?: unknown;
  imageInfo?: unknown;
  imageInfoError?: unknown;
  throwImageInfo?: boolean;
  beforeMutation?: (query: Query) => void;
};

const REVIEW: Review = {
  id: 12,
  user_id: USER_ID,
  store_id: 42,
  rating: 5,
  content: "원래 리뷰",
  created_at: "2020-01-01T00:00:00.000Z",
  updated_at: "2020-01-02T00:00:00.000Z",
  image_urls: [IMAGE_A],
  profiles: { username: "review author", avatar_url: null },
};
function compileRoute(path: string) {
  return ts.transpileModule(readFileSync(resolve(path), "utf8"), {
    fileName: path,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
}
const compiledRoute = compileRoute("app/api/stores/[id]/reviews/route.ts");
const compiledOwnRoute = compileRoute(
  "app/api/stores/[id]/reviews/me/route.ts",
);

// Execute production handlers with mocked request identity, DB and Storage.
// No credentials, network requests, DB writes or Storage writes are involved.
function loadRoute(options: Options = {}) {
  const calls = {
    clientRequests: [] as NextRequest[],
    auth: 0,
    queries: [] as Query[],
    buckets: [] as string[],
    publicUrlPaths: [] as string[],
    imageInfoPaths: [] as string[],
    removed: [] as string[][],
    events: [] as string[],
    errors: [] as unknown[][],
    warnings: [] as unknown[][],
  };
  const existing = options.existing === undefined ? REVIEW : options.existing;
  function result(query: Query, single: boolean): Result {
    calls.events.push(`${query.operation}:${query.table}`);
    if (query.table === "stores") {
      return {
        data: options.store === undefined ? { id: 42 } : options.store,
        error: options.storeError ?? null,
      };
    }
    if (query.table === "review_likes") {
      return { data: options.likes ?? [], error: options.likeError ?? null };
    }
    assert.equal(query.table, "reviews");
    if (query.operation !== "select") {
      options.beforeMutation?.(query);
      if (options.throwMutation) {
        throw new Error("private mutation details");
      }
      let data = options.mutationData;
      if (data === undefined) {
        data = { ...REVIEW, ...query.values } as Review;
        if (options.profiles !== undefined) {
          data.profiles = options.profiles;
        }
      }
      return { data, error: options.mutationError ?? null };
    }
    if (single) {
      return { data: existing, error: options.existingError ?? null };
    }
    if (query.selection === "created_at") {
      return { data: options.recent ?? [], error: options.recentError ?? null };
    }
    return {
      data: options.getReviews ?? [REVIEW],
      error: options.getError ?? null,
    };
  }
  const supabase = {
    auth: {
      getUser: async () => {
        calls.auth += 1;
        if (options.throwAuth) {
          throw new Error("private auth details");
        }
        return {
          data: {
            user: options.user === undefined ? { id: USER_ID } : options.user,
          },
          error: options.authError ?? null,
        };
      },
    },
    from: (table: string) => {
      const query: Query = { table, operation: "select", filters: [] };
      calls.queries.push(query);
      const builder = {
        select: (selection: string) => {
          query.selection = selection;
          return builder;
        },
        eq: (column: string, value: unknown) => {
          query.filters.push([column, value]);
          return builder;
        },
        in: (column: string, value: unknown) => {
          query.filters.push([column, value]);
          return builder;
        },
        order: (column: string, value: unknown) => {
          query.ordering = [column, value];
          return builder;
        },
        limit: (value: number) => {
          query.limit = value;
          return builder;
        },
        update: (values: Record<string, unknown>) => {
          query.operation = "update";
          query.values = structuredClone(values);
          return builder;
        },
        insert: (values: Record<string, unknown>) => {
          query.operation = "insert";
          query.values = structuredClone(values);
          return builder;
        },
        delete: () => {
          query.operation = "delete";
          return builder;
        },
        single: async () => result(query, true),
        maybeSingle: async () => result(query, true),
        then: (
          resolveResult: (value: Result) => unknown,
          rejectResult: (error: unknown) => unknown,
        ) =>
          Promise.resolve()
            .then(() => result(query, false))
            .then(resolveResult, rejectResult),
      };
      return builder;
    },
    storage: {
      from: (bucket: string) => {
        calls.buckets.push(bucket);
        return {
          getPublicUrl: (path: string) => {
            calls.publicUrlPaths.push(path);
            return { data: { publicUrl: `${BUCKET_URL}/${path}` } };
          },
          info: async (path: string) => {
            calls.imageInfoPaths.push(path);
            if (options.throwImageInfo) {
              throw new Error("private image lookup details");
            }
            return {
              data:
                options.imageInfo === undefined
                  ? { id: "stored-image-id", name: path, bucketId: bucket }
                  : options.imageInfo,
              error: options.imageInfoError ?? null,
            };
          },
          remove: async (paths: string[]) => {
            calls.removed.push(paths);
            throw new Error("Unsafe storage deletion must never be attempted");
          },
        };
      },
    },
  };
  const dependencies: Record<string, unknown> = {
    "next/server": { NextRequest, NextResponse },
    "@/lib/review-images": reviewImages,
    "@/lib/review-contract": reviewContract,
    "@/lib/store-visibility": storeVisibility,
    "@/lib/supabase/server": {
      createRouteHandlerSupabaseClient: (request: NextRequest) => {
        calls.clientRequests.push(request);
        return supabase;
      },
    },
  };
  const handlers: Partial<Record<Method, Handler>> = {};
  runInNewContext(options.own ? compiledOwnRoute : compiledRoute, {
    exports: handlers,
    console: {
      error: (...args: unknown[]) => calls.errors.push(args),
      warn: (...args: unknown[]) => calls.warnings.push(args),
    },
    require: (specifier: string) => {
      assert.ok(Object.hasOwn(dependencies, specifier), specifier);
      return dependencies[specifier];
    },
  });
  return {
    calls,
    invoke: async (
      method: Method = "POST",
      body: unknown = PAYLOAD,
      id = "42",
      rawBody?: string,
      headers: HeadersInit = {},
    ) => {
      const hasBody =
        method === "POST" || (method === "DELETE" && rawBody !== undefined);
      const requestHeaders = new Headers(headers);
      if (hasBody) {
        requestHeaders.set("content-type", "application/json");
      }
      const request = new NextRequest(
        `https://refill.example/api/stores/${id}/reviews${options.own ? `/me?userId=${OTHER_USER_ID}` : ""}`,
        {
          method,
          headers: requestHeaders,
          ...(hasBody ? { body: rawBody ?? JSON.stringify(body) } : {}),
        },
      );
      const handler = handlers[method];
      assert.ok(handler);
      const response = await handler(request, {
        params: Promise.resolve({ id }),
      });
      return { response, body: await response.json(), request };
    },
  };
}

function assertNoMutation(calls: ReturnType<typeof loadRoute>["calls"]) {
  assert.equal(
    calls.queries.some((query) => query.operation !== "select"),
    false,
  );
  assert.deepEqual(calls.removed, []);
}

const version = { reviewId: REVIEW.id, updatedAt: REVIEW.updated_at };
const create = { ...PAYLOAD, intent: "create" };
const edit = { ...PAYLOAD, intent: "update", ...version };

test("GET me validates the store, then authenticates before checking visibility", async () => {
  for (const id of ["0", "01", "42x", "2147483648"]) {
    const { calls, invoke } = loadRoute({ own: true });
    const { response } = await invoke("GET", undefined, id);
    assert.equal(response.status, 400);
    assert.equal(calls.clientRequests.length, 0);
  }
  for (const options of [{ user: null }, { authError: { code: "auth" } }]) {
    const { calls, invoke } = loadRoute({ own: true, ...options });
    const { response } = await invoke("GET");
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(calls.auth, 1);
    assert.deepEqual(calls.queries, []);
  }
  for (const [options, status] of [
    [{ store: null }, 404],
    [{ storeError: { code: "timeout" } }, 500],
  ] as const) {
    const { calls, invoke } = loadRoute({ own: true, ...options });
    const { response } = await invoke("GET");
    assert.equal(response.status, status);
    assert.deepEqual(calls.events, ["select:stores"]);
  }
});

test("GET me reads one authenticated snapshot without profiles, likes or list limits", async () => {
  const existing = {
    ...REVIEW,
    id: 10001,
    profiles: null,
    updated_at: "2026-12-31T00:00:00.123456+00:00",
    detailed_ratings: { taste: 4.5 },
    menus: ["Tea"],
    keywords: ["quiet"],
    atmosphere: ["calm"],
  };
  const { calls, invoke } = loadRoute({
    own: true,
    existing,
    getReviews: Array(1000).fill({ ...REVIEW, user_id: OTHER_USER_ID }),
  });
  const { response, body } = await invoke("GET");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(calls.events, ["select:stores", "select:reviews"]);
  const lookup = calls.queries[1];
  assert.deepEqual(lookup.filters, [
    ["store_id", 42],
    ["user_id", USER_ID],
  ]);
  assert.doesNotMatch(lookup.selection!, /profiles|likes|\*/);
  assert.equal(lookup.limit, undefined);
  assert.deepEqual(body.review, {
    id: existing.id,
    userId: USER_ID,
    user: { id: USER_ID, username: "사용자", avatar_url: null },
    createdAt: existing.created_at,
    updatedAt: existing.updated_at,
    content: existing.content,
    rating: existing.rating,
    imageUrls: existing.image_urls,
    keywords: existing.keywords,
    atmosphere: existing.atmosphere,
    menus: existing.menus,
    detailedRatings: existing.detailed_ratings,
  });
  assertNoMutation(calls);
});

test("GET me returns null only on absence; an ambiguous or unusable snapshot fails closed", async () => {
  const empty = await loadRoute({ own: true, existing: null }).invoke("GET");
  assert.equal(empty.response.status, 200);
  assert.deepEqual(empty.body, { review: null });
  for (const options of [
    { existing: null, existingError: { code: "42501", message: "private" } },
    { existingError: { code: "PGRST116" } },
    { existing: { ...REVIEW, updated_at: "" } },
    { existing: { ...REVIEW, user_id: OTHER_USER_ID } },
    { throwAuth: true },
  ]) {
    const { response, body } = await loadRoute({
      own: true,
      ...options,
    }).invoke("GET");
    assert.equal(response.status, 500);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(Object.keys(body), ["error"]);
    assert.doesNotMatch(body.error, /private|42501|PGRST116/);
  }
});

test("explicit create never overwrites an existing review and preserves the ten-minute limit", async () => {
  const duplicate = loadRoute();
  assert.equal((await duplicate.invoke("POST", create)).response.status, 409);
  assertNoMutation(duplicate.calls);
  assert.deepEqual(duplicate.calls.buckets, []);

  const recent = [{ created_at: new Date().toISOString() }];
  const blocked = loadRoute({ existing: null, recent });
  const limited = await blocked.invoke("POST", create);
  assert.equal(limited.response.status, 429);
  assert.equal(limited.body.remainingTime, 10);
  assertNoMutation(blocked.calls);

  const ok = loadRoute({
    existing: null,
    recent: [{ created_at: new Date(Date.now() - 600_000).toISOString() }],
  });
  assert.equal((await ok.invoke("POST", create)).response.status, 200);
  assert.equal(ok.calls.queries.at(-1)?.operation, "insert");
  const racing = loadRoute({
    existing: null,
    mutationError: { code: "23505" },
  });
  assert.equal((await racing.invoke("POST", create)).response.status, 409);
  assert.equal(racing.calls.queries.at(-1)?.operation, "insert");
});

test("review ID or version aliases never fall back to automatic saving", async () => {
  for (const key of [
    "id",
    "ID",
    "review_id",
    "reviewID",
    "review-id",
    "updated_at",
  ]) {
    for (const existing of [null, { ...REVIEW, id: REVIEW.id + 1 }]) {
      const { calls, invoke } = loadRoute({ existing });
      const { response, body } = await invoke("POST", {
        ...PAYLOAD,
        [key]: REVIEW.id,
      });
      assert.equal(response.status, 400, key);
      assert.deepEqual(Object.keys(body), ["error"]);
      assert.deepEqual(calls.queries, []);
      assert.deepEqual(calls.buckets, []);
    }
  }
});

test("conflicting ID aliases fail even alongside a valid operation or snapshot", async () => {
  for (const alias of [
    { id: null },
    { id: REVIEW.id + 1 },
    { review_id: REVIEW.id },
  ]) {
    const { calls, invoke } = loadRoute();
    for (const payload of [create, edit]) {
      const result = await invoke("POST", { ...payload, ...alias });
      assert.equal(result.response.status, 400);
    }
    const del = await invoke(
      "DELETE",
      undefined,
      "42",
      JSON.stringify({ ...version, ...alias }),
    );
    assert.equal(del.response.status, 400);
    assert.deepEqual(calls.queries, []);
    assertNoMutation(calls);
  }
});

test("legacy bodyless DELETE tolerates a default JSON header and stays idempotent", async () => {
  const cases: Record<string, string>[] = [
    { "Content-Type": "application/json" },
    {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": "0",
    },
  ];
  for (const existing of [REVIEW, null]) {
    for (const headers of cases) {
      const { calls, invoke } = loadRoute({ existing });
      const { response, body } = await invoke(
        "DELETE",
        undefined,
        "42",
        undefined,
        headers,
      );
      assert.equal(response.status, 200);
      assert.equal(body.success, true);
      const deletes = calls.queries.filter(
        (query) => query.operation === "delete",
      );
      assert.equal(deletes.length, existing ? 1 : 0);
      if (existing) {
        assert.deepEqual(Object.fromEntries(deletes[0].filters), {
          id: REVIEW.id,
          user_id: USER_ID,
          store_id: 42,
          updated_at: REVIEW.updated_at,
        });
      }
    }
  }
});

const requireVersion = { "X-Review-Require-Version": "1" };

test("DELETE never downgrades a missing versioned body to a legacy delete", async () => {
  const cases: Record<string, string>[] = [
    requireVersion,
    {
      ...requireVersion,
      "Content-Type": "application/json",
      "Content-Length": "0",
    },
    { "X-Review-Require-Version": "" },
    { "Content-Length": "65" },
    { "Transfer-Encoding": "chunked" },
  ];
  for (const headers of cases) {
    const { calls, invoke } = loadRoute({
      existing: { ...REVIEW, id: REVIEW.id + 1 },
    });
    const { response, body } = await invoke(
      "DELETE",
      undefined,
      "42",
      undefined,
      headers,
    );
    assert.equal(response.status, 400);
    assert.deepEqual(Object.keys(body), ["error"]);
    assert.deepEqual(calls.queries, []);
    assert.deepEqual(calls.buckets, []);
  }
  const unauthenticated = loadRoute({ user: null });
  const result = await unauthenticated.invoke(
    "DELETE",
    undefined,
    "42",
    undefined,
    requireVersion,
  );
  assert.equal(result.response.status, 401);
  assert.deepEqual(unauthenticated.calls.queries, []);
});

test("marked DELETE still checks the original ID and timestamp before and during deletion", async () => {
  for (const [options, status] of [
    [{}, 200],
    [{ existing: null }, 409],
    [{ existing: { ...REVIEW, id: REVIEW.id + 1 } }, 409],
    [
      { existing: { ...REVIEW, updated_at: "2020-01-02T00:00:00.000001Z" } },
      409,
    ],
    [{ mutationData: null }, 409],
  ] as const) {
    const { calls, invoke } = loadRoute(options);
    const { response, body } = await invoke(
      "DELETE",
      undefined,
      "42",
      JSON.stringify(version),
      requireVersion,
    );
    assert.equal(response.status, status);
    if (status === 409) {
      assert.deepEqual(Object.keys(body), ["error"]);
      if ("existing" in options) {
        assertNoMutation(calls);
      }
    } else {
      assert.equal(body.success, true);
      assert.deepEqual(Object.fromEntries(calls.queries.at(-1)!.filters), {
        id: REVIEW.id,
        store_id: 42,
        user_id: USER_ID,
        updated_at: REVIEW.updated_at,
      });
    }
  }
});

test("partial or contradictory preconditions never select the legacy POST or DELETE", async () => {
  for (const invalid of [
    { reviewId: 0 },
    { reviewId: 1.5 },
    { reviewId: "12" },
    { reviewId: 2147483648 },
    { reviewId: null },
    { updatedAt: null },
    { updatedAt: "" },
    { updatedAt: "2026" },
    { updatedAt: "now" },
    { updatedAt: "2026-01-01T00:00:00" },
    { updatedAt: "2026-01-01T00:00:00.1234567Z" },
  ]) {
    const { calls, invoke } = loadRoute();
    const post = await invoke("POST", { ...edit, ...invalid });
    const del = await invoke(
      "DELETE",
      undefined,
      "42",
      JSON.stringify({ ...version, ...invalid }),
    );
    assert.equal(post.response.status, 400);
    assert.equal(del.response.status, 400);
    assert.deepEqual(calls.queries, []);
  }
  for (const fields of [
    version,
    { updatedAt: REVIEW.updated_at },
    { reviewId: REVIEW.id },
    { intent: "update" },
    { intent: "create", ...version },
    { intent: null },
    { intent: "legacy" },
    { intent: "delete" },
  ]) {
    const { calls, invoke } = loadRoute();
    assert.equal(
      (await invoke("POST", { ...PAYLOAD, ...fields })).response.status,
      400,
    );
    assert.deepEqual(calls.queries, []);
  }
  for (const raw of ["{", "", " ", "[]", "null", "{}", '{"reviewId":12}']) {
    // A zero-byte unmarked request is the legacy contract. All supplied
    // JSON must pass version validation even without the extra header.
    const cases = raw === "" ? [requireVersion] : [requireVersion, undefined];
    for (const headers of cases) {
      const { calls, invoke } = loadRoute();
      const result = await invoke("DELETE", undefined, "42", raw, headers);
      assert.equal(result.response.status, 400);
      assert.deepEqual(calls.queries, []);
    }
  }
  const unauthenticated = loadRoute({ user: null });
  assert.equal(
    (await unauthenticated.invoke("DELETE", undefined, "42", "{")).response
      .status,
    401,
  );
});

for (const method of ["POST", "DELETE"] as const) {
  test(
    method +
      " rejects stale edits, deletions and recreated rows before touching storage",
    async () => {
      for (const existing of [
        null,
        { ...REVIEW, id: REVIEW.id + 1 },
        { ...REVIEW, updated_at: "2020-01-02T00:00:00.000001Z" },
      ]) {
        const { calls, invoke } = loadRoute({ existing });
        const { response, body } =
          method === "POST"
            ? await invoke("POST", edit)
            : await invoke("DELETE", undefined, "42", JSON.stringify(version));
        assert.equal(response.status, 409);
        assert.deepEqual(Object.keys(body), ["error"]);
        assertNoMutation(calls);
        assert.deepEqual(calls.buckets, []);
        assert.equal(
          calls.queries.some((q) => q.selection === "created_at"),
          false,
        );
      }
    },
  );

  test(
    method +
      " checks the exact snapshot again at write time and rejects zero affected rows",
    async () => {
      const updatedAt = "2026-01-02T00:00:00.123456+00:00";
      for (const conflict of [false, true]) {
        const { calls, invoke } = loadRoute({
          existing: {
            ...REVIEW,
            updated_at: updatedAt,
            detailed_ratings: { taste: 5 },
          },
          recent: [{ created_at: new Date().toISOString() }],
          ...(conflict ? { mutationData: null } : {}),
        });
        const { response, body } =
          method === "POST"
            ? await invoke("POST", {
                ...edit,
                updatedAt,
                imageUrls: undefined,
                detailedRatings: { price: 4 },
              })
            : await invoke(
                "DELETE",
                undefined,
                "42",
                JSON.stringify({ ...version, updatedAt }),
              );
        assert.equal(response.status, conflict ? 409 : 200);
        assert.equal(body.success, conflict ? undefined : true);
        if (conflict) {
          assert.deepEqual(Object.keys(body), ["error"]);
        }
        assert.deepEqual(calls.removed, []);
        const mutation = calls.queries.at(-1)!;
        assert.equal(
          mutation.operation,
          method === "POST" ? "update" : "delete",
        );
        assert.deepEqual(Object.fromEntries(mutation.filters), {
          id: REVIEW.id,
          updated_at: updatedAt,
          store_id: 42,
          user_id: USER_ID,
        });
        if (method === "POST") {
          assert.deepEqual(mutation.values?.image_urls, [IMAGE_A]);
          assert.deepEqual(mutation.values?.detailed_ratings, {
            taste: 5,
            price: 4,
          });
          for (const key of ["keywords", "menus", "atmosphere"]) {
            assert.equal(Object.hasOwn(mutation.values!, key), false);
          }
        }
      }
    },
  );
}

test("only literal generated paths in the configured bucket and own directory are authorized", () => {
  for (const extension of ["jpg", "png", "webp"]) {
    const name = FILE_A.replace(/jpg$/, extension);
    const imageUrl = `${BUCKET_URL}/${USER_ID}/${name}`;
    assert.equal(
      reviewImages.getOwnedReviewImagePath(imageUrl, USER_ID, `${BUCKET_URL}/`),
      `${USER_ID}/${name}`,
    );
    assert.equal(
      reviewImages.validateReviewImageUrls([imageUrl], USER_ID, BUCKET_URL)
        .valid,
      true,
    );
  }
  for (const imageUrl of [
    OTHER_IMAGE,
    EXTERNAL_IMAGE,
    IMAGE_A.replace("custom-review-images", "other-bucket"),
    IMAGE_A.replace(
      "example.supabase.co",
      "example.supabase.co.attacker.example",
    ),
    IMAGE_A.replace("https://", "https://user:password@"),
    IMAGE_A.replace("https://", "http://"),
    IMAGE_A.replace(FILE_A, `../${FILE_A}`),
    IMAGE_A.replace(FILE_A, `%2e%2e/${FILE_A}`),
    IMAGE_A.replace(FILE_A, `${OTHER_USER_ID}%2f${FILE_A}`),
    IMAGE_A.replace(FILE_A, `folder\\${FILE_A}`),
    `${IMAGE_A}?download=1`,
    `${IMAGE_A}#image`,
    ` ${IMAGE_A}`,
    IMAGE_A.replace(FILE_A, "11111111-1111-5111-8111-111111111111.jpg"),
    IMAGE_A.replace(FILE_A, "11111111-1111-4111-1111-111111111111.jpg"),
    LEGACY_IMAGE,
    IMAGE_A.replace(".jpg", ".svg"),
    null,
    42,
    {},
  ]) {
    assert.equal(
      reviewImages.getOwnedReviewImagePath(imageUrl, USER_ID, BUCKET_URL),
      null,
      String(imageUrl),
    );
    assert.equal(
      reviewImages.validateReviewImageUrls([imageUrl], USER_ID, BUCKET_URL)
        .valid,
      false,
      String(imageUrl),
    );
  }
  assert.equal(
    reviewImages.getOwnedReviewImagePath(IMAGE_A, "../user", BUCKET_URL),
    null,
  );
  assert.equal(
    reviewImages.getOwnedReviewImagePath(
      IMAGE_A,
      USER_ID,
      "invalid bucket URL",
    ),
    null,
  );
});

test("unchanged prior same-user legacy images survive edits but do not authorize forged URLs", () => {
  assert.deepEqual(
    reviewImages.validateReviewImageUrls(
      [LEGACY_IMAGE, IMAGE_B],
      USER_ID,
      BUCKET_URL,
      [LEGACY_IMAGE],
    ),
    { valid: true, imageUrls: [LEGACY_IMAGE, IMAGE_B] },
  );
  for (const forged of [OTHER_IMAGE, EXTERNAL_IMAGE, `${IMAGE_A}?download=1`]) {
    assert.equal(
      reviewImages.validateReviewImageUrls([forged], USER_ID, BUCKET_URL, [
        forged,
      ]).valid,
      false,
    );
  }
  assert.equal(
    reviewImages.validateReviewImageUrls(
      [LEGACY_IMAGE.replace("prior-photo", "new-photo")],
      USER_ID,
      BUCKET_URL,
      [LEGACY_IMAGE],
    ).valid,
    false,
  );
});

test("image array validation rejects wrong types and excess attachments", () => {
  for (const images of [
    null,
    false,
    IMAGE_A,
    {},
    [null],
    Array(6).fill(IMAGE_A),
  ]) {
    assert.equal(
      reviewImages.validateReviewImageUrls(images, USER_ID, BUCKET_URL).valid,
      false,
    );
  }
  assert.equal(
    reviewImages.validateReviewImageUrls(
      Array(5).fill(IMAGE_A),
      USER_ID,
      BUCKET_URL,
    ).valid,
    true,
  );
});

test("cleanup only accounts for unique owned generated images actually detached", () => {
  assert.deepEqual(
    reviewImages.getReviewImageCleanup(
      [IMAGE_A, IMAGE_B, IMAGE_B, OTHER_IMAGE, EXTERNAL_IMAGE, LEGACY_IMAGE],
      [IMAGE_A],
      USER_ID,
      BUCKET_URL,
    ),
    { status: "deferred", count: 1, reason: "cleanup_unconfirmed" },
  );
  assert.deepEqual(
    reviewImages.getReviewImageCleanup(
      [OTHER_IMAGE, EXTERNAL_IMAGE, LEGACY_IMAGE],
      [],
      USER_ID,
      BUCKET_URL,
    ),
    { status: "not_needed", count: 0 },
  );
  assert.deepEqual(
    reviewImages.getReviewImageCleanup(
      [IMAGE_A],
      [IMAGE_A],
      USER_ID,
      BUCKET_URL,
    ),
    { status: "not_needed", count: 0 },
  );
});

test("all methods reject malformed/nonpositive/unsafe IDs before accessing auth or DB", async () => {
  for (const method of ["POST", "GET", "DELETE"] as const) {
    for (const id of [
      "42oops",
      "4.2",
      "-1",
      "0",
      "01",
      "1e2",
      " 42",
      "9007199254740992",
    ]) {
      const { invoke, calls } = loadRoute();
      const { response } = await invoke(method, PAYLOAD, id);
      assert.equal(response.status, 400, `${method} ${id}`);
      assert.deepEqual(calls.clientRequests, []);
      assert.equal(calls.auth, 0);
      assert.deepEqual(calls.queries, []);
    }
  }
});

test("POST/DELETE require verified request identity before any DB or Storage access", async () => {
  for (const method of ["POST", "DELETE"] as const) {
    for (const options of [
      { user: null },
      { authError: { message: "private auth error" } },
    ]) {
      const { invoke, calls } = loadRoute(options);
      const { response, request } = await invoke(method);
      assert.equal(response.status, 401);
      assert.equal(calls.clientRequests[0], request);
      assert.equal(calls.auth, 1);
      assert.deepEqual(calls.queries, []);
      assert.deepEqual(calls.buckets, []);
    }
  }
});

const startedBy = (account: string) => ({ "X-Review-Account": account });

test("a request started by another account is rejected before its body, the DB or Storage", async () => {
  for (const account of [OTHER_USER_ID, "", `${USER_ID}, ${USER_ID}`]) {
    for (const existing of [REVIEW, null]) {
      for (const method of ["GET", "POST", "DELETE"] as const) {
        const { calls, invoke } = loadRoute({
          own: method === "GET",
          existing,
        });
        const { response, body } = await invoke(
          method,
          undefined,
          "42",
          method === "GET" ? undefined : "{",
          startedBy(account),
        );
        assert.equal(response.status, 409, `${method} ${account}`);
        assert.equal(body.code, "review_account_mismatch");
        assert.match(body.error, /계정/);
        assert.equal(calls.auth, 1);
        assert.deepEqual(calls.queries, []);
        assert.deepEqual(calls.buckets, []);
        if (method === "GET") {
          assert.equal(
            response.headers.get("cache-control"),
            "private, no-store",
          );
        }
      }
    }
  }
});

test("the account that started the request keeps its normal results, and a signed-out one still gets 401", async () => {
  for (const [method, options, rawBody] of [
    ["GET", { own: true }, undefined],
    ["POST", { existing: null }, JSON.stringify(create)],
    ["POST", {}, JSON.stringify(edit)],
    ["DELETE", {}, JSON.stringify(version)],
  ] as const) {
    const headers = startedBy(USER_ID);
    const accepted = await loadRoute(options).invoke(
      method,
      undefined,
      "42",
      rawBody,
      headers,
    );
    assert.equal(accepted.response.status, 200);
    const signedOut = await loadRoute({ ...options, user: null }).invoke(
      method,
      undefined,
      "42",
      rawBody,
      headers,
    );
    assert.equal(signedOut.response.status, 401);
  }
});

test("malformed JSON and payload types return 400 rather than throwing or persisting", async () => {
  for (const rawBody of ["{", "", "undefined"]) {
    const { invoke, calls } = loadRoute();
    const { response } = await invoke("POST", PAYLOAD, "42", rawBody);
    assert.equal(response.status, 400);
    assert.deepEqual(calls.queries, []);
    assert.deepEqual(calls.errors, []);
  }
  for (const body of [
    null,
    [],
    "review",
    42,
    false,
    {},
    { ...PAYLOAD, rating: "5" },
    { ...PAYLOAD, rating: true },
    { ...PAYLOAD, rating: 0 },
    { ...PAYLOAD, rating: 5.1 },
    { ...PAYLOAD, rating: null },
    { ...PAYLOAD, content: 42 },
    { ...PAYLOAD, content: "  " },
    { ...PAYLOAD, content: {} },
    { ...PAYLOAD, imageUrls: [42] },
    { ...PAYLOAD, imageUrls: null },
    { ...PAYLOAD, imageUrls: Array(6).fill(IMAGE_A) },
    { ...PAYLOAD, keywords: "keyword" },
    { ...PAYLOAD, atmosphere: [null] },
    { ...PAYLOAD, menus: {} },
    { ...PAYLOAD, detailedRatings: [] },
    { ...PAYLOAD, detailedRatings: null },
    { ...PAYLOAD, detailedRatings: { taste: "5" } },
    { ...PAYLOAD, detailedRatings: { taste: 0 } },
    { ...PAYLOAD, detailedRatings: { taste: 6 } },
  ]) {
    const { invoke, calls } = loadRoute();
    const { response } = await invoke("POST", body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(calls.queries, []);
    assertNoMutation(calls);
  }
});

test("forged images are rejected for both create and edit without persistence", async () => {
  for (const existing of [null, REVIEW]) {
    for (const imageUrl of [
      OTHER_IMAGE,
      EXTERNAL_IMAGE,
      LEGACY_IMAGE,
      `${IMAGE_A}?download=1`,
    ]) {
      const { invoke, calls } = loadRoute({ existing });
      const { response } = await invoke("POST", {
        ...PAYLOAD,
        imageUrls: [imageUrl],
      });
      assert.equal(response.status, 400);
      assertNoMutation(calls);
      assert.deepEqual(calls.buckets, [reviewImages.REVIEW_IMAGES_BUCKET]);
      assert.deepEqual(calls.publicUrlPaths, [""]);
      const lookup = calls.queries.find((query) => query.table === "reviews");
      assert.deepEqual(lookup?.filters, [
        ["store_id", 42],
        ["user_id", USER_ID],
      ]);
    }
  }
});

test("editing basic review fields preserves omitted images and metadata", async () => {
  const { invoke, calls } = loadRoute({
    existing: {
      ...REVIEW,
      image_urls: [IMAGE_A],
      detailed_ratings: { taste: 5, price: 3 },
    },
  });
  const { response } = await invoke("POST", {
    rating: 4,
    content: "Changed",
    detailedRatings: { taste: 4 },
  });
  assert.equal(response.status, 200);
  const update = calls.queries.find((query) => query.operation === "update")!;
  assert.deepEqual(update.values?.image_urls, [IMAGE_A]);
  assert.deepEqual(update.values?.detailed_ratings, { taste: 4, price: 3 });
  for (const key of ["keywords", "atmosphere", "menus"]) {
    assert.equal(Object.hasOwn(update.values!, key), false);
  }
});

test("create preserves ratings, details, cooldown checks and the success response", async () => {
  const payload = {
    ...PAYLOAD,
    keywords: ["친절"],
    atmosphere: ["조용함"],
    menus: ["커피"],
    detailedRatings: { taste: 5, price: 1 },
  };
  const { invoke, calls } = loadRoute({ existing: null });
  const { response, body } = await invoke("POST", payload);
  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.message, "리뷰가 등록되었습니다.");
  assert.equal(body.review.rating, 4.5);
  assert.equal(body.review.user.id, USER_ID);
  assert.equal(Object.hasOwn(body, "imageCleanup"), false);
  const insert = calls.queries.find((query) => query.operation === "insert");
  assert.deepEqual(insert?.values, {
    user_id: USER_ID,
    store_id: 42,
    rating: 4.5,
    content: PAYLOAD.content,
    image_urls: [IMAGE_A],
    keywords: ["친절"],
    atmosphere: ["조용함"],
    detailed_ratings: { taste: 5, price: 1 },
    menus: ["커피"],
  });
  const recent = calls.queries.find(
    (query) => query.selection === "created_at",
  );
  assert.deepEqual(recent?.filters, [["user_id", USER_ID]]);
  assert.equal(recent?.limit, 1);
  assert.deepEqual(calls.removed, []);
});

test("cooldown prevents only new reviews and never deletes uploaded images", async () => {
  const recent = [{ created_at: new Date(Date.now() - 60_000).toISOString() }];
  const create = loadRoute({ existing: null, recent });
  const { response, body } = await create.invoke();
  assert.equal(response.status, 429);
  assert.ok(body.remainingTime > 0 && body.remainingTime <= 10);
  assertNoMutation(create.calls);
  const edit = loadRoute({ recent });
  assert.equal((await edit.invoke()).response.status, 200);
  assert.equal(
    edit.calls.queries.some((query) => query.selection === "created_at"),
    false,
  );
});

test("edits preserve prior attachments and explicitly defer only owned detached images after persistence", async () => {
  const existing = {
    ...REVIEW,
    image_urls: [IMAGE_A, IMAGE_B, LEGACY_IMAGE, OTHER_IMAGE, EXTERNAL_IMAGE],
  };
  const { invoke, calls } = loadRoute({ existing });
  const { response, body } = await invoke("POST", {
    ...PAYLOAD,
    imageUrls: [IMAGE_A, LEGACY_IMAGE],
  });
  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.message, "리뷰가 업데이트되었습니다.");
  assert.deepEqual(body.imageCleanup, {
    status: "deferred",
    count: 1,
    reason: "cleanup_unconfirmed",
  });
  const update = calls.queries.find((query) => query.operation === "update");
  assert.deepEqual(update?.filters, [
    ["id", 12],
    ["store_id", 42],
    ["user_id", USER_ID],
    ["updated_at", REVIEW.updated_at],
  ]);
  assert.deepEqual(update?.values?.image_urls, [IMAGE_A, LEGACY_IMAGE]);
  assert.ok(
    Date.parse(String(update?.values?.updated_at)) >
      Date.parse(REVIEW.updated_at),
  );
  assert.deepEqual(calls.events, [
    "select:stores",
    "select:reviews",
    "update:reviews",
  ]);
  assert.deepEqual(calls.removed, []);
});

test("cleanup uses returned persisted attachments, not merely the requested edit", async () => {
  const { invoke, calls } = loadRoute({ mutationData: REVIEW });
  const { response, body } = await invoke("POST", {
    ...PAYLOAD,
    imageUrls: [],
  });
  assert.equal(response.status, 200);
  assert.deepEqual(body.imageCleanup, { status: "not_needed", count: 0 });
  assert.deepEqual(calls.removed, []);
});

test("same-millisecond edits advance the optimistic version even when the prior clock is ahead", async () => {
  const updatedAt = new Date(Date.now() + 60_000).toISOString();
  const { invoke, calls } = loadRoute({
    existing: { ...REVIEW, updated_at: updatedAt },
  });
  assert.equal((await invoke()).response.status, 200);
  const update = calls.queries.find((query) => query.operation === "update");
  assert.equal(
    Date.parse(String(update?.values?.updated_at)),
    Date.parse(updatedAt) + 1,
  );
});

test("RLS denial and concurrent edit/delete returning no rows are conflicts, not success", async () => {
  for (const method of ["POST", "DELETE"] as const) {
    const { invoke, calls } = loadRoute({ mutationData: null });
    const { response, body } = await invoke(method, {
      ...PAYLOAD,
      imageUrls: [],
    });
    assert.equal(response.status, 409);
    assert.equal(Object.hasOwn(body, "success"), false);
    assert.equal(Object.hasOwn(body, "imageCleanup"), false);
    assert.deepEqual(calls.removed, []);
    const mutation = calls.queries.find(
      (query) => query.operation !== "select",
    );
    assert.ok(
      mutation?.filters.some(
        ([column, value]) =>
          column === "updated_at" && value === REVIEW.updated_at,
      ),
    );
    assert.ok(
      mutation?.filters.some(
        ([column, value]) => column === "user_id" && value === USER_ID,
      ),
    );
  }
});

test("successful delete reports deferred cleanup and never removes foreign or shared files", async () => {
  const existing = {
    ...REVIEW,
    image_urls: [
      IMAGE_A,
      IMAGE_A,
      IMAGE_B,
      OTHER_IMAGE,
      EXTERNAL_IMAGE,
      LEGACY_IMAGE,
    ],
  };
  const { invoke, calls } = loadRoute({ existing, mutationData: existing });
  const { response, body } = await invoke("DELETE");
  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.message, "리뷰가 삭제되었습니다.");
  assert.deepEqual(body.imageCleanup, {
    status: "deferred",
    count: 2,
    reason: "cleanup_unconfirmed",
  });
  const deletion = calls.queries.find((query) => query.operation === "delete");
  assert.deepEqual(deletion?.filters, [
    ["id", 12],
    ["user_id", USER_ID],
    ["store_id", 42],
    ["updated_at", REVIEW.updated_at],
  ]);
  assert.equal(deletion?.selection, "id, image_urls");
  assert.deepEqual(calls.events, ["select:reviews", "delete:reviews"]);
  assert.deepEqual(calls.removed, []);
});

test("RLS-hidden shared references and concurrent reattachment cannot authorize Storage deletion", async () => {
  for (const method of ["POST", "DELETE"] as const) {
    const sharedReferences = new Set([IMAGE_A]);
    const { invoke, calls } = loadRoute({
      beforeMutation: () => sharedReferences.add(IMAGE_B),
      existing: { ...REVIEW, image_urls: [IMAGE_A, IMAGE_B] },
      ...(method === "DELETE"
        ? { mutationData: { ...REVIEW, image_urls: [IMAGE_A, IMAGE_B] } }
        : {}),
    });
    const { response, body } = await invoke(method, {
      ...PAYLOAD,
      imageUrls: [],
    });
    assert.equal(response.status, 200);
    assert.equal(sharedReferences.size, 2);
    assert.equal(body.imageCleanup.status, "deferred");
    assert.deepEqual(calls.removed, []);
    // No RLS-filtered "absence of references" SELECT is treated as deletion authority.
    assert.equal(
      calls.queries.some((query) =>
        query.filters.some(([column]) => column === "image_urls"),
      ),
      false,
    );
  }
});

test("nonexistent delete remains idempotent with no mutation or cleanup", async () => {
  const { invoke, calls } = loadRoute({ existing: null });
  const { response, body } = await invoke("DELETE");
  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(Object.hasOwn(body, "imageCleanup"), false);
  assertNoMutation(calls);
});

test("lookup, cooldown and mutation failures remain generic and never delete images", async () => {
  for (const method of ["POST", "DELETE"] as const) {
    for (const options of [
      { throwAuth: true },
      { existingError: { message: "private lookup details" } },
      { mutationError: { message: "private SQL details", code: "42501" } },
      { throwMutation: true },
    ]) {
      const { invoke, calls } = loadRoute(options);
      const { response, body } = await invoke(method, {
        ...PAYLOAD,
        imageUrls: [],
      });
      assert.equal(response.status, 500);
      assert.equal(Object.hasOwn(body, "success"), false);
      assert.equal(Object.hasOwn(body, "imageCleanup"), false);
      assert.equal(JSON.stringify(body).includes("private"), false);
      assert.deepEqual(calls.removed, []);
      assert.equal(calls.errors.length, 1);
    }
  }
  const { invoke, calls } = loadRoute({
    existing: null,
    recentError: { message: "private recent-query details" },
  });
  assert.equal((await invoke()).response.status, 500);
  assertNoMutation(calls);
});

test("missing stores, insert conflicts and absent returned rows never claim success or cleanup", async () => {
  for (const options of [
    { store: null },
    { storeError: { message: "not found" } },
  ]) {
    const { invoke, calls } = loadRoute(options);
    assert.equal((await invoke()).response.status, 404);
    assertNoMutation(calls);
  }
  for (const options of [
    {
      mutationError: { code: "23505", message: "private unique constraint" },
      expected: 409,
    },
    { mutationData: null, expected: 500 },
    {
      mutationError: { code: "42501", message: "private RLS details" },
      expected: 500,
    },
  ]) {
    const { invoke, calls } = loadRoute({ existing: null, ...options });
    const { response, body } = await invoke();
    assert.equal(response.status, options.expected);
    assert.equal(Object.hasOwn(body, "success"), false);
    assert.equal(Object.hasOwn(body, "imageCleanup"), false);
    assert.deepEqual(calls.removed, []);
  }
});

test("missing profile relations do not turn a successfully persisted review into an API failure", async () => {
  for (const existing of [null, REVIEW]) {
    const { invoke, calls } = loadRoute({ existing, profiles: null });
    const { response, body } = await invoke();
    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.deepEqual(body.review.user, {
      id: USER_ID,
      username: "사용자",
      avatar_url: null,
    });
    assert.deepEqual(calls.removed, []);
  }
});

test("GET preserves public reviews, image attachments and user-specific like counts", async () => {
  const { invoke, calls } = loadRoute({
    likes: [
      { review_id: 12, user_id: USER_ID },
      { review_id: 12, user_id: OTHER_USER_ID },
    ],
  });
  const { response, body } = await invoke("GET");
  assert.equal(response.status, 200);
  assert.equal(body.totalReviews, 1);
  assert.deepEqual(body.reviews[0].imageUrls, [IMAGE_A]);
  assert.equal(body.reviews[0].likeCount, 2);
  assert.equal(body.reviews[0].isLikedByUser, true);
  assertNoMutation(calls);
  const anonymous = loadRoute({ user: null });
  const result = await anonymous.invoke("GET");
  assert.equal(result.response.status, 200);
  assert.equal(result.body.reviews[0].isLikedByUser, false);
});

test("new attachments must exist at the exact authenticated Storage path before persistence", async () => {
  const { invoke, calls } = loadRoute({ existing: null });
  const { response } = await invoke("POST", {
    ...PAYLOAD,
    imageUrls: [IMAGE_A, IMAGE_A],
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls.imageInfoPaths, [`${USER_ID}/${FILE_A}`]);
  assert.deepEqual(calls.removed, []);
  for (const options of [
    { imageInfo: null },
    { imageInfoError: { message: "private Storage RLS denial" } },
    { throwImageInfo: true },
    { imageInfo: {} },
    {
      imageInfo: {
        id: "id",
        name: `${OTHER_USER_ID}/${FILE_A}`,
        bucketId: reviewImages.REVIEW_IMAGES_BUCKET,
      },
    },
    {
      imageInfo: {
        id: "id",
        name: `${USER_ID}/${FILE_A}`,
        bucketId: "other-bucket",
      },
    },
  ]) {
    const route = loadRoute({ existing: null, ...options });
    const result = await route.invoke();
    assert.equal(result.response.status, 400);
    assert.equal(Object.hasOwn(result.body, "success"), false);
    assert.equal(JSON.stringify(result.body).includes("private"), false);
    assert.deepEqual(route.calls.imageInfoPaths, [`${USER_ID}/${FILE_A}`]);
    assertNoMutation(route.calls);
  }
});

test("available authoritative ownership metadata must match, never custom uploader metadata", async () => {
  const file = {
    id: "id",
    name: `${USER_ID}/${FILE_A}`,
    bucketId: reviewImages.REVIEW_IMAGES_BUCKET,
  };
  for (const key of ["owner", "ownerId", "owner_id"]) {
    for (const owner of [OTHER_USER_ID, null, ""]) {
      const { invoke, calls } = loadRoute({
        existing: null,
        imageInfo: { ...file, [key]: owner, metadata: { ownerId: USER_ID } },
      });
      assert.equal((await invoke()).response.status, 400);
      assertNoMutation(calls);
    }
    const matching = loadRoute({
      existing: null,
      imageInfo: { ...file, [key]: USER_ID },
    });
    assert.equal((await matching.invoke()).response.status, 200);
  }
  // The documented info response omits owner. Exact path + identity + existence
  // are accepted; deployment must separately verify namespace-enforcing RLS.
  const noOwner = loadRoute({
    existing: null,
    imageInfo: { ...file, metadata: { ownerId: OTHER_USER_ID } },
  });
  assert.equal((await noOwner.invoke()).response.status, 200);
});

test("validated unchanged prior attachments do not require metadata or reauthorize external URLs", async () => {
  const existing = { ...REVIEW, image_urls: [IMAGE_A, LEGACY_IMAGE] };
  const { invoke, calls } = loadRoute({ existing, throwImageInfo: true });
  const { response } = await invoke("POST", {
    ...PAYLOAD,
    imageUrls: [IMAGE_A, LEGACY_IMAGE],
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls.imageInfoPaths, []);
  const edited = loadRoute({ existing });
  assert.equal(
    (await edited.invoke("POST", { ...PAYLOAD, imageUrls: [IMAGE_A, IMAGE_B] }))
      .response.status,
    200,
  );
  assert.deepEqual(edited.calls.imageInfoPaths, [`${USER_ID}/${FILE_B}`]);
  const forged = loadRoute({
    existing: { ...REVIEW, image_urls: [EXTERNAL_IMAGE] },
  });
  assert.equal(
    (await forged.invoke("POST", { ...PAYLOAD, imageUrls: [EXTERNAL_IMAGE] }))
      .response.status,
    400,
  );
  assert.deepEqual(forged.calls.imageInfoPaths, []);
  assertNoMutation(forged.calls);
});
