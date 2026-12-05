import { ReservationDetail } from '../../../../features/hotels/reservations';
export default async function ReservationPage({params}: {params: Promise<{id: string}>}) {
  return <main id="main" className="community-main" tabIndex={-1}><ReservationDetail id={(await params).id} /></main>;
}
