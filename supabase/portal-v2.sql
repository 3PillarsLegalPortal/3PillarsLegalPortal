-- =====================================================================
-- Three Pillars Legal client portal, version 2
-- Client billing (invoices, retainers), general enquiries, progress updates
-- and the AI first line (AI policy tiers 1 to 3).
-- Run AFTER schema.sql, kyc.sql and reviews.sql, in the Supabase SQL editor.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Matter additions
-- ---------------------------------------------------------------------
alter table public.matters         add column if not exists intake_ai boolean not null default false;  -- client used the intake assistant
alter table public.matter_internal add column if not exists triage jsonb;                                -- AI first pass (staff only)
alter table public.matter_internal add column if not exists triage_status text not null default 'idle'  -- 'idle', 'running', 'error'
  check (triage_status in ('idle','running','error'));
alter table public.matter_internal add column if not exists draft_auto boolean not null default false;   -- first draft started on payment
alter table public.matters         add column if not exists signed_by_name text not null default '';     -- shown to the client in "How this was made"

-- sign_off now records the partner's name, so the client can see who approved the document
create or replace function public.sign_off(p_matter uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m public.matters; i public.matter_internal; v_name text;
begin
  if not public.is_partner() then raise exception 'Only a partner can sign off'; end if;
  select * into m from public.matters where id = p_matter for update;
  select * into i from public.matter_internal where matter_id = p_matter;
  if m.stage <> 'review' then raise exception 'Matter is not in review'; end if;
  if coalesce(i.conflict->>'status','') <> 'cleared' then raise exception 'Conflict check not cleared'; end if;
  if trim(i.draft) = '' then raise exception 'No draft to sign off'; end if;
  if not (coalesce((i.checklist->>'sources')::boolean,false) and coalesce((i.checklist->>'playbook')::boolean,false)
          and coalesce((i.checklist->>'facts')::boolean,false) and coalesce((i.checklist->>'data')::boolean,false)) then
    raise exception 'Review checklist incomplete';
  end if;
  select coalesce(nullif(full_name,''), email) into v_name from public.profiles where id = auth.uid();
  update public.matters set stage = 'signed', signed_by = auth.uid(), signed_by_name = coalesce(v_name,''), signed_at = now() where id = p_matter;
  perform public.log_action(p_matter, 'Partner sign-off');
end $$;

-- create_request gains p_intake_ai (the old signature is replaced)
drop function if exists public.create_request(text, text, text, text, text[], text, boolean, boolean, text, text, text);
create or replace function public.create_request(
  p_name text, p_org text, p_phone text, p_type text, p_parties text[], p_summary text,
  p_sensitive boolean, p_updates boolean, p_notice_version text,
  p_org_reg text default '', p_org_jurisdiction text default '', p_intake_ai boolean default false
) returns public.matters
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_year int := extract(year from now() at time zone 'Africa/Lagos');
  v_n int;
  v_row public.matters;
begin
  if v_uid is null then raise exception 'Sign in first'; end if;
  if coalesce(trim(p_name),'') = '' or coalesce(trim(p_summary),'') = '' then raise exception 'Name and summary are required'; end if;
  select email into v_email from public.profiles where id = v_uid;
  update public.profiles set full_name = trim(p_name), organisation = coalesce(trim(p_org),''), phone = coalesce(trim(p_phone),''),
         updates = p_updates, updates_at = now() where id = v_uid;
  insert into public.ref_counters (year, n) values (v_year, 1)
    on conflict (year) do update set n = public.ref_counters.n + 1 returning n into v_n;
  insert into public.matters (ref, client_id, client_name, organisation, org_reg_no, org_jurisdiction, email, phone, type, parties, summary, consents, intake_ai)
  values ('TPL-' || v_year || '-' || lpad(v_n::text, 3, '0'), v_uid, trim(p_name), coalesce(trim(p_org),''),
          case when coalesce(trim(p_org),'') = '' then '' else left(coalesce(trim(p_org_reg),''), 60) end,
          case when coalesce(trim(p_org),'') = '' then '' else left(coalesce(trim(p_org_jurisdiction),''), 80) end, v_email,
          coalesce(trim(p_phone),''), p_type, coalesce(p_parties,'{}'), trim(p_summary),
          jsonb_build_object('noticeVersion', p_notice_version, 'privacy', now(), 'ai', now(), 'parties', now(),
                             'sensitive', case when p_sensitive then jsonb_build_object('at', now()) else null end),
          coalesce(p_intake_ai, false))
  returning * into v_row;
  insert into public.matter_internal (matter_id) values (v_row.id);
  perform public.log_action(v_row.id, 'Request received through the client portal' || case when p_intake_ai then ' (organised with the intake assistant and confirmed by the client)' else '' end);
  return v_row;
end $$;

-- ---------------------------------------------------------------------
-- Progress updates the client reads on their matter
-- ---------------------------------------------------------------------
create table if not exists public.matter_updates (
  id         uuid primary key default gen_random_uuid(),
  matter_id  uuid not null references public.matters(id) on delete cascade,
  author_id  uuid not null references public.profiles(id),
  author_name text not null default '',        -- shown to the client
  body       text not null check (char_length(body) between 1 and 1500),
  next_step  text not null default '' check (char_length(next_step) <= 160),
  eta        date,
  ai         boolean not null default false,   -- drafted with AI from the lawyer's notes
  edited     boolean not null default false,   -- the lawyer changed the AI draft before publishing
  created_at timestamptz not null default now()
);
create index if not exists matter_updates_idx on public.matter_updates(matter_id, created_at);

-- ---------------------------------------------------------------------
-- General enquiries: one conversation per client, not tied to a matter
-- ---------------------------------------------------------------------
create table if not exists public.general_threads (
  client_id      uuid primary key references public.profiles(id) on delete cascade,
  read_client_at timestamptz,
  read_firm_at   timestamptz,
  last_at        timestamptz not null default now()
);
create table if not exists public.general_messages (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.profiles(id) on delete cascade,
  sender_id   uuid not null references public.profiles(id),
  sender_side text not null check (sender_side in ('client','firm')),
  body        text not null check (char_length(body) between 1 and 5000),
  via_ai      boolean not null default false,  -- passed on by the client assistant
  created_at  timestamptz not null default now()
);
create index if not exists general_messages_idx on public.general_messages(client_id, created_at);

create or replace function public.touch_general_thread() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.general_threads (client_id, last_at, read_client_at, read_firm_at)
  values (new.client_id, new.created_at,
          case when new.sender_side = 'client' then new.created_at end,
          case when new.sender_side = 'firm' then new.created_at end)
  on conflict (client_id) do update set
    last_at = excluded.last_at,
    read_client_at = case when new.sender_side = 'client' then new.created_at else public.general_threads.read_client_at end,
    read_firm_at   = case when new.sender_side = 'firm'   then new.created_at else public.general_threads.read_firm_at end;
  return new;
end $$;
drop trigger if exists general_messages_touch on public.general_messages;
create trigger general_messages_touch after insert on public.general_messages
  for each row execute function public.touch_general_thread();

create or replace function public.mark_general_read(p_client uuid, p_side text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_side = 'client' and p_client = auth.uid() then
    update public.general_threads set read_client_at = now() where client_id = p_client;
  elsif p_side = 'firm' and public.is_staff() then
    update public.general_threads set read_firm_at = now() where client_id = p_client;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Retainers and invoices (fees outside a matter's fixed fee)
-- ---------------------------------------------------------------------
create table if not exists public.retainers (
  id         uuid primary key default gen_random_uuid(),
  client_id  uuid not null references public.profiles(id),
  title      text not null check (char_length(title) between 1 and 120),
  amount     numeric not null check (amount > 0),
  currency   text not null default 'NGN' check (currency ~ '^[A-Z]{3}$'),
  bill_day   int not null default 1 check (bill_day between 1 and 28),
  scope      text not null default '' check (char_length(scope) <= 300),
  status     text not null default 'active' check (status in ('active','ended')),
  started_at timestamptz not null default now(),
  ended_at   timestamptz,
  created_by uuid references public.profiles(id)
);
create unique index if not exists retainers_one_active on public.retainers(client_id) where status = 'active';

create table if not exists public.invoice_counters (year int primary key, n int not null default 0);

create table if not exists public.invoices (
  id          uuid primary key default gen_random_uuid(),
  no          text unique not null,                       -- 3PL-INV-YYYY-NNN
  client_id   uuid not null references public.profiles(id),
  matter_id   uuid references public.matters(id) on delete set null,
  kind        text not null check (kind in ('extra','disbursement','retainer')),
  description text not null check (char_length(description) between 1 and 160),
  amount      numeric not null check (amount > 0),
  currency    text not null default 'NGN' check (currency ~ '^[A-Z]{3}$'),
  issued_at   timestamptz not null default now(),
  due_at      timestamptz not null,
  status      text not null default 'due' check (status in ('due','paid','void')),
  paid_at     timestamptz,
  method      text,
  reference   text,
  allocation  text check (allocation in ('client','office')),   -- client money until earned
  earned_at   timestamptz,
  voided_at   timestamptz,
  period      text check (period ~ '^\d{4}-\d{2}$'),             -- retainer month, e.g. 2026-12
  retainer_id uuid references public.retainers(id),
  created_by  uuid references public.profiles(id)
);
create index if not exists invoices_client_idx on public.invoices(client_id, issued_at);
-- One retainer invoice per month, so the scheduled run and the manual button can't both raise it.
create unique index if not exists invoices_one_per_period on public.invoices(retainer_id, period) where status <> 'void' and retainer_id is not null;

-- Payments can now be for a matter's fixed fee OR an invoice
alter table public.payments alter column matter_id drop not null;
alter table public.payments add column if not exists invoice_id uuid references public.invoices(id) on delete cascade;
alter table public.payments drop constraint if exists payments_one_target;
alter table public.payments add constraint payments_one_target check ((matter_id is null) <> (invoice_id is null));

create or replace function public.next_invoice_no() returns text
language plpgsql security definer set search_path = public as $$
declare v_year int := extract(year from now() at time zone 'Africa/Lagos'); v_n int;
begin
  insert into public.invoice_counters (year, n) values (v_year, 1)
    on conflict (year) do update set n = public.invoice_counters.n + 1 returning n into v_n;
  return '3PL-INV-' || v_year || '-' || lpad(v_n::text, 3, '0');
end $$;

create or replace function public.create_invoice(
  p_client uuid, p_matter uuid, p_kind text, p_description text, p_amount numeric, p_currency text,
  p_days int default 14, p_period text default null, p_retainer uuid default null
) returns public.invoices
language plpgsql security definer set search_path = public as $$
declare v public.invoices;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  if p_matter is not null and not exists (select 1 from public.matters where id = p_matter and client_id = p_client) then
    raise exception 'That matter belongs to another client';
  end if;
  if p_retainer is not null and not exists (select 1 from public.retainers where id = p_retainer and client_id = p_client) then
    raise exception 'That retainer belongs to another client';
  end if;
  insert into public.invoices (no, client_id, matter_id, kind, description, amount, currency, due_at, period, retainer_id, created_by)
  values (public.next_invoice_no(), p_client, p_matter, p_kind, trim(p_description), p_amount, upper(coalesce(p_currency,'NGN')),
          now() + make_interval(days => greatest(1, least(coalesce(p_days, 14), 90))), p_period, p_retainer, auth.uid())
  returning * into v;
  insert into public.audit_log (matter_id, actor_id, action)
  values (p_matter, auth.uid(), 'Invoice ' || v.no || ' raised: ' || v.description || ' · ' || v.currency || ' ' || to_char(v.amount, 'FM999,999,999,990.00'));
  return v;
end $$;

create or replace function public.record_invoice_payment(p_invoice uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v public.invoices;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  update public.invoices set status = 'paid', paid_at = now(), method = 'Bank transfer (recorded by firm)', allocation = 'client'
   where id = p_invoice and status = 'due' returning * into v;
  if not found then raise exception 'This invoice is not awaiting payment'; end if;
  insert into public.audit_log (matter_id, actor_id, action) values (v.matter_id, auth.uid(), 'Payment for ' || v.no || ' recorded by the firm and allocated to client money');
end $$;

-- Moving client money to the firm is a partner's decision (Rule 23(2) RPC 2023: client money is kept separate).
create or replace function public.earn_invoice(p_invoice uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v public.invoices;
begin
  if not public.is_partner() then raise exception 'Only a partner can move client money'; end if;
  update public.invoices set allocation = 'office', earned_at = now()
   where id = p_invoice and status = 'paid' and allocation = 'client' returning * into v;
  if not found then raise exception 'This invoice is not held as client money'; end if;
  insert into public.audit_log (matter_id, actor_id, action) values (v.matter_id, auth.uid(), v.no || ' moved from client money to the firm: work done');
end $$;

create or replace function public.void_invoice(p_invoice uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v public.invoices;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  update public.invoices set status = 'void', voided_at = now() where id = p_invoice and status = 'due' returning * into v;
  if not found then raise exception 'Only an unpaid invoice can be cancelled'; end if;
  insert into public.audit_log (matter_id, actor_id, action) values (v.matter_id, auth.uid(), 'Invoice ' || v.no || ' cancelled');
end $$;

create or replace function public.create_retainer(p_client uuid, p_title text, p_amount numeric, p_currency text, p_day int, p_scope text) returns public.retainers
language plpgsql security definer set search_path = public as $$
declare r public.retainers;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  insert into public.retainers (client_id, title, amount, currency, bill_day, scope, created_by)
  values (p_client, trim(p_title), p_amount, upper(coalesce(p_currency,'NGN')), greatest(1, least(coalesce(p_day,1), 28)), coalesce(trim(p_scope),''), auth.uid())
  returning * into r;
  insert into public.audit_log (matter_id, actor_id, action) values (null, auth.uid(), 'Retainer set up: ' || r.title);
  return r;
end $$;

create or replace function public.end_retainer(p_retainer uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  update public.retainers set status = 'ended', ended_at = now() where id = p_retainer and status = 'active';
  insert into public.audit_log (matter_id, actor_id, action) values (null, auth.uid(), 'Retainer ended');
end $$;

-- ---------------------------------------------------------------------
-- AI log (AI policy: "Review, sign-off and records" and "Measuring AI performance")
-- Rows are written only by the server functions. Lawyers mark each one.
-- ---------------------------------------------------------------------
create table if not exists public.ai_log (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in ('answer','triage')),
  client_id    uuid references public.profiles(id) on delete cascade,
  matter_id    uuid references public.matters(id) on delete cascade,
  question     text not null default '',
  answer       text not null default '',
  tier         int  not null check (tier in (1,2,3)),
  reason       text not null default '',
  sources      jsonb not null default '[]',
  handed_over  boolean not null default false,
  decided_by   text not null default 'ai' check (decided_by in ('ai','rule','pause')),
  ms           int,
  escalated_at timestamptz,
  review       jsonb,                      -- {verdict, by, at}
  created_at   timestamptz not null default now()
);
create index if not exists ai_log_idx on public.ai_log(created_at desc);
create index if not exists ai_log_client_idx on public.ai_log(client_id, created_at);

-- Usage counter for rate limits. Holds no content.
create table if not exists public.ai_usage (
  id         bigserial primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  kind       text not null,
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_idx on public.ai_usage(user_id, kind, created_at);

create or replace function public.review_ai(p_id uuid, p_verdict text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  if p_verdict is not null and p_verdict not in ('right','wrong','missed','handover-right','handover-unneeded') then raise exception 'Unknown verdict'; end if;
  update public.ai_log set review = case when p_verdict is null then null
    else jsonb_build_object('verdict', p_verdict, 'by', auth.uid(), 'at', now()) end
   where id = p_id;
end $$;

-- "Talk to a lawyer" on an AI answer: the client's question goes to General enquiries.
create or replace function public.escalate_ai(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare e public.ai_log;
begin
  select * into e from public.ai_log where id = p_id and kind = 'answer' and client_id = auth.uid() for update;
  if not found then raise exception 'Answer not found'; end if;
  if e.escalated_at is not null or e.handed_over then return; end if;
  insert into public.general_messages (client_id, sender_id, sender_side, body, via_ai)
  values (e.client_id, auth.uid(), 'client', left('Passed on by the assistant (I''d like a lawyer to answer this): ' || e.question, 5000), true);
  update public.ai_log set escalated_at = now() where id = p_id;
end $$;

-- The client assistant (tier 1) starts OFF. The AI policy says to switch it on only after the insurer has
-- confirmed cover for AI-assisted work in writing and a data privacy impact assessment is done.
insert into public.settings (key, value) values
  ('ai', '{"tier1": false, "offReason": "Not switched on yet. The AI policy asks for written insurer confirmation and a data privacy impact assessment first."}')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------
alter table public.matter_updates   enable row level security;
alter table public.general_threads  enable row level security;
alter table public.general_messages enable row level security;
alter table public.retainers        enable row level security;
alter table public.invoice_counters enable row level security;
alter table public.invoices         enable row level security;
alter table public.ai_log           enable row level security;
alter table public.ai_usage         enable row level security;

create policy updates_read   on public.matter_updates for select using (public.is_staff() or public.owns_matter(matter_id));
create policy updates_insert on public.matter_updates for insert with check (public.is_staff() and author_id = auth.uid());

create policy gthreads_read on public.general_threads for select using (public.is_staff() or client_id = auth.uid());
create policy gmsg_read     on public.general_messages for select using (public.is_staff() or client_id = auth.uid());
create policy gmsg_send     on public.general_messages for insert with check (
  sender_id = auth.uid() and via_ai = false and (
    (sender_side = 'firm'   and public.is_staff()) or
    (sender_side = 'client' and client_id = auth.uid())
  ));

-- Invoices and retainers: read your own; every change goes through the functions above.
create policy retainers_read on public.retainers for select using (public.is_staff() or client_id = auth.uid());
create policy invoices_read  on public.invoices  for select using (public.is_staff() or client_id = auth.uid());

-- AI log: staff see everything; a client sees only their own assistant answers, never first passes.
create policy ai_log_read on public.ai_log for select using (public.is_staff() or (kind = 'answer' and client_id = auth.uid()));
-- ai_usage and invoice_counters: no policies, so only the server (service role) can read or write them.

grant execute on function public.create_request, public.mark_general_read, public.create_invoice, public.record_invoice_payment,
  public.earn_invoice, public.void_invoice, public.create_retainer, public.end_retainer, public.review_ai, public.escalate_ai to authenticated;
revoke execute on function public.create_request, public.mark_general_read, public.create_invoice, public.record_invoice_payment,
  public.earn_invoice, public.void_invoice, public.create_retainer, public.end_retainer, public.review_ai, public.escalate_ai,
  public.next_invoice_no, public.touch_general_thread from anon;
revoke execute on function public.next_invoice_no from authenticated;

-- ---------------------------------------------------------------------
-- Live updates
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table
  public.matter_updates, public.general_threads, public.general_messages,
  public.retainers, public.invoices, public.ai_log;
