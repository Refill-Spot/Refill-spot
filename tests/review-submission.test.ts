import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as reviewContract from "../lib/review-contract";
import * as utils from "../lib/utils";

type Surface = "dialog" | "inline";
type Element = { type: unknown; props: Record<string, any> };
type Reply = {
  ok: boolean;
  status: number;
  statusText: string;
  payload?: any;
  json: () => Promise<any>;
};
type Outcome = Reply | Error | Promise<Reply>;

const STORE_ID = 17;
const VERSION = "2026-01-02T01:02:03.123456+00:00";
const UPDATE = { intent: "update", reviewId: 9, updatedAt: VERSION };
const USER = { id: "review-author", email: "reviewer@example.test" };
const EXISTING_URL = "https://media.example.test/existing.png";
const UPLOADED_URL = "https://media.example.test/uploaded.png";
const DRAFT = "Keep this review text after a failed request.";
const jsx = (type: unknown, props: Record<string, any>): Element => ({
  type,
  props,
});
const compiled = new Map<string, string>();

function reply(status: number, payload: unknown): Reply {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    payload,
    json: async () => payload,
  };
}

function deferred<T>() {
  let resolvePromise!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function elements(tree: unknown): Element[] {
  if (Array.isArray(tree)) {
    return tree.flatMap(elements);
  }
  if (!tree || typeof tree !== "object" || !("props" in tree)) {
    return [];
  }
  const element = tree as Element;
  return [element, ...elements(element.props.children)];
}

function text(tree: unknown): string {
  if (Array.isArray(tree)) {
    return tree.map(text).join("");
  }
  if (typeof tree === "string" || typeof tree === "number") {
    return String(tree);
  }
  if (!tree || typeof tree !== "object" || !("props" in tree)) {
    return "";
  }
  return text((tree as Element).props.children);
}

// Execute production components and the real review hook; all HTTP and UI boundaries are isolated.
function loadUi(
  surface: Surface,
  editing = false,
  existingUrls = [EXISTING_URL],
  metadata: Record<string, unknown> = {},
  storeMenus = ["삼겹살", "목살"],
  reviewPlans: Outcome[] = [],
) {
  const states: any[] = [];
  const refs: Array<{ current: any }> = [];
  const callbacks: Array<{ dependencies: unknown[]; value: unknown }> = [];
  const effects: Array<{
    dependencies: unknown[];
    cleanup?: () => void;
  }> = [];
  const pendingEffects: Array<() => void> = [];
  const uploadPlans: Outcome[] = [];
  const savePlans: Outcome[] = [];
  let authLoading = false;
  const ownPlans: Outcome[] = [];
  const ownSignals: AbortSignal[] = [];
  const reportedReviews: any[] = [];
  const uploads: File[][] = [];
  const uploadSignals: (AbortSignal | undefined)[] = [];
  const uploadAccounts: unknown[] = [];
  const ownAccounts: unknown[] = [];
  const saves: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body: any;
  }> = [];
  const toasts: Array<Record<string, any>> = [];
  const closed: boolean[] = [];
  const listeners = new Set<(event: { key: string }) => void>();
  const listenerCalls = { added: 0, removed: 0 };
  const userReview = {
    id: 9,
    updatedAt: VERSION,
    rating: 3,
    content: "Existing review",
    imageUrls: existingUrls,
    ...metadata,
    createdAt: "2026-01-01T00:00:00Z",
    user: { ...USER, username: "Reviewer", avatar_url: "" },
  };
  let persistedReview: any = editing ? userReview : null;
  let tree: Element;
  let stateIndex = 0;
  let refIndex = 0;
  let callbackIndex = 0;
  let effectIndex = 0;
  let dirty = false;
  let changed = 0;
  let storeReads = 0;
  let reviewReads = 0;
  let previewId = 0;
  const revoked: string[] = [];
  const props: Record<string, any> =
    surface === "dialog"
      ? {
          open: true,
          deletingOwnReview: false,
          refillItems: storeMenus.map((name) => ({ name })),
          storeId: STORE_ID,
          storeName: "Test store",
          existingReview: editing ? userReview : null,
          onOpenChange: (open: boolean) => {
            closed.push(open);
            props.open = open;
          },
          onReviewSubmitted: () => {
            changed++;
          },
        }
      : {
          storeId: STORE_ID,
          storeName: "Test store",
          showWriteForm: true,
          original: editing ? userReview : null,
          deletingOwnReview: false,
          refreshVersion: 0,
          reviewCount: editing ? 1 : 0,
          avgRating: editing ? 3 : undefined,
          onShowWriteFormChange: (open: boolean) => {
            closed.push(open);
            props.showWriteForm = open;
          },
          onReviewChanged: () => {
            changed++;
            props.refreshVersion++;
            props.reviewCount = persistedReview ? 1 : 0;
            props.avgRating = persistedReview?.rating;
          },
          onMyReviewChange: (value: unknown) => reportedReviews.push(value),
        };
  const sameDependencies = (a: unknown[], b?: unknown[]) =>
    !!b &&
    a.length === b.length &&
    a.every((value, index) => Object.is(value, b[index]));
  const react = {
    useState: (initial: any) => {
      const index = stateIndex++;
      if (!(index in states)) {
        states[index] = typeof initial === "function" ? initial() : initial;
      }
      return [
        states[index],
        (value: any) => {
          const next =
            typeof value === "function" ? value(states[index]) : value;
          if (!Object.is(next, states[index])) {
            dirty = true;
          }
          states[index] = next;
        },
      ];
    },
    useRef: (initial: any) => {
      const index = refIndex++;
      if (!refs[index]) {
        refs[index] = { current: initial };
      }
      return refs[index];
    },
    useCallback: (callback: unknown, dependencies: unknown[]) => {
      const index = callbackIndex++;
      if (!sameDependencies(dependencies, callbacks[index]?.dependencies)) {
        callbacks[index] = { dependencies, value: callback };
      }
      return callbacks[index].value;
    },
    useEffect: (
      callback: () => void | (() => void),
      dependencies: unknown[],
    ) => {
      const index = effectIndex++;
      if (sameDependencies(dependencies, effects[index]?.dependencies)) {
        return;
      }
      const previous = effects[index];
      effects[index] = { dependencies };
      pendingEffects.push(() => {
        previous?.cleanup?.();
        const cleanup = callback();
        if (typeof cleanup === "function") {
          effects[index].cleanup = cleanup;
        }
      });
    },
  };
  class MockFormData {
    files: File[] = [];
    append(name: string, file: File) {
      assert.equal(name, "images");
      this.files.push(file);
    }
  }
  async function planned(plans: Outcome[], fallback: Reply): Promise<Reply> {
    const outcome = plans.length ? plans.shift()! : fallback;
    if (outcome instanceof Error) {
      throw outcome;
    }
    return outcome;
  }
  const fetch = async (url: string, options: Record<string, any> = {}) => {
    if (url.split("?")[0] === `/api/stores/${STORE_ID}` && !options.method) {
      storeReads++;
      return reply(200, {
        success: true,
        data: { refillItems: storeMenus.map((name) => ({ name })) },
      });
    }
    if (url === `/api/stores/${STORE_ID}/reviews` && !options.method) {
      reviewReads++;
      return planned(
        reviewPlans,
        reply(200, { reviews: persistedReview ? [persistedReview] : [] }),
      );
    }
    if (url === `/api/stores/${STORE_ID}/reviews/me`) {
      assert.equal(options.cache, "no-store");
      ownSignals.push(options.signal);
      ownAccounts.push(options.headers?.["X-Review-Account"]);
      return planned(ownPlans, reply(500, {}));
    }
    if (url === "/api/reviews/images/upload") {
      assert.equal(options.method, "POST");
      assert.ok(options.body instanceof MockFormData);
      uploads.push([...options.body.files]);
      uploadSignals.push(options.signal as AbortSignal | undefined);
      uploadAccounts.push(options.headers?.["X-Review-Account"]);
      return planned(
        uploadPlans,
        reply(200, { imageUrls: options.body.files.map(() => UPLOADED_URL) }),
      );
    }
    if (url === `/api/stores/${STORE_ID}/reviews`) {
      const body = JSON.parse(options.body);
      saves.push({
        url,
        method: options.method,
        headers: options.headers,
        body,
      });
      const response = await planned(savePlans, reply(201, { success: true }));
      if (response.ok && response.payload?.success === true) {
        persistedReview =
          options.method === "DELETE" ? null : { ...userReview, ...body };
      }
      return response;
    }
    throw new Error(
      `Unplanned HTTP request: ${options.method ?? "GET"} ${url}`,
    );
  };
  // Hook dependency functions retain stable identities, as in the production providers.
  const translate = (key: string) => key;
  const toast = (value: Record<string, any>) => toasts.push(value);
  const router = {
    push: () => {
      throw new Error("Authenticated review submission must not navigate");
    },
  };
  const dependencies: Record<string, unknown> = {
    react: { ...react, useLayoutEffect: react.useEffect },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "next/image": { default: "Image" },
    "next/link": { default: "Link" },
    "next/navigation": { useRouter: () => router },
    "date-fns": { formatDistanceToNow: () => "recently" },
    "date-fns/locale": { enUS: {}, ko: {} },
    "@/contexts/AuthContext": {
      useAuth: () => ({ user: USER, profile: null, loading: authLoading }),
    },
    "@/hooks/use-translation": {
      useTranslation: () => ({ t: translate, locale: "ko" }),
    },
    "@/components/ui/use-toast": { toast },
    "@/lib/image-utils": { shouldBeUnoptimized: () => false },
    "@/lib/utils": utils,
    "@/lib/review-contract": reviewContract,
    "./review-contract": reviewContract,
    "@/lib/logger": { logger: { error: () => {} } },
  };
  const globals = {
    AbortController,
    Error,
    FormData: MockFormData,
    URL: {
      createObjectURL: () => `blob:review-preview-${++previewId}`,
      revokeObjectURL: (url: string) => {
        revoked.push(url);
      },
    },
    fetch,
    console: { log: () => {}, error: () => {} },
    window: {
      confirm: () => true,
      location: {
        pathname: `/store/${STORE_ID}`,
        search: "",
        origin: "https://refill.example.test",
      },
      addEventListener(
        name: string,
        listener: (event: { key: string }) => void,
      ) {
        assert.equal(name, "keydown");
        listeners.add(listener);
        listenerCalls.added++;
      },
      removeEventListener(
        name: string,
        listener: (event: { key: string }) => void,
      ) {
        assert.equal(name, "keydown");
        assert.ok(listeners.delete(listener));
        listenerCalls.removed++;
      },
    },
  };
  function load(path: string) {
    if (!compiled.has(path)) {
      compiled.set(
        path,
        ts.transpileModule(readFileSync(resolve(path), "utf8"), {
          fileName: path,
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
          },
        }).outputText,
      );
    }
    const exports: Record<string, any> = {};
    runInNewContext(compiled.get(path)!, {
      ...globals,
      exports,
      require(name: string) {
        if (Object.hasOwn(dependencies, name)) {
          return dependencies[name];
        }
        if (
          name === "lucide-react" ||
          name.startsWith("@/components/ui/") ||
          name === "@/components/review-report-dialog"
        ) {
          return new Proxy({}, { get: (_target, key) => String(key) });
        }
        throw new Error(`Unexpected dependency: ${name}`);
      },
    });
    return exports;
  }
  dependencies["@/lib/own-review"] = load("lib/own-review.ts");
  dependencies["@/hooks/use-reviews"] = load("hooks/use-reviews.ts");
  dependencies["@/lib/image-upload"] = load("lib/image-upload.ts");
  const dialogModule = load("components/review-write-dialog.tsx");
  dependencies["@/components/review-write-dialog"] = dialogModule;
  const Component =
    surface === "dialog"
      ? dialogModule.ReviewWriteDialog
      : load("components/store-reviews.tsx").StoreReviews;
  function render() {
    let passes = 0;
    do {
      assert.ok(++passes < 20, "Render/effect loop detected");
      dirty = false;
      stateIndex = refIndex = callbackIndex = effectIndex = 0;
      tree = Component(props);
      pendingEffects.splice(0).forEach((effect) => effect());
    } while (dirty);
    return tree;
  }
  const form = () => {
    const result = elements(tree).find((element) => element.type === "form");
    assert.ok(result, "Review form must remain open");
    return result;
  };
  const content = () =>
    elements(form()).find((element) => element.type === "Textarea")!;
  function fill(withImage = true) {
    const stars = elements(form()).filter(
      (element) =>
        element.type === "button" &&
        elements(element.props.children).some((child) => child.type === "Star"),
    );
    stars[3].props.onClick();
    render();
    content().props.onChange({ target: { value: DRAFT } });
    render();
    if (surface === "dialog") {
      elements(form())
        .find((element) => element.type === "Checkbox")!
        .props.onCheckedChange(true);
      render();
      for (const label of ["무료주차", "혼밥", "좋음"]) {
        elements(form())
          .find(
            (element) =>
              element.type === "button" &&
              text(element.props.children) === label,
          )!
          .props.onClick();
        render();
      }
      elements(form())
        .find(
          (element) =>
            element.type === "Input" && element.props.type !== "file",
        )!
        .props.onChange({ target: { value: "Keep an unfinished menu name" } });
      render();
    }
    if (!withImage) {
      return;
    }
    const file = { name: "review.png", type: "image/png", size: 100 } as File;
    elements(form())
      .find(
        (element) => element.type === "Input" && element.props.type === "file",
      )!
      .props.onChange({ target: { files: [file] } });
    render();
    return file;
  }
  const draft = () => ({
    content: content().props.value,
    previews: elements(form())
      .filter((element) => element.type === "Image")
      .map((element) => element.props.src),
    rating: elements(form()).filter(
      (element) =>
        element.type === "Star" &&
        element.props.className.includes("fill-yellow-400"),
    ).length,
    menus: elements(form())
      .filter((element) => element.type === "Checkbox" && element.props.checked)
      .map((element) => element.props.id),
    unfinishedMenu: elements(form())
      .filter(
        (element) => element.type === "Input" && element.props.type !== "file",
      )
      .map((element) => element.props.value),
    choices: elements(form())
      .filter(
        (element) =>
          element.type === "button" &&
          ["무료주차", "혼밥", "좋음"].includes(text(element.props.children)),
      )
      .map((element) => [
        text(element.props.children),
        element.props.className,
      ]),
  });
  render();
  return {
    uploads,
    uploadSignals,
    uploadAccounts,
    ownAccounts,
    saves,
    uploadPlans,
    savePlans,
    ownPlans,
    revoked,
    ownSignals,
    conflict: () =>
      elements(form()).find(
        (el) => el.type === dialogModule.ReviewConflictNotice,
      )!.props.writer,
    reportedReviews,
    toasts,
    closed,
    listenerCalls,
    listeners,
    unmount() {
      for (const effect of effects) {
        effect.cleanup?.();
      }
    },
    render,
    form,
    content,
    fill,
    draft,
    tree: () => tree,
    replaceExistingReview: (value: Record<string, unknown>) => {
      props.existingReview = { ...props.existingReview, ...value };
      render();
    },
    changed: () => changed,
    storeReads: () => storeReads,
    reviewReads: () => reviewReads,
    setAuthLoading(value: boolean) {
      authLoading = value;
      render();
    },
    setMenus: (items: unknown) => {
      props.refillItems = items;
      render();
    },
    submit: () => form().props.onSubmit({ preventDefault() {} }),
    key: (key: string) => {
      for (const listener of listeners) {
        listener({ key });
      }
    },
    flush: async () => {
      await setImmediate();
      render();
    },
  };
}

function assertFailure(
  ui: ReturnType<typeof loadUi>,
  before: ReturnType<ReturnType<typeof loadUi>["draft"]>,
) {
  assert.deepEqual(ui.draft(), before);
  assert.equal(ui.closed.length, 0);
  assert.equal(ui.changed(), 0);
  assert.ok(ui.toasts.length > 0);
  assert.ok(
    ui.toasts.every((toast) => toast.variant === "destructive"),
    "Failure must never announce success",
  );
  assert.equal(ui.content().props.disabled, false);
}

for (const surface of ["dialog", "inline"] as const) {
  for (const editing of [false, true]) {
    const mode = `${surface} ${editing ? "edit" : "create"}`;
    test(`${mode}: reviews without new files save with POST and preserve existing images`, async () => {
      const ui = loadUi(surface, editing);
      await ui.flush();
      ui.fill(false);
      await ui.submit();
      await ui.flush();
      assert.equal(ui.uploads.length, 0);
      assert.equal(ui.saves.length, 1);
      assert.equal(ui.saves[0].method, "POST");
      assert.equal(ui.saves[0].body.intent, editing ? "update" : "create");
      assert.equal(ui.saves[0].body.reviewId, editing ? 9 : undefined);
      assert.equal(ui.saves[0].body.updatedAt, editing ? VERSION : undefined);
      assert.ok(!Object.hasOwn(ui.saves[0].body, "id"));
      assert.equal(ui.saves[0].body.content, DRAFT);
      assert.deepEqual(
        ui.saves[0].body.imageUrls,
        editing ? [EXISTING_URL] : [],
      );
      assert.equal(ui.changed(), 1);
      assert.equal(ui.toasts.length, 1);
      assert.notEqual(ui.toasts[0].variant, "destructive");
      // A new edit must acquire a fresh version, including an inline edit.
      assert.deepEqual(ui.closed, [false]);
    });

    test(`${mode}: failed upload aborts saving and retains the full draft for retry`, async () => {
      const ui = loadUi(surface, editing);
      await ui.flush();
      const file = ui.fill();
      const before = ui.draft();
      ui.uploadPlans.push(reply(500, { error: "Upload failed" }));
      await ui.submit();
      await ui.flush();
      assert.equal(ui.uploads.length, 1);
      assert.equal(ui.saves.length, 0);
      assertFailure(ui, before);
      await ui.submit();
      await ui.flush();
      assert.equal(ui.uploads.length, 2);
      assert.equal(ui.uploads[1][0], file);
      assert.equal(ui.saves.length, 1);
      assert.equal(ui.saves[0].method, "POST");
      assert.equal(ui.saves[0].body.content, DRAFT);
      assert.deepEqual(ui.saves[0].body.imageUrls, [
        ...(editing ? [EXISTING_URL] : []),
        UPLOADED_URL,
      ]);
      assert.equal(ui.changed(), 1);
    });

    test(`${mode}: failed save retains selected files and reuses successful uploads on retry`, async () => {
      const ui = loadUi(surface, editing);
      await ui.flush();
      ui.fill();
      const before = ui.draft();
      ui.savePlans.push(reply(500, { error: "Save failed" }));
      await ui.submit();
      await ui.flush();
      assertFailure(ui, before);
      assert.equal(ui.uploads.length, 1);
      assert.equal(ui.saves.length, 1);
      assert.equal(ui.saves[0].method, "POST");
      assert.equal(ui.saves[0].body.rating, 4);
      assert.equal(ui.saves[0].body.content, DRAFT);
      if (surface === "dialog") {
        assert.deepEqual(ui.saves[0].body.menus, before.menus);
        assert.deepEqual(ui.saves[0].body.keywords, ["무료주차"]);
        assert.deepEqual(ui.saves[0].body.atmosphere, ["혼밥"]);
        assert.deepEqual(
          ui.saves[0].body.detailedRatings,
          editing ? { taste: 4 } : { taste: 4, price: 3, service: 3 },
        );
      }
      await ui.submit();
      await ui.flush();
      assert.equal(
        ui.uploads.length,
        1,
        "Retry must not upload the same files again",
      );
      assert.equal(ui.saves.length, 2);
      assert.deepEqual(ui.saves[1], ui.saves[0]);
      assert.equal(ui.changed(), 1);
      assert.equal(
        ui.toasts.filter((toast) => toast.variant !== "destructive").length,
        1,
      );
    });

    test(`${mode}: synchronous and rerendered duplicate submissions are blocked through upload and save`, async () => {
      const ui = loadUi(surface, editing);
      await ui.flush();
      ui.fill();
      const before = ui.draft();
      const upload = deferred<Reply>();
      const save = deferred<Reply>();
      ui.uploadPlans.push(upload.promise);
      ui.savePlans.push(save.promise);
      const staleSubmit = ui.form().props.onSubmit;
      const event = { preventDefault() {} };
      const first = staleSubmit(event);
      await staleSubmit(event);
      ui.render();
      await ui.submit();
      assert.equal(ui.uploads.length, 1);
      assert.equal(ui.saves.length, 0);
      assert.equal(ui.content().props.disabled, true);
      assert.equal(
        elements(ui.form()).find((element) => element.props.type === "submit")!
          .props.disabled,
        true,
      );
      if (surface === "dialog") {
        ui.tree().props.onOpenChange(false);
        assert.equal(
          ui.closed.length,
          0,
          "Escape/overlay closure must not discard an in-flight draft",
        );
      }
      upload.resolve(reply(200, { imageUrls: [UPLOADED_URL] }));
      await ui.flush();
      await staleSubmit(event);
      await ui.submit();
      assert.equal(ui.saves.length, 1);
      assert.equal(ui.content().props.disabled, true);
      save.resolve(reply(500, { error: "Save failed" }));
      await first;
      await ui.flush();
      assertFailure(ui, before);
      await ui.submit();
      await ui.flush();
      assert.equal(ui.uploads.length, 1);
      assert.equal(ui.saves.length, 2);
      assert.equal(ui.changed(), 1);
    });

    test(`${mode}: malformed upload responses and transport failures never become empty-image success`, async () => {
      const invalidJson: Reply = {
        ...reply(200, undefined),
        json: async () => {
          throw new SyntaxError("Invalid JSON");
        },
      };
      for (const outcome of [
        reply(200, null),
        reply(200, {}),
        reply(200, { imageUrls: [] }),
        reply(200, { imageUrls: [42] }),
        reply(200, { imageUrls: [" "] }),
        reply(200, { imageUrls: [UPLOADED_URL, UPLOADED_URL] }),
        invalidJson,
        new Error("Connection lost"),
      ]) {
        const ui = loadUi(surface, editing);
        await ui.flush();
        ui.fill();
        const before = ui.draft();
        ui.uploadPlans.push(outcome);
        await ui.submit();
        await ui.flush();
        assert.equal(ui.saves.length, 0);
        assert.equal(ui.toasts.length, 1);
        assertFailure(ui, before);
      }
    });

    test(`${mode}: thrown save requests preserve the draft and release the submission lock`, async () => {
      const ui = loadUi(surface, editing);
      await ui.flush();
      ui.fill();
      const before = ui.draft();
      ui.savePlans.push(new Error("Connection lost"));
      await ui.submit();
      await ui.flush();
      assertFailure(ui, before);
      await ui.submit();
      await ui.flush();
      assert.equal(ui.uploads.length, 1);
      assert.equal(ui.saves.length, 2);
      assert.equal(ui.changed(), 1);
    });
  }
}

for (const surface of ["dialog", "inline"] as const) {
  for (const editing of [false, true]) {
    test(`${surface} ${editing ? "edit" : "create"}: both HTTP status and explicit body success are required`, async () => {
      for (const outcome of [
        reply(500, { success: true }),
        reply(429, { error: "Wait before writing another review" }),
        reply(200, { success: false, error: "Save rejected" }),
        reply(200, { success: "true" }),
        reply(200, null),
        {
          ...reply(200, undefined),
          json: async () => {
            throw new SyntaxError("Invalid JSON");
          },
        },
      ]) {
        const ui = loadUi(surface, editing);
        await ui.flush();
        ui.fill();
        const before = ui.draft();
        ui.savePlans.push(outcome);
        await ui.submit();
        await ui.flush();
        assertFailure(ui, before);
        assert.equal(ui.saves[0].method, "POST");
        assert.equal(ui.toasts.length, 1);
        if (outcome.payload?.error) {
          assert.equal(ui.toasts[0].description, outcome.payload.error);
        }
      }
    });
  }
}

test("the visitor's own review is reported only after the list has loaded", async () => {
  for (const editing of [true, false]) {
    const ui = loadUi("inline", editing);
    assert.equal(ui.reportedReviews.length, 0);
    await ui.flush();
    assert.equal(ui.reportedReviews.at(-1)?.id ?? null, editing ? 9 : null);
  }
});

test("a failed review load is not shown as an empty list and can be retried", async () => {
  const ui = loadUi("inline", true, [EXISTING_URL], {}, undefined, [
    reply(500, { error: "private" }),
  ]);
  await ui.flush();
  assert.match(text(ui.tree()), /리뷰를 불러오지 못했습니다/);
  assert.doesNotMatch(
    text(ui.tree()),
    /아직 (작성된 )?리뷰가 없습니다|private/,
  );
  assert.ok(ui.reportedReviews.every((review) => review === undefined));
  await elements(ui.tree())
    .find(
      (element) =>
        element.type === "Button" &&
        text(element.props.children).includes("다시 시도"),
    )!
    .props.onClick();
  await ui.flush();
  assert.doesNotMatch(text(ui.tree()), /리뷰를 불러오지 못했습니다/);
  assert.equal(ui.reportedReviews.at(-1).id, 9);
});

test("a typed facility keyword is saved and Enter does not submit the review", async () => {
  const ui = loadUi("dialog");
  await ui.flush();
  ui.fill(false);
  const input = () =>
    elements(ui.form()).find(
      (element) => element.props["aria-label"] === "편의시설 키워드 직접 입력",
    )!;
  input().props.onChange({ target: { value: " 셀프바 " } });
  ui.render();
  let prevented = 0;
  const enter = (isComposing: boolean) => {
    input().props.onKeyDown({
      key: "Enter",
      nativeEvent: { isComposing },
      preventDefault: () => prevented++,
    });
    ui.render();
  };
  enter(true);
  assert.equal(input().props.value, " 셀프바 ");
  enter(false);
  assert.equal(prevented, 2);
  assert.equal(ui.saves.length, 0);
  assert.equal(input().props.value, "");
  await ui.submit();
  await ui.flush();
  assert.deepEqual(ui.saves[0].body.keywords, ["무료주차", "셀프바"]);
});

for (const surface of ["dialog", "inline"] as const) {
  test(`${surface}: leaving during upload cancels the subsequent review POST`, async () => {
    const ui = loadUi(surface, true);
    await ui.flush();
    const upload = deferred<Reply>();
    ui.uploadPlans.push(upload.promise);
    ui.fill();
    const pending = ui.submit();
    await ui.flush();
    assert.equal(ui.uploads.length, 1);
    ui.unmount();
    upload.resolve(reply(200, { imageUrls: [UPLOADED_URL] }));
    await pending;
    assert.equal(ui.saves.length, 0);
    assert.equal(ui.changed(), 0);
    assert.equal(ui.closed.length, 0);
    assert.equal(ui.toasts.length, 0);
  });

  test(`${surface}: leaving while preparing images prevents the first upload`, async () => {
    const ui = loadUi(surface);
    await ui.flush();
    ui.fill();
    const pending = ui.submit();
    ui.unmount();
    await pending;
    assert.equal(ui.uploads.length, 0);
    assert.equal(ui.saves.length, 0);
    assert.equal(ui.toasts.length, 0);
  });

  test(`${surface}: cancellation stops later batches even if the first upload resolves`, async () => {
    const ui = loadUi(surface);
    await ui.flush();
    ui.fill(false);
    const files = ["one", "two"].map((name) => ({
      name: name + ".jpg",
      type: "image/jpeg",
      size: 3 * 1024 * 1024,
    }));
    elements(ui.form())
      .find((el) => el.type === "Input" && el.props.type === "file")!
      .props.onChange({ target: { files } });
    ui.render();
    const first = deferred<Reply>();
    ui.uploadPlans.push(first.promise);
    const pending = ui.submit();
    await ui.flush();
    assert.deepEqual(ui.uploads, [[files[0]]]);
    ui.unmount();
    first.resolve(reply(200, { imageUrls: [UPLOADED_URL] }));
    await pending;
    assert.equal(ui.uploads.length, 1);
    assert.equal(ui.uploadSignals[0]?.aborted, true);
    assert.equal(ui.saves.length, 0);
    assert.equal(ui.toasts.length, 0);
    assert.equal(ui.changed(), 0);
  });

  test(`${surface}: stale save results cannot close or refresh a new session`, async () => {
    for (const editing of [false, true]) {
      for (const result of [reply(201, { success: true }), reply(409, {})]) {
        const ui = loadUi(surface, editing);
        await ui.flush();
        const save = deferred<Reply>();
        ui.savePlans.push(save.promise);
        ui.fill(false);
        const pending = ui.submit();
        assert.equal(ui.saves.length, 1);
        ui.unmount();
        save.resolve(result);
        await pending;
        assert.equal(ui.changed(), 0);
        assert.equal(ui.closed.length, 0);
        assert.equal(ui.toasts.length, 0);
      }
    }
  });
}

test("unexpected menu metadata behaves like an empty list", async () => {
  const ui = loadUi("dialog");
  await ui.flush();
  for (const items of [null, {}, "invalid", { length: 2 }]) {
    ui.setMenus(items);
    assert.match(text(ui.form()), /등록된 메뉴가 없습니다/);
    assert.equal(ui.storeReads(), 0);
  }
});

test("dialog store menus are stable across draft edits without repeated effects or resets", async () => {
  const ui = loadUi("dialog");
  await ui.flush();
  ui.fill();
  const before = ui.draft();
  for (let index = 0; index < 10; index++) {
    ui.render();
  }
  await ui.flush();
  assert.equal(ui.storeReads(), 0);
  assert.deepEqual(ui.draft(), before);
  assert.equal(before.content, DRAFT);
  assert.deepEqual(before.menus, ["삼겹살"]);
});

test("dialog sorts the supplied menus without mutating them or clearing a draft", async () => {
  const ui = loadUi("dialog");
  ui.fill(false);
  const before = ui.draft();
  const items = Object.freeze([
    { name: "목살" },
    { name: "  " },
    { name: "삼겹살", order: 1 },
    { name: "목살", order: 2 },
  ]);
  ui.setMenus(items);
  assert.deepEqual(
    elements(ui.form())
      .filter((item) => item.type === "Checkbox")
      .map((item) => item.props.id),
    ["삼겹살", "목살"],
  );
  assert.deepEqual(ui.draft(), before);
  assert.equal(ui.storeReads(), 0);
});

test("inline mutations reload once on success and never on failure", async () => {
  for (const editing of [false, true]) {
    const ui = loadUi("inline", editing);
    await ui.flush();
    ui.fill(false);
    ui.savePlans.push(reply(500, { error: "failure" }));
    await ui.submit();
    await ui.flush();
    assert.equal(ui.reviewReads(), 1);
    await ui.submit();
    await ui.flush();
    await ui.flush();
    assert.equal(ui.reviewReads(), 2);
    assert.equal(ui.changed(), 1);
    assert.equal(ui.reportedReviews.at(-1).rating, 4);
  }
});

test("a store without menus never offers unrelated ones and can be reviewed without choosing", async () => {
  const ui = loadUi("dialog", false, [], {}, []);
  await ui.flush();
  assert.equal(
    elements(ui.form()).filter((element) => element.type === "Checkbox").length,
    0,
  );
  assert.match(text(ui.form()), /등록된 메뉴가 없습니다/);
  elements(ui.form())
    .filter(
      (element) =>
        element.type === "button" &&
        elements(element.props.children).some((child) => child.type === "Star"),
    )[3]
    .props.onClick();
  ui.render();
  ui.content().props.onChange({ target: { value: DRAFT } });
  ui.render();
  assert.equal(
    elements(ui.form()).find((element) => element.props.type === "submit")!
      .props.disabled,
    false,
  );
  await ui.submit();
  await ui.flush();
  assert.equal(ui.changed(), 1);
  assert.deepEqual(ui.saves[0].body.menus, []);
});

for (const surface of ["dialog", "inline"] as const) {
  test(`${surface}: photos are split below the request limit and a retry skips uploaded ones`, async () => {
    const ui = loadUi(surface);
    await ui.flush();
    ui.fill(false);
    const files = [3, 3, 0.5].map(
      (size, index) =>
        ({
          name: `${index}.jpg`,
          type: "image/jpeg",
          size: size * 1024 * 1024,
        }) as File,
    );
    elements(ui.form())
      .find(
        (element) => element.type === "Input" && element.props.type === "file",
      )!
      .props.onChange({ target: { files } });
    ui.render();
    const tooLarge: Reply = {
      ...reply(413, undefined),
      json: async () => {
        throw new SyntaxError("Unexpected token 'R'");
      },
    };
    ui.uploadPlans.push(reply(200, { imageUrls: ["first"] }), tooLarge);
    await ui.submit();
    await ui.flush();
    assert.deepEqual(ui.uploads, [[files[0]], [files[1], files[2]]]);
    assert.equal(ui.saves.length, 0);
    assert.match(ui.toasts[0].description, /용량/);
    ui.uploadPlans.push(reply(200, { imageUrls: ["second", "third"] }));
    await ui.submit();
    await ui.flush();
    assert.deepEqual(ui.uploads.slice(2), [[files[1], files[2]]]);
    assert.deepEqual(ui.saves[0].body.imageUrls, ["first", "second", "third"]);
  });
}

test("inline image keyboard navigation uses fresh indices without rebinding listeners", async () => {
  const urls = [
    "https://media.example.test/one.png",
    "https://media.example.test/two.png",
    "https://media.example.test/three.png",
  ];
  const ui = loadUi("inline", true, urls);
  await ui.flush();
  assert.equal(ui.listeners.size, 0);
  const gallery = elements(ui.tree()).find(
    (element) =>
      element.type === "button" &&
      elements(element.props.children).some(
        (child) =>
          child.type === "Image" && child.props.alt === "리뷰 이미지 1",
      ),
  )!;
  gallery.props.onClick({ preventDefault() {}, stopPropagation() {} });
  ui.render();
  const enlarged = () =>
    elements(ui.tree()).find(
      (element) =>
        element.type === "Image" && element.props.alt === "확대된 리뷰 이미지",
    )!.props.src;
  assert.equal(enlarged(), urls[0]);
  assert.equal(ui.listeners.size, 1);
  assert.equal(ui.listenerCalls.added, 1);
  ui.key("ArrowLeft");
  ui.key("ArrowLeft");
  ui.render();
  assert.equal(enlarged(), urls[1]);
  for (let index = 0; index < 3; index++) {
    ui.key("ArrowRight");
  }
  ui.render();
  assert.equal(enlarged(), urls[1]);
  const thumbnail = elements(ui.tree()).find(
    (element) =>
      element.type === "button" &&
      elements(element.props.children).some(
        (child) => child.type === "Image" && child.props.alt === "썸네일 3",
      ),
  )!;
  thumbnail.props.onClick();
  ui.render();
  assert.equal(enlarged(), urls[2]);
  ui.key("ArrowRight");
  ui.render();
  assert.equal(enlarged(), urls[0]);
  assert.equal(ui.listenerCalls.added, 1);
  assert.equal(ui.listenerCalls.removed, 0);
  ui.key("Escape");
  ui.render();
  assert.equal(ui.listeners.size, 0);
  assert.equal(ui.listenerCalls.removed, 1);
});

for (const surface of ["dialog", "inline"] as const) {
  for (const editing of [false, true]) {
    test(`${surface} ${editing ? "edit" : "create"}: successful persistence distinguishes deferred image cleanup`, async () => {
      for (const [imageCleanup, expectedNotice] of [
        [
          { deferred: true, count: 2, reason: "atomic_cleanup_unavailable" },
          true,
        ],
        [{ deferred: false, count: 2 }, false],
        [{ deferred: true, count: 0 }, false],
        [{ deferred: true, count: "2" }, false],
        [undefined, false],
      ] as const) {
        const ui = loadUi(surface, editing);
        await ui.flush();
        ui.fill(false);
        ui.savePlans.push(reply(200, { success: true, imageCleanup }));
        await ui.submit();
        await ui.flush();
        assert.equal(ui.changed(), 1);
        assert.equal(ui.toasts.length, 1);
        assert.notEqual(ui.toasts[0].variant, "destructive");
        assert.equal(
          ui.toasts[0].description.includes("파일 정리는 보류되었습니다"),
          expectedNotice,
        );
        if (expectedNotice) {
          assert.ok(ui.toasts[0].description.includes("2개"));
        }
      }
    });
  }

  test(`${surface}: blank required content never uploads or saves`, async () => {
    const ui = loadUi(surface);
    await ui.flush();
    ui.fill();
    ui.content().props.onChange({ target: { value: "  " } });
    ui.render();
    const before = ui.draft();
    assert.equal(ui.content().props.required, true);
    if (surface === "dialog") {
      assert.match(text(ui.form()), /방문 후기.*필수/);
    }
    await ui.submit();
    await ui.flush();
    assert.equal(ui.uploads.length, 0);
    assert.equal(ui.saves.length, 0);
    assertFailure(ui, before);
  });
}

test("a completed deletion cannot refresh a different session", async () => {
  const ui = loadUi("inline", true);
  await ui.flush();
  const removal = deferred<Reply>();
  ui.savePlans.push(removal.promise);
  const pending = elements(ui.form())
    .find(
      (element) => element.type === "Button" && text(element) === "delete_review",
    )!
    .props.onClick();
  assert.equal(ui.saves[0].method, "DELETE");
  assert.equal(ui.saves[0].headers["X-Review-Require-Version"], "1");
  assert.deepEqual(ui.saves[0].body, { reviewId: 9, updatedAt: VERSION });
  ui.unmount();
  removal.resolve(reply(200, { success: true }));
  await pending;
  assert.equal(ui.changed(), 0);
  assert.equal(ui.closed.length, 0);
  assert.equal(ui.toasts.length, 0);
});

test("inline deletion requires HTTP and body success and displays the route's error", async () => {
  for (const outcome of [
    reply(500, { success: true }),
    reply(409, { error: "Review changed; reload first" }),
    reply(200, { success: false, error: "Delete rejected" }),
    reply(200, { success: "true" }),
    reply(200, null),
    {
      ...reply(200, undefined),
      json: async () => {
        throw new SyntaxError("Invalid JSON");
      },
    },
  ]) {
    const ui = loadUi("inline", true);
    await ui.flush();
    const before = ui.draft();
    ui.savePlans.push(outcome);
    await elements(ui.form())
      .find(
        (element) =>
          element.type === "Button" &&
          text(element.props.children) === "delete_review",
      )!
      .props.onClick();
    await ui.flush();
    assertFailure(ui, before);
    assert.equal(ui.saves[0].method, "DELETE");
    assert.equal(ui.reviewReads(), 1);
    assert.equal(ui.toasts.length, 1);
    if ("status" in outcome && outcome.status === 409) {
      assert.match(ui.toasts[0].description, /최신 리뷰/);
      assert.equal(ui.conflict().conflict, true);
    } else if (outcome.payload?.error) {
      assert.equal(ui.toasts[0].description, outcome.payload.error);
    }
  }
});

test("inline deletion reports persisted success with a separate deferred-file-cleanup notice", async () => {
  const ui = loadUi("inline", true);
  await ui.flush();
  ui.savePlans.push(
    reply(200, {
      success: true,
      imageCleanup: {
        deferred: true,
        count: 1,
        reason: "atomic_cleanup_unavailable",
      },
    }),
  );
  await elements(ui.form())
    .find(
      (element) =>
        element.type === "Button" &&
        text(element.props.children) === "delete_review",
    )!
    .props.onClick();
  await ui.flush();
  assert.equal(ui.saves[0].method, "DELETE");
  assert.equal(ui.reviewReads(), 2);
  assert.equal(ui.changed(), 1);
  assert.deepEqual(ui.closed, [false]);
  assert.equal(ui.toasts.length, 1);
  assert.notEqual(ui.toasts[0].variant, "destructive");
  assert.match(ui.toasts[0].description, /1개의 파일 정리는 보류되었습니다/);
});

test("dialog edit hydrates available metadata and preserves partial detailed ratings", async () => {
  const metadata = {
    keywords: ["무료주차"],
    atmosphere: ["혼밥"],
    detailedRatings: { taste: 4, price: 2 },
    menus: ["목살", "Special menu"],
  };
  const ui = loadUi("dialog", true, [EXISTING_URL], metadata);
  await ui.flush();
  assert.deepEqual(ui.draft().menus, ["목살", "custom-Special menu"]);
  assert.ok(
    ui
      .draft()
      .choices.find(([label]) => label === "무료주차")![1]
      .includes("bg-blue-100"),
  );
  assert.ok(
    ui
      .draft()
      .choices.find(([label]) => label === "혼밥")![1]
      .includes("bg-blue-100"),
  );
  const taste = elements(ui.form()).find(
    (element) =>
      element.type === "button" && text(element.props.children) === "좋음",
  )!;
  assert.ok(taste.props.className.includes("bg-orange-50"));
  await ui.submit();
  await ui.flush();
  assert.equal(ui.changed(), 1);
  for (const key of [
    "keywords",
    "atmosphere",
    "detailedRatings",
    "menus",
  ] as const) {
    assert.deepEqual(ui.saves[0].body[key], metadata[key]);
  }
});

test("dialog edit omits unknown untouched metadata and images rather than sending defaults", async () => {
  const ui = loadUi("dialog", true, [], { imageUrls: undefined });
  await ui.flush();
  ui.content().props.onChange({ target: { value: DRAFT } });
  ui.render();
  await ui.submit();
  await ui.flush();
  assert.equal(ui.changed(), 1);
  assert.deepEqual(ui.saves[0].body, { ...UPDATE, rating: 3, content: DRAFT });
});

test("dialog edit keeps known empty metadata empty without requiring replacement selections", async () => {
  const metadata = {
    keywords: [],
    atmosphere: [],
    detailedRatings: {},
    menus: [],
  };
  const ui = loadUi("dialog", true, [], metadata);
  await ui.flush();
  await ui.submit();
  await ui.flush();
  assert.equal(ui.changed(), 1);
  for (const key of [
    "keywords",
    "atmosphere",
    "detailedRatings",
    "menus",
  ] as const) {
    assert.deepEqual(ui.saves[0].body[key], metadata[key]);
  }
});

test("dialog edit includes only explicitly edited unknown detailed-rating keys", async () => {
  const ui = loadUi("dialog", true, [EXISTING_URL], {
    detailedRatings: { taste: 2 },
  });
  await ui.flush();
  elements(ui.form())
    .find(
      (element) =>
        element.type === "button" && text(element.props.children) === "만족",
    )!
    .props.onClick();
  ui.render();
  await ui.submit();
  await ui.flush();
  assert.equal(ui.changed(), 1);
  assert.deepEqual(ui.saves[0].body.detailedRatings, { taste: 2, price: 4 });
  assert.ok(!Object.hasOwn(ui.saves[0].body, "keywords"));
  assert.ok(!Object.hasOwn(ui.saves[0].body, "atmosphere"));
  assert.ok(!Object.hasOwn(ui.saves[0].body, "menus"));
});

test("dialog caller object-identity changes do not reset an edited or failed draft", async () => {
  const ui = loadUi("dialog", true);
  await ui.flush();
  ui.fill();
  const before = ui.draft();
  ui.replaceExistingReview({});
  assert.deepEqual(ui.draft(), before);
  ui.savePlans.push(reply(500, { error: "Save failed" }));
  await ui.submit();
  await ui.flush();
  ui.replaceExistingReview({});
  assertFailure(ui, before);
  assert.equal(ui.storeReads(), 0);
});

test("dialog metadata arriving after editing starts is not replaced by uninitialized defaults", async () => {
  const ui = loadUi("dialog", true, [], { imageUrls: undefined });
  await ui.flush();
  ui.content().props.onChange({ target: { value: DRAFT } });
  ui.render();
  ui.replaceExistingReview({
    keywords: ["무료주차"],
    menus: ["영양밥"],
    detailedRatings: { taste: 4 },
    imageUrls: [EXISTING_URL],
  });
  await ui.submit();
  await ui.flush();
  assert.equal(ui.changed(), 1);
  assert.deepEqual(ui.saves[0].body, { ...UPDATE, rating: 3, content: DRAFT });
});

for (const failureStage of ["upload", "save"] as const) {
  test(`dialog food and signage selections use one upload workflow and survive ${failureStage} failure`, async () => {
    const ui = loadUi("dialog");
    await ui.flush();
    const food = ui.fill();
    const menu = {
      name: "signage.webp",
      type: "image/webp",
      size: 100,
    } as File;
    elements(ui.form())
      .find(
        (element) =>
          element.type === "Input" && element.props.id === "menu-images",
      )!
      .props.onChange({ target: { files: [menu] } });
    ui.render();
    const before = ui.draft();
    assert.equal(before.previews.length, 2);
    const menuUrl = "https://media.example.test/signage.webp";
    if (failureStage === "upload") {
      ui.uploadPlans.push(reply(500, { error: "Upload failed" }));
    } else {
      ui.uploadPlans.push(reply(200, { imageUrls: [UPLOADED_URL, menuUrl] }));
      ui.savePlans.push(reply(500, { error: "Save failed" }));
    }
    await ui.submit();
    await ui.flush();
    assertFailure(ui, before);
    assert.deepEqual(ui.uploads[0], [food, menu]);
    if (failureStage === "upload") {
      assert.equal(ui.saves.length, 0);
      ui.uploadPlans.push(reply(200, { imageUrls: [UPLOADED_URL, menuUrl] }));
    }
    await ui.submit();
    await ui.flush();
    assert.equal(ui.changed(), 1);
    assert.equal(ui.uploads.length, failureStage === "upload" ? 2 : 1);
    assert.deepEqual(ui.saves[ui.saves.length - 1].body.imageUrls, [
      UPLOADED_URL,
      menuUrl,
    ]);
    assert.ok(
      !Object.hasOwn(ui.saves[ui.saves.length - 1].body, "menuImageUrls"),
    );
  });
}

test("dialog enforces the five-image limit across existing, food, and signage photos", async () => {
  const existing = [
    EXISTING_URL,
    "https://media.example.test/existing-2.png",
    "https://media.example.test/existing-3.png",
  ];
  const ui = loadUi("dialog", true, existing);
  await ui.flush();
  ui.fill();
  const signageInput = () =>
    elements(ui.form()).find(
      (element) =>
        element.type === "Input" && element.props.id === "menu-images",
    )!;
  const signage = { name: "menu.png", type: "image/png", size: 100 } as File;
  const other = { name: "other.png", type: "image/png", size: 100 } as File;
  signageInput().props.onChange({ target: { files: [signage, other] } });
  ui.render();
  assert.equal(ui.draft().previews.length, 4);
  assert.equal(ui.toasts.length, 1);
  assert.equal(ui.toasts[0].variant, "destructive");
  signageInput().props.onChange({ target: { files: [signage] } });
  ui.render();
  assert.equal(ui.draft().previews.length, 5);
  elements(ui.form())
    .find(
      (element) => element.type === "Input" && element.props.type === "file",
    )!
    .props.onChange({ target: { files: [other] } });
  ui.render();
  assert.equal(ui.draft().previews.length, 5);
  assert.equal(ui.toasts.length, 2);
  const signageUrl = "https://media.example.test/menu.png";
  ui.uploadPlans.push(reply(200, { imageUrls: [UPLOADED_URL, signageUrl] }));
  await ui.submit();
  await ui.flush();
  assert.equal(ui.changed(), 1);
  assert.deepEqual(ui.saves[0].body.imageUrls, [
    ...existing,
    UPLOADED_URL,
    signageUrl,
  ]);
});

const latestVersion = "2026-01-02T01:02:03.123457+00:00";
const complete = {
  keywords: [],
  menus: [],
  atmosphere: [],
  detailedRatings: {},
};
const fresh = {
  ...complete,
  userId: USER.id,
  user: { id: USER.id },
  id: 9,
  rating: 4,
  content: "Another tab",
  imageUrls: [EXISTING_URL],
  createdAt: VERSION,
  updatedAt: latestVersion,
};

for (const surface of ["inline", "dialog"] as const) {
  test(`${surface}: auth refresh blocks writes and keeps previews, metadata and uploaded files`, async () => {
    const ui = loadUi(surface, true);
    await ui.flush();
    ui.fill();
    const before = ui.draft();
    ui.savePlans.push(reply(500, { error: "retry" }));
    await ui.submit();
    await ui.flush();
    ui.setAuthLoading(true);
    const remove = elements(ui.form()).find((el) =>
      ["리뷰 삭제", "delete_review"].includes(text(el)),
    )!;
    assert.equal(remove.props.disabled, true);
    await remove.props.onClick();
    await ui.submit();
    assert.equal(ui.saves.length, 1);
    assert.deepEqual(ui.draft(), before);
    ui.setAuthLoading(false);
    await ui.flush();
    assert.deepEqual(ui.revoked, []);
    assert.deepEqual(ui.draft(), before);
    await ui.submit();
    await ui.flush();
    assert.equal(ui.uploads.length, 1);
    assert.equal(ui.saves.length, 2);
    assert.deepEqual(ui.saves[1], ui.saves[0]);
    assert.equal(ui.changed(), 1);
  });

  test(`${surface}: auth refresh stops an in-flight upload from submitting an old draft`, async () => {
    const ui = loadUi(surface, true);
    await ui.flush();
    const upload = deferred<Reply>();
    ui.uploadPlans.push(upload.promise);
    ui.fill();
    const before = ui.draft();
    const pending = ui.submit();
    await ui.flush();
    ui.setAuthLoading(true);
    assert.equal(ui.uploadSignals[0]?.aborted, true);
    ui.setAuthLoading(false);
    upload.resolve(reply(200, { imageUrls: [UPLOADED_URL] }));
    await pending;
    await ui.flush();
    assert.deepEqual(ui.saves, []);
    assert.deepEqual(ui.revoked, []);
    assert.deepEqual(ui.draft(), before);
    await ui.submit();
    assert.equal(ui.saves.length, 1);
    assert.equal(ui.changed(), 1);
  });

  test(`${surface}: auth refresh cancels an old comparison and allows a new comparison`, async () => {
    const ui = loadUi(surface, true, [EXISTING_URL], complete);
    await ui.flush();
    ui.fill();
    const before = ui.draft();
    ui.savePlans.push(reply(409, { error: "edited" }));
    await ui.submit();
    await ui.flush();
    const read = deferred<Reply>();
    ui.ownPlans.push(read.promise, reply(200, { review: fresh }));
    const pending = ui.conflict().compare();
    ui.setAuthLoading(true);
    assert.equal(ui.ownSignals[0].aborted, true);
    await ui.conflict().compare();
    assert.equal(ui.ownSignals.length, 1);
    ui.setAuthLoading(false);
    await ui.flush();
    assert.equal(ui.conflict().checking, false);
    await ui.conflict().compare();
    read.resolve(reply(200, { review: null }));
    await pending;
    await ui.flush();
    assert.equal(ui.conflict().latest.content, fresh.content);
    assert.deepEqual(ui.draft(), before);
    assert.equal(ui.saves.length, 1);
  });

  test(`${surface}: 409 preserves the full draft and uploads until the user compares and accepts`, async () => {
    const ui = loadUi(surface, true, [EXISTING_URL], complete);
    await ui.flush();
    ui.fill();
    const before = ui.draft();
    ui.savePlans.push(reply(409, { error: "edited" }));
    await ui.submit();
    await ui.flush();
    assertFailure(ui, before);
    assert.ok(ui.conflict().conflict);
    await ui.submit();
    assert.equal(ui.saves.length, 1);
    const comparison = deferred<Reply>();
    ui.ownPlans.push(comparison.promise);
    const pending = ui.conflict().compare();
    await ui.conflict().compare();
    assert.equal(ui.ownSignals.length, 1);
    comparison.resolve(reply(200, { review: fresh }));
    await pending;
    await ui.flush();
    assert.equal(ui.conflict().latest.content, fresh.content);
    assert.equal(ui.conflict().canResume, true);
    await ui.submit();
    assert.equal(ui.saves.length, 1);
    ui.conflict().resume();
    await ui.flush();
    assert.deepEqual(ui.draft(), before);
    await ui.submit();
    assert.equal(ui.uploads.length, 1);
    assert.deepEqual(ui.saves[1].body, {
      ...ui.saves[0].body,
      updatedAt: latestVersion,
    });
    assert.equal(ui.changed(), 1);
  });

  test(`${surface}: deleted, replaced, or changed attachments cannot inherit an old draft`, async () => {
    for (const review of [
      null,
      { ...fresh, id: 10 },
      { ...fresh, imageUrls: [] },
      { ...fresh, menus: ["changed"] },
    ]) {
      const ui = loadUi(surface, true, [EXISTING_URL], complete);
      await ui.flush();
      ui.fill();
      const before = ui.draft();
      ui.savePlans.push(reply(409, { error: "conflict" }));
      await ui.submit();
      await ui.flush();
      ui.ownPlans.push(reply(200, { review }));
      await ui.conflict().compare();
      await ui.flush();
      assert.equal(ui.conflict().canResume, false);
      ui.conflict().resume();
      await ui.submit();
      assert.equal(ui.saves.length, 1);
      assertFailure(ui, before);
    }
  });

  test(`${surface}: a competing create can never silently turn into an update`, async () => {
    const ui = loadUi(surface);
    await ui.flush();
    ui.fill();
    const before = ui.draft();
    ui.savePlans.push(reply(409, { error: "duplicate" }));
    await ui.submit();
    await ui.flush();
    ui.ownPlans.push(reply(200, { review: fresh }));
    await ui.conflict().compare();
    await ui.flush();
    assert.equal(ui.conflict().canResume, false);
    assert.equal(ui.saves[0].body.intent, "create");
    assertFailure(ui, before);
  });

  test(`${surface}: deleting sends a required snapshot and keeps the draft on conflict`, async () => {
    const ui = loadUi(surface, true);
    await ui.flush();
    ui.fill();
    const before = ui.draft();
    ui.savePlans.push(reply(409, { error: "stale" }));
    const remove = elements(ui.form()).find((el) =>
      ["리뷰 삭제", "delete_review"].includes(text(el)),
    )!;
    await remove.props.onClick();
    await ui.flush();
    assert.equal(ui.saves[0].method, "DELETE");
    assert.equal(ui.saves[0].headers["X-Review-Require-Version"], "1");
    assert.equal(ui.saves[0].headers["X-Review-Account"], USER.id);
    assert.deepEqual(ui.saves[0].body, { reviewId: 9, updatedAt: VERSION });
    assert.ok(ui.conflict().conflict);
    assertFailure(ui, before);
  });
}

const accountMismatch = () =>
  reply(409, {
    error: "로그인한 계정이 바뀌었습니다.",
    code: "review_account_mismatch",
  });

for (const surface of ["inline", "dialog"] as const) {
  for (const editing of [false, true]) {
    test(`${surface} ${editing ? "edit" : "create"}: an account mismatch keeps the draft and uploads without reporting a review conflict`, async () => {
      const ui = loadUi(surface, editing, [EXISTING_URL], complete);
      await ui.flush();
      ui.fill();
      const before = ui.draft();
      ui.savePlans.push(accountMismatch());
      await ui.submit();
      await ui.flush();
      assert.equal(ui.saves[0].headers["X-Review-Account"], USER.id);
      assertFailure(ui, before);
      assert.equal(ui.conflict().conflict, false);
      assert.match(ui.toasts.at(-1)!.description, /계정/);
      // Nothing was written, so the same draft may be sent again on request.
      assert.equal(ui.saves.length, 1);
      await ui.submit();
      assert.equal(ui.uploads.length, 1);
      assert.deepEqual(ui.saves[1], ui.saves[0]);
      assert.equal(ui.changed(), 1);
    });
  }

  test(`${surface}: every photo batch names the account, and a rejected batch keeps the earlier one`, async () => {
    const ui = loadUi(surface);
    await ui.flush();
    ui.fill(false);
    const files = ["one", "two"].map((name) => ({
      name: name + ".jpg",
      type: "image/jpeg",
      size: 3 * 1024 * 1024,
    }));
    elements(ui.form())
      .find((el) => el.type === "Input" && el.props.type === "file")!
      .props.onChange({ target: { files } });
    ui.render();
    const before = ui.draft();
    ui.uploadPlans.push(
      reply(200, { imageUrls: [UPLOADED_URL] }),
      accountMismatch(),
    );
    await ui.submit();
    await ui.flush();
    assert.deepEqual(ui.uploadAccounts, [USER.id, USER.id]);
    assert.deepEqual(ui.saves, []);
    assertFailure(ui, before);
    assert.match(ui.toasts.at(-1)!.description, /계정/);
    await ui.submit();
    assert.deepEqual(ui.uploads, [[files[0]], [files[1]], [files[1]]]);
    assert.equal(ui.saves.length, 1);
  });

  test(`${surface}: comparing under another account never reports the review as deleted`, async () => {
    const ui = loadUi(surface, true, [EXISTING_URL], complete);
    await ui.flush();
    ui.fill();
    const before = ui.draft();
    ui.savePlans.push(reply(409, { error: "edited" }));
    await ui.submit();
    await ui.flush();
    ui.ownPlans.push(accountMismatch());
    await ui.conflict().compare();
    await ui.flush();
    assert.deepEqual(ui.ownAccounts, [USER.id]);
    assert.equal(ui.conflict().latest, undefined);
    assert.match(ui.toasts.at(-1)!.description ?? "", /계정/);
    assertFailure(ui, before);
    // A browser's own network error is not written for visitors.
    ui.ownPlans.push(new TypeError("Failed to fetch"));
    await ui.conflict().compare();
    assert.match(ui.toasts.at(-1)!.title, /다시 시도/);
    assert.equal(ui.toasts.at(-1)!.description, undefined);
  });
}

test("changing props during dialog editing cannot silently advance the timestamp", async () => {
  const ui = loadUi("dialog", true);
  await ui.flush();
  ui.fill(false);
  ui.replaceExistingReview({ updatedAt: latestVersion });
  await ui.submit();
  assert.equal(ui.saves[0].body.updatedAt, VERSION);
});

for (const surface of ["inline", "dialog"] as const) {
  test(`${surface}: closing cancels conflict reads and releases only local preview URLs`, async () => {
    const ui = loadUi(surface, true, [EXISTING_URL], complete);
    await ui.flush();
    ui.fill();
    ui.savePlans.push(reply(409, { error: "conflict" }));
    await ui.submit();
    await ui.flush();
    assert.deepEqual(ui.revoked, []);
    const read = deferred<Reply>();
    ui.ownPlans.push(read.promise);
    const pending = ui.conflict().compare();
    ui.unmount();
    read.resolve(reply(200, { review: fresh }));
    await pending;
    assert.equal(ui.ownSignals[0].aborted, true);
    assert.deepEqual(ui.revoked, ["blob:review-preview-1"]);
    assert.equal(ui.changed(), 0);
    assert.equal(ui.toasts.length, 1);
  });
}
