import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { shouldBeUnoptimized } from "../lib/image-utils";

const fileName = "components/store-list.tsx";
const compiled = ts.transpileModule(readFileSync(fileName, "utf8"), {
  fileName,
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX,
  },
});
const src = "https://example.org/store.jpg?version=2";

function mountPhoto(supported = true) {
  const slot = {};
  let observing = false;
  let visible = false;
  let failed = new Set<string>();
  let setup: () => (() => void) | undefined;
  let notify: (entries: { isIntersecting: boolean }[]) => void;
  class Observer {
    constructor(callback: typeof notify) {
      notify = callback;
    }
    observe(target: object) {
      assert.equal(target, slot);
      observing = true;
    }
    disconnect() {
      observing = false;
    }
  }

  const jsx = (
    type: unknown,
    props: Record<string, unknown>,
    key?: string,
  ) => ({
    type,
    props,
    key,
  });
  const callbacks: { fn: unknown; deps: unknown[] }[] = [];
  let hookIndex = 0;
  const modules: Record<string, unknown> = {
    react: {
      memo: (component: unknown) => component,
      useRef: () => ({ current: slot }),
      useCallback(fn: unknown, deps: unknown[]) {
        const index = hookIndex++;
        const prev = callbacks[index];
        if (
          !prev ||
          deps.length !== prev.deps.length ||
          deps.some((dep, i) => !Object.is(dep, prev.deps[i]))
        ) {
          callbacks[index] = { fn, deps };
        }
        return callbacks[index].fn;
      },
      useEffect: (fn: typeof setup) => {
        setup = fn;
      },
      useState: (initial: unknown) =>
        typeof initial === "boolean"
          ? [
              visible,
              (value: boolean) => {
                visible = value;
              },
            ]
          : [
              failed,
              (updater: (set: Set<string>) => Set<string>) => {
                failed = updater(failed);
              },
            ],
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "next/image": { default: "Image" },
    "lucide-react": {},
    "@/components/ui/button": {},
    "@/contexts/AuthContext": { useAuth: () => ({ user: null }) },
    "@/hooks/use-favorites": {
      useFavorites: () => ({ isFavorite: () => false }),
    },
    "@/hooks/use-pwa-detection": { usePWADetection: () => ({}) },
    "@/lib/image-utils": { shouldBeUnoptimized },
    "@/lib/store-presentation": {
      formatStoreDistance: () => "",
      getRepresentativeMenu: () => null,
    },
  };
  const component: Record<string, any> = {};
  runInNewContext(compiled.outputText, {
    exports: component,
    IntersectionObserver: supported ? Observer : undefined,
    require: (name: string) => modules[name],
  });
  const renderSlot = (url = src) => {
    hookIndex = 0;
    const tree = component.default({
      stores: [{ id: 1, name: "서울", categories: [], imageUrls: [" ", url] }],
    });
    const article = tree.props.children.props.children[0];
    return article.props.children[0];
  };
  const photo = renderSlot().props.children;
  assert.equal(photo.key, src);
  const render = (url = src) => {
    const next = renderSlot(url).props.children;
    return next.type(next.props);
  };
  const placeholder = render();
  const cleanup = setup!();
  return {
    render,
    renderSlot,
    placeholder,
    cleanup,
    observing: () => observing,
    intersect: (isIntersecting: boolean) => notify([{ isIntersecting }]),
  };
}

test("offscreen photos keep their label without a URL until first intersection", () => {
  const photo = mountPhoto();
  assert.equal(photo.observing(), true);
  assert.equal(photo.placeholder.props.role, "img");
  assert.equal(photo.placeholder.props["aria-label"], "서울 대표 사진");
  photo.intersect(false);
  assert.equal(photo.render().props.src, undefined);
  photo.intersect(true);
  assert.equal(photo.observing(), false);
  const image = photo.render();
  assert.equal(image.type, "Image");
  assert.equal(image.props.src, src);
  assert.equal(image.props.alt, "서울 대표 사진");
  assert.equal(image.props.unoptimized, true);
  assert.equal(image.props.sizes, "80px");
  image.props.onError();
  assert.equal(photo.renderSlot(), false);
});

test("rerenders keep the same image error handler and failures stay URL-specific", () => {
  const photo = mountPhoto();
  photo.intersect(true);
  const first = photo.render();
  assert.equal(photo.render().props.onError, first.props.onError);
  const other = src + "&next=1";
  const next = photo.render(other);
  assert.notEqual(next.props.onError, first.props.onError);
  next.props.onError();
  assert.equal(photo.renderSlot(other), false);
  assert.equal(photo.render().props.src, src);
});

test("unmounting a hidden result stops observing it", () => {
  const photo = mountPhoto();
  photo.cleanup?.();
  assert.equal(photo.observing(), false);
});

test("without IntersectionObserver the original lazy image still loads", () => {
  const image = mountPhoto(false).render();
  assert.equal(image.props.src, src);
  assert.equal(image.props.loading, "lazy");
});
