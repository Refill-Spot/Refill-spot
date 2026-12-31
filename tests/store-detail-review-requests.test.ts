import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { NextResponse } from "next/server";
import ts from "typescript";
import * as reviewContract from "../lib/review-contract";
import { storeVisibility } from "../lib/store-visibility";
import * as utils from "../lib/utils";
import { invoke } from "./api-route-fixture";

type Element = { type: any; props: Record<string, any>; key?: string };
const jsx = (type: unknown, props: object, key?: string) => ({
  type,
  props,
  key,
});
const compiled = new Map<string, string>();
function nodes(tree: any): Element[] {
  if (Array.isArray(tree)) {
    return tree.flatMap(nodes);
  }
  return tree?.props ? [tree, ...nodes(tree.props.children)] : [];
}
function text(tree: any): string {
  if (Array.isArray(tree)) {
    return tree.map(text).join("");
  }
  if (tree?.props) {
    return text(tree.props.children);
  }
  return typeof tree === "string" || typeof tree === "number"
    ? String(tree)
    : "";
}

// Run each real component with independent hook state, including keyed unmounts.
function component() {
  let slots: any[] = [];
  let index = 0;
  let key: unknown;
  const effects: (() => void)[] = [];
  const changed = (slot: number, deps: unknown[]) =>
    !slots[slot] || deps.some((value, i) => value !== slots[slot].deps[i]);
  const react = {
    useState(initial: any) {
      const i = index++;
      if (!(i in slots)) {
        slots[i] = typeof initial === "function" ? initial() : initial;
      }
      const state = slots;
      return [
        state[i],
        (next: any) => {
          state[i] = typeof next === "function" ? next(state[i]) : next;
        },
      ];
    },
    useRef(initial: any) {
      return (slots[index++] ??= { current: initial });
    },
    useCallback(fn: any, deps: unknown[]) {
      const i = index++;
      if (changed(i, deps)) {
        slots[i] = { deps, fn };
      }
      return slots[i].fn;
    },
    useEffect(fn: () => unknown, deps: unknown[]) {
      const i = index++;
      if (changed(i, deps)) {
        const previous = slots[i];
        slots[i] = { deps };
        effects.push(() => {
          previous?.cleanup?.();
          slots[i].cleanup = fn();
        });
      }
    },
  };
  function unmount() {
    for (const slot of slots) {
      slot?.cleanup?.();
    }
    slots = [];
  }
  return {
    react: { ...react, useLayoutEffect: react.useEffect },
    unmount,
    render(element: Element) {
      if (key !== element.key) {
        unmount();
      }
      key = element.key;
      index = 0;
      const tree = element.type(element.props);
      effects.splice(0).forEach((run) => run());
      return tree;
    },
  };
}

function setup() {
  const detail = component();
  const list = component();
  const dialog = component();
  const calls: string[] = [];
  const reads: string[] = [];
  const errors: string[] = [];
  const state = {
    id: "12",
    owner: "reporter",
    count: 1 as number | undefined,
    rating: 4,
    visible: true,
    liked: false,
    failLike: false,
    failAdminDelete: false,
    adminDeleteDelay: null as Promise<void> | null,
    failList: false,
    failDetail: false,
    menus: [{ name: "Tea" }] as unknown,
    saveDelay: null as Promise<void> | null,
    delay: null as Promise<void> | null,
    signals: [] as AbortSignal[],
  };
  const row = {
    id: 9,
    user_id: "reporter",
    rating: 3,
    content: "Test review",
    image_urls: ["https://media.example.test/existing.png"],
    created_at: "2026-01-01T00:00:00Z",
    profiles: { username: "Reviewer" },
  };
  // Exercise both GET handlers with a local Supabase double, including the visibility check.
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: state.owner } } }) },
    from(table: string) {
      reads.push(table);
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        maybeSingle: () => ({ data: { id: Number(state.id) } }),
        order: () => ({ data: state.visible ? [row] : [] }),
        in: () => ({
          data: state.liked ? [{ review_id: 9, user_id: "reporter" }] : [],
        }),
      };
    },
  };
  const modules: Record<string, any> = {
    "next/server": { NextResponse },
    "next/image": { default: "NextImage" },
    "@/lib/supabase/server": { createRouteHandlerSupabaseClient: () => client },
    "@/lib/review-contract": reviewContract,
    "@/lib/store-visibility": { storeVisibility },
    "@/lib/review-images": {},
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "next/navigation": {
      useParams: () => ({ id: state.id }),
      useRouter: () => ({}),
    },
    "@/contexts/AuthContext": {
      useAuth: () => ({
        user: { id: state.owner },
        profile: { is_admin: true },
        loading: false,
      }),
    },
    "@/hooks/use-favorites": {
      useFavorites: () => ({ isFavorite: () => false }),
    },
    "@/hooks/use-translation": {
      useTranslation: () => ({ t: (key: string) => key, locale: "ko" }),
    },
    "@/components/ui/use-toast": { toast() {} },
    "@/lib/utils": utils,
    "@/lib/logger": { logger: { error() {} } },
    "@/lib/business-hours": {
      businessHoursEntries: () => [],
      weekdayOf: () => "Mon",
    },
    "@/lib/image-utils": { shouldBeUnoptimized: () => false },
    "date-fns": { formatDistanceToNow: () => "now" },
  };
  function load(path: string, host = detail) {
    if (!compiled.has(path)) {
      compiled.set(
        path,
        ts.transpileModule(readFileSync(path, "utf8"), {
          fileName: path,
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
          },
        }).outputText,
      );
    }
    const exports: any = {};
    runInNewContext(compiled.get(path)!, {
      exports,
      AbortController,
      fetch: request,
      URL,
      console: { error() {}, warn() {}, log() {} },
      window: {
        confirm: () => true,
        location: { pathname: "/store/12", search: "" },
      },
      require(name: string) {
        if (name === "react") {
          return host.react;
        }
        if (name === "@/hooks/use-reviews" && host === dialog) {
          return load("hooks/use-reviews.ts", dialog);
        }
        return modules[name] ?? new Proxy({}, { get: (_, key) => String(key) });
      },
    });
    return exports;
  }
  const reviews = load("app/api/stores/[id]/reviews/route.ts");
  modules["@/hooks/use-reviews"] = load("hooks/use-reviews.ts", list);
  modules["@/components/store-reviews"] = load(
    "components/store-reviews.tsx",
    list,
  );
  const { StoreReviews } = modules["@/components/store-reviews"];
  modules["@/components/review-write-dialog"] = load(
    "components/review-write-dialog.tsx",
    dialog,
  );
  const { ReviewWriteDialog } = modules["@/components/review-write-dialog"];
  const Page = load("app/store/[id]/page.tsx").default;
  async function request(url: string, init: RequestInit = {}) {
    calls.push(url);
    if (init.signal) {
      state.signals.push(init.signal);
    }
    const { id } = state;
    if (url === "/api/reviews/9/like" && init.method === "POST") {
      if (state.failLike) {
        return Response.json({ error: "failed" }, { status: 500 });
      }
      state.liked = !state.liked;
      return Response.json({ liked: state.liked });
    }
    if (url === "/api/admin/reviews/9" && init.method === "DELETE") {
      await state.adminDeleteDelay;
      if (state.failAdminDelete) {
        return Response.json({ success: true }, { status: 500 });
      }
      state.visible = false;
      state.count = 0;
      return Response.json({ success: true });
    }
    if (url === `/api/stores/${id}/reviews` && init.method === "POST") {
      // Simulate a transport that delivers the old result despite cancellation.
      await state.saveDelay;
      return Response.json({ success: true });
    }
    if (url === `/api/stores/${id}/reviews` && !init.method) {
      if (state.failList) {
        await state.delay;
        return new Response(null, { status: 500 });
      }
      const response = await reviews.GET(
        {},
        { params: Promise.resolve({ id }) },
      );
      await state.delay;
      return response;
    }
    if (url.split("?")[0] === `/api/stores/${id}` && !init.method) {
      if (state.failDetail) {
        return new Response(null, { status: 500 });
      }
      const result = await invoke("stores/[id]", "GET", {
        id,
        query: new URL(url, "https://test.invalid").search,
        results: [
          {
            data: {
              id: Number(id),
              name: "Cafe",
              categories: [],
              refillItems: state.menus,
            },
          },
          { data: [row] },
        ],
        summary:
          state.count === undefined
            ? { error: { code: "timeout" } }
            : {
                data: [
                  {
                    store_id: Number(id),
                    review_count: state.count,
                    avg_rating: state.count ? state.rating : null,
                  },
                ],
              },
      });
      reads.push(
        ...result.queries.map((q) => q.table),
        ...result.rpcs.map((r) => r.name),
      );
      return Response.json(result.body, { status: result.status });
    }
    errors.push(url);
    throw new Error(url);
  }
  let page: Element;
  let section: Element;
  let form: Element;
  let editor: Element;
  function render() {
    const root = Page();
    page = detail.render(root);
    const children = nodes(page);
    const child = children.find((el) => el.type === StoreReviews);
    if (!child) {
      list.unmount();
      dialog.unmount();
      return;
    }
    section = list.render(child);
    form = children.find((el) => el.type === ReviewWriteDialog)!;
    editor = dialog.render(form);
  }
  async function settle() {
    for (let i = 0; i < 5; i++) {
      render();
      await setImmediate();
    }
    assert.deepEqual(errors, []);
    assert.ok(form, "detail must render the review dialog");
  }
  function click(label: string, tree = section) {
    const button = nodes(tree).find(
      (el) =>
        ["button", "Button"].includes(el.type) &&
        text(el).trim().startsWith(label),
    );
    assert.ok(button, label);
    button.props.onClick({ stopPropagation() {}, preventDefault() {} });
  }
  return {
    state,
    calls,
    reads,
    render,
    settle,
    click,
    detail: () => text(page),
    section: () => text(section),
    liked: () =>
      nodes(section).some(
        (el) =>
          el.type === "button" &&
          text(el).startsWith("좋아요") &&
          el.props["aria-pressed"] === true,
      ),
    form: () => form.props,
    editor: (type: string) =>
      nodes(editor).find((el) => el.type === type)!.props,
    inline: (type: string) => nodes(section).filter((el) => el.type === type),
    clickPage: (label: string) => click(label, page),
    clear: () => {
      calls.length = reads.length = 0;
    },
  };
}

const detailUrl = "/api/stores/12?includeReviews=false";
const listUrl = "/api/stores/12/reviews";
const summaryRpc = "get_store_review_summaries";
const expectedReads = [
  "stores",
  summaryRpc,
  "stores",
  "reviews",
  "review_likes",
].sort();

test("one detail, one summary and one body list even with the editor open", async () => {
  const ui = setup();
  await ui.settle();
  assert.equal(ui.form().open, false);
  ui.clickPage("리뷰 수정");
  await ui.settle();
  assert.equal(ui.form().open, true);
  assert.equal(ui.form().refillItems[0].name, "Tea");
  ui.form().onOpenChange(false);
  await ui.settle();
  assert.deepEqual(ui.calls, [detailUrl, listUrl]);
  assert.deepEqual(ui.reads.sort(), expectedReads);
});

test("editor save revalidates both resources once and preserves filters and sort", async () => {
  const ui = setup();
  await ui.settle();
  ui.click("필터 열기");
  ui.render();
  ui.click("3점");
  ui.click("평점 높은순");
  await ui.settle();
  ui.clear();
  ui.state.rating = 4.5;
  ui.form().onReviewSubmitted();
  await ui.settle();
  assert.deepEqual(ui.calls.sort(), [detailUrl, listUrl].sort());
  assert.deepEqual(ui.reads.sort(), expectedReads);
  assert.match(ui.detail(), /4\.5자체 리뷰 평점/);
  assert.match(ui.section(), /필터 결과 1건/);
  assert.match(ui.section(), /높은평점/);
});

test("moderator removal of the last review reloads once and clears the score", async () => {
  const ui = setup();
  await ui.settle();
  ui.clear();
  ui.click("삭제");
  await ui.settle();
  assert.deepEqual(ui.calls, ["/api/admin/reviews/9", detailUrl, listUrl]);
  assert.deepEqual(ui.reads.sort(), expectedReads);
  assert.match(ui.detail(), /자체 리뷰 0개/);
  assert.match(ui.section(), /no_reviews/);
  assert.equal(ui.form().existingReview, null);
});

test("RPC totals survive truncated results and missing profile rows", async () => {
  for (const count of [1001, 10001]) {
    const ui = setup();
    ui.state.count = count;
    ui.state.owner = "another";
    await ui.settle();
    assert.ok(ui.detail().includes(`자체 리뷰 ${count}개`));
    assert.ok(ui.section().includes(`4.0전체 리뷰 ${count}건`));
    assert.match(ui.section(), /불러온 리뷰 1건 기준/);
    ui.clickPage("리뷰 작성");
    await ui.settle();
    assert.equal(ui.form().open, false);
    ui.state.visible = false;
    ui.form().onReviewSubmitted();
    await ui.settle();
    assert.match(ui.section(), /표시할 수 있는 리뷰 본문이 없습니다/);
    assert.doesNotMatch(ui.section(), /no_reviews/);
  }
});

test("missing summary is not zero and its retry leaves the review list alone", async () => {
  const ui = setup();
  ui.state.count = undefined;
  await ui.settle();
  assert.match(ui.section(), /평점 정보 없음/);
  assert.doesNotMatch(ui.detail(), /자체 리뷰 0개/);
  ui.clear();
  ui.state.count = 1;
  ui.clickPage("집계 다시 시도");
  await ui.settle();
  assert.deepEqual(ui.calls, [detailUrl]);
  assert.match(ui.section(), /전체 리뷰 1건/);
  ui.state.failDetail = true;
  ui.form().onReviewSubmitted();
  await ui.settle();
  assert.doesNotMatch(ui.detail(), /자체 리뷰 1개/);
  assert.match(ui.detail(), /집계 다시 시도/);
});

test("list failure and retry keep the summary and never resubmit a write", async () => {
  const ui = setup();
  ui.state.failList = true;
  await ui.settle();
  assert.match(ui.detail(), /자체 리뷰 1개/);
  assert.match(ui.section(), /리뷰를 불러오지 못했습니다/);
  assert.equal(ui.form().existingReview, undefined);
  ui.clear();
  ui.state.failList = false;
  ui.click("다시 시도");
  await ui.settle();
  assert.deepEqual(ui.calls, [listUrl]);
  assert.equal(ui.form().existingReview.id, 9);
});

test("rapid likes issue one POST and one list GET, no detail request or summary", async () => {
  const ui = setup();
  await ui.settle();
  const like = "/api/reviews/9/like";
  ui.clear();
  ui.click("좋아요");
  ui.click("좋아요");
  await ui.settle();
  assert.deepEqual(ui.calls, [like, listUrl]);
  assert.deepEqual(ui.reads, ["stores", "reviews", "review_likes"]);
  assert.equal(ui.liked(), true);
  ui.clear();
  ui.state.failLike = true;
  ui.click("좋아요");
  await ui.settle();
  assert.deepEqual(ui.calls, [like]);
  assert.equal(ui.liked(), true);
  ui.state.failLike = false;
  ui.click("좋아요");
  await ui.settle();
  assert.deepEqual(ui.calls, [like, like, listUrl]);
  assert.equal(ui.liked(), false);
});

test("account and store changes cancel old reads and isolate drafts and likes", async () => {
  const ui = setup();
  await ui.settle();
  ui.clickPage("리뷰 수정");
  await ui.settle();
  let release!: () => void;
  ui.state.delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  ui.click("좋아요");
  await ui.settle();
  const delayed = ui.state.signals.at(-1)!;
  ui.state.delay = null;
  ui.state.owner = "second";
  ui.clear();
  await ui.settle();
  assert.equal(delayed.aborted, true);
  assert.deepEqual(ui.calls, [listUrl]);
  assert.equal(ui.form().open, false);
  assert.equal(ui.form().existingReview, null);
  release();
  await ui.settle();
  assert.equal(ui.liked(), false);
  const previous = ui.state.signals.at(-1)!;
  ui.clear();
  ui.state.id = "13";
  await ui.settle();
  assert.equal(previous.aborted, true);
  assert.equal(ui.form().storeId, 13);
  assert.deepEqual(ui.calls, [
    "/api/stores/13?includeReviews=false",
    "/api/stores/13/reviews",
  ]);
});

test("a delayed like refresh cannot restore a review deleted in the meantime", async () => {
  const ui = setup();
  await ui.settle();
  let release!: () => void;
  ui.state.delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  ui.click("좋아요");
  await ui.settle();
  const delayed = ui.state.signals.at(-1)!;
  ui.state.delay = null;
  ui.state.count = 0;
  ui.state.visible = false;
  ui.form().onReviewSubmitted();
  await ui.settle();
  assert.equal(delayed.aborted, true);
  release();
  await ui.settle();
  assert.equal(ui.form().existingReview, null);
  assert.match(ui.section(), /no_reviews/);
  assert.doesNotMatch(ui.section(), /Test review/);
});

test("a delayed save from the previous account leaves the new draft alone", async () => {
  const ui = setup();
  await ui.settle();
  ui.clickPage("리뷰 수정");
  await ui.settle();
  let complete!: () => void;
  ui.state.saveDelay = new Promise<void>((resolve) => {
    complete = resolve;
  });
  ui.clear();
  const pending = ui.editor("form").onSubmit({ preventDefault() {} });
  assert.deepEqual(ui.calls, [listUrl]);
  const signal = ui.state.signals.at(-1)!;
  ui.state.owner = "second";
  await ui.settle();
  ui.clickPage("리뷰 작성");
  await ui.settle();
  ui.editor("Textarea").onChange({ target: { value: "second draft" } });
  await ui.settle();
  ui.clear();
  complete();
  await pending;
  await ui.settle();
  assert.equal(ui.form().open, true);
  assert.equal(ui.editor("Textarea").value, "second draft");
  assert.deepEqual(ui.calls, []);
  assert.equal(signal.aborted, true);
});

test("moderator deleting their own last review clears the inline editor", async () => {
  const ui = setup();
  await ui.settle();
  assert.equal(ui.form().existingReview.imageUrls.length, 1);
  assert.equal(
    ui.inline("NextImage")[0].props.src,
    "https://media.example.test/existing.png",
  );
  ui.click("삭제");
  await ui.settle();
  ui.click("write_first_review");
  await ui.settle();
  const fields = nodes(ui.inline("form")[0]);
  assert.equal(ui.inline("Textarea")[0].props.value, "");
  assert.equal(fields.some((el) => el.type === "NextImage"), false);
  const stars = fields.filter((el) => el.type === "Star");
  assert.equal(stars.length, 5);
  assert.equal(
    stars.some((el) => el.props.className?.includes("fill-yellow-400")),
    false,
  );
});

test("a pending self-delete blocks both edit entry and a duplicate deletion", async () => {
  const ui = setup();
  await ui.settle();
  let release!: () => void;
  ui.state.adminDeleteDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  ui.clear();
  ui.click("삭제");
  await ui.settle();
  ui.clickPage("리뷰 수정");
  ui.click("삭제");
  await ui.settle();
  assert.equal(ui.form().open, false);
  assert.deepEqual(ui.calls, ["/api/admin/reviews/9"]);
  release();
  await ui.settle();
  assert.deepEqual(ui.calls, ["/api/admin/reviews/9", detailUrl, listUrl]);
  assert.equal(ui.form().existingReview, null);
  assert.equal(ui.form().open, false);
  ui.clickPage("리뷰 작성");
  await ui.settle();
  assert.equal(ui.form().open, true);
  assert.equal(ui.editor("Textarea").value, "");
});

test("an overlapping editor is cleared only after confirmed self-deletion", async () => {
  for (const fail of [true, false]) {
    const ui = setup();
    await ui.settle();
    let release!: () => void;
    ui.state.adminDeleteDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    ui.state.failAdminDelete = fail;
    ui.clear();
    ui.click("삭제");
    // Simulate an edit click already queued before the button became disabled.
    ui.clickPage("리뷰 수정");
    await ui.settle();
    await ui.editor("form").onSubmit({ preventDefault() {} });
    assert.deepEqual(ui.calls, ["/api/admin/reviews/9"]);
    release();
    await ui.settle();
    if (fail) {
      assert.equal(ui.form().open, true);
      assert.equal(ui.editor("Textarea").value, "Test review");
      assert.equal(ui.form().existingReview.imageUrls.length, 1);
      assert.deepEqual(ui.calls, ["/api/admin/reviews/9"]);
      await ui.editor("form").onSubmit({ preventDefault() {} });
      assert.deepEqual(ui.calls, ["/api/admin/reviews/9", listUrl]);
    } else {
      assert.equal(ui.form().open, false);
      assert.equal(ui.form().existingReview, null);
      assert.equal(ui.editor("Textarea").value, "");
      assert.deepEqual(ui.calls, ["/api/admin/reviews/9", detailUrl, listUrl]);
    }
  }
});

test("an old account's pending self-delete cannot lock or close the new editor", async () => {
  const ui = setup();
  await ui.settle();
  let release!: () => void;
  ui.state.adminDeleteDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  ui.click("삭제");
  await ui.settle();
  ui.state.owner = "second";
  await ui.settle();
  ui.clickPage("리뷰 작성");
  await ui.settle();
  ui.editor("Textarea").onChange({ target: { value: "second draft" } });
  ui.clear();
  release();
  await ui.settle();
  assert.equal(ui.form().open, true);
  assert.equal(ui.editor("Textarea").value, "second draft");
  assert.deepEqual(ui.calls, []);
});

test("a failed moderator deletion cannot clear the editor or revalidate", async () => {
  const ui = setup();
  await ui.settle();
  ui.state.failAdminDelete = true;
  ui.clear();
  ui.click("삭제");
  await ui.settle();
  assert.deepEqual(ui.calls, ["/api/admin/reviews/9"]);
  assert.equal(ui.form().existingReview.id, 9);
  assert.match(ui.section(), /Test review/);
});

test("deleting another user's review preserves an inline draft", async () => {
  const ui = setup();
  ui.state.owner = "moderator";
  ui.state.visible = false;
  ui.state.count = 0;
  await ui.settle();
  ui.click("write_first_review");
  await ui.settle();
  ui.inline("Textarea")[0].props.onChange({ target: { value: "own draft" } });
  ui.state.visible = true;
  ui.state.count = 1;
  ui.form().onReviewSubmitted();
  await ui.settle();
  ui.click("삭제");
  await ui.settle();
  assert.equal(ui.inline("Textarea")[0].props.value, "own draft");
});

test("failed like reload and retry preserve an open edit draft", async () => {
  const ui = setup();
  await ui.settle();
  let complete!: () => void;
  ui.state.failList = true;
  ui.state.delay = new Promise<void>((resolve) => {
    complete = resolve;
  });
  ui.click("좋아요");
  await ui.settle();
  ui.clickPage("리뷰 수정");
  await ui.settle();
  ui.editor("Textarea").onChange({ target: { value: "unsaved edit" } });
  await ui.settle();
  complete();
  await ui.settle();
  assert.match(ui.section(), /리뷰를 불러오지 못했습니다/);
  assert.equal(ui.form().existingReview.id, 9);
  assert.equal(ui.editor("Textarea").value, "unsaved edit");
  assert.equal(ui.form().existingReview.imageUrls.length, 1);
  ui.state.failList = false;
  ui.click("다시 시도");
  await ui.settle();
  assert.equal(ui.editor("Textarea").value, "unsaved edit");
  ui.form().onOpenChange(false);
  await ui.settle();
  ui.clickPage("리뷰 수정");
  await ui.settle();
  assert.equal(ui.editor("Textarea").value, "Test review");
});

test("non-array menu data cannot break detail or trigger a menu fetch", async () => {
  const ui = setup();
  ui.state.menus = { length: 1 };
  await ui.settle();
  ui.clickPage("리뷰 수정");
  await ui.settle();
  assert.equal(ui.form().open, true);
  assert.deepEqual(ui.calls, [detailUrl, listUrl]);
});
