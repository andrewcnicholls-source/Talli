-- =====================================================================
--  Talli Parking — every site has a place on the map
--
--  Customers book an exact driveway by tapping it on the map
--  (20261211100000_talli_book_a_driveway). A driveway with no position
--  has no pill, so it cannot be booked. Andrew, 12 Dec: delete the ones
--  with no location, and make a location required.
--
--    1. A site with no position and nothing that remembers it (no
--       booking, no lost space, no settled night) is deleted. On both
--       projects that is the 84 Paice Ave berm seeded in the first
--       migration, never sold online. Its nights, zones and defaults
--       cascade with it.
--    2. Anything left with no position has history, so it is not
--       deleted: the migration stops and names it. Give it a position on
--       the Sites page, then run this again.
--    3. property.lat and lng are required from here on.
--    4. The Sites page says so in words: POSITION_REQUIRED from add_site,
--       and from save_site_details when a position would be cleared.
-- =====================================================================

-- 1.
delete from property p
 where (p.lat is null or p.lng is null)
   and p.id <> reference_property()
   and not exists (select 1 from booking b
                    where b.property_id = p.id or b.booked_property_id = p.id
                       or b.self_checked_in_property_id = p.id)
   and not exists (select 1 from lost_space l where l.property_id = p.id)
   and not exists (select 1 from night_site_spaces n where n.property_id = p.id);

-- 2.
do $do$
declare
  v_left text;
begin
  select string_agg(name, ', ' order by name) into v_left
    from property where lat is null or lng is null;
  if v_left is not null then
    raise exception 'SITE_NEEDS_A_PLACE: % % no map position and cannot be deleted (bookings or history). Give each a position on the Sites page, then apply this migration again.',
      v_left, case when position(',' in v_left) > 0 then 'have' else 'has' end;
  end if;
end
$do$;

-- 3.
alter table property
  add constraint property_has_a_place check (lat is not null and lng is not null);

comment on constraint property_has_a_place on property is
  'Every site has a place on the map: customers book a driveway by tapping it there.';

-- 4.
create or replace function private.check_site_fields(p_details jsonb)
returns void
language plpgsql immutable set search_path = public as $$
declare
  v_lat numeric;
  v_lng numeric;
  v_walk text;
  v_link text;
begin
  if (p_details ? 'name' and coalesce(trim(p_details->>'name'), '') = '')
     or (p_details ? 'address' and coalesce(trim(p_details->>'address'), '') = '') then
    raise exception 'SITE_DETAILS_REQUIRED: a name and an address are needed'
      using errcode = 'check_violation';
  end if;

  -- Every site has a place on the map (Andrew, 12 Dec): a position can be
  -- changed, never cleared.
  if (p_details ? 'lat' and (p_details->>'lat') is null)
     or (p_details ? 'lng' and (p_details->>'lng') is null) then
    raise exception 'POSITION_REQUIRED: every site needs a map position'
      using errcode = 'check_violation';
  end if;

  -- A position is both numbers or neither.
  if (p_details ? 'lat') <> (p_details ? 'lng')
     or ((p_details->>'lat') is null) <> ((p_details->>'lng') is null) then
    raise exception 'BAD_POSITION: a map position needs both numbers' using errcode = 'check_violation';
  end if;
  if (p_details->>'lat') is not null then
    begin
      v_lat := (p_details->>'lat')::numeric;
      v_lng := (p_details->>'lng')::numeric;
    exception when others then
      raise exception 'BAD_POSITION: that map position does not look right' using errcode = 'check_violation';
    end;
    if abs(v_lat) > 90 or abs(v_lng) > 180 then
      raise exception 'BAD_POSITION: that map position does not look right' using errcode = 'check_violation';
    end if;
  end if;

  v_walk := p_details->>'walk_minutes';
  if v_walk is not null and (v_walk !~ '^\d{1,3}$') then
    raise exception 'BAD_WALK: walking time is whole minutes' using errcode = 'check_violation';
  end if;

  v_link := nullif(trim(coalesce(p_details->>'site_guide_url', '')), '');
  if v_link is not null and v_link !~* '^https://' then
    raise exception 'BAD_LINK: the site guide must be an https:// link' using errcode = 'check_violation';
  end if;
end;
$$;

create or replace function public.add_site(p_details jsonb)
 returns uuid
 language plpgsql
 set search_path to 'public'
as $function$
declare
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_block uuid;
  v_host uuid;
  v_property uuid;
begin
  if coalesce(trim(d->>'name'), '') = '' or coalesce(trim(d->>'address'), '') = '' then
    raise exception 'SITE_DETAILS_REQUIRED: a name and an address are needed'
      using errcode = 'check_violation';
  end if;
  perform private.check_site_fields(d);

  v_block := private.site_block(nullif(d->>'block_id', '')::uuid, d->>'new_block_name');
  v_host := private.site_host(nullif(d->>'host_id', '')::uuid, d->>'new_host_name');

  -- Said after the host and area, which the form asks about first.
  if (d->>'lat') is null or (d->>'lng') is null then
    raise exception 'POSITION_REQUIRED: every site needs a map position'
      using errcode = 'check_violation';
  end if;

  insert into property (host_id, name, address, active, block_id, lat, lng,
                        walk_minutes, site_guide_url, fill_notes)
  values (v_host, trim(d->>'name'), trim(d->>'address'), true, v_block,
          (d->>'lat')::numeric, (d->>'lng')::numeric,
          (d->>'walk_minutes')::integer,
          nullif(trim(coalesce(d->>'site_guide_url', '')), ''),
          nullif(trim(coalesce(d->>'fill_notes', '')), ''))
  returning id into v_property;

  -- Zero of everything until its numbers are set: a site nobody has
  -- counted has no spaces, never an assumed few.
  insert into property_tier_default (property_id, code, capacity, online)
  select v_property, c.code, 0, 0
    from (values ('standard'), ('priority'), ('valet')) as c(code)
  on conflict do nothing;

  -- The first site in an area is its anchor.
  update block set anchor_property_id = v_property
   where id = v_block and anchor_property_id is null;

  return v_property;
end;
$function$;
