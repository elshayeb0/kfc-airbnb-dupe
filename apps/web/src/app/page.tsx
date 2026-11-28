import type { ReactElement } from 'react';
import Link from 'next/link';
import { AccountPanel } from '../features/foundation/account-panel';
import { ReferenceBrowser } from '../features/foundation/reference-browser';

export default function HomePage(): ReactElement {
  return <>
    <header className="site-header"><Link className="wordmark" href="/" aria-label="Travel home"><span aria-hidden="true">↗</span> travel<span className="wordmark-dot">.</span></Link><span className="environment-label">Team foundation</span></header>
    <main id="main">
      <section className="hero" aria-labelledby="hero-title"><p className="eyebrow">A little curiosity goes a long way</p><h1 id="hero-title">Every great journey<br />starts somewhere.</h1><p>Explore our starting points. Make yourself at home.</p><Link className="hero-link" href="/posts">Travel stories <span aria-hidden="true">→</span></Link><span className="hero-orbit" aria-hidden="true">✳</span></section>
      <div className="foundation-grid"><ReferenceBrowser /><AccountPanel /></div>
    </main>
    <footer><span className="wordmark">travel.</span><p>A working foundation for the journey ahead. Booking and itinerary experiences are still to come.</p><span>GIU · Software Project I</span></footer>
  </>;
}
