'use client';

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe } from '@stripe/stripe-js/pure';
import type { Appearance } from '@stripe/stripe-js';
import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import { Button } from '../../components/ui/button';
import { formatPlatformMoney } from '../../lib/flight-api';
import type { PaymentSession } from '../../lib/payment-api';

export type CardOutcome = 'submitted' | 'declined' | 'uncertain';
type ResultHandler = (outcome: CardOutcome, message: string) => void;
function PaymentForm({ session, onOutcome, returnPath }: {session: PaymentSession; onOutcome: ResultHandler; returnPath?: string}): ReactElement {
  const stripe = useStripe();
  const elements = useElements();
  const lock = useRef(false);
  const [working,setWorking] = useState(false);
  const [ready,setReady] = useState(false);
  const [error,setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!stripe || !elements || lock.current) return;
    if (Date.parse(session.payment.holdExpiresAt)<=Date.now()) {onOutcome('uncertain','The hold deadline has passed. Check the booking status.');return;}
    lock.current=true;setWorking(true);setError('');
    try {
      const back = new URL(returnPath ?? window.location.pathname,window.location.origin);
      back.searchParams.set('payment',session.payment.id);
      const result = await stripe.confirmPayment({ elements, confirmParams:{ return_url:back.href }, redirect:'if_required' });
      if (!result.error) {onOutcome('submitted','Payment submitted. Waiting for booking confirmation.');return;}
      if (result.error.type==='validation_error') {setError(result.error.message || 'Check the payment details.');return;}
      if (result.error.type==='card_error') {onOutcome('declined',result.error.message || 'The test payment was declined.');return;}
      onOutcome('uncertain','The payment outcome is uncertain. Checking the booking and payment status.');
    } catch { onOutcome('uncertain','The payment connection was interrupted. Checking the booking and payment status.'); }
    finally {lock.current=false;setWorking(false);}
  }
  return <form onSubmit={e=>void submit(e)}><PaymentElement onReady={()=>setReady(true)} onLoadError={()=>{setReady(false);setError('Stripe payment fields could not load. Check your connection and reload checkout.');}}/>
    {error && <p className="notice error" role="alert">{error}</p>}<Button appearance="product" tone="primary" type="submit" disabled={!ready || !stripe || !elements} loading={working}>{working?'Submitting payment…':'Pay '+formatPlatformMoney(session.payment.amountMinor)}</Button></form>;
}
function paymentAppearance(): Appearance {
  const colors: CSSStyleDeclaration = getComputedStyle(document.body);
  return {
    theme: 'stripe',
    variables: {
      colorPrimary: colors.getPropertyValue('--primary').trim(),
      colorBackground: colors.getPropertyValue('--surface').trim(),
      colorText: colors.getPropertyValue('--ink').trim(),
      colorTextSecondary: colors.getPropertyValue('--muted').trim(),
      colorDanger: colors.getPropertyValue('--danger').trim(),
      borderRadius: colors.getPropertyValue('--radius-control').trim(),
      fontSizeBase: '16px'
    }
  };
}
export function CardForm({ session, publishableKey, onOutcome, returnPath }: {session:PaymentSession;publishableKey:string;onOutcome:ResultHandler;returnPath?:string}): ReactElement {
  const [stripe] = useState(()=>loadStripe(publishableKey));
  const [appearance] = useState(paymentAppearance);
  return <Elements stripe={stripe} options={{clientSecret:session.clientSecret, appearance}}><PaymentForm session={session} onOutcome={onOutcome} {...(returnPath ? {returnPath} : {})}/></Elements>;
}
