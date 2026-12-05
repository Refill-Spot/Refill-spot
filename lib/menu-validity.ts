import type { MenuItem } from "../types/menu";

const seoulDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

// Date bands select a tariff sheet, not a meal session. Adult/child,
// weekday/weekend and lunch/dinner choices within that sheet remain visible.
export function currentMenu(
  items: MenuItem[],
  now = new Date(),
): {
  refillItems: MenuItem[];
  priceCheckUrl?: string;
} {
  const scheduled = items.filter((i) => i.tariff);
  if (!scheduled.length) {
    return { refillItems: items };
  }
  const day = seoulDate.format(now);
  const chosen = new Map<string, MenuItem>();
  const key = (item: MenuItem) => JSON.stringify([item.name, item.type]);
  for (const item of scheduled) {
    const period = item.tariff!;
    if (day < period.from || (period.until && day > period.until)) {
      continue;
    }
    const prior = chosen.get(key(item))?.tariff;
    // A seasonal price overrides an open-ended base for the same offering.
    if (
      !prior ||
      (period.until && !prior.until) ||
      (Boolean(period.until) === Boolean(prior.until) &&
        period.from > prior.from)
    ) {
      chosen.set(key(item), item);
    }
  }
  const refillItems = items.filter((item) =>
    item.tariff ? chosen.get(key(item)) === item : !chosen.has(key(item)),
  );
  return refillItems.length
    ? { refillItems }
    : { refillItems, priceCheckUrl: scheduled[0].tariff!.sourceUrl };
}
