import type { ReactElement } from 'react';

export default function Loading(): ReactElement {
  return <main id="main" tabIndex={-1} className="domain-stack"><p className="loading-indicator" role="status">Loading…</p></main>;
}
