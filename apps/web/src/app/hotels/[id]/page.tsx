import { HotelDetail } from '../../../features/hotels/hotel-detail';
export default async function HotelPage({params,searchParams}: {params: Promise<{id:string}>;searchParams: Promise<Record<string,string|string[]|undefined>>}) {
  const [{id},values] = await Promise.all([params,searchParams]);
  const query = new URLSearchParams();
  for (const k of ['checkInDate','checkOutDate','guests','rooms']) if (typeof values[k] === 'string' && values[k]) query.set(k,values[k]);
  return <main id="main" className="community-main" tabIndex={-1}><HotelDetail id={id} query={query.toString()} /></main>;
}
