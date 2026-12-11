import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { LoaderCircle, Search } from 'lucide-react';
import { PageShell } from '@/components/site';
import { Button } from '@/components/ui/button';
import { lookupTickets } from '@/lib/checkout.functions';

export const Route = createFileRoute('/my-tickets')({
  head: () => ({ meta: [{ title: 'Find my tickets — Veedea' }, { name: 'robots', content: 'noindex' }] }),
  component: MyTickets,
});

function MyTickets() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setError('');
    try {
      const { path } = await lookupTickets({ data: { reference: String(f.get('reference') ?? ''), email: String(f.get('email') ?? '') } });
      await navigate({ href: path });
    } catch (err) {
      setError(err instanceof Error && err.message && !err.message.startsWith('[') ? err.message : 'Please check the reference and e-mail and try again.');
    } finally { setBusy(false); }
  }
  return (
    <PageShell active="Our Films">
      <div className="page-heading"><div className="eyebrow red">GUEST ACCESS</div><h1>Find my tickets</h1><p>Bought tickets without an account? Enter your order reference (it starts with VD-) and the e-mail you used.</p></div>
      <section className="section" style={{ maxWidth: 560 }}>
        <form className="booking-form" onSubmit={submit}>
          <div className="field"><label htmlFor="mt-ref">Order reference</label><input id="mt-ref" name="reference" placeholder="VD-XXXXXXXXXXXXXX" required minLength={6} maxLength={60} autoComplete="off" /></div>
          <div className="field"><label htmlFor="mt-email">E-mail used at checkout</label><input id="mt-email" name="email" type="email" required maxLength={254} autoComplete="email" /></div>
          {error && <p role="alert" className="form-error">{error}</p>}
          <Button variant="cinema" type="submit" disabled={busy} className="h-11">{busy ? <LoaderCircle className="animate-spin" /> : <Search />} Find my tickets</Button>
        </form>
      </section>
    </PageShell>
  );
}
