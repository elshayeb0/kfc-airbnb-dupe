/**
 * FLT-27/PAY-03: pure financial planning for a future multi-payment booking.
 * These functions do not create payment/refund records or call Stripe.
 * Only the Payments domain may supply verified captures and durable obligations.
 */
export interface CapturedPaymentBalance {
  readonly paymentId: string;
  readonly capturedAt: Date;
  readonly capturedUsdMinor: number;
  /** Includes completed refunds and all unresolved/reserved refund obligations.
   * An ambiguous provider failure remains reserved until reconciliation proves
   * that the obligation can be released. */
  readonly obligatedRefundUsdMinor: number;
}

export interface RefundAllocation {
  readonly paymentId: string;
  readonly amountUsdMinor: number;
}

function cents(value: number, label: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(label + ' must be non-negative safe integer USD cents');
  return BigInt(value);
}

function safeNumber(value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Money total exceeds safe integer USD cents');
  return Number(value);
}

/** Available captured funds, net of obligations, never net of optimistic provider results. */
export function refundableBalance(payments: readonly CapturedPaymentBalance[]): number {
  const seen: Set<string> = new Set<string>();
  let total: bigint = 0n;
  for (const payment of payments) {
    if (!payment.paymentId || seen.has(payment.paymentId)) throw new RangeError('Captured payment identity must be unique');
    seen.add(payment.paymentId);
    if (!Number.isFinite(payment.capturedAt.getTime())) throw new RangeError('Invalid capture timestamp');
    const captured: bigint = cents(payment.capturedUsdMinor, 'Captured amount');
    const obligated: bigint = cents(payment.obligatedRefundUsdMinor, 'Refund obligations');
    if (captured === 0n || obligated > captured) throw new RangeError('Invalid captured payment balance');
    total += captured - obligated;
  }
  return safeNumber(total);
}

/**
 * Deterministic newest-capture-first allocation, with stable ID tie-break.
 * The caller must read balances and reserve obligations in one transaction;
 * a pure calculation cannot serialize two concurrent refund requests.
 * No allocation is returned if the requested amount exceeds available funds.
 */
export function allocateBookingRefund(payments: readonly CapturedPaymentBalance[], amountUsdMinor: number): readonly RefundAllocation[] {
  let remaining: bigint = cents(amountUsdMinor, 'Refund amount');
  if (remaining > BigInt(refundableBalance(payments))) throw new RangeError('Refund exceeds uncommitted captured funds');
  const ordered: CapturedPaymentBalance[] = [...payments].sort((left, right): number =>
    right.capturedAt.getTime() - left.capturedAt.getTime() ||
    (left.paymentId < right.paymentId ? -1 : left.paymentId > right.paymentId ? 1 : 0));
  const allocations: RefundAllocation[] = [];
  for (const payment of ordered) {
    if (remaining === 0n) break;
    const available: bigint = BigInt(payment.capturedUsdMinor) - BigInt(payment.obligatedRefundUsdMinor);
    const amount: bigint = remaining < available ? remaining : available;
    if (amount === 0n) continue;
    allocations.push({ paymentId: payment.paymentId, amountUsdMinor: safeNumber(amount) });
    remaining -= amount;
  }
  if (remaining !== 0n) throw new Error('Refund allocation integrity failure');
  return allocations;
}
