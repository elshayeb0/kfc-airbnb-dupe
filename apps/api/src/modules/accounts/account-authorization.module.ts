import { Injectable, Module } from '@nestjs/common';
import { InjectModel, MongooseModule } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { UserRecord, UserSchema } from './persistence/user.schema';

@Injectable()
export class AccountAuthorizationService {
  constructor(@InjectModel('User') private readonly users: Model<UserRecord>) {}
  /** GEN-07: recheck a live administrator without exposing account persistence. */
  async requireAdministrator(actorId: string): Promise<void> {
    if (!Types.ObjectId.isValid(actorId)) throw new ApiException(403, 'ROLE_FORBIDDEN', 'An active administrator is required');
    const user = await this.users.findOne({ _id: actorId, role: 'Administrator', status: 'Active', mustChangePassword: false }).select('_id').exec();
    if (!user) throw new ApiException(403, 'ROLE_FORBIDDEN', 'An active administrator is required');
  }
}
@Module({ imports: [MongooseModule.forFeature([{ name: 'User', schema: UserSchema, collection: 'users' }])], providers: [AccountAuthorizationService], exports: [AccountAuthorizationService] })
export class AccountAuthorizationModule {}
