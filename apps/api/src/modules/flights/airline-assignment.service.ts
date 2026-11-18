import { Injectable, Module } from '@nestjs/common';
import { InjectConnection, InjectModel, MongooseModule } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { flightDefinitions } from './persistence/flights.schemas';

interface AirlineAssignmentRecord { _id: Types.ObjectId; revision: number }
@Injectable()
export class AirlineAssignmentService {
  constructor(@InjectModel('Airline') private readonly airlines: Model<AirlineAssignmentRecord>, @InjectConnection() private readonly connection: Connection) {}
  /** ACC-13: serialize assignment against changes to the owning airline. */
  async guardAssignment(providerId: string, scope: TransactionScope): Promise<void> {
    if (!Types.ObjectId.isValid(providerId)) throw new ApiException(400, 'HTTP_400', 'Invalid airline identity');
    const result = await this.airlines.updateOne({ _id: providerId }, { $inc: { revision: 1 } }, { session: transactionSession(this.connection, scope), timestamps: false }).exec();
    if (result.matchedCount !== 1) throw new ApiException(404, 'PROVIDER_NOT_FOUND', 'Airline does not exist');
  }
}
@Module({ imports: [MongooseModule.forFeature(flightDefinitions)], providers: [AirlineAssignmentService], exports: [AirlineAssignmentService] })
export class AirlineAssignmentModule {}
