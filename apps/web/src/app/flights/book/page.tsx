import { notFound } from 'next/navigation';
import type { ReactElement } from 'react';
import { Reservation } from '../../../features/flights/reserve';
import { cabinClasses, type CabinClass, type SegmentChoice } from '../../../lib/flight-api';

function segment(id: unknown, cabin: unknown): SegmentChoice {
  if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id) || !cabinClasses.includes(cabin as CabinClass)) notFound();
  return {flightId:id, cabinClass:cabin as CabinClass};
}
export default async function BookingPage({searchParams}: {searchParams: Promise<Record<string, string | string[] | undefined>>}): Promise<ReactElement> {
  const query = await searchParams;
  const count = Number(query.count ?? '1');
  if (!Number.isSafeInteger(count) || count < 1) notFound();
  const segments = [segment(query.out,query.cabin)];
  if (query.back || query.returnCabin) segments.push(segment(query.back,query.returnCabin));
  return <Reservation segments={segments} count={count}/>;
}
