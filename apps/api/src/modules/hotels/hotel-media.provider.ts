
import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Connection, Model } from 'mongoose';

import { transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { TransactionScope } from '../../database/transaction';
import { assertHotelScope, type Actor } from '../accounts/actor';
import type {
  MediaTarget,
  MediaTargetOperations,
} from '../shared/shared.contracts';

interface HotelMediaRecord {
  _id: { toString(): string };
  photoAssetIds: Array<{ toString(): string }>;
  status: 'Active' | 'Deactivated';
  revision: number;
}

@Injectable()
export class HotelMediaProvider implements MediaTargetOperations {
  constructor(
    @InjectConnection()
    private readonly connection: Connection,

    @InjectModel('Hotel')
    private readonly hotelModel: Model<HotelMediaRecord>,
  ) {}

  async assertCanAttach(actor: Actor, target: MediaTarget): Promise<void> {
    const hotel = await this.findHotel(target);
    assertHotelScope(actor, hotel._id.toString());
  }

  async assertCanRemove(actor: Actor, target: MediaTarget): Promise<void> {
    const hotel = await this.findHotel(target);
    assertHotelScope(actor, hotel._id.toString());
  }

  async assertCanRead(
    _actor: Actor | null,
    target: MediaTarget,
  ): Promise<void> {
    const hotel = await this.findHotel(target);

    if (hotel.status !== 'Active') {
      throw new ApiException(404, 'MEDIA_NOT_FOUND', 'Media was not found');
    }
  }

  async attachAsset(
    target: MediaTarget,
    assetId: string,
    scope: TransactionScope,
  ): Promise<void> {
    const session = transactionSession(this.connection, scope);
    const hotel = await this.findHotel(target);

    const alreadyAttached = hotel.photoAssetIds.some(
      id => id.toString() === assetId,
    );

    if (alreadyAttached) return;

    const result = await this.hotelModel.updateOne(
      {
        _id: hotel._id,
        $expr: { $lt: [{ $size: '$photoAssetIds' }, 5] },
      },
      {
        $addToSet: { photoAssetIds: assetId },
        $inc: { revision: 1 },
      },
      { session, runValidators: true },
    );

    if (result.modifiedCount !== 1) {
      throw new ApiException(409, 'IMAGE_LIMIT_REACHED', 'A hotel cannot have more than five images');
    }
  }

  async detachAsset(
    target: MediaTarget,
    assetId: string,
    scope: TransactionScope,
  ): Promise<void> {
    const session = transactionSession(this.connection, scope);
    const hotel = await this.findHotel(target);

    const result = await this.hotelModel.updateOne(
      {
        _id: hotel._id,
        photoAssetIds: assetId,
      },
      {
        $pull: { photoAssetIds: assetId },
        $inc: { revision: 1 },
      },
      { session, runValidators: true },
    );

    if (result.matchedCount === 0) {
      throw new ApiException(404, 'MEDIA_NOT_FOUND', 'Media was not found');
    }
  }

  private async findHotel(target: MediaTarget): Promise<HotelMediaRecord> {
    if (target.kind !== 'Hotel') {
      throw new Error('Hotel media provider received an invalid target');
    }

    if (!/^[a-fA-F0-9]{24}$/.test(target.id)) {
      throw new ApiException(400, 'INVALID_ID', 'Invalid identifier');
    }

    const hotel = await this.hotelModel.findById(new Types.ObjectId(target.id)).lean();

    if (!hotel) {
      throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel was not found');
    }

    return hotel as HotelMediaRecord;
  }
}
