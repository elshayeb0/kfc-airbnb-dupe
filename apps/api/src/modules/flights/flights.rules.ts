import { ApiException } from '../../platform/http';

export interface TierView { readonly daysBefore: number; readonly refundPercentage: number }
export interface StoredTier { readonly daysBeforeDeparture: number; readonly refundPercentage: number }

/** FLT-09: thresholds must be unique. Maps the API name `daysBefore` to the stored name and orders tiers by threshold. */
export function toStoredTiers(tiers: readonly TierView[]): StoredTier[] {
  const seen: Set<number> = new Set<number>();
    for (const tier of tiers) {
    if (!Number.isSafeInteger(tier.daysBefore) || tier.daysBefore < 0) throw new ApiException(400, 'INVALID_TIER_THRESHOLD', 'Tier thresholds must be non-negative whole days');
    if (!Number.isFinite(tier.refundPercentage) || tier.refundPercentage < 0 || tier.refundPercentage > 100) throw new ApiException(400, 'INVALID_REFUND_PERCENTAGE', 'Refund percentage must be between 0 and 100');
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