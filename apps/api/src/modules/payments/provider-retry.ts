import { setTimeout as delay } from 'node:timers/promises';

export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly delayMilliseconds: number;
}

export const PAYMENT_PROVIDER_RETRY_POLICY: unique symbol = Symbol('PAYMENT_PROVIDER_RETRY_POLICY');

/**
 * Bounded retry for recoverable external failures. Use only for idempotent provider work
 * (reads, or writes protected by a provider idempotency key). The final failure is rethrown.
 */
export async function runWithBoundedRetry<Result>(
  operation: () => Promise<Result>,
  isRecoverable: (error: unknown) => boolean,
  policy: RetryPolicy,
  onRecoverableFailure: (attempt: number, error: unknown) => void,
): Promise<Result> {
  if (!Number.isSafeInteger(policy.maxAttempts) || policy.maxAttempts < 1) throw new RangeError('Retry policy requires at least one attempt.');
  for (let attempt: number = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error: unknown) {
      if (!isRecoverable(error) || attempt >= policy.maxAttempts) throw error;
      onRecoverableFailure(attempt, error);
      await delay(policy.delayMilliseconds * attempt);
    }
  }
}
