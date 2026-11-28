import { getJson, send, withSession, type MediaImage, type PostAuthor } from './community-api';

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
  media: MediaImage[];
  moderationState: 'Visible' | 'Hidden';
  reportIds: string[];
}

/** GEN-09/10: the administrator report queue, oldest first, ten per page. */
export async function listReports(status: ReportStatus, page: number, signal: AbortSignal): Promise<ReportPage> {
  return await withSession(() => getJson(`/admin/reports?status=${status}&page=${page}`, signal)) as ReportPage;
}

/**
 * GEN-10: target-filtered reports remain readable even after the content itself is deleted.
 */
export async function listTargetReports(kind: ContentKind, id: string, signal: AbortSignal): Promise<ModerationReport[]> {
  const reports: ModerationReport[] = [];
  for (const status of ['Open', 'Resolved'] as const) {
    for (let page: number = 1; ; page += 1) {
      const query: URLSearchParams = new URLSearchParams({ status, page: String(page), targetKind: kind, targetId: id });
      const result: ReportPage = await withSession(() => getJson(`/admin/reports?${query.toString()}`, signal)) as ReportPage;
      reports.push(...result.items);
      if (page * result.pageSize >= result.total) break;
    }
  }
  return reports;
}

/** GEN-10: narrow moderation evidence, including hidden content. */
export async function getEvidence(kind: ContentKind, id: string, signal: AbortSignal): Promise<ModerationEvidence> {
  return await withSession(() => getJson(`/admin/content/${kind}/${encodeURIComponent(id)}`, signal)) as ModerationEvidence;
}

/** GEN-10: resolve once; the same resolution again changes nothing. */
export async function resolveReport(id: string, resolution: Resolution, reason: string): Promise<ModerationReport> {
  return await withSession(() => send('PATCH', `/admin/reports/${encodeURIComponent(id)}`, { resolution, reason }, {})) as ModerationReport;
}

/** GEN-10: hide through the owning domain, with the explicit confirmation and audit reason. */
export async function hideContent(kind: ContentKind, id: string, reason: string): Promise<ModerationEvidence> {
  return await withSession(() => send('PATCH', `/admin/content/${kind}/${encodeURIComponent(id)}/hide`, { confirmed: true, reason }, {})) as ModerationEvidence;
}

/** GEN-10: delete through the owning domain; reports are kept and resolved. */
export async function deleteContent(kind: ContentKind, id: string, reason: string): Promise<void> {
  await withSession(() => send('DELETE', `/admin/content/${kind}/${encodeURIComponent(id)}`, { confirmed: true, reason }, {}));
}
