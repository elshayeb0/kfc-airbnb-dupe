'use client';

import { Menu, Search, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react';
import { TravelerLinks } from './traveler-links';
import { AppearanceControl } from './appearance-control';

const destinations = [
  { href: '/flights', label: 'Flights' },
  { href: '/hotels', label: 'Hotels' },
  { href: '/itineraries', label: 'Itineraries' },
  { href: '/posts', label: 'Community' },
] as const;

export function SiteNavigation(): ReactElement {
  const pathname: string = usePathname();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  function closeOnEscape(event: KeyboardEvent<HTMLElement>): void {
    if (event.key !== 'Escape' || !open) return;
    setOpen(false);
    trigger.current?.focus();
  }

  function closeOnLink(event: MouseEvent<HTMLDivElement>): void {
    if (event.target instanceof Element && event.target.closest('a')) setOpen(false);
  }

  return <header className="aero-header" onKeyDown={closeOnEscape}>
    <Link className="aero-wordmark" href="/" aria-label="aero home" onClick={() => setOpen(false)}>aero<span>.</span></Link>
    <button ref={trigger} className="aero-menu-toggle" type="button"
      aria-label={open ? 'Close menu' : 'Open menu'}
      aria-expanded={open} aria-controls="aero-site-navigation"
      onClick={() => setOpen(value => !value)}>
      {open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
    </button>
    <div id="aero-site-navigation" className="aero-navigation" data-open={open} onClick={closeOnLink}>
      <nav className="aero-nav" aria-label="Explore aero">
        {destinations.map(({ href, label }) => {
          const current: boolean = pathname === href || pathname.startsWith(href + '/')
            || (href === '/posts' && /^\/(tags|authors)\//.test(pathname));
          return <Link key={href} href={href} aria-current={pathname === href ? 'page' : current ? 'true' : undefined}>{label}</Link>;
        })}
      </nav>
      <div className="aero-header-actions">
        <Link className="aero-search-link" href="/#travel-search" aria-label="Find travel">
          <Search size={17} aria-hidden="true" />
        </Link>
        <AppearanceControl />
        <TravelerLinks />
      </div>
    </div>
  </header>;
}
