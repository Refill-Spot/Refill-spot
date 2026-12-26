const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { isDeepStrictEqual } = require("node:util");
const {
  matchesOfficialRegistrationSource,
  usesOfficialRegistrationSource,
} = require("../lib/official-registration-source.cjs");

const SOURCE_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const PLAN_TIMEOUT_MS = 5 * 60 * 1000;
const SOURCE_STATUSES = new Set([
  "success",
  "source_unavailable",
  "missing_menu",
  "parse_failure",
  "blocked",
  "timeout",
  "browser_failure",
]);
const DATA_HOLDS = new Set(["source_unavailable", "missing_menu"]);
const HELP = `Usage: node scripts/daily-store-refresh.cjs --confirm-source-permission [--apply-verified]

Default: observe all known DiningCode sources and generate a database-read-only plan.
Reviewed official branch registrations are not DiningCode sources and are omitted.
Requires the sibling refill-spot-crawler/venv/Scripts/python.exe and a logged-in
Ego Lite (ego-browser) session. Source permission must be explicitly confirmed on every invocation.
--apply-verified additionally authorizes the existing apply CLI with --approved-plan,
the exact fresh observations/mapping, and a separate applied-plan.json report.
Its exclusive backup, identity CAS, freshness checks and full-row verification remain
required. No apply follows incomplete, malformed, blocked or transport-failed sources.
Known source_unavailable/missing_menu data holds need review but do not block verified
successes. Human review remains required for held rows; there are no inferred closures,
unmatched guesses, registration, registry enrichment, scheduling, or automatic write retries.
The source verifier opens a page a second time only after a timeout or missing CLI result.
Each source batch is limited to two hours; each planner/apply call to five minutes.
Every existing lock blocks runs and is preserved. ESRCH-confirmed orphan locks return
orphan-lock-requires-reviewed-recovery; recovery requires separate manual review.
Active, inaccessible and malformed locks remain blocked; interrupted files are preserved.
Before applying, an exclusive .apply-quarantine.json durably records write intent.
Any existing quarantine blocks apply until separate manual review and removal; read-only
runs preserve it. It clears only after verified success and saved final reports.
Without a marker, prior timestamp/UUID run reports and apply receipts are checked for
unresolved writes. Unrelated directories and external paths are not scanned.
Manual recovery must preserve and archive unresolved run folders outside daily-refresh
after reconciling actual database rows and backups; removing last-run.json is not recovery.
last-run.json points only to a local, atomic status report. productionWrites reports
verified changed rows, or null when the apply outcome cannot be verified.
--help prints this text without accessing files or starting subprocesses.
`;

class RefreshFailure extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function requireValue(condition, code) {
  if (!condition) throw new RefreshFailure(code);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sourceLink(value) {
  requireValue(
    isObject(value) &&
      typeof value.sourceId === "string" &&
      /^[A-Za-z0-9_-]+$/.test(value.sourceId),
    "source-identity-invalid",
  );
  requireValue(typeof value.sourceUrl === "string", "source-url-invalid");
  let url;
  try {
    url = new URL(value.sourceUrl);
  } catch {
    throw new RefreshFailure("source-url-invalid");
  }
  requireValue(
    url.origin === "https://www.diningcode.com" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.pathname === "/profile.php" &&
      [...url.searchParams].length === 1 &&
      url.searchParams.get("rid") === value.sourceId,
    "source-url-invalid",
  );
  return {
    sourceId: value.sourceId,
    sourceUrl: `https://www.diningcode.com/profile.php?rid=${value.sourceId}`,
  };
}

// Identity fields here are historical hints, never fresh observations or verification.
function manifestEntry(value) {
  const result = sourceLink(value);
  for (const key of ["name", "address"]) {
    if (Object.hasOwn(value, key)) {
      requireValue(
        typeof value[key] === "string" && value[key].trim(),
        "manifest-identity-invalid",
      );
      result[key] = value[key];
    }
  }
  return result;
}

function buildManifest(existing, registration, recovered) {
  requireValue(
    Array.isArray(existing) && existing.length > 0,
    "manifest-invalid",
  );
  requireValue(
    isObject(registration) &&
      registration.version === 1 &&
      registration.kind === "seoul-new-store-registration" &&
      Array.isArray(registration.attempts),
    "registration-invalid",
  );
  requireValue(
    isObject(recovered) && Array.isArray(recovered.records),
    "mapping-invalid",
  );
  const sources = new Map();
  for (const entry of existing) {
    const item = manifestEntry(entry);
    if (!sources.has(item.sourceId)) sources.set(item.sourceId, item);
  }
  const existingSources = sources.size;
  const links = new Map();
  function addMapping(storeId, status, candidates) {
    requireValue(
      Number.isSafeInteger(storeId) &&
        storeId > 0 &&
        ["historical_candidate", "ambiguous", "not_found"].includes(status) &&
        Array.isArray(candidates) &&
        (status !== "not_found" || candidates.length === 0) &&
        (status !== "historical_candidate" || candidates.length === 1),
      "mapping-invalid",
    );
    let link = links.get(storeId);
    if (!link) {
      // A missing historical match must not poison a later applied registration link.
      link = {
        storeId,
        status: status === "not_found" ? "historical_candidate" : status,
        verifiedCurrentIdentity: false,
        candidates: [],
      };
      links.set(storeId, link);
    }
    if (status === "ambiguous") link.status = "ambiguous";
    for (const candidate of candidates) {
      const item = sourceLink(candidate);
      if (!link.candidates.some((old) => old.sourceId === item.sourceId))
        link.candidates.push(item);
    }
    if (link.candidates.length > 1) link.status = "ambiguous";
  }
  for (const record of recovered.records) {
    requireValue(isObject(record), "mapping-invalid");
    addMapping(record.storeId, record.status, record.candidates);
  }
  const applied = new Set();
  for (const attempt of registration.attempts) {
    requireValue(isObject(attempt), "registration-attempt-invalid");
    if (attempt.status !== "applied") continue;
    requireValue(
      isObject(attempt.provenance) &&
        isObject(attempt.after) &&
        attempt.sourceId === attempt.provenance.sourceId &&
        Number.isSafeInteger(attempt.storeId) &&
        attempt.storeId > 0 &&
        attempt.after.id === attempt.storeId &&
        typeof attempt.after.name === "string" &&
        attempt.after.name.trim() &&
        typeof attempt.after.address === "string" &&
        attempt.after.address.trim(),
      "applied-attempt-invalid",
    );
    const { sourceId, origin, registryId, sourceUrl } = attempt.provenance;
    if (usesOfficialRegistrationSource(sourceId, origin)) {
      requireValue(
        matchesOfficialRegistrationSource(
          sourceId, origin, attempt.after.name, registryId, sourceUrl,
        ),
        "source-identity-invalid",
      );
      continue;
    }
    const item = manifestEntry({
      sourceId,
      sourceUrl,
      name: attempt.after.name,
      address: attempt.after.address,
    });
    if (!sources.has(item.sourceId)) sources.set(item.sourceId, item);
    addMapping(attempt.storeId, "historical_candidate", [item]);
    applied.add(`${attempt.storeId}:${item.sourceId}`);
  }
  return {
    manifest: [...sources.values()],
    mapping: {
      records: [...links.values()]
        .map((link) => ({
          ...link,
          status: link.candidates.length === 0 ? "ambiguous" : link.status,
        }))
        .sort((a, b) => a.storeId - b.storeId),
    },
    counts: {
      existingSources,
      registeredSourcesAdded: sources.size - existingSources,
      knownSources: sources.size,
      appliedStoreSourceLinks: applied.size,
      mappedStores: links.size,
    },
  };
}

function readJson(file, code) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw new RefreshFailure(code);
  }
}

function atomicJson(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function applyQuarantined(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch (error) {
    return error.code !== "ENOENT";
  }
}

function quarantineApply(file, intent) {
  let descriptor;
  try {
    descriptor = fs.openSync(file, "wx", 0o600);
  } catch (error) {
    throw new RefreshFailure(
      error.code === "EEXIST"
        ? "unresolved-apply-requires-reviewed-recovery"
        : "apply-quarantine-unavailable",
    );
  }
  // Even a partial/invalid intent remains a barrier; never remove it on failure.
  try {
    fs.writeFileSync(descriptor, `${JSON.stringify(intent, null, 2)}\n`);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function existingLockCode(file, checkProcess) {
  try {
    const owner = readJson(file, "lock-invalid");
    if (
      !isObject(owner) ||
      !Number.isSafeInteger(owner.pid) ||
      owner.pid <= 0 ||
      typeof owner.token !== "string" ||
      !owner.token.trim()
    )
      return "overlap-lock-held";
    try {
      checkProcess(owner.pid);
    } catch (error) {
      if (error?.code === "ESRCH")
        return "orphan-lock-requires-reviewed-recovery";
    }
  } catch {
    // Diagnostics never modify a lock or authorize recovery.
  }
  return "overlap-lock-held";
}

// Never retain or print subprocess output: transport diagnostics can contain secrets.
function execute(spawn, executable, args, cwd, timeout) {
  let result;
  try {
    result = spawn(executable, args, {
      cwd,
      timeout,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
  } catch {
    return { exitCode: null, code: "subprocess-start-failed" };
  }
  if (!result || typeof result !== "object")
    return { exitCode: null, code: "subprocess-result-invalid" };
  const exitCode = Number.isInteger(result.status) ? result.status : null;
  if (result.error) {
    const codes = {
      ETIMEDOUT: "subprocess-timeout",
      ENOENT: "subprocess-not-found",
      EACCES: "subprocess-access-denied",
      EPERM: "subprocess-access-denied",
    };
    return { exitCode, code: codes[result.error.code] || "subprocess-failed" };
  }
  if (result.signal) return { exitCode, code: "subprocess-signaled" };
  return { exitCode, code: exitCode === 0 ? "ok" : "subprocess-nonzero" };
}

function checkpointRecords(file, entries, startedAt, finishedAt) {
  const saved = readJson(file, "source-checkpoint-invalid");
  requireValue(
    isObject(saved) &&
      isObject(saved.records) &&
      typeof saved.manifestFingerprint === "string" &&
      /^[a-f0-9]{64}$/.test(saved.manifestFingerprint) &&
      typeof saved.parserVersion === "string" &&
      /^[a-f0-9]{64}$/.test(saved.parserVersion),
    "source-checkpoint-invalid",
  );
  const ids = new Set(entries.map((entry) => entry.sourceId));
  requireValue(
    Object.keys(saved.records).length === ids.size &&
      Object.keys(saved.records).every((key) => ids.has(key)),
    "source-checkpoint-invalid",
  );
  const records = [];
  const counts = { pending: 0 };
  for (const [id, record] of Object.entries(saved.records)) {
    requireValue(
      isObject(record) && record.sourceId === id,
      "source-checkpoint-invalid",
    );
    if (record.status === "pending") {
      requireValue(record.observedAt === null, "source-checkpoint-invalid");
      counts.pending++;
      continue;
    }
    requireValue(
      SOURCE_STATUSES.has(record.status) &&
        typeof record.observedAt === "string" &&
        /(Z|[+-]\d{2}:\d{2})$/.test(record.observedAt) &&
        Number.isFinite(Date.parse(record.observedAt)) &&
        Date.parse(record.observedAt) >= Date.parse(startedAt) &&
        Date.parse(record.observedAt) <= Date.parse(finishedAt),
      "source-checkpoint-invalid",
    );
    for (const key of [
      "name",
      "address",
      "phone",
      "openHours",
      "breakTime",
      "origin",
    ]) {
      requireValue(
        record[key] === undefined ||
          record[key] === null ||
          typeof record[key] === "string",
        "source-checkpoint-invalid",
      );
    }
    for (const [key, bound] of [
      ["lat", 90],
      ["lng", 180],
    ]) {
      requireValue(
        record[key] === undefined ||
          record[key] === null ||
          (typeof record[key] === "number" &&
            Number.isFinite(record[key]) &&
            Math.abs(record[key]) <= bound),
        "source-checkpoint-invalid",
      );
    }
    requireValue(
      record.menuItems === undefined ||
        (Array.isArray(record.menuItems) &&
          record.menuItems.every(
            (item) =>
              isObject(item) &&
              typeof item.name === "string" &&
              item.name.trim() &&
              (item.price === null || typeof item.price === "string") &&
              (item.price_numeric === undefined ||
                item.price_numeric === null ||
                (typeof item.price_numeric === "number" &&
                  Number.isFinite(item.price_numeric))),
          )),
      "source-checkpoint-invalid",
    );
    requireValue(
      record.eligibility === undefined ||
        record.eligibility === null ||
        isObject(record.eligibility),
      "source-checkpoint-invalid",
    );
    if (record.status === "success") {
      requireValue(
        record.origin === "current_rendered_source" &&
          typeof record.name === "string" &&
          record.name.trim() &&
          typeof record.address === "string" &&
          record.address.trim() &&
          Array.isArray(record.menuItems),
        "source-checkpoint-invalid",
      );
    }
    counts[record.status] = (counts[record.status] || 0) + 1;
    // Pending/unvisited sources are absent, so the existing planner holds them.
    records.push(
      Object.fromEntries(
        [
          "sourceId",
          "status",
          "observedAt",
          "name",
          "address",
          "phone",
          "lat",
          "lng",
          "menuItems",
          "openHours",
          "breakTime",
          "eligibility",
          "origin",
        ]
          .filter((key) => Object.hasOwn(record, key))
          .map((key) => [key, record[key]]),
      ),
    );
  }
  return { records, counts };
}

function planCounts(file) {
  const saved = readJson(file, "planner-report-invalid");
  requireValue(
    isObject(saved) &&
      saved.version === 1 &&
      saved.mode === "dry-run" &&
      saved.phase === "dry-run" &&
      saved.allStoresAccounted === true &&
      saved.failureCode === undefined &&
      isObject(saved.counts) &&
      Array.isArray(saved.receipts),
    "planner-report-invalid",
  );
  const counts = {};
  for (const key of [
    "total",
    "changed",
    "planned",
    "held",
    "conflicts",
    "unverified",
    "coordinateUpdated",
    "coordinatePlanned",
    "coordinateSkipped",
    "placeIdsInvalidated",
  ]) {
    requireValue(
      Number.isSafeInteger(saved.counts[key]) && saved.counts[key] >= 0,
      "planner-report-invalid",
    );
    counts[key] = saved.counts[key];
  }
  requireValue(
    counts.total >= 439 &&
      counts.total === saved.receipts.length &&
      counts.total === counts.planned + counts.held &&
      counts.changed === 0 &&
      counts.conflicts === 0 &&
      counts.unverified === 0 &&
      counts.coordinateUpdated === 0 &&
      counts.placeIdsInvalidated === 0 &&
      counts.coordinatePlanned <= counts.planned &&
      counts.coordinateSkipped === counts.total &&
      new Set(saved.receipts.map((receipt) => receipt?.storeId)).size ===
        counts.total,
    "planner-report-invalid",
  );
  for (const status of ["planned", "held"]) {
    requireValue(
      saved.receipts.filter(
        (receipt) =>
          receipt?.status === status &&
          Number.isSafeInteger(receipt.storeId) &&
          receipt.storeId > 0,
      ).length === counts[status],
      "planner-report-invalid",
    );
  }
  requireValue(
    saved.receipts.every(
      (receipt) =>
        isObject(receipt.updates) &&
        (receipt.status === "held" ||
          (Object.keys(receipt.updates).length > 0 &&
            typeof receipt.sourceId === "string" &&
            /^[A-Za-z0-9_-]+$/.test(receipt.sourceId) &&
            typeof receipt.observedAt === "string" &&
            Number.isFinite(Date.parse(receipt.observedAt)))),
    ),
    "planner-report-invalid",
  );
  return { counts, receipts: saved.receipts };
}

function applyResult(file, plan) {
  const saved = readJson(file, "apply-report-invalid");
  requireValue(
    isObject(saved) &&
      saved.version === 1 &&
      saved.mode === "apply" &&
      ["complete", "aborted", "applying"].includes(saved.phase) &&
      saved.allStoresAccounted === true &&
      isObject(saved.counts) &&
      Array.isArray(saved.receipts),
    "apply-report-invalid",
  );
  const counts = {};
  for (const key of Object.keys(plan.counts)) {
    requireValue(
      Number.isSafeInteger(saved.counts[key]) && saved.counts[key] >= 0,
      "apply-report-invalid",
    );
    counts[key] = saved.counts[key];
  }
  requireValue(
    counts.total >= 439 &&
      counts.total === saved.receipts.length &&
      counts.total ===
        counts.changed +
          counts.planned +
          counts.held +
          counts.conflicts +
          counts.unverified &&
      counts.coordinateUpdated <= counts.changed &&
      counts.coordinatePlanned <= counts.planned &&
      counts.coordinateSkipped === counts.total - counts.coordinateUpdated &&
      counts.placeIdsInvalidated <= counts.changed * 2 &&
      new Set(saved.receipts.map((receipt) => receipt?.storeId)).size ===
        counts.total,
    "apply-report-invalid",
  );
  const statuses = {
    applied: "changed",
    planned: "planned",
    held: "held",
    conflict: "conflicts",
    write_pending: "unverified",
    written_unverified: "unverified",
    failed: "unverified",
  };
  const actual = Object.fromEntries(
    ["changed", "planned", "held", "conflicts", "unverified"].map((key) => [
      key,
      0,
    ]),
  );
  for (const receipt of saved.receipts) {
    requireValue(
      isObject(receipt) &&
        Number.isSafeInteger(receipt.storeId) &&
        receipt.storeId > 0 &&
        Object.hasOwn(statuses, receipt.status),
      "apply-report-invalid",
    );
    actual[statuses[receipt.status]]++;
  }
  requireValue(
    Object.entries(actual).every(([key, count]) => counts[key] === count),
    "apply-report-invalid",
  );
  const failures = [];
  const approved = new Map(
    plan.receipts.map((receipt) => [receipt.storeId, receipt]),
  );
  if (
    counts.total !== plan.counts.total ||
    counts.changed > plan.counts.planned ||
    saved.receipts.some((receipt) => {
      const before = approved.get(receipt.storeId);
      return (
        !before ||
        (receipt.status !== "held" &&
          (before.status !== "planned" ||
            before.sourceId !== receipt.sourceId ||
            before.observedAt !== receipt.observedAt ||
            !isDeepStrictEqual(before.updates, receipt.updates)))
      );
    })
  )
    failures.push("apply-exceeded-approved-plan");
  if (counts.conflicts > 0) failures.push("apply-conflicts");
  if (counts.unverified > 0) failures.push("apply-writes-unverified");
  if (
    saved.receipts.some(
      (receipt) => receipt.reason === "approval-drift-before-write",
    )
  ) {
    failures.push("apply-approval-drift");
  }
  if (
    saved.phase !== "complete" ||
    counts.planned > 0 ||
    saved.failureCode !== undefined
  ) {
    failures.push("apply-incomplete-or-failed");
  }
  const knownFailures = new Set([
    "invalid-coordinate-compare-and-set",
    "database-write-failed-or-outcome-unknown",
    "unexpected-write-cardinality",
    "post-write-read-failed",
    "post-write-verification-failed",
    "unexpected-apply-failure-outcome-may-be-unverified",
  ]);
  if (saved.failureCode !== undefined) {
    failures.push(
      knownFailures.has(saved.failureCode)
        ? saved.failureCode
        : "apply-reported-failure",
    );
  }
  return { counts, failures };
}

function unresolvedHistoricalApply(logRoot, currentFolder, local) {
  const runName =
    /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  let entries;
  try {
    entries = fs.readdirSync(logRoot, { withFileTypes: true });
  } catch {
    return { code: "prior-run-history-unavailable" };
  }
  for (const entry of entries) {
    if (
      !runName.test(entry.name) ||
      (!entry.isDirectory() && !entry.isSymbolicLink())
    )
      continue;
    const folder = path.join(logRoot, entry.name);
    if (folder === currentFolder) continue;
    const status = path.join(folder, "status.json");
    const appliedFile = path.join(folder, "applied-plan.json");
    const unresolved = {
      code: "prior-apply-unresolved",
      status: local(status),
      appliedPlan: local(appliedFile),
    };
    try {
      requireValue(
        !entry.isSymbolicLink() && fs.lstatSync(status).isFile(),
        "prior-run-report-invalid",
      );
      const saved = readJson(status, "prior-run-report-invalid");
      requireValue(
        isObject(saved) &&
          saved.version === 1 &&
          [
            "observation-and-dry-run",
            "observation-and-verified-apply",
          ].includes(saved.mode),
        "prior-run-report-invalid",
      );
      const noApply =
        saved.apply === undefined ||
        (isObject(saved.apply) &&
          [
            "skipped-unsafe-source-or-plan",
            "unresolved-apply-requires-reviewed-recovery",
          ].includes(saved.apply.code));
      // Observation/source/plan failures are safe only when no apply was started.
      if (
        noApply &&
        saved.productionWrites === 0 &&
        !fs.existsSync(appliedFile) &&
        ["running", "needs-attention", "review-ready", "needs-review"].includes(
          saved.phase,
        ) &&
        (saved.mode === "observation-and-verified-apply" ||
          saved.apply === undefined)
      )
        continue;
      requireValue(
        saved.mode === "observation-and-verified-apply" &&
          isObject(saved.apply) &&
          saved.apply.code === "ok" &&
          saved.apply.exitCode === 0 &&
          saved.exitCode === 0 &&
          ["applied", "applied-needs-review"].includes(saved.phase) &&
          Array.isArray(saved.failures) &&
          saved.failures.length === 0,
        "prior-apply-unresolved",
      );
      const planFile = path.join(folder, "review-plan.json");
      requireValue(
        [appliedFile, planFile].every((file) => fs.lstatSync(file).isFile()),
        "prior-apply-unresolved",
      );
      const applied = applyResult(appliedFile, planCounts(planFile));
      requireValue(
        applied.failures.length === 0 &&
          saved.productionWrites === applied.counts.changed,
        "prior-apply-unresolved",
      );
    } catch {
      return unresolved;
    }
  }
  return null;
}

function run({
  argv = process.argv.slice(2),
  cwd = process.cwd(),
  spawn = spawnSync,
  now = () => new Date(),
  checkProcess = (pid) => process.kill(pid, 0),
} = {}) {
  if (argv.length === 1 && argv[0] === "--help")
    return { exitCode: 0, code: "help", help: HELP };
  if (
    !argv.includes("--confirm-source-permission") ||
    new Set(argv).size !== argv.length ||
    argv.some(
      (arg) =>
        !["--confirm-source-permission", "--apply-verified"].includes(arg),
    )
  ) {
    return { exitCode: 2, code: "explicit-source-permission-required" };
  }
  const applyVerified = argv.includes("--apply-verified");
  const root = path.resolve(cwd);
  const logRoot = path.join(root, "logs", "daily-refresh");
  const lockFile = path.join(logRoot, ".lock.json");
  const quarantineFile = path.join(logRoot, ".apply-quarantine.json");
  const token = randomUUID();
  let lockOwned = false;
  let quarantineOwned = false;
  let applyComplete = false;
  let report;
  let statusFile;
  const local = (file) => path.relative(root, file).split(path.sep).join("/");
  try {
    fs.mkdirSync(logRoot, { recursive: true });
    let descriptor;
    try {
      descriptor = fs.openSync(lockFile, "wx", 0o600);
    } catch (error) {
      if (error.code !== "EEXIST") throw new RefreshFailure("lock-unavailable");
      return { exitCode: 1, code: existingLockCode(lockFile, checkProcess) };
    }
    lockOwned = true;
    try {
      fs.writeFileSync(descriptor, JSON.stringify({ token, pid: process.pid }));
    } finally {
      fs.closeSync(descriptor);
    }
    const startedAt = now().toISOString();
    const runId = `${startedAt.replace(/[:.]/g, "-")}-${token}`;
    const runFolder = path.join(logRoot, runId);
    fs.mkdirSync(runFolder);
    statusFile = path.join(runFolder, "status.json");
    const manifestFile = path.join(runFolder, "manifest.json");
    const mappingFile = path.join(runFolder, "mapping.json");
    const observationFile = path.join(runFolder, "observations.json");
    const planFile = path.join(runFolder, "review-plan.json");
    const appliedFile = path.join(runFolder, "applied-plan.json");
    const markerPresent = applyQuarantined(quarantineFile);
    const historicalApply = markerPresent
      ? null
      : unresolvedHistoricalApply(logRoot, runFolder, local);
    report = {
      version: 1,
      runId,
      startedAt,
      mode: applyVerified
        ? "observation-and-verified-apply"
        : "observation-and-dry-run",
      phase: "running",
      productionWrites: 0,
      humanReviewRequired: true,
      closureInferences: 0,
      needsReview: false,
      priorApplyUnresolved: markerPresent || historicalApply !== null,
      sourceBatches: [],
      failures: [],
      failureCodeCounts: {},
      paths: {
        status: local(statusFile),
        manifest: local(manifestFile),
        mapping: local(mappingFile),
        observations: local(observationFile),
        reviewPlan: local(planFile),
        applyQuarantine: local(quarantineFile),
      },
    };
    if (historicalApply) report.unresolvedHistoricalApply = historicalApply;
    if (applyVerified) report.paths.appliedPlan = local(appliedFile);
    atomicJson(statusFile, report);
    if (applyVerified && report.priorApplyUnresolved) {
      report.apply = { code: "unresolved-apply-requires-reviewed-recovery" };
      if (!markerPresent)
        quarantineApply(quarantineFile, {
          version: 1,
          token,
          runId,
          startedAt,
          status: local(statusFile),
          unresolvedHistoricalApply: historicalApply,
        });
      throw new RefreshFailure("unresolved-apply-requires-reviewed-recovery");
    }
    const built = buildManifest(
      readJson(
        path.join(root, "logs", "crawler-full-manifest.json"),
        "manifest-unavailable",
      ),
      readJson(
        path.join(root, "logs", "seoul-registration.json"),
        "registration-unavailable",
      ),
      readJson(
        path.join(root, "logs", "recovered-source-links.json"),
        "mapping-unavailable",
      ),
    );
    report.sources = built.counts;
    atomicJson(manifestFile, built.manifest);
    atomicJson(mappingFile, built.mapping);
    const crawler = path.resolve(root, "..", "refill-spot-crawler");
    const python = path.resolve(crawler, "venv", "Scripts", "python.exe");
    const verify = path.resolve(crawler, "scripts", "verify_live_stores.py");
    const planner = path.resolve(root, "scripts", "apply-store-refresh.ts");
    requireValue(
      [python, verify, planner].every(
        (file) => fs.existsSync(file) && fs.statSync(file).isFile(),
      ),
      "runtime-files-unavailable",
    );
    const records = [];
    const statusCounts = {};
    for (let offset = 0; offset < built.manifest.length; offset += 500) {
      const entries = built.manifest.slice(offset, offset + 500);
      const batch = Math.floor(offset / 500) + 1;
      const batchManifest =
        built.manifest.length <= 500
          ? manifestFile
          : path.join(runFolder, `manifest-${batch}.json`);
      if (batchManifest !== manifestFile) atomicJson(batchManifest, entries);
      const output = path.join(runFolder, `source-${batch}.json`);
      const checkpoint = `${output}.checkpoint.json`;
      const execution = execute(
        spawn,
        python,
        [
          verify,
          "--manifest",
          batchManifest,
          "--output",
          output,
          "--limit",
          String(entries.length),
          "--gap",
          "3",
          "--confirm-source-permission",
        ],
        crawler,
        SOURCE_TIMEOUT_MS,
      );
      const source = {
        batch,
        expected: entries.length,
        ...execution,
        checkpoint: local(checkpoint),
      };
      report.sourceBatches.push(source);
      let observed;
      try {
        observed = checkpointRecords(
          checkpoint,
          entries,
          startedAt,
          now().toISOString(),
        );
      } catch (error) {
        if (execution.code !== "ok")
          report.failures.push({ stage: "source", batch, ...execution });
        report.failures.push({
          stage: "source",
          batch,
          code:
            error instanceof RefreshFailure
              ? error.code
              : "source-checkpoint-invalid",
        });
        break;
      }
      source.counts = observed.counts;
      const dataHolds = observed.records.filter((record) =>
        DATA_HOLDS.has(record.status),
      ).length;
      const unsafe =
        observed.counts.pending > 0 ||
        observed.records.some(
          (record) =>
            record.status !== "success" && !DATA_HOLDS.has(record.status),
        );
      // The verifier returns 1 for any non-success, including ordinary data holds.
      const holdExit =
        execution.code === "subprocess-nonzero" &&
        execution.exitCode === 1 &&
        dataHolds > 0 &&
        !unsafe;
      source.outcome =
        unsafe || (execution.code !== "ok" && !holdExit)
          ? "source-failed"
          : dataHolds > 0
            ? "needs-review"
            : "verified";
      if (execution.code !== "ok" && !holdExit)
        report.failures.push({ stage: "source", batch, ...execution });
      records.push(...observed.records);
      for (const [status, count] of Object.entries(observed.counts)) {
        statusCounts[status] = (statusCounts[status] || 0) + count;
      }
      // Respect the verifier's access-policy/circuit-breaker stop; never retry around it.
      if ((execution.code !== "ok" && !holdExit) || unsafe) break;
    }
    statusCounts.pending = built.manifest.length - records.length;
    report.observations = {
      expected: built.manifest.length,
      recorded: records.length,
      statusCounts,
    };
    report.needsReview = records.some((record) =>
      DATA_HOLDS.has(record.status),
    );
    if (
      records.length !== built.manifest.length ||
      records.some(
        (record) =>
          record.status !== "success" && !DATA_HOLDS.has(record.status),
      )
    ) {
      report.failures.push({
        stage: "source",
        code: "sources-incomplete-or-failed",
      });
    }
    atomicJson(observationFile, { records });
    let plan;
    if (records.length > 0) {
      const execution = execute(
        spawn,
        process.execPath,
        [
          "--import",
          "tsx",
          planner,
          "--observations",
          observationFile,
          "--mapping",
          mappingFile,
          "--report",
          planFile,
        ],
        root,
        PLAN_TIMEOUT_MS,
      );
      report.planner = { ...execution };
      if (execution.code !== "ok")
        report.failures.push({ stage: "planner", ...execution });
      try {
        plan = planCounts(planFile);
        report.planner.counts = plan.counts;
      } catch (error) {
        report.failures.push({
          stage: "planner",
          code:
            error instanceof RefreshFailure
              ? error.code
              : "planner-report-invalid",
        });
      }
    } else {
      report.planner = { code: "skipped-no-valid-checkpoint-records" };
      report.failures.push({
        stage: "planner",
        code: "skipped-no-valid-checkpoint-records",
      });
    }
    if (applyVerified) {
      if (report.failures.length || !plan) {
        report.apply = { code: "skipped-unsafe-source-or-plan" };
      } else {
        report.productionWrites = null;
        // Persist intent before starting a process that may write or be interrupted.
        report.apply = { code: "running" };
        quarantineApply(quarantineFile, {
          version: 1,
          token,
          runId,
          startedAt,
          status: local(statusFile),
          reviewPlan: local(planFile),
          appliedPlan: local(appliedFile),
        });
        quarantineOwned = true;
        atomicJson(statusFile, report);
        const execution = execute(
          spawn,
          process.execPath,
          [
            "--import",
            "tsx",
            planner,
            "--apply",
            "--approved-plan",
            planFile,
            "--observations",
            observationFile,
            "--mapping",
            mappingFile,
            "--report",
            appliedFile,
          ],
          root,
          PLAN_TIMEOUT_MS,
        );
        report.apply = { ...execution };
        if (execution.code !== "ok")
          report.failures.push({ stage: "apply", ...execution });
        try {
          const applied = applyResult(appliedFile, plan);
          report.apply.counts = applied.counts;
          report.productionWrites = applied.counts.changed;
          for (const code of applied.failures)
            report.failures.push({ stage: "apply", code });
          report.humanReviewRequired =
            report.needsReview ||
            applied.counts.held > 0 ||
            applied.failures.length > 0;
          applyComplete =
            execution.code === "ok" && applied.failures.length === 0;
        } catch (error) {
          report.failures.push({
            stage: "apply",
            code:
              error instanceof RefreshFailure
                ? error.code
                : "apply-report-invalid",
          });
        }
      }
    }
  } catch (error) {
    const code =
      error instanceof RefreshFailure ? error.code : "daily-refresh-failed";
    if (!report) return { exitCode: 1, code };
    report.failures.push({ stage: "workflow", code });
  } finally {
    if (report && statusFile) {
      try {
        report.finishedAt = now().toISOString();
        if (report.failures.length) report.humanReviewRequired = true;
        report.phase = report.failures.length
          ? "needs-attention"
          : report.apply?.code === "ok"
            ? report.humanReviewRequired
              ? "applied-needs-review"
              : "applied"
            : report.needsReview
              ? "needs-review"
              : "review-ready";
        report.exitCode = report.failures.length ? 1 : 0;
        for (const failure of report.failures) {
          report.failureCodeCounts[failure.code] =
            (report.failureCodeCounts[failure.code] || 0) + 1;
        }
        atomicJson(statusFile, report);
        atomicJson(path.join(logRoot, "last-run.json"), {
          version: 1,
          runId: report.runId,
          report: local(statusFile),
          finishedAt: report.finishedAt,
          phase: report.phase,
          exitCode: report.exitCode,
        });
        if (quarantineOwned && applyComplete && report.exitCode === 0) {
          // A crash or report failure before this point must still block another apply.
          requireValue(
            readJson(quarantineFile, "apply-quarantine-release-failed")
              .token === token,
            "apply-quarantine-release-failed",
          );
          fs.unlinkSync(quarantineFile);
        }
      } catch (error) {
        report.exitCode = 1;
        report.phase =
          error instanceof RefreshFailure
            ? error.code
            : "status-report-write-failed";
      }
    }
    if (lockOwned) {
      try {
        if (readJson(lockFile, "lock-invalid").token === token)
          fs.unlinkSync(lockFile);
      } catch {
        if (report) {
          report.exitCode = 1;
          report.phase = "lock-release-failed";
        }
      }
    }
  }
  return {
    exitCode: report.exitCode,
    code: report.phase,
    report: local(statusFile),
  };
}

module.exports = { buildManifest, run };
if (require.main === module) {
  const result = run();
  if (result.help) console.log(result.help);
  else console.log(JSON.stringify(result));
  // Read-only follow-up for stores without a DiningCode source. It has its own
  // report and never changes the outcome of the refresh above.
  if (result.report) {
    spawnSync(
      process.execPath,
      [path.join(__dirname, "check-official-prices.cjs")],
      { stdio: "ignore", timeout: 25 * 60 * 1000, windowsHide: true },
    );
  }
  process.exitCode = result.exitCode;
}
