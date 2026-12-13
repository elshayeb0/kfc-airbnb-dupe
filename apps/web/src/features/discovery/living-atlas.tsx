'use client';

import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(useGSAP, ScrollTrigger);

interface AtlasDay {
  readonly name: string;
  readonly marker: string;
  readonly title: string;
  readonly image: string;
  readonly width: number;
  readonly height: number;
  readonly activities: readonly string[];
  readonly x: number;
  readonly y: number;
}

// A sample itinerary, not a saved trip or a navigable road route.
// Positions use the same 600 × 480 coordinate system as the local Cairo assets.
const days: readonly AtlasDay[] = [
  {
    name: 'Old Cairo', marker: 'Old Cairo', title: 'A city of centuries.',
    image: '/art/journey/cairo-old-city.webp', width: 720, height: 480,
    activities: ['Walk the lanes around Khan el-Khalili', 'End the afternoon at Al-Azhar Park'],
    x: 303.52941176470694, y: 227.0769230769251,
  },
  {
    name: 'Giza', marker: 'Giza', title: 'Beyond time.',
    image: '/art/journey/cairo-giza.webp', width: 1536, height: 1024,
    activities: ['Spend the morning on the Giza Plateau', 'Explore the Grand Egyptian Museum'],
    x: 77.64705882353026, y: 352.61538461538925,
  },
  {
    name: 'Along the Nile', marker: 'Zamalek', title: 'Follow the river.',
    image: '/art/journey/cairo-nile.webp', width: 720, height: 480,
    activities: ['Walk through Zamalek', 'Close the trip with a felucca ride'],
    x: 232.9411764705908, y: 203.07692307692858,
  },
];

const connections: readonly string[] = days.slice(1).map((day, index) => {
  const previous = days[index]!;
  return `M${previous.x} ${previous.y} L${day.x} ${day.y}`;
});

export function LivingAtlas(): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number>(0);
  const day = days[active]!;

  // Fit the shared light field to the two chapters, not to a viewport screenshot.
  useEffect(() => {
    const atlas = root.current;
    const home = document.querySelector<HTMLElement>('.aero-home');
    const stage = home?.querySelector<HTMLElement>('.aero-discovery-stage');
    const atmosphere = home?.querySelector<HTMLElement>('.aero-atlas-atmosphere');
    if (!atlas || !home || !stage || !atmosphere) return;

    let frame: number | null = null;
    const measure = (): void => {
      frame = null;
      const origin = home.getBoundingClientRect().top;
      const top = Math.max(0, stage.getBoundingClientRect().bottom - origin - window.innerHeight * .55);
      const bottom = atlas.getBoundingClientRect().bottom - origin + window.innerHeight * .33;
      atmosphere.style.top = `${top}px`;
      atmosphere.style.height = `${Math.max(0, bottom - top)}px`;
    };
    const schedule = (): void => {
      if (frame === null) frame = window.requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(home);
    observer.observe(stage);
    observer.observe(atlas);
    window.addEventListener('resize', schedule);
    measure();

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      if (frame !== null) window.cancelAnimationFrame(frame);
      atmosphere.style.removeProperty('top');
      atmosphere.style.removeProperty('height');
    };
  }, []);

  // CSS consumes the playheads; GSAP alone owns their scroll interpolation.
  useGSAP(() => {
    const atlas = root.current;
    if (!atlas) return;
    const media = gsap.matchMedia();
    media.add('(min-width: 901px) and (prefers-reduced-motion: no-preference) and (forced-colors: none)', () => {
      const entrance = gsap.timeline({
        scrollTrigger: {
          id: 'aero-living-atlas-entrance',
          trigger: atlas,
          start: 'top 94%',
          end: 'top 12%',
          scrub: .32,
          invalidateOnRefresh: true,
        },
      });
      entrance.fromTo(atlas, { '--aero-atlas-text': 0 }, {
        '--aero-atlas-text': 1, duration: .72, ease: 'power2.out',
      }, 0);
      entrance.fromTo(atlas, { '--aero-atlas-scene': 0 }, {
        '--aero-atlas-scene': 1, duration: .86, ease: 'power2.out',
      }, .14);
    }, atlas);
    return () => media.revert();
  }, { scope: root });

  return <div ref={root} className="aero-living-atlas" data-living-atlas data-active-day={active}
    style={{ '--aero-atlas-progress': active / (days.length - 1) } as CSSProperties}>
    <p className="atlas-kicker">Itinerary planning</p>
    <header className="atlas-heading">
      <h2 id="journey-title" tabIndex={-1}>
        <span style={{ '--delay': 0 } as CSSProperties}>Make</span>{' '}
        <span style={{ '--delay': .10 } as CSSProperties}>the</span>{' '}
        <span style={{ '--delay': .20 } as CSSProperties}>journey</span>{' '}
        <em style={{ '--delay': .30 } as CSSProperties}>yours.</em>
      </h2>
    </header>

    <div className="atlas-scene">
      <div className="atlas-film" aria-hidden="true">
        {days.map((item, index) => <Image key={item.name} src={item.image} alt=""
          width={item.width} height={item.height} unoptimized draggable={false}
          data-film={index} className={index === active ? 'is-active' : ''} />)}
      </div>

      <div className="atlas-editorial" id="atlas-day-details" aria-live="polite" aria-atomic="true">
        <div className="atlas-label">DAY 0{active + 1} / {day.name.toUpperCase()}</div>
        <h3 className="atlas-title">{day.title}</h3>
        <ul className="atlas-activities">{day.activities.map(activity => <li key={activity}>{activity}</li>)}</ul>
      </div>

      <div className="atlas-map" role="group" aria-label="Sample Cairo itinerary map">
        <div className="atlas-map-art" aria-hidden="true">
          <Image className="atlas-streets" src="/art/atlas/cairo-streets.svg" width={600} height={480} unoptimized alt="" />
          <Image className="atlas-river" src="/art/atlas/cairo-nile.svg" width={600} height={480} unoptimized alt="" />
        </div>
        <svg className="atlas-routes" viewBox="0 0 600 480" aria-hidden="true">
          {connections.map(path => <path key={path} d={path} className="atlas-base-route" pathLength={1} />)}
          {connections.map((path, index) => <path key={path} d={path} pathLength={1}
            className={`atlas-active-route${active > index ? ' is-active' : ''}`} />)}
          <text x={270} y={358} className="atlas-river-label">NILE</text>
        </svg>
        {days.map((item, index) => <button key={item.name} type="button" className="atlas-marker"
          data-day={index} aria-pressed={index === active} aria-controls="atlas-day-details"
          aria-label={`Day ${index + 1}: ${item.name}`}
          style={{ left: `${item.x / 6}%`, top: `${item.y / 4.8}%` }}
          onClick={() => setActive(index)}>
          <span className="atlas-marker-number" aria-hidden="true">0{index + 1}</span>
          <span className="atlas-marker-name" aria-hidden="true">{item.marker}</span>
        </button>)}
        <div className="atlas-map-meta"><span>30° N / 31° E</span><strong>CAIRO, EGYPT</strong></div>
        <div className="atlas-map-credit">Schematic connections ·{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
        </div>
      </div>
    </div>

    <div className="atlas-timeline" role="group" aria-label="Sample itinerary days">
      {days.map((item, index) => <button key={item.name} type="button" className="atlas-day"
        data-day={index} aria-pressed={index === active} aria-controls="atlas-day-details"
        onClick={() => setActive(index)}>
        <span className="atlas-node" aria-hidden="true" />
        <span className="atlas-index">DAY 0{index + 1}</span>
        <strong>{item.name}</strong>
      </button>)}
    </div>

    <div className="atlas-actions">
      <Link className="atlas-primary" href="/itineraries/mine">Create your own journey <ArrowUpRight size={16} aria-hidden="true" /></Link>
      <Link className="atlas-secondary" href="/itineraries">Explore public itineraries <ArrowUpRight size={14} aria-hidden="true" /></Link>
    </div>
    <p className="atlas-credit">A long weekend in Cairo · Sample itinerary · Generated illustrations</p>
  </div>;
}
