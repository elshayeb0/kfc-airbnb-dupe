import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { CommunityShell } from '../../../features/community/community-shell';
import { TagFeed } from '../../../features/community/tag-feed';

export const metadata: Metadata = { title: 'Stories by tag' };

export default async function TagPage({ params }: { params: Promise<{ tag: string }> }): Promise<ReactElement> {
  const { tag } = await params;
  return <CommunityShell current="read"><TagFeed tag={decodeURIComponent(tag)} /></CommunityShell>;
}
