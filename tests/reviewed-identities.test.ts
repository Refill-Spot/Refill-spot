import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  buildReviewedIdentityPlan,
  executeReviewedIdentities,
  reviewedIdentitySources,
  verifyReviewedIdentityResult,
  type ReviewedIdentityDatabase,
  type ReviewedIdentityDecision,
  type ReviewedIdentityInputs,
} from "../scripts/apply-reviewed-identities";
import {
  buildStoreRefreshPlan,
  type StoreLiveObservation,
  type StoreRefreshRow,
  type StoreSourceMapping,
} from "../lib/store-refresh";

const now = "2026-11-01T07:30:00.000Z";
const createdAt = "2026-10-28T11:02:07.445Z";
const attemptedAt = "2026-10-28T11:02:08.445Z";
const verifiedAt = "2026-10-28T11:02:09.445Z";
const runId = "2026-10-28T11-02-07-489Z-fc2bbe11-1789-4d54-9c4c-d8891073d05d";
const backupPath = `logs/held-identity-applied.json.${runId}.backup.json`;
const ids = Object.keys(reviewedIdentitySources).map(Number);

function row(id: number): StoreRefreshRow {
  return {
    id,
    name: "무관한 가게",
    address: "서울특별시 중랑구 봉우재로43길 100",
    phone_number: null,
    position_lat: 37.59,
    position_lng: 127.09,
    position_x: 127.09,
    position_y: 37.59,
    geom: { type: "Point", coordinates: [127.09, 37.59] },
    refill_items: [{ name: "기존 메뉴", price: "12,000원" }],
    open_hours: "기존 영업시간",
    break_time: "기존 휴식시간",
    image_urls: ["https://example.com/existing.jpg"],
    naver_rating: 4.5,
    kakao_rating: 4,
    naver_place_id: null,
    kakao_place_id: null,
    updated_at: "2025-07-07T00:00:00.000Z",
    created_at: "2025-07-07T00:00:00.000Z",
  };
}

function fixture(): {
  current: StoreRefreshRow[];
  inputs: ReviewedIdentityInputs;
} {
  const oldSources: StoreLiveObservation[] = ids.map((id, index) => ({
    sourceId:
      reviewedIdentitySources[id as keyof typeof reviewedIdentitySources],
    status: "success",
    observedAt: "2026-10-28T10:43:16.000Z",
    name: `증명된 가게 ${index}`,
    address: `서울특별시 중랑구 봉우재로43길 ${index + 1} 1층`,
    phone: `02-1234-${String(1000 + index)}`,
  }));
  const oldRows: StoreRefreshRow[] = [
    ...ids.map((id, index) => ({
      ...row(id),
      name: `${oldSources[index].name}상봉동`,
      address: "서울특별시 중랑구 상봉동 봉우재로43길",
      phone_number: oldSources[index].phone!,
    })),
    ...Array.from({ length: 439 - ids.length }, (_, index) =>
      row(10_000 + index),
    ),
  ];
  const mapping: StoreSourceMapping = {
    records: ids.map((id, index) => ({
      storeId: id,
      status: "historical_candidate",
      candidates: [{ sourceId: oldSources[index].sourceId }],
    })),
  };
  const oldPlan = buildStoreRefreshPlan(
    oldRows,
    mapping,
    { records: oldSources },
    createdAt,
  );
  const receipts: ReviewedIdentityInputs["originalReport"]["receipts"] =
    oldPlan.rows.map((planned) => {
      const old = oldRows.find((item) => item.id === planned.storeId)!;
      return planned.status === "update"
        ? {
            ...planned,
            status: "applied",
            attemptedAt,
            verifiedAt,
            verificationMismatches: [],
            after: {
              ...structuredClone(old),
              ...structuredClone(planned.updates),
              updated_at: attemptedAt,
            },
          }
        : { ...planned, status: "held" };
    });
  const current: StoreRefreshRow[] = [
    ...oldRows.map((old) =>
      structuredClone(
        receipts.find((item) => item.storeId === old.id)?.after ?? old,
      ),
    ),
    ...Array.from({ length: 23 }, (_, index) => row(20_000 + index)),
  ];
  const daily: StoreLiveObservation[] = [
    ...oldSources.map((source) => ({ ...source, observedAt: now })),
    ...Array.from(
      { length: 459 - ids.length },
      (_, index): StoreLiveObservation => ({
        sourceId: `unrelated-source-${index}`,
        status: "source_unavailable",
        observedAt: now,
      }),
    ),
  ];
  const inputs: ReviewedIdentityInputs = {
    review: {
      scope: {
        originalPreUpdateReceipt: "logs/held-identity-applied.json",
        originalPreUpdateBackup: backupPath,
        productionSnapshotRows: 462,
      },
      records: ids.map((id, index) => ({
        storeId: id,
        currentSavedRow: structuredClone(
          current.find((item) => item.id === id)!,
        ),
        originalPreUpdateRow: structuredClone(
          oldRows.find((item) => item.id === id)!,
        ),
        currentSource: structuredClone(daily[index]),
        sourceEvidence: [
          structuredClone(daily[index]),
          structuredClone(oldSources[index]),
        ],
        candidateIdentityCorrection: { sourceId: oldSources[index].sourceId },
      })),
    },
    mapping: structuredClone(mapping),
    daily: { records: daily },
    savedSources: [{ records: structuredClone(oldSources) }],
    originalBackup: {
      version: 1,
      runId,
      createdAt,
      mode: "apply",
      rows: oldRows,
      mapping,
      observations: { records: oldSources },
      plan: JSON.parse(JSON.stringify(oldPlan)),
    },
    originalReport: {
      version: 1,
      runId,
      generatedAt: createdAt,
      updatedAt: "2026-10-28T11:02:10.445Z",
      mode: "apply",
      phase: "complete",
      backup: resolve(backupPath),
      allStoresAccounted: true,
      receipts,
    },
  };
  return { current, inputs };
}

function target(f = fixture(), clock = now) {
  return buildReviewedIdentityPlan(f.current, f.inputs, clock).find(
    (item) => item.storeId === ids[0],
  )!;
}
function assertHeld(f: ReturnType<typeof fixture>, reason: string) {
  const decision = target(f);
  assert.equal(decision.status, "held");
  assert.equal(decision.reason, reason);
  assert.deepEqual(decision.updates, {});
}
function bindReview(f: ReturnType<typeof fixture>) {
  f.inputs.review.records[0].currentSavedRow = structuredClone(f.current[0]);
}

function harness(f = fixture()) {
  const state: StoreRefreshRow[] = structuredClone(f.current);
  const events: string[] = [];
  const snapshots: ReviewedIdentityDecision[][] = [];
  const writes: Array<{
    expected: Parameters<ReviewedIdentityDatabase["compareAndSet"]>[0];
    updates: Parameters<ReviewedIdentityDatabase["compareAndSet"]>[1];
  }> = [];
  const db: ReviewedIdentityDatabase = {
    async readAll() {
      events.push("read-all");
      return structuredClone(state);
    },
    async read(id) {
      events.push(`read:${id}`);
      return structuredClone(state.find((item) => item.id === id) ?? null);
    },
    async compareAndSet(expected, updates) {
      events.push(`write:${expected.id}`);
      writes.push(structuredClone({ expected, updates }));
      const current = state.find((item) => item.id === expected.id)!;
      if (
        !Object.entries(expected).every(
          ([key, value]) => current[key] === value,
        )
      )
        return "conflict";
      Object.assign(current, updates, {
        naver_place_id: null,
        kakao_place_id: null,
      });
      return "written";
    },
  };
  const options = {
    apply: true,
    now: () => now,
    async backup(rows: StoreRefreshRow[], plan: ReviewedIdentityDecision[]) {
      events.push("backup");
      assert.deepEqual(rows, f.current);
      assert.equal(plan.length, 16);
    },
    async checkpoint(rows: ReviewedIdentityDecision[]) {
      events.push("checkpoint");
      snapshots.push(structuredClone(rows));
    },
  };
  return { f, state, events, snapshots, writes, db, options };
}

test("plans exactly the fixed 16 source display names, including internal whitespace, without mutating inputs", () => {
  const f = fixture();
  const before = structuredClone(f);
  const decisions = buildReviewedIdentityPlan(f.current, f.inputs, now);
  assert.equal(decisions.length, 16);
  assert.deepEqual(
    decisions.map((item) => item.storeId),
    ids,
  );
  for (const decision of decisions) {
    assert.equal(decision.status, "planned");
    const source = f.inputs.daily.records.find(
      (item) => item.sourceId === decision.sourceId,
    )!;
    assert.deepEqual(decision.updates, { name: source.name });
  }
  assert.deepEqual(f, before);
});

test("classification or extra review rows cannot expand the closed scope", () => {
  const f = fixture();
  f.inputs.review.records.push({
    ...structuredClone(f.inputs.review.records[0]),
    storeId: 9999,
  });
  const decisions = buildReviewedIdentityPlan(f.current, f.inputs, now);
  assert.equal(decisions.length, 16);
  assert.ok(decisions.every((item) => item.storeId !== 9999));
  f.inputs.review.records[0].candidateIdentityCorrection!.sourceId =
    "other-source";
  assertHeld(f, "review-does-not-bind-current-and-original-evidence");
});

test("a duplicate complete phone anywhere in the full current DB holds the target", () => {
  const f = fixture();
  f.current[f.current.length - 1].phone_number = "+82 (2) 1234-1000";
  assertHeld(f, "phone-not-unique-across-full-database-and-sources");
});

test("an unrelated daily source sharing the phone holds even outside the 182 held cases", () => {
  const f = fixture();
  Object.assign(f.inputs.daily.records.at(-1)!, {
    status: "success",
    phone: "0212341000",
  });
  assertHeld(f, "phone-not-unique-across-full-database-and-sources");
});

test("latest successful distinct saved sources participate in uniqueness, including after a newer failure", () => {
  const f = fixture();
  f.inputs.savedSources.push({
    records: [
      {
        sourceId: "source-not-in-daily",
        status: "success",
        observedAt: "2026-10-31T10:00:00.000Z",
        phone: "02-1234-1000",
      },
      {
        sourceId: "source-not-in-daily",
        status: "source_unavailable",
        observedAt: now,
      },
    ],
  });
  assertHeld(f, "phone-not-unique-across-full-database-and-sources");
});

test("repeated versions of one source are deduplicated; obsolete phones of other sources are not current owners", () => {
  const f = fixture();
  f.inputs.savedSources.push({
    records: [
      structuredClone(f.inputs.daily.records[0]),
      structuredClone(f.inputs.daily.records[0]),
      {
        sourceId: "other",
        status: "success",
        observedAt: "2026-10-30T00:00:00.000Z",
        phone: "02-1234-1000",
      },
      {
        sourceId: "other",
        status: "success",
        observedAt: now,
        phone: "02-8888-8888",
      },
    ],
  });
  assert.equal(target(f).status, "planned");
});

test("latest unavailable or equally timed conflicting source evidence never falls back to an older success", () => {
  for (const status of [
    "source_unavailable",
    "missing_menu",
    "parse_failure",
  ] as const) {
    const f = fixture();
    f.inputs.savedSources.push({
      records: [
        {
          sourceId: reviewedIdentitySources[1873],
          status,
          observedAt: "2026-11-01T07:30:00.001Z",
        },
      ],
    });
    assert.equal(
      target(f, "2026-11-01T07:31:00.000Z").reason,
      "latest-source-not-successful",
    );
  }
  const f = fixture();
  f.inputs.savedSources.push({
    records: [{ ...f.inputs.daily.records[0], phone: "02-9999-9999" }],
  });
  assertHeld(f, "latest-source-missing-or-conflicting");
});

test("24h boundary is inclusive; expired, future and invalid source times do not authorize normalization", () => {
  const f = fixture();
  const edge = new Date(Date.parse(now) + 86_400_000).toISOString();
  assert.equal(target(f, edge).status, "planned");
  assert.equal(
    target(f, new Date(Date.parse(edge) + 1).toISOString()).reason,
    "latest-source-not-within-24-hours",
  );
  assert.equal(
    target(f, new Date(Date.parse(now) - 1).toISOString()).reason,
    "latest-source-not-within-24-hours",
  );
  f.inputs.daily.records[0].observedAt = "not-an-instant";
  assertHeld(f, "source-pool-contract-invalid");
});

test("full address including floor must agree with both current and the original applied full address", () => {
  const f = fixture();
  f.inputs.daily.records[0].address = "서울특별시 중랑구 봉우재로43길 1 2층";
  f.inputs.review.records[0].currentSource = structuredClone(
    f.inputs.daily.records[0],
  );
  f.inputs.review.records[0].sourceEvidence.push(
    structuredClone(f.inputs.daily.records[0]),
  );
  assertHeld(f, "current-source-original-full-address-mismatch");
});

test("current name, address, phone and updated_at must still match the independently verified prior after", () => {
  for (const [key, value] of [
    ["name", "다른 브랜드상봉동"],
    ["address", "서울특별시 중랑구 봉우재로43길 999"],
    ["phone_number", "02-9999-9999"],
    ["updated_at", now],
  ] as const) {
    const f = fixture();
    f.current[0][key] = value;
    bindReview(f);
    assertHeld(f, "current-identity-drifted-from-previous-verified-after");
  }
});

test("matching address and phone never authorize a new brand, removed punctuation or stripped branch", () => {
  for (const name of ["다른 브랜드", "증명된가게0 새지점", "증명된 가게-0"]) {
    const f = fixture();
    f.inputs.daily.records[0].name = name;
    f.inputs.review.records[0].currentSource = structuredClone(
      f.inputs.daily.records[0],
    );
    f.inputs.review.records[0].sourceEvidence.push(
      structuredClone(f.inputs.daily.records[0]),
    );
    assertHeld(
      f,
      "not-exact-prior-source-name-plus-removed-neighborhood-token",
    );
  }
});

test("phone mismatch includes truncated phones and differs from formatting-only equality", () => {
  for (const value of ["02-9999-9999", "1234-1000", null]) {
    const f = fixture();
    f.inputs.daily.records[0].phone = value;
    f.inputs.review.records[0].currentSource = structuredClone(
      f.inputs.daily.records[0],
    );
    f.inputs.review.records[0].sourceEvidence.push(
      structuredClone(f.inputs.daily.records[0]),
    );
    assertHeld(f, "complete-phone-mismatch");
  }
});

test("missing source audit, stale review snapshot and non-one-to-one mapping are explicit holds", () => {
  const missing = fixture();
  missing.inputs.review.records[0].sourceEvidence = [];
  assertHeld(missing, "review-does-not-bind-current-and-original-evidence");
  const stale = fixture();
  stale.inputs.review.records[0].currentSavedRow.name = "예전 별칭";
  assertHeld(stale, "review-does-not-bind-current-and-original-evidence");
  const shared = fixture();
  shared.inputs.mapping.records.push({
    storeId: 99,
    status: "historical_candidate",
    candidates: [{ sourceId: reviewedIdentitySources[1873] }],
  });
  assertHeld(shared, "current-source-mapping-not-one-to-one");
  const wrong = fixture();
  wrong.inputs.mapping.records[0].candidates[0].sourceId = "wrong-source";
  assertHeld(wrong, "current-source-mapping-not-one-to-one");
});

test("incomplete DB and sampled daily observations cannot establish global uniqueness", () => {
  const f = fixture();
  f.current.pop();
  assertHeld(f, "full-current-database-snapshot-required");
  const sampled = fixture();
  sampled.inputs.daily.records = sampled.inputs.daily.records.slice(0, 16);
  assertHeld(sampled, "complete-source-pools-required");
});

test("original receipt header, row cardinality and reproducible plan bind the original snapshot", () => {
  for (const change of [
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalReport.runId = "another-run";
    },
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalReport.phase = "aborted";
    },
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalReport.backup = resolve("logs/other-backup.json");
    },
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalReport.receipts.pop();
    },
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalBackup.plan.rows.pop();
    },
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalBackup.plan.rows[0].updates.address =
        "서울특별시 중랑구 봉우재로43길 999";
    },
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalBackup.rows[0].address =
        "서울특별시 중랑구 상봉동을 포함한건물 봉우재로43길";
    },
  ]) {
    const f = fixture();
    change(f);
    assertHeld(f, "original-provenance-invalid-or-not-reproducible");
  }
});

test("later planner support for unrelated historical station holds does not invalidate the 16 proven decisions", () => {
  const f = fixture();
  const backup = f.inputs.originalBackup;
  const unrelated = backup.rows[16];
  unrelated.name = "별도 가게상봉역";
  unrelated.address = "서울특별시 중랑구 봉우재로43길";
  unrelated.phone_number = "02-9876-5432";
  backup.mapping.records.push({
    storeId: unrelated.id,
    status: "historical_candidate",
    candidates: [{ sourceId: "later-supported-station-case" }],
  });
  backup.observations.records.push({
    sourceId: "later-supported-station-case",
    status: "success",
    observedAt: "2026-10-28T10:43:16.000Z",
    name: "별도 가게",
    address: "서울특별시 중랑구 봉우재로43길 99",
    phone: unrelated.phone_number,
  });
  const recomputed = buildStoreRefreshPlan(
    backup.rows,
    backup.mapping,
    backup.observations,
    createdAt,
  );
  assert.equal(backup.plan.rows[16].status, "hold");
  assert.equal(recomputed.rows[16].status, "update");
  assert.equal(backup.plan.counts.changed, 16);
  assert.equal(recomputed.counts.changed, 17);
  const decisions = buildReviewedIdentityPlan(f.current, f.inputs, now);
  assert.equal(decisions.length, 16);
  assert.ok(decisions.every((decision) => decision.status === "planned"));
  assert.ok(decisions.every((decision) => decision.storeId !== unrelated.id));
});

test("prior applied flag alone is insufficient: before/after, verification, source and exact planned updates are recomputed", () => {
  for (const change of [
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalReport.receipts[0].status = "written_unverified";
    },
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalReport.receipts[0].verificationMismatches = [
        "phone_number",
      ];
    },
    (f: ReturnType<typeof fixture>) => {
      delete f.inputs.originalReport.receipts[0].verifiedAt;
    },
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalReport.receipts[0].verifiedAt =
        "2026-10-28T11:02:07.000Z";
    },
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalReport.receipts[0].after!.name = "다른 가게";
    },
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalReport.receipts[0].after!.image_urls = [];
    },
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalReport.receipts[0].updates.address =
        "서울특별시 중랑구 봉우재로43길 999";
    },
    (f: ReturnType<typeof fixture>) => {
      f.inputs.originalReport.receipts[0].sourceId = "different-source";
    },
  ]) {
    const f = fixture();
    change(f);
    assertHeld(f, "original-apply-not-fully-verified");
  }
});

test("dry-run never invokes mutation, but saves all before rows and all 16 decisions", async () => {
  const h = harness();
  h.options.apply = false;
  const receipts = await executeReviewedIdentities(h.f.inputs, h.db, h.options);
  assert.equal(receipts.filter((item) => item.status === "planned").length, 16);
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.events, ["read-all", "backup", "checkpoint"]);
  assert.deepEqual(h.state, h.f.current);
});

test("apply backs up first, checkpoints write intent, uses every identity CAS field, and preserves every other field", async () => {
  const h = harness();
  const receipts = await executeReviewedIdentities(h.f.inputs, h.db, h.options);
  assert.equal(receipts.filter((item) => item.status === "applied").length, 16);
  assert.equal(h.writes.length, 16);
  assert.deepEqual(h.events.slice(0, 6), [
    "read-all",
    "backup",
    "checkpoint",
    "read-all",
    "checkpoint",
    `write:${ids[0]}`,
  ]);
  assert.equal(h.snapshots[1][0].status, "write_pending");
  for (const write of h.writes) {
    assert.deepEqual(Object.keys(write.expected), [
      "id",
      "name",
      "address",
      "phone_number",
      "updated_at",
    ]);
    assert.deepEqual(Object.keys(write.updates), ["name", "updated_at"]);
    const before = h.f.current.find((item) => item.id === write.expected.id)!;
    assert.equal(write.expected.updated_at, before.updated_at);
    const after = h.state.find((item) => item.id === before.id)!;
    assert.deepEqual(after, {
      ...before,
      name: write.updates.name,
      updated_at: now,
    });
  }
  assert.deepEqual(
    h.state.filter((item) => !ids.includes(item.id)),
    h.f.current.filter((item) => !ids.includes(item.id)),
  );
});

test("backup failure prevents all writes; CAS conflicts are recorded without retry", async () => {
  const backupFailure = harness();
  backupFailure.options.backup = async () => {
    throw Error("disk-full");
  };
  await assert.rejects(
    executeReviewedIdentities(
      backupFailure.f.inputs,
      backupFailure.db,
      backupFailure.options,
    ),
    /disk-full/,
  );
  assert.equal(backupFailure.writes.length, 0);
  assert.equal(backupFailure.snapshots.length, 0);
  const h = harness();
  let calls = 0;
  h.db.compareAndSet = async () => {
    calls++;
    return "conflict";
  };
  const receipts = await executeReviewedIdentities(h.f.inputs, h.db, h.options);
  assert.equal(calls, 16);
  assert.ok(
    receipts.every(
      (item) =>
        item.status === "conflict" &&
        item.reason === "compare-and-set-conflict-no-retry",
    ),
  );
  assert.deepEqual(h.state, h.f.current);
});

test("pre-write reread detects a newly shared phone, nonidentity row drift, and source expiry", async () => {
  const duplicate = harness();
  const read = duplicate.db.readAll;
  let reads = 0;
  duplicate.db.readAll = async () => {
    if (++reads === 2)
      duplicate.state.at(-1)!.phone_number = duplicate.state[0].phone_number;
    return read();
  };
  const receipts = await executeReviewedIdentities(
    duplicate.f.inputs,
    duplicate.db,
    duplicate.options,
  );
  assert.equal(
    receipts[0].reason,
    "phone-not-unique-across-full-database-and-sources",
  );
  assert.ok(duplicate.writes.every((write) => write.expected.id !== ids[0]));
  const drift = harness();
  const driftRead = drift.db.readAll;
  let driftReads = 0;
  drift.db.readAll = async () => {
    if (++driftReads === 2) drift.state[0].open_hours = "동시 편집";
    return driftRead();
  };
  const drifted = await executeReviewedIdentities(
    drift.f.inputs,
    drift.db,
    drift.options,
  );
  assert.equal(drifted[0].reason, "current-row-changed-after-backup");
  assert.ok(drift.writes.every((write) => write.expected.id !== ids[0]));
  const expired = harness();
  let clockReads = 0;
  expired.options.now = () =>
    ++clockReads === 1 ? now : "2026-11-02T07:30:00.001Z";
  const stale = await executeReviewedIdentities(
    expired.f.inputs,
    expired.db,
    expired.options,
  );
  assert.ok(stale.every((item) => item.status === "held"));
  assert.equal(expired.writes.length, 0);
});

test("write-intent checkpoint expiry is durably held before CAS while the exact 24h boundary remains valid", async () => {
  for (const expired of [false, true]) {
    const h = harness();
    let clock = now;
    h.options.now = () => clock;
    const checkpoint = h.options.checkpoint;
    h.options.checkpoint = async (rows) => {
      await checkpoint(rows);
      if (rows[0].status === "write_pending") {
        clock = expired
          ? "2026-11-02T07:30:00.001Z"
          : "2026-11-02T07:30:00.000Z";
      }
    };
    const receipts = await executeReviewedIdentities(
      h.f.inputs,
      h.db,
      h.options,
    );
    assert.equal(h.snapshots[1][0].status, "write_pending");
    if (expired) {
      assert.ok(
        receipts.every(
          (item) =>
            item.status === "held" &&
            item.reason === "latest-source-not-within-24-hours",
        ),
      );
      assert.ok(
        receipts.every((item) => Object.keys(item.updates).length === 0),
      );
      assert.deepEqual(h.snapshots.at(-1), receipts);
      assert.deepEqual(h.state, h.f.current);
      assert.equal(h.writes.length, 0);
    } else {
      assert.ok(receipts.every((item) => item.status === "applied"));
      assert.equal(h.writes.length, 16);
    }
  }
});

test("decisions changed during the awaited write-intent checkpoint cannot reach CAS", async () => {
  const h = harness();
  const checkpoint = h.options.checkpoint;
  h.options.checkpoint = async (rows) => {
    await checkpoint(rows);
    if (rows[0].status === "write_pending") {
      h.f.inputs.mapping.records[0].candidates[0].sourceId =
        "changed-during-checkpoint";
    }
  };
  const receipts = await executeReviewedIdentities(h.f.inputs, h.db, h.options);
  assert.equal(receipts[0].status, "held");
  assert.equal(receipts[0].reason, "current-source-mapping-not-one-to-one");
  assert.deepEqual(receipts[0].updates, {});
  assert.equal(h.snapshots.at(-1)![0].status, "held");
  assert.ok(h.writes.every((write) => write.expected.id !== ids[0]));
  assert.deepEqual(h.state[0], h.f.current[0]);
});

test("post-write menu/coordinate changes, uncleared/replaced place IDs and unknown columns fail full-row verification", () => {
  const before = fixture().current[0];
  before.naver_place_id = "123";
  before.kakao_place_id = "456";
  const after: StoreRefreshRow = {
    ...structuredClone(before),
    name: "증명된 가게 0",
    updated_at: now,
    naver_place_id: null,
    kakao_place_id: null,
  };
  assert.deepEqual(
    verifyReviewedIdentityResult(before, after.name, after, now),
    {
      valid: true,
      mismatches: [],
      invalidatedPlaceIds: ["naver_place_id", "kakao_place_id"],
    },
  );
  for (const patch of [
    { refill_items: [] },
    { position_lat: 0 },
    { geom: null },
    { naver_place_id: "123" },
    { kakao_place_id: "replacement" },
    { extra_column: true },
    { address: "다른 주소" },
  ]) {
    assert.equal(
      verifyReviewedIdentityResult(
        before,
        after.name,
        { ...after, ...patch },
        now,
      ).valid,
      false,
    );
  }
});

test("unknown write outcome and failed read-back abort without retry or processing later rows", async () => {
  for (const mode of ["write-error", "read-error", "field-drift"] as const) {
    const h = harness();
    let calls = 0;
    const write = h.db.compareAndSet;
    h.db.compareAndSet = async (expected, updates) => {
      calls++;
      if (mode === "write-error") throw Error("network-outcome-unknown");
      return write(expected, updates);
    };
    const read = h.db.read;
    h.db.read = async (id) => {
      if (mode === "read-error") return null;
      const after = await read(id);
      return after && { ...after, open_hours: "unexpected" };
    };
    await assert.rejects(
      executeReviewedIdentities(h.f.inputs, h.db, h.options),
      /apply-aborted/,
    );
    assert.equal(calls, 1);
    assert.equal(h.snapshots.at(-1)![0].status, "failed");
    assert.ok(
      h.snapshots
        .at(-1)!
        .slice(1)
        .every((item) => item.status === "planned"),
    );
  }
});

test("already normalized names cannot be applied a second time from stale reviewed provenance", async () => {
  const h = harness();
  await executeReviewedIdentities(h.f.inputs, h.db, h.options);
  const decisions = buildReviewedIdentityPlan(h.state, h.f.inputs, now);
  assert.ok(decisions.every((item) => item.status === "held"));
  assert.ok(decisions.every((item) => Object.keys(item.updates).length === 0));
});
