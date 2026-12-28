// @live-db  opens a real Supabase connection: `npm test` skips it, `npm run test:live` includes it
/**
 * A comment stays on the case or bench note it was written on, under the
 * name of the person who wrote it (0233), on a real database, inside one
 * transaction that is rolled back.
 *
 *   H-F1  The INSERT policy checks that the author can open the parent, but
 *         the UPDATE policy checked only authorship. An UPDATE with a WHERE
 *         clause is also held to the SELECT policy for the new row, but one
 *         without (PATCH with no filter) is not, so an author could re-point
 *         their comments at another magistrate's private bench note (or
 *         another court's case) and they then showed to that parent's
 *         readers. An administrator could move any case comment to another
 *         case or re-attribute it to someone else.
 *         - the author edits the text of their comment;
 *         - the author cannot move it to another magistrate's private
 *           bench note, filtered or not, and that magistrate does not see
 *           it there;
 *         - the author cannot move it from a bench note to a case;
 *         - an administrator cannot move a case comment to another case or
 *           re-attribute it, and neither can the service role;
 *         - deleting the parent still deletes its comments.
 *
 * Needs `psql` and the local stack (`npm run db:start`); nothing persists.
 *
 *   npm run test:comment-parent-integrity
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
const people = { A: id(), M: id(), O: id() };
const { A, M, O } = people;
const district = id();
const C = id();
const D = id();
const JM = id();
const JO = id();
const NM = id();
const NO = id();
const KC = id();
const KD = id();
const CN = id();
const CK = id();
const as = (sub, extra = {}) =>
  `set local request.jwt.claims = '${JSON.stringify({ sub, role: "authenticated", ...extra })}';`;
const asAdmin = as(A, { aal: "aal2" });
const comment = (cid) =>
  `select json_build_object('case_id', case_id, 'bench_note_id', bench_note_id,
     'author_id', author_id, 'content', content) from public.comments where id = '${cid}';`;

const users = Object.entries(people)
  .map(
    ([name, uid]) => `('00000000-0000-0000-0000-000000000000', '${uid}', 'authenticated',
  'authenticated', 'hf1-${name.toLowerCase()}-${tag}@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{"full_name":"HF1 ${name}"}', now(), now(),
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
insert into public.magisterial_districts (id, name) values ('${district}', 'HF1 District ${tag}');
insert into public.courts (id, name, jurisdiction, district_id, is_active)
values ('${C}', 'HF1 Court ${tag}', 'Test', '${district}', true),
       ('${D}', 'HF1 Other Court ${tag}', 'Test', '${district}', true);
insert into public.magistrate_courts (profile_id, court_id, assignment_type)
values ('${M}', '${C}', 'regular'), ('${O}', '${D}', 'regular');
insert into public.cases (id, court_id, case_number, title, created_by)
values ('${KC}', '${C}', 'HF1-C-${tag}', 'HF1 case at C', '${A}'),
       ('${KD}', '${D}', 'HF1-D-${tag}', 'HF1 case at D', '${A}');

-- Each magistrate's private bench note, written as its author.
${as(M)}
insert into public.judgments (id, title, content_text) values ('${JM}', 'HF1 M', 'HF1 M body');
insert into public.bench_notes (id, title, content_text, entity_type, entity_id)
values ('${NM}', 'HF1 M note', 'HF1 M note body', 'judgment', '${JM}');
${as(O)}
insert into public.judgments (id, title, content_text) values ('${JO}', 'HF1 O', 'HF1 O body');
insert into public.bench_notes (id, title, content_text, entity_type, entity_id)
values ('${NO}', 'HF1 O private note', 'HF1 O note body', 'judgment', '${JO}');

-- M comments on their own note, through the INSERT policy.
${as(M)}
set local role authenticated;
insert into public.comments (id, author_id, bench_note_id, content)
values ('${CN}', '${M}', '${NM}', 'HF1 first draft');
\\echo @@edit
select pg_temp.outcome($q$update public.comments set content = 'HF1 edited' where id = '${CN}'$q$);
\\echo @@to_other_note
select pg_temp.outcome($q$update public.comments set bench_note_id = '${NO}' where id = '${CN}'$q$);
-- No WHERE clause, so no read access is needed and the SELECT policy does
-- not see the new row: only the UPDATE policy (authorship) applies.
\\echo @@to_other_note_unfiltered
select pg_temp.outcome($q$update public.comments set bench_note_id = '${NO}'$q$);
reset role;

${as(O)}
set local role authenticated;
\\echo @@seen_by_other
select count(*) from public.comments where bench_note_id = '${NO}';
reset role;

${as(M)}
set local role authenticated;
\\echo @@to_case
select pg_temp.outcome($q$update public.comments set bench_note_id = null, case_id = '${KC}'$q$);
reset role;
\\echo @@after_author
${comment(CN)}

-- A comment on the case at C, written by M as postgres (the case path is
-- the administrator's: user_can_access_case admits every case to them).
insert into public.comments (id, author_id, case_id, content)
values ('${CK}', '${M}', '${KC}', 'HF1 case comment');
${asAdmin}
set local role authenticated;
\\echo @@admin_sees
select count(*) from public.comments where id = '${CK}';
\\echo @@admin_moves
select pg_temp.outcome($q$update public.comments set case_id = '${KD}' where id = '${CK}'$q$);
\\echo @@admin_reattributes
select pg_temp.outcome($q$update public.comments set author_id = '${O}' where id = '${CK}'$q$);
reset role;
set local role service_role;
\\echo @@service_moves
select pg_temp.outcome($q$update public.comments set case_id = '${KD}' where id = '${CK}'$q$);
reset role;
\\echo @@after_admin
${comment(CK)}

\\echo @@cascade
delete from public.cases where id = '${KC}';
select count(*) from public.comments where id = '${CK}';
rollback;
`;

try {
  const out = sections(runSql(script, "test-comment-parent-integrity"));

  check("H-F1 the author edits the text of their comment", out.edit, "ok");
  check(
    "H-F1 the author cannot move it to another magistrate's private bench note",
    out.to_other_note,
    "42501",
  );
  check(
    "H-F1 nor with an unfiltered update, which the SELECT policy does not see",
    out.to_other_note_unfiltered,
    "42501",
  );
  check("H-F1 the other magistrate sees nothing on their private note", out.seen_by_other, "0");
  check("H-F1 the author cannot move it from a bench note to a case", out.to_case, "42501");
  check(
    "H-F1 the comment stays where and as it was written, with the edit",
    JSON.parse(out.after_author),
    { case_id: null, bench_note_id: NM, author_id: M, content: "HF1 edited" },
  );
  check("H-F1 the administrator can read the case comment", out.admin_sees, "1");
  check("H-F1 the administrator cannot move it to another case", out.admin_moves, "42501");
  check("H-F1 the administrator cannot re-attribute it", out.admin_reattributes, "42501");
  check("H-F1 the service role cannot move it either", out.service_moves, "42501");
  check("H-F1 the case comment is unchanged", JSON.parse(out.after_admin), {
    case_id: KC,
    bench_note_id: null,
    author_id: M,
    content: "HF1 case comment",
  });
  check("H-F1 deleting the case still deletes its comments", out.cascade, "0");
} catch (error) {
  console.error(error.message);
  failures += 1;
}

console.log(failures > 0 ? `\n${failures} failure(s).` : "\nAll comment parent tests passed.");
process.exit(failures > 0 ? 1 : 0);
