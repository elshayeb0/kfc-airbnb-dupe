import { HotelDetail } from '../../../features/hotels/hotel-detail';
import styles from '../../../features/booking-browse.module.css';
export default async function HotelPage({params,searchParams}: {params: Promise<{id:string}>;searchParams: Promise<Record<string,string|string[]|undefined>>}) {
  const [{id},values] = await Promise.all([params,searchParams]);
  const query = new URLSearchParams();
  for (const k of ['checkInDate','checkOutDate','guests','rooms']) if (typeof values[k] === 'string' && values[k]) query.set(k,values[k]);
  return <main id="main" data-aero-product-journey="" data-aero-scene="orbital" data-aero-optics="actions" className={`community-main ${styles.page}`} tabIndex={-1}><HotelDetail id={id} query={query.toString()} /></main>;
}
