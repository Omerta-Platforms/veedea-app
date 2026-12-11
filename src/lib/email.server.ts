import QRCode from 'qrcode';
import { supabaseAdmin } from '@/integrations/supabase/client.server';
import { bundleByOrderId, ticketLink, type TicketBundle } from './tickets.server';
import { moneyKobo } from './money';

export const emailConfigured = () => Boolean(process.env['RESEND_API_KEY'] && process.env['EMAIL_FROM']);

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

async function send(msg: { to: string; subject: string; html: string; text: string; attachments?: { filename: string; content: string; content_id: string }[] }) {
  const base = process.env['RESEND_API_BASE'] || 'https://api.resend.com';
  const res = await fetch(`${base}/emails`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env['RESEND_API_KEY']}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env['EMAIL_FROM'], to: [msg.to], subject: msg.subject, html: msg.html, text: msg.text, attachments: msg.attachments }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Email provider error (${res.status}): ${(await res.text()).slice(0, 200)}`);
}

const when = (b: TicketBundle) => `${new Date(`${b.screening.screening_date}T12:00:00`).toLocaleDateString('en-NG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} at ${b.screening.screening_time.slice(0, 5)}`;

async function ticketEmail(b: TicketBundle) {
  const link = ticketLink(b.order.reference, b.order.customer_email);
  const attachments = await Promise.all(b.tickets.map(async (t, i) => ({
    filename: `qr-${t.short_ref}.png`, content_id: `ticket-${i + 1}`,
    content: (await QRCode.toBuffer(t.code, { width: 360, margin: 1, errorCorrectionLevel: 'M' })).toString('base64'),
  })));
  const rows = b.tickets.map((t, i) => `
    <tr><td style="padding:16px 0;border-top:1px solid #2a2a2a">
      <table width="100%" role="presentation"><tr>
        <td width="150"><img src="cid:ticket-${i + 1}" width="140" height="140" alt="QR code for ticket ${esc(t.short_ref)}" style="background:#fff;padding:6px;display:block"></td>
        <td style="padding-left:16px;color:#f5f5f5;font:14px/1.6 Arial,sans-serif">
          <strong style="font-size:16px">Ticket ${t.seat_number} of ${b.tickets.length}</strong>${t.tier === 'vip' ? ' <strong style="background:#d9ad4e;color:#17120a;padding:2px 8px;letter-spacing:2px">VIP</strong>' : ''}<br>
          Reference <strong>${esc(t.short_ref)}</strong><br>${esc(b.order.customer_name)}</td>
      </tr></table></td></tr>`).join('');
  const perks = b.order.vip_quantity > 0 ? (b.screening.vip_perks ?? '').split('\n').map((p) => p.trim()).filter(Boolean) : [];
  const html = `<!doctype html><html><body style="margin:0;background:#050505"><table width="100%" role="presentation" style="background:#050505"><tr><td align="center" style="padding:24px 12px">
    <table width="560" role="presentation" style="max-width:560px;background:#111;border:1px solid #2a2a2a">
      <tr><td style="padding:24px;border-bottom:3px solid #e1001e;color:#fff;font:bold 22px Arial,sans-serif;letter-spacing:2px">VEEDEA</td></tr>
      <tr><td style="padding:24px;color:#f5f5f5;font:15px/1.6 Arial,sans-serif">
        <h1 style="margin:0 0 8px;font-size:24px">Your tickets are confirmed</h1>
        <p style="margin:0 0 16px;color:#bbb">Thank you, ${esc(b.order.customer_name)}. Show each QR code at the entrance. One ticket admits one person.</p>
        <p style="margin:0"><strong style="font-size:18px">${esc(b.film.title)}</strong><br>${esc(b.screening.venue_name)}<br>${esc(b.screening.address)}, ${esc(b.screening.city)}<br>${esc(when(b))}</p>
        <p style="margin:16px 0;color:#bbb">Order ${esc(b.order.reference)} · ${b.order.quantity} ${b.order.quantity === 1 ? 'ticket' : 'tickets'} · ${moneyKobo(b.order.total_kobo)} paid</p>
        ${perks.length ? `<p style="margin:0 0 16px;padding:12px;border:1px solid #d9ad4e;color:#f5f5f5"><strong style="color:#d9ad4e">VIP perks</strong><br>${perks.map(esc).join('<br>')}</p>` : ''}
        <table width="100%" role="presentation">${rows}</table>
        <p style="margin:24px 0"><a href="${link}" style="background:#e1001e;color:#fff;text-decoration:none;padding:14px 22px;font:bold 14px Arial,sans-serif;display:inline-block">View, download or print your tickets</a></p>
        <p style="color:#888;font-size:12px">Keep this e-mail: the link above is your secure way back to your tickets.</p>
      </td></tr></table></td></tr></table></body></html>`;
  const text = `Your Veedea tickets are confirmed.\n\n${b.film.title}\n${b.screening.venue_name}, ${b.screening.address}, ${b.screening.city}\n${when(b)}\n\nTickets: ${b.tickets.map((t) => t.short_ref + (t.tier === 'vip' ? ' (VIP)' : '')).join(', ')}\n${perks.length ? `VIP perks: ${perks.join(', ')}\n` : ''}View and download: ${link}\n`;
  return { html, text, attachments };
}

/** Sends queued e-mails. Rows stay queued when no e-mail provider is configured yet. */
export async function processNotifications(limit = 20): Promise<{ configured: boolean; sent: number; failed: number }> {
  if (!emailConfigured()) return { configured: false, sent: 0, failed: 0 };
  const { data: claimed, error } = await supabaseAdmin.rpc('claim_notifications', { p_limit: limit });
  if (error) throw new Error(`Could not read the e-mail queue: ${error.message}`);
  let sent = 0, failed = 0;
  for (const n of (claimed ?? []) as { id: string; kind: string; recipient_email: string; recipient_name: string; subject: string; body: string | null; order_id: string | null }[]) {
    try {
      if (n.kind === 'ticket_email' && n.order_id) {
        const bundle = await bundleByOrderId(n.order_id);
        if (!bundle || bundle.order.status !== 'paid') throw new Error('Order is not paid.');
        const mail = await ticketEmail(bundle);
        await send({ to: n.recipient_email, subject: n.subject, ...mail });
      } else {
        const body = n.body ?? '';
        await send({ to: n.recipient_email, subject: n.subject, text: body, html: `<div style="font:15px/1.6 Arial,sans-serif">${esc(body).replace(/\n/g, '<br>')}</div>` });
      }
      await supabaseAdmin.from('customer_notifications').update({ status: 'sent', sent_at: new Date().toISOString(), last_error: null }).eq('id', n.id);
      sent++;
    } catch (e) {
      failed++;
      await supabaseAdmin.from('customer_notifications').update({ status: 'failed', last_error: (e instanceof Error ? e.message : String(e)).slice(0, 300) }).eq('id', n.id);
    }
  }
  return { configured: true, sent, failed };
}
