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
import { ExternalIdentitySchema } from './persistence/external-identity.schema';
import { OAuthTransactionSchema } from './persistence/oauth-transaction.schema';
import { OAuthCompletionSchema } from './persistence/oauth-completion.schema';
import { OAuthCompletionService } from './external-auth/oauth-completion.service';
import { GoogleAuthProvider } from './external-auth/google-auth.provider';
import { AuthCapabilitiesController } from './external-auth/auth-capabilities.controller';
import { GoogleAuthController, GOOGLE_AUTH_WEB_ORIGIN } from './external-auth/google-auth.controller';
import { GoogleAuthRateLimiter } from './external-auth/google-auth-rate-limiter';
import { GOOGLE_AUTH_PROVIDER, OAuthTransactionService } from './external-auth/oauth-transaction.service';
import { IDENTITY_SETTINGS, IdentityService, type IdentitySettings } from './identity.service';
import { SharedModule } from '../shared/shared.module';
import { AirlineAssignmentModule } from '../flights/airline-assignment.service';
import { HotelAssignmentModule } from '../hotels/hotel-assignment.service';

export const accountDefinitions: ModelDefinition[] = [
  { name: 'User', schema: UserSchema, collection: 'users' },
  { name: 'AuthSession', schema: SessionSchema, collection: 'authSessions' },
  { name: 'AccountRequestKey', schema: AccountRequestSchema, collection: 'accountRequestKeys' },
  { name: 'IdentityToken', schema: IdentityTokenSchema, collection: 'identityTokens' },
  { name: 'ExternalIdentity', schema: ExternalIdentitySchema, collection: 'externalIdentities' },
  { name: 'OAuthTransaction', schema: OAuthTransactionSchema, collection: 'oauthTransactions' },
  { name: 'OAuthCompletion', schema: OAuthCompletionSchema, collection: 'oauthCompletions' },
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
      providers: [
        AccountsService,
        IdentityService,
        AuthGuard,
        OptionalAuthGuard,
        RolesGuard,
        OAuthTransactionService,
        OAuthCompletionService,
        GoogleAuthRateLimiter,
        {
          provide: GOOGLE_AUTH_WEB_ORIGIN,
          useValue: config.webOrigin,
        },
        {
          provide: GOOGLE_AUTH_PROVIDER,
          useValue: config.googleAuth.enabled
            ? new GoogleAuthProvider(config.googleAuth)
            : null,
        }, { provide: IDENTITY_SETTINGS, useValue: identity }],
      controllers: [
        AccountsController,
        ProfileController,
        FoundationAdminController,
        AuthCapabilitiesController,
        ...(config.googleAuth.enabled ? [GoogleAuthController] : []),
      ],
      exports: [AccountsService, AuthGuard, OptionalAuthGuard, RolesGuard],
    };
  }
}
