'use client';

import Link from 'next/link';
import { Input, type ControlAppearance } from '../../components/ui/form-controls';
import { ArrowRight, ArrowUpRight, CalendarDays, Globe, Lock, MapPin, Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState, type FormEvent, type ReactElement } from 'react';
import type { ApiFieldError } from '../../lib/api';
import { field, filterQuery, save, type Itinerary } from '../../lib/planner-api';
import { FieldErrorMessage, fieldMessage } from '../foundation/error-message';
import { DestinationPicker, RefSelect, usePlaceName } from './references';
import { ActionForm, Paged, TravelerGate } from './workflow';
import { Button, ButtonLink } from '../../components/ui/button';
import { Breadcrumb } from '../../components/ui/breadcrumb';
import { ProductDisclosure } from '../../components/ui/product-workflow';
import { ResultsHeading } from '../../components/ui/discovery-patterns';

export const itineraryFieldNames: readonly string[] = ['title', 'startDate', 'countryCodes'];

/** GEN-02: country-code entries share a single control, including indexed errors from the API. */
export function ItineraryFields({
  trip, errors, appearance = 'legacy'
}: {
  trip?: Itinerary;
  errors: readonly ApiFieldError[];
  appearance?: ControlAppearance;
}): ReactElement {
  const id: string = useId();
  const normalized: ApiFieldError[] = errors.map((error): ApiFieldError =>
    error.field.startsWith('countryCodes.') ? { ...error, field: 'countryCodes' } : error);
  const titleErrorId: string = `${id}-title-error`;
  const dateErrorId: string = `${id}-date-error`;
  const countriesErrorId: string = `${id}-countries-error`;
  const badTitle: boolean = Boolean(fieldMessage(normalized, 'title'));
  const badDate: boolean = Boolean(fieldMessage(normalized, 'startDate'));
  const badCountries: boolean = Boolean(fieldMessage(normalized, 'countryCodes'));
  return <><label>Itinerary title<Input appearance={appearance} name="title" defaultValue={trip?.title} maxLength={100} required aria-invalid={badTitle || undefined} aria-describedby={badTitle ? titleErrorId : undefined} /></label>
    <FieldErrorMessage id={titleErrorId} errors={normalized} field="title" />
    <label>Start date<Input appearance={appearance} type="date" name="startDate" defaultValue={trip?.startDate} required aria-invalid={badDate || undefined} aria-describedby={badDate ? dateErrorId : undefined} /></label>
    <FieldErrorMessage id={dateErrorId} errors={normalized} field="startDate" />
    <DestinationPicker appearance={appearance} name="countryCodes" initial={trip?.countryCodes} errorId={badCountries ? countriesErrorId : undefined} />
    <FieldErrorMessage id={countriesErrorId} errors={normalized} field="countryCodes" />
  </>;
}
export function itineraryInput(data: FormData): { title: string; startDate: string; countryCodes: string[] } {
  return { title: field(data, 'title'), startDate: field(data, 'startDate'), countryCodes: data.getAll('countryCodes').map(String) };
}

function TripList({ path, owner }: { path: string; owner: boolean }): ReactElement {
  const name = usePlaceName('countries');
  return <Paged<Itinerary> key={path} path={path} revision={0} name="Itineraries" empty={owner ? 'Create a private itinerary to start planning.' : 'No public itineraries match this search.'}>{trip => owner ? <li className="aero-journey-tile" key={trip.id}>
    <Link className="aero-journey-tile-link aero-optical" data-aero-material="panel" href={`/itineraries/${trip.id}`} aria-labelledby={`itinerary-title-${trip.id}`} aria-describedby={`itinerary-meta-${trip.id}`}>
      <div className="aero-journey-tile-top"><span><MapPin size={17} aria-hidden="true" />{trip.countryCodes.map(name).join(' · ')}</span>
        <span>{trip.visibility === 'Private' ? <Lock size={15} aria-hidden="true" /> : <Globe size={15} aria-hidden="true" />}{trip.visibility}</span></div>
      <h2 id={`itinerary-title-${trip.id}`}>{trip.title}</h2>
      <div className="aero-journey-tile-meta" id={`itinerary-meta-${trip.id}`}><div><CalendarDays size={17} aria-hidden="true" /><time dateTime={trip.startDate}>{trip.startDate}</time></div>
        <div><strong>{trip.days.length}</strong> {trip.days.length === 1 ? 'day' : 'days'}</div><div><strong>{new Set(trip.days.map(day => day.cityId)).size}</strong> {new Set(trip.days.map(day => day.cityId)).size === 1 ? 'city' : 'cities'}</div><ArrowUpRight size={21} aria-hidden="true" /></div>
      {trip.moderationState === 'Hidden' && <p className="notice">Hidden by moderation</p>}
    </Link>
  </li> : <li className="aero-itinerary-result" key={trip.id}>
    <Link className="aero-itinerary-result-link aero-optical" data-aero-material="panel" href={`/itineraries/${owner ? '' : 'public/'}${trip.id}`} aria-labelledby={`itinerary-title-${trip.id}`} aria-describedby={`itinerary-meta-${trip.id}`}>
      <div><p className="aero-itinerary-location">{trip.countryCodes.map(name).join(' · ')}</p><h3 id={`itinerary-title-${trip.id}`}>{trip.title}</h3></div>
      <div id={`itinerary-meta-${trip.id}`} className="aero-itinerary-result-meta"><span><time dateTime={trip.startDate}>{trip.startDate}</time> · {trip.days.length} {trip.days.length === 1 ? 'day' : 'days'}</span>
        <span>{owner ? trip.visibility : trip.owner.name}</span></div>
      <span className="aero-itinerary-result-arrow" aria-hidden="true">→</span>
    </Link>
  </li>}</Paged>;
}

export function PublicCollection(): ReactElement {
  const [query, setQuery] = useState('');
  const [durationError, setDurationError] = useState('');
  const durationErrorId: string = useId();

  function search(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const form: HTMLFormElement = event.currentTarget;
    const fields: FormData = new FormData(form);
    const minDays: string = field(fields, 'minDays');
    const maxDays: string = field(fields, 'maxDays');
    if (minDays && maxDays && Number(minDays) > Number(maxDays)) {
      setDurationError('Minimum days must be no greater than maximum days.');
      const minimum: Element | RadioNodeList | null = form.elements.namedItem('minDays');
      if (minimum instanceof HTMLInputElement) {
        const filters: HTMLDetailsElement | null = minimum.closest('details');
        if (filters) filters.open = true;
        minimum.focus();
      }
      return;
    }
    setDurationError('');
    setQuery(filterQuery(fields));
  }

  return <div className="aero-discovery-layout aero-itinerary-discovery" data-aero-scene="orbital" data-aero-optics="product">
    <header className="aero-discovery-heading aero-itinerary-discovery-heading">
      <div>
        <Breadcrumb ancestors={[]} current="Itineraries"/>
        <h1>Explore <em>itineraries.</em></h1>
        <p className="aero-discovery-description">
          Discover plans shared by other travelers or create your own journey.
        </p>
      </div>
      <ButtonLink tone="secondary" href="/itineraries/mine">My itinerary studio <ArrowRight aria-hidden="true"/></ButtonLink>
    </header>
    <section className="aero-itinerary-search" aria-labelledby="public-trips-heading"><form className="aero-search-console aero-compact-search aero-optical" data-aero-material="console" role="search" aria-label="Public itineraries" onSubmit={search}>
      <div className="aero-compact-search-row">
        <div className="aero-compact-search-field">
          <label htmlFor="public-itinerary-search">Search itineraries</label>
          <Input appearance="product" id="public-itinerary-search"
            name="keyword" type="search"
            placeholder="Title, country or city" maxLength={100} />
        </div>
        <Button appearance="product" tone="secondary"
          density="large" className="aero-search-action"
          type="submit">
          Search public trips <ArrowRight size={17} aria-hidden="true" />
        </Button>
      </div>
      <ProductDisclosure variant="compact" title="Filter by place and duration"><div className="aero-itinerary-filter-grid">
        <RefSelect appearance="product" kind="countries" name="countryCode" label="Country" />
        <RefSelect appearance="product" kind="cities" name="cityId" label="City" />
        <label>Minimum days<Input appearance="product" type="number" min="0" max="60" name="minDays" aria-invalid={durationError ? true : undefined} aria-describedby={durationError ? durationErrorId : undefined} onChange={() => setDurationError('')} /></label>
        <label>Maximum days<Input appearance="product" type="number" min="0" max="60" name="maxDays" onChange={() => setDurationError('')} /></label>
      </div>{durationError && <p id={durationErrorId} role="alert" className="notice error">{durationError}</p>}</ProductDisclosure></form>
      <ResultsHeading id="public-trips-heading" title="Explore public trips"/>
      <TripList path={`/itineraries/public/search?${query}`} owner={false} />
    </section></div>;
}

export function OwnCollection(): ReactElement {
  const router = useRouter();
  return <section className="aero-itinerary-library-content" aria-labelledby="my-itineraries-heading" data-aero-optics="actions">
    <header className="planner-title aero-itinerary-masthead aero-itinerary-library">
      <Breadcrumb ancestors={[{label: "Itineraries", href: "/itineraries"}]} current="My itineraries"/>
      <h1 id="my-itineraries-heading">My itineraries</h1>
      <ButtonLink tone="secondary" href="/itineraries">Explore public trips <ArrowRight aria-hidden="true"/></ButtonLink>
    </header>
    <TravelerGate>
      <details className="aero-itinerary-create">
        <summary><Plus size={18} aria-hidden="true" />New itinerary</summary>
        <ActionForm appearance="product" label="Create itinerary" fieldFeedback={{ names: itineraryFieldNames, render: errors => <ItineraryFields appearance="product" errors={errors} /> }} action={async (data, key) => {
          const trip = await save('POST', '/itineraries', itineraryInput(data), key) as Itinerary;
          router.push(`/itineraries/${trip.id}`);
        }} />
      </details>
      <TripList path="/itineraries" owner />
    </TravelerGate>
  </section>;
}
