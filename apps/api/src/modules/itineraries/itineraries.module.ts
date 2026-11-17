import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ReferenceModule } from '../reference/reference.module';
import { ActivitiesController } from './activities.controller';
import { ActivitiesService } from './activities.service';
import { BudgetSummaryService } from './budget-summary.service';
import { BudgetsController, TransportCostsController } from './expenses.controller';
import { BudgetsService, TransportCostsService } from './expenses.service';
import { ItinerariesController } from './itineraries.controller';
import { ItinerariesService } from './itineraries.service';
import { itineraryDefinitions } from './persistence/itineraries.schemas';

@Module({})
export class ItinerariesModule {
  /** ITN-01: reuses the application's single configured Accounts registration, so authentication stays owned by Accounts. */
  static register(accounts: DynamicModule): DynamicModule {
    return {
      module: ItinerariesModule,
      imports: [MongooseModule.forFeature(itineraryDefinitions), accounts, ReferenceModule],
      controllers: [ItinerariesController, ActivitiesController, BudgetsController, TransportCostsController],
      providers: [ItinerariesService, ActivitiesService, BudgetsService, TransportCostsService, BudgetSummaryService],
      exports: [],
    };
  }
}