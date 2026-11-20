import { BadRequestException } from '@nestjs/common';
import { maximumListPage } from './itineraries.dto';
import type { ItineraryPageView } from './itinerary-view';

/** BLG-12/ITN-21: injection token for the narrow public-author itinerary read that Itineraries exports to other domains. */
export const PUBLIC_AUTHOR_ITINERARIES: unique symbol = Symbol('PUBLIC_AUTHOR_ITINERARIES');

/**
 * BLG-12/ITN-21: the only Itineraries operation another domain may call for the public author page. It reads; it
 * never exposes itinerary persistence.
 */
export interface PublicAuthorItineraries {
  /**
   * One author's Public, Visible itineraries, newest first, ten per page (the contract's ItineraryPage). A deactivated
   * author lists nothing; Accounts rejects an invalid author ID (400) or an unknown author (404 AUTHOR_NOT_FOUND).
   */
  listPublicByAuthor(authorId: string, page: number): Promise<ItineraryPageView>;
}

/** BLG-12/ITN-21: the same page bounds as the HTTP list routes, enforced for programmatic callers too. */
export function assertPublicListPage(page: number): void {
  if (Number.isInteger(page) && page >= 1 && page <= maximumListPage) return;
  throw new BadRequestException({
    message: 'Request validation failed',
    fieldErrors: [{ field: 'page', code: 'range', message: `page must be an integer from 1 to ${maximumListPage}` }],
  });
}
