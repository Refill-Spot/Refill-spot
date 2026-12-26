import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import {
  buildStoreRefreshPlan,
  normalizeStoreRefreshName,
  verifyStoreRefreshResult,
  type StoreLiveObservation,
  type StoreLiveVerification,
  type StoreRefreshRow,
  type StoreRefreshUpdates,
  type StoreSourceMapping,
} from "../lib/store-refresh";

const now = "2026-10-25T12:00:00.000Z";
const day = 86_400_000;
const oldMenu = [
  {
    name: "기존 메뉴",
    type: "",
    order: 0,
    price: "1,000원",
    price_numeric: 1000,
    is_recommended: true,
  },
];

function point(lng: number, lat: number, srid = 4326, little = true): string {
  const bytes = new Uint8Array(25);
  const view = new DataView(bytes.buffer);
  bytes[0] = little ? 1 : 0;
  view.setUint32(1, 0x20000001, little);
  view.setUint32(5, srid, little);
  view.setFloat64(9, lng, little);
  view.setFloat64(17, lat, little);
  return Buffer.from(bytes).toString("hex");
}

function geoPoint(lng: number, lat: number) {
  return {
    type: "Point",
    crs: { type: "name", properties: { name: "EPSG:4326" } },
    coordinates: [lng, lat],
  };
}

function row(overrides: Partial<StoreRefreshRow> = {}): StoreRefreshRow {
  return {
    id: 1848,
    name: "맛집 강남점",
    address: "서울특별시 강남구 테헤란로 역삼동",
    phone_number: "02-1234-5678",
    position_lat: 37.5,
    position_lng: 127,
    position_x: 127,
    position_y: 37.5,
    geom: point(127, 37.5),
    refill_items: structuredClone(oldMenu),
    business_hours: null,
    hours_verified_at: null,
    naver_rating: 4.5,
    kakao_rating: 4,
    naver_place_id: "123",
    kakao_place_id: "456",
    image_urls: ["https://example.com/old.jpg"],
    created_at: "2025-01-01T00:00:00.000Z",
    updated_at: "2025-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function observation(
  overrides: Partial<StoreLiveObservation> = {},
): StoreLiveObservation {
  return {
    sourceId: "source-1",
    status: "success",
    observedAt: now,
    name: "맛집 강남점",
    address: "서울 강남구 테헤란로 10 (역삼동)",
    phone: "02-1234-5678",
    lat: 37.5001,
    lng: 127.0001,
    menuItems: [{ name: "일반 식사", price: "12,000원", price_numeric: 12000 }],
    ...overrides,
  };
}

function offering(
  name = "샤브 무한리필",
  price = "12,000원",
  extra: Record<string, unknown> = {},
) {
  return {
    name,
    price,
    scope: "main_meal",
    evidenceText: `${name} ${price} 무한리필 제공`,
    ...extra,
  };
}

function confirmedEligibility(offerings: unknown, scope = "main_meal") {
  return { status: "confirmed", scope, offerings };
}

function mapping(): StoreSourceMapping {
  return {
    records: [
      {
        storeId: 1848,
        status: "historical_candidate",
        candidates: [{ sourceId: "source-1" }],
      },
    ],
  };
}

function decision(current = row(), source = observation()) {
  return buildStoreRefreshPlan([current], mapping(), { records: [source] }, now)
    .rows[0];
}

function assertHeld(
  current: StoreRefreshRow,
  source: StoreLiveObservation,
  reason: string,
) {
  const result = decision(current, source);
  assert.equal(result.status, "hold");
  assert.equal(result.reason, reason);
  assert.deepEqual(result.updates, {});
  assert.ok(
    Object.values(result.fields).every((field) => field.status === "hold"),
  );
}

test("all 439 input rows receive a stable decision; inputs are not mutated", () => {
  const stores = Array.from({ length: 439 }, (_, index) =>
    row({ id: 1848 + index }),
  );
  const links = mapping();
  const observed = { records: [observation()] };
  const before = structuredClone({ stores, links, observed });
  const plan = buildStoreRefreshPlan(stores, links, observed, now);
  assert.equal(plan.rows.length, 439);
  assert.deepEqual(
    plan.rows.map((item) => item.storeId),
    stores.map((item) => item.id),
  );
  assert.equal(plan.counts.changed, 1);
  assert.equal(plan.counts.held, 438);
  assert.equal(plan.counts.coordinateUpdated, 1);
  assert.equal(plan.counts.coordinateSkipped, 438);
  assert.equal(plan.rows[1].reason, "source-mapping-missing");
  assert.deepEqual({ stores, links, observed }, before);
});

test("only NFKC, punctuation and whitespace are ignored; branches and case remain significant", () => {
  assert.equal(normalizeStoreRefreshName("맛집（강남점） Ａ"), "맛집강남점A");
  const result = decision(
    row({ name: "맛집 (강남점)" }),
    observation({ name: "맛집강남점" }),
  );
  assert.equal(result.status, "update");
  assert.equal(Object.hasOwn(result.updates, "name"), false);
  for (const name of [
    "맛집",
    "맛집 강남역점",
    "맛집 강남점★",
    "맛집 강남점 추가",
    "다른 식당",
  ]) {
    assertHeld(row(), observation({ name }), "current-source-name-mismatch");
  }
  assertHeld(
    row({ name: "SHOP 강남점" }),
    observation({ name: "shop 강남점" }),
    "current-source-name-mismatch",
  );
});

function legacyNeighborhoodIdentity() {
  return {
    current: row({
      name: "장수돼지갈비 신내동",
      address: "서울특별시 중랑구 신내로 신내동",
    }),
    source: observation({
      name: "장수돼지갈비",
      address: "서울 중랑구 신내로 10 (신내동)",
      phone: "+82 2 1234 5678",
    }),
  };
}

test("legacy name accepts only an exact neighborhood suffix proved by either address", () => {
  for (const [address, sourceAddress] of [
    ["서울 중랑구 신내로 신내동", "서울 중랑구 신내로 10"],
    ["서울 중랑구 신내로", "서울 중랑구 신내로 10 (신내동)"],
    ["서울 중랑구 신내로 10 (신내동)", "서울 중랑구 신내로 10"],
    ["서울 중랑구 신내로10길 신내동", "서울 중랑구 신내로10길 10"],
  ]) {
    const { current, source } = legacyNeighborhoodIdentity();
    current.address = address;
    source.address = sourceAddress;
    const before = structuredClone({ current, source });
    const result = decision(current, source);
    assert.equal(result.status, "update");
    // An address that already has the building number keeps its own details.
    assert.equal(
      result.updates.address,
      address.includes("신내로 10 ") ? undefined : sourceAddress,
    );
    assert.ok(
      result.reasons.includes(
        "legacy-neighborhood-suffix-district-unique-phone-road-match",
      ),
    );
    assert.equal(Object.hasOwn(result.updates, "name"), false);
    assert.deepEqual({ current, source }, before);
  }
});

test("legacy suffix rejects other brands, branch labels and unproved neighborhood tokens", () => {
  for (const overrides of [
    { current: { name: "다른돼지갈비 신내동" } },
    { source: { name: "장수" } },
    { source: { name: "" } },
    { current: { name: "신내동 장수돼지갈비" } },
    { current: { name: "장수돼지갈비 신내동점" } },
    { current: { name: "장수돼지갈비 신내역점" } },
    { current: { name: "장수돼지갈비 본점신내동" } },
    { current: { name: "장수돼지갈비 내동" } },
    { current: { name: "장수돼지갈비 신내동 추가" } },
    {
      current: { address: "서울 중랑구 신내로" },
      source: { address: "서울 중랑구 신내로 10" },
    },
    {
      current: { address: "서울 중랑구 신내로 신내동점" },
      source: { address: "서울 중랑구 신내로 10 신내동점" },
    },
  ] satisfies Array<{
    current?: Partial<StoreRefreshRow>;
    source?: Partial<StoreLiveObservation>;
  }>) {
    const { current, source } = legacyNeighborhoodIdentity();
    assertHeld(
      { ...current, ...overrides.current },
      { ...source, ...overrides.source },
      "current-source-name-mismatch",
    );
  }
});

test("legacy suffix requires same official district and full road token without number conflicts", () => {
  for (const [address, sourceAddress] of [
    ["서울 중랑구 신내로 신내동", "서울 중랑구 봉화산로 10 (신내동)"],
    ["서울 중랑구 신내로 신내동", "서울 중랑구 신내로10길 10 (신내동)"],
    ["서울 중랑구 신내로 20 신내동", "서울 중랑구 신내로 10 (신내동)"],
    ["서울 중랑구 신내로 10-1 신내동", "서울 중랑구 신내로 10-2"],
    ["서울 중랑구 신내로 신내동", "서울 노원구 신내로 10 (신내동)"],
    ["서울 가짜구 신내로 신내동", "서울 가짜구 신내로 10 (신내동)"],
    ["경기도 중랑구 신내로 신내동", "서울 중랑구 신내로 10 (신내동)"],
    ["서울 중랑구 신내동 10", "서울 중랑구 신내로 10 (신내동)"],
    ["서울 중랑구 신내로 신내동", "서울 중랑구 신내동 10"],
  ]) {
    const { current, source } = legacyNeighborhoodIdentity();
    assertHeld(
      { ...current, address },
      { ...source, address: sourceAddress },
      "current-source-name-mismatch",
    );
  }
});

test("legacy suffix requires exact normalized valid phone with at least nine digits", () => {
  for (const [phone_number, phone] of [
    [null, null],
    ["", ""],
    ["1234-5678", "1234-5678"],
    ["02-123-456", "02-123-456"],
    ["전화번호 없음", "전화번호 없음"],
    ["02-1234-5678", "02-9999-8888"],
    ["0507-1234-5678", "02-1234-5678"],
  ]) {
    const { current, source } = legacyNeighborhoodIdentity();
    assertHeld(
      { ...current, phone_number },
      { ...source, phone },
      "current-source-name-mismatch",
    );
  }
  const { current, source } = legacyNeighborhoodIdentity();
  assert.equal(
    decision(
      { ...current, phone_number: "02-123-4567" },
      { ...source, phone: "+82 2 123 4567" },
    ).status,
    "update",
  );
});

test("legacy suffix rejects shared chain phones across all rows or observations, not just mapped successes", () => {
  for (const duplicate of ["row", "observation"] as const) {
    const { current, source } = legacyNeighborhoodIdentity();
    const stores = [current];
    const observations = [source];
    if (duplicate === "row") {
      stores.push(
        row({
          id: 1849,
          name: "장수돼지갈비 다른지점",
          phone_number: "+82 2 1234 5678",
        }),
      );
    } else {
      observations.push(
        observation({
          sourceId: "unmapped-chain-source",
          name: "장수돼지갈비 다른지점",
          status: "source_unavailable",
          observedAt: new Date(Date.parse(now) - 2 * day).toISOString(),
        }),
      );
    }
    const result = buildStoreRefreshPlan(
      stores,
      mapping(),
      { records: observations },
      now,
    ).rows[0];
    assert.equal(result.status, "hold");
    assert.equal(result.reason, "current-source-name-mismatch");
    assert.deepEqual(result.updates, {});
    assert.ok(
      Object.values(result.fields).every((field) => field.status === "hold"),
    );

    // Shared phones do not alter the existing exact-name path.
    source.name = current.name;
    const exact = buildStoreRefreshPlan(
      stores,
      mapping(),
      { records: observations },
      now,
    ).rows[0];
    assert.equal(exact.status, "update");
    assert.ok(exact.reasons.includes("exact-name-district-phone-match"));
  }
});

test("legacy identity preserves freshness, complete address, menu eligibility and movement gates", () => {
  const { current, source } = legacyNeighborhoodIdentity();
  assertHeld(
    current,
    {
      ...source,
      observedAt: new Date(Date.parse(now) - day - 1).toISOString(),
    },
    "observation-expired",
  );
  assertHeld(
    current,
    { ...source, address: "서울 중랑구 신내로 (신내동)" },
    "source-address-not-full-seoul-address",
  );
  const result = decision(current, { ...source, lat: 37.51 });
  assert.equal(result.status, "update");
  assert.equal(result.fields.refill_items.status, "hold");
  assert.equal(Object.hasOwn(result.updates, "refill_items"), false);
  for (const field of [
    "position_lat",
    "position_lng",
    "position_x",
    "position_y",
    "geom",
  ] as const) {
    assert.equal(result.fields[field].status, "hold");
    assert.equal(
      result.fields[field].reason,
      "coordinate-movement-exceeds-100m",
    );
    assert.equal(Object.hasOwn(result.updates, field), false);
  }
});

function legacyStationIdentity() {
  return {
    current: row({
      name: "가인채굽은다리역",
      address: "서울특별시 강동구 양재대로 천호동",
    }),
    source: observation({
      name: "가인채",
      address: "서울특별시 강동구 양재대로 1571 홈플러스 강동점 3층",
      phone: "+82 2 1234 5678",
    }),
  };
}

function legacyDistrictOfficeIdentity() {
  return {
    current: row({
      name: "강경불고기강동구청점",
      address: "서울특별시 강동구청 성안로 성내동",
    }),
    source: observation({
      name: "강경불고기 강동구청점",
      address: "서울특별시 강동구 성안로 7-13 1층",
      phone: "+82 2 1234 5678",
    }),
  };
}

test("legacy district-office token requires an exact official district followed only by 청", () => {
  for (const address of [
    "서울특별시 강동구청 성안로 성내동",
    "서울 강동구청 성안로 7-13",
    "서울시 강동구청 성안로 7-13 1층",
    "대한민국 서울특별시 강동구청 성안로 성내동",
  ]) {
    const { current, source } = legacyDistrictOfficeIdentity();
    current.address = address;
    const before = structuredClone({ current, source });
    const result = decision(current, source);
    assert.equal(result.status, "update");
    assert.equal(result.updates.address, source.address);
    assert.ok(
      result.reasons.includes(
        "legacy-district-office-token-district-unique-phone-road-match",
      ),
    );
    assert.equal(Object.hasOwn(result.updates, "name"), false);
    assert.deepEqual({ current, source }, before);
  }
  for (const address of [
    "강동구청 성안로 성내동",
    "서울역 강동구청 성안로 성내동",
    "경기도 강동구청 성안로 성내동",
    "서울특별시 강동구청역 성안로 성내동",
    "서울특별시 강동구청점 성안로 성내동",
    "서울특별시 강동구시흥 성안로 성내동",
    "서울특별시 가짜구청 성안로 성내동",
    "서울특별시 강동구청 서초구 성안로 성내동",
    "서울특별시 강동구청 서초구청 성안로 성내동",
  ]) {
    const { current, source } = legacyDistrictOfficeIdentity();
    assertHeld(
      { ...current, address },
      source,
      "current-seoul-district-unrecognized",
    );
  }
  const { current, source } = legacyDistrictOfficeIdentity();
  assertHeld(
    current,
    { ...source, address: "서울특별시 강동구청 성안로 7-13" },
    "source-address-not-full-seoul-address",
  );
});

test("legacy station suffix is one known full token while the complete source brand and branch remain", () => {
  for (const [name, sourceName] of [
    ["가인채굽은다리역", "가인채"],
    ["가인채 (굽은다리역)", "가인채"],
    ["가인채 강동점굽은다리역", "가인채 강동점"],
    ["가인채 천호역", "가인채"],
  ]) {
    const { current, source } = legacyStationIdentity();
    current.name = name;
    source.name = sourceName;
    const before = structuredClone({ current, source });
    const result = decision(current, source);
    assert.equal(result.status, "update");
    assert.equal(result.updates.address, source.address);
    assert.ok(
      result.reasons.includes(
        "legacy-known-station-suffix-district-unique-phone-road-match",
      ),
    );
    assert.equal(Object.hasOwn(result.updates, "name"), false);
    assert.deepEqual({ current, source }, before);
  }
});

test("legacy station rule rejects brand/branch removal, arbitrary suffixes and multiple tokens", () => {
  for (const [name, sourceName] of [
    ["다른가게굽은다리역", "가인채"],
    ["가인채굽은다리역", "가인"],
    ["가인채 강동점굽은다리역", "가인채"],
    ["가인채 강동점굽은다리역", "가인채 천호점"],
    ["가인채굽은다리역점", "가인채"],
    ["가인채굽은다리역지점", "가인채"],
    ["가인채본점굽은다리역", "가인채"],
    ["가인채강동지점굽은다리역", "가인채"],
    ["가인채역", "가인채"],
    ["가인채A역", "가인채"],
    ["가인채가짜역", "가인채"],
    ["가인채굽은다리 역", "가인채"],
    ["가인채굽은 다리역", "가인채"],
    ["가인채굽은다리역 천호역", "가인채"],
    ["가인채굽은다리역천호역", "가인채"],
    ["가인채강동구", "가인채"],
    ["가인채가든파이브", "가인채"],
    ["가인채굽은다리역", ""],
  ]) {
    const { current, source } = legacyStationIdentity();
    assertHeld(
      { ...current, name },
      { ...source, name: sourceName },
      "current-source-name-mismatch",
    );
  }
  const { current, source } = legacyDistrictOfficeIdentity();
  assertHeld(
    current,
    { ...source, name: "강경불고기" },
    "current-source-name-mismatch",
  );
});

test("new legacy rules require a complete road token, same district and nonconflicting building numbers", () => {
  for (const factory of [legacyStationIdentity, legacyDistrictOfficeIdentity]) {
    const { current, source } = factory();
    const districtOffice = factory === legacyDistrictOfficeIdentity;
    const road = districtOffice ? "성안로" : "양재대로";
    const district = districtOffice ? "강동구청" : "강동구";
    const reason = districtOffice
      ? "current-seoul-district-unrecognized"
      : "current-source-name-mismatch";
    for (const [address, sourceAddress] of [
      [`서울 ${district} ${road}`, "서울 강동구 다른로 10"],
      [`서울 ${district} ${road}`, `서울 강동구 ${road}10길 10`],
      [`서울 ${district} ${road}10길`, `서울 강동구 ${road} 10`],
      [`서울 ${district} ${road} 20`, `서울 강동구 ${road} 10`],
      [`서울 ${district} ${road} 10-1`, `서울 강동구 ${road} 10-2`],
      [`서울 ${district} ${road} 10 20,`, `서울 강동구 ${road} 10`],
      [`서울 ${district} ${road}`, `서울 강동구 ${road} 10 20,`],
      [`서울 ${district} ${road}`, `서울 서초구 ${road} 10`],
      [`서울 ${district} 천호동 10`, `서울 강동구 ${road} 10`],
      [`서울 ${district} ${road}`, "서울 강동구 천호동 10"],
    ]) {
      assertHeld(
        { ...current, address },
        { ...source, address: sourceAddress },
        reason,
      );
    }
    assert.equal(
      decision(
        { ...current, address: `서울 ${district} ${road} 10-1` },
        { ...source, address: `서울 강동구 ${road} 10-1 201호` },
      ).status,
      "update",
      "a matching hyphenated building number and labelled unit are unambiguous",
    );
  }
  const { current, source } = legacyStationIdentity();
  assertHeld(
    {
      ...current,
      name: "해바라기정육식당신길역",
      address: "서울특별시 영등포구 신길역 영등포로 신길동",
    },
    {
      ...source,
      name: "해바라기정육식당",
      address: "서울특별시 영등포구 영등포로 382 381,",
    },
    "current-source-name-mismatch",
  );
});

test("new legacy rules reject missing, malformed, conflicting or virtual-versus-real phones", () => {
  for (const factory of [legacyStationIdentity, legacyDistrictOfficeIdentity]) {
    const { current, source } = factory();
    for (const [phone_number, phone] of [
      [null, null],
      [null, "02-1234-5678"],
      ["02-1234-5678", null],
      ["", ""],
      ["1234-5678", "1234-5678"],
      ["전화번호 없음", "전화번호 없음"],
      ["02-1234-5678", "02-9999-8888"],
      ["0507-1234-5678", "02-1234-5678"],
      ["02-1234-5678", "0507-1234-5678"],
    ]) {
      assertHeld(
        { ...current, phone_number },
        { ...source, phone },
        factory === legacyDistrictOfficeIdentity
          ? "current-seoul-district-unrecognized"
          : "current-source-name-mismatch",
      );
    }
  }
});

test("new legacy rules check phone uniqueness across unmapped rows and all observations", () => {
  for (const factory of [legacyStationIdentity, legacyDistrictOfficeIdentity]) {
    for (const duplicate of ["row", "observation"] as const) {
      const { current, source } = factory();
      const stores = [current];
      const observations = [source];
      if (duplicate === "row") {
        stores.push(row({ id: 1849, name: "같은 체인 다른지점" }));
      } else {
        observations.push(
          observation({
            sourceId: "unmapped-chain-source",
            name: "같은 체인 다른지점",
            status: "parse_failure",
            observedAt: new Date(Date.parse(now) - 2 * day).toISOString(),
          }),
        );
      }
      const result = buildStoreRefreshPlan(
        stores,
        mapping(),
        { records: observations },
        now,
      ).rows[0];
      assert.equal(result.status, "hold");
      assert.deepEqual(result.updates, {});
      assert.ok(
        Object.values(result.fields).every((field) => field.status === "hold"),
      );
    }
  }
});

test("new legacy rules do not use review classifications to bypass identity, freshness or source gates", () => {
  for (const factory of [legacyStationIdentity, legacyDistrictOfficeIdentity]) {
    const { current, source } = factory();
    const road =
      factory === legacyDistrictOfficeIdentity ? "성안로" : "양재대로";
    const reviewedSource = {
      ...source,
      classification: "verified_candidate",
      publicationAuthorized: true,
    };
    assertHeld(
      current,
      { ...reviewedSource, name: "다른 브랜드" },
      "current-source-name-mismatch",
    );
    assertHeld(
      current,
      {
        ...reviewedSource,
        observedAt: new Date(Date.parse(now) - day - 1).toISOString(),
      },
      "observation-expired",
    );
    assertHeld(
      current,
      { ...reviewedSource, status: "source_unavailable" },
      "source-source_unavailable",
    );
    assertHeld(
      current,
      { ...reviewedSource, address: `서울 강동구 ${road}` },
      "source-address-not-full-seoul-address",
    );
    const links = mapping();
    links.records[0].status = "ambiguous";
    const result = buildStoreRefreshPlan(
      [current],
      links,
      { records: [reviewedSource] },
      now,
    ).rows[0];
    assert.equal(result.reason, "source-mapping-ambiguous");
    assert.deepEqual(result.updates, {});
  }
});

test("new legacy identity leaves meal eligibility, dated hours, movement and readback safeguards intact", () => {
  for (const factory of [legacyStationIdentity, legacyDistrictOfficeIdentity]) {
    const { current, source } = factory();
    const result = decision(current, {
      ...source,
      lat: 37.51,
      openHours: "2026-10-25 매일 10:00-22:00",
      breakTime: "10월 25일 15:00-16:00",
    });
    assert.equal(result.status, "update");
    assert.equal(Object.hasOwn(result.updates, "refill_items"), false);
    assert.equal(result.fields.refill_items.status, "hold");
    for (const field of ["business_hours", "hours_verified_at"] as const) {
      assert.equal(result.fields[field].status, "hold");
      assert.equal(
        result.fields[field].reason,
        "dated-or-exception-hours-not-recurring",
      );
      assert.equal(Object.hasOwn(result.updates, field), false);
    }
    for (const field of [
      "position_lat",
      "position_lng",
      "position_x",
      "position_y",
      "geom",
    ] as const) {
      assert.equal(
        result.fields[field].reason,
        "coordinate-movement-exceeds-100m",
      );
      assert.equal(Object.hasOwn(result.updates, field), false);
    }
    for (const scope of ["main_meal", "buffet", "side_dish_refill"]) {
      const confirmed = decision(current, {
        ...source,
        eligibility: confirmedEligibility(
          [offering("샤브 무한리필", "12,000원", { scope })],
          scope,
        ),
      });
      assert.equal(
        Object.hasOwn(confirmed.updates, "refill_items"),
        scope !== "side_dish_refill",
      );
    }
    const after = { ...current, ...result.updates, updated_at: now };
    assert.equal(
      verifyStoreRefreshResult(current, result.updates, after, now).valid,
      true,
    );
    for (const patch of [
      { name: source.name! },
      { updated_at: current.updated_at },
      { naver_rating: 1 },
    ]) {
      assert.equal(
        verifyStoreRefreshResult(
          current,
          result.updates,
          { ...after, ...patch },
          now,
        ).valid,
        false,
      );
    }
  }
});

function malformedDistrictIdentity() {
  return {
    current: row({
      name: "화로상회서울대점",
      address: "서울대 관악구 신림로 신림동",
      phone_number: "0507-1328-2293",
    }),
    source: observation({
      name: "화로상회 서울대점",
      address: "서울특별시 관악구 신림로 85",
      phone: "0507-1328-2293",
    }),
  };
}

test("malformed district recovery resolves 2224 and 2228 only from exact names, unique phones and full roads", () => {
  const first = malformedDistrictIdentity();
  const stores = [
    { ...first.current, id: 2224 },
    row({
      id: 2228,
      name: "고기싸롱서울대입구역점",
      address: "서울대입구역 관악구 남부순환로 봉천동",
      phone_number: "02-6369-3944",
    }),
  ];
  const observations = [
    { ...first.source, sourceId: "6EmcrM9R36fk" },
    observation({
      sourceId: "XwrZD3FPX4LK",
      name: "고기싸롱 서울대입구역점",
      address: "서울특별시 관악구 남부순환로 1855 1층 5호",
      phone: "02-6369-3944",
    }),
  ];
  const links: StoreSourceMapping = {
    records: stores.map((store, index) => ({
      storeId: store.id,
      status: "historical_candidate",
      candidates: [{ sourceId: observations[index].sourceId }],
    })),
  };
  const before = structuredClone({ stores, observations, links });
  const plan = buildStoreRefreshPlan(
    stores,
    links,
    { records: observations },
    now,
  );
  assert.equal(plan.counts.changed, 2);
  for (const [index, result] of plan.rows.entries()) {
    assert.equal(result.status, "update");
    assert.equal(result.updates.address, observations[index].address);
    assert.ok(
      result.reasons.includes(
        "unique-phone-exact-name-road-district-recovered",
      ),
    );
    assert.equal(Object.hasOwn(result.updates, "name"), false);
    assert.equal(
      verifyStoreRefreshResult(
        stores[index],
        result.updates,
        {
          ...stores[index],
          ...result.updates,
          geom: point(observations[index].lng!, observations[index].lat!),
          updated_at: now,
        },
        now,
      ).valid,
      true,
    );
  }
  assert.deepEqual({ stores, observations, links }, before);
});

test("malformed district recovery uses an exact standalone district anywhere, not a locality substring", () => {
  for (const address of [
    "관악구 서울대 신림로 신림동",
    "서울대 신림로 신림동 관악구",
    "서울특별시 서울대 관악구 신림로 신림동",
    "대한민국 서울시 서울대 (관악구) 신림로 신림동",
  ]) {
    const { current, source } = malformedDistrictIdentity();
    const result = decision({ ...current, address }, source);
    assert.equal(result.status, "update", address);
    assert.ok(
      result.reasons.includes(
        "unique-phone-exact-name-road-district-recovered",
      ),
    );
  }
  for (const address of [
    "서울대 신림로 신림동",
    "서울대 관악구청 신림로 신림동",
    "서울대 관악구시흥 신림로 신림동",
    "서울대 관악구점 신림로 신림동",
    "서울대 관악구청역 신림로 신림동",
    "서울대 가짜구 신림로 신림동",
    "서울대 관악구 서초구 신림로 신림동",
    "서울대 관악구 서초구청 신림로 신림동",
    "서울대 관악구 관악구 신림로 신림동",
    "서울대 관악구신림동 신림로",
    "서울 서울대 관악구 서울 신림로 신림동",
  ]) {
    const { current, source } = malformedDistrictIdentity();
    assertHeld(
      { ...current, address },
      source,
      "current-seoul-district-unrecognized",
    );
  }
  for (const address of [
    "서울특별시 천호역 강동구 성안로 성내동",
    "서울특별시 조개구이 강동구 성안로 성내동",
  ]) {
    const { current, source } = legacyDistrictOfficeIdentity();
    const result = decision({ ...current, address }, source);
    assert.equal(result.status, "update");
    assert.ok(
      result.reasons.includes(
        "unique-phone-exact-name-road-district-recovered",
      ),
    );
    assert.equal(
      result.reasons.includes(
        "legacy-district-office-token-district-unique-phone-road-match",
      ),
      false,
    );
  }
});

test("malformed district recovery vetoes explicit outside-Seoul locality and differing source districts", () => {
  for (const region of [
    "경기도",
    "경기",
    "수원시",
    "성남시",
    "부산광역시",
    "부산",
    "인천광역시",
    "세종특별자치시",
    "제주특별자치도",
    "충청남도",
    "경남",
  ]) {
    const { current, source } = malformedDistrictIdentity();
    for (const address of [
      `${region} 서울대 관악구 신림로 신림동`,
      `서울대 관악구 신림로 신림동 (${region})`,
    ]) {
      assertHeld(
        { ...current, address },
        source,
        "current-seoul-district-unrecognized",
      );
    }
    assertHeld(
      current,
      { ...source, address: `서울특별시 관악구 신림로 85 (${region})` },
      "current-seoul-district-unrecognized",
    );
  }
  const { current, source } = malformedDistrictIdentity();
  assertHeld(
    current,
    { ...source, address: "서울특별시 동작구 신림로 85" },
    "current-seoul-district-unrecognized",
  );
  for (const address of [
    "관악구 신림로 85",
    "경기도 관악구 신림로 85",
    "서울특별시 관악구청 신림로 85",
    "서울특별시 관악구 신림로",
  ]) {
    assertHeld(
      current,
      { ...source, address },
      "source-address-not-full-seoul-address",
    );
  }
});

test("malformed district recovery never relaxes brands, branches or neighborhood/station name suffixes", () => {
  const { current, source } = malformedDistrictIdentity();
  for (const name of [
    "화로상회",
    "다른상회 서울대점",
    "화로상회 서울대입구점",
    "화로상회 서울대점 신림동",
  ]) {
    assertHeld(current, { ...source, name }, "current-source-name-mismatch");
  }
  for (const name of ["화로상회서울대점신림동", "화로상회서울대점신림역"]) {
    assertHeld({ ...current, name }, source, "current-source-name-mismatch");
  }
  for (const factory of [legacyNeighborhoodIdentity, legacyStationIdentity]) {
    const identity = factory();
    assertHeld(
      {
        ...identity.current,
        address: identity.current.address.replace("서울특별시 ", "지하철역 "),
      },
      identity.source,
      "current-source-name-mismatch",
    );
  }
});

test("malformed district recovery requires an exact valid phone unique across all current rows and observations", () => {
  const { current, source } = malformedDistrictIdentity();
  for (const [phone_number, phone] of [
    [null, null],
    [null, source.phone],
    [current.phone_number, null],
    ["", ""],
    ["1234-5678", "1234-5678"],
    ["02-123-456", "02-123-456"],
    ["전화번호 없음", "전화번호 없음"],
    [current.phone_number, "0507-9999-8888"],
    [current.phone_number, "02-1328-2293"],
  ]) {
    assertHeld(
      { ...current, phone_number: phone_number ?? null },
      { ...source, phone },
      "current-seoul-district-unrecognized",
    );
  }
  assert.equal(
    decision(current, { ...source, phone: "+82 507 1328 2293" }).status,
    "update",
  );
  for (const duplicate of ["row", "observation"] as const) {
    const stores = [current];
    const observations = [source];
    if (duplicate === "row") {
      stores.push(
        row({ id: 1849, name: "다른 지점", phone_number: "+82 507 1328 2293" }),
      );
    } else {
      observations.push(
        observation({
          sourceId: "unmapped-source",
          status: "source_unavailable",
          observedAt: new Date(Date.parse(now) - 2 * day).toISOString(),
          name: "다른 지점",
          phone: "+82 507 1328 2293",
        }),
      );
    }
    const result = buildStoreRefreshPlan(
      stores,
      mapping(),
      { records: observations },
      now,
    ).rows[0];
    assert.equal(result.status, "hold");
    assert.equal(result.reason, "current-seoul-district-unrecognized");
    assert.deepEqual(result.updates, {});
  }
});

test("malformed district recovery rejects partial/different roads and conflicting or multiple building numbers", () => {
  const { current, source } = malformedDistrictIdentity();
  for (const [address, sourceAddress] of [
    [current.address, "서울특별시 관악구 신림로10길 85"],
    ["서울대 관악구 신림로10길 신림동", source.address],
    [current.address, "서울특별시 관악구 남부순환로 85 신림동"],
    ["서울대 관악구 신림동 85", source.address],
    [current.address, "서울특별시 관악구 신림동 85"],
    ["서울대 관악구 신림로 86 신림동", source.address],
    ["서울대 관악구 신림로 85-1 신림동", "서울특별시 관악구 신림로 85-2"],
    ["서울대 관악구 신림로 85 86 신림동", source.address],
    ["서울대 관악구 신림로 85 (86) 신림동", source.address],
    [current.address, "서울특별시 관악구 신림로 85 86"],
    [current.address, "서울특별시 관악구 신림로 85 별관 86"],
    ["서울대 관악구 신림로 신림로 85 신림동", source.address],
    [current.address, "서울특별시 관악구 신림로 85 신림로 86"],
    ["서울대 관악구 신림로 남부순환로 신림동", source.address],
  ]) {
    assertHeld(
      { ...current, address: address ?? "" },
      { ...source, address: sourceAddress },
      "current-seoul-district-unrecognized",
    );
  }
  const result = decision(
    { ...current, address: "서울대 관악구 신림로 85-1 신림동" },
    { ...source, address: "서울특별시 관악구 신림로 85-1 2층 201호" },
  );
  assert.equal(result.status, "update");
  assert.ok(
    result.reasons.includes("unique-phone-exact-name-road-district-recovered"),
  );
});

test("malformed district recovery preserves freshness, mapping, menu, recurring hours and geometry safeguards", () => {
  const { current, source } = malformedDistrictIdentity();
  assertHeld(
    current,
    {
      ...source,
      observedAt: new Date(Date.parse(now) - day - 1).toISOString(),
    },
    "observation-expired",
  );
  assertHeld(
    current,
    {
      ...source,
      observedAt: new Date(Date.parse(now) + 1).toISOString(),
    },
    "observation-from-future",
  );
  assertHeld(
    current,
    { ...source, status: "source_unavailable" },
    "source-source_unavailable",
  );
  const links = mapping();
  links.records[0].status = "ambiguous";
  assert.equal(
    buildStoreRefreshPlan([current], links, { records: [source] }, now).rows[0]
      .reason,
    "source-mapping-ambiguous",
  );
  const result = decision(current, {
    ...source,
    lat: 37.51,
    openHours: "2026-10-25 매일 10:00-22:00",
    breakTime: "10월 25일 15:00-16:00",
    eligibility: confirmedEligibility(
      [offering("반찬 무한리필", "무료", { scope: "side_dish_refill" })],
      "side_dish_refill",
    ),
  });
  assert.equal(result.status, "update");
  assert.equal(result.updates.address, source.address);
  assert.equal(
    result.fields.refill_items.reason,
    "refill-meal-scope-required-existing-preserved",
  );
  for (const field of ["business_hours", "hours_verified_at"] as const) {
    assert.equal(
      result.fields[field].reason,
      "dated-or-exception-hours-not-recurring",
    );
  }
  for (const field of [
    "position_lat",
    "position_lng",
    "position_x",
    "position_y",
    "geom",
  ] as const) {
    assert.equal(
      result.fields[field].reason,
      "coordinate-movement-exceeds-100m",
    );
  }
  for (const field of [
    "name",
    "refill_items",
    "business_hours",
    "hours_verified_at",
    "position_lat",
    "position_lng",
    "position_x",
    "position_y",
    "geom",
  ]) {
    assert.equal(Object.hasOwn(result.updates, field), false);
  }
  const after = { ...current, ...result.updates, updated_at: now };
  assert.equal(
    verifyStoreRefreshResult(current, result.updates, after, now).valid,
    true,
  );
  assert.equal(
    verifyStoreRefreshResult(
      current,
      result.updates,
      { ...after, name: source.name! },
      now,
    ).valid,
    false,
  );
});

test("full Seoul district and numbered road/lot address are mandatory", () => {
  for (const address of [
    "강남구 테헤란로 10",
    "경기도 성남시 강남구 테헤란로 10",
    "서울 강남구 테헤란로",
    "서울 강남구 역삼동",
    "서울 가짜구 테헤란로 10",
    "서울 강남구 서울 서초구 테헤란로 10",
    "서울 강남구 (서초구) 테헤란로 10",
  ]) {
    assertHeld(
      row(),
      observation({ address }),
      "source-address-not-full-seoul-address",
    );
  }
  assertHeld(
    row(),
    observation({ address: "서울 서초구 테헤란로 10" }),
    "seoul-district-mismatch",
  );
  assertHeld(
    row({ address: "경기도 과천시 테헤란로 10" }),
    observation(),
    "current-seoul-district-unrecognized",
  );
  assert.equal(
    decision(
      row({ phone_number: null }),
      observation({ phone: null, address: "서울특별시 강남구 역삼동 123-4" }),
    ).status,
    "update",
  );
});

test("same name and district alone do not establish a branch identity", () => {
  assertHeld(
    row({ phone_number: null }),
    observation({ phone: null, address: "서울 강남구 학동로 55 논현동" }),
    "identity-not-corroborated",
  );
  assert.equal(
    decision(row({ phone_number: null }), observation({ phone: null })).status,
    "update",
  );
  assert.equal(
    decision(row(), observation({ address: "서울 강남구 학동로 55 논현동" }))
      .status,
    "update",
    "exact phone corroborates identity within the same district",
  );
  assertHeld(
    row({ address: "서울 강남구 테헤란로 20 역삼동", phone_number: null }),
    observation({ phone: null }),
    "identity-not-corroborated",
  );
});

test("conflicting normal phones veto even perfect name/street matches", () => {
  assertHeld(
    row(),
    observation({ phone: "02-9999-8888" }),
    "explicit-phone-conflict",
  );
  assertHeld(
    row(),
    observation({ phone: "010-9999-8888" }),
    "explicit-phone-conflict",
  );
  const result = decision(row(), observation({ phone: "+82 2 1234 5678" }));
  assert.equal(result.status, "update");
  assert.equal(result.updates.phone_number, "+82 2 1234 5678");
});

test("0507 vs actual exception requires matching street and never replaces the phone", () => {
  for (const [current, source] of [
    ["0507-1234-5678", "02-1234-5678"],
    ["02-1234-5678", "0507-1234-5678"],
  ]) {
    const result = decision(
      row({ phone_number: current }),
      observation({ phone: source }),
    );
    assert.equal(result.status, "update");
    assert.equal(result.fields.phone_number.status, "hold");
    assert.equal(Object.hasOwn(result.updates, "phone_number"), false);
    assert.ok(
      result.reasons.includes(
        "0507-versus-actual-phone-address-corroborated-phone-preserved",
      ),
    );
    assertHeld(
      row({ phone_number: current }),
      observation({ phone: source, address: "서울 강남구 역삼동 123-4" }),
      "explicit-phone-conflict",
    );
  }
  assertHeld(
    row({ phone_number: "0507-1111-2222" }),
    observation({ phone: "0507-3333-4444" }),
    "explicit-phone-conflict",
  );
});

test("missing/malformed source phone never clears a phone; malformed existing phone is preserved", () => {
  for (const phone of [null, "", "전화번호 없음"]) {
    const result = decision(row(), observation({ phone }));
    assert.equal(result.status, "update");
    assert.equal(Object.hasOwn(result.updates, "phone_number"), false);
  }
  assert.equal(
    decision(row({ phone_number: null })).updates.phone_number,
    "02-1234-5678",
  );
  assert.equal(
    decision(row({ phone_number: "알 수 없음" })).fields.phone_number.status,
    "hold",
  );
});

test("missing, ambiguous, duplicate and shared source associations are held", () => {
  const stores = [row()];
  for (const records of [
    [],
    [{ ...mapping().records[0], status: "ambiguous" as const }],
    [{ ...mapping().records[0], candidates: [] }],
    [
      {
        ...mapping().records[0],
        candidates: [{ sourceId: "a" }, { sourceId: "b" }],
      },
    ],
    [...mapping().records, ...mapping().records],
  ]) {
    assert.equal(
      buildStoreRefreshPlan(
        stores,
        { records },
        { records: [observation()] },
        now,
      ).rows[0].status,
      "hold",
    );
  }
  assert.equal(
    buildStoreRefreshPlan(stores, mapping(), { records: [] }, now).rows[0]
      .reason,
    "source-observation-missing",
  );
  assert.equal(
    buildStoreRefreshPlan(
      stores,
      mapping(),
      { records: [observation(), observation()] },
      now,
    ).rows[0].reason,
    "source-observation-ambiguous",
  );
  const links = mapping();
  links.records.push({ ...links.records[0], storeId: 1849 });
  assert.ok(
    buildStoreRefreshPlan(
      [row(), row({ id: 1849 })],
      links,
      { records: [observation()] },
      now,
    ).rows.every((item) => item.reason === "source-shared-by-multiple-stores"),
  );
  assert.ok(
    buildStoreRefreshPlan(
      [row(), row()],
      mapping(),
      { records: [observation()] },
      now,
    ).rows.every((item) => item.reason === "invalid-or-duplicate-store-id"),
  );
});

test("unavailable sources and missing menus are holds, never closure/deletion signals", () => {
  for (const status of [
    "source_unavailable",
    "missing_menu",
    "parse_failure",
  ] as const) {
    assertHeld(row(), observation({ status }), `source-${status}`);
  }
});

test("observation time requires explicit timezone and rejects expired/future/impossible times", () => {
  assertHeld(
    row(),
    observation({
      observedAt: new Date(Date.parse(now) - day - 1).toISOString(),
    }),
    "observation-expired",
  );
  assertHeld(
    row(),
    observation({ observedAt: new Date(Date.parse(now) + 1).toISOString() }),
    "observation-from-future",
  );
  for (const observedAt of [
    "",
    "not-a-date",
    "2026-10-25T12:00:00",
    "2026-02-30T12:00:00Z",
  ]) {
    assertHeld(row(), observation({ observedAt }), "observation-time-invalid");
  }
  assert.equal(
    decision(
      row(),
      observation({
        observedAt: new Date(Date.parse(now) - day).toISOString(),
      }),
    ).status,
    "update",
  );
  assert.equal(
    decision(row(), observation({ observedAt: "2026-10-25T21:00:00+09:00" }))
      .status,
    "update",
  );
});

test("only explicit confirmed main-meal/buffet offerings map to the unlimited-refill app contract", () => {
  const result = decision(
    row(),
    observation({ eligibility: confirmedEligibility([offering()]) }),
  );
  assert.deepEqual(result.updates.refill_items, [
    {
      name: "샤브 무한리필",
      type: "",
      order: 0,
      price: "12,000원",
      price_numeric: 12000,
      is_recommended: false,
    },
  ]);
  assert.doesNotMatch(
    JSON.stringify(result.updates),
    /eligibility|verifiedCurrentness|browser_verified|rating|image_urls|place_id/,
  );
  assert.equal(
    decision(
      row(),
      observation({
        eligibility: confirmedEligibility(
          [offering("뷔페", "무료", { scope: "buffet" })],
          "buffet",
        ),
      }),
    ).updates.refill_items?.[0].price_numeric,
    0,
  );
  assert.equal(
    decision(
      row(),
      observation({
        eligibility: confirmedEligibility([
          offering("무료 메뉴", "0원", { price_numeric: 0 }),
        ]),
      }),
    ).updates.refill_items?.[0].price_numeric,
    0,
  );
  assert.equal(
    decision(
      row(),
      observation({
        eligibility: confirmedEligibility([
          offering("소수 가격", "1234.5원", { price_numeric: 1234.5 }),
        ]),
      }),
    ).updates.refill_items?.[0].price_numeric,
    1234.5,
  );
});

test("partial child-only offerings preserve existing adult menus without blocking address or phone updates", () => {
  const existingMenus = [
    {
      ...oldMenu[0],
      name: "성인 무한리필 (2시간)",
      price: "20,500원",
      price_numeric: 20500,
    },
    {
      ...oldMenu[0],
      name: "초등학생 무한리필",
      order: 1,
      price: "14,900원",
      price_numeric: 14900,
    },
  ];
  for (const refill_items of [
    existingMenus.slice(0, 1),
    JSON.stringify(existingMenus.slice(0, 1)),
    existingMenus,
    JSON.stringify(existingMenus),
    oldMenu,
  ]) {
    for (const names of [
      ["초등학생 무한리필"],
      ["미취학 무한리필"],
      ["어린이 무한리필"],
      ["아동 무한리필"],
      ["유아 무한리필"],
      ["초등학생 무한리필", "미취학 무한리필"],
    ]) {
      const current = row({ refill_items, phone_number: null });
      const source = observation({
        lat: null,
        lng: null,
        eligibility: confirmedEligibility(
          names.map((name) => offering(name, "14,900원")),
        ),
      });
      const before = structuredClone({ current, source });
      const result = decision(current, source);
      assert.equal(result.status, "update");
      assert.deepEqual(result.fields.refill_items, {
        status: "hold",
        reason: "refill-partial-child-only-offerings-existing-preserved",
      });
      assert.equal(Object.hasOwn(result.updates, "refill_items"), false);
      assert.equal(result.updates.address, source.address);
      assert.equal(result.updates.phone_number, source.phone);
      const after = { ...current, ...result.updates, updated_at: now };
      assert.deepEqual(after.refill_items, before.current.refill_items);
      assert.equal(
        verifyStoreRefreshResult(current, result.updates, after, now).valid,
        true,
      );
      assert.deepEqual({ current, source }, before);
    }
  }
});

test("confirmed adult and child offerings replace menus normally without merging previous items", () => {
  for (const names of [
    ["성인 무한리필", "초등학생 무한리필"],
    ["어린이 무한리필", "대인 무한리필"],
    ["성인·어린이 무한리필"],
  ]) {
    const result = decision(
      row(),
      observation({
        eligibility: confirmedEligibility(
          names.map((name) => offering(name, "20,500원")),
        ),
      }),
    );
    assert.equal(result.fields.refill_items.status, "update");
    assert.deepEqual(
      result.updates.refill_items?.map((item) => item.name),
      names,
    );
    assert.ok(
      result.updates.refill_items?.every(
        (item) => item.price_numeric === 20500,
      ),
    );
  }
});

test("confirmed child-only offerings remain eligible when no parsed nonchild menu exists", () => {
  const childMenu = [{ ...oldMenu[0], name: "초등학생 무한리필" }];
  for (const refill_items of [
    undefined,
    null,
    [],
    "{invalid-json",
    childMenu,
    JSON.stringify(childMenu),
  ]) {
    const result = decision(
      row({ refill_items }),
      observation({
        eligibility: confirmedEligibility([
          offering("초등학생 무한리필", "14,900원"),
        ]),
      }),
    );
    assert.equal(result.fields.refill_items.status, "update");
    assert.deepEqual(
      result.updates.refill_items?.map((item) => [
        item.name,
        item.price_numeric,
      ]),
      [["초등학생 무한리필", 14900]],
    );
  }
});

test("student-only offerings cannot replace an adult price, but 중학생 이상 is an adult price", () => {
  const refill_items = [
    { ...oldMenu[0], name: "성인 무한리필", price: "11,900원", price_numeric: 11900 },
  ];
  for (const [name, status] of [
    ["중,고등학생 무한리필", "hold"],
    ["청소년 무한리필", "hold"],
    ["중학생 이상 무한리필", "update"],
  ]) {
    const result = decision(
      row({ refill_items }),
      observation({
        eligibility: confirmedEligibility([offering(name, "12,900원")]),
      }),
    );
    assert.equal(result.fields.refill_items.status, status, name);
  }
});

test("a stored refill or child price still listed on the source page is never dropped", () => {
  const item = (name: string, amount: number) => ({
    ...oldMenu[0],
    name,
    price: `${amount.toLocaleString("en-US")}원`,
    price_numeric: amount,
  });
  const extracted = item("돼지한판 무한리필", 18900);
  const menuDecision = (
    stored: ReturnType<typeof item>,
    listed: ReturnType<typeof item>[],
  ) =>
    decision(
      row({ refill_items: [extracted, stored] }),
      observation({
        menuItems: listed,
        eligibility: confirmedEligibility([
          offering(extracted.name, extracted.price),
        ]),
      }),
    );
  for (const [stored, listed] of [
    [item("돼지한판 무한리필 유아", 9900), item("유아(4세~9세) 돼지", 9900)],
    [item("무한리필 삼겹+목살", 16900), item("무한리필 삼겹+목살", 16900)],
    [item("미취학 아동 이용요금", 5900), item("미취학 아동 이용요금", 5900)],
  ]) {
    const held = menuDecision(stored, [extracted, listed]);
    assert.deepEqual(held.fields.refill_items, {
      status: "hold",
      reason: "refill-offering-still-listed-existing-preserved",
    });
    assert.equal(Object.hasOwn(held.updates, "refill_items"), false);
    // Once the page itself stops listing the price, the removal is genuine.
    assert.equal(
      menuDecision(stored, [extracted]).updates.refill_items?.length,
      1,
    );
  }
  const side = item("눈꽃치즈", 4500);
  assert.equal(
    menuDecision(side, [extracted, side]).updates.refill_items?.length,
    1,
  );
});

test("the same building keeps stored address details while a real move still updates", () => {
  const stored = "서울특별시 강남구 테헤란로 10, 7층 701호 (역삼동, 맛집빌딩)";
  const same = decision(
    row({ address: stored }),
    observation({ address: "서울 강남구 테헤란로 10" }),
  );
  assert.deepEqual(same.fields.address, {
    status: "hold",
    reason: "same-building-address-detail-preserved",
  });
  assert.equal(Object.hasOwn(same.updates, "address"), false);
  const moved = "서울 강남구 테헤란로 12 (역삼동)";
  assert.equal(
    decision(row({ address: stored }), observation({ address: moved })).updates
      .address,
    moved,
  );
});

test("ordinary priced menus cannot imply unlimited-refill eligibility", () => {
  for (const eligibility of [
    undefined,
    { status: "verified", scope: "all-menu" },
    { status: "unknown", scope: "main_meal" },
    { status: "confirmed", scope: "main_meal" },
    confirmedEligibility([]),
  ]) {
    const result = decision(row(), observation({ eligibility }));
    assert.equal(Object.hasOwn(result.updates, "refill_items"), false);
    assert.equal(result.fields.refill_items.status, "hold");
  }
  const source = observation({
    menuItems: [{ name: "무한리필이라는 이름도 근거 아님", price: "12,000원" }],
  });
  assert.equal(
    Object.hasOwn(decision(row(), source).updates, "refill_items"),
    false,
  );
});

test("side-refill, missing scopes and missing evidence never appear under the main-meal refill heading", () => {
  for (const eligibility of [
    confirmedEligibility([offering()], "side_refill"),
    confirmedEligibility([offering()], "unknown"),
    confirmedEligibility([
      offering("반찬", "1000원", { scope: "side_refill" }),
    ]),
    confirmedEligibility([
      offering(),
      offering("반찬", "1000원", { scope: "side_refill" }),
    ]),
    confirmedEligibility([offering("메뉴", "1000원", { scope: undefined })]),
    confirmedEligibility([offering("메뉴", "1000원", { evidenceText: " " })]),
    confirmedEligibility([
      offering("메뉴", "1000원", { evidenceText: undefined }),
    ]),
  ]) {
    const result = decision(row(), observation({ eligibility }));
    assert.equal(Object.hasOwn(result.updates, "refill_items"), false);
    assert.equal(result.fields.refill_items.status, "hold");
  }
});

test("empty or any malformed confirmed offerings preserve the complete previous menu", () => {
  const malformed: unknown[] = [
    undefined,
    [],
    null,
    "[]",
    [null],
    [offering("", "1000원")],
    [offering("메뉴", "변동", { price_numeric: 0 })],
    [offering("메뉴", "문의")],
    [offering("메뉴", "12,00원")],
    [offering("메뉴", "-1원")],
    [offering("메뉴", "1000원", { price_numeric: Infinity })],
    [offering("메뉴", "1000원", { price_numeric: NaN })],
    [offering("메뉴", "1000원", { price_numeric: 999 })],
    [offering("좋은 메뉴", "1000원"), offering("모르는 메뉴", "시가")],
  ];
  for (const offerings of malformed) {
    const result = decision(
      row(),
      observation({
        eligibility: confirmedEligibility(offerings),
      }),
    );
    assert.equal(
      result.status,
      "update",
      "other verified fields can still update",
    );
    assert.equal(result.fields.refill_items.status, "hold");
    assert.equal(Object.hasOwn(result.updates, "refill_items"), false);
  }
});

test("untrusted menu strings remain literal text and cannot execute or escape the update allowlist", () => {
  const attack =
    '<img src=x onerror="globalThis.compromised=true"><script>throw 1</script>';
  const source = observation({
    menuItems: [{ name: attack, price: "12000원" }],
    eligibility: confirmedEligibility([offering(attack, "12000원")]),
  });
  Object.assign(source, {
    image_urls: [],
    naver_rating: 0,
    nameUpdate: "공격",
  });
  const result = decision(row(), source);
  assert.equal(result.updates.refill_items?.[0].name, attack);
  assert.equal((globalThis as Record<string, unknown>).compromised, undefined);
  assert.equal(Object.hasOwn(result.updates, "image_urls"), false);
  assert.equal(Object.hasOwn(result.updates, "naver_rating"), false);
  assert.equal(Object.hasOwn(result.updates, "name"), false);
});

test("dated/partial/unsupported hours are preserved rather than made evergreen", () => {
  for (const openHours of [
    "10월 25일 일요일 11:00-22:00",
    "2026-10-25 (일) 11:00-22:00",
    "10/25(일) 11:00-22:00",
    "오늘 11:00-22:00",
    "월: 11:00-22:00",
    "매일 25:00-26:00",
    "매일 24:00-01:00",
    "매일 24:00-24:00",
    "매일 00:00-24:01",
    "매일 11:00-11:00",
    "매일 11:00-22:00 공휴일 휴무",
  ]) {
    const result = decision(
      row(),
      observation({ openHours, breakTime: "15:00-17:00" }),
    );
    assert.equal(Object.hasOwn(result.updates, "business_hours"), false);
    assert.equal(Object.hasOwn(result.updates, "hours_verified_at"), false);
    assert.equal(result.fields.business_hours.status, "hold");
  }
});

function openWeek(
  period: { start: string; end: string },
  breaks: { start: string; end: string }[] = [],
) {
  return {
    days: Array.from({ length: 7 }, () => ({
      status: "open" as const,
      periods: [period],
      breaks,
      lastOrder: null,
    })),
    note: null,
  };
}

test("explicit recurring daily/full-week hours become structured business hours", () => {
  const result = decision(
    row(),
    observation({
      openHours: "매일 11:00 ~ 22:00",
      breakTime: "매일 15:00-17:00",
    }),
  );
  assert.deepEqual(
    result.updates.business_hours,
    openWeek({ start: "11:00", end: "22:00" }, [
      { start: "15:00", end: "17:00" },
    ]),
  );
  assert.equal(result.updates.hours_verified_at, now);
  assert.deepEqual(
    decision(row(), observation({ openHours: "매일 00:00-24:00" })).updates
      .business_hours,
    openWeek({ start: "00:00", end: "24:00" }),
  );
  const weekly = ["월", "화", "수", "목", "금", "토", "일"]
    .map((day, index) => `${day}: ${index === 6 ? "12:00" : "00:00"}-24:00`)
    .join("\n");
  const days = decision(row(), observation({ openHours: weekly })).updates
    .business_hours!.days;
  assert.deepEqual(days[0], openWeek({ start: "00:00", end: "24:00" }).days[0]);
  assert.deepEqual(days[6], openWeek({ start: "12:00", end: "24:00" }).days[6]);
  assert.equal(
    Object.hasOwn(
      decision(row(), observation({ openHours: `${weekly}\n월: 11:00-22:00` }))
        .updates,
      "business_hours",
    ),
    false,
  );
});

test("a matching observation only advances hours_verified_at", () => {
  const stored = openWeek({ start: "11:00", end: "22:00" });
  const result = decision(
    row({
      business_hours: stored,
      hours_verified_at: "2025-01-01T00:00:00+00:00",
    }),
    observation({ openHours: "매일 11:00-22:00" }),
  );
  assert.equal(result.fields.business_hours.status, "unchanged");
  assert.equal(Object.hasOwn(result.updates, "business_hours"), false);
  assert.equal(result.updates.hours_verified_at, now);
  const later = decision(
    row({
      business_hours: stored,
      hours_verified_at: "2099-01-01T00:00:00+00:00",
    }),
    observation({ openHours: "매일 11:00-22:00" }),
  );
  assert.equal(later.fields.hours_verified_at.status, "unchanged");
  assert.equal(Object.hasOwn(later.updates, "hours_verified_at"), false);
});

test("changed hours never drop reviewed breaks, last order, labels or notes", () => {
  const base = openWeek({ start: "11:00", end: "22:00" });
  for (const stored of [
    { ...base, note: "공휴일 휴무" },
    { ...base, days: base.days.map((day) => ({ ...day, lastOrder: "21:00" })) },
    openWeek({ start: "11:00", end: "22:00" }, [
      { start: "15:00", end: "17:00" },
    ]),
    {
      ...base,
      days: base.days.map((day) => ({
        ...day,
        periods: [{ start: "11:00", end: "22:00", label: "점심" }],
      })),
    },
  ]) {
    const result = decision(
      row({ business_hours: stored }),
      observation({ openHours: "매일 10:00-23:00" }),
    );
    assert.equal(
      result.fields.business_hours.reason,
      "changed-hours-would-drop-reviewed-details",
    );
    assert.equal(Object.hasOwn(result.updates, "business_hours"), false);
    assert.equal(Object.hasOwn(result.updates, "hours_verified_at"), false);
  }
  // An observed break that replaces the stored one is a full observation.
  const replaced = decision(
    row({
      business_hours: openWeek({ start: "11:00", end: "22:00" }, [
        { start: "15:00", end: "17:00" },
      ]),
    }),
    observation({
      openHours: "매일 10:00-23:00",
      breakTime: "매일 15:00-16:00",
    }),
  );
  assert.deepEqual(
    replaced.updates.business_hours,
    openWeek({ start: "10:00", end: "23:00" }, [
      { start: "15:00", end: "16:00" },
    ]),
  );
});

test("invalid stored hours and breaks outside the opening are held", () => {
  assert.equal(
    decision(
      row({ business_hours: { days: [] } }),
      observation({ openHours: "매일 11:00-22:00" }),
    ).fields.business_hours.reason,
    "stored-business-hours-invalid",
  );
  assert.equal(
    decision(
      row(),
      observation({
        openHours: "매일 11:00-22:00",
        breakTime: "매일 09:00-10:00",
      }),
    ).fields.business_hours.reason,
    "observed-break-outside-opening",
  );
  assert.equal(
    decision(
      row(),
      observation({
        openHours: "매일 11:00-22:00",
        breakTime: "오늘 15:00-16:00",
      }),
    ).fields.business_hours.reason,
    "break-dated-or-exception-hours-not-recurring",
  );
});

test("date-labelled seven-day observations cannot become an evergreen weekly schedule", () => {
  const openHours = [
    "오늘 10월 25일 일요일: 00:00-24:00",
    "10월 26일 월요일: 00:00-24:00",
    "10월 27일 화요일: 00:00-24:00",
    "10월 28일 수요일: 00:00-24:00",
    "10월 29일 목요일: 00:00-24:00",
    "10월 30일 금요일: 00:00-24:00",
    "10월 31일 토요일: 00:00-24:00",
  ].join("\n");
  const result = decision(row(), observation({ openHours }));
  assert.equal(Object.hasOwn(result.updates, "business_hours"), false);
  assert.equal(
    result.fields.business_hours.reason,
    "dated-or-exception-hours-not-recurring",
  );
});

test("missing, zero, nonfinite, out-of-Seoul and moved coordinates hold only coordinate fields", () => {
  for (const [lat, lng] of [
    [undefined, undefined],
    [null, null],
    [0, 0],
    [NaN, 127],
    [37.5, Infinity],
    [38, 127],
    [37.5, 128],
    [37.502, 127],
  ] as const) {
    const result = decision(row(), observation({ lat, lng }));
    assert.equal(result.status, "update");
    assert.equal(result.fields.address.status, "update");
    for (const field of [
      "position_lat",
      "position_lng",
      "position_x",
      "position_y",
      "geom",
    ] as const) {
      assert.equal(result.fields[field].status, "hold");
      assert.equal(Object.hasOwn(result.updates, field), false);
    }
  }
  assert.equal(
    decision(row({ position_lat: null })).fields.position_lat.reason,
    "current-coordinates-cannot-bound-movement",
  );
});

test("100m distance gate uses unrounded distance, not a rounded near-boundary measurement", () => {
  const latitudeFor = (meters: number) =>
    37.5 + (meters / 6_371_000) * (180 / Math.PI);
  const within = decision(
    row(),
    observation({ lat: latitudeFor(99.999), lng: 127 }),
  );
  assert.equal(within.fields.position_lat.status, "update");
  const beyond = decision(
    row(),
    observation({ lat: latitudeFor(100.001), lng: 127 }),
  );
  assert.equal(beyond.fields.position_lat.status, "hold");
  assert.ok(beyond.coordinateDistanceMeters! > 100);
});

test("coordinates, coordinate mirrors and geom all come directly from the same observed point", () => {
  const result = decision();
  assert.equal(result.updates.position_lat, 37.5001);
  assert.equal(result.updates.position_lng, 127.0001);
  assert.equal(result.updates.position_x, 127.0001);
  assert.equal(result.updates.position_y, 37.5001);
  assert.equal(result.updates.geom, "SRID=4326;POINT(127.0001 37.5001)");
});

test("identical verified fields produce a hold/no-op instead of timestamp-only writes", () => {
  const source = observation({
    address: row().address + " 10",
    lat: 37.5,
    lng: 127,
  });
  const first = decision(row(), source);
  const current = row({ ...first.updates, geom: point(127, 37.5) });
  const result = decision(current, source);
  assert.equal(result.status, "hold");
  assert.equal(result.reason, "no-safe-field-changes");
  assert.deepEqual(result.updates, {});
  const geoJsonCurrent = { ...current, geom: geoPoint(127, 37.5) };
  assert.deepEqual(decision(geoJsonCurrent, source).updates, {});
});

test("read-back verifies EWKB endian, SRID, point and numeric tolerance", () => {
  const before = row();
  const updates = decision().updates;
  for (const little of [true, false]) {
    const after = row({
      ...updates,
      updated_at: now,
      position_lat: updates.position_lat! + 1e-12,
      geom: point(updates.position_lng!, updates.position_lat!, 4326, little),
    });
    assert.equal(
      verifyStoreRefreshResult(before, updates, after, now).valid,
      true,
    );
  }
  for (const geom of [
    point(127.0001, 37.5001, 3857),
    point(127.0001, 37.51),
    "bad",
    "SRID=4326;POINT(127.0001 37.5001)",
  ]) {
    const after = row({ ...updates, updated_at: now, geom });
    assert.ok(
      verifyStoreRefreshResult(before, updates, after, now).mismatches.includes(
        "geom",
      ),
    );
  }
  const after = row({
    ...updates,
    updated_at: now,
    position_lat: 37.6,
    geom: point(127.0001, 37.5001),
  });
  assert.ok(
    verifyStoreRefreshResult(before, updates, after, now).mismatches.includes(
      "position_lat",
    ),
  );
});

test("read-back accepts explicitly referenced two-dimensional GeoJSON Point and rounded numeric columns", () => {
  const before = row();
  const updates = {
    position_lat: 37.53792796173072,
    position_lng: 127.13677717620435,
    position_x: 127.13677717620435,
    position_y: 37.53792796173072,
    geom: "SRID=4326;POINT(127.13677717620435 37.53792796173072)",
  };
  const after = row({
    ...updates,
    position_lat: 37.5379279617307,
    position_lng: 127.136777176204,
    position_x: 127.136777176204,
    position_y: 37.5379279617307,
    geom: geoPoint(updates.position_lng, updates.position_lat),
    updated_at: now,
  });
  assert.equal(
    verifyStoreRefreshResult(before, updates, after, now).valid,
    true,
  );
});

test("GeoJSON verification rejects absent/wrong CRS, non-Point, extra dimensions and nonfinite/non-numeric coordinates", () => {
  const before = row();
  const updates = decision().updates;
  const valid = geoPoint(updates.position_lng!, updates.position_lat!);
  for (const geom of [
    { type: "Point", coordinates: valid.coordinates },
    { ...valid, crs: null },
    { ...valid, crs: { type: "name", properties: { name: "EPSG:3857" } } },
    { ...valid, crs: { type: "other", properties: { name: "EPSG:4326" } } },
    { ...valid, crs: { type: "name", properties: {} } },
    { ...valid, type: "LineString" },
    ...[
      [],
      [127.0001],
      [127.0001, 37.5001, 0],
      ["127.0001", 37.5001],
      [127.0001, NaN],
      [Infinity, 37.5001],
      [37.5001, 127.0001],
      [127.0001, 37.6],
    ].map((coordinates) => ({ ...valid, coordinates })),
  ]) {
    const result = verifyStoreRefreshResult(
      before,
      updates,
      row({ ...updates, geom, updated_at: now }),
      now,
    );
    assert.ok(result.mismatches.includes("geom"));
  }
});

test("full-row verification preserves ratings/photos/name/unknown fields and narrowly allows trigger ID invalidation", () => {
  const before = row({ custom_field: { nested: [1, "keep"] } });
  const updates = { address: "서울 강남구 테헤란로 10" };
  const after = {
    ...structuredClone(before),
    ...updates,
    updated_at: now,
    naver_place_id: null,
    kakao_place_id: null,
  };
  const pass = verifyStoreRefreshResult(before, updates, after, now);
  assert.equal(pass.valid, true);
  assert.deepEqual(pass.invalidatedPlaceIds, [
    "naver_place_id",
    "kakao_place_id",
  ]);
  for (const patch of [
    { image_urls: [] },
    { naver_rating: 4.4 },
    { name: "변경" },
    { phone_number: null },
    { custom_field: null },
    { kakao_place_id: "789" },
    { updated_at: "2026-10-24T12:00:00Z" },
  ]) {
    assert.equal(
      verifyStoreRefreshResult(before, updates, { ...after, ...patch }, now)
        .valid,
      false,
    );
  }
  assert.equal(
    verifyStoreRefreshResult(
      before,
      {},
      { ...before, updated_at: now, naver_place_id: null },
      now,
    ).valid,
    false,
    "menu-only/no identity changes must not invalidate links",
  );
});

test("full-row verification names every column that is lost, added, or not written as requested", () => {
  const before = row();
  const updates = {
    address: "서울 강남구 테헤란로 10",
    phone_number: "02-9876-5432",
  };
  const after: StoreRefreshRow = {
    ...structuredClone(before),
    ...updates,
    updated_at: now,
    naver_place_id: null,
    kakao_place_id: null,
  };
  const mismatches = (patched: StoreRefreshRow) =>
    verifyStoreRefreshResult(before, updates, patched, now).mismatches;
  assert.deepEqual(mismatches(after), []);
  for (const field of Object.keys(before)) {
    const missing = { ...after };
    delete missing[field];
    assert.deepEqual(mismatches(missing), [field]);
  }
  assert.deepEqual(mismatches({ ...after, unexpected_column: true }), [
    "unexpected_column",
  ]);
  for (const field of Object.keys(updates)) {
    assert.deepEqual(mismatches({ ...after, [field]: before[field] }), [field]);
  }
  for (const updated_at of [before.updated_at, "invalid"]) {
    assert.deepEqual(mismatches({ ...after, updated_at }), ["updated_at"]);
  }
});

test("place links may be cleared only when the address or phone really changes", () => {
  const before = row();
  const verify = (current: StoreRefreshRow, updates: StoreRefreshUpdates) =>
    verifyStoreRefreshResult(
      current,
      updates,
      {
        ...structuredClone(current),
        ...updates,
        updated_at: now,
        naver_place_id: null,
        kakao_place_id: null,
      },
      now,
    );
  assert.deepEqual(verify(before, { phone_number: "02-9876-5432" }), {
    valid: true,
    mismatches: [],
    invalidatedPlaceIds: ["naver_place_id", "kakao_place_id"],
  });
  assert.deepEqual(verify(before, { address: before.address }).mismatches, [
    "naver_place_id",
    "kakao_place_id",
  ]);
  assert.deepEqual(
    verify(
      { ...before, naver_place_id: null, kakao_place_id: null },
      { address: "서울 강남구 테헤란로 10" },
    ),
    { valid: true, mismatches: [], invalidatedPlaceIds: [] },
  );
});

function parseJsonbArrayFilter(filter: string): unknown[] {
  assert.ok(filter.startsWith("eq.{") && filter.endsWith("}"));
  const literal = filter.slice(3);
  const values: unknown[] = [];
  let index = 1;
  while (index < literal.length - 1) {
    assert.equal(literal[index++], '"');
    let value = "";
    let closed = false;
    while (index < literal.length - 1) {
      const char = literal[index++];
      if (char === "\\") {
        assert.ok(index < literal.length - 1);
        value += literal[index++];
      } else if (char === '"') {
        closed = true;
        break;
      } else {
        value += char;
      }
    }
    assert.equal(closed, true);
    values.push(JSON.parse(value));
    if (index < literal.length - 1) {
      assert.equal(literal[index++], ",");
      assert.ok(index < literal.length - 1);
    }
  }
  assert.equal(index, literal.length - 1);
  return values;
}

async function runCli(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "scripts/apply-store-refresh.ts", ...args],
      { env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(Error("CLI fixture timeout"));
    }, 30_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

for (const mode of [
  "dry-run",
  "apply",
  "geojson-apply",
  "coordinate-roundtrip",
  "coordinate-conflict",
  "conflict",
  "write-failure",
  "verification-failure",
  "resume-fresh",
  "resume-unverified",
  "no-service-role",
  "incomplete-snapshot",
  "backup-failure",
] as const) {
  test(`CLI ${mode}: paginated all-store snapshot, backup, CAS, checkpoints and safe failure behavior`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "refill-store-refresh-"));
    const reportPath =
      mode === "backup-failure"
        ? join(dir, "blocked", "report.json")
        : join(dir, "report.json");
    const observationPath = join(dir, "observations.json");
    const mappingPath = join(dir, "mapping.json");
    if (mode === "backup-failure") {
      await writeFile(join(dir, "blocked"), "not a directory");
    }
    const stores = Array.from(
      { length: mode === "incomplete-snapshot" ? 438 : 439 },
      (_, index) =>
        row({
          id: 1848 + index,
          phone_number: index === 1 ? null : "02-1234-5678",
          position_lat: index === 1 ? null : 37.5,
          position_lng: index === 1 ? null : 127,
        }),
    );
    const links: StoreSourceMapping = {
      records: stores.map((store, index) => ({
        storeId: store.id,
        status: index < 2 ? "historical_candidate" : "ambiguous",
        candidates: index < 2 ? [{ sourceId: `source-${index + 1}` }] : [],
      })),
    };
    const observations: StoreLiveVerification = {
      records: [
        observation({ observedAt: new Date(Date.now() - 1000).toISOString() }),
        observation({
          sourceId: "source-2",
          observedAt: new Date(Date.now() - 1000).toISOString(),
          lat: null,
          lng: null,
        }),
      ],
    };
    if (mode.startsWith("resume")) {
      links.records[1].status = "ambiguous";
      if (mode === "resume-fresh") {
        observations.records[0].name = "바뀐 업체";
      }
      await writeFile(
        reportPath,
        JSON.stringify({
          version: 1,
          runId: "old-run",
          receipts: [
            {
              storeId: 1848,
              status:
                mode === "resume-unverified" ? "written_unverified" : "planned",
              updates: { name: "FORGED-SAVED-UPDATE", naver_rating: 0 },
            },
          ],
        }),
      );
    }
    await writeFile(observationPath, JSON.stringify(observations));
    await writeFile(mappingPath, JSON.stringify(links));
    const patches: Array<{ url: URL; body: Record<string, unknown> }> = [];
    const offsets: number[] = [];
    let serverFailure: unknown;
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url!, "http://localhost");
        res.setHeader("content-type", "application/json");
        assert.equal(url.pathname, "/rest/v1/stores");
        if (req.method === "GET") {
          const idFilter = url.searchParams.get("id");
          assert.equal(req.headers["x-refill-batch"], undefined);
        assert.equal(req.headers["x-refill-sources"], undefined);
        assert.equal(req.headers["x-refill-note"], undefined);
        if (idFilter) {
            const current = stores.find(
              (store) => `eq.${store.id}` === idFilter,
            );
            assert.ok(current);
            res.end(JSON.stringify(current));
          } else {
            const offset = Number(url.searchParams.get("offset") ?? 0);
            const limit = Number(url.searchParams.get("limit") ?? 200);
            offsets.push(offset);
            res.setHeader(
              "content-range",
              `${offset}-${Math.min(offset + limit, stores.length) - 1}/${stores.length}`,
            );
            res.end(JSON.stringify(stores.slice(offset, offset + limit)));
          }
        } else if (req.method === "PATCH") {
          let raw = "";
          for await (const chunk of req) {
            raw += chunk;
          }
          const body = JSON.parse(raw) as Record<string, unknown>;
          assert.equal(
            Object.hasOwn(body, "refill_items"),
            false,
            "ordinary menuItems must never be published as refill offerings",
          );
          patches.push({ url, body });
          const saved = JSON.parse(await readFile(reportPath, "utf8"));
          const backup = JSON.parse(await readFile(saved.backup, "utf8"));
          assert.equal(
            backup.rows.length,
            439,
            "backup must exist before the first patch",
          );
          const current = stores.find(
            (store) => `eq.${store.id}` === url.searchParams.get("id"),
          );
          assert.ok(current);
          for (const field of [
            "name",
            "address",
            "phone_number",
            "updated_at",
          ]) {
            assert.equal(
              url.searchParams.get(field),
              current[field] === null ? "is.null" : `eq.${current[field]}`,
            );
          }
          for (const field of ["position_lat", "position_lng"] as const) {
            const coordinate: number | null = current[field];
            assert.deepEqual(
              url.searchParams.getAll(field),
              coordinate === null
                ? ["is.null"]
                : [`gte.${coordinate - 1e-10}`, `lte.${coordinate + 1e-10}`],
            );
          }
          if (
            current.id === 1848 &&
            ["coordinate-roundtrip", "coordinate-conflict"].includes(mode)
          ) {
            // Simulate float8 precision hidden by JSON, or a larger concurrent edit.
            current.position_lat =
              current.position_lat! +
              (mode === "coordinate-roundtrip" ? 5e-11 : 2e-10);
          }
          const coordinatesMatch = (
            ["position_lat", "position_lng"] as const
          ).every((field) => {
            const bounds = url.searchParams.getAll(field);
            if (current[field] === null) {
              return bounds.length === 1 && bounds[0] === "is.null";
            }
            const lower = Number(
              bounds.find((value) => value.startsWith("gte."))?.slice(4),
            );
            const upper = Number(
              bounds.find((value) => value.startsWith("lte."))?.slice(4),
            );
            return (
              Number.isFinite(lower) &&
              Number.isFinite(upper) &&
              current[field]! >= lower &&
              current[field]! <= upper
            );
          });
          assert.ok(
            saved.receipts.some(
              (receipt: { storeId: number; status: string }) =>
                receipt.storeId === current.id &&
                receipt.status === "write_pending",
            ),
          );
          if (mode === "write-failure") {
            res.writeHead(503).end(
              JSON.stringify({
                message: "DO-NOT-LOG-SERVER-SECRET",
                code: "XX000",
              }),
            );
            return;
          }
          if (
            !coordinatesMatch ||
            (mode === "conflict" && current.id === 1848)
          ) {
            res.end("[]");
            return;
          }
          Object.assign(current, body, {
            naver_place_id: null,
            kakao_place_id: null,
          });
          if (typeof body.geom === "string") {
            current.geom =
              mode === "geojson-apply"
                ? geoPoint(
                    body.position_lng as number,
                    body.position_lat as number,
                  )
                : point(
                    body.position_lng as number,
                    body.position_lat as number,
                  );
          }
          if (mode === "verification-failure") {
            current.image_urls = [];
          }
          res.end(JSON.stringify([{ id: current.id }]));
        } else {
          throw Error("Unexpected method");
        }
      } catch (error) {
        serverFailure = error;
        res.writeHead(500).end("{}");
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    try {
      const env = {
        ...process.env,
        NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${address.port}`,
        SUPABASE_SERVICE_ROLE_KEY: "private-fixture-key",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture-anon-key",
      } as NodeJS.ProcessEnv;
      if (mode === "no-service-role") {
        delete env.SUPABASE_SERVICE_ROLE_KEY;
      }
      const args = [
        "--report",
        reportPath,
        "--mapping",
        mappingPath,
        "--observations",
        observationPath,
        "--config-env",
        join(dir, "missing-env"),
      ];
      if (mode !== "dry-run") {
        args.push("--apply");
      }
      if (mode.startsWith("resume")) {
        args.push("--resume");
      }
      const result = await runCli(args, env);
      assert.equal(serverFailure, undefined);
      assert.doesNotMatch(
        result.output,
        /private-fixture-key|fixture-anon-key|DO-NOT-LOG-SERVER-SECRET|FORGED-SAVED-UPDATE/,
      );
      if (mode === "no-service-role") {
        assert.equal(result.code, 1);
        assert.equal(offsets.length, 0);
        assert.equal(patches.length, 0);
        return;
      }
      assert.deepEqual(offsets, [0, 200, 400]);
      if (mode === "incomplete-snapshot" || mode === "backup-failure") {
        assert.equal(result.code, 1);
        assert.equal(patches.length, 0);
        return;
      }
      const serialized = await readFile(reportPath, "utf8");
      assert.doesNotMatch(
        serialized,
        /private-fixture-key|fixture-anon-key|DO-NOT-LOG-SERVER-SECRET|FORGED-SAVED-UPDATE/,
      );
      const saved = JSON.parse(serialized);
      assert.equal(saved.allStoresAccounted, true);
      assert.equal(saved.receipts.length, 439);
      const backup = JSON.parse(await readFile(saved.backup, "utf8"));
      assert.equal(backup.rows.length, 439);
      assert.equal(backup.rows[0].address, row().address);
      if (mode === "dry-run") {
        assert.equal(result.code, 0, result.output);
        assert.equal(patches.length, 0);
        assert.equal(saved.counts.changed, 0);
        assert.equal(saved.counts.planned, 2);
      } else if (mode.startsWith("resume")) {
        assert.equal(
          result.code,
          mode === "resume-unverified" ? 2 : 0,
          result.output,
        );
        assert.equal(patches.length, 0);
        assert.equal(saved.previousRunId, "old-run");
        assert.equal(
          saved.receipts[0].reason,
          mode === "resume-unverified"
            ? "previous-write-unverified-review-required"
            : "current-source-name-mismatch",
        );
      } else if (
        ["apply", "geojson-apply", "coordinate-roundtrip"].includes(mode)
      ) {
        assert.equal(result.code, 0, result.output);
        assert.equal(patches.length, 2);
        assert.equal(saved.phase, "complete");
        assert.equal(saved.counts.changed, 2);
        assert.equal(saved.counts.coordinateUpdated, 1);
        assert.equal(saved.counts.coordinateSkipped, 438);
        assert.equal(saved.counts.placeIdsInvalidated, 4);
        assert.equal(saved.receipts[0].status, "applied");
        assert.equal(saved.receipts[0].after.naver_rating, 4.5);
        assert.deepEqual(saved.receipts[0].after.image_urls, row().image_urls);
      } else if (mode === "conflict" || mode === "coordinate-conflict") {
        assert.equal(result.code, 2, result.output);
        assert.equal(patches.length, 2, "conflicting row is never retried");
        assert.equal(saved.counts.conflicts, 1);
        assert.equal(saved.counts.changed, 1);
      } else {
        assert.equal(result.code, 1, result.output);
        assert.equal(
          patches.length,
          1,
          "unexpected failure aborts subsequent writes without retries",
        );
        assert.equal(saved.phase, "aborted");
        assert.equal(saved.counts.changed, 0);
        assert.equal(saved.counts.unverified, 1);
        assert.equal(saved.receipts[1].status, "planned");
      }
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test("CLI approved-plan gate rejects drift and invalid approvals before PATCH", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "refill-store-refresh-approval-"));
  const approvalPath = join(dir, "approved.json");
  const observationPath = join(dir, "observations.json");
  const mappingPath = join(dir, "mapping.json");
  const originalStores = Array.from({ length: 462 }, (_, index) =>
    row({
      id: 1848 + index,
      status: "active",
      business_hours: openWeek({ start: "11:00", end: "22:00" }),
    }),
  );
  const originalMapping = mapping();
  const originalObservations: StoreLiveVerification = {
    records: [
      observation({
        observedAt: new Date(Date.now() - 1000).toISOString(),
        lat: null,
        lng: null,
        openHours: "매일 11:00-22:00",
        eligibility: confirmedEligibility([offering()]),
      }),
    ],
  };
  let stores = structuredClone(originalStores);
  let activeReportPath = approvalPath;
  const patches: Array<Record<string, unknown>> = [];
  let snapshotReads = 0;
  let serverFailure: unknown;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url!, "http://localhost");
      res.setHeader("content-type", "application/json");
      assert.equal(url.pathname, "/rest/v1/stores");
      if (req.method === "GET") {
        const idFilter = url.searchParams.get("id");
        assert.equal(req.headers["x-refill-batch"], undefined);
        assert.equal(req.headers["x-refill-sources"], undefined);
        assert.equal(req.headers["x-refill-note"], undefined);
        if (idFilter) {
          const current = stores.find((store) => `eq.${store.id}` === idFilter);
          assert.ok(current);
          res.end(JSON.stringify(current));
        } else {
          snapshotReads++;
          const offset = Number(url.searchParams.get("offset") ?? 0);
          const limit = Number(url.searchParams.get("limit") ?? 200);
          res.setHeader(
            "content-range",
            `${offset}-${Math.min(offset + limit, stores.length) - 1}/${stores.length}`,
          );
          res.end(JSON.stringify(stores.slice(offset, offset + limit)));
        }
      } else if (req.method === "PATCH") {
        let raw = "";
        for await (const chunk of req) {
          raw += chunk;
        }
        const body = JSON.parse(raw) as Record<string, unknown>;
        patches.push(body);
        const saved = JSON.parse(await readFile(activeReportPath, "utf8"));
        const backup = JSON.parse(await readFile(saved.backup, "utf8"));
        assert.equal(backup.rows.length, 462);
        assert.equal(backup.mode, "apply");
        assert.equal(saved.receipts[0].status, "write_pending");
        const current = stores.find(
          (store) => `eq.${store.id}` === url.searchParams.get("id"),
        );
        assert.ok(current);
        for (const field of ["name", "address", "phone_number", "updated_at"]) {
          assert.equal(url.searchParams.get(field), `eq.${current[field]}`);
        }
        for (const field of ["position_lat", "position_lng"] as const) {
          assert.deepEqual(url.searchParams.getAll(field), [
            `gte.${current[field]! - 1e-10}`,
            `lte.${current[field]! + 1e-10}`,
          ]);
        }
        assert.deepEqual(
          parseJsonbArrayFilter(url.searchParams.get("refill_items")!),
          current.refill_items,
        );
        for (const field of [
          "business_hours",
          "hours_verified_at",
          "position_x",
          "position_y",
        ]) {
          assert.equal(url.searchParams.has(field), Object.hasOwn(body, field));
        }
        Object.assign(current, body, {
          naver_place_id: null,
          kakao_place_id: null,
        });
        if (typeof body.geom === "string") {
          current.geom = point(
            body.position_lng as number,
            body.position_lat as number,
          );
        }
        res.end(JSON.stringify([{ id: current.id }]));
      } else {
        throw Error("Unexpected method");
      }
    } catch (error) {
      serverFailure = error;
      res.writeHead(500).end("{}");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${address.port}`,
    SUPABASE_SERVICE_ROLE_KEY: "private-approval-fixture-key",
  };
  const inputArgs = [
    "--mapping",
    mappingPath,
    "--observations",
    observationPath,
    "--config-env",
    join(dir, "missing-env"),
  ];
  try {
    await writeFile(mappingPath, JSON.stringify(originalMapping));
    await writeFile(observationPath, JSON.stringify(originalObservations));
    const dryRun = await runCli([...inputArgs, "--report", approvalPath], env);
    assert.equal(serverFailure, undefined);
    assert.equal(dryRun.code, 0, dryRun.output);
    assert.equal(patches.length, 0);
    const baselineReport = JSON.parse(await readFile(approvalPath, "utf8"));
    const backupPath = baselineReport.backup as string;
    const baselineBackup = JSON.parse(await readFile(backupPath, "utf8"));
    assert.equal(baselineReport.counts.planned, 1);

    for (const mode of [
      "exact",
      "row-name-drift",
      "row-normalized-name-drift",
      "row-status-drift",
      "row-extra-field-drift",
      "scope-expansion",
      "scope-reduction",
      "mapping-mismatch",
      "observations-mismatch",
      "observation-status-drift",
      "observation-name-drift",
      "invalid-json",
      "wrong-mode",
      "wrong-phase",
      "unaccounted",
      "stale",
      "future",
      "invalid-time",
      "backup-run-mismatch",
      "backup-path-mismatch",
      "backup-mode-mismatch",
      "backup-plan-mismatch",
      "receipt-update-mismatch",
      "receipt-source-mismatch",
      "receipt-time-mismatch",
      "duplicate-receipt",
      "missing-receipt",
      "missing-backup",
      "missing-approval",
      "empty-approval",
      "same-report",
      "output-is-approved-backup",
    ] as const) {
      await t.test(mode, async () => {
        stores = structuredClone(originalStores);
        patches.length = 0;
        snapshotReads = 0;
        serverFailure = undefined;
        const approved = structuredClone(baselineReport);
        const backup = structuredClone(baselineBackup);
        const links = structuredClone(originalMapping);
        const observations = structuredClone(originalObservations);
        activeReportPath =
          mode === "same-report"
            ? approvalPath
            : mode === "output-is-approved-backup"
              ? backupPath
              : join(dir, `${mode}.json`);
        let expectedError = "approved-plan-invalid";
        switch (mode) {
          case "row-name-drift":
            stores[0].name = "다른 업체";
            break;
          case "row-normalized-name-drift":
            stores[0].name = "맛집  강남점";
            break;
          case "row-status-drift":
            stores[0].status = "inactive";
            break;
          case "row-extra-field-drift":
            stores[0].new_column = { value: "concurrent change" };
            break;
          case "scope-expansion":
            stores[0].business_hours = openWeek({
              start: "10:00",
              end: "23:00",
            });
            assert.equal(
              Object.hasOwn(approved.receipts[0].updates, "business_hours"),
              false,
            );
            assert.equal(
              Object.hasOwn(
                buildStoreRefreshPlan(stores, links, observations).rows[0]
                  .updates,
                "business_hours",
              ),
              true,
            );
            break;
          case "scope-reduction":
            stores[0].address = observations.records[0].address!;
            assert.equal(
              Object.hasOwn(
                buildStoreRefreshPlan(stores, links, observations).rows[0]
                  .updates,
                "address",
              ),
              false,
            );
            break;
          case "mapping-mismatch":
            links.records[0].candidates[0].sourceId = "other-source";
            expectedError = "approved-plan-inputs-mismatch";
            break;
          case "observations-mismatch":
            observations.records[0].openHours = "매일 10:00-23:00";
            expectedError = "approved-plan-inputs-mismatch";
            break;
          case "observation-status-drift":
            observations.records[0].status = "source_unavailable";
            expectedError = "approved-plan-inputs-mismatch";
            break;
          case "observation-name-drift":
            observations.records[0].name = "다른 업체";
            expectedError = "approved-plan-inputs-mismatch";
            break;
          case "invalid-json":
          case "missing-approval":
          case "empty-approval":
            expectedError = "approved-plan-unavailable";
            break;
          case "wrong-mode":
            approved.mode = "apply";
            break;
          case "wrong-phase":
            approved.phase = "complete";
            break;
          case "unaccounted":
            approved.allStoresAccounted = false;
            break;
          case "stale":
            approved.generatedAt = new Date(
              Date.now() - day - 60_000,
            ).toISOString();
            expectedError = "approved-plan-not-fresh";
            break;
          case "future":
            approved.generatedAt = new Date(Date.now() + 60_000).toISOString();
            expectedError = "approved-plan-not-fresh";
            break;
          case "invalid-time":
            approved.generatedAt = "not-a-timestamp";
            expectedError = "approved-plan-not-fresh";
            break;
          case "backup-run-mismatch":
            backup.runId = "other-run";
            expectedError = "approved-plan-backup-invalid";
            break;
          case "backup-path-mismatch":
            approved.backup = join(dir, "other-run.backup.json");
            expectedError = "approved-plan-backup-mismatch";
            break;
          case "backup-mode-mismatch":
            backup.mode = "apply";
            expectedError = "approved-plan-backup-invalid";
            break;
          case "backup-plan-mismatch":
            backup.plan.rows[0].updates.name = "FORGED-NAME";
            expectedError = "approved-plan-receipts-mismatch";
            break;
          case "receipt-update-mismatch":
            // A bad later receipt must prevent even the valid first row's PATCH.
            approved.receipts[approved.receipts.length - 1].updates = {
              name: "FORGED-NAME",
              naver_rating: 0,
            };
            expectedError = "approved-plan-receipts-mismatch";
            break;
          case "receipt-source-mismatch":
            approved.receipts[0].sourceId = "other-source";
            expectedError = "approved-plan-receipts-mismatch";
            break;
          case "receipt-time-mismatch":
            approved.receipts[0].observedAt = new Date().toISOString();
            expectedError = "approved-plan-receipts-mismatch";
            break;
          case "duplicate-receipt":
            approved.receipts[approved.receipts.length - 1] =
              approved.receipts[0];
            expectedError = "approved-plan-receipts-mismatch";
            break;
          case "missing-receipt":
            approved.receipts.pop();
            expectedError = "approved-plan-backup-invalid";
            break;
          case "missing-backup":
            expectedError = "approved-plan-backup-unavailable";
            break;
          case "same-report":
            expectedError = "approved-plan-must-differ-from-report";
            break;
          case "output-is-approved-backup":
            expectedError = "report-must-not-overwrite-approved-backup";
            break;
        }
        const approvedContent =
          mode === "invalid-json" ? "{" : JSON.stringify(approved);
        await writeFile(approvalPath, approvedContent);
        await writeFile(backupPath, JSON.stringify(backup));
        await writeFile(mappingPath, JSON.stringify(links));
        await writeFile(observationPath, JSON.stringify(observations));
        if (mode === "missing-backup") {
          await rm(backupPath);
        }
        if (mode === "missing-approval") {
          await rm(approvalPath);
        }
        const result = await runCli(
          [
            ...inputArgs,
            "--apply",
            "--approved-plan",
            mode === "empty-approval" ? "" : approvalPath,
            "--report",
            activeReportPath,
          ],
          env,
        );
        assert.equal(serverFailure, undefined);
        assert.doesNotMatch(
          result.output,
          /private-approval-fixture-key|FORGED-NAME/,
        );
        const drift = mode.startsWith("row-") || mode.startsWith("scope-");
        if (mode === "exact" || drift) {
          assert.equal(result.code, drift ? 2 : 0, result.output);
          assert.equal(snapshotReads, 3);
          assert.equal(patches.length, drift ? 0 : 1);
          const saved = JSON.parse(await readFile(activeReportPath, "utf8"));
          assert.equal(saved.approvedRunId, baselineReport.runId);
          assert.equal(saved.allStoresAccounted, true);
          assert.equal(saved.counts.changed, drift ? 0 : 1);
          assert.equal(saved.receipts[0].status, drift ? "held" : "applied");
          assert.equal(
            saved.receipts[0].reason,
            drift
              ? "approval-drift-before-write"
              : "full-row-read-back-verified",
          );
          if (drift) {
            assert.deepEqual(saved.receipts[0].updates, {});
          } else {
            const { updated_at, ...updates } = patches[0];
            assert.equal(typeof updated_at, "string");
            assert.deepEqual(updates, approved.receipts[0].updates);
            assert.equal(saved.receipts[0].after.status, "active");
          }
        } else {
          assert.equal(result.code, 1, result.output);
          assert.match(result.output, new RegExp(expectedError));
          assert.equal(patches.length, 0);
          assert.equal(snapshotReads, 0);
          if (mode === "same-report") {
            assert.equal(await readFile(approvalPath, "utf8"), approvedContent);
          } else if (mode === "output-is-approved-backup") {
            assert.equal(
              await readFile(backupPath, "utf8"),
              JSON.stringify(backup),
            );
          } else {
            await assert.rejects(readFile(activeReportPath), {
              code: "ENOENT",
            });
          }
        }
      });
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI business-field CAS protects concurrent edits without an updated_at trigger", async (t) => {
  const dir = await mkdtemp(
    join(tmpdir(), "refill-store-refresh-business-cas-"),
  );
  const observationPath = join(dir, "observations.json");
  const mappingPath = join(dir, "mapping.json");
  const quotedMenus = [
    { ...oldMenu[0], name: '기존 "정식", {중식} \\ 메뉴\n둘째 줄' },
    '문자열 "메뉴" \\후식, {끝}',
    { text: "\\n literal versus\nnewline" },
    null,
    true,
    10,
  ];
  let stores: StoreRefreshRow[] = [];
  let mode = "";
  let reportPath = "";
  const patches: Array<Record<string, unknown>> = [];
  let serverFailure: unknown;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url!, "http://localhost");
      res.setHeader("content-type", "application/json");
      assert.equal(url.pathname, "/rest/v1/stores");
      if (req.method === "GET") {
        const idFilter = url.searchParams.get("id");
        assert.equal(req.headers["x-refill-batch"], undefined);
        assert.equal(req.headers["x-refill-sources"], undefined);
        assert.equal(req.headers["x-refill-note"], undefined);
        if (idFilter) {
          const current = stores.find((store) => `eq.${store.id}` === idFilter);
          assert.ok(current);
          res.end(JSON.stringify(current));
        } else {
          const offset = Number(url.searchParams.get("offset") ?? 0);
          const limit = Number(url.searchParams.get("limit") ?? 200);
          res.setHeader(
            "content-range",
            `${offset}-${Math.min(offset + limit, stores.length) - 1}/${stores.length}`,
          );
          res.end(JSON.stringify(stores.slice(offset, offset + limit)));
        }
        return;
      }
      assert.equal(req.method, "PATCH");
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
      }
      const body = JSON.parse(raw) as Record<string, unknown>;
      patches.push(body);
      const saved = JSON.parse(await readFile(reportPath, "utf8"));
      const backup = JSON.parse(await readFile(saved.backup, "utf8"));
      assert.equal(
        req.headers["x-refill-batch"],
        `store-refresh:${saved.runId}`,
      );
      const expectedSourceRecord = backup.observations.records.find(
        (record: { sourceId?: string; sourceUrl?: string }) =>
          record.sourceId === saved.receipts[0].sourceId,
      );
      const expectedSource =
        expectedSourceRecord?.sourceUrl ??
        `diningcode:${saved.receipts[0].sourceId}`;
      assert.equal(req.headers["x-refill-sources"], expectedSource);
      assert.equal(typeof req.headers["x-refill-note"], "string");
      const decodedNote = Buffer.from(
        req.headers["x-refill-note"] as string,
        "base64",
      ).toString("utf8");
      assert.match(decodedNote, /^apply-store-refresh \(.+\)$/);
      const before: StoreRefreshRow = backup.rows[0];
      const current = stores[0];
      assert.equal(saved.receipts[0].status, "write_pending");
      assert.equal(url.searchParams.get("id"), `eq.${before.id}`);
      for (const field of ["name", "address", "phone_number", "updated_at"]) {
        assert.equal(
          url.searchParams.get(field),
          before[field] === null ? "is.null" : `eq.${before[field]}`,
        );
      }
      for (const field of [
        "refill_items",
        "business_hours",
        "hours_verified_at",
      ] as const) {
        const filter = url.searchParams.get(field);
        assert.equal(filter !== null, Object.hasOwn(body, field));
        if (Object.hasOwn(body, field)) {
          if (before[field] === null) {
            assert.equal(filter, "is.null");
          } else if (field === "refill_items") {
            assert.deepEqual(
              parseJsonbArrayFilter(filter!),
              before.refill_items,
            );
          } else if (field === "business_hours") {
            assert.deepEqual(
              JSON.parse(filter!.slice(3)),
              before.business_hours,
            );
          } else {
            assert.equal(filter, `eq.${before[field]}`);
          }
        }
      }
      for (const field of [
        "position_lat",
        "position_lng",
        "position_x",
        "position_y",
      ] as const) {
        const guarded =
          field === "position_lat" ||
          field === "position_lng" ||
          Object.hasOwn(body, field);
        assert.deepEqual(
          url.searchParams.getAll(field),
          !guarded
            ? []
            : before[field] === null
              ? ["is.null"]
              : [
                  `gte.${before[field]! - 1e-10}`,
                  `lte.${before[field]! + 1e-10}`,
                ],
        );
      }
      // Simulate another writer after the snapshot without changing updated_at.
      if (mode === "concurrent-menu" || mode === "approved-concurrent-menu") {
        current.refill_items = [{ name: "동시 수정 메뉴" }];
      } else if (
        mode === "concurrent-hours" ||
        mode === "approved-concurrent-hours"
      ) {
        current.business_hours = openWeek({ start: "09:00", end: "21:00" });
      } else if (
        mode === "concurrent-verification" ||
        mode === "approved-concurrent-verification"
      ) {
        current.hours_verified_at = "2025-06-01T00:00:00+00:00";
      } else if (mode === "unrelated-not-overwritten-hours") {
        current.business_hours = openWeek({ start: "09:00", end: "21:00" });
      } else if (mode === "unrelated-image") {
        current.image_urls = ["https://example.com/concurrent.jpg"];
      } else if (
        mode.startsWith("mirror-roundtrip") ||
        mode.startsWith("mirror-conflict")
      ) {
        const field = mode.endsWith("-x") ? "position_x" : "position_y";
        current[field] =
          current[field]! +
          (mode.startsWith("mirror-roundtrip") ? 5e-11 : 2e-10);
      }
      assert.equal(current.updated_at, before.updated_at);
      const businessMatches = (
        ["refill_items", "business_hours", "hours_verified_at"] as const
      ).every((field) => {
        const filter = url.searchParams.get(field);
        if (!filter) {
          return true;
        }
        if (filter === "is.null") {
          return current[field] === null;
        }
        if (field === "business_hours") {
          return isDeepStrictEqual(
            JSON.parse(filter.slice(3)),
            current.business_hours,
          );
        }
        return field === "refill_items"
          ? JSON.stringify(parseJsonbArrayFilter(filter)) ===
              JSON.stringify(current.refill_items)
          : filter === `eq.${current[field]}`;
      });
      const mirrorsMatch = (["position_x", "position_y"] as const).every(
        (field) => {
          const filters = url.searchParams.getAll(field);
          if (!filters.length) {
            return true;
          }
          if (filters[0] === "is.null") {
            return current[field] === null;
          }
          return (
            current[field]! >= Number(filters[0].slice(4)) &&
            current[field]! <= Number(filters[1].slice(4))
          );
        },
      );
      if (!businessMatches || !mirrorsMatch) {
        res.end("[]");
        return;
      }
      Object.assign(current, body, {
        naver_place_id: null,
        kakao_place_id: null,
      });
      if (typeof body.geom === "string") {
        current.geom = point(
          body.position_lng as number,
          body.position_lat as number,
        );
      }
      res.end(JSON.stringify([{ id: current.id }]));
    } catch (error) {
      serverFailure = error;
      res.writeHead(500).end("{}");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${address.port}`,
    SUPABASE_SERVICE_ROLE_KEY: "private-business-cas-fixture-key",
  };
  try {
    for (const scenario of [
      "quoted-jsonb-array",
      "null-business-values",
      "empty-menu",
      "ambiguous-string-menu",
      "malformed-string-menu",
      "missing-menu",
      "concurrent-menu",
      "stored-business-hours",
      "concurrent-hours",
      "concurrent-verification",
      "unrelated-not-overwritten-hours",
      "unrelated-image",
      "mirror-roundtrip-x",
      "mirror-roundtrip-y",
      "mirror-conflict-x",
      "mirror-conflict-y",
      "mirror-null",
      "invalid-mirror",
      "approved-quoted-jsonb-array",
      "approved-concurrent-menu",
      "approved-concurrent-hours",
      "approved-concurrent-verification",
      "approved-coordinate-hold",
      "approved-geom-only-hold",
    ] as const) {
      await t.test(scenario, async () => {
        mode = scenario;
        reportPath = join(dir, `${scenario}.json`);
        patches.length = 0;
        serverFailure = undefined;
        stores = Array.from({ length: 462 }, (_, index) =>
          row({ id: 1848 + index }),
        );
        stores[0].refill_items = structuredClone(quotedMenus);
        const source = observation({
          observedAt: new Date(Date.now() - 1000).toISOString(),
          lat: null,
          lng: null,
          openHours: "매일 11:00-22:00",
          breakTime: "매일 15:00-17:00",
          eligibility: confirmedEligibility([
            offering('새 "무한리필" \\ 정식'),
          ]),
        });
        if (scenario === "null-business-values") {
          Object.assign(stores[0], {
            refill_items: null,
            business_hours: null,
            hours_verified_at: null,
          });
        } else if (scenario === "stored-business-hours") {
          Object.assign(stores[0], {
            business_hours: openWeek({ start: "10:00", end: "21:00" }),
            hours_verified_at: "2025-01-01T00:00:00+00:00",
          });
        } else if (scenario === "empty-menu") {
          stores[0].refill_items = [];
        } else if (scenario === "ambiguous-string-menu") {
          stores[0].refill_items = JSON.stringify(quotedMenus);
        } else if (scenario === "malformed-string-menu") {
          stores[0].refill_items = "{invalid-json";
        } else if (scenario === "missing-menu") {
          delete stores[0].refill_items;
        } else if (scenario === "unrelated-not-overwritten-hours") {
          delete source.openHours;
          delete source.breakTime;
        }
        if (
          scenario.startsWith("mirror-") ||
          scenario === "invalid-mirror" ||
          scenario === "approved-coordinate-hold"
        ) {
          source.lat = 37.5001;
          source.lng = 127.0001;
        }
        if (scenario === "mirror-null") {
          stores[0].position_x = null;
          stores[0].position_y = null;
        } else if (scenario === "invalid-mirror") {
          delete stores[0].position_x;
        } else if (scenario === "approved-geom-only-hold") {
          source.lat = stores[0].position_lat;
          source.lng = stores[0].position_lng;
          stores[0].geom = point(127.00001, 37.50001);
        }
        await writeFile(observationPath, JSON.stringify({ records: [source] }));
        await writeFile(mappingPath, JSON.stringify(mapping()));
        const args = [
          "--mapping",
          mappingPath,
          "--observations",
          observationPath,
          "--config-env",
          join(dir, "missing-env"),
          "--report",
          reportPath,
        ];
        if (scenario.startsWith("approved-")) {
          const dryRun = await runCli(args, env);
          assert.equal(dryRun.code, 0, dryRun.output);
          assert.equal(patches.length, 0);
          const planned = JSON.parse(await readFile(reportPath, "utf8"));
          assert.equal(
            Object.hasOwn(planned.receipts[0].updates, "geom"),
            scenario === "approved-coordinate-hold" ||
              scenario === "approved-geom-only-hold",
          );
          if (scenario === "approved-geom-only-hold") {
            for (const field of [
              "position_lat",
              "position_lng",
              "position_x",
              "position_y",
            ]) {
              assert.equal(
                Object.hasOwn(planned.receipts[0].updates, field),
                false,
              );
            }
          }
          args.push("--approved-plan", reportPath);
          reportPath = join(dir, `${scenario}-apply.json`);
          args[args.indexOf("--report") + 1] = reportPath;
        }
        const result = await runCli([...args, "--apply"], env);
        assert.equal(serverFailure, undefined);
        assert.doesNotMatch(result.output, /private-business-cas-fixture-key/);
        const saved = JSON.parse(await readFile(reportPath, "utf8"));
        const coordinateHold =
          scenario === "approved-coordinate-hold" ||
          scenario === "approved-geom-only-hold";
        const held =
          coordinateHold ||
          scenario.endsWith("string-menu") ||
          scenario === "missing-menu" ||
          scenario === "invalid-mirror";
        const conflict =
          scenario.includes("concurrent-") ||
          scenario.startsWith("mirror-conflict");
        const unrelated = scenario.startsWith("unrelated-");
        assert.equal(
          result.code,
          // A coordinate hold is a safe review item, not a failed apply.
          coordinateHold ? 0 : held || conflict ? 2 : unrelated ? 1 : 0,
          result.output,
        );
        assert.equal(patches.length, held ? 0 : 1);
        assert.equal(
          saved.receipts[0].status,
          held
            ? "held"
            : conflict
              ? "conflict"
              : unrelated
                ? "failed"
                : "applied",
        );
        assert.equal(
          saved.receipts[0].reason,
          held
            ? coordinateHold
              ? "coordinate-cas-review-required"
              : "business-field-cas-review-required"
            : conflict
              ? "compare-and-set-conflict-no-retry"
              : unrelated
                ? "post-write-verification-failed-no-retry"
                : "full-row-read-back-verified",
        );
        if (held) {
          assert.deepEqual(saved.receipts[0].updates, {});
        }
        if (conflict) {
          assert.equal(stores[0].updated_at, "2025-01-01T00:00:00.000Z");
        }
        if (unrelated) {
          assert.ok(
            saved.receipts[0].verificationMismatches.includes(
              scenario === "unrelated-image" ? "image_urls" : "business_hours",
            ),
          );
        }
      });
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(dir, { recursive: true, force: true });
  }
});
