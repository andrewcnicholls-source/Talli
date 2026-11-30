-- =====================================================================
--  Hosts paid for the cars at their own site (20261201150000_talli_pay_by_site).
--
--  Done when: a car moved from one site to another pays the site it
--  parked at; at 30 / 0 / 70 two sites with $100 and $40 net give host
--  lines of $70.00 and $28.00 and Talli $42.00; odd cents and refunds
--  still add up to the takings to the cent; the wardens' split is
--  harmless at $0; and a night already settled under 'spaces' reads back
--  exactly as it was, and keeps 'spaces' when reopened and settled again.
--
--  Nights of their own on the two Gribblehurst (test) sites from
--  seed-test-block.sql (TEST Host A at the anchor, TEST Host B at the
--  neighbour), each confirmed for 3 Standard and 2 Priority. Cash
--  bookings written straight into the table, so no card surcharge
--  muddies the cents being proved.
-- =====================================================================
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(56);

create temp table fx (k text primary key, id uuid);
create temp table seen (k text primary key, v jsonb);
insert into fx values
  ('night',  '7e57e000-0000-4000-8000-0000000000c1'),
  ('old',    '7e57e000-0000-4000-8000-0000000000c2'),
  ('anchor', '22222222-2222-2222-2222-2222222222a1'),
  ('neigh',  '22222222-2222-2222-2222-2222222222a2'),
  ('hostA',  '11111111-1111-1111-1111-1111111111a1'),
  ('hostB',  '11111111-1111-1111-1111-1111111111a2');
insert into fx select 'block', id from block where name = 'Gribblehurst (test)';
insert into fx values ('w1', gen_random_uuid());

create function pg_temp.fx(p_k text) returns uuid
language sql as $$ select id from fx where k = p_k $$;

create function pg_temp.split(p_talli int, p_wpark int, p_host int, p_wext int) returns void
language sql as $$
  select null::void from (select save_settlement_setting(jsonb_build_object(
    'talli_parking_bps', p_talli, 'warden_parking_bps', p_wpark,
    'host_parking_bps', p_host, 'warden_extras_bps', p_wext), null)) x
$$;

insert into host_user (id, host_id, email, role, scope, active)
values (pg_temp.fx('w1'), pg_temp.fx('hostA'), 't12.warden@example.com', 'staff', 'blocks', true);

-- A night on sale, both Gribblehurst sites confirmed.
create function pg_temp.night(p_k text, p_days int) returns void
language plpgsql as $$
begin
  insert into event (id, name, venue, starts_at, gates_open_at, expected_end_at,
                     online_sales_close_at, status)
  select pg_temp.fx(p_k), 'TEST — Pay by site ' || p_k, 'Eden Park', s, s - interval '90 minutes',
         s + interval '3 hours', s - interval '1 hour', 'on_sale'
    from (select date_trunc('day', now()) + make_interval(days => p_days) + interval '7 hours' as s) t;
  insert into event_offer (event_id, property_id, status)
  values (pg_temp.fx(p_k), pg_temp.fx('anchor'), 'confirmed'),
         (pg_temp.fx(p_k), pg_temp.fx('neigh'), 'confirmed');
  insert into offer_tier (event_offer_id, code, label, price_cents, zone_codes, bay_kind,
                          guarantees_clear_exit, sort_order, active, capacity, gate_reserve,
                          arrival_from, arrival_until, departure_by)
  select o.id, v.code, v.label, v.price, '{}'::text[], v.kind, v.code <> 'standard', v.sort, true,
         v.cap, v.reserve, e.starts_at - interval '3 hours', e.starts_at, e.starts_at + interval '4 hours'
    from event_offer o join event e on e.id = o.event_id
    cross join (values ('standard', 'Standard', 4000, 'no_clear_exit', 1, 3, 0),
                       ('priority', 'Priority exit', 5000, 'free_exit', 2, 2, 1))
         as v(code, label, price, kind, sort, cap, reserve)
   where o.event_id = pg_temp.fx(p_k);
end $$;

-- A paid cash booking, booked and parked at p_site.
create function pg_temp.book(p_night text, p_site text, p_amount int, p_addons int default 0)
returns uuid
language sql as $$
  insert into booking (event_id, property_id, booked_property_id, tier_code, customer_email,
                       vehicle_rego, amount_cents, addons_cents, surcharge_cents, channel,
                       status, payment_method, paid_at, cash_collected_by)
  values (pg_temp.fx(p_night), pg_temp.fx(p_site), pg_temp.fx(p_site), 'standard',
          't12.test@example.com', 'T12' || upper(substr(md5(random()::text), 1, 5)),
          p_amount, p_addons, 0, 'gate', 'paid', 'cash', now(), pg_temp.fx('w1'))
  returning id
$$;

create function pg_temp.blk(p_night text) returns jsonb
language sql as $$
  select (select b from jsonb_array_elements(settlement_report(pg_temp.fx(p_night)) -> 'blocks') b
           where b ->> 'block_id' = pg_temp.fx('block')::text)
$$;
create function pg_temp.fig(p_night text default 'night') returns jsonb
language sql as $$ select pg_temp.blk(p_night) -> 'figures' $$;
create function pg_temp.c(p_key text, p_night text default 'night') returns bigint
language sql as $$ select (pg_temp.fig(p_night) ->> p_key)::bigint $$;
create function pg_temp.owed(p_host text, p_night text default 'night') returns bigint
language sql as $$
  select (h ->> 'amount_cents')::bigint
    from jsonb_array_elements(pg_temp.fig(p_night) -> 'hosts') h
   where h ->> 'host_id' = pg_temp.fx(p_host)::text
$$;
create function pg_temp.adds_up(p_night text default 'night') returns boolean
language sql as $$
  select pg_temp.c('talli_cents', p_night) + pg_temp.c('wardens_cents', p_night)
           + pg_temp.c('hosts_cents', p_night) = pg_temp.c('net_cents', p_night)
     and pg_temp.c('hosts_cents', p_night) = (select sum((h ->> 'amount_cents')::bigint)
                                                from jsonb_array_elements(pg_temp.fig(p_night) -> 'hosts') h)
$$;

-- ------------------------------------------------------------ the shape
select has_column('night_settlement', 'host_rule', 'a settled night keeps the rule it was settled by');
select col_default_is('night_settlement', 'host_rule', 'spaces',
  'rows from before this release are ''spaces''');
select col_not_null('night_settlement', 'host_rule', 'and every row has one');
select throws_like($$ insert into night_settlement (event_id, block_id, talli_parking_bps,
                        warden_parking_bps, host_parking_bps, warden_extras_bps, figures, host_rule)
                      select id, (select id from fx where k = 'block'), 0, 0, 0, 0, '{}', 'by_whim'
                        from event limit 1 $$,
  '%host_rule%', 'and it is one of the two rules');

-- ---------------------------------------------- $100 and $40 at 30 / 0 / 70
do $$ begin perform pg_temp.split(3000, 0, 7000, 0); end $$;
do $$ begin perform pg_temp.night('night', 31); end $$;
insert into fx values ('a60', pg_temp.book('night', 'anchor', 6000)),
                      ('a40', pg_temp.book('night', 'anchor', 4000)),
                      ('n40', pg_temp.book('night', 'neigh', 4000));

select is(private.night_host_rule(pg_temp.fx('night')), 'own_cars',
  'a night not settled before this release is paid by own cars');
select is(pg_temp.fig() ->> 'host_rule', 'own_cars', 'and its figures say so');
select is(pg_temp.c('parking_cents'), 14000::bigint, '$140 of parking in the block');
select is(pg_temp.owed('hostA'), 7000::bigint, 'the anchor''s host: 70% of its $100, $70.00');
select is(pg_temp.owed('hostB'), 2800::bigint, 'the neighbour''s host: 70% of its $40, $28.00');
select is(pg_temp.c('hosts_cents'), 9800::bigint, 'the hosts together, $98.00');
select is(pg_temp.c('wardens_cents'), 0::bigint, 'the wardens nothing');
select is(pg_temp.c('talli_cents'), 4200::bigint, 'and Talli $42.00');
select is((pg_temp.fig() -> 'parking_pool' ->> 'talli_cents')::bigint, 4200::bigint,
  'all of it from the parking pool');
select ok(pg_temp.adds_up(), 'the shares add up to the takings');
select is((select (s ->> 'parking_cents')::bigint
             from jsonb_array_elements(pg_temp.fig() -> 'hosts') h,
                  jsonb_array_elements(h -> 'sites') s
            where s ->> 'property_id' = pg_temp.fx('anchor')::text), 10000::bigint,
  'each site shows the parking it took');

-- "N cars parked": a no-show or a refund paid, but no car parked.
create function pg_temp.cars(p_site text) returns bigint
language sql as $$
  select (s ->> 'cars')::bigint
    from jsonb_array_elements(pg_temp.fig() -> 'hosts') h, jsonb_array_elements(h -> 'sites') s
   where s ->> 'property_id' = pg_temp.fx(p_site)::text
$$;
select is(pg_temp.cars('anchor'), 2::bigint, 'two cars parked at the anchor');
update booking set status = 'no_show' where id = pg_temp.fx('a40');
select is(pg_temp.cars('anchor'), 1::bigint, 'a no-show is not a car parked');
update booking set status = 'refunded' where id = pg_temp.fx('a40');
select is(pg_temp.cars('anchor'), 1::bigint, 'nor is a refunded booking');
update booking set status = 'paid' where id = pg_temp.fx('a40');

-- Extras are Talli's at 0%.
update booking set addons_cents = 1000 where id = pg_temp.fx('n40');
select is(pg_temp.c('extras_cents'), 1000::bigint, 'a $10 extra');
select is(pg_temp.c('talli_cents'), 5200::bigint, 'is all Talli''s');
select is(pg_temp.owed('hostB'), 2800::bigint, 'and none of it the host''s');
update booking set addons_cents = 0 where id = pg_temp.fx('n40');

-- ------------------------------------------------- a car moved from A to B
update booking set property_id = pg_temp.fx('neigh') where id = pg_temp.fx('a40');
select is(pg_temp.owed('hostA'), 4200::bigint, 'a car moved off the anchor: its host loses that car''s 70%');
select is(pg_temp.owed('hostB'), 5600::bigint, 'and the site it parked at gains it');
select is(pg_temp.c('talli_cents'), 4200::bigint, 'Talli''s share does not move');
-- Where it was booked counts for nothing; where it parked is everything.
update booking set booked_property_id = pg_temp.fx('neigh'), property_id = pg_temp.fx('anchor')
 where id = pg_temp.fx('a40');
select is(pg_temp.owed('hostA'), 7000::bigint, 'booked at the neighbour, parked at the anchor: the anchor is paid');
update booking set booked_property_id = pg_temp.fx('anchor') where id = pg_temp.fx('a40');

-- ------------------------------------------------------------ odd cents
update booking set amount_cents = 3333 where id = pg_temp.fx('a60');
update booking set amount_cents = 1    where id = pg_temp.fx('a40');
update booking set amount_cents = 4001 where id = pg_temp.fx('n40');
-- 70% of 3334 is 2333.8; of 4001 is 2800.7. Each rounds down.
select is(pg_temp.owed('hostA'), 2333::bigint, 'odd cents: the anchor''s host is rounded down to $23.33');
select is(pg_temp.owed('hostB'), 2800::bigint, 'and the neighbour''s to $28.00');
select is(pg_temp.c('talli_cents'), 2202::bigint, 'Talli has the rest, the 1.5c of rounding with it');
select ok(pg_temp.adds_up(), 'odd cents add up to the takings to the cent');

-- With wardens and extras in the split as well, forty times over.
do $$ begin perform pg_temp.split(2500, 1500, 6000, 1000); end $$;
create function pg_temp.always_adds_up() returns integer
language plpgsql as $$
declare i int; bad int := 0;
begin
  for i in 1 .. 40 loop
    update booking set amount_cents = 100 + floor(random() * 9900)::int,
                       addons_cents = floor(random() * 3) * (100 + floor(random() * 900)::int)
     where event_id = pg_temp.fx('night');
    update booking set refunded_cents = floor(random() * 2) * floor(random() * 3000)::int
     where id = pg_temp.fx('n40');
    if not pg_temp.adds_up() then bad := bad + 1; end if;
  end loop;
  return bad;
end $$;
select is(pg_temp.always_adds_up(), 0, 'forty odd-cent nights with refunds at 25/15/60, every one to the cent');

-- ------------------------------------------------------------- refunds
do $$ begin perform pg_temp.split(3000, 0, 7000, 0); end $$;
update booking set amount_cents = 6000, addons_cents = 0, refunded_cents = 0 where id = pg_temp.fx('a60');
update booking set amount_cents = 4000, addons_cents = 0, refunded_cents = 0 where id = pg_temp.fx('a40');
update booking set amount_cents = 4000, addons_cents = 0, refunded_cents = 0 where id = pg_temp.fx('n40');
select is(record_refund(pg_temp.fx('n40'), 1500), 1500, 'a $15 refund at the neighbour');
select is(pg_temp.owed('hostB'), 1750::bigint, 'its host is paid 70% of the $25 kept');
select is(pg_temp.owed('hostA'), 7000::bigint, 'the other site''s host is not touched');
select is(pg_temp.c('talli_cents'), 4200 - 450::bigint, 'and Talli''s 30% of the refund comes off Talli');
select ok(pg_temp.adds_up(), 'after a refund the shares still add up');
update booking set status = 'refunded' where id = pg_temp.fx('a40');
select is(pg_temp.owed('hostA'), 4200::bigint, 'a full refund at the anchor: that car pays its host nothing');
select ok(pg_temp.adds_up(), 'and it still adds up');

-- -------------------------------------------- the wardens' split at $0
select lives_ok(format($$ select save_warden_allocation(%L, %L, '[]'::jsonb, null) $$,
                       pg_temp.fx('night'), pg_temp.fx('block')),
  'with nothing to the wardens, an empty split is saved');
select lives_ok(format($$ select save_warden_allocation(%L, %L, '[{"host_user_id":"%s","amount_cents":0}]'::jsonb, null) $$,
                       pg_temp.fx('night'), pg_temp.fx('block'), pg_temp.fx('w1')),
  'and so is a split of zeros');
select is((select count(*)::int from warden_allocation where event_id = pg_temp.fx('night')), 0,
  'which leaves nothing allocated');
select throws_like(format($$ select save_warden_allocation(%L, %L, '[{"host_user_id":"%s","amount_cents":1}]'::jsonb, null) $$,
                          pg_temp.fx('night'), pg_temp.fx('block'), pg_temp.fx('w1')),
  '%ALLOCATION_NOT_EQUAL%', 'a cent to a warden is still refused');

-- ------------------------------------------------- settling under own_cars
update event set status = 'closed' where id = pg_temp.fx('night');
select lives_ok(format($$ select settle_night(%L, %L, null) $$, pg_temp.fx('night'), pg_temp.fx('block')),
  'a closed night with nothing for the wardens settles with no split');
select is((select host_rule from night_settlement where event_id = pg_temp.fx('night')), 'own_cars',
  'it is stored as settled by own cars');
insert into seen values ('settled', pg_temp.fig());
update booking set property_id = pg_temp.fx('neigh') where id = pg_temp.fx('a60');
select is(pg_temp.fig(), (select v from seen where k = 'settled'),
  'a car moved after settling rewrites nothing');
select lives_ok(format($$ select reopen_settlement(%L, %L, null) $$, pg_temp.fx('night'), pg_temp.fx('block')),
  'reopened');
select is((select host_rule from night_settlement where event_id = pg_temp.fx('night')), 'own_cars',
  'a reopened night keeps its rule');

-- ---------------------------------- a night settled under 'spaces' before
-- As it was before this release: settled at 30 / 20 / 50, hosts' half by
-- spaces provided, every car at the anchor. The row is written as the old
-- settle_night wrote it — no host_rule — so it takes the column default.
do $$ begin perform pg_temp.night('old', 32); end $$;
do $$ begin perform pg_temp.book('old', 'anchor', 4000) from generate_series(1, 4); end $$;
update event set status = 'closed' where id = pg_temp.fx('old');
do $$ begin perform pg_temp.split(3000, 2000, 5000, 1000); end $$;
insert into seen values ('old', private.block_figures(pg_temp.fx('old'), pg_temp.fx('block'),
                                3000, 2000, 5000, 1000, 'spaces') - 'host_rule');
insert into night_settlement (event_id, block_id, is_settled, talli_parking_bps,
       warden_parking_bps, host_parking_bps, warden_extras_bps, figures)
values (pg_temp.fx('old'), pg_temp.fx('block'), true, 3000, 2000, 5000, 1000,
        (select v from seen where k = 'old'));

select is((select host_rule from night_settlement where event_id = pg_temp.fx('old')), 'spaces',
  'a night settled before this release is ''spaces''');
select is(pg_temp.fig('old'), (select v from seen where k = 'old'),
  'and reads back exactly as it was settled');
select is(pg_temp.owed('hostB', 'old'), 4000::bigint,
  'the neighbour''s host still has half the hosts'' $80, with no car at their site');
select is(pg_temp.blk('old') -> 'now_net_cents', to_jsonb(16000), 'and nothing looks changed since');

select lives_ok(format($$ select reopen_settlement(%L, %L, null) $$, pg_temp.fx('old'), pg_temp.fx('block')),
  'the old night is reopened');
select is(private.night_host_rule(pg_temp.fx('old')), 'spaces', 'and is still worked out by spaces');
select is(pg_temp.fig('old') - 'host_rule', (select v from seen where k = 'old'),
  'to the same figures, at the same percentages');
-- Settled again at today's split: the percentages are today's, the rule is not.
do $$ begin perform pg_temp.split(3000, 0, 7000, 0); end $$;
select lives_ok(format($$ select settle_night(%L, %L, null) $$, pg_temp.fx('old'), pg_temp.fx('block')),
  'and settled again');
select is((select host_rule from night_settlement where event_id = pg_temp.fx('old')), 'spaces',
  'still ''spaces''');
select is(array[pg_temp.owed('hostA', 'old'), pg_temp.owed('hostB', 'old')], array[5600, 5600]::bigint[],
  '70% of $160 shared by spaces, five and five');

select * from finish();
rollback;
