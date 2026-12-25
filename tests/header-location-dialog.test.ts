import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

type Element = { type: unknown; props: Record<string, any> };

function elements(node: unknown): Element[] {
  if (Array.isArray(node)) {
    return node.flatMap(elements);
  }
  if (!node || typeof node !== "object" || !("props" in node)) {
    return [];
  }
  const element = node as Element;
  return [
    element,
    ...(typeof element.type === "function"
      ? elements(element.type(element.props))
      : elements(element.props.children)),
  ];
}

// Run the production header components; everything they import is a named stub.
function loadModule(path: string, overrides: Record<string, unknown>) {
  const exported: Record<string, any> = {};
  const jsx = (type: unknown, props: Element["props"]) => ({ type, props });
  const { outputText } = ts.transpileModule(
    readFileSync(resolve(path), "utf8"),
    {
      fileName: path,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  );
  runInNewContext(outputText, {
    exports: exported,
    require: (id: string) =>
      overrides[id] ??
      (id === "react/jsx-runtime"
        ? { jsx, jsxs: jsx, Fragment: "Fragment" }
        : new Proxy(
            {},
            {
              get: (_target, name) =>
                name === "__esModule" ? true : String(name),
            },
          )),
  });
  return exported;
}

test("desktop and mobile headers open the same single location dialog", () => {
  const states: unknown[] = [];
  let index = 0;
  const react = {
    useState(initial: unknown) {
      const slot = index++;
      if (!(slot in states)) {
        states[slot] = initial;
      }
      return [states[slot], (value: unknown) => (states[slot] = value)];
    },
    useEffect() {},
  };
  const desktop = loadModule("components/header/desktop-header.tsx", { react });
  const mobile = loadModule("components/header/mobile-header.tsx", { react });
  const Header = loadModule("components/header.tsx", {
    react,
    "next/navigation": { useRouter: () => ({}) },
    "@/contexts/AuthContext": {
      useAuth: () => ({ user: null, profile: null, loading: false }),
    },
    "@/hooks/use-geolocation": { useGeolocation: () => ({}) },
    "@/hooks/use-location-search": { useLocationSearch: () => ({}) },
    "./header/desktop-header": desktop,
    "./header/mobile-header": mobile,
  }).default;
  const onCustomLocationSet = () => {};
  const render = () => {
    index = 0;
    return elements(Header({ onCustomLocationSet }));
  };
  const dialog = () => {
    const dialogs = render().filter(
      (element) => element.type === "LocationDialog",
    );
    assert.equal(dialogs.length, 1);
    assert.equal(dialogs[0].props.onCustomLocationSet, onCustomLocationSet);
    return dialogs[0].props;
  };

  assert.equal(dialog().isOpen, false);
  for (const component of [desktop.DesktopHeader, mobile.MobileHeader]) {
    const header = render().find((element) => element.type === component);
    assert.ok(header);
    header.props.onLocationDialogOpen();
    assert.equal(dialog().isOpen, true);
    dialog().onClose();
    assert.equal(dialog().isOpen, false);
  }
});
