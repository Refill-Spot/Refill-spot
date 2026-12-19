import assert from "node:assert/strict";
import { test } from "node:test";
import {
  businessHoursEntries,
  businessHoursSchema,
  describeDay,
  parseBusinessHours,
  summarizeBusinessHours,
  weekdayOf,
  type DayHours,
} from "../lib/business-hours";

const open = (
  periods: Array<[string, string, string?]>,
  options: { breaks?: Array<[string, string]>; lastOrder?: string | null } = {},
): DayHours => ({
  status: "open",
  periods: periods.map(([start, end, label]) =>
    label ? { start, end, label } : { start, end },
  ),
  breaks: (options.breaks ?? []).map(([start, end]) => ({ start, end })),
  lastOrder: options.lastOrder ?? null,
});
const closed: DayHours = { status: "closed" };
const unknown: DayHours = { status: "unknown" };
const week = (day: DayHours, overrides: Record<number, DayHours> = {}) =>
  Array.from({ length: 7 }, (_, index) => overrides[index] ?? day);
const valid = (days: DayHours[], note: string | null = null) =>
  businessHoursSchema.safeParse({ days, note }).success;

test("a full week with per-day last orders parses Monday first", () => {
  const value = {
    days: week(open([["11:00", "22:00"]], { lastOrder: "21:00" }), {
      1: open([["12:00", "23:00"]], { lastOrder: "22:15" }),
      6: closed,
    }),
    note: null,
  };
  const entries = businessHoursEntries(parseBusinessHours(value));
  assert.deepEqual(
    entries.map((entry) => entry.day),
    ["월", "화", "수", "목", "금", "토", "일"],
  );
  assert.deepEqual(entries[0], {
    day: "월",
    hours: "11:00-22:00",
    segments: ["11:00-22:00"],
    isClosed: false,
    lastOrder: "21:00",
  });
  assert.equal(entries[1].lastOrder, "22:15");
  assert.deepEqual(entries[6], {
    day: "일",
    hours: "휴무",
    segments: ["휴무"],
    isClosed: true,
    lastOrder: null,
  });
});

test("the shape requires exactly seven typed days and an explicit note", () => {
  const day = open([["11:00", "22:00"]]);
  assert.ok(valid(week(day)));
  assert.equal(parseBusinessHours({ days: week(day) }), null);
  assert.equal(
    parseBusinessHours({ days: week(day).slice(0, 6), note: null }),
    null,
  );
  assert.equal(
    parseBusinessHours({ days: [...week(day), day], note: null }),
    null,
  );
  assert.equal(
    parseBusinessHours({
      days: week({ status: "maybe" } as never),
      note: null,
    }),
    null,
  );
  assert.equal(
    parseBusinessHours({ days: week(day), note: null, extra: 1 }),
    null,
  );
  assert.equal(parseBusinessHours("월: 11:00-22:00"), null);
  assert.equal(parseBusinessHours(null), null);
  assert.equal(parseBusinessHours({ days: week(day), note: "  " }), null);
});

test("an open day needs at least one well-formed period", () => {
  assert.equal(valid(week(open([]))), false);
  for (const [start, end] of [
    ["24:00", "02:00"],
    ["9:00", "18:00"],
    ["11:60", "22:00"],
    ["11:00", "24:30"],
    ["11:00", "11:00"],
  ]) {
    assert.equal(valid(week(open([[start, end]]))), false, `${start}-${end}`);
  }
  assert.ok(valid(week(open([["00:00", "24:00"]]))));
});

test("overnight periods accept after-midnight and midnight last orders", () => {
  for (const [start, end, lastOrder] of [
    ["22:00", "02:00", "01:30"],
    ["22:00", "02:00", "00:00"],
    ["18:00", "00:00", "00:00"],
    ["18:00", "24:00", "24:00"],
    ["17:00", "04:00", "03:40"],
  ]) {
    assert.ok(
      valid(week(open([[start, end]], { lastOrder }))),
      `${start}-${end} ${lastOrder}`,
    );
  }
  assert.equal(
    valid(week(open([["22:00", "02:00"]], { lastOrder: "03:00" }))),
    false,
  );
});

test("a last order equal to opening, outside hours, or during a break is rejected", () => {
  for (const day of [
    open([["11:00", "22:00"]], { lastOrder: "11:00" }),
    open([["11:00", "22:00"]], { lastOrder: "22:30" }),
    open([["11:00", "22:00"]], {
      breaks: [["15:00", "17:00"]],
      lastOrder: "16:00",
    }),
    open([["11:00", "22:00"]], {
      breaks: [["15:00", "17:00"]],
      lastOrder: "17:00",
    }),
    open(
      [
        ["11:00", "14:00"],
        ["17:00", "22:00"],
      ],
      { lastOrder: "15:00" },
    ),
  ]) {
    assert.equal(valid(week(day)), false, JSON.stringify(day));
  }
  assert.ok(
    valid(
      week(
        open(
          [
            ["11:00", "14:00"],
            ["17:00", "22:00"],
          ],
          { lastOrder: "21:00" },
        ),
      ),
    ),
  );
});

test("breaks must fall inside an opening", () => {
  assert.ok(
    valid(week(open([["11:30", "22:00"]], { breaks: [["16:00", "17:00"]] }))),
  );
  assert.ok(
    valid(week(open([["17:00", "04:00"]], { breaks: [["23:00", "01:00"]] }))),
  );
  assert.equal(
    valid(week(open([["11:30", "22:00"]], { breaks: [["10:00", "12:00"]] }))),
    false,
  );
  assert.equal(
    valid(week(open([["11:30", "22:00"]], { breaks: [["11:30", "22:00"]] }))),
    false,
  );
});

test("labelled meal periods and breaks render in order", () => {
  assert.equal(
    describeDay(
      open([
        ["06:30", "10:00", "조식"],
        ["11:30", "14:30", "점심"],
        ["17:00", "19:00", "저녁 1부"],
      ]),
    ),
    "조식 06:30-10:00, 점심 11:30-14:30, 저녁 1부 17:00-19:00",
  );
  assert.equal(
    describeDay(open([["10:30", "21:00"]], { breaks: [["15:00", "17:00"]] })),
    "10:30-21:00 (브레이크타임: 15:00-17:00)",
  );
  assert.equal(describeDay(open([["00:00", "24:00"]])), "24시간 영업");
  assert.equal(describeDay(closed), "휴무");
  assert.equal(describeDay(unknown), "정보 없음");
});

test("a week without any known day needs a note and has no day entries", () => {
  assert.equal(valid(week(unknown)), false);
  const noted = parseBusinessHours({
    days: week(unknown),
    note: "임시휴무 중.",
  });
  assert.ok(noted);
  assert.deepEqual(businessHoursEntries(noted), []);
  assert.equal(summarizeBusinessHours(noted, "월"), "임시휴무 중.");
  assert.equal(summarizeBusinessHours(null, "월"), "요일별 영업시간 확인 필요");
});

test("summaries state today's hours and only a confirmed last order", () => {
  const value = parseBusinessHours({
    days: week(open([["11:00", "22:00"]], { lastOrder: "21:00" }), {
      1: open([["11:00", "22:00"]]),
      2: closed,
      3: unknown,
    }),
    note: "매월 둘째 월요일 정기휴무.",
  });
  assert.equal(
    summarizeBusinessHours(value, "월"),
    "오늘(월) 영업시간: 11:00-22:00 · 라스트오더: 21:00",
  );
  assert.equal(
    summarizeBusinessHours(value, "화"),
    "오늘(화) 영업시간: 11:00-22:00",
  );
  assert.equal(summarizeBusinessHours(value, "수"), "오늘(수) 영업시간: 휴무");
  assert.equal(
    summarizeBusinessHours(value, "목"),
    "오늘(목) 영업시간: 정보 없음",
  );
});

test("weekdayOf is Monday first", () => {
  assert.equal(weekdayOf(new Date(2026, 11, 13)), "일");
  assert.equal(weekdayOf(new Date(2026, 11, 14)), "월");
  assert.equal(weekdayOf(new Date(2026, 11, 19)), "토");
});
