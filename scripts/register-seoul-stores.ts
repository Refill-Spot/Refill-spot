import { randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import {
  buildNewStoreRegistrationPlan,
  verifyNewStoreRegistrationResult,
  type NewStoreInsert,
  type NewStoreRegistrationDecision,
  type NewStoreRegistrationInput,
  type RegistrationProvenance,
  type RegistrationRegistryEvidence,
} from "../lib/new-store-registration";
import type { StoreRefreshRow } from "../lib/store-refresh";

const usage = `Usage: node --import tsx scripts/register-seoul-stores.ts [--apply]
  [--input logs/seoul-eligible43-enriched.json]
  [--registry logs/seoul-eligible43-registry.json]
  [--report logs/seoul-registration.json] [--config-env .env]

Default: dry-run. Reads ALL current stores with exact-count pagination (minimum 439).
--apply requires SUPABASE_SERVICE_ROLE_KEY; saves an exclusive all-store backup first.
At most 29 candidates; source success observed within 24h, exact registry coordinates,
numbered Seoul-25-district road address, phone and explicit meal/buffet offerings required.
General menuItems are never published. Hours, ratings, images and source IDs are omitted.
Before EACH insert: read all current stores again and rebuild the full source plan.
Same normalized name/phone, same road/building or <=25m proximity requires review.
Existing receipts are loaded automatically. Any previous insert attempt is never retried.
Each attempt is checkpointed atomically before POST and after full-row GeoJSON read-back.
Unexpected errors abort immediately; ambiguous writes are not retried or upserted.
A repository-wide lock serializes this CLI; no cross-client database uniqueness is claimed.
Observation time does not establish publication currentness or today's business opening.
Exit codes: 0 completed/dry-run, 1 error/unverified write, 2 prior unverified attempt held.
`;

interface RegistrationReceipt extends Omit<
  NewStoreRegistrationDecision,
  "status"
> {
  status:
    | "planned"
    | "held"
    | "write_pending"
    | "written_unverified"
    | "applied"
    | "failed";
  attemptId?: string;
}

interface RegistrationAttempt {
  id: string;
  sourceId: string;
  status: "write_pending" | "written_unverified" | "applied" | "failed";
  reason: string;
  provenance: RegistrationProvenance;
  insert: NewStoreInsert;
  attemptedAt: string;
  storeId?: number;
  verifiedAt?: string;
  verificationMismatches?: string[];
  after?: Record<string, unknown>;
}

interface SavedReport {
  version: 1;
  kind: "seoul-new-store-registration";
  runId: string;
  attempts: RegistrationAttempt[];
  [field: string]: unknown;
}

class RegistrationFailure extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

async function readJson(path: string, code: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new RegistrationFailure(code);
  }
}

async function previousReport(path: string): Promise<SavedReport | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw new RegistrationFailure("previous-report-unreadable");
  }
  let saved: SavedReport;
  try {
    saved = JSON.parse(raw) as SavedReport;
  } catch {
    throw new RegistrationFailure("previous-report-invalid");
  }
  if (
    saved?.version !== 1 ||
    saved.kind !== "seoul-new-store-registration" ||
    typeof saved.runId !== "string" ||
    !Array.isArray(saved.attempts) ||
    saved.attempts.some(
      (attempt) =>
        !attempt ||
        typeof attempt.id !== "string" ||
        typeof attempt.sourceId !== "string" ||
        !attempt.sourceId.trim() ||
        !["write_pending", "written_unverified", "applied", "failed"].includes(
          attempt.status,
        ) ||
        attempt.provenance?.sourceId !== attempt.sourceId ||
        !attempt.insert ||
        typeof attempt.attemptedAt !== "string",
    ) ||
    new Set(saved.attempts.map((attempt) => attempt.sourceId)).size !==
      saved.attempts.length
  ) {
    throw new RegistrationFailure("previous-report-invalid");
  }
  return saved;
}

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: "boolean", default: false },
      input: { type: "string", default: "logs/seoul-eligible43-enriched.json" },
      registry: {
        type: "string",
        default: "logs/seoul-eligible43-registry.json",
      },
      report: { type: "string", default: "logs/seoul-registration.json" },
      "config-env": { type: "string", default: ".env" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const reportPath = resolve(values.report!);
  const inputPath = resolve(values.input!);
  const registryPath = resolve(values.registry!);
  const envPath = resolve(values["config-env"]!);
  // A single repo lock also prevents two different --report paths racing each other.
  const lockPath = resolve("logs/seoul-registration.lock");
  if (
    new Set([reportPath, inputPath, registryPath, envPath]).size !== 4 ||
    [reportPath, inputPath, registryPath, envPath].includes(lockPath)
  ) {
    throw new RegistrationFailure(
      "input-registry-env-report-paths-must-differ",
    );
  }
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new RegistrationFailure("environment-file-unavailable");
    }
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  // An anonymous/RLS-filtered snapshot cannot establish absence of duplicates.
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new RegistrationFailure(
      "full-database-service-role-credentials-required",
    );
  }
  const input = (await readJson(
    inputPath,
    "input-file-invalid",
  )) as NewStoreRegistrationInput;
  const registry = (await readJson(
    registryPath,
    "registry-file-invalid",
  )) as RegistrationRegistryEvidence;
  await mkdir(dirname(lockPath), { recursive: true });
  let lock;
  try {
    lock = await open(lockPath, "wx", 0o600);
  } catch {
    throw new RegistrationFailure(
      "registration-locked-review-existing-process-or-stale-lock",
    );
  }
  try {
    const previous = await previousReport(reportPath);
    // Supabase/PostgREST retries are explicitly disabled: a failed POST may have committed.
    const db = createClient(url, key, {
      db: { retry: false },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        fetch: (resource, init) =>
          fetch(resource, { ...init, signal: AbortSignal.timeout(30_000) }),
      },
    });
    async function readAllStores(): Promise<StoreRefreshRow[]> {
      const rows: StoreRefreshRow[] = [];
      let expectedTotal: number | undefined;
      for (let offset = 0; ; offset += 200) {
        const { data, error, count } = await db
          .from("stores")
          .select("*", { count: "exact" })
          .order("id", { ascending: true })
          .range(offset, offset + 199);
        if (
          error ||
          !Array.isArray(data) ||
          !Number.isSafeInteger(count) ||
          count! < 439
        ) {
          throw new RegistrationFailure(
            "complete-store-snapshot-read-failed-minimum-439",
          );
        }
        if (expectedTotal === undefined) {
          expectedTotal = count!;
        }
        if (count !== expectedTotal) {
          throw new RegistrationFailure(
            "store-count-changed-during-pagination",
          );
        }
        if (data.length !== Math.min(200, expectedTotal - offset)) {
          throw new RegistrationFailure("store-pagination-incomplete");
        }
        rows.push(...(data as StoreRefreshRow[]));
        if (rows.length >= expectedTotal) {
          break;
        }
      }
      if (
        rows.length !== expectedTotal ||
        rows.some(
          (row, index) =>
            !row ||
            !Number.isSafeInteger(row.id) ||
            row.id <= 0 ||
            (index > 0 && rows[index - 1].id >= row.id) ||
            typeof row.name !== "string" ||
            typeof row.address !== "string" ||
            !(
              row.phone_number === null || typeof row.phone_number === "string"
            ) ||
            !Object.hasOwn(row, "position_lat") ||
            !Object.hasOwn(row, "position_lng") ||
            typeof row.updated_at !== "string",
        )
      ) {
        throw new RegistrationFailure("store-snapshot-contract-invalid");
      }
      return rows;
    }
    const stores = await readAllStores();
    let plan: ReturnType<typeof buildNewStoreRegistrationPlan>;
    try {
      plan = buildNewStoreRegistrationPlan(stores, input, registry);
    } catch {
      throw new RegistrationFailure("registration-input-contract-invalid");
    }
    const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`;
    const backupPath = `${reportPath}.${runId}.backup.json`;
    const attempts: RegistrationAttempt[] = [...(previous?.attempts ?? [])];
    const previousBySource = new Map(
      attempts.map((attempt) => [attempt.sourceId, attempt]),
    );
    const receipts: RegistrationReceipt[] = plan.rows.map((row) => {
      const prior = previousBySource.get(row.sourceId);
      return {
        ...row,
        status: prior || row.status === "hold" ? "held" : "planned",
        reason: prior
          ? prior.status === "applied"
            ? "previous-verified-insert-never-replayed"
            : "previous-write-unverified-review-required-no-retry"
          : row.reason,
        attemptId: prior?.id,
      };
    });
    await mkdir(dirname(reportPath), { recursive: true });
    // Exclusive, all columns/all rows, public evidence, and prior receipts; no credentials.
    await writeFile(
      backupPath,
      JSON.stringify(
        {
          version: 1,
          runId,
          createdAt: plan.generatedAt,
          rows: stores,
          input,
          registry,
          plan,
          previousReport: previous,
        },
        null,
        2,
      ) + "\n",
      { flag: "wx", mode: 0o600 },
    );
    let phase = values.apply ? "applying" : "dry-run";
    let failureCode: string | undefined;
    const counts = () => ({
      total: receipts.length,
      candidates: plan.counts.candidates,
      planned: receipts.filter((row) => row.status === "planned").length,
      applied: receipts.filter((row) => row.status === "applied").length,
      held: receipts.filter((row) => row.status === "held").length,
      unverified: attempts.filter((attempt) => attempt.status !== "applied")
        .length,
    });
    async function checkpoint() {
      const temporary = `${reportPath}.${runId}.tmp`;
      await writeFile(
        temporary,
        JSON.stringify(
          {
            version: 1,
            kind: "seoul-new-store-registration",
            runId,
            previousRunId: previous?.runId,
            generatedAt: plan.generatedAt,
            updatedAt: new Date().toISOString(),
            mode: values.apply ? "apply" : "dry-run",
            phase,
            failureCode,
            input: inputPath,
            registry: registryPath,
            backup: backupPath,
            snapshotCount: stores.length,
            counts: counts(),
            receipts,
            attempts,
          },
          null,
          2,
        ) + "\n",
        { mode: 0o600 },
      );
      await rename(temporary, reportPath);
    }
    await checkpoint();
    if (values.apply) {
      try {
        for (const receipt of receipts) {
          if (receipt.status !== "planned") {
            continue;
          }
          // No cached snapshot: every insertion is preceded by a full fresh DB read.
          const current = await readAllStores();
          const fresh = buildNewStoreRegistrationPlan(current, input, registry)
            .rows[receipt.sourceIndex];
          receipt.provenance = fresh.provenance;
          receipt.duplicateStoreIds = fresh.duplicateStoreIds;
          receipt.reason = fresh.reason;
          if (fresh.status !== "candidate" || !fresh.insert) {
            receipt.status = "held";
            delete receipt.insert;
            await checkpoint();
            continue;
          }
          receipt.insert = fresh.insert;
          const attempt: RegistrationAttempt = {
            id: `${runId}:${receipt.sourceIndex}`,
            sourceId: receipt.sourceId,
            status: "write_pending",
            reason: "insert-outcome-unknown-until-read-back",
            provenance: fresh.provenance,
            insert: fresh.insert,
            attemptedAt: new Date().toISOString(),
          };
          receipt.status = "write_pending";
          receipt.reason = attempt.reason;
          receipt.attemptId = attempt.id;
          attempts.push(attempt);
          // An interrupted process must leave a durable do-not-retry receipt BEFORE POST.
          await checkpoint();
          const { data, error } = await db
            .from("stores")
            .insert(fresh.insert)
            .select("id");
          if (
            error ||
            !Array.isArray(data) ||
            data.length !== 1 ||
            !Number.isSafeInteger(data[0]?.id) ||
            data[0].id <= 0 ||
            current.some((row) => row.id === data[0].id)
          ) {
            throw new RegistrationFailure("insert-outcome-ambiguous-no-retry");
          }
          attempt.storeId = data[0].id;
          attempt.status = "written_unverified";
          attempt.reason = "awaiting-full-row-verification-no-retry";
          receipt.status = "written_unverified";
          receipt.reason = attempt.reason;
          await checkpoint();
          const { data: after, error: readError } = await db
            .from("stores")
            .select("*")
            .eq("id", attempt.storeId!)
            .single();
          if (readError || !after) {
            throw new RegistrationFailure("insert-read-back-failed-no-retry");
          }
          attempt.after = after as Record<string, unknown>;
          const verification = verifyNewStoreRegistrationResult(
            fresh.insert,
            attempt.after,
          );
          if (after.id !== attempt.storeId) {
            verification.mismatches.push("returned-id");
          }
          attempt.verificationMismatches = verification.mismatches;
          if (verification.mismatches.length) {
            attempt.status = "failed";
            attempt.reason = "insert-read-back-mismatch-no-retry";
            receipt.status = "failed";
            receipt.reason = attempt.reason;
            await checkpoint();
            throw new RegistrationFailure("insert-read-back-mismatch-no-retry");
          }
          attempt.status = "applied";
          attempt.reason =
            "full-row-identity-menus-and-epsg4326-geojson-verified";
          attempt.verifiedAt = new Date().toISOString();
          receipt.status = "applied";
          receipt.reason = attempt.reason;
          await checkpoint();
        }
        phase = "complete";
        await checkpoint();
      } catch (error) {
        phase = "aborted";
        failureCode =
          error instanceof RegistrationFailure
            ? error.code
            : "unexpected-registration-error-no-retry";
        try {
          await checkpoint();
        } catch {
          // The last atomic checkpoint and exclusive backup remain recovery evidence.
        }
        console.error(
          JSON.stringify({
            error: failureCode,
            runId,
            report: values.report,
            counts: counts(),
          }),
        );
        process.exitCode = 1;
        return;
      }
    }
    console.log(
      JSON.stringify({
        mode: values.apply ? "apply" : "dry-run",
        runId,
        counts: counts(),
        report: values.report,
        backup: backupPath,
      }),
    );
    if (attempts.some((attempt) => attempt.status !== "applied")) {
      process.exitCode = 2;
    }
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

main().catch((error: unknown) => {
  // SDK/transport errors can contain headers/keys. Emit only fixed, local error codes.
  console.error(
    JSON.stringify({
      error:
        error instanceof RegistrationFailure
          ? error.code
          : "registration-failed-inspect-local-receipts-no-automatic-retry",
    }),
  );
  process.exitCode = 1;
});
