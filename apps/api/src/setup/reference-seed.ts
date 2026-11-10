import { readFile } from 'node:fs/promises';
import type { Connection, Model } from 'mongoose';
import type { AirportRecord, AttractionRecord, CityRecord, CountryRecord, ReferenceRecord, SupportedCurrencyRecord } from '../modules/reference/reference.schemas';
import { referenceDefinitions } from '../modules/reference/reference.schemas';

interface ReferenceSnapshot {
  countries: CountryRecord[];
  cities: CityRecord[];
  airports: AirportRecord[];
  attractions: AttractionRecord[];
  currencies: SupportedCurrencyRecord[];
}

type JsonRecord = Record<string, unknown>;

function fields(value: unknown, keys: readonly string[], context: string): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(`${context} must be an object.`);
  const record = value as JsonRecord;
  const actualKeys = Object.keys(record);
  if (actualKeys.length !== keys.length || actualKeys.some((key: string): boolean => !keys.includes(key))) {
    throw new TypeError(`${context} must contain exactly: ${keys.join(', ')}.`);
  }
  return record;
}

function text(value: unknown, context: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) throw new TypeError(`${context} must be a nonempty string without surrounding whitespace.`);
  return value;
}

function code(value: unknown, pattern: RegExp, context: string): string {
  const result: string = text(value, context);
  if (!pattern.test(result)) throw new TypeError(`${context} has an invalid identifier format.`);
  return result;
}

function rows(value: unknown, context: string): unknown[] {
  if (!Array.isArray(value) || value.length === 0) throw new TypeError(`${context} must be a nonempty array.`);
  return value as unknown[];
}

function country(value: unknown): CountryRecord {
  const row: JsonRecord = fields(value, ['code', 'name', 'currency'], 'Country');
  return { _id: code(row['code'], /^[A-Z]{2}$/, 'Country code'), name: text(row['name'], 'Country name'), currencyCode: code(row['currency'], /^[A-Z]{3}$/, 'Country currency') };
}

function city(value: unknown): CityRecord {
  const row: JsonRecord = fields(value, ['city_id', 'name', 'country_code'], 'City');
  return { _id: text(row['city_id'], 'City ID'), name: text(row['name'], 'City name'), countryCode: code(row['country_code'], /^[A-Z]{2}$/, 'City country') };
}

function airport(value: unknown): AirportRecord {
  const row: JsonRecord = fields(value, ['iata_code', 'name', 'city_id', 'country_code', 'time_zone'], 'Airport');
  const timeZone: string = code(row['time_zone'], /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/, 'Airport IANA time zone');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch (error: unknown) {
    if (error instanceof RangeError) throw new TypeError(`Airport ${String(row['iata_code'])} has invalid IANA time zone: ${timeZone}.`, { cause: error });
    throw error;
  }
  return {
    _id: code(row['iata_code'], /^[A-Z]{3}$/, 'Airport IATA code'), name: text(row['name'], 'Airport name'),
    cityId: text(row['city_id'], 'Airport city'), countryCode: code(row['country_code'], /^[A-Z]{2}$/, 'Airport country'), timeZone,
  };
}

function attraction(value: unknown): AttractionRecord {
  const row: JsonRecord = fields(value, ['attraction_id', 'name', 'city_id'], 'Attraction');
  return { _id: text(row['attraction_id'], 'Attraction ID'), name: text(row['name'], 'Attraction name'), cityId: text(row['city_id'], 'Attraction city') };
}

function ensureUniqueIds(records: readonly ReferenceRecord[], context: string): void {
  if (new Set(records.map((record: ReferenceRecord): string => record._id)).size !== records.length) throw new TypeError(`${context} contains duplicate source identifiers.`);
}

function currency(currencyCode: string): SupportedCurrencyRecord {
  const name: string | undefined = new Intl.DisplayNames('en', { type: 'currency', fallback: 'none' }).of(currencyCode);
  if (name === undefined) throw new TypeError(`Unsupported currency metadata: ${currencyCode}.`);
  const fractionDigits: number | undefined = new Intl.NumberFormat('en', { style: 'currency', currency: currencyCode }).resolvedOptions().maximumFractionDigits;
  if (fractionDigits === undefined) throw new TypeError(`Missing currency precision: ${currencyCode}.`);
  return { _id: currencyCode, name, fractionDigits };
}

function parseSnapshot(value: unknown): ReferenceSnapshot {
  const root: JsonRecord = fields(value, ['schemaVersion', 'sourceFile', 'sourceSha256', 'countries', 'cities', 'airports', 'attractions'], 'Reference snapshot');
  if (root['schemaVersion'] !== 1) throw new TypeError('Reference snapshot schemaVersion must be 1.');
  text(root['sourceFile'], 'Reference snapshot sourceFile');
  code(root['sourceSha256'], /^[a-f0-9]{64}$/, 'Reference snapshot sourceSha256');
  const countries: CountryRecord[] = rows(root['countries'], 'Countries').map(country);
  const cities: CityRecord[] = rows(root['cities'], 'Cities').map(city);
  const airports: AirportRecord[] = rows(root['airports'], 'Airports').map(airport);
  const attractions: AttractionRecord[] = rows(root['attractions'], 'Attractions').map(attraction);
  ensureUniqueIds(countries, 'Countries');
  ensureUniqueIds(cities, 'Cities');
  ensureUniqueIds(airports, 'Airports');
  ensureUniqueIds(attractions, 'Attractions');
  const countryIds: Set<string> = new Set(countries.map((record: CountryRecord): string => record._id));
  const cityCountries: Map<string, string> = new Map(cities.map((record: CityRecord): [string, string] => [record._id, record.countryCode]));
  for (const record of cities) {
    if (!countryIds.has(record.countryCode)) throw new TypeError(`City ${record._id} refers to missing country ${record.countryCode}.`);
  }
  for (const record of airports) {
    if (cityCountries.get(record.cityId) !== record.countryCode) throw new TypeError(`Airport ${record._id} has a missing city or mismatched country: ${record.cityId}/${record.countryCode}.`);
  }
  for (const record of attractions) {
    if (!cityCountries.has(record.cityId)) throw new TypeError(`Attraction ${record._id} refers to missing city ${record.cityId}.`);
  }
  const currencies: SupportedCurrencyRecord[] = [...new Set(countries.map((record: CountryRecord): string => record.currencyCode))].sort().map(currency);
  return { countries, cities, airports, attractions, currencies };
}

async function upsertRecords<T extends ReferenceRecord>(model: Model<T>, records: readonly T[]): Promise<void> {
  for (const record of records) {
    await model.updateOne({ _id: record._id }, { $set: record }, { upsert: true, runValidators: true, setDefaultsOnInsert: false }).exec();
  }
}

/** GEN-12: Validate the entire source before idempotent upserts; never delete existing records. */
export async function seedReferenceData(connection: Connection, snapshotPath: string): Promise<void> {
  const sourceText: string = await readFile(snapshotPath, 'utf8');
  const source: unknown = JSON.parse(sourceText) as unknown;
  const snapshot: ReferenceSnapshot = parseSnapshot(source);
  for (const definition of referenceDefinitions) {
    if (!connection.modelNames().includes(definition.name)) connection.model(definition.name, definition.schema, definition.collection);
  }
  await upsertRecords(connection.model<CountryRecord>('Country'), snapshot.countries);
  await upsertRecords(connection.model<CityRecord>('City'), snapshot.cities);
  await upsertRecords(connection.model<AirportRecord>('Airport'), snapshot.airports);
  await upsertRecords(connection.model<AttractionRecord>('Attraction'), snapshot.attractions);
  await upsertRecords(connection.model<SupportedCurrencyRecord>('SupportedCurrency'), snapshot.currencies);
}
