'use client';

import { Button, ButtonLink } from '../../components/ui/button';
import { TransactionHeading } from '../../components/ui/product-workflow';

import { ValidatedInput, ValidationNotice, validationFailure, associateMediaFailure, IndexedFields } from '../foundation/validation-scope';

import Link from 'next/link';
import type { ApiFieldError } from '../../lib/api';
import { useState, type ReactElement } from 'react';
import { hotelAction, propertyPath, setPolicies, uploadHotelPhoto, type Hotel, type HotelPolicies, type HotelProfile, type PolicyTier } from '../../lib/hotels-api';
import { ActionForm, Loading, ReferenceSelect, formText, useProductRead, useProductValidation } from '../accounts/product-data';
import { RoleAccess } from '../accounts/role-access';
import { ImageGallery } from '../community/image-gallery';
import { ReservationList } from './reservations';
import { ProviderRooms } from './provider-rooms';
import { Input, Select, Textarea, Checkbox } from '../../components/ui/form-controls';

const propertyFields = [
  'name', 'address', 'cityId', 'countryCode',
  'starClass', 'description', 'amenities'
] as const;

function PropertyFields({hotel, errors = []}: {
  hotel: Hotel | null;
  errors?: readonly ApiFieldError[];
}): ReactElement {
  const validation = useProductValidation(errors);
  return <>
    <div className="domain-grid">
      <label>Hotel name<Input appearance="product" name="name"
        defaultValue={hotel?.name} required
        {...validation.control('name')} />
        {validation.notice('name')}</label>
      <label>Address<Input appearance="product" name="address"
        defaultValue={hotel?.address} required
        {...validation.control('address')} />
        {validation.notice('address')}</label>
      <ReferenceSelect kind="cities" name="cityId" label="City"
        initial={hotel?.cityId ?? ''} required
        validationMessage={validation.message('cityId')} />
      <ReferenceSelect kind="countries" name="countryCode" label="Country"
        initial={hotel?.countryCode ?? ''} required
        validationMessage={validation.message('countryCode')} />
      <label>Star classification<Select appearance="product" name="stars"
        required defaultValue={hotel?.starClass ?? ''}
        {...validation.control('starClass')}>
        <option value="">Select classification</option>
        {[1,2,3,4,5].map(n => <option key={n}>{n}</option>)}
      </Select>{validation.notice('starClass')}</label>
    </div>
    <label>Description<Textarea appearance="product" name="description"
      defaultValue={hotel?.description}
      {...validation.control('description')} />
      {validation.notice('description')}</label>
    <label>Amenities, one per line<Textarea appearance="product"
      name="amenities" defaultValue={hotel?.amenities.join('\\n')}
      {...validation.control('amenities')} />
      {validation.notice('amenities')}</label>
  </>;
}
function profile(data: FormData): HotelProfile {
  return {name:formText(data,'name'),address:formText(data,'address'),cityId:formText(data,'cityId'),countryCode:formText(data,'countryCode'),starClass:Number(data.get('stars')),description:formText(data,'description'),amenities:formText(data,'amenities').split('\n').map(s => s.trim()).filter(Boolean)};
}
function NewHotel(): ReactElement {
  const [hotel,setHotel] = useState<Hotel | null>(null);
  return <section className="panel"><TransactionHeading ancestors={[{label:"Administration",href:"/admin"}]}
      current="Create hotel" title="Create hotel"
      description="Register a property before assigning its management team." />
    {hotel ? <><p role="status">{hotel.name} has been created. Assign a hotel moderator to configure rooms and stay policies.</p><p>Provider ID <code>{hotel.id}</code></p><Link href="/admin">Manage accounts</Link></>
    : <ActionForm label="Create hotel" submit={async (data,key) => { setHotel(await hotelAction<Hotel>('POST','/hotels',profile(data),key)); }} fieldFeedback={{
      names: propertyFields,
      render: errors => <PropertyFields hotel={null} errors={errors} />
    }} />}</section>;
}
export function HotelCreation(): ReactElement { return <RoleAccess path="/hotels/create" roles={['Administrator']}>{() => <NewHotel />}</RoleAccess>; }
function PolicyForm({id,policies}: {id:string;policies: HotelPolicies | null}): ReactElement {
  const [tiers,setTiers] = useState<{days:string;percentage:string}[]>(policies?.tiers.map(t => ({days:String(t.daysBefore),percentage:String(t.refundPercentage)})) ?? []);
  return <ActionForm label="Save stay policies" submit={async data => {
    const submitted: PolicyTier[] = tiers.map(t => ({daysBefore:Number(t.days),refundPercentage:Number(t.percentage)}));
    const repeated = submitted.findIndex((tier, i) => submitted.slice(0, i).some(previous => previous.daysBefore === tier.daysBefore));
    if (repeated >= 0) throw validationFailure('tiers.' + repeated + '.daysBefore', 'Cancellation thresholds must be unique.');
    const hotel = await setPolicies(id,{checkInTime:formText(data,'checkInTime'),checkOutTime:formText(data,'checkOutTime'),tiers:submitted});
    return 'Saved policy version ' + hotel.policies?.version + '.';
  }}><div className="domain-grid"><label>Check-in time<ValidatedInput appearance="product" name="checkInTime" type="time" defaultValue={policies?.checkInTime} required /></label><label>Check-out time<ValidatedInput appearance="product" name="checkOutTime" type="time" defaultValue={policies?.checkOutTime} required /></label></div>
    <h3>Cancellation tiers</h3><ValidationNotice field="tiers" exact /><IndexedFields items={tiers} label="Editable hotel cancellation tiers" prefix="tiers" rowKey={(_,i) => i}>{(tier,i) => <div key={i} className="domain-grid"><label>Days before check-in<ValidatedInput validationField={`tiers.${i}.daysBefore`} appearance="product" type="number" min={0} step={1} value={tier.days} onChange={e => setTiers(tiers.map((t,j) => i === j ? {...t,days:e.target.value} : t))} required /></label>
      <label>Refund percentage<ValidatedInput validationField={`tiers.${i}.refundPercentage`} appearance="product" type="number" step=".01" min={0} max={100} value={tier.percentage} onChange={e => setTiers(tiers.map((t,j) => i === j ? {...t,percentage:e.target.value} : t))} required /></label>
      <Button appearance="product" tone="secondary" type="button" data-validation-edit onClick={() => setTiers(tiers.filter((_,j) => j !== i))}>Remove tier</Button></div>}</IndexedFields>
    <Button appearance="product" tone="secondary" type="button" data-validation-edit onClick={() => setTiers([...tiers,{days:'',percentage:''}])}>Add tier</Button>
  </ActionForm>;
}
function ManageHotel({id}: {id:string}): ReactElement {
  const [revision,refresh] = useState(0);
  const state = useProductRead<Hotel>(propertyPath(id),revision);
  if (state.phase !== 'ready') return <Loading state={state} />;
  const hotel = state.data;
  return <div className="domain-stack"><TransactionHeading ancestors={[{label:"Account",href:"/account"}]}
      current="Hotel management" title={hotel.name}
      description={<>Hotel workspace · {hotel.status}</>}
      action={<ButtonLink tone="secondary" href={'/hotels/' + id}>View property &amp; guest reviews</ButtonLink>} />
    <nav className="action-row" aria-label="Hotel workspace sections">
      <a href="#property-profile">Property profile</a>
      <a href="#room-inventory">Rooms &amp; availability</a>
      <a href="#property-reservations">Reservations</a>
    </nav>
    <section id="property-profile" tabIndex={-1} className="panel"><h2>Property profile</h2><details><summary>Edit property</summary><ActionForm label="Save property" submit={async data => {
      await hotelAction('PATCH',propertyPath(id),profile(data),null); refresh(x => x + 1);
    }} fieldFeedback={{
      names: propertyFields,
      render: errors => <PropertyFields hotel={hotel} errors={errors} />
    }} /></details>
    <details><summary>Property photography ({hotel.photos.length}/5)</summary>
      {hotel.photos.map((photo,i) => <div key={photo.id}><ImageGallery images={[photo]} label={hotel.name} /><ActionForm tone="danger" label={'Remove photo ' + (i + 1)} submit={async () => {
        await hotelAction('DELETE',propertyPath(id) + '/images/' + encodeURIComponent(photo.id),{confirmed:true},null); refresh(x => x + 1);
      }}><label className="consent"><Checkbox appearance="product" required />Confirm photo removal</label></ActionForm></div>)}
      {hotel.photos.length < 5 && <ActionForm label="Upload photo" submit={async data => {
        const file = data.get('file');
        if (!(file instanceof File) || file.size < 1 || file.size > 5_000_000) throw validationFailure('file', 'Select a JPEG or PNG up to 5 MB.');
        try { await uploadHotelPhoto(id,file); } catch (cause) { throw associateMediaFailure(cause, 'file'); } refresh(x => x + 1);
      }}><label>Property photograph (JPEG or PNG, up to 5 MB)<ValidatedInput type="file" name="file" accept="image/png,image/jpeg" required /></label></ActionForm>}</details>
    <details><summary>Stay policies</summary><PolicyForm id={id} policies={hotel.policies} /></details></section>
    <ProviderRooms id={id} /><section id="property-reservations" tabIndex={-1}><h2>Property reservations</h2><ReservationList path={propertyPath(id) + '/reservations'} /></section></div>;
}
export function HotelManagement(): ReactElement {
  return <RoleAccess roles={['HotelModerator']} path="/hotels/manage">{actor => actor.moderatorAssignment?.kind === 'Hotel' ? <ManageHotel id={actor.moderatorAssignment.providerId} /> : <p role="alert">Your account needs an assigned hotel.</p>}</RoleAccess>;
}
