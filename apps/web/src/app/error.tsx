'use client';

import type { ReactElement } from 'react';

export default function RouteError({ reset }: { reset: () => void }): ReactElement {
  return <main id="main" tabIndex={-1} className="domain-stack">
    <h1>Something went wrong</h1>
    <p role="alert">This page could not load. Try again to continue.</p>
    <button type="button" onClick={reset}>Try again</button>
  </main>;
}
