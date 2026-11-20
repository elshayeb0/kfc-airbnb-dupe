
import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { FlightsModule } from '../flights/flights.module';

import { sharedDefinitions } from './persistence/shared.schemas';
import { MEDIA_AUTHORIZATION } from './media.authorization';
import { MediaAuthorizationRouter } from './media-authorization.router';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';

@Module({})
export class MediaModule {
  static register(
    itineraries: DynamicModule,
    hotels: DynamicModule,
    community: DynamicModule,
  ): DynamicModule {
    return {
      module: MediaModule,
      imports: [
        MongooseModule.forFeature(sharedDefinitions),
        community,
        itineraries,
        hotels,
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
