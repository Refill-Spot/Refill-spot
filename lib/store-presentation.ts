import type { MenuItem } from "@/types/menu";
import type { Store } from "@/types/store";

const refillOffering = /무한\s*리필|무제한|뷔페/;
const nonBasicOffering =
  /어린이|초등|유아|소아|아동|미취학|키즈|청소년|중학생|고등학생|개월|(?:^|\D)(?:\d|1[0-3])\s*세|추가|사이드|옵션|토핑|업그레이드|반반\s*냄비|공깃?밥|반찬|음료|주류|소주|맥주|와인|하이볼|커피|탄산|생수|예약금|보증금|주차|단품|별도|불가|미제공|미포함|아님/;
const freeOffering = /무료|공짜|서비스|\bfree\b/i;

function isPricedBasicOffering(item: MenuItem) {
  const description = `${item.name} ${item.type}`;
  if (
    !(refillOffering.test(item.name) || refillOffering.test(item.type)) ||
    nonBasicOffering.test(description) ||
    freeOffering.test(`${description} ${item.price}`)
  ) {
    return false;
  }

  // Use the displayed price, not a possibly absent or stale numeric field.
  const price = item.price.trim();
  if (/[~〜～–—]|\s-\s/.test(price)) {
    return false;
  }
  const match = price.match(/^(\d+(?:,\d{3})*(?:\.\d+)?)\s*원?(?:$|[\s/(])/);
  const amount = match ? Number(match[1].replaceAll(",", "")) : NaN;
  return Number.isFinite(amount) && amount > 0;
}

export function getRepresentativeMenu(store: Pick<Store, "refillItems">) {
  let representative: MenuItem | undefined;
  for (const item of store.refillItems ?? []) {
    if (!isPricedBasicOffering(item)) {
      continue;
    }
    if (item.is_recommended) {
      return item;
    }
    representative ??= item;
  }
  return representative;
}

export function formatStoreDistance(distance: string | null | undefined) {
  const value = distance?.trim();
  if (!value) {
    return null;
  }
  return /^\d+(?:\.\d+)?$/.test(value) ? `${value}km` : value;
}
