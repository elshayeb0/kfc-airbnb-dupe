'use client';

import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Map as MapLibre, NavigationControl, AttributionControl, LngLatBounds, setWorkerUrl, type StyleSpecification } from 'maplibre-gl';
import type { Feature, FeatureCollection, LineString, Point } from 'geojson';
import { aeroAtlasStyle, atlasDesktopQuery, atlasSources, atlasTileOrigin, type AtlasCityProperties } from '../../components/aero-atlas-style';
import atlasStyles from '../../components/aero-atlas.module.css';
import type { AtlasCity, Coordinates } from './journey-destinations';
import styles from './studio-workspace.module.css';
import 'maplibre-gl/dist/maplibre-gl.css';

function compactAtlasStyle(daybreak: boolean, points: FeatureCollection<Point, AtlasCityProperties>, route: FeatureCollection<LineString>): StyleSpecification {
  const colors = daybreak
    ? { land: '#e5edf8', water: '#9bc4e6', park: '#d9e4e4', building: '#d0dfea', roads: '#fbf8f5', ink: '#18314c', halo: '#edf4fb', marker: '#ae4e2b' }
    : { land: '#111d34', water: '#245589', park: '#1a3046', building: '#263b53', roads: '#69849d', ink: '#e4edf8', halo: '#14223b', marker: '#efa981' };
  return {
    version: 8,
    glyphs: atlasTileOrigin + '/fonts/{fontstack}/{range}.pbf',
    sources: atlasSources(points, route),
    layers: [
      { id: 'ground', type: 'background', paint: { 'background-color': colors.land } },
      { id: 'parks', source: 'base', 'source-layer': 'landcover', type: 'fill', paint: { 'fill-color': colors.park } },
      { id: 'water', source: 'base', 'source-layer': 'water', type: 'fill', paint: { 'fill-color': colors.water } },
      { id: 'buildings', source: 'base', 'source-layer': 'building', type: 'fill', minzoom: 13, paint: { 'fill-color': colors.building } },
      { id: 'boundaries', source: 'base', 'source-layer': 'boundary', type: 'line',
        filter: ['<=', ['to-number', ['get', 'admin_level'], 12], 4],
        paint: { 'line-color': colors.roads, 'line-opacity': .55, 'line-width': .65, 'line-dasharray': [3, 3] } },
      { id: 'roads', source: 'base', 'source-layer': 'transportation', type: 'line', minzoom: 5,
        paint: { 'line-color': colors.roads, 'line-opacity': .62, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, .3, 10, .65, 15, 2.2] } },
      { id: 'place-labels', source: 'base', 'source-layer': 'place', type: 'symbol',
        filter: ['match', ['get', 'class'], ['city', 'town', 'country'], true, false],
        layout: { 'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']], 'text-font': ['Noto Sans Regular'], 'text-size': 13 },
        paint: { 'text-color': colors.ink, 'text-halo-color': colors.halo, 'text-halo-width': 1.5 } },
      { id: 'journey-route', source: 'route', type: 'line',
        paint: { 'line-width': 2.5, 'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#ef8a6c', 1, '#1e92ff'] } },
      { id: 'journey-markers', source: 'cities', type: 'circle',
        paint: { 'circle-color': colors.marker, 'circle-radius': ['case', ['get', 'active'], 8, 5], 'circle-stroke-width': 2, 'circle-stroke-color': colors.halo } },
      { id: 'journey-labels', source: 'cities', type: 'symbol',
        layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 14, 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-allow-overlap': true },
        paint: { 'text-color': colors.ink, 'text-halo-color': colors.halo, 'text-halo-width': 2 } },
    ],
  };
}

function lineFeatures([from, to]: readonly [Coordinates, Coordinates]): Feature<LineString>[] {
  const longitudeGap = to[0] - from[0];
  const feature = (start: Coordinates, end: Coordinates): Feature<LineString> => ({
    type: 'Feature', geometry: { type: 'LineString', coordinates: [[...start], [...end]] }, properties: {},
  });
  if (Math.abs(longitudeGap) <= 180) return [feature(from, to)];
  const edge = longitudeGap < 0 ? 180 : -180;
  const corrected = to[0] + edge * 2;
  const latitude = from[1] + (to[1] - from[1]) * (edge - from[0]) / (corrected - from[0]);
  return [feature(from, [edge, latitude]), feature([-edge, latitude], to)];
}

interface FullMapProps {
  cities: readonly AtlasCity[];
  route: readonly (readonly [Coordinates, Coordinates])[];
  activeCity: string | undefined;
  daybreak: boolean;
  fallback: ReactNode;
}

export default function JourneyMapCanvas({ cities, route, activeCity, daybreak, fallback }: FullMapProps): ReactElement {
  const element = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibre | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!element.current) return;
    const points: Feature<Point, AtlasCityProperties>[] = cities.flatMap(city => city.center ? [{
      type: 'Feature', geometry: { type: 'Point', coordinates: [...city.center] },
      properties: { name: city.name, dayCount: city.days.length, active: city.id === activeCity },
    }] : []);
    const lines = route.flatMap(lineFeatures);
    const mapCenter = points.find(point => point.properties.active) ?? points[0];
    if (!mapCenter) return;
    let map: MapLibre;
    try {
      const makeStyle = window.matchMedia(atlasDesktopQuery).matches ? aeroAtlasStyle : compactAtlasStyle;
      setWorkerUrl(new URL('maplibre-gl/dist/maplibre-gl-worker.mjs', import.meta.url).toString());
      map = new MapLibre({
        container: element.current,
        style: makeStyle(daybreak, { type: 'FeatureCollection', features: points }, { type: 'FeatureCollection', features: lines }),
        center: [mapCenter.geometry.coordinates[0]!, mapCenter.geometry.coordinates[1]!],
        zoom: 11, attributionControl: false, pitchWithRotate: false, dragRotate: false,
        transformRequest: url => ({ url, credentials: 'same-origin', referrerPolicy: 'no-referrer' }),
      });
    } catch (cause: unknown) {
      // The local overview stays mounted even if the opt-in renderer cannot initialize.
      console.warn('Journey map could not initialize', { errorType: cause instanceof Error ? cause.name : 'Unknown' });
      const update = requestAnimationFrame(() => setState('failed'));
      return () => cancelAnimationFrame(update);
    }
    mapRef.current = map;
    const timer = window.setTimeout(() => setState('failed'), 12000);
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    map.addControl(new AttributionControl({ compact: true }), 'bottom-right');
    map.once('idle', () => { clearTimeout(timer); setState(current => current === 'failed' ? 'failed' : 'ready'); });
    map.on('error', () => setState('failed'));
    return () => {
      clearTimeout(timer);
      mapRef.current = null;
      map.remove();
    };
  }, [activeCity, attempt, cities, daybreak, route]);

  function reset(): void {
    const map = mapRef.current;
    const centers = cities.flatMap(city => city.center ? [city.center] : []);
    if (!map || !centers[0]) return;
    if (centers.length === 1) {
      map.jumpTo({ center: [...centers[0]], zoom: 11 });
      return;
    }
    const bounds = centers.reduce((value, center) => value.extend([...center]), new LngLatBounds());
    map.fitBounds(bounds, { maxZoom: 11, padding: 54, duration: 0 });
  }

  return <div className={`${styles.mapInteractive} ${atlasStyles.liveMap}`}>
    <div ref={element} role="region" aria-label="Interactive itinerary map" aria-hidden={state === 'failed' || undefined} inert={state === 'failed'}
      className={`${styles.mapViewport} ${atlasStyles.mapViewport}`} data-map-state={state} />
    {state === 'ready' && <button type="button" className={`${styles.mapReset} ${atlasStyles.resetMap}`} onClick={reset}>Journey overview</button>}
    {state === 'loading' && <div className={atlasStyles.livePending}>{fallback}</div>}
    {state === 'loading' && <p className={styles.mapMessage} role="status">Loading interactive map…</p>}
    {state === 'failed' && fallback}
    {state === 'failed' && <div className={styles.mapMessage}>
      <p role="status">Interactive maps are unavailable. The local overview is shown here.</p>
      <button type="button" onClick={() => { setState('loading'); setAttempt(value => value + 1); }}>Retry full map</button>
    </div>}
  </div>;
}
