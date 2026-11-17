import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, type Model } from 'mongoose';
import { TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { AirportFacts, AttractionFacts, CityFacts, CountryFacts, SupportedCurrencyFacts, HotelCityFacts, ReferenceReadOperations } from './contracts';
import { referenceKinds, type ReferenceItem, type ReferenceKind, type ReferencePage } from './reference.dto';

import type { AirportRecord, AttractionRecord, CityRecord, CountryRecord, ReferenceRecord, SupportedCurrencyRecord } from './reference.schemas';

export type { ReferenceKind, ReferencePage } from './reference.dto';

function toReferenceItem(record: ReferenceRecord): ReferenceItem {
  return {
    id: record._id, name: record.name,
    ...(record.countryCode === undefined ? {} : { countryCode: record.countryCode }),
    ...(record.cityId === undefined ? {} : { cityId: record.cityId }),
    ...(record.timeZone === undefined ? {} : { timeZone: record.timeZone }),
    ...(record.currencyCode === undefined ? {} : { currencyCode: record.currencyCode }),
  };
}

async function readPage<T extends ReferenceRecord>(model: Model<T>, page: number): Promise<ReferencePage> {
  const [records, total] = await Promise.all([
    model.find().sort({ _id: 1 }).skip((page - 1) * 10).limit(10).lean<ReferenceRecord[]>().exec(),
    model.countDocuments().exec(),
  ]);
  return { items: records.map(toReferenceItem), page, pageSize: 10, total };
}

@Injectable()
export class ReferenceService implements ReferenceReadOperations {
  constructor(
    @InjectModel('Country') private readonly countries: Model<CountryRecord>,
    @InjectModel('City') private readonly cities: Model<CityRecord>,
    @InjectModel('Airport') private readonly airports: Model<AirportRecord>,
    @InjectModel('Attraction') private readonly attractions: Model<AttractionRecord>,
    @InjectModel('SupportedCurrency') private readonly currencies: Model<SupportedCurrencyRecord>,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /** GEN-05/12: Public reference reads preserve source IDs and use pages of ten. */
  async list(kind: ReferenceKind, page: number): Promise<ReferencePage> {
    if (!referenceKinds.includes(kind)) throw new BadRequestException('Reference kind must be countries, cities, airports, attractions or currencies.');
    if (!Number.isInteger(page) || page < 1 || page > 214748364) throw new BadRequestException('Reference page must be an integer between 1 and 214748364.');
    switch (kind) {
      case 'countries': return readPage(this.countries, page);
      case 'cities': return readPage(this.cities, page);
      case 'airports': return readPage(this.airports, page);
      case 'attractions': return readPage(this.attractions, page);
      case 'currencies': return readPage(this.currencies, page);
    }
  }

  /** GEN-12, FLT-03: exact source airport identity and its supplied time zone, without foreign model exposure. */
  async airportFacts(airportCode: string, scope: TransactionScope | null): Promise<AirportFacts> {
    const record: AirportRecord | null = await this.airports.findById(airportCode).session(scope === null ? null : transactionSession(this.connection, scope)).lean<AirportRecord>().exec();
    if (!record) throw new ApiException(404, 'AIRPORT_NOT_FOUND', `Unknown reference airport: ${airportCode}`);
    return { airportCode: record._id, name: record.name, cityId: record.cityId, countryCode: record.countryCode, timeZone: record.timeZone };
  }

  /** GEN-12, ITN-01/05: day and country consistency uses exact supplied city IDs. */
  async cityFacts(cityId: string, scope: TransactionScope | null): Promise<CityFacts> {
    const record: CityRecord | null = await this.cities.findById(cityId).session(scope === null ? null : transactionSession(this.connection, scope)).lean<CityRecord>().exec();
    if (!record) throw new ApiException(404, 'CITY_NOT_FOUND', `Unknown reference city: ${cityId}`);
    return { cityId: record._id, name: record.name, countryCode: record.countryCode };
  }

  /** GEN-12, ITN-01: expose only the selected source country facts. */
  async countryFacts(countryCode: string, scope: TransactionScope | null): Promise<CountryFacts> {
    const record: CountryRecord | null = await this.countries.findById(countryCode).session(scope === null ? null : transactionSession(this.connection, scope)).lean<CountryRecord>().exec();
    if (!record) throw new ApiException(404, 'COUNTRY_NOT_FOUND', `Unknown reference country: ${countryCode}`);
    return { countryCode: record._id, name: record.name, currencyCode: record.currencyCode };
  }

  /** GEN-12, ITN-10: an activity's optional attraction must exist and agree with its day's city. */
  async attractionFacts(attractionId: string, scope: TransactionScope | null): Promise<AttractionFacts> {
    const record: AttractionRecord | null = await this.attractions.findById(attractionId).session(scope === null ? null : transactionSession(this.connection, scope)).lean<AttractionRecord>().exec();
    if (!record) throw new ApiException(404, 'ATTRACTION_NOT_FOUND', `Unknown reference attraction: ${attractionId}`);
    return { attractionId: record._id, name: record.name, cityId: record.cityId };
  }

  /** GEN-12, ITN-14: return the seeded currency precision used for half-up budget conversion. */
  async supportedCurrencyFacts(currencyCode: string, scope: TransactionScope | null): Promise<SupportedCurrencyFacts> {
    const record: SupportedCurrencyRecord | null = await this.currencies.findById(currencyCode).session(scope === null ? null : transactionSession(this.connection, scope)).lean<SupportedCurrencyRecord>().exec();
    if (!record) throw new ApiException(404, 'CURRENCY_NOT_SUPPORTED', `Unknown supported currency: ${currencyCode}`);
    return { currencyCode: record._id, name: record.name, fractionDigits: record.fractionDigits };
  }

  /** HTL-01, GEN-12: hotels derive one authoritative city zone from seeded airports; missing/ambiguous data is actionable. */
  async hotelCityFacts(cityId: string, scope: TransactionScope | null): Promise<HotelCityFacts> {
    const city: CityFacts = await this.cityFacts(cityId, scope);
    const airports: AirportRecord[] = await this.airports.find({ cityId }).select('timeZone').session(scope === null ? null : transactionSession(this.connection, scope)).lean<AirportRecord[]>().exec();
    const zones: readonly string[] = [...new Set(airports.map((airport: AirportRecord): string => airport.timeZone))];
    if (zones.length === 0) throw new ApiException(422, 'HOTEL_CITY_TIME_ZONE_UNAVAILABLE', `Reference city ${cityId} has no airport time zone; supply an authoritative mapping before configuring a hotel`);
    if (zones.length !== 1) throw new ApiException(409, 'HOTEL_CITY_TIME_ZONE_AMBIGUOUS', `Reference city ${cityId} has conflicting airport time zones; repair the reference mapping before configuring a hotel`);
    const timeZone: string | undefined = zones[0];
    if (!timeZone) throw new ApiException(422, 'HOTEL_CITY_TIME_ZONE_UNAVAILABLE', `Reference city ${cityId} has an empty airport time zone`);
    try { new Intl.DateTimeFormat('en', { timeZone }); }
    catch (error: unknown) {
      if (error instanceof RangeError) throw new ApiException(422, 'HOTEL_CITY_TIME_ZONE_INVALID', `Reference city ${cityId} has invalid airport time zone ${timeZone}`);
      throw error;
    }
    return { ...city, timeZone };
  }
}
