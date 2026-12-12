import { PLATFORM_CURRENCY } from '../../platform/money';
import { EVALUATION_TIME_ZONE, evaluationDate } from './dates';

export const EVALUATION_SCHEMA = 'aero-egp-v1' as const;
export interface EvaluationIdentity {
  readonly databaseName: string;
  readonly date: string;
  readonly timeZone: string;
  readonly schema: string;
  readonly currency: string;
  readonly generation: number;
  readonly manifestHash: string;
}
export interface ObservedEvaluationState {
  readonly identity: EvaluationIdentity | null;
  readonly transactionCurrencies: readonly string[];
  readonly monetaryFields: readonly string[];
  readonly recordCount: number;
}

/** Refuse development/production/unknown targets before any future connector may be invoked. */
export function assertEvaluationDatabaseName(databaseName: string): void {
  if (!/^aero_eval_egp_[a-z0-9_]{1,40}$/.test(databaseName)) throw new RangeError('Evaluation target must be a new isolated aero_eval_egp_ database; legacy USD databases are forbidden');
}

function validateIdentity(expected: EvaluationIdentity): void {
  assertEvaluationDatabaseName(expected.databaseName);
  evaluationDate(expected.date, 0);
  if (expected.timeZone !== EVALUATION_TIME_ZONE) throw new RangeError('Evaluation timezone must be Africa/Cairo');
  if (expected.schema !== EVALUATION_SCHEMA || expected.currency !== PLATFORM_CURRENCY || !Number.isSafeInteger(expected.generation) || expected.generation < 1 || !/^[a-f0-9]{64}$/.test(expected.manifestHash)) throw new RangeError('Evaluation identity requires the EGP schema, positive generation and manifest SHA256');
}

/** Compare the complete identity, not merely a database-name prefix. */
export function assertEvaluationIdentityMatches(expected: EvaluationIdentity, actual: EvaluationIdentity): void {
  validateIdentity(expected);
  validateIdentity(actual);
  if (actual.date !== expected.date || actual.timeZone !== expected.timeZone || actual.databaseName !== expected.databaseName || actual.schema !== expected.schema || actual.currency !== expected.currency || actual.generation !== expected.generation || actual.manifestHash !== expected.manifestHash) throw new RangeError('Evaluation identity drift requires a new reviewed plan; refusing replay');
}

/** Offline validation of supplied observations; this function never connects or creates a marker. */
export function assertEvaluationState(expected: EvaluationIdentity, observed: ObservedEvaluationState): void {
  validateIdentity(expected);
  if (!Number.isSafeInteger(observed.recordCount) || observed.recordCount < 0) throw new RangeError('Observed record count must be a nonnegative safe integer');
  if (observed.transactionCurrencies.some((currency: string): boolean => currency !== PLATFORM_CURRENCY) || observed.monetaryFields.some((field: string): boolean => /usd/i.test(field))) throw new RangeError('Evaluation refuses legacy USD records or currency mismatches; no conversion or relabeling is permitted');
  if (observed.identity === null) {
    if (observed.recordCount !== 0 || observed.transactionCurrencies.length !== 0 || observed.monetaryFields.length !== 0) throw new RangeError('Unmarked evaluation targets must be empty');
    return;
  }
  assertEvaluationIdentityMatches(expected, observed.identity);
}

export interface FinancialGeneration {
  readonly logicalId: string;
  readonly generation: number;
  readonly bookingId: string;
  readonly paymentIntentId: string;
  readonly refundIds: readonly string[];
}

/** PAY-03/04: refunded or cancelled fixtures advance by generation; provider history is never restored away. */
export function nextFinancialGeneration(previous: FinancialGeneration): { readonly logicalId: string; readonly generation: number; readonly preserves: FinancialGeneration } {
  assertUnprotectedFinancialTarget(previous.logicalId);
  if (!Number.isSafeInteger(previous.generation) || previous.generation < 1 || previous.generation >= Number.MAX_SAFE_INTEGER || previous.bookingId.length === 0 || !/^pi_[A-Za-z0-9_]+$/.test(previous.paymentIntentId) || previous.refundIds.some((id: string): boolean => !/^re_[A-Za-z0-9_]+$/.test(id))) throw new RangeError('Financial generation requires valid existing booking/provider identities and a positive generation');
  return { logicalId: previous.logicalId, generation: previous.generation + 1, preserves: { ...previous, refundIds: [...previous.refundIds] } };
}

/** Protect both bookings and the flight/room whose cancellation/deletion would invalidate them. */
export function assertUnprotectedFinancialTarget(logicalId: string): void {
  if (['FB1', 'HB2', 'F4', 'R1'].includes(logicalId)) throw new RangeError('Protected evaluation booking dependency must never be cancelled, deleted or financially reset: ' + logicalId);
}
