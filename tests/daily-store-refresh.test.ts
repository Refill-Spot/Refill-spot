import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { test } from "node:test";

type Source = {
  sourceId: string;
  sourceUrl: string;
  name?: string;
  address?: string;
};
type Mapping = {
  records: Array<{
    storeId: number;
    status: string;
    verifiedCurrentIdentity?: boolean;
    candidates: Source[];
  }>;
};
type SpawnOptions = {
  cwd: string;
  timeout: number;
  shell: boolean;
  windowsHide: boolean;
  stdio: string[];
};
type SpawnResult = {
  status: number | null;
  signal?: string;
  error?: { code: string; message?: string };
  stdout?: string;
  stderr?: string;
};
type Spawn = (
  executable: string,
  args: string[],
  options: SpawnOptions,
) => SpawnResult;
type Result = {
  exitCode: number;
  code: string;
  report?: string;
  help?: string;
};
const { buildManifest, run } = createRequire(import.meta.url)(
  "../scripts/daily-store-refresh.cjs",
) as {
  buildManifest: (
    existing: unknown,
    registration: unknown,
    mapping: unknown,
  ) => {
    manifest: Source[];
    mapping: Mapping;
    counts: Record<string, number>;
  };
  run: (options: {
    argv: string[];
    cwd: string;
    spawn: Spawn;
    now: () => Date;
    checkProcess?: (pid: number) => unknown;
  }) => Result;
};

const timestamp = "2026-10-28T12:54:00.000Z";
const secret = "NEVER-LOG-PRIVATE-CREDENTIAL-OR-RAW-HTML";
const permission = ["--confirm-source-permission"];
const applyVerified = [...permission, "--apply-verified"];

function source(id: string): Source {
  return {
    sourceId: id,
    sourceUrl: `https://www.diningcode.com/profile.php?rid=${id}`,
    name: `과거 이름 ${id}`,
    address: "서울특별시 강남구 과거 주소",
  };
}

function applied(id = "new-1", storeId = 2287) {
  return {
    sourceId: id,
    status: "applied",
    storeId,
    provenance: {
      sourceId: id,
      sourceUrl: source(id).sourceUrl,
      origin: "current_rendered_source",
    },
    after: {
      id: storeId,
      name: `등록 이름 ${id}`,
      address: "서울특별시 종로구 등록 주소",
    },
    // The actual contract uses after, not an inferred successful insert payload.
    insert: { name: "사용하지 않는 삽입 요청", address: "사용하지 않는 주소" },
  };
}

function officialAttempts() {
  return [
    [
      "hotel:aria", "hotel_official", "웨스틴 조선 서울 아리아",
      "3010000-101-1973-06774",
      "https://www.josunhotel.com/resve/dining/step0.do?diningCode=003&searchSysCode=TWC",
    ],
    [
      "skyline:31050", "skyline_official", "63뷔페 파빌리온 더 프리미엄",
      "3180000-101-1985-07599",
      "https://www.63skylinedining.com/introduction/introduction.r63?shop_idrest=31050",
    ],
    [
      "place:1184859371", "branch_menu", "두끼 건대점",
      "3040000-101-2008-00060",
      "https://m.place.naver.com/restaurant/1184859371/menu/list",
    ],
    [
      "qooqoo:102", "qooqoo_official", "쿠우쿠우 연신내점",
      "3110000-101-2017-00350",
      "https://www.qooqoo.co.kr/bbs/board.php?bo_table=storeship&wr_id=102",
    ],
  ].map(([sourceId, origin, name, registryId, sourceUrl], i) => {
    const attempt = applied(sourceId, 3000 + i);
    return {
      ...attempt,
      provenance: { sourceId, sourceUrl, origin, registryId },
      after: { ...attempt.after, name },
    };
  });
}

function inputs(existingCount = 2) {
  const manifest = Array.from({ length: existingCount }, (_, i) =>
    source(`old-${i}`),
  );
  const registration = {
    version: 1,
    kind: "seoul-new-store-registration",
    attempts: [
      applied(),
      applied(),
      { status: "held", sourceId: "not-applied" },
    ],
    receipts: [applied("receipt-only", 9999)],
  };
  const mapping: Mapping = {
    records: manifest.map((entry, i) => ({
      storeId: 1848 + i,
      status: "historical_candidate",
      verifiedCurrentIdentity: false,
      candidates: [entry],
    })),
  };
  return { manifest, registration, mapping };
}

function save(file: string, data: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(data)}\n`);
}

function json(file: string) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function fixture(existingCount = 2) {
  const base = mkdtempSync(join(tmpdir(), "daily-store-refresh-"));
  const root = join(base, "app");
  const crawler = join(base, "refill-spot-crawler");
  const data = inputs(existingCount);
  save(join(root, "logs/crawler-full-manifest.json"), data.manifest);
  save(join(root, "logs/seoul-registration.json"), data.registration);
  save(join(root, "logs/recovered-source-links.json"), data.mapping);
  for (const file of [
    join(crawler, "venv/Scripts/python.exe"),
    join(crawler, "scripts/verify_live_stores.py"),
    join(root, "scripts/apply-store-refresh.ts"),
  ]) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "offline fixture; never execute\n");
  }
  writeFileSync(join(root, ".env"), `PRIVATE_TOKEN=${secret}\n`);
  return { base, root, crawler, data };
}

function argument(args: string[], key: string) {
  const index = args.indexOf(key);
  assert.notEqual(index, -1, `missing argument ${key}`);
  assert.ok(args[index + 1]);
  return args[index + 1];
}

function checkpoint(args: string[], statuses?: string[]) {
  const entries = json(argument(args, "--manifest")) as Source[];
  const records = Object.fromEntries(
    entries.map((entry, index) => {
      const status = statuses?.[index] ?? "success";
      return [
        entry.sourceId,
        {
          sourceId: entry.sourceId,
          status,
          observedAt: status === "pending" ? null : timestamp,
          origin: status === "success" ? "current_rendered_source" : null,
          name: status === "success" ? `실시간 이름 ${entry.sourceId}` : null,
          address:
            status === "success" ? "서울특별시 강남구 실시간 주소" : null,
          menuItems: [],
        },
      ];
    }),
  );
  const file = `${argument(args, "--output")}.checkpoint.json`;
  const data = {
    manifestFingerprint: "a".repeat(64),
    parserVersion: "b".repeat(64),
    records,
    previousRecords: {},
  };
  save(file, data);
  return { file, data };
}

function plannerReport(args: string[], total = 462, planned = 2) {
  const data = {
    version: 1,
    mode: "dry-run",
    phase: "dry-run",
    allStoresAccounted: true,
    counts: {
      total,
      changed: 0,
      planned,
      held: total - planned,
      conflicts: 0,
      unverified: 0,
      coordinateUpdated: 0,
      coordinatePlanned: planned > 0 ? 1 : 0,
      coordinateSkipped: total,
      placeIdsInvalidated: 0,
    },
    receipts: Array.from({ length: total }, (_, i) => ({
      storeId: i + 1,
      status: i < planned ? "planned" : "held",
      sourceId: i < planned ? `old-${i}` : undefined,
      observedAt: i < planned ? timestamp : undefined,
      updates: i < planned ? { phone_number: `02-123-000${i}` } : {},
      reason: `<html>${secret}</html>`,
    })),
  };
  const file = argument(args, "--report");
  save(file, data);
  return { file, data };
}

function appliedReport(args: string[], changed = 2) {
  const plan = json(argument(args, "--approved-plan"));
  const data = {
    ...plan,
    mode: "apply",
    phase: "complete",
    counts: {
      ...plan.counts,
      changed,
      planned: 0,
      held: plan.counts.total - changed,
      coordinateUpdated: changed > 0 ? 1 : 0,
      coordinatePlanned: 0,
      coordinateSkipped: plan.counts.total - (changed > 0 ? 1 : 0),
    },
    receipts: plan.receipts.map((receipt: { storeId: number }) => ({
      ...receipt,
      status: receipt.storeId <= changed ? "applied" : "held",
    })),
    failureCode: undefined as string | undefined,
  };
  const file = argument(args, "--report");
  save(file, data);
  return { file, data };
}

function invoke(
  root: string,
  spawn: Spawn,
  argv = permission,
  checkProcess: (pid: number) => unknown = () => {},
) {
  return run({
    argv,
    cwd: root,
    spawn,
    now: () => new Date(timestamp),
    checkProcess,
  });
}

function successfulSpawn(): Spawn {
  return (_executable, args) => {
    if (args.includes("--manifest")) {
      checkpoint(args);
    } else {
      plannerReport(args);
    }
    return { status: 0, stdout: secret, stderr: `<html>${secret}</html>` };
  };
}

function report(root: string, result: Result) {
  assert.ok(result.report);
  return json(join(root, result.report));
}

test("buildManifest deduplicates 436 historical plus 23 applied sources without verifying historical identity", () => {
  const { manifest, registration, mapping } = inputs(436);
  registration.attempts = Array.from({ length: 23 }, (_, i) =>
    applied(`new-${i}`, 2287 + i),
  );
  registration.attempts.push(applied("new-0", 2287));
  mapping.records[0].verifiedCurrentIdentity = true;
  for (let i = 0; i < 3; i++) {
    mapping.records.push({
      storeId: 9000 + i,
      status: "ambiguous",
      candidates: [],
    });
  }
  const before = JSON.stringify({ manifest, registration, mapping });
  const built = buildManifest(manifest, registration, mapping);
  assert.equal(built.manifest.length, 459);
  assert.equal(built.mapping.records.length, 462);
  assert.equal(built.counts.registeredSourcesAdded, 23);
  assert.equal(built.counts.appliedStoreSourceLinks, 23);
  assert.equal(built.manifest.at(-1)?.name, "등록 이름 new-22");
  assert.ok(
    built.mapping.records.every(
      (entry) => entry.verifiedCurrentIdentity === false,
    ),
  );
  assert.equal(
    built.mapping.records.find((entry) => entry.storeId === 2287)?.status,
    "historical_candidate",
  );
  assert.equal(JSON.stringify({ manifest, registration, mapping }), before);
});

test("buildManifest ignores held attempts and receipt-only records, deduplicates old sources and preserves conflicting mappings", () => {
  const { manifest, registration, mapping } = inputs();
  manifest.push({ ...manifest[0] });
  registration.attempts.push(applied("old-0", 1849));
  const built = buildManifest(manifest, registration, mapping);
  assert.deepEqual(
    built.manifest.map((entry) => entry.sourceId),
    ["old-0", "old-1", "new-1"],
  );
  assert.equal(
    built.mapping.records.find((entry) => entry.storeId === 1849)?.status,
    "ambiguous",
  );
  assert.equal(built.manifest[0].name, manifest[0].name);
  assert.equal(
    built.manifest.some((entry) => entry.sourceId === "receipt-only"),
    false,
  );
});

test("buildManifest holds mixed not_found mappings while merging applied registry provenance", () => {
  const data = inputs();
  data.mapping.records[1] = {
    storeId: 1849,
    status: "not_found",
    candidates: [],
  };
  data.mapping.records.push(
    { storeId: 2287, status: "not_found", candidates: [] },
    { storeId: 9000, status: "not_found", candidates: [] },
    {
      storeId: 9001,
      status: "ambiguous",
      candidates: [source("old-0"), source("other")],
    },
    { storeId: 9002, status: "ambiguous", candidates: [] },
  );
  data.registration.attempts.push(applied("new-2", 9002));
  const before = JSON.stringify(data);
  const built = buildManifest(data.manifest, data.registration, data.mapping);
  assert.deepEqual(
    built.manifest.map((entry) => entry.sourceId),
    ["old-0", "old-1", "new-1", "new-2"],
  );
  for (const storeId of [1849, 9000]) {
    assert.deepEqual(
      built.mapping.records.find((entry) => entry.storeId === storeId),
      {
        storeId,
        status: "ambiguous",
        verifiedCurrentIdentity: false,
        candidates: [],
      },
    );
  }
  assert.deepEqual(
    built.mapping.records.find((entry) => entry.storeId === 2287),
    {
      storeId: 2287,
      status: "historical_candidate",
      verifiedCurrentIdentity: false,
      candidates: [{ sourceId: "new-1", sourceUrl: source("new-1").sourceUrl }],
    },
  );
  assert.equal(
    built.mapping.records.find((entry) => entry.storeId === 9001)?.status,
    "ambiguous",
  );
  assert.equal(
    built.mapping.records.find((entry) => entry.storeId === 9002)?.status,
    "ambiguous",
  );
  assert.equal(JSON.stringify(data), before);
});

test("buildManifest rejects malformed not_found and historical candidate combinations", () => {
  for (const record of [
    { storeId: 1848, status: "not_found", candidates: [source("old-0")] },
    { storeId: 1848, status: "not_found", candidates: null },
    { storeId: 1848, status: "historical_candidate", candidates: [] },
    {
      storeId: 1848,
      status: "historical_candidate",
      candidates: [source("old-0"), source("old-1")],
    },
    { storeId: 1848, status: "unknown", candidates: [] },
    { storeId: 0, status: "not_found", candidates: [] },
  ]) {
    const data = inputs();
    assert.throws(
      () =>
        buildManifest(data.manifest, data.registration, { records: [record] }),
      /mapping-invalid/,
    );
  }
});

test("buildManifest refuses malformed applied provenance, read-back IDs and unsafe source URLs", () => {
  for (const mutate of [
    (attempt: ReturnType<typeof applied>) => {
      attempt.provenance.sourceId = "other";
    },
    (attempt: ReturnType<typeof applied>) => {
      attempt.after.id = 1;
    },
    (attempt: ReturnType<typeof applied>) => {
      attempt.provenance.sourceUrl =
        "https://evil.example/profile.php?rid=new-1";
    },
    (attempt: ReturnType<typeof applied>) => {
      attempt.provenance.sourceUrl += "&token=private";
    },
    (attempt: ReturnType<typeof applied>) => {
      attempt.provenance.sourceUrl =
        "https://user:password@www.diningcode.com/profile.php?rid=new-1";
    },
    (attempt: ReturnType<typeof applied>) => {
      attempt.after.address = "";
    },
  ]) {
    const data = inputs();
    const attempt = applied();
    mutate(attempt);
    data.registration.attempts = [attempt];
    assert.throws(() =>
      buildManifest(data.manifest, data.registration, data.mapping),
    );
  }
});

test("official routing fails closed on unknown branches, mismatched provenance and invalid read-back", () => {
  const { manifest, registration, mapping } = inputs();
  const [hotel, skyline, place, qooqoo] = officialAttempts();
  const normal = applied();
  for (const invalid of [
    { ...hotel, after: { ...hotel.after, id: hotel.storeId + 1 } },
    { ...skyline, provenance: { ...skyline.provenance, sourceId: hotel.sourceId } },
    { ...place, provenance: { ...place.provenance, sourceUrl: "https://m.place.naver.com/restaurant/1065014789/menu/list" } },
    { ...qooqoo, provenance: { ...qooqoo.provenance, registryId: "wrong-permit" } },
    { ...qooqoo, after: { ...qooqoo.after, name: "쿠우쿠우 다른점" } },
    { ...hotel, provenance: { ...hotel.provenance, origin: normal.provenance.origin } },
    { ...normal, provenance: { ...normal.provenance, origin: hotel.provenance.origin } },
    { ...hotel, sourceId: "hotel:unknown", provenance: { ...hotel.provenance, sourceId: "hotel:unknown" } },
    applied("unknown:branch"),
  ]) {
    assert.throws(
      () => buildManifest(manifest, { ...registration, attempts: [hotel, invalid, normal] }, mapping),
      /applied-attempt-invalid|source-identity-invalid/,
    );
  }
});

test("help and missing permission have no filesystem or subprocess side effects", () => {
  const base = mkdtempSync(join(tmpdir(), "daily-refresh-permission-"));
  try {
    const root = join(base, "must-not-be-created");
    const spawn: Spawn = () => {
      throw new Error("subprocess must not start");
    };
    const help = invoke(root, spawn, ["--help"]);
    assert.equal(help.exitCode, 0);
    assert.match(help.help!, /Human review/);
    assert.match(help.help!, /--apply-verified/);
    assert.match(help.help!, /--approved-plan/);
    assert.match(help.help!, /Default:/);
    assert.match(
      help.help!,
      /Every existing lock blocks runs and is preserved/,
    );
    assert.match(help.help!, /orphan-lock-requires-reviewed-recovery/);
    for (const argv of [
      [],
      ["--" + "apply"],
      ["--apply-verified"],
      [...permission, "--apply"],
      [...permission, "--unexpected"],
      [...permission, ...permission],
      [...applyVerified, "--apply-verified"],
      [...permission, "--help"],
      [...permission, "--command", "arbitrary"],
    ]) {
      assert.equal(invoke(root, spawn, argv).exitCode, 2);
    }
    assert.equal(existsSync(root), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("run uses only fixed absolute sibling Python and dry-run planner commands, with bounded timeouts and atomic local reports", () => {
  const { base, root, crawler, data } = fixture();
  try {
    const calls: Array<{
      executable: string;
      args: string[];
      options: SpawnOptions;
    }> = [];
    const stub = successfulSpawn();
    const result = invoke(root, (executable, args, options) => {
      calls.push({ executable, args, options });
      return stub(executable, args, options);
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.code, "review-ready");
    assert.equal(calls.length, 2);
    const [observe, plan] = calls;
    assert.equal(
      observe.executable,
      resolve(crawler, "venv/Scripts/python.exe"),
    );
    assert.equal(observe.options.cwd, crawler);
    assert.equal(
      observe.args[0],
      resolve(crawler, "scripts/verify_live_stores.py"),
    );
    assert.equal(argument(observe.args, "--limit"), "3");
    assert.equal(argument(observe.args, "--gap"), "3");
    assert.ok(observe.args.includes("--confirm-source-permission"));
    assert.equal(plan.executable, process.execPath);
    assert.deepEqual(plan.args.slice(0, 3), [
      "--import",
      "tsx",
      resolve(root, "scripts/apply-store-refresh.ts"),
    ]);
    assert.equal(plan.options.cwd, root);
    for (const call of calls) {
      assert.ok(isAbsolute(call.executable));
      assert.ok(call.options.timeout > 0 && call.options.timeout <= 7_200_000);
      assert.equal(call.options.shell, false);
      assert.deepEqual(call.options.stdio, ["ignore", "ignore", "ignore"]);
      assert.equal(call.args.includes("--" + "apply"), false);
      assert.equal(call.args.includes("--resume"), false);
    }
    const saved = report(root, result);
    assert.deepEqual(saved.failureCodeCounts, {});
    assert.equal(saved.sources.knownSources, 3);
    assert.equal(saved.observations.recorded, 3);
    assert.equal(saved.observations.statusCounts.success, 3);
    assert.equal(saved.planner.counts.total, 462);
    assert.equal(saved.productionWrites, 0);
    assert.equal(saved.closureInferences, 0);
    assert.equal(saved.humanReviewRequired, true);
    assert.equal(saved.apply, undefined);
    assert.equal(saved.paths.appliedPlan, undefined);
    const observed = json(join(root, saved.paths.observations));
    assert.match(observed.records[0].name, /^실시간 이름/);
    assert.notEqual(observed.records[0].name, data.manifest[0].name);
    const latest = json(join(root, "logs/daily-refresh/last-run.json"));
    assert.equal(latest.report, result.report);
    assert.equal(isAbsolute(latest.report), false);
    assert.equal(latest.report.includes("://"), false);
    assert.equal(JSON.stringify(saved).includes(secret), false);
    assert.equal(JSON.stringify(latest).includes(secret), false);
    assert.equal(
      existsSync(join(root, "logs/daily-refresh/.lock.json")),
      false,
    );
    assert.ok(
      readdirSync(dirname(join(root, result.report!))).every(
        (file) => !file.endsWith(".tmp"),
      ),
    );
    assert.deepEqual(
      json(join(root, "logs/crawler-full-manifest.json")),
      data.manifest,
    );
    assert.deepEqual(
      json(join(root, "logs/seoul-registration.json")),
      data.registration,
    );
    assert.deepEqual(
      json(join(root, "logs/recovered-source-links.json")),
      data.mapping,
    );
    assert.equal(
      readFileSync(join(root, ".env"), "utf8"),
      `PRIVATE_TOKEN=${secret}\n`,
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("mixed official and DiningCode registrations send only the DiningCode manifest and mapping downstream", () => {
  const { base, root, data } = fixture();
  try {
    const expected = buildManifest(data.manifest, data.registration, data.mapping);
    const [hotel, skyline, place, qooqoo] = officialAttempts();
    data.registration.attempts = [hotel, skyline, ...data.registration.attempts, place, qooqoo];
    save(join(root, "logs/seoul-registration.json"), data.registration);
    const commands: string[][] = [];
    const stub = successfulSpawn();
    const result = invoke(root, (executable, args, options) => {
      commands.push(args);
      return stub(executable, args, options);
    });
    assert.equal(result.code, "review-ready");
    assert.equal(commands.length, 2);
    assert.deepEqual(json(argument(commands[0], "--manifest")), expected.manifest);
    assert.deepEqual(json(argument(commands[1], "--mapping")), expected.mapping);
    assert.deepEqual(report(root, result).sources, expected.counts);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("normal mixed not_found producer records do not abort collection or historical provenance merging", () => {
  const { base, root, data } = fixture();
  try {
    data.mapping.records.push(
      { storeId: 2287, status: "not_found", candidates: [] },
      { storeId: 9000, status: "not_found", candidates: [] },
    );
    save(join(root, "logs/recovered-source-links.json"), data.mapping);
    const result = invoke(root, successfulSpawn());
    assert.equal(result.exitCode, 0);
    const saved = report(root, result);
    assert.equal(saved.observations.recorded, 3);
    const mapping = json(join(root, saved.paths.mapping)) as Mapping;
    assert.equal(
      mapping.records.find((entry) => entry.storeId === 2287)?.status,
      "historical_candidate",
    );
    assert.deepEqual(
      mapping.records.find((entry) => entry.storeId === 9000),
      {
        storeId: 9000,
        status: "ambiguous",
        verifiedCurrentIdentity: false,
        candidates: [],
      },
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("Python nullable menu prices survive default planning and verified apply without becoming zero", () => {
  for (const apply of [false, true]) {
    const { base, root } = fixture();
    try {
      const menuItems = [
        { name: "샤브 무한리필", price: "12,000원", price_numeric: 12000 },
        { name: "일반 식사", price: null, price_numeric: null },
        { name: "공깃밥", price: "무료", price_numeric: null },
      ];
      const eligibility = {
        status: "confirmed",
        scope: "main_meal",
        offerings: [
          {
            ...menuItems[0],
            scope: "main_meal",
            evidenceText: "샤브 무한리필 12,000원 무한리필 제공",
          },
        ],
      };
      const phases: string[] = [];
      const assertPreserved = (observations: ReturnType<typeof json>) => {
        const observed = observations.records.find(
          (record: { sourceId: string }) => record.sourceId === "old-0",
        );
        assert.ok(observed);
        assert.equal(observed.status, "success");
        assert.deepEqual(observed.menuItems, menuItems);
        assert.deepEqual(observed.eligibility, eligibility);
        assert.equal(observed.menuItems[1].price, null);
        assert.equal(observed.menuItems[1].price_numeric, null);
        assert.notEqual(observed.menuItems[1].price_numeric, 0);
        assert.equal(observed.menuItems[2].price, "무료");
        assert.equal(observed.menuItems[2].price_numeric, null);
      };
      const result = invoke(
        root,
        (_executable, args) => {
          if (args.includes("--manifest")) {
            phases.push("source");
            const saved = checkpoint(args);
            Object.assign(saved.data.records["old-0"], {
              menuItems,
              eligibility,
            });
            save(saved.file, saved.data);
          } else {
            assertPreserved(json(argument(args, "--observations")));
            if (args.includes("--apply")) {
              phases.push("apply");
              appliedReport(args, 1);
            } else {
              phases.push("plan");
              plannerReport(args, 462, 1);
            }
          }
          return { status: 0 };
        },
        apply ? applyVerified : permission,
      );
      const saved = report(root, result);
      assert.equal(result.exitCode, 0);
      assert.equal(
        result.code,
        apply ? "applied-needs-review" : "review-ready",
      );
      assert.deepEqual(
        phases,
        apply ? ["source", "plan", "apply"] : ["source", "plan"],
      );
      assert.equal(
        saved.failureCodeCounts["source-checkpoint-invalid"],
        undefined,
      );
      assert.deepEqual(saved.failureCodeCounts, {});
      assert.equal(saved.observations.recorded, 3);
      assert.equal(saved.observations.statusCounts.success, 3);
      assert.equal(saved.planner.counts.planned, 1);
      assert.equal(saved.productionWrites, apply ? 1 : 0);
      assertPreserved(json(join(root, saved.paths.observations)));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("nonzero Python with a valid partial checkpoint still generates a plan and preserves failures", () => {
  const { base, root } = fixture();
  try {
    let planned = false;
    const result = invoke(root, (_executable, args) => {
      if (args.includes("--manifest")) {
        checkpoint(args, ["success", "timeout", "pending"]);
        return { status: 1, stdout: secret, stderr: secret };
      }
      planned = true;
      const records = json(argument(args, "--observations")).records;
      assert.deepEqual(
        records.map((record: { status: string }) => record.status),
        ["success", "timeout"],
      );
      plannerReport(args);
      return { status: 0 };
    });
    assert.equal(planned, true);
    assert.equal(result.exitCode, 1);
    const saved = report(root, result);
    assert.equal(saved.sourceBatches[0].exitCode, 1);
    assert.equal(saved.failureCodeCounts["subprocess-nonzero"], 1);
    assert.equal(saved.observations.expected, 3);
    assert.deepEqual(saved.observations.statusCounts, {
      pending: 1,
      success: 1,
      timeout: 1,
    });
    assert.equal(saved.planner.counts.total, 462);
    assert.equal(saved.phase, "needs-attention");
    assert.equal(JSON.stringify(saved).includes(secret), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("source-unavailable records are review inputs, never closure or deletion instructions", () => {
  const { base, root } = fixture();
  try {
    const result = invoke(root, (_executable, args) => {
      if (args.includes("--manifest")) {
        checkpoint(args, [
          "source_unavailable",
          "source_unavailable",
          "source_unavailable",
        ]);
        return { status: 1 };
      }
      const observed = json(argument(args, "--observations"));
      assert.ok(
        observed.records.every(
          (record: { status: string }) =>
            record.status === "source_unavailable",
        ),
      );
      plannerReport(args);
      return { status: 0 };
    });
    const saved = report(root, result);
    assert.equal(saved.observations.statusCounts.source_unavailable, 3);
    assert.equal(saved.closureInferences, 0);
    assert.equal(saved.productionWrites, 0);
    assert.equal(result.exitCode, 0);
    assert.equal(saved.phase, "needs-review");
    assert.equal(saved.sourceBatches[0].outcome, "needs-review");
    assert.deepEqual(saved.failureCodeCounts, {});
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("timeout without checkpoint skips the planner and retains only sanitized failure codes", () => {
  const { base, root } = fixture();
  try {
    let calls = 0;
    const result = invoke(root, () => {
      calls++;
      return {
        status: null,
        error: { code: "ETIMEDOUT", message: secret },
        stdout: secret,
        stderr: secret,
      };
    });
    const saved = report(root, result);
    assert.equal(calls, 1);
    assert.equal(result.exitCode, 1);
    assert.equal(saved.failureCodeCounts["subprocess-timeout"], 1);
    assert.equal(saved.failureCodeCounts["source-checkpoint-invalid"], 1);
    assert.equal(saved.planner.code, "skipped-no-valid-checkpoint-records");
    assert.equal(saved.observations.statusCounts.pending, 3);
    assert.equal(JSON.stringify(saved).includes(secret), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("an initialized pending-only checkpoint is not usable observation evidence", () => {
  const { base, root } = fixture();
  try {
    let calls = 0;
    const result = invoke(root, (_executable, args) => {
      calls++;
      checkpoint(args, ["pending", "pending", "pending"]);
      return { status: 0 };
    });
    assert.equal(calls, 1);
    assert.equal(result.exitCode, 1);
    assert.equal(
      report(root, result).planner.code,
      "skipped-no-valid-checkpoint-records",
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("malformed, stale, wrong-source and non-rendered success checkpoints cannot start a planner", () => {
  for (const variant of [
    "malformed",
    "stale",
    "future",
    "wrong-source",
    "unverified",
    "bad-version",
    "bad-menu",
    "object-price",
    "nan-price-numeric",
    "raw-nan-price-numeric",
    "bad-coordinate",
  ]) {
    const { base, root } = fixture();
    try {
      let calls = 0;
      const result = invoke(root, (_executable, args) => {
        calls++;
        const saved = checkpoint(args);
        if (variant === "malformed") {
          writeFileSync(saved.file, secret);
        } else {
          const first = Object.values(saved.data.records)[0];
          if (variant === "stale") {
            first.observedAt = "2026-10-27T12:54:00.000Z";
          }
          if (variant === "future") {
            first.observedAt = "2026-10-29T12:54:00.000Z";
          }
          if (variant === "wrong-source") {
            first.sourceId = "unexpected";
          }
          if (variant === "unverified") {
            first.origin = "historical_hint";
          }
          if (variant === "bad-version") {
            saved.data.parserVersion = "";
          }
          if (variant === "bad-menu") {
            first.menuItems = [null as never];
          }
          if (variant === "object-price") {
            Object.assign(first, {
              menuItems: [
                { name: "일반 식사", price: {}, price_numeric: null },
              ],
            });
          }
          if (
            variant === "nan-price-numeric" ||
            variant === "raw-nan-price-numeric"
          ) {
            Object.assign(first, {
              menuItems: [
                { name: "일반 식사", price: "가격 미상", price_numeric: "NaN" },
              ],
            });
          }
          if (variant === "bad-coordinate") {
            Object.assign(first, { lat: "37.5" });
          }
          save(saved.file, saved.data);
          if (variant === "raw-nan-price-numeric") {
            // JSON.stringify(NaN) produces valid null, so inject the invalid token verbatim.
            writeFileSync(
              saved.file,
              JSON.stringify(saved.data).replace(
                '"price_numeric":"NaN"',
                '"price_numeric":NaN',
              ),
            );
          }
        }
        return { status: 1 };
      });
      assert.equal(calls, 1, variant);
      assert.equal(result.exitCode, 1, variant);
      const saved = report(root, result);
      assert.equal(
        saved.failureCodeCounts["source-checkpoint-invalid"],
        1,
        variant,
      );
      assert.equal(
        saved.planner.code,
        "skipped-no-valid-checkpoint-records",
        variant,
      );
      assert.equal(JSON.stringify(saved).includes(secret), false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("planner timeouts and invalid dry-run reports remain visible failures", () => {
  for (const variant of [
    "timeout",
    "wrong-mode",
    "small-snapshot",
    "duplicate-store",
    "nonzero",
  ]) {
    const { base, root } = fixture();
    try {
      const result = invoke(root, (_executable, args) => {
        if (args.includes("--manifest")) {
          checkpoint(args);
          return { status: 0 };
        }
        if (variant === "timeout") {
          return {
            status: null,
            error: { code: "ETIMEDOUT", message: secret },
          };
        }
        const saved = plannerReport(
          args,
          variant === "small-snapshot" ? 438 : 462,
        );
        if (variant === "wrong-mode") {
          saved.data.mode = "apply";
        }
        if (variant === "duplicate-store") {
          saved.data.receipts[1].storeId = saved.data.receipts[0].storeId;
        }
        save(saved.file, saved.data);
        return { status: variant === "nonzero" ? 7 : 0, stderr: secret };
      });
      assert.equal(result.exitCode, 1, variant);
      const saved = report(root, result);
      if (variant === "nonzero") {
        assert.equal(saved.planner.exitCode, 7);
        assert.equal(saved.planner.counts.total, 462);
      } else {
        assert.equal(
          saved.failureCodeCounts["planner-report-invalid"],
          1,
          variant,
        );
      }
      assert.equal(JSON.stringify(saved).includes(secret), false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("the overlap lock blocks another run during observation and leaves prior locks untouched", () => {
  const { base, root } = fixture();
  try {
    let nested: Result | undefined;
    const stub = successfulSpawn();
    const result = invoke(root, (executable, args, options) => {
      if (args.includes("--manifest")) {
        nested = invoke(root, () => {
          throw new Error("overlapping process must not start");
        });
      }
      return stub(executable, args, options);
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(nested, { exitCode: 1, code: "overlap-lock-held" });
    const lock = join(root, "logs/daily-refresh/.lock.json");
    save(lock, { token: "other-owner", pid: process.pid });
    const previousLatest = readFileSync(
      join(root, "logs/daily-refresh/last-run.json"),
      "utf8",
    );
    assert.equal(invoke(root, successfulSpawn()).code, "overlap-lock-held");
    assert.equal(json(lock).token, "other-owner");
    assert.equal(
      readFileSync(join(root, "logs/daily-refresh/last-run.json"), "utf8"),
      previousLatest,
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("input failures and thrown subprocess errors are sanitized, reported, and release owned locks", () => {
  for (const variant of ["bad-input", "missing-runtime", "spawn-throws"]) {
    const { base, root, crawler } = fixture();
    try {
      if (variant === "bad-input") {
        writeFileSync(join(root, "logs/seoul-registration.json"), secret);
      }
      if (variant === "missing-runtime") {
        rmSync(join(crawler, "venv/Scripts/python.exe"));
      }
      let calls = 0;
      const result = invoke(root, () => {
        calls++;
        throw new Error(secret);
      });
      assert.equal(result.exitCode, 1, variant);
      assert.equal(calls, variant === "spawn-throws" ? 1 : 0);
      assert.equal(
        JSON.stringify(report(root, result)).includes(secret),
        false,
      );
      assert.equal(
        existsSync(join(root, "logs/daily-refresh/.lock.json")),
        false,
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("more than 500 known sources are freshly observed in bounded batches and combined once", () => {
  const { base, root } = fixture(501);
  try {
    const limits: number[] = [];
    let plannerCalls = 0;
    const result = invoke(root, (_executable, args) => {
      if (args.includes("--manifest")) {
        limits.push(Number(argument(args, "--limit")));
        checkpoint(args);
      } else {
        plannerCalls++;
        assert.equal(
          json(argument(args, "--observations")).records.length,
          502,
        );
        plannerReport(args, 600);
      }
      return { status: 0 };
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(limits, [500, 2]);
    assert.equal(plannerCalls, 1);
    assert.equal(report(root, result).planner.counts.total, 600);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a blocked source or nonzero batch never causes a retry or access-policy bypass in subsequent batches", () => {
  const { base, root } = fixture(501);
  try {
    let sourceCalls = 0;
    const result = invoke(root, (_executable, args) => {
      if (args.includes("--manifest")) {
        sourceCalls++;
        checkpoint(args, ["blocked", ...Array<string>(499).fill("pending")]);
        return { status: 1 };
      }
      assert.equal(json(argument(args, "--observations")).records.length, 1);
      plannerReport(args, 600);
      return { status: 0 };
    });
    const saved = report(root, result);
    assert.equal(sourceCalls, 1);
    assert.equal(result.exitCode, 1);
    assert.equal(saved.observations.statusCounts.blocked, 1);
    assert.equal(saved.observations.statusCounts.pending, 501);
    assert.equal(saved.planner.counts.total, 600);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("verified apply is opt-in, uses the exact approved inputs and preserves a separate review report", () => {
  const { base, root } = fixture();
  try {
    const calls: Array<{
      executable: string;
      args: string[];
      options: SpawnOptions;
    }> = [];
    let reviewBeforeApply = "";
    const result = invoke(
      root,
      (executable, args, options) => {
        calls.push({ executable, args, options });
        if (args.includes("--manifest")) {
          checkpoint(args);
        } else if (!args.includes("--apply")) {
          plannerReport(args);
        } else {
          const plan = calls[1];
          assert.equal(
            argument(args, "--observations"),
            argument(plan.args, "--observations"),
          );
          assert.equal(
            argument(args, "--mapping"),
            argument(plan.args, "--mapping"),
          );
          assert.equal(
            argument(args, "--approved-plan"),
            argument(plan.args, "--report"),
          );
          assert.notEqual(
            argument(args, "--report"),
            argument(plan.args, "--report"),
          );
          assert.equal(
            argument(args, "--report"),
            join(dirname(argument(plan.args, "--report")), "applied-plan.json"),
          );
          assert.equal(args.includes("--resume"), false);
          reviewBeforeApply = readFileSync(
            argument(args, "--approved-plan"),
            "utf8",
          );
          appliedReport(args);
        }
        return { status: 0, stdout: secret, stderr: secret };
      },
      ["--apply-verified", ...permission],
    );
    assert.equal(result.exitCode, 0);
    assert.equal(result.code, "applied-needs-review");
    assert.equal(calls.length, 3);
    assert.equal(calls[2].executable, process.execPath);
    assert.deepEqual(calls[2].args.slice(0, 4), [
      "--import",
      "tsx",
      resolve(root, "scripts/apply-store-refresh.ts"),
      "--apply",
    ]);
    assert.equal(calls[2].options.cwd, root);
    assert.equal(calls[2].options.shell, false);
    assert.equal(calls[2].options.timeout, 300_000);
    assert.deepEqual(calls[2].options.stdio, ["ignore", "ignore", "ignore"]);
    const saved = report(root, result);
    assert.equal(saved.mode, "observation-and-verified-apply");
    assert.equal(saved.productionWrites, 2);
    assert.equal(saved.apply.counts.changed, 2);
    assert.equal(saved.planner.counts.planned, 2);
    assert.equal(
      readFileSync(join(root, saved.paths.reviewPlan), "utf8"),
      reviewBeforeApply,
    );
    assert.equal(json(join(root, saved.paths.appliedPlan)).mode, "apply");
    assert.deepEqual(saved.failureCodeCounts, {});
    assert.equal(JSON.stringify(saved).includes(secret), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("ordinary source data holds allow verified successes to apply and remain review-only", () => {
  for (const sourceExit of [0, 1]) {
    const { base, root } = fixture();
    try {
      let applyCalls = 0;
      const result = invoke(
        root,
        (_executable, args) => {
          if (args.includes("--manifest")) {
            checkpoint(args, ["success", "source_unavailable", "missing_menu"]);
            return { status: sourceExit };
          }
          if (args.includes("--apply")) {
            applyCalls++;
            const observations = json(argument(args, "--observations"));
            assert.deepEqual(
              observations.records.map(
                (record: { status: string }) => record.status,
              ),
              ["success", "source_unavailable", "missing_menu"],
            );
            appliedReport(args, 1);
          } else {
            plannerReport(args, 462, 1);
          }
          return { status: 0 };
        },
        applyVerified,
      );
      const saved = report(root, result);
      assert.equal(result.exitCode, 0);
      assert.equal(applyCalls, 1);
      assert.equal(saved.productionWrites, 1);
      assert.equal(saved.needsReview, true);
      assert.equal(saved.humanReviewRequired, true);
      assert.equal(saved.phase, "applied-needs-review");
      assert.equal(saved.closureInferences, 0);
      assert.equal(saved.sourceBatches[0].outcome, "needs-review");
      assert.deepEqual(saved.failureCodeCounts, {});
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("a data-hold-only nonzero batch does not stop later known-source batches", () => {
  const { base, root } = fixture(501);
  try {
    let sourceCalls = 0;
    let applyCalls = 0;
    const result = invoke(
      root,
      (_executable, args) => {
        if (args.includes("--manifest")) {
          sourceCalls++;
          checkpoint(
            args,
            sourceCalls === 1 ? ["source_unavailable"] : undefined,
          );
          return { status: sourceCalls === 1 ? 1 : 0 };
        }
        if (args.includes("--apply")) {
          applyCalls++;
          appliedReport(args);
        } else {
          plannerReport(args, 600);
        }
        return { status: 0 };
      },
      applyVerified,
    );
    assert.equal(result.exitCode, 0);
    assert.equal(sourceCalls, 2);
    assert.equal(applyCalls, 1);
    assert.equal(report(root, result).observations.recorded, 502);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("blocked, transport, pending and malformed observations never authorize application", () => {
  for (const variant of [
    "blocked",
    "timeout",
    "browser_failure",
    "parse_failure",
    "pending",
    "malformed",
    "menu-shape",
    "source-exit",
    "hold-exit-7",
    "transport-timeout",
    "transport-signaled",
  ]) {
    const { base, root } = fixture();
    try {
      let applyCalls = 0;
      let sourceCalls = 0;
      const result = invoke(
        root,
        (_executable, args) => {
          if (args.includes("--manifest")) {
            sourceCalls++;
            const saved = checkpoint(
              args,
              variant.startsWith("hold-") || variant.startsWith("transport-")
                ? ["source_unavailable", "missing_menu", "success"]
                : [
                    variant === "source-exit" ||
                    variant === "menu-shape" ||
                    variant === "malformed"
                      ? "success"
                      : variant,
                  ],
            );
            if (variant === "malformed") {
              writeFileSync(saved.file, secret);
            }
            if (variant === "menu-shape") {
              saved.data.records["old-0"].menuItems = [null as never];
              save(saved.file, saved.data);
            }
            if (variant === "source-exit") {
              return { status: 1 };
            }
            if (variant === "hold-exit-7") {
              return { status: 7 };
            }
            if (variant === "transport-timeout") {
              return {
                status: null,
                error: { code: "ETIMEDOUT", message: secret },
              };
            }
            if (variant === "transport-signaled") {
              return { status: null, signal: "SIGTERM" };
            }
            return { status: 0 };
          }
          if (args.includes("--apply")) {
            applyCalls++;
          }
          plannerReport(args);
          return { status: 0 };
        },
        applyVerified,
      );
      const saved = report(root, result);
      assert.equal(result.exitCode, 1, variant);
      assert.equal(sourceCalls, 1, variant);
      assert.equal(applyCalls, 0, variant);
      assert.equal(saved.productionWrites, 0, variant);
      assert.equal(saved.apply.code, "skipped-unsafe-source-or-plan", variant);
      assert.equal(JSON.stringify(saved).includes(secret), false, variant);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("an invalid or failed planner prevents opt-in apply", () => {
  for (const variant of [
    "nonzero",
    "wrong-mode",
    "duplicate-store",
    "missing-updates",
    "reported-failure",
  ]) {
    const { base, root } = fixture();
    try {
      let applyCalls = 0;
      const result = invoke(
        root,
        (_executable, args) => {
          if (args.includes("--manifest")) {
            checkpoint(args);
          } else {
            if (args.includes("--apply")) {
              applyCalls++;
            }
            const saved = plannerReport(args);
            if (variant === "wrong-mode") {
              saved.data.mode = "apply";
            }
            if (variant === "duplicate-store") {
              saved.data.receipts[1].storeId = saved.data.receipts[0].storeId;
            }
            if (variant === "missing-updates") {
              saved.data.receipts[0].updates = {};
            }
            if (variant === "reported-failure") {
              Object.assign(saved.data, { failureCode: secret });
            }
            save(saved.file, saved.data);
            if (variant === "nonzero") {
              return { status: 7 };
            }
          }
          return { status: 0 };
        },
        applyVerified,
      );
      assert.equal(result.exitCode, 1, variant);
      assert.equal(applyCalls, 0, variant);
      assert.equal(report(root, result).productionWrites, 0, variant);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("freshness holds may reduce changed counts below the approved plan, including zero", () => {
  for (const changed of [0, 1]) {
    const { base, root } = fixture();
    try {
      const result = invoke(
        root,
        (_executable, args) => {
          if (args.includes("--manifest")) {
            checkpoint(args);
          } else if (args.includes("--apply")) {
            appliedReport(args, changed);
          } else {
            plannerReport(args);
          }
          return { status: 0 };
        },
        applyVerified,
      );
      assert.equal(result.exitCode, 0);
      assert.equal(report(root, result).productionWrites, changed);
      assert.equal(report(root, result).planner.counts.planned, 2);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("apply conflicts, unverified writes, failures and approval drift remain failures with actual verified counts", () => {
  for (const variant of [
    "conflict",
    "write_pending",
    "written_unverified",
    "failed",
    "remaining-planned",
    "aborted",
    "applying",
    "nonzero",
    "changed-too-many",
    "wrong-store",
    "wrong-updates",
    "wrong-source",
    "unknown-failure-code",
    "approval-drift",
  ]) {
    const { base, root } = fixture();
    try {
      let applyCalls = 0;
      const result = invoke(
        root,
        (_executable, args) => {
          if (args.includes("--manifest")) {
            checkpoint(args);
          } else if (!args.includes("--apply")) {
            plannerReport(args);
          } else {
            applyCalls++;
            const saved = appliedReport(
              args,
              variant === "changed-too-many" ? 3 : 1,
            );
            const other = saved.data.receipts[1];
            if (variant === "conflict") {
              other.status = "conflict";
              saved.data.counts.conflicts = 1;
              saved.data.counts.held--;
            }
            if (
              ["write_pending", "written_unverified", "failed"].includes(
                variant,
              )
            ) {
              other.status = variant;
              saved.data.counts.unverified = 1;
              saved.data.counts.held--;
              saved.data.phase = "aborted";
              saved.data.failureCode =
                variant === "failed"
                  ? "post-write-verification-failed"
                  : "post-write-read-failed";
            }
            if (variant === "remaining-planned") {
              other.status = "planned";
              saved.data.counts.planned = 1;
              saved.data.counts.held--;
            }
            if (variant === "aborted" || variant === "applying") {
              saved.data.phase = variant;
            }
            if (variant === "wrong-store") {
              saved.data.receipts[0].storeId = 99999;
            }
            if (variant === "wrong-updates") {
              saved.data.receipts[0].updates.phone_number = "02-999-9999";
            }
            if (variant === "wrong-source") {
              saved.data.receipts[0].sourceId = "not-approved";
            }
            if (variant === "unknown-failure-code") {
              saved.data.failureCode = secret;
            }
            if (variant === "approval-drift") {
              other.reason = "approval-drift-before-write";
            }
            save(saved.file, saved.data);
            return {
              status:
                variant === "approval-drift"
                  ? 2
                  : variant === "nonzero" || variant === "failed"
                    ? 1
                    : 0,
              stderr: secret,
            };
          }
          return { status: 0 };
        },
        applyVerified,
      );
      const saved = report(root, result);
      assert.equal(result.exitCode, 1, variant);
      assert.equal(applyCalls, 1, variant);
      assert.equal(saved.phase, "needs-attention", variant);
      assert.equal(
        saved.productionWrites,
        variant === "changed-too-many" ? 3 : 1,
        variant,
      );
      assert.equal(saved.humanReviewRequired, true, variant);
      if (variant === "conflict") {
        assert.equal(saved.failureCodeCounts["apply-conflicts"], 1);
      }
      if (variant === "approval-drift") {
        assert.equal(saved.failureCodeCounts["apply-approval-drift"], 1);
        assert.equal(saved.apply.exitCode, 2);
      }
      if (variant === "failed") {
        assert.equal(
          saved.failureCodeCounts["post-write-verification-failed"],
          1,
        );
        assert.equal(saved.failureCodeCounts["apply-writes-unverified"], 1);
      }
      if (variant.startsWith("wrong-") || variant === "changed-too-many") {
        assert.equal(
          saved.failureCodeCounts["apply-exceeded-approved-plan"],
          1,
          variant,
        );
      }
      assert.equal(JSON.stringify(saved).includes(secret), false, variant);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("a coordinate hold keeps other verified writes and does not block the next apply", () => {
  const { base, root } = fixture();
  try {
    let applyCalls = 0;
    const spawn: Spawn = (_executable, args) => {
      if (args.includes("--manifest")) {
        checkpoint(args);
      } else if (!args.includes("--apply")) {
        plannerReport(args);
      } else {
        applyCalls++;
        const { file, data } = appliedReport(args, 1);
        Object.assign(data.receipts[1], {
          reason: "coordinate-cas-review-required",
          updates: {},
        });
        save(file, data);
      }
      return { status: 0 };
    };
    for (const expectedCalls of [1, 2]) {
      const result = invoke(root, spawn, applyVerified);
      const saved = report(root, result);
      assert.equal(result.exitCode, 0);
      assert.equal(applyCalls, expectedCalls);
      assert.equal(saved.phase, "applied-needs-review");
      assert.equal(saved.productionWrites, 1);
      assert.equal(saved.humanReviewRequired, true);
      assert.equal(
        existsSync(join(root, "logs/daily-refresh/.apply-quarantine.json")),
        false,
      );
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("missing or malformed apply reports never claim zero writes and are not retried", () => {
  for (const variant of [
    "missing",
    "malformed",
    "wrong-mode",
    "inconsistent-counts",
    "duplicate-store",
    "negative-count",
    "timeout",
  ]) {
    const { base, root } = fixture();
    try {
      let applyCalls = 0;
      const result = invoke(
        root,
        (_executable, args) => {
          if (args.includes("--manifest")) {
            checkpoint(args);
          } else if (!args.includes("--apply")) {
            plannerReport(args);
          } else {
            applyCalls++;
            if (variant === "timeout") {
              return {
                status: null,
                error: { code: "ETIMEDOUT", message: secret },
              };
            }
            if (variant === "missing") {
              return { status: 1 };
            }
            const saved = appliedReport(args);
            if (variant === "wrong-mode") {
              saved.data.mode = "dry-run";
            }
            if (variant === "inconsistent-counts") {
              saved.data.counts.changed++;
            }
            if (variant === "duplicate-store") {
              saved.data.receipts[1].storeId = saved.data.receipts[0].storeId;
            }
            if (variant === "negative-count") {
              saved.data.counts.changed = -1;
            }
            save(saved.file, saved.data);
            if (variant === "malformed") {
              writeFileSync(saved.file, secret);
            }
          }
          return { status: 0 };
        },
        applyVerified,
      );
      const saved = report(root, result);
      assert.equal(result.exitCode, 1, variant);
      assert.equal(applyCalls, 1, variant);
      assert.equal(saved.productionWrites, null, variant);
      assert.equal(saved.failureCodeCounts["apply-report-invalid"], 1, variant);
      assert.equal(JSON.stringify(saved).includes(secret), false, variant);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("failed or uncertain apply remains quarantined across read-only runs and subsequent apply attempts", () => {
  for (const variant of [
    "write_pending",
    "written_unverified",
    "failed",
    "missing-report",
    "malformed-report",
    "invalid-receipts",
    "timeout",
    "throw",
    "nonzero",
  ]) {
    const { base, root } = fixture();
    try {
      const quarantine = join(
        root,
        "logs/daily-refresh/.apply-quarantine.json",
      );
      let applyCalls = 0;
      const first = invoke(
        root,
        (_executable, args) => {
          if (args.includes("--manifest")) {
            checkpoint(args);
          } else if (!args.includes("--apply")) {
            plannerReport(args);
          } else {
            applyCalls++;
            const intent = json(quarantine);
            assert.equal(
              intent.appliedPlan,
              argument(args, "--report")
                .slice(root.length + 1)
                .replaceAll("\\", "/"),
            );
            assert.equal(
              report(root, {
                exitCode: 0,
                code: "running",
                report: intent.status,
              }).apply.code,
              "running",
            );
            if (variant === "throw") {
              throw new Error(secret);
            }
            if (variant === "timeout") {
              return {
                status: null,
                error: { code: "ETIMEDOUT", message: secret },
              };
            }
            if (variant === "missing-report") {
              return { status: 1 };
            }
            const saved = appliedReport(args, variant === "nonzero" ? 2 : 1);
            if (
              ["write_pending", "written_unverified", "failed"].includes(
                variant,
              )
            ) {
              saved.data.receipts[1].status = variant;
              saved.data.counts.held--;
              saved.data.counts.unverified = 1;
              saved.data.phase = "aborted";
              saved.data.failureCode = "post-write-verification-failed";
            }
            if (variant === "invalid-receipts") {
              saved.data.counts.changed++;
            }
            save(saved.file, saved.data);
            if (variant === "malformed-report") {
              writeFileSync(saved.file, secret);
            }
            return { status: variant === "nonzero" ? 1 : 0 };
          }
          return { status: 0 };
        },
        applyVerified,
      );
      assert.equal(first.exitCode, 1, variant);
      assert.equal(applyCalls, 1, variant);
      assert.equal(
        existsSync(join(root, "logs/daily-refresh/.lock.json")),
        false,
        variant,
      );
      const intentBefore = readFileSync(quarantine, "utf8");
      const readOnly = invoke(root, successfulSpawn());
      assert.equal(readOnly.exitCode, 0, variant);
      assert.equal(report(root, readOnly).priorApplyUnresolved, true, variant);
      assert.equal(report(root, readOnly).productionWrites, 0, variant);
      assert.equal(
        json(join(root, "logs/daily-refresh/last-run.json")).report,
        readOnly.report,
        variant,
      );
      assert.equal(readFileSync(quarantine, "utf8"), intentBefore, variant);
      let subsequentCalls = 0;
      const blocked = invoke(
        root,
        () => {
          subsequentCalls++;
          return { status: 0 };
        },
        applyVerified,
      );
      assert.equal(blocked.exitCode, 1, variant);
      assert.equal(subsequentCalls, 0, variant);
      assert.equal(
        report(root, blocked).failureCodeCounts[
          "unresolved-apply-requires-reviewed-recovery"
        ],
        1,
        variant,
      );
      assert.equal(readFileSync(quarantine, "utf8"), intentBefore, variant);
      assert.equal(
        JSON.stringify(report(root, blocked)).includes(secret),
        false,
        variant,
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("historical unresolved apply reports without a marker survive read-only runs and require reviewed archival", () => {
  for (const variant of [
    "write_pending",
    "written_unverified",
    "failed",
    "running",
    "failed-exit",
    "missing-receipts",
    "malformed-receipts",
    "missing-status",
    "malformed-status",
    "missing-plan",
  ]) {
    const { base, root } = fixture();
    try {
      const spawn: Spawn = (_executable, args) => {
        if (args.includes("--manifest")) {
          checkpoint(args);
        } else if (args.includes("--apply")) {
          appliedReport(args);
        } else {
          plannerReport(args);
        }
        return { status: 0 };
      };
      const previous = invoke(root, spawn, applyVerified);
      assert.equal(previous.exitCode, 0, variant);
      const quarantine = join(
        root,
        "logs/daily-refresh/.apply-quarantine.json",
      );
      assert.equal(existsSync(quarantine), false, variant);
      const statusFile = join(root, previous.report!);
      const previousReport = json(statusFile);
      const receiptsFile = join(root, previousReport.paths.appliedPlan);
      if (["write_pending", "written_unverified", "failed"].includes(variant)) {
        const receipts = json(receiptsFile);
        receipts.receipts[1].status = variant;
        receipts.counts.changed--;
        receipts.counts.unverified = 1;
        receipts.phase = "aborted";
        save(receiptsFile, receipts);
      } else if (variant === "running") {
        previousReport.phase = "running";
        previousReport.productionWrites = null;
        previousReport.apply = { code: "running" };
        save(statusFile, previousReport);
        rmSync(receiptsFile);
      } else if (variant === "failed-exit") {
        previousReport.exitCode = 1;
        previousReport.phase = "needs-attention";
        previousReport.apply.exitCode = 1;
        save(statusFile, previousReport);
      } else if (variant === "missing-receipts") {
        rmSync(receiptsFile);
      } else if (variant === "malformed-receipts") {
        writeFileSync(receiptsFile, secret);
      } else if (variant === "missing-status") {
        rmSync(statusFile);
      } else if (variant === "malformed-status") {
        writeFileSync(statusFile, secret);
      } else if (variant === "missing-plan") {
        rmSync(join(root, previousReport.paths.reviewPlan));
      }
      const readOnly = invoke(root, successfulSpawn());
      assert.equal(readOnly.exitCode, 0, variant);
      assert.equal(report(root, readOnly).priorApplyUnresolved, true, variant);
      assert.equal(
        report(root, readOnly).unresolvedHistoricalApply.status,
        previous.report,
        variant,
      );
      assert.equal(
        json(join(root, "logs/daily-refresh/last-run.json")).report,
        readOnly.report,
        variant,
      );
      let calls = 0;
      const blocked = invoke(
        root,
        () => {
          calls++;
          return { status: 0 };
        },
        applyVerified,
      );
      assert.equal(blocked.exitCode, 1, variant);
      assert.equal(calls, 0, variant);
      assert.equal(
        json(quarantine).unresolvedHistoricalApply.status,
        previous.report,
        variant,
      );
      assert.equal(
        JSON.stringify(report(root, blocked)).includes(secret),
        false,
        variant,
      );
      // Operator review preserves the uncertain run outside the scanned history.
      renameSync(dirname(statusFile), join(base, "reviewed-uncertain-run"));
      rmSync(quarantine);
      const recovered = invoke(root, spawn, applyVerified);
      assert.equal(recovered.exitCode, 0, variant);
      assert.equal(existsSync(quarantine), false, variant);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("historical scanning ignores unrelated directories and does not follow report-supplied paths", () => {
  const { base, root } = fixture();
  try {
    const unrelated = join(root, "logs/daily-refresh/operator-notes");
    save(join(unrelated, "status.json"), {
      mode: "observation-and-verified-apply",
      productionWrites: null,
    });
    writeFileSync(join(unrelated, "applied-plan.json"), secret);
    const outside = join(base, "must-not-be-read.json");
    writeFileSync(outside, secret);
    const spawn: Spawn = (_executable, args) => {
      if (args.includes("--manifest")) {
        checkpoint(args);
      } else if (args.includes("--apply")) {
        appliedReport(args);
      } else {
        plannerReport(args);
      }
      return { status: 0 };
    };
    const prior = invoke(root, spawn, applyVerified);
    assert.equal(prior.exitCode, 0);
    const statusFile = join(root, prior.report!);
    const saved = json(statusFile);
    saved.paths.appliedPlan = outside;
    saved.paths.reviewPlan = outside;
    save(statusFile, saved);
    const result = invoke(root, spawn, applyVerified);
    assert.equal(result.exitCode, 0);
    assert.equal(report(root, result).priorApplyUnresolved, false);
    assert.equal(
      readFileSync(join(unrelated, "applied-plan.json"), "utf8"),
      secret,
    );
    assert.equal(readFileSync(outside, "utf8"), secret);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("historical observation and pre-apply source failures do not quarantine later verified applies", () => {
  for (const argv of [permission, applyVerified]) {
    const { base, root } = fixture();
    try {
      const failed = invoke(
        root,
        () => {
          throw new Error(secret);
        },
        argv,
      );
      assert.equal(failed.exitCode, 1);
      const appliedRun = invoke(
        root,
        (_executable, args) => {
          if (args.includes("--manifest")) {
            checkpoint(args);
          } else if (args.includes("--apply")) {
            appliedReport(args);
          } else {
            plannerReport(args);
          }
          return { status: 0 };
        },
        applyVerified,
      );
      assert.equal(appliedRun.exitCode, 0);
      assert.equal(report(root, appliedRun).priorApplyUnresolved, false);
      assert.equal(
        existsSync(join(root, "logs/daily-refresh/.apply-quarantine.json")),
        false,
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("verified successful apply clears its quarantine only after reports and allows later successful runs", () => {
  const { base, root } = fixture();
  try {
    const quarantine = join(root, "logs/daily-refresh/.apply-quarantine.json");
    let applyCalls = 0;
    const spawn: Spawn = (_executable, args) => {
      if (args.includes("--manifest")) {
        checkpoint(args);
      } else if (args.includes("--apply")) {
        applyCalls++;
        assert.equal(existsSync(quarantine), true);
        const intent = json(quarantine);
        assert.equal(json(join(root, intent.status)).productionWrites, null);
        appliedReport(args);
      } else {
        plannerReport(args);
      }
      return { status: 0 };
    };
    for (let index = 0; index < 2; index++) {
      const appliedRun = invoke(root, spawn, applyVerified);
      assert.equal(appliedRun.exitCode, 0);
      assert.equal(report(root, appliedRun).productionWrites, 2);
      assert.equal(report(root, appliedRun).priorApplyUnresolved, false);
      assert.equal(
        json(join(root, "logs/daily-refresh/last-run.json")).report,
        appliedRun.report,
      );
      assert.equal(existsSync(quarantine), false);
      const readOnly = invoke(root, successfulSpawn());
      assert.equal(readOnly.exitCode, 0);
      assert.equal(report(root, readOnly).priorApplyUnresolved, false);
    }
    assert.equal(applyCalls, 2);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("interrupted, empty, malformed and non-file quarantines require manual resolution even without receipts", () => {
  for (const variant of ["interrupted", "empty", "malformed", "directory"]) {
    const { base, root } = fixture();
    try {
      const quarantine = join(
        root,
        "logs/daily-refresh/.apply-quarantine.json",
      );
      save(quarantine, {
        version: 1,
        token: "interrupted",
        status: "missing-status.json",
        appliedPlan: "missing-receipts.json",
      });
      if (variant === "empty" || variant === "malformed") {
        writeFileSync(quarantine, variant === "empty" ? "" : secret);
      } else if (variant === "directory") {
        rmSync(quarantine);
        mkdirSync(quarantine);
      }
      const before =
        variant === "directory" ? null : readFileSync(quarantine, "utf8");
      const readOnly = invoke(root, successfulSpawn());
      assert.equal(readOnly.exitCode, 0, variant);
      assert.equal(report(root, readOnly).priorApplyUnresolved, true, variant);
      let calls = 0;
      const blocked = invoke(
        root,
        () => {
          calls++;
          return { status: 0 };
        },
        applyVerified,
      );
      assert.equal(blocked.exitCode, 1, variant);
      assert.equal(calls, 0, variant);
      if (before === null) {
        assert.deepEqual(readdirSync(quarantine), [], variant);
      } else {
        assert.equal(readFileSync(quarantine, "utf8"), before, variant);
      }
      // Model a separate operator recovery, not an automatic workflow retry.
      rmSync(quarantine, { recursive: true });
      const recovered = invoke(
        root,
        (_executable, args) => {
          if (args.includes("--manifest")) {
            checkpoint(args);
          } else if (args.includes("--apply")) {
            appliedReport(args);
          } else {
            plannerReport(args);
          }
          return { status: 0 };
        },
        applyVerified,
      );
      assert.equal(recovered.exitCode, 0, variant);
      assert.equal(existsSync(quarantine), false, variant);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("intent or final report write failures preserve quarantine even when apply receipts verify success", () => {
  for (const variant of ["intent-status", "final-status", "last-run"]) {
    const { base, root } = fixture();
    try {
      const quarantine = join(
        root,
        "logs/daily-refresh/.apply-quarantine.json",
      );
      let applyCalls = 0;
      let obstructed = "";
      const failed = invoke(
        root,
        (_executable, args) => {
          if (args.includes("--manifest")) {
            checkpoint(args);
          } else if (!args.includes("--apply")) {
            plannerReport(args);
            if (variant === "intent-status") {
              obstructed = join(
                dirname(argument(args, "--report")),
                "status.json",
              );
            }
          } else {
            applyCalls++;
            appliedReport(args);
            obstructed =
              variant === "last-run"
                ? join(root, "logs/daily-refresh/last-run.json")
                : join(dirname(argument(args, "--report")), "status.json");
          }
          if (obstructed) {
            rmSync(obstructed, { force: true });
            mkdirSync(obstructed);
          }
          return { status: 0 };
        },
        applyVerified,
      );
      assert.equal(failed.exitCode, 1, variant);
      assert.equal(failed.code, "status-report-write-failed", variant);
      assert.equal(applyCalls, variant === "intent-status" ? 0 : 1, variant);
      const intentBefore = readFileSync(quarantine, "utf8");
      assert.equal(
        existsSync(join(root, "logs/daily-refresh/.lock.json")),
        false,
        variant,
      );
      rmSync(obstructed, { recursive: true });
      assert.equal(invoke(root, successfulSpawn()).exitCode, 0, variant);
      let calls = 0;
      const blocked = invoke(
        root,
        () => {
          calls++;
          return { status: 0 };
        },
        applyVerified,
      );
      assert.equal(blocked.exitCode, 1, variant);
      assert.equal(calls, 0, variant);
      assert.equal(readFileSync(quarantine, "utf8"), intentBefore, variant);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("a quarantine replaced during successful apply is never removed by the old owner", () => {
  const { base, root } = fixture();
  try {
    const quarantine = join(root, "logs/daily-refresh/.apply-quarantine.json");
    const replacement = { token: "review-required-replacement" };
    const result = invoke(
      root,
      (_executable, args) => {
        if (args.includes("--manifest")) {
          checkpoint(args);
        } else if (args.includes("--apply")) {
          appliedReport(args);
          save(quarantine, replacement);
        } else {
          plannerReport(args);
        }
        return { status: 0 };
      },
      applyVerified,
    );
    assert.equal(result.exitCode, 1);
    assert.equal(result.code, "apply-quarantine-release-failed");
    assert.deepEqual(json(quarantine), replacement);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("ESRCH-confirmed orphan locks require reviewed recovery without writes or subprocesses", () => {
  const { base, root } = fixture();
  try {
    const lock = join(root, "logs/daily-refresh/.lock.json");
    const owner = { token: "interrupted-owner", pid: 30556 };
    save(lock, owner);
    const oldStatus = join(
      root,
      "logs/daily-refresh/interrupted-run/status.json",
    );
    const interrupted = { phase: "running", productionWrites: null };
    save(oldStatus, interrupted);
    const latest = join(root, "logs/daily-refresh/last-run.json");
    save(latest, { report: "interrupted-run/status.json", phase: "running" });
    const lockBefore = readFileSync(lock, "utf8");
    const latestBefore = readFileSync(latest, "utf8");
    const filesBefore = readdirSync(dirname(lock)).sort();
    let probes = 0;
    let subprocesses = 0;
    const result = invoke(
      root,
      () => {
        subprocesses++;
        return { status: 0 };
      },
      applyVerified,
      (pid) => {
        probes++;
        assert.equal(pid, owner.pid);
        throw Object.assign(new Error(secret), { code: "ESRCH" });
      },
    );
    assert.deepEqual(result, {
      exitCode: 1,
      code: "orphan-lock-requires-reviewed-recovery",
    });
    assert.equal(probes, 1);
    assert.equal(subprocesses, 0);
    assert.equal(readFileSync(lock, "utf8"), lockBefore);
    assert.equal(readFileSync(latest, "utf8"), latestBefore);
    assert.deepEqual(json(oldStatus), interrupted);
    assert.deepEqual(readdirSync(dirname(lock)).sort(), filesBefore);
    assert.equal(JSON.stringify(result).includes(secret), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("live, EPERM, unknown-error and malformed locks remain untouched and never start subprocesses", () => {
  for (const variant of [
    "live",
    "EPERM",
    "EACCES",
    "unknown",
    "bad-json",
    "bad-pid",
    "missing-token",
    "empty-token",
  ]) {
    const { base, root } = fixture();
    try {
      const lock = join(root, "logs/daily-refresh/.lock.json");
      save(
        lock,
        variant === "bad-pid"
          ? { token: "owner", pid: "30556" }
          : variant === "missing-token"
            ? { pid: 30556 }
            : {
                token: variant === "empty-token" ? "" : "owner",
                pid: process.pid,
              },
      );
      if (variant === "bad-json") {
        writeFileSync(lock, secret);
      }
      const before = readFileSync(lock, "utf8");
      const latest = join(root, "logs/daily-refresh/last-run.json");
      save(latest, { report: "interrupted-run/status.json", phase: "running" });
      const latestBefore = readFileSync(latest, "utf8");
      let probes = 0;
      let subprocesses = 0;
      const result = invoke(
        root,
        () => {
          subprocesses++;
          return { status: 0 };
        },
        applyVerified,
        () => {
          probes++;
          if (variant !== "live") {
            throw Object.assign(new Error(secret), { code: variant });
          }
        },
      );
      assert.deepEqual(
        result,
        { exitCode: 1, code: "overlap-lock-held" },
        variant,
      );
      assert.equal(subprocesses, 0, variant);
      assert.equal(
        probes,
        ["bad-json", "bad-pid", "missing-token", "empty-token"].includes(
          variant,
        )
          ? 0
          : 1,
        variant,
      );
      assert.equal(readFileSync(lock, "utf8"), before, variant);
      assert.equal(readFileSync(latest, "utf8"), latestBefore, variant);
      assert.equal(
        readdirSync(dirname(lock)).some((file) =>
          file.startsWith(".lock.orphan-"),
        ),
        false,
        variant,
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test("a lock replaced during orphan diagnosis remains blocked and untouched", () => {
  const { base, root } = fixture();
  try {
    const lock = join(root, "logs/daily-refresh/.lock.json");
    save(lock, { token: "orphan", pid: 30556 });
    const replacement = { token: "new-live-owner", pid: process.pid };
    let subprocesses = 0;
    const result = invoke(
      root,
      () => {
        subprocesses++;
        return { status: 0 };
      },
      permission,
      () => {
        save(lock, replacement);
        throw Object.assign(new Error(secret), { code: "ESRCH" });
      },
    );
    assert.deepEqual(result, {
      exitCode: 1,
      code: "orphan-lock-requires-reviewed-recovery",
    });
    assert.equal(subprocesses, 0);
    assert.deepEqual(json(lock), replacement);
    assert.equal(
      readdirSync(dirname(lock)).some((file) =>
        file.startsWith(".lock.orphan-"),
      ),
      false,
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
