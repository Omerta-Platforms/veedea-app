import { createFileRoute } from '@tanstack/react-router';
import { createHash } from 'node:crypto';

/**
 * Paystack → Veedea. The body is signed; we check the signature, ignore repeats, then ask Paystack
 * directly whether the transaction succeeded before any ticket is issued.
 */
export const Route = createFileRoute('/api/public/paystack-webhook')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { validWebhookSignature, settleReference } = await import('@/lib/paystack.server');
        const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
        const { processNotifications } = await import('@/lib/email.server');
        if (!process.env['PAYSTACK_SECRET_KEY']) return new Response('Not configured.', { status: 503 });

        const raw = await request.text();
        if (!validWebhookSignature(raw, request.headers.get('x-paystack-signature'))) return new Response('Invalid signature.', { status: 401 });

        let event: { event?: unknown; data?: { id?: unknown; reference?: unknown } };
        try { event = JSON.parse(raw); } catch { return new Response('Bad request.', { status: 400 }); }
        if (event.event !== 'charge.success' || typeof event.data?.reference !== 'string') return new Response('Ignored.', { status: 200 });

        const reference = event.data.reference;
        const key = createHash('sha256').update(`${event.event}:${String(event.data.id ?? '')}:${reference}`).digest('hex');
        const { data: fresh, error } = await supabaseAdmin.rpc('begin_webhook_event', { p_key: key, p_event: String(event.event), p_reference: reference });
        if (error) return new Response('Try again.', { status: 500 });
        if (fresh === false) return new Response('Duplicate.', { status: 200 });

        // A signed event for a payment this site never started (e.g. another product on the same Paystack account): acknowledge and ignore.
        const { data: known } = await supabaseAdmin.from('ticket_orders').select('id').eq('reference', reference).maybeSingle();
        if (!known) { await supabaseAdmin.rpc('finish_webhook_event', { p_key: key, p_outcome: 'unknown_reference' }); return new Response('Unknown reference.', { status: 200 }); }

        try {
          const result = await settleReference(reference);
          await supabaseAdmin.rpc('finish_webhook_event', { p_key: key, p_outcome: result.state });
          if (result.state === 'paid') await processNotifications(5).catch((e) => console.error('email send failed', e));
          return new Response(result.state, { status: 200 });
        } catch (e) {
          console.error('Webhook processing failed', reference, e instanceof Error ? e.message : e);
          return new Response('Try again.', { status: 500 }); // not marked processed, so Paystack's retry is accepted
        }
      },
    },
  },
});
