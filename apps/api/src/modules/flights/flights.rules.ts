import { ApiException } from '../../platform/http';

export interface TierView { readonly daysBefore: number; readonly refundPercentage: number }
export interface StoredTier { readonly daysBeforeDeparture: number; readonly refundPercentage: number }

/** Decimal text of a supported refund percentage: 0 to 100 with at most two decimal places (whole basis points). */
export const refundPercentagePattern: RegExp = /^(?:0|[1-9][0-9]?|100)(?:\.[0-9]{1,2})?$/;

/**
 * FLT-09/PAY-03: a refund percentage is 0 to 100 with at most two decimal places, the precision Payments uses to
 * re-check refunds. Values are never rounded; anything else is rejected.
 */
export function isSupportedRefundPercentage(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 && refundPercentagePattern.test(String(value));
}

/** FLT-09/PAY-03: thresholds must be unique and percentages have at most two decimals. Maps the API name `daysBefore` to the stored name and orders tiers by threshold. */
export function toStoredTiers(tiers: readonly TierView[]): StoredTier[] {
  const seen: Set<number> = new Set<number>();
    for (const tier of tiers) {
    if (!Number.isSafeInteger(tier.daysBefore) || tier.daysBefore < 0) throw new ApiException(400, 'INVALID_TIER_THRESHOLD', 'Tier thresholds must be non-negative whole days');
    if (!isSupportedRefundPercentage(tier.refundPercentage)) throw new ApiException(400, 'INVALID_REFUND_PERCENTAGE', 'Refund percentage must be between 0 and 100 with at most two decimal places');
    if (seen.has(tier.daysBefore)) throw new ApiException(400, 'DUPLICATE_TIER_THRESHOLD', `Cancellation tiers must have unique thresholds; ${tier.daysBefore} days is repeated`);
    seen.add(tier.daysBefore);
  }
  return [...tiers]
    .sort((left: TierView, right: TierView): number => left.daysBefore - right.daysBefore)
    .map((tier: TierView): StoredTier => ({ daysBeforeDeparture: tier.daysBefore, refundPercentage: tier.refundPercentage }));
}

/** FLT-09: API view of stored tiers. */
export function toTierViews(stored: readonly StoredTier[]): TierView[] {
  return stored.map((tier: StoredTier): TierView => ({ daysBefore: tier.daysBeforeDeparture, refundPercentage: tier.refundPercentage }));
}
/** FLT-08: baggage policy values must be safe whole USD cents and a non-negative bag count, for every caller. */
export function assertBaggagePolicyValues(extraBagUnitPriceUsdMinor: number, maxExtraBagCount: number): void {
  if (!Number.isSafeInteger(extraBagUnitPriceUsdMinor) || extraBagUnitPriceUsdMinor < 1) throw new ApiException(400, 'INVALID_EXTRA_BAG_PRICE', 'Extra bag price must be a positive whole number of USD cents');
  if (!Number.isSafeInteger(maxExtraBagCount) || maxExtraBagCount < 0) throw new ApiException(400, 'INVALID_MAX_EXTRA_BAGS', 'Maximum extra bags must be a non-negative whole number');
}