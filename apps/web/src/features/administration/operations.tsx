'use client';

import { ValidationScope, ValidatedInput, ValidatedSelect, ValidatedTextarea, useQueryFeedback } from '../foundation/validation-scope';

import { TransactionHeading } from '../../components/ui/product-workflow';
import { useState, type ReactElement, type ReactNode } from 'react';
import { field, filterQuery, save } from '../../lib/planner-api';
import { readable, formatPlatformMoney, type Summary } from '../../lib/flight-api';
import styles from '../booking-browse.module.css';
import operations from './operations.module.css';
import { ActionForm, Paged, Resource } from '../itineraries/workflow';
import { AdminGate } from '../moderation/admin-gate';
import type { Actor } from '../../lib/api';
import { Input, Select, Checkbox } from '../../components/ui/form-controls';
import { Button, ButtonLink } from '../../components/ui/button';
import { OpticalSegmentedControl } from '../../components/ui/optical-segmented-control';

type Area = 'accounts' | 'providers' | 'bookings' | 'analytics' | 'audit';
interface Account { id: string; name: string; email: string; registeredAt: string; role: Actor['role']; status: Actor['status'] }
interface Revenue { kind: string; providerId: string; providerName: string; bookingCount: number; grossRevenueMinor: number; refundedMinor: number; revenueMinor: number }
interface Audit { id: string; actorId: string; action: string; targetKind: string; targetId: string; reason: string; occurredAt: string; correlationId: string }
const areas: Readonly<Record<Area, string>> = { accounts: 'Accounts', providers: 'Providers', bookings: 'Bookings', analytics: 'Provider revenue', audit: 'Audit log' };
const statuses = ['Active','Suspended','Deactivated'];
const roles = ['RegisteredUser','AirlineModerator','HotelModerator','Administrator'];
const actions = ['AccountCreated','AccountUpdated','TemporaryPasswordIssued','AccountSuspended','AccountReactivated','AccountDeactivated','ProviderCreated','ProviderStatusChanged','ProviderPoliciesChanged','ContentHidden','ContentDeleted','ReportDismissed','FlightCancelled','FlightScheduleChanged','RoomBlocked','RoomDeleted'];
const targets = ['User','Airline','Hotel','Flight','FlightBooking','HotelBooking','Room','Post','Comment','Review','Itinerary','Activity','Report'];

function SelectFilter({ label, name, values }: { label: string; name: string; values: readonly string[] }): ReactElement {
  return <label>{label}<ValidatedSelect appearance="product" name={name}><option value="">All</option>{values.map(value => <option key={value} value={value}>{readable(value)}</option>)}</ValidatedSelect></label>;
}
function Filters({ label, children, submit, feedback }: { label: string; children: ReactNode; submit: (query: string) => void; feedback: ReturnType<typeof useQueryFeedback> }): ReactElement {
  return <ValidationScope errors={feedback.fields}><form aria-label={label} className="planner-form" onChange={feedback.clear} onSubmit={event => {
    event.preventDefault(); feedback.begin();
    const data = new FormData(event.currentTarget);
    for (const [from, to] of [['fromDate', 'toDate'], ['from', 'to']] as const) {
      if (field(data, from) && field(data, to) && field(data, from) > field(data, to)) {
        feedback.invalid(to, 'The end date cannot be before the start date.'); return;
      }
    }
    if (field(data, 'actorId') && !/^[a-fA-F0-9]{24}$/.test(field(data, 'actorId'))) {
      feedback.invalid('actorId', 'Enter a 24-character actor ID using only the digits 0-9 and the letters a-f.'); return;
    }
    submit(filterQuery(data));
  }}><fieldset><div className="domain-grid">{children}</div><Button appearance="product" tone="primary" type="submit">{label}</Button></fieldset></form></ValidationScope>;
}
function PasswordField(): ReactElement {
  return <label>Temporary password<ValidatedInput appearance="product" type="password" name="temporaryPassword" autoComplete="new-password" minLength={8} maxLength={128} pattern="(?=.*[a-zA-Z])(?=.*[0-9]).{8,128}" title="Use at least eight characters, including a letter and a number." required /></label>;
}
function ModeratorCreate({ done }: { done: () => void }): ReactElement {
  return <details className="planner-fold"><summary>Create moderator</summary><ActionForm appearance="product" label="Create moderator account" action={(data, key) => save('POST', '/admin/moderators', { name: field(data, 'name'), email: field(data, 'email'), role: field(data, 'role'), providerId: field(data, 'providerId'), temporaryPassword: String(data.get('temporaryPassword')) }, key)} done={done}>
    <label>Name<ValidatedInput appearance="product" name="name" maxLength={100} required /></label><label>Email<ValidatedInput appearance="product" name="email" type="email" maxLength={254} required /></label>
    <label>Assignment type<ValidatedSelect appearance="product" name="role"><option value="HotelModerator">Hotel moderator</option><option value="AirlineModerator">Airline moderator</option></ValidatedSelect></label>
    <label>Assigned provider ID<ValidatedInput appearance="product" name="providerId" minLength={24} maxLength={24} pattern="[a-fA-F0-9]{24}" required /></label><PasswordField />
  </ActionForm></details>;
}
function StatusConfirmation({ description }: { description: string }): ReactElement {
  return <><label>Reason<ValidatedTextarea appearance="product" name="reason" rows={2} required /></label><label className="planner-check"><Checkbox appearance="product" required />{description}</label></>;
}
function AccountActions({ account, done }: { account: Account; done: () => void }): ReactElement | null {
  if (account.role === 'Administrator') return null;
  const action = account.status === 'Active' ? 'suspend' : 'reactivate';
  const label = account.status === 'Active' ? 'Suspend account' : 'Reactivate account';
  return <details className="planner-fold"><summary>Manage {account.name}</summary>
    {account.status !== 'Deactivated' && <ActionForm appearance="product" label={label} action={data => save('PATCH', `/admin/accounts/${account.id}/${action}`, { reason: field(data, 'reason'), confirmed: true })} done={done}>
      <StatusConfirmation description={`Confirm that you want to ${action} ${account.email}.`} /></ActionForm>}
    <details className="planner-fold"><summary>Issue a temporary password</summary><ActionForm appearance="product" label="Reset password" action={(data, key) => save('POST', `/admin/users/${account.id}/reset-password`, { temporaryPassword: String(data.get('temporaryPassword')) }, key)}>
      <PasswordField /><label className="planner-check"><Checkbox appearance="product" required />Reset the password for {account.email}.</label></ActionForm></details>
  </details>;
}
function Accounts(): ReactElement {
  const feedback = useQueryFeedback();
  const [query, setQuery] = useState(''); const [revision, setRevision] = useState(0); const done = (): void => setRevision(value => value + 1);
  return <section className="panel"><h2>Account directory</h2><Filters feedback={feedback} label="Search accounts" submit={setQuery}><label>Name or email<ValidatedInput appearance="product" name="keyword" type="search" /></label><SelectFilter name="role" label="Role" values={roles} /><SelectFilter name="status" label="Account status" values={statuses} /></Filters>
    <ModeratorCreate done={done} /><Paged<Account> key={query} path={`/admin/accounts?${query}`} revision={revision} onFailure={feedback.capture} name="Accounts" empty="No accounts match these filters.">{account => <li className={operations.accountRow} key={account.id}>
      <div className={operations.identity}><h3>{account.name}</h3><p>{account.email}</p><p>{readable(account.role)} · Registered <time dateTime={account.registeredAt}>{account.registeredAt.slice(0,10)}</time></p></div>
      <span className={operations.status} data-status={account.status}>{readable(account.status)}</span>
      <AccountActions account={account} done={done} />
    </li>}</Paged></section>;
}
function Providers(): ReactElement {
  const [target, setTarget] = useState<{ kind: string; id: string } | null>(null);
  return <section className="panel"><h2>Provider management</h2><p className="action-row"><ButtonLink tone="secondary" href="/flights/manage">Airline management</ButtonLink><ButtonLink tone="secondary" href="/hotels/create">Create hotel</ButtonLink><ButtonLink tone="secondary" href="/hotels/manage">Hotel management</ButtonLink></p>
    <h3>Find a provider</h3><form className="planner-form" onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); setTarget({ kind: field(data, 'kind'), id: field(data, 'id') }); }}>
      <label>Provider type<Select appearance="product" name="kind"><option>Airline</option><option>Hotel</option></Select></label><label>Provider ID<Input appearance="product" name="id" pattern="[a-fA-F0-9]{24}" minLength={24} maxLength={24} required /></label><Button appearance="product" tone="primary" type="submit">Open provider</Button>
    </form>{target && <ProviderStatus key={target.kind + target.id} kind={target.kind} id={target.id} />}</section>;
}
function ProviderStatus({ kind, id }: { kind: string; id: string }): ReactElement {
  const [revision, setRevision] = useState(0);
  return <Resource<{ name: string; status: 'Active' | 'Deactivated' }> path={`/${kind === 'Hotel' ? 'hotels' : 'airlines'}/${id}`} revision={revision}>{provider => {
    const action = provider.status === 'Active' ? 'deactivate' : 'reactivate';
    return <div><h3>{provider.name}</h3><p>{kind} · {provider.status}</p><ActionForm appearance="product" key={action} label={provider.status === 'Active' ? 'Deactivate provider' : 'Reactivate provider'} action={data => save('PATCH', `/admin/providers/${kind}/${id}/${action}`, { confirmed: true, reason: field(data, 'reason') })} done={() => setRevision(value => value + 1)}>
      <StatusConfirmation description={`Confirm that you want to ${action} ${provider.name}.`} /></ActionForm></div>;
  }}</Resource>;
}
function Bookings(): ReactElement {
  const feedback = useQueryFeedback();
  const [query, setQuery] = useState('');
  return <section className="panel"><h2>Booking register</h2><Filters feedback={feedback} label="Filter bookings" submit={setQuery}><SelectFilter label="Booking type" name="type" values={['Flight','Hotel']} /><SelectFilter label="Status" name="status" values={['PendingPayment','Confirmed','Completed','Expired','Cancelled']} />
    <label>Travel starts from<ValidatedInput appearance="product" type="date" name="fromDate" /></label><label>Travel starts through<ValidatedInput appearance="product" type="date" name="toDate" /></label></Filters>
    <Paged<Summary & { owner: { name: string } }> key={query} path={`/admin/bookings?${query}`} revision={0} onFailure={feedback.capture} name="Bookings" empty="No bookings match these filters.">{booking => <li key={`${booking.kind}-${booking.id}`}><h3>{booking.reference ?? 'Unconfirmed booking'}</h3>
      <p>{booking.owner.name} · {booking.providerName} · {booking.kind}</p><p>{booking.travelStartDate} – {booking.travelEndDate}</p><p>{formatPlatformMoney(booking.totalMinor)} · {readable(booking.status)}</p>
      {booking.holdExpiresAt && <p>Hold expires {booking.holdExpiresAt}</p>}{booking.invalidationReason && <p>{booking.invalidationReason}</p>}{booking.refund && <p>Refund {formatPlatformMoney(booking.refund.amountMinor)} · {booking.refund.status}</p>}
    </li>}</Paged></section>;
}
function Analytics(): ReactElement {
  const feedback = useQueryFeedback();
  const [query, setQuery] = useState('');
  return <section className="panel"><h2>Provider revenue</h2><p>Payments and completed refunds within the selected UTC dates, up to 366 days.</p><Filters feedback={feedback} label="View revenue" submit={setQuery}>
    <label>From date<ValidatedInput appearance="product" type="date" name="fromDate" required /></label><label>Through date<ValidatedInput appearance="product" type="date" name="toDate" required /></label></Filters>
    {query && <Paged<Revenue> key={query} path={`/admin/analytics?${query}`} revision={0} onFailure={feedback.capture} name="Revenue" empty="No provider payments or refunds in this period.">{row => <li key={`${row.kind}-${row.providerId}`}><h3>{row.providerName}</h3><p>{row.kind} · {row.bookingCount} paid bookings</p>
      <dl className="planner-ledger"><div><dt>Gross payments</dt><dd>{formatPlatformMoney(row.grossRevenueMinor)}</dd></div><div><dt>Refunds</dt><dd>{formatPlatformMoney(row.refundedMinor)}</dd></div><div><dt>Net revenue</dt><dd>{formatPlatformMoney(row.revenueMinor)}</dd></div></dl></li>}</Paged>}</section>;
}
function AuditLog(): ReactElement {
  const feedback = useQueryFeedback();
  const [query, setQuery] = useState('');
  return <section className="panel"><h2>Administrative audit log</h2><Filters feedback={feedback} label="Filter audit log" submit={input => { const params = new URLSearchParams(input); if (params.has('from')) params.set('from', `${params.get('from')}T00:00:00.000Z`); if (params.has('to')) params.set('to', `${params.get('to')}T23:59:59.999Z`); setQuery(params.toString()); }}>
    <label>Actor ID<ValidatedInput appearance="product" name="actorId" /></label><SelectFilter label="Action" name="action" values={actions} /><SelectFilter label="Target type" name="targetKind" values={targets} />
    <label>From (UTC)<ValidatedInput appearance="product" type="date" name="from" /></label><label>Through (UTC)<ValidatedInput appearance="product" type="date" name="to" /></label></Filters>
    <Paged<Audit> key={query} path={`/admin/audit-logs?${query}`} revision={0} onFailure={feedback.capture} name="Audit log" empty="No audit records match these filters.">{entry => <li key={entry.id}><h3>{readable(entry.action)}</h3><p>{entry.reason === entry.action ? readable(entry.reason) : entry.reason}</p><p>{entry.occurredAt} · {entry.targetKind} {entry.targetId}</p><small>Actor {entry.actorId} · Request {entry.correlationId}</small></li>}</Paged></section>;
}
export function Administration(): ReactElement {
  const [area, setArea] = useState<Area>('accounts');
  return <main id="main" data-aero-product-journey="" data-aero-operational="admin" data-aero-optics="actions" tabIndex={-1} className={`community-main planner-workspace ${styles.page} ${styles.workspace}`}>
    <AdminGate><TransactionHeading ancestors={[]} current="Administration" title="Administration" description="Manage accounts, providers, bookings and operational records." action={<ButtonLink tone="secondary" href="/admin/moderation">Moderation queue</ButtonLink>} />
    <OpticalSegmentedControl<Area> label="Administration areas" value={area} onChange={setArea}
      options={(Object.keys(areas) as Area[]).map(value => ({ value, label: areas[value] }))} />
    {area === 'accounts' && <Accounts />}{area === 'providers' && <Providers />}{area === 'bookings' && <Bookings />}{area === 'analytics' && <Analytics />}{area === 'audit' && <AuditLog />}
  </AdminGate></main>;
}
