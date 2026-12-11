interface CityImage {
  src: string;
  source: string;
  author: string;
  title: string;
  license: string;
  licenseURL?: string;
}

function commons(title: string, author: string, license: 'by' | 'by-sa', version: '2.0' | '4.0', src: string): CityImage {
  return {
    src,
    source: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(title.replaceAll(' ', '_'))}`,
    author, title,
    license: `CC ${license.toUpperCase()} ${version}`,
    licenseURL: `https://creativecommons.org/licenses/${license}/${version}/`,
  };
}

// Same photographs and Cairo illustration as the approved V5.3 snapshot.
// No substitute city records. Unknown/unavailable images use the optical fallback.
const tokyo = commons('Tokyo - Sunset Skyline.jpg', 'Fred Cherrygarden', 'by-sa', '4.0',
  'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a6/Tokyo_-_Sunset_Skyline.jpg/1280px-Tokyo_-_Sunset_Skyline.jpg');
const frankfurt = commons('Panorama of Frankfurt with Ignatz-Bubis-Brücke at sunset.jpg', 'Marco Nürnberger', 'by', '2.0',
  'https://commons.wikimedia.org/wiki/Special:FilePath/Panorama_of_Frankfurt_with_Ignatz-Bubis-Br%C3%BCcke_at_sunset.jpg?width=1280');
const newYork = commons('New York City Skyline at Dusk.jpg', 'Bruce Emmerling', 'by-sa', '4.0',
  'https://commons.wikimedia.org/wiki/Special:FilePath/New_York_City_Skyline_at_Dusk.jpg?width=1280');

const imagery: Readonly<Record<string, CityImage>> = {
  cairo: { src: '/art/journey/cairo-nile.webp', source: '/art/journey/cairo-nile.webp', author: 'aero', title: 'Cairo Nile', license: 'Existing generated travel illustration' },
  tokyo,
  frankfurt,
  'frankfurt am main': frankfurt,
  'new york': newYork,
  'new york city': newYork,
  dubai: commons('Panorama of Dubai.jpg', 'Milkaselnuss', 'by-sa', '4.0', 'https://commons.wikimedia.org/wiki/Special:FilePath/Panorama_of_Dubai.jpg?width=1280'),
  paris: commons('Paris Skyline at Sunset.jpg', 'DiscoA340', 'by-sa', '4.0', 'https://commons.wikimedia.org/wiki/Special:FilePath/Paris_Skyline_at_Sunset.jpg?width=1280'),
  london: commons('London panorama at sunset.jpg', 'lumiDkrof', 'by-sa', '2.0', 'https://commons.wikimedia.org/wiki/Special:FilePath/London_panorama_at_sunset.jpg?width=1280'),
};

export function cityImage(name: string): CityImage | undefined {
  return imagery[name.trim().toLowerCase()];
}
