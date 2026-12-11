import { PLATFORM_CURRENCY } from '../../platform/money';
/**
 * FLT-27: pure modification deadline and settlement decisions.
 * No function below writes inventory, marks a booking modified or calls Stripe.
 * The eventual owning transaction must lock and revalidate all supplied facts.
 */
export const modificationHoldSeconds: number = 600;

function validTime(value: Date): number {
  const time: number = value.getTime();
  if (!Number.isFinite(time)) throw new RangeError('Invalid modification instant');
  return time;
}

/** Use a bounded UTC deadline; do not hold past either affected flight's departure. */
export function modificationDeadline(now: Date, originalDeparture: Date, replacementDeparture: Date): Date {
  const start: number = validTime(now);
  const deadline: number = Math.min(start + modificationHoldSeconds * 1000, validTime(originalDeparture), validTime(replacementDeparture));
  if (deadline <= start) throw new RangeError('Both affected flights must still be eligible for modification');
  return new Date(deadline);
}

export interface ModificationSettlementFacts {
  readonly differenceMinor: number;
  readonly deadline: Date;
  readonly now: Date;
  /** Must mean the transaction has revalidated booking revision, source/target
   * eligibility, policy acceptance, replacement claim and original inventory. */
  readonly factsStillValid: boolean;
  /** Only Payments can supply a verified successful capture; never client data. */
  readonly verifiedCapture: { readonly amountMinor: number; readonly currency: string; readonly succeededAt: Date } | null;
}

export type ModificationSettlementDecision =
  | 'AwaitPayment'
  | 'ApplyWithoutAdditionalPayment'
  | 'ApplyVerifiedPayment'
  | 'ReleaseReplacement'
  | 'CompensateVerifiedPayment'
  | 'ReconciliationRequired';

/** Decision only. Applying, releasing and compensating each require durable,
 * idempotent writes in the owning transaction. Never infer provider success. */
export function decideModificationSettlement(facts: ModificationSettlementFacts): ModificationSettlementDecision {
  if (!Number.isSafeInteger(facts.differenceMinor)) throw new RangeError('Modification difference must be safe integer EGP cents');
  const now: number = validTime(facts.now);
  const deadline: number = validTime(facts.deadline);
  const eligible: boolean = facts.factsStillValid && now < deadline;
  const capture = facts.verifiedCapture;
  if (capture !== null) {
    const succeededAt: number = validTime(capture.succeededAt);
    if (facts.differenceMinor <= 0 || capture.currency !== PLATFORM_CURRENCY ||
      !Number.isSafeInteger(capture.amountMinor) || capture.amountMinor !== facts.differenceMinor ||
      succeededAt > now) return 'ReconciliationRequired';
    return eligible && succeededAt < deadline ? 'ApplyVerifiedPayment' : 'CompensateVerifiedPayment';
  }
  if (!eligible) return 'ReleaseReplacement';
  return facts.differenceMinor > 0 ? 'AwaitPayment' : 'ApplyWithoutAdditionalPayment';
}
