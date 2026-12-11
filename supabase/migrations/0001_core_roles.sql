-- VEEDEA 0001: staff roles, permissions, profiles, audit log, rate limiting.
-- Run the migrations in order (0001 → 0005) in the Supabase SQL editor, or with `supabase db push`.

create type public.app_role as enum (
  'owner', 'super_admin', 'movie_manager', 'cinema_manager', 'ticket_manager', 'support_manager'
);

create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------- profiles
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text not null default '',
  phone text,
  marketing_consent boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do nothing;
  return new;
end;
$$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ------------------------------------------------------- staff roles & rights
create table public.user_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role public.app_role not null,
  is_active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Exactly one owner can ever exist.
create unique index user_roles_single_owner_idx on public.user_roles (role) where role = 'owner';
create trigger user_roles_updated_at before update on public.user_roles
  for each row execute function public.set_updated_at();

create table public.role_permissions (
  role public.app_role not null,
  permission text not null,
  primary key (role, permission)
);

create or replace function public.has_permission(_permission text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.user_roles ur
    join public.role_permissions rp on rp.role = ur.role
    where ur.user_id = auth.uid() and ur.is_active and rp.permission = _permission
  );
$$;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_roles where user_id = auth.uid() and is_active);
$$;

-- The owner row can never be removed, demoted or disabled.
create or replace function public.protect_owner() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.role = 'owner' then raise exception 'The owner account cannot be removed.'; end if;
    return old;
  end if;
  if old.role = 'owner' and (new.role <> 'owner' or new.is_active = false or new.user_id <> old.user_id) then
    raise exception 'The owner account cannot be changed or disabled.';
  end if;
  if new.role = 'owner' and old.role <> 'owner' then
    raise exception 'The owner role cannot be assigned to another account.';
  end if;
  return new;
end;
$$;
create trigger user_roles_protect_owner before update or delete on public.user_roles
  for each row execute function public.protect_owner();

-- One-time owner provisioning. Run from the Supabase SQL editor only:
--   select public.bootstrap_owner('owner@example.com');
create or replace function public.bootstrap_owner(p_email text) returns text
language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
  if exists (select 1 from public.user_roles where role = 'owner') then
    raise exception 'An owner already exists.';
  end if;
  select id into v_user from auth.users where lower(email) = lower(trim(p_email));
  if v_user is null then
    raise exception 'No Supabase Auth user has that email. Create the user in Authentication > Users first.';
  end if;
  insert into public.user_roles (user_id, role) values (v_user, 'owner');
  return 'Owner role assigned to ' || lower(trim(p_email));
end;
$$;
revoke all on function public.bootstrap_owner(text) from public, anon, authenticated;

-- ------------------------------------------------------------- audit trail
create table public.admin_activity_logs (
  id bigint generated always as identity primary key,
  actor_id uuid,
  actor_email text,
  action text not null,
  entity_type text not null,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index admin_activity_logs_created_idx on public.admin_activity_logs (created_at desc);
create index admin_activity_logs_entity_idx on public.admin_activity_logs (entity_type, entity_id);

create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  v_src jsonb := coalesce(v_new, v_old);
  v_changed text[];
begin
  if tg_op = 'UPDATE' then
    select array_agg(n.key order by n.key) into v_changed
    from jsonb_each(v_new) n
    where n.value is distinct from (v_old -> n.key) and n.key <> 'updated_at';
    if v_changed is null then return new; end if;
  end if;
  insert into public.admin_activity_logs (actor_id, actor_email, action, entity_type, entity_id, details)
  values (
    auth.uid(),
    (select email from public.profiles where id = auth.uid()),
    lower(tg_op), tg_table_name,
    coalesce(v_src ->> 'id', v_src ->> 'slot', v_src ->> 'key', v_src ->> 'user_id'),
    jsonb_strip_nulls(jsonb_build_object(
      'label', coalesce(v_src ->> 'title', v_src ->> 'name', v_src ->> 'label', v_src ->> 'role', v_src ->> 'key'),
      'changed', v_changed
    ))
  );
  return coalesce(new, old);
end;
$$;

create trigger audit_user_roles after insert or update or delete on public.user_roles
  for each row execute function public.audit_row();

-- ------------------------------------------------------------ rate limiting
create table public.rate_limits (
  bucket text not null,
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, key, window_start)
);

-- Returns true while the caller is within the limit. Service-role only.
create or replace function public.check_rate_limit(p_bucket text, p_key text, p_limit integer, p_window_seconds integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_start timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  v_hits integer;
begin
  insert into public.rate_limits as r (bucket, key, window_start, hits)
  values (p_bucket, left(p_key, 200), v_start, 1)
  on conflict (bucket, key, window_start) do update set hits = r.hits + 1
  returning r.hits into v_hits;
  if random() < 0.02 then
    delete from public.rate_limits where window_start < now() - interval '1 day';
  end if;
  return v_hits <= p_limit;
end;
$$;
revoke all on function public.check_rate_limit(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, text, integer, integer) to service_role;

-- ----------------------------------------------------- permission catalogue
insert into public.role_permissions (role, permission)
select r.role::public.app_role, p.permission
from (values
  ('owner'), ('super_admin')
) as r(role)
cross join (values
  ('dashboard.view'), ('movies.manage'), ('featured.manage'), ('media.manage'),
  ('cinemas.manage'), ('events.manage'), ('screenings.manage'),
  ('orders.view'), ('orders.export'), ('tickets.scan'), ('tickets.manage'),
  ('enquiries.manage'), ('customers.view'), ('ticket_design.manage'),
  ('settings.manage'), ('logs.view')
) as p(permission);
-- Only the owner manages staff accounts and permissions.
insert into public.role_permissions (role, permission) values ('owner', 'staff.manage');

insert into public.role_permissions (role, permission) values
  ('movie_manager', 'dashboard.view'), ('movie_manager', 'movies.manage'),
  ('movie_manager', 'featured.manage'), ('movie_manager', 'media.manage'),
  ('cinema_manager', 'dashboard.view'), ('cinema_manager', 'cinemas.manage'),
  ('cinema_manager', 'events.manage'), ('cinema_manager', 'screenings.manage'),
  ('ticket_manager', 'dashboard.view'), ('ticket_manager', 'orders.view'),
  ('ticket_manager', 'orders.export'), ('ticket_manager', 'tickets.scan'),
  ('ticket_manager', 'tickets.manage'), ('ticket_manager', 'ticket_design.manage'),
  ('support_manager', 'dashboard.view'), ('support_manager', 'enquiries.manage'),
  ('support_manager', 'customers.view');

-- ------------------------------------------------------------------ access
alter table public.profiles enable row level security;
alter table public.user_roles enable row level security;
alter table public.role_permissions enable row level security;
alter table public.admin_activity_logs enable row level security;
alter table public.rate_limits enable row level security;

create policy "Users read own profile" on public.profiles
  for select to authenticated using (id = (select auth.uid()) or (select public.has_permission('customers.view')) or (select public.has_permission('staff.manage')));
create policy "Users update own profile" on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "Staff read own role; owner reads all" on public.user_roles
  for select to authenticated using (user_id = (select auth.uid()) or (select public.has_permission('staff.manage')));
create policy "Owner adds staff" on public.user_roles
  for insert to authenticated with check ((select public.has_permission('staff.manage')) and role <> 'owner');
create policy "Owner edits staff" on public.user_roles
  for update to authenticated using ((select public.has_permission('staff.manage'))) with check ((select public.has_permission('staff.manage')) and role <> 'owner');
create policy "Owner removes staff" on public.user_roles
  for delete to authenticated using ((select public.has_permission('staff.manage')));

create policy "Staff read the permission matrix" on public.role_permissions
  for select to authenticated using ((select public.is_staff()));
create policy "Authorised staff read activity logs" on public.admin_activity_logs
  for select to authenticated using ((select public.has_permission('logs.view')));

-- Explicit grants per table (Supabase would otherwise grant to anon/authenticated by default).
revoke all on public.profiles, public.user_roles, public.role_permissions,
  public.admin_activity_logs, public.rate_limits from anon, authenticated;
grant select, update on public.profiles to authenticated;
grant select, insert, update, delete on public.user_roles to authenticated;
grant select on public.role_permissions to authenticated;
grant select on public.admin_activity_logs to authenticated;
grant all on public.profiles, public.user_roles, public.role_permissions,
  public.admin_activity_logs, public.rate_limits to service_role;
grant usage on schema public to anon, authenticated, service_role;
grant execute on function public.has_permission(text), public.is_staff() to anon, authenticated, service_role;
