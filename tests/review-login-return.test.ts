import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as utils from "../lib/utils";

type Surface = "dialog" | "inline";
type Element = { type: unknown; props: Record<string, any> };
type Location = { pathname: string; search: string };

const STORE_ID = 17;
const ORIGIN = "https://refill.example";
const compiled = new Map<string, string>();
const jsx = (type: unknown, props: Record<string, any>): Element => ({
  type,
  props,
});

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

// Execute the real components with isolated providers and the production redirect validator.
// The parent supplies the menus. Opening the login prompt must not issue requests.
function loadUi(surface: Surface, authenticated = false) {
  const states: any[] = [];
  const refs: Array<{ current: any }> = [];
  const callbacks: Array<{ dependencies: unknown[]; value: unknown }> = [];
  const effects: Array<{ dependencies: unknown[] }> = [];
  const pendingEffects: Array<() => void> = [];
  const navigations: string[] = [];
  const props: Record<string, any> = {
    storeId: STORE_ID,
    storeName: "Test store",
    original: null,
    existingReview: null,
    ...(surface === "dialog"
      ? { open: true, refillItems: null, onOpenChange: () => {} }
      : { showWriteForm: true, refreshVersion: 0, reviewCount: 0 }),
  };
  let tree: Element;
  let stateIndex = 0;
  let refIndex = 0;
  let callbackIndex = 0;
  let effectIndex = 0;
  let dirty = false;
  const sameDependencies = (a: unknown[], b?: unknown[]) =>
    !!b &&
    a.length === b.length &&
    a.every((value, index) => Object.is(value, b[index]));
  const react = {
    useState(initial: any) {
      const index = stateIndex++;
      if (!(index in states)) {
        states[index] = typeof initial === "function" ? initial() : initial;
      }
      return [
        states[index],
        (value: any) => {
          const next =
            typeof value === "function" ? value(states[index]) : value;
          dirty ||= !Object.is(next, states[index]);
          states[index] = next;
        },
      ];
    },
    useRef(initial: any) {
      const index = refIndex++;
      refs[index] ??= { current: initial };
      return refs[index];
    },
    useCallback(callback: unknown, dependencies: unknown[]) {
      const index = callbackIndex++;
      if (!sameDependencies(dependencies, callbacks[index]?.dependencies)) {
        callbacks[index] = { dependencies, value: callback };
      }
      return callbacks[index].value;
    },
    useEffect(callback: () => void, dependencies: unknown[]) {
      const index = effectIndex++;
      if (!sameDependencies(dependencies, effects[index]?.dependencies)) {
        effects[index] = { dependencies };
        pendingEffects.push(callback);
      }
    },
  };
  const unexpected = () => {
    throw new Error(
      "Authentication, review mutations and live I/O are forbidden",
    );
  };
  const dependencies: Record<string, unknown> = {
    react,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "next/link": { default: "Link" },
    "next/image": { default: "Image" },
    "next/navigation": {
      useRouter: () => ({ push: (href: string) => navigations.push(href) }),
    },
    "date-fns": { formatDistanceToNow: () => "recently" },
    "date-fns/locale": { enUS: {}, ko: {} },
    "@/contexts/AuthContext": {
      useAuth: () => ({
        user: authenticated ? { id: "review-author" } : null,
        profile: null,
      }),
    },
    "@/hooks/use-translation": {
      useTranslation: () => ({ t: (key: string) => key, locale: "ko" }),
    },
    "@/hooks/use-reviews": {
      useReviewWriter: () => ({
        canWrite: true,
        conflict: false,
        writeSignal: { current: null },
        save: unexpected,
      }),
      useReviews: () => ({
        writeSignal: { current: null },
        reviews: [],
        loading: false,
        loadFailed: false,
        submitting: false,
        myReview: null,
        liking: new Set(),
        actions: {
          toggleLike: unexpected,
          reportReview: unexpected,
          fetchReviews: unexpected,
        },
      }),
    },
    "@/components/ui/use-toast": { toast: unexpected },
    "@/components/review-write-dialog": {
      ReviewConflictNotice: "ReviewConflictNotice",
    },
    "@/lib/image-upload": { uploadReviewImages: unexpected },
    "@/lib/image-utils": { shouldBeUnoptimized: () => false },
    "@/lib/utils": utils,
  };
  const context: Record<string, unknown> = {
    exports: {},
    URL,
    console: { log: () => {}, error: () => {} },
    fetch: unexpected,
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
  };
  const path =
    surface === "dialog"
      ? "components/review-write-dialog.tsx"
      : "components/store-reviews.tsx";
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
  runInNewContext(compiled.get(path)!, context);
  const exported = context.exports as Record<string, any>;
  const Component =
    surface === "dialog" ? exported.ReviewWriteDialog : exported.StoreReviews;
  function render(runEffects = true) {
    let passes = 0;
    do {
      assert.ok(++passes < 20, "Render/effect loop detected");
      dirty = false;
      stateIndex = refIndex = callbackIndex = effectIndex = 0;
      tree = Component(props);
      if (runEffects) {
        pendingEffects.splice(0).forEach((effect) => effect());
      }
    } while (dirty);
    return tree;
  }
  function loginLink() {
    const links = elements(tree).filter(
      (element) =>
        element.type === "Link" &&
        new URL(element.props.href, ORIGIN).pathname === "/login",
    );
    assert.equal(links.length, 1, "Anonymous review has one login entry");
    return links[0];
  }
  return {
    render,
    loginLink,
    navigations,
    setLocation(location: Location) {
      context.window = { location };
    },
    setVisible(visible: boolean) {
      props[surface === "dialog" ? "open" : "showWriteForm"] = visible;
    },
  };
}

function assertDestination(href: string, expected: string) {
  const destination = new URL(href, ORIGIN);
  assert.equal(destination.origin, ORIGIN);
  assert.equal(destination.pathname, "/login");
  assert.deepEqual([...destination.searchParams.keys()], ["returnUrl"]);
  assert.equal(destination.searchParams.get("returnUrl"), expected);
}

function navigate(link: Element) {
  let prevented = 0;
  link.props.onNavigate({ preventDefault: () => prevented++ });
  assert.equal(prevented, 1, "Only the freshly computed destination is used");
}

for (const surface of ["dialog", "inline"] as const) {
  test(`${surface}: SSR login links retain the store fallback with a single asChild anchor`, () => {
    const ui = loadUi(surface);
    const tree = ui.render(false);
    const link = ui.loginLink();
    assertDestination(link.props.href, `/store/${STORE_ID}`);
    const button = elements(tree).find(
      (element) => element.type === "Button" && element.props.children === link,
    );
    assert.ok(
      button?.props.asChild,
      "Button must delegate to the login anchor",
    );
    assert.equal(
      elements(link.props.children).some(
        (element) => element.type === "Button" || element.type === "button",
      ),
      false,
      "Login anchors must not wrap a button",
    );
    navigate(link);
    assertDestination(ui.navigations[0], `/store/${STORE_ID}`);
  });

  test(`${surface}: hydrated href preserves encoded pathname and query without parameter injection`, () => {
    const ui = loadUi(surface);
    ui.render(false);
    const serverHref = ui.loginLink().props.href;
    const location = {
      pathname: "/store/17/%ED%95%9C%EA%B8%80",
      search:
        "?query=%EA%B0%95%EB%82%A8%20%26%20%EC%97%AD&label=100%25&tab=reviews&next=https%3A%2F%2Fattacker.example%2F",
    };
    ui.setLocation(location);
    ui.render(false);
    assert.equal(ui.loginLink().props.href, serverHref);
    assertDestination(ui.loginLink().props.href, `/store/${STORE_ID}`);
    ui.render();
    const expected = location.pathname + location.search;
    assertDestination(ui.loginLink().props.href, expected);
    navigate(ui.loginLink());
    assertDestination(ui.navigations[0], expected);
  });

  test(`${surface}: the login return parameter preserves escaped query delimiters through validation`, () => {
    const ui = loadUi(surface);
    const currentUrl = "/store/17?query=a%26b";
    ui.setLocation({ pathname: "/store/17", search: "?query=a%26b" });
    ui.render();
    const loginUrl = new URL(ui.loginLink().props.href, ORIGIN);
    const returnUrl = utils.getSafeReturnUrl(
      loginUrl.searchParams.get("returnUrl"),
      "/",
    );
    assert.equal(returnUrl, currentUrl);
    assert.deepEqual(
      [...new URL(returnUrl, ORIGIN).searchParams.entries()],
      [["query", "a&b"]],
    );
  });

  test(`${surface}: login activation reads the latest path/query even before another render`, () => {
    const ui = loadUi(surface);
    ui.setLocation({ pathname: "/map", search: "?store=17&tab=reviews" });
    ui.render();
    const link = ui.loginLink();
    ui.setLocation({
      pathname: "/store/17",
      search: "?query=changed%26query&tab=reviews",
    });
    navigate(link);
    assertDestination(
      ui.navigations[0],
      "/store/17?query=changed%26query&tab=reviews",
    );
  });

  test(`${surface}: reopening the review entry refreshes its browser href`, () => {
    const ui = loadUi(surface);
    ui.setLocation({ pathname: "/store/17", search: "?query=before" });
    ui.render();
    ui.setVisible(false);
    ui.render();
    ui.setLocation({ pathname: "/store/17", search: "?query=after" });
    ui.setVisible(true);
    ui.render();
    assertDestination(ui.loginLink().props.href, "/store/17?query=after");
  });

  test(`${surface}: unsafe or unavailable current locations fall back to the same store`, () => {
    for (const pathname of [
      "",
      "https://attacker.example/path",
      "//attacker.example/path",
      "/\\attacker.example/path",
      "/%2fattacker.example/path",
      "%2F%2Fattacker.example/path",
      "/\n/attacker.example/path",
    ]) {
      const ui = loadUi(surface);
      ui.setLocation({ pathname, search: "" });
      ui.render();
      assertDestination(ui.loginLink().props.href, `/store/${STORE_ID}`);
      navigate(ui.loginLink());
      assertDestination(ui.navigations[0], `/store/${STORE_ID}`);
    }
  });

  test(`${surface}: authenticated review forms do not add login navigation`, () => {
    const tree = loadUi(surface, true).render(false);
    assert.equal(
      elements(tree).filter((element) => element.type === "Link").length,
      0,
    );
    assert.equal(
      elements(tree).filter((element) => element.type === "form").length,
      1,
    );
  });
}
