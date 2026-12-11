import type { ReactElement } from 'react';
import { PublicTrip } from '../../../../features/itineraries/trip';
export default async function Page({ params }: { params: Promise<{ id: string }> }): Promise<ReactElement> {
  const { id } = await params; return <PublicTrip id={id} />;
}
