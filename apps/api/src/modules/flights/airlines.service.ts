import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { Actor, assertAirlineScope } from '../accounts/actor';
import { airlineReadiness } from './contracts';
import { BaggagePolicyInputDto, CancellationPolicyInputDto } from './flights.dto';
import { assertBaggagePolicyValues, StoredTier, TierView, toStoredTiers, toTierViews } from './flights.rules';


interface StoredBaggagePolicy { readonly version: number; readonly extraBagUnitPriceUsdMinor: number; readonly maxExtraBagCount: number }
interface StoredCancellationPolicy { readonly version: number; readonly tiers: readonly StoredTier[] }
interface AirlineRecord {
  readonly _id: Types.ObjectId; readonly name: string; readonly code: string;
  readonly status: 'Active' | 'Deactivated';
  readonly extraBaggagePolicy: StoredBaggagePolicy | null;
  readonly cancellationPolicy: StoredCancellationPolicy | null;
  readonly revision: number;
}
export interface AirlineView {
  readonly id: string; readonly name: string; readonly code: string; readonly logo: null;
  readonly status: 'Active' | 'Deactivated';
  readonly baggagePolicy: StoredBaggagePolicy | null;
  readonly cancellationPolicy: { readonly version: number; readonly tiers: readonly TierView[] } | null;
  readonly bookable: boolean;
}

/** FLT-01/08/09: airline response contract. Logo stays null until the media capability exists. */
function toAirlineView(record: AirlineRecord): AirlineView {
  const readiness = airlineReadiness({ extraBaggagePolicy: record.extraBaggagePolicy, cancellationPolicy: record.cancellationPolicy });
  return {
    id: record._id.toHexString(), name: record.name, code: record.code, logo: null, status: record.status,
    baggagePolicy: record.extraBaggagePolicy,
    cancellationPolicy: record.cancellationPolicy === null ? null : { version: record.cancellationPolicy.version, tiers: toTierViews(record.cancellationPolicy.tiers) },
    bookable: readiness.ready && record.status === 'Active',
  };
}

@Injectable()
export class AirlinesService {
  constructor(@InjectModel('Airline') private readonly airlines: Model<AirlineRecord>) {}

  /** FLT-04/08: the assigned moderator replaces the complete extra-baggage policy; the server assigns the next version. */
    async setBaggagePolicy(actor: Actor, airlineId: string, input: BaggagePolicyInputDto): Promise<AirlineView> {
    assertBaggagePolicyValues(input.extraBagUnitPriceUsdMinor, input.maxExtraBagCount);
    const airline: AirlineRecord = await this.loadForModerator(actor, airlineId);
    const policy: StoredBaggagePolicy = { version: (airline.extraBaggagePolicy?.version ?? 0) + 1, extraBagUnitPriceUsdMinor: input.extraBagUnitPriceUsdMinor, maxExtraBagCount: input.maxExtraBagCount };
    await this.commit(airline, { extraBaggagePolicy: policy });
    return toAirlineView({ ...airline, extraBaggagePolicy: policy, revision: airline.revision + 1 });
  }

  /** FLT-09: the assigned moderator replaces the complete cancellation policy; thresholds must be unique. */
  async setCancellationPolicy(actor: Actor, airlineId: string, input: CancellationPolicyInputDto): Promise<AirlineView> {
    const airline: AirlineRecord = await this.loadForModerator(actor, airlineId);
    const policy: StoredCancellationPolicy = { version: (airline.cancellationPolicy?.version ?? 0) + 1, tiers: toStoredTiers(input.tiers) };
    await this.commit(airline, { cancellationPolicy: policy });
    return toAirlineView({ ...airline, cancellationPolicy: policy, revision: airline.revision + 1 });
  }

  /** ACC-11: scope is checked before the lookup, so a foreign moderator learns nothing about existence. */
  private async loadForModerator(actor: Actor, airlineId: string): Promise<AirlineRecord> {
    assertAirlineScope(actor, airlineId);
    const airline: AirlineRecord | null = await this.airlines.findById(airlineId).lean<AirlineRecord>().exec();
    if (!airline) throw new ApiException(404, 'NOT_FOUND', 'Airline not found');
    return airline;
  }

  /** Conditional write on the revision read: a concurrent edit gives a conflict instead of a silent overwrite. */
  private async commit(airline: AirlineRecord, changes: Record<string, StoredBaggagePolicy | StoredCancellationPolicy>): Promise<void> {
    const result = await this.airlines.updateOne({ _id: airline._id, revision: airline.revision }, { $set: changes, $inc: { revision: 1 } }).exec();
    if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The airline changed while it was being edited; reload and retry');
  }
}