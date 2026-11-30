-- =====================================================================
--  Self check-in by plate (20261201120000_talli_self_check_in).
--
--  The sign at each house has a QR code; on the night the driver types
--  their plate. Done when: a plate typed loosely matches; nothing is
--  answered when no night is live, nor for a site with no offer on it;
--  a booking in the scanned site's block is checked in by the new
--  self_checked_in_* columns and never by checked_in_at or property_id;
--  a plate booked in another block is offered every site tonight with
--  nothing marking the right one, and the answer is the same wherever
--  the car is booked; a miss after that, by pick or by calling at another
--  site's slug, gives up for good with one urgent alert, so the slugs
--  cannot be walked to find a car; a repeat changes nothing; a plate booked twice checks in the
--  booking here; no booking offers this block, the nearest block with
--  space, or nothing; and only the service role can call it. Rolled back.
--
--  Uses the fixture night in seed-test-nights.sql (live, two blocks:
--  Paice Ave = 86 Paice + 84 berm, Gribblehurst (test) = anchor +
--  neighbour) and the not-live second night.
-- =====================================================================
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(15);

create temp table fx (k text primary key, id uuid);
insert into fx values
  ('night',  '7e57e000-0000-4000-8000-000000000001'),
  ('night2', '7e57e000-0000-4000-8000-000000000002'),
  ('86',     '22222222-2222-2222-2222-222222222222'),
  ('berm',   '22222222-2222-2222-2222-222222222223'),
  ('ga',     '22222222-2222-2222-2222-2222222222a1'),
  ('gn',     '22222222-2222-2222-2222-2222222222a2');
create function pg_temp.fx(p_k text) returns uuid
language sql as $$ select id from fx where k = p_k $$;
create function pg_temp.slug(p_k text) returns text
language sql as $$ select slug from property where id = pg_temp.fx(p_k) $$;

-- A paid booking at a site tonight (or on another night), by plate as
-- typed at the time of booking.
create function pg_temp.book(p_site text, p_plate text, p_tier text default 'standard',
                             p_night text default 'night') returns uuid
language plpgsql as $$
declare v uuid;
begin
  v := hold_booking(pg_temp.fx(p_night), pg_temp.fx(p_site), p_tier,
                    'self.checkin@example.com', 'Invented Driver', '021 000 000', p_plate);
  update booking set status = 'paid', paid_at = now(), hold_expires_at = null where id = v;
  return v;
end $$;

-- Asked at the sign.
create function pg_temp.ask(p_site text, p_plate text, p_pick text default null) returns jsonb
language sql as $$ select self_check_in(pg_temp.slug(p_site), p_plate, pg_temp.slug(p_pick)) $$;

create function pg_temp.alerts(p_plate text) returns int
language sql as $$ select count(*)::int from gate_alert where plate = private.plate_key(p_plate) $$;

-- --------------------------------------------------------- plate_key
select is(
  array[private.plate_key('abc 123'), private.plate_key('ABC-123'), private.plate_key('abc123'),
        private.plate_key(' a.B c-1 2 3 '), private.plate_key(' - '), private.plate_key(null)],
  array['ABC123', 'ABC123', 'ABC123', 'ABC123', null, null],
  'plate_key normalises');

-- --------------------------------------------------------- not live
create temp table t_not_live (k text, answer jsonb);
select pg_temp.book('86', 'OTHER 1', 'priority', 'night2');
insert into property (host_id, name, address, active, lat, lng)
values ('11111111-1111-1111-1111-1111111111a1', 'TEST no offer', '1 Nooffer Street, Sandringham (test)',
        true, -36.8810, 174.7410);
insert into fx select 'nooffer', id from property where name = 'TEST no offer';
insert into t_not_live values
  ('other night', pg_temp.ask('86', 'other1')),
  ('no offer',    pg_temp.ask('nooffer', 'other1'));
update event set is_live = false where is_live;
insert into t_not_live values ('nothing live', pg_temp.ask('86', 'other1'));
select set_live_event(pg_temp.fx('night'));
select is(
  (select jsonb_object_agg(k, answer) from t_not_live),
  jsonb_build_object(
    'other night',  jsonb_build_object('result', 'no_booking',
                      'book', (select jsonb_build_object('event_id', pg_temp.fx('night'),
                                 'block_id', block_id, 'spots_left', sum(spots_left)::int)
                                 from v_block_tier_availability
                                where event_id = pg_temp.fx('night')
                                  and block_id = (select block_id from property where id = pg_temp.fx('86'))
                                group by block_id)),
    'no offer',     jsonb_build_object('result', 'not_live'),
    'nothing live', jsonb_build_object('result', 'not_live')),
  'not live');

-- --------------------------------------------------------- checked in here
create temp table b (k text primary key, id uuid);
insert into b values ('here', pg_temp.book('86', 'HERE 1'));
create temp table t_here as select pg_temp.ask('86', 'here-1') as answer;
select is(
  (select row(t.answer, bk.self_checked_in_at is not null, bk.self_checked_in_property_id,
              bk.checked_in_at, bk.property_id, pg_temp.alerts('here1'),
              (select row(a.kind, a.urgent, a.property_id, a.booking_id)::text
                 from gate_alert a where a.plate = 'HERE1'))::text
     from t_here t, booking bk where bk.id = (select id from b where k = 'here')),
  row(jsonb_build_object('result', 'checked_in', 'site', '86 Paice Avenue'), true, pg_temp.fx('86'),
      null::timestamptz, pg_temp.fx('86'), 1,
      row('checked_in', false, pg_temp.fx('86'), (select id from b where k = 'here'))::text)::text,
  'checked in here sets self_checked_in_at, not checked_in_at, not property_id');

-- --------------------------------------------------------- same block
-- Booked in the 86 Paice yard, parked on the 84 berm next door.
insert into b values ('paice', pg_temp.book('86', 'paice 2'));
create temp table t_block as select pg_temp.ask('berm', 'PAICE2') as answer;
select is(
  (select row(t.answer, bk.self_checked_in_property_id, bk.property_id, bk.booked_property_id,
              bk.checked_in_at)::text
     from t_block t, booking bk where bk.id = (select id from b where k = 'paice')),
  row(jsonb_build_object('result', 'checked_in', 'site', '84 Paice Avenue'), pg_temp.fx('berm'),
      pg_temp.fx('86'), pg_temp.fx('86'), null::timestamptz)::text,
  'same block counts');

-- --------------------------------------------------------- booked elsewhere
-- Two plates booked at different Gribblehurst sites, both scanned at 86
-- Paice: the answers must be identical, list every site tonight by
-- street, and carry nothing else.
insert into b values ('else1', pg_temp.book('ga', 'ELSE 1')), ('else3', pg_temp.book('gn', 'ELSE 3'));
create temp table t_else as
select pg_temp.ask('86', 'else1') as a1, pg_temp.ask('86', 'else3') as a3;
select is(
  (select jsonb_build_array(a1, a3,
            (select count(*)::int from booking
              where id in (select id from b where k in ('else1', 'else3'))
                and (self_checked_in_at is not null or self_checked_in_property_id is not null)),
            pg_temp.alerts('else1') + pg_temp.alerts('else3'))
     from t_else),
  (select jsonb_build_array(x, x, 0, 0) from (select jsonb_build_object('result', 'pick_site', 'sites',
     jsonb_build_array(
       jsonb_build_object('slug', pg_temp.slug('berm'), 'label', '84 Paice Avenue'),
       jsonb_build_object('slug', pg_temp.slug('86'),   'label', '86 Paice Avenue'),
       jsonb_build_object('slug', pg_temp.slug('ga'),   'label', 'Gribblehurst Road'),
       jsonb_build_object('slug', pg_temp.slug('gn'),   'label', 'Gribblehurst Road'))) as x) s),
  'booked elsewhere offers every site, names none');

-- --------------------------------------------------------- right pick
-- Booked at the Gribblehurst neighbour, scanned 86 Paice, picked the
-- Gribblehurst anchor: same block, so right.
insert into b values ('else2', pg_temp.book('gn', 'ELSE 2'));
create temp table t_pick as
select pg_temp.ask('86', 'else2') as scan, pg_temp.ask('86', 'else2', 'ga') as answer;
select is(
  (select row(t.scan->>'result', t.answer, bk.self_checked_in_property_id, bk.property_id, bk.checked_in_at,
              (select row(a.kind, a.urgent, a.property_id)::text from gate_alert a where a.plate = 'ELSE2'),
              (select wrong_picks from self_check_in_try where plate_key = 'ELSE2'))::text
     from t_pick t, booking bk where bk.id = (select id from b where k = 'else2')),
  row('pick_site', jsonb_build_object('result', 'checked_in', 'site', 'Gribblehurst Road'), pg_temp.fx('ga'),
      pg_temp.fx('gn'), null::timestamptz, row('checked_in', false, pg_temp.fx('ga'))::text, 1)::text,
  'right pick checks in');

-- --------------------------------------------------------- wrong pick
-- Booked at the Gribblehurst anchor, scanned 86 Paice (the free miss),
-- picked the berm. Gives up; a later right pick, and a scan at the right
-- site, still give up; one urgent alert at the scanned site, with no
-- booking on it.
insert into b values ('wrong', pg_temp.book('ga', 'WRONG 1'));
create temp table t_wrong as
select pg_temp.ask('86', 'wrong1')          as scan,
       pg_temp.ask('86', 'wrong1', 'berm') as first,
       pg_temp.ask('86', 'wrong1', 'ga')   as then_right,
       pg_temp.ask('ga', 'wrong1')         as at_the_site;
select is(
  (select row(t.scan->>'result', t.first, t.then_right, t.at_the_site,
              (select row(wrong_picks, gave_up_at is not null)::text from self_check_in_try
                where plate_key = 'WRONG1' and event_id = pg_temp.fx('night')),
              (select string_agg(row(a.kind, a.urgent, a.property_id, a.booking_id is null)::text, ';')
                 from gate_alert a where a.plate = 'WRONG1'),
              bk.self_checked_in_at, bk.self_checked_in_property_id)::text
     from t_wrong t, booking bk where bk.id = (select id from b where k = 'wrong')),
  row('pick_site', jsonb_build_object('result', 'gave_up'), jsonb_build_object('result', 'gave_up'),
      jsonb_build_object('result', 'gave_up'), row(2, true)::text,
      row('gave_up', true, pg_temp.fx('86'), true)::text, null::timestamptz, null::uuid)::text,
  'one wrong pick gives up and alerts urgent once');

-- --------------------------------------------------------- repeat
-- A double tap on Check in: the first time stands and one alert is
-- made. A double tap at the wrong sign is one miss, not two; a double
-- tap on the wrong pick after it gives up once, alerted once.
insert into b values ('twice', pg_temp.book('86', 'TWICE 1')), ('twice2', pg_temp.book('ga', 'TWICE 2'));
create temp table t_twice (n int, answer jsonb);
insert into t_twice values (1, pg_temp.ask('86', 'twice1'));
update booking set self_checked_in_at = '2026-01-01 00:00+13' where id = (select id from b where k = 'twice');
insert into t_twice values (2, pg_temp.ask('86', 'TWICE-1')),
                           (3, pg_temp.ask('86', 'twice2')),
                           (4, pg_temp.ask('86', 'twice2')),
                           (5, pg_temp.ask('86', 'twice2', 'berm')),
                           (6, pg_temp.ask('86', 'twice2', 'berm'));
select is(
  (select row((select array_agg(coalesce(answer->>'site', answer->>'result') order by n) from t_twice),
              (select answer from t_twice where n = 3) = (select answer from t_twice where n = 4),
              bk.self_checked_in_at, pg_temp.alerts('twice1'),
              (select wrong_picks from self_check_in_try where plate_key = 'TWICE2'),
              pg_temp.alerts('twice2'))::text
     from booking bk where bk.id = (select id from b where k = 'twice')),
  row(array['86 Paice Avenue', '86 Paice Avenue', 'pick_site', 'pick_site', 'gave_up', 'gave_up'],
      true, '2026-01-01 00:00+13'::timestamptz, 1, 2, 1)::text,
  'repeat is idempotent');

-- --------------------------------------------------------- double booking
insert into b values ('two86', pg_temp.book('86', 'TWO 1', 'priority')),
                     ('twoga', pg_temp.book('ga', 'TWO 1', 'priority'));
create temp table t_two as select pg_temp.ask('ga', 'two1') as answer;
select is(
  (select row(t.answer,
              (select self_checked_in_property_id from booking where id = (select id from b where k = 'twoga')),
              (select self_checked_in_at from booking where id = (select id from b where k = 'two86')),
              (select string_agg(a.booking_id::text, ';') from gate_alert a where a.plate = 'TWO1'))::text
     from t_two t),
  row(jsonb_build_object('result', 'checked_in', 'site', 'Gribblehurst Road'), pg_temp.fx('ga'),
      null::timestamptz, (select id from b where k = 'twoga')::text)::text,
  'double booking checks in the one here');

-- --------------------------------------------------------- walking the slugs
-- Nobody has to scan a sign to send its slug. A stranger with a plate
-- booked at the Gribblehurst neighbour calls at 86 Paice (the free miss),
-- then at the berm (the second miss: gave up), then at the right site:
-- still gave up, so where the car is never comes back. Nothing is
-- checked in, and one urgent alert is made, at the second slug.
insert into b values ('walk', pg_temp.book('gn', 'WALK 1', 'priority'));
create temp table t_walk as
select pg_temp.ask('86', 'walk1')   as first_slug,
       pg_temp.ask('berm', 'walk1') as second_slug,
       pg_temp.ask('gn', 'walk1')   as right_slug,
       pg_temp.ask('ga', 'walk1')   as same_block;
select is(
  (select row(t.first_slug->>'result', t.second_slug, t.right_slug, t.same_block,
              (select wrong_picks from self_check_in_try where plate_key = 'WALK1'),
              (select string_agg(row(a.kind, a.urgent, a.property_id)::text, ';')
                 from gate_alert a where a.plate = 'WALK1'),
              bk.self_checked_in_at)::text
     from t_walk t, booking bk where bk.id = (select id from b where k = 'walk')),
  row('pick_site', jsonb_build_object('result', 'gave_up'), jsonb_build_object('result', 'gave_up'),
      jsonb_build_object('result', 'gave_up'), 2,
      row('gave_up', true, pg_temp.fx('berm'))::text, null::timestamptz)::text,
  'direct calls at other slugs count as attempts');

-- --------------------------------------------------------- right first time
insert into b values ('first', pg_temp.book('gn', 'FIRST 1'));
create temp table t_first as select pg_temp.ask('gn', 'first 1') as answer;
select is(
  (select row(t.answer, bk.self_checked_in_property_id,
              (select row(wrong_picks, gave_up_at)::text from self_check_in_try where plate_key = 'FIRST1'))::text
     from t_first t, booking bk where bk.id = (select id from b where k = 'first')),
  row(jsonb_build_object('result', 'checked_in', 'site', 'Gribblehurst Road'), pg_temp.fx('gn'),
      row(0, null::timestamptz)::text)::text,
  'a correct first scan still checks in');

-- --------------------------------------------------------- not a match
-- Cancelled, expired, refunded and lapsed holds are not bookings tonight.
insert into b values ('cancelled', pg_temp.book('berm', 'GONE 1')),
                     ('refunded',  pg_temp.book('86', 'GONE 2', 'valet')),
                     ('lapsed',    hold_booking(pg_temp.fx('night'), pg_temp.fx('berm'), 'standard',
                                      'self.checkin@example.com', 'Invented Driver', null, 'GONE 3'));
update booking set status = 'cancelled' where id = (select id from b where k = 'cancelled');
update booking set status = 'refunded'  where id = (select id from b where k = 'refunded');
update booking set hold_expires_at = now() - interval '1 minute' where id = (select id from b where k = 'lapsed');
-- Asked first, counted after: one statement cannot see the rows its own
-- calls write.
create temp table t_gone as
select array[pg_temp.ask('berm', 'gone1')->>'result', pg_temp.ask('86', 'gone2')->>'result',
             pg_temp.ask('berm', 'gone3')->>'result', pg_temp.ask('86', 'gone3')->>'result'] as answers;
select is(
  (select answers || (select count(*)::text from self_check_in_try where plate_key like 'GONE%') from t_gone),
  array['no_booking', 'no_booking', 'no_booking', 'no_booking', '0'],
  'cancelled, refunded and lapsed bookings are not a match');

-- --------------------------------------------------------- no booking
-- Nothing is written for a plate nobody booked tonight: no alert, and no
-- try row for a stranger to fill the table with. This block while it has space; else the nearest block with space by
-- the distance between anchors (an invented far block sorts first by
-- name and order, so only distance puts Gribblehurst ahead of it);
-- nothing when no block has space or online sales have closed.
insert into block (name, sort_order) values ('Aardvark far (test)', -1);
insert into property (host_id, name, address, active, block_id, lat, lng)
values ('11111111-1111-1111-1111-1111111111a1', 'TEST far anchor', '1 Far Road, Onehunga (test)', true,
        (select id from block where name = 'Aardvark far (test)'), -36.9200, 174.7900);
insert into fx select 'far', id from property where name = 'TEST far anchor';
update block set anchor_property_id = pg_temp.fx('far') where name = 'Aardvark far (test)';
insert into event_offer (event_id, property_id, status) values (pg_temp.fx('night'), pg_temp.fx('far'), 'confirmed');
insert into offer_tier (event_offer_id, code, label, price_cents, zone_codes, bay_kind,
                        guarantees_clear_exit, sort_order, active, capacity, gate_reserve,
                        arrival_from, arrival_until, departure_by)
select o.id, 'standard', 'Standard', 3000, '{}'::text[], 'no_clear_exit', false, 1, true, 5, 0,
       e.starts_at - interval '3 hours', e.starts_at, e.starts_at + interval '4 hours'
  from event_offer o join event e on e.id = o.event_id
 where o.event_id = pg_temp.fx('night') and o.property_id = pg_temp.fx('far');

create function pg_temp.space(p_block uuid) returns jsonb
language sql as $$
  select jsonb_build_object('event_id', pg_temp.fx('night'), 'block_id', p_block,
                            'spots_left', sum(spots_left)::int)
    from v_block_tier_availability where event_id = pg_temp.fx('night') and block_id = p_block $$;

create temp table t_none (n int, answer jsonb, expect jsonb);
insert into t_none
select 1, pg_temp.ask('86', 'nobody1'), pg_temp.space((select block_id from property where id = pg_temp.fx('86')));

update offer_tier set manually_sold_out = true
 where event_offer_id in (select id from event_offer where event_id = pg_temp.fx('night')
                             and property_id in (pg_temp.fx('86'), pg_temp.fx('berm')));
-- The bookings above filled Gribblehurst; give it room, so it is the
-- near block with space and the far one is the one passed over.
update offer_tier set capacity = capacity + 3
 where code = 'standard'
   and event_offer_id = (select id from event_offer where event_id = pg_temp.fx('night')
                            and property_id = pg_temp.fx('ga'));
insert into t_none
select 2, pg_temp.ask('berm', 'nobody1'), pg_temp.space((select block_id from property where id = pg_temp.fx('ga')));

update offer_tier set manually_sold_out = true
 where event_offer_id in (select id from event_offer where event_id = pg_temp.fx('night'));
insert into t_none select 3, pg_temp.ask('86', 'nobody1'), 'null'::jsonb;

update offer_tier set manually_sold_out = false
 where event_offer_id in (select id from event_offer where event_id = pg_temp.fx('night'));
update event set online_sales_close_at = now() - interval '1 minute' where id = pg_temp.fx('night');
insert into t_none select 4, pg_temp.ask('86', 'nobody1'), 'null'::jsonb;

select is(
  (select row(jsonb_agg(answer order by n), pg_temp.alerts('nobody1'),
              (select count(*)::int from self_check_in_try where plate_key in ('NOBODY1', 'OTHER1')))::text
     from t_none),
  (select row(jsonb_agg(jsonb_build_object('result', 'no_booking', 'book', expect) order by n), 0, 0)::text
     from t_none),
  'no booking offers this block, or the nearest with space, or nothing');

-- --------------------------------------------------------- who may call
select ok(
  not has_function_privilege('anon', 'public.self_check_in(text, text, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.self_check_in(text, text, text)', 'execute')
  and has_function_privilege('service_role', 'public.self_check_in(text, text, text)', 'execute')
  and not has_function_privilege('anon', 'private.plate_key(text)', 'execute')
  and not has_function_privilege('authenticated', 'private.plate_key(text)', 'execute')
  and not exists (
    select 1
      from unnest(array['anon', 'authenticated']) r(role),
           unnest(array['public.gate_alert', 'public.self_check_in_try']) t(tbl),
           unnest(array['select', 'insert', 'update', 'delete']) p(priv)
     where has_table_privilege(r.role, t.tbl, p.priv)),
  'anon and authenticated cannot execute');

-- --------------------------------------------------------- a night left live
-- Tonight left live overnight. Its night runs to 04:00 on the next day in
-- Auckland; after that the sign is not live, whatever is_live still says.
-- HERE 1 is booked at 86 (checked in here, above); asking again repeats the answer.
create temp table t_stale (k text, answer jsonb);
-- An hour after the start: still the night, whatever the clock says now.
update event set starts_at = now() - interval '1 hour', gates_open_at = now() - interval '150 minutes',
                 expected_end_at = now() + interval '2 hours', online_sales_close_at = now() - interval '2 hours'
 where id = pg_temp.fx('night');
insert into t_stale values ('the night', pg_temp.ask('86', 'here-1'));
-- Thirty hours after the start: past 04:00 the next day, even across a
-- daylight-saving change.
update event set starts_at = now() - interval '30 hours', gates_open_at = now() - interval '31 hours 30 minutes',
                 expected_end_at = now() - interval '27 hours', online_sales_close_at = now() - interval '31 hours'
 where id = pg_temp.fx('night');
insert into t_stale values ('next morning', pg_temp.ask('86', 'here-1'));
select is(
  (select array_agg(answer ->> 'result' order by k) from t_stale),
  array['not_live', 'checked_in'],
  'a night left live is over at 04:00 the next day');

select * from finish();
rollback;
