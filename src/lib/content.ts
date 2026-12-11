import { supabase } from '@/integrations/supabase/client';

/* ------------------------------------------------------------------ films */
export interface CastMember { name: string; role?: string }

export interface Film {
  id: string;
  slug: string;
  title: string;
  genre: string;          // display string, e.g. "Thriller / Crime"
  genres: string[];
  year: string;
  duration: string;       // display string, e.g. "1h 58m"
  durationMinutes: number | null;
  rating: string;         // age classification
  ratingScore: number | null;
  image: string;          // poster
  banner: string;
  tagline: string;
  description: string;    // short text used in the hero and cards
  long: string;           // full synopsis
  trailerUrl: string;
  releaseDate: string | null;
  director: string;
  producer: string;
  productionInfo: string;
  cast: CastMember[];
  isFeatured: boolean;
  isUpcoming: boolean;
}

type Row = Record<string, unknown>;
const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);

export function formatDuration(minutes: number | null | undefined): string {
  if (!minutes || minutes <= 0) return '';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`;
}

function parseCast(value: unknown): CastMember[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === 'string') return item.trim() ? [{ name: item.trim() }] : [];
    if (item && typeof item === 'object' && typeof (item as Row).name === 'string') {
      const r = item as Row;
      return [{ name: str(r.name).trim(), role: str(r.role).trim() || undefined }];
    }
    return [];
  });
}

export function mapFilm(row: Row, today = new Date().toISOString().slice(0, 10)): Film {
  const genres = Array.isArray(row.genres) ? (row.genres as unknown[]).filter((g): g is string => typeof g === 'string') : [];
  const release = typeof row.release_date === 'string' ? row.release_date : null;
  const full = str(row.description);
  const short = str(row.short_description) || (full.length > 220 ? `${full.slice(0, 217).trimEnd()}…` : full);
  const poster = str(row.poster_url);
  const minutes = typeof row.duration_minutes === 'number' ? row.duration_minutes : null;
  return {
    id: str(row.id), slug: str(row.slug), title: str(row.title),
    genre: genres.join(' / '), genres,
    year: release ? release.slice(0, 4) : '',
    duration: formatDuration(minutes), durationMinutes: minutes,
    rating: str(row.age_rating),
    ratingScore: typeof row.rating_score === 'number' ? row.rating_score : row.rating_score ? Number(row.rating_score) : null,
    image: poster, banner: str(row.banner_url) || poster,
    tagline: str(row.tagline), description: short, long: full || short,
    trailerUrl: str(row.trailer_url), releaseDate: release,
    director: str(row.director), producer: str(row.producer), productionInfo: str(row.production_info),
    cast: parseCast(row.cast_members),
    isFeatured: row.is_featured === true,
    isUpcoming: release !== null && release > today,
  };
}

/** Published films, with the featured film first (it takes the hero's first slide). */
export function orderFilms(films: Film[]): Film[] {
  return [...films].sort((a, b) => Number(b.isFeatured) - Number(a.isFeatured));
}

export async function fetchFilms(): Promise<Film[]> {
  const { data, error } = await supabase.from('films').select('*').eq('is_published', true)
    .order('sort_order', { ascending: true }).order('release_date', { ascending: false });
  if (error) throw new Error(`Films could not be loaded: ${error.message}`);
  return orderFilms((data ?? []).map((r) => mapFilm(r as Row)));
}

export async function fetchFilmBySlug(slug: string): Promise<Film | null> {
  const { data, error } = await supabase.from('films').select('*').eq('slug', slug).eq('is_published', true).maybeSingle();
  if (error) throw new Error(`Film could not be loaded: ${error.message}`);
  return data ? mapFilm(data as Row) : null;
}

/* ------------------------------------------------------------ screenings */
export interface Screening {
  id: string;
  filmId: string;
  type: 'partner_cinema' | 'veedea_event';
  cinemaId: string | null;
  eventId: string | null;
  venueName: string;
  address: string;
  city: string;
  state: string;
  date: string;       // YYYY-MM-DD
  time: string;       // HH:MM
  startsAt: string;
  priceNgn: number;   // price a customer pays per ticket right now (promo applied while valid)
  regularPriceNgn: number;
  available: number;           // Regular seats left
  vipPriceNgn: number | null;  // null when this screening has no VIP
  vipAvailable: number;
  vipPerks: string[];
}

export function effectivePriceNgn(row: { ticket_price_ngn: number; promo_price_ngn: number | null; promo_ends_at: string | null }, now = Date.now()): number {
  const promoLive = row.promo_price_ngn != null && (!row.promo_ends_at || new Date(row.promo_ends_at).getTime() > now);
  return promoLive ? (row.promo_price_ngn as number) : row.ticket_price_ngn;
}

export function mapScreening(r: Row, now = Date.now()): Screening {
  const price = r as unknown as { ticket_price_ngn: number; promo_price_ngn: number | null; promo_ends_at: string | null };
  return {
    id: str(r.id), filmId: str(r.film_id), type: r.screening_type === 'veedea_event' ? 'veedea_event' : 'partner_cinema',
    cinemaId: (r.cinema_id as string | null) ?? null, eventId: (r.event_id as string | null) ?? null,
    venueName: str(r.venue_name), address: str(r.address), city: str(r.city), state: str(r.state),
    date: str(r.screening_date), time: str(r.screening_time).slice(0, 5), startsAt: str(r.starts_at),
    priceNgn: effectivePriceNgn(price, now), regularPriceNgn: Number(r.ticket_price_ngn),
    available: Math.max(0, Number(r.capacity) - Number(r.sold_count) - Number(r.reserved_count)),
    vipPriceNgn: Number(r.vip_capacity) > 0 && r.vip_price_ngn ? Number(r.vip_price_ngn) : null,
    vipAvailable: Math.max(0, Number(r.vip_capacity ?? 0) - Number(r.vip_sold_count ?? 0) - Number(r.vip_reserved_count ?? 0)),
    vipPerks: str(r.vip_perks).split('\n').map((p) => p.trim()).filter(Boolean),
  };
}

const SCREENING_COLUMNS = 'id,film_id,screening_type,cinema_id,event_id,venue_name,address,city,state,screening_date,screening_time,starts_at,ticket_price_ngn,promo_price_ngn,promo_ends_at,capacity,sold_count,reserved_count,vip_price_ngn,vip_capacity,vip_sold_count,vip_reserved_count,vip_perks';

export async function fetchScreenings(filmId?: string): Promise<Screening[]> {
  let q = supabase.from('screenings').select(SCREENING_COLUMNS).eq('status', 'published').gt('starts_at', new Date().toISOString()).order('starts_at');
  if (filmId) q = q.eq('film_id', filmId);
  const { data, error } = await q;
  if (error) throw new Error(`Screenings could not be loaded: ${error.message}`);
  return (data ?? []).map((r) => mapScreening(r as Row));
}

/* ----------------------------------------------------------------- venues */
export interface Venue {
  id: string;
  kind: 'cinema' | 'event';
  name: string;
  description: string;
  image: string;
  state: string;
  city: string;
  address: string;
  phone: string;
  email: string;
  website: string;
}

export async function fetchVenues(): Promise<Venue[]> {
  const [cinemas, events] = await Promise.all([
    supabase.from('cinemas').select('*').eq('is_active', true).order('state').order('city').order('name'),
    supabase.from('events').select('*').eq('is_published', true).order('title'),
  ]);
  if (cinemas.error) throw new Error(`Cinemas could not be loaded: ${cinemas.error.message}`);
  if (events.error) throw new Error(`Events could not be loaded: ${events.error.message}`);
  const c = (cinemas.data ?? []).map((r): Venue => ({
    id: str(r.id), kind: 'cinema', name: str(r.name), description: str(r.description), image: str(r.image_url),
    state: str(r.state), city: str(r.city), address: str(r.address), phone: str(r.phone), email: str(r.email), website: str(r.website),
  }));
  const e = (events.data ?? []).map((r): Venue => ({
    id: str(r.id), kind: 'event', name: str(r.title), description: str(r.description), image: str(r.artwork_url),
    state: str(r.state), city: str(r.city), address: `${str(r.venue_name)}, ${str(r.address)}`, phone: '', email: '', website: '',
  }));
  return [...c, ...e];
}

/* ---------------------------------------------------- website images & text */
export interface SiteImage { url: string; alt: string }
export interface SiteContact { email: string; phone: string; address: string; hours: string }
export interface SiteSocial { instagram: string; facebook: string; x: string; youtube: string; tiktok: string }
export interface SiteChrome { media: Record<string, SiteImage>; contact: SiteContact; social: SiteSocial }

// Images that ship with the site. Used until a replacement is uploaded in the dashboard, so the layout never shows a broken image.
export const DEFAULT_MEDIA: Record<string, SiteImage> = {
  brand_logo: { url: '/assets/veedea-logo.webp', alt: 'Veedea' },
  home_cinema_band: { url: '/assets/cinema.jpg', alt: 'Rows of red velvet seats in a cinema' },
  home_production_story: { url: '/assets/production.jpg', alt: 'A vintage movie camera in a production studio' },
  about_production: { url: '/assets/production.jpg', alt: 'Movie camera in a film studio' },
  about_craft: { url: '/assets/film.jpg', alt: 'Film projection and cinema craft' },
};

const EMPTY_CONTACT: SiteContact = { email: '', phone: '', address: '', hours: '' };
const EMPTY_SOCIAL: SiteSocial = { instagram: '', facebook: '', x: '', youtube: '', tiktok: '' };

export function buildChrome(media: Row[], settings: Row[]): SiteChrome {
  const merged: Record<string, SiteImage> = { ...DEFAULT_MEDIA };
  for (const m of media) {
    const url = str(m.image_url);
    if (url) merged[str(m.slot)] = { url, alt: str(m.alt_text) || DEFAULT_MEDIA[str(m.slot)]?.alt || '' };
  }
  const pick = <T extends object>(key: string, empty: T): T => {
    const row = settings.find((s) => s.key === key);
    const value = row?.value;
    return value && typeof value === 'object' ? { ...empty, ...(value as Partial<T>) } : empty;
  };
  return { media: merged, contact: pick('contact', EMPTY_CONTACT), social: pick('social', EMPTY_SOCIAL) };
}

export const DEFAULT_CHROME: SiteChrome = buildChrome([], []);

export async function fetchSiteChrome(): Promise<SiteChrome> {
  try {
    const [media, settings] = await Promise.all([
      supabase.from('website_media').select('slot,image_url,alt_text'),
      supabase.from('site_settings').select('key,value').in('key', ['contact', 'social']),
    ]);
    if (media.error || settings.error) throw new Error((media.error ?? settings.error)?.message);
    return buildChrome((media.data ?? []) as Row[], (settings.data ?? []) as Row[]);
  } catch (e) {
    console.error('Site images and settings could not be loaded; using defaults.', e);
    return DEFAULT_CHROME;
  }
}

/* ---------------------------------------------------------------- trailers */
/** Turns a YouTube or Vimeo link into an embeddable URL. Returns null for anything else. */
export function trailerEmbedUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') return `https://www.youtube-nocookie.com/embed/${u.pathname.slice(1)}`;
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      const id = u.searchParams.get('v') ?? (u.pathname.startsWith('/embed/') ? u.pathname.split('/')[2] : null);
      return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    }
    if (host === 'vimeo.com') {
      const id = u.pathname.split('/').filter(Boolean)[0];
      return id && /^\d+$/.test(id) ? `https://player.vimeo.com/video/${id}` : null;
    }
  } catch { /* not a URL */ }
  return null;
}

export function formatScreeningDate(date: string): string {
  const d = new Date(`${date}T12:00:00`);
  return d.toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatTime(time: string): string {
  const [h = '0', m = '00'] = time.split(':');
  const hour = Number(h);
  return `${hour % 12 || 12}:${m} ${hour >= 12 ? 'PM' : 'AM'}`;
}

/* ---------------------------------------------------------------- journal */
export interface Article { id: string; title: string; category: string; description: string; body: string; image: string; alt: string }

export async function fetchArticles(): Promise<Article[]> {
  const { data, error } = await supabase.from('journal_articles').select('*').eq('is_published', true)
    .order('sort_order', { ascending: true }).order('created_at', { ascending: false });
  if (error) throw new Error(`Journal could not be loaded: ${error.message}`);
  return (data ?? []).map((r: Row): Article => ({
    id: str(r.id), title: str(r.title), category: str(r.category), description: str(r.description),
    body: str(r.body), image: str(r.image_url), alt: str(r.alt_text),
  }));
}
