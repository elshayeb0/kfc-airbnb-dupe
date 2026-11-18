import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Actor } from '../accounts/actor';
import { assertRegisteredUser, isDuplicateKey, normalizeIdempotencyKey } from './community-checks';
import type { LikeRecord } from './persistence/post.records';
import { PostAccess } from './post-access';

/** BLG-06: the contract's LikeResult. */
export interface LikeResultView {
  readonly liked: boolean;
  readonly likeCount: number;
}

@Injectable()
export class LikesService {
  constructor(
    @InjectModel('Like') private readonly likes: Model<LikeRecord>,
    private readonly postAccess: PostAccess,
  ) {}

  /**
   * BLG-06: like a currently public post once. The unique (post, user) index makes a repeated or concurrent like
   * a no-op, so the Idempotency-Key is validated but needs no stored record.
   */
  async like(actor: Actor, postId: string, idempotencyKey: string): Promise<LikeResultView> {
    assertRegisteredUser(actor);
    normalizeIdempotencyKey(idempotencyKey);
    const id: Types.ObjectId = new Types.ObjectId(postId);
    await this.postAccess.requirePublicPost(id);
    const userId: Types.ObjectId = new Types.ObjectId(actor.id);
    try {
      await this.likes.updateOne({ postId: id, userId }, { $setOnInsert: { postId: id, userId } }, { upsert: true }).exec();
    } catch (error: unknown) {
      // A concurrent like by the same user won the unique index; the like exists, which is the requested state.
      if (!isDuplicateKey(error)) throw error;
    }
    return { liked: true, likeCount: await this.likes.countDocuments({ postId: id }).exec() };
  }

  /** BLG-06: remove the own like from a currently public post; unliking again still answers liked false. */
  async unlike(actor: Actor, postId: string): Promise<LikeResultView> {
    assertRegisteredUser(actor);
    const id: Types.ObjectId = new Types.ObjectId(postId);
    await this.postAccess.requirePublicPost(id);
    await this.likes.deleteOne({ postId: id, userId: new Types.ObjectId(actor.id) }).exec();
    return { liked: false, likeCount: await this.likes.countDocuments({ postId: id }).exec() };
  }
}
