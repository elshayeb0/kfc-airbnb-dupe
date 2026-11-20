import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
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
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /**
   * BLG-06: like a currently public post once. The post and its author are guarded in the same transaction as the like,
   * so a concurrent delete, hide or deactivation can never leave a like on content that is no longer public.
   * The Idempotency-Key is required and validated, but this operation's idempotence comes from the unique (post, user)
   * like: identical likes always end liked, so the key is not bound to a stored request fingerprint.
   */
  async like(actor: Actor, postId: string, idempotencyKey: string): Promise<LikeResultView> {
    assertRegisteredUser(actor);
    normalizeIdempotencyKey(idempotencyKey);
    const id: Types.ObjectId = new Types.ObjectId(postId);
    const userId: Types.ObjectId = new Types.ObjectId(actor.id);
    const write = (): Promise<LikeResultView> => runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<LikeResultView> => {
      await this.postAccess.guardPublicPost(id, scope);
      const session = transactionSession(this.connection, scope);
      await this.likes.updateOne({ postId: id, userId }, { $setOnInsert: { postId: id, userId } }, { upsert: true, session }).exec();
      return { liked: true, likeCount: await this.likes.countDocuments({ postId: id }).session(session).exec() };
    });
    try {
      return await write();
    } catch (error: unknown) {
      // A concurrent like by the same user won the unique index; rerunning finds it and answers liked.
      if (!isDuplicateKey(error)) throw error;
      return write();
    }
  }

  /** BLG-06: remove the own like from a currently public post, guarded like a new like; unliking again answers liked false. */
  async unlike(actor: Actor, postId: string): Promise<LikeResultView> {
    assertRegisteredUser(actor);
    const id: Types.ObjectId = new Types.ObjectId(postId);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<LikeResultView> => {
      await this.postAccess.guardPublicPost(id, scope);
      const session = transactionSession(this.connection, scope);
      await this.likes.deleteOne({ postId: id, userId: new Types.ObjectId(actor.id) }).session(session).exec();
      return { liked: false, likeCount: await this.likes.countDocuments({ postId: id }).session(session).exec() };
    });
  }
}
