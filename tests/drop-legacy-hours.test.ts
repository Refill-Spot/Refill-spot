import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

const migrationPath = resolve(
  "supabase/migrations/202612190002_drop_legacy_hours_columns.sql",
);

function collectCodeFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectCodeFiles(full));
    } else if (/\.(ts|tsx|js|jsx|cjs|mjs)$/.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

test("drop legacy hours migration updates both radius RPCs with search_path = public before dropping columns", () => {
  const sql = readFileSync(migrationPath, "utf8").replace(/\r\n/g, "\n");

  assert.match(sql, /^begin;/);
  assert.match(sql, /commit;\s*$/);

  const dropDefaultIdx = sql.indexOf(
    "drop function public.get_default_recommended_stores(",
  );
  const dropRadiusIdx = sql.indexOf(
    "drop function public.get_stores_within_radius(",
  );
  const createRadiusIdx = sql.indexOf(
    "create function public.get_stores_within_radius(",
  );
  const createDefaultIdx = sql.indexOf(
    "create function public.get_default_recommended_stores(",
  );
  const alterTableIdx = sql.indexOf("alter table public.stores");

  assert.ok(dropDefaultIdx >= 0, "must drop dependent default RPC first");
  assert.ok(dropRadiusIdx > dropDefaultIdx, "must drop radius RPC after default RPC");
  assert.ok(createRadiusIdx > dropRadiusIdx, "must recreate radius RPC");
  assert.ok(createDefaultIdx > createRadiusIdx, "must recreate default RPC");
  assert.ok(
    alterTableIdx > createDefaultIdx,
    "must drop columns only after recreating both RPCs",
  );

  // Both recreated RPC definitions must pin search_path = public and omit open_hours
  const rpcSection = sql.slice(createRadiusIdx, alterTableIdx);
  assert.equal(
    (rpcSection.match(/set search_path = public/g) ?? []).length,
    2,
    "both radius RPCs must pin search_path = public",
  );
  assert.doesNotMatch(
    rpcSection,
    /\bopen_hours\b|\bbreak_time\b/,
    "recreated radius RPCs must not reference open_hours or break_time",
  );
  assert.match(rpcSection, /business_hours jsonb/);
  assert.match(rpcSection, /s\.business_hours/);

  // Both legacy columns are dropped from public.stores
  const alterSection = sql.slice(alterTableIdx);
  assert.match(alterSection, /drop column if exists open_hours/);
  assert.match(alterSection, /drop column if exists break_time/);
});

test("runtime application and script code has zero references to dropped open_hours or break_time columns", () => {
  const runtimeDirs = ["app", "components", "hooks", "lib", "types", "scripts"];
  const offenders: string[] = [];

  for (const dir of runtimeDirs) {
    for (const file of collectCodeFiles(resolve(dir))) {
      const content = readFileSync(file, "utf8");
      if (/\b(open_hours|break_time)\b/.test(content)) {
        offenders.push(file);
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Found legacy column references in runtime code: ${offenders.join(", ")}`,
  );
});
