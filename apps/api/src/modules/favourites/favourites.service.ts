import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, transactionSession, type TransactionScope } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { MAX_PUBLIC_HOTEL_SUMMARY_IDS, PUBLIC_HOTEL_SUMMARIES, type PublicHotelSummaries } from '../hotels/contracts';
import { MAX_PUBLIC_ITINERARY_TITLE_IDS, PUBLIC_ITINERARY_TITLES, type PublicItineraryTitles } from '../itineraries/public-itinerary-titles';
import {
  chunks, decideFavouriteCreation, favouriteCreationExpiry, favouriteFingerprint, favouriteKinds, favouritePageSize, pageOf,
  type CreationDecision, type FavouriteKind, type FavouriteTarget,
} from './favourite-rules';
import type { FavouriteDto, FavouritePageDto } from './favourites.dto';
import type { FavouriteCreationRecord, FavouriteRecord } from './persistence/favourites.schemas';

const objectIdPattern: RegExp = /^[a-fA-F0-9]{24}$/;

/** BON-02: one concealment answer for every unusable target, so the reason never leaks. */
const targetNotFound = (): ApiException => new ApiException(404, 'NOT_FOUND', 'Favourite target not found');
const favouriteNotFound = (): ApiException => new ApiException(404, 'NOT_FOUND', 'Favourite not found');
const keyConflict = (message: string): ApiException => new ApiException(409, 'STATE_CONFLICT', message);

type ListedRecord = Pick<FavouriteRecord, '_id' | 'kind' | 'targetId' | 'createdAt'>;
interface SavedFavourite {
  readonly record: ListedRecord;
  readonly title: string;
}

function invalid(field: string, code: string, message: string): BadRequestException {
  return new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field, code, message }] });
}

/** BON-02: RegisteredUser alone has traveller features; staff, inactive and temporary-password actors are refused. */
function assertTraveller(actor: Actor): void {
  if (actor.role !== 'RegisteredUser' || actor.status !== 'Active' || actor.mustChangePassword) {
    throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only an active registered traveller can manage favourites');
  }
}

/** BON-02: the contract allows an Idempotency-Key of 1 to 128 characters after trimming. */
function normalizeIdempotencyKey(value: string): string {
  const key: string = value.trim();
  if (key.length < 1 || key.length > 128) throw invalid('Idempotency-Key', 'length', 'Idempotency-Key must be 1 to 128 characters');
  return key;
}

/** BON-02: the same field rules as the HTTP DTO, enforced for programmatic callers too. */
function validTarget(input: FavouriteTarget): FavouriteTarget {
  if (!(favouriteKinds as readonly string[]).includes(input.kind)) throw invalid('kind', 'enum', 'kind must be Hotel or Itinerary');
  if (!objectIdPattern.test(input.targetId)) throw invalid('targetId', 'objectId', 'targetId must be a 24-character hexadecimal id');
  return { kind: input.kind, targetId: input.targetId.toLowerCase() };
}

function assertPage(page: number): void {
  if (!Number.isSafeInteger(page) || page < 1) throw invalid('page', 'range', 'page must be a whole number from 1');
}

function isDuplicateKey(error: unknown): error is { readonly code: 11000; readonly keyPattern?: Readonly<Record<string, unknown>> } {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

/** BON-02: true when a duplicate-key error came from the owner/kind/target uniqueness index. */
function isTargetCollision(error: { readonly keyPattern?: Readonly<Record<string, unknown>> }): boolean {
  return error.keyPattern !== undefined && 'targetId' in error.keyPattern;
}

function view(record: Pick<FavouriteRecord, '_id' | 'kind' | 'targetId' | 'createdAt'>, title: string): FavouriteDto {
  return { id: record._id.toHexString(), kind: record.kind, targetId: record.targetId.toHexString(), title, createdAt: record.createdAt.toISOString() };
}

/**
 * BON-02: a registered traveller's favourites list of hotels and public itineraries. Favourites stores only the owner,
 * the kind and the target id; whether a target may be shown, and its title, come on every read from the owning domain
 * (Hotels: Active hotels; Itineraries: Public, Visible itineraries of authors who are not deactivated), so a target that
 * stops being public disappears from the items and the total, and comes back if it becomes public again.
 */
@Injectable()
export class FavouritesService {
  constructor(
    @InjectModel('Favourite') private readonly favourites: Model<FavouriteRecord>,
    @InjectModel('FavouriteCreationRecord') private readonly creationRecords: Model<FavouriteCreationRecord>,
    @InjectConnection() private readonly connection: Connection,
    @Inject(PUBLIC_HOTEL_SUMMARIES) private readonly hotels: PublicHotelSummaries,
    @Inject(PUBLIC_ITINERARY_TITLES) private readonly itineraries: PublicItineraryTitles,
  ) {}

  /**
   * BON-02 (GET /favourites): the actor's currently visible favourites, newest first with the id as the final
   * tie-breaker, ten per page. Visibility is applied to the whole list before the page and total are taken. The read
   * rechecks every saved target, so its cost grows with the number of favourites one traveller keeps.
   */
  async list(actor: Actor, page: number): Promise<FavouritePageDto> {
    assertTraveller(actor);
    assertPage(page);
    const records: ListedRecord[] = await this.favourites.find({ ownerId: new Types.ObjectId(actor.id) })
      .sort({ createdAt: -1, _id: -1 }).select('_id kind targetId createdAt').lean<ListedRecord[]>().exec();
    const titles: ReadonlyMap<string, string> = await this.currentTitles(records);
    const visible: FavouriteDto[] = records.flatMap((record: ListedRecord): FavouriteDto[] => {
      const title: string | undefined = titles.get(targetKey(record.kind, record.targetId.toHexString()));
      return title === undefined ? [] : [view(record, title)];
    });
    const selected: { readonly items: readonly FavouriteDto[]; readonly total: number } = pageOf(visible, page);
    return { items: [...selected.items], page, pageSize: favouritePageSize, total: selected.total };
  }

  /**
   * BON-02 (POST /favourites): save a currently public hotel or itinerary once per owner. An unknown or non-public
   * target is 404 without a reason, also on a replay. The same owner and Idempotency-Key with the same input return the
   * same favourite; other input with that key, or a target already saved under another key, is 409 STATE_CONFLICT.
   */
  async add(actor: Actor, input: FavouriteTarget, idempotencyKey: string): Promise<FavouriteDto> {
    assertTraveller(actor);
    const key: string = normalizeIdempotencyKey(idempotencyKey);
    const target: FavouriteTarget = validTarget(input);
    try {
      return await this.addOnce(actor, key, target);
    } catch (error: unknown) {
      // Concurrent requests with one key meet as a transaction write conflict, which the transaction helper retries
      // into a replay; a collision on the owner/kind/target index means the target is already saved.
      if (isDuplicateKey(error) && isTargetCollision(error)) throw keyConflict('This hotel or itinerary is already in your favourites');
      throw error;
    }
  }

  /**
   * BON-02 (DELETE /favourites/:id): remove the actor's own favourite after explicit confirmation. Another owner's or a
   * missing favourite is 404; a repeated removal finds nothing and changes nothing. The target's visibility does not
   * matter, so a traveller can always drop a favourite that is no longer shown.
   */
  async remove(actor: Actor, favouriteId: string, confirmation: { readonly confirmed: boolean }): Promise<void> {
    assertTraveller(actor);
    if (confirmation.confirmed !== true) throw invalid('confirmed', 'equals', 'confirmed must be true');
    if (!objectIdPattern.test(favouriteId)) throw invalid('id', 'objectId', 'id must be a 24-character hexadecimal id');
    const result = await this.favourites.deleteOne({ _id: new Types.ObjectId(favouriteId), ownerId: new Types.ObjectId(actor.id) }).exec();
    if (result.deletedCount !== 1) throw favouriteNotFound();
  }

  /**
   * BON-02: decide the key first (other input with it is 409 whatever the target), then require a public target for a
   * replay or a new save (404), then write the creation record and the favourite in one transaction, so a key and its
   * effect commit together. The target check reads the owning domain's current state; it writes nothing.
   */
  private async addOnce(actor: Actor, key: string, target: FavouriteTarget): Promise<FavouriteDto> {
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const targetId: Types.ObjectId = new Types.ObjectId(target.targetId);
    const fingerprint: string = favouriteFingerprint(target);
    const saved: SavedFavourite = await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<SavedFavourite> => {
      const session = transactionSession(this.connection, scope);
      const now: Date = new Date();
      const prior: FavouriteCreationRecord | null = await this.creationRecords.findOne({ ownerId, idempotencyKey: key }).session(session).lean<FavouriteCreationRecord>().exec();
      const existing: ListedRecord | null = prior === null ? null
        : await this.favourites.findOne({ _id: prior.favouriteId, ownerId }).session(session).select('_id kind targetId createdAt').lean<ListedRecord>().exec();
      const decision: CreationDecision = decideFavouriteCreation(
        prior === null ? null : { fingerprint: prior.fingerprint, expiresAt: prior.expiresAt, favouriteId: prior.favouriteId.toHexString() },
        fingerprint, existing !== null, now,
      );
      if (decision.kind === 'Conflict') throw keyConflict('This Idempotency-Key was already used with a different favourite');
      if (decision.kind === 'Removed') throw keyConflict('The favourite saved with this Idempotency-Key was removed; use a new key to save it again');
      const title: string = await this.requirePublicTitle(target);
      if (decision.kind === 'ReturnExisting' && existing !== null) return { record: existing, title };
      if (prior !== null) await this.creationRecords.deleteOne({ _id: prior._id }).session(session).exec();
      // A target already saved under another key fails the unique owner/kind/target index; add() maps that to 409.
      const favouriteId: Types.ObjectId = new Types.ObjectId();
      await new this.creationRecords({ ownerId, idempotencyKey: key, fingerprint, favouriteId, expiresAt: favouriteCreationExpiry(now) }).save({ session });
      const created = await new this.favourites({ _id: favouriteId, ownerId, kind: target.kind, targetId }).save({ session });
      return { record: { _id: created._id, kind: target.kind, targetId, createdAt: created.createdAt }, title };
    });
    return view(saved.record, saved.title);
  }

  /** BON-02: the target's current public name or title, or the single concealed 404. */
  private async requirePublicTitle(target: FavouriteTarget): Promise<string> {
    const titles: ReadonlyMap<string, string> = await this.currentTitles([{ kind: target.kind, targetId: new Types.ObjectId(target.targetId) }]);
    const title: string | undefined = titles.get(targetKey(target.kind, target.targetId));
    if (title === undefined) throw targetNotFound();
    return title;
  }

  /** BON-02: current titles of the publicly readable targets, asked from each owning domain in bounded batches. */
  private async currentTitles(records: readonly Pick<FavouriteRecord, 'kind' | 'targetId'>[]): Promise<ReadonlyMap<string, string>> {
    const idsOf = (kind: FavouriteKind): string[] => [...new Set(records.filter((record): boolean => record.kind === kind).map((record): string => record.targetId.toHexString()))];
    const titles: Map<string, string> = new Map();
    for (const batch of chunks(idsOf('Hotel'), MAX_PUBLIC_HOTEL_SUMMARY_IDS)) {
      for (const hotel of await this.hotels.readPublicHotelSummaries(batch)) titles.set(targetKey('Hotel', hotel.hotelId), hotel.name);
    }
    for (const batch of chunks(idsOf('Itinerary'), MAX_PUBLIC_ITINERARY_TITLE_IDS)) {
      for (const itinerary of await this.itineraries.readPublicItineraryTitles(batch)) titles.set(targetKey('Itinerary', itinerary.itineraryId), itinerary.title);
    }
    return titles;
  }
}

function targetKey(kind: FavouriteKind, targetId: string): string {
  return `${kind}:${targetId.toLowerCase()}`;
}
