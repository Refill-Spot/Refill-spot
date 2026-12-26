import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";

type Request = {
  url: string;
  method: string;
  answer: (status: number, body?: unknown) => Promise<void>;
};

// Run the production hook; React, sign-in state and HTTP are the only stubs.
function loadHook() {
  const requests: Request[] = [];
  const toasts: Array<{ title: string }> = [];
  let user: { id: string } | null = { id: "A" };
  let effects: Array<() => void> = [];
  const dependencies: Record<string, unknown> = {
    react: {
      useCallback: (callback: unknown) => callback,
      useEffect: (callback: () => void) => effects.push(callback),
    },
    zustand: {
      create: (initialize: () => object) => {
        let state = initialize();
        return Object.assign(() => state, {
          getState: () => state,
          setState: (patch: object) => (state = { ...state, ...patch }),
        });
      },
    },
    "@/components/ui/use-toast": {
      useToast: () => ({
        toast: (value: { title: string }) => toasts.push(value),
      }),
    },
    "@/contexts/AuthContext": { useAuth: () => ({ user }) },
  };
  const exported: Record<string, any> = {};
  const { outputText } = ts.transpileModule(
    readFileSync(resolve("hooks/use-favorites.ts"), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  );
  runInNewContext(outputText, {
    exports: exported,
    require: (id: string) => dependencies[id],
    console: { error() {} },
    fetch: (url: string, options: { method?: string } = {}) =>
      new Promise((done) => {
        requests.push({
          url,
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
  });
  return {
    requests,
    toasts,
    invalidate: exported.invalidateFavorites as () => void,
    signIn: (id: string | null) => (user = id ? { id } : null),
    /** One mounted list: runs its effects and returns the hook result. */
    mount: () => {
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
  data: ids.map((store_id) => ({ store_id })),
});

test("lists mounted together share one request and show the same change", async () => {
  const ui = loadHook();
  ui.mount();
  ui.mount();
  assert.equal(ui.requests.length, 1);
  await ui.requests[0].answer(200, saved(1));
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
