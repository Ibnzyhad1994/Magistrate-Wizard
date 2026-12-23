-- Magistrate Wizard -- 0233: a comment stays on the case or bench note it
-- was written on, under the name of the person who wrote it
--
-- Problem (regression hunt H-F1, low)
--   "Users can comment on accessible parents" (INSERT) requires the author
--   to open the parent: user_can_access_case or user_can_access_bench_note.
--   "Authors and admins can update comments" (0012) checks only authorship
--   (or is_admin()), and the only UPDATE trigger is set_updated_at. An
--   UPDATE whose WHERE clause reads the table is also held to the SELECT
--   policy for the new row, but one without a WHERE clause (PATCH with no
--   filter) needs no read access, so the SELECT policy never sees the new
--   row. An author could therefore move their comments to another
--   magistrate's private bench note, or to a case at another court, and
--   they then showed to that parent's readers (ADR 0004: bench notes are
--   author-only). An administrator, who reads every case comment, could
--   move one to another case or re-attribute it to another author.
--
-- Change
--   comments_guard(), BEFORE UPDATE on comments, refuses a change to
--   case_id, bench_note_id, author_id or created_at from anon,
--   authenticated or the service role, administrators included (ADR 0007).
--   Editing the text is unchanged. Deleting a parent still deletes its
--   comments (ON DELETE CASCADE deletes, it does not update).
--
-- Threat model
--   SECURITY INVOKER: it reads only OLD and NEW. No client code moves a
--   comment (src/ never writes comments), so nothing legitimate is lost.
--
-- Verified by scripts/tests/test-comment-parent-integrity.mjs (@live-db).

create or replace function public.comments_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (new.case_id is distinct from old.case_id
      or new.bench_note_id is distinct from old.bench_note_id
      or new.author_id is distinct from old.author_id
      or new.created_at is distinct from old.created_at)
    and current_user in ('anon', 'authenticated', 'service_role')
  then
    raise exception 'A comment stays on the case or bench note it was written on, under its author''s name; only its text can change.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

comment on function public.comments_guard() is
  'BEFORE UPDATE on comments (0233): refuses a change to case_id, bench_note_id, author_id or created_at from anon, authenticated or the service role, administrators included, so a comment cannot be moved to a parent its author cannot open or re-attributed. Only the text changes.';

create trigger comments_guard_trigger
  before update on public.comments
  for each row
  execute function public.comments_guard();
