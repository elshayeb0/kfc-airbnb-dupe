import { Injectable } from '@nestjs/common';

import type { MediaTarget } from './shared.contracts';
import type { MediaAuthorization } from './media.authorization';
import { ApiException } from '../../platform/http';

import { CommunityMediaProvider } from '../community/community-media.provider';
import { ItineraryMediaProvider } from '../itineraries/itinerary-media.provider';
import type { Actor } from '../accounts/actor';
import { HotelMediaProvider } from '../hotels/hotel-media.provider';
import { AirlineMediaProvider } from '../flights/airline-media.provider';

@Injectable()
export class MediaAuthorizationRouter implements MediaAuthorization {
  constructor(
    private readonly community: CommunityMediaProvider,
    private readonly itineraries: ItineraryMediaProvider,
    private readonly hotels: HotelMediaProvider,
    private readonly airlines: AirlineMediaProvider,
  ) {}

  private resolve(target: MediaTarget): MediaAuthorization {
    switch (target.kind) {
      case 'Post':
        return this.community;

      case 'Activity':
        return this.itineraries;

      case 'Hotel':
        return this.hotels;

      case 'Airline':
        return this.airlines;

      default:
        throw new ApiException(
          400,
          'INVALID_MEDIA_TARGET',
          'Media target is not supported yet',
        );
    }
  }

  assertCanAttach(actor: Actor, target: MediaTarget): Promise<void> {
    return this.resolve(target).assertCanAttach(actor, target);
  }

  assertCanRead(actor: Actor | null, target: MediaTarget): Promise<void> {
    return this.resolve(target).assertCanRead(actor, target);
  }

  assertCanRemove(actor: Actor, target: MediaTarget): Promise<void> {
    return this.resolve(target).assertCanRemove(actor, target);
  }

  attachAsset(
    target: MediaTarget,
    assetId: string,
    scope: Parameters<MediaAuthorization['attachAsset']>[2],
  ): Promise<void> {
    return this.resolve(target).attachAsset(target, assetId, scope);
  }

  detachAsset(
    target: MediaTarget,
    assetId: string,
    scope: Parameters<MediaAuthorization['detachAsset']>[2],
  ): Promise<void> {
    return this.resolve(target).detachAsset(target, assetId, scope);
  }
}
