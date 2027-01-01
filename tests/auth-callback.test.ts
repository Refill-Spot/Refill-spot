import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startCallback } from "../public/auth-callback.js";
import { NextRequest } from "next/server";
import { GET, POST } from "../app/auth/callback/route";

const origin = "https://refill.example";
const endpoint = origin + "/auth/callback";
const storageKey = "sb-fixture-auth-token";

// `claims` stands in for the database table that every server shares.
function mockService(t: TestContext, claimStatus = 200) {
  const original = { ...process.env };
  process.env.SUPABASE_URL = "https://fixture.invalid";
  process.env.SUPABASE_ANON_KEY = "local-test-only";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "local-service-only";
  const claims = new Set<string>();
  t.after(() => {
    for (const key of [
      "SUPABASE_URL",
      "SUPABASE_ANON_KEY",
      "SUPABASE_SERVICE_ROLE_KEY",
    ]) {
      if (original[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = original[key];
      }
    }
  });
  const counts = { exchange: 0, sessions: 0, profiles: 0 };
  t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      assert.equal(url.origin, "https://fixture.invalid");
      if (url.pathname === "/rest/v1/rpc/claim_auth_callback") {
        assert.equal(request.headers.get("apikey"), "local-service-only");
        const { p_fingerprint: fingerprint } = await request.json();
        assert.match(fingerprint, /^[0-9a-f]{64}$/);
        if (claimStatus !== 200) {
          return Response.json({ message: "down" }, { status: claimStatus });
        }
        const won = !claims.has(fingerprint);
        claims.add(fingerprint);
        return Response.json(won);
      }
      if (url.pathname === "/rest/v1/profiles") {
        counts.profiles++;
        return Response.json({ username: "fixture" });
      }
      assert.equal(url.pathname, "/auth/v1/token");
      assert.equal(url.searchParams.get("grant_type"), "pkce");
      counts.exchange++;
      const body = await request.json();
      if (body.auth_code.startsWith("scoped-")) {
        assert.equal(body.code_verifier, "selected-verifier");
      }
      if (body.auth_code === "reject") {
        return Response.json({ message: "invalid fixture" }, { status: 400 });
      }
      counts.sessions++;
      return Response.json({
        access_token: "inert-fixture",
        refresh_token: "inert-refresh",
        token_type: "bearer",
        expires_in: 3600,
        user: { id: "fixture-user", email: "example@fixture.invalid" },
      });
    },
  );
  return counts;
}

function post(body: string, extra: Record<string, string> = {}) {
  const value =
    "base64-" + Buffer.from(JSON.stringify("fixture")).toString("base64url");
  return new NextRequest(endpoint, {
    method: "POST",
    body,
    headers: {
      origin,
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
      "x-refill-callback": "1",
      "sec-fetch-site": "same-origin",
      cookie: `${storageKey}-code-verifier=${value}; refill-session-only=1`,
      ...extra,
    },
  });
}

test("two navigations and speculative requests cannot consume a code or set a cookie", async (t) => {
  const counts = mockService(t);
  for (const host of ["refill-spot.vercel.app", "refill.doranbox.com"]) {
    for (const purpose of ["navigate", "prefetch"]) {
      const res = await GET(
        new NextRequest(
          `https://${host}/auth/callback?code=private-fixture&sb_flow_id=flow-value`,
          { headers: { purpose } },
        ),
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("set-cookie"), null);
      assert.match(res.headers.get("cache-control")!, /no-store/);
      assert.equal(res.headers.get("referrer-policy"), "no-referrer");
      assert.match(
        res.headers.get("content-security-policy")!,
        /frame-ancestors 'none'/,
      );
      const html = await res.text();
      assert.match(html, /src="\/auth-callback.js"/);
      assert.doesNotMatch(html, /private-fixture|flow-value|https?:/);
    }
  }
  assert.deepEqual(counts, { exchange: 0, sessions: 0, profiles: 0 });
});

test("concurrent and late duplicate completions never share cookies or call Auth twice", async (t) => {
  const counts = mockService(t);
  const send = () => POST(post("code=dual&next=%2Fmap"));
  const results = await Promise.all([send(), send()]);
  results.push(await send());
  assert.deepEqual(counts, { exchange: 1, sessions: 1, profiles: 1 });
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
  for (const res of results) {
    assert.match(res.headers.get("cache-control")!, /no-store/);
    if (res.ok) {
      assert.deepEqual(await res.json(), { destination: "/map" });
      const cookie = res.cookies.get(storageKey);
      assert.ok(cookie);
      assert.equal(cookie.maxAge, undefined);
      assert.equal(cookie.expires, undefined);
    } else {
      assert.equal(res.headers.get("set-cookie"), null);
      assert.equal(await res.text(), "");
    }
  }
});

test("each domain can complete a scoped flow without consuming another verifier or shortening the persistent session", async (t) => {
  const counts = mockService(t);
  const encode = (value: string) =>
    "base64-" + Buffer.from(JSON.stringify(value)).toString("base64url");
  const slot = storageKey + "-flow-selected123-code-verifier";
  for (const host of ["refill-spot.vercel.app", "refill.doranbox.com"]) {
    const base = "https://" + host;
    const body = new URLSearchParams({
      code: "scoped-" + host,
      sb_flow_id: "selected123",
      next: base + "/map?q=a%26b",
    }).toString();
    const headers = post(body, {
      host,
      origin: base,
      cookie: [
        storageKey + "-code-verifier=" + encode("other-verifier"),
        slot + "=" + encode("selected-verifier"),
      ].join("; "),
    }).headers;
    const res = await POST(
      new NextRequest(base + "/auth/callback", {
        method: "POST",
        headers,
        body,
      }),
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { destination: "/map?q=a%26b" });
    assert.ok((res.cookies.get(storageKey)?.maxAge ?? 0) > 0);
    assert.equal(res.cookies.get(slot)?.maxAge, 0);
    assert.equal(res.cookies.get(storageKey + "-code-verifier"), undefined);
  }
  assert.deepEqual(counts, { exchange: 2, sessions: 2, profiles: 2 });
});

test("bad origin, wrong site, missing action header, malformed code and recovery are rejected before exchange", async (t) => {
  const calls = mockService(t);
  for (const req of [
    post("code=foreign", { origin: "https://foreign.example" }),
    post("code=foreign", { "sec-fetch-site": "cross-site" }),
    post("code=missing", { "x-refill-callback": "" }),
    post("code=bad", { "content-type": "text/plain" }),
    post("code=two&code=values"),
    post("code="),
    post("code=reset&type=recovery"),
    post("code=reset&next=/reset-password"),
  ]) {
    const res = await POST(req);
    assert.ok([400, 403].includes(res.status));
    assert.equal(res.headers.get("set-cookie"), null);
  }
  assert.equal(calls.exchange, 0);
});

test("a failed exchange cannot clear a previous account or borrow another flow", async (t) => {
  const counts = mockService(t);
  for (const body of ["code=reject", "code=other&sb_flow_id=missingSlot"]) {
    const res = await POST(post(body));
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("set-cookie"), null);
  }
  assert.deepEqual(counts, { exchange: 1, sessions: 0, profiles: 0 });
  const duplicate = await POST(post("code=reject"));
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.headers.get("set-cookie"), null);
  assert.equal(counts.exchange, 1);
  const correctBrowser = await POST(post("code=other"));
  assert.equal(correctBrowser.status, 200);
  assert.deepEqual(counts, { exchange: 2, sessions: 1, profiles: 1 });
});

test("an unavailable claim stops before Auth and keeps the previous session", async (t) => {
  for (const status of [404, 503]) {
    await t.test(String(status), async (t) => {
      const counts = mockService(t, status);
      const res = await POST(post("code=unclaimed"));
      assert.equal(res.status, 503);
      assert.equal(res.headers.get("set-cookie"), null);
      assert.deepEqual(counts, { exchange: 0, sessions: 0, profiles: 0 });
    });
  }
});

test("holding only the code cannot block the browser with its verifier", async (t) => {
  const counts = mockService(t);
  const other =
    "base64-" + Buffer.from(JSON.stringify("guess")).toString("base64url");
  await POST(
    post("code=stolen", { cookie: `${storageKey}-code-verifier=${other}` }),
  );
  const owner = await POST(post("code=stolen"));
  assert.equal(owner.status, 200);
  assert.equal(counts.exchange, 2);
});

test("OAuth return paths stay internal and keep encoded query delimiters", async (t) => {
  mockService(t);
  const dest = "/store/17?q=a%26b";
  const res = await POST(
    post(new URLSearchParams({ code: "oauth", returnUrl: dest }).toString()),
  );
  assert.deepEqual(await res.json(), {
    destination: "/login?returnUrl=" + encodeURIComponent(dest),
  });
  const foreign = await POST(post("code=unsafe&next=https://foreign.example/"));
  assert.deepEqual(await foreign.json(), { destination: "/" });
});

test("prerender never posts and activation removes sensitive parameters even if storage is blocked", async () => {
  let activate: (() => Promise<void>) | undefined;
  const status = { textContent: "" };
  const calls: string[] = [];
  startCallback({
    crypto,
    TextEncoder,
    URLSearchParams,
    location: { pathname: "/auth/callback", search: "?code=fixture" },
    document: {
      prerendering: true,
      querySelector: () => status,
      addEventListener: (name: string, fn: () => Promise<void>) => {
        assert.equal(name, "prerenderingchange");
        activate = fn;
      },
    },
    history: {
      replaceState: (_: unknown, __: string, path: string) => calls.push(path),
    },
    fetch: () => calls.push("unexpected"),
  });
  assert.deepEqual(calls, []);
  assert.ok(activate);
  await activate();
  assert.deepEqual(calls, ["/auth/callback"]);
  assert.match(status.textContent, /사이트 데이터 저장/);
});
