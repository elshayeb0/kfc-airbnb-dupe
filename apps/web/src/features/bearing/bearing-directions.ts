export interface BearingDirection {
  name: string;
  href: string;
  angle: number;
  color: string;
  description: string;
  action: string;
}

export const bearings: readonly BearingDirection[] = [
  { name: 'Flights', href: '/flights', angle: -55, color: '#B8DCFE', description: 'Take to the skies.', action: 'Explore flights' },
  { name: 'Hotels', href: '/hotels', angle: 55, color: '#F6C46B', description: 'Find somewhere extraordinary.', action: 'Discover hotels' },
  { name: 'Itineraries', href: '/itineraries', angle: -125, color: '#B88DEB', description: 'Make the journey yours.', action: 'Plan your journey' },
  { name: 'Community', href: '/posts', angle: 125, color: '#EF8A6C', description: 'See the world through other eyes.', action: 'Explore stories' },
  { name: 'My account', href: '/account', angle: 180, color: '#D9D9D9', description: 'Your journeys, together.', action: 'Your aero account' },
];

export function shortestBearingDelta(value: number): number {
  return ((value + 180) % 360 + 360) % 360 - 180;
}

export function nearestBearing(value: number): number {
  return bearings.reduce((best, route, index) =>
    Math.abs(shortestBearingDelta(route.angle - value)) < Math.abs(shortestBearingDelta(bearings[best]!.angle - value)) ? index : best, 0);
}
