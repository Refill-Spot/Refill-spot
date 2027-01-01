import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { metadata as guide } from "../app/guide/layout";
import { metadata as map } from "../app/map/layout";
import { generateMetadata } from "../app/store/[id]/layout";
import { getPublicStoreIds } from "../lib/public-stores";
import { storeUrl } from "../lib/site-url";

const origin = "https://refill.doranbox.com";
const storeMetadata = (id: string) =>
  generateMetadata({ params: Promise.resolve({ id }) });

function mockStores(
  t: TestContext,
  respond: (query: URLSearchParams) => Response,
) {
  const env = process.env;
  process.env = {
    ...env,
    SUPABASE_URL: "https://stores.invalid",
    SUPABASE_ANON_KEY: "public-test-key",
    SUPABASE_SERVICE_ROLE_KEY: "must-not-be-used",
  };
  t.after(() => {
    process.env = env;
  });

  const requests: Request[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request);
      return respond(new URL(request.url).searchParams);
    },
  );
  return requests;
}

test("map, guide and robots identify the new public site", () => {
  for (const [metadata, url] of [
    [map, origin + "/"],
    [guide, origin + "/guide"],
  ] as const) {
    assert.equal(metadata.alternates?.canonical, url);
    assert.equal(metadata.openGraph?.url, url);
    assert.ok(metadata.openGraph?.images);
  }
  const robots = readFileSync("public/robots.txt", "utf8").split(/\r?\n/);
  assert.deepEqual(
    robots.filter((line) => line.startsWith("Sitemap:")),
    ["Sitemap: " + origin + "/sitemap.xml"],
  );
});

test("only a positive numeric store ID can enter a share URL", () => {
  assert.equal(storeUrl(2267), origin + "/store/2267");
  for (const id of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => storeUrl(id), RangeError);
  }
});

test("store titles and links come only from the anonymous public row", async (t) => {
  const requests = mockStores(t, () =>
    Response.json([{ name: "테스트점", address: "서울시 테스트로 1" }]),
  );
  const metadata = await storeMetadata("2267");
  assert.equal(metadata.alternates?.canonical, origin + "/store/2267");
  assert.equal(metadata.openGraph?.url, metadata.alternates?.canonical);
  assert.match(String(metadata.title), /테스트점/);
  assert.match(metadata.description!, /서울시 테스트로 1/);
  assert.equal(requests.length, 1);
  const request = requests[0];
  const url = new URL(request.url);
  assert.equal(url.pathname, "/rest/v1/stores");
  assert.equal(url.searchParams.get("select"), "name,address");
  assert.equal(url.searchParams.get("id"), "eq.2267");
  assert.equal(url.searchParams.get("publication_status"), "eq.published");
  assert.equal(request.headers.get("apikey"), "public-test-key");
  assert.equal(request.headers.get("authorization"), "Bearer public-test-key");
  assert.equal(request.headers.get("cookie"), null);
});

test("zero-padded IDs use the public store's numeric ID and canonical URL", async (t) => {
  const requests = mockStores(t, () =>
    Response.json([{ name: "테스트점", address: "서울시 테스트로 1" }]),
  );
  const regular = await storeMetadata("2267");
  const padded = await storeMetadata("002267");
  assert.deepEqual(padded, regular);
  assert.equal(padded.alternates?.canonical, origin + "/store/2267");
  assert.equal(padded.openGraph?.url, padded.alternates?.canonical);
  assert.equal(padded.robots, undefined);
  assert.deepEqual(
    requests.map((request) => new URL(request.url).searchParams.get("id")),
    ["eq.2267", "eq.2267"],
  );
});

test("zero-padded IDs respect SERIAL bounds and store visibility", async (t) => {
  const requests = mockStores(t, (query) =>
    Response.json(
      query.get("id") === "eq.2147483647"
        ? [{ name: "테스트점", address: "서울시 테스트로 1" }]
        : [],
    ),
  );
  const max = await storeMetadata("002147483647");
  assert.equal(max.alternates?.canonical, origin + "/store/2147483647");
  for (const id of ["000", "002147483648", "002x", "002087"]) {
    const metadata = await storeMetadata(id);
    assert.equal(metadata.alternates, undefined);
    assert.equal(metadata.openGraph, undefined);
    assert.deepEqual(metadata.robots, { index: false, follow: true });
  }
  assert.deepEqual(
    requests.map((request) => new URL(request.url).searchParams.get("id")),
    ["eq.2147483647", "eq.2087"],
  );
});

test("invalid IDs and unpublished stores have no canonical and are not indexed", async (t) => {
  const requests = mockStores(t, () => Response.json([]));
  for (const id of ["0", "22x", "4?lat=37", "4#photo", "2147483648", "2087"]) {
    const metadata = await storeMetadata(id);
    assert.equal(metadata.alternates, undefined);
    assert.equal(metadata.openGraph, undefined);
    assert.deepEqual(metadata.robots, { index: false, follow: true });
  }
  assert.equal(requests.length, 1);
});

test("a temporary metadata failure does not mark a valid page as missing", async (t) => {
  mockStores(t, () => new Response("unavailable", { status: 500 }));
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await storeMetadata("2267"), {});
});

test("sitemap IDs are public, ordered and complete even with short pages", async (t) => {
  const requests = mockStores(t, (query) => {
    const cursor = query.get("id");
    if (cursor === "gt.0") {
      return Response.json([{ id: 5 }, { id: 18 }]);
    }
    if (cursor === "gt.18") {
      return Response.json([{ id: 2267 }]);
    }
    return Response.json([]);
  });
  assert.deepEqual(await getPublicStoreIds(), [5, 18, 2267]);
  assert.equal(requests.length, 3);
  for (const request of requests) {
    const query = new URL(request.url).searchParams;
    assert.equal(query.get("select"), "id");
    assert.equal(query.get("publication_status"), "eq.published");
    assert.equal(query.get("order"), "id.asc");
    assert.equal(request.headers.get("apikey"), "public-test-key");
  }
});

test("a failed second page never yields a partial sitemap", async (t) => {
  mockStores(t, (query) =>
    query.get("id") === "gt.0"
      ? Response.json([{ id: 2 }])
      : new Response("unavailable", { status: 500 }),
  );
  await assert.rejects(getPublicStoreIds(), /Failed to read public store IDs/);
});

test("a repeated page stops pagination instead of looping", async (t) => {
  mockStores(t, () => Response.json([{ id: 2 }]));
  await assert.rejects(getPublicStoreIds(), /Invalid public store ID sequence/);
});
