import type { ReactElement } from 'react';
import './discovery-experience.css';
import './living-atlas.css';
import './story-constellation.css';
import './departure-preparation.css';
import { ArrowDown } from 'lucide-react';
import { DeparturePreparation } from '../features/departure/departure-preparation';
import { HomeChoreography } from '../features/discovery/home-choreography';
import { DestinationCarousel } from '../features/discovery/destination-carousel';
import { DiscoveryHero } from '../features/discovery/discovery-hero';
import GlobeEnhancement from '../features/discovery/globe-enhancement';
import { HomeStories } from '../features/discovery/home-stories';
import { LivingAtlas } from '../features/discovery/living-atlas';

export default function HomePage(): ReactElement {
  return <main id="main" className="aero-home" tabIndex={-1}>
    <HomeChoreography />
    <div className="aero-atlas-atmosphere" aria-hidden="true" />
    <nav className="aero-chapter-nav" aria-label="Homepage chapters">
      <a href="#hero-title" aria-label="Arrival" title="Arrival" aria-current="location"><span aria-hidden="true">01</span></a>
      <a href="#editorial-title" aria-label="Destinations" title="Destinations"><span aria-hidden="true">02</span></a>
      <a href="#journey-title" aria-label="Itinerary planning" title="Itinerary planning"><span aria-hidden="true">03</span></a>
      <a href="#stories-title" aria-label="Community stories" title="Community stories"><span aria-hidden="true">04</span></a>
      <a href="#discover-title" aria-label="Departure preparation" title="Departure preparation"><span aria-hidden="true">05</span></a>
      <a href="#final-bearing-title" aria-label="Final bearing" title="Final bearing"><span aria-hidden="true">06</span></a>
    </nav>
    <div className="aero-discovery-stage">
      <div className="aero-stage-scene" aria-hidden="true">
        <div className="aero-stage-horizon" />
        <div className="aero-stage-sky" />
        <div className="aero-orbit">
          <div className="aero-orbit-light aero-orbit-glow" />
          <div className="aero-planet" />
          <GlobeEnhancement />
          <div className="aero-orbit-light aero-orbit-flare" />
        </div>
      </div>
    <DiscoveryHero />

    <div className="aero-stage-passage">
      <svg
        aria-hidden="true"
        className="aero-passage-ribbon"
        viewBox="0 0 1200 120"
        preserveAspectRatio="none"
        fill="none"
      >
        <defs>
          <linearGradient id="aero-ribbon">
            <stop offset="0%" stopColor="var(--aero-horizon-3)" stopOpacity="0" />
            <stop offset="28%" stopColor="var(--aero-horizon-3)" />
            <stop offset="52%" stopColor="var(--aero-horizon-4)" />
            <stop offset="76%" stopColor="var(--aero-opal-3)" />
            <stop offset="100%" stopColor="var(--aero-horizon-2)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path
          d="M-50 35 C250 -40 430 155 740 80 S1100 -20 1250 35"
          stroke="url(#aero-ribbon)"
          strokeWidth="1.4"
          vectorEffect="non-scaling-stroke"
        />
        <path
          d="M-50 35 C250 -40 430 155 740 80 S1100 -20 1250 35"
          stroke="url(#aero-ribbon)"
          strokeWidth="10"
          opacity=".22"
          className="aero-ribbon-bloom"
        />
      </svg>

      <a className="aero-explore-cue" href="#editorial-title">
        Scroll to explore
        <ArrowDown size={16} aria-hidden="true" />
      </a>
    </div>

    <section className="aero-editorial" aria-labelledby="editorial-title">
      <DestinationCarousel heading={<div className="aero-editorial-heading">
          <span className="aero-desktop-chapter">Destinations</span>
          <h2 id="editorial-title" tabIndex={-1}>
            <span data-aero-discovery-word>The</span>{' '}
            <span data-aero-discovery-word>world</span>{' '}
            <span data-aero-discovery-word>is</span>
            <br />{' '}
            <span data-aero-discovery-word>yours</span>{' '}
            <span data-aero-discovery-word>to</span>{' '}
            <em data-aero-discovery-word>explore.</em>
          </h2>
      </div>} />
    </section>

    </div>

    <section className="aero-journey" aria-labelledby="journey-title">
      <div className="aero-journey-inner">
        <LivingAtlas />

        <HomeStories />
      </div>
    </section>

    <DeparturePreparation />
  </main>;
}
