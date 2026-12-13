import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { MAX_PUBLIC_HOTEL_SUMMARY_IDS, type PublicHotelSummaries, type PublicHotelSummary } from './contracts';
import type { HotelRecord } from './hotel-records';

const objectIdPattern: RegExp = /^[0-9a-fA-F]{24}$/;

/** HTL-02/BON-02: an internal caller passed something that is not a hotel id; this is a programming error. */
export class InvalidHotelIdError extends Error {
  constructor(value: string) {
    super(`Invalid hotel id for a public hotel summary read: ${JSON.stringify(value)}`);
    this.name = 'InvalidHotelIdError';
  }
}

/** HTL-02/BON-02: reject a malformed id or an oversized batch before querying. */
function hotelObjectIds(hotelIds: readonly string[]): Types.ObjectId[] {
  if (hotelIds.length > MAX_PUBLIC_HOTEL_SUMMARY_IDS) {
    throw new RangeError(`At most ${MAX_PUBLIC_HOTEL_SUMMARY_IDS} hotel ids may be read at once; got ${hotelIds.length}`);
  }
  return hotelIds.map((hotelId: string): Types.ObjectId => {
    if (!objectIdPattern.test(hotelId)) throw new InvalidHotelIdError(hotelId);
    return new Types.ObjectId(hotelId);
  });
}

/**
 * HTL-02/BON-02: the Hotels implementation of PublicHotelSummaries. One bounded read of Active hotels; results follow
 * the order of the requested ids and contain only the id and the current name.
 */
@Injectable()
export class PublicHotelSummariesService implements PublicHotelSummaries {
  constructor(@InjectModel('Hotel') private readonly hotels: Model<HotelRecord>) {}

  async readPublicHotelSummaries(hotelIds: readonly string[]): Promise<readonly PublicHotelSummary[]> {
    const ids: Types.ObjectId[] = hotelObjectIds(hotelIds);
    if (ids.length === 0) return [];
    const records: Pick<HotelRecord, '_id' | 'name'>[] = await this.hotels.find({ _id: { $in: ids }, status: 'Active' })
      .select('_id name').lean<Pick<HotelRecord, '_id' | 'name'>[]>().exec();
    const names: ReadonlyMap<string, string> = new Map(records.map((record: Pick<HotelRecord, '_id' | 'name'>): [string, string] => [record._id.toHexString(), record.name]));
    return ids.flatMap((id: Types.ObjectId): PublicHotelSummary[] => {
      const name: string | undefined = names.get(id.toHexString());
      return name === undefined ? [] : [{ hotelId: id.toHexString(), name }];
    });
  }
}
