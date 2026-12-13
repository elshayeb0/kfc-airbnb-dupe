import { notFound, redirect } from 'next/navigation';
import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { FlightModificationWorkspace } from '../../../../../features/flights/modification';

export const metadata: Metadata = { title: 'Change flight', referrer: 'no-referrer', robots: { index: false, follow: false } };
export default async function ChangeFlightPage({params, searchParams}: {params: Promise<{id:string}>; searchParams: Promise<Record<string,string|string[]|undefined>>}): Promise<ReactElement> {
  const {id} = await params;
  if (!/^[a-f\d]{24}$/i.test(id)) notFound();
  const query = await searchParams;
  const journal = typeof query.modification === 'string' && /^[a-f\d]{24}$/i.test(query.modification) ? query.modification : null;
  if ('payment_intent_client_secret' in query || 'payment_intent' in query || 'redirect_status' in query || 'payment' in query) {
    redirect('/flights/bookings/' + id + '/change-flight' + (journal ? '?modification=' + journal : ''));
  }
  return <FlightModificationWorkspace id={id} initialJournal={journal}/>;
}
