-- =====================================================================
--  Host your driveway (20261201130000_talli_host_application).
--
--  Done when: an application is stored with its topic and address; one
--  with no address or no phone is refused by name; the old four-argument
--  contact call still means a plain contact message; the 21st host
--  application in an hour is refused, though a contact message is not;
--  and the operator's list says which is which. Rolled back.
-- =====================================================================
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(10);

delete from contact_message;

create temp table made (k text primary key, id uuid);
insert into made values ('host',
  (submit_contact('I can fit about 4', ' Pat ', 'pat@example.com', '021 555 0102',
                  'host', ' 12 Example St, Sandringham ')->>'id')::uuid);

select is((select row(topic, address, name, phone, message)::text from contact_message
            where id = (select id from made where k = 'host')),
  row('host', '12 Example St, Sandringham', 'Pat', '021 555 0102', 'I can fit about 4')::text,
  'an application is stored with its topic and address, trimmed');

select throws_like($$ select submit_contact('about 4', 'Pat', 'pat@example.com', '021 555 0102', 'host', '  ') $$,
  '%NO_ADDRESS%', 'an application with no address is refused');
select throws_like($$ select submit_contact('about 4', 'Pat', 'pat@example.com', null, 'host', '12 Example St') $$,
  '%NO_PHONE%', 'and so is one with no mobile');
select throws_like($$ select submit_contact('hi', null, 'a@example.com', null, 'spam', null) $$,
  '%BAD_TOPIC%', 'a topic that is neither is refused');
select throws_like($$ select submit_contact('about 4', 'Pat', 'pat@example.com', '021 555 0102', 'host', repeat('x', 201)) $$,
  '%TOO_LONG%', 'an address has a limit');

-- Its own statement: a row inserted inside a select is not yet visible to it.
insert into made values ('plain',
  (submit_contact('Hello', null, 'a@example.com')->>'id')::uuid);
select is((select row(topic, address)::text from contact_message
            where id = (select id from made where k = 'plain')),
  row('contact', null::text)::text,
  'the old call is still a plain contact message, with no address');

-- 1 host application is already in; 19 more reach the cap of 20.
select lives_ok($$ select submit_contact('about 4', 'Pat', 'pat@example.com', '021 555 0102', 'host', n || ' Example St')
                     from generate_series(2, 20) n $$,
  'twenty applications in an hour are taken');
select throws_like($$ select submit_contact('about 4', 'Pat', 'pat@example.com', '021 555 0102', 'host', '21 Example St') $$,
  '%TOO_MANY%', 'the 21st is refused');
select lives_ok($$ select submit_contact('Hello again', null, 'a@example.com') $$,
  'but the cap does not stop an ordinary message');

select is((select m->>'topic' from jsonb_array_elements(contact_messages()->'messages') m
            where m->>'address' = '12 Example St, Sandringham'),
  'host', 'the operator''s list carries the topic and address');

select * from finish();
rollback;
