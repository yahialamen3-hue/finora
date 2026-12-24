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
