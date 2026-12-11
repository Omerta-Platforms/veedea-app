import pg from 'pg';
import assert from 'node:assert/strict';
const { Pool } = pg;
const pool = new Pool({ host: 'localhost', port: 54329, user: 'postgres', database: 'veedea_test', max: 40 });

let passed = 0, failed = 0; const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); }
  catch (e) { failed++; failures.push(name); console.log('  ✗', name, '\n     ', e.message.split('\n')[0]); }
}
// Run SQL as a given database role / JWT user inside a transaction (rolled back unless commit=true).
async function as(who, fn, { commit = false } = {}) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    if (who === 'anon') await c.query("set local role anon");
    else if (who === 'service') await c.query("set local role service_role");
    else {
      await c.query('set local role authenticated');
      await c.query("select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)",
        [who.id, JSON.stringify({ sub: who.id, email: who.email, role: 'authenticated' })]);
    }
    const r = await fn(c);
    await c.query(commit ? 'commit' : 'rollback');
    return r;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; }
  finally { c.release(); }
}
const rejects = async (p, re) => { try { await p; } catch (e) { if (re) assert.match(e.message, re); return; } assert.fail('expected an error'); };
const sql = (text, params) => pool.query(text, params);

// ---------------------------------------------------------------- fixtures
const mkUser = async (email) => (await sql("insert into auth.users (email) values ($1) returning id, email", [email])).rows[0];
const U = {};
for (const [k, e] of Object.entries({ owner: 'owner@t.test', superadmin: 'super@t.test', movie: 'movie@t.test', cinema: 'cinema@t.test',
  ticket: 'ticket@t.test', support: 'support@t.test', nobody: 'nobody@t.test', alice: 'alice@t.test', bob: 'bob@t.test' })) U[k] = await mkUser(e);
await sql("select public.bootstrap_owner('owner@t.test')");
for (const [k, r] of Object.entries({ superadmin: 'super_admin', movie: 'movie_manager', cinema: 'cinema_manager', ticket: 'ticket_manager', support: 'support_manager' }))
  await sql("insert into public.user_roles (user_id, role) values ($1, $2)", [U[k].id, r]);

const cinema = (await sql(`insert into public.cinemas (slug,name,state,city,address) values ('test-cinema','Test Cinema','Lagos','Ikeja','1 Test Road') returning id`)).rows[0];
const film = (await sql("select id from public.films where slug='the-last-light'")).rows[0];
let n = 0;
async function newScreening(capacity = 5, extra = {}) {
  n++;
  const r = await sql(`insert into public.screenings (film_id,screening_type,cinema_id,screening_date,screening_time,ticket_price_ngn,capacity,status,promo_price_ngn,promo_ends_at)
    values ($1,'partner_cinema',$2, current_date + 10, $3::time, $4, $5, 'published', $6, $7) returning *`,
    [film.id, cinema.id, `${String(10 + (n % 12)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`, extra.price ?? 7500, capacity, extra.promo ?? null, extra.promoEnds ?? null]);
  return r.rows[0];
}
const reserve = (c, sid, qty, who = 'cust', token = null) => c.query(
  "select * from public.reserve_tickets($1,$2,$3,$4,$5,null,$6,false)", [sid, qty, who + ' Name', `${who}@mail.test`, '08030000000', token ?? 'h' + Math.random().toString(36).slice(2) + Date.now()]);
const state = async (sid) => (await sql("select capacity,reserved_count,sold_count from public.screenings where id=$1", [sid])).rows[0];
const payOrder = (ref, amt, tx = 'tx-' + Math.random()) => sql("select public.confirm_payment($1,$2,$3,'NGN','card',now(),'{}') r", [ref, tx, amt]).then(r => r.rows[0].r);

console.log('\nSchema & fee rules');
await test('customer fee is grossed up so Veedea nets the ticket price (many prices, incl. cap + waiver edge)', async () => {
  for (const ngn of [500, 1000, 2000, 2400, 2450, 2500, 2540, 6000, 7500, 15000, 60000, 200000, 500000]) {
    const sub = ngn * 100;
    const fee = Number((await sql('select public.customer_fee_kobo($1) f', [sub])).rows[0].f);
    const gross = sub + fee;
    const paystack = Math.min(Math.ceil(gross * 0.015) + (gross >= 250000 ? 10000 : 0), 200000);
    assert.ok(gross - paystack >= sub - 1, `₦${ngn}: net ${gross - paystack} < ${sub}`);
    assert.ok(gross - paystack <= sub + 200, `₦${ngn}: overcharging by ${gross - paystack - sub} kobo`);
  }
});
await test('only one owner can exist; owner cannot be deleted/demoted', async () => {
  await rejects(sql("select public.bootstrap_owner('super@t.test')"), /owner already exists/);
  await rejects(sql("delete from public.user_roles where role='owner'"), /cannot be removed/);
  await rejects(sql("update public.user_roles set role='super_admin' where role='owner'"), /cannot be changed/);
  await rejects(sql("update public.user_roles set role='owner' where user_id=$1", [U.movie.id]), /cannot be assigned|duplicate|unique|owner/);
});

console.log('\nRow-level security');
await test('anon sees published films, website images, active cinemas — not drafts', async () => {
  await sql("insert into public.films (slug,title,is_published) values ('draft-film','Draft Film',false)");
  const r = await as('anon', async c => ({ f: (await c.query('select slug from public.films')).rows.map(x => x.slug),
    m: (await c.query('select count(*) from public.website_media')).rows[0].count, c: (await c.query('select count(*) from public.cinemas')).rows[0].count }));
  assert.ok(r.f.includes('the-last-light') && !r.f.includes('draft-film'));
  assert.equal(r.m, '5'); assert.equal(r.c, '1');
});
await test('anon cannot read orders/tickets/payments/enquiries/logs or write anything', async () => {
  for (const t of ['ticket_orders', 'tickets', 'payments', 'location_enquiries', 'admin_activity_logs', 'customer_notifications', 'user_roles'])
    await rejects(as('anon', c => c.query(`select * from public.${t}`)), /permission denied/);
  await rejects(as('anon', c => c.query("update public.films set title='x'")), /permission denied/);
  await rejects(as('anon', c => c.query("insert into public.location_enquiries (full_name,email,state,city) values ('A B','a@b.co','Lagos','Ikeja')")), /permission denied/);
});
await test('anon/authenticated cannot call payment & reservation functions', async () => {
  const s = await newScreening();
  await rejects(as('anon', c => reserve(c, s.id, 1)), /permission denied/);
  await rejects(as(U.alice, c => reserve(c, s.id, 1)), /permission denied/);
  await rejects(as(U.alice, c => c.query("select public.confirm_payment('x','y',1,'NGN','card',now(),'{}')")), /permission denied/);
  await rejects(as('anon', c => c.query("select public.check_rate_limit('a','b',1,60)")), /permission denied/);
});
await test('role permissions: each manager can only manage their own area', async () => {
  await as(U.movie, c => c.query("update public.films set tagline='ok' where slug='the-last-light'"));
  assert.equal((await as(U.cinema, c => c.query("update public.films set tagline='no' where slug='the-last-light'"))).rowCount, 0);
  await rejects(as(U.movie, c => c.query("insert into public.cinemas (slug,name,state,city,address) values ('x','X','a','b','c')")), /row-level security/);
  await as(U.cinema, c => c.query("insert into public.cinemas (slug,name,state,city,address) values ('x2','X2','Abuja','Garki','c')"));
  assert.equal((await as(U.support, c => c.query('select * from public.ticket_orders'))).rowCount, 0, 'support must not see orders');
  assert.ok((await as(U.ticket, c => c.query('select * from public.ticket_orders'))).rowCount >= 0);
  await rejects(as(U.nobody, c => c.query("insert into public.films (slug,title) values ('hack','Hack')")), /row-level security/);
});
await test('only the owner can add/edit staff; super admin cannot', async () => {
  await rejects(as(U.superadmin, c => c.query("insert into public.user_roles (user_id,role) values ($1,'super_admin')", [U.nobody.id])), /row-level security/);
  const r = await as(U.movie, c => c.query("update public.user_roles set role='super_admin' where user_id=$1 returning 1", [U.movie.id]));
  assert.equal(r.rowCount, 0);
  await as(U.owner, c => c.query("insert into public.user_roles (user_id,role) values ($1,'support_manager')", [U.nobody.id]));
  await rejects(as(U.owner, c => c.query("insert into public.user_roles (user_id,role) values ($1,'owner')", [U.alice.id])), /row-level security|owner/);
});
await test('disabled staff lose all permissions immediately', async () => {
  await sql("update public.user_roles set is_active=false where user_id=$1", [U.movie.id]);
  const r = await as(U.movie, c => c.query("update public.films set tagline='nope' where slug='the-last-light' returning 1"));
  assert.equal(r.rowCount, 0);
  await sql("update public.user_roles set is_active=true where user_id=$1", [U.movie.id]);
});

console.log('\nFeatured movie');
await test('featured movie: one at a time, must be published, permission required', async () => {
  await as(U.movie, c => c.query("select public.set_featured_film((select id from public.films where slug='silent-witness'))"), { commit: true });
  const f = (await sql("select slug from public.films where is_featured")).rows;
  assert.deepEqual(f.map(x => x.slug), ['silent-witness']);
  await rejects(as(U.movie, c => c.query("select public.set_featured_film((select id from public.films where slug='draft-film'))")), /Publish the film/);
  await rejects(as(U.cinema, c => c.query("select public.set_featured_film((select id from public.films where slug='the-road-home'))")), /Not allowed/);
  await sql("select 1");
  await as(U.movie, c => c.query("select public.set_featured_film((select id from public.films where slug='the-last-light'))"), { commit: true });
  assert.equal((await sql("select count(*) from public.films where is_featured")).rows[0].count, '1');
});

console.log('\nReservations & capacity');
await test('server-side price: promo applies only while valid; totals computed in DB', async () => {
  const s = await newScreening(10, { promo: 5000, promoEnds: new Date(Date.now() + 3600e3).toISOString() });
  const o = (await sql("select * from public.reserve_tickets($1,2,'A B','a@b.co','08030000000',null,$2,false)", [s.id, 'p1' + Date.now()])).rows[0];
  assert.equal(Number(o.unit_price_kobo), 500000); assert.equal(Number(o.subtotal_kobo), 1000000);
  assert.equal(Number(o.total_kobo), Number(o.subtotal_kobo) + Number(o.fee_kobo));
  const s2 = await newScreening(10, { promo: 5000, promoEnds: new Date(Date.now() - 3600e3).toISOString() });
  const o2 = (await sql("select * from public.reserve_tickets($1,1,'A B','a@b.co','08030000000',null,$2,false)", [s2.id, 'p2' + Date.now()])).rows[0];
  assert.equal(Number(o2.unit_price_kobo), 750000);
});
await test('cannot reserve more than remaining; invalid quantities rejected; draft/cancelled/past not sellable', async () => {
  const s = await newScreening(5);
  await sql("select * from public.reserve_tickets($1,3,'A B','a@b.co','08030000000',null,$2,false)", [s.id, 'q1' + Date.now()]);
  await rejects(sql("select * from public.reserve_tickets($1,3,'A B','a@b.co','08030000000',null,$2,false)", [s.id, 'q2' + Date.now()]), /Not enough tickets/);
  await rejects(sql("select * from public.reserve_tickets($1,0,'A B','a@b.co','08030000000',null,$2,false)", [s.id, 'q3' + Date.now()]), /between 1 and 8/);
  await rejects(sql("select * from public.reserve_tickets($1,9,'A B','a@b.co','08030000000',null,$2,false)", [s.id, 'q4' + Date.now()]), /between 1 and 8/);
  await sql("update public.screenings set status='cancelled' where id=$1", [s.id]);
  await rejects(sql("select * from public.reserve_tickets($1,1,'A B','a@b.co','08030000000',null,$2,false)", [s.id, 'q5' + Date.now()]), /no longer on sale/);
  assert.deepEqual(await state(s.id).then(x => [x.reserved_count, x.sold_count]), [3, 0]);
});
await test('expired reservations release capacity; cancelling frees seats at once', async () => {
  const s = await newScreening(5);
  const o = (await sql("select * from public.reserve_tickets($1,5,'A B','a@b.co','08030000000',null,$2,false)", [s.id, 'e1' + Date.now()])).rows[0];
  await rejects(sql("select * from public.reserve_tickets($1,1,'C D','c@d.co','08030000000',null,$2,false)", [s.id, 'e2' + Date.now()]), /Not enough/);
  await sql("update public.ticket_reservations set expires_at = now() - interval '1 minute' where order_id=$1", [o.order_id]);
  await sql("select * from public.reserve_tickets($1,2,'C D','c@d.co','08030000000',null,$2,false)", [s.id, 'e3' + Date.now()]);
  assert.equal((await sql("select status from public.ticket_orders where id=$1", [o.order_id])).rows[0].status, 'expired');
  assert.equal((await state(s.id)).reserved_count, 2);
  const o2 = (await sql("select * from public.reserve_tickets($1,3,'E F','e@f.co','08030000000',null,$2,false)", [s.id, 'e4' + Date.now()])).rows[0];
  assert.equal((await sql("select public.cancel_pending_order($1) r", [o2.reference])).rows[0].r, true);
  assert.equal((await state(s.id)).reserved_count, 2);
  assert.equal((await sql("select public.cancel_pending_order($1) r", [o2.reference])).rows[0].r, false);
});
await test('PARALLEL: 30 buyers racing for 5 seats → exactly 5 succeed, never oversold', async () => {
  const s = await newScreening(5);
  const results = await Promise.allSettled(Array.from({ length: 30 }, (_, i) =>
    sql("select * from public.reserve_tickets($1,1,'Racer','r@r.co','08030000000',null,$2,false)", [s.id, `race${i}-${Date.now()}`])));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 5);
  assert.deepEqual(await state(s.id).then(x => [x.reserved_count, x.sold_count]), [5, 0]);
});
await test('PARALLEL: mixed quantities never exceed capacity', async () => {
  const s = await newScreening(10);
  const res = await Promise.allSettled(Array.from({ length: 20 }, (_, i) =>
    sql("select * from public.reserve_tickets($1,$2,'Racer','r@r.co','08030000000',null,$3,false)", [s.id, (i % 4) + 1, `mix${i}-${Date.now()}`])));
  const st = await state(s.id);
  assert.ok(st.reserved_count <= 10 && st.reserved_count > 0);
  const sum = (await sql("select sum(quantity) q from public.ticket_reservations where screening_id=$1 and status='active'", [s.id])).rows[0].q;
  assert.equal(Number(sum), st.reserved_count);
});

console.log('\nPayment confirmation');
await test('wrong amount / wrong currency never issues tickets', async () => {
  const s = await newScreening(5);
  const o = (await sql("select * from public.reserve_tickets($1,2,'Ada Obi','ada@mail.test','08030000000',null,$2,false)", [s.id, 'm1' + Date.now()])).rows[0];
  assert.equal((await payOrder(o.reference, Number(o.total_kobo) - 1)).state, 'mismatch');
  assert.equal((await sql("select public.confirm_payment($1,'t',$2,'USD','card',now(),'{}') r", [o.reference, o.total_kobo])).rows[0].r.state, 'mismatch');
  assert.equal((await sql("select count(*) from public.tickets where order_id=$1", [o.order_id])).rows[0].count, '0');
  assert.equal((await payOrder('VD-NOPE', 100)).state, 'unknown_reference');
});
await test('verified payment issues one unique ticket per seat; repeat confirmations are harmless', async () => {
  const s = await newScreening(5);
  const o = (await sql("select * from public.reserve_tickets($1,3,'Ada Obi','ada@mail.test','08030000000',null,$2,false)", [s.id, 'ok1' + Date.now()])).rows[0];
  assert.equal((await payOrder(o.reference, o.total_kobo, 'tx-A')).state, 'paid');
  assert.equal((await payOrder(o.reference, o.total_kobo, 'tx-A')).state, 'already_paid');
  const t = (await sql("select * from public.tickets where order_id=$1 order by seat_number", [o.order_id])).rows;
  assert.equal(t.length, 3); assert.equal(new Set(t.map(x => x.code)).size, 3); assert.equal(new Set(t.map(x => x.short_ref)).size, 3);
  assert.ok(t.every(x => /^[0-9A-F]{24}$/.test(x.code) && /^VT-[A-Z2-9]{8}$/.test(x.short_ref) && x.status === 'valid'));
  assert.deepEqual(await state(s.id).then(x => [x.reserved_count, x.sold_count]), [0, 3]);
  assert.equal((await sql("select count(*) from public.payments where order_id=$1", [o.order_id])).rows[0].count, '1');
  assert.equal((await sql("select count(*) from public.customer_notifications where order_id=$1", [o.order_id])).rows[0].count, '1');
});
await test('PARALLEL: webhook + redirect + retries confirming at once → exactly one set of tickets', async () => {
  const s = await newScreening(5);
  const o = (await sql("select * from public.reserve_tickets($1,4,'Ada Obi','ada@mail.test','08030000000',null,$2,false)", [s.id, 'par' + Date.now()])).rows[0];
  const rs = await Promise.all(Array.from({ length: 12 }, () => payOrder(o.reference, o.total_kobo, 'tx-same')));
  assert.equal(rs.filter(r => r.state === 'paid').length, 1);
  assert.equal((await sql("select count(*) from public.tickets where order_id=$1", [o.order_id])).rows[0].count, '4');
  assert.deepEqual(await state(s.id).then(x => [x.reserved_count, x.sold_count]), [0, 4]);
});
await test('late payment after hold expired: fulfilled if seats remain, otherwise flagged for refund', async () => {
  const s = await newScreening(3);
  const o1 = (await sql("select * from public.reserve_tickets($1,2,'Late One','l1@mail.test','08030000000',null,$2,false)", [s.id, 'l1' + Date.now()])).rows[0];
  await sql("update public.ticket_reservations set expires_at=now()-interval '1 min' where order_id=$1", [o1.order_id]);
  await sql("select public.release_expired_reservations($1)", [s.id]);
  assert.equal((await payOrder(o1.reference, o1.total_kobo)).state, 'paid');
  assert.equal((await sql("select count(*) from public.tickets where order_id=$1", [o1.order_id])).rows[0].count, '2');
  const o2 = (await sql("select * from public.reserve_tickets($1,1,'Late Two','l2@mail.test','08030000000',null,$2,false)", [s.id, 'l2' + Date.now()])).rows[0];
  await sql("update public.ticket_reservations set expires_at=now()-interval '1 min' where order_id=$1", [o2.order_id]);
  await sql("select public.release_expired_reservations($1)", [s.id]);
  await sql("select * from public.reserve_tickets($1,1,'Taker','t@mail.test','08030000000',null,$2,false)", [s.id, 'l3' + Date.now()]); // takes the last seat
  const r = await payOrder(o2.reference, o2.total_kobo);
  assert.equal(r.state, 'refund_required');
  assert.equal((await sql("select status from public.ticket_orders where id=$1", [o2.order_id])).rows[0].status, 'refund_required');
  assert.equal((await sql("select count(*) from public.tickets where order_id=$1", [o2.order_id])).rows[0].count, '0');
  const st = await state(s.id); assert.ok(st.sold_count + st.reserved_count <= st.capacity);
  assert.equal((await sql("select count(*) from public.payments where order_id=$1", [o2.order_id])).rows[0].count, '1'); // payment recorded for the refund
});
await test('webhook de-duplication', async () => {
  assert.equal((await sql("select public.begin_webhook_event('k1','charge.success','VD-1') r")).rows[0].r, true);
  await sql("select public.finish_webhook_event('k1','ok')");
  assert.equal((await sql("select public.begin_webhook_event('k1','charge.success','VD-1') r")).rows[0].r, false);
  assert.equal((await sql("select public.begin_webhook_event('k2','charge.success','VD-2') r")).rows[0].r, true);
  assert.equal((await sql("select public.begin_webhook_event('k2','charge.success','VD-2') r")).rows[0].r, true); // never finished → may retry
});
await test('guest retrieval: token hash or reference+email; wrong values return nothing', async () => {
  const s = await newScreening(5);
  const o = (await sql("select * from public.reserve_tickets($1,2,'Ada Obi','Ada@Mail.test','08030000000',null,$2,false)", [s.id, 'hash-secret-1']), (await sql("select * from public.ticket_orders order by created_at desc limit 1")).rows[0]);
  await payOrder(o.reference, o.total_kobo);
  const good = (await sql("select public.get_order_by_token($1,'hash-secret-1') r", [o.reference])).rows[0].r;
  assert.equal(good.tickets.length, 2); assert.equal(good.film.title, 'The Last Light');
  assert.equal((await sql("select public.get_order_by_token($1,'wrong') r", [o.reference])).rows[0].r, null);
  assert.ok((await sql("select public.get_order_by_reference_email($1,' ada@mail.TEST ') r", [o.reference.toLowerCase()])).rows[0].r);
  assert.equal((await sql("select public.get_order_by_reference_email($1,'evil@mail.test') r", [o.reference])).rows[0].r, null);
});
await test('registered customers see only their own orders and tickets', async () => {
  const s = await newScreening(10);
  const a = (await sql("select * from public.reserve_tickets($1,1,'Alice A','alice@t.test','08030000000',null,$2,false)", [s.id, 'ca' + Date.now()])).rows[0];
  const b = (await sql("select * from public.reserve_tickets($1,1,'Bob B','bob@t.test','08030000000',null,$2,false)", [s.id, 'cb' + Date.now()])).rows[0];
  await payOrder(a.reference, a.total_kobo); await payOrder(b.reference, b.total_kobo);
  const r = await as(U.alice, async c => ({ o: (await c.query('select reference from public.ticket_orders')).rows, t: (await c.query('select id from public.tickets')).rows.length }));
  assert.deepEqual(r.o.map(x => x.reference), [a.reference]); assert.equal(r.t, 1);
  await rejects(as(U.alice, c => c.query("update public.tickets set status='used'")), /permission denied/);
  await rejects(as(U.alice, c => c.query("update public.ticket_orders set status='paid'")), /permission denied/);
});

console.log('\nTicket scanning');
async function paidTicket(capacity = 5, qty = 2) {
  const s = await newScreening(capacity);
  const o = (await sql("select * from public.reserve_tickets($1,$2,'Scan Me','scan@mail.test','08030000000',null,$3,false)", [s.id, qty, 'sc' + Math.random()])).rows[0];
  await payOrder(o.reference, o.total_kobo);
  return { s, o, t: (await sql("select * from public.tickets where order_id=$1 order by seat_number", [o.order_id])).rows };
}
const scan = (who, code, sid = null, mark = true) => as(who, async c => (await c.query("select public.validate_ticket($1,$2,$3) r", [code, sid, mark])).rows[0].r, { commit: true });
await test('valid ticket → marked USED; second scan → USED; lower-case/spacing tolerated', async () => {
  const { s, t } = await paidTicket();
  assert.equal((await scan(U.ticket, t[0].code, s.id)).result, 'valid');
  const again = await scan(U.ticket, ' ' + t[0].code.toLowerCase() + ' ', s.id);
  assert.equal(again.result, 'used'); assert.ok(again.used_at);
  assert.equal((await sql("select status from public.tickets where id=$1", [t[0].id])).rows[0].status, 'used');
  assert.equal((await scan(U.ticket, t[1].code, s.id)).result, 'valid');
});
await test('PARALLEL: same QR scanned at 3 gates at once → admitted exactly once', async () => {
  const { s, t } = await paidTicket();
  const rs = await Promise.all([1, 2, 3, 4, 5].map(() => scan(U.ticket, t[0].code, s.id)));
  assert.equal(rs.filter(r => r.result === 'valid').length, 1);
  assert.equal(rs.filter(r => r.result === 'used').length, 4);
});
await test('unknown code, wrong screening, cancelled, unpaid and expired are all rejected', async () => {
  const { s, t } = await paidTicket();
  const other = await newScreening();
  assert.equal((await scan(U.ticket, 'DEADBEEF0000DEADBEEF0000', s.id)).result, 'invalid');
  const ws = await scan(U.ticket, t[0].code, other.id); assert.equal(ws.result, 'invalid'); assert.equal(ws.reason, 'wrong_screening');
  assert.equal((await sql("select status from public.tickets where id=$1", [t[0].id])).rows[0].status, 'valid');
  await sql("update public.tickets set status='cancelled' where id=$1", [t[1].id]);
  assert.equal((await scan(U.ticket, t[1].code, s.id)).result, 'cancelled');
  await sql("update public.ticket_orders set status='refunded' where id=$1", [t[0].order_id]);
  const np = await scan(U.ticket, t[0].code, s.id); assert.equal(np.result, 'invalid'); assert.equal(np.reason, 'payment_not_confirmed');
  const p2 = await paidTicket();
  await sql("update public.screenings set screening_date = current_date - 5 where id=$1", [p2.s.id]);
  assert.equal((await scan(U.ticket, p2.t[0].code, p2.s.id)).result, 'expired');
});
await test('preview mode does not consume the ticket; cancelled screening blocks entry', async () => {
  const { s, t } = await paidTicket();
  assert.equal((await scan(U.ticket, t[0].code, s.id, false)).result, 'valid');
  assert.equal((await sql("select status from public.tickets where id=$1", [t[0].id])).rows[0].status, 'valid');
  await sql("update public.screenings set status='cancelled' where id=$1", [s.id]);
  assert.equal((await scan(U.ticket, t[0].code, s.id)).result, 'cancelled');
});
await test('only authorised staff can scan: movie manager, customers and anon are refused', async () => {
  const { t } = await paidTicket();
  await rejects(scan(U.movie, t[0].code), /not allowed to scan/);
  await rejects(scan(U.alice, t[0].code), /not allowed to scan/);
  await rejects(as('anon', c => c.query("select public.validate_ticket($1)", [t[0].code])), /permission denied/);
  assert.equal((await scan(U.owner, t[0].code)).result, 'valid');
  assert.ok((await sql("select count(*) from public.ticket_scans")).rows[0].count > 5);
});

console.log('\nEnquiries, notifications, admin data');
await test('location enquiries: customers cannot read; support manages; demand + consent-only notifications', async () => {
  await sql("set role service_role"); await sql("reset role");
  const ins = (name, email, city, consent, qty = 2) => sql("insert into public.location_enquiries (full_name,email,state,city,film_id,film_title,tickets_interested,marketing_consent) values ($1,$2,'Kano',$3,$4,'The Last Light',$5,$6) returning id", [name, email, city, film.id, qty, consent]);
  const e1 = await ins('Kano One', 'k1@mail.test', 'Kano', true, 4); await ins('Kano Two', 'k2@mail.test', 'kano', false, 3); await ins('Jos One', 'j1@mail.test', 'Jos', true);
  assert.equal((await as(U.alice, c => c.query('select * from public.location_enquiries'))).rowCount ?? 0, 0);
  const demand = await as(U.support, async c => (await c.query('select * from public.enquiry_demand()')).rows);
  const kano = demand.find(d => d.city.toLowerCase() === 'kano'); assert.equal(Number(kano.enquiries), 2); assert.equal(Number(kano.tickets_wanted), 7); assert.equal(demand[0].city.toLowerCase(), 'kano');
  await as(U.support, c => c.query("update public.location_enquiries set status='interested' where id=$1", [e1.rows[0].id]));
  await as(U.support, c => c.query("insert into public.enquiry_notes (enquiry_id,author_id,note) values ($1,$2,'Called venue')", [e1.rows[0].id, U.support.id]));
  await rejects(as(U.support, c => c.query("insert into public.enquiry_notes (enquiry_id,author_id,note) values ($1,$2,'forged')", [e1.rows[0].id, U.owner.id])), /row-level/);
  const q1 = await as(U.support, async c => (await c.query("select public.notify_enquiry_audience('Kano','Kano',null,'kano-launch','We are coming to Kano','Details') n")).rows[0].n, { commit: true });
  assert.equal(q1, 1);
  const q2 = await as(U.support, async c => (await c.query("select public.notify_enquiry_audience('Kano','Kano',null,'kano-launch','We are coming to Kano','Details') n")).rows[0].n, { commit: true });
  assert.equal(q2, 0);
  await rejects(as(U.movie, c => c.query("select public.notify_enquiry_audience('Kano','Kano',null,'x','y','z')")), /Not allowed/);
});
await test('dashboard stats: real numbers; money hidden from roles without order access', async () => {
  const owner = await as(U.owner, async c => (await c.query('select public.admin_dashboard_stats() s')).rows[0].s);
  assert.equal(owner.total_movies, 4); assert.ok(owner.tickets_sold > 0 && owner.revenue_kobo > 0 && owner.sales_by_day.length === 30);
  assert.equal(owner.completed_payments, Number((await sql("select count(*) c from public.payments where status='success'")).rows[0].c));
  const mm = await as(U.movie, async c => (await c.query('select public.admin_dashboard_stats() s')).rows[0].s);
  assert.equal(mm.revenue_kobo, undefined); assert.equal(mm.total_movies, 4);
  await rejects(as(U.nobody, c => c.query('select public.admin_dashboard_stats()')), /Not allowed/);
  await rejects(as(U.alice, c => c.query('select public.admin_dashboard_stats()')), /Not allowed/);
});
await test('customer list is restricted to customer/support/owner roles', async () => {
  const rows = await as(U.support, async c => (await c.query("select * from public.admin_list_customers(null,50,0)")).rows);
  assert.ok(rows.length >= 2 && rows.every(r => r.email));
  await rejects(as(U.movie, c => c.query("select * from public.admin_list_customers()")), /Not allowed/);
  await rejects(as(U.alice, c => c.query("select * from public.admin_list_customers()")), /Not allowed/);
});
await test('audit log records who changed what; only authorised staff can read it', async () => {
  await as(U.movie, c => c.query("update public.films set tagline='Audited' where slug='the-road-home'"), { commit: true });
  const logs = await as(U.owner, async c => (await c.query("select * from public.admin_activity_logs where entity_type='films' and action='update' order by id desc limit 1")).rows);
  assert.equal(logs[0].actor_email, 'movie@t.test'); assert.ok(logs[0].details.changed.includes('tagline'));
  assert.equal((await as(U.movie, c => c.query('select * from public.admin_activity_logs'))).rowCount, 0);
});
await test('rate limiter allows N hits per window then refuses', async () => {
  const hits = []; for (let i = 0; i < 5; i++) hits.push((await sql("select public.check_rate_limit('t','ip1',3,60) r")).rows[0].r);
  assert.deepEqual(hits, [true, true, true, false, false]);
  assert.equal((await sql("select public.check_rate_limit('t','ip2',3,60) r")).rows[0].r, true);
});
await test('storage: staff can upload media, anonymous users cannot', async () => {
  await as(U.movie, c => c.query("insert into storage.objects (bucket_id,name) values ('veedea-media','films/x.webp')"));
  await rejects(as('anon', c => c.query("insert into storage.objects (bucket_id,name) values ('veedea-media','films/x.webp')")), /permission denied|row-level/);
  await rejects(as(U.support, c => c.query("insert into storage.objects (bucket_id,name) values ('veedea-media','films/x.webp')")), /row-level/);
});
await test('data integrity: capacity cannot be cut below sold; venue type enforced; one featured film', async () => {
  const { s } = await paidTicket(5, 3);
  await rejects(sql("update public.screenings set capacity=2 where id=$1", [s.id]), /screenings_inventory/);
  await rejects(sql(`insert into public.screenings (film_id,screening_type,event_id,screening_date,screening_time,ticket_price_ngn,capacity) values ($1,'partner_cinema',null,current_date,'10:00',100,10)`, [film.id]), /screenings_venue_matches_type/);
  await rejects(sql("update public.films set is_featured=true where slug='the-road-home'"), /films_single_featured_idx|duplicate/);
  await rejects(sql("update public.films set is_featured=true where slug='draft-film'"), /films_featured_must_be_published/);
});
await test('Veedea events work through the same ticketing path', async () => {
  const ev = (await sql("insert into public.events (slug,title,venue_name,address,city,state,is_published) values ('kano-night','Kano Premiere Night','Pyramid Hall','5 Hall St','Kano','Kano',true) returning id")).rows[0];
  const s = (await sql(`insert into public.screenings (film_id,screening_type,event_id,screening_date,screening_time,ticket_price_ngn,capacity,status)
    values ($1,'veedea_event',$2,current_date+3,'19:30',5000,50,'published') returning *`, [film.id, ev.id])).rows[0];
  assert.equal(s.venue_name, 'Pyramid Hall'); assert.equal(s.city, 'Kano');
  const o = (await sql("select * from public.reserve_tickets($1,2,'Event Goer','eg@mail.test','08030000000',null,$2,false)", [s.id, 'ev' + Date.now()])).rows[0];
  assert.equal((await payOrder(o.reference, o.total_kobo)).state, 'paid');
});

console.log('\nDashboard functions (0007)');
const gate = await mkUser('gate@t.test');
await sql("insert into public.user_roles (user_id, role) values ($1,'gate_staff')", [gate.id]);
await test('gate staff can scan (QR code or short reference) and sees nothing else', async () => {
  const { s, t } = await paidTicket();
  assert.equal((await scan(gate, t[0].code, s.id)).result, 'valid');
  assert.equal((await scan(gate, ' ' + t[1].short_ref.toLowerCase(), s.id)).result, 'valid');
  const list = await as(gate, async c => (await c.query('select * from public.scanner_screenings()')).rows);
  assert.equal(list.find(x => x.id === s.id).admitted, '2');
  for (const tbl of ['ticket_orders', 'tickets', 'payments', 'location_enquiries'])
    assert.equal((await as(gate, c => c.query(`select * from public.${tbl}`))).rowCount, 0, tbl);
  await rejects(as(gate, c => c.query('select public.admin_dashboard_stats()')), /Not allowed/);
  await rejects(as(U.movie, c => c.query('select * from public.scanner_screenings()')), /not allowed/);
});
await test('orders and tickets cannot be edited directly, even by ticket staff or the owner', async () => {
  for (const who of [U.ticket, U.owner]) {
    await rejects(as(who, c => c.query("update public.ticket_orders set status='paid'")), /permission denied/);
    await rejects(as(who, c => c.query("update public.tickets set status='valid'")), /permission denied/);
  }
});
await test('seat counters cannot be overwritten from the dashboard; other edits still work', async () => {
  const s = await newScreening();
  await rejects(as(U.cinema, c => c.query('update public.screenings set sold_count=3 where id=$1', [s.id])), /booking system/);
  assert.equal((await as(U.cinema, c => c.query('update public.screenings set capacity=9 where id=$1', [s.id]))).rowCount, 1);
});
await test('refund cancels tickets and frees seats; used tickets and other roles are refused', async () => {
  const { s, o, t } = await paidTicket(5, 2);
  await rejects(as(U.support, c => c.query('select public.refund_order($1)', [o.order_id])), /Not allowed/);
  await as(U.ticket, c => c.query('select public.refund_order($1)', [o.order_id]), { commit: true });
  assert.equal((await state(s.id)).sold_count, 0);
  assert.equal((await scan(gate, t[0].code, s.id)).result, 'invalid');
  const used = await paidTicket(); await scan(gate, used.t[0].code, used.s.id);
  await rejects(as(U.ticket, c => c.query('select public.refund_order($1)', [used.o.order_id])), /already been used/);
});
await test('deactivating a cinema takes its screenings off sale', async () => {
  const s = await newScreening();
  await as(U.cinema, c => c.query('update public.cinemas set is_active=false where id=$1', [cinema.id]), { commit: true });
  assert.equal((await sql('select status from public.screenings where id=$1', [s.id])).rows[0].status, 'draft');
  await sql('update public.cinemas set is_active=true where id=$1', [cinema.id]);
});
await test('journal: three stories carried over; drafts hidden; only journal roles write', async () => {
  assert.equal((await as('anon', c => c.query('select * from public.journal_articles'))).rowCount, 3);
  await as(U.movie, c => c.query("insert into public.journal_articles (slug,title) values ('d','Draft')"), { commit: true });
  assert.equal((await as('anon', c => c.query('select * from public.journal_articles'))).rowCount, 3);
  await rejects(as(U.cinema, c => c.query("insert into public.journal_articles (slug,title) values ('e','E')")), /row-level security/);
});
await test('each role can read what its screens need: past screenings, unpublished films, booking history', async () => {
  const { s, o } = await paidTicket();
  await sql("update public.screenings set status='cancelled' where id=$1", [s.id]);
  const joined = await as(U.ticket, async c => (await c.query("select f.title from public.ticket_orders o join public.screenings s on s.id=o.screening_id join public.films f on f.id=s.film_id where o.id=$1", [o.order_id])).rows);
  assert.equal(joined.length, 1);
  for (const who of [U.ticket, U.cinema])
    assert.ok((await as(who, c => c.query("select 1 from public.films where slug='draft-film'"))).rowCount === 1);
  assert.ok((await as(U.support, c => c.query('select 1 from public.ticket_orders'))).rowCount > 0);
  assert.equal((await as(U.movie, c => c.query('select 1 from public.ticket_orders'))).rowCount, 0);
  assert.equal((await as(U.nobody, c => c.query("select 1 from public.films where slug='draft-film'"))).rowCount, 0);
});
await test('only the owner edits role permissions; owner rights are fixed', async () => {
  await rejects(as(U.superadmin, c => c.query("insert into public.role_permissions values ('gate_staff','orders.view')")), /row-level security/);
  await rejects(as(U.owner, c => c.query("insert into public.role_permissions values ('movie_manager','staff.manage')")), /row-level security/);
  assert.equal((await as(U.owner, c => c.query("delete from public.role_permissions where role='owner'"))).rowCount, 0);
  assert.equal((await as(U.owner, c => c.query("insert into public.role_permissions values ('gate_staff','dashboard.view')"))).rowCount, 1);
  assert.equal((await as(gate, async c => (await c.query('select public.staff_me() m')).rows[0].m)).role, 'gate_staff');
  assert.ok((await as(U.owner, c => c.query('select * from public.staff_list()'))).rowCount >= 7);
});

console.log('\nVIP tickets');
const vipScreening = async (reg = 5, vip = 3, perks = 'Front lounge\nFree drink') => {
  const s = await newScreening(reg);
  await sql("update public.screenings set vip_capacity=$2, vip_price_ngn=15000, vip_perks=$3 where id=$1", [s.id, vip, perks]);
  return s;
};
const reserveVip = async (sid, regular, vip) => (await sql(
  "select * from public.reserve_tickets($1,$2,'A B','a@b.co','08030000000',null,$3,false,15,$4)", [sid, regular, 'v' + Math.random(), vip])).rows[0];
const counts = async (sid) => (await sql("select reserved_count r, sold_count s, vip_reserved_count vr, vip_sold_count vs from public.screenings where id=$1", [sid])).rows[0];

await test('mixed order: price from the database, both pools held, tickets carry their tier', async () => {
  const s = await vipScreening();
  const o = await reserveVip(s.id, 2, 1);
  assert.equal(Number(o.subtotal_kobo), 2 * 750000 + 1500000);
  assert.equal(Number(o.total_kobo), Number(o.subtotal_kobo) + Number(o.fee_kobo));
  assert.deepEqual(await counts(s.id), { r: 2, s: 0, vr: 1, vs: 0 });
  assert.equal((await payOrder(o.reference, Number(o.total_kobo))).state, 'paid');
  assert.deepEqual(await counts(s.id), { r: 0, s: 2, vr: 0, vs: 1 });
  const t = (await sql("select tier from public.tickets where order_id=$1 order by seat_number", [o.order_id])).rows.map((x) => x.tier);
  assert.deepEqual(t, ['vip', 'regular', 'regular']);
  const b = (await sql('select public.order_bundle($1) b', [o.order_id])).rows[0].b;
  assert.equal(b.order.vip_quantity, 1); assert.equal(b.screening.vip_perks, 'Front lounge\nFree drink'); assert.equal(b.tickets[0].tier, 'vip');
});
await test('VIP and Regular sell out separately; VIP refused where not offered; 8 per order in total', async () => {
  const s = await vipScreening(5, 2);
  await reserveVip(s.id, 0, 2);
  await rejects(reserveVip(s.id, 0, 1), /Not enough VIP tickets/);
  await reserveVip(s.id, 5, 0);
  await rejects(reserveVip(s.id, 1, 0), /Not enough tickets/);
  const plain = await newScreening(5);
  await rejects(reserveVip(plain.id, 0, 1), /not available/);
  const big = await vipScreening(20, 20);
  await rejects(reserveVip(big.id, 5, 4), /between 1 and 8/);
  await rejects(reserveVip(big.id, 0, 0), /between 1 and 8/);
  await rejects(reserveVip(big.id, -1, 3), /between 1 and 8/);
});
await test('cancel, expiry and refund give each seat back to its own pool', async () => {
  const s = await vipScreening();
  const a = await reserveVip(s.id, 1, 2);
  await sql('select public.cancel_pending_order($1)', [a.reference]);
  assert.deepEqual(await counts(s.id), { r: 0, s: 0, vr: 0, vs: 0 });
  const b = await reserveVip(s.id, 2, 1);
  await sql("update public.ticket_reservations set expires_at = now() - interval '1 minute' where order_id=$1", [b.order_id]);
  await sql('select public.release_expired_reservations($1)', [s.id]);
  assert.deepEqual(await counts(s.id), { r: 0, s: 0, vr: 0, vs: 0 });
  const c = await reserveVip(s.id, 1, 1);
  await payOrder(c.reference, Number(c.total_kobo));
  await as(U.ticket, (db) => db.query('select public.refund_order($1)', [c.order_id]), { commit: true });
  assert.deepEqual(await counts(s.id), { r: 0, s: 0, vr: 0, vs: 0 });
});
await test('late payment is flagged for refund when the VIP seats have gone', async () => {
  const s = await vipScreening(5, 1);
  const a = await reserveVip(s.id, 1, 1);
  await sql('select public.cancel_pending_order($1)', [a.reference]);
  await reserveVip(s.id, 0, 1);
  assert.equal((await payOrder(a.reference, Number(a.total_kobo))).state, 'refund_required');
  assert.deepEqual(await counts(s.id), { r: 0, s: 0, vr: 1, vs: 0 });
});
await test('scanner reports the tier; staff cannot hand-edit VIP counts; VIP rules enforced', async () => {
  const s = await vipScreening();
  const o = await reserveVip(s.id, 0, 1);
  await payOrder(o.reference, Number(o.total_kobo));
  const code = (await sql('select code from public.tickets where order_id=$1', [o.order_id])).rows[0].code;
  const v = await as(U.owner, async (db) => (await db.query('select public.validate_ticket($1) v', [code])).rows[0].v);
  assert.equal(v.ticket.tier, 'vip');
  await rejects(as(U.cinema, (db) => db.query('update public.screenings set vip_sold_count=0 where id=$1', [s.id])), /managed by the booking system/);
  assert.equal((await as(U.cinema, (db) => db.query('update public.screenings set vip_capacity=10 where id=$1', [s.id]))).rowCount, 1);
  await rejects(sql('update public.screenings set vip_capacity=0 where id=$1', [s.id]), /screenings_vip_inventory/);
  await rejects(sql('update public.screenings set vip_price_ngn=null where id=$1', [s.id]), /screenings_vip_priced/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) console.log('Failed:', failures.join(' | '));
await pool.end();
process.exit(failed ? 1 : 0);
