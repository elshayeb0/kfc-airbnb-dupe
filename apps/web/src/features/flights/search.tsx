'use client';

import { ValidationScope, ValidatedInput, ValidatedSelect, ValidatedDateField, useScopedValidation, validationFailure } from '../foundation/validation-scope';

import Link from 'next/link';
import { FloatingReview } from '../../components/ui/floating-review';
import { Button, ButtonLink } from '../../components/ui/button';
import { SelectionGroup } from '../../components/ui/form-controls';
import { OpticalSegmentedControl } from '../../components/ui/optical-segmented-control';
import atmosphere from '../../components/aero-atmosphere.module.css';
import Image from 'next/image';
import { ArrowLeft, ArrowLeftRight, ArrowRight, Check, Luggage, Minus, Plane, PlaneLanding, PlaneTakeoff, Plus, Search, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement } from 'react';
import type { ReferenceItem, ApiFieldError } from '../../lib/api';
import { airportDirectory, cabinClasses, flightError, readable, usd, type Flight, type Page, type SearchResults, type SegmentChoice } from '../../lib/flight-api';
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
/** A named code field with a keyboard-operable airport directory, without a new dependency. */
function AirportPicker({ name, label, value, change, airports, pending, unavailable }: {
  name: string; label: string; value: string; change: (value: string) => void;
  airports: ReferenceItem[]; pending: boolean; unavailable: boolean;
}): ReactElement {
  const id = useId();
  const feedback = useScopedValidation(name);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const term = value.trim().toLowerCase();
  const chosen = airports.find(airport => airport.id.toLowerCase() === term);
  const matches = airports.filter(airport => !term || [airport.id, airport.name, airport.cityId, airport.countryCode].some(part => String(part ?? '').toLowerCase().includes(term)))
    .sort((a, b) => Number(b.id.toLowerCase().startsWith(term)) - Number(a.id.toLowerCase().startsWith(term))).slice(0, 6);
  const activeMatch = active >= 0 ? matches[active] : undefined;
  const Icon = name === 'departureAirportCode' ? PlaneTakeoff : PlaneLanding;
  function choose(airport: ReferenceItem): void {
    change(airport.id);
    setOpen(false);
    setActive(-1);
  }
  return <div className={workspace.airportField} data-open={open}>
    <label htmlFor={id}><Icon size={14} aria-hidden="true"/> {label}</label>
    <input ref={input} id={id} name={name} role="combobox" aria-autocomplete="list" aria-expanded={open}
      aria-controls={`${id}-options`} aria-activedescendant={open && activeMatch ? `${id}-option-${active}` : undefined}
      aria-invalid={feedback.attributes['aria-invalid']} aria-describedby={[`${id}-hint`, feedback.attributes['aria-describedby']].filter(Boolean).join(' ')} autoComplete="off" autoCapitalize="characters" spellCheck={false}
      placeholder="Airport or city" value={value} required pattern="[A-Za-z]{3}" title="Select an airport or enter its three-letter code."
      onFocus={() => { setOpen(true); setActive(-1); }} onBlur={() => { setOpen(false); setActive(-1); }}
      onChange={event => { change(event.target.value); setOpen(true); setActive(-1); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) { event.preventDefault(); setOpen(false); setActive(-1); }
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); setOpen(true);
          if (matches.length) setActive(index => event.key === 'ArrowDown' ? (index + 1) % matches.length : (index <= 0 ? matches.length - 1 : index - 1));
        } else if (event.key === 'Enter' && open && activeMatch) { event.preventDefault(); choose(activeMatch); }
      }}/>
    <span id={`${id}-hint`} className={workspace.airportHint}>{chosen ? chosen.name : 'Name or IATA code'}</span>{feedback.notice}
    <div className={workspace.airportPopup} hidden={!open}>
      <div className={workspace.popupHeading}>{pending ? 'Loading airports…' : unavailable ? 'Airport directory unavailable' : 'Choose an airport'}</div>
      <ul id={`${id}-options`} role="listbox" aria-label={`${label} suggestions`} className={workspace.airportOptions}>
        {matches.map((airport, index) => <li key={airport.id} role="presentation">
          <button type="button" role="option" id={`${id}-option-${index}`} tabIndex={-1} aria-selected={index === active}
            className={`secondary ${workspace.airportOption}`} onPointerDown={event => event.preventDefault()} onClick={() => { input.current?.focus(); choose(airport); }}>
            <span><strong>{airport.name}</strong><small>{airport.cityId} · {airport.countryCode}</small></span><b>{airport.id}</b>
          </button>
        </li>)}
      </ul>
      {!matches.length && !pending && <p className={workspace.popupNote}>{unavailable ? 'You can still enter a three-letter airport code.' : 'No airports match. Try another name or enter the three-letter code.'}</p>}
    </div>
  </div>;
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
interface FlightSelection extends SegmentChoice { flightNumber: string; fareUsdMinor: number }

function Carrier({ flight, headingId }: { flight: Flight; headingId: string }): ReactElement {
  return <div className={discovery.carrier}>
    <span className={discovery.carrierMark} aria-hidden="true">
      {flight.airline.logo ? <Image src={flight.airline.logo.url} alt="" width={34} height={34} unoptimized /> : <Plane size={20} />}
    </span>
    <div className={discovery.carrierName}>
      <h3 id={headingId}><Link href={'/flights/' + flight.id}>{flight.airline.name} · {flight.flightNumber}</Link></h3>
      <p>{flight.departureAirport.name} to {flight.arrivalAirport.name}</p>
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
      <span>{departure.date}</span>
    </div>
    <DetailTrajectory flight={flight}/>
      <div className={discovery.endpoint}>
      <time dateTime={arrival.date + 'T' + arrival.time + arrival.utcOffset}>{arrival.time}</time>
      <strong>{flight.arrivalAirport.id}</strong>
      <span>{arrival.date}</span>
    </div>
  </div>;
}

function Options({ title, headingId, page, choice, select }: { title: string; headingId: string; page: Page<Flight>; choice: FlightSelection | null; select: (choice: FlightSelection) => void }): ReactElement {
  return <section className={`${styles.resultSection} ${workspace.resultSection}`}>
    <div className={workspace.resultHeading}><h2 id={headingId} tabIndex={-1}>{title}</h2><p className="muted" role="status">{page.total} matching {page.total === 1 ? 'flight' : 'flights'}</p></div>
    {page.items.length ? <SelectionGroup appearance="product" className={styles.stack}>
      <legend className="sr-only">Select {title.toLowerCase()} and cabin</legend>
      {page.items.map(f => <article key={f.id} className={`${styles.result} ${discovery.flightOption} ${workspace.flightCard}`} data-selected={choice?.flightId === f.id}>
        <div>
          <Carrier flight={f} headingId={headingId + '-' + f.id} />
          <JourneyTimeline flight={f} />

        </div>
        <div className={`${discovery.fareList} ${workspace.fares}`}>
          {f.cabins.map(c => <label key={c.cabinClass}><input type="radio" name={title} aria-describedby={headingId + '-' + f.id} checked={choice?.flightId===f.id && choice.cabinClass===c.cabinClass} onChange={() => select({flightId:f.id, flightNumber:f.flightNumber, cabinClass:c.cabinClass, fareUsdMinor:c.fareUsdMinor})}/>
            <span>{readable(c.cabinClass)}<small>{c.availableSeats} {c.availableSeats === 1 ? 'seat' : 'seats'} available</small></span>
            <span className={workspace.farePrice}><strong>{usd(c.fareUsdMinor)}</strong><small>per adult</small></span>
          </label>)}
        </div>

        <details className={workspace.resultDetails}>
          <summary aria-label="Details: airports and time zones">
            <Plus className={workspace.detailExpand} aria-hidden="true"/>
            <Minus className={workspace.detailCollapse} aria-hidden="true"/>
            <span>Details</span>
          </summary>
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
        </details>
      </article>)}

    </SelectionGroup> : <div className={workspace.empty}><Plane size={28} aria-hidden="true"/><h3>No matching flights</h3><p>Try a different date, route or fare range, then search again.</p></div>}
  </section>;
}
const flightSearchFields = { SAME_AIRPORTS: 'arrivalAirportCode', INVALID_RETURN_DATE: 'returnDate', INVALID_PASSENGER_COUNT: 'passengerCount', INVALID_PRICE_RANGE: 'maxPriceUsdMinor' } as const;
export function FlightSearch({ initial }: { initial: string }): ReactElement {
  const [query, setQuery] = useState(() => searchQuery(initial));
  const [reviewOpen, setReviewOpen] = useState(false);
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



  const hasFilters = query.has('cabinClass') || query.has('minPriceUsdMinor') || query.has('maxPriceUsdMinor')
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
      if (key === 'minPrice' || key === 'maxPrice') next.set(key + 'UsdMinor', String(Math.round(Number(value) * 100)));
      else next.set(key, key.endsWith('AirportCode') ? value.toUpperCase() : value);
    }
    if (next.has('minPriceUsdMinor') && next.has('maxPriceUsdMinor') && Number(next.get('minPriceUsdMinor')) > Number(next.get('maxPriceUsdMinor'))) { invalid('maxPriceUsdMinor', 'Minimum fare must be less than or equal to maximum fare.'); setFiltersOpen(true); return; }
    if (next.get('departureAirportCode') === next.get('arrivalAirportCode')) { invalid('arrivalAirportCode', 'Choose two different airports for your journey.'); return; }
    setError(''); setLocalFields([]); setReadFeedback(true); setSearchGeneration(value => value + 1); setOutbound(null); setInbound(null); update(next);
  }
  const selected = new URLSearchParams({ count: query.get('passengerCount') || '1' });
  if (outbound) { selected.set('out',outbound.flightId); selected.set('cabin',outbound.cabinClass); }
  if (inbound && returnRequired) { selected.set('back',inbound.flightId); selected.set('returnCabin',inbound.cabinClass); }
  function clearFilters(): void {
    const next = new URLSearchParams(query);
    for (const name of ['cabinClass', 'minPriceUsdMinor', 'maxPriceUsdMinor', 'sort', 'page', 'returnPage']) {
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
  const listedFare = (outbound?.fareUsdMinor ?? 0) + (returnRequired ? inbound?.fareUsdMinor ?? 0 : 0);

  function renderSelection(headingId?: string): ReactElement {
    return <>

          <div>
            {headingId && <h2 id={headingId}>Your selection</h2>}
            {outbound && <p>Outbound: {outbound.flightNumber} · {readable(outbound.cabinClass)}</p>}{inbound && <p>Return: {inbound.flightNumber} · {readable(inbound.cabinClass)}</p>}
            {returnRequired && (!outbound || !inbound) && <p>Choose {outbound ? 'a return' : 'an outbound'} flight to continue.</p>}
          </div>
          <div className={workspace.selectionFare}><span>Selected adult fare</span><strong>{usd(listedFare)}</strong></div>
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

  return <ValidationScope errors={localFields.length ? localFields : readFeedback ? results.fields : []}><main onChange={edited} id="main" tabIndex={-1} className={`community-main ${styles.page} ${workspace.page} ${atmosphere.atmosphere} ${atmosphere.optics}`}
      data-aero-flight-search="" data-aero-flight-journey=""
      data-theme="system">
    <header className={workspace.heading}>
      <div>
        <p className={workspace.kicker}><Plane size={15} aria-hidden="true"/> Flights</p>
        <h1>{ready ? <>{fromCode} <ArrowRight className={workspace.headingArrow} aria-label="to"/> <em>{toCode}</em></> : <>Find your <em>flight.</em></>}</h1>
      </div>
      <Link className={workspace.bookingLink} href="/flights/bookings">My flight bookings <ArrowRight size={16} aria-hidden="true"/></Link>
    </header>

    <form id="flight-search-form" className={workspace.console} onSubmit={search} aria-label="Flight search">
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
        <div className={workspace.searchField}><ValidatedDateField name="departureDate" label="Departure date"
          value={departureDate} minimum="" onChange={value => { edited(); setDepartureDate(value); }} /></div>
        {roundTrip && <div className={workspace.searchField}><ValidatedDateField name="returnDate" label="Return date"
          value={returnDate} minimum={departureDate} onChange={value => { edited(); setReturnDate(value); }} /></div>}
        <div className={`${workspace.searchField} ${workspace.passengerField}`}>
          <label htmlFor="flight-passenger-count">Passengers</label>
          <div className={workspace.stepper}>
            <Button appearance="product" tone="secondary" aria-label="Remove a passenger" disabled={Number(passengers) <= 1} onClick={() => stepPassengers(-1)}><Minus aria-hidden="true"/></Button>
            <ValidatedInput id="flight-passenger-count" name="passengerCount" type="number" min="1" step="1" required value={passengers} onChange={event => setPassengers(event.target.value)}/>
            <Button appearance="product" tone="secondary" aria-label="Add a passenger" onClick={() => stepPassengers(1)}><Plus aria-hidden="true"/></Button>
          </div>
        </div>
        <Button appearance="product" tone="primary"
          density="large" type="submit"
          className={workspace.searchButton}>
          <Search aria-hidden="true"/> Search flights
        </Button>
      </div>
    </form>

    <div className={workspace.columns} data-ready={ready}>
      <aside className={workspace.filters} aria-label="Flight filters" hidden={!ready}>
        <div className={workspace.filterHeading}><h2><SlidersHorizontal size={18} aria-hidden="true"/> Filters</h2>{hasFilters && <span>Applied</span>}<button type="button" className={`secondary ${workspace.filterToggle}`} aria-expanded={filtersOpen} aria-controls="flight-filter-controls" onClick={() => setFiltersOpen(value => !value)}>{filtersOpen ? 'Hide' : 'Show'} filters</button></div>
        <div key={filterVersion} id="flight-filter-controls" className={workspace.filterControls} data-open={filtersOpen} onInvalid={() => setFiltersOpen(true)}>
        <div className={workspace.filterGroup}>
          <label>Cabin<ValidatedSelect appearance="product" form="flight-search-form" name="cabinClass" defaultValue={query.get('cabinClass') || ''}><option value="">All cabins</option>{cabinClasses.map(c=><option key={c} value={c}>{readable(c)}</option>)}</ValidatedSelect></label>
        </div>
        <div className={workspace.filterGroup}>
          <h3>Adult fare <span>USD</span></h3>
          <label>Minimum<ValidatedInput validationField="minPriceUsdMinor" appearance="product" form="flight-search-form" type="number" min="0" step="0.01" name="minPrice" placeholder="No minimum" defaultValue={query.has('minPriceUsdMinor') ? Number(query.get('minPriceUsdMinor')) / 100 : ''}/></label>
          <label>Maximum<ValidatedInput validationField="maxPriceUsdMinor" appearance="product" form="flight-search-form" type="number" min="0" step="0.01" name="maxPrice" placeholder="No maximum" defaultValue={query.has('maxPriceUsdMinor') ? Number(query.get('maxPriceUsdMinor')) / 100 : ''}/></label>
        </div>
        <div className={workspace.filterGroup}>
          <label>Sort by<ValidatedSelect appearance="product" form="flight-search-form" name="sort" defaultValue={query.get('sort') || 'DepartureAsc'}><option value="DepartureAsc">Earliest departure</option><option value="PriceAsc">Lowest fare</option><option value="PriceDesc">Highest fare</option><option value="DurationAsc">Shortest duration</option></ValidatedSelect></label>
        </div>
        <Button appearance="product" tone="secondary"
          type="submit" form="flight-search-form"
          className={workspace.apply}>
          Apply filters <ArrowRight aria-hidden="true"/>
        </Button>
        {hasFilters && <Button appearance="product" tone="quiet" onClick={clearFilters}>Clear filters</Button>}
        </div>
      </aside>

      <div className={workspace.results}>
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
        {page && <><Options title="Outbound flights" headingId="outbound-flights" page={page} choice={outbound} select={choice => {
            setOutbound(choice);
            setReviewOpen(true);
          }}/>
          {back && <Options title="Return flights" headingId="return-flights" page={back} choice={inbound} select={choice => {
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
        {(outbound || inbound) && <section
          data-aero-flight-selection=""
          className={workspace.selection} aria-labelledby="selected-flights">
          {renderSelection("selected-flights")}
        </section>}
      </div>
    </div>
    {(outbound || inbound) && (
      <FloatingReview
        title="Your selection"
        open={reviewOpen}
        onOpenChange={setReviewOpen}
      >
        {renderSelection()}
      </FloatingReview>
    )}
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
  return <main id="main" tabIndex={-1} data-aero-flight-journey="" className={`community-main ${styles.page} ${detail.page}`}>
    <Link href="/flights" className={detail.back}><ArrowLeft size={16} aria-hidden="true"/> Search flights</Link>
    <header className={detail.heading}>
      <div>
        <p className={detail.kicker}><Plane size={15} aria-hidden="true"/> Flight details</p>
        <h1>{f ? <>{cityLabel(from?.id)} <ArrowRight className={detail.headingArrow} aria-label="to"/> <em>{cityLabel(to?.id)}.</em></> : 'Your flight'}</h1>
        {f && <p className={detail.lede}>{from?.name} to {to?.name} · {f.departureLocal.date}</p>}
      </div>
      {f && <div className={detail.identity}>
        <div className={detail.carrierIcon}>{f.airline.logo ? <Image src={f.airline.logo.url} alt="" width={40} height={40} unoptimized/> : <Plane size={23} aria-hidden="true"/>}</div>
        <div><Link href={'/flights/airlines/'+f.airline.id}>{f.airline.name}</Link><p>{f.flightNumber} · {readable(f.status)}</p></div>
      </div>}
    </header>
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
                return <label key={c.cabinClass} className={detail.cabin} data-selected={checked} data-available={enabled}>
                  <span className={detail.cabinTop}><span className={detail.cabinName}>{readable(c.cabinClass)}</span><input type="radio" name="detail-cabin" checked={checked} disabled={!enabled} onChange={() => setChoice({flightId:f.id,cabinClass:c.cabinClass})}/></span>
                  <span className={detail.cabinPrice}>{usd(c.fareUsdMinor)}</span>
                  <span className={detail.caption}>Adult fare</span>
                  <span className={detail.cabinFacts}><span><Luggage size={17} aria-hidden="true"/> {c.freeBagCount} included {c.freeBagCount === 1 ? 'bag' : 'bags'} · {c.maxBagWeightKg} kg each</span><span><Check size={17} aria-hidden="true"/> {c.availableSeats} {c.availableSeats === 1 ? 'seat' : 'seats'} remaining</span></span>
                  <span className={detail.cabinAction}>{checked ? 'Selected' : enabled ? 'Select cabin' : 'Unavailable'} {checked ? <Check size={16} aria-hidden="true"/> : enabled ? <ArrowRight size={16} aria-hidden="true"/> : null}</span>
                </label>;
              })}
            </fieldset> : <p role="status" className={detail.lede}>No cabins are listed for this flight.</p>}
            {!available && <p role="status" className={detail.unavailable}>This flight is not currently available for booking.</p>}
          </section>
        </div>
        <aside className={detail.summary} aria-labelledby="flight-selection-title">
          <h2 id="flight-selection-title">Your selection</h2>
          <DetailOrbit flight={f}/>
          <p className={detail.railRoute}>{from?.id} <ArrowRight size={19} aria-label="to"/> {to?.id}</p>
          <p className={detail.lede}>{f.airline.name} · {f.flightNumber}</p>
          <dl className={detail.summaryFacts}>
            <div><dt>Departure</dt><dd>{f.departureLocal.date} · {f.departureLocal.time}</dd></div>
            <div><dt>Arrival</dt><dd>{f.arrivalLocal.date} · {f.arrivalLocal.time}</dd></div>
            <div><dt>Cabin</dt><dd>{selected ? readable(selected.cabinClass) : 'Not selected'}</dd></div>
          </dl>
          <div className={detail.summaryTotal} aria-live="polite"><span>Selected adult fare</span><strong key={selected?.cabinClass ?? 'none'}>{selected ? usd(selected.fareUsdMinor) : '—'}</strong></div>
          {selected ? <ButtonLink tone="primary" className={detail.continue} href={'/flights/book?' + new URLSearchParams({out:f.id,cabin:selected.cabinClass,count:'1'}).toString()}>Continue <ArrowRight size={17} aria-hidden="true"/></ButtonLink>
            : <><button type="button" className={`secondary ${detail.continue}`} disabled>Continue <ArrowRight size={17} aria-hidden="true"/></button><p className={detail.summaryHint}>{available ? 'Select a cabin to continue.' : 'Search for another available flight.'}</p></>}
          <p className={detail.caption}>Final pricing is calculated when you review your booking. Times are local to each airport.</p>
        </aside>
      </div>
      <section className={detail.policies} aria-labelledby="flight-policies-title">
        <h2 id="flight-policies-title">Before you fly</h2>
        <div className={detail.policyGrid}>
          <div><h3><Luggage size={19} aria-hidden="true"/> Extra baggage</h3>{f.airline.baggagePolicy ? <p>Extra bags cost <strong>{usd(f.airline.baggagePolicy.extraBagUnitPriceUsdMinor)}</strong> each. Maximum {f.airline.baggagePolicy.maxExtraBagCount} per passenger.</p> : <p>Extra baggage policy unavailable.</p>}</div>
          <div><h3><ShieldCheck size={19} aria-hidden="true"/> Cancellation policy</h3>{f.cancellationPolicy ? <Tiers tiers={f.cancellationPolicy.tiers}/> : <p>Policy unavailable.</p>}</div>
        </div>
      </section>
    </>}
  </main>;
}
