'use client';

import { TransactionHeading, TransactionSectionHeading, TransactionLedger } from '../../components/ui/product-workflow';

import { PaginatedList } from '../../components/ui/paginated-list';

import dynamic from 'next/dynamic';
import { ArrowRight, BedDouble, CheckCircle, Clock, Lock, Luggage, Plane, RefreshCw, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { changeTravel, flightError, readTravel, readable, formatPlatformMoney, type BookingKind } from '../../lib/flight-api';
import { openPayment, readInvoice, readMatchedPayment, type Invoice, type Payment, type PaymentSession, type Policies } from '../../lib/payment-api';
import { Button, ButtonLink } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/form-controls';
import { BookingStages } from './booking-stages';
import styles from './transaction.module.css';
import visual from './checkout-workspace.module.css';
import browse from '../booking-browse.module.css';
import { ReadNotice, Tiers, TravelGate, useTravelAction } from '../flights/travel-ui';
import type { CardOutcome } from './card-form';

const CardForm = dynamic(() => import('./card-form').then(module=>module.CardForm),{ssr:false,loading:()=> <p role="status">Loading secure payment fields…</p>});
const publishableKey=process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
type CheckoutRead = {invoice:Invoice; policies:Policies|null;payment:Payment|null};
interface CheckoutProps {kind:BookingKind;id:string;initialPayment:string|null}
// Presentation only: the server's hold expiry and existing refresh effect remain authoritative.
function HoldClock({ expires }: { expires: string }): ReactElement {
  const [seconds, setSeconds] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setSeconds(Math.max(0, Math.ceil((Date.parse(expires) - Date.now()) / 1000)));
    const first = window.setTimeout(tick, 0);
    const interval = window.setInterval(tick, 1000);
    return () => { window.clearTimeout(first); window.clearInterval(interval); };
  }, [expires]);
  const remaining = seconds !== null && Number.isFinite(seconds) ? seconds : null;
  const display = remaining === null ? '—' : `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
  return <div className={visual.hold} data-urgent={remaining !== null && remaining <= 60}>
    <Clock size={19} aria-hidden="true" />
    <div><strong>Reservation hold</strong><p>Hold expires <time dateTime={expires}>{new Date(expires).toLocaleString()}</time></p></div>
    <span role="timer" aria-live="off" className={visual.countdown} aria-label={remaining === null ? 'Calculating time remaining' : `${Math.floor(remaining / 60)} minutes ${remaining % 60} seconds remaining`}>{display}</span>
  </div>;
}

function PolicyText({ policy }: {policy:Policies}): ReactElement {
  return <>
    {policy.hotelPolicy && <section className={styles.reviewSection}>
      <h3><ShieldCheck size={19} aria-hidden="true" /> Stay and cancellation</h3>
      <p>Check-in {policy.hotelPolicy.checkInTime} · Check-out {policy.hotelPolicy.checkOutTime} ({policy.hotelPolicy.timeZone})</p>
      <Tiers tiers={policy.hotelPolicy.tiers} />
    </section>}
    {policy.flightPolicy && <section className={styles.reviewSection}><h3><ShieldCheck size={19} aria-hidden="true" /> Cancellation</h3><Tiers tiers={policy.flightPolicy.tiers} /></section>}
    {!!policy.baggagePolicies?.length && <section className={styles.reviewSection}><h3><Luggage size={19} aria-hidden="true" /> Extra baggage</h3>
      {policy.baggagePolicies.map((b, i) => <p key={i}>Flight {i + 1} · {formatPlatformMoney(b.extraBagUnitPriceMinor)} per extra bag, maximum {b.maxExtraBagCount} per traveler.</p>)}
    </section>}
  </>;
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
  const paymentHeading = useRef<HTMLHeadingElement>(null);
  const advanceFocus = useRef(false);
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
  const acceptedAt = policy?.acceptedAt;
  useEffect(() => {
    if (acceptedAt && advanceFocus.current) {
      advanceFocus.current = false;
      if (document.activeElement === document.body) paymentHeading.current?.focus();
    }
  }, [acceptedAt]);
  const confirmed=status==='Confirmed' || status==='Completed';
  function statusCheck(): void {refresh(v=>v+1);}
  async function begin(): Promise<void> {
    if(!policy?.acceptedAt || !pending) return;
    await action.run('pay:'+(paymentId||id),async key=>{
      const next=paymentId ? await changeTravel<PaymentSession>('POST','/payments/'+paymentId+'/retry',{},key) : await openPayment(kind,id,key);
      if(next.payment.bookingKind!==kind || next.payment.bookingId!==id || next.payment.amountMinor!==data?.invoice.summary.totalMinor || next.payment.currency!==data?.invoice.summary.currency || next.payment.currency!=='EGP') throw new Error('Payment details differ from this booking. Refresh the booking status.');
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
  if (!data) return <div className={styles.decision}>
    <ReadNotice pending={loading} error={error} />
    {error && <div className={styles.bookingActions}><button type="button" className="secondary" onClick={statusCheck}>Try again</button></div>}
  </div>;

  const invoice = data.invoice;
  return <>
    {pending && <BookingStages current={acceptedAt ? 'payment' : 'review'} />}
    <div className={`${styles.transaction} ${visual.layout}`}>
      <div className={`${styles.decision} ${visual.decision}`}>
        <ReadNotice pending={action.busy} error={action.error || error} />
        {pending && policy && !acceptedAt && <section className={visual.panel} aria-labelledby="checkout-policy-title">
          <TransactionSectionHeading icon={<ShieldCheck size={22}/>} title="Provider policies" description="Review the terms for this booking before continuing to payment." headingProps={{id:"checkout-policy-title"}}/>
          <PolicyText policy={policy} />
          <form className={`${styles.policyAcceptance} ${visual.consent}`} onSubmit={event => {
            event.preventDefault();
            advanceFocus.current = true;
            void action.run('policy:' + policy.policyFingerprint, async key => {
              await changeTravel('POST', '/bookings/' + kind + '/' + id + '/accept-policies', { accepted: true, policyFingerprint: policy.policyFingerprint }, key);
              statusCheck();
            });
          }}>
            <label className={`consent ${visual.acceptChoice}`}><Checkbox appearance="product" required checked={checkedFingerprint === policy.policyFingerprint}
              onChange={event => setChecked(event.target.checked ? policy.policyFingerprint : '')} />I accept these booking policies.</label>
            <Button appearance="product" tone="primary" type="submit" className={visual.primary} disabled={checkedFingerprint !== policy.policyFingerprint || action.busy || loading || Boolean(error)}>Accept policies <ArrowRight size={17} aria-hidden="true" /></Button>
          </form>
        </section>}

        {pending && policy && acceptedAt && <section className={visual.panel} aria-labelledby="checkout-payment-title">
          <TransactionSectionHeading icon={<Lock size={22}/>} title="Secure payment" description="Use Stripe test payment details only." headingProps={{id:"checkout-payment-title",ref:paymentHeading,tabIndex:-1}}/>
          {payment && <p>Payment status · {readable(payment.status)}</p>}
          {message && <p className={styles.state} role="status">{message}</p>}
          {outcome === 'uncertain' && !message && <p className={styles.state} role="status">Checking whether your payment settled. Refresh the booking status before trying again.</p>}

          {!publishableKey || !/^pk_test_[A-Za-z0-9]+$/.test(publishableKey)
            ? <p className={styles.state}>Test payment is unavailable in this environment.</p>
            : session && !error && !outcome && payment?.status !== 'Succeeded' && payment?.status !== 'Processing'
              ? <CardForm key={session.clientSecret} session={session} publishableKey={publishableKey} onOutcome={(stage, text) => {
                setSession(null);
                setOutcome(stage);
                setMessage(text);
                statusCheck();
              }} />
              : mayResume && payment?.status !== 'Succeeded' && payment?.status !== 'Processing' &&
                <Button appearance="product" tone="primary" className={visual.primary} disabled={action.busy || loading || Boolean(error)} onClick={() => void begin()}>{paymentId ? 'Resume test payment' : 'Open secure payment form'}</Button>}

          <details className={styles.disclosure}>
            <summary>Review accepted policies</summary>
            <p>Accepted {new Date(acceptedAt).toLocaleString()}.</p>
            <PolicyText policy={policy} />
          </details>
        </section>}

        {!pending && <section className={visual.panel}>
          <TransactionSectionHeading icon={confirmed && <CheckCircle size={22}/>} title={confirmed ? "Booking confirmed" : readable(invoice.summary.status)}/>
          {confirmed && <p>Find your confirmed details{kind === 'Flight' ? ' and e-ticket' : ''} in your booking.</p>}
          {invoice.summary.invalidationReason && <p>{invoice.summary.invalidationReason}</p>}
        </section>}

        <div className={`${styles.bookingActions} ${visual.secondaryActions}`}>
          {(!pending || Boolean(expires)) && <ButtonLink tone={confirmed ? "primary" : "secondary"} href={detail}>View booking details{confirmed && kind === 'Flight' ? ' and e-ticket' : ''}</ButtonLink>}
          <button type="button" disabled={loading || action.busy} className="secondary" onClick={statusCheck}><RefreshCw size={16} aria-hidden="true" /> Refresh booking and payment status</button>
        </div>
      </div>

      <TransactionLedger className={`${styles.summary} ${visual.ledger}`} aria-label="Booking summary">
        <h2>Booking summary</h2>
        <div className={visual.provider}><span className={visual.marker}>{kind === 'Flight' ? <Plane size={22} aria-hidden="true" /> : <BedDouble size={22} aria-hidden="true" />}</span><div><strong>{invoice.summary.providerName}</strong><p>{invoice.summary.travelStartDate}{invoice.summary.travelEndDate !== invoice.summary.travelStartDate && <> – {invoice.summary.travelEndDate}</>}</p></div></div>
        {invoice.summary.reference && <p>Booking reference <strong>{invoice.summary.reference}</strong></p>}
        {pending && expires && <HoldClock key={expires} expires={expires} />}
        <div className={`${styles.amount} ${visual.total}`}><span>{pending ? 'Total payable' : 'Booking total'}</span><strong>{formatPlatformMoney(invoice.summary.totalMinor)}</strong></div>
        <details className={`${styles.disclosure} ${visual.priceDetails}`}>
          <summary>Price details</summary>
          <PaginatedList items={invoice.lines} label="Invoice lines">{(lines, first) => <dl className={styles.summaryFacts}>{lines.map((line, index) => <div key={first + index}><dt>{line.label}</dt><dd>{formatPlatformMoney(line.amount)}</dd></div>)}</dl>}</PaginatedList>
        </details>
        {invoice.summary.refund && <p>Refund · {formatPlatformMoney(invoice.summary.refund.amountMinor)} · {readable(invoice.summary.refund.status)}</p>}
      </TransactionLedger>
    </div>
  </>;
}
export function BookingCheckout(props:CheckoutProps):ReactElement {
  return <main id="main" tabIndex={-1} data-aero-product-journey="" data-aero-optics="actions" data-aero-flight-journey={props.kind === 'Flight' ? '' : undefined} className={`community-main ${browse.page} ${browse.workspace} ${visual.page}`}>
    <TransactionHeading
      ancestors={[props.kind === 'Flight' ? {label:'Flights',href:'/flights'} : {label:'Hotels',href:'/hotels'}]}
      current="Checkout"
      title={<>{props.kind === 'Flight' ? 'Flight ' : 'Hotel '}<em>checkout</em></>}
    />
    <TravelGate roles={['RegisteredUser']}>{()=><Checkout key={props.kind+props.id} {...props}/>}</TravelGate>
  </main>;
}
