-- ============================================================================
-- Rollback for 0237_schedule_docket_event_repeat_safe.sql. NOT a migration:
-- nothing applies this file by itself. Run it by hand, in one transaction:
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -1 -f supabase/rollbacks/0237_schedule_docket_event_repeat_safe.sql
--
-- Restores schedule_docket_event_with_capacity() exactly as 0163 left it.
-- It changes no rows: hearings and override records already saved stay.
--
-- First: no live front end may still send p_new_event_id. Without the
-- parameter, a call that sends it finds no function, and nothing is saved.
-- After: the migration history still lists 0237 as applied. To apply it
-- again, mark it first: supabase migration repair --status reverted 0237
-- ============================================================================

drop function public.schedule_docket_event_with_capacity(
  uuid, date, uuid, time, text, text, text, text, text, text, text, uuid, boolean, text, timestamptz,
  uuid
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
  p_expected_updated_at timestamptz default null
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
begin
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
  end if;

  -- An in-place edit keeps its presiding magistrate; a new row gets the
  -- one docket_events_guard() would give it.
  if p_event_id is not null and not v_is_adjournment then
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

    if v_capacity is not null and v_count >= v_capacity and not p_acknowledge_override then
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
  else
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
  end if;

  if v_will_count and v_capacity is not null and v_count >= v_capacity then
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
  uuid, date, uuid, time, text, text, text, text, text, text, text, uuid, boolean, text, timestamptz
) from public, anon;
grant execute on function public.schedule_docket_event_with_capacity(
  uuid, date, uuid, time, text, text, text, text, text, text, text, uuid, boolean, text, timestamptz
) to authenticated;

comment on function public.schedule_docket_event_with_capacity(
  uuid, date, uuid, time, text, text, text, text, text, text, text, uuid, boolean, text, timestamptz
) is
  'Capacity-aware create/update for a single Docket Event. Requires can_edit_docket_matter (0141). Locks the matter, then takes an advisory lock per presiding magistrate, category and date before counting with docket_booked_count (0163), so concurrent bookings cannot overbook. Capacity belongs to the hearing''s presiding magistrate: the existing one for an in-place edit, new_docket_event_presiding_magistrate() for a new row. With p_expected_updated_at, an edit of a hearing changed since it was read returns status conflict and writes nothing (0163). Changing the date of a still-scheduled event is an adjournment (0119): the original row stays on its date as completed with outcome_at_event stamped Adjourned to …, and a new row is inserted for the new date.';
