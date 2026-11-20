import { MediaAttachmentReader } from '../shared/media-attachment.reader';
import type { MediaAttachmentRead } from '../shared/shared.contracts';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { Actor, assertAirlineScope } from '../accounts/actor';
import { airlineReadiness } from './contracts';
import { FlightRequestKeys, flightRequestFingerprint } from './flight-request-keys';
import { isAssignedAirlineModerator } from './optional-actor.guard';
import { AirlineInputDto, AirlinePatchDto, BaggagePolicyInputDto, CancellationPolicyInputDto } from './flights.dto';
import { assertBaggagePolicyValues, StoredTier, TierView, toStoredTiers, toTierViews } from './flights.rules';

interface StoredBaggagePolicy { readonly version: number; readonly extraBagUnitPriceUsdMinor: number; readonly maxExtraBagCount: number }
interface StoredCancellationPolicy { readonly version: number; readonly tiers: readonly StoredTier[] }

export interface AirlineRecord {
  readonly logoAssetId?: Types.ObjectId;
  readonly _id: Types.ObjectId; readonly name: string; readonly code: string;
  readonly status: 'Active' | 'Deactivated';
  readonly extraBaggagePolicy: StoredBaggagePolicy | null;
  readonly cancellationPolicy: StoredCancellationPolicy | null;
  readonly eligibilityEpoch: number; readonly eligibilityChangedAt: Date;
  readonly revision: number;
}

export type AirlineViewSource = Pick<AirlineRecord, '_id' | 'name' | 'code' | 'status' | 'extraBaggagePolicy' | 'cancellationPolicy' | 'revision' | 'logoAssetId'>;

export interface AirlineView {
  readonly id: string; readonly name: string; readonly code: string; readonly logo: MediaAttachmentRead | null;
  readonly status: 'Active' | 'Deactivated';
  readonly baggagePolicy: StoredBaggagePolicy | null;
  readonly cancellationPolicy: { readonly version: number; readonly tiers: readonly TierView[] } | null;
  readonly bookable: boolean;
}

/** FLT-01/08/09: airline response contract with the current logo. */
function toAirlineView(record: AirlineViewSource, logo: MediaAttachmentRead | null): AirlineView {
  const readiness = airlineReadiness({ extraBaggagePolicy: record.extraBaggagePolicy, cancellationPolicy: record.cancellationPolicy });
  return {
    id: record._id.toHexString(), name: record.name, code: record.code, logo, status: record.status,
    baggagePolicy: record.extraBaggagePolicy,
    cancellationPolicy: record.cancellationPolicy === null ? null : { version: record.cancellationPolicy.version, tiers: toTierViews(record.cancellationPolicy.tiers) },
    bookable: readiness.ready && record.status === 'Active',
  };
}

/** FLT-01: only an active administrator without a pending password change may create providers. */
function assertAdministrator(actor: Actor): void {
  if (actor.role !== 'Administrator' || actor.status !== 'Active' || actor.mustChangePassword) throw new ApiException(403, 'ROLE_FORBIDDEN', 'This operation requires an administrator');
}

function requireText(value: string, field: string): string {
  const trimmed: string = value.trim();
  if (trimmed.length === 0) throw new ApiException(400, 'BLANK_TEXT', `${field} must not be blank`);
  return trimmed;
}

@Injectable()
export class AirlinesService {
  constructor(@InjectModel('Airline') private readonly airlines: Model<AirlineRecord>, private readonly requestKeys: FlightRequestKeys, private readonly media: MediaAttachmentReader) {}

  async view(record: AirlineViewSource): Promise<AirlineView> {
    const [logo] = await this.media.readOne('Airline', {
      id: record._id, assetIds: record.logoAssetId === undefined ? [] : [record.logoAssetId],
    }, null);
    return toAirlineView(record, logo ?? null);
  }

  async views(records: readonly AirlineViewSource[]): Promise<AirlineView[]> {
    const logos = await this.media.read('Airline', records.map(record => ({
      id: record._id, assetIds: record.logoAssetId === undefined ? [] : [record.logoAssetId],
    })), null);
    return records.map(record => toAirlineView(record, logos.get(record._id.toHexString())?.[0] ?? null));
  }

  /** FLT-01: an administrator creates an active airline whose policies are explicitly unconfigured; the Idempotency-Key replays the same airline. */
  async create(actor: Actor, input: AirlineInputDto, requestKey: string): Promise<AirlineView> {
    assertAdministrator(actor);
    const name: string = requireText(input.name, 'Airline name');
    const code: string = requireText(input.code, 'Airline code').toUpperCase();
    return this.requestKeys.run(
      { actorId: actor.id, operation: 'CreateAirline', requestKey, requestFingerprint: flightRequestFingerprint('CreateAirline', { name, code }) },
      async (session: ClientSession): Promise<Types.ObjectId> => {
        if (await this.airlines.exists({ code }).session(session)) throw new ApiException(409, 'DUPLICATE_AIRLINE_CODE', `An airline with code ${code} already exists`);
        const id: Types.ObjectId = new Types.ObjectId();
        await this.airlines.create([{ _id: id, eligibilityEpoch: 0, eligibilityChangedAt: new Date(), name, code, status: 'Active', extraBaggagePolicy: null, cancellationPolicy: null, revision: 0 }], { session });
        return id;
      },
      async (airlineId: Types.ObjectId): Promise<AirlineView> => {
        const airline: AirlineRecord | null = await this.airlines.findById(airlineId).lean<AirlineRecord>().exec();
        if (!airline) throw new ApiException(404, 'NOT_FOUND', 'Airline not found');
        return this.view(airline);
      },
    );
  }

  /** FLT-01: the public sees an Active airline; its assigned moderator also sees it while inactive or unconfigured. */
  async read(actor: Actor | null, airlineId: string): Promise<AirlineView> {
    if (!Types.ObjectId.isValid(airlineId)) throw new ApiException(404, 'NOT_FOUND', 'Airline not found');
    const airline: AirlineRecord | null = await this.airlines.findById(airlineId).lean<AirlineRecord>().exec();
    if (!airline || (airline.status !== 'Active' && !isAssignedAirlineModerator(actor, airlineId))) throw new ApiException(404, 'NOT_FOUND', 'Airline not found');
    return this.view(airline);
  }

  /** FLT-01: the assigned moderator edits name and/or code of their own airline. */
  async updateProfile(actor: Actor, airlineId: string, input: AirlinePatchDto): Promise<AirlineView> {
    const airline: AirlineRecord = await this.loadForModerator(actor, airlineId);
    if (input.name === undefined && input.code === undefined) throw new ApiException(400, 'EMPTY_PATCH', 'Provide at least one field to change');
    const name: string = input.name === undefined ? airline.name : requireText(input.name, 'Airline name');
    const code: string = input.code === undefined ? airline.code : requireText(input.code, 'Airline code').toUpperCase();
    if (code !== airline.code && await this.airlines.exists({ code, _id: { $ne: airline._id } })) throw new ApiException(409, 'DUPLICATE_AIRLINE_CODE', `An airline with code ${code} already exists`);
    await this.commit(airline, { name, code });
    return this.view({ ...airline, name, code, revision: airline.revision + 1 });
  }

  /** FLT-04/08: the assigned moderator replaces the complete extra-baggage policy; the server assigns the next version. */
  async setBaggagePolicy(actor: Actor, airlineId: string, input: BaggagePolicyInputDto): Promise<AirlineView> {
    assertBaggagePolicyValues(input.extraBagUnitPriceUsdMinor, input.maxExtraBagCount);
    const airline: AirlineRecord = await this.loadForModerator(actor, airlineId);
    const policy: StoredBaggagePolicy = { version: (airline.extraBaggagePolicy?.version ?? 0) + 1, extraBagUnitPriceUsdMinor: input.extraBagUnitPriceUsdMinor, maxExtraBagCount: input.maxExtraBagCount };
    await this.commit(airline, { extraBaggagePolicy: policy });
    return this.view({ ...airline, extraBaggagePolicy: policy, revision: airline.revision + 1 });
  }

  /** FLT-09: the assigned moderator replaces the complete cancellation policy; thresholds must be unique. */
  async setCancellationPolicy(actor: Actor, airlineId: string, input: CancellationPolicyInputDto): Promise<AirlineView> {
    const airline: AirlineRecord = await this.loadForModerator(actor, airlineId);
    const policy: StoredCancellationPolicy = { version: (airline.cancellationPolicy?.version ?? 0) + 1, tiers: toStoredTiers(input.tiers) };
    await this.commit(airline, { cancellationPolicy: policy });
    return this.view({ ...airline, cancellationPolicy: policy, revision: airline.revision + 1 });
  }

  /** ACC-11: scope is checked before the lookup, so a foreign moderator learns nothing about existence. */
  private async loadForModerator(actor: Actor, airlineId: string): Promise<AirlineRecord> {
    assertAirlineScope(actor, airlineId);
    const airline: AirlineRecord | null = await this.airlines.findById(airlineId).lean<AirlineRecord>().exec();
    if (!airline) throw new ApiException(404, 'NOT_FOUND', 'Airline not found');
    return airline;
  }

  /** Conditional write on the revision read: a concurrent edit gives a conflict instead of a silent overwrite. */
  private async commit(airline: AirlineRecord, changes: Record<string, StoredBaggagePolicy | StoredCancellationPolicy | string>): Promise<void> {
    const result = await this.airlines.updateOne({ _id: airline._id, revision: airline.revision }, { $set: changes, $inc: { revision: 1 } }).exec();
    if (result.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'The airline changed while it was being edited; reload and retry');
  }
}