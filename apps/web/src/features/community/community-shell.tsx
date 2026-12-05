import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { AdminNavLink } from '../moderation/admin-nav-link';

export function CommunityShell({ children }: { children: ReactNode }): ReactElement {
  return <main id="main" className="community-main" tabIndex={-1}>
    <nav className="community-nav" aria-label="Stories">
      <Link href="/posts">Travel stories</Link><Link href="/posts/new">Write a story</Link>
      <Link href="/posts/mine">My stories</Link><AdminNavLink />
    </nav>
    {children}
  </main>;
}
