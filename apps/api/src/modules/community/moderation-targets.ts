import { Inject, Injectable } from '@nestjs/common';
import { REVIEW_MODERATION_TARGET } from '../hotels/hotel-reviews.service';
import { ITINERARY_MODERATION_TARGET } from '../itineraries/itineraries.service';
import type { ModerationTarget } from '../shared/moderation-target';
import type { ModerationTargetKind } from './moderation-rules';

@Injectable()
export class ModerationTargets {
  constructor(
    @Inject(REVIEW_MODERATION_TARGET) private readonly reviews: ModerationTarget,
    @Inject(ITINERARY_MODERATION_TARGET) private readonly itineraries: ModerationTarget,
  ) {}

  externalTarget(kind: ModerationTargetKind): ModerationTarget | null {
    if (kind === 'Review') return this.reviews;
    if (kind === 'Itinerary') return this.itineraries;
    return null;
  }
}
