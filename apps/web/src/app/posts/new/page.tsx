import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { NewPostScreen } from '../../../features/community/author-screens';
import { CommunityShell } from '../../../features/community/community-shell';

export const metadata: Metadata = { title: 'Write a story' };

export default function NewPostPage(): ReactElement {
  return <CommunityShell current="write"><NewPostScreen /></CommunityShell>;
}
