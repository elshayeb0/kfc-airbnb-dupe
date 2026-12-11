import { HotelSearch } from '../../features/hotels/hotel-search';
import styles from '../../features/booking-browse.module.css';
export default async function HotelsPage({searchParams}: {searchParams: Promise<Record<string,string|string[]|undefined>>}) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const k of ['cityId','countryCode','checkInDate','checkOutDate','guests','rooms','minRating','sort','minNightlyPriceUsdMinor','maxNightlyPriceUsdMinor','page']) {
    if (typeof params[k] === 'string' && params[k]) query.set(k,params[k]);
  }
  return <main id="main" data-aero-product-journey="" className={`community-main aero-discovery-page ${styles.page}`} tabIndex={-1}><HotelSearch key={query.toString()} query={query.toString()} /></main>;
}
