import { PLATFORM_CURRENCY } from '../../platform/money';
import type { BookingRefundSummary, RefundStatusRead } from './payment.contracts';

/** Booking-level financial obligations. Never masquerade as an individual Refund ID. */
export function summarizeRefundRows(rows: readonly RefundStatusRead[]): BookingRefundSummary | null {
  if (rows.length === 0) return null;
  const first: RefundStatusRead = rows[0] as RefundStatusRead;
  const seen: Set<string> = new Set<string>();
  let refunded: bigint = 0n, pending: bigint = 0n, failed: bigint = 0n;
  let updatedAt: Date = first.updatedAt;
  for (const row of rows) {
    if (row.bookingKind !== first.bookingKind || row.bookingId !== first.bookingId || row.currency !== PLATFORM_CURRENCY ||
        !row.id || seen.has(row.id) || !Number.isSafeInteger(row.amountMinor) || row.amountMinor <= 0 ||
        !Number.isFinite(row.updatedAt.getTime())) throw new Error('Inconsistent booking refund summary evidence');
    seen.add(row.id);
    const amount: bigint = BigInt(row.amountMinor);
    if (row.status === 'Refunded') refunded += amount;
    else if (row.status === 'Pending') pending += amount;
    else if (row.status === 'Failed') failed += amount;
    else throw new Error('Unknown refund status');
    if (row.updatedAt > updatedAt) updatedAt = row.updatedAt;
  }
  const total: bigint = refunded + pending + failed;
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Booking refund summary exceeds safe integer cents');
  return { amountMinor: Number(total), refundedMinor: Number(refunded), pendingMinor: Number(pending),
    failedMinor: Number(failed), count: rows.length, currency: PLATFORM_CURRENCY,
    status: failed > 0n ? 'Failed' : pending > 0n ? 'Pending' : 'Refunded', updatedAt };
}
