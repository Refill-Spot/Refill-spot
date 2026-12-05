import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { getSafeReturnUrl } from "../lib/utils";
import { GET } from "../app/auth/callback/route";

const origin = "https://refill.example";

test("internal return paths work without a browser and malformed escapes never throw", () => {
  assert.equal(
    getSafeReturnUrl("/map?query=강남 역", "/"),
    "/map?query=강남 역",
  );
  assert.equal(getSafeReturnUrl("%2Ffavorites", "/"), "/");
  assert.equal(getSafeReturnUrl("/map?query=%", "/"), "/");
  assert.equal(
    getSafeReturnUrl(`${origin}/favorites`, "/", origin),
    `${origin}/favorites`,
  );
});

test("login return URLs preserve encoded query delimiters and path segments", () => {
  for (const destination of [
    "/store/17?query=a%26b&from=map",
    "/store/17?query=%ED%99%8D%EB%8C%80&discount=10%25",
    "/guide/part%2Fone?value=a%3Db%23c",
  ]) {
    const login = new URL("/login", origin);
    login.searchParams.set("returnUrl", destination);
    assert.equal(
      getSafeReturnUrl(login.searchParams.get("returnUrl"), "/", origin),
      destination,
    );
  }
});

test("external, encoded and control-character redirect targets fail closed", () => {
  for (const target of [
    "https://attacker.example/reset-password",
    "//attacker.example",
    "/\\attacker.example",
    "%2F%2Fattacker.example",
    "%252F%252Fattacker.example",
    "/%252fattacker.example",
    "javascript:alert(1)",
    "/%0d%0aLocation:https://attacker.example",
    " https://attacker.example",
    "/".repeat(2049),
  ]) {
    assert.equal(getSafeReturnUrl(target, "/", origin), "/", target);
  }
});

test("password recovery never forwards an authorization code outside this site", async () => {
  for (const target of [
    "https://attacker.example/reset-password",
    "//attacker.example/reset-password",
    "/%2fattacker.example/reset-password",
    "/map",
  ]) {
    const url = new URL("/auth/callback", origin);
    url.searchParams.set("code", "test-recovery-code");
    url.searchParams.set("type", "recovery");
    url.searchParams.set("next", target);
    const response = await GET(new NextRequest(url));
    const destination = new URL(response.headers.get("location")!, url);
    assert.equal(destination.origin, origin);
    assert.equal(destination.pathname, "/reset-password");
    assert.deepEqual([...destination.searchParams], [
      ["code", "test-recovery-code"],
    ]);
    assert.match(response.headers.get("cache-control")!, /no-store/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  }
});

test("recovery keeps the browser origin when the callback sees a different server origin", async () => {
  const browserUrl = new URL("http://127.0.0.1:4321/auth/callback");
  const serverUrl = new URL("http://localhost:4321/auth/callback");
  const code = "code&next=/other#+";
  const flowId = "flow&code=other/+";
  serverUrl.searchParams.set("next", "/reset-password?extra=discard");
  serverUrl.searchParams.set("code", code);
  serverUrl.searchParams.set("sb_flow_id", flowId);
  const response = await GET(
    new NextRequest(serverUrl, {
      headers: { "x-forwarded-host": "forwarded.example" },
    }),
  );
  assert.equal(response.status, 307);
  const location = response.headers.get("location")!;
  assert.match(location, /^\/reset-password\?/);
  const destination = new URL(location, browserUrl);
  assert.equal(destination.origin, browserUrl.origin);
  assert.equal(destination.hash, "");
  assert.deepEqual([...destination.searchParams], [
    ["code", code],
    ["sb_flow_id", flowId],
  ]);
});
