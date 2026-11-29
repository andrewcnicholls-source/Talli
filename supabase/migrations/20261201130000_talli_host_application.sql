-- =====================================================================
--  Talli — "Host your driveway" (December release, Task 10)
--
--  A neighbour fills in a short public form: address, name, email,
--  mobile and a note ("I can fit about 4"). No account is made. It
--  rides the contact-us path: stored by submit_contact(), emailed to
--  bookings@ by submit-contact, and listed on the gate screen's
--  Insights tab, tagged so it is not mistaken for a question. Andrew
--  vets every host for now.
--
--    contact_message.topic    'contact' (the homepage form) or 'host'.
--    contact_message.address  the driveway, for a host application.
--    submit_contact()         now takes both. A host application needs
--                             an address and a mobile, and more than
--                             20 in an hour is refused: a public form
--                             that emails the operator needs a ceiling.
--    contact_messages()       the operator's list carries both.
--
--  The four-argument submit_contact stays, as a plain contact message,
--  so nothing that calls it changes. Additive: two columns, one function
--  added, one replaced.
-- =====================================================================

alter table contact_message
  add column if not exists topic text not null default 'contact',
  add column if not exists address text;

alter table contact_message drop constraint if exists contact_message_topic_check;
alter table contact_message add constraint contact_message_topic_check
  check (topic in ('contact', 'host'));
alter table contact_message drop constraint if exists contact_message_address_check;
alter table contact_message add constraint contact_message_address_check
  check (char_length(address) <= 200);

comment on column contact_message.topic is
  '''contact'' for the homepage form, ''host'' for a host-your-driveway application.';
comment on column contact_message.address is
  'The driveway offered, on a host application. Null on a contact message.';

-- --------------------------------------------------------- submit_contact

create or replace function public.submit_contact(
  p_message text,
  p_name    text,
  p_email   text,
  p_phone   text,
  p_topic   text,
  p_address text
)
returns jsonb
language plpgsql
set search_path to 'public'
as $function$
declare
  v_message text := nullif(trim(coalesce(p_message, '')), '');
  v_name    text := nullif(trim(coalesce(p_name, '')), '');
  v_email   text := nullif(trim(coalesce(p_email, '')), '');
  v_phone   text := nullif(trim(coalesce(p_phone, '')), '');
  v_topic   text := coalesce(nullif(trim(coalesce(p_topic, '')), ''), 'contact');
  v_address text := nullif(trim(coalesce(p_address, '')), '');
  v_id      uuid;
begin
  if v_topic not in ('contact', 'host') then
    raise exception 'BAD_TOPIC: That form is not one we have.';
  end if;
  if v_message is null then
    raise exception 'NO_MESSAGE: Write a message first.';
  end if;
  if char_length(v_message) > 4000 then
    raise exception 'TOO_LONG: That message is too long.';
  end if;
  if v_email is null and v_phone is null then
    raise exception 'NO_REPLY: Leave an email or a phone number so we can reply.';
  end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'BAD_EMAIL: That email address does not look right.';
  end if;
  if v_phone is not null and v_phone !~ '^[0-9+() .-]{6,40}$' then
    raise exception 'BAD_PHONE: That phone number does not look right.';
  end if;
  if char_length(v_name) > 120 or char_length(v_email) > 254 then
    raise exception 'TOO_LONG: That name or email is too long.';
  end if;
  if char_length(v_address) > 200 then
    raise exception 'TOO_LONG: That address is too long.';
  end if;

  if v_topic = 'host' then
    if v_address is null then
      raise exception 'NO_ADDRESS: Tell us the address of the driveway.';
    end if;
    if v_phone is null then
      raise exception 'NO_PHONE: Leave a mobile number so Andrew can arrange a time to look.';
    end if;
    -- A public form that emails the operator needs a ceiling.
    if (select count(*) from contact_message
         where topic = 'host' and created_at > now() - interval '1 hour') >= 20 then
      raise exception 'TOO_MANY: Lots of applications just now — try again in an hour.';
    end if;
  else
    v_address := null;
  end if;

  insert into contact_message (name, email, phone, message, topic, address)
  values (v_name, v_email, v_phone, v_message, v_topic, v_address)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$function$;

comment on function public.submit_contact(text, text, text, text, text, text) is
  'The one way a contact message or host application is written. A host '
  'application needs an address and a mobile, and is capped at 20 an hour.';

revoke all on function public.submit_contact(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.submit_contact(text, text, text, text, text, text) to service_role;

-- The original four-argument form, kept so existing callers and tests
-- still mean what they did: a contact message.
create or replace function public.submit_contact(
  p_message text,
  p_name    text default null,
  p_email   text default null,
  p_phone   text default null
)
returns jsonb
language sql
set search_path to 'public'
as $function$
  select public.submit_contact(p_message, p_name, p_email, p_phone, 'contact', null);
$function$;

revoke all on function public.submit_contact(text, text, text, text) from public, anon, authenticated;
grant execute on function public.submit_contact(text, text, text, text) to service_role;

-- ------------------------------------------------------- contact_messages

create or replace function public.contact_messages(p_limit int default 50)
returns jsonb
language sql
stable
set search_path to 'public'
as $function$
  select jsonb_build_object(
    'open', (select count(*) from contact_message where handled_at is null),
    'messages', coalesce((
      select jsonb_agg(x order by x->>'created_at' desc)
        from (
          select jsonb_build_object(
                   'id', m.id,
                   'created_at', m.created_at,
                   'name', m.name,
                   'email', m.email,
                   'phone', m.phone,
                   'message', m.message,
                   'topic', m.topic,
                   'address', m.address,
                   'emailed', m.emailed_at is not null,
                   'handled', m.handled_at is not null) as x
            from contact_message m
           order by m.created_at desc
           limit greatest(1, least(coalesce(p_limit, 50), 200))
        ) latest), '[]'::jsonb));
$function$;
