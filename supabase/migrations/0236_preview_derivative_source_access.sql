-- Magistrate Wizard -- 0236: a DOCX preview is attached only to a document
-- its uploader can already open
--
-- Problem (regression hunt H-F8, low)
--   can_attach_preview_derivative (0085) backs the documents INSERT policy
--   for preview_derivative rows and says it mirrors "Users can view
--   documents they have access to" for the source document. 0134 narrowed
--   that SELECT policy to the bench note's author (ADR 0004), the quick
--   code's owner (ADR 0001) and the case's court, but this function still
--   accepted a source on any bench note, quick code or case that merely
--   existed. Another magistrate who knew a private bench note's document id
--   and the note's id could attach their own HTML file as that document's
--   preview: the author would open it as the preview of their own document
--   (the storage read policy follows the documents row), and the unique
--   source index would block the real preview from then on.
--
-- Change
--   The quick_code, bench_note and case branches use the SELECT policy's
--   own tests: the quick code's owner, user_can_access_bench_note and
--   user_can_access_case. The other branches are unchanged.
--
-- Threat model
--   Only narrows a policy helper; no read path. The body is otherwise
--   unchanged; create or replace keeps its grants and comment.
--
-- Verified by scripts/tests/test-preview-derivative-owner.mjs (@live-db).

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
        or (d.entity_type = 'quick_code' and exists (
          select 1 from public.quick_codes qc
          where qc.id = d.entity_id and qc.owner_id = (select auth.uid())
        ))
        or (d.entity_type = 'bench_note' and public.user_can_access_bench_note(d.entity_id))
        or (d.entity_type = 'case' and public.user_can_access_case(d.entity_id))
        or (d.entity_type = 'statute' and public.can_view_statute(d.entity_id))
      )
  );
$$;
