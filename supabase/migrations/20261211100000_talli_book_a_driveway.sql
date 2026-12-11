-- =====================================================================
--  Talli Parking — book a driveway, not an area
--
--  Customers used to book a block ("70 Gribblehurst or within 100m") and
--  the database picked the driveway. Andrew, 11 Dec: a customer picks the
--  exact driveway on the map and is promised that address.
--
--  Holding a space was always per driveway (hold_booking takes one
--  property and locks that property's tier row), and create-checkout
--  still accepts property_id. What was missing is a view the booking page
--  can read one row per driveway and type from, with the same filters as
--  v_block_tier_availability. This is that view. Additive only: the block
--  view stays for self check-in and the gate screen.
-- =====================================================================

create or replace view v_site_tier_availability
with (security_invoker = true) as
select a.event_id,
       p.id                     as property_id,
       p.name                   as site_name,
       p.address,
       p.lat, p.lng,
       bl.id                    as block_id,
       bl.name                  as block_name,
       (p.id = bl.anchor_property_id) as is_anchor,
       a.code,
       a.label,
       a.price_cents,
       a.arrival_from,
       a.arrival_until,
       a.sort_order,
       a.spots_left,
       bl.sort_order            as block_sort,
       (a.spots_left_gate > a.spots_left) as walk_ups_on_the_night,
       p.sells_extras
  from v_tier_availability a
  join property p     on p.id = a.property_id and p.active
  join block bl       on bl.id = p.block_id and bl.active
  join event_offer o  on o.event_id = a.event_id and o.property_id = a.property_id
 where o.status = 'confirmed';

alter view v_site_tier_availability set (security_invoker = true);

comment on view v_site_tier_availability is
  'What the booking page sells: one row per confirmed driveway and type '
  'tonight. A customer books that driveway (create-checkout property_id). '
  'Says whether walk-ups are left, never how many.';

grant select on v_site_tier_availability to anon, authenticated;
