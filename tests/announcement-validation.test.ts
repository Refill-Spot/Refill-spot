import assert from "node:assert/strict";
import { test } from "node:test";
import { invalidBodies, invoke } from "./api-route-fixture";

const collection = "announcements";
const detail = "announcements/[id]";
const id = "notice-2026";
const text = { title: "새 소식", content: "첫 줄\n둘째 줄" };

test("announcement writes check admin permissions before IDs and bodies", async () => {
  for (const method of ["POST", "PUT", "DELETE"]) {
    const result = await invoke(
      method === "POST" ? collection : detail,
      method,
      {
        id: " ",
        body: method === "DELETE" ? undefined : "{",
        auth: 403,
      },
    );
    assert.equal(result.status, 403);
    assert.equal(result.authChecks, 1);
    assert.equal(result.bodyUsed, false);
    assert.deepEqual(result.queries, []);
  }
});

test("announcement IDs stay opaque and invalid path segments do not reach the DB", async () => {
  for (const method of ["GET", "PUT", "DELETE"]) {
    for (const bad of ["", " ", " abc", "a\nb", "a/b", "..", "bad\0id"]) {
      const result = await invoke(detail, method, { id: bad });
      assert.equal(result.status, 400);
      assert.deepEqual(result.queries, []);
    }
  }
  for (const key of [id, "0012", "10000000-0000-4000-8000-000000000001"]) {
    const data = { id: key, is_published: true };
    const result = await invoke(detail, "GET", {
      id: key,
      auth: 401,
      results: [{ data }],
    });
    assert.deepEqual(result.queries[0].filters, { id: key });
    assert.deepEqual(result.body, { success: true, data });
    assert.equal(result.authChecks, 0);
  }
  const draft = await invoke(detail, "GET", {
    id,
    auth: 403,
    results: [{ data: { id, is_published: false } }],
  });
  assert.equal(draft.status, 403);
  assert.equal(draft.authChecks, 1);
});

test("announcement create and edit reject malformed JSON, blank text and non-boolean flags", async () => {
  const invalid = [
    ...invalidBodies,
    ...[
      { title: "  " },
      { content: "\n" },
      { title: [] },
      { content: 1 },
      { is_published: "false" },
      { is_published: null },
      { is_important: 1 },
    ].map((fields) => JSON.stringify({ ...text, ...fields })),
  ];
  for (const method of ["POST", "PUT"]) {
    for (const body of invalid) {
      const result = await invoke(
        method === "POST" ? collection : detail,
        method,
        { id, body },
      );
      assert.equal(result.status, 400, body);
      assert.equal(result.body.success, false);
      assert.equal(typeof result.body.error.message, "string");
      assert.deepEqual(result.queries, []);
    }
  }
});

test("new announcements default to draft and only explicit publication sets a date", async () => {
  for (const published of [undefined, false, true]) {
    const result = await invoke(collection, "POST", {
      body: JSON.stringify({
        ...text,
        is_published: published,
        author_id: "other",
      }),
      results: [{ data: { id } }],
    });
    assert.equal(result.status, 201);
    assert.deepEqual(result.body, { success: true, data: { id } });
    const row = result.queries[0].insert!;
    assert.equal(row.author_id, "reporter");
    assert.equal(row.is_important, false);
    assert.equal(row.is_published, published ?? false);
    assert.equal(row.content, text.content);
    if (published) {
      assert.ok(Number.isFinite(Date.parse(String(row.published_at))));
    } else {
      assert.equal(row.published_at, null);
    }
  }
});

test("editing only text cannot overwrite publication, importance, date or author", async () => {
  const result = await invoke(detail, "PUT", {
    id,
    body: JSON.stringify({ ...text, author_id: "other", published_at: null }),
    results: [{ data: { is_published: true } }, { data: { id, ...text } }],
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.queries[1].filters, { id });
  assert.deepEqual(result.queries[1].update, text);
});

test("announcement edits change the publication date only on explicit transitions", async () => {
  for (const previous of [true, false]) {
    for (const published of [true, false]) {
      const result = await invoke(detail, "PUT", {
        id,
        body: JSON.stringify({
          ...text,
          is_published: published,
          is_important: false,
        }),
        results: [{ data: { is_published: previous } }, { data: { id } }],
      });
      assert.equal(result.status, 200);
      const update = result.queries[1].update!;
      assert.equal(update.is_important, false);
      if (previous === published) {
        assert.equal(Object.hasOwn(update, "is_published"), false);
        assert.equal(Object.hasOwn(update, "published_at"), false);
        continue;
      }
      assert.deepEqual(result.queries[1].filters, { id, is_published: previous });
      assert.equal(update.is_published, published);
      if (published) {
        assert.ok(Number.isFinite(Date.parse(String(update.published_at))));
      } else {
        assert.equal(update.published_at, null);
      }
    }
  }
});

test("resubmitting the same flag preserves a concurrent publish or unpublish", async () => {
  for (const previous of [true, false]) {
    // A second admin changed publication between the initial read and the update.
    const current = {
      id,
      is_published: !previous,
      published_at: previous ? null : "2026-12-01T12:00:00.000Z",
    };
    const result = await invoke(detail, "PUT", {
      id,
      body: JSON.stringify({ ...text, is_published: previous }),
      results: [
        { data: { is_published: previous } },
        { data: { ...current, ...text } },
      ],
    });
    assert.equal(result.status, 200);
    const write = result.queries[1];
    assert.deepEqual(write.filters, { id });
    assert.deepEqual(write.update, text);
    assert.deepEqual(result.body.data, { ...current, ...write.update });
  }
});

test("a competing publication change rejects the entire stale update without retry", async () => {
  for (const previous of [true, false]) {
    const result = await invoke(detail, "PUT", {
      id,
      body: JSON.stringify({ ...text, is_published: !previous }),
      // The update no longer matches the state returned by the first read.
      results: [{ data: { is_published: previous } }, { data: null }],
    });
    assert.equal(result.status, 409);
    assert.equal(result.body.success, false);
    assert.equal(typeof result.body.error.message, "string");
    assert.equal(result.queries.length, 2);
    assert.deepEqual(result.queries[1].filters, { id, is_published: previous });
  }
});

test("a text edit on an announcement deleted after lookup returns 404", async () => {
  const result = await invoke(detail, "PUT", {
    id,
    body: JSON.stringify(text),
    results: [{ data: { is_published: true } }, { data: null }],
  });
  assert.equal(result.status, 404);
  assert.deepEqual(result.queries[1].filters, { id });
});

test("a failed publication write is a server error, not a conflict", async () => {
  const result = await invoke(detail, "PUT", {
    id,
    body: JSON.stringify({ ...text, is_published: true }),
    results: [{ data: { is_published: false } }, { error: { code: "DB" } }],
  });
  assert.equal(result.status, 500);
  assert.equal(result.queries.length, 2);
});

test("announcement lookup errors and missing DELETE targets cannot report success", async () => {
  for (const [code, status] of [
    ["22P02", 400],
    ["PGRST116", 404],
    ["DB", 500],
  ] as const) {
    for (const method of ["GET", "PUT"]) {
      const result = await invoke(detail, method, {
        id,
        body: method === "GET" ? undefined : JSON.stringify(text),
        results: [{ error: { code } }],
      });
      assert.equal(result.status, status);
      assert.equal(result.queries.length, 1);
    }
  }
  const missing = await invoke(detail, "DELETE", { id });
  assert.equal(missing.status, 404);
  const removed = await invoke(detail, "DELETE", {
    id,
    results: [{ data: { id } }],
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.success, true);
  assert.deepEqual(removed.queries[0].filters, { id });
  assert.equal(removed.queries[0].deleted, true);
});
