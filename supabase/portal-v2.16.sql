-- =====================================================================
-- Three Pillars Legal portal: version 2.16
-- Ask your legal question: written legal opinions at a fixed price.
--
-- 1. Two opinion prices are added to the fixed-price list (settings 'quick'). They are RECOMMENDED prices,
--    awaiting the Founding Partner's confirmation: edit the row to change them.
-- 2. opinion_sorts records how each question was sorted (by the AI, with fixed rules on top). The browser
--    never sets an opinion price: create_request only accepts an opinion price that matches a sort the
--    server made for the same client in the last 24 hours, and each sort can be used once.
-- 3. create_request gains p_opinion_sort and stores the sort on the matter (matters.opinion).
--
-- Run after portal-v2.15.sql. Safe to run again.
-- =====================================================================

-- 1. Prices (naira and US dollars, before VAT) and turnaround in working days
update public.settings
   set value = jsonb_set(jsonb_set(value,
         '{services,opinion_simple}',
         '{"label": "Written legal opinion (simple)",  "playbook": "opinion", "opinion": true, "days": 3, "NGN": 500000,  "USD": 400}'::jsonb, true),
         '{services,opinion_complex}',
         '{"label": "Written legal opinion (complex)", "playbook": "opinion", "opinion": true, "days": 7, "NGN": 1500000, "USD": 1200}'::jsonb, true)
 where key = 'quick'
   and not (value->'services' ? 'opinion_simple' and value->'services' ? 'opinion_complex');

-- 2. How each question was sorted
create table if not exists public.opinion_sorts (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.profiles(id) on delete cascade,
  area        text not null default '',
  question    text not null,
  scope       text not null check (scope in ('in','outside_area','foreign_law')),
  complexity  text not null check (complexity in ('simple','complex','bespoke')),
  flags       text[] not null default '{}',
  priced      boolean not null default false,
  title       text not null default '',
  reason      text not null default '',
  ai          boolean not null default false,
  created_at  timestamptz not null default now(),
  used_at     timestamptz,
  matter_id   uuid references public.matters(id) on delete set null
);
create index if not exists opinion_sorts_client_idx on public.opinion_sorts(client_id, created_at desc);
alter table public.opinion_sorts enable row level security;
drop policy if exists opinion_sorts_read on public.opinion_sorts;
create policy opinion_sorts_read on public.opinion_sorts for select using (public.is_staff() or client_id = auth.uid());
-- No insert or update policies: only the server (ai-opinion function, service role) writes sorts, and
-- create_request below marks them used.

alter table public.matters add column if not exists opinion jsonb;   -- {sortId,title,area,complexity,flags,reason,ai}

-- 3. create_request: the v2.1 signature is replaced by one with p_opinion_sort
drop function if exists public.create_request(text, text, text, text, text[], text, boolean, boolean, text, text, text, boolean, text, text, jsonb);
create or replace function public.create_request(
  p_name text, p_org text, p_phone text, p_type text, p_parties text[], p_summary text,
  p_sensitive boolean, p_updates boolean, p_notice_version text,
  p_org_reg text default '', p_org_jurisdiction text default '', p_intake_ai boolean default false,
  p_quick_key text default null, p_quick_currency text default null, p_quick_answers jsonb default null,
  p_opinion_sort uuid default null
) returns public.matters
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_year int := extract(year from now() at time zone 'Africa/Lagos');
  v_n int;
  v_row public.matters;
  v_cat jsonb; v_svc jsonb; v_rate numeric; v_net numeric; v_vat numeric; v_quick jsonb; v_type text := p_type;
  v_sort public.opinion_sorts; v_opinion jsonb;
begin
  if v_uid is null then raise exception 'Sign in first'; end if;
  if coalesce(trim(p_name),'') = '' or coalesce(trim(p_summary),'') = '' then raise exception 'Name and summary are required'; end if;

  -- A written opinion must come with a sort the server made for this client.
  if p_opinion_sort is not null then
    select * into v_sort from public.opinion_sorts where id = p_opinion_sort and client_id = v_uid for update;
    if not found then raise exception 'Please get the price for your question again.'; end if;
    if v_sort.used_at is not null then raise exception 'This question has already been sent.'; end if;
    if v_sort.created_at < now() - interval '24 hours' then raise exception 'That price has expired. Please get the price for your question again.'; end if;
    if v_sort.scope <> 'in' then raise exception 'We do not practise in this area.'; end if;
    v_type := 'opinion';
    v_opinion := jsonb_build_object('sortId', v_sort.id, 'title', v_sort.title, 'area', v_sort.area, 'complexity', v_sort.complexity,
                                    'flags', to_jsonb(v_sort.flags), 'reason', v_sort.reason, 'ai', v_sort.ai);
  end if;

  if p_quick_key is not null then
    select value into v_cat from public.settings where key = 'quick';
    v_svc := v_cat->'services'->p_quick_key;
    if v_svc is null then raise exception 'Unknown quick service'; end if;
    if coalesce(p_quick_currency,'') not in ('NGN','USD') then raise exception 'Choose naira or US dollars'; end if;
    if coalesce((v_svc->>'opinion')::boolean, false) then
      if v_sort.id is null then raise exception 'Please get the price for your question first.'; end if;
      if not v_sort.priced or p_quick_key <> 'opinion_' || v_sort.complexity then raise exception 'That price does not match your question. Please get the price again.'; end if;
    end if;
    v_rate := coalesce((v_cat->>'vatRate')::numeric, 0.075);
    v_net := (v_svc->>p_quick_currency)::numeric;
    v_vat := round(v_net * v_rate, 2);
    v_type := coalesce(v_svc->>'playbook', p_type);
    v_quick := jsonb_build_object('key', p_quick_key, 'label', v_svc->>'label', 'net', v_net, 'vat', v_vat, 'total', v_net + v_vat,
      'currency', p_quick_currency, 'rate', v_rate, 'answers', coalesce(p_quick_answers, '{}'::jsonb),
      'turnaround', case when v_svc ? 'days' then (v_svc->>'days') || ' working days' else coalesce(v_cat->>'turnaround','24 hours') end, 'at', now());
    if v_svc ? 'days' then v_quick := v_quick || jsonb_build_object('opinion', true, 'workingDays', (v_svc->>'days')::int); end if;
  end if;

  select email into v_email from public.profiles where id = v_uid;
  update public.profiles set full_name = trim(p_name), organisation = coalesce(trim(p_org),''), phone = coalesce(trim(p_phone),''),
         updates = p_updates, updates_at = now() where id = v_uid;
  insert into public.ref_counters (year, n) values (v_year, 1)
    on conflict (year) do update set n = public.ref_counters.n + 1 returning n into v_n;
  insert into public.matters (ref, client_id, client_name, organisation, org_reg_no, org_jurisdiction, email, phone, type, parties, summary, consents, intake_ai, quick, opinion)
  values ('TPL-' || v_year || '-' || lpad(v_n::text, 3, '0'), v_uid, trim(p_name), coalesce(trim(p_org),''),
          case when coalesce(trim(p_org),'') = '' then '' else left(coalesce(trim(p_org_reg),''), 60) end,
          case when coalesce(trim(p_org),'') = '' then '' else left(coalesce(trim(p_org_jurisdiction),''), 80) end, v_email,
          coalesce(trim(p_phone),''), v_type, coalesce(p_parties,'{}'), trim(p_summary),
          jsonb_build_object('noticeVersion', p_notice_version, 'privacy', now(), 'ai', now(), 'parties', now(),
                             'sensitive', case when p_sensitive then jsonb_build_object('at', now()) else null end),
          coalesce(p_intake_ai, false), v_quick, v_opinion)
  returning * into v_row;
  insert into public.matter_internal (matter_id) values (v_row.id);
  if v_sort.id is not null then update public.opinion_sorts set used_at = now(), matter_id = v_row.id where id = v_sort.id; end if;
  perform public.log_action(v_row.id, 'Request received through the client portal'
    || case when v_quick is not null then ' (' || case when v_sort.id is not null then 'written legal opinion' else 'quick service' end || ': ' || (v_quick->>'label') || ', ' || (v_quick->>'currency') || ' ' || to_char((v_quick->>'total')::numeric, 'FM999,999,990.00') || ' including VAT)'
            when v_sort.id is not null then ' (written legal opinion for a lawyer to price: ' || array_to_string(v_sort.flags, ', ') || ')' else '' end
    || case when p_intake_ai then ' (organised with the intake assistant and confirmed by the client)' else '' end);
  return v_row;
end $$;
revoke all on function public.create_request(text, text, text, text, text[], text, boolean, boolean, text, text, text, boolean, text, text, jsonb, uuid) from public, anon;
grant execute on function public.create_request(text, text, text, text, text[], text, boolean, boolean, text, text, text, boolean, text, text, jsonb, uuid) to authenticated;
