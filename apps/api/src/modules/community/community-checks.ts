import { BadRequestException } from '@nestjs/common';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import type { FieldProblem } from './post-rules';

/** BLG-01/05/06: only an active registered traveller authors posts, comments and likes; an administrator role grants nothing here. */
export function assertRegisteredUser(actor: Actor): void {
  if (actor.role !== 'RegisteredUser' || actor.status !== 'Active' || actor.mustChangePassword) {
    throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only a registered traveller can author posts, comments and likes');
  }
}

/** BLG-01/05/06: the contract allows an Idempotency-Key of 1 to 128 characters after trimming. */
export function normalizeIdempotencyKey(value: string): string {
  const key: string = value.trim();
  if (key.length < 1 || key.length > 128) {
    throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'Idempotency-Key', code: 'length', message: 'Idempotency-Key must be 1 to 128 characters' }] });
  }
  return key;
}

export function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

export function throwIfProblems(problems: readonly FieldProblem[]): void {
  if (problems.length > 0) throw new BadRequestException({ message: 'Request validation failed', fieldErrors: problems });
}
