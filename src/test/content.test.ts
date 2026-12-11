import { describe, expect, it } from 'vitest';
import { buildChrome, DEFAULT_MEDIA, effectivePriceNgn, formatDuration, mapFilm, mapScreening, orderFilms, trailerEmbedUrl } from '@/lib/content';
import { customerFeeKobo } from '@/lib/money';

describe('customer fee preview (must equal the database function)', () => {
  // Values produced by public.customer_fee_kobo() in supabase/tests.
  it.each([
    [100_000, 1_523], [250_000, 13_960], [750_000, 21_574], [2_250_000, 44_417],
  ])('subtotal %i kobo → fee %i kobo', (subtotal, fee) => expect(customerFeeKobo(subtotal)).toBe(fee));
  it('never exceeds the ₦2,000 cap', () => expect(customerFeeKobo(500_000_00)).toBe(200_000));
});

describe('films', () => {
  const row = { id: 'a', slug: 'x', title: 'X', genres: ['Thriller', 'Crime'], release_date: '2026-01-01', duration_minutes: 118, age_rating: '16+',
    poster_url: '/p.jpg', banner_url: null, short_description: '', description: 'A'.repeat(300), is_featured: true,
    cast_members: [{ name: 'Ada', role: 'Lead' }, 'Bola', { nope: 1 }] };
  it('maps database rows for the existing components', () => {
    const f = mapFilm(row, '2026-06-01');
    expect(f).toMatchObject({ genre: 'Thriller / Crime', year: '2026', duration: '1h 58m', banner: '/p.jpg', isUpcoming: false, isFeatured: true });
    expect(f.description.length).toBeLessThanOrEqual(220);
    expect(f.cast).toEqual([{ name: 'Ada', role: 'Lead' }, { name: 'Bola', role: undefined }]);
  });
  it('flags future releases as upcoming', () => expect(mapFilm({ ...row, release_date: '2027-01-01' }, '2026-06-01').isUpcoming).toBe(true));
  it('puts the featured film first', () => {
    const a = mapFilm({ ...row, id: '1', is_featured: false }), b = mapFilm({ ...row, id: '2', is_featured: true });
    expect(orderFilms([a, b]).map((f) => f.id)).toEqual(['2', '1']);
  });
  it('formats durations', () => { expect(formatDuration(102)).toBe('1h 42m'); expect(formatDuration(120)).toBe('2h'); expect(formatDuration(45)).toBe('45m'); expect(formatDuration(null)).toBe(''); });
});

describe('screenings', () => {
  const base = { ticket_price_ngn: 7500, promo_price_ngn: 5000 };
  it('uses the promo price only while it is valid', () => {
    const now = Date.parse('2026-12-01T00:00:00Z');
    expect(effectivePriceNgn({ ...base, promo_ends_at: '2026-12-02T00:00:00Z' }, now)).toBe(5000);
    expect(effectivePriceNgn({ ...base, promo_ends_at: '2026-11-30T00:00:00Z' }, now)).toBe(7500);
    expect(effectivePriceNgn({ ...base, promo_ends_at: null }, now)).toBe(5000);
    expect(effectivePriceNgn({ ticket_price_ngn: 7500, promo_price_ngn: null, promo_ends_at: null }, now)).toBe(7500);
  });
  it('computes remaining seats', () => {
    const s = mapScreening({ id: 's', film_id: 'f', screening_type: 'veedea_event', ticket_price_ngn: 100, promo_price_ngn: null, promo_ends_at: null, capacity: 10, sold_count: 6, reserved_count: 3, screening_time: '19:00:00' });
    expect(s.available).toBe(1); expect(s.time).toBe('19:00'); expect(s.type).toBe('veedea_event');
  });
});

describe('trailers', () => {
  it.each([
    ['https://www.youtube.com/watch?v=abc123', 'https://www.youtube-nocookie.com/embed/abc123'],
    ['https://youtu.be/abc123', 'https://www.youtube-nocookie.com/embed/abc123'],
    ['https://vimeo.com/76979871', 'https://player.vimeo.com/video/76979871'],
  ])('%s', (url, embed) => expect(trailerEmbedUrl(url)).toBe(embed));
  it('refuses anything that is not YouTube or Vimeo', () => {
    for (const u of ['https://evil.example/embed/x', 'javascript:alert(1)', 'not a url', 'https://vimeo.com/abc']) expect(trailerEmbedUrl(u)).toBeNull();
  });
});

describe('site images', () => {
  it('falls back to the shipped images until a replacement is uploaded', () => {
    expect(buildChrome([], []).media['home_cinema_band']).toEqual(DEFAULT_MEDIA['home_cinema_band']);
  });
  it('uses replacements and hides empty contact details', () => {
    const c = buildChrome([{ slot: 'brand_logo', image_url: 'https://cdn/x.webp', alt_text: 'New logo' }], [{ key: 'contact', value: { email: 'a@b.co' } }]);
    expect(c.media['brand_logo']).toEqual({ url: 'https://cdn/x.webp', alt: 'New logo' });
    expect(c.contact).toEqual({ email: 'a@b.co', phone: '', address: '', hours: '' });
  });
});
