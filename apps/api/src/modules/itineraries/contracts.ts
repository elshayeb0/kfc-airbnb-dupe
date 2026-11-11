import type { TransactionScope } from '../../database/transaction';
export interface CloneAttribution {
  readonly originalItineraryId: string;
  readonly originalAuthorId: string;
  readonly sourceItineraryId: string;
  readonly authorName: string;
}
export interface CloneSourceReadiness {
  readonly sourceItineraryId: string;
  readonly sourceRevision: number;
  readonly visibility: 'Private' | 'Public';
  readonly moderationState: 'Visible' | 'Hidden';
  readonly authorDeactivated: boolean;
  readonly allTargetAttachmentsReady: boolean;
}
export interface PublicItinerarySummary {
  readonly itineraryId: string;
  readonly authorId: string;
  readonly title: string;
  readonly countryCodes: readonly string[];
  readonly dayCount: number;
  readonly cloneAttribution: CloneAttribution | null;
}
export interface ItineraryReadOperations {
  readPublicItinerary(itineraryId: string): Promise<PublicItinerarySummary>;
  readCloneSourceReadiness(itineraryId: string, scope: TransactionScope): Promise<CloneSourceReadiness>;
}
/** ITN-18: completed clones require independent target attachments and a currently public eligible source. */
export function isCloneSourceReady(source: CloneSourceReadiness): boolean {
  return source.visibility === 'Public' && source.moderationState === 'Visible' && !source.authorDeactivated && source.allTargetAttachmentsReady;
}
/** ITN-18: retain the root creator and immediate source when cloning another clone. */
export function cloneAttributionForSource(sourceItineraryId: string, sourceAuthorId: string, sourceAuthorName: string, priorAttribution: CloneAttribution | null): CloneAttribution {
  return { originalItineraryId: priorAttribution?.originalItineraryId ?? sourceItineraryId,
    originalAuthorId: priorAttribution?.originalAuthorId ?? sourceAuthorId,
    sourceItineraryId, authorName: priorAttribution?.authorName ?? sourceAuthorName };
}
