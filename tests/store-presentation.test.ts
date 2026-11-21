import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatStoreDistance,
  getRepresentativeMenu,
} from "../lib/store-presentation";
import type { MenuItem } from "../types/menu";

const menu = (name: string, price: string, recommended = false): MenuItem => ({
  name,
  price,
  type: "성인 저녁",
  order: 0,
  price_numeric: 0,
  is_recommended: recommended,
});

test("representative menu requires an explicit refill or buffet offering in its name or type", () => {
  for (const item of [
    menu("성인 무한리필", "19,900원"),
    menu("무제한 평일 점심", "19900"),
    menu("성인 뷔페", "19,900원 / 1인"),
    menu("무한 리필 성인 저녁", "19,900 원"),
    { ...menu("평일 런치", "19,900원"), type: "성인 무제한" },
    { ...menu("주말 이용권", "19,900원"), type: "성인 뷔페" },
  ]) {
    assert.equal(getRepresentativeMenu({ refillItems: [item] }), item);
  }
});

test("로운샤브 selects its unlimited meal instead of a recommended 반반냄비 addon", () => {
  const addon = {
    ...menu("반반냄비", "1,000원", true),
    price_numeric: 1000,
  };
  const meal = {
    ...menu("무제한 평일 점심", "19,900원"),
    price_numeric: 19900,
  };
  assert.equal(getRepresentativeMenu({ refillItems: [addon, meal] }), meal);
});

test("recommendations only prioritize eligible priced basic offerings", () => {
  const ordinary = menu("무한리필 점심", "12,900원");
  const recommended = menu("무한리필 저녁", "19,900원", true);
  assert.equal(
    getRepresentativeMenu({ refillItems: [ordinary, recommended] }),
    recommended,
  );
});

test("unpriced recommendation cannot hide an available price", () => {
  const unpriced = menu("성인 무한리필", "  ", true);
  const priced = menu("고기 무한리필", "19,900원");
  assert.equal(
    getRepresentativeMenu({ refillItems: [unpriced, priced] }),
    priced,
  );
});

test("child, extra and drink prices are never representative even with explicit refill wording", () => {
  const meal = menu("무제한 평일 점심", "19,900원");
  for (const description of [
    "어린이 무한리필",
    "초등학생 뷔페",
    "유아 무제한",
    "소아 뷔페",
    "미취학 무한리필",
    "키즈 뷔페",
    "청소년 무제한",
    "만 4~7세 뷔페",
    "48개월 무한리필",
    "무제한 고기 추가",
    "뷔페 사이드",
    "무제한 토핑 옵션",
    "무제한 업그레이드",
    "무제한 반반냄비",
    "공깃밥 무한리필",
    "반찬 무한리필",
    "음료 무제한",
    "주류 무제한",
    "생맥주 무제한",
    "하이볼 무한리필",
    "와인 무제한",
    "뷔페 예약금",
    "뷔페 보증금",
    "무제한 주차",
  ]) {
    for (const item of [
      menu(description, "1,000원", true),
      { ...menu("무제한 이용권", "1,000원", true), type: description },
    ]) {
      assert.equal(
        getRepresentativeMenu({ refillItems: [item] }),
        undefined,
        description,
      );
      assert.equal(
        getRepresentativeMenu({ refillItems: [item, meal] }),
        meal,
        description,
      );
    }
  }
});

test("zero and free offers cannot supply a representative price", () => {
  for (const price of [
    "0",
    "0원",
    "0,000원",
    "0.00원",
    "무료",
    "서비스",
    "0원 / 1인",
    "19,900원 (무료 이벤트)",
  ]) {
    const item = {
      ...menu("성인 무한리필", price, true),
      price_numeric: 19900,
    };
    assert.equal(getRepresentativeMenu({ refillItems: [item] }), undefined);
  }
  for (const name of ["무료 뷔페", "무제한 서비스 메뉴", "공짜 무한리필"]) {
    assert.equal(
      getRepresentativeMenu({ refillItems: [menu(name, "19,900원", true)] }),
      undefined,
    );
  }
});

test("ambiguous menus and generic adult types do not imply a basic refill offering", () => {
  for (const name of [
    "성인 평일 점심",
    "고기",
    "추천 메뉴",
    "샤브샤브",
    "샐러드바",
    "기본 이용권",
  ]) {
    const item = menu(name, "19,900원", true);
    assert.equal(getRepresentativeMenu({ refillItems: [item] }), undefined);
  }
  for (const type of [
    "단품",
    "무한리필 아님",
    "뷔페 미포함",
    "무제한 별도",
    "리필 불가",
    "무한리필 미제공",
  ]) {
    const item = { ...menu("무한리필 식사", "19,900원", true), type };
    assert.equal(getRepresentativeMenu({ refillItems: [item] }), undefined);
  }
});

test("missing or ambiguous prices do not fall back to a numeric field or an unpriced menu", () => {
  for (const price of [
    "",
    "  ",
    "가격 문의",
    "변동",
    "-1원",
    "10,000~15,000원",
    "10,000원 ~ 15,000원",
    "10,000원 - 15,000원",
    "10,00원",
    "9".repeat(400),
  ]) {
    const item = {
      ...menu("성인 무한리필", price, true),
      price_numeric: 19900,
    };
    assert.equal(getRepresentativeMenu({ refillItems: [item] }), undefined);
  }
  assert.equal(getRepresentativeMenu({ refillItems: [] }), undefined);
  assert.equal(getRepresentativeMenu({ refillItems: null }), undefined);
});

test("selection preserves original names, conditions, menu order and all detail data", () => {
  const first = menu("무제한 평일 점심 (17시 이전 퇴장)", "19,900원 / 1인");
  first.type = "성인 · 평일만 · 90분";
  first.order = 2;
  const items = [
    menu("반반냄비", "1,000원", true),
    first,
    { ...menu("무한리필 주말", "24,900원"), order: 1 },
  ];
  const original = structuredClone(items);
  items.forEach(Object.freeze);
  Object.freeze(items);

  assert.equal(getRepresentativeMenu({ refillItems: items }), first);
  assert.deepEqual(items, original);
});

test("distance adds units only to numeric values, including zero", () => {
  assert.equal(formatStoreDistance(" 1.25 "), "1.25km");
  assert.equal(formatStoreDistance("0"), "0km");
  assert.equal(formatStoreDistance("1.2km"), "1.2km");
  assert.equal(formatStoreDistance("350m"), "350m");
  assert.equal(formatStoreDistance("  "), null);
  assert.equal(formatStoreDistance(null), null);
  assert.equal(formatStoreDistance(undefined), null);
});
