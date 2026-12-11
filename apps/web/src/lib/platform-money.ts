export const PLATFORM_TRANSACTION_CURRENCY = 'EGP' as const;

/** PAY-04: format signed safe-integer EGP minor units; itinerary amounts keep their own currency. */
export function formatPlatformMoney(minor: number): string {
  if (!Number.isSafeInteger(minor)) throw new RangeError('Transaction amount must contain safe integer EGP minor units');
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: PLATFORM_TRANSACTION_CURRENCY, currencyDisplay: 'code' }).format(minor / 100);
}
