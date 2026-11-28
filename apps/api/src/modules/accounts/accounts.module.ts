import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule, ModelDefinition } from '@nestjs/mongoose';
import { JwtModule } from '@nestjs/jwt';
import { AppConfig } from '../../platform/config';
import { AccountsController, FoundationAdminController, ProfileController } from './accounts.controller';
import { ReferenceModule } from '../reference/reference.module';
import { AccountsService } from './accounts.service';
import { AuthGuard, OptionalAuthGuard } from './auth.guard';
import { RolesGuard } from './roles.guard';
import { UserSchema } from './persistence/user.schema';
import { SessionSchema } from './persistence/session.schema';
import { AccountRequestSchema } from './persistence/account-request.schema';
import { IdentityTokenSchema } from './persistence/identity-token.schema';
import { IDENTITY_SETTINGS, IdentityService, type IdentitySettings } from './identity.service';
import { SharedModule } from '../shared/shared.module';
import { AirlineAssignmentModule } from '../flights/airline-assignment.service';
import { HotelAssignmentModule } from '../hotels/hotel-assignment.service';

export const accountDefinitions: ModelDefinition[] = [
  { name: 'User', schema: UserSchema, collection: 'users' },
  { name: 'AuthSession', schema: SessionSchema, collection: 'authSessions' },
  { name: 'AccountRequestKey', schema: AccountRequestSchema, collection: 'accountRequestKeys' },
  { name: 'IdentityToken', schema: IdentityTokenSchema, collection: 'identityTokens' },
];

@Module({})
export class AccountsModule {
  static register(config: AppConfig): DynamicModule {
    if (!config.authSecret) {
      throw new Error('Accounts require configured AUTH_SECRET and database');
    }

    // ACC-02/ACC-07: the identity bonus settings; links point at the web origin's verify/reset pages.
    const identity: IdentitySettings = { enabled: config.identity.enabled, payloadKey: config.identity.payloadKey, webOrigin: config.webOrigin };
    return {
      module: AccountsModule,
      imports: [
        ReferenceModule,
        SharedModule,
        AirlineAssignmentModule,
        HotelAssignmentModule,
        MongooseModule.forFeature(accountDefinitions),
        JwtModule.register({
          secret: config.authSecret,
          signOptions: {
            expiresIn: 300,
            algorithm: 'HS256',
            issuer: 'giu-airbnb',
            audience: 'giu-airbnb-web',
          },
          verifyOptions: {
            algorithms: ['HS256'],
            issuer: 'giu-airbnb',
            audience: 'giu-airbnb-web',
          },
        }),
      ],
      providers: [AccountsService, IdentityService, AuthGuard, OptionalAuthGuard, RolesGuard, { provide: IDENTITY_SETTINGS, useValue: identity }],
      controllers: [AccountsController, ProfileController, FoundationAdminController],
      exports: [AccountsService, AuthGuard, OptionalAuthGuard, RolesGuard],
    };
  }
}
