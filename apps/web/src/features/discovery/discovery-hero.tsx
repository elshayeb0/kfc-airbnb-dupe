import type { ReactElement } from 'react';
import Link from 'next/link';
import GlobeEnhancement from './globe-enhancement';

export function DiscoveryHero(): ReactElement {
  return <section className="aero-hero" aria-labelledby="hero-title">
    <div className="aero-orbit" aria-hidden="true"><div className="aero-planet" /><GlobeEnhancement /></div>
    <div className="aero-hero-inner">
      <h1 id="hero-title">Where to<br /> next?</h1>
      <p>Find a flight or a place to stay, then make the trip your own.</p>
      <nav className="aero-trip-entry" aria-label="Start your search">
        <Link href="/flights"><span>Search flights</span><span aria-hidden="true">↗</span></Link>
        <Link href="/hotels"><span>Find a stay</span><span aria-hidden="true">↗</span></Link>
      </nav>
    </div>
  </section>;
}
