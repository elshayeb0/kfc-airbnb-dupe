import styles from '../../../../features/booking-browse.module.css';
import { ReservationDetail } from '../../../../features/hotels/reservations';
export default async function ReservationPage({params}: {params: Promise<{id: string}>}) {
  return <main id="main" data-aero-product-journey="" className={`community-main ${styles.page} ${styles.workspace}`} tabIndex={-1}><ReservationDetail id={(await params).id} /></main>;
}
