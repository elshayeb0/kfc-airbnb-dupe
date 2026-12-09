import Link from 'next/link';
import type { ReactElement } from 'react';

export default function NotFound(): ReactElement {
  return <main id="main" className="community-main domain-stack" tabIndex={-1}>
    <section className="panel aero-missing-page" aria-labelledby="not-found-title">
      <h1 id="not-found-title">Page unavailable</h1>
      <p className="muted">Check the address or return to aero to keep exploring.</p>
      <Link className="button-link" href="/">Back to aero</Link>
    </section>
  </main>;
}
