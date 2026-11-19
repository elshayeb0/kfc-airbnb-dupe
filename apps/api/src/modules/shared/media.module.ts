import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CommunityModule } from '../community/community.module';
import { FlightsModule } from '../flights/flights.module';
import { HotelsModule } from '../hotels/hotels.module';

import { sharedDefinitions } from './persistence/shared.schemas';
import { MEDIA_AUTHORIZATION } from './media.authorization';
import { MediaAuthorizationRouter } from './media-authorization.router';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';

@Module({})
export class MediaModule {
  static register(itineraries: DynamicModule): DynamicModule {
    return {
      module: MediaModule,
      imports: [
        MongooseModule.forFeature(sharedDefinitions),
        CommunityModule,
        itineraries,
        HotelsModule,
        FlightsModule,
      ],
      controllers: [MediaController],
      providers: [
        MediaService,
        MediaAuthorizationRouter,
        {
          provide: MEDIA_AUTHORIZATION,
          useExisting: MediaAuthorizationRouter,
        },
      ],
      exports: [MediaService],
    };
  }
}