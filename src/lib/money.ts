export const money = (naira: number) => `₦${Math.round(naira).toLocaleString('en-NG')}`;
export const moneyKobo = (kobo: number) =>
  `₦${(kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: kobo % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/**
 * Preview of the payment-processing fee passed on to the customer (Paystack: 1.5% + ₦100, ₦100 waived under
 * ₦2,500, capped at ₦2,000). The authoritative amount is calculated in the database (customer_fee_kobo);
 * this copy only drives the on-screen preview and is tested against the database results.
 */
export function customerFeeKobo(subtotalKobo: number): number {
  let gross = Math.ceil(subtotalKobo / 0.985);
  if (gross < 250_000) return gross - subtotalKobo;
  gross = Math.ceil((subtotalKobo + 10_000) / 0.985);
  return Math.min(gross - subtotalKobo, 200_000);
}
