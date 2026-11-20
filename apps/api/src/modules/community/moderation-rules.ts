/** GEN-10: pure moderation rules; no database, no clock. */

export const moderationTargetKinds = ['Post', 'Comment', 'Review', 'Itinerary'] as const;
export type ModerationTargetKind = typeof moderationTargetKinds[number];
/** Community moderates only its own content; reviews and itineraries belong to Hotels and Itineraries. */
export type CommunityTargetKind = 'Post' | 'Comment';

export const resolutions = ['Dismissed', 'Hidden', 'Deleted'] as const;
export type Resolution = typeof resolutions[number];

export const reportStatuses = ['Open', 'Resolved'] as const;
export type ReportStatus = typeof reportStatuses[number];

/** The audit record limits its reason to 250 characters, so a moderation reason uses the same limit. */
export const MAX_MODERATION_REASON_LENGTH: number = 250;

export type ResolutionDecision = 'Apply' | 'AlreadyApplied' | 'Conflict';

/**
 * GEN-10: a report is resolved once. Repeating the same resolution changes nothing (no second audit record);
 * a different resolution of an already resolved report is a conflict.
 */
export function decideResolution(report: { readonly status: ReportStatus; readonly resolution: Resolution | null }, requested: Resolution): ResolutionDecision {
  if (report.status === 'Open') return 'Apply';
  return report.resolution === requested ? 'AlreadyApplied' : 'Conflict';
}

export function isCommunityTarget(kind: ModerationTargetKind): kind is CommunityTargetKind {
  return kind === 'Post' || kind === 'Comment';
}

/** GEN-10: the evidence text of a post keeps its title and body apart with an empty line. */
export function postEvidenceText(title: string, body: string): string {
  return `${title}\n\n${body}`;
}
