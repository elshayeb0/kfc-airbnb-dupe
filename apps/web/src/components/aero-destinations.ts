export type Coordinates = readonly [longitude: number, latitude: number];
export type JourneyTheme = 'system' | 'dusk' | 'daybreak';

export interface DestinationProfile {
  atmosphere: 'universal' | 'solar-dusk' | 'electric-twilight' | 'glacial-horizon' | 'opal-coast';
  backdrop: string | null;
  daybreakBackdrop?: string;
  film: readonly string[];
}

const centers: Readonly<Partial<Record<string, Coordinates>>> = {
  cairo: [31.248022, 30.051906],
  dubai: [55.286946, 25.214912],
  london: [-0.118668, 51.501941],
  new_york: [-73.995718, 40.721562],
  paris: [2.352992, 48.858092],
  tokyo: [139.749462, 35.686963],
  riyadh: [46.720487, 24.634497],
  frankfurt: [8.675015, 50.099977],
};

const universal: DestinationProfile = { atmosphere: 'universal', backdrop: null, film: [] };

const profiles: Readonly<Partial<Record<string, DestinationProfile>>> = {
  cairo: {
    atmosphere: 'solar-dusk', backdrop: '/art/journey/cairo-giza.webp', daybreakBackdrop: '/art/journey/cairo-daybreak.webp',
    film: ['/art/journey/cairo-giza-film.webp', '/art/journey/cairo-old-city.webp', '/art/journey/cairo-nile.webp'],
  },
  tokyo: { atmosphere: 'electric-twilight', backdrop: '/art/journey/tokyo.webp', film: ['/art/journey/tokyo-film.webp'] },
  dolomites: { atmosphere: 'glacial-horizon', backdrop: '/art/dolomites.jpg', film: ['/art/dolomites.jpg'] },
  santorini: { atmosphere: 'opal-coast', backdrop: '/art/santorini.jpg', film: ['/art/santorini.jpg'] },
};

export function destinationProfile(id: string | undefined): DestinationProfile {
  return (id ? profiles[id] : undefined) ?? universal;
}

export function cityCenter(id: string): Coordinates | null {
  return centers[id] ?? null;
}
