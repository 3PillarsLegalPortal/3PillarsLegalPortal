-- Three Pillars Legal portal · version 2.12 · two-step sign-in for firm accounts
-- Run after portal-v2.1.sql. Safe to run more than once.
--
-- A lawyer or partner now counts as staff only when their session has passed two-step
-- sign-in (Supabase Auth puts "aal": "aal2" in the token once the authenticator code is
-- verified). Every staff policy and staff-only function already calls is_staff() or
-- is_partner(), so changing these two functions applies the rule everywhere at once.
-- Before the second step, a firm account sees nothing beyond its own profile row.

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
     and exists (select 1 from public.profiles where id = auth.uid() and role in ('lawyer','partner'));
$$;

create or replace function public.is_partner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
     and exists (select 1 from public.profiles where id = auth.uid() and role = 'partner');
$$;

-- Lost phone: a partner (after their own two-step sign-in) can clear a colleague's
-- authenticator so they can set it up again at their next sign-in.
create or replace function public.reset_two_step(p_user uuid) returns integer
language plpgsql security definer set search_path = public, auth as $$
declare n integer;
begin
  if not public.is_partner() then raise exception 'Partner only'; end if;
  if p_user = auth.uid() then raise exception 'Ask another partner or the developer to reset your own two-step sign-in'; end if;
  delete from auth.mfa_factors where user_id = p_user;
  get diagnostics n = row_count;
  insert into public.audit_log (matter_id, actor_id, action)
    values (null, auth.uid(), 'Two-step sign-in reset for ' || coalesce((select email from public.profiles where id = p_user), 'a user'));
  return n;
end $$;
revoke all on function public.reset_two_step(uuid) from public, anon;
grant execute on function public.reset_two_step(uuid) to authenticated;
