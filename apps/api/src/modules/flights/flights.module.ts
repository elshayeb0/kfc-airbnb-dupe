import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { flightDefinitions } from './persistence/flights.schemas';
import { AirlineAssignmentService } from './airline-assignment.service';

@Module({ imports: [MongooseModule.forFeature(flightDefinitions)], providers: [AirlineAssignmentService], exports: [AirlineAssignmentService] })
export class FlightsModule {}
