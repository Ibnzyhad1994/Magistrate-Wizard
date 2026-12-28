-- ============================================================================
-- 0237_schedule_docket_event_repeat_safe.sql
--
-- Problem
--   schedule_docket_event_with_capacity() cannot tell a repeated create from
--   a new hearing. When the reply to a save is lost, the person saves again
--   and the matter gets a second hearing, and a second override record when
--   the day was over capacity. A callover matter gets one without any lost
--   reply: the hearing is saved before the callover row, so a failure on the
--   row and another try saves the hearing again. The capacity check does not
--   catch it, because docket_booked_count() leaves out the matter being
--   booked (0163).
--
-- Change
--   One optional last parameter, p_new_event_id: the id the caller chose for
--   the new hearing and sends again on every retry.
--     * no hearing has it: the hearing is created under that id;
--     * the same matter has it, with the same values: status 'created' and
--       the same event_id, nothing written;
--     * the same matter has it, with other values (the person edited the open
--       form, or someone changed the hearing since): status 'conflict' and
--       the event_id, nothing written, so a dropped change never looks saved;
--     * another matter has it: refused, with nothing about that hearing.
--   Two separate hearings with equal values on one day stay possible: they
--   carry two ids. Callers that omit the parameter behave exactly as before.
--
--   Adjourning (an edit that moves the date) also inserts a row, but does not
--   take the id: the app sends p_expected_updated_at with every edit, the
--   first send changes updated_at, and a repeat returns 'conflict' (0163).
--
-- Security
--   Still SECURITY DEFINER for the reasons 0077 and 0163 give (it writes
--   docket_capacity_overrides, which no client role can, and counts hearings
--   the caller cannot see), with the same fixed search_path and grants. The
--   permission check still runs before the id is looked up, and the lookup is
--   limited to the matter it passed for.
--
-- The parameter list changes, so the function is dropped and recreated: a
-- second overload would make calls that omit the parameter ambiguous.
-- Undo: supabase/rollbacks/0237_schedule_docket_event_repeat_safe.sql.
-- ============================================================================

drop function public.schedule_docket_event_with_capacity(
  uuid, date, uuid, time, text, text, text, text, text, text, text, uuid, boolean, text, timestamptz
);

create function public.schedule_docket_event_with_capacity(
  p_docket_matter_id uuid,
  p_scheduled_date date,
  p_event_id uuid default null,
  p_scheduled_time time default null,
  p_event_type text default null,
  p_stage_at_event text default null,
  p_outcome_at_event text default null,
  p_orders_made_at_event text default null,
  p_notes text default null,
  p_location text default null,
  p_event_status text default 'scheduled',
  p_category_id uuid default null,
  p_acknowledge_override boolean default false,
  p_override_reason text default null,
  p_expected_updated_at timestamptz default null,
  p_new_event_id uuid default null
)
returns table(
  status text,
  event_id uuid,
  category_id uuid,
  category_name text,
  configured_capacity integer,
  scheduled_count integer,
  is_over_capacity boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_matter_id uuid;
  v_capacity integer;
  v_category_name text;
  v_count integer;
  v_event_id uuid;
  v_will_count boolean;
  v_presiding uuid;
  v_old_date date;
  v_old_status text;
  v_old_outcome text;
  v_old_presiding uuid;
  v_old_updated_at timestamptz;
  v_is_adjournment boolean := false;
  v_adjourn_label text;
  v_is_repeat boolean := false;
  v_same_values boolean;
begin
  if p_event_id is not null and p_new_event_id is not null then
    raise exception 'p_new_event_id is only for creating a Docket Event, not for editing one.';
  end if;

  if p_event_id is not null then
    select ev0.docket_matter_id into v_matter_id
    from public.docket_events ev0
    where ev0.id = p_event_id;
    if v_matter_id is null then
      raise exception 'Docket Event % not found.', p_event_id;
    end if;
    if p_docket_matter_id is not null and p_docket_matter_id <> v_matter_id then
      raise exception 'A Docket Event''s docket_matter_id is immutable; it cannot be moved to another Docket Matter.';
    end if;
  else
    v_matter_id := p_docket_matter_id;
    if v_matter_id is null then
      raise exception 'p_docket_matter_id is required when creating a new Docket Event.';
    end if;
  end if;

  if not public.can_edit_docket_matter(v_matter_id) then
    raise exception 'Not authorized to schedule Docket Events on this matter.';
  end if;

  -- B-03: one scheduling write per matter at a time.
  perform 1 from public.docket_matters dm where dm.id = v_matter_id for no key update;

  if p_event_id is not null then
    select ev.scheduled_date, ev.event_status, ev.outcome_at_event,
           ev.presiding_magistrate_id, ev.updated_at
      into v_old_date, v_old_status, v_old_outcome, v_old_presiding, v_old_updated_at
    from public.docket_events ev
    where ev.id = p_event_id
    for update;

    -- B-12: the hearing changed since the caller read it.
    if p_expected_updated_at is not null and v_old_updated_at is distinct from p_expected_updated_at then
      return query select
        'conflict'::text, p_event_id, p_category_id, null::text, null::integer, null::integer, false;
      return;
    end if;

    v_is_adjournment := v_old_status = 'scheduled' and v_old_date is distinct from p_scheduled_date;
  elsif p_new_event_id is not null then
    -- 0237: an earlier send of this same create may already be saved. The
    -- matter lock above means a simultaneous send has finished by now.
    select
      ev.presiding_magistrate_id,
      (
        ev.scheduled_date, ev.scheduled_time, ev.event_type, ev.stage_at_event,
        ev.outcome_at_event, ev.orders_made_at_event, ev.notes, ev.location,
        ev.event_status, ev.category_id
      ) is not distinct from (
        p_scheduled_date, p_scheduled_time, p_event_type, p_stage_at_event,
        p_outcome_at_event, p_orders_made_at_event, p_notes, p_location,
        p_event_status, p_category_id
      )
      -- An override reason that differs from the recorded one is a change too.
      and not (
        p_acknowledge_override
        and exists (
          select 1 from public.docket_capacity_overrides o where o.docket_event_id = ev.id
        )
        and not exists (
          select 1 from public.docket_capacity_overrides o
          where o.docket_event_id = ev.id
            and o.reason is not distinct from nullif(btrim(coalesce(p_override_reason, '')), '')
        )
      )
      into v_old_presiding, v_same_values
    from public.docket_events ev
    where ev.id = p_new_event_id and ev.docket_matter_id = v_matter_id;
    v_is_repeat := found;

    -- Never report success for values that were not written.
    if v_is_repeat and v_same_values is not true then
      return query select
        'conflict'::text, p_new_event_id, p_category_id, null::text, null::integer, null::integer, false;
      return;
    end if;
  end if;

  -- An in-place edit (or a repeated create) keeps its presiding magistrate;
  -- a new row gets the one docket_events_guard() would give it.
  if v_is_repeat or (p_event_id is not null and not v_is_adjournment) then
    v_presiding := v_old_presiding;
  else
    v_presiding := public.new_docket_event_presiding_magistrate(v_matter_id, p_event_id);
  end if;

  v_will_count := p_category_id is not null and p_event_status = 'scheduled' and v_presiding is not null;

  if v_will_count then
    -- B-05: one capacity decision per magistrate, category and day at a time.
    perform pg_advisory_xact_lock(hashtextextended(
      format('docket_capacity:%s:%s:%s', v_presiding, p_category_id, p_scheduled_date), 0));

    select s.daily_capacity into v_capacity
    from public.docket_capacity_settings s
    where s.owner_id = v_presiding and s.category_id = p_category_id;

    select c.name into v_category_name from public.docket_matter_categories c where c.id = p_category_id;

    v_count := public.docket_booked_count(v_presiding, p_category_id, p_scheduled_date, v_matter_id);

    if v_capacity is not null and v_count >= v_capacity and not p_acknowledge_override
      and not v_is_repeat
    then
      return query select
        'capacity_reached'::text,
        null::uuid,
        p_category_id,
        v_category_name,
        v_capacity,
        v_count,
        (v_count >= v_capacity);
      return;
    end if;
  end if;

  if v_is_adjournment then
    v_adjourn_label := 'Adjourned to ' || to_char(p_scheduled_date, 'FMDD Mon YYYY');
    update public.docket_events set
      event_status = 'completed',
      outcome_at_event = coalesce(nullif(btrim(coalesce(v_old_outcome, '')), ''), v_adjourn_label)
    where id = p_event_id;

    insert into public.docket_events (
      docket_matter_id, scheduled_date, scheduled_time, event_type,
      stage_at_event, outcome_at_event, orders_made_at_event, notes,
      location, event_status, category_id, created_by, presiding_magistrate_id
    ) values (
      v_matter_id, p_scheduled_date, p_scheduled_time, p_event_type,
      p_stage_at_event, p_outcome_at_event, p_orders_made_at_event, p_notes,
      p_location, p_event_status, p_category_id, (select auth.uid()), v_presiding
    )
    returning id into v_event_id;
  elsif p_event_id is not null then
    update public.docket_events set
      scheduled_date = p_scheduled_date,
      scheduled_time = p_scheduled_time,
      event_type = p_event_type,
      stage_at_event = p_stage_at_event,
      outcome_at_event = p_outcome_at_event,
      orders_made_at_event = p_orders_made_at_event,
      notes = p_notes,
      location = p_location,
      event_status = p_event_status,
      category_id = p_category_id
    where id = p_event_id
    returning id into v_event_id;
  elsif v_is_repeat then
    v_event_id := p_new_event_id;
  else
    insert into public.docket_events (
      id, docket_matter_id, scheduled_date, scheduled_time, event_type,
      stage_at_event, outcome_at_event, orders_made_at_event, notes,
      location, event_status, category_id, created_by, presiding_magistrate_id
    ) values (
      coalesce(p_new_event_id, gen_random_uuid()), v_matter_id, p_scheduled_date, p_scheduled_time, p_event_type,
      p_stage_at_event, p_outcome_at_event, p_orders_made_at_event, p_notes,
      p_location, p_event_status, p_category_id, (select auth.uid()), v_presiding
    )
    on conflict (id) do nothing
    returning id into v_event_id;

    -- The id is taken by a hearing on another matter. The caller may have no
    -- right to know that hearing, so say nothing about it.
    if v_event_id is null then
      raise exception 'This hearing could not be saved. Close this form and enter it again.'
        using errcode = '22023';
    end if;
  end if;

  if v_will_count and v_capacity is not null and v_count >= v_capacity and not v_is_repeat then
    insert into public.docket_capacity_overrides (
      docket_event_id, docket_matter_id, category_id, magistrate_profile_id, overridden_by,
      scheduled_date, configured_capacity, scheduled_count_at_override, reason
    ) values (
      v_event_id, v_matter_id, p_category_id, v_presiding, (select auth.uid()),
      p_scheduled_date, v_capacity, v_count + 1, nullif(btrim(coalesce(p_override_reason, '')), '')
    );
  end if;

  return query select
    'created'::text,
    v_event_id,
    p_category_id,
    v_category_name,
    v_capacity,
    case when v_will_count then v_count + 1 else v_count end,
    (v_will_count and v_capacity is not null and (v_count + 1) > v_capacity);
end;
$$;

revoke all on function public.schedule_docket_event_with_capacity(
  uuid, date, uuid, time, text, text, text, text, text, text, text, uuid, boolean, text, timestamptz,
  uuid
) from public, anon;
grant execute on function public.schedule_docket_event_with_capacity(
  uuid, date, uuid, time, text, text, text, text, text, text, text, uuid, boolean, text, timestamptz,
  uuid
) to authenticated;

comment on function public.schedule_docket_event_with_capacity(
  uuid, date, uuid, time, text, text, text, text, text, text, text, uuid, boolean, text, timestamptz,
  uuid
) is
  'Capacity-aware create/update for a single Docket Event. Requires can_edit_docket_matter (0141). Locks the matter, then takes an advisory lock per presiding magistrate, category and date before counting with docket_booked_count (0163), so concurrent bookings cannot overbook. Capacity belongs to the hearing''s presiding magistrate: the existing one for an in-place edit, new_docket_event_presiding_magistrate() for a new row. With p_expected_updated_at, an edit of a hearing changed since it was read returns status conflict and writes nothing (0163). Changing the date of a still-scheduled event is an adjournment (0119): the original row stays on its date as completed with outcome_at_event stamped Adjourned to …, and a new row is inserted for the new date. With p_new_event_id (0237), a create uses that id, so the same create sent again returns the hearing already saved and writes nothing, no second override record included; if the values differ from the saved hearing it returns status conflict and writes nothing. An id held by a hearing on another matter is refused.';
