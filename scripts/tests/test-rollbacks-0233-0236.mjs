// @live-db  opens a real Supabase connection: `npm test` skips it, `npm run test:live` includes it
/**
 * supabase/rollbacks/0233 to 0236 undo their migrations exactly, on a real
 * database, inside one transaction that is rolled back.
 *
 *   - each file alone, and all four together, put every function and trigger
 *     the migrations touched back to its 0232 state: definition, owner,
 *     grants and comment. No other public function or trigger changes;
 *   - applying the four migrations again brings the 0236 state back;
 *   - the refusal 0234 added (an administrator transferring a judgment to
 *     themselves) is there before, gone after, and there again;
 *   - the comparison can fail: a changed body, an extra grant and a changed
 *     comment, planted after a rollback and then undone, are all reported.
 *
 * The 0232 state never comes from the rollback files. It is replayed from
 * the migrations up to 0232: the live functions are renamed out of the way,
 * then every create, grant, revoke and comment for them runs again, in order.
 *
 * Locks: only 0233 locks a table (comments, for its trigger), until the next
 * rollback, well under a second. The live scripts run one after another
 * (run-all.mjs, one job); against anything else, lock_timeout stops this
 * script rather than let it wait.
 *
 * Needs `psql` and the local stack (`npm run db:start`); nothing persists.
 *
 *   npm run test:rollbacks-0233-0236
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { runSql, sections } from "../test-support/psql.mjs";

let failures = 0;
function check(label, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"} - ${label}`);
  if (!pass) {
    console.log("  expected:", JSON.stringify(expected));
    console.log("  actual:  ", JSON.stringify(actual));
    failures += 1;
  }
}

// ---------- the migrations and rollbacks, as files ----------
const MIGRATIONS = new URL("../../supabase/migrations/", import.meta.url);
const ROLLBACKS = new URL("../../supabase/rollbacks/", import.meta.url);

/** The statements of a SQL file, without the comments between them. */
function statements(sql) {
  const token = /(--[^\n]*|\/\*[\s\S]*?\*\/)|'(?:[^']|'')*'|"[^"]*"|(\$\w*\$)[\s\S]*?\2|(;)|[^;]/g;
  const found = [];
  let text = "";
  for (const [part, comment, , end] of sql.matchAll(token)) {
    if (comment) continue;
    if (!end) {
      text += part;
      continue;
    }
    found.push(text.trim());
    text = "";
  }
  return [...found, text.trim()].filter(Boolean);
}

const migrations = readdirSync(MIGRATIONS)
  .filter((name) => /^\d{4}_.*\.sql$/.test(name))
  .sort()
  .map((name) => {
    const sql = readFileSync(new URL(name, MIGRATIONS), "utf8");
    return { name, version: name.slice(0, 4), sql, statements: statements(sql) };
  });
const upTo0232 = migrations.filter((m) => m.version <= "0232").flatMap((m) => m.statements);

const CREATE_FUNCTION = /^create or replace function public\.(\w+)\s*\(/i;
const CREATE_TRIGGER = /^create trigger (\w+)[^;]*? on public\.(\w+)/i;
const undone = migrations
  .filter((m) => m.version >= "0233" && m.version <= "0236")
  .map((m) => ({
    ...m,
    rollback: readFileSync(new URL(m.name, ROLLBACKS), "utf8"),
    functions: m.statements.flatMap((s) => CREATE_FUNCTION.exec(s)?.[1] ?? []),
    triggers: m.statements.flatMap((s) => {
      const [, trigger, table] = CREATE_TRIGGER.exec(s) ?? [];
      return trigger ? [`trigger ${table}.${trigger}`] : [];
    }),
  }));
const functions = undone.flatMap((m) => m.functions);

/** Statements that define, grant, revoke or comment on the named function. */
const about = (list, name) => {
  const direct = new RegExp(`^(?!do\\b)[^$']*\\bfunction\\s+public\\.${name}\\s*\\(`, "i");
  const inBlock = new RegExp(`^do\\b[\\s\\S]*'${name}'`, "i");
  return list.filter((s) => direct.test(s) || inBlock.test(s));
};
const isNew = (name) => about(upTo0232, name).length === 0;
const replaced = functions.filter((name) => !isNew(name));
const replay = upTo0232.filter((s) => replaced.some((name) => about([s], name).length));

// ---------- the database ----------
const [A, M, C, J, district] = Array.from({ length: 5 }, () => randomUUID());
const tag = A.slice(0, 8);
const as = (sub, extra = {}) =>
  `set local request.jwt.claims = '${JSON.stringify({ sub, role: "authenticated", ...extra })}';`;
const user = (uid, name) => `('00000000-0000-0000-0000-000000000000', '${uid}', 'authenticated',
  'authenticated', 'rb-${name}-${tag}@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{"full_name":"RB ${name}"}', now(), now(),
  '', '', '', '')`;

const snapshot = (label) => `\\echo @@${label}\nselect pg_temp.snapshot();\n`;
const selfTransfer = (label) => `savepoint attempt;
${as(A, { aal: "aal2" })}
set local role authenticated;
\\echo @@${label}
select pg_temp.outcome($q$select public.transfer_judgment_ownership('${J}', '${A}', '${C}', 'RB take')$q$);
rollback to savepoint attempt;
`;

const script = `create function pg_temp.snapshot() returns text language sql as $f$
  select json_object_agg(key, state)::text from (
    select format('function %s(%s)', p.proname, pg_get_function_identity_arguments(p.oid)) as key,
      json_build_object(
        'definition', pg_get_functiondef(p.oid),
        'owner', p.proowner::regrole::text,
        'grants', (
          select json_agg(g order by g) from (
            select format('%s to %s by %s%s', x.privilege_type,
              case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end,
              x.grantor::regrole, case when x.is_grantable then ' with grant option' end) as g
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
          ) grants
        ),
        'comment', obj_description(p.oid, 'pg_proc')
      ) as state
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prokind <> 'a'
    union all
    select format('trigger %s.%s', c.relname, t.tgname),
      json_build_object(
        'definition', pg_get_triggerdef(t.oid),
        'enabled', t.tgenabled,
        'comment', obj_description(t.oid, 'pg_trigger')
      )
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
  ) objects;
$f$;
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlerrm;
end;
$f$;

begin;
set local lock_timeout = '10s';
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token)
values ${user(A, "a")}, ${user(M, "m")};
update public.profiles set role = 'admin' where id = '${A}';
update public.profiles set role = 'magistrate' where id = '${M}';
insert into public.magisterial_districts (id, name) values ('${district}', 'RB District ${tag}');
insert into public.courts (id, name, jurisdiction, district_id, is_active)
values ('${C}', 'RB Court ${tag}', 'Test', '${district}', true);
insert into public.magistrate_courts (profile_id, court_id, assignment_type)
values ('${M}', '${C}', 'regular'), ('${A}', '${C}', 'acting');
${as(M)}
insert into public.judgments (id, title, content_text)
values ('${J}', 'RB private judgment', 'RB private body');

${snapshot("at_0236")}
${selfTransfer("transfer_at_0236")}

-- The 0232 state, from the migrations up to 0232.
savepoint reference;
${replaced.map((name) => `alter function public.${name} rename to ${name}__0236;`).join("\n")}
${replay.map((s) => `${s};`).join("\n")}
${snapshot("reference")}
rollback to savepoint reference;

-- Each rollback alone.
${undone
  .map(
    (m) => `savepoint alone;
${m.rollback}
${snapshot(`alone_${m.version}`)}
rollback to savepoint alone;`,
  )
  .join("\n")}

-- The 0235 rollback with three faults planted after it, all undone below.
savepoint planted;
${undone.find((m) => m.version === "0235").rollback}
create or replace function public.enforce_rpc_rate_limit(
  p_rpc text, p_max integer, p_window_seconds integer
) returns void language plpgsql security definer set search_path = public as $$ begin end; $$;
grant execute on function public.relinquish_magistrate_court(uuid, text) to anon;
comment on function public.revoke_clerk_court_access(uuid, text) is 'planted';
${snapshot("planted")}
rollback to savepoint planted;

-- All four, newest first, then the migrations again.
${undone
  .map((m) => m.rollback)
  .reverse()
  .join("\n")}
${snapshot("rolled_back")}
${selfTransfer("transfer_rolled_back")}
${undone.map((m) => m.sql).join("\n")}
${snapshot("applied_again")}
${selfTransfer("transfer_applied_again")}
rollback;
${snapshot("afterwards")}
`;

/** What differs between two snapshots, one line per object and property. */
function differences(actual, expected) {
  return [...new Set([...Object.keys(actual), ...Object.keys(expected)])].sort().flatMap((key) => {
    if (!actual[key]) return [`${key} is missing`];
    if (!expected[key]) return [`${key} should not exist`];
    return Object.keys(expected[key])
      .filter((p) => JSON.stringify(actual[key][p]) !== JSON.stringify(expected[key][p]))
      .map((p) => `${key}: ${p} differs`);
  });
}

const isFunction = (key, name) => key.startsWith(`function ${name}(`);

try {
  // ---------- what the files say ----------
  check(
    "0233 to 0236 are the four migrations under test",
    undone.map((m) => m.version),
    ["0233", "0234", "0235", "0236"],
  );
  check(
    "the migrations only create functions, comment on them and create triggers",
    undone
      .flatMap((m) => m.statements)
      .filter(
        (s) =>
          !CREATE_FUNCTION.test(s) && !CREATE_TRIGGER.test(s) && !/^comment on function /i.test(s),
      ),
    [],
  );
  check(
    "the rollbacks only create or drop functions and drop triggers, so they change no rows",
    undone
      .flatMap((m) => statements(m.rollback))
      .filter((s) => !CREATE_FUNCTION.test(s) && !/^drop (function|trigger) /i.test(s)),
    [],
  );
  check("only comments_guard is new since 0232", functions.filter(isNew), ["comments_guard"]);
  check(
    "no later migration redefines a function these rollbacks restore (if one does, retire that rollback: it would undo the later change too)",
    migrations
      .filter((m) => m.version > "0236")
      .filter((m) => functions.some((name) => about(m.statements, name).length))
      .map((m) => m.name),
    [],
  );

  // ---------- what the database says ----------
  const out = sections(runSql(script, "test-rollbacks-0233-0236"));
  const at0236 = JSON.parse(out.at_0236);
  const reference = JSON.parse(out.reference);

  /** The 0236 state with these migrations' objects as they were at 0232. */
  const without = (list) => {
    const names = list.flatMap((m) => m.functions);
    const triggers = list.flatMap((m) => m.triggers);
    const touched = (key) => triggers.includes(key) || names.some((name) => isFunction(key, name));
    const old = (key) => names.some((name) => !isNew(name) && isFunction(key, name));
    return Object.fromEntries([
      ...Object.entries(at0236).filter(([key]) => !touched(key)),
      ...Object.entries(reference).filter(([key]) => old(key)),
    ]);
  };

  check(
    "the 0232 state differs from 0236 in exactly what the migrations touched",
    differences(at0236, without(undone)),
    [
      "function admin_assign_magistrate_court(p_profile_id uuid, p_court_id uuid, p_assignment_type text): definition differs",
      "function admin_seat_magistrate_at_court(p_profile_id uuid, p_court_id uuid, p_assignment_type text, p_if_occupied text, p_reason text): definition differs",
      "function can_attach_preview_derivative(p_source_document_id uuid, p_entity_type text, p_entity_id uuid): definition differs",
      "function comments_guard() should not exist",
      "function decide_clerk_access_request(p_request_id uuid, p_decision clerk_access_decision, p_rejection_reason text): definition differs",
      "function download_my_data(): definition differs",
      "function enforce_rpc_rate_limit(p_rpc text, p_max integer, p_window_seconds integer): definition differs",
      "function relinquish_magistrate_court(p_assignment_id uuid, p_reason text): definition differs",
      "function revoke_clerk_court_access(p_assignment_id uuid, p_reason text): definition differs",
      "function transfer_judgment_ownership(p_judgment_id uuid, p_to_profile_id uuid, p_court_id uuid, p_reason text): definition differs",
      "trigger comments.comments_guard_trigger should not exist",
    ],
  );
  for (const m of undone) {
    check(
      `the ${m.version} rollback alone restores its own objects and moves nothing else`,
      differences(JSON.parse(out[`alone_${m.version}`]), without([m])),
      [],
    );
  }
  check(
    "the comparison reports exactly the three faults planted after the 0235 rollback",
    differences(JSON.parse(out.planted), without(undone.filter((m) => m.version === "0235"))),
    [
      "function enforce_rpc_rate_limit(p_rpc text, p_max integer, p_window_seconds integer): definition differs",
      "function relinquish_magistrate_court(p_assignment_id uuid, p_reason text): grants differs",
      "function revoke_clerk_court_access(p_assignment_id uuid, p_reason text): comment differs",
    ],
  );
  check(
    `all four rollbacks restore the 0232 state (${Object.keys(at0236).length} public functions and triggers compared)`,
    differences(JSON.parse(out.rolled_back), without(undone)),
    [],
  );
  check(
    "applying the four migrations again restores the 0236 state",
    differences(JSON.parse(out.applied_again), at0236),
    [],
  );
  check(
    "nothing of this test is left in the database",
    differences(JSON.parse(out.afterwards), at0236),
    [],
  );

  const refusal = "An administrator cannot transfer a judgment to themselves";
  check("0234's refusal is there at 0236", out.transfer_at_0236, refusal);
  check("0234's refusal is gone after the rollback", out.transfer_rolled_back, "ok");
  check("0234's refusal is back when 0234 is applied again", out.transfer_applied_again, refusal);
} catch (error) {
  console.error(error.message);
  failures += 1;
}

console.log(failures > 0 ? `\n${failures} failure(s).` : "\nAll rollback tests passed.");
process.exit(failures > 0 ? 1 : 0);
