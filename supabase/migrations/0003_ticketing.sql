-- VEEDEA 0003: screenings, reservations, orders, payments, tickets, scanning.
-- Money is stored in kobo (NGN x 100). Screening prices are set in whole naira by staff.
-- Lock order everywhere: screening row first, then order row (prevents deadlocks).

create type public.screening_type as enum ('partner_cinema', 'veedea_event');
create type public.screening_status as enum ('draft', 'published', 'cancelled', 'closed');
create type public.order_status as enum ('pending', 'paid', 'cancelled', 'expired', 'refund_required', 'refunded');
create type public.ticket_status as enum ('valid', 'used', 'cancelled');

-- --------------------------------------------------------------- screenings
create table public.screenings (
  id uuid primary key default gen_random_uuid(),
  film_id uuid not null references public.films(id) on delete restrict,
  screening_type public.screening_type not null,
  cinema_id uuid references public.cinemas(id) on delete restrict,
  event_id uuid references public.events(id) on delete restrict,
  -- Snapshot of the venue, filled by trigger from the cinema/event.
  venue_name text not null default '',
  address text not null default '',
  city text not null default '',
  state text not null default '',
  screening_date date not null,
  screening_time time not null,
  starts_at timestamptz not null default now(),
  ticket_price_ngn integer not null check (ticket_price_ngn > 0 and ticket_price_ngn <= 10000000),
  promo_price_ngn integer check (promo_price_ngn is null or promo_price_ngn > 0),
  promo_ends_at timestamptz,
  capacity integer not null check (capacity > 0 and capacity <= 100000),
  reserved_count integer not null default 0,
  sold_count integer not null default 0,
  status public.screening_status not null default 'draft',
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint screenings_venue_matches_type check (
    (screening_type = 'partner_cinema' and cinema_id is not null and event_id is null)
    or (screening_type = 'veedea_event' and event_id is not null and cinema_id is null)
  ),
  constraint screenings_promo_lower check (promo_price_ngn is null or promo_price_ngn < ticket_price_ngn),
  constraint screenings_inventory check (reserved_count >= 0 and sold_count >= 0 and reserved_count + sold_count <= capacity)
);
create index screenings_film_idx on public.screenings (film_id, starts_at);
create index screenings_location_idx on public.screenings (lower(state), lower(city), starts_at) where status = 'published';
create unique index screenings_no_duplicates_idx on public.screenings (film_id, coalesce(cinema_id, event_id), starts_at) where status <> 'cancelled';

create or replace function public.screenings_prepare() returns trigger
language plpgsql set search_path = public as $$
declare c public.cinemas; e public.events;
begin
  if new.screening_type = 'partner_cinema' and new.cinema_id is not null then
    select * into c from public.cinemas where id = new.cinema_id;
    new.venue_name := c.name; new.address := c.address; new.city := c.city; new.state := c.state;
  elsif new.screening_type = 'veedea_event' and new.event_id is not null then
    select * into e from public.events where id = new.event_id;
    new.venue_name := e.venue_name; new.address := e.address; new.city := e.city; new.state := e.state;
  end if;
  -- Screenings are scheduled in West Africa Time (UTC+1, no daylight saving).
  new.starts_at := timezone('UTC', (new.screening_date + new.screening_time) - interval '1 hour');
  return new;
end;
$$;
create trigger screenings_prepare before insert or update on public.screenings
  for each row execute function public.screenings_prepare();
create trigger screenings_updated_at before update on public.screenings for each row execute function public.set_updated_at();
create trigger audit_screenings after insert or update or delete on public.screenings for each row execute function public.audit_row();

create or replace function public.screening_unit_price_ngn(s public.screenings) returns integer
language sql stable as $$
  select case when s.promo_price_ngn is not null and (s.promo_ends_at is null or s.promo_ends_at > now())
              then s.promo_price_ngn else s.ticket_price_ngn end;
$$;

-- ---------------------------------------------------------------- orders
create table public.ticket_orders (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  access_token_hash text not null unique,
  screening_id uuid not null references public.screenings(id) on delete restrict,
  user_id uuid references auth.users(id) on delete set null,
  customer_name text not null check (length(trim(customer_name)) between 2 and 120),
  customer_email text not null check (customer_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(customer_email) <= 254),
  customer_phone text not null check (length(trim(customer_phone)) between 7 and 24),
  quantity integer not null check (quantity between 1 and 8),
  unit_price_kobo bigint not null check (unit_price_kobo > 0),
  subtotal_kobo bigint not null,
  fee_kobo bigint not null check (fee_kobo >= 0),
  total_kobo bigint not null,
  currency text not null default 'NGN' check (currency = 'NGN'),
  status public.order_status not null default 'pending',
  marketing_consent boolean not null default false,
  paystack_access_code text,
  expires_at timestamptz not null,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ticket_orders_amounts check (subtotal_kobo = unit_price_kobo * quantity and total_kobo = subtotal_kobo + fee_kobo)
);
create index ticket_orders_screening_idx on public.ticket_orders (screening_id, status);
create index ticket_orders_email_idx on public.ticket_orders (lower(customer_email));
create index ticket_orders_user_idx on public.ticket_orders (user_id) where user_id is not null;
create index ticket_orders_created_idx on public.ticket_orders (created_at desc);
create trigger ticket_orders_updated_at before update on public.ticket_orders for each row execute function public.set_updated_at();

create table public.ticket_reservations (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.ticket_orders(id) on delete cascade,
  screening_id uuid not null references public.screenings(id) on delete restrict,
  quantity integer not null check (quantity > 0),
  status text not null default 'active' check (status in ('active', 'converted', 'released', 'expired')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index ticket_reservations_expiry_idx on public.ticket_reservations (expires_at) where status = 'active';

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.ticket_orders(id) on delete restrict,
  provider text not null default 'paystack',
  reference text not null unique,
  provider_transaction_id text unique,
  amount_kobo bigint not null,
  currency text not null,
  status text not null check (status in ('success', 'failed', 'reversed')),
  channel text,
  paid_at timestamptz,
  verified_at timestamptz not null default now(),
  raw jsonb not null default '{}'::jsonb
);
create index payments_order_idx on public.payments (order_id);

create table public.payment_webhook_events (
  id bigint generated always as identity primary key,
  dedupe_key text not null unique,
  event text not null,
  reference text,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  outcome text
);

create table public.tickets (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.ticket_orders(id) on delete restrict,
  screening_id uuid not null references public.screenings(id) on delete restrict,
  seat_number integer not null check (seat_number > 0),
  code text not null unique,       -- secret value carried in the QR code (96-bit random)
  short_ref text not null unique,  -- human-readable reference printed on the ticket
  holder_name text not null,
  status public.ticket_status not null default 'valid',
  used_at timestamptz,
  used_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (order_id, seat_number)
);
create index tickets_screening_idx on public.tickets (screening_id, status);

create table public.ticket_scans (
  id bigint generated always as identity primary key,
  ticket_id uuid references public.tickets(id) on delete set null,
  code_scanned text not null,
  screening_context uuid,
  result text not null,
  reason text,
  scanned_by uuid,
  scanned_at timestamptz not null default now()
);
create index ticket_scans_time_idx on public.ticket_scans (scanned_at desc);

-- ----------------------------------------------------------- price + fees
-- Customer pays Paystack's fee: 1.5% + NGN 100 (NGN 100 waived under NGN 2,500, fee capped at NGN 2,000).
-- The total is grossed up so that, after Paystack deducts its fee, Veedea receives the full ticket price.
create or replace function public.customer_fee_kobo(p_subtotal_kobo bigint) returns bigint
language plpgsql immutable as $$
declare
  v_gross bigint;
begin
  v_gross := ceil(p_subtotal_kobo / 0.985);
  if v_gross < 250000 then
    return v_gross - p_subtotal_kobo;
  end if;
  v_gross := ceil((p_subtotal_kobo + 10000) / 0.985);
  return least(v_gross - p_subtotal_kobo, 200000);
end;
$$;

-- --------------------------------------------------------- reservations
create or replace function public.release_expired_reservations(p_screening_id uuid default null) returns integer
language plpgsql security definer set search_path = public as $$
declare r record; v_count integer := 0;
begin
  for r in
    select id, screening_id from public.ticket_reservations
    where status = 'active' and expires_at <= now() and (p_screening_id is null or screening_id = p_screening_id)
    order by screening_id, id
  loop
    perform 1 from public.screenings where id = r.screening_id for update;
    update public.ticket_reservations set status = 'expired', resolved_at = now()
      where id = r.id and status = 'active' and expires_at <= now();
    if found then
      update public.screenings s set reserved_count = greatest(0, s.reserved_count - tr.quantity)
        from public.ticket_reservations tr where tr.id = r.id and s.id = r.screening_id;
      update public.ticket_orders o set status = 'expired'
        from public.ticket_reservations tr where tr.id = r.id and o.id = tr.order_id and o.status = 'pending';
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;

create or replace function public.reserve_tickets(
  p_screening_id uuid, p_quantity integer, p_name text, p_email text, p_phone text,
  p_user_id uuid, p_token_hash text, p_marketing boolean, p_hold_minutes integer default 15
) returns table (order_id uuid, reference text, unit_price_kobo bigint, subtotal_kobo bigint, fee_kobo bigint,
                 total_kobo bigint, expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  s public.screenings;
  v_unit bigint; v_sub bigint; v_fee bigint; v_ref text; v_order uuid; v_exp timestamptz;
begin
  if p_quantity is null or p_quantity < 1 or p_quantity > 8 then raise exception 'Choose between 1 and 8 tickets.'; end if;
  select * into s from public.screenings where id = p_screening_id for update;
  if not found then raise exception 'This screening could not be found.'; end if;
  if not exists (select 1 from public.films where id = s.film_id and is_published) then
    raise exception 'This screening is not available.';
  end if;
  if s.status <> 'published' or s.starts_at <= now() then raise exception 'This screening is no longer on sale.'; end if;
  perform public.release_expired_reservations(s.id);
  select * into s from public.screenings where id = p_screening_id;
  if s.capacity - s.sold_count - s.reserved_count < p_quantity then
    raise exception 'Not enough tickets left for this screening.';
  end if;

  v_unit := public.screening_unit_price_ngn(s)::bigint * 100;
  v_sub := v_unit * p_quantity;
  v_fee := public.customer_fee_kobo(v_sub);
  v_ref := 'VD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 14));
  v_exp := now() + make_interval(mins => p_hold_minutes);

  insert into public.ticket_orders (reference, access_token_hash, screening_id, user_id, customer_name, customer_email,
    customer_phone, quantity, unit_price_kobo, subtotal_kobo, fee_kobo, total_kobo, marketing_consent, expires_at)
  values (v_ref, p_token_hash, s.id, p_user_id, trim(p_name), lower(trim(p_email)), trim(p_phone), p_quantity,
    v_unit, v_sub, v_fee, v_sub + v_fee, coalesce(p_marketing, false), v_exp)
  returning id into v_order;

  insert into public.ticket_reservations (order_id, screening_id, quantity, expires_at)
  values (v_order, s.id, p_quantity, v_exp);
  update public.screenings set reserved_count = reserved_count + p_quantity where id = s.id;

  return query select v_order, v_ref, v_unit, v_sub, v_fee, v_sub + v_fee, v_exp;
end;
$$;

-- Customer closed the checkout or payment failed: free the seats now.
create or replace function public.cancel_pending_order(p_reference text) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_screening uuid; v_order public.ticket_orders;
begin
  select screening_id into v_screening from public.ticket_orders where reference = p_reference;
  if v_screening is null then return false; end if;
  perform 1 from public.screenings where id = v_screening for update;
  select * into v_order from public.ticket_orders where reference = p_reference for update;
  if v_order.status <> 'pending' then return false; end if;
  update public.ticket_reservations set status = 'released', resolved_at = now()
    where order_id = v_order.id and status = 'active';
  if found then
    update public.screenings set reserved_count = greatest(0, reserved_count - v_order.quantity) where id = v_screening;
  end if;
  update public.ticket_orders set status = 'cancelled' where id = v_order.id;
  return true;
end;
$$;

-- --------------------------------------------------- payment confirmation
-- Called only after the server has verified the transaction with Paystack.
-- Idempotent: repeated calls (webhook + redirect + retries) never create a second set of tickets.
create or replace function public.confirm_payment(
  p_reference text, p_provider_tx_id text, p_amount_kobo bigint, p_currency text,
  p_channel text, p_paid_at timestamptz, p_raw jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_screening uuid; o public.ticket_orders; s public.screenings; i integer; v_code text; v_ref text;
  v_chars constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_hex text; v_n integer; v_tries integer;
begin
  select screening_id into v_screening from public.ticket_orders where reference = p_reference;
  if v_screening is null then return jsonb_build_object('state', 'unknown_reference'); end if;
  select * into s from public.screenings where id = v_screening for update;
  select * into o from public.ticket_orders where reference = p_reference for update;

  if o.status = 'paid' then return jsonb_build_object('state', 'already_paid', 'order_id', o.id); end if;
  if p_currency is distinct from 'NGN' or p_amount_kobo is distinct from o.total_kobo then
    return jsonb_build_object('state', 'mismatch', 'expected', o.total_kobo, 'received', p_amount_kobo);
  end if;

  if o.status = 'pending' then
    update public.ticket_reservations set status = 'converted', resolved_at = now()
      where order_id = o.id and status = 'active';
    if found then
      update public.screenings set reserved_count = greatest(0, reserved_count - o.quantity),
        sold_count = sold_count + o.quantity where id = s.id;
    else
      -- Reservation lapsed in the same instant; try to take the seats directly.
      if s.status = 'published' and s.capacity - s.sold_count - s.reserved_count >= o.quantity then
        update public.screenings set sold_count = sold_count + o.quantity where id = s.id;
      else
        o.status := 'refund_required';
      end if;
    end if;
  elsif o.status in ('expired', 'cancelled') then
    if s.status = 'published' and s.capacity - s.sold_count - s.reserved_count >= o.quantity then
      update public.screenings set sold_count = sold_count + o.quantity where id = s.id;
      update public.ticket_reservations set status = 'converted', resolved_at = coalesce(resolved_at, now()) where order_id = o.id;
    else
      o.status := 'refund_required';
    end if;
  else
    return jsonb_build_object('state', 'not_payable', 'status', o.status);
  end if;

  insert into public.payments (order_id, reference, provider_transaction_id, amount_kobo, currency, status, channel, paid_at, raw)
  values (o.id, p_reference, p_provider_tx_id, p_amount_kobo, p_currency, 'success', p_channel, coalesce(p_paid_at, now()), coalesce(p_raw, '{}'::jsonb))
  on conflict (reference) do nothing;

  if o.status = 'refund_required' then
    update public.ticket_orders set status = 'refund_required', paid_at = coalesce(p_paid_at, now()) where id = o.id;
    return jsonb_build_object('state', 'refund_required', 'order_id', o.id);
  end if;

  update public.ticket_orders set status = 'paid', paid_at = coalesce(p_paid_at, now()) where id = o.id;

  for i in 1..o.quantity loop
    v_tries := 0;
    loop
      v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 24));
      v_hex := replace(gen_random_uuid()::text, '-', '');
      v_ref := '';
      for v_n in 0..7 loop
        v_ref := v_ref || substr(v_chars, (('x' || substr(v_hex, v_n * 2 + 1, 2))::bit(8)::int % 31) + 1, 1);
      end loop;
      v_ref := 'VT-' || v_ref;
      begin
        insert into public.tickets (order_id, screening_id, seat_number, code, short_ref, holder_name)
        values (o.id, s.id, i, v_code, v_ref, o.customer_name);
        exit;
      exception when unique_violation then
        v_tries := v_tries + 1;
        if v_tries > 5 then raise; end if;
      end;
    end loop;
  end loop;

  insert into public.customer_notifications (kind, recipient_email, recipient_name, subject, order_id, payload)
  values ('ticket_email', o.customer_email, o.customer_name,
          'Your Veedea tickets (' || o.reference || ')', o.id, jsonb_build_object('reference', o.reference));

  return jsonb_build_object('state', 'paid', 'order_id', o.id);
end;
$$;

-- Webhook de-duplication. Returns true when this event still needs processing.
create or replace function public.begin_webhook_event(p_key text, p_event text, p_reference text) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_done timestamptz;
begin
  insert into public.payment_webhook_events (dedupe_key, event, reference) values (p_key, p_event, p_reference)
  on conflict (dedupe_key) do nothing;
  select processed_at into v_done from public.payment_webhook_events where dedupe_key = p_key for update;
  return v_done is null;
end;
$$;
create or replace function public.finish_webhook_event(p_key text, p_outcome text) returns void
language sql security definer set search_path = public as $$
  update public.payment_webhook_events set processed_at = now(), outcome = p_outcome where dedupe_key = p_key;
$$;

-- ----------------------------------------------- guest + customer retrieval
create or replace function public.order_bundle(p_order_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'order', jsonb_build_object('id', o.id, 'reference', o.reference, 'status', o.status, 'quantity', o.quantity,
      'customer_name', o.customer_name, 'customer_email', o.customer_email, 'subtotal_kobo', o.subtotal_kobo,
      'fee_kobo', o.fee_kobo, 'total_kobo', o.total_kobo, 'paid_at', o.paid_at, 'expires_at', o.expires_at),
    'screening', jsonb_build_object('id', s.id, 'venue_name', s.venue_name, 'address', s.address, 'city', s.city,
      'state', s.state, 'starts_at', s.starts_at, 'screening_date', s.screening_date, 'screening_time', s.screening_time, 'status', s.status),
    'film', jsonb_build_object('id', f.id, 'title', f.title, 'slug', f.slug, 'poster_url', f.poster_url, 'age_rating', f.age_rating),
    'tickets', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'seat_number', t.seat_number, 'code', t.code,
        'short_ref', t.short_ref, 'status', t.status, 'used_at', t.used_at) order by t.seat_number)
      from public.tickets t where t.order_id = o.id), '[]'::jsonb)
  )
  from public.ticket_orders o
  join public.screenings s on s.id = o.screening_id
  join public.films f on f.id = s.film_id
  where o.id = p_order_id;
$$;

create or replace function public.get_order_by_token(p_reference text, p_token_hash text) returns jsonb
language sql stable security definer set search_path = public as $$
  select public.order_bundle(o.id) from public.ticket_orders o
  where o.reference = p_reference and o.access_token_hash = p_token_hash;
$$;

create or replace function public.get_order_by_reference_email(p_reference text, p_email text) returns jsonb
language sql stable security definer set search_path = public as $$
  select public.order_bundle(o.id) from public.ticket_orders o
  where o.reference = upper(trim(p_reference)) and o.customer_email = lower(trim(p_email));
$$;

-- ------------------------------------------------------------- scanning
create or replace function public.validate_ticket(p_code text, p_screening_id uuid default null, p_mark_used boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  t public.tickets; o public.ticket_orders; s public.screenings; f public.films;
  v_code text := upper(trim(coalesce(p_code, '')));
  v_result text; v_reason text; v_used timestamptz;
begin
  if not public.has_permission('tickets.scan') then raise exception 'You are not allowed to scan tickets.'; end if;

  select * into t from public.tickets where code = v_code for update;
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

-- ------------------------------------------------------------------ access
alter table public.screenings enable row level security;
alter table public.ticket_orders enable row level security;
alter table public.ticket_reservations enable row level security;
alter table public.payments enable row level security;
alter table public.payment_webhook_events enable row level security;
alter table public.tickets enable row level security;
alter table public.ticket_scans enable row level security;

create policy "Public reads published screenings" on public.screenings for select to anon, authenticated
  using (status = 'published' and starts_at > now());
create policy "Staff read all screenings" on public.screenings for select to authenticated
  using ((select public.has_permission('screenings.manage')) or (select public.has_permission('orders.view')));
create policy "Staff create screenings" on public.screenings for insert to authenticated
  with check ((select public.has_permission('screenings.manage')));
create policy "Staff edit screenings" on public.screenings for update to authenticated
  using ((select public.has_permission('screenings.manage'))) with check ((select public.has_permission('screenings.manage')));
create policy "Staff delete screenings" on public.screenings for delete to authenticated
  using ((select public.has_permission('screenings.manage')));

create policy "Customers read own orders; staff read all" on public.ticket_orders for select to authenticated
  using (user_id = (select auth.uid()) or lower(customer_email) = lower(coalesce((select auth.jwt()) ->> 'email', ''))
         or (select public.has_permission('orders.view')));
create policy "Ticket staff update orders" on public.ticket_orders for update to authenticated
  using ((select public.has_permission('tickets.manage'))) with check ((select public.has_permission('tickets.manage')));

create policy "Staff read reservations" on public.ticket_reservations for select to authenticated
  using ((select public.has_permission('orders.view')));
create policy "Staff read payments" on public.payments for select to authenticated
  using ((select public.has_permission('orders.view')));

create policy "Customers read own tickets; staff read all" on public.tickets for select to authenticated
  using (exists (select 1 from public.ticket_orders o where o.id = order_id
         and (o.user_id = (select auth.uid()) or lower(o.customer_email) = lower(coalesce((select auth.jwt()) ->> 'email', '')))
        ) or (select public.has_permission('orders.view')));
create policy "Ticket staff update tickets" on public.tickets for update to authenticated
  using ((select public.has_permission('tickets.manage'))) with check ((select public.has_permission('tickets.manage')));
create policy "Staff read scan log" on public.ticket_scans for select to authenticated
  using ((select public.has_permission('tickets.scan')) or (select public.has_permission('orders.view')));

revoke all on public.screenings, public.ticket_orders, public.ticket_reservations, public.payments,
  public.payment_webhook_events, public.tickets, public.ticket_scans from anon, authenticated;
grant select on public.screenings to anon;
grant select, insert, update, delete on public.screenings to authenticated;
grant select, update on public.ticket_orders, public.tickets to authenticated;
grant select on public.ticket_reservations, public.payments, public.ticket_scans to authenticated;
grant all on public.screenings, public.ticket_orders, public.ticket_reservations, public.payments,
  public.payment_webhook_events, public.tickets, public.ticket_scans to service_role;

-- Money- and inventory-changing functions are for the server (service role) only.
revoke all on function public.release_expired_reservations(uuid), public.reserve_tickets(uuid, integer, text, text, text, uuid, text, boolean, integer),
  public.cancel_pending_order(text), public.confirm_payment(text, text, bigint, text, text, timestamptz, jsonb),
  public.begin_webhook_event(text, text, text), public.finish_webhook_event(text, text),
  public.order_bundle(uuid), public.get_order_by_token(text, text), public.get_order_by_reference_email(text, text)
  from public, anon, authenticated;
grant execute on function public.release_expired_reservations(uuid), public.reserve_tickets(uuid, integer, text, text, text, uuid, text, boolean, integer),
  public.cancel_pending_order(text), public.confirm_payment(text, text, bigint, text, text, timestamptz, jsonb),
  public.begin_webhook_event(text, text, text), public.finish_webhook_event(text, text),
  public.order_bundle(uuid), public.get_order_by_token(text, text), public.get_order_by_reference_email(text, text)
  to service_role;
-- Scanning is available to signed-in staff; the function itself checks the permission.
revoke all on function public.validate_ticket(text, uuid, boolean) from public, anon;
grant execute on function public.validate_ticket(text, uuid, boolean) to authenticated, service_role;
grant execute on function public.customer_fee_kobo(bigint), public.screening_unit_price_ngn(public.screenings) to anon, authenticated, service_role;
