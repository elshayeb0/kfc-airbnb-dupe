'use client';

import type { ReactElement } from 'react';
import { field, save, type BudgetSummary, type Day, type Itinerary, type Transport } from '../../lib/planner-api';
import { ActionForm, Remove, Paged, Resource } from './workflow';
import { RefSelect, usePlaceName } from './references';
import { categoryNames, MoneyFields } from './day-content';

export function Budget({ base, revision }: { base: string; revision: number }): ReactElement {
  const city = usePlaceName('cities');
  return <section className="panel"><h2>Trip budget</h2><Resource<BudgetSummary> path={`${base}/budget-summary`} revision={revision}>{summary => <>
    <p className="page-title">{summary.currency} {summary.total}</p><p className="muted">{summary.usingCachedRates ? 'Cached exchange rates' : 'Exchange rates'} · {summary.rateDate.slice(0,10)}</p>
    <dl className="planner-ledger">{summary.categories.map(item => <div key={item.category}><dt>{categoryNames[item.category]}</dt><dd>{summary.currency} {item.amount}</dd></div>)}</dl>
    <details className="planner-fold"><summary>Daily totals</summary><dl className="planner-ledger">{summary.days.map(day => <div key={day.dayId}><dt>{day.date}</dt><dd>{summary.currency} {day.total}</dd></div>)}</dl></details>
    <details className="planner-fold" open><summary>City stays</summary>{summary.cityGroups.length === 0 && <p>No city stays yet.</p>}
      <dl className="planner-ledger">{summary.cityGroups.map(group => <div key={group.firstDayId}><dt>{city(group.cityId)} · {group.dayCount} {group.dayCount === 1 ? 'day' : 'days'}<br/><small>{group.checkInDate} – {group.checkOutDate}</small></dt><dd>{summary.currency} {group.total}</dd></div>)}</dl>
    </details></>}</Resource></section>;
}
export function DaySelect({ days, initial }: { days: Day[]; initial?: string }): ReactElement {
  const city = usePlaceName('cities');
  return <label>Itinerary day<select name="dayId" defaultValue={initial} required>{days.map(day => <option key={day.id} value={day.id}>Day {day.position} · {city(day.cityId)} · {day.date}</option>)}</select></label>;
}
function TransportForm({ trip, entry, done }: { trip: Itinerary; entry?: Transport; done: () => void }): ReactElement {
  return <ActionForm label={entry ? 'Save transport cost' : 'Add transport cost'} action={(data, key) => {
    const input = { dayId: field(data, 'dayId'), mode: field(data, 'mode'), fromCityId: field(data, 'fromCityId'), toCityId: field(data, 'toCityId'), amount: field(data, 'amount'), currency: field(data, 'currency') };
    return entry ? save('PATCH', `/transport-costs/${entry.id}`, input) : save('POST', `/itineraries/${trip.id}/transport-costs`, input, key);
  }} done={done}><DaySelect days={trip.days} initial={entry?.dayId} /><label>Mode of transport<input name="mode" defaultValue={entry?.mode} required /></label>
    <RefSelect kind="cities" name="fromCityId" label="From city" initial={entry?.fromCityId} required /><RefSelect kind="cities" name="toCityId" label="To city" initial={entry?.toCityId} required />
    <MoneyFields initial={entry} required /></ActionForm>;
}
export function TransportCosts({ trip, revision, done }: { trip: Itinerary; revision: number; done: () => void }): ReactElement {
  const city = usePlaceName('cities');
  return <section className="panel"><h2>Intercity transport</h2><Paged<Transport> path={`/itineraries/${trip.id}/transport-costs`} revision={revision} name="Transport costs" empty="No intercity transport costs.">{entry => <li key={entry.id}>
    <h3>{entry.mode} · {city(entry.fromCityId)} → {city(entry.toCityId)}</h3><p>Day {trip.days.find(day => day.id === entry.dayId)?.position} · {entry.currency} {entry.amount}</p>
    <details className="planner-fold"><summary>Edit transport</summary><TransportForm key={JSON.stringify(entry)} trip={trip} entry={entry} done={done} /></details>
    <Remove path={`/transport-costs/${entry.id}`} label="Delete transport cost" description="Remove this transport cost from the itinerary." done={done} />
  </li>}</Paged>{trip.days.length > 0 && <details className="planner-fold"><summary>New transport cost</summary><TransportForm trip={trip} done={done} /></details>}</section>;
}
