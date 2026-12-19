import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { businessHoursSchema } from "../lib/business-hours";
import {
  verifyStoreRefreshResult,
  type StoreRefreshRow,
  type StoreRefreshUpdates,
} from "../lib/store-refresh";
export function verifyOfficialSuyuResult(
  before: StoreRefreshRow,
  update: Pick<
    StoreRefreshUpdates,
    "address" | "business_hours" | "refill_items"
  >,
  after: StoreRefreshRow,
  updatedAt: string,
) {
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
  const apply = process.argv.includes("--apply");
  assert.ok(process.argv.slice(2).every((x) => x === "--apply"));
  const e = JSON.parse(
    await readFile("logs/official-suyu-evidence.json", "utf8"),
  );
  assert.equal(e.phone, "02-6956-6275");
  assert.equal(e.storeId, 2257);
  process.loadEnvFile(".env");
  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false }, db: { retry: false } },
  );
  const { data: old, error } = await db
    .from("stores")
    .select("*")
    .eq("id", 2257)
    .single();
  assert.equal(error, null);
  assert.ok(old);
  assert.equal(old.name, "고메스퀘어수유점");
  assert.equal(old.phone_number, e.phone);
  assert.ok(
    [
      "서울특별시 강북구 도봉로 번동",
      "서울특별시 강북구 도봉로 308, 9층",
    ].includes(old.address),
  );
  const menus = (
    [
      ["성인 평일 런치 (17시 이전 퇴장)", 27900],
      ["성인 평일 디너 (17시 이후)", 31900],
      ["성인 주말·공휴일", 35900],
      ["초등학생 평일 (당해 연도 입학 기준)", 16900],
      ["초등학생 주말·공휴일", 17900],
      ["미취학 아동 (만 36개월 이상)", 9900],
    ] as const
  ).map(([name, price], i) => ({
    name,
    type: "",
    order: i,
    price: Number(price).toLocaleString("ko-KR") + "원",
    price_numeric: price,
    is_recommended: false,
  }));
  const update = {
    address: "서울특별시 강북구 도봉로 308, 9층",
    business_hours: businessHoursSchema.parse({
      days: Array.from({ length: 7 }, () => ({
        status: "open",
        periods: [{ start: "11:00", end: "21:30" }],
        breaks: [],
        lastOrder: "20:30",
      })),
      note: null,
    }),
    refill_items: menus,
  };
  console.log(
    JSON.stringify({
      id: 2257,
      mode: apply ? "apply" : "dry-run",
      fields: Object.keys(update),
      source: e.sourceUrl,
    }),
  );
  if (!apply) return;
  const file = "logs/official-suyu-" + Date.now();
  await writeFile(
    file + "-backup.json",
    JSON.stringify({ before: old, update, evidence: e }, null, 2),
    { flag: "wx" },
  );
  const updatedAt = new Date().toISOString();
  let q = db
    .from("stores")
    .update({ ...update, updated_at: updatedAt })
    .eq("id", old.id)
    .eq("name", old.name)
    .eq("address", old.address)
    .eq("phone_number", old.phone_number)
    .eq("updated_at", old.updated_at);
  q =
    old.business_hours === null
      ? q.is("business_hours", null)
      : q.eq("business_hours", JSON.stringify(old.business_hours));
  assert.ok(Array.isArray(old.refill_items));
  q = q.eq(
    "refill_items",
    "{" +
      old.refill_items
        .map((x: unknown) => JSON.stringify(JSON.stringify(x)))
        .join(",") +
      "}",
  );
  const { data: written, error: writeError } = await q.select("id");
  assert.equal(writeError, null);
  assert.equal(written?.length, 1);
  const { data: after, error: readError } = await db
    .from("stores")
    .select("*")
    .eq("id", old.id)
    .single();
  assert.equal(readError, null);
  assert.ok(after);
  await writeFile(file + "-readback.json", JSON.stringify(after, null, 2), {
    flag: "wx",
  });
  verifyOfficialSuyuResult(old, update, after, updatedAt);
  console.log(
    JSON.stringify({
      applied: 1,
      verified: true,
      backup: file + "-backup.json",
    }),
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch(() => {
    console.error(
      "Official source update failed; inspect backups before any retry.",
    );
    process.exitCode = 1;
  });
}
