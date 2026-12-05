'use client';

import { useState, type ReactElement } from 'react';
import { field, save, type Activity, type BudgetEntry, type Day } from '../../lib/planner-api';
import { uploadMedia } from '../../lib/media-api';
import { ImageGallery } from '../community/image-gallery';
import { RefSelect } from './references';
import { ActionForm, Paged, Remove } from './workflow';

export const categoryNames: Readonly<Record<string, string>> = { Food: 'Food', Accommodation: 'Accommodation', LocalTransport: 'Local transport', Activities: 'Activities', IntercityTransport: 'Intercity transport' };
export function MoneyFields({ initial, required }: { initial?: { amount: string; currency: string } | null; required: boolean }): ReactElement {
  return <div className="domain-grid"><label>Amount<input type="text" inputMode="decimal" pattern="(?:0|[1-9][0-9]*)(?:\.[0-9]+)?" name="amount" defaultValue={initial?.amount} required={required} /></label>
    <RefSelect kind="currencies" label="Currency" name="currency" initial={initial?.currency} required={required} /></div>;
}
function ActivityForm({ path, activity, cityId, done }: { path: string; activity?: Activity; cityId: string; done: () => void }): ReactElement {
  return <ActionForm label={activity ? 'Save activity' : 'Add activity'} action={(data, key) => {
    const amount = field(data, 'amount'); const currency = field(data, 'currency');
    if (Boolean(amount) !== Boolean(currency)) throw new Error('Enter both an amount and a currency for an activity cost.');
    const input = { name: field(data, 'name'), description: field(data, 'description'), time: field(data, 'time') || null, attractionId: field(data, 'attractionId') || null, cost: amount ? { amount, currency } : null };
    return activity ? save('PATCH', `/activities/${activity.id}`, input) : save('POST', path, input, key);
  }} done={done}><label>Activity name<input name="name" required defaultValue={activity?.name} /></label>
    <label>Description<textarea name="description" required defaultValue={activity?.description} /></label>
    <label>Local time (optional)<input name="time" type="time" defaultValue={activity?.time ?? ''} /></label>
    <RefSelect kind="attractions" name="attractionId" label="Attraction (optional)" filter={item => item.cityId === cityId} initial={activity?.attractionId ?? ''} />
    <MoneyFields initial={activity?.cost} required={false} />
  </ActionForm>;
}
function ActivityMedia({ activity, done }: { activity: Activity; done: () => void }): ReactElement {
  return <details className="planner-fold"><summary>Manage activity images</summary>
    {activity.images.map((image, index) => <Remove key={image.id} label={`Remove image ${index + 1}`} path={`/activities/${activity.id}/images/${image.id}`} description={`Remove image ${index + 1} from this activity.`} done={done} />)}
    {activity.images.length < 5 && <ActionForm label="Upload activity image" action={async data => {
      const file = data.get('file'); if (!(file instanceof File) || !file.size) throw new Error('Choose a JPEG or PNG image.');
      await uploadMedia('activities', activity.id, file);
    }} done={done}><label>JPEG or PNG, up to 5 MB<input name="file" type="file" accept="image/jpeg,image/png" required /></label></ActionForm>}
  </details>;
}
function EntryForm({ path, entry, done }: { path: string; entry?: BudgetEntry; done: () => void }): ReactElement {
  return <ActionForm label={entry ? 'Save budget entry' : 'Add budget entry'} action={(data, key) => {
    const input = { category: field(data, 'category'), description: field(data, 'description'), amount: field(data, 'amount'), currency: field(data, 'currency') };
    return entry ? save('PATCH', `/budgets/${entry.id}`, input) : save('POST', path, input, key);
  }} done={done}><label>Category<select name="category" defaultValue={entry?.category}>
    {['Food','Accommodation','LocalTransport','Activities'].map(category => <option key={category} value={category}>{categoryNames[category]}</option>)}
    </select></label><label>Description (optional)<input name="description" maxLength={1000} defaultValue={entry?.description} /></label>
    <MoneyFields initial={entry} required />
  </ActionForm>;
}
/** ITN-10/12/14: activities and expenses are paged independently under their owning day. */
export function DayContent({ base, day, owner, revision, done }: { base: string; day: Day; owner: boolean; revision: number; done: () => void }): ReactElement {
  const [open, setOpen] = useState(false);
  const activitiesPath = `${base}/days/${day.id}/activities`;
  const budgetsPath = `${base}/days/${day.id}/budgets`;
  return <details className="planner-fold" onToggle={event => setOpen(event.currentTarget.open)}><summary>Activities{owner && ' and expenses'}</summary>{open && <>
    <Paged<Activity> path={activitiesPath} revision={revision} name="Activities" empty="No activities scheduled for this day.">{activity => <li key={activity.id}>
      <h3>{activity.time && <time>{activity.time} · </time>}{activity.name}</h3><p>{activity.description}</p>
      {activity.cost && <p>{activity.cost.currency} {activity.cost.amount}</p>}<ImageGallery images={activity.images} label={activity.name} />
      {owner && <><details className="planner-fold"><summary>Edit activity</summary><ActivityForm key={JSON.stringify(activity)} path={activitiesPath} cityId={day.cityId} activity={activity} done={done} /></details>
        <ActivityMedia activity={activity} done={done} /><Remove path={`/activities/${activity.id}`} label="Delete activity" description={`Delete ${activity.name}.`} done={done} /></>}
    </li>}</Paged>
    {owner && <><details className="planner-fold"><summary>New activity</summary><ActivityForm path={activitiesPath} cityId={day.cityId} done={done} /></details>
      <h3>Day expenses</h3><Paged<BudgetEntry> path={budgetsPath} revision={revision} name="Day expenses" empty="No separate budget entries for this day.">{entry => <li key={entry.id}>
        <strong>{categoryNames[entry.category]} · {entry.currency} {entry.amount}</strong>{entry.description && <p>{entry.description}</p>}
        <details className="planner-fold"><summary>Edit budget entry</summary><EntryForm key={JSON.stringify(entry)} path={budgetsPath} entry={entry} done={done} /></details>
        <Remove label="Delete budget entry" path={`/budgets/${entry.id}`} description="Remove this amount from the day’s budget." done={done} />
      </li>}</Paged><details className="planner-fold"><summary>New budget entry</summary><EntryForm path={budgetsPath} done={done} /></details></>}
  </>}</details>;
}
