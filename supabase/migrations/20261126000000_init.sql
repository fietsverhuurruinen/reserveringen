-- KL Rentals: tabellen en functie voor reserveringen.
-- Eenmalig uitvoeren in Supabase → SQL Editor (of via de Supabase CLI: supabase db push).

create table if not exists public.bookings (
  id          text primary key,
  naam        text not null,
  email       text,
  tel         text,
  kamer       text,
  opm         text,
  start       date not null,
  eind        date not null,
  fietsen     int  not null check (fietsen > 0),
  helmen      int  not null default 0 check (helmen >= 0),
  prijs       numeric(10,2) not null,
  lang        text not null default 'nl',
  status      text not null default 'bevestigd' check (status in ('bevestigd','geannuleerd')),
  pay_status  text not null default 'open' check (pay_status in ('open','betaald')),
  pay_door    text,
  pay_methode text,
  pay_datum   date,
  bron        text not null default 'web',
  created_at  timestamptz not null default now(),
  gewist      date,
  check (eind >= start)
);
create index if not exists bookings_dates on public.bookings (status, start, eind);

create table if not exists public.counters (
  year int primary key,
  n    int not null
);
-- KL-2026-001 t/m 030 staan nog in de oude administratie
insert into public.counters (year, n) values (2026, 30) on conflict do nothing;

-- Niemand mag er rechtstreeks bij: alleen de Cloudflare Worker met de geheime sleutel.
alter table public.bookings enable row level security;
alter table public.counters enable row level security;

-- Reservering opslaan, maar alleen als er op elke dag nog genoeg fietsen en helmen vrij zijn.
-- Het slot zorgt dat twee gelijktijdige boekingen elkaar niet kunnen inhalen.
create or replace function public.maak_reservering(p jsonb, max_fietsen int, max_helmen int)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_start date := (p->>'start')::date;
  v_eind  date := (p->>'eind')::date;
  v_f     int  := (p->>'fietsen')::int;
  v_h     int  := coalesce((p->>'helmen')::int, 0);
  v_y     int;
  v_n     int;
  v_id    text;
  d       date;
  uf      int;
  uh      int;
begin
  perform pg_advisory_xact_lock(424242);
  for d in select generate_series(v_start, v_eind, interval '1 day')::date loop
    select coalesce(sum(fietsen), 0), coalesce(sum(helmen), 0) into uf, uh
      from bookings where status = 'bevestigd' and start <= d and eind >= d;
    if uf + v_f > max_fietsen or uh + v_h > max_helmen then
      raise exception 'VOL %', d;
    end if;
  end loop;

  v_y := extract(year from v_start)::int;
  insert into counters (year, n) values (v_y, 1)
    on conflict (year) do update set n = counters.n + 1
    returning n into v_n;
  v_id := 'KL-' || v_y || '-' || lpad(v_n::text, 3, '0');

  insert into bookings (id, naam, email, tel, kamer, opm, start, eind, fietsen, helmen, prijs, lang, bron)
  values (v_id, p->>'naam', p->>'email', p->>'tel', p->>'kamer', p->>'opm', v_start, v_eind, v_f, v_h,
          (p->>'prijs')::numeric, coalesce(p->>'lang', 'nl'), coalesce(p->>'bron', 'web'));
  return v_id;
end;
$$;

revoke execute on function public.maak_reservering(jsonb, int, int) from public, anon, authenticated;
grant  execute on function public.maak_reservering(jsonb, int, int) to service_role;
