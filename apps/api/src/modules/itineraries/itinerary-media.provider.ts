import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { ClientSession, Connection, Model } from 'mongoose';

import { transactionSession } from '../../database/transaction';
import type { TransactionScope } from '../../database/transaction';
import { ApiException } from '../../platform/http';

import type { MediaTarget } from '../shared/shared.contracts';
import type { MediaAuthorization } from '../shared/media.authorization';
import type { Actor } from '../accounts/actor';
import { AccountsService } from '../accounts/accounts.service';

interface ActivityMediaRecord {
  itineraryId: Types.ObjectId;
  imageAssetIds: Types.ObjectId[];
}

interface ItineraryAccessRecord {
  ownerId: Types.ObjectId;
  visibility: 'Private' | 'Public';
  moderationState: 'Visible' | 'Hidden';
}

@Injectable()
export class ItineraryMediaProvider implements MediaAuthorization {
  constructor(
    @InjectConnection()
    private readonly connection: Connection,

    @InjectModel('Activity')
    private readonly activityModel: Model<ActivityMediaRecord>,

    @InjectModel('Itinerary')
    private readonly itineraryModel: Model<ItineraryAccessRecord>,

     private readonly accounts: AccountsService,
  ) {}

async assertCanAttach(actor: Actor, target: MediaTarget): Promise<void> {
  const itinerary = await this.findTargetItinerary(target);

  if (itinerary.ownerId.toString() !== actor.id) {
    throw new ApiException(403, 'MEDIA_FORBIDDEN', 'You cannot attach images to this activity');
  }
}

async assertCanRemove(actor: Actor, target: MediaTarget): Promise<void> {
  const itinerary = await this.findTargetItinerary(target);

  if (itinerary.ownerId.toString() !== actor.id) {
    throw new ApiException(403, 'MEDIA_FORBIDDEN', 'You cannot remove images from this activity');
  }
}

async assertCanRead(actor: Actor | null, target: MediaTarget): Promise<void> {
  const itinerary = await this.findTargetItinerary(target);

  const isOwner = actor !== null && itinerary.ownerId.toString() === actor.id;

  if (isOwner) {
    return;
  }

  const isPublic =
    itinerary.visibility === 'Public' &&
    itinerary.moderationState === 'Visible';

  if (!isPublic) {
    throw new ApiException(404, 'MEDIA_NOT_FOUND', 'Media was not found');
  }

  const ownerStatus = await this.accounts.readAccountStatus(
    itinerary.ownerId.toString(),
  );

  if (ownerStatus !== 'Active' && ownerStatus !== 'Suspended') {
  throw new ApiException(404, 'MEDIA_NOT_FOUND', 'Media was not found');
}
}

  async attachAsset(
    target: MediaTarget,
    assetId: string,
    scope: TransactionScope,
  ): Promise<void> {
    this.assertActivityTarget(target);

    const session = transactionSession(this.connection, scope);
    const activityId = this.toObjectId(target.id);
    const imageId = this.toObjectId(assetId);
    await this.guardParent(activityId, session);

    const alreadyAttached = await this.activityModel.exists({
      _id: activityId,
      imageAssetIds: imageId,
    }).session(session);

    if (alreadyAttached) return;

    const result = await this.activityModel.updateOne(
      {
        _id: activityId,
        $expr: { $lt: [{ $size: '$imageAssetIds' }, 5] },
      },
      { $addToSet: { imageAssetIds: imageId } },
      { session },
    );

    if (result.modifiedCount === 0) {
      const exists = await this.activityModel.exists({
        _id: activityId,
        imageAssetIds: imageId,
      }).session(session);

      if (exists) return;

      const activityExists = await this.activityModel.exists({
        _id: activityId,
      }).session(session);

      if (!activityExists) {
        throw new ApiException(404, 'ACTIVITY_NOT_FOUND', 'Activity was not found');
      }

      throw new ApiException(409, 'IMAGE_LIMIT_REACHED', 'An activity cannot have more than five images');
    }
  }

  async detachAsset(
    target: MediaTarget,
    assetId: string,
    scope: TransactionScope,
  ): Promise<void> {
    this.assertActivityTarget(target);

    const session = transactionSession(this.connection, scope);
    const activityId: Types.ObjectId = this.toObjectId(target.id);
    await this.guardParent(activityId, session);

    const result = await this.activityModel.updateOne(
      {
        _id: activityId,
        imageAssetIds: this.toObjectId(assetId),
      },
      { $pull: { imageAssetIds: this.toObjectId(assetId) } },
      { session },
    );

    if (result.matchedCount === 0) {
      const activityExists = await this.activityModel.exists({
        _id: activityId,
      }).session(session);

      if (!activityExists) {
        throw new ApiException(404, 'ACTIVITY_NOT_FOUND', 'Activity was not found');
      }
    }
  }

  /** ITN-21: image writes coordinate with the revision guard of an in-flight clone. */
  private async guardParent(activityId: Types.ObjectId, session: ClientSession): Promise<void> {
    const activity = await this.activityModel.findById(activityId).select('itineraryId').session(session).lean().exec();
    if (!activity) throw new ApiException(404, 'ACTIVITY_NOT_FOUND', 'Activity was not found');
    const guarded = await this.itineraryModel.updateOne({ _id: activity.itineraryId }, { $inc: { revision: 1 } }, { session });
    if (guarded.matchedCount !== 1) throw new ApiException(404, 'ITINERARY_NOT_FOUND', 'Itinerary was not found');
  }

  private async findTargetItinerary(
    target: MediaTarget,
  ): Promise<ItineraryAccessRecord> {
    this.assertActivityTarget(target);

    const activity = await this.activityModel
      .findById(this.toObjectId(target.id))
      .select({ itineraryId: 1 })
      .lean();

    if (!activity) {
      throw new ApiException(404, 'ACTIVITY_NOT_FOUND', 'Activity was not found');
    }

    const itinerary = await this.itineraryModel
      .findById(activity.itineraryId)
      .select({ ownerId: 1, visibility: 1, moderationState: 1 })
      .lean();

    if (!itinerary) {
      throw new ApiException(404, 'ITINERARY_NOT_FOUND', 'Itinerary was not found');
    }

    return itinerary;
  }

  private assertActivityTarget(target: MediaTarget): void {
    if (target.kind !== 'Activity') {
      throw new ApiException(400, 'INVALID_MEDIA_TARGET', 'Itineraries media operations only support activities');
    }
  }

  private toObjectId(value: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(value)) {
      throw new ApiException(400, 'INVALID_ID', 'Invalid identifier');
    }

    return new Types.ObjectId(value);
  }
}
