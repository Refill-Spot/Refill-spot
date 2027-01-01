import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { calculateDistance } from "../../lib/distance";

// Explicit integration command, not in tests/*.test.ts. The parent owns this
// disposable, network-none container and must supply its exact name. The image
// must ship PostGIS. This suite creates/drops only its own fresh database; it
// never starts/removes containers or contacts Supabase.
const container = process.env.RADIUS_TEST_CONTAINER;
if (!container || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(container)) {
  throw new Error(
    "Set RADIUS_TEST_CONTAINER to an isolated PostGIS container; integration tests do not skip.",
  );
}
// Reading nested plans with auto_explain needs a superuser. On supabase/postgres
// images that is supabase_admin.
const superuser = process.env.RADIUS_TEST_SUPERUSER ?? "postgres";
const database = `radius_distance_qa_${process.pid}_${Date.now()}`;

const GANGNAM = { lat: 37.4979, lng: 127.0276 };

const migrationDir = resolve("supabase/migrations");
const read = (file: string) =>
  readFileSync(file, "utf8").replace(/\r\n/g, "\n");
// Image and review moderation objects do not exist here; those migrations have
// their own integration suites.
const UNRELATED = [
  "202612260001_expire_unused_image_reservations.sql",
  "202612260002_secure_review_moderation.sql",
  "202612260003_require_pending_review_reports.sql",
];
const migrations = readdirSync(migrationDir)
  .filter(
    (file) =>
      file.endsWith(".sql") &&
      file >= "202612130001" &&
      !UNRELATED.includes(file),
  )
  .sort();
const LAST_LEGACY = "202612190002_drop_legacy_hours_columns.sql";

type RadiusRow = { id: number; distance_km: number; lat: number; lng: number };

function psql(
  input: string,
  { db = database, user = "postgres" } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(
    "docker",
    [
      "exec",
      "-i",
      container!,
      "psql",
      "-X",
      "-U",
      user,
      "-d",
      db,
      "-qAt",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const timer = setTimeout(() => child.kill(), 60000);
  child.stdin.end(`set statement_timeout = '45s';\n${input}\n`);
  return new Promise((done, fail) => {
    child.once("error", fail);
    child.once("close", (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr });
    });
  });
}

async function sql(input: string, options?: { db?: string; user?: string }) {
  const result = await psql(input, options);
  assert.equal(
    result.code,
    0,
    `SQL failed:\n${result.stderr}\n${result.stdout}`,
  );
  return result.stdout.trim();
}

async function search(
  radiusKm: number,
  role: "anon" | "authenticated" | "service_role" = "anon",
  center = GANGNAM,
): Promise<RadiusRow[]> {
  return JSON.parse(
    await sql(`set role ${role};
      select coalesce(json_agg(json_build_object(
        'id', r.id, 'distance_km', r.distance_km, 'lat', r.position_lat, 'lng', r.position_lng
      )), '[]'::json)
      from public.get_stores_within_radius(${center.lat}, ${center.lng}, ${radiusKm}) r;`),
  );
}

// Everything the migration must leave alone, for both radius RPCs.
function contract() {
  return sql(`select json_agg(json_build_object(
      'name', p.proname, 'args', pg_get_function_arguments(p.oid), 'result', pg_get_function_result(p.oid),
      'language', l.lanname, 'volatility', p.provolatile, 'security_definer', p.prosecdef,
      'config', p.proconfig, 'owner', p.proowner::regrole::text,
      'anon', has_function_privilege('anon', p.oid, 'execute'),
      'authenticated', has_function_privilege('authenticated', p.oid, 'execute'),
      'acl', p.proacl::text
    ) order by p.proname)
    from pg_proc p join pg_language l on l.oid = p.prolang
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('get_stores_within_radius', 'get_default_recommended_stores');`);
}

// Supabase-managed objects that init-postgis.sql and the migrations rely on.
const platform = `
set client_min_messages = warning;
do $roles$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $roles$;
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as
  'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
grant usage on schema public, auth to anon, authenticated, service_role;
set check_function_bodies = off;
`;

// Production objects created outside this repository before 202612130001.
const outsideRepository = `
alter table public.profiles add column is_admin boolean default false, add column role text;
alter table public.stores
  add column phone_number varchar, add column break_time text,
  add column naver_place_id text, add column kakao_place_id text;
alter table public.stores enable row level security;
create policy "Enable read access for all users" on public.stores for select using (true);
alter table public.favorites enable row level security;
create policy "Users can insert their own favorites" on public.favorites
  for insert to authenticated with check (auth.uid() = user_id);
alter table public.reviews enable row level security;
create policy "Users can insert their own reviews" on public.reviews
  for insert to authenticated with check (auth.uid() = user_id);
grant select on public.stores, public.categories, public.store_categories
  to anon, authenticated, service_role;
create function public.get_stores_within_radius(double precision, double precision, double precision)
  returns void language sql as '';
create function public.get_default_recommended_stores(double precision, double precision, double precision)
  returns void language sql as '';
`;

const center = `st_setsrid(st_makepoint(${GANGNAM.lng}, ${GANGNAM.lat}), 4326)::geography`;
// Stores at a known geodesic distance and bearing from the search point.
const placeStores = (rows: string) => `
insert into public.stores (id, name, address, position_lat, position_lng, position_x, position_y,
  publication_status, publication_reason)
select v.id, 'store ' || v.id, '서울특별시', st_y(p.g), st_x(p.g), 0, 0,
  v.status, case when v.status = 'hidden' then 'test' end
from (${rows}) as v(id, meters, bearing, status)
cross join lateral (select st_project(${center}, v.meters, radians(v.bearing))::geometry as g) p;`;

let legacyContract = "";

before(async () => {
  const network = spawn("docker", [
    "inspect",
    "--format",
    "{{.HostConfig.NetworkMode}}",
    container,
  ]);
  let mode = "";
  network.stdout.setEncoding("utf8").on("data", (chunk) => (mode += chunk));
  await new Promise((done) => network.once("close", done));
  assert.equal(
    mode.trim(),
    "none",
    "Integration container must have --network none",
  );

  await sql(`create database ${database};`, { db: "postgres" });
  const legacy = migrations.filter((file) => file <= LAST_LEGACY);
  await sql(
    [
      platform,
      read(resolve("init-postgis.sql")),
      outsideRepository,
      ...legacy.map((file) => read(join(migrationDir, file))),
    ].join("\n"),
  );
  legacyContract = await contract();
  await sql(
    migrations
      .filter((file) => file > LAST_LEGACY)
      .map((file) => read(join(migrationDir, file)))
      .join("\n") || "select 1;",
  );

  // ids 1-8 just inside 5 km, 11-18 just outside, 21-24 spread out, 90 hidden.
  await sql(
    placeStores(`
      select n, 4990.0, (n - 1) * 45.0, 'published' from generate_series(1, 8) n
      union all select n + 10, 5010.0, (n - 1) * 45.0, 'published' from generate_series(1, 8) n
      union all values (21, 250.0, 10.0, 'published'), (22, 1500.0, 100.0, 'published'),
        (23, 3300.0, 200.0, 'published'), (24, 12000.0, 330.0, 'published'), (90, 100.0, 0.0, 'hidden')`),
  );
});

after(async () => {
  await sql(`drop database if exists ${database} with (force);`, {
    db: "postgres",
  });
});

test("distance_km matches the real distance within 1%", async () => {
  const rows = await search(20);
  assert.equal(rows.length, 20);
  for (const row of rows) {
    // lib/distance.ts already backs /api/stores/filter and does not use PostGIS.
    const real =
      calculateDistance(GANGNAM.lat, GANGNAM.lng, row.lat, row.lng) / 1000;
    assert.ok(
      Math.abs(row.distance_km - real) <= Math.max(real * 0.01, 0.01),
      `store ${row.id}: returned ${row.distance_km} km, real ${real} km`,
    );
  }
  const at = new Map(rows.map((row) => [row.id, row.distance_km]));
  assert.deepEqual(
    [21, 22, 23, 24].map((id) => at.get(id)),
    [0.25, 1.5, 3.3, 12],
  );
});

test("a 5 km search keeps stores at 4.99 km and drops stores at 5.01 km in every direction", async () => {
  const ids = (await search(5)).map((row) => row.id).sort((a, b) => a - b);
  assert.deepEqual(ids, [1, 2, 3, 4, 5, 6, 7, 8, 21, 22, 23]);
  assert.deepEqual(
    (await search(1)).map((row) => row.id),
    [21],
  );
});

test("results are ordered by distance and default recommendations share the calculation", async () => {
  const rows = await search(20);
  const distances = rows.map((row) => row.distance_km);
  assert.deepEqual(
    distances,
    [...distances].sort((a, b) => a - b),
  );
  const viaDefault = await sql(`set role anon;
    select string_agg(r.id || ':' || r.distance_km, ',' order by r.id)
    from public.get_default_recommended_stores(${GANGNAM.lat}, ${GANGNAM.lng}, 20) r;`);
  assert.equal(
    viaDefault,
    [...rows]
      .sort((a, b) => a.id - b.id)
      .map((row) => `${row.id}:${row.distance_km}`)
      .join(","),
  );
});

test("hidden stores stay invisible to clients", async () => {
  for (const role of ["anon", "authenticated"] as const) {
    assert.ok(!(await search(20, role)).some((row) => row.id === 90));
  }
  assert.ok((await search(20, "service_role")).some((row) => row.id === 90));
});

test("clients cannot bypass publication controls or read the audit tables", async () => {
  const privileges = await sql(`select client,
      has_function_privilege(client, 'public.set_store_publication(integer,text,text,text[],text)', 'execute'),
      has_table_privilege(client, 'public.store_changes', 'select'),
      has_table_privilege(client, 'public.store_data_issues', 'select')
    from (values ('anon'), ('authenticated')) as roles(client) order by client;`);
  assert.equal(privileges, "anon|f|f|f\nauthenticated|f|f|f");
  assert.equal(
    await sql(`select count(*) from pg_class where relrowsecurity
      and oid in ('public.store_changes'::regclass, 'public.store_data_issues'::regclass);`),
    "2",
  );
});

test("authenticated users can favorite and review only published stores", async () => {
  // Supply the platform's INSERT grants only for this transaction. Store 21
  // proves both writes work for the same user before testing hidden store 90.
  await sql(`begin;
    insert into auth.users(id, email)
      values ('10000000-0000-4000-8000-000000000001', 'local-qa@example.invalid');
    grant insert on public.favorites, public.reviews to authenticated;
    set local role authenticated;
    set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
    insert into public.favorites(id, user_id, store_id) values (700, auth.uid(), 21);
    insert into public.reviews(id, user_id, store_id, rating, content) values (700, auth.uid(), 21, 4, 'test');

    do $verify$ begin
      begin
        insert into public.favorites(id, user_id, store_id) values (701, auth.uid(), 90);
        raise exception 'hidden store accepted a favorite';
      exception when insufficient_privilege then
        if sqlerrm not like '%row-level security%' then raise; end if;
      end;
      begin
        insert into public.reviews(id, user_id, store_id, rating, content) values (701, auth.uid(), 90, 4, 'test');
        raise exception 'hidden store accepted a review';
      exception when insufficient_privilege then
        if sqlerrm not like '%row-level security%' then raise; end if;
      end;
      begin
        perform public.admin_set_store_publication(90, 'published', 'test');
        raise exception 'non-admin published a hidden store';
      exception when insufficient_privilege then
        if sqlerrm <> 'administrator only' then raise; end if;
      end;
    end $verify$;
    rollback;`);
});

test("only structured business hours remain on stores after migration", async () => {
  assert.equal(
    await sql(`select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'stores'
        and column_name in ('open_hours', 'break_time', 'business_hours');`),
    "business_hours",
  );
});

test("both functions return the phone number for the map's call button", async () => {
  await sql(
    "update public.stores set phone_number = '02-123-4567' where id = 21;",
  );
  for (const name of [
    "get_stores_within_radius",
    "get_default_recommended_stores",
  ]) {
    assert.equal(
      await sql(`set role anon;
        select r.id || ':' || coalesce(r.phone_number, 'none')
        from public.${name}(${GANGNAM.lat}, ${GANGNAM.lng}, 2) r order by r.id;`),
      "21:02-123-4567\n22:none",
    );
  }
});

test("security mode, search_path and grants are unchanged; arguments and result columns are only appended", async () => {
  type Contract = {
    name: string;
    args: string;
    result: string;
    config: string[];
  };
  const before: Contract[] = JSON.parse(legacyContract);
  const after: Contract[] = JSON.parse(await contract());
  // A second overload would make PostgREST reject the deployed three-argument call.
  assert.deepEqual(
    after.map((fn) => fn.name),
    ["get_default_recommended_stores", "get_stores_within_radius"],
  );
  after.forEach((fn, index) => {
    const { args, result, ...rest } = fn;
    const {
      args: legacyArgs,
      result: legacyResult,
      ...legacyRest
    } = before[index];
    assert.deepEqual(rest, legacyRest);
    assert.ok(fn.config.includes("search_path=public"), fn.name);
    assert.match(result, /\bbusiness_hours jsonb\b/);
    assert.doesNotMatch(result, /\b(open_hours|break_time)\b/);
    assert.equal(result, legacyResult.replace(/\)$/, ", phone_number text)"));
    assert.ok(args.startsWith(legacyArgs), `${fn.name}(${args})`);
  });
});

test("the combined RPC preserves store order, RLS and the extra pagination row", async () => {
  const caller = "11111111-1111-4111-8111-111111111111";
  await sql(`
    grant select (store_id, rating) on public.reviews to anon, authenticated;
    create policy "fixture reviews" on public.reviews for select using (
      content = 'public' or user_id = auth.uid()
    );
    insert into auth.users (id, email) values ('${caller}', 'fixture@example.invalid');
    insert into public.reviews (store_id, rating, content, user_id) values
      (21, 4, 'public', null), (21, 5, 'public', null),
      (21, 2, 'private', '${caller}'), (22, 1, 'private', '${caller}'),
      (23, 5, 'public', null), (90, 4, 'public', null);
  `);
  const get = async (role: "anon" | "authenticated", args: string) =>
    JSON.parse(
      await sql(`
      set role ${role};
      ${role === "authenticated" ? `set request.jwt.claim.sub = '${caller}';` : ""}
      select json_agg(json_build_array((store->>'id')::int, review_count, rating_sum))
      from public.get_store_page_with_reviews(${args});
    `),
    );
  const located = `${GANGNAM.lat}, ${GANGNAM.lng}, 5, page_limit => 3`;
  // 90 is closer but hidden. 23 has a review, but is just the lookahead row.
  assert.equal(
    await sql(`set role anon;
      select bool_and(
        store::jsonb ?& array['position_lat', 'position_lng', 'phone_number']
        and not (store::jsonb ?| array['geom', 'ordinality'])
      ) from public.get_store_page_with_reviews(${located});`),
    "t",
  );
  assert.deepEqual(await get("anon", located), [
    [21, 2, 9],
    [22, 0, null],
    [23, null, null],
  ]);
  assert.deepEqual(await get("authenticated", located), [
    [21, 3, 11],
    [22, 1, 1],
    [23, null, null],
  ]);
  assert.deepEqual(await get("anon", "page_limit => 3"), [
    [21, 2, 9],
    [22, 0, null],
    [23, null, null],
  ]);
  assert.deepEqual(
    (await get("anon", "page_offset => 2, page_limit => 2"))[0],
    [23, 1, 5],
  );
});

test("the combined RPC is stable, runs as the caller and cannot read revoked reviews", async () => {
  assert.equal(
    await sql(`select provolatile = 's' and not prosecdef
        and has_function_privilege('anon', oid, 'execute')
        and has_function_privilege('authenticated', oid, 'execute')
        and not exists (select 1 from aclexplode(proacl) where grantee = 0)
      from pg_proc where proname = 'get_store_page_with_reviews';`),
    "t",
  );
  const revoked = await psql(`begin;
    revoke select (store_id, rating) on public.reviews from anon;
    set local role anon;
    select * from public.get_store_page_with_reviews();
    rollback;`);
  assert.notEqual(revoked.code, 0);
  assert.match(revoked.stderr, /permission denied for table reviews/i);
  for (const arg of [
    "page_limit => 102",
    "page_limit => null",
    "page_offset => -1",
    "user_lat => 0",
  ]) {
    const invalid = await psql(
      `set role anon; select * from public.get_store_page_with_reviews(${arg});`,
    );
    assert.notEqual(invalid.code, 0);
    assert.match(invalid.stderr, /Invalid store page/);
  }
});

test("clients read a large table through the geography index, nearest 50 first", async () => {
  // 20,000 stores within 30 km, so a sequential scan is clearly the worse plan.
  await sql(`${placeStores(`
      select 1000 + n, 100 + 29900 * sqrt(((n * 7919) % 20000) / 20000.0), (n * 137.508)::numeric % 360,
        case when n % 5 = 0 then 'hidden' else 'published' end
      from generate_series(1, 20000) n`)}
    analyze public.stores;`);

  for (const radius of [1, 5, 20]) {
    const expected =
      await sql(`select string_agg(id::text, ',' order by id) from (
        select id from public.stores
        where publication_status = 'published' and st_distance(geom::geography, ${center}) <= ${radius * 1000}
        order by st_distance(geom::geography, ${center}) limit 50) nearest;`);
    const rows = await search(radius);
    assert.equal(
      rows
        .map((row) => row.id)
        .sort((a, b) => a - b)
        .join(","),
      expected,
      `radius ${radius}`,
    );

    const plan = await psql(
      `load 'auto_explain';
      set auto_explain.log_min_duration = 0;
      set auto_explain.log_nested_statements = on;
      set auto_explain.log_analyze = on;
      set client_min_messages = log;
      set role anon;
      select count(*) from public.get_stores_within_radius(${GANGNAM.lat}, ${GANGNAM.lng}, ${radius});`,
      { user: superuser },
    );
    assert.equal(plan.code, 0, plan.stderr);
    assert.match(
      plan.stderr,
      /Index Scan using idx_stores_geom_geography on stores/,
    );
    assert.doesNotMatch(plan.stderr, /Seq Scan on stores/);
  }
});

// Runs on the 20,000 extra stores inserted above: far more than one page of
// nearer stores surrounds every match.
test("category and text filters find stores beyond the nearest 50", async () => {
  await sql(`insert into public.categories (name) values ('중식'), ('분식') on conflict do nothing;
    ${placeStores(`values (30001, 4000.0, 30.0, 'published'), (30002, 4500.0, 210.0, 'published'),
      (30003, 4200.0, 120.0, 'hidden'), (30004, 5600.0, 60.0, 'published')`)}
    update public.stores set name = 'Zero 100%_할인 마라탕' where id in (30001, 30003, 30004);
    update public.stores set address = '서울특별시 강남구 별빛로 7' where id = 30002;
    insert into public.store_categories (store_id, category_id)
      select s.id, c.id from public.stores s, public.categories c
      where s.id between 30001 and 30004 and c.name = '중식';
    insert into public.store_categories (store_id, category_id)
      select 30001, id from public.categories where name = '분식';`);

  const found = async (filter: string) =>
    sql(`set role anon;
      select coalesce(string_agg(r.id::text, ',' order by r.distance_km), '')
      from public.get_stores_within_radius(${GANGNAM.lat}, ${GANGNAM.lng}, 5, ${filter}) r;`);
  assert.equal(await found("category_names => array['중식']"), "30001,30002");
  // One store in two requested categories is still one result.
  assert.equal(
    await found("category_names => array['중식', '분식']"),
    "30001,30002",
  );
  assert.equal(await found("category_names => array['없는 종류']"), "");
  assert.equal(await found("search_query => 'zero 100%_할인'"), "30001");
  assert.equal(await found("search_query => '%마라탕%'"), "");
  assert.equal(await found("search_query => '별빛로'"), "30002");
  assert.equal(
    await found("category_names => array['분식'], search_query => '별빛로'"),
    "",
  );
  assert.equal(
    await sql(`set role anon; select string_agg(r.id::text, ',' order by r.distance_km)
      from public.get_default_recommended_stores(category_names => array['중식'], search_query => '마라탕') r;`),
    "30001,30004",
  );
});

test("pages continue past 50 stores without gaps, repeats or reordering", async () => {
  const expected =
    await sql(`select string_agg(id::text, ',' order by meters, id) from (
      select id, st_distance(geom::geography, ${center}) as meters from public.stores
      where publication_status = 'published'
    ) s where meters <= 2500;`);
  assert.ok(expected.split(",").length > 100);
  const pages = await sql(`set role anon;
    select string_agg(ids, ',' order by page) from (
      select page, (select string_agg(r.id::text, ',' order by r.ordinality)
        from public.get_stores_within_radius(${GANGNAM.lat}, ${GANGNAM.lng}, 2.5, page_limit => 20, page_offset => page * 20)
          with ordinality as r) as ids
      from generate_series(0, 19) page) p;`);
  assert.equal(pages, expected);
});

test("the deployed three-argument call still returns at most 50 stores", async () => {
  const rows = await sql(`set role anon; select count(*)
    from public.get_stores_within_radius(user_lat => ${GANGNAM.lat}, user_lng => ${GANGNAM.lng}, radius_km => 20);
    select count(*) from public.get_default_recommended_stores();`);
  assert.equal(rows, "50\n50");
});
