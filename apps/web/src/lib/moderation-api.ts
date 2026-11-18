import { getJson, send, withSession, type PostAuthor } from './community-api';

export type ContentKind = 'Post' | 'Comment' | 'Review' | 'Itinerary';
export type ReportStatus = 'Open' | 'Resolved';
export type Resolution = 'Dismissed' | 'Hidden' | 'Deleted';

export interface ModerationReport {
  id: string;
  reporterId: string;
  targetKind: ContentKind;
  targetId: string;
  reason: string;
  status: ReportStatus;
  resolution: Resolution | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface ReportPage {
  items: ModerationReport[];
  page: number;
  pageSize: number;
  total: number;
}

export interface ModerationEvidence {
  targetKind: ContentKind;
  targetId: string;
  author: PostAuthor;
  plainText: string;
  media: unknown[];
  moderationState: 'Visible' | 'Hidden';
  reportIds: string[];
}

/** Community moderates posts and comments; reviews and itineraries wait for their owners. */
export function isModeratable(kind: ContentKind): boolean {
  return kind === 'Post' || kind === 'Comment';
}

/** GEN-09/10: the administrator report queue, oldest first, ten per page. */
export async function listReports(status: ReportStatus, page: number, signal: AbortSignal): Promise<ReportPage> {
  return await withSession(() => getJson(`/admin/reports?status=${status}&page=${page}`, signal)) as ReportPage;
}

/**
 * GEN-10: the reports named by an evidence record. The contract has no report-by-ID or target filter, so the queue is read
 * page by page, Open first, until every ID is found or the pages end; a target filter would be the efficient contract addition.
 */
export async function findReports(ids: readonly string[], signal: AbortSignal): Promise<ModerationReport[]> {
  const wanted: Set<string> = new Set(ids);
  const found: Map<string, ModerationReport> = new Map();
  for (const status of ['Open', 'Resolved'] as const) {
    for (let page = 1; found.size < wanted.size; page += 1) {
      const result: ReportPage = await listReports(status, page, signal);
      for (const report of result.items) if (wanted.has(report.id)) found.set(report.id, report);
      if (page * result.pageSize >= result.total) break;
    }
  }
  return ids.flatMap((id: string): ModerationReport[] => { const report = found.get(id); return report === undefined ? [] : [report]; });
}

/** GEN-10: narrow moderation evidence, including hidden content. */
export async function getEvidence(kind: ContentKind, id: string, signal: AbortSignal): Promise<ModerationEvidence> {
  return await withSession(() => getJson(`/admin/content/${kind}/${encodeURIComponent(id)}`, signal)) as ModerationEvidence;
}

/** GEN-10: resolve once; the same resolution again changes nothing. */
export async function resolveReport(id: string, resolution: Resolution, reason: string): Promise<ModerationReport> {
  return await withSession(() => send('PATCH', `/admin/reports/${encodeURIComponent(id)}`, { resolution, reason }, {})) as ModerationReport;
}

/** GEN-10: hide a post or comment directly, with the explicit confirmation and reason the audit record needs. */
export async function hideContent(kind: ContentKind, id: string, reason: string): Promise<ModerationEvidence> {
  return await withSession(() => send('PATCH', `/admin/content/${kind}/${encodeURIComponent(id)}/hide`, { confirmed: true, reason }, {})) as ModerationEvidence;
}

/** GEN-10: delete a post or comment directly; its reports are kept and resolved. */
export async function deleteContent(kind: ContentKind, id: string, reason: string): Promise<void> {
  await withSession(() => send('DELETE', `/admin/content/${kind}/${encodeURIComponent(id)}`, { confirmed: true, reason }, {}));
}
