import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

type Item = {
  price_numeric: number;
  tariff?: { from: string; until?: string };
};
const load = createRequire(import.meta.url);
const { comparePrices, pagePrices, priceUrls } = load(
  "../scripts/check-official-prices.cjs",
) as {
  comparePrices: (
    items: Item[],
    prices: number[],
    reviewed: number[] | undefined,
    now: number,
  ) => {
    status: string;
    missing: number[];
    added: number[];
    tariffEnding: boolean;
  };
  pagePrices: (text: string) => number[];
  priceUrls: (items: unknown[], registered: string, now: number) => string[];
};
const { officialRegistrationPages } = load(
  "../lib/official-registration-source.cjs",
) as { officialRegistrationPages: () => [string, string][] };
const NOW = Date.parse("2026-12-26T09:00:00+09:00");

test("page prices ignore phone numbers, dates and out-of-range amounts", () => {
  assert.deepEqual(
    pagePrices(
      "성인 28,900원 어린이 18,900 성인 28,900 02-388-3690 2026.12.26 4,900 1,200,000",
    ),
    [18900, 28900],
  );
});

test("a stored price that left the page or a new page price needs review", () => {
  const items = [{ price_numeric: 27000 }, { price_numeric: 34000 }];
  assert.equal(
    comparePrices(items, [27000, 34000], undefined, NOW).status,
    "ok",
  );
  // Unrelated prices that were already there at the last review stay quiet.
  assert.equal(
    comparePrices(items, [5000, 27000, 34000], [5000, 27000, 34000], NOW)
      .status,
    "ok",
  );
  const raised = comparePrices(items, [29000, 34000], [27000, 34000], NOW);
  assert.equal(raised.status, "review");
  assert.deepEqual(raised.missing, [27000]);
  assert.deepEqual(raised.added, [29000]);
  // An unread page is not evidence that every price disappeared.
  const unread = comparePrices(items, [], [27000, 34000], NOW);
  assert.equal(unread.status, "unreadable");
  assert.deepEqual(unread.missing, []);
});

test("dated prices ignore finished periods and warn a week before a gap", () => {
  const item = (price_numeric: number, from: string, until?: string) => ({
    price_numeric,
    tariff: { from, until },
  });
  const december = item(89000, "2026-12-01", "2026-12-31");
  const finished = item(70000, "2026-11-01", "2026-11-30");
  const ending = comparePrices([finished, december], [89000], undefined, NOW);
  assert.deepEqual(ending.missing, []);
  assert.equal(ending.tariffEnding, true);
  assert.equal(ending.status, "review");
  const covered = comparePrices(
    [december, item(92000, "2027-01-01")],
    [89000, 92000],
    undefined,
    NOW,
  );
  assert.equal(covered.tariffEnding, false);
  assert.equal(covered.status, "ok");
});

test("unfinished dated prices are checked on the pages they came from", () => {
  const item = (sourceUrl: string, until?: string) => ({
    tariff: { from: "2026-11-01", until, sourceUrl },
  });
  assert.deepEqual(
    priceUrls(
      [
        item("https://a.example/old", "2026-12-25"),
        item("https://a.example/festive", "2026-12-31"),
        item("https://a.example/base"),
        item("https://a.example/base"),
      ],
      "https://a.example/registered",
      NOW,
    ),
    ["https://a.example/festive", "https://a.example/base"],
  );
  assert.deepEqual(priceUrls([{}], "https://a.example/registered", NOW), [
    "https://a.example/registered",
  ]);
});

test("official pages cover operator sites only", () => {
  const pages = officialRegistrationPages();
  assert.ok(pages.some(([name]) => name === "쿠우쿠우 연신내점"));
  assert.ok(pages.every(([, url]) => !url.includes("naver.com")));
});
