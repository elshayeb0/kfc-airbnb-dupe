import type { ReactElement } from 'react';
import Link from 'next/link';
import { AccountPanel } from '../features/foundation/account-panel';
import { ReferenceBrowser } from '../features/foundation/reference-browser';
import { QuickFlightSearch } from '../features/discovery/quick-flight-search';
import { DiscoveryHero } from '../features/discovery/discovery-hero';

export default function HomePage(): ReactElement {
  return <main id="main" className="aero-home" tabIndex={-1}>
    <DiscoveryHero />
    <div className="aero-search-wrap"><QuickFlightSearch /></div>
    <section className="aero-home-section" aria-labelledby="discover-title">
      <header className="aero-section-header"><h2 id="discover-title">Find your bearings.</h2>
        <p>Browse destinations and airports, start an itinerary, or see where other travelers have been.</p></header>
      <div className="foundation-grid">
        <ReferenceBrowser />
        <div className="aero-discovery-links">
          <Link href="/itineraries"><span>Itinerary planner</span><strong>Put your trip together.</strong><span aria-hidden="true">↗</span></Link>
          <Link href="/posts"><span>Travel stories</span><strong>See it through their eyes.</strong><span aria-hidden="true">↗</span></Link>
        </div>
      </div>
    </section>
    <section id="account" className="aero-home-section aero-home-account" aria-label="Your account"><AccountPanel /></section>
  </main>;
}
