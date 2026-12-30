import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type { useTranslation } from "../hooks/use-translation";
import en from "../public/locales/en.json";
import ko from "../public/locales/ko.json";

const source = ts.transpileModule(
  readFileSync("hooks/use-translation.ts", "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;

const korean = "/locales/ko.json";
const english = "/locales/en.json";

// One module per document. Each consumer has independent state and effects.
function documentWith(
  language: string,
  respond = async (url: string) => Response.json(url === english ? en : ko),
) {
  const requests: string[] = [];
  const exports = {} as { useTranslation: typeof useTranslation };
  let hooks: ReturnType<typeof consumer>;
  runInNewContext(source, {
    exports,
    navigator: { language },
    require: (id: string) => {
      assert.equal(id, "react");
      return {
        useState: (value: unknown) => hooks.useState(value),
        useEffect: (effect: Effect, deps: unknown[]) =>
          hooks.useEffect(effect, deps),
      };
    },
    fetch: (url: string) => {
      requests.push(url);
      return respond(url);
    },
  });

  type Effect = () => (() => void) | void;
  function consumer() {
    const state: unknown[] = [];
    const effects: { deps: unknown[]; cleanup?: (() => void) | void }[] = [];
    let index = 0;
    let effectIndex = 0;
    const pending: (() => void)[] = [];
    return {
      useState(value: unknown) {
        const i = index++;
        if (!(i in state)) state[i] = value;
        return [state[i], (next: unknown) => (state[i] = next)];
      },
      useEffect(effect: Effect, deps: unknown[]) {
        const i = effectIndex++;
        const old = effects[i];
        if (old && deps.every((dep, j) => Object.is(dep, old.deps[j]))) return;
        pending.push(() => {
          old?.cleanup?.();
          effects[i] = { deps, cleanup: effect() };
        });
      },
      render() {
        hooks = this;
        index = effectIndex = 0;
        const result = exports.useTranslation();
        for (const run of pending.splice(0)) run();
        return result;
      },
      unmount() {
        for (const effect of effects) effect.cleanup?.();
      },
    };
  }
  return { consumer, requests };
}

test("shares in-flight and completed loads without fetching Korean on English startup", async () => {
  const { consumer, requests } = documentWith("en-US");
  const first = consumer();
  const second = consumer();
  assert.equal(first.render().locale, "ko");
  assert.equal(second.render().isLoading, true);
  first.unmount();
  await setImmediate();
  assert.equal(second.render().locale, "en");
  assert.equal(second.render().t("close"), en.close);
  assert.equal(second.render().isLoading, false);
  const third = consumer();
  third.render();
  await setImmediate();
  assert.equal(third.render().t("close"), en.close);
  assert.deepEqual(requests, [english]);
});

test("falls back to Korean once and retries English without losing interpolation", async () => {
  let failed = false;
  const { consumer, requests } = documentWith("en-GB", async (url) => {
    if (url === korean) return Response.json(ko);
    if (failed) return Response.json({ greeting: "Hello {name}" });
    failed = true;
    return new Response(null, { status: 503 });
  });
  const user = consumer();
  user.render();
  consumer().render();
  await setImmediate();
  assert.equal(user.render().t("close"), ko.close);
  user.render().changeLocale("en");
  user.render();
  await setImmediate();
  assert.equal(user.render().t("greeting", { name: "Ada" }), "Hello Ada");
  assert.deepEqual(requests, [english, korean, english]);
});

test("recovers from offline and invalid JSON without persisting the empty fallback", async () => {
  let attempt = 0;
  const { consumer, requests } = documentWith("fr-FR", async () => {
    if (++attempt === 1) throw new TypeError("offline");
    if (attempt === 2) return new Response("invalid");
    return Response.json(ko);
  });
  const user = consumer();
  for (let i = 0; i < 2; i++) {
    user.render();
    await setImmediate();
    assert.equal(user.render().isLoading, false);
    assert.equal(user.render().t("close"), "close");
    user.render().changeLocale("ko");
  }
  user.render();
  await setImmediate();
  assert.equal(user.render().t("close"), ko.close);
  assert.deepEqual(requests, [korean, korean, korean]);
});

test("a late language response cannot replace a newer selection", async () => {
  const slow = Promise.withResolvers<Response>();
  const { consumer, requests } = documentWith("ko-KR", async (url) =>
    url === english ? Response.json(en) : slow.promise,
  );
  const user = consumer();
  user.render().changeLocale("en");
  user.render();
  await setImmediate();
  assert.equal(user.render().t("close"), en.close);
  slow.resolve(Response.json(ko));
  await setImmediate();
  assert.equal(user.render().t("close"), en.close);
  user.render().changeLocale("ko");
  user.render();
  await setImmediate();
  assert.equal(user.render().t("close"), ko.close);
  assert.deepEqual(requests, [korean, english]);
});
