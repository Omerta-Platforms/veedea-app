export interface Film {
  id: string;
  slug: string;
  title: string;
  genre: string;
  year: string;
  duration: string;
  rating: string;
  image: string;
  banner: string;
  tagline: string;
  description: string;
  long: string;
  trailerUrl: string;
  price: number;
}

export const films: Film[] = [
  {
    id: 'aa000000-0000-4000-8000-000000000001', slug: 'the-last-light', title: 'The Last Light', genre: 'Thriller', year: '2026', duration: '1h 58m', rating: '16+', image: '/assets/last-light.jpg', banner: '/assets/last-light.jpg', tagline: 'Every city has a secret.',
    description: 'In a city that never slows down, three lives collide over one secret. A gripping story of loyalty, ambition, and the choices that change everything.',
    long: 'When a young journalist uncovers a story powerful enough to shake Lagos, an old friend and a stranger become her only allies. As the city closes in, they must decide how much they are willing to lose for the truth. Set against the electric pulse of Lagos, The Last Light explores what remains when trust is put to the ultimate test.',
    trailerUrl: '', price: 7500,
  },
  {
    id: 'aa000000-0000-4000-8000-000000000002', slug: 'silent-witness', title: 'Silent Witness', genre: 'Crime', year: '2026', duration: '1h 46m', rating: '16+', image: '/assets/silent-witness.jpg', banner: '/assets/silent-witness.jpg', tagline: 'The truth has a voice.',
    description: 'A missing witness. A city full of secrets. One detective follows a trail that leads closer to home than he ever imagined.',
    long: 'An investigator returns to the streets where he grew up to find the only witness to a mysterious disappearance. Every answer brings another question, and every familiar face hides a different story. A slow-burning crime drama about memory, responsibility, and the price of silence.',
    trailerUrl: '', price: 6500,
  },
  {
    id: 'aa000000-0000-4000-8000-000000000003', slug: 'the-road-home', title: 'The Road Home', genre: 'Drama', year: '2026', duration: '1h 42m', rating: 'PG', image: '/assets/road-home.jpg', banner: '/assets/road-home.jpg', tagline: 'Some journeys bring you back to yourself.',
    description: 'Two friends. One open road. A heartfelt adventure about finding your way back to what really matters.',
    long: 'With a borrowed car and no perfect plan, two lifelong friends leave the city behind. Along the way, unexpected encounters and unfinished conversations turn a simple road trip into a journey of rediscovery. A warm, sunlit celebration of friendship and the many meanings of home.',
    trailerUrl: '', price: 6000,
  },
];

export const money = (amount: number) => `₦${amount.toLocaleString('en-NG')}`;

export function mapFilmRow(row: Record<string, unknown>): Film {
  const fallback = films.find((film) => film.slug === row.slug) ?? films[0];
  if (!fallback) throw new Error('A film fallback is required.');
  const price = Number(row.price_ngn ?? fallback.price);
  return {
    ...fallback,
    id: String(row.id ?? fallback.id),
    slug: String(row.slug ?? fallback.slug),
    title: String(row.title ?? fallback.title),
    genre: String(row.genre ?? fallback.genre),
    year: String(row.year ?? fallback.year),
    duration: String(row.duration ?? fallback.duration),
    rating: String(row.rating ?? fallback.rating),
    tagline: String(row.tagline ?? fallback.tagline),
    description: String(row.description ?? fallback.description),
    long: String(row.long_description ?? fallback.long),
    image: String(row.poster_url ?? fallback.image),
    banner: String(row.banner_url ?? row.poster_url ?? fallback.banner),
    trailerUrl: typeof row.trailer_url === 'string' ? row.trailer_url : '',
    price: Number.isFinite(price) ? price : fallback.price,
  };
}
// TEMPORARY: demo-booking lookups, removed when the real booking flow replaces the demo dialog.
export const cinemas = ['Veedea Screening Room'];
export const screeningTimes = ['18:00'];
