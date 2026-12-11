import { createFileRoute, Link, notFound } from '@tanstack/react-router';
import { useState } from 'react';
import { ArrowUpRight, MapPin, Play, Ticket } from 'lucide-react';
import { PageShell } from '@/components/site';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { useBooking } from '@/components/booking-dialog';
import { fetchFilmBySlug, fetchScreenings, formatScreeningDate, formatTime, trailerEmbedUrl, type Screening } from '@/lib/content';
import { money } from '@/lib/money';

export const Route = createFileRoute('/films/$slug')({
  loader: async ({ params }) => {
    const film = await fetchFilmBySlug(params.slug);
    if (!film) throw notFound();
    const screenings = await fetchScreenings(film.id).catch((e) => { console.error(e); return [] as Screening[]; });
    return { film, screenings };
  },
  head: ({ loaderData }) => {
    const film = loaderData?.film;
    if (!film) return { meta: [{ title: 'Film not found — Veedea' }] };
    const description = film.description || film.tagline;
    return { meta: [
      { title: `${film.title} — Veedea` }, { name: 'description', content: description },
      { property: 'og:title', content: `${film.title} — Veedea` }, { property: 'og:description', content: description },
      { property: 'og:type', content: 'video.movie' }, ...(film.banner ? [{ property: 'og:image', content: film.banner }] : []),
      { name: 'twitter:card', content: 'summary_large_image' },
    ] };
  },
  component: FilmDetail,
});

function FilmDetail() {
  const { film, screenings } = Route.useLoaderData();
  const { openBooking } = useBooking();
  const [trailer, setTrailer] = useState(false);
  const embed = film.trailerUrl ? trailerEmbedUrl(film.trailerUrl) : null;
  const facts: [string, string][] = ([
    ['Director', film.director], ['Producer', film.producer],
    ['Cast', film.cast.map((c) => (c.role ? `${c.name} (${c.role})` : c.name)).join(', ')],
    ['Production', film.productionInfo],
    ['Release', film.releaseDate ? new Date(`${film.releaseDate}T12:00:00`).toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' }) : ''],
  ] as [string, string][]).filter(([, v]) => v);
  const places = [...new Set(screenings.map((s: Screening) => `${s.city}, ${s.state}`))];

  return (
    <PageShell active="Our Films">
      <div className="page-heading">
        <div className="eyebrow red">A VEEDEA ORIGINAL</div>
        <h1>{film.title}</h1>
        {film.tagline && <p>{film.tagline}</p>}
      </div>
      <section className="section detail-layout">
        <img src={film.banner || film.image} alt={`${film.title} artwork`} width={1920} height={1024} />
        <div className="detail-copy story-copy">
          <div className="booking-film">
            {film.image && <img src={film.image} alt={`${film.title} poster`} />}
            <div>
              <div className="film-meta">{film.year && <span>{film.year}</span>}{film.rating && <span className="rating">{film.rating}</span>}{film.duration && <span>{film.duration}</span>}{film.genre && <span>{film.genre}</span>}{film.ratingScore !== null && <span><span className="text-gold">★</span> {film.ratingScore.toFixed(1)}</span>}</div>
            </div>
          </div>
          {film.long.split(/\n{2,}/).map((p: string, i: number) => <p key={i}>{p}</p>)}
          {facts.length > 0 && <dl className="grid gap-2 text-sm">{facts.map(([k, v]) => <div key={k} className="flex gap-3"><dt className="w-24 shrink-0 text-muted-foreground">{k}</dt><dd>{v}</dd></div>)}</dl>}
          <div className="hero-buttons">
            <Button variant="cinema" onClick={() => openBooking(film)}><Ticket /> Get tickets <ArrowUpRight /></Button>
            {film.trailerUrl && (embed
              ? <Button variant="cinemaOutline" onClick={() => setTrailer(true)}><Play /> Watch trailer</Button>
              : <Button variant="cinemaOutline" asChild><a href={film.trailerUrl} target="_blank" rel="noopener noreferrer"><Play /> Watch trailer</a></Button>)}
          </div>
        </div>
      </section>

      <section className="section border-t border-border">
        <div className="section-head"><div><div className="eyebrow red"><span className="line" /> WHERE TO WATCH</div><h2>Screenings</h2></div></div>
        {screenings.length === 0 ? (
          <div className="booking-success"><MapPin size={36} /><h3>No screenings scheduled yet.</h3><p>Tell us where you’d love to watch {film.title} and we’ll keep you updated.</p><Button variant="cinema" onClick={() => openBooking(film)}>Request a screening</Button></div>
        ) : (
          <>
            <p className="booking-note mb-4">Showing in {places.join(' · ')}</p>
            <div className="editorial-grid">
              {screenings.map((s: Screening) => (
                <article key={s.id} className="editorial-card">
                  <div className="eyebrow">{s.city}, {s.state}{s.type === 'veedea_event' ? ' · VEEDEA EVENT' : ''}</div>
                  <h3>{s.venueName}</h3>
                  <p>{s.address}</p>
                  <p>{formatScreeningDate(s.date)} · {formatTime(s.time)}</p>
                  <p><strong>{money(s.priceNgn)}</strong> · {s.available < 1 ? 'Sold out' : `${s.available} tickets left`}</p>
                  {s.vipPriceNgn !== null && <p style={{ color: '#c9a24b' }}><strong>VIP {money(s.vipPriceNgn)}</strong> · {s.vipAvailable < 1 ? 'Sold out' : `${s.vipAvailable} left`}</p>}
                  <Button variant="cinemaOutline" disabled={s.available + (s.vipPriceNgn === null ? 0 : s.vipAvailable) < 1} onClick={() => openBooking(film)}><Ticket /> Book this screening</Button>
                </article>
              ))}
            </div>
          </>
        )}
        <p className="booking-note mt-6"><Link to="/films" className="text-link">← All films</Link></p>
      </section>

      {embed && (
        <Dialog open={trailer} onOpenChange={setTrailer}>
          <DialogContent className="booking-dialog" style={{ maxWidth: 860 }}>
            <DialogTitle>{film.title} — trailer</DialogTitle>
            <DialogDescription>Official trailer</DialogDescription>
            {trailer && <div style={{ aspectRatio: '16 / 9' }}><iframe src={embed} title={`${film.title} trailer`} className="w-full h-full" allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" /></div>}
          </DialogContent>
        </Dialog>
      )}
    </PageShell>
  );
}
