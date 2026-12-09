'use client';

import { ArrowUpRight, MapPin, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import atlasStyles from '../../components/aero-atlas.module.css';
import { type AtlasCity, type Coordinates, type JourneyTheme } from './journey-destinations';
import styles from './studio-workspace.module.css';

const FullMap = lazy(async () => {
  try {
    return await import('./journey-map-canvas');
  } catch (cause: unknown) {
    console.warn('Journey map could not load', { errorType: cause instanceof Error ? cause.name : 'Unknown' });
    return { default: ({ fallback }: { fallback: ReactNode }) => <>
      <p role="status">Interactive maps are unavailable. The local overview is shown here.</p>{fallback}
    </> };
  }
});

type PlottedCity = AtlasCity & { center: Coordinates };
type Point = readonly [x: number, y: number];

interface AtlasProps {
  cities: readonly AtlasCity[];
  route: readonly (readonly [Coordinates, Coordinates])[];
  activeCity: string | undefined;
  theme: JourneyTheme;
}

type AtlasArtworkProps = Omit<AtlasProps, 'theme'>;

function plotted(city: AtlasCity): city is PlottedCity {
  return city.center !== null;
}

function cairoOverview(cities: readonly AtlasCity[]): boolean {
  return cities.filter(plotted).length === 1 && cities.some(city => city.id === 'cairo' && plotted(city));
}

function project([longitude, latitude]: Coordinates, cairo: boolean): Point {
  return cairo
    ? [600 * (longitude - 31.09) / .34, 480 * (30.17 - latitude) / .26]
    : [600 * (longitude + 180) / 360, 90 + 300 * (90 - latitude) / 180];
}

function rounded([x, y]: Point): Point {
  return [Math.round(x), Math.round(y)];
}

function coordinateLabel([longitude, latitude]: Coordinates): string {
  return `≈ ${Math.abs(latitude).toFixed(2)}° ${latitude < 0 ? 'S' : 'N'} · ${Math.abs(longitude).toFixed(2)}° ${longitude < 0 ? 'W' : 'E'}`;
}

function AtlasArtwork({ cities, route, activeCity, className }: AtlasArtworkProps & { className: string | undefined }): ReactElement {
  const markers = cities.filter(plotted);
  const cairo = cairoOverview(markers);
  const regions = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' }).format(markers.map(city => city.name));
  return <svg className={`${styles.atlasGraphic} ${className ?? ''}`} data-cairo={cairo} width="600" height="480" viewBox="0 0 600 480" role="img"
    aria-label={regions ? `Geographical overview of ${regions}` : 'Geographical overview'}>
    {cairo ? <>
      <g className={atlasStyles.narrowCairo}>
        <foreignObject width="600" height="480" aria-hidden="true">
          <div className={atlasStyles.compactTexture}>
            <div className={`${styles.atlasStreets} ${atlasStyles.compactRoads}`} />
            <div className={`${styles.atlasRiver} ${atlasStyles.compactNile}`} />
          </div>
        </foreignObject>
        <text x="238" y="373" className={styles.riverLabel}>Nile</text>
      </g>
      <g className={atlasStyles.desktopCairo}>
        <foreignObject width="600" height="480" aria-hidden="true">
          <div className={atlasStyles.cairoTexture}>
            <div className={atlasStyles.cairoRoads} />
            <div className={atlasStyles.cairoNile} />
            <div className={atlasStyles.cairoLights} />
          </div>
        </foreignObject>
        <text className={atlasStyles.riverLabel} x="218" y="206" textAnchor="end">Nile</text>
      </g>
    </> : <image href="/art/atlas/world-land.svg" y="90" width="600" height="300" />}
    {!cairo && route.map(([from, to], index) => {
      const [x1, y1] = project(from, false); const [x2, y2] = project(to, false);
      if (Math.abs(x2 - x1) > 300) {
        const direction = x2 > x1 ? -600 : 600;
        return <path key={index} className={styles.atlasRoute} d={`M${x1} ${y1}L${x2 + direction} ${y2} M${x1 - direction} ${y1}L${x2} ${y2}`} />;
      }
      return <path key={index} className={styles.atlasRoute} d={`M${x1} ${y1}L${x2} ${y2}`} />;
    })}
    {markers.map(city => {
      const [x, y] = rounded(project(city.center, cairo));
      const active = city.id === activeCity;
      const label = city.days.length === 1 ? String(city.days[0]).padStart(2, '0') : String(city.days.length);
      if (cairo) return <g className={styles.atlasMarker} key={city.id} data-active={active} transform={`translate(${x} ${y})`}>
        <title>{city.name} · {city.days.length === 1 ? `Day ${city.days[0]}` : `${city.days.length} days`}</title>
        <g className={atlasStyles.narrowCairo}>
          <circle r="28" className={styles.markerAura} />
          <circle r="18" className={styles.markerCore} />
          <text className={styles.markerNumber} textAnchor="middle" dy=".32em" fontSize="13">{label}</text>
          {active && <text className={styles.markerName} x="36" y="5">{city.name}</text>}
        </g>
        <g className={atlasStyles.desktopCairo}>
          {active && <><circle r="24" className={atlasStyles.markerAura} /><circle r="21" className={atlasStyles.markerRim} /></>}
          <circle r="15" className={atlasStyles.markerCore} />
          <text className={atlasStyles.markerNumber} textAnchor="middle" dy=".32em">{label}</text>
          {active && <>
            <path className={atlasStyles.markerLeader} d="M23 0h7" />
            <text className={atlasStyles.markerName} x="34" y="-1">{city.name}</text>
            <text className={atlasStyles.coordinate} x="34" y="14">{coordinateLabel(city.center)}</text>
          </>}
        </g>
      </g>;
      return <g className={styles.atlasMarker} key={city.id} data-active={active} transform={`translate(${x} ${y})`}>
        <title>{city.name} · {city.days.length === 1 ? `Day ${city.days[0]}` : `${city.days.length} days`}</title>
        <circle r="15" className={styles.markerAura} />
        <circle r="9" className={styles.markerCore} />
        <text className={styles.markerNumber} textAnchor="middle" dy=".32em" fontSize="8">{label}</text>
        {active && <text className={styles.markerName} x="17" y="5">{city.name}</text>}
      </g>;
    })}
  </svg>;
}

function NaturalEarthCredit(): ReactElement {
  return <a href="https://www.naturalearthdata.com/about/terms-of-use/" target="_blank" rel="noreferrer">Natural Earth</a>;
}

function CairoCredit(): ReactElement {
  return <>
    <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
    <span className={atlasStyles.desktopCredit}> · <NaturalEarthCredit /></span>
  </>;
}

function LocalMapOverview({ cities, route, activeCity }: AtlasArtworkProps): ReactElement {
  return <div className={`${styles.mapFallback} ${atlasStyles.localOverview}`}>
    <AtlasArtwork cities={cities} route={route} activeCity={activeCity} className={atlasStyles.overviewArtwork} />
    <div className={`${styles.mapFallbackCredit} ${atlasStyles.overviewCredit}`}>{cairoOverview(cities) ? <CairoCredit /> : <NaturalEarthCredit />}</div>
  </div>;
}

function MapDialog({ cities, route, activeCity, theme, close }: AtlasProps & { close: () => void }): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const daybreak = theme === 'daybreak' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches);
  const fallback = <LocalMapOverview cities={cities} route={route} activeCity={activeCity} />;
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  return <dialog className={`${styles.mapDialog} ${atlasStyles.atlasPalette} ${atlasStyles.expandedMap}`} data-atlas-theme={theme}
    ref={dialog} aria-labelledby="journey-map-title" onClose={close}>
    <div className={`${styles.mapDialogHeader} ${atlasStyles.atlasHeading}`}>
      <div><h2 id="journey-map-title">Journey map</h2><p>City overview · connections are schematic</p></div>
      <button type="button" className={styles.mapClose} onClick={() => dialog.current?.close()} aria-label="Close full map"><X size={20} aria-hidden="true" /></button>
    </div>
    <Suspense fallback={<>
      <div className={`${styles.mapInteractive} ${atlasStyles.liveMap} ${atlasStyles.chunkPending}`}>
        <div className={styles.mapViewport} aria-hidden="true" />
        {fallback}
        <p className={styles.mapMessage} role="status">Loading interactive map…</p>
      </div>
      <p className={`${styles.mapMessage} ${atlasStyles.chunkMessage}`} role="status">Loading interactive map…</p>
    </>}>
      <FullMap cities={cities} activeCity={activeCity} route={route} daybreak={daybreak} fallback={fallback} />
    </Suspense>
  </dialog>;
}

export function JourneyAtlas({ cities, route, activeCity, theme }: AtlasProps): ReactElement {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = cities.find(city => city.id === activeCity);
  const missing = cities.filter(city => !city.center);
  const mapped = cities.some(plotted);
  const cairo = cairoOverview(cities);

  function close(): void {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  return <section className={`${styles.atlas} ${atlasStyles.atlasPalette}`} data-atlas-theme={theme} data-cairo={cairo} aria-labelledby="journey-atlas">
    <div className={`${styles.atlasTop} ${atlasStyles.atlasHeading}`}>
      <div>
        <h2 id="journey-atlas">Journey atlas</h2>
        {active && <p><MapPin size={13} aria-hidden="true" />{active.name} · {active.days.length} {active.days.length === 1 ? 'day' : 'days'}</p>}
      </div>
      {mapped && <button ref={trigger} className={`${styles.atlasOpen} ${atlasStyles.openMap}`} type="button" aria-haspopup="dialog" aria-describedby="journey-map-privacy"
        onClick={() => setOpen(true)}>Open full map <ArrowUpRight size={15} aria-hidden="true" /></button>}
    </div>
    <p id="journey-map-privacy" className="sr-only">The interactive map loads external tiles for the area you view.</p>
    <AtlasArtwork cities={cities} route={route} activeCity={activeCity} className={atlasStyles.embeddedCairo} />
    <div className={`${styles.atlasFoot} ${atlasStyles.embeddedCredit}`}>
      {!mapped && <p>{cities.length ? 'Map locations are unavailable for these cities.' : 'Add a day to see its city on the atlas.'}</p>}
      {mapped && <p>
        {cairo ? <><span className={atlasStyles.narrowCredit}>City overview · </span><CairoCredit /></>
          : <>{route.length ? 'Schematic connections · ' : 'City overview · '}<NaturalEarthCredit /></>}
      </p>}
      {mapped && cities.length > 1 && <p>{cities.map(city => `${city.name} (${city.days.length})`).join(' · ')}</p>}
      {mapped && missing.length > 0 && <p>No map location for {missing.map(city => city.name).join(', ')}.</p>}
    </div>
    {open && <MapDialog cities={cities} route={route} activeCity={activeCity} theme={theme} close={close} />}
  </section>;
}
