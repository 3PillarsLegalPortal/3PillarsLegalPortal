-- =====================================================================
-- Three Pillars Legal — client portal database (Supabase / Postgres)
-- Run once in the Supabase SQL editor on a NEW project.
-- Every table has row-level security. Clients only ever see their own
-- matters; drafts, conflict notes and the review checklist are staff-only.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- People
-- ---------------------------------------------------------------------
create table public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  email        text not null,
  full_name    text not null default '',
  organisation text not null default '',
  phone        text not null default '',
  role         text not null default 'client' check (role in ('client','lawyer','partner')),
  updates      boolean not null default false,       -- marketing consent (optional)
  updates_at   timestamptz,
  created_at   timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email) values (new.id, lower(new.email))
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users for each row execute function public.handle_new_user();

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('lawyer','partner'));
$$;

create or replace function public.is_partner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'partner');
$$;

-- Clients can edit their own name and preferences but never their role.
create or replace function public.protect_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and new.role is distinct from old.role and not public.is_partner() then
    raise exception 'Only a partner can change roles';
  end if;
  return new;
end $$;
create trigger profiles_protect_role before update on public.profiles
  for each row execute function public.protect_role();

-- ---------------------------------------------------------------------
-- Matters (client-visible part)
-- ---------------------------------------------------------------------
create table public.ref_counters (year int primary key, n int not null default 0);

create table public.matters (
  id             uuid primary key default gen_random_uuid(),
  ref            text unique not null,
  client_id      uuid not null references public.profiles(id),
  client_name    text not null,
  organisation   text not null default '',
  org_reg_no     text not null default '' check (char_length(org_reg_no) <= 60),   -- company registration number, if any
  org_jurisdiction text not null default '' check (char_length(org_jurisdiction) <= 80), -- country of registration
  email          text not null,
  phone          text not null default '',
  type           text not null,
  parties        text[] not null default '{}',
  summary        text not null check (char_length(summary) between 1 and 8000),
  stage          text not null default 'intake'
                 check (stage in ('intake','quote','quoted','drafting','review','signed','delivered','declined')),
  quote          jsonb,      -- {amount, currency, scope, sentAt, firmSignedName, firmSignedBy}
  engagement     jsonb,      -- {clientAddress, signedName, capacity, signedAt, letterText, hash, letterVersion}
  payment        jsonb,      -- {status, amount, currency, method, reference, paidAt, allocation, earnedAt}
  consents       jsonb,      -- {noticeVersion, privacy, ai, parties, sensitive:{at, withdrawnAt}}
  signed_by      uuid references public.profiles(id),
  signed_at      timestamptz,
  delivered_at   timestamptz,
  read_client_at timestamptz,
  read_firm_at   timestamptz,
  created_at     timestamptz not null default now()
);
create index matters_client_idx on public.matters(client_id);

-- Staff-only working file
create table public.matter_internal (
  matter_id    uuid primary key references public.matters(id) on delete cascade,
  conflict     jsonb not null default '{"status":"pending"}',
  checklist    jsonb not null default '{}',
  draft        text  not null default '',
  draft_source text  not null default '',          -- '', 'ai', 'edited', 'lawyer'
  draft_status text  not null default 'idle',      -- 'idle', 'running', 'error'
  draft_error  text  not null default '',
  updated_at   timestamptz not null default now()
);

-- Released documents (copied from the draft on delivery)
create table public.deliverables (
  id          uuid primary key default gen_random_uuid(),
  matter_id   uuid not null references public.matters(id) on delete cascade,
  title       text not null,
  body        text not null,
  released_by uuid references public.profiles(id),
  released_at timestamptz not null default now()
);

create table public.messages (
  id          uuid primary key default gen_random_uuid(),
  matter_id   uuid not null references public.matters(id) on delete cascade,
  sender_id   uuid not null references public.profiles(id),
  sender_side text not null check (sender_side in ('client','firm')),
  body        text not null check (char_length(body) between 1 and 5000),
  created_at  timestamptz not null default now()
);
create index messages_matter_idx on public.messages(matter_id, created_at);

create table public.matter_files (
  id          uuid primary key default gen_random_uuid(),
  matter_id   uuid not null references public.matters(id) on delete cascade,
  uploaded_by uuid not null references public.profiles(id),
  side        text not null check (side in ('client','firm')),
  name        text not null,
  path        text not null unique,          -- storage path: <matter_id>/<uuid>-<name>
  mime        text not null,
  size_bytes  bigint not null,
  created_at  timestamptz not null default now()
);

create table public.audit_log (
  id         bigserial primary key,
  matter_id  uuid references public.matters(id) on delete cascade,
  actor_id   uuid,
  action     text not null,
  created_at timestamptz not null default now()
);
create index audit_matter_idx on public.audit_log(matter_id, created_at);

-- ---------------------------------------------------------------------
-- Calls, data requests, settings, payments
-- ---------------------------------------------------------------------
create table public.bookings (
  id           uuid primary key default gen_random_uuid(),
  starts_at    timestamptz not null,
  length_min   int not null,
  mode         text not null check (mode in ('Video call','Phone call')),
  phone        text not null default '',
  topic        text not null default '',
  client_id    uuid not null references public.profiles(id),
  client_name  text not null,
  client_email text not null,
  status       text not null default 'booked' check (status in ('booked','held','cancelled')),
  zoom_meeting_id text,                           -- set by the zoom-meeting function (service role only)
  zoom_join_url   text,                           -- readable by the client who booked and by staff
  zoom_status     text not null default 'none' check (zoom_status in ('none','creating','ready','failed','deleted')),
  created_at   timestamptz not null default now()
);
create unique index bookings_slot_unique on public.bookings(starts_at) where status = 'booked';

create table public.data_requests (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references public.profiles(id),
  type         text not null check (type in ('access','correct','delete','restrict','portability','withdraw')),
  details      text not null default '',
  status       text not null default 'open' check (status in ('open','completed')),
  created_at   timestamptz not null default now(),
  completed_at timestamptz,
  completed_by uuid references public.profiles(id)
);

create table public.settings (
  key        text primary key,          -- 'firm', 'availability'
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
insert into public.settings (key, value) values
  ('firm', '{"address":"","email":"","refundTerms":""}'),
  -- Starting hours so booking works from day one (Mon-Fri, 10:00-13:00 Lagos, 30-minute calls).
  -- Change them in the portal under Settings.
  ('availability', '{"days":[1,2,3,4,5],"start":"10:00","end":"13:00","length":30}')
on conflict do nothing;

create table public.payments (
  tx_ref             text primary key,
  matter_id          uuid not null references public.matters(id) on delete cascade,
  amount             numeric not null,
  currency           text not null,
  status             text not null default 'initiated',   -- initiated, successful, failed
  flw_transaction_id text,
  method             text,
  created_at         timestamptz not null default now(),
  verified_at        timestamptz
);

-- ---------------------------------------------------------------------
-- Guard: only a partner can move a matter to "signed"
-- ---------------------------------------------------------------------
create or replace function public.guard_stage() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and new.stage = 'signed' and old.stage <> 'signed' and not public.is_partner() then
    raise exception 'Only a partner can sign off a matter';
  end if;
  return new;
end $$;
create trigger matters_guard_stage before update on public.matters
  for each row execute function public.guard_stage();

-- ---------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------
alter table public.profiles        enable row level security;
alter table public.ref_counters    enable row level security;
alter table public.matters         enable row level security;
alter table public.matter_internal enable row level security;
alter table public.deliverables    enable row level security;
alter table public.messages        enable row level security;
alter table public.matter_files    enable row level security;
alter table public.audit_log       enable row level security;
alter table public.bookings        enable row level security;
alter table public.data_requests   enable row level security;
alter table public.settings        enable row level security;
alter table public.payments        enable row level security;

create or replace function public.owns_matter(p_matter uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.matters where id = p_matter and client_id = auth.uid());
$$;

-- profiles
create policy profiles_read   on public.profiles for select using (id = auth.uid() or public.is_staff());
create policy profiles_update on public.profiles for update using (id = auth.uid() or public.is_staff())
                                                         with check (id = auth.uid() or public.is_staff());
-- matters: clients read their own; all client changes go through functions below
create policy matters_read        on public.matters for select using (client_id = auth.uid() or public.is_staff());
create policy matters_staff_write on public.matters for update using (public.is_staff()) with check (public.is_staff());
create policy matters_staff_del   on public.matters for delete using (public.is_partner());
-- staff-only
create policy internal_staff on public.matter_internal for all using (public.is_staff()) with check (public.is_staff());
create policy payments_staff on public.payments        for select using (public.is_staff());
create policy audit_read     on public.audit_log       for select using (public.is_staff());
create policy audit_insert   on public.audit_log       for insert with check (public.is_staff() and actor_id = auth.uid());
-- deliverables
create policy deliverables_read  on public.deliverables for select using (public.is_staff() or public.owns_matter(matter_id));
create policy deliverables_write on public.deliverables for all using (public.is_staff()) with check (public.is_staff());
-- messages
create policy messages_read on public.messages for select using (public.is_staff() or public.owns_matter(matter_id));
create policy messages_send on public.messages for insert with check (
  sender_id = auth.uid() and (
    (sender_side = 'firm'   and public.is_staff()) or
    (sender_side = 'client' and public.owns_matter(matter_id))
  ));
-- files
create policy files_read   on public.matter_files for select using (public.is_staff() or public.owns_matter(matter_id));
create policy files_insert on public.matter_files for insert with check (
  uploaded_by = auth.uid() and (
    (side = 'firm'   and public.is_staff()) or
    (side = 'client' and public.owns_matter(matter_id))
  ));
create policy files_delete on public.matter_files for delete using (public.is_staff());
-- bookings
create policy bookings_read  on public.bookings for select using (public.is_staff() or client_id = auth.uid());
create policy bookings_staff on public.bookings for update using (public.is_staff()) with check (public.is_staff());
-- data requests
create policy dsr_read   on public.data_requests for select using (public.is_staff() or client_id = auth.uid());
create policy dsr_insert on public.data_requests for insert with check (client_id = auth.uid());
create policy dsr_update on public.data_requests for update using (public.is_staff()) with check (public.is_staff());
-- settings: any signed-in user reads (letters and booking need them); staff write
create policy settings_read  on public.settings for select using (auth.uid() is not null);
create policy settings_write on public.settings for all using (public.is_partner()) with check (public.is_partner());

-- ---------------------------------------------------------------------
-- Client actions (run with elevated rights, but check ownership first)
-- ---------------------------------------------------------------------
create or replace function public.log_action(p_matter uuid, p_action text) returns void
language sql security definer set search_path = public as $$
  insert into public.audit_log (matter_id, actor_id, action) values (p_matter, auth.uid(), p_action);
$$;

create or replace function public.create_request(
  p_name text, p_org text, p_phone text, p_type text, p_parties text[], p_summary text,
  p_sensitive boolean, p_updates boolean, p_notice_version text,
  p_org_reg text default '', p_org_jurisdiction text default ''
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
  insert into public.matters (ref, client_id, client_name, organisation, org_reg_no, org_jurisdiction, email, phone, type, parties, summary, consents)
  values ('TPL-' || v_year || '-' || lpad(v_n::text, 3, '0'), v_uid, trim(p_name), coalesce(trim(p_org),''),
          case when coalesce(trim(p_org),'') = '' then '' else left(coalesce(trim(p_org_reg),''), 60) end,
          case when coalesce(trim(p_org),'') = '' then '' else left(coalesce(trim(p_org_jurisdiction),''), 80) end, v_email,
          coalesce(trim(p_phone),''), p_type, coalesce(p_parties,'{}'), trim(p_summary),
          jsonb_build_object('noticeVersion', p_notice_version, 'privacy', now(), 'ai', now(), 'parties', now(),
                             'sensitive', case when p_sensitive then jsonb_build_object('at', now()) else null end))
  returning * into v_row;
  insert into public.matter_internal (matter_id) values (v_row.id);
  perform public.log_action(v_row.id, 'Request received through the client portal');
  return v_row;
end $$;

create or replace function public.sign_engagement(
  p_matter uuid, p_address text, p_name text, p_capacity text, p_letter_text text, p_hash text, p_letter_version text
) returns void
language plpgsql security definer set search_path = public as $$
declare m public.matters;
begin
  select * into m from public.matters where id = p_matter and client_id = auth.uid() for update;
  if not found then raise exception 'Matter not found'; end if;
  if m.stage <> 'quoted' then raise exception 'This matter is not awaiting signature'; end if;
  if m.engagement ? 'signedAt' then raise exception 'Already signed'; end if;
  if char_length(trim(p_name)) < 3 or char_length(trim(p_address)) < 5 then raise exception 'Name and address are required'; end if;
  update public.matters set engagement = jsonb_build_object(
      'clientAddress', trim(p_address), 'signedName', trim(p_name), 'capacity', nullif(trim(coalesce(p_capacity,'')),''),
      'signedAt', now(), 'by', auth.uid(), 'letterText', p_letter_text, 'hash', p_hash, 'letterVersion', p_letter_version)
  where id = p_matter;
  perform public.log_action(p_matter, 'Engagement letter signed electronically by ' || trim(p_name));
end $$;

create or replace function public.mark_read(p_matter uuid, p_side text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_side = 'client' and public.owns_matter(p_matter) then
    update public.matters set read_client_at = now() where id = p_matter;
  elsif p_side = 'firm' and public.is_staff() then
    update public.matters set read_firm_at = now() where id = p_matter;
  end if;
end $$;

create or replace function public.withdraw_sensitive(p_matter uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.owns_matter(p_matter) then raise exception 'Matter not found'; end if;
  update public.matters
     set consents = jsonb_set(consents, '{sensitive,withdrawnAt}', to_jsonb(now()))
   where id = p_matter and consents->'sensitive' is not null and consents->'sensitive' <> 'null'::jsonb;
  perform public.log_action(p_matter, 'Client withdrew consent to use sensitive information');
end $$;

-- Free call slots for the next p_days days, in Lagos time, from settings.availability
create or replace function public.free_slots(p_days int default 14) returns setof timestamptz
language plpgsql stable security definer set search_path = public as $$
declare a jsonb; d date; t time; len int; v_start time; v_end time;
begin
  select value into a from public.settings where key = 'availability';
  if a is null or jsonb_array_length(coalesce(a->'days','[]')) = 0 then return; end if;
  len := coalesce((a->>'length')::int, 30);
  v_start := (a->>'start')::time; v_end := (a->>'end')::time;
  for d in select generate_series((now() at time zone 'Africa/Lagos')::date, (now() at time zone 'Africa/Lagos')::date + p_days, interval '1 day')::date loop
    if (a->'days') @> to_jsonb(extract(dow from d)::int) then
      t := v_start;
      while t + make_interval(mins => len) <= v_end loop
        if (d + t) at time zone 'Africa/Lagos' > now() + interval '2 hours'
           and not exists (select 1 from public.bookings b where b.status = 'booked' and b.starts_at = (d + t) at time zone 'Africa/Lagos') then
          return next (d + t) at time zone 'Africa/Lagos';
        end if;
        t := t + make_interval(mins => len);
      end loop;
    end if;
  end loop;
end $$;

create or replace function public.book_call(p_starts timestamptz, p_mode text, p_phone text, p_topic text) returns public.bookings
language plpgsql security definer set search_path = public as $$
declare p public.profiles; b public.bookings; len int;
begin
  select * into p from public.profiles where id = auth.uid();
  if not found then raise exception 'Sign in first'; end if;
  if not exists (select 1 from public.free_slots(21) s where s = p_starts) then raise exception 'That time is no longer available'; end if;
  select coalesce((value->>'length')::int, 30) into len from public.settings where key = 'availability';
  insert into public.bookings (starts_at, length_min, mode, phone, topic, client_id, client_name, client_email)
  values (p_starts, len, p_mode, coalesce(p_phone,''), coalesce(p_topic,''), p.id, coalesce(nullif(p.full_name,''), p.email), p.email)
  returning * into b;
  return b;
end $$;

create or replace function public.cancel_booking(p_booking uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.bookings set status = 'cancelled'
   where id = p_booking and status = 'booked' and (client_id = auth.uid() or public.is_staff());
end $$;

-- ---------------------------------------------------------------------
-- Partner and staff actions with business rules
-- ---------------------------------------------------------------------
create or replace function public.sign_off(p_matter uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m public.matters; i public.matter_internal;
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
  update public.matters set stage = 'signed', signed_by = auth.uid(), signed_at = now() where id = p_matter;
  perform public.log_action(p_matter, 'Partner sign-off');
end $$;

create or replace function public.deliver(p_matter uuid, p_title text) returns void
language plpgsql security definer set search_path = public as $$
declare m public.matters; i public.matter_internal;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  select * into m from public.matters where id = p_matter for update;
  select * into i from public.matter_internal where matter_id = p_matter;
  if m.stage <> 'signed' then raise exception 'Matter has not been signed off'; end if;
  insert into public.deliverables (matter_id, title, body, released_by) values (p_matter, p_title, i.draft, auth.uid());
  update public.matters set stage = 'delivered', delivered_at = now(),
         payment = case when payment->>'allocation' = 'client'
                        then payment || jsonb_build_object('allocation','office','earnedAt', now()) else payment end
   where id = p_matter;
  perform public.log_action(p_matter, case when m.payment->>'allocation' = 'client'
    then 'Delivered to client; fee moved from client money to the firm' else 'Delivered to client' end);
end $$;

grant execute on function public.create_request, public.sign_engagement, public.mark_read, public.withdraw_sensitive,
  public.free_slots, public.book_call, public.cancel_booking, public.sign_off, public.deliver, public.log_action to authenticated;
revoke execute on function public.create_request, public.sign_engagement, public.mark_read, public.withdraw_sensitive,
  public.free_slots, public.book_call, public.cancel_booking, public.sign_off, public.deliver, public.log_action from anon;

-- ---------------------------------------------------------------------
-- File storage: private bucket, folder per matter
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('matter-files', 'matter-files', false, 20971520,
        array['application/pdf','image/png','image/jpeg','image/webp','text/plain',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do nothing;

create policy "matter files read" on storage.objects for select using (
  bucket_id = 'matter-files' and (public.is_staff() or public.owns_matter(((storage.foldername(name))[1])::uuid)));
create policy "matter files upload" on storage.objects for insert with check (
  bucket_id = 'matter-files' and (public.is_staff() or public.owns_matter(((storage.foldername(name))[1])::uuid)));
create policy "matter files delete" on storage.objects for delete using (
  bucket_id = 'matter-files' and public.is_staff());

-- ---------------------------------------------------------------------
-- Live updates (row-level security still applies)
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table
  public.matters, public.matter_internal, public.messages, public.matter_files,
  public.deliverables, public.bookings, public.data_requests, public.settings;
