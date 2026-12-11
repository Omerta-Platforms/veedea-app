import { createFileRoute, Link } from '@tanstack/react-router';
import { Mail, MapPin, Phone } from 'lucide-react';
import { PageShell } from '@/components/site';
import { fetchFilms, fetchScreenings, fetchVenues, formatScreeningDate, formatTime, type Film, type Screening, type Venue } from '@/lib/content';
import { money } from '@/lib/money';

export const Route = createFileRoute('/cinemas')({
  loader: async () => {
    const [venues, screenings, films] = await Promise.all([
      fetchVenues().catch((e) => { console.error(e); return [] as Venue[]; }),
      fetchScreenings().catch((e) => { console.error(e); return [] as Screening[]; }),
      fetchFilms().catch((e) => { console.error(e); return [] as Film[]; }),
    ]);
    return { venues, screenings, films };
  },
  head: () => ({ meta: [
    { title: 'Cinemas & Screenings — Veedea' },
    { name: 'description', content: 'Find Veedea screenings at partner cinemas and special events near you.' },
    { property: 'og:title', content: 'Cinemas & Screenings — Veedea' }, { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary_large_image' },
  ] }),
  component: Cinemas,
});

function Cinemas() {
  const { venues, screenings, films } = Route.useLoaderData();
  const filmById = new Map(films.map((f: Film) => [f.id, f]));
  const forVenue = (v: Venue) => screenings.filter((s: Screening) => (v.kind === 'cinema' ? s.cinemaId === v.id : s.eventId === v.id));
  return (
    <PageShell active="Cinemas">
      <div className="page-heading">
        <div className="eyebrow red">CINEMAS &amp; EVENTS</div>
        <h1>Find a screening near you.</h1>
        <p>Watch Veedea films at our partner cinemas and at special screening events across Nigeria.</p>
      </div>
      <section className="section">
        {venues.length === 0 ? (
          <p className="empty-results">Screening locations will be announced soon. Choose a film and tell us where you’d like to watch it.</p>
        ) : (
          <div className="editorial-grid">
            {venues.map((v: Venue) => {
              const list = forVenue(v);
              return (
                <article key={`${v.kind}-${v.id}`} className="editorial-card">
                  {v.image && <div className="editorial-image"><img src={v.image} alt={v.name} loading="lazy" width={1200} height={800} /></div>}
                  <div className="eyebrow">{v.city}, {v.state}{v.kind === 'event' ? ' · VEEDEA EVENT' : ''}</div>
                  <h3>{v.name}</h3>
                  {v.description && <p>{v.description}</p>}
                  <p><MapPin size={12} className="inline mr-1" />{v.address}</p>
                  {v.phone && <p><Phone size={12} className="inline mr-1" /><a href={`tel:${v.phone.replace(/[^+\d]/g, '')}`}>{v.phone}</a></p>}
                  {v.email && <p><Mail size={12} className="inline mr-1" /><a href={`mailto:${v.email}`}>{v.email}</a></p>}
                  <div className="grid gap-2 mt-2">
                    {list.length === 0 ? <p className="booking-note">No screenings scheduled right now.</p> : list.map((s: Screening) => {
                      const film = filmById.get(s.filmId);
                      return film ? (
                        <Link key={s.id} to="/films/$slug" params={{ slug: film.slug }} className="text-link text-sm">
                          {film.title} · {formatScreeningDate(s.date)} · {formatTime(s.time)} · {money(s.priceNgn)}{s.vipPriceNgn !== null && ` · VIP ${money(s.vipPriceNgn)}`}
                        </Link>
                      ) : null;
                    })}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </PageShell>
  );
}
