import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";

// Explicit integration command, not in tests/*.test.ts. The parent owns this
// disposable, network-none container and must supply its exact name. This suite
// creates/drops only its own fresh database and never contacts Supabase.
const container = process.env.REVIEW_TEST_CONTAINER;
if (!container || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(container)) {
  throw new Error(
    "Set REVIEW_TEST_CONTAINER to an isolated PostgreSQL container; integration tests do not skip.",
  );
}
const database = `review_moderation_qa_${process.pid}_${Date.now()}`;
const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_ADMIN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AUTHOR = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const REPORTER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const read = (file: string) =>
  readFileSync(`supabase/migrations/${file}`, "utf8").replace(/\r\n/g, "\n");
const isAdmin = read("202612130001_store_data_management.sql").match(
  /create function public\.is_admin\(\)[\s\S]*?\n\$\$;/,
)?.[0];
assert.ok(isAdmin);
const migration =
  read("202612260002_secure_review_moderation.sql") +
  read("202612260003_require_pending_review_reports.sql");

function psql(input: string, db = database) {
  const args = ["exec", "-i", container!, "psql", "-X", "-U", "postgres"];
  return spawnSync(
    "docker",
    [...args, "-d", db, "-qAt", "-v", "ON_ERROR_STOP=1"],
    { input, encoding: "utf8", timeout: 60000 },
  );
}

function sql(input: string, db?: string) {
  const result = psql(input, db);
  assert.equal(result.status, 0, `SQL failed:\n${result.stderr}`);
  return result.stdout.trim();
}

const as = (role: "anon" | "authenticated" | "service_role", user = "") =>
  `set request.jwt.claim.sub = '${user}'; set role ${role};`;
const remove = (id: number, admin: string) =>
  `select public.delete_review_as_admin(${id}, '${admin}');`;
const report = (user: string, columns = "", values = "") =>
  `insert into public.review_reports (user_id, review_id, reason${columns})
    values ('${user}', 1, 'spam'${values});`;
const dismiss = (reviewer: string) =>
  `with done as (update public.review_reports set status = 'dismissed', reviewed_by = '${reviewer}'
    where review_id = 1 and status = 'pending' returning 1) select count(*) from done;`;

function denied(input: string, expected: RegExp) {
  const result = psql(input);
  assert.notEqual(result.status, 0, "SQL unexpectedly succeeded");
  assert.match(result.stderr, expected);
}

// Production objects as they were before this migration.
const fixture = `
do $roles$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $roles$;
create schema auth;
create function auth.uid() returns uuid language sql stable as
  'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
create table public.profiles (id uuid primary key, is_admin boolean default false, role text);
create table public.reviews (id integer primary key, user_id uuid, content text not null);
create table public.review_reports (
  id serial primary key, user_id uuid, review_id integer references public.reviews(id) on delete cascade,
  reason text not null, status text default 'pending' check (status in ('pending', 'reviewed', 'dismissed')),
  reviewed_at timestamptz, reviewed_by uuid, unique (user_id, review_id));
alter table public.reviews enable row level security;
alter table public.review_reports enable row level security;
create policy "Enable read access for all users" on public.reviews for select using (true);
create policy "Users can create reports" on public.review_reports for insert with check (auth.uid() = user_id);
create policy "Users can view own reports" on public.review_reports for select using (auth.uid() = user_id);
grant usage on schema public, auth to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
${isAdmin}
create function public.delete_review_as_admin(review_id integer, admin_user_id uuid) returns void
language plpgsql security definer as $$ begin
  if not exists (select 1 from profiles where id = admin_user_id and (is_admin = true or role = 'admin')) then
    raise exception 'Unauthorized: Admin privileges required';
  end if;
  delete from reviews where id = review_id;
end; $$;
grant execute on function public.delete_review_as_admin(integer, uuid) to anon, authenticated, service_role;
insert into public.profiles values
  ('${ADMIN}', true, 'admin'), ('${OTHER_ADMIN}', true, 'admin'), ('${AUTHOR}', false, 'user'), ('${REPORTER}', false, null);
insert into public.reviews values (1, '${AUTHOR}', 'reported'), (2, '${AUTHOR}', 'other');
insert into public.review_reports (user_id, review_id, reason, status) values ('${REPORTER}', 1, 'spam', 'pending');
`;

before(() => {
  const network = spawnSync(
    "docker",
    ["inspect", "--format", "{{.HostConfig.NetworkMode}}", container],
    { encoding: "utf8" },
  );
  assert.equal(network.stdout.trim(), "none", "Container needs --network none");
  sql(`create database ${database};`, "postgres");
  sql(fixture);
  // The defects this migration fixes, reproduced and rolled back.
  assert.equal(
    sql(`begin; ${as("anon")} ${remove(2, ADMIN)} reset role;
      select 'left=' || count(*) from public.reviews; rollback;`),
    "left=1",
  );
  assert.equal(sql(as("authenticated", ADMIN) + dismiss(ADMIN)), "0");
  sql(
    `begin; ${as("authenticated", AUTHOR)}
      ${report(AUTHOR, ", status, reviewed_by", `, 'reviewed', '${ADMIN}'`)} rollback;`,
  );
  sql(migration);
});
after(() => {
  sql(`drop database if exists ${database} with (force);`, "postgres");
});

test("only a signed-in administrator can delete a review", () => {
  denied(as("anon") + remove(2, ADMIN), /permission denied for function/);
  denied(as("service_role") + remove(2, ADMIN), /permission denied/);
  denied(as("authenticated") + remove(2, ADMIN), /administrator only/);
  for (const user of [AUTHOR, REPORTER]) {
    denied(as("authenticated", user) + remove(2, ADMIN), /administrator only/);
    denied(as("authenticated", user) + remove(2, user), /administrator only/);
  }
  denied(
    as("authenticated", ADMIN) + remove(2, OTHER_ADMIN),
    /administrator only/,
  );
  denied(as("authenticated", ADMIN) + remove(99, ADMIN), /Review not found/);
  assert.equal(sql("select count(*) from public.reviews;"), "2");
  sql(as("authenticated", ADMIN) + remove(2, ADMIN));
  assert.equal(sql("select id from public.reviews;"), "1");
});

test("administrators see and process reports, other users only see their own", () => {
  const count = "select count(*) from public.review_reports;";
  assert.equal(sql(as("anon") + count), "0");
  assert.equal(sql(as("authenticated", AUTHOR) + count), "0");
  assert.equal(sql(as("authenticated", REPORTER) + count), "1");
  assert.equal(sql(as("authenticated", REPORTER) + dismiss(REPORTER)), "0");
  assert.equal(sql(as("anon") + dismiss(ADMIN)), "0");

  assert.equal(sql(as("authenticated", ADMIN) + count), "1");
  denied(
    as("authenticated", ADMIN) + dismiss(OTHER_ADMIN),
    /row-level security/,
  );
  assert.equal(sql(as("authenticated", ADMIN) + dismiss(ADMIN)), "1");
  assert.equal(
    sql("select status || ':' || reviewed_by from public.review_reports;"),
    `dismissed:${ADMIN}`,
  );
});

test("new reports always wait for moderation", () => {
  const forged: [string, string][] = [
    [", status", ", 'reviewed'"],
    [", status", ", 'dismissed'"],
    [", status", ", null"],
    [", reviewed_by", `, '${ADMIN}'`],
    [", reviewed_at", ", now()"],
  ];
  for (const [columns, values] of forged) {
    denied(
      as("authenticated", AUTHOR) + report(AUTHOR, columns, values),
      /row-level security/,
    );
  }
  denied(
    as("authenticated", AUTHOR) + report(OTHER_ADMIN),
    /row-level security/,
  );
  denied(as("anon") + report(AUTHOR), /row-level security/);
  sql(as("authenticated", AUTHOR) + report(AUTHOR, ", status", ", 'pending'"));
  assert.equal(
    sql(
      `select status from public.review_reports where user_id = '${AUTHOR}';`,
    ),
    "pending",
  );
});
