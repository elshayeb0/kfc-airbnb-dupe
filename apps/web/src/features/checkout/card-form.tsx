'use client';

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe } from '@stripe/stripe-js/pure';
import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import { usd } from '../../lib/flight-api';
import type { PaymentSession } from '../../lib/payment-api';

export type CardOutcome = 'submitted' | 'declined' | 'uncertain';
type ResultHandler = (outcome: CardOutcome, message: string) => void;
function PaymentForm({ session, onOutcome }: {session: PaymentSession; onOutcome: ResultHandler}): ReactElement {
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
      const back = new URL(window.location.pathname,window.location.origin);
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
    {error && <p className="notice error" role="alert">{error}</p>}<button disabled={!ready || !stripe || !elements || working}>{working?'Submitting payment…':'Pay '+usd(session.payment.amountUsdMinor)}</button></form>;
}
export function CardForm({ session, publishableKey, onOutcome }: {session:PaymentSession;publishableKey:string;onOutcome:ResultHandler}): ReactElement {
  const [stripe] = useState(()=>loadStripe(publishableKey));
  return <Elements stripe={stripe} options={{clientSecret:session.clientSecret}}><PaymentForm session={session} onOutcome={onOutcome}/></Elements>;
}
