import type { ReactElement } from 'react';
import Link from 'next/link';
import { TravelerLinks } from './traveler-links';

export function SiteHeader(): ReactElement {
  return <header className="aero-header">
    <Link className="aero-wordmark" href="/" aria-label="aero home">aero<span>.</span></Link>
    <nav className="aero-nav" aria-label="Explore aero">
      <Link href="/flights">Flights</Link><Link href="/hotels">Hotels</Link>
      <Link href="/itineraries">Itineraries</Link><Link href="/posts">Community</Link>
    </nav>
    <TravelerLinks />
  </header>;
}

export function SiteFooter(): ReactElement {
  return <footer className="aero-footer">
    <Link className="aero-wordmark" href="/" aria-label="aero home">aero<span>.</span></Link>
    <p>Discover, book, and plan your next trip.</p>
    <nav aria-label="Footer"><Link href="/flights">Flights</Link><Link href="/hotels">Hotels</Link><Link href="/itineraries">Itineraries</Link></nav>
  </footer>;
}
