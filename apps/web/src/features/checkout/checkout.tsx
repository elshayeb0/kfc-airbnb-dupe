'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useEffect, useState, type ReactElement } from 'react';
import { changeTravel, flightError, readTravel, readable, usd, type BookingKind } from '../../lib/flight-api';
import { openPayment, readInvoice, readMatchedPayment, type Invoice, type Payment, type PaymentSession, type Policies } from '../../lib/payment-api';
import { ReadNotice, Tiers, TravelFrame, TravelGate, useTravelAction } from '../flights/travel-ui';
import type { CardOutcome } from './card-form';

const CardForm = dynamic(() => import('./card-form').then(module=>module.CardForm),{ssr:false,loading:()=> <p role="status">Loading secure payment fields…</p>});
const publishableKey=process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
type CheckoutRead = {invoice:Invoice; policies:Policies|null;payment:Payment|null};
interface CheckoutProps {kind:BookingKind;id:string;initialPayment:string|null}
function PolicyText({ policy }: {policy:Policies}): ReactElement {
  return <section><h2>Provider policies</h2>
    {policy.hotelPolicy && <><p>Check-in {policy.hotelPolicy.checkInTime} · Check-out {policy.hotelPolicy.checkOutTime} ({policy.hotelPolicy.timeZone})</p><Tiers tiers={policy.hotelPolicy.tiers}/></>}
    {policy.flightPolicy && <Tiers tiers={policy.flightPolicy.tiers}/>}
    {policy.baggagePolicies?.map((b,i)=><p key={i}>Flight {i+1} · {usd(b.extraBagUnitPriceUsdMinor)} per extra bag, maximum {b.maxExtraBagCount} per traveler.</p>)}
    {policy.acceptedAt && <p>Policies accepted {new Date(policy.acceptedAt).toLocaleString()}.</p>}</section>;
}
function Checkout({kind,id,initialPayment}:CheckoutProps): ReactElement {
  const [paymentId,setPaymentId]=useState(initialPayment);
  const [data,setData]=useState<CheckoutRead|null>(null);
  const [generation,refresh]=useState(0);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const [session,setSession]=useState<PaymentSession|null>(null);
  const [message,setMessage]=useState('');
  const [outcome,setOutcome]=useState<CardOutcome|null>(initialPayment?'uncertain':null);
  const [checkedFingerprint,setChecked]=useState('');
  const action=useTravelAction();
  const detail=(kind==='Flight'?'/flights/bookings/':'/hotels/bookings/')+id;
  const pending=data?.invoice.summary.status==='PendingPayment';
  const expires=data?.invoice.summary.holdExpiresAt;
  useEffect(()=>{
    const abort=new AbortController();
    Promise.resolve().then(async()=>{
      if(abort.signal.aborted) return;
      setLoading(true);
      const invoice=await readInvoice(kind,id,abort.signal);
      const [policies,payment]=await Promise.all([
        invoice.summary.status==='PendingPayment' ? readTravel<Policies>('/bookings/'+kind+'/'+id+'/policies',abort.signal):null,
        paymentId ? readMatchedPayment(kind,id,paymentId,abort.signal):null,
      ]);
      if(!abort.signal.aborted){setData({invoice,policies,payment});setError('');setLoading(false);}
    }).catch((cause:unknown)=>{if(!abort.signal.aborted){setError(flightError(cause));setLoading(false);}});
    return ()=>abort.abort();
  },[generation,id,kind,paymentId]);
  useEffect(()=>{
    if (!outcome || !pending || error) return;
    const timer=window.setTimeout(()=>refresh(v=>v+1),4000);
    return ()=>window.clearTimeout(timer);
  },[generation,outcome,pending,error]);
  useEffect(()=>{
    if(!expires || !pending) return;
    const timer=window.setTimeout(()=>{setSession(null);refresh(v=>v+1);},Math.max(0,Date.parse(expires)-Date.now())+100);
    return ()=>window.clearTimeout(timer);
  },[expires,pending]);
  const status=data?.invoice.summary.status;
  const policy=data?.policies;
  const payment=data?.payment;
  const confirmed=status==='Confirmed' || status==='Completed';
  function statusCheck(): void {refresh(v=>v+1);}
  async function begin(): Promise<void> {
    if(!policy?.acceptedAt || !pending) return;
    await action.run('pay:'+(paymentId||id),async key=>{
      const next=paymentId ? await changeTravel<PaymentSession>('POST','/payments/'+paymentId+'/retry',{},key) : await openPayment(kind,id,key);
      if(next.payment.bookingKind!==kind || next.payment.bookingId!==id || next.payment.amountUsdMinor!==data?.invoice.summary.totalUsdMinor) throw new Error('Payment details differ from this booking. Refresh the booking status.');
      setPaymentId(next.payment.id);
      const url = new URL(window.location.href);
      url.searchParams.set('payment',next.payment.id);
      window.history.replaceState(null,'',url.pathname+url.search);
      if(next.payment.status==='Processing' || next.payment.status==='Succeeded') {setSession(null);setOutcome('submitted');setMessage('Waiting for the booking provider to confirm.');}
      else {setOutcome(null);setMessage('');setSession(next);}
      statusCheck();
    });
  }
  const mayResume=outcome===null || outcome==='declined' || payment?.status==='Failed' || payment?.status==='Cancelled';
  return <><ReadNotice pending={loading && !data} error={error}/>{data && <section className="panel">
    <h2>{data.invoice.summary.providerName}</h2><p>{data.invoice.summary.travelStartDate} – {data.invoice.summary.travelEndDate}</p>
    <dl>{data.invoice.lines.map((line,i)=><div key={i}><dt>{line.label}</dt><dd>{usd(line.amount)}</dd></div>)}<div><dt>Total payable</dt><dd><strong>{usd(data.invoice.summary.totalUsdMinor)}</strong></dd></div></dl>
    <p role="status">{confirmed?'Booking confirmed':readable(data.invoice.summary.status)}{data.invoice.summary.reference?' · '+data.invoice.summary.reference:''}</p>
    {expires && <p>Hold expires {new Date(expires).toLocaleString()}.</p>}{data.invoice.summary.refund && <p>Refund · {usd(data.invoice.summary.refund.amountUsdMinor)} · {data.invoice.summary.refund.status}</p>}
    <Link href={detail}>View booking details{confirmed && kind==='Flight'?' and e-ticket':''}</Link></section>}
    {pending && policy && <section className="panel"><PolicyText policy={policy}/>
      {!policy.acceptedAt && <form onSubmit={e=>{e.preventDefault();void action.run('policy:'+policy.policyFingerprint,async key=>{await changeTravel('POST','/bookings/'+kind+'/'+id+'/accept-policies',{accepted:true,policyFingerprint:policy.policyFingerprint},key);statusCheck();});}}>
        <label className="consent"><input type="checkbox" required checked={checkedFingerprint===policy.policyFingerprint} onChange={e=>setChecked(e.target.checked?policy.policyFingerprint:'')}/>I accept these booking policies.</label>
        <button disabled={!checkedFingerprint || checkedFingerprint!==policy.policyFingerprint || action.busy || loading || Boolean(error)}>Accept policies</button></form>}
    </section>}
    {pending && policy?.acceptedAt && <section className="panel"><h2>Test payment</h2><p>Use Stripe test payment details only.</p>
      {payment && <p>Payment status · {payment.status}</p>}{message && <p role="status">{message}</p>}
      {outcome==='uncertain' && !message && <p role="status">Checking whether your payment settled. Refresh the status before attempting payment again.</p>}
      {!publishableKey || !/^pk_test_[A-Za-z0-9]+$/.test(publishableKey) ? <p className="notice">Stripe test checkout is unavailable. A test publishable key is required for this environment.</p> :
      session && !error && !outcome && payment?.status!=='Succeeded' && payment?.status!=='Processing' ? <CardForm key={session.clientSecret} session={session} publishableKey={publishableKey} onOutcome={(stage,text)=>{setSession(null);setOutcome(stage);setMessage(text);statusCheck();}}/> :
      mayResume && payment?.status!=='Succeeded' && payment?.status!=='Processing' && <button disabled={action.busy || loading || Boolean(error)} onClick={()=>void begin()}>{paymentId?'Resume test payment':'Open secure payment form'}</button>}
    </section>}
    <ReadNotice pending={action.busy} error={action.error}/><div className="action-row"><button disabled={loading || action.busy} className="secondary" onClick={statusCheck}>Refresh booking and payment status</button></div></>;
}
export function BookingCheckout(props:CheckoutProps):ReactElement {
  return <TravelFrame title={props.kind==='Flight'?'Flight checkout':'Hotel checkout'}><TravelGate roles={['RegisteredUser']}>{()=><Checkout key={props.kind+props.id} {...props}/>}</TravelGate></TravelFrame>;
}
