'use client';

import Link from 'next/link';
import { useState, type ReactElement } from 'react';
import { requestReset, resetPassword, verifyEmail } from '../../lib/accounts-api';
import { ActionForm, formText } from './product-data';
import { NewPassword } from './account-screen';

export function ForgotPassword(): ReactElement {
  return <section className="panel"><Link className="back-link" href="/account">Back to sign in</Link><h1>Forgot your password?</h1>
    <p>Enter your account email to request a single-use reset link.</p><ActionForm label="Request reset link" submit={async data => {
      await requestReset(formText(data, 'email')); return 'If this address has an eligible account, you will receive a reset link. It expires in 30 minutes.';
    }}><label>Email<input type="email" name="email" maxLength={254} autoComplete="email" required /></label></ActionForm></section>;
}
export function IdentityLink({ purpose, token }: { purpose: 'verify' | 'reset'; token: string }): ReactElement {
  const [done, setDone] = useState(false);
  const verify = purpose === 'verify';
  return <section className="panel"><h1>{verify ? 'Verify your email' : 'Reset your password'}</h1>
    {done ? <p role="status">{verify ? 'Your email address is verified.' : 'Your password has been reset. Sign in with your new password.'}</p>
    : !/^[A-Za-z0-9_-]{43}$/.test(token) ? <p className="notice error" role="alert">Open the complete link in your email.</p>
    : <ActionForm label={verify ? 'Verify email' : 'Reset password'} submit={async data => {
        if (verify) await verifyEmail(token); else await resetPassword(token, String(data.get('newPassword')));
        window.history.replaceState(null, '', window.location.pathname); setDone(true);
      }}>{verify ? <p>Confirm this email address to finish verification.</p> : <NewPassword />}</ActionForm>}
    <Link className="back-link" href={done || verify ? '/account' : '/account/forgot-password'}>{done || verify ? 'Go to your account' : 'Request another reset link'}</Link>
  </section>;
}
