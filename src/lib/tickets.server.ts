import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { supabaseAdmin } from '@/integrations/supabase/client.server';

export const newAccessToken = () => randomBytes(24).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

function linkSecret() {
  const secret = process.env['TICKET_LINK_SECRET'] || process.env['SUPABASE_SERVICE_ROLE_KEY'];
  if (!secret) throw new Error('TICKET_LINK_SECRET is not set.');
  return secret;
}
/** Signature used in e-mailed ticket links: proves the link was issued by us for this order + e-mail. */
export const signOrderLink = (reference: string, email: string) =>
  createHmac('sha256', linkSecret()).update(`${reference}|${email.trim().toLowerCase()}`).digest('base64url').slice(0, 32);

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function appUrl(fallbackOrigin?: string) {
  const configured = process.env['APP_URL'] || (process.env['VERCEL_PROJECT_PRODUCTION_URL'] ? `https://${process.env['VERCEL_PROJECT_PRODUCTION_URL']}` : '');
  return (configured || fallbackOrigin || 'http://localhost:8080').replace(/\/$/, '');
}
export const ticketLink = (reference: string, email: string, origin?: string) =>
  `${appUrl(origin)}/tickets/${encodeURIComponent(reference)}?s=${signOrderLink(reference, email)}`;

export interface TicketBundle {
  order: { id: string; reference: string; status: string; quantity: number; vip_quantity: number; customer_name: string; customer_email: string; subtotal_kobo: number; fee_kobo: number; total_kobo: number; paid_at: string | null; expires_at: string };
  screening: { id: string; venue_name: string; address: string; city: string; state: string; starts_at: string; screening_date: string; screening_time: string; status: string; vip_perks: string | null };
  film: { id: string; title: string; slug: string; poster_url: string | null; age_rating: string };
  tickets: { id: string; seat_number: number; code: string; short_ref: string; tier: string; status: string; used_at: string | null }[];
  design: { theme: string; headline: string; venue_note: string; admission_rules: string };
}

const DEFAULT_DESIGN = { theme: 'veedea-red', headline: 'Your night at the movies', venue_note: '', admission_rules: '' };

async function withDesign(bundle: Omit<TicketBundle, 'design'> | null): Promise<TicketBundle | null> {
  if (!bundle) return null;
  const { data } = await supabaseAdmin.from('ticket_settings').select('theme,headline,venue_note,admission_rules').eq('id', 1).maybeSingle();
  return { ...bundle, design: { ...DEFAULT_DESIGN, ...(data ?? {}) } };
}

export async function bundleByOrderId(orderId: string) {
  const { data } = await supabaseAdmin.rpc('order_bundle', { p_order_id: orderId });
  return withDesign((data as Omit<TicketBundle, 'design'>) ?? null);
}

/** Returns the order only if the caller proves access: browser token (guest checkout) or signed e-mail link. */
export async function bundleForAccess(input: { reference: string; token?: string | undefined; sig?: string | undefined }) {
  const reference = input.reference.trim();
  if (input.token) {
    const { data } = await supabaseAdmin.rpc('get_order_by_token', { p_reference: reference, p_token_hash: hashToken(input.token) });
    if (data) return withDesign(data as Omit<TicketBundle, 'design'>);
  }
  if (input.sig) {
    const { data: order } = await supabaseAdmin.from('ticket_orders').select('id,customer_email').eq('reference', reference).maybeSingle();
    if (order && safeEqual(signOrderLink(reference, order.customer_email as string), input.sig)) return bundleByOrderId(order.id as string);
  }
  return null;
}
