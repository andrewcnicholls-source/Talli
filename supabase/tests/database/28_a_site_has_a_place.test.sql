-- =====================================================================
--  Every site has a place on the map (20261212100000_talli_a_site_has_a_place).
--
--  Customers book a driveway by tapping it on the map, so a site with no
--  position could never be sold. The database refuses one, and the Sites
--  page functions say so in words.
-- =====================================================================
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(7);

select is(
  (select count(*)::int from property where lat is null or lng is null),
  0, 'no site is without a position');

select throws_ok(
  $$ insert into property (host_id, name, address, active)
     values ((select host_id from property where id = reference_property()),
             'TEST nowhere', '1 Nowhere Road (test)', true) $$,
  '23514', null, 'a site cannot be added without one, however it is added');

select throws_like(
  $$ select add_site(jsonb_build_object(
       'name', 'TEST nowhere', 'address', '1 Nowhere Road (test)',
       'new_host_name', 'TEST nowhere host', 'new_block_name', 'TEST nowhere area')) $$,
  'POSITION_REQUIRED%', 'the Sites page is told a new site needs a map position');

select lives_ok(
  $$ select add_site(jsonb_build_object(
       'name', 'TEST somewhere', 'address', '1 Somewhere Road (test)',
       'lat', -36.8812, 'lng', 174.7415,
       'new_host_name', 'TEST somewhere host', 'new_block_name', 'TEST somewhere area')) $$,
  'with one it is added');

select throws_like(
  $$ select save_site_details('22222222-2222-2222-2222-2222222222a2',
       jsonb_build_object('lat', null, 'lng', null)) $$,
  'POSITION_REQUIRED%', 'a position can be changed but never cleared');

select lives_ok(
  $$ select save_site_details('22222222-2222-2222-2222-2222222222a2',
       jsonb_build_object('walk_minutes', 10)) $$,
  'saving other details leaves the position alone');

select lives_ok(
  $$ select save_site_details('22222222-2222-2222-2222-2222222222a2',
       jsonb_build_object('lat', -36.88079, 'lng', 174.74249)) $$,
  'and a new position is saved');

select * from finish();
rollback;
