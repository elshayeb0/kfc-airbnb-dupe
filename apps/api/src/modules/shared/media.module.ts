import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { sharedDefinitions } from './persistence/shared.schemas';
import { MEDIA_AUTHORIZATION } from './media.authorization';
import { MediaAuthorizationRouter } from './media-authorization.router';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';

/**
 * GEN-13: media routes and storage. `accounts` (the application's single AccountsModule registration) supplies
 * the route guards; each target domain module exports its own media provider for the authorization router.
 */
@Module({})
export class MediaModule {
  static register(
    accounts: DynamicModule,
    itineraries: DynamicModule,
    hotels: DynamicModule,
    community: DynamicModule,
    flights: DynamicModule,
  ): DynamicModule {
    return {
      module: MediaModule,
      imports: [MongooseModule.forFeature(sharedDefinitions), accounts, community, itineraries, hotels, flights],
      controllers: [MediaController],
      providers: [MediaService, MediaAuthorizationRouter, { provide: MEDIA_AUTHORIZATION, useExisting: MediaAuthorizationRouter }],
      exports: [MediaService],
    };
  }
}
