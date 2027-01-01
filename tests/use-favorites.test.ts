import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { createStore, type StateCreator } from "zustand/vanilla";
import type { useStoreStore } from "../lib/store";

type Request = {
  url: string;
  owner?: string;
  signal?: AbortSignal;
  method: string;
  answer: (status: number, body?: unknown) => Promise<void>;
};

// Run the production hook; React, sign-in state and HTTP are the only stubs.
function loadHook() {
  const requests: Request[] = [];
  const toasts: Array<{ title: string }> = [];
  let user: { id: string } | null = { id: "A" };
  let effects: Array<() => void> = [];
  let previous: readonly unknown[] | undefined;
  const dependencies: Record<string, unknown> = {
    react: {
      useCallback: (callback: unknown) => callback,
      useEffect: (callback: () => void, deps: readonly unknown[]) => {
        if (
          !previous ||
          deps.some((value, index) => !Object.is(value, previous?.[index]))
        ) {
          effects.push(callback);
        }
        previous = deps;
      },
    },
    zustand: {
      create: (initialize: StateCreator<object>) => {
        const state = createStore(initialize);
        return Object.assign(
          (selector?: (state: object) => unknown) =>
            selector ? selector(state.getState()) : state.getState(),
          state,
        );
      },
    },
    "@/lib/api-utils": {},
    "@/lib/coordinate-input": {},
    "@/components/ui/use-toast": {
      toast: (value: { title: string }) => toasts.push(value),
    },
    "@/contexts/AuthContext": { useAuth: () => ({ user }) },
  };
  const globals = {
    AbortController,
    require: (id: string) => dependencies[id],
    console: { error() {} },
    fetch: (
      url: string,
      options: {
        method?: string;
        headers?: Record<string, string>;
        signal?: AbortSignal;
      } = {},
    ) =>
      new Promise((done) => {
        requests.push({
          url,
          owner: options.headers?.["X-Favorites-Owner"],
          signal: options.signal,
          method: options.method ?? "GET",
          answer: async (status, body = {}) => {
            done({
              ok: status < 400,
              status,
              json: async () => body,
            });
            await setImmediate();
          },
        });
      }),
  };
  function load(path: string) {
    const exported: Record<string, any> = {};
    runInNewContext(
      ts.transpileModule(readFileSync(resolve(path), "utf8"), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      }).outputText,
      { ...globals, exports: exported },
    );
    return exported;
  }
  dependencies["@/lib/favorites-client"] = load("lib/favorites-client.ts");
  const storeModule = load("lib/store.ts");
  dependencies["@/lib/store"] = storeModule;
  const store = storeModule.useStoreStore as typeof useStoreStore;
  store.getState().setFavoritesOwner("A");
  const exported = load("hooks/use-favorites.ts");
  return {
    store,
    requests,
    toasts,
    invalidate: exported.invalidateFavorites as () => void,
    signIn: (id: string | null) => {
      store.getState().setFavoritesOwner(id);
      user = id ? { id } : null;
    },
    /** Pass true to render the same mounted list without rerunning unchanged effects. */
    mount: (reuse = false) => {
      if (!reuse) {
        previous = undefined;
      }
      effects = [];
      const hook = exported.useFavorites();
      effects.forEach((effect) => effect());
      return hook as {
        isFavorite: (id: number) => boolean;
        toggleFavorite: (id: number, toast?: boolean) => Promise<boolean>;
      };
    },
  };
}

const saved = (...ids: number[]) => ({
  success: true,
  nextCursor: null,
  data: ids.map((store_id) => ({ store_id })),
});

test("lists mounted together share one request and show the same change", async () => {
  const ui = loadHook();
  ui.mount();
  ui.mount();
  assert.equal(ui.requests.length, 1);
  await ui.requests[0].answer(200, saved(1));
  assert.equal(ui.requests[0].url, "/api/favorites?view=ids");
  assert.equal(ui.requests[0].owner, "A");
  const desktop = ui.mount();
  assert.equal(desktop.isFavorite(1), true);
  const adding = desktop.toggleFavorite(2);
  assert.equal(ui.mount().isFavorite(2), true);
  await ui.requests[1].answer(200);
  assert.equal(await adding, true);
  assert.equal(ui.mount().isFavorite(2), true);
  assert.equal(ui.requests.length, 2);
});

test("a second click while saving is ignored and a failure restores the previous state", async () => {
  const ui = loadHook();
  ui.mount();
  await ui.requests[0].answer(200, saved(1));
  const removing = ui.mount().toggleFavorite(1);
  assert.equal(ui.mount().isFavorite(1), false);
  assert.equal(await ui.mount().toggleFavorite(1), false);
  assert.deepEqual(
    ui.requests.map((request) => request.method),
    ["GET", "DELETE"],
  );
  await ui.requests[1].answer(500, { error: "삭제 실패" });
  assert.equal(await removing, false);
  assert.equal(ui.mount().isFavorite(1), true);
  assert.deepEqual(
    ui.toasts.map((toast) => toast.title),
    ["오류"],
  );
});

test("a store that is already saved counts as saved, not as an error", async () => {
  const ui = loadHook();
  ui.mount();
  await ui.requests[0].answer(200, saved());
  const adding = ui.mount().toggleFavorite(3);
  await ui.requests[1].answer(409, { error: "duplicate" });
  assert.equal(await adding, true);
  assert.equal(ui.mount().isFavorite(3), true);
});

test("a slow list response does not undo a change made meanwhile", async () => {
  const ui = loadHook();
  const adding = ui.mount().toggleFavorite(4);
  await ui.requests[1].answer(200);
  await adding;
  await ui.requests[0].answer(200, saved(1));
  assert.equal(ui.mount().isFavorite(4), true);
  assert.equal(ui.mount().isFavorite(1), true);
});

test("another account never sees the previous account's favorites, even from a late response", async () => {
  const ui = loadHook();
  ui.mount();
  ui.signIn("B");
  assert.equal(ui.mount().isFavorite(1), false);
  await ui.requests[1].answer(200, saved(2));
  await ui.requests[0].answer(200, saved(1));
  assert.equal(ui.mount().isFavorite(1), false);
  assert.equal(ui.mount().isFavorite(2), true);
  ui.signIn(null);
  assert.equal(ui.mount().isFavorite(2), false);
});

test("a change on the favorites page makes the next list read the server again", async () => {
  const ui = loadHook();
  ui.mount();
  await ui.requests[0].answer(200, saved(1));
  ui.mount();
  assert.equal(ui.requests.length, 1);
  ui.invalidate();
  ui.mount();
  await ui.requests[1].answer(200, saved());
  assert.equal(ui.mount().isFavorite(1), false);
});

test("ID pages are shared and published together without losing a concurrent save", async () => {
  const ui = loadHook();
  ui.mount();
  await ui.requests[0].answer(200, { ...saved(1), nextCursor: 50 });
  assert.equal(ui.requests[1].url, "/api/favorites?view=ids&before=50");
  assert.equal(ui.mount().isFavorite(1), false);
  const saving = ui.mount().toggleFavorite(3);
  await ui.requests[2].answer(200);
  assert.equal(await saving, true);
  await ui.requests[1].answer(200, saved(2));
  for (const id of [1, 2, 3]) {
    assert.equal(ui.mount().isFavorite(id), true);
  }
  assert.equal(ui.requests.length, 3);
});

test("logout cancels reads and ignores late writes even after signing back into A", async () => {
  const ui = loadHook();
  const saving = ui.mount().toggleFavorite(8);
  ui.signIn(null);
  ui.mount();
  assert.equal(ui.requests[0].signal?.aborted, true);
  ui.signIn("A");
  ui.mount();
  await ui.requests[2].answer(200, saved(4));
  await ui.requests[0].answer(200, saved(7));
  await ui.requests[1].answer(200);
  assert.equal(await saving, false);
  assert.equal(ui.mount().isFavorite(7), false);
  assert.equal(ui.mount().isFavorite(8), false);
  assert.equal(ui.mount().isFavorite(4), true);
  assert.deepEqual(ui.toasts, []);
});

test("failed second ID page is retryable and cannot publish a partial set", async () => {
  const ui = loadHook();
  ui.mount();
  await ui.requests[0].answer(200, { ...saved(1), nextCursor: 4 });
  await ui.requests[1].answer(200, { ...saved(2), nextCursor: 4 });
  assert.equal(ui.mount().isFavorite(1), false);
  assert.equal(ui.requests.length, 3);
  await ui.requests[2].answer(200, saved(2));
  assert.equal(ui.mount().isFavorite(2), true);
});

test("failed saves roll back and confirmed removals only send the owner's delete", async () => {
  const ui = loadHook();
  ui.mount();
  await ui.requests[0].answer(200, saved(1));
  const adding = ui.mount().toggleFavorite(2);
  assert.equal(ui.mount().isFavorite(2), true);
  await ui.requests[1].answer(500, { error: "추가 실패" });
  assert.equal(await adding, false);
  assert.equal(ui.mount().isFavorite(2), false);
  const removing = ui.mount().toggleFavorite(1);
  assert.equal(ui.requests[2].method, "DELETE");
  assert.equal(ui.requests[2].url, "/api/favorites?store_id=1");
  assert.equal(ui.requests[2].owner, "A");
  await ui.requests[2].answer(200, { success: true });
  assert.equal(await removing, true);
  assert.equal(ui.mount().isFavorite(1), false);
  assert.equal(ui.requests.length, 3);
});

const cards = (...ids: number[]) => ({
  success: true,
  nextCursor: null,
  data: ids.map((id) => ({
    id,
    name: "Store " + id,
    categories: [],
    rating: {},
  })),
});

for (const saving of [true, false]) {
  test(`a confirmed heart ${saving ? "save" : "removal"} invalidates an older card request on re-entry`, async () => {
    const ui = loadHook();
    ui.mount();
    await ui.requests[0].answer(200, saving ? saved(9) : saved(10, 9));
    const first = ui.store.getState().fetchFavorites("A");
    const change = ui.mount(true).toggleFavorite(10);
    assert.equal(ui.requests[2].method, saving ? "POST" : "DELETE");
    await ui.requests[2].answer(200, { success: true });
    assert.equal(await change, true);
    const back = ui.store.getState().fetchFavorites("A");
    assert.equal(ui.requests[1].signal?.aborted, true);
    assert.equal(ui.requests.length, 4);
    assert.equal(ui.requests[3].url, "/api/favorites?view=cards");
    await ui.requests[3].answer(200, saving ? cards(10, 9) : cards(9));
    await back;
    await ui.requests[1].answer(200, saving ? cards(9) : cards(10, 9));
    await first;
    assert.deepEqual(
      Array.from(ui.store.getState().favorites, (s) => s.id),
      saving ? [10, 9] : [9],
    );
    assert.equal(ui.mount(true).isFavorite(10), saving);
    assert.equal(ui.store.getState().favoritesLoading, false);
  });
}

test("a failed toggle leaves the existing card read intact", async () => {
  const ui = loadHook();
  ui.mount();
  await ui.requests[0].answer(200, saved(10));
  const pending = ui.store.getState().fetchFavorites("A");
  const change = ui.mount(true).toggleFavorite(10);
  await ui.requests[2].answer(500);
  assert.equal(await change, false);
  assert.equal(ui.requests[1].signal?.aborted, false);
  await ui.requests[1].answer(200, cards(10));
  await pending;
  assert.equal(ui.requests.length, 3);
  assert.equal(ui.store.getState().favorites[0].id, 10);
  assert.equal(ui.mount(true).isFavorite(10), true);
});

test("a mounted list reloads hearts once when A is restored between renders", async () => {
  const ui = loadHook();
  ui.mount();
  await ui.requests[0].answer(200, saved(10, 9));
  assert.equal(ui.mount(true).isFavorite(10), true);
  ui.signIn(null);
  ui.signIn("A");
  assert.equal(ui.mount(true).isFavorite(10), false);
  ui.mount(true);
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.requests[1].url, "/api/favorites?view=ids");
  await ui.requests[1].answer(200, saved(10, 8));
  assert.equal(ui.mount(true).isFavorite(10), true);
  assert.equal(ui.mount(true).isFavorite(9), false);
  assert.equal(ui.mount(true).isFavorite(8), true);
  assert.equal(ui.requests.length, 2);
});
