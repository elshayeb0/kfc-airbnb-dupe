'use client';

import Link from 'next/link';
import { useState, type ReactElement, type ReactNode } from 'react';
import { field, filterQuery, save } from '../../lib/planner-api';
import { readable, usd, type Summary } from '../../lib/flight-api';
import { ActionForm, Paged, Resource } from '../itineraries/workflow';
import { AdminGate } from '../moderation/admin-gate';
import type { Actor } from '../../lib/api';

type Area = 'accounts' | 'providers' | 'bookings' | 'analytics' | 'audit';
interface Account { id: string; name: string; email: string; registeredAt: string; role: Actor['role']; status: Actor['status'] }
interface Revenue { kind: string; providerId: string; providerName: string; bookingCount: number; grossRevenueUsdMinor: number; refundedUsdMinor: number; revenueUsdMinor: number }
interface Audit { id: string; actorId: string; action: string; targetKind: string; targetId: string; reason: string; occurredAt: string; correlationId: string }
const areas: Readonly<Record<Area, string>> = { accounts: 'Accounts', providers: 'Providers', bookings: 'Bookings', analytics: 'Provider revenue', audit: 'Audit log' };
const statuses = ['Active','Suspended','Deactivated'];
const roles = ['RegisteredUser','AirlineModerator','HotelModerator','Administrator'];
const actions = ['AccountCreated','AccountUpdated','TemporaryPasswordIssued','AccountSuspended','AccountReactivated','AccountDeactivated','ProviderCreated','ProviderStatusChanged','ProviderPoliciesChanged','ContentHidden','ContentDeleted','ReportDismissed','FlightCancelled','FlightScheduleChanged','RoomBlocked','RoomDeleted'];
const targets = ['User','Airline','Hotel','Flight','FlightBooking','HotelBooking','Room','Post','Comment','Review','Itinerary','Activity','Report'];

function SelectFilter({ label, name, values }: { label: string; name: string; values: readonly string[] }): ReactElement {
  return <label>{label}<select name={name}><option value="">All</option>{values.map(value => <option key={value} value={value}>{readable(value)}</option>)}</select></label>;
}
function Filters({ label, children, submit }: { label: string; children: ReactNode; submit: (query: string) => void }): ReactElement {
  return <form aria-label={label} className="planner-form" onSubmit={event => { event.preventDefault(); submit(filterQuery(new FormData(event.currentTarget))); }}><fieldset><div className="domain-grid">{children}</div><button>{label}</button></fieldset></form>;
}
function PasswordField(): ReactElement {
  return <label>Temporary password<input type="password" name="temporaryPassword" autoComplete="new-password" minLength={8} maxLength={128} pattern="(?=.*[a-zA-Z])(?=.*[0-9]).{8,128}" title="Use at least eight characters, including a letter and a number." required /></label>;
}
function ModeratorCreate({ done }: { done: () => void }): ReactElement {
  return <details className="planner-fold"><summary>Create moderator</summary><ActionForm label="Create moderator account" action={(data, key) => save('POST', '/admin/moderators', { name: field(data, 'name'), email: field(data, 'email'), role: field(data, 'role'), providerId: field(data, 'providerId'), temporaryPassword: String(data.get('temporaryPassword')) }, key)} done={done}>
    <label>Name<input name="name" maxLength={100} required /></label><label>Email<input name="email" type="email" maxLength={254} required /></label>
    <label>Assignment type<select name="role"><option value="HotelModerator">Hotel moderator</option><option value="AirlineModerator">Airline moderator</option></select></label>
    <label>Assigned provider ID<input name="providerId" minLength={24} maxLength={24} pattern="[a-fA-F0-9]{24}" required /></label><PasswordField />
  </ActionForm></details>;
}
function StatusConfirmation({ description }: { description: string }): ReactElement {
  return <><label>Reason<textarea name="reason" rows={2} required /></label><label className="planner-check"><input type="checkbox" required />{description}</label></>;
}
function AccountActions({ account, done }: { account: Account; done: () => void }): ReactElement | null {
  if (account.role === 'Administrator') return null;
  const action = account.status === 'Active' ? 'suspend' : 'reactivate';
  const label = account.status === 'Active' ? 'Suspend account' : 'Reactivate account';
  return <details className="planner-fold"><summary>Manage {account.name}</summary>
    {account.status !== 'Deactivated' && <ActionForm label={label} action={data => save('PATCH', `/admin/accounts/${account.id}/${action}`, { reason: field(data, 'reason'), confirmed: true })} done={done}>
      <StatusConfirmation description={`Confirm that you want to ${action} ${account.email}.`} /></ActionForm>}
    <details className="planner-fold"><summary>Issue a temporary password</summary><ActionForm label="Reset password" action={(data, key) => save('POST', `/admin/users/${account.id}/reset-password`, { temporaryPassword: String(data.get('temporaryPassword')) }, key)}>
      <PasswordField /><label className="planner-check"><input type="checkbox" required />Reset the password for {account.email}.</label></ActionForm></details>
  </details>;
}
function Accounts(): ReactElement {
  const [query, setQuery] = useState(''); const [revision, setRevision] = useState(0); const done = (): void => setRevision(value => value + 1);
  return <section className="panel"><h2>Account directory</h2><Filters label="Search accounts" submit={setQuery}><label>Name or email<input name="keyword" type="search" /></label><SelectFilter name="role" label="Role" values={roles} /><SelectFilter name="status" label="Account status" values={statuses} /></Filters>
    <ModeratorCreate done={done} /><Paged<Account> key={query} path={`/admin/accounts?${query}`} revision={revision} name="Accounts" empty="No accounts match these filters.">{account => <li key={account.id}>
      <h3>{account.name}</h3><p>{account.email}</p><p>{readable(account.role)} · {account.status} · Registered {account.registeredAt.slice(0,10)}</p><AccountActions account={account} done={done} />
    </li>}</Paged></section>;
}
function Providers(): ReactElement {
  const [target, setTarget] = useState<{ kind: string; id: string } | null>(null);
  return <section className="panel"><h2>Provider management</h2><p className="action-row"><Link href="/flights/manage">Airline management</Link><Link href="/hotels/create">Create hotel</Link><Link href="/hotels/manage">Hotel management</Link></p>
    <h3>Find a provider</h3><form className="planner-form" onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); setTarget({ kind: field(data, 'kind'), id: field(data, 'id') }); }}>
      <label>Provider type<select name="kind"><option>Airline</option><option>Hotel</option></select></label><label>Provider ID<input name="id" pattern="[a-fA-F0-9]{24}" minLength={24} maxLength={24} required /></label><button>Open provider</button>
    </form>{target && <ProviderStatus key={target.kind + target.id} kind={target.kind} id={target.id} />}</section>;
}
function ProviderStatus({ kind, id }: { kind: string; id: string }): ReactElement {
  const [revision, setRevision] = useState(0);
  return <Resource<{ name: string; status: 'Active' | 'Deactivated' }> path={`/${kind === 'Hotel' ? 'hotels' : 'airlines'}/${id}`} revision={revision}>{provider => {
    const action = provider.status === 'Active' ? 'deactivate' : 'reactivate';
    return <div><h3>{provider.name}</h3><p>{kind} · {provider.status}</p><ActionForm key={action} label={provider.status === 'Active' ? 'Deactivate provider' : 'Reactivate provider'} action={data => save('PATCH', `/admin/providers/${kind}/${id}/${action}`, { confirmed: true, reason: field(data, 'reason') })} done={() => setRevision(value => value + 1)}>
      <StatusConfirmation description={`Confirm that you want to ${action} ${provider.name}.`} /></ActionForm></div>;
  }}</Resource>;
}
function Bookings(): ReactElement {
  const [query, setQuery] = useState('');
  return <section className="panel"><h2>Booking register</h2><Filters label="Filter bookings" submit={setQuery}><SelectFilter label="Booking type" name="type" values={['Flight','Hotel']} /><SelectFilter label="Status" name="status" values={['PendingPayment','Confirmed','Completed','Expired','Cancelled']} />
    <label>Travel starts from<input type="date" name="fromDate" /></label><label>Travel starts through<input type="date" name="toDate" /></label></Filters>
    <Paged<Summary & { owner: { name: string } }> key={query} path={`/admin/bookings?${query}`} revision={0} name="Bookings" empty="No bookings match these filters.">{booking => <li key={`${booking.kind}-${booking.id}`}><h3>{booking.reference ?? 'Unconfirmed booking'}</h3>
      <p>{booking.owner.name} · {booking.providerName} · {booking.kind}</p><p>{booking.travelStartDate} – {booking.travelEndDate}</p><p>{usd(booking.totalUsdMinor)} · {readable(booking.status)}</p>
      {booking.holdExpiresAt && <p>Hold expires {booking.holdExpiresAt}</p>}{booking.invalidationReason && <p>{booking.invalidationReason}</p>}{booking.refund && <p>Refund {usd(booking.refund.amountUsdMinor)} · {booking.refund.status}</p>}
    </li>}</Paged></section>;
}
function Analytics(): ReactElement {
  const [query, setQuery] = useState('');
  return <section className="panel"><h2>Provider revenue</h2><p>Payments and completed refunds within the selected UTC dates, up to 366 days.</p><Filters label="View revenue" submit={setQuery}>
    <label>From date<input type="date" name="fromDate" required /></label><label>Through date<input type="date" name="toDate" required /></label></Filters>
    {query && <Paged<Revenue> key={query} path={`/admin/analytics?${query}`} revision={0} name="Revenue" empty="No provider payments or refunds in this period.">{row => <li key={`${row.kind}-${row.providerId}`}><h3>{row.providerName}</h3><p>{row.kind} · {row.bookingCount} paid bookings</p>
      <dl className="planner-ledger"><div><dt>Gross payments</dt><dd>{usd(row.grossRevenueUsdMinor)}</dd></div><div><dt>Refunds</dt><dd>{usd(row.refundedUsdMinor)}</dd></div><div><dt>Net revenue</dt><dd>{usd(row.revenueUsdMinor)}</dd></div></dl></li>}</Paged>}</section>;
}
function AuditLog(): ReactElement {
  const [query, setQuery] = useState('');
  return <section className="panel"><h2>Administrative audit log</h2><Filters label="Filter audit log" submit={input => { const params = new URLSearchParams(input); if (params.has('from')) params.set('from', `${params.get('from')}T00:00:00.000Z`); if (params.has('to')) params.set('to', `${params.get('to')}T23:59:59.999Z`); setQuery(params.toString()); }}>
    <label>Actor ID<input name="actorId" pattern="[a-fA-F0-9]{24}" /></label><SelectFilter label="Action" name="action" values={actions} /><SelectFilter label="Target type" name="targetKind" values={targets} />
    <label>From (UTC)<input type="date" name="from" /></label><label>Through (UTC)<input type="date" name="to" /></label></Filters>
    <Paged<Audit> key={query} path={`/admin/audit-logs?${query}`} revision={0} name="Audit log" empty="No audit records match these filters.">{entry => <li key={entry.id}><h3>{readable(entry.action)}</h3><p>{entry.reason}</p><p>{entry.occurredAt} · {entry.targetKind} {entry.targetId}</p><small>Actor {entry.actorId} · Request {entry.correlationId}</small></li>}</Paged></section>;
}
export function Administration(): ReactElement {
  const [area, setArea] = useState<Area>('accounts');
  return <div className="planner-workspace domain-stack"><AdminGate><header className="planner-title"><h1>Administration</h1><Link href="/admin/moderation">Open moderation queue →</Link></header>
    <nav className="action-row" aria-label="Administration areas">{(Object.keys(areas) as Area[]).map(value => <button type="button" className={area === value ? undefined : 'secondary'} aria-pressed={area === value} key={value} onClick={() => setArea(value)}>{areas[value]}</button>)}</nav>
    {area === 'accounts' && <Accounts />}{area === 'providers' && <Providers />}{area === 'bookings' && <Bookings />}{area === 'analytics' && <Analytics />}{area === 'audit' && <AuditLog />}
  </AdminGate></div>;
}
