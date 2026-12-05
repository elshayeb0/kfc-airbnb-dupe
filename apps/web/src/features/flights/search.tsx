'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import type { ReferenceItem } from '../../lib/api';
import { airportDirectory, cabinClasses, flightError, readable, usd, type Flight, type Page, type SearchResults, type SegmentChoice } from '../../lib/flight-api';
import { CabinFacts, FlightTimes, Pager, ReadNotice, Tiers, TravelFrame, useTravelRead } from './travel-ui';

export function AirportFields({ from, to }: { from: string; to: string }): ReactElement {
  const [airports, setAirports] = useState<ReferenceItem[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    void airportDirectory(abort.signal).then(items => { if (!abort.signal.aborted) setAirports(items); }, cause => { if (!abort.signal.aborted) setError(flightError(cause)); });
    return () => abort.abort();
  }, []);
  return <>{[['From airport','departureAirportCode',from], ['To airport','arrivalAirportCode',to]].map(([label, name, value]) => <label key={name}>{label}<input name={name} defaultValue={value} list="flight-airports" placeholder="Airport code" autoCapitalize="characters" required maxLength={20}/></label>)}
    <datalist id="flight-airports">{airports.map(a => <option key={a.id} value={a.id}>{a.name} · {a.cityId}, {a.countryCode} · {a.timeZone}</option>)}</datalist><ReadNotice pending={false} error={error}/></>;
}
function searchQuery(initial: string): URLSearchParams {
  const source = new URLSearchParams(initial);
  const query = new URLSearchParams();
  for (const key of ['departureAirportCode','arrivalAirportCode','departureDate','returnDate','passengerCount','cabinClass','sort','minPriceUsdMinor','maxPriceUsdMinor','page']) {
    const value = source.get(key)?.trim();
    if (value) query.set(key, value);
  }
  if (!query.has('passengerCount')) query.set('passengerCount','1');
  return query;
}
function Options({ title, page, choice, select }: { title: string; page: Page<Flight>; choice: SegmentChoice | null; select: (choice: SegmentChoice) => void }): ReactElement {
  return <section className="panel"><h2>{title}</h2><p className="muted">{page.total} matching flights</p>
    {page.items.length ? <fieldset><legend className="sr-only">Select {title.toLowerCase()} and cabin</legend>{page.items.map(f => <article key={f.id}><h3><Link href={'/flights/'+f.id}>{f.airline.name} · {f.flightNumber}</Link></h3><FlightTimes flight={f}/>
      {f.cabins.map(c => <label className="consent" key={c.cabinClass}><input type="radio" name={title} checked={choice?.flightId===f.id && choice.cabinClass===c.cabinClass} onChange={() => select({flightId:f.id, cabinClass:c.cabinClass})}/>
        {readable(c.cabinClass)} · {usd(c.fareUsdMinor)} per adult · {c.availableSeats} seats</label>)}</article>)}</fieldset> : <p className="empty-state">No flights found on this page.</p>}</section>;
}
export function FlightSearch({ initial }: { initial: string }): ReactElement {
  const [query, setQuery] = useState(() => searchQuery(initial));
  const [outbound, setOutbound] = useState<SegmentChoice | null>(null);
  const [inbound, setInbound] = useState<SegmentChoice | null>(null);
  const [error, setError] = useState('');
  const [roundTrip,setRoundTrip] = useState(query.has('returnDate'));
  const ready = ['departureAirportCode','arrivalAirportCode','departureDate'].every(key => query.has(key));
  const results = useTravelRead<SearchResults>(ready ? '/flights/search?' + query.toString() : null, 0);
  const page = results.data?.outbound;
  const back = results.data?.return;
  const returnRequired = query.has('returnDate');
  function update(next: URLSearchParams): void {
    setQuery(next);
    window.history.replaceState(null, '', '/flights?' + next.toString());
  }
  function search(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next = new URLSearchParams();
    for (const [key, raw] of form) {
      const value = String(raw).trim();
      if (!value) continue;
      if (key === 'minPrice' || key === 'maxPrice') next.set(key + 'UsdMinor', String(Math.round(Number(value) * 100)));
      else next.set(key, key.endsWith('AirportCode') ? value.toUpperCase() : value);
    }
    if (next.has('minPriceUsdMinor') && next.has('maxPriceUsdMinor') && Number(next.get('minPriceUsdMinor')) > Number(next.get('maxPriceUsdMinor'))) { setError('Minimum fare must be less than or equal to maximum fare.'); return; }
    setError(''); setOutbound(null); setInbound(null); update(next);
  }
  const selected = new URLSearchParams({ count: query.get('passengerCount') || '1' });
  if (outbound) { selected.set('out',outbound.flightId); selected.set('cabin',outbound.cabinClass); }
  if (inbound && returnRequired) { selected.set('back',inbound.flightId); selected.set('returnCabin',inbound.cabinClass); }
  return <TravelFrame title="Find a flight"><nav className="action-row"><Link href="/flights/bookings">My flight bookings</Link></nav>
    <form className="panel" onSubmit={search}><div className="domain-grid"><AirportFields from={query.get('departureAirportCode') || ''} to={query.get('arrivalAirportCode') || ''}/>
      <label>Departure date<input type="date" name="departureDate" required defaultValue={query.get('departureDate') || ''}/></label>
      <label>Trip type<select value={roundTrip ? 'round' : 'one'} onChange={e=>setRoundTrip(e.target.value==='round')}><option value="one">One way</option><option value="round">Round trip</option></select></label>
      {roundTrip && <label>Return date<input type="date" name="returnDate" required defaultValue={query.get('returnDate') || ''}/></label>}
      <label>Passengers<input name="passengerCount" type="number" min="1" step="1" required defaultValue={query.get('passengerCount') || '1'}/></label>
      <label>Cabin<select name="cabinClass" defaultValue={query.get('cabinClass') || ''}><option value="">All cabins</option>{cabinClasses.map(c=><option key={c} value={c}>{readable(c)}</option>)}</select></label>
      <label>Minimum adult fare (USD)<input type="number" min="0" step="0.01" name="minPrice" defaultValue={query.has('minPriceUsdMinor') ? Number(query.get('minPriceUsdMinor')) / 100 : ''}/></label>
      <label>Maximum adult fare (USD)<input type="number" min="0" step="0.01" name="maxPrice" defaultValue={query.has('maxPriceUsdMinor') ? Number(query.get('maxPriceUsdMinor')) / 100 : ''}/></label>
      <label>Sort by<select name="sort" defaultValue={query.get('sort') || 'DepartureAsc'}><option value="DepartureAsc">Earliest departure</option><option value="PriceAsc">Lowest fare</option><option value="PriceDesc">Highest fare</option><option value="DurationAsc">Shortest duration</option></select></label>
    </div><button>Search flights</button></form><ReadNotice pending={results.pending} error={error || results.error}/>
    {page && <><Options title="Outbound flights" page={page} choice={outbound} select={setOutbound}/>{back && <Options title="Return flights" page={back} choice={inbound} select={setInbound}/>}
      <Pager result={back && back.total > page.total ? back : page} change={n => { const next = new URLSearchParams(query); next.set('page', String(n)); update(next); }}/>
      {outbound && (!returnRequired || inbound) && <Link className="button-link" href={'/flights/book?' + selected.toString()}>Continue to passenger details</Link>}</>}
  </TravelFrame>;
}

export function FlightDetail({id}: {id:string}): ReactElement {
  const result = useTravelRead<Flight>('/flights/'+encodeURIComponent(id),0);
  const f = result.data;
  return <TravelFrame title={f?.flightNumber || 'Flight details'}><Link href="/flights">Search flights</Link><ReadNotice {...result}/>
    {f && <><section className="panel"><p><Link href={'/flights/airlines/'+f.airline.id}>{f.airline.name}</Link> · {f.status}</p><FlightTimes flight={f}/><h2>Cabins and baggage</h2><CabinFacts flight={f}/>
      {f.airline.baggagePolicy && <p>Extra bags cost {usd(f.airline.baggagePolicy.extraBagUnitPriceUsdMinor)} each. Maximum {f.airline.baggagePolicy.maxExtraBagCount} per passenger.</p>}
      {f.status==='Scheduled' && f.airline.bookable && <div className="action-row">{f.cabins.filter(c=>c.availableSeats>0).map(c=><Link className="button-link" key={c.cabinClass} href={'/flights/book?' + new URLSearchParams({out:f.id, cabin:c.cabinClass, count:'1'}).toString()}>Book {readable(c.cabinClass)}</Link>)}</div>}
    </section><section className="panel"><h2>Cancellation policy</h2>{f.cancellationPolicy ? <Tiers tiers={f.cancellationPolicy.tiers}/> : <p>Policy unavailable.</p>}</section></>}
  </TravelFrame>;
}
