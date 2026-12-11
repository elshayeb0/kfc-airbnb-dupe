'use client';

import { useEffect, useState, type ReactElement } from 'react';
import Form from 'next/form';
import Link from 'next/link';
import { ArrowLeftRight, ArrowRight, BedDouble, Map, Plane,  } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { TravelDateField } from '../../components/ui/travel-date-field';
import { AirportPicker } from '../flights/airport-picker';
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
  const [departureDate, setDepartureDate] = useState('');

  useEffect((): (() => void) => {
    const controller = new AbortController();
    listReference('airports', 1, controller.signal).then(
      ({ items }): void => setState({ kind: 'ready', airports: items }),
      (): void => { if (!controller.signal.aborted) setState({ kind: 'unavailable' }); },
    );
    return (): void => controller.abort();
  }, []);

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
    <AirportPicker
      scene inputId="quick-departure"
      name="departureAirportCode" label="From"
      value={airports.from}
      change={value => setAirports(current => ({
        ...current, from: value.toUpperCase()
      }))}
      airports={state.kind === 'ready' ? state.airports : []}
      pending={state.kind === 'loading'}
      unavailable={state.kind === 'unavailable'}
    />
    <button className="aero-route-swap" type="button" onClick={swapAirports} aria-label="Swap departure and arrival airports" disabled={!airports.from && !airports.to}>
      <ArrowLeftRight size={18} aria-hidden="true" />
    </button>
    <AirportPicker
      scene inputId="quick-arrival"
      name="arrivalAirportCode" label="To"
      value={airports.to}
      change={value => setAirports(current => ({
        ...current, to: value.toUpperCase()
      }))}
      airports={state.kind === 'ready' ? state.airports : []}
      pending={state.kind === 'loading'}
      unavailable={state.kind === 'unavailable'}
    />
    <TravelDateField
      scene
      inputId="quick-date"
      name="departureDate"
      label="Departure"
      value={departureDate}
      minimum=""
      onChange={setDepartureDate}
    />
    <input type="hidden" name="passengerCount" value="1" />

    <Button type="submit">Find flights <ArrowRight size={17} aria-hidden="true" /></Button>
    </div>
    {state.kind === 'unavailable' && <p className="aero-search-note" role="status">Airport suggestions are unavailable. You can still enter the three-letter airport codes.</p>}
  </Form>;
}
