'use client';

import Link from 'next/link';
import { Button, ButtonLink } from '../../components/ui/button';
import { TransactionHeading } from '../../components/ui/product-workflow';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { ApiError, getAuthCapabilities, signOut, type Actor, type ApiFieldError } from '../../lib/api';
import { changePassword, deactivate, removeFavourite, resendVerification, updateProfile, type AuthenticationMethods, type Favourite, type Profile } from '../../lib/accounts-api';
import type { Page } from '../../lib/hotels-api';
import { RegistrationForm, SignInForm } from '../foundation/account-panel';
import { FieldErrorMessage, fieldMessage } from '../foundation/error-message';
import { useActor } from '../community/use-actor';
import { ActionForm, Loading, Pager, ReferenceSelect, formText, useProductRead } from './product-data';
import { Input, Checkbox } from '../../components/ui/form-controls';

export function NewPassword({ errors = [] }: {
  errors?: readonly ApiFieldError[];
}): ReactElement {
  const id = useId();
  const invalid = Boolean(fieldMessage(errors, 'newPassword'));
  return <><label>New password<Input appearance="product" type="password" name="newPassword" autoComplete="new-password" required minLength={8} maxLength={128} pattern="(?=.*[A-Za-z])(?=.*[0-9]).{8,}"
    aria-invalid={invalid || undefined}
    aria-describedby={invalid ? id + '-hint ' + id + '-error' : id + '-hint'} />
    <span id={id + '-hint'} className="hint">At least 8 characters, including a letter and a number.</span></label>
    <FieldErrorMessage id={id + '-error'} errors={errors} field="newPassword" /></>;
}
function ProfileForm({ onSaved }: { onSaved: (name: string) => void }): ReactElement {
  const validationId = useId();
  const [revision, refresh] = useState(0);
  const [updated, setUpdated] = useState<Profile | null>(null);
  const state = useProductRead<Profile>('/users/me', revision);
  if (state.phase !== 'ready') return <section className="panel aero-account-profile"><h2>Traveler profile</h2><Loading state={state} />
    {state.phase === 'error' && <Button appearance="product" tone="secondary" type="button" onClick={() => refresh(value => value + 1)}>Retry loading profile</Button>}
  </section>;
  const profile: Profile = updated ?? state.data;
  return <section className="panel aero-account-profile"><h2>Traveler profile</h2><p className="muted">{profile.email} · Joined {new Date(profile.registeredAt).toLocaleDateString()}</p>
    <ActionForm label="Save profile" submit={async data => {
      const saved: Profile = await updateProfile({name: formText(data, 'name'), phone: formText(data, 'phone') || null, preferredCurrency: formText(data, 'currency')});
      setUpdated(saved);
      onSaved(saved.name);
      return 'Profile saved.';
    }} fieldFeedback={{
      names: ['name', 'phone', 'preferredCurrency'],
      render: errors => <>
        <label>Name<Input appearance="product" name="name" defaultValue={profile.name} maxLength={100} autoComplete="name" required
          aria-invalid={Boolean(fieldMessage(errors, 'name')) || undefined}
          aria-describedby={fieldMessage(errors, 'name') ? validationId + '-name' : undefined} /></label>
        <FieldErrorMessage id={validationId + '-name'} errors={errors} field="name" />
        <label>Phone number<Input appearance="product" type="tel" name="phone" defaultValue={profile.phone ?? ''} autoComplete="tel" maxLength={30}
          aria-invalid={Boolean(fieldMessage(errors, 'phone')) || undefined}
          aria-describedby={fieldMessage(errors, 'phone') ? validationId + '-phone' : undefined} /></label>
        <FieldErrorMessage id={validationId + '-phone'} errors={errors} field="phone" />
        <ReferenceSelect optical label="Preferred currency" name="currency" initial={profile.preferredCurrency} kind="currencies" required
          validationMessage={fieldMessage(errors, 'preferredCurrency')} />
      </>
    }} /></section>;
}
function Favourites(): ReactElement {
  const [page, change] = useState(1);
  const [revision, refresh] = useState(0);
  const list = useProductRead<Page<Favourite>>('/favourites?page=' + page, revision);
  return <section className="panel" id="favourites"><h2>Saved places &amp; plans</h2>{list.phase !== 'ready' ? <><Loading state={list} />
    {list.phase === 'error' && <Button appearance="product" tone="secondary" type="button" onClick={() => refresh(value => value + 1)}>Retry loading saved places</Button>}
  </> : <>
    {list.data.items.length === 0 && <p className="empty-state">Your favourite hotels and public itineraries will appear here.</p>}
    {list.data.items.length > 0 && <ul className="aero-account-favourites">{list.data.items.map(item => <li key={item.id}><Link href={(item.kind === 'Hotel' ? '/hotels/' : '/itineraries/public/') + item.targetId}>{item.title}</Link><span className="muted"> · {item.kind}</span>
      <details><summary>Remove from favourites</summary><ActionForm tone="secondary" label="Confirm removal" submit={async () => { await removeFavourite(item.id); if (list.data.items.length === 1 && page > 1) change(page - 1); else refresh(x => x + 1); }} /></details>
    </li>)}</ul>}<Pager page={page} total={list.data.total} size={list.data.pageSize} change={change} /></>}</section>;
}
interface PasswordSettingsProps {
  mandatory?: boolean;
  onSignedOut: (message: string) => void;
}

function ChangePasswordSettings({
  mandatory = false,
  onSignedOut,
}: PasswordSettingsProps): ReactElement {
  const passwordErrorId = useId();
  return <details open={mandatory}><summary>Change password</summary>
      <ActionForm label="Change password" submit={async data => {
        try {
          await changePassword(String(data.get('currentPassword')), String(data.get('newPassword')));
        } catch (cause: unknown) {
          if (cause instanceof ApiError &&
              cause.status === 401 &&
              cause.code === 'INVALID_CREDENTIALS' &&
              cause.message === 'Current password is incorrect') {
            throw new ApiError(cause.status, {
              code: cause.code,
              message: cause.message,
              requestId: cause.requestId,
              details: cause.details,
              fieldErrors: [...cause.fieldErrors, {
                field: 'currentPassword',
                code: cause.code,
                message: cause.message
              }]
            });
          }
          throw cause;
        }
        onSignedOut('Password changed. Sign in again with your new password.');
      }} fieldFeedback={{
        names: ['currentPassword', 'newPassword'],
        render: errors => <>
          <label>Current password<Input appearance="product" name="currentPassword" type="password" autoComplete="current-password" maxLength={128} required
            aria-invalid={Boolean(fieldMessage(errors, 'currentPassword')) || undefined}
            aria-describedby={fieldMessage(errors, 'currentPassword') ? passwordErrorId : undefined} /></label>
          <FieldErrorMessage id={passwordErrorId} errors={errors} field="currentPassword" />
          <NewPassword errors={errors} />
        </>
      }} />
    </details>;
}

function ConfiguredAuthenticationMethods({
  onSignedOut,
}: PasswordSettingsProps): ReactElement {
  const state = useProductRead<AuthenticationMethods>(
    '/auth/methods',
    0,
  );

  const [googleAvailability, setGoogleAvailability] =
    useState<'checking' | 'enabled' | 'disabled' | 'unknown'>(
      'checking',
    );

  useEffect(() => {
    const controller = new AbortController();

    void getAuthCapabilities(controller.signal)
      .then(capabilities => {
        if (!controller.signal.aborted) {
          setGoogleAvailability(
            capabilities.google ? 'enabled' : 'disabled',
          );
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setGoogleAvailability('unknown');
        }
      });

    return () => controller.abort();
  }, []);

  if (state.phase !== 'ready') {
    return <Loading state={state} />;
  }

  const methods = state.data;

  if (
    typeof methods.hasPassword !== 'boolean' ||
    !Array.isArray(methods.connectedProviders) ||
    methods.connectedProviders.some(provider => provider !== 'google')
  ) {
    return <p role="alert" className="notice error">
      Authentication settings are temporarily unavailable.
    </p>;
  }

  const googleConnected =
    methods.connectedProviders.includes('google');

  return <>
    {googleConnected && <>
      <p className="notice">
        Google is connected to your account.
        {googleAvailability === 'enabled' &&
          ' Google sign-in is enabled.'}
        {googleAvailability === 'disabled' &&
          ' Google sign-in is currently disabled.'}
      </p>

      {googleAvailability === 'checking' &&
        <p role="status" className="muted">
          Checking Google sign-in availability…
        </p>}

      {googleAvailability === 'unknown' &&
        <p className="muted">
          Google sign-in availability could not be confirmed.
        </p>}

      <div className="action-row">
        <a
          href="https://myaccount.google.com/"
          target="_blank"
          rel="noopener noreferrer"
        >
          Manage Google account
        </a>
        <a
          href="https://accounts.google.com/signin/recovery"
          target="_blank"
          rel="noopener noreferrer"
        >
          Google account recovery
        </a>
      </div>
    </>}

    {methods.hasPassword
      ? <ChangePasswordSettings onSignedOut={onSignedOut} />
      : <p className="muted">
          No local password is configured for this account.
          {googleConnected &&
            ' Ordinary password reset cannot create a local password. Use Google account recovery if you lose access to Google.'}
        </p>}

    {!methods.hasPassword &&
      googleConnected &&
      (googleAvailability === 'disabled' ||
        googleAvailability === 'unknown') && (
        <p role="alert" className="notice error">
          Your account has no local password and Google
          sign-in is disabled or could not be confirmed.
          Contact the application administrator before
          signing out if you need help maintaining access.
        </p>
      )}

    {!methods.hasPassword && !googleConnected && (
      <p role="alert" className="notice error">
        No sign-in method was found. Contact support before signing out.
      </p>
    )}
  </>;
}

function AccountHome({ actor }: {actor: Actor}): ReactElement {
  const [signedOut, setSignedOut] = useState('');
  const [name, setName] = useState(actor.name);
  if (signedOut) return <section className="panel"><h1>Your account</h1><p role="status">{signedOut}</p><a className="hero-link" href="/account">Sign in</a></section>;
  const role = actor.role;
  return <div className="aero-account-home" data-aero-operational="account" data-aero-optics="actions">
    <TransactionHeading ancestors={[]} current="Account" title={name}
      description={<p>Your account · {({RegisteredUser:'Traveler', AirlineModerator:'Airline moderator', HotelModerator:'Hotel moderator', Administrator:'Administrator'})[role]} · {actor.status}</p>} />
    {actor.mustChangePassword ? <p className="notice">Change your temporary password before opening your workspace.</p> : <>
      <nav className="aero-account-workspace" aria-label="Your workspace">{role === 'RegisteredUser' ? <>
        <ButtonLink tone="secondary" href="/hotels/bookings">Hotel reservations</ButtonLink><ButtonLink tone="secondary" href="/flights/bookings">Flight bookings</ButtonLink>
        <ButtonLink tone="secondary" href="/itineraries/mine">My itineraries</ButtonLink></> : <ButtonLink tone="secondary" href={role === 'HotelModerator' ? '/hotels/manage' : role === 'Administrator' ? '/admin' : '/flights/manage'}>Open workspace</ButtonLink>}</nav>
    </>}
    <div className="aero-account-layout">
    {!actor.mustChangePassword && <div className="aero-account-stack"><ProfileForm onSaved={setName} />{role === 'RegisteredUser' && <Favourites />}</div>}
    <div className="aero-account-stack">
    <section className="panel aero-account-security"><h2>Account security</h2>{actor.mustChangePassword
      ? <ChangePasswordSettings mandatory onSignedOut={setSignedOut} />
      : <ConfiguredAuthenticationMethods onSignedOut={setSignedOut} />
    }{!actor.mustChangePassword && role === 'RegisteredUser' && <details><summary>Email verification</summary><ActionForm tone="secondary" label="Resend verification email" submit={async () => { await resendVerification(); return 'Verification request received. Check your inbox.'; }} /></details>}
    <ActionForm tone="secondary" label="Sign out" submit={async () => { await signOut(); setSignedOut('You have signed out.'); }} /></section>
    {role === 'RegisteredUser' && !actor.mustChangePassword && <section className="panel aero-account-lifecycle"><h2>Account lifecycle</h2><details><summary>Deactivate account</summary>
      <p>You can deactivate after all confirmed travel is complete. Your sessions will end and your public posts and itineraries will be hidden.</p>
      <ActionForm tone="danger" label="Deactivate my account" submit={async () => { await deactivate(); setSignedOut('Your account has been deactivated.'); }}>
        <label className="consent"><Checkbox appearance="product" required />I confirm that I want to deactivate my account.</label>
      </ActionForm></details></section>}
    </div></div>
  </div>;
}
function googleAuthFeedback(
  status: string | null,
  signedOut: boolean,
): string {
  switch (status) {
    case 'registration-required':
      return 'Create your account using Sign up with Google first.';

    case 'link-required':
      return 'An account already exists. Sign in using your original sign-in method.';

    case 'email-ineligible':
      return 'Google registration requires an eligible verified email address.';

    case 'failed':
      return 'Google sign-in could not be completed. Please try again.';

    case 'success':
      return signedOut
        ? 'No active session was found. Please try signing in again.'
        : '';

    default:
      return '';
  }
}

export function AccountScreen({
  returnTo,
  googleStatus = null,
}: {
  returnTo: string | null;
  googleStatus?: string | null;
}): ReactElement {
  const state = useActor();

  useEffect(() => {
    if (
      googleStatus === 'success' &&
      returnTo &&
      state.kind === 'signedIn' &&
      state.actor.role === 'RegisteredUser' &&
      state.actor.status === 'Active' &&
      !state.actor.mustChangePassword
    ) {
      window.location.replace(returnTo);
    }
  }, [googleStatus, returnTo, state]);

  if (state.kind === 'checking') return <p role="status">Checking your session…</p>;
  if (state.kind === 'failed') return <p role="alert" className="notice error">{state.message}</p>;
  const googleError = googleAuthFeedback(
    googleStatus,
    state.kind === 'signedOut',
  );

  if (state.kind === 'signedIn') return <>
    {googleError && <p role="alert" className="notice error">{googleError}</p>}
    <AccountHome actor={state.actor} />
  </>;
  function onSignIn(actor: Actor): void {
    const next = actor.mustChangePassword ? '/account' : returnTo ?? ({RegisteredUser:'/account', HotelModerator:'/hotels/manage', AirlineModerator:'/flights/manage', Administrator:'/admin'})[actor.role];
    window.location.assign(next);
  }
  return <div className="aero-account-auth" data-aero-operational="account" data-aero-optics="actions">
    <TransactionHeading ancestors={[]} current="Account" title={<>Your <em>account.</em></>}
      description="Sign in to manage bookings, save places, and plan itineraries." />
    {googleError && <p role="alert" className="notice error">{googleError}</p>}
    <div className="aero-account-layout">
    <section className="panel aero-account-signin"><SignInForm onSignedIn={onSignIn} returnTo={returnTo} /><Link className="aero-account-recovery-link" href="/account/forgot-password">Forgot your password?</Link></section>
    <details className="panel aero-account-register" open={googleStatus === 'registration-required' || undefined}>
      <summary>New to aero? Create an account</summary>
      <RegistrationForm returnTo={returnTo} />
    </details>
  </div></div>;
}
