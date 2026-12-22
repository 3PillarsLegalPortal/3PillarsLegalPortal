-- Three Pillars Legal portal · version 2.15
-- Part 1: VAT on invoices and retainers. Part 2: Ask the firm (retainer requests). Run after portal-v2.12.sql.
-- Safe to run more than once.

-- ============================================================================
-- Part 1 · VAT
-- The Founding Partner's rule: VAT at 7.5% is added to every professional fee, whatever the
-- client's currency or residence. Fees are entered BEFORE VAT; the database adds VAT and the
-- invoice total (amount) is what the client pays.
--   extra work and retainer invoices: fee + VAT
--   disbursements (filing fees, travel): passed on at cost, no VAT added (change below if your
--   tax adviser says otherwise)
-- The rate is read from the 'quick' settings row (vatRate), the same one the fixed-price
-- services use, so one change updates both.
-- ============================================================================

alter table public.invoices add column if not exists net      numeric;
alter table public.invoices add column if not exists vat      numeric;
alter table public.invoices add column if not exists vat_rate numeric;
comment on column public.invoices.amount is 'Total the client pays (net + vat)';
comment on column public.retainers.amount is 'Monthly fee before VAT';

create or replace function public.vat_rate() returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select (value ->> 'vatRate')::numeric from public.settings where key = 'quick'), 0.075);
$$;
grant execute on function public.vat_rate() to authenticated, service_role;

-- p_amount is now the fee BEFORE VAT.
create or replace function public.create_invoice(
  p_client uuid, p_matter uuid, p_kind text, p_description text, p_amount numeric, p_currency text,
  p_days int default 14, p_period text default null, p_retainer uuid default null
) returns public.invoices
language plpgsql security definer set search_path = public as $$
declare v public.invoices; v_rate numeric; v_vat numeric;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter an amount greater than zero'; end if;
  if p_matter is not null and not exists (select 1 from public.matters where id = p_matter and client_id = p_client) then
    raise exception 'That matter belongs to another client';
  end if;
  if p_retainer is not null and not exists (select 1 from public.retainers where id = p_retainer and client_id = p_client) then
    raise exception 'That retainer belongs to another client';
  end if;
  v_rate := case when p_kind = 'disbursement' then 0 else public.vat_rate() end;
  v_vat  := round(p_amount * v_rate, 2);
  insert into public.invoices (no, client_id, matter_id, kind, description, net, vat, vat_rate, amount, currency, due_at, period, retainer_id, created_by)
  values (public.next_invoice_no(), p_client, p_matter, p_kind, trim(p_description), round(p_amount, 2), v_vat, v_rate, round(p_amount, 2) + v_vat,
          upper(coalesce(p_currency,'NGN')), now() + make_interval(days => greatest(1, least(coalesce(p_days, 14), 90))), p_period, p_retainer, auth.uid())
  returning * into v;
  insert into public.audit_log (matter_id, actor_id, action)
  values (p_matter, auth.uid(), 'Invoice ' || v.no || ' raised: ' || v.description || ' · ' || v.currency || ' ' || to_char(v.net, 'FM999,999,999,990.00')
          || case when v.vat > 0 then ' + VAT ' || to_char(v.vat, 'FM999,999,999,990.00') || ' = ' || to_char(v.amount, 'FM999,999,999,990.00') else ' (no VAT: disbursement)' end);
  return v;
end $$;

-- ============================================================================
-- Part 2 · Ask the firm: retainer requests from the portal, email and WhatsApp
-- Each request is triaged (AI, or rules if AI is unavailable) into a lane with an estimate of
-- lawyer hours. The database, not the browser, decides the cost card:
--   inside the retainer and within this month's hours -> included, work starts
--   outside the retainer, or over this month's hours  -> the firm prices it; the client accepts
--     the quote in the portal, which raises an invoice (fee + VAT) and starts the work
-- A lawyer signs off every request; on completion the confirmed points join the client profile.
-- All writes go through the functions below; tables have read policies only.
-- ============================================================================

alter table public.retainers add column if not exists tier  text check (tier in ('essential','growth','gc'));
alter table public.retainers add column if not exists hours numeric check (hours > 0 and hours <= 200);

create table if not exists public.asks (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.profiles(id),
  channel        text not null default 'portal' check (channel in ('portal','email','whatsapp')),
  body           text not null check (char_length(body) between 10 and 4000),
  title          text not null default '' check (char_length(title) <= 120),
  lane           text check (lane in ('instant','review','lawyer','outside')),
  est_hours      numeric not null default 0 check (est_hours between 0 and 40),
  flags          jsonb not null default '[]'::jsonb,
  plan           text not null default '' check (char_length(plan) <= 400),
  triaged_by     text check (triaged_by in ('ai','rules','lawyer')),
  cost           jsonb not null default '{}'::jsonb,
  status         text not null default 'triaging' check (status in ('triaging','awaiting-quote','awaiting-approval','in-progress','done','declined')),
  decline_reason text,
  invoice_id     uuid references public.invoices(id),
  accepted_at    timestamptz,
  completed_at   timestamptz,
  completion     jsonb,
  source_ref     text,                -- the email or WhatsApp message id, so a retried delivery is not stored twice
  created_at     timestamptz not null default now(),
  created_by     uuid references public.profiles(id)
);
create unique index if not exists asks_source_ref on public.asks(source_ref) where source_ref is not null;
create index if not exists asks_client_idx on public.asks(client_id, created_at);
alter table public.asks enable row level security;
drop policy if exists asks_read on public.asks;
create policy asks_read on public.asks for select using (client_id = auth.uid() or public.is_staff());

create table if not exists public.client_facts (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null references public.profiles(id),
  fact            text not null check (char_length(fact) between 1 and 300),
  ask_id          uuid references public.asks(id) on delete set null,
  created_by      uuid references public.profiles(id),
  created_by_name text not null default '',
  created_at      timestamptz not null default now()
);
create index if not exists client_facts_client_idx on public.client_facts(client_id, created_at);
alter table public.client_facts enable row level security;
drop policy if exists client_facts_read on public.client_facts;
create policy client_facts_read on public.client_facts for select using (client_id = auth.uid() or public.is_staff());
drop policy if exists client_facts_staff_delete on public.client_facts;
create policy client_facts_staff_delete on public.client_facts for delete using (public.is_staff());

-- Messages from senders the portal could not match to a client. Staff only; nothing is triaged.
create table if not exists public.inbound_unmatched (
  id          uuid primary key default gen_random_uuid(),
  channel     text not null check (channel in ('email','whatsapp')),
  sender      text not null check (char_length(sender) <= 320),
  body        text not null check (char_length(body) <= 4000),
  source_ref  text unique,
  received_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles(id)
);
alter table public.inbound_unmatched enable row level security;
drop policy if exists inbound_unmatched_staff on public.inbound_unmatched;
create policy inbound_unmatched_staff on public.inbound_unmatched for select using (public.is_staff());

alter table public.ai_log drop constraint if exists ai_log_kind_check;
alter table public.ai_log add constraint ai_log_kind_check check (kind in ('answer','triage','doccheck','asktriage'));

create or replace function public.is_service() returns boolean
language sql stable as $$ select coalesce(auth.jwt() ->> 'role', '') = 'service_role' $$;

-- Hours of the client's retainer used this calendar month (Lagos time), leaving out one request.
create or replace function public.ask_hours_used(p_client uuid, p_except uuid default null) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(case when a.status = 'done' and a.completion ? 'hoursSpent' then (a.completion ->> 'hoursSpent')::numeric else a.est_hours end), 0)
  from public.asks a
  where a.client_id = p_client and (p_except is null or a.id <> p_except)
    and a.status not in ('declined','triaging') and a.cost ->> 'type' = 'included'
    and a.created_at >= (date_trunc('month', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos');
$$;
grant execute on function public.ask_hours_used(uuid, uuid) to authenticated, service_role;

-- Decides the cost card from the lane, the estimate and the hours left. Internal only.
create or replace function public._price_ask(p_ask uuid) returns public.asks
language plpgsql security definer set search_path = public as $$
declare a public.asks; r public.retainers; cap numeric; remaining numeric; cur text;
begin
  select * into a from public.asks where id = p_ask for update;
  if a.accepted_at is not null or a.status in ('done','declined') then return a; end if;
  select * into r from public.retainers where client_id = a.client_id and status = 'active';
  cap := coalesce(r.hours, case r.tier when 'essential' then 5 when 'growth' then 15 when 'gc' then 30 else 0 end, 0);
  remaining := greatest(cap - public.ask_hours_used(a.client_id, a.id), 0);
  cur := coalesce(r.currency, 'NGN');
  if r.id is null then
    update public.asks set status = 'awaiting-quote', cost = jsonb_build_object('type','quote','currency',cur,'reason','no retainer') where id = a.id returning * into a;
  elsif a.lane = 'outside' then
    update public.asks set status = 'awaiting-quote', cost = jsonb_build_object('type','quote','currency',cur) where id = a.id returning * into a;
  elsif a.est_hours > remaining then
    update public.asks set status = 'awaiting-quote', cost = jsonb_build_object('type','overage','overHours', round(a.est_hours - remaining, 1),'currency',cur) where id = a.id returning * into a;
  else
    update public.asks set status = 'in-progress', cost = jsonb_build_object('type','included') where id = a.id returning * into a;
  end if;
  return a;
end $$;
revoke all on function public._price_ask(uuid) from public, anon, authenticated;

-- A client sends a request from the portal.
create or replace function public.create_ask(p_body text) returns public.asks
language plpgsql security definer set search_path = public as $$
declare a public.asks;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if (select count(*) from public.asks where client_id = auth.uid() and created_at > now() - interval '1 day') >= 20 then
    raise exception 'You have sent 20 requests today. Please message the firm instead.';
  end if;
  insert into public.asks (client_id, channel, body, created_by) values (auth.uid(), 'portal', trim(p_body), auth.uid()) returning * into a;
  insert into public.audit_log (matter_id, actor_id, action) values (null, auth.uid(), 'Ask the firm: request received from the portal');
  return a;
end $$;
grant execute on function public.create_ask(text) to authenticated;

-- Staff log a request that arrived another way; the inbound functions use ingest_ask instead.
create or replace function public.log_ask(p_client uuid, p_channel text, p_body text) returns public.asks
language plpgsql security definer set search_path = public as $$
declare a public.asks;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  insert into public.asks (client_id, channel, body, created_by) values (p_client, p_channel, trim(p_body), auth.uid()) returning * into a;
  insert into public.audit_log (matter_id, actor_id, action) values (null, auth.uid(), 'Ask the firm: request logged from ' || p_channel);
  return a;
end $$;
grant execute on function public.log_ask(uuid, text, text) to authenticated;

create or replace function public.ingest_ask(p_client uuid, p_channel text, p_body text, p_source_ref text) returns public.asks
language plpgsql security definer set search_path = public as $$
declare a public.asks;
begin
  if not public.is_service() then raise exception 'Server only'; end if;
  insert into public.asks (client_id, channel, body, source_ref) values (p_client, p_channel, left(trim(p_body), 4000), p_source_ref)
  on conflict (source_ref) where source_ref is not null do nothing returning * into a;
  if a.id is not null then insert into public.audit_log (matter_id, actor_id, action) values (null, null, 'Ask the firm: request received by ' || p_channel); end if;
  return a;
end $$;
revoke all on function public.ingest_ask(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.ingest_ask(uuid, text, text, text) to service_role;

-- Triage result from the server (AI or rules), or a lawyer's correction.
create or replace function public.apply_ask_triage(p_ask uuid, p_lane text, p_title text, p_est numeric, p_flags jsonb, p_plan text, p_by text) returns public.asks
language plpgsql security definer set search_path = public as $$
declare a public.asks;
begin
  select * into a from public.asks where id = p_ask;
  if a.id is null then raise exception 'Not found'; end if;
  if public.is_service() then
    if a.status <> 'triaging' then return a; end if;
  elsif not public.is_staff() then raise exception 'Staff only';
  elsif a.status in ('done','declined') then raise exception 'This request is closed';
  end if;
  update public.asks set lane = p_lane, title = left(coalesce(nullif(trim(p_title),''), a.title, ''), 120),
    est_hours = greatest(0, least(coalesce(p_est, 0), 40)),
    flags = case when public.is_service() then coalesce(p_flags, '[]'::jsonb) else a.flags end,
    plan = case when public.is_service() then left(coalesce(p_plan,''), 400) else a.plan end,
    triaged_by = case when public.is_service() then p_by else 'lawyer' end
  where id = p_ask;
  a := public._price_ask(p_ask);
  insert into public.audit_log (matter_id, actor_id, action) values (null, case when public.is_service() then null else auth.uid() end,
    'Ask the firm: ' || a.title || ' triaged as ' || a.lane || ', ' || a.est_hours || ' h, cost ' || coalesce(a.cost ->> 'type',''));
  return a;
end $$;
grant execute on function public.apply_ask_triage(uuid, text, text, numeric, jsonb, text, text) to authenticated, service_role;

create or replace function public.send_ask_quote(p_ask uuid, p_amount numeric, p_note text) returns public.asks
language plpgsql security definer set search_path = public as $$
declare a public.asks;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter a price before VAT'; end if;
  update public.asks set status = 'awaiting-approval', cost = cost || jsonb_build_object('amount', round(p_amount, 2), 'note', left(coalesce(p_note,''), 200))
  where id = p_ask and status = 'awaiting-quote' returning * into a;
  if a.id is null then raise exception 'This request is not waiting for a price'; end if;
  insert into public.audit_log (matter_id, actor_id, action) values (null, auth.uid(), 'Ask the firm: quote sent for ' || a.title || ' · ' || (a.cost ->> 'currency') || ' ' || p_amount || ' + VAT');
  return a;
end $$;
grant execute on function public.send_ask_quote(uuid, numeric, text) to authenticated;

-- The client accepts a quote: an invoice (fee + VAT) is raised and work starts.
create or replace function public.accept_ask_quote(p_ask uuid) returns public.asks
language plpgsql security definer set search_path = public as $$
declare a public.asks; v_rate numeric; v_net numeric; v_vat numeric; inv uuid;
begin
  select * into a from public.asks where id = p_ask for update;
  if a.id is null or a.client_id <> auth.uid() then raise exception 'Not found'; end if;
  if a.status <> 'awaiting-approval' then raise exception 'This quote is no longer open'; end if;
  v_net := round((a.cost ->> 'amount')::numeric, 2); v_rate := public.vat_rate(); v_vat := round(v_net * v_rate, 2);
  insert into public.invoices (no, client_id, kind, description, net, vat, vat_rate, amount, currency, due_at, created_by)
  values (public.next_invoice_no(), a.client_id, 'extra',
          left(a.title || case when a.cost ->> 'type' = 'overage' then ' (hours above retainer)' else ' (outside retainer)' end, 160),
          v_net, v_vat, v_rate, v_net + v_vat, coalesce(a.cost ->> 'currency', 'NGN'), now() + interval '14 days', auth.uid())
  returning id into inv;
  update public.asks set status = 'in-progress', accepted_at = now(), invoice_id = inv where id = a.id returning * into a;
  insert into public.audit_log (matter_id, actor_id, action) values (null, auth.uid(), 'Ask the firm: client accepted the quote for ' || a.title || '; invoice raised');
  return a;
end $$;
grant execute on function public.accept_ask_quote(uuid) to authenticated;

create or replace function public.decline_ask(p_ask uuid, p_reason text) returns public.asks
language plpgsql security definer set search_path = public as $$
declare a public.asks;
begin
  select * into a from public.asks where id = p_ask for update;
  if a.id is null then raise exception 'Not found'; end if;
  if public.is_staff() then
    if a.status in ('done','declined') or a.accepted_at is not null then raise exception 'This request can no longer be declined'; end if;
  elsif a.client_id = auth.uid() then
    if a.status <> 'awaiting-approval' then raise exception 'Only an open quote can be declined'; end if;
    p_reason := 'The client chose not to go ahead.';
  else raise exception 'Not found';
  end if;
  update public.asks set status = 'declined', decline_reason = left(coalesce(nullif(trim(p_reason),''), 'Declined by the firm.'), 300) where id = a.id returning * into a;
  insert into public.audit_log (matter_id, actor_id, action) values (null, auth.uid(), 'Ask the firm: declined · ' || a.title);
  return a;
end $$;
grant execute on function public.decline_ask(uuid, text) to authenticated;

-- A lawyer signs off: completion card, hours used and the profile points they confirmed.
create or replace function public.complete_ask(p_ask uuid, p_summary text, p_changes int, p_reviewed int, p_hours numeric, p_facts text[]) returns public.asks
language plpgsql security definer set search_path = public as $$
declare a public.asks; me public.profiles; mins numeric; turn text; f text;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  if coalesce(trim(p_summary), '') = '' then raise exception 'Write a short summary for the client'; end if;
  select * into a from public.asks where id = p_ask for update;
  if a.id is null or a.status <> 'in-progress' then raise exception 'This request is not in progress'; end if;
  select * into me from public.profiles where id = auth.uid();
  mins := extract(epoch from now() - a.created_at) / 60;
  turn := case when mins < 90 then '1 hour' when mins < 48 * 60 then round(mins / 60) || ' hours' else round(mins / 1440) || ' days' end;
  update public.asks set status = 'done', completed_at = now(), completion = jsonb_build_object(
      'summary', left(trim(p_summary), 1200), 'changes', greatest(coalesce(p_changes,0),0), 'reviewed', greatest(coalesce(p_reviewed,0),0),
      'hoursSpent', greatest(coalesce(p_hours, a.est_hours), 0), 'turnaround', turn, 'by', coalesce(nullif(me.full_name,''), me.email))
  where id = a.id returning * into a;
  foreach f in array coalesce(p_facts, '{}') loop
    if char_length(trim(f)) between 1 and 300 then
      insert into public.client_facts (client_id, fact, ask_id, created_by, created_by_name) values (a.client_id, trim(f), a.id, auth.uid(), coalesce(nullif(me.full_name,''), me.email));
    end if;
  end loop;
  insert into public.audit_log (matter_id, actor_id, action) values (null, auth.uid(), 'Ask the firm: signed off and sent · ' || a.title || ' · ' || (a.completion ->> 'hoursSpent') || ' h');
  return a;
end $$;
grant execute on function public.complete_ask(uuid, text, int, int, numeric, text[]) to authenticated;

-- Retainers now carry a tier and monthly hours. The old six-argument version is replaced.
drop function if exists public.create_retainer(uuid, text, numeric, text, int, text);
create or replace function public.create_retainer(p_client uuid, p_title text, p_amount numeric, p_currency text, p_day int, p_scope text, p_tier text default 'growth', p_hours numeric default null) returns public.retainers
language plpgsql security definer set search_path = public as $$
declare r public.retainers;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  insert into public.retainers (client_id, title, amount, currency, bill_day, scope, tier, hours, created_by)
  values (p_client, trim(p_title), p_amount, upper(coalesce(p_currency,'NGN')), greatest(1, least(coalesce(p_day,1), 28)), coalesce(trim(p_scope),''),
          coalesce(p_tier, 'growth'), coalesce(p_hours, case coalesce(p_tier,'growth') when 'essential' then 5 when 'gc' then 30 else 15 end), auth.uid())
  returning * into r;
  insert into public.audit_log (matter_id, actor_id, action) values (null, auth.uid(), 'Retainer set up: ' || r.title || ' · ' || r.tier || ', ' || r.hours || ' hours a month');
  return r;
end $$;
grant execute on function public.create_retainer(uuid, text, numeric, text, int, text, text, numeric) to authenticated;

-- Staff deal with messages from unknown senders: assign one to a client (it becomes a request) or dismiss it.
create or replace function public.resolve_unmatched(p_id uuid, p_client uuid) returns public.asks
language plpgsql security definer set search_path = public as $$
declare u public.inbound_unmatched; a public.asks;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  select * into u from public.inbound_unmatched where id = p_id and resolved_at is null for update;
  if u.id is null then raise exception 'Already dealt with'; end if;
  if p_client is not null then
    if char_length(trim(u.body)) < 10 then raise exception 'The message is too short to be a request'; end if;
    insert into public.asks (client_id, channel, body, source_ref, created_by) values (p_client, u.channel, u.body, u.source_ref, auth.uid()) returning * into a;
    insert into public.audit_log (matter_id, actor_id, action) values (null, auth.uid(), 'Ask the firm: ' || u.channel || ' message from ' || u.sender || ' assigned to a client');
  else
    insert into public.audit_log (matter_id, actor_id, action) values (null, auth.uid(), 'Ask the firm: ' || u.channel || ' message from ' || u.sender || ' dismissed');
  end if;
  update public.inbound_unmatched set resolved_at = now(), resolved_by = auth.uid() where id = u.id;
  return a;
end $$;
grant execute on function public.resolve_unmatched(uuid, uuid) to authenticated;
