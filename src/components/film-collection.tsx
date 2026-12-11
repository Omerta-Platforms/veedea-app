import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, Ticket } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Film } from '@/lib/content';
import { useBooking } from './booking-dialog';

function statusLabel(f: Film) {
  if (f.isFeatured) return 'Featured release';
  return f.isUpcoming ? 'Coming soon' : 'In cinemas';
}

export function FilmCollection({ films, showFilters = true, search = '' }: { films: Film[]; showFilters?: boolean; search?: string }) {
  const [filter, setFilter] = useState('All films');
  const { openBooking } = useBooking();
  const genres = ['All films', ...new Set(films.flatMap((f) => f.genres))];
  const term = search.trim().toLowerCase();
  const visible = films.filter((f) => (filter === 'All films' || f.genres.includes(filter)) && `${f.title} ${f.genre}`.toLowerCase().includes(term));
  return (
    <>
      {showFilters && genres.length > 2 && (
        <div className="filter-bar" aria-label="Filter by genre">
          {genres.map((g) => <Button key={g} variant={filter === g ? 'secondary' : 'ghost'} aria-pressed={filter === g} onClick={() => setFilter(g)}>{g}</Button>)}
        </div>
      )}
      {visible.length ? (
        <div className="film-grid">
          {visible.map((f) => (
            <article key={f.id} className="film-card">
              <div className="poster">
                <img src={f.image} alt={`Scene from ${f.title}`} loading="lazy" width={768} height={1024} />
                <span className="status">{statusLabel(f)}</span>
                <div className="poster-title"><small>A VEEDEA ORIGINAL</small><h3>{f.title}</h3><p>{f.tagline}</p></div>
                <Button variant="ghost" size="icon" className="absolute right-3 bottom-3 z-10" asChild>
                  <Link to="/films/$slug" params={{ slug: f.slug }} aria-label={`About ${f.title}`} title={`About ${f.title}`}><ArrowUpRight /></Link>
                </Button>
              </div>
              <div className="card-info">
                <div><h3>{f.title}</h3><p>{[f.genre, f.duration, f.year].filter(Boolean).join(' · ')}</p></div>
                <Button variant="cinemaOutline" onClick={() => openBooking(f)}><Ticket /> Get tickets</Button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <p className="empty-results">{films.length ? 'No films found. Try a different title or genre.' : 'New films are on the way. Check back soon.'}</p>
      )}
    </>
  );
}
