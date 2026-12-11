import { describe, expect, it } from 'vitest';
import { mapScreening } from '@/lib/content';
import { startCheckoutSchema } from '@/lib/checkout.functions';

const row = { id: 's', film_id: 'f', ticket_price_ngn: 5000, capacity: 50, sold_count: 0, reserved_count: 0 };
const order = { screeningId: '3f2b1c9a-1111-4222-8333-444455556666', name: 'Ada Obi', email: 'ada@mail.test', phone: '08030000000', marketingConsent: false };

describe('VIP', () => {
  it('shows VIP only where a screening has VIP seats', () => {
    expect(mapScreening(row)).toMatchObject({ vipPriceNgn: null, vipAvailable: 0, vipPerks: [] });
    expect(mapScreening({ ...row, vip_capacity: 10, vip_price_ngn: 15000, vip_sold_count: 3, vip_reserved_count: 2, vip_perks: 'Lounge\n\n Free drink ' }))
      .toMatchObject({ vipPriceNgn: 15000, vipAvailable: 5, vipPerks: ['Lounge', 'Free drink'] });
  });
  it('accepts 1 to 8 tickets across both types', () => {
    const ok = (quantity: number, vipQuantity: number) => startCheckoutSchema.safeParse({ ...order, quantity, vipQuantity }).success;
    expect([ok(2, 3), ok(0, 1), ok(8, 0)]).toEqual([true, true, true]);
    expect([ok(0, 0), ok(5, 4), ok(-1, 2)]).toEqual([false, false, false]);
  });
});
