'use client';

import { PaginatedList } from '../../components/ui/paginated-list';

import { ValidationScope, ValidatedInput, ValidationNotice } from '../foundation/validation-scope';
import { ApiError } from '../../lib/api';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, Clock, Luggage, Minus, Plane, Plus, ShieldCheck, UserRound } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { changeTravel, readable, formatPlatformMoney, type Booking, type Flight, type Passenger, type Preview, type QuotedSegment, type SegmentChoice } from '../../lib/flight-api';
import styles from '../booking-browse.module.css';
import { FlightTimes, ReadNotice, Tiers, TravelGate, useTravelAction, useTravelRead } from './travel-ui';
import { Button } from '../../components/ui/button';
import { BookingStages } from '../checkout/booking-stages';
import reservation from './flight-reservation.module.css';

export function SegmentBreakdown({ segments, passengers }: {segments: QuotedSegment[]; passengers: Passenger[]}): ReactElement {
  return <>{segments.map(s => <section key={s.flight.id}><h3>{s.flight.airline.name} · {s.flight.flightNumber} · {readable(s.cabinClass)}</h3><FlightTimes flight={s.flight}/>
    <PaginatedList items={s.charges} label={`Flight ${s.flight.flightNumber} passenger charges`}>{charges => <dl>{charges.map(c=><div key={c.passengerIndex}><dt>{passengers[c.passengerIndex]?.fullName} · {c.category}</dt><dd>{formatPlatformMoney(c.fareMinor)} fare + {formatPlatformMoney(c.baggageMinor)} baggage ({passengers[c.passengerIndex]?.extraBags} extra bags, {passengers[c.passengerIndex]?.bagWeightKg} kg each)</dd></div>)}</dl>}</PaginatedList><dl><div><dt>Segment total</dt><dd>{formatPlatformMoney(s.totalMinor)}</dd></div></dl></section>)}</>;
}
function PassengerForm({ initial, index, count, save, back, busy, maxBags, edited }: { initial: Passenger | undefined; index: number; count: number; save: (p: Passenger) => void; back: () => void; busy: boolean; maxBags: number | undefined; edited: () => void }): ReactElement {
  const [bags, setBags] = useState(initial?.extraBags ?? 0);
  const [weight, setWeight] = useState(String(initial?.bagWeightKg ?? 0));
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const d = new FormData(event.currentTarget);
    save({ fullName: String(d.get('name')).trim(), birthDate: String(d.get('birth')), documentNumber:String(d.get('document')).trim(), extraBags:Number(d.get('bags')), bagWeightKg:Number(d.get('weight')) });
  }
  return <form className={reservation.form} onSubmit={submit} onChange={edited}>
    <fieldset disabled={busy} className={reservation.fields}>
      <legend className="sr-only">Passenger {index+1} of {count}</legend>
      <div className={reservation.sectionHeading}><span className={reservation.marker}><UserRound size={20} aria-hidden="true"/></span><div><h2>Traveller {index+1} of {count}</h2><p>Use the details exactly as shown on the travel document.</p></div></div>
      <div className={reservation.identity}>
        <label>Full name as on travel document<ValidatedInput validationField={`passengers.${index}.fullName`} appearance="product" name="name" required maxLength={120} defaultValue={initial?.fullName} autoComplete="off"/></label>
        <label>Date of birth<ValidatedInput validationField={`passengers.${index}.birthDate`} appearance="product" name="birth" type="date" required defaultValue={initial?.birthDate}/></label>
        <label>Passport or ID number<ValidatedInput validationField={`passengers.${index}.documentNumber`} appearance="product" name="document" required maxLength={40} defaultValue={initial?.documentNumber} autoComplete="off"/></label>
      </div>
      <p className={reservation.note}>Each booking needs an adult aged 12 or older.</p>
      <section className={reservation.baggage} aria-label="Extra baggage">
        <div className={reservation.sectionHeading}><span className={reservation.marker}><Luggage size={20} aria-hidden="true"/></span><div><h2>Extra baggage</h2><p>Your included allowance is shown in the journey summary.</p></div></div>
        <div className={reservation.bagRow}><div><strong>Extra bags</strong><p>{maxBags === undefined ? 'Add bags if needed. Airline limits apply.' : `Up to ${maxBags} per traveller.`}</p></div><div className={reservation.counter}><button type="button" className="secondary" aria-label="Remove an extra bag" disabled={bags === 0} onClick={()=>{edited();setBags(n=>Math.max(0,n-1));}}><Minus size={16} aria-hidden="true"/></button><output aria-live="polite" aria-label="Extra bag count">{bags}</output><button type="button" className="secondary" aria-label="Add an extra bag" disabled={maxBags !== undefined && bags >= maxBags} onClick={()=>{edited();setBags(n=>n+1);}}><Plus size={16} aria-hidden="true"/></button><input type="hidden" name="bags" value={bags}/></div></div><ValidationNotice field={`passengers.${index}.extraBags`} />
        {bags > 0 ? <label className={reservation.weight}>Weight per extra bag (kg)<ValidatedInput validationField={`passengers.${index}.bagWeightKg`} appearance="product" name="weight" type="number" required min="0" step="any" value={weight} onChange={event=>setWeight(event.target.value)}/></label> : <input type="hidden" name="weight" value="0"/>}
      </section>
      <div className={reservation.actions}>{index>0 && <button type="button" className="secondary" onClick={back}><ArrowLeft size={16} aria-hidden="true"/> Previous passenger</button>}<Button appearance="product" tone="primary" type="submit">{index+1===count?'Review booking':'Next passenger'} <ArrowRight size={17} aria-hidden="true"/></Button></div>
    </fieldset>
  </form>;
}

function SummarySegment({ flight, choice, index }: { flight: Flight; choice: SegmentChoice; index: number }): ReactElement {
  const cabin = flight.cabins.find(c=>c.cabinClass===choice.cabinClass);
  return <section className={reservation.segment} aria-label={`Flight ${index+1}`}>
    <p className={reservation.carrier}><Plane size={15} aria-hidden="true"/> {flight.airline.name} · {flight.flightNumber}</p>
    <div className={reservation.route}><div><strong>{flight.departureAirport.id}</strong><time>{flight.departureLocal.time}</time></div><svg viewBox="0 0 100 34" aria-hidden="true"><path d="M5 28 Q50 -18 95 28" fill="none" stroke="currentColor" strokeDasharray="3 4"/><circle cx="5" cy="28" r="3" fill="var(--aero-horizon-4)"/><circle cx="95" cy="28" r="3" fill="var(--aero-horizon-2)"/><path d="M43 8 L59 5 L50 17 L48 11 Z" fill="var(--aero-horizon-3)"/></svg><div><strong>{flight.arrivalAirport.id}</strong><time>{flight.arrivalLocal.time}</time></div></div>
    <p className={reservation.note}>{flight.departureLocal.date} · {readable(choice.cabinClass)} · Local times</p>
    {flight.arrivalLocal.date !== flight.departureLocal.date && <p className={reservation.note}>Arrival: {flight.arrivalLocal.date}</p>}
    {cabin && <p className={reservation.allowance}><Luggage size={15} aria-hidden="true"/> {cabin.freeBagCount} included bags · {cabin.maxBagWeightKg} kg each</p>}
    {cabin && <div className={reservation.line}><span>Listed adult fare</span><strong>{formatPlatformMoney(cabin.fareMinor)}</strong></div>}
    {flight.airline.baggagePolicy && <p className={reservation.note}>Extra bag: {formatPlatformMoney(flight.airline.baggagePolicy.extraBagUnitPriceMinor)} · Max {flight.airline.baggagePolicy.maxExtraBagCount} per traveller</p>}
  </section>;
}

function Reserve({ segments, count }: {segments: SegmentChoice[]; count: number}): ReactElement {
  const router = useRouter();
  const [passengers,setPassengers] = useState<Passenger[]>([]);
  const [index,setIndex] = useState(0);
  const [preview,setPreview] = useState<Preview | null>(null);
  const action = useTravelAction();
  const outbound = useTravelRead<Flight>(segments[0] ? '/flights/'+encodeURIComponent(segments[0].flightId) : null,0);
  const inbound = useTravelRead<Flight>(segments[1] ? '/flights/'+encodeURIComponent(segments[1].flightId) : null,0);
  const reads = [outbound, inbound];
  const maxValues = segments.map((_,i)=>reads[i]?.data?.airline.baggagePolicy?.maxExtraBagCount);
  const maxBags = maxValues.length && maxValues.every((v): v is number=>typeof v==='number') ? Math.min(...maxValues) : undefined;
  const stageHeading = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef(false);
  useEffect(()=>{if(moveFocus.current){moveFocus.current=false;stageHeading.current?.focus();}},[index,preview]);
  function save(passenger: Passenger): void {
    const next = [...passengers.slice(0,index), passenger, ...passengers.slice(index+1)];
    setPassengers(next);
    action.clear();
    if (index+1<count) { moveFocus.current=true; setIndex(index+1); return; }
    const dates = reads.flatMap(state => state.data ? [state.data.departureLocal.date] : []);
    const badBirth = next.findIndex(p => dates.some(date => p.birthDate > date));
    const weights = segments.flatMap((segment, i) => { const cabin = reads[i]?.data?.cabins.find(value => value.cabinClass === segment.cabinClass); return cabin ? [cabin.maxBagWeightKg] : []; });
    const badWeight = next.findIndex(p => p.extraBags > 0 && (p.bagWeightKg <= 0 || weights.some(weight => p.bagWeightKg > weight)));
    const badBags = next.findIndex(p => maxBags !== undefined && p.extraBags > maxBags);
    const fieldsByCode: Record<string, string> = {};
    if (badBirth >= 0) fieldsByCode.BIRTH_DATE_AFTER_TRAVEL = 'passengers.' + badBirth + '.birthDate';
    if (badWeight >= 0) fieldsByCode.INVALID_BAG_WEIGHT = 'passengers.' + badWeight + '.bagWeightKg';
    if (badBags >= 0) fieldsByCode.TOO_MANY_EXTRA_BAGS = 'passengers.' + badBags + '.extraBags';
    void action.run('preview', async () => { const quote=await changeTravel<Preview>('POST','/flight-bookings',{segments,passengers:next},null); moveFocus.current=true; setPreview(quote); }, { fieldsByCode, onFailure: cause => {
      if (!(cause instanceof ApiError)) return;
      const field = cause.fieldErrors.find(item => /^passengers\.\d+\./.test(item.field));
      const invalidIndex = field ? Number(field.field.split('.')[1]) : -1;
      if (invalidIndex >= 0 && invalidIndex < count && invalidIndex !== index) { moveFocus.current = true; setIndex(invalidIndex); }
    } });
  }
  async function hold(): Promise<void> {
    if (!preview) return;
    await action.run('hold:'+preview.fingerprint, async key => {
      const booking = await changeTravel<Booking>('POST','/flight-bookings/hold',{selection:preview.selection,expectedPreviewFingerprint:preview.fingerprint},key);
      router.push('/checkout/Flight/'+booking.summary.id);
    });
  }
  return <>
    <BookingStages current={preview?'review':'details'}/>
    <div className={reservation.columns}>
      <div className={reservation.mainColumn}>
        <div className={reservation.intro}><h2 ref={stageHeading} tabIndex={-1}>{preview?'Review your booking':'Who’s flying?'}</h2><p>{preview?'Check your journey, charges and cancellation terms before reserving.':'Enter the details for each traveller, then review your booking.'}</p></div>
        {preview ? <section className={reservation.review} aria-label="Booking quotation">
          <div className={reservation.breakdown}><SegmentBreakdown segments={preview.segments} passengers={preview.selection.passengers}/></div>
          <section className={reservation.terms}><h3><ShieldCheck size={18} aria-hidden="true"/> Cancellation terms</h3><Tiers tiers={preview.cancellationPolicy.tiers}/></section>
          <p className={reservation.hold}><Clock size={18} aria-hidden="true"/> Continue to hold these seats for 10 minutes while you pay.</p>
          <div className={reservation.actions}><button disabled={action.busy} type="button" className="secondary" onClick={()=>{moveFocus.current=true;setPreview(null);setIndex(0);}}>Edit passengers or refresh quote</button><Button appearance="product" tone="primary" loading={action.busy} onClick={()=>void hold()}>Hold seats and continue <ArrowRight size={17} aria-hidden="true"/></Button></div>
        </section> : <ValidationScope errors={action.fields}><PassengerForm key={index} initial={passengers[index]} index={index} count={count} save={save} back={()=>{moveFocus.current=true;setIndex(index-1);}} busy={action.busy} maxBags={maxBags} edited={action.clear}/></ValidationScope>}
        <ReadNotice pending={action.busy} error={action.error}/>
      </div>
      <aside className={reservation.summary} aria-label="Journey summary">
        <h2>Your journey</h2><p className={reservation.note}>{count} {count===1?'traveller':'travellers'} · {segments.length===1?'One way':'Round trip'}</p>
        {segments.map((choice,i)=>{
          const state=reads[i]; const flight=preview?.segments.find(s=>s.flight.id===choice.flightId)?.flight ?? state?.data;
          return flight ? <SummarySegment key={choice.flightId} flight={flight} choice={choice} index={i}/> : <ReadNotice key={choice.flightId} pending={state?.pending ?? false} error={state?.error ?? ''}/>;
        })}
        {preview ? <div className={reservation.total}><span>Booking total</span><strong>{formatPlatformMoney(preview.totalMinor)}</strong></div> : <p className={reservation.note}>Listed fares are per adult. Your final quote includes traveller-specific fares and extra baggage.</p>}
      </aside>
    </div>
    <Link className={reservation.back} href="/flights/bookings">Check existing flight bookings <ArrowRight size={15} aria-hidden="true"/></Link>
  </>;
}

export function Reservation({ segments, count }: {segments: SegmentChoice[]; count: number}): ReactElement {
  return <main id="main" tabIndex={-1} data-aero-flight-journey="" className={`community-main ${styles.page} ${reservation.page}`}>
    <Link className={reservation.back} href="/flights"><ArrowLeft size={16} aria-hidden="true"/> Back to flight search</Link>
    <header className={reservation.header}><p><Plane size={15} aria-hidden="true"/> Flight reservation</p><h1>Your <em>reservation.</em></h1></header>
    <TravelGate roles={['RegisteredUser']}>{()=><Reserve segments={segments} count={count}/>}</TravelGate>
  </main>;
}
