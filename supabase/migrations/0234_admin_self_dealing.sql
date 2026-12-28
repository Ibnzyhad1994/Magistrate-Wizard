-- Magistrate Wizard -- 0234: an administrator cannot transfer a judgment to
-- themselves or seat themselves as a court's primary magistrate, and only a
-- magistrate (or administrator) can be seated at a court
--
-- Problem (regression hunt H-F3, H-F4)
--   transfer_judgment_ownership (0220, ADR 0011) required the new owner to
--   be an active magistrate or administrator sitting at the court now, and
--   the calling administrator could be that person. An administrator may
--   seat themselves acting at any court (0110), so they could seat
--   themselves at a court a magistrate ever sat at, transfer any of that
--   magistrate's judgments to themselves and read them. ADR 0011: "The
--   administrator never sees the judgment".
--   admin_seat_magistrate_at_court (People and Roster seating) never had
--   0110's rule that an administrator cannot directly give themselves a
--   primary (regular) court, which admin_assign_magistrate_court enforces:
--   with p_if_occupied = 'replace' an administrator could end the sitting
--   primary magistrate's assignment and take the court, with no second
--   administrator approving. admin_assign_magistrate_court, unlike
--   admin_seat_magistrate_at_court, did not check the person's role, so a
--   clerk could be seated as a magistrate (and gain the docket authority
--   of one).
--
-- Change
--   1. transfer_judgment_ownership refuses the caller as the new owner
--      (42501). Every other rule is unchanged; another administrator who
--      sits at the court is still a valid target, as ADR 0011 says.
--   2. admin_seat_magistrate_at_court refuses a regular (primary) seat for
--      the caller, with 0110's message; acting, relief and other stay
--      allowed. admin_transfer_magistrate_court seats through it, so an
--      administrator cannot move their own primary court either.
--   3. admin_assign_magistrate_court refuses a person who is not a
--      magistrate or administrator, as admin_seat_magistrate_at_court does.
--
-- Threat model
--   Only refusals are added; no read path. Bodies are otherwise copied
--   unchanged; create or replace keeps grants and comments.
--
-- Verified by scripts/tests/test-admin-self-dealing.mjs (@live-db).

-- 1. No transfer to the calling administrator ------------------------------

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
  -- 0234: an administrator never becomes the owner, so never reads it.
  if p_to_profile_id = v_actor then
    raise exception 'An administrator cannot transfer a judgment to themselves'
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

-- 2. No direct self-seating as a primary magistrate ------------------------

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

  -- 0234: the 0110 rule admin_assign_magistrate_court already enforces.
  if v_type = 'regular' and p_profile_id = (select auth.uid()) then
    raise exception 'An administrator cannot directly self-assign a primary court. Submit a court assignment request and have another administrator approve it, or -- only if you are the sole active administrator -- use the explicit bootstrap self-approval exception.';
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

-- 3. Only a magistrate or administrator is seated --------------------------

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

  -- 0234: as admin_seat_magistrate_at_court checks.
  if not exists (
    select 1 from public.profiles
    where id = p_profile_id and role in ('magistrate', 'admin')
  ) then
    raise exception 'Only a magistrate (or administrator) can be seated at a court';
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
