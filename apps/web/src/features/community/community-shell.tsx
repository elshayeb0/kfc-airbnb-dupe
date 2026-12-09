import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { AdminNavLink } from '../moderation/admin-nav-link';
import './community.css';

interface CommunityShellProps {
  children: ReactNode;
  current?: 'feed' | 'write' | 'mine' | 'read';
}

export function CommunityShell({ children, current }: CommunityShellProps): ReactElement {
  return <main id="main" data-aero-product-journey="" className={current === undefined ? 'community-main' : 'community-main aero-community'} tabIndex={-1}>
    <nav className="community-nav" aria-label="Stories">
      <Link href="/posts" aria-current={current === 'feed' ? 'page' : undefined}>Travel stories</Link>
      <Link href="/posts/new" aria-current={current === 'write' ? 'page' : undefined}>Write a story</Link>
      <Link href="/posts/mine" aria-current={current === 'mine' ? 'page' : undefined}>My stories</Link>
      <AdminNavLink />
    </nav>
    {children}
  </main>;
}
