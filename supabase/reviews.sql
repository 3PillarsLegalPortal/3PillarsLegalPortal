-- =====================================================================
-- Three Pillars Legal: review tables (firm desk only)
-- Run AFTER schema.sql. Staff-only: clients can never read these tables.
--   reviews       one review grid (title, optional matter, column questions)
--   review_docs   one row per document, with the text read from it
--   review_cells  one answer per document x column, with the supporting quote
-- =====================================================================

create table public.reviews (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (char_length(title) between 1 and 160),
  matter_id   uuid references public.matters(id) on delete set null,
  preset      text not null default 'custom',
  columns     jsonb not null default '[]'::jsonb,   -- [{key, label, prompt}]
  created_by  uuid references public.profiles(id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table public.review_docs (
  id          uuid primary key default gen_random_uuid(),
  review_id   uuid not null references public.reviews(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 200),
  path        text unique,                          -- storage path: <review_id>/<uuid>-<name>
  mime        text,
  size_bytes  bigint,
  body        text not null default '',             -- text read from the document, with [Page N] markers
  chars       integer not null default 0,
  truncated   boolean not null default false,
  status      text not null default 'ready'
              check (status in ('ready','queued','running','done','error','unreadable')),
  error       text,
  status_at   timestamptz not null default now(),   -- when status last changed (spots stalled runs)
  created_by  uuid references public.profiles(id) default auth.uid(),
  created_at  timestamptz not null default now()
);
create index review_docs_review_idx on public.review_docs(review_id, created_at);

create table public.review_cells (
  doc_id       uuid not null references public.review_docs(id) on delete cascade,
  review_id    uuid not null references public.reviews(id) on delete cascade,
  col_key      text not null,
  answer       text,
  quote        text,
  location     text,
  confidence   text check (confidence in ('high','medium','low')),
  quote_found  boolean,                             -- checked on the server against the document text
  verified_by  uuid references public.profiles(id),
  verified_at  timestamptz,
  updated_at   timestamptz not null default now(),
  primary key (doc_id, col_key)
);
create index review_cells_review_idx on public.review_cells(review_id);

alter table public.reviews      enable row level security;
alter table public.review_docs  enable row level security;
alter table public.review_cells enable row level security;

create policy reviews_staff      on public.reviews      for all using (public.is_staff()) with check (public.is_staff());
create policy review_docs_staff  on public.review_docs  for all using (public.is_staff()) with check (public.is_staff());
-- Lawyers may only change the "checked" fields on a cell; answers are written by the server.
create policy review_cells_read  on public.review_cells for select using (public.is_staff());
create policy review_cells_check on public.review_cells for update using (public.is_staff()) with check (public.is_staff());

create or replace function public.guard_review_cell() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- The service role (server functions) has no auth.uid() and may write anything.
  if auth.uid() is null then return new; end if;
  if new.answer is distinct from old.answer or new.quote is distinct from old.quote
     or new.location is distinct from old.location or new.quote_found is distinct from old.quote_found
     or new.confidence is distinct from old.confidence or new.doc_id <> old.doc_id
     or new.col_key <> old.col_key or new.review_id <> old.review_id then
    raise exception 'Only the checked mark can be changed here';
  end if;
  if new.verified_at is not null then
    new.verified_by := auth.uid();
    new.verified_at := now();
  else
    new.verified_by := null;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger review_cells_guard before update on public.review_cells
  for each row execute function public.guard_review_cell();

-- Private storage for the original documents (staff only)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('review-files', 'review-files', false, 20971520,
        array['application/pdf','text/plain',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do nothing;

create policy "review files read"   on storage.objects for select using (bucket_id = 'review-files' and public.is_staff());
create policy "review files upload" on storage.objects for insert with check (bucket_id = 'review-files' and public.is_staff());
create policy "review files delete" on storage.objects for delete using (bucket_id = 'review-files' and public.is_staff());

alter publication supabase_realtime add table public.reviews, public.review_docs, public.review_cells;
