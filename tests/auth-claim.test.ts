import assert from "node:assert/strict";
import { test } from "node:test";
import { claimCallback as claim } from "../public/auth-claim.mjs";
import { startCallback } from "../public/auth-callback.js";

// The test doubles expose only the APIs exercised by the claim, not a full Window.
function claimCallback(code: string, platform: object) {
  return claim(code, platform as typeof globalThis);
}

function fixture() {
  const records = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();
  const request = (
    _key: string,
    _opts: unknown,
    task: () => Promise<boolean>,
  ) => {
    const next = queue.then(task, task);
    queue = next;
    return next;
  };
  const platform = {
    crypto,
    navigator: { locks: { request } },
    localStorage: {
      getItem: (key: string) => records.get(key) ?? null,
      setItem: (key: string, value: string) => {
        records.set(key, value);
      },
    },
    indexedDB: {
      open: () => {
        throw new Error("blocked");
      },
    },
  };
  return { records, platform };
}

test("Web Lock serializes fallback claims across tabs without storing raw credentials", async () => {
  const { platform, records } = fixture();
  const code = "sensitive-fixture-code";
  const outcomes = await Promise.all([
    claimCallback(code, platform),
    claimCallback(code, platform),
  ]);
  assert.deepEqual(outcomes.sort(), [false, true]);
  assert.equal(await claimCallback(code, platform), false);
  assert.equal(await claimCallback("new-flow", platform), true);
  assert.equal(records.size, 1);
  const values = JSON.parse([...records.values()][0]);
  assert.equal(values.length, 2);
  for (const value of values) {
    assert.deepEqual(Object.keys(value).sort(), ["key", "until"]);
    assert.match(value.key, /^[a-f0-9]{64}$/);
    assert.ok(value.until > Date.now());
  }
});

test("no unlocked localStorage fallback, no exchange on denied storage, and quota failure stays closed", async () => {
  const { platform, records } = fixture();
  await assert.rejects(claimCallback("unsafe", { ...platform, navigator: {} }));
  assert.equal(records.size, 0);
  platform.localStorage.setItem = () => {
    throw new Error("quota");
  };
  await assert.rejects(claimCallback("quota", platform));
  assert.equal(records.size, 0);
});

test("an IndexedDB blocked event settles without allowing a late open to claim", async () => {
  const { platform } = fixture();
  let closed = false;
  const open = {
    onblocked: () => {},
    onsuccess: () => {},
    result: {
      close: () => {
        closed = true;
      },
      transaction: () => {
        assert.fail("late transaction");
      },
    },
  };
  const indexedDB = {
    open: () => {
      queueMicrotask(() => open.onblocked());
      return open;
    },
  };
  assert.equal(await claimCallback("slow", { ...platform, indexedDB }), true);
  open.onsuccess();
  assert.ok(closed);
  assert.equal(await claimCallback("slow", platform), false);
});

test("expired fallback marks are pruned and live claims are not evicted at capacity", async () => {
  const { platform, records } = fixture();
  await claimCallback("expired", platform);
  const key = [...records.keys()][0];
  const entry = JSON.parse(records.get(key)!)[0];
  records.set(key, JSON.stringify([{ ...entry, until: 0 }]));
  assert.equal(await claimCallback("expired", platform), true);
  assert.equal(JSON.parse(records.get(key)!).length, 1);
  records.set(key, JSON.stringify(Array(128).fill(entry)));
  await assert.rejects(claimCallback("over-limit", platform));
  assert.equal(await claimCallback("expired", platform), false);
});

test("completion errors are distinguished and a lost response never triggers another POST", async () => {
  for (const [status, message] of [
    [401, /다시 가입하지/],
    [409, /먼저 연 탭/],
    [503, /로그인 상태/],
    [0, /로그인 상태/],
  ] as const) {
    const { platform } = fixture();
    const statusNode = { textContent: "" };
    let sent = 0;
    const page = {
      ...platform,
      document: { querySelector: () => statusNode },
      location: { pathname: "/auth/callback", search: "?code=qa-sample" },
      history: { replaceState: () => {} },
      fetch: async () => {
        sent++;
        if (status === 0) {
          throw new Error("interrupted");
        }
        return new Response(null, { status });
      },
    };
    await startCallback(page);
    assert.match(statusNode.textContent, message);
    await startCallback(page);
    assert.equal(sent, 1);
    assert.match(statusNode.textContent, /먼저 연 탭/);
  }
});
