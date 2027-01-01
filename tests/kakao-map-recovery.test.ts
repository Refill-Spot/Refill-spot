import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { getMapPreviewPosition } from "../lib/map-preview-position";
import { reconcileSelectedStore } from "../lib/map-selection";
import {
  formatStoreDistance,
  getRepresentativeMenu,
} from "../lib/store-presentation";

type Element = { type: unknown; props: Record<string, any> };
type Coordinates = { lat: number; lng: number };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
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

// Same node:test/VM approach as coordinate-dispatch and map-request-lifecycle:
// execute production component hooks, effects and JSX, not a recovery model.
function hookHarness() {
  const states: any[] = [];
  const refs: Array<{ current: any }> = [];
  const callbacks: Array<{ value: any; dependencies: unknown[] }> = [];
  const effects: Array<{
    dependencies?: unknown[];
    cleanup?: () => void;
  }> = [];
  let stateIndex = 0;
  let refIndex = 0;
  let callbackIndex = 0;
  let effectIndex = 0;
  let pendingEffects: Array<() => void> = [];
  let dirty = false;
  let rendering = false;
  let writes = 0;
  const same = (left: unknown[] | undefined, right: unknown[] | undefined) =>
    left !== undefined &&
    right !== undefined &&
    left.length === right.length &&
    left.every((value, index) => Object.is(value, right[index]));
  return {
    hooks: {
      useState(initial: any) {
        const index = stateIndex++;
        if (!(index in states)) {
          states[index] = typeof initial === "function" ? initial() : initial;
        }
        return [
          states[index],
          (update: any) => {
            assert.equal(
              rendering,
              false,
              "state must not change during render",
            );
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
      useRef(initial: any) {
        const index = refIndex++;
        refs[index] ??= { current: initial };
        return refs[index];
      },
      useCallback(callback: any, dependencies: unknown[]) {
        const index = callbackIndex++;
        if (!same(callbacks[index]?.dependencies, dependencies)) {
          callbacks[index] = {
            value: callback,
            dependencies: [...dependencies],
          };
        }
        return callbacks[index].value;
      },
      useEffect(callback: () => void | (() => void), dependencies?: unknown[]) {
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
    },
    render(callback: () => Element, commit: (tree: Element) => void): Element {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        stateIndex = refIndex = callbackIndex = effectIndex = 0;
        dirty = false;
        pendingEffects = [];
        rendering = true;
        const result = callback();
        rendering = false;
        commit(result);
        pendingEffects.forEach((effect) => effect());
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

function fakeSdk() {
  type FailureStage = "constructor" | "center" | "listener" | null;
  const instances: FakeMap[] = [];
  const markers: FakeMarker[] = [];
  const clusters: Array<{ cleared: number; members: FakeMarker[] }> = [];
  const listeners: Array<{
    target: unknown;
    name: string;
    callback: () => void;
    removed: boolean;
  }> = [];
  let failure: FailureStage = null;
  function failAt(stage: FailureStage) {
    if (failure === stage) {
      failure = null;
      throw new Error("private-provider-detail");
    }
  }
  class LatLng {
    constructor(
      public lat: number,
      public lng: number,
    ) {}
    getLat() {
      return this.lat;
    }
    getLng() {
      return this.lng;
    }
  }
  class FakeMap {
    center: LatLng;
    level: number;
    operations: string[] = [];
    constructor(container: { children: unknown[] }, options: any) {
      this.center = options.center;
      this.level = options.level;
      container.children.push(this);
      instances.push(this);
      failAt("constructor");
    }
    setCenter(center: LatLng) {
      failAt("center");
      this.center = center;
      this.operations.push("center");
    }
    getCenter() {
      return this.center;
    }
    getLevel() {
      return this.level;
    }
    setLevel(level: number) {
      this.level = level;
      this.operations.push("level");
    }
    relayout() {
      this.operations.push("relayout");
    }
    panTo(center: LatLng) {
      this.center = center;
      this.operations.push("pan");
    }
    getProjection() {
      return { containerPointFromCoords: () => ({ x: 300, y: 200 }) };
    }
    setBounds() {
      this.operations.push("bounds");
      // 실제 SDK처럼 setBounds가 끝나기 전에 확대 수준 변경을 알린다.
      listeners
        .filter(
          (listener) =>
            listener.target === this &&
            listener.name === "zoom_changed" &&
            !listener.removed,
        )
        .forEach((listener) => listener.callback());
    }
    getBounds() {
      return {};
    }
  }
  class FakeMarker {
    map: FakeMap | null;
    position: LatLng;
    store?: any;
    detached = 0;
    constructor(options: any) {
      this.map = options.map;
      this.position = options.position;
      markers.push(this);
    }
    setMap(map: FakeMap | null) {
      this.map = map;
      if (map === null) {
        this.detached += 1;
      }
    }
    setImage() {}
    setZIndex() {}
    getPosition() {
      return this.position;
    }
  }
  const maps = {
    Map: FakeMap,
    LatLng,
    Marker: FakeMarker,
    MarkerImage: class {},
    Size: class {},
    Point: class {},
    services: { Places: class {}, Geocoder: class {} },
    LatLngBounds: class {
      extend() {}
    },
    MarkerClusterer: class {
      cleared = 0;
      members: FakeMarker[] = [];
      constructor() {
        clusters.push(this);
      }
      clear() {
        this.cleared += 1;
        this.members = [];
      }
      addMarkers(members: FakeMarker[]) {
        this.members = members;
      }
    },
    event: {
      addListener(target: unknown, name: string, callback: () => void) {
        listeners.push({ target, name, callback, removed: false });
        if (name === "zoom_changed") {
          failAt("listener");
        }
      },
      removeListener(target: unknown, name: string, callback: () => void) {
        listeners.forEach((listener) => {
          if (
            listener.target === target &&
            listener.name === name &&
            listener.callback === callback
          ) {
            listener.removed = true;
          }
        });
      },
      preventMap() {},
    },
  };
  return {
    maps,
    instances,
    markers,
    clusters,
    listeners,
    fail(stage: FailureStage) {
      failure = stage;
    },
    emit(target: unknown, name: string) {
      listeners
        .filter(
          (listener) =>
            listener.target === target &&
            listener.name === name &&
            !listener.removed,
        )
        .forEach((listener) => listener.callback());
    },
  };
}

const selectedStore = Object.freeze({
  id: 19,
  name: "선택한 홍대 가게",
  address: "서울 마포구 홍대입구",
  position: Object.freeze({ lat: 37.557, lng: 126.924, x: 0, y: 0 }),
  categories: Object.freeze(["고기"]),
  refillItems: Object.freeze([]),
  phoneNumber: null,
  distance: "0.4",
});
const stores = Object.freeze([selectedStore]);
const location = Object.freeze({ lat: 37.557, lng: 126.924 });

function loadMap(
  initial: Record<string, any> = {},
  requestedPhotoStoreId: number | null = null,
  viewportWidth = 390,
) {
  const hooks = hookHarness();
  const sdk = fakeSdk();
  const attempts: Array<ReturnType<typeof deferred<any>>> = [];
  const geolocations: Array<ReturnType<typeof deferred<Coordinates>>> = [];
  const selections: unknown[] = [];
  const movements: Coordinates[] = [];
  const searches: Coordinates[] = [];
  const toasts: unknown[] = [];
  const toast = (message: unknown) => toasts.push(message);
  const timers = new Map<number, { callback: () => void; delay: number }>();
  const observers: Array<{ callback: () => void; disconnected: boolean }> = [];
  let nextTimer = 0;
  const browser: {
    kakao?: { maps: unknown };
    matchMedia: (query: string) => { matches: boolean };
  } = {
    matchMedia: (query) => ({
      matches:
        viewportWidth <= Number(/^\(max-width: (\d+)px\)$/.exec(query)?.[1]),
    }),
  };
  const mapContainer = {
    clientWidth: 900,
    clientHeight: 600,
    children: [] as unknown[],
    clears: 0,
    replaceChildren() {
      this.clears += 1;
      this.children = [];
    },
  };
  const preview = { offsetWidth: 320, offsetHeight: 220 };
  const jsx = (type: unknown, props: Element["props"]) => ({ type, props });
  const dependencies: Record<string, unknown> = {
    react: hooks.hooks,
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/components/ui/button": { Button: "Button" },
    "@/components/ui/use-toast": { toast },
    "@/hooks/use-geolocation": {
      useGeolocation: () => geolocation,
    },
    "@/lib/kakao-sdk": {
      loadKakaoMaps() {
        const attempt = deferred<any>();
        attempts.push(attempt);
        return attempt.promise;
      },
    },
    "@/lib/logger": { mapLogger: { debug() {} } },
    "@/lib/map-selection": { reconcileSelectedStore },
    "@/lib/map-preview-position": { getMapPreviewPosition },
    "@/lib/store-presentation": { formatStoreDistance, getRepresentativeMenu },
    "lucide-react": Object.fromEntries(
      ["MapPin", "X", "ExternalLink", "Navigation", "Phone"].map((name) => [
        name,
        name,
      ]),
    ),
    "next/link": { default: "Link" },
  };
  const geolocation = {
    getCurrentPosition() {
      const request = deferred<Coordinates>();
      geolocations.push(request);
      return request.promise;
    },
  };
  const exported: Record<string, any> = {};
  const compiled = ts.transpileModule(
    readFileSync(resolve("components/kakao-map.tsx"), "utf8"),
    {
      fileName: "components/kakao-map.tsx",
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  );
  const schedule = (callback: () => void, delay: number) => {
    const id = ++nextTimer;
    timers.set(id, { callback, delay });
    return id;
  };
  runInNewContext(compiled.outputText, {
    exports: exported,
    Error,
    window: browser,
    document: {
      // 사진 요청이 시작된 가게의 목록 항목에만 <img>가 있다.
      querySelector: (selector: string) =>
        selector === `[data-store-select-id="${requestedPhotoStoreId}"]`
          ? { closest: () => ({ querySelector: () => ({}) }) }
          : null,
    },
    console: { error() {}, log() {}, warn() {} },
    setTimeout: schedule,
    clearTimeout: (id: number) => timers.delete(id),
    requestAnimationFrame: (callback: () => void) => schedule(callback, 0),
    cancelAnimationFrame: (id: number) => timers.delete(id),
    ResizeObserver: class {
      record: (typeof observers)[number];
      constructor(callback: () => void) {
        this.record = { callback, disconnected: false };
        observers.push(this.record);
      }
      observe() {}
      disconnect() {
        this.record.disconnected = true;
      }
    },
    require(id: string) {
      assert.ok(
        Object.hasOwn(dependencies, id),
        `Unexpected dependency: ${id}`,
      );
      return dependencies[id];
    },
  });
  let props: Record<string, any> = {
    stores,
    selectedStore,
    userLocation: location,
    onStoreSelect: (store: unknown) => selections.push(store),
    onLocationChange: (lat: number, lng: number) =>
      movements.push({ lat, lng }),
    onManualSearch: (lat: number, lng: number) => searches.push({ lat, lng }),
    ...initial,
  };
  let tree: Element;
  const render = (patch: Record<string, any> = {}) => {
    props = { ...props, ...patch };
    tree = hooks.render(
      () => exported.default(props),
      (result) => {
        for (const element of elements(result)) {
          const ref = element.props.ref;
          if (ref && typeof ref === "object") {
            ref.current =
              element.props["aria-label"] === "카카오 지도"
                ? mapContainer
                : preview;
          }
        }
      },
    );
    return tree;
  };
  render();
  return {
    sdk,
    hooks,
    attempts,
    geolocations,
    selections,
    movements,
    searches,
    toasts,
    mapContainer,
    observers,
    render,
    get tree() {
      return tree;
    },
    get props() {
      return props;
    },
    async succeed(index = attempts.length - 1) {
      browser.kakao = { maps: sdk.maps };
      attempts[index].resolve(sdk.maps);
      await setImmediate();
      render();
    },
    async fail(
      error = new Error("blocked-provider-key"),
      index = attempts.length - 1,
    ) {
      attempts[index].reject(error);
      await setImmediate();
      render();
    },
    button(label: string) {
      const button = elements(tree).find(
        (element) =>
          element.type === "Button" &&
          (text(element) === label || element.props["aria-label"] === label),
      );
      assert.ok(button, `Missing button: ${label}`);
      return button;
    },
    alerts() {
      return elements(tree).filter((element) => element.props.role === "alert");
    },
    runTimers(delay?: number) {
      for (const [id, timer] of [...timers]) {
        if (delay === undefined || timer.delay === delay) {
          timers.delete(id);
          timer.callback();
        }
      }
      render();
    },
    unmount: hooks.cleanup,
    pendingCallbacks: () => [...timers.values()].map((timer) => timer.callback),
  };
}

for (const timeout of [false, true]) {
  test(`SDK ${timeout ? "timeout" : "rejection"} shows provider alert, list/name-filter guidance and retry, not GPS advice`, async () => {
    const map = loadMap();
    const error = new Error("blocked-provider-key");
    if (timeout) {
      error.name = "TimeoutError";
    }
    await map.fail(error);
    assert.equal(map.alerts().length, 1);
    const alert = text(map.alerts()[0]);
    assert.match(alert, /지도와 지역\/주소 검색을 사용할 수 없습니다/);
    assert.match(alert, /목록 보기/);
    assert.match(alert, /필터의 검색어/);
    assert.doesNotMatch(
      alert,
      /위치 정보 오류|수동으로 지역|blocked-provider-key/,
    );
    assert.equal(/시간이 초과/.test(alert), timeout);
    assert.equal(map.button("지도 다시 불러오기").props.disabled, false);
    assert.equal(map.button("현재 위치").props.disabled, true);
    assert.equal(map.geolocations.length, 0);
    assert.equal(map.sdk.instances.length, 0);
    assert.equal(map.props.stores, stores);
    assert.equal(map.props.selectedStore, selectedStore);
    assert.match(text(map.tree), /선택한 홍대 가게/);
    map.unmount();
  });
}

test("retry synchronously excludes duplicate clicks, remains disabled pending, and recovers after another failure without clearing selection/location", async () => {
  const map = loadMap();
  await map.fail();
  const retry = map.button("지도 다시 불러오기").props.onClick;
  retry();
  retry();
  assert.equal(map.attempts.length, 2);
  map.render();
  const pending = map.button("지도 불러오는 중…");
  assert.equal(pending.props.disabled, true);
  assert.equal(pending.props["aria-busy"], true);
  pending.props.onClick();
  assert.equal(map.attempts.length, 2);
  await map.fail();
  assert.equal(map.button("지도 다시 불러오기").props.disabled, false);
  map.button("지도 다시 불러오기").props.onClick();
  await map.succeed();
  assert.equal(map.attempts.length, 3);
  assert.equal(map.sdk.instances.length, 1);
  assert.equal(map.alerts().length, 0);
  assert.equal(map.button("현재 위치").props.disabled, false);
  map.runTimers(100);
  const instance = map.sdk.instances[0];
  const marker = map.sdk.markers.find(
    (candidate) => candidate.store === selectedStore,
  );
  assert.ok(marker);
  assert.equal(marker.map, instance);
  assert.equal(map.props.stores, stores);
  assert.equal(map.props.selectedStore, selectedStore);
  assert.equal(map.props.userLocation, location);
  assert.deepEqual(map.selections, []);
  assert.deepEqual(map.searches, []);
  assert.deepEqual(map.movements, []);
  retry();
  assert.equal(
    map.attempts.length,
    3,
    "an old retry callback cannot replace a ready map",
  );
  instance.setCenter(new map.sdk.maps.LatLng(location.lat, location.lng));
  map.sdk.emit(instance, "dragend");
  map.render();
  map.button("이 지역에서 검색").props.onClick();
  map.runTimers(100);
  assert.deepEqual(map.searches, [location]);
  map.unmount();
});

test("GPS denial keeps the ready map and manual region-search advice, never claims SDK failure", async () => {
  const map = loadMap();
  await map.succeed();
  const request = map.button("현재 위치").props.onClick();
  assert.equal(map.geolocations.length, 1);
  map.geolocations[0].reject(new Error("permission denied"));
  await request;
  map.render();
  assert.equal(map.alerts().length, 1);
  assert.match(text(map.alerts()[0]), /위치 정보 오류/);
  assert.match(text(map.alerts()[0]), /수동으로 지역\/주소를 검색/);
  assert.doesNotMatch(
    text(map.alerts()[0]),
    /사용할 수 없습니다|지도 다시 불러오기/,
  );
  assert.equal(map.button("현재 위치").props.disabled, false);
  assert.equal(map.attempts.length, 1);
  map.sdk.emit(map.sdk.instances[0], "dragend");
  map.render();
  assert.ok(map.button("이 지역에서 검색"));
  const retryLocation = map.button("현재 위치").props.onClick();
  map.geolocations[1].resolve(location);
  await retryLocation;
  map.render();
  assert.equal(map.alerts().length, 0);
  map.unmount();
});

for (const stage of ["constructor", "center", "listener"] as const) {
  test(`initialization ${stage} failure cleans partial map/listeners, then retry creates usable map`, async () => {
    const map = loadMap();
    map.sdk.fail(stage);
    await map.succeed();
    const failed = map.sdk.instances[0];
    assert.ok(failed);
    assert.equal(map.mapContainer.children.length, 0);
    assert.ok(map.mapContainer.clears > 0);
    assert.ok(
      map.sdk.listeners
        .filter((listener) => listener.target === failed)
        .every((listener) => listener.removed),
    );
    assert.equal(
      map.sdk.markers.length,
      0,
      "partial maps must not publish marker effects",
    );
    assert.match(text(map.alerts()[0]), /초기화/);
    assert.match(text(map.alerts()[0]), /지도를 표시할 수 없습니다/);
    assert.match(
      text(map.alerts()[0]),
      /지역\/주소 검색은 계속 사용할 수 있습니다/,
    );
    assert.doesNotMatch(
      text(map.alerts()[0]),
      /지도와 지역\/주소 검색을 사용할 수 없습니다/,
    );
    assert.doesNotMatch(
      text(map.tree),
      /private-provider-detail|위치 정보 오류|수동으로 지역/,
    );
    assert.equal(map.button("현재 위치").props.disabled, true);
    map.button("지도 다시 불러오기").props.onClick();
    await map.succeed();
    assert.equal(map.sdk.instances.length, 2);
    assert.equal(map.mapContainer.children[0], map.sdk.instances[1]);
    assert.equal(map.alerts().length, 0);
    assert.equal(map.button("확대").props.disabled, false);
    map.button("확대").props.onClick();
    assert.equal(map.sdk.instances[1].level, 4);
    map.runTimers(100);
    assert.ok(map.sdk.markers.some((marker) => marker.store === selectedStore));
    assert.deepEqual(map.selections, []);
    map.sdk.listeners
      .filter((listener) => listener.target === failed)
      .forEach((listener) => listener.callback());
    assert.deepEqual(map.selections, []);
    assert.deepEqual(map.movements, []);
    map.unmount();
    assert.ok(map.sdk.markers.every((marker) => marker.map === null));
    assert.ok(map.sdk.listeners.every((listener) => listener.removed));
    assert.ok(map.observers.every((observer) => observer.disconnected));
  });
}

test("map failure after successful GPS is a provider initialization error and removes existing markers/listeners", async () => {
  const map = loadMap();
  await map.succeed();
  map.runTimers(100);
  assert.ok(map.sdk.markers.length > 0);
  const denied = map.button("현재 위치").props.onClick();
  map.geolocations[0].reject(new Error("permission denied"));
  await denied;
  map.render();
  assert.match(text(map.alerts()[0]), /수동으로 지역/);
  const request = map.button("현재 위치").props.onClick();
  map.sdk.fail("center");
  map.geolocations[1].resolve(location);
  await request;
  map.render();
  assert.match(text(map.alerts()[0]), /초기화/);
  assert.match(text(map.alerts()[0]), /지도를 표시할 수 없습니다/);
  assert.match(
    text(map.alerts()[0]),
    /지역\/주소 검색은 계속 사용할 수 있습니다/,
  );
  assert.doesNotMatch(text(map.tree), /위치 정보 오류|수동으로 지역/);
  assert.ok(map.sdk.markers.every((marker) => marker.map === null));
  assert.ok(map.sdk.clusters.every((cluster) => cluster.members.length === 0));
  assert.ok(map.sdk.listeners.every((listener) => listener.removed));
  map.button("지도 다시 불러오기").props.onClick();
  await map.succeed();
  map.runTimers(100);
  assert.equal(map.sdk.instances.length, 2);
  assert.equal(map.alerts().length, 0);
  assert.equal(map.props.selectedStore, selectedStore);
  map.unmount();
});

test("initialization failure cannot recommend region search when its services are no longer ready", async () => {
  const map = loadMap();
  map.sdk.maps.services.Places = undefined as any;
  map.sdk.fail("constructor");
  await map.succeed();
  assert.match(
    text(map.alerts()[0]),
    /지도와 지역\/주소 검색을 사용할 수 없습니다/,
  );
  assert.doesNotMatch(
    text(map.alerts()[0]),
    /검색은 계속 사용할 수 있습니다|수동으로 지역/,
  );
  assert.equal(map.button("지도 다시 불러오기").props.disabled, false);
  map.unmount();
});

test("uncontrolled marker selection survives provider failure and map recreation", async () => {
  const map = loadMap({ selectedStore: undefined });
  await map.succeed();
  map.runTimers(100);
  const marker = map.sdk.markers.find(
    (candidate) => candidate.store === selectedStore,
  );
  assert.ok(marker);
  map.sdk.emit(marker, "click");
  map.render();
  assert.match(text(map.tree), /선택한 홍대 가게/);
  assert.deepEqual(map.selections, [selectedStore]);
  const request = map.button("현재 위치").props.onClick();
  map.sdk.fail("center");
  map.geolocations[0].resolve(location);
  await request;
  map.render();
  assert.match(text(map.tree), /선택한 홍대 가게/);
  map.button("지도 다시 불러오기").props.onClick();
  await map.succeed();
  map.runTimers(100);
  assert.match(text(map.tree), /선택한 홍대 가게/);
  assert.deepEqual(map.selections, [selectedStore]);
  assert.equal(map.props.userLocation, location);
  map.unmount();
});

test("configuration failures finish loading, expose safe developer guidance and disable futile retry", async () => {
  const map = loadMap();
  const error = new Error("raw-secret-must-not-be-shown");
  error.name = "KakaoMapsConfigurationError";
  await map.fail(error);
  assert.match(text(map.alerts()[0]), /NEXT_PUBLIC_KAKAO_API_KEY/);
  assert.match(text(map.alerts()[0]), /재시작|다시 배포/);
  assert.doesNotMatch(
    text(map.tree),
    /raw-secret-must-not-be-shown|수동으로 지역/,
  );
  const retry = map.button("지도 다시 불러오기");
  assert.equal(retry.props.disabled, true);
  assert.equal(retry.props["aria-busy"], false);
  assert.equal(map.sdk.instances.length, 0);
  map.unmount();
});

for (const outcome of ["resolve", "reject"] as const) {
  test(`hidden and superseded SDK ${outcome} cannot write state or initialize a stale map`, async () => {
    const map = loadMap();
    map.render({ isVisible: false });
    const writes = map.hooks.writes;
    if (outcome === "resolve") {
      await map.succeed(0);
    } else {
      await map.fail(new Error("old failure"), 0);
    }
    assert.equal(map.hooks.writes, writes);
    assert.equal(map.sdk.instances.length, 0);
    map.render({ isVisible: true });
    assert.equal(map.attempts.length, 2);
    await map.succeed(1);
    assert.equal(map.sdk.instances.length, 1);
    assert.equal(map.alerts().length, 0);
    map.unmount();
  });

  test(`unmounted SDK ${outcome} cannot write state, toast or create a map`, async () => {
    const map = loadMap();
    map.unmount();
    const writes = map.hooks.writes;
    if (outcome === "resolve") {
      map.attempts[0].resolve(map.sdk.maps);
    } else {
      map.attempts[0].reject(new Error("late failure"));
    }
    await setImmediate();
    assert.equal(map.hooks.writes, writes);
    assert.equal(map.sdk.instances.length, 0);
    assert.deepEqual(map.toasts, []);
    assert.deepEqual(map.selections, []);
  });
}

test("initially hidden maps defer SDK work until visible", async () => {
  const map = loadMap({ isVisible: false });
  assert.equal(map.attempts.length, 0);
  map.render({ isVisible: true });
  assert.equal(map.attempts.length, 1);
  await map.succeed();
  assert.equal(map.sdk.instances.length, 1);
  map.unmount();
});

for (const outcome of ["resolve", "reject"] as const) {
  test(`a late previous attempt ${outcome} cannot overwrite a newer successful recovery`, async () => {
    const map = loadMap();
    map.render({ isVisible: false });
    map.render({ isVisible: true });
    assert.equal(map.attempts.length, 2);
    await map.succeed(1);
    const writes = map.hooks.writes;
    if (outcome === "resolve") {
      await map.succeed(0);
    } else {
      await map.fail(new Error("superseded failure"), 0);
    }
    assert.equal(map.hooks.writes, writes);
    assert.equal(map.sdk.instances.length, 1);
    assert.equal(map.alerts().length, 0);
    map.unmount();
  });
}

for (const [hidden, denied] of [
  [false, false],
  [false, true],
  [true, false],
  [true, true],
]) {
  test(`${hidden ? "hidden" : "unmounted"} map rejects late GPS ${denied ? "denial" : "success"}, manual search and captured listener writes`, async () => {
    const map = loadMap();
    await map.succeed();
    map.runTimers(100);
    const instance = map.sdk.instances[0];
    map.sdk.emit(instance, "dragend");
    map.render();
    map.button("이 지역에서 검색").props.onClick();
    const locationRequest = map.button("현재 위치").props.onClick();
    const pendingCallbacks = map.pendingCallbacks();
    if (hidden) {
      map.render({ isVisible: false });
    } else {
      map.unmount();
    }
    const writes = map.hooks.writes;
    const operations = instance.operations.length;
    const movements = map.movements.length;
    if (denied) {
      map.geolocations[0].reject(new Error("late denial"));
    } else {
      map.geolocations[0].resolve(location);
    }
    await locationRequest;
    pendingCallbacks.forEach((callback) => callback());
    map.sdk.listeners.forEach((listener) => listener.callback());
    assert.equal(map.hooks.writes, writes);
    assert.equal(instance.operations.length, operations);
    assert.equal(map.movements.length, movements);
    assert.deepEqual(map.searches, []);
    assert.deepEqual(map.selections, []);
    if (hidden) {
      map.unmount();
    }
  });
}

test("searching this area keeps the view the visitor chose, and the next location change moves the map again", async () => {
  const map = loadMap({ selectedStore: null });
  await map.succeed();
  map.runTimers();
  map.runTimers();
  const instance = map.sdk.instances[0];
  const chosen = { lat: 37.6, lng: 127.05 };
  instance.setCenter(new map.sdk.maps.LatLng(chosen.lat, chosen.lng));
  instance.setLevel(6);
  map.sdk.emit(instance, "dragend");
  map.render();
  map.button("이 지역에서 검색").props.onClick();
  map.runTimers();
  assert.deepEqual(map.searches, [chosen]);

  instance.operations.length = 0;
  // 위치가 먼저 바뀌고 새 결과는 나중에 도착한다.
  map.render({ userLocation: chosen });
  map.runTimers();
  map.render({ stores: Object.freeze([{ ...selectedStore, id: 20 }]) });
  map.runTimers();
  map.runTimers();
  assert.deepEqual(instance.operations, []);
  assert.equal(instance.center.lat, chosen.lat);
  assert.equal(instance.level, 6);

  map.render({ userLocation: location, stores });
  map.runTimers();
  map.runTimers();
  assert.equal(instance.operations.at(-1), "bounds");
  map.unmount();
});

test("fitting the search results does not offer an area search, but a visitor's zoom does", async () => {
  const map = loadMap({ selectedStore: null });
  await map.succeed();
  map.runTimers();
  map.runTimers();
  map.render();
  const instance = map.sdk.instances[0];
  assert.equal(instance.operations.at(-1), "bounds");
  assert.doesNotMatch(text(map.tree), /이 지역에서 검색/);
  assert.deepEqual(map.movements, []);

  map.sdk.emit(instance, "zoom_changed");
  map.render();
  assert.ok(map.button("이 지역에서 검색"));
  map.unmount();
});

test("fitting the search results is the last camera move, so far results stay in view", async () => {
  const map = loadMap({ selectedStore: null });
  await map.succeed();
  const instance = map.sdk.instances[0];
  assert.equal(instance.center.lat, location.lat);
  // Run timers in time order; a later one must not move the map back.
  for (const delay of [0, 100, 200, 300, 500]) {
    map.runTimers(delay);
  }
  assert.equal(instance.operations.at(-1), "bounds");
  map.unmount();
});

const photoStore = Object.freeze({
  ...selectedStore,
  imageUrls: Object.freeze(["https://example.org/store.jpg"]),
});
const photoStores = Object.freeze([photoStore]);

for (const width of [390, 639]) {
  test(`the first markers skip the extra wait on a ${width}px phone when the list and its first photo were ready before the map`, async () => {
    const map = loadMap(
      { selectedStore: null, stores: photoStores },
      photoStore.id,
      width,
    );
    await map.succeed();
    map.runTimers(0);
    assert.equal(
      map.sdk.markers.filter((marker) => marker.store === photoStore).length,
      1,
    );
    assert.equal(
      map.sdk.instances[0].operations.filter(
        (operation) => operation === "bounds",
      ).length,
      1,
    );
    assert.deepEqual(map.movements, []);
    map.unmount();
  });
}

for (const [reason, selected, requestedPhotoStoreId, width] of [
  ["the first photo has not been requested", null, null, 390],
  ["a store is already selected", photoStore, photoStore.id, 390],
  ["the screen is 640px wide", null, photoStore.id, 640],
  ["the screen is 1440px wide", null, photoStore.id, 1440],
] as const) {
  test(`the first markers keep the 100ms wait when ${reason}`, async () => {
    const map = loadMap(
      { selectedStore: selected, stores: photoStores },
      requestedPhotoStoreId,
      width,
    );
    await map.succeed();
    map.runTimers(0);
    assert.equal(map.sdk.markers.filter((marker) => marker.store).length, 0);
    map.runTimers(100);
    assert.equal(map.sdk.markers.filter((marker) => marker.store).length, 1);
    map.unmount();
  });
}

test("results that arrive after the map keep the 100ms wait", async () => {
  const map = loadMap(
    { selectedStore: null, stores: Object.freeze([]) },
    photoStore.id,
  );
  await map.succeed();
  map.render({ stores: photoStores });
  map.runTimers(0);
  assert.equal(map.sdk.markers.filter((marker) => marker.store).length, 0);
  map.runTimers(100);
  assert.equal(map.sdk.markers.filter((marker) => marker.store).length, 1);
  map.unmount();
});

for (const shown of [false, true]) {
  test(`new results keep the 100ms wait when they replace ${shown ? "shown" : "pending"} first markers`, async () => {
    const map = loadMap(
      { selectedStore: null, stores: photoStores },
      photoStore.id,
    );
    await map.succeed();
    if (shown) {
      map.runTimers(0);
    }
    const next = Object.freeze({ ...photoStore, id: 20 });
    map.render({ stores: Object.freeze([next]) });
    map.runTimers(0);
    assert.ok(!map.sdk.markers.some((marker) => marker.store === next));
    map.runTimers(100);
    assert.deepEqual(
      Array.from(
        map.sdk.clusters.at(-1)?.members ?? [],
        (marker) => marker.store,
      ),
      [next],
    );
    map.unmount();
  });
}

test("redrawing the same results after the first markers keeps the 100ms wait", async () => {
  const map = loadMap(
    { selectedStore: null, stores: photoStores },
    photoStore.id,
  );
  await map.succeed();
  map.runTimers(0);
  const created = map.sdk.markers.length;
  map.render({ enableClustering: false });
  map.runTimers(0);
  assert.equal(map.sdk.markers.length, created);
  map.runTimers(100);
  assert.ok(map.sdk.markers.length > created);
  map.unmount();
});
