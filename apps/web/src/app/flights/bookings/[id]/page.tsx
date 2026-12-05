import type { ReactElement } from 'react';
import { FlightBookingDetail } from '../../../../features/flights/bookings';

export default async function BookingPage({params}: {params:Promise<{id:string}>}):Promise<ReactElement> {
  return <FlightBookingDetail id={(await params).id}/>;
}
