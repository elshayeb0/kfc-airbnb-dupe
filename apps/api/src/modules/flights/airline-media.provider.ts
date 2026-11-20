import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Connection, Model } from 'mongoose';

import { transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { TransactionScope } from '../../database/transaction';
import { assertAirlineScope, type Actor } from '../accounts/actor';
import type {
  MediaTarget,
  MediaTargetOperations,
} from '../shared/shared.contracts';

interface AirlineMediaRecord {
  _id: { toString(): string };
  logoAssetId?: { toString(): string };
  status: 'Active' | 'Deactivated';
  revision: number;
}

@Injectable()
export class AirlineMediaProvider implements MediaTargetOperations {
  constructor(
    @InjectConnection()
    private readonly connection: Connection,

    @InjectModel('Airline')
    private readonly airlineModel: Model<AirlineMediaRecord>,
  ) {}

  async assertCanAttach(actor: Actor, target: MediaTarget): Promise<void> {
    const airline = await this.findAirline(target);
    assertAirlineScope(actor, airline._id.toString());
  }

  async assertCanRemove(actor: Actor, target: MediaTarget): Promise<void> {
    const airline = await this.findAirline(target);
    assertAirlineScope(actor, airline._id.toString());
  }

  async assertCanRead(
    _actor: Actor | null,
    target: MediaTarget,
  ): Promise<void> {
    const airline = await this.findAirline(target);

    if (airline.status !== 'Active') {
      throw new ApiException(404, 'MEDIA_NOT_FOUND', 'Media was not found');
    }
  }

  async attachAsset(
    target: MediaTarget,
    assetId: string,
    scope: TransactionScope,
  ): Promise<void> {
    const session = transactionSession(this.connection, scope);
    const airline = await this.findAirline(target);

    if (airline.logoAssetId?.toString() === assetId) return;

    const result = await this.airlineModel.updateOne(
      {
        _id: airline._id,
        logoAssetId: { $exists: false },
      },
      {
        $set: { logoAssetId: assetId },
        $inc: { revision: 1 },
      },
      { session, runValidators: true },
    );

    if (result.modifiedCount !== 1) {
      throw new ApiException(409, 'IMAGE_LIMIT_REACHED', 'An airline can have only one logo');
    }
  }

  async detachAsset(
    target: MediaTarget,
    assetId: string,
    scope: TransactionScope,
  ): Promise<void> {
    const session = transactionSession(this.connection, scope);
    const airline = await this.findAirline(target);

    const result = await this.airlineModel.updateOne(
      {
        _id: airline._id,
        logoAssetId: assetId,
      },
      {
        $unset: { logoAssetId: 1 },
        $inc: { revision: 1 },
      },
      { session, runValidators: true },
    );

    if (result.matchedCount === 0) {
      throw new ApiException(404, 'MEDIA_NOT_FOUND', 'Media was not found');
    }
  }

  private async findAirline(target: MediaTarget): Promise<AirlineMediaRecord> {
    if (target.kind !== 'Airline') {
      throw new Error('Airline media provider received an invalid target');
    }

    if (!/^[a-fA-F0-9]{24}$/.test(target.id)) {
      throw new ApiException(400, 'INVALID_ID', 'Invalid identifier');
    }

    const airline = await this.airlineModel.findById(new Types.ObjectId(target.id)).lean();

    if (!airline) {
      throw new ApiException(404, 'AIRLINE_NOT_FOUND', 'Airline was not found');
    }

    return airline as AirlineMediaRecord;
  }
}