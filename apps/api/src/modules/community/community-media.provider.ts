import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Connection, Model } from 'mongoose';
import { AccountsService } from '../accounts/accounts.service';
import { canReadPost } from './post-rules';

import {
  transactionSession,
} from '../../database/transaction';
import type { TransactionScope } from '../../database/transaction';
import { ApiException } from '../../platform/http';

import type { MediaTarget } from '../shared/shared.contracts';
import type { CommunityMediaOperations } from './community-media.operations';
import type { Actor } from '../accounts/actor';

interface PostMediaRecord {
  authorId: Types.ObjectId;
  imageAssetIds: Types.ObjectId[];
  publicationStatus: 'Draft' | 'Published';
  moderationState: 'Visible' | 'Hidden';
}

@Injectable()
export class CommunityMediaProvider implements CommunityMediaOperations {
  constructor(
    @InjectConnection()
    private readonly connection: Connection,

    @InjectModel('Post')
    private readonly postModel: Model<PostMediaRecord>,
    private readonly accounts: AccountsService,

  ) {}

async assertCanAttach(actor: Actor, target: MediaTarget): Promise<void> {
  this.assertPostTarget(target);
  const post = await this.postModel
    .findById(this.toObjectId(target.id))
    .select({ authorId: 1 })
    .lean();

  if (!post) throw new ApiException(404, 'POST_NOT_FOUND', 'Post was not found');
  if (post.authorId.toString() !== actor.id) {
    throw new ApiException(403, 'MEDIA_FORBIDDEN', 'You cannot attach images to this post');
  }
}

async assertCanRead(actor: Actor | null, target: MediaTarget): Promise<void> {
  this.assertPostTarget(target);
  const post = await this.postModel
    .findById(this.toObjectId(target.id))
    .select({ authorId: 1, publicationStatus: 1, moderationState: 1 })
    .lean();

  if (!post) throw new ApiException(404, 'POST_NOT_FOUND', 'Post was not found');

  const authorId: string = post.authorId.toString();
  const authorStatus = await this.accounts.readAccountStatus(authorId);
  const canRead: boolean = canReadPost({
    authorId,
    publicationStatus: post.publicationStatus,
    moderationState: post.moderationState,
    authorDeactivated: authorStatus === null || authorStatus === 'Deactivated',
  }, actor === null ? null : { id: actor.id, isAdministrator: actor.role === 'Administrator' });
  if (!canRead) {
    throw new ApiException(404, 'MEDIA_NOT_FOUND', 'Media was not found');
  }
}
async assertCanRemove(actor: Actor, target: MediaTarget): Promise<void> {
  this.assertPostTarget(target);
  const post = await this.postModel
    .findById(this.toObjectId(target.id))
    .select({ authorId: 1 })
    .lean();

  if (!post) throw new ApiException(404, 'POST_NOT_FOUND', 'Post was not found');
  if (post.authorId.toString() !== actor.id) {
    throw new ApiException(403, 'MEDIA_FORBIDDEN', 'You cannot remove images from this post');
  }
}

  async attachAsset(
    target: MediaTarget,
    assetId: string,
    scope: TransactionScope,
  ): Promise<void> {
    this.assertPostTarget(target);

    const postId = this.toObjectId(target.id);
    const imageId = this.toObjectId(assetId);
    const session = transactionSession(this.connection, scope);

    const alreadyAttached = await this.postModel.exists({
      _id: postId,
      imageAssetIds: imageId,
    }).session(session);

    if (alreadyAttached) return;

    const result = await this.postModel.updateOne(
      {
        _id: postId,
        $expr: {
          $lt: [{ $size: '$imageAssetIds' }, 5],
        },
      },
      {
        $addToSet: { imageAssetIds: imageId },
        $inc: { revision: 1 },
      },
      { session },
    );

    if (result.modifiedCount === 0) {
      const postExists = await this.postModel.exists({
        _id: postId,
      }).session(session);

      if (!postExists) {
        throw new ApiException(404, 'POST_NOT_FOUND', 'Post was not found');
      }

      throw new ApiException(
        409,
        'IMAGE_LIMIT_REACHED',
        'A post cannot have more than five images',
      );
    }
  }

  async detachAsset(
    target: MediaTarget,
    assetId: string,
    scope: TransactionScope,
  ): Promise<void> {
    this.assertPostTarget(target);

    const postId = this.toObjectId(target.id);
    const imageId = this.toObjectId(assetId);
    const session = transactionSession(this.connection, scope);

    const result = await this.postModel.updateOne(
      {
        _id: postId,
        imageAssetIds: imageId,
      },
      {
        $pull: { imageAssetIds: imageId },
        $inc: { revision: 1 },
      },
      { session },
    );

    if (result.matchedCount === 0) {
      const postExists = await this.postModel.exists({
        _id: postId,
      }).session(session);

      if (!postExists) {
        throw new ApiException(404, 'POST_NOT_FOUND', 'Post was not found');
      }
    }
  }

  private assertPostTarget(target: MediaTarget): void {
    if (target.kind !== 'Post') {
      throw new ApiException(
        400,
        'INVALID_MEDIA_TARGET',
        'Community media operations only support posts',
      );
    }
  }

  private toObjectId(value: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(value)) {
      throw new ApiException(400, 'INVALID_ID', 'Invalid identifier');
    }

    return new Types.ObjectId(value);
  }

  private rejectUntilPermissionsAreConfigured(): never {
    throw new ApiException(
      503,
      'MEDIA_AUTHORIZATION_NOT_CONFIGURED',
      'Post media permissions have not been configured',
    );
  }
}
