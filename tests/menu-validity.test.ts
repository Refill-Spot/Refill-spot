import assert from "node:assert/strict";
import test from "node:test";
import { currentMenu } from "../lib/menu-validity";
import type { MenuItem } from "../types/menu";

const sourceUrl = "https://example.org/buffet";
const base: MenuItem = {
  name: "성인 런치 뷔페",
  type: "",
  price: "10,000원",
  price_numeric: 10000,
  order: 0,
  is_recommended: false,
};
const dated = (from: string, until?: string): MenuItem => ({
  ...base,
  tariff: { from, until, sourceUrl },
});

test("KST midnight switches to the Christmas rate and then restores the ordinary tariff", () => {
  const normal = dated("2026-12-01");
  const christmas = {
    ...dated("2026-12-24", "2026-12-25"),
    price: "20,000원",
    price_numeric: 20000,
  };
  const child = { ...base, name: "어린이" };
  const items = [christmas, normal, child];
  for (const [instant, expected] of [
    ["2026-12-23T14:59:59.999Z", normal],
    ["2026-12-23T15:00:00Z", christmas],
    ["2026-12-25T14:59:59.999Z", christmas],
    ["2026-12-25T15:00:00Z", normal],
  ] as const) {
    assert.deepEqual(currentMenu(items, new Date(instant)).refillItems, [
      expected,
      child,
    ]);
  }
});
test("no applicable rate returns the operator link, not a stale or future price", () => {
  const limited = dated("2026-11-01", "2026-11-30");
  for (const instant of ["2026-10-30T12:00Z", "2026-12-01T12:00Z"]) {
    assert.deepEqual(currentMenu([limited], new Date(instant)), {
      refillItems: [],
      priceCheckUrl: sourceUrl,
    });
  }
  assert.deepEqual(
    currentMenu([base, limited], new Date("2026-11-15T12:00Z")).refillItems,
    [limited],
  );
  assert.deepEqual(
    currentMenu([base, limited], new Date("2026-12-01T12:00Z")).refillItems,
    [base],
  );
});
