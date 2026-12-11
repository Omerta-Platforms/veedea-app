import { createFileRoute, Link } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, LoaderCircle, Printer, TriangleAlert } from 'lucide-react';
import { PageShell } from '@/components/site';
import { Button } from '@/components/ui/button';
import { TicketCard, type TicketView } from '@/components/ticket-card';
import { useSiteImage } from '@/components/site-content';
import { confirmPayment, getTicketOrder } from '@/lib/checkout.functions';
import { downloadTicketsPdf } from '@/lib/ticket-pdf';
import { moneyKobo } from '@/lib/money';
import type { TicketBundle } from '@/lib/tickets.server';

type Search = { t?: string; s?: string };

export const Route = createFileRoute('/tickets/$reference')({
  validateSearch: (s: Record<string, unknown>): Search => ({ ...(typeof s['t'] === 'string' ? { t: s['t'] } : {}), ...(typeof s['s'] === 'string' ? { s: s['s'] } : {}) }),
  head: () => ({ meta: [{ title: 'Your tickets — Veedea' }, { name: 'robots', content: 'noindex, nofollow' }, { name: 'referrer', content: 'no-referrer' }] }),
  component: TicketsPage,
});

function TicketsPage() {
  const { reference } = Route.useParams();
  const search = Route.useSearch();
  const logo = useSiteImage('brand_logo');
  const [bundle, setBundle] = useState<TicketBundle | null>(null);
  const [phase, setPhase] = useState<'loading' | 'confirming' | 'ready' | 'missing' | 'timeout'>('loading');
  const [busy, setBusy] = useState(false);
  const stop = useRef(false);

  const access = useCallback(() => ({ reference, ...(search.t ? { token: search.t } : {}), ...(search.s ? { sig: search.s } : {}) }), [reference, search.t, search.s]);

  useEffect(() => {
    stop.current = false;
    (async () => {
      const first = await getTicketOrder({ data: access() }).catch(() => ({ bundle: null }));
      if (stop.current) return;
      if (!first.bundle) return setPhase('missing');
      setBundle(first.bundle);
      if (first.bundle.order.status !== 'pending') return setPhase('ready');
      setPhase('confirming');
      // The customer just came back from the payment popup: ask the server to verify with Paystack, repeatedly for slow methods like bank transfer.
      for (let attempt = 0; attempt < 40 && !stop.current; attempt++) {
        const r = await confirmPayment({ data: access() }).catch(() => null);
        if (r?.bundle) setBundle(r.bundle);
        if (r?.bundle && r.bundle.order.status !== 'pending') return setPhase('ready');
        await new Promise((res) => setTimeout(res, 3000));
      }
      if (!stop.current) setPhase('timeout');
    })();
    return () => { stop.current = true; };
  }, [access]);

  const views: TicketView[] = bundle ? bundle.tickets.map((tk) => ({
    film: bundle.film, screening: bundle.screening, holder: bundle.order.customer_name, seat: tk.seat_number, of: bundle.tickets.length,
    code: tk.code, shortRef: tk.short_ref, status: tk.status, design: bundle.design,
    tier: tk.tier, perks: bundle.screening.vip_perks,
  })) : [];

  async function download() {
    if (!bundle) return;
    setBusy(true);
    try { await downloadTicketsPdf(views, logo.url, `veedea-tickets-${bundle.order.reference}.pdf`); } finally { setBusy(false); }
  }

  const status = bundle?.order.status;
  return (
    <PageShell active="Our Films">
      <div className="page-heading no-print">
        <div className="eyebrow red">{status === 'paid' ? 'BOOKING CONFIRMED' : 'YOUR BOOKING'}</div>
        <h1>{status === 'paid' ? 'Your tickets' : 'Your booking'}</h1>
        {bundle && <p>Order {bundle.order.reference}</p>}
      </div>
      <section className="section">
        {(phase === 'loading' || phase === 'confirming') && (
          <div className="booking-success"><LoaderCircle className="animate-spin" size={40} /><h3>{phase === 'loading' ? 'Finding your booking…' : 'Confirming your payment…'}</h3><p>This usually takes a few seconds. Please keep this page open.</p></div>
        )}
        {phase === 'timeout' && (
          <div className="booking-success"><TriangleAlert size={40} /><h3>We’re still waiting for your bank.</h3><p>If you have been charged, your tickets will appear here and be e-mailed to you once the payment is confirmed. You can safely close this page and return to this link later.</p></div>
        )}
        {phase === 'missing' && (
          <div className="booking-success"><TriangleAlert size={40} /><h3>We couldn’t open these tickets.</h3><p>The link may be incomplete. Use the link in your confirmation e-mail, or look your order up with its reference.</p><Button variant="cinema" asChild><Link to="/my-tickets">Find my tickets</Link></Button></div>
        )}
        {phase === 'ready' && bundle && (
          <>
            {status === 'paid' && (
              <div className="booking-success no-print"><CheckCircle2 size={44} /><h3>Payment confirmed. Enjoy the film!</h3>
                <p>{bundle.order.quantity} {bundle.order.quantity === 1 ? 'ticket' : 'tickets'}{bundle.order.vip_quantity > 0 ? ` (${bundle.order.vip_quantity} VIP)` : ''} for {bundle.film.title} · {moneyKobo(bundle.order.total_kobo)} paid. Each ticket has its own QR code; show it at the entrance.</p></div>
            )}
            {status === 'refund_required' && (
              <div className="booking-success"><TriangleAlert size={44} /><h3>Your payment arrived after the seats were released.</h3><p>The screening sold out before your payment was confirmed, so no tickets were issued. Your payment will be refunded; contact us with order {bundle.order.reference} if you need help.</p></div>
            )}
            {(status === 'expired' || status === 'cancelled') && (
              <div className="booking-success"><TriangleAlert size={44} /><h3>This booking wasn’t completed.</h3><p>The seats were released because payment was not received in time. You haven’t been charged. Please start again.</p><Button variant="cinema" asChild><Link to="/films">Browse films</Link></Button></div>
            )}
            {status === 'refunded' && <div className="booking-success"><TriangleAlert size={44} /><h3>This order has been refunded.</h3></div>}
            {status === 'paid' && (
              <>
                <div className="hero-buttons no-print" style={{ marginBottom: 24 }}>
                  <Button variant="cinema" onClick={download} disabled={busy}>{busy ? <LoaderCircle className="animate-spin" /> : <Download />} Download tickets (PDF)</Button>
                  <Button variant="cinemaOutline" onClick={() => window.print()}><Printer /> Print</Button>
                </div>
                <div className="grid gap-6">{views.map((v) => <TicketCard key={v.shortRef} t={v} />)}</div>
                <p className="booking-note no-print mt-6">Keep this page’s link, or use “My tickets” with your order reference and e-mail, to come back to your tickets any time.</p>
              </>
            )}
          </>
        )}
      </section>
    </PageShell>
  );
}
