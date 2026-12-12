'use client';

import { Button } from '../../components/ui/button';

import { ValidatedInput, ValidationNotice, validationFailure, IndexedFields } from '../foundation/validation-scope';

import { useState, type ReactElement } from 'react';
import { ApiError, type ApiFieldError } from '../../lib/api';
import { hotelAction, propertyPath, type Availability, type CalendarCell, type DateRange, type Page, type Room, type RoomFields } from '../../lib/hotels-api';
import { ActionForm, formText, Loading, Pager, useProductRead, useProductValidation } from '../accounts/product-data';
import { Input, Select, Checkbox } from '../../components/ui/form-controls';

const roomFieldNames = [
  'roomNumber', 'type', 'bedCount', 'maxOccupancy',
  'nightlyPriceMinor', 'status'
] as const;

function RoomInputs({required, errors = []}: {
  required: boolean;
  errors?: readonly ApiFieldError[];
}): ReactElement {
  const validation = useProductValidation(errors);
  return <>
    <div className="domain-grid">
      <label>Room name or number<Input appearance="product"
        name="roomNumber" required={required}
        {...validation.control('roomNumber')} />
        {validation.notice('roomNumber')}</label>
      <label>Room type<Input appearance="product" name="type"
        required={required} {...validation.control('type')} />
        {validation.notice('type')}</label>
      <label>Bed count<Input appearance="product" type="number"
        name="bedCount" min={1} required={required}
        {...validation.control('bedCount')} />
        {validation.notice('bedCount')}</label>
      <label>Maximum occupancy<Input appearance="product" type="number"
        name="maxOccupancy" min={1} required={required}
        {...validation.control('maxOccupancy')} />
        {validation.notice('maxOccupancy')}</label>
      <label>Nightly price (EGP)<Input appearance="product" type="number"
        step=".01" min=".01" name="price" required={required}
        {...validation.control('nightlyPriceMinor')} />
        {validation.notice('nightlyPriceMinor')}</label>
    </div>
    {!required && <label>Status<Select appearance="product" name="status"
      {...validation.control('status')}>
      <option value="">Keep current status</option>
      <option>Active</option><option>Deactivated</option>
    </Select>{validation.notice('status')}</label>}
  </>;
}

async function saveRoom(
  method: 'POST' | 'PATCH',
  path: string,
  payload: object,
  key: string | null
): Promise<Room> {
  try {
    return await hotelAction<Room>(method, path, payload, key);
  } catch (cause: unknown) {
    if (cause instanceof ApiError &&
        cause.status === 409 &&
        cause.code === 'HOTEL_ROOM_NUMBER_TAKEN') {
      throw new ApiError(cause.status, {
        code: cause.code,
        message: cause.message,
        requestId: cause.requestId,
        details: cause.details,
        fieldErrors: [...cause.fieldErrors, {
          field: 'roomNumber',
          code: cause.code,
          message: cause.message
        }]
      });
    }
    throw cause;
  }
}
function roomFields(data: FormData): Partial<RoomFields> {
  const patch: Partial<RoomFields> = {};
  for (const key of ['roomNumber','type'] as const) if (formText(data,key)) patch[key] = formText(data,key);
  for (const key of ['bedCount','maxOccupancy'] as const) if (formText(data,key)) patch[key] = Number(data.get(key));
  if (formText(data,'price')) patch.nightlyPriceMinor = Math.round(Number(data.get('price')) * 100);
  return patch;
}
function validateRanges(items: DateRange[], prefix: string): void {
  const invalid = items.findIndex(range => range.endDate <= range.startDate);
  if (invalid >= 0) throw validationFailure(prefix + '.' + invalid + '.endDate', 'End date must be after start date.');
  items.forEach((current, i) => {
    if (items.slice(0, i).some(range => range.startDate < current.endDate && current.startDate < range.endDate)) {
      throw validationFailure(prefix + '.' + i + '.startDate', 'Ranges of the same kind must not overlap.');
    }
  });
}
function RangeInputs({items,change,label,prefix}: {items: DateRange[];change: (rows:DateRange[]) => void;label:string;prefix:string}): ReactElement {
  return <fieldset><legend>{label}</legend><ValidationNotice field={prefix} exact /><IndexedFields items={items} label={`${label} ranges`} prefix={prefix} rowKey={(_,i) => i}>{(range,i) => <div key={i} className="domain-grid">
    {(['startDate','endDate'] as const).map(field => <label key={field}>{field === 'startDate' ? 'From' : 'Until (exclusive)'}
      <ValidatedInput validationField={`${prefix}.${i}.${field}`} appearance="product" type="date" value={range[field]} required onChange={e => change(items.map((r,j) => i === j ? {...r,[field]:e.target.value} : r))} /></label>)}
    <Button appearance="product" tone="secondary" type="button" data-validation-edit onClick={() => change(items.filter((_,j) => i !== j))}>Remove range {i + 1}</Button></div>}</IndexedFields>
    <Button appearance="product" tone="secondary" type="button" data-validation-edit onClick={() => change([...items,{startDate:'',endDate:''}])}>Add {label.toLowerCase()} range</Button></fieldset>;
}
function RoomEditor({hotelId,roomId,roomNumber,updated,removed}: {hotelId:string;roomId:string;roomNumber:string;updated: (room?: Room) => void;removed: () => void}): ReactElement {
  const [known,setKnown] = useState<Availability | null>(null);
  const [bookable,setBookable] = useState<DateRange[]>([]);
  const [blocked,setBlocked] = useState<DateRange[]>([]);
  const path = propertyPath(hotelId) + '/rooms/' + encodeURIComponent(roomId);
  function received(ranges: Availability): void {
    setKnown(ranges); setBookable(ranges.bookableRanges); setBlocked(ranges.blockedRanges); updated();
  }
  return <div className="panel"><h3>Manage room</h3><p style={{overflowWrap:'anywhere'}}>Room {roomNumber}</p><details><summary>Edit room details</summary><p>Only filled fields will change.</p>
    <ActionForm label="Save room changes" submit={async data => {
      const patch = roomFields(data); const status = formText(data,'status');
      if (!Object.keys(patch).length && !status) throw new Error('Enter at least one change.');
      const room = await saveRoom('PATCH',path,{...patch,...(status ? {status} : {})},null); updated(room); return 'Updated room ' + room.roomNumber + '.';
    }} fieldFeedback={{
      names: roomFieldNames,
      render: errors => <RoomInputs required={false} errors={errors} />
    }} /></details>
    <details><summary>Add bookable dates</summary><ActionForm label="Add bookable dates" submit={async (data,key) => {
      const ranges = [{startDate:formText(data,'start'),endDate:formText(data,'end')}];
      validateRanges(ranges, 'ranges');
      try { received(await hotelAction<Availability>('POST',path + '/availability',{ranges},key)); }
      catch (cause) {
        if (cause instanceof ApiError && cause.code === 'HOTEL_AVAILABILITY_OVERLAP') throw new ApiError(cause.status, {
          code: cause.code, message: cause.message, requestId: cause.requestId, details: cause.details,
          fieldErrors: [...cause.fieldErrors, { field: 'ranges.0.startDate', code: cause.code, message: cause.message }]
        });
        throw cause;
      } return 'Bookable range added.';
    }}><div className="domain-grid"><label>From<ValidatedInput validationField="ranges.0.startDate" appearance="product" type="date" name="start" required /></label><label>Until (exclusive)<ValidatedInput validationField="ranges.0.endDate" appearance="product" type="date" name="end" required /></label></div></ActionForm></details>
    <details><summary>Replace availability and blocks</summary><p>This replaces the room’s entire calendar. Include every bookable and blocked range you want to keep.</p>
      {known && <p className="muted">Showing ranges from your latest calendar update.</p>}
      <ActionForm label="Replace all ranges" submit={async () => {
        validateRanges(bookable, 'bookableRanges'); validateRanges(blocked, 'blockedRanges');
        received(await hotelAction<Availability>('PATCH',path + '/availability',{bookableRanges:bookable,blockedRanges:blocked},null)); return 'Calendar updated.';
      }}><RangeInputs prefix="bookableRanges" label="Bookable" items={bookable} change={setBookable} /><RangeInputs prefix="blockedRanges" label="Blocked" items={blocked} change={setBlocked} />
        <label className="consent"><Checkbox appearance="product" required />Replace all existing ranges for this room.</label></ActionForm></details>
    <details><summary>Delete room</summary><ActionForm tone="danger" label="Delete room" submit={async () => {await hotelAction('DELETE',path,{confirmed:true},null); removed();}}>
      <label className="consent"><Checkbox appearance="product" required />Permanently delete this room.</label></ActionForm></details></div>;
}
function Calendar({id,range,revision,select}: {id:string;range:DateRange;revision:number;select: (room: Pick<Room, 'id' | 'roomNumber'>) => void}): ReactElement {
  const [page,setPage] = useState(1);
  const query = new URLSearchParams({...range,page:String(page)});
  const list = useProductRead<Page<CalendarCell>>(propertyPath(id) + '/availability?' + query,revision);
  if (list.phase !== 'ready') return <Loading state={list} />;
  return <>{list.data.total === 0 && <p>No rooms are configured.</p>}<ul className="reference-list">{list.data.items.map(cell => <li key={cell.roomId + cell.date}><div>
    <strong>{cell.date} · {cell.status}</strong><span className="muted">Room {cell.roomNumber}</span>{cell.reservationReference && <p>Reference {cell.reservationReference}</p>}
    {cell.holdExpiresAt && <p>Held until {new Date(cell.holdExpiresAt).toLocaleString()}</p>}</div>
    <Button appearance="product" tone="secondary" onClick={() => select({id:cell.roomId,roomNumber:cell.roomNumber})}>Manage room</Button></li>)}</ul><Pager page={page} total={list.data.total} size={list.data.pageSize} change={setPage} /></>;
}
export function ProviderRooms({id}: {id:string}): ReactElement {
  const [selected,select] = useState<Pick<Room, 'id' | 'roomNumber'> | null>(null);
  const [range,setRange] = useState<DateRange | null>(null);
  const [revision,refresh] = useState(0);
  return <section id="room-inventory" tabIndex={-1} className="panel"><h2>Rooms &amp; availability</h2><details><summary>Add a room</summary>
    <ActionForm label="Create room" submit={async (data,key) => {
      const room = await saveRoom('POST',propertyPath(id) + '/rooms',roomFields(data),key); select({id:room.id,roomNumber:room.roomNumber}); refresh(x => x + 1); return 'Created room ' + room.roomNumber + '.';
    }} fieldFeedback={{
      names: roomFieldNames,
      render: errors => <RoomInputs required errors={errors} />
    }} /></details>
    <h3>Room calendar</h3><ActionForm label="View room calendar" submit={async data => {const next = {startDate:formText(data,'start'),endDate:formText(data,'end')}; if (next.endDate <= next.startDate) throw validationFailure('endDate', 'End date must be after start date.'); setRange(next); refresh(x => x + 1);}}>
      <div className="domain-grid"><label>Start date<ValidatedInput validationField="startDate" appearance="product" type="date" name="start" required /></label><label>End date (exclusive)<ValidatedInput validationField="endDate" appearance="product" name="end" type="date" required /></label></div>
    </ActionForm>{range && <Calendar key={range.startDate + range.endDate} id={id} range={range} revision={revision} select={select} />}
    {selected && <RoomEditor key={selected.id} hotelId={id} roomId={selected.id} roomNumber={selected.roomNumber} updated={room => {if (room) select({id:room.id,roomNumber:room.roomNumber}); refresh(x => x + 1);}} removed={() => {select(null); refresh(x => x + 1);}} />}</section>;
}
