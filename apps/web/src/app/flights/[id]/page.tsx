import type { ReactElement } from 'react';
import { FlightDetail } from '../../../features/flights/search';

export default async function FlightPage({params}: {params: Promise<{id: string}>}): Promise<ReactElement> {
  return <FlightDetail id={(await params).id}/>;
}
