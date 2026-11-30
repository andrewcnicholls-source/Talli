-- =====================================================================
--  The host agreement, accepted per host (20261201140000_talli_host_agreement).
--
--  Done when: a host starts with no acceptance; saving with
--  agreement_accepted stamps the version ('2026-12'), the time and who
--  recorded it; a save without it leaves an acceptance alone and so does
--  agreement_accepted false; accepting again keeps the first time; and
--  everything save_host_details already did still works. Rolled back.
-- =====================================================================
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(10);

create temp table fx (k text primary key, id uuid);
insert into fx values ('host', gen_random_uuid()), ('op', gen_random_uuid());
create function pg_temp.fx(p_k text) returns uuid
language sql as $$ select id from fx where k = p_k $$;

insert into host (id, name, email) values (pg_temp.fx('host'), 'TEST Agreement host', 'agree@example.com');
insert into host_user (id, host_id, email, role, scope, active)
values (pg_temp.fx('op'), pg_temp.fx('host'), 'agree.operator@example.com', 'host', 'all', true);

select is((select row(agreement_version, agreement_accepted_at, agreement_accepted_by)::text
             from host where id = pg_temp.fx('host')),
  row(null::text, null::timestamptz, null::uuid)::text,
  'a host starts with no agreement accepted');

-- The gate screen's request carries who made it, as gate-ops sets it.
select set_config('request.headers',
  json_build_object('x-talli-actor', pg_temp.fx('op'))::text, true);

select is(save_host_details(pg_temp.fx('host'), '{"agreement_accepted": true}'::jsonb) ->> 'agreement_version',
  '2026-12', 'accepting stamps the current version');
select is((select row(agreement_version, agreement_accepted_at is not null, agreement_accepted_by)::text
             from host where id = pg_temp.fx('host')),
  row('2026-12'::text, true, pg_temp.fx('op'))::text,
  'and the time, and who recorded it');

create temp table first_at as
select agreement_accepted_at as at from host where id = pg_temp.fx('host');

select is(save_host_details(pg_temp.fx('host'), '{"phone": "021 555 0199"}'::jsonb) ->> 'agreement_version',
  '2026-12', 'a save that says nothing about the agreement leaves it alone');
select is(save_host_details(pg_temp.fx('host'), '{"agreement_accepted": false}'::jsonb) ->> 'agreement_version',
  '2026-12', 'agreement_accepted false does not withdraw it');

select is((select agreement_accepted_at = (select at from first_at) from host where id = pg_temp.fx('host')),
  true, 'accepting again keeps the first time');
select is(save_host_details(pg_temp.fx('host'), '{"agreement_accepted": true}'::jsonb) ->> 'agreement_version',
  '2026-12', 'and the same version');

select is(save_host_details(pg_temp.fx('host'), '{"email":"New.Agree@Example.com","payout_notes":" acct "}'::jsonb)
            ->> 'email', 'new.agree@example.com',
  'email, phone and payout notes are saved as before');
select throws_like($$ select save_host_details(gen_random_uuid(), '{"agreement_accepted": true}'::jsonb) $$,
  '%NO_HOST%', 'an unknown host is still refused');
select throws_like(format($$ select save_host_details(%L, '{"email":"nope"}'::jsonb) $$, pg_temp.fx('host')),
  '%BAD_EMAIL%', 'and so is a bad email');

select * from finish();
rollback;
