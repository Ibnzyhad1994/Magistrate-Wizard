-- Magistrate Wizard -- 0235: SECURITY DEFINER RPCs check who is calling
-- before they answer
--
-- Problem (regression hunt H-F5, H-F6, H-F7)
--   download_my_data (0221) checked only auth.uid(). Deactivation (0200,
--   0201) locks an account out of every table at once and bans it, but an
--   access token already issued stays valid for up to an hour, and a
--   SECURITY DEFINER function that checks only auth.uid() bypasses RLS: a
--   deactivated account could still export every judgment, version, bench
--   note, quick code and comment it wrote (ADR 0010).
--   decide_clerk_access_request, relinquish_magistrate_court and
--   revoke_clerk_court_access returned an already decided request, or an
--   already ended assignment, to ANY signed-in caller before checking who
--   was asking: another clerk's staff ID, note and rejection reason, or
--   another person's court assignment, which their own SELECT policies
--   keep to the people concerned.
--   enforce_rpc_rate_limit is executable by authenticated because the
--   search wrappers that call it run as the caller, and it took the limit
--   and the window from its arguments. enforce_rpc_rate_limit(
--   'global_search', 1000000, 1) computed a one-second window and deleted
--   the caller's current one-minute bucket, so anyone could reset their
--   own search and export limits whenever they liked.
--
-- Change
--   1. download_my_data refuses a deactivated account (42501).
--   2. The three RPCs check the caller before returning a decided or ended
--      row; the caller who may act on it still gets it back, unchanged.
--   3. enforce_rpc_rate_limit accepts only the limits the wrappers use:
--      5 a minute for download_my_data, 60 a minute for the searches.
--      Changing a limit now means changing it here and in the wrapper.
--
-- Threat model
--   Only refusals are added. Bodies are otherwise copied unchanged; create
--   or replace keeps grants and comments.
--
-- Verified by scripts/tests/test-definer-caller-checks.mjs (@live-db).

-- 1. The export needs an active account ------------------------------------

create or replace function public.download_my_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  v_email text;
begin
  perform public.enforce_rpc_rate_limit('download_my_data', 5, 60);
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  -- 0235: RLS refuses a deactivated account everywhere; this function
  -- bypasses RLS, so it refuses one itself.
  if not (select public.is_active_account()) then
    raise exception 'This account is deactivated'
      using errcode = '42501';
  end if;

  select lower(p.email) into v_email from public.profiles p where p.id = uid;

  return jsonb_build_object(
    'exported_at', now(),
    'profile', (
      select to_jsonb(p) - 'avatar_url'
      from public.profiles p
      where p.id = uid
    ),
    'judgments', coalesce((
      select jsonb_agg(to_jsonb(j) - 'search_vector' order by j.updated_at desc, j.id)
      from public.judgments j
      where j.owner_id = uid
    ), '[]'::jsonb),
    'judgment_versions', coalesce((
      select jsonb_agg(to_jsonb(v) order by v.judgment_id, v.version_number)
      from public.judgment_versions v
      join public.judgments j on j.id = v.judgment_id
      where j.owner_id = uid
    ), '[]'::jsonb),
    'judgment_tags', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.created_at, t.id)
      from public.judgment_tags t
      where t.created_by = uid
        or exists (select 1 from public.judgments j where j.id = t.judgment_id and j.owner_id = uid)
    ), '[]'::jsonb),
    'judgment_docket_links', coalesce((
      select jsonb_agg(to_jsonb(l) order by l.created_at, l.id)
      from public.docket_matter_judgments l
      where l.created_by = uid
        or exists (select 1 from public.judgments j where j.id = l.judgment_id and j.owner_id = uid)
    ), '[]'::jsonb),
    'judgment_ownership_transfers', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.created_at, t.id)
      from public.judgment_ownership_transfers t
      where uid in (t.from_owner_id, t.to_owner_id, t.original_author_id, t.transferred_by)
    ), '[]'::jsonb),
    'bench_notes', coalesce((
      select jsonb_agg(to_jsonb(b) - 'search_vector' order by b.updated_at desc, b.id)
      from public.bench_notes b
      where b.author_id = uid
    ), '[]'::jsonb),
    'bench_note_tags', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'bench_note_id', bt.bench_note_id,
          'tag_id', bt.tag_id,
          'tag_name', tg.name,
          'created_at', bt.created_at
        )
        order by bt.created_at, bt.bench_note_id, bt.tag_id
      )
      from public.bench_note_tags bt
      join public.bench_notes b on b.id = bt.bench_note_id
      join public.tags tg on tg.id = bt.tag_id
      where b.author_id = uid
    ), '[]'::jsonb),
    'comments', coalesce((
      select jsonb_agg(to_jsonb(c) order by c.created_at, c.id)
      from public.comments c
      where c.author_id = uid
    ), '[]'::jsonb),
    'case_law', coalesce((
      select jsonb_agg(to_jsonb(c) - 'search_vector' order by c.updated_at desc, c.id)
      from public.case_law c
      where c.owner_id = uid
    ), '[]'::jsonb),
    'case_law_tags', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'case_law_id', ct.case_law_id,
          'tag_id', ct.tag_id,
          'tag_name', tg.name,
          'created_at', ct.created_at
        )
        order by ct.created_at, ct.case_law_id, ct.tag_id
      )
      from public.case_law_tags ct
      join public.case_law c on c.id = ct.case_law_id
      join public.tags tg on tg.id = ct.tag_id
      where c.owner_id = uid
    ), '[]'::jsonb),
    'case_law_annotations', coalesce((
      select jsonb_agg(to_jsonb(a) order by a.created_at, a.id)
      from public.case_law_annotations a
      where a.owner_id = uid
    ), '[]'::jsonb),
    'quick_codes', coalesce((
      select jsonb_agg(to_jsonb(q) - 'search_vector' order by q.updated_at desc, q.id)
      from public.quick_codes q
      where q.owner_id = uid
    ), '[]'::jsonb),
    'quick_code_judgments', coalesce((
      select jsonb_agg(to_jsonb(l) order by l.created_at, l.id)
      from public.quick_code_judgments l
      where l.created_by = uid
        or exists (select 1 from public.quick_codes q where q.id = l.quick_code_id and q.owner_id = uid)
    ), '[]'::jsonb),
    'quick_code_docket_matters', coalesce((
      select jsonb_agg(to_jsonb(l) order by l.created_at, l.id)
      from public.quick_code_docket_matters l
      where l.created_by = uid
        or exists (select 1 from public.quick_codes q where q.id = l.quick_code_id and q.owner_id = uid)
    ), '[]'::jsonb),
    'quick_code_case_law', coalesce((
      select jsonb_agg(to_jsonb(l) order by l.created_at, l.id)
      from public.quick_code_case_law l
      where l.created_by = uid
        or exists (select 1 from public.quick_codes q where q.id = l.quick_code_id and q.owner_id = uid)
    ), '[]'::jsonb),
    'bookmarks', coalesce((
      select jsonb_agg(to_jsonb(b) order by b.created_at desc, b.id)
      from public.bookmarks b
      where b.user_id = uid
    ), '[]'::jsonb),
    'shares', coalesce((
      select jsonb_agg(to_jsonb(s) order by s.created_at desc, s.id)
      from public.shares s
      where s.granted_by = uid or s.recipient_id = uid
    ), '[]'::jsonb),
    'notifications', coalesce((
      select jsonb_agg(to_jsonb(n) order by n.created_at desc, n.id)
      from public.notifications n
      where n.user_id = uid
    ), '[]'::jsonb),
    'documents', coalesce((
      select jsonb_agg(to_jsonb(d) order by d.created_at desc, d.id)
      from public.documents d
      where d.uploaded_by = uid
    ), '[]'::jsonb),
    'clerk_access_requests', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at desc, r.id)
      from public.clerk_access_requests r
      where r.profile_id = uid
    ), '[]'::jsonb),
    'clerk_courts', coalesce((
      select jsonb_agg(to_jsonb(c) order by c.started_at desc, c.id)
      from public.clerk_courts c
      where c.profile_id = uid
    ), '[]'::jsonb),
    'magistrate_court_requests', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at desc, r.id)
      from public.magistrate_court_requests r
      where r.profile_id = uid
    ), '[]'::jsonb),
    'magistrate_courts', coalesce((
      select jsonb_agg(to_jsonb(m) order by m.started_at desc, m.id)
      from public.magistrate_courts m
      where m.profile_id = uid
    ), '[]'::jsonb),
    'docket_matter_assignments', coalesce((
      select jsonb_agg(to_jsonb(a) order by a.started_at desc, a.id)
      from public.docket_matter_assignments a
      where a.profile_id = uid
    ), '[]'::jsonb),
    'docket_capacity_settings', coalesce((
      select jsonb_agg(to_jsonb(s) order by s.created_at, s.id)
      from public.docket_capacity_settings s
      where s.owner_id = uid
    ), '[]'::jsonb),
    'docket_capacity_overrides', coalesce((
      select jsonb_agg(to_jsonb(o) order by o.created_at desc, o.id)
      from public.docket_capacity_overrides o
      where o.magistrate_profile_id = uid
    ), '[]'::jsonb),
    'docket_event_calendar_links', coalesce((
      select jsonb_agg(to_jsonb(l) order by l.created_at desc, l.id)
      from public.docket_event_calendar_links l
      where l.profile_id = uid
    ), '[]'::jsonb),
    'issue_reports', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at desc, r.id)
      from public.issue_reports r
      where r.reporter_id = uid
    ), '[]'::jsonb),
    'auth_events', coalesce((
      select jsonb_agg(to_jsonb(e) order by e.created_at desc, e.id)
      from (
        select a.* from public.auth_event_log a where a.actor_id = uid
        union all
        select a.* from public.auth_event_log a
        where a.actor_id is null
          and a.event_type = any (enum_range(null::public.auth_event_type))
          and a.email = v_email
      ) e
    ), '[]'::jsonb),
    'activity', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', a.id,
          'created_at', a.created_at,
          'action', a.action,
          'table_name', a.table_name,
          'record_id', a.record_id
        )
        order by a.id
      )
      from public.audit_log a
      where a.actor_id = uid
    ), '[]'::jsonb),
    'rpc_rate_limits', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.window_start desc, r.rpc_name)
      from public.rpc_rate_limit_buckets r
      where r.user_id = uid
    ), '[]'::jsonb)
  );
end;
$$;

-- 2. Decided and ended rows go only to whoever may act on them -------------

create or replace function public.decide_clerk_access_request(
  p_request_id uuid,
  p_decision public.clerk_access_decision,
  p_rejection_reason text default null
)
returns public.clerk_access_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.clerk_access_requests;
  v_now timestamptz := now();
begin
  select * into v_request
  from public.clerk_access_requests
  where id = p_request_id
  for update;

  if v_request.id is null then
    raise exception 'Access request not found';
  end if;

  -- 0235: check the caller before returning a decided request.
  if not (
    (select public.can_manage_clerk_access(v_request.court_id))
    or (select public.is_admin())
  ) then
    raise exception 'You are not currently authorized to review access requests for this court';
  end if;

  if v_request.status in ('approved', 'rejected') then
    return v_request;
  end if;

  if v_request.status <> 'pending' then
    raise exception 'This request is no longer pending (status: %)', v_request.status;
  end if;

  if p_decision = 'approved' then
    update public.clerk_access_requests
    set status = 'approved',
        reviewed_at = v_now,
        reviewed_by = (select auth.uid()),
        rejection_reason = null
    where id = p_request_id
    returning * into v_request;

    insert into public.clerk_courts (profile_id, court_id, approved_by, started_at)
    values (v_request.profile_id, v_request.court_id, (select auth.uid()), v_now)
    on conflict (profile_id, court_id) where ended_at is null do nothing;
  else
    update public.clerk_access_requests
    set status = 'rejected',
        reviewed_at = v_now,
        reviewed_by = (select auth.uid()),
        rejection_reason = nullif(trim(coalesce(p_rejection_reason, '')), '')
    where id = p_request_id
    returning * into v_request;
  end if;

  return v_request;
end;
$$;

create or replace function public.relinquish_magistrate_court(
  p_assignment_id uuid,
  p_reason text default null
)
returns public.magistrate_courts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.magistrate_courts;
begin
  select * into v_row
  from public.magistrate_courts
  where id = p_assignment_id
  for update;

  if v_row.id is null then
    raise exception 'Court assignment not found';
  end if;

  -- 0235: check the caller before returning an ended assignment.
  if not (v_row.profile_id = (select auth.uid()) or (select public.is_admin())) then
    raise exception 'You are not authorized to end this court assignment';
  end if;

  if v_row.ended_at is not null then
    return v_row;
  end if;

  update public.magistrate_courts
  set ended_at = now(),
      end_reason = nullif(trim(coalesce(p_reason, '')), '')
  where id = p_assignment_id
  returning * into v_row;

  return v_row;
end;
$$;

create or replace function public.revoke_clerk_court_access(
  p_assignment_id uuid,
  p_reason text default null
)
returns public.clerk_courts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.clerk_courts;
begin
  select * into v_row
  from public.clerk_courts
  where id = p_assignment_id
  for update;

  if v_row.id is null then
    raise exception 'Clerk court assignment not found';
  end if;

  -- 0235: check the caller before returning an ended assignment.
  if not ((select public.can_manage_clerk_access(v_row.court_id)) or (select public.is_admin())) then
    raise exception 'You are not currently authorized to revoke clerk access for this court';
  end if;

  if v_row.ended_at is not null then
    return v_row;
  end if;

  update public.clerk_courts
  set ended_at = now(),
      end_reason = nullif(trim(coalesce(p_reason, '')), '')
  where id = p_assignment_id
  returning * into v_row;

  return v_row;
end;
$$;

-- 3. The rate limit is the wrappers', not the caller's ---------------------

create or replace function public.enforce_rpc_rate_limit(
  p_rpc text,
  p_max integer,
  p_window_seconds integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  v_window timestamptz;
  v_count integer;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if p_rpc is null or btrim(p_rpc) = '' or p_max is null or p_window_seconds is null
     or p_max < 1 or p_window_seconds < 1 then
    raise exception 'Invalid rate limit arguments';
  end if;
  if p_rpc not in (
    'global_search',
    'search_docket_matters',
    'search_case_law',
    'search_case_law_scoped',
    'search_judgments',
    'search_statutes',
    'search_bench_notes',
    'download_my_data'
  ) then
    raise exception 'Unknown rate-limited RPC';
  end if;
  -- 0235: a client can call this directly, so it must not choose its own
  -- window (a one-second window deleted the current one-minute bucket).
  if p_window_seconds <> 60
     or p_max <> (case when p_rpc = 'download_my_data' then 5 else 60 end) then
    raise exception 'Invalid rate limit arguments';
  end if;

  v_window := to_timestamp(
    floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds
  );

  insert into public.rpc_rate_limit_buckets as b (user_id, rpc_name, window_start, hit_count)
  values (uid, p_rpc, v_window, 1)
  on conflict (user_id, rpc_name, window_start)
  do update set hit_count = b.hit_count + 1
  returning hit_count into v_count;

  delete from public.rpc_rate_limit_buckets
  where user_id = uid
    and rpc_name = p_rpc
    and window_start < v_window;

  -- 0154: sweep every stale bucket, not only the caller's, so users who
  -- never search again do not leave rows behind for ever.
  delete from public.rpc_rate_limit_buckets
  where window_start < now() - interval '1 day';

  if v_count > p_max then
    raise exception 'rate_limited'
      using hint = 'Too many requests. Try again in a minute.';
  end if;
end;
$$;
