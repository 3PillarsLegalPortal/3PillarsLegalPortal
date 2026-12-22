-- =====================================================================
-- Three Pillars Legal client portal, version 2.1
-- Client reminders, document requests, the AI check on uploaded documents,
-- and fixed-price quick services (prices plus 7.5% VAT).
-- Run AFTER schema.sql, kyc.sql, reviews.sql and portal-v2.sql, in the Supabase SQL editor.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Matter additions
-- ---------------------------------------------------------------------
alter table public.matters add column if not exists chase_paused boolean not null default false;   -- automatic reminders paused for this matter
alter table public.matters add column if not exists quick jsonb;   -- quick service: {key,label,net,vat,total,currency,rate,answers,turnaround,at,declinedAt}

-- ---------------------------------------------------------------------
-- Document requests: the firm asks; the client uploads against the request
-- ---------------------------------------------------------------------
create table if not exists public.doc_requests (
  id               uuid primary key default gen_random_uuid(),
  matter_id        uuid not null references public.matters(id) on delete cascade,
  title            text not null check (char_length(title) between 1 and 120),
  note             text not null default '' check (char_length(note) <= 200),
  due_on           date,
  status           text not null default 'open' check (status in ('open','received','cancelled')),
  asked_at         timestamptz not null default now(),
  asked_by         uuid references public.profiles(id),
  asked_by_name    text not null default '',
  received_at      timestamptz,
  received_by_name text not null default '',   -- set when a lawyer marks it received by hand
  file_id          uuid,                        -- the upload that answered it
  created_at       timestamptz not null default now()
);
create index if not exists doc_requests_matter_idx on public.doc_requests(matter_id, created_at);

alter table public.matter_files add column if not exists request_id uuid references public.doc_requests(id) on delete set null;
-- Facts the client may see about their own upload (written by the server only): {status, at, pages, readable, matches}
alter table public.matter_files add column if not exists receipt jsonb;

-- A client upload against a request marks it received. The request must belong to the same matter.
-- (Before insert: drop a request from another matter, and any receipt the browser tried to set.)
create or replace function public.file_answers_request() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.request_id is not null and not exists (select 1 from public.doc_requests r where r.id = new.request_id and r.matter_id = new.matter_id) then
    new.request_id := null;
  end if;
  new.receipt := null;   -- only the server writes the receipt
  return new;
end $$;
drop trigger if exists matter_files_request_check on public.matter_files;
create trigger matter_files_request_check before insert on public.matter_files
  for each row execute function public.file_answers_request();

create or replace function public.file_received_for_request() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_title text;
begin
  if new.request_id is not null then
    update public.doc_requests set status = 'received', received_at = now(), file_id = new.id
     where id = new.request_id and matter_id = new.matter_id and status = 'open'
     returning title into v_title;
    if v_title is not null then
      insert into public.audit_log (matter_id, actor_id, action)
      values (new.matter_id, new.uploaded_by, (case when new.side = 'client' then 'Client' else 'Firm' end) || ' uploaded ' || left(new.name, 80) || ' (requested: ' || v_title || ')');
    end if;
  elsif new.side = 'client' then
    insert into public.audit_log (matter_id, actor_id, action) values (new.matter_id, new.uploaded_by, 'Client uploaded ' || left(new.name, 80));
  end if;
  return new;
end $$;
drop trigger if exists matter_files_request_received on public.matter_files;
create trigger matter_files_request_received after insert on public.matter_files
  for each row execute function public.file_received_for_request();

-- Staff: ask the client for a document. The client is told at once in the matter's messages.
create or replace function public.ask_document(p_matter uuid, p_title text, p_note text, p_due date) returns public.doc_requests
language plpgsql security definer set search_path = public as $$
declare r public.doc_requests; v_name text;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  if coalesce(trim(p_title),'') = '' then raise exception 'Say which document you need'; end if;
  if not exists (select 1 from public.matters where id = p_matter and stage <> 'declined') then raise exception 'Matter not found'; end if;
  select coalesce(nullif(full_name,''), email) into v_name from public.profiles where id = auth.uid();
  insert into public.doc_requests (matter_id, title, note, due_on, asked_by, asked_by_name)
  values (p_matter, left(trim(p_title),120), left(coalesce(trim(p_note),''),200), p_due, auth.uid(), coalesce(v_name,''))
  returning * into r;
  insert into public.messages (matter_id, sender_id, sender_side, body)
  values (p_matter, auth.uid(), 'firm', left('Please upload: ' || r.title || case when r.note <> '' then ' (' || r.note || ')' else '' end
    || case when r.due_on is not null then '. We need it by ' || to_char(r.due_on, 'FMDD Mon YYYY') else '' end
    || '. You''ll find an upload button for it on this matter''s page.', 5000));
  perform public.log_action(p_matter, 'Asked the client for: ' || r.title);
  return r;
end $$;

-- Staff: mark received by hand, mark not needed, or ask again.
create or replace function public.set_doc_request(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare r public.doc_requests; v_name text;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  select coalesce(nullif(full_name,''), email) into v_name from public.profiles where id = auth.uid();
  if p_status = 'received' then
    update public.doc_requests set status = 'received', received_at = now(), received_by_name = coalesce(v_name,'') where id = p_id and status = 'open' returning * into r;
  elsif p_status = 'cancelled' then
    update public.doc_requests set status = 'cancelled' where id = p_id and status = 'open' returning * into r;
  elsif p_status = 'open' then
    update public.doc_requests set status = 'open', asked_at = now(), received_at = null, received_by_name = '', file_id = null where id = p_id and status = 'received' returning * into r;
  else raise exception 'Unknown status'; end if;
  if not found then raise exception 'That request has changed. Refresh and try again.'; end if;
  perform public.log_action(r.matter_id, case p_status when 'received' then 'Marked as received: ' when 'cancelled' then 'No longer needed: ' else 'Asked again for: ' end || r.title);
end $$;

-- ---------------------------------------------------------------------
-- AI check on uploaded documents (staff only; written by the server)
-- ---------------------------------------------------------------------
create table if not exists public.file_checks (
  file_id    uuid primary key references public.matter_files(id) on delete cascade,
  matter_id  uuid not null references public.matters(id) on delete cascade,
  status     text not null default 'running' check (status in ('running','done','skipped','error')),
  result     jsonb,      -- {at, pages, readable, docType, matches, summary, parties, dates, flags, missing, ms}
  reason     text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.ai_log drop constraint if exists ai_log_kind_check;
alter table public.ai_log add constraint ai_log_kind_check check (kind in ('answer','triage','doccheck'));

-- ---------------------------------------------------------------------
-- Client reminders: a log of what was sent, and reminders a lawyer stopped
-- ---------------------------------------------------------------------
create table if not exists public.chasers (
  id         uuid primary key default gen_random_uuid(),
  client_id  uuid not null references public.profiles(id) on delete cascade,
  kind       text not null check (kind in ('sent','stop')),
  keys       text[] not null default '{}',     -- the reminder items, e.g. doc:<matter>:<request>, sign:<matter>
  items      jsonb not null default '[]',      -- [{key, label, matterId, ref}] as sent
  channels   text[] not null default '{}',     -- portal, email
  by_name    text not null default '',
  sent_by    uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists chasers_client_idx on public.chasers(client_id, created_at);
create index if not exists chasers_created_idx on public.chasers(created_at desc);

create or replace function public.stop_chase(p_client uuid, p_key text) returns void
language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  select coalesce(nullif(full_name,''), email) into v_name from public.profiles where id = auth.uid();
  insert into public.chasers (client_id, kind, keys, by_name, sent_by) values (p_client, 'stop', array[left(p_key, 200)], coalesce(v_name,''), auth.uid());
end $$;

-- Reminders start ON. Switch them off or on under Settings on the firm desk.
insert into public.settings (key, value) values ('chasing', '{"on": true}') on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- Quick services: fixed prices set by the Founding Partner (5 December 2026), plus VAT at 7.5%.
-- Website and app policies (terms of use, privacy notice, cookie policy, refund and returns policy, acceptable use policy)
-- are a flat NGN 100,000 or USD 100.
-- The server works out the price from this row, never from the browser. To change a price, edit this row.
-- ---------------------------------------------------------------------
insert into public.settings (key, value) values ('quick', '{
  "vatRate": 0.075,
  "turnaround": "24 hours",
  "services": {
    "nda":        {"label": "Non-disclosure agreement",           "playbook": "nda",        "NGN": 150000, "USD": 100},
    "ip":         {"label": "IP assignment",                      "playbook": "ip",         "NGN": 350000, "USD": 350},
    "consulting": {"label": "Consultancy or services agreement",  "playbook": "consulting", "NGN": 250000, "USD": 250},
    "terms":      {"label": "Website or app terms of use",        "playbook": "terms",      "NGN": 100000, "USD": 100},
    "privacy":    {"label": "Privacy notice",                     "playbook": "privacy",    "NGN": 100000, "USD": 100},
    "cookies":    {"label": "Cookie policy",                      "playbook": "cookies",    "NGN": 100000, "USD": 100},
    "refunds":    {"label": "Refund and returns policy",          "playbook": "refunds",    "NGN": 100000, "USD": 100},
    "aup":        {"label": "Acceptable use policy",              "playbook": "aup",        "NGN": 100000, "USD": 100},
    "founders":   {"label": "Founders agreement (two founders)",  "playbook": "founders",   "NGN": 250000, "USD": 200}
  }
}') on conflict (key) do nothing;

-- create_request gains the quick-service fields (the v2 signature is replaced)
drop function if exists public.create_request(text, text, text, text, text[], text, boolean, boolean, text, text, text, boolean);
create or replace function public.create_request(
  p_name text, p_org text, p_phone text, p_type text, p_parties text[], p_summary text,
  p_sensitive boolean, p_updates boolean, p_notice_version text,
  p_org_reg text default '', p_org_jurisdiction text default '', p_intake_ai boolean default false,
  p_quick_key text default null, p_quick_currency text default null, p_quick_answers jsonb default null
) returns public.matters
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_year int := extract(year from now() at time zone 'Africa/Lagos');
  v_n int;
  v_row public.matters;
  v_cat jsonb; v_svc jsonb; v_rate numeric; v_net numeric; v_vat numeric; v_quick jsonb; v_type text := p_type;
begin
  if v_uid is null then raise exception 'Sign in first'; end if;
  if coalesce(trim(p_name),'') = '' or coalesce(trim(p_summary),'') = '' then raise exception 'Name and summary are required'; end if;
  if p_quick_key is not null then
    select value into v_cat from public.settings where key = 'quick';
    v_svc := v_cat->'services'->p_quick_key;
    if v_svc is null then raise exception 'Unknown quick service'; end if;
    if coalesce(p_quick_currency,'') not in ('NGN','USD') then raise exception 'Choose naira or US dollars'; end if;
    v_rate := coalesce((v_cat->>'vatRate')::numeric, 0.075);
    v_net := (v_svc->>p_quick_currency)::numeric;
    v_vat := round(v_net * v_rate, 2);
    v_type := coalesce(v_svc->>'playbook', p_type);
    v_quick := jsonb_build_object('key', p_quick_key, 'label', v_svc->>'label', 'net', v_net, 'vat', v_vat, 'total', v_net + v_vat,
      'currency', p_quick_currency, 'rate', v_rate, 'answers', coalesce(p_quick_answers, '{}'::jsonb), 'turnaround', coalesce(v_cat->>'turnaround','24 hours'), 'at', now());
  end if;
  select email into v_email from public.profiles where id = v_uid;
  update public.profiles set full_name = trim(p_name), organisation = coalesce(trim(p_org),''), phone = coalesce(trim(p_phone),''),
         updates = p_updates, updates_at = now() where id = v_uid;
  insert into public.ref_counters (year, n) values (v_year, 1)
    on conflict (year) do update set n = public.ref_counters.n + 1 returning n into v_n;
  insert into public.matters (ref, client_id, client_name, organisation, org_reg_no, org_jurisdiction, email, phone, type, parties, summary, consents, intake_ai, quick)
  values ('TPL-' || v_year || '-' || lpad(v_n::text, 3, '0'), v_uid, trim(p_name), coalesce(trim(p_org),''),
          case when coalesce(trim(p_org),'') = '' then '' else left(coalesce(trim(p_org_reg),''), 60) end,
          case when coalesce(trim(p_org),'') = '' then '' else left(coalesce(trim(p_org_jurisdiction),''), 80) end, v_email,
          coalesce(trim(p_phone),''), v_type, coalesce(p_parties,'{}'), trim(p_summary),
          jsonb_build_object('noticeVersion', p_notice_version, 'privacy', now(), 'ai', now(), 'parties', now(),
                             'sensitive', case when p_sensitive then jsonb_build_object('at', now()) else null end),
          coalesce(p_intake_ai, false), v_quick)
  returning * into v_row;
  insert into public.matter_internal (matter_id) values (v_row.id);
  perform public.log_action(v_row.id, 'Request received through the client portal'
    || case when v_quick is not null then ' (quick service: ' || (v_quick->>'label') || ', ' || (v_quick->>'currency') || ' ' || to_char((v_quick->>'total')::numeric, 'FM999,999,990.00') || ' including VAT)' else '' end
    || case when p_intake_ai then ' (organised with the intake assistant and confirmed by the client)' else '' end);
  return v_row;
end $$;

-- ---------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------
alter table public.doc_requests enable row level security;
alter table public.file_checks  enable row level security;
alter table public.chasers      enable row level security;

-- The client sees the requests on their own matters; every change goes through the functions above or the upload trigger.
create policy doc_requests_read on public.doc_requests for select using (public.is_staff() or public.owns_matter(matter_id));
-- The AI's first look is for lawyers only.
create policy file_checks_read  on public.file_checks  for select using (public.is_staff());
-- The reminder log is for the firm; the client sees the reminders themselves in General enquiries.
create policy chasers_read      on public.chasers      for select using (public.is_staff());
-- matter_files.receipt and file_checks are written by the server (service role) only: there is no update policy on matter_files.

grant execute on function public.create_request, public.ask_document, public.set_doc_request, public.stop_chase to authenticated;
revoke execute on function public.create_request, public.ask_document, public.set_doc_request, public.stop_chase,
  public.file_answers_request, public.file_received_for_request from anon;

-- ---------------------------------------------------------------------
-- Live updates
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table public.doc_requests, public.file_checks, public.chasers;
