import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { MyPostsScreen } from '../../../features/community/author-screens';
import { CommunityShell } from '../../../features/community/community-shell';

export const metadata: Metadata = { title: 'My stories' };

export default function MyPostsPage(): ReactElement {
  return <CommunityShell current="mine"><MyPostsScreen /></CommunityShell>;
}
