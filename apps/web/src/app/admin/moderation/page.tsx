import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { CommunityShell } from '../../../features/community/community-shell';
import { ReportQueueScreen } from '../../../features/moderation/moderation-screens';

export const metadata: Metadata = { title: 'Moderation' };

export default function ModerationPage(): ReactElement {
  return <CommunityShell hideNavigation><ReportQueueScreen /></CommunityShell>;
}
