import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import {
  getStoreReviewSummaries,
  mapStoreReviewSummaries,
} from "../../lib/store-review-summary";
import type { Database } from "../../types/supabase";

// Run with node --import tsx --test tests/integration/store-review-summary.test.ts
// against a disposable PostGIS container. Never connect by URL or host port.
const target = process.env.REVIEW_SUMMARY_TEST_CONTAINER;
if (!target || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(target)) {
  throw new Error(
    "Provide REVIEW_SUMMARY_TEST_CONTAINER for an isolated PostGIS instance",
  );
}
const container = execFileSync(
  "docker",
  [
    "inspect",
    "--type",
    "container",
    "--format",
    "{{.Id}} {{.HostConfig.NetworkMode}}",
    target,
  ],
  { encoding: "utf8" },
).trim();
assert.match(container, /^[0-9a-f]{64} none$/, "Expected --network none");
const containerId = container.split(" ")[0];
const database = `review_summary_qa_${process.pid}_${Date.now()}`;
let created = false;

function psql(input: string, db = database) {
  return spawnSync(
    "docker",
    [
      "exec",
      "-i",
      containerId,
      "psql",
      "-X",
      "-qAt",
      "-U",
      "postgres",
      "-d",
      db,
      "-v",
      "ON_ERROR_STOP=1",
      "-v",
      "VERBOSITY=verbose",
    ],
    {
      input: `set statement_timeout = '30s';\n${input}\n`,
      encoding: "utf8",
      timeout: 45000,
    },
  );
}

function sql(input: string, db = database) {
  const result = psql(input, db);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function failsWith(input: string, code: string) {
  const result = psql(input);
  assert.ifError(result.error);
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, new RegExp(`ERROR:\\s+${code}:`));
}

const migration = (name: string) =>
  readFileSync(`supabase/migrations/${name}.sql`, "utf8");
const rpc = "public.get_store_review_summaries";
type SummaryRpc = Database["public"]["Functions"]["get_store_review_summaries"];

function summaries(
  role: "anon" | "authenticated" | "postgres",
  ids: SummaryRpc["Args"]["p_store_ids"],
): SummaryRpc["Returns"] {
  return JSON.parse(
    sql(`
    set role ${role};
    select coalesce(json_agg(t order by t.store_id), '[]')
    from (
      select * from ${rpc}(array[${ids.join(",")}]::integer[]) limit 1000
    ) t;
  `),
  );
}

// Review SELECT policies are external to the migrations. Model public reads
// here, then narrow visibility inside a rolled-back transaction below.
const setup = `
  do $$ begin
    if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  end $$;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
  set check_function_bodies = off;
  ${readFileSync("init-postgis.sql", "utf8")}
  reset check_function_bodies;
  ${migration("202610110004_unique_user_store_reviews")}
  alter table public.stores add column publication_status text not null default 'published';
  alter table public.stores enable row level security;
  alter table public.reviews enable row level security;
  create policy stores_published_read on public.stores for select to anon, authenticated
    using (publication_status = 'published');
  create policy reviews_read on public.reviews for select to anon, authenticated using (true);
  grant usage on schema public to anon, authenticated;
  grant select on public.stores, public.reviews to anon, authenticated;
  revoke all on public.profiles from public, anon, authenticated;
`;

const seed = `
  insert into public.stores (id, name, address, position_lat, position_lng, position_x, position_y, publication_status)
    select n, 'store ' || n, 'fixture', 37, 127, 0, 0,
      case when n = 3 then 'hidden' else 'published' end
    from generate_series(1, 101) n;
  insert into auth.users (id, email)
    select md5(n::text)::uuid, n || '@example.invalid' from generate_series(1, 10001) n;
  delete from public.profiles where id = md5('2')::uuid;
  insert into public.reviews (store_id, user_id, rating, content)
    select store, md5(author::text)::uuid, rating, 'fixture'
    from (values (1,1,1), (1,2,2), (1,3,5), (3,1,5), (6,1,4.25)) v(store, author, rating);
  insert into public.reviews (store_id, user_id, rating, content)
    select 4, md5(n::text)::uuid, case when n <= 951 then 1 when n <= 1000 then 2 else 5 end, 'fixture'
    from generate_series(1, 1001) n
    union all
    select 5, md5(n::text)::uuid, case when n <= 1000 then 1 else 5 end, 'fixture'
    from generate_series(1, 10001) n;
`;

const policies =
  "select json_agg(p order by tablename, policyname) from pg_policies p where schemaname = 'public'";

before(() => {
  sql(`create database ${database};`, "postgres");
  created = true;
  sql(setup);
  const originalPolicies = sql(policies);
  sql(migration("202612300001_store_review_summaries"));
  sql(seed);
  sql(migration("202612300002_reviews_store_rating_index"));
  assert.equal(sql(policies), originalPolicies);
});

after(() => {
  if (created) {
    sql(`drop database ${database};`, "postgres");
  }
});

test("own review lookup finds the 1001st and 10001st authors without profiles or profile grants", () => {
  for (const [store, n] of [
    [4, 1001],
    [5, 10001],
  ]) {
    const result = sql(`
      begin;
      delete from public.profiles where id = md5('${n}')::uuid;
      set local role authenticated;
      select count(*) from (
        select user_id from public.reviews where store_id = ${store}
        order by id limit 1000
      ) page where user_id = md5('${n}')::uuid;
      select count(*) from public.reviews
        where store_id = ${store} and user_id = md5('${n}')::uuid limit 1000;
      rollback;
    `);
    assert.equal(result, "0\n1");
  }
});

test("owner-only conditional writes reject stale versions and a replacement review with the same timestamp", () => {
  // Model the external write policies only for this rolled-back fixture.
  const owner = "md5('1')::uuid";
  const original = "'2026-01-01T00:00:00.123456Z'";
  const edited = "'2026-01-01T00:00:00.123457Z'";
  const key = `store_id = 1 and user_id = ${owner}`;
  const exact = `id = current_setting('test.review_id')::int and ${key}`;
  const result = sql(`
    begin;
    grant update, delete, insert on public.reviews to authenticated;
    grant usage on sequence public.reviews_id_seq to authenticated;
    create policy own_update on public.reviews for update to authenticated
      using (user_id = current_setting('test.owner')::uuid)
      with check (user_id = current_setting('test.owner')::uuid);
    create policy own_delete on public.reviews for delete to authenticated
      using (user_id = current_setting('test.owner')::uuid);
    create policy own_insert on public.reviews for insert to authenticated
      with check (user_id = current_setting('test.owner')::uuid and
        exists (select 1 from public.stores s where s.id = store_id and s.publication_status = 'published'));
    update public.reviews set updated_at = ${original} where ${key};
    do $$ begin
      perform set_config('test.review_id', (select id::text from public.reviews where ${key}), true);
      perform set_config('test.owner', md5('2'), true);
    end $$;
    set local role authenticated;
    update public.reviews set content = 'wrong owner' where ${exact} returning content;
    delete from public.reviews where ${exact} returning content;
    do $$ begin perform set_config('test.owner', md5('1'), true); end $$;
    update public.reviews set content = 'winner', updated_at = ${edited}
      where ${exact} and updated_at = ${original} returning content;
    update public.reviews set content = 'stale'
      where ${exact} and updated_at = ${original} returning content;
    delete from public.reviews where ${exact} and updated_at = ${original} returning content;
    delete from public.reviews where ${exact} and updated_at = ${edited} returning 'deleted';
    insert into public.reviews (store_id,user_id,rating,content,updated_at)
      values (1,${owner},4,'replacement',${edited});
    update public.reviews set content = 'stale'
      where ${exact} and updated_at = ${edited} returning content;
    delete from public.reviews where ${exact} and updated_at = ${edited} returning content;
    select content from public.reviews where ${key};
    rollback;
  `);
  assert.equal(result, "winner\ndeleted\nreplacement");
  failsWith(
    `insert into public.reviews (store_id,user_id,rating,content)
      values (1,${owner},4,'duplicate')`,
    "23505",
  );
});

test("the index migration reuses an existing covering index", () => {
  const indexes = `select indexdef from pg_indexes
    where schemaname = 'public' and tablename = 'reviews' order by indexname`;
  const initial = sql(indexes);
  assert.match(
    initial,
    /reviews_store_rating_idx .*btree \(store_id, rating\)/,
  );
  sql(migration("202612300002_reviews_store_rating_index"));
  assert.equal(sql(indexes), initial);
});

test("stable invoker RPC only grants execution to the intended API roles", () => {
  assert.equal(
    sql(`
    select not p.prosecdef, p.provolatile,
      has_function_privilege('anon', p.oid, 'EXECUTE'),
      has_function_privilege('authenticated', p.oid, 'EXECUTE'),
      has_function_privilege('service_role', p.oid, 'EXECUTE')
    from pg_proc p where p.oid = '${rpc}(integer[])'::regprocedure;
  `),
    "t|s|t|t|f",
  );
  failsWith(`set role service_role; select * from ${rpc}(array[1]);`, "42501");
});

for (const role of ["anon", "authenticated"] as const) {
  test(`${role}: deduplicate public stores, count missing profiles, omit hidden and unknown stores`, () => {
    assert.equal(
      sql("select count(*) from public.profiles where id = md5('2')::uuid"),
      "0",
    );
    const data = summaries(role, [6, 1, 1, 3, 2, 999]);
    assert.deepEqual(data, [
      { store_id: 1, review_count: 3, avg_rating: 2.7 },
      { store_id: 2, review_count: 0, avg_rating: null },
      { store_id: 6, review_count: 1, avg_rating: 4.3 },
    ]);
    const mapped = mapStoreReviewSummaries({ data, error: null });
    assert.deepEqual(mapped?.get(2), { reviewCount: 0 });
    assert.equal(mapped?.has(3), false);
  });

  test(`${role}: aggregate all 1,001 and 10,001 ratings before the result limit`, () => {
    assert.deepEqual(summaries(role, [4, 5]), [
      { store_id: 4, review_count: 1001, avg_rating: 1.1 },
      { store_id: 5, review_count: 10001, avg_rating: 4.6 },
    ]);
  });

  test(`${role}: the app sends bounded RPC requests and maps real database rows`, async () => {
    const batches: number[][] = [];
    // Let supabase-js build and parse the HTTP messages. Replace only the
    // transport with docker exec so the test never needs a host port or URL.
    const client = createClient<Database>(
      "https://example.invalid",
      "test-key",
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
        global: {
          fetch: async (url, init) => {
            assert.equal(
              String(url),
              "https://example.invalid/rest/v1/rpc/get_store_review_summaries",
            );
            assert.equal(init?.method, "POST");
            const { p_store_ids: ids }: SummaryRpc["Args"] = JSON.parse(
              String(init.body),
            );
            assert.ok(ids.every(Number.isSafeInteger));
            batches.push(ids);
            return Response.json(summaries(role, ids));
          },
        },
      },
    );

    const ids = Array.from({ length: 101 }, (_, i) => i + 1);
    const result = await getStoreReviewSummaries(
      client,
      [...ids, 1, 101],
      new AbortController().signal,
    );
    assert.deepEqual(batches, [ids.slice(0, 100), [101]]);
    assert.equal(result.size, 100);
    assert.deepEqual(result.get(1), { reviewCount: 3, avgRating: 2.7 });
    assert.deepEqual(result.get(2), { reviewCount: 0 });
    assert.equal(result.has(3), false);
    assert.deepEqual(result.get(4), { reviewCount: 1001, avgRating: 1.1 });
    assert.deepEqual(result.get(5), { reviewCount: 10001, avgRating: 4.6 });
    assert.deepEqual(result.get(101), { reviewCount: 0 });
  });

  test(`${role}: failed reads propagate instead of returning an empty summary`, () => {
    failsWith(
      `begin; revoke select on public.reviews from ${role};
      set local role ${role}; select * from ${rpc}(array[1,2]);`,
      "42501",
    );
  });
}

test("publication is enforced even for a caller bypassing RLS", () => {
  assert.deepEqual(summaries("postgres", [3]), []);
});

test("both store and review visibility follow caller policies", () => {
  assert.equal(
    sql(`
    begin;
    create policy fewer_reviews on public.reviews as restrictive for select to anon using (rating > 1);
    create policy fewer_stores on public.stores as restrictive for select to anon using (id <> 2);
    set local role anon;
    select * from ${rpc}(array[1,2]);
    set local role authenticated;
    select * from ${rpc}(array[1,2]);
    rollback;
  `),
    "1|2|3.5\n1|3|2.7\n2|0|",
  );
});

test("invalid historical ratings are excluded without inventing a zero count", () => {
  assert.equal(
    sql(`
    begin;
    alter table public.reviews drop constraint reviews_rating_check;
    update public.reviews set rating = 0 where store_id = 1 and rating = 1;
    update public.reviews set rating = 6 where store_id = 6;
    set local role anon;
    select * from ${rpc}(array[1,6]);
    rollback;
  `),
    "1|2|3.5\n6||",
  );
});

test("empty and full batches work, invalid or oversized arrays fail", () => {
  assert.deepEqual(summaries("anon", []), []);
  assert.equal(
    summaries(
      "anon",
      Array.from({ length: 100 }, (_, i) => i + 1),
    ).length,
    99,
  );
  for (const ids of [
    "null",
    "array[1,null]",
    "array[0]",
    "array[-1]",
    "array[[1],[2]]",
    "array_fill(1, array[101])",
  ]) {
    failsWith(
      `set role anon; select * from ${rpc}(${ids}::integer[]);`,
      "22023",
    );
  }
});

test("favorite cards use only the caller's published rows, preserving hidden saves and other owners", () => {
  // The base favorites SELECT/DELETE policies are managed outside the migrations.
  // Model them only inside this disposable transaction.
  const a = sql("select md5('1')::uuid");
  const b = sql("select md5('2')::uuid");
  const visible = `
    select f.id, f.store_id
    from public.favorites f join public.stores s on s.id = f.store_id
    order by f.id desc`;
  const cards = `
    with page as (${visible} limit 2)
    select p.id, r.store_id, r.review_count, r.avg_rating
    from page p join ${rpc}(array(select store_id from page)) r on r.store_id = p.store_id
    order by p.id desc;`;

  assert.equal(
    sql(`
    begin;
    insert into public.favorites (id, user_id, store_id)
      values (10,'${a}',1), (11,'${a}',2), (12,'${a}',5), (13,'${a}',3), (14,'${b}',4);
    alter table public.favorites enable row level security;
    grant select, delete on public.favorites to authenticated;
    grant select on public.favorites to anon;
    create policy favorites_read on public.favorites for select to authenticated
      using (user_id = current_setting('test.favorite_owner')::uuid);
    create policy favorites_delete on public.favorites for delete to authenticated
      using (user_id = current_setting('test.favorite_owner')::uuid);
    set local role anon;
    select count(*) from public.favorites;
    set local role authenticated;
    set local test.favorite_owner = '${a}';
    ${cards}
    select * from (${visible}) v where id < 11;
    delete from public.favorites where id = 14 returning id;
    delete from public.favorites where id = 11 returning id;
    set local test.favorite_owner = '${b}';
    ${cards}
    reset role;
    select id from public.favorites order by id;
    rollback;
  `),
    [
      "0",
      "12|5|10001|4.6",
      "11|2|0|",
      "10|1",
      "11",
      "14|4|1001|1.1",
      "10",
      "12",
      "13",
      "14",
    ].join("\n"),
  );
});
