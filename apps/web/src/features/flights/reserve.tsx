'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent, type ReactElement } from 'react';
import { changeTravel, readable, usd, type Booking, type Passenger, type Preview, type QuotedSegment, type SegmentChoice } from '../../lib/flight-api';
import { FlightTimes, ReadNotice, Tiers, TravelFrame, TravelGate, useTravelAction } from './travel-ui';

export function SegmentBreakdown({ segments, passengers }: {segments: QuotedSegment[]; passengers: Passenger[]}): ReactElement {
  return <>{segments.map(s => <section key={s.flight.id}><h3>{s.flight.airline.name} · {s.flight.flightNumber} · {readable(s.cabinClass)}</h3><FlightTimes flight={s.flight}/>
    <dl>{s.charges.map(c=><div key={c.passengerIndex}><dt>{passengers[c.passengerIndex]?.fullName} · {c.category}</dt><dd>{usd(c.fareUsdMinor)} fare + {usd(c.baggageUsdMinor)} baggage ({passengers[c.passengerIndex]?.extraBags} extra bags, {passengers[c.passengerIndex]?.bagWeightKg} kg each)</dd></div>)}<div><dt>Segment total</dt><dd>{usd(s.totalUsdMinor)}</dd></div></dl></section>)}</>;
}
function PassengerForm({ initial, index, count, save, back, busy }: { initial: Passenger | undefined; index: number; count: number; save: (p: Passenger) => void; back: () => void; busy: boolean }): ReactElement {
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const d = new FormData(event.currentTarget);
    save({ fullName: String(d.get('name')).trim(), birthDate: String(d.get('birth')), documentNumber:String(d.get('document')).trim(), extraBags:Number(d.get('bags')), bagWeightKg:Number(d.get('weight')) });
  }
  return <form className="panel" onSubmit={submit}><fieldset disabled={busy}><legend>Passenger {index+1} of {count}</legend><div className="domain-grid">
    <label>Full name as on travel document<input name="name" required maxLength={120} defaultValue={initial?.fullName} autoComplete="off"/></label>
    <label>Date of birth<input name="birth" type="date" required defaultValue={initial?.birthDate}/></label>
    <label>Passport or ID number<input name="document" required maxLength={40} defaultValue={initial?.documentNumber} autoComplete="off"/></label>
    <label>Extra bags<input name="bags" type="number" required min="0" step="1" defaultValue={initial?.extraBags ?? 0}/></label>
    <label>Weight per extra bag (kg)<input name="weight" type="number" required min="0" step="any" defaultValue={initial?.bagWeightKg ?? 0}/></label>
  </div><p className="muted">Enter zero weight when traveling without extra bags. Each booking needs an adult aged 12 or older.</p>
    <div className="action-row">{index>0 && <button type="button" className="secondary" onClick={back}>Previous passenger</button>}<button>{index+1===count?'Review booking':'Next passenger'}</button></div></fieldset></form>;
}
function Reserve({ segments, count }: {segments: SegmentChoice[]; count: number}): ReactElement {
  const router = useRouter();
  const [passengers,setPassengers] = useState<Passenger[]>([]);
  const [index,setIndex] = useState(0);
  const [preview,setPreview] = useState<Preview | null>(null);
  const action = useTravelAction();
  function save(passenger: Passenger): void {
    const next = [...passengers.slice(0,index), passenger, ...passengers.slice(index+1)];
    setPassengers(next);
    if (index+1<count) { setIndex(index+1); return; }
    void action.run('preview', async () => { setPreview(await changeTravel<Preview>('POST','/flight-bookings',{segments,passengers:next},null)); });
  }
  async function hold(): Promise<void> {
    if (!preview) return;
    await action.run('hold:'+preview.fingerprint, async key => {
      const booking = await changeTravel<Booking>('POST','/flight-bookings/hold',{selection:preview.selection,expectedPreviewFingerprint:preview.fingerprint},key);
      router.push('/checkout/Flight/'+booking.summary.id);
    });
  }
  return <>{preview ? <section className="panel"><h2>Review your booking</h2><SegmentBreakdown segments={preview.segments} passengers={preview.selection.passengers}/><h3>Cancellation terms</h3><Tiers tiers={preview.cancellationPolicy.tiers}/>
    <p><strong>Booking total · {usd(preview.totalUsdMinor)}</strong></p><p>Continue to hold these seats for 10 minutes while you pay.</p>
    <div className="action-row"><button disabled={action.busy} type="button" onClick={()=>void hold()}>Hold seats and continue</button><button disabled={action.busy} className="secondary" onClick={()=>{setPreview(null);setIndex(0);}}>Edit passengers or refresh quote</button></div></section> :
    <PassengerForm key={index} initial={passengers[index]} index={index} count={count} save={save} back={()=>setIndex(index-1)} busy={action.busy}/>}
    <ReadNotice pending={action.busy} error={action.error}/><Link href="/flights/bookings">Check existing flight bookings</Link></>;
}
export function Reservation({ segments, count }: {segments: SegmentChoice[]; count: number}): ReactElement {
  return <TravelFrame title="Passenger details"><Link href="/flights">Back to flight search</Link>
    <TravelGate roles={['RegisteredUser']}>{()=><Reserve segments={segments} count={count}/>}</TravelGate></TravelFrame>;
}
