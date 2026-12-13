import { ModelDefinition } from '@nestjs/mongoose';
import { Schema, Types } from 'mongoose';
import { favouriteKinds, type FavouriteKind } from '../favourite-rules';

const objectId = { type: Schema.Types.ObjectId, required: true } as const;
const text = { type: String, required: true, trim: true } as const;

/** BON-02: one saved Hotel or Itinerary per owner. The title is never stored; reads take the target owner's current one. */
export interface FavouriteRecord {
  readonly _id: Types.ObjectId;
  readonly ownerId: Types.ObjectId;
  readonly kind: FavouriteKind;
  readonly targetId: Types.ObjectId;
  readonly createdAt: Date;
}

/** BON-02: one idempotency record per owner and Idempotency-Key; it keeps no response body. */
export interface FavouriteCreationRecord {
  readonly _id: Types.ObjectId;
  readonly ownerId: Types.ObjectId;
  readonly idempotencyKey: string;
  readonly fingerprint: string;
  readonly favouriteId: Types.ObjectId;
  readonly expiresAt: Date;
}

const favouriteSchema = new Schema({ ownerId: objectId, kind: { ...text, enum: favouriteKinds }, targetId: objectId }, {
  collection: 'favourites', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw',
});
/** BON-02: database backstop for owner-target uniqueness; concurrent saves of one target leave one winner. */
favouriteSchema.index({ ownerId: 1, kind: 1, targetId: 1 }, { unique: true });
/** BON-02: GET /favourites reads one owner's favourites newest first with the id as the final tie-breaker. */
favouriteSchema.index({ ownerId: 1, createdAt: -1, _id: -1 });

const favouriteCreationRecordSchema = new Schema({
  ownerId: objectId, idempotencyKey: { ...text, maxlength: 128 }, fingerprint: { ...text, match: /^[0-9a-f]{64}$/ }, favouriteId: objectId,
  expiresAt: { type: Date, required: true },
}, {
  collection: 'favouriteCreationRecords', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw',
});
favouriteCreationRecordSchema.index({ ownerId: 1, idempotencyKey: 1 }, { unique: true });
/** Housekeeping only: the service compares expiresAt itself, because database TTL cleanup can run late. */
favouriteCreationRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const favouriteDefinitions: ModelDefinition[] = [
  { name: 'Favourite', schema: favouriteSchema },
  { name: 'FavouriteCreationRecord', schema: favouriteCreationRecordSchema },
];
