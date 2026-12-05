import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { currentMenu } from "../lib/menu-validity";
import {
  buildNewStoreRegistrationPlan,
  findNewStoreDuplicates,
  verifyNewStoreRegistrationResult,
  type NewStoreObservation,
  type NewStoreRegistrationInput,
  type RegistrationRegistryEvidence,
} from "../lib/new-store-registration";
import type { StoreRefreshRow } from "../lib/store-refresh";

const now = "2026-10-28T12:30:00.000Z";
const observedAt = "2026-10-28T12:00:00.000Z";

function source(index = 0, time = observedAt): NewStoreObservation {
  const sourceId = `source-${index}`;
  return {
    sourceId,
    status: "success",
    observedAt: time,
    name: `새로운샤브 ${index}호점`,
    address: `서울특별시 종로구 종로 ${51 + index} ${index + 1}층`,
    phone: `02-1234-${1000 + index}`,
    lat: 37.5 + index * 0.001,
    lng: 126.9,
    coordinateSource: "public_registry_epsg5174",
    coordinateRegistryId: `registry-${index}`,
    origin: "current_rendered_source",
    menuItems: [{ name: "별도 음료", price: "변동" }],
    openHours: "오늘(수) 영업시간: 11:00 - 22:00; 10월 29일(목) 11:00 - 22:00",
    breakTime: "",
    eligibility: {
      sourceId,
      sourceUrl: `https://www.diningcode.com/profile.php?rid=${sourceId}`,
      observedAt: time,
      status: "confirmed",
      scope: "main_meal",
      currentness: "unverified",
      offerings: [
        {
          name: "평일 성인 샤브 무제한",
          price: "14,900원",
          scope: "main_meal",
          evidenceText: "평일 성인 샤브 무제한 14,900원, 야채와 월남쌈 무제한",
        },
      ],
    },
  };
}

function evidence(
  records: NewStoreObservation[],
): RegistrationRegistryEvidence {
  return {
    observedAt,
    records: records.map((item) => ({
      sourceId: item.sourceId,
      status: "matched",
      registryId: item.coordinateRegistryId,
      coordinates: { lat: item.lat!, lng: item.lng! },
      registryUpdatedAt: "2026-01-01 12:00:00",
    })),
  };
}

function plan(
  records = [source()],
  current: StoreRefreshRow[] = [],
  registry = evidence(records),
  clock: Date | string | number = now,
) {
  return buildNewStoreRegistrationPlan(current, { records }, registry, clock);
}

function currentRow(overrides: Partial<StoreRefreshRow> = {}): StoreRefreshRow {
  return {
    id: 1,
    name: "완전히다른식당",
    address: "서울특별시 강서구 공항대로 1000",
    phone_number: null,
    position_lat: 37.4,
    position_lng: 126.73,
    position_x: 126.73,
    position_y: 37.4,
    updated_at: now,
    original_extra_column: { untouched: true },
    ...overrides,
  };
}

function geoPoint(lng: number, lat: number) {
  return {
    type: "Point",
    crs: { type: "name", properties: { name: "EPSG:4326" } },
    coordinates: [lng, lat],
  };
}

test("pure planner: only explicit eligible offerings become production menus, without mutation", () => {
  const item = source();
  const input = { records: [item] };
  const registry = evidence(input.records);
  const current = [currentRow()];
  const original = structuredClone({ input, registry, current });
  const result = buildNewStoreRegistrationPlan(current, input, registry, now);
  assert.deepEqual({ input, registry, current }, original);
  assert.deepEqual(result.counts, { total: 1, candidates: 1, held: 0 });
  const row = result.rows[0];
  assert.equal(row.status, "candidate");
  assert.deepEqual(row.insert, {
    name: item.name,
    address: item.address,
    phone_number: item.phone,
    position_lat: item.lat,
    position_lng: item.lng,
    position_x: item.lng,
    position_y: item.lat,
    geom: `SRID=4326;POINT(${item.lng} ${item.lat})`,
    refill_items: [
      {
        name: "평일 성인 샤브 무제한",
        type: "",
        order: 0,
        price: "14,900원",
        price_numeric: 14900,
        is_recommended: false,
      },
    ],
    created_at: now,
    updated_at: now,
  });
  assert.equal(row.provenance.sourceId, item.sourceId);
  assert.equal(row.provenance.sourceUrl, item.eligibility!.sourceUrl);
  assert.deepEqual(row.provenance.eligibility, item.eligibility);
  assert.equal(row.provenance.registryId, item.coordinateRegistryId);
  assert.equal(row.provenance.registryUpdatedAt, "2026-01-01 12:00:00");
  assert.equal(row.provenance.publicationCurrentness, "unverified");
});

test("observation age has inclusive 24h boundary, rejects future/invalid/unzoned times", () => {
  const boundary = new Date(Date.parse(now) - 86_400_000).toISOString();
  assert.equal(plan([source(0, boundary)]).rows[0].status, "candidate");
  for (const time of [
    new Date(Date.parse(boundary) - 1).toISOString(),
    new Date(Date.parse(now) + 1).toISOString(),
    "2026-02-30T12:00:00Z",
    "2026-10-28T12:00:00",
    "not-a-time",
    "",
  ]) {
    assert.equal(plan([source(0, time)]).rows[0].status, "hold", time);
  }
  assert.throws(() =>
    plan([source()], [], evidence([source()]), "2026-10-28T12:30:00"),
  );
  assert.throws(() =>
    plan([source()], [], evidence([source()]), new Date(NaN)),
  );
});

test("only the exact 25 Seoul districts with a numbered unambiguous road are accepted", () => {
  const districts = [
    "강남구",
    "강동구",
    "강북구",
    "강서구",
    "관악구",
    "광진구",
    "구로구",
    "금천구",
    "노원구",
    "도봉구",
    "동대문구",
    "동작구",
    "마포구",
    "서대문구",
    "서초구",
    "성동구",
    "성북구",
    "송파구",
    "양천구",
    "영등포구",
    "용산구",
    "은평구",
    "종로구",
    "중구",
    "중랑구",
  ];
  for (const district of districts) {
    const item = source();
    item.address = `서울특별시 ${district} 테스트로12길 12-3, 2층`;
    assert.equal(plan([item]).rows[0].status, "candidate", district);
  }
  for (const address of [
    "서울 종로구 종로 51",
    "서울시 종로구 종로 51",
    "대한민국 서울특별시 종로구 종로 51",
  ]) {
    assert.equal(
      plan([{ ...source(), address }]).rows[0].status,
      "candidate",
      address,
    );
  }
  for (const address of [
    "서울특별시 종로구청 종로 51",
    "서울특별시 판교구 종로 51",
    "경기도 종로구 종로 51",
    "종로구 종로 51",
    "서울특별시 종로구 종로",
    "서울특별시 종로구 관철동 1-1",
    "서울특별시 종로구 종로 51 52",
    "서울특별시 종로구 종로 0",
    "서울특별시 종로구 종로 51, 삼일대로 52",
    "서울특별시 종로구 종로 51, 중구",
    "서울특별시 종로구 종로 51호",
  ]) {
    assert.equal(
      plan([{ ...source(), address }]).rows[0].status,
      "hold",
      address,
    );
  }
});

test("registry must match uniquely by source/ID and exactly equal finite bounded coordinates", () => {
  for (const change of [
    (item: NewStoreObservation) => {
      item.coordinateSource = "inferred";
    },
    (item: NewStoreObservation) => {
      delete item.coordinateRegistryId;
    },
    (item: NewStoreObservation) => {
      item.coordinateRegistryId = "other";
    },
    (item: NewStoreObservation) => {
      item.lat! += 1e-12;
    },
    (item: NewStoreObservation) => {
      item.lng! += 1e-12;
    },
  ]) {
    const item = source();
    const registry = evidence([item]);
    change(item);
    assert.equal(plan([item], [], registry).rows[0].status, "hold");
  }
  for (const status of [
    "unmatched",
    "ambiguous",
    "queried",
    "invalid_coordinates",
  ]) {
    const registry = evidence([source()]);
    registry.records[0].status = status;
    assert.equal(plan([source()], [], registry).rows[0].status, "hold");
  }
  const absent = evidence([]);
  assert.equal(plan([source()], [], absent).rows[0].status, "hold");
  const repeated = evidence([source(), source()]);
  assert.equal(plan([source()], [], repeated).rows[0].status, "hold");
  const sharedRegistry = evidence([source(), source(1)]);
  sharedRegistry.records[1].registryId = sharedRegistry.records[0].registryId;
  assert.equal(plan([source()], [], sharedRegistry).rows[0].status, "hold");
  for (const [lat, lng] of [
    [37.3999, 126.9],
    [37.7201, 126.9],
    [37.5, 126.7299],
    [37.5, 127.2701],
    [NaN, 126.9],
    [Infinity, 126.9],
    [37.5, -Infinity],
  ]) {
    assert.equal(plan([{ ...source(), lat, lng }]).rows[0].status, "hold");
  }
  for (const [lat, lng] of [
    [37.4, 126.73],
    [37.72, 127.27],
  ]) {
    assert.equal(plan([{ ...source(), lat, lng }]).rows[0].status, "candidate");
  }
});

test("source success, nonempty identity/valid phone and bound source provenance are mandatory", () => {
  const invalid: NewStoreObservation[] = [
    { ...source(), status: "parse_failure" },
    { ...source(), name: "  " },
    { ...source(), name: "!!!" },
    { ...source(), phone: null },
    { ...source(), phone: "" },
    { ...source(), phone: "전화 문의" },
    { ...source(), phone: "123" },
    { ...source(), sourceId: " source-0 " },
  ];
  for (const item of invalid) {
    assert.equal(plan([item]).rows[0].status, "hold");
  }
  for (const override of [
    { sourceId: "another-source" },
    { observedAt: now },
    { sourceUrl: "" },
    { sourceUrl: "https://www.diningcode.com/profile.php?rid=another-source" },
  ]) {
    const item = source();
    item.eligibility = { ...item.eligibility!, ...override };
    assert.equal(plan([item]).rows[0].status, "hold");
  }
  const foreignPhone = source();
  foreignPhone.phone = "+82 (2) 1234-1000";
  assert.equal(plan([foreignPhone]).rows[0].status, "candidate");
});

function qooqoo(id: number, name: string, permit: string) {
  const item = source();
  item.sourceId = `qooqoo:${id}`;
  item.origin = "qooqoo_official";
  item.name = name;
  item.coordinateRegistryId = permit;
  item.eligibility = {
    ...item.eligibility!,
    scope: "buffet",
    sourceId: item.sourceId,
    sourceUrl: `https://www.qooqoo.co.kr/bbs/board.php?bo_table=storeship&wr_id=${id}`,
  };
  return item;
}

test("only the five reviewed Qooqoo branch, page and matched permit combinations register", () => {
  const branches = [
    qooqoo(102, "쿠우쿠우 연신내점", "3110000-101-2017-00350"),
    qooqoo(106, "쿠우쿠우 골드 보라매공원점", "3190000-101-2018-00016"),
    qooqoo(158, "쿠우쿠우 골드 강동점", "3240000-101-2023-00482"),
    qooqoo(157, "쿠우쿠우 노원점", "3100000-101-2023-00314"),
    qooqoo(99, "쿠우쿠우 송파점", "3230000-101-2017-00731"),
  ];
  for (const branch of branches) {
    assert.equal(plan([branch]).rows[0].status, "candidate", branch.sourceId);
  }
  const [item, other] = branches;
  const url = String(item.eligibility!.sourceUrl);
  // All source IDs (including registry evidence) and the page agree, but
  // the selected page belongs to Boramae, not the Yeonsinnae name/permit.
  for (const bad of [
    { ...item, sourceId: other.sourceId, eligibility: other.eligibility },
    { ...item, name: other.name },
    { ...item, coordinateRegistryId: other.coordinateRegistryId },
    qooqoo(999, item.name!, item.coordinateRegistryId!),
  ]) {
    assert.equal(plan([bad]).rows[0].reason, "source-provenance-missing-or-conflicting");
  }
  for (const [sourceId, origin] of [
    ["unreviewed:102", "current_rendered_source"],
    ["102", "qooqoo_official"],
  ]) {
    const eligibility = {
      ...item.eligibility!, sourceId,
      sourceUrl: `https://www.diningcode.com/profile.php?rid=${encodeURIComponent(sourceId)}`,
    };
    assert.equal(plan([{ ...item, sourceId, origin, eligibility }]).rows[0].status, "hold");
  }
  assert.equal(
    plan([item], [currentRow({ name: item.name })]).rows[0].status,
    "hold",
  );
  for (const bad of [
    url + "#other",
    url.replace("102", "106"),
    url.replace("www.qooqoo.co.kr", "example.com"),
  ]) {
    assert.equal(
      plan([{ ...item, eligibility: { ...item.eligibility!, sourceUrl: bad } }])
        .rows[0].status,
      "hold",
    );
  }
  assert.equal(
    plan([{ ...item, origin: "current_rendered_source" }]).rows[0].status,
    "hold",
  );
});

test("hotel buffet rates cannot be reassociated with another venue or source", () => {
  const item = source();
  Object.assign(item, {
    sourceId: "hotel:aria",
    origin: "hotel_official",
    name: "웨스틴 조선 서울 아리아",
    coordinateRegistryId: "3010000-101-1973-06774",
  });
  item.eligibility = {
    ...item.eligibility!,
    sourceId: item.sourceId,
    scope: "buffet",
    sourceUrl:
      "https://www.josunhotel.com/resve/dining/step0.do?diningCode=003&searchSysCode=TWC",
  };
  assert.equal(plan([item]).rows[0].status, "candidate");
  assert.equal(
    plan([{ ...item, coordinateRegistryId: "other" }]).rows[0].status,
    "hold",
  );
  assert.equal(
    plan([
      {
        ...item,
        eligibility: {
          ...item.eligibility,
          sourceUrl: item.eligibility.sourceUrl + "&other=1",
        },
      },
    ]).rows[0].status,
    "hold",
  );
});

test("a branch menu requires the reviewed place, origin and permit together", () => {
  const item = source();
  Object.assign(item, {
    sourceId: "place:1184859371", name: "두끼 건대점", origin: "branch_menu",
    coordinateRegistryId: "3040000-101-2008-00060",
  });
  item.eligibility = {
    ...item.eligibility!, sourceId: item.sourceId, scope: "buffet",
    sourceUrl: "https://m.place.naver.com/restaurant/1184859371/menu/list",
  };
  assert.equal(plan([item]).rows[0].status, "candidate");
  for (const override of [
    { origin: "hotel_official" }, { name: "두끼 대학로점" },
    { coordinateRegistryId: "3150000-101-2023-00424" },
    { eligibility: { ...item.eligibility, sourceUrl: "https://m.place.naver.com/restaurant/1065014789/menu/list" } },
  ]) {
    assert.equal(plan([{ ...item, ...override }]).rows[0].status, "hold");
  }
});

test("seasonal registration preserves exact operator dates and refuses a foreign price sheet", () => {
  const item = source();
  const url = "https://www.fourseasons.com/seoul/dining/menus/the-market-kitchen-festive/";
  Object.assign(item, { sourceId: "hotel:market-kitchen", origin: "hotel_official",
    name: "포시즌스 호텔 서울 더 마켓 키친", coordinateRegistryId: "3000000-101-2015-00334" });
  const offering = { name: "런치 뷔페", price: "185,000원", scope: "buffet", evidenceText: "평일 성인 런치 185,000원" };
  const tariff = { from: "2026-11-20", until: "2027-01-05", sourceUrl: url };
  item.eligibility = { ...item.eligibility!, sourceId: item.sourceId, sourceUrl: url,
    scope: "buffet", offerings: [{ ...offering, tariff }] };
  const menus = plan([item]).rows[0].insert!.refill_items;
  assert.deepEqual(menus[0].tariff, tariff);
  assert.equal(currentMenu(menus, new Date("2027-01-05T23:59:59+09:00")).refillItems[0]?.price_numeric, 185000);
  assert.deepEqual(currentMenu(menus, new Date("2027-01-06T00:00:00+09:00")).refillItems, []);
  for (const bad of [
    undefined, { from: tariff.from, sourceUrl: url }, { ...tariff, until: "2025-01-05" },
    { ...tariff, from: "2026-11-19" }, { ...tariff, until: "2027-01-06" },
    { ...tariff, sourceUrl: url + "?other=1" },
  ]) {
    item.eligibility.offerings = [{ ...offering, tariff: bad }];
    assert.equal(plan([item]).rows[0].status, "hold");
  }
  for (const [name, from, until] of [
    ["뷔페 주말·공휴일 점심 성인", "2026-12-25", "2026-12-27"],
    ["뷔페 저녁 성인", "2026-12-24", "2026-12-31"],
  ]) {
    const special = { ...offering, name, price: "229,000원", evidenceText: `${name} 229,000원` };
    item.eligibility.offerings = [{ ...special, tariff: { ...tariff, from, until } }];
    assert.equal(plan([item]).rows[0].status, "candidate");
    item.eligibility.offerings = [{ ...special, tariff: { ...tariff, from } }];
    assert.equal(plan([item]).rows[0].status, "hold");
  }
});

test("mixed official pages bound the seasonal sheet, not all prices at the hotel", () => {
  const branches = {
    kings: ["앰배서더 서울 풀만 더 킹스", "3010000-101-1976-06487", "https://grand.ambatel.com/theambassador/seoul/ko/diningView.do?dining_contents_seq=153"],
    spectrum: ["페어몬트 앰배서더 서울 스펙트럼", "3180000-101-2021-00029", "https://fairmont-seoul.com/dining/spectrum/"],
    world: ["롯데호텔 월드 라세느", "3230000-101-1988-07777", "https://app.lottehotel.com/world-hotel/ko/dining/restaurant-la-seine"],
    laseine: ["더그랜드롯데 서울 라세느", "3010000-101-1989-06503", "https://app.lottehotel.com/seoul-grand/ko/dining/restaurant-la-seine"],
    aria: ["웨스틴 조선 서울 아리아", "3010000-101-1973-06774", "https://www.josunhotel.com/resve/dining/step0.do?diningCode=003&searchSysCode=TWC"],
    parkview: ["서울신라호텔 더 파크뷰", "3010000-101-1987-06673", "https://www.shillahotels.com/ko/theshilla/seoul/dining/restaurant/theParkview.do"],
  };
  for (const [branch, meal, price, from, until] of [
    ["kings", "뷔페 스페셜 성인", "205,000원", "2026-12-24", "2026-12-25"],
    ["kings", "뷔페 스페셜 성인", "205,000원", "2026-12-31", "2026-12-31"],
    ["kings", "뷔페 평일 점심 성인", "159,000원", "2026-11-20", undefined],
    ["spectrum", "뷔페 평일 점심 성인", "170,000원", "2026-11-16", "2026-12-23"],
    ["spectrum", "뷔페 연말 특별 점심 및 저녁 성인", "225,000원", "2026-12-24", "2026-12-31"],
    ["spectrum", "뷔페 조식 성인", "80,000원", "2026-12-01", undefined],
    ["spectrum", "뷔페 평일 점심 성인", "165,000원", "2026-11-16", undefined],
    ["world", "뷔페 평일 저녁·주말/공휴일 점심 및 저녁 성인", "205,000원", "2026-12-01", "2026-12-18"],
    ["world", "뷔페 평일 저녁·주말/공휴일 점심 및 저녁 어린이", "102,000원", "2026-12-19", "2026-12-31"],
    ["laseine", "뷔페 평일 저녁·주말/공휴일 점심·저녁 성인", "235,000원", "2026-12-19", "2026-12-31"],
    ["aria", "뷔페 평일 점심 성인", "195,000원", "2026-12-18", "2026-12-23"],
    ["parkview", "뷔페 평일 점심 성인", "185,000원", "2026-12-01", "2026-12-17"],
    ["parkview", "뷔페 평일 점심 성인", "185,000원", "2027-01-01", undefined],
  ] as const) {
    const [name, coordinateRegistryId, sourceUrl] = branches[branch];
    const sourceId = `hotel:${branch === "world" ? "world-laseine" : branch}`;
    const item = { ...source(), name, coordinateRegistryId, sourceId, origin: "hotel_official" };
    const offering = { name: meal, price, scope: "buffet", evidenceText: `${meal}: ${price}` };
    item.eligibility = {
      ...item.eligibility!, sourceId, sourceUrl, scope: "buffet",
      offerings: [{ ...offering, tariff: { from, sourceUrl } }],
    };
    const row = plan([item]).rows[0];
    if (until === undefined) {
      assert.equal(row.status, "candidate", `${sourceId}: ${meal} ${from}`);
      continue;
    }
    assert.equal(row.reason, "tariff-outside-reviewed-operator-window", `${sourceId}: ${from}`);
    item.eligibility.offerings = [{ ...offering, tariff: { from, until, sourceUrl } }];
    assert.equal(plan([item]).rows[0].status, "candidate", `${sourceId}: ${from}..${until}`);
    item.eligibility.offerings = [{ ...offering, tariff: { from, until: "2027-01-01", sourceUrl } }];
    assert.equal(plan([item]).rows[0].reason, "tariff-outside-reviewed-operator-window");
  }
});

test("Skyline pricing is bound to the reviewed Yeouido permit, not another branch", () => {
  const item = source();
  item.sourceId = "skyline:31050";
  item.origin = "skyline_official";
  item.name = "63뷔페 파빌리온 더 프리미엄";
  item.coordinateRegistryId = "3180000-101-1985-07599";
  item.eligibility = {
    ...item.eligibility!,
    sourceId: item.sourceId,
    scope: "buffet",
    sourceUrl:
      "https://www.63skylinedining.com/introduction/introduction.r63?shop_idrest=31050",
  };
  assert.equal(plan([item]).rows[0].status, "candidate");
  assert.equal(
    plan([{ ...item, coordinateRegistryId: "other" }]).rows[0].status,
    "hold",
  );
  assert.equal(
    plan([
      {
        ...item,
        eligibility: {
          ...item.eligibility,
          sourceUrl: item.eligibility.sourceUrl + "&other=1",
        },
      },
    ]).rows[0].status,
    "hold",
  );
});

test("Yongsan review preserves collision IDs and cannot release a new or changed tenant", () => {
  const item = source();
  Object.assign(item, {
    sourceId: "skyline:31130",
    origin: "skyline_official",
    name: "63뷔페 파빌리온 용산",
    coordinateRegistryId: "3020000-101-2024-00608",
    address: "서울특별시 용산구 한강대로23길 55, 용산역 8층 (한강로3가)",
    phone: "02-2012-2850",
  });
  item.eligibility = {
    ...item.eligibility!,
    sourceId: item.sourceId,
    scope: "buffet",
    sourceUrl:
      "https://www.63skylinedining.com/introduction/introduction.r63?shop_idrest=31130",
  };
  const neighbors = [
    currentRow({
      id: 1952,
      name: "노야용산아이파크점",
      address: "서울특별시 용산구 한강대로23길 55 7층",
      phone_number: "0507-1320-0793",
    }),
    currentRow({
      id: 1953,
      name: "948kitchen용산아이파크몰점",
      address:
        "서울특별시 용산구 한강대로23길 55 용산아이파크몰 서관 5층 001, 002호",
      phone_number: "02-2012-0948",
    }),
  ];
  const decision = plan([item], neighbors).rows[0];
  assert.equal(decision.status, "candidate");
  assert.deepEqual(decision.duplicateStoreIds, [1952, 1953]);
  for (const addition of [
    currentRow({ name: item.name }),
    currentRow({ phone_number: item.phone }),
    currentRow({ address: item.address }),
  ]) {
    assert.equal(plan([item], [...neighbors, addition]).rows[0].status, "hold");
  }
  assert.equal(
    plan([item], [{ ...neighbors[0], address: item.address! }]).rows[0].status,
    "hold",
  );
});

test("explicit meal/buffet scope and each offering's evidence and finite price are mandatory", () => {
  for (const override of [
    { status: "needs_review" },
    { scope: "side_only" },
    { offerings: [] },
    { offerings: null },
    { offerings: "unlimited" },
  ]) {
    const item = source();
    item.eligibility = { ...item.eligibility!, ...override };
    assert.equal(plan([item]).rows[0].status, "hold");
  }
  for (const override of [
    { scope: "side_only" },
    { evidenceText: " " },
    { name: " " },
    { price: "변동" },
    { price: "10,00원" },
    { price: "-1원" },
    { price: "10,000~15,000원" },
    { price: "인당 10,000원" },
    { price: "Infinity" },
    { price_numeric: NaN },
    { price_numeric: Infinity },
    { price_numeric: null },
    { price_numeric: 14901 },
    { price_numeric: "14900" },
  ]) {
    const item = source();
    const offerings = item.eligibility!.offerings as Record<string, unknown>[];
    item.eligibility!.offerings = [{ ...offerings[0], ...override }];
    assert.equal(plan([item]).rows[0].status, "hold", JSON.stringify(override));
  }
  const item = source();
  item.eligibility!.scope = "buffet";
  item.eligibility!.offerings = [
    {
      name: "뷔페",
      price: "10,000원",
      price_numeric: 10000,
      scope: "buffet",
      evidenceText: "뷔페 10,000원 무제한",
    },
    {
      name: "유아",
      price: "무료",
      scope: "buffet",
      evidenceText: "유아 뷔페 무료",
    },
  ];
  const menus = plan([item]).rows[0].insert!.refill_items;
  assert.deepEqual(
    menus.map((menu) => [menu.name, menu.order, menu.price_numeric]),
    [
      ["뷔페", 0, 10000],
      ["유아", 1, 0],
    ],
  );
  // Even a complete general menu is not sufficient without explicit eligible offerings.
  delete item.eligibility!.offerings;
  item.menuItems = [
    { name: "무제한 뷔페", price: "10000원", price_numeric: 10000 },
  ];
  assert.equal(plan([item]).rows[0].status, "hold");
});

test("dated, empty and even explicit recurring hours stay omitted from the registration whitelist", () => {
  for (const openHours of ["", "오늘 11:00-21:00", "매일 11:00-21:00"]) {
    const item = { ...source(), openHours, breakTime: "매일 15:00-17:00" };
    const insert = plan([item]).rows[0].insert!;
    for (const field of [
      "id",
      "sourceId",
      "coordinateRegistryId",
      "open_hours",
      "break_time",
      "naver_rating",
      "kakao_rating",
      "image_urls",
      "naver_place_id",
      "kakao_place_id",
    ]) {
      assert.equal(Object.hasOwn(insert, field), false, field);
    }
  }
});

test("candidate collisions hold every member, including duplicated source IDs and registry IDs", () => {
  for (const field of [
    "source",
    "name",
    "phone",
    "registry",
    "building",
  ] as const) {
    const first = source();
    const second = source(1);
    if (field === "source") {
      second.sourceId = first.sourceId;
    }
    if (field === "name") {
      second.name = "새로운-샤브 (0호점)";
    }
    if (field === "phone") {
      second.phone = "+82-2-1234-1000";
    }
    if (field === "registry") {
      second.coordinateRegistryId = first.coordinateRegistryId;
    }
    if (field === "building") {
      second.address = "서울 종로구 종로 51, 5층";
    }
    const result = plan([first, second]);
    assert.equal(result.counts.candidates, 0, field);
    assert.ok(
      result.rows.every(
        (row) => row.reason === `duplicate-candidate-${field}-review-required`,
      ),
    );
  }
});

test("nearby new candidates hold every conflicting member independent of input order", () => {
  const records = [source(0), source(1), source(2), source(3)];
  // Adjacent pairs are ~22m apart; the two endpoints are ~44m apart.
  records[1].lat = records[0].lat! + 0.0002;
  records[2].lat = records[0].lat! + 0.0004;
  const before = structuredClone(records);
  for (const ordered of [
    records,
    [...records].reverse(),
    [records[1], records[3], records[0], records[2]],
  ]) {
    const result = plan(ordered);
    assert.deepEqual(result.counts, { total: 4, candidates: 1, held: 3 });
    for (const row of result.rows) {
      if (row.sourceId === records[3].sourceId) {
        assert.equal(row.status, "candidate");
        assert.ok(row.insert);
      } else {
        assert.equal(row.status, "hold");
        assert.equal(
          row.reason,
          "duplicate-candidate-25m-proximity-review-required",
        );
        assert.equal(row.insert, undefined);
      }
    }
  }
  assert.deepEqual(records, before);
});

test("spatially separate candidates stay eligible and invalid coordinates cannot cause proximity holds", () => {
  const first = source();
  const second = source(1);
  second.lat = first.lat! + 0.0003;
  assert.equal(plan([first, second]).counts.candidates, 2);
  second.lat = null;
  const result = plan([first, second]);
  assert.equal(result.rows[0].status, "candidate");
  assert.equal(result.rows[1].status, "hold");
  assert.equal(result.rows[1].insert, undefined);
});

test("all current rows are checked by normalized name/phone, road-building and conservative proximity", () => {
  const item = source();
  const insert = plan([item]).rows[0].insert!;
  for (const row of [
    currentRow({ id: 401, name: "새로운-샤브 (0호점)" }),
    currentRow({ id: 402, phone_number: "+82-2-1234-1000" }),
    currentRow({
      id: 403,
      address: "서울 종로구 종로 051, 99층",
      position_lat: null,
      position_lng: null,
    }),
    currentRow({
      id: 404,
      position_lat: item.lat! + 0.00001,
      position_lng: item.lng!,
    }),
  ]) {
    assert.deepEqual(findNewStoreDuplicates([row], insert), [row.id]);
    assert.equal(plan([item], [row]).rows[0].status, "hold");
  }
  assert.deepEqual(findNewStoreDuplicates([currentRow()], insert), []);
  assert.equal(
    plan([item], [currentRow({ name: "다른새로운샤브0호점" })]).rows[0].status,
    "candidate",
  );
});

test("registration cap rejects the entire set above 29, never silently selects an arbitrary prefix", () => {
  const records = Array.from({ length: 30 }, (_, index) => source(index));
  assert.equal(plan(records.slice(0, 29)).counts.candidates, 29);
  const oversized = plan(records);
  assert.deepEqual(oversized.counts, { total: 30, candidates: 0, held: 30 });
  assert.ok(
    oversized.rows.every(
      (row) =>
        row.reason === "candidate-limit-29-exceeded-review-required" &&
        !row.insert,
    ),
  );
});

test("read-back enforces EPSG4326 GeoJSON, coordinate tolerance, literal menus and identity", () => {
  const insert = plan().rows[0].insert!;
  const after = {
    ...insert,
    id: 9000,
    geom: geoPoint(insert.position_lng, insert.position_lat),
  };
  assert.deepEqual(verifyNewStoreRegistrationResult(insert, after), {
    valid: true,
    mismatches: [],
  });
  const rounded = {
    ...after,
    position_lat: insert.position_lat + 5e-11,
    geom: geoPoint(insert.position_lng + 5e-11, insert.position_lat),
    created_at: "2026-10-28T21:30:00+09:00",
  };
  assert.equal(verifyNewStoreRegistrationResult(insert, rounded).valid, true);
  for (const geom of [
    insert.geom,
    null,
    { type: "Point", coordinates: [insert.position_lng, insert.position_lat] },
    { ...after.geom, crs: { type: "name", properties: { name: "EPSG:3857" } } },
    { ...after.geom, type: "LineString" },
    geoPoint(insert.position_lat, insert.position_lng),
    geoPoint(insert.position_lng + 1e-7, insert.position_lat),
    geoPoint(NaN, insert.position_lat),
    {
      ...after.geom,
      coordinates: [insert.position_lng, insert.position_lat, 0],
    },
  ]) {
    assert.deepEqual(
      verifyNewStoreRegistrationResult(insert, { ...after, geom }).mismatches,
      ["geom"],
    );
  }
  for (const [field, value] of [
    ["id", 0],
    ["id", "9000"],
    ["name", "다른 가게"],
    ["phone_number", null],
    ["address", "다른 주소"],
    ["position_x", insert.position_lat],
    ["position_lat", insert.position_lat + 1e-7],
    ["refill_items", JSON.stringify(insert.refill_items)],
    ["refill_items", [{ ...insert.refill_items[0], name: "다른 메뉴" }]],
    [
      "refill_items",
      [{ ...insert.refill_items[0], price_numeric: 14900.000001 }],
    ],
    ["updated_at", "2026-10-28T12:30:01Z"],
    ["created_at", "2026-10-28T12:30:00"],
  ] as const) {
    assert.ok(
      verifyNewStoreRegistrationResult(insert, {
        ...after,
        [field]: value,
      }).mismatches.includes(field),
      field,
    );
  }
});

test("malformed external envelopes throw; malformed records hold rather than creating placeholders", () => {
  assert.throws(() =>
    buildNewStoreRegistrationPlan(
      [],
      {} as NewStoreRegistrationInput,
      evidence([]),
      now,
    ),
  );
  assert.throws(() =>
    buildNewStoreRegistrationPlan(
      [],
      { records: [] },
      {} as RegistrationRegistryEvidence,
      now,
    ),
  );
  const malformed = {
    records: [null, {}, { sourceId: "" }],
  } as unknown as NewStoreRegistrationInput;
  const result = buildNewStoreRegistrationPlan(
    [],
    malformed,
    evidence([]),
    now,
  );
  assert.deepEqual(result.counts, { total: 3, candidates: 0, held: 3 });
});

test("43-source fixture with 29 matches produces only registry-backed explicit-offering candidates", () => {
  const input = {
    records: Array.from({ length: 43 }, (_, index) => source(index)),
  };
  const registry = evidence(input.records);
  for (let index = 29; index < input.records.length; index++) {
    delete input.records[index].coordinateSource;
    delete input.records[index].coordinateRegistryId;
    registry.records[index] = {
      sourceId: input.records[index].sourceId,
      status: "unmatched",
    };
  }
  const result = buildNewStoreRegistrationPlan([], input, registry, now);
  assert.deepEqual(result.counts, { total: 43, candidates: 29, held: 14 });
  for (const row of result.rows.filter((row) => row.status === "candidate")) {
    const original = input.records[row.sourceIndex];
    assert.equal(original.coordinateSource, "public_registry_epsg5174");
    assert.deepEqual(
      row.insert!.refill_items.map((menu) => [menu.name, menu.price]),
      (
        original.eligibility!.offerings as { name: string; price: string }[]
      ).map((offering) => [offering.name.trim(), offering.price.trim()]),
    );
  }
});

async function runCli(args: string[], env: NodeJS.ProcessEnv) {
  return await new Promise<{ code: number | null; output: string }>(
    (resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "scripts/register-seoul-stores.ts", ...args],
        {
          env,
          stdio: ["ignore", "pipe", "pipe"],
        },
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
        reject(Error("Registration CLI fixture timed out"));
      }, 30_000);
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, output });
      });
    },
  );
}

for (const mode of [
  "dry-run",
  "apply-rerun",
  "new-report-rerun",
  "ambiguous-post",
  "bad-geometry",
  "bad-menus",
  "read-back-failure",
  "duplicate-arrives",
  "truncated-page",
  "changed-count",
  "missing-count",
  "too-few-rows",
  "no-service-role",
  "invalid-report",
] as const) {
  test(`mock-only CLI ${mode}: full snapshot, backup before mutation, atomic receipts and no ambiguous retry`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "refill-seoul-registration-"));
    const report = join(dir, "report.json");
    const inputPath = join(dir, "input.json");
    const registryPath = join(dir, "registry.json");
    const records = [
      source(0, new Date(Date.now() - 60_000).toISOString()),
      source(1, new Date(Date.now() - 60_000).toISOString()),
    ];
    const input = { records };
    await writeFile(inputPath, JSON.stringify(input));
    await writeFile(registryPath, JSON.stringify(evidence(records)));
    if (mode === "invalid-report") {
      await writeFile(report, "{bad json");
    }
    const stores: StoreRefreshRow[] = Array.from(
      { length: mode === "too-few-rows" ? 438 : 439 },
      (_, index) =>
        currentRow({
          id: index + 1,
          name: `기존식당${index}`,
          address: `서울특별시 강서구 공항대로 ${1000 + index}`,
        }),
    );
    const originalStores = structuredClone(stores);
    const posts: Record<string, unknown>[] = [];
    const offsets: number[] = [];
    let snapshotReads = 0;
    let singleReads = 0;
    let fixtureFailure: unknown;
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url!, "http://localhost");
        assert.equal(url.pathname, "/rest/v1/stores");
        res.setHeader("content-type", "application/json");
        const prefer = req.headers.prefer;
        if (Array.isArray(prefer)) {
          throw Error("Unexpected repeated Prefer header");
        }
        if (req.method === "GET") {
          const id = url.searchParams.get("id");
          if (id) {
            singleReads++;
            const stored = stores.find((row) => `eq.${row.id}` === id);
            assert.ok(stored);
            if (mode === "read-back-failure") {
              res
                .writeHead(503)
                .end(JSON.stringify({ message: "DO-NOT-LOG-SERVER-SECRET" }));
              return;
            }
            res.end(JSON.stringify(stored));
            return;
          }
          assert.equal(url.searchParams.get("select"), "*");
          assert.equal(url.searchParams.get("order"), "id.asc");
          assert.match(prefer ?? "", /count=exact/);
          const offset = Number(url.searchParams.get("offset") ?? 0);
          const limit = Number(url.searchParams.get("limit"));
          assert.equal(limit, 200);
          offsets.push(offset);
          if (offset === 0) {
            snapshotReads++;
            if (mode === "duplicate-arrives" && snapshotReads === 2) {
              stores.push(
                currentRow({
                  id: 440,
                  name: records[0].name!,
                  phone_number: null,
                }),
              );
            }
          }
          const count =
            mode === "changed-count" && offset === 200
              ? stores.length + 1
              : stores.length;
          if (mode !== "missing-count") {
            res.setHeader(
              "content-range",
              `${offset}-${Math.min(offset + limit, stores.length) - 1}/${count}`,
            );
          }
          const page = stores.slice(offset, offset + limit);
          res.end(
            JSON.stringify(
              mode === "truncated-page" && offset === 200
                ? page.slice(0, 10)
                : page,
            ),
          );
          return;
        }
        assert.equal(
          req.method,
          "POST",
          "no upserts, PATCHes or deletes are permitted",
        );
        assert.doesNotMatch(prefer ?? "", /resolution=/);
        let raw = "";
        for await (const chunk of req) {
          raw += chunk;
        }
        const body = JSON.parse(raw) as Record<string, unknown>;
        assert.equal(Array.isArray(body), false);
        posts.push(body);
        const checkpoint = JSON.parse(await readFile(report, "utf8"));
        const backup = JSON.parse(await readFile(checkpoint.backup, "utf8"));
        assert.equal(backup.rows.length, 439);
        assert.deepEqual(backup.rows, originalStores);
        assert.deepEqual(backup.input, input);
        const pending = checkpoint.attempts.at(-1);
        assert.equal(pending.status, "write_pending");
        assert.deepEqual(pending.insert, body);
        assert.ok(pending.provenance.sourceUrl);
        assert.equal(pending.provenance.publicationCurrentness, "unverified");
        assert.ok(
          checkpoint.receipts.some(
            (receipt: { status: string; attemptId: string }) =>
              receipt.status === "write_pending" &&
              receipt.attemptId === pending.id,
          ),
        );
        assert.deepEqual(
          Object.keys(body).sort(),
          [
            "name",
            "address",
            "position_lat",
            "position_lng",
            "position_x",
            "position_y",
            "geom",
            "phone_number",
            "refill_items",
            "created_at",
            "updated_at",
          ].sort(),
        );
        assert.ok(
          snapshotReads >= posts.length + 1,
          "each POST needs a new full snapshot",
        );
        const id = Math.max(...stores.map((row) => row.id)) + 1;
        assert.ok(typeof body.name === "string");
        assert.ok(typeof body.address === "string");
        assert.ok(typeof body.phone_number === "string");
        assert.ok(typeof body.updated_at === "string");
        assert.ok(typeof body.position_lat === "number");
        assert.ok(typeof body.position_lng === "number");
        const geom = geoPoint(body.position_lng, body.position_lat);
        if (mode === "bad-geometry") {
          geom.crs.properties.name = "EPSG:3857";
        }
        const inserted: StoreRefreshRow = {
          ...body,
          id,
          geom,
          name: body.name,
          address: body.address,
          phone_number: body.phone_number,
          updated_at: body.updated_at,
          position_lng: body.position_lng,
          position_lat: body.position_lat + 5e-11,
          refill_items: mode === "bad-menus" ? [] : body.refill_items,
          image_urls: null,
          open_hours: null,
          naver_rating: null,
          kakao_rating: null,
        };
        stores.push(inserted);
        if (mode === "ambiguous-post") {
          // The remote row exists, but the caller cannot establish whether POST committed.
          res
            .writeHead(503)
            .end(JSON.stringify({ message: "DO-NOT-LOG-SERVER-SECRET" }));
          return;
        }
        res.writeHead(201).end(JSON.stringify([{ id }]));
      } catch (error) {
        fixtureFailure = error;
        res.writeHead(500).end("{}");
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${address.port}`,
      SUPABASE_SERVICE_ROLE_KEY: "DO-NOT-LOG-PRIVATE-KEY",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "DO-NOT-LOG-ANON-KEY",
    };
    if (mode === "no-service-role") {
      delete env.SUPABASE_SERVICE_ROLE_KEY;
    }
    const args = [
      "--input",
      inputPath,
      "--registry",
      registryPath,
      "--report",
      report,
      "--config-env",
      join(dir, "no-env"),
    ];
    if (mode !== "dry-run") {
      args.push("--apply");
    }
    try {
      const result = await runCli(args, env);
      assert.equal(fixtureFailure, undefined);
      assert.doesNotMatch(result.output, /DO-NOT-LOG/);
      const earlyFailure = [
        "truncated-page",
        "changed-count",
        "missing-count",
        "too-few-rows",
        "no-service-role",
        "invalid-report",
      ].includes(mode);
      const writeFailure = [
        "ambiguous-post",
        "bad-geometry",
        "bad-menus",
        "read-back-failure",
      ].includes(mode);
      assert.equal(
        result.code,
        earlyFailure || writeFailure ? 1 : 0,
        result.output,
      );
      assert.deepEqual(
        stores.slice(0, originalStores.length),
        originalStores,
        "pre-existing rows must never change",
      );
      if (earlyFailure) {
        assert.equal(posts.length, 0);
        if (mode === "invalid-report") {
          assert.equal(await readFile(report, "utf8"), "{bad json");
        }
        return;
      }
      const saved = JSON.parse(await readFile(report, "utf8"));
      assert.equal(saved.version, 1);
      assert.equal(saved.kind, "seoul-new-store-registration");
      assert.equal(saved.snapshotCount, 439);
      assert.equal(saved.receipts.length, 2);
      assert.ok(
        saved.receipts.every(
          (receipt: { provenance: { sourceId: string; sourceUrl: string } }) =>
            receipt.provenance.sourceId && receipt.provenance.sourceUrl,
        ),
      );
      assert.ok(saved.counts.candidates <= 29);
      assert.doesNotMatch(await readFile(report, "utf8"), /DO-NOT-LOG/);
      if (mode === "dry-run") {
        assert.deepEqual(offsets, [0, 200, 400]);
        assert.equal(posts.length, 0);
        assert.equal(singleReads, 0);
        assert.equal(saved.phase, "dry-run");
        assert.equal(saved.attempts.length, 0);
        assert.ok(
          saved.receipts.every(
            (receipt: { status: string }) => receipt.status === "planned",
          ),
        );
      } else if (writeFailure) {
        assert.equal(
          posts.length,
          1,
          "abort before the second candidate and never retry ambiguous POST",
        );
        assert.equal(saved.phase, "aborted");
        assert.equal(saved.attempts.length, 1);
        assert.notEqual(saved.attempts[0].status, "applied");
        assert.equal(saved.receipts[1].status, "planned");
        if (mode === "ambiguous-post") {
          // Even if a later edit removes the committed row, the local ambiguous attempt blocks replay.
          stores.splice(439);
          await writeFile(inputPath, JSON.stringify({ records: [records[0]] }));
          const rerun = await runCli(args, env);
          assert.equal(rerun.code, 2, rerun.output);
          assert.equal(posts.length, 1);
          const resumed = JSON.parse(await readFile(report, "utf8"));
          assert.equal(
            resumed.receipts[0].reason,
            "previous-write-unverified-review-required-no-retry",
          );
          assert.deepEqual(resumed.attempts, saved.attempts);
        }
      } else if (mode === "duplicate-arrives") {
        assert.equal(posts.length, 1);
        assert.equal(saved.receipts[0].status, "held");
        assert.deepEqual(saved.receipts[0].duplicateStoreIds, [440]);
        assert.equal(saved.receipts[1].status, "applied");
      } else {
        assert.equal(posts.length, 2);
        assert.equal(singleReads, 2);
        assert.deepEqual(offsets, [0, 200, 400, 0, 200, 400, 0, 200, 400]);
        assert.equal(saved.phase, "complete");
        assert.ok(
          saved.receipts.every(
            (receipt: { status: string }) => receipt.status === "applied",
          ),
        );
        assert.ok(
          saved.attempts.every(
            (attempt: { status: string; after: unknown }) =>
              attempt.status === "applied" && attempt.after,
          ),
        );
        if (mode === "new-report-rerun") {
          args[args.indexOf("--report") + 1] = join(dir, "fresh-report.json");
        } else {
          // Verified receipts also block replay if rows were subsequently deleted externally.
          stores.splice(439);
        }
        const rerun = await runCli(args, env);
        assert.equal(rerun.code, 0, rerun.output);
        assert.equal(posts.length, 2, "reruns cannot duplicate prior inserts");
        const resumed = JSON.parse(
          await readFile(args[args.indexOf("--report") + 1], "utf8"),
        );
        assert.ok(
          resumed.receipts.every(
            (receipt: { status: string }) => receipt.status === "held",
          ),
        );
        if (mode === "apply-rerun") {
          assert.deepEqual(resumed.attempts, saved.attempts);
        }
      }
      assert.equal(fixtureFailure, undefined);
      assert.deepEqual(
        JSON.parse(await readFile(registryPath, "utf8")),
        evidence(records),
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test("CLI help describes exact defaults without reading credentials or reaching the database", async () => {
  const result = await runCli(["--help"], {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1",
    SUPABASE_SERVICE_ROLE_KEY: "",
  });
  assert.equal(result.code, 0, result.output);
  for (const expected of [
    "logs/seoul-eligible43-enriched.json",
    "logs/seoul-eligible43-registry.json",
    "logs/seoul-registration.json",
    "Default: dry-run",
    "--apply",
    "--config-env .env",
  ]) {
    assert.ok(result.output.includes(expected), expected);
  }
});
