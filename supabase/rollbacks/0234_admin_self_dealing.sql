-- ============================================================================
-- Rollback for 0234_admin_self_dealing.sql. NOT a migration:
-- nothing applies this file by itself. Run it by hand, as postgres, in one
-- transaction:
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -1 -f supabase/rollbacks/0234_admin_self_dealing.sql
--
-- Restores three functions as they were at 0232. It changes no rows: a
-- judgment or court seat that changed hands in the meantime stays as it is.
--
-- Protection LOST:
--   * transfer_judgment_ownership: an administrator who sits at the court
--     (they can seat themselves there as acting) can again transfer a
--     magistrate's private judgment to themselves and read it (against
--     ADR 0011);
--   * admin_seat_magistrate_at_court: an administrator can again make
--     themselves a court's primary magistrate, and replace the sitting one,
--     with no second administrator approving;
--   * admin_assign_magistrate_court: a clerk can again be seated as a
--     magistrate and gain a magistrate's docket authority.
-- Live front end: keeps working. Its transfer dialog leaves the administrator
-- out of the list, but a direct call to the function is no longer refused.
--
-- Order: 0233 to 0236 do not depend on each other, so this file can be run
-- alone or with the other three in any order. Do not run it once a later
-- migration has redefined anything below: it would undo that change too.
--
-- After: the migration history still lists 0234 as applied, so no release
-- applies it again. To have the next release apply it again, mark it:
--   supabase migration repair --status reverted 0234
-- That works only if no later migration is still listed as applied. If one
-- is, bring the change back in a new migration instead.
-- ============================================================================

-- create or replace keeps the owner, grants and comment, which 0234 left alone.

-- As 0220 defined it.
create or replace function public.transfer_judgment_ownership(
  p_judgment_id uuid,
  p_to_profile_id uuid,
  p_court_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := (select auth.uid());
  v_reason text := nullif(btrim(p_reason), '');
  v_from uuid;
  v_original uuid;
  v_transfer public.judgment_ownership_transfers;
begin
  if p_judgment_id is null or p_to_profile_id is null or p_court_id is null then
    raise exception 'p_judgment_id, p_to_profile_id and p_court_id are required'
      using errcode = '22023';
  end if;
  if not (select public.is_admin()) then
    raise exception 'Only an active administrator can transfer a judgment'
      using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'Give a reason for this transfer'
      using errcode = '22023';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'Keep the reason to 500 characters or fewer'
      using errcode = '22023';
  end if;

  select j.owner_id into v_from
  from public.judgments j
  where j.id = p_judgment_id
  for update;
  if not found then
    raise exception 'Judgment % not found', p_judgment_id
      using errcode = 'P0002';
  end if;

  if v_from = p_to_profile_id then
    raise exception 'This magistrate already owns the judgment'
      using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.magistrate_courts mc
    where mc.profile_id = v_from and mc.court_id = p_court_id
  ) then
    raise exception 'The judgment''s owner has never sat at this court'
      using errcode = 'P0001';
  end if;

  if not exists (
    select 1
    from public.profiles p
    join public.magistrate_courts mc on mc.profile_id = p.id
    where p.id = p_to_profile_id
      and p.is_active
      and p.role in ('magistrate', 'admin')
      and mc.court_id = p_court_id
      and mc.ended_at is null
  ) then
    raise exception 'A judgment can be transferred only to an active magistrate who sits at this court'
      using errcode = 'P0001';
  end if;

  select t.original_author_id into v_original
  from public.judgment_ownership_transfers t
  where t.judgment_id = p_judgment_id
  order by t.created_at, t.id
  limit 1;
  v_original := coalesce(v_original, v_from);

  update public.judgments set owner_id = p_to_profile_id where id = p_judgment_id;

  insert into public.judgment_ownership_transfers (
    judgment_id, from_owner_id, to_owner_id, original_author_id, transferred_by, court_id, reason
  )
  values (p_judgment_id, v_from, p_to_profile_id, v_original, v_actor, p_court_id, v_reason)
  returning * into v_transfer;

  insert into public.audit_log (actor_id, action, table_name, record_id, new_data)
  values (
    v_actor,
    'update',
    'judgments',
    p_judgment_id,
    jsonb_build_object(
      'event', 'judgment_ownership_transferred',
      'transfer_id', v_transfer.id,
      'from_owner_id', v_from,
      'to_owner_id', p_to_profile_id,
      'original_author_id', v_original,
      'court_id', p_court_id,
      'reason', v_reason
    )
  );

  perform public.notify_user(
    p_to_profile_id,
    'judgment_transferred',
    'A judgment was transferred to you',
    'An administrator made you the owner of a judgment. Its original author stays on record.',
    '/judgments/' || p_judgment_id::text
  );
  perform public.notify_user(
    v_from,
    'judgment_transferred',
    'A judgment you owned was transferred',
    'An administrator transferred one of your judgments to another magistrate of the court. Its original author stays on record.',
    '/judgments?transferred=' || p_judgment_id::text
  );

  return jsonb_build_object(
    'transfer_id', v_transfer.id,
    'judgment_id', p_judgment_id,
    'from_owner_id', v_from,
    'to_owner_id', p_to_profile_id,
    'original_author_id', v_original,
    'court_id', p_court_id,
    'transferred_at', v_transfer.created_at
  );
end;
$$;

-- As 0152 defined it.
create or replace function public.admin_seat_magistrate_at_court(
  p_profile_id uuid,
  p_court_id uuid,
  p_assignment_type text default 'regular',
  p_if_occupied text default null,
  p_reason text default null
)
returns public.magistrate_courts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role public.user_role;
  v_type text;
  v_resolution text;
  v_row public.magistrate_courts;
begin
  if not (select public.is_admin()) then
    raise exception 'Only a Court Assignment Administrator may assign a court';
  end if;

  select role into v_role from public.profiles where id = p_profile_id;
  if v_role is null then
    raise exception 'Profile not found';
  end if;
  if v_role not in ('magistrate', 'admin') then
    raise exception 'Only a magistrate (or administrator) can be seated at a court';
  end if;

  if not exists (select 1 from public.courts where id = p_court_id and is_active = true) then
    raise exception 'Court not found or inactive';
  end if;

  v_type := coalesce(nullif(trim(p_assignment_type), ''), 'regular');
  if v_type not in ('regular', 'acting', 'relief', 'other') then
    raise exception 'Invalid assignment type';
  end if;

  v_resolution := nullif(trim(coalesce(p_if_occupied, '')), '');

  if v_type = 'regular' and public.court_has_active_primary_magistrate(p_court_id) then
    if v_resolution is null or v_resolution not in ('replace', 'co_sit') then
      raise exception 'This court already has a signed-in primary magistrate. Choose replace or co_sit.';
    end if;
    if v_resolution = 'replace' then
      perform public.end_other_regular_assignments_at_court(
        p_court_id,
        p_profile_id,
        coalesce(nullif(trim(p_reason), ''), 'Replaced by administrator')
      );
    else
      v_type := 'acting';
    end if;
  end if;

  begin
    insert into public.magistrate_courts (profile_id, court_id, assignment_type, started_at)
    values (p_profile_id, p_court_id, v_type, now())
    on conflict (profile_id, court_id) where ended_at is null do nothing
    returning * into v_row;
  exception when unique_violation then
    raise exception 'This court already has an active primary magistrate assignment -- cannot assign.';
  end;

  if v_row.id is null then
    raise exception 'This person already has an active assignment at this court';
  end if;

  return v_row;
end;
$$;

-- As 0110 defined it.
create or replace function public.admin_assign_magistrate_court(
  p_profile_id uuid,
  p_court_id uuid,
  p_assignment_type text default 'regular'
)
returns public.magistrate_courts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result public.magistrate_courts;
begin
  if not (select public.is_admin()) then
    raise exception 'Only a Court Assignment Administrator may create a court assignment';
  end if;

  if p_assignment_type not in ('regular', 'acting', 'relief', 'other') then
    raise exception 'Invalid assignment type: %', p_assignment_type;
  end if;

  if p_assignment_type = 'regular' and p_profile_id = (select auth.uid()) then
    raise exception 'An administrator cannot directly self-assign a primary court. Submit a court assignment request and have another administrator approve it, or -- only if you are the sole active administrator -- use the explicit bootstrap self-approval exception.';
  end if;

  begin
    insert into public.magistrate_courts (profile_id, court_id, assignment_type)
    values (p_profile_id, p_court_id, p_assignment_type)
    returning * into v_result;
  exception
    when unique_violation then
      raise exception 'This profile already has an active assignment to this court, or this court already has an active primary magistrate assignment.';
  end;

  return v_result;
end;
$$;
