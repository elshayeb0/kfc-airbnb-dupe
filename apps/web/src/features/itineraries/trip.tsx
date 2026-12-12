'use client';

import { PaginatedList } from '../../components/ui/paginated-list';

import { ValidatedSelect, ValidatedTextarea } from '../foundation/validation-scope';

import Link from 'next/link';
import { Select } from '../../components/ui/form-controls';
import { ArrowUpRight, CalendarDays, ChevronRight, LockKeyhole, MapPin, Moon, Plane, Plus, Settings2, Sun } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState, type ReactElement } from 'react';
import styles from './studio-workspace.module.css';
import product from '../../components/ui/product-workflow.module.css';
import { ProductSurface } from '../../components/ui/product-workflow';
import { Breadcrumb } from '../../components/ui/breadcrumb';
import { useAppearance } from '../../components/appearance-control';
import { useWorkspaceBackdrop } from '../../components/ui/use-workspace-backdrop';
import { OpticalSegmentedControl } from '../../components/ui/optical-segmented-control';
import atmosphere from '../../components/aero-atmosphere.module.css';
import { saveFavourite } from '../../lib/accounts-api';
import { downloadTravel } from '../../lib/flight-api';
import { field, save, type Day, type Itinerary } from '../../lib/planner-api';
import { ReportForm } from '../community/report-form';
import { canWriteStories, useActor } from '../community/use-actor';
import { Budget, TransportCosts } from './budget';
import { ItineraryFields, itineraryFieldNames, itineraryInput } from './collections';
import { ActivityInspector, DayContent, type ActivityEditorRequest } from './day-content';
import { JourneyAtlas } from './journey-atlas';
import { JourneyBackdrop } from './journey-backdrop';
import { JourneyFilmstrip } from './journey-filmstrip';
import { atlasCities, atlasRoute, destinationProfile, journeyDate, journeyRange } from './journey-destinations';
import { RefSelect, usePlaceName } from './references';
import { LinkedBookings, TripTravel } from './travel';
import { ActionForm, Remove, Resource, TravelerGate } from './workflow';

function DayForm({ trip, day, done }: { trip: Itinerary; day?: Day; done: () => void }): ReactElement {
  return <ActionForm label={day ? 'Save day' : 'Add day'} action={(data, key) => {
    const input = { cityId: field(data, 'cityId'), notes: field(data, 'notes') };
    return day ? save('PATCH', `/itineraries/${trip.id}/days/${day.id}`, input) : save('POST', `/itineraries/${trip.id}/days`, input, key);
  }} done={done}><RefSelect kind="cities" label="City" name="cityId" required initial={day?.cityId} filter={item => trip.countryCodes.includes(item.countryCode ?? '')} />
    <label>Day notes<ValidatedTextarea name="notes" maxLength={1000} defaultValue={day?.notes} /></label></ActionForm>;
}
function reorderItinerary(trip: Itinerary, dayId: string, index: number): Promise<unknown> {
  const ids = trip.days.filter(day => day.id !== dayId).map(day => day.id);
  return save('PATCH', `/itineraries/${trip.id}/days/reorder`, { dayIds: [...ids.slice(0, index), dayId, ...ids.slice(index)] });
}

function Reorder({ trip, day, done }: { trip: Itinerary; day: Day; done: () => void }): ReactElement {
  return <ActionForm label="Move day" action={data => reorderItinerary(trip, day.id, Number(field(data, 'position')) - 1)} done={done}>
    <label>Day position<ValidatedSelect name="position" validationField="dayIds" defaultValue={day.position}>{trip.days.map(item => <option value={item.position} key={item.id}>{item.position}</option>)}</ValidatedSelect></label>
  </ActionForm>;
}
function PublicActions({ trip }: { trip: Itinerary }): ReactElement {
  const actor = useActor(); const router = useRouter();
  if (actor.kind === 'failed') return <p role="alert">{actor.message}</p>;
  if (actor.kind !== 'signedIn' || !canWriteStories(actor.actor)) return actor.kind === 'signedOut' ? <Link href={'/account?' + new URLSearchParams({ returnTo: `/itineraries/public/${encodeURIComponent(trip.id)}` })}>Sign in to save a copy</Link> : <></>;
  return <div className="action-row"><ActionForm appearance="product" label="Clone to my studio" action={async (_, key) => {
    const copy = await save('POST', `/itineraries/${trip.id}/clone`, {}, key) as Itinerary; router.push(`/itineraries/${copy.id}`);
  }} /><ActionForm appearance="product" tone="secondary" label="Save to favourites" action={(_, key) => saveFavourite('Itinerary', trip.id, key)} />
    {actor.actor.id !== trip.owner.id && <ReportForm targetKind="Itinerary" targetId={trip.id} />}</div>;
}
/** The selected day is keyed by identity, not its reorderable position. */
function StudioWorkspace({ trip, base, revision, done }: {
  trip: Itinerary; base: string; revision: number; done: () => void;
}): ReactElement {
  const router = useRouter();
  const city = usePlaceName('cities');
  const country = usePlaceName('countries');
  const [selectedId, setSelectedId] = useState<string | null>(trip.days[0]?.id ?? null);
  const [visited, setVisited] = useState<string[]>([]);
  const active = trip.days.find(day => day.id === selectedId) ?? trip.days[0];
  const [section, setSection] = useState<'days' | 'travel' | 'settings'>('days');
  const [openedSections, setOpenedSections] = useState<string[]>(['days']);
  const { selected, theme, setAppearance } = useAppearance();
  const profile = destinationProfile(active?.cityId);
  const cityLabel = active ? city(active.cityId) : '';
  const titlePosition = cityLabel ? trip.title.toLowerCase().lastIndexOf(cityLabel.toLowerCase()) : -1;
  const endDate = trip.days.at(-1)?.date ?? trip.startDate;
  const cities = atlasCities(trip.days, city);
  const connections = atlasRoute(trip.days);
  const [editor, setEditor] = useState<ActivityEditorRequest | null>(null);
  const [editorStatus, setEditorStatus] = useState('');
  const plannerButton = useRef<HTMLButtonElement>(null);
  const { sceneRef, frameRef } = useWorkspaceBackdrop();
  const editorDay = editor ? trip.days.find(day => day.id === editor.day.id) : undefined;

  function openEditor(request: ActivityEditorRequest): void {
    setEditorStatus('');
    setEditor(current => current ?? request);
  }

  function closeEditor(saved: boolean): void {
    const trigger = editor?.trigger;
    setEditor(null);
    if (saved) setEditorStatus(editor?.activity ? 'Activity saved.' : 'Activity added.');
    requestAnimationFrame(() => {
      if (trigger?.isConnected && trigger.getClientRects().length && !trigger.disabled) trigger.focus();
      else plannerButton.current?.focus();
    });
  }

  function selectDay(id: string): void {
    setVisited(current => Array.from(new Set([...current, ...(active ? [active.id] : []), id])));
    setSelectedId(id);
    selectSection('days');
  }

  function selectSection(next: 'days' | 'travel' | 'settings'): void {
    setOpenedSections(current => current.includes(next) ? current : [...current, next]);
    setSection(next);
  }

  function refreshStudio(): void {
    setSelectedId(current => current === selectedId ? active?.id ?? null : current);
    done();
  }

  function toggleTheme(): void {
    setAppearance(theme === 'daybreak' ? 'dusk' : 'daybreak');
  }

  return <div ref={sceneRef} className={`aero-journey-studio ${styles.studio} ${atmosphere.atmosphere} ${atmosphere.optics}`} data-theme={theme} data-atmosphere={profile.atmosphere} data-workspace-mode={section === "days" ? "immersive" : "flow"}>
    <JourneyBackdrop dusk={profile.backdrop} daybreak={profile.daybreakBackdrop} theme={theme} />
    <div ref={frameRef} className={styles.studioInner}>
    <div className={styles.topbar}>
      <div className={styles.breadcrumb}>
        <Link className="aero-wordmark" href="/" aria-label="aero home">aero<span>.</span></Link>
        <Link href="/itineraries/mine">Itineraries</Link><ChevronRight size={14} aria-hidden="true" /><span aria-current="page">Studio</span>
      </div>
      <OpticalSegmentedControl
          className={styles.sectionPlacement}
          label="Studio workspace"
          value={section}
          onChange={selectSection}
          options={[
            {
              value: 'days',
              label: 'Journey',
              ariaLabel: 'Journey day planner',
              icon: <CalendarDays aria-hidden="true" />,
              buttonRef: plannerButton
            },
            {
              value: 'travel',
              label: 'Travel & bookings',
              icon: <Plane aria-hidden="true" />
            },
            {
              value: 'settings',
              label: 'Trip settings',
              icon: <Settings2 aria-hidden="true" />
            }
          ]}
        />
      <div className={styles.headerActions}>
        <ActionForm label="Download itinerary PDF" action={() => downloadTravel(`${base}/pdf`, `itinerary-${trip.id}.pdf`)} />
        <button type="button" className={styles.themeButton} onClick={toggleTheme}
          aria-label={selected === 'system' ? 'Switch Studio appearance' : `Switch to ${theme === 'dusk' ? 'Daybreak' : 'Dusk'}`}
          title={selected === 'system' ? 'Switch Studio appearance' : `Switch to ${theme === 'dusk' ? 'Daybreak' : 'Dusk'}`}>
          <Sun size={17} aria-hidden="true" /><Moon size={17} aria-hidden="true" />
        </button>
      </div>
    </div>
    <p role="status" className={editorStatus ? styles.editorStatus : 'sr-only'}>{editorStatus}</p>
    <div className={styles.grid} data-section={section} data-editing={section === "days" && Boolean(editor)}>
      <header className={styles.header}>
        {section === 'days' ? (
          <h1>{titlePosition < 0 ? trip.title : <>{trip.title.slice(0, titlePosition)}<em>{trip.title.slice(titlePosition, titlePosition + cityLabel.length)}</em>{trip.title.slice(titlePosition + cityLabel.length)}</>}</h1>
        ) : (
          <>
            <p className={styles.workspaceContext}>{trip.title}</p>
            <h1>{section === 'travel' ? 'Travel & bookings' : 'Trip settings'}</h1>
          </>
        )}
        <div className={styles.tripMeta}>
          <span><MapPin size={16} aria-hidden="true" />{trip.countryCodes.map(country).join(' · ')}</span>
          <span><CalendarDays size={16} aria-hidden="true" /><time dateTime={trip.startDate}>{journeyRange(trip.startDate, endDate)}</time></span>
          <span><LockKeyhole size={16} aria-hidden="true" />{trip.visibility}</span>
          {trip.visibility === 'Public' && trip.moderationState === 'Visible' && <Link href={`/itineraries/public/${trip.id}`}>Public view <ArrowUpRight size={14} aria-hidden="true" /></Link>}
        </div>
        {trip.moderationState === 'Hidden' && <p className="notice">Hidden by moderation</p>}
        {trip.cloneAttribution && <p className={styles.attribution}>Originally by {trip.cloneAttribution.originalAuthor.name}. Copied from {trip.cloneAttribution.sourceAuthor.name}.</p>}
      </header>
      <div className={styles.center}>
        <section hidden={section !== 'days'} aria-label="Day planner" className={styles.view}>
          {!active && <div className={styles.empty}><h2>Plan your first day</h2><DayForm trip={trip} done={refreshStudio} /></div>}
          {trip.days.length > 1 && trip.days.length <= 3 && <label className={styles.compactDayIndex}>Day
            <select value={active?.id ?? ''} aria-label="Go to itinerary day" onChange={event => selectDay(event.target.value)}>
              {trip.days.map(day => <option key={day.id} value={day.id}>Day {day.position} · {city(day.cityId)} · {journeyDate(day.date, { day: 'numeric', month: 'short' })}</option>)}
            </select>
          </label>}
          {trip.days.filter(day => day.id === active?.id || visited.includes(day.id)).map(day => <section key={day.id} hidden={day.id !== active?.id} className={styles.dayWorkspace} aria-label={`Day ${day.position}, ${city(day.cityId)}`}>
            <div className={styles.dayHeader}>
              <div>
                <p className={styles.dayDate}><span className={styles.dayChapter}>Day {String(day.position).padStart(2, '0')}</span><time dateTime={day.date}>{journeyDate(day.date, { weekday: 'long', day: 'numeric', month: 'short' })}</time></p>
                <h2>{city(day.cityId)}</h2>
              </div>
              <details className={styles.dayEditor}><summary><Settings2 size={15} aria-hidden="true" /> Edit day {day.position}</summary>
                <DayForm key={JSON.stringify(day)} trip={trip} day={day} done={refreshStudio} />
                {trip.days.length > 1 && <Reorder key={day.position} trip={trip} day={day} done={refreshStudio} />}
                <Remove appearance="product" path={`${base}/days/${day.id}`} label="Delete day" description="Delete this day and its activities, expenses and booking links." done={refreshStudio} />
              </details>
            </div>
            {day.notes && <p className={styles.dayNotes}>{day.notes}</p>}
            <DayContent base={base} day={day} owner revision={revision} done={refreshStudio} studio initiallyExpanded={false} editor={editor} openEditor={openEditor} />
          </section>)}
        </section>
        {openedSections.includes('travel') && <section hidden={section !== 'travel'} className={`${styles.view} ${product.scope}`} aria-label="Travel and bookings">

          {trip.days.length > 0 && <TripTravel key={`${trip.startDate}-${trip.days.map(day => day.cityId).join('-')}`} trip={trip} />}
          <LinkedBookings trip={trip} revision={revision} done={refreshStudio} />
          <TransportCosts trip={trip} revision={revision} done={refreshStudio} />
        </section>}
        {openedSections.includes('settings') && <section hidden={section !== 'settings'} className={`${styles.view} ${product.scope} ${product.settingsScope}`} aria-label="Trip settings">
          <ActionForm
            key={`${trip.title}-${trip.startDate}-${trip.countryCodes.join()}-${trip.visibility}`}
            label="Save itinerary"
            appearance="product"
            fieldFeedback={{
              names: itineraryFieldNames,
              render: errors => <>
                <ProductSurface
                  title="General information"
                  className={product.settingsGeneral}
                >
                  <ItineraryFields appearance="product" trip={trip} errors={errors} />
                </ProductSurface>

                <ProductSurface
                  title="Privacy & visibility"
                  className={product.settingsPrivacy}
                >
                  <label>Visibility
                    <Select
                      appearance="product"
                      name="visibility"
                      defaultValue={trip.visibility}
                      aria-describedby="studio-visibility-help"
                    >
                      <option>Private</option>
                      <option>Public</option>
                    </Select>
                  </label>

                  <p
                    id="studio-visibility-help"
                    className={product.supportingText}
                  >
                    Control whether your itinerary is private
                    or shared publicly.
                  </p>
                </ProductSurface>
              </>
            }}
            action={data => save('PATCH', base, {
              ...itineraryInput(data),
              visibility: field(data, 'visibility')
            })}
            done={refreshStudio}
          />

          <ProductSurface
            title="Danger zone"
            className={product.dangerSurface}
          >
            <p className={product.supportingText}>
              Permanently remove this itinerary and its contents.
            </p>
            <Remove
              appearance="product"
              label="Delete itinerary"
              path={base}
              description={`Permanently delete ${trip.title} and its contents.`}
              done={() => router.replace('/itineraries/mine')}
            />
          </ProductSurface>
        </section>}
      </div>
      <div className={styles.overview} hidden={section === "settings"}>
        <div hidden={section !== 'days'}><JourneyAtlas cities={cities} route={connections} activeCity={active?.cityId} theme={theme} /></div>
        <aside className={styles.inspector} aria-label={section === 'days' && editor ? 'Activity editor' : 'Trip budget'}>
          <div hidden={section === "days" && Boolean(editor)}><Budget base={base} revision={revision} studio /></div>
          {editor && <div hidden={section !== "days"}><ActivityInspector request={editor} base={base} day={editorDay} cityName={city(editorDay?.cityId ?? editor.day.cityId)} done={refreshStudio} close={closeEditor} /></div>}
        </aside>
      </div>
    </div>
    {trip.days.length > 0 && <JourneyFilmstrip days={trip.days} selectedId={active?.id} name={city} selectDay={selectDay}
      reorderDay={async (dayId, index) => { await reorderItinerary(trip, dayId, index); refreshStudio(); }}>
      {trip.days.length < 60 && <details className={styles.addDay}>
        <summary><Plus size={20} aria-hidden="true" />Add day</summary>
        <DayForm trip={trip} done={refreshStudio} />
      </details>}
    </JourneyFilmstrip>}
    </div>
  </div>;
}

function TripView({ id, owner }: { id: string; owner: boolean }): ReactElement {
  const [revision, setRevision] = useState(0); const done = (): void => setRevision(value => value + 1);
  const city = usePlaceName('cities'); const country = usePlaceName('countries');
  const base = `${owner ? '/itineraries' : '/itineraries/public'}/${encodeURIComponent(id)}`;
  return <Resource<Itinerary> path={base} revision={revision}>{trip => owner ? <StudioWorkspace key={trip.id} trip={trip} base={base} revision={revision} done={done} /> : <>
    <header className="planner-title aero-itinerary-masthead aero-itinerary-heading aero-itinerary-public-detail" data-aero-optics="actions">
      <Breadcrumb ancestors={[{label: "Itineraries", href: "/itineraries"}]} current="Trip details"/>
      <h1>{trip.title}</h1>
      <p className="aero-itinerary-location">{trip.countryCodes.map(country).join(' · ')}</p>
      <p><time dateTime={trip.startDate}>{trip.startDate}</time> · {trip.days.length} {trip.days.length === 1 ? 'day' : 'days'} · By {trip.owner.id ? <Link href={`/authors/${trip.owner.id}`}>{trip.owner.name}</Link> : trip.owner.name}{trip.moderationState === 'Hidden' && ' · Hidden by moderation'}</p>
      {trip.cloneAttribution && <p>Originally by {trip.cloneAttribution.originalAuthor.name}. Copied from {trip.cloneAttribution.sourceAuthor.name}.</p>}
      <PublicActions trip={trip} />
    </header><div className="planner-columns aero-itinerary-reading"><div className="domain-stack"><section aria-labelledby="itinerary-days-heading"><h2 id="itinerary-days-heading">Day by day</h2>
      {trip.days.length === 0 && <p>No days planned yet.</p>}<PaginatedList items={trip.days} label="Public itinerary days">{(days, first) => <ol className="planner-rows aero-itinerary-days" start={first + 1}>{days.map((day, index) => <li key={day.id}>
        <p className="aero-itinerary-day-date">Day {day.position} · <time dateTime={day.date}>{day.date}</time></p><h3>{city(day.cityId)}</h3>{day.notes && <p>{day.notes}</p>}
        <DayContent base={base} day={day} owner={false} revision={revision} done={done} studio={false} initiallyExpanded={index === 0} /></li>)}</ol>}</PaginatedList>
    </section></div><div className="domain-stack"><Budget base={base} revision={revision} /></div></div></>}</Resource>;
}
export function Studio({ id }: { id: string }): ReactElement {
  return <div className={styles.entry} data-aero-immersive="">
    <div className={styles.entryNav}><Link className="aero-wordmark" href="/" aria-label="aero home">aero<span>.</span></Link>
      <Link href="/itineraries/mine">Itineraries</Link>
    </div>
    <TravelerGate><TripView id={id} owner /></TravelerGate>
  </div>;
}
export function PublicTrip({ id }: { id: string }): ReactElement { return <TripView id={id} owner={false} />; }
