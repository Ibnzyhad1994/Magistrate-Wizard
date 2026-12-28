-- ============================================================================
-- Rollback for 0236_preview_derivative_source_access.sql. NOT a migration:
-- nothing applies this file by itself. Run it by hand, as postgres, in one
-- transaction:
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -1 -f supabase/rollbacks/0236_preview_derivative_source_access.sql
--
-- Restores can_attach_preview_derivative() as it was at 0232. It changes no
-- rows: previews already attached stay.
--
-- Protection LOST: a signed-in person who has the ids of a document on
-- someone else's private bench note, quick code or case can again attach their
-- own file as its preview. The owner then opens that file as the preview of
-- their own document, and the real preview can no longer be attached.
-- Live front end: not affected. Attaching a preview works the same way.
--
-- Order: 0233 to 0236 do not depend on each other, so this file can be run
-- alone or with the other three in any order. Do not run it once a later
-- migration has redefined anything below: it would undo that change too.
--
-- After: the migration history still lists 0236 as applied, so no release
-- applies it again. To have the next release apply it again, mark it:
--   supabase migration repair --status reverted 0236
-- That works only if no later migration is still listed as applied. If one
-- is, bring the change back in a new migration instead.
-- ============================================================================

-- create or replace keeps the owner, grants and comment, which 0236 left alone.

-- As 0085 defined it.
create or replace function public.can_attach_preview_derivative(
  p_source_document_id uuid,
  p_entity_type text,
  p_entity_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.documents d
    where d.id = p_source_document_id
      and d.purpose <> 'preview_derivative'
      and d.entity_type is not distinct from p_entity_type
      and d.entity_id is not distinct from p_entity_id
      and (
        d.uploaded_by = (select auth.uid())
        or (d.entity_type = 'docket_matter' and public.can_view_docket_matter(d.entity_id))
        or (d.entity_type = 'judgment' and public.can_view_judgment(d.entity_id))
        or (d.entity_type = 'case_law' and public.can_view_case_law(d.entity_id))
        or (d.entity_type = 'quick_code' and exists (select 1 from public.quick_codes qc where qc.id = d.entity_id))
        or (d.entity_type = 'bench_note' and exists (select 1 from public.bench_notes bn where bn.id = d.entity_id))
        or (d.entity_type = 'case' and exists (select 1 from public.cases c where c.id = d.entity_id))
        or (d.entity_type = 'statute' and public.can_view_statute(d.entity_id))
      )
  );
$$;
