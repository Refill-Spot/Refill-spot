import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import {
  verifyStoreRefreshResult,
  type StoreRefreshRow,
  type StoreRefreshUpdates,
} from "../lib/store-refresh";
const normalize = (s: string) => s.normalize("NFKC").replace(/\s/g, "");
export function verifyOfficialBranchResult(
  before: StoreRefreshRow,
  update: Pick<StoreRefreshUpdates, "address" | "phone_number">,
  after: StoreRefreshRow,
  fresh: StoreRefreshRow,
  updatedAt: string,
) {
  assert.deepEqual(fresh, after, "Read-back differs from update response");
  for (const [k, v] of Object.entries(update)) assert.deepEqual(after[k], v, k);
  const verification = verifyStoreRefreshResult(
    before,
    update,
    after,
    updatedAt,
  );
  assert.equal(
    verification.valid,
    true,
    "Post-write verification failed: " + verification.mismatches.join(", "),
  );
  // Preserve strict equality for every column outside the documented invalidations.
  for (const k of Object.keys(before).filter(
    (k) =>
      !(k in update) &&
      k !== "updated_at" &&
      !verification.invalidatedPlaceIds.includes(k),
  ))
    assert.deepEqual(after[k], before[k], k);
}
async function main() {
  assert.ok(process.argv.slice(2).every((x) => x === "--apply"));
  const apply = process.argv.includes("--apply");
  const evidence = JSON.parse(
    await readFile("logs/official-branch-corrections.json", "utf8"),
  ).records;
  process.loadEnvFile(".env");
  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false }, db: { retry: false } },
  );
  const rows: any[] = [];
  for (let offset = 0; ; offset += 200) {
    const { data, error } = await db
      .from("stores")
      .select("*")
      .order("id")
      .range(offset, offset + 199);
    assert.equal(error, null);
    rows.push(...data!);
    if (data!.length < 200) break;
  }
  const plan = evidence.map((e: any) => {
    const old = rows.find((x) => x.id === e.id);
    assert.ok(old);
    assert.equal(old.name, e.expectedName);
    assert.equal(
      rows.filter((x) => normalize(x.name) === normalize(old.name)).length,
      1,
    );
    assert.ok(old.address.includes(e.district) && old.address.includes(e.road));
    assert.ok(e.address.startsWith("서울특별시 " + e.district + " "));
    assert.ok(old.phone_number === e.phone || /^0507/.test(old.phone_number));
    assert.equal(
      rows.filter((x) => x.phone_number === e.phone && x.id !== e.id).length,
      0,
    );
    return { e, old, update: { address: e.address, phone_number: e.phone } };
  });
  console.log(
    JSON.stringify({
      mode: apply ? "apply" : "dry-run",
      reviewed: plan.length,
      changes: plan.filter(
        (p: any) =>
          p.old.address !== p.update.address ||
          p.old.phone_number !== p.update.phone_number,
      ).length,
    }),
  );
  if (!apply) return;
  const prefix = "logs/official-branches-" + Date.now();
  await writeFile(
    prefix + "-backup.json",
    JSON.stringify({ rows, plan }, null, 2),
    { flag: "wx" },
  );
  const receipts: any[] = [];
  for (const { e, old, update } of plan) {
    if (
      old.address === update.address &&
      old.phone_number === update.phone_number
    ) {
      receipts.push({ id: old.id, status: "unchanged" });
      continue;
    }
    const updatedAt = new Date().toISOString();
    const { data, error } = await db
      .from("stores")
      .update({ ...update, updated_at: updatedAt })
      .eq("id", old.id)
      .eq("name", old.name)
      .eq("address", old.address)
      .eq("phone_number", old.phone_number)
      .eq("updated_at", old.updated_at)
      .select("*");
    assert.equal(error, null);
    assert.equal(data?.length, 1);
    const after = data![0];
    receipts.push({
      id: old.id,
      status: "written_unverified",
      after,
      evidence: e,
    });
    await writeFile(
      prefix + "-receipts.json",
      JSON.stringify(receipts, null, 2),
    );
    const { data: fresh, error: re } = await db
      .from("stores")
      .select("*")
      .eq("id", old.id)
      .single();
    assert.equal(re, null);
    verifyOfficialBranchResult(old, update, after, fresh!, updatedAt);
    receipts[receipts.length - 1].status = "verified";
    await writeFile(
      prefix + "-receipts.json",
      JSON.stringify(receipts, null, 2),
    );
  }
  console.log(
    JSON.stringify({
      verified: receipts.filter((x) => x.status === "verified").length,
      backup: prefix + "-backup.json",
    }),
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch(() => {
    console.error(
      "Official branch update stopped; inspect saved receipts before any retry.",
    );
    process.exitCode = 1;
  });
}
