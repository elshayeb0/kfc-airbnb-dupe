'use client';

import { useEffect, useState, type ChangeEvent, type ReactElement } from 'react';
import Form from 'next/form';
import Link from 'next/link';
import { ArrowLeftRight, ArrowRight, BedDouble, CalendarDays, Map, Plane, PlaneLanding, PlaneTakeoff } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { listReference, type ReferenceItem } from '../../lib/api';

type AirportState =
  | { kind: 'loading' }
  | { kind: 'ready'; airports: ReferenceItem[] }
  | { kind: 'unavailable' };

interface AirportPair {
  from: string;
  to: string;
}

export function QuickFlightSearch(): ReactElement {
  const [state, setState] = useState<AirportState>({ kind: 'loading' });
  const [airports, setAirports] = useState<AirportPair>({ from: '', to: '' });

  useEffect((): (() => void) => {
    const controller = new AbortController();
    listReference('airports', 1, controller.signal).then(
      ({ items }): void => setState({ kind: 'ready', airports: items }),
      (): void => { if (!controller.signal.aborted) setState({ kind: 'unavailable' }); },
    );
    return (): void => controller.abort();
  }, []);

  function updateAirport(event: ChangeEvent<HTMLInputElement>): void {
    const { id, value } = event.currentTarget;
    const field: keyof AirportPair = id === 'quick-departure' ? 'from' : 'to';
    setAirports((current) => ({ ...current, [field]: value.toUpperCase() }));
  }

  function swapAirports(): void {
    setAirports(({ from, to }) => ({ from: to, to: from }));
  }

  return <Form action="/flights" className="aero-quick-search" aria-label="Flight search">
    <div className="aero-search-modes">
      <span aria-current="true"><Plane size={15} aria-hidden="true" />Flights</span>
      <Link href="/hotels"><BedDouble size={16} aria-hidden="true" />Hotels</Link>
      <Link href="/itineraries"><Map size={16} aria-hidden="true" />Itineraries</Link>
    </div>
    <div className="aero-search-fields">
    <div className="aero-search-field">
    <PlaneTakeoff size={19} aria-hidden="true" />
    <label htmlFor="quick-departure">From</label>
    <input id="quick-departure" name="departureAirportCode" list="airport-suggestions" placeholder="Airport code" value={airports.from} onChange={updateAirport} required maxLength={3} pattern="[A-Za-z]{3}" />
    </div>
    <button className="aero-route-swap" type="button" onClick={swapAirports} aria-label="Swap departure and arrival airports" disabled={!airports.from && !airports.to}>
      <ArrowLeftRight size={18} aria-hidden="true" />
    </button>
    <div className="aero-search-field">
    <PlaneLanding size={19} aria-hidden="true" />
    <label htmlFor="quick-arrival">To</label>
    <input id="quick-arrival" name="arrivalAirportCode" list="airport-suggestions" placeholder="Airport code" value={airports.to} onChange={updateAirport} required maxLength={3} pattern="[A-Za-z]{3}" />
    </div>
    <div className="aero-search-field">
    <CalendarDays size={19} aria-hidden="true" />
    <label htmlFor="quick-date">Departure</label>
    <input id="quick-date" name="departureDate" type="date" required />
    </div>
    <input type="hidden" name="passengerCount" value="1" />
    <datalist id="airport-suggestions">
      {state.kind === 'ready' && state.airports.map((airport): ReactElement => <option key={airport.id} value={airport.id} label={airport.name} />)}
    </datalist>
    <Button type="submit">Find flights <ArrowRight size={17} aria-hidden="true" /></Button>
    </div>
    {state.kind === 'unavailable' && <p className="aero-search-note" role="status">Airport suggestions are unavailable. You can still enter the three-letter airport codes.</p>}
  </Form>;
}
