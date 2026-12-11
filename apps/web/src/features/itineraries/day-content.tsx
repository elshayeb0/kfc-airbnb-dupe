'use client';

import { ValidatedInput, ValidatedTextarea, ValidationNotice, validationFailure, associateMediaFailure } from '../foundation/validation-scope';

import { useEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { BedDouble, CalendarDays, CarFront, Compass, Ellipsis, Image as ImageIcon, MapPin, Pencil, Plus, Plane, Trash2, Utensils, Wallet, X, type LucideIcon } from 'lucide-react';
import Image from 'next/image';
import styles from './studio-workspace.module.css';
import { field, save, type Activity, type BudgetEntry, type Day } from '../../lib/planner-api';
import { uploadMedia } from '../../lib/media-api';
import { ImageGallery } from '../community/image-gallery';
import { RefSelect } from './references';
import { ActionForm, Paged, Remove } from './workflow';

export const categoryNames: Readonly<Record<string, string>> = { Food: 'Food', Accommodation: 'Accommodation', LocalTransport: 'Local transport', Activities: 'Activities', IntercityTransport: 'Intercity transport' };
const categoryIcons: Readonly<Partial<Record<string, LucideIcon>>> = {
  Food: Utensils, Accommodation: BedDouble, LocalTransport: CarFront,
  Activities: Compass, IntercityTransport: Plane,
};

export function CategoryIcon({ category, size }: { category: string; size: number }): ReactElement {
  const Icon: LucideIcon = categoryIcons[category] ?? Wallet;
  return <Icon size={size} aria-hidden="true" />;
}
export function MoneyFields({ initial, required, prefix = '' }: { initial?: { amount: string; currency: string } | null; required: boolean; prefix?: string }): ReactElement {
  return <div className="domain-grid"><label>Amount<ValidatedInput validationField={prefix + 'amount'} type="text" inputMode="decimal" pattern="(?:0|[1-9][0-9]*)(?:\.[0-9]+)?" name="amount" defaultValue={initial?.amount} required={required} /></label>
    <RefSelect validationField={prefix + 'currency'} kind="currencies" label="Currency" name="currency" initial={initial?.currency} required={required} /></div>;
}
function ActivityForm({ path, activity, cityId, done, disabled, onPendingChange }: { path: string; activity?: Activity; cityId: string; done: () => void; disabled?: boolean; onPendingChange?: (pending: boolean) => void }): ReactElement {
  return <ActionForm label={activity ? 'Save activity' : 'Add activity'} disabled={disabled} onPendingChange={onPendingChange} action={(data, key) => {
    const amount = field(data, 'amount'); const currency = field(data, 'currency');
    if (Boolean(amount) !== Boolean(currency)) throw validationFailure(amount ? 'cost.currency' : 'cost.amount', 'Enter both an amount and a currency for an activity cost.');
    const input = { name: field(data, 'name'), description: field(data, 'description'), time: field(data, 'time') || null, attractionId: field(data, 'attractionId') || null, cost: amount ? { amount, currency } : null };
    return activity ? save('PATCH', `/activities/${activity.id}`, input) : save('POST', path, input, key);
  }} done={done}><label>Activity name<ValidatedInput name="name" required defaultValue={activity?.name} /></label>
    <label>Description<ValidatedTextarea name="description" required defaultValue={activity?.description} /></label>
    <div className={styles.inspectorFields}>
      <label>Local time (optional)<ValidatedInput name="time" type="time" defaultValue={activity?.time ?? ''} /></label>
      <RefSelect kind="attractions" name="attractionId" label="Attraction (optional)" filter={item => item.cityId === cityId} initial={activity?.attractionId ?? ''} />
      <div role="group" aria-label="Optional activity cost">
        <p className={styles.costLabel}>Optional cost</p>
        <MoneyFields prefix="cost." initial={activity?.cost} required={false} />
      </div>
    </div>
  </ActionForm>;
}
export interface ActivityEditorRequest {
  day: Day;
  activity?: Activity;
  trigger: HTMLButtonElement;
}

/** A single nonmodal editor owns its draft and request key until saved or explicitly discarded. */
export function ActivityInspector({ request, base, day, cityName, done, close }: {
  request: ActivityEditorRequest; base: string; day?: Day; cityName: string; done: () => void; close: (saved: boolean) => void;
}): ReactElement {
  const [pending, setPending] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const discard = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const closing = useRef(false);
  const activity = request.activity;
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => { if (confirmClose) discard.current?.focus(); }, [confirmClose]);

  function dismiss(saved: boolean): void {
    if (closing.current) return;
    const node = panel.current;
    if (!node || !window.matchMedia('(min-width: 1041px) and (prefers-reduced-motion: no-preference)').matches) {
      close(saved);
      return;
    }
    closing.current = true;
    node.inert = true;
    node.dataset.dismissed = 'true';
    const animation = node.getAnimations().find(animation => animation instanceof CSSAnimation && /exitWorkspace/.test(animation.animationName));
    if (!animation) {
      close(saved);
      return;
    }
    animation.onfinish = animation.oncancel = () => close(saved);
  }

  function requestClose(): void {
    if (pending || closing.current) return;
    if (dirty) setConfirmClose(true);
    else dismiss(false);
  }

  return <section ref={panel} id="studio-activity-inspector" className={styles.activityInspector} aria-labelledby="studio-activity-heading"
    onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); requestClose(); } }}>
    <div className={styles.inspectorHeading}>
      <div><h2 id="studio-activity-heading" ref={heading} tabIndex={-1}>{activity ? 'Edit activity' : 'New activity'}</h2></div>
      <button ref={closeButton} type="button" className={styles.iconControl} aria-label="Close activity editor" title="Close editor" disabled={pending} onClick={requestClose}><X size={20} aria-hidden="true" /></button>
    </div>
    <p className={styles.inspectorContext}><CalendarDays size={16} aria-hidden="true" />Day {day?.position ?? request.day.position} · {cityName}</p>
    {activity && <p className={styles.inspectorActivityName}>{activity.name}</p>}
    {!day && <p role="alert" className="notice error">This day is no longer available. Close the editor to continue.</p>}
    {confirmClose && <div className={styles.discardPrompt}>
      <p role="status">Discard this draft? If a previous save was not confirmed, retry it before closing to preserve its request key.</p>
      <div className="action-row"><button type="button" className="secondary" onClick={() => { setConfirmClose(false); closeButton.current?.focus(); }}>Keep editing</button>
        <button ref={discard} type="button" className="secondary danger" onClick={() => dismiss(false)}>Discard draft</button></div>
    </div>}
    <div onChangeCapture={() => setDirty(true)} onSubmitCapture={() => setDirty(true)}>
      <ActivityForm path={`${base}/days/${request.day.id}/activities`} activity={activity} cityId={day?.cityId ?? request.day.cityId}
        disabled={!day || confirmClose} onPendingChange={setPending} done={() => { done(); dismiss(true); }} />
    </div>
  </section>;
}

function ActivityMedia({ activity, done, studio = false }: { activity: Activity; done: () => void; studio?: boolean }): ReactElement {
  return <details className={studio ? styles.activityTool : "planner-fold"}><summary>{studio && <ImageIcon size={16} aria-hidden="true" />} {studio ? `Images (${activity.images.length})` : 'Manage activity images'}</summary>
    {activity.images.map((image, index) => <Remove key={image.id} label={`Remove image ${index + 1}`} path={`/activities/${activity.id}/images/${image.id}`} description={`Remove image ${index + 1} from this activity.`} done={done} />)}
    {activity.images.length < 5 && <ActionForm label="Upload activity image" action={async data => {
      const file = data.get('file'); if (!(file instanceof File) || !file.size) throw validationFailure('file', 'Choose a JPEG or PNG image.');
      try { await uploadMedia('activities', activity.id, file); } catch (cause) { throw associateMediaFailure(cause, 'file'); }
    }} done={done}><label>JPEG or PNG, up to 5 MB<ValidatedInput name="file" type="file" accept="image/jpeg,image/png" required /></label></ActionForm>}
  </details>;
}
function EntryForm({ path, entry, done }: { path: string; entry?: BudgetEntry; done: () => void }): ReactElement {
  return <ActionForm label={entry ? 'Save budget entry' : 'Add budget entry'} action={(data, key) => {
    const input = { category: field(data, 'category'), description: field(data, 'description'), amount: field(data, 'amount'), currency: field(data, 'currency') };
    return entry ? save('PATCH', `/budgets/${entry.id}`, input) : save('POST', path, input, key);
  }} done={done}><fieldset className="aero-category-picker"><legend>Category</legend><div className="aero-category-options">
    {(['Food', 'Accommodation', 'LocalTransport', 'Activities'] as const).map(category => <label key={category}>
      <input type="radio" name="category" value={category} defaultChecked={category === (entry?.category ?? 'Food')} required /><CategoryIcon category={category} size={20} /><span>{categoryNames[category]}</span>
    </label>)}
    </div><ValidationNotice field="category" /></fieldset><label>Description (optional)<ValidatedInput name="description" maxLength={1000} defaultValue={entry?.description} /></label>
    <MoneyFields initial={entry} required />
  </ActionForm>;
}
function StudioGroup({ studio, className, children }: { studio: boolean; className?: string; children: ReactNode }): ReactElement {
  return studio ? <div className={className}>{children}</div> : <>{children}</>;
}
function ActivityActions({ activity, path, cityId, done }: {
  activity: Activity; path: string; cityId: string; done: () => void;
}): ReactElement {
  return <><details className="planner-fold"><summary>Edit activity</summary>
    <ActivityForm key={JSON.stringify(activity)} path={path} cityId={cityId} activity={activity} done={done} />
  </details><ActivityMedia activity={activity} done={done} />
    <Remove path={`/activities/${activity.id}`} label="Delete activity" description={`Delete ${activity.name}.`} done={done} /></>;
}
/** ITN-10/12/14: activities and expenses are paged independently under their owning day. */
export function DayContent({ base, day, owner, revision, done, studio, initiallyExpanded, editor, openEditor }: {
  base: string; day: Day; owner: boolean; revision: number; done: () => void; studio: boolean; initiallyExpanded: boolean;
  editor?: ActivityEditorRequest | null; openEditor?: (request: ActivityEditorRequest) => void;
}): ReactElement {
  const [open, setOpen] = useState(initiallyExpanded);
  const activitiesPath = `${base}/days/${day.id}/activities`;
  const budgetsPath = `${base}/days/${day.id}/budgets`;
  const addSelected = editor?.day.id === day.id && !editor.activity;
  const addActivity = owner && (studio && openEditor ? <button type="button" className={styles.addActivityButton}
    aria-expanded={addSelected} aria-controls={addSelected ? 'studio-activity-inspector' : undefined}
    disabled={Boolean(editor)} onClick={event => openEditor({ day, trigger: event.currentTarget })}><Plus size={17} aria-hidden="true" />New activity</button> : <details className="planner-fold">
    <summary>New activity</summary><ActivityForm path={activitiesPath} cityId={day.cityId} done={done} />
  </details>);
  const content = <>
    <StudioGroup studio={studio} className={styles.activities}>{studio && <div className={styles.activityComposer}>
      <div className={styles.sectionHeading}><h3>Activities</h3></div>{addActivity}
    </div>}<Paged<Activity> path={activitiesPath} revision={revision} name="Activities" empty="No activities scheduled for this day.">{activity => <li key={activity.id}>
      {studio && <div className={styles.activityTime}>{activity.time ? <time>{activity.time}</time> : 'Any time'}</div>}
      <StudioGroup studio={studio} className={editor?.day.id === day.id && editor.activity?.id === activity.id ? `${styles.activityCard} ${styles.activitySelected}` : styles.activityCard}>
      {studio ? <div className={styles.activityMain}>
        {activity.attractionId === 'att-1' && !activity.images.length
          ? <div className={styles.activityThumb}><Image src="/art/journey/cairo-giza-film.webp" alt="" fill sizes="80px" /></div>
          : <div className={styles.activityGlyph}>{activity.attractionId ? <MapPin size={21} aria-hidden="true" /> : <Compass size={21} aria-hidden="true" />}</div>}
        <div className={styles.activityText}><h3>{activity.name}</h3><p>{activity.description}</p></div>
        {activity.cost && <p className={styles.activityCost}>{activity.cost.currency} {activity.cost.amount}</p>}
      </div> : <><h3>{activity.time && <time>{activity.time} · </time>}{activity.name}</h3><p>{activity.description}</p>
        {activity.cost && <p>{activity.cost.currency} {activity.cost.amount}</p>}</>}
      <ImageGallery images={activity.images} label={activity.name} />
      {owner && (studio ? <div className={styles.activityActions}>
        {openEditor ? <button type="button" className={styles.activityEditButton} aria-label={`Edit activity: ${activity.name}`}
          aria-expanded={editor?.day.id === day.id && editor.activity?.id === activity.id}
          aria-controls={editor?.day.id === day.id && editor.activity?.id === activity.id ? 'studio-activity-inspector' : undefined}
          disabled={Boolean(editor)} onClick={event => openEditor({ day, activity, trigger: event.currentTarget })}><Pencil size={16} aria-hidden="true" /></button> : <details className={styles.activityTool}>
          <summary aria-label={`Edit activity: ${activity.name}`}><Pencil size={16} aria-hidden="true" />Edit activity</summary>
          <ActivityForm key={JSON.stringify(activity)} path={activitiesPath} cityId={day.cityId} activity={activity} done={done} />
        </details>}
        <details className={styles.activityMenu}>
          <summary aria-label={`Manage activity: ${activity.name}`}><Ellipsis size={17} aria-hidden="true" /></summary>
          <ActivityMedia activity={activity} done={done} studio />
          <Remove appearance="product" path={`/activities/${activity.id}`} label="Delete activity" description={`Delete ${activity.name}.`} done={done} />
        </details>
      </div> : <ActivityActions activity={activity} path={activitiesPath} cityId={day.cityId} done={done} />)}
    </StudioGroup></li>}</Paged>
    </StudioGroup>{owner && <>{!studio && addActivity}
      <StudioGroup studio={studio} className={styles.expenses}><h3>Day expenses</h3><Paged<BudgetEntry> path={budgetsPath} revision={revision} name="Day expenses" empty="No separate budget entries for this day.">{entry => <li key={entry.id}>
        {studio ? <div className={styles.expenseMain}>
          <CategoryIcon category={entry.category} size={17} />
          <div><strong>{categoryNames[entry.category]}</strong>{entry.description && <p>{entry.description}</p>}</div>
          <span>{entry.currency} {entry.amount}</span>
        </div> : <><strong>{categoryNames[entry.category]} · {entry.currency} {entry.amount}</strong>{entry.description && <p>{entry.description}</p>}</>}
        <div className={studio ? styles.expenseActions : undefined}>
          <details className="planner-fold"><summary title={studio ? 'Edit budget entry' : undefined}>
            {studio && <Pencil className={styles.expenseActionIcon} size={16} aria-hidden="true" />}<span>Edit budget entry</span>
          </summary><EntryForm key={JSON.stringify(entry)} path={budgetsPath} entry={entry} done={done} /></details>
          <Remove label="Delete budget entry" path={`/budgets/${entry.id}`} description="Remove this amount from the day’s budget." done={done}
            summaryContent={studio ? <><Trash2 className={styles.expenseActionIcon} size={16} aria-hidden="true" /><span>Delete budget entry</span></> : undefined} />
        </div>
      </li>}</Paged><details className={studio ? styles.addAction : "planner-fold"}><summary>{studio && <Plus size={17} aria-hidden="true" />}New budget entry</summary><EntryForm path={budgetsPath} done={done} /></details></StudioGroup></>}
  </>;
  return studio ? <div className={styles.dayContent} style={{ '--studio-visible-activities': Math.min(day.activities.length, 10) } as CSSProperties}>{content}</div> : <details className="planner-fold" open={open} onToggle={event => setOpen(event.currentTarget.open)}><summary>Activities{owner && ' and expenses'}</summary>{open && content}</details>;
}
