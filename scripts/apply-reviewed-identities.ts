import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import {
  buildStoreRefreshPlan,
  verifyStoreRefreshResult,
  type StoreLiveObservation,
  type StoreLiveVerification,
  type StoreRefreshDecision,
  type StoreRefreshPlan,
  type StoreRefreshRow,
  type StoreSourceMapping,
} from "../lib/store-refresh";

// This is a closed review, not a general-purpose rename or restaurant matcher.
export const reviewedIdentitySources = {
  1873: "CgyrKJ38Xi6U",
  1882: "gDTdbpetyvmP",
  1894: "rBcks3c1bL9f",
  1897: "twBQ95hAiAOo",
  1898: "ToZhvGueYcnu",
  1903: "e4k4OJ3QDxqe",
  1905: "RGqFNxjvmjo6",
  1907: "9KS698dVKjwQ",
  1925: "1Qz3rWM3YtI3",
  2019: "kW9RDVLeU8BW",
  2040: "rG0wfCPcbPUS",
  2067: "mjX0WDh9yHMR",
  2122: "wGranfpMlsL9",
  2226: "hLbPiCDr93xi",
  2247: "gXoRuIQpBbiY",
  2272: "bRBxOU10w9ju",
} as const;
const reviewPath = "logs/full-held-evidence-review.json";
const inputsPath = "logs/held-resolution-current-inputs.json";
const originalReportPath = "logs/held-identity-applied.json";
const originalRunId =
  "2026-10-28T11-02-07-489Z-fc2bbe11-1789-4d54-9c4c-d8891073d05d";
const originalBackupPath = `${originalReportPath}.${originalRunId}.backup.json`;
const day = 86_400_000;
const identityFields = [
  "id",
  "name",
  "address",
  "phone_number",
  "updated_at",
] as const;
const placeFields = ["naver_place_id", "kakao_place_id"];

interface ReviewRecord {
  storeId: number;
  currentSavedRow: Partial<StoreRefreshRow>;
  originalPreUpdateRow: Partial<StoreRefreshRow>;
  currentSource: StoreLiveObservation;
  sourceEvidence: StoreLiveObservation[];
  candidateIdentityCorrection: { sourceId: string } | null;
}
export interface ReviewedIdentityInputs {
  review: {
    records: ReviewRecord[];
    scope: {
      originalPreUpdateReceipt: string;
      originalPreUpdateBackup: string;
      productionSnapshotRows: number;
    };
  };
  mapping: StoreSourceMapping;
  // Include the complete daily pool, not only the 182 held or 16 reviewed rows.
  daily: StoreLiveVerification;
  savedSources: StoreLiveVerification[];
  originalBackup: {
    version: number;
    runId: string;
    createdAt: string;
    mode: string;
    rows: StoreRefreshRow[];
    mapping: StoreSourceMapping;
    observations: StoreLiveVerification;
    plan: StoreRefreshPlan;
  };
  originalReport: {
    version: number;
    runId: string;
    generatedAt: string;
    updatedAt: string;
    mode: string;
    phase: string;
    backup: string;
    allStoresAccounted: boolean;
    receipts: Array<
      Omit<StoreRefreshDecision, "status"> & {
        status: string;
        attemptedAt?: string;
        verifiedAt?: string;
        after?: StoreRefreshRow;
        verificationMismatches?: string[];
      }
    >;
  };
}
export interface ReviewedIdentityDecision {
  storeId: number;
  sourceId: string;
  status:
    | "planned"
    | "held"
    | "write_pending"
    | "written_unverified"
    | "applied"
    | "conflict"
    | "failed";
  reason: string;
  updates: { name: string } | Record<string, never>;
  observedAt?: string;
  attemptedAt?: string;
  verifiedAt?: string;
  after?: StoreRefreshRow;
  verificationMismatches?: string[];
  invalidatedPlaceIds?: string[];
}
export interface ReviewedIdentityDatabase {
  readAll(): Promise<StoreRefreshRow[]>;
  read(storeId: number): Promise<StoreRefreshRow | null>;
  compareAndSet(
    expected: Pick<StoreRefreshRow, (typeof identityFields)[number]>,
    updates: { name: string; updated_at: string },
  ): Promise<"written" | "conflict">;
}

function phone(value: unknown): string | null {
  if (typeof value !== "string" || !/^[+\d\s().-]+$/.test(value)) return null;
  const digits = value.replace(/[\s().-]/g, "").replace(/^\+82/, "0");
  return /^0\d{8,11}$/.test(digits) ? digits : null;
}
// Whitespace only: punctuation, brand text and branch qualifiers cannot disappear.
function compactName(value: unknown): string {
  return typeof value === "string"
    ? value.normalize("NFC").replace(/\s/g, "")
    : "";
}
function tokens(value: string): string[] {
  return value
    .normalize("NFC")
    .split(/[\s(),]+/)
    .filter(Boolean);
}
function sameSource(a: StoreLiveObservation, b: StoreLiveObservation): boolean {
  return ["sourceId", "status", "observedAt", "name", "address", "phone"].every(
    (key) =>
      a[key as keyof StoreLiveObservation] ===
      b[key as keyof StoreLiveObservation],
  );
}
function one<T>(rows: T[], predicate: (row: T) => boolean): T | undefined {
  const matches = rows.filter(predicate);
  return matches.length === 1 ? matches[0] : undefined;
}
function snapshotValid(rows: StoreRefreshRow[], total: number): boolean {
  return (
    Array.isArray(rows) &&
    Number.isSafeInteger(total) &&
    total >= 462 &&
    rows.length === total &&
    new Set(rows.map((row) => row?.id)).size === total &&
    rows.every(
      (row) =>
        row &&
        Number.isSafeInteger(row.id) &&
        row.id > 0 &&
        typeof row.name === "string" &&
        typeof row.address === "string" &&
        (row.phone_number === null || typeof row.phone_number === "string") &&
        Number.isFinite(Date.parse(row.updated_at)),
    )
  );
}

function originalPlan(inputs: ReviewedIdentityInputs): StoreRefreshPlan {
  const { originalBackup: backup, originalReport: report, review } = inputs;
  if (
    review.scope.originalPreUpdateReceipt !== originalReportPath ||
    review.scope.originalPreUpdateBackup !== originalBackupPath ||
    backup.version !== 1 ||
    report.version !== 1 ||
    backup.runId !== originalRunId ||
    report.runId !== originalRunId ||
    backup.mode !== "apply" ||
    report.mode !== "apply" ||
    report.phase !== "complete" ||
    report.allStoresAccounted !== true ||
    report.generatedAt !== backup.createdAt ||
    report.backup.replace(/\\/g, "/") !==
      resolve(originalBackupPath).replace(/\\/g, "/") ||
    !Number.isFinite(Date.parse(backup.createdAt)) ||
    !Number.isFinite(Date.parse(report.updatedAt)) ||
    !Array.isArray(backup.rows) ||
    backup.rows.length < 439 ||
    new Set(backup.rows.map((row) => row.id)).size !== backup.rows.length ||
    !Array.isArray(report.receipts) ||
    report.receipts.length !== backup.rows.length ||
    new Set(report.receipts.map((row) => row.storeId)).size !==
      backup.rows.length ||
    report.receipts.some(
      (row) => !backup.rows.some((old) => old.id === row.storeId),
    )
  )
    throw Error("original-provenance-invalid");
  const recomputed = buildStoreRefreshPlan(
    backup.rows,
    backup.mapping,
    backup.observations,
    backup.createdAt,
  );
  // Later planner support for unrelated station/district cases changes their
  // historical holds and aggregate counts. Recompute with every original row
  // and source (for uniqueness), but bind exactly this closed review's decisions.
  if (
    backup.plan?.generatedAt !== backup.createdAt ||
    !Array.isArray(backup.plan.rows) ||
    backup.plan.rows.length !== backup.rows.length ||
    new Set(backup.plan.rows.map((row) => row.storeId)).size !==
      backup.rows.length ||
    backup.plan.rows.some(
      (row) => !backup.rows.some((old) => old.id === row.storeId),
    ) ||
    Object.keys(reviewedIdentitySources).some((id) => {
      const saved = one(backup.plan.rows, (row) => row.storeId === Number(id));
      const actual = one(recomputed.rows, (row) => row.storeId === Number(id));
      return (
        !saved ||
        !actual ||
        !isDeepStrictEqual(saved, JSON.parse(JSON.stringify(actual)))
      );
    })
  ) {
    throw Error("original-scoped-plan-not-reproducible");
  }
  return recomputed;
}

/** Pure planning: review classifications/permission booleans are never identity proof. */
export function buildReviewedIdentityPlan(
  current: StoreRefreshRow[],
  inputs: ReviewedIdentityInputs,
  now: string,
): ReviewedIdentityDecision[] {
  const decisions: ReviewedIdentityDecision[] = Object.entries(
    reviewedIdentitySources,
  ).map(([id, sourceId]) => ({
    storeId: Number(id),
    sourceId,
    status: "held",
    reason: "evidence-insufficient",
    updates: {},
  }));
  const holdAll = (reason: string) =>
    decisions.map((row) => ({ ...row, reason }));
  if (!Number.isFinite(Date.parse(now))) return holdAll("invalid-review-clock");
  if (
    !snapshotValid(current, current.length) ||
    current.length < inputs.review.scope.productionSnapshotRows
  ) {
    return holdAll("full-current-database-snapshot-required");
  }
  let prior: StoreRefreshPlan;
  try {
    prior = originalPlan(inputs);
  } catch {
    return holdAll("original-provenance-invalid-or-not-reproducible");
  }
  const pools = [
    inputs.daily,
    inputs.originalBackup.observations,
    ...inputs.savedSources,
  ];
  if (
    !Array.isArray(inputs.daily?.records) ||
    inputs.daily.records.length < 459 ||
    new Set(inputs.daily.records.map((row) => row?.sourceId)).size !==
      inputs.daily.records.length ||
    pools.some((pool) => !Array.isArray(pool?.records)) ||
    !Array.isArray(inputs.mapping?.records) ||
    !Array.isArray(inputs.review.records)
  ) {
    return holdAll("complete-source-pools-required");
  }
  const observations = pools.flatMap((pool) => pool.records);
  if (
    observations.some(
      (row) =>
        !row ||
        typeof row.sourceId !== "string" ||
        !row.sourceId ||
        !Number.isFinite(Date.parse(row.observedAt)),
    )
  ) {
    return holdAll("source-pool-contract-invalid");
  }
  const latest = new Map<string, StoreLiveObservation[]>();
  const successful = new Map<string, StoreLiveObservation[]>();
  for (const source of observations) {
    for (const map of source.status === "success"
      ? [latest, successful]
      : [latest]) {
      const priorRows = map.get(source.sourceId) ?? [];
      const previousTime = priorRows.length
        ? Date.parse(priorRows[0].observedAt)
        : -Infinity;
      const time = Date.parse(source.observedAt);
      if (time > previousTime) map.set(source.sourceId, [source]);
      else if (
        time === previousTime &&
        !priorRows.some((row) => sameSource(row, source))
      ) {
        map.set(source.sourceId, [...priorRows, source]);
      }
    }
  }
  // Count distinct source identities, not repeated versions of the same source.
  // A newer failure cannot hide another source's last known successful phone.
  const phoneOwners = new Map<string, Set<string>>();
  for (const [sourceId, sources] of successful) {
    for (const source of sources) {
      const value = phone(source.phone);
      if (value)
        phoneOwners.set(
          value,
          new Set([...(phoneOwners.get(value) ?? []), sourceId]),
        );
    }
  }
  return decisions.map((decision): ReviewedIdentityDecision => {
    const { storeId, sourceId } = decision;
    const hold = (reason: string): ReviewedIdentityDecision => ({
      ...decision,
      reason,
    });
    const row = one(current, (item) => item.id === storeId);
    const review = one(
      inputs.review.records,
      (item) => item.storeId === storeId,
    );
    const old = one(inputs.originalBackup.rows, (item) => item.id === storeId);
    const receipt = one(
      inputs.originalReport.receipts,
      (item) => item.storeId === storeId,
    );
    const oldPlan = one(prior.rows, (item) => item.storeId === storeId);
    const oldSource = one(
      inputs.originalBackup.observations.records,
      (item) => item.sourceId === sourceId,
    );
    if (!row || !review || !old || !receipt || !oldPlan || !oldSource)
      return hold("review-or-original-row-missing-or-duplicate");
    const sourceRows = latest.get(sourceId);
    if (sourceRows?.length !== 1)
      return hold("latest-source-missing-or-conflicting");
    if (!one(inputs.daily.records, (item) => item.sourceId === sourceId)) {
      return hold("source-not-in-complete-current-daily-pool");
    }
    const source = sourceRows[0];
    if (source.status !== "success")
      return hold("latest-source-not-successful");
    const age = Date.parse(now) - Date.parse(source.observedAt);
    if (age < 0 || age > day) return hold("latest-source-not-within-24-hours");
    const link = one(
      inputs.mapping.records,
      (item) => item.storeId === storeId,
    );
    if (
      link?.status !== "historical_candidate" ||
      link.candidates?.length !== 1 ||
      link.candidates[0].sourceId !== sourceId ||
      inputs.mapping.records.some(
        (item) =>
          item.storeId !== storeId &&
          item.candidates?.some((candidate) => candidate.sourceId === sourceId),
      )
    ) {
      return hold("current-source-mapping-not-one-to-one");
    }
    if (
      review.candidateIdentityCorrection?.sourceId !== sourceId ||
      !review.currentSource ||
      !sameSource(review.currentSource, source) ||
      !Array.isArray(review.sourceEvidence) ||
      !review.sourceEvidence.some((item) => sameSource(item, source)) ||
      !identityFields.every(
        (key) => row[key] === review.currentSavedRow?.[key],
      ) ||
      !["name", "address", "phone_number"].every(
        (key) => old[key] === review.originalPreUpdateRow?.[key],
      )
    ) {
      return hold("review-does-not-bind-current-and-original-evidence");
    }
    if (
      receipt.status !== "applied" ||
      receipt.sourceId !== sourceId ||
      receipt.observedAt !== oldSource.observedAt ||
      !receipt.after ||
      !receipt.attemptedAt ||
      !receipt.verifiedAt ||
      !Number.isFinite(Date.parse(receipt.attemptedAt)) ||
      !Number.isFinite(Date.parse(receipt.verifiedAt)) ||
      Date.parse(receipt.attemptedAt) <
        Date.parse(inputs.originalBackup.createdAt) ||
      Date.parse(receipt.verifiedAt) < Date.parse(receipt.attemptedAt) ||
      Date.parse(receipt.verifiedAt) >
        Date.parse(inputs.originalReport.updatedAt) ||
      !isDeepStrictEqual(receipt.verificationMismatches, []) ||
      oldPlan.status !== "update" ||
      oldPlan.sourceId !== sourceId ||
      !oldPlan.reasons.includes(
        "legacy-neighborhood-suffix-district-unique-phone-road-match",
      ) ||
      !isDeepStrictEqual(receipt.updates, oldPlan.updates) ||
      !isDeepStrictEqual(receipt.fields, oldPlan.fields) ||
      !verifyStoreRefreshResult(
        old,
        receipt.updates,
        receipt.after,
        receipt.attemptedAt,
      ).valid
    ) {
      return hold("original-apply-not-fully-verified");
    }
    if (
      !identityFields.every((key) => row[key] === receipt.after![key]) ||
      row.name !== old.name
    ) {
      return hold("current-identity-drifted-from-previous-verified-after");
    }
    if (
      !source.address ||
      row.address !== source.address ||
      source.address !== oldSource.address ||
      oldPlan.updates.address !== source.address
    ) {
      return hold("current-source-original-full-address-mismatch");
    }
    const value = phone(row.phone_number);
    if (
      !value ||
      value !== phone(source.phone) ||
      value !== phone(old.phone_number) ||
      value !== phone(oldSource.phone)
    ) {
      return hold("complete-phone-mismatch");
    }
    if (
      current.filter((item) => phone(item.phone_number) === value).length !==
        1 ||
      phoneOwners.get(value)?.size !== 1 ||
      !phoneOwners.get(value)?.has(sourceId)
    ) {
      return hold("phone-not-unique-across-full-database-and-sources");
    }
    const sourceName = compactName(source.name);
    const oldSourceName = compactName(oldSource.name);
    const legacyName = compactName(old.name);
    const suffix =
      sourceName && legacyName.startsWith(sourceName)
        ? legacyName.slice(sourceName.length)
        : "";
    if (
      !sourceName ||
      sourceName !== oldSourceName ||
      typeof source.name !== "string" ||
      !/^[가-힣]+동$/.test(suffix) ||
      legacyName !== sourceName + suffix ||
      !tokens(old.address).includes(suffix) ||
      tokens(row.address).includes(suffix) ||
      row.name === source.name
    ) {
      return hold(
        "not-exact-prior-source-name-plus-removed-neighborhood-token",
      );
    }
    return {
      ...decision,
      status: "planned",
      reason: "verified-prior-association-alias-normalization-only",
      observedAt: source.observedAt,
      updates: { name: source.name },
    };
  });
}

export function verifyReviewedIdentityResult(
  before: StoreRefreshRow,
  name: string,
  after: StoreRefreshRow,
  attemptedAt: string,
): { valid: boolean; mismatches: string[]; invalidatedPlaceIds: string[] } {
  const mismatches: string[] = [];
  const invalidatedPlaceIds: string[] = [];
  for (const field of new Set([
    ...Object.keys(before),
    ...Object.keys(after),
  ])) {
    if (field === "name") {
      if (after.name !== name) mismatches.push(field);
    } else if (field === "updated_at") {
      if (
        !Number.isFinite(Date.parse(after.updated_at)) ||
        Date.parse(after.updated_at) !== Date.parse(attemptedAt)
      )
        mismatches.push(field);
    } else if (placeFields.includes(field)) {
      // The installed name-change trigger must clear, never replace, place IDs.
      if (after[field] !== null) mismatches.push(field);
      else if (typeof before[field] === "string")
        invalidatedPlaceIds.push(field);
    } else if (
      !isDeepStrictEqual(before[field], after[field]) ||
      !Object.hasOwn(before, field) ||
      !Object.hasOwn(after, field)
    ) {
      mismatches.push(field);
    }
  }
  return { valid: mismatches.length === 0, mismatches, invalidatedPlaceIds };
}

/** Injected I/O keeps tests entirely offline and proves backup/checkpoint ordering. */
export async function executeReviewedIdentities(
  inputs: ReviewedIdentityInputs,
  db: ReviewedIdentityDatabase,
  options: {
    apply: boolean;
    now: () => string;
    backup: (
      rows: StoreRefreshRow[],
      plan: ReviewedIdentityDecision[],
    ) => Promise<void>;
    checkpoint: (rows: ReviewedIdentityDecision[]) => Promise<void>;
  },
): Promise<ReviewedIdentityDecision[]> {
  const before = await db.readAll();
  const receipts = buildReviewedIdentityPlan(before, inputs, options.now());
  await options.backup(before, receipts);
  await options.checkpoint(receipts);
  if (!options.apply) return receipts;
  for (const receipt of receipts) {
    if (receipt.status !== "planned") continue;
    try {
      const current = await db.readAll();
      const fresh = buildReviewedIdentityPlan(
        current,
        inputs,
        options.now(),
      ).find((item) => item.storeId === receipt.storeId)!;
      const row = current.find((item) => item.id === receipt.storeId);
      if (
        fresh.status !== "planned" ||
        !isDeepStrictEqual(fresh.updates, receipt.updates)
      ) {
        receipt.status = "held";
        receipt.reason =
          fresh.status === "held" ? fresh.reason : "plan-drift-before-write";
        receipt.updates = {};
        await options.checkpoint(receipts);
        continue;
      }
      if (
        !row ||
        !isDeepStrictEqual(
          row,
          before.find((item) => item.id === row.id),
        )
      ) {
        receipt.status = "held";
        receipt.reason = "current-row-changed-after-backup";
        receipt.updates = {};
        await options.checkpoint(receipts);
        continue;
      }
      receipt.attemptedAt = options.now();
      receipt.status = "write_pending";
      await options.checkpoint(receipts);
      // A slow checkpoint must not outlive the execution-clock evidence gate.
      const lastCheck = buildReviewedIdentityPlan(
        current,
        inputs,
        options.now(),
      ).find((item) => item.storeId === receipt.storeId)!;
      if (
        lastCheck.status !== "planned" ||
        !isDeepStrictEqual(lastCheck.updates, receipt.updates)
      ) {
        receipt.status = "held";
        receipt.reason =
          lastCheck.status === "held"
            ? lastCheck.reason
            : "plan-drift-before-write";
        receipt.updates = {};
        await options.checkpoint(receipts);
        continue;
      }
      const name = receipt.updates.name!;
      const expected = Object.fromEntries(
        identityFields.map((key) => [key, row[key]]),
      ) as Pick<StoreRefreshRow, (typeof identityFields)[number]>;
      const result = await db.compareAndSet(expected, {
        name,
        updated_at: receipt.attemptedAt,
      });
      if (result === "conflict") {
        receipt.status = "conflict";
        receipt.reason = "compare-and-set-conflict-no-retry";
        await options.checkpoint(receipts);
        continue;
      }
      receipt.status = "written_unverified";
      receipt.reason = "awaiting-full-row-read-back";
      await options.checkpoint(receipts);
      const after = await db.read(receipt.storeId);
      if (!after) throw Error("post-write-read-failed");
      const verification = verifyReviewedIdentityResult(
        row,
        name,
        after,
        receipt.attemptedAt,
      );
      receipt.after = after;
      receipt.verificationMismatches = verification.mismatches;
      receipt.invalidatedPlaceIds = verification.invalidatedPlaceIds;
      if (!verification.valid) throw Error("post-write-verification-failed");
      receipt.status = "applied";
      receipt.reason = "full-row-read-back-verified-name-only";
      receipt.verifiedAt = options.now();
      await options.checkpoint(receipts);
    } catch {
      receipt.status = "failed";
      receipt.reason = "apply-outcome-unverified-no-retry-inspect-backup";
      await options.checkpoint(receipts);
      throw Error("reviewed-identity-apply-aborted-inspect-receipt");
    }
  }
  return receipts;
}

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: "boolean", default: false },
      report: { type: "string", default: "logs/reviewed-identities.json" },
      "config-env": { type: "string", default: ".env" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(
      "node --import tsx scripts/apply-reviewed-identities.ts [--apply] [--report logs/reviewed-identities.json] [--config-env .env]\nDry-run by default. Only 16 fixed prior associations; full exclusive backup, name-only CAS, place-ID invalidation, no retry. Other held stores are outside this utility.",
    );
    return;
  }
  const loadedPaths = [
    reviewPath,
    inputsPath,
    originalReportPath,
    originalBackupPath,
    values["config-env"]!,
  ];
  async function load(path: string) {
    loadedPaths.push(path);
    return JSON.parse(await readFile(path, "utf8"));
  }
  const review = await load(reviewPath);
  const paths = await load(inputsPath);
  const originalBackup = await load(originalBackupPath);
  const originalReport = await load(originalReportPath);
  const daily = await load(paths.observations);
  const mapping = await load(paths.mapping);
  const savedPaths = new Set<string>([
    review.scope.sourceSnapshot,
    review.scope.freshMappingRecheck,
    review.scope.seoulHistoricalSnapshot,
    review.scope.latestAppliedBackup,
    ...review.records.flatMap(
      (row: {
        sourceEvidence?: Array<{ references?: Array<{ artifact: string }> }>;
      }) =>
        (row.sourceEvidence ?? []).flatMap((source) =>
          (source.references ?? []).map((ref) => ref.artifact),
        ),
    ),
  ]);
  const savedSources: StoreLiveVerification[] = [];
  for (const path of savedPaths) {
    const saved = await load(path);
    savedSources.push(saved.observations ?? saved);
  }
  const inputs: ReviewedIdentityInputs = {
    review,
    mapping,
    daily,
    savedSources,
    originalBackup,
    originalReport,
  };
  const reportPath = resolve(values.report!);
  if (loadedPaths.some((path) => resolve(path) === reportPath))
    throw Error("report-must-not-overwrite-inputs");
  process.loadEnvFile(values["config-env"]!);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = values.apply
    ? process.env.SUPABASE_SERVICE_ROLE_KEY
    : process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key)
    throw Error("database-credentials-missing-apply-requires-service-role");
  const client = createClient(url, key, {
    db: { retry: false },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: (input, init) =>
        fetch(input, { ...init, signal: AbortSignal.timeout(30_000) }),
    },
  });
  const db: ReviewedIdentityDatabase = {
    async readAll() {
      const rows: StoreRefreshRow[] = [];
      let total: number | undefined;
      for (let offset = 0; ; offset += 200) {
        const { data, error, count } = await client
          .from("stores")
          .select("*", { count: "exact" })
          .order("id", { ascending: true })
          .range(offset, offset + 199);
        if (
          error ||
          !data ||
          typeof count !== "number" ||
          (total !== undefined && count !== total)
        )
          throw Error("full-database-read-failed-or-count-changed");
        total = count;
        rows.push(...(data as StoreRefreshRow[]));
        if (rows.length >= total) break;
        if (data.length !== 200)
          throw Error("full-database-pagination-incomplete");
      }
      if (!snapshotValid(rows, total!))
        throw Error("full-database-snapshot-invalid");
      return rows;
    },
    async read(id) {
      const { data, error } = await client
        .from("stores")
        .select("*")
        .eq("id", id)
        .single();
      if (error) throw Error("post-write-read-failed");
      return data as StoreRefreshRow | null;
    },
    async compareAndSet(expected, updates) {
      let query = client.from("stores").update(updates);
      for (const key of identityFields) {
        query =
          expected[key] === null
            ? query.is(key, null)
            : query.eq(key, expected[key]!);
      }
      const { data, error } = await query.select("id");
      if (error || !data) throw Error("write-outcome-unknown-no-retry");
      if (!data.length) return "conflict";
      if (data.length !== 1 || data[0].id !== expected.id)
        throw Error("unexpected-write-cardinality");
      return "written";
    },
  };
  const generatedAt = new Date().toISOString();
  const runId = `${generatedAt.replace(/[:.]/g, "-")}-${randomUUID()}`;
  const backupPath = `${reportPath}.${runId}.backup.json`;
  let created = false;
  await mkdir(dirname(reportPath), { recursive: true });
  const receipts = await executeReviewedIdentities(inputs, db, {
    apply: values.apply!,
    now: () => new Date().toISOString(),
    async backup(rows, plan) {
      await writeFile(
        backupPath,
        JSON.stringify(
          {
            version: 1,
            runId,
            createdAt: generatedAt,
            mode: values.apply ? "apply" : "dry-run",
            rows,
            inputs,
            plan,
          },
          null,
          2,
        ) + "\n",
        { flag: "wx", mode: 0o600 },
      );
    },
    async checkpoint(rows) {
      const counts = Object.fromEntries(
        [
          "planned",
          "held",
          "write_pending",
          "written_unverified",
          "applied",
          "conflict",
          "failed",
        ].map((status) => [
          status,
          rows.filter((row) => row.status === status).length,
        ]),
      );
      const report =
        JSON.stringify(
          {
            version: 1,
            runId,
            generatedAt,
            backup: backupPath,
            mode: values.apply ? "apply" : "dry-run",
            updatedAt: new Date().toISOString(),
            scope: "16-proven-prior-associations-name-only-not-all-182",
            allScopedStoresAccounted:
              rows.length === 16 &&
              new Set(rows.map((row) => row.storeId)).size === 16,
            counts,
            receipts: rows,
          },
          null,
          2,
        ) + "\n";
      if (!created) {
        await writeFile(reportPath, report, { flag: "wx", mode: 0o600 });
        created = true;
      } else {
        const temporary = `${reportPath}.${runId}.tmp`;
        await writeFile(temporary, report, { flag: "wx", mode: 0o600 });
        await rename(temporary, reportPath);
      }
    },
  });
  console.log(
    JSON.stringify({
      report: reportPath,
      backup: backupPath,
      scopedRows: receipts.length,
      applied: receipts.filter((row) => row.status === "applied").length,
      planned: receipts.filter((row) => row.status === "planned").length,
      held: receipts.filter((row) => row.status === "held").length,
      conflicts: receipts.filter((row) => row.status === "conflict").length,
      all182Resolved: false,
    }),
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch(() => {
    console.error(
      "Reviewed identity processing did not complete. Inspect local receipts/backup; no automatic retry.",
    );
    process.exitCode = 1;
  });
}
