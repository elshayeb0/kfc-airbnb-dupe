
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { itineraryDefinitions } from './persistence/itineraries.schemas';
import { ItineraryMediaProvider } from './itinerary-media.provider';

@Module({
  imports: [MongooseModule.forFeature(itineraryDefinitions)],
  providers: [ItineraryMediaProvider],
  exports: [ItineraryMediaProvider],
})
export class ItinerariesModule {}
