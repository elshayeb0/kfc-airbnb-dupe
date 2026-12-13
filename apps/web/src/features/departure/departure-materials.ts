import type { CSSProperties } from 'react';
import type { ReferenceItem, ReferenceKind } from '../../lib/api';

export const departureModes = ['countries', 'cities', 'airports', 'currencies'] as const;
export type DepartureMode = typeof departureModes[number];
export type DepartureStyle = CSSProperties & Record<`--${string}`, string | number>;

export function isDepartureMode(kind: ReferenceKind): kind is DepartureMode {
  return kind !== 'attractions';
}

interface NationalPalette {
  tint: string;
  accent: string;
  secondary: string;
  shadow: string;
  flag: readonly string[];
  heading: readonly [string, string, string];
}

// Flag-derived art direction, not official flag specifications.
// EG intentionally omits the gold emblem; dark surfaces retain its black band.
// EU is a shared-currency identity, not a country.
const nationalPalettes: Readonly<Record<string, NationalPalette>> = {
  EG: { tint: '#EFB4B2', accent: '#CE1126', secondary: '#FFFFFF', shadow: '#000000', flag: ['#CE1126','#FFFFFF','#000000'], heading: ['#FFFFFF','#D6C4C6','#EF5668'] },
  AE: { tint: '#B3D5C3', accent: '#00732F', secondary: '#FF0000', shadow: '#000000', flag: ['#FF0000','#00732F','#FFFFFF','#000000'], heading: ['#FFFFFF','#45C88A','#F36C72'] },
  FR: { tint: '#BACBF0', accent: '#002395', secondary: '#ED2939', shadow: '#071335', flag: ['#002395','#FFFFFF','#ED2939'], heading: ['#8CB2F8','#FFFFFF','#EF5267'] },
  DE: { tint: '#F1D5A1', accent: '#DD0000', secondary: '#FFCE00', shadow: '#000000', flag: ['#000000','#DD0000','#FFCE00'], heading: ['#D9D9D9','#EF6262','#F6C46B'] },
  JP: { tint: '#ECC3CD', accent: '#BC002D', secondary: '#FFFFFF', shadow: '#251218', flag: ['#FFFFFF','#BC002D','#FFFFFF'], heading: ['#FFFFFF','#ECC3CD','#E74970'] },
  SA: { tint: '#B1D8C8', accent: '#006C35', secondary: '#FFFFFF', shadow: '#071E14', flag: ['#006C35','#FFFFFF','#006C35'], heading: ['#FFFFFF','#B1D8C8','#38C987'] },
  GB: { tint: '#B7C4DF', accent: '#012169', secondary: '#C8102E', shadow: '#07132F', flag: ['#012169','#FFFFFF','#C8102E'], heading: ['#8CB2F8','#FFFFFF','#ED526B'] },
  US: { tint: '#C5C1DD', accent: '#3C3B6E', secondary: '#B31942', shadow: '#111A34', flag: ['#3C3B6E','#FFFFFF','#B31942'], heading: ['#A3BAF1','#FFFFFF','#DF526E'] },
  IT: { tint: '#C3D8CB', accent: '#009246', secondary: '#CE2B37', shadow: '#10261C', flag: ['#009246','#FFFFFF','#CE2B37'], heading: ['#65C69A','#FFFFFF','#EF6262'] },
  ES: { tint: '#F1D0A4', accent: '#AA151B', secondary: '#F1BF00', shadow: '#2A1418', flag: ['#AA151B','#F1BF00','#F1BF00','#AA151B'], heading: ['#EF6262','#F6C46B','#FFE3A1'] },
  TR: { tint: '#E9B6BA', accent: '#E30A17', secondary: '#FFFFFF', shadow: '#2A1418', flag: ['#E30A17','#FFFFFF','#E30A17'], heading: ['#FFFFFF','#E9B6BA','#EF5267'] },
  QA: { tint: '#D8B7C8', accent: '#8A1538', secondary: '#FFFFFF', shadow: '#29121D', flag: ['#FFFFFF','#8A1538','#8A1538'], heading: ['#FFFFFF','#D8B7C8','#C85C87'] },
  CH: { tint: '#E9B7BB', accent: '#FF0000', secondary: '#FFFFFF', shadow: '#291416', flag: ['#FF0000','#FFFFFF','#FF0000'], heading: ['#FFFFFF','#E9B7BB','#EF5267'] },
  NL: { tint: '#B9CCE7', accent: '#21468B', secondary: '#AE1C28', shadow: '#101D37', flag: ['#AE1C28','#FFFFFF','#21468B'], heading: ['#EF6262','#FFFFFF','#8CB2F8'] },
  CA: { tint: '#EBC0C3', accent: '#FF0000', secondary: '#FFFFFF', shadow: '#291416', flag: ['#FF0000','#FFFFFF','#FF0000'], heading: ['#FFFFFF','#EBC0C3','#EF5267'] },
  EU: { tint: '#B8C9F5', accent: '#003399', secondary: '#FFCC00', shadow: '#071638', flag: ['#003399','#FFCC00'], heading: ['#9BB9FF','#FFFFFF','#FFCC66'] },
};

// Explicit visual associations; do not infer a country from a currency name.
// Shared currencies without a dedicated palette use the category fallback.
const currencyPalettes: Readonly<Record<string, string>> = {
  AED: 'AE', EGP: 'EG', EUR: 'EU', GBP: 'GB', JPY: 'JP', SAR: 'SA', USD: 'US',
  CAD: 'CA', CHF: 'CH', QAR: 'QA', TRY: 'TR',
};

export function paletteIdentity(mode: DepartureMode, item: ReferenceItem | undefined): string | undefined {
  if (!item) return undefined;
  const code = mode === 'currencies'
    ? currencyPalettes[item.id]
    : mode === 'countries' ? item.id : item.countryCode;
  return code && Object.hasOwn(nationalPalettes, code) ? code : undefined;
}

export function referenceCode(item: ReferenceItem | undefined): string {
  if (!item) return '';
  return /^[A-Z]{2,5}$/.test(item.id) ? item.id : '';
}

export function referenceMeta(item: ReferenceItem | undefined): string {
  return item ? [item.countryCode, item.cityId, item.currencyCode, item.timeZone].filter(Boolean).join(' · ') : '';
}

export function nationalStyle(country: string | undefined): DepartureStyle {
  const palette = country ? nationalPalettes[country] : undefined;
  if (!palette) return {};
  const stripe = palette.flag.map((color, index) => `${color} ${index / palette.flag.length * 100}% ${(index + 1) / palette.flag.length * 100}%`).join(',');
  return {
    '--departure-national-tint': palette.tint,
    '--departure-object-light': palette.heading[0],
    '--departure-object-accent': palette.accent,
    '--departure-object-secondary': palette.secondary,
    '--departure-object-shadow': palette.shadow,
    '--departure-national-accent': palette.accent,
    '--departure-national-flag': `linear-gradient(180deg,${stripe})`,
  };
}

/** Selected identity owns only chapter-local illumination, never global aero tokens. */
export function atmosphereStyle(identity: string | undefined): DepartureStyle {
  const palette = identity ? nationalPalettes[identity] : undefined;
  return palette ? {
    '--departure-tone': palette.heading[0],
    '--departure-secondary': palette.accent,
    '--departure-warm': palette.secondary,
    '--departure-scene-shadow': palette.shadow,
  } : {};
}

export function headingStyle(country: string | undefined): DepartureStyle {
  const palette = country ? nationalPalettes[country] : undefined;
  return palette ? {
    '--departure-heading-light': palette.heading[0],
    '--departure-heading-mid': palette.heading[1],
    '--departure-heading-accent': palette.heading[2],
  } : {};
}
