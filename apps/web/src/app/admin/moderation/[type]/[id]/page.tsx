import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { notFound } from 'next/navigation';
import { CommunityShell } from '../../../../../features/community/community-shell';
import { EvidenceScreen } from '../../../../../features/moderation/moderation-screens';
import type { ContentKind } from '../../../../../lib/moderation-api';

export const metadata: Metadata = { title: 'Moderation evidence' };

const contentKinds: readonly ContentKind[] = ['Post', 'Comment', 'Review', 'Itinerary'];

function isContentKind(value: string): value is ContentKind {
  return (contentKinds as readonly string[]).includes(value);
}

export default async function EvidencePage({ params }: { params: Promise<{ type: string; id: string }> }): Promise<ReactElement> {
  const { type, id } = await params;
  if (!isContentKind(type)) notFound();
  return <CommunityShell hideNavigation><EvidenceScreen kind={type} id={id} /></CommunityShell>;
}
