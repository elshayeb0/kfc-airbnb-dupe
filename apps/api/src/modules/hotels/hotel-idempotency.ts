import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { isDuplicateKeyError } from './hotel-records';

/** HTL-01/03/04/21/23/26: the catalog POST operations that carry an Idempotency-Key. */
export type HotelRequestOperation = 'CreateHotel' | 'CreateRoom' | 'AddAvailability' | 'CreateReview' | 'CancelBooking' | 'ReplyToReview';

/** Who asked for what: the key is scoped to the actor and the operation. */
export interface RequestIdentity {
  readonly actorId: string;
  readonly operation: HotelRequestOperation;
  readonly requestKey: string;
  readonly requestFingerprint: string;
}

interface RequestKeyRecord {
  readonly actorId: Types.ObjectId;
  readonly operation: HotelRequestOperation;
  readonly requestKey: string;
  readonly requestFingerprint: string;
  readonly resultId: Types.ObjectId;
}

const VISIBLE_ASCII_KEY: RegExp = /^[\x21-\x7e]{1,128}$/;

/** Catalog `IdempotencyHeader`: 1-128 visible ASCII characters; anything else is the standard 400 with fieldErrors. */
export function requireIdempotencyKey(value: string | undefined): string {
  if (value !== undefined && VISIBLE_ASCII_KEY.test(value)) return value;
  const message: string = 'Idempotency-Key header must contain 1-128 visible ASCII characters';
  throw new BadRequestException({ message: [message], fieldErrors: [{ field: 'Idempotency-Key', code: 'idempotencyKey', message }] });
}

/** Deterministic JSON: object keys sorted at every level, so equal input always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries: [string, unknown][] = Object.entries(value)
      .filter(([, item]: [string, unknown]): boolean => item !== undefined)
      .sort(([left]: [string, unknown], [right]: [string, unknown]): number => left.localeCompare(right));
    return `{${entries.map(([key, item]: [string, unknown]): string => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** SHA-256 of the operation and its canonical allowed input. The input object itself is never changed. */
export function requestFingerprint(operation: HotelRequestOperation, canonicalInput: unknown): string {
  return createHash('sha256').update(canonicalJson({ operation, input: canonicalInput })).digest('hex');
}

/**
 * HTL-01/03/04 catalog idempotency: run a create operation and record its key in the same transaction.
 * The same actor, operation, key and fingerprint replay the original result (re-read with current
 * authorization already checked by the caller); the same key with another fingerprint is 409. The unique
 * (actor, operation, key) index is the concurrency backstop: of two racing requests only one can commit,
 * and the other then replays or conflicts like any later retry.
 */
@Injectable()
export class HotelRequestKeys {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('HotelRequestKey') private readonly keys: Model<RequestKeyRecord>,
  ) {}

  async run<Result>(
    identity: RequestIdentity,
    execute: (session: ClientSession, scope: TransactionScope) => Promise<Types.ObjectId>,
    present: (resultId: Types.ObjectId) => Promise<Result>,
  ): Promise<Result> {
    if (!VISIBLE_ASCII_KEY.test(identity.requestKey)) throw new ApiException(400, 'HTTP_400', 'Idempotency-Key must contain 1-128 visible ASCII characters');
    const earlier: Types.ObjectId | null = await this.earlierResult(identity, null);
    if (earlier !== null) return present(earlier);
    try {
      const resultId: Types.ObjectId = await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<Types.ObjectId> => {
        const session: ClientSession = transactionSession(this.connection, scope);
        // A transaction retry may arrive after a racing request committed the same key.
        const raced: Types.ObjectId | null = await this.earlierResult(identity, session);
        if (raced !== null) return raced;
        const created: Types.ObjectId = await execute(session, scope);
        await this.keys.create([{ ...this.filter(identity), requestFingerprint: identity.requestFingerprint, resultId: created }], { session });
        return created;
      });
      return present(resultId);
    } catch (error: unknown) {
      if (!this.isKeyCollision(error)) throw error;
      const winner: Types.ObjectId | null = await this.earlierResult(identity, null);
      if (winner === null) throw error;
      return present(winner);
    }
  }

  /** The result of an earlier request with this key, a conflict for different input, or null for a new key. */
  private async earlierResult(identity: RequestIdentity, session: ClientSession | null): Promise<Types.ObjectId | null> {
    const record: RequestKeyRecord | null = await this.keys.findOne(this.filter(identity)).session(session).lean<RequestKeyRecord>().exec();
    if (record === null) return null;
    if (record.requestFingerprint !== identity.requestFingerprint) {
      throw new ApiException(409, 'STATE_CONFLICT', 'This Idempotency-Key was already used for a different request');
    }
    return record.resultId;
  }

  private filter(identity: RequestIdentity): { actorId: Types.ObjectId; operation: HotelRequestOperation; requestKey: string } {
    return { actorId: new Types.ObjectId(identity.actorId), operation: identity.operation, requestKey: identity.requestKey };
  }

  private isKeyCollision(error: unknown): boolean {
    return isDuplicateKeyError(error) && typeof error === 'object' && error !== null && 'keyPattern' in error
      && typeof error.keyPattern === 'object' && error.keyPattern !== null && 'requestKey' in error.keyPattern;
  }
}
