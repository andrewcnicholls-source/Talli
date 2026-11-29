-- =====================================================================
--  Hosts paid for the cars at their own site (December release, Task 12).
--
--  Until now (20261121100000_talli_host_settlement) a block's parking
--  takings were pooled and the hosts' share split by spaces provided:
--  where a car parked changed nothing a host was owed. From this release
--  each host is paid host_parking_bps of the parking their own site took:
--
--    A host's line = floor(host_parking_bps × that site's parking net
--                    ÷ 10000), per site, added up per host.
--    Parking net   = as before: parking takings less refunds (refunds
--                    come off parking first), no extras, no surcharges.
--    The site      = booking.property_id — where the car actually parked,
--                    which a warden or Andrew updates at check-in. Where
--                    it was booked (booked_property_id) counts for nothing.
--                    Self check-in never writes property_id.
--
--  Rounding (Andrew, 14 Nov 2026) still holds: the wardens' amount and
--  every host line round down to the cent, Talli has what is left, and
--  every block's shares add up to its takings to the cent.
--
--  The split itself — 30% Talli, 0 wardens, 70% hosts, extras all
--  Talli's — is a settings change Andrew makes after deploy (Task 13).
--  Nothing here touches settlement_setting's values.
--
--  The two rules, and which a night is worked out by:
--
--    'spaces'   — the old rule, and the old attribution: a booking counts
--                 in the block it was booked at. Kept for nights settled
--                 before this release, which must read back exactly as
--                 they were, and work out the same if reopened.
--    'own_cars' — the new rule, for every other night.
--
--  night_settlement.host_rule records the rule a block was settled by;
--  the rows already there default to 'spaces'. The rule belongs to the
--  night, not the block: if any block of a night was settled under
--  'spaces', the whole night is worked out that way, so a car that moved
--  between blocks is never counted in one block by where it was booked
--  and in another by where it parked. private.night_host_rule() says
--  which. settle_night stores it; reopen_settlement leaves it alone; the
--  report, the wardens' split and settling again all follow it.
--
--  Wardens: at warden_parking_bps = warden_extras_bps = 0 the wardens'
--  amount is $0. save_warden_allocation already accepts an empty split
--  (or a split of zeros) as adding up to it, and settle_night needs no
--  allocation to equal $0. The screen hides the section then.
--
--  Additive: one column, two functions, the rest create-or-replace of the
--  B7 functions with the same signatures. Nothing dropped.
-- =====================================================================

-- ------------------------------------------------------ the rule, stored

alter table night_settlement add column if not exists host_rule text not null default 'spaces';

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'night_settlement'::regclass
                    and conname = 'night_settlement_host_rule_check') then
    alter table night_settlement add constraint night_settlement_host_rule_check
      check (host_rule in ('spaces', 'own_cars'));
  end if;
end $$;

comment on column night_settlement.host_rule is
  'How the hosts'' share was worked out when this block was settled. '
  '''spaces'': pooled for the block and shared by spaces provided, bookings '
  'counted where they were booked (before December 2026). ''own_cars'': '
  'each host paid their percentage of the parking their own site took, '
  'bookings counted where the car parked. Kept when reopened.';

-- 'spaces' if any block of the night was settled by it; 'own_cars' otherwise.
create or replace function private.night_host_rule(p_event_id uuid)
returns text
language sql
stable security definer
set search_path to 'public'
as $function$
  select case when exists (select 1 from night_settlement ns
                            where ns.event_id = p_event_id and ns.host_rule = 'spaces')
              then 'spaces' else 'own_cars' end;
$function$;

revoke all on function private.night_host_rule(uuid) from public, anon, authenticated;
grant execute on function private.night_host_rule(uuid) to service_role;

-- ------------------------------------------------------ the lines, by site

-- As private.settlement_lines, with the site each booking is credited to:
-- where the car parked under 'own_cars', where it was booked under 'spaces'.
create or replace function private.settlement_lines_by(p_event_id uuid, p_host_rule text)
returns table (booking_id uuid, block_id uuid, property_id uuid, channel text,
               payment_method text, status text, parking_cents bigint, extras_cents bigint,
               surcharge_cents bigint, refund_cents bigint,
               parking_net bigint, extras_net bigint, surcharge_net bigint,
               cash_collected_by uuid, checked_in_by uuid)
language sql
stable security definer
set search_path to 'public'
as $function$
  with b as (
    select bk.id, p.block_id, p.id as property_id, bk.channel, bk.payment_method, bk.status,
           bk.cash_collected_by, bk.checked_in_by,
           case when bk.payment_method = 'free' then 0 else bk.amount_cents end::bigint     as g_park,
           case when bk.payment_method = 'free' then 0 else bk.addons_cents end::bigint     as g_ext,
           case when bk.payment_method = 'free' then 0 else bk.surcharge_cents end::bigint  as g_sur,
           bk.refunded_cents::bigint as r
      from booking bk
      join property p on p.id = case when p_host_rule = 'spaces'
                                     then coalesce(bk.booked_property_id, bk.property_id)
                                     else bk.property_id end
     where bk.event_id = p_event_id
       and bk.status in ('paid', 'no_show', 'refunded')
  ), r as (
    select b.*,
           case when b.status = 'refunded' then b.g_park + b.g_ext + b.g_sur
                else least(b.r, b.g_park + b.g_ext + b.g_sur) end as refund
      from b
  )
  select r.id, r.block_id, r.property_id, r.channel, r.payment_method, r.status,
         r.g_park, r.g_ext, r.g_sur, r.refund,
         r.g_park - least(r.refund, r.g_park),
         r.g_ext  - least(greatest(r.refund - r.g_park, 0), r.g_ext),
         r.g_sur  - least(greatest(r.refund - r.g_park - r.g_ext, 0), r.g_sur),
         r.cash_collected_by, r.checked_in_by
    from r;
$function$;

revoke all on function private.settlement_lines_by(uuid, text) from public, anon, authenticated;
grant execute on function private.settlement_lines_by(uuid, text) to service_role;

-- The B7 lines, by the night's rule: for every night from this release,
-- each booking in the block of the site where the car parked.
create or replace function private.settlement_lines(p_event_id uuid)
returns table (booking_id uuid, block_id uuid, channel text, payment_method text,
               status text, parking_cents bigint, extras_cents bigint,
               surcharge_cents bigint, refund_cents bigint,
               parking_net bigint, extras_net bigint, surcharge_net bigint,
               cash_collected_by uuid, checked_in_by uuid)
language sql
stable security definer
set search_path to 'public'
as $function$
  select l.booking_id, l.block_id, l.channel, l.payment_method, l.status,
         l.parking_cents, l.extras_cents, l.surcharge_cents, l.refund_cents,
         l.parking_net, l.extras_net, l.surcharge_net, l.cash_collected_by, l.checked_in_by
    from private.settlement_lines_by(p_event_id, private.night_host_rule(p_event_id)) l;
$function$;

-- ------------------------------------------------------ the arithmetic

-- One block's figures for one night, at the given percentages, by the
-- given rule. 'spaces' is the B7 arithmetic unchanged; 'own_cars' pays
-- each site's host from that site's own parking.
create or replace function private.block_figures(
  p_event_id uuid, p_block_id uuid,
  p_talli_parking_bps integer, p_warden_parking_bps integer,
  p_host_parking_bps integer, p_warden_extras_bps integer, p_host_rule text)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public'
as $function$
declare
  v_park      bigint;
  v_ext       bigint;
  v_sur       bigint;
  v_gross     bigint;
  v_refunds   bigint;
  v_w_park    bigint;
  v_hosts     bigint;
  v_w_ext     bigint;
  v_total_sp  bigint;
  v_hosts_out bigint;
  v_snapshot  boolean;
  v_lines     jsonb;
  v_host_rows jsonb;
  v_cash      jsonb;
begin
  if p_host_rule is null or p_host_rule not in ('spaces', 'own_cars') then
    raise exception 'BAD_RULE: hosts are paid by spaces or by own cars'
      using errcode = 'check_violation';
  end if;

  select coalesce(sum(parking_net), 0), coalesce(sum(extras_net), 0),
         coalesce(sum(surcharge_net), 0),
         coalesce(sum(parking_cents + extras_cents + surcharge_cents), 0),
         coalesce(sum(refund_cents), 0)
    into v_park, v_ext, v_sur, v_gross, v_refunds
    from private.settlement_lines_by(p_event_id, p_host_rule) where block_id = p_block_id;

  -- Takings by channel and payment type.
  select coalesce(jsonb_agg(jsonb_build_object(
           'channel', channel, 'payment_method', payment_method, 'bookings', n,
           'parking_cents', park, 'extras_cents', ext, 'surcharge_cents', sur,
           'refund_cents', refund, 'net_cents', park + ext + sur - refund)
           order by channel, payment_method), '[]'::jsonb)
    into v_lines
    from (select channel, payment_method, count(*) as n,
                 sum(parking_cents) as park, sum(extras_cents) as ext,
                 sum(surcharge_cents) as sur, sum(refund_cents) as refund
            from private.settlement_lines_by(p_event_id, p_host_rule)
           where block_id = p_block_id
           group by channel, payment_method) g;

  -- The wardens round down; Talli has the rest.
  v_w_park := (v_park * p_warden_parking_bps) / 10000;
  v_w_ext  := (v_ext * p_warden_extras_bps) / 10000;

  -- Spaces provided, per site: the snapshot when the night has closed.
  v_snapshot := exists (select 1 from night_site_spaces
                         where event_id = p_event_id and block_id = p_block_id);

  if p_host_rule = 'spaces' then
    -- B7: the hosts' pool rounds down, shared by largest remainders.
    v_hosts := (v_park * p_host_parking_bps) / 10000;

    with sites as (
      select n.property_id, n.host_id, n.confirmed_spaces, n.lost_spaces, n.provided::bigint as provided
        from night_site_spaces n
       where v_snapshot and n.event_id = p_event_id and n.block_id = p_block_id
      union all
      select s.property_id, s.host_id, s.confirmed_spaces, s.lost_spaces,
             greatest(s.confirmed_spaces - s.lost_spaces, 0)::bigint
        from private.site_spaces_now(p_event_id) s
       where not v_snapshot and s.block_id = p_block_id
    ), hosts as (
      select s.host_id, sum(s.provided)::bigint as spaces,
             jsonb_agg(jsonb_build_object('property_id', s.property_id, 'name', p.name,
                       'confirmed', s.confirmed_spaces, 'lost', s.lost_spaces,
                       'provided', s.provided) order by p.name) as sites
        from sites s join property p on p.id = s.property_id
       group by s.host_id
    ), total as (
      select coalesce(sum(spaces), 0)::bigint as t from hosts
    ), shares as (
      select h.host_id, h.spaces, h.sites,
             case when t.t > 0 then (v_hosts * h.spaces) / t.t else 0 end as base,
             case when t.t > 0 then (v_hosts * h.spaces) % t.t else 0 end as rem
        from hosts h, total t
    ), ranked as (
      select sh.*, row_number() over (order by sh.rem desc, ho.name, sh.host_id) as rn,
             ho.name, ho.email, ho.payout_notes
        from shares sh left join host ho on ho.id = sh.host_id
    ), leftover as (
      select case when (select t from total) > 0
                  then v_hosts - coalesce((select sum(base) from shares), 0)::bigint else 0 end as cents
    )
    select (select t from total),
           coalesce(jsonb_agg(jsonb_build_object(
             'host_id', r.host_id, 'name', r.name, 'email', r.email,
             'payout_notes', r.payout_notes, 'spaces', r.spaces,
             'amount_cents', r.base + case when r.rn <= l.cents then 1 else 0 end,
             'sites', r.sites) order by r.name, r.host_id), '[]'::jsonb),
           coalesce(sum(r.base + case when r.rn <= l.cents then 1 else 0 end), 0)
      into v_total_sp, v_host_rows, v_hosts_out
      from ranked r, leftover l;
  else
    -- Own cars: every site confirmed for the night (with its spaces, for
    -- the record), and any other site of the block a car was moved to.
    -- Each site's host has host_parking_bps of what parked there, rounded
    -- down; the hosts' pool is just those lines added up.
    with sites as (
      select n.property_id, n.host_id, n.confirmed_spaces, n.lost_spaces, n.provided::bigint as provided
        from night_site_spaces n
       where v_snapshot and n.event_id = p_event_id and n.block_id = p_block_id
      union all
      select s.property_id, s.host_id, s.confirmed_spaces, s.lost_spaces,
             greatest(s.confirmed_spaces - s.lost_spaces, 0)::bigint
        from private.site_spaces_now(p_event_id) s
       where not v_snapshot and s.block_id = p_block_id
    ), cars as (
      select l.property_id, sum(l.parking_net)::bigint as park,
             count(*) filter (where l.status not in ('refunded', 'no_show'))::bigint as n
        from private.settlement_lines_by(p_event_id, p_host_rule) l
       where l.block_id = p_block_id
       group by l.property_id
    ), every_site as (
      select s.property_id, s.host_id, s.confirmed_spaces, s.lost_spaces, s.provided,
             coalesce(c.park, 0) as park, coalesce(c.n, 0) as n
        from sites s left join cars c on c.property_id = s.property_id
      union all
      select c.property_id, p.host_id, 0, 0, 0::bigint, c.park, c.n
        from cars c join property p on p.id = c.property_id
       where not exists (select 1 from sites s where s.property_id = c.property_id)
    ), owed as (
      select e.*, (e.park * p_host_parking_bps) / 10000 as amount
        from every_site e
    ), hosts as (
      select o.host_id, sum(o.provided)::bigint as spaces, sum(o.park)::bigint as park,
             sum(o.n)::bigint as cars, sum(o.amount)::bigint as amount,
             jsonb_agg(jsonb_build_object('property_id', o.property_id, 'name', p.name,
                       'confirmed', o.confirmed_spaces, 'lost', o.lost_spaces,
                       'provided', o.provided, 'cars', o.n, 'parking_cents', o.park,
                       'amount_cents', o.amount) order by p.name) as sites
        from owed o join property p on p.id = o.property_id
       group by o.host_id
    )
    select coalesce(sum(h.spaces), 0),
           coalesce(jsonb_agg(jsonb_build_object(
             'host_id', h.host_id, 'name', ho.name, 'email', ho.email,
             'payout_notes', ho.payout_notes, 'spaces', h.spaces, 'cars', h.cars,
             'parking_cents', h.park, 'amount_cents', h.amount,
             'sites', h.sites) order by ho.name, h.host_id), '[]'::jsonb),
           coalesce(sum(h.amount), 0)
      into v_total_sp, v_host_rows, v_hosts_out
      from hosts h left join host ho on ho.id = h.host_id;

    v_hosts := v_hosts_out;
  end if;

  -- Cash each person collected, whatever the pools say: what they are
  -- holding at the end of the night.
  select coalesce(jsonb_agg(jsonb_build_object(
           'host_user_id', c.who, 'email', hu.email, 'bookings', c.n, 'cents', c.cents)
           order by hu.email), '[]'::jsonb)
    into v_cash
    from (select cash_collected_by as who, count(*) as n,
                 sum(parking_net + extras_net + surcharge_net) as cents
            from private.settlement_lines_by(p_event_id, p_host_rule)
           where block_id = p_block_id and payment_method = 'cash'
             and status <> 'refunded'
           group by cash_collected_by) c
    left join host_user hu on hu.id = c.who;

  return jsonb_build_object(
    'host_rule',       p_host_rule,
    'gross_cents',     v_gross,
    'refund_cents',    v_refunds,
    'net_cents',       v_park + v_ext + v_sur,
    'parking_cents',   v_park,
    'extras_cents',    v_ext,
    'surcharge_cents', v_sur,
    'takings',         v_lines,
    'parking_pool',    jsonb_build_object(
                         'talli_cents', v_park - v_w_park - v_hosts,
                         'wardens_cents', v_w_park,
                         'hosts_cents', v_hosts),
    'extras_pool',     jsonb_build_object(
                         'talli_cents', v_ext - v_w_ext,
                         'wardens_cents', v_w_ext),
    'wardens_cents',   v_w_park + v_w_ext,
    'hosts_cents',     v_hosts_out,
    -- Everything not owed to a warden or a host: Talli's share of
    -- parking, the rounding, Talli's share of extras, every surcharge,
    -- and (by spaces) the hosts' pool if no site provided a space.
    'talli_cents',     (v_park + v_ext + v_sur) - (v_w_park + v_w_ext) - v_hosts_out,
    'spaces',          v_total_sp,
    'spaces_source',   case when v_snapshot then 'snapshot' else 'now' end,
    'no_spaces',       p_host_rule = 'spaces' and v_total_sp = 0 and v_hosts > 0,
    'hosts',           v_host_rows,
    'cash',            v_cash,
    'percent',         jsonb_build_object(
                         'talli_parking_bps', p_talli_parking_bps,
                         'warden_parking_bps', p_warden_parking_bps,
                         'host_parking_bps', p_host_parking_bps,
                         'warden_extras_bps', p_warden_extras_bps));
end;
$function$;

revoke all on function private.block_figures(uuid, uuid, integer, integer, integer, integer, text)
  from public, anon, authenticated;
grant execute on function private.block_figures(uuid, uuid, integer, integer, integer, integer, text)
  to service_role;

-- The B7 signature, by the night's rule.
create or replace function private.block_figures(
  p_event_id uuid, p_block_id uuid,
  p_talli_parking_bps integer, p_warden_parking_bps integer,
  p_host_parking_bps integer, p_warden_extras_bps integer)
returns jsonb
language sql
stable security definer
set search_path to 'public'
as $function$
  select private.block_figures(p_event_id, p_block_id, p_talli_parking_bps,
           p_warden_parking_bps, p_host_parking_bps, p_warden_extras_bps,
           private.night_host_rule(p_event_id));
$function$;

-- A block's figures at the percentages in force now, by the night's rule.
-- The report's figures for a night not settled, the wardens' amount an
-- allocation must add up to, and what a settled night would come to now.
create or replace function private.block_figures_now(p_event_id uuid, p_block_id uuid)
returns jsonb
language sql
stable security definer
set search_path to 'public'
as $function$
  select private.block_figures(p_event_id, p_block_id, s.talli_parking_bps,
           s.warden_parking_bps, s.host_parking_bps, s.warden_extras_bps,
           private.night_host_rule(p_event_id))
    from settlement_setting s where s.id;
$function$;

-- ------------------------------------------------------ the report

-- As B7, with the rule: each block's (as settled, or the night's when
-- not), and the night's.
create or replace function public.settlement_report(p_event_id uuid)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public'
as $function$
declare
  e   event%rowtype;
  v_rule   text;
  v_blocks jsonb;
begin
  select * into e from event where id = p_event_id;
  if not found then
    raise exception 'NO_EVENT: no such night' using errcode = 'check_violation';
  end if;
  v_rule := private.night_host_rule(e.id);

  select coalesce(jsonb_agg(x order by x ->> 'sort', x ->> 'name'), '[]'::jsonb)
    into v_blocks
    from (
      select jsonb_build_object(
        'block_id', b.id, 'name', b.name, 'sort', lpad(b.sort_order::text, 6, '0'),
        'settled', coalesce(ns.is_settled, false),
        'settled_at', ns.settled_at, 'settled_by', sb.email,
        'reopened_at', ns.reopened_at, 'reopened_by', rb.email,
        'host_rule', case when ns.is_settled then ns.host_rule else v_rule end,
        -- Settled: the figures as they were settled. Otherwise, as they stand.
        'figures', case when ns.is_settled then ns.figures
                        else private.block_figures_now(e.id, b.id) end,
        -- Settled, and the night's money has moved since (a late refund):
        -- what it would come to now, so the difference is not missed.
        'now_net_cents', case when ns.is_settled
                              then (private.block_figures_now(e.id, b.id) ->> 'net_cents')::bigint end,
        'allocation', (select coalesce(jsonb_agg(jsonb_build_object(
                          'host_user_id', a.host_user_id, 'email', hu.email,
                          'amount_cents', a.amount_cents, 'set_by', setter.email, 'set_at', a.set_at)
                          order by hu.email), '[]'::jsonb)
                         from warden_allocation a
                         join host_user hu on hu.id = a.host_user_id
                         left join host_user setter on setter.id = a.set_by
                        where a.event_id = e.id and a.block_id = b.id),
        -- Who worked the block that night, as a starting point: checked a
        -- car in, took the money, recorded a lost space. Then anyone with
        -- the block switched on, and anyone already allocated.
        'people', (select coalesce(jsonb_agg(jsonb_build_object(
                      'host_user_id', hu.id, 'email', hu.email,
                      'worked', p.worked) order by p.worked desc, hu.email), '[]'::jsonb)
                     from (select who, bool_or(worked) as worked from (
                             select l.checked_in_by as who, true as worked
                               from private.settlement_lines(e.id) l where l.block_id = b.id
                             union all
                             select l.cash_collected_by, true
                               from private.settlement_lines(e.id) l where l.block_id = b.id
                             union all
                             select bk.checked_in_by, true
                               from booking bk join property pp on pp.id = bk.property_id
                              where bk.event_id = e.id and pp.block_id = b.id
                             union all
                             select ls.recorded_by, true
                               from lost_space ls join property pp on pp.id = ls.property_id
                              where ls.event_id = e.id and pp.block_id = b.id
                             union all
                             select g.host_user_id, false
                               from staff_block_access g
                              where g.block_id = b.id and g.active
                             union all
                             select a.host_user_id, false
                               from warden_allocation a
                              where a.event_id = e.id and a.block_id = b.id
                           ) w where who is not null group by who) p
                     join host_user hu on hu.id = p.who)
      ) as x
      from private.night_blocks(e.id) nb(block_id)
      join block b on b.id = nb.block_id
      left join night_settlement ns on ns.event_id = e.id and ns.block_id = b.id
      left join host_user sb on sb.id = ns.settled_by
      left join host_user rb on rb.id = ns.reopened_by
    ) q;

  return jsonb_build_object(
    'event_id', e.id, 'name', e.name, 'starts_at', e.starts_at, 'status', e.status,
    'host_rule', v_rule,
    'settings', (select to_jsonb(s) - 'id' from settlement_setting s where s.id),
    'blocks', v_blocks);
end;
$function$;

-- ------------------------------------------------------ settling

-- As B7, storing the rule the block was settled by: the night's, which is
-- 'own_cars' from this release unless the night was settled before it.
create or replace function public.settle_night(p_event_id uuid, p_block_id uuid, p_by uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  e        event%rowtype;
  s        settlement_setting%rowtype;
  v_rule   text;
  v_fig    jsonb;
  v_alloc  bigint;
  v_alloc_lines jsonb;
begin
  select * into e from event where id = p_event_id for update;
  if not found then
    raise exception 'NO_EVENT: no such night' using errcode = 'check_violation';
  end if;
  if e.status not in ('closed', 'cancelled') then
    raise exception 'NIGHT_NOT_CLOSED: close the night before settling it'
      using errcode = 'check_violation';
  end if;
  if not exists (select 1 from private.night_blocks(p_event_id) b where b = p_block_id) then
    raise exception 'NO_BLOCK: that block has nothing on this night' using errcode = 'check_violation';
  end if;
  if private.block_settled(p_event_id, p_block_id) then
    raise exception 'NIGHT_SETTLED: this night is already settled for that block'
      using errcode = 'check_violation';
  end if;

  -- A night closed before B7 has no snapshot yet: take it now.
  if not exists (select 1 from night_site_spaces
                  where event_id = p_event_id and block_id = p_block_id) then
    perform public.snapshot_night_spaces(p_event_id);
  end if;

  v_rule := private.night_host_rule(p_event_id);
  select * into s from settlement_setting where id;
  v_fig := private.block_figures(p_event_id, p_block_id, s.talli_parking_bps,
             s.warden_parking_bps, s.host_parking_bps, s.warden_extras_bps, v_rule);

  select coalesce(sum(amount_cents), 0),
         coalesce(jsonb_agg(jsonb_build_object('host_user_id', a.host_user_id,
                    'email', hu.email, 'amount_cents', a.amount_cents) order by hu.email), '[]'::jsonb)
    into v_alloc, v_alloc_lines
    from warden_allocation a join host_user hu on hu.id = a.host_user_id
   where a.event_id = p_event_id and a.block_id = p_block_id;

  if v_alloc <> (v_fig ->> 'wardens_cents')::bigint then
    raise exception 'ALLOCATION_NOT_EQUAL: allocate the wardens'' % cents before settling (% allocated)',
      v_fig ->> 'wardens_cents', v_alloc using errcode = 'check_violation';
  end if;

  v_fig := v_fig || jsonb_build_object('allocation', v_alloc_lines);

  insert into night_settlement (event_id, block_id, is_settled, talli_parking_bps,
         warden_parking_bps, host_parking_bps, warden_extras_bps, host_rule, figures,
         settled_at, settled_by)
  values (p_event_id, p_block_id, true, s.talli_parking_bps, s.warden_parking_bps,
          s.host_parking_bps, s.warden_extras_bps, v_rule, v_fig, now(), p_by)
  on conflict (event_id, block_id) do update set
    is_settled = true,
    talli_parking_bps = excluded.talli_parking_bps,
    warden_parking_bps = excluded.warden_parking_bps,
    host_parking_bps = excluded.host_parking_bps,
    warden_extras_bps = excluded.warden_extras_bps,
    host_rule = excluded.host_rule,
    figures = excluded.figures,
    settled_at = excluded.settled_at,
    settled_by = excluded.settled_by,
    reopened_at = null,
    reopened_by = null;

  return v_fig;
end;
$function$;

-- reopen_settlement is unchanged: it sets is_settled false and leaves
-- host_rule where it was, so the night goes on being worked out, and is
-- settled again, by the rule it was settled with.
