import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AirlinesService } from './airlines.service';
import { flightDefinitions } from './persistence/flights.schemas';

@Module({ imports: [MongooseModule.forFeature(flightDefinitions)], providers: [AirlinesService], exports: [] })
export class FlightsModule {}