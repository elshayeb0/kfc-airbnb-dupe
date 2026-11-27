import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { FavouritesController } from './favourites.controller';
import { FavouritesService } from './favourites.service';
import { favouriteDefinitions } from './persistence/favourites.schemas';

/**
 * BON-02: the favourites slice. It depends on the application's single Accounts (guards), Hotels
 * (PUBLIC_HOTEL_SUMMARIES) and Itineraries (PUBLIC_ITINERARY_TITLES) registrations; no domain depends on it, so the
 * module graph stays acyclic. It exports nothing.
 */
@Module({})
export class FavouritesModule {
  static register(accounts: DynamicModule, hotels: DynamicModule, itineraries: DynamicModule): DynamicModule {
    return {
      module: FavouritesModule,
      imports: [MongooseModule.forFeature(favouriteDefinitions), accounts, hotels, itineraries],
      controllers: [FavouritesController],
      providers: [FavouritesService],
      exports: [],
    };
  }
}
