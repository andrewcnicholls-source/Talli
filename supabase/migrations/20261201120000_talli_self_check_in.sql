-- =====================================================================
--  Self check-in by plate (Task 7, December release).
--
--  The sign at each house carries a QR code. On the night the driver
--  types their plate, and the answer has to be useful to them and
--  useless to anybody else: it must never tell a stranger where a car is
--  parked, or that a plate is booked anywhere other than at the site
--  whose sign they are standing at. This is the database half; Task 8
--  puts an edge function and the sign page in front of it, Task 9 shows
--  the alerts on the gate screen.
--
--    booking.self_checked_in_at,  the driver's word that they have
--    booking.self_checked_in_property_id  arrived, and where. Kept apart
--                           from checked_in_at and property_id, which
--                           are the gate's: a QR scan is not a warden
--                           seeing the car, and public code never moves
--                           a booking.
--    self_check_in_try      one row per booked plate per night (a plate
--                           with no booking tonight writes nothing). Counts the
--                           sites tried that were not a match, however
--                           they were tried (see "Two guesses" below).
--                           Its row lock makes a double tap count once.
--                           Service role only.
--    gate_alert             what the gate screen is told: a car checked
--                           in (once per booking), or a driver who gave
--                           up (urgent, once per plate per night).
--                           Service role only.
--    private.plate_key()    upper case, letters and digits: "abc 123",
--                           "ABC-123" and "ABC123" are one plate.
--    private.street_of()    an address up to its first comma, brackets
--                           out: what the sign calls a site, as
--                           streetOf in functions/_lib/site.js does.
--    private.great_circle_metres()  between block anchors, for "the
--                           nearest block with space".
--    self_check_in()        the sign's one question. Service role only;
--                           the edge function is the only caller.
--
--  Tonight is the live event, until 04:00 Auckland time on the day after
--  it started: a night left live overnight is not live the next morning.
--
--  What counts as a booking here: tonight's (the one live event, never
--  another night), on that plate, paid or held with a hold that has not
--  lapsed — the same bookings the gate will check in and the same ones
--  tier_sold counts as taking a space. Cancelled, expired, refunded and
--  no-show bookings are not. A held booking with no expiry is a gate
--  sale awaiting payment, and counts.
--
--  A match is a booking in the same block as the site asked about, by
--  where the car is (property_id) or where it was booked
--  (booked_property_id): the 86 Paice yard and the 84 berm are one area,
--  and a car booked at one and parked at the other is checked in.
--
--  Two guesses, then the gate. The slug is not proof of a scan: anyone
--  can call the edge function with any site's slug and a plate. So any
--  attempt on a plate booked tonight that does not match counts against
--  it, whether it came as a pick from the list or as a call at another
--  site's slug. The first is free and answers pick_site ("Have you parked
--  in the right spot?"). The second gives up: gave_up for that plate for
--  the rest of the night, at every sign, the right one included. A
--  stranger walking the slugs gets two guesses and loses the plate on the
--  second. Counted per site tried, so a double tap or a resend of the
--  same attempt is not a second guess.
--
--  The lockout is deliberate (Andrew's design). A real driver who ends up
--  there is told "Check your booking email", and the gate screen gets an
--  urgent alert at the sign they scanned; a warden goes to them and
--  checks them in from the gate screen. Self check-in is a convenience,
--  never the only way in.
--
--  The legitimate flows are unchanged: a scan at the right sign checks in
--  at once; a scan at the wrong sign answers pick_site, and the right
--  pick from it checks in.
--
--  Additive: two columns, two tables, four functions.
-- =====================================================================

alter table booking
  add column if not exists self_checked_in_at timestamptz,
  add column if not exists self_checked_in_property_id uuid references property(id) on delete set null;

comment on column booking.self_checked_in_at is
  'When the driver checked themselves in at a site''s sign (self_check_in). '
  'Not checked_in_at, which is the gate''s. The first time stands.';
comment on column booking.self_checked_in_property_id is
  'The site whose sign the driver checked in at, or picked. Where they say '
  'they are, not where the gate put them: property_id is never changed.';

-- ---------------------------------------------------------- the tries

create table if not exists self_check_in_try (
  event_id    uuid not null references event(id) on delete cascade,
  plate_key   text not null,
  wrong_picks integer not null default 0,
  gave_up_at  timestamptz,
  tried_property_ids uuid[] not null default '{}',
  primary key (event_id, plate_key)
);

comment on table self_check_in_try is
  'One row per plate per night at the self check-in signs, made only for a '
  'plate booked tonight: one with no booking writes nothing. wrong_picks '
  'counts the sites tried for a plate booked tonight that were not a '
  'match, by pick or by calling at another slug; tried_property_ids is '
  'which, so the same attempt twice counts once. The first answers '
  'pick_site; the second sets gave_up_at, and every answer for that plate '
  'that night is then gave_up. Service role only.';

alter table self_check_in_try enable row level security;
revoke all on self_check_in_try from public, anon, authenticated;

-- ---------------------------------------------------------- the alerts

create table if not exists gate_alert (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  event_id    uuid not null references event(id) on delete cascade,
  property_id uuid references property(id) on delete set null,
  booking_id  uuid references booking(id) on delete set null,
  plate       text not null,
  kind        text not null check (kind in ('checked_in', 'gave_up')),
  urgent      boolean not null default false,
  seen_at     timestamptz,
  seen_by     uuid references host_user(id) on delete set null
);

create index if not exists gate_alert_event_idx on gate_alert (event_id, created_at desc);
-- At most one check-in alert per booking, and one give-up per plate per
-- night, however many times the button is pressed.
create unique index if not exists gate_alert_one_check_in
  on gate_alert (booking_id) where kind = 'checked_in';
create unique index if not exists gate_alert_one_gave_up
  on gate_alert (event_id, plate) where kind = 'gave_up';

comment on table gate_alert is
  'What the self check-in signs tell the gate screen. checked_in: a driver '
  'checked in (one per booking, not urgent). gave_up: a driver picked the '
  'wrong site and was told to check their email (urgent, one per plate per '
  'night, at the site they scanned). plate is private.plate_key of what was '
  'typed. Service role only.';

alter table gate_alert enable row level security;
revoke all on gate_alert from public, anon, authenticated;

-- ---------------------------------------------------------- plate_key

create or replace function private.plate_key(p_plate text)
returns text
language sql
immutable
as $$
  select nullif(regexp_replace(upper(coalesce(p_plate, '')), '[^A-Z0-9]', '', 'g'), '');
$$;

comment on function private.plate_key(text) is
  'A number plate as compared: upper case, letters and digits only. Null '
  'when nothing is left.';

revoke execute on function private.plate_key(text) from public, anon, authenticated;
grant execute on function private.plate_key(text) to service_role;

-- ---------------------------------------------------------- street_of

-- The same cut as streetOf() in functions/_lib/site.js: up to the first
-- comma, anything in brackets taken out. [^)]* rather than .*? because a
-- Postgres pattern takes its greediness from its first quantifier.
create or replace function private.street_of(p_address text, p_name text)
returns text
language sql
immutable
as $$
  select coalesce(
    nullif(trim(regexp_replace(split_part(coalesce(p_address, ''), ',', 1),
                               '\s*\([^)]*\)\s*', ' ', 'g')), ''),
    p_name);
$$;

revoke execute on function private.street_of(text, text) from public, anon, authenticated;
grant execute on function private.street_of(text, text) to service_role;

-- ---------------------------------------------------------- great_circle_metres

-- Great-circle (haversine) distance in metres; null when either end is
-- unknown. metres_between is flat-earth and is left as it is.
create or replace function private.great_circle_metres(
  p_lat1 numeric, p_lng1 numeric, p_lat2 numeric, p_lng2 numeric)
returns double precision
language sql
immutable
as $$
  select case when p_lat1 is null or p_lng1 is null or p_lat2 is null or p_lng2 is null
              then null
              else 2 * 6371000 * asin(sqrt(least(1,
                     power(sin(radians((p_lat2 - p_lat1)::double precision) / 2), 2)
                     + cos(radians(p_lat1::double precision)) * cos(radians(p_lat2::double precision))
                       * power(sin(radians((p_lng2 - p_lng1)::double precision) / 2), 2))))
         end;
$$;

revoke execute on function private.great_circle_metres(numeric, numeric, numeric, numeric)
  from public, anon, authenticated;
grant execute on function private.great_circle_metres(numeric, numeric, numeric, numeric)
  to service_role;

-- ---------------------------------------------------------- self_check_in

create or replace function public.self_check_in(
  p_slug        text,
  p_plate       text,
  p_picked_slug text default null
) returns jsonb
language plpgsql
set search_path to 'public'
as $function$
declare
  v_key     text := private.plate_key(p_plate);
  v_event   event%rowtype;
  v_site    property%rowtype;
  v_target  property%rowtype;
  v_try     self_check_in_try%rowtype;
  v_booking uuid;
  v_origin_lat numeric;
  v_origin_lng numeric;
  v_book    jsonb;
begin
  if v_key is null then
    raise exception 'NO_PLATE: Type your number plate.'
      using errcode = 'check_violation';
  end if;

  -- Tonight is the live night, and only the live night. No other night's
  -- bookings are looked at, ever.
  select * into v_event from event where is_live limit 1;
  if not found then
    return jsonb_build_object('result', 'not_live');
  end if;

  -- A night left live is over at 04:00 Auckland time on the day after the
  -- one it started on. is_live only clears when someone clears it, and the
  -- morning after the sign asks for a rating, not a plate. The same cut as
  -- loadPlace in functions/_lib/site.js and assets/go.js.
  if now() >= ((date_trunc('day', v_event.starts_at at time zone 'Pacific/Auckland')
                + interval '1 day 4 hours') at time zone 'Pacific/Auckland') then
    return jsonb_build_object('result', 'not_live');
  end if;

  -- The sign's site, selling tonight (confirmed or pending, as /go shows).
  select p.* into v_site
    from property p
   where p.slug = lower(trim(coalesce(p_slug, ''))) and p.active
     and exists (select 1 from event_offer o
                  where o.event_id = v_event.id and o.property_id = p.id
                    and o.status in ('confirmed', 'pending'));
  if not found then
    return jsonb_build_object('result', 'not_live');
  end if;

  -- A pick is only ever one of the sites the list offered.
  if p_picked_slug is not null then
    select p.* into v_target
      from property p
     where p.slug = lower(trim(p_picked_slug)) and p.active
       and exists (select 1 from event_offer o
                    where o.event_id = v_event.id and o.property_id = p.id
                      and o.status in ('confirmed', 'pending'));
    if not found then
      raise exception 'BAD_PICK: That is not one of tonight''s sites.'
        using errcode = 'check_violation';
    end if;
  else
    v_target := v_site;
  end if;

  -- Is this plate booked tonight at all? If not, nothing is written:
  -- a stranger typing plates leaves no trace and no row to fill a table
  -- with. A plate that is not booked has nothing to find and nothing to
  -- lock out.
  if not exists (select 1 from booking b
                  where b.event_id = v_event.id
                    and private.plate_key(b.vehicle_rego) = v_key
                    and (b.status = 'paid'
                         or (b.status = 'held'
                             and (b.hold_expires_at is null or b.hold_expires_at > now())))) then
    -- No booking on this plate tonight. Offer this block if it has space
    -- online, else the nearest block that does, else nothing.
    if v_event.online_sales_close_at is null or now() <= v_event.online_sales_close_at then
      select coalesce(ap.lat, v_site.lat), coalesce(ap.lng, v_site.lng)
        into v_origin_lat, v_origin_lng
        from (select 1) one
        left join block bl on bl.id = v_site.block_id
        left join property ap on ap.id = bl.anchor_property_id;

      select jsonb_build_object('event_id', v_event.id, 'block_id', s.block_id, 'spots_left', s.spots_left)
        into v_book
        from (select a.block_id, sum(a.spots_left)::integer as spots_left
                from v_block_tier_availability a
               where a.event_id = v_event.id
               group by a.block_id) s
        join block bl on bl.id = s.block_id
        left join property ap on ap.id = bl.anchor_property_id
       where s.spots_left > 0
       order by (s.block_id is not distinct from v_site.block_id) desc,
                private.great_circle_metres(v_origin_lat, v_origin_lng, ap.lat, ap.lng) nulls last,
                bl.sort_order, bl.name
       limit 1;
    end if;

    return jsonb_build_object('result', 'no_booking', 'book', v_book);
  end if;

  -- Booked tonight. One plate, one night, one at a time: a double tap or
  -- a resend waits here for the first to finish, then sees what it did.
  insert into self_check_in_try (event_id, plate_key) values (v_event.id, v_key)
  on conflict (event_id, plate_key) do nothing;
  select * into v_try from self_check_in_try
   where event_id = v_event.id and plate_key = v_key
   for update;

  if v_try.gave_up_at is not null then
    return jsonb_build_object('result', 'gave_up');
  end if;

  -- A booking tonight on this plate in the target site's block. If the
  -- plate is booked more than once in it, the one at this very site first.
  select b.id into v_booking
    from booking b
   where b.event_id = v_event.id
     and private.plate_key(b.vehicle_rego) = v_key
     and (b.status = 'paid'
          or (b.status = 'held' and (b.hold_expires_at is null or b.hold_expires_at > now())))
     and exists (select 1 from property p
                  where p.id in (b.property_id, b.booked_property_id)
                    and (p.id = v_target.id
                         or (v_target.block_id is not null and p.block_id = v_target.block_id)))
   order by (b.property_id = v_target.id) desc,
            (b.booked_property_id is not distinct from v_target.id) desc,
            b.created_at, b.id
   limit 1;

  if v_booking is not null then
    update booking
       set self_checked_in_at = coalesce(self_checked_in_at, now()),
           self_checked_in_property_id = coalesce(self_checked_in_property_id, v_target.id)
     where id = v_booking;
    insert into gate_alert (event_id, property_id, booking_id, plate, kind, urgent)
    values (v_event.id, v_target.id, v_booking, v_key, 'checked_in', false)
    on conflict (booking_id) where kind = 'checked_in' do nothing;
    return jsonb_build_object('result', 'checked_in', 'site', private.street_of(v_target.address, v_target.name));
  end if;

  -- Booked tonight, but not here: a guess that missed, by pick or by
  -- slug. Each site counts once, so a double tap or a resend is not a
  -- second guess. What is answered says only "not here", never where.
  if not (v_target.id = any (v_try.tried_property_ids)) then
    update self_check_in_try
       set wrong_picks = wrong_picks + 1,
           tried_property_ids = tried_property_ids || v_target.id
     where event_id = v_event.id and plate_key = v_key
    returning * into v_try;
  end if;

  -- The second miss. That is the last guess; the gate takes it from here.
  if v_try.wrong_picks >= 2 then
    update self_check_in_try set gave_up_at = now()
     where event_id = v_event.id and plate_key = v_key;
    insert into gate_alert (event_id, property_id, booking_id, plate, kind, urgent)
    values (v_event.id, v_site.id, null, v_key, 'gave_up', true)
    on conflict (event_id, plate) where kind = 'gave_up' do nothing;
    return jsonb_build_object('result', 'gave_up');
  end if;

  -- Every site selling tonight, by street, in name order. The right one
  -- is somewhere in it and nothing says which.
  return jsonb_build_object('result', 'pick_site', 'sites', (
    select coalesce(jsonb_agg(jsonb_build_object('slug', s.slug, 'label', s.label)
                              order by s.label, s.slug), '[]'::jsonb)
      from (select p.slug, private.street_of(p.address, p.name) as label
              from property p
             where p.active and p.slug is not null
               and exists (select 1 from event_offer o
                            where o.event_id = v_event.id and o.property_id = p.id
                              and o.status in ('confirmed', 'pending'))) s));
end;
$function$;

comment on function public.self_check_in(text, text, text) is
  'The self check-in sign: a site slug, a plate as typed, and the site the '
  'driver picked if asked. Answers not_live, checked_in (with the street), '
  'pick_site (every site tonight, the right one unmarked), gave_up or '
  'no_booking (with somewhere to book, or null). Never changes '
  'checked_in_at or property_id. Service role only.';

revoke all on function public.self_check_in(text, text, text) from public, anon, authenticated;
grant execute on function public.self_check_in(text, text, text) to service_role;
