'use client';

import { useEffect, useState, type ReactElement } from 'react';
import Form from 'next/form';
import { ArrowRight } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { listReference, type ReferenceItem } from '../../lib/api';
import { errorMessage } from '../foundation/error-message';

type AirportState =
  | { kind: 'loading' }
  | { kind: 'ready'; airports: ReferenceItem[] }
  | { kind: 'error'; message: string };

export function QuickFlightSearch(): ReactElement {
  const [state, setState] = useState<AirportState>({ kind: 'loading' });

  useEffect((): (() => void) => {
    const controller = new AbortController();
    listReference('airports', 1, controller.signal).then(
      ({ items }): void => setState({ kind: 'ready', airports: items }),
      (error: unknown): void => { if (!controller.signal.aborted) setState({ kind: 'error', message: errorMessage(error) }); },
    );
    return (): void => controller.abort();
  }, []);

  return <Form action="/flights" className="aero-quick-search" aria-label="Flight search">
    <label htmlFor="quick-departure">From</label>
    <input id="quick-departure" name="departureAirportCode" list="airport-suggestions" placeholder="Airport code" required maxLength={3} pattern="[A-Za-z]{3}" />
    <label htmlFor="quick-arrival">To</label>
    <input id="quick-arrival" name="arrivalAirportCode" list="airport-suggestions" placeholder="Airport code" required maxLength={3} pattern="[A-Za-z]{3}" />
    <label htmlFor="quick-date">Departure</label>
    <input id="quick-date" name="departureDate" type="date" required />
    <input type="hidden" name="passengerCount" value="1" />
    <datalist id="airport-suggestions">
      {state.kind === 'ready' && state.airports.map((airport): ReactElement => <option key={airport.id} value={airport.id} label={airport.name} />)}
    </datalist>
    <Button type="submit">Find flights <ArrowRight size={17} aria-hidden="true" /></Button>
    {state.kind === 'error' && <p className="muted" role="status">Airport suggestions unavailable. {state.message}</p>}
  </Form>;
}
