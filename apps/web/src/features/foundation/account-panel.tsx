'use client';

import Link from 'next/link';
import { GoogleAuthButton } from './google-auth-button';
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { ApiError, currentActor, register, signIn, signOut, startGoogleAuth, type Actor, type ApiFieldError } from '../../lib/api';
import { ErrorMessage, FieldErrorMessage, errorMessage, fieldErrors, fieldMessage } from './error-message';
import { Button } from '../../components/ui/button';
import { Input, Checkbox } from '../../components/ui/form-controls';

interface SignInFormProps {
  onSignedIn: (actor: Actor) => void;
  returnTo?: string | null;
}

export function SignInForm({
  onSignedIn,
  returnTo = null,
}: SignInFormProps): ReactElement {
  const [pending, setPending] = useState<boolean>(false);
  const [googlePending, setGooglePending] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [errors, setErrors] = useState<readonly ApiFieldError[]>([]);

  useEffect(() => {
    function restore(): void {
      setGooglePending(false);
    }

    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);

  async function startGoogle(): Promise<void> {
    if (pending || googlePending) return;

    setError('');
    setErrors([]);

    setGooglePending(true);

    try {
      const destination = await startGoogleAuth(
        'sign-in',
        false,
        returnTo,
      );

      window.location.assign(destination);
    } catch (cause: unknown) {
      setError(errorMessage(cause));
      setGooglePending(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    if (pending || googlePending) return;
    const form: HTMLFormElement = event.currentTarget;
    const fields: FormData = new FormData(form);
    setPending(true);
    setError('');
    setErrors([]);
    try {
      const actor: Actor = await signIn(String(fields.get('email')), String(fields.get('password')));
      form.reset();
      onSignedIn(actor);
    } catch (cause: unknown) {
      setError(errorMessage(cause));
      setErrors(fieldErrors(cause));
    } finally {
      setPending(false);
    }
  }

  return <form onSubmit={submit} aria-labelledby="sign-in-title">
    <h3 id="sign-in-title">Welcome back</h3>
    <fieldset disabled={pending || googlePending}>
      <legend className="sr-only">Sign in details</legend>
      <label htmlFor="login-email">Email</label><Input appearance="product" id="login-email" name="email" type="email" maxLength={254} autoComplete="username" aria-invalid={Boolean(fieldMessage(errors, 'email'))} aria-describedby={fieldMessage(errors, 'email') ? 'login-email-error' : undefined} required />
      <FieldErrorMessage id="login-email-error" errors={errors} field="email" />
      <label htmlFor="login-password">Password</label><Input appearance="product" id="login-password" name="password" type="password" maxLength={128} autoComplete="current-password" aria-invalid={Boolean(fieldMessage(errors, 'password'))} aria-describedby={fieldMessage(errors, 'password') ? 'login-password-error' : undefined} required />
      <FieldErrorMessage id="login-password-error" errors={errors} field="password" />
      <ErrorMessage message={error} />
      <Button appearance="product" tone="primary" type="submit">{pending ? 'Signing in…' : 'Sign in'}</Button>
      <GoogleAuthButton
        intent="sign-in"
        pending={googlePending}
        disabled={pending}
        onStart={() => { void startGoogle(); }}
      />
    </fieldset>
  </form>;
}

export function RegistrationForm({
  returnTo = null,
}: { returnTo?: string | null } = {}): ReactElement {
  const [pending, setPending] = useState<boolean>(false);
  const [googlePending, setGooglePending] = useState<boolean>(false);
  const [consentAccepted, setConsentAccepted] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [message, setMessage] = useState<string>('');
  const [errors, setErrors] = useState<readonly ApiFieldError[]>([]);

  useEffect(() => {
    function restore(): void {
      setGooglePending(false);
    }

    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);

  async function startGoogle(): Promise<void> {
    if (pending || googlePending) return;

    setError('');
    setErrors([]);
    setMessage('');

    if (!consentAccepted) {
      setError('Accept the terms and privacy policy to register.');
      return;
    }

    setGooglePending(true);

    try {
      const destination = await startGoogleAuth(
        'register',
        consentAccepted,
        returnTo,
      );

      window.location.assign(destination);
    } catch (cause: unknown) {
      setError(errorMessage(cause));
      setGooglePending(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    if (pending || googlePending) return;
    const form: HTMLFormElement = event.currentTarget;
    const fields: FormData = new FormData(form);
    setPending(true);
    setError('');
    setErrors([]);
    setMessage('');
    try {
      if (fields.get('consent') !== 'on') throw new Error('Accept the terms and privacy consent to register.');
      const actor: Actor = await register(String(fields.get('name')), String(fields.get('email')), String(fields.get('password')), true);
      form.reset();
      setConsentAccepted(false);
      setMessage(`Account created for ${actor.name}. Sign in above to start your session.`);
    } catch (cause: unknown) {
      setError(errorMessage(cause));
      setErrors(fieldErrors(cause));
    } finally {
      setPending(false);
    }
  }

  return <form className="registration-form" onSubmit={submit} aria-labelledby="register-title">
    <h3 id="register-title">New here?</h3><p className="muted">Create your traveler account.</p>
    <fieldset disabled={pending || googlePending}>
      <legend className="sr-only">Registration details</legend>
      <label htmlFor="register-name">Name</label><Input appearance="product" id="register-name" name="name" autoComplete="name" maxLength={100} aria-invalid={Boolean(fieldMessage(errors, 'name'))} aria-describedby={fieldMessage(errors, 'name') ? 'register-name-error' : undefined} required />
      <FieldErrorMessage id="register-name-error" errors={errors} field="name" />
      <label htmlFor="register-email">Email</label><Input appearance="product" id="register-email" name="email" type="email" maxLength={254} autoComplete="email" aria-invalid={Boolean(fieldMessage(errors, 'email'))} aria-describedby={fieldMessage(errors, 'email') ? 'register-email-error' : undefined} required />
      <FieldErrorMessage id="register-email-error" errors={errors} field="email" />
      <label htmlFor="register-password">Password</label><Input appearance="product" id="register-password" name="password" type="password" maxLength={128} autoComplete="new-password" minLength={8} pattern="(?=.*[A-Za-z])(?=.*[0-9]).{8,}" aria-invalid={Boolean(fieldMessage(errors, 'password'))} aria-describedby={fieldMessage(errors, 'password') ? 'password-hint register-password-error' : 'password-hint'} required />
      <p id="password-hint" className="hint">At least 8 characters, including a letter and a number.</p>
      <FieldErrorMessage id="register-password-error" errors={errors} field="password" />
      <label className="consent" htmlFor="register-consent"><Checkbox appearance="product" id="register-consent" name="consent"
        checked={consentAccepted}
        onChange={event => setConsentAccepted(event.currentTarget.checked)} aria-invalid={Boolean(fieldMessage(errors, 'consent'))} aria-describedby={fieldMessage(errors, 'consent') ? 'register-consent-error' : undefined} required /><span>I accept the terms and privacy policy.</span></label>
      <FieldErrorMessage id="register-consent-error" errors={errors} field="consent" />
      <ErrorMessage message={error} />
      {message && <p className="notice success" role="status">{message}</p>}
      <Button appearance="product" tone="secondary" type="submit" className="secondary">{pending ? 'Creating account…' : 'Register'}</Button>
      <GoogleAuthButton
        intent="register"
        pending={googlePending}
        disabled={pending || !consentAccepted}
        onStart={() => { void startGoogle(); }}
      />
    </fieldset>
  </form>;
}

export function AccountPanel(): ReactElement {
  const [actor, setActor] = useState<Actor | null>(null);
  const [checking, setChecking] = useState<boolean>(true);
  const [pending, setPending] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [sessionUnavailable, setSessionUnavailable] = useState<boolean>(false);
  const [attempt, setAttempt] = useState<number>(0);

  useEffect((): (() => void) => {
    let active: boolean = true;
    async function load(): Promise<void> {
      try {
        const account: Actor = await currentActor();
        if (active) setActor(account);
      } catch (cause: unknown) {
        if (active && !(cause instanceof ApiError && cause.status === 401)) setSessionUnavailable(true);
      } finally {
        if (active) setChecking(false);
      }
    }
    void load();
    return (): void => { active = false; };
  }, [attempt]);

  function retrySession(): void {
    setSessionUnavailable(false);
    setChecking(true);
    setAttempt(value => value + 1);
  }

  function acceptActor(account: Actor): void {
    setActor(account);
    setError('');
    setSessionUnavailable(false);
  }

  async function logout(): Promise<void> {
    setPending(true);
    setError('');
    try {
      await signOut();
      setActor(null);
    } catch (cause: unknown) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  return <section className="panel account-panel" aria-labelledby="account-title">
    <h3 id="account-title">Your aero account</h3>
    <ErrorMessage message={error} />
    {checking ? <p role="status">Checking your session…</p> : actor ? <div className="account-summary">
      <p className="session-indicator" role="status">Signed in as <strong>{actor.name}</strong></p>
      <dl><div><dt>Role</dt><dd>{actor.role}</dd></div><div><dt>Status</dt><dd>{actor.status}</dd></div><div><dt>Preferred currency</dt><dd>{actor.preferredCurrency}</dd></div></dl>
      {actor.mustChangePassword && <p className="notice">Change your temporary password to continue.</p>}
      <p><Link href="/account">Open your account</Link></p>
      <button onClick={logout} disabled={pending}>{pending ? 'Signing out…' : 'Sign out'}</button>
    </div> : <>
      {sessionUnavailable
        ? <div>
          <ErrorMessage message="We couldn’t check your sign-in status." />
          <button type="button" className="secondary" onClick={retrySession}>Check again</button>
        </div>
        : <p className="session-indicator" role="status">Not signed in</p>}
      <SignInForm onSignedIn={acceptActor} /><Link href="/account/forgot-password">Forgot your password?</Link><RegistrationForm />
    </>}
  </section>;
}
