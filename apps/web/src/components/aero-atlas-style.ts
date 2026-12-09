import type { FeatureCollection, LineString, Point } from 'geojson';
import type { LineLayerSpecification, StyleSpecification, SymbolLayerSpecification } from 'maplibre-gl';

export interface AtlasCityProperties {
  name: string;
  dayCount: number;
  active: boolean;
}

interface AtlasPalette {
  land: string;
  sand: string;
  green: string;
  urban: string;
  building: string;
  water: string;
  river: string;
  boundary: string;
  localRoad: string;
  regionalRoad: string;
  highway: string;
  ink: string;
  secondaryInk: string;
  halo: string;
  marker: string;
  inactiveMarker: string;
}

const dusk: AtlasPalette = {
  land: '#16233b', sand: '#232b41', green: '#223746', urban: '#23314a', building: '#31415a',
  water: '#274661', river: '#5885ae', boundary: '#859ab8',
  localRoad: '#7890ad', regionalRoad: '#8fabc7', highway: '#b6a69d',
  ink: '#f0f4fb', secondaryInk: '#aebfd4', halo: '#14223a', marker: '#ffc29d', inactiveMarker: '#9fc7eb',
};

const daybreak: AtlasPalette = {
  land: '#ecf1f9', sand: '#f0eae5', green: '#dbe9e7', urban: '#e3e9f2', building: '#c3d0e0',
  water: '#bad8ee', river: '#6f9dbd', boundary: '#6481a0',
  localRoad: '#6786a8', regionalRoad: '#47688a', highway: '#9a6d5c',
  ink: '#162f4e', secondaryInk: '#385776', halo: '#eff5fc', marker: '#a24630', inactiveMarker: '#487cad',
};

type RoadStops = readonly [start: number, middle: number, close: number];
interface RoadBand {
  id: string;
  classes: string[];
  minzoom: number;
  color: string;
  opacity: RoadStops;
  width: RoadStops;
}

const attribution = '<a href="https://openfreemap.org/" target="_blank" rel="noreferrer">OpenFreeMap</a> · <a href="https://www.openmaptiles.org/" target="_blank" rel="noreferrer">© OpenMapTiles</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>';
export const atlasTileOrigin = 'https://tiles.openfreemap.org';
export const atlasDesktopQuery = '(min-width: 1041px)';

export function atlasSources(points: FeatureCollection<Point, AtlasCityProperties>, route: FeatureCollection<LineString>): StyleSpecification['sources'] {
  return {
    base: { type: 'vector', url: atlasTileOrigin + '/planet', attribution },
    cities: { type: 'geojson', data: points },
    route: { type: 'geojson', data: route, lineMetrics: true },
  };
}

function roadLayer({ id, classes, minzoom, color, opacity, width }: RoadBand): LineLayerSpecification {
  const [lowOpacity, mediumOpacity, highOpacity] = opacity;
  const [thin, medium, thick] = width;
  return {
    id, source: 'base', 'source-layer': 'transportation', type: 'line', minzoom,
    filter: ['all',
      ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
      ['match', ['get', 'class'], classes, true, false],
      ['!=', ['get', 'brunnel'], 'tunnel'],
      ['any', ['>=', ['zoom'], 14], ['!=', ['get', 'ramp'], 1]],
    ],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': color,
      'line-opacity': ['interpolate', ['linear'], ['zoom'], minzoom, lowOpacity, minzoom + 2, mediumOpacity, 18, highOpacity],
      'line-width': ['interpolate', ['linear'], ['zoom'], minzoom, thin, minzoom + 3, medium, 19, thick],
    },
  };
}

function roadLayers(colors: AtlasPalette): LineLayerSpecification[] {
  const bands: RoadBand[] = [
    { id: 'service-paths', classes: ['service', 'track', 'path', 'pedestrian'], minzoom: 15,
      color: colors.localRoad, opacity: [.05, .25, .25], width: [.23, .55, .98] },
    { id: 'local-roads', classes: ['minor', 'street', 'street_limited'], minzoom: 13,
      color: colors.localRoad, opacity: [.10, .31, .45], width: [.32, .75, 1.9] },
    { id: 'tertiary-roads', classes: ['tertiary'], minzoom: 11,
      color: colors.localRoad, opacity: [.16, .32, .61], width: [.40, .78, 2.8] },
    { id: 'secondary-roads', classes: ['secondary'], minzoom: 10,
      color: colors.regionalRoad, opacity: [.24, .42, .68], width: [.43, .88, 3.5] },
    { id: 'primary-roads', classes: ['primary'], minzoom: 8,
      color: colors.regionalRoad, opacity: [.32, .57, .82], width: [.49, 1.02, 5] },
    { id: 'highways', classes: ['motorway', 'trunk'], minzoom: 5,
      color: colors.highway, opacity: [.28, .49, .90], width: [.38, .65, 6.2] },
  ];
  return bands.map(roadLayer);
}

function placeLabels(colors: AtlasPalette): SymbolLayerSpecification {
  return {
    id: 'place-labels', source: 'base', 'source-layer': 'place', type: 'symbol',
    filter: ['step', ['zoom'],
      ['==', ['get', 'class'], 'country'],
      7, ['match', ['get', 'class'], ['country', 'city'], true, false],
      10, ['match', ['get', 'class'], ['city', 'town'], true, false],
      13, ['match', ['get', 'class'], ['city', 'town', 'suburb', 'village'], true, false],
    ],
    layout: {
      'symbol-sort-key': ['to-number', ['get', 'rank'], 10],
      'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
      'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 7, 10, 13, 12, 17, 13],
      'text-padding': 8,
    },
    paint: {
      'text-color': colors.secondaryInk,
      'text-halo-color': colors.halo,
      'text-halo-width': 1.25,
    },
  };
}

export function aeroAtlasStyle(isDaybreak: boolean, points: FeatureCollection<Point, AtlasCityProperties>, route: FeatureCollection<LineString>): StyleSpecification {
  const colors = isDaybreak ? daybreak : dusk;
  return {
    version: 8,
    glyphs: atlasTileOrigin + '/fonts/{fontstack}/{range}.pbf',
    sources: atlasSources(points, route),
    layers: [
      { id: 'ground', type: 'background', paint: { 'background-color': colors.land } },
      { id: 'dry-terrain', source: 'base', 'source-layer': 'landcover', type: 'fill',
        filter: ['==', ['get', 'class'], 'sand'],
        paint: { 'fill-color': colors.sand } },
      { id: 'urban-fabric', source: 'base', 'source-layer': 'landuse', type: 'fill', minzoom: 8,
        filter: ['match', ['get', 'class'], ['residential', 'commercial', 'industrial', 'retail'], true, false],
        paint: { 'fill-color': colors.urban, 'fill-opacity': .64 } },
      { id: 'vegetation', source: 'base', 'source-layer': 'landcover', type: 'fill',
        filter: ['match', ['get', 'class'], ['wood', 'grass', 'farmland', 'wetland'], true, false],
        paint: { 'fill-color': colors.green, 'fill-opacity': .82 } },
      { id: 'parks', source: 'base', 'source-layer': 'park', type: 'fill', minzoom: 10,
        paint: { 'fill-color': colors.green, 'fill-opacity': .75 } },
      { id: 'waterways', source: 'base', 'source-layer': 'waterway', type: 'line', minzoom: 8,
        filter: ['all', ['match', ['get', 'class'], ['river', 'canal'], true, false], ['!=', ['get', 'brunnel'], 'tunnel']],
        paint: { 'line-color': colors.river, 'line-opacity': .46,
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, .5, 13, 1.1, 17, 1.7] } },
      { id: 'water', source: 'base', 'source-layer': 'water', type: 'fill', paint: { 'fill-color': colors.water } },
      { id: 'buildings', source: 'base', 'source-layer': 'building', type: 'fill', minzoom: 14,
        paint: { 'fill-color': colors.building, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14, .15, 16, .56, 18, .76] } },
      { id: 'boundaries', source: 'base', 'source-layer': 'boundary', type: 'line',
        filter: ['<=', ['to-number', ['get', 'admin_level'], 12], 4],
        paint: { 'line-color': colors.boundary,
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 3, .46, 11, .17], 'line-width': .7, 'line-dasharray': [4, 3] } },
      ...roadLayers(colors),
      { id: 'journey-route', source: 'route', type: 'line',
        paint: { 'line-color': colors.marker, 'line-width': 1.7, 'line-opacity': .86, 'line-dasharray': [2, 2.7] } },
      { id: 'journey-marker-glow', source: 'cities', type: 'circle',
        filter: ['==', ['get', 'active'], true],
        paint: { 'circle-color': colors.marker, 'circle-radius': 15, 'circle-opacity': .34, 'circle-blur': .86 } },
      { id: 'journey-markers', source: 'cities', type: 'circle',
        paint: { 'circle-color': colors.halo, 'circle-radius': ['case', ['get', 'active'], 7, 5],
          'circle-stroke-width': ['case', ['get', 'active'], 2, 1.25],
          'circle-stroke-color': ['case', ['get', 'active'], colors.marker, colors.inactiveMarker] } },
      placeLabels(colors),
      { id: 'journey-labels', source: 'cities', type: 'symbol',
        layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 14,
          'text-offset': [0, 1.05], 'text-anchor': 'top', 'text-allow-overlap': true, 'text-padding': 9 },
        paint: { 'text-color': colors.ink, 'text-halo-color': colors.halo, 'text-halo-width': 2 } },
    ],
  };
}
