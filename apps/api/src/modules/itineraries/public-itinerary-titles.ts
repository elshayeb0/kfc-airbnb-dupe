import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AccountsService } from '../accounts/accounts.service';
import type { PublicAuthorSummary } from '../accounts/contracts';
import { isPublicAuthor } from './author-directory';
import type { ItineraryRecord } from './persistence/itinerary.records';

/** ITN-21/BON-02: injection token for the narrow public-itinerary title read Itineraries exports to other domains. */
export const PUBLIC_ITINERARY_TITLES: unique symbol = Symbol('PUBLIC_ITINERARY_TITLES');

/** ITN-21/BON-02: the public identity of an itinerary another domain may show: its id and current title only. */
export interface PublicItineraryTitle {
  readonly itineraryId: string;
  readonly title: string;
}

/** ITN-21/BON-02: at most this many ids per call, so one read stays one bounded `$in` query. */
export const MAX_PUBLIC_ITINERARY_TITLE_IDS: number = 500;

/**
 * ITN-21/BON-02: the only itinerary read Favourites may call. It answers the itineraries that are publicly readable now
 * (Public, Visible and the author not deactivated, the same rule as the public view) and silently omits private,
 * hidden, deleted, deactivated-author or unknown ones, so a caller cannot learn why one is missing. It is the batch form
 * of `ItineraryReadOperations.readPublicItinerary` and never exposes itinerary persistence.
 */
export interface PublicItineraryTitles {
  readPublicItineraryTitles(itineraryIds: readonly string[]): Promise<readonly PublicItineraryTitle[]>;
}

/** ITN-21/BON-02: an internal caller passed something that is not an itinerary id; this is a programming error. */
export class InvalidItineraryIdError extends Error {
  constructor(value: string) {
    super(`Invalid itinerary id for a public itinerary title read: ${JSON.stringify(value)}`);
    this.name = 'InvalidItineraryIdError';
  }
}

const objectIdPattern: RegExp = /^[0-9a-fA-F]{24}$/;
type TitleRecord = Pick<ItineraryRecord, '_id' | 'ownerId' | 'title'>;

/** ITN-21/BON-02: reject a malformed id or an oversized batch before querying. */
function itineraryObjectIds(itineraryIds: readonly string[]): Types.ObjectId[] {
  if (itineraryIds.length > MAX_PUBLIC_ITINERARY_TITLE_IDS) {
    throw new RangeError(`At most ${MAX_PUBLIC_ITINERARY_TITLE_IDS} itinerary ids may be read at once; got ${itineraryIds.length}`);
  }
  return itineraryIds.map((itineraryId: string): Types.ObjectId => {
    if (!objectIdPattern.test(itineraryId)) throw new InvalidItineraryIdError(itineraryId);
    return new Types.ObjectId(itineraryId);
  });
}

/**
 * ITN-21/BON-02: the Itineraries implementation of PublicItineraryTitles: one bounded read of Public, Visible
 * itineraries, then one Accounts read that drops deactivated authors. Results follow the order of the requested ids.
 */
@Injectable()
export class PublicItineraryTitlesService implements PublicItineraryTitles {
  constructor(
    @InjectModel('Itinerary') private readonly itineraries: Model<ItineraryRecord>,
    private readonly accounts: AccountsService,
  ) {}

  async readPublicItineraryTitles(itineraryIds: readonly string[]): Promise<readonly PublicItineraryTitle[]> {
    const ids: Types.ObjectId[] = itineraryObjectIds(itineraryIds);
    if (ids.length === 0) return [];
    const records: TitleRecord[] = await this.itineraries.find({ _id: { $in: ids }, visibility: 'Public', moderationState: 'Visible' })
      .select('_id ownerId title').lean<TitleRecord[]>().exec();
    const ownerIds: string[] = [...new Set(records.map((record: TitleRecord): string => record.ownerId.toHexString()))];
    const authors: readonly PublicAuthorSummary[] = ownerIds.length === 0 ? [] : await this.accounts.readPublicAuthors(ownerIds);
    const publicOwners: ReadonlySet<string> = new Set(authors.filter(isPublicAuthor).map((author: PublicAuthorSummary): string => author.accountId));
    const titles: ReadonlyMap<string, string> = new Map(records
      .filter((record: TitleRecord): boolean => publicOwners.has(record.ownerId.toHexString()))
      .map((record: TitleRecord): [string, string] => [record._id.toHexString(), record.title]));
    return ids.flatMap((id: Types.ObjectId): PublicItineraryTitle[] => {
      const title: string | undefined = titles.get(id.toHexString());
      return title === undefined ? [] : [{ itineraryId: id.toHexString(), title }];
    });
  }
}
