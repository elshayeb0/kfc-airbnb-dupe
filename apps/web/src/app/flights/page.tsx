import type { ReactElement } from 'react';
import { FlightSearch } from '../../features/flights/search';

export default async function FlightsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<ReactElement> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) if (typeof value === 'string') query.set(key,value);
  return <FlightSearch initial={query.toString()}/>;
}
