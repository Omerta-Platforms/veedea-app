-- VEEDEA 0008: VIP tickets.
-- A screening can offer VIP seats with their own price, limit and perks. One order may mix Regular and VIP.
-- "capacity", "reserved_count" and "sold_count" keep meaning Regular seats; VIP seats are counted separately.
-- Run this once in the Supabase SQL editor BEFORE deploying the matching website and dashboard code.
begin;

alter table public.screenings
  add column vip_price_ngn integer check (vip_price_ngn is null or (vip_price_ngn > 0 and vip_price_ngn <= 10000000)),
  add column vip_capacity integer not null default 0 check (vip_capacity between 0 and 100000),
  add column vip_reserved_count integer not null default 0,
  add column vip_sold_count integer not null default 0,
  add column vip_perks text check (vip_perks is null or length(vip_perks) <= 600),
  add constraint screenings_vip_priced check (vip_capacity = 0 or vip_price_ngn is not null),
  add constraint screenings_vip_inventory check (vip_reserved_count >= 0 and vip_sold_count >= 0 and vip_reserved_count + vip_sold_count <= vip_capacity);

-- "quantity" stays the total number of tickets on the order.
alter table public.ticket_orders
  add column vip_quantity integer not null default 0,
  add column vip_unit_price_kobo bigint not null default 0 check (vip_unit_price_kobo >= 0),
  drop constraint ticket_orders_amounts,
  add constraint ticket_orders_vip_quantity check (vip_quantity >= 0 and vip_quantity <= quantity),
  add constraint ticket_orders_amounts check (
    subtotal_kobo = unit_price_kobo * (quantity - vip_quantity) + vip_unit_price_kobo * vip_quantity
    and total_kobo = subtotal_kobo + fee_kobo);

alter table public.ticket_reservations
  add column vip_quantity integer not null default 0,
  add constraint ticket_reservations_vip_quantity check (vip_quantity >= 0 and vip_quantity <= quantity);

alter table public.tickets add column tier text not null default 'regular' check (tier in ('regular', 'vip'));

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
      update public.screenings s set reserved_count = greatest(0, s.reserved_count - (tr.quantity - tr.vip_quantity)),
          vip_reserved_count = greatest(0, s.vip_reserved_count - tr.vip_quantity)
        from public.ticket_reservations tr where tr.id = r.id and s.id = r.screening_id;
      update public.ticket_orders o set status = 'expired'
        from public.ticket_reservations tr where tr.id = r.id and o.id = tr.order_id and o.status = 'pending';
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;

drop function public.reserve_tickets(uuid, integer, text, text, text, uuid, text, boolean, integer);
create or replace function public.reserve_tickets(
  p_screening_id uuid, p_quantity integer, p_name text, p_email text, p_phone text,
  p_user_id uuid, p_token_hash text, p_marketing boolean, p_hold_minutes integer default 15, p_vip_quantity integer default 0
) returns table (order_id uuid, reference text, unit_price_kobo bigint, subtotal_kobo bigint, fee_kobo bigint,
                 total_kobo bigint, expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  s public.screenings;
  v_unit bigint; v_vip_unit bigint := 0; v_total integer; v_sub bigint; v_fee bigint; v_ref text; v_order uuid; v_exp timestamptz;
begin
  v_total := coalesce(p_quantity, 0) + coalesce(p_vip_quantity, 0);
  if p_quantity is null or p_vip_quantity is null or p_quantity < 0 or p_vip_quantity < 0 or v_total < 1 or v_total > 8 then
    raise exception 'Choose between 1 and 8 tickets.';
  end if;
  select * into s from public.screenings where id = p_screening_id for update;
  if not found then raise exception 'This screening could not be found.'; end if;
  if not exists (select 1 from public.films where id = s.film_id and is_published) then
    raise exception 'This screening is not available.';
  end if;
  if s.status <> 'published' or s.starts_at <= now() then raise exception 'This screening is no longer on sale.'; end if;
  perform public.release_expired_reservations(s.id);
  select * into s from public.screenings where id = p_screening_id;
  if p_vip_quantity > 0 and s.vip_capacity = 0 then raise exception 'VIP tickets are not available for this screening.'; end if;
  if s.capacity - s.sold_count - s.reserved_count < p_quantity then
    raise exception 'Not enough tickets left for this screening.';
  end if;
  if s.vip_capacity - s.vip_sold_count - s.vip_reserved_count < p_vip_quantity then
    raise exception 'Not enough VIP tickets left for this screening.';
  end if;

  v_unit := public.screening_unit_price_ngn(s)::bigint * 100;
  if p_vip_quantity > 0 then v_vip_unit := s.vip_price_ngn::bigint * 100; end if;
  v_sub := v_unit * p_quantity + v_vip_unit * p_vip_quantity;
  v_fee := public.customer_fee_kobo(v_sub);
  v_ref := 'VD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 14));
  v_exp := now() + make_interval(mins => p_hold_minutes);

  insert into public.ticket_orders (reference, access_token_hash, screening_id, user_id, customer_name, customer_email,
    customer_phone, quantity, vip_quantity, unit_price_kobo, vip_unit_price_kobo, subtotal_kobo, fee_kobo, total_kobo, marketing_consent, expires_at)
  values (v_ref, p_token_hash, s.id, p_user_id, trim(p_name), lower(trim(p_email)), trim(p_phone), v_total, p_vip_quantity,
    v_unit, v_vip_unit, v_sub, v_fee, v_sub + v_fee, coalesce(p_marketing, false), v_exp)
  returning id into v_order;

  insert into public.ticket_reservations (order_id, screening_id, quantity, vip_quantity, expires_at)
  values (v_order, s.id, v_total, p_vip_quantity, v_exp);
  update public.screenings set reserved_count = reserved_count + p_quantity,
    vip_reserved_count = vip_reserved_count + p_vip_quantity where id = s.id;

  return query select v_order, v_ref, v_unit, v_sub, v_fee, v_sub + v_fee, v_exp;
end;
$$;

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
    update public.screenings set reserved_count = greatest(0, reserved_count - (v_order.quantity - v_order.vip_quantity)),
      vip_reserved_count = greatest(0, vip_reserved_count - v_order.vip_quantity) where id = v_screening;
  end if;
  update public.ticket_orders set status = 'cancelled' where id = v_order.id;
  return true;
end;
$$;

create or replace function public.confirm_payment(
  p_reference text, p_provider_tx_id text, p_amount_kobo bigint, p_currency text,
  p_channel text, p_paid_at timestamptz, p_raw jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_screening uuid; o public.ticket_orders; s public.screenings; i integer; v_code text; v_ref text;
  v_chars constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_hex text; v_n integer; v_tries integer; v_reg integer; v_fits boolean;
begin
  select screening_id into v_screening from public.ticket_orders where reference = p_reference;
  if v_screening is null then return jsonb_build_object('state', 'unknown_reference'); end if;
  select * into s from public.screenings where id = v_screening for update;
  select * into o from public.ticket_orders where reference = p_reference for update;

  if o.status = 'paid' then return jsonb_build_object('state', 'already_paid', 'order_id', o.id); end if;
  if p_currency is distinct from 'NGN' or p_amount_kobo is distinct from o.total_kobo then
    return jsonb_build_object('state', 'mismatch', 'expected', o.total_kobo, 'received', p_amount_kobo);
  end if;

  v_reg := o.quantity - o.vip_quantity;
  -- Is there still room if the reservation is gone?
  v_fits := s.status = 'published' and s.capacity - s.sold_count - s.reserved_count >= v_reg
            and s.vip_capacity - s.vip_sold_count - s.vip_reserved_count >= o.vip_quantity;

  if o.status = 'pending' then
    update public.ticket_reservations set status = 'converted', resolved_at = now()
      where order_id = o.id and status = 'active';
    if found then
      update public.screenings set reserved_count = greatest(0, reserved_count - v_reg), sold_count = sold_count + v_reg,
        vip_reserved_count = greatest(0, vip_reserved_count - o.vip_quantity), vip_sold_count = vip_sold_count + o.vip_quantity
        where id = s.id;
    else
      -- Reservation lapsed in the same instant; try to take the seats directly.
      if v_fits then
        update public.screenings set sold_count = sold_count + v_reg, vip_sold_count = vip_sold_count + o.vip_quantity where id = s.id;
      else
        o.status := 'refund_required';
      end if;
    end if;
  elsif o.status in ('expired', 'cancelled') then
    if v_fits then
      update public.screenings set sold_count = sold_count + v_reg, vip_sold_count = vip_sold_count + o.vip_quantity where id = s.id;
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
        insert into public.tickets (order_id, screening_id, seat_number, code, short_ref, holder_name, tier)
        values (o.id, s.id, i, v_code, v_ref, o.customer_name, case when i <= o.vip_quantity then 'vip' else 'regular' end);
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

create or replace function public.order_bundle(p_order_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'order', jsonb_build_object('id', o.id, 'reference', o.reference, 'status', o.status, 'quantity', o.quantity, 'vip_quantity', o.vip_quantity,
      'customer_name', o.customer_name, 'customer_email', o.customer_email, 'subtotal_kobo', o.subtotal_kobo,
      'fee_kobo', o.fee_kobo, 'total_kobo', o.total_kobo, 'paid_at', o.paid_at, 'expires_at', o.expires_at),
    'screening', jsonb_build_object('id', s.id, 'venue_name', s.venue_name, 'address', s.address, 'city', s.city,
      'state', s.state, 'vip_perks', s.vip_perks, 'starts_at', s.starts_at, 'screening_date', s.screening_date, 'screening_time', s.screening_time, 'status', s.status),
    'film', jsonb_build_object('id', f.id, 'title', f.title, 'slug', f.slug, 'poster_url', f.poster_url, 'age_rating', f.age_rating),
    'tickets', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'seat_number', t.seat_number, 'code', t.code,
        'short_ref', t.short_ref, 'tier', t.tier, 'status', t.status, 'used_at', t.used_at) order by t.seat_number)
      from public.tickets t where t.order_id = o.id), '[]'::jsonb)
  )
  from public.ticket_orders o
  join public.screenings s on s.id = o.screening_id
  join public.films f on f.id = s.film_id
  where o.id = p_order_id;
$$;

create or replace function public.guard_seat_counters() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') and (
       (tg_op = 'INSERT' and (new.sold_count <> 0 or new.reserved_count <> 0 or new.vip_sold_count <> 0 or new.vip_reserved_count <> 0)) or
       (tg_op = 'UPDATE' and (new.sold_count <> old.sold_count or new.reserved_count <> old.reserved_count
                           or new.vip_sold_count <> old.vip_sold_count or new.vip_reserved_count <> old.vip_reserved_count))) then
    raise exception 'Seat counts are managed by the booking system.';
  end if;
  return new;
end;
$$;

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
    update public.screenings set sold_count = greatest(0, sold_count - (o.quantity - o.vip_quantity)),
      vip_sold_count = greatest(0, vip_sold_count - o.vip_quantity) where id = v_screening;
  elsif o.status <> 'refund_required' then
    raise exception 'Only paid orders can be refunded.';
  end if;
  update public.ticket_orders set status = 'refunded' where id = o.id;
  insert into public.admin_activity_logs (actor_id, actor_email, action, entity_type, entity_id, details)
  values (auth.uid(), (select email from public.profiles where id = auth.uid()), 'refund', 'ticket_orders', o.id::text,
          jsonb_build_object('label', o.reference));
end;
$$;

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
    'ticket', jsonb_build_object('short_ref', t.short_ref, 'seat_number', t.seat_number, 'tier', t.tier, 'holder_name', t.holder_name),
    'film', f.title, 'venue', s.venue_name, 'city', s.city, 'starts_at', s.starts_at);
end;
$$;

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
    'tickets_remaining', (select coalesce(sum(capacity - sold_count - reserved_count + vip_capacity - vip_sold_count - vip_reserved_count), 0) from public.screenings where status = 'published' and starts_at > now()),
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

revoke all on function public.reserve_tickets(uuid, integer, text, text, text, uuid, text, boolean, integer, integer) from public, anon, authenticated;
grant execute on function public.reserve_tickets(uuid, integer, text, text, text, uuid, text, boolean, integer, integer) to service_role;

commit;
