import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { create } from "zustand";
import type { useStoreStore } from "../lib/store";
import * as businessHours from "../lib/business-hours";
import { getSafeReturnUrl } from "../lib/utils";
import { parseCoordinates } from "../lib/coordinate-input";

type StoreHook = typeof useStoreStore;
type QueryResult = { data: any; error: unknown };
type PagePlan = {
  method?: "GET" | "DELETE";
  result: QueryResult | Promise<QueryResult>;
  started?: () => void;
  nextCursor?: number | null;
  success?: boolean;
};

type ProfileQuery = {
  select: () => ProfileQuery;
  eq: () => ProfileQuery;
  abortSignal: () => ProfileQuery;
  maybeSingle: () => Promise<QueryResult>;
};
type Element = { type: unknown; props: Record<string, any> };

function deferred<T>() {
  let resolvePromise!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolve, rejectPromise) => {
    resolvePromise = resolve;
    reject = rejectPromise;
  });
  return { promise, resolve: resolvePromise, reject };
}

const success = (data: any): QueryResult => ({ data, error: null });
const failure = (message: string): QueryResult => ({
  data: null,
  error: new Error(message),
});

// Compile the actual modules with isolated dependencies; no real client, fetch or writes exist.
function loadModule(
  path: string,
  dependencies: Record<string, unknown>,
  globals: Record<string, unknown> = {},
) {
  const exported: Record<string, any> = {};
  const compiled = ts.transpileModule(readFileSync(resolve(path), "utf8"), {
    fileName: path,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  runInNewContext(compiled.outputText, {
    exports: exported,
    AbortController,
    Error,
    URL,
    URLSearchParams,
    console: { error: () => {}, log: () => {} },
    fetch: () => {
      throw new Error("Live fetch is forbidden in favorites tests");
    },
    ...globals,
    require: (id: string) => {
      assert.ok(
        Object.hasOwn(dependencies, id),
        `Unexpected dependency: ${id}`,
      );
      return dependencies[id];
    },
  });
  return exported;
}

function loadStore() {
  const plans: PagePlan[] = [];
  const calls: { url: string; owner: string; signal?: AbortSignal }[] = [];
  const client = loadModule(
    "lib/favorites-client.ts",
    { zustand: { create } },
    {
      fetch: async (
        url: string,
        options: {
          method?: string;
          signal?: AbortSignal;
          headers: Record<string, string>;
        },
      ) => {
        calls.push({
          url,
          owner: options.headers["X-Favorites-Owner"],
          signal: options.signal,
        });
        const plan = plans.shift();
        assert.ok(plan, `Unplanned ${url}`);
        assert.equal(options.method ?? "GET", plan.method ?? "GET");
        plan.started?.();
        // Ignore aborts on purpose to exercise the request identity guards.
        const result = await plan.result;
        return {
          ok: !result.error,
          json: async () => ({
            success: plan.success ?? !result.error,
            error: result.error,
            data: result.data,
            nextCursor: plan.nextCursor ?? null,
          }),
        };
      },
    },
  );
  const unexpected = () => {
    throw new Error("Unrelated store action called");
  };
  const { useStoreStore: store } = loadModule("lib/store.ts", {
    zustand: { create },
    "@/lib/coordinate-input": { parseCoordinates },
    "@/lib/favorites-client": client,
    "@/lib/api-utils": {
      fetchAllStores: unexpected,
      fetchFilteredStores: unexpected,
    },
  }) as { useStoreStore: StoreHook };
  return { store, plans, calls, client };
}

function favoriteState(store: StoreHook) {
  const state = store.getState();
  return {
    owner: state.favoritesOwnerId,
    version: state.favoritesOwnerVersion,
    request: state.favoritesRequestId,
    ids: Array.from(state.favorites, (item) => item.id),
    loading: state.favoritesLoading,
    loaded: state.favoritesLoaded,
    error: state.favoritesError,
  };
}

function savedStore(id: number, name = `Store ${id}`) {
  return {
    id,
    name,
    categories: [],
    address: "Test address",
    position: { lat: 0, lng: 0 },
    rating: {},
  };
}

test("empty favorites take one API request with no client-side store lookup", async () => {
  const { store, plans, calls } = loadStore();
  store.getState().setFavoritesOwner("A");
  plans.push({ result: success([]) });
  await store.getState().fetchFavorites("A");
  assert.deepEqual(favoriteState(store).ids, []);
  assert.equal(favoriteState(store).loaded, true);
  assert.deepEqual(
    calls.map((call) => call.url),
    ["/api/favorites?view=cards"],
  );
});

for (const staleOutcome of ["success", "error", "rejection"] as const) {
  for (const finishCurrentFirst of [false, true]) {
    test(`late A ${staleOutcome} cannot alter B state (${finishCurrentFirst ? "B finished" : "B loading"})`, async () => {
      const { store, plans, calls } = loadStore();
      const old = deferred<QueryResult>();
      const current = deferred<QueryResult>();
      const oldStarted = deferred<void>();
      const currentStarted = deferred<void>();
      plans.push(
        {
          result: old.promise,
          started: () => oldStarted.resolve(),
        },
        {
          result: current.promise,
          started: () => currentStarted.resolve(),
        },
      );
      store.getState().setFavoritesOwner("A");
      const requestA = store.getState().fetchFavorites("A");
      await oldStarted.promise;
      store.getState().setFavoritesOwner("B");
      const requestB = store.getState().fetchFavorites("B");
      await currentStarted.promise;
      assert.equal(calls[0].signal?.aborted, true);
      if (finishCurrentFirst) {
        current.resolve(success([savedStore(2)]));
        await requestB;
      }
      const before = favoriteState(store);
      if (staleOutcome === "rejection") {
        old.reject(new Error("late A rejection"));
      } else {
        old.resolve(
          staleOutcome === "error"
            ? failure("late A error")
            : success([savedStore(1)]),
        );
      }
      await requestA;
      assert.deepEqual(favoriteState(store), before);
      if (!finishCurrentFirst) {
        current.resolve(success([savedStore(2)]));
        await requestB;
      }
      assert.deepEqual(favoriteState(store).ids, [2]);
      assert.deepEqual(
        calls.map((call) => call.owner),
        ["A", "B"],
      );
    });
  }
}

for (const staleOutcome of [
  success([savedStore(1)]),
  failure("old details failed"),
]) {
  test(`late second page cannot replay A after B loads (${staleOutcome.error ? "error" : "success"})`, async () => {
    const { store, plans } = loadStore();
    const oldDetails = deferred<QueryResult>();
    const started = deferred<void>();
    plans.push(
      { nextCursor: 20, result: success([savedStore(9)]) },
      {
        result: oldDetails.promise,
        started: () => started.resolve(),
      },
      { result: success([]) },
    );
    store.getState().setFavoritesOwner("A");
    await store.getState().fetchFavorites("A");
    const requestA = store.getState().fetchFavorites("A", "more");
    await started.promise;
    store.getState().setFavoritesOwner("B");
    await store.getState().fetchFavorites("B");
    const before = favoriteState(store);
    oldDetails.resolve(staleOutcome);
    await requestA;
    assert.deepEqual(favoriteState(store), before);
  });
}

test("late A success cannot clear B load failure or publish an empty success", async () => {
  const { store, plans } = loadStore();
  const old = deferred<QueryResult>();
  const started = deferred<void>();
  plans.push(
    {
      result: old.promise,
      started: () => started.resolve(),
    },
    { result: failure("B failed") },
  );
  store.getState().setFavoritesOwner("A");
  const requestA = store.getState().fetchFavorites("A");
  await started.promise;
  store.getState().setFavoritesOwner("B");
  await store.getState().fetchFavorites("B");
  const before = favoriteState(store);
  assert.ok(before.error);
  old.resolve(success([]));
  await requestA;
  assert.deepEqual(favoriteState(store), before);
});

for (const changeOwner of [false, true]) {
  test(`request identity protects ${changeOwner ? "A to B to A" : "same-account retry"} from older completion`, async () => {
    const { store, plans } = loadStore();
    const old = deferred<QueryResult>();
    const started = deferred<void>();
    plans.push(
      {
        result: old.promise,
        started: () => started.resolve(),
      },
      { result: success([]) },
    );
    store.getState().setFavoritesOwner("A");
    const oldRequest = store.getState().fetchFavorites("A");
    await started.promise;
    if (changeOwner) {
      store.getState().setFavoritesOwner("B");
      store.getState().setFavoritesOwner("A");
    }
    await store.getState().fetchFavorites("A", "retry");
    const before = favoriteState(store);
    old.resolve(failure("obsolete request"));
    await oldRequest;
    assert.deepEqual(favoriteState(store), before);
  });
}

test("logout clears cached favorites and invalidates pending results without permitting stale fetches", async () => {
  const { store, plans, calls } = loadStore();
  plans.push({ result: success([savedStore(1)]) });
  store.getState().setFavoritesOwner("A");
  await store.getState().fetchFavorites("A");
  const late = deferred<QueryResult>();
  const started = deferred<void>();
  plans.push({
    result: late.promise,
    started: () => started.resolve(),
  });
  const pending = store.getState().fetchFavorites("A");
  await started.promise;
  store.getState().setFavoritesOwner(null);
  const loggedOut = favoriteState(store);
  assert.equal(loggedOut.owner, null);
  assert.deepEqual(loggedOut.ids, []);
  assert.equal(loggedOut.loading, false);
  assert.equal(loggedOut.loaded, false);
  assert.equal(loggedOut.error, null);
  assert.equal(calls[1].signal?.aborted, true);
  late.resolve(success([savedStore(1)]));
  await pending;
  await store.getState().fetchFavorites("A");
  assert.deepEqual(favoriteState(store), loggedOut);
  assert.equal(calls.length, 2);
});

test("load failures remain distinct from a successfully loaded empty list and retry clears error", async () => {
  const { store, plans } = loadStore();
  store.getState().setFavoritesOwner("A");
  for (const result of [failure("cannot load favorites"), success(null)]) {
    plans.push({ result });
    await store.getState().fetchFavorites("A");
    assert.equal(store.getState().favoritesLoading, false);
    assert.equal(store.getState().favoritesLoaded, false);
    assert.ok(store.getState().favoritesError);
  }
  plans.push({ result: success([{ store_id: 1 }]) });
  await store.getState().fetchFavorites("A");
  assert.ok(store.getState().favoritesError);
  plans.push({ result: success([]) });
  await store.getState().fetchFavorites("A");
  assert.equal(store.getState().favoritesLoaded, true);
  assert.equal(store.getState().favoritesError, null);
  assert.deepEqual(favoriteState(store).ids, []);
});

test("concurrent reads are shared and failed pagination preserves cards and cursor for retry", async () => {
  const { store, plans, calls } = loadStore();
  store.getState().setFavoritesOwner("A");
  plans.push({ result: success([savedStore(4)]), nextCursor: 36 });
  const first = store.getState().fetchFavorites("A");
  const second = store.getState().fetchFavorites("A");
  assert.equal(first, second);
  await first;
  plans.push({ result: failure("retry") });
  await store.getState().fetchFavorites("A", "more");
  assert.equal(store.getState().favoritesNextCursor, 36);
  assert.ok(store.getState().favoritesError);
  assert.deepEqual(favoriteState(store).ids, [4]);
  plans.push({ result: success([savedStore(4), savedStore(2)]) });
  await store.getState().fetchFavorites("A", "more");
  assert.equal(store.getState().favoritesNextCursor, null);
  assert.equal(store.getState().favoritesError, null);
  assert.deepEqual(favoriteState(store).ids, [4, 2]);
  await store.getState().fetchFavorites("A", "more");
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "/api/favorites?view=cards",
      "/api/favorites?view=cards&before=36",
      "/api/favorites?view=cards&before=36",
    ],
  );
});

test("only an acknowledged deletion removes the saved store and the cached heart", async () => {
  const { store, plans, calls, client } = loadStore();
  store.getState().setFavoritesOwner("A");
  client.setSaved("A", 1, true);
  plans.push({ result: success([savedStore(1), savedStore(2)]) });
  await store.getState().fetchFavorites("A");
  for (const result of [failure("denied"), success(null)]) {
    plans.push({ method: "DELETE", result, success: false });
    await assert.rejects(store.getState().removeFavorite(1, "A"));
    assert.deepEqual(favoriteState(store).ids, [1, 2]);
    assert.equal(client.useFavoriteIds.getState().storeIds.has(1), true);
  }
  const deletion = deferred<QueryResult>();
  plans.push({ method: "DELETE", result: deletion.promise });
  const remove = store.getState().removeFavorite(1, "A");
  assert.equal(await store.getState().removeFavorite(1, "A"), false);
  assert.deepEqual(favoriteState(store).ids, [1, 2]);
  deletion.resolve(success(null));
  assert.equal(await remove, true);
  assert.deepEqual(favoriteState(store).ids, [2]);
  assert.equal(client.useFavoriteIds.getState().storeIds.has(1), false);
  assert.equal(calls.length, 4);
  assert.ok(
    calls
      .slice(1)
      .every(
        (call) =>
          call.url === "/api/favorites?store_id=1" && call.owner === "A",
      ),
  );
});

test("a card reload in flight cannot restore a successfully deleted favorite", async () => {
  const { store, plans, calls } = loadStore();
  store.getState().setFavoritesOwner("A");
  const pending = deferred<QueryResult>();
  plans.push(
    { result: success([savedStore(1)]) },
    { result: pending.promise },
    { method: "DELETE", result: success(null) },
  );
  await store.getState().fetchFavorites("A");
  const loading = store.getState().fetchFavorites("A");
  await store.getState().removeFavorite(1, "A");
  assert.equal(calls[1].signal?.aborted, true);
  pending.resolve(success([savedStore(1)]));
  await loading;
  assert.deepEqual(favoriteState(store).ids, []);
  assert.equal(favoriteState(store).loading, false);
});

test("deleting during a first-page refresh keeps the last committed pagination cursor", async () => {
  const { store, plans, calls } = loadStore();
  store.getState().setFavoritesOwner("A");
  const firstPage = Array.from({ length: 100 }, (_, i) => savedStore(i + 1));
  const deletion = deferred<QueryResult>();
  const refresh = deferred<QueryResult>();
  plans.push(
    { result: success(firstPage), nextCursor: 36 },
    { method: "DELETE", result: deletion.promise },
    { result: refresh.promise, nextCursor: 35 },
    { result: success([savedStore(101)]) },
  );
  await store.getState().fetchFavorites("A");
  const removing = store.getState().removeFavorite(10, "A");
  const loading = store.getState().fetchFavorites("A");
  deletion.resolve(success(null));
  assert.equal(await removing, true);
  assert.equal(calls[2].signal?.aborted, true);
  refresh.resolve(success(firstPage));
  await loading;
  assert.equal(store.getState().favoritesNextCursor, 36);
  assert.equal(store.getState().favorites.length, 99);
  assert.match(text(loadPage(store, "A").render()), /즐겨찾기 더 보기/);
  await store.getState().fetchFavorites("A", "more");
  assert.equal(calls[3].url, "/api/favorites?view=cards&before=36");
  assert.equal(calls.length, 4);
  assert.equal(store.getState().favoritesNextCursor, null);
  assert.equal(favoriteState(store).ids.includes(10), false);
  assert.equal(favoriteState(store).ids.at(-1), 101);
});

for (const restore of [true, false]) {
  test(`a late removal cannot change the next session (restore A: ${restore})`, async () => {
    const { store, plans, calls } = loadStore();
    store.getState().setFavoritesOwner("A");
    await assert.rejects(
      store.getState().removeFavorite(1, "B"),
      /로그인이 필요합니다/,
    );
    assert.equal(calls.length, 0);
    const deletion = deferred<QueryResult>();
    plans.push(
      { method: "DELETE", result: deletion.promise },
      { result: success([savedStore(1)]) },
    );
    const mutation = store.getState().removeFavorite(1, "A");
    const rejected = assert.rejects(mutation, /사용자가 변경되었습니다/);
    store.getState().setFavoritesOwner("B");
    if (restore) {
      store.getState().setFavoritesOwner("A");
    }
    await store.getState().fetchFavorites(restore ? "A" : "B");
    const before = favoriteState(store);
    deletion.resolve(success(null));
    await rejected;
    assert.deepEqual(favoriteState(store), before);
    assert.equal(calls.length, 2);
  });
}

const jsxRuntime = {
  jsx: (type: unknown, props: Record<string, any>) => ({ type, props }),
  jsxs: (type: unknown, props: Record<string, any>) => ({ type, props }),
};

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

function loadPage(store: StoreHook, userId: string | null, loading = false) {
  const toasts: Array<Record<string, any>> = [];
  const redirects: string[] = [];
  const effects: Array<() => void> = [];
  let effectDependencies: unknown[] | undefined;
  const router = {
    replace: (path: string) => redirects.push(path),
    push: () => {},
    back: () => {},
  };
  const toast = (value: Record<string, any>) => toasts.push(value);
  const dependencies: Record<string, unknown> = {
    "react/jsx-runtime": jsxRuntime,
    react: {
      useEffect: (callback: () => void, dependencies: unknown[]) => {
        if (
          !effectDependencies ||
          dependencies.some(
            (value, index) => !Object.is(value, effectDependencies?.[index]),
          )
        ) {
          effects.push(callback);
          effectDependencies = dependencies;
        }
      },
      useState: (initial: unknown) => [initial, () => {}],
    },
    "next/image": { default: "Image" },
    "next/navigation": { useRouter: () => router },
    "@/contexts/AuthContext": {
      useAuth: () => ({ user: userId ? { id: userId } : null, loading }),
    },
    "@/hooks/use-pwa-detection": {
      usePWADetection: () => ({ navigateConditionally: () => {} }),
    },
    "@/components/ui/use-toast": { toast },
    "@/lib/store": {
      useStoreStore: Object.assign(() => store.getState(), {
        getState: store.getState,
      }),
    },
    "@/lib/image-utils": { shouldBeUnoptimized: () => false },
    "@/lib/business-hours": businessHours,
  };
  for (const [id, names] of [
    ["@/components/external-ratings", ["ExternalRatings"]],
    [
      "@/components/ui/alert-dialog",
      [
        "AlertDialog",
        "AlertDialogAction",
        "AlertDialogCancel",
        "AlertDialogContent",
        "AlertDialogDescription",
        "AlertDialogFooter",
        "AlertDialogHeader",
        "AlertDialogTitle",
        "AlertDialogTrigger",
      ],
    ],
    ["@/components/ui/badge", ["Badge"]],
    ["@/components/ui/button", ["Button"]],
    ["@/components/ui/card", ["Card", "CardContent"]],
    ["@/components/ui/separator", ["Separator"]],
    [
      "@/components/ui/tooltip",
      ["Tooltip", "TooltipContent", "TooltipProvider", "TooltipTrigger"],
    ],
    [
      "lucide-react",
      ["ChevronLeft", "Heart", "MapPin", "Navigation", "Trash2", "Utensils"],
    ],
  ] as Array<[string, string[]]>) {
    dependencies[id] = Object.fromEntries(names.map((name) => [name, name]));
  }
  const Page = loadModule("app/favorites/page.tsx", dependencies).default;
  return { render: () => Page() as Element, effects, toasts, redirects };
}

test("favorites card labels mixed menus neutrally and shows only structured hours", () => {
  const { store } = loadStore();
  const favorite = {
    ...savedStore(1),
    refillItems: [{ name: "샤브 뷔페" }, { name: "반반냄비 (전 인원 추가)" }],
  };
  const open = (lastOrder: string | null) => ({
    status: "open",
    periods: [{ start: "11:00", end: "22:00" }],
    breaks: [],
    lastOrder,
  });
  const page = loadPage(store, "A");
  for (const [businessHours, expected, absent] of [
    [
      { days: Array.from({ length: 7 }, () => open("21:00")), note: null },
      /영업시간: 11:00-22:00 · 라스트오더: 21:00/,
      /확인 필요/,
    ],
    [
      { days: Array.from({ length: 7 }, () => open(null)), note: null },
      /영업시간: 11:00-22:00/,
      /라스트오더/,
    ],
    [
      {
        days: Array.from({ length: 7 }, () => ({ status: "unknown" })),
        note: "매장 정비로 임시휴무.",
      },
      /매장 정비로 임시휴무\./,
      /영업시간:/,
    ],
  ] as const) {
    store.setState({
      favoritesOwnerId: "A",
      favoritesLoaded: true,
      favorites: [{ ...favorite, businessHours }] as any,
    });
    const card = text(page.render());
    assert.match(card, expected);
    assert.doesNotMatch(card, absent);
    assert.doesNotMatch(card, /무한리필 메뉴/);
    assert.match(card, /등록 메뉴 및 옵션.*샤브 뷔페.*반반냄비/);
  }
});

test("card review counts distinguish confirmed zero and unavailable summaries", () => {
  const { store } = loadStore();
  store.getState().setFavoritesOwner("A");
  store.setState({
    favoritesLoaded: true,
    favorites: [
      { ...savedStore(1), avgRating: 4.6, reviewCount: 10001 },
      { ...savedStore(2), reviewCount: 0 },
      savedStore(3),
    ] as any,
  });
  const content = text(loadPage(store, "A").render());
  assert.match(content, /자체 평점 4.6 · 리뷰 10001개/);
  assert.match(content, /아직 작성된 자체 리뷰가 없습니다/);
  assert.match(content, /자체 리뷰 정보 없음/);
});

test("the more button keeps previous cards through failure and retries the same cursor", async () => {
  const { store, plans, calls } = loadStore();
  store.getState().setFavoritesOwner("A");
  plans.push({ result: success([savedStore(8)]), nextCursor: 42 });
  await store.getState().fetchFavorites("A");
  const page = loadPage(store, "A");
  const button = (label: string) => {
    const found = elements(page.render()).find(
      (item) => item.type === "Button" && text(item) === label,
    );
    assert.ok(found);
    return found.props;
  };
  const pending = deferred<QueryResult>();
  plans.push({ result: pending.promise });
  const more = button("즐겨찾기 더 보기").onClick();
  assert.equal(button("불러오는 중").disabled, true);
  assert.match(text(page.render()), /Store 8/);
  pending.resolve(failure("no access"));
  await more;
  assert.match(
    text(page.render()),
    /Store 8.*다음 즐겨찾기를 불러오지 못했습니다/,
  );
  plans.push({ result: success([savedStore(7)]) });
  await button("다시 시도").onClick();
  assert.equal(calls[1].url, "/api/favorites?view=cards&before=42");
  assert.equal(calls[1].url, calls[2].url);
  assert.match(text(page.render()), /Store 8.*Store 7/);
  assert.doesNotMatch(text(page.render()), /즐겨찾기 더 보기|다시 시도/);
});

test("favorites page hides unauthenticated, loading and mismatched-owner cached data before redirect", () => {
  const { store } = loadStore();
  store.setState({
    favoritesOwnerId: "A",
    favoritesLoaded: true,
    favorites: [savedStore(1, "Private A favorite")] as any,
  });
  for (const [userId, loading] of [
    [null, false],
    ["B", false],
    ["A", true],
  ] as const) {
    const page = loadPage(store, userId, loading);
    const tree = page.render();
    assert.equal(text(tree).includes("Private A favorite"), false);
    assert.equal(text(tree).includes("저장된 즐겨찾기가 없습니다"), false);
    assert.equal(
      elements(tree).some((item) =>
        item.props.className?.includes("animate-spin"),
      ),
      true,
    );
    if (!userId && !loading) {
      page.effects[0]();
      assert.deepEqual(page.redirects, ["/login"]);
    }
  }
});

test("favorites page renders load error with retry rather than a false empty result", async () => {
  const { store, plans } = loadStore();
  store.getState().setFavoritesOwner("A");
  plans.push({ result: failure("private DB error") });
  await store.getState().fetchFavorites("A");
  const page = loadPage(store, "A");
  const tree = page.render();
  assert.ok(elements(tree).some((item) => item.props.role === "alert"));
  assert.match(text(tree), /즐겨찾기를 불러오지 못했습니다/);
  assert.equal(text(tree).includes("저장된 즐겨찾기가 없습니다"), false);
  assert.equal(text(tree).includes("private DB error"), false);
  const retry = elements(tree).find(
    (item) => item.type === "Button" && text(item) === "다시 시도",
  );
  assert.ok(retry);
  plans.push({ result: success([]) });
  await retry.props.onClick();
  assert.match(text(page.render()), /저장된 즐겨찾기가 없습니다/);
});

test("batched invalidation and same-account restoration trigger a new load instead of a permanent spinner", async () => {
  const { store, plans } = loadStore();
  store.getState().setFavoritesOwner("A");
  store.setState({ favoritesLoaded: true });
  const page = loadPage(store, "A");
  page.render();
  store.getState().setFavoritesOwner(null);
  store.getState().setFavoritesOwner("A");
  page.render();
  assert.equal(page.effects.length, 2);
  plans.push({ result: success([]) });
  page.effects[1]();
  await setImmediate();
  assert.equal(store.getState().favoritesLoaded, true);
  assert.match(text(page.render()), /저장된 즐겨찾기가 없습니다/);
});

test("failed delete produces only an error toast, never a success toast", async () => {
  const { store, plans } = loadStore();
  store.getState().setFavoritesOwner("A");
  store.setState({
    favoritesLoaded: true,
    favorites: [savedStore(1)] as any,
  });
  plans.push({
    method: "DELETE",
    result: failure("delete denied"),
  });
  const page = loadPage(store, "A");
  const remove = elements(page.render()).find(
    (item) => item.type === "AlertDialogAction",
  );
  assert.ok(remove);
  await remove.props.onClick();
  assert.equal(page.toasts.length, 1);
  assert.equal(page.toasts[0].variant, "destructive");
  assert.equal(page.toasts[0].title, "오류");
});

test("late delete from the previous account cannot toast or refresh the new account", async () => {
  const { store, plans } = loadStore();
  const deletion = deferred<QueryResult>();
  const started = deferred<void>();
  store.getState().setFavoritesOwner("A");
  store.setState({ favoritesLoaded: true, favorites: [savedStore(1)] as any });
  plans.push({
    method: "DELETE",
    result: deletion.promise,
    started: () => started.resolve(),
  });
  const page = loadPage(store, "A");
  const remove = elements(page.render()).find(
    (item) => item.type === "AlertDialogAction",
  );
  assert.ok(remove);
  const removing = remove.props.onClick();
  await started.promise;
  store.getState().setFavoritesOwner("B");
  const before = favoriteState(store);
  deletion.resolve(success(null));
  await removing;
  assert.deepEqual(favoriteState(store), before);
  assert.deepEqual(page.toasts, []);
});

function loadAuth(store: StoreHook, url = "https://test.invalid/favorites") {
  const oauthRequests: Array<{
    provider: string;
    options: { redirectTo: string };
  }> = [];
  const states: any[] = [];
  const refs: Array<{ current: any }> = [];
  const publications: Array<{ userId: string | null; ownerId: string | null }> =
    [];
  const timers = new Map<number, { callback: () => void; delay: number }>();
  const effects: Array<() => void | (() => void)> = [];
  const signOutResult = deferred<{ error: unknown }>();
  let listener!: (event: string, session: unknown) => void;
  let verifiedUser: { id: string; email: string } | null = null;
  let authError: { retryable?: boolean; status?: number } | null = null;
  let stateIndex = 0;
  let refIndex = 0;
  let firstRender = true;
  let nextTimer = 1;
  const supabase = {
    auth: {
      onAuthStateChange: (callback: typeof listener) => {
        listener = callback;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      getUser: async () =>
        authError
          ? { data: { user: null }, error: authError }
          : { data: { user: verifiedUser }, error: null },
      signOut: () => signOutResult.promise,
      signInWithOAuth: async (request: (typeof oauthRequests)[number]) => {
        oauthRequests.push(request);
        return { error: null };
      },
    },
    from: (table: string) => {
      assert.equal(table, "profiles");
      const query: ProfileQuery = {
        select: () => query,
        eq: () => query,
        abortSignal: () => query,
        maybeSingle: async () => success({ username: "Test user" }),
      };
      return query;
    },
  };
  const dependencies = {
    "react/jsx-runtime": jsxRuntime,
    react: {
      createContext: () => ({ Provider: "AuthProvider" }),
      useContext: () => {},
      useCallback: (callback: unknown) => callback,
      useState: (initial: unknown) => {
        const index = stateIndex++;
        if (!(index in states)) {
          states[index] = initial;
        }
        return [
          states[index],
          (value: any) => {
            states[index] = value;
            if (index === 0) {
              publications.push({
                userId: value?.id ?? null,
                ownerId: store.getState().favoritesOwnerId,
              });
            }
          },
        ];
      },
      useRef: (initial: unknown) => {
        const index = refIndex++;
        if (!refs[index]) {
          refs[index] = { current: initial };
        }
        return refs[index];
      },
      useEffect: (callback: () => void | (() => void)) => {
        if (firstRender) {
          effects.push(callback);
        }
      },
    },
    "@/components/ui/use-toast": { toast: () => {} },
    "@/lib/logger": { authLogger: { error: () => {}, debug: () => {} } },
    "@/lib/store": { useStoreStore: store },
    "@/lib/supabase/client": { supabaseBrowser: supabase },
    "@/lib/utils": { getSafeReturnUrl },
    "@supabase/supabase-js": {
      AuthError: class extends Error {},
      isAuthRetryableFetchError: (error: { retryable?: boolean } | null) =>
        error?.retryable === true,
    },
    "next/navigation": {
      useRouter: () => ({ replace: () => {}, refresh: () => {} }),
    },
  };
  const { AuthProvider } = loadModule(
    "contexts/AuthContext.tsx",
    dependencies,
    {
      window: {
        location: new URL(url),
      },
      setTimeout: (callback: () => void, delay: number) => {
        const id = nextTimer++;
        timers.set(id, { callback, delay });
        return id;
      },
      clearTimeout: (id: number) => timers.delete(id),
    },
  );
  const render = () => {
    stateIndex = 0;
    refIndex = 0;
    const tree = AuthProvider({ children: null }) as Element;
    firstRender = false;
    return tree.props.value;
  };
  render();
  const cleanup = effects[0]();
  const authenticate = async (id: string) => {
    verifiedUser = { id, email: `${id}@test.invalid` };
    listener("SIGNED_IN", { user: verifiedUser });
    for (const [timerId, timer] of [...timers]) {
      if (timer.delay === 0) {
        timers.delete(timerId);
        timer.callback();
      }
    }
    await setImmediate();
  };
  const runTimer = async (delay: number) => {
    const entry = [...timers].find(([, timer]) => timer.delay === delay);
    assert.ok(entry, `Missing ${delay} ms timer`);
    timers.delete(entry[0]);
    entry[1].callback();
    await setImmediate();
  };
  return {
    runTimer,
    pendingDelays: () => [...timers.values()].map((timer) => timer.delay),
    failAuth: (error: typeof authError) => (authError = error),
    loading: () => render().loading,
    render,
    authenticate,
    publications,
    listener,
    signOutResult,
    oauthRequests,
    cleanup,
  };
}

for (const provider of ["google", "kakao"] as const) {
  test(`${provider} login keeps the local callback port and original store`, async () => {
    const { store } = loadStore();
    const destination = "/store/2087?tab=reviews";
    const auth = loadAuth(
      store,
      `http://localhost:3100/login?returnUrl=${encodeURIComponent(destination)}`,
    );
    const { signInWithGoogle, signInWithKakao } = auth.render();
    const signIn = provider === "google" ? signInWithGoogle : signInWithKakao;
    await signIn();
    assert.equal(auth.oauthRequests.length, 1);
    const [request] = auth.oauthRequests;
    assert.equal(request.provider, provider);
    const redirect = new URL(request.options.redirectTo);
    assert.equal(
      redirect.origin + redirect.pathname,
      "http://localhost:3100/auth/callback",
    );
    assert.equal(redirect.searchParams.get("returnUrl"), destination);
  });
}

test("AuthContext clears favorites before publishing changed/null user and before signout resolves", async () => {
  const { store } = loadStore();
  const auth = loadAuth(store);
  await auth.authenticate("A");
  store.setState({ favorites: [savedStore(1)] as any, favoritesLoaded: true });
  const accountChange = auth.authenticate("B");
  assert.equal(store.getState().favoritesOwnerId, null);
  assert.deepEqual(favoriteState(store).ids, []);
  await accountChange;
  assert.equal(store.getState().favoritesOwnerId, "B");
  const signout = auth.render().signOut();
  assert.equal(store.getState().favoritesOwnerId, null);
  auth.signOutResult.resolve({ error: null });
  await signout;
  for (const publication of auth.publications) {
    assert.equal(publication.ownerId, publication.userId);
  }
  assert.equal(auth.render().user, null);
  if (typeof auth.cleanup === "function") {
    auth.cleanup();
  }
});

test("a temporary authentication outage keeps the verified user and is retried, a rejection signs out", async () => {
  const { store } = loadStore();
  const auth = loadAuth(store);
  await auth.authenticate("A");
  for (const outage of [
    { retryable: true },
    { status: 429 },
    { status: 503 },
  ]) {
    auth.failAuth(outage);
    await auth.authenticate("A");
    assert.equal(auth.render().user.id, "A");
    assert.equal(auth.loading(), false);
    assert.equal(store.getState().favoritesOwnerId, "A");
    auth.failAuth(null);
    await auth.runTimer(1000);
    assert.equal(auth.render().user.id, "A");
    assert.deepEqual(auth.pendingDelays(), []);
  }
  auth.failAuth({ status: 401 });
  await auth.authenticate("A");
  assert.equal(auth.render().user, null);
  assert.equal(store.getState().favoritesOwnerId, null);
  assert.deepEqual(auth.pendingDelays(), []);
});

test("a first visit during an outage recovers on retry and stops waiting when retries run out", async () => {
  const { store } = loadStore();
  for (const recovers of [true, false]) {
    const auth = loadAuth(store);
    auth.failAuth({ status: 503 });
    await auth.authenticate("A");
    assert.equal(auth.render().user, null);
    assert.equal(auth.loading(), true);
    if (recovers) {
      auth.failAuth(null);
      await auth.runTimer(1000);
      assert.equal(auth.render().user.id, "A");
    } else {
      for (const delay of [1000, 3000, 10000]) {
        await auth.runTimer(delay);
      }
      assert.equal(auth.render().user, null);
      assert.deepEqual(auth.pendingDelays(), []);
    }
    assert.equal(auth.loading(), false);
  }
});

test("SIGNED_OUT event invalidates cached and in-flight favorites before publishing null", async () => {
  const { store, plans } = loadStore();
  const auth = loadAuth(store);
  await auth.authenticate("A");
  store.setState({ favorites: [savedStore(1)] as any, favoritesLoaded: true });
  const late = deferred<QueryResult>();
  const started = deferred<void>();
  plans.push({
    result: late.promise,
    started: () => started.resolve(),
  });
  const request = store.getState().fetchFavorites("A");
  await started.promise;
  auth.listener("SIGNED_OUT", null);
  const before = favoriteState(store);
  assert.equal(before.owner, null);
  assert.deepEqual(before.ids, []);
  assert.equal(auth.publications.at(-1)?.ownerId, null);
  late.resolve(failure("late after logout"));
  await request;
  assert.deepEqual(favoriteState(store), before);
  if (typeof auth.cleanup === "function") {
    auth.cleanup();
  }
});

test("failed signout restores only verified ownership, never cached prior-account favorites", async () => {
  const { store } = loadStore();
  const auth = loadAuth(store);
  await auth.authenticate("A");
  store.setState({ favorites: [savedStore(1)] as any, favoritesLoaded: true });
  const signout = auth.render().signOut();
  const error = new Error("signout unavailable");
  const rejection = assert.rejects(signout, (caught) => caught === error);
  assert.equal(store.getState().favoritesOwnerId, null);
  auth.signOutResult.resolve({ error });
  await rejection;
  assert.equal(store.getState().favoritesOwnerId, "A");
  assert.equal(store.getState().favoritesLoaded, false);
  assert.deepEqual(favoriteState(store).ids, []);
  assert.equal(auth.render().user.id, "A");
  if (typeof auth.cleanup === "function") {
    auth.cleanup();
  }
});
