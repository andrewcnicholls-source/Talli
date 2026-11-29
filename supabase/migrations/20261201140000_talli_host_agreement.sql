-- =====================================================================
--  The host agreement, accepted per host (Task 11 of the December plan).
--
--  host-terms.html is the agreement a host is asked to accept. Hosts do
--  not sign in yet, so Andrew accepts it on their behalf when he signs
--  them up, and this records that: which version, when, and who typed
--  it in. Nothing about the agreement's wording lives in the database
--  except its version, so a new draft is a new version string here and
--  on the page, and every host shows as accepted an older one until
--  they are asked again.
--
--  Additive: three nullable columns, and save_host_details gains one
--  key. Everything else it did is kept, from its definition in
--  20261121100000_talli_host_settlement.
-- =====================================================================

alter table host
  add column if not exists agreement_version     text,
  add column if not exists agreement_accepted_at timestamptz,
  add column if not exists agreement_accepted_by uuid references host_user(id) on delete set null;

comment on column host.agreement_version is
  'The version of host-terms.html this host accepted ("2026-12"), or null if none.';
comment on column host.agreement_accepted_at is
  'When Andrew recorded the host''s acceptance. Kept from the first time for a version.';
comment on column host.agreement_accepted_by is
  'The host_user who recorded it (the x-talli-actor gate-ops sends), or null.';

-- Email, phone and payout notes as before; absent keys are left alone.
-- p_details.agreement_accepted = true stamps the current version. false or
-- absent leaves an acceptance alone: it is never withdrawn from here.
create or replace function public.save_host_details(p_host_id uuid, p_details jsonb)
returns jsonb
language plpgsql
set search_path to 'public'
as $function$
declare
  -- The version host-terms.html shows. Change both together.
  c_agreement_version constant text := '2026-12';
  v_email text := nullif(btrim(p_details ->> 'email'), '');
  v_accept boolean := coalesce(p_details ->> 'agreement_accepted', 'false') = 'true';
  h host%rowtype;
begin
  select * into h from host where id = p_host_id;
  if not found then
    raise exception 'NO_HOST: no such host' using errcode = 'check_violation';
  end if;
  if p_details ? 'email' then
    if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      raise exception 'BAD_EMAIL: that is not an email address' using errcode = 'check_violation';
    end if;
  end if;

  update host set
    email        = case when p_details ? 'email' then lower(v_email) else email end,
    phone        = case when p_details ? 'phone'
                        then nullif(btrim(p_details ->> 'phone'), '') else phone end,
    payout_notes = case when p_details ? 'payout_notes'
                        then nullif(btrim(p_details ->> 'payout_notes'), '') else payout_notes end,
    agreement_version     = case when v_accept then c_agreement_version else agreement_version end,
    agreement_accepted_at = case when v_accept and agreement_version is distinct from c_agreement_version
                                 then now() else agreement_accepted_at end,
    agreement_accepted_by = case when v_accept and agreement_version is distinct from c_agreement_version
                                 then private.current_actor() else agreement_accepted_by end
   where id = p_host_id
  returning * into h;

  return jsonb_build_object('host_id', h.id, 'name', h.name, 'email', h.email,
                            'phone', h.phone, 'payout_notes', h.payout_notes,
                            'agreement_version', h.agreement_version,
                            'agreement_accepted_at', h.agreement_accepted_at);
end;
$function$;

revoke all on function public.save_host_details(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_host_details(uuid, jsonb) to service_role;
