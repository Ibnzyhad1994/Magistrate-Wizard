// @live-db  opens a real Supabase connection: `npm test` skips it, `npm run test:live` includes it
/**
 * An administrator cannot use the court-assignment and hand-over RPCs on
 * themselves (0234), on a real database, inside one transaction that is
 * rolled back.
 *
 *   H-F3  transfer_judgment_ownership accepted the calling administrator as
 *         the new owner. An administrator who seated themselves acting at a
 *         court the owner sat at (allowed, 0110) could take any judgment
 *         and read it, which ADR 0011 rules out ("the administrator never
 *         sees the judgment").
 *         - the self-transfer is refused and the administrator still sees
 *           nothing; a transfer to a magistrate of the court still works.
 *   H-F4  admin_seat_magistrate_at_court had no 0110 rule: an administrator
 *         could seat themselves as a court's primary (regular) magistrate,
 *         replacing the sitting one, with no second approver.
 *         admin_assign_magistrate_court did not check the person's role, so
 *         a clerk could be seated as a magistrate.
 *         - seating themselves as primary is refused, as acting it is not;
 *           seating another magistrate as primary still works;
 *         - seating a clerk through admin_assign_magistrate_court is refused.
 *
 * Needs `psql` and the local stack (`npm run db:start`); nothing persists.
 *
 *   npm run test:admin-self-dealing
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
const people = { A: id(), M: id(), O: id(), K: id() };
const { A, M, O, K } = people;
const district = id();
const C = id();
const C3 = id();
const J = id();
const as = (sub, extra = {}) =>
  `set local request.jwt.claims = '${JSON.stringify({ sub, role: "authenticated", ...extra })}';`;
const asAdmin = as(A, { aal: "aal2" });

const users = Object.entries(people)
  .map(
    ([name, uid]) => `('00000000-0000-0000-0000-000000000000', '${uid}', 'authenticated',
  'authenticated', 'hf34-${name.toLowerCase()}-${tag}@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{"full_name":"HF34 ${name}"}', now(), now(),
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
update public.profiles set role = 'admin' where id = '${A}';
update public.profiles set role = 'magistrate' where id in ('${M}', '${O}');
update public.profiles set role = 'clerk' where id = '${K}';
insert into public.magisterial_districts (id, name) values ('${district}', 'HF34 District ${tag}');
insert into public.courts (id, name, jurisdiction, district_id, is_active)
values ('${C}', 'HF34 Court ${tag}', 'Test', '${district}', true),
       ('${C3}', 'HF34 Empty Court ${tag}', 'Test', '${district}', true);
insert into public.magistrate_courts (profile_id, court_id, assignment_type)
values ('${M}', '${C}', 'regular'), ('${O}', '${C}', 'acting');

${as(M)}
insert into public.judgments (id, title, content_text)
values ('${J}', 'HF3 private judgment', 'HF3 private body');

-- ---------- H-F3: the administrator as the new owner ----------
${asAdmin}
set local role authenticated;
\\echo @@self_seat_acting
select pg_temp.outcome($q$select public.admin_assign_magistrate_court('${A}', '${C}', 'acting')$q$);
\\echo @@self_transfer
select pg_temp.outcome($q$select public.transfer_judgment_ownership('${J}', '${A}', '${C}', 'HF3 take')$q$);
\\echo @@admin_reads
select count(*) from public.judgments where id = '${J}';
\\echo @@transfer_to_bench
select pg_temp.outcome($q$select public.transfer_judgment_ownership('${J}', '${O}', '${C}', 'HF3 hand-over')$q$);
reset role;
\\echo @@owner
select owner_id from public.judgments where id = '${J}';

-- ---------- H-F4: seating themselves, and seating a clerk ----------
${asAdmin}
set local role authenticated;
\\echo @@self_seat_primary
select pg_temp.outcome($q$select public.admin_seat_magistrate_at_court('${A}', '${C3}', 'regular')$q$);
\\echo @@self_seat_acting_c3
select pg_temp.outcome($q$select public.admin_seat_magistrate_at_court('${A}', '${C3}', 'acting')$q$);
\\echo @@seat_other_primary
select pg_temp.outcome($q$select public.admin_seat_magistrate_at_court('${O}', '${C3}', 'regular')$q$);
\\echo @@assign_clerk
select pg_temp.outcome($q$select public.admin_assign_magistrate_court('${K}', '${C3}', 'acting')$q$);
reset role;
\\echo @@c3_seats
select coalesce(json_agg(json_build_object('who', case profile_id
    when '${A}' then 'A' when '${O}' then 'O' when '${K}' then 'K' else 'other' end,
  'type', assignment_type) order by assignment_type, profile_id), '[]')
from public.magistrate_courts where court_id = '${C3}' and ended_at is null;
rollback;
`;

try {
  const out = sections(runSql(script, "test-admin-self-dealing"));

  check(
    "H-F3 an administrator may still seat themselves acting (0110)",
    out.self_seat_acting,
    "ok",
  );
  check(
    "H-F3 an administrator cannot transfer a judgment to themselves",
    out.self_transfer,
    "42501",
  );
  check("H-F3 so the administrator still cannot read it", out.admin_reads, "0");
  check("H-F3 a transfer to a magistrate of the court still works", out.transfer_to_bench, "ok");
  check("H-F3 the magistrate owns it", out.owner, O);

  check(
    "H-F4 an administrator cannot seat themselves as a court's primary magistrate",
    out.self_seat_primary,
    "P0001",
  );
  check("H-F4 they may still seat themselves acting", out.self_seat_acting_c3, "ok");
  check("H-F4 seating another magistrate as primary still works", out.seat_other_primary, "ok");
  check("H-F4 a clerk cannot be seated as a magistrate", out.assign_clerk, "P0001");
  check(
    "H-F4 the court's sittings are the administrator acting and the magistrate",
    JSON.parse(out.c3_seats),
    [
      { who: "A", type: "acting" },
      { who: "O", type: "regular" },
    ],
  );
} catch (error) {
  console.error(error.message);
  failures += 1;
}

console.log(
  failures > 0 ? `\n${failures} failure(s).` : "\nAll administrator self-dealing tests passed.",
);
process.exit(failures > 0 ? 1 : 0);
