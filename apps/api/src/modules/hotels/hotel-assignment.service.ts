import { Injectable, Module } from '@nestjs/common';
import { InjectConnection, InjectModel, MongooseModule } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { hotelDefinitions } from './persistence/hotels.schemas';

interface HotelAssignmentRecord { _id: Types.ObjectId; revision: number }
@Injectable()
export class HotelAssignmentService {
  constructor(@InjectModel('Hotel') private readonly hotels: Model<HotelAssignmentRecord>, @InjectConnection() private readonly connection: Connection) {}
  /** ACC-13: serialize assignment against changes to the owning hotel. */
  async guardAssignment(providerId: string, scope: TransactionScope): Promise<void> {
    if (!Types.ObjectId.isValid(providerId)) throw new ApiException(400, 'HTTP_400', 'Invalid hotel identity');
    const result = await this.hotels.updateOne({ _id: providerId }, { $inc: { revision: 1 } }, { session: transactionSession(this.connection, scope), timestamps: false }).exec();
    if (result.matchedCount !== 1) throw new ApiException(404, 'PROVIDER_NOT_FOUND', 'Hotel does not exist');
  }
}
@Module({ imports: [MongooseModule.forFeature(hotelDefinitions)], providers: [HotelAssignmentService], exports: [HotelAssignmentService] })
export class HotelAssignmentModule {}
