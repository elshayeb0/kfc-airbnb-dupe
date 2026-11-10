import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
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
export class ReferenceService {
  constructor(
    @InjectModel('Country') private readonly countries: Model<CountryRecord>,
    @InjectModel('City') private readonly cities: Model<CityRecord>,
    @InjectModel('Airport') private readonly airports: Model<AirportRecord>,
    @InjectModel('Attraction') private readonly attractions: Model<AttractionRecord>,
    @InjectModel('SupportedCurrency') private readonly currencies: Model<SupportedCurrencyRecord>,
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
}
