// @live-db  opens a real Supabase connection: `npm test` skips it, `npm run test:live` includes it
/**
 * SECURITY DEFINER RPCs check who is calling before they answer (0235), on
 * a real database, inside one transaction that is rolled back.
 *
 *   H-F5  download_my_data checked only auth.uid(), so a deactivated
 *         account's unexpired token still exported everything the account
 *         wrote, after every table had locked it out (ADR 0010).
 *         - a deactivated account is refused; an active one still exports.
 *   H-F6  decide_clerk_access_request, relinquish_magistrate_court and
 *         revoke_clerk_court_access returned an already decided or ended
 *         row to any caller before checking who was asking: a clerk's
 *         staff ID, note and rejection reason, or another person's court
 *         assignment.
 *         - a magistrate of another court is refused all three;
 *         - the assignment's own magistrate still gets their ended row.
 *   H-F7  enforce_rpc_rate_limit took the limit and window from its
 *         caller, so enforce_rpc_rate_limit('global_search', 1000000, 1)
 *         deleted the caller's current bucket and reset their limit.
 *         - only the limits the wrappers use are accepted.
 *
 * Needs `psql` and the local stack (`npm run db:start`); nothing persists.
 *
 *   npm run test:definer-caller-checks
 */
import { randomUUID } from "node:crypto";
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

const tag = randomUUID().slice(0, 8);
const id = () => randomUUID();
const people = { M: id(), Q: id(), X: id(), K: id() };
const { M, Q, X, K } = people;
const district = id();
const C = id();
const D = id();
const E = id();
const REQ = id();
const MD = id();
const KC = id();
const as = (sub) =>
  `set local request.jwt.claims = '${JSON.stringify({ sub, role: "authenticated" })}';`;

const users = Object.entries(people)
  .map(
    ([name, uid]) => `('00000000-0000-0000-0000-000000000000', '${uid}', 'authenticated',
  'authenticated', 'hf57-${name.toLowerCase()}-${tag}@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{"full_name":"HF57 ${name}"}', now(), now(),
  '', '', '', '')`,
  )
  .join(",\n");

const script = `begin;
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$f$;

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token)
values ${users};
update public.profiles set role = 'magistrate' where id in ('${M}', '${Q}', '${X}');
update public.profiles set role = 'clerk' where id = '${K}';
insert into public.magisterial_districts (id, name) values ('${district}', 'HF57 District ${tag}');
insert into public.courts (id, name, jurisdiction, district_id, is_active)
values ('${C}', 'HF57 Court ${tag}', 'Test', '${district}', true),
       ('${D}', 'HF57 Other Court ${tag}', 'Test', '${district}', true),
       ('${E}', 'HF57 Former Court ${tag}', 'Test', '${district}', true);
insert into public.magistrate_courts (profile_id, court_id, assignment_type)
values ('${M}', '${C}', 'regular'), ('${Q}', '${C}', 'acting'), ('${X}', '${D}', 'regular');
insert into public.magistrate_courts (id, profile_id, court_id, assignment_type)
values ('${MD}', '${M}', '${E}', 'acting');
update public.magistrate_courts set ended_at = now() where id = '${MD}';
insert into public.clerk_courts (id, profile_id, court_id, approved_by)
values ('${KC}', '${K}', '${C}', '${M}');
update public.clerk_courts set ended_at = now() where id = '${KC}';
insert into public.clerk_access_requests (id, profile_id, court_id, staff_id, note, status,
  reviewed_at, reviewed_by, rejection_reason)
values ('${REQ}', '${K}', '${C}', 'HF6-STAFF', 'HF6 note', 'rejected', now(), '${M}', 'HF6 reason');

${as(Q)}
insert into public.judgments (title, content_text) values ('HF5 judgment', 'HF5 body');
update public.profiles set is_active = false where id = '${Q}';

-- ---------- H-F5: the export ----------
${as(Q)}
set local role authenticated;
\\echo @@export_deactivated
select pg_temp.outcome($q$select public.download_my_data()$q$);
reset role;
${as(M)}
set local role authenticated;
\\echo @@export_active
select pg_temp.outcome($q$select public.download_my_data()$q$);
reset role;

-- ---------- H-F6: decided and ended rows, asked by someone else ----------
${as(X)}
set local role authenticated;
\\echo @@decide_other
select pg_temp.outcome($q$select public.decide_clerk_access_request('${REQ}', 'approved')$q$);
\\echo @@relinquish_other
select pg_temp.outcome($q$select public.relinquish_magistrate_court('${MD}')$q$);
\\echo @@revoke_other
select pg_temp.outcome($q$select public.revoke_clerk_court_access('${KC}')$q$);
reset role;
${as(M)}
set local role authenticated;
\\echo @@relinquish_own
select (public.relinquish_magistrate_court('${MD}')).ended_at is not null;
reset role;
\\echo @@request_unchanged
select status || '/' || rejection_reason from public.clerk_access_requests where id = '${REQ}';

-- ---------- H-F7: the rate limit's own arguments ----------
${as(M)}
set local role authenticated;
\\echo @@rate_reset
select pg_temp.outcome($q$select public.enforce_rpc_rate_limit('global_search', 1000000, 1)$q$);
\\echo @@rate_search
select pg_temp.outcome($q$select public.enforce_rpc_rate_limit('global_search', 60, 60)$q$);
\\echo @@rate_download
select pg_temp.outcome($q$select public.enforce_rpc_rate_limit('download_my_data', 5, 60)$q$);
reset role;
rollback;
`;

try {
  const out = sections(runSql(script, "test-definer-caller-checks"));

  check("H-F5 a deactivated account cannot export its data", out.export_deactivated, "42501");
  check("H-F5 an active account still can", out.export_active, "ok");

  check(
    "H-F6 another court's magistrate gets nothing back for a decided clerk request",
    out.decide_other,
    "P0001",
  );
  check("H-F6 nor for someone else's ended court assignment", out.relinquish_other, "P0001");
  check(
    "H-F6 nor for an ended clerk assignment at a court they do not run",
    out.revoke_other,
    "P0001",
  );
  check("H-F6 the assignment's own magistrate still gets their ended row", out.relinquish_own, "t");
  check("H-F6 the decided request is unchanged", out.request_unchanged, "rejected/HF6 reason");

  check("H-F7 a caller cannot choose their own rate limit window", out.rate_reset, "P0001");
  check("H-F7 the search wrappers' limit is accepted", out.rate_search, "ok");
  check("H-F7 the export's limit is accepted", out.rate_download, "ok");
} catch (error) {
  console.error(error.message);
  failures += 1;
}

console.log(
  failures > 0 ? `\n${failures} failure(s).` : "\nAll definer caller-check tests passed.",
);
process.exit(failures > 0 ? 1 : 0);
