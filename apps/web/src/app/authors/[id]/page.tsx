import type { ReactElement } from 'react';
import { CommunityShell } from '../../../features/community/community-shell';
import { AuthorProfile } from '../../../features/community/author-profile';

export default async function AuthorPage({ params }: { params: Promise<{ id: string }> }): Promise<ReactElement> {
  const { id } = await params;
  return <CommunityShell current="read"><AuthorProfile id={id} /></CommunityShell>;
}
