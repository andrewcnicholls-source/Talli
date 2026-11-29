-- =====================================================================
--  An event's start time can be corrected (Task 6, December release).
--
--  A wrong guess at a concert's start time sent people early, and there
--  was no way to change it once the night was made. This moves
--  event.starts_at and nothing else: the arrival windows on the offers
--  and the online close were set from the old time and stay as they are,
--  because Andrew set some of them by hand. The screen says so.
--
--  A finished night is refused. p_by is the host_user who made the
--  change, passed by gate-ops like every other write; there is no event
--  audit table to record it in, so it is accepted and unused for now.
--
--  Additive: one new function, nothing replaced.
-- =====================================================================
create or replace function public.set_event_starts_at(
  p_event_id  uuid,
  p_starts_at timestamptz,
  p_by        uuid default null
) returns timestamptz
language plpgsql
set search_path to 'public'
as $function$
declare v_status text;
begin
  if p_starts_at is null then
    raise exception 'BAD_TIME: a start time is required'
      using errcode = 'check_violation';
  end if;

  select status into v_status from event where id = p_event_id;
  if not found then
    raise exception 'NO_EVENT: no such event'
      using errcode = 'check_violation';
  end if;
  if v_status = 'closed' then
    raise exception 'EVENT_OVER: That night has finished.'
      using errcode = 'check_violation';
  end if;

  update event set starts_at = p_starts_at where id = p_event_id;
  return p_starts_at;
end;
$function$;

revoke all on function public.set_event_starts_at(uuid, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.set_event_starts_at(uuid, timestamptz, uuid)
  to service_role;
