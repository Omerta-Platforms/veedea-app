import QRCode from 'qrcode';
import { perkList, ticketTheme, type TicketView } from '@/components/ticket-card';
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
    const theme = ticketTheme(t);
    doc.setFillColor(...rgb(theme.bg)); doc.rect(0, 0, 210, 100, 'F');
    doc.setFillColor(...rgb(theme.accent)); doc.rect(0, 0, 210, 3, 'F');
    if (logo) doc.addImage(logo.data, 'PNG', 10, 9, 30, (30 * logo.h) / logo.w);
    if (t.tier === 'vip') {
      doc.setFillColor(...rgb(theme.accent)); doc.rect(45, 8, 22, 10, 'F');
      doc.setTextColor(...rgb(theme.bg)); doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.text('VIP', 56, 15.3, { align: 'center' });
      doc.setFont('helvetica', 'normal');
    }
    doc.setTextColor(...rgb(theme.accent)); doc.setFontSize(8); doc.text(t.design.headline.toUpperCase(), 135, 14, { align: 'right' });
    const poster = t.film.poster_url ? await imageToData(t.film.poster_url, 420, 'jpeg') : null;
    if (poster) doc.addImage(poster.data, 'JPEG', 10, 24, 28, 37);
    const x = poster ? 44 : 10;
    // Each block starts below the previous one, so long titles and addresses never overlap.
    let y = 31;
    const block = (text: string, size: number, style: 'bold' | 'normal', shade: number, maxLines: number, gap: number) => {
      doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(shade, shade, shade);
      for (const line of (doc.splitTextToSize(text, 92) as string[]).slice(0, maxLines)) { doc.text(line, x, y); y += size * 0.4; }
      y += gap;
    };
    block(t.film.title, 18, 'bold', 255, 2, 0.5);
    block(`${t.film.age_rating}  ·  ${formatScreeningDate(t.screening.screening_date)}  ·  ${formatTime(t.screening.screening_time.slice(0, 5))}`, 10, 'normal', 200, 1, 3);
    block(t.screening.venue_name, 10, 'bold', 255, 1, 0.8);
    block(`${t.screening.address}, ${t.screening.city}, ${t.screening.state}`, 10, 'normal', 200, 2, 0);
    const perks = perkList(t);
    if (perks.length) {
      doc.setFontSize(8); doc.setTextColor(...rgb(theme.accent));
      doc.setFont('helvetica', 'normal');
      const lines = doc.splitTextToSize(`VIP perks: ${perks.join(' · ')}`, 125) as string[];
      doc.text(lines.length > 2 ? [lines[0]!, `${lines[1]!.slice(0, -2)}…`] : lines, 10, 65);
    }
    doc.setTextColor(255, 255, 255); doc.setFontSize(10);
    doc.setFont('helvetica', 'normal'); doc.text(`Name: ${t.holder}`, 10, 75); doc.text(`Ticket ${t.seat} of ${t.of}`, 10, 80.5); doc.setFont('helvetica', 'bold'); doc.text(`Ref: ${t.shortRef}`, 10, 86);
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
