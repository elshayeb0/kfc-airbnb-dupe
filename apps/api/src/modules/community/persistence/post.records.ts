import type { Types } from 'mongoose';

/** Stored shape of a community post (BLG-01); the author is always the trusted session user. */
export interface PostRecord {
  _id: Types.ObjectId;
  authorId: Types.ObjectId;
  title: string;
  body: string;
  publicationStatus: 'Draft' | 'Published';
  moderationState: 'Visible' | 'Hidden';
  publishedAt: Date | null;
  tags: string[];
  imageAssetIds: Types.ObjectId[];
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CommentRecord {
  _id: Types.ObjectId;
  postId: Types.ObjectId;
  authorId: Types.ObjectId;
  body: string;
  moderationState: 'Visible' | 'Hidden';
  createdAt: Date;
  updatedAt: Date;
}

export interface LikeRecord {
  _id: Types.ObjectId;
  postId: Types.ObjectId;
  userId: Types.ObjectId;
  createdAt: Date;
}

/** BLG-01: one idempotency record per author and Idempotency-Key; it keeps no response body. */
export interface CreationRecordRecord {
  _id: Types.ObjectId;
  authorId: Types.ObjectId;
  idempotencyKey: string;
  fingerprint: string;
  postId: Types.ObjectId;
  expiresAt: Date;
  createdAt: Date;
}

/** BLG-05: one idempotency record per comment author and Idempotency-Key; it keeps no response body. */
export interface CommentCreationRecordRecord {
  _id: Types.ObjectId;
  authorId: Types.ObjectId;
  idempotencyKey: string;
  fingerprint: string;
  commentId: Types.ObjectId;
  expiresAt: Date;
  createdAt: Date;
}
