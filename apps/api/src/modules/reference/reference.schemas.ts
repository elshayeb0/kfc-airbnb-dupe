import type { ModelDefinition } from '@nestjs/mongoose';
import { Schema } from 'mongoose';

export interface ReferenceRecord {
  _id: string;
  name: string;
  countryCode?: string;
  cityId?: string;
  timeZone?: string;
  currencyCode?: string;
}

export interface CountryRecord extends ReferenceRecord { currencyCode: string }
export interface CityRecord extends ReferenceRecord { countryCode: string }
export interface AirportRecord extends ReferenceRecord { cityId: string; countryCode: string; timeZone: string }
export interface AttractionRecord extends ReferenceRecord { cityId: string }
export interface SupportedCurrencyRecord extends ReferenceRecord { fractionDigits: number }

const options = { autoIndex: false, autoCreate: false, versionKey: false as const, strict: 'throw' as const };
const countrySchema = new Schema<CountryRecord>({
  _id: { type: String, required: true, match: /^[A-Z]{2}$/ },
  name: { type: String, required: true },
  currencyCode: { type: String, required: true, match: /^[A-Z]{3}$/ },
}, { ...options, collection: 'countries' });
const citySchema = new Schema<CityRecord>({
  _id: { type: String, required: true }, name: { type: String, required: true },
  countryCode: { type: String, required: true, match: /^[A-Z]{2}$/ },
}, { ...options, collection: 'cities' });
citySchema.index({ countryCode: 1 });
const airportSchema = new Schema<AirportRecord>({
  _id: { type: String, required: true, match: /^[A-Z]{3}$/ }, name: { type: String, required: true },
  cityId: { type: String, required: true }, countryCode: { type: String, required: true, match: /^[A-Z]{2}$/ },
  timeZone: { type: String, required: true },
}, { ...options, collection: 'airports' });
airportSchema.index({ cityId: 1 });
const attractionSchema = new Schema<AttractionRecord>({
  _id: { type: String, required: true }, name: { type: String, required: true }, cityId: { type: String, required: true },
}, { ...options, collection: 'attractions' });
const currencySchema = new Schema<SupportedCurrencyRecord>({
  _id: { type: String, required: true, match: /^[A-Z]{3}$/ }, name: { type: String, required: true },
  fractionDigits: { type: Number, required: true, min: 0, max: 4, validate: Number.isInteger },
}, { ...options, collection: 'supportedCurrencies' });

/** GEN-12: Definitions are available to explicit setup tooling, never foreign domain operations. */
export const referenceDefinitions: ModelDefinition[] = [
  { name: 'Country', schema: countrySchema, collection: 'countries' },
  { name: 'City', schema: citySchema, collection: 'cities' },
  { name: 'Airport', schema: airportSchema, collection: 'airports' },
  { name: 'Attraction', schema: attractionSchema, collection: 'attractions' },
  { name: 'SupportedCurrency', schema: currencySchema, collection: 'supportedCurrencies' },
];
