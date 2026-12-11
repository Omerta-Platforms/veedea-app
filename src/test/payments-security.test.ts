import { createHmac } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';

beforeAll(() => {
  process.env['PAYSTACK_SECRET_KEY'] = 'sk_test_unit';
  process.env['TICKET_LINK_SECRET'] = 'unit-test-link-secret-0123456789';
  process.env['SUPABASE_URL'] = 'http://127.0.0.1:1';
  process.env['SUPABASE_SERVICE_ROLE_KEY'] = 'unit-service-key';
});

describe('Paystack webhook signature', () => {
  const body = JSON.stringify({ event: 'charge.success', data: { reference: 'VD-1' } });
  const sig = (b: string, key = 'sk_test_unit') => createHmac('sha512', key).update(b).digest('hex');
  it('accepts a correctly signed body', async () => {
    const { validWebhookSignature } = await import('@/lib/paystack.server');
    expect(validWebhookSignature(body, sig(body))).toBe(true);
  });
  it.each([
    ['missing signature', () => null],
    ['empty signature', () => ''],
    ['signature for a different body', () => sig(body + ' ')],
    ['signature made with a different key', () => sig(body, 'sk_test_other')],
    ['truncated signature', () => sig(body).slice(0, 64)],
    ['uppercased signature', () => sig(body).toUpperCase()],
  ])('rejects %s', async (_name, make) => {
    const { validWebhookSignature } = await import('@/lib/paystack.server');
    expect(validWebhookSignature(body, make())).toBe(false);
  });
});

describe('guest ticket access', () => {
  it('hashes access tokens deterministically and never stores them raw', async () => {
    const { hashToken, newAccessToken } = await import('@/lib/tickets.server');
    const t = newAccessToken();
    expect(t.length).toBeGreaterThanOrEqual(32);
    expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(t)).toBe(hashToken(t));
    expect(hashToken(t)).not.toContain(t);
    expect(newAccessToken()).not.toBe(t);
  });
  it('signed links are bound to the reference and the e-mail (case-insensitive)', async () => {
    const { signOrderLink } = await import('@/lib/tickets.server');
    const a = signOrderLink('VD-AAA111', 'Ada@Example.com');
    expect(a).toBe(signOrderLink('VD-AAA111', ' ada@example.com '));
    expect(a).not.toBe(signOrderLink('VD-AAA112', 'ada@example.com'));
    expect(a).not.toBe(signOrderLink('VD-AAA111', 'bob@example.com'));
  });
  it('builds absolute ticket links from APP_URL', async () => {
    process.env['APP_URL'] = 'https://tickets.example.com/';
    const { ticketLink } = await import('@/lib/tickets.server');
    expect(ticketLink('VD-AAA111', 'a@b.co')).toMatch(/^https:\/\/tickets\.example\.com\/tickets\/VD-AAA111\?s=[\w-]{32}$/);
  });
});
