-- =====================================================================
--  Extras only at sites that hand them over
--  (20261201100000_talli_site_sells_extras).
--
--  Done when: a site is a place that sells extras or it is not, 86 Paice
--  Ave is, a new site is not until someone says so; add_booking_addons
--  refuses a booking at a site that does not, by name, whatever channel
--  it comes through; and the booking page's view says per area whether
--  anything is sold there. Rolled back.
--
--  Uses the fixture night in seed-test-nights.sql and the invented second
--  area in seed-test-block.sql.
-- =====================================================================
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(17);

create temp table fx (k text primary key, id uuid);
insert into fx values
  ('night', '7e57e000-0000-4000-8000-000000000001'),
  ('paice', '22222222-2222-2222-2222-222222222222'),
  ('anchor', '22222222-2222-2222-2222-2222222222a1'),
  ('neigh', '22222222-2222-2222-2222-2222222222a2');

create function pg_temp.fx(p_k text) returns uuid
language sql as $$ select id from fx where k = p_k $$;

-- ------------------------------------------------------- the setting
select is((select sells_extras from property where id = pg_temp.fx('paice')), true,
  '86 Paice Ave sells extras');
select is((select sells_extras from property where id = pg_temp.fx('anchor')), false,
  'the second area''s sites do not');
select is((select count(*)::int from property where sells_extras
            and id <> pg_temp.fx('paice')), 0,
  'and nothing else does until someone says so');

-- ----------------------------------------------------- the server says no
insert into fx values ('at_paice', sell_at_gate(pg_temp.fx('night'), pg_temp.fx('paice'),
  'standard', 'cash', 'EXT001'));
insert into fx values ('at_anchor', sell_at_gate(pg_temp.fx('night'), pg_temp.fx('anchor'),
  'standard', 'cash', 'EXT002'));

select lives_ok($$ select add_booking_addons(pg_temp.fx('at_paice'),
  '[{"code":"earplugs","qty":2}]'::jsonb, 'gate') $$,
  'extras can be added to a booking at 86 Paice Ave');
select is((select addons_cents from booking where id = pg_temp.fx('at_paice')), 500,
  'and are priced as before');

select throws_ok($$ select add_booking_addons(pg_temp.fx('at_anchor'),
  '[{"code":"earplugs","qty":1}]'::jsonb, 'gate') $$,
  '23514', 'EXTRAS_NOT_HERE: Extras are not available at TEST Gribblehurst anchor.',
  'at the gate, a site that does not sell extras refuses them, naming itself');
select throws_ok($$ select add_booking_addons(pg_temp.fx('at_anchor'),
  '[{"code":"earplugs","qty":1}]'::jsonb, 'online') $$,
  '23514', 'EXTRAS_NOT_HERE: Extras are not available at TEST Gribblehurst anchor.',
  'and online');
select is((select count(*)::int from booking_addon where booking_id = pg_temp.fx('at_anchor')), 0,
  'nothing was written');

-- No extras asked for is not asking for extras, anywhere.
select lives_ok($$ select add_booking_addons(pg_temp.fx('at_anchor'), '[]'::jsonb, 'gate') $$,
  'an empty order is fine at any site');

-- The booking's site is where the car is, so it is what counts: switch a
-- site on and the same request goes through.
update property set sells_extras = true where id = pg_temp.fx('anchor');
select lives_ok($$ select add_booking_addons(pg_temp.fx('at_anchor'),
  '[{"code":"earplugs","qty":1}]'::jsonb, 'gate') $$,
  'a site switched on to sell extras takes them');
update property set sells_extras = false where id = pg_temp.fx('anchor');

-- ----------------------------------------------------------- the view
select is((select bool_or(sells_extras) from v_block_tier_availability
            where block_name = 'Paice Ave'), true,
  'the booking page is told the Paice area sells extras');
select is((select bool_or(sells_extras) from v_block_tier_availability
            where block_name = 'Gribblehurst (test)'), false,
  'and that the second area does not');

-- ------------------------------------- choosing a site for a car with extras
-- An area where one site sells extras and the other does not, as 86 Paice
-- and the berm are. The neighbour sells; the anchor, which is preferred,
-- does not.
create function pg_temp.blk() returns uuid
language sql as $$ select id from block where name = 'Gribblehurst (test)' $$;

update property set sells_extras = true where id = pg_temp.fx('neigh');

select is(pick_block_property(pg_temp.fx('night'), pg_temp.blk(), 'standard', false),
  pg_temp.fx('anchor'), 'without extras the anchor is still chosen first');
select is(pick_block_property(pg_temp.fx('night'), pg_temp.blk(), 'standard', true),
  pg_temp.fx('neigh'), 'with extras, the site that sells them is chosen instead');
select is(pick_block_property(pg_temp.fx('night'), pg_temp.blk(), 'standard'),
  pg_temp.fx('anchor'), 'the three-argument form is as it was');

-- The site that sells extras is full: the car with extras is placed nowhere,
-- never at the site that cannot hand them over.
update offer_tier set capacity = 0
 where code = 'standard'
   and event_offer_id = (select id from event_offer
                          where event_id = pg_temp.fx('night') and property_id = pg_temp.fx('neigh'));
select ok(pick_block_property(pg_temp.fx('night'), pg_temp.blk(), 'standard', true) is null,
  'the site that sells extras is full: no site is picked for extras');
select is(pick_block_property(pg_temp.fx('night'), pg_temp.blk(), 'standard', false),
  pg_temp.fx('anchor'), 'while a car without extras still has the anchor');

select * from finish();
rollback;
