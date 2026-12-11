import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

const phone = z.string().trim().regex(/^[+()\d\s-]{7,24}$/, 'Enter a valid phone number.');
const access = z.object({ reference: z.string().trim().min(6).max(60), token: z.string().max(100).optional(), sig: z.string().max(100).optional() });

export const startCheckoutSchema = z.object({
  screeningId: z.string().uuid(),
  quantity: z.number().int().min(0).max(8, 'You can buy up to 8 tickets at a time.'),   // Regular
  vipQuantity: z.number().int().min(0).max(8, 'You can buy up to 8 tickets at a time.').default(0),
  name: z.string().trim().min(2, 'Enter your full name.').max(120),
  email: z.string().trim().email('Enter a valid email address.').max(254),
  phone,
  marketingConsent: z.boolean(),
  website: z.string().max(0).optional(),
})
  .refine((d) => d.quantity + d.vipQuantity >= 1, { message: 'Choose at least one ticket.' })
  .refine((d) => d.quantity + d.vipQuantity <= 8, { message: 'You can buy up to 8 tickets at a time.' });

// Messages the database raises on purpose; anything else is replaced with a generic message.
const SAFE_RESERVE_ERRORS = ['Not enough tickets left for this screening.', 'This screening is no longer on sale.', 'This screening is not available.', 'This screening could not be found.', 'Choose between 1 and 8 tickets.', 'Not enough VIP tickets left for this screening.', 'VIP tickets are not available for this screening.'];

/** Reserves the seats, then creates the Paystack transaction. Price and fee are calculated in the database. */
export const startCheckout = createServerFn({ method: 'POST' })
  .inputValidator((input: unknown) => startCheckoutSchema.parse(input))
  .handler(async ({ data }) => {
    if (data.website) throw new Error('Something went wrong. Please try again.');
    const { enforceRateLimit } = await import('./rate-limit.server');
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    const { initializeTransaction, PaymentsNotConfigured } = await import('./paystack.server');
    const { newAccessToken, hashToken, appUrl } = await import('./tickets.server');
    const { getRequestHeader } = await import('@tanstack/react-start/server');
    await enforceRateLimit('checkout', 12, 600);
    if (!process.env['PAYSTACK_SECRET_KEY']) throw new PaymentsNotConfigured();

    const token = newAccessToken();
    const { data: rows, error } = await supabaseAdmin.rpc('reserve_tickets', {
      p_screening_id: data.screeningId, p_quantity: data.quantity, p_name: data.name, p_email: data.email, p_phone: data.phone,
      p_user_id: null, p_token_hash: hashToken(token), p_marketing: data.marketingConsent, p_hold_minutes: 15, p_vip_quantity: data.vipQuantity,
    });
    if (error) {
      console.error('reserve_tickets failed', error.message);
      throw new Error(SAFE_RESERVE_ERRORS.find((m) => error.message.includes(m)) ?? 'We could not reserve your tickets. Please try again.');
    }
    const order = (rows as { reference: string; total_kobo: number; expires_at: string }[])[0];
    if (!order) throw new Error('We could not reserve your tickets. Please try again.');

    try {
      const origin = getRequestHeader('origin') ?? undefined;
      const tx = await initializeTransaction({
        email: data.email, amountKobo: Number(order.total_kobo), reference: order.reference,
        callbackUrl: `${appUrl(origin)}/tickets/${order.reference}?t=${token}`,
        metadata: { screening_id: data.screeningId, quantity: data.quantity + data.vipQuantity, vip_quantity: data.vipQuantity },
      });
      await supabaseAdmin.from('ticket_orders').update({ paystack_access_code: tx.access_code }).eq('reference', order.reference);
      return { reference: order.reference, accessCode: tx.access_code, token, totalKobo: Number(order.total_kobo), expiresAt: order.expires_at };
    } catch (e) {
      console.error('Paystack initialize failed', e instanceof Error ? e.message : e);
      await supabaseAdmin.rpc('cancel_pending_order', { p_reference: order.reference });
      throw new Error('We could not start the payment. Please try again.');
    }
  });

/** Called when the customer returns from the payment popup: verifies with Paystack, then returns the tickets. */
export const confirmPayment = createServerFn({ method: 'POST' })
  .inputValidator((input: unknown) => access.parse(input))
  .handler(async ({ data }) => {
    const { enforceRateLimit } = await import('./rate-limit.server');
    const { bundleForAccess } = await import('./tickets.server');
    const { settleReference } = await import('./paystack.server');
    const { processNotifications } = await import('./email.server');
    await enforceRateLimit('confirm_payment', 60, 600);
    if (!(await bundleForAccess(data))) return { state: 'not_found' as const, bundle: null };
    const result = await settleReference(data.reference).catch((e) => { console.error('settle failed', e instanceof Error ? e.message : e); return { state: 'pending' as const, orderId: undefined }; });
    if (result.state === 'paid') await processNotifications(5).catch((e) => console.error('email send failed', e));
    return { state: result.state, bundle: await bundleForAccess(data) };
  });

/** Loads an order for the tickets page. Needs the browser token or the signed e-mail link. */
export const getTicketOrder = createServerFn({ method: 'POST' })
  .inputValidator((input: unknown) => access.parse(input))
  .handler(async ({ data }) => {
    const { enforceRateLimit } = await import('./rate-limit.server');
    const { bundleForAccess } = await import('./tickets.server');
    await enforceRateLimit('ticket_view', 120, 600);
    return { bundle: await bundleForAccess(data) };
  });

/** Guest retrieval: order reference + the e-mail used at checkout → a signed link to the tickets. */
export const lookupTickets = createServerFn({ method: 'POST' })
  .inputValidator((input: unknown) => z.object({ reference: z.string().trim().min(6).max(60), email: z.string().trim().email().max(254) }).parse(input))
  .handler(async ({ data }) => {
    const { enforceRateLimit } = await import('./rate-limit.server');
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    const { signOrderLink } = await import('./tickets.server');
    await enforceRateLimit('ticket_lookup', 8, 600);
    const reference = data.reference.toUpperCase();
    const { data: order } = await supabaseAdmin.from('ticket_orders').select('reference,customer_email,status').eq('reference', reference).eq('customer_email', data.email.toLowerCase()).maybeSingle();
    if (!order || !['paid', 'refund_required', 'pending'].includes(order.status as string)) throw new Error('We could not find an order with those details. Check the reference and the email you used.');
    return { path: `/tickets/${reference}?s=${signOrderLink(reference, order.customer_email as string)}` };
  });
