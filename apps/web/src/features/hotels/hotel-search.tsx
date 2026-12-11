'use client';

import Link from 'next/link';
import Image from 'next/image';
import { ArrowRight, BedDouble, Building2, MapPin, Minus, Plus, Search, SlidersHorizontal, Star, UsersRound } from 'lucide-react';
import { useState, type FormEvent, type ReactElement } from 'react';
import { Button, ButtonLink } from '../../components/ui/button';
import { OpticalSegmentedControl } from '../../components/ui/optical-segmented-control';
import { ValidationScope, ValidatedInput, ValidatedSelect, ValidatedDateField, useScopedValidation, validationFailure } from '../foundation/validation-scope';
import type { ApiFieldError } from '../../lib/api';
import atmosphere from '../../components/aero-atmosphere.module.css';
import { useRouter } from 'next/navigation';
import { displayUsd, type Hotel, type Page, type Stay } from '../../lib/hotels-api';
import { Loading, Pager, ReferenceSelect, formText, useProductRead } from '../accounts/product-data';
import styles from '../booking-browse.module.css';
import discovery from '../catalog-discovery.module.css';
import workspace from './hotel-discovery.module.css';

export function readStay(params: URLSearchParams): Stay {
  return {checkInDate: params.get('checkInDate') ?? '', checkOutDate: params.get('checkOutDate') ?? '', guests: params.get('guests') || '1', rooms: params.get('rooms') || '1'};
}
function StayDates({ stay, fieldClass, onEdit }: { stay: Stay; fieldClass: string | undefined; onEdit?: () => void }): ReactElement {
  const [arrival, setArrival] = useState(stay.checkInDate);
  const [departure, setDeparture] = useState(stay.checkOutDate);
  const nextDay: Date = new Date(arrival + 'T00:00:00Z');
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const minimum: string = Number.isFinite(nextDay.getTime()) ? nextDay.toISOString().slice(0, 10) : '';
  return <>
    <div className={fieldClass}><ValidatedDateField name="checkInDate" label="Check-in" value={arrival} minimum="" onChange={value => { onEdit?.(); setArrival(value); }} /></div>
    <div className={fieldClass}><ValidatedDateField name="checkOutDate" label="Check-out" value={departure} minimum={minimum} onChange={value => { onEdit?.(); setDeparture(value); }} /></div>
  </>;
}

export function StayFields({ stay, onEdit }: { stay: Stay; onEdit?: () => void }): ReactElement {
  return <div className={styles.fields}>
    <StayDates stay={stay} fieldClass={undefined} onEdit={onEdit} />
    <label>Guests<ValidatedInput appearance="product" name="guests" type="number" min={1} step={1} defaultValue={stay.guests} required /></label>
    <label>Rooms<ValidatedInput appearance="product" name="rooms" type="number" min={1} step={1} defaultValue={stay.rooms} required /></label>
  </div>;
}

export function PropertyRating({hotel}: {hotel: Pick<Hotel, 'averageRating' | 'ratingCount'>}): ReactElement {
  return <span className={discovery.rating}>
    {hotel.averageRating === null || !hotel.ratingCount ? 'No ratings yet' : <>
      <Star size={14} aria-hidden="true" /><strong>{hotel.averageRating} / 5</strong>
      <span>· {hotel.ratingCount} {hotel.ratingCount === 1 ? 'rating' : 'ratings'}</span>
    </>}
  </span>;
}
function StayCounter({name, label, initial, onEdit}: {name: 'guests' | 'rooms'; label: string; initial: string; onEdit?: () => void}): ReactElement {
  const [value, setValue] = useState(initial);
  const feedback = useScopedValidation(name);
  const count = Number(value);
  function step(delta: number): void {
    onEdit?.(); setValue(String(Math.max(1, (Number.isSafeInteger(count) && count >= 1 ? count : 1) + delta)));
  }
  return <div className={`aero-console-field ${workspace.control}`}>
    <label htmlFor={'hotel-' + name}>{name === 'guests' ? <UsersRound size={15} aria-hidden="true" /> : <BedDouble size={15} aria-hidden="true" />}{label}</label>
    <div className="aero-search-counter">
      <Button appearance="product" tone="secondary" aria-label={'Decrease ' + name} disabled={count <= 1} onClick={() => step(-1)}><Minus size={16} aria-hidden="true" /></Button>
      <input id={'hotel-' + name} name={name} type="number" min={1} step={1} required {...feedback.attributes} value={value} onChange={event => setValue(event.target.value)} />
      <Button appearance="product" tone="secondary" aria-label={'Increase ' + name} onClick={() => step(1)}><Plus size={16} aria-hidden="true" /></Button>
    </div>{feedback.notice}
  </div>;
}

function DiscoveryStay({stay, onEdit}: {stay: Stay; onEdit: () => void}): ReactElement {
  return <div className={workspace.stayFields}>
    <StayDates stay={stay} fieldClass={`aero-console-field ${workspace.control}`} onEdit={onEdit} />
    <StayCounter name="guests" label="Guests" initial={stay.guests} onEdit={onEdit} />
    <StayCounter name="rooms" label="Rooms" initial={stay.rooms} onEdit={onEdit} />
  </div>;
}

function PropertyCard({hotel, href}: {hotel: Hotel; href: string}): ReactElement {
  const photo = hotel.photos[0];
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const hasPhoto = Boolean(photo && failedPhoto !== photo.url);
  return <article className={workspace.property}>
    <Link href={href} className={workspace.photoLink} aria-label={'View ' + hotel.name}>
      {hasPhoto && photo ? <Image src={photo.url} alt={hotel.name} width={640} height={400} unoptimized className={workspace.photo} onError={() => setFailedPhoto(photo.url)} />
        : <div className={workspace.photoFallback}><Building2 size={36} aria-hidden="true" /><span>No property photo available</span></div>}
      <span className={workspace.classification}>{hotel.starClass}-star hotel</span>
    </Link>
    <div className={workspace.propertyBody}>
      <div className={workspace.propertyTop}><PropertyRating hotel={hotel} /><span>{hotel.countryCode}</span></div>
      <h3><Link href={href}>{hotel.name}</Link></h3>
      <p className={workspace.address}><MapPin size={15} aria-hidden="true" />{hotel.address}</p>
      {hotel.amenities.length > 0 && <ul className={workspace.amenities} aria-label="Property amenities">{hotel.amenities.slice(0, 3).map((item, index) => <li key={item + index}>{item}</li>)}{hotel.amenities.length > 3 && <li>+{hotel.amenities.length - 3} more</li>}</ul>}
      <div className={workspace.propertyPrice}>
        <div>{hotel.cheapestQualifyingNightlyPriceUsdMinor !== null ? <><span>From</span><strong>{displayUsd(hotel.cheapestQualifyingNightlyPriceUsdMinor)}</strong><span>per room, per night</span></> : <span>Check room prices</span>}</div>
        <ButtonLink tone="primary" href={href} aria-label={'View rooms at ' + hotel.name}>View rooms <ArrowRight size={16} aria-hidden="true" /></ButtonLink>
      </div>
    </div>
  </article>;
}

function Results({query, stay, state}: {query: string; stay: Stay; state: ReturnType<typeof useProductRead<Page<Hotel>>>}): ReactElement {
  const router = useRouter();
  if (state.phase !== 'ready') return <Loading state={state} />;
  const results = state.data;
  function change(page: number): void { const params = new URLSearchParams(query); params.set('page', String(page)); router.push('/hotels?' + params + '#hotel-results'); }
  const stayQuery = new URLSearchParams({...stay});
  return <>
    <p className={workspace.resultCount} role="status">{results.total} {results.total === 1 ? 'property' : 'properties'} available for this stay</p>
    {results.total === 0 ? <div className={workspace.empty}><Search size={28} aria-hidden="true" /><h3>No stays match this search.</h3><p>Try another destination, date range or price filter.</p><a href="#hotel-search">Edit your search <ArrowRight size={16} aria-hidden="true" /></a></div>
      : <div className={workspace.propertyGrid}>{results.items.map(hotel => <PropertyCard key={hotel.id} hotel={hotel} href={'/hotels/' + hotel.id + '?' + stayQuery} />)}</div>}
    <Pager page={results.page} total={results.total} size={results.pageSize} change={change} />
  </>;
}

function HotelFilters({params, hasFilters}: {params: URLSearchParams; hasFilters: boolean}): ReactElement {
  const clear = new URLSearchParams(params);
  for (const name of ['minNightlyPriceUsdMinor', 'maxNightlyPriceUsdMinor', 'minRating', 'sort', 'page']) clear.delete(name);
  return <aside className={workspace.filterRail} aria-label="Hotel filters">
    <details open className={workspace.filters} onInvalid={event => { event.currentTarget.open = true; }}>
      <summary><SlidersHorizontal size={18} aria-hidden="true" />Filters and sorting{hasFilters && <span>Applied</span>}</summary>
      <div className={workspace.filterFields}>
        <fieldset><legend>Nightly price (USD)</legend>{(['min','max'] as const).map(bound => { const name = bound + 'NightlyPriceUsdMinor'; return <label key={name}>{bound === 'min' ? 'Minimum' : 'Maximum'}
          <ValidatedInput appearance="product" form="hotel-search" type="number" step=".01" min={0} name={name} defaultValue={params.has(name) ? Number(params.get(name)) / 100 : ''} /></label>; })}</fieldset>
        <label>Minimum guest rating<ValidatedSelect appearance="product" form="hotel-search" name="minRating" defaultValue={params.get('minRating') ?? ''}><option value="">Any rating</option>{[1,2,3,4,5].map(n => <option key={n}>{n}</option>)}</ValidatedSelect></label>
        <label>Sort by<ValidatedSelect appearance="product" form="hotel-search" name="sort" defaultValue={params.get('sort') ?? ''}><option value="">Default order</option><option value="PriceAsc">Lowest price</option><option value="PriceDesc">Highest price</option><option value="RatingDesc">Highest guest rating</option></ValidatedSelect></label>
        <Button appearance="product" tone="secondary" form="hotel-search" type="submit">Apply filters <ArrowRight size={15} aria-hidden="true" /></Button>
        {hasFilters && <ButtonLink tone="quiet" href={'/hotels?' + clear + '#hotel-results'}>Clear filters</ButtonLink>}
      </div>
    </details>
  </aside>;
}

const hotelSearchFields = { HOTEL_STAY_DATES_INVALID: 'checkOutDate', HOTEL_STAY_IN_PAST: 'checkInDate', HOTEL_SEARCH_PRICE_RANGE_INVALID: 'maxNightlyPriceUsdMinor' } as const;
export function HotelSearch({query}: {query: string}): ReactElement {
  const params = new URLSearchParams(query);
  const stay = readStay(params);
  const [kind, setKind] = useState<'cities' | 'countries'>(params.has('countryCode') ? 'countries' : 'cities');
  const [error, setError] = useState('');
  const [localFields, setLocalFields] = useState<readonly ApiFieldError[]>([]);
  const [readFeedback, setReadFeedback] = useState(true);
  function edited(): void { setError(''); setLocalFields([]); setReadFeedback(false); }
  function invalid(field: string, message: string): void { setError(message); setLocalFields(validationFailure(field, message).fieldErrors); setReadFeedback(false); }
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
    if (formText(data, 'checkOutDate') <= formText(data, 'checkInDate')) { invalid('checkOutDate', 'Choose a check-out date after check-in.'); return; }
    const minimum = search.get('minNightlyPriceUsdMinor');
    const maximum = search.get('maxNightlyPriceUsdMinor');
    if (minimum !== null && maximum !== null && Number(minimum) > Number(maximum)) {
      invalid('maxNightlyPriceUsdMinor', 'Minimum nightly price must be less than or equal to maximum nightly price.');
      return;
    }
    setError(''); setLocalFields([]); setReadFeedback(true);
    router.push('/hotels?' + search + '#hotel-results');
  }
  const hasStay = Boolean(stay.checkInDate && stay.checkOutDate && (params.get('cityId') || params.get('countryCode')));
  const results = useProductRead<Page<Hotel>>(hasStay ? '/hotels/search?' + query : null, 0, hotelSearchFields);
  const hasFilters = ['minNightlyPriceUsdMinor', 'maxNightlyPriceUsdMinor', 'minRating', 'sort'].some(filter => params.has(filter));
  return <ValidationScope errors={localFields.length ? localFields : readFeedback && results.phase === 'error' ? results.fields : []}><div onChange={edited} className={`aero-discovery-layout ${workspace.page} ${atmosphere.atmosphere} ${atmosphere.optics}`}>
    <header className={`aero-discovery-heading ${workspace.heading}`}>
      <div><p className="aero-discovery-kicker"><Building2 size={16} aria-hidden="true" />Hotels</p>
        <h1>Find your <em>stay.</em></h1></div>
      <Link className={workspace.history} href="/hotels/bookings">Your reservations <ArrowRight size={17} aria-hidden="true" /></Link>
    </header>
    <form id="hotel-search" className={`aero-search-console ${workspace.console}`} onSubmit={search}>
      <div className={workspace.consoleTop}>
        <OpticalSegmentedControl<'cities' | 'countries'> label="Search by" value={kind} onChange={value => { edited(); setKind(value); }}
          options={[{ value: 'cities', label: 'City' }, { value: 'countries', label: 'Country' }]} />
      </div>
      <div className={workspace.searchRow}>
        <div className={`aero-console-field ${workspace.control} ${workspace.destination}`}><MapPin size={17} aria-hidden="true" /><ReferenceSelect optical key={kind} kind={kind} label={kind === 'cities' ? 'City' : 'Country'} name={kind === 'cities' ? 'cityId' : 'countryCode'} initial={params.get(kind === 'cities' ? 'cityId' : 'countryCode') ?? ''} required /></div>
        <DiscoveryStay stay={stay} onEdit={edited} />
        <Button appearance="product" tone="primary" density="large" className={`aero-search-action ${workspace.searchButton}`} type="submit">Search hotels <ArrowRight aria-hidden="true" /></Button>
      </div>
      {error && <p role="alert" className="notice error">{error}</p>}
    </form>
    {hasStay || hasFilters ? <div className={workspace.resultsLayout}>
      <HotelFilters key={query} params={params} hasFilters={hasFilters} />
      {hasStay && <section className={workspace.results} id="hotel-results" aria-label="Available hotels"><h2>Places to stay.</h2><Results query={query} stay={stay} state={results} /></section>}
    </div> : null}
  </div></ValidationScope>;
}
