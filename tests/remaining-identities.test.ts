import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  createRemainingIdentityDatabase,
  executeRemainingIdentityCorrections,
  validateReviewedCorrection,
  verifyRemainingIdentityResult,
  type RemainingIdentityApplyInputs,
  type RemainingIdentityApplyReceipt,
  type RemainingIdentityDatabase,
  type RemainingIdentityDatabaseRow,
  type ReviewedCorrectionResult,
  type ReviewedIdentityEvidence,
  type ReviewedIdentityObservation,
  type ReviewedIdentityRow,
} from "../scripts/review-remaining-identities";

const now = "2026-11-01T08:00:00.000Z";
const day = 86_400_000;

function fixture(
  rowChanges: Partial<ReviewedIdentityRow> = {},
  sourceChanges: Partial<ReviewedIdentityObservation> = {},
) {
  const row: ReviewedIdentityRow = {
    id: 1865,
    name: "샤브 장소천호",
    address: "서울특별시 강동구 구천면로 천호동",
    phone_number: "02-474-0306",
    ...rowChanges,
  };
  const observation: ReviewedIdentityObservation = {
    sourceId: "UkwiwqcfTRzr",
    status: "success",
    observedAt: "2026-11-01T06:08:05.609689+00:00",
    name: "샤브 장소",
    address: "서울특별시 강동구 구천면로 140 8층",
    phone: "02-474-0306",
    ...sourceChanges,
  };
  const evidence: ReviewedIdentityEvidence = {
    storeId: row.id,
    currentSavedRow: { ...row },
    originalPreUpdateRow: {
      name: row.name,
      address: row.address,
      phone_number: row.phone_number,
    },
    currentSource: { ...observation },
    classification: "actionable_identity_correction",
    candidateIdentityCorrection: {
      kind: "bounded_literal_legacy_location_suffix_identity_corroboration",
      sourceId: observation.sourceId,
    },
  };
  const fullRows: ReviewedIdentityRow[] = [
    row,
    ...Array.from({ length: 461 }, (_, index) => ({
      id: 10_000 + index,
      name: `다른 가게 ${index}`,
      address: "서울특별시 강동구 천호대로 100",
      phone_number: null,
    })),
  ];
  const fullSources: ReviewedIdentityObservation[] = [
    observation,
    ...Array.from({ length: 460 }, (_, index) => ({
      sourceId: `unrelated-${index}`,
      status: "source_unavailable",
      observedAt: now,
      phone: null,
    })),
  ];
  return { row, observation, evidence, fullRows, fullSources };
}

type Fixture = ReturnType<typeof fixture>;

function validate(input: Fixture, at = now): ReviewedCorrectionResult {
  return validateReviewedCorrection(
    input.row,
    input.observation,
    input.evidence,
    input.fullRows,
    input.fullSources,
    at,
  );
}

function rejected(input: Fixture, reason: string, at = now) {
  const result = validate(input, at);
  assert.equal(result.allowed, false);
  assert.equal(result.reason, reason);
  assert.deepEqual(result.updates, {});
  assert.equal("sourceName" in result, false);
  assert.equal("sourceAddress" in result, false);
}

test("pure recomputation yields source-canonical identity only and never changes inputs", () => {
  const input = fixture(
    {},
    {
      name: "  샤브　장소  ",
      address: " 서울특별시  강동구 구천면로 140 8층 ",
    },
  );
  Object.assign(input.row, {
    naver_rating: 4.1,
    kakao_rating: 4.2,
    refill_items: [{ name: "보존 메뉴" }],
  });
  Object.assign(input.observation, {
    menuItems: [{ name: "승인되지 않은 메뉴" }],
    naver_rating: 5,
  });
  const before = structuredClone(input);
  const result = validate(input);
  assert.equal(result.allowed, true);
  if (!result.allowed) return;
  assert.deepEqual(result.updates, {
    name: "샤브 장소",
    address: "서울특별시 강동구 구천면로 140 8층",
  });
  assert.equal(result.sourceName, "샤브 장소");
  assert.equal(result.proof.suffix, "천호");
  assert.match(
    result.proof.geographicEvidence,
    /original standalone neighborhood token: 천호동/,
  );
  assert.deepEqual(result.proof.productionPhoneOwnerIds, [1865]);
  assert.deepEqual(result.proof.currentSourcePhoneOwnerIds, ["UkwiwqcfTRzr"]);
  assert.deepEqual(input, before);
  assert.deepEqual(Object.keys(result.updates).sort(), ["address", "name"]);
});

test("whole recorded neighborhood suffix and its exact neighborhood base both qualify", () => {
  for (const suffix of ["천호", "천호동"]) {
    assert.equal(
      validate(fixture({ name: `샤브 장소${suffix}` })).allowed,
      true,
    );
  }
});

test("a real station token in the original address qualifies without inventing an address prefix", () => {
  const input = fixture(
    {
      id: 1926,
      name: "제주흑돼지집구산역",
      address: "서울특별시 구산역 은평구 연서로17길 갈현동",
    },
    {
      name: "제주흑돼지집",
      address: "서울특별시 은평구 연서로17길 33 1층 제주흑돼지집",
    },
  );
  const result = validate(input);
  assert.equal(result.allowed, true);
  if (result.allowed)
    assert.match(
      result.proof.geographicEvidence,
      /known station token: 구산역/,
    );
});

test("explicitly reviewed station geography is bound to store, official district, road, and original neighborhood", () => {
  const row = {
    id: 1934,
    name: "부탄연신내",
    address: "서울특별시 은평구 연서로25길 갈현동",
  };
  const source = {
    name: "부탄",
    address: "서울특별시 은평구 연서로25길 6-15 1층",
  };
  assert.equal(validate(fixture(row, source)).allowed, true);
  rejected(
    fixture({ ...row, id: 9000 }, source),
    "suffix-not-grounded-in-original-geography-or-explicit-allowance",
  );
  rejected(
    fixture({ ...row, address: "서울특별시 은평구 연서로25길 응암동" }, source),
    "suffix-not-grounded-in-original-geography-or-explicit-allowance",
  );
  rejected(
    fixture(
      { ...row, address: "서울특별시 은평구 연서로26길 갈현동" },
      { ...source, address: "서울특별시 은평구 연서로26길 6-15" },
    ),
    "suffix-not-grounded-in-original-geography-or-explicit-allowance",
  );
});

test("대학로 is ignored as a second road only for the exact reviewed geographic label", () => {
  const input = fixture(
    {
      id: 1914,
      name: "우정양꼬치대학로",
      address: "서울특별시 종로구 대학로 동숭길 동숭동",
    },
    { name: "우정양꼬치", address: "서울특별시 종로구 동숭길 78" },
  );
  assert.equal(validate(input).allowed, true);
  rejected(
    fixture({
      name: "샤브 장소대학로",
      address: "서울특별시 강동구 대학로 구천면로 천호동",
    }),
    "old-address-not-one-exact-official-district-and-full-road",
  );
});

test("the explicit Garden Five landmark allowance is tied to 충민로 66, not arbitrary premises", () => {
  const row = {
    id: 1990,
    name: "두끼떡볶이가든파이브",
    address: "서울특별시 송파구 충민로 문정동 아이동반",
  };
  assert.equal(
    validate(
      fixture(row, {
        name: "두끼떡볶이",
        address: "서울특별시 송파구 충민로 66 NC백화점 송파점 패션관 7층",
      }),
    ).allowed,
    true,
  );
  rejected(
    fixture(row, {
      name: "두끼떡볶이",
      address: "서울특별시 송파구 충민로 67",
    }),
    "geographic-landmark-premises-conflict",
  );
});

test("a full normalized name equal to the source preserves its branch; no suffix is stripped", () => {
  const result = validate(
    fixture(
      {
        id: 2223,
        name: "정박사정육식당서울대입구점",
        address: "서울대입구 관악구 관악로14길 봉천동",
      },
      {
        name: "정박사정육식당 서울대입구점",
        address: "서울특별시 관악구 관악로14길 15",
      },
    ),
  );
  assert.equal(result.allowed, true);
  if (result.allowed) {
    assert.equal(result.proof.suffix, "");
    assert.equal(result.updates.name, "정박사정육식당 서울대입구점");
  }
});

test("literal punctuation normalization does not introduce case folding, transliteration, or brand removal", () => {
  assert.equal(
    validate(fixture({ name: "A&B천호" }, { name: "A&B" })).allowed,
    true,
  );
  rejected(
    fixture({ name: "a&b천호" }, { name: "A&B" }),
    "complete-source-name-not-exact-legacy-prefix",
  );
  rejected(
    fixture({ name: "다른 샤브 장소천호" }),
    "complete-source-name-not-exact-legacy-prefix",
  );
});

test("arbitrary literal brand/branch suffixes do not become geography from an audit label or address mention", () => {
  for (const suffix of [
    "본점",
    "천호점",
    "천호본점",
    "천호2호점",
    "프리미엄",
    "브랜드",
    "가짜역",
  ]) {
    rejected(
      fixture({
        name: `샤브 장소${suffix}`,
        address: `서울특별시 강동구 구천면로 천호동 ${suffix}`,
      }),
      "suffix-not-grounded-in-original-geography-or-explicit-allowance",
    );
  }
  rejected(
    fixture({
      name: "샤브 장소프리미엄동",
      address: "서울특별시 강동구 구천면로 프리미엄동",
    }),
    "suffix-not-grounded-in-original-geography-or-explicit-allowance",
  );
  rejected(
    fixture({ name: "샤브 장소천호", address: "서울특별시 강동구 구천면로" }),
    "suffix-not-grounded-in-original-geography-or-explicit-allowance",
  );
});

test("an actionable classification is not identity evidence and a different classification cannot override recomputation", () => {
  const bad = fixture({ name: "샤브 장소본점" });
  rejected(
    bad,
    "suffix-not-grounded-in-original-geography-or-explicit-allowance",
  );
  const good = fixture();
  good.evidence.classification = "ambiguity_or_conflict";
  assert.equal(validate(good).allowed, true);
});

test("missing or malformed prefixes recover only the same standalone official district", () => {
  for (const address of [
    "강동구 구천면로 천호동",
    "서울특별시 샤브 강동구 구천면로 천호동",
    "서울특별시 강동구청 구천면로 천호동",
    "강동구청 구천면로 천호동",
  ])
    assert.equal(validate(fixture({ address })).allowed, true, address);
  for (const district of [
    "강동",
    "강동구청장",
    "강동구회관",
    "강동구청청",
    "강남동구",
  ]) {
    rejected(
      fixture({ address: `서울특별시 ${district} 구천면로 천호동` }),
      "old-address-not-one-exact-official-district-and-full-road",
    );
  }
  rejected(
    fixture({ address: "서울특별시 강동구 송파구 구천면로 천호동" }),
    "old-address-not-one-exact-official-district-and-full-road",
  );
});

test("source must have a standard explicit Seoul prefix and exact official district, never 구청 or fuzzy text", () => {
  for (const address of [
    "강동구 구천면로 140",
    "서울특별시 강동구청 구천면로 140",
    "서울특별시 강동 구천면로 140",
    "서울특별시 강동구 송파구 구천면로 140",
    "경기도 하남시 구천면로 140",
    "부산광역시 강동구 구천면로 140",
    "서울특별시 강동구 경기도 구천면로 140",
  ])
    rejected(
      fixture({}, { address }),
      "source-not-complete-official-seoul-road-address",
    );
  rejected(
    fixture({ address: "부산광역시 강동구 구천면로 천호동" }),
    "old-address-not-one-exact-official-district-and-full-road",
  );
});

test("district, exact full road, side-street, and building-number moves are rejected", () => {
  rejected(
    fixture({}, { address: "서울특별시 송파구 구천면로 140" }),
    "official-seoul-district-conflict",
  );
  rejected(
    fixture({}, { address: "서울특별시 강동구 구천면로1길 140" }),
    "full-road-token-conflict",
  );
  rejected(
    fixture({}, { address: "서울특별시 강동구 천호대로 140" }),
    "full-road-token-conflict",
  );
  rejected(
    fixture({ address: "서울특별시 강동구 구천면로 139 천호동" }),
    "building-number-conflict",
  );
  rejected(
    fixture({ address: "서울특별시 강동구 구천면로 140-1 천호동" }),
    "building-number-conflict",
  );
  assert.equal(
    validate(fixture({ address: "서울특별시 강동구 구천면로 140 천호동" }))
      .allowed,
    true,
  );
  rejected(
    fixture({}, { address: "서울특별시 강동구 구천면로 140 (성내동)" }),
    "explicit-neighborhood-conflict",
  );
});

test("missing buildings, multiple roads, and extra bare building numbers are not silently guessed", () => {
  rejected(
    fixture({}, { address: "서울특별시 강동구 구천면로 천호동" }),
    "source-not-complete-official-seoul-road-address",
  );
  rejected(
    fixture({}, { address: "서울특별시 강동구 구천면로 140 천호대로 200" }),
    "source-not-complete-official-seoul-road-address",
  );
  rejected(
    fixture({}, { address: "서울특별시 강동구 구천면로 140 141" }),
    "ambiguous-extra-bare-building-number",
  );
  rejected(
    fixture({ address: "서울특별시 강동구 구천면로 140 141 천호동" }),
    "ambiguous-extra-bare-building-number",
  );
  assert.equal(
    validate(
      fixture({}, { address: "서울특별시 강동구 구천면로 140 지하 1층 201호" }),
    ).allowed,
    true,
  );
});

test("phone must be complete, nonempty, exactly equal after formatting normalization, and never substituted", () => {
  for (const value of [
    null,
    "",
    "474-0306",
    "02-474-0306 내선 1",
    "+82 (0)2-474-0306",
    "02/474/0306",
  ]) {
    rejected(
      fixture({ phone_number: value }),
      "missing-or-invalid-complete-phone",
    );
    rejected(
      fixture({}, { phone: value }),
      "missing-or-invalid-complete-phone",
    );
  }
  rejected(fixture({}, { phone: "02-474-9999" }), "complete-phone-conflict");
  rejected(fixture({}, { phone: "0507-1234-5678" }), "complete-phone-conflict");
  assert.equal(
    validate(fixture({}, { phone: "+82 2 474 0306" })).allowed,
    true,
  );
});

test("phone uniqueness covers all 462 production rows, not just the held subset", () => {
  const input = fixture();
  input.fullRows[461].phone_number = "+82 2 474 0306";
  rejected(input, "phone-shared-across-production-stores");
});

test("phone uniqueness covers all 461 distinct sources, including unavailable or unrelated records", () => {
  const input = fixture();
  input.fullSources[460].phone = "02.474.0306";
  rejected(input, "phone-shared-across-distinct-current-sources");
});

test("partial pools and repeated source versions are not mistaken for complete global uniqueness", () => {
  const rows = fixture();
  rows.fullRows.pop();
  rejected(rows, "incomplete-or-duplicate-462-production-row-pool");
  const sources = fixture();
  sources.fullSources.pop();
  rejected(sources, "incomplete-or-duplicate-461-current-source-pool");
  const duplicateRow = fixture();
  duplicateRow.fullRows[461] = { ...duplicateRow.row, phone_number: null };
  rejected(duplicateRow, "incomplete-or-duplicate-462-production-row-pool");
  const repeatedVersion = fixture();
  repeatedVersion.fullSources[460] = {
    ...repeatedVersion.observation,
    phone: null,
  };
  rejected(repeatedVersion, "incomplete-or-duplicate-461-current-source-pool");
});

test("freshness includes the exact 24-hour boundary but rejects stale or future observations", () => {
  const exact = fixture(
    {},
    { observedAt: new Date(Date.parse(now) - day).toISOString() },
  );
  assert.equal(validate(exact).allowed, true);
  const old = fixture(
    {},
    { observedAt: new Date(Date.parse(now) - day - 1).toISOString() },
  );
  rejected(old, "source-observation-older-than-24-hours");
  const future = fixture(
    {},
    { observedAt: new Date(Date.parse(now) + 1).toISOString() },
  );
  rejected(future, "source-observation-from-future");
});

test("timezone-free, impossible-calendar, and invalid now timestamps are rejected", () => {
  for (const observedAt of [
    "2026-11-01T06:00:00",
    "2026-02-30T06:00:00Z",
    "not-a-date",
    "2026-11-01T29:00:00Z",
  ]) {
    rejected(
      fixture({}, { observedAt }),
      "invalid-timezone-or-calendar-timestamp",
    );
  }
  rejected(
    fixture(),
    "invalid-timezone-or-calendar-timestamp",
    "2026-11-01T08:00:00",
  );
});

test("every original evidence identity field must still exactly match the current row", () => {
  for (const snapshot of ["currentSavedRow", "originalPreUpdateRow"] as const) {
    for (const field of ["name", "address", "phone_number"] as const) {
      const input = fixture();
      input.evidence[snapshot][field] = `changed-${field}`;
      rejected(input, "original-evidence-name-address-phone-snapshot-mismatch");
    }
  }
  const differentId = fixture();
  differentId.evidence.storeId++;
  rejected(
    differentId,
    "original-evidence-name-address-phone-snapshot-mismatch",
  );
});

test("the selected row/source must be the actual full-snapshot entry, not injected alternatives", () => {
  const row = fixture();
  row.fullRows[0] = { ...row.row, name: "another current row" };
  rejected(row, "current-row-not-in-full-production-snapshot");
  const source = fixture();
  source.fullSources[0] = {
    ...source.observation,
    address: "서울특별시 강동구 구천면로 999",
  };
  rejected(source, "observation-not-current-full-source-snapshot");
  const sourceEvidence = fixture();
  sourceEvidence.evidence.currentSource.name = "다른 현재 업체";
  rejected(sourceEvidence, "source-observation-evidence-mismatch");
  const candidate = fixture();
  candidate.evidence.candidateIdentityCorrection!.sourceId = "another-source";
  rejected(candidate, "audit-candidate-source-id-mismatch");
});

test("only successful identity observations qualify; menu availability grants no menu update", () => {
  for (const status of ["source_unavailable", "parse_failure"])
    rejected(fixture({}, { status }), "source-not-successful");
  const result = validate(fixture({}, { status: "missing_menu" }));
  assert.equal(result.allowed, true);
  assert.deepEqual(Object.keys(result.updates).sort(), ["address", "name"]);
});

test("saved audit routes exactly 62 remaining cases, not the other 16; full pools are recomputed", async (context) => {
  const readJson = async (path: string) =>
    JSON.parse(await readFile(path, "utf8"));
  // Evidence artifacts are operational logs and are intentionally gitignored.
  // Portable unit tests above never require them.
  let audit;
  try {
    audit = await readJson("logs/full-held-evidence-review.json");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    context.skip(
      "Operational audit artifacts are not present in this checkout",
    );
    return;
  }
  const [backup, applied, daily, recheck] = await Promise.all([
    readJson(audit.scope.latestAppliedBackup),
    readJson(audit.scope.latestAppliedReceipt),
    readJson(audit.scope.sourceSnapshot),
    readJson(audit.scope.freshMappingRecheck),
  ]);
  const fullRows: ReviewedIdentityRow[] = backup.rows.map(
    (row: ReviewedIdentityRow) => {
      const receipt = applied.receipts.find(
        (item: { storeId: number; status: string }) =>
          item.storeId === row.id && item.status === "applied",
      );
      return { ...row, ...receipt?.updates };
    },
  );
  const fullSources = new Map<string, ReviewedIdentityObservation>();
  for (const observation of [
    ...daily.records,
    ...recheck.records,
  ] as ReviewedIdentityObservation[]) {
    const old = fullSources.get(observation.sourceId);
    if (!old || Date.parse(observation.observedAt) > Date.parse(old.observedAt))
      fullSources.set(observation.sourceId, observation);
  }
  const all: ReviewedIdentityEvidence[] = audit.records;
  const remaining = all.filter(
    (item) =>
      item.classification === "actionable_identity_correction" &&
      item.candidateIdentityCorrection?.kind !==
        "retain_proven_prior_association_for_repeat_refresh",
  );
  const excluded = all.filter(
    (item) =>
      item.candidateIdentityCorrection?.kind ===
      "retain_proven_prior_association_for_repeat_refresh",
  );
  assert.equal(fullRows.length, 462);
  assert.equal(fullSources.size, 461);
  assert.equal(remaining.length, 62);
  assert.equal(excluded.length, 16);
  assert.equal(new Set(remaining.map((item) => item.storeId)).size, 62);
  const results = remaining.map((evidence) => ({
    storeId: evidence.storeId,
    ...validateReviewedCorrection(
      fullRows.find((row) => row.id === evidence.storeId)!,
      fullSources.get(evidence.currentSource.sourceId)!,
      evidence,
      fullRows,
      [...fullSources.values()],
      now,
    ),
  }));
  assert.equal(results.length, 62);
  assert.deepEqual(
    results.filter((result) => !result.allowed),
    [],
  );
  for (const result of results)
    assert.deepEqual(Object.keys(result.updates).sort(), ["address", "name"]);
  for (const id of [2085, 2088])
    assert.equal(
      results.find((result) => result.storeId === id)?.allowed,
      true,
    );
});

function applyFixture() {
  const base = fixture();
  const evidence: ReviewedIdentityEvidence[] = Array.from(
    { length: 62 },
    (_, index) => {
      const row = {
        ...base.row,
        id: 3000 + index,
        name: `검증식당${index}천호`,
        phone_number: `02-7000-${1000 + index}`,
      };
      const source = {
        ...base.observation,
        sourceId: `reviewed-${index}`,
        name: `검증식당${index}`,
        phone: row.phone_number,
      };
      return {
        storeId: row.id,
        classification: "actionable_identity_correction",
        currentSavedRow: { ...row },
        originalPreUpdateRow: { ...row },
        currentSource: source,
        candidateIdentityCorrection: {
          kind: "bounded_literal_legacy_location_suffix_identity_corroboration",
          sourceId: source.sourceId,
        },
      };
    },
  );
  const identities = [
    ...evidence.map((item) => item.currentSavedRow),
    ...base.fullRows.slice(1, 401),
  ];
  const rows: RemainingIdentityDatabaseRow[] = identities.map((row, index) => ({
    ...row,
    updated_at: "2026-10-01T01:02:03.000Z",
    naver_place_id: `100${index}`,
    kakao_place_id: `200${index}`,
    naver_rating: 4.1,
    kakao_rating: 4.2,
    refill_items: [
      { name: "그대로 유지", price: "12,000원", price_numeric: 12000 },
    ],
    position_lat: 37.5,
    position_lng: 127,
    position_x: 127,
    position_y: 37.5,
    geom: "unchanged-geometry",
    open_hours: "기존 영업시간",
    break_time: "기존 휴식시간",
    image_urls: ["https://example.test/preserved.jpg"],
    created_at: "2025-01-01T00:00:00Z",
  }));
  const inputs: RemainingIdentityApplyInputs = {
    evidence,
    sources: [
      ...evidence.map((item) => item.currentSource),
      ...base.fullSources.slice(1, 400),
    ],
    originalRows: structuredClone(identities),
    savedRows: structuredClone(identities),
  };
  const events: string[] = [];
  const backups: RemainingIdentityDatabaseRow[][] = [];
  const checkpoints: RemainingIdentityApplyReceipt[][] = [];
  const writes: Array<{
    expected: Parameters<RemainingIdentityDatabase["compareAndSet"]>[0];
    updates: Parameters<RemainingIdentityDatabase["compareAndSet"]>[1];
  }> = [];
  const hooks = {
    readAll: (_count: number) => {},
    afterRead: (_row: RemainingIdentityDatabaseRow) => {},
  };
  let readCount = 0;
  const db: RemainingIdentityDatabase = {
    async readAll() {
      events.push("read-all");
      hooks.readAll(++readCount);
      return structuredClone(rows);
    },
    async read(id) {
      events.push(`read:${id}`);
      const row = structuredClone(rows.find((item) => item.id === id)!);
      hooks.afterRead(row);
      return row;
    },
    async compareAndSet(expected, updates) {
      events.push(`cas:${expected.id}`);
      writes.push(structuredClone({ expected, updates }));
      const row = rows.find((item) => item.id === expected.id)!;
      if (
        !Object.entries(expected).every(
          ([field, value]) => row[field] === value,
        )
      )
        return "conflict";
      Object.assign(row, updates);
      for (const field of ["naver_place_id", "kakao_place_id"] as const) {
        if (Object.hasOwn(row, field)) row[field] = null;
      }
      return "written";
    },
  };
  const options = {
    now: () => now,
    previousReceipts: undefined as RemainingIdentityApplyReceipt[] | undefined,
    async backup(snapshot: RemainingIdentityDatabaseRow[]) {
      events.push("backup");
      backups.push(structuredClone(snapshot));
    },
    async checkpoint(receipts: RemainingIdentityApplyReceipt[]) {
      events.push("checkpoint");
      checkpoints.push(structuredClone(receipts));
    },
  };
  return {
    inputs,
    rows,
    events,
    backups,
    checkpoints,
    writes,
    hooks,
    db,
    options,
    run: () => executeRemainingIdentityCorrections(inputs, db, options),
  };
}

function canonicalizeOtherCases(
  input: ReturnType<typeof applyFixture>,
  start = 1,
) {
  for (let index = start; index < 62; index++) {
    input.rows[index].name = input.inputs.sources[index].name!;
    input.rows[index].address = input.inputs.sources[index].address!;
    input.rows[index].naver_place_id = null;
    input.rows[index].kakao_place_id = null;
  }
}

test("apply backs up all fresh rows before any write and verifies all62 using the same pure validator", async () => {
  const input = applyFixture();
  const original = structuredClone(input.rows);
  const sourceInputs = structuredClone(input.inputs);
  const receipts = await input.run();
  assert.equal(receipts.length, 62);
  assert.equal(receipts.filter((item) => item.status === "applied").length, 62);
  assert.equal(input.writes.length, 62);
  assert.equal(input.events.filter((event) => event === "read-all").length, 63);
  assert.deepEqual(input.backups, [original]);
  assert.deepEqual(input.events.slice(0, 3), [
    "read-all",
    "backup",
    "checkpoint",
  ]);
  for (const [index, write] of input.writes.entries()) {
    assert.deepEqual(Object.keys(write.updates).sort(), [
      "address",
      "name",
      "updated_at",
    ]);
    assert.deepEqual(write.expected, {
      id: original[index].id,
      name: original[index].name,
      address: original[index].address,
      phone_number: original[index].phone_number,
      updated_at: original[index].updated_at,
    });
    assert.deepEqual(input.rows[index], {
      ...original[index],
      ...write.updates,
      naver_place_id: null,
      kakao_place_id: null,
    });
    assert.equal(receipts[index].validation.allowed, true);
    assert.deepEqual(receipts[index].verificationMismatches, []);
    assert.deepEqual(receipts[index].invalidatedPlaceIds, [
      "naver_place_id",
      "kakao_place_id",
    ]);
    const stages = input.checkpoints.map(
      (checkpoint) => checkpoint[index].status,
    );
    assert.ok(
      stages.indexOf("write_pending") < stages.indexOf("written_unverified"),
    );
    assert.ok(stages.indexOf("written_unverified") < stages.indexOf("applied"));
  }
  assert.deepEqual(input.rows.slice(62), original.slice(62));
  assert.deepEqual(input.inputs, sourceInputs);
});

test("apply accepts unrelated16 identity changes and null updated_at without requiring historical whole-pool equality", async () => {
  const input = applyFixture();
  canonicalizeOtherCases(input);
  input.rows[0].updated_at = null;
  input.rows[0].naver_place_id = null;
  input.rows[0].kakao_place_id = null;
  for (let index = 62; index < 78; index++) {
    input.rows[index].name = `부모가 검증한 새 이름 ${index}`;
    input.rows[index].address = "서울특별시 강동구 천호대로 101";
  }
  const receipts = await input.run();
  assert.equal(receipts[0].status, "applied");
  assert.equal(input.writes[0].expected.updated_at, null);
  assert.equal(input.backups[0].length, 462);
  assert.equal(input.backups[0][62].name, input.rows[62].name);
});

test("no apply writes occur when the full backup or initial atomic receipt fails", async () => {
  for (const stage of ["backup", "checkpoint"] as const) {
    const input = applyFixture();
    input.options[stage] = async () => {
      throw new Error("disk unavailable");
    };
    await assert.rejects(input.run(), /disk unavailable/);
    assert.equal(input.writes.length, 0);
  }
});

test("apply rejects incomplete snapshots and wrong scopes before any backup or writes", async () => {
  const partial = applyFixture();
  partial.rows.pop();
  await assert.rejects(
    partial.run(),
    /fresh-full-462-database-snapshot-invalid/,
  );
  assert.equal(partial.backups.length, 0);
  assert.equal(partial.writes.length, 0);
  const wrongScope = applyFixture();
  wrongScope.inputs.evidence = wrongScope.inputs.evidence.slice(1);
  await assert.rejects(
    wrongScope.run(),
    /apply-scope-or-evidence-pool-invalid/,
  );
  assert.deepEqual(wrongScope.events, []);
});

test("apply rechecks candidate original evidence, never trusting a saved allowed classification", async () => {
  const input = applyFixture();
  canonicalizeOtherCases(input);
  input.inputs.originalRows[0].address = "서울특별시 강동구 다른로 천호동";
  const receipts = await input.run();
  assert.equal(receipts[0].status, "held");
  assert.equal(
    receipts[0].reason,
    "original-artifact-evidence-snapshot-mismatch",
  );
  assert.equal(input.writes.length, 0);
});

test("apply fresh-before holds a candidate whose full row changed after the new backup", async () => {
  for (const field of [
    "updated_at",
    "refill_items",
    "position_lat",
    "naver_rating",
  ]) {
    const input = applyFixture();
    canonicalizeOtherCases(input);
    input.hooks.readAll = (count) => {
      if (count === 2)
        input.rows[0][field] =
          field === "updated_at" ? now : field === "refill_items" ? [] : 0;
    };
    const receipts = await input.run();
    assert.equal(receipts[0].status, "held");
    assert.equal(receipts[0].reason, "full-row-drift-after-backup");
    assert.equal(input.writes.length, 0);
  }
});

test("apply recomputes global uniqueness from the entire fresh462 pool immediately before each write", async () => {
  const input = applyFixture();
  canonicalizeOtherCases(input);
  input.hooks.readAll = (count) => {
    if (count === 2) input.rows[461].phone_number = input.rows[0].phone_number;
  };
  const receipts = await input.run();
  assert.equal(receipts[0].status, "held");
  assert.equal(receipts[0].reason, "phone-shared-across-production-stores");
  assert.equal(input.writes.length, 0);
});

test("apply retains execution-clock freshness after both backup and write-intent checkpoint", async () => {
  for (const stage of ["backup", "pending"] as const) {
    const input = applyFixture();
    canonicalizeOtherCases(input);
    let clock = now;
    input.options.now = () => clock;
    const expire = () => {
      clock = new Date(
        Date.parse(input.inputs.sources[0].observedAt) + day + 1,
      ).toISOString();
    };
    if (stage === "backup") {
      const backup = input.options.backup;
      input.options.backup = async (rows) => {
        await backup(rows);
        expire();
      };
    } else {
      const checkpoint = input.options.checkpoint;
      input.options.checkpoint = async (receipts) => {
        await checkpoint(receipts);
        if (receipts[0].status === "write_pending") expire();
      };
    }
    const receipts = await input.run();
    assert.equal(receipts[0].status, "held");
    assert.equal(receipts[0].reason, "source-observation-older-than-24-hours");
    assert.equal(input.writes.length, 0);
  }
});

test("known zero-row CAS conflicts are recorded once and never reported as applied", async () => {
  const input = applyFixture();
  canonicalizeOtherCases(input);
  let calls = 0;
  input.db.compareAndSet = async () => {
    calls++;
    return "conflict";
  };
  const receipts = await input.run();
  assert.equal(calls, 1);
  assert.equal(receipts[0].status, "conflict");
  assert.equal(receipts[0].reason, "compare-and-set-conflict-no-retry");
  assert.equal(
    input.events.some((event) => event.startsWith("read:")),
    false,
  );
});

test("an unknown write aborts remaining rows, persists review state, and cannot retry across repeated invocations", async () => {
  const input = applyFixture();
  const compareAndSet = input.db.compareAndSet;
  input.db.compareAndSet = async (expected, updates) => {
    await compareAndSet(expected, updates);
    throw new Error("response lost after mutation");
  };
  await assert.rejects(input.run(), /apply-aborted-inspect-receipt-no-retry/);
  assert.equal(input.writes.length, 1);
  const failed = input.checkpoints.at(-1)!;
  assert.equal(failed[0].status, "failed");
  assert.equal(failed[0].requiresManualReview, true);
  assert.equal(failed[1].status, "planned");
  canonicalizeOtherCases(input);
  input.db.compareAndSet = compareAndSet;
  input.options.previousReceipts = failed;
  for (let index = 0; index < 3; index++) {
    const regenerated = await input.run();
    assert.equal(regenerated[0].status, "held");
    assert.equal(regenerated[0].requiresManualReview, true);
    assert.match(regenerated[0].reason, /previous-write-unverified/);
    assert.equal(input.writes.length, 1);
    input.options.previousReceipts = regenerated;
  }
});

test("missing read-back and unexpected menu changes abort without a second mutation", async () => {
  for (const mode of ["missing", "menu-change", "read-error"] as const) {
    const input = applyFixture();
    if (mode === "missing") input.db.read = async () => null;
    else if (mode === "read-error")
      input.db.read = async () => {
        throw new Error("lost read");
      };
    else
      input.hooks.afterRead = (row) => {
        row.refill_items = [];
      };
    await assert.rejects(input.run(), /apply-aborted-inspect-receipt-no-retry/);
    assert.equal(input.writes.length, 1);
    assert.equal(input.checkpoints.at(-1)![0].status, "failed");
    assert.equal(input.checkpoints.at(-1)![0].requiresManualReview, true);
    if (mode === "menu-change")
      assert.deepEqual(input.checkpoints.at(-1)![0].verificationMismatches, [
        "refill_items",
      ]);
  }
});

test("full-row verification rejects all unrelated changes, missing fields, wrong timestamp, or uncleared/replaced IDs", () => {
  const before = applyFixture().rows[0];
  const updates = {
    name: "검증식당0",
    address: "서울특별시 강동구 구천면로 140 8층",
    updated_at: now,
  };
  const expected = {
    ...before,
    ...updates,
    naver_place_id: null,
    kakao_place_id: null,
  };
  assert.equal(
    verifyRemainingIdentityResult(before, updates, expected).valid,
    true,
  );
  for (const [field, value] of Object.entries({
    phone_number: "02-1234-5678",
    naver_rating: 5,
    kakao_rating: null,
    refill_items: [],
    position_lat: 1,
    position_lng: 2,
    geom: "changed",
    image_urls: [],
    open_hours: "changed",
    naver_place_id: before.naver_place_id,
    kakao_place_id: "new-unverified-id",
    updated_at: "2026-11-01T08:00:01Z",
    new_column: "injected",
  })) {
    const result = verifyRemainingIdentityResult(before, updates, {
      ...expected,
      [field]: value,
    });
    assert.equal(result.valid, false, field);
    assert.ok(result.mismatches.includes(field), field);
  }
  const missing: RemainingIdentityDatabaseRow = { ...expected };
  delete missing.refill_items;
  assert.deepEqual(
    verifyRemainingIdentityResult(before, updates, missing).mismatches,
    ["refill_items"],
  );
});

test("apply permits an undeployed optional place-ID schema and preserves both absent columns", async () => {
  const input = applyFixture();
  canonicalizeOtherCases(input);
  for (const row of input.rows) {
    delete row.naver_place_id;
    delete row.kakao_place_id;
  }
  const receipts = await input.run();
  assert.equal(receipts[0].status, "applied");
  assert.equal(input.writes.length, 1);
  assert.deepEqual(receipts[0].verificationMismatches, []);
  assert.deepEqual(receipts[0].invalidatedPlaceIds, []);
  for (const row of [input.backups[0][0], input.rows[0], receipts[0].after!]) {
    assert.equal(Object.hasOwn(row, "naver_place_id"), false);
    assert.equal(Object.hasOwn(row, "kakao_place_id"), false);
  }
});

test("optional place-ID verification rejects injected or removed columns and only clears fields present before", () => {
  const base = applyFixture().rows[0];
  const updates = {
    name: "검증식당0",
    address: "서울특별시 강동구 구천면로 140 8층",
    updated_at: now,
  };
  for (const absent of [
    ["naver_place_id"],
    ["kakao_place_id"],
    ["naver_place_id", "kakao_place_id"],
  ]) {
    const before: RemainingIdentityDatabaseRow = { ...base };
    for (const field of absent) delete before[field];
    const after: RemainingIdentityDatabaseRow = { ...before, ...updates };
    for (const field of ["naver_place_id", "kakao_place_id"] as const) {
      if (Object.hasOwn(before, field)) after[field] = null;
    }
    const valid = verifyRemainingIdentityResult(before, updates, after);
    assert.equal(valid.valid, true);
    assert.deepEqual(
      valid.invalidatedPlaceIds,
      ["naver_place_id", "kakao_place_id"].filter(
        (field) => !absent.includes(field),
      ),
    );
    for (const field of absent) {
      const injected = verifyRemainingIdentityResult(before, updates, {
        ...after,
        [field]: null,
      });
      assert.equal(injected.valid, false);
      assert.deepEqual(injected.mismatches, [field]);
    }
  }
  const removed = {
    ...base,
    ...updates,
    naver_place_id: null,
    kakao_place_id: null,
  } as RemainingIdentityDatabaseRow;
  delete removed.naver_place_id;
  assert.deepEqual(
    verifyRemainingIdentityResult(base, updates, removed).mismatches,
    ["naver_place_id"],
  );
  const unchanged = { name: base.name, address: base.address, updated_at: now };
  assert.equal(
    verifyRemainingIdentityResult(base, unchanged, { ...base, updated_at: now })
      .valid,
    true,
  );
  assert.deepEqual(
    verifyRemainingIdentityResult(base, unchanged, {
      ...base,
      updated_at: now,
      naver_place_id: null,
    }).mismatches,
    ["naver_place_id"],
  );
});

test("reinvocation regenerates all62 and holds canonical rows without duplicate writes", async () => {
  const input = applyFixture();
  const first = await input.run();
  input.options.previousReceipts = first;
  const again = await input.run();
  assert.equal(again.filter((receipt) => receipt.status === "held").length, 62);
  assert.ok(
    again.every(
      (receipt) =>
        receipt.reason === "already-canonical-identity-no-duplicate-write" &&
        receipt.hasVerifiedApplication === true,
    ),
  );
  assert.equal(input.writes.length, 62);
});

test("verified application history survives canonical reruns and permanently holds a later external revert", async () => {
  for (const canonicalRuns of [1, 3]) {
    const input = applyFixture();
    canonicalizeOtherCases(input);
    const original = structuredClone(input.rows[0]);
    let receipts = await input.run();
    assert.equal(receipts[0].status, "applied");
    assert.equal(receipts[0].hasVerifiedApplication, true);
    assert.ok(
      receipts.slice(1).every((receipt) => !receipt.hasVerifiedApplication),
    );
    for (let index = 0; index < canonicalRuns; index++) {
      input.options.previousReceipts = JSON.parse(JSON.stringify(receipts));
      receipts = await input.run();
      assert.equal(receipts[0].status, "held");
      assert.equal(
        receipts[0].reason,
        "already-canonical-identity-no-duplicate-write",
      );
      assert.equal(receipts[0].hasVerifiedApplication, true);
      assert.equal(receipts[0].requiresManualReview, undefined);
      assert.equal(input.checkpoints.at(-1)![0].hasVerifiedApplication, true);
      assert.equal(input.writes.length, 1);
    }
    Object.assign(input.rows[0], original);
    for (let index = 0; index < 3; index++) {
      input.options.previousReceipts = JSON.parse(JSON.stringify(receipts));
      receipts = await input.run();
      assert.equal(receipts[0].status, "held");
      assert.equal(receipts[0].hasVerifiedApplication, true);
      assert.equal(receipts[0].requiresManualReview, true);
      assert.match(
        receipts[0].reason,
        index === 0
          ? /previously-applied-identity-drift/
          : /previous-write-unverified/,
      );
      assert.deepEqual(receipts[0].updates, {});
      assert.deepEqual(input.rows[0], original);
      assert.equal(input.checkpoints.at(-1)![0].requiresManualReview, true);
      assert.equal(input.writes.length, 1);
    }
  }
});

test("a previously verified applied row reverted by another writer is held, not written twice", async () => {
  const input = applyFixture();
  canonicalizeOtherCases(input);
  input.options.previousReceipts = [
    {
      storeId: input.rows[0].id,
      sourceId: input.inputs.sources[0].sourceId,
      status: "applied",
      reason: "previously verified",
      updates: {},
      validation: { allowed: false, reason: "not replayed", updates: {} },
    },
  ];
  const receipts = await input.run();
  assert.equal(receipts[0].status, "held");
  assert.equal(receipts[0].requiresManualReview, true);
  assert.match(receipts[0].reason, /previously-applied-identity-drift/);
  assert.equal(input.writes.length, 0);
});

function requestUrl(input: Parameters<typeof fetch>[0]): URL {
  return new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );
}

test("database adapter fetches full rows in bounded pages and sends only identity fields with null-safe CAS", async () => {
  const rows = applyFixture().rows;
  const calls: Array<{ url: URL; init?: RequestInit }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = requestUrl(input);
    calls.push({ url, init });
    const patch = init?.method === "PATCH";
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? rows.length);
    const payload = patch
      ? [{ id: rows[0].id }]
      : rows.slice(offset, offset + limit);
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "content-range": `${offset}-${offset + payload.length - 1}/${rows.length}`,
      },
    });
  };
  const db = createRemainingIdentityDatabase(
    "https://offline.example.test",
    "offline-test-key",
    fetcher,
  );
  assert.deepEqual(await db.readAll(), rows);
  assert.deepEqual(
    calls.map((call) => [
      call.url.searchParams.get("offset"),
      call.url.searchParams.get("limit"),
    ]),
    [
      ["0", "200"],
      ["200", "200"],
      ["400", "62"],
    ],
  );
  const expected = {
    id: rows[0].id,
    name: rows[0].name,
    address: rows[0].address,
    phone_number: null,
    updated_at: null,
  };
  const updates = {
    name: "검증식당0",
    address: "서울특별시 강동구 구천면로 140 8층",
    updated_at: now,
  };
  assert.equal(await db.compareAndSet(expected, updates), "written");
  const mutation = calls.at(-1)!;
  for (const [field, value] of Object.entries(expected))
    assert.equal(
      mutation.url.searchParams.get(field),
      value === null ? "is.null" : `eq.${value}`,
    );
  assert.deepEqual(JSON.parse(mutation.init!.body as string), updates);
  assert.equal(mutation.url.searchParams.get("select"), "id");
});

test("database adapter rejects capped or changing full counts and never retries unknown writes", async () => {
  for (const mode of ["capped", "changed-count"] as const) {
    const rows = applyFixture().rows;
    let calls = 0;
    const fetcher: typeof fetch = async (input) => {
      calls++;
      const offset = Number(requestUrl(input).searchParams.get("offset") ?? 0);
      const payload = rows.slice(
        offset,
        offset + (mode === "capped" ? 100 : 200),
      );
      return new Response(JSON.stringify(payload), {
        headers: {
          "content-type": "application/json",
          "content-range": `${offset}-${offset + payload.length - 1}/${calls === 2 ? 463 : 462}`,
        },
      });
    };
    const db = createRemainingIdentityDatabase(
      "https://offline.example.test",
      "offline-test-key",
      fetcher,
    );
    await assert.rejects(
      db.readAll(),
      /fresh-full-database-read-or-pagination-failed/,
    );
    assert.equal(calls, mode === "capped" ? 1 : 2);
  }
  let attempts = 0;
  const fetcher: typeof fetch = async () => {
    attempts++;
    return new Response(
      JSON.stringify({ message: "private server error not forwarded" }),
      { status: 503, headers: { "content-type": "application/json" } },
    );
  };
  const db = createRemainingIdentityDatabase(
    "https://offline.example.test",
    "offline-test-key",
    fetcher,
  );
  const row = applyFixture().rows[0];
  await assert.rejects(
    db.compareAndSet(row, {
      name: "식당",
      address: "서울특별시 강동구 구천면로 140",
      updated_at: now,
    }),
    /write-outcome-unknown-no-retry/,
  );
  assert.equal(attempts, 1);
});
