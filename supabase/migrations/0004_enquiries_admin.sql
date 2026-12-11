-- VEEDEA 0004: location enquiries, contact enquiries, notifications, dashboard statistics.
-- Enquiries are NOT orders: they never touch tickets, payments or capacity.

create type public.enquiry_status as enum ('new', 'reviewing', 'interested', 'screening_planned', 'resolved');

create table public.location_enquiries (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(trim(full_name)) between 2 and 120),
  email text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 254),
  phone text check (phone is null or length(trim(phone)) between 7 and 24),
  state text not null check (length(trim(state)) between 2 and 60),
  city text not null check (length(trim(city)) between 2 and 80),
  film_id uuid references public.films(id) on delete set null,
  film_title text not null default '',
  tickets_interested integer not null default 1 check (tickets_interested between 1 and 500),
  marketing_consent boolean not null default false,
  status public.enquiry_status not null default 'new',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index location_enquiries_place_idx on public.location_enquiries (lower(state), lower(city));
create index location_enquiries_status_idx on public.location_enquiries (status, created_at desc);
create trigger location_enquiries_updated_at before update on public.location_enquiries for each row execute function public.set_updated_at();
create trigger audit_location_enquiries after update or delete on public.location_enquiries for each row execute function public.audit_row();

create table public.enquiry_notes (
  id uuid primary key default gen_random_uuid(),
  enquiry_id uuid not null references public.location_enquiries(id) on delete cascade,
  author_id uuid references auth.users(id) on delete set null,
  note text not null check (length(trim(note)) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index enquiry_notes_enquiry_idx on public.enquiry_notes (enquiry_id, created_at);

create table public.company_enquiries (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  email text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 254),
  subject text not null default '' check (length(subject) <= 160),
  message text not null check (length(trim(message)) between 1 and 5000),
  status text not null default 'new' check (status in ('new', 'reviewing', 'replied', 'closed')),
  created_at timestamptz not null default now()
);

create table public.customer_notifications (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('ticket_email', 'screening_announcement')),
  recipient_email text not null,
  recipient_name text not null default '',
  subject text not null,
  body text,
  payload jsonb not null default '{}'::jsonb,
  order_id uuid references public.ticket_orders(id) on delete cascade,
  enquiry_id uuid references public.location_enquiries(id) on delete cascade,
  campaign text,
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index customer_notifications_queue_idx on public.customer_notifications (status, created_at) where status in ('queued', 'failed');
create unique index customer_notifications_campaign_once_idx on public.customer_notifications (enquiry_id, campaign) where enquiry_id is not null and campaign is not null;
create unique index customer_notifications_ticket_once_idx on public.customer_notifications (order_id) where kind = 'ticket_email';

-- Worker hook for the e-mail sender (service role). Marks rows 'sending' and returns them.
create or replace function public.claim_notifications(p_limit integer default 20) returns setof public.customer_notifications
language sql security definer set search_path = public as $$
  update public.customer_notifications n set status = 'sending', attempts = n.attempts + 1
  where n.id in (
    select id from public.customer_notifications
    where status in ('queued', 'failed') and attempts < 5 order by created_at limit p_limit for update skip locked)
  returning n.*;
$$;
revoke all on function public.claim_notifications(integer) from public, anon, authenticated;
grant execute on function public.claim_notifications(integer) to service_role;

-- ---------------------------------------------------- enquiry management
create or replace function public.enquiry_demand() returns table (
  state text, city text, enquiries bigint, tickets_wanted bigint, consenting bigint, latest timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_permission('enquiries.manage') then raise exception 'Not allowed.'; end if;
  return query
    select min(e.state), min(e.city), count(*), sum(e.tickets_interested)::bigint,
           count(*) filter (where e.marketing_consent), max(e.created_at)
    from public.location_enquiries e
    group by lower(e.state), lower(e.city)
    order by count(*) desc, sum(e.tickets_interested) desc;
end;
$$;

-- Queue an announcement for people who asked for a location AND consented to updates.
create or replace function public.notify_enquiry_audience(
  p_state text, p_city text, p_film_id uuid, p_campaign text, p_subject text, p_body text
) returns integer language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  if not public.has_permission('enquiries.manage') then raise exception 'Not allowed.'; end if;
  if length(trim(coalesce(p_campaign, ''))) = 0 or length(trim(coalesce(p_subject, ''))) = 0 then
    raise exception 'A campaign name and subject are required.';
  end if;
  with ins as (
    insert into public.customer_notifications (kind, recipient_email, recipient_name, subject, body, enquiry_id, campaign)
    select 'screening_announcement', e.email, e.full_name, p_subject, p_body, e.id, p_campaign
    from public.location_enquiries e
    where e.marketing_consent and lower(e.state) = lower(p_state) and lower(e.city) = lower(p_city)
      and (p_film_id is null or e.film_id = p_film_id)
    on conflict do nothing returning 1)
  select count(*) into v_count from ins;
  return v_count;
end;
$$;

-- --------------------------------------------------------- customers (staff)
create or replace function public.admin_list_customers(p_search text default null, p_limit integer default 50, p_offset integer default 0)
returns table (email text, full_name text, phone text, registered boolean, orders bigint, tickets bigint,
               total_spent_kobo bigint, last_order_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_permission('customers.view') then raise exception 'Not allowed.'; end if;
  return query
    select lower(o.customer_email), (array_agg(o.customer_name order by o.created_at desc))[1],
           (array_agg(o.customer_phone order by o.created_at desc))[1],
           exists (select 1 from auth.users u where lower(u.email) = lower(o.customer_email)),
           count(*) filter (where o.status = 'paid'),
           coalesce(sum(o.quantity) filter (where o.status = 'paid'), 0)::bigint,
           coalesce(sum(o.subtotal_kobo) filter (where o.status = 'paid'), 0)::bigint,
           max(o.created_at)
    from public.ticket_orders o
    where p_search is null or o.customer_email ilike '%' || p_search || '%' or o.customer_name ilike '%' || p_search || '%'
    group by lower(o.customer_email)
    order by max(o.created_at) desc
    limit least(p_limit, 200) offset greatest(p_offset, 0);
end;
$$;

-- ------------------------------------------------------ dashboard overview
create or replace function public.admin_dashboard_stats() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_money boolean; v_result jsonb;
begin
  if not public.has_permission('dashboard.view') then raise exception 'Not allowed.'; end if;
  v_money := public.has_permission('orders.view');
  v_result := jsonb_build_object(
    'total_movies', (select count(*) from public.films),
    'published_movies', (select count(*) from public.films where is_published),
    'upcoming_movies', (select count(*) from public.films where is_published and release_date > current_date),
    'active_cinemas', (select count(*) from public.cinemas where is_active),
    'active_screenings', (select count(*) from public.screenings where status = 'published' and starts_at > now()),
    'tickets_remaining', (select coalesce(sum(capacity - sold_count - reserved_count), 0) from public.screenings where status = 'published' and starts_at > now()),
    'new_location_enquiries', (select count(*) from public.location_enquiries where status = 'new'),
    'total_location_enquiries', (select count(*) from public.location_enquiries)
  );
  if v_money then
    v_result := v_result || jsonb_build_object(
      'tickets_sold', (select count(*) from public.tickets where status in ('valid', 'used')),
      'revenue_kobo', (select coalesce(sum(subtotal_kobo), 0) from public.ticket_orders where status = 'paid'),
      'gross_collected_kobo', (select coalesce(sum(total_kobo), 0) from public.ticket_orders where status = 'paid'),
      'pending_payments', (select count(*) from public.ticket_orders where status = 'pending' and expires_at > now()),
      'completed_payments', (select count(*) from public.payments where status = 'success'),
      'refunds_needed', (select count(*) from public.ticket_orders where status = 'refund_required'),
      'recent_transactions', coalesce((select jsonb_agg(x) from (
          select p.reference, p.amount_kobo, p.channel, p.paid_at, o.customer_name
          from public.payments p join public.ticket_orders o on o.id = p.order_id
          where p.status = 'success' order by p.paid_at desc nulls last limit 8) x), '[]'::jsonb),
      'recent_purchases', coalesce((select jsonb_agg(x) from (
          select o.reference, o.customer_name, o.quantity, o.total_kobo, o.status, o.created_at, f.title as film
          from public.ticket_orders o join public.screenings s on s.id = o.screening_id join public.films f on f.id = s.film_id
          order by o.created_at desc limit 8) x), '[]'::jsonb),
      'sales_by_day', coalesce((select jsonb_agg(x order by x.day) from (
          select d.day::date as day, coalesce(sum(o.subtotal_kobo), 0) as revenue_kobo, coalesce(sum(o.quantity), 0) as tickets
          from generate_series(current_date - 29, current_date, interval '1 day') d(day)
          left join public.ticket_orders o on o.status = 'paid' and o.paid_at::date = d.day::date
          group by d.day) x), '[]'::jsonb)
    );
  end if;
  return v_result;
end;
$$;
revoke all on function public.enquiry_demand(), public.notify_enquiry_audience(text, text, uuid, text, text, text),
  public.admin_list_customers(text, integer, integer), public.admin_dashboard_stats() from public, anon;
grant execute on function public.enquiry_demand(), public.notify_enquiry_audience(text, text, uuid, text, text, text),
  public.admin_list_customers(text, integer, integer), public.admin_dashboard_stats() to authenticated, service_role;

-- ------------------------------------------------------------------ access
alter table public.location_enquiries enable row level security;
alter table public.enquiry_notes enable row level security;
alter table public.company_enquiries enable row level security;
alter table public.customer_notifications enable row level security;

create policy "Support staff manage location enquiries" on public.location_enquiries for select to authenticated
  using ((select public.has_permission('enquiries.manage')));
create policy "Support staff update location enquiries" on public.location_enquiries for update to authenticated
  using ((select public.has_permission('enquiries.manage'))) with check ((select public.has_permission('enquiries.manage')));
create policy "Support staff read notes" on public.enquiry_notes for select to authenticated
  using ((select public.has_permission('enquiries.manage')));
create policy "Support staff add notes" on public.enquiry_notes for insert to authenticated
  with check ((select public.has_permission('enquiries.manage')) and author_id = (select auth.uid()));
create policy "Support staff read contact messages" on public.company_enquiries for select to authenticated
  using ((select public.has_permission('enquiries.manage')));
create policy "Support staff update contact messages" on public.company_enquiries for update to authenticated
  using ((select public.has_permission('enquiries.manage'))) with check ((select public.has_permission('enquiries.manage')));
create policy "Staff read notifications" on public.customer_notifications for select to authenticated
  using ((select public.has_permission('orders.view')) or (select public.has_permission('enquiries.manage')));

revoke all on public.location_enquiries, public.enquiry_notes, public.company_enquiries, public.customer_notifications from anon, authenticated;
grant select, update on public.location_enquiries, public.company_enquiries to authenticated;
grant select, insert on public.enquiry_notes to authenticated;
grant select on public.customer_notifications to authenticated;
grant all on public.location_enquiries, public.enquiry_notes, public.company_enquiries, public.customer_notifications to service_role;
