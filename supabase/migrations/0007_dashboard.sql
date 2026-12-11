-- VEEDEA 0007: dashboard support, editable Journal, and tighter staff permissions. Run after 0006.

-- ------------------------------------------------------------ permissions
insert into public.role_permissions (role, permission) values
  ('owner', 'journal.manage'), ('super_admin', 'journal.manage'), ('movie_manager', 'journal.manage'),
  ('gate_staff', 'tickets.scan')
on conflict do nothing;

-- The owner can change what each role may do. The owner's own rights and staff management are fixed.
create policy "Owner grants permissions" on public.role_permissions for insert to authenticated
  with check ((select public.has_permission('staff.manage')) and role <> 'owner' and permission <> 'staff.manage');
create policy "Owner revokes permissions" on public.role_permissions for delete to authenticated
  using ((select public.has_permission('staff.manage')) and role <> 'owner' and permission <> 'staff.manage');
grant insert, delete on public.role_permissions to authenticated;

create or replace function public.staff_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('role', ur.role, 'permissions',
           coalesce((select jsonb_agg(rp.permission) from public.role_permissions rp where rp.role = ur.role), '[]'::jsonb))
  from public.user_roles ur where ur.user_id = auth.uid() and ur.is_active;
$$;

create or replace function public.staff_list() returns table (
  user_id uuid, email text, full_name text, role public.app_role, is_active boolean, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_permission('staff.manage') then raise exception 'Not allowed.'; end if;
  return query
    select ur.user_id, p.email, p.full_name, ur.role, ur.is_active, ur.created_at
    from public.user_roles ur left join public.profiles p on p.id = ur.user_id
    order by ur.created_at;
end;
$$;
revoke all on function public.staff_me(), public.staff_list() from public, anon;
grant execute on function public.staff_me(), public.staff_list() to authenticated, service_role;

-- ------------------------------------------------------------ staff reading
-- Orders, screenings and the scanner all need film titles, including films not (or no longer) published.
create policy "Any staff read all films" on public.films for select to authenticated
  using ((select public.staff_me()) is not null);
-- Support staff look up a customer's booking history.
create policy "Customer support reads orders" on public.ticket_orders for select to authenticated
  using ((select public.has_permission('customers.view')));

-- ------------------------------------------------- close direct-edit holes
-- Orders and tickets change only through the functions below: no hand-editing "paid" or "valid".
drop policy if exists "Ticket staff update orders" on public.ticket_orders;
drop policy if exists "Ticket staff update tickets" on public.tickets;
revoke update on public.ticket_orders, public.tickets from authenticated;

-- Door staff see their own scans; order staff see all of them.
drop policy if exists "Staff read scan log" on public.ticket_scans;
create policy "Staff read scan log" on public.ticket_scans for select to authenticated
  using ((select public.has_permission('orders.view'))
         or ((select public.has_permission('tickets.scan')) and scanned_by = (select auth.uid())));

-- Seat counters belong to the booking system, not to whoever is editing a screening.
create or replace function public.guard_seat_counters() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') and (
       (tg_op = 'INSERT' and (new.sold_count <> 0 or new.reserved_count <> 0)) or
       (tg_op = 'UPDATE' and (new.sold_count <> old.sold_count or new.reserved_count <> old.reserved_count))) then
    raise exception 'Seat counts are managed by the booking system.';
  end if;
  return new;
end;
$$;
create trigger screenings_guard_counters before insert or update on public.screenings
  for each row execute function public.guard_seat_counters();

-- Deactivating a cinema or unpublishing an event also takes its upcoming screenings off sale.
create or replace function public.unpublish_venue_screenings() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'cinemas' then
    if old.is_active and not new.is_active then
      update public.screenings set status = 'draft' where cinema_id = new.id and status = 'published' and starts_at > now();
    end if;
  elsif old.is_published and not new.is_published then
    update public.screenings set status = 'draft' where event_id = new.id and status = 'published' and starts_at > now();
  end if;
  return new;
end;
$$;
create trigger cinemas_unpublish_screenings after update on public.cinemas
  for each row execute function public.unpublish_venue_screenings();
create trigger events_unpublish_screenings after update on public.events
  for each row execute function public.unpublish_venue_screenings();

-- ------------------------------------------------------------ order actions
-- Records a refund (send the money back in Paystack first). Cancels the tickets and frees the seats.
create or replace function public.refund_order(p_order_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_screening uuid; o public.ticket_orders;
begin
  if not public.has_permission('tickets.manage') then raise exception 'Not allowed.'; end if;
  select screening_id into v_screening from public.ticket_orders where id = p_order_id;
  if v_screening is null then raise exception 'Order not found.'; end if;
  perform 1 from public.screenings where id = v_screening for update;
  select * into o from public.ticket_orders where id = p_order_id for update;
  if o.status = 'paid' then
    if exists (select 1 from public.tickets where order_id = o.id and status = 'used') then
      raise exception 'A ticket on this order has already been used at the door.';
    end if;
    update public.tickets set status = 'cancelled' where order_id = o.id;
    update public.screenings set sold_count = greatest(0, sold_count - o.quantity) where id = v_screening;
  elsif o.status <> 'refund_required' then
    raise exception 'Only paid orders can be refunded.';
  end if;
  update public.ticket_orders set status = 'refunded' where id = o.id;
  insert into public.admin_activity_logs (actor_id, actor_email, action, entity_type, entity_id, details)
  values (auth.uid(), (select email from public.profiles where id = auth.uid()), 'refund', 'ticket_orders', o.id::text,
          jsonb_build_object('label', o.reference));
end;
$$;

create or replace function public.resend_ticket_email(p_order_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.has_permission('tickets.manage') then raise exception 'Not allowed.'; end if;
  update public.customer_notifications set status = 'queued', attempts = 0, last_error = null
    where order_id = p_order_id and kind = 'ticket_email'
      and exists (select 1 from public.ticket_orders where id = p_order_id and status = 'paid');
  if not found then raise exception 'There is no ticket email for this order.'; end if;
end;
$$;

-- ---------------------------------------------------------------- scanner
create or replace function public.scanner_screenings() returns table (
  id uuid, film text, venue_name text, city text, starts_at timestamptz, sold bigint, admitted bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_permission('tickets.scan') then raise exception 'You are not allowed to scan tickets.'; end if;
  return query
    select s.id, f.title, s.venue_name, s.city, s.starts_at,
           (select count(*) from public.tickets t where t.screening_id = s.id and t.status <> 'cancelled'),
           (select count(*) from public.tickets t where t.screening_id = s.id and t.status = 'used')
    from public.screenings s join public.films f on f.id = s.film_id
    where s.status in ('published', 'closed') and s.starts_at > now() - interval '24 hours'
    order by s.starts_at limit 100;
end;
$$;
revoke all on function public.refund_order(uuid), public.resend_ticket_email(uuid), public.scanner_screenings() from public, anon;
grant execute on function public.refund_order(uuid), public.resend_ticket_email(uuid), public.scanner_screenings() to authenticated, service_role;

create or replace function public.validate_ticket(p_code text, p_screening_id uuid default null, p_mark_used boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  t public.tickets; o public.ticket_orders; s public.screenings; f public.films;
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
  v_result text; v_reason text; v_used timestamptz;
begin
  if not public.has_permission('tickets.scan') then raise exception 'You are not allowed to scan tickets.'; end if;

  -- The QR carries the secret code; door staff may also type the short reference printed on the ticket.
  select * into t from public.tickets where code = v_code or short_ref = v_code for update;
  if not found then
    insert into public.ticket_scans (code_scanned, screening_context, result, reason, scanned_by)
    values (left(v_code, 64), p_screening_id, 'invalid', 'unknown_code', auth.uid());
    return jsonb_build_object('result', 'invalid', 'reason', 'unknown_code');
  end if;
  select * into o from public.ticket_orders where id = t.order_id;
  select * into s from public.screenings where id = t.screening_id;
  select * into f from public.films where id = s.film_id;

  if o.status <> 'paid' then v_result := 'invalid'; v_reason := 'payment_not_confirmed';
  elsif p_screening_id is not null and p_screening_id <> t.screening_id then v_result := 'invalid'; v_reason := 'wrong_screening';
  elsif t.status = 'cancelled' or s.status = 'cancelled' then v_result := 'cancelled';
  elsif t.status = 'used' then v_result := 'used'; v_used := t.used_at;
  elsif s.starts_at + interval '24 hours' < now() then v_result := 'expired';
  else v_result := 'valid';
  end if;

  if v_result = 'valid' and p_mark_used then
    update public.tickets set status = 'used', used_at = now(), used_by = auth.uid() where id = t.id and status = 'valid';
  end if;
  insert into public.ticket_scans (ticket_id, code_scanned, screening_context, result, reason, scanned_by)
  values (t.id, left(v_code, 64), p_screening_id, case when v_result = 'valid' and not p_mark_used then 'checked' else v_result end, v_reason, auth.uid());

  return jsonb_build_object('result', v_result, 'reason', v_reason, 'used_at', v_used,
    'ticket', jsonb_build_object('short_ref', t.short_ref, 'seat_number', t.seat_number, 'holder_name', t.holder_name),
    'film', f.title, 'venue', s.venue_name, 'city', s.city, 'starts_at', s.starts_at);
end;
$$;


-- ------------------------------------------------- customer list (bug fix)
create or replace function public.admin_list_customers(p_search text default null, p_limit integer default 50, p_offset integer default 0)
returns table (email text, full_name text, phone text, registered boolean, orders bigint, tickets bigint,
               total_spent_kobo bigint, last_order_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_permission('customers.view') then raise exception 'Not allowed.'; end if;
  return query
    with grouped as (
      select lower(o.customer_email) as g_email,
             (array_agg(o.customer_name order by o.created_at desc))[1] as g_name,
             (array_agg(o.customer_phone order by o.created_at desc))[1] as g_phone,
             count(*) filter (where o.status = 'paid') as g_orders,
             coalesce(sum(o.quantity) filter (where o.status = 'paid'), 0)::bigint as g_tickets,
             coalesce(sum(o.subtotal_kobo) filter (where o.status = 'paid'), 0)::bigint as g_spent,
             max(o.created_at) as g_last
      from public.ticket_orders o
      where p_search is null or o.customer_email ilike '%' || p_search || '%' or o.customer_name ilike '%' || p_search || '%'
      group by lower(o.customer_email))
    select g.g_email, g.g_name, g.g_phone,
           exists (select 1 from auth.users u where lower(u.email) = g.g_email),
           g.g_orders, g.g_tickets, g.g_spent, g.g_last
    from grouped g order by g.g_last desc
    limit least(p_limit, 200) offset greatest(p_offset, 0);
end;
$$;

-- ---------------------------------------------------------------- journal
create table public.journal_articles (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title text not null check (length(trim(title)) between 1 and 160),
  category text not null default '' check (length(category) <= 60),
  description text not null default '' check (length(description) <= 400),
  body text not null default '' check (length(body) <= 20000),
  image_url text,
  image_path text,
  alt_text text not null default '',
  is_published boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger journal_updated_at before update on public.journal_articles for each row execute function public.set_updated_at();
create trigger audit_journal after insert or update or delete on public.journal_articles for each row execute function public.audit_row();
alter table public.journal_articles enable row level security;
create policy "Public reads published articles" on public.journal_articles for select to anon, authenticated using (is_published);
create policy "Staff manage articles" on public.journal_articles for all to authenticated
  using ((select public.has_permission('journal.manage'))) with check ((select public.has_permission('journal.manage')));
revoke all on public.journal_articles from anon, authenticated;
grant select on public.journal_articles to anon;
grant select, insert, update, delete on public.journal_articles to authenticated;
grant all on public.journal_articles to service_role;

create or replace function public.can_upload_media() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_permission('media.manage') or public.has_permission('movies.manage') or public.has_permission('journal.manage')
      or public.has_permission('cinemas.manage') or public.has_permission('events.manage');
$$;

insert into public.journal_articles (slug, title, category, description, body, image_url, image_path, alt_text, is_published, sort_order)
select 'from-an-idea-to-the-big-screen', 'From an idea to the big screen', 'Behind the scenes', 'Inside the creative process: the people, passion, and craft that bring a story to life.', 'Every film starts with a question. A character we cannot forget, a place that feels alive, or a moment worth holding on to. From the first draft to the final edit, filmmaking is an act of collaboration. Writers shape the story, directors find its rhythm, and the crew transforms imagination into something an audience can feel. This journal celebrates that process — and the people behind every frame.', m.image_url, m.image_path, m.alt_text, true, 1
from public.website_media m where m.slot = 'journal_1' on conflict (slug) do nothing;
insert into public.journal_articles (slug, title, category, description, body, image_url, image_path, alt_text, is_published, sort_order)
select 'the-magic-of-a-shared-movie-night', 'The magic of a shared movie night', 'The cinema experience', 'Some stories deserve a bigger screen. Rediscover the feeling of cinema, together.', 'The lights go down, the room grows quiet, and for a little while, everyone shares the same world. Cinema brings us together in a way few experiences can. The laughter, the silence, the moment nobody sees coming: they feel different when they are shared. Explore our collection, find a story that speaks to you, and make time for a movie night.', m.image_url, m.image_path, m.alt_text, true, 2
from public.website_media m where m.slot = 'journal_2' on conflict (slug) do nothing;
insert into public.journal_articles (slug, title, category, description, body, image_url, image_path, alt_text, is_published, sort_order)
select 'a-new-generation-of-african-stories', 'A new generation of African stories', 'In focus', 'Fresh perspectives, fearless voices, and stories rooted in the world around us.', 'African cinema holds a world of perspectives. Across cities and communities, storytellers are creating work that is personal, imaginative, and unmistakably their own. We are drawn to films that look closely at everyday life while reaching for something universal. Through drama, suspense, and adventure, these stories invite us to see familiar places in a new light.', m.image_url, m.image_path, m.alt_text, true, 3
from public.website_media m where m.slot = 'journal_3' on conflict (slug) do nothing;
delete from public.website_media where slot like 'journal\_%';
