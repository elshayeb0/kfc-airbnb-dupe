'use client';

import { ValidationScope, ValidatedInput, ValidationNotice, associateMediaFailure, validationFailure, IndexedFields } from '../foundation/validation-scope';

import Image from 'next/image';
import Link from 'next/link';
import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import { readResponse } from '../../lib/api';
import { withSession } from '../../lib/community-api';
import { changeTravel, setAirlinePolicy, formatPlatformMoney, type Airline, type Tier } from '../../lib/flight-api';
import { ReadNotice, Tiers, TravelFrame, useTravelAction, useTravelRead } from './travel-ui';
import { Button } from '../../components/ui/button';

export function AirlineProfile({ airline }: {airline:Airline}):ReactElement{
  return <section className="panel">{airline.logo && <Image src={airline.logo.url} alt={airline.name+' logo'} width={120} height={80} style={{objectFit:'contain'}} unoptimized/>}
    <h2>{airline.name}</h2><p>{airline.code} · {airline.status} · {airline.bookable?'Open for booking':'Unavailable for booking'}</p>
    <h3>Baggage policy</h3>{airline.baggagePolicy ? <p>Up to {airline.baggagePolicy.maxExtraBagCount} extra bags per traveler at {formatPlatformMoney(airline.baggagePolicy.extraBagUnitPriceMinor)} each.</p>:<p>Awaiting baggage terms.</p>}
    <h3>Cancellation policy</h3>{airline.cancellationPolicy ? <Tiers tiers={airline.cancellationPolicy.tiers}/>:<p>Awaiting cancellation terms.</p>}</section>;
}
export function PublicAirline({id}:{id:string}):ReactElement{
  const result=useTravelRead<Airline>('/airlines/'+encodeURIComponent(id),0);
  return <TravelFrame title="Airline profile"><Link href="/flights">Find a flight</Link><ReadNotice {...result}/>{result.data && <AirlineProfile airline={result.data}/>}</TravelFrame>;
}
function ProfileFields({airline}:{airline:Airline|null}):ReactElement{
  return <div className="domain-grid"><label>Airline name<ValidatedInput validationField="name" appearance="product" name="name" required maxLength={100} defaultValue={airline?.name}/></label><label>Airline code<ValidatedInput validationField="code" appearance="product" name="code" required maxLength={10} defaultValue={airline?.code}/></label></div>;
}
export function CreateAirline():ReactElement{
  const [created,setCreated]=useState<Airline|null>(null);
  const action=useTravelAction();
  function create(e:FormEvent<HTMLFormElement>):void{
    e.preventDefault();const data=new FormData(e.currentTarget);
    const body={name:String(data.get('name')).trim(),code:String(data.get('code')).trim()};
    void action.run(JSON.stringify(body),async key=>setCreated(await changeTravel<Airline>('POST','/airlines',body,key)), { fieldsByCode: { DUPLICATE_AIRLINE_CODE: 'code' } });
  }
  return <><form className="panel" onSubmit={create} onChange={action.clear}><ValidationScope errors={action.fields}><h2>Create airline</h2><ProfileFields airline={null}/><Button appearance="product" tone="primary" type="submit" disabled={action.busy}>Create airline profile</Button><ReadNotice pending={false} error={action.error}/></ValidationScope></form>{created && <p className="notice success" role="status">{created.name} created · Provider ID {created.id}</p>}</>;
}
function CancellationEditor({airline,change}:{airline:Airline;change:()=>void}):ReactElement{
  const [rows,setRows]=useState(()=> (airline.cancellationPolicy?.tiers || []).map((tier,i)=>({key:i,tier})));
  const next=useRef(rows.length);
  const action=useTravelAction();
  function submit(e:FormEvent<HTMLFormElement>):void {
    e.preventDefault();const form=new FormData(e.currentTarget);
    const tiers:Tier[]=rows.map(r=>({daysBefore:Number(form.get('days'+r.key)), refundPercentage:Number(form.get('percent'+r.key))}));
    void action.run('tiers',async()=>{const repeated = tiers.findIndex((tier, i) => tiers.slice(0, i).some(previous => previous.daysBefore === tier.daysBefore)); if (repeated >= 0) throw validationFailure('tiers.' + repeated + '.daysBefore', 'Cancellation thresholds must be unique.'); await setAirlinePolicy('/airlines/'+airline.id+'/cancellation-policy',{tiers});change();}, { fieldsByCode: { DUPLICATE_TIER_THRESHOLD: 'tiers' } });
  }
  return <form className="panel" onSubmit={submit} onChange={action.clear}><ValidationScope errors={action.fields}><h2>Cancellation tiers</h2><ValidationNotice field="tiers" exact /><IndexedFields items={rows} label="Editable airline cancellation tiers" prefix="tiers" rowKey={r => r.key}>{(r,i)=><fieldset key={r.key}><legend>Tier {i+1}</legend><div className="domain-grid">
    <label>Days before departure<ValidatedInput validationField={`tiers.${i}.daysBefore`} appearance="product" name={'days'+r.key} type="number" min="0" step="1" required defaultValue={r.tier?.daysBefore}/></label>
    <label>Refund percentage<ValidatedInput validationField={`tiers.${i}.refundPercentage`} appearance="product" name={'percent'+r.key} type="number" min="0" max="100" step=".01" required defaultValue={r.tier?.refundPercentage}/></label>
  </div><Button appearance="product" tone="secondary" type="button" disabled={action.busy} onClick={()=>{action.clear();setRows(old=>old.filter(item=>item.key!==r.key));}}>Remove tier {i+1}</Button></fieldset>}</IndexedFields>
    <div className="action-row"><Button appearance="product" tone="secondary" type="button" disabled={action.busy} onClick={()=>{action.clear();const key=next.current++;setRows(old=>[...old,{key,tier:{daysBefore:0,refundPercentage:0}}]);}}>Add tier</Button>
    <Button appearance="product" tone="primary" type="submit" disabled={action.busy}>Save cancellation tiers</Button></div><ReadNotice pending={false} error={action.error}/></ValidationScope></form>;
}
export function AirlineEditor({airline,change}:{airline:Airline;change:()=>void}):ReactElement{
  const action=useTravelAction();
  const [confirmRemove,setConfirmRemove]=useState(false);
  function profile(e:FormEvent<HTMLFormElement>):void {
    e.preventDefault();const form=new FormData(e.currentTarget);
    void action.run('profile',async()=>{await changeTravel('PATCH','/airlines/'+airline.id,{name:String(form.get('name')),code:String(form.get('code'))},null);change();}, { fieldsByCode: { DUPLICATE_AIRLINE_CODE: 'code' } });
  }
  function baggage(e:FormEvent<HTMLFormElement>):void {
    e.preventDefault();const form=new FormData(e.currentTarget);
    const body={extraBagUnitPriceMinor:Math.round(Number(form.get('price'))*100),maxExtraBagCount:Number(form.get('count'))};
    void action.run('baggage',async()=>{await setAirlinePolicy('/airlines/'+airline.id+'/baggage-policy',body);change();}, { fieldsByCode: { INVALID_EXTRA_BAG_PRICE: 'extraBagUnitPriceMinor', INVALID_MAX_EXTRA_BAGS: 'maxExtraBagCount' } });
  }
  function upload(e:FormEvent<HTMLFormElement>):void{
    e.preventDefault();const form=new FormData(e.currentTarget);
    void action.run('logo',async()=>{try { await withSession(async()=>readResponse(await fetch('/api/airlines/'+airline.id+'/images',{method:'POST',credentials:'same-origin',body:form}))); } catch (cause) { throw associateMediaFailure(cause, 'file'); } change();});
  }
  return <><AirlineProfile airline={airline}/><details className="panel"><summary>Edit profile and policies</summary>
    <form onSubmit={profile} onChange={action.clear}><ValidationScope errors={action.failedIntent === 'profile' ? action.fields : []}><ProfileFields airline={airline}/><Button appearance="product" tone="primary" type="submit" disabled={action.busy}>Save profile</Button></ValidationScope></form>
    <form onSubmit={baggage} onChange={action.clear}><ValidationScope errors={action.failedIntent === 'baggage' ? action.fields : []}><h3>Extra baggage</h3><div className="domain-grid"><label>Price per extra bag (EGP)<ValidatedInput validationField="extraBagUnitPriceMinor" appearance="product" type="number" name="price" min=".01" step=".01" required defaultValue={airline.baggagePolicy?airline.baggagePolicy.extraBagUnitPriceMinor/100:''}/></label>
    <label>Maximum extra bags per traveler<ValidatedInput validationField="maxExtraBagCount" appearance="product" name="count" type="number" min="0" step="1" required defaultValue={airline.baggagePolicy?.maxExtraBagCount}/></label></div><Button appearance="product" tone="primary" type="submit" disabled={action.busy}>Save baggage terms</Button></ValidationScope></form>
    <CancellationEditor airline={airline} change={change}/>
    <form onSubmit={upload} onChange={action.clear}><ValidationScope errors={action.failedIntent === 'logo' ? action.fields : []}><label>Airline logo · JPEG or PNG, up to 5 MB<ValidatedInput type="file" name="file" required accept="image/jpeg,image/png"/></label><Button appearance="product" tone="primary" type="submit" disabled={action.busy}>Upload logo</Button></ValidationScope></form>
    {airline.logo && <div className="action-row">{confirmRemove?<><Button appearance="product" tone="danger" disabled={action.busy} onClick={()=>void action.run('remove-logo',async()=>{await changeTravel('DELETE','/airlines/'+airline.id+'/images/'+airline.logo!.id,{confirmed:true},null);change();})}>Confirm remove logo</Button><Button appearance="product" tone="secondary" onClick={()=>setConfirmRemove(false)}>Keep logo</Button></>:<Button appearance="product" tone="secondary" onClick={()=>setConfirmRemove(true)}>Remove logo</Button>}</div>}
    <ReadNotice pending={false} error={action.error}/></details></>;
}
