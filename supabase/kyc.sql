-- =====================================================================
-- Three Pillars Legal: client due diligence ("know your client")
-- Run AFTER schema.sql (and reviews.sql). Rules of Professional Conduct 2023, Chapter 2:
-- identify the client, screen against sanctions lists, consider politically exposed persons,
-- assess the risk of each matter, get the source of funds where risk is high.
--   kyc          one identity record per client (re-confirmed after 12 months: firm policy)
--   kyc_files    identity documents and source-of-funds evidence (private storage)
--   matters.sof  source of funds for a high-risk matter (the client sees and fills it)
--   matter_internal.risk  the firm's risk assessment for a matter (staff only)
-- The engagement letter cannot be sent (stage -> 'quoted') until due diligence is approved.
-- =====================================================================

create table public.kyc (
  client_id      uuid primary key references public.profiles(id) on delete cascade,
  type           text not null default 'individual' check (type in ('individual','organisation')),
  details        jsonb not null default '{}'::jsonb,
  status         text not null default 'draft' check (status in ('draft','submitted','returned','approved')),
  review         jsonb not null default '{}'::jsonb,   -- firm's checks: idChecked, sanctions, pepConsidered, ownersVerified
  submitted_at   timestamptz,
  returned_at    timestamptz,
  return_reason  text,
  approved_at    timestamptz,
  approved_by    uuid references public.profiles(id),
  updated_at     timestamptz not null default now()
);

create table public.kyc_files (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.profiles(id) on delete cascade,
  matter_id   uuid references public.matters(id) on delete cascade,  -- set for source-of-funds files
  kind        text not null check (kind in ('id','address','cac','signatory_id','owner_id','sof')),
  name        text not null check (char_length(name) between 1 and 160),
  path        text not null unique,                                  -- storage path: <client_id>/<uuid>-<name>
  mime        text not null check (mime in ('application/pdf','image/jpeg','image/png')),
  size_bytes  bigint,
  created_at  timestamptz not null default now()
);
create index kyc_files_client_idx on public.kyc_files(client_id);

alter table public.matters         add column if not exists sof  jsonb;   -- {requestedAt, text, submittedAt, returnedAt, returnReason, approvedAt, approvedBy}
alter table public.matter_internal add column if not exists risk jsonb;   -- {rating, reasons, at, by, approvedAt, approvedBy}

-- Identity confirmation lasts 12 months (firm policy; change the interval here if you wish).
create or replace function public.kyc_valid(p_client uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.kyc where client_id = p_client and status = 'approved'
                 and approved_at > now() - interval '12 months'
                 and coalesce(review->>'sanctions','') <> 'match');
$$;
-- Can the client still change their identity record?
create or replace function public.kyc_editable(p_client uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.kyc where client_id = p_client and
           (status = 'submitted' or (status = 'approved' and approved_at > now() - interval '12 months')));
$$;

alter table public.kyc       enable row level security;
alter table public.kyc_files enable row level security;
create policy kyc_read       on public.kyc       for select using (client_id = auth.uid() or public.is_staff());
create policy kyc_files_read on public.kyc_files for select using (client_id = auth.uid() or public.is_staff());
create policy kyc_files_add  on public.kyc_files for insert with check (
  client_id = auth.uid() and (
    (kind <> 'sof' and matter_id is null and public.kyc_editable(auth.uid()))
    or (kind = 'sof' and public.owns_matter(matter_id))));
create policy kyc_files_del  on public.kyc_files for delete using (
  client_id = auth.uid() and (
    (kind <> 'sof' and public.kyc_editable(auth.uid()))
    or (kind = 'sof' and exists (select 1 from public.matters m where m.id = matter_id and (m.sof->>'approvedAt') is null))));
-- All writes to kyc go through the functions below.

-- Private storage: one folder per client
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('kyc-files', 'kyc-files', false, 10485760, array['application/pdf','image/jpeg','image/png'])
on conflict (id) do nothing;
create policy "kyc files read"   on storage.objects for select using (bucket_id = 'kyc-files' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_staff()));
create policy "kyc files upload" on storage.objects for insert with check (bucket_id = 'kyc-files' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "kyc files delete" on storage.objects for delete using (bucket_id = 'kyc-files' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------------------------------------------------------------------
-- Client: save or submit the identity record
-- ---------------------------------------------------------------------
create or replace function public.save_kyc(p_type text, p_details jsonb, p_submit boolean) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Not signed in'; end if;
  if public.is_staff() then raise exception 'Staff accounts do not have an identity check'; end if;
  if not public.kyc_editable(me) then raise exception 'Your details are already with your lawyer'; end if;
  if p_type not in ('individual','organisation') then raise exception 'Unknown client type'; end if;
  if p_submit then
    if p_type = 'individual' and not (
         exists (select 1 from public.kyc_files where client_id = me and kind = 'id' and matter_id is null)
     and exists (select 1 from public.kyc_files where client_id = me and kind = 'address' and matter_id is null)) then
      raise exception 'Upload your photo ID and proof of address';
    end if;
    if p_type = 'organisation' and not (
         exists (select 1 from public.kyc_files where client_id = me and kind = 'cac')
     and exists (select 1 from public.kyc_files where client_id = me and kind = 'signatory_id')) then
      raise exception 'Upload the CAC documents and your photo ID';
    end if;
    if coalesce(p_details->>'pep','') not in ('yes','no') then raise exception 'Answer the question about public positions'; end if;
  end if;
  insert into public.kyc (client_id, type, details, status, submitted_at, review, return_reason, approved_at, approved_by, updated_at)
  values (me, p_type, p_details, case when p_submit then 'submitted' else 'draft' end,
          case when p_submit then now() end, '{}'::jsonb, null, null, null, now())
  on conflict (client_id) do update set
    type = excluded.type, details = excluded.details, updated_at = now(),
    status = case when p_submit then 'submitted' else 'draft' end,
    submitted_at = case when p_submit then now() else public.kyc.submitted_at end,
    review = case when p_submit then '{}'::jsonb else public.kyc.review end,
    return_reason = case when p_submit then null else public.kyc.return_reason end,
    approved_at = case when p_submit then null else public.kyc.approved_at end,
    approved_by = case when p_submit then null else public.kyc.approved_by end;
  if p_submit then
    insert into public.audit_log (matter_id, actor_id, action)
      select id, me, 'Client submitted identity details' from public.matters where client_id = me and stage = 'quote';
  end if;
end $$;

-- Client: declare the source of funds for a high-risk matter
create or replace function public.submit_sof(p_matter uuid, p_text text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.owns_matter(p_matter) then raise exception 'Matter not found'; end if;
  if char_length(coalesce(p_text,'')) < 20 then raise exception 'Describe where the funds come from'; end if;
  update public.matters set sof = coalesce(sof,'{}'::jsonb) || jsonb_build_object(
    'text', left(p_text, 3000), 'submittedAt', now(), 'returnedAt', null, 'returnReason', null)
  where id = p_matter and (sof->>'requestedAt') is not null and (sof->>'approvedAt') is null;
  if not found then raise exception 'No source of funds was requested for this matter'; end if;
  perform public.log_action(p_matter, 'Client submitted source of funds');
end $$;

-- ---------------------------------------------------------------------
-- Firm: assess, return, approve
-- ---------------------------------------------------------------------
create or replace function public.save_risk(p_matter uuid, p_rating text, p_reasons text, p_review jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_client uuid;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  if p_rating not in ('low','medium','high') then raise exception 'Choose a risk rating'; end if;
  select client_id into v_client from public.matters where id = p_matter and stage = 'quote';
  if v_client is null then raise exception 'Matter is not awaiting due diligence'; end if;
  update public.matter_internal set risk = jsonb_build_object('rating', p_rating, 'reasons', left(coalesce(p_reasons,''),600), 'at', now(), 'by', auth.uid())
    where matter_id = p_matter;
  if p_rating = 'high' then
    update public.matters set sof = jsonb_build_object('requestedAt', now())
      where id = p_matter and (sof is null or (sof->>'requestedAt') is null);
  end if;
  if p_review is not null then
    update public.kyc set review = review || (p_review - 'sanctions') ||
      case when p_review->>'sanctions' = 'clear' then jsonb_build_object('sanctions','clear') else '{}'::jsonb end
      where client_id = v_client and status = 'submitted';
  end if;
  perform public.log_action(p_matter, 'Risk assessed as ' || p_rating || case when p_rating = 'high' then '; source of funds requested from client' else '' end);
end $$;

create or replace function public.return_kyc(p_client uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  update public.kyc set status = 'returned', returned_at = now(), return_reason = left(p_reason, 600), updated_at = now()
    where client_id = p_client and status in ('submitted','approved');
  insert into public.audit_log (matter_id, actor_id, action)
    select id, auth.uid(), 'Identity details returned to client' from public.matters where client_id = p_client and stage = 'quote';
end $$;

create or replace function public.return_sof(p_matter uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  update public.matters set sof = sof || jsonb_build_object('returnedAt', now(), 'returnReason', left(p_reason, 600))
    where id = p_matter and (sof->>'submittedAt') is not null and (sof->>'approvedAt') is null;
  perform public.log_action(p_matter, 'Source of funds returned to client for more detail');
end $$;

create or replace function public.report_sanctions_match(p_client uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  update public.kyc set review = review || jsonb_build_object('sanctions','match','sanctionsAt', now(), 'reportedBy', auth.uid()), updated_at = now()
    where client_id = p_client;
  insert into public.audit_log (matter_id, actor_id, action)
    select id, auth.uid(), 'Possible sanctions match reported' from public.matters where client_id = p_client and stage = 'quote';
end $$;

-- Partner approval: identity (if pending), the matter's risk rating, and source of funds (if high).
create or replace function public.approve_due_diligence(p_matter uuid, p_rating text, p_reasons text, p_review jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_client uuid; k public.kyc; v_sof jsonb;
begin
  if not public.is_partner() then raise exception 'Only a partner can approve'; end if;
  if p_rating not in ('low','medium','high') then raise exception 'Choose a risk rating'; end if;
  if char_length(coalesce(p_reasons,'')) < 4 then raise exception 'Say why you chose this rating'; end if;
  select client_id, sof into v_client, v_sof from public.matters where id = p_matter and stage = 'quote';
  if v_client is null then raise exception 'Matter is not awaiting due diligence'; end if;
  select * into k from public.kyc where client_id = v_client;
  if k.client_id is null then raise exception 'The client has not completed the identity check'; end if;
  if coalesce(k.review->>'sanctions','') = 'match' then raise exception 'A possible sanctions match was reported'; end if;
  if not public.kyc_valid(v_client) then
    if k.status <> 'submitted' then raise exception 'The identity check is not ready for approval'; end if;
    -- coalesce on every part: a missing tick must count as "not done", never as unknown.
    if not (coalesce((p_review->>'idChecked')::boolean,false)
            and coalesce(p_review->>'sanctions','') = 'clear'
            and coalesce((p_review->>'pepConsidered')::boolean,false)
            and (k.type = 'individual' or coalesce((p_review->>'ownersVerified')::boolean,false))) then
      raise exception 'Complete every identity check first';
    end if;
    update public.kyc set status = 'approved', approved_at = now(), approved_by = auth.uid(),
      review = (p_review - 'sanctions') || jsonb_build_object('sanctions','clear','sanctionsAt', now()), updated_at = now()
      where client_id = v_client;
  end if;
  if p_rating = 'high' then
    if v_sof is null or (v_sof->>'submittedAt') is null or (v_sof->>'returnedAt') is not null then
      raise exception 'High risk: the client must submit their source of funds first';
    end if;
    update public.matters set sof = sof || jsonb_build_object('approvedAt', now(), 'approvedBy', auth.uid()) where id = p_matter;
  end if;
  update public.matter_internal set risk = jsonb_build_object('rating', p_rating, 'reasons', left(p_reasons,600), 'at', now(), 'by', auth.uid(),
    'approvedAt', now(), 'approvedBy', auth.uid()) where matter_id = p_matter;
  perform public.log_action(p_matter, 'Client due diligence approved by a partner (' || p_rating || ' risk)');
end $$;

-- The engagement letter can't be sent until due diligence is approved.
create or replace function public.guard_due_diligence() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  if new.stage = 'quoted' and old.stage = 'quote' then
    if not public.kyc_valid(new.client_id) then raise exception 'Client due diligence is not approved'; end if;
    select risk into r from public.matter_internal where matter_id = new.id;
    if r is null or (r->>'approvedAt') is null then raise exception 'The risk assessment for this matter is not approved'; end if;
    if coalesce(r->>'rating','') = 'high' and (new.sof is null or (new.sof->>'approvedAt') is null) then
      raise exception 'Source of funds is not approved';
    end if;
  end if;
  return new;
end $$;
create trigger matters_guard_due_diligence before update on public.matters
  for each row execute function public.guard_due_diligence();

grant execute on function public.save_kyc(text, jsonb, boolean), public.submit_sof(uuid, text),
  public.save_risk(uuid, text, text, jsonb), public.return_kyc(uuid, text), public.return_sof(uuid, text),
  public.report_sanctions_match(uuid), public.approve_due_diligence(uuid, text, text, jsonb),
  public.kyc_valid(uuid), public.kyc_editable(uuid) to authenticated;
revoke execute on function public.save_kyc(text, jsonb, boolean), public.submit_sof(uuid, text),
  public.save_risk(uuid, text, text, jsonb), public.return_kyc(uuid, text), public.return_sof(uuid, text),
  public.report_sanctions_match(uuid), public.approve_due_diligence(uuid, text, text, jsonb) from anon, public;

alter publication supabase_realtime add table public.kyc, public.kyc_files;
