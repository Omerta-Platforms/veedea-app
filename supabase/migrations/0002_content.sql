-- VEEDEA 0002: movies, website images, venues (partner cinemas + Veedea events), settings.

-- ------------------------------------------------------------------- films
create table public.films (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title text not null check (length(trim(title)) between 1 and 160),
  tagline text not null default '' check (length(tagline) <= 180),
  short_description text not null default '' check (length(short_description) <= 400),
  description text not null default '' check (length(description) <= 8000),
  genres text[] not null default '{}',
  release_date date,
  duration_minutes integer check (duration_minutes is null or duration_minutes between 1 and 999),
  age_rating text not null default 'PG' check (length(age_rating) between 1 and 12),
  rating_score numeric(3,1) check (rating_score is null or rating_score between 0 and 10),
  poster_url text,
  poster_path text,
  banner_url text,
  banner_path text,
  trailer_url text check (trailer_url is null or trailer_url ~* '^https://'),
  director text,
  producer text,
  production_info text,
  cast_members jsonb not null default '[]'::jsonb check (jsonb_typeof(cast_members) = 'array'),
  is_published boolean not null default false,
  is_featured boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint films_featured_must_be_published check (not is_featured or is_published)
);
create unique index films_single_featured_idx on public.films (is_featured) where is_featured;
create index films_published_idx on public.films (is_published, release_date desc);
create trigger films_updated_at before update on public.films for each row execute function public.set_updated_at();
create trigger audit_films after insert or update or delete on public.films for each row execute function public.audit_row();

-- Atomically choose the homepage film. Unpublished films cannot be featured.
create or replace function public.set_featured_film(p_film_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.has_permission('featured.manage') then raise exception 'Not allowed.'; end if;
  if p_film_id is null then
    update public.films set is_featured = false where is_featured;
    return;
  end if;
  if not exists (select 1 from public.films where id = p_film_id and is_published) then
    raise exception 'Publish the film before featuring it.';
  end if;
  update public.films set is_featured = false where is_featured and id <> p_film_id;
  update public.films set is_featured = true where id = p_film_id;
end;
$$;
revoke all on function public.set_featured_film(uuid) from public, anon;
grant execute on function public.set_featured_film(uuid) to authenticated;

create table public.film_media (
  id uuid primary key default gen_random_uuid(),
  film_id uuid not null references public.films(id) on delete cascade,
  kind text not null default 'still' check (kind in ('still', 'gallery')),
  url text not null,
  path text,
  alt_text text not null default '',
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
create index film_media_film_idx on public.film_media (film_id, sort_order);

-- -------------------------------------------------------- website images
-- One row per replaceable image on the site. The page always renders the slot's
-- image in the same box (object-fit: cover), so replacing it never moves layout.
create table public.website_media (
  slot text primary key check (slot ~ '^[a-z0-9_]+$'),
  label text not null,
  description text not null default '',
  page_group text not null default 'General',
  image_url text not null,
  image_path text,
  alt_text text not null default '',
  target_width integer not null default 1200,
  target_height integer not null default 800,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
create trigger website_media_updated_at before update on public.website_media for each row execute function public.set_updated_at();
create trigger audit_website_media after insert or update or delete on public.website_media for each row execute function public.audit_row();

create table public.site_settings (
  key text primary key check (key ~ '^[a-z0-9_.]+$'),
  value jsonb not null,
  updated_at timestamptz not null default now()
);
create trigger site_settings_updated_at before update on public.site_settings for each row execute function public.set_updated_at();
create trigger audit_site_settings after insert or update or delete on public.site_settings for each row execute function public.audit_row();

create table public.ticket_settings (
  id integer primary key default 1 check (id = 1),
  theme text not null default 'veedea-red' check (theme in ('veedea-red', 'obsidian-gold')),
  headline text not null default 'Your night at the movies' check (length(headline) between 3 and 100),
  venue_note text not null default 'Please arrive 20 minutes before the screening.' check (length(venue_note) <= 300),
  admission_rules text not null default 'Present this ticket at the entrance. One ticket admits one person.' check (length(admission_rules) <= 600),
  updated_at timestamptz not null default now()
);
create trigger ticket_settings_updated_at before update on public.ticket_settings for each row execute function public.set_updated_at();
create trigger audit_ticket_settings after insert or update or delete on public.ticket_settings for each row execute function public.audit_row();

-- ------------------------------------------------------------------ venues
-- Model A: partner cinemas.
create table public.cinemas (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text not null check (length(trim(name)) between 1 and 160),
  description text not null default '' check (length(description) <= 4000),
  image_url text,
  image_path text,
  state text not null check (length(trim(state)) > 0),
  city text not null check (length(trim(city)) > 0),
  address text not null check (length(trim(address)) > 0),
  phone text,
  email text,
  website text check (website is null or website ~* '^https?://'),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index cinemas_location_idx on public.cinemas (lower(state), lower(city)) where is_active;
create trigger cinemas_updated_at before update on public.cinemas for each row execute function public.set_updated_at();
create trigger audit_cinemas after insert or update or delete on public.cinemas for each row execute function public.audit_row();

-- Model B: Veedea-organised events at rented venues (no permanent cinema required).
create table public.events (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title text not null check (length(trim(title)) between 1 and 160),
  description text not null default '' check (length(description) <= 4000),
  venue_name text not null check (length(trim(venue_name)) > 0),
  address text not null check (length(trim(address)) > 0),
  city text not null check (length(trim(city)) > 0),
  state text not null check (length(trim(state)) > 0),
  artwork_url text,
  artwork_path text,
  is_published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger events_updated_at before update on public.events for each row execute function public.set_updated_at();
create trigger audit_events after insert or update or delete on public.events for each row execute function public.audit_row();

-- ------------------------------------------------------------------ access
alter table public.films enable row level security;
alter table public.film_media enable row level security;
alter table public.website_media enable row level security;
alter table public.site_settings enable row level security;
alter table public.ticket_settings enable row level security;
alter table public.cinemas enable row level security;
alter table public.events enable row level security;

create policy "Public reads published films" on public.films for select to anon, authenticated using (is_published);
create policy "Staff read all films" on public.films for select to authenticated using ((select public.has_permission('movies.manage')));
create policy "Staff create films" on public.films for insert to authenticated with check ((select public.has_permission('movies.manage')));
create policy "Staff edit films" on public.films for update to authenticated using ((select public.has_permission('movies.manage'))) with check ((select public.has_permission('movies.manage')));
create policy "Staff delete films" on public.films for delete to authenticated using ((select public.has_permission('movies.manage')));

create policy "Public reads media of published films" on public.film_media for select to anon, authenticated
  using (exists (select 1 from public.films f where f.id = film_id and f.is_published));
create policy "Staff manage film media" on public.film_media for all to authenticated
  using ((select public.has_permission('movies.manage'))) with check ((select public.has_permission('movies.manage')));

create policy "Public reads website images" on public.website_media for select to anon, authenticated using (true);
create policy "Staff manage website images" on public.website_media for all to authenticated
  using ((select public.has_permission('media.manage'))) with check ((select public.has_permission('media.manage')));

create policy "Public reads site settings" on public.site_settings for select to anon, authenticated using (true);
create policy "Staff manage site settings" on public.site_settings for all to authenticated
  using ((select public.has_permission('settings.manage'))) with check ((select public.has_permission('settings.manage')));

create policy "Public reads ticket design" on public.ticket_settings for select to anon, authenticated using (true);
create policy "Staff manage ticket design" on public.ticket_settings for all to authenticated
  using ((select public.has_permission('ticket_design.manage'))) with check ((select public.has_permission('ticket_design.manage')));

create policy "Public reads active cinemas" on public.cinemas for select to anon, authenticated using (is_active);
create policy "Staff read all cinemas" on public.cinemas for select to authenticated using ((select public.has_permission('cinemas.manage')));
create policy "Staff manage cinemas" on public.cinemas for all to authenticated
  using ((select public.has_permission('cinemas.manage'))) with check ((select public.has_permission('cinemas.manage')));

create policy "Public reads published events" on public.events for select to anon, authenticated using (is_published);
create policy "Staff read all events" on public.events for select to authenticated using ((select public.has_permission('events.manage')));
create policy "Staff manage events" on public.events for all to authenticated
  using ((select public.has_permission('events.manage'))) with check ((select public.has_permission('events.manage')));

revoke all on public.films, public.film_media, public.website_media, public.site_settings,
  public.ticket_settings, public.cinemas, public.events from anon, authenticated;
grant select on public.films, public.film_media, public.website_media, public.site_settings,
  public.ticket_settings, public.cinemas, public.events to anon;
grant select, insert, update, delete on public.films, public.film_media, public.website_media,
  public.site_settings, public.ticket_settings, public.cinemas, public.events to authenticated;
grant all on public.films, public.film_media, public.website_media, public.site_settings,
  public.ticket_settings, public.cinemas, public.events to service_role;
