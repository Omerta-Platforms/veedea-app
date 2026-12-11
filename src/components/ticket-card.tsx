import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { formatScreeningDate, formatTime } from '@/lib/content';
import { useSiteImage } from './site-content';

export interface TicketView {
  film: { title: string; poster_url: string | null; age_rating: string };
  screening: { venue_name: string; address: string; city: string; state: string; screening_date: string; screening_time: string };
  holder: string;
  seat: number;
  of: number;
  code: string;
  shortRef: string;
  status: string;
  tier?: string;          // 'vip' or 'regular'
  perks?: string | null;  // VIP perks, one per line
  design: { theme: string; headline: string; venue_note: string; admission_rules: string };
}

export const THEMES: Record<string, { accent: string; bg: string; text: string }> = {
  'veedea-red': { accent: '#e1001e', bg: '#0b0b0b', text: '#f5f5f5' },
  'obsidian-gold': { accent: '#c9a24b', bg: '#0b0b0b', text: '#f5f1e6' },
};

/** VIP tickets are always gold, whatever theme Regular tickets use. */
export const VIP_THEME = { accent: '#d9ad4e', bg: '#17120a', text: '#fbf3df' };
export const ticketTheme = (t: Pick<TicketView, 'tier' | 'design'>) => (t.tier === 'vip' ? VIP_THEME : THEMES[t.design.theme] ?? THEMES['veedea-red']!);
export const perkList = (t: Pick<TicketView, 'tier' | 'perks'>) => (t.tier === 'vip' ? (t.perks ?? '').split('\n').map((p) => p.trim()).filter(Boolean) : []);

export function useQr(code: string, width = 280) {
  const [url, setUrl] = useState('');
  useEffect(() => { QRCode.toDataURL(code, { width, margin: 1, errorCorrectionLevel: 'M' }).then(setUrl).catch(() => setUrl('')); }, [code, width]);
  return url;
}

/** The digital cinema ticket. The QR code carries only the secret ticket code; entry is always checked against the database. */
export function TicketCard({ t }: { t: TicketView }) {
  const logo = useSiteImage('brand_logo');
  const qr = useQr(t.code);
  const theme = ticketTheme(t);
  const vip = t.tier === 'vip';
  const perks = perkList(t);
  const inactive = t.status !== 'valid';
  return (
    <article className="ticket-sheet grid w-full grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto]" aria-label={`${vip ? 'VIP ticket' : 'Ticket'} ${t.seat} of ${t.of} for ${t.film.title}`}
      style={{ background: theme.bg, color: theme.text, border: `1px solid ${theme.accent}`, borderTop: `4px solid ${theme.accent}`, maxWidth: 820, WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' }}>
      <div style={{ padding: 20, display: 'grid', gap: 12, minWidth: 0 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <img src={logo.url} alt="Veedea" width={110} height={26} style={{ height: 26, width: 'auto' }} />
            {vip && <strong style={{ background: theme.accent, color: theme.bg, fontSize: 18, letterSpacing: 3, padding: '3px 10px' }}>VIP</strong>}
          </span>
          <span style={{ fontSize: 11, letterSpacing: 2, color: theme.accent }}>{t.design.headline.toUpperCase()}</span>
        </div>
        <div style={{ display: 'flex', gap: 16 }}>
          {t.film.poster_url && <img src={t.film.poster_url} alt={`${t.film.title} poster`} width={96} height={128} style={{ width: 96, height: 128, objectFit: 'cover', flexShrink: 0 }} />}
          <div style={{ display: 'grid', gap: 4, alignContent: 'start', minWidth: 0, overflowWrap: 'anywhere' }}>
            <h3 style={{ fontSize: 24, lineHeight: 1.1, margin: 0 }}>{t.film.title}</h3>
            <p style={{ margin: 0, opacity: 0.8, fontSize: 13 }}>{t.film.age_rating} · {formatScreeningDate(t.screening.screening_date)} · {formatTime(t.screening.screening_time.slice(0, 5))}</p>
            <p style={{ margin: '8px 0 0', fontWeight: 600 }}>{t.screening.venue_name}</p>
            <p style={{ margin: 0, opacity: 0.8, fontSize: 13 }}>{t.screening.address}, {t.screening.city}, {t.screening.state}</p>
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 24px', fontSize: 13, borderTop: '1px dashed #444', paddingTop: 10 }}>
          <span><span style={{ opacity: 0.6 }}>Name </span>{t.holder}</span>
          <span><span style={{ opacity: 0.6 }}>Ticket </span>{t.seat} of {t.of}</span>
          <span><span style={{ opacity: 0.6 }}>Ref </span><strong>{t.shortRef}</strong></span>
        </div>
        {perks.length > 0 && <p style={{ margin: 0, fontSize: 13 }}><strong style={{ color: theme.accent }}>VIP perks </strong>{perks.join(' · ')}</p>}
        {(t.design.venue_note || t.design.admission_rules) && <p style={{ margin: 0, fontSize: 11, opacity: 0.65 }}>{[t.design.venue_note, t.design.admission_rules].filter(Boolean).join(' ')}</p>}
      </div>
      {/* Under the details on phones, beside them on wider screens and in print. */}
      <div className="border-t-2 sm:border-t-0 sm:border-l-2 border-dashed" style={{ borderColor: '#444', padding: 16, display: 'grid', placeItems: 'center', alignContent: 'center', gap: 6, textAlign: 'center', position: 'relative' }}>
        {qr ? <img src={qr} alt={`QR code for ticket ${t.shortRef}`} width={180} height={180} style={{ width: 180, height: 180, background: '#fff', padding: 8, opacity: inactive ? 0.25 : 1 }} /> : <div style={{ width: 180, height: 180 }} />}
        <span style={{ fontSize: 11, letterSpacing: 1 }}>{t.shortRef}</span>
        {inactive && <strong style={{ position: 'absolute', color: theme.accent, border: `2px solid ${theme.accent}`, padding: '2px 8px', transform: 'rotate(-12deg)', background: theme.bg }}>{t.status.toUpperCase()}</strong>}
      </div>
    </article>
  );
}
