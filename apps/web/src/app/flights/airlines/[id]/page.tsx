import type { ReactElement } from 'react';
import { PublicAirline } from '../../../../features/flights/airline';

export default async function AirlinePage({params}:{params:Promise<{id:string}>}):Promise<ReactElement>{
  return <PublicAirline id={(await params).id}/>;
}
