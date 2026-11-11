export interface EligibilitySnapshot {
  readonly eligibilityEpoch: number;
  readonly eligible: boolean;
}
export const eligibilityFields = {
  eligibilityEpoch: { type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger },
  eligibilityChangedAt: { type: Date, required: true },
} as const;

/** ACC-12/15/16, FLT-06: reactivation cannot revive a hold accepted under an earlier eligibility epoch. */
export function matchesAcceptedEligibility(current: EligibilitySnapshot, acceptedEpoch: number): boolean {
  return current.eligible && current.eligibilityEpoch === acceptedEpoch;
}
