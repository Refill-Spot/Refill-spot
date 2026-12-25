"use strict";

// Read-only licensing review. The service key never leaves page.evaluate().
const { readFileSync, writeFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const INPUT = "logs/independent-verification-104.json";
const OUTPUT = "logs/held-registry-status-review.json";
const ENDPOINT = "https://apis.data.go.kr/1741000/general_restaurants/info";
const DISTRICTS = new Set(
  "강남구 강동구 강북구 강서구 관악구 광진구 구로구 금천구 노원구 도봉구 동대문구 동작구 마포구 서대문구 서초구 성동구 성북구 송파구 양천구 영등포구 용산구 은평구 종로구 중구 중랑구".split(
    " ",
  ),
);

function queryFor(address) {
  const tokens = String(address || "")
    .normalize("NFKC")
    .split(/\s+/)
    .filter(Boolean);
  const districts = [...new Set(tokens.filter((x) => DISTRICTS.has(x)))];
  const roads = [
    ...new Set(tokens.filter((x) => /^[가-힣0-9·.]+(?:로|길)$/.test(x))),
  ];
  const reasons = [];
  if (districts.length !== 1)
    reasons.push(
      districts.length
        ? `multiple_standalone_districts:${districts.join(",")}`
        : "no_standalone_Seoul_district_token",
    );
  if (roads.length !== 1)
    reasons.push(
      roads.length
        ? `multiple_road_tokens:${roads.join(",")}`
        : "no_road_token",
    );
  return reasons.length
    ? { supported: false, reason: reasons.join(";"), districts, roads }
    : {
        supported: true,
        district: districts[0],
        road: roads[0],
        parameter: "cond[ROAD_NM_ADDR::LIKE]",
        value: `${districts[0]} ${roads[0]}`,
        addressBasis: "old.address",
        buildingNumberRequired: false,
      };
}

async function browserBatch(input) {
  let task;
  let owned;
  const evidence = [];
  try {
    task = await createTaskSpace(
      "refill-spot-held-registry-" +
        Date.now() +
        "-" +
        Math.random().toString(36).slice(2, 8),
    );
    owned = task.page("p1");
    await owned.goto("https://www.data.go.kr/iim/api/selectAcountList.do");
    const url = new URL(await owned.url());
    const title = await owned.title();
    await owned.snapshot();
    const accountEvidence = {
      stage: "account_list",
      url: url.origin + url.pathname,
      title,
    };
    evidence.push(accountEvidence);
    if (url.hostname !== "www.data.go.kr" || /login/i.test(url.pathname))
      return { stop: "login_or_access_block", evidence, records: [] };
    accountEvidence.approvedServiceLinkCount = await owned.evaluate(
      () =>
        [...document.querySelectorAll("a")].filter((a) =>
          a.textContent.includes("행정안전부_식품_일반음식점 조회서비스"),
        ).length,
    );
    if (accountEvidence.approvedServiceLinkCount !== 1)
      return { stop: "approved_service_unavailable", evidence, records: [] };
    const clicked = await owned.evaluate(() => {
      const links = [...document.querySelectorAll("a")].filter((a) =>
        a.textContent.includes("행정안전부_식품_일반음식점 조회서비스"),
      );
      if (links.length !== 1) return false;
      links[0].click();
      return true;
    });
    if (!clicked)
      return { stop: "approved_service_not_unique", evidence, records: [] };
    await new Promise((resolve) => setTimeout(resolve, 1500));
    let ready = false;
    for (let i = 0; i < 20; i++) {
      ready = await owned.evaluate(() =>
        Boolean(document.querySelector("#ServiceKey")?.value),
      );
      if (ready) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const detail = new URL(await owned.url());
    evidence.push({
      stage: "approved_service",
      url: detail.origin + detail.pathname,
      title: await owned.title(),
      credentialPresent: ready,
    });
    if (detail.hostname !== "www.data.go.kr" || !ready)
      return { stop: "credential_or_login_unavailable", evidence, records: [] };
    const result = await owned.evaluate(async (entries) => {
      const endpoint =
        "https://apis.data.go.kr/1741000/general_restaurants/info";
      const raw = document.querySelector("#ServiceKey").value;
      const key = raw.includes("%") ? decodeURIComponent(raw) : raw;
      const norm = (x) =>
        String(x || "")
          .normalize("NFKC")
          .replace(/[^가-힣a-zA-Z0-9]/g, "")
          .toLowerCase();
      const phone = (x) => String(x || "").replace(/\D/g, "");
      const fields = [
        "MNG_NO",
        "BPLC_NM",
        "ROAD_NM_ADDR",
        "SITE_WHL_ADDR",
        "TELNO",
        "SALS_STTS_NM",
        "DTL_SALS_STTS_NM",
        "CLOSBIZ_YMD",
        "DAT_UPDT_PNT",
        "APV_PERM_YMD",
        "APV_CANCEL_YMD",
        "PRMSN_YMD",
        "PRMSN_RTRCN_YMD",
        "LCNS_YMD",
        "LCPMT_YMD",
        "LCPMT_RTRCN_YMD",
        "REOPN_YMD",
        "BSN_SUSP_STDT",
        "BSN_SUSP_ENDDT",
      ];
      const records = [];
      for (const entry of entries) {
        const rows = [];
        const pages = [];
        let total = null;
        let failure = null;
        let stop = null;
        for (let pageNo = 1; pageNo <= 5; pageNo++) {
          const u = new URL(endpoint);
          for (const [k, v] of Object.entries({
            serviceKey: key,
            pageNo: String(pageNo),
            numOfRows: "100",
            returnType: "JSON",
            "cond[ROAD_NM_ADDR::LIKE]": entry.query.value,
          }))
            u.searchParams.set(k, v);
          let response;
          let body;
          let transportAttempts = 0;
          for (let attempt = 0; attempt < 2; attempt++) {
            transportAttempts++;
            try {
              response = await fetch(u, { signal: AbortSignal.timeout(10000) });
              if (response.status === 401 || response.status === 403) {
                stop = "api_auth_or_access_block";
                break;
              }
              if (response.status >= 500) {
                if (attempt === 0) continue;
                failure = "http_server_error";
                break;
              }
              if (!response.ok) {
                failure = "http_error";
                break;
              }
              try {
                body = await response.json();
              } catch {
                failure = "non_json_response";
              }
              break;
            } catch {
              if (attempt === 1) failure = "fetch_transport_failure";
            }
          }
          const resultCode = body?.response?.header?.resultCode;
          const code = resultCode == null ? null : String(resultCode);
          if (!failure && !stop && code !== "0" && code !== "00") {
            if (["20", "21", "22", "30", "31", "32", "33", "99"].includes(code))
              stop = "api_auth_or_access_block";
            else
              failure =
                code === null ? "missing_result_code" : "api_result_error";
          }
          const data = body?.response?.body;
          let items = data?.items?.item || [];
          if (!Array.isArray(items)) items = [items];
          const count =
            data?.totalCount == null ? null : Number(data.totalCount);
          pages.push({
            pageNo,
            httpStatus: response?.status ?? null,
            resultCode: code,
            returned: items.length,
            reportedTotal: count,
            transportAttempts,
          });
          if (failure || stop) break;
          if (!Number.isInteger(count) || count < 0) {
            failure = "invalid_total_count";
            break;
          }
          if (total !== null && total !== count) {
            failure = "total_changed_during_paging";
            break;
          }
          total = count;
          rows.push(...items);
          if (rows.length >= total) break;
          if (items.length !== 100) {
            failure = "short_page_before_reported_total";
            break;
          }
        }
        const names = [entry.old?.name, entry.source?.name]
          .map(norm)
          .filter(Boolean);
        const phones = [entry.old?.phone, entry.source?.phone]
          .map(phone)
          .filter(Boolean);
        const publicRow = (row) => {
          const out = {};
          for (const field of fields)
            if (Object.prototype.hasOwnProperty.call(row, field))
              out[field] = row[field];
          // Preserve additional public licensing-date fields if the endpoint names differ.
          for (const field of Object.keys(row))
            if (
              /^[A-Z_]+$/.test(field) &&
              /(?:PRMSN|LICENSE|LCNS|LCPMT|APV)/.test(field) &&
              /(?:YMD|DT|DATE)$/.test(field)
            )
              out[field] = row[field];
          return out;
        };
        const exact = rows.filter(
          (row) =>
            (norm(row.BPLC_NM) && names.includes(norm(row.BPLC_NM))) ||
            (phone(row.TELNO) && phones.includes(phone(row.TELNO))),
        );
        const matchingCandidates = [
          ...new Map(
            exact.map((row) => [
              row.MNG_NO || JSON.stringify(publicRow(row)),
              {
                ...publicRow(row),
                matchReasons: [
                  norm(row.BPLC_NM) &&
                  norm(row.BPLC_NM) === norm(entry.old?.name)
                    ? "exact_normalized_old_name"
                    : null,
                  norm(row.BPLC_NM) &&
                  norm(row.BPLC_NM) === norm(entry.source?.name)
                    ? "exact_normalized_source_name"
                    : null,
                  phone(row.TELNO) &&
                  phone(row.TELNO) === phone(entry.old?.phone)
                    ? "exact_old_phone"
                    : null,
                  phone(row.TELNO) &&
                  phone(row.TELNO) === phone(entry.source?.phone)
                    ? "exact_source_phone"
                    : null,
                ].filter(Boolean),
              },
            ]),
          ).values(),
        ];
        const neighborhoods = [entry.old?.address, entry.source?.address]
          .flatMap((address) => String(address || "").split(/\s+/))
          .filter((part) => /^[가-힣0-9]+(?:동|[0-9]가)$/.test(part));
        const prefixes = [
          ...new Set(
            [entry.source?.name, entry.old?.name]
              .filter(Boolean)
              .map((name) => {
                let value = norm(name);
                for (const neighborhood of neighborhoods)
                  if (value.endsWith(norm(neighborhood)))
                    value = value.slice(0, -norm(neighborhood).length);
                return value;
              })
              .filter((value) => value.length >= 3),
          ),
        ];
        const reviewLeads = matchingCandidates.length
          ? []
          : [
              ...new Map(
                rows
                  .filter((row) =>
                    prefixes.some(
                      (prefix) =>
                        norm(row.BPLC_NM).startsWith(prefix) ||
                        (norm(row.BPLC_NM).length >= 3 &&
                          prefix.startsWith(norm(row.BPLC_NM))),
                    ),
                  )
                  .map((row) => [
                    row.MNG_NO || JSON.stringify(publicRow(row)),
                    {
                      ...publicRow(row),
                      reviewOnly: true,
                      reason: "same_brand_prefix_not_identity_proof",
                    },
                  ]),
              ).values(),
            ];
        const paginationComplete =
          !failure && !stop && total !== null && rows.length === total;
        records.push({
          id: entry.id,
          status: stop
            ? "failed"
            : failure
              ? "failed"
              : !paginationComplete
                ? "truncated"
                : matchingCandidates.length > 1
                  ? "ambiguous"
                  : matchingCandidates.length === 1
                    ? "exact_match"
                    : "unmatched",
          error: stop || failure,
          total,
          fetchedCount: rows.length,
          pages,
          paginationComplete,
          checkpointComplete: !failure && !stop,
          matchingCandidates,
          reviewLeads,
          observedAt: new Date().toISOString(),
        });
        if (stop) return { stop, records };
      }
      return { stop: null, records };
    }, input);
    return { ...result, evidence };
  } catch {
    return {
      stop: null,
      transportFailure: true,
      error: "browser_transport_or_navigation_failure",
      evidence,
      records: [],
    };
  } finally {
    if (task) {
      try {
        await task.finish({ keep: [] });
      } catch {}
    }
  }
}

function runBatch(records) {
  // No "await (...)": it also parses as a plain call, so ego-browser would run
  // it as a sync script and fail. The CLI waits for the pending promise.
  const code = `(${browserBatch.toString()})(${JSON.stringify(records)}).then((result) => console.log("HELD_REGISTRY_BATCH:"+JSON.stringify(result)));`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const child = spawnSync("ego-browser", ["nodejs"], {
      input: code,
      encoding: "utf8",
      timeout: 115000,
      maxBuffer: 8000000,
    });
    // ego-browser prints console.log to stderr, so read both streams.
    // Never print them or error messages: they may contain URLs.
    const stdout = child.stdout || "";
    const stderr = child.stderr || "";
    const line = `${stdout}\n${stderr}`
      .split(/\r?\n/)
      .find((line) => line.startsWith("HELD_REGISTRY_BATCH:"));
    if (!line && (child.error || child.status !== 0)) {
      const errorCode = child.error?.code || "";
      const transport =
        errorCode === "ETIMEDOUT" ||
        /CDP command timeout|Execution context was destroyed|Cannot find context|EGO_DEADLINE/.test(
          stderr + stdout,
        );
      if (transport && attempt === 0) continue;
      return {
        stop: null,
        transportFailure: true,
        error: transport
          ? "browser_transport_timeout"
          : "browser_process_failure",
        processDiagnostic: {
          code: /^[A-Z_]+$/.test(errorCode) ? errorCode : null,
          status: Number.isInteger(child.status) ? child.status : null,
          stdoutBytes: Buffer.byteLength(stdout),
          stderrBytes: Buffer.byteLength(stderr),
        },
        records: [],
        evidence: [],
      };
    }
    if (!line)
      return {
        stop: "browser_missing_sanitized_result",
        records: [],
        evidence: [],
      };
    let result;
    try {
      result = JSON.parse(line.slice("HELD_REGISTRY_BATCH:".length));
    } catch {
      return {
        stop: "browser_invalid_sanitized_result",
        records: [],
        evidence: [],
      };
    }
    if (result.transportFailure && attempt === 0) continue;
    result.browserTransportAttempts = attempt + 1;
    return result;
  }
}

function summary(records) {
  const result = {
    total: records.length,
    exactMatchClosed: 0,
    exactMatchLive: 0,
    exactMatchOther: 0,
    ambiguous: 0,
    unmatched: 0,
    unsupported: 0,
    truncated: 0,
    failed: 0,
    pending: 0,
    paginationComplete: 0,
  };
  for (const record of records) {
    if (record.paginationComplete) result.paginationComplete++;
    if (record.status === "exact_match") {
      const candidate = record.matchingCandidates[0];
      const state = `${candidate.SALS_STTS_NM || ""} ${candidate.DTL_SALS_STTS_NM || ""}`;
      if (/폐업/.test(state)) result.exactMatchClosed++;
      else if (/영업\/정상/.test(candidate.SALS_STTS_NM || ""))
        result.exactMatchLive++;
      else result.exactMatchOther++;
    } else if (record.status === "query_unsupported") result.unsupported++;
    else if (record.status in result) result[record.status]++;
  }
  return result;
}

function main({ inputPath = INPUT, outputPath = OUTPUT } = {}) {
  const inputText = readFileSync(inputPath, "utf8");
  const input = JSON.parse(inputText);
  if (
    !Array.isArray(input.records) ||
    input.records.length !== 104 ||
    new Set(input.records.map((r) => r.id)).size !== 104
  )
    throw Error("invalid_104_record_input");
  const inputSha256 = createHash("sha256").update(inputText).digest("hex");
  let previous;
  try {
    previous = JSON.parse(readFileSync(outputPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw Error("invalid_checkpoint");
  }
  if (previous && previous.inputSha256 !== inputSha256)
    throw Error("checkpoint_input_mismatch");
  const saved = new Map((previous?.records || []).map((r) => [r.id, r]));
  const records = input.records.map((row) => {
    if (saved.get(row.id)?.checkpointComplete) return saved.get(row.id);
    const query = queryFor(row.old?.address);
    return {
      id: row.id,
      old: row.old,
      source: row.source,
      query,
      status: query.supported ? "pending" : "query_unsupported",
      unsupportedReason: query.reason || null,
      total: null,
      pages: [],
      paginationComplete: false,
      checkpointComplete: !query.supported,
      matchingCandidates: [],
      reviewLeads: [],
    };
  });
  const report = {
    schemaVersion: 2,
    input: inputPath,
    inputSha256,
    citation: ENDPOINT,
    startedAt: previous?.startedAt || new Date().toISOString(),
    limitations: [
      "Licensing registry status is not proof of operation today.",
      "Exact normalized name or nonempty phone is candidate evidence, not a final store-identity decision.",
      "No-result and unmatched results never imply closure.",
      "Queries use the historical address; moved stores and conflicting districts may be missed.",
      "Prefix leads are review-only and never used for licensing-state conclusions.",
      "At most five 100-row pages are fetched; totals above 500 are explicitly incomplete.",
    ],
    records,
    batches: previous?.batches || [],
    preflight: {
      browserTransport: { status: "unknown", source: "unobserved" },
      approvedAccountList: { status: "unknown", source: "unobserved" },
    },
  };
  function save() {
    report.updatedAt = new Date().toISOString();
    report.summary = summary(records);
    report.collectorProcessFailureCount = report.batches.filter(
      (batch) => batch.error,
    ).length;
    writeFileSync(outputPath, JSON.stringify(report, null, 2) + "\n");
  }
  save();
  // Offline checkpoint mode records an operator report, not a measured outage.
  // A normal rerun resumes these rows by id without changing completed records.
  if (process.argv.includes("--transport-blocked")) {
    report.stoppedReason = "operator_reported_browser_transport_blocked";
    report.transportBlocker = {
      source: "operator_reported",
      reportedVia: "--transport-blocked",
      reportedAt: new Date().toISOString(),
      category: "unknown",
      diagnostic: null,
      apiQueryObserved: false,
      userActionRequired:
        "Verify browser transport before resuming the collector.",
    };
    for (const row of records.filter((row) => !row.checkpointComplete)) {
      Object.assign(row, {
        status: "pending",
        blockedReason: report.stoppedReason,
        queryAttempted: false,
        blockedByGlobalStop: true,
      });
    }
    save();
    console.log(
      JSON.stringify({
        output: outputPath,
        summary: report.summary,
        stoppedReason: report.stoppedReason,
      }),
    );
    return;
  }
  const pending = records.filter((row) => !row.checkpointComplete);
  for (let start = 0; start < pending.length; start += 1) {
    const batch = pending.slice(start, start + 1);
    const result = runBatch(batch);
    const observedAt = new Date().toISOString();
    const evidence = result.evidence || [];
    const accountList = evidence.find((item) => item.stage === "account_list");
    if (
      accountList ||
      evidence.some((item) => item.stage === "approved_service")
    ) {
      report.preflight.browserTransport = {
        status: "succeeded",
        source: "observed",
        observedAt,
      };
    } else if (
      result.error === "browser_transport_timeout" ||
      result.error === "aside_transport_timeout"
    ) {
      report.preflight.browserTransport = {
        status: "failed",
        source: "observed",
        observedAt,
        diagnostic: result.error,
      };
    }
    if (accountList) {
      const expectedPage =
        accountList.url ===
        "https://www.data.go.kr/iim/api/selectAcountList.do";
      if (
        !expectedPage ||
        Number.isInteger(accountList.approvedServiceLinkCount)
      ) {
        report.preflight.approvedAccountList = {
          status:
            expectedPage && accountList.approvedServiceLinkCount === 1
              ? "succeeded"
              : "failed",
          source: "observed",
          observedAt,
        };
      }
    }
    report.batches.push({
      ids: batch.map((row) => row.id),
      observedAt,
      error: result.error || null,
      stop: result.stop || null,
      processDiagnostic: result.processDiagnostic || null,
      browserTransportAttempts: result.browserTransportAttempts || null,
      evidence,
    });
    for (const item of result.records) {
      const target = records.find((row) => row.id === item.id);
      if (!target || !batch.some((row) => row.id === item.id))
        throw Error("unexpected_batch_record");
      Object.assign(target, item);
      save();
    }
    if (result.transportFailure || result.stop) {
      const reason = result.stop || result.error;
      report.stoppedReason = reason;
      for (const row of records.filter(
        (row) => !row.checkpointComplete && row.status === "pending",
      )) {
        Object.assign(row, {
          status: "pending",
          blockedReason: reason,
          queryAttempted: false,
          blockedByGlobalStop: true,
        });
        save();
      }
      save();
      console.log(
        JSON.stringify({
          output: outputPath,
          summary: report.summary,
          stoppedReason: reason,
        }),
      );
      process.exitCode = 1;
      return;
    }
    save();
    console.log(
      JSON.stringify({
        checkpointed: records.filter((row) => row.checkpointComplete).length,
        summary: report.summary,
      }),
    );
  }
  report.finishedAt = new Date().toISOString();
  delete report.stoppedReason;
  save();
  console.log(JSON.stringify({ output: outputPath, summary: report.summary }));
}

if (require.main === module) {
  try {
    main();
  } catch {
    console.error(
      "Held registry review stopped; sanitized checkpoint preserved; no database writes.",
    );
    process.exitCode = 1;
  }
}
module.exports = { queryFor, summary, main };
