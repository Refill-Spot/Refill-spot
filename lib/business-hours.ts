export type BusinessHoursEntry = {
  day: string;
  hours: string;
  isClosed: boolean;
  lastOrder: string | null;
  lastOrderNeedsReview: boolean;
};

type Interval = { start: number; end: number };

const DAYS = ["월", "화", "수", "목", "금", "토", "일"];
const RANGE = String.raw`\d{1,2}:\d{2}\s*[-~–]\s*\d{1,2}:\d{2}`;

function minutes(value: string, allowMidnightEnd = true): number | null {
  const match = value.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    return null;
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (
    minute > 59 ||
    hour > 24 ||
    (hour === 24 && (!allowMidnightEnd || minute !== 0))
  ) {
    return null;
  }
  return hour * 60 + minute;
}

function interval(value: string): Interval | null {
  const [opening, closing] = value.split(/\s*[-~–]\s*/);
  const start = minutes(opening, false);
  const end = minutes(closing);
  if (start === null || end === null || start === end) {
    return null;
  }
  return { start, end: end <= start ? end + 1440 : end };
}

function lastOrderIsWithinHours(
  time: number,
  openings: Interval[],
  breaks: Interval[],
): boolean {
  const duringBreak = breaks.some(({ start, end }) => {
    let candidate = time % 1440;
    if (candidate < start) {
      candidate += 1440;
    }
    // The end of a break is another opening, not a valid last-order time.
    return candidate >= start && candidate <= end;
  });
  return (
    !duringBreak &&
    openings.some(({ start, end }) => {
      let candidate = time;
      if (candidate < start && end >= 1440) {
        candidate += 1440;
      }
      return candidate > start && candidate <= end;
    })
  );
}

function parseSegment(
  text: string,
  ambiguousLastOrder: boolean,
): Omit<BusinessHoursEntry, "day"> | null {
  const lastOrders: string[] = [];
  const hours = text
    .replace(
      /\(\s*라스트\s*오더\s*:?\s*([^)]*)\)|라스트\s*오더\s*:?\s*([^\s,;()]*)/g,
      (_, parenthesized: string | undefined, bare: string | undefined) => {
        lastOrders.push((parenthesized ?? bare ?? "").trim());
        return "";
      },
    )
    .replace(/^[\s,;]+|[\s,;]+$/g, "");

  if (/^(?:정기\s*)?휴무$/.test(hours)) {
    return {
      hours,
      isClosed: true,
      lastOrder: null,
      lastOrderNeedsReview: lastOrders.length > 0,
    };
  }

  const breaks: Interval[] = [];
  let invalidRange = false;
  const openingText = hours.replace(
    new RegExp(
      String.raw`(?:브레이크\s*타임|브레이크|휴게\s*시간|휴식\s*시간|break\s*time)\s*:?\s*(${RANGE})`,
      "gi",
    ),
    (_, range: string) => {
      const parsed = interval(range);
      if (parsed) {
        breaks.push(parsed);
      } else {
        invalidRange = true;
      }
      return "";
    },
  );
  const isAllDay = /^24시간(?:\s*영업)?$/.test(openingText.trim());
  if (!isAllDay && !new RegExp(`^${RANGE}`).test(openingText)) {
    return null;
  }

  const openings: Interval[] = isAllDay ? [{ start: 0, end: 1440 }] : [];
  for (const match of openingText.matchAll(new RegExp(RANGE, "g"))) {
    const parsed = interval(match[0]);
    if (parsed) {
      openings.push(parsed);
    } else {
      invalidRange = true;
    }
  }
  if (invalidRange || openings.length === 0) {
    return null;
  }

  const lastOrder = lastOrders.length === 1 ? lastOrders[0] : null;
  const lastOrderMinutes = lastOrder === null ? null : minutes(lastOrder);
  const validLastOrder =
    !ambiguousLastOrder &&
    !/[,;\n]\s*\(?\s*라스트\s*오더|(?:공통|전체)\s*라스트\s*오더/.test(text) &&
    !/브레이크|휴게\s*시간|휴식\s*시간|break\s*time/i.test(openingText) &&
    lastOrderMinutes !== null &&
    lastOrderIsWithinHours(lastOrderMinutes, openings, breaks);
  return {
    hours: /^00:00\s*[-~–]\s*24:00$/.test(hours) ? "24시간 영업" : hours,
    isClosed: false,
    lastOrder: validLastOrder ? lastOrder : null,
    lastOrderNeedsReview: lastOrders.length > 0 && !validLastOrder,
  };
}

export function parseBusinessHours(
  value: string | null | undefined,
): BusinessHoursEntry[] {
  const input = value?.trim();
  if (!input) {
    return [];
  }
  // Calendar-specific observations cannot establish a recurring weekly schedule.
  if (
    /\d[^\S\r\n]*[월일년]|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|(?:^|\s)\d{1,2}[./]\d{1,2}(?:[.\s(]|$)|오늘|내일|이번|임시|격주|첫째|둘째|셋째|넷째|다섯째/.test(
      input,
    )
  ) {
    return [];
  }

  // Holiday/group labels terminate a day segment but never imply a weekday.
  const markers = Array.from(
    input.matchAll(
      /(^|[\s,;])(?:(매일)\s*:?\s*|(?:매주\s*)?([월화수목금토일])(?:요일)?\s*:\s*|매주\s*([월화수목금토일])(?:요일)?\s*(?:정기\s*)?휴무|(공휴일|주말|평일|설날|추석)\s*:?\s*)/g,
    ),
  );
  const segments = markers.map((marker, index) => ({
    day: marker[3],
    daily: Boolean(marker[2]),
    closedDay: marker[4],
    text: input
      .slice(
        marker.index! + marker[0].length,
        markers[index + 1]?.index ?? input.length,
      )
      .replace(/^[\s,;]+|[\s,;]+$/g, ""),
  }));
  const schedules = segments.filter((segment) => segment.day || segment.daily);
  const lastOrderSegments = schedules.filter((segment) =>
    /라스트\s*오더/.test(segment.text),
  );
  const weekly = new Map<string, Omit<BusinessHoursEntry, "day"> | null>();
  const closedDays = new Set<string>();
  let daily: Omit<BusinessHoursEntry, "day"> | null = null;
  let dailyCount = 0;

  for (const segment of segments) {
    if (segment.closedDay && !segment.text) {
      closedDays.add(segment.closedDay);
    } else if (segment.day || segment.daily) {
      // The stored format also appends one global annotation after the last day.
      // If only some days have orders, the trailing annotation is ambiguous.
      const ambiguousLastOrder =
        Boolean(segment.day) &&
        schedules.length > 1 &&
        lastOrderSegments.length < schedules.length &&
        schedules[schedules.length - 1] === segment &&
        /라스트\s*오더/.test(segment.text);
      const parsed = parseSegment(segment.text, ambiguousLastOrder);
      if (segment.daily) {
        dailyCount += 1;
        daily = dailyCount === 1 ? parsed : null;
      } else {
        weekly.set(segment.day, weekly.has(segment.day) ? null : parsed);
      }
    }
  }

  const result = DAYS.map((day): BusinessHoursEntry => {
    if (closedDays.has(day)) {
      return {
        day,
        hours: "휴무",
        isClosed: true,
        lastOrder: null,
        lastOrderNeedsReview: false,
      };
    }
    const parsed = weekly.has(day) ? weekly.get(day) : daily;
    return {
      day,
      ...(parsed ?? {
        hours: "정보 없음",
        isClosed: false,
        lastOrder: null,
        lastOrderNeedsReview: false,
      }),
    };
  });
  return result.some((entry) => entry.hours !== "정보 없음") ? result : [];
}

export function summarizeBusinessHours(value: string, day: string): string {
  const week = parseBusinessHours(value);
  const today = week.find((entry) => entry.day === day);
  const summary = today
    ? `오늘(${day}) 영업시간: ${today.hours}`
    : "요일별 영업시간 확인 필요";
  if (today?.lastOrder) {
    return `${summary} · 라스트오더: ${today.lastOrder}`;
  }
  if (
    week.some((entry) => entry.lastOrderNeedsReview) ||
    (/라스트\s*오더/.test(value) && !week.some((entry) => entry.lastOrder))
  ) {
    return `${summary} · 라스트오더 확인 필요`;
  }
  return summary;
}
