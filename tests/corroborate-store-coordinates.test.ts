import assert from "node:assert/strict";
import { linkSync, unlinkSync } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import {
  corroborateStoreCoordinates,
  validateCorroborationPaths,
} from "../scripts/corroborate-store-coordinates";

const observation = {
  sourceId: "first",
  status: "success",
  observedAt: "2026-11-01T00:00:00.000Z",
  name: "검증 가게",
  phone: "02-123-4567",
  address: "서울특별시 중구 세종대로 100",
};

const noBrowser = () =>
  assert.fail("Tests must never invoke ego-browser or the registry");

async function fixture(t: TestContext, records = [observation]) {
  const dir = await mkdtemp(join(tmpdir(), "corroboration-paths-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputPath = join(dir, "input.json");
  const reportPath = join(dir, "report.json");
  const outputPath = join(dir, "output.json");
  const inputText = JSON.stringify({ records });
  await writeFile(inputPath, inputText);
  await writeFile(reportPath, JSON.stringify({ records: [] }));
  await writeFile(outputPath, inputText);
  return { dir, inputPath, reportPath, outputPath, inputText };
}

async function snapshot(paths: string[]) {
  return Promise.all(paths.map((path) => readFile(path, "utf8")));
}

async function makeSymlink(
  t: TestContext,
  target: string,
  path: string,
  type: "file" | "junction" = "file",
) {
  try {
    await symlink(target, path, type);
    return true;
  } catch (error: any) {
    if (["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) {
      t.skip(`Filesystem cannot create ${type} symlinks: ${error.code}`);
      return false;
    }
    throw error;
  }
}

const pairs = [
  [0, 1],
  [0, 2],
  [1, 2],
] as const;
const names = ["input", "report", "output"];

for (const [left, right] of pairs) {
  test(`relative ${names[left]}/${names[right]} aliases are rejected before reads or writes`, async (t) => {
    const f = await fixture(t);
    const originals = [f.inputPath, f.reportPath, f.outputPath];
    const before = await snapshot(originals);
    const paths = [...originals];
    const fromCwd = relative(process.cwd(), paths[left]);
    paths[right] = isAbsolute(fromCwd)
      ? `${dirname(paths[left])}/./${basename(paths[left])}`
      : `./${fromCwd}`;
    await assert.rejects(
      corroborateStoreCoordinates(paths, noBrowser),
      /Paths must differ/,
    );
    assert.deepEqual(await snapshot(originals), before);
  });

  test(`hardlinked ${names[left]}/${names[right]} files are rejected without overwrites`, async (t) => {
    const f = await fixture(t);
    const originals = [f.inputPath, f.reportPath, f.outputPath];
    const before = await snapshot(originals);
    const alias = join(f.dir, "hardlink.json");
    try {
      await link(originals[left], alias);
    } catch (error: any) {
      if (["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) {
        t.skip(`Filesystem cannot create hardlinks: ${error.code}`);
        return;
      }
      throw error;
    }
    const paths = [...originals];
    paths[right] = alias;
    await assert.rejects(
      corroborateStoreCoordinates(paths, noBrowser),
      /Paths must differ/,
    );
    assert.deepEqual(await snapshot(originals), before);
    assert.equal(await readFile(alias, "utf8"), before[left]);
  });

  test(`symlinked ${names[left]}/${names[right]} files are rejected without overwrites`, async (t) => {
    const f = await fixture(t);
    const originals = [f.inputPath, f.reportPath, f.outputPath];
    const before = await snapshot(originals);
    const alias = join(f.dir, "symlink.json");
    if (!(await makeSymlink(t, originals[left], alias))) return;
    const paths = [...originals];
    paths[right] = alias;
    await assert.rejects(
      corroborateStoreCoordinates(paths, noBrowser),
      /Paths must differ/,
    );
    assert.deepEqual(await snapshot(originals), before);
  });
}

test("dot segments and identical nonexistent report/output paths collide", async (t) => {
  const f = await fixture(t);
  const before = await snapshot([f.inputPath, f.reportPath, f.outputPath]);
  await assert.rejects(
    validateCorroborationPaths(
      f.inputPath,
      f.reportPath,
      `${dirname(f.inputPath)}/./${basename(f.inputPath)}`,
    ),
    /Paths must differ/,
  );
  await assert.rejects(
    corroborateStoreCoordinates(
      [f.inputPath, join(f.dir, "new.json"), `${f.dir}/unused/../new.json`],
      noBrowser,
    ),
    /Paths must differ/,
  );
  assert.deepEqual(
    await snapshot([f.inputPath, f.reportPath, f.outputPath]),
    before,
  );
});

test("nonexistent outputs through a symlinked parent collide", async (t) => {
  const f = await fixture(t);
  const directory = join(f.dir, "real");
  const alias = join(f.dir, "alias");
  await mkdir(directory);
  if (!(await makeSymlink(t, directory, alias, "junction"))) return;
  const report = join(directory, "new.json");
  const output = join(alias, "new.json");
  await assert.rejects(
    corroborateStoreCoordinates([f.inputPath, report, output], noBrowser),
    /Paths must differ/,
  );
  assert.equal(await readFile(f.inputPath, "utf8"), f.inputText);
  await assert.rejects(readFile(report), { code: "ENOENT" });
});

test("a dangling output symlink cannot alias a new report", async (t) => {
  const f = await fixture(t);
  const report = join(f.dir, "new-report.json");
  const output = join(f.dir, "dangling.json");
  if (!(await makeSymlink(t, basename(report), output))) return;
  await assert.rejects(
    corroborateStoreCoordinates([f.inputPath, report, output], noBrowser),
    /Paths must differ/,
  );
  assert.equal(await readFile(f.inputPath, "utf8"), f.inputText);
  await assert.rejects(readFile(report), { code: "ENOENT" });
});

test(
  "Windows case aliases include existing input and nonexistent outputs",
  {
    skip: process.platform !== "win32",
  },
  async (t) => {
    const f = await fixture(t);
    await assert.rejects(
      corroborateStoreCoordinates(
        [f.inputPath, f.reportPath, f.inputPath.toUpperCase()],
        noBrowser,
      ),
      /Paths must differ/,
    );
    await assert.rejects(
      corroborateStoreCoordinates(
        [f.inputPath, join(f.dir, "NEW.json"), join(f.dir, "new.JSON")],
        noBrowser,
      ),
      /Paths must differ/,
    );
    assert.equal(await readFile(f.inputPath, "utf8"), f.inputText);
  },
);

test("identities are rechecked after browser collection before any checkpoint overwrite", async (t) => {
  const f = await fixture(t);
  const reportBefore = await readFile(f.reportPath, "utf8");
  await assert.rejects(
    corroborateStoreCoordinates(
      [f.inputPath, f.reportPath, f.outputPath],
      () => {
        unlinkSync(f.outputPath);
        linkSync(f.inputPath, f.outputPath);
        return `REGISTRY_BATCH:${JSON.stringify([
          {
            sourceId: observation.sourceId,
            status: "queried",
            total: 0,
            candidates: [],
          },
        ])}`;
      },
    ),
    /Paths must differ/,
  );
  assert.equal(await readFile(f.inputPath, "utf8"), f.inputText);
  assert.equal(await readFile(f.reportPath, "utf8"), reportBefore);
});

test("distinct relative paths resume saved coordinates and checkpoint only remaining rows", async (t) => {
  const second = {
    ...observation,
    sourceId: "second",
    name: "두 번째 검증 가게",
  };
  const f = await fixture(t, [observation, second]);
  const matched = {
    sourceId: "first",
    status: "matched",
    registryId: "registry-1",
  };
  const coordinates = {
    lat: 37.56,
    lng: 126.97,
    coordinateSource: "public_registry_epsg5174",
    coordinateRegistryId: "registry-1",
  };
  await writeFile(f.reportPath, JSON.stringify({ records: [matched] }));
  await writeFile(
    f.outputPath,
    JSON.stringify({ records: [{ ...observation, ...coordinates }, second] }),
  );
  const paths = [f.inputPath, f.reportPath, f.outputPath].map((path) =>
    relative(process.cwd(), path),
  );
  let calls = 0;
  await corroborateStoreCoordinates(paths, (code) => {
    calls++;
    assert.ok(code.includes('"sourceId":"second"'));
    assert.ok(!code.includes('"sourceId":"first"'));
    return `REGISTRY_BATCH:${JSON.stringify([
      {
        sourceId: "second",
        status: "queried",
        total: 0,
        candidates: [],
      },
    ])}`;
  });
  assert.equal(calls, 1);
  assert.equal(await readFile(f.inputPath, "utf8"), f.inputText);
  assert.deepEqual(JSON.parse(await readFile(f.reportPath, "utf8")).records, [
    matched,
    { sourceId: "second", status: "unmatched" },
  ]);
  assert.deepEqual(JSON.parse(await readFile(f.outputPath, "utf8")).records, [
    { ...observation, ...coordinates },
    second,
  ]);
  const completed = await snapshot([f.reportPath, f.outputPath]);
  await corroborateStoreCoordinates(paths, noBrowser);
  assert.deepEqual(await snapshot([f.reportPath, f.outputPath]), completed);
});

test("resumption still rejects mismatched observation timestamps without browser access", async (t) => {
  const f = await fixture(t);
  await writeFile(
    f.outputPath,
    JSON.stringify({ records: [{ ...observation, observedAt: "2020-01-01" }] }),
  );
  const originals = [f.inputPath, f.reportPath, f.outputPath];
  const before = await snapshot(originals);
  await assert.rejects(
    corroborateStoreCoordinates(originals, noBrowser),
    /Observation mismatch/,
  );
  assert.deepEqual(await snapshot(originals), before);
});
