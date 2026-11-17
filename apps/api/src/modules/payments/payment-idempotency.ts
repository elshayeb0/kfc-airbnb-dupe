import { createHash } from 'node:crypto';
import type { IdempotentOperation } from './payment.types';

/** Catalog `IdempotencyHeader`: 1-128 visible ASCII characters. */
const idempotencyKeyPattern: RegExp = /^[\x21-\x7e]{1,128}$/;

export function isValidIdempotencyKey(key: string): boolean {
  return idempotencyKeyPattern.test(key);
}

/**
 * PAY-01/02: fingerprint of the canonical allowed request for one operation (SHA-256 of sorted-key JSON).
 * The same actor, operation and key with a different fingerprint is a conflicting reuse (409).
 */
export function requestFingerprint(operation: IdempotentOperation, input: Readonly<Record<string, string | boolean>>): string {
  const canonical: string = JSON.stringify([operation, Object.keys(input).sort().map((field: string): [string, string | boolean] => [field, input[field] ?? ''])]);
  return createHash('sha256').update(canonical).digest('hex');
}
