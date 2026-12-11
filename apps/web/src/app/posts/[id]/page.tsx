import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { CommunityShell } from '../../../features/community/community-shell';
import { PostView } from '../../../features/community/post-view';

export const metadata: Metadata = { title: 'Travel story' };

export default async function PostPage({ params }: { params: Promise<{ id: string }> }): Promise<ReactElement> {
  const { id } = await params;
  return <CommunityShell current="read"><PostView id={id} /></CommunityShell>;
}
