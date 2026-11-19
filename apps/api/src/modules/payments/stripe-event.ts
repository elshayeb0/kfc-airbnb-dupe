import { ApiException } from '../../platform/http';

/** PAY-01/03: the routing facts of a signature-verified Stripe event. Status fields are never trusted. */
export interface VerifiedStripeEvent {
  readonly id: string;
  readonly type: string;
  /** Stripe's signed event creation time; used as the provider success instant for `payment_intent.succeeded`. */
  readonly createdAt: Date;
  readonly objectType: string;
  readonly objectId: string;
  readonly livemode: boolean;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function invalidEvent(): ApiException {
  return new ApiException(400, 'STRIPE_EVENT_INVALID', 'The signed webhook body is not a recognizable Stripe event');
}

/**
 * Parse the exact raw bytes whose signature was verified (not a re-serialized body). Only identity,
 * type, creation time and the referenced object id are read; the outcome is always re-verified with Stripe.
 */
export function parseVerifiedStripeEvent(rawBody: Buffer): VerifiedStripeEvent {
  let payload: unknown;
  try { payload = JSON.parse(rawBody.toString('utf8')); } catch { throw invalidEvent(); }
  if (!isRecord(payload)) throw invalidEvent();
  const { id, type, created, livemode, data } = payload;
  const object: unknown = isRecord(data) ? data['object'] : null;
  if (typeof id !== 'string' || !/^evt_[A-Za-z0-9_]{1,200}$/.test(id) || typeof type !== 'string' || !/^[a-z_.]{1,100}$/.test(type)
    || typeof created !== 'number' || !Number.isSafeInteger(created) || created <= 0 || typeof livemode !== 'boolean' || !isRecord(object)
    || typeof object['id'] !== 'string' || !/^[A-Za-z0-9_]{1,250}$/.test(object['id']) || typeof object['object'] !== 'string' || !/^[a-z_.]{1,100}$/.test(object['object'])) {
    throw invalidEvent();
  }
  return { id, type, createdAt: new Date(created * 1000), objectType: object['object'], objectId: object['id'], livemode };
}
