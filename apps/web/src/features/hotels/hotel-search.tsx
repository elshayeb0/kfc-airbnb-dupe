'use client';

import Link from 'next/link';
import Image from 'next/image';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { displayUsd, type Hotel, type Page, type Stay } from '../../lib/hotels-api';
import { Loading, Pager, ReferenceSelect, formText, useProductRead } from '../accounts/product-data';

export function readStay(params: URLSearchParams): Stay {
  return {checkInDate: params.get('checkInDate') ?? '', checkOutDate: params.get('checkOutDate') ?? '', guests: params.get('guests') || '1', rooms: params.get('rooms') || '1'};
}
export function StayFields({stay}: {stay: Stay}): ReactElement {
  const [arrival, setArrival] = useState(stay.checkInDate);
  return <div className="domain-grid"><label>Check-in<input name="checkInDate" type="date" defaultValue={stay.checkInDate} required onChange={e => setArrival(e.target.value)} /></label>
    <label>Check-out<input name="checkOutDate" type="date" min={arrival || undefined} defaultValue={stay.checkOutDate} required /></label>
    <label>Guests<input name="guests" type="number" min={1} step={1} defaultValue={stay.guests} required /></label>
    <label>Rooms<input name="rooms" type="number" min={1} step={1} defaultValue={stay.rooms} required /></label></div>;
}
function Results({query, stay}: {query: string; stay: Stay}): ReactElement {
  const router = useRouter();
  const state = useProductRead<Page<Hotel>>('/hotels/search?' + query, 0);
  if (state.phase !== 'ready') return <Loading state={state} />;
  const results = state.data;
  function change(page: number): void { const params = new URLSearchParams(query); params.set('page', String(page)); router.push('/hotels?' + params + '#hotel-results'); }
  const stayQuery = new URLSearchParams({...stay});
  return <><p role="status">{results.total} {results.total === 1 ? 'property' : 'properties'} available for this stay</p>
    {results.total === 0 && <p className="empty-state">Try another destination, date range or price filter.</p>}
    {results.items.map(hotel => <article key={hotel.id} className="panel">
      {hotel.photos[0] && <Image src={hotel.photos[0].url} alt={hotel.name} width={640} height={320} unoptimized style={{objectFit:'cover', width:'100%',height:'auto',maxHeight:240}} />}
      <p className="eyebrow">{hotel.starClass}-star hotel · {hotel.countryCode}</p>
      <h3><Link href={'/hotels/' + hotel.id + '?' + stayQuery}>{hotel.name}</Link></h3><p>{hotel.address}</p>
      <p>{hotel.ratingCount ? hotel.averageRating + ' / 5 · ' + hotel.ratingCount + ' ratings' : 'No ratings yet'}</p>
      {hotel.cheapestQualifyingNightlyPriceUsdMinor !== null && <p>From <strong>{displayUsd(hotel.cheapestQualifyingNightlyPriceUsdMinor)}</strong> per room, per night</p>}
      <Link className="hero-link" href={'/hotels/' + hotel.id + '?' + stayQuery}>View rooms at {hotel.name}</Link>
    </article>)}<Pager page={results.page} total={results.total} size={results.pageSize} change={change} /></>;
}
export function HotelSearch({query}: {query: string}): ReactElement {
  const params = new URLSearchParams(query);
  const stay = readStay(params);
  const [kind, setKind] = useState<'cities' | 'countries'>(params.has('countryCode') ? 'countries' : 'cities');
  const [error, setError] = useState('');
  const router = useRouter();
  function search(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const search = new URLSearchParams();
    for (const key of ['cityId','countryCode','checkInDate','checkOutDate','guests','rooms','sort','minRating']) {
      const value = formText(data, key); if (value) search.set(key, value);
    }
    for (const key of ['minNightlyPriceUsdMinor','maxNightlyPriceUsdMinor']) {
      const value = formText(data, key); if (value) search.set(key, String(Math.round(Number(value) * 100)));
    }
    if (formText(data, 'checkOutDate') <= formText(data, 'checkInDate')) { setError('Choose a check-out date after check-in.'); return; }
    setError('');
    router.push('/hotels?' + search + '#hotel-results');
  }
  const hasStay = Boolean(stay.checkInDate && stay.checkOutDate && (params.get('cityId') || params.get('countryCode')));
  return <div className="domain-stack"><header><p className="eyebrow">Hotel discovery</p><h1>Find a place to stay.</h1><Link href="/hotels/bookings">Your reservations</Link></header>
    <form className="panel" onSubmit={search}><div className="domain-grid"><label>Search by<select value={kind} onChange={event => setKind(event.target.value === 'countries' ? 'countries' : 'cities')}>
      <option value="cities">City</option><option value="countries">Country</option></select></label>
      <ReferenceSelect key={kind} kind={kind} label={kind === 'cities' ? 'City' : 'Country'} name={kind === 'cities' ? 'cityId' : 'countryCode'} initial={params.get(kind === 'cities' ? 'cityId' : 'countryCode') ?? ''} required /></div>
      <StayFields stay={stay} /><details><summary>Filters and sorting</summary><div className="domain-grid">
        {(['min','max'] as const).map(bound => { const name = bound + 'NightlyPriceUsdMinor'; return <label key={name}>{bound === 'min' ? 'Minimum' : 'Maximum'} nightly price (USD)
          <input type="number" step=".01" min={0} name={name} defaultValue={params.has(name) ? Number(params.get(name)) / 100 : ''} /></label>; })}
        <label>Minimum guest rating<select name="minRating" defaultValue={params.get('minRating') ?? ''}><option value="">Any rating</option>{[1,2,3,4,5].map(n => <option key={n}>{n}</option>)}</select></label>
        <label>Sort by<select name="sort" defaultValue={params.get('sort') ?? ''}><option value="">Default order</option><option value="PriceAsc">Lowest price</option><option value="PriceDesc">Highest price</option><option value="RatingDesc">Highest guest rating</option></select></label>
      </div></details>{error && <p role="alert" className="notice error">{error}</p>}<button>Search hotels</button></form>
    {hasStay && <section className="domain-stack" id="hotel-results"><h2>Available hotels</h2><Results query={query} stay={stay} /></section>}</div>;
}
