'use client';

import { Input } from '../../components/ui/form-controls';
import { Breadcrumb } from '../../components/ui/breadcrumb';

import Link from 'next/link';
import { useId, useState, type ReactElement } from 'react';
import { requestReset, resetPassword, verifyEmail } from '../../lib/accounts-api';
import { ActionForm, formText } from './product-data';
import { NewPassword } from './account-screen';
import { FieldErrorMessage, fieldMessage } from '../foundation/error-message';

export function ForgotPassword(): ReactElement {
  const errorId = useId();
  return <section className="panel" data-aero-optics="actions"><Breadcrumb ancestors={[{label:"Account",href:"/account"}]} current="Password recovery"/><h1>Forgot your password?</h1>
    <p>Enter your account email to request a single-use reset link.</p><ActionForm label="Request reset link" submit={async data => {
      await requestReset(formText(data, 'email')); return 'If this address has an eligible account, you will receive a reset link. It expires in 30 minutes.';
    }} fieldFeedback={{
      names: ['email'],
      render: errors => <>
        <label>Email<Input appearance="product" type="email" name="email" maxLength={254} autoComplete="email" required
          aria-invalid={Boolean(fieldMessage(errors, 'email')) || undefined}
          aria-describedby={fieldMessage(errors, 'email') ? errorId : undefined} /></label>
        <FieldErrorMessage id={errorId} errors={errors} field="email" />
      </>
    }} /></section>;
}
export function IdentityLink({ purpose, token }: { purpose: 'verify' | 'reset'; token: string }): ReactElement {
  const [done, setDone] = useState(false);
  const verify = purpose === 'verify';
  return <section className="panel" data-aero-optics="actions"><Breadcrumb ancestors={[{label:"Account",href:"/account"}]} current={verify ? "Email verification" : "Password reset"}/><h1>{verify ? 'Verify your email' : 'Reset your password'}</h1>
    {done ? <p role="status">{verify ? 'Your email address is verified.' : 'Your password has been reset. Sign in with your new password.'}</p>
    : !/^[A-Za-z0-9_-]{43}$/.test(token) ? <p className="notice error" role="alert">Open the complete link in your email.</p>
    : <ActionForm label={verify ? 'Verify email' : 'Reset password'} submit={async data => {
        if (verify) await verifyEmail(token); else await resetPassword(token, String(data.get('newPassword')));
        window.history.replaceState(null, '', window.location.pathname); setDone(true);
      }} fieldFeedback={verify ? undefined : {
        names: ['newPassword'],
        render: errors => <NewPassword errors={errors} />
      }}>{verify ? <p>Confirm this email address to finish verification.</p> : null}</ActionForm>}
    <Link className="back-link" href={done || verify ? '/account' : '/account/forgot-password'}>{done || verify ? 'Go to your account' : 'Request another reset link'}</Link>
  </section>;
}
