-- =====================================================================
--  Extras only at sites that hand them over.
--
--  Ponchos and ear plugs are handed across the bonnet by whoever is on
--  site, and today that is only 86 Paice Ave. Selling them at a site with
--  nobody to hand them over was taking money for something that could not
--  be delivered. Whether a site sells extras is now a setting on the
--  site, and the server enforces it.
--
--    property.sells_extras   false until someone says so. Switched on for
--                            86 Paice Ave here; the Sites page does the
--                            rest, through save_site_details, which
--                            gains the key (restated from 20261117100000;
--                            a key left out is still left alone).
--
--    pick_block_property()   gains a four-argument form. An area can have a
--                            site that sells extras and one that does not
--                            (86 Paice and the berm), and a car booked
--                            with extras must not be placed at the second.
--                            With p_needs_extras it only considers sites
--                            that sell them. The three-argument form is
--                            kept and calls it with false, so callers that
--                            do not care are unchanged.
--
--    add_booking_addons()    refuses extras for a booking whose site does
--                            not sell them: EXTRAS_NOT_HERE, for every
--                            channel. The gate sells extras through the
--                            same function, so it is refused there too.
--                            It looks at booking.property_id, where the
--                            car is, because that is where it is handed
--                            over. An empty order is not a request for
--                            extras, so clearing a booking's extras still
--                            works anywhere. Otherwise restated exactly
--                            as 20260821095000 left it.
--
--    v_block_tier_availability gains sells_extras, true when any site in
--                            the area sells them, so the booking page can
--                            skip the extras step. Restated as
--                            20261114100000 left it, one column on the end.
--
--  Additive: a column, a check inside a function, a column on a view.
-- =====================================================================

alter table property
  add column if not exists sells_extras boolean not null default false;

comment on column property.sells_extras is
  'True when someone at this site can hand over extras (ponchos, ear plugs). '
  'add_booking_addons refuses a booking here when it is false.';

update property set sells_extras = true
 where id = '22222222-2222-2222-2222-222222222222';

create or replace function public.pick_block_property(
  p_event_id uuid, p_block_id uuid, p_tier_code text, p_needs_extras boolean)
 returns uuid
 language sql
 stable
 set search_path to 'public'
as $function$
  select a.property_id
    from v_tier_availability a
    join property p on p.id = a.property_id and p.active
    join event_offer o on o.event_id = a.event_id and o.property_id = a.property_id
    join block bl on bl.id = p.block_id
   where a.event_id = p_event_id
     and p.block_id = p_block_id
     and a.code = p_tier_code
     and o.status = 'confirmed'
     and a.spots_left > 0
     and (not coalesce(p_needs_extras, false) or p.sells_extras)
   order by (a.property_id = bl.anchor_property_id) desc,
            a.spots_left desc,
            p.name
   limit 1;
$function$;

create or replace function public.pick_block_property(
  p_event_id uuid, p_block_id uuid, p_tier_code text)
 returns uuid
 language sql
 stable
 set search_path to 'public'
as $function$
  select public.pick_block_property(p_event_id, p_block_id, p_tier_code, false);
$function$;

revoke all on function public.pick_block_property(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.pick_block_property(uuid, uuid, text, boolean) to service_role;

create or replace function add_booking_addons(
  p_booking_id uuid,
  p_items      jsonb,
  p_channel    text default 'online'
) returns integer
language plpgsql
set search_path to 'public'
as $function$
declare
  v_code   text;
  v_wanted bigint;
  v_addon  addon%rowtype;
  v_qty    integer;
  v_amount integer;
  v_total  integer := 0;
  v_sells  boolean;
  v_site   text;
begin
  select coalesce(p.sells_extras, false), p.name into v_sells, v_site
    from booking b left join property p on p.id = b.property_id
   where b.id = p_booking_id;
  if not found then
    raise exception 'NO_BOOKING: no such booking' using errcode = 'check_violation';
  end if;

  delete from booking_addon where booking_id = p_booking_id;

  for v_code, v_wanted in
    select item ->> 'code',
           sum(case when item ->> 'qty' ~ '^[0-9]+$'
                    then least((item ->> 'qty')::bigint, 1000)
                    else 0 end)
      from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) as item
     where item ->> 'code' is not null
     group by item ->> 'code'
  loop
    select * into v_addon from addon where code = v_code and active;
    if not found then
      raise exception 'NO_SUCH_ADDON: % is not something we sell', v_code
        using errcode = 'check_violation';
    end if;

    v_qty := least(v_wanted, v_addon.max_qty)::integer;
    continue when v_qty <= 0;

    if not v_sells then
      raise exception 'EXTRAS_NOT_HERE: Extras are not available at %.',
        coalesce(v_site, 'this site')
        using errcode = 'check_violation';
    end if;

    v_amount := addon_price_cents(
      v_addon.price_cents, v_addon.bundle_qty, v_addon.bundle_price_cents, v_qty);

    insert into booking_addon
      (booking_id, addon_id, code, name, qty, unit_price_cents, amount_cents, channel)
    values
      (p_booking_id, v_addon.id, v_addon.code, v_addon.name, v_qty,
       v_addon.price_cents, v_amount, coalesce(p_channel, 'online'));

    v_total := v_total + v_amount;
  end loop;

  update booking set addons_cents = v_total where id = p_booking_id;
  return v_total;
end;
$function$;

create or replace view v_block_tier_availability
with (security_invoker = true) as
select a.event_id,
       bl.id                    as block_id,
       bl.name                  as block_name,
       anchor.address           as anchor_address,
       anchor.name              as anchor_name,
       bl.lat, bl.lng,
       a.code,
       -- One label, price and window per type: the anchor's if it sells it,
       -- otherwise the first site's. Prices are set collectively per block.
       (array_agg(a.label         order by (a.property_id = bl.anchor_property_id) desc, p.name))[1] as label,
       (array_agg(a.price_cents   order by (a.property_id = bl.anchor_property_id) desc, p.name))[1] as price_cents,
       (array_agg(a.arrival_from  order by (a.property_id = bl.anchor_property_id) desc, p.name))[1] as arrival_from,
       (array_agg(a.arrival_until order by (a.property_id = bl.anchor_property_id) desc, p.name))[1] as arrival_until,
       min(a.sort_order)        as sort_order,
       sum(a.spots_left)::integer as spots_left,
       bl.sort_order            as block_sort,
       coalesce(bool_or(a.spots_left_gate > a.spots_left), false) as walk_ups_on_the_night,
       coalesce(bool_or(p.sells_extras), false) as sells_extras
  from v_tier_availability a
  join property p     on p.id = a.property_id and p.active
  join block bl       on bl.id = p.block_id and bl.active
  join event_offer o  on o.event_id = a.event_id and o.property_id = a.property_id
  left join property anchor on anchor.id = bl.anchor_property_id
 where o.status = 'confirmed'
 group by a.event_id, bl.id, bl.name, anchor.address, anchor.name, bl.lat, bl.lng,
          a.code, bl.sort_order;

alter view v_block_tier_availability set (security_invoker = true);

comment on column v_block_tier_availability.sells_extras is
  'True when a confirmed site in the block sells extras. The booking page '
  'shows its extras step only then; the database refuses them elsewhere.';

grant select on v_block_tier_availability to anon, authenticated;

-- Sites -> Details writes the setting. Grants are unchanged by replace.
create or replace function public.save_site_details(p_property_id uuid, p_details jsonb)
 returns jsonb
 language plpgsql
 set search_path to 'public'
as $function$
declare
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_site property%rowtype;
  v_block uuid;
  v_active boolean;
  v_leaving boolean;
  v_others integer;
  v_removed integer := 0;
  v_repriced integer := 0;
  r record;
begin
  select * into v_site from property where id = p_property_id for update;
  if not found then
    raise exception 'NO_SUCH_SITE: that site does not exist' using errcode = 'check_violation';
  end if;

  perform private.check_site_fields(d);

  v_block := case when d ? 'block_id' or d ? 'new_block_name'
                  then private.site_block(nullif(d->>'block_id', '')::uuid, d->>'new_block_name')
                  else v_site.block_id end;
  v_active := case when d ? 'active' then (d->>'active')::boolean else v_site.active end;
  v_leaving := (v_block is distinct from v_site.block_id) or (v_site.active and not v_active);

  if v_leaving then
    -- 86 Paice Ave is what every price is measured from. It does not move.
    if p_property_id = reference_property() then
      raise exception 'REFERENCE_SITE: the reference site cannot be moved or switched off'
        using errcode = 'check_violation';
    end if;
    if private.site_booked_ahead(p_property_id) then
      raise exception 'SITE_HAS_BOOKINGS: people are booked here on a night still to come'
        using errcode = 'check_violation';
    end if;
    -- An anchor leaving a block that still has other active sites would
    -- leave the block pointing at a site that is not in it.
    if exists (select 1 from block where id = v_site.block_id
                                     and anchor_property_id = p_property_id) then
      select count(*) into v_others from property
       where block_id = v_site.block_id and active and id <> p_property_id;
      if v_others > 0 then
        raise exception 'SITE_IS_ANCHOR: make another site the anchor of this area first'
          using errcode = 'check_violation';
      end if;
      update block set anchor_property_id = null where id = v_site.block_id;
    end if;
  end if;

  update property set
    name           = case when d ? 'name' then trim(d->>'name') else name end,
    address        = case when d ? 'address' then trim(d->>'address') else address end,
    host_id        = case when d ? 'host_id' or d ? 'new_host_name'
                          then private.site_host(nullif(d->>'host_id', '')::uuid, d->>'new_host_name')
                          else host_id end,
    block_id       = v_block,
    lat            = case when d ? 'lat' then (d->>'lat')::numeric else lat end,
    lng            = case when d ? 'lng' then (d->>'lng')::numeric else lng end,
    walk_minutes   = case when d ? 'walk_minutes' then (d->>'walk_minutes')::integer else walk_minutes end,
    site_guide_url = case when d ? 'site_guide_url'
                          then nullif(trim(coalesce(d->>'site_guide_url', '')), '') else site_guide_url end,
    fill_notes     = case when d ? 'fill_notes'
                          then nullif(trim(coalesce(d->>'fill_notes', '')), '') else fill_notes end,
    sells_extras   = case when d ? 'sells_extras' then (d->>'sells_extras')::boolean else sells_extras end,
    active         = v_active
  where id = p_property_id;

  -- A site arriving in (or coming back to) a block with no anchor is it.
  if v_active and v_block is not null then
    update block set anchor_property_id = p_property_id
     where id = v_block and anchor_property_id is null;
  end if;

  -- Switched off: it comes off every night still to come. The guard above
  -- means nobody is booked on any of them.
  if v_site.active and not v_active then
    delete from event_offer o
     using event e
     where o.event_id = e.id and o.property_id = p_property_id
       and private.night_is_upcoming(e.id);
    get diagnostics v_removed = row_count;
  end if;

  -- Moved block: its price is its new block's from here on.
  if v_active and v_block is distinct from v_site.block_id then
    for r in
      select distinct o.event_id from event_offer o
       where o.property_id = p_property_id and private.night_is_upcoming(o.event_id)
    loop
      perform apply_price_offsets(r.event_id);
      v_repriced := v_repriced + 1;
    end loop;
  end if;

  return jsonb_build_object('nights_removed', v_removed, 'events_repriced', v_repriced);
end;
$function$;
