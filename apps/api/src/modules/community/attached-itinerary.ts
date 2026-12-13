import { ApiException } from '../../platform/http';
import type { PublicAuthorItineraries } from '../itineraries/public-author-itineraries';
import type { ItineraryPageView, ItineraryView } from '../itineraries/itinerary-view';

/** BLG-13: the public summary of an attached itinerary shown on a post; no days, notes, activities or budgets. */
export interface AttachedItineraryView {
  readonly id: string;
  readonly title: string;
  readonly countryCodes: readonly string[];
  readonly startDate: string;
  readonly dayCount: number;
}

function toAttachedView(itinerary: ItineraryView): AttachedItineraryView {
  return { id: itinerary.id, title: itinerary.title, countryCodes: [...itinerary.countryCodes], startDate: itinerary.startDate, dayCount: itinerary.days.length };
}

/**
 * BLG-13: the itinerary when it is currently one of the author's own Public, Visible itineraries, otherwise null.
 * It uses the narrow read Itineraries already exports for the public author page (BLG-12), so eligibility follows the
 * owner's public rules exactly: a private, hidden or deleted itinerary, another user's itinerary and every itinerary of
 * a deactivated author are all absent. Nothing about a non-public itinerary is returned or revealed.
 */
export async function findAuthorsPublicItinerary(itineraries: PublicAuthorItineraries, authorId: string, itineraryId: string): Promise<AttachedItineraryView | null> {
  for (let page: number = 1; ; page += 1) {
    const listed: ItineraryPageView | null = await listedPage(itineraries, authorId, page);
    if (listed === null) return null;
    const match: ItineraryView | undefined = listed.items.find((item: ItineraryView): boolean => item.id === itineraryId);
    if (match !== undefined) return toAttachedView(match);
    if (listed.items.length === 0 || page * listed.pageSize >= listed.total) return null;
  }
}

/** An author Accounts no longer knows has no public itineraries; any other failure stays visible. */
async function listedPage(itineraries: PublicAuthorItineraries, authorId: string, page: number): Promise<ItineraryPageView | null> {
  try {
    return await itineraries.listPublicByAuthor(authorId, page);
  } catch (error: unknown) {
    if (error instanceof ApiException && error.getStatus() === 404) return null;
    throw error;
  }
}
