import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const nodeRequire = createRequire(import.meta.url);
const collectorPath = fileURLToPath(
  new URL("../scripts/review-held-registry.cjs", import.meta.url),
);
const unknownPreflight = {
  browserTransport: { status: "unknown", source: "unobserved" },
  approvedAccountList: { status: "unknown", source: "unobserved" },
};

type Main = (options: { inputPath: string; outputPath: string }) => void;
type Execute = (
  command: string,
  args: string[],
  options: unknown,
) => {
  error?: Error;
  status: number | null;
  stdout: string | null;
  stderr: string | null;
};

// Execute the actual collector with isolated argv/exitCode and a mandatory child-process mock.
function loadCollector(argv: string[] = [], execute?: Execute) {
  const module = { exports: {} as { main: Main } };
  const processState = { argv: ["node", collectorPath, ...argv], exitCode: 0 };
  const output: string[] = [];
  let subprocessCalls = 0;
  runInNewContext(readFileSync(collectorPath, "utf8"), {
    module,
    process: processState,
    Buffer,
    URL,
    console: {
      log: (text: string) => output.push(text),
      error: (text: string) => output.push(text),
    },
    require: (id: string) => {
      if (id === "node:child_process") {
        return {
          spawnSync: (command: string, args: string[], options: unknown) => {
            subprocessCalls++;
            assert.ok(
              execute,
              "Tests must never invoke ego-browser, a browser, or the registry",
            );
            return execute(command, args, options);
          },
        };
      }
      assert.ok(
        ["node:fs", "node:crypto"].includes(id),
        `Unexpected dependency: ${id}`,
      );
      return nodeRequire(id);
    },
  });
  assert.equal(
    subprocessCalls,
    0,
    "Importing the collector must not start browser work",
  );
  return {
    main: module.exports.main,
    process: processState,
    output,
    subprocessCalls: () => subprocessCalls,
  };
}

function fixture(t: TestContext, supportedIds: number[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "held-registry-evidence-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inputPath = join(dir, "input.json");
  const outputPath = join(dir, "report.json");
  const records = Array.from({ length: 104 }, (_, index) => ({
    id: index + 1,
    old: {
      name: `검증 가게 ${index + 1}`,
      address: supportedIds.includes(index + 1)
        ? "서울특별시 중구 세종대로 100"
        : "구역 미확인",
      phone: null,
    },
    source: { name: `검증 가게 ${index + 1}`, phone: null },
  }));
  const inputText = JSON.stringify({ records });
  writeFileSync(inputPath, inputText);
  return {
    inputPath,
    outputPath,
    inputText,
    records,
    report: () => JSON.parse(readFileSync(outputPath, "utf8")),
  };
}

function assertNoInventedHistory(report: any) {
  const text = JSON.stringify(report);
  for (const fabricated of [
    "transport_timeout_90s",
    "subsequentTransportProbe",
    "parent_bounded_transport_recheck",
    "authentication-challenge timed out",
    "local_browser_transport_not_portal_authentication",
  ]) {
    assert.ok(
      !text.includes(fabricated),
      `Receipt must not invent ${fabricated}`,
    );
  }
}

function successfulResult(id = 1) {
  return {
    stop: null,
    evidence: [
      {
        stage: "account_list",
        url: "https://www.data.go.kr/iim/api/selectAcountList.do",
        title: "활용 신청 목록",
        approvedServiceLinkCount: 1,
      },
      {
        stage: "approved_service",
        url: "https://www.data.go.kr/iim/api/selectAcountDetail.do",
        title: "활용 신청 상세",
        credentialPresent: true,
      },
    ],
    records: [
      {
        id,
        status: "unmatched",
        total: 0,
        fetchedCount: 0,
        pages: [
          {
            pageNo: 1,
            httpStatus: 200,
            resultCode: "0",
            returned: 0,
            reportedTotal: 0,
            transportAttempts: 1,
          },
        ],
        paginationComplete: true,
        checkpointComplete: true,
        matchingCandidates: [],
        reviewLeads: [],
        observedAt: "2026-11-01T00:00:00.000Z",
      },
    ],
  };
}

function returnResult(result: unknown): Execute {
  return (command, args, options) => {
    assert.equal(command, "ego-browser");
    assert.equal(args.length, 1);
    assert.equal(args[0], "nodejs");
    const input = (options as { input?: string } | undefined)?.input ?? "";
    assert.ok(input.includes("HELD_REGISTRY_BATCH:"));
    // The installed ego-browser prints console.log output to stderr.
    return {
      status: 0,
      stdout: "",
      stderr: `HELD_REGISTRY_BATCH:${JSON.stringify(result)}\n\n`,
    };
  };
}

test("generated browser code runs as a plain script and always reports one batch", async (t) => {
  const f = fixture(t, [1]);
  let code = "";
  const execute = returnResult(successfulResult());
  loadCollector([], (command, args, options) => {
    code = (options as { input: string }).input;
    return execute(command, args, options);
  }).main(f);
  const logs: string[] = [];
  // ego-browser evaluates parseable input as a sync script, without await.
  await runInNewContext(code, {
    console: { log: (text: string) => logs.push(text) },
    createTaskSpace: async () => {
      throw new Error("fixture-only browser failure");
    },
  });
  assert.equal(logs.length, 1);
  const result = JSON.parse(logs[0].slice("HELD_REGISTRY_BATCH:".length));
  assert.equal(result.error, "browser_transport_or_navigation_failure");
});

test("no-browser review leaves transport and approved account probes unobserved", (t) => {
  const f = fixture(t);
  const collector = loadCollector();
  collector.main(f);
  const report = f.report();
  assert.equal(collector.subprocessCalls(), 0);
  assert.equal(collector.process.exitCode, 0);
  assert.equal(report.schemaVersion, 2);
  assert.deepEqual(report.preflight, unknownPreflight);
  assert.deepEqual(report.batches, []);
  assert.equal(report.summary.unsupported, 104);
  assert.equal(report.collectorProcessFailureCount, 0);
  assert.ok(report.finishedAt);
  assert.equal(report.transportBlocker, undefined);
  assert.equal(readFileSync(f.inputPath, "utf8"), f.inputText);
  assertNoInventedHistory(report);
});

test("offline --transport-blocked is operator-reported without measured diagnostics or browser evidence", (t) => {
  const f = fixture(t, [1, 2]);
  const collector = loadCollector(["--transport-blocked"]);
  collector.main(f);
  const report = f.report();
  assert.equal(collector.subprocessCalls(), 0);
  assert.deepEqual(report.preflight, unknownPreflight);
  assert.deepEqual(report.batches, []);
  assert.equal(
    report.stoppedReason,
    "operator_reported_browser_transport_blocked",
  );
  assert.equal(report.transportBlocker.source, "operator_reported");
  assert.equal(report.transportBlocker.reportedVia, "--transport-blocked");
  assert.ok(report.transportBlocker.reportedAt);
  assert.equal(report.transportBlocker.category, "unknown");
  assert.equal(report.transportBlocker.diagnostic, null);
  assert.equal(report.transportBlocker.apiQueryObserved, false);
  assert.equal(report.collectorProcessFailureCount, 0);
  assert.equal(report.summary.pending, 2);
  for (const row of report.records.slice(0, 2)) {
    assert.equal(row.checkpointComplete, false);
    assert.equal(row.queryAttempted, false);
    assert.equal(row.blockedReason, report.stoppedReason);
    assert.equal(row.blockedByGlobalStop, true);
    assert.deepEqual(row.pages, []);
    assert.deepEqual(row.matchingCandidates, []);
    assert.equal(row.observedAt, undefined);
  }
  assert.equal(report.records[2].status, "query_unsupported");
  assert.equal(report.records[2].checkpointComplete, true);
  assert.equal(readFileSync(f.inputPath, "utf8"), f.inputText);
  assertNoInventedHistory(report);
});

test("offline operator report is saved even when every record was already complete", (t) => {
  const f = fixture(t);
  const first = loadCollector();
  first.main(f);
  const before = f.report();
  const blocked = loadCollector(["--transport-blocked"]);
  blocked.main(f);
  const report = f.report();
  assert.equal(blocked.subprocessCalls(), 0);
  assert.deepEqual(report.records, before.records);
  assert.deepEqual(report.preflight, unknownPreflight);
  assert.equal(report.transportBlocker.source, "operator_reported");
  assert.equal(
    report.stoppedReason,
    "operator_reported_browser_transport_blocked",
  );
});

test("a normal mocked rerun resumes operator-blocked rows and records only returned observations", (t) => {
  const f = fixture(t, [1]);
  loadCollector(["--transport-blocked"]).main(f);
  const result = successfulResult();
  const collector = loadCollector([], returnResult(result));
  collector.main(f);
  const report = f.report();
  assert.equal(collector.subprocessCalls(), 1);
  assert.equal(collector.process.exitCode, 0);
  assert.equal(report.preflight.browserTransport.status, "succeeded");
  assert.equal(report.preflight.browserTransport.source, "observed");
  assert.equal(report.preflight.approvedAccountList.status, "succeeded");
  assert.equal(report.preflight.approvedAccountList.source, "observed");
  assert.deepEqual(report.batches[0].evidence, result.evidence);
  assert.deepEqual(report.records[0].pages, result.records[0].pages);
  assert.equal(report.records[0].checkpointComplete, true);
  assert.equal(report.records[0].blockedReason, undefined);
  assert.equal(report.transportBlocker, undefined);
  assert.equal(report.stoppedReason, undefined);
  assert.equal(report.summary.unmatched, 1);
  assertNoInventedHistory(report);
});

test("no-browser checkpoint resumption preserves real historical diagnostics without claiming current probes", (t) => {
  const f = fixture(t, [1]);
  loadCollector([], returnResult(successfulResult())).main(f);
  const previous = f.report();
  previous.preflight = {
    initialBrowserProbe: "transport_timeout_90s",
    subsequentTransportProbe: "succeeded",
    approvedAccountListProbe: "succeeded",
  };
  previous.batches.unshift({
    ids: [1],
    observedAt: "2026-10-31T00:00:00.000Z",
    error: "aside_process_failure",
    stop: null,
    processDiagnostic: {
      code: "ENOENT",
      status: null,
      stdoutBytes: 0,
      stderrBytes: 0,
    },
    evidence: [],
  });
  writeFileSync(f.outputPath, JSON.stringify(previous));
  const collector = loadCollector();
  collector.main(f);
  const report = f.report();
  assert.equal(collector.subprocessCalls(), 0);
  assert.deepEqual(report.preflight, unknownPreflight);
  assert.deepEqual(report.batches, previous.batches);
  assert.deepEqual(report.records, previous.records);
  assert.equal(report.collectorProcessFailureCount, 1);
  assert.equal(report.startedAt, previous.startedAt);
  assertNoInventedHistory(report);
});

test("actual mocked process timeout keeps sanitized diagnostics and never fabricates account access", (t) => {
  const f = fixture(t, [1]);
  const stderr = "fixture-only transport output";
  const collector = loadCollector([], () => ({
    error: Object.assign(new Error("fixture-only process failure"), {
      code: "ETIMEDOUT",
    }),
    status: null,
    stdout: "",
    stderr,
  }));
  collector.main(f);
  const report = f.report();
  assert.equal(collector.subprocessCalls(), 2);
  assert.equal(collector.process.exitCode, 1);
  assert.equal(report.preflight.browserTransport.status, "failed");
  assert.equal(report.preflight.browserTransport.source, "observed");
  assert.equal(
    report.preflight.browserTransport.diagnostic,
    "browser_transport_timeout",
  );
  assert.deepEqual(
    report.preflight.approvedAccountList,
    unknownPreflight.approvedAccountList,
  );
  assert.equal(report.stoppedReason, "browser_transport_timeout");
  assert.equal(report.batches[0].error, "browser_transport_timeout");
  assert.deepEqual(report.batches[0].processDiagnostic, {
    code: "ETIMEDOUT",
    status: null,
    stdoutBytes: 0,
    stderrBytes: Buffer.byteLength(stderr),
  });
  assert.deepEqual(report.batches[0].evidence, []);
  assert.equal(report.collectorProcessFailureCount, 1);
  assert.ok(!JSON.stringify(report).includes(stderr));
  assertNoInventedHistory(report);
});

test("returned login-page evidence observes browser transport, not approved account success", (t) => {
  const f = fixture(t, [1]);
  const result = {
    stop: "login_or_access_block",
    evidence: [
      {
        stage: "account_list",
        url: "https://www.data.go.kr/login/login.do",
        title: "로그인",
      },
    ],
    records: [],
  };
  const collector = loadCollector([], returnResult(result));
  collector.main(f);
  const report = f.report();
  assert.equal(collector.subprocessCalls(), 1);
  assert.equal(collector.process.exitCode, 1);
  assert.equal(report.preflight.browserTransport.status, "succeeded");
  assert.equal(report.preflight.browserTransport.source, "observed");
  assert.equal(report.preflight.approvedAccountList.status, "failed");
  assert.equal(report.preflight.approvedAccountList.source, "observed");
  assert.deepEqual(report.batches[0].evidence, result.evidence);
  assert.equal(report.stoppedReason, "login_or_access_block");
  assertNoInventedHistory(report);
});

test("an account-list URL alone does not fabricate approved account access", (t) => {
  const f = fixture(t, [1]);
  const result = {
    stop: null,
    transportFailure: true,
    error: "browser_transport_or_navigation_failure",
    evidence: [
      {
        stage: "account_list",
        url: "https://www.data.go.kr/iim/api/selectAcountList.do",
        title: "확인되지 않은 페이지",
      },
    ],
    records: [],
  };
  const collector = loadCollector([], returnResult(result));
  collector.main(f);
  const report = f.report();
  assert.equal(collector.subprocessCalls(), 2);
  assert.equal(report.preflight.browserTransport.source, "observed");
  assert.deepEqual(
    report.preflight.approvedAccountList,
    unknownPreflight.approvedAccountList,
  );
  assert.equal(report.batches[0].error, result.error);
  assert.deepEqual(report.batches[0].evidence, result.evidence);
  assertNoInventedHistory(report);
});

test("a no-evidence process failure leaves probe conclusions unknown", (t) => {
  const f = fixture(t, [1]);
  const collector = loadCollector([], () => ({
    error: Object.assign(new Error("fixture-only launch failure"), {
      code: "ENOENT",
    }),
    status: null,
    stdout: null,
    stderr: null,
  }));
  collector.main(f);
  const report = f.report();
  assert.equal(collector.subprocessCalls(), 1);
  assert.deepEqual(report.preflight, unknownPreflight);
  assert.equal(report.batches[0].error, "browser_process_failure");
  assert.equal(report.batches[0].processDiagnostic.code, "ENOENT");
  assert.deepEqual(report.batches[0].evidence, []);
  assertNoInventedHistory(report);
});

test("checkpoint input binding is unchanged and cannot be bypassed by the offline flag", (t) => {
  const f = fixture(t, [1]);
  writeFileSync(
    f.outputPath,
    JSON.stringify({
      inputSha256: createHash("sha256").update("different input").digest("hex"),
      records: [],
    }),
  );
  const before = readFileSync(f.outputPath, "utf8");
  const collector = loadCollector(["--transport-blocked"]);
  assert.throws(() => collector.main(f), /checkpoint_input_mismatch/);
  assert.equal(collector.subprocessCalls(), 0);
  assert.equal(readFileSync(f.outputPath, "utf8"), before);
});
