import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { itineraryDefinitions } from './persistence/itineraries.schemas';

@Module({ imports: [MongooseModule.forFeature(itineraryDefinitions)], exports: [] })
export class ItinerariesModule {}
