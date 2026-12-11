'use client';

import { TransactionHeading } from '../../components/ui/product-workflow';
import styles from '../booking-browse.module.css';

import { ValidationScope, ValidatedInput, ValidatedSelect } from '../foundation/validation-scope';

import { useState, type FormEvent, type ReactElement } from 'react';
import type { Actor } from '../../lib/api';
import { cabinClasses, changeTravel, downloadTravel, readable, type Airline, type Booking, type Cabin, type CabinClass, type Flight, type LocalTime, type Page } from '../../lib/flight-api';
import { AirlineEditor, CreateAirline } from './airline';
import { BookingRows } from './bookings';
import { AirportFields } from './search';
import { CabinFacts, FlightTimes, Pager, ReadNotice, TravelGate, useTravelAction, useTravelRead } from './travel-ui';
import { Input, Select, Checkbox } from '../../components/ui/form-controls';
import { Button } from '../../components/ui/button';

function LocalFields({label,name,time}:{label:string;name:string;time:LocalTime|undefined}):ReactElement{
  return <fieldset><legend>{label} at the airport</legend><div className="domain-grid"><label>Local date and time<ValidatedInput validationField={[name + 'Local.date', name + 'Local.time']} appearance="product" name={name} type="datetime-local" required defaultValue={time?time.date+'T'+time.time:undefined}/></label>
    <label>UTC offset, if needed<ValidatedInput validationField={name + 'Local.utcOffset'} appearance="product" name={name+'Offset'} placeholder="+02:00" pattern="[+\-][0-9]{2}:[0-9]{2}" defaultValue={time?.utcOffset}/></label></div></fieldset>;
}
function timeInput(d:FormData,key:string):{date:string;time:string;utcOffset?:string}{
  const [date,time]=String(d.get(key)).split('T');
  if (!date || !time) throw new Error('Enter an airport-local date and time.');
  const offset=String(d.get(key+'Offset')).trim();
  return {date,time,...(offset?{utcOffset:offset}:{})};
}
function ScheduleForm({flight,saved}:{flight:Flight|null;saved:(f:Flight)=>void}):ReactElement{
  const action=useTravelAction();
  function submit(e:FormEvent<HTMLFormElement>):void {
    e.preventDefault();const d=new FormData(e.currentTarget);
    const schedule={departureAirportCode:String(d.get('departureAirportCode')).trim().toUpperCase(),arrivalAirportCode:String(d.get('arrivalAirportCode')).trim().toUpperCase(),departureLocal:timeInput(d,'departure'),arrivalLocal:timeInput(d,'arrival')};
    const body=flight?schedule:{...schedule,flightNumber:String(d.get('number')).trim()};
    void action.run(JSON.stringify(body),async key=>saved(await changeTravel<Flight>(flight?'PATCH':'POST',flight?'/flights/'+flight.id:'/flights',body,flight?null:key)), { fieldsByCode: { INVALID_FLIGHT_NUMBER: 'flightNumber', SAME_AIRPORTS: 'arrivalAirportCode', ARRIVAL_NOT_AFTER_DEPARTURE: 'arrivalLocal.time', DEPARTURE_IN_PAST: 'departureLocal.date', DUPLICATE_FLIGHT: flight ? 'departureLocal.date' : 'flightNumber' } });
  }
  return <form onSubmit={submit} onChange={action.clear}><ValidationScope errors={action.fields}>{!flight && <label>Flight number<ValidatedInput validationField="flightNumber" appearance="product" name="number" required maxLength={20}/></label>}<div className="domain-grid"><AirportFields from={flight?.departureAirport.id || ''} to={flight?.arrivalAirport.id || ''}/></div>
    <LocalFields label="Departure" name="departure" time={flight?.departureLocal}/><LocalFields label="Arrival" name="arrival" time={flight?.arrivalLocal}/>
    <Button appearance="product" tone="primary" type="submit" disabled={action.busy}>{flight?'Save schedule':'Create scheduled flight'}</Button><ReadNotice pending={false} error={action.error}/></ValidationScope></form>;
}
function CabinForm({flight,cabin,saved}:{flight:Flight;cabin:Cabin|null;saved:(f:Flight)=>void}):ReactElement {
  const action=useTravelAction();
  const [layout,setLayout]=useState(Boolean(cabin?.seatLayout));
  const choices=cabin?[cabin.cabinClass]:cabinClasses.filter(c=>!flight.cabins.some(s=>s.cabinClass===c));
  function submit(e:FormEvent<HTMLFormElement>):void {
    e.preventDefault();const d=new FormData(e.currentTarget);
    const cabinClass=String(d.get('class')) as CabinClass;
    const body={capacity:Number(d.get('capacity')),fareUsdMinor:Math.round(Number(d.get('fare'))*100),freeBagCount:Number(d.get('free')),maxBagWeightKg:Number(d.get('weight')),
      ...(layout?{seatLayout:{firstRow:Number(d.get('first')),lastRow:Number(d.get('last')),letters:String(d.get('letters')).toUpperCase().split('')}}:{}),...(!cabin?{cabinClass}:{})};
    void action.run(JSON.stringify(body),async key=>saved(await changeTravel<Flight>(cabin?'PATCH':'POST','/flights/'+flight.id+'/cabins'+(cabin?'/'+cabin.cabinClass:''),body,cabin?null:key)), { fieldsByCode: { DUPLICATE_CABIN: 'cabinClass', INVALID_CABIN_CAPACITY: 'capacity', CAPACITY_BELOW_COMMITTED_SEATS: 'capacity', SEAT_LAYOUT_TOO_SMALL: 'capacity', INVALID_CABIN_FARE: 'fareUsdMinor', INVALID_FREE_BAGS: 'freeBagCount', INVALID_BAG_WEIGHT: 'maxBagWeightKg' } });
  }
  return <form onSubmit={submit} onChange={action.clear}><ValidationScope errors={action.fields}><div className="domain-grid"><label>Cabin class<ValidatedSelect validationField="cabinClass" appearance="product" name="class" defaultValue={cabin?.cabinClass}>{choices.map(c=><option key={c} value={c}>{readable(c)}</option>)}</ValidatedSelect></label>
    <label>Seat capacity<ValidatedInput validationField="capacity" appearance="product" name="capacity" required min="1" step="1" type="number" defaultValue={cabin?.capacity}/></label>
    <label>Fare (USD)<ValidatedInput validationField="fareUsdMinor" appearance="product" name="fare" required min=".01" step=".01" type="number" defaultValue={cabin?cabin.fareUsdMinor/100:undefined}/></label>
    <label>Included bags<ValidatedInput validationField="freeBagCount" appearance="product" name="free" required min="0" step="1" type="number" defaultValue={cabin?.freeBagCount}/></label>
    <label>Maximum weight per bag (kg)<ValidatedInput validationField="maxBagWeightKg" appearance="product" name="weight" required min=".01" step="any" type="number" defaultValue={cabin?.maxBagWeightKg}/></label></div>
    <label className="consent"><Checkbox appearance="product" checked={layout} disabled={Boolean(cabin?.seatLayout)} onChange={e=>setLayout(e.target.checked)}/>Configure assigned seat layout</label>
    {layout && <div className="domain-grid"><label>First row<ValidatedInput validationField="seatLayout.firstRow" appearance="product" type="number" min="1" max="999" name="first" required defaultValue={cabin?.seatLayout?.firstRow}/></label>
      <label>Last row<ValidatedInput validationField="seatLayout.lastRow" appearance="product" type="number" min="1" max="999" name="last" required defaultValue={cabin?.seatLayout?.lastRow}/></label><label>Seat letters, e.g. ABCDEF<ValidatedInput validationField="seatLayout.letters" appearance="product" name="letters" required pattern="[a-zA-Z]{1,10}" defaultValue={cabin?.seatLayout?.letters.join('')}/></label></div>}
    <Button appearance="product" tone="primary" type="submit" disabled={action.busy}>{cabin?'Save cabin':'Add cabin'}</Button><ReadNotice pending={false} error={action.error}/></ValidationScope></form>;
}
function Manifest({flightId}:{flightId:string}):ReactElement{
  const [status,setStatus]=useState('');
  const [page,setPage]=useState(1);
  const action=useTravelAction();
  const result=useTravelRead<Page<Booking>>('/flights/'+flightId+'/bookings?page='+page+(status?'&status='+status:''),0);
  return <section className="panel"><h2>Passenger manifest</h2><label>Booking status<Select appearance="product" value={status} onChange={e=>{setPage(1);setStatus(e.target.value);}}><option value="">Confirmed and cancelled</option><option>Confirmed</option><option>Cancelled</option></Select></label>
    <ReadNotice {...result}/>{result.data && <><BookingRows items={result.data.items}/><Pager result={result.data} change={setPage}/></>}
    <Button appearance="product" tone="secondary" type="button" disabled={action.busy} onClick={()=>void action.run('csv',()=>downloadTravel('/flights/'+flightId+'/passengers/export','passengers-'+flightId+'.csv'))}>Export passenger CSV</Button><ReadNotice pending={false} error={action.error}/></section>;
}
function FlightEditor({flight,saved}:{flight:Flight;saved:(f:Flight)=>void}):ReactElement{
  const action=useTravelAction();
  const [confirm,setConfirm]=useState(false);
  return <><section className="panel"><h2>{flight.flightNumber}</h2><p>{flight.status} · Flight ID {flight.id}</p><FlightTimes flight={flight}/><CabinFacts flight={flight}/>
    {flight.status==='Scheduled' && <><details><summary>Edit flight schedule</summary><ScheduleForm flight={flight} saved={saved}/></details>
      {flight.cabins.map(c=><details key={c.cabinClass}><summary>Edit {readable(c.cabinClass)}</summary><CabinForm flight={flight} cabin={c} saved={saved}/></details>)}
      {flight.cabins.length<cabinClasses.length && <details><summary>Add cabin category</summary><CabinForm flight={flight} cabin={null} saved={saved}/></details>}
      {confirm?<section className="notice"><p>Cancel this flight and release its seats? Confirmed bookings will be cancelled with a full refund.</p><div className="action-row">
        <Button appearance="product" tone="danger" disabled={action.busy} onClick={()=>void action.run('cancel:'+flight.id,async key=>{saved(await changeTravel<Flight>('POST','/flights/'+flight.id+'/cancel',{confirmed:true},key));setConfirm(false);})}>Confirm flight cancellation</Button>
        <Button appearance="product" tone="secondary" disabled={action.busy} onClick={()=>setConfirm(false)}>Keep flight</Button></div></section>:
      <Button appearance="product" tone="danger" onClick={()=>setConfirm(true)}>Cancel flight</Button>}<ReadNotice pending={false} error={action.error}/></>}</section><Manifest flightId={flight.id}/></>;
}
function AssignedAirline({id}:{id:string}):ReactElement{
  const [version,refresh]=useState(0);
  const [flightId,setFlightId]=useState('');
  const [flightVersion,reloadFlight]=useState(0);
  const [notice,setNotice]=useState('');
  const airline=useTravelRead<Airline>('/airlines/'+id,version);
  const flight=useTravelRead<Flight>(flightId?'/flights/'+flightId:null,flightVersion);
  function saved(f:Flight):void{setFlightId(f.id);reloadFlight(n=>n+1);setNotice('Saved '+f.flightNumber+'.');}
  function openFlight(e:FormEvent<HTMLFormElement>):void{e.preventDefault();setNotice('');setFlightId(String(new FormData(e.currentTarget).get('flight')).trim());reloadFlight(n=>n+1);}
  return <><ReadNotice {...airline}/>{airline.data && <AirlineEditor airline={airline.data} change={()=>{refresh(n=>n+1);setNotice('Airline profile updated.');}}/>}
    <details className="panel"><summary>Schedule a new flight</summary><ScheduleForm flight={null} saved={saved}/></details>
    <form className="panel" onSubmit={openFlight}><label>Open existing flight by ID<Input appearance="product" name="flight" required pattern="[a-fA-F0-9]{24}" maxLength={24}/></label><Button appearance="product" tone="primary" type="submit">Open flight</Button></form>
    {notice && <p role="status">{notice}</p>}<ReadNotice {...flight}/>{flight.data && (flight.data.airline.id===id ? <FlightEditor key={flight.data.id} flight={flight.data} saved={saved}/> : <p role="alert">This flight belongs to another airline.</p>)}</>;
}
function Workspace({actor}:{actor:Actor}):ReactElement {
  if(actor.role==='Administrator') return <CreateAirline/>;
  return actor.moderatorAssignment?.kind==='Airline'?<AssignedAirline id={actor.moderatorAssignment.providerId}/>:<p className="panel">Your account has no assigned airline.</p>;
}
export function FlightWorkspace():ReactElement{
  return <main id="main" tabIndex={-1}
      data-aero-flight-journey="" data-aero-product-journey=""
      data-aero-operational="provider" data-aero-optics="actions"
      className={`community-main ${styles.page} ${styles.workspace}`}>
      <TransactionHeading ancestors={[{label:"Account",href:"/account"}]}
        current="Airline management" title="Airline management"
        description="Manage airline profiles, schedules, cabins and passenger records." />
      <TravelGate roles={['Administrator','AirlineModerator']}>
        {actor=><Workspace actor={actor}/>}
      </TravelGate>
    </main>;
}
