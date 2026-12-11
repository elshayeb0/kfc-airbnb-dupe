import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { EditPostScreen } from '../../../../features/community/author-screens';
import { CommunityShell } from '../../../../features/community/community-shell';

export const metadata: Metadata = { title: 'Edit story' };

export default async function EditPostPage({ params }: { params: Promise<{ id: string }> }): Promise<ReactElement> {
  const { id } = await params;
  return <CommunityShell current="read"><EditPostScreen id={id} /></CommunityShell>;
}
