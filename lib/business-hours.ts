import { z } from "zod";

// Weekly opening hours stored in stores.business_hours.
// days[0..6] are Monday..Sunday. A period or break whose end is not after its
// start closes on the next day (17:00-01:00). "24:00" is valid only as an end.
export const WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

const startTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const endTime = z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/);
const timeRange = z.object({ start: startTime, end: endTime }).strict();
const period = timeRange
  .extend({ label: z.string().trim().min(1).optional() })
  .strict();

const openDay = z
  .object({
    status: z.literal("open"),
    periods: z.array(period).min(1),
    breaks: z.array(timeRange),
    lastOrder: endTime.nullable(),
  })
  .strict();
const daySchema = z.discriminatedUnion("status", [
  openDay,
  z.object({ status: z.literal("closed") }).strict(),
  z.object({ status: z.literal("unknown") }).strict(),
]);

export type TimeRange = z.infer<typeof timeRange>;
export type OpenDay = z.infer<typeof openDay>;
export type DayHours = z.infer<typeof daySchema>;

type Interval = { start: number; end: number };

function minutes(value: string): number {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

function interval({ start, end }: TimeRange): Interval {
  const from = minutes(start);
  const to = minutes(end);
  return { start: from, end: to <= from ? to + 1440 : to };
}

function within(time: number, { start, end }: Interval): boolean {
  const candidate = time <= start ? time + 1440 : time;
  return candidate > start && candidate <= end;
}

function dayProblems(day: OpenDay): string[] {
  const problems: string[] = [];
  for (const range of [...day.periods, ...day.breaks]) {
    if (range.start === range.end) {
      problems.push(`empty range ${range.start}-${range.end}`);
    }
  }
  const openings = day.periods.map(interval);
  for (const range of day.breaks) {
    const pause = interval(range);
    const inside = openings.some(
      (open) =>
        within(pause.start % 1440, open) &&
        within(pause.end % 1440, open) &&
        pause.end - pause.start < open.end - open.start,
    );
    if (!inside) {
      problems.push(`break ${range.start}-${range.end} is outside the opening`);
    }
  }
  if (day.lastOrder !== null) {
    const order = minutes(day.lastOrder);
    const duringBreak = day.breaks.some((range) => {
      const pause = interval(range);
      const candidate = order < pause.start ? order + 1440 : order;
      return candidate >= pause.start && candidate <= pause.end;
    });
    if (duringBreak || !openings.some((open) => within(order, open))) {
      problems.push(`last order ${day.lastOrder} is outside the opening`);
    }
  }
  return problems;
}

export const businessHoursSchema = z
  .object({
    days: z.array(daySchema).length(7),
    note: z.string().trim().min(1).nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    value.days.forEach((day, index) => {
      if (day.status === "open") {
        for (const message of dayProblems(day)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["days", index],
            message,
          });
        }
      }
    });
    if (
      value.note === null &&
      value.days.every((day) => day.status === "unknown")
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "hours without any known day need a note",
      });
    }
  });

export type BusinessHours = z.infer<typeof businessHoursSchema>;

export function parseBusinessHours(value: unknown): BusinessHours | null {
  const result = businessHoursSchema.safeParse(value);
  return result.success ? result.data : null;
}

export function formatRange({ start, end }: TimeRange): string {
  return start === "00:00" && end === "24:00"
    ? "24시간 영업"
    : `${start}-${end}`;
}

// Display pieces for one day; a UI may wrap between pieces but never inside one.
export function daySegments(day: DayHours): string[] {
  if (day.status === "closed") {
    return ["휴무"];
  }
  if (day.status === "unknown") {
    return ["정보 없음"];
  }
  const periods = day.periods.map((range) =>
    range.label ? `${range.label} ${formatRange(range)}` : formatRange(range),
  );
  const breaks = day.breaks.map(
    (range) => `(브레이크타임: ${formatRange(range)})`,
  );
  return [
    ...periods.map((period, index) =>
      index < periods.length - 1 ? `${period},` : period,
    ),
    ...breaks,
  ];
}

export function describeDay(day: DayHours): string {
  return daySegments(day).join(" ");
}

export type BusinessHoursEntry = {
  day: Weekday;
  hours: string;
  segments: string[];
  isClosed: boolean;
  lastOrder: string | null;
};

export function businessHoursEntries(
  value: BusinessHours | null | undefined,
): BusinessHoursEntry[] {
  if (!value || value.days.every((day) => day.status === "unknown")) {
    return [];
  }
  return value.days.map((day, index) => ({
    day: WEEKDAYS[index],
    hours: describeDay(day),
    segments: daySegments(day),
    isClosed: day.status === "closed",
    lastOrder: day.status === "open" ? day.lastOrder : null,
  }));
}

export function summarizeBusinessHours(
  value: BusinessHours | null | undefined,
  day: Weekday,
): string {
  const today = businessHoursEntries(value).find((entry) => entry.day === day);
  if (!today) {
    return value?.note ?? "요일별 영업시간 확인 필요";
  }
  const summary = `오늘(${day}) 영업시간: ${today.hours}`;
  return today.lastOrder
    ? `${summary} · 라스트오더: ${today.lastOrder}`
    : summary;
}

// "2026. 12. 13." in Korea time for *_verified_at timestamps.
export function formatVerifiedDate(value: string): string {
  return new Date(value).toLocaleDateString("ko-KR", {
    timeZone: "Asia/Seoul",
  });
}

// Monday-first weekday for a Date in the viewer's time zone.
export function weekdayOf(date: Date): Weekday {
  return WEEKDAYS[(date.getDay() + 6) % 7];
}
