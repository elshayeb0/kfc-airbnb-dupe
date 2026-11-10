import { ModelDefinition } from '@nestjs/mongoose';
import { Schema, Types } from 'mongoose';
const text = {
    type: String, required: true, trim: true
} as const;
const objectId = { type: Schema.Types.ObjectId, required: true } as const;
const moderationState = { ...text, enum: ['Visible', 'Hidden'] } as const;
const postSchema = new Schema({
    authorId: objectId, title: text, body: text, publicationStatus: { ...text, enum: ['Draft', 'Published'] }, moderationState, publishedAt: { type: Date, default: undefined }, tags: {
        type: [String], required: true, default: undefined, validate: (tags: string[]): boolean => tags.length <= 5 && tags.every(tag => tag.length > 0 && tag.length <= 30 && tag === tag.trim().toLowerCase()) && new Set(tags).size === tags.length
    }, imageAssetIds: {
        type: [Schema.Types.ObjectId], required: true, default: undefined, validate: (values: Types.ObjectId[]): boolean => values.length <= 5
    }, revision: {
        type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger
    }
}, {
    collection: 'posts', timestamps: true, strict: 'throw'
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
        type: String, enum: ['Dismissed', 'Hidden', 'Deleted', null], default: undefined
    }, resolvedBy: { type: Schema.Types.ObjectId, default: undefined }, resolvedAt: { type: Date, default: undefined }
}, {
    collection: 'reports', timestamps: true, strict: 'throw'
});
reportSchema.index({
    reporterId: 1, targetKind: 1, targetId: 1
}, { unique: true });
reportSchema.index({
    status: 1, createdAt: 1, _id: 1
});
/** BLG-01/05/06/08, GEN-09: private content persistence; ownership, moderation and visibility operations remain feature work. */
export const communityDefinitions: ModelDefinition[] = [{ name: 'Post', schema: postSchema }, { name: 'Comment', schema: commentSchema }, { name: 'Like', schema: likeSchema }, { name: 'Report', schema: reportSchema }];
