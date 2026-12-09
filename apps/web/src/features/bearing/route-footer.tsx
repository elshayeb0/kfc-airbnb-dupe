'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { ArrowUp } from 'lucide-react';
import { BearingInstrument } from './bearing-instrument';
import { bearings } from './bearing-directions';

const companyInfo = [
  { title: 'About us', copy: 'aero is a travel discovery and planning platform designed to connect every part of your journey.' },
  { title: 'Our vision', copy: 'Make discovering, planning and experiencing the world feel like one seamless journey.' },
] as const;

function CompanyInformation(): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const content = selected === null ? null : companyInfo[selected];
  useLayoutEffect(() => {
    if (selected !== null && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [selected]);
  return <section className="bearing-company" aria-label="Company">
    <h3>Company</h3>
    {companyInfo.map((entry, index) => <button key={entry.title} type="button" className="bearing-company-link"
      aria-haspopup="dialog" onClick={event => { opener.current = event.currentTarget; setSelected(index); }}>{entry.title}</button>)}
    <dialog ref={dialog} className="bearing-company-dialog" aria-labelledby="bearing-company-title"
      onClose={() => { setSelected(null); opener.current?.focus(); }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) event.currentTarget.close();
      }}>
      <div className="bearing-dialog-heading"><span>aero.</span><button type="button" aria-label="Close company information"
        onClick={() => dialog.current?.close()}>×</button></div>
      <h2 id="bearing-company-title">{content?.title}</h2><p className="bearing-dialog-copy">{content?.copy}</p>
    </dialog>
  </section>;
}

function SocialPlaceholders(): ReactElement {
  return <div className="bearing-socials" role="group" aria-label="Planned social channels">
    <span className="bearing-social" role="img" aria-label="Instagram — not yet available" title="Instagram — coming soon">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r=".8" fill="currentColor" stroke="none" /></svg>
    </span>
    <span className="bearing-social" role="img" aria-label="LinkedIn — not yet available" title="LinkedIn — coming soon">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M7.5 10v7M11.5 17v-7 M11.5 13c0-4 6-4 6 0v4" /><circle cx="7.5" cy="7" r="1" fill="currentColor" stroke="none" /></svg>
    </span>
    <span className="bearing-social" role="img" aria-label="YouTube — not yet available" title="YouTube — coming soon">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="4" /><path d="m10 9 6 3-6 3z" fill="currentColor" stroke="none" /></svg>
    </span>
  </div>;
}

function IntegratedBearing({ credits }: { credits: ReactNode }): ReactElement {
  const [active, setActive] = useState(0);
  const route = bearings[active] ?? bearings[0]!;
  return <footer className="aero-footer aero-footer-editorial aero-integrated-bearing"
    style={{ '--bearing-accent': route.color } as CSSProperties}>
    <div className="aero-footer-intro">
      <span className="bearing-eyebrow">The final bearing</span>
      <h2 id="final-bearing-title" tabIndex={-1}>The world <em>awaits.</em></h2>
      <p className="bearing-farewell">Every ending is another beginning. Find your next direction with aero.</p>
    </div>
    <BearingInstrument active={active} onSelect={setActive} />
    <div className="aero-footer-grid">
      <nav aria-label="Explore"><h3>Explore</h3>{bearings.slice(0, 3).map(item => <Link key={item.href} href={item.href}>{item.name}</Link>)}</nav>
      <nav aria-label="Your aero"><h3>Your aero</h3>{bearings.slice(3).map(item => <Link key={item.href} href={item.href}>{item.name}</Link>)}</nav>
      <CompanyInformation />
      <div className="aero-footer-brand">
        <Link className="aero-wordmark" href="/" aria-label="aero home">aero<span>.</span></Link>
        <div className="bearing-brand-identity"><p className="bearing-brand-tagline">Made for the curious.</p><SocialPlaceholders /></div>
      </div>
    </div>
    <div className="aero-footer-bottom"><span>© 2026 aero.</span>{credits}
      <a className="aero-back-to-top" href="#hero-title">Back to top <ArrowUp size={16} aria-hidden="true" /></a>
    </div>
  </footer>;
}

/** The bearing and its credits belong to the homepage. */
export function RouteFooter({ credits }: { credits: ReactNode }): ReactElement | null {
  const pathname = usePathname();
  return pathname === '/' ? <IntegratedBearing credits={credits} /> : null;
}
