// @live-db  opens a real Supabase connection: `npm test` skips it, `npm run test:live` includes it
/**
 * An administrator can still repair other people's accounts, courts and
 * hand-overs after the 0233-0236 hardening, on a real database, inside one
 * transaction that is rolled back.
 *
 * Every administrator repair path the app uses (src/hooks/admin, the
 * court-assignment and hand-over hooks), plus the RPCs and RLS policies
 * behind them, as a signed-in administrator with MFA (aal2):
 *   courts   seat a magistrate as primary at an empty court; replace a
 *            signed-in primary; co-sit beside one (seated acting); seat
 *            themselves acting (Settings); move an assignment to another
 *            court; end someone's assignment, and get the ended row back;
 *            flag a sitting to review clerk requests;
 *   people   approve a magistrate's court request; approve a clerk's
 *            access request, and get the decided row back; revoke a
 *            clerk's court access, and get the ended row back; return an
 *            unassigned magistrate to the request step; correct an account
 *            type (magistrate to clerk); deactivate and reactivate an
 *            account;
 *   hand-over  the relinquish pre-flight; transfer a judgment to a
 *            magistrate of the court;
 *   comments edit and delete a comment on a case (moderation);
 *   sight    read the people, assignments, requests and audit rows those
 *            screens list, a case comment, and attach a preview to a case
 *            document; export their own data.
 *
 * Needs `psql` and the local stack (`npm run db:start`); nothing persists.
 *
 *   npm run test:admin-repair-paths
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
const people = {
  A: id(),
  M1: id(),
  M2: id(),
  M3: id(),
  M4: id(),
  W: id(),
  U: id(),
  V: id(),
  X: id(),
  K: id(),
};
const { A, M1, M2, M3, M4, W, U, V, X, K } = people;
const district = id();
const [C1, C2, C3, C4, C5, C6] = [id(), id(), id(), id(), id(), id()];
const [M1C1, XC6] = [id(), id()];
const [WREQ, UREQ, KREQ] = [id(), id(), id()];
const [J, KASE, CMT, DOC] = [id(), id(), id(), id()];
const as = (sub, extra = {}) =>
  `set local request.jwt.claims = '${JSON.stringify({ sub, role: "authenticated", ...extra })}';`;
const asAdmin = as(A, { aal: "aal2" });
const run = (label, sql) => `\\echo @@${label}
select pg_temp.outcome($q$${sql}$q$);`;

const users = Object.entries(people)
  .map(
    ([name, uid]) => `('00000000-0000-0000-0000-000000000000', '${uid}', 'authenticated',
  'authenticated', 'repair-${name.toLowerCase()}-${tag}@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{"full_name":"Repair ${name}"}', now(), now(),
  '', '', '', '')`,
  )
  .join(",\n");

// The rows the repair screens list, counted once as the administrator and
// once as the table owner (no RLS): the administrator must see every one.
const SIGHT = `select json_build_object(
  'profiles', (select count(*) from public.profiles where id in (${Object.values(people)
    .map((uid) => `'${uid}'`)
    .join(", ")})),
  'magistrate_courts', (select count(*) from public.magistrate_courts
    where court_id in ('${C1}', '${C2}', '${C3}', '${C4}', '${C5}', '${C6}')),
  'clerk_courts', (select count(*) from public.clerk_courts where profile_id = '${K}'),
  'clerk_requests', (select count(*) from public.clerk_access_requests where id = '${KREQ}'),
  'court_requests', (select count(*) from public.magistrate_court_requests where id in ('${WREQ}', '${UREQ}')),
  'audit_rows', (select count(*) from public.audit_log where record_id in ('${M1C1}', '${XC6}', '${KREQ}')),
  'case_comment', (select count(*) from public.comments where id = '${CMT}'),
  'case_document', (select count(*) from public.documents where id = '${DOC}'),
  'preview_on_case_document', public.can_attach_preview_derivative('${DOC}', 'case', '${KASE}'));`;

const script = `begin;
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate || ': ' || sqlerrm;
end;
$f$;

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token)
values ${users};
update public.profiles set role = 'admin' where id = '${A}';
update public.profiles set role = 'magistrate'
  where id in ('${M1}', '${M2}', '${M3}', '${M4}', '${W}', '${U}', '${V}', '${X}');
update public.profiles set role = 'clerk' where id = '${K}';
insert into public.magisterial_districts (id, name) values ('${district}', 'Repair District ${tag}');
insert into public.courts (id, name, jurisdiction, district_id, is_active)
values ('${C1}', 'Repair Court 1 ${tag}', 'Test', '${district}', true),
       ('${C2}', 'Repair Court 2 ${tag}', 'Test', '${district}', true),
       ('${C3}', 'Repair Court 3 ${tag}', 'Test', '${district}', true),
       ('${C4}', 'Repair Court 4 ${tag}', 'Test', '${district}', true),
       ('${C5}', 'Repair Court 5 ${tag}', 'Test', '${district}', true),
       ('${C6}', 'Repair Court 6 ${tag}', 'Test', '${district}', true);

-- M1 and M3 have signed in, so a primary seat of theirs occupies its court.
insert into public.auth_event_log (event_type, actor_id, email)
values ('login_success', '${M1}', 'repair-m1-${tag}@example.test'),
       ('login_success', '${M3}', 'repair-m3-${tag}@example.test');
insert into public.magistrate_courts (id, profile_id, court_id, assignment_type)
values ('${M1C1}', '${M1}', '${C1}', 'regular'), ('${XC6}', '${X}', '${C6}', 'acting');
insert into public.magistrate_court_requests (id, profile_id, court_id)
values ('${WREQ}', '${W}', '${C4}'), ('${UREQ}', '${U}', '${C5}');
insert into public.clerk_access_requests (id, profile_id, court_id, staff_id, note)
values ('${KREQ}', '${K}', '${C1}', 'REPAIR-STAFF', 'Repair note');

-- M1's judgment, pinned nowhere, and a comment on a case at C1.
${as(M1)}
insert into public.judgments (id, title, content_text) values ('${J}', 'Repair judgment', 'Repair body');
reset role;
insert into public.cases (id, court_id, case_number, title, created_by)
values ('${KASE}', '${C1}', 'REPAIR-${tag}', 'Repair case', '${M1}');
insert into public.comments (id, author_id, case_id, content)
values ('${CMT}', '${M1}', '${KASE}', 'Repair comment');
insert into public.documents (id, uploaded_by, file_name, file_path, file_size, mime_type, entity_type, entity_id)
values ('${DOC}', '${M1}', 'repair.docx', '${M1}/repair.docx', 10,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'case', '${KASE}');

${asAdmin}
set local role authenticated;
-- ---------- courts ----------
${run("seat_primary_empty", `select public.admin_seat_magistrate_at_court('${M2}', '${C2}', 'regular')`)}
${run("seat_replace", `select public.admin_seat_magistrate_at_court('${M3}', '${C1}', 'regular', 'replace', 'Repair: new primary')`)}
${run("seat_co_sit", `select public.admin_seat_magistrate_at_court('${M4}', '${C1}', 'regular', 'co_sit')`)}
${run("seat_self_acting", `select public.admin_seat_magistrate_at_court('${A}', '${C1}', 'acting')`)}
${run("transfer_assignment", `select public.admin_transfer_magistrate_court((select id from public.magistrate_courts where profile_id = '${M2}' and court_id = '${C2}' and ended_at is null), '${C3}', null, 'Repair: moved')`)}
${run("end_assignment", `select public.relinquish_magistrate_court('${XC6}', 'Repair: ended')`)}
${run("end_assignment_again", `select public.relinquish_magistrate_court('${XC6}')`)}
${run("flag_reviewer", `update public.magistrate_courts set can_manage_clerks = true where profile_id = '${M3}' and court_id = '${C1}' and ended_at is null`)}
-- ---------- people ----------
${run("approve_court_request", `select public.decide_magistrate_court_request('${WREQ}', 'approved')`)}
${run("approve_clerk_request", `select public.decide_clerk_access_request('${KREQ}', 'approved')`)}
${run("clerk_request_again", `select public.decide_clerk_access_request('${KREQ}', 'approved')`)}
${run("revoke_clerk", `select public.revoke_clerk_court_access((select id from public.clerk_courts where profile_id = '${K}' and court_id = '${C1}'), 'Repair: revoked')`)}
${run("revoke_clerk_again", `select public.revoke_clerk_court_access((select id from public.clerk_courts where profile_id = '${K}' and court_id = '${C1}'))`)}
${run("return_to_requester", `select public.return_unassigned_magistrate_to_requester('${U}', 'Repair: please request again')`)}
${run("correct_account_type", `select public.correct_unassigned_account_type('${V}', 'clerk', 'Repair: signed up as the wrong type')`)}
${run("deactivate", `select public.set_profile_active('${X}', false, 'Repair: left the bench')`)}
${run("reactivate", `select public.set_profile_active('${X}', true, 'Repair: returned')`)}
-- ---------- hand-over ----------
${run("preflight", `select public.relinquish_preflight('${M1C1}')`)}
${run("transfer_judgment", `select public.transfer_judgment_ownership('${J}', '${M3}', '${C1}', 'Repair: hand-over')`)}
-- ---------- sight ----------
\\echo @@sees
${SIGHT}
reset role;
\\echo @@truth
${SIGHT}
${asAdmin}
set local role authenticated;
${run("own_export", `select public.download_my_data()`)}
-- ---------- comments ----------
${run("edit_comment", `update public.comments set content = 'Repair: moderated' where id = '${CMT}'`)}
${run("delete_comment", `delete from public.comments where id = '${CMT}'`)}
reset role;

\\echo @@state
select json_build_object(
  'c1_current', (select coalesce(json_agg(json_build_object('who', case profile_id
      when '${M3}' then 'M3' when '${M4}' then 'M4' when '${A}' then 'A' when '${M1}' then 'M1' else 'other' end,
      'type', assignment_type, 'reviews', can_manage_clerks) order by assignment_type, case profile_id
      when '${A}' then 1 when '${M4}' then 2 else 3 end), '[]')
    from public.magistrate_courts where court_id = '${C1}' and ended_at is null),
  'm2_at', (select json_agg(case court_id when '${C2}' then 'C2' when '${C3}' then 'C3' end)
    from public.magistrate_courts where profile_id = '${M2}' and ended_at is null),
  'w_at_c4', (select count(*) from public.magistrate_courts
    where profile_id = '${W}' and court_id = '${C4}' and ended_at is null),
  'k_clerk_current', (select count(*) from public.clerk_courts where profile_id = '${K}' and ended_at is null),
  'u_request', (select status::text from public.magistrate_court_requests where id = '${UREQ}'),
  'v_role', (select role::text from public.profiles where id = '${V}'),
  'x_active', (select is_active from public.profiles where id = '${X}'),
  'j_owner_is_m3', (select owner_id = '${M3}' from public.judgments where id = '${J}'),
  'comment_left', (select count(*) from public.comments where id = '${CMT}'));
rollback;
`;

try {
  const out = sections(runSql(script, "test-admin-repair-paths"));
  const ok = [
    "seat_primary_empty",
    "seat_replace",
    "seat_co_sit",
    "seat_self_acting",
    "transfer_assignment",
    "end_assignment",
    "end_assignment_again",
    "flag_reviewer",
    "approve_court_request",
    "approve_clerk_request",
    "clerk_request_again",
    "revoke_clerk",
    "revoke_clerk_again",
    "return_to_requester",
    "correct_account_type",
    "deactivate",
    "reactivate",
    "preflight",
    "transfer_judgment",
    "own_export",
    "edit_comment",
    "delete_comment",
  ];
  for (const action of ok) check(`an administrator can still: ${action}`, out[action], "ok");

  const sees = JSON.parse(out.sees);
  const truth = JSON.parse(out.truth);
  for (const key of Object.keys(truth).filter((k) => k !== "preview_on_case_document")) {
    check(`the administrator sees every ${key} row the repair screens list`, sees[key], truth[key]);
  }
  check("there is something to see", truth.magistrate_courts > 0 && truth.audit_rows > 0, true);
  check(
    "the administrator can attach a preview to a case document",
    sees.preview_on_case_document,
    true,
  );

  const state = JSON.parse(out.state);
  check(
    "C1: M3 replaced M1 as primary and reviews clerks; M4 and the administrator sit acting",
    state.c1_current,
    [
      { who: "A", type: "acting", reviews: false },
      { who: "M4", type: "acting", reviews: false },
      { who: "M3", type: "regular", reviews: true },
    ],
  );
  check("M2's assignment moved from C2 to C3", state.m2_at, ["C3"]);
  check("the approved magistrate sits at C4", state.w_at_c4, 1);
  check("the clerk's access was granted, then revoked", state.k_clerk_current, 0);
  check("the returned request is closed", state.u_request !== "pending", true);
  check("the corrected account is a clerk", state.v_role, "clerk");
  check("the deactivated account is active again", state.x_active, true);
  check("the judgment now belongs to the court's magistrate", state.j_owner_is_m3, true);
  check("the moderated comment is gone", state.comment_left, 0);
} catch (error) {
  console.error(error.message);
  failures += 1;
}

console.log(
  failures > 0 ? `\n${failures} failure(s).` : "\nAll administrator repair-path tests passed.",
);
process.exit(failures > 0 ? 1 : 0);
