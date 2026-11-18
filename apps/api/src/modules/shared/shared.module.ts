
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { sharedDefinitions } from './persistence/shared.schemas';
import { MEDIA_AUTHORIZATION } from './media.authorization';
import { MediaAuthorizationRouter } from './media-authorization.router';
import { MediaService } from './media.service';

import { CommunityModule } from '../community/community.module';
import { ItinerariesModule } from '../itineraries/itineraries.module';
import { HotelsModule } from '../hotels/hotels.module';
import { FlightsModule } from '../flights/flights.module';
import { MediaController } from './media.controller';
import { NotificationService } from './notification.service';
import { NotificationController } from './notification.controller';
import { AuditService } from './audit.service';
import { AuditController } from './audit.controller';

@Module({
  imports: [
    MongooseModule.forFeature(sharedDefinitions),
    CommunityModule,
    ItinerariesModule,
    HotelsModule,
    FlightsModule,
  ],
 controllers: [MediaController, NotificationController, AuditController],
  providers: [
    MediaService,
    NotificationService,
        AuditService,

    MediaAuthorizationRouter,
    {
      provide: MEDIA_AUTHORIZATION,
      useExisting: MediaAuthorizationRouter,
    },
  ],
exports: [MediaService, NotificationService, AuditService],})
export class SharedModule {}
