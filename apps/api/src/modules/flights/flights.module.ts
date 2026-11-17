import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AppConfig } from '../../platform/config';
import { AccountsModule } from '../accounts/accounts.module';
import { ReferenceModule } from '../reference/reference.module';
import { AirlinesController } from './airlines.controller';
import { AirlinesService } from './airlines.service';
import { FlightsController } from './flights.controller';
import { FlightsService } from './flights.service';
import { flightDefinitions } from './persistence/flights.schemas';

/** Flights need the accounts guards and the reference airports, so the module is registered with the application configuration. */
@Module({})
export class FlightsModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: FlightsModule,
      imports: [MongooseModule.forFeature(flightDefinitions), AccountsModule.register(config), ReferenceModule],
      controllers: [AirlinesController, FlightsController],
      providers: [AirlinesService, FlightsService],
      exports: [],
    };
  }
}