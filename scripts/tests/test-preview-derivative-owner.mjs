// @live-db  opens a real Supabase connection: `npm test` skips it, `npm run test:live` includes it
/**
 * A DOCX preview can be attached only to a document its uploader can
 * already open (0236), on a real database, inside one transaction that is
 * rolled back.
 *
 *   H-F8  can_attach_preview_derivative, which backs the preview INSERT
 *         policy on documents, accepted a source document on any bench
 *         note, quick code or case that merely existed, while the
 *         documents SELECT policy (0134) limits those to the bench note's
 *         author, the quick code's owner and the case's court. Another
 *         magistrate who knew the two ids could attach their own HTML as
 *         the preview of a private bench note's document, which its author
 *         would then open, and which blocks the real preview.
 *         - another magistrate is refused for a private bench note's and a
 *           quick code's document, and for a case at another court;
 *         - the author, the owner and the case's court are still accepted.
 *
 * Needs `psql` and the local stack (`npm run db:start`); nothing persists.
 *
 *   npm run test:preview-derivative-owner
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
const people = { M: id(), O: id() };
const { M, O } = people;
const district = id();
const C = id();
const D = id();
const JO = id();
const NO = id();
const QO = id();
const KD = id();
const DN = id();
const DQ = id();
const DK = id();
const as = (sub) =>
  `set local request.jwt.claims = '${JSON.stringify({ sub, role: "authenticated" })}';`;
const can = (doc, type, entity) =>
  `select public.can_attach_preview_derivative('${doc}', '${type}', '${entity}');`;

const users = Object.entries(people)
  .map(
    ([name, uid]) => `('00000000-0000-0000-0000-000000000000', '${uid}', 'authenticated',
  'authenticated', 'hf8-${name.toLowerCase()}-${tag}@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{"full_name":"HF8 ${name}"}', now(), now(),
  '', '', '', '')`,
  )
  .join(",\n");

const script = `begin;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token)
values ${users};
update public.profiles set role = 'magistrate' where id in ('${M}', '${O}');
insert into public.magisterial_districts (id, name) values ('${district}', 'HF8 District ${tag}');
insert into public.courts (id, name, jurisdiction, district_id, is_active)
values ('${C}', 'HF8 Court ${tag}', 'Test', '${district}', true),
       ('${D}', 'HF8 Other Court ${tag}', 'Test', '${district}', true);
insert into public.magistrate_courts (profile_id, court_id, assignment_type)
values ('${M}', '${C}', 'regular'), ('${O}', '${D}', 'regular');
update public.profiles set court_id = '${C}' where id = '${M}';
update public.profiles set court_id = '${D}' where id = '${O}';
insert into public.cases (id, court_id, case_number, title, created_by)
values ('${KD}', '${D}', 'HF8-D-${tag}', 'HF8 case at D', '${O}');

-- O's private bench note and quick code, each with a document.
${as(O)}
insert into public.judgments (id, title, content_text) values ('${JO}', 'HF8 O', 'HF8 O body');
insert into public.bench_notes (id, title, content_text, entity_type, entity_id)
values ('${NO}', 'HF8 private note', 'HF8 note body', 'judgment', '${JO}');
insert into public.quick_codes (id, code_word, content) values ('${QO}', 'hf8code${tag}', 'HF8 code body');
insert into public.documents (id, uploaded_by, file_name, file_path, file_size, mime_type, entity_type, entity_id)
values ('${DN}', '${O}', 'hf8-note.docx', '${O}/hf8-note.docx', 10,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'bench_note', '${NO}'),
       ('${DQ}', '${O}', 'hf8-code.docx', '${O}/hf8-code.docx', 10,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'quick_code', '${QO}'),
       ('${DK}', '${O}', 'hf8-case.docx', '${O}/hf8-case.docx', 10,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'case', '${KD}');

${as(M)}
set local role authenticated;
\\echo @@other_note
${can(DN, "bench_note", NO)}
\\echo @@other_code
${can(DQ, "quick_code", QO)}
\\echo @@other_case
${can(DK, "case", KD)}
reset role;

${as(O)}
set local role authenticated;
\\echo @@own_note
${can(DN, "bench_note", NO)}
\\echo @@own_code
${can(DQ, "quick_code", QO)}
\\echo @@own_case
${can(DK, "case", KD)}
reset role;
rollback;
`;

try {
  const out = sections(runSql(script, "test-preview-derivative-owner"));

  check(
    "H-F8 another magistrate cannot attach to a private bench note's document",
    out.other_note,
    "f",
  );
  check("H-F8 nor to another person's quick code's document", out.other_code, "f");
  check("H-F8 nor to a document on a case at another court", out.other_case, "f");
  check("H-F8 the bench note's author still can", out.own_note, "t");
  check("H-F8 the quick code's owner still can", out.own_code, "t");
  check("H-F8 the case's court still can", out.own_case, "t");
} catch (error) {
  console.error(error.message);
  failures += 1;
}

console.log(failures > 0 ? `\n${failures} failure(s).` : "\nAll preview derivative tests passed.");
process.exit(failures > 0 ? 1 : 0);
