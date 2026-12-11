import { createHmac, timingSafeEqual } from 'node:crypto';
import { supabaseAdmin } from '@/integrations/supabase/client.server';

export class PaymentsNotConfigured extends Error {
  constructor() { super('Online payments are not available right now. Please try again later.'); }
}

const apiBase = () => process.env['PAYSTACK_API_BASE'] || 'https://api.paystack.co';
function secretKey() {
  const key = process.env['PAYSTACK_SECRET_KEY'];
  if (!key) throw new PaymentsNotConfigured();
  return key;
}

async function paystack<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${apiBase()}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${secretKey()}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => null)) as { status?: boolean; message?: string; data?: T } | null;
  if (!res.ok || !json?.status) throw new Error(`Paystack error (${res.status}): ${json?.message ?? 'no message'}`);
  return json.data as T;
}

export async function initializeTransaction(input: { email: string; amountKobo: number; reference: string; callbackUrl: string; metadata: Record<string, unknown> }) {
  return paystack<{ access_code: string; reference: string }>('/transaction/initialize', {
    method: 'POST',
    body: JSON.stringify({ email: input.email, amount: input.amountKobo, currency: 'NGN', reference: input.reference, callback_url: input.callbackUrl, metadata: input.metadata }),
  });
}

export interface PaystackTransaction {
  id: number; status: string; reference: string; amount: number; currency: string; channel?: string; paid_at?: string | null; gateway_response?: string;
}
export const verifyTransaction = (reference: string) =>
  paystack<PaystackTransaction>(`/transaction/verify/${encodeURIComponent(reference)}`);

/** Paystack signs the raw request body with HMAC-SHA512 using the secret key. */
export function validWebhookSignature(rawBody: string, signature: string | null): boolean {
  const key = process.env['PAYSTACK_SECRET_KEY'];
  if (!key || !signature) return false;
  const expected = createHmac('sha512', key).update(rawBody).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type SettleState = 'paid' | 'already_paid' | 'refund_required' | 'mismatch' | 'unknown_reference' | 'not_payable' | 'pending' | 'failed';

/**
 * The only way an order becomes paid: ask Paystack directly about the transaction, then let the database check
 * amount + currency against what we charged and issue tickets exactly once. Browser success messages are never trusted.
 */
export async function settleReference(reference: string): Promise<{ state: SettleState; orderId?: string | undefined }> {
  const tx = await verifyTransaction(reference);
  if (tx.reference !== reference) throw new Error('Paystack returned a different reference than requested.');
  if (tx.status !== 'success') return { state: ['failed', 'abandoned', 'reversed'].includes(tx.status) ? 'failed' : 'pending' };
  const { data, error } = await supabaseAdmin.rpc('confirm_payment', {
    p_reference: reference, p_provider_tx_id: String(tx.id), p_amount_kobo: tx.amount, p_currency: tx.currency,
    p_channel: tx.channel ?? null, p_paid_at: tx.paid_at ?? null,
    p_raw: { id: tx.id, status: tx.status, reference: tx.reference, amount: tx.amount, currency: tx.currency, channel: tx.channel, gateway_response: tx.gateway_response },
  });
  if (error) throw new Error(`Payment could not be recorded: ${error.message}`);
  const result = data as { state: SettleState; order_id?: string };
  if (result.state === 'mismatch') console.error('PAYMENT AMOUNT MISMATCH', reference, JSON.stringify(data));
  return { state: result.state, orderId: result.order_id };
}
