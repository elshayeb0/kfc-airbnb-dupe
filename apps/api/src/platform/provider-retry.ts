/** GEN-13: provider-neutral bounded retry shared by external adapters; each domain owns its own policy values. */
import { setTimeout as delay } from 'node:timers/promises';

export interface RetryPolicy {
  readonly maxAttempts: number;
  /** First backoff delay; doubles on each further retry. */
  readonly delayMilliseconds: number;
  /** Upper bound for any single wait, including a provider Retry-After hint. */
  readonly maxDelayMilliseconds: number;
}

/**
 * Wait before retry number `attempt` (1-based): exponential backoff capped at `maxDelayMilliseconds`,
 * never shorter than a provider Retry-After hint. Returns null when the hint exceeds the cap, so the
 * caller fails visibly instead of retrying sooner than the provider asked.
 */
export function nextRetryDelay(policy: RetryPolicy, attempt: number, retryAfterMilliseconds: number | null): number | null {
  if (retryAfterMilliseconds !== null && retryAfterMilliseconds > policy.maxDelayMilliseconds) return null;
  const backoff: number = Math.min(policy.delayMilliseconds * 2 ** (attempt - 1), policy.maxDelayMilliseconds);
  return retryAfterMilliseconds === null ? backoff : Math.max(backoff, retryAfterMilliseconds);
}

/**
 * Bounded retry for recoverable external failures. Use only for idempotent provider work
 * (reads, or writes protected by a provider idempotency key). The final failure is rethrown.
 */
export async function runWithBoundedRetry<Result>(
  operation: () => Promise<Result>,
  isRecoverable: (error: unknown) => boolean,
  retryAfterOf: (error: unknown) => number | null,
  policy: RetryPolicy,
  onRecoverableFailure: (attempt: number, error: unknown, waitMilliseconds: number) => void,
): Promise<Result> {
  if (!Number.isSafeInteger(policy.maxAttempts) || policy.maxAttempts < 1) throw new RangeError('Retry policy requires at least one attempt.');
  for (let attempt: number = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error: unknown) {
      if (!isRecoverable(error) || attempt >= policy.maxAttempts) throw error;
      const wait: number | null = nextRetryDelay(policy, attempt, retryAfterOf(error));
      if (wait === null) throw error;
      onRecoverableFailure(attempt, error, wait);
      await delay(wait);
    }
  }
}
