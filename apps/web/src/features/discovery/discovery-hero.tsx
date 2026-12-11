import { ArrowUpRight } from 'lucide-react';
import type { ReactElement } from 'react';
import { QuickFlightSearch } from './quick-flight-search';

export function DiscoveryHero(): ReactElement {
  return <section className="aero-hero" aria-labelledby="hero-title">
    <div className="aero-hero-inner">
      <p className="aero-hero-kicker" data-aero-hero-support>A world without boundaries</p>
      <div className="aero-hero-lettering">
      <h1 id="hero-title" tabIndex={-1}>
        <span className="aero-kinetic-line" data-aero-hero-line>
          <span data-aero-arrival-word>Beyond</span>{' '}
          <span data-aero-arrival-word>the</span>
        </span>
        <br />{' '}
        <span className="aero-kinetic-line" data-aero-hero-line>
          <span className="aero-hero-emphasis" data-aero-arrival-word>horizon.</span>
        </span>
      </h1>
      <svg className="aero-headline-orbit" viewBox="0 0 680 250" aria-hidden="true" fill="none">
        <defs>
          <linearGradient id="aero-headline-arc">
            <stop stopColor="#7caefc" stopOpacity="0" />
            <stop offset=".55" stopColor="#91b8ff" stopOpacity=".28" />
            <stop offset=".86" stopColor="#c9b8f3" stopOpacity=".72" />
            <stop offset="1" stopColor="#ffd5a2" />
          </linearGradient>
          <radialGradient id="aero-comet-light">
            <stop stopColor="#fff" />
            <stop offset=".24" stopColor="#fff0c9" />
            <stop offset=".55" stopColor="#ffad80" stopOpacity=".55" />
            <stop offset="1" stopColor="#ffad80" stopOpacity="0" />
          </radialGradient>
        </defs>
        <path data-aero-comet-path d="M 44,207 C 162,181 386,99 524,92 C 577,89 624,93 625,109" stroke="url(#aero-headline-arc)" strokeWidth="1.15" vectorEffect="non-scaling-stroke" />
        <circle cx="625" cy="109" r="12" fill="url(#aero-comet-light)" data-aero-comet />
      </svg>
      </div>
      <p className="aero-hero-summary" data-aero-hero-support>Discover the world, book your journey and make it uniquely yours.</p>
      <a className="aero-hero-discover" href="#editorial-title" data-aero-hero-support>Explore destinations <ArrowUpRight size={16} aria-hidden="true" /></a>
    </div>
    <div className="aero-search-wrap" id="travel-search" tabIndex={-1}><QuickFlightSearch /></div>
  </section>;
}
