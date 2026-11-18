import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { AdminNavLink } from '../moderation/admin-nav-link';

/** The page frame of the travel-story screens; it reuses the foundation header and footer styles. */
export function CommunityShell({ children }: { children: ReactNode }): ReactElement {
  return <>
    <header className="site-header">
      <Link className="wordmark" href="/" aria-label="Travel home"><span aria-hidden="true">↗</span> travel<span className="wordmark-dot">.</span></Link>
      <nav className="community-nav" aria-label="Stories">
        <Link href="/posts">Travel stories</Link>
        <Link href="/posts/new">Write a story</Link>
        <Link href="/posts/mine">My stories</Link>
        <AdminNavLink />
      </nav>
    </header>
    <main id="main" className="community-main" tabIndex={-1}>{children}</main>
    <footer><span className="wordmark">travel.</span><p>Stories from travellers, shared in plain text.</p><span>GIU · Software Project I</span></footer>
  </>;
}
