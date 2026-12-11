import { useNavigate } from '@tanstack/react-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { CheckCircle2, LoaderCircle, MapPin, Ticket } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { fetchFilms, fetchScreenings, formatScreeningDate, formatTime, type Film, type Screening } from '@/lib/content';
import { customerFeeKobo, money, moneyKobo } from '@/lib/money';
import { NIGERIAN_STATES } from '@/lib/locations';
import { submitLocationEnquiry } from '@/lib/enquiries.functions';
import { startCheckout } from '@/lib/checkout.functions';

const NOT_LISTED = '__not_listed__';
const VIP_GOLD = '#c9a24b';

type PopupCallbacks = { onSuccess?: (tx: unknown) => void; onCancel?: () => void; onError?: (err: { message?: string }) => void };
declare global { interface Window { PaystackPop?: new () => { resumeTransaction: (accessCode: string, callbacks?: PopupCallbacks) => void } } }

let paystackScript: Promise<NonNullable<Window['PaystackPop']>> | null = null;
/** Loads Paystack's hosted popup script on demand. */
function loadPaystack() {
  paystackScript ??= new Promise((resolve, reject) => {
    if (window.PaystackPop) return resolve(window.PaystackPop);
    const el = document.createElement('script');
    el.src = 'https://js.paystack.co/v2/inline.js';
    el.async = true;
    el.onload = () => (window.PaystackPop ? resolve(window.PaystackPop) : reject(new Error('Paystack did not load')));
    el.onerror = () => { paystackScript = null; reject(new Error('Paystack did not load')); };
    document.head.appendChild(el);
  });
  return paystackScript;
}

type Hold = { reference: string; accessCode: string; token: string; expiresAt: string };

type BookingApi = { openBooking: (film?: Film | null) => void };
const BookingContext = createContext<BookingApi>({ openBooking: () => {} });
export const useBooking = () => useContext(BookingContext);

export function BookingProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [film, setFilm] = useState<Film | null>(null);
  const [request, setRequest] = useState(0);
  const openBooking = useCallback((f?: Film | null) => { setFilm(f ?? null); setOpen(true); setRequest((n) => n + 1); }, []);
  const api = useMemo(() => ({ openBooking }), [openBooking]);
  return (
    <BookingContext.Provider value={api}>
      {children}
      <BookingDialog open={open} request={request} initialFilm={film} onClose={() => setOpen(false)} />
    </BookingContext.Provider>
  );
}

function BookingDialog({ open, request, initialFilm, onClose }: { open: boolean; request: number; initialFilm: Film | null; onClose: () => void }) {
  const [film, setFilm] = useState<Film | null>(initialFilm);
  const [films, setFilms] = useState<Film[]>([]);
  const [screenings, setScreenings] = useState<Screening[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [state, setState] = useState('');
  const [city, setCity] = useState('');
  const [screeningId, setScreeningId] = useState('');
  const [quantity, setQuantity] = useState(1);          // Regular tickets
  const [vipQuantity, setVipQuantity] = useState(0);
  const [paying, setPaying] = useState<'idle' | 'starting' | 'popup'>('idle');
  const [payError, setPayError] = useState('');
  const [hold, setHold] = useState<Hold | null>(null);
  // Kept here, not only in the form: the form is removed from the page while Paystack is open.
  const [customer, setCustomer] = useState({ name: '', email: '', phone: '', consent: false });
  const navigate = useNavigate();

  useEffect(() => { if (open) setFilm(initialFilm); }, [open, initialFilm]);
  // Pressing "Get Tickets" again always brings the window back, even if Paystack never reported closing.
  useEffect(() => { setPaying('idle'); }, [request]);

  // Step 1 (no film chosen yet): list the films.
  useEffect(() => {
    if (!open || film) return;
    fetchFilms().then(setFilms).catch(() => setLoadError('Films could not be loaded. Please try again.'));
  }, [open, film]);

  // Look up screenings for the chosen film.
  useEffect(() => {
    if (!open || !film) return;
    let cancelled = false;
    setScreenings(null); setLoadError('');
    fetchScreenings(film.id).then((s) => { if (!cancelled) setScreenings(s); })
      .catch(() => { if (!cancelled) { setScreenings([]); setLoadError('Screenings could not be loaded. Please try again.'); } });
    return () => { cancelled = true; };
  }, [open, film]);

  const close = () => {
    onClose();
    setTimeout(() => { setFilm(null); setState(''); setCity(''); setScreeningId(''); setQuantity(1); setVipQuantity(0); setScreenings(null); setLoadError(''); setHold(null); setPayError(''); setPaying('idle'); setCustomer({ name: '', email: '', phone: '', consent: false }); }, 250);
  };

  const byState = useMemo(() => {
    const map = new Map<string, Screening[]>();
    for (const s of screenings ?? []) map.set(s.state, [...(map.get(s.state) ?? []), s]);
    return map;
  }, [screenings]);
  const cities = useMemo(() => [...new Set((byState.get(state) ?? []).map((s) => s.city))].sort(), [byState, state]);
  const inCity = useMemo(() => (byState.get(state) ?? []).filter((s) => s.city === city), [byState, state, city]);
  const selected = inCity.find((s) => s.id === screeningId) ?? null;
  const showEnquiry = Boolean(state) && (cities.length === 0 || city === NOT_LISTED);
  const vipPrice = selected?.vipPriceNgn ?? null;
  // Up to 8 tickets per order, Regular and VIP together, and never more than are left of either.
  const regularCount = selected ? Math.min(vipPrice === null ? Math.max(1, quantity) : quantity, selected.available, 8) : 0;
  const vipCount = selected && vipPrice !== null ? Math.min(vipQuantity, selected.vipAvailable, 8 - regularCount) : 0;
  const ticketCount = regularCount + vipCount;
  const subtotalNgn = selected ? selected.priceNgn * regularCount + (vipPrice ?? 0) * vipCount : 0;
  const subtotalKobo = subtotalNgn * 100;
  const feeKobo = ticketCount > 0 ? customerFeeKobo(subtotalKobo) : 0;

  async function openPopup(h: Hold) {
    setPaying('starting'); setPayError('');
    try {
      const Pop = await loadPaystack();
      // Close the booking window first: while it is open it blocks all clicks outside it, including on Paystack.
      setPaying('popup');
      new Pop().resumeTransaction(h.accessCode, {
        // The popup closing is only a hint. The tickets page asks the server to verify with Paystack.
        onSuccess: () => { close(); void navigate({ to: '/tickets/$reference', params: { reference: h.reference }, search: { t: h.token } }); },
        onCancel: () => setPaying('idle'),
        onError: (err) => { setPaying('idle'); setPayError(err?.message || 'The payment could not be completed. Please try again.'); },
      });
    } catch {
      setPaying('idle'); setPayError('The secure payment window could not be loaded. Check your connection and try again.');
    }
  }

  async function pay(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || ticketCount < 1) return;
    if (hold && new Date(hold.expiresAt).getTime() > Date.now()) return void openPopup(hold); // resume the same reservation
    if (hold) setHold(null); // the hold lapsed: reserve again below
    const f = new FormData(event.currentTarget);
    setPaying('starting'); setPayError(''); setHold(null);
    try {
      const r = await startCheckout({ data: {
        screeningId: selected.id, quantity: regularCount, vipQuantity: vipCount, name: String(f.get('name') ?? ''), email: String(f.get('email') ?? ''),
        phone: String(f.get('phone') ?? ''), marketingConsent: f.get('consent') === 'on', website: String(f.get('website') ?? ''),
      } });
      const h = { reference: r.reference, accessCode: r.accessCode, token: r.token, expiresAt: r.expiresAt };
      setHold(h);
      await openPopup(h);
    } catch (e) {
      setPaying('idle');
      setPayError(e instanceof Error && e.message && !e.message.startsWith('[') ? e.message : 'Please check your details and try again.');
    }
  }

  const title = !film ? 'Choose a film' : showEnquiry ? 'Bring it to your city' : 'Make it a movie night';
  const description = !film ? 'Pick the film you want to see.' : 'Choose your location and screening.';

  return (
    <Dialog open={open && paying !== 'popup'} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="booking-dialog">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>

        {!film && (
          <div className="grid gap-3">
            {loadError && <p role="alert" className="form-error">{loadError}</p>}
            {!loadError && films.length === 0 && <p className="booking-note">Loading films…</p>}
            {films.map((f) => (
              <Button key={f.id} variant="ghost" className="h-auto justify-start text-left p-3" onClick={() => setFilm(f)}>
                <img src={f.image} alt="" width={40} height={54} className="w-10 h-14 object-cover" />
                <span>{f.title}<span className="block text-xs text-muted-foreground mt-1">{[f.genre, f.duration].filter(Boolean).join(' · ')}</span></span>
              </Button>
            ))}
          </div>
        )}

        {film && (
          <>
            <div className="booking-film">
              <img src={film.image} alt={film.title} />
              <div>
                <h3>{film.title}</h3>
                <p>{[film.genre, film.duration, film.rating].filter(Boolean).join(' · ')}</p>
              </div>
              <Button type="button" variant="ghost" className="ml-auto text-xs" onClick={() => { setFilm(null); setState(''); setCity(''); setScreeningId(''); }}>Change film</Button>
            </div>

            {screenings === null ? (
              <p className="booking-note">Checking screenings…</p>
            ) : (
              <div className="booking-form">
                {loadError && <p role="alert" className="form-error">{loadError}</p>}
                <div className="field-grid">
                  <div className="field">
                    <label htmlFor="bk-state">State</label>
                    <select id="bk-state" value={state} onChange={(e) => { setState(e.target.value); setCity(''); setScreeningId(''); setHold(null); }}>
                      <option value="">Select your state</option>
                      {byState.size > 0 && <optgroup label="Screenings available">{NIGERIAN_STATES.filter((s) => byState.has(s)).map((s) => <option key={s} value={s}>{s}</option>)}</optgroup>}
                      <optgroup label={byState.size > 0 ? 'Other states' : 'All states'}>{NIGERIAN_STATES.filter((s) => !byState.has(s)).map((s) => <option key={s} value={s}>{s}</option>)}</optgroup>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="bk-city">City</label>
                    <select id="bk-city" value={city} disabled={!state || cities.length === 0} onChange={(e) => { setCity(e.target.value); setScreeningId(''); setHold(null); }}>
                      <option value="">{state && cities.length === 0 ? 'No screenings yet' : 'Select your city'}</option>
                      {cities.map((c) => <option key={c} value={c}>{c}</option>)}
                      {cities.length > 0 && <option value={NOT_LISTED}>My city isn’t listed</option>}
                    </select>
                  </div>
                </div>

                {showEnquiry && <LocationEnquiry film={film} state={state} initialCity={city === NOT_LISTED ? '' : city} onDone={close} />}

                {!showEnquiry && inCity.length > 0 && (
                  <fieldset className="grid gap-2" aria-label="Available screenings">
                    {inCity.map((s) => (
                      <button type="button" key={s.id} aria-pressed={s.id === screeningId} disabled={s.available + (s.vipPriceNgn === null ? 0 : s.vipAvailable) < 1}
                        onClick={() => { setScreeningId(s.id); setQuantity(s.available > 0 ? 1 : 0); setVipQuantity(s.available > 0 ? 0 : 1); setHold(null); setPayError(''); }}
                        className={`text-left border p-3 text-sm transition-colors ${s.id === screeningId ? 'border-primary bg-muted' : 'border-border hover:bg-muted'} disabled:opacity-50`}>
                        <span className="flex justify-between gap-3"><strong>{s.venueName}</strong><strong>{money(s.priceNgn)}</strong></span>
                        <span className="block text-xs text-muted-foreground mt-1">{s.address}</span>
                        <span className="flex justify-between text-xs mt-2">
                          <span>{formatScreeningDate(s.date)} · {formatTime(s.time)}</span>
                          <span className={s.available <= 10 ? 'text-primary' : 'text-muted-foreground'}>{s.available < 1 ? 'Sold out' : `${s.available} left`}</span>
                        </span>
                        {s.vipPriceNgn !== null && (
                          <span className="flex justify-between text-xs mt-2" style={{ color: VIP_GOLD }}>
                            <strong>VIP {money(s.vipPriceNgn)}</strong><span>{s.vipAvailable < 1 ? 'VIP sold out' : `${s.vipAvailable} VIP left`}</span>
                          </span>
                        )}
                      </button>
                    ))}
                  </fieldset>
                )}

                {selected && !showEnquiry && (
                  <>
                    {vipPrice === null ? (
                      <div className="field">
                        <label htmlFor="bk-qty">Tickets</label>
                        <CountSelect id="bk-qty" value={regularCount} min={1} max={Math.max(1, Math.min(8, selected.available))} onChange={(n) => { setQuantity(n); setHold(null); }} />
                      </div>
                    ) : (
                      <>
                        <div className="field-grid">
                          <div className="field">
                            <label htmlFor="bk-qty">Regular · {money(selected.priceNgn)}</label>
                            <CountSelect id="bk-qty" value={regularCount} min={0} max={Math.min(8 - vipCount, selected.available)} onChange={(n) => { setQuantity(n); setHold(null); }} />
                          </div>
                          <div className="field">
                            <label htmlFor="bk-vip" style={{ color: VIP_GOLD }}>VIP · {money(vipPrice)}</label>
                            <CountSelect id="bk-vip" value={vipCount} min={0} max={Math.min(8 - regularCount, selected.vipAvailable)} onChange={(n) => { setVipQuantity(n); setHold(null); }} />
                          </div>
                        </div>
                        {selected.vipPerks.length > 0 && (
                          <div className="border p-3 text-xs" style={{ borderColor: VIP_GOLD }}>
                            <strong style={{ color: VIP_GOLD }}>VIP perks</strong>
                            <ul className="mt-1 list-disc pl-4 text-muted-foreground">{selected.vipPerks.map((p) => <li key={p}>{p}</li>)}</ul>
                          </div>
                        )}
                        <p className="booking-note">Up to 8 tickets per order, Regular and VIP together.</p>
                      </>
                    )}
                    <p className="booking-note">
                      {[regularCount > 0 && `${regularCount} × ${money(selected.priceNgn)}${vipPrice === null ? '' : ' Regular'}`, vipCount > 0 && `${vipCount} × ${money(vipPrice ?? 0)} VIP`].filter(Boolean).join(' + ') || 'No tickets chosen'} = {money(subtotalNgn)} · Payment processing fee {moneyKobo(feeKobo)}
                    </p>
                    <div className="ticket-total"><span>Total · {ticketCount} {ticketCount === 1 ? 'ticket' : 'tickets'}</span><strong>{moneyKobo(subtotalKobo + feeKobo)}</strong></div>
                    <form className="booking-form" onSubmit={pay}>
                      <div className="field-grid">
                        <div className="field"><label htmlFor="bk-name">Full name</label><input id="bk-name" name="name" value={customer.name} onChange={(e) => setCustomer((c) => ({ ...c, name: e.target.value }))} minLength={2} maxLength={120} autoComplete="name" required readOnly={Boolean(hold)} disabled={paying !== 'idle'} /></div>
                        <div className="field"><label htmlFor="bk-email">Email address</label><input id="bk-email" name="email" value={customer.email} onChange={(e) => setCustomer((c) => ({ ...c, email: e.target.value }))} type="email" maxLength={254} autoComplete="email" required readOnly={Boolean(hold)} disabled={paying !== 'idle'} /></div>
                      </div>
                      <div className="field"><label htmlFor="bk-phone">Phone number</label><input id="bk-phone" name="phone" value={customer.phone} onChange={(e) => setCustomer((c) => ({ ...c, phone: e.target.value }))} type="tel" minLength={7} maxLength={24} autoComplete="tel" required readOnly={Boolean(hold)} disabled={paying !== 'idle'} /></div>
                      <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
                      <label className="flex items-start gap-2 text-xs text-muted-foreground"><input type="checkbox" name="consent" className="mt-0.5" checked={customer.consent} onChange={(e) => setCustomer((c) => ({ ...c, consent: e.target.checked }))} />Send me news about Veedea screenings. (Optional)</label>
                      {payError && <p role="alert" className="form-error">{payError}</p>}
                      {hold && paying === 'idle' && !payError && <p className="booking-note">Payment not completed. Your tickets are held for a few minutes: press the button to continue.</p>}
                      <Button variant="cinema" type="submit" disabled={paying !== 'idle' || ticketCount < 1} className="h-11">
                        {paying === 'idle' ? <Ticket /> : <LoaderCircle className="animate-spin" />}
                        {paying === 'starting' ? 'Opening secure payment…' : paying === 'popup' ? 'Waiting for payment…' : hold ? `Resume payment · ${moneyKobo(subtotalKobo + feeKobo)}` : `Pay ${moneyKobo(subtotalKobo + feeKobo)}`}
                      </Button>
                    </form>
                    <p className="booking-note">Your seats are held for 15 minutes while you pay securely with Paystack. The price is confirmed again by our server. Your tickets appear instantly after payment and are e-mailed to you.</p>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CountSelect({ id, value, min, max, onChange }: { id: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {Array.from({ length: Math.max(0, max) - min + 1 }, (_, i) => i + min).map((n) => <option key={n} value={n}>{n} {n === 1 ? 'ticket' : 'tickets'}</option>)}
    </select>
  );
}

/** Shown when a city has no screenings: an enquiry, never a purchase. */
function LocationEnquiry({ film, state, initialCity, onDone }: { film: Film; state: string; initialCity: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const f = new FormData(form);
    setBusy(true); setError('');
    try {
      await submitLocationEnquiry({ data: {
        fullName: String(f.get('fullName') ?? ''), email: String(f.get('email') ?? ''), phone: String(f.get('phone') ?? ''),
        state, city: String(f.get('city') ?? ''), filmId: film.id,
        ticketsInterested: Number(f.get('tickets') ?? 1), marketingConsent: f.get('consent') === 'on', website: String(f.get('website') ?? ''),
      } });
      setSent(true);
    } catch (e) {
      setError(e instanceof Error && e.message && !e.message.startsWith('[') ? e.message : 'Your request could not be sent. Please check your details and try again.');
    } finally { setBusy(false); }
  }

  if (sent) return (
    <div className="booking-success">
      <CheckCircle2 size={44} />
      <h3>Thank you. We’ve noted {state}.</h3>
      <p>This is a request, not a ticket purchase, and no payment was taken. We’ll let you know if a screening is planned near you.</p>
      <Button variant="cinema" onClick={onDone} className="w-full">Back to the site</Button>
    </div>
  );

  return (
    <form className="booking-form" onSubmit={submit}>
      <p className="booking-note"><MapPin size={12} className="inline mr-1" />Your city isn’t on our screening list just yet. Tell us where you’d love to watch <strong>{film.title}</strong>, and we’ll keep you updated as we expand.</p>
      <div className="field-grid">
        <div className="field"><label htmlFor="le-name">Full name</label><input id="le-name" name="fullName" minLength={2} maxLength={120} autoComplete="name" required /></div>
        <div className="field"><label htmlFor="le-email">Email address</label><input id="le-email" name="email" type="email" maxLength={254} autoComplete="email" required /></div>
      </div>
      <div className="field-grid">
        <div className="field"><label htmlFor="le-phone">Phone (optional)</label><input id="le-phone" name="phone" type="tel" maxLength={24} autoComplete="tel" /></div>
        <div className="field"><label htmlFor="le-city">City</label><input id="le-city" name="city" minLength={2} maxLength={80} defaultValue={initialCity} required /></div>
      </div>
      <div className="field"><label htmlFor="le-tickets">How many tickets would you want?</label><input id="le-tickets" name="tickets" type="number" min={1} max={500} defaultValue={2} required /></div>
      <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
      <label className="flex items-start gap-2 text-xs text-muted-foreground"><input type="checkbox" name="consent" className="mt-0.5" />Yes, email me when Veedea plans a screening in my area. (Optional. We won’t send marketing without it.)</label>
      {error && <p role="alert" className="form-error">{error}</p>}
      <Button variant="cinema" type="submit" disabled={busy} className="h-11">{busy ? <LoaderCircle className="animate-spin" /> : <MapPin />}{busy ? 'Sending…' : 'Tell us where'}</Button>
    </form>
  );
}
