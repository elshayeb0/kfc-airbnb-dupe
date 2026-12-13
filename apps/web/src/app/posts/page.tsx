import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { CommunityShell, CommunityNavigation } from '../../features/community/community-shell';
import { PostFeed } from '../../features/community/post-feed';

export const metadata: Metadata = { title: 'Travel stories', description: 'Published travel stories, ranked by likes and comments.' };

export default function PostsPage(): ReactElement {
  return <CommunityShell current="feed" hideNavigation>
    <PostFeed navigation={<CommunityNavigation current="feed" />} />
  </CommunityShell>;
}
