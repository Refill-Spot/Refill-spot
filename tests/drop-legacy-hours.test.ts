import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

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
