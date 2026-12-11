'use client';

import { ValidationScope, ValidatedInput, ValidatedSelect, ValidatedDateField, validationFailure } from '../foundation/validation-scope';

import Link from 'next/link';
import { AirportPicker } from './airport-picker';
import { FilterRail, FilterGroup, FilterApply, ResultsHeading, SearchSummary, SearchCounter } from '../../components/ui/discovery-patterns';
import patterns from '../../components/ui/discovery-patterns.module.css';
import { Breadcrumb } from '../../components/ui/breadcrumb';
import { TicketSurface } from '../../components/ui/ticket-surface';
import { ProductDisclosure, TransactionHeading, TransactionLedger } from '../../components/ui/product-workflow';
import { FloatingReview } from '../../components/ui/floating-review';
import { Button, ButtonLink } from '../../components/ui/button';
import { SelectionGroup, SelectionOption } from '../../components/ui/form-controls';
import { OpticalSegmentedControl } from '../../components/ui/optical-segmented-control';
import atmosphere from '../../components/aero-atmosphere.module.css';
import Image from 'next/image';
import { ArrowLeftRight, ArrowRight, Check, Luggage, Plane, ShieldCheck, Ticket } from 'lucide-react';
import { Fragment, useEffect, useId, useRef, useState, type ReactNode, type FormEvent, type ReactElement } from 'react';
import type { ReferenceItem, ApiFieldError } from '../../lib/api';
import { airportDirectory, cabinClasses, flightError, readable, formatPlatformMoney, type Flight, type Page, type SearchResults, type SegmentChoice } from '../../lib/flight-api';
import styles from '../booking-browse.module.css';
import discovery from '../catalog-discovery.module.css';
import workspace from './flight-workspace.module.css';
import detail from './flight-detail.module.css';
import { FlightTimes, Pager, ReadNotice, Tiers, useTravelRead } from './travel-ui';

export function AirportFields({ from, to }: { from: string; to: string }): ReactElement {
  const [airports, setAirports] = useState<ReferenceItem[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    void airportDirectory(abort.signal).then(items => { if (!abort.signal.aborted) setAirports(items); }, cause => { if (!abort.signal.aborted) setError(flightError(cause)); });
    return () => abort.abort();
  }, []);
  return <>{[['From airport','departureAirportCode',from], ['To airport','arrivalAirportCode',to]].map(([label, name, value]) => <label key={name}>{label}<ValidatedInput name={name} defaultValue={value} list="flight-airports" placeholder="Airport code" autoCapitalize="characters" required maxLength={20}/></label>)}
    <datalist id="flight-airports">{airports.map(a => <option key={a.id} value={a.id}>{a.name} · {a.cityId}, {a.countryCode} · {a.timeZone}</option>)}</datalist><ReadNotice pending={false} error={error}/></>;
}
function searchQuery(initial: string): URLSearchParams {
  const source = new URLSearchParams(initial);
  const query = new URLSearchParams();
  for (const key of ['departureAirportCode','arrivalAirportCode','departureDate','returnDate','passengerCount','cabinClass','sort','minPriceMinor','maxPriceMinor','page']) {
    const value = source.get(key)?.trim();
    if (value) query.set(key, value);
  }
  if (!query.has('passengerCount')) query.set('passengerCount','1');
  return query;
}
interface FlightSelection extends SegmentChoice { flightNumber: string; fareMinor: number }

function Carrier({ flight, headingId }: { flight: Flight; headingId: string }): ReactElement {
  return <div className={discovery.carrier}>
    <span className={`${discovery.carrierMark}${flight.airline.logo ? '' : ` ${workspace.carrierFallback}`}`} aria-hidden="true">
      {flight.airline.logo ? <Image src={flight.airline.logo.url} alt="" width={34} height={34} unoptimized /> : <Plane size={20} />}
    </span>
    <div className={discovery.carrierName}>
      <h3 id={headingId}><Link href={'/flights/' + flight.id}>{flight.airline.name} · {flight.flightNumber}</Link></h3>

    </div>
  </div>;
}

function JourneyTimeline({ flight }: { flight: Flight }): ReactElement {
  const departure = flight.departureLocal;
  const arrival = flight.arrivalLocal;
  return <div className={`${discovery.timeline} ${workspace.resultTimeline}`}>
    <div className={discovery.endpoint}>
      <time dateTime={departure.date + 'T' + departure.time + departure.utcOffset}>{departure.time}</time>
      <strong>{flight.departureAirport.id}</strong>
      <span className="sr-only">{departure.date}</span>
    </div>
    <DetailTrajectory flight={flight}/>
      <div className={discovery.endpoint}>
      <time dateTime={arrival.date + 'T' + arrival.time + arrival.utcOffset}>{arrival.time}</time>
      <strong>{flight.arrivalAirport.id}</strong>
      {arrival.date !== departure.date
        ? <span>{arrival.date}</span>
        : <span className="sr-only">{arrival.date}</span>}
    </div>
  </div>;
}


function Options({
  title, headingId, page, choice, select, review
}: {
  title: string;
  headingId: string;
  page: Page<Flight>;
  choice: FlightSelection | null;
  select: (choice: FlightSelection) => void;
  review?: ReactNode;
}): ReactElement {
  return (
    <section className={`${styles.resultSection} ${workspace.resultSection}`}>
      <ResultsHeading title={title} id={headingId} count={`${page.total} matching ${page.total === 1 ? 'flight' : 'flights'}`}/>

      {page.items.length ? (
        <SelectionGroup appearance="product" className={styles.stack}>
          <legend className="sr-only">
            Select {title.toLowerCase()} and cabin
          </legend>

          {page.items.map(f => (
            <Fragment key={f.id}>
              <TicketSurface
                className={workspace.ticket}
                selected={choice?.flightId === f.id}
                journey={<>
                  <Carrier flight={f} headingId={headingId + '-' + f.id}/>
                  <JourneyTimeline flight={f}/>

                  <ProductDisclosure
                    title="Flight details"
                    summaryLabel="Details: airports and time zones"
                    variant="compact"
                    className={workspace.resultDetails}
                  >
                    <div className={workspace.airportDetailsGrid}>
                      {[
                        {
                          airport: f.departureAirport,
                          local: f.departureLocal,
                          label: 'Departure'
                        },
                        {
                          airport: f.arrivalAirport,
                          local: f.arrivalLocal,
                          label: 'Arrival'
                        }
                      ].map(({ airport, local, label }) => (
                        <div key={airport.id}>
                          <span>{label} · {airport.id}</span>
                          <strong>{airport.name}</strong>
                          <time dateTime={
                            local.date + 'T' + local.time + local.utcOffset
                          }>
                            {local.date} · {local.time}
                          </time>
                          <small>
                            {airport.timeZone} · UTC{local.utcOffset}
                          </small>
                        </div>
                      ))}
                    </div>
                  </ProductDisclosure>
                </>}
                stub={
                  <div className={`${discovery.fareList} ${workspace.fares}`}>
                    {f.cabins.map(c => (
                      <SelectionOption key={c.cabinClass}>
                        <input
                          type="radio"
                          name={title}
                          aria-describedby={headingId + '-' + f.id}
                          checked={
                            choice?.flightId === f.id &&
                            choice.cabinClass === c.cabinClass
                          }
                          onChange={() => select({
                            flightId: f.id,
                            flightNumber: f.flightNumber,
                            cabinClass: c.cabinClass,
                            fareMinor: c.fareMinor
                          })}
                        />
                        <span>
                          {readable(c.cabinClass)}
                          <small>
                            {c.availableSeats} {c.availableSeats === 1
                              ? 'seat' : 'seats'} available
                          </small>
                        </span>
                        <span className={workspace.farePrice}>
                          <strong>{formatPlatformMoney(c.fareMinor)}</strong>
                          <small>per adult</small>
                        </span>
                      </SelectionOption>
                    ))}
                  </div>
                }
              />
              {choice?.flightId === f.id && review}
            </Fragment>
          ))}
        </SelectionGroup>
      ) : (
        <div className={workspace.empty}>
          <Plane size={28} aria-hidden="true"/>
          <h3>No matching flights</h3>
          <p>Try a different date, route or fare range, then search again.</p>
        </div>
      )}
    </section>
  );
}

function summaryDate(value: string | null): string {
  if (!value) return '';
  const date = new Date(value + 'T00:00:00Z');

  return Number.isNaN(date.valueOf())
    ? value
    : new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC'
    }).format(date);
}

const flightSearchFields = { SAME_AIRPORTS: 'arrivalAirportCode', INVALID_RETURN_DATE: 'returnDate', INVALID_PASSENGER_COUNT: 'passengerCount', INVALID_PRICE_RANGE: 'maxPriceMinor' } as const;
export function FlightSearch({ initial }: { initial: string }): ReactElement {
  const [query, setQuery] = useState(() => searchQuery(initial));
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewDirection, setReviewDirection] =
    useState<'outbound' | 'return'>('outbound');
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [outbound, setOutbound] = useState<FlightSelection | null>(null);
  const [inbound, setInbound] = useState<FlightSelection | null>(null);
  const [error, setError] = useState('');
  const [localFields, setLocalFields] = useState<readonly ApiFieldError[]>([]);
  const [readFeedback, setReadFeedback] = useState(true);
  const [searchGeneration, setSearchGeneration] = useState(0);
  function edited(): void { setError(''); setLocalFields([]); setReadFeedback(false); }
  function invalid(field: string, message: string): void { setError(message); setLocalFields(validationFailure(field, message).fieldErrors); setReadFeedback(false); }
  const [roundTrip,setRoundTrip] = useState(query.has('returnDate'));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filterVersion, setFilterVersion] = useState(0);
  const [departureDate, setDepartureDate] = useState(query.get('departureDate') || '');
  const [returnDate, setReturnDate] = useState(query.get('returnDate') || '');
  const [fromInput, setFromInput] = useState(query.get('departureAirportCode') || '');
  const [toInput, setToInput] = useState(query.get('arrivalAirportCode') || '');
  const [passengers, setPassengers] = useState(query.get('passengerCount') || '1');
  const [directory, setDirectory] = useState<{ airports: ReferenceItem[]; pending: boolean; unavailable: boolean }>({ airports: [], pending: true, unavailable: false });
  useEffect(() => {
    const abort = new AbortController();
    void airportDirectory(abort.signal).then(airports => {
      if (!abort.signal.aborted) setDirectory({ airports, pending: false, unavailable: false });
    }, () => { if (!abort.signal.aborted) setDirectory({ airports: [], pending: false, unavailable: true }); });
    return () => abort.abort();
  }, []);
  const ready = ['departureAirportCode','arrivalAirportCode','departureDate'].every(key => query.has(key));
  const pageNavigation = useRef(false);
  const results = useTravelRead<SearchResults>(ready ? '/flights/search?' + query.toString() : null, searchGeneration, flightSearchFields);
  const page = results.data?.outbound;
  const back = results.data?.return;
  const returnRequired = query.has('returnDate');



  const hasFilters = query.has('cabinClass') || query.has('minPriceMinor') || query.has('maxPriceMinor')
    || (query.has('sort') && query.get('sort') !== 'DepartureAsc');
  useEffect((): void => {
    if (!pageNavigation.current || results.pending) return;
    pageNavigation.current = false;
    document.getElementById(page ? 'outbound-flights' : 'flight-results-error')?.focus();
  }, [page, results.pending]);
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
      if (key === 'minPrice' || key === 'maxPrice') next.set(key + 'Minor', String(Math.round(Number(value) * 100)));
      else next.set(key, key.endsWith('AirportCode') ? value.toUpperCase() : value);
    }
    if (next.has('minPriceMinor') && next.has('maxPriceMinor') && Number(next.get('minPriceMinor')) > Number(next.get('maxPriceMinor'))) { invalid('maxPriceMinor', 'Minimum fare must be less than or equal to maximum fare.');
      const group = document.querySelector('[name="maxPrice"]')?.closest('details');
      if (group) group.open = true;
      setFiltersOpen(true); return; }
    if (next.get('departureAirportCode') === next.get('arrivalAirportCode')) { invalid('arrivalAirportCode', 'Choose two different airports for your journey.'); return; }
    setError(''); setLocalFields([]); setReadFeedback(true); setSearchGeneration(value => value + 1); setOutbound(null); setInbound(null); setSearchExpanded(false); update(next);
  }
  const selected = new URLSearchParams({ count: query.get('passengerCount') || '1' });
  if (outbound) { selected.set('out',outbound.flightId); selected.set('cabin',outbound.cabinClass); }
  if (inbound && returnRequired) { selected.set('back',inbound.flightId); selected.set('returnCabin',inbound.cabinClass); }
  function clearFilters(): void {
    const next = new URLSearchParams(query);
    for (const name of ['cabinClass', 'minPriceMinor', 'maxPriceMinor', 'sort', 'page', 'returnPage']) {
      next.delete(name);
    }
    edited();
    setReadFeedback(true);
    setOutbound(null);
    setInbound(null);
    setFilterVersion(version => version + 1);
    update(next);
  }
  function swapAirports(): void {
    edited(); setFromInput(toInput);
    setToInput(fromInput);
  }
  function stepPassengers(delta: number): void {
    edited(); setPassengers(current => String(Math.max(1, (Number.isSafeInteger(Number(current)) && Number(current) > 0 ? Number(current) : 1) + delta)));
  }
  const fromCode = query.get('departureAirportCode') || '';
  const toCode = query.get('arrivalAirportCode') || '';
  const listedFare = (outbound?.fareMinor ?? 0) + (returnRequired ? inbound?.fareMinor ?? 0 : 0);

  function renderSelection(headingId?: string): ReactElement {
    return <>

          <div>
            {headingId && <h2 id={headingId}>Your selection</h2>}
            {outbound && <p>Outbound: {outbound.flightNumber} · {readable(outbound.cabinClass)}</p>}{inbound && <p>Return: {inbound.flightNumber} · {readable(inbound.cabinClass)}</p>}
            {returnRequired && (!outbound || !inbound) && <p>Choose {outbound ? 'a return' : 'an outbound'} flight to continue.</p>}
          </div>
          <div className={workspace.selectionFare}><span>Selected adult fare</span><strong>{formatPlatformMoney(listedFare)}</strong></div>
          {page && outbound && (!returnRequired || inbound) && <ButtonLink
            tone="primary"
            className={workspace.continue}
            href={'/flights/book?' + selected.toString()}
          >
            Continue to passenger details
            <ArrowRight aria-hidden="true"/>
          </ButtonLink>}

    </>;
  }

  const outboundVisible = Boolean(
    outbound && page?.items.some(f => f.id === outbound.flightId)
  );
  const inboundVisible = Boolean(
    inbound && back?.items.some(f => f.id === inbound.flightId)
  );

  const reviewLocation =
    reviewDirection === 'return' && inboundVisible ? 'return' :
    reviewDirection === 'outbound' && outboundVisible ? 'outbound' :
    outboundVisible ? 'outbound' :
    inboundVisible ? 'return' : null;

  const reviewNode = (outbound || inbound) ? (
    <div data-aero-flight-selection="">
      <FloatingReview
        title="Your selection"
        presentation="inline"
        layout="progression"
        open={reviewOpen}
        onOpenChange={setReviewOpen}
      >
        {renderSelection()}
      </FloatingReview>
    </div>
  ) : null;

  return <ValidationScope errors={localFields.length ? localFields : readFeedback ? results.fields : []}><main onChange={edited} id="main" tabIndex={-1} className={`community-main aero-discovery-page aero-discovery-layout ${styles.page} ${workspace.page} ${atmosphere.atmosphere} ${atmosphere.optics}`}
      data-aero-flight-search="" data-aero-flight-journey=""
      data-aero-optics="product"
      data-aero-scene="orbital"
      data-aero-layout="compact"
      data-results={ready}
      data-search-expanded={searchExpanded}>
    <header className={`aero-discovery-heading ${workspace.heading}`} data-aero-heading-density={ready ? 'compact' : undefined}>
      <div>
        <Breadcrumb ancestors={ready ? [{ label: 'Flights', href: '/flights' }] : []} current={ready ? 'Search results' : 'Flights'}/>
        <h1>{ready ? <>{fromCode} <ArrowRight className={workspace.headingArrow} aria-label="to"/> <em>{toCode}</em></> : <>Beyond the <em>horizon.</em></>}</h1>
      </div>
      <ButtonLink tone="secondary" className={workspace.bookingLink} href="/flights/bookings"><Ticket aria-hidden="true"/> My flight bookings <ArrowRight aria-hidden="true"/></ButtonLink>
    </header>

    {ready && <SearchSummary title={`${fromCode} → ${toCode}`} description={<>{summaryDate(query.get('departureDate'))}{returnRequired && ' – ' + summaryDate(query.get('returnDate'))}{' · '}{query.get('passengerCount') || '1'} {Number(query.get('passengerCount') || '1') === 1 ? 'passenger' : 'passengers'}</>} expanded={searchExpanded} controlsId="flight-search-form" onToggle={() => setSearchExpanded(value => !value)}/>}

    <form id="flight-search-form" onInvalidCapture={() => setSearchExpanded(true)} className={`aero-search-console aero-optical ${workspace.console}`} data-aero-material="console" data-aero-console-density="compact" onSubmit={search} aria-label="Flight search">
      <div className={workspace.tripRow}>
        <OpticalSegmentedControl<'one' | 'round'>
          label="Trip type"
          value={roundTrip ? 'round' : 'one'}
          options={[
            { value: 'one', label: 'One way' },
            { value: 'round', label: 'Round trip' }
          ]}
          onChange={value => { edited(); setRoundTrip(value === 'round'); }}
        />

      </div>
      <div className={workspace.searchGrid} data-round={roundTrip}>
        <div className={workspace.airports}>
          <AirportPicker name="departureAirportCode" label="From airport" value={fromInput} change={value => { edited(); setFromInput(value); }} {...directory}/>
          <AirportPicker name="arrivalAirportCode" label="To airport" value={toInput} change={value => { edited(); setToInput(value); }} {...directory}/>
          <Button appearance="product" tone="secondary"
            className={workspace.swap}
            aria-label="Swap departure and arrival airports"
            onClick={swapAirports}>
            <ArrowLeftRight aria-hidden="true"/>
          </Button>
        </div>
        <div className={`aero-console-field ${workspace.searchField}`}><ValidatedDateField name="departureDate" label="Departure date"
          value={departureDate} minimum="" onChange={value => { edited(); setDepartureDate(value); }} /></div>
        {roundTrip && <div className={`aero-console-field ${workspace.searchField}`}><ValidatedDateField name="returnDate" label="Return date"
          value={returnDate} minimum={departureDate} onChange={value => { edited(); setReturnDate(value); }} /></div>}
        <SearchCounter id="flight-passenger-count" label="Passengers" className={`${workspace.searchField} ${workspace.passengerField}`} decrementLabel="Remove a passenger" incrementLabel="Add a passenger" atMinimum={Number(passengers) <= 1} onStep={stepPassengers}>
          <ValidatedInput id="flight-passenger-count" name="passengerCount" type="number" min="1" step="1" required value={passengers} onChange={event => setPassengers(event.target.value)}/>
        </SearchCounter>
        <Button appearance="product" tone="primary"
          density="large" type="submit"
          className={`aero-search-action ${workspace.searchButton}`}>
          Search flights <ArrowRight aria-hidden="true"/>
        </Button>
      </div>
    </form>

    <div className={patterns.columns} data-ready={ready}>
      <FilterRail label="Flight filters" hidden={!ready} applied={hasFilters} expanded={filtersOpen} controlsId="flight-filter-controls" revision={filterVersion} onExpandedChange={setFiltersOpen}>
        <FilterGroup title="Cabin class" defaultOpen>
          <label><span className="sr-only">Cabin</span><ValidatedSelect appearance="product" form="flight-search-form" name="cabinClass" defaultValue={query.get('cabinClass') || ''}><option value="">All cabins</option>{cabinClasses.map(c=><option key={c} value={c}>{readable(c)}</option>)}</ValidatedSelect></label>
        </FilterGroup>
        <FilterGroup title="Adult fare · EGP" defaultOpen columns="pair">
          <label>Minimum<ValidatedInput validationField="minPriceMinor" appearance="product" form="flight-search-form" type="number" min="0" step="0.01" name="minPrice" placeholder="Any" defaultValue={query.has('minPriceMinor') ? Number(query.get('minPriceMinor')) / 100 : ''}/></label>
          <label>Maximum<ValidatedInput validationField="maxPriceMinor" appearance="product" form="flight-search-form" type="number" min="0" step="0.01" name="maxPrice" placeholder="Any" defaultValue={query.has('maxPriceMinor') ? Number(query.get('maxPriceMinor')) / 100 : ''}/></label>
        </FilterGroup>
        <FilterGroup title="Sort by" defaultOpen={query.has('sort')}>
          <label><span className="sr-only">Sort by</span><ValidatedSelect appearance="product" form="flight-search-form" name="sort" defaultValue={query.get('sort') || 'DepartureAsc'}><option value="DepartureAsc">Earliest departure</option><option value="PriceAsc">Lowest fare</option><option value="PriceDesc">Highest fare</option><option value="DurationAsc">Shortest duration</option></ValidatedSelect></label>
        </FilterGroup>
        <FilterApply form="flight-search-form"/>
        {hasFilters && <Button appearance="product" tone="quiet" onClick={clearFilters}>Clear filters</Button>}
      </FilterRail>

      <div className={workspace.results}>
        {!reviewLocation && reviewNode}
        <div
          className={workspace.resultsViewport}
          data-aero-flight-results-list=""
          role="region"
          aria-label="Flight search results"
        >
        {(results.pending || error || results.error) && <div id="flight-results-error" tabIndex={-1}><ReadNotice pending={results.pending} error={error || results.error}/></div>}
        {!ready && <div className={workspace.startGuide}>
          <h2>Available departures</h2>
          <p>Choose your airports and travel dates to compare available flights.</p>
        </div>}
        {page && <><Options title="Outbound flights" headingId="outbound-flights" page={page} choice={outbound}
          review={reviewLocation === 'outbound' ? reviewNode : undefined}
          select={choice => {
            setReviewDirection('outbound');
            setOutbound(choice);
            setReviewOpen(true);
          }}/>
          {back && <Options title="Return flights" headingId="return-flights" page={back} choice={inbound}
          review={reviewLocation === 'return' ? reviewNode : undefined}
          select={choice => {
            setReviewDirection('return');
            setInbound(choice);
            setReviewOpen(true);
          }}/>}
          <Pager result={back && back.total > page.total ? back : page} change={n => {
            pageNavigation.current = true;
            const next = new URLSearchParams(query);
            next.set('page', String(n));
            update(next);
          }}/>
        </>}
        </div>
      </div>
    </div>
  </main></ValidationScope>;
}

/** A lightweight schematic, never a geographic map or a seat-availability display. */
function DetailOrbit({ flight }: { flight: Flight }): ReactElement {
  const id = useId();
  return <div className={detail.orbit} aria-hidden="true">
    <svg viewBox="0 0 300 148" focusable="false">
      <defs>
        <linearGradient id={`${id}-rim`} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="var(--aero-afterglow-1)"/>
          <stop offset="48%" stopColor="var(--aero-horizon-3)"/>
          <stop offset="85%" stopColor="var(--aero-horizon-4)"/>
          <stop offset="100%" stopColor="var(--aero-horizon-2)"/>
        </linearGradient>
        <radialGradient id={`${id}-planet`} cx="62%" cy="12%" r="87%">
          <stop offset="0%" stopColor="var(--aero-afterglow-2)" stopOpacity=".35"/>
          <stop offset="100%" stopColor="var(--aero-afterglow-1)" stopOpacity=".04"/>
        </radialGradient>
      </defs>
      <g transform="translate(150 75) rotate(-18)">
        <circle r="61" fill={`url(#${id}-planet)`} stroke={`url(#${id}-rim)`} strokeOpacity=".72"/>
        <g fill="none" stroke="var(--aero-afterglow-3)" strokeOpacity=".36" strokeWidth=".75">
          <ellipse rx="25" ry="61"/><ellipse rx="46" ry="61"/>
          <ellipse rx="61" ry="20"/><ellipse rx="51" ry="14" cy="-33"/><ellipse rx="51" ry="14" cy="33"/>
          <path d="M-61 0 H61 M0 -61 V61"/>
        </g>
      </g>
      <path className={detail.orbitPath} d="M48 106 Q137 -24 248 45" fill="none" stroke={`url(#${id}-rim)`} strokeWidth="1.6" strokeDasharray="4 5" strokeLinecap="round"/>
      <circle cx="48" cy="106" r="4" fill="var(--aero-horizon-4)"/><circle cx="248" cy="45" r="4" fill="var(--aero-horizon-2)"/>
      <path d="M154 29 L170 25 L161 38 L159 32 Z" fill="var(--aero-horizon-4)"/>
      <text x="43" y="123" textAnchor="middle">{flight.departureAirport.id}</text><text x="253" y="33" textAnchor="middle">{flight.arrivalAirport.id}</text>
    </svg>
  </div>;
}

function DetailTrajectory({ flight }: { flight: Flight }): ReactElement {
  const id = useId();
  return <div className={detail.trajectory}>
    <span>{Math.floor(flight.durationMinutes / 60)}h {flight.durationMinutes % 60}m</span>
    <svg viewBox="0 0 200 40" aria-hidden="true" focusable="false">
      <defs><linearGradient id={`${id}-arc`}><stop stopColor="var(--aero-afterglow-3)"/><stop offset="65%" stopColor="var(--aero-horizon-3)"/><stop offset="100%" stopColor="var(--aero-horizon-2)"/></linearGradient></defs>
      <path className={detail.arcPath} d="M5 33 Q100 -20 195 33" stroke={`url(#${id}-arc)`} strokeWidth="1.5" strokeDasharray="3 4" strokeLinecap="round" fill="none"/>
      <circle cx="5" cy="33" r="3" fill="var(--aero-afterglow-3)"/><circle cx="195" cy="33" r="3" fill="var(--aero-horizon-2)"/>
      <path d="M91 10 L110 6 L101 19 L98 12 Z" fill="var(--aero-horizon-3)"/>
    </svg>
    <span>Local times</span>
  </div>;
}

/** Flight detail is a decision workspace; inventory and quoted prices remain server-owned. */
export function FlightDetail({id}: {id:string}): ReactElement {
  const result = useTravelRead<Flight>('/flights/'+encodeURIComponent(id),0);
  const f = result.data;
  const [choice, setChoice] = useState<SegmentChoice | null>(null);
  const [cities, setCities] = useState<ReferenceItem[]>([]);
  useEffect(() => {
    const abort = new AbortController();
    void airportDirectory(abort.signal).then(items => {
      if (!abort.signal.aborted) setCities(items);
    }, () => { /* Airport codes remain valid if reference data is unavailable. */ });
    return () => abort.abort();
  }, []);
  const bookable = Boolean(f && f.status === 'Scheduled' && f.airline.bookable);
  const selected = f && bookable && choice && choice.flightId === f.id
    ? f.cabins.find(c => c.cabinClass === choice.cabinClass && c.availableSeats > 0) : undefined;
  const from = f?.departureAirport;
  const to = f?.arrivalAirport;
  const cityLabel = (code: string | undefined): string => {
    if (!code) return '';
    const city = cities.find(airport => airport.id === code)?.cityId;
    return city ? city.split(/[_-]+/).filter(Boolean).map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join(' ') : code;
  };
  const available = f && bookable ? f.cabins.filter(c => c.availableSeats > 0).length : 0;
  return <main id="main" tabIndex={-1} data-aero-flight-journey="" data-aero-optics="actions" data-aero-scene="orbital" className={`community-main ${styles.page} ${detail.page}`}>
    <TransactionHeading
      ancestors={[{label:'Search flights',href:'/flights'}]}
      current="Flight details"
      titleClassName={detail.routeTitle}
      title={f ? <>{cityLabel(from?.id)} <ArrowRight className={detail.headingArrow} aria-label="to"/> <em>{cityLabel(to?.id)}.</em></> : 'Your flight'}
      description={f && <p>{from?.name} to {to?.name} · {f.departureLocal.date}</p>}
      action={f && <div className={detail.identity}>
        <div className={detail.carrierIcon}>{f.airline.logo ? <Image src={f.airline.logo.url} alt="" width={40} height={40} unoptimized/> : <Plane size={23} aria-hidden="true"/>}</div>
        <div><Link href={'/flights/airlines/'+f.airline.id}>{f.airline.name}</Link><p>{f.flightNumber} · {readable(f.status)}</p></div>
      </div>}
    />
    <ReadNotice {...result}/>
    {f && <>
      <div className={detail.columns}>
        <div className={detail.mainColumn}>
          <section className={detail.journey} aria-labelledby="flight-schedule-title">
            <div className={detail.sectionTop}><h2 id="flight-schedule-title">Your journey</h2></div>
            <div className={detail.journeyTimeline}>
              <div className={detail.endpoint}><time dateTime={f.departureLocal.date + 'T' + f.departureLocal.time + f.departureLocal.utcOffset}>{f.departureLocal.time}</time><strong>{from?.id}</strong><span>{from?.name}</span><span>{f.departureLocal.date}</span></div>
              <DetailTrajectory flight={f}/>
              <div className={detail.endpoint}><time dateTime={f.arrivalLocal.date + 'T' + f.arrivalLocal.time + f.arrivalLocal.utcOffset}>{f.arrivalLocal.time}</time><strong>{to?.id}</strong><span>{to?.name}</span><span>{f.arrivalLocal.date}</span></div>
            </div>
            <details className={detail.disclosure}><summary>Airport and time zone details</summary><div className={styles.flightTimes}><FlightTimes flight={f}/></div></details>
          </section>
          <section className={detail.cabinSection} aria-labelledby="flight-cabins-title">
            <div className={detail.sectionTop}><h2 id="flight-cabins-title">Choose your cabin.</h2><span>{available} {available === 1 ? 'cabin' : 'cabins'} available</span></div>
            <p className={detail.lede}>Compare fares, included baggage and remaining seats before you continue.</p>
            {f.cabins.length > 0 ? <fieldset className={detail.cabinGrid}>
              <legend className="sr-only">Select a cabin</legend>
              {f.cabins.map(c => {
                const enabled = Boolean(bookable && c.availableSeats > 0);
                const checked = selected?.cabinClass === c.cabinClass;
                return <label key={c.cabinClass} className={detail.cabin} data-aero-transaction-option="" data-selected={checked} data-available={enabled}>
                  <span className={detail.cabinTop}><span className={detail.cabinName}>{readable(c.cabinClass)}</span><input type="radio" name="detail-cabin" checked={checked} disabled={!enabled} onChange={() => setChoice({flightId:f.id,cabinClass:c.cabinClass})}/></span>
                  <span className={detail.cabinPrice}>{formatPlatformMoney(c.fareMinor)}</span>
                  <span className={detail.caption}>Adult fare</span>
                  <span className={detail.cabinFacts}><span><Luggage size={17} aria-hidden="true"/> {c.freeBagCount} included {c.freeBagCount === 1 ? 'bag' : 'bags'} · {c.maxBagWeightKg} kg each</span><span><Check size={17} aria-hidden="true"/> {c.availableSeats} {c.availableSeats === 1 ? 'seat' : 'seats'} remaining</span></span>
                  <span className={detail.cabinAction}>{checked ? 'Selected' : enabled ? 'Select cabin' : 'Unavailable'} {checked ? <Check size={16} aria-hidden="true"/> : enabled ? <ArrowRight size={16} aria-hidden="true"/> : null}</span>
                </label>;
              })}
            </fieldset> : <p role="status" className={detail.lede}>No cabins are listed for this flight.</p>}
            {!available && <p role="status" className={detail.unavailable}>This flight is not currently available for booking.</p>}
          </section>
        </div>
        <TransactionLedger className={detail.summary} aria-labelledby="flight-selection-title">
          <h2 id="flight-selection-title">Your selection</h2>
          <DetailOrbit flight={f}/>
          <p className={detail.railRoute}>{from?.id} <ArrowRight size={19} aria-label="to"/> {to?.id}</p>
          <p className={detail.lede}>{f.airline.name} · {f.flightNumber}</p>
          <dl className={detail.summaryFacts}>
            <div><dt>Departure</dt><dd>{f.departureLocal.date} · {f.departureLocal.time}</dd></div>
            <div><dt>Arrival</dt><dd>{f.arrivalLocal.date} · {f.arrivalLocal.time}</dd></div>
            <div><dt>Cabin</dt><dd>{selected ? readable(selected.cabinClass) : 'Not selected'}</dd></div>
          </dl>
          <div className={detail.summaryTotal} aria-live="polite"><span>Selected adult fare</span><strong key={selected?.cabinClass ?? 'none'}>{selected ? formatPlatformMoney(selected.fareMinor) : '—'}</strong></div>
          {selected ? <ButtonLink tone="primary" className={detail.continue} href={'/flights/book?' + new URLSearchParams({out:f.id,cabin:selected.cabinClass,count:'1'}).toString()}>Continue <ArrowRight size={17} aria-hidden="true"/></ButtonLink>
            : <><button type="button" className={`secondary ${detail.continue}`} disabled>Continue <ArrowRight size={17} aria-hidden="true"/></button><p className={detail.summaryHint}>{available ? 'Select a cabin to continue.' : 'Search for another available flight.'}</p></>}
          <p className={detail.caption}>Final pricing is calculated when you review your booking. Times are local to each airport.</p>
        </TransactionLedger>
      </div>
      <section className={detail.policies} aria-labelledby="flight-policies-title">
        <h2 id="flight-policies-title">Before you fly</h2>
        <div className={detail.policyGrid}>
          <div><h3><Luggage size={19} aria-hidden="true"/> Extra baggage</h3>{f.airline.baggagePolicy ? <p>Extra bags cost <strong>{formatPlatformMoney(f.airline.baggagePolicy.extraBagUnitPriceMinor)}</strong> each. Maximum {f.airline.baggagePolicy.maxExtraBagCount} per passenger.</p> : <p>Extra baggage policy unavailable.</p>}</div>
          <div><h3><ShieldCheck size={19} aria-hidden="true"/> Cancellation policy</h3>{f.cancellationPolicy ? <Tiers tiers={f.cancellationPolicy.tiers}/> : <p>Policy unavailable.</p>}</div>
        </div>
      </section>
    </>}
  </main>;
}
