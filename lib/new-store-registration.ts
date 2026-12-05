import type { MenuItem } from "../types/menu";
import {
  buildStoreRefreshPlan,
  normalizeStoreRefreshName,
  storeRefreshValuesEqual,
  type StoreLiveObservation,
  type StoreRefreshRow,
} from "./store-refresh";
import { coordinateDistanceMeters } from "./registry-coordinates";
import { menuTariffSchema } from "./menu-tariff-schema";
import {
  matchesOfficialRegistrationSource,
  usesOfficialRegistrationSource,
} from "./official-registration-source.cjs";

export interface NewStoreObservation extends StoreLiveObservation {
  coordinateSource?: string;
  coordinateRegistryId?: string;
  origin?: string;
}

export interface NewStoreRegistrationInput {
  records: NewStoreObservation[];
}

export interface RegistrationRegistryRecord {
  sourceId: string;
  status: string;
  registryId?: string;
  coordinates?: { lat: number; lng: number };
  registryUpdatedAt?: string;
}

export interface RegistrationRegistryEvidence {
  observedAt: string;
  records: RegistrationRegistryRecord[];
}

// Explicit whitelist: source/registry identifiers belong in local receipts, not stores.
export interface NewStoreInsert {
  name: string;
  address: string;
  position_lat: number;
  position_lng: number;
  position_x: number;
  position_y: number;
  geom: string;
  phone_number: string;
  refill_items: MenuItem[];
  created_at: string;
  updated_at: string;
}

export interface RegistrationProvenance {
  sourceId: string;
  sourceUrl?: string;
  observedAt?: string;
  origin?: string;
  coordinateSource?: string;
  registryId?: string;
  registryObservedAt?: string;
  registryUpdatedAt?: string;
  coordinates?: { lat: number; lng: number };
  eligibility?: StoreLiveObservation["eligibility"];
  // Observation freshness is not evidence of publication freshness or today's opening.
  publicationCurrentness: "unverified";
}

export interface NewStoreRegistrationDecision {
  sourceIndex: number;
  sourceId: string;
  status: "candidate" | "hold";
  reason: string;
  duplicateStoreIds: number[];
  provenance: RegistrationProvenance;
  insert?: NewStoreInsert;
}

export interface NewStoreRegistrationPlan {
  generatedAt: string;
  rows: NewStoreRegistrationDecision[];
  counts: { total: number; candidates: number; held: number };
}

function text(value: unknown): string {
  return typeof value === "string" ? value.normalize("NFKC").trim() : "";
}

function phoneKey(value: unknown): string {
  let digits = text(value).replace(/[^\d+]/g, "");
  if (digits.startsWith("+82")) {
    digits = `0${digits.slice(3)}`;
  }
  return /^\d+$/.test(digits) ? digits : "";
}

function matchesRegistrationSource(source: NewStoreObservation, id: string) {
  const url = source.eligibility?.sourceUrl;
  if (usesOfficialRegistrationSource(id, source.origin)) {
    return (
      source.eligibility?.scope === "buffet" &&
      matchesOfficialRegistrationSource(
        id, source.origin, text(source.name), source.coordinateRegistryId, url,
      )
    );
  }
  return (
    url ===
    `https://www.diningcode.com/profile.php?rid=${encodeURIComponent(id)}`
  );
}

// Mixed operator pages also advertise ordinary, open-ended rates. Match the
// reviewed source, sheet start, exact receipt item and price together; never
// infer a period from its observation date, a substring or a price alone.
type ReviewedRate = readonly [
  id: string, from: string, until: string, name: string, adult: number, child: number,
  suffix?: string,
];
const finiteHotelRates: readonly ReviewedRate[] = [
  // dec01-inventory-review/{market,world,register-input}.json
  ["hotel:market-kitchen", "2026-12-25", "2026-12-27", "뷔페 주말·공휴일 점심", 229000, 114500],
  ["hotel:market-kitchen", "2026-12-24", "2026-12-31", "뷔페 저녁", 229000, 114500],
  ["hotel:world-laseine", "2026-12-01", "2026-12-18", "뷔페 평일 점심", 185000, 92000],
  ["hotel:world-laseine", "2026-12-01", "2026-12-18", "뷔페 평일 저녁·주말/공휴일 점심 및 저녁", 205000, 102000],
  ["hotel:world-laseine", "2026-12-19", "2026-12-31", "뷔페 평일 점심", 185000, 92000],
  ["hotel:world-laseine", "2026-12-19", "2026-12-31", "뷔페 평일 저녁·주말/공휴일 점심 및 저녁", 218000, 102000],
  // dec01-review-2208/{kings,spectrum,registration-input}.json
  ["hotel:kings", "2026-12-24", "2026-12-25", "뷔페 스페셜", 205000, 95000],
  ["hotel:kings", "2026-12-31", "2026-12-31", "뷔페 스페셜", 205000, 95000],
  ["hotel:spectrum", "2026-11-16", "2026-12-23", "뷔페 평일 점심", 170000, 85000],
  ["hotel:spectrum", "2026-11-16", "2026-12-23", "뷔페 평일 저녁", 200000, 100000],
  ["hotel:spectrum", "2026-11-16", "2026-12-23", "뷔페 주말 점심 및 저녁", 215000, 107500],
  ["hotel:spectrum", "2026-12-24", "2026-12-31", "뷔페 연말 특별 점심 및 저녁", 225000, 112500],
  // nov28-official-review/{aria,laseine,parkview,validity-plan}.json
  ["hotel:laseine", "2026-12-01", "2026-12-18", "뷔페 평일 점심", 195000, 95000],
  ["hotel:laseine", "2026-12-01", "2026-12-18", "뷔페 평일 저녁·주말/공휴일 점심·저녁", 210000, 105000],
  ["hotel:laseine", "2026-12-19", "2026-12-31", "뷔페 평일 점심", 195000, 95000],
  ["hotel:laseine", "2026-12-19", "2026-12-31", "뷔페 평일 저녁·주말/공휴일 점심·저녁", 235000, 105000],
  ["hotel:aria", "2026-11-01", "2026-11-30", "뷔페 평일 점심", 170000, 85000],
  ["hotel:aria", "2026-11-01", "2026-11-30", "뷔페 평일 저녁·주말/공휴일 점심·저녁", 195000, 85000],
  // dec01-inventory-review/{aria,price-plan}.json
  ["hotel:aria", "2026-12-01", "2026-12-31", "조식 뷔페", 70000, 35000, " (주말·공휴일 외부 고객 제한)"],
  ["hotel:aria", "2026-12-01", "2026-12-17", "뷔페 평일 점심", 185000, 90000],
  ["hotel:aria", "2026-12-01", "2026-12-17", "뷔페 평일 저녁·주말/공휴일 점심·저녁", 210000, 90000],
  ["hotel:aria", "2026-12-18", "2026-12-23", "뷔페 평일 점심", 195000, 90000],
  ["hotel:aria", "2026-12-18", "2026-12-23", "뷔페 평일 저녁·주말/공휴일 점심·저녁", 225000, 90000],
  ["hotel:aria", "2026-12-24", "2026-12-25", "뷔페 점심", 225000, 90000],
  ["hotel:aria", "2026-12-24", "2026-12-25", "뷔페 저녁", 230000, 90000],
  ["hotel:aria", "2026-12-26", "2026-12-31", "뷔페 평일 점심", 195000, 90000],
  ["hotel:aria", "2026-12-26", "2026-12-31", "뷔페 평일 저녁·주말/공휴일 점심·저녁", 225000, 90000],
  // November column in hotel-buffets-2214/parkview-official.json
  ["hotel:parkview", "2026-11-01", "2026-11-30", "뷔페 평일 점심", 178000, 90000],
  ["hotel:parkview", "2026-11-01", "2026-11-30", "뷔페 토/일/공휴일 점심", 204000, 100000],
  ["hotel:parkview", "2026-11-01", "2026-11-30", "뷔페 월~목 저녁", 198000, 99000],
  ["hotel:parkview", "2026-11-01", "2026-11-30", "뷔페 금~일/공휴일 저녁", 208000, 100000],
  ["hotel:parkview", "2026-12-01", "2026-12-17", "뷔페 평일 점심", 185000, 95000],
  ["hotel:parkview", "2026-12-01", "2026-12-17", "뷔페 토·일·공휴일 점심", 210000, 100000],
  ["hotel:parkview", "2026-12-01", "2026-12-17", "뷔페 월~목 저녁 (공휴일 제외)", 205000, 100000],
  ["hotel:parkview", "2026-12-01", "2026-12-17", "뷔페 금~일·공휴일 저녁", 215000, 105000],
  ["hotel:parkview", "2026-12-18", "2026-12-31", "뷔페 평일 점심 (12.24~25 제외)", 205000, 100000],
  ["hotel:parkview", "2026-12-18", "2026-12-31", "뷔페 토·일·공휴일 및 12.24~25 점심", 225000, 110000],
  ["hotel:parkview", "2026-12-18", "2026-12-31", "뷔페 저녁", 235000, 115000],
];

function respectsReviewedTariffWindow(
  sourceId: string,
  item: MenuItem,
  tariff: NonNullable<MenuItem["tariff"]>,
) {
  // This URL is dedicated to the festive season, including its special days.
  if (sourceId === "hotel:market-kitchen" &&
      (!tariff.until || tariff.from < "2026-11-20" || tariff.until > "2027-01-05")) {
    return false;
  }
  const rate = finiteHotelRates.find(([id, from, , name, adult, child, suffix = ""]) =>
    id === sourceId && from === tariff.from &&
    ((item.name === `${name} 성인${suffix}` && item.price_numeric === adult) ||
     (item.name === `${name} 어린이${suffix}` && item.price_numeric === child)));
  return !rate || tariff.until === rate[2];
}

function roadBuilding(value: unknown): string | undefined {
  const address = text(value).replace(/\s+/g, " ");
  const region = address.match(
    /^(?:대한민국 )?(?:서울특별시|서울시|서울) ([가-힣]+구) /,
  );
  if (!region) {
    return undefined;
  }
  const rest = address.slice(region[0].length);
  const match = rest.match(
    /(?:^|[\s,(])([가-힣A-Za-z0-9·]+(?:대로|로|길))\s+(\d+(?:-\d+)?)(?=$|[\s,)])/,
  );
  if (!match || Number(match[2].split("-")[0]) <= 0) {
    return undefined;
  }
  // Never silently pick one of two numbered roads in an ambiguous address.
  if (
    [...address.matchAll(/[가-힣A-Za-z0-9·]+(?:대로|로|길)\s+\d+(?:-\d+)?/g)]
      .length !== 1 ||
    /^[\s,]+\d+(?:-\d+)?(?=$|[\s,)])/.test(
      rest.slice(match.index! + match[0].length),
    )
  ) {
    return undefined;
  }
  return `${region[1]} ${match[1]} ${match[2].split("-").map(Number).join("-")}`;
}

function duplicateKeys(source: NewStoreObservation) {
  return {
    name: normalizeStoreRefreshName(source?.name),
    phone: phoneKey(source?.phone),
    registry: text(source?.coordinateRegistryId),
    source: text(source?.sourceId),
    building: roadBuilding(source?.address),
  };
}

/** Conservative: a co-located but differently named restaurant needs human review. */
export function findNewStoreDuplicates(
  currentRows: readonly StoreRefreshRow[],
  insert: NewStoreInsert,
): number[] {
  const name = normalizeStoreRefreshName(insert.name);
  const phone = phoneKey(insert.phone_number);
  const building = roadBuilding(insert.address);
  return currentRows
    .filter((row) => {
      if (name && normalizeStoreRefreshName(row.name) === name) {
        return true;
      }
      if (phone && phoneKey(row.phone_number) === phone) {
        return true;
      }
      if (building && roadBuilding(row.address) === building) {
        return true;
      }
      if (
        typeof row.position_lat !== "number" ||
        typeof row.position_lng !== "number" ||
        !Number.isFinite(row.position_lat) ||
        !Number.isFinite(row.position_lng)
      ) {
        return false;
      }
      return (
        coordinateDistanceMeters(
          { lat: row.position_lat, lng: row.position_lng },
          { lat: insert.position_lat, lng: insert.position_lng },
        ) <= 25
      );
    })
    .map((row) => row.id);
}

// The mall directory and permit independently place this branch on 8F.
// Retain the original collision IDs in the receipt. Only these exact, reviewed
// tenant identities on 5F and 7F can coexist; any new/changed collision holds.
function reviewedSeparateTenants(
  source: NewStoreObservation,
  ids: readonly number[],
  rows: readonly StoreRefreshRow[],
) {
  if (ids.length === 1 && matchesRegistrationSource(source, source.sourceId)) {
    const neighbor = rows.find((r) => r.id === ids[0]);
    if (source.sourceId === "hotel:world-laseine") {
      return source.address === "서울특별시 송파구 올림픽로 240, 2층 (잠실동)" &&
        source.phone === "02-411-7811" && neighbor?.id === 1986 &&
        neighbor.name === "매화쌈밥롯데잠실점" &&
        neighbor.address === "서울 송파구 송파대로 521 롯데백화점 잠실점 11층" &&
        neighbor.phone_number === "02-2143-1813";
    }
    if (source.sourceId === "qooqoo:158") {
      return source.origin === "qooqoo_official" && source.name === "쿠우쿠우 골드 강동점" &&
        source.coordinateRegistryId === "3240000-101-2023-00482" &&
        source.address === "서울특별시 강동구 양재대로 1571, 천호복합 상업시설 지1층 X1,Y8호 (천호동)" &&
        source.phone === "02-484-6274" && neighbor?.id === 1852 &&
        neighbor.name === "가인채굽은다리역" &&
        neighbor.address === "서울특별시 강동구 양재대로 1571 홈플러스 강동점 3층" &&
        neighbor.phone_number === "0507-1432-6609";
    }
  }
  if (
    source.sourceId !== "skyline:31130" ||
    source.origin !== "skyline_official" ||
    !matchesRegistrationSource(source, source.sourceId) ||
    source.address !==
      "서울특별시 용산구 한강대로23길 55, 용산역 8층 (한강로3가)" ||
    source.phone !== "02-2012-2850" ||
    !ids.length
  ) {
    return false;
  }
  return ids.every((id) => {
    const row = rows.find((r) => r.id === id);
    if (!row) {
      return false;
    }
    if (id === 1952) {
      return (
        row.name === "노야용산아이파크점" &&
        row.address === "서울특별시 용산구 한강대로23길 55 7층" &&
        row.phone_number === "0507-1320-0793"
      );
    }
    if (id === 1953) {
      return (
        row.name === "948kitchen용산아이파크몰점" &&
        row.address ===
          "서울특별시 용산구 한강대로23길 55 용산아이파크몰 서관 5층 001, 002호" &&
        row.phone_number === "02-2012-0948"
      );
    }
    return false;
  });
}

/** Pure; one candidate/hold per source record, with no writes or input mutation. */
export function buildNewStoreRegistrationPlan(
  currentRows: readonly StoreRefreshRow[],
  input: NewStoreRegistrationInput,
  registry: RegistrationRegistryEvidence,
  now: Date | string | number = new Date(),
): NewStoreRegistrationPlan {
  if (
    !Array.isArray(currentRows) ||
    !Array.isArray(input?.records) ||
    !Array.isArray(registry?.records)
  ) {
    throw Error("Invalid registration inputs");
  }
  // Let the established strict clock parser reject invalid/unzoned clocks too.
  const generatedAt = buildStoreRefreshPlan(
    [],
    { records: [] },
    { records: [] },
    now,
  ).generatedAt;
  const keys = input.records.map(duplicateKeys);
  const rows = input.records.map(
    (source, sourceIndex): NewStoreRegistrationDecision => {
      const sourceId = text(source?.sourceId);
      const evidence = registry.records.filter(
        (row) => row?.sourceId === sourceId,
      );
      const match = evidence.length === 1 ? evidence[0] : undefined;
      const decision: NewStoreRegistrationDecision = {
        sourceIndex,
        sourceId,
        status: "hold",
        reason: "invalid-source-id",
        duplicateStoreIds: [],
        provenance: {
          sourceId,
          sourceUrl:
            typeof source?.eligibility?.sourceUrl === "string"
              ? source.eligibility.sourceUrl
              : undefined,
          observedAt: source?.observedAt,
          origin: source?.origin,
          coordinateSource: source?.coordinateSource,
          registryId: source?.coordinateRegistryId,
          registryObservedAt: registry.observedAt,
          registryUpdatedAt: match?.registryUpdatedAt,
          coordinates: match?.coordinates,
          eligibility: source?.eligibility,
          publicationCurrentness: "unverified",
        },
      };
      const hold = (reason: string) => {
        decision.reason = reason;
        return decision;
      };
      if (!sourceId || sourceId !== source?.sourceId) {
        return decision;
      }
      for (const field of [
        "source",
        "name",
        "phone",
        "registry",
        "building",
      ] as const) {
        const key = keys[sourceIndex][field];
        if (key && keys.filter((other) => other[field] === key).length > 1) {
          return hold(`duplicate-candidate-${field}-review-required`);
        }
      }
      if (source.status !== "success") {
        return hold("source-not-successful");
      }
      if (!text(source.name) || !normalizeStoreRefreshName(source.name)) {
        return hold("source-name-required");
      }
      if (!text(source.phone)) {
        return hold("source-phone-required");
      }
      if (!roadBuilding(source.address)) {
        return hold("numbered-seoul-road-address-required");
      }
      if (
        source.coordinateSource !== "public_registry_epsg5174" ||
        !text(source.coordinateRegistryId) ||
        evidence.length !== 1 ||
        match?.status !== "matched" ||
        match.registryId !== source.coordinateRegistryId ||
        registry.records.filter((row) => row?.registryId === match.registryId)
          .length !== 1
      ) {
        return hold("unique-matched-registry-evidence-required");
      }
      if (
        !match.coordinates ||
        source.lat !== match.coordinates.lat ||
        source.lng !== match.coordinates.lng
      ) {
        return hold("registry-coordinate-exact-match-required");
      }
      if (
        source.eligibility?.sourceId !== sourceId ||
        source.eligibility?.observedAt !== source.observedAt ||
        !matchesRegistrationSource(source, sourceId)
      ) {
        return hold("source-provenance-missing-or-conflicting");
      }

      // Reuse refresh's strict Seoul-25-district, timestamp, coordinate, price and
      // explicit-offerings validators and its production MenuItem formatting.
      // This temporary row only adapts the pure field validators; it is never stored.
      const validation = buildStoreRefreshPlan(
        [
          {
            id: 1,
            name: source.name!,
            address: source.address!,
            phone_number: source.phone!,
            position_lat: source.lat!,
            position_lng: source.lng!,
            updated_at: generatedAt,
            refill_items: null,
          },
        ],
        {
          records: [
            {
              storeId: 1,
              status: "historical_candidate",
              candidates: [{ sourceId }],
            },
          ],
        },
        { records: [source] },
        now,
      ).rows[0];
      if (validation.status !== "update") {
        return hold(validation.reason);
      }
      if (validation.fields.phone_number.status === "hold") {
        return hold("source-phone-malformed");
      }
      if (!validation.updates.refill_items) {
        return hold(validation.fields.refill_items.reason);
      }
      if (!validation.updates.geom) {
        return hold(validation.fields.geom.reason);
      }
      const offerings = source.eligibility?.offerings;
      const menus = validation.updates.refill_items;
      if (!Array.isArray(offerings) || offerings.length !== menus.length) {
        return hold("offering-count-mismatch");
      }
      for (const [index, offering] of offerings.entries()) {
        if (offering.tariff === undefined) {
          if (["hotel:world-laseine", "hotel:market-kitchen", "hotel:kings", "hotel:spectrum"].includes(sourceId)) {
            return hold("dated-hotel-tariff-required");
          }
          continue;
        }
        const period = menuTariffSchema.safeParse(offering.tariff);
        if (!period.success || period.data.sourceUrl !== source.eligibility?.sourceUrl) {
          return hold("invalid-or-unbound-tariff");
        }
        if (!respectsReviewedTariffWindow(sourceId, menus[index], period.data)) {
          return hold("tariff-outside-reviewed-operator-window");
        }
        menus[index] = { ...menus[index], tariff: period.data };
      }
      const insert: NewStoreInsert = {
        name: text(source.name),
        address:
          validation.updates.address ??
          text(source.address).replace(/\s+/g, " "),
        position_lat: source.lat!,
        position_lng: source.lng!,
        position_x: source.lng!,
        position_y: source.lat!,
        geom: validation.updates.geom,
        phone_number: text(source.phone),
        refill_items: validation.updates.refill_items,
        created_at: generatedAt,
        updated_at: generatedAt,
      };
      decision.duplicateStoreIds = findNewStoreDuplicates(currentRows, insert);
      if (
        decision.duplicateStoreIds.length &&
        !reviewedSeparateTenants(
          source,
          decision.duplicateStoreIds,
          currentRows,
        )
      ) {
        return hold(
          "existing-name-phone-building-or-25m-proximity-review-required",
        );
      }
      decision.status = "candidate";
      decision.reason = decision.duplicateStoreIds.length
        ? "official-branch-and-permit-reviewed-distinct-mall-floors"
        : "fresh-source-explicit-meal-offerings-and-unique-registry-coordinates";
      decision.insert = insert;
      return decision;
    },
  );
  // Compare the complete candidate set before holding any member so input order
  // cannot choose a winner or hide a conflict in a chain of nearby candidates.
  const proposed = rows.filter((row) => row.status === "candidate");
  const nearby = new Set<NewStoreRegistrationDecision>();
  for (let index = 0; index < proposed.length; index++) {
    const first = proposed[index];
    for (let other = index + 1; other < proposed.length; other++) {
      const second = proposed[other];
      if (
        coordinateDistanceMeters(
          { lat: first.insert!.position_lat, lng: first.insert!.position_lng },
          {
            lat: second.insert!.position_lat,
            lng: second.insert!.position_lng,
          },
        ) <= 25
      ) {
        nearby.add(first);
        nearby.add(second);
      }
    }
  }
  for (const row of nearby) {
    row.status = "hold";
    row.reason = "duplicate-candidate-25m-proximity-review-required";
    delete row.insert;
  }
  // Reject the entire oversized set rather than choosing an arbitrary first 29.
  if (rows.filter((row) => row.status === "candidate").length > 29) {
    for (const row of rows) {
      if (row.status !== "candidate") {
        continue;
      }
      row.status = "hold";
      row.reason = "candidate-limit-29-exceeded-review-required";
      delete row.insert;
    }
  }
  const candidates = rows.filter((row) => row.status === "candidate").length;
  return {
    generatedAt,
    rows,
    counts: { total: rows.length, candidates, held: rows.length - candidates },
  };
}

/** Requires explicitly referenced GeoJSON, correct axis order, and identical menus. */
export function verifyNewStoreRegistrationResult(
  insert: NewStoreInsert,
  after: Record<string, unknown>,
): { valid: boolean; mismatches: string[] } {
  const mismatches: string[] = [];
  if (!Number.isSafeInteger(after.id) || (after.id as number) <= 0) {
    mismatches.push("id");
  }
  for (const [field, expected] of Object.entries(insert)) {
    if (field === "geom") {
      continue;
    }
    if (field === "created_at" || field === "updated_at") {
      if (
        typeof after[field] !== "string" ||
        !/(?:Z|[+-]\d{2}:\d{2})$/.test(after[field] as string) ||
        Date.parse(after[field] as string) !== Date.parse(expected as string)
      ) {
        mismatches.push(field);
      }
    } else if (
      !storeRefreshValuesEqual(
        after[field],
        expected,
        field.startsWith("position_") ? 1e-9 : 0,
      )
    ) {
      mismatches.push(field);
    }
  }
  const geom = after.geom as Record<string, unknown> | null;
  const crs = geom?.crs as {
    type?: unknown;
    properties?: { name?: unknown };
  } | null;
  if (
    geom?.type !== "Point" ||
    crs?.type !== "name" ||
    crs.properties?.name !== "EPSG:4326" ||
    !Array.isArray(geom.coordinates) ||
    geom.coordinates.length !== 2 ||
    !storeRefreshValuesEqual(
      geom.coordinates,
      [insert.position_lng, insert.position_lat],
      1e-9,
    )
  ) {
    mismatches.push("geom");
  }
  return { valid: mismatches.length === 0, mismatches };
}
