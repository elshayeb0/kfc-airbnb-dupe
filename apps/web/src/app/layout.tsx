import type { Metadata } from 'next';
import type { ReactElement, ReactNode } from 'react';
import { SiteFooter, SiteHeader } from '../components/site-shell';
import { AeroCursor } from '../components/aero-cursor';
import { AppearanceController } from '../components/appearance-control';
import { appearanceBootstrap } from '../lib/appearance';
import '@fontsource-variable/manrope/wght.css';
import '@fontsource/instrument-serif/latin-400.css';
import '@fontsource/instrument-serif/latin-400-italic.css';
import './globals.css';
import './home-hero.css';
import './integrated-bearing.css';

export const metadata: Metadata = {
  title: { default: 'aero | Travel discovery and booking', template: '%s | aero' },
  description: 'Discover destinations, search flights and hotels, plan your itinerary, and read stories from travelers.',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>): ReactElement {
  return <html lang="en" suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{ __html: appearanceBootstrap }} /></head>
    <body><AppearanceController /><a className="skip-link" href="#main">Skip to content</a>
    <SiteHeader />{children}<SiteFooter />
    <AeroCursor />
  </body></html>;
}
