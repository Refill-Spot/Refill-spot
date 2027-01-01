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
  const toasts: Record<string, any>[] = [];
  const state = {
    id: "12",
    guest: false,
    authLoading: false,
    failSignOut: false,
    owner: "reporter",
    // The account in the request cookies, when it differs from the page's.
    session: null as string | null,
    ownsReview: true,
    ownDelay: null as Promise<void> | null,
    ownResponse: null as Response | null,
    writes: [] as RequestInit[],
    count: 1 as number | undefined,
    rating: 4,
    visible: true,
    liked: false,
    failLike: false,
    deleteFailure: null as 409 | 500 | "network" | null,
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
    updated_at: version,
    profiles: { username: "Reviewer" },
  };
  // Exercise both GET handlers with a local Supabase double, including the visibility check.
  const client = {
    auth: {
      getUser: async () => ({
        data: { user: { id: state.session ?? state.owner } },
      }),
    },
    from(table: string) {
      reads.push(table);
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        maybeSingle: () => ({
          data:
            table === "stores"
              ? { id: Number(state.id) }
              : state.ownsReview &&
                  (state.session ?? state.owner) === row.user_id
                ? { ...row, profiles: undefined }
                : null,
        }),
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
    "./review-contract": reviewContract,
    "@/lib/store-visibility": { storeVisibility },
    "@/lib/review-images": {},
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "next/navigation": {
      useParams: () => ({ id: state.id }),
      useRouter: () => ({}),
    },
    "@/contexts/AuthContext": {
      useAuth: () => ({
        user: state.guest ? null : { id: state.owner },
        profile: state.guest ? null : { is_admin: true },
        loading: state.authLoading,
        signOut: async () => {
          if (state.failSignOut) {
            throw new Error("offline");
          }
          state.guest = true;
        },
      }),
    },
    "@/hooks/use-favorites": {
      useFavorites: () => ({ isFavorite: () => false }),
    },
    "@/hooks/use-translation": {
      useTranslation: () => ({ t: (key: string) => key, locale: "ko" }),
    },
    "@/components/ui/use-toast": {
      toast: (value: Record<string, any>) => toasts.push(value),
      useToast: () => ({ toasts }),
    },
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
        if (name === "@/hooks/use-reviews" && host !== list) {
          return load("hooks/use-reviews.ts", host);
        }
        return modules[name] ?? new Proxy({}, { get: (_, key) => String(key) });
      },
    });
    return exports;
  }
  const reviews = load("app/api/stores/[id]/reviews/route.ts");
  const own = load("app/api/stores/[id]/reviews/me/route.ts");
  modules["@/lib/own-review"] = load("lib/own-review.ts");
  modules["@/hooks/use-reviews"] = load("hooks/use-reviews.ts", list);
  modules["@/components/review-write-dialog"] = load(
    "components/review-write-dialog.tsx",
    dialog,
  );
  const { ReviewWriteDialog } = modules["@/components/review-write-dialog"];
  modules["@/components/store-reviews"] = load(
    "components/store-reviews.tsx",
    list,
  );
  const { StoreReviews } = modules["@/components/store-reviews"];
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
      if (state.deleteFailure) {
        return Response.json({ success: true }, { status: 500 });
      }
      state.visible = false;
      state.count = 0;
      return Response.json({ success: true });
    }
    if (url === `/api/stores/${id}/reviews/me`) {
      assert.equal(init.cache, "no-store");
      const response =
        state.ownResponse ??
        (await own.GET(
          { headers: new Headers(init.headers) },
          { params: Promise.resolve({ id }) },
        ));
      await state.ownDelay;
      return response;
    }
    if (url === `/api/stores/${id}/reviews` && init.method === "DELETE") {
      state.writes.push(init);
      await state.adminDeleteDelay;
      if (state.deleteFailure === "network") {
        throw new Error("offline");
      }
      if (state.deleteFailure) {
        return Response.json(
          { error: "failed" },
          { status: state.deleteFailure },
        );
      }
      if (!init.signal?.aborted) {
        state.ownsReview = false;
        state.visible = false;
        state.count = 0;
      }
      return Response.json({ success: true });
    }
    if (url === `/api/stores/${id}/reviews` && init.method === "POST") {
      state.writes.push(init);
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
    row,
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
    fields: (surface: "dialog" | "inline", type: string) =>
      nodes(surface === "dialog" ? editor : section)
        .filter((el) => el.type === type)
        .map((el) => el.props),
    clickPage: (label: string) => click(label, page),
    clickEditor: (label: string) => click(label, editor),
    toasts,
    toaster: () => nodes(load("components/ui/toaster.tsx").Toaster()),
    closeNotices: () =>
      toasts.filter((value) => /편집창을 닫았습니다/.test(value.title)),
    clear: () => {
      calls.length = reads.length = 0;
    },
  };
}

const detailUrl = "/api/stores/12?includeReviews=false";
const listUrl = "/api/stores/12/reviews";
const ownUrl = listUrl + "/me";
const version = "2026-01-01T00:00:00.123456+00:00";
const summaryRpc = "get_store_review_summaries";
const expectedReads = [
  "stores",
  summaryRpc,
  "stores",
  "reviews",
  "review_likes",
].sort();

test("detail uses five reads, then the editor adds one GET and exactly two reads", async () => {
  const ui = setup();
  await ui.settle();
  assert.equal(ui.form().open, false);
  assert.deepEqual(ui.calls, [detailUrl, listUrl]);
  assert.deepEqual(ui.reads.sort(), expectedReads);
  ui.clickPage("리뷰 수정");
  ui.clickPage("리뷰 수정");
  await ui.settle();
  assert.equal(ui.form().open, true);
  assert.equal(ui.form().refillItems[0].name, "Tea");
  ui.form().onOpenChange(false);
  await ui.settle();
  assert.deepEqual(ui.calls, [detailUrl, listUrl, ownUrl]);
  assert.deepEqual(
    ui.reads.sort(),
    [...expectedReads, "stores", "reviews"].sort(),
  );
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
  ui.state.owner = "moderator";
  await ui.settle();
  ui.clear();
  ui.click("삭제");
  await ui.settle();
  assert.deepEqual(ui.calls, ["/api/admin/reviews/9", detailUrl, listUrl]);
  assert.deepEqual(ui.reads.sort(), expectedReads);
  assert.match(ui.detail(), /자체 리뷰 0개/);
  assert.match(ui.section(), /no_reviews/);
  assert.equal(ui.form().existingReview, undefined);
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
    assert.equal(ui.form().open, true);
    assert.equal(ui.form().existingReview, null);
    ui.form().onOpenChange(false);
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
  ui.clickPage("리뷰 수정");
  await ui.settle();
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
  assert.equal(ui.form().existingReview, undefined);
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
  assert.equal(ui.form().existingReview, undefined);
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
  assert.equal(ui.form().existingReview, undefined);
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
  assert.deepEqual(ui.calls, [ownUrl, listUrl]);
  release();
  await ui.settle();
  assert.deepEqual(ui.calls, [ownUrl, listUrl, detailUrl, listUrl]);
  assert.equal(ui.form().existingReview, undefined);
  assert.equal(ui.form().open, false);
  ui.clickPage("리뷰 작성");
  await ui.settle();
  assert.equal(ui.form().open, true);
  assert.equal(ui.editor("Textarea").value, "");
});

test("a synchronously queued edit cannot overlap self-deletion, even on failure", async () => {
  for (const fail of [true, false]) {
    const ui = setup();
    await ui.settle();
    let release!: () => void;
    ui.state.adminDeleteDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    ui.state.deleteFailure = fail ? 500 : null;
    ui.clear();
    ui.click("삭제");
    ui.clickPage("리뷰 수정");
    await ui.settle();
    assert.equal(ui.form().open, false);
    assert.deepEqual(ui.calls, [ownUrl, listUrl]);
    assert.equal(ui.state.writes[0].method, "DELETE");
    assert.deepEqual(JSON.parse(String(ui.state.writes[0].body)), {
      reviewId: 9,
      updatedAt: version,
    });
    assert.equal(
      new Headers(ui.state.writes[0].headers).get("X-Review-Require-Version"),
      "1",
    );
    release();
    await ui.settle();
    if (fail) {
      assert.deepEqual(ui.calls, [ownUrl, listUrl]);
      ui.clickPage("리뷰 수정");
      await ui.settle();
      assert.equal(ui.form().open, true);
      assert.equal(ui.editor("Textarea").value, "Test review");
      assert.equal(ui.form().existingReview.imageUrls.length, 1);
      await ui.editor("form").onSubmit({ preventDefault() {} });
      assert.deepEqual(ui.calls, [ownUrl, listUrl, ownUrl, listUrl]);
    } else {
      assert.equal(ui.form().open, false);
      assert.equal(ui.form().existingReview, undefined);
      assert.equal(ui.editor("Textarea").value, "");
      assert.deepEqual(ui.calls, [ownUrl, listUrl, detailUrl, listUrl]);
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

test("a failed self-deletion cannot clear the review or revalidate", async () => {
  for (const failure of [500, "network"] as const) {
    const ui = setup();
    await ui.settle();
    ui.state.deleteFailure = failure;
    ui.clear();
    ui.click("삭제");
    await ui.settle();
    assert.deepEqual(ui.calls, [ownUrl, listUrl]);
    assert.deepEqual(ui.reads, ["stores", "reviews"]);
    assert.equal(ui.form().existingReview, undefined);
    assert.match(ui.section(), /Test review/);
  }
});

test("a moderator's own DELETE conflict refreshes once without retrying or resetting filters", async () => {
  const ui = setup();
  await ui.settle();
  ui.click("필터 열기");
  ui.render();
  ui.click("3점");
  ui.click("평점 높은순");
  await ui.settle();
  ui.clear();
  let release!: () => void;
  ui.state.adminDeleteDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  ui.state.deleteFailure = 409;
  ui.click("삭제");
  await ui.settle();
  assert.deepEqual(ui.calls, [ownUrl, listUrl]);
  ui.row.updated_at = "2026-02-01T00:00:00Z";
  ui.row.content = "Edited elsewhere";
  ui.state.rating = 3;
  release();
  await ui.settle();
  assert.deepEqual(ui.calls, [ownUrl, listUrl, detailUrl, listUrl]);
  assert.deepEqual(
    ui.reads.sort(),
    [...expectedReads, "stores", "reviews"].sort(),
  );
  assert.equal(ui.state.writes.length, 1);
  assert.equal(ui.state.writes[0].method, "DELETE");
  assert.match(ui.section(), /Edited elsewhere/);
  assert.match(ui.section(), /필터 결과 1건/);
  assert.match(ui.section(), /높은평점/);
  assert.match(ui.detail(), /3\.0자체 리뷰 평점/);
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
  assert.deepEqual(ui.calls, [detailUrl, listUrl, ownUrl]);
});

test("editing is independent of the public limit, a missing profile, failed list or summary", async () => {
  for (const count of [1001, 10001, undefined]) {
    const ui = setup();
    ui.state.visible = false;
    ui.state.failList = count === undefined;
    ui.state.count = count;
    await ui.settle();
    ui.clear();
    ui.clickPage("리뷰 작성");
    await ui.settle();
    assert.deepEqual(ui.calls, [ownUrl]);
    assert.deepEqual(ui.reads, ["stores", "reviews"]);
    assert.equal(ui.form().existingReview.updatedAt, version);
    assert.equal(ui.editor("Textarea").value, "Test review");
    assert.equal(ui.form().existingReview.imageUrls.length, 1);
  }
});

test("a failed, malformed or foreign snapshot cannot open an editor and can be retried", async () => {
  const ui = setup();
  await ui.settle();
  for (const response of [
    ...[401, 404, 500].map((status) => new Response(null, { status })),
    Response.json({}),
    Response.json({ review: { id: 9 } }),
    Response.json({ review: null, error: "failed" }),
    Response.json({
      review: {
        id: 9,
        userId: "other",
        user: { id: "other" },
        updatedAt: version,
        createdAt: version,
        rating: 4,
        content: "foreign",
        imageUrls: [],
        keywords: [],
        menus: [],
        atmosphere: [],
        detailedRatings: {},
      },
    }),
    new Response("malformed"),
  ]) {
    ui.state.ownResponse = response;
    ui.clickPage("리뷰 수정");
    await ui.settle();
    assert.equal(ui.form().open, false);
    assert.equal(ui.state.writes.length, 0);
  }
  ui.state.ownResponse = null;
  ui.clickPage("리뷰 수정");
  await ui.settle();
  assert.equal(ui.form().existingReview.id, 9);
});

test("an old lookup cannot reopen or replace a draft after A → B → A, navigation or cancellation", async () => {
  for (const change of ["account", "store", "auth", "cancel"]) {
    const ui = setup();
    await ui.settle();
    let release!: () => void;
    ui.state.ownDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    ui.clickPage("리뷰 수정");
    await ui.settle();
    const signal = ui.state.signals.at(-1)!;
    ui.state.ownDelay = null;
    if (change === "account") {
      ui.state.owner = "other";
      await ui.settle();
      ui.state.owner = "reporter";
    } else if (change === "store") {
      ui.state.id = "13";
    } else if (change === "auth") {
      ui.state.authLoading = true;
      await ui.settle();
      ui.state.authLoading = false;
    } else {
      ui.clickPage("조회 취소");
    }
    await ui.settle();
    assert.equal(signal.aborted, true);
    ui.clickPage("리뷰 수정");
    await ui.settle();
    ui.editor("Textarea").onChange({ target: { value: "new draft" } });
    release();
    await ui.settle();
    assert.equal(ui.editor("Textarea").value, "new draft");
    assert.equal(ui.form().open, true);
  }
});

test("a moderator's stale confirmation never deletes an updated or replacement review", async () => {
  for (const change of ["id", "version", "missing"]) {
    const ui = setup();
    await ui.settle();
    ui.clear();
    if (change === "id") {
      ui.row.id++;
    }
    if (change === "version") {
      ui.row.updated_at = "2026-02-01T00:00:00Z";
    }
    if (change === "missing") {
      ui.state.ownsReview = false;
      ui.state.visible = false;
      ui.state.count = 0;
    }
    ui.row.content = "New version";
    ui.state.rating = 4.5;
    ui.click("삭제");
    await ui.settle();
    assert.deepEqual(ui.calls, [ownUrl, detailUrl, listUrl]);
    assert.deepEqual(ui.state.writes, []);
    assert.deepEqual(
      ui.reads.sort(),
      [...expectedReads, "stores", "reviews"].sort(),
    );
    if (change === "missing") {
      assert.match(ui.section(), /no_reviews/);
      assert.match(ui.detail(), /자체 리뷰 0개/);
    } else {
      assert.match(ui.section(), /New version/);
      assert.match(ui.detail(), /4\.5자체 리뷰 평점/);
    }
  }
});

test("inline first review waits for /me, keeps an existing review, and excludes dialog entry", async () => {
  const ui = setup();
  ui.state.visible = false;
  ui.state.count = 0;
  await ui.settle();
  ui.clear();
  ui.click("write_first_review");
  ui.clickPage("리뷰 작성");
  await ui.settle();
  assert.deepEqual(ui.calls, [ownUrl]);
  assert.equal(ui.form().open, false);
  assert.equal(ui.inline("Textarea")[0].props.value, "Test review");
  await ui.inline("form")[0].props.onSubmit({ preventDefault() {} });
  assert.equal(JSON.parse(String(ui.state.writes[0].body)).intent, "update");
  await ui.settle();
  assert.deepEqual(ui.calls, [ownUrl, listUrl, detailUrl, listUrl]);
});

for (const surface of ["dialog", "inline"] as const) {
  test(`${surface}: same-account auth refresh preserves the editor and its starting version`, async () => {
    const ui = setup();
    const dialog = surface === "dialog";
    ui.state.visible = dialog;
    ui.state.count = dialog ? 1 : 0;
    await ui.settle();
    if (dialog) {
      ui.clickPage("리뷰 수정");
    } else {
      ui.click("write_first_review");
    }
    await ui.settle();
    const field = (type: string) =>
      dialog ? ui.editor(type) : ui.inline(type)[0].props;
    field("Textarea").onChange({ target: { value: "Keep this draft" } });
    ui.clear();
    ui.state.authLoading = true;
    await ui.settle();
    assert.equal(ui.form().open, dialog);
    assert.equal(field("Textarea").value, "Keep this draft");
    await field("form").onSubmit({ preventDefault() {} });
    ui.clickPage(dialog ? "리뷰 수정" : "리뷰 작성");
    assert.deepEqual(ui.calls, []);
    ui.row.updated_at = "2026-02-01T00:00:00Z";
    ui.state.authLoading = false;
    await ui.settle();
    assert.equal(field("Textarea").value, "Keep this draft");
    assert.deepEqual(ui.calls, [listUrl]);
    assert.deepEqual(ui.reads, ["stores", "reviews", "review_likes"]);
    assert.equal(ui.state.writes.length, 0);
    await field("form").onSubmit({ preventDefault() {} });
    const body = JSON.parse(String(ui.state.writes[0].body));
    assert.equal(body.updatedAt, version);
    assert.equal(body.content, "Keep this draft");
  });
}

test("auth refresh ignores delayed save and self-delete responses for the same owner", async () => {
  for (const action of ["save", "delete"]) {
    const ui = setup();
    await ui.settle();
    let release!: () => void;
    const delay = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pending: Promise<void> | undefined;
    if (action === "save") {
      ui.clickPage("리뷰 수정");
      await ui.settle();
      ui.editor("Textarea").onChange({ target: { value: "Still editing" } });
      await ui.settle();
      ui.state.saveDelay = delay;
      pending = ui.editor("form").onSubmit({ preventDefault() {} });
    } else {
      ui.state.adminDeleteDelay = delay;
      ui.state.deleteFailure = 409;
      ui.click("삭제");
    }
    await ui.settle();
    assert.equal(ui.state.writes.length, 1);
    ui.state.authLoading = true;
    await ui.settle();
    assert.equal(ui.state.writes[0].signal?.aborted, true);
    ui.state.authLoading = false;
    await ui.settle();
    ui.clear();
    release();
    await pending;
    await ui.settle();
    assert.deepEqual(ui.calls, []);
    if (action === "save") {
      assert.equal(ui.form().open, true);
      assert.equal(ui.editor("Textarea").value, "Still editing");
    } else {
      ui.clickPage("리뷰 수정");
      await ui.settle();
      assert.equal(ui.form().open, true);
    }
  }
});

test("a login switched in another tab cannot open an empty editor or delete a review", async () => {
  const ui = setup();
  await ui.settle();
  const account = (init: RequestInit) =>
    new Headers(init.headers).get("X-Review-Account");
  for (const label of ["리뷰 수정", "삭제"]) {
    ui.state.session = "second";
    ui.clear();
    if (label === "삭제") {
      ui.click(label);
    } else {
      ui.clickPage(label);
    }
    await ui.settle();
    assert.equal(ui.form().open, false);
    assert.deepEqual(ui.calls, [ownUrl]);
    assert.deepEqual(ui.reads, []);
    assert.deepEqual(ui.state.writes, []);
  }
  ui.state.session = null;
  ui.clickPage("리뷰 수정");
  await ui.settle();
  assert.equal(ui.form().existingReview.id, 9);
  await ui.editor("form").onSubmit({ preventDefault() {} });
  await ui.settle();
  ui.click("삭제");
  await ui.settle();
  assert.deepEqual(
    ui.state.writes.map((init) => [init.method, account(init)]),
    [
      ["POST", "reporter"],
      ["DELETE", "reporter"],
    ],
  );
});

test("auth hydration and guest review entry never request a personal snapshot", async () => {
  const ui = setup();
  ui.state.authLoading = true;
  ui.state.guest = true;
  await ui.settle();
  ui.clickPage("리뷰 작성");
  await ui.settle();
  assert.equal(ui.form().open, false);
  ui.state.authLoading = false;
  await ui.settle();
  ui.clickPage("리뷰 작성");
  await ui.settle();
  assert.equal(ui.form().open, true);
  assert.deepEqual(ui.calls, [detailUrl, listUrl]);
  assert.deepEqual(ui.state.writes, []);
});

type Surface = "dialog" | "inline";
type Ui = ReturnType<typeof setup>;
const SECRET = "Private words of the previous account";

async function openEditor(surface: Surface, editing = true) {
  const ui = setup();
  ui.state.ownsReview = editing;
  // The inline entry is offered only while the public list is empty.
  ui.state.visible = editing && surface === "dialog";
  ui.state.count = ui.state.visible ? 1 : 0;
  await ui.settle();
  if (surface === "inline") {
    ui.click("write_first_review");
  } else {
    ui.clickPage(editing ? "리뷰 수정" : "리뷰 작성");
  }
  await ui.settle();
  assert.equal(
    ui.fields(surface, "Textarea")[0].value,
    editing ? "Test review" : "",
  );
  return ui;
}
const write = (ui: Ui, surface: Surface, value: string) =>
  ui.fields(surface, "Textarea")[0].onChange({ target: { value } });
const attach = (ui: Ui, surface: Surface, index = 0) =>
  ui
    .fields(surface, "Input")
    .filter((props) => props.type === "file")
    [index].onChange({
      target: { files: [new File(["x"], "a.png", { type: "image/png" })] },
    });
// The two ways the account leaves while this tab keeps its editor open.
const leave = {
  logout: (ui: Ui) => {
    ui.state.guest = true;
  },
  // AuthContext hides the old account first and names the new one later.
  switch: (ui: Ui) => {
    ui.state.guest = ui.state.authLoading = true;
  },
};

for (const surface of ["dialog", "inline"] as const) {
  for (const editing of [false, true]) {
    test(`${surface}: losing the account closes ${editing ? "an edit" : "a new draft"} with one lasting notice`, async () => {
      for (const [how, title] of [
        ["logout", "로그아웃되어 편집창을 닫았습니다"],
        ["switch", "로그인한 계정이 바뀌어 편집창을 닫았습니다"],
      ] as const) {
        const ui = await openEditor(surface, editing);
        write(ui, surface, SECRET);
        attach(ui, surface);
        await ui.settle();
        leave[how](ui);
        await ui.settle();
        ui.state.guest = ui.state.authLoading = false;
        ui.state.owner = "second";
        await ui.settle();
        const notices = ui.closeNotices();
        assert.deepEqual(
          notices.map((notice) => notice.title),
          [title],
        );
        // This tab is usually hidden, so the notice must outlive a timeout.
        assert.equal(notices[0].duration, Infinity);
        assert.doesNotMatch(JSON.stringify(notices), new RegExp(SECRET));
        assert.equal(ui.form().open, false);
        assert.equal(ui.inline("Textarea").length, 0);
        assert.deepEqual(ui.state.writes, []);
        // The next account starts empty and is not told about a draft it never had.
        ui.state.visible = false;
        ui.clickPage("리뷰 작성");
        await ui.settle();
        assert.equal(ui.fields("dialog", "Textarea")[0].value, "");
        leave.logout(ui);
        await ui.settle();
        assert.equal(ui.closeNotices().length, 1);
      }
    });
  }

  test(`${surface}: a direct switch between two accounts is announced too`, async () => {
    const ui = await openEditor(surface);
    write(ui, surface, SECRET);
    await ui.settle();
    ui.state.owner = "second";
    await ui.settle();
    assert.deepEqual(
      ui.closeNotices().map((notice) => notice.title),
      ["로그인한 계정이 바뀌어 편집창을 닫았습니다"],
    );
  });

  test(`${surface}: an untouched or restored editor closes without a notice`, async () => {
    for (const editing of [false, true]) {
      for (const touch of [false, true]) {
        const ui = await openEditor(surface, editing);
        if (touch) {
          write(ui, surface, SECRET);
          await ui.settle();
          write(ui, surface, editing ? "Test review" : "  ");
          await ui.settle();
        }
        leave.logout(ui);
        await ui.settle();
        assert.equal(ui.form().open, false);
        assert.equal(ui.inline("Textarea").length, 0);
        assert.deepEqual(ui.closeNotices(), []);
      }
    }
  });

  test(`${surface}: cancelling, saving, leaving the store or rechecking the login is not announced`, async () => {
    for (const step of ["cancel", "save", "store", "recheck"]) {
      const ui = await openEditor(surface);
      write(ui, surface, SECRET);
      await ui.settle();
      if (step === "cancel") {
        (surface === "dialog" ? ui.clickEditor : ui.click)("취소");
      } else if (step === "save") {
        await ui.fields(surface, "form")[0].onSubmit({ preventDefault() {} });
        assert.equal(ui.state.writes.length, 1);
      } else if (step === "store") {
        ui.state.id = "13";
      } else {
        ui.state.authLoading = true;
        await ui.settle();
        ui.state.authLoading = false;
      }
      await ui.settle();
      assert.deepEqual(ui.closeNotices(), [], step);
      const open = step === "recheck";
      assert.equal(
        ui.fields(surface, "form").length > 0,
        open || surface === "dialog",
      );
      leave.logout(ui);
      await ui.settle();
      assert.equal(ui.closeNotices().length, open ? 1 : 0, step);
    }
  });
}

test("only a lasting notice keeps its close button visible without hover", async () => {
  const ui = await openEditor("dialog");
  write(ui, "dialog", SECRET);
  await ui.settle();
  leave.logout(ui);
  await ui.settle();
  ui.toasts.push({ id: "ordinary", title: "Saved" });
  const visible = ui
    .toaster()
    .filter((el) => el.type === "ToastClose")
    .map((el) => el.props.className === "opacity-100");
  assert.deepEqual(visible, [true, false]);
});

test("every kind of unsaved input in either editor counts as a draft", async () => {
  const star = (ui: Ui, surface: Surface) =>
    ui
      .fields(surface, "button")
      .filter(
        (props) =>
          !props.disabled && /^focus:outline-none/.test(props.className),
      )[4]
      .onClick();
  const textInput = (ui: Ui, match: RegExp) =>
    ui
      .fields("dialog", "Input")
      .find((props) => match.test(props.placeholder))!;
  const inputs: [string, Surface, (ui: Ui) => void][] = [
    ["rating", "dialog", (ui) => star(ui, "dialog")],
    ["rating", "inline", (ui) => star(ui, "inline")],
    ["photo", "dialog", (ui) => attach(ui, "dialog")],
    ["menu photo", "dialog", (ui) => attach(ui, "dialog", 1)],
    ["photo", "inline", (ui) => attach(ui, "inline")],
    ["detailed rating", "dialog", (ui) => ui.clickEditor("좋음")],
    ["facility", "dialog", (ui) => ui.clickEditor("무료주차")],
    ["purpose", "dialog", (ui) => ui.clickEditor("회식")],
    [
      "menu",
      "dialog",
      (ui) => ui.fields("dialog", "Checkbox")[0].onCheckedChange(),
    ],
    [
      "typed menu",
      "dialog",
      (ui) => textInput(ui, /메뉴명/).onChange({ target: { value: "Cake" } }),
    ],
    [
      "typed facility",
      "dialog",
      (ui) => textInput(ui, /키워드/).onChange({ target: { value: "Yard" } }),
    ],
  ];
  for (const editing of [false, true]) {
    for (const [name, surface, input] of inputs) {
      const ui = await openEditor(surface, editing);
      input(ui);
      await ui.settle();
      leave.logout(ui);
      await ui.settle();
      assert.equal(ui.closeNotices().length, 1, `${surface} ${name}`);
    }
  }
});

test("removing a saved photo is a draft, while undoing a choice is not", async () => {
  for (const surface of ["dialog", "inline"] as const) {
    const ui = await openEditor(surface);
    ui.fields(surface, "button")
      .find((props) => /bg-red-500/.test(props.className))!
      .onClick();
    await ui.settle();
    leave.logout(ui);
    await ui.settle();
    assert.equal(ui.closeNotices().length, 1, surface);
  }
  const ui = await openEditor("dialog");
  for (const label of [
    "무료주차",
    "회식",
    "좋음",
    "무료주차",
    "회식",
    "보통",
  ]) {
    ui.clickEditor(label);
    await ui.settle();
  }
  leave.logout(ui);
  await ui.settle();
  assert.deepEqual(ui.closeNotices(), []);
});

test("logging out from this page is the writer's own choice, unless it fails", async () => {
  const ui = await openEditor("inline");
  write(ui, "inline", SECRET);
  await ui.settle();
  ui.state.failSignOut = true;
  ui.clickPage("로그아웃");
  await ui.settle();
  assert.equal(ui.inline("Textarea")[0].props.value, SECRET);
  leave.logout(ui);
  await ui.settle();
  assert.equal(ui.closeNotices().length, 1);

  const own = await openEditor("inline");
  write(own, "inline", SECRET);
  await own.settle();
  own.clickPage("로그아웃");
  await own.settle();
  assert.equal(own.inline("Textarea").length, 0);
  assert.deepEqual(own.closeNotices(), []);
  // The choice covers that one logout, not the next login's draft.
  own.state.guest = false;
  await own.settle();
  own.click("write_first_review");
  await own.settle();
  write(own, "inline", SECRET);
  await own.settle();
  leave.logout(own);
  await own.settle();
  assert.equal(own.closeNotices().length, 1);
});
