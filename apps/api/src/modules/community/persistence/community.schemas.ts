import { ModelDefinition } from '@nestjs/mongoose';
import { Schema, Types } from 'mongoose';
const text = {
    type: String, required: true, trim: true
} as const;
const objectId = { type: Schema.Types.ObjectId, required: true } as const;
const moderationState = { ...text, enum: ['Visible', 'Hidden'] } as const;
const postSchema = new Schema({
    authorId: objectId, title: text, body: text, publicationStatus: { ...text, enum: ['Draft', 'Published'] }, moderationState, publishedAt: { type: Date, default: null }, tags: {
        type: [String], required: true, default: undefined, validate: (tags: string[]): boolean => tags.length <= 5 && tags.every(tag => tag.length > 0 && tag.length <= 30 && tag === tag.trim().toLowerCase()) && new Set(tags).size === tags.length
    }, imageAssetIds: {
        type: [Schema.Types.ObjectId], required: true, default: undefined, validate: (values: Types.ObjectId[]): boolean => values.length <= 5 && new Set(values.map(value => value.toString())).size === values.length
    }, revision: {
        type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger
    },
    /** BLG-13: optional reference to one of the author's itineraries; only shown while that itinerary is public. */
    attachedItineraryId: { type: Schema.Types.ObjectId, default: undefined }
}, {
    collection: 'posts', timestamps: true, strict: 'throw'
});
postSchema.pre('validate', function (): void {
    if (this.publicationStatus === 'Published' && !this.publishedAt) this.invalidate('publishedAt', 'Published posts require their first publication time.');
});
postSchema.index({
    authorId: 1, updatedAt: -1, _id: -1
});
postSchema.index({
    publicationStatus: 1, moderationState: 1, publishedAt: -1, _id: -1
});
const commentSchema = new Schema({
    postId: objectId, authorId: objectId, body: { ...text, maxlength: 500 }, moderationState
}, {
    collection: 'comments', timestamps: true, strict: 'throw'
});
commentSchema.index({
    postId: 1, moderationState: 1, createdAt: 1, _id: 1
});
const likeSchema = new Schema({ postId: objectId, userId: objectId }, {
    collection: 'likes', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
likeSchema.index({ postId: 1, userId: 1 }, { unique: true });
const reportSchema = new Schema({
    reporterId: objectId, targetKind: { ...text, enum: ['Post', 'Comment', 'Review', 'Itinerary'] }, targetId: objectId, reason: text, status: { ...text, enum: ['Open', 'Resolved'] }, resolution: {
        type: String, enum: ['Dismissed', 'Hidden', 'Deleted', null], default: null
    }, resolvedBy: { type: Schema.Types.ObjectId, default: null }, resolvedAt: { type: Date, default: null }
}, {
    collection: 'reports', timestamps: true, strict: 'throw'
});
reportSchema.pre('validate', function (): void {
    const complete: boolean = this.resolution != null && this.resolvedBy != null && this.resolvedAt != null;
    const empty: boolean = this.resolution === null && this.resolvedBy === null && this.resolvedAt === null;
    if (this.status === 'Resolved' ? !complete : !empty) this.invalidate('resolution', 'Open reports require null resolution evidence; resolved reports require an outcome, administrator and time.');
});
reportSchema.index({
    reporterId: 1, targetKind: 1, targetId: 1
}, { unique: true });
reportSchema.index({
    status: 1, createdAt: 1, _id: 1
});
/** BLG-01: one record per author and Idempotency-Key for POST /api/posts; it survives post deletion and keeps no response body. */
const postCreationRecordSchema = new Schema({
    authorId: objectId, idempotencyKey: { ...text, maxlength: 128 }, fingerprint: { ...text, match: /^[0-9a-f]{64}$/ }, postId: objectId, expiresAt: { type: Date, required: true }
}, {
    collection: 'postCreationRecords', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
postCreationRecordSchema.index({ authorId: 1, idempotencyKey: 1 }, { unique: true });
/** Housekeeping only: the service compares expiresAt itself, because database TTL cleanup can run late. */
postCreationRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
/** BLG-05: one record per author and Idempotency-Key for POST /api/posts/:id/comments; it survives comment deletion and keeps no response body. */
const commentCreationRecordSchema = new Schema({
    authorId: objectId, idempotencyKey: { ...text, maxlength: 128 }, fingerprint: { ...text, match: /^[0-9a-f]{64}$/ }, commentId: objectId, expiresAt: { type: Date, required: true }
}, {
    collection: 'commentCreationRecords', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
commentCreationRecordSchema.index({ authorId: 1, idempotencyKey: 1 }, { unique: true });
/** Housekeeping only: the service compares expiresAt itself, because database TTL cleanup can run late. */
commentCreationRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
/** GEN-09: one record per reporter and Idempotency-Key for POST /api/reports; it keeps no response body. */
const reportCreationRecordSchema = new Schema({
    reporterId: objectId, idempotencyKey: { ...text, maxlength: 128 }, fingerprint: { ...text, match: /^[0-9a-f]{64}$/ }, reportId: objectId, expiresAt: { type: Date, required: true }
}, {
    collection: 'reportCreationRecords', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
reportCreationRecordSchema.index({ reporterId: 1, idempotencyKey: 1 }, { unique: true });
/** Housekeeping only: the service compares expiresAt itself, because database TTL cleanup can run late. */
reportCreationRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
/** BLG-01/05/06/08, GEN-09: private content persistence; ownership, moderation and visibility operations remain feature work. */
export const communityDefinitions: ModelDefinition[] = [{ name: 'Post', schema: postSchema }, { name: 'Comment', schema: commentSchema }, { name: 'Like', schema: likeSchema }, { name: 'Report', schema: reportSchema }, { name: 'PostCreationRecord', schema: postCreationRecordSchema }, { name: 'CommentCreationRecord', schema: commentCreationRecordSchema }, { name: 'ReportCreationRecord', schema: reportCreationRecordSchema }];

/** BLG-01/08, GEN-09: publication, normalized tags and report evidence also hold for raw writes. */
export const communityCollectionRules: Readonly<Record<string, Record<string, unknown>>> = {
    Post: { $expr: { $and: [
        { $or: [{ $and: [{ $eq: ['$publicationStatus', 'Draft'] }, { $in: [{ $type: '$publishedAt' }, ['null', 'date']] }] }, { $and: [{ $eq: ['$publicationStatus', 'Published'] }, { $eq: [{ $type: '$publishedAt' }, 'date'] }] }] },
        { $lte: [{ $size: '$tags' }, 5] }, { $eq: [{ $size: '$tags' }, { $size: { $setUnion: ['$tags', []] } }] },
        { $allElementsTrue: { $map: { input: '$tags', as: 'tag', in: { $and: [{ $gt: [{ $strLenCP: '$$tag' }, 0] }, { $lte: [{ $strLenCP: '$$tag' }, 30] }, { $eq: ['$$tag', { $toLower: { $trim: { input: '$$tag' } } }] }] } } } },
        { $lte: [{ $size: '$imageAssetIds' }, 5] }, { $eq: [{ $size: '$imageAssetIds' }, { $size: { $setUnion: ['$imageAssetIds', []] } }] },
    ] } },
    Report: { $expr: { $or: [
        { $and: [{ $eq: ['$status', 'Open'] }, { $eq: [{ $type: '$resolution' }, 'null'] }, { $eq: [{ $type: '$resolvedBy' }, 'null'] }, { $eq: [{ $type: '$resolvedAt' }, 'null'] }] },
        { $and: [{ $eq: ['$status', 'Resolved'] }, { $in: ['$resolution', ['Dismissed', 'Hidden', 'Deleted']] }, { $eq: [{ $type: '$resolvedBy' }, 'objectId'] }, { $eq: [{ $type: '$resolvedAt' }, 'date'] }] },
    ] } },
};
