import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';

/** The page frame of the travel-story screens; it reuses the foundation header and footer styles. */
export function CommunityShell({ children }: { children: ReactNode }): ReactElement {
  return <>
    <header className="site-header">
      <Link className="wordmark" href="/" aria-label="Travel home"><span aria-hidden="true">↗</span> travel<span className="wordmark-dot">.</span></Link>
      <Link className="environment-label" href="/posts">Travel stories</Link>
    </header>
    <main id="main" className="community-main">{children}</main>
    <footer><span className="wordmark">travel.</span><p>Stories from travellers, shared in plain text.</p><span>GIU · Software Project I</span></footer>
  </>;
}
