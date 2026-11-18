import type { TransactionScope } from '../../database/transaction';

export interface AirportFacts {
  readonly airportCode: string;
  readonly name: string;
  readonly cityId: string;
  readonly countryCode: string;
  readonly timeZone: string;
}
export interface CityFacts {
  readonly cityId: string;
  readonly name: string;
  readonly countryCode: string;
}
export interface CountryFacts {
  readonly countryCode: string;
  readonly name: string;
  readonly currencyCode: string;
}
export interface SupportedCurrencyFacts {
  readonly currencyCode: string;
  readonly name: string;
  readonly fractionDigits: number;
}
export interface AttractionFacts {
  readonly attractionId: string;
  readonly name: string;
  readonly cityId: string;
}
export interface HotelCityFacts extends CityFacts {
  readonly timeZone: string;
}
export interface ReferenceReadOperations {
  airportFacts(airportCode: string, scope: TransactionScope | null): Promise<AirportFacts>;
  cityFacts(cityId: string, scope: TransactionScope | null): Promise<CityFacts>;
  countryFacts(countryCode: string, scope: TransactionScope | null): Promise<CountryFacts>;
  attractionFacts(attractionId: string, scope: TransactionScope | null): Promise<AttractionFacts>;
  supportedCurrencyFacts(currencyCode: string, scope: TransactionScope | null): Promise<SupportedCurrencyFacts>;
  hotelCityFacts(cityId: string, scope: TransactionScope | null): Promise<HotelCityFacts>;
}
