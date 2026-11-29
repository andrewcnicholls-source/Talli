-- =====================================================================
--  Correcting an event's start time (20261201110000_talli_set_event_time).
--
--  Done when: set_event_starts_at changes event.starts_at and nothing
--  else (the arrival windows on the offers and the online close stay
--  where they were), it answers with the new time, it refuses a night
--  that has finished (EVENT_OVER) and one that does not exist, and
--  the browser roles cannot call it. Rolled back.
--
--  Uses the fixture night in seed-test-nights.sql.
-- =====================================================================
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(11);

create temp table fx (k text primary key, id uuid);
insert into fx values ('night', '7e57e000-0000-4000-8000-000000000001');
create function pg_temp.fx(p_k text) returns uuid
language sql as $$ select id from fx where k = p_k $$;

create temp table before as
select e.starts_at, e.gates_open_at, e.expected_end_at, e.online_sales_close_at, e.status,
       (select string_agg(t.id::text || t.arrival_from::text, ',' order by t.id)
          from offer_tier t join event_offer o on o.id = t.event_offer_id
         where o.event_id = e.id) as tiers
  from event e where e.id = pg_temp.fx('night');

select is(set_event_starts_at(pg_temp.fx('night'), '2026-12-17 19:30+13'::timestamptz),
  '2026-12-17 19:30+13'::timestamptz, 'it answers with the new start');
select is((select starts_at from event where id = pg_temp.fx('night')),
  '2026-12-17 19:30+13'::timestamptz, 'the start has moved');

select is((select gates_open_at from event where id = pg_temp.fx('night')),
  (select gates_open_at from before), 'gates open is as it was');
select is((select expected_end_at from event where id = pg_temp.fx('night')),
  (select expected_end_at from before), 'expected end is as it was');
select is((select online_sales_close_at from event where id = pg_temp.fx('night')),
  (select online_sales_close_at from before), 'online close is as it was');
select is((select status from event where id = pg_temp.fx('night')),
  (select status from before), 'the status is as it was');
select is((select string_agg(t.id::text || t.arrival_from::text, ',' order by t.id)
             from offer_tier t join event_offer o on o.id = t.event_offer_id
            where o.event_id = pg_temp.fx('night')),
  (select tiers from before), 'every arrival window is as it was');

select ok(set_event_starts_at(pg_temp.fx('night'), '2026-12-17 20:00+13'::timestamptz,
  '00000000-0000-4000-8000-0000000000aa'::uuid) is not null, 'the caller may be named');

update event set status = 'closed' where id = pg_temp.fx('night');
select throws_ok(
  format('select set_event_starts_at(%L, now())', pg_temp.fx('night')),
  'EVENT_OVER: That night has finished.', 'a closed night is refused');
select throws_ok(
  $$select set_event_starts_at('00000000-0000-4000-8000-00000000dead', now())$$,
  'NO_EVENT: no such event', 'no such night');

set local role authenticated;
select throws_ok(
  $$select set_event_starts_at('7e57e000-0000-4000-8000-000000000001', now())$$,
  '42501', null, 'a signed-in browser cannot call it');
reset role;

select * from finish();
rollback;
