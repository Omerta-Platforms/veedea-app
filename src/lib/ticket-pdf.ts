import QRCode from 'qrcode';
import { THEMES, type TicketView } from '@/components/ticket-card';
import { formatScreeningDate, formatTime } from './content';

/** Loads an image and re-encodes it small: JPEG for photos (posters), PNG for the logo. Keeps the PDF to a few hundred KB. */
async function imageToData(url: string, maxWidth: number, type: 'jpeg' | 'png'): Promise<{ data: string; w: number; h: number } | null> {
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('image')); img.src = url; });
    const scale = Math.min(1, maxWidth / img.naturalWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    if (type === 'jpeg') { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return { data: canvas.toDataURL(type === 'jpeg' ? 'image/jpeg' : 'image/png', 0.85), w: canvas.width, h: canvas.height };
  } catch { return null; }
}

const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** One landscape page per ticket, each with its own QR code. Runs in the browser. */
export async function downloadTicketsPdf(tickets: TicketView[], logoUrl: string, filename: string) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [210, 100], compress: true });
  const logo = await imageToData(logoUrl, 400, 'png');
  for (const [i, t] of tickets.entries()) {
    if (i > 0) doc.addPage([210, 100], 'landscape');
    const theme = THEMES[t.design.theme] ?? THEMES['veedea-red']!;
    doc.setFillColor(...rgb(theme.bg)); doc.rect(0, 0, 210, 100, 'F');
    doc.setFillColor(...rgb(theme.accent)); doc.rect(0, 0, 210, 3, 'F');
    if (logo) doc.addImage(logo.data, 'PNG', 10, 9, 30, (30 * logo.h) / logo.w);
    doc.setTextColor(...rgb(theme.accent)); doc.setFontSize(8); doc.text(t.design.headline.toUpperCase(), 135, 14, { align: 'right' });
    const poster = t.film.poster_url ? await imageToData(t.film.poster_url, 420, 'jpeg') : null;
    if (poster) doc.addImage(poster.data, 'JPEG', 10, 24, 28, 37);
    const x = poster ? 44 : 10;
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.text(t.film.title, x, 32, { maxWidth: 90 });
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(200, 200, 200);
    doc.text(`${t.film.age_rating}  ·  ${formatScreeningDate(t.screening.screening_date)}  ·  ${formatTime(t.screening.screening_time.slice(0, 5))}`, x, 41, { maxWidth: 90 });
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.text(t.screening.venue_name, x, 50, { maxWidth: 90 });
    doc.setFont('helvetica', 'normal'); doc.setTextColor(200, 200, 200);
    doc.text(`${t.screening.address}, ${t.screening.city}, ${t.screening.state}`, x, 56, { maxWidth: 90 });
    doc.setTextColor(255, 255, 255); doc.setFontSize(10);
    doc.text(`Name: ${t.holder}`, 10, 74); doc.text(`Ticket ${t.seat} of ${t.of}`, 10, 80); doc.setFont('helvetica', 'bold'); doc.text(`Ref: ${t.shortRef}`, 10, 86);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(150, 150, 150);
    doc.text([t.design.venue_note, t.design.admission_rules].filter(Boolean).join(' '), 10, 93, { maxWidth: 125 });
    doc.setDrawColor(90, 90, 90); doc.setLineDashPattern([2, 2], 0); doc.line(143, 6, 143, 94); doc.setLineDashPattern([], 0);
    const qr = await QRCode.toDataURL(t.code, { width: 480, margin: 1, errorCorrectionLevel: 'M' });
    doc.setFillColor(255, 255, 255); doc.rect(150, 22, 52, 52, 'F'); doc.addImage(qr, 'PNG', 152, 24, 48, 48);
    doc.setTextColor(255, 255, 255); doc.setFontSize(9); doc.text(t.shortRef, 176, 82, { align: 'center' });
    if (t.status !== 'valid') { doc.setTextColor(...rgb(theme.accent)); doc.setFontSize(16); doc.text(t.status.toUpperCase(), 176, 48, { align: 'center', angle: 12 }); }
  }
  doc.save(filename);
}
