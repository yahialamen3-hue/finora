-- Finora: medicine push notices. Run once in Supabase > SQL Editor.
create table if not exists med_push (ep text primary key, g text not null, sub jsonb not null, lo date, en date, dn date, at timestamptz default now());
create table if not exists med_cfg (k text primary key, v text not null);
alter table med_push enable row level security;
alter table med_cfg enable row level security;
revoke all on med_push, med_cfg from anon, authenticated;
grant select, insert, update, delete on med_push, med_cfg to service_role; -- new projects don't grant this by default

-- a phone signs up for notices (or updates its address) and sets its group's dates
create or replace function med_sub(p_g text, p_sub jsonb, p_low date, p_end date) returns void
language plpgsql security definer set search_path = public as $$
begin
  if length(p_g) <> 64 or coalesce(p_sub->>'endpoint','') !~ '^https://' or length(p_sub::text) > 2000 then raise exception 'bad'; end if;
  insert into med_push (ep, g, sub, lo, en) values (p_sub->>'endpoint', p_g, p_sub, p_low, p_end)
    on conflict (ep) do update set g = excluded.g, sub = excluded.sub, lo = excluded.lo, en = excluded.en, at = now();
  update med_push set lo = p_low, en = p_end where g = p_g;
end $$;
revoke all on function med_sub(text, jsonb, date, date) from public;
grant execute on function med_sub(text, jsonb, date, date) to anon;

-- every morning 09:00 Tripoli (07:00 UTC)
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('finora-medpush', '0 7 * * *', $$select net.http_post(url := 'https://dlhczrivdhtkbbnctowj.supabase.co/functions/v1/medpush', headers := '{"Content-Type":"application/json"}'::jsonb, body := '{"run":1}'::jsonb)$$);

-- Buthaina's notices (daily message in the morning with the medicine run, the cat in the evening)
create table if not exists msg_push (ep text primary key, sub jsonb not null, da date, dp date, at timestamptz default now());
alter table msg_push enable row level security;
revoke all on msg_push from anon, authenticated;
grant select, insert, update, delete on msg_push to service_role;
create or replace function msg_sub(p_sub jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(p_sub->>'endpoint','') !~ '^https://' or length(p_sub::text) > 2000 then raise exception 'bad'; end if;
  insert into msg_push (ep, sub) values (p_sub->>'endpoint', p_sub) on conflict (ep) do update set sub = excluded.sub, at = now();
end $$;
revoke all on function msg_sub(jsonb) from public;
grant execute on function msg_sub(jsonb) to anon;

-- end-of-day reminder for every user (on by default once the phone allows notifications; hour picked in settings)
create table if not exists day_push (ep text primary key, sub jsonb not null, hr smallint not null default 21, en boolean not null default false, dd date, at timestamptz default now());
alter table day_push enable row level security;
revoke all on day_push from anon, authenticated;
grant select, insert, update, delete on day_push to service_role;
create or replace function day_sub(p_sub jsonb, p_hr int, p_en boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(p_sub->>'endpoint','') !~ '^https://' or length(p_sub::text) > 2000 or p_hr not between 0 and 23 then raise exception 'bad'; end if;
  insert into day_push (ep, sub, hr, en) values (p_sub->>'endpoint', p_sub, p_hr, coalesce(p_en,false))
  on conflict (ep) do update set sub = excluded.sub, hr = excluded.hr, en = excluded.en, at = now();
end $$;
create or replace function day_off(p_ep text) returns void
language sql security definer set search_path = public as $$ delete from day_push where ep = p_ep $$;
revoke all on function day_sub(jsonb, int, boolean) from public;
revoke all on function day_off(text) from public;
grant execute on function day_sub(jsonb, int, boolean) to anon;
grant execute on function day_off(text) to anon;
-- every hour on the hour: reminders at each user's hour, and the cat at 19:00 Tripoli
select cron.schedule('finora-hourly', '0 * * * *', $$select net.http_post(url := 'https://dlhczrivdhtkbbnctowj.supabase.co/functions/v1/medpush', headers := '{"Content-Type":"application/json"}'::jsonb, body := '{"ev":1}'::jsonb)$$);

-- cat chat: a notice to the other phone on each new message (group id = hash of the chat channel, made on the phones)
create table if not exists chat_push (ep text primary key, g text not null, sub jsonb not null, w smallint not null default 0, at timestamptz default now());
alter table chat_push enable row level security;
revoke all on chat_push from anon, authenticated;
grant select, insert, update, delete on chat_push to service_role;
create or replace function chat_sub(p_g text, p_sub jsonb, p_w int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_g !~ '^[0-9a-f]{64}$' or coalesce(p_sub->>'endpoint','') !~ '^https://' or length(p_sub::text) > 2000 or p_w not between 0 and 2 then raise exception 'bad'; end if;
  insert into chat_push (ep, g, sub, w) values (p_sub->>'endpoint', p_g, p_sub, p_w)
  on conflict (ep) do update set g = excluded.g, sub = excluded.sub, w = excluded.w, at = now();
end $$;
revoke all on function chat_sub(text, jsonb, int) from public;
grant execute on function chat_sub(text, jsonb, int) to anon;
