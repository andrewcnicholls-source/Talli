-- =====================================================================
--  Book a driveway, not an area (20261211100000_talli_book_a_driveway).
--
--  The booking page reads v_site_tier_availability: one row per confirmed
--  driveway and type, its own spaces and price. Every driveway's spaces
--  add up to what the block view says for the area.
--
--  Uses the fixture nights in seed-test-nights.sql, as they are seeded.
-- =====================================================================
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(7);

select is(
  (select reloptions @> array['security_invoker=true'] from pg_class
    where oid = 'public.v_site_tier_availability'::regclass),
  true, 'the view runs as the caller');

select is(
  (select count(*)::int from (
     select event_id, property_id, code from v_site_tier_availability
      group by 1, 2, 3 having count(*) > 1) d),
  0, 'one row per driveway and type');

select is(
  (select count(distinct property_id)::int from v_site_tier_availability
    where event_id = '7e57e000-0000-4000-8000-000000000001'
      and block_name = 'Gribblehurst (test)'),
  (select count(*)::int from event_offer o join property p on p.id = o.property_id
     join block b on b.id = p.block_id
    where o.event_id = '7e57e000-0000-4000-8000-000000000001'
      and o.status = 'confirmed' and p.active and b.name = 'Gribblehurst (test)'),
  'every confirmed driveway in an area is listed on its own');

select is(
  (select coalesce(sum(spots_left), 0)::int from v_site_tier_availability s
    where s.event_id = '7e57e000-0000-4000-8000-000000000001'),
  (select coalesce(sum(spots_left), 0)::int from v_block_tier_availability b
    where b.event_id = '7e57e000-0000-4000-8000-000000000001'),
  'the driveways add up to what the areas say');

-- A driveway that has not confirmed the night is not sold.
update event_offer o set status = 'pending'
  from property p
 where p.id = o.property_id and p.name = 'TEST Gribblehurst neighbour'
   and o.event_id = '7e57e000-0000-4000-8000-000000000001';
select is(
  (select count(*)::int from v_site_tier_availability
    where event_id = '7e57e000-0000-4000-8000-000000000001'
      and site_name = 'TEST Gribblehurst neighbour'),
  0, 'a driveway that has not confirmed is not on sale');

set local role anon;
select ok(
  (select count(*) from v_site_tier_availability
    where event_id = '7e57e000-0000-4000-8000-000000000001') > 0,
  'the public can read it');
select is(
  (select count(*)::int from information_schema.columns
    where table_name = 'v_site_tier_availability'
      and column_name ~ '(gate|reserve|capacity|spots_left_gate)'),
  0, 'and no column that would say how many are held for the gate');
reset role;

select * from finish();
rollback;
