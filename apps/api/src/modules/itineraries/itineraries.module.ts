import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import type { AppConfig } from '../../platform/config';
import type { RetryPolicy } from '../../platform/provider-retry';
import { ReferenceModule } from '../reference/reference.module';
import { ActivitiesController } from './activities.controller';
import { ActivitiesService } from './activities.service';
import { BudgetSummaryService } from './budget-summary.service';
import { BudgetsController, TransportCostsController } from './expenses.controller';
import { BudgetsService, TransportCostsService } from './expenses.service';
import { FX_RATES_API_BASE_URL, FX_RATES_PROVIDER, FxRatesApiProvider, UnconfiguredFxRatesProvider, type FxRatesProvider } from './fx-rates.provider';
import { FX_CLOCK, FX_PROVIDER_RETRY_POLICY, FxRatesService, type FxClock } from './fx-rates.service';
import { FxController } from './fx.controller';
import { ItinerariesController } from './itineraries.controller';
import { ItinerariesService } from './itineraries.service';
import { itineraryDefinitions } from './persistence/itineraries.schemas';
import { PUBLIC_AUTHOR_ITINERARIES } from './public-author-itineraries';
import { PublicItinerariesController } from './public-itineraries.controller';
import { PublicItinerariesService } from './public-itineraries.service';
import { ownerTravelSearch, type TravelSearchWiring } from './travel-search.ports';
import { TravelSearchService } from './travel-search.service';

/** ITN-18: the exchange-rate provider, clock and retry policy the FX refresh depends on. */
export interface FxDependencies {
  readonly provider: FxRatesProvider;
  readonly clock: FxClock;
  readonly retryPolicy: RetryPolicy;
}

/** ITN-18: FX-specific bounded retry inside one refresh claim (Payments keeps its own Stripe policy). */
export const fxProviderRetryPolicy: RetryPolicy = { maxAttempts: 3, delayMilliseconds: 500, maxDelayMilliseconds: 5_000 };

const systemClock: FxClock = { now: (): Date => new Date() };

/** ITN-18: the real FXRatesAPI client when FX_RATES_API_KEY is configured; otherwise refreshes fail visibly and cache is served. */
function fxDependencies(config: AppConfig): FxDependencies {
  const provider: FxRatesProvider = config.fxRatesApiKey === null
    ? new UnconfiguredFxRatesProvider()
    : new FxRatesApiProvider({ apiKey: config.fxRatesApiKey, baseUrl: FX_RATES_API_BASE_URL, timeoutMilliseconds: 10_000 });
  return { provider, clock: systemClock, retryPolicy: fxProviderRetryPolicy };
}

@Module({})
export class ItinerariesModule {
  /**
   * ITN-01/18/25/26: reuses the application's single Accounts, Hotels and Flights registrations (Nest identifies
   * dynamic modules by reference) and builds the FX provider from configuration.
   */
  static register(config: AppConfig, accounts: DynamicModule, hotels: DynamicModule, flights: DynamicModule): DynamicModule {
    return ItinerariesModule.compose(accounts, fxDependencies(config), ownerTravelSearch(hotels, flights, systemClock));
  }

  /** The module with explicit FX and travel-search dependencies; the application uses register, tests may supply stand-ins. */
  static compose(accounts: DynamicModule, fx: FxDependencies, travel: TravelSearchWiring): DynamicModule {
    return {
      module: ItinerariesModule,
      imports: [MongooseModule.forFeature(itineraryDefinitions), accounts, ReferenceModule, ...travel.imports],
      controllers: [PublicItinerariesController, ItinerariesController, ActivitiesController, BudgetsController, TransportCostsController, FxController],
      providers: [
        ItinerariesService, ActivitiesService, BudgetsService, TransportCostsService, BudgetSummaryService, FxRatesService, PublicItinerariesService, TravelSearchService,
        ...travel.providers,
        { provide: FX_RATES_PROVIDER, useValue: fx.provider },
        { provide: FX_CLOCK, useValue: fx.clock },
        { provide: FX_PROVIDER_RETRY_POLICY, useValue: fx.retryPolicy },
        { provide: PUBLIC_AUTHOR_ITINERARIES, useExisting: PublicItinerariesService },
      ],
      // BLG-12: other domains read public author itineraries only through this narrow operation.
      exports: [PUBLIC_AUTHOR_ITINERARIES],
    };
  }
}
