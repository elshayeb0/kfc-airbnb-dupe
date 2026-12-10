'use client';

import { PaginatedList } from '../../components/ui/paginated-list';

import { ValidatedInput, ValidatedSelect } from '../foundation/validation-scope';

import type { ReactElement } from 'react';
import { ChevronDown, Pencil, Plus, Wallet } from 'lucide-react';
import { ProductDisclosure, ProductSurface } from '../../components/ui/product-workflow';
import styles from './studio-workspace.module.css';
import { field, save, type BudgetSummary, type Day, type Itinerary, type Transport } from '../../lib/planner-api';
import { ApiError } from '../../lib/api';
import { ActionForm, Remove, Paged, Resource, requestMessage } from './workflow';
import { RefSelect, usePlaceName } from './references';
import { CategoryIcon, categoryNames, MoneyFields } from './day-content';

function BudgetCategories({ categories, currency, total, studio }: {
  categories: BudgetSummary['categories']; currency: string; total: number; studio: boolean;
}): ReactElement {
  const amounts = categories.map(item => Number(item.amount));
  const sum = amounts.reduce((value, amount) => value + amount, 0);
  const showComposition = studio && Number.isFinite(total) && total > 0
    && amounts.every(amount => Number.isFinite(amount) && amount >= 0)
    && Math.abs(sum - total) <= Math.max(1e-8, total * 1e-10);
  return <>
    {showComposition && <div className={styles.budgetComposition} aria-hidden="true">
      {categories.map((item, index) => amounts[index]! > 0 && <span key={item.category}
        data-category={item.category} style={{ flexGrow: amounts[index] }} />)}
    </div>}
    <dl className={`planner-ledger${studio ? ` ${styles.budgetBreakdown}` : ''}`}>{categories.map(item => {
      return <div key={item.category} data-category={studio ? item.category : undefined}>
        <dt>{studio && <CategoryIcon category={item.category} size={16} />}{categoryNames[item.category] ?? item.category}</dt>
        <dd>{currency} {item.amount}</dd>
      </div>;
    })}</dl>
  </>;
}

function studioBudgetError(cause: unknown): ReactElement {
  if (!(cause instanceof ApiError) || cause.code !== 'FX_RATES_UNAVAILABLE') {
    return <p role="alert" className="notice error">{requestMessage(cause)}</p>;
  }
  return <div className={styles.budgetUnavailable}>
    <p role="alert"><strong>Exchange rates unavailable</strong><br />Original amounts are still shown in the plan.</p>
    <details><summary>Technical details</summary><p>{requestMessage(cause)}</p></details>
  </div>;
}

export function Budget({ base, revision, studio = false }: { base: string; revision: number; studio?: boolean }): ReactElement {
  const city = usePlaceName('cities');
  return <section className={studio ? `panel ${styles.budgetPanel}` : "panel"}><h2>Trip budget {studio && <Wallet size={19} aria-hidden="true" />}</h2><Resource<BudgetSummary> path={`${base}/budget-summary`} revision={revision} renderError={studio ? studioBudgetError : undefined}>{summary => {
    const total: number = Number(summary.total);
    const emptyCategories: BudgetSummary['categories'] = studio ? summary.categories.filter(item => Number(item.amount) === 0) : [];
    const categories: BudgetSummary['categories'] = studio ? summary.categories.filter(item => Number(item.amount) !== 0) : summary.categories;
    const rates = <p className="muted">{summary.usingCachedRates ? 'Cached exchange rates' : 'Exchange rates'} · {summary.rateDate.slice(0,10)}</p>;
    const totals = <>
    {emptyCategories.length > 0 && <details className="planner-fold"><summary>Categories with no costs</summary>
      <BudgetCategories categories={emptyCategories} currency={summary.currency} total={total} studio={studio} />
    </details>}
    <details className="planner-fold"><summary>Daily totals</summary><PaginatedList items={summary.days} label="Daily totals">{days => <dl className="planner-ledger">{days.map(day => <div key={day.dayId}><dt>{day.date}</dt><dd>{summary.currency} {day.total}</dd></div>)}</dl>}</PaginatedList></details>
    <details className="planner-fold" open={studio ? undefined : true}><summary>City stays</summary>{summary.cityGroups.length === 0 && <p>No city stays yet.</p>}
      <PaginatedList items={summary.cityGroups} label="City stays">{groups => <dl className="planner-ledger">{groups.map(group => <div key={group.firstDayId}><dt>{city(group.cityId)} · {group.dayCount} {group.dayCount === 1 ? 'day' : 'days'}<br/><small>{group.checkInDate} – {group.checkOutDate}</small></dt><dd>{summary.currency} {group.total}</dd></div>)}</dl>}</PaginatedList>
    </details></>;
    return <>
      <p className={studio ? styles.budgetTotal : "page-title"}>{studio ? <><span>{summary.currency}</span> <strong>{summary.total}</strong></> : `${summary.currency} ${summary.total}`}</p>
      {studio ? <div className={styles.budgetRegularDetails}>{rates}</div> : rates}
      {studio && !categories.length && <p className="muted">No recorded spending</p>}
      {categories.length > 0 && <BudgetCategories categories={categories} currency={summary.currency} total={total} studio={studio} />}
      {studio ? <>
        <div className={styles.budgetRegularDetails}>{totals}</div>
        <details className={styles.budgetDetails}>
          <summary>Budget breakdown <ChevronDown size={14} aria-hidden="true" /></summary>
          <div className={styles.budgetDetailsContent}>{rates}{totals}</div>
        </details>
      </> : totals}
    </>;
  }}</Resource></section>;
}
export function DaySelect({ days, initial }: { days: Day[]; initial?: string }): ReactElement {
  const city = usePlaceName('cities');
  return <label>Itinerary day<ValidatedSelect name="dayId" defaultValue={initial} required>{days.map(day => <option key={day.id} value={day.id}>Day {day.position} · {city(day.cityId)} · {day.date}</option>)}</ValidatedSelect></label>;
}
function TransportForm({ trip, entry, done }: { trip: Itinerary; entry?: Transport; done: () => void }): ReactElement {
  return <ActionForm appearance="product" label={entry ? 'Save transport cost' : 'Add transport cost'} action={(data, key) => {
    const input = { dayId: field(data, 'dayId'), mode: field(data, 'mode'), fromCityId: field(data, 'fromCityId'), toCityId: field(data, 'toCityId'), amount: field(data, 'amount'), currency: field(data, 'currency') };
    return entry ? save('PATCH', `/transport-costs/${entry.id}`, input) : save('POST', `/itineraries/${trip.id}/transport-costs`, input, key);
  }} done={done}><DaySelect days={trip.days} initial={entry?.dayId} /><label>Mode of transport<ValidatedInput name="mode" defaultValue={entry?.mode} required /></label>
    <RefSelect kind="cities" name="fromCityId" label="From city" initial={entry?.fromCityId} required /><RefSelect kind="cities" name="toCityId" label="To city" initial={entry?.toCityId} required />
    <MoneyFields initial={entry} required /></ActionForm>;
}
export function TransportCosts({ trip, revision, done }: { trip: Itinerary; revision: number; done: () => void }): ReactElement {
  const city = usePlaceName('cities');
  return <ProductSurface title="Intercity transport"><Paged<Transport> path={`/itineraries/${trip.id}/transport-costs`} revision={revision} name="Transport costs" empty="No intercity transport costs.">{entry => <li key={entry.id}>
    <h3>{entry.mode} · {city(entry.fromCityId)} → {city(entry.toCityId)}</h3><p>Day {trip.days.find(day => day.id === entry.dayId)?.position} · {entry.currency} {entry.amount}</p>
    <ProductDisclosure title="Edit transport" icon={<Pencil />}>
      <TransportForm key={JSON.stringify(entry)} trip={trip} entry={entry} done={done} />
    </ProductDisclosure>
    <Remove appearance="product" path={`/transport-costs/${entry.id}`} label="Delete transport cost" description="Remove this transport cost from the itinerary." done={done} />
  </li>}</Paged>{trip.days.length > 0 && <ProductDisclosure title="New transport cost" icon={<Plus />}>
      <TransportForm trip={trip} done={done} />
    </ProductDisclosure>}</ProductSurface>;
}
