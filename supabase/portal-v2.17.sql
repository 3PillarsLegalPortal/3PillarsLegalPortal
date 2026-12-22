-- =====================================================================
-- Three Pillars Legal portal: version 2.17
-- Nigerian public holidays are not working days.
--
-- 1. The 'holidays' setting holds the list. The firm keeps it up to date in Settings on the firm desk
--    (partners only): Muslim holidays depend on the sighting of the moon and start as tentative until the
--    Federal Government announces them; special public holidays declared at short notice are added there too.
--    A tentative day counts as a holiday until it is confirmed or removed.
-- 2. free_slots: clients cannot book calls on a public holiday.
-- Due dates in working days (written legal opinions) and client reminders read the same list.
--
-- Starting list compiled 12 December 2026 from published calendars. Tentative days need the official
-- announcement. Run after portal-v2.16.sql. Safe to run again: an existing list is never overwritten.
-- =====================================================================

insert into public.settings (key, value) values ('holidays', '{
  "days": [
    {
      "date": "2026-12-25",
      "name": "Christmas Day"
    },
    {
      "date": "2026-12-26",
      "name": "Boxing Day"
    },
    {
      "date": "2026-12-28",
      "name": "Boxing Day holiday (Boxing Day falls on a Saturday)",
      "tentative": true
    },
    {
      "date": "2027-01-01",
      "name": "New Year''s Day"
    },
    {
      "date": "2027-03-10",
      "name": "Eid-el-Fitr",
      "tentative": true
    },
    {
      "date": "2027-03-11",
      "name": "Eid-el-Fitr holiday",
      "tentative": true
    },
    {
      "date": "2027-03-26",
      "name": "Good Friday"
    },
    {
      "date": "2027-03-29",
      "name": "Easter Monday"
    },
    {
      "date": "2027-05-01",
      "name": "Workers'' Day"
    },
    {
      "date": "2027-05-03",
      "name": "Workers'' Day holiday (1 May falls on a Saturday)",
      "tentative": true
    },
    {
      "date": "2027-05-17",
      "name": "Eid-el-Kabir",
      "tentative": true
    },
    {
      "date": "2027-05-18",
      "name": "Eid-el-Kabir holiday",
      "tentative": true
    },
    {
      "date": "2027-06-12",
      "name": "Democracy Day"
    },
    {
      "date": "2027-06-14",
      "name": "Democracy Day holiday (12 June falls on a Saturday)",
      "tentative": true
    },
    {
      "date": "2027-08-15",
      "name": "Eid-el-Maulud",
      "tentative": true
    },
    {
      "date": "2027-08-16",
      "name": "Eid-el-Maulud holiday (falls on a Sunday)",
      "tentative": true
    },
    {
      "date": "2027-10-01",
      "name": "Independence Day"
    },
    {
      "date": "2027-12-25",
      "name": "Christmas Day"
    },
    {
      "date": "2027-12-26",
      "name": "Boxing Day"
    },
    {
      "date": "2027-12-27",
      "name": "Christmas Day holiday (falls on a Saturday)",
      "tentative": true
    },
    {
      "date": "2027-12-28",
      "name": "Boxing Day holiday (falls on a Sunday)",
      "tentative": true
    }
  ]
}'::jsonb)
on conflict (key) do nothing;

create or replace function public.is_public_holiday(p_day date) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.settings s, jsonb_array_elements(coalesce(s.value->'days', '[]'::jsonb)) x
    where s.key = 'holidays' and x->>'date' = to_char(p_day, 'YYYY-MM-DD'));
$$;
revoke all on function public.is_public_holiday(date) from public, anon;
grant execute on function public.is_public_holiday(date) to authenticated;

create or replace function public.free_slots(p_days int default 14) returns setof timestamptz
language plpgsql stable security definer set search_path = public as $$
declare a jsonb; d date; t time; len int; v_start time; v_end time;
begin
  select value into a from public.settings where key = 'availability';
  if a is null or jsonb_array_length(coalesce(a->'days','[]')) = 0 then return; end if;
  len := coalesce((a->>'length')::int, 30);
  v_start := (a->>'start')::time; v_end := (a->>'end')::time;
  for d in select generate_series((now() at time zone 'Africa/Lagos')::date, (now() at time zone 'Africa/Lagos')::date + p_days, interval '1 day')::date loop
    if (a->'days') @> to_jsonb(extract(dow from d)::int) and not public.is_public_holiday(d) then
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
