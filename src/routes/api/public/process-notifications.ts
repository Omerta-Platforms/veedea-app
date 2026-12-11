import { createFileRoute } from '@tanstack/react-router';
import { timingSafeEqual } from 'node:crypto';

/** Retries any e-mails that did not go out (Vercel Cron calls this with the CRON_SECRET). */
async function handle(request: Request) {
  const secret = process.env['CRON_SECRET'];
  if (!secret) return new Response('Not configured.', { status: 503 });
  const given = Buffer.from(request.headers.get('authorization') ?? ''), want = Buffer.from(`Bearer ${secret}`);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return new Response('Unauthorized.', { status: 401 });
  const { processNotifications } = await import('@/lib/email.server');
  return Response.json(await processNotifications(50));
}

export const Route = createFileRoute('/api/public/process-notifications')({
  server: { handlers: { GET: ({ request }) => handle(request), POST: ({ request }) => handle(request) } },
});
