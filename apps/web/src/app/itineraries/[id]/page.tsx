import type { ReactElement } from 'react';
import { Studio } from '../../../features/itineraries/trip';
export default async function Page({ params }: { params: Promise<{ id: string }> }): Promise<ReactElement> {
  const { id } = await params; return <Studio id={id} />;
}
