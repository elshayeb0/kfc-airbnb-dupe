import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { fingerprintOf } from './flight-booking.rules';
import type { flightRequestOperations } from './persistence/flights.schemas';

export type FlightRequestOperation = typeof flightRequestOperations[number];

/** Who asked for what: the key is scoped to the actor and the operation. */
export interface FlightRequestIdentity {
  readonly actorId: string; readonly operation: FlightRequestOperation; readonly requestKey: string; readonly requestFingerprint: string;
}
interface FlightRequestKeyRecord {
  readonly actorId: Types.ObjectId; readonly operation: FlightRequestOperation; readonly requestKey: string;
  readonly requestFingerprint: string; readonly resultId: Types.ObjectId;
}

const visibleAsciiKey: RegExp = /^[\x21-\x7e]{1,128}$/;

/** Catalog `IdempotencyHeader`: 1-128 visible ASCII characters; anything else is a 400 with a field error. */
export function requireIdempotencyKey(value: string | undefined): string {
  if (value !== undefined && visibleAsciiKey.test(value)) return value;
  const message: string = 'Idempotency-Key header must contain 1-128 visible ASCII characters';
  throw new BadRequestException({ message: [message], fieldErrors: [{ field: 'Idempotency-Key', code: 'idempotencyKey', message }] });
}

/** FLT-01/03/04: SHA-256 of the operation and its canonical allowed input; the input is never changed. */
export function flightRequestFingerprint(operation: FlightRequestOperation, canonicalInput: unknown): string {
  return fingerprintOf({ operation, input: canonicalInput });
}

function isRequestKeyCollision(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
    && 'keyPattern' in error && typeof error.keyPattern === 'object' && error.keyPattern !== null && 'requestKey' in error.keyPattern;
}

/**
 * FLT-01/03/04 idempotent creation: run a create operation and record its key in the same transaction.
 * The same actor, operation, key and fingerprint replay the original result through `present` (which applies current
 * authorization and state); the same key with another fingerprint is 409. The unique (actor, operation, key) index is the
 * concurrency backstop: of two racing requests only one commits, and the other then replays or conflicts.
 */
@Injectable()
export class FlightRequestKeys {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('FlightRequestKey') private readonly keys: Model<FlightRequestKeyRecord>,
  ) {}

  async run<Result>(identity: FlightRequestIdentity, execute: (session: ClientSession) => Promise<Types.ObjectId>, present: (resultId: Types.ObjectId) => Promise<Result>): Promise<Result> {
    if (!visibleAsciiKey.test(identity.requestKey)) throw new ApiException(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key must contain 1-128 visible ASCII characters');
    const earlier: Types.ObjectId | null = await this.earlierResult(identity, null);
    if (earlier !== null) return present(earlier);
    try {
      const resultId: Types.ObjectId = await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<Types.ObjectId> => {
        const session: ClientSession = transactionSession(this.connection, scope);
        // A transaction retry may run after a racing request committed the same key.
        const raced: Types.ObjectId | null = await this.earlierResult(identity, session);
        if (raced !== null) return raced;
        const created: Types.ObjectId = await execute(session);
        await this.keys.create([{ actorId: new Types.ObjectId(identity.actorId), operation: identity.operation, requestKey: identity.requestKey, requestFingerprint: identity.requestFingerprint, resultId: created }], { session });
        return created;
      });
      return await present(resultId);
    } catch (error: unknown) {
      if (!isRequestKeyCollision(error)) throw error;
      const winner: Types.ObjectId | null = await this.earlierResult(identity, null);
      if (winner === null) throw error;
      return present(winner);
    }
  }

  /** The result of an earlier request with this key, a 409 for different input, or null for a new key. */
  private async earlierResult(identity: FlightRequestIdentity, session: ClientSession | null): Promise<Types.ObjectId | null> {
    const record: FlightRequestKeyRecord | null = await this.keys.findOne({ actorId: new Types.ObjectId(identity.actorId), operation: identity.operation, requestKey: identity.requestKey })
      .session(session).lean<FlightRequestKeyRecord>().exec();
    if (record === null) return null;
    if (record.requestFingerprint !== identity.requestFingerprint) throw new ApiException(409, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
    return record.resultId;
  }
}
