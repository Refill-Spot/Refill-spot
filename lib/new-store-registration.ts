import type { MenuItem } from "../types/menu";
import {
  buildStoreRefreshPlan,
  normalizeStoreRefreshName,
  storeRefreshValuesEqual,
  type StoreLiveObservation,
  type StoreRefreshRow,
} from "./store-refresh";
import { coordinateDistanceMeters } from "./registry-coordinates";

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
        decision.provenance.sourceUrl !==
          `https://www.diningcode.com/profile.php?rid=${encodeURIComponent(sourceId)}`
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
      if (decision.duplicateStoreIds.length) {
        return hold(
          "existing-name-phone-building-or-25m-proximity-review-required",
        );
      }
      decision.status = "candidate";
      decision.reason =
        "fresh-source-explicit-meal-offerings-and-unique-registry-coordinates";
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
