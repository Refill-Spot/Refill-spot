import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBusinessHours } from "../lib/business-hours";

function entry(value: string, day: string) {
  const result = parseBusinessHours(value).find((item) => item.day === day);
  assert.ok(result, `Expected a parsed ${day} entry`);
  return result;
}

test("weekday entries retain their own distinct last-order times", () => {
  const result = parseBusinessHours(
    "월: 11:00-22:00 (라스트오더: 21:00), 화요일: 12:00-23:00 (라스트오더: 22:15)",
  );
  assert.equal(result.length, 7);
  assert.deepEqual(
    result.map((item) => item.day),
    ["월", "화", "수", "목", "금", "토", "일"],
  );
  assert.deepEqual(result[0], {
    day: "월",
    hours: "11:00-22:00",
    isClosed: false,
    lastOrder: "21:00",
    lastOrderNeedsReview: false,
  });
  assert.equal(result[1].hours, "12:00-23:00");
  assert.equal(result[1].lastOrder, "22:15");
  assert.equal(result[1].lastOrderNeedsReview, false);
  assert.deepEqual(result[2], {
    day: "수",
    hours: "정보 없음",
    isClosed: false,
    lastOrder: null,
    lastOrderNeedsReview: false,
  });
});

test("a day-local order does not leak to another day without an order", () => {
  const value = "월: 11:00-22:00 (라스트오더: 21:00); 화: 12:00-23:00";
  assert.equal(entry(value, "월").lastOrder, "21:00");
  assert.equal(entry(value, "화").lastOrder, null);
});

test("overnight hours validate after-midnight and midnight orders", () => {
  for (const [hours, lastOrder] of [
    ["22:00-02:00", "01:30"],
    ["22:00-02:00", "00:00"],
    ["18:00-00:00", "00:00"],
    ["18:00-24:00", "00:00"],
    ["22:00-02:00", "24:00"],
  ]) {
    const result = entry(`금: ${hours} (라스트오더: ${lastOrder})`, "금");
    assert.equal(result.hours, hours);
    assert.equal(result.lastOrder, lastOrder);
    assert.equal(result.lastOrderNeedsReview, false);
  }
  const outside = entry("금: 22:00-02:00 (라스트오더: 03:00)", "금");
  assert.equal(outside.lastOrder, null);
  assert.equal(outside.lastOrderNeedsReview, true);
});

test("explicit daily hours and a simple weekly closure are unambiguous", () => {
  const result = parseBusinessHours(
    "매일 11:00 ~ 22:00 (라스트오더: 21:00), 매주 월요일 정기휴무",
  );
  assert.deepEqual(result[0], {
    day: "월",
    hours: "휴무",
    isClosed: true,
    lastOrder: null,
    lastOrderNeedsReview: false,
  });
  for (const item of result.slice(1)) {
    assert.equal(item.hours, "11:00 ~ 22:00");
    assert.equal(item.isClosed, false);
    assert.equal(item.lastOrder, "21:00");
  }
});

test("weekly closure overrides explicit hours without filling other missing days", () => {
  const result = parseBusinessHours(
    "월: 11:00-22:00; 일: 11:00-22:00; 매주 일요일 휴무",
  );
  assert.equal(result[0].hours, "11:00-22:00");
  assert.equal(result[1].hours, "정보 없음");
  assert.equal(result[6].hours, "휴무");
  assert.equal(result[6].isClosed, true);
  assert.equal(entry("매주 수요일 휴무", "수").isClosed, true);
  assert.equal(entry("토: 정기휴무", "토").isClosed, true);
});

test("public holidays do not mean Sunday or supply a weekday last order", () => {
  const result = parseBusinessHours(
    "매일: 11:00-22:00; 공휴일: 휴무 (라스트오더: 20:00)",
  );
  assert.equal(result.length, 7);
  for (const item of result) {
    assert.equal(item.hours, "11:00-22:00");
    assert.equal(item.isClosed, false);
    assert.equal(item.lastOrder, null);
  }
  assert.deepEqual(parseBusinessHours("공휴일: 휴무"), []);
  assert.equal(
    entry("일요일: 11:00-22:00, 공휴일: 12:00-18:00", "일").hours,
    "11:00-22:00",
  );
});

test("day hours preserve additional intervals and break-time text", () => {
  const hours = "11:00-15:00, 17:00-22:00 (브레이크타임: 15:00-17:00)";
  const result = entry(`월: ${hours} (라스트오더: 21:00)`, "월");
  assert.equal(result.hours, hours);
  assert.equal(result.lastOrder, "21:00");
  assert.equal(result.lastOrderNeedsReview, false);

  const bareBreak = "11:00-22:00 브레이크타임 15:00-17:00";
  assert.equal(entry(`화: ${bareBreak}`, "화").hours, bareBreak);
});

test("last orders in an interval gap, break, or resumed opening need review", () => {
  for (const hours of [
    "11:00-15:00, 17:00-22:00",
    "11:00-22:00 (브레이크타임 15:00-17:00)",
  ]) {
    for (const time of ["16:00", "17:00"]) {
      const result = entry(`월: ${hours} (라스트오더: ${time})`, "월");
      assert.equal(result.hours, hours);
      assert.equal(result.lastOrder, null);
      assert.equal(result.lastOrderNeedsReview, true);
    }
  }
});

test("an order equal to opening or outside hours is suppressed and flagged", () => {
  for (const time of ["11:00", "10:59", "22:01", "00:00", "25:00", "21:60"]) {
    const result = entry(`월: 11:00-22:00 (라스트오더: ${time})`, "월");
    assert.equal(result.hours, "11:00-22:00");
    assert.equal(result.lastOrder, null);
    assert.equal(result.lastOrderNeedsReview, true);
  }
  assert.equal(
    entry("월: 11:00-22:00 (라스트오더: 22:00)", "월").lastOrder,
    "22:00",
  );
});

test("24-hour and zero-hour inputs do not depend on truthy numeric times", () => {
  assert.equal(entry("매일 00:00-24:00", "월").hours, "24시간 영업");
  assert.equal(entry("매일: 24시간 영업", "일").hours, "24시간 영업");
  assert.equal(
    entry("월: 00:00-06:00 (라스트오더: 05:30)", "월").lastOrder,
    "05:30",
  );
  assert.equal(
    entry("월: 00:00-24:00 (라스트오더: 24:00)", "월").lastOrder,
    "24:00",
  );
  const equalOpening = entry("월: 00:00-24:00 (라스트오더: 00:00)", "월");
  assert.equal(equalOpening.lastOrder, null);
  assert.equal(equalOpening.lastOrderNeedsReview, true);
});

test("an appended global order from the stored full-week format is not attributed", () => {
  const hours = ["월", "화", "수", "목", "금", "토", "일"]
    .map((day) => `${day}: 11:00-21:30`)
    .join(", ");
  const result = parseBusinessHours(`${hours} (라스트오더: 20:30)`);
  assert.equal(result.length, 7);
  assert.ok(result.every((item) => item.lastOrder === null));
  assert.ok(result.every((item) => item.hours === "11:00-21:30"));
  assert.equal(result[6].lastOrderNeedsReview, true);

  const prefixed = parseBusinessHours(`라스트오더: 20:30; ${hours}`);
  assert.ok(prefixed.every((item) => item.lastOrder === null));
  const standalone = parseBusinessHours(`${hours}; 라스트오더: 20:30`);
  assert.ok(standalone.every((item) => item.lastOrder === null));
  const detached = entry("월: 11:00-22:00; 라스트오더: 21:00", "월");
  assert.equal(detached.lastOrder, null);
  assert.equal(detached.lastOrderNeedsReview, true);
  const partial = parseBusinessHours(
    "월: 11:00-22:00 (라스트오더: 21:00), 화: 11:00-22:00, 수: 11:00-22:00 (라스트오더: 20:30)",
  );
  assert.equal(partial[0].lastOrder, "21:00");
  assert.equal(partial[2].lastOrder, null);
  assert.equal(partial[2].lastOrderNeedsReview, true);
});

test("malformed or conflicting last-order annotations never invent a time", () => {
  for (const annotation of [
    "(라스트오더:)",
    "라스트오더",
    "(라스트오더: 미정)",
    "(라스트오더: 21:00 / 21:30)",
    "(라스트오더: 20:30) (라스트오더: 21:00)",
  ]) {
    const result = entry(`월: 11:00-22:00 ${annotation}`, "월");
    assert.equal(result.hours, "11:00-22:00");
    assert.equal(result.lastOrder, null);
    assert.equal(result.lastOrderNeedsReview, true);
  }
  assert.equal(
    entry("월: 11:00-22:00 라스트오더 21:00", "월").lastOrder,
    "21:00",
  );
  const unknownBreak = entry(
    "월: 11:00-22:00 (브레이크타임 변동) (라스트오더: 21:00)",
    "월",
  );
  assert.equal(unknownBreak.hours, "11:00-22:00 (브레이크타임 변동)");
  assert.equal(unknownBreak.lastOrder, null);
  assert.equal(unknownBreak.lastOrderNeedsReview, true);
});

test("missing, unknown, malformed, and dated schedules have no parsed week", () => {
  for (const value of [
    null,
    undefined,
    "",
    "   ",
    "영업시간 확인 필요",
    "11:00-22:00",
    "월: 시간 미정",
    "월 11:00-22:00",
    "매일 25:00-26:00",
    "월: 24:00-01:00",
    "월: 00:00-24:01",
    "월: 11:00-11:00",
    "월: 00:00-00:00",
    "2026-11-15 일요일: 11:00-22:00",
    "11월 15일 일요일: 11:00-22:00",
    "오늘 일요일: 11:00-22:00",
    "격주 월요일: 휴무",
  ]) {
    assert.deepEqual(parseBusinessHours(value), [], String(value));
  }
});

test("conflicting duplicate days are unknown rather than arbitrarily selected", () => {
  const result = parseBusinessHours(
    "월: 11:00-22:00; 월: 12:00-23:00; 화: 11:00-22:00",
  );
  assert.equal(result[0].hours, "정보 없음");
  assert.equal(result[1].hours, "11:00-22:00");
  assert.deepEqual(parseBusinessHours("월: 11:00-22:00; 월: 12:00-23:00"), []);
});
