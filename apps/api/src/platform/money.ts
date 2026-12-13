/** PAY-04: EGP is the sole transaction currency; USD remains the independent FX reference base. */
export const PLATFORM_CURRENCY = 'EGP' as const;
export type PlatformCurrency = typeof PLATFORM_CURRENCY;
export const PLATFORM_MINOR_UNITS: number = 100;

/** PAY-04: reject foreign or absent monetary provenance before financial work. */
export function assertPlatformCurrency(currency: string): asserts currency is PlatformCurrency {
  if (currency !== PLATFORM_CURRENCY) throw new RangeError('Transaction currency must be EGP; historical USD records require their original application version');
}
