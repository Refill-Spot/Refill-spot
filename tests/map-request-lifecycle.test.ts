import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { reconcileSelectedStore } from "../lib/map-selection";
import { parseCoordinates } from "../lib/coordinate-input";

type Element = { type: unknown; props: Record<string, any> };
type Row = { id: number; name: string; address: string };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

// Like coordinate-dispatch.test.ts, run production hooks/JSX, not a request-model copy.
function hookHarness() {
  const states: any[] = [];
  const refs: Array<{ current: any }> = [];
  const callbacks: Array<{ value: any; dependencies: unknown[] }> = [];
  const memos: Array<{ value: any; dependencies: unknown[] }> = [];
  const effects: Array<{
    dependencies?: unknown[];
    cleanup?: () => void;
  }> = [];
  let stateIndex = 0;
  let refIndex = 0;
  let callbackIndex = 0;
  let memoIndex = 0;
  let effectIndex = 0;
  let pendingEffects: Array<() => void> = [];
  let dirty = false;
  let writes = 0;
  const same = (left: unknown[] | undefined, right: unknown[] | undefined) =>
    left !== undefined &&
    right !== undefined &&
    left.length === right.length &&
    left.every((value, index) => Object.is(value, right[index]));
  const hooks = {
    Suspense: "Suspense",
    memo: (component: unknown) => component,
    useState: (initial: any) => {
      const index = stateIndex++;
      if (!(index in states)) {
        states[index] = typeof initial === "function" ? initial() : initial;
      }
      return [
        states[index],
        (update: any) => {
          writes += 1;
          const next =
            typeof update === "function" ? update(states[index]) : update;
          if (!Object.is(next, states[index])) {
            states[index] = next;
            dirty = true;
          }
        },
      ];
    },
    useRef: (initial: any) => {
      const index = refIndex++;
      refs[index] ??= { current: initial };
      return refs[index];
    },
    useCallback: (callback: any, dependencies: unknown[]) => {
      const index = callbackIndex++;
      if (!same(callbacks[index]?.dependencies, dependencies)) {
        callbacks[index] = { value: callback, dependencies: [...dependencies] };
      }
      return callbacks[index].value;
    },
    useMemo: (factory: () => unknown, dependencies: unknown[]) => {
      const index = memoIndex++;
      if (!same(memos[index]?.dependencies, dependencies)) {
        memos[index] = { value: factory(), dependencies: [...dependencies] };
      }
      return memos[index].value;
    },
    useEffect: (
      callback: () => void | (() => void),
      dependencies?: unknown[],
    ) => {
      const index = effectIndex++;
      if (!same(effects[index]?.dependencies, dependencies)) {
        pendingEffects.push(() => {
          effects[index]?.cleanup?.();
          const cleanup = callback();
          effects[index] = {
            dependencies: dependencies && [...dependencies],
            cleanup: typeof cleanup === "function" ? cleanup : undefined,
          };
        });
      }
    },
  };
  return {
    hooks,
    render<T>(callback: () => T): T {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        stateIndex = refIndex = callbackIndex = memoIndex = effectIndex = 0;
        dirty = false;
        pendingEffects = [];
        const result = callback();
        for (const effect of pendingEffects) {
          effect();
        }
        if (!dirty) {
          return result;
        }
      }
      throw new Error("Unexpected render loop");
    },
    cleanup: () => effects.forEach((effect) => effect.cleanup?.()),
    get writes() {
      return writes;
    },
  };
}

function elements(node: unknown): Element[] {
  if (Array.isArray(node)) {
    return node.flatMap(elements);
  }
  if (!node || typeof node !== "object" || !("props" in node)) {
    return [];
  }
  const element = node as Element;
  return [element, ...elements(element.props.children)];
}

function text(node: unknown): string {
  if (Array.isArray(node)) {
    return node.map(text).join("");
  }
  if (node && typeof node === "object" && "props" in node) {
    return text((node as Element).props.children);
  }
  return typeof node === "string" || typeof node === "number"
    ? String(node)
    : "";
}

function rows(count: number, firstId = 1): Row[] {
  return Array.from({ length: count }, (_, index) => ({
    id: firstId + index,
    name: `가게 ${firstId + index}`,
    address: "서울 마포구 홍대입구",
  }));
}

const hongdae = "lat=37.557&lng=126.924&source=manual&searchLocation=홍대";

function loadMapPage(
  query = `${hongdae}&categories=고기`,
  savedLocation: { lat: number; lng: number; source: string } | null = null,
  desktop = true,
) {
  let onLayoutChange: (() => void) | undefined;
  const harness = hookHarness();
  let searchParams = new URLSearchParams(query);
  const timers = new Map<number, { callback: () => void; delay: number }>();
  let nextTimer = 0;
  const requests: Array<{
    url: string;
    signal: AbortSignal;
    headers: () => void;
    succeed: (data: Row[], hasMore?: boolean, page?: number) => void;
    fail: (error?: Error) => void;
    failHttp: () => void;
  }> = [];
  const saved: Array<Record<string, any>> = [];
  const toasts: Array<Record<string, any>> = [];
  const replaced: string[] = [];
  const router = { replace: (url: string) => replaced.push(url) };
  const jsx = (type: unknown, props: Element["props"]) => ({ type, props });
  const toast = (message: Record<string, any>) =>
    toasts.push(structuredClone(message));
  const logger = { debug: () => {}, info: () => {}, error: () => {} };
  const dependencies: Record<string, unknown> = {
    react: harness.hooks,
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/components/error-boundary": { ErrorBoundary: "ErrorBoundary" },
    "@/components/header": { default: "Header" },
    "@/components/kakao-map": { default: "KakaoMap" },
    "@/components/search-filters": { default: "SearchFilters" },
    "@/components/skeleton-loader": { StoreListSkeleton: "StoreListSkeleton" },
    "@/components/store-list": { default: "StoreList" },
    "@/components/ui/button": { Button: "Button" },
    "@/components/ui/drawer": {
      Drawer: "Drawer",
      DrawerClose: "DrawerClose",
      DrawerContent: "DrawerContent",
      DrawerDescription: "DrawerDescription",
      DrawerHeader: "DrawerHeader",
      DrawerTitle: "DrawerTitle",
    },
    "@/components/ui/sheet": {
      Sheet: "Sheet",
      SheetContent: "SheetContent",
      SheetDescription: "SheetDescription",
      SheetHeader: "SheetHeader",
      SheetTitle: "SheetTitle",
    },
    "@/components/ui/use-toast": { toast },
    "@/hooks/use-geolocation": { useGeolocation: () => ({}) },
    "@/hooks/use-media-query": {
      useMediaQuery: (_query: string, onChange?: () => void) => {
        onLayoutChange = onChange;
        return desktop;
      },
    },
    "@/lib/location-storage": {
      getUserLocation: () => savedLocation,
      isLocationValid: () => savedLocation !== null,
      saveUserLocation: (location: Record<string, any>) =>
        saved.push(structuredClone(location)),
    },
    "@/lib/logger": { apiLogger: logger, geolocationLogger: logger },
    "@/lib/map-selection": { reconcileSelectedStore },
    "@/lib/coordinate-input": { parseCoordinates },
    "lucide-react": {
      List: "List",
      Loader2: "Loader2",
      Map: "Map",
      SlidersHorizontal: "SlidersHorizontal",
      X: "X",
    },
    "next/navigation": {
      useRouter: () => router,
      useSearchParams: () => searchParams,
    },
  };
  const exported: Record<string, any> = {};
  const compiled = ts.transpileModule(
    readFileSync(resolve("app/map/page.tsx"), "utf8"),
    {
      fileName: "app/map/page.tsx",
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  );
  runInNewContext(compiled.outputText, {
    exports: exported,
    AbortController,
    Error,
    URLSearchParams,
    window: { location: { pathname: "/map" } },
    document: { activeElement: null },
    HTMLElement: class {},
    console: { error: () => {}, log: () => {}, warn: () => {} },
    setTimeout: (callback: () => void, delay: number) => {
      const id = ++nextTimer;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
    // Intentionally never observe abort: ownership must work without transport help.
    fetch: (url: string, options: { signal: AbortSignal }) => {
      const response = deferred<Record<string, unknown>>();
      const body = deferred<Record<string, unknown>>();
      const headers = () =>
        response.resolve({ ok: true, status: 200, json: () => body.promise });
      requests.push({
        url,
        signal: options.signal,
        headers,
        succeed: (data, hasMore = false, page = 1) => {
          headers();
          body.resolve({ success: true, data, pagination: { page, hasMore } });
        },
        fail: (error = new Error("Provider unavailable")) =>
          response.reject(error),
        failHttp: () =>
          response.resolve({
            ok: false,
            status: 503,
            text: async () => "Provider unavailable",
          }),
      });
      return response.promise;
    },
    require: (id: string) => {
      assert.ok(
        Object.hasOwn(dependencies, id),
        `Unexpected dependency: ${id}`,
      );
      return dependencies[id];
    },
  });
  const content = exported.default().props.children;
  const render = () =>
    harness.render<Element>(() => content.type(content.props));
  const element = (type: string) => {
    const found = elements(render()).find((node) => node.type === type);
    assert.ok(found, `Missing ${type}`);
    return found;
  };
  const button = (label: RegExp) => {
    const found = elements(render()).find(
      (node) => node.type === "Button" && label.test(text(node)),
    );
    assert.ok(found, `Missing button ${label}`);
    return found;
  };
  const snapshot = () => {
    const nodes = elements(render());
    const map = nodes.find((node) => node.type === "KakaoMap");
    const list = nodes.find((node) => node.type === "StoreList");
    return structuredClone({
      loading: nodes.some((node) => node.type === "StoreListSkeleton"),
      errors: nodes
        .filter((node) => node.props.role === "alert")
        .map((node) => text(node)),
      stores: list?.props.stores,
      mapStores: map?.props.stores,
      selectedStore: map?.props.selectedStore,
      more: nodes
        .filter(
          (node) =>
            node.type === "Button" && /가게 더 보기|로딩 중/.test(text(node)),
        )
        .map((node) => ({ label: text(node), disabled: node.props.disabled })),
    });
  };
  render();
  return {
    requests,
    saved,
    toasts,
    replaced,
    element,
    button,
    snapshot,
    switchLayout: () => {
      desktop = !desktop;
      onLayoutChange?.();
    },
    cleanup: harness.cleanup,
    setQuery: (query: string) => {
      searchParams = new URLSearchParams(query);
      return render();
    },
    flush: async () => {
      await setImmediate();
      return render();
    },
    expire: () => {
      assert.equal(timers.size, 1, "Exactly one owned request deadline");
      const [id, timer] = [...timers][0];
      assert.equal(timer.delay, 10000);
      timers.delete(id);
      timer.callback();
    },
    get writes() {
      return harness.writes;
    },
    get timerCount() {
      return timers.size;
    },
  };
}

function params(url: string) {
  return new URLSearchParams(url.split("?")[1]);
}

test("the mobile map panel reserves its real height and only overlays an expanded list", async () => {
  const page = loadMapPage(hongdae, null, false);
  page.requests[0].succeed(rows(3));
  await page.flush();

  function layout() {
    const nodes = elements(page.element("main"));
    const panel = nodes.find(
      (node) => node.props["aria-label"] === "모바일 가게 검색 결과",
    );
    assert.ok(panel);
    const stack = nodes.find(
      (node) =>
        Array.isArray(node.props.children) &&
        node.props.children.includes(panel),
    );
    assert.ok(stack);
    const [map] = stack.props.children;
    assert.match(stack.props.className, /\bflex-col\b/);
    assert.match(map.props.className, /\bflex-1\b/);
    assert.doesNotMatch(map.props.className, /13rem/);
    return panel.props.className.split(" ").includes("absolute");
  }

  assert.equal(layout(), false);
  page.button(/^목록 펼치기$/).props.onClick();
  assert.equal(layout(), true);
  page.button(/^지도$/).props.onClick();
  assert.equal(layout(), false);
  assert.equal(page.requests.length, 1);
  page.cleanup();
});

test("legacy search keeps the filtered list when switching the mobile map and results", async () => {
  const page = loadMapPage(`${hongdae}&search=스시`, null, false);
  const sushi = { id: 42, name: "리필 스시", address: "서울 마포구" };
  page.requests[0].succeed([...rows(2), sushi]);
  await page.flush();
  for (const label of [/^목록 펼치기$/, /^지도$/, /^목록 펼치기$/]) {
    page.button(label).props.onClick();
    await page.flush();
    assert.deepEqual(page.snapshot().stores, [sushi]);
  }
  assert.equal(page.requests.length, 1);
  assert.equal(params(page.requests[0].url).has("query"), false);
  page.cleanup();
});

test("opening a GPS link restores its coordinates without announcing a live fix", async () => {
  const page = loadMapPage("lat=37.557&lng=126.924&source=gps");
  page.requests[0].succeed(rows(1));
  await page.flush();
  assert.deepEqual(page.saved, [{ lat: 37.557, lng: 126.924, source: "gps" }]);
  assert.match(page.toasts.at(-1)?.description, /이전에 확인한 위치/);
  page.cleanup();
});

test("map keeps Hongdae's latest 19 category results when older 15-result JSON resolves last", async () => {
  const page = loadMapPage();
  page.requests[0].headers();
  await page.flush();
  page.setQuery(`${hongdae}&categories=고기,해산물`);
  assert.equal(page.requests[0].signal.aborted, true);
  assert.equal(page.timerCount, 1);
  const latest = rows(19, 100);
  page.requests[1].succeed(latest, true);
  await page.flush();
  page.element("StoreList").props.onStoreSelect(latest[0]);
  const before = page.snapshot();
  const writes = page.writes;
  const toasts = structuredClone(page.toasts);
  const saved = structuredClone(page.saved);
  page.requests[0].succeed(rows(15));
  await page.flush();
  assert.deepEqual(page.snapshot(), before);
  assert.deepEqual(before.stores, latest);
  assert.deepEqual(before.mapStores, latest);
  assert.equal(before.selectedStore.id, 100);
  assert.equal(page.writes, writes);
  assert.deepEqual(page.toasts, toasts);
  assert.deepEqual(page.saved, saved);
  assert.equal(page.saved.length, 1);
  assert.equal(params(page.requests[1].url).get("categories"), "고기,해산물");
  assert.equal(page.timerCount, 0);
  page.cleanup();
});

test("stale failure and cancellation finally cannot clear the latest loading/error/toast ownership", async () => {
  const page = loadMapPage();
  page.setQuery(`${hongdae}&categories=고기,해산물`);
  const writes = page.writes;
  const before = page.snapshot();
  page.requests[0].fail();
  await page.flush();
  assert.deepEqual(page.snapshot(), before);
  assert.equal(page.writes, writes);
  assert.equal(before.loading, true);
  assert.deepEqual(before.errors, []);
  assert.deepEqual(page.toasts, []);
  assert.deepEqual(page.saved, []);
  assert.equal(page.timerCount, 1);
  page.requests[1].succeed(rows(19, 100));
  await page.flush();
  assert.equal(page.snapshot().loading, false);
  assert.equal(page.timerCount, 0);
  page.cleanup();
});

test("superseded empty success cannot emit a no-results toast or replace current rows", async () => {
  const page = loadMapPage();
  page.setQuery(`${hongdae}&categories=해산물`);
  page.requests[1].succeed(rows(2, 50));
  await page.flush();
  const before = page.snapshot();
  const toasts = structuredClone(page.toasts);
  page.requests[0].succeed([]);
  await page.flush();
  assert.deepEqual(page.snapshot(), before);
  assert.deepEqual(page.toasts, toasts);
  assert.equal(page.saved.length, 1);
  page.cleanup();
});

test("stale append cannot change new filters' rows, selection, next page or hasMore", async () => {
  const page = loadMapPage();
  page.requests[0].succeed(rows(2), true);
  await page.flush();
  page.button(/가게 더 보기/).props.onClick();
  page.requests[1].headers();
  await page.flush();
  page.setQuery(`${hongdae}&categories=고기,해산물&distance=3&q=해물`);
  assert.equal(page.requests[1].signal.aborted, true);
  const latest = rows(3, 100);
  page.requests[2].succeed(latest, true);
  await page.flush();
  page.element("StoreList").props.onStoreSelect(latest[1]);
  const before = page.snapshot();
  const writes = page.writes;
  const toasts = structuredClone(page.toasts);
  page.requests[1].succeed(rows(2, 20), false, 2);
  await page.flush();
  assert.deepEqual(page.snapshot(), before);
  assert.equal(page.writes, writes);
  assert.deepEqual(page.toasts, toasts);
  page.button(/가게 더 보기/).props.onClick();
  assert.equal(params(page.requests[3].url).get("page"), "2");
  assert.equal(params(page.requests[3].url).get("categories"), "고기,해산물");
  assert.equal(params(page.requests[3].url).get("query"), "해물");
  page.cleanup();
  assert.equal(page.timerCount, 0);
  await setImmediate();
});

test("duplicate synchronous more calls issue one next page and are blocked during a new base load", async () => {
  const page = loadMapPage();
  page.requests[0].succeed(rows(2), true);
  await page.flush();
  const more = page.button(/가게 더 보기/).props.onClick;
  more();
  more();
  assert.equal(page.requests.length, 2);
  assert.equal(page.timerCount, 1);
  assert.equal(params(page.requests[1].url).get("page"), "2");
  assert.equal(page.snapshot().more[0].disabled, true);
  page.requests[1].succeed(rows(2, 20), true, 2);
  await page.flush();
  more();
  assert.equal(params(page.requests[2].url).get("page"), "3");
  page.setQuery(`${hongdae}&categories=해산물`);
  more();
  more();
  assert.equal(page.requests.length, 4);
  assert.equal(page.requests[2].signal.aborted, true);
  assert.equal(page.snapshot().loading, true);
  assert.equal(page.timerCount, 1);
  page.requests[3].succeed(rows(1, 100), false);
  await page.flush();
  more();
  assert.equal(page.requests.length, 4);
  assert.equal(page.timerCount, 0);
  page.cleanup();
});

test("timeout covers fetch and JSON despite ignored abort, keeps a recoverable error and rejects late writes", async () => {
  for (const bodyStarted of [false, true]) {
    const page = loadMapPage();
    if (bodyStarted) {
      page.requests[0].headers();
      await page.flush();
    }
    page.expire();
    await page.flush();
    const before = page.snapshot();
    const writes = page.writes;
    const toasts = structuredClone(page.toasts);
    assert.equal(page.requests[0].signal.aborted, true);
    assert.equal(before.loading, false);
    assert.match(before.errors[0], /시간이 초과/);
    assert.deepEqual(before.mapStores, []);
    assert.deepEqual(page.saved, []);
    assert.equal(page.toasts.length, 1);
    assert.equal(page.toasts[0].title, "시간 초과");
    assert.equal(page.timerCount, 0);
    page.requests[0].succeed(rows(15), true);
    await page.flush();
    assert.deepEqual(page.snapshot(), before);
    assert.equal(page.writes, writes);
    assert.deepEqual(page.toasts, toasts);
    assert.deepEqual(page.saved, []);
    page.button(/^다시 시도$/).props.onClick();
    assert.equal(page.requests[1].url, page.requests[0].url);
    page.requests[1].succeed(rows(19, 100));
    await page.flush();
    assert.equal(page.snapshot().stores.length, 19);
    assert.deepEqual(page.snapshot().errors, []);
    assert.equal(page.timerCount, 0);
    page.cleanup();
  }
});

test("unmount aborts and clears deadlines without later state, storage or toast writes", async () => {
  for (const stage of ["fetch", "json", "append"] as const) {
    const page = loadMapPage();
    if (stage === "json") {
      page.requests[0].headers();
      await page.flush();
    }
    if (stage === "append") {
      page.requests[0].succeed(rows(2), true);
      await page.flush();
      page.button(/가게 더 보기/).props.onClick();
    }
    const pending = page.requests.at(-1)!;
    page.cleanup();
    const writes = page.writes;
    const toasts = structuredClone(page.toasts);
    const saved = structuredClone(page.saved);
    assert.equal(pending.signal.aborted, true);
    assert.equal(page.timerCount, 0);
    pending.succeed(rows(5, 50), true, 2);
    await setImmediate();
    assert.equal(page.writes, writes);
    assert.deepEqual(page.toasts, toasts);
    assert.deepEqual(page.saved, saved);
  }
});

test("append failure preserves rows, selection and next-page retry without hiding the map", async () => {
  for (const timeout of [false, true]) {
    const page = loadMapPage(
      `${hongdae}&categories=고기,해산물&distance=3&rating=4&q=해물`,
    );
    const first = rows(2);
    page.requests[0].succeed(first, true);
    await page.flush();
    page.element("StoreList").props.onStoreSelect(first[1]);
    page.button(/가게 더 보기/).props.onClick();
    if (timeout) {
      page.expire();
    } else {
      page.requests[1].failHttp();
    }
    await page.flush();
    const failed = page.snapshot();
    assert.deepEqual(failed.stores, first);
    assert.deepEqual(failed.mapStores, first);
    assert.equal(failed.selectedStore.id, 2);
    assert.deepEqual(failed.errors, []);
    assert.equal(failed.more[0].disabled, false);
    assert.equal(page.toasts.at(-1)?.variant, "destructive");
    assert.equal(page.timerCount, 0);
    page.button(/가게 더 보기/).props.onClick();
    assert.equal(page.requests[2].url, page.requests[1].url);
    assert.equal(params(page.requests[2].url).get("page"), "2");
    const second = rows(2, 20);
    page.requests[2].succeed(second, false, 2);
    await page.flush();
    const recovered = page.snapshot();
    assert.deepEqual(recovered.stores, [...first, ...second]);
    assert.deepEqual(recovered.mapStores, [...first, ...second]);
    assert.equal(recovered.selectedStore.id, 2);
    assert.deepEqual(recovered.more, []);
    if (timeout) {
      const writes = page.writes;
      page.requests[1].succeed(rows(10, 100), true, 2);
      await page.flush();
      assert.equal(page.writes, writes);
      assert.deepEqual(page.snapshot(), recovered);
    }
    page.cleanup();
  }
});

test("current-error retry preserves coordinates, categories, radius, rating and query across generations", async () => {
  const page = loadMapPage(
    `${hongdae}&categories=고기,해산물&distance=3&rating=4&q=해물`,
  );
  page.requests[0].failHttp();
  await page.flush();
  assert.match(page.snapshot().errors[0], /불러오지 못했습니다/);
  assert.deepEqual(page.saved, []);
  assert.equal(page.toasts.length, 1);
  const retry = page.button(/^다시 시도$/).props.onClick;
  retry();
  assert.equal(page.requests[1].url, page.requests[0].url);
  retry();
  assert.equal(page.requests[1].signal.aborted, true);
  assert.equal(page.requests[2].url, page.requests[0].url);
  await page.flush();
  const writes = page.writes;
  const toasts = structuredClone(page.toasts);
  page.requests[1].fail();
  await page.flush();
  assert.equal(page.writes, writes);
  assert.deepEqual(page.toasts, toasts);
  assert.equal(page.snapshot().loading, true);
  page.requests[2].succeed(rows(19, 100), true);
  await page.flush();
  assert.equal(page.snapshot().stores.length, 19);
  assert.deepEqual(page.snapshot().errors, []);
  page.button(/가게 더 보기/).props.onClick();
  assert.equal(params(page.requests[3].url).get("page"), "2");
  assert.equal(params(page.requests[3].url).get("radius"), "3");
  assert.equal(params(page.requests[3].url).get("minRating"), "4");
  assert.equal(params(page.requests[3].url).get("query"), "해물");
  assert.equal(params(page.requests[3].url).get("categories"), "고기,해산물");
  page.cleanup();
  await setImmediate();
});

test("more belongs to the directly applied query, not stale URL filters", async () => {
  const page = loadMapPage();
  page.requests[0].succeed(rows(2), true);
  await page.flush();
  page.element("Header").props.onFilterToggle();
  page.element("SearchFilters").props.onApplyFilters(
    {
      latitude: 37.56,
      longitude: 126.93,
      categories: ["해산물"],
      maxDistance: 7,
      minRating: 4,
      query: "조개",
    },
    "filters",
  );
  assert.deepEqual(page.saved, [
    { lat: 37.557, lng: 126.924, source: "manual" },
  ]);
  assert.equal(page.toasts.at(-1)?.title, "필터 적용 완료");
  page.requests[1].succeed(rows(3, 100), true);
  await page.flush();
  page.button(/가게 더 보기/).props.onClick();
  const more = params(page.requests[2].url);
  assert.equal(more.get("lat"), "37.56");
  assert.equal(more.get("lng"), "126.93");
  assert.equal(more.get("radius"), "7");
  assert.equal(more.get("minRating"), "4");
  assert.equal(more.get("categories"), "해산물");
  assert.equal(more.get("query"), "조개");
  assert.equal(more.get("page"), "2");
  page.cleanup();
  await setImmediate();
});

test("applying or resetting panel filters reuses the saved center; explicit same-center GPS still records a selection", async () => {
  const savedCenter = { lat: 37.557, lng: 126.924, source: "manual" };
  const page = loadMapPage("", savedCenter);
  page.requests[0].succeed(rows(1));
  await page.flush();
  assert.equal(
    page.toasts.at(-1)?.description,
    "이전에 설정한 위치 주변의 가게를 표시합니다.",
  );
  page.element("Header").props.onFilterToggle();
  const panel = () => page.element("SearchFilters").props;
  assert.equal(panel().locationSource, "manual");
  const mapLocation = page.element("KakaoMap").props.userLocation;
  const coords = { latitude: savedCenter.lat, longitude: savedCenter.lng };

  for (const reset of [false, true]) {
    panel().onApplyFilters(
      reset
        ? {}
        : { ...coords, categories: ["한식"], maxDistance: 3, query: "국수" },
      "filters",
    );
    assert.equal(page.toasts.at(-1)?.title, "필터 적용 완료");
    assert.doesNotMatch(page.toasts.at(-1)?.description, /위치|이동/);
    const toastCount = page.toasts.length;
    page.setQuery(
      reset ? hongdae : `${hongdae}&categories=한식&distance=3&q=국수`,
    );
    const request = page.requests.at(-1)!;
    const search = params(request.url);
    assert.equal(search.get("lat"), String(savedCenter.lat));
    assert.equal(search.get("lng"), String(savedCenter.lng));
    assert.equal(search.get("categories"), reset ? null : "한식");
    assert.equal(search.get("radius"), reset ? "5" : "3");
    assert.equal(search.get("query"), reset ? null : "국수");
    request.succeed(rows(1));
    await page.flush();
    assert.equal(page.element("KakaoMap").props.userLocation, mapLocation);
    assert.deepEqual(page.saved, []);
    assert.equal(page.toasts.length, toastCount);
  }

  panel().onApplyFilters(coords, "gps");
  const gps = { ...savedCenter, source: "gps" };
  assert.deepEqual(page.saved, [gps]);
  assert.equal(page.toasts.at(-1)?.title, "위치 및 필터 적용 완료");
  page.setQuery("lat=37.557&lng=126.924&source=gps");
  page.requests.at(-1)!.succeed(rows(1));
  await page.flush();
  assert.equal(panel().locationSource, "gps");
  assert.deepEqual(page.saved, [gps]);
  page.cleanup();
});

test("default-origin pagination and retry retain the actual 10km base radius", async () => {
  const page = loadMapPage("categories=고기&q=곱창&rating=4");
  assert.equal(params(page.requests[0].url).get("radius"), "10");
  page.requests[0].failHttp();
  await page.flush();
  assert.deepEqual(page.saved, []);
  page.button(/^다시 시도$/).props.onClick();
  assert.equal(page.requests[1].url, page.requests[0].url);
  page.requests[1].succeed(rows(2), true);
  await page.flush();
  page.button(/가게 더 보기/).props.onClick();
  const more = params(page.requests[2].url);
  assert.equal(more.get("radius"), "10");
  assert.equal(more.get("categories"), "고기");
  assert.equal(more.get("query"), "곱창");
  assert.equal(more.get("minRating"), "4");
  assert.equal(more.get("page"), "2");
  page.cleanup();
  await setImmediate();
});

test("failed or stale initial URL, saved and default loads never announce success or save stale locations", async () => {
  for (const origin of ["url", "saved", "default"] as const) {
    const savedLocation =
      origin === "saved" ? { lat: 37.55, lng: 126.92, source: "manual" } : null;
    const failed = loadMapPage(origin === "url" ? hongdae : "", savedLocation);
    failed.requests[0].failHttp();
    await failed.flush();
    assert.deepEqual(failed.saved, []);
    assert.equal(failed.toasts.length, 1);
    assert.equal(failed.toasts[0].variant, "destructive");
    assert.equal(failed.timerCount, 0);
    failed.cleanup();

    const stale = loadMapPage(origin === "url" ? hongdae : "", savedLocation);
    stale.setQuery("lat=35&lng=129&source=manual&categories=해산물");
    stale.requests[1].succeed(rows(1, 100));
    await stale.flush();
    const saved = structuredClone(stale.saved);
    const toasts = structuredClone(stale.toasts);
    stale.requests[0].succeed(rows(15));
    await stale.flush();
    assert.deepEqual(stale.saved, saved);
    assert.deepEqual(stale.toasts, toasts);
    assert.deepEqual(saved, [{ lat: 35, lng: 129, source: "manual" }]);
    assert.equal(toasts.length, 1);
    assert.equal(stale.timerCount, 0);
    stale.cleanup();
  }
});

test("header store search asks the server for registered stores instead of filtering loaded rows", async () => {
  const page = loadMapPage(`${hongdae}&categories=고기&distance=3`);
  page.requests[0].succeed(rows(2));
  await page.flush();
  const toastCount = page.toasts.length;

  page.element("Header").props.onSearch(" 조개창고 ");
  assert.deepEqual(Object.fromEntries(params(page.replaced.at(-1)!)), {
    lat: "37.557",
    lng: "126.924",
    source: "manual",
    q: "조개창고",
    distance: "50",
  });
  page.setQuery(page.replaced.at(-1)!.split("?")[1]);
  assert.equal(page.requests.length, 2);
  const search = params(page.requests[1].url);
  assert.equal(search.get("query"), "조개창고");
  assert.equal(search.get("radius"), "50");
  assert.equal(search.get("categories"), null);

  page.requests[1].succeed(rows(20, 100), true);
  await page.flush();
  assert.equal(page.snapshot().stores.length, 20);
  assert.equal(page.snapshot().mapStores.length, 20);
  assert.equal(page.toasts.length, toastCount);
  page.button(/가게 더 보기/).props.onClick();
  assert.equal(params(page.requests[2].url).get("query"), "조개창고");
  assert.equal(params(page.requests[2].url).get("page"), "2");
  page.cleanup();
  await setImmediate();
});

test("choosing another center ends the store search and keeps the pressed categories", async () => {
  const page = loadMapPage(`${hongdae}&q=조개창고&distance=50&categories=고기`);
  page.requests[0].succeed(rows(2));
  await page.flush();
  const toastCount = page.toasts.length;
  const move = () =>
    page.element("KakaoMap").props.onManualSearch(37.5, 127.03);

  move();
  assert.deepEqual(Object.fromEntries(params(page.replaced.at(-1)!)), {
    lat: "37.5",
    lng: "127.03",
    source: "manual",
    categories: "고기",
  });
  page.setQuery(page.replaced.at(-1)!.split("?")[1]);
  assert.equal(page.requests.length, 2);
  const search = params(page.requests[1].url);
  assert.equal(search.get("lat"), "37.5");
  assert.equal(search.get("radius"), "5");
  assert.equal(search.get("query"), null);
  assert.equal(search.get("categories"), "고기");
  page.requests[1].succeed(rows(3));
  await page.flush();
  assert.deepEqual(page.saved.at(-1), {
    lat: 37.5,
    lng: 127.03,
    source: "manual",
  });
  assert.equal(page.toasts.length, toastCount + 1);

  // The URL cannot change here, so the page has to reload the list itself.
  const replacedCount = page.replaced.length;
  move();
  await page.flush();
  assert.equal(page.replaced.length, replacedCount);
  assert.equal(page.requests.length, 3);
  assert.equal(page.requests[2].url, page.requests[1].url);
  page.cleanup();
  await setImmediate();
});

test("a change made before the previous URL change lands builds on it", async () => {
  const last = () => Object.fromEntries(params(page.replaced.at(-1)!));
  const page = loadMapPage(`${hongdae}&categories=고기`);
  page.requests[0].succeed(rows(2));
  await page.flush();
  // The location dialog keeps the handler it had when the position was requested.
  const moveWhenLocated = page.element("Header").props.onCustomLocationSet;

  page.button(/^해산물$/).props.onClick();
  page.button(/^일식$/).props.onClick();
  assert.equal(last().categories, "고기,해산물,일식");
  page.button(/^고기$/).props.onClick();
  assert.equal(last().categories, "해산물,일식");

  moveWhenLocated(35.1577, 129.059, 5);
  assert.deepEqual(last(), {
    lat: "35.1577",
    lng: "129.059",
    source: "manual",
    categories: "해산물,일식",
  });
  page.button(/^해산물$/).props.onClick();
  assert.deepEqual(last(), {
    lat: "35.1577",
    lng: "129.059",
    source: "manual",
    categories: "일식",
  });

  // A URL changed elsewhere, such as browser back, becomes the new base.
  page.setQuery(`${hongdae}&categories=한식`);
  page.button(/^고기$/).props.onClick();
  assert.equal(last().lat, "37.557");
  assert.equal(last().categories, "한식,고기");
  page.cleanup();
  await setImmediate();
});

test("map mounts one results list and opens the correct filter without refetching on resize", async () => {
  for (const desktop of [false, true]) {
    const page = loadMapPage("", null, desktop);
    page.requests[0].succeed(rows(2));
    const nodes = async (type: string) =>
      elements(await page.flush()).filter((item) => item.type === type);
    assert.equal((await nodes("StoreList")).length, 1);
    assert.equal((await nodes("SearchFilters")).length, 0);
    page.element("Header").props.onFilterToggle();
    const first = desktop ? "Sheet" : "Drawer";
    const second = desktop ? "Drawer" : "Sheet";
    assert.equal(page.element(first).props.open, true);
    assert.equal((await nodes("SearchFilters")).length, 1);
    page.switchLayout();
    assert.equal((await nodes("StoreList")).length, 2);
    assert.equal(page.element(first).props.open, true);
    page.element(first).props.onOpenChange(false);
    assert.equal(page.element(first).props.open, false);
    page.element("Header").props.onFilterToggle();
    assert.equal(page.element(second).props.open, true);
    assert.equal(page.requests.length, 1);
    page.cleanup();
  }
});
